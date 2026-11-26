import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { MediaAssetThumbMeta } from '../shared/types';
import { assetKindFromPath } from './media-library-fs';
import { probeFileJSON, runTool } from './media-engine';
import { getStorageRoot } from './paths';

const ALPHA_PIXEL_MARKERS = ['argb', 'rgba', 'abgr', 'bgra', 'yuva', 'gbrap', 'ayuv', 'pal8', 'ya'];
const CACHE_SCHEMA_VERSION = 'v1';
const MAX_CONCURRENCY = 3;

interface CachedMetaDisk {
  version: string;
  fingerprint: string;
  kind: MediaAssetThumbMeta['kind'];
  thumbFileName: string | null; // null -> no thumb or original image used
  useOriginalAsThumb?: boolean;
  width: number;
  height: number;
  duration: number;
  hasAlpha: boolean;
  codecName: string;
  waveformPeaks?: number[];
}

function safeRealpath(target: string): string {
  try {
    return fs.realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}

function cacheDirForStorage(storageRoot: string): string {
  return path.join(storageRoot, 'media-thumbs');
}

function hashKeyForAsset(realPath: string, fingerprint: string): string {
  return crypto
    .createHash('sha256')
    .update(`${realPath}|${fingerprint}|${CACHE_SCHEMA_VERSION}`)
    .digest('hex')
    .slice(0, 24);
}

// Concurrency-limited deduplicated task runner
const inFlight = new Map<string, Promise<MediaAssetThumbMeta | null>>();
let activeWorkers = 0;
const waitQueue: Array<() => void> = [];
let shutdownController = new AbortController();

export function disposeThumbnails(): void {
  shutdownController.abort();
  shutdownController = new AbortController();
}

function createTimedShutdownSignal(timeoutMs: number): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const ac = new AbortController();
  const parent = shutdownController.signal;
  if (parent.aborted) {
    ac.abort();
    return { signal: ac.signal, cleanup: () => {} };
  }
  const onParentAbort = () => ac.abort();
  parent.addEventListener('abort', onParentAbort, { once: true });
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  timer.unref?.();
  return {
    signal: ac.signal,
    cleanup: () => {
      clearTimeout(timer);
      parent.removeEventListener('abort', onParentAbort);
    }
  };
}

async function withConcurrencySlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeWorkers >= MAX_CONCURRENCY) {
    await new Promise<void>((resolve) => waitQueue.push(resolve));
  }
  activeWorkers += 1;
  try {
    return await fn();
  } finally {
    activeWorkers -= 1;
    const next = waitQueue.shift();
    if (next) next();
  }
}

async function runFFmpegQuiet(args: string[], timeoutMs = 25_000): Promise<{ ok: boolean; stdout: Buffer }> {
  const { signal, cleanup } = createTimedShutdownSignal(timeoutMs);
  try {
    const res = await runTool(
      'ffmpeg',
      ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', ...args],
      { signal }
    );
    return { ok: res.status === 0, stdout: res.stdout };
  } catch {
    return { ok: false, stdout: Buffer.alloc(0) };
  } finally {
    cleanup();
  }
}

