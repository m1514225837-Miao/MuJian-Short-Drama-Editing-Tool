import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ClipboardPaste,
  Copy,
  CopyPlus,
  Eye,
  EyeOff,
  Film,
  Flag,
  Layers,
  Link2,
  Lock,
  Magnet,
  Redo2,
  RotateCcw,
  Scissors,
  Trash2,
  Undo2,
  Unlock,
  Volume2,
  VolumeX
} from 'lucide-react';
import type {
  EffectsLayer,
  EffectsLayerOverride,
  EffectsSubtitleConfig,
  EffectsVideoItem,
  SubtitleCue
} from '@shared/types';
import { clock } from '@shared/theme';
import { isComposingEvent, isEditableKeyboardTarget } from '@shared/shortcuts';
import { useClampedMenuPosition } from '../hooks/useClampedMenuPosition';
import {
  EFFECTS_DRAG_MIME,
  MAIN_SEGMENT_SPEED_PRESETS,
  type EffectsDragPayload,
  type TrackTimeInterval,
  type VisualTrackRect,
  clampDragStartOnTrack,
  computeEdgeAutoScrollDelta,
  computePlayheadScrubTime,
  computeTimelineRulerTicks,
  computeVerticalDropInsertIndex,
  formatPlaybackRate,
  getEffectiveLayerForVideo,
  getEffectiveVideoDuration,
  getEffectiveVideoSegments,
  getLayerTrackID,
  groupVisualLayersIntoTracks,
  hasCustomVideoCuts,
  isLayerSpeedAdjustable,
  isLayerVisibleOnVideo,
  normalizePlaybackRate,
  resolveLayerTimeRange,
  segmentEffectiveDuration,
  sortLayerKeyframes,
  trimEffectsLayerLeftEdge
} from '@shared/effects-v2';
import {
  MarkerEditorPopover,
  MultiSelectTimelineBar,
  SegmentFilmstripBackdrop,
  useVideoFilmstrip
} from './EffectsTimelineFilmstrip';
import { useStudioStore } from '../store/useStudioStore';
import { subscribeRendererMediaCacheCleared } from './MediaCover';

const TRACK_HEADER_WIDTH = 210;
const TIMELINE_MIN_ZOOM = 1;
const TIMELINE_MAX_ZOOM = 16;
const MAIN_TRACK_HEIGHT = 46;
const MAIN_CLIP_PAD_TOP = 4;
const MAIN_CLIP_PAD_BOTTOM = 3;

const WaveformStrip: React.FC<{
  peaks: number[];
  color: string;
  opacity?: number;
}> = ({ peaks, color, opacity = 0.28 }) => {
  if (!peaks || peaks.length === 0) return null;
  const n = peaks.length;
  return (
    <svg
      viewBox={`0 0 ${n} 24`}
      preserveAspectRatio="none"
      style={{
        position: 'absolute',
        inset: '2px 2px',
        width: 'calc(100% - 4px)',
        height: 'calc(100% - 4px)',
        pointerEvents: 'none',
        opacity
      }}
    >
      {peaks.map((pk, idx) => {
        const h = Math.max(2, Math.min(22, pk * 22));
        const y = (24 - h) / 2;
        return (
          <rect
            key={idx}
            x={idx + 0.12}
            y={y}
            width={0.74}
            height={h}
            rx={0.3}
            fill={color}
          />
        );
      })}
    </svg>
  );
};

export interface EffectsTimelineProps {
  baseItem: EffectsVideoItem | null;
  layers: EffectsLayer[];
  subtitleConfig?: EffectsSubtitleConfig | null;
  selectedSubtitleCueID?: string | null;
  selectedLayerID: string | null;
  copiedLayerName: string | null;
  shortcutPrefix?: string;
  selectedSegmentIdx: number;
  playhead: number;
  isPlaying?: boolean;
  smartDucking: boolean;
  canUndo: boolean;
  canRedo: boolean;
  draggingEffect: EffectsDragPayload | null;
  onUndo: () => void;
  onRedo: () => void;
  onSelectSegment: (idx: number) => void;
  onSeek: (t: number) => void;
  onScrubStart?: () => void;
  onScrubEnd?: () => void;
  onSelectLayer: (layerID: string | null) => void;
  onSelectSubtitleCue?: (cueID: string | null, seekToCue?: boolean) => void;
  onCommitSubtitleCueTiming?: (cueID: string, patch: { start: number; end: number }) => void;
  onToggleSubtitleEnabled?: (enabled: boolean) => void;
  onCopyLayer: (layerID: string) => void;
  onPasteLayer: () => void;
  onDuplicateLayer: (layerID: string) => void;
  onDuplicateLayerNewTrack?: (layerID: string) => void;
  onDetachLayerToNewTrack?: (layerID: string) => void;
  onSplitLayer: (layerID: string) => void;
  onCommitLayerTiming: (layerID: string, patch: EffectsLayerOverride) => void;
  onToggleLayerVisible: (layerID: string, nextVisible: boolean) => void;
  onToggleLayerLocked: (layerID: string, nextLocked: boolean) => void;
  onToggleTrackVisible?: (trackID: string, nextVisible: boolean) => void;
  onToggleTrackLocked?: (trackID: string, nextLocked: boolean) => void;
  onDeleteTrack?: (trackID: string) => void;
  onMoveLayersToTrackSlot?: (
    layerIDs: string[],
    insertIndex: number,
    timingUpdates?: Array<{ layerID: string; patch: EffectsLayerOverride }>
  ) => void;
  onDeleteLayer: (layerID: string) => void;
  onSplitMain: () => void;
  onDeleteMainSegment: () => void;
  onToggleMainSegmentMute: () => void;
  onSetMainSegmentSpeed: (segIndex: number, playbackRate: number) => void;
  onTrimMainSegment: (segIndex: number, newStart: number, newEnd: number) => void;
  onResetMainCuts: () => void;
  onDropEffectOnTimeline: (payload: EffectsDragPayload, dropTime: number) => void;
  rippleSync?: boolean;
  onToggleRippleSync?: () => void;
  onBatchCommitLayerTiming?: (
    updates: Array<{ layerID: string; patch: EffectsLayerOverride }>,
    actionLabel?: string
  ) => void;
  onBatchDeleteLayers?: (layerIDs: string[]) => void;
  onAddMarker?: (time: number) => void;
  onUpdateMarker?: (
    markerID: string,
    patch: { time?: number; label?: string; color?: string }
  ) => void;
  onDeleteMarker?: (markerID: string) => void;
  modalOpen?: boolean;
}

function layerAccentColor(layer: EffectsLayer): string {
  switch (layer.kind) {
    case 'mosaicMask':
      return '#A855F7';
    case 'dynamicBanner':
      return '#38DEC2';
    case 'text':
      return '#38BDF8';
    case 'audio':
      return '#EC4899';
    case 'media':
    default:
      return '#F59E0B';
  }
}

