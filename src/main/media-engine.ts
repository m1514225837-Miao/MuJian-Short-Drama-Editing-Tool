import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import type {
  Clip,
  ExportResolution,
  Source,
  StitchAspectFitMode,
  StitchResolvedSlice,
  Track
} from '../shared/types';
import { resolveExportDimensions } from '../shared/types';
import { clipLength } from '../shared/montage-engine';
import { roundedSliceKey } from '../shared/stitch-combiner';
import { pathBasename } from '../shared/theme';
import { createTempWorkDir, matchesFileHash, thumbnailPath } from './disk-and-secrets';
import { getStorageRoot, resolveBinaryPath } from './paths';

export const ALLOWED_VIDEO_EXTENSIONS = new Set(['mp4', 'mov', 'm4v', 'webm']);
const ALPHA_PIXEL_MARKERS = ['argb', 'rgba', 'abgr', 'bgra', 'yuva', 'gbrap', 'ayuv', 'pal8'];

export interface RunResult {
  status: number;
  stdout: Buffer;
  stderr: string;
}

const MAX_STDERR_BYTES = 64 * 1024;
const activeToolProcesses = new Set<ChildProcess>();

export function registerActiveToolProcess(child: ChildProcess): () => void {
  activeToolProcesses.add(child);
  const cleanup = () => activeToolProcesses.delete(child);
  child.once('close', cleanup);
  child.once('error', cleanup);
  return cleanup;
}

export function killAllActiveTools(): void {
  for (const child of Array.from(activeToolProcesses)) {
    try {
      child.kill('SIGTERM');
    } catch {
      // ignore
    }
    const killTimer = setTimeout(() => {
      try {
        if (child.exitCode === null && !child.killed) {
          child.kill('SIGKILL');
        }
      } catch {
        // ignore
      }
    }, 1500);
    killTimer.unref?.();
  }
}

export async function runTool(
  tool: 'ffmpeg' | 'ffprobe' | 'whisper-cli',
  args: string[],
  options?: {
    signal?: AbortSignal;
    stdinData?: Buffer;
    timeoutMs?: number;
    captureStdout?: boolean;
    onStderrLine?: (line: string) => void;
    onStdoutLine?: (line: string) => void;
  }
): Promise<RunResult> {
  if (options?.signal?.aborted) {
    throw new DOMException('已取消', 'AbortError');
  }
  const binPath = resolveBinaryPath(tool);
  const captureStdout = options?.captureStdout !== false;
  return await new Promise<RunResult>((resolve, reject) => {
    const child = spawn(binPath, args, {
      stdio: [options?.stdinData ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    const unregister = registerActiveToolProcess(child);

    const stdoutChunks: Buffer[] = [];
    let stderrTail = '';
    let sawNoSpace = false;
    let stderrPending = '';
    let stdoutPending = '';
    let timedOut = false;
    let sigkillTimer: NodeJS.Timeout | null = null;
    let timeoutTimer: NodeJS.Timeout | null = null;

    const terminateChild = () => {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      if (!sigkillTimer) {
        sigkillTimer = setTimeout(() => {
          try {
            if (child.exitCode === null && !child.killed) {
              child.kill('SIGKILL');
            }
          } catch {
            // ignore
          }
        }, 2500);
        sigkillTimer.unref?.();
      }
    };

    const cleanupTimersAndListeners = () => {
      unregister();
      options?.signal?.removeEventListener('abort', onAbort);
      if (sigkillTimer) {
        clearTimeout(sigkillTimer);
        sigkillTimer = null;
      }
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
        timeoutTimer = null;
      }
    };

    const onAbort = () => terminateChild();
    options?.signal?.addEventListener('abort', onAbort, { once: true });

    if (options?.timeoutMs && options.timeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        timedOut = true;
        terminateChild();
      }, options.timeoutMs);
      timeoutTimer.unref?.();
    }

    child.stdin?.on('error', () => {
      // ignore EPIPE if child exits before consuming stdinData
    });

    child.stdout?.on('data', (chunk: Buffer) => {
      if (captureStdout) stdoutChunks.push(chunk);
      if (options?.onStdoutLine) {
        stdoutPending += chunk.toString('utf8');
        const lines = stdoutPending.split(/\r?\n/);
        stdoutPending = lines.pop() ?? '';
        for (const l of lines) options.onStdoutLine(l);
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      if (text.includes('No space left')) sawNoSpace = true;
      stderrTail += text;
      if (stderrTail.length > MAX_STDERR_BYTES) {
        stderrTail = stderrTail.slice(-MAX_STDERR_BYTES);
      }
      if (options?.onStderrLine) {
        stderrPending += text;
        const lines = stderrPending.split(/\r?\n/);
        stderrPending = lines.pop() ?? '';
        for (const l of lines) options.onStderrLine(l);
      }
    });

    child.on('error', (err) => {
      cleanupTimersAndListeners();
      reject(err);
    });

    child.on('close', (code) => {
      cleanupTimersAndListeners();
      if (options?.onStdoutLine && stdoutPending) {
        options.onStdoutLine(stdoutPending);
        stdoutPending = '';
      }
      if (options?.onStderrLine && stderrPending) {
        options.onStderrLine(stderrPending);
        stderrPending = '';
      }
      if (options?.signal?.aborted) {
        reject(new DOMException('已取消', 'AbortError'));
        return;
      }
      if (timedOut) {
        reject(new Error(`${tool} 执行超时（${options?.timeoutMs}ms）`));
        return;
      }
      const finalStderr =
        sawNoSpace && !stderrTail.includes('No space left')
          ? `No space left on device\n${stderrTail}`
          : stderrTail;
      resolve({
        status: code ?? 1,
        stdout: captureStdout ? Buffer.concat(stdoutChunks) : Buffer.alloc(0),
        stderr: finalStderr
      });
    });

    if (options?.stdinData && child.stdin) {
      child.stdin.end(options.stdinData);
    }
  });
}

export async function runFFmpeg(
  args: string[],
  options?: {
    signal?: AbortSignal;
    timeoutMs?: number;
    onProgressSeconds?: (sec: number) => void;
  }
): Promise<RunResult> {
  const fullArgs = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-nostdin',
    ...(options?.onProgressSeconds ? ['-progress', 'pipe:1'] : []),
    ...args
  ];
  const res = await runTool('ffmpeg', fullArgs, {
    signal: options?.signal,
    timeoutMs: options?.timeoutMs,
    captureStdout: !options?.onProgressSeconds,
    onStdoutLine: options?.onProgressSeconds
      ? (line) => {
          if (line.startsWith('out_time_us=')) {
            const us = Number(line.slice('out_time_us='.length).trim());
            if (Number.isFinite(us)) {
              options.onProgressSeconds!(Math.max(0, us / 1_000_000));
            }
          }
        }
      : undefined
  });

  if (res.status !== 0) {
    const tail = res.stderr.slice(-550);
    if (res.stderr.includes('No space left')) {
      throw new Error(`磁盘空间不足，请腾出空间再试。\n${tail}`);
    }
    throw new Error(`视频处理失败，请检查原片是否可读及编码是否受支持。\n${tail}`);
  }
  return res;
}