async function extractVideoThumbFile(params: {
  filePath: string;
  outPath: string;
  duration: number;
  hasAlpha: boolean;
  codecName: string;
}): Promise<boolean> {
  const { filePath, outPath, duration, hasAlpha, codecName } = params;
  const tmpPath = `${outPath}.${crypto.randomUUID()}.tmp${path.extname(outPath)}`;
  const decoderArgs: string[] = [];
  if (hasAlpha && codecName === 'vp9') {
    decoderArgs.push('-c:v', 'libvpx-vp9');
  } else if (hasAlpha && codecName === 'vp8') {
    decoderArgs.push('-c:v', 'libvpx');
  }

  const encodeArgs = hasAlpha
    ? ['-pix_fmt', 'rgba', '-f', 'image2']
    : ['-q:v', '4', '-f', 'image2'];

  const attempts: string[][] = [];

  if (duration >= 0.8) {
    const seekStart = Math.min(duration * 0.2, Math.max(0, duration - 0.8));
    attempts.push([
      '-ss',
      seekStart.toFixed(3),
      ...decoderArgs,
      '-i',
      filePath,
      '-map',
      '0:V:0',
      '-vf',
      'thumbnail=24,scale=480:480:force_original_aspect_ratio=decrease',
      '-frames:v',
      '1',
      ...encodeArgs,
      tmpPath
    ]);
  }

  if (duration > 0.1) {
    const midSeek = Math.max(0, Math.min(duration * 0.35, Math.max(0, duration - 0.08)));
    attempts.push([
      '-ss',
      midSeek.toFixed(3),
      ...decoderArgs,
      '-i',
      filePath,
      '-map',
      '0:V:0',
      '-vf',
      'scale=480:480:force_original_aspect_ratio=decrease',
      '-frames:v',
      '1',
      ...encodeArgs,
      tmpPath
    ]);
  }

  attempts.push([
    ...decoderArgs,
    '-i',
    filePath,
    '-map',
    '0:V:0',
    '-vf',
    'scale=480:480:force_original_aspect_ratio=decrease',
    '-frames:v',
    '1',
    ...encodeArgs,
    tmpPath
  ]);

  for (const args of attempts) {
    const res = await runFFmpegQuiet(args);
    if (res.ok && fs.existsSync(tmpPath) && fs.statSync(tmpPath).size > 0) {
      fs.renameSync(tmpPath, outPath);
      return true;
    }
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
  }
  return false;
}

async function extractAudioWaveform(filePath: string, bucketCount = 36): Promise<number[]> {
  const res = await runFFmpegQuiet([
    '-i',
    filePath,
    '-t',
    '30',
    '-ac',
    '1',
    '-ar',
    '2000',
    '-f',
    's16le',
    'pipe:1'
  ]);
  const buf = res.stdout;
  const totalSamples = Math.floor(buf.length / 2);
  if (!res.ok || totalSamples < bucketCount) {
    return Array.from({ length: bucketCount }, (_, i) =>
      Number((0.22 + 0.38 * Math.abs(Math.sin((i + 1) * 0.65))).toFixed(2))
    );
  }

  const samplesPerBucket = Math.max(1, Math.floor(totalSamples / bucketCount));
  const rawPeaks: number[] = [];
  let maxPeak = 1;

  for (let b = 0; b < bucketCount; b++) {
    const start = b * samplesPerBucket;
    const end = Math.min(totalSamples, start + samplesPerBucket);
    let peak = 0;
    for (let s = start; s < end; s++) {
      const val = Math.abs(buf.readInt16LE(s * 2));
      if (val > peak) peak = val;
    }
    rawPeaks.push(peak);
    if (peak > maxPeak) maxPeak = peak;
  }

  return rawPeaks.map((p) => {
    const norm = maxPeak > 0 ? p / maxPeak : 0;
    return Number(Math.max(0.12, Math.min(1, norm)).toFixed(2));
  });
}

