import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  EffectsSFXSlot,
  EffectsSoundPack,
  EffectsTemplateConfig
} from '../shared/types';
import {
  sfxSlotFileKey,
  soundPackKey,
  synthesizeBuiltinSFX
} from '../shared/effects-audio-synth';
import { StitchFilenameHelper } from '../shared/stitch-combiner';
import { pathBasename } from '../shared/theme';
import { computeFastHash, renameFileWithRetrySync } from './disk-and-secrets';
import {
  getCachedHardwareEncoderName,
  getPreferredHardwareVideoArgs,
  inspectEffectOverlay,
  invalidateHardwareEncoderCache,
  runFFmpeg,
  shouldFallbackFromHardwareError,
  softwareVideoArgs
} from './media-engine';
import { getStorageRoot } from './paths';
import { isNVENCConcurrencyError } from './render-pool';
import {
  getSecureOsTempFallbackDir,
  isSensitiveAppMetadataFile,
  isSymlinkPath,
  isUncPath,
  validateAudioMagicBytes,
  validateImageMagicBytes
} from './security-utils';

const ALLOWED_CUSTOM_ICON_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp']);
const ALLOWED_CUSTOM_SFX_EXTS = new Set(['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg']);

// ============================================================================
// Directory Helpers
// ============================================================================

function writableDir(preferred: string, fallbackName: string): string {
  try {
    fs.mkdirSync(preferred, { recursive: true });
    fs.accessSync(preferred, fs.constants.W_OK);
    return preferred;
  } catch {
    return getSecureOsTempFallbackDir(fallbackName);
  }
}

export function getSFXCacheFolder(storageRoot = getStorageRoot()): string {
  return path.join(storageRoot, 'EffectsSFXCache');
}

export function getEffectsAssetsFolder(storageRoot = getStorageRoot()): string {
  return path.join(storageRoot, 'EffectsAssets');
}

export function getOverlayProxyCacheFolder(storageRoot = getStorageRoot()): string {
  return path.join(storageRoot, 'EffectsOverlayProxyCache');
}

// ============================================================================
// Built-in SFX Cache, Custom Asset Storage & Smart Ducking Span Detection
// ============================================================================

export function ensureBuiltinSFXFile(
  pack: EffectsSoundPack,
  slot: EffectsSFXSlot,
  cacheDir = getSFXCacheFolder()
): string {
  const targetDir = writableDir(cacheDir, 'DramaCutEffectsSFXCache');
  const filePath = path.join(
    targetDir,
    `sfx_v1_${soundPackKey(pack)}_${sfxSlotFileKey(slot)}.wav`
  );
  let validCached = false;
  if (fs.existsSync(filePath)) {
    try {
      validCached = fs.statSync(filePath).size > 44;
    } catch {
      validCached = false;
    }
  }
  if (!validCached) {
    const wav = synthesizeBuiltinSFX(pack, slot);
    const tmp = `${filePath}.${crypto.randomUUID()}.tmp`;
    try {
      fs.writeFileSync(tmp, wav);
      renameFileWithRetrySync(tmp, filePath);
    } catch (err) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // ignore cleanup error
      }
      throw err;
    }
  }
  return filePath;
}

export function resolvedSFXPath(
  slot: EffectsSFXSlot,
  config: EffectsTemplateConfig,
  cacheDir = getSFXCacheFolder()
): string {
  const custom = config.customSFXPaths?.[slot]?.trim();
  if (custom && fs.existsSync(custom)) {
    return custom;
  }
  return ensureBuiltinSFXFile(config.soundPack, slot, cacheDir);
}

