import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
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
import { computeFastHash } from './disk-and-secrets';
import {
  getPreferredHardwareVideoArgs,
  inspectEffectOverlay,
  invalidateHardwareEncoderCache,
  runFFmpeg,
  softwareVideoArgs
} from './media-engine';
import { getStorageRoot } from './paths';

// ============================================================================
// Directory Helpers
// ============================================================================

function writableDir(preferred: string, fallbackName: string): string {
  try {
    fs.mkdirSync(preferred, { recursive: true });
    fs.accessSync(preferred, fs.constants.W_OK);
    return preferred;
  } catch {
    const fb = path.join(os.tmpdir(), fallbackName);
    fs.mkdirSync(fb, { recursive: true });
    return fb;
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
  if (!fs.existsSync(filePath)) {
    const wav = synthesizeBuiltinSFX(pack, slot);
    const tmp = `${filePath}.${crypto.randomUUID()}.tmp`;
    try {
      fs.writeFileSync(tmp, wav);
      fs.renameSync(tmp, filePath);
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
  const rootAssets = writableDir(getEffectsAssetsFolder(storageRoot), 'DramaCutEffectsAssets');
  const dir = path.join(rootAssets, subdirectory);
  fs.mkdirSync(dir, { recursive: true });
  const ext = path.extname(sourcePath).slice(1).toLowerCase() || 'dat';
  const stem = StitchFilenameHelper.sanitize(
    path.basename(sourcePath, path.extname(sourcePath)),
    24,
    'asset'
  );
  const dest = path.join(dir, `${stem}-${crypto.randomUUID().slice(0, 8)}.${ext}`);
  fs.copyFileSync(sourcePath, dest);
  return dest;
}

export async function detectActiveSoundSpans(
  filePath: string,
  audioTrackOrdinal: number | null | undefined,
  start: number,
  duration: number,
  signal?: AbortSignal
): Promise<Array<{ start: number; end: number }>> {
  if (audioTrackOrdinal == null || duration < 0.08 || !fs.existsSync(filePath)) {
    return [];
  }
  try {
    const res = await runFFmpeg(
      [
        '-ss',
        Math.max(0, start).toFixed(3),
        '-t',
        Math.max(0.08, duration).toFixed(3),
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

const inFlightProxyTasks = new Map<string, Promise<string>>();

export async function resolvePlayableOverlayProxy(
  sourcePath: string,
  hasAlphaHint?: boolean,
  cacheDir = getOverlayProxyCacheFolder(),
  signal?: AbortSignal
): Promise<string> {
  const resolved = fs.existsSync(sourcePath) ? fs.realpathSync(sourcePath) : sourcePath;
  if (!fs.existsSync(resolved)) {
    throw new Error(`特效视频文件不存在：${pathBasename(sourcePath)}`);
  }

  const info = await inspectEffectOverlay(resolved);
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
  const hash = computeFastHash(resolved).replace(/[/:]/g, '_');
  const proxyExt = hasAlpha ? 'webm' : 'mp4';
  const proxyPath = path.join(dir, `proxy_${hash}_v1.${proxyExt}`);
  if (fs.existsSync(proxyPath)) {
    return proxyPath;
  }

  const existing = inFlightProxyTasks.get(proxyPath);
  if (existing) return existing;

  const task = (async () => {
    const tmpOut = path.join(dir, `.${crypto.randomUUID()}.tmp.${proxyExt}`);
    try {
      if (hasAlpha) {
        const audioArgs =
          info.audioTrackOrdinal != null
            ? ['-map', `0:a:${info.audioTrackOrdinal}`, '-c:a', 'libopus', '-b:a', '128k', '-ac', '2', '-ar', '48000']
            : ['-an'];
        await runFFmpeg(
          [
            '-y',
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
          { signal }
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
            { signal }
          );
        };
        try {
          await runMP4(Boolean(hwArgs));
        } catch (err) {
          if ((err as Error)?.name === 'AbortError' || signal?.aborted) throw err;
          if (hwArgs) {
            fs.rmSync(tmpOut, { force: true });
            await runMP4(false);
            invalidateHardwareEncoderCache();
          } else {
            throw err;
          }
        }
      }
      fs.renameSync(tmpOut, proxyPath);
      return proxyPath;
    } catch (err) {
      fs.rmSync(tmpOut, { force: true });
      throw err;
    }
  })();

  inFlightProxyTasks.set(proxyPath, task);
  try {
    return await task;
  } finally {
    inFlightProxyTasks.delete(proxyPath);
  }
}