async function buildAndCacheThumbMeta(
  realPath: string,
  fingerprint: string,
  sizeBytes: number,
  storageRoot: string
): Promise<MediaAssetThumbMeta | null> {
  const kind = assetKindFromPath(realPath);
  if (!kind) return null;

  const cacheDir = cacheDirForStorage(storageRoot);
  fs.mkdirSync(cacheDir, { recursive: true });
  const keyHash = hashKeyForAsset(realPath, fingerprint);
  const metaPath = path.join(cacheDir, `${keyHash}.meta.json`);

  let width = 0;
  let height = 0;
  let duration = 0;
  let hasAlpha = false;
  let codecName = '';
  let thumbFileName: string | null = null;
  let useOriginalAsThumb = false;
  let waveformPeaks: number[] | undefined;
  let probeFailed = false;
  let thumbFailed = false;

  const ext = path.extname(realPath).slice(1).toLowerCase();

  try {
    const { signal: probeSignal, cleanup: cleanupProbe } = createTimedShutdownSignal(15_000);
    let probe: Awaited<ReturnType<typeof probeFileJSON>>;
    try {
      probe = await probeFileJSON(realPath, probeSignal);
    } finally {
      cleanupProbe();
    }
    const streams = probe.streams ?? [];

    if (kind === 'audio') {
      const audioStream = streams.find((s) => s.codec_type === 'audio');
      duration = Math.max(0, Number(probe.format?.duration ?? audioStream?.duration ?? 0) || 0);
      codecName = audioStream?.codec_name ?? ext;
      waveformPeaks = await extractAudioWaveform(realPath, 36);
    } else if (kind === 'image') {
      const imgStream = streams.find((s) => s.width && s.height);
      width = imgStream?.width ?? 0;
      height = imgStream?.height ?? 0;
      codecName = imgStream?.codec_name ?? ext;
      const pixFmt = (imgStream?.pix_fmt ?? '').toLowerCase();
      hasAlpha =
        ALPHA_PIXEL_MARKERS.some((m) => pixFmt.includes(m)) ||
        ext === 'png' ||
        ext === 'webp' ||
        ext === 'gif';

      const needTranscode = ext === 'heic' || sizeBytes > 750 * 1024;
      if (needTranscode) {
        const outExt = hasAlpha && ext !== 'heic' ? '.png' : '.jpg';
        const outName = `${keyHash}${outExt}`;
        const outPath = path.join(cacheDir, outName);
        const tmpPath = `${outPath}.${crypto.randomUUID()}.tmp${outExt}`;
        const encodeArgs =
          outExt === '.png' ? ['-pix_fmt', 'rgba', '-f', 'image2'] : ['-q:v', '4', '-f', 'image2'];
        const res = await runFFmpegQuiet([
          '-i',
          realPath,
          '-vf',
          'scale=480:480:force_original_aspect_ratio=decrease',
          '-frames:v',
          '1',
          ...encodeArgs,
          tmpPath
        ]);
        if (res.ok && fs.existsSync(tmpPath) && fs.statSync(tmpPath).size > 0) {
          fs.renameSync(tmpPath, outPath);
          thumbFileName = outName;
        } else {
          try {
            if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
          } catch {
            // ignore
          }
          if (ext === 'heic') {
            thumbFailed = true;
          } else {
            useOriginalAsThumb = true;
          }
        }
      } else {
        useOriginalAsThumb = true;
      }
    } else if (kind === 'video') {
      const videoStream = streams.find(
        (s) => s.codec_type === 'video' && (s.disposition?.attached_pic ?? 0) !== 1
      );
      if (videoStream?.width && videoStream?.height) {
        let rotation = 0;
        let hasSideRotation = false;
        if (Array.isArray(videoStream.side_data_list)) {
          const r = videoStream.side_data_list.find((d) => typeof d.rotation === 'number')?.rotation;
          if (r != null) {
            rotation = Math.round(r);
            hasSideRotation = true;
          }
        }
        if (!hasSideRotation && videoStream.tags?.rotate) {
          rotation = Number.parseInt(videoStream.tags.rotate, 10) || 0;
        }
        const rotated = Math.abs(rotation) % 180 === 90;
        width = rotated ? videoStream.height : videoStream.width;
        height = rotated ? videoStream.width : videoStream.height;
      }
      duration = Math.max(0, Number(videoStream?.duration ?? probe.format?.duration ?? 0) || 0);
      codecName = videoStream?.codec_name ?? ext;
      const alphaTag = videoStream?.tags?.alpha_mode?.trim();
      const pixFmt = (videoStream?.pix_fmt ?? '').toLowerCase();
      hasAlpha =
        alphaTag === '1' || ALPHA_PIXEL_MARKERS.some((marker) => pixFmt.includes(marker));

      const outExt = hasAlpha ? '.png' : '.jpg';
      const outName = `${keyHash}${outExt}`;
      const outPath = path.join(cacheDir, outName);
      const extracted = await extractVideoThumbFile({
        filePath: realPath,
        outPath,
        duration,
        hasAlpha,
        codecName
      });
      if (extracted) {
        thumbFileName = outName;
      } else {
        thumbFailed = true;
      }
    }
  } catch {
    probeFailed = true;
    if (kind === 'image' && ext !== 'heic') {
      useOriginalAsThumb = true;
      hasAlpha = ext === 'png' || ext === 'webp' || ext === 'gif';
    } else if (kind === 'audio') {
      waveformPeaks = Array.from({ length: 36 }, (_, i) =>
        Number((0.2 + 0.35 * Math.abs(Math.sin((i + 1) * 0.7))).toFixed(2))
      );
    }
  }

  const diskPayload: CachedMetaDisk = {
    version: CACHE_SCHEMA_VERSION,
    fingerprint,
    kind,
    thumbFileName,
    useOriginalAsThumb,
    width,
    height,
    duration: Number(duration.toFixed(2)),
    hasAlpha,
    codecName,
    waveformPeaks
  };

  if (!probeFailed && !thumbFailed) {
    try {
      const tmpMeta = `${metaPath}.${crypto.randomUUID()}.tmp`;
      fs.writeFileSync(tmpMeta, JSON.stringify(diskPayload), 'utf8');
      fs.renameSync(tmpMeta, metaPath);
    } catch {
      // non-fatal cache write failure
    }
  }

  const resolvedThumbPath = thumbFileName
    ? path.join(cacheDir, thumbFileName)
    : useOriginalAsThumb
      ? realPath
      : null;

  return {
    filePath: realPath,
    fingerprint,
    kind,
    thumbPath: resolvedThumbPath,
    width,
    height,
    duration: diskPayload.duration,
    hasAlpha,
    codecName,
    waveformPeaks
  };
}

