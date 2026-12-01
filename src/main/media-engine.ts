import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import type {
  Clip,
  DedupProfile,
  ExportResolution,
  Source,
  StitchAspectFitMode,
  StitchResolvedSlice,
  Track
} from '../shared/types';
import { resolveExportDimensions } from '../shared/types';
import {
  applyDedupQualityJitter,
  buildDedupAudioFilter,
  buildDedupBaseVideoFilter,
  computeDedupTrimWindow,
  dedupProfileShortLabel,
  generateDedupRecipe,
  normalizeDedupProfile,
  resolveStitchVariantCount,
  type DedupRecipe
} from '../shared/dedup-engine';
import { clipLength } from '../shared/montage-engine';
import { roundedSliceKey } from '../shared/stitch-combiner';
import { pathBasename } from '../shared/theme';
import {
  cleanupTempWorkDir,
  createTempWorkDir,
  isSameFilePath,
  matchesFileHash,
  renameFileWithRetrySync,
  thumbnailPath
} from './disk-and-secrets';
import { getStorageRoot, resolveBinaryPath } from './paths';
import {
  computeSoftwareThreadLimit,
  isNVENCConcurrencyError,
  runConcurrentPool
} from './render-pool';

export const ALLOWED_VIDEO_EXTENSIONS = new Set(['mp4', 'mov', 'm4v', 'webm']);
const ALPHA_PIXEL_MARKERS = ['argb', 'rgba', 'abgr', 'bgra', 'yuva', 'gbrap', 'ayuv', 'pal8'];

export interface RunResult {
  status: number;
  stdout: Buffer;
  stderr: string;
}

const MAX_STDERR_BYTES = 64 * 1024;
const activeToolProcesses = new Set<ChildProcess>();
const activeExportStagingFiles = new Set<string>();

export function registerActiveExportStaging(filePath: string): () => void {
  if (!filePath) return () => {};
  activeExportStagingFiles.add(filePath);
  return () => {
    activeExportStagingFiles.delete(filePath);
  };
}

export function cleanupActiveExportStagingFiles(): void {
  for (const f of Array.from(activeExportStagingFiles)) {
    activeExportStagingFiles.delete(f);
    try {
      if (fs.existsSync(f)) fs.rmSync(f, { force: true });
    } catch {
      // ignore locked staging file
    }
  }
}

export function registerActiveToolProcess(child: ChildProcess): () => void {
  activeToolProcesses.add(child);
  const cleanup = () => activeToolProcesses.delete(child);
  child.once('close', cleanup);
  child.once('error', cleanup);
  return cleanup;
}

function forceKillProcessTree(child: ChildProcess): void {
  try {
    if (process.platform === 'win32' && child.pid) {
      spawn('taskkill', ['/F', '/T', '/PID', String(child.pid)], {
        stdio: 'ignore',
        windowsHide: true
      }).unref?.();
    } else {
      child.kill('SIGKILL');
    }
  } catch {
    // ignore already-exited child
  }
}

