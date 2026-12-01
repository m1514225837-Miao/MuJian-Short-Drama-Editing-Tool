import type { DedupProfile } from './types';

export interface DedupRecipe {
  profile: DedupProfile;
  seed: string;
  enabled: boolean;
  /** Slight zoom-in crop factor (>= 1.0, e.g. 1.018 means 1.8% crop zoom). */
  zoomFactor: number;
  /** Crop anchor offset in [-0.35, +0.35] relative to available margin. */
  cropOffsetX: number;
  cropOffsetY: number;
  /** FFmpeg eq filter adjustments */
  brightness: number; // [-0.03, 0.03]
  contrast: number; // [0.97, 1.03]
  saturation: number; // [0.96, 1.04]
  /** Subtle unsharp luma amount (0 = disabled) */
  unsharpAmount: number;
  /** Subtle temporal grain strength for strong mode (0 = disabled, 2..4 = subtle) */
  temporalNoiseStrength: number;
  /** Subtle translucent edge frame border px (0 = disabled, 2..4 = strong mode) */
  borderPx: number;
  /** Synchronized A/V micro speed multiplier (1.0 in off/light, ~0.98..1.02 in medium/strong) */
  speedFactor: number;
  /** Subtle audio gain perturbation in dB */
  audioGainDB: number;
  /** Subtle formant/pitch ratio (1.0 = disabled) */
  pitchRatio: number;
  /** Subtle 1kHz EQ tilt in dB (0 = disabled) */
  eqMidGainDB: number;
  /** Ultra-low noise floor in dBFS (null = disabled, e.g. -52..-45 dBFS) */
  noiseFloorDB: number | null;
  /** Optional subtle head/tail frame trim in Stitch (at 30fps, 1 frame ~= 33ms) */
  trimHeadFrames: number;
  trimTailFrames: number;
  /** Small quality parameter jitter (-1, 0, +1) to diversify output bitstreams & MD5 */
  qualityDelta: number;
}

export function normalizeDedupProfile(raw: unknown): DedupProfile {
  if (raw === 'light' || raw === 'medium' || raw === 'strong') return raw;
  return 'off';
}

export function hashSeed32(seed: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h || 0x9e3779b9;
}

