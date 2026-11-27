import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type {
  DedupProfile,
  EffectsLayer,
  EffectsSubtitleConfig,
  EffectsVideoItem,
  ExportResolution,
  StitchAspectFitMode,
  SubtitleCue
} from '../shared/types';
import { resolveExportDimensions } from '../shared/types';
import { EFFECTS_SFX_SAMPLE_RATE } from '../shared/effects-audio-synth';
import {
  applyDedupQualityJitter,
  applyDedupToStereoPCM,
  buildDedupAudioFilter,
  buildDedupBaseVideoFilter,
  generateDedupRecipe
} from '../shared/dedup-engine';
import {
  buildExactFFmpegAtempoFilter,
  buildLayerFFmpegMotionSpec,
  buildSubtitleConcatTimeline,
  clampLayerFadeDurations,
  getEffectiveLayerForVideo,
  getEffectiveVideoSegments,
  isLayerVisibleOnVideo,
  normalizeEffectsSubtitleConfig,
  normalizePlaybackRate,
  resolveLayerPixelRect,
  resolveLayerTimeRange,
  resolveSubtitleCoverBox,
  resolveSubtitleCoverPixelRect
} from '../shared/effects-v2';
import { pathBasename } from '../shared/theme';
import { createTempWorkDir } from './disk-and-secrets';
import { detectActiveSoundSpans, ensureBuiltinSFXFile } from './effects-export';
import {
  getPreferredHardwareVideoArgs,
  invalidateHardwareEncoderCache,
  runFFmpeg,
  softwareVideoArgs
} from './media-engine';
import { isNVENCConcurrencyError } from './render-pool';

export type EffectsLayerPNGRenderer = (params: {
  width: number;
  height: number;
  layer: EffectsLayer;
  signal?: AbortSignal;
}) => Promise<Uint8Array | null>;

export type EffectsSubtitlePNGRenderer = (params: {
  width: number;
  height: number;
  cue: SubtitleCue;
  config: EffectsSubtitleConfig;
  signal?: AbortSignal;
}) => Promise<Uint8Array | null>;

// ============================================================================
// Pure-Node Fallback RGBA -> PNG Encoder (used in headless tests if no Chromium)
// ============================================================================

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodeRGBAToPNG(width: number, height: number, rgba: Uint8Array): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * (stride + 1);
    raw[rowOff] = 0; // filter None
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), rowOff + 1);
  }
  const compressed = zlib.deflateSync(raw, { level: 3 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

function normalizeFFmpegHexColor(raw: string | undefined, fallback: string): string {
  const cleaned = (raw ?? '').trim().replace(/^#|^0x/i, '');
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return `0x${cleaned.toUpperCase()}`;
  }
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    const exp = cleaned
      .split('')
      .map((c) => c + c)
      .join('');
    return `0x${exp.toUpperCase()}`;
  }
  return fallback;
}

function parseHexRGB(hex: string | undefined, fallback: [number, number, number]): [number, number, number] {
  const clean = (hex || '').trim().replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  if (full.length === 6) {
    const r = parseInt(full.slice(0, 2), 16);
    const g = parseInt(full.slice(2, 4), 16);
    const b = parseInt(full.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return [r, g, b];
  }
  return fallback;
}

function renderSoftwareFallbackLayerPNG(width: number, height: number, layer: EffectsLayer): Buffer {
  const rgba = new Uint8Array(width * height * 4);
  const rect = resolveLayerPixelRect(layer, width, height);
  const x0 = Math.max(0, rect.x);
  const y0 = Math.max(0, rect.y);
  const x1 = Math.min(width, rect.x + rect.width);
  const y1 = Math.min(height, rect.y + rect.height);
  const opacity = Math.max(0.05, Math.min(1, layer.opacity ?? 1));

  if (layer.kind === 'dynamicBanner') {
    const [ar, ag, ab] = parseHexRGB(layer.bannerAccentColor, [34, 197, 94]);
    const bgA = Math.round(230 * opacity);
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const idx = (y * width + x) * 4;
        rgba[idx] = 18;
        rgba[idx + 1] = 24;
        rgba[idx + 2] = 38;
        rgba[idx + 3] = bgA;
      }
    }
    // Draw accent badge on left
    const badgeSize = Math.max(8, Math.round((y1 - y0) * 0.6));
    const bx0 = x0 + Math.round((y1 - y0) * 0.16);
    const by0 = y0 + Math.round(((y1 - y0) - badgeSize) / 2);
    for (let y = by0; y < Math.min(y1, by0 + badgeSize); y++) {
      for (let x = bx0; x < Math.min(x1, bx0 + badgeSize); x++) {
        const idx = (y * width + x) * 4;
        rgba[idx] = ar;
        rgba[idx + 1] = ag;
        rgba[idx + 2] = ab;
        rgba[idx + 3] = Math.round(255 * opacity);
      }
    }
  } else {
    const [br, bg, bb] = parseHexRGB(layer.bgColor, [0, 0, 0]);
    const bgA = Math.round(255 * Math.max(0.25, layer.bgAlpha ?? 0.55) * opacity);
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const idx = (y * width + x) * 4;
        rgba[idx] = br;
        rgba[idx + 1] = bg;
        rgba[idx + 2] = bb;
        rgba[idx + 3] = bgA;
      }
    }
  }
  return encodeRGBAToPNG(width, height, rgba);
}

function renderSoftwareFallbackSubtitlePNG(
  width: number,
  height: number,
  cue: SubtitleCue,
  config: EffectsSubtitleConfig
): Buffer {
  const rgba = new Uint8Array(width * height * 4);
  const yPct = cue.yOverride != null ? Math.max(5, Math.min(96, cue.yOverride)) : config.y;
  const cx = (Math.max(5, Math.min(95, config.x)) / 100) * width;
  const cy = (yPct / 100) * height;
  const boxW = Math.max(32, Math.round((Math.max(24, Math.min(96, config.width)) / 100) * width * 0.7));
  const boxH = Math.max(18, Math.round((config.fontSize / 1080) * width * 1.5));
  const x0 = Math.max(0, Math.round(cx - boxW / 2));
  const y0 = Math.max(0, Math.round(cy - boxH / 2));
  const x1 = Math.min(width, x0 + boxW);
  const y1 = Math.min(height, y0 + boxH);
  const [tr, tg, tb] = parseHexRGB(config.textColor, [255, 255, 255]);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (y * width + x) * 4;
      rgba[idx] = tr;
      rgba[idx + 1] = tg;
      rgba[idx + 2] = tb;
      rgba[idx + 3] = 210;
    }
  }
  return encodeRGBAToPNG(width, height, rgba);
}

// ============================================================================
// Multi-Track 48kHz Audio Mixing + Smart Ducking (respecting main cuts)
// ============================================================================

