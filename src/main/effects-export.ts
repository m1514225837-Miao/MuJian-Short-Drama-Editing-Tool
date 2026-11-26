import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type {
  EffectsEvent,
  EffectsOverlayVideoItem,
  EffectsSFXSlot,
  EffectsSoundPack,
  EffectsTemplateConfig,
  EffectsVideoItem,
  EffectsVideoOverlaySettings
} from '../shared/types';
import { resolveExportDimensions } from '../shared/types';
import {
  EFFECTS_SFX_SAMPLE_RATE,
  scheduledSFXEvents,
  sfxSlotFileKey,
  soundPackKey,
  synthesizeBuiltinSFX
} from '../shared/effects-audio-synth';
import {
  activeOverlayPlacements,
  getOverlayEffectiveTrim,
  overlayLayoutRect
} from '../shared/effects-schedule';
import { renderEffectsOverlaySoftwareRGBA } from '../shared/effects-canvas';
import { StitchFilenameHelper } from '../shared/stitch-combiner';
import { pathBasename } from '../shared/theme';
import { computeFastHash, createTempWorkDir } from './disk-and-secrets';
import {
  getPreferredHardwareVideoArgs,
  inspectEffectOverlay,
  invalidateHardwareEncoderCache,
  registerActiveToolProcess,
  runFFmpeg,
  softwareVideoArgs
} from './media-engine';
import { getStorageRoot, resolveBinaryPath } from './paths';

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
// Built-in SFX Cache, Custom Asset Storage, Mixing & Smart Ducking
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

async function loadBaseAudioMixBuffer(params: {
  videoItem: EffectsVideoItem;
  originalVolume: number;
  totalFrames: number;
  duration: number;
  tempDir: string;
  signal?: AbortSignal;
}): Promise<Float32Array> {
  const mixBuffer = new Float32Array(params.totalFrames * 2);
  if (
    params.originalVolume <= 0.001 ||
    params.videoItem.audioTrack == null ||
    !fs.existsSync(params.videoItem.path)
  ) {
    return mixBuffer;
  }
  const origPCM = path.join(params.tempDir, 'orig.pcm');
  const mapArg = `0:a:${params.videoItem.audioTrack}`;
  try {
    await runFFmpeg(
      [
        '-y',
        '-i',
        params.videoItem.path,
        '-map',
        mapArg,
        '-t',
        Math.max(0.1, params.duration).toFixed(3),
        '-ac',
        '2',
        '-ar',
        String(EFFECTS_SFX_SAMPLE_RATE),
        '-f',
        's16le',
        origPCM
      ],
      { signal: params.signal }
    );
    if (fs.existsSync(origPCM)) {
      const raw = fs.readFileSync(origPCM);
      const sampleCount = Math.min(mixBuffer.length, Math.floor(raw.length / 2));
      const scale = params.originalVolume / 32768.0;
      for (let i = 0; i < sampleCount; i++) {
        mixBuffer[i] = raw.readInt16LE(i * 2) * scale;
      }
    }
  } catch (err) {
    if ((err as Error)?.name === 'AbortError' || params.signal?.aborted) throw err;
    // Silent fallback if base clip audio fails
  }
  return mixBuffer;
}