// ============================================================================
// Probing Videos & Effect Overlays
// ============================================================================

interface FFprobeStream {
  index?: number;
  codec_type?: string;
  codec_name?: string;
  pix_fmt?: string;
  width?: number;
  height?: number;
  duration?: string;
  disposition?: {
    default?: number;
    attached_pic?: number;
  };
  tags?: Record<string, string>;
  side_data_list?: Array<{ rotation?: number }>;
}

interface FFprobePayload {
  format?: { duration?: string };
  streams?: FFprobeStream[];
}

export async function probeFileJSON(
  filePath: string,
  signal?: AbortSignal
): Promise<FFprobePayload> {
  const res = await runTool(
    'ffprobe',
    ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', filePath],
    { signal }
  );
  if (res.status !== 0) {
    throw new Error(`无法读取媒体信息：${pathBasename(filePath)}\n${res.stderr.slice(-300)}`);
  }
  return JSON.parse(res.stdout.toString('utf8')) as FFprobePayload;
}

function parsePositiveDuration(...candidates: Array<string | number | undefined>): number {
  for (const raw of candidates) {
    if (raw === undefined || raw === null || raw === '') continue;
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return 0;
}

function extractVideoRotation(video: FFprobeStream): number {
  if (Array.isArray(video.side_data_list)) {
    const rotEntry = video.side_data_list.find((d) => typeof d.rotation === 'number');
    if (rotEntry?.rotation != null) return Math.round(rotEntry.rotation);
  }
  if (video.tags?.rotate) {
    return Number.parseInt(video.tags.rotate, 10) || 0;
  }
  return 0;
}

export async function inspectVideo(filePath: string): Promise<{
  duration: number;
  width: number;
  height: number;
  tracks: Track[];
  audio?: number | null;
}> {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  if (!ALLOWED_VIDEO_EXTENSIONS.has(ext)) {
    throw new Error('请选择 MP4、MOV、M4V 或 WebM 视频。');
  }
  const probe = await probeFileJSON(filePath);
  const streams = probe.streams ?? [];
  const video = streams.find(
    (s) => s.codec_type === 'video' && (s.disposition?.attached_pic ?? 0) !== 1
  );
  if (!video || !video.width || !video.height) {
    throw new Error(`文件缺少有效视频轨：${pathBasename(filePath)}`);
  }
  const duration = parsePositiveDuration(probe.format?.duration, video.duration);
  if (duration <= 0) {
    throw new Error(`无法读取视频时长：${pathBasename(filePath)}`);
  }

  const rotation = extractVideoRotation(video);
  const rotated = Math.abs(rotation) % 180 === 90;
  const width = rotated ? video.height : video.width;
  const height = rotated ? video.width : video.height;

  const tracks: Track[] = streams
    .filter((s) => s.codec_type === 'audio' && typeof s.index === 'number')
    .map((s) => {
      const idx = s.index!;
      const parts = [s.tags?.title, s.tags?.language].filter(
        (v): v is string => Boolean(v && v.trim() && v !== 'und')
      );
      return {
        index: idx,
        name: parts.length > 0 ? `音轨 ${idx} ${parts.join(' · ')}` : `音轨 ${idx}`,
        isDefault: (s.disposition?.default ?? 0) === 1
      };
    });

  const selectedAudio = (tracks.find((t) => t.isDefault) ?? tracks[0])?.index ?? null;
  return { duration, width, height, tracks, audio: selectedAudio };
}

export async function inspectEffectOverlay(filePath: string): Promise<{
  duration: number;
  width: number;
  height: number;
  audioTrackOrdinal: number | null;
  hasAlpha: boolean;
  codecName: string;
}> {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  if (!ALLOWED_VIDEO_EXTENSIONS.has(ext)) {
    throw new Error('特效视频仅支持 MP4、MOV、M4V 或 WebM 格式。');
  }
  const probe = await probeFileJSON(filePath);
  const streams = probe.streams ?? [];
  const video = streams.find(
    (s) => s.codec_type === 'video' && (s.disposition?.attached_pic ?? 0) !== 1
  );
  if (!video || !video.width || !video.height) {
    throw new Error(`特效视频缺少有效画面轨：${pathBasename(filePath)}`);
  }

  const duration = parsePositiveDuration(video.duration, probe.format?.duration);
  if (duration <= 0) {
    throw new Error(`无法读取特效视频时长：${pathBasename(filePath)}`);
  }

  const rotation = extractVideoRotation(video);
  const rotated = Math.abs(rotation) % 180 === 90;
  const width = Math.max(2, rotated ? video.height : video.width);
  const height = Math.max(2, rotated ? video.width : video.height);

  const audioStreams = streams.filter((s) => s.codec_type === 'audio');
  let audioTrackOrdinal: number | null = null;
  if (audioStreams.length > 0) {
    const defIdx = audioStreams.findIndex((s) => (s.disposition?.default ?? 0) === 1);
    audioTrackOrdinal = defIdx >= 0 ? defIdx : 0;
  }

  const alphaTag = video.tags?.alpha_mode?.trim();
  const pixFmt = (video.pix_fmt ?? '').toLowerCase();
  const hasAlpha =
    alphaTag === '1' || ALPHA_PIXEL_MARKERS.some((marker) => pixFmt.includes(marker));

  return {
    duration,
    width,
    height,
    audioTrackOrdinal,
    hasAlpha,
    codecName: video.codec_name ?? ''
  };
}

export async function probeAudioDurationSeconds(filePath: string): Promise<number> {
  const probe = await probeFileJSON(filePath);
  const audioStream = (probe.streams ?? []).find((s) => s.codec_type === 'audio');
  return parsePositiveDuration(
    probe.format?.duration,
    audioStream?.duration,
    probe.streams?.[0]?.duration
  );
}

interface AudioStreamProbe {
  indices: number[];
  defaultIndex: number | null;
}

async function probeAudioStreams(
  filePath: string,
  cache?: Map<string, AudioStreamProbe>
): Promise<AudioStreamProbe> {
  const cached = cache?.get(filePath);
  if (cached) return cached;
  const probe = await probeFileJSON(filePath);
  const audioStreams = (probe.streams ?? []).filter(
    (s) => s.codec_type === 'audio' && typeof s.index === 'number'
  );
  const indices = audioStreams.map((s) => s.index!);
  const defaultStream = audioStreams.find((s) => (s.disposition?.default ?? 0) === 1);
  const result: AudioStreamProbe = {
    indices,
    defaultIndex: defaultStream?.index ?? indices[0] ?? null
  };
  cache?.set(filePath, result);
  return result;
}

/**
 * Validates and resolves an audio stream specifier (`requestedTrack`) against the
 * file's actual audio stream indices. Handles both valid absolute FFmpeg stream
 * indices (e.g. `1` when stream 0 is video and stream 1 is audio) and legacy
 * audio-relative ordinals (e.g. `0` stored from `audioTrackOrdinal`), and returns
 * `null` if the file has no audio streams.
 */
export async function resolveValidAudioStreamIndex(
  filePath: string,
  requestedTrack: number | null | undefined,
  cache?: Map<string, AudioStreamProbe>
): Promise<number | null> {
  if (requestedTrack == null) return null;
  try {
    const { indices, defaultIndex } = await probeAudioStreams(filePath, cache);
    if (indices.length === 0) return null;
    if (indices.includes(requestedTrack)) return requestedTrack;
    if (Number.isInteger(requestedTrack) && requestedTrack >= 0 && requestedTrack < indices.length) {
      return indices[requestedTrack];
    }
    return defaultIndex;
  } catch {
    return requestedTrack;
  }
}

// ============================================================================
// Frames, Thumbnails, Audio Extraction & Silence Splitting
// ============================================================================

const THUMBNAIL_EXTRACT_TIMEOUT_MS = 15_000;
const inFlightThumbnails = new Map<string, Promise<string>>();

function isValidJPEG(buf: Buffer): boolean {
  return buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8;
}

function hasValidCachedJPEG(filePath: string): boolean {
  try {
    const st = fs.statSync(filePath);
    if (st.size < 4) return false;
    const fd = fs.openSync(filePath, 'r');
    try {
      const header = Buffer.alloc(2);
      const n = fs.readSync(fd, header, 0, 2, 0);
      return n === 2 && header[0] === 0xff && header[1] === 0xd8;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

function clampFrameSecond(source: Source, second: number): number {
  const safeSecond = Number.isFinite(second) ? Math.max(0, second) : 0;
  if (Number.isFinite(source.duration) && source.duration > 0) {
    return Math.max(0, Math.min(safeSecond, Math.max(0, source.duration - 0.12)));
  }
  return safeSecond;
}

async function runSingleFrameJPEG(
  inputPath: string,
  opts: {
    fastSeek?: number;
    accurateSeek?: number;
    signal?: AbortSignal;
    timeoutMs?: number;
  }
): Promise<Buffer> {
  const args: string[] = [];
  if (opts.fastSeek != null && opts.fastSeek > 0) {
    args.push('-ss', opts.fastSeek.toFixed(3));
  }
  args.push('-i', inputPath);
  if (opts.accurateSeek != null && opts.accurateSeek > 0) {
    args.push('-ss', opts.accurateSeek.toFixed(3));
  }
  args.push(
    '-map',
    '0:V:0',
    '-frames:v',
    '1',
    '-vf',
    'scale=480:480:force_original_aspect_ratio=decrease,format=yuvj420p',
    '-c:v',
    'mjpeg',
    '-strict',
    '-1',
    '-q:v',
    '4',
    '-f',
    'image2pipe',
    'pipe:1'
  );
  const res = await runFFmpeg(args, {
    signal: opts.signal,
    timeoutMs: opts.timeoutMs ?? THUMBNAIL_EXTRACT_TIMEOUT_MS
  });
  return res.stdout;
}

export async function extractFrameJPEG(
  source: Source,
  second: number,
  signal?: AbortSignal
): Promise<Buffer> {
  if (!fs.existsSync(source.path)) return Buffer.alloc(0);
  const ts = clampFrameSecond(source, second);
  try {
    const primary = await runSingleFrameJPEG(source.path, { fastSeek: ts, signal });
    if (isValidJPEG(primary)) return primary;
  } catch (err) {
    if (signal?.aborted) throw err;
  }

  // Fallback: hybrid seek (fast seek 2s earlier, then accurate decode to exact timestamp)
  if (ts > 0.25) {
    const fast = Math.max(0, ts - 2);
    const accurate = Math.max(0, ts - fast);
    try {
      const hybrid = await runSingleFrameJPEG(source.path, {
        fastSeek: fast,
        accurateSeek: accurate,
        signal
      });
      if (isValidJPEG(hybrid)) return hybrid;
    } catch (err) {
      if (signal?.aborted) throw err;
    }
  }

  return Buffer.alloc(0);
}

export async function ensureThumbnailCached(
  source: Source,
  second: number,
  storageRoot = getStorageRoot()
): Promise<string> {
  const dst = thumbnailPath(source.hash, second, storageRoot);
  if (hasValidCachedJPEG(dst)) return dst;
  if (!fs.existsSync(source.path)) return '';

  const existing = inFlightThumbnails.get(dst);
  if (existing) return await existing;

  const work = (async (): Promise<string> => {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    const ts = clampFrameSecond(source, second);

    // Attempt 1: exact requested timestamp (includes hybrid-seek fallback)
    let jpg = await extractFrameJPEG(source, ts);

    // Attempt 2: step back slightly in case audio outlasts video stream or seek landed past last video frame
    if (!isValidJPEG(jpg) && ts > 0.5) {
      for (const fallbackSec of [Math.max(0, ts - 0.6), Math.max(0, ts - 2.0)]) {
        jpg = await extractFrameJPEG(source, fallbackSec);
        if (isValidJPEG(jpg)) break;
      }
    }

    // Attempt 3: first decodable frame with no seek so playable videos never end up blank
    if (!isValidJPEG(jpg)) {
      try {
        jpg = await runSingleFrameJPEG(source.path, {});
      } catch {
        jpg = Buffer.alloc(0);
      }
    }

    if (!isValidJPEG(jpg)) return '';

    const tmp = `${dst}.${crypto.randomUUID()}.tmp`;
    try {
      fs.writeFileSync(tmp, jpg);
      fs.renameSync(tmp, dst);
      return dst;
    } catch (err) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // ignore cleanup error
      }
      throw err;
    }
  })().finally(() => {
    if (inFlightThumbnails.get(dst) === work) {
      inFlightThumbnails.delete(dst);
    }
  });

  inFlightThumbnails.set(dst, work);
  return await work;
}

export async function extractAudioFLAC(
  source: Source,
  start: number,
  length: number,
  signal?: AbortSignal
): Promise<Buffer> {
  if (source.audio == null) return Buffer.alloc(0);
  const res = await runFFmpeg(
    [
      '-ss',
      String(start),
      '-i',
      source.path,
      '-t',
      String(length),
      '-map',
      `0:${source.audio}`,
      '-ac',
      '1',
      '-ar',
      '16000',
      '-c:a',
      'flac',
      '-f',
      'flac',
      'pipe:1'
    ],
    { signal }
  );
  return res.stdout;
}

export async function extractAudioWAV(
  source: Source,
  start: number,
  length: number,
  destinationPath: string,
  signal?: AbortSignal
): Promise<void> {
  if (source.audio == null) return;
  await runFFmpeg(
    [
      '-y',
      '-ss',
      String(start),
      '-i',
      source.path,
      '-t',
      String(length),
      '-map',
      `0:${source.audio}`,
      '-ac',
      '1',
      '-ar',
      '16000',
      '-c:a',
      'pcm_s16le',
      '-f',
      'wav',
      destinationPath
    ],
    { signal }
  );
}

export async function computeSilenceChunkLength(
  source: Source,
  start: number,
  signal?: AbortSignal
): Promise<number> {
  const remaining = source.duration - start;
  if (remaining <= 125 || source.audio == null) {
    return remaining;
  }
  const res = await runFFmpeg(
    [
      '-ss',
      String(start + 115),
      '-i',
      source.path,
      '-t',
      '5',
      '-map',
      `0:${source.audio}`,
      '-ac',
      '1',
      '-ar',
      '8000',
      '-f',
      's16le',
      'pipe:1'
    ],
    { signal }
  );
  const buf = res.stdout;
  const totalSamples = Math.floor(buf.length / 2);
  const blockSamples = 800; // 100ms at 8000 Hz
  const blockCount = Math.floor(totalSamples / blockSamples);
  if (blockCount <= 0) return 120;

  let quietest = 0;
  let minEnergy = Infinity;
  for (let b = 0; b < blockCount; b++) {
    let energy = 0;
    const base = b * blockSamples;
    for (let s = 0; s < blockSamples; s++) {
      energy += Math.abs(buf.readInt16LE((base + s) * 2));
    }
    if (energy < minEnergy) {
      minEnergy = energy;
      quietest = b;
    }
  }
  return 115 + quietest / 10 + 0.05;
}

// ============================================================================
// Hardware H.264 Encoder Probing (Cross-Platform)
// ============================================================================

let cachedHardwareEncoder: string[] | null | undefined;

export function invalidateHardwareEncoderCache(): void {
  cachedHardwareEncoder = null;
}

async function smokeTestVideoEncoder(videoArgs: string[]): Promise<boolean> {
  try {
    const res = await runTool(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-nostdin',
        '-f',
        'lavfi',
        '-i',
        'color=c=black:s=64x64:r=30',
        '-frames:v',
        '1',
        '-pix_fmt',
        'yuv420p',
        ...videoArgs,
        '-f',
        'null',
        '-'
      ],
      { timeoutMs: 5000, captureStdout: false }
    );
    return res.status === 0;
  } catch {
    return false;
  }
}

export async function getPreferredHardwareVideoArgs(): Promise<string[] | null> {
  if (cachedHardwareEncoder !== undefined) return cachedHardwareEncoder;
  if (process.env.DRAMACUT_DISABLE_HW_ENCODE === '1') {
    cachedHardwareEncoder = null;
    return null;
  }

  let availableEncoders = '';
  try {
    const res = await runTool('ffmpeg', ['-hide_banner', '-encoders'], { timeoutMs: 5000 });
    availableEncoders = res.stdout.toString('utf8');
  } catch {
    cachedHardwareEncoder = null;
    return null;
  }

  const candidates: Array<{ name: string; args: string[] }> = [];
  if (process.platform === 'darwin') {
    candidates.push({
      name: 'h264_videotoolbox',
      args: [
        '-c:v',
        'h264_videotoolbox',
        '-allow_sw',
        '1',
        '-q:v',
        '68',
        '-profile:v',
        'high',
        '-video_track_timescale',
        '30000'
      ]
    });
  } else if (process.platform === 'win32') {
    candidates.push(
      {
        name: 'h264_nvenc',
        args: [
          '-c:v',
          'h264_nvenc',
          '-preset',
          'p4',
          '-cq',
          '21',
          '-profile:v',
          'high',
          '-video_track_timescale',
          '30000'
        ]
      },
      {
        name: 'h264_qsv',
        args: [
          '-c:v',
          'h264_qsv',
          '-global_quality',
          '22',
          '-profile:v',
          'high',
          '-video_track_timescale',
          '30000'
        ]
      },
      {
        name: 'h264_amf',
        args: [
          '-c:v',
          'h264_amf',
          '-quality',
          'balanced',
          '-profile:v',
          'high',
          '-video_track_timescale',
          '30000'
        ]
      }
    );
  } else if (process.platform === 'linux') {
    candidates.push({
      name: 'h264_nvenc',
      args: [
        '-c:v',
        'h264_nvenc',
        '-preset',
        'p4',
        '-cq',
        '21',
        '-profile:v',
        'high',
        '-video_track_timescale',
        '30000'
      ]
    });
  }

  for (const cand of candidates) {
    if (!availableEncoders.includes(cand.name)) continue;
    if (await smokeTestVideoEncoder(cand.args)) {
      cachedHardwareEncoder = cand.args;
      return cachedHardwareEncoder;
    }
  }

  cachedHardwareEncoder = null;
  return null;
}

export function softwareVideoArgs(withHighProfile = true): string[] {
  return [
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '20',
    ...(withHighProfile ? ['-profile:v', 'high'] : []),
    '-video_track_timescale',
    '30000'
  ];
}

// ============================================================================
// Timeline / Cross-Episode Render (Two-stage concat)
// ============================================================================

export async function renderTimeline(params: {
  clips: Clip[];
  sources: Source[];
  destination: string;
  resolution: ExportResolution;
  signal?: AbortSignal;
  onProgress?: (fraction: number, label: string) => void;
}): Promise<void> {
  const { clips, sources, destination, resolution, signal, onProgress } = params;
  if (clips.length === 0) throw new Error('当前时间线没有片段可导出。');

  const sourceMap = new Map(sources.map((s) => [s.id, s]));
  const destResolved = path.resolve(destination);
  for (const clip of clips) {
    const src = sourceMap.get(clip.source);
    if (!src) throw new Error('找不到剪辑片段对应的原片记录。');
    if (path.resolve(src.path) === destResolved) {
      throw new Error('不能覆盖原片文件。请更换保存位置或文件名。');
    }
    if (
      !Number.isFinite(clip.pick.start) ||
      !Number.isFinite(clip.pick.end) ||
      clip.pick.start < 0 ||
      clip.pick.end > src.duration + 0.001 ||
      clipLength(clip) < 0.1
    ) {
      throw new Error('剪辑片段起止时间无效（至少 0.1 秒且不得超出原片长度）。');
    }
  }

  // Verify referenced source hashes
  const seenSources = new Set<string>();
  for (const clip of clips) {
    if (seenSources.has(clip.source)) continue;
    seenSources.add(clip.source);
    const src = sourceMap.get(clip.source)!;
    if (!matchesFileHash(src.path, src.hash)) {
      throw new Error(`原片文件缺失或内容已变更：${pathBasename(src.path)}`);
    }
  }

  const firstSrc = sourceMap.get(clips[0].source)!;
  const { width, height } = resolveExportDimensions(resolution, firstSrc.width, firstSrc.height);
  const filter = `scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p`;

  const tempDir = createTempWorkDir('dramacut-render-');
  try {
    const hwArgs = await getPreferredHardwareVideoArgs();
    const audioProbeCache = new Map<string, AudioStreamProbe>();
    const resolvedClipAudio = new Map<number, number | null>();
    for (let i = 0; i < clips.length; i++) {
      if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
      const clip = clips[i];
      const src = sourceMap.get(clip.source)!;
      resolvedClipAudio.set(
        i,
        await resolveValidAudioStreamIndex(src.path, clip.audio, audioProbeCache)
      );
    }

    const encodeAll = async (useHardware: boolean) => {
      const videoArgs = useHardware && hwArgs ? hwArgs : softwareVideoArgs(false);
      for (let i = 0; i < clips.length; i++) {
        if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
        const clip = clips[i];
        const src = sourceMap.get(clip.source)!;
        const len = clipLength(clip);
        const segOut = path.join(tempDir, `${i}.mp4`);
        onProgress?.((i / (clips.length + 1)) * 0.9, `正在编码片段 (${i + 1}/${clips.length})`);

        const audioIdx = resolvedClipAudio.get(i) ?? null;
        if (audioIdx != null) {
          await runFFmpeg(
            [
              '-ss',
              String(clip.pick.start),
              '-i',
              src.path,
              '-t',
              String(len),
              '-y',
              '-map',
              '0:V:0',
              '-map',
              `0:${audioIdx}`,
              '-map_metadata',
              '-1',
              '-vf',
              filter,
              '-af',
              'aresample=48000,apad',
              '-ac',
              '2',
              '-ar',
              '48000',
              ...videoArgs,
              '-c:a',
              'aac',
              '-b:a',
              '160k',
              segOut
            ],
            { signal }
          );
        } else {
          await runFFmpeg(
            [
              '-ss',
              String(clip.pick.start),
              '-i',
              src.path,
              '-f',
              'lavfi',
              '-i',
              'anullsrc=r=48000:cl=stereo',
              '-t',
              String(len),
              '-y',
              '-map',
              '0:V:0',
              '-map',
              '1:a',
              '-map_metadata',
              '-1',
              '-vf',
              filter,
              '-af',
              'aresample=48000,apad',
              '-ac',
              '2',
              '-ar',
              '48000',
              ...videoArgs,
              '-c:a',
              'aac',
              '-b:a',
              '160k',
              segOut
            ],
            { signal }
          );
        }
      }
    };

    try {
      await encodeAll(Boolean(hwArgs));
    } catch (err) {
      if ((err as Error)?.name === 'AbortError' || signal?.aborted) throw err;
      if (hwArgs) {
        for (const f of fs.readdirSync(tempDir)) {
          if (f.endsWith('.mp4')) fs.rmSync(path.join(tempDir, f), { force: true });
        }
        await encodeAll(false);
        invalidateHardwareEncoderCache();
      } else {
        throw err;
      }
    }

    const cutsPath = path.join(tempDir, 'cuts.txt');
    const lines = clips.map((_, idx) => `file '${idx}.mp4'`).join('\n');
    fs.writeFileSync(cutsPath, lines, 'utf8');

    fs.mkdirSync(path.dirname(destination), { recursive: true });
    const staging = path.join(path.dirname(destination), `.${crypto.randomUUID()}.mp4`);
    let moved = false;
    try {
      onProgress?.(0.95, '正在无损封装成片…');
      await runFFmpeg(
        ['-y', '-f', 'concat', '-safe', '1', '-i', cutsPath, '-c', 'copy', '-movflags', '+faststart', staging],
        { signal }
      );
      fs.renameSync(staging, destination);
      moved = true;
    } finally {
      if (!moved) {
        try {
          fs.rmSync(staging, { force: true });
        } catch {
          // ignore cleanup error
        }
      }
    }
    onProgress?.(1.0, '导出完成');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

// ============================================================================
// Stitch Two-Stage Batch Render (Unique Pre-encode + Loudness Norm + Lossless Concat)
// ============================================================================

async function measureNormalizationGainDB(
  slice: StitchResolvedSlice,
  resolvedAudioStreamIndex?: number | null,
  signal?: AbortSignal
): Promise<number> {
  const audioIdx =
    resolvedAudioStreamIndex !== undefined ? resolvedAudioStreamIndex : slice.audioTrack;
  if (slice.muted || audioIdx == null) return 0;
  try {
    const res = await runFFmpeg(
      [
        '-ss',
        slice.start.toFixed(3),
        '-t',
        slice.duration.toFixed(3),
        '-i',
        slice.path,
        '-map',
        `0:${audioIdx}`,
        '-ac',
        '1',
        '-ar',
        '8000',
        '-f',
        's16le',
        'pipe:1'
      ],
      { signal }
    );
    const buf = res.stdout;
    const count = Math.floor(buf.length / 2);
    if (count <= 0) return 0;

    let sumSq = 0;
    let peakAbs = 0;
    for (let i = 0; i < count; i++) {
      const absVal = Math.abs(buf.readInt16LE(i * 2));
      if (absVal > peakAbs) peakAbs = absVal;
      const norm = absVal / 32768.0;
      sumSq += norm * norm;
    }
    if (peakAbs < 32) return 0;
    const rmsDB = 10 * Math.log10(Math.max(1e-10, sumSq / count));
    const peakDB = 20 * Math.log10(Math.max(1e-5, peakAbs / 32768.0));
    const rawGain = -18.0 - rmsDB;
    const gain =
      rawGain > 0
        ? Math.min(15.0, Math.min(rawGain, Math.max(0.0, -0.8 - peakDB)))
        : Math.max(-15.0, rawGain);
    return Math.abs(gain) < 0.25 ? 0 : gain;
  } catch (err) {
    if ((err as Error)?.name === 'AbortError' || signal?.aborted) throw err;
    return 0;
  }
}

export async function renderStitchBatch(params: {
  tasks: Array<{ destination: string; slices: StitchResolvedSlice[] }>;
  resolution: ExportResolution;
  aspectFit: StitchAspectFitMode;
  normalizeAudio: boolean;
  signal?: AbortSignal;
  onProgress?: (phase: string) => void;
  onTaskComplete?: (index: number, destination: string) => void | Promise<void>;
}): Promise<void> {
  const { tasks, resolution, aspectFit, normalizeAudio, signal, onProgress, onTaskComplete } = params;
  if (tasks.length === 0) return;

  const uniqueSlices: StitchResolvedSlice[] = [];
  const sliceIndexByKey = new Map<string, number>();
  const taskSliceIndices: number[][] = [];
  let firstSlice: StitchResolvedSlice | null = null;

  for (const task of tasks) {
    if (task.slices.length === 0) throw new Error('拼接组合缺少有效片段。');
    const indices: number[] = [];
    for (const slice of task.slices) {
      if (!Number.isFinite(slice.start) || !Number.isFinite(slice.duration) || slice.start < 0 || slice.duration < 0.1) {
        throw new Error('拼接片段起止时间无效（长度不能小于 0.1 秒）。');
      }
      if (!fs.existsSync(slice.path)) throw new Error(`原片不存在：${pathBasename(slice.path)}`);
      if (path.resolve(slice.path) === path.resolve(task.destination)) {
        throw new Error('输出路径不能与源素材文件相同。');
      }
      if (!firstSlice) firstSlice = slice;
      const key = roundedSliceKey(slice);
      let idx = sliceIndexByKey.get(key);
      if (idx == null) {
        idx = uniqueSlices.length;
        sliceIndexByKey.set(key, idx);
        uniqueSlices.push(slice);
      }
      indices.push(idx);
    }
    taskSliceIndices.push(indices);
  }

  const { width, height } = resolveExportDimensions(
    resolution,
    firstSlice?.width ?? 720,
    firstSlice?.height ?? 1280
  );
  const blurW = Math.max(64, Math.floor(width / 6 / 2) * 2);
  const blurH = Math.max(64, Math.floor(height / 6 / 2) * 2);

  const buildVideoFilter = () => {
    if (aspectFit === '居中黑边') {
      return `[0:V:0]scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p[vout]`;
    }
    return `[0:V:0]split=2[bg][fg];[bg]scale=${blurW}:${blurH}:force_original_aspect_ratio=increase,crop=${blurW}:${blurH},gblur=sigma=10,scale=${width}:${height},setsar=1[bgb];[fg]scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1[fgs];[bgb][fgs]overlay=(W-w)/2:(H-h)/2,setsar=1,fps=30,format=yuv420p[vout]`;
  };

  const tempDir = createTempWorkDir('dramacut-stitch-');
  try {
    const hwArgs = await getPreferredHardwareVideoArgs();
    const audioProbeCache = new Map<string, AudioStreamProbe>();
    const resolvedAudioIndices = new Map<number, number | null>();
    for (let i = 0; i < uniqueSlices.length; i++) {
      if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
      const slice = uniqueSlices[i];
      const audioIdx = slice.muted
        ? null
        : await resolveValidAudioStreamIndex(slice.path, slice.audioTrack, audioProbeCache);
      resolvedAudioIndices.set(i, audioIdx);
    }

    const gains = new Map<number, number>();
    if (normalizeAudio) {
      for (let i = 0; i < uniqueSlices.length; i++) {
        if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
        gains.set(
          i,
          await measureNormalizationGainDB(
            uniqueSlices[i],
            resolvedAudioIndices.get(i) ?? null,
            signal
          )
        );
      }
    }

    const encodeUniqueSlices = async (useHardware: boolean) => {
      const videoArgs = useHardware && hwArgs ? hwArgs : softwareVideoArgs(true);
      const vf = buildVideoFilter();
      for (let i = 0; i < uniqueSlices.length; i++) {
        if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
        const slice = uniqueSlices[i];
        onProgress?.(`阶段 1/2 标准化预编码唯一片段 (${i + 1}/${uniqueSlices.length})`);
        const outSeg = path.join(tempDir, `u_${i}.mp4`);
        const durStr = slice.duration.toFixed(3);
        const startStr = slice.start.toFixed(3);

        const audioIdx = resolvedAudioIndices.get(i) ?? null;
        if (!slice.muted && audioIdx != null) {
          const gainDB = gains.get(i) ?? 0;
          const normChain = Math.abs(gainDB) >= 0.25 ? `volume=${gainDB.toFixed(2)}dB,` : '';
          const filterComplex = `${vf};[0:${audioIdx}]${normChain}aresample=48000,asetpts=PTS-STARTPTS,apad,atrim=0:${durStr},asetpts=PTS-STARTPTS[aout]`;
          await runFFmpeg(
            [
              '-y',
              '-ss',
              startStr,
              '-t',
              durStr,
              '-i',
              slice.path,
              '-filter_complex',
              filterComplex,
              '-map',
              '[vout]',
              '-map',
              '[aout]',
              '-map_metadata',
              '-1',
              '-ac',
              '2',
              '-ar',
              '48000',
              ...videoArgs,
              '-c:a',
              'aac',
              '-b:a',
              '160k',
              outSeg
            ],
            { signal }
          );
        } else {
          const filterComplex = `${vf};[1:a]aresample=48000,atrim=0:${durStr},asetpts=PTS-STARTPTS[aout]`;
          await runFFmpeg(
            [
              '-y',
              '-ss',
              startStr,
              '-t',
              durStr,
              '-i',
              slice.path,
              '-f',
              'lavfi',
              '-i',
              'anullsrc=r=48000:cl=stereo',
              '-filter_complex',
              filterComplex,
              '-map',
              '[vout]',
              '-map',
              '[aout]',
              '-map_metadata',
              '-1',
              '-ac',
              '2',
              '-ar',
              '48000',
              ...videoArgs,
              '-c:a',
              'aac',
              '-b:a',
              '160k',
              outSeg
            ],
            { signal }
          );
        }
      }
    };

    try {
      await encodeUniqueSlices(Boolean(hwArgs));
    } catch (err) {
      if ((err as Error)?.name === 'AbortError' || signal?.aborted) throw err;
      if (hwArgs) {
        for (const f of fs.readdirSync(tempDir)) {
          if (f.startsWith('u_') && f.endsWith('.mp4')) fs.rmSync(path.join(tempDir, f), { force: true });
        }
        await encodeUniqueSlices(false);
        invalidateHardwareEncoderCache();
      } else {
        throw err;
      }
    }

    // Stage 2: Lossless stream-copy concat
    for (let tIdx = 0; tIdx < tasks.length; tIdx++) {
      if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
      onProgress?.(`阶段 2/2 无损秒拼输出成片 (${tIdx + 1}/${tasks.length})`);
      const listPath = path.join(tempDir, `combo_${tIdx}.txt`);
      const listBody = taskSliceIndices[tIdx].map((u) => `file 'u_${u}.mp4'`).join('\n');
      fs.writeFileSync(listPath, listBody, 'utf8');

      const dest = tasks[tIdx].destination;
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const staging = path.join(path.dirname(dest), `.${crypto.randomUUID()}.mp4`);
      let moved = false;
      try {
        await runFFmpeg(
          ['-y', '-f', 'concat', '-safe', '1', '-i', listPath, '-c', 'copy', '-movflags', '+faststart', staging],
          { signal }
        );
        fs.renameSync(staging, dest);
        moved = true;
      } finally {
        if (!moved) {
          try {
            fs.rmSync(staging, { force: true });
          } catch {
            // ignore cleanup error
          }
        }
      }
      await onTaskComplete?.(tIdx, dest);
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}
