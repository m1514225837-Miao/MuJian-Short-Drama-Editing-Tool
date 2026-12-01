import type { DetailedAudioWaveform } from './ipc';
import type { Clip, Dialogue } from './types';

export const TRIM_MIN_CLIP_DURATION = 0.4;
export const TRIM_FRAME_STEP = 0.04; // 25fps equivalent frame step
export const TRIM_BREATH_PAD = 0.15;

export function clampTrimTime(value: number, min: number, max: number): number {
  const safeMin = Number.isFinite(min) ? min : 0;
  const safeMax = Number.isFinite(max) ? max : safeMin;
  if (safeMax < safeMin) return safeMin;
  if (value === Number.POSITIVE_INFINITY) return safeMax;
  if (value === Number.NEGATIVE_INFINITY || Number.isNaN(value)) return safeMin;
  return Math.max(safeMin, Math.min(safeMax, value));
}

export function roundTrimTime(value: number): number {
  if (!Number.isFinite(value)) return value;
  const scaled = value * 100;
  if (!Number.isFinite(scaled)) return Math.sign(value) > 0 ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
  return Math.round(scaled) / 100;
}

/**
 * Formats seconds as MM:SS.d or MM:SS.dd (tabular-safe).
 */
export function formatTrimClock(seconds: number, twoDecimals = false): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const scale = twoDecimals ? 100 : 10;
  const units = Math.round(safe * scale);
  const mins = Math.floor(units / (60 * scale));
  const secs = Math.floor(units / scale) % 60;
  const frac = units % scale;
  const fracStr = twoDecimals ? String(frac).padStart(2, '0') : String(frac);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${fracStr}`;
}

/**
 * Parses user-typed timecodes such as "01:23.4", "01:23.45", "1:02:03.5", or raw seconds "83.4".
 */
export function parseTrimTimecode(raw: string): number | null {
  const cleaned = raw.trim().replace(/：/g, ':');
  if (!cleaned) return null;

  if (cleaned.includes(':')) {
    const parts = cleaned.split(':').map((p) => p.trim());
    if (parts.length < 2 || parts.length > 3 || parts.some((p) => p.length === 0)) {
      return null;
    }
    const nums = parts.map((p) => Number(p));
    if (nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
    if (nums.length === 2) {
      const [mins, secs] = nums;
      return roundTrimTime(mins * 60 + secs);
    }
    const [hours, mins, secs] = nums;
    return roundTrimTime(hours * 3600 + mins * 60 + secs);
  }

  const val = Number(cleaned);
  if (!Number.isFinite(val) || val < 0) return null;
  return roundTrimTime(val);
}

/**
 * Smart Start setter: if the requested start would collide with or exceed `currentEnd`,
 * automatically extends `end` (preserving previous clip duration or at least 4s) instead
 * of silently trapping `start` at `currentEnd - minDur`.
 */
export function resolveSmartStart(
  nextStart: number,
  currentStart: number,
  currentEnd: number,
  duration: number,
  minDur = TRIM_MIN_CLIP_DURATION
): { start: number; end: number; shiftedOut: boolean } {
  const safeDur = Math.max(0.05, Number.isFinite(duration) ? duration : 0);
  const safeMinDur = Number.isFinite(minDur) && minDur > 0 ? minDur : TRIM_MIN_CLIP_DURATION;
  const effMin = Math.min(safeMinDur, safeDur);
  const maxStart = Math.max(0, safeDur - effMin);
  const safeCurStart = clampTrimTime(currentStart, 0, maxStart);
  const safeCurEnd = clampTrimTime(currentEnd, safeCurStart + effMin, safeDur);
  const start = roundTrimTime(clampTrimTime(nextStart, 0, maxStart));
  const prevDur = Math.max(effMin, safeCurEnd - safeCurStart);

  if (start > safeCurEnd - effMin) {
    const desiredEnd = start + Math.max(4, prevDur);
    const end = roundTrimTime(clampTrimTime(desiredEnd, start + effMin, safeDur));
    return { start, end, shiftedOut: true };
  }

  return {
    start,
    end: roundTrimTime(clampTrimTime(safeCurEnd, start + effMin, safeDur)),
    shiftedOut: false
  };
}

/**
 * Smart End setter: if the requested end would precede `currentStart`,
 * automatically shifts `start` earlier (preserving previous duration or at least 4s).
 */
export function resolveSmartEnd(
  nextEnd: number,
  currentStart: number,
  currentEnd: number,
  duration: number,
  minDur = TRIM_MIN_CLIP_DURATION
): { start: number; end: number; shiftedIn: boolean } {
  const safeDur = Math.max(0.05, Number.isFinite(duration) ? duration : 0);
  const safeMinDur = Number.isFinite(minDur) && minDur > 0 ? minDur : TRIM_MIN_CLIP_DURATION;
  const effMin = Math.min(safeMinDur, safeDur);
  const safeCurStart = clampTrimTime(currentStart, 0, Math.max(0, safeDur - effMin));
  const safeCurEnd = clampTrimTime(currentEnd, safeCurStart + effMin, safeDur);
  const end = roundTrimTime(clampTrimTime(nextEnd, effMin, safeDur));
  const prevDur = Math.max(effMin, safeCurEnd - safeCurStart);

  if (end < safeCurStart + effMin) {
    const desiredStart = end - Math.max(4, prevDur);
    const start = roundTrimTime(clampTrimTime(desiredStart, 0, end - effMin));
    return { start, end, shiftedIn: true };
  }

  return {
    start: roundTrimTime(clampTrimTime(safeCurStart, 0, end - effMin)),
    end,
    shiftedIn: false
  };
}

/**
 * Computes a viewport centered around `[start, end]` for a requested visible span.
 */
export function computeCenteredViewport(
  start: number,
  end: number,
  duration: number,
  requestedSpan: number
): { viewMin: number; viewMax: number } {
  const safeDur = Math.max(TRIM_MIN_CLIP_DURATION, Number.isFinite(duration) ? duration : 0);
  if (!Number.isFinite(requestedSpan) || requestedSpan >= safeDur) {
    return { viewMin: 0, viewMax: safeDur };
  }
  const safeStart = clampTrimTime(start, 0, safeDur);
  const safeEnd = clampTrimTime(end, safeStart, safeDur);
  const span = Math.max(2, Math.min(safeDur, requestedSpan));
  const mid = (safeStart + safeEnd) * 0.5;
  let lo = mid - span * 0.5;
  let hi = mid + span * 0.5;
  if (lo < 0) {
    hi -= lo;
    lo = 0;
  }
  if (hi > safeDur) {
    lo -= hi - safeDur;
    hi = safeDur;
  }
  return {
    viewMin: Math.max(0, lo),
    viewMax: Math.min(safeDur, hi)
  };
}

/**
 * Wheel-zoom anchored at `anchorRatio` (0..1) inside the current viewport.
 */
export function computeZoomedViewport(
  viewMin: number,
  viewMax: number,
  duration: number,
  anchorRatio: number,
  factor: number,
  minSpan = 3
): { viewMin: number; viewMax: number } {
  const safeDur = Math.max(TRIM_MIN_CLIP_DURATION, Number.isFinite(duration) ? duration : 0);
  const safeViewMin = clampTrimTime(viewMin, 0, safeDur);
  const safeViewMax = clampTrimTime(viewMax, safeViewMin, safeDur);
  const safeFactor = Number.isFinite(factor) && factor > 0 ? factor : 1;
  const safeMinSpan = Number.isFinite(minSpan) && minSpan > 0 ? minSpan : 3;
  const ratio = clampTrimTime(anchorRatio, 0, 1);
  const curSpan = Math.max(0.5, safeViewMax - safeViewMin);
  const anchorTime = safeViewMin + ratio * curSpan;
  const effectiveMinSpan = Math.min(safeDur, Math.max(1, safeMinSpan));
  const nextSpan = clampTrimTime(curSpan * safeFactor, effectiveMinSpan, safeDur);

  let lo = anchorTime - ratio * nextSpan;
  let hi = lo + nextSpan;
  if (lo < 0) {
    lo = 0;
    hi = Math.min(safeDur, nextSpan);
  }
  if (hi > safeDur) {
    hi = safeDur;
    lo = Math.max(0, safeDur - nextSpan);
  }
  return { viewMin: lo, viewMax: hi };
}

/**
 * Pans the current viewport minimally only if `targetTime` falls outside the safe inner margin.
 */
export function ensureTimeInViewport(
  targetTime: number,
  viewMin: number,
  viewMax: number,
  duration: number
): { viewMin: number; viewMax: number } {
  const safeDur = Math.max(TRIM_MIN_CLIP_DURATION, Number.isFinite(duration) ? duration : 0);
  const safeViewMin = clampTrimTime(viewMin, 0, safeDur);
  const safeViewMax = clampTrimTime(viewMax, safeViewMin, safeDur);
  const safeTarget = clampTrimTime(targetTime, 0, safeDur);
  const span = Math.min(safeDur, Math.max(0.5, safeViewMax - safeViewMin));
  if (span >= safeDur - 0.01) {
    return { viewMin: 0, viewMax: safeDur };
  }
  const margin = span * 0.05;
  if (safeTarget >= safeViewMin + margin && safeTarget <= safeViewMax - margin) {
    return { viewMin: safeViewMin, viewMax: safeViewMax };
  }
  let lo = safeTarget - span * 0.35;
  let hi = lo + span;
  if (lo < 0) {
    lo = 0;
    hi = Math.min(safeDur, span);
  }
  if (hi > safeDur) {
    hi = safeDur;
    lo = Math.max(0, safeDur - span);
  }
  return { viewMin: lo, viewMax: hi };
}

export interface TrimSnapResult {
  time: number;
  snapped: boolean;
  label: string;
}

/**
 * Snaps a dragged handle time to nearby dialogue boundaries (with optional breath padding).
 */
export function applyTrimMagneticSnap(
  rawTime: number,
  dialogues: Dialogue[],
  viewSpan: number,
  options: {
    enabled: boolean;
    breathPad: boolean;
    duration: number;
  }
): TrimSnapResult {
  const clamped = roundTrimTime(clampTrimTime(rawTime, 0, options.duration));
  if (!options.enabled || dialogues.length === 0) {
    return { time: clamped, snapped: false, label: '' };
  }

  const threshold = Math.max(0.12, Math.min(0.6, viewSpan * 0.014));
  const pad = options.breathPad ? TRIM_BREATH_PAD : 0;

  let bestTime = clamped;
  let bestDist = threshold;
  let bestLabel = '';

  for (let i = 0; i < dialogues.length; i++) {
    const seg = dialogues[i];
    const startCand = roundTrimTime(Math.max(0, seg.start - pad));
    const endCand = roundTrimTime(Math.min(options.duration, seg.end + pad));

    const dStart = Math.abs(startCand - clamped);
    if (dStart < bestDist) {
      bestDist = dStart;
      bestTime = startCand;
      bestLabel = pad > 0 ? `吸附台词 #${i + 1} 起点 (含气口)` : `吸附台词 #${i + 1} 起点`;
    }

    const dEnd = Math.abs(endCand - clamped);
    if (dEnd < bestDist) {
      bestDist = dEnd;
      bestTime = endCand;
      bestLabel = pad > 0 ? `吸附台词 #${i + 1} 终点 (含气口)` : `吸附台词 #${i + 1} 终点`;
    }
  }

  return {
    time: bestTime,
    snapped: bestLabel.length > 0,
    label: bestLabel
  };
}