export const EffectsTimeline: React.FC<EffectsTimelineProps> = ({
  baseItem,
  layers,
  subtitleConfig = null,
  selectedSubtitleCueID = null,
  selectedLayerID,
  copiedLayerName,
  shortcutPrefix = '⌘',
  selectedSegmentIdx,
  playhead,
  isPlaying = false,
  smartDucking,
  canUndo,
  canRedo,
  draggingEffect,
  onUndo,
  onRedo,
  onSelectSegment,
  onSeek,
  onScrubStart,
  onScrubEnd,
  onSelectLayer,
  onSelectSubtitleCue,
  onCommitSubtitleCueTiming,
  onToggleSubtitleEnabled,
  onCopyLayer,
  onPasteLayer,
  onDuplicateLayer,
  onDuplicateLayerNewTrack,
  onDetachLayerToNewTrack,
  onSplitLayer,
  onCommitLayerTiming,
  onToggleLayerVisible,
  onToggleLayerLocked,
  onToggleTrackVisible,
  onToggleTrackLocked,
  onDeleteTrack,
  onMoveLayersToTrackSlot,
  onDeleteLayer,
  onSplitMain,
  onDeleteMainSegment,
  onToggleMainSegmentMute,
  onSetMainSegmentSpeed,
  onTrimMainSegment,
  onResetMainCuts,
  onDropEffectOnTimeline,
  rippleSync = false,
  onToggleRippleSync,
  onBatchCommitLayerTiming,
  onBatchDeleteLayers,
  onAddMarker,
  onUpdateMarker,
  onDeleteMarker,
  modalOpen = false
}) => {
  const scrollViewportRef = useRef<HTMLDivElement>(null);
  const lanesRef = useRef<HTMLDivElement>(null);
  const activeDragCleanupRef = useRef<(() => void) | null>(null);
  const inFlightAudioWaveformsRef = useRef<Set<string>>(new Set());
  const isScrubbingRef = useRef(false);
  const lastScrubClientXRef = useRef(0);
  const lastScrubAltKeyRef = useRef(false);
  const pendingZoomScrollRef = useRef<{ anchorRatio: number; pointerOffsetPx: number } | null>(null);
  const lastScrollSyncRef = useRef(0);
  const [viewportWidth, setViewportWidth] = useState(860);
  const [viewportScrollLeft, setViewportScrollLeft] = useState(0);
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [playheadHover, setPlayheadHover] = useState(false);
  const [scrubSnapAnchor, setScrubSnapAnchor] = useState<number | null>(null);
  const [rulerHoverTime, setRulerHoverTime] = useState<number | null>(null);
  const [dragPreview, setDragPreview] = useState<{
    layerID: string;
    patch: EffectsLayerOverride;
  } | null>(null);
  const [cueDragPreview, setCueDragPreview] = useState<{
    cueID: string;
    start: number;
    end: number;
  } | null>(null);
  const [segDragPreview, setSegDragPreview] = useState<{
    idx: number;
    start: number;
    end: number;
  } | null>(null);
  const [timelineDropTime, setTimelineDropTime] = useState<number | null>(null);
  const [layerContextMenu, setLayerContextMenu] = useState<{
    x: number;
    y: number;
    layerID: string;
  } | null>(null);
  const clampedLayerMenu = useClampedMenuPosition(layerContextMenu, {
    estWidth: 204,
    estHeight: 280
  });
  const [audioWaveforms, setAudioWaveforms] = useState<Record<string, number[]>>({});
  const [waveformCacheEpoch, setWaveformCacheEpoch] = useState(0);
  useEffect(
    () =>
      subscribeRendererMediaCacheCleared(() => {
        inFlightAudioWaveformsRef.current.clear();
        setAudioWaveforms({});
        setWaveformCacheEpoch((n) => n + 1);
      }),
    []
  );
  const [multiSelectedIDs, setMultiSelectedIDs] = useState<string[]>([]);
  const [multiDragPreview, setMultiDragPreview] = useState<Record<string, EffectsLayerOverride> | null>(null);
  const [verticalDragState, setVerticalDragState] = useState<{
    draggedIDs: string[];
    insertIndex: number | null;
    deltaY: number;
    label: string;
  } | null>(null);
  const [marqueeBox, setMarqueeBox] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const [editingMarker, setEditingMarker] = useState<{
    markerID: string;
    x: number;
    y: number;
  } | null>(null);
  const [markerDragPreview, setMarkerDragPreview] = useState<{
    markerID: string;
    time: number;
  } | null>(null);
  const filmstrip = useVideoFilmstrip(baseItem?.path, 36);

  // Clear ephemeral selection/popovers when switching active video item
  useEffect(() => {
    setMultiSelectedIDs([]);
    setEditingMarker(null);
    setLayerContextMenu(null);
    setMarkerDragPreview(null);
  }, [baseItem?.id]);

  // Dismiss marker editor on outside click or Escape
  useEffect(() => {
    if (!editingMarker) return;
    const close = () => setEditingMarker(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [editingMarker]);

  // If external selection (e.g. clicking a layer on Stage) selects a layer outside multi-select, clear multi-select
  useEffect(() => {
    if (
      selectedLayerID &&
      multiSelectedIDs.length > 0 &&
      !multiSelectedIDs.includes(selectedLayerID)
    ) {
      setMultiSelectedIDs([]);
    }
  }, [selectedLayerID, multiSelectedIDs]);

  useEffect(() => {
    const vp = scrollViewportRef.current;
    if (!vp) return;
    const syncWidth = () => {
      const next = Math.max(360, vp.clientWidth);
      setViewportWidth((prev) => (Math.abs(prev - next) >= 1 ? next : prev));
    };
    const onScroll = () => {
      const sl = vp.scrollLeft;
      const maxScroll = Math.max(0, vp.scrollWidth - vp.clientWidth);
      if (
        Math.abs(sl - lastScrollSyncRef.current) >= 120 ||
        sl <= 1 ||
        sl >= Math.max(0, maxScroll - 1)
      ) {
        lastScrollSyncRef.current = sl;
        setViewportScrollLeft(sl);
      }
    };
    syncWidth();
    vp.addEventListener('scroll', onScroll, { passive: true });
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(syncWidth);
      ro.observe(vp);
      return () => {
        vp.removeEventListener('scroll', onScroll);
        ro.disconnect();
      };
    }
    window.addEventListener('resize', syncWidth);
    return () => {
      vp.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', syncWidth);
    };
  }, []);

  useEffect(() => {
    return () => {
      activeDragCleanupRef.current?.();
      activeDragCleanupRef.current = null;
    };
  }, []);

  // Load waveform peaks for independent audio / SFX clips
  const audioWaveformKey = layers
    .filter((l) => l.kind === 'audio')
    .map((l) => `${l.id}:${l.audioPath ?? ''}:${l.builtinSoundPack ?? ''}:${l.builtinSFXSlot ?? ''}`)
    .join('|');

  useEffect(() => {
    let cancelled = false;
    const audioOnly = layers.filter((l) => l.kind === 'audio');
    const activeAudioKeys = new Set(
      audioOnly.map(
        (aLayer) =>
          aLayer.audioPath?.trim() ||
          `builtin:${aLayer.builtinSoundPack ?? '清脆金币收银风'}:${aLayer.builtinSFXSlot ?? '到账提示音'}`
      )
    );
    for (const aLayer of audioOnly) {
      const cacheKey =
        aLayer.audioPath?.trim() ||
        `builtin:${aLayer.builtinSoundPack ?? '清脆金币收银风'}:${aLayer.builtinSFXSlot ?? '到账提示音'}`;
      if (audioWaveforms[cacheKey] || inFlightAudioWaveformsRef.current.has(cacheKey)) continue;
      inFlightAudioWaveformsRef.current.add(cacheKey);

      const load = async () => {
        try {
          let targetPath = aLayer.audioPath?.trim() || '';
          if (!targetPath) {
            const fakeCfg = {
              soundPack: aLayer.builtinSoundPack ?? '清脆金币收银风',
              customSFXPaths: {}
            } as Parameters<typeof window.dramacut.auditionEffectsSFX>[1];
            targetPath = await window.dramacut.auditionEffectsSFX(
              aLayer.builtinSFXSlot ?? '到账提示音',
              fakeCfg
            );
          }
          if (!targetPath) return;
          if (targetPath.startsWith('dramacut-media://')) {
            try {
              targetPath = new URL(targetPath).searchParams.get('path') || '';
            } catch {
              targetPath = '';
            }
          }
          if (!targetPath) return;
          const peaks = await window.dramacut.getTimelineWaveform(targetPath, 40);
          if (!cancelled && Array.isArray(peaks) && peaks.length > 0) {
            setAudioWaveforms((prev) => {
              const MAX_WAVEFORMS = 24;
              const entries = Object.entries(prev).filter(([k]) => k !== cacheKey);
              // Protect active audio layers from waveform cache eviction (BUG-057)
              while (entries.length >= MAX_WAVEFORMS) {
                const evictIdx = entries.findIndex(([k]) => !activeAudioKeys.has(k));
                if (evictIdx < 0) break;
                entries.splice(evictIdx, 1);
              }
              const next: Record<string, number[]> = {};
              for (const [k, v] of entries) next[k] = v;
              next[cacheKey] = peaks;
              return next;
            });
          }
        } catch {
          // ignore waveform preview error
        } finally {
          inFlightAudioWaveformsRef.current.delete(cacheKey);
        }
      };
      void load();
    }
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audioWaveformKey, waveformCacheEpoch]);

  useEffect(() => {
    if (!layerContextMenu) return;
    const close = () => setLayerContextMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [layerContextMenu]);

  const segments = useMemo(
    () => (baseItem ? getEffectiveVideoSegments(baseItem) : []),
    [baseItem]
  );
  const totalDuration = useMemo(
    () => (baseItem ? getEffectiveVideoDuration(baseItem) : 10),
    [baseItem]
  );
  const videoHasCuts = baseItem ? hasCustomVideoCuts(baseItem) : false;

  const visibleOnThisVideo = useMemo(() => {
    return layers
      .filter((l) => isLayerVisibleOnVideo(l, baseItem))
      .map((l) => {
        const eff = getEffectiveLayerForVideo(l, baseItem);
        if (multiDragPreview && multiDragPreview[l.id]) {
          return {
            ...eff,
            ...multiDragPreview[l.id]
          };
        }
        if (dragPreview && dragPreview.layerID === l.id) {
          return {
            ...eff,
            ...dragPreview.patch
          };
        }
        return eff;
      });
  }, [layers, baseItem, dragPreview, multiDragPreview]);

  const effectiveMultiSelectedIDs = useMemo(() => {
    const valid = new Set(visibleOnThisVideo.map((l) => l.id));
    return multiSelectedIDs.filter((id) => valid.has(id));
  }, [multiSelectedIDs, visibleOnThisVideo]);

  const multiSelectedSet = useMemo(
    () => new Set(effectiveMultiSelectedIDs),
    [effectiveMultiSelectedIDs]
  );

  // Keyboard shortcuts for multi-select (Delete/Backspace batch delete, Esc clear)
  useEffect(() => {
    if (effectiveMultiSelectedIDs.length < 2) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isComposingEvent(e)) return;
      if (modalOpen || editingMarker) return;
      const st = useStudioStore.getState();
      const issueVisible =
        Boolean(st.snapshot?.issue) && !(st.snapshot?.locked && st.lockedModalDismissed);
      if (
        st.confirmDialog ||
        st.showSettingsModal ||
        st.showNewProjectModal ||
        st.renameProjectTarget ||
        st.showAnalysisModal ||
        st.showBatchExportModal ||
        st.trimTarget ||
        st.exportPlayerRecord ||
        st.snapshot?.pendingImportConflict ||
        issueVisible
      ) {
        return;
      }
      if (isEditableKeyboardTarget(e.target)) {
        return;
      }
      if (e.code === 'Escape' || e.key === 'Escape') {
        setMultiSelectedIDs([]);
      } else if (
        (e.code === 'Delete' || e.code === 'Backspace' || e.key === 'Delete' || e.key === 'Backspace') &&
        onBatchDeleteLayers
      ) {
        e.preventDefault();
        onBatchDeleteLayers(effectiveMultiSelectedIDs);
        setMultiSelectedIDs([]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [effectiveMultiSelectedIDs, onBatchDeleteLayers, modalOpen, editingMarker]);

  const visualLayersDesc = useMemo(
    () =>
      visibleOnThisVideo
        .filter((l) => l.kind !== 'audio')
        .sort((a, b) => b.zIndex - a.zIndex),
    [visibleOnThisVideo]
  );

  const visualTracksDesc = useMemo(
    () => groupVisualLayersIntoTracks(visualLayersDesc, baseItem),
    [visualLayersDesc, baseItem]
  );

  const audioLayers = useMemo(
    () => visibleOnThisVideo.filter((l) => l.kind === 'audio'),
    [visibleOnThisVideo]
  );

  const subtitleCues = useMemo(() => baseItem?.subtitleCues ?? [], [baseItem?.subtitleCues]);
  const enabledSubtitleCount = useMemo(
    () => subtitleCues.filter((c) => c.enabled).length,
    [subtitleCues]
  );

  const isZoomed = zoom > 1.001;
  const baseLanesWidth = Math.max(300, viewportWidth - TRACK_HEADER_WIDTH);
  const lanesWidthPx = isZoomed ? Math.round(baseLanesWidth * zoom) : baseLanesWidth;
  const zoomMetricsRef = useRef({ zoom, baseLanesWidth });
  zoomMetricsRef.current = { zoom, baseLanesWidth };

  useLayoutEffect(() => {
    const pending = pendingZoomScrollRef.current;
    const vp = scrollViewportRef.current;
    if (!pending || !vp) return;
    pendingZoomScrollRef.current = null;
    const actualLanesW = lanesRef.current?.getBoundingClientRect().width || lanesWidthPx;
    const targetScroll = pending.anchorRatio * actualLanesW - pending.pointerOffsetPx;
    const nextScroll = Math.max(0, Math.min(Math.max(0, vp.scrollWidth - vp.clientWidth), targetScroll));
    vp.scrollLeft = nextScroll;
    lastScrollSyncRef.current = nextScroll;
    setViewportScrollLeft(nextScroll);
  }, [zoom, lanesWidthPx]);

  // Ctrl/Cmd + wheel (or trackpad pinch) zooms timeline around pointer; Shift + wheel scrolls horizontally
  useEffect(() => {
    const vp = scrollViewportRef.current;
    if (!vp) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const { zoom: curZoom, baseLanesWidth: curBaseW } = zoomMetricsRef.current;
        const factor = e.deltaY < 0 ? 1.16 : 1 / 1.16;
        const nextZoom = Number(
          Math.max(TIMELINE_MIN_ZOOM, Math.min(TIMELINE_MAX_ZOOM, curZoom * factor)).toFixed(2)
        );
        if (Math.abs(nextZoom - curZoom) < 0.01) return;
        const vpRect = vp.getBoundingClientRect();
        const pointerOffsetPx = Math.max(0, e.clientX - (vpRect.left + TRACK_HEADER_WIDTH));
        const curLanesW = lanesRef.current?.getBoundingClientRect().width || curBaseW * curZoom;
        const anchorRatio = Math.max(
          0,
          Math.min(1, (vp.scrollLeft + pointerOffsetPx) / Math.max(1, curLanesW))
        );
        pendingZoomScrollRef.current = { anchorRatio, pointerOffsetPx };
        setZoom(nextZoom);
      } else if (e.shiftKey && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        if (vp.scrollWidth > vp.clientWidth + 1) {
          e.preventDefault();
          vp.scrollLeft = Math.max(
            0,
            Math.min(vp.scrollWidth - vp.clientWidth, vp.scrollLeft + e.deltaY)
          );
        }
      }
    };
    vp.addEventListener('wheel', onWheel, { passive: false });
    return () => vp.removeEventListener('wheel', onWheel);
  }, []);

  // Auto-follow playhead during playback when zoomed in (avoid per-frame getBoundingClientRect reflow - BUG-049)
  useEffect(() => {
    if (!isPlaying || isScrubbingRef.current || !isZoomed) return;
    const vp = scrollViewportRef.current;
    if (!vp || vp.scrollWidth <= vp.clientWidth + 1) return;
    const actualLanesW = Math.max(1, lanesWidthPx);
    const visibleW = Math.max(120, viewportWidth - TRACK_HEADER_WIDTH);
    const needleX = (playhead / Math.max(0.1, totalDuration)) * actualLanesW;
    if (needleX > vp.scrollLeft + visibleW - 24 || needleX < vp.scrollLeft) {
      vp.scrollLeft = Math.max(
        0,
        Math.min(vp.scrollWidth - vp.clientWidth, needleX - visibleW * 0.2)
      );
    }
  }, [playhead, isPlaying, isZoomed, totalDuration, lanesWidthPx, viewportWidth]);

  // Horizontally virtualize/thin subtitle cues on the timeline so 1,000+ cues never mount 1,000 DOM nodes (BUG-049)
  const visibleSubtitleCues = useMemo(() => {
    if (subtitleCues.length <= 150) return subtitleCues;
    const dur = Math.max(0.1, totalDuration);
    const laneW = Math.max(120, lanesWidthPx);
    const visibleW = Math.max(120, viewportWidth - TRACK_HEADER_WIDTH);
    const visStart = Math.max(0, ((viewportScrollLeft - 120) / laneW) * dur);
    const visEnd = Math.min(dur, ((viewportScrollLeft + visibleW + 120) / laneW) * dur);
    const pinnedId = cueDragPreview?.cueID ?? null;
    const inView: SubtitleCue[] = [];
    for (let i = 0; i < subtitleCues.length; i += 1) {
      const cue = subtitleCues[i];
      if (
        cue.id === selectedSubtitleCueID ||
        cue.id === pinnedId ||
        (cue.end >= visStart && cue.start <= visEnd)
      ) {
        inView.push(cue);
      }
    }
    if (inView.length <= 240) return inView;
    // Zoomed all the way out with hundreds of overlapping micro-blocks: sample 1 cue per ~4px bucket while preserving pinned/patched cues
    const out: SubtitleCue[] = [];
    const seenBuckets = new Set<number>();
    const pxPerSec = laneW / dur;
    for (let i = 0; i < inView.length; i += 1) {
      const cue = inView[i];
      const mustKeep =
        cue.id === selectedSubtitleCueID ||
        cue.id === pinnedId ||
        (cue.enabled && cue.coverOriginal);
      if (mustKeep) {
        out.push(cue);
        continue;
      }
      const bucket = Math.floor((cue.start * pxPerSec) / 4);
      if (!seenBuckets.has(bucket)) {
        seenBuckets.add(bucket);
        out.push(cue);
      }
    }
    return out;
  }, [
    subtitleCues,
    totalDuration,
    lanesWidthPx,
    viewportWidth,
    viewportScrollLeft,
    selectedSubtitleCueID,
    cueDragPreview?.cueID
  ]);

  // Collect snap anchors for playhead scrubbing (excludes playhead itself)
  const playheadSnapAnchors = useMemo(() => {
    const raw: number[] = [0, totalDuration];
    if (baseItem?.slotSpans) {
      for (const sp of baseItem.slotSpans) {
        raw.push(sp.start, sp.end);
      }
    }
    let segCursor = 0;
    for (const seg of segments) {
      raw.push(segCursor);
      segCursor += segmentEffectiveDuration(seg);
      raw.push(segCursor);
    }
    if (baseItem) {
      for (const layer of visibleOnThisVideo) {
        const rng = resolveLayerTimeRange(layer, baseItem);
        if (!rng.outOfBounds) {
          raw.push(rng.start, rng.end);
        }
      }
    }
    for (const cue of subtitleCues) {
      raw.push(cue.start, cue.end);
    }
    if (baseItem?.markers) {
      for (const mk of baseItem.markers) {
        raw.push(mk.time);
      }
    }
    const dedup = new Set<number>();
    for (const v of raw) {
      if (Number.isFinite(v) && v >= 0 && v <= totalDuration + 0.001) {
        dedup.add(Number(Math.min(totalDuration, Math.max(0, v)).toFixed(2)));
      }
    }
    return Array.from(dedup).sort((a, b) => a - b);
  }, [baseItem, segments, visibleOnThisVideo, subtitleCues, totalDuration]);

  const snapTime = (
    rawT: number,
    extraAnchors?: number[],
    excludeMarkerID?: string
  ): number => {
    if (!snapEnabled) return rawT;
    const threshold = Math.max(0.12, totalDuration * 0.012);
    const anchors: number[] = [0, playhead, totalDuration];
    if (baseItem?.slotSpans) {
      for (const sp of baseItem.slotSpans) {
        anchors.push(sp.start, sp.end);
      }
    }
    if (baseItem?.markers) {
      for (const mk of baseItem.markers) {
        if (excludeMarkerID && mk.id === excludeMarkerID) continue;
        anchors.push(mk.time);
      }
    }
    let segCursor = 0;
    for (const seg of segments) {
      anchors.push(segCursor);
      segCursor += segmentEffectiveDuration(seg);
    }
    if (extraAnchors && extraAnchors.length > 0) {
      for (const a of extraAnchors) anchors.push(a);
    }
    let bestAnchor: number | null = null;
    let bestDist = threshold;
    for (const a of anchors) {
      const d = Math.abs(rawT - a);
      if (d <= bestDist) {
        bestDist = d;
        bestAnchor = a;
      }
    }
    return bestAnchor !== null ? Number(bestAnchor.toFixed(2)) : rawT;
  };

  const startPlayheadScrub = (
    e: React.MouseEvent,
    options?: { preserveGrabOffset?: boolean }
  ) => {
    if (e.button !== 0) return;
    const el = lanesRef.current;
    if (!el || !baseItem) return;
    e.preventDefault();
    activeDragCleanupRef.current?.();
    onScrubStart?.();

    const initialRect = el.getBoundingClientRect();
    let grabOffsetPx = 0;
    if (options?.preserveGrabOffset) {
      const currentNeedleX =
        initialRect.left +
        Math.max(0, Math.min(1, playhead / Math.max(0.1, totalDuration))) * initialRect.width;
      const delta = e.clientX - currentNeedleX;
      if (Math.abs(delta) <= 12) {
        grabOffsetPx = delta;
      }
    }

    isScrubbingRef.current = true;
    setIsScrubbing(true);
    setRulerHoverTime(null);
    lastScrubClientXRef.current = e.clientX;
    lastScrubAltKeyRef.current = e.altKey;

    const prevBodyCursor = document.body.style.cursor;
    const prevBodyUserSelect = document.body.style.userSelect;
    document.body.style.cursor = 'grabbing';
    document.body.style.userSelect = 'none';

    let lastEmittedTime = -1;
    const seekFromPointer = (clientX: number, altKey: boolean) => {
      const currentEl = lanesRef.current;
      if (!currentEl) return;
      const rect = currentEl.getBoundingClientRect();
      const res = computePlayheadScrubTime({
        clientX,
        trackLeft: rect.left,
        trackWidth: rect.width,
        totalDuration,
        snapEnabled: snapEnabled && !altKey,
        snapAnchors: playheadSnapAnchors,
        snapThresholdPx: 6,
        grabOffsetPx
      });
      setScrubSnapAnchor(res.snappedTo);
      if (Math.abs(res.time - lastEmittedTime) >= 0.005) {
        lastEmittedTime = res.time;
        onSeek(res.time);
      }
    };

    if (!options?.preserveGrabOffset) {
      seekFromPointer(e.clientX, e.altKey);
    }

    let autoScrollRaf = 0;
    const tickAutoScroll = () => {
      const vp = scrollViewportRef.current;
      if (vp && vp.scrollWidth > vp.clientWidth + 1) {
        const vpRect = vp.getBoundingClientRect();
        const delta = computeEdgeAutoScrollDelta({
          clientX: lastScrubClientXRef.current,
          viewportLeft: vpRect.left + TRACK_HEADER_WIDTH,
          viewportRight: vpRect.right,
          edgeZonePx: 28,
          maxSpeedPx: 14
        });
        if (delta !== 0) {
          const prevScroll = vp.scrollLeft;
          vp.scrollLeft = Math.max(
            0,
            Math.min(vp.scrollWidth - vp.clientWidth, prevScroll + delta)
          );
          if (vp.scrollLeft !== prevScroll) {
            seekFromPointer(lastScrubClientXRef.current, lastScrubAltKeyRef.current);
          }
        }
      }
      autoScrollRaf = requestAnimationFrame(tickAutoScroll);
    };
    autoScrollRaf = requestAnimationFrame(tickAutoScroll);

    const onMove = (ev: MouseEvent) => {
      lastScrubClientXRef.current = ev.clientX;
      lastScrubAltKeyRef.current = ev.altKey;
      seekFromPointer(ev.clientX, ev.altKey);
    };

    const onKeyChange = (ev: KeyboardEvent) => {
      if (ev.key === 'Alt') {
        lastScrubAltKeyRef.current = ev.altKey;
        seekFromPointer(lastScrubClientXRef.current, ev.altKey);
      }
    };

    const cleanup = () => {
      cancelAnimationFrame(autoScrollRaf);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onUp);
      window.removeEventListener('keydown', onKeyChange);
      window.removeEventListener('keyup', onKeyChange);
      document.body.style.cursor = prevBodyCursor;
      document.body.style.userSelect = prevBodyUserSelect;
      isScrubbingRef.current = false;
      setIsScrubbing(false);
      setScrubSnapAnchor(null);
      if (activeDragCleanupRef.current === cleanup) activeDragCleanupRef.current = null;
      onScrubEnd?.();
    };
    const onUp = () => cleanup();
    activeDragCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onUp);
    window.addEventListener('keydown', onKeyChange);
    window.addEventListener('keyup', onKeyChange);
  };

  const handleZoomSliderChange = (nextZoom: number) => {
    const vp = scrollViewportRef.current;
    if (vp) {
      const curLanesW = lanesRef.current?.getBoundingClientRect().width || lanesWidthPx;
      const anchorRatio = Math.max(0, Math.min(1, playhead / Math.max(0.1, totalDuration)));
      const needleX = anchorRatio * curLanesW;
      const visibleW = Math.max(120, vp.clientWidth - TRACK_HEADER_WIDTH);
      const pointerOffsetPx = Math.max(0, Math.min(visibleW, needleX - vp.scrollLeft));
      pendingZoomScrollRef.current = { anchorRatio, pointerOffsetPx };
    }
    setZoom(nextZoom);
  };

  const resolveLayerScopeBounds = (layer: EffectsLayer): { scopeStart: number; scopeEnd: number } => {
    let scopeStart = 0;
    let scopeEnd = totalDuration;
    const binding = (layer.slotBinding || '').trim();
    if (binding && binding !== '整条视频' && baseItem?.slotSpans && baseItem.slotSpans.length > 0) {
      const matched = baseItem.slotSpans.find(
        (s) => s.name === binding || s.name.includes(binding) || binding.includes(s.name)
      );
      if (matched) {
        scopeStart = Math.max(0, Math.min(totalDuration, matched.start));
        scopeEnd = Math.max(scopeStart, Math.min(totalDuration, matched.end));
      }
    }
    return { scopeStart, scopeEnd };
  };

  const computeLayerStartOffsetPatch = (
    targetLayer: EffectsLayer,
    desiredTimelineStart: number
  ): EffectsLayerOverride | null => {
    if (!baseItem || targetLayer.locked || targetLayer.timingMode === 'fullDuration') return null;
    const rng = resolveLayerTimeRange(targetLayer, baseItem);
    const { scopeStart, scopeEnd } = resolveLayerScopeBounds(targetLayer);
    const scopeLen = Math.max(0.1, scopeEnd - scopeStart);
    const clampedStart = Math.max(
      scopeStart,
      Math.min(Math.max(scopeStart, scopeEnd - 0.2), desiredTimelineStart)
    );
    if (targetLayer.timingMode === 'percent') {
      const pct = Number(
        Math.max(0, Math.min(98, ((clampedStart - scopeStart) / scopeLen) * 100)).toFixed(1)
      );
      return { startOffset: pct };
    }
    if (targetLayer.timingMode === 'fromEnd') {
      const targetDur = Math.max(0.2, targetLayer.duration || rng.duration);
      const nextEnd = Math.min(scopeEnd, clampedStart + targetDur);
      const tailOffset = Number(
        Math.max(0, Math.min(Math.max(0, scopeLen - 0.2), scopeEnd - nextEnd)).toFixed(2)
      );
      return { startOffset: tailOffset };
    }
    return { startOffset: Number(Math.max(0, clampedStart - scopeStart).toFixed(2)) };
  };

  const handleBatchAlignToPlayhead = () => {
    if (!baseItem || !onBatchCommitLayerTiming || effectiveMultiSelectedIDs.length < 2) return;
    const selectedObjs = visibleOnThisVideo.filter(
      (l) => multiSelectedSet.has(l.id) && !l.locked && l.timingMode !== 'fullDuration'
    );
    if (selectedObjs.length === 0) return;
    const ranges = selectedObjs.map((l) => ({
      layer: l,
      rng: resolveLayerTimeRange(l, baseItem)
    }));
    let minStart = Infinity;
    for (const r of ranges) {
      if (r.rng.start < minStart) minStart = r.rng.start;
    }
    const shift = playhead - minStart;
    const updates: Array<{ layerID: string; patch: EffectsLayerOverride }> = [];
    for (const { layer: l, rng } of ranges) {
      const patch = computeLayerStartOffsetPatch(l, rng.start + shift);
      if (patch) updates.push({ layerID: l.id, patch });
    }
    if (updates.length > 0) {
      onBatchCommitLayerTiming(updates, `批量对齐 ${updates.length} 个图层到播放头`);
    }
  };

  const handleBatchToggleVisible = () => {
    if (!onBatchCommitLayerTiming || effectiveMultiSelectedIDs.length < 2) return;
    const selectedObjs = visibleOnThisVideo.filter((l) => multiSelectedSet.has(l.id));
    if (selectedObjs.length === 0) return;
    const anyVis = selectedObjs.some((l) => l.visible);
    const nextVis = !anyVis;
    onBatchCommitLayerTiming(
      selectedObjs.map((l) => ({ layerID: l.id, patch: { visible: nextVis } })),
      nextVis ? `批量显示 ${selectedObjs.length} 个图层` : `批量隐藏 ${selectedObjs.length} 个图层`
    );
  };

  const handleBatchDelete = () => {
    if (!onBatchDeleteLayers || effectiveMultiSelectedIDs.length < 2) return;
    onBatchDeleteLayers(effectiveMultiSelectedIDs);
    setMultiSelectedIDs([]);
  };

  const handleLanesMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0 || !baseItem) return;
    const el = lanesRef.current;
    if (!el) return;
    e.preventDefault();
    activeDragCleanupRef.current?.();

    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const elRect = el.getBoundingClientRect();
    let draggingMarquee = false;
    let latestHitIDs: string[] = [];

    const onMove = (ev: MouseEvent) => {
      const dx = ev.clientX - startClientX;
      const dy = ev.clientY - startClientY;
      if (!draggingMarquee && Math.hypot(dx, dy) < 6) return;
      draggingMarquee = true;

      const curRect = el.getBoundingClientRect();
      const vpRect = scrollViewportRef.current?.getBoundingClientRect();
      const clipLeft = vpRect ? Math.max(curRect.left, vpRect.left + TRACK_HEADER_WIDTH) : curRect.left;
      const clipRight = vpRect ? Math.min(curRect.right, vpRect.right) : curRect.right;
      const clipTop = vpRect ? Math.max(curRect.top, vpRect.top + 26) : curRect.top;
      const clipBottom = vpRect ? Math.min(curRect.bottom, vpRect.bottom) : curRect.bottom;

      const x1 = Math.max(clipLeft, Math.min(clipRight, Math.min(startClientX, ev.clientX)));
      const y1 = Math.max(clipTop, Math.min(clipBottom, Math.min(startClientY, ev.clientY)));
      const x2 = Math.max(clipLeft, Math.min(clipRight, Math.max(startClientX, ev.clientX)));
      const y2 = Math.max(clipTop, Math.min(clipBottom, Math.max(startClientY, ev.clientY)));

      setMarqueeBox({
        left: Math.max(0, x1 - curRect.left),
        top: Math.max(0, y1 - curRect.top),
        width: Math.max(2, x2 - x1),
        height: Math.max(2, y2 - y1)
      });

      const hits: string[] = [];
      const nodes = el.querySelectorAll<HTMLElement>('[data-clip-layer-id]');
      nodes.forEach((node) => {
        const lid = node.dataset.clipLayerId;
        if (!lid) return;
        const nr = node.getBoundingClientRect();
        const visLeft = Math.max(nr.left, clipLeft);
        const visRight = Math.min(nr.right, clipRight);
        const visTop = Math.max(nr.top, clipTop);
        const visBottom = Math.min(nr.bottom, clipBottom);
        if (
          visRight > visLeft &&
          visBottom > visTop &&
          visRight >= x1 &&
          visLeft <= x2 &&
          visBottom >= y1 &&
          visTop <= y2
        ) {
          hits.push(lid);
        }
      });
      latestHitIDs = hits;
      setMultiSelectedIDs(hits);
    };

    const cleanup = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onBlur);
      if (activeDragCleanupRef.current === cleanup) activeDragCleanupRef.current = null;
      setMarqueeBox(null);
    };

    const onBlur = () => cleanup();

    const onUp = (ev: MouseEvent) => {
      cleanup();
      if (draggingMarquee) {
        if (latestHitIDs.length > 0) {
          onSelectLayer(latestHitIDs[0]);
        }
      } else {
        setMultiSelectedIDs([]);
        const pct = Math.max(0, Math.min(1, (ev.clientX - elRect.left) / Math.max(1, elRect.width)));
        const rawT = Number((pct * totalDuration).toFixed(2));
        onSeek(snapTime(rawT));
      }
    };

    activeDragCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onBlur);
  };

  const startMarkerDrag = (e: React.MouseEvent, markerID: string, origTime: number) => {
    e.stopPropagation();
    if (e.button !== 0 || !baseItem) return;
    const el = lanesRef.current;
    if (!el) return;
    e.preventDefault();
    activeDragCleanupRef.current?.();
    onScrubStart?.();
    const startX = e.clientX;
    let moved = false;
    let latestTime = origTime;

    const onMove = (ev: MouseEvent) => {
      if (Math.abs(ev.clientX - startX) > 3) moved = true;
      if (!moved) return;
      const rect = el.getBoundingClientRect();
      const pct = Math.max(0, Math.min(1, (ev.clientX - rect.left) / Math.max(1, rect.width)));
      latestTime = Math.max(
        0,
        Math.min(totalDuration, snapTime(Number((pct * totalDuration).toFixed(2)), undefined, markerID))
      );
      setMarkerDragPreview({ markerID, time: latestTime });
      onSeek(latestTime);
    };

    const cleanup = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onUp);
      if (activeDragCleanupRef.current === cleanup) activeDragCleanupRef.current = null;
      setMarkerDragPreview(null);
      onScrubEnd?.();
    };

    const onUp = () => {
      cleanup();
      if (moved && Math.abs(latestTime - origTime) > 0.02) {
        onUpdateMarker?.(markerID, { time: latestTime });
      } else {
        onSeek(origTime);
      }
    };

    activeDragCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onUp);
  };

  const startClipDrag = (
    e: React.MouseEvent,
    layer: EffectsLayer,
    mode: 'move' | 'resizeLeft' | 'resizeRight'
  ) => {
    e.stopPropagation();
    if (e.button !== 0) return;

    // Multi-select modifier clicks (Cmd/Ctrl toggle, Shift range)
    if (mode === 'move' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      const baseSet = new Set(
        effectiveMultiSelectedIDs.length > 0
          ? effectiveMultiSelectedIDs
          : selectedLayerID
            ? [selectedLayerID]
            : []
      );
      if (baseSet.has(layer.id)) {
        baseSet.delete(layer.id);
      } else {
        baseSet.add(layer.id);
      }
      const nextList = Array.from(baseSet);
      setMultiSelectedIDs(nextList);
      onSelectLayer(nextList.includes(layer.id) ? layer.id : (nextList[0] ?? null));
      return;
    }
    if (mode === 'move' && e.shiftKey && selectedLayerID) {
      e.preventDefault();
      const orderedIDs = [
        ...visualTracksDesc.flatMap((t) => t.clips.map((c) => c.id)),
        ...audioLayers.map((a) => a.id)
      ];
      const a = orderedIDs.indexOf(selectedLayerID);
      const b = orderedIDs.indexOf(layer.id);
      if (a >= 0 && b >= 0) {
        const slice = orderedIDs.slice(Math.min(a, b), Math.max(a, b) + 1);
        setMultiSelectedIDs(slice);
        onSelectLayer(layer.id);
        return;
      }
    }

    const isGroupMove =
      mode === 'move' &&
      effectiveMultiSelectedIDs.length >= 2 &&
      multiSelectedSet.has(layer.id) &&
      (Boolean(onBatchCommitLayerTiming) || Boolean(onMoveLayersToTrackSlot));

    if (!isGroupMove && effectiveMultiSelectedIDs.length > 0) {
      setMultiSelectedIDs([]);
    }
    onSelectLayer(layer.id);
    if (layer.locked || !baseItem) return;

    const sourceTrackIdx =
      layer.kind === 'audio'
        ? -1
        : visualTracksDesc.findIndex((t) => t.trackID === getLayerTrackID(layer));
    const sourceTrack = sourceTrackIdx >= 0 ? visualTracksDesc[sourceTrackIdx] : null;
    const sourceTrackHasLockedClip = Boolean(
      sourceTrack && sourceTrack.clips.some((c) => c.locked)
    );
    const sourceTrackClipIDs = sourceTrack ? sourceTrack.clips.map((c) => c.id) : [layer.id];

    const canDragHorizontal = mode !== 'move' || layer.timingMode !== 'fullDuration';
    const canDragVertical =
      mode === 'move' &&
      layer.kind !== 'audio' &&
      !sourceTrackHasLockedClip &&
      Boolean(onMoveLayersToTrackSlot);
    if (!canDragHorizontal && !canDragVertical) return;

    const el = lanesRef.current;
    if (!el) return;
    e.preventDefault();
    activeDragCleanupRef.current?.();
    const rect = el.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const startScrollTop = scrollViewportRef.current?.scrollTop ?? 0;
    const origStart = layer.startOffset;
    const origDur = layer.duration;
    const origRng = resolveLayerTimeRange(layer, baseItem);

    const readVisualTrackRects = (): VisualTrackRect[] => {
      const nodes = el.querySelectorAll<HTMLElement>('[data-visual-track-index]');
      const rects: VisualTrackRect[] = [];
      nodes.forEach((node) => {
        const idxAttr = Number(node.dataset.visualTrackIndex);
        const tid = node.dataset.visualTrackId ?? '';
        if (!Number.isFinite(idxAttr)) return;
        const nr = node.getBoundingClientRect();
        rects[idxAttr] = { trackID: tid, top: nr.top, bottom: nr.bottom };
      });
      return rects.filter(Boolean);
    };

    const buildVerticalDropLabel = (insertIdx: number, clipCount: number): string => {
      const prefix = clipCount > 1 ? `整轨 (${clipCount} 段) · ` : '';
      if (insertIdx <= 0) return `${prefix}移至最顶层`;
      if (insertIdx >= visualTracksDesc.length) return `${prefix}移至最底层`;
      const aboveTrack = visualTracksDesc[insertIdx - 1];
      return aboveTrack ? `${prefix}置于「${aboveTrack.displayName}」下方` : `${prefix}调整层级`;
    };

    const nudgeVerticalAutoScroll = (clientY: number) => {
      const vp = scrollViewportRef.current;
      if (!vp || vp.scrollHeight <= vp.clientHeight + 2) return;
      const vpRect = vp.getBoundingClientRect();
      const scrollStep = computeEdgeAutoScrollDelta({
        clientX: clientY,
        viewportLeft: vpRect.top + 26,
        viewportRight: vpRect.bottom,
        edgeZonePx: 26,
        maxSpeedPx: 10
      });
      if (scrollStep !== 0) {
        vp.scrollTop = Math.max(
          0,
          Math.min(vp.scrollHeight - vp.clientHeight, vp.scrollTop + scrollStep)
        );
      }
    };

    const sourceTrackTopPx =
      sourceTrackIdx >= 0
        ? visualTracksDesc.slice(0, sourceTrackIdx).reduce((sum, t) => sum + t.subRowCount * 30, 0)
        : 0;
    const sourceSubRow = sourceTrack?.clipSubRows.get(layer.id) ?? 0;
    const clipBaseTopPx = sourceTrackTopPx + sourceSubRow * 30 + 3;
    const totalVisualH = visualTracksDesc.reduce((sum, t) => sum + t.subRowCount * 30, 0);
    const clampClipDeltaY = (rawDy: number) =>
      Math.max(-clipBaseTopPx - 4, Math.min(Math.max(0, totalVisualH - clipBaseTopPx - 20), rawDy));

    // Group drag when multiple layers are selected (horizontal timing + whole-track vertical reorder)
    if (isGroupMove) {
      const unlockedSelected = visibleOnThisVideo.filter(
        (l) => multiSelectedSet.has(l.id) && !l.locked
      );
      const groupVisualMembers = unlockedSelected.filter((l) => l.kind !== 'audio');
      const selectedVisualIDSet = new Set(groupVisualMembers.map((l) => l.id));
      const touchedTracks = visualTracksDesc.filter((t) =>
        t.clips.some((c) => selectedVisualIDSet.has(c.id))
      );
      const touchedTracksUnlocked = touchedTracks.every((t) => t.clips.every((c) => !c.locked));
      const movedGroupTrackClipIDs = touchedTracks.flatMap((t) => t.clips.map((c) => c.id));
      const touchedTrackIndices = visualTracksDesc
        .map((t, i) => (t.clips.some((c) => selectedVisualIDSet.has(c.id)) ? i : -1))
        .filter((i) => i >= 0);
      const canGroupVertical =
        canDragVertical &&
        sourceTrackIdx >= 0 &&
        groupVisualMembers.length >= 2 &&
        groupVisualMembers.length === unlockedSelected.length &&
        touchedTracksUnlocked;

      const groupMembers = unlockedSelected
        .filter((l) => l.timingMode !== 'fullDuration')
        .map((l) => {
          const mRng = resolveLayerTimeRange(l, baseItem);
          const { scopeStart, scopeEnd } = resolveLayerScopeBounds(l);
          const maxStart =
            l.timingMode === 'fromEnd'
              ? Math.max(scopeStart, scopeEnd - Math.max(0.2, l.duration || mRng.duration))
              : Math.max(scopeStart, scopeEnd - 0.2);
          return {
            layer: l,
            origRng: mRng,
            minAllowedDt: scopeStart - mRng.start,
            maxAllowedDt: maxStart - mRng.start
          };
        });
      let sharedMinDt = -origRng.start;
      let sharedMaxDt = totalDuration - origRng.start;
      if (groupMembers.length > 0) {
        sharedMinDt = -Infinity;
        sharedMaxDt = Infinity;
        for (const m of groupMembers) {
          if (m.minAllowedDt > sharedMinDt) sharedMinDt = m.minAllowedDt;
          if (m.maxAllowedDt < sharedMaxDt) sharedMaxDt = m.maxAllowedDt;
        }
      }
      let latestUpdates: Array<{ layerID: string; patch: EffectsLayerOverride }> = [];
      let latestGroupInsertIndex: number | null = null;

      const onGroupMove = (ev: MouseEvent) => {
        const curScrollTop = scrollViewportRef.current?.scrollTop ?? startScrollTop;
        const rawDy = ev.clientY - startY + (curScrollTop - startScrollTop);
        let nextInsertIndex: number | null = null;

        if (canGroupVertical && Math.abs(rawDy) >= 6) {
          nudgeVerticalAutoScroll(ev.clientY);
          const trackRects = readVisualTrackRects();
          nextInsertIndex = computeVerticalDropInsertIndex({
            pointerY: ev.clientY,
            trackRects,
            sourceTrackIndex: sourceTrackIdx,
            isSoleClipOnSourceTrack: true,
            fullyMovedTrackIndices: touchedTrackIndices
          });
          const srcRect = trackRects[sourceTrackIdx];
          const exitedSourceRow = Boolean(
            srcRect && (ev.clientY < srcRect.top || ev.clientY > srcRect.bottom)
          );
          if (nextInsertIndex != null || exitedSourceRow) {
            setVerticalDragState({
              draggedIDs: movedGroupTrackClipIDs,
              insertIndex: nextInsertIndex,
              deltaY: clampClipDeltaY(rawDy),
              label:
                nextInsertIndex != null
                  ? buildVerticalDropLabel(nextInsertIndex, movedGroupTrackClipIDs.length)
                  : ''
            });
          } else {
            setVerticalDragState(null);
          }
        } else {
          setVerticalDragState(null);
        }
        latestGroupInsertIndex = nextInsertIndex;

        if (groupMembers.length > 0) {
          const lockXForStraightVertical =
            nextInsertIndex != null && Math.abs(ev.clientX - startX) <= 10;
          const rawDt = lockXForStraightVertical
            ? 0
            : ((ev.clientX - startX) / Math.max(1, rect.width)) * totalDuration;
          const snappedAnchorStart = lockXForStraightVertical
            ? origRng.start
            : snapTime(origRng.start + rawDt, nextInsertIndex != null ? [origRng.start] : undefined);
          const rawAppliedDt = snappedAnchorStart - origRng.start;
          const appliedDt =
            sharedMinDt <= sharedMaxDt
              ? Math.max(sharedMinDt, Math.min(sharedMaxDt, rawAppliedDt))
              : rawAppliedDt;
          const previewMap: Record<string, EffectsLayerOverride> = {};
          const updates: Array<{ layerID: string; patch: EffectsLayerOverride }> = [];
          for (const m of groupMembers) {
            const patch = computeLayerStartOffsetPatch(m.layer, m.origRng.start + appliedDt);
            if (patch) {
              previewMap[m.layer.id] = patch;
              if (Math.abs((patch.startOffset ?? m.layer.startOffset) - m.layer.startOffset) > 0.01) {
                updates.push({ layerID: m.layer.id, patch });
              }
            }
          }
          latestUpdates = updates;
          setMultiDragPreview(updates.length > 0 ? previewMap : null);
        }
      };

      const cleanupGroup = () => {
        window.removeEventListener('mousemove', onGroupMove);
        window.removeEventListener('mouseup', onGroupUp);
        window.removeEventListener('blur', onGroupUp);
        if (activeDragCleanupRef.current === cleanupGroup) activeDragCleanupRef.current = null;
        setMultiDragPreview(null);
        setVerticalDragState(null);
      };

      const onGroupUp = () => {
        cleanupGroup();
        if (latestGroupInsertIndex != null && onMoveLayersToTrackSlot) {
          onMoveLayersToTrackSlot(
            movedGroupTrackClipIDs,
            latestGroupInsertIndex,
            latestUpdates.length > 0 ? latestUpdates : undefined
          );
        } else if (latestUpdates.length > 0 && onBatchCommitLayerTiming) {
          onBatchCommitLayerTiming(latestUpdates, `批量平移 ${latestUpdates.length} 个图层`);
        }
      };

      activeDragCleanupRef.current = cleanupGroup;
      window.addEventListener('mousemove', onGroupMove);
      window.addEventListener('mouseup', onGroupUp);
      window.addEventListener('blur', onGroupUp);
      return;
    }

    const { scopeStart, scopeEnd } = resolveLayerScopeBounds(layer);
    const scopeLen = Math.max(0.1, scopeEnd - scopeStart);
    const sameTrackSiblings: TrackTimeInterval[] =
      layer.kind === 'audio'
        ? []
        : visualLayersDesc
            .filter(
              (other) =>
                other.id !== layer.id && getLayerTrackID(other) === getLayerTrackID(layer)
            )
            .map((other) => resolveLayerTimeRange(other, baseItem))
            .filter((r) => !r.outOfBounds)
            .map((r) => ({ start: r.start, end: r.end }));
    const siblingEdges = sameTrackSiblings.flatMap((s) => [s.start, s.end]);
    const minLeftBound = sameTrackSiblings.reduce(
      (m, s) => (s.end <= origRng.start + 0.02 ? Math.max(m, s.end) : m),
      scopeStart
    );
    const maxRightBound = sameTrackSiblings.reduce(
      (m, s) => (s.start >= origRng.end - 0.02 ? Math.min(m, s.start) : m),
      scopeEnd
    );
    let latestPatch: EffectsLayerOverride | null = null;
    let latestInsertIndex: number | null = null;

    const onMove = (ev: MouseEvent) => {
      const dt = ((ev.clientX - startX) / Math.max(1, rect.width)) * totalDuration;
      if (mode === 'move') {
        const curScrollTop = scrollViewportRef.current?.scrollTop ?? startScrollTop;
        const rawDy = ev.clientY - startY + (curScrollTop - startScrollTop);
        let nextInsertIndex: number | null = null;

        if (canDragVertical && sourceTrackIdx >= 0 && Math.abs(rawDy) >= 6) {
          nudgeVerticalAutoScroll(ev.clientY);
          const trackRects = readVisualTrackRects();
          // Entire track (including all ×N clips sharing the same trackID) moves together vertically
          nextInsertIndex = computeVerticalDropInsertIndex({
            pointerY: ev.clientY,
            trackRects,
            sourceTrackIndex: sourceTrackIdx,
            isSoleClipOnSourceTrack: true
          });
          const srcRect = trackRects[sourceTrackIdx];
          const exitedSourceRow = Boolean(
            srcRect && (ev.clientY < srcRect.top || ev.clientY > srcRect.bottom)
          );
          if (nextInsertIndex != null || exitedSourceRow || !canDragHorizontal) {
            setVerticalDragState({
              draggedIDs: sourceTrackClipIDs,
              insertIndex: nextInsertIndex,
              deltaY: clampClipDeltaY(rawDy),
              label:
                nextInsertIndex != null
                  ? buildVerticalDropLabel(nextInsertIndex, sourceTrackClipIDs.length)
                  : ''
            });
          } else {
            setVerticalDragState(null);
          }
        } else {
          setVerticalDragState(null);
        }
        latestInsertIndex = nextInsertIndex;

        if (!canDragHorizontal) {
          latestPatch = null;
          setDragPreview(null);
          return;
        }

        // When dragging straight up/down into a new track slot, keep original start time locked
        // within a small horizontal tolerance to avoid accidental timestamp drift.
        const lockXForStraightVertical =
          nextInsertIndex != null && Math.abs(ev.clientX - startX) <= 10;
        let latestStart = origStart;
        if (lockXForStraightVertical) {
          latestStart = origStart;
        } else if (sameTrackSiblings.length > 0) {
          const snapExtras =
            nextInsertIndex != null
              ? [...siblingEdges, layer.timingMode === 'fromEnd' ? origRng.end : origRng.start]
              : siblingEdges;
          const rawStart =
            layer.timingMode === 'fromEnd'
              ? snapTime(origRng.end + dt, snapExtras) - origRng.duration
              : snapTime(origRng.start + dt, snapExtras);
          const clampedStart = clampDragStartOnTrack({
            siblings: sameTrackSiblings,
            candidateStart: rawStart,
            duration: Math.max(0.2, layer.duration || origRng.duration),
            scopeStart,
            scopeEnd,
            fallbackStart: origRng.start
          });
          if (layer.timingMode === 'percent') {
            latestStart = Number(
              Math.max(0, Math.min(98, ((clampedStart - scopeStart) / scopeLen) * 100)).toFixed(1)
            );
          } else if (layer.timingMode === 'fromEnd') {
            const clampedEnd = Math.min(scopeEnd, clampedStart + origRng.duration);
            latestStart = Number(
              Math.max(0, Math.min(Math.max(0, scopeLen - 0.2), scopeEnd - clampedEnd)).toFixed(2)
            );
          } else {
            latestStart = Number(Math.max(0, clampedStart - scopeStart).toFixed(2));
          }
        } else if (layer.timingMode === 'percent') {
          const dpct = (dt / scopeLen) * 100;
          latestStart = Number(Math.max(0, Math.min(98, origStart + dpct)).toFixed(1));
        } else if (layer.timingMode === 'fromEnd') {
          const snappedEnd = snapTime(
            origRng.end + dt,
            nextInsertIndex != null ? [origRng.end] : undefined
          );
          const clampedEnd = Math.max(
            Math.min(scopeEnd, scopeStart + 0.2),
            Math.min(scopeEnd, snappedEnd)
          );
          latestStart = Number(
            Math.max(0, Math.min(Math.max(0, scopeLen - 0.2), scopeEnd - clampedEnd)).toFixed(2)
          );
        } else {
          const snappedStart = snapTime(
            origRng.start + dt,
            nextInsertIndex != null ? [origRng.start] : undefined
          );
          const clampedStart = Math.max(
            scopeStart,
            Math.min(Math.max(scopeStart, scopeEnd - 0.2), snappedStart)
          );
          latestStart = Number(Math.max(0, clampedStart - scopeStart).toFixed(2));
        }
        latestPatch = Math.abs(latestStart - origStart) > 0.02 ? { startOffset: latestStart } : null;
        setDragPreview(latestPatch ? { layerID: layer.id, patch: { startOffset: latestStart } } : null);
      } else if (mode === 'resizeLeft') {
        const candidateStart = Math.max(
          minLeftBound,
          Math.min(origRng.end - 0.2, snapTime(Math.max(minLeftBound, origRng.start + dt), siblingEdges))
        );
        const trimPatch = trimEffectsLayerLeftEdge(layer, baseItem, candidateStart);
        if (trimPatch) {
          latestPatch = trimPatch;
          setDragPreview({ layerID: layer.id, patch: trimPatch });
        }
      } else {
        const minEnd = Math.min(maxRightBound, origRng.start + 0.2);
        const desiredEnd = Math.max(
          minEnd,
          Math.min(maxRightBound, snapTime(origRng.end + dt, siblingEdges))
        );
        const nextDur = Number(Math.max(0.2, desiredEnd - origRng.start).toFixed(2));
        let p: EffectsLayerOverride;
        if (layer.timingMode === 'fullDuration') {
          p = {
            timingMode: 'fromStart',
            startOffset: Number(Math.max(0, origRng.start - scopeStart).toFixed(2)),
            duration: nextDur
          };
          latestPatch = Math.abs(nextDur - origRng.duration) > 0.02 ? p : null;
        } else if (layer.timingMode === 'fromEnd') {
          const nextTailOffset = Number(Math.max(0, scopeEnd - desiredEnd).toFixed(2));
          p = {
            timingMode: 'fromEnd',
            startOffset: nextTailOffset,
            duration: nextDur
          };
          latestPatch =
            Math.abs(nextDur - origDur) > 0.02 || Math.abs(nextTailOffset - origStart) > 0.02
              ? p
              : null;
        } else {
          p = {
            timingMode: layer.timingMode,
            duration: nextDur
          };
          latestPatch = Math.abs(nextDur - origDur) > 0.02 ? p : null;
        }
        setDragPreview({ layerID: layer.id, patch: p });
      }
    };

    const cleanup = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onUp);
      if (activeDragCleanupRef.current === cleanup) activeDragCleanupRef.current = null;
      setDragPreview(null);
      setVerticalDragState(null);
    };

    const onUp = () => {
      cleanup();
      if (latestInsertIndex != null && onMoveLayersToTrackSlot) {
        onMoveLayersToTrackSlot(
          sourceTrackClipIDs,
          latestInsertIndex,
          latestPatch ? [{ layerID: layer.id, patch: latestPatch }] : undefined
        );
      } else if (latestPatch) {
        onCommitLayerTiming(layer.id, latestPatch);
      }
    };

    activeDragCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onUp);
  };

  const startSubtitleCueDrag = (
    e: React.MouseEvent,
    cue: SubtitleCue,
    mode: 'move' | 'resizeLeft' | 'resizeRight'
  ) => {
    e.stopPropagation();
    if (e.button !== 0 || !baseItem) return;
    onSelectSubtitleCue?.(cue.id, false);
    const el = lanesRef.current;
    if (!el) return;
    e.preventDefault();
    activeDragCleanupRef.current?.();
    const rect = el.getBoundingClientRect();
    const startX = e.clientX;
    const origS = cue.start;
    const origE = cue.end;
    const dur = Math.max(0.15, origE - origS);
    let latestS = origS;
    let latestE = origE;
    let moved = false;

    const onMove = (ev: MouseEvent) => {
      if (Math.abs(ev.clientX - startX) > 2) moved = true;
      const dt = ((ev.clientX - startX) / Math.max(1, rect.width)) * totalDuration;
      if (mode === 'move') {
        const snappedS = snapTime(origS + dt);
        latestS = Number(Math.max(0, Math.min(Math.max(0, totalDuration - dur), snappedS)).toFixed(2));
        latestE = Number(Math.min(totalDuration, latestS + dur).toFixed(2));
      } else if (mode === 'resizeLeft') {
        const snappedS = snapTime(origS + dt);
        latestS = Number(Math.max(0, Math.min(Math.max(0, origE - 0.15), snappedS)).toFixed(2));
        latestE = origE;
      } else {
        const snappedE = snapTime(origE + dt);
        const maxEnd = Math.max(totalDuration, origE, origS + 0.15);
        latestS = origS;
        latestE = Number(
          Math.max(Math.min(maxEnd, origS + 0.15), Math.min(maxEnd, snappedE)).toFixed(2)
        );
      }
      setCueDragPreview({ cueID: cue.id, start: latestS, end: latestE });
    };

    const cleanup = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onUp);
      if (activeDragCleanupRef.current === cleanup) activeDragCleanupRef.current = null;
      setCueDragPreview(null);
    };

    const onUp = () => {
      cleanup();
      if (moved && (Math.abs(latestS - origS) > 0.02 || Math.abs(latestE - origE) > 0.02)) {
        onCommitSubtitleCueTiming?.(cue.id, { start: latestS, end: latestE });
      } else {
        onSelectSubtitleCue?.(cue.id, true);
      }
    };

    activeDragCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onUp);
  };

  const playheadPct = Math.max(0, Math.min(100, (playhead / Math.max(0.1, totalDuration)) * 100));
  const curSeg = segments[Math.max(0, Math.min(segments.length - 1, selectedSegmentIdx))];
  const curSegRate = normalizePlaybackRate(curSeg?.playbackRate);
  const selectedLayerObj = visibleOnThisVideo.find((l) => l.id === selectedLayerID) ?? null;

  const rulerTicks = useMemo(
    () => computeTimelineRulerTicks(totalDuration, lanesWidthPx),
    [totalDuration, lanesWidthPx]
  );

  const lanesWidthStyle: React.CSSProperties = isZoomed
    ? { width: lanesWidthPx, flexShrink: 0 }
    : { flex: 1, minWidth: 0 };

  const rulerHoverPct =
    rulerHoverTime != null && !isScrubbing
      ? Math.max(0, Math.min(100, (rulerHoverTime / Math.max(0.1, totalDuration)) * 100))
      : null;

  const snapGuidePct =
    isScrubbing && scrubSnapAnchor != null
      ? Math.max(0, Math.min(100, (scrubSnapAnchor / Math.max(0.1, totalDuration)) * 100))
      : null;

  const verticalDraggedIDSet = useMemo(
    () => new Set(verticalDragState?.draggedIDs ?? []),
    [verticalDragState]
  );

  const verticalInsertLineTopPx = useMemo(() => {
    if (!verticalDragState || verticalDragState.insertIndex == null) return null;
    const idx = Math.max(0, Math.min(visualTracksDesc.length, verticalDragState.insertIndex));
    let y = 0;
    for (let i = 0; i < idx; i++) {
      y += visualTracksDesc[i].subRowCount * 30;
    }
    return y;
  }, [verticalDragState, visualTracksDesc]);

  return (
    <div
      style={{
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        background: 'var(--panel)',
        borderTop: '1px solid var(--border)',
        overflow: 'hidden'
      }}
    >
      {/* Timeline Toolbar */}
      <div
        style={{
          padding: '5px 10px',
          borderBottom: '1px solid var(--border)',
          background: 'var(--surface)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexShrink: 0
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
          <strong style={{ fontSize: 12, marginRight: 2 }}>多轨剪辑时间轴</strong>

          <button
            className="dc-btn dc-btn-xs"
            disabled={!canUndo}
            title="撤销特效台操作"
            onClick={onUndo}
          >
            <Undo2 size={11} />
          </button>
          <button
            className="dc-btn dc-btn-xs"
            disabled={!canRedo}
            title="重做特效台操作"
            onClick={onRedo}
          >
            <Redo2 size={11} />
          </button>

          <div style={{ width: 1, height: 14, background: 'var(--border)', margin: '0 2px' }} />

          <button
            className="dc-btn dc-btn-xs"
            disabled={!baseItem || !selectedLayerObj || selectedLayerObj.locked}
            title="在当前播放头处分割选中的特效/音效轨道（快捷键 S）"
            onClick={() => {
              if (selectedLayerObj) onSplitLayer(selectedLayerObj.id);
            }}
          >
            <Scissors size={11} />
            分割特效 (S)
          </button>

          <div style={{ width: 1, height: 14, background: 'var(--border)', margin: '0 2px' }} />

          <button
            className="dc-btn dc-btn-xs"
            disabled={!baseItem}
            title="在当前播放头处分割主视频轨（快捷键 B）"
            onClick={onSplitMain}
          >
            <Scissors size={11} />
            分割主轨 (B)
          </button>

          <button
            className="dc-btn dc-btn-xs"
            disabled={!baseItem || segments.length <= 1}
            title="删除选中的主视频片段（仅作用于当前视频）"
            onClick={onDeleteMainSegment}
          >
            <Trash2 size={11} />
            删选段
          </button>

          <button
            className={`dc-btn dc-btn-xs ${curSeg?.muted ? 'dc-btn-danger' : ''}`}
            disabled={!baseItem}
            title="静音或取消静音当前选中的主视频片段"
            onClick={onToggleMainSegmentMute}
          >
            {curSeg?.muted ? <VolumeX size={11} /> : <Volume2 size={11} />}
            {curSeg?.muted ? '已静音段' : '静音此段'}
          </button>

          <select
            className="dc-select mono"
            disabled={!baseItem}
            title="调整当前选中主视频片段的播放倍速（仅作用于当前视频）"
            value={curSegRate}
            onChange={(e) => {
              if (!baseItem) return;
              onSetMainSegmentSpeed(
                Math.max(0, Math.min(segments.length - 1, selectedSegmentIdx)),
                Number(e.target.value)
              );
            }}
            style={{
              fontSize: 10.5,
              padding: '2px 5px',
              height: 22,
              borderColor:
                Math.abs(curSegRate - 1) > 0.005 ? 'var(--accent)' : 'var(--border)',
              color: Math.abs(curSegRate - 1) > 0.005 ? 'var(--accent)' : 'var(--text-primary)'
            }}
          >
            {MAIN_SEGMENT_SPEED_PRESETS.map((sp) => (
              <option key={sp} value={sp}>
                主轨 {sp}x
              </option>
            ))}
          </select>

          {videoHasCuts && (
            <button
              className="dc-btn dc-btn-xs"
              title="还原当前底片为未剪辑的完整原片"
              onClick={onResetMainCuts}
            >
              <RotateCcw size={11} />
              还原主轨
            </button>
          )}

          {onAddMarker && (
            <>
              <div style={{ width: 1, height: 14, background: 'var(--border)', margin: '0 2px' }} />
              <button
                className="dc-btn dc-btn-xs"
                disabled={!baseItem}
                onClick={() => onAddMarker(playhead)}
                style={{ color: 'var(--fx-amber)' }}
                title="在当前播放头打上节拍/爆点标记（快捷键 M，支持磁吸与双击编辑）"
              >
                <Flag size={11} />
                +标记 (M)
              </button>
            </>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
          {onToggleRippleSync && (
            <button
              className={`dc-btn dc-btn-xs ${rippleSync ? 'dc-btn-primary' : ''}`}
              onClick={onToggleRippleSync}
              title="主轨波纹联动：开启后删除/裁剪/变速主视频片段时，自动同步平移后续特效层、字幕与标记点"
            >
              <Link2 size={11} />
              波纹联动
            </button>
          )}

          <button
            className={`dc-btn dc-btn-xs ${snapEnabled ? 'dc-btn-primary' : ''}`}
            onClick={() => setSnapEnabled((v) => !v)}
            title="拖动播放头或特效块时磁吸对齐片段边界/分割点/槽位/标记点（拖动红线时按住 Alt 可临时忽略磁吸）"
          >
            <Magnet size={11} />
            磁吸
          </button>

          <label
            style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: 'var(--text-secondary)' }}
            title={`缩放时间轴（也可用 ${shortcutPrefix}+滚轮缩放，双击倍率还原 1x）`}
          >
            缩放
            <input
              type="range"
              className="dc-slider"
              style={{ width: 64 }}
              min={TIMELINE_MIN_ZOOM}
              max={TIMELINE_MAX_ZOOM}
              step={0.25}
              value={zoom}
              onChange={(e) => handleZoomSliderChange(Number(e.target.value))}
            />
            <span
              className="mono"
              onDoubleClick={() => handleZoomSliderChange(1)}
              style={{
                fontSize: 10,
                color: isZoomed ? 'var(--accent)' : 'var(--text-tertiary)',
                minWidth: 26,
                cursor: 'pointer'
              }}
              title="双击重置为 1.0x"
            >
              {zoom.toFixed(1)}x
            </span>
          </label>

          <span className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)', minWidth: 94, textAlign: 'right' }}>
            {clock(playhead)} / {clock(totalDuration)}
          </span>
        </div>
      </div>

      {/* Multi-Select Inline Batch Action Bar */}
      <MultiSelectTimelineBar
        count={effectiveMultiSelectedIDs.length}
        anyVisible={visibleOnThisVideo.some((l) => multiSelectedSet.has(l.id) && l.visible)}
        onAlignToPlayhead={handleBatchAlignToPlayhead}
        onToggleVisible={handleBatchToggleVisible}
        onBatchDelete={handleBatchDelete}
        onClear={() => setMultiSelectedIDs([])}
      />

      {/* Unified Bidirectional Scroll Viewport (Sticky Ruler on top + Sticky Headers on left) */}
      <div
        ref={scrollViewportRef}
        style={{
          flex: 1,
          minHeight: 0,
          overflow: 'auto',
          position: 'relative',
          background: 'var(--window-bg)'
        }}
      >
        <div
          style={{
            width: isZoomed ? `${TRACK_HEADER_WIDTH + lanesWidthPx}px` : '100%',
            minWidth: '100%',
            minHeight: '100%',
            display: 'flex',
            flexDirection: 'column',
            position: 'relative'
          }}
        >
          {/* Sticky Top Time Ruler Row */}
          <div
            style={{
              display: 'flex',
              position: 'sticky',
              top: 0,
              zIndex: 25,
              flexShrink: 0,
              background: 'var(--surface)'
            }}
          >
            {/* Top-Left Sticky Corner Header */}
            <div
              title="上下拖动右侧时间轴上的特效片段即可调整层级关系（上层盖住下层）"
              style={{
                width: TRACK_HEADER_WIDTH,
                flexShrink: 0,
                height: 26,
                padding: '0 8px',
                borderRight: '1px solid var(--border)',
                borderBottom: '1px solid var(--border)',
                background: 'var(--surface)',
                position: 'sticky',
                left: 0,
                zIndex: 30,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                fontSize: 10.5,
                color: 'var(--text-tertiary)'
              }}
            >
              <span>轨道 / 层级（上盖下）</span>
              <span>
                {visualLayersDesc.length > visualTracksDesc.length
                  ? `${visualTracksDesc.length} 轨 · ${visualLayersDesc.length} 段`
                  : `${visualTracksDesc.length} 层`}
              </span>
            </div>

            {/* Interactive Time Ruler */}
            <div
              onMouseDown={(e) => startPlayheadScrub(e, { preserveGrabOffset: false })}
              onMouseMove={(e) => {
                if (isScrubbingRef.current || !baseItem) return;
                const el = lanesRef.current;
                if (!el) return;
                const rect = el.getBoundingClientRect();
                const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
                setRulerHoverTime(Number((pct * totalDuration).toFixed(2)));
              }}
              onMouseLeave={() => setRulerHoverTime(null)}
              title="点击或左右拖动调节播放头与画面进度（支持按住 Alt 忽略磁吸、←/→ 微调）"
              style={{
                ...lanesWidthStyle,
                height: 26,
                borderBottom: '1px solid var(--border)',
                background: 'var(--surface)',
                position: 'relative',
                cursor: isScrubbing ? 'grabbing' : 'ew-resize',
                userSelect: 'none'
              }}
            >
              {/* Minor Sub-Ticks */}
              {rulerTicks.minor.map((tk, i) => (
                <div
                  key={`m-${i}`}
                  style={{
                    position: 'absolute',
                    left: `${tk.pct}%`,
                    bottom: 0,
                    height: 6,
                    borderLeft: '1px solid color-mix(in srgb, var(--border) 80%, transparent)',
                    pointerEvents: 'none'
                  }}
                />
              ))}

              {/* Major Ticks & Labels */}
              {rulerTicks.major.map((tk, i) => {
                const nearRightEdge = tk.pct > 93;
                return (
                  <div
                    key={`M-${i}`}
                    style={{
                      position: 'absolute',
                      left: `${tk.pct}%`,
                      top: 0,
                      bottom: 0,
                      borderLeft: '1px solid var(--border)',
                      pointerEvents: 'none'
                    }}
                  >
                    <span
                      className="mono"
                      style={{
                        position: 'absolute',
                        top: 3,
                        ...(nearRightEdge ? { right: 4 } : { left: 4 }),
                        fontSize: 10,
                        lineHeight: '12px',
                        color: 'var(--text-tertiary)',
                        whiteSpace: 'nowrap'
                      }}
                    >
                      {clock(tk.time)}
                    </span>
                  </div>
                );
              })}

              {/* Timeline Beat / Punchline Marker Pins (M key) */}
              {baseItem?.markers &&
                baseItem.markers.map((mk) => {
                  const displayTime =
                    markerDragPreview && markerDragPreview.markerID === mk.id
                      ? markerDragPreview.time
                      : mk.time;
                  const mkPct = Math.max(
                    0,
                    Math.min(100, (displayTime / Math.max(0.1, totalDuration)) * 100)
                  );
                  const mkColor = mk.color || '#F59E0B';
                  const mkHex = mkColor.replace('#', '').trim();
                  const mkTextColor = (() => {
                    if (!/^[0-9a-fA-F]{6}$/.test(mkHex)) return '#090D16';
                    const r = parseInt(mkHex.slice(0, 2), 16);
                    const g = parseInt(mkHex.slice(2, 4), 16);
                    const b = parseInt(mkHex.slice(4, 6), 16);
                    return (0.299 * r + 0.587 * g + 0.114 * b) / 255 >= 0.55 ? '#090D16' : '#FFFFFF';
                  })();
                  return (
                    <div
                      key={mk.id}
                      onMouseDown={(e) => startMarkerDrag(e, mk.id, mk.time)}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        setEditingMarker({ markerID: mk.id, x: e.clientX, y: e.clientY });
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setEditingMarker({ markerID: mk.id, x: e.clientX, y: e.clientY });
                      }}
                      title={`标记：${mk.label} @ ${clock(displayTime)}（单击跳转，拖动移动，双击/右键编辑或删除）`}
                      style={{
                        position: 'absolute',
                        left: `${mkPct}%`,
                        bottom: 1,
                        transform: 'translateX(-50%)',
                        zIndex: 16,
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center'
                      }}
                    >
                      <div
                        style={{
                          padding: '0 4px',
                          height: 13,
                          borderRadius: 3,
                          background: mkColor,
                          color: mkTextColor,
                          fontSize: 9,
                          fontWeight: 700,
                          lineHeight: '13px',
                          whiteSpace: 'nowrap',
                          maxWidth: 82,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          boxShadow: '0 1px 3px rgba(0,0,0,0.45)'
                        }}
                      >
                        {mk.label}
                      </div>
                      <div
                        style={{
                          width: 0,
                          height: 0,
                          borderLeft: '4px solid transparent',
                          borderRight: '4px solid transparent',
                          borderTop: `4px solid ${mkColor}`
                        }}
                      />
                    </div>
                  );
                })}

              {/* Ruler Hover Preview Indicator */}
              {rulerHoverPct != null && rulerHoverTime != null && !playheadHover && (
                <div
                  style={{
                    position: 'absolute',
                    left: `${rulerHoverPct}%`,
                    top: 0,
                    bottom: 0,
                    width: 1,
                    background: 'color-mix(in srgb, var(--text-secondary) 55%, transparent)',
                    pointerEvents: 'none',
                    zIndex: 8
                  }}
                >
                  <div
                    className="mono"
                    style={{
                      position: 'absolute',
                      top: 2,
                      ...(rulerHoverPct > 84 ? { right: 4 } : { left: 4 }),
                      padding: '0 4px',
                      borderRadius: 3,
                      fontSize: 9.5,
                      lineHeight: '14px',
                      whiteSpace: 'nowrap',
                      background: 'color-mix(in srgb, var(--card) 92%, transparent)',
                      color: 'var(--text-secondary)',
                      border: '1px solid var(--border)'
                    }}
                  >
                    {clock(rulerHoverTime)}
                  </div>
                </div>
              )}

              {/* Playhead Draggable Shield Handle (CapCut-style) */}
              <div
                onMouseDown={(e) => {
                  e.stopPropagation();
                  startPlayheadScrub(e, { preserveGrabOffset: true });
                }}
                onMouseEnter={() => setPlayheadHover(true)}
                onMouseLeave={() => setPlayheadHover(false)}
                title="左右拖动红线调节进度（按住 Alt 临时关闭磁吸）"
                style={{
                  position: 'absolute',
                  left: `${playheadPct}%`,
                  top: 0,
                  bottom: 0,
                  width: 20,
                  transform: 'translateX(-50%)',
                  cursor: isScrubbing ? 'grabbing' : 'grab',
                  zIndex: 14,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center'
                }}
              >
                <svg
                  width="13"
                  height="14"
                  viewBox="0 0 13 14"
                  style={{
                    display: 'block',
                    marginTop: 1,
                    flexShrink: 0,
                    transform: isScrubbing || playheadHover ? 'scale(1.08)' : 'scale(1)',
                    transformOrigin: 'top center',
                    transition: 'transform 80ms ease',
                    filter:
                      isScrubbing || playheadHover
                        ? 'drop-shadow(0 0 5px color-mix(in srgb, var(--danger) 75%, transparent))'
                        : 'drop-shadow(0 1px 2px rgba(0,0,0,0.45))',
                    pointerEvents: 'none'
                  }}
                >
                  <path
                    d="M1.5 0.8 H11.5 A1.2 1.2 0 0 1 12.7 2 V7.8 L6.5 13.4 L0.3 7.8 V2 A1.2 1.2 0 0 1 1.5 0.8 Z"
                    fill="var(--danger)"
                    stroke="rgba(255,255,255,0.45)"
                    strokeWidth="0.7"
                  />
                  <line
                    x1="6.5"
                    y1="3.4"
                    x2="6.5"
                    y2="8.2"
                    stroke="rgba(255,255,255,0.65)"
                    strokeWidth="1"
                    strokeLinecap="round"
                  />
                </svg>
                <div
                  style={{
                    width: isScrubbing || playheadHover ? 2 : 1.5,
                    flex: 1,
                    background: 'var(--danger)',
                    pointerEvents: 'none'
                  }}
                />
                {isScrubbing && (
                  <div
                    className="mono"
                    style={{
                      position: 'absolute',
                      top: 3,
                      ...(playheadPct > 80 ? { right: 16 } : { left: 16 }),
                      padding: '1px 6px',
                      borderRadius: 4,
                      fontSize: 10,
                      fontWeight: 700,
                      lineHeight: '16px',
                      whiteSpace: 'nowrap',
                      background: scrubSnapAnchor != null ? 'var(--accent)' : 'var(--danger)',
                      color: scrubSnapAnchor != null ? 'var(--accent-contrast)' : '#FFFFFF',
                      boxShadow: '0 2px 8px rgba(0,0,0,0.42)',
                      pointerEvents: 'none',
                      zIndex: 20
                    }}
                  >
                    {clock(playhead)}
                    {scrubSnapAnchor != null ? ' · 对齐' : ''}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Tracks Body Row */}
          <div style={{ display: 'flex', flex: 1, position: 'relative' }}>
            {/* Left Sticky Track Headers */}
            <div
              style={{
                width: TRACK_HEADER_WIDTH,
                flexShrink: 0,
                position: 'sticky',
                left: 0,
                zIndex: 18,
                borderRight: '1px solid var(--border)',
                background: 'var(--surface)',
                display: 'flex',
                flexDirection: 'column'
              }}
            >
              {/* Visual Track Headers (grouped by shared trackID) */}
          {visualTracksDesc.map((track) => {
            const selectedInTrack = track.clips.find((c) => c.id === selectedLayerID) ?? null;
            const playheadClip =
              track.clips.find((c) => {
                if (!baseItem) return false;
                const r = resolveLayerTimeRange(c, baseItem);
                return !r.outOfBounds && playhead >= r.start && playhead <= r.end;
              }) ?? null;
            const activeClip = selectedInTrack ?? playheadClip ?? track.clips[0];
            const isSel = Boolean(selectedInTrack);
            const isMulti = track.clips.length > 1;
            const color = layerAccentColor(track.accentLayer);
            const rowHeight = track.subRowCount * 30;
            return (
              <div
                key={track.trackID}
                onClick={() => {
                  if (multiSelectedIDs.length > 0) setMultiSelectedIDs([]);
                  onSelectLayer(activeClip.id);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  if (multiSelectedIDs.length > 0) setMultiSelectedIDs([]);
                  onSelectLayer(activeClip.id);
                  setLayerContextMenu({ x: e.clientX, y: e.clientY, layerID: activeClip.id });
                }}
                style={{
                  height: rowHeight,
                  padding: '0 6px',
                  borderBottom: '1px solid var(--border)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 4,
                  cursor: 'pointer',
                  background: isSel ? 'color-mix(in srgb, var(--accent) 12%, transparent)' : 'transparent'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, flex: 1 }}>
                  <span
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: '50%',
                      background: color,
                      flexShrink: 0
                    }}
                  />
                  <span
                    className="truncate"
                    style={{
                      fontSize: 11,
                      fontWeight: isSel ? 600 : 400,
                      opacity: track.anyVisible ? 1 : 0.45
                    }}
                    title={
                      isMulti
                        ? `${track.displayName}（同轨共 ${track.clips.length} 段特效）`
                        : activeClip.name
                    }
                  >
                    {track.displayName}
                  </span>
                  {isMulti && (
                    <span
                      className="mono"
                      style={{
                        fontSize: 9,
                        padding: '0 4px',
                        borderRadius: 999,
                        background: 'color-mix(in srgb, var(--accent) 18%, transparent)',
                        color: 'var(--accent)',
                        flexShrink: 0,
                        fontWeight: 600
                      }}
                      title={`该轨道包含 ${track.clips.length} 段特效`}
                    >
                      ×{track.clips.length}
                    </span>
                  )}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
                  {track.allVideoOnly && (
                    <span
                      style={{
                        fontSize: 9,
                        padding: '0 3px',
                        borderRadius: 3,
                        background: 'color-mix(in srgb, var(--warning) 20%, transparent)',
                        color: 'var(--warning)'
                      }}
                    >
                      单
                    </span>
                  )}
                  <button
                    title={
                      isMulti
                        ? track.anyVisible
                          ? '隐藏整条轨道'
                          : '显示整条轨道'
                        : activeClip.visible
                          ? '隐藏此层'
                          : '显示此层'
                    }
                    onClick={(e) => {
                      e.stopPropagation();
                      if (isMulti && onToggleTrackVisible) {
                        onToggleTrackVisible(track.trackID, !track.anyVisible);
                      } else {
                        onToggleLayerVisible(activeClip.id, !activeClip.visible);
                      }
                    }}
                    style={{
                      color: track.anyVisible ? 'var(--text-secondary)' : 'var(--text-tertiary)',
                      padding: 1
                    }}
                  >
                    {track.anyVisible ? <Eye size={11} /> : <EyeOff size={11} />}
                  </button>
                  <button
                    title={
                      isMulti
                        ? track.allLocked
                          ? '解锁整条轨道'
                          : '锁定整条轨道'
                        : activeClip.locked
                          ? '解锁'
                          : '锁定位置与时间'
                    }
                    onClick={(e) => {
                      e.stopPropagation();
                      if (isMulti && onToggleTrackLocked) {
                        onToggleTrackLocked(track.trackID, !track.allLocked);
                      } else {
                        onToggleLayerLocked(activeClip.id, !activeClip.locked);
                      }
                    }}
                    style={{
                      color: track.allLocked ? 'var(--warning)' : 'var(--text-tertiary)',
                      padding: 1
                    }}
                  >
                    {track.allLocked ? <Lock size={10} /> : <Unlock size={10} />}
                  </button>
                  <button
                    title={isMulti ? `删除整条轨道（共 ${track.clips.length} 段）` : '删除此层'}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (isMulti && onDeleteTrack) {
                        onDeleteTrack(track.trackID);
                      } else {
                        onDeleteLayer(activeClip.id);
                      }
                    }}
                    style={{ color: 'var(--text-tertiary)', padding: 1 }}
                  >
                    <Trash2 size={10} />
                  </button>
                </div>
              </div>
            );
          })}

          {verticalInsertLineTopPx != null && (
            <div
              style={{
                position: 'absolute',
                left: 0,
                right: 0,
                top: Math.max(0, verticalInsertLineTopPx - 1.5),
                height: 3,
                background: 'var(--accent)',
                boxShadow: '0 0 8px color-mix(in srgb, var(--accent) 70%, transparent)',
                pointerEvents: 'none',
                zIndex: 5
              }}
            >
              <span
                style={{
                  position: 'absolute',
                  left: 3,
                  top: -2.5,
                  width: 8,
                  height: 8,
                  borderRadius: '50%',
                  background: 'var(--accent)',
                  border: '1.5px solid var(--surface)'
                }}
              />
            </div>
          )}

          {/* Subtitle Track Header */}
          <div
            onClick={() => onSelectSubtitleCue?.(selectedSubtitleCueID, false)}
            style={{
              height: 30,
              padding: '0 8px',
              borderBottom: '1px solid var(--border)',
              background:
                subtitleConfig?.workMode === 'patchSelected'
                  ? 'rgba(147, 51, 234, 0.08)'
                  : 'transparent',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 4,
              fontSize: 11,
              cursor: 'pointer'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  background: subtitleConfig?.workMode === 'patchSelected' ? '#A855F7' : '#06B6D4',
                  flexShrink: 0
                }}
              />
              <span className="truncate" style={{ fontWeight: 600 }}>
                字幕轨 ({enabledSubtitleCount}/{subtitleCues.length})
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 3, flexShrink: 0 }}>
              {subtitleConfig?.workMode === 'patchSelected' && (
                <span
                  style={{
                    fontSize: 9,
                    padding: '0 4px',
                    borderRadius: 3,
                    background: 'rgba(168, 85, 247, 0.22)',
                    color: 'var(--fx-purple)'
                  }}
                >
                  局部改字
                </span>
              )}
              {onToggleSubtitleEnabled && subtitleConfig && (
                <button
                  title={subtitleConfig.enabled ? '隐藏字幕轨' : '显示字幕轨'}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleSubtitleEnabled(!subtitleConfig.enabled);
                  }}
                  style={{
                    color: subtitleConfig.enabled ? 'var(--accent)' : 'var(--text-tertiary)',
                    padding: 1
                  }}
                >
                  {subtitleConfig.enabled ? <Eye size={11} /> : <EyeOff size={11} />}
                </button>
              )}
            </div>
          </div>

          {/* Main Video Track Header */}
          <div
            style={{
              height: MAIN_TRACK_HEIGHT,
              padding: '0 8px',
              borderBottom: '1px solid var(--border)',
              background: 'var(--card)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 6,
              fontSize: 11.5,
              fontWeight: 600
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
              <Film size={12} color="var(--accent)" style={{ flexShrink: 0 }} />
              <span>主视频轨</span>
            </span>
            <span style={{ fontSize: 10.5, fontWeight: 400, color: 'var(--text-tertiary)', flexShrink: 0 }}>
              {baseItem ? `${segments.length} 段` : '无视频'}
            </span>
          </div>

          {/* Independent Audio Track Header */}
          <div
            style={{
              height: 30,
              padding: '0 8px',
              borderBottom: '1px solid var(--border)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: 11,
              color: 'var(--text-secondary)'
            }}
          >
            <span>独立音效轨 ({audioLayers.length})</span>
            {smartDucking && (
              <span style={{ fontSize: 9.5, color: 'var(--accent)' }}>闪避开</span>
            )}
          </div>
          </div>

            {/* Right Interactive Multi-Track Lanes */}
            <div
              ref={lanesRef}
              onMouseDown={handleLanesMouseDown}
              onDragOver={(e) => {
                const isEffectDrag =
                  Boolean(draggingEffect) || e.dataTransfer.types.includes(EFFECTS_DRAG_MIME);
                if (!isEffectDrag) return;
                e.preventDefault();
                e.stopPropagation();
                e.dataTransfer.dropEffect = 'copy';
                const el = lanesRef.current;
                if (!el) return;
                const rect = el.getBoundingClientRect();
                const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
                const snapped = snapTime(Number((pct * totalDuration).toFixed(2)));
                setTimelineDropTime(Math.max(0, Math.min(totalDuration, snapped)));
              }}
              onDragLeave={(e) => {
                if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                setTimelineDropTime(null);
              }}
              onDrop={(e) => {
                let payload: EffectsDragPayload | null = draggingEffect;
                if (!payload) {
                  const raw = e.dataTransfer.getData(EFFECTS_DRAG_MIME);
                  if (raw) {
                    try {
                      payload = JSON.parse(raw) as EffectsDragPayload;
                    } catch {
                      payload = null;
                    }
                  }
                }
                if (!payload) return;
                e.preventDefault();
                e.stopPropagation();
                let dropT = timelineDropTime ?? playhead;
                const el = lanesRef.current;
                if (el) {
                  const rect = el.getBoundingClientRect();
                  const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
                  dropT = Math.max(0, Math.min(totalDuration, snapTime(Number((pct * totalDuration).toFixed(2)))));
                }
                setTimelineDropTime(null);
                onDropEffectOnTimeline(payload, dropT);
              }}
              style={{
                ...lanesWidthStyle,
                position: 'relative',
                background: 'var(--window-bg)',
                display: 'flex',
                flexDirection: 'column',
                userSelect: 'none',
                outline:
                  timelineDropTime != null
                    ? '2px dashed var(--accent)'
                    : draggingEffect
                      ? '1px dashed color-mix(in srgb, var(--accent) 45%, transparent)'
                      : 'none',
                outlineOffset: -2
              }}
            >
              {/* Visual Effect Track Lanes (grouped by shared trackID) */}
            {visualTracksDesc.map((track, trackIdx) => {
              const rowHeight = track.subRowCount * 30;
              const outOfBoundsClips: EffectsLayer[] = [];
              const rowHasVerticalDrag =
                verticalDragState != null &&
                track.clips.some((c) => verticalDraggedIDSet.has(c.id));

              return (
                <div
                  key={track.trackID}
                  data-visual-track-index={trackIdx}
                  data-visual-track-id={track.trackID}
                  style={{
                    height: rowHeight,
                    borderBottom: '1px solid var(--border)',
                    position: 'relative',
                    zIndex: rowHasVerticalDrag ? 16 : undefined
                  }}
                >
                  {track.clips.map((layer) => {
                    const color = layerAccentColor(layer);
                    const rng = baseItem
                      ? resolveLayerTimeRange(layer, baseItem)
                      : {
                          start: layer.startOffset,
                          end: layer.startOffset + layer.duration,
                          duration: layer.duration,
                          clipped: false,
                          outOfBounds: false,
                          boundSlotName: null
                        };
                    if (rng.outOfBounds) {
                      outOfBoundsClips.push(layer);
                      return null;
                    }
                    const leftPct = (rng.start / Math.max(0.1, totalDuration)) * 100;
                    const widthPct = Math.max(2.0, (rng.duration / Math.max(0.1, totalDuration)) * 100);
                    const isMultiSel = multiSelectedSet.has(layer.id);
                    const isSel = selectedLayerID === layer.id || isMultiSel;
                    const isVerticallyDragging = verticalDraggedIDSet.has(layer.id);
                    const subRow = track.clipSubRows.get(layer.id) ?? 0;

                    const timingTag =
                      layer.timingMode === 'fullDuration'
                        ? '全片常驻'
                        : layer.timingMode === 'fromEnd'
                          ? `距尾 ${layer.startOffset.toFixed(1)}s`
                          : layer.timingMode === 'percent'
                            ? `${Math.round(layer.startOffset)}% 处`
                            : `${rng.start.toFixed(1)}-${rng.end.toFixed(1)}s`;

                    return (
                      <React.Fragment key={layer.id}>
                        {isVerticallyDragging && (
                          <div
                            style={{
                              position: 'absolute',
                              left: `${leftPct}%`,
                              width: `calc(${widthPct}% - 1px)`,
                              minWidth: 10,
                              top: subRow * 30 + 3,
                              height: 24,
                              borderRadius: 5,
                              border: '1px dashed color-mix(in srgb, var(--accent) 65%, transparent)',
                              background: 'color-mix(in srgb, var(--accent) 8%, transparent)',
                              pointerEvents: 'none',
                              zIndex: 1
                            }}
                          />
                        )}
                      <div
                        data-clip-layer-id={layer.id}
                        title={
                          layer.locked
                            ? '已锁定，解锁后可拖动调整时间或上下换层'
                            : layer.timingMode === 'fullDuration'
                              ? '上下拖动可调整图层层级（全片常驻）'
                              : '左右拖动调整时间，上下拖动调整图层层级'
                        }
                        onMouseDown={(e) => startClipDrag(e, layer, 'move')}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          onSelectLayer(layer.id);
                          setLayerContextMenu({ x: e.clientX, y: e.clientY, layerID: layer.id });
                        }}
                        style={{
                          position: 'absolute',
                          left: `${leftPct}%`,
                          width: `calc(${widthPct}% - 1px)`,
                          minWidth: 10,
                          top: subRow * 30 + 3,
                          height: 24,
                          borderRadius: 5,
                          background: `color-mix(in srgb, ${color} 24%, var(--card))`,
                          border:
                            isVerticallyDragging || isSel
                              ? '1.5px solid var(--accent)'
                              : `1px solid ${color}`,
                          boxShadow: isVerticallyDragging
                            ? '0 6px 18px rgba(0, 0, 0, 0.36), 0 0 0 1px color-mix(in srgb, var(--accent) 60%, transparent)'
                            : isMultiSel
                              ? '0 0 0 1px color-mix(in srgb, var(--accent) 55%, transparent)'
                              : undefined,
                          transform:
                            isVerticallyDragging && verticalDragState
                              ? `translateY(${verticalDragState.deltaY}px)`
                              : undefined,
                          opacity: isVerticallyDragging ? 0.9 : layer.visible ? 1 : 0.4,
                          padding: '0 10px 0 10px',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                          overflow: 'hidden',
                          zIndex: isVerticallyDragging ? 16 : isSel ? 4 : 1,
                          pointerEvents: isVerticallyDragging ? 'none' : undefined,
                          cursor: layer.locked
                            ? 'pointer'
                            : isVerticallyDragging
                              ? 'grabbing'
                              : 'grab'
                        }}
                      >
                        {/* Left edge trim handle */}
                        {!layer.locked && (
                          <div
                            onMouseDown={(e) => startClipDrag(e, layer, 'resizeLeft')}
                            title="拖动左边缘调整入画时刻与持续时长"
                            style={{
                              position: 'absolute',
                              left: 0,
                              top: 0,
                              bottom: 0,
                              width: 7,
                              cursor: 'ew-resize',
                              background: isSel ? 'var(--accent)' : 'transparent',
                              opacity: 0.7,
                              zIndex: 2
                            }}
                          />
                        )}

                        <span className="truncate" style={{ fontSize: 10.5, fontWeight: 500, position: 'relative', zIndex: 1 }}>
                          {layer.name}
                          {rng.boundSlotName ? ` · [${rng.boundSlotName}]` : ''}
                        </span>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0, position: 'relative', zIndex: 1 }}>
                          {((layer.enterAnim && layer.enterAnim !== 'none') ||
                            (layer.exitAnim && layer.exitAnim !== 'none')) && (
                            <span
                              style={{
                                fontSize: 8.5,
                                fontWeight: 600,
                                padding: '0 3px',
                                borderRadius: 3,
                                background: 'rgba(168, 85, 247, 0.25)',
                                color: 'var(--fx-purple)'
                              }}
                            >
                              动效
                            </span>
                          )}
                          {isLayerSpeedAdjustable(layer) &&
                            Math.abs(normalizePlaybackRate(layer.playbackRate) - 1) > 0.005 && (
                              <span
                                className="mono"
                                style={{
                                  fontSize: 9,
                                  fontWeight: 700,
                                  padding: '0 4px',
                                  borderRadius: 3,
                                  background: 'color-mix(in srgb, var(--accent) 22%, transparent)',
                                  color: 'var(--accent)'
                                }}
                              >
                                {formatPlaybackRate(layer.playbackRate)}
                              </span>
                            )}
                          <span className="mono" style={{ fontSize: 9.5, color: 'var(--text-secondary)' }}>
                            {timingTag}
                          </span>
                        </span>

                        {/* Keyframe diamond markers */}
                        {layer.keyframes &&
                          layer.keyframes.length > 0 &&
                          sortLayerKeyframes(layer.keyframes).map((kf) => {
                            const kfPct = Math.max(
                              2,
                              Math.min(98, (kf.time / Math.max(0.1, rng.duration)) * 100)
                            );
                            return (
                              <button
                                key={kf.id}
                                type="button"
                                title={`关键帧 @ ${clock(rng.start + kf.time)}（点击跳转）`}
                                onMouseDown={(ev) => {
                                  ev.stopPropagation();
                                }}
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  if (multiSelectedIDs.length > 0) setMultiSelectedIDs([]);
                                  onSelectLayer(layer.id);
                                  onSeek(Number((rng.start + kf.time).toFixed(2)));
                                }}
                                style={{
                                  position: 'absolute',
                                  left: `${kfPct}%`,
                                  bottom: 2,
                                  width: 7,
                                  height: 7,
                                  transform: 'translateX(-50%) rotate(45deg)',
                                  background: '#FBBF24',
                                  border: '1px solid #0B1220',
                                  borderRadius: 1,
                                  zIndex: 3,
                                  padding: 0
                                }}
                              />
                            );
                          })}

                        {/* Right edge resize handle */}
                        {!layer.locked && (
                          <div
                            onMouseDown={(e) => startClipDrag(e, layer, 'resizeRight')}
                            title="拖动右边缘调整持续时长"
                            style={{
                              position: 'absolute',
                              right: 0,
                              top: 0,
                              bottom: 0,
                              width: 7,
                              cursor: 'ew-resize',
                              background: isSel ? 'var(--accent)' : 'transparent',
                              opacity: 0.7,
                              zIndex: 2
                            }}
                          />
                        )}
                      </div>
                      </React.Fragment>
                    );
                  })}

                  {outOfBoundsClips.length > 0 && (
                    <div
                      style={{
                        position: 'absolute',
                        right: 6,
                        top: 4,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 4,
                        zIndex: 5
                      }}
                    >
                      {outOfBoundsClips.map((oobLayer) => (
                        <button
                          key={oobLayer.id}
                          type="button"
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={() => {
                            if (multiSelectedIDs.length > 0) setMultiSelectedIDs([]);
                            onSelectLayer(oobLayer.id);
                          }}
                          title={`「${oobLayer.name}」超出本视频时长（未触发，点击选中调整或删除）`}
                          style={{
                            fontSize: 9.5,
                            padding: '1px 6px',
                            borderRadius: 999,
                            border:
                              selectedLayerID === oobLayer.id
                                ? '1px solid var(--accent)'
                                : '1px solid var(--danger)',
                            background: 'color-mix(in srgb, var(--danger) 15%, var(--card))',
                            color: 'var(--danger)',
                            cursor: 'pointer'
                          }}
                        >
                          {track.clips.length === 1 ? '超出本视频时长（未触发）' : `${oobLayer.name} (超范围)`}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}

            {verticalInsertLineTopPx != null && verticalDragState && (
              <div
                data-vertical-insert-indicator="true"
                style={{
                  position: 'absolute',
                  left: 0,
                  right: 0,
                  top: Math.max(0, verticalInsertLineTopPx - 1.5),
                  height: 3,
                  background: 'var(--accent)',
                  boxShadow: '0 0 8px color-mix(in srgb, var(--accent) 70%, transparent)',
                  pointerEvents: 'none',
                  zIndex: 17
                }}
              >
                {verticalDragState.label && (
                  <span
                    style={{
                      position: 'absolute',
                      left: Math.max(8, viewportScrollLeft + 10),
                      top: verticalInsertLineTopPx <= 14 ? 5 : -19,
                      padding: '1px 7px',
                      borderRadius: 4,
                      background: 'var(--accent)',
                      color: 'var(--accent-contrast)',
                      fontSize: 10,
                      fontWeight: 700,
                      lineHeight: '15px',
                      whiteSpace: 'nowrap',
                      boxShadow: '0 2px 8px rgba(0, 0, 0, 0.35)'
                    }}
                  >
                    {verticalDragState.label}
                  </span>
                )}
              </div>
            )}

            {/* Subtitle Track Lane */}
            <div
              style={{
                height: 30,
                borderBottom: '1px solid var(--border)',
                background:
                  subtitleConfig?.workMode === 'patchSelected'
                    ? 'rgba(147, 51, 234, 0.04)'
                    : 'transparent',
                position: 'relative',
                opacity: subtitleConfig?.enabled === false ? 0.45 : 1
              }}
            >
              {subtitleCues.length === 0 ? (
                <div
                  style={{
                    position: 'absolute',
                    inset: 0,
                    display: 'flex',
                    alignItems: 'center',
                    paddingLeft: 10,
                    fontSize: 10,
                    color: 'var(--text-tertiary)',
                    pointerEvents: 'none'
                  }}
                >
                  字幕轨为空 · 可在左侧「字幕」页点击 AI 识别 / 导入 SRT，或手动「加一句 / 遮盖改字」
                </div>
              ) : (
                visibleSubtitleCues.map((cue) => {
                  const effStart =
                    cueDragPreview && cueDragPreview.cueID === cue.id
                      ? cueDragPreview.start
                      : cue.start;
                  const effEnd =
                    cueDragPreview && cueDragPreview.cueID === cue.id
                      ? cueDragPreview.end
                      : cue.end;
                  const dur = Math.max(0.12, effEnd - effStart);
                  const rawLp = (effStart / Math.max(0.1, totalDuration)) * 100;
                  const lp = Math.max(0, Math.min(98.2, rawLp));
                  const wp = Math.max(
                    1.2,
                    Math.min(100 - lp, Math.max(1.8, (dur / Math.max(0.1, totalDuration)) * 100))
                  );
                  const isSel = selectedSubtitleCueID === cue.id;
                  const isPatched = cue.enabled && cue.coverOriginal;
                  const accent = isPatched ? '#A855F7' : '#06B6D4';

                  return (
                    <div
                      key={cue.id}
                      onMouseDown={(e) => startSubtitleCueDrag(e, cue, 'move')}
                      title={`${clock(effStart)}–${clock(effEnd)} ${cue.text || '（空白遮盖擦除）'}${
                        !cue.enabled ? ' [保持原视频不变，点击可改这句]' : ''
                      }`}
                      style={{
                        position: 'absolute',
                        left: `${lp}%`,
                        width: `${wp}%`,
                        top: 3,
                        bottom: 3,
                        borderRadius: 5,
                        padding: '0 8px',
                        background: cue.enabled
                          ? `color-mix(in srgb, ${accent} 24%, var(--card))`
                          : 'color-mix(in srgb, var(--surface) 75%, transparent)',
                        border: isSel
                          ? `1.5px solid ${isPatched ? 'var(--fx-purple-accent)' : 'var(--accent)'}`
                          : cue.enabled
                            ? `1px solid ${accent}`
                            : '1px dashed var(--border)',
                        opacity: cue.enabled ? 1 : 0.62,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 4,
                        cursor: 'grab',
                        overflow: 'hidden'
                      }}
                    >
                      <div
                        onMouseDown={(e) => startSubtitleCueDrag(e, cue, 'resizeLeft')}
                        title="拖动左边缘调整字幕出现时刻"
                        style={{
                          position: 'absolute',
                          left: 0,
                          top: 0,
                          bottom: 0,
                          width: 6,
                          cursor: 'ew-resize',
                          background: isSel ? accent : 'transparent',
                          opacity: 0.75,
                          zIndex: 2
                        }}
                      />
                      {isPatched && (
                        <span
                          style={{
                            fontSize: 8.5,
                            fontWeight: 700,
                            padding: '0 3px',
                            borderRadius: 3,
                            background: 'rgba(168, 85, 247, 0.3)',
                            color: 'var(--fx-purple-strong)',
                            flexShrink: 0
                          }}
                        >
                          改
                        </span>
                      )}
                      <span
                        className="truncate"
                        style={{
                          fontSize: 10,
                          fontWeight: cue.enabled ? 600 : 400,
                          color: cue.enabled ? 'var(--text-primary)' : 'var(--text-tertiary)'
                        }}
                      >
                        {cue.text.trim() || (cue.coverOriginal ? '[擦除原字幕]' : '空字幕')}
                      </span>
                      <div
                        onMouseDown={(e) => startSubtitleCueDrag(e, cue, 'resizeRight')}
                        title="拖动右边缘调整字幕结束时刻"
                        style={{
                          position: 'absolute',
                          right: 0,
                          top: 0,
                          bottom: 0,
                          width: 6,
                          cursor: 'ew-resize',
                          background: isSel ? accent : 'transparent',
                          opacity: 0.75,
                          zIndex: 2
                        }}
                      />
                    </div>
                  );
                })
              )}
            </div>

            {/* Main Video Track Lane */}
            <div
              style={{
                height: MAIN_TRACK_HEIGHT,
                borderBottom: '1px solid var(--border)',
                background: 'color-mix(in srgb, var(--surface) 60%, transparent)',
                position: 'relative'
              }}
            >
              {/* Stitch Slot Boundary Markers */}
              {baseItem?.slotSpans &&
                baseItem.slotSpans.map((sp) => {
                  const lp = (sp.start / Math.max(0.1, totalDuration)) * 100;
                  const wp = ((sp.end - sp.start) / Math.max(0.1, totalDuration)) * 100;
                  return (
                    <div
                      key={sp.id + sp.start}
                      title={`槽位：${sp.name} (${clock(sp.start)} ~ ${clock(sp.end)})`}
                      style={{
                        position: 'absolute',
                        left: `${lp}%`,
                        width: `${wp}%`,
                        top: 0,
                        height: 3,
                        background: 'color-mix(in srgb, var(--accent) 55%, transparent)',
                        borderLeft: '1px solid var(--accent)',
                        borderRight: '1px solid var(--accent)',
                        zIndex: 2,
                        pointerEvents: 'none'
                      }}
                    />
                  );
                })}

              {baseItem &&
                (() => {
                  const displaySegments = segments.map((seg, i) =>
                    segDragPreview && segDragPreview.idx === i
                      ? { ...seg, start: segDragPreview.start, end: segDragPreview.end }
                      : seg
                  );
                  const displayTotal = Math.max(
                    0.1,
                    displaySegments.reduce((sum, s) => sum + segmentEffectiveDuration(s), 0)
                  );
                  let acc = 0;
                  const rawDur = Math.max(0.1, baseItem.duration);
                  return displaySegments.map((seg, idx) => {
                    const segRate = normalizePlaybackRate(seg.playbackRate);
                    const effLen = segmentEffectiveDuration(seg);
                    const lp = (acc / displayTotal) * 100;
                    const wp = (effLen / displayTotal) * 100;
                    acc += effLen;
                    const isSel = idx === selectedSegmentIdx;
                    const segLeftPx = (lp / 100) * lanesWidthPx;
                    const segWidthPx = Math.max(12, (wp / 100) * lanesWidthPx - 2);
                    const borderSize = isSel ? 4 : 2;
                    const videoStripH = Math.max(
                      24,
                      MAIN_TRACK_HEIGHT - MAIN_CLIP_PAD_TOP - MAIN_CLIP_PAD_BOTTOM - borderSize
                    );

                    const startSegTrim = (
                      ev: React.MouseEvent,
                      edge: 'left' | 'right'
                    ) => {
                      ev.stopPropagation();
                      ev.preventDefault();
                      const el = lanesRef.current;
                      if (!el || !baseItem) return;
                      activeDragCleanupRef.current?.();
                      const rect = el.getBoundingClientRect();
                      const startX = ev.clientX;
                      const origSeg = segments[idx] ?? seg;
                      const origS = origSeg.start;
                      const origE = origSeg.end;
                      let nextS = origS;
                      let nextE = origE;
                      const onMove = (mv: MouseEvent) => {
                        const dt =
                          ((mv.clientX - startX) / Math.max(1, rect.width)) *
                          totalDuration *
                          segRate;
                        if (edge === 'left') {
                          nextS = Number(Math.max(0, Math.min(origE - 0.25, origS + dt)).toFixed(2));
                        } else {
                          nextE = Number(
                            Math.max(origS + 0.25, Math.min(baseItem.duration, origE + dt)).toFixed(2)
                          );
                        }
                        setSegDragPreview({ idx, start: nextS, end: nextE });
                      };
                      const cleanup = () => {
                        window.removeEventListener('mousemove', onMove);
                        window.removeEventListener('mouseup', onUp);
                        window.removeEventListener('blur', onUp);
                        if (activeDragCleanupRef.current === cleanup) activeDragCleanupRef.current = null;
                        setSegDragPreview(null);
                      };
                      const onUp = () => {
                        cleanup();
                        if (Math.abs(nextS - origS) > 0.04 || Math.abs(nextE - origE) > 0.04) {
                          onTrimMainSegment(idx, nextS, nextE);
                        }
                      };
                      activeDragCleanupRef.current = cleanup;
                      window.addEventListener('mousemove', onMove);
                      window.addEventListener('mouseup', onUp);
                      window.addEventListener('blur', onUp);
                    };

                    return (
                      <div
                        key={seg.id}
                        onMouseDown={(e) => {
                          if (e.button !== 0) return;
                          e.stopPropagation();
                          onSelectSegment(idx);
                          startPlayheadScrub(e, { preserveGrabOffset: false });
                        }}
                        title={`段 ${idx + 1}（${clock(seg.start)}~${clock(seg.end)}）· 点击或左右拖动定位红线，拖动左右边缘裁剪`}
                        style={{
                          position: 'absolute',
                          left: `${lp}%`,
                          width: `calc(${wp}% - 2px)`,
                          top: MAIN_CLIP_PAD_TOP,
                          bottom: MAIN_CLIP_PAD_BOTTOM,
                          borderRadius: 5,
                          padding: 0,
                          background: '#0D1117',
                          border: isSel
                            ? '2px solid var(--accent)'
                            : '1px solid color-mix(in srgb, var(--text-primary) 24%, transparent)',
                          boxShadow: isSel
                            ? '0 0 0 1px color-mix(in srgb, var(--accent) 42%, transparent), 0 1px 4px rgba(0, 0, 0, 0.22)'
                            : '0 1px 2px rgba(0, 0, 0, 0.14)',
                          cursor: isScrubbing ? 'grabbing' : 'pointer',
                          overflow: 'hidden'
                        }}
                      >
                        <SegmentFilmstripBackdrop
                          filmstrip={filmstrip}
                          segStart={seg.start}
                          segEnd={seg.end}
                          rawDuration={rawDur}
                          segmentWidthPx={segWidthPx}
                          stripHeightPx={videoStripH}
                          viewportLeftInSegmentPx={viewportScrollLeft - segLeftPx}
                          viewportWidthPx={baseLanesWidth}
                          muted={seg.muted}
                        />

                        {/* Compact Floating High-Contrast Corner Pills */}
                        <div
                          style={{
                            position: 'absolute',
                            top: 2,
                            left: 9,
                            right: 9,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 4,
                            pointerEvents: 'none',
                            zIndex: 2
                          }}
                        >
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              minWidth: 0,
                              maxWidth: segWidthPx >= 95 ? '76%' : '100%'
                            }}
                          >
                            <span
                              className="truncate"
                              style={{
                                padding: '0 5px',
                                borderRadius: 3,
                                background: 'rgba(8, 12, 18, 0.68)',
                                backdropFilter: 'blur(3px)',
                                border: '1px solid rgba(255, 255, 255, 0.14)',
                                color: '#F8FAFC',
                                fontSize: 9.5,
                                fontWeight: 600,
                                lineHeight: '14px',
                                textShadow: '0 1px 1px rgba(0, 0, 0, 0.45)'
                              }}
                            >
                              {segWidthPx >= 64
                                ? `段 ${idx + 1} · ${clock(seg.start)}~${clock(seg.end)}`
                                : `段 ${idx + 1}`}
                            </span>
                            {seg.muted && (
                              <span
                                style={{
                                  flexShrink: 0,
                                  padding: '0 4px',
                                  borderRadius: 3,
                                  background: 'rgba(220, 38, 38, 0.88)',
                                  border: '1px solid rgba(255, 255, 255, 0.18)',
                                  color: '#FFFFFF',
                                  fontSize: 9,
                                  fontWeight: 700,
                                  lineHeight: '14px'
                                }}
                              >
                                静音
                              </span>
                            )}
                          </span>

                          {segWidthPx >= 95 && (
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                flexShrink: 0
                              }}
                            >
                              {Math.abs(segRate - 1) > 0.005 && (
                                <span
                                  className="mono"
                                  style={{
                                    fontSize: 9,
                                    fontWeight: 700,
                                    padding: '0 4px',
                                    borderRadius: 3,
                                    background: 'var(--accent)',
                                    color: 'var(--accent-contrast)',
                                    lineHeight: '14px'
                                  }}
                                >
                                  {formatPlaybackRate(segRate)}
                                </span>
                              )}
                              <span
                                className="mono"
                                style={{
                                  fontSize: 9,
                                  fontWeight: 600,
                                  padding: '0 4px',
                                  borderRadius: 3,
                                  background: 'rgba(8, 12, 18, 0.68)',
                                  backdropFilter: 'blur(3px)',
                                  border: '1px solid rgba(255, 255, 255, 0.14)',
                                  color: 'rgba(248, 250, 252, 0.92)',
                                  lineHeight: '14px'
                                }}
                              >
                                {effLen.toFixed(1)}s
                              </span>
                            </span>
                          )}
                        </div>

                        {/* Left Edge Trim Handle */}
                        <div
                          onMouseDown={(ev) => startSegTrim(ev, 'left')}
                          title="拖动左边缘掐头裁剪"
                          style={{
                            position: 'absolute',
                            left: 0,
                            top: 0,
                            bottom: 0,
                            width: 7,
                            cursor: 'ew-resize',
                            background: isSel ? 'var(--accent)' : 'transparent',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            zIndex: 4
                          }}
                        >
                          {isSel && (
                            <span
                              style={{
                                width: 2,
                                height: 14,
                                borderRadius: 1,
                                background: 'var(--accent-contrast)',
                                opacity: 0.85,
                                pointerEvents: 'none'
                              }}
                            />
                          )}
                        </div>

                        {/* Right Edge Trim Handle */}
                        <div
                          onMouseDown={(ev) => startSegTrim(ev, 'right')}
                          title="拖动右边缘去尾裁剪"
                          style={{
                            position: 'absolute',
                            right: 0,
                            top: 0,
                            bottom: 0,
                            width: 7,
                            cursor: 'ew-resize',
                            background: isSel ? 'var(--accent)' : 'transparent',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            zIndex: 4
                          }}
                        >
                          {isSel && (
                            <span
                              style={{
                                width: 2,
                                height: 14,
                                borderRadius: 1,
                                background: 'var(--accent-contrast)',
                                opacity: 0.85,
                                pointerEvents: 'none'
                              }}
                            />
                          )}
                        </div>
                      </div>
                    );
                  });
                })()}
            </div>

            {/* Independent Audio / SFX Track Lane */}
            <div
              style={{
                height: 30,
                borderBottom: '1px solid var(--border)',
                position: 'relative'
              }}
            >
              {(() => {
                const outOfBoundsAudio: EffectsLayer[] = [];
                const renderedAudio = audioLayers.map((aLayer) => {
                  const rng = baseItem
                    ? resolveLayerTimeRange(aLayer, baseItem)
                    : { start: aLayer.startOffset, end: aLayer.startOffset + aLayer.duration, duration: aLayer.duration, outOfBounds: false };
                  if (rng.outOfBounds) {
                    outOfBoundsAudio.push(aLayer);
                    return null;
                  }
                  const lp = (rng.start / Math.max(0.1, totalDuration)) * 100;
                  const wp = Math.max(3, (rng.duration / Math.max(0.1, totalDuration)) * 100);
                  const isMultiSel = multiSelectedSet.has(aLayer.id);
                  const isSel = selectedLayerID === aLayer.id || isMultiSel;
                  const audioRate = normalizePlaybackRate(aLayer.playbackRate);
                  const wfKey =
                    aLayer.audioPath?.trim() ||
                    `builtin:${aLayer.builtinSoundPack ?? '清脆金币收银风'}:${aLayer.builtinSFXSlot ?? '到账提示音'}`;
                  const sfxPeaks = audioWaveforms[wfKey] ?? [];
                  return (
                    <div
                      key={aLayer.id}
                      data-clip-layer-id={aLayer.id}
                      onMouseDown={(e) => startClipDrag(e, aLayer, 'move')}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        onSelectLayer(aLayer.id);
                        setLayerContextMenu({ x: e.clientX, y: e.clientY, layerID: aLayer.id });
                      }}
                      style={{
                        position: 'absolute',
                        left: `${lp}%`,
                        width: `${wp}%`,
                        top: 3,
                        bottom: 3,
                        borderRadius: 5,
                        padding: '0 8px 0 9px',
                        background: 'color-mix(in srgb, #EC4899 22%, var(--card))',
                        border: isSel ? '1.5px solid var(--accent)' : '1px solid #EC4899',
                        boxShadow: isMultiSel
                          ? '0 0 0 1px color-mix(in srgb, var(--accent) 55%, transparent)'
                          : undefined,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 4,
                        cursor: aLayer.locked || aLayer.timingMode === 'fullDuration' ? 'pointer' : 'grab',
                        overflow: 'hidden'
                      }}
                    >
                      <WaveformStrip peaks={sfxPeaks} color="#F472B6" opacity={0.34} />
                      {!aLayer.locked && (
                        <div
                          onMouseDown={(e) => startClipDrag(e, aLayer, 'resizeLeft')}
                          title="拖动左边缘调整入画时刻与持续时长"
                          style={{
                            position: 'absolute',
                            left: 0,
                            top: 0,
                            bottom: 0,
                            width: 6,
                            cursor: 'ew-resize',
                            background: isSel ? 'var(--accent)' : 'transparent',
                            opacity: 0.7,
                            zIndex: 2
                          }}
                        />
                      )}
                      <span className="truncate" style={{ fontSize: 10.5, fontWeight: 500, position: 'relative', zIndex: 1 }}>
                        {aLayer.name}
                      </span>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, flexShrink: 0, position: 'relative', zIndex: 1 }}>
                        {Math.abs(audioRate - 1) > 0.005 && (
                          <span
                            className="mono"
                            style={{
                              fontSize: 9,
                              fontWeight: 700,
                              padding: '0 3px',
                              borderRadius: 3,
                              background: 'color-mix(in srgb, var(--accent) 22%, transparent)',
                              color: 'var(--accent)'
                            }}
                          >
                            {formatPlaybackRate(audioRate)}
                          </span>
                        )}
                        <button
                          title={`复制此音效（${shortcutPrefix}C）`}
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            onCopyLayer(aLayer.id);
                          }}
                          style={{ color: 'var(--text-secondary)', flexShrink: 0 }}
                        >
                          <Copy size={9.5} />
                        </button>
                        <button
                          title="删除此音效"
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteLayer(aLayer.id);
                          }}
                          style={{ color: 'var(--text-secondary)', flexShrink: 0 }}
                        >
                          <Trash2 size={10} />
                        </button>
                      </span>
                      {!aLayer.locked && (
                        <div
                          onMouseDown={(e) => startClipDrag(e, aLayer, 'resizeRight')}
                          title="拖动右边缘调整持续时长"
                          style={{
                            position: 'absolute',
                            right: 0,
                            top: 0,
                            bottom: 0,
                            width: 6,
                            cursor: 'ew-resize',
                            zIndex: 2
                          }}
                        />
                      )}
                    </div>
                  );
                });
                return (
                  <>
                    {renderedAudio}
                    {outOfBoundsAudio.length > 0 && (
                      <div
                        style={{
                          position: 'absolute',
                          right: 6,
                          top: 4,
                          display: 'flex',
                          alignItems: 'center',
                          gap: 4,
                          zIndex: 4
                        }}
                      >
                        {outOfBoundsAudio.map((aLayer) => (
                          <button
                            key={aLayer.id}
                            type="button"
                            onMouseDown={(e) => e.stopPropagation()}
                            onClick={() => {
                              if (multiSelectedIDs.length > 0) setMultiSelectedIDs([]);
                              onSelectLayer(aLayer.id);
                            }}
                            title={`音效「${aLayer.name}」超出当前视频时长（点击选中调整入画时间或删除）`}
                            style={{
                              fontSize: 9.5,
                              padding: '1px 6px',
                              borderRadius: 999,
                              border:
                                selectedLayerID === aLayer.id
                                  ? '1px solid var(--accent)'
                                  : '1px solid var(--danger)',
                              background: 'color-mix(in srgb, var(--danger) 15%, var(--card))',
                              color: 'var(--danger)',
                              cursor: 'pointer'
                            }}
                          >
                            {aLayer.name} (超范围)
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                );
              })()}
            </div>

            {/* Marquee Multi-Select Rectangle */}
            {marqueeBox && (
              <div
                style={{
                  position: 'absolute',
                  left: marqueeBox.left,
                  top: marqueeBox.top,
                  width: marqueeBox.width,
                  height: marqueeBox.height,
                  border: '1px solid var(--accent)',
                  background: 'color-mix(in srgb, var(--accent) 16%, transparent)',
                  borderRadius: 3,
                  pointerEvents: 'none',
                  zIndex: 18
                }}
              />
            )}

            {/* Ruler Hover Reference Guide Line */}
            {rulerHoverPct != null && !playheadHover && (
              <div
                style={{
                  position: 'absolute',
                  left: `${rulerHoverPct}%`,
                  top: 0,
                  bottom: 0,
                  width: 1,
                  borderLeft: '1px dashed color-mix(in srgb, var(--text-secondary) 40%, transparent)',
                  pointerEvents: 'none',
                  zIndex: 9
                }}
              />
            )}

            {/* Magnetic Snap Alignment Guide Line while Scrubbing */}
            {snapGuidePct != null && (
              <div
                style={{
                  position: 'absolute',
                  left: `${snapGuidePct}%`,
                  top: 0,
                  bottom: 0,
                  width: 1,
                  borderLeft: '1px dashed var(--accent)',
                  boxShadow: '0 0 6px color-mix(in srgb, var(--accent) 65%, transparent)',
                  pointerEvents: 'none',
                  zIndex: 11
                }}
              />
            )}

            {/* Drag-and-Drop Vertical Time Insertion Indicator */}
            {timelineDropTime != null && (
              <div
                style={{
                  position: 'absolute',
                  left: `${Math.max(0, Math.min(100, (timelineDropTime / Math.max(0.1, totalDuration)) * 100))}%`,
                  top: 0,
                  bottom: 0,
                  width: 2,
                  background: 'var(--accent)',
                  pointerEvents: 'none',
                  zIndex: 14
                }}
              >
                <div
                  style={{
                    position: 'absolute',
                    top: 2,
                    left: 6,
                    background: 'var(--accent)',
                    color: 'var(--accent-contrast)',
                    fontSize: 10,
                    fontWeight: 700,
                    padding: '1px 6px',
                    borderRadius: 999,
                    whiteSpace: 'nowrap',
                    boxShadow: '0 2px 8px rgba(0,0,0,0.35)'
                  }}
                >
                  松手落在 {clock(timelineDropTime)} · {draggingEffect?.label ?? '特效'}
                </div>
              </div>
            )}

            {/* Full-Height Draggable Playhead Needle */}
            <div
              onMouseDown={(e) => {
                e.stopPropagation();
                startPlayheadScrub(e, { preserveGrabOffset: true });
              }}
              onMouseEnter={() => setPlayheadHover(true)}
              onMouseLeave={() => setPlayheadHover(false)}
              title="按住红线左右拖动调节画面进度（按住 Alt 临时关闭磁吸）"
              style={{
                position: 'absolute',
                left: `${playheadPct}%`,
                top: 0,
                bottom: 0,
                width: 11,
                transform: 'translateX(-50%)',
                cursor: isScrubbing ? 'grabbing' : 'ew-resize',
                zIndex: 12,
                display: 'flex',
                justifyContent: 'center'
              }}
            >
              <div
                style={{
                  width: isScrubbing || playheadHover ? 2 : 1.5,
                  height: '100%',
                  background: 'var(--danger)',
                  boxShadow:
                    isScrubbing || playheadHover
                      ? '0 0 8px color-mix(in srgb, var(--danger) 75%, transparent)'
                      : 'none',
                  pointerEvents: 'none',
                  transition: 'width 80ms ease'
                }}
              />
            </div>
            </div>
          </div>
        </div>
      </div>

      {/* Track / Clip Context Menu */}
      {layerContextMenu &&
        (() => {
          const ctxLayer = visibleOnThisVideo.find((l) => l.id === layerContextMenu.layerID);
          if (!ctxLayer) return null;
          const ctxTrack =
            ctxLayer.kind !== 'audio'
              ? visualTracksDesc.find((t) => t.trackID === getLayerTrackID(ctxLayer)) ?? null
              : null;
          const ctxIsMultiTrack = Boolean(ctxTrack && ctxTrack.clips.length > 1);
          const menuBtnStyle: React.CSSProperties = {
            width: '100%',
            padding: '5px 10px',
            borderRadius: 5,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            fontSize: 11.5,
            color: 'var(--text-primary)',
            textAlign: 'left'
          };
          return (
            <div
              ref={clampedLayerMenu.ref}
              onMouseDown={(e) => e.stopPropagation()}
              style={{
                position: 'fixed',
                left: clampedLayerMenu.left,
                top: clampedLayerMenu.top,
                maxHeight: clampedLayerMenu.maxHeight,
                overflowY: 'auto',
                zIndex: 1800,
                width: 200,
                padding: 5,
                borderRadius: 8,
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                boxShadow: '0 10px 28px rgba(0,0,0,0.45)',
                display: 'flex',
                flexDirection: 'column',
                gap: 2
              }}
            >
              <div
                className="truncate"
                style={{
                  padding: '3px 8px 5px',
                  fontSize: 10.5,
                  color: 'var(--text-tertiary)',
                  borderBottom: '1px solid var(--border)',
                  marginBottom: 2
                }}
              >
                {ctxLayer.name}
              </div>
              <button
                className="dc-btn dc-btn-xs"
                style={menuBtnStyle}
                onClick={() => {
                  onCopyLayer(ctxLayer.id);
                  setLayerContextMenu(null);
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Copy size={11} />
                  复制此特效
                </span>
                <span style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>{shortcutPrefix}C</span>
              </button>
              <button
                className="dc-btn dc-btn-xs"
                disabled={!copiedLayerName}
                style={{
                  ...menuBtnStyle,
                  opacity: copiedLayerName ? 1 : 0.45
                }}
                onClick={() => {
                  onPasteLayer();
                  setLayerContextMenu(null);
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <ClipboardPaste size={11} />
                  同轨粘贴到播放头
                </span>
                <span style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>{shortcutPrefix}V</span>
              </button>
              <button
                className="dc-btn dc-btn-xs"
                style={menuBtnStyle}
                onClick={() => {
                  onDuplicateLayer(ctxLayer.id);
                  setLayerContextMenu(null);
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <CopyPlus size={11} />
                  同轨创建副本
                </span>
                <span style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>{shortcutPrefix}D</span>
              </button>
              {ctxLayer.kind !== 'audio' && onDuplicateLayerNewTrack && (
                <button
                  className="dc-btn dc-btn-xs"
                  style={menuBtnStyle}
                  onClick={() => {
                    onDuplicateLayerNewTrack(ctxLayer.id);
                    setLayerContextMenu(null);
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <Layers size={11} />
                    新轨原位叠加副本
                  </span>
                </button>
              )}
              <button
                className="dc-btn dc-btn-xs"
                disabled={!baseItem || ctxLayer.locked}
                style={{
                  ...menuBtnStyle,
                  opacity: baseItem && !ctxLayer.locked ? 1 : 0.45
                }}
                onClick={() => {
                  onSplitLayer(ctxLayer.id);
                  setLayerContextMenu(null);
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Scissors size={11} />
                  在播放头处分割
                </span>
                <span style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>S</span>
              </button>
              {ctxIsMultiTrack && onDetachLayerToNewTrack && (
                <button
                  className="dc-btn dc-btn-xs"
                  style={menuBtnStyle}
                  onClick={() => {
                    onDetachLayerToNewTrack(ctxLayer.id);
                    setLayerContextMenu(null);
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <Layers size={11} />
                    独立为新轨道
                  </span>
                </button>
              )}
              <button
                className="dc-btn dc-btn-xs"
                style={menuBtnStyle}
                onClick={() => {
                  onToggleLayerLocked(ctxLayer.id, !ctxLayer.locked);
                  setLayerContextMenu(null);
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  {ctxLayer.locked ? <Unlock size={11} /> : <Lock size={11} />}
                  {ctxLayer.locked ? '解锁此片段' : '锁定此片段'}
                </span>
              </button>
              <button
                className="dc-btn dc-btn-xs dc-btn-danger"
                style={{ ...menuBtnStyle, color: 'var(--danger)' }}
                onClick={() => {
                  onDeleteLayer(ctxLayer.id);
                  setLayerContextMenu(null);
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Trash2 size={11} />
                  {ctxIsMultiTrack ? '删除此片段' : '删除轨道'}
                </span>
              </button>
            </div>
          );
        })()}

      {/* Timeline Marker Inline Editor Popover */}
      {editingMarker &&
        baseItem?.markers &&
        (() => {
          const mk = baseItem.markers.find((m) => m.id === editingMarker.markerID);
          if (!mk) return null;
          return (
            <MarkerEditorPopover
              key={mk.id}
              marker={mk}
              x={editingMarker.x}
              y={editingMarker.y}
              onSave={(patch) => onUpdateMarker?.(mk.id, patch)}
              onDelete={() => onDeleteMarker?.(mk.id)}
              onClose={() => setEditingMarker(null)}
            />
          );
        })()}
    </div>
  );
};