export function copyCustomAssetToCache(
  sourcePath: string,
  subdirectory: 'Icons' | 'SFX',
  storageRoot = getStorageRoot()
): string {
  const raw = String(sourcePath ?? '').trim();
  if (!raw || raw.includes('\0') || isUncPath(raw) || isSymlinkPath(raw)) {
    throw new Error('自定义资源路径无效或不受安全策略允许。');
  }
  const realSrc = fs.realpathSync(path.resolve(raw));
  if (isSensitiveAppMetadataFile(realSrc)) {
    throw new Error('出于安全限制，不允许读取应用内部数据文件。');
  }
  const ext = path.extname(realSrc).slice(1).toLowerCase();
  const allowedExts =
    subdirectory === 'Icons' ? ALLOWED_CUSTOM_ICON_EXTS : ALLOWED_CUSTOM_SFX_EXTS;
  if (!ext || !allowedExts.has(ext)) {
    throw new Error(
      subdirectory === 'Icons'
        ? '自定义图标仅支持 PNG / JPG / WebP / GIF / BMP 格式。'
        : '自定义音效仅支持 MP3 / WAV / M4A / AAC / FLAC / OGG 格式。'
    );
  }
  if (subdirectory === 'Icons') {
    const magic = validateImageMagicBytes(realSrc);
    if (!magic.valid) {
      throw new Error(`自定义图标文件校验失败：${magic.reason}`);
    }
  } else {
    const magic = validateAudioMagicBytes(realSrc);
    if (!magic.valid) {
      throw new Error(`自定义音效文件校验失败：${magic.reason}`);
    }
  }
  const rootAssets = writableDir(getEffectsAssetsFolder(storageRoot), 'DramaCutEffectsAssets');
  const dir = path.join(rootAssets, subdirectory);
  fs.mkdirSync(dir, { recursive: true });
  const stem = StitchFilenameHelper.sanitize(
    path.basename(realSrc, path.extname(realSrc)),
    24,
    'asset'
  );
  const dest = path.join(dir, `${stem}-${crypto.randomUUID().slice(0, 8)}.${ext}`);
  fs.copyFileSync(realSrc, dest);
  return dest;
}