function applyDuckingToMixBuffer(
  mixBuffer: Float32Array,
  activeIntervals: Array<{ start: number; end: number }>,
  duckRatio: number,
  totalFrames: number
): void {
  if (activeIntervals.length === 0) return;
  const sr = EFFECTS_SFX_SAMPLE_RATE;
  const sorted = [...activeIntervals].sort((a, b) => a.start - b.start);
  const merged: Array<{ start: number; end: number }> = [];
  for (const item of sorted) {
    if (merged.length > 0 && item.start <= merged[merged.length - 1].end + 0.36) {
      merged[merged.length - 1].end = Math.max(merged[merged.length - 1].end, item.end);
    } else {
      merged.push({ ...item });
    }
  }

  for (const span of merged) {
    const attackStartFrame = Math.max(0, Math.round((span.start - 0.07) * sr));
    const attackEndFrame = Math.min(
      totalFrames,
      Math.max(attackStartFrame + 1, Math.round(span.start * sr))
    );
    const holdEndFrame = Math.min(
      totalFrames,
      Math.max(attackEndFrame, Math.round(span.end * sr))
    );
    const releaseEndFrame = Math.min(
      totalFrames,
      Math.max(holdEndFrame + 1, Math.round((span.end + 0.24) * sr))
    );

    const attackSpan = Math.max(1, attackEndFrame - attackStartFrame);
    for (let f = attackStartFrame; f < attackEndFrame; f++) {
      const p = (f - attackStartFrame) / attackSpan;
      const gain = 1.0 + (duckRatio - 1.0) * p;
      mixBuffer[f * 2] *= gain;
      mixBuffer[f * 2 + 1] *= gain;
    }
    for (let f = attackEndFrame; f < holdEndFrame; f++) {
      mixBuffer[f * 2] *= duckRatio;
      mixBuffer[f * 2 + 1] *= duckRatio;
    }
    const releaseSpan = Math.max(1, releaseEndFrame - holdEndFrame);
    for (let f = holdEndFrame; f < releaseEndFrame; f++) {
      const p = (f - holdEndFrame) / releaseSpan;
      const gain = duckRatio + (1.0 - duckRatio) * p;
      mixBuffer[f * 2] *= gain;
      mixBuffer[f * 2 + 1] *= gain;
    }
  }
}