export async function getMediaAssetThumbMeta(
  filePath: string,
  storageRoot = getStorageRoot()
): Promise<MediaAssetThumbMeta | null> {
  if (!filePath || !fs.existsSync(filePath)) return null;
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
    if (!stat.isFile()) return null;
  } catch {
    return null;
  }

  const realPath = safeRealpath(filePath);
  const fingerprint = `${stat.size}-${Math.round(stat.mtimeMs)}`;
  const cacheDir = cacheDirForStorage(storageRoot);
  const keyHash = hashKeyForAsset(realPath, fingerprint);
  const metaPath = path.join(cacheDir, `${keyHash}.meta.json`);

  // Fast disk-cache hit check
  if (fs.existsSync(metaPath)) {
    try {
      const cached = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as CachedMetaDisk;
      if (cached.version === CACHE_SCHEMA_VERSION && cached.fingerprint === fingerprint) {
        const thumbPath = cached.thumbFileName
          ? path.join(cacheDir, cached.thumbFileName)
          : cached.useOriginalAsThumb
            ? realPath
            : null;
        if (!cached.thumbFileName || (thumbPath && fs.existsSync(thumbPath))) {
          return {
            filePath: realPath,
            fingerprint,
            kind: cached.kind,
            thumbPath,
            width: cached.width,
            height: cached.height,
            duration: cached.duration,
            hasAlpha: cached.hasAlpha,
            codecName: cached.codecName,
            waveformPeaks: cached.waveformPeaks
          };
        }
      }
    } catch {
      // regenerate corrupted cache entry
    }
  }

  const dedupKey = `${storageRoot}::${keyHash}`;
  const existing = inFlight.get(dedupKey);
  if (existing) return await existing;

  const task = withConcurrencySlot(() =>
    buildAndCacheThumbMeta(realPath, fingerprint, stat.size, storageRoot)
  ).finally(() => {
    inFlight.delete(dedupKey);
  });

  inFlight.set(dedupKey, task);
  return await task;
}

