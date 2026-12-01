import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { MediaAssetThumbMeta } from '../shared/types';
import { renameFileWithRetrySync } from './disk-and-secrets';
import { assetKindFromPath } from './media-library-fs';
import { probeFileJSON, resolveValidAudioStreamIndex, runTool } from './media-engine';
import { getStorageRoot } from './paths';
import { isPathUnderRoot } from './security-utils';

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

const SAFE_THUMB_SCALE_480 =
  "scale=w='max(2,min(480,trunc(iw*min(480/iw,480/ih)/2)*2))':h='max(2,min(480,trunc(ih*min(480/iw,480/ih)/2)*2))'";

function unwrapMediaPathInput(rawPath: string): string {
  const trimmed = (rawPath || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('dramacut-media://')) {
    try {
      const parsed = new URL(trimmed);
      return (parsed.searchParams.get('path') || '').trim();
    } catch {
      return '';
    }
  }
  return trimmed;
}

// Concurrency-limited deduplicated task runner
const inFlight = new Map<string, Promise<MediaAssetThumbMeta | null>>();
let activeWorkers = 0;
interface ConcurrencyWaiter {
  signal: AbortSignal;
  resolve: (acquired: boolean) => void;
}
const waitQueue: ConcurrencyWaiter[] = [];
let shutdownController = new AbortController();

export function disposeThumbnails(): void {
  const previous = shutdownController;
  shutdownController = new AbortController();
  previous.abort();
  // Synchronously clear all dedup maps so fresh post-dispose requests never reuse dead promises (CHAOS-10)
  inFlight.clear();
  inFlightWaveforms.clear();
  inFlightDetailedWaveforms.clear();
  inFlightFilmstrips.clear();
  const drained = waitQueue.splice(0, waitQueue.length);
  for (const waiter of drained) {
    waiter.resolve(false);
  }
}

function createTimedShutdownSignal(
  timeoutMs: number,
  parentSignal: AbortSignal = shutdownController.signal
): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const ac = new AbortController();
  if (parentSignal.aborted) {
    ac.abort();
    return { signal: ac.signal, cleanup: () => {} };
  }
  const onParentAbort = () => ac.abort();
  parentSignal.addEventListener('abort', onParentAbort, { once: true });
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  timer.unref?.();
  return {
    signal: ac.signal,
    cleanup: () => {
      clearTimeout(timer);
      parentSignal.removeEventListener('abort', onParentAbort);
    }
  };
}

async function withConcurrencySlot<T>(
  fn: (batchSignal: AbortSignal) => Promise<T>,
  abortedValue: T
): Promise<T> {
  const batchSignal = shutdownController.signal;
  if (batchSignal.aborted) return abortedValue;

  if (activeWorkers >= MAX_CONCURRENCY) {
    const acquired = await new Promise<boolean>((resolve) => {
      const waiter: ConcurrencyWaiter = {
        signal: batchSignal,
        resolve
      };
      const onAbort = () => {
        const idx = waitQueue.indexOf(waiter);
        if (idx >= 0) waitQueue.splice(idx, 1);
        resolve(false);
      };
      waiter.resolve = (ok: boolean) => {
        batchSignal.removeEventListener('abort', onAbort);
        resolve(ok);
      };
      batchSignal.addEventListener('abort', onAbort, { once: true });
      waitQueue.push(waiter);
    });
    if (!acquired) return abortedValue;
  } else {
    activeWorkers += 1;
  }

  try {
    if (batchSignal.aborted) return abortedValue;
    return await fn(batchSignal);
  } finally {
    // Transfer slot ownership atomically to the next live waiter to prevent microtask-gap concurrency overflow
    let handedOff = false;
    while (waitQueue.length > 0) {
      const next = waitQueue.shift()!;
      if (next.signal.aborted) {
        next.resolve(false);
        continue;
      }
      next.resolve(true);
      handedOff = true;
      break;
    }
    if (!handedOff) {
      activeWorkers = Math.max(0, activeWorkers - 1);
    }
  }
}

