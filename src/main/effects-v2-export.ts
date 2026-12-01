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
  resolveLayerContentPixelRect,
  resolveLayerPixelRect,
  resolveLayerTimeRange,
  resolveSubtitleCoverBox,
  resolveSubtitleCoverPixelRect
} from '../shared/effects-v2';
import { pathBasename } from '../shared/theme';
import { cleanupTempWorkDir, createTempWorkDir, isSameFilePath, renameFileWithRetrySync } from './disk-and-secrets';
import { detectActiveSoundSpans, ensureBuiltinSFXFile } from './effects-export';
import {
  assertWritableExportDir,
  buildSafeContainScaleFilter,
  buildSafeCoverScaleFilter,
  getCachedHardwareEncoderName,
  getFFmpegFilterComplexScriptFlag,
  getPreferredHardwareVideoArgs,
  inspectEffectOverlay,
  invalidateHardwareEncoderCache,
  makeCompactStagingPath,
  registerActiveExportStaging,
  resolveValidAudioStreamIndex,
  runFFmpeg,
  runTool,
  shouldFallbackFromHardwareError,
  softwareVideoArgs
} from './media-engine';
import { isNVENCConcurrencyError } from './render-pool';
import { sanitizeLayerIdForFilename, validateImageMagicBytes } from './security-utils';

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
  cropBand?: { y: number; height: number };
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
  throwOnError?: boolean;
}): Promise<Int16Array | null> {
  if (!fs.existsSync(params.filePath)) {
    if (params.throwOnError) {
      throw new Error(`音频源文件不存在：${pathBasename(params.filePath)}`);
    }
    return null;
  }
  const args: string[] = ['-y'];
  if (params.start != null && params.start > 0.001) {
    args.push('-ss', params.start.toFixed(3));
  }
  args.push('-i', path.resolve(params.filePath));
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
    if (!fs.existsSync(params.tempFile)) {
      if (params.throwOnError) {
        throw new Error(`音频轨解码未生成有效数据：${pathBasename(params.filePath)}`);
      }
      return null;
    }
    const raw = fs.readFileSync(params.tempFile);
    const aligned = raw.byteOffset % 2 === 0 ? raw : Buffer.from(raw);
    return new Int16Array(aligned.buffer, aligned.byteOffset, Math.floor(aligned.byteLength / 2));
  } catch (err) {
    if ((err as Error)?.name === 'AbortError' || params.signal?.aborted) throw err;
    const msg = (err as Error)?.message || String(err);
    if (params.throwOnError || /no space left|enospc|disk full/i.test(msg)) {
      throw new Error(`音频解码失败（${pathBasename(params.filePath)}）：${msg}`);
    }
    return null;
  } finally {
    // Reclaim decoded temporary PCM file immediately to prevent 2x temp disk usage (QA-P1-15)
    try {
      if (fs.existsSync(params.tempFile)) fs.unlinkSync(params.tempFile);
    } catch {
      // ignore cleanup error
    }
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
  if (!Number.isFinite(dataSize) || dataSize < 0 || 36 + dataSize > 0xffffffff) {
    throw new Error('音频混音时长超出 WAV 格式 4GB 安全上限，请缩短单段导出时长后重试。');
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(sr, 24);
  header.writeUInt32LE(sr * 4, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataSize, 40);

  // Stream PCM samples in 256 KB chunks to avoid allocating a second multi-GB Buffer alongside Float32Array mix buffers
  const CHUNK_SAMPLES = 131_072; // 256 KB (65536 stereo frames)
  const chunkBuf = Buffer.allocUnsafe(CHUNK_SAMPLES * 2);
  const fd = fs.openSync(destWAV, 'w');
  try {
    fs.writeSync(fd, header);
    const totalSamples = Math.min(mixBuf.length, totalFrames * 2);
    for (let offset = 0; offset < totalSamples; offset += CHUNK_SAMPLES) {
      const count = Math.min(CHUNK_SAMPLES, totalSamples - offset);
      for (let j = 0; j < count; j++) {
        let sample = mixBuf[offset + j];
        if (Math.abs(sample) > 0.92) {
          sample = Math.sign(sample) * (0.92 + 0.08 * Math.tanh((Math.abs(sample) - 0.92) * 4));
        }
        const clamped = Math.max(-1, Math.min(1, sample));
        chunkBuf.writeInt16LE(Math.round(clamped * 32767), j * 2);
      }
      fs.writeSync(fd, chunkBuf, 0, count * 2);
    }
  } finally {
    fs.closeSync(fd);
  }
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
  strictPNGRenderer?: boolean;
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
    originalVolume: rawOriginalVolume,
    smartDucking,
    duckingFloorRatio: rawDuckingFloorRatio,
    aspectFit,
    resolution,
    destination,
    layerPNGRenderer,
    subtitlePNGRenderer,
    strictPNGRenderer = false,
    dedupProfile = 'off',
    dedupSeed,
    softwareThreadLimit,
    onConcurrencyThrottle,
    signal,
    onProgress
  } = params;
  const originalVolume = Number.isFinite(rawOriginalVolume)
    ? Math.max(0, Math.min(4, rawOriginalVolume))
    : 1;
  const duckingFloorRatio = Number.isFinite(rawDuckingFloorRatio)
    ? Math.max(0, Math.min(1, rawDuckingFloorRatio))
    : 0.3;

  if (!fs.existsSync(videoItem.path)) {
    throw new Error(`底层视频不存在：${pathBasename(videoItem.path)}`);
  }
  if (isSameFilePath(videoItem.path, destination)) {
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

  assertWritableExportDir(destination);

  const sortedAll = [...layers]
    .filter((l) => isLayerVisibleOnVideo(l, videoItem))
    .map((l) => getEffectiveLayerForVideo(l, videoItem))
    .filter((l) => l.visible)
    .sort((a, b) => a.zIndex - b.zIndex);

  const missingLayerAssets: string[] = [];

  for (const rawLayer of sortedAll) {
    if (rawLayer.mediaPath && isSameFilePath(rawLayer.mediaPath, destination)) {
      throw new Error('不能覆盖特效图层源素材文件。请更换导出位置。');
    }
    if (rawLayer.audioPath && isSameFilePath(rawLayer.audioPath, destination)) {
      throw new Error('不能覆盖音效源素材文件。请更换导出位置。');
    }
    const rng = resolveLayerTimeRange(rawLayer, videoItem);
    if (rng.outOfBounds || rng.duration < 0.05) continue;

    // Pre-validate external media / custom audio existence so missing files abort clearly instead of exporting broken video (DESK-005)
    if (rawLayer.kind === 'media') {
      const mp = rawLayer.mediaPath?.trim() ?? '';
      if (!mp || !fs.existsSync(mp)) {
        const label = rawLayer.name?.trim() || (mp ? pathBasename(mp) : rawLayer.id);
        missingLayerAssets.push(`素材图层「${label}」（${mp ? pathBasename(mp) : '未指定文件'}）`);
      }
    } else if (rawLayer.kind === 'audio' && (rawLayer.audioVolume ?? 0.9) > 0.001) {
      const ap = rawLayer.audioPath?.trim() ?? '';
      if (ap && !fs.existsSync(ap)) {
        const label = rawLayer.name?.trim() || pathBasename(ap);
        missingLayerAssets.push(`音效图层「${label}」（${pathBasename(ap)}）`);
      }
    }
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

  if (missingLayerAssets.length > 0) {
    throw new Error(
      `导出已中止：以下可见特效图层引用的本地素材缺失或已被外部删除，请重新定位素材或隐藏对应图层后重试：\n- ${missingLayerAssets.join('\n- ')}`
    );
  }

  const tempDir = createTempWorkDir('dramacut-fxv2-');
  try {
    // 1. Mix 48kHz stereo audio in an isolated async scope so multi-hundred-MB Float32Array
    // buffers (baseMix/fxMix) become immediately GC-eligible before long FFmpeg encoding (QA-P1-15)
    const mixedWAV = path.join(tempDir, 'mixed_v2.wav');
    await (async () => {
      onProgress?.(0.06, '正在混音与计算智能人声闪避…');
      const sr = EFFECTS_SFX_SAMPLE_RATE;
      // Guard against OOM / 32-bit WAV overflow from corrupted or extreme durations (CHAOS-03, MEM-01)
      const MAX_AUDIO_MIX_DURATION_SEC = 1800; // 30 min ceiling (~1.38 GB peak for stereo Float32 base+fx mix)
      if (!Number.isFinite(totalDuration) || totalDuration <= 0 || totalDuration > MAX_AUDIO_MIX_DURATION_SEC) {
        throw new Error(
          `视频有效时长异常或超出单次特效混音上限（最多 ${Math.round(MAX_AUDIO_MIX_DURATION_SEC / 60)} 分钟），请分段导出。`
        );
      }
      const totalFrames = Math.max(1, Math.ceil(totalDuration * sr));
      const baseMix = new Float32Array(totalFrames * 2);
      const fxMix = new Float32Array(totalFrames * 2);
      const duckSpans: Array<{ start: number; end: number }> = [];

      const resolvedBaseAudioStream =
        originalVolume > 0.001 && videoItem.audioTrack != null
          ? await resolveValidAudioStreamIndex(videoItem.path, videoItem.audioTrack)
          : null;
      if (originalVolume > 0.001 && resolvedBaseAudioStream != null) {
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
              audioMap: `0:${resolvedBaseAudioStream}`,
              start: seg.start,
              sourceDuration: rawSegLen,
              duration: effSegLen,
              playbackRate: segRate,
              tempFile: path.join(tempDir, `base_seg_${i}.pcm`),
              signal,
              throwOnError: true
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
            duckSpans.push({
              start: entry.start,
              end: Math.min(entry.end, entry.start + (writeSamples / 2) / sr)
            });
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

      writeSoftLimitedWAV(baseMix, totalFrames, mixedWAV);
    })();

    // 2. Build FFmpeg multi-layer filtergraph
    onProgress?.(0.12, '正在准备多图层合成管线…');
    const inputArgs: string[] = ['-i', path.resolve(videoItem.path)];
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
    const untrimmedPtsReset = isSingleUntrimmed ? 'setpts=PTS-STARTPTS,' : '';
    if (aspectFit === '居中黑边') {
      filterSteps.push(
        `${mainSrcLabel}${untrimmedPtsReset}${buildSafeContainScaleFilter(width, height)},pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=${initialPixFmt}[v0]`
      );
    } else {
      filterSteps.push(
        `${mainSrcLabel}${untrimmedPtsReset}split=2[mbg][mfg];[mbg]${buildSafeCoverScaleFilter(blurW, blurH)},crop=${blurW}:${blurH},gblur=sigma=10,scale=${width}:${height},setsar=1[mbgb];[mfg]${buildSafeContainScaleFilter(width, height)},setsar=1[mfgs];[mbgb][mfgs]overlay=(W-w)/2:(H-h)/2,setsar=1,fps=30,format=${initialPixFmt}[v0]`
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
      const rawOpacity = Number.isFinite(l.opacity) ? l.opacity : 1;
      const opacity = Math.max(0.05, Math.min(1, rawOpacity));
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
            `[${curLabel}]split=2[${curLabel}_a][${curLabel}_b];[${curLabel}_b]crop=${bw}:${bh}:${bx}:${by},gblur=sigma=${sigma}:enable='${enableExpr}'${alphaMod}[${curLabel}_m];[${curLabel}_a][${curLabel}_m]overlay=x=${bx}:y=${by}:enable='${enableExpr}'[${nextLabel}]`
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
        const maxScaledW = Math.min(4096, width * 2);
        const maxScaledH = Math.min(4096, height * 2);
        const maskDynScale = motion.needsDynamicScale
          ? `,scale=w='min(${maxScaledW},max(4,trunc(${bw}*(${motion.scaleXRatioExpr})/2)*2))':h='min(${maxScaledH},max(4,trunc(${bh}*(${motion.scaleYRatioExpr})/2)*2))':eval=frame`
          : '';
        const maskDynOpacity = motion.needsDynamicOpacity
          ? `,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='clip(alpha(X,Y)*(${motion.opacityRatioExpr}),0,255)'`
          : '';
        const maxBx = Math.max(0, width - bw);
        const maxBy = Math.max(0, height - bh);
        const bxExpr = `clip((${motion.cxExpr})-${(bw / 2).toFixed(1)},0,${maxBx})`;
        const byExpr = `clip((${motion.cyExpr})-${(bh / 2).toFixed(1)},0,${maxBy})`;
        const ovXExpr = motion.needsDynamicScale
          ? `clip((${motion.cxExpr})-overlay_w/2,0,max(0,main_w-overlay_w))`
          : bxExpr;
        const ovYExpr = motion.needsDynamicScale
          ? `clip((${motion.cyExpr})-overlay_h/2,0,max(0,main_h-overlay_h))`
          : byExpr;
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
            `color=c=${hex}:s=${bw}x${bh}:r=30:d=${totalDuration.toFixed(3)},format=rgba,colorchannelmixer=aa=${opacity.toFixed(3)}${maskDynOpacity}${fadeSuffix}${maskDynScale}[${curLabel}_m];[${curLabel}][${curLabel}_m]overlay=x='${ovXExpr}':y='${ovYExpr}':shortest=1:enable='${enableExpr}'[${nextLabel}]`
          );
        } else if (style === 'blur') {
          const sigma = Math.max(2, Math.min(36, Math.round(l.maskIntensity ?? 14)));
          filterSteps.push(
            `[${curLabel}]split=2[${curLabel}_a][${curLabel}_b];[${curLabel}_b]crop=w=${bw}:h=${bh}:x='${bxExpr}':y='${byExpr}',gblur=sigma=${sigma}:enable='${enableExpr}',format=rgba${opacity < 0.99 ? `,colorchannelmixer=aa=${opacity.toFixed(3)}` : ''}${maskDynOpacity}${fadeSuffix}${maskDynScale}[${curLabel}_m];[${curLabel}_a][${curLabel}_m]overlay=x='${ovXExpr}':y='${ovYExpr}':enable='${enableExpr}'[${nextLabel}]`
          );
        } else {
          const block = Math.max(4, Math.min(40, Math.round(l.maskIntensity ?? 14)));
          const sw = Math.max(2, Math.floor(bw / block));
          const sh = Math.max(2, Math.floor(bh / block));
          filterSteps.push(
            `[${curLabel}]split=2[${curLabel}_a][${curLabel}_b];[${curLabel}_b]crop=w=${bw}:h=${bh}:x='${bxExpr}':y='${byExpr}',scale=${sw}:${sh}:flags=neighbor,scale=${bw}:${bh}:flags=neighbor,format=rgba${opacity < 0.99 ? `,colorchannelmixer=aa=${opacity.toFixed(3)}` : ''}${maskDynOpacity}${fadeSuffix}${maskDynScale}[${curLabel}_m];[${curLabel}_a][${curLabel}_m]overlay=x='${ovXExpr}':y='${ovYExpr}':enable='${enableExpr}'[${nextLabel}]`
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
      const CHUNK_SIZE = 100;
      for (const grp of coverGroups.values()) {
        const { x: bx, y: by, width: bw, height: bh } = grp.rect;
        if (bw < 4 || bh < 4) continue;
        // Merge overlapping/adjacent subtitle spans first so 1,000 continuous cues collapse into minimal spans (BUG-051)
        const sortedSpans = [...grp.spans].sort((a, b) => a.start - b.start);
        const mergedSpans: Array<{ start: number; end: number }> = [];
        for (const sp of sortedSpans) {
          const prev = mergedSpans[mergedSpans.length - 1];
          if (prev && sp.start <= prev.end + 0.05) {
            prev.end = Math.max(prev.end, sp.end);
          } else {
            mergedSpans.push({ start: sp.start, end: sp.end });
          }
        }
        for (let off = 0; off < mergedSpans.length; off += CHUNK_SIZE) {
          const chunk = mergedSpans.slice(off, off + CHUNK_SIZE);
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
            // Gate gblur itself with :enable so FFmpeg never computes Gaussian blur on inactive frames (BUG-051)
            filterSteps.push(
              `[${curLabel}]split=2[${curLabel}_ca][${curLabel}_cb];[${curLabel}_cb]crop=${bw}:${bh}:${bx}:${by},gblur=sigma=${sigma}:enable='${enableExpr}'${alphaStep}[${curLabel}_cm];[${curLabel}_ca][${curLabel}_cm]overlay=x=${bx}:y=${by}:enable='${enableExpr}'[${nextLabel}]`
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
      const rawOpacity = Number.isFinite(l.opacity) ? l.opacity : 1;
      const opacity = Math.max(0.05, Math.min(1, rawOpacity));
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
            const detail = (err as Error)?.message || String(err);
            throw new Error(`文字/横幅图层「${l.name || l.id}」离屏渲染失败：${detail}`);
          }
          if (strictPNGRenderer && (!pngBytes || pngBytes.byteLength === 0)) {
            throw new Error(
              `文字/横幅图层「${l.name || l.id}」离屏渲染返回空图像，已中止导出以避免生成纯色废片。`
            );
          }
        }
        const safeLayerFileId = sanitizeLayerIdForFilename(l.id, stepIdx).slice(0, 16);
        const pngPath = path.join(tempDir, `layer_${stepIdx}_${safeLayerFileId}.png`);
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

        const maxScaledW = Math.min(4096, width * 2);
        const maxScaledH = Math.min(4096, height * 2);
        if (useTransform) {
          const centeredRect = resolveLayerPixelRect(renderLayerForPNG, width, height);
          const layerScaleMult = Math.max(0.2, Math.min(5, Number.isFinite(l.scale) ? l.scale : 1));
          const padX = Math.round(Math.max(32, width * 0.08));
          const explicitLineCount =
            l.kind === 'text' ? Math.max(1, String(l.text ?? '').split(/\r?\n/).length) : 1;
          const approxWrappedLines =
            l.kind === 'text'
              ? Math.max(
                  explicitLineCount,
                  Math.ceil(String(l.text ?? '').length / Math.max(6, Math.floor((centeredRect.width || width * 0.8) / Math.max(12, ((l.fontSize ?? 42) / 1080) * width * 0.75))))
                )
              : 1;
          const lineHFactor = Math.max(1.0, Math.min(2.4, Number(l.lineHeight) || 1.32));
          // Account for layer.scale when sizing the animated text crop box so enlarged text is never clipped (QA-P2-13)
          const minTextHalfH =
            l.kind === 'text'
              ? Math.round(
                  ((l.fontSize ?? 42) / 1080) *
                    width *
                    layerScaleMult *
                    Math.max(4.0, (approxWrappedLines * lineHFactor) / 2 + 1.5)
                )
              : 0;
          const padY = Math.round(Math.max(36, width * 0.08));
          const halfW = Math.min(
            Math.floor(width / 2),
            Math.ceil((centeredRect.width / 2) * Math.max(1, layerScaleMult) + padX)
          );
          const halfH = Math.min(
            Math.floor(height / 2),
            Math.ceil(Math.max((centeredRect.height / 2) * Math.max(1, layerScaleMult), minTextHalfH) + padY)
          );
          const sw = Math.max(4, Math.floor((halfW * 2) / 2) * 2);
          const sh = Math.max(4, Math.floor((halfH * 2) / 2) * 2);
          const sx = Math.max(0, Math.floor((width - sw) / 2));
          const sy = Math.max(0, Math.floor((height - sh) / 2));
          ovChain.push(`crop=${sw}:${sh}:${sx}:${sy}`);
          // Always apply geq opacity & fade BEFORE scale:eval=frame so geq never sees frame-size changes (BUG-021 SIGSEGV fix)
          if (motion.needsDynamicOpacity) {
            ovChain.push(
              `geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='clip(alpha(X,Y)*(${motion.opacityRatioExpr}),0,255)'`
            );
          }
          if (fadeIn > 0) {
            ovChain.push(`fade=t=in:st=${t0.toFixed(3)}:d=${fadeIn.toFixed(3)}:alpha=1`);
          }
          if (fadeOut > 0) {
            const outStart = Math.max(t0, t1 - fadeOut);
            ovChain.push(`fade=t=out:st=${outStart.toFixed(3)}:d=${fadeOut.toFixed(3)}:alpha=1`);
          }
          if (motion.needsDynamicScale) {
            ovChain.push(
              `scale=w='min(${maxScaledW},max(4,trunc(${sw}*(${motion.scaleXRatioExpr})/2)*2))':h='min(${maxScaledH},max(4,trunc(${sh}*(${motion.scaleYRatioExpr})/2)*2))':eval=frame`
            );
          }
        } else {
          if (fadeIn > 0) {
            ovChain.push(`fade=t=in:st=${t0.toFixed(3)}:d=${fadeIn.toFixed(3)}:alpha=1`);
          }
          if (fadeOut > 0) {
            const outStart = Math.max(t0, t1 - fadeOut);
            ovChain.push(`fade=t=out:st=${outStart.toFixed(3)}:d=${fadeOut.toFixed(3)}:alpha=1`);
          }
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

        // Fit media preserving its native aspect ratio with single-rounded center alignment
        const contentRect = resolveLayerContentPixelRect(l, width, height);
        const drawW = Math.max(2, Math.round(contentRect.width / 2) * 2);
        const drawH = Math.max(2, Math.round(contentRect.height / 2) * 2);
        const contentCx = contentRect.x + contentRect.width / 2;
        const contentCy = contentRect.y + contentRect.height / 2;
        const posX = Math.round(contentCx - drawW / 2);
        const posY = Math.round(contentCy - drawH / 2);

        const maxScaledW = Math.min(4096, width * 2);
        const maxScaledH = Math.min(4096, height * 2);
        const dynScaleStep =
          motion.animated && motion.needsDynamicScale
            ? `,scale=w='min(${maxScaledW},max(4,trunc(${drawW}*(${motion.scaleXRatioExpr})/2)*2))':h='min(${maxScaledH},max(4,trunc(${drawH}*(${motion.scaleYRatioExpr})/2)*2))':eval=frame`
            : '';
        const dynOpacityStep =
          motion.animated && motion.needsDynamicOpacity
            ? `,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='clip(alpha(X,Y)*(${motion.opacityRatioExpr}),0,255)'`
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
        const alphaFadeSuffix =
          dynOpacityStep + (alphaFadeSteps.length > 0 ? `,${alphaFadeSteps.join(',')}` : '');
        const dynRgbOpacityStep =
          motion.animated && motion.needsDynamicOpacity
            ? `,geq=r='clip(r(X,Y)*(${motion.opacityRatioExpr}),0,255)':g='clip(g(X,Y)*(${motion.opacityRatioExpr}),0,255)':b='clip(b(X,Y)*(${motion.opacityRatioExpr}),0,255)'`
            : '';
        const rgbFadeSteps: string[] = [];
        if (motion.fadeInDur > 0) {
          rgbFadeSteps.push(`fade=t=in:st=${t0.toFixed(3)}:d=${motion.fadeInDur.toFixed(3)}`);
        }
        if (motion.fadeOutDur > 0) {
          rgbFadeSteps.push(
            `fade=t=out:st=${Math.max(t0, t1 - motion.fadeOutDur).toFixed(3)}:d=${motion.fadeOutDur.toFixed(3)}`
          );
        }
        const rgbFadeSuffix =
          dynRgbOpacityStep + (rgbFadeSteps.length > 0 ? `,${rgbFadeSteps.join(',')}` : '');
        const ovPosArgs = motion.animated
          ? `x='(${motion.cxExpr})-overlay_w/2':y='(${motion.cyExpr})-overlay_h/2'`
          : `x=${posX}:y=${posY}`;

        const resolvedLayerMediaPath = path.resolve(l.mediaPath);
        if (l.mediaKind === 'image') {
          const imgMagic = validateImageMagicBytes(resolvedLayerMediaPath);
          if (!imgMagic.valid) {
            throw new Error(
              `图片图层「${l.name || pathBasename(resolvedLayerMediaPath)}」校验失败：${imgMagic.reason}`
            );
          }
          // Verify FFprobe positive dimensions + single-frame strict decode before feeding `-loop 1` to FFmpeg (BUG-001)
          try {
            const probeRes = await runTool(
              'ffprobe',
              [
                '-v',
                'error',
                '-select_streams',
                'v:0',
                '-show_entries',
                'stream=width,height',
                '-of',
                'csv=p=0',
                '-i',
                resolvedLayerMediaPath
              ],
              { signal, timeoutMs: 8000 }
            );
            const parts = probeRes.stdout
              .toString('utf8')
              .trim()
              .split(/[,\s]+/)
              .map((v) => Number.parseInt(v, 10));
            if (
              probeRes.status !== 0 ||
              parts.length < 2 ||
              !Number.isFinite(parts[0]) ||
              !Number.isFinite(parts[1]) ||
              parts[0] <= 0 ||
              parts[1] <= 0
            ) {
              throw new Error('图片解码失败或像素尺寸无效');
            }
            const decodeCheck = await runTool(
              'ffmpeg',
              ['-v', 'error', '-xerror', '-i', resolvedLayerMediaPath, '-frames:v', '1', '-f', 'null', '-'],
              { signal, timeoutMs: 8000 }
            );
            if (decodeCheck.status !== 0) {
              throw new Error('图片像素数据损坏，单帧解码校验未通过');
            }
          } catch (err) {
            if ((err as Error)?.name === 'AbortError' || signal?.aborted) throw err;
            throw new Error(
              `图片图层「${l.name || pathBasename(resolvedLayerMediaPath)}」已损坏或无法解码，已中止导出。`
            );
          }
          // Avoid image2-only `-loop 1` which fails on .gif / .heic / animated .webp with "Option loop not found" (QA-P0-03).
          // Use `-ignore_loop 0` for GIFs and filter-level frame looping/padding (`tpad` / `loop`) universally.
          const imgExt = path.extname(resolvedLayerMediaPath).slice(1).toLowerCase();
          const isGifImage = imgExt === 'gif';
          if (isGifImage) {
            inputArgs.push('-ignore_loop', '0', '-i', resolvedLayerMediaPath);
          } else {
            inputArgs.push('-i', resolvedLayerMediaPath);
          }
          const imgLoopStep = isGifImage
            ? 'tpad=stop_mode=clone:stop=-1,fps=30'
            : 'tpad=stop_mode=clone:stop=-1,fps=30';
          // Place alphaFadeSuffix (geq + fade) BEFORE dynScaleStep (scale:eval=frame) to avoid FFmpeg SIGSEGV (BUG-021)
          filterSteps.push(
            `[${inIdx}:v]scale=${drawW}:${drawH}:flags=lanczos,format=rgba,${imgLoopStep},colorchannelmixer=aa=${opacity.toFixed(3)}${alphaFadeSuffix}${dynScaleStep}[${curLabel}_ov];[${curLabel}][${curLabel}_ov]overlay=${ovPosArgs}:shortest=1:enable='${enableExpr}'[${nextLabel}]`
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

        // Video media overlay — ensure libvpx/libvpx-vp9 is selected for VP8/VP9 alpha WebM/MKV
        let videoDecoderArgs: string[] = [];
        const mediaExtLower = path.extname(l.mediaPath).toLowerCase();
        let codecLower = (l.mediaCodecName || '').toLowerCase();
        let mediaHasAlpha = Boolean(l.mediaHasAlpha);
        if ((mediaExtLower === '.webm' || mediaExtLower === '.mkv') && (!codecLower || !mediaHasAlpha)) {
          try {
            const inspected = await inspectEffectOverlay(l.mediaPath, signal);
            if (!codecLower) codecLower = inspected.codecName.toLowerCase();
            mediaHasAlpha = mediaHasAlpha || inspected.hasAlpha;
          } catch (err) {
            if ((err as Error)?.name === 'AbortError' || signal?.aborted) throw err;
            // Fall back to metadata stored on layer
          }
        }
        if ((mediaHasAlpha || mediaExtLower === '.webm') && (codecLower === 'vp8' || codecLower === 'vp9')) {
          videoDecoderArgs = ['-c:v', codecLower === 'vp8' ? 'libvpx' : 'libvpx-vp9'];
        }

        if (!isLoop) {
          inputArgs.push(
            ...videoDecoderArgs,
            '-ss',
            trimStart.toFixed(3),
            '-t',
            Math.min(clipLen, entry.duration * rate).toFixed(3),
            '-i',
            resolvedLayerMediaPath
          );
        } else {
          const isTrimmed = trimStart > 0.02 || trimEnd < rawDur - 0.02;
          if (!isTrimmed) {
            inputArgs.push(...videoDecoderArgs, '-stream_loop', '-1', '-i', resolvedLayerMediaPath);
          } else {
            if (/[\r\n]/.test(l.mediaPath)) {
              throw new Error(`特效素材路径包含非法换行符，无法安全拼接：${pathBasename(l.mediaPath)}`);
            }
            const repeats = Math.min(
              2000,
              Math.max(1, Math.ceil((entry.duration * rate) / Math.max(0.1, clipLen)) + 1)
            );
            const concatPath = path.join(tempDir, `loop_ov_${stepIdx}.txt`);
            // Only rewrite backslashes on Windows; POSIX filenames may legitimately contain literal `\` (BUG-021)
            const normalizedMediaPath =
              process.platform === 'win32'
                ? resolvedLayerMediaPath.replace(/\\/g, '/')
                : resolvedLayerMediaPath;
            const escaped = normalizedMediaPath.replace(/'/g, `'\\''`);
            const lines = ['ffconcat version 1.0'];
            for (let r = 0; r < repeats; r++) {
              lines.push(`file '${escaped}'`);
              lines.push(`inpoint ${trimStart.toFixed(3)}`);
              lines.push(`outpoint ${trimEnd.toFixed(3)}`);
            }
            fs.writeFileSync(concatPath, lines.join('\n'), 'utf8');
            inputArgs.push(...videoDecoderArgs, '-f', 'concat', '-safe', '0', '-i', concatPath);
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
            `color=c=black:s=${width}x${height}:r=30:d=${totalDuration.toFixed(3)},format=gbrp[${curLabel}_blk];[${inIdx}:V:0]${speedPrefix}fps=30,scale=${drawW}:${drawH}:flags=lanczos,format=rgb24,lutrgb=r='${lutExpr}':g='${lutExpr}':b='${lutExpr}',${shiftExpr}format=gbrp${rgbFadeSuffix}${dynScaleStep},setsar=1[${curLabel}_ov];[${curLabel}_blk][${curLabel}_ov]overlay=${ovPosArgs}:format=gbrp:eof_action=pass:shortest=0,format=gbrp[${curLabel}_ovc];[${curLabel}]format=gbrp[${curLabel}_bg];[${curLabel}_bg][${curLabel}_ovc]blend=all_mode=screen:shortest=1:enable='${enableExpr}',format=rgba[${nextLabel}]`
          );
        } else if (blendMode === '绿幕抠像') {
          const sim = Math.max(0.08, Math.min(0.65, l.chromaSimilarity ?? 0.3)).toFixed(3);
          const cb = Math.max(0.02, Math.min(0.35, l.chromaBlend ?? 0.1)).toFixed(3);
          filterSteps.push(
            `[${inIdx}:V:0]${speedPrefix}fps=30,scale=${drawW}:${drawH}:flags=lanczos,format=rgba,chromakey=color=0x00FF00:similarity=${sim}:blend=${cb},despill=type=green:mix=0.45,colorchannelmixer=aa=${opacity.toFixed(3)},${shiftExpr}setsar=1${alphaFadeSuffix}${dynScaleStep}[${curLabel}_ov];[${curLabel}][${curLabel}_ov]overlay=${ovPosArgs}:eof_action=pass:shortest=0:enable='${enableExpr}'[${nextLabel}]`
          );
        } else {
          filterSteps.push(
            `[${inIdx}:V:0]${speedPrefix}fps=30,scale=${drawW}:${drawH}:flags=lanczos,format=rgba,colorchannelmixer=aa=${opacity.toFixed(3)},${shiftExpr}setsar=1${alphaFadeSuffix}${dynScaleStep}[${curLabel}_ov];[${curLabel}][${curLabel}_ov]overlay=${ovPosArgs}:eof_action=pass:shortest=0:enable='${enableExpr}'[${nextLabel}]`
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
        // Compute a compact vertical subtitle band across all active cues so offscreen PNGs transfer ~75% fewer pixels (BUG-051)
        const cueSegs = concatSegs.filter((s) => s.kind === 'cue' && s.cue);
        let minYPct = 100;
        let maxYPct = 0;
        for (const s of cueSegs) {
          // Use Number.isFinite instead of `|| 82` so top-aligned y=0 subtitles are NOT cropped out (CHAOS-12)
          const rawY = Number(s.cue!.yOverride ?? subCfg.y);
          const yp = Math.max(0, Math.min(100, Number.isFinite(rawY) ? rawY : 82));
          if (yp < minYPct) minYPct = yp;
          if (yp > maxYPct) maxYPct = yp;
        }
        const fontPx = Math.max(18, Math.round((subCfg.fontSize / 1080) * width));
        const padPx = Math.max(Math.round(height * 0.16), Math.round(fontPx * 6));
        const rawBandTop = Math.max(0, Math.floor((minYPct / 100) * height - padPx));
        const rawBandBot = Math.min(height, Math.ceil((maxYPct / 100) * height + padPx));
        const bandY = Math.floor(rawBandTop / 2) * 2;
        const bandH = Math.min(height - bandY, Math.max(64, Math.ceil((rawBandBot - bandY) / 2) * 2));
        const requestedCropBand =
          bandH > 0 && bandH <= Math.floor(height * 0.85) ? { y: bandY, height: bandH } : undefined;

        const emptyPNGName = 'sub_empty.png';
        const emptyPNGPath = path.join(tempDir, emptyPNGName);
        let detectedSubHeight: number | null = null;

        const concatLines: string[] = ['ffconcat version 1.0'];
        let lastFileName = emptyPNGName;
        let cueFileIdx = 0;
        const renderedCueCache = new Map<string, string>();
        // Track exact cumulative cursor so sub-20ms subtitle gaps (e.g. 15–19ms) never inflate to 20ms and cause cumulative drift (QA-P2-13)
        let rawCursorSec = 0;
        let emittedCursorSec = 0;

        for (const seg of concatSegs) {
          if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
          const segDurRaw = Number.isFinite(seg.duration) && seg.duration > 0 ? seg.duration : 0;
          rawCursorSec += segDurRaw;
          const exactRemaining = rawCursorSec - emittedCursorSec;
          if (exactRemaining < 0.001) continue;
          let frameName = emptyPNGName;
          if (seg.kind === 'cue' && seg.cue) {
            const cueCacheKey = JSON.stringify([
              seg.cue.text,
              seg.cue.translation,
              seg.cue.coverOriginal,
              seg.cue.coverBox ?? null,
              seg.cue.yOverride ?? null
            ]);
            const cachedName = renderedCueCache.get(cueCacheKey);
            if (cachedName) {
              frameName = cachedName;
            } else {
              let pngBytes: Uint8Array | null = null;
              if (subtitlePNGRenderer) {
                try {
                  pngBytes = await subtitlePNGRenderer({
                    width,
                    height,
                    cue: seg.cue,
                    config: subCfg,
                    cropBand: requestedCropBand,
                    signal
                  });
                } catch (err) {
                  if ((err as Error)?.name === 'AbortError' || signal?.aborted) throw err;
                  const detail = (err as Error)?.message || String(err);
                  throw new Error(`字幕图层离屏渲染失败：${detail}`);
                }
                if (strictPNGRenderer && (!pngBytes || pngBytes.byteLength === 0)) {
                  throw new Error(
                    '字幕图层离屏渲染返回空图像，已中止导出以避免生成纯色空白字幕块。'
                  );
                }
              }
              frameName = `sub_cue_${cueFileIdx++}.png`;
              const frameFile = path.join(tempDir, frameName);
              if (pngBytes && pngBytes.byteLength > 0) {
                if (
                  detectedSubHeight === null &&
                  pngBytes.byteLength >= 24 &&
                  pngBytes[0] === 0x89 &&
                  pngBytes[1] === 0x50
                ) {
                  const dv = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
                  detectedSubHeight = dv.getUint32(20, false);
                }
                await fs.promises.writeFile(frameFile, pngBytes);
              } else {
                const fallbackPng = renderSoftwareFallbackSubtitlePNG(width, height, seg.cue, subCfg);
                if (detectedSubHeight === null) detectedSubHeight = height;
                await fs.promises.writeFile(frameFile, fallbackPng);
              }
              renderedCueCache.set(cueCacheKey, frameName);
            }
          }
          const emitDur = Math.max(0.001, Number(exactRemaining.toFixed(3)));
          concatLines.push(`file '${frameName}'`);
          concatLines.push(`duration ${emitDur.toFixed(3)}`);
          emittedCursorSec += emitDur;
          lastFileName = frameName;
        }
        // Write empty transparent PNG matching actual rendered height (cropped band or full frame)
        const useCroppedBand =
          Boolean(requestedCropBand) && detectedSubHeight === requestedCropBand!.height;
        const emptyH = useCroppedBand ? requestedCropBand!.height : height;
        const overlayY = useCroppedBand ? requestedCropBand!.y : 0;
        fs.writeFileSync(emptyPNGPath, encodeRGBAToPNG(width, emptyH, new Uint8Array(width * emptyH * 4)));

        // ffconcat requires repeating the final file without a duration line
        concatLines.push(`file '${lastFileName}'`);

        const concatTxtPath = path.join(tempDir, 'subs_concat.txt');
        fs.writeFileSync(concatTxtPath, concatLines.join('\n'), 'utf8');

        const subInIdx = nextInputIdx++;
        inputArgs.push('-f', 'concat', '-safe', '1', '-i', concatTxtPath);
        const nextLabel = `v${++stepIdx}`;
        filterSteps.push(
          `[${subInIdx}:v]fps=30,format=rgba[${curLabel}_sub];[${curLabel}][${curLabel}_sub]overlay=0:${overlayY}:eof_action=pass:shortest=0[${nextLabel}]`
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

    const filterScriptPath = path.join(tempDir, 'filter_complex.txt');
    fs.writeFileSync(filterScriptPath, filterSteps.join(';\n'), 'utf8');

    fs.mkdirSync(path.dirname(destination), { recursive: true });
    // Keep staging filename short (16 chars vs 41-char UUID) to avoid Windows MAX_PATH overflow (BUG-076 / DESK-006)
    const staging = makeCompactStagingPath(destination);
    const unregisterStaging = registerActiveExportStaging(staging);
    const hwArgs = await getPreferredHardwareVideoArgs();
    const filterScriptFlag = await getFFmpegFilterComplexScriptFlag();

    const encode = async (useHardware: boolean) => {
      const baseVideoArgs =
        useHardware && hwArgs ? hwArgs : softwareVideoArgs(true, softwareThreadLimit);
      const videoArgs = applyDedupQualityJitter(baseVideoArgs, dedupRecipe);
      await runFFmpeg(
        [
          '-y',
          ...inputArgs,
          filterScriptFlag,
          filterScriptPath,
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
        try {
          fs.rmSync(staging, { force: true });
        } catch {
          // ignore locked staging file on fallback
        }
        if (hwArgs && shouldFallbackFromHardwareError(err)) {
          if (isNVENCConcurrencyError(err)) {
            onConcurrencyThrottle?.();
            await encode(false);
          } else {
            await encode(false);
            invalidateHardwareEncoderCache(getCachedHardwareEncoderName());
          }
        } else {
          throw err;
        }
      }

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
