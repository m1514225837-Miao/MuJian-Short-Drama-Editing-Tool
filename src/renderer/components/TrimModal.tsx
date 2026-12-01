import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Magnet,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  Scissors,
  Search,
  X
} from 'lucide-react';
import type { Clip, Dialogue, NarrativeRole, Source } from '@shared/types';
import { NARRATIVE_ROLE_LABELS } from '@shared/types';
import type { DetailedAudioWaveform } from '@shared/ipc';
import { getPalette, resolveIsDark, roleColor, toMediaURL } from '@shared/theme';
import { subscribeRendererMediaCacheCleared } from './MediaCover';
import { ModalBackdrop } from './ModalBackdrop';
import { SourceLanguageHelper } from '@shared/episode-parser';
import {
  TRIM_BREATH_PAD,
  TRIM_FRAME_STEP,
  TRIM_MIN_CLIP_DURATION,
  applyTrimMagneticSnap,
  clampTrimTime,
  computeCenteredViewport,
  computeDialogueRangeSelection,
  computeNeighborContinuity,
  computeZoomedViewport,
  ensureTimeInViewport,
  fetchTrimWaveformWithFallback,
  formatTrimClock,
  parseTrimTimecode,
  resolveSmartEnd,
  resolveSmartStart,
  roundTrimTime
} from '@shared/trim-utils';
import {
  isComposingEvent,
  isEditableKeyboardTarget,
  matchPhysicalKey
} from '@shared/shortcuts';
import {
  getCurrentProject,
  hasBlockingIssue,
  runStudioAction,
  useStudioStore,
  type TrimModalTarget
} from '../store/useStudioStore';
import {
  computeCanvasBackingSize,
  useDevicePixelRatio
} from '../hooks/useDevicePixelRatio';

type PlayMode = 'range' | 'free' | 'prerollIn' | 'prerollOut';
type ZoomPreset = '10' | '30' | '60' | 'full' | 'custom';
type DragKind = null | 'in' | 'out' | 'move' | 'playhead';
type PendingGuardAction =
  | { kind: 'close' }
  | { kind: 'switchClip'; target: TrimModalTarget };

const NARRATIVE_ROLES: NarrativeRole[] = [
  'hook',
  'conflict',
  'climax',
  'cliffhanger',
  'resolution'
];

const PLAYBACK_SPEEDS = [0.5, 1, 1.5, 2] as const;

const RULER_H = 22;
const DIALOGUE_BAND_H = 22;
const HANDLE_W = 10;

// In-memory LRU waveform cache keyed by `${source.path}|${source.audio ?? 'def'}`
const waveformMemoryCache = new Map<string, DetailedAudioWaveform | null>();
// Clear waveform memory cache whenever user invokes global cache clear (QA-P3-08)
subscribeRendererMediaCacheCleared(() => {
  waveformMemoryCache.clear();
});
function cacheWaveformMemory(key: string, value: DetailedAudioWaveform | null): void {
  if (waveformMemoryCache.has(key)) waveformMemoryCache.delete(key);
  else if (waveformMemoryCache.size >= 24) {
    const oldest = waveformMemoryCache.keys().next().value;
    if (oldest !== undefined) waveformMemoryCache.delete(oldest);
  }
  waveformMemoryCache.set(key, value);
}