export function killAllActiveTools(options?: { immediateKill?: boolean }): void {
  const immediateKill = Boolean(options?.immediateKill);
  for (const child of Array.from(activeToolProcesses)) {
    if (immediateKill) {
      // During app will-quit / dispose, an unref'd timer never fires before process exit (QA-P0-04):
      // immediately force-terminate child processes so ffmpeg / whisper-cli cannot escape as orphans.
      forceKillProcessTree(child);
      activeToolProcesses.delete(child);
      continue;
    }
    try {
      child.kill('SIGTERM');
    } catch {
      // ignore
    }
    const killTimer = setTimeout(() => {
      try {
        if (child.exitCode === null && child.signalCode === null) {
          forceKillProcessTree(child);
        }
      } catch {
        // ignore
      }
    }, 1500);
    killTimer.unref?.();
  }
  if (immediateKill) {
    cleanupActiveExportStagingFiles();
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
    maxStdoutBytes?: number;
    onStderrLine?: (line: string) => void;
    onStdoutLine?: (line: string) => void;
  }
): Promise<RunResult> {
  if (options?.signal?.aborted) {
    throw new DOMException('已取消', 'AbortError');
  }
  const binPath = resolveBinaryPath(tool);
  const captureStdout = options?.captureStdout !== false;
  const maxStdoutBytes = options?.maxStdoutBytes ?? 512 * 1024 * 1024; // 512 MB hard cap against runaway stdout OOM
  // On Linux, inject bundled `../lib` into LD_LIBRARY_PATH only when binPath is a bundled/custom path (not system /usr/bin) (BUG-071)
  let spawnEnv: NodeJS.ProcessEnv | undefined;
  if (process.platform === 'linux' && path.isAbsolute(binPath) && !binPath.startsWith('/usr/')) {
    const bundledLibDir = path.resolve(path.dirname(binPath), '..', 'lib');
    if (fs.existsSync(bundledLibDir)) {
      const prevLd = process.env.LD_LIBRARY_PATH || '';
      spawnEnv = {
        ...process.env,
        LD_LIBRARY_PATH: prevLd ? `${bundledLibDir}:${prevLd}` : bundledLibDir
      };
    }
  }
  return await new Promise<RunResult>((resolve, reject) => {
    const child = spawn(binPath, args, {
      stdio: [options?.stdinData ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      windowsHide: true,
      ...(spawnEnv ? { env: spawnEnv } : {})
    });
    const unregister = registerActiveToolProcess(child);

    const stdoutChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stdoutOverflow = false;
    let stderrTail = '';
    let sawNoSpace = false;
    let stderrPending = '';
    let stdoutPending = '';
    let timedOut = false;
    let decodeStorm = false;
    let decodeErrorBurst = 0;
    let lastDecodeErrorAt = 0;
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
            if (child.exitCode === null && child.signalCode === null) {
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
      if (captureStdout && !stdoutOverflow) {
        if (stdoutBytes + chunk.length > maxStdoutBytes) {
          stdoutOverflow = true;
          stdoutChunks.length = 0;
          terminateChild();
        } else {
          stdoutChunks.push(chunk);
          stdoutBytes += chunk.length;
        }
      }
      if (options?.onStdoutLine) {
        stdoutPending += chunk.toString('utf8');
        const lines = stdoutPending.split(/\r?\n/);
        stdoutPending = lines.pop() ?? '';
        for (const l of lines) {
          // Under `-loglevel error`, FFmpeg emits progress on stdout (`out_time_us=`/`out_time_ms=`) instead of stderr `frame=`; reset burst counter on real forward progress (QA-P3-07)
          if (tool === 'ffmpeg' && (l.startsWith('out_time_us=') || l.startsWith('out_time_ms='))) {
            decodeErrorBurst = 0;
          }
          options.onStdoutLine(l);
        }
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      if (text.includes('No space left')) sawNoSpace = true;
      stderrTail += text;
      if (stderrTail.length > MAX_STDERR_BYTES) {
        stderrTail = stderrTail.slice(-MAX_STDERR_BYTES);
      }
      // Circuit-breaker against FFmpeg `-loop 1` infinite decode error storm on corrupt inputs (BUG-001)
      // Uses a sliding 2.5s burst window so isolated decoder warnings over long videos under `-loglevel error` never falsely trip (QA-P3-07)
      if (tool === 'ffmpeg' && !decodeStorm) {
        const errHits = text.match(
          /Invalid PNG signature|Decoding error|Error while decoding stream|inflate returned error|Error submitting packet to decoder|Invalid data found when processing input|corrupt/gi
        );
        if (errHits && errHits.length > 0) {
          const nowMs = performance.now();
          if (lastDecodeErrorAt > 0 && nowMs - lastDecodeErrorAt > 2500) {
            decodeErrorBurst = 0;
          }
          lastDecodeErrorAt = nowMs;
          decodeErrorBurst += errHits.length;
          if (decodeErrorBurst >= 120) {
            decodeStorm = true;
            terminateChild();
          }
        } else if (text.includes('frame=') && text.includes('time=')) {
          decodeErrorBurst = 0;
        }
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
      if (stdoutOverflow) {
        reject(new Error(`${tool} 标准输出超过安全内存上限（${Math.round(maxStdoutBytes / (1024 * 1024))} MB），已自动中止。`));
        return;
      }
      if (decodeStorm) {
        reject(new Error('输入素材已损坏或格式无效，检测到 FFmpeg 连续解码异常，已自动中止导出。'));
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

/**
 * Builds a compact 16-char staging filename (`.dc_<8hex>.mp4`) so staging files
 * never overflow Windows legacy MAX_PATH (260 chars) in deep export folders (DESK-006).
 */
export function makeCompactStagingPath(destination: string): string {
  return path.join(path.dirname(destination), `.dc_${crypto.randomBytes(4).toString('hex')}.mp4`);
}

/**
 * Pre-checks free disk space on the filesystem hosting `targetDir` via `fs.statfsSync`
 * (gracefully skipped when the platform/mount does not support statfs) so renders and
 * large model downloads fail fast with an actionable Chinese error instead of burning
 * minutes before hitting ENOSPC (QA-P2-11).
 */
export function assertSufficientDiskSpace(
  targetDir: string,
  requiredBytes: number,
  actionLabel = '写入导出文件'
): void {
  if (!Number.isFinite(requiredBytes) || requiredBytes <= 0) return;
  const statfsFn = (fs as unknown as {
    statfsSync?: (p: string) => { bavail?: number | bigint; bsize?: number | bigint };
  }).statfsSync;
  if (typeof statfsFn !== 'function') return;

  let probeDir = path.resolve(targetDir);
  while (!fs.existsSync(probeDir)) {
    const parent = path.dirname(probeDir);
    if (!parent || parent === probeDir) return;
    probeDir = parent;
  }

  let availableBytes: number | null = null;
  try {
    const info = statfsFn(probeDir);
    const bavail = Number(info?.bavail);
    const bsize = Number(info?.bsize);
    if (Number.isFinite(bavail) && Number.isFinite(bsize) && bavail >= 0 && bsize > 0) {
      availableBytes = bavail * bsize;
    }
  } catch {
    return;
  }

  if (availableBytes !== null && availableBytes < requiredBytes) {
    const availMB = Math.max(0, Math.floor(availableBytes / (1024 * 1024)));
    const needMB = Math.max(1, Math.ceil(requiredBytes / (1024 * 1024)));
    throw new Error(
      `磁盘剩余空间不足（当前可用约 ${availMB} MB，${actionLabel}至少需要约 ${needMB} MB），请清理磁盘空间或更换其他磁盘目录后重试。`
    );
  }
}

/**
 * Validates destination folder writability (via real probe write/unlink so Windows NTFS ACLs
 * and Controlled Folder Access are accurately detected), available disk space, and Windows
 * MAX_PATH budget BEFORE starting lengthy FFmpeg renders (DESK-006 / DESK-007 / QA-P2-11).
 */
export function assertWritableExportDir(
  destinationFilePath: string,
  platform: NodeJS.Platform = process.platform,
  minFreeBytes = 32 * 1024 * 1024
): void {
  const resolvedDest = path.resolve(destinationFilePath);
  const dir = path.dirname(resolvedDest);
  if (platform === 'win32' && (dir.length >= 235 || resolvedDest.length >= 255)) {
    throw new Error(
      '目标导出路径过长（超出 Windows 260 字符传统路径上限），请将导出目录切换至较浅路径（例如 D:\\幕剪成品）或缩短项目名称后重试。'
    );
  }
  try {
    fs.mkdirSync(dir, { recursive: true });
    // Real create+unlink probe reliably catches Windows NTFS ACL / Controlled Folder Access
    // where fs.accessSync(dir, W_OK) can return false positives (QA-P2-11)
    const probePath = path.join(dir, `.dc_wprobe_${crypto.randomBytes(4).toString('hex')}.tmp`);
    const fd = fs.openSync(probePath, 'wx');
    try {
      fs.closeSync(fd);
    } finally {
      try {
        fs.unlinkSync(probePath);
      } catch {
        // ignore cleanup error
      }
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'EROFS') {
      throw new Error('导出目录位于只读文件系统，无法写入成片，请更换其他导出目录。');
    }
    if (code === 'EACCES' || code === 'EPERM') {
      const hint =
        platform === 'darwin'
          ? '请在「系统设置 → 隐私与安全性 → 文件与文件夹」中授予幕剪访问权限，或更换有写入权限的导出目录。'
          : '请更换有写入权限的导出目录，或检查目标文件夹是否被设为只读/受系统保护。';
      throw new Error(`目标导出目录没有写入权限。${hint}`);
    }
    if (code === 'ENOSPC') {
      throw new Error('磁盘空间不足，无法创建或写入导出文件，请清理磁盘空间后重试。');
    }
    if (code === 'ENAMETOOLONG') {
      throw new Error('目标文件路径过长，请更换较浅目录或缩短成片名称后重试。');
    }
    throw new Error(
      `无法访问或写入目标导出目录：${err instanceof Error ? err.message : String(err)}`
    );
  }
  if (minFreeBytes > 0) {
    assertSufficientDiskSpace(dir, minFreeBytes, '导出成片');
  }
}

/**
 * Maps raw FFmpeg stderr errors into user-friendly Chinese messages without
 * leaking internal memory addresses or full filesystem paths (DESK-007).
 */
export function formatFriendlyFFmpegError(stderr: string): string {
  const raw = String(stderr ?? '');
  if (/No space left on device|Disk full/i.test(raw)) {
    return '磁盘空间不足，请腾出足够空间后再试。';
  }
  if (/Read-only file system/i.test(raw)) {
    return '目标目录位于只读文件系统，无法写入文件，请更换其他导出目录。';
  }
  if (/Permission denied|Operation not permitted/i.test(raw)) {
    return '目标目录或源文件无读写权限，请更换有写入权限的导出目录或在系统设置中授予磁盘访问权限。';
  }
  if (/Resource busy|Text file busy|being used by another process|EBUSY/i.test(raw)) {
    return '目标文件正被其他程序占用，请关闭播放器或占用程序后重试。';
  }
  if (/File name too long|ENAMETOOLONG/i.test(raw)) {
    return '目标路径或文件名过长，请更换较浅导出目录或缩短名称后重试。';
  }
  if (/No such file or directory/i.test(raw)) {
    return '原片素材或目标目录不存在，请确认文件未被移动或外部删除后重试。';
  }
  // Sanitize residual diagnostic tail: strip hex pointers and absolute user-home paths
  const sanitizedTail = raw
    .slice(-400)
    .replace(/\b0x[0-9a-f]+\b/gi, '[ptr]')
    .replace(/(?:\/Users\/|\/home\/|[A-Za-z]:\\Users\\)[^\s:'"]+/g, '<local-path>')
    .trim();
  return sanitizedTail
    ? `视频处理失败，请检查原片是否可读及编码是否受支持。\n${sanitizedTail}`
    : '视频处理失败，请检查原片是否可读及编码是否受支持。';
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
    throw new Error(formatFriendlyFFmpegError(res.stderr));
  }
  return res;
}

let cachedFFmpegFilterScriptFlag: '-/filter_complex' | '-filter_complex_script' | null = null;

export function parseFFmpegMajorVersion(versionOutput: string): number | null {
  const m = /ffmpeg\s+version\s+n?(\d+)\./i.exec(versionOutput);
  if (!m) return null;
  const major = Number(m[1]);
  return Number.isFinite(major) && major > 0 ? major : null;
}

/**
 * Resolves the FFmpeg filtergraph-from-file CLI flag based on the installed FFmpeg major version:
 * FFmpeg >= 7 supports `-/filter_complex`; FFmpeg <= 6 requires `-filter_complex_script` (QA-P3-07).
 */
export async function getFFmpegFilterComplexScriptFlag(): Promise<
  '-/filter_complex' | '-filter_complex_script'
> {
  if (cachedFFmpegFilterScriptFlag) return cachedFFmpegFilterScriptFlag;
  try {
    const res = await runTool('ffmpeg', ['-version'], { timeoutMs: 6_000, captureStdout: true });
    const major = parseFFmpegMajorVersion(res.stdout.toString('utf8'));
    cachedFFmpegFilterScriptFlag =
      major !== null && major < 7 ? '-filter_complex_script' : '-/filter_complex';
  } catch {
    cachedFFmpegFilterScriptFlag = '-/filter_complex';
  }
  return cachedFFmpegFilterScriptFlag;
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
  signal?: AbortSignal,
  timeoutMs = 20_000
): Promise<FFprobePayload> {
  const safePath = path.resolve(filePath);
  const res = await runTool(
    'ffprobe',
    ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', '-i', safePath],
    { signal, timeoutMs }
  );
  if (res.status !== 0) {
    throw new Error(`无法读取媒体信息：${pathBasename(filePath)}\n${res.stderr.slice(-300)}`);
  }
  return JSON.parse(res.stdout.toString('utf8')) as FFprobePayload;
}

/**
 * Builds an FFmpeg `scale` filter that fits any aspect ratio (including extreme 1920x1 or 1x1920)
 * inside `targetW x targetH` with even-aligned output dimensions strictly >= 2px (QA-P2-13).
 */
export function buildSafeContainScaleFilter(targetW: number, targetH: number): string {
  const w = Math.max(2, Math.floor(targetW / 2) * 2);
  const h = Math.max(2, Math.floor(targetH / 2) * 2);
  return `scale=w='max(2,min(${w},trunc(iw*min(${w}/iw,${h}/ih)/2)*2))':h='max(2,min(${h},trunc(ih*min(${w}/iw,${h}/ih)/2)*2))'`;
}

/**
 * Builds a bounded FFmpeg cover `scale` filter that fills at least `targetW x targetH`
 * while capping intermediate dimensions at 4096px so extreme 1920x1 sources never allocate
 * absurd multi-hundred-thousand-pixel buffers before `crop` (QA-P2-13).
 */
export function buildSafeCoverScaleFilter(targetW: number, targetH: number): string {
  const w = Math.max(2, Math.floor(targetW / 2) * 2);
  const h = Math.max(2, Math.floor(targetH / 2) * 2);
  const capW = Math.max(w, 4096);
  const capH = Math.max(h, 4096);
  return `scale=w='min(${capW},max(${w},trunc(iw*max(${w}/iw,${h}/ih)/2)*2))':h='min(${capH},max(${h},trunc(ih*max(${w}/iw,${h}/ih)/2)*2))'`;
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

export async function inspectEffectOverlay(
  filePath: string,
  signal?: AbortSignal
): Promise<{
  duration: number;
  width: number;
  height: number;
  audioTrackOrdinal: number | null;
  audioStreamIndex: number | null;
  hasAlpha: boolean;
  codecName: string;
}> {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  if (!ALLOWED_VIDEO_EXTENSIONS.has(ext)) {
    throw new Error('特效视频仅支持 MP4、MOV、M4V 或 WebM 格式。');
  }
  const probe = await probeFileJSON(filePath, signal);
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
  let audioStreamIndex: number | null = null;
  if (audioStreams.length > 0) {
    const defIdx = audioStreams.findIndex((s) => (s.disposition?.default ?? 0) === 1);
    audioTrackOrdinal = defIdx >= 0 ? defIdx : 0;
    const chosen = audioStreams[audioTrackOrdinal];
    audioStreamIndex = typeof chosen?.index === 'number' ? chosen.index : null;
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
    audioStreamIndex,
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
    maxEdge?: number;
  }
): Promise<Buffer> {
  const edge = Math.max(240, Math.min(1280, Math.round(opts.maxEdge ?? 480)));
  const args: string[] = [];
  if (opts.fastSeek != null && opts.fastSeek > 0) {
    args.push('-ss', opts.fastSeek.toFixed(3));
  }
  args.push('-i', path.resolve(inputPath));
  if (opts.accurateSeek != null && opts.accurateSeek > 0) {
    args.push('-ss', opts.accurateSeek.toFixed(3));
  }
  args.push(
    '-map',
    '0:V:0',
    '-frames:v',
    '1',
    '-vf',
    `${buildSafeContainScaleFilter(edge, edge)},format=yuvj420p`,
    '-c:v',
    'mjpeg',
    '-strict',
    '-1',
    '-q:v',
    edge > 560 ? '3' : '4',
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
  signal?: AbortSignal,
  maxEdge?: number
): Promise<Buffer> {
  if (!fs.existsSync(source.path)) return Buffer.alloc(0);
  const ts = clampFrameSecond(source, second);
  try {
    const primary = await runSingleFrameJPEG(source.path, { fastSeek: ts, signal, maxEdge });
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
        signal,
        maxEdge
      });
      if (isValidJPEG(hybrid)) return hybrid;
    } catch (err) {
      if (signal?.aborted) throw err;
    }
  }

  return Buffer.alloc(0);
}

const MAX_CONCURRENT_SOURCE_THUMBS = 4;
let activeSourceThumbCount = 0;
const sourceThumbWaitQueue: Array<() => void> = [];

async function withSourceThumbSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeSourceThumbCount >= MAX_CONCURRENT_SOURCE_THUMBS) {
    await new Promise<void>((resolve) => {
      sourceThumbWaitQueue.push(resolve);
    });
  } else {
    activeSourceThumbCount += 1;
  }
  try {
    return await fn();
  } finally {
    const next = sourceThumbWaitQueue.shift();
    if (next) {
      next();
    } else {
      activeSourceThumbCount = Math.max(0, activeSourceThumbCount - 1);
    }
  }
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

  const work = withSourceThumbSlot(async (): Promise<string> => {
    if (hasValidCachedJPEG(dst)) return dst;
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
      renameFileWithRetrySync(tmp, dst);
      return dst;
    } catch (err) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // ignore cleanup error
      }
      throw err;
    }
  }).finally(() => {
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
  if (source.audio == null || !Number.isInteger(source.audio) || source.audio < 0) return Buffer.alloc(0);
  const safeStart = Number.isFinite(start) && start > 0 ? start : 0;
  const safeLen = Number.isFinite(length) && length > 0 ? length : 0;
  if (safeLen <= 0) return Buffer.alloc(0);
  const res = await runFFmpeg(
    [
      '-ss',
      safeStart.toFixed(3),
      '-i',
      path.resolve(source.path),
      '-t',
      safeLen.toFixed(3),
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
  if (source.audio == null || !Number.isInteger(source.audio) || source.audio < 0) return;
  const safeStart = Number.isFinite(start) && start > 0 ? start : 0;
  const safeLen = Number.isFinite(length) && length > 0 ? length : 0;
  if (safeLen <= 0) return;
  await runFFmpeg(
    [
      '-y',
      '-ss',
      safeStart.toFixed(3),
      '-i',
      path.resolve(source.path),
      '-t',
      safeLen.toFixed(3),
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
      path.resolve(source.path),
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
let cachedHardwareEncoderName: string | null | undefined;
let hwProbeInFlight: Promise<string[] | null> | null = null;
const blacklistedHardwareEncoders = new Set<string>();

/**
 * Classifies whether an FFmpeg export error could plausibly be resolved by falling back
 * from a hardware encoder to software `libx264`, avoiding pointless full-length CPU re-runs
 * on disk-full, permission, corrupt-input, or filter/option syntax failures (QA-P1-17).
 */
export function shouldFallbackFromHardwareError(err: unknown): boolean {
  if (isNVENCConcurrencyError(err)) return true;
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (!msg) return true;
  if (
    /磁盘空间不足|No space left|ENOSPC|Disk full|没有写入权限|EACCES|EPERM|Read-only file system/i.test(
      msg
    )
  ) {
    return false;
  }
  if (
    /Option .+ not found|Option not found|No such file|Invalid data found|已损坏|格式无效|No such filter|Invalid too big or non positive size|Missing '\)'|too many args|Error initializing filter|Filter not found|Stream map .* matches no streams/i.test(
      msg
    )
  ) {
    return false;
  }
  return true;
}

export function invalidateHardwareEncoderCache(failedEncoderName?: string | null): void {
  const toBlacklist = failedEncoderName ?? cachedHardwareEncoderName;
  if (toBlacklist) {
    blacklistedHardwareEncoders.add(toBlacklist);
  }
  cachedHardwareEncoder = undefined;
  cachedHardwareEncoderName = undefined;
}

export function resetHardwareEncoderBlacklistForTests(): void {
  blacklistedHardwareEncoders.clear();
  cachedHardwareEncoder = undefined;
  cachedHardwareEncoderName = undefined;
}

export function getCachedHardwareEncoderName(): string | null {
  return cachedHardwareEncoderName ?? null;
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
        // Use 320x240 so NVIDIA NVENC (>=145x145), Intel QSV, and AMD AMF hardware encoders do not reject minimum frame size (BUG-068)
        'color=c=black:s=320x240:r=30',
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
    cachedHardwareEncoderName = null;
    return null;
  }
  if (hwProbeInFlight) return await hwProbeInFlight;

  hwProbeInFlight = (async (): Promise<string[] | null> => {
    let availableEncoders = '';
  try {
    const res = await runTool('ffmpeg', ['-hide_banner', '-encoders'], { timeoutMs: 5000 });
    availableEncoders = res.stdout.toString('utf8');
  } catch {
    cachedHardwareEncoder = null;
    cachedHardwareEncoderName = null;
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
    if (blacklistedHardwareEncoders.has(cand.name)) continue;
    if (!availableEncoders.includes(cand.name)) continue;
    if (await smokeTestVideoEncoder(cand.args)) {
      cachedHardwareEncoder = cand.args;
      cachedHardwareEncoderName = cand.name;
      return cachedHardwareEncoder;
    }
  }

  cachedHardwareEncoder = null;
  cachedHardwareEncoderName = null;
  return null;
  })().finally(() => {
    hwProbeInFlight = null;
  });

  return await hwProbeInFlight;
}

export function softwareVideoArgs(withHighProfile = true, threadLimit?: number): string[] {
  return [
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '20',
    ...(threadLimit && threadLimit >= 1 ? ['-threads', String(Math.round(threadLimit))] : []),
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
  softwareThreadLimit?: number;
  onConcurrencyThrottle?: () => void;
  onProgress?: (fraction: number, label: string) => void;
}): Promise<void> {
  const {
    clips,
    sources,
    destination,
    resolution,
    signal,
    softwareThreadLimit,
    onConcurrencyThrottle,
    onProgress
  } = params;
  if (clips.length === 0) throw new Error('当前时间线没有片段可导出。');
  assertWritableExportDir(destination);

  const sourceMap = new Map(sources.map((s) => [s.id, s]));
  const destResolved = path.resolve(destination);
  for (const clip of clips) {
    const src = sourceMap.get(clip.source);
    if (!src) throw new Error('找不到剪辑片段对应的原片记录。');
    if (isSameFilePath(src.path, destResolved)) {
      throw new Error('不能覆盖原片文件。请更换保存位置或文件名。');
    }
    const minAllowedClip = Math.min(0.1, Math.max(0.02, src.duration * 0.5));
    if (
      !Number.isFinite(clip.pick.start) ||
      !Number.isFinite(clip.pick.end) ||
      clip.pick.start < 0 ||
      clip.pick.end > src.duration + 0.001 ||
      clipLength(clip) < minAllowedClip
    ) {
      throw new Error('剪辑片段起止时间无效（长度过短或超出原片长度）。');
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
  const filter = `${buildSafeContainScaleFilter(width, height)},pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p`;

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
      const videoArgs = useHardware && hwArgs ? hwArgs : softwareVideoArgs(false, softwareThreadLimit);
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
              path.resolve(src.path),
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
              path.resolve(src.path),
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
      if (hwArgs && shouldFallbackFromHardwareError(err)) {
        const nvencConcurrency = isNVENCConcurrencyError(err);
        if (nvencConcurrency) {
          onConcurrencyThrottle?.();
        }
        for (const f of fs.readdirSync(tempDir)) {
          if (f.endsWith('.mp4')) {
            try {
              fs.rmSync(path.join(tempDir, f), { force: true });
            } catch {
              // ignore transient lock on temp file
            }
          }
        }
        await encodeAll(false);
        if (!nvencConcurrency) {
          invalidateHardwareEncoderCache(getCachedHardwareEncoderName());
        }
      } else {
        throw err;
      }
    }

    const cutsPath = path.join(tempDir, 'cuts.txt');
    const lines = clips.map((_, idx) => `file '${idx}.mp4'`).join('\n');
    fs.writeFileSync(cutsPath, lines, 'utf8');

    fs.mkdirSync(path.dirname(destination), { recursive: true });
    // Compact staging filename (16 chars) to avoid Windows MAX_PATH overflow (BUG-076 / DESK-006)
    const staging = makeCompactStagingPath(destination);
    const unregisterStaging = registerActiveExportStaging(staging);
    let moved = false;
    try {
      onProgress?.(0.95, '正在无损封装成片…');
      await runFFmpeg(
        ['-y', '-f', 'concat', '-safe', '1', '-i', cutsPath, '-c', 'copy', '-movflags', '+faststart', staging],
        { signal }
      );
      renameFileWithRetrySync(staging, destination);
      moved = true;
    } finally {
      unregisterStaging();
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
    cleanupTempWorkDir(tempDir);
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
        path.resolve(slice.path),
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
  concurrency?: number;
  dedupProfile?: DedupProfile;
  dedupForceReencode?: boolean;
  dedupRunSalt?: string;
  signal?: AbortSignal;
  onProgress?: (phase: string) => void;
  onTaskComplete?: (index: number, destination: string) => void | Promise<void>;
}): Promise<void> {
  const {
    tasks,
    resolution,
    aspectFit,
    normalizeAudio,
    concurrency = 1,
    dedupProfile: rawDedupProfile = 'off',
    dedupForceReencode = false,
    dedupRunSalt,
    signal,
    onProgress,
    onTaskComplete
  } = params;
  if (tasks.length === 0) return;
  const workerLimit = Math.max(1, Math.min(4, Math.floor(concurrency || 1)));
  const dedupProfile = normalizeDedupProfile(rawDedupProfile);
  const runSalt = dedupRunSalt || crypto.randomUUID();
  const useFullComboReencode =
    dedupProfile !== 'off' && (dedupProfile === 'strong' || dedupForceReencode);
  const useFastVariants = dedupProfile !== 'off' && !useFullComboReencode;

  const uniqueSlices: StitchResolvedSlice[] = [];
  const sliceUsageCounts: number[] = [];
  const sliceIndexByKey = new Map<string, number>();
  const taskSliceIndices: number[][] = [];
  let firstSlice: StitchResolvedSlice | null = null;

  for (const task of tasks) {
    if (task.slices.length === 0) throw new Error('拼接组合缺少有效片段。');
    const indices: number[] = [];
    for (const slice of task.slices) {
      if (!Number.isFinite(slice.start) || !Number.isFinite(slice.duration) || slice.start < 0 || slice.duration < 0.02) {
        throw new Error('拼接片段起止时间无效（长度不能小于 0.02 秒）。');
      }
      if (!fs.existsSync(slice.path)) throw new Error(`原片不存在：${pathBasename(slice.path)}`);
      if (isSameFilePath(slice.path, task.destination)) {
        throw new Error('输出路径不能与源素材文件相同。');
      }
      if (!firstSlice) firstSlice = slice;
      const key = roundedSliceKey(slice);
      let idx = sliceIndexByKey.get(key);
      if (idx == null) {
        idx = uniqueSlices.length;
        sliceIndexByKey.set(key, idx);
        uniqueSlices.push(slice);
        sliceUsageCounts.push(0);
      }
      sliceUsageCounts[idx] += 1;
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

  const buildVideoFilter = (recipe?: DedupRecipe | null) => {
    const dedupChain =
      recipe && recipe.enabled
        ? buildDedupBaseVideoFilter(recipe, width, height, { includeSpeed: true })
        : '';
    const dedupSuffix = dedupChain ? `,${dedupChain}` : '';
    if (aspectFit === '居中黑边') {
      return `[0:V:0]setpts=PTS-STARTPTS,${buildSafeContainScaleFilter(width, height)},pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p${dedupSuffix},fps=30,format=yuv420p[vout]`;
    }
    return `[0:V:0]setpts=PTS-STARTPTS,split=2[bg][fg];[bg]${buildSafeCoverScaleFilter(blurW, blurH)},crop=${blurW}:${blurH},gblur=sigma=10,scale=${width}:${height},setsar=1[bgb];[fg]${buildSafeContainScaleFilter(width, height)},setsar=1[fgs];[bgb][fgs]overlay=(W-w)/2:(H-h)/2,setsar=1,fps=30,format=yuv420p${dedupSuffix},fps=30,format=yuv420p[vout]`;
  };

  // Build Stage-1 pre-encode job plan:
  // - off / strong-reencode: 1 normalized chunk per unique slice
  // - fast-variant (light/medium): K=1..3 random micro-variants per shared slice
  interface VariantEncodeJob {
    sliceIdx: number;
    variantIdx: number;
    fileName: string;
    recipe: DedupRecipe | null;
  }
  const isSingleSlotBatch = tasks.every((t) => t.slices.length === 1);
  const variantCountBySlice: number[] = uniqueSlices.map((_, sIdx) => {
    if (!useFastVariants) return 1;
    const baseK = resolveStitchVariantCount(dedupProfile, sliceUsageCounts[sIdx], false);
    // In 1-slot batches, expand variant count up to min(usage, 6) to avoid identical copies
    if (isSingleSlotBatch && sliceUsageCounts[sIdx] > baseK) {
      return Math.min(6, sliceUsageCounts[sIdx]);
    }
    return baseK;
  });
  const variantJobs: VariantEncodeJob[] = [];
  for (let sIdx = 0; sIdx < uniqueSlices.length; sIdx++) {
    const vCount = variantCountBySlice[sIdx];
    for (let vIdx = 0; vIdx < vCount; vIdx++) {
      variantJobs.push({
        sliceIdx: sIdx,
        variantIdx: vIdx,
        fileName: vCount > 1 ? `u_${sIdx}_v${vIdx}.mp4` : `u_${sIdx}.mp4`,
        recipe: useFastVariants
          ? generateDedupRecipe(dedupProfile, `${runSalt}|slice:${sIdx}|v:${vIdx}`)
          : null
      });
    }
  }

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
      const gainConcurrency = Math.min(4, Math.max(2, workerLimit));
      let measuredCount = 0;
      await runConcurrentPool(
        uniqueSlices,
        gainConcurrency,
        async (slice, idx, controls) => {
          const gain = await measureNormalizationGainDB(
            slice,
            resolvedAudioIndices.get(idx) ?? null,
            controls.signal
          );
          gains.set(idx, gain);
          measuredCount += 1;
          onProgress?.(`分析片段音量均衡 (${measuredCount}/${uniqueSlices.length})`);
        },
        { signal }
      );
    }

    const encodeOneVariant = async (
      job: VariantEncodeJob,
      baseVideoArgs: string[],
      workerSignal: AbortSignal
    ) => {
      const slice = uniqueSlices[job.sliceIdx];
      const recipe = job.recipe;
      const outSeg = path.join(tempDir, job.fileName);
      const trimmed = recipe
        ? computeDedupTrimWindow(slice.start, slice.duration, recipe, 30)
        : { start: slice.start, duration: slice.duration };
      const speed = recipe?.enabled ? recipe.speedFactor : 1;
      const effDur = Math.max(0.02, trimmed.duration / speed);
      const durStr = trimmed.duration.toFixed(3);
      const effDurStr = effDur.toFixed(3);
      const startStr = trimmed.start.toFixed(3);
      const audioIdx = resolvedAudioIndices.get(job.sliceIdx) ?? null;
      const vf = buildVideoFilter(recipe);
      const videoArgs = recipe ? applyDedupQualityJitter(baseVideoArgs, recipe) : baseVideoArgs;

      if (!slice.muted && audioIdx != null) {
        const gainDB = gains.get(job.sliceIdx) ?? 0;
        const normChain = Math.abs(gainDB) >= 0.25 ? `volume=${gainDB.toFixed(2)}dB,` : '';
        const dedupAudio = recipe
          ? buildDedupAudioFilter(recipe, { sampleRate: 48000, includeSpeed: true })
          : '';
        const dedupAudioPrefix = dedupAudio ? `${dedupAudio},` : '';
        const filterComplex = `${vf};[0:${audioIdx}]${normChain}${dedupAudioPrefix}aresample=48000,asetpts=PTS-STARTPTS,apad,atrim=0:${effDurStr},asetpts=PTS-STARTPTS[aout]`;
        await runFFmpeg(
          [
            '-y',
            '-ss',
            startStr,
            '-t',
            durStr,
            '-i',
            path.resolve(slice.path),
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
          { signal: workerSignal }
        );
      } else {
        const filterComplex = `${vf};[1:a]aresample=48000,atrim=0:${effDurStr},asetpts=PTS-STARTPTS[aout]`;
        await runFFmpeg(
          [
            '-y',
            '-ss',
            startStr,
            '-t',
            durStr,
            '-i',
            path.resolve(slice.path),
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
          { signal: workerSignal }
        );
      }
    };

    let stage1HitNVENCConcurrency = false;
    let stage1FellBackToSoftware = false;
    // Serialize NVENC retries so siblings do not collide again after 150ms (QA-P1-17)
    let nvencRetryGate: Promise<void> = Promise.resolve();
    const encodeStage1 = async (useHardware: boolean) => {
      const swThreadLimit = computeSoftwareThreadLimit(workerLimit);
      const hwEnabled = useHardware && Boolean(hwArgs);
      let completed = 0;

      await runConcurrentPool(
        variantJobs,
        workerLimit,
        async (job, _idx, controls) => {
          const videoArgs = hwEnabled && hwArgs ? hwArgs : softwareVideoArgs(true, swThreadLimit);
          try {
            await encodeOneVariant(job, videoArgs, controls.signal);
          } catch (err) {
            if ((err as Error)?.name === 'AbortError' || signal?.aborted || controls.signal.aborted) {
              throw err;
            }
            if (hwEnabled && isNVENCConcurrencyError(err)) {
              stage1HitNVENCConcurrency = true;
              controls.throttleTo(1);
              if (useFullComboReencode) {
                // Stage 2 re-encodes everything anyway, so software fallback for one chunk is safe
                await encodeOneVariant(job, softwareVideoArgs(true, swThreadLimit), controls.signal);
              } else {
                // Stage 2 uses -c copy concat: NEVER mix NVENC + libx264 chunks; serialize retries with backoff
                const prevGate = nvencRetryGate;
                let releaseGate!: () => void;
                nvencRetryGate = new Promise<void>((r) => {
                  releaseGate = r;
                });
                await prevGate;
                try {
                  let lastErr: unknown = err;
                  let succeeded = false;
                  for (const delayMs of [350, 800]) {
                    await new Promise((r) => setTimeout(r, delayMs));
                    if (controls.signal.aborted) throw new DOMException('已取消', 'AbortError');
                    try {
                      await encodeOneVariant(job, hwArgs!, controls.signal);
                      succeeded = true;
                      break;
                    } catch (retryErr) {
                      if (!isNVENCConcurrencyError(retryErr)) throw retryErr;
                      lastErr = retryErr;
                    }
                  }
                  if (!succeeded) throw lastErr;
                } finally {
                  releaseGate();
                }
              }
            } else {
              throw err;
            }
          }
          completed += 1;
          const concurrencyHint =
            controls.getConcurrencyLimit() > 1 ? ` · ${controls.getConcurrencyLimit()}路并行` : '';
          const variantLabel = useFastVariants
            ? `去重多变体预编码 (${dedupProfileShortLabel(dedupProfile)})`
            : '标准化预编码唯一片段';
          onProgress?.(
            `阶段 1/2 ${variantLabel} (${completed}/${variantJobs.length}${concurrencyHint})`
          );
        },
        { signal }
      );
    };

    try {
      await encodeStage1(Boolean(hwArgs));
    } catch (err) {
      if ((err as Error)?.name === 'AbortError' || signal?.aborted) throw err;
      if (hwArgs && shouldFallbackFromHardwareError(err)) {
        const nvencOnly = stage1HitNVENCConcurrency || isNVENCConcurrencyError(err);
        for (const f of fs.readdirSync(tempDir)) {
          if (f.startsWith('u_') && f.endsWith('.mp4')) {
            try {
              fs.rmSync(path.join(tempDir, f), { force: true });
            } catch {
              // ignore transient lock on temp file
            }
          }
        }
        stage1FellBackToSoftware = true;
        await encodeStage1(false);
        if (!nvencOnly) {
          invalidateHardwareEncoderCache(getCachedHardwareEncoderName());
        }
      } else {
        throw err;
      }
    }

    // Stage 2:
    // - off / fast-variant: Lossless stream-copy concat with mixed-radix cross-variant assignment
    //   (exhausts all K^M variant tuples before repeating)
    // - strong / forceReencode: Per-combo independent visual + audio dedup re-encode via parallel pool
    const shapeCursor = new Map<string, number>();
    const assignedFilesByTask: string[][] = taskSliceIndices.map((indices) => {
      if (!useFastVariants) {
        return indices.map((sIdx) => `u_${sIdx}.mp4`);
      }
      const shapeKey = indices.join(',');
      const seq = shapeCursor.get(shapeKey) ?? 0;
      shapeCursor.set(shapeKey, seq + 1);
      // Mixed-radix decoding across slots so (v0,v0), (v0,v1), (v1,v0), (v1,v1)... are all explored
      let rem = seq;
      return indices.map((sIdx) => {
        const vCount = variantCountBySlice[sIdx];
        if (vCount <= 1) return `u_${sIdx}.mp4`;
        const vIdx = rem % vCount;
        rem = Math.floor(rem / vCount);
        return `u_${sIdx}_v${vIdx}.mp4`;
      });
    });

    let concatCompleted = 0;
    const swThreadLimit = computeSoftwareThreadLimit(workerLimit);
    const stage2Concurrency = stage1HitNVENCConcurrency
      ? 1
      : useFullComboReencode
        ? workerLimit
        : Math.min(2, workerLimit);
    const activeHwArgs = stage1FellBackToSoftware ? null : await getPreferredHardwareVideoArgs();

    await runConcurrentPool(
      tasks,
      stage2Concurrency,
      async (task, tIdx, controls) => {
        if (signal?.aborted || controls.signal.aborted) {
          throw new DOMException('已取消', 'AbortError');
        }
        const listPath = path.join(tempDir, `combo_${tIdx}.txt`);
        const listBody = assignedFilesByTask[tIdx].map((fn) => `file '${fn}'`).join('\n');
        fs.writeFileSync(listPath, listBody, 'utf8');

        const dest = task.destination;
        assertWritableExportDir(dest);
        // Compact staging filename (16 chars) to avoid Windows MAX_PATH overflow (BUG-076 / DESK-006)
        const staging = makeCompactStagingPath(dest);
        const unregisterStaging = registerActiveExportStaging(staging);
        let moved = false;
        try {
          if (!useFullComboReencode) {
            await runFFmpeg(
              ['-y', '-f', 'concat', '-safe', '1', '-i', listPath, '-c', 'copy', '-movflags', '+faststart', staging],
              { signal: controls.signal }
            );
          } else {
            const comboRecipe = generateDedupRecipe(dedupProfile, `${runSalt}|combo:${tIdx}`);
            const rawComboDur = task.slices.reduce((sum, s) => sum + Math.max(0.02, s.duration), 0);
            const comboTrim = computeDedupTrimWindow(0, rawComboDur, comboRecipe, 30);
            const hasComboTrim =
              comboTrim.start > 0.001 || comboTrim.duration < rawComboDur - 0.001;
            const vTrimPrefix = hasComboTrim
              ? `trim=start=${comboTrim.start.toFixed(3)}:duration=${comboTrim.duration.toFixed(3)},setpts=PTS-STARTPTS,`
              : '';
            const aTrimPrefix = hasComboTrim
              ? `atrim=start=${comboTrim.start.toFixed(3)}:duration=${comboTrim.duration.toFixed(3)},asetpts=PTS-STARTPTS,`
              : '';
            const vfDedup = buildDedupBaseVideoFilter(comboRecipe, width, height, {
              includeSpeed: true
            });
            const afDedup = buildDedupAudioFilter(comboRecipe, {
              sampleRate: 48000,
              includeSpeed: true
            });
            const filterParts: string[] = [
              `[0:v]${vTrimPrefix}${vfDedup ? `${vfDedup},` : ''}fps=30,format=yuv420p[vout]`,
              `[0:a]${aTrimPrefix}${afDedup ? `${afDedup},` : ''}aresample=48000,asetpts=PTS-STARTPTS[aout]`
            ];
            const runComboEncode = async (useHw: boolean) => {
              const baseVArgs =
                useHw && activeHwArgs ? activeHwArgs : softwareVideoArgs(true, swThreadLimit);
              const vArgs = applyDedupQualityJitter(baseVArgs, comboRecipe);
              await runFFmpeg(
                [
                  '-y',
                  '-f',
                  'concat',
                  '-safe',
                  '1',
                  '-i',
                  listPath,
                  '-filter_complex',
                  filterParts.join(';'),
                  '-map',
                  '[vout]',
                  '-map',
                  '[aout]',
                  '-map_metadata',
                  '-1',
                  ...vArgs,
                  '-c:a',
                  'aac',
                  '-b:a',
                  '160k',
                  '-ac',
                  '2',
                  '-ar',
                  '48000',
                  '-movflags',
                  '+faststart',
                  staging
                ],
                { signal: controls.signal }
              );
            };
            try {
              await runComboEncode(Boolean(activeHwArgs));
            } catch (err) {
              if ((err as Error)?.name === 'AbortError' || signal?.aborted || controls.signal.aborted) {
                throw err;
              }
              try {
                fs.rmSync(staging, { force: true });
              } catch {
                // ignore transient lock before software fallback
              }
              if (activeHwArgs && shouldFallbackFromHardwareError(err)) {
                const nvencConcurrency = isNVENCConcurrencyError(err);
                if (nvencConcurrency) {
                  controls.throttleTo(1);
                }
                await runComboEncode(false);
                if (!nvencConcurrency) {
                  invalidateHardwareEncoderCache(getCachedHardwareEncoderName());
                }
              } else {
                throw err;
              }
            }
          }
          renameFileWithRetrySync(staging, dest);
          moved = true;
        } finally {
          unregisterStaging();
          if (!moved) {
            try {
              fs.rmSync(staging, { force: true });
            } catch {
              // ignore cleanup error
            }
          }
        }
        concatCompleted += 1;
        const stageLabel = useFullComboReencode
          ? `阶段 2/2 强去重独立重编 (${dedupProfileShortLabel(dedupProfile)})`
          : useFastVariants
            ? `阶段 2/2 极速去重秒拼 (${dedupProfileShortLabel(dedupProfile)})`
            : '阶段 2/2 无损秒拼输出成片';
        onProgress?.(`${stageLabel} (${concatCompleted}/${tasks.length})`);
        await onTaskComplete?.(tIdx, dest);
      },
      { signal }
    );
  } finally {
    cleanupTempWorkDir(tempDir);
  }
}