/**
 * Computes `[start, end]` covering a single or multi-sentence dialogue selection with optional breath padding.
 */
export function computeDialogueRangeSelection(
  dialogues: Dialogue[],
  idxA: number,
  idxB: number,
  duration: number,
  breathPad: boolean
): { start: number; end: number } | null {
  if (dialogues.length === 0) return null;
  const loIdx = Math.max(0, Math.min(dialogues.length - 1, Math.min(idxA, idxB)));
  const hiIdx = Math.max(0, Math.min(dialogues.length - 1, Math.max(idxA, idxB)));
  const pad = breathPad ? TRIM_BREATH_PAD : 0;

  const safeDur = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const effMin = Math.min(TRIM_MIN_CLIP_DURATION, safeDur);
  const rawStart = dialogues[loIdx].start - pad;
  const rawEnd = dialogues[hiIdx].end + pad;
  const start = roundTrimTime(clampTrimTime(rawStart, 0, Math.max(0, safeDur - effMin)));
  const end = roundTrimTime(clampTrimTime(rawEnd, start + effMin, safeDur));
  return { start, end };
}

export interface NeighborContinuityInfo {
  currentIndex: number;
  totalClips: number;
  prevClip: Clip | null;
  nextClip: Clip | null;
  hasOverlap: boolean;
  message: string;
}