export async function detectActiveSoundSpans(
  filePath: string,
  audioTrackOrdinal: number | null | undefined,
  start: number,
  duration: number,
  signal?: AbortSignal
): Promise<Array<{ start: number; end: number }>> {
  const safeStart = Number.isFinite(start) && start > 0 ? start : 0;
  const safeDuration = Number.isFinite(duration) ? duration : 0;
  if (
    audioTrackOrdinal == null ||
    !Number.isInteger(audioTrackOrdinal) ||
    audioTrackOrdinal < 0 ||
    safeDuration < 0.08 ||
    !fs.existsSync(filePath)
  ) {
    return [];
  }
  try {
    const res = await runFFmpeg(
      [
        '-ss',
        safeStart.toFixed(3),
        '-t',
        Math.max(0.08, safeDuration).toFixed(3),
        '-i',
        filePath,
        '-map',
        `0:a:${audioTrackOrdinal}`,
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
    const windowSamples = 800; // 100ms at 8kHz
    const windowCount = Math.floor(totalSamples / windowSamples);
    if (windowCount <= 0) return [];

    const rmsThreshold = 0.01259; // ~ -38 dBFS
    const spans: Array<{ start: number; end: number }> = [];
    for (let w = 0; w < windowCount; w++) {
      const s = w * windowSamples;
      const e = Math.min(totalSamples, s + windowSamples);
      let sumSq = 0;
      for (let idx = s; idx < e; idx++) {
        const norm = buf.readInt16LE(idx * 2) / 32768.0;
        sumSq += norm * norm;
      }
      const rms = Math.sqrt(sumSq / Math.max(1, e - s));
      if (rms >= rmsThreshold) {
        const t0 = w * 0.1;
        const t1 = Math.min(duration, (w + 1) * 0.1);
        if (spans.length > 0 && t0 <= spans[spans.length - 1].end + 0.3) {
          spans[spans.length - 1].end = Math.max(spans[spans.length - 1].end, t1);
        } else {
          spans.push({ start: t0, end: t1 });
        }
      }
    }
    return spans;
  } catch (err) {
    if ((err as Error)?.name === 'AbortError' || signal?.aborted) throw err;
    return [];
  }
}

// ============================================================================
// Cross-Platform Overlay Preview Proxy Cache (WebM VP9-Alpha / H.264 MP4)
// ============================================================================

interface SharedProxyTaskEntry {
  promise: Promise<string>;
  controller: AbortController;
  activeCallers: number;
}
const inFlightProxyTasks = new Map<string, SharedProxyTaskEntry>();
const MAX_CONCURRENT_PROXY_TRANSCODES = 2;
let activeProxyTranscodes = 0;
interface ProxyWaiter {
  resolve: () => void;
  reject: (err: Error) => void;
}
const proxyWaitQueue: ProxyWaiter[] = [];
let proxyShutdownEpoch = 0;

/**
 * Cancels all in-flight and queued overlay proxy transcode tasks immediately so
 * queued items never spawn fresh FFmpeg processes after app shutdown / bulk cancel (QA-P0-04).
 */
export function cancelAllProxyTranscodes(): void {
  proxyShutdownEpoch += 1;
  while (proxyWaitQueue.length > 0) {
    const waiter = proxyWaitQueue.shift();
    try {
      waiter?.reject(new DOMException('已取消', 'AbortError'));
    } catch {
      // ignore
    }
  }
  for (const [key, entry] of Array.from(inFlightProxyTasks.entries())) {
    inFlightProxyTasks.delete(key);
    try {
      entry.controller.abort(new DOMException('已取消', 'AbortError'));
    } catch {
      // ignore
    }
  }
}

async function withProxyTranscodeSlot<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
  const startEpoch = proxyShutdownEpoch;
  if (activeProxyTranscodes >= MAX_CONCURRENT_PROXY_TRANSCODES) {
    await new Promise<void>((resolve, reject) => {
      const waiter: ProxyWaiter = {
        resolve: () => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        },
        reject: (err: Error) => {
          signal?.removeEventListener('abort', onAbort);
          reject(err);
        }
      };
      const onAbort = () => {
        const idx = proxyWaitQueue.indexOf(waiter);
        if (idx >= 0) proxyWaitQueue.splice(idx, 1);
        reject(new DOMException('已取消', 'AbortError'));
      };
      proxyWaitQueue.push(waiter);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  } else {
    activeProxyTranscodes += 1;
  }
  try {
    if (signal?.aborted || proxyShutdownEpoch !== startEpoch) {
      throw new DOMException('已取消', 'AbortError');
    }
    return await fn();
  } finally {
    // Transfer slot ownership atomically to next queued waiter to prevent microtask-gap overflow
    const next = proxyWaitQueue.shift();
    if (next) {
      next.resolve();
    } else {
      activeProxyTranscodes = Math.max(0, activeProxyTranscodes - 1);
    }
  }
}

function attachCallerToSharedProxyTask(
  entry: SharedProxyTaskEntry,
  signal?: AbortSignal
): Promise<string> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('已取消', 'AbortError'));
  }
  entry.activeCallers += 1;
  let detached = false;
  const detach = (wasAborted: boolean) => {
    if (detached) return;
    detached = true;
    entry.activeCallers = Math.max(0, entry.activeCallers - 1);
    // Only abort the shared FFmpeg transcode when ALL attached callers have aborted (CHAOS-10)
    if (wasAborted && entry.activeCallers === 0) {
      entry.controller.abort();
    }
  };

  return new Promise<string>((resolve, reject) => {
    const onAbort = () => {
      detach(true);
      reject(new DOMException('已取消', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    entry.promise.then(
      (res) => {
        signal?.removeEventListener('abort', onAbort);
        detach(false);
        if (!signal?.aborted) resolve(res);
      },
      (err) => {
        signal?.removeEventListener('abort', onAbort);
        detach(false);
        if (!signal?.aborted) reject(err);
      }
    );
  });
}

export async function resolvePlayableOverlayProxy(
  sourcePath: string,
  hasAlphaHint?: boolean,
  cacheDir = getOverlayProxyCacheFolder(),
  signal?: AbortSignal
): Promise<string> {
  if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
  const resolved = fs.existsSync(sourcePath) ? fs.realpathSync(sourcePath) : sourcePath;
  if (!fs.existsSync(resolved)) {
    throw new Error(`特效视频文件不存在：${pathBasename(sourcePath)}`);
  }

  const info = await inspectEffectOverlay(resolved, signal);
  const ext = path.extname(resolved).slice(1).toLowerCase();
  const codec = info.codecName.toLowerCase();
  const hasAlpha = hasAlphaHint ?? info.hasAlpha;

  // Already Chromium-native playable with alpha intact (VP8/VP9 WebM) or H.264 MP4
  if (hasAlpha) {
    if (ext === 'webm' && (codec === 'vp9' || codec === 'vp8')) {
      return resolved;
    }
  } else if ((ext === 'mp4' || ext === 'm4v') && codec === 'h264') {
    return resolved;
  }

  const dir = writableDir(cacheDir, 'DramaCutEffectsOverlayProxyCache');
  const hash =
    computeFastHash(resolved)
      .replace(/[^A-Za-z0-9._-]/g, '_')
      .replace(/\.{2,}/g, '_') || 'proxy';
  const proxyExt = hasAlpha ? 'webm' : 'mp4';
  const proxyPath = path.join(dir, `proxy_${hash}_v1.${proxyExt}`);
  if (fs.existsSync(proxyPath)) {
    // Touch mtime on hit (throttled) so TTL/LRU pruning reflects real recency (BUG-055)
    try {
      const st = fs.statSync(proxyPath);
      if (Date.now() - st.mtimeMs > 12 * 3600 * 1000) {
        const now = new Date();
        void fs.promises.utimes(proxyPath, now, now).catch(() => undefined);
      }
    } catch {
      // ignore touch error
    }
    return proxyPath;
  }

  const existing = inFlightProxyTasks.get(proxyPath);
  if (existing) {
    return attachCallerToSharedProxyTask(existing, signal);
  }

  const sharedCtrl = new AbortController();
  const sharedSignal = sharedCtrl.signal;
  const task = withProxyTranscodeSlot(async () => {
    if (fs.existsSync(proxyPath)) {
      return proxyPath;
    }
    const tmpOut = path.join(dir, `.${crypto.randomUUID()}.tmp.${proxyExt}`);
    try {
      if (hasAlpha) {
        const audioArgs =
          info.audioTrackOrdinal != null
            ? ['-map', `0:a:${info.audioTrackOrdinal}`, '-c:a', 'libopus', '-b:a', '128k', '-ac', '2', '-ar', '48000']
            : ['-an'];
        const alphaDecoderArgs =
          codec === 'vp8' || codec === 'vp9'
            ? ['-c:v', codec === 'vp8' ? 'libvpx' : 'libvpx-vp9']
            : [];
        await runFFmpeg(
          [
            '-y',
            ...alphaDecoderArgs,
            '-i',
            resolved,
            '-map',
            '0:V:0',
            '-vf',
            'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuva420p',
            '-c:v',
            'libvpx-vp9',
            '-pix_fmt',
            'yuva420p',
            '-auto-alt-ref',
            '0',
            '-b:v',
            '0',
            '-crf',
            '24',
            '-deadline',
            'realtime',
            '-cpu-used',
            '4',
            ...audioArgs,
            tmpOut
          ],
          { signal: sharedSignal }
        );
      } else {
        const hwArgs = await getPreferredHardwareVideoArgs();
        const audioArgs =
          info.audioTrackOrdinal != null
            ? ['-map', `0:a:${info.audioTrackOrdinal}`, '-c:a', 'aac', '-b:a', '160k', '-ac', '2', '-ar', '48000']
            : ['-an'];
        const runMP4 = async (useHardware: boolean) => {
          const videoArgs = useHardware && hwArgs ? hwArgs : softwareVideoArgs(false);
          await runFFmpeg(
            [
              '-y',
              '-i',
              resolved,
              '-map',
              '0:V:0',
              '-vf',
              'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p',
              ...videoArgs,
              ...audioArgs,
              '-movflags',
              '+faststart',
              tmpOut
            ],
            { signal: sharedSignal }
          );
        };
        try {
          await runMP4(Boolean(hwArgs));
        } catch (err) {
          if ((err as Error)?.name === 'AbortError' || sharedSignal.aborted) throw err;
          if (hwArgs && shouldFallbackFromHardwareError(err)) {
            try {
              fs.rmSync(tmpOut, { force: true });
            } catch {
              // ignore locked temp file
            }
            await runMP4(false);
            if (!isNVENCConcurrencyError(err)) {
              invalidateHardwareEncoderCache(getCachedHardwareEncoderName());
            }
          } else {
            throw err;
          }
        }
      }
      if (sharedSignal.aborted) {
        throw new DOMException('已取消', 'AbortError');
      }
      renameFileWithRetrySync(tmpOut, proxyPath);
      return proxyPath;
    } catch (err) {
      try {
        fs.rmSync(tmpOut, { force: true });
      } catch {
        // ignore cleanup error
      }
      throw err;
    }
  }, sharedSignal);

  const entry: SharedProxyTaskEntry = {
    promise: task,
    controller: sharedCtrl,
    activeCallers: 0
  };
  inFlightProxyTasks.set(proxyPath, entry);
  task.finally(() => {
    if (inFlightProxyTasks.get(proxyPath) === entry) {
      inFlightProxyTasks.delete(proxyPath);
    }
  }).catch(() => undefined);

  return attachCallerToSharedProxyTask(entry, signal);
}