export const TrimModal: React.FC = () => {
  const snapshot = useStudioStore((s) => s.snapshot);
  const trimTarget = useStudioStore((s) => s.trimTarget);
  const setTrimTarget = useStudioStore((s) => s.setTrimTarget);
  const systemPrefersDark = useStudioStore((s) => s.systemPrefersDark);

  const project = getCurrentProject(snapshot);
  const source: Source | undefined = useMemo(() => {
    if (!project || !trimTarget) return undefined;
    return project.sources.find((s) => s.id === trimTarget.sourceID);
  }, [project, trimTarget]);

  const existingClip: Clip | undefined = useMemo(() => {
    if (!project || !trimTarget || trimTarget.kind !== 'timelineClip') return undefined;
    return project.clips.find((c) => c.id === trimTarget.clipID);
  }, [project, trimTarget]);

  const sourcePickClip: Clip | undefined = useMemo(() => {
    if (!source || !trimTarget || trimTarget.kind !== 'pickEdit') return undefined;
    return source.highlights?.[trimTarget.pickIndex];
  }, [source, trimTarget]);

  const targetIdentityKey = useMemo(() => {
    if (!trimTarget) return '';
    if (trimTarget.kind === 'timelineClip') return `clip:${trimTarget.clipID}`;
    if (trimTarget.kind === 'pickEdit') return `pick:${trimTarget.sourceID}:${trimTarget.pickIndex}`;
    return `append:${trimTarget.sourceID}:${trimTarget.start}:${trimTarget.end}:${trimTarget.initialPlayhead ?? ''}`;
  }, [trimTarget]);

  const duration = Math.max(0.05, source?.duration ?? 10);
  const isDark = resolveIsDark(
    snapshot?.displaySettings.appearance ?? '黑夜模式',
    systemPrefersDark
  );
  const palette = useMemo(() => getPalette(isDark), [isDark]);
  const devicePixelRatio = useDevicePixelRatio();

  // Core editable clip state
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(1);
  const [playhead, setPlayhead] = useState(0);
  const [role, setRole] = useState<NarrativeRole>('climax');
  const [reason, setReason] = useState('手动精修片段');

  // Baseline for dirty detection & Reset
  const [origState, setOrigState] = useState<{
    start: number;
    end: number;
    role: NarrativeRole;
    reason: string;
  }>({ start: 0, end: 1, role: 'climax', reason: '手动精修片段' });

  // Playback state
  const [isPlaying, setIsPlaying] = useState(false);
  const [playMode, setPlayMode] = useState<PlayMode>('range');
  const [loop, setLoop] = useState(false);
  const [speed, setSpeed] = useState<number>(1);
  const [submitting, setSubmitting] = useState(false);
  const [fallbackSrc, setFallbackSrc] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const fallbackAttemptedRef = useRef(false);

  // Timeline viewport & editing tools
  const [viewMin, setViewMin] = useState(0);
  const [viewMax, setViewMax] = useState(30);
  const [zoomPreset, setZoomPreset] = useState<ZoomPreset>('30');
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [breathPad, setBreathPad] = useState(true);
  const [showSubOverlay, setShowSubOverlay] = useState(true);
  const [dialogueScope, setDialogueScope] = useState<'all' | 'near'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [lastClickedDialogueIdx, setLastClickedDialogueIdx] = useState<number | null>(null);

  // Waveform state
  const [waveform, setWaveform] = useState<DetailedAudioWaveform | null>(null);
  const [waveformLoading, setWaveformLoading] = useState(false);
  const [waveformCacheEpoch, setWaveformCacheEpoch] = useState(0);
  useEffect(
    () =>
      subscribeRendererMediaCacheCleared(() => {
        setWaveformCacheEpoch((n) => n + 1);
      }),
    []
  );

  // Inline timecode editing
  const [editingTimeField, setEditingTimeField] = useState<'in' | 'out' | null>(null);
  const [timeFieldDraft, setTimeFieldDraft] = useState('');

  // Drag HUD, toast, dirty guard
  const [dragTooltip, setDragTooltip] = useState<{ x: number; text: string } | null>(null);
  const [snapFeedback, setSnapFeedback] = useState('');
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [guardAction, setGuardAction] = useState<PendingGuardAction | null>(null);

  // DOM & mutable refs
  const videoRef = useRef<HTMLVideoElement>(null);
  const timelineWrapRef = useRef<HTMLDivElement>(null);
  const timelineCanvasRef = useRef<HTMLCanvasElement>(null);
  const minimapWrapRef = useRef<HTMLDivElement>(null);
  const dialogueListRef = useRef<HTMLDivElement>(null);
  const pendingSeekRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const inClickTimerRef = useRef<number | null>(null);
  const outClickTimerRef = useRef<number | null>(null);

  // Always-fresh state refs for RAF, pointer, and keyboard handlers
  const startRef = useRef(start);
  const endRef = useRef(end);
  const playheadRef = useRef(playhead);
  const durationRef = useRef(duration);
  const viewMinRef = useRef(viewMin);
  const viewMaxRef = useRef(viewMax);
  const isPlayingRef = useRef(isPlaying);
  const playModeRef = useRef(playMode);
  const loopRef = useRef(loop);
  const speedRef = useRef(speed);
  const snapEnabledRef = useRef(snapEnabled);
  const breathPadRef = useRef(breathPad);
  const currentSourcePathRef = useRef(source?.path ?? '');
  const altPressedRef = useRef(false);
  const draggingRef = useRef<DragKind>(null);
  const dragOriginRef = useRef<{ offsetTime: number; origStart: number; origEnd: number }>({
    offsetTime: 0,
    origStart: 0,
    origEnd: 1
  });
  const minimapDraggingRef = useRef(false);

  startRef.current = start;
  endRef.current = end;
  playheadRef.current = playhead;
  durationRef.current = duration;
  viewMinRef.current = viewMin;
  viewMaxRef.current = viewMax;
  isPlayingRef.current = isPlaying;
  playModeRef.current = playMode;
  loopRef.current = loop;
  speedRef.current = speed;
  snapEnabledRef.current = snapEnabled;
  breathPadRef.current = breathPad;
  currentSourcePathRef.current = source?.path ?? '';

  const segments: Dialogue[] = source?.segments ?? [];

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToastMsg(null);
      toastTimerRef.current = null;
    }, 2200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      if (inClickTimerRef.current) window.clearTimeout(inClickTimerRef.current);
      if (outClickTimerRef.current) window.clearTimeout(outClickTimerRef.current);
    };
  }, []);

  // Initialize state whenever a new target (or clip via Prev/Next) is opened
  useEffect(() => {
    if (!trimTarget || !targetIdentityKey || !source) return;
    const dur = Math.max(0.05, source.duration ?? 10);
    const effMin = Math.min(TRIM_MIN_CLIP_DURATION, dur);
    const s = roundTrimTime(clampTrimTime(trimTarget.start, 0, Math.max(0, dur - effMin)));
    const e = roundTrimTime(clampTrimTime(trimTarget.end, s + effMin, dur));
    const initPlayhead =
      trimTarget.kind === 'appendFromSource'
        ? clampTrimTime(trimTarget.initialPlayhead ?? s, 0, dur)
        : s;
    const initRole: NarrativeRole =
      existingClip?.pick.role ?? sourcePickClip?.pick.role ?? 'climax';
    const initReason =
      existingClip?.pick.reason ?? sourcePickClip?.pick.reason ?? '手动精修片段';

    setStart(s);
    setEnd(e);
    setPlayhead(initPlayhead);
    setRole(initRole);
    setReason(initReason);
    setOrigState({ start: s, end: e, role: initRole, reason: initReason });
    setIsPlaying(false);
    setSubmitting(false);
    setGuardAction(null);
    setEditingTimeField(null);
    setSearchQuery('');
    setLastClickedDialogueIdx(null);

    // Choose comfortable initial zoom span based on clip length
    const clipLen = e - s;
    const initSpan = clipLen > 24 ? 60 : clipLen > 10 ? 30 : 30;
    const preset: ZoomPreset = initSpan >= dur ? 'full' : initSpan === 60 ? '60' : '30';
    const vp = computeCenteredViewport(s, e, dur, preset === 'full' ? dur : initSpan);
    setZoomPreset(preset);
    setViewMin(vp.viewMin);
    setViewMax(vp.viewMax);

    pendingSeekRef.current = initPlayhead;
    if (videoRef.current && videoRef.current.readyState >= 1) {
      try {
        videoRef.current.pause();
        videoRef.current.currentTime = initPlayhead;
      } catch {
        // wait for loadedmetadata
      }
    }

    // Auto-scroll dialogue list to the first line overlapping the clip
    requestAnimationFrame(() => {
      const container = dialogueListRef.current;
      if (!container) return;
      const firstIdx = source.segments.findIndex((seg) => seg.end >= s && seg.start <= e);
      if (firstIdx >= 0) {
        const el = container.querySelector<HTMLElement>(`[data-seg-idx="${firstIdx}"]`);
        el?.scrollIntoView({ block: 'center' });
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetIdentityKey]);

  // Reset fallback proxy state whenever the underlying video path changes (BUG-043)
  useEffect(() => {
    setFallbackSrc(null);
    setPreviewError(null);
    fallbackAttemptedRef.current = false;
  }, [source?.path]);

  // Fetch high-resolution cached waveform when source changes
  useEffect(() => {
    if (!trimTarget || !source?.path) {
      setWaveform(null);
      setWaveformLoading(false);
      return;
    }
    const cacheKey = `${source.path}|${source.audio ?? 'def'}`;
    if (waveformMemoryCache.has(cacheKey)) {
      setWaveform(waveformMemoryCache.get(cacheKey) ?? null);
      setWaveformLoading(false);
      return;
    }
    let cancelled = false;
    setWaveform(null);
    setWaveformLoading(true);
    void fetchTrimWaveformWithFallback(
      window.dramacut,
      source.path,
      source.audio ?? null,
      source.duration ?? durationRef.current,
      20
    )
      .then(({ waveform: res, isDetailed }) => {
        if (cancelled) return;
        if (isDetailed) {
          cacheWaveformMemory(cacheKey, res);
        }
        setWaveform(res);
      })
      .catch(() => {
        if (!cancelled) setWaveform(null);
      })
      .finally(() => {
        if (!cancelled) setWaveformLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [trimTarget?.sourceID, source?.path, source?.audio, source?.duration, waveformCacheEpoch]);

  const isDirty = useMemo(() => {
    return (
      Math.abs(start - origState.start) > 0.005 ||
      Math.abs(end - origState.end) > 0.005 ||
      role !== origState.role ||
      reason !== origState.reason
    );
  }, [start, end, role, reason, origState]);

  const isDirtyRef = useRef(isDirty);
  isDirtyRef.current = isDirty;

  // Continuity & Prev/Next timeline clip metadata
  const continuity = useMemo(() => {
    if (!project || !trimTarget || trimTarget.kind !== 'timelineClip') return null;
    return computeNeighborContinuity(project.clips, trimTarget.clipID, trimTarget.sourceID, start, end);
  }, [project, trimTarget, start, end]);

  const makeClipTarget = (clip: Clip): TrimModalTarget => ({
    kind: 'timelineClip',
    clipID: clip.id,
    sourceID: clip.source,
    start: clip.pick.start,
    end: clip.pick.end
  });

  // Seeking & Playback controls
  const seekTo = useCallback((t: number, autoReveal = false) => {
    const clamped = clampTrimTime(t, 0, durationRef.current);
    playheadRef.current = clamped;
    setPlayhead(clamped);
    pendingSeekRef.current = clamped;
    if (videoRef.current) {
      try {
        videoRef.current.currentTime = clamped;
      } catch {
        // ignore until metadata loads
      }
    }
    if (autoReveal) {
      const nextVp = ensureTimeInViewport(
        clamped,
        viewMinRef.current,
        viewMaxRef.current,
        durationRef.current
      );
      if (nextVp.viewMin !== viewMinRef.current || nextVp.viewMax !== viewMaxRef.current) {
        setViewMin(nextVp.viewMin);
        setViewMax(nextVp.viewMax);
      }
    }
  }, []);

  const stopPlayback = useCallback(() => {
    isPlayingRef.current = false;
    setIsPlaying(false);
    if (videoRef.current) {
      videoRef.current.pause();
    }
  }, []);

  const startPlayback = useCallback(
    (mode: PlayMode, explicitStartTime?: number) => {
      if (isPlayingRef.current && playModeRef.current === mode && explicitStartTime === undefined) {
        stopPlayback();
        return;
      }

      let startAt = explicitStartTime ?? playheadRef.current;
      if (mode === 'range' && explicitStartTime === undefined) {
        if (startAt < startRef.current || startAt >= endRef.current - 0.04) {
          startAt = startRef.current;
        }
      } else if (mode === 'prerollIn') {
        startAt = startRef.current;
      } else if (mode === 'prerollOut') {
        startAt = Math.max(startRef.current, endRef.current - 2.0);
      } else if (mode === 'free' && explicitStartTime === undefined) {
        if (startAt >= durationRef.current - 0.05) {
          startAt = 0;
        }
      }

      playModeRef.current = mode;
      setPlayMode(mode);
      seekTo(startAt, mode === 'free');

      const v = videoRef.current;
      if (v) {
        v.playbackRate = speedRef.current;
        try {
          v.currentTime = startAt;
        } catch {
          // ignore
        }
        void v.play().catch(() => {
          isPlayingRef.current = false;
          setIsPlaying(false);
        });
      }
      isPlayingRef.current = true;
      setIsPlaying(true);
    },
    [seekTo, stopPlayback]
  );

  // Keep <video>.playbackRate synced when speed dropdown changes
  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = speed;
    }
  }, [speed]);

  // Playback RAF tick loop (supports range, loop, prerollIn, prerollOut, and unbounded free mode)
  useEffect(() => {
    if (!isPlaying) return;
    let raf = 0;
    const tick = () => {
      const v = videoRef.current;
      if (!v) return;
      const t = v.currentTime;
      playheadRef.current = t;
      setPlayhead(t);

      const mode = playModeRef.current;
      if (mode === 'range') {
        if (t >= endRef.current - 0.03 || v.ended) {
          if (loopRef.current) {
            v.currentTime = startRef.current;
            playheadRef.current = startRef.current;
            setPlayhead(startRef.current);
            if (v.paused) {
              void v.play().catch(() => {
                isPlayingRef.current = false;
                setIsPlaying(false);
              });
            }
          } else {
            v.pause();
            v.currentTime = startRef.current;
            playheadRef.current = startRef.current;
            setPlayhead(startRef.current);
            isPlayingRef.current = false;
            setIsPlaying(false);
            return;
          }
        }
      } else if (mode === 'prerollIn') {
        const stopAt = Math.min(endRef.current, startRef.current + 2.0);
        if (t >= stopAt - 0.03 || v.ended) {
          v.pause();
          v.currentTime = startRef.current;
          playheadRef.current = startRef.current;
          setPlayhead(startRef.current);
          isPlayingRef.current = false;
          setIsPlaying(false);
          return;
        }
      } else if (mode === 'prerollOut') {
        if (t >= endRef.current - 0.03 || v.ended) {
          v.pause();
          v.currentTime = endRef.current;
          playheadRef.current = endRef.current;
          setPlayhead(endRef.current);
          isPlayingRef.current = false;
          setIsPlaying(false);
          return;
        }
      } else if (mode === 'free') {
        const nextVp = ensureTimeInViewport(
          t,
          viewMinRef.current,
          viewMaxRef.current,
          durationRef.current
        );
        if (nextVp.viewMin !== viewMinRef.current || nextVp.viewMax !== viewMaxRef.current) {
          setViewMin(nextVp.viewMin);
          setViewMax(nextVp.viewMax);
        }
        if (v.ended || t >= durationRef.current - 0.02) {
          v.pause();
          isPlayingRef.current = false;
          setIsPlaying(false);
          return;
        }
      }

      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [isPlaying]);

  // Smart In/Out updaters (never trap the user!)
  const applySmartStart = useCallback(
    (nextStart: number, opts?: { seek?: boolean; reveal?: boolean; silent?: boolean }) => {
      stopPlayback();
      const res = resolveSmartStart(
        nextStart,
        startRef.current,
        endRef.current,
        durationRef.current
      );
      setStart(res.start);
      setEnd(res.end);
      if (opts?.seek !== false) {
        seekTo(res.start, opts?.reveal ?? true);
      }
      if (res.shiftedOut && !opts?.silent) {
        showToast(`起点超过原终点，已自动顺延终点至 ${formatTrimClock(res.end)}`);
      }
    },
    [seekTo, showToast, stopPlayback]
  );

  const applySmartEnd = useCallback(
    (nextEnd: number, opts?: { seek?: boolean; reveal?: boolean; silent?: boolean }) => {
      stopPlayback();
      const res = resolveSmartEnd(
        nextEnd,
        startRef.current,
        endRef.current,
        durationRef.current
      );
      setStart(res.start);
      setEnd(res.end);
      // Key improvement: preview the REAL Out frame directly!
      if (opts?.seek !== false) {
        seekTo(res.end, opts?.reveal ?? true);
      }
      if (res.shiftedIn && !opts?.silent) {
        showToast(`终点早于原起点，已自动前移起点至 ${formatTrimClock(res.start)}`);
      }
    },
    [seekTo, showToast, stopPlayback]
  );

  // Save handler (supports saving and closing OR saving and advancing to another timeline clip)
  const handleSave = useCallback(
    async (afterSave?: { switchTo?: TrimModalTarget | null }) => {
      if (submitting || !trimTarget || !source) return;
      setSubmitting(true);
      stopPlayback();
      try {
        const effMin = Math.min(TRIM_MIN_CLIP_DURATION, durationRef.current);
        const cleanStart = roundTrimTime(Math.max(0, Math.min(startRef.current, Math.max(0, durationRef.current - effMin))));
        const cleanEnd = roundTrimTime(
          Math.min(durationRef.current, Math.max(cleanStart + effMin, endRef.current))
        );
        let snap = null;
        if (trimTarget.kind === 'timelineClip' && existingClip) {
          const updated: Clip = {
            ...existingClip,
            pick: {
              ...existingClip.pick,
              start: cleanStart,
              end: cleanEnd,
              role,
              reason: reason.trim() || existingClip.pick.reason
            }
          };
          snap = await runStudioAction(() =>
            window.dramacut.replaceTimelineClip(existingClip.id, updated)
          );
        } else {
          const newClip: Clip = {
            id: crypto.randomUUID().toUpperCase(),
            source: source.id,
            audio: source.audio ?? null,
            pick: {
              start: cleanStart,
              end: cleanEnd,
              kind: sourcePickClip?.pick.kind ?? '手动精修',
              reason: reason.trim() || sourcePickClip?.pick.reason || '手动入出点片段',
              score: sourcePickClip?.pick.score ?? 88,
              role
            }
          };
          snap = await runStudioAction(() =>
            window.dramacut.appendClipsToTimeline([newClip], '精修并加入时间线')
          );
        }
        if (snap) {
          setGuardAction(null);
          if (afterSave?.switchTo) {
            setTrimTarget(afterSave.switchTo);
          } else {
            setTrimTarget(null);
          }
        }
      } finally {
        setSubmitting(false);
      }
    },
    [existingClip, reason, role, setTrimTarget, source, sourcePickClip, stopPlayback, submitting, trimTarget]
  );

  const requestClose = useCallback(() => {
    if (submitting) return;
    stopPlayback();
    if (isDirtyRef.current) {
      setGuardAction({ kind: 'close' });
    } else {
      setTrimTarget(null);
    }
  }, [setTrimTarget, stopPlayback, submitting]);

  const requestSwitchClip = useCallback(
    (clip: Clip | null) => {
      if (!clip || submitting) return;
      stopPlayback();
      const target = makeClipTarget(clip);
      if (isDirtyRef.current) {
        setGuardAction({ kind: 'switchClip', target });
      } else {
        setTrimTarget(target);
      }
    },
    [setTrimTarget, stopPlayback, submitting]
  );

  // Keyboard shortcuts (only active when modal is actually rendered - BUG-043 / DESK-012)
  useEffect(() => {
    if (!targetIdentityKey || !source || !project) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Alt') altPressedRef.current = true;
      if (isComposingEvent(e)) return;
      if (isEditableKeyboardTarget(e.target)) return;

      const st = useStudioStore.getState();
      if (st.confirmDialog || st.showSettingsModal || hasBlockingIssue(st)) return;

      if (e.code === 'Escape' || e.key === 'Escape') {
        e.preventDefault();
        if (submitting) return;
        if (guardAction) {
          setGuardAction(null);
        } else {
          requestClose();
        }
        return;
      }

      // Block transport & trim hotkeys while the unsaved-changes confirmation dialog is open (DESK-012)
      if (guardAction) return;
      // Never hijack OS/browser modifier combos (Cmd/Ctrl/Alt + Arrow/Bracket/Space — QA-P2-16)
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.code === 'Space') {
        if (e.repeat) return;
        e.preventDefault();
        startPlayback(e.shiftKey ? 'free' : 'range');
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        stopPlayback();
        const step = e.shiftKey ? 0.5 : TRIM_FRAME_STEP;
        seekTo(playheadRef.current - step, true);
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        stopPlayback();
        const step = e.shiftKey ? 0.5 : TRIM_FRAME_STEP;
        seekTo(playheadRef.current + step, true);
      } else if (matchPhysicalKey(e, 'BracketLeft', ['[', '【'])) {
        e.preventDefault();
        applySmartStart(playheadRef.current);
      } else if (matchPhysicalKey(e, 'BracketRight', [']', '】'])) {
        e.preventDefault();
        applySmartEnd(playheadRef.current);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Alt') altPressedRef.current = false;
    };
    const onBlur = () => {
      altPressedRef.current = false;
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [
    applySmartEnd,
    applySmartStart,
    guardAction,
    requestClose,
    seekTo,
    startPlayback,
    stopPlayback,
    submitting,
    targetIdentityKey,
    source,
    project
  ]);

  // =========================================================================
  // CANVAS TIMELINE RENDERING
  // =========================================================================
  const drawTimeline = useCallback(() => {
    const wrap = timelineWrapRef.current;
    const canvas = timelineCanvasRef.current;
    if (!wrap || !canvas) return;
    const rect = wrap.getBoundingClientRect();
    const w = Math.max(260, Math.floor(rect.width));
    const h = Math.max(96, Math.floor(rect.height));
    const backing = computeCanvasBackingSize(w, h, devicePixelRatio);
    if (canvas.width !== backing.width || canvas.height !== backing.height) {
      canvas.width = backing.width;
      canvas.height = backing.height;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(backing.scaleX, 0, 0, backing.scaleY, 0, 0);

    const span = Math.max(0.5, viewMax - viewMin);
    const timeToX = (t: number) => ((t - viewMin) / span) * w;
    const xToTime = (x: number) => clampTrimTime(viewMin + (x / w) * span, 0, duration);

    const cRulerBg = isDark ? '#12171E' : '#F3F6FA';
    const cTrackBg = isDark ? '#10151C' : '#F6F9FC';
    const cBorder = palette.border;
    const cAccent = palette.accent;
    const cAccentContrast = palette.accentContrast;
    const cAccentSoft = isDark ? 'rgba(56, 222, 194, 0.14)' : 'rgba(13, 148, 135, 0.13)';
    const cWaveOut = isDark ? 'rgba(255, 255, 255, 0.22)' : 'rgba(15, 23, 42, 0.20)';
    const cMask = isDark ? 'rgba(0, 0, 0, 0.45)' : 'rgba(15, 23, 42, 0.10)';
    const cPlayhead = isDark ? '#FB7185' : '#E11D48';

    // Backgrounds
    ctx.fillStyle = cTrackBg;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = cRulerBg;
    ctx.fillRect(0, 0, w, RULER_H);
    ctx.fillStyle = cBorder;
    ctx.fillRect(0, RULER_H, w, 1);

    const waveTop = RULER_H + 1;
    const waveBottom = h - DIALOGUE_BAND_H - 1;
    const waveH = Math.max(20, waveBottom - waveTop);
    const midY = waveTop + waveH * 0.5;

    // 1. Adaptive Time Ruler Ticks (dynamically scaled & bounded against extreme tampered durations)
    let majorStep = 1;
    if (span > 180) majorStep = 30;
    else if (span > 90) majorStep = 15;
    else if (span > 45) majorStep = 10;
    else if (span > 20) majorStep = 5;
    else if (span > 10) majorStep = 2;
    if (Number.isFinite(span) && span / majorStep > 40) {
      const targetStep = span / 20;
      const pow10 = Math.pow(10, Math.floor(Math.log10(Math.max(1, targetStep))));
      const norm = targetStep / pow10;
      majorStep = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * pow10;
    }
    const minorStep = Math.max(0.05, majorStep / 5);

    const safeViewMin = Number.isFinite(viewMin) ? viewMin : 0;
    const safeViewMax = Number.isFinite(viewMax) ? viewMax : safeViewMin + 1;
    const firstTick = Math.floor(safeViewMin / minorStep) * minorStep;
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'top';

    const maxTicks = 4000;
    let tickCount = 0;
    for (let t = firstTick; t <= safeViewMax + 0.001 && tickCount < maxTicks; t += minorStep, tickCount += 1) {
      if (t < 0 || t > duration) continue;
      const x = Math.round(timeToX(t)) + 0.5;
      const isMajor = Math.abs(Math.round(t / majorStep) * majorStep - t) < Math.max(0.01, minorStep * 0.05);
      ctx.strokeStyle = isMajor ? palette.textTertiary : cBorder;
      ctx.beginPath();
      ctx.moveTo(x, isMajor ? RULER_H - 10 : RULER_H - 5);
      ctx.lineTo(x, RULER_H);
      ctx.stroke();

      if (isMajor && x > 4 && x < w - 34) {
        ctx.fillStyle = palette.textSecondary;
        ctx.fillText(formatTrimClock(t).slice(0, 5), x + 3, 4);
      }
    }

    // 2. Real Detailed Audio Waveform (or clean center baseline if silent/loading)
    if (waveform && waveform.peaks.length > 0 && waveform.samplesPerSecond > 0) {
      const barW = 2.5;
      const barGap = 1.5;
      const stepPx = barW + barGap;
      const numBars = Math.floor(w / stepPx);
      const peaks = waveform.peaks;
      const rate = waveform.samplesPerSecond;

      for (let b = 0; b < numBars; b++) {
        const x = b * stepPx + 1;
        const t0 = xToTime(x);
        const t1 = xToTime(x + stepPx);
        const rawIdx0 = Math.floor(t0 * rate);
        const rawIdx1 = Math.ceil(t1 * rate);
        if (rawIdx1 <= 0 || rawIdx0 >= peaks.length) continue;
        const idx0 = clampTrimTime(rawIdx0, 0, peaks.length - 1);
        const idx1 = clampTrimTime(rawIdx1, idx0 + 1, peaks.length);
        let peak = 0;
        for (let k = idx0; k < idx1; k++) {
          if (peaks[k] > peak) peak = peaks[k];
        }
        const barH = Math.max(2.5, peak * (waveH - 10));
        const inside = t0 >= start && t0 <= end;
        ctx.fillStyle = inside ? cAccent : cWaveOut;
        ctx.globalAlpha = inside ? 0.8 : 0.65;
        ctx.fillRect(x, midY - barH * 0.5, barW, barH);
      }
      ctx.globalAlpha = 1;
    } else {
      ctx.strokeStyle = cBorder;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, midY);
      ctx.lineTo(w, midY);
      ctx.stroke();
    }

    // 3. Dialogue Capsules Band
    ctx.fillStyle = cBorder;
    ctx.fillRect(0, waveBottom, w, 1);
    const showTrans = project?.showTranslation ?? true;
    const transTarget = project?.translationTarget ?? 'zh';

    for (const seg of segments) {
      if (seg.end < viewMin || seg.start > viewMax) continue;
      const dx0 = Math.max(0, timeToX(seg.start));
      const dx1 = Math.min(w, timeToX(seg.end));
      const dw = Math.max(4, dx1 - dx0);
      const inSel = seg.end >= start + 0.04 && seg.start <= end - 0.04;

      ctx.fillStyle = inSel ? cAccentSoft : cRulerBg;
      ctx.strokeStyle = inSel ? cAccent : cBorder;
      ctx.lineWidth = 1;
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(dx0 + 1, waveBottom + 3, Math.max(2, dw - 2), DIALOGUE_BAND_H - 5, 4);
      } else {
        ctx.rect(dx0 + 1, waveBottom + 3, Math.max(2, dw - 2), DIALOGUE_BAND_H - 5);
      }
      ctx.fill();
      ctx.stroke();

      if (dw > 32) {
        const label = (showTrans ? seg.translations?.[transTarget] : undefined) || seg.text;
        ctx.save();
        ctx.beginPath();
        ctx.rect(dx0 + 4, waveBottom + 3, dw - 8, DIALOGUE_BAND_H - 5);
        ctx.clip();
        ctx.fillStyle = inSel ? cAccent : palette.textSecondary;
        ctx.font = '500 10.5px -apple-system, PingFang SC, sans-serif';
        ctx.fillText(label, dx0 + 5, waveBottom + 5);
        ctx.restore();
      }
    }

    // 4. Dimmed Masks Outside [start, end]
    const xIn = timeToX(start);
    const xOut = timeToX(end);
    ctx.fillStyle = cMask;
    if (xIn > 0) ctx.fillRect(0, waveTop, Math.min(w, xIn), waveH);
    if (xOut < w) ctx.fillRect(Math.max(0, xOut), waveTop, w - Math.max(0, xOut), waveH);

    // 5. Selection Highlight & Dual Draggable Handles
    if (xOut > -HANDLE_W && xIn < w + HANDLE_W) {
      const railX = Math.max(0, xIn);
      const railW = Math.max(0, Math.min(w, xOut) - railX);
      if (railW > 0) {
        ctx.fillStyle = cAccentSoft;
        ctx.fillRect(railX, waveTop, railW, waveH);
        ctx.fillStyle = cAccent;
        ctx.fillRect(railX, waveTop, railW, 3);
        ctx.fillRect(railX, waveBottom - 2, railW, 2);
      }

      // Left In handle
      if (xIn >= -HANDLE_W && xIn <= w + HANDLE_W) {
        ctx.fillStyle = cAccent;
        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') {
          ctx.roundRect(xIn - HANDLE_W * 0.5, waveTop, HANDLE_W, waveH, [4, 0, 0, 4]);
        } else {
          ctx.rect(xIn - HANDLE_W * 0.5, waveTop, HANDLE_W, waveH);
        }
        ctx.fill();
        ctx.fillStyle = cAccentContrast;
        ctx.fillRect(xIn - 1.5, midY - 7, 3, 14);
      }

      // Right Out handle
      if (xOut >= -HANDLE_W && xOut <= w + HANDLE_W) {
        ctx.fillStyle = cAccent;
        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') {
          ctx.roundRect(xOut - HANDLE_W * 0.5, waveTop, HANDLE_W, waveH, [0, 4, 4, 0]);
        } else {
          ctx.rect(xOut - HANDLE_W * 0.5, waveTop, HANDLE_W, waveH);
        }
        ctx.fill();
        ctx.fillStyle = cAccentContrast;
        ctx.fillRect(xOut - 1.5, midY - 7, 3, 14);
      }
    }

    // 6. Independent Playhead Needle
    const px = timeToX(playhead);
    if (px >= -8 && px <= w + 8) {
      ctx.strokeStyle = cPlayhead;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, h);
      ctx.stroke();

      ctx.fillStyle = cPlayhead;
      ctx.beginPath();
      ctx.moveTo(px - 6, 0);
      ctx.lineTo(px + 6, 0);
      ctx.lineTo(px + 6, 8);
      ctx.lineTo(px, 14);
      ctx.lineTo(px - 6, 8);
      ctx.closePath();
      ctx.fill();
    }
  }, [devicePixelRatio, duration, end, isDark, palette, playhead, project, segments, start, viewMax, viewMin, waveform]);

  const drawTimelineRef = useRef(drawTimeline);
  drawTimelineRef.current = drawTimeline;

  useEffect(() => {
    drawTimeline();
  }, [drawTimeline]);

  // Register ResizeObserver only on mount / target change — never tear down at 60 FPS during playback (BUG-054)
  useEffect(() => {
    const wrap = timelineWrapRef.current;
    if (!wrap || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => drawTimelineRef.current());
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [targetIdentityKey]);

  // Wheel zoom listener (non-passive so we prevent scroll)
  useEffect(() => {
    const wrap = timelineWrapRef.current;
    if (!wrap) return;
    const onWheel = (ev: WheelEvent) => {
      ev.preventDefault();
      const rect = wrap.getBoundingClientRect();
      const ratio = clampTrimTime((ev.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
      const factor = ev.deltaY > 0 ? 1.25 : 0.8;
      const next = computeZoomedViewport(
        viewMinRef.current,
        viewMaxRef.current,
        durationRef.current,
        ratio,
        factor,
        3
      );
      setViewMin(next.viewMin);
      setViewMax(next.viewMax);
      setZoomPreset(next.viewMax - next.viewMin >= durationRef.current - 0.1 ? 'full' : 'custom');
    };
    wrap.addEventListener('wheel', onWheel, { passive: false });
    return () => wrap.removeEventListener('wheel', onWheel);
  }, [targetIdentityKey]);

  // =========================================================================
  // TIMELINE POINTER INTERACTIONS
  // =========================================================================
  const hitTestTimeline = (x: number, y: number, w: number, h: number): DragKind => {
    const span = Math.max(0.5, viewMaxRef.current - viewMinRef.current);
    const xIn = ((startRef.current - viewMinRef.current) / span) * w;
    const xOut = ((endRef.current - viewMinRef.current) / span) * w;
    const waveTop = RULER_H + 1;
    const waveBottom = h - DIALOGUE_BAND_H - 1;

    if (y <= RULER_H) return 'playhead';
    if (y >= waveTop && y <= waveBottom) {
      if (Math.abs(x - xIn) <= 10) return 'in';
      if (Math.abs(x - xOut) <= 10) return 'out';
      if (x > xIn + 10 && x < xOut - 10 && y <= waveTop + 14) return 'move';
    }
    return 'playhead';
  };

  const handleTimelinePointerDown = (ev: React.PointerEvent<HTMLDivElement>) => {
    const wrap = timelineWrapRef.current;
    if (!wrap) return;
    const rect = wrap.getBoundingClientRect();
    const x = clampTrimTime(ev.clientX - rect.left, 0, rect.width);
    const y = ev.clientY - rect.top;
    const span = Math.max(0.5, viewMaxRef.current - viewMinRef.current);
    const t = clampTrimTime(viewMinRef.current + (x / Math.max(1, rect.width)) * span, 0, durationRef.current);

    const hit = hitTestTimeline(x, y, rect.width, rect.height);
    draggingRef.current = hit;
    stopPlayback();

    if (hit === 'move') {
      dragOriginRef.current = {
        offsetTime: t,
        origStart: startRef.current,
        origEnd: endRef.current
      };
      wrap.style.cursor = 'grabbing';
    } else if (hit === 'playhead') {
      seekTo(roundTrimTime(t));
    }
    wrap.setPointerCapture(ev.pointerId);
  };

  const handleTimelinePointerMove = (ev: React.PointerEvent<HTMLDivElement>) => {
    const wrap = timelineWrapRef.current;
    if (!wrap) return;
    const rect = wrap.getBoundingClientRect();
    const x = clampTrimTime(ev.clientX - rect.left, 0, rect.width);
    const y = ev.clientY - rect.top;

    if (!draggingRef.current) {
      const hit = hitTestTimeline(x, y, rect.width, rect.height);
      wrap.style.cursor =
        hit === 'in' || hit === 'out' ? 'ew-resize' : hit === 'move' ? 'grab' : 'pointer';
      return;
    }

    const span = Math.max(0.5, viewMaxRef.current - viewMinRef.current);
    const rawT = clampTrimTime(
      viewMinRef.current + (x / Math.max(1, rect.width)) * span,
      0,
      durationRef.current
    );

    if (draggingRef.current === 'in') {
      const effMin = Math.min(TRIM_MIN_CLIP_DURATION, durationRef.current);
      const snapped = applyTrimMagneticSnap(rawT, segments, span, {
        enabled: snapEnabledRef.current && !altPressedRef.current,
        breathPad: breathPadRef.current,
        duration: durationRef.current
      });
      const nextIn = roundTrimTime(
        clampTrimTime(snapped.time, 0, Math.max(0, endRef.current - effMin))
      );
      setStart(nextIn);
      seekTo(nextIn);
      setSnapFeedback(snapped.label);
      setDragTooltip({ x: clampTrimTime(x - 38, 6, rect.width - 96), text: `In ${formatTrimClock(nextIn, true)}` });
    } else if (draggingRef.current === 'out') {
      const effMin = Math.min(TRIM_MIN_CLIP_DURATION, durationRef.current);
      const snapped = applyTrimMagneticSnap(rawT, segments, span, {
        enabled: snapEnabledRef.current && !altPressedRef.current,
        breathPad: breathPadRef.current,
        duration: durationRef.current
      });
      const nextOut = roundTrimTime(
        clampTrimTime(snapped.time, Math.min(durationRef.current, startRef.current + effMin), durationRef.current)
      );
      setEnd(nextOut);
      // Real Out frame live scrubbing
      seekTo(nextOut);
      setSnapFeedback(snapped.label);
      setDragTooltip({ x: clampTrimTime(x - 42, 6, rect.width - 100), text: `Out ${formatTrimClock(nextOut, true)}` });
    } else if (draggingRef.current === 'move') {
      const delta = rawT - dragOriginRef.current.offsetTime;
      const clipDur = dragOriginRef.current.origEnd - dragOriginRef.current.origStart;
      const nextIn = roundTrimTime(
        clampTrimTime(dragOriginRef.current.origStart + delta, 0, Math.max(0, durationRef.current - clipDur))
      );
      const nextOut = Math.min(durationRef.current, roundTrimTime(nextIn + clipDur));
      setStart(nextIn);
      setEnd(nextOut);
      seekTo(nextIn);
      setSnapFeedback(`平移区间 (保持片长 ${clipDur.toFixed(1)}s)`);
      setDragTooltip({
        x: clampTrimTime(x - 55, 6, rect.width - 125),
        text: `${formatTrimClock(nextIn)} – ${formatTrimClock(nextOut)}`
      });
    } else if (draggingRef.current === 'playhead') {
      const nextP = roundTrimTime(rawT);
      seekTo(nextP);
      setDragTooltip({ x: clampTrimTime(x - 30, 6, rect.width - 76), text: formatTrimClock(nextP, true) });
    }
  };

  const handleTimelinePointerUp = () => {
    if (!draggingRef.current) return;
    draggingRef.current = null;
    setDragTooltip(null);
    setSnapFeedback('');
    if (timelineWrapRef.current) timelineWrapRef.current.style.cursor = 'pointer';
  };

  // Minimap pan drag
  const panMinimapToClientX = (clientX: number) => {
    const wrap = minimapWrapRef.current;
    if (!wrap) return;
    const rect = wrap.getBoundingClientRect();
    const ratio = clampTrimTime((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    const span = viewMaxRef.current - viewMinRef.current;
    let lo = ratio * durationRef.current - span * 0.5;
    let hi = lo + span;
    if (lo < 0) {
      lo = 0;
      hi = Math.min(durationRef.current, span);
    }
    if (hi > durationRef.current) {
      hi = durationRef.current;
      lo = Math.max(0, durationRef.current - span);
    }
    setViewMin(lo);
    setViewMax(hi);
  };

  // Active dialogue under playhead & filtered list
  const activeDialogueIndex = useMemo(() => {
    return segments.findIndex((seg) => playhead >= seg.start && playhead <= seg.end);
  }, [segments, playhead]);

  const activeDialogue = activeDialogueIndex >= 0 ? segments[activeDialogueIndex] : null;

  const filteredDialogues = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const transTarget = project?.translationTarget ?? 'zh';
    const items: Array<{ seg: Dialogue; origIndex: number }> = [];
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (dialogueScope === 'near' && !q) {
        if (seg.end < start - 15 || seg.start > end + 15) continue;
      }
      if (q) {
        const trans = (seg.translations?.[transTarget] ?? '').toLowerCase();
        if (!seg.text.toLowerCase().includes(q) && !trans.includes(q)) continue;
      }
      items.push({ seg, origIndex: i });
    }
    return items;
  }, [dialogueScope, end, project?.translationTarget, searchQuery, segments, start]);

  if (!trimTarget || !source || !project) return null;

  const nearIn = Math.abs(playhead - start) < 0.045;
  const nearOut = Math.abs(playhead - end) < 0.045;
  const outsideRange = playhead < start - 0.03 || playhead > end + 0.03;

  const stageStatusLabel = nearIn
    ? '入点帧'
    : nearOut
      ? '真实出点帧'
      : outsideRange
        ? '选区外预览'
        : `第 ${Math.round(playhead * 25)} 帧`;

  const activePlayLabel =
    playMode === 'range'
      ? loop
        ? `循环试看 ${speed}x`
        : `选区试看 ${speed}x`
      : playMode === 'free'
        ? `自由播放 ${speed}x`
        : playMode === 'prerollIn'
          ? '开头 2s'
          : '结尾 2s';

  const applyZoomPreset = (preset: Exclude<ZoomPreset, 'custom'>) => {
    setZoomPreset(preset);
    const span = preset === 'full' ? duration : Number(preset);
    const vp = computeCenteredViewport(start, end, duration, span);
    setViewMin(vp.viewMin);
    setViewMax(vp.viewMax);
  };

  const commitTimeField = (field: 'in' | 'out') => {
    const parsed = parseTrimTimecode(timeFieldDraft);
    setEditingTimeField(null);
    if (parsed === null) return;
    if (field === 'in') applySmartStart(parsed);
    else applySmartEnd(parsed);
  };

  const handleReset = () => {
    stopPlayback();
    setStart(origState.start);
    setEnd(origState.end);
    setRole(origState.role);
    setReason(origState.reason);
    seekTo(origState.start, true);
    showToast('已还原到打开时的原始区间');
  };

  const isTimelineClipMode = trimTarget.kind === 'timelineClip' && !!existingClip;
  const showNextSaveBtn = isTimelineClipMode && Boolean(continuity?.nextClip);

  return (
    <ModalBackdrop onDismiss={requestClose}>
      <div
        className="dc-modal"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 'min(1040px, 94vw)',
          height: 'min(740px, 92vh)',
          position: 'relative'
        }}
      >
        {/* 1. Header */}
        <div
          style={{
            padding: '10px 16px',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexShrink: 0
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <Scissors size={15} color="var(--accent)" style={{ flexShrink: 0 }} />
            <strong className="truncate" style={{ fontSize: 13.5 }}>
              片段入出点精修 · EP{String(source.episode).padStart(2, '0')} ·{' '}
              {SourceLanguageHelper.sourceDisplayName(source)}
            </strong>
            <span
              className="dc-badge mono"
              style={{
                background: 'color-mix(in srgb, var(--accent) 14%, transparent)',
                color: 'var(--accent)',
                fontWeight: 700,
                flexShrink: 0
              }}
            >
              片长 {(end - start).toFixed(1)}s
            </span>
            {isDirty && (
              <span
                className="dc-badge"
                style={{
                  background: 'color-mix(in srgb, var(--warning) 16%, transparent)',
                  color: 'var(--warning)',
                  flexShrink: 0
                }}
              >
                未保存修改
              </span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
            {isTimelineClipMode && continuity && continuity.totalClips > 1 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <button
                  className="dc-btn dc-btn-xs"
                  disabled={!continuity.prevClip || submitting}
                  onClick={() => requestSwitchClip(continuity.prevClip)}
                >
                  <ChevronLeft size={12} />
                  上一条
                </button>
                <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-secondary)', padding: '0 3px' }}>
                  第 {continuity.currentIndex + 1} / {continuity.totalClips} 段
                </span>
                <button
                  className="dc-btn dc-btn-xs"
                  disabled={!continuity.nextClip || submitting}
                  onClick={() => requestSwitchClip(continuity.nextClip)}
                >
                  下一条
                  <ChevronRight size={12} />
                </button>
              </div>
            )}
            <button
              disabled={submitting}
              onClick={requestClose}
              style={{
                color: 'var(--text-secondary)',
                width: 26,
                height: 26,
                borderRadius: 6,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center'
              }}
              title="关闭 (Esc)"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* 2. Upper Split: Left 9:16 Stage + Right Full-Episode Dialogues */}
        <div
          style={{
            flex: 1,
            minHeight: 0,
            display: 'flex',
            borderBottom: '1px solid var(--border)'
          }}
        >
          {/* Upper Left: Vertical-Friendly Video Preview */}
          <div
            style={{
              width: 276,
              flexShrink: 0,
              padding: 12,
              background: 'var(--panel)',
              borderRight: '1px solid var(--border)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              minHeight: 0
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                fontSize: 11.5,
                color: 'var(--text-secondary)'
              }}
            >
              <span style={{ fontWeight: 600 }}>实时画面预览</span>
              {segments.length > 0 && (
                <label
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    cursor: 'pointer'
                  }}
                >
                  <input
                    type="checkbox"
                    checked={showSubOverlay}
                    onChange={(e) => setShowSubOverlay(e.target.checked)}
                    style={{ accentColor: 'var(--accent)' }}
                  />
                  <span>画面字幕</span>
                </label>
              )}
            </div>

            <div
              onClick={() => startPlayback('range')}
              style={{
                flex: 1,
                minHeight: 0,
                background: 'var(--stage-bg)',
                borderRadius: 8,
                overflow: 'hidden',
                position: 'relative',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                boxShadow: nearIn
                  ? 'inset 0 0 0 2px var(--success)'
                  : nearOut
                    ? 'inset 0 0 0 2px var(--warning)'
                    : 'inset 0 0 0 1px rgba(255,255,255,0.08)'
              }}
              title="点击试看/暂停选中区间"
            >
              <video
                ref={videoRef}
                src={fallbackSrc ?? toMediaURL(source.path)}
                playsInline
                preload="auto"
                onLoadedMetadata={(e) => {
                  setPreviewError(null);
                  e.currentTarget.playbackRate = speedRef.current;
                  const targetT = pendingSeekRef.current ?? playheadRef.current;
                  try {
                    e.currentTarget.currentTime = targetT;
                  } catch {
                    // ignore
                  }
                }}
                onError={() => {
                  stopPlayback();
                  if (!fallbackAttemptedRef.current && source?.path) {
                    fallbackAttemptedRef.current = true;
                    const originPath = source.path;
                    void window.dramacut
                      .resolvePlayableOverlayProxy(originPath, false)
                      .then((resolved) => {
                        if (currentSourcePathRef.current !== originPath) return;
                        if (resolved && resolved !== originPath) {
                          setFallbackSrc(
                            resolved.startsWith('dramacut-media://')
                              ? resolved
                              : toMediaURL(resolved)
                          );
                        } else {
                          setPreviewError('当前视频编码暂无法在内置预览窗口播放（仍可通过时间轴与台词调整入出点）');
                        }
                      })
                      .catch(() => {
                        if (currentSourcePathRef.current !== originPath) return;
                        setPreviewError('当前视频编码暂无法在内置预览窗口播放（仍可通过时间轴与台词调整入出点）');
                      });
                  } else {
                    setPreviewError('当前视频编码暂无法在内置预览窗口播放（仍可通过时间轴与台词调整入出点）');
                  }
                }}
                style={{ width: '100%', height: '100%', objectFit: 'contain' }}
              />
              {previewError && (
                <div
                  style={{
                    position: 'absolute',
                    inset: 12,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    textAlign: 'center',
                    padding: 10,
                    borderRadius: 6,
                    background: 'rgba(9, 13, 22, 0.84)',
                    color: '#F8FAFC',
                    fontSize: 11,
                    lineHeight: 1.5,
                    pointerEvents: 'none'
                  }}
                >
                  {previewError}
                </div>
              )}

              {/* Top-left frame status badge */}
              <div
                className="mono"
                style={{
                  position: 'absolute',
                  top: 7,
                  left: 7,
                  padding: '2px 7px',
                  borderRadius: 5,
                  background: nearIn
                    ? 'rgba(16, 185, 129, 0.85)'
                    : nearOut
                      ? 'rgba(217, 119, 6, 0.88)'
                      : 'rgba(0, 0, 0, 0.68)',
                  color: '#fff',
                  fontSize: 10.5,
                  fontWeight: 600,
                  pointerEvents: 'none'
                }}
              >
                {stageStatusLabel}
              </div>

              {/* Top-right live playback mode badge */}
              {isPlaying && (
                <div
                  className="mono"
                  style={{
                    position: 'absolute',
                    top: 7,
                    right: 7,
                    padding: '2px 7px',
                    borderRadius: 5,
                    background: 'var(--accent)',
                    color: 'var(--accent-contrast)',
                    fontSize: 10.5,
                    fontWeight: 700,
                    pointerEvents: 'none'
                  }}
                >
                  {activePlayLabel}
                </div>
              )}

              {/* Optional live subtitle overlay */}
              {showSubOverlay && activeDialogue && (
                <div
                  style={{
                    position: 'absolute',
                    left: 8,
                    right: 8,
                    bottom: 34,
                    padding: '5px 8px',
                    borderRadius: 6,
                    background: 'rgba(0, 0, 0, 0.72)',
                    color: '#fff',
                    textAlign: 'center',
                    pointerEvents: 'none',
                    lineHeight: 1.35
                  }}
                >
                  {project.showTranslation &&
                    activeDialogue.translations?.[project.translationTarget] && (
                      <div style={{ fontSize: 11.5, fontWeight: 600 }}>
                        {activeDialogue.translations?.[project.translationTarget]}
                      </div>
                    )}
                  <div
                    style={{
                      fontSize: 10,
                      color: 'rgba(255,255,255,0.78)',
                      marginTop:
                        project.showTranslation &&
                        activeDialogue.translations?.[project.translationTarget]
                          ? 2
                          : 0,
                      display: '-webkit-box',
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: 'vertical',
                      overflow: 'hidden'
                    }}
                  >
                    {activeDialogue.text}
                  </div>
                </div>
              )}

              {/* Bottom timecode bar */}
              <div
                className="mono"
                style={{
                  position: 'absolute',
                  bottom: 7,
                  left: 7,
                  right: 7,
                  padding: '2px 8px',
                  borderRadius: 5,
                  background: 'rgba(0, 0, 0, 0.72)',
                  color: '#fff',
                  fontSize: 11,
                  display: 'flex',
                  justifyContent: 'space-between',
                  pointerEvents: 'none'
                }}
              >
                <span>
                  {formatTrimClock(playhead)} / {formatTrimClock(duration)}
                </span>
                <span style={{ opacity: 0.78 }}>
                  {source.width && source.height ? `${source.width}×${source.height}` : ''}
                </span>
              </div>
            </div>

            {/* Neighbor continuity bar (timelineClip mode) */}
            {isTimelineClipMode && continuity && (
              <div
                style={{
                  padding: '5px 8px',
                  borderRadius: 6,
                  background: continuity.hasOverlap
                    ? 'color-mix(in srgb, var(--warning) 12%, var(--card))'
                    : 'var(--card)',
                  border: continuity.hasOverlap
                    ? '1px solid color-mix(in srgb, var(--warning) 50%, transparent)'
                    : '1px solid var(--border)',
                  fontSize: 11,
                  color: continuity.hasOverlap ? 'var(--warning)' : 'var(--text-secondary)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6
                }}
              >
                <span className="truncate" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  {continuity.hasOverlap && <AlertTriangle size={12} style={{ flexShrink: 0 }} />}
                  {continuity.message}
                </span>
                <span
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: 999,
                    flexShrink: 0,
                    background: continuity.hasOverlap ? 'var(--warning)' : 'var(--success)'
                  }}
                />
              </div>
            )}
          </div>

          {/* Upper Right: Searchable Full-Episode Dialogue & Clip Metadata */}
          <div
            style={{
              flex: 1,
              minWidth: 0,
              minHeight: 0,
              display: 'flex',
              flexDirection: 'column',
              padding: 12,
              gap: 8,
              background: 'var(--surface)'
            }}
          >
            {/* Dialogue header toolbar */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                flexWrap: 'wrap'
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ fontSize: 12.5, fontWeight: 600 }}>台词辅助定位与对齐</span>
                <span
                  className="dc-badge mono"
                  style={{ background: 'var(--card-secondary)', color: 'var(--text-secondary)' }}
                >
                  {filteredDialogues.length} / {segments.length} 句
                </span>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                {/* Scope toggle */}
                <div
                  style={{
                    display: 'inline-flex',
                    padding: 2,
                    borderRadius: 6,
                    background: 'var(--card-secondary)',
                    border: '1px solid var(--border)'
                  }}
                >
                  <button
                    onClick={() => setDialogueScope('all')}
                    style={{
                      padding: '2px 8px',
                      borderRadius: 4,
                      fontSize: 11,
                      fontWeight: dialogueScope === 'all' ? 600 : 400,
                      background: dialogueScope === 'all' ? 'var(--card)' : 'transparent',
                      color:
                        dialogueScope === 'all' ? 'var(--text-primary)' : 'var(--text-secondary)'
                    }}
                  >
                    全集台词
                  </button>
                  <button
                    onClick={() => setDialogueScope('near')}
                    style={{
                      padding: '2px 8px',
                      borderRadius: 4,
                      fontSize: 11,
                      fontWeight: dialogueScope === 'near' ? 600 : 400,
                      background: dialogueScope === 'near' ? 'var(--card)' : 'transparent',
                      color:
                        dialogueScope === 'near' ? 'var(--text-primary)' : 'var(--text-secondary)'
                    }}
                  >
                    仅附近 (±15s)
                  </button>
                </div>

                {/* Breath padding toggle */}
                <label
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '3px 8px',
                    borderRadius: 6,
                    fontSize: 11,
                    background: 'var(--card-secondary)',
                    border: '1px solid var(--border)',
                    color: 'var(--text-primary)',
                    cursor: 'pointer'
                  }}
                  title="选句、设起点/终点及吸附台词时自动留出 ±0.15s 气口，防止 ASR 切掉半个字"
                >
                  <input
                    type="checkbox"
                    checked={breathPad}
                    onChange={(e) => setBreathPad(e.target.checked)}
                    style={{ accentColor: 'var(--accent)' }}
                  />
                  <span>气口留边 ±{TRIM_BREATH_PAD}s</span>
                </label>
              </div>
            </div>

            {/* Search bar */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <div style={{ position: 'relative', flex: 1 }}>
                <Search
                  size={13}
                  style={{
                    position: 'absolute',
                    left: 9,
                    top: '50%',
                    transform: 'translateY(-50%)',
                    color: 'var(--text-tertiary)',
                    pointerEvents: 'none'
                  }}
                />
                <input
                  className="dc-input"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="搜索原语或译文台词，快速定位整集任意位置…"
                  style={{ paddingLeft: 28, paddingRight: searchQuery ? 26 : 10 }}
                />
                {searchQuery && (
                  <button
                    onClick={() => setSearchQuery('')}
                    style={{
                      position: 'absolute',
                      right: 6,
                      top: '50%',
                      transform: 'translateY(-50%)',
                      color: 'var(--text-tertiary)'
                    }}
                    title="清空搜索"
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
              <span style={{ fontSize: 11, color: 'var(--text-tertiary)', whiteSpace: 'nowrap' }}>
                点句跳转 · Shift+点连选多句
              </span>
            </div>

            {/* Scrollable dialogue cards */}
            <div
              ref={dialogueListRef}
              style={{
                flex: 1,
                minHeight: 0,
                overflowY: 'auto',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                paddingRight: 2
              }}
            >
              {segments.length === 0 ? (
                <div
                  style={{
                    padding: 28,
                    textAlign: 'center',
                    color: 'var(--text-tertiary)',
                    fontSize: 12
                  }}
                >
                  当前素材暂无转写台词，可直接拖拽下方波形时间轴修剪入出点
                </div>
              ) : filteredDialogues.length === 0 ? (
                <div
                  style={{
                    padding: 28,
                    textAlign: 'center',
                    color: 'var(--text-tertiary)',
                    fontSize: 12
                  }}
                >
                  没有匹配的台词记录
                </div>
              ) : (
                filteredDialogues.map(({ seg, origIndex }) => {
                  const inSelected = seg.end >= start + 0.04 && seg.start <= end - 0.04;
                  const isCurrent = activeDialogueIndex === origIndex;
                  const transText = project.showTranslation
                    ? seg.translations?.[project.translationTarget]
                    : undefined;
                  const roseColor = isDark ? '#FB7185' : '#E11D48';

                  return (
                    <div
                      key={`${seg.start}-${origIndex}`}
                      data-seg-idx={origIndex}
                      onClick={(ev) => {
                        if (ev.shiftKey && lastClickedDialogueIdx !== null) {
                          const range = computeDialogueRangeSelection(
                            segments,
                            lastClickedDialogueIdx,
                            origIndex,
                            duration,
                            breathPad
                          );
                          if (range) {
                            stopPlayback();
                            setStart(range.start);
                            setEnd(range.end);
                            seekTo(range.start, true);
                            showToast(
                              `已连选多句：${formatTrimClock(range.start)} – ${formatTrimClock(range.end)}`
                            );
                          }
                          return;
                        }
                        setLastClickedDialogueIdx(origIndex);
                        stopPlayback();
                        seekTo(seg.start, true);
                      }}
                      style={{
                        padding: '7px 9px',
                        borderRadius: 7,
                        background: inSelected
                          ? 'color-mix(in srgb, var(--accent) 11%, transparent)'
                          : 'var(--card)',
                        border: isCurrent
                          ? `1.5px solid ${roseColor}`
                          : inSelected
                            ? '1px solid color-mix(in srgb, var(--accent) 48%, transparent)'
                            : '1px solid var(--border)',
                        cursor: 'pointer'
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 6,
                          marginBottom: 3
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                          {isCurrent && (
                            <span
                              style={{
                                width: 6,
                                height: 6,
                                borderRadius: 999,
                                background: roseColor,
                                flexShrink: 0
                              }}
                              title="当前播放头所在句"
                            />
                          )}
                          <span
                            className="mono"
                            style={{
                              fontSize: 10.5,
                              color: isCurrent ? roseColor : 'var(--text-tertiary)',
                              fontWeight: isCurrent ? 700 : 400
                            }}
                          >
                            {formatTrimClock(seg.start)} – {formatTrimClock(seg.end)}
                          </span>
                          {inSelected && (
                            <span
                              style={{
                                fontSize: 10,
                                padding: '0 5px',
                                borderRadius: 4,
                                background: 'var(--accent)',
                                color: 'var(--accent-contrast)',
                                fontWeight: 600
                              }}
                            >
                              已包含
                            </span>
                          )}
                        </div>

                        <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                          <button
                            className="dc-btn dc-btn-xs"
                            title="从本句开始自由播放（不受选区终点限制）"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              setLastClickedDialogueIdx(origIndex);
                              startPlayback('free', seg.start);
                            }}
                          >
                            <Play size={10} fill="currentColor" />
                            听
                          </button>
                          <button
                            className="dc-btn dc-btn-xs"
                            style={{
                              color: 'var(--accent)',
                              borderColor: 'color-mix(in srgb, var(--accent) 45%, transparent)'
                            }}
                            title="一键将本句设为完整选区"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              setLastClickedDialogueIdx(origIndex);
                              const range = computeDialogueRangeSelection(
                                segments,
                                origIndex,
                                origIndex,
                                duration,
                                breathPad
                              );
                              if (range) {
                                stopPlayback();
                                setStart(range.start);
                                setEnd(range.end);
                                seekTo(range.start, true);
                                showToast(
                                  breathPad ? `已选中该句并自动留边 ±${TRIM_BREATH_PAD}s` : '已精确选中该句'
                                );
                              }
                            }}
                          >
                            选此句
                          </button>
                          <button
                            className="dc-btn dc-btn-xs"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              setLastClickedDialogueIdx(origIndex);
                              const pad = breathPad ? TRIM_BREATH_PAD : 0;
                              applySmartStart(Math.max(0, seg.start - pad));
                            }}
                          >
                            [ 起点
                          </button>
                          <button
                            className="dc-btn dc-btn-xs"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              setLastClickedDialogueIdx(origIndex);
                              const pad = breathPad ? TRIM_BREATH_PAD : 0;
                              applySmartEnd(Math.min(duration, seg.end + pad));
                            }}
                          >
                            终点 ]
                          </button>
                        </div>
                      </div>
                      <div style={{ fontSize: 12, lineHeight: 1.38 }}>{seg.text}</div>
                      {transText && (
                        <div style={{ fontSize: 11.5, color: 'var(--accent)', marginTop: 2 }}>
                          {transText}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {/* Unified Role + Reason Metadata Bar (no duplicated reason banner) */}
            <div
              style={{
                paddingTop: 8,
                borderTop: '1px solid var(--border)',
                display: 'flex',
                alignItems: 'center',
                gap: 8
              }}
            >
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: 999,
                    background: roleColor(role, palette)
                  }}
                />
                <select
                  className="dc-select"
                  value={role}
                  onChange={(e) => setRole(e.target.value as NarrativeRole)}
                  title="片段叙事角色"
                  style={{ fontWeight: 600 }}
                >
                  {NARRATIVE_ROLES.map((r) => (
                    <option key={r} value={r}>
                      {NARRATIVE_ROLE_LABELS[r]}
                    </option>
                  ))}
                </select>
              </div>
              <input
                className="dc-input"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="片段备注 / 看点说明…"
                style={{ flex: 1, minWidth: 0 }}
              />
            </div>
          </div>
        </div>

        {/* 3. Lower Full-Width Precision Waveform & Dual-Handle Timeline */}
        <div
          style={{
            flexShrink: 0,
            padding: '10px 14px',
            background: 'var(--panel)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8
          }}
        >
          {/* Transport + Zoom Toolbar */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              flexWrap: 'wrap'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
              <button
                className="dc-btn dc-btn-primary dc-btn-xs"
                onClick={() => startPlayback('range')}
              >
                {isPlaying && playMode === 'range' ? (
                  <Pause size={12} />
                ) : (
                  <Play size={12} fill="currentColor" />
                )}
                {isPlaying && playMode === 'range' ? '暂停 (Space)' : '试看选区 (Space)'}
              </button>

              <button
                className="dc-btn dc-btn-xs"
                style={
                  isPlaying && playMode === 'free'
                    ? {
                        background: 'color-mix(in srgb, var(--accent) 16%, transparent)',
                        borderColor: 'var(--accent)',
                        color: 'var(--accent)',
                        fontWeight: 600
                      }
                    : undefined
                }
                onClick={() => startPlayback('free')}
                title="从当前播放头连续播放，不受选区终点限制，方便听前后剧情 (Shift+Space)"
              >
                {isPlaying && playMode === 'free' ? <Pause size={11} /> : <Play size={11} />}
                {isPlaying && playMode === 'free' ? '暂停自由播' : '自由播放'}
              </button>

              <div style={{ width: 1, height: 16, background: 'var(--border)', margin: '0 2px' }} />

              <button
                className="dc-btn dc-btn-xs"
                onClick={() => startPlayback('prerollIn')}
                title="从起点播放 2 秒，快速检查入点有没有吞字"
              >
                开头 2s
              </button>
              <button
                className="dc-btn dc-btn-xs"
                onClick={() => startPlayback('prerollOut')}
                title="从终点前 2 秒播到终点，快速检验收尾节奏"
              >
                结尾 2s
              </button>

              <button
                className="dc-btn dc-btn-xs"
                style={
                  loop
                    ? {
                        background: 'color-mix(in srgb, var(--accent) 16%, transparent)',
                        borderColor: 'var(--accent)',
                        color: 'var(--accent)',
                        fontWeight: 600
                      }
                    : undefined
                }
                onClick={() => setLoop((v) => !v)}
                title="试看选区时循环播放"
              >
                <Repeat size={11} />
                循环
              </button>

              <select
                className="dc-select mono"
                value={speed}
                onChange={(e) => setSpeed(Number(e.target.value) || 1)}
                title="试看倍速"
                style={{ padding: '2px 6px', fontSize: 11 }}
              >
                {PLAYBACK_SPEEDS.map((sp) => (
                  <option key={sp} value={sp}>
                    {sp.toFixed(1)}x
                  </option>
                ))}
              </select>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              {snapFeedback ? (
                <span className="mono" style={{ fontSize: 11, color: 'var(--accent)', fontWeight: 600 }}>
                  {snapFeedback}
                </span>
              ) : waveformLoading ? (
                <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>正在提取音频波形…</span>
              ) : null}

              <button
                className="dc-btn dc-btn-xs"
                style={
                  snapEnabled
                    ? {
                        background: 'color-mix(in srgb, var(--accent) 16%, transparent)',
                        borderColor: 'var(--accent)',
                        color: 'var(--accent)',
                        fontWeight: 600
                      }
                    : undefined
                }
                onClick={() => setSnapEnabled((v) => !v)}
                title="拖拽把手时自动吸附台词边界（拖拽时按住 Alt 可临时关闭）"
              >
                <Magnet size={11} />
                吸附台词
              </button>

              <button
                className="dc-btn dc-btn-xs"
                onClick={() => {
                  const vp = computeCenteredViewport(start, end, duration, viewMax - viewMin);
                  setViewMin(vp.viewMin);
                  setViewMax(vp.viewMax);
                }}
                title="将时间轴视野居中到当前选区"
              >
                <Crosshair size={11} />
                居中选区
              </button>

              <div
                style={{
                  display: 'inline-flex',
                  padding: 2,
                  borderRadius: 6,
                  background: 'var(--card-secondary)',
                  border: '1px solid var(--border)'
                }}
              >
                {(
                  [
                    ['10', '±5s'],
                    ['30', '±15s'],
                    ['60', '±30s'],
                    ['full', '全片']
                  ] as const
                ).map(([key, label]) => {
                  const active = zoomPreset === key;
                  return (
                    <button
                      key={key}
                      onClick={() => applyZoomPreset(key)}
                      style={{
                        padding: '2px 7px',
                        borderRadius: 4,
                        fontSize: 11,
                        fontWeight: active ? 600 : 400,
                        background: active ? 'var(--card)' : 'transparent',
                        color: active ? 'var(--text-primary)' : 'var(--text-secondary)'
                      }}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Interactive Waveform + Dual-Handle Canvas */}
          <div>
            <div
              ref={timelineWrapRef}
              onPointerDown={handleTimelinePointerDown}
              onPointerMove={handleTimelinePointerMove}
              onPointerUp={handleTimelinePointerUp}
              onPointerCancel={handleTimelinePointerUp}
              style={{
                position: 'relative',
                height: 106,
                borderRadius: 8,
                overflow: 'hidden',
                border: '1px solid var(--border)',
                cursor: 'pointer',
                userSelect: 'none'
              }}
            >
              <canvas
                ref={timelineCanvasRef}
                style={{ width: '100%', height: '100%', display: 'block' }}
              />
              {dragTooltip && (
                <div
                  className="mono"
                  style={{
                    position: 'absolute',
                    top: 5,
                    left: dragTooltip.x,
                    padding: '2px 7px',
                    borderRadius: 5,
                    background: '#0F172A',
                    color: '#fff',
                    fontSize: 11,
                    fontWeight: 600,
                    pointerEvents: 'none',
                    boxShadow: '0 4px 12px rgba(0,0,0,0.35)'
                  }}
                >
                  {dragTooltip.text}
                </div>
              )}
            </div>

            {/* Minimap / Overview Pan Strip */}
            <div
              ref={minimapWrapRef}
              onPointerDown={(ev) => {
                minimapDraggingRef.current = true;
                minimapWrapRef.current?.setPointerCapture(ev.pointerId);
                panMinimapToClientX(ev.clientX);
              }}
              onPointerMove={(ev) => {
                if (minimapDraggingRef.current) panMinimapToClientX(ev.clientX);
              }}
              onPointerUp={() => {
                minimapDraggingRef.current = false;
              }}
              onPointerCancel={() => {
                minimapDraggingRef.current = false;
              }}
              title="拖动高亮窗框平移整集视野"
              style={{
                marginTop: 5,
                position: 'relative',
                height: 11,
                borderRadius: 999,
                background: 'var(--card-secondary)',
                border: '1px solid var(--border)',
                overflow: 'hidden',
                cursor: 'pointer'
              }}
            >
              <div
                style={{
                  position: 'absolute',
                  top: 0,
                  bottom: 0,
                  left: `${(start / duration) * 100}%`,
                  width: `${Math.max(0.8, ((end - start) / duration) * 100)}%`,
                  background: 'var(--accent)',
                  opacity: 0.45,
                  pointerEvents: 'none'
                }}
              />
              <div
                style={{
                  position: 'absolute',
                  top: 0,
                  bottom: 0,
                  left: `${(viewMin / duration) * 100}%`,
                  width: `${Math.max(3, ((viewMax - viewMin) / duration) * 100)}%`,
                  borderRadius: 999,
                  border: '1.5px solid var(--text-secondary)',
                  background: 'rgba(128,128,128,0.16)',
                  pointerEvents: 'none'
                }}
              />
            </div>
          </div>

          {/* Precision In / Out Stepper Cards */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            {/* In Card */}
            <div
              style={{
                padding: '6px 10px',
                borderRadius: 7,
                background: 'var(--card)',
                border: '1px solid var(--border)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 6,
                flexWrap: 'wrap'
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ fontSize: 11.5, color: 'var(--text-secondary)', fontWeight: 500 }}>
                  起点 (In)
                </span>
                {editingTimeField === 'in' ? (
                  <input
                    autoFocus
                    className="dc-input mono"
                    value={timeFieldDraft}
                    onChange={(e) => setTimeFieldDraft(e.target.value)}
                    onBlur={() => commitTimeField('in')}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) commitTimeField('in');
                      if (e.key === 'Escape') setEditingTimeField(null);
                    }}
                    style={{ width: 76, padding: '2px 6px', textAlign: 'center' }}
                  />
                ) : (
                  <button
                    className="mono"
                    title="单击跳转起点帧 · 双击手动输入时间"
                    onClick={() => {
                      if (inClickTimerRef.current) window.clearTimeout(inClickTimerRef.current);
                      inClickTimerRef.current = window.setTimeout(() => {
                        stopPlayback();
                        seekTo(start, true);
                      }, 180);
                    }}
                    onDoubleClick={() => {
                      if (inClickTimerRef.current) window.clearTimeout(inClickTimerRef.current);
                      setTimeFieldDraft(formatTrimClock(start));
                      setEditingTimeField('in');
                    }}
                    style={{
                      fontSize: 12.5,
                      fontWeight: 700,
                      color: 'var(--accent)',
                      background: 'color-mix(in srgb, var(--accent) 12%, transparent)',
                      padding: '2px 6px',
                      borderRadius: 5
                    }}
                  >
                    {formatTrimClock(start)}
                  </button>
                )}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                <button className="dc-btn dc-btn-xs mono" onClick={() => applySmartStart(start - 0.5)}>
                  -0.5s
                </button>
                <button className="dc-btn dc-btn-xs mono" onClick={() => applySmartStart(start - 0.1)}>
                  -0.1s
                </button>
                <button
                  className="dc-btn dc-btn-xs mono"
                  title="前移 1 帧 (0.04s)"
                  onClick={() => applySmartStart(start - TRIM_FRAME_STEP)}
                >
                  -1帧
                </button>
                <button
                  className="dc-btn dc-btn-xs mono"
                  title="后移 1 帧 (0.04s)"
                  onClick={() => applySmartStart(start + TRIM_FRAME_STEP)}
                >
                  +1帧
                </button>
                <button className="dc-btn dc-btn-xs mono" onClick={() => applySmartStart(start + 0.1)}>
                  +0.1s
                </button>
                <button className="dc-btn dc-btn-xs mono" onClick={() => applySmartStart(start + 0.5)}>
                  +0.5s
                </button>
                <button
                  className="dc-btn dc-btn-xs"
                  style={{
                    color: 'var(--accent)',
                    borderColor: 'color-mix(in srgb, var(--accent) 50%, transparent)'
                  }}
                  onClick={() => applySmartStart(playhead)}
                >
                  设为起点 [
                </button>
              </div>
            </div>

            {/* Out Card */}
            <div
              style={{
                padding: '6px 10px',
                borderRadius: 7,
                background: 'var(--card)',
                border: '1px solid var(--border)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 6,
                flexWrap: 'wrap'
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ fontSize: 11.5, color: 'var(--text-secondary)', fontWeight: 500 }}>
                  终点 (Out)
                </span>
                {editingTimeField === 'out' ? (
                  <input
                    autoFocus
                    className="dc-input mono"
                    value={timeFieldDraft}
                    onChange={(e) => setTimeFieldDraft(e.target.value)}
                    onBlur={() => commitTimeField('out')}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) commitTimeField('out');
                      if (e.key === 'Escape') setEditingTimeField(null);
                    }}
                    style={{ width: 76, padding: '2px 6px', textAlign: 'center' }}
                  />
                ) : (
                  <button
                    className="mono"
                    title="单击跳转真实终点帧 · 双击手动输入时间"
                    onClick={() => {
                      if (outClickTimerRef.current) window.clearTimeout(outClickTimerRef.current);
                      outClickTimerRef.current = window.setTimeout(() => {
                        stopPlayback();
                        seekTo(end, true);
                      }, 180);
                    }}
                    onDoubleClick={() => {
                      if (outClickTimerRef.current) window.clearTimeout(outClickTimerRef.current);
                      setTimeFieldDraft(formatTrimClock(end));
                      setEditingTimeField('out');
                    }}
                    style={{
                      fontSize: 12.5,
                      fontWeight: 700,
                      color: 'var(--accent)',
                      background: 'color-mix(in srgb, var(--accent) 12%, transparent)',
                      padding: '2px 6px',
                      borderRadius: 5
                    }}
                  >
                    {formatTrimClock(end)}
                  </button>
                )}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                <button className="dc-btn dc-btn-xs mono" onClick={() => applySmartEnd(end - 0.5)}>
                  -0.5s
                </button>
                <button className="dc-btn dc-btn-xs mono" onClick={() => applySmartEnd(end - 0.1)}>
                  -0.1s
                </button>
                <button
                  className="dc-btn dc-btn-xs mono"
                  title="前移 1 帧并停在真实终点帧"
                  onClick={() => applySmartEnd(end - TRIM_FRAME_STEP)}
                >
                  -1帧
                </button>
                <button
                  className="dc-btn dc-btn-xs mono"
                  title="后移 1 帧并停在真实终点帧"
                  onClick={() => applySmartEnd(end + TRIM_FRAME_STEP)}
                >
                  +1帧
                </button>
                <button className="dc-btn dc-btn-xs mono" onClick={() => applySmartEnd(end + 0.1)}>
                  +0.1s
                </button>
                <button className="dc-btn dc-btn-xs mono" onClick={() => applySmartEnd(end + 0.5)}>
                  +0.5s
                </button>
                <button
                  className="dc-btn dc-btn-xs"
                  style={{
                    color: 'var(--accent)',
                    borderColor: 'color-mix(in srgb, var(--accent) 50%, transparent)'
                  }}
                  onClick={() => applySmartEnd(playhead)}
                >
                  设为终点 ]
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* 4. Footer */}
        <div
          style={{
            padding: '9px 14px',
            borderTop: '1px solid var(--border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexShrink: 0,
            background: 'var(--surface)'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <button
              className="dc-btn dc-btn-xs"
              disabled={!isDirty || submitting}
              onClick={handleReset}
            >
              <RotateCcw size={11} />
              还原原区间
            </button>
            <span className="truncate" style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
              Space 试看选区 · Shift+Space 自由播 · ←/→ ±1帧（Shift ±0.5s）· [ / ] 设入出点 · 滚轮缩放
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
            <button className="dc-btn" disabled={submitting} onClick={requestClose}>
              取消
            </button>
            <button
              className="dc-btn dc-btn-primary"
              disabled={submitting}
              onClick={() => void handleSave()}
            >
              {submitting
                ? '保存中…'
                : isTimelineClipMode
                  ? '保存精修区间'
                  : '追加到初剪时间线'}
            </button>
            {showNextSaveBtn && continuity?.nextClip && (
              <button
                className="dc-btn"
                disabled={submitting}
                style={{
                  borderColor: 'var(--accent)',
                  color: 'var(--accent)',
                  fontWeight: 600
                }}
                onClick={() =>
                  void handleSave({ switchTo: makeClipTarget(continuity.nextClip!) })
                }
              >
                保存并下一条
                <ChevronRight size={13} />
              </button>
            )}
          </div>
        </div>

        {/* Subtle inline feedback toast */}
        {toastMsg && (
          <div
            style={{
              position: 'absolute',
              bottom: 54,
              left: '50%',
              transform: 'translateX(-50%)',
              padding: '5px 14px',
              borderRadius: 999,
              background: '#0F172A',
              color: '#fff',
              fontSize: 11.5,
              fontWeight: 500,
              boxShadow: '0 8px 24px rgba(0,0,0,0.34)',
              pointerEvents: 'none',
              zIndex: 20
            }}
          >
            {toastMsg}
          </div>
        )}

        {/* Dirty confirmation guard overlay */}
        {guardAction && (
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'absolute',
              inset: 0,
              zIndex: 30,
              background: 'rgba(15, 23, 42, 0.45)',
              backdropFilter: 'blur(2px)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center'
            }}
          >
            <div
              style={{
                width: 340,
                padding: 16,
                borderRadius: 10,
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                boxShadow: '0 20px 50px rgba(0,0,0,0.35)',
                display: 'flex',
                flexDirection: 'column',
                gap: 12
              }}
            >
              <strong style={{ fontSize: 13.5 }}>
                {guardAction.kind === 'close' ? '放弃当前精修修改？' : '切换片段前是否保存修改？'}
              </strong>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                你已调整了入出点、角色或备注，直接离开会丢失本次未保存的改动。
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button className="dc-btn dc-btn-xs" disabled={submitting} onClick={() => setGuardAction(null)}>
                  继续编辑
                </button>
                <button
                  className="dc-btn dc-btn-xs dc-btn-danger"
                  disabled={submitting}
                  onClick={() => {
                    const action = guardAction;
                    setGuardAction(null);
                    if (action.kind === 'close') {
                      setTrimTarget(null);
                    } else {
                      setTrimTarget(action.target);
                    }
                  }}
                >
                  放弃修改
                </button>
                <button
                  className="dc-btn dc-btn-primary dc-btn-xs"
                  disabled={submitting}
                  onClick={() => {
                    const action = guardAction;
                    void handleSave(
                      action.kind === 'switchClip' ? { switchTo: action.target } : undefined
                    );
                  }}
                >
                  {guardAction.kind === 'close' ? '保存并关闭' : '保存并切换'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </ModalBackdrop>
  );
};