export async function getMediaAssetThumbMetaBatch(
  filePaths: string[],
  storageRoot = getStorageRoot()
): Promise<Record<string, MediaAssetThumbMeta>> {
  const unique = Array.from(new Set(filePaths.filter(Boolean)));
  const out: Record<string, MediaAssetThumbMeta> = {};
  const results = await Promise.all(
    unique.map(async (fp) => ({ fp, meta: await getMediaAssetThumbMeta(fp, storageRoot) }))
  );
  for (const { fp, meta } of results) {
    if (meta) out[fp] = meta;
  }
  return out;
}

const inFlightWaveforms = new Map<string, Promise<number[]>>();

/**
 * Extracts normalized [0..1] amplitude peaks for ANY video or audio file to render
 * real-time timeline waveforms (fast 1kHz mono decode + disk cache).
 */
export async function getTimelineAudioWaveform(
  filePath: string,
  bucketCountRaw = 120,
  storageRoot = getStorageRoot()
): Promise<number[]> {
  if (!filePath || !fs.existsSync(filePath)) return [];
  const safeBucketRaw = Number.isFinite(bucketCountRaw) ? bucketCountRaw : 120;
  const bucketCount = Math.max(16, Math.min(320, Math.round(safeBucketRaw)));
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
    if (!stat.isFile()) return [];
  } catch {
    return [];
  }

  const realPath = safeRealpath(filePath);
  const fingerprint = `${stat.size}-${Math.floor(stat.mtimeMs)}`;
  const keyHash = hashKeyForAsset(realPath, `${fingerprint}|wf|${bucketCount}`);
  const cacheDir = cacheDirForStorage(storageRoot);
  const cacheFile = path.join(cacheDir, `wf-${keyHash}.json`);

  if (fs.existsSync(cacheFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as {
        fingerprint?: string;
        peaks?: number[];
      };
      if (parsed.fingerprint === fingerprint && Array.isArray(parsed.peaks)) {
        return parsed.peaks;
      }
    } catch {
      // regenerate
    }
  }

  const dedupKey = `${storageRoot}::wf::${keyHash}`;
  const existing = inFlightWaveforms.get(dedupKey);
  if (existing) return await existing;

  const task = withConcurrencySlot(async () => {
    const res = await runFFmpegQuiet([
      '-i',
      realPath,
      '-vn',
      '-t',
      '300',
      '-ac',
      '1',
      '-ar',
      '1000',
      '-f',
      's16le',
      'pipe:1'
    ]);
    const buf = res.stdout;
    const totalSamples = Math.floor(buf.length / 2);
    if (!res.ok || totalSamples < 8) {
      return [];
    }
    const count = Math.min(bucketCount, totalSamples);
    const step = totalSamples / count;
    const rawPeaks: number[] = [];
    let maxPeak = 1;
    for (let b = 0; b < count; b++) {
      const start = Math.floor(b * step);
      const end = Math.max(start + 1, Math.min(totalSamples, Math.floor((b + 1) * step)));
      let peak = 0;
      for (let s = start; s < end; s++) {
        const val = Math.abs(buf.readInt16LE(s * 2));
        if (val > peak) peak = val;
      }
      rawPeaks.push(peak);
      if (peak > maxPeak) maxPeak = peak;
    }
    const peaks = rawPeaks.map((p) =>
      Number(Math.max(0.06, Math.min(1, maxPeak > 0 ? p / maxPeak : 0)).toFixed(2))
    );
    try {
      fs.mkdirSync(cacheDir, { recursive: true });
      const tmpWf = `${cacheFile}.${crypto.randomUUID()}.tmp`;
      fs.writeFileSync(tmpWf, JSON.stringify({ fingerprint, peaks }), 'utf8');
      fs.renameSync(tmpWf, cacheFile);
    } catch {
      // ignore cache write error
    }
    return peaks;
  }).finally(() => {
    inFlightWaveforms.delete(dedupKey);
  });

  inFlightWaveforms.set(dedupKey, task);
  return await task;
}