async function runFFmpegQuiet(
  args: string[],
  timeoutMs = 25_000,
  batchSignal: AbortSignal = shutdownController.signal
): Promise<{ ok: boolean; stdout: Buffer }> {
  if (batchSignal.aborted) {
    return { ok: false, stdout: Buffer.alloc(0) };
  }
  const { signal, cleanup } = createTimedShutdownSignal(timeoutMs, batchSignal);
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
  batchSignal: AbortSignal;
}): Promise<boolean> {
  const { filePath, outPath, duration, hasAlpha, codecName, batchSignal } = params;
  const tmpPath = `${outPath}.${crypto.randomUUID()}.tmp${path.extname(outPath)}`;
  const decoderArgs: string[] = [];
  if (hasAlpha && codecName === 'vp9') {
    decoderArgs.push('-c:v', 'libvpx-vp9');
  } else if (hasAlpha && codecName === 'vp8') {
    decoderArgs.push('-c:v', 'libvpx');
  }

  const encodeArgs = hasAlpha
    ? ['-pix_fmt', 'rgba', '-f', 'image2', '-update', '1']
    : ['-q:v', '4', '-f', 'image2', '-update', '1'];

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
      `thumbnail=24,${SAFE_THUMB_SCALE_480}`,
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
      SAFE_THUMB_SCALE_480,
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
    if (batchSignal.aborted) return false;
    const res = await runFFmpegQuiet(args, 25_000, batchSignal);
    if (res.ok && fs.existsSync(tmpPath) && fs.statSync(tmpPath).size > 0) {
      try {
        renameFileWithRetrySync(tmpPath, outPath);
        return true;
      } catch {
        // fall through to cleanup
      }
    }
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    if (batchSignal.aborted) return false;
  }
  return false;
}