/**
 * Evaluates adjacent timeline clips for batch navigation and same-source overlap warnings.
 */
export function computeNeighborContinuity(
  clips: Clip[],
  currentClipID: string,
  sourceID: string,
  start: number,
  end: number
): NeighborContinuityInfo | null {
  const idx = clips.findIndex((c) => c.id === currentClipID);
  if (idx < 0) return null;

  const prevClip = idx > 0 ? clips[idx - 1] : null;
  const nextClip = idx < clips.length - 1 ? clips[idx + 1] : null;

  // Check overlap against any other clip from the same source, prioritizing immediate neighbors
  if (nextClip && nextClip.source === sourceID) {
    const overlap = Math.min(end, nextClip.pick.end) - Math.max(start, nextClip.pick.start);
    if (overlap > 0.05) {
      return {
        currentIndex: idx,
        totalClips: clips.length,
        prevClip,
        nextClip,
        hasOverlap: true,
        message: `与下一段（第 ${idx + 2} 段）重叠 ${overlap.toFixed(1)}s`
      };
    }
  }

  if (prevClip && prevClip.source === sourceID) {
    const overlap = Math.min(end, prevClip.pick.end) - Math.max(start, prevClip.pick.start);
    if (overlap > 0.05) {
      return {
        currentIndex: idx,
        totalClips: clips.length,
        prevClip,
        nextClip,
        hasOverlap: true,
        message: `与上一段（第 ${idx} 段）重叠 ${overlap.toFixed(1)}s`
      };
    }
  }

  for (let i = 0; i < clips.length; i++) {
    const other = clips[i];
    if (other.id === currentClipID || other.source !== sourceID) continue;
    const overlap = Math.min(end, other.pick.end) - Math.max(start, other.pick.start);
    if (overlap > 0.05) {
      return {
        currentIndex: idx,
        totalClips: clips.length,
        prevClip,
        nextClip,
        hasOverlap: true,
        message: `与第 ${i + 1} 段同集片段重叠 ${overlap.toFixed(1)}s`
      };
    }
  }

  if (nextClip && nextClip.source === sourceID) {
    return {
      currentIndex: idx,
      totalClips: clips.length,
      prevClip,
      nextClip,
      hasOverlap: false,
      message: `下一段同集起于 ${formatTrimClock(nextClip.pick.start)} · 无重叠`
    };
  }
  if (prevClip && prevClip.source === sourceID) {
    return {
      currentIndex: idx,
      totalClips: clips.length,
      prevClip,
      nextClip,
      hasOverlap: false,
      message: `上一段同集止于 ${formatTrimClock(prevClip.pick.end)} · 无重叠`
    };
  }
  if (clips.length > 1) {
    return {
      currentIndex: idx,
      totalClips: clips.length,
      prevClip,
      nextClip,
      hasOverlap: false,
      message: `时间线第 ${idx + 1} / ${clips.length} 段 · 同集无重叠`
    };
  }
  return {
    currentIndex: idx,
    totalClips: clips.length,
    prevClip,
    nextClip,
    hasOverlap: false,
    message: '当前时间线仅此 1 段'
  };
}