function writeSoftLimitedWAV(
  mixBuffer: Float32Array,
  totalFrames: number,
  destinationWAV: string
): void {
  const sr = EFFECTS_SFX_SAMPLE_RATE;
  const channels = 2;
  const blockAlign = 4;
  const byteRate = sr * blockAlign;
  const dataSize = totalFrames * blockAlign;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);

  let off = 44;
  for (let f = 0; f < totalFrames; f++) {
    const l = Math.max(-1, Math.min(1, Math.tanh(mixBuffer[f * 2])));
    const r = Math.max(-1, Math.min(1, Math.tanh(mixBuffer[f * 2 + 1])));
    buf.writeInt16LE(Math.round(l * 32767), off);
    buf.writeInt16LE(Math.round(r * 32767), off + 2);
    off += 4;
  }
  const tmp = `${destinationWAV}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, destinationWAV);
  } catch (err) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

export async function renderMixedAudioWAV(params: {
  videoItem: EffectsVideoItem;
  config: EffectsTemplateConfig;
  events: EffectsEvent[];
  duration: number;
  destinationWAV: string;
  sfxCacheDir?: string;
  signal?: AbortSignal;
}): Promise<void> {
  const sr = EFFECTS_SFX_SAMPLE_RATE;
  const totalFrames = Math.max(1, Math.round(Math.max(0.1, params.duration) * sr));
  const tempDir = createTempWorkDir('dramacut-audiomix-');
  const sfxCacheDir = params.sfxCacheDir ?? getSFXCacheFolder();

  try {
    const originalVol = Math.max(0, Math.min(1.5, params.config.originalVolume));
    const mixBuffer = await loadBaseAudioMixBuffer({
      videoItem: params.videoItem,
      originalVolume: originalVol,
      totalFrames,
      duration: params.duration,
      tempDir,
      signal: params.signal
    });

    const sfxVol = Math.max(0, Math.min(1.5, params.config.sfxVolume));
    const scheduled = scheduledSFXEvents(params.events, params.config);

    if (sfxVol > 0.001 && scheduled.length > 0) {
      const decodedCache = new Map<string, Buffer>();
      const decodedEvents: Array<{ startFrame: number; pcm: Buffer }> = [];
      const activeIntervals: Array<{ start: number; end: number }> = [];

      for (let idx = 0; idx < scheduled.length; idx++) {
        if (params.signal?.aborted) throw new DOMException('已取消', 'AbortError');
        const entry = scheduled[idx];
        const startSec = Math.max(0, entry.startTime);
        if (startSec >= params.duration - 0.04) continue;
        const sfxPath = resolvedSFXPath(entry.slot, params.config, sfxCacheDir);
        let pcm = decodedCache.get(sfxPath);
        if (!pcm) {
          const sfxPCM = path.join(tempDir, `sfx_${idx}.pcm`);
          try {
            await runFFmpeg(
              [
                '-y',
                '-i',
                sfxPath,
                '-ac',
                '2',
                '-ar',
                String(sr),
                '-f',
                's16le',
                sfxPCM
              ],
              { signal: params.signal }
            );
            pcm = fs.existsSync(sfxPCM) ? fs.readFileSync(sfxPCM) : Buffer.alloc(0);
          } catch (err) {
            if ((err as Error)?.name === 'AbortError' || params.signal?.aborted) throw err;
            pcm = Buffer.alloc(0);
          }
          decodedCache.set(sfxPath, pcm);
        }
        const sampleCount = Math.floor(pcm.length / 2);
        if (sampleCount <= 0) continue;
        const startFrame = Math.round(startSec * sr);
        const sfxDur = sampleCount / 2 / sr;
        const endSec = Math.min(params.duration, startSec + sfxDur);
        decodedEvents.push({ startFrame, pcm });
        activeIntervals.push({ start: startSec, end: endSec });
      }

      if (params.config.smartDucking && originalVol > 0.001 && activeIntervals.length > 0) {
        const duckRatio = Math.max(0.25, Math.min(0.95, params.config.duckingFloorRatio));
        applyDuckingToMixBuffer(mixBuffer, activeIntervals, duckRatio, totalFrames);
      }

      const sfxScale = sfxVol / 32768.0;
      for (const item of decodedEvents) {
        const baseSampleIdx = item.startFrame * 2;
        const available = mixBuffer.length - baseSampleIdx;
        if (available <= 0) continue;
        const sampleCount = Math.floor(item.pcm.length / 2);
        const copyCount = Math.min(available, sampleCount);
        for (let i = 0; i < copyCount; i++) {
          mixBuffer[baseSampleIdx + i] += item.pcm.readInt16LE(i * 2) * sfxScale;
        }
      }
    }

    writeSoftLimitedWAV(mixBuffer, totalFrames, params.destinationWAV);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

export async function renderOverlayMixedAudioWAV(params: {
  videoItem: EffectsVideoItem;
  overlayItem: EffectsOverlayVideoItem | null | undefined;
  placements: Array<{ timelineStart: number; duration: number }>;
  settings: EffectsVideoOverlaySettings;
  duration: number;
  destinationWAV: string;
  signal?: AbortSignal;
}): Promise<void> {
  const sr = EFFECTS_SFX_SAMPLE_RATE;
  const totalFrames = Math.max(1, Math.round(Math.max(0.1, params.duration) * sr));
  const tempDir = createTempWorkDir('dramacut-ovmix-');

  try {
    const originalVol = Math.max(0, Math.min(1.5, params.settings.originalVolume));
    const mixBuffer = await loadBaseAudioMixBuffer({
      videoItem: params.videoItem,
      originalVolume: originalVol,
      totalFrames,
      duration: params.duration,
      tempDir,
      signal: params.signal
    });

    const overlayVol = Math.max(0, Math.min(1.5, params.settings.overlayVolume));
    const { overlayItem, placements, settings } = params;

    if (
      overlayItem &&
      placements.length > 0 &&
      !settings.muteOverlayAudio &&
      overlayVol > 0.001 &&
      overlayItem.audioTrack != null &&
      fs.existsSync(overlayItem.path)
    ) {
      const trim = getOverlayEffectiveTrim(overlayItem);
      const overlayPCM = path.join(tempDir, 'overlay.pcm');
      try {
        await runFFmpeg(
          [
            '-y',
            '-ss',
            trim.trimStart.toFixed(3),
            '-t',
            trim.effectiveDuration.toFixed(3),
            '-i',
            overlayItem.path,
            '-map',
            `0:a:${overlayItem.audioTrack}`,
            '-ac',
            '2',
            '-ar',
            String(sr),
            '-f',
            's16le',
            overlayPCM
          ],
          { signal: params.signal }
        );
      } catch (err) {
        if ((err as Error)?.name === 'AbortError' || params.signal?.aborted) throw err;
        // ignore missing/corrupt audio
      }

      const raw = fs.existsSync(overlayPCM) ? fs.readFileSync(overlayPCM) : Buffer.alloc(0);
      const overlaySampleCount = Math.floor(raw.length / 2);

      if (overlaySampleCount > 0) {
        if (settings.smartDucking && originalVol > 0.001) {
          const localSpans = await detectActiveSoundSpans(
            overlayItem.path,
            overlayItem.audioTrack,
            trim.trimStart,
            trim.effectiveDuration,
            params.signal
          );
          const activeIntervals: Array<{ start: number; end: number }> = [];
          for (const placement of placements) {
            for (const span of localSpans) {
              if (span.start < placement.duration) {
                const s = placement.timelineStart + span.start;
                const e = placement.timelineStart + Math.min(placement.duration, span.end);
                if (e > s + 0.02) activeIntervals.push({ start: s, end: e });
              }
            }
          }
          const duckRatio = Math.max(0.25, Math.min(0.95, settings.duckingFloorRatio));
          applyDuckingToMixBuffer(mixBuffer, activeIntervals, duckRatio, totalFrames);
        }

        const ovScale = overlayVol / 32768.0;
        for (const placement of placements) {
          const startFrame = Math.max(0, Math.round(placement.timelineStart * sr));
          const placementSamples = Math.max(0, Math.round(placement.duration * sr) * 2);
          const baseIdx = startFrame * 2;
          const available = mixBuffer.length - baseIdx;
          if (available <= 0) continue;
          const copyCount = Math.min(available, Math.min(overlaySampleCount, placementSamples));
          for (let i = 0; i < copyCount; i++) {
            mixBuffer[baseIdx + i] += raw.readInt16LE(i * 2) * ovScale;
          }
        }
      }
    }

    writeSoftLimitedWAV(mixBuffer, totalFrames, params.destinationWAV);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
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

// ============================================================================
// Mode 1: Video Overlay Offline FFmpeg Export
// ============================================================================

export async function exportVideoOverlay(params: {
  videoItem: EffectsVideoItem;
  overlayItem: EffectsOverlayVideoItem | null | undefined;
  overlaySettings: EffectsVideoOverlaySettings;
  config: EffectsTemplateConfig;
  destination: string;
  signal?: AbortSignal;
  onProgress?: (fraction: number, label: string) => void;
}): Promise<void> {
  const { videoItem, overlayItem, overlaySettings, config, destination, signal, onProgress } = params;
  if (!fs.existsSync(videoItem.path)) {
    throw new Error(`底层高光视频不存在：${pathBasename(videoItem.path)}`);
  }
  if (path.resolve(videoItem.path) === path.resolve(destination)) {
    throw new Error('不能覆盖原片文件。请更换导出位置。');
  }
  if (overlayItem && path.resolve(overlayItem.path) === path.resolve(destination)) {
    throw new Error('不能覆盖特效原片文件。请更换导出位置。');
  }

  const duration = Math.max(0.1, videoItem.duration);
  const { width, height } = resolveExportDimensions(
    config.resolution,
    videoItem.width,
    videoItem.height
  );

  const validOverlay =
    overlayItem && fs.existsSync(overlayItem.path) ? overlayItem : null;
  const trim = validOverlay ? getOverlayEffectiveTrim(validOverlay) : null;
  const placements =
    validOverlay && trim
      ? activeOverlayPlacements(overlaySettings, trim.effectiveDuration, duration)
      : [];

  const tempDir = createTempWorkDir('dramacut-ovexport-');
  try {
    const mixedWAV = path.join(tempDir, 'mixed_overlay.wav');
    onProgress?.(0.05, '正在混音与计算智能闪避…');
    await renderOverlayMixedAudioWAV({
      videoItem,
      overlayItem: validOverlay,
      placements,
      settings: overlaySettings,
      duration,
      destinationWAV: mixedWAV,
      signal
    });

    const overlayActive = validOverlay != null && trim != null && placements.length > 0;
    const baseTargetFmt =
      overlayActive && overlaySettings.blendMode === '黑底去黑（滤色）' ? 'gbrp' : 'rgba';

    const blurW = Math.max(64, Math.floor(width / 6 / 2) * 2);
    const blurH = Math.max(64, Math.floor(height / 6 / 2) * 2);
    const baseFilter =
      config.aspectFit === '居中黑边'
        ? `[0:V:0]scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=${baseTargetFmt}[base]`
        : `[0:V:0]split=2[bg][fg];[bg]scale=${blurW}:${blurH}:force_original_aspect_ratio=increase,crop=${blurW}:${blurH},gblur=sigma=10,scale=${width}:${height},setsar=1[bgb];[fg]scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1[fgs];[bgb][fgs]overlay=(W-w)/2:(H-h)/2,setsar=1,fps=30,format=${baseTargetFmt}[base]`;

    const inputArgs: string[] = ['-i', videoItem.path];
    let filterComplex = '';
    let audioInputIdx = 1;

    if (overlayActive && validOverlay && trim) {
      audioInputIdx = 2;
      if (overlaySettings.playbackMode === '单次播放（播完消失）') {
        inputArgs.push(
          '-ss',
          trim.trimStart.toFixed(3),
          '-t',
          trim.effectiveDuration.toFixed(3),
          '-i',
          validOverlay.path
        );
      } else {
        const untrimmed =
          trim.trimStart <= 0.02 && trim.trimEnd >= validOverlay.duration - 0.02;
        if (untrimmed) {
          inputArgs.push('-stream_loop', '-1', '-i', validOverlay.path);
        } else {
          const concatFile = path.join(tempDir, 'loop_overlay.txt');
          const escaped = validOverlay.path.replace(/'/g, `'\\''`);
          const lines: string[] = ['ffconcat version 1.0'];
          for (let i = 0; i < placements.length; i++) {
            lines.push(`file '${escaped}'`);
            lines.push(`inpoint ${trim.trimStart.toFixed(3)}`);
            lines.push(`outpoint ${trim.trimEnd.toFixed(3)}`);
          }
          fs.writeFileSync(concatFile, lines.join('\n'), 'utf8');
          inputArgs.push('-f', 'concat', '-safe', '0', '-i', concatFile);
        }
      }

      const drawRect = overlayLayoutRect(
        overlaySettings,
        validOverlay.width,
        validOverlay.height,
        width,
        height
      );
      const drawW = Math.max(2, Math.floor(drawRect.width / 2) * 2);
      const drawH = Math.max(2, Math.floor(drawRect.height / 2) * 2);
      const posX = Math.round(drawRect.x);
      const posY = Math.round(drawRect.y);
      const opacity = Math.max(0.1, Math.min(1.0, overlaySettings.opacity));
      const t0 = placements[0].timelineStart;
      const lastP = placements[placements.length - 1];
      const tEnd = lastP.timelineStart + lastP.duration;
      const shiftExpr =
        t0 > 0.001
          ? `setpts=PTS-STARTPTS+${t0.toFixed(3)}/TB,`
          : 'setpts=PTS-STARTPTS,';
      const enableExpr =
        overlaySettings.playbackMode === '单次播放（播完消失）'
          ? `:enable='between(t,${t0.toFixed(3)},${tEnd.toFixed(3)})'`
          : t0 > 0.001
            ? `:enable='gte(t,${t0.toFixed(3)})'`
            : '';

      let overlayFilter = '';
      if (overlaySettings.blendMode === '透明通道直叠') {
        overlayFilter = `[1:V:0]fps=30,scale=${drawW}:${drawH}:flags=lanczos,format=rgba,colorchannelmixer=aa=${opacity.toFixed(3)},${shiftExpr}setsar=1[ov];[base][ov]overlay=x=${posX}:y=${posY}:eof_action=pass:shortest=0${enableExpr},format=yuv420p[vout]`;
      } else if (overlaySettings.blendMode === '绿幕抠像') {
        const sim = Math.max(0.08, Math.min(0.65, overlaySettings.chromaSimilarity)).toFixed(3);
        const blend = Math.max(0.02, Math.min(0.35, overlaySettings.chromaBlend)).toFixed(3);
        overlayFilter = `[1:V:0]fps=30,scale=${drawW}:${drawH}:flags=lanczos,format=rgba,chromakey=color=0x00FF00:similarity=${sim}:blend=${blend},despill=type=green:mix=0.45,colorchannelmixer=aa=${opacity.toFixed(3)},${shiftExpr}setsar=1[ov];[base][ov]overlay=x=${posX}:y=${posY}:eof_action=pass:shortest=0${enableExpr},format=yuv420p[vout]`;
      } else {
        const t255 = Math.round(
          Math.max(0, Math.min(0.35, overlaySettings.lumaThreshold)) * 255
        );
        const denom255 = Math.max(1, 255 - t255);
        const lutExpr = `clip((val-${t255})*255/${denom255}*${opacity.toFixed(3)},0,255)`;
        overlayFilter = `color=c=black:s=${width}x${height}:r=30:d=${duration.toFixed(3)},format=gbrp[blk];[1:V:0]fps=30,scale=${drawW}:${drawH}:flags=lanczos,format=rgb24,lutrgb=r='${lutExpr}':g='${lutExpr}':b='${lutExpr}',format=gbrp,${shiftExpr}setsar=1[ov];[blk][ov]overlay=x=${posX}:y=${posY}:format=gbrp:eof_action=pass:shortest=0,format=gbrp[ovcanvas];[base][ovcanvas]blend=all_mode=screen:shortest=1${enableExpr},format=yuv420p[vout]`;
      }

      filterComplex = `${baseFilter};${overlayFilter}`;
    } else {
      filterComplex = `${baseFilter};[base]format=yuv420p[vout]`;
    }

    inputArgs.push('-i', mixedWAV);

    fs.mkdirSync(path.dirname(destination), { recursive: true });
    const staging = path.join(path.dirname(destination), `.${crypto.randomUUID()}.mp4`);
    const hwArgs = await getPreferredHardwareVideoArgs();

    const encodeWith = async (useHardware: boolean) => {
      const videoArgs = useHardware && hwArgs ? hwArgs : softwareVideoArgs(true);
      await runFFmpeg(
        [
          '-y',
          ...inputArgs,
          '-filter_complex',
          filterComplex,
          '-map',
          '[vout]',
          '-map',
          `${audioInputIdx}:a:0`,
          '-t',
          duration.toFixed(3),
          '-map_metadata',
          '-1',
          ...videoArgs,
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
        {
          signal,
          onProgressSeconds: (sec) => {
            onProgress?.(Math.min(0.99, sec / duration), '正在渲染叠加特效成片…');
          }
        }
      );
    };

    let moved = false;
    try {
      try {
        await encodeWith(Boolean(hwArgs));
      } catch (err) {
        if ((err as Error)?.name === 'AbortError' || signal?.aborted) {
          throw err;
        }
        fs.rmSync(staging, { force: true });
        if (hwArgs) {
          await encodeWith(false);
          invalidateHardwareEncoderCache();
        } else {
          throw err;
        }
      }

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
// Mode 2: Built-in Generated Template Offline FFmpeg Export
// ============================================================================

export type EffectsFrameStreamProvider = (params: {
  width: number;
  height: number;
  fps: number;
  totalFrames: number;
  config: EffectsTemplateConfig;
  events: EffectsEvent[];
  onChunk: (rgbaChunk: Uint8Array) => Promise<void>;
  signal?: AbortSignal;
}) => Promise<boolean>;

export async function exportBuiltinTemplate(params: {
  videoItem: EffectsVideoItem;
  config: EffectsTemplateConfig;
  events: EffectsEvent[];
  destination: string;
  frameStreamProvider?: EffectsFrameStreamProvider | null;
  signal?: AbortSignal;
  onProgress?: (fraction: number, label: string) => void;
}): Promise<void> {
  const {
    videoItem,
    config,
    events,
    destination,
    frameStreamProvider,
    signal,
    onProgress
  } = params;

  if (!fs.existsSync(videoItem.path)) {
    throw new Error(`原片不存在：${pathBasename(videoItem.path)}`);
  }
  if (path.resolve(videoItem.path) === path.resolve(destination)) {
    throw new Error('不能覆盖原片文件。请更换导出位置。');
  }

  const duration = Math.max(0.1, videoItem.duration);
  const { width, height } = resolveExportDimensions(
    config.resolution,
    videoItem.width,
    videoItem.height
  );
  const fps = 30;
  const totalFrames = Math.max(1, Math.round(duration * fps));
  const tempDir = createTempWorkDir('dramacut-builtin-');

  try {
    const mixedWAV = path.join(tempDir, 'mixed.wav');
    onProgress?.(0.05, '正在合成音效与智能闪避音轨…');
    await renderMixedAudioWAV({
      videoItem,
      config,
      events,
      duration,
      destinationWAV: mixedWAV,
      signal
    });

    const blurW = Math.max(64, Math.floor(width / 6 / 2) * 2);
    const blurH = Math.max(64, Math.floor(height / 6 / 2) * 2);
    const filterComplex =
      config.aspectFit === '居中黑边'
        ? `[0:V:0]scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps},format=rgba[base];[1:v]format=rgba[ov];[base][ov]overlay=0:0:shortest=1,format=yuv420p[vout]`
        : `[0:V:0]split=2[bg][fg];[bg]scale=${blurW}:${blurH}:force_original_aspect_ratio=increase,crop=${blurW}:${blurH},gblur=sigma=10,scale=${width}:${height},setsar=1[bgb];[fg]scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1[fgs];[bgb][fgs]overlay=(W-w)/2:(H-h)/2,setsar=1,fps=${fps},format=rgba[base];[1:v]format=rgba[ov];[base][ov]overlay=0:0:shortest=1,format=yuv420p[vout]`;

    fs.mkdirSync(path.dirname(destination), { recursive: true });
    const staging = path.join(path.dirname(destination), `.${crypto.randomUUID()}.mp4`);
    const hwArgs = await getPreferredHardwareVideoArgs();
    const ffmpegBin = resolveBinaryPath('ffmpeg');

    class PartialStreamError extends Error {
      constructor(message: string) {
        super(message);
        this.name = 'PartialStreamError';
      }
    }

    const runPipedEncode = async (useHardware: boolean, allowExternal: boolean) => {
      const videoArgs = useHardware && hwArgs ? hwArgs : softwareVideoArgs(true);
      const args = [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-i',
        videoItem.path,
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgba',
        '-s',
        `${width}x${height}`,
        '-r',
        String(fps),
        '-i',
        'pipe:0',
        '-i',
        mixedWAV,
        '-filter_complex',
        filterComplex,
        '-map',
        '[vout]',
        '-map',
        '2:a:0',
        '-t',
        duration.toFixed(3),
        '-map_metadata',
        '-1',
        ...videoArgs,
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
      ];

      await new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
          reject(new DOMException('已取消', 'AbortError'));
          return;
        }
        const child = spawn(ffmpegBin, args, {
          stdio: ['pipe', 'ignore', 'pipe'],
          windowsHide: true
        });
        const unregister = registerActiveToolProcess(child);
        let stderrTail = '';
        child.stderr?.on('data', (d: Buffer) => {
          stderrTail += d.toString('utf8');
          if (stderrTail.length > 64 * 1024) {
            stderrTail = stderrTail.slice(-64 * 1024);
          }
        });
        let stdinClosed = false;
        child.stdin?.on('error', () => {
          stdinClosed = true;
        });
        child.stdin?.on('close', () => {
          stdinClosed = true;
        });

        let sigkillTimer: NodeJS.Timeout | null = null;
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

        const cleanupChild = () => {
          unregister();
          signal?.removeEventListener('abort', terminateChild);
          if (sigkillTimer) {
            clearTimeout(sigkillTimer);
            sigkillTimer = null;
          }
        };

        signal?.addEventListener('abort', terminateChild, { once: true });

        const closePromise = new Promise<number>((resClose) => {
          child.on('close', (code) => {
            stdinClosed = true;
            resClose(code ?? 1);
          });
          child.on('error', () => {
            stdinClosed = true;
            resClose(1);
          });
        });

        const writeChunkWithBackpressure = async (chunk: Uint8Array) => {
          if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
          const stdin = child.stdin;
          if (!stdin || stdin.destroyed || stdinClosed || !stdin.writable) {
            throw new Error('FFmpeg 帧输入管道已提前关闭');
          }
          const ok = stdin.write(chunk);
          if (!ok && !stdinClosed && !stdin.destroyed) {
            await new Promise<void>((resDrain, rejDrain) => {
              const finish = () => {
                stdin.removeListener('drain', finish);
                stdin.removeListener('error', onClosed);
                stdin.removeListener('close', onClosed);
                child.removeListener('close', onClosed);
                signal?.removeEventListener('abort', onSignalAbort);
                resDrain();
              };
              const onClosed = () => {
                stdin.removeListener('drain', finish);
                stdin.removeListener('error', onClosed);
                stdin.removeListener('close', onClosed);
                child.removeListener('close', onClosed);
                signal?.removeEventListener('abort', onSignalAbort);
                rejDrain(new Error('FFmpeg 帧输入管道已关闭'));
              };
              const onSignalAbort = () => {
                stdin.removeListener('drain', finish);
                stdin.removeListener('error', onClosed);
                stdin.removeListener('close', onClosed);
                child.removeListener('close', onClosed);
                signal?.removeEventListener('abort', onSignalAbort);
                rejDrain(new DOMException('已取消', 'AbortError'));
              };
              stdin.once('drain', finish);
              stdin.once('error', onClosed);
              stdin.once('close', onClosed);
              child.once('close', onClosed);
              signal?.addEventListener('abort', onSignalAbort, { once: true });
            });
          }
        };

        (async () => {
          let streamedFrames = 0;
          let usedExternal = false;
          if (allowExternal && frameStreamProvider) {
            try {
              usedExternal = await frameStreamProvider({
                width,
                height,
                fps,
                totalFrames,
                config,
                events,
                signal,
                onChunk: async (chunk) => {
                  const frameBytes = width * height * 4;
                  streamedFrames += Math.floor(chunk.length / frameBytes);
                  onProgress?.(
                    0.1 + 0.85 * Math.min(1, streamedFrames / totalFrames),
                    `正在合成特效帧 (${Math.min(streamedFrames, totalFrames)}/${totalFrames})`
                  );
                  await writeChunkWithBackpressure(chunk);
                }
              });
            } catch (err) {
              if ((err as Error)?.name === 'AbortError' || signal?.aborted) throw err;
              usedExternal = false;
            }
          }

          if (!usedExternal && streamedFrames > 0) {
            // Never mix frame 0 of software renderer onto an already-started FFmpeg rawvideo pipe
            throw new PartialStreamError('渲染器帧流中断，正在改用纯软件渲染重试');
          }

          if (!usedExternal) {
            const frameBuf = new Uint8Array(width * height * 4);
            for (let f = 0; f < totalFrames; f++) {
              if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
              renderEffectsOverlaySoftwareRGBA(width, height, f / fps, config, events, frameBuf);
              await writeChunkWithBackpressure(frameBuf);
              if (f % 15 === 0 || f === totalFrames - 1) {
                onProgress?.(
                  0.1 + 0.85 * ((f + 1) / totalFrames),
                  `正在合成特效帧 (${f + 1}/${totalFrames})`
                );
              }
            }
          }

          if (child.stdin && !child.stdin.destroyed) {
            child.stdin.end();
          }
          const code = await closePromise;
          cleanupChild();
          if (signal?.aborted) {
            reject(new DOMException('已取消', 'AbortError'));
            return;
          }
          if (code !== 0) {
            reject(new Error(`特效视频渲染失败。\n${stderrTail.slice(-500)}`));
            return;
          }
          resolve();
        })().catch(async (err) => {
          terminateChild();
          await closePromise.catch(() => undefined);
          cleanupChild();
          reject(err);
        });
      });
    };

    const runWithExternalOrFallback = async (useHardware: boolean) => {
      try {
        await runPipedEncode(useHardware, true);
      } catch (err) {
        if ((err as Error)?.name === 'AbortError' || signal?.aborted) throw err;
        if (err instanceof PartialStreamError) {
          fs.rmSync(staging, { force: true });
          await runPipedEncode(useHardware, false);
          return;
        }
        throw err;
      }
    };

    let moved = false;
    try {
      try {
        await runWithExternalOrFallback(Boolean(hwArgs));
      } catch (err) {
        fs.rmSync(staging, { force: true });
        if ((err as Error)?.name === 'AbortError' || signal?.aborted) throw err;
        if (hwArgs) {
          await runWithExternalOrFallback(false);
          invalidateHardwareEncoderCache();
        } else {
          throw err;
        }
      }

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