async function extractAudioWaveform(
  filePath: string,
  bucketCount = 36,
  batchSignal: AbortSignal = shutdownController.signal
): Promise<{ peaks: number[]; failed: boolean }> {
  const res = await runFFmpegQuiet(
    [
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
    ],
    25_000,
    batchSignal
  );
  const buf = res.stdout;
  const totalSamples = Math.floor(buf.length / 2);
  if (!res.ok || totalSamples < bucketCount) {
    return {
      failed: true,
      peaks: Array.from({ length: bucketCount }, (_, i) =>
        Number((0.22 + 0.38 * Math.abs(Math.sin((i + 1) * 0.65))).toFixed(2))
      )
    };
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

  return {
    failed: false,
    peaks: rawPeaks.map((p) => {
      const norm = maxPeak > 0 ? p / maxPeak : 0;
      return Number(Math.max(0.12, Math.min(1, norm)).toFixed(2));
    })
  };
}

async function buildAndCacheThumbMeta(
  realPath: string,
  fingerprint: string,
  sizeBytes: number,
  storageRoot: string,
  batchSignal: AbortSignal
): Promise<MediaAssetThumbMeta | null> {
  if (batchSignal.aborted) return null;
  const kind = assetKindFromPath(realPath);
  if (!kind || kind === 'font') return null;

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
    const { signal: probeSignal, cleanup: cleanupProbe } = createTimedShutdownSignal(
      15_000,
      batchSignal
    );
    let probe: Awaited<ReturnType<typeof probeFileJSON>>;
    try {
      probe = await probeFileJSON(realPath, probeSignal);
    } finally {
      cleanupProbe();
    }
    if (batchSignal.aborted) return null;
    const streams = probe.streams ?? [];

    if (kind === 'audio') {
      const audioStream = streams.find((s) => s.codec_type === 'audio');
      duration = Math.max(0, Number(probe.format?.duration ?? audioStream?.duration ?? 0) || 0);
      codecName = audioStream?.codec_name ?? ext;
      const wf = await extractAudioWaveform(realPath, 36, batchSignal);
      waveformPeaks = wf.peaks;
      if (wf.failed) {
        thumbFailed = true;
      }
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
          outExt === '.png'
            ? ['-pix_fmt', 'rgba', '-f', 'image2', '-update', '1']
            : ['-q:v', '4', '-f', 'image2', '-update', '1'];
        const res = await runFFmpegQuiet(
          [
            '-i',
            realPath,
            '-vf',
            SAFE_THUMB_SCALE_480,
            '-frames:v',
            '1',
            ...encodeArgs,
            tmpPath
          ],
          25_000,
          batchSignal
        );
        let renamed = false;
        if (res.ok && fs.existsSync(tmpPath) && fs.statSync(tmpPath).size > 0) {
          try {
            renameFileWithRetrySync(tmpPath, outPath);
            thumbFileName = outName;
            renamed = true;
          } catch {
            // fall through to cleanup
          }
        }
        if (!renamed) {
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
        codecName,
        batchSignal
      });
      if (extracted) {
        thumbFileName = outName;
      } else {
        thumbFailed = true;
      }
    }
  } catch {
    if (batchSignal.aborted) return null;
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

  if (batchSignal.aborted) return null;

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
    const tmpMeta = `${metaPath}.${crypto.randomUUID()}.tmp`;
    try {
      fs.writeFileSync(tmpMeta, JSON.stringify(diskPayload), 'utf8');
      renameFileWithRetrySync(tmpMeta, metaPath);
    } catch {
      try {
        if (fs.existsSync(tmpMeta)) fs.unlinkSync(tmpMeta);
      } catch {
        // ignore cleanup
      }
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
  rawFilePath: string,
  storageRoot = getStorageRoot()
): Promise<MediaAssetThumbMeta | null> {
  const filePath = unwrapMediaPathInput(rawFilePath);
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
        // Guard against tampered .meta.json path traversal (CHAOS-12)
        let safeThumbName: string | null = null;
        let thumbPath: string | null = null;
        if (typeof cached.thumbFileName === 'string' && cached.thumbFileName.length > 0) {
          const rawName = cached.thumbFileName;
          const isSingleSegment =
            path.basename(rawName) === rawName &&
            !rawName.includes('/') &&
            !rawName.includes('\\') &&
            !rawName.includes('..') &&
            !rawName.includes('\0');
          if (!isSingleSegment) {
            throw new Error('invalid cached thumbFileName');
          }
          const candidate = path.resolve(cacheDir, rawName);
          if (!isPathUnderRoot(candidate, cacheDir)) {
            throw new Error('escaped cached thumbPath');
          }
          safeThumbName = rawName;
          thumbPath = candidate;
        } else if (cached.useOriginalAsThumb) {
          thumbPath = realPath;
        }
        const dimsValid =
          Number.isFinite(cached.width) &&
          cached.width >= 0 &&
          Number.isFinite(cached.height) &&
          cached.height >= 0 &&
          Number.isFinite(cached.duration) &&
          cached.duration >= 0;
        const thumbFileReady =
          !safeThumbName ||
          (Boolean(thumbPath) &&
            (() => {
              try {
                return fs.statSync(thumbPath!).size > 0;
              } catch {
                return false;
              }
            })());
        if (dimsValid && thumbFileReady) {
          // Throttled LRU mtime touch so actively viewed thumbnails aren't evicted by TTL (BUG-055)
          try {
            const metaStat = fs.statSync(metaPath);
            if (Date.now() - metaStat.mtimeMs > 12 * 3600 * 1000) {
              const now = new Date();
              void fs.promises.utimes(metaPath, now, now).catch(() => undefined);
              if (safeThumbName && thumbPath) {
                void fs.promises.utimes(thumbPath, now, now).catch(() => undefined);
              }
            }
          } catch {
            // ignore touch failure
          }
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

  const task = withConcurrencySlot(
    (batchSignal) =>
      buildAndCacheThumbMeta(realPath, fingerprint, stat.size, storageRoot, batchSignal),
    null
  ).finally(() => {
    if (inFlight.get(dedupKey) === task) inFlight.delete(dedupKey);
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
  rawFilePath: string,
  bucketCountRaw = 120,
  storageRoot = getStorageRoot()
): Promise<number[]> {
  const filePath = unwrapMediaPathInput(rawFilePath);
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

  const task = withConcurrencySlot(async (batchSignal) => {
    const res = await runFFmpegQuiet(
      [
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
      ],
      25_000,
      batchSignal
    );
    if (batchSignal.aborted) return [];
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
    const tmpWf = `${cacheFile}.${crypto.randomUUID()}.tmp`;
    try {
      fs.mkdirSync(cacheDir, { recursive: true });
      fs.writeFileSync(tmpWf, JSON.stringify({ fingerprint, peaks }), 'utf8');
      renameFileWithRetrySync(tmpWf, cacheFile);
    } catch {
      try {
        if (fs.existsSync(tmpWf)) fs.unlinkSync(tmpWf);
      } catch {
        // ignore cleanup
      }
    }
    return peaks;
  }, []).finally(() => {
    if (inFlightWaveforms.get(dedupKey) === task) inFlightWaveforms.delete(dedupKey);
  });

  inFlightWaveforms.set(dedupKey, task);
  return await task;
}

export interface DetailedWaveformResult {
  peaks: number[];
  samplesPerSecond: number;
  duration: number;
}

const inFlightDetailedWaveforms = new Map<string, Promise<DetailedWaveformResult | null>>();

/**
 * Extracts high-resolution time-aligned normalized [0..1] amplitude peaks (default 20Hz = 50ms/bucket)
 * for precision trim scrubbing & zooming, with disk caching and optional audio stream selection.
 */
export async function getDetailedAudioWaveform(
  rawFilePath: string,
  audioStreamIndex: number | null | undefined = null,
  samplesPerSecondRaw = 20,
  storageRoot = getStorageRoot()
): Promise<DetailedWaveformResult | null> {
  const filePath = unwrapMediaPathInput(rawFilePath);
  if (!filePath || !fs.existsSync(filePath)) return null;
  const samplesPerSecond = Math.max(
    4,
    Math.min(40, Math.round(Number.isFinite(samplesPerSecondRaw) ? samplesPerSecondRaw : 20))
  );
  const trackTag =
    audioStreamIndex != null && Number.isInteger(audioStreamIndex) && audioStreamIndex >= 0
      ? `s${audioStreamIndex}`
      : 'def';

  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
    if (!stat.isFile()) return null;
  } catch {
    return null;
  }

  const realPath = safeRealpath(filePath);
  const fingerprint = `${stat.size}-${Math.floor(stat.mtimeMs)}`;
  const keyHash = hashKeyForAsset(realPath, `${fingerprint}|wf-hd|${samplesPerSecond}|${trackTag}`);
  const cacheDir = cacheDirForStorage(storageRoot);
  const cacheFile = path.join(cacheDir, `wf-hd-${keyHash}.json`);

  if (fs.existsSync(cacheFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as {
        fingerprint?: string;
        peaks?: number[];
        samplesPerSecond?: number;
        duration?: number;
      };
      if (
        parsed.fingerprint === fingerprint &&
        Array.isArray(parsed.peaks) &&
        typeof parsed.samplesPerSecond === 'number' &&
        typeof parsed.duration === 'number'
      ) {
        return {
          peaks: parsed.peaks,
          samplesPerSecond: parsed.samplesPerSecond,
          duration: parsed.duration
        };
      }
    } catch {
      // regenerate
    }
  }

  const dedupKey = `${storageRoot}::wf-hd::${keyHash}`;
  const existing = inFlightDetailedWaveforms.get(dedupKey);
  if (existing) return await existing;

  const task = withConcurrencySlot(async (batchSignal): Promise<DetailedWaveformResult | null> => {
    const decodeSampleRate = 1000;
    const resolvedStreamIdx =
      audioStreamIndex != null && Number.isInteger(audioStreamIndex) && audioStreamIndex >= 0
        ? await resolveValidAudioStreamIndex(realPath, audioStreamIndex)
        : null;
    const baseArgs = (mapTrack: boolean): string[] => {
      const args = ['-i', realPath, '-vn', '-t', '3600'];
      if (mapTrack && resolvedStreamIdx != null) {
        args.push('-map', `0:${resolvedStreamIdx}`);
      }
      args.push('-ac', '1', '-ar', String(decodeSampleRate), '-f', 's16le', 'pipe:1');
      return args;
    };

    let res = await runFFmpegQuiet(baseArgs(true), 25_000, batchSignal);
    if (batchSignal.aborted) return null;
    if ((!res.ok || res.stdout.length < 16) && audioStreamIndex != null) {
      res = await runFFmpegQuiet(baseArgs(false), 25_000, batchSignal);
      if (batchSignal.aborted) return null;
    }

    const buf = res.stdout;
    const totalSamples = Math.floor(buf.length / 2);
    if (!res.ok || totalSamples < 8) {
      return null;
    }

    const decodedDuration = totalSamples / decodeSampleRate;
    const maxBuckets = 24000;
    const effectiveRate =
      decodedDuration * samplesPerSecond > maxBuckets
        ? maxBuckets / decodedDuration
        : samplesPerSecond;
    const bucketCount = Math.max(16, Math.min(maxBuckets, Math.ceil(decodedDuration * effectiveRate)));
    const samplesPerBucket = decodeSampleRate / effectiveRate;

    const rawPeaks: number[] = [];
    let maxPeak = 1;
    for (let b = 0; b < bucketCount; b++) {
      const start = Math.floor(b * samplesPerBucket);
      const end = Math.max(start + 1, Math.min(totalSamples, Math.floor((b + 1) * samplesPerBucket)));
      if (start >= totalSamples) break;
      let peak = 0;
      for (let s = start; s < end; s++) {
        const val = Math.abs(buf.readInt16LE(s * 2));
        if (val > peak) peak = val;
      }
      rawPeaks.push(peak);
      if (peak > maxPeak) maxPeak = peak;
    }

    const peaks = rawPeaks.map((p) =>
      Number(Math.max(0.03, Math.min(1, maxPeak > 0 ? p / maxPeak : 0)).toFixed(2))
    );
    const result: DetailedWaveformResult = {
      peaks,
      samplesPerSecond: Number(effectiveRate.toFixed(4)),
      duration: Number(decodedDuration.toFixed(3))
    };

    const tmpWf = `${cacheFile}.${crypto.randomUUID()}.tmp`;
    try {
      fs.mkdirSync(cacheDir, { recursive: true });
      fs.writeFileSync(tmpWf, JSON.stringify({ fingerprint, ...result }), 'utf8');
      renameFileWithRetrySync(tmpWf, cacheFile);
    } catch {
      try {
        if (fs.existsSync(tmpWf)) fs.unlinkSync(tmpWf);
      } catch {
        // ignore cleanup
      }
    }
    return result;
  }, null).finally(() => {
    if (inFlightDetailedWaveforms.get(dedupKey) === task) {
      inFlightDetailedWaveforms.delete(dedupKey);
    }
  });

  inFlightDetailedWaveforms.set(dedupKey, task);
  return await task;
}

export interface VideoFilmstripDiskInfo {
  spritePath: string;
  frameCount: number;
  frameWidth: number;
  frameHeight: number;
  duration: number;
}

const inFlightFilmstrips = new Map<string, Promise<VideoFilmstripDiskInfo | null>>();

/**
 * Generates and caches a single horizontal JPEG filmstrip sprite (`frameCount` x 1)
 * for timeline main-track visual thumbnails.
 */
export async function getVideoFilmstrip(
  rawFilePath: string,
  frameCountRaw = 32,
  storageRoot = getStorageRoot()
): Promise<VideoFilmstripDiskInfo | null> {
  const filePath = unwrapMediaPathInput(rawFilePath);
  if (!filePath || !fs.existsSync(filePath)) return null;
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
    if (!stat.isFile()) return null;
  } catch {
    return null;
  }

  const frameCount = Math.max(4, Math.min(48, Math.round(Number(frameCountRaw) || 32)));
  const realPath = safeRealpath(filePath);
  const fingerprint = `${stat.size}-${Math.floor(stat.mtimeMs)}`;
  const keyHash = hashKeyForAsset(realPath, `${fingerprint}|filmstrip-v2|${frameCount}`);
  const cacheDir = cacheDirForStorage(storageRoot);
  const spritePath = path.join(cacheDir, `filmstrip-${keyHash}.jpg`);
  const metaPath = path.join(cacheDir, `filmstrip-${keyHash}.json`);

  if (fs.existsSync(spritePath) && fs.existsSync(metaPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as {
        fingerprint?: string;
        frameCount?: number;
        frameWidth?: number;
        frameHeight?: number;
        duration?: number;
      };
      if (
        parsed.fingerprint === fingerprint &&
        typeof parsed.duration === 'number' &&
        parsed.duration > 0 &&
        typeof parsed.frameWidth === 'number' &&
        parsed.frameWidth > 0 &&
        typeof parsed.frameHeight === 'number' &&
        parsed.frameHeight > 0 &&
        fs.statSync(spritePath).size > 0
      ) {
        return {
          spritePath,
          frameCount: parsed.frameCount ?? frameCount,
          frameWidth: parsed.frameWidth,
          frameHeight: parsed.frameHeight,
          duration: parsed.duration
        };
      }
    } catch {
      // regenerate
    }
  }

  const dedupKey = `${storageRoot}::filmstrip::${keyHash}`;
  const existing = inFlightFilmstrips.get(dedupKey);
  if (existing) return await existing;

  const task = withConcurrencySlot(async (batchSignal): Promise<VideoFilmstripDiskInfo | null> => {
    let duration = 0;
    let srcWidth = 0;
    let srcHeight = 0;
    try {
      const { signal: probeSignal, cleanup: cleanupProbe } = createTimedShutdownSignal(
        12_000,
        batchSignal
      );
      try {
        const probe = await probeFileJSON(realPath, probeSignal);
        const vStream = probe.streams?.find(
          (s) => s.codec_type === 'video' && (s.disposition?.attached_pic ?? 0) !== 1
        );
        if (!vStream) return null;
        const fmtDur = Number(probe.format?.duration ?? 0) || 0;
        const vidDur = Number(vStream.duration ?? 0) || 0;
        const effectiveDur =
          fmtDur > 0 && vidDur > 0 ? Math.min(fmtDur, vidDur) : fmtDur || vidDur;
        duration = Math.max(0.1, effectiveDur);
        if (vStream.width && vStream.height) {
          let rotation = 0;
          let hasSideRotation = false;
          if (Array.isArray(vStream.side_data_list)) {
            const r = vStream.side_data_list.find((d) => typeof d.rotation === 'number')?.rotation;
            if (r != null) {
              rotation = Math.round(r);
              hasSideRotation = true;
            }
          }
          if (!hasSideRotation && vStream.tags?.rotate) {
            rotation = Number.parseInt(vStream.tags.rotate, 10) || 0;
          }
          const rotated = Math.abs(rotation) % 180 === 90;
          srcWidth = rotated ? vStream.height : vStream.width;
          srcHeight = rotated ? vStream.width : vStream.height;
        }
      } finally {
        cleanupProbe();
      }
    } catch {
      return null;
    }

    if (batchSignal.aborted) return null;

    const srcAspect = srcWidth > 0 && srcHeight > 0 ? srcWidth / srcHeight : 9 / 16;
    const clampedAspect = Math.max(2 / 3, Math.min(16 / 9, srcAspect));
    let frameHeight = 144;
    let frameWidth = Math.max(64, Math.round((frameHeight * clampedAspect) / 2) * 2);
    const maxSpriteWidth = 7680;
    if (frameWidth * frameCount > maxSpriteWidth) {
      const scale = maxSpriteWidth / (frameWidth * frameCount);
      frameHeight = Math.max(72, Math.floor((frameHeight * scale) / 2) * 2);
      frameWidth = Math.max(48, Math.floor((frameWidth * scale) / 2) * 2);
    }

    fs.mkdirSync(cacheDir, { recursive: true });
    const tmpPath = `${spritePath}.${crypto.randomUUID()}.tmp.jpg`;
    // Lower fps floor from 0.02 to 0.0005 so videos longer than 26.7 min stay evenly sampled across full duration (QA-P2-15)
    const fps = Math.max(0.0005, frameCount / Math.max(0.2, duration));
    const vf = `fps=${fps.toFixed(6)},scale=w='min(4096,max(${frameWidth},trunc(iw*max(${frameWidth}/iw,${frameHeight}/ih)/2)*2))':h='min(4096,max(${frameHeight},trunc(ih*max(${frameWidth}/iw,${frameHeight}/ih)/2)*2))':flags=lanczos,crop=${frameWidth}:${frameHeight},tile=${frameCount}x1`;

    // Full decode with low thread count avoids sparse-GOP `-skip_frame nokey` black trailing tiles
    const res = await runFFmpegQuiet(
      [
        '-threads',
        '2',
        '-i',
        realPath,
        '-map',
        '0:V:0',
        '-vf',
        vf,
        '-frames:v',
        '1',
        '-q:v',
        '3',
        '-f',
        'image2',
        '-update',
        '1',
        tmpPath
      ],
      30_000,
      batchSignal
    );
    let ok = false;
    if (!batchSignal.aborted && res.ok && fs.existsSync(tmpPath) && fs.statSync(tmpPath).size > 0) {
      try {
        renameFileWithRetrySync(tmpPath, spritePath);
        ok = true;
      } catch {
        ok = false;
      }
    }
    if (!ok) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup
      }
      return null;
    }

    const info: VideoFilmstripDiskInfo = {
      spritePath,
      frameCount,
      frameWidth,
      frameHeight,
      duration: Number(duration.toFixed(3))
    };
    const tmpMeta = `${metaPath}.${crypto.randomUUID()}.tmp`;
    try {
      fs.writeFileSync(tmpMeta, JSON.stringify({ fingerprint, ...info }), 'utf8');
      renameFileWithRetrySync(tmpMeta, metaPath);
    } catch {
      try {
        if (fs.existsSync(tmpMeta)) fs.unlinkSync(tmpMeta);
      } catch {
        // ignore cleanup
      }
    }
    return info;
  }, null).finally(() => {
    if (inFlightFilmstrips.get(dedupKey) === task) inFlightFilmstrips.delete(dedupKey);
  });

  inFlightFilmstrips.set(dedupKey, task);
  return await task;
}