export interface TrimWaveformBridge {
  getDetailedWaveform?: (
    filePath: string,
    audioStreamIndex?: number | null,
    samplesPerSecond?: number
  ) => Promise<DetailedAudioWaveform | null>;
  getTimelineWaveform?: (filePath: string, bucketCount?: number) => Promise<number[]>;
}

/**
 * Fetches high-resolution trim waveform via IPC, safely falling back to legacy
 * `getTimelineWaveform` when preload/main processes are out of sync (e.g. during
 * Vite HMR before Electron restarts) instead of throwing a fatal TypeError.
 */
export async function fetchTrimWaveformWithFallback(
  api: TrimWaveformBridge | null | undefined,
  filePath: string,
  audioStreamIndex: number | null | undefined,
  sourceDuration: number,
  samplesPerSecond = 20
): Promise<{ waveform: DetailedAudioWaveform | null; isDetailed: boolean }> {
  if (!api || !filePath) {
    return { waveform: null, isDetailed: false };
  }

  if (typeof api.getDetailedWaveform === 'function') {
    try {
      const detailed = await api.getDetailedWaveform(
        filePath,
        audioStreamIndex ?? null,
        samplesPerSecond
      );
      if (
        detailed &&
        Array.isArray(detailed.peaks) &&
        detailed.peaks.length > 0 &&
        Number.isFinite(detailed.samplesPerSecond) &&
        detailed.samplesPerSecond > 0
      ) {
        return { waveform: detailed, isDetailed: true };
      }
      return { waveform: null, isDetailed: true };
    } catch {
      // Main process IPC handler may not be registered yet (e.g. dev HMR before Electron restart);
      // fall through cleanly to legacy getTimelineWaveform below.
    }
  }

  if (typeof api.getTimelineWaveform === 'function') {
    try {
      const peaks = await api.getTimelineWaveform(filePath, 320);
      if (Array.isArray(peaks) && peaks.length > 0) {
        // Legacy getTimelineWaveform decodes up to 300s (-t 300)
        const coveredDuration = Math.max(
          0.5,
          Math.min(Number.isFinite(sourceDuration) && sourceDuration > 0 ? sourceDuration : 10, 300)
        );
        return {
          waveform: {
            peaks,
            samplesPerSecond: peaks.length / coveredDuration,
            duration: coveredDuration
          },
          isDetailed: false
        };
      }
    } catch {
      // ignore fallback errors
    }
  }

  return { waveform: null, isDetailed: false };
}