async function decodePCM48kStereo(params: {
  filePath: string;
  audioMap?: string;
  start?: number;
  sourceDuration?: number;
  duration?: number;
  playbackRate?: number;
  tempFile: string;
  signal?: AbortSignal;
}): Promise<Int16Array | null> {
  if (!fs.existsSync(params.filePath)) return null;
  const args: string[] = ['-y'];
  if (params.start != null && params.start > 0.001) {
    args.push('-ss', params.start.toFixed(3));
  }
  args.push('-i', params.filePath);
  if (params.audioMap) {
    args.push('-map', params.audioMap);
  }
  const afParts: string[] = [];
  if (params.sourceDuration != null && params.sourceDuration > 0.02) {
    afParts.push(`atrim=duration=${params.sourceDuration.toFixed(3)}`, 'asetpts=PTS-STARTPTS');
  }
  const atempo = params.playbackRate != null ? buildExactFFmpegAtempoFilter(params.playbackRate) : null;
  if (atempo) {
    afParts.push(atempo);
  }
  if (afParts.length > 0) {
    args.push('-af', afParts.join(','));
  }
  if (params.duration != null && params.duration > 0.02) {
    args.push('-t', params.duration.toFixed(3));
  }
  args.push(
    '-ac',
    '2',
    '-ar',
    String(EFFECTS_SFX_SAMPLE_RATE),
    '-f',
    's16le',
    params.tempFile
  );
  try {
    await runFFmpeg(args, { signal: params.signal });
    if (!fs.existsSync(params.tempFile)) return null;
    const raw = fs.readFileSync(params.tempFile);
    const aligned = raw.byteOffset % 2 === 0 ? raw : Buffer.from(raw);
    return new Int16Array(aligned.buffer, aligned.byteOffset, Math.floor(aligned.byteLength / 2));
  } catch (err) {
    if ((err as Error)?.name === 'AbortError' || params.signal?.aborted) throw err;
    return null;
  }
}

function applyDucking(
  baseBuf: Float32Array,
  activeIntervals: Array<{ start: number; end: number }>,
  duckRatio: number,
  totalFrames: number
): void {
  if (activeIntervals.length === 0) return;
  const sr = EFFECTS_SFX_SAMPLE_RATE;
  const sorted = [...activeIntervals].sort((a, b) => a.start - b.start);
  const merged: Array<{ start: number; end: number }> = [];
  for (const sp of sorted) {
    if (merged.length > 0 && sp.start <= merged[merged.length - 1].end + 0.34) {
      merged[merged.length - 1].end = Math.max(merged[merged.length - 1].end, sp.end);
    } else {
      merged.push({ ...sp });
    }
  }
  for (const span of merged) {
    const a0 = Math.max(0, Math.round((span.start - 0.07) * sr));
    const a1 = Math.min(totalFrames, Math.max(a0 + 1, Math.round(span.start * sr)));
    const h1 = Math.min(totalFrames, Math.max(a1, Math.round(span.end * sr)));
    const r1 = Math.min(totalFrames, Math.max(h1 + 1, Math.round((span.end + 0.24) * sr)));
    const aSpan = Math.max(1, a1 - a0);
    for (let f = a0; f < a1; f++) {
      const g = 1.0 + (duckRatio - 1.0) * ((f - a0) / aSpan);
      baseBuf[f * 2] *= g;
      baseBuf[f * 2 + 1] *= g;
    }
    for (let f = a1; f < h1; f++) {
      baseBuf[f * 2] *= duckRatio;
      baseBuf[f * 2 + 1] *= duckRatio;
    }
    const rSpan = Math.max(1, r1 - h1);
    for (let f = h1; f < r1; f++) {
      const g = duckRatio + (1.0 - duckRatio) * ((f - h1) / rSpan);
      baseBuf[f * 2] *= g;
      baseBuf[f * 2 + 1] *= g;
    }
  }
}

function writeSoftLimitedWAV(mixBuf: Float32Array, totalFrames: number, destWAV: string): void {
  const sr = EFFECTS_SFX_SAMPLE_RATE;
  const dataSize = totalFrames * 4;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < mixBuf.length; i++) {
    let sample = mixBuf[i];
    if (Math.abs(sample) > 0.92) {
      sample = Math.sign(sample) * (0.92 + 0.08 * Math.tanh((Math.abs(sample) - 0.92) * 4));
    }
    const clamped = Math.max(-1, Math.min(1, sample));
    buf.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2);
  }
  fs.writeFileSync(destWAV, buf);
}

// ============================================================================
// Multi-Layer + Cut-Segment Offline FFmpeg Export
// ============================================================================