export function createSeededRng(seed: string): () => number {
  let state = hashSeed32(seed);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randRange(rng: () => number, min: number, max: number): number {
  return min + rng() * (max - min);
}

function randSignedRange(rng: () => number, minMag: number, maxMag: number): number {
  const sign = rng() < 0.5 ? -1 : 1;
  return sign * randRange(rng, minMag, maxMag);
}

function round(val: number, digits = 4): number {
  const p = 10 ** digits;
  return Math.round(val * p) / p;
}

/**
 * Deterministically builds a human-imperceptible visual + audio deduplication recipe
 * for a given profile and per-output seed.
 */
export function generateDedupRecipe(profile: DedupProfile, seed: string): DedupRecipe {
  const normProfile = normalizeDedupProfile(profile);
  if (normProfile === 'off') {
    return {
      profile: 'off',
      seed,
      enabled: false,
      zoomFactor: 1,
      cropOffsetX: 0,
      cropOffsetY: 0,
      brightness: 0,
      contrast: 1,
      saturation: 1,
      unsharpAmount: 0,
      temporalNoiseStrength: 0,
      borderPx: 0,
      speedFactor: 1,
      audioGainDB: 0,
      pitchRatio: 1,
      eqMidGainDB: 0,
      noiseFloorDB: null,
      trimHeadFrames: 0,
      trimTailFrames: 0,
      qualityDelta: 0
    };
  }

  const rng = createSeededRng(`${normProfile}|${seed}`);

  if (normProfile === 'light') {
    return {
      profile: 'light',
      seed,
      enabled: true,
      zoomFactor: round(randRange(rng, 1.01, 1.024), 4),
      cropOffsetX: round(randRange(rng, -0.35, 0.35), 3),
      cropOffsetY: round(randRange(rng, -0.35, 0.35), 3),
      brightness: round(randSignedRange(rng, 0.004, 0.014), 4),
      contrast: round(1 + randSignedRange(rng, 0.004, 0.015), 4),
      saturation: round(1 + randSignedRange(rng, 0.005, 0.018), 4),
      unsharpAmount: 0,
      temporalNoiseStrength: 0,
      borderPx: 0,
      speedFactor: 1,
      audioGainDB: round(randSignedRange(rng, 0.15, 0.45), 2),
      pitchRatio: 1,
      eqMidGainDB: 0,
      noiseFloorDB: round(randRange(rng, -54, -50), 1),
      trimHeadFrames: Math.floor(randRange(rng, 0, 2)), // 0 or 1
      trimTailFrames: Math.floor(randRange(rng, 0, 2)),
      qualityDelta: Math.floor(randRange(rng, 0, 3)) - 1 // -1, 0, +1
    };
  }

  if (normProfile === 'medium') {
    return {
      profile: 'medium',
      seed,
      enabled: true,
      zoomFactor: round(randRange(rng, 1.016, 1.032), 4),
      cropOffsetX: round(randRange(rng, -0.4, 0.4), 3),
      cropOffsetY: round(randRange(rng, -0.4, 0.4), 3),
      brightness: round(randSignedRange(rng, 0.008, 0.022), 4),
      contrast: round(1 + randSignedRange(rng, 0.008, 0.022), 4),
      saturation: round(1 + randSignedRange(rng, 0.008, 0.025), 4),
      unsharpAmount: round(randRange(rng, 0.14, 0.32), 3),
      temporalNoiseStrength: 0,
      borderPx: 0,
      speedFactor: round(1 + randSignedRange(rng, 0.006, 0.015), 4),
      audioGainDB: round(randSignedRange(rng, 0.2, 0.6), 2),
      pitchRatio: round(1 + randSignedRange(rng, 0.005, 0.012), 4),
      eqMidGainDB: 0,
      noiseFloorDB: round(randRange(rng, -50, -46), 1),
      trimHeadFrames: Math.floor(randRange(rng, 1, 3)), // 1 or 2
      trimTailFrames: Math.floor(randRange(rng, 1, 3)),
      qualityDelta: Math.floor(randRange(rng, 0, 3)) - 1
    };
  }

  // 'strong'
  return {
    profile: 'strong',
    seed,
    enabled: true,
    zoomFactor: round(randRange(rng, 1.022, 1.04), 4),
    cropOffsetX: round(randRange(rng, -0.42, 0.42), 3),
    cropOffsetY: round(randRange(rng, -0.42, 0.42), 3),
    brightness: round(randSignedRange(rng, 0.01, 0.028), 4),
    contrast: round(1 + randSignedRange(rng, 0.01, 0.028), 4),
    saturation: round(1 + randSignedRange(rng, 0.01, 0.032), 4),
    unsharpAmount: round(randRange(rng, 0.22, 0.42), 3),
    temporalNoiseStrength: Math.round(randRange(rng, 2, 4)),
    borderPx: Math.round(randRange(rng, 2, 4)),
    speedFactor: round(1 + randSignedRange(rng, 0.008, 0.02), 4),
    audioGainDB: round(randSignedRange(rng, 0.25, 0.75), 2),
    pitchRatio: round(1 + randSignedRange(rng, 0.007, 0.016), 4),
    eqMidGainDB: round(randSignedRange(rng, 0.5, 1.3), 2),
    noiseFloorDB: round(randRange(rng, -48, -44), 1),
    trimHeadFrames: Math.floor(randRange(rng, 1, 4)), // 1..3
    trimTailFrames: Math.floor(randRange(rng, 1, 4)),
    qualityDelta: Math.floor(randRange(rng, 0, 3)) - 1
  };
}

/**
 * Builds an FFmpeg video filter chain applied ONLY to the base video frame (already scaled to width x height),
 * preserving crispness of overlaid text, dynamic banners, and subtitles composited afterwards.
 */
export function buildDedupBaseVideoFilter(
  recipe: DedupRecipe,
  width: number,
  height: number,
  options?: { includeSpeed?: boolean }
): string {
  if (!recipe.enabled) return '';
  const parts: string[] = [];

  if (options?.includeSpeed && Math.abs(recipe.speedFactor - 1) >= 0.001) {
    parts.push(`setpts=(PTS-STARTPTS)/${recipe.speedFactor.toFixed(4)}`);
  }

  if (recipe.zoomFactor > 1.001) {
    const zw = Math.max(width + 2, Math.round((width * recipe.zoomFactor) / 2) * 2);
    const zh = Math.max(height + 2, Math.round((height * recipe.zoomFactor) / 2) * 2);
    const marginX = Math.max(0, zw - width);
    const marginY = Math.max(0, zh - height);
    const cx = Math.max(
      0,
      Math.min(marginX, Math.round(marginX * (0.5 + recipe.cropOffsetX * 0.5)))
    );
    const cy = Math.max(
      0,
      Math.min(marginY, Math.round(marginY * (0.5 + recipe.cropOffsetY * 0.5)))
    );
    parts.push(`scale=${zw}:${zh}:flags=lanczos`, `crop=${width}:${height}:${cx}:${cy}`);
  }

  if (
    Math.abs(recipe.brightness) >= 0.001 ||
    Math.abs(recipe.contrast - 1) >= 0.001 ||
    Math.abs(recipe.saturation - 1) >= 0.001
  ) {
    parts.push(
      `eq=brightness=${recipe.brightness.toFixed(4)}:contrast=${recipe.contrast.toFixed(4)}:saturation=${recipe.saturation.toFixed(4)}`
    );
  }

  if (recipe.unsharpAmount > 0.02) {
    parts.push(`unsharp=3:3:${recipe.unsharpAmount.toFixed(3)}:3:3:0.0`);
  }

  if (recipe.temporalNoiseStrength > 0) {
    parts.push(`noise=alls=${recipe.temporalNoiseStrength}:allf=t`);
  }

  if (recipe.borderPx > 0) {
    parts.push(`drawbox=x=0:y=0:w=iw:h=ih:color=0x0A0E17@0.18:t=${recipe.borderPx}`);
  }

  return parts.join(',');
}

/**
 * Builds an FFmpeg audio filter snippet (without leading/trailing commas) for Stitch or direct FFmpeg audio chains.
 */
export function buildDedupAudioFilter(
  recipe: DedupRecipe,
  options?: { sampleRate?: number; includeSpeed?: boolean }
): string {
  if (!recipe.enabled) return '';
  const sr = options?.sampleRate ?? 48000;
  const parts: string[] = [];

  if (Math.abs(recipe.audioGainDB) >= 0.05) {
    parts.push(`volume=${recipe.audioGainDB.toFixed(2)}dB`);
  }

  const effectiveSpeed = options?.includeSpeed ? recipe.speedFactor : 1;
  const pitch = recipe.pitchRatio;
  if (Math.abs(pitch - 1) >= 0.001) {
    const shiftedRate = Math.max(8000, Math.round(sr * pitch));
    // Pitch shift changes playback speed by `pitch`, so compensate with atempo = effectiveSpeed / pitch.
    // ALWAYS resample to `sr` BEFORE `asetrate` so 44.1kHz / 22.05kHz inputs do not suffer giant unintended pitch/speed shifts!
    const tempoComp = Math.max(0.5, Math.min(2.0, effectiveSpeed / pitch));
    parts.push(`aresample=${sr}`, `asetrate=${shiftedRate}`, `aresample=${sr}`, `atempo=${tempoComp.toFixed(4)}`);
  } else if (Math.abs(effectiveSpeed - 1) >= 0.001) {
    const clamped = Math.max(0.5, Math.min(2.0, effectiveSpeed));
    parts.push(`atempo=${clamped.toFixed(4)}`);
  }

  if (Math.abs(recipe.eqMidGainDB) >= 0.1) {
    parts.push(`equalizer=f=1100:t=q:w=1.2:g=${recipe.eqMidGainDB.toFixed(2)}`);
  }

  return parts.join(',');
}

/**
 * Mixes ultra-low deterministic noise floor & subtle gain into a 48kHz stereo Float32 PCM buffer
 * (used directly by Effects V2's JS audio mixer without spawning an extra FFmpeg filter input).
 */
export function applyDedupToStereoPCM(samples: Float32Array, recipe: DedupRecipe): void {
  if (!recipe.enabled) return;
  const gainLinear = Math.pow(10, recipe.audioGainDB / 20);
  const noiseAmp =
    recipe.noiseFloorDB != null ? Math.pow(10, recipe.noiseFloorDB / 20) : 0;
  const rng = noiseAmp > 0 ? createSeededRng(`pcm|${recipe.seed}`) : null;

  for (let i = 0; i < samples.length; i++) {
    let v = samples[i] * gainLinear;
    if (rng) {
      // Triangular dithered ultra-low noise floor
      v += (rng() - rng()) * noiseAmp;
    }
    samples[i] = v;
  }
}

/**
 * Applies small quality delta (-1..+1) to H.264 encoder args so outputs get subtle
 * bitstream entropy without breaking codec profiles or hardware compatibility.
 */
export function applyDedupQualityJitter(videoArgs: string[], recipe: DedupRecipe): string[] {
  if (!recipe.enabled || recipe.qualityDelta === 0) return videoArgs;
  const out = [...videoArgs];
  for (let i = 0; i < out.length - 1; i++) {
    const flag = out[i];
    if (flag === '-crf' || flag === '-cq' || flag === '-global_quality') {
      const cur = Number(out[i + 1]);
      if (Number.isFinite(cur)) {
        out[i + 1] = String(Math.max(16, Math.min(26, cur + recipe.qualityDelta)));
      }
      break;
    }
    if (flag === '-q:v') {
      const cur = Number(out[i + 1]);
      if (Number.isFinite(cur)) {
        out[i + 1] = String(Math.max(58, Math.min(76, cur + recipe.qualityDelta * 2)));
      }
      break;
    }
  }
  return out;
}

/**
 * Computes how many pre-encoded variants to generate per unique Stitch slice in fast-variant mode.
 */
export function resolveStitchVariantCount(
  profile: DedupProfile,
  sliceUsageCount: number,
  forceReencode?: boolean
): number {
  if (profile === 'off') return 1;
  if (profile === 'strong' || forceReencode) return 1; // strong mode re-encodes per combo
  if (sliceUsageCount <= 1) return 1;
  return profile === 'medium'
    ? Math.min(3, sliceUsageCount)
    : Math.min(2, sliceUsageCount);
}

/**
 * Safely applies subtle head/tail frame trimming for Stitch variants without collapsing short clips.
 */
export function computeDedupTrimWindow(
  start: number,
  duration: number,
  recipe: DedupRecipe,
  fps = 30
): { start: number; duration: number } {
  const safeStart = Number.isFinite(start) ? Math.max(0, start) : 0;
  const safeDuration = Number.isFinite(duration) ? Math.max(0, duration) : 0;
  // Guard fps <= 0 / NaN / Infinity so division never yields NaN or Infinity (QA-P2-18)
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  if (!recipe.enabled || safeDuration < 0.7) {
    return { start: safeStart, duration: safeDuration };
  }
  const rawHeadSec = recipe.trimHeadFrames / safeFps;
  const rawTailSec = recipe.trimTailFrames / safeFps;
  const rawTotalTrim = rawHeadSec + rawTailSec;
  // Cap subtle dedup frame trim to <= 3% of clip duration so short 2s clips don't lose >6% before speed scaling (BUG-024)
  const maxSafeTrim = Math.max(0, safeDuration * 0.03);
  const scale = rawTotalTrim > maxSafeTrim && rawTotalTrim > 0 ? maxSafeTrim / rawTotalTrim : 1;
  const headSec = rawHeadSec * scale;
  const tailSec = rawTailSec * scale;
  const totalTrim = headSec + tailSec;
  if (totalTrim <= 0.001 || safeDuration - totalTrim < 0.45) {
    return { start: safeStart, duration: safeDuration };
  }
  return {
    start: Number((safeStart + headSec).toFixed(3)),
    duration: Number((safeDuration - totalTrim).toFixed(3))
  };
}

export function dedupProfileShortLabel(profile: DedupProfile | undefined): string {
  switch (profile) {
    case 'light':
      return '轻度去重';
    case 'medium':
      return '中度去重';
    case 'strong':
      return '强力去重';
    default:
      return '关闭';
  }
}
