import { describe, expect, it } from 'vitest';
import type { Clip, Dialogue } from '@shared/types';
import {
  TRIM_BREATH_PAD,
  applyTrimMagneticSnap,
  computeCenteredViewport,
  computeDialogueRangeSelection,
  computeNeighborContinuity,
  computeZoomedViewport,
  ensureTimeInViewport,
  fetchTrimWaveformWithFallback,
  formatTrimClock,
  parseTrimTimecode,
  resolveSmartEnd,
  resolveSmartStart
} from '@shared/trim-utils';

const SAMPLE_DIALOGUES: Dialogue[] = [
  { start: 0.7, end: 7.7, text: 'line 1', translations: { zh: '台词1' } },
  { start: 9.4, end: 13.0, text: 'line 2', translations: { zh: '台词2' } },
  { start: 17.2, end: 27.5, text: 'line 3', translations: { zh: '台词3' } }
];

function makeClip(id: string, source: string, start: number, end: number): Clip {
  return {
    id,
    source,
    audio: null,
    pick: {
      start,
      end,
      kind: '手动精修',
      reason: `clip ${id}`,
      score: 88,
      role: 'hook'
    }
  };
}

describe('trim-utils', () => {
  it('formats and parses timecodes across MM:SS.d, HH:MM:SS.d, and raw seconds', () => {
    expect(formatTrimClock(7.7)).toBe('00:07.7');
    expect(formatTrimClock(7.74, true)).toBe('00:07.74');
    expect(formatTrimClock(125.05, true)).toBe('02:05.05');

    expect(parseTrimTimecode('00:07.7')).toBe(7.7);
    expect(parseTrimTimecode('02:10.45')).toBe(130.45);
    expect(parseTrimTimecode('1:02:03.5')).toBe(3723.5);
    expect(parseTrimTimecode('42.6')).toBe(42.6);
    expect(parseTrimTimecode('01：15.2')).toBe(75.2);
    expect(parseTrimTimecode('')).toBeNull();
    expect(parseTrimTimecode('abc')).toBeNull();
    expect(parseTrimTimecode('-5')).toBeNull();
  });

  it('smart start extends end instead of trapping start when setting start past current end', () => {
    // Previously setting start=130 on a 0..6 selection clamped start to 5.6!
    const res = resolveSmartStart(130, 0, 6, 279.2);
    expect(res.shiftedOut).toBe(true);
    expect(res.start).toBe(130);
    expect(res.end).toBe(136);

    // Near end of episode, clamps end to duration cleanly
    const nearTail = resolveSmartStart(276, 0, 6, 279.2);
    expect(nearTail.shiftedOut).toBe(true);
    expect(nearTail.start).toBe(276);
    expect(nearTail.end).toBe(279.2);

    // Normal adjustment inside range keeps end untouched
    const normal = resolveSmartStart(1.5, 0, 7.7, 279.2);
    expect(normal.shiftedOut).toBe(false);
    expect(normal.start).toBe(1.5);
    expect(normal.end).toBe(7.7);
  });

  it('smart end shifts start earlier when setting end before current start', () => {
    const res = resolveSmartEnd(12, 30, 38, 279.2);
    expect(res.shiftedIn).toBe(true);
    expect(res.end).toBe(12);
    expect(res.start).toBe(4);

    // Near beginning of episode clamps start to 0
    const nearHead = resolveSmartEnd(2.5, 20, 26, 279.2);
    expect(nearHead.shiftedIn).toBe(true);
    expect(nearHead.start).toBe(0);
    expect(nearHead.end).toBe(2.5);
  });

  it('computes centered, wheel-zoomed, and ensure-visible viewports without out-of-bounds drift', () => {
    const centered = computeCenteredViewport(0, 7.7, 279.2, 30);
    expect(centered).toEqual({ viewMin: 0, viewMax: 30 });

    const midCentered = computeCenteredViewport(100, 110, 279.2, 30);
    expect(midCentered).toEqual({ viewMin: 90, viewMax: 120 });

    const zoomed = computeZoomedViewport(90, 120, 279.2, 0.5, 0.5, 3);
    expect(zoomed.viewMin).toBeCloseTo(97.5, 4);
    expect(zoomed.viewMax).toBeCloseTo(112.5, 4);

    // Already visible stays completely stable (no unexpected jumping!)
    const stable = ensureTimeInViewport(105, 90, 120, 279.2);
    expect(stable).toEqual({ viewMin: 90, viewMax: 120 });

    // Out-of-view pans cleanly
    const panned = ensureTimeInViewport(200, 90, 120, 279.2);
    expect(panned.viewMin).toBeLessThan(200);
    expect(panned.viewMax).toBeGreaterThan(200);
    expect(panned.viewMax - panned.viewMin).toBeCloseTo(30, 4);
  });

  it('applies magnetic snap to dialogue edges with optional breath padding', () => {
    const snappedWithPad = applyTrimMagneticSnap(9.2, SAMPLE_DIALOGUES, 30, {
      enabled: true,
      breathPad: true,
      duration: 279.2
    });
    expect(snappedWithPad.snapped).toBe(true);
    expect(snappedWithPad.time).toBe(Number((9.4 - TRIM_BREATH_PAD).toFixed(2)));

    const snappedExact = applyTrimMagneticSnap(9.35, SAMPLE_DIALOGUES, 30, {
      enabled: true,
      breathPad: false,
      duration: 279.2
    });
    expect(snappedExact.snapped).toBe(true);
    expect(snappedExact.time).toBe(9.4);

    const disabled = applyTrimMagneticSnap(9.35, SAMPLE_DIALOGUES, 30, {
      enabled: false,
      breathPad: true,
      duration: 279.2
    });
    expect(disabled.snapped).toBe(false);
    expect(disabled.time).toBe(9.35);
  });

  it('computes single and multi-sentence dialogue range selections with breath padding', () => {
    const single = computeDialogueRangeSelection(SAMPLE_DIALOGUES, 1, 1, 279.2, true);
    expect(single).toEqual({ start: 9.25, end: 13.15 });

    // Works in reverse order (Shift+click upward)
    const multi = computeDialogueRangeSelection(SAMPLE_DIALOGUES, 2, 0, 279.2, false);
    expect(multi).toEqual({ start: 0.7, end: 27.5 });
  });

  it('detects neighbor continuity and same-source clip overlap accurately', () => {
    const clips = [
      makeClip('c1', 'ep1', 0, 7.7),
      makeClip('c2', 'ep1', 17.2, 27.5),
      makeClip('c3', 'ep2', 5.0, 12.0)
    ];

    const ok = computeNeighborContinuity(clips, 'c1', 'ep1', 0, 7.7);
    expect(ok?.hasOverlap).toBe(false);
    expect(ok?.prevClip).toBeNull();
    expect(ok?.nextClip?.id).toBe('c2');
    expect(ok?.message).toContain('00:17.2');

    // Extend c1 past c2.start -> flags overlap!
    const overlapping = computeNeighborContinuity(clips, 'c1', 'ep1', 0, 20.0);
    expect(overlapping?.hasOverlap).toBe(true);
    expect(overlapping?.message).toContain('2.8s');

    // Different episode clip does not trigger false overlap
    const diffEp = computeNeighborContinuity(clips, 'c2', 'ep1', 17.2, 27.5);
    expect(diffEp?.hasOverlap).toBe(false);
    expect(diffEp?.nextClip?.id).toBe('c3');
  });

  it('fetches detailed waveform when available and gracefully falls back when preload/main is stale', async () => {
    const detailedRes = await fetchTrimWaveformWithFallback(
      {
        getDetailedWaveform: async () => ({
          peaks: [0.2, 0.8, 0.4],
          samplesPerSecond: 20,
          duration: 0.15
        }),
        getTimelineWaveform: async () => [0.5]
      },
      '/tmp/ep1.mp4',
      1,
      120
    );
    expect(detailedRes.isDetailed).toBe(true);
    expect(detailedRes.waveform).toEqual({
      peaks: [0.2, 0.8, 0.4],
      samplesPerSecond: 20,
      duration: 0.15
    });

    // Stale preload: getDetailedWaveform is missing (undefined)
    const missingFnRes = await fetchTrimWaveformWithFallback(
      {
        getTimelineWaveform: async () => [0.1, 0.6, 0.9, 0.3]
      },
      '/tmp/ep1.mp4',
      null,
      40
    );
    expect(missingFnRes.isDetailed).toBe(false);
    expect(missingFnRes.waveform).toEqual({
      peaks: [0.1, 0.6, 0.9, 0.3],
      samplesPerSecond: 0.1,
      duration: 40
    });

    // Stale main process: IPC handler unregistered -> rejects, falls back cleanly & caps covered duration to 300s
    const rejectedIpcRes = await fetchTrimWaveformWithFallback(
      {
        getDetailedWaveform: async () => {
          throw new Error("No handler registered for 'studio:getDetailedWaveform'");
        },
        getTimelineWaveform: async () => [0.2, 0.5, 0.8]
      },
      '/tmp/ep_long.mp4',
      null,
      600
    );
    expect(rejectedIpcRes.isDetailed).toBe(false);
    expect(rejectedIpcRes.waveform).toEqual({
      peaks: [0.2, 0.5, 0.8],
      samplesPerSecond: 3 / 300,
      duration: 300
    });

    // Missing bridge completely -> never throws
    const noBridgeRes = await fetchTrimWaveformWithFallback(undefined, '/tmp/ep1.mp4', null, 60);
    expect(noBridgeRes).toEqual({ waveform: null, isDetailed: false });
  });
});