export async function exportEffectsV2MultiLayer(params: {
  videoItem: EffectsVideoItem;
  layers: EffectsLayer[];
  subtitleConfig?: EffectsSubtitleConfig | null;
  originalVolume: number;
  smartDucking: boolean;
  duckingFloorRatio: number;
  aspectFit: StitchAspectFitMode;
  resolution: ExportResolution;
  destination: string;
  layerPNGRenderer?: EffectsLayerPNGRenderer | null;
  subtitlePNGRenderer?: EffectsSubtitlePNGRenderer | null;
  dedupProfile?: DedupProfile;
  dedupSeed?: string;
  softwareThreadLimit?: number;
  onConcurrencyThrottle?: () => void;
  signal?: AbortSignal;
  onProgress?: (fraction: number, label: string) => void;
}): Promise<void> {
  const {
    videoItem,
    layers,
    subtitleConfig: rawSubtitleConfig,
    originalVolume,
    smartDucking,
    duckingFloorRatio,
    aspectFit,
    resolution,
    destination,
    layerPNGRenderer,
    subtitlePNGRenderer,
    dedupProfile = 'off',
    dedupSeed,
    softwareThreadLimit,
    onConcurrencyThrottle,
    signal,
    onProgress
  } = params;

  if (!fs.existsSync(videoItem.path)) {
    throw new Error(`底层视频不存在：${pathBasename(videoItem.path)}`);
  }
  const destResolved = path.resolve(destination);
  if (path.resolve(videoItem.path) === destResolved) {
    throw new Error('不能覆盖原片文件。请更换导出位置。');
  }

  const dedupRecipe = generateDedupRecipe(dedupProfile, dedupSeed || destination);
  const dedupSpeed = dedupRecipe.enabled ? dedupRecipe.speedFactor : 1;
  const hasDedupSpeed = Math.abs(dedupSpeed - 1) >= 0.0005;
  const rawSegments = getEffectiveVideoSegments(videoItem);
  // Preserve exact 4-decimal multiplied playback rate (do NOT round via normalizePlaybackRate's toFixed(2))
  // so video setpts, audio atempo, totalDuration, overlays, and subtitles stay frame-accurate with zero drift!
  const segments = rawSegments.map((s) => {
    const exactRate = Math.max(
      0.2,
      Math.min(4.5, Number((normalizePlaybackRate(s.playbackRate) * dedupSpeed).toFixed(5)))
    );
    const rawLen = Math.max(0.05, s.end - s.start);
    const exactEffLen = Math.max(0.05, rawLen / exactRate);
    return {
      ...s,
      playbackRate: exactRate,
      exactRate,
      exactEffLen
    };
  });
  const totalDuration = Math.max(
    0.1,
    Number(segments.reduce((sum, s) => sum + s.exactEffLen, 0).toFixed(3))
  );
  const { width, height } = resolveExportDimensions(
    resolution,
    videoItem.width,
    videoItem.height
  );

  // Resolve effective layers for this video, sorted ascending by zIndex
  const activeVisualLayers: Array<{ layer: EffectsLayer; start: number; end: number; duration: number }> = [];
  const activeAudioLayers: Array<{ layer: EffectsLayer; start: number; end: number; duration: number }> = [];

  const sortedAll = [...layers]
    .filter((l) => isLayerVisibleOnVideo(l, videoItem))
    .map((l) => getEffectiveLayerForVideo(l, videoItem))
    .filter((l) => l.visible)
    .sort((a, b) => a.zIndex - b.zIndex);

  for (const rawLayer of sortedAll) {
    if (rawLayer.mediaPath && path.resolve(rawLayer.mediaPath) === destResolved) {
      throw new Error('不能覆盖特效图层源素材文件。请更换导出位置。');
    }
    if (rawLayer.audioPath && path.resolve(rawLayer.audioPath) === destResolved) {
      throw new Error('不能覆盖音效源素材文件。请更换导出位置。');
    }
    const rng = resolveLayerTimeRange(rawLayer, videoItem);
    if (rng.outOfBounds || rng.duration < 0.05) continue;
    const scaledStart = Number((rng.start / dedupSpeed).toFixed(3));
    const scaledEnd = Number(Math.min(totalDuration, rng.end / dedupSpeed).toFixed(3));
    const scaledDur = Math.max(0.05, scaledEnd - scaledStart);
    // Scale layer keyframes, fadeIn/Out, and entry/exit animDuration consistently with dedupSpeed
    const layer: EffectsLayer = hasDedupSpeed
      ? {
          ...rawLayer,
          ...(rawLayer.keyframes && rawLayer.keyframes.length > 0
            ? {
                keyframes: rawLayer.keyframes.map((kf) => ({
                  ...kf,
                  time: Math.max(0, Number((kf.time / dedupSpeed).toFixed(3)))
                }))
              }
            : {}),
          ...(rawLayer.fadeInDuration
            ? { fadeInDuration: Number((rawLayer.fadeInDuration / dedupSpeed).toFixed(3)) }
            : {}),
          ...(rawLayer.fadeOutDuration
            ? { fadeOutDuration: Number((rawLayer.fadeOutDuration / dedupSpeed).toFixed(3)) }
            : {}),
          ...(rawLayer.animDuration
            ? { animDuration: Number((rawLayer.animDuration / dedupSpeed).toFixed(3)) }
            : {})
        }
      : rawLayer;
    if (layer.kind === 'audio') {
      activeAudioLayers.push({ layer, start: scaledStart, end: scaledEnd, duration: scaledDur });
    } else {
      activeVisualLayers.push({ layer, start: scaledStart, end: scaledEnd, duration: scaledDur });
    }
  }

  const tempDir = createTempWorkDir('dramacut-fxv2-');
  try {
    // 1. Mix 48kHz stereo audio (base track along segments + media audio + SFX audio + smart ducking)
    onProgress?.(0.06, '正在混音与计算智能人声闪避…');
    const sr = EFFECTS_SFX_SAMPLE_RATE;
    const totalFrames = Math.max(1, Math.ceil(totalDuration * sr));
    const baseMix = new Float32Array(totalFrames * 2);
    const fxMix = new Float32Array(totalFrames * 2);
    const duckSpans: Array<{ start: number; end: number }> = [];

    if (originalVolume > 0.001 && videoItem.audioTrack != null) {
      let frameCursor = 0;
      for (let i = 0; i < segments.length; i++) {
        if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
        const seg = segments[i];
        const rawSegLen = Math.max(0.05, seg.end - seg.start);
        const segRate = seg.exactRate;
        const effSegLen = seg.exactEffLen;
        const segFrames = Math.round(effSegLen * sr);
        if (!seg.muted) {
          const pcm = await decodePCM48kStereo({
            filePath: videoItem.path,
            audioMap: `0:a:${videoItem.audioTrack}`,
            start: seg.start,
            sourceDuration: rawSegLen,
            duration: effSegLen,
            playbackRate: segRate,
            tempFile: path.join(tempDir, `base_seg_${i}.pcm`),
            signal
          });
          if (pcm) {
            const count = Math.min(pcm.length, (totalFrames - frameCursor) * 2);
            const scale = originalVolume / 32768.0;
            for (let k = 0; k < count; k++) {
              baseMix[frameCursor * 2 + k] = pcm[k] * scale;
            }
          }
        }
        frameCursor += segFrames;
        if (frameCursor >= totalFrames) break;
      }
    }

    // Mix unmuted media video layer audio
    let audioFileIdx = 0;
    for (const entry of activeVisualLayers) {
      if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
      const l = entry.layer;
      if (
        l.kind === 'media' &&
        l.mediaKind === 'video' &&
        l.mediaPath &&
        fs.existsSync(l.mediaPath) &&
        !l.muteMediaAudio &&
        (l.mediaVolume ?? 1) > 0.001 &&
        l.mediaAudioTrack != null
      ) {
        const rawDur = Number.isFinite(l.mediaDuration)
          ? Math.max(0.1, l.mediaDuration!)
          : Math.max(0.1, entry.duration);
        const rawTrimStart = Number.isFinite(l.mediaTrimStart) ? l.mediaTrimStart! : 0;
        const trimStart = Math.max(0, Math.min(Math.max(0, rawDur - 0.1), rawTrimStart));
        const rawTrimEnd =
          l.mediaTrimEnd != null && Number.isFinite(l.mediaTrimEnd) ? l.mediaTrimEnd : rawDur;
        const trimEnd = Math.max(Math.min(rawDur, trimStart + 0.1), Math.min(rawDur, rawTrimEnd));
        const clipLen = Math.max(0.1, trimEnd - trimStart);
        const rate = normalizePlaybackRate(l.playbackRate);
        const isLoop = l.playbackMode === '循环铺满（跟随高光）';
        const sourceDur = isLoop ? clipLen : Math.min(clipLen, entry.duration * rate);
        const outDur = Math.min(clipLen / rate, entry.duration);
        const pcm = await decodePCM48kStereo({
          filePath: l.mediaPath,
          audioMap: `0:a:${l.mediaAudioTrack}`,
          start: trimStart,
          sourceDuration: sourceDur,
          duration: outDur,
          playbackRate: rate,
          tempFile: path.join(tempDir, `ov_audio_${audioFileIdx++}.pcm`),
          signal
        });
        if (pcm) {
          const gain = (l.mediaVolume ?? 1) / 32768.0;
          const loopStep = Math.max(0.05, clipLen / rate);
          let curT = entry.start;
          while (curT < entry.end - 0.02) {
            const startFrame = Math.max(0, Math.round(curT * sr));
            const maxEndFrame = Math.min(totalFrames, Math.round(entry.end * sr));
            const writeSamples = Math.min(pcm.length, Math.max(0, (maxEndFrame - startFrame) * 2));
            for (let k = 0; k < writeSamples; k++) {
              fxMix[startFrame * 2 + k] += pcm[k] * gain;
            }
            if (!isLoop) break;
            curT += loopStep;
          }
          if (smartDucking) {
            const spans = await detectActiveSoundSpans(
              l.mediaPath,
              l.mediaAudioTrack,
              trimStart,
              sourceDur,
              signal
            );
            let duckBase = entry.start;
            while (duckBase < entry.end - 0.02) {
              for (const sp of spans) {
                const s0 = duckBase + sp.start / rate;
                const s1 = Math.min(entry.end, duckBase + sp.end / rate);
                if (s1 > s0 + 0.01) {
                  duckSpans.push({ start: s0, end: s1 });
                }
              }
              if (!isLoop) break;
              duckBase += loopStep;
            }
          }
        }
      }
    }

    // Mix independent Audio / SFX layers
    for (const entry of activeAudioLayers) {
      if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
      const l = entry.layer;
      const vol = l.audioVolume ?? 0.9;
      if (vol <= 0.001) continue;
      let resolvedPath = l.audioPath?.trim() || '';
      if (!resolvedPath || !fs.existsSync(resolvedPath)) {
        resolvedPath = ensureBuiltinSFXFile(
          l.builtinSoundPack ?? '清脆金币收银风',
          l.builtinSFXSlot ?? '到账提示音'
        );
      }
      const rate = normalizePlaybackRate(l.playbackRate);
      const pcm = await decodePCM48kStereo({
        filePath: resolvedPath,
        duration: entry.duration,
        playbackRate: rate,
        tempFile: path.join(tempDir, `sfx_audio_${audioFileIdx++}.pcm`),
        signal
      });
      if (pcm) {
        const gain = vol / 32768.0;
        const startFrame = Math.max(0, Math.round(entry.start * sr));
        const endFrame = Math.min(totalFrames, Math.round(entry.end * sr));
        const writeSamples = Math.min(pcm.length, Math.max(0, (endFrame - startFrame) * 2));
        for (let k = 0; k < writeSamples; k++) {
          fxMix[startFrame * 2 + k] += pcm[k] * gain;
        }
        if (smartDucking) {
          duckSpans.push({ start: entry.start, end: Math.min(entry.end, entry.start + (writeSamples / 2) / sr) });
        }
      }
    }

    if (smartDucking && duckSpans.length > 0) {
      applyDucking(baseMix, duckSpans, Math.max(0.15, Math.min(0.95, duckingFloorRatio)), totalFrames);
    }
    for (let i = 0; i < baseMix.length; i++) {
      baseMix[i] += fxMix[i];
    }
    if (dedupRecipe.enabled) {
      applyDedupToStereoPCM(baseMix, dedupRecipe);
    }

    const mixedWAV = path.join(tempDir, 'mixed_v2.wav');
    writeSoftLimitedWAV(baseMix, totalFrames, mixedWAV);

    // 2. Build FFmpeg multi-layer filtergraph
    onProgress?.(0.12, '正在准备多图层合成管线…');
    const inputArgs: string[] = ['-i', videoItem.path];
    let nextInputIdx = 1;
    const filterSteps: string[] = [];

    // Main video track cut segments & per-segment playback speed
    const isSingleUntrimmed =
      segments.length === 1 &&
      segments[0].start <= 0.02 &&
      segments[0].end >= videoItem.duration - 0.02 &&
      Math.abs(segments[0].exactRate - 1) <= 0.0005;

    let mainSrcLabel = '[0:V:0]';
    if (!isSingleUntrimmed) {
      const segLabels: string[] = [];
      for (let i = 0; i < segments.length; i++) {
        const s = segments[i];
        const lbl = `[mseg${i}]`;
        const segRate = s.exactRate;
        const segPts =
          Math.abs(segRate - 1) > 0.0005
            ? `setpts=(PTS-STARTPTS)/${segRate.toFixed(5)},fps=30`
            : 'setpts=PTS-STARTPTS,fps=30';
        filterSteps.push(
          `[0:V:0]trim=start=${s.start.toFixed(3)}:end=${s.end.toFixed(3)},${segPts}${lbl}`
        );
        segLabels.push(lbl);
      }
      if (segments.length > 1) {
        filterSteps.push(`${segLabels.join('')}concat=n=${segments.length}:v=1:a=0[mcat]`);
        mainSrcLabel = '[mcat]';
      } else {
        mainSrcLabel = segLabels[0];
      }
    }

    const dedupVideoFilter = buildDedupBaseVideoFilter(dedupRecipe, width, height, {
      includeSpeed: false
    });
    const subCfg = rawSubtitleConfig ? normalizeEffectsSubtitleConfig(rawSubtitleConfig) : null;
    const rawSubCues = (Array.isArray(videoItem.subtitleCues) ? videoItem.subtitleCues : []).map(
      (cue) =>
        hasDedupSpeed
          ? {
              ...cue,
              start: Number((cue.start / dedupSpeed).toFixed(3)),
              end: Number(Math.min(totalDuration, cue.end / dedupSpeed).toFixed(3))
            }
          : cue
    );
    const hasCoverMasks = Boolean(
      subCfg?.enabled && rawSubCues.some((c) => c.enabled && c.coverOriginal)
    );
    const hasMosaicMasks = activeVisualLayers.some((e) => e.layer.kind === 'mosaicMask');
    const preDedupMasksExist = hasCoverMasks || (Boolean(dedupVideoFilter) && hasMosaicMasks);
    const initialPixFmt = dedupVideoFilter && !preDedupMasksExist ? 'yuv420p' : 'rgba';

    const blurW = Math.max(64, Math.floor(width / 6 / 2) * 2);
    const blurH = Math.max(64, Math.floor(height / 6 / 2) * 2);
    if (aspectFit === '居中黑边') {
      filterSteps.push(
        `${mainSrcLabel}scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=${initialPixFmt}[v0]`
      );
    } else {
      filterSteps.push(
        `${mainSrcLabel}split=2[mbg][mfg];[mbg]scale=${blurW}:${blurH}:force_original_aspect_ratio=increase,crop=${blurW}:${blurH},gblur=sigma=10,scale=${width}:${height},setsar=1[mbgb];[mfg]scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1[mfgs];[mbgb][mfgs]overlay=(W-w)/2:(H-h)/2,setsar=1,fps=30,format=${initialPixFmt}[v0]`
      );
    }

    let curLabel = 'v0';
    let stepIdx = 0;

    const appendMosaicMaskStep = (entry: {
      layer: EffectsLayer;
      start: number;
      end: number;
      duration: number;
    }) => {
      const l = entry.layer;
      const t0 = entry.start;
      const t1 = entry.end;
      const enableExpr = `between(t,${t0.toFixed(3)},${t1.toFixed(3)})`;
      const rect = resolveLayerPixelRect(l, width, height);
      const opacity = Math.max(0.05, Math.min(1, l.opacity ?? 1));
      const motion = buildLayerFFmpegMotionSpec(l, entry, width, height);
      const nextLabel = `v${++stepIdx}`;
      const style = l.maskStyle ?? 'mosaic';
      const alphaMod = opacity < 0.99 ? `,format=rgba,colorchannelmixer=aa=${opacity.toFixed(3)}` : '';

      if (!motion.animated) {
        const bx = Math.max(0, Math.min(width - 4, Math.round(rect.x)));
        const by = Math.max(0, Math.min(height - 4, Math.round(rect.y)));
        const x1 = Math.max(bx + 4, Math.min(width, Math.round(rect.x + rect.width)));
        const y1 = Math.max(by + 4, Math.min(height, Math.round(rect.y + rect.height)));
        const bw = Math.max(4, Math.floor((x1 - bx) / 2) * 2);
        const bh = Math.max(4, Math.floor((y1 - by) / 2) * 2);

        if (style === 'solid') {
          const hex = normalizeFFmpegHexColor(l.maskColor, '0x0F172A');
          filterSteps.push(
            `[${curLabel}]drawbox=x=${bx}:y=${by}:w=${bw}:h=${bh}:color=${hex}@${opacity.toFixed(2)}:t=fill:enable='${enableExpr}'[${nextLabel}]`
          );
        } else if (style === 'blur') {
          const sigma = Math.max(2, Math.min(36, Math.round(l.maskIntensity ?? 14)));
          filterSteps.push(
            `[${curLabel}]split=2[${curLabel}_a][${curLabel}_b];[${curLabel}_b]crop=${bw}:${bh}:${bx}:${by},gblur=sigma=${sigma}${alphaMod}[${curLabel}_m];[${curLabel}_a][${curLabel}_m]overlay=x=${bx}:y=${by}:enable='${enableExpr}'[${nextLabel}]`
          );
        } else {
          const block = Math.max(4, Math.min(40, Math.round(l.maskIntensity ?? 14)));
          const sw = Math.max(2, Math.floor(bw / block));
          const sh = Math.max(2, Math.floor(bh / block));
          filterSteps.push(
            `[${curLabel}]split=2[${curLabel}_a][${curLabel}_b];[${curLabel}_b]crop=${bw}:${bh}:${bx}:${by},scale=${sw}:${sh}:flags=neighbor,scale=${bw}:${bh}:flags=neighbor${alphaMod}[${curLabel}_m];[${curLabel}_a][${curLabel}_m]overlay=x=${bx}:y=${by}:enable='${enableExpr}'[${nextLabel}]`
          );
        }
      } else {
        const bw = Math.max(4, Math.min(width - 2, Math.floor(rect.width / 2) * 2));
        const bh = Math.max(4, Math.min(height - 2, Math.floor(rect.height / 2) * 2));
        const maxBx = Math.max(0, width - bw);
        const maxBy = Math.max(0, height - bh);
        const bxExpr = `clip((${motion.cxExpr})-${(bw / 2).toFixed(1)},0,${maxBx})`;
        const byExpr = `clip((${motion.cyExpr})-${(bh / 2).toFixed(1)},0,${maxBy})`;
        const maskFadeParts: string[] = [];
        if (motion.fadeInDur > 0) {
          maskFadeParts.push(`fade=t=in:st=${t0.toFixed(3)}:d=${motion.fadeInDur.toFixed(3)}:alpha=1`);
        }
        if (motion.fadeOutDur > 0) {
          maskFadeParts.push(
            `fade=t=out:st=${Math.max(t0, t1 - motion.fadeOutDur).toFixed(3)}:d=${motion.fadeOutDur.toFixed(3)}:alpha=1`
          );
        }
        const fadeSuffix = maskFadeParts.length > 0 ? `,${maskFadeParts.join(',')}` : '';

        if (style === 'solid') {
          const hex = normalizeFFmpegHexColor(l.maskColor, '0x0F172A');
          filterSteps.push(
            `color=c=${hex}:s=${bw}x${bh}:r=30:d=${totalDuration.toFixed(3)},format=rgba,colorchannelmixer=aa=${opacity.toFixed(3)}${fadeSuffix}[${curLabel}_m];[${curLabel}][${curLabel}_m]overlay=x='${bxExpr}':y='${byExpr}':shortest=1:enable='${enableExpr}'[${nextLabel}]`
          );
        } else if (style === 'blur') {
          const sigma = Math.max(2, Math.min(36, Math.round(l.maskIntensity ?? 14)));
          filterSteps.push(
            `[${curLabel}]split=2[${curLabel}_a][${curLabel}_b];[${curLabel}_b]crop=w=${bw}:h=${bh}:x='${bxExpr}':y='${byExpr}',gblur=sigma=${sigma},format=rgba${opacity < 0.99 ? `,colorchannelmixer=aa=${opacity.toFixed(3)}` : ''}${fadeSuffix}[${curLabel}_m];[${curLabel}_a][${curLabel}_m]overlay=x='${bxExpr}':y='${byExpr}':enable='${enableExpr}'[${nextLabel}]`
          );
        } else {
          const block = Math.max(4, Math.min(40, Math.round(l.maskIntensity ?? 14)));
          const sw = Math.max(2, Math.floor(bw / block));
          const sh = Math.max(2, Math.floor(bh / block));
          filterSteps.push(
            `[${curLabel}]split=2[${curLabel}_a][${curLabel}_b];[${curLabel}_b]crop=w=${bw}:h=${bh}:x='${bxExpr}':y='${byExpr}',scale=${sw}:${sh}:flags=neighbor,scale=${bw}:${bh}:flags=neighbor,format=rgba${opacity < 0.99 ? `,colorchannelmixer=aa=${opacity.toFixed(3)}` : ''}${fadeSuffix}[${curLabel}_m];[${curLabel}_a][${curLabel}_m]overlay=x='${bxExpr}':y='${byExpr}':enable='${enableExpr}'[${nextLabel}]`
          );
        }
      }
      curLabel = nextLabel;
    };

    // 2A. Original burned-in subtitle cover masks (applied ONLY to base video, BEFORE dedup zoom/crop & all visual layers!)
    if (subCfg?.enabled && rawSubCues.length > 0) {
      const coverGroups = new Map<
        string,
        {
          rect: { x: number; y: number; width: number; height: number };
          spans: Array<{ start: number; end: number }>;
        }
      >();
      for (const cue of rawSubCues) {
        if (!cue.enabled || !cue.coverOriginal) continue;
        const s = Math.max(0, Math.min(totalDuration, cue.start));
        const e = Math.max(0, Math.min(totalDuration, cue.end));
        if (e - s < 0.02) continue;
        const box = resolveSubtitleCoverBox(cue, subCfg);
        const rect = resolveSubtitleCoverPixelRect(box, width, height);
        const key = `${rect.x}:${rect.y}:${rect.width}:${rect.height}`;
        let grp = coverGroups.get(key);
        if (!grp) {
          grp = { rect, spans: [] };
          coverGroups.set(key, grp);
        }
        grp.spans.push({ start: s, end: e });
      }

      const coverStyle = subCfg.coverStyle;
      const coverOpacity = Math.max(0.2, Math.min(1, subCfg.coverOpacity));
      const CHUNK_SIZE = 40;
      for (const grp of coverGroups.values()) {
        const { x: bx, y: by, width: bw, height: bh } = grp.rect;
        if (bw < 4 || bh < 4) continue;
        for (let off = 0; off < grp.spans.length; off += CHUNK_SIZE) {
          const chunk = grp.spans.slice(off, off + CHUNK_SIZE);
          const enableExpr = chunk
            .map((sp) => `between(t,${sp.start.toFixed(3)},${sp.end.toFixed(3)})`)
            .join('+');
          const nextLabel = `v${++stepIdx}`;
          if (coverStyle === 'solid') {
            const hex = normalizeFFmpegHexColor(subCfg.coverColor, '0x0B101A');
            filterSteps.push(
              `[${curLabel}]drawbox=x=${bx}:y=${by}:w=${bw}:h=${bh}:color=${hex}@${coverOpacity.toFixed(2)}:t=fill:enable='${enableExpr}'[${nextLabel}]`
            );
          } else if (coverStyle === 'blur') {
            const sigma = Math.max(2, Math.min(36, Math.round(subCfg.coverIntensity)));
            const alphaStep =
              coverOpacity < 0.99 ? `,format=rgba,colorchannelmixer=aa=${coverOpacity.toFixed(3)}` : '';
            filterSteps.push(
              `[${curLabel}]split=2[${curLabel}_ca][${curLabel}_cb];[${curLabel}_cb]crop=${bw}:${bh}:${bx}:${by},gblur=sigma=${sigma}${alphaStep}[${curLabel}_cm];[${curLabel}_ca][${curLabel}_cm]overlay=x=${bx}:y=${by}:enable='${enableExpr}'[${nextLabel}]`
            );
          } else {
            const block = Math.max(4, Math.min(40, Math.round(subCfg.coverIntensity)));
            const sw = Math.max(2, Math.floor(bw / block));
            const sh = Math.max(2, Math.floor(bh / block));
            const alphaStep =
              coverOpacity < 0.99 ? `,format=rgba,colorchannelmixer=aa=${coverOpacity.toFixed(3)}` : '';
            filterSteps.push(
              `[${curLabel}]split=2[${curLabel}_ca][${curLabel}_cb];[${curLabel}_cb]crop=${bw}:${bh}:${bx}:${by},scale=${sw}:${sh}:flags=neighbor,scale=${bw}:${bh}:flags=neighbor${alphaStep}[${curLabel}_cm];[${curLabel}_ca][${curLabel}_cm]overlay=x=${bx}:y=${by}:enable='${enableExpr}'[${nextLabel}]`
            );
          }
          curLabel = nextLabel;
        }
      }
    }

    // 2A-2. When dedup video zoom/crop is active, apply base-attached mosaicMask layers BEFORE zoom/crop
    //       so covered watermarks/hard-subtitles zoom identically with the base and never peek out!
    if (dedupVideoFilter) {
      for (const entry of activeVisualLayers) {
        if (entry.layer.kind === 'mosaicMask') {
          appendMosaicMaskStep(entry);
        }
      }
      const nextLabel = `v${++stepIdx}`;
      const preFmt = preDedupMasksExist ? 'format=yuv420p,' : '';
      filterSteps.push(`[${curLabel}]${preFmt}${dedupVideoFilter},format=rgba[${nextLabel}]`);
      curLabel = nextLabel;
    }

    // 2B. Composite all visual effect layers ABOVE the base video (+ dedup layer)
    for (const entry of activeVisualLayers) {
      if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
      const l = entry.layer;
      if (l.kind === 'mosaicMask') {
        if (!dedupVideoFilter) {
          appendMosaicMaskStep(entry);
        }
        continue;
      }
      const t0 = entry.start;
      const t1 = entry.end;
      const enableExpr = `between(t,${t0.toFixed(3)},${t1.toFixed(3)})`;
      const rect = resolveLayerPixelRect(l, width, height);
      const opacity = Math.max(0.05, Math.min(1, l.opacity ?? 1));
      const motion = buildLayerFFmpegMotionSpec(l, entry, width, height);

      if (l.kind === 'text' || l.kind === 'dynamicBanner') {
        const useTransform = motion.needsTransform;
        const renderLayerForPNG: EffectsLayer = useTransform
          ? { ...l, x: 50, y: 50 }
          : l;
        let pngBytes: Uint8Array | null = null;
        if (layerPNGRenderer) {
          try {
            pngBytes = await layerPNGRenderer({
              width,
              height,
              layer: renderLayerForPNG,
              signal
            });
          } catch (err) {
            if ((err as Error)?.name === 'AbortError' || signal?.aborted) throw err;
            pngBytes = null;
          }
        }
        const pngPath = path.join(tempDir, `layer_${stepIdx}_${l.id.slice(0, 8)}.png`);
        if (pngBytes && pngBytes.byteLength > 0) {
          fs.writeFileSync(pngPath, pngBytes);
        } else {
          fs.writeFileSync(pngPath, renderSoftwareFallbackLayerPNG(width, height, renderLayerForPNG));
        }

        const inIdx = nextInputIdx++;
        const textFades =
          l.kind === 'text'
            ? clampLayerFadeDurations(entry.duration, l.fadeInDuration, l.fadeOutDuration)
            : { fadeIn: 0, fadeOut: 0 };
        const fadeIn = Math.max(textFades.fadeIn, motion.fadeInDur);
        const fadeOut = Math.max(textFades.fadeOut, motion.fadeOutDur);
        const hasFade = fadeIn > 0 || fadeOut > 0;
        if (hasFade || useTransform) {
          inputArgs.push('-loop', '1', '-framerate', '30', '-i', pngPath);
        } else {
          inputArgs.push('-loop', '1', '-i', pngPath);
        }
        const nextLabel = `v${++stepIdx}`;
        const ovChain: string[] = ['format=rgba'];

        if (useTransform) {
          const centeredRect = resolveLayerPixelRect(renderLayerForPNG, width, height);
          const padX = Math.round(Math.max(32, width * 0.08));
          const minTextHalfH =
            l.kind === 'text'
              ? Math.round(((l.fontSize ?? 42) / 1080) * width * 4.0)
              : 0;
          const padY = Math.round(Math.max(36, width * 0.08));
          const halfW = Math.min(Math.floor(width / 2), Math.ceil(centeredRect.width / 2 + padX));
          const halfH = Math.min(
            Math.floor(height / 2),
            Math.ceil(Math.max(centeredRect.height / 2, minTextHalfH) + padY)
          );
          const sw = Math.max(4, Math.floor((halfW * 2) / 2) * 2);
          const sh = Math.max(4, Math.floor((halfH * 2) / 2) * 2);
          const sx = Math.max(0, Math.floor((width - sw) / 2));
          const sy = Math.max(0, Math.floor((height - sh) / 2));
          ovChain.push(`crop=${sw}:${sh}:${sx}:${sy}`);
          if (motion.needsDynamicScale) {
            ovChain.push(
              `scale=w='max(4,trunc(${sw}*(${motion.scaleRatioExpr})/2)*2)':h='max(4,trunc(${sh}*(${motion.scaleRatioExpr})/2)*2)':eval=frame`
            );
          }
        }

        if (fadeIn > 0) {
          ovChain.push(`fade=t=in:st=${t0.toFixed(3)}:d=${fadeIn.toFixed(3)}:alpha=1`);
        }
        if (fadeOut > 0) {
          const outStart = Math.max(t0, t1 - fadeOut);
          ovChain.push(`fade=t=out:st=${outStart.toFixed(3)}:d=${fadeOut.toFixed(3)}:alpha=1`);
        }

        if (useTransform) {
          filterSteps.push(
            `[${inIdx}:v]${ovChain.join(',')}[${curLabel}_ov];[${curLabel}][${curLabel}_ov]overlay=x='(${motion.cxExpr})-overlay_w/2':y='(${motion.cyExpr})-overlay_h/2':shortest=1:enable='${enableExpr}'[${nextLabel}]`
          );
        } else {
          filterSteps.push(
            `[${inIdx}:v]${ovChain.join(',')}[${curLabel}_ov];[${curLabel}][${curLabel}_ov]overlay=0:0:shortest=1:enable='${enableExpr}'[${nextLabel}]`
          );
        }
        curLabel = nextLabel;
        continue;
      }

      if (l.kind === 'media' && l.mediaPath && fs.existsSync(l.mediaPath)) {
        const inIdx = nextInputIdx++;
        const nextLabel = `v${++stepIdx}`;

        // Fit media preserving its native aspect ratio inside rect
        const mw = Math.max(2, l.mediaWidth || rect.width);
        const mh = Math.max(2, l.mediaHeight || rect.height);
        const mRatio = mw / mh;
        const rRatio = rect.width / Math.max(1, rect.height);
        let drawW = rect.width;
        let drawH = rect.height;
        if (mRatio > rRatio) {
          drawH = Math.max(2, Math.round(rect.width / mRatio));
        } else {
          drawW = Math.max(2, Math.round(rect.height * mRatio));
        }
        drawW = Math.max(2, Math.floor(drawW / 2) * 2);
        drawH = Math.max(2, Math.floor(drawH / 2) * 2);
        const posX = Math.round(rect.x + (rect.width - drawW) / 2);
        const posY = Math.round(rect.y + (rect.height - drawH) / 2);

        const dynScaleStep =
          motion.animated && motion.needsDynamicScale
            ? `,scale=w='max(4,trunc(${drawW}*(${motion.scaleRatioExpr})/2)*2)':h='max(4,trunc(${drawH}*(${motion.scaleRatioExpr})/2)*2)':eval=frame`
            : '';
        const alphaFadeSteps: string[] = [];
        if (motion.fadeInDur > 0) {
          alphaFadeSteps.push(`fade=t=in:st=${t0.toFixed(3)}:d=${motion.fadeInDur.toFixed(3)}:alpha=1`);
        }
        if (motion.fadeOutDur > 0) {
          alphaFadeSteps.push(
            `fade=t=out:st=${Math.max(t0, t1 - motion.fadeOutDur).toFixed(3)}:d=${motion.fadeOutDur.toFixed(3)}:alpha=1`
          );
        }
        const alphaFadeSuffix = alphaFadeSteps.length > 0 ? `,${alphaFadeSteps.join(',')}` : '';
        const rgbFadeSteps: string[] = [];
        if (motion.fadeInDur > 0) {
          rgbFadeSteps.push(`fade=t=in:st=${t0.toFixed(3)}:d=${motion.fadeInDur.toFixed(3)}`);
        }
        if (motion.fadeOutDur > 0) {
          rgbFadeSteps.push(
            `fade=t=out:st=${Math.max(t0, t1 - motion.fadeOutDur).toFixed(3)}:d=${motion.fadeOutDur.toFixed(3)}`
          );
        }
        const rgbFadeSuffix = rgbFadeSteps.length > 0 ? `,${rgbFadeSteps.join(',')}` : '';
        const ovPosArgs = motion.animated
          ? `x='(${motion.cxExpr})-overlay_w/2':y='(${motion.cyExpr})-overlay_h/2'`
          : `x=${posX}:y=${posY}`;

        if (l.mediaKind === 'image') {
          if (motion.animated) {
            inputArgs.push('-loop', '1', '-framerate', '30', '-i', l.mediaPath);
          } else {
            inputArgs.push('-loop', '1', '-i', l.mediaPath);
          }
          filterSteps.push(
            `[${inIdx}:v]scale=${drawW}:${drawH}:flags=lanczos,format=rgba,colorchannelmixer=aa=${opacity.toFixed(3)}${dynScaleStep}${alphaFadeSuffix}[${curLabel}_ov];[${curLabel}][${curLabel}_ov]overlay=${ovPosArgs}:shortest=1:enable='${enableExpr}'[${nextLabel}]`
          );
          curLabel = nextLabel;
          continue;
        }

        // Video media overlay
        const rawDur = Number.isFinite(l.mediaDuration)
          ? Math.max(0.1, l.mediaDuration!)
          : Math.max(0.1, entry.duration);
        const rawTrimStart = Number.isFinite(l.mediaTrimStart) ? l.mediaTrimStart! : 0;
        const trimStart = Math.max(0, Math.min(Math.max(0, rawDur - 0.1), rawTrimStart));
        const rawTrimEnd =
          l.mediaTrimEnd != null && Number.isFinite(l.mediaTrimEnd) ? l.mediaTrimEnd : rawDur;
        const trimEnd = Math.max(Math.min(rawDur, trimStart + 0.1), Math.min(rawDur, rawTrimEnd));
        const clipLen = Math.max(0.1, trimEnd - trimStart);
        const isLoop = l.playbackMode === '循环铺满（跟随高光）';
        const rate = normalizePlaybackRate(l.playbackRate);
        const speedPrefix =
          Math.abs(rate - 1) > 0.005 ? `setpts=(PTS-STARTPTS)/${rate.toFixed(4)},` : '';

        if (!isLoop) {
          inputArgs.push(
            '-ss',
            trimStart.toFixed(3),
            '-t',
            Math.min(clipLen, entry.duration * rate).toFixed(3),
            '-i',
            l.mediaPath
          );
        } else {
          const isTrimmed = trimStart > 0.02 || trimEnd < rawDur - 0.02;
          if (!isTrimmed) {
            inputArgs.push('-stream_loop', '-1', '-i', l.mediaPath);
          } else {
            const repeats = Math.max(
              1,
              Math.ceil((entry.duration * rate) / Math.max(0.1, clipLen)) + 1
            );
            const concatPath = path.join(tempDir, `loop_ov_${stepIdx}.txt`);
            const escaped = l.mediaPath.replace(/'/g, `'\\''`);
            const lines = ['ffconcat version 1.0'];
            for (let r = 0; r < repeats; r++) {
              lines.push(`file '${escaped}'`);
              lines.push(`inpoint ${trimStart.toFixed(3)}`);
              lines.push(`outpoint ${trimEnd.toFixed(3)}`);
            }
            fs.writeFileSync(concatPath, lines.join('\n'), 'utf8');
            inputArgs.push('-f', 'concat', '-safe', '0', '-i', concatPath);
          }
        }

        const shiftExpr =
          t0 > 0.001 ? `setpts=PTS-STARTPTS+${t0.toFixed(3)}/TB,` : 'setpts=PTS-STARTPTS,';
        const blendMode = l.blendMode ?? '透明通道直叠';

        if (blendMode === '黑底去黑（滤色）') {
          const t255 = Math.round(Math.max(0, Math.min(0.35, l.lumaThreshold ?? 0.06)) * 255);
          const denom = Math.max(1, 255 - t255);
          const lutExpr = `clip((val-${t255})*255/${denom}*${opacity.toFixed(3)},0,255)`;
          filterSteps.push(
            `color=c=black:s=${width}x${height}:r=30:d=${totalDuration.toFixed(3)},format=gbrp[${curLabel}_blk];[${inIdx}:V:0]${speedPrefix}fps=30,scale=${drawW}:${drawH}:flags=lanczos,format=rgb24,lutrgb=r='${lutExpr}':g='${lutExpr}':b='${lutExpr}',${shiftExpr}format=gbrp${dynScaleStep}${rgbFadeSuffix},setsar=1[${curLabel}_ov];[${curLabel}_blk][${curLabel}_ov]overlay=${ovPosArgs}:format=gbrp:eof_action=pass:shortest=0,format=gbrp[${curLabel}_ovc];[${curLabel}]format=gbrp[${curLabel}_bg];[${curLabel}_bg][${curLabel}_ovc]blend=all_mode=screen:shortest=1:enable='${enableExpr}',format=rgba[${nextLabel}]`
          );
        } else if (blendMode === '绿幕抠像') {
          const sim = Math.max(0.08, Math.min(0.65, l.chromaSimilarity ?? 0.3)).toFixed(3);
          const cb = Math.max(0.02, Math.min(0.35, l.chromaBlend ?? 0.1)).toFixed(3);
          filterSteps.push(
            `[${inIdx}:V:0]${speedPrefix}fps=30,scale=${drawW}:${drawH}:flags=lanczos,format=rgba,chromakey=color=0x00FF00:similarity=${sim}:blend=${cb},despill=type=green:mix=0.45,colorchannelmixer=aa=${opacity.toFixed(3)},${shiftExpr}setsar=1${dynScaleStep}${alphaFadeSuffix}[${curLabel}_ov];[${curLabel}][${curLabel}_ov]overlay=${ovPosArgs}:eof_action=pass:shortest=0:enable='${enableExpr}'[${nextLabel}]`
          );
        } else {
          filterSteps.push(
            `[${inIdx}:V:0]${speedPrefix}fps=30,scale=${drawW}:${drawH}:flags=lanczos,format=rgba,colorchannelmixer=aa=${opacity.toFixed(3)},${shiftExpr}setsar=1${dynScaleStep}${alphaFadeSuffix}[${curLabel}_ov];[${curLabel}][${curLabel}_ov]overlay=${ovPosArgs}:eof_action=pass:shortest=0:enable='${enableExpr}'[${nextLabel}]`
          );
        }
        curLabel = nextLabel;
      }
    }

    // 3. Subtitle Track: O(1) ffconcat Subtitle Text Overlay on Top
    if (subCfg?.enabled && rawSubCues.length > 0) {
      // Subtitle text burn-in via ONE ffconcat RGBA PNG stream (O(1) FFmpeg inputs)
      const concatSegs = buildSubtitleConcatTimeline(rawSubCues, subCfg, totalDuration);
      const hasAnyCueSeg = concatSegs.some((s) => s.kind === 'cue');
      if (hasAnyCueSeg) {
        onProgress?.(0.14, '正在渲染字幕图层…');
        const emptyPNGName = 'sub_empty.png';
        const emptyPNGPath = path.join(tempDir, emptyPNGName);
        fs.writeFileSync(emptyPNGPath, encodeRGBAToPNG(width, height, new Uint8Array(width * height * 4)));

        const concatLines: string[] = ['ffconcat version 1.0'];
        let lastFileName = emptyPNGName;
        let cueFileIdx = 0;

        for (const seg of concatSegs) {
          if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
          let frameName = emptyPNGName;
          if (seg.kind === 'cue' && seg.cue) {
            let pngBytes: Uint8Array | null = null;
            if (subtitlePNGRenderer) {
              try {
                pngBytes = await subtitlePNGRenderer({
                  width,
                  height,
                  cue: seg.cue,
                  config: subCfg,
                  signal
                });
              } catch (err) {
                if ((err as Error)?.name === 'AbortError' || signal?.aborted) throw err;
                pngBytes = null;
              }
            }
            frameName = `sub_cue_${cueFileIdx++}.png`;
            const frameFile = path.join(tempDir, frameName);
            if (pngBytes && pngBytes.byteLength > 0) {
              fs.writeFileSync(frameFile, pngBytes);
            } else {
              fs.writeFileSync(
                frameFile,
                renderSoftwareFallbackSubtitlePNG(width, height, seg.cue, subCfg)
              );
            }
          }
          concatLines.push(`file '${frameName}'`);
          concatLines.push(`duration ${Math.max(0.02, seg.duration).toFixed(3)}`);
          lastFileName = frameName;
        }
        // ffconcat requires repeating the final file without a duration line
        concatLines.push(`file '${lastFileName}'`);

        const concatTxtPath = path.join(tempDir, 'subs_concat.txt');
        fs.writeFileSync(concatTxtPath, concatLines.join('\n'), 'utf8');

        const subInIdx = nextInputIdx++;
        inputArgs.push('-f', 'concat', '-safe', '1', '-i', concatTxtPath);
        const nextLabel = `v${++stepIdx}`;
        filterSteps.push(
          `[${subInIdx}:v]fps=30,format=rgba[${curLabel}_sub];[${curLabel}][${curLabel}_sub]overlay=0:0:eof_action=pass:shortest=0[${nextLabel}]`
        );
        curLabel = nextLabel;
      }
    }

    filterSteps.push(`[${curLabel}]format=yuv420p[vout]`);
    const audioInputIdx = nextInputIdx++;
    inputArgs.push('-i', mixedWAV);

    // Optional pitch/EQ audio dedup filter (gain & noise floor already applied in PCM mix)
    const audioDedupFilter = dedupRecipe.enabled
      ? buildDedupAudioFilter(
          { ...dedupRecipe, audioGainDB: 0 },
          { sampleRate: EFFECTS_SFX_SAMPLE_RATE, includeSpeed: false }
        )
      : '';
    let mappedAudioSpec = `${audioInputIdx}:a:0`;
    if (audioDedupFilter) {
      filterSteps.push(`[${audioInputIdx}:a:0]${audioDedupFilter}[aout_dedup]`);
      mappedAudioSpec = '[aout_dedup]';
    }

    fs.mkdirSync(path.dirname(destination), { recursive: true });
    const staging = path.join(path.dirname(destination), `.${crypto.randomUUID()}.mp4`);
    const hwArgs = await getPreferredHardwareVideoArgs();

    const encode = async (useHardware: boolean) => {
      const baseVideoArgs =
        useHardware && hwArgs ? hwArgs : softwareVideoArgs(true, softwareThreadLimit);
      const videoArgs = applyDedupQualityJitter(baseVideoArgs, dedupRecipe);
      await runFFmpeg(
        [
          '-y',
          ...inputArgs,
          '-filter_complex',
          filterSteps.join(';'),
          '-map',
          '[vout]',
          '-map',
          mappedAudioSpec,
          '-t',
          totalDuration.toFixed(3),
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
            onProgress?.(
              Math.min(0.99, 0.15 + 0.84 * (sec / Math.max(0.1, totalDuration))),
              '正在渲染多层特效成片…'
            );
          }
        }
      );
    };

    let moved = false;
    try {
      try {
        await encode(Boolean(hwArgs));
      } catch (err) {
        if ((err as Error)?.name === 'AbortError' || signal?.aborted) {
          throw err;
        }
        fs.rmSync(staging, { force: true });
        if (hwArgs) {
          if (isNVENCConcurrencyError(err)) {
            onConcurrencyThrottle?.();
            await encode(false);
          } else {
            await encode(false);
            invalidateHardwareEncoderCache();
          }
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
