import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Copy,
  CopyPlus,
  Diamond,
  Download,
  Film,
  FolderOpen,
  FolderPlus,
  Gauge,
  Grid2x2,
  GripVertical,
  Layers,
  Music,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Save,
  Search,
  Send,
  ShieldAlert,
  Sliders,
  Sparkles,
  Square,
  Subtitles,
  Tag,
  Trash2,
  Type,
  Volume2,
  X
} from 'lucide-react';
import {
  EFFECTS_MASK_STYLES,
  EFFECTS_MOTION_PRESETS,
  EFFECTS_OVERLAY_BLEND_MODES,
  EFFECTS_OVERLAY_PLAYBACK_MODES,
  EFFECTS_SFX_SLOTS,
  EFFECTS_SOUND_PACKS,
  EFFECTS_TIMING_MODES,
  EFFECTS_WALLET_STYLES,
  EXPORT_RESOLUTIONS,
  STITCH_ASPECT_FIT_MODES,
  type EffectsAnchorPreset,
  type EffectsFontItem,
  type EffectsLayer,
  type EffectsLayerOverride,
  type EffectsMaskStyle,
  type EffectsMotionPreset,
  type EffectsOverlayBlendMode,
  type EffectsOverlayPlaybackMode,
  type EffectsSFXSlot,
  type EffectsSoundPack,
  type EffectsSubtitleConfig,
  type EffectsTagDef,
  type EffectsTagDefaultPreset,
  type EffectsTimingMode,
  type EffectsVideoItem,
  type EffectsWalletBadgeStyle,
  type ExportRecord,
  type ExportResolution,
  type LocalMediaFile,
  type StitchAspectFitMode,
  type SubtitleCue,
  type SubtitleWorkMode
} from '@shared/types';
import { clock, modShortcutLabel, resolveIsDark, toMediaURL } from '@shared/theme';
import {
  buildEffectsBatchFolderName,
  buildEffectsExportStem,
  getModuleExportDirPreview,
  joinDisplayPath,
  sanitizeNameSegment
} from '@shared/export-naming';
import { LayoutMetrics } from '@shared/episode-parser';
import {
  ANCHOR_PRESET_SPECS,
  EFFECTS_DRAG_MIME,
  EFFECTS_SPEED_PRESETS,
  MAX_EFFECT_PLAYBACK_RATE,
  MIN_EFFECT_PLAYBACK_RATE,
  type EffectsDragPayload,
  type MissingFontReference,
  anchorDisplayLabel,
  computeLayerDurationForSpeedChange,
  defaultEffectsPoolMeta,
  effectsPoolAssetKey,
  evaluateLayerTransformAtTime,
  findLayerKeyframeNear,
  findMissingFontsInLayers,
  formatPlaybackRate,
  getAnchorPositionPatch,
  getEffectiveLayerForVideo,
  getEffectiveVideoDuration,
  getEffectiveVideoSegments,
  hasCustomVideoCuts,
  isLayerVisibleOnVideo,
  normalizeEffectsPoolMeta,
  normalizeEffectsSubtitleConfig,
  normalizePlaybackRate,
  removeLayerKeyframeNear,
  resolveAssetTags,
  resolveLayerTimeRange,
  resolvePresetForTags,
  sortLayerKeyframes,
  timelineToSourceTime,
  upsertLayerKeyframe
} from '@shared/effects-v2';
import { matchesMediaSearch } from '@shared/media-search';
import { formatIPCError, getCurrentProject, runStudioAction, useStudioStore } from '../store/useStudioStore';
import {
  HorizontalSplitHandle,
  VerticalSplitHandle,
  clearSplitNum,
  hasSavedSplitNum,
  loadSplitNum,
  saveSplitNum,
  useElementSize
} from './SplitHandles';
import { EffectsStage } from './EffectsStage';
import { EffectsTimeline } from './EffectsTimeline';
import {
  HighlightedText,
  MediaCover,
  getCachedMediaThumbMeta,
  subscribeMediaThumbCache
} from './MediaCover';
import { SingleAssetTagModal, TagCatalogManagerModal } from './TagManagerModal';
import {
  EffectsFontManagerModal,
  EffectsTextInspectorPanel,
  MissingFontExportConfirmModal
} from './EffectsFontComponents';
import {
  EffectsSubtitleInspectorPanel,
  EffectsSubtitleLeftPanel
} from './EffectsSubtitlePanel';
import { ImeInput } from './ImeFields';

type LeftTab = 'pool' | 'videos' | 'subtitles' | 'templates';

const NINE_GRID_ANCHORS: Array<{ id: Exclude<EffectsAnchorPreset, 'custom'>; label: string }> = [
  { id: 'tl', label: '左上' },
  { id: 'tc', label: '顶中' },
  { id: 'tr', label: '右上' },
  { id: 'ml', label: '左中' },
  { id: 'mc', label: '正中' },
  { id: 'mr', label: '右中' },
  { id: 'bl', label: '左下' },
  { id: 'bc', label: '底中' },
  { id: 'br', label: '右下' }
];

const EFFECTS_LEFT_SPLIT_KEY = 'effectsV2LeftWidthV2';
const EFFECTS_RIGHT_SPLIT_KEY = 'effectsV2RightWidthV2';
const EFFECTS_MIN_LEFT_W = 300;
const EFFECTS_MIN_RIGHT_W = 320;
const EFFECTS_MIN_CENTER_W = 296;

export const EffectsWorkbench: React.FC = () => {
  const snapshot = useStudioStore((s) => s.snapshot);
  const systemPrefersDark = useStudioStore((s) => s.systemPrefersDark);
  const effectsRuntime = useStudioStore((s) => s.effectsRuntime);
  const setEffectsRuntime = useStudioStore((s) => s.setEffectsRuntime);
  const effectsLayerClipboard = useStudioStore((s) => s.effectsLayerClipboard);
  const setEffectsLayerClipboard = useStudioStore((s) => s.setEffectsLayerClipboard);
  const effectsModal = useStudioStore((s) => s.effectsModal);
  const setEffectsModal = useStudioStore((s) => s.setEffectsModal);
  const setActiveModule = useStudioStore((s) => s.setActiveModule);

  const project = getCurrentProject(snapshot);
  const isDark = resolveIsDark(snapshot?.displaySettings.appearance ?? '黑夜模式', systemPrefersDark);
  const shortcutPrefix = modShortcutLabel(snapshot?.platform ?? 'darwin');
  const lastPasteAtRef = useRef(0);
  const auditionAudioRef = useRef<HTMLAudioElement | null>(null);
  const mountedRef = useRef(true);

  const [bodyRef, bodySize] = useElementSize<HTMLDivElement>();
  const [upperRef, upperSize] = useElementSize<HTMLDivElement>();
  const [stageRef, stageSize] = useElementSize<HTMLDivElement>();

  const [winSize, setWinSize] = useState({
    w: typeof window !== 'undefined' ? window.innerWidth : 1360,
    h: typeof window !== 'undefined' ? window.innerHeight : 840
  });
  const [leftW, setLeftW] = useState<number | null>(() =>
    hasSavedSplitNum(EFFECTS_LEFT_SPLIT_KEY) ? loadSplitNum(EFFECTS_LEFT_SPLIT_KEY, 480) : null
  );
  const [rightW, setRightW] = useState<number | null>(() =>
    hasSavedSplitNum(EFFECTS_RIGHT_SPLIT_KEY) ? loadSplitNum(EFFECTS_RIGHT_SPLIT_KEY, 440) : null
  );
  const [timelineH, setTimelineH] = useState(() => loadSplitNum('effectsV2TimelineHeight', 216));

  const [leftTab, setLeftTab] = useState<LeftTab>('videos');
  const [selectedSubtitleCueID, setSelectedSubtitleCueID] = useState<string | null>(null);
  const [inspectSubtitleMode, setInspectSubtitleMode] = useState(false);
  const [selectedTag, setSelectedTag] = useState<string>('全部');
  const [poolSearch, setPoolSearch] = useState('');
  const [editScopeMode, setEditScopeMode] = useState<'template' | 'videoOnly'>('template');
  const [showSafeZone, setShowSafeZone] = useState(true);
  const [drawMaskMode, setDrawMaskMode] = useState(false);
  const [selectedSegmentIdx, setSelectedSegmentIdx] = useState(0);
  const [seekSignal, setSeekSignal] = useState(0);
  const [showNineGrid, setShowNineGrid] = useState(false);
  const [draggingEffect, setDraggingEffect] = useState<EffectsDragPayload | null>(null);
  const [poolExternalHover, setPoolExternalHover] = useState(false);
  const [tagEditorTarget, setTagEditorTarget] = useState<{
    assetKey: string;
    fileName: string;
    currentTags: string[];
  } | null>(null);
  const [showPoolTagManager, setShowPoolTagManager] = useState(false);
  const [poolThumbRevision, setPoolThumbRevision] = useState(0);
  const [missingFontConfirm, setMissingFontConfirm] = useState<{
    missingFonts: MissingFontReference[];
    actionLabel: string;
    onProceed: () => void;
  } | null>(null);

  useEffect(() => {
    return subscribeMediaThumbCache(() => setPoolThumbRevision((n) => n + 1));
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (auditionAudioRef.current) {
        try {
          auditionAudioRef.current.pause();
        } catch {
          // ignore
        }
        auditionAudioRef.current = null;
      }
      useStudioStore.getState().setEffectsRuntime({ isPlaying: false });
    };
  }, []);

  useEffect(() => {
    setSelectedSubtitleCueID(null);
    setInspectSubtitleMode(false);
    setDrawMaskMode(false);
    setSelectedSegmentIdx(0);
    setTagEditorTarget(null);
    setShowPoolTagManager(false);
    setMissingFontConfirm(null);
    setDraggingEffect(null);
  }, [project?.id]);

  const dragAnchorRef = useRef({ left: 480, right: 440, upperH: 480 });
  const latestSplitRef = useRef({ left: leftW ?? 480, right: rightW ?? 440, timelineH });

  useEffect(() => {
    const onResize = () => setWinSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const totalBodyW = Math.max(840, bodySize.width > 0 ? bodySize.width : winSize.w - 68);
  const totalBodyH = Math.max(460, bodySize.height > 0 ? bodySize.height : winSize.h - 84);
  const clampedTimelineH = Math.max(150, Math.min(Math.round(totalBodyH * 0.48), timelineH));
  const upperAvailH = Math.max(240, totalBodyH - clampedTimelineH - 8);

  const minCenterW = LayoutMetrics.effectsMinimumCenterWidth({
    totalWidth: totalBodyW,
    minLeft: EFFECTS_MIN_LEFT_W,
    minRight: EFFECTS_MIN_RIGHT_W,
    minCenter: EFFECTS_MIN_CENTER_W
  });
  const defaultSides = LayoutMetrics.effectsDefaultSideWidths({
    totalWidth: totalBodyW,
    minLeft: EFFECTS_MIN_LEFT_W,
    minRight: EFFECTS_MIN_RIGHT_W,
    minCenterWidth: minCenterW
  });
  const sideWidths = LayoutMetrics.resolveSideWidths({
    storedLeft: leftW ?? defaultSides.left,
    storedRight: rightW ?? defaultSides.right,
    minLeft: EFFECTS_MIN_LEFT_W,
    minRight: EFFECTS_MIN_RIGHT_W,
    maxBudget: Math.max(EFFECTS_MIN_LEFT_W + EFFECTS_MIN_RIGHT_W, totalBodyW - minCenterW - 16)
  });
  const currentCenterW = Math.max(minCenterW, totalBodyW - sideWidths.left - sideWidths.right - 16);
  const fittedStageBox = useMemo(() => {
    if (stageSize.width <= 0 || stageSize.height <= 0) return null;
    return LayoutMetrics.fittedVideoBox(stageSize.width, stageSize.height, 9 / 16);
  }, [stageSize.width, stageSize.height]);

  const fx = project?.effects;
  const poolMeta = useMemo(
    () => normalizeEffectsPoolMeta(snapshot?.library.effectsPoolMeta ?? defaultEffectsPoolMeta()),
    [snapshot?.library.effectsPoolMeta]
  );
  const poolTagCatalog = poolMeta.tagCatalog ?? [];
  const poolTagColorByName = useMemo(
    () => new Map(poolTagCatalog.map((t) => [t.name, t.color])),
    [poolTagCatalog]
  );
  const libraryEffectFiles = snapshot?.mediaLibrarySnapshot.effects.files ?? [];
  const sharedTemplates = snapshot?.library.sharedEffectsTemplates ?? [];
  const sharedTextStylePresets = snapshot?.library.sharedTextStylePresets ?? [];
  const effectsFonts = snapshot?.effectsFontsSnapshot?.fonts ?? [];
  const effectsFontsRootPath = snapshot?.effectsFontsSnapshot?.rootPath ?? '';

  const usedFontMap = useMemo(() => {
    const map = new Map<string, Set<string>>();
    if (!fx) return new Map<string, string[]>();
    const add = (fontId: string | null | undefined, layerName: string) => {
      const clean = (fontId ?? '').trim();
      if (!clean) return;
      let set = map.get(clean);
      if (!set) {
        set = new Set<string>();
        map.set(clean, set);
      }
      set.add(layerName || '文字图层');
    };
    for (const l of fx.layers) {
      if (l.kind === 'text') add(l.fontId, l.name);
    }
    for (const it of fx.items) {
      if (!it.layerOverrides) continue;
      for (const [lid, ov] of Object.entries(it.layerOverrides)) {
        if (ov.fontId) {
          const lName = fx.layers.find((x) => x.id === lid)?.name ?? '文字图层';
          add(ov.fontId, lName);
        }
      }
    }
    if (fx.subtitleConfig?.fontId) {
      add(fx.subtitleConfig.fontId, '字幕轨');
    }
    return new Map(Array.from(map.entries()).map(([k, s]) => [k, Array.from(s)]));
  }, [fx]);

  const subtitleConfig = useMemo(
    () => normalizeEffectsSubtitleConfig(fx?.subtitleConfig),
    [fx?.subtitleConfig]
  );

  const isTranscribingBaseItem = useMemo(() => {
    const targetID = fx?.selectedItemID ?? fx?.items[0]?.id ?? null;
    if (!targetID || !snapshot?.taskQueue) return false;
    return snapshot.taskQueue.some(
      (j) =>
        j.payload.kind === 'transcribeEffectsSubtitles' && j.payload.itemID === targetID
    );
  }, [fx?.selectedItemID, fx?.items, snapshot?.taskQueue]);

  const baseItem = useMemo(() => {
    if (!fx) return null;
    return fx.items.find((i) => i.id === fx.selectedItemID) ?? fx.items[0] ?? null;
  }, [fx]);

  const layers = fx?.layers ?? [];

  const selectedLayerRaw = useMemo(() => {
    if (!fx || !fx.selectedLayerID) return null;
    const found = layers.find((l) => l.id === fx.selectedLayerID) ?? null;
    if (!found || !isLayerVisibleOnVideo(found, baseItem)) return null;
    return found;
  }, [fx, layers, baseItem]);

  const selectedLayer = useMemo(() => {
    if (!selectedLayerRaw) return null;
    return getEffectiveLayerForVideo(selectedLayerRaw, baseItem);
  }, [selectedLayerRaw, baseItem]);

  const baseDuration = useMemo(
    () => (baseItem ? getEffectiveVideoDuration(baseItem) : 1),
    [baseItem]
  );

  // Clamp selected segment index, playhead & subtitle cue selection when switching videos or editing cuts/cues
  useEffect(() => {
    if (!baseItem) {
      setSelectedSubtitleCueID(null);
      return;
    }
    if (
      selectedSubtitleCueID &&
      !(baseItem.subtitleCues ?? []).some((c) => c.id === selectedSubtitleCueID)
    ) {
      setSelectedSubtitleCueID(null);
    }
    const segs = getEffectiveVideoSegments(baseItem);
    if (selectedSegmentIdx >= segs.length) {
      setSelectedSegmentIdx(Math.max(0, segs.length - 1));
    }
    const curPlayhead = useStudioStore.getState().effectsRuntime.playhead;
    if (curPlayhead > baseDuration) {
      setEffectsRuntime({ playhead: Math.max(0, Number((baseDuration - 0.05).toFixed(2))), isPlaying: false });
      setSeekSignal((n) => n + 1);
    }
  }, [baseItem?.id, baseItem?.segments?.length, baseItem?.subtitleCues, baseDuration, selectedSubtitleCueID, selectedSegmentIdx, setEffectsRuntime]);

  const togglePlayback = useCallback(() => {
    if (!baseItem) return;
    const rt = useStudioStore.getState().effectsRuntime;
    if (rt.isPlaying) {
      setEffectsRuntime({ isPlaying: false });
      return;
    }
    if (rt.playhead >= baseDuration - 0.08) {
      setEffectsRuntime({ playhead: 0, isPlaying: true });
      setSeekSignal((n) => n + 1);
    } else {
      setEffectsRuntime({ isPlaying: true });
    }
  }, [baseItem, baseDuration, setEffectsRuntime]);

  const pauseIfPlaying = useCallback(() => {
    if (useStudioStore.getState().effectsRuntime.isPlaying) {
      setEffectsRuntime({ isPlaying: false });
    }
  }, [setEffectsRuntime]);

  const seekTo = useCallback(
    (t: number) => {
      const clamped = Math.max(0, Math.min(baseDuration, Number(t.toFixed(2))));
      setEffectsRuntime({ playhead: clamped });
      setSeekSignal((n) => n + 1);
    },
    [baseDuration, setEffectsRuntime]
  );

  const handleCopyLayer = useCallback(
    (layerID: string) => {
      const raw = layers.find((l) => l.id === layerID);
      if (!raw) return;
      const eff = getEffectiveLayerForVideo(raw, baseItem);
      const snapshotLayer: EffectsLayer = structuredClone(eff);
      delete (snapshotLayer as unknown as Record<string, unknown>).hasOverride;
      setEffectsLayerClipboard(snapshotLayer);
      void runStudioAction(() =>
        window.dramacut.setStatusMessage(
          `已复制特效「${snapshotLayer.name}」，移动播放头按 ${shortcutPrefix}V 或点击「粘贴」将在同一轨道粘贴。`
        )
      );
    },
    [layers, baseItem, setEffectsLayerClipboard, shortcutPrefix]
  );

  const handlePasteLayer = useCallback(() => {
    if (!effectsLayerClipboard) return;
    const now = Date.now();
    if (now - lastPasteAtRef.current < 80) return;
    lastPasteAtRef.current = now;
    const curPlayhead = useStudioStore.getState().effectsRuntime.playhead;
    void runStudioAction(() =>
      window.dramacut.pasteEffectsLayer(effectsLayerClipboard, {
        pasteAtTime: Number(curPlayhead.toFixed(2)),
        placement: 'sameTrack'
      })
    );
  }, [effectsLayerClipboard]);

  const handleDuplicateLayer = useCallback((layerID: string) => {
    void runStudioAction(() => window.dramacut.duplicateEffectsLayer(layerID));
  }, []);

  const handleDuplicateLayerNewTrack = useCallback((layerID: string) => {
    void runStudioAction(() =>
      window.dramacut.duplicateEffectsLayer(layerID, { newTrack: true })
    );
  }, []);

  const handleDetachLayerToNewTrack = useCallback((layerID: string) => {
    void runStudioAction(() => window.dramacut.detachEffectsLayerToNewTrack(layerID));
  }, []);

  const handleSplitLayer = useCallback((layerID: string) => {
    const curPlayhead = useStudioStore.getState().effectsRuntime.playhead;
    void runStudioAction(() =>
      window.dramacut.splitEffectsLayerAt(layerID, Number(curPlayhead.toFixed(2)))
    );
  }, []);

  const hasAnyLocalModal = Boolean(
    effectsModal || showPoolTagManager || tagEditorTarget || missingFontConfirm
  );

  // Keyboard & clipboard shortcuts: Escape, Space, B (split main), S (split layer), Cmd/Ctrl+C/V/D
  useEffect(() => {
    const nonTextInputTypes = new Set([
      'range',
      'checkbox',
      'radio',
      'color',
      'button',
      'submit',
      'reset'
    ]);
    const isEditableTarget = (target: EventTarget | null): boolean => {
      const el = target as HTMLElement | null;
      if (!el) return false;
      if (el.isContentEditable || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') {
        return true;
      }
      if (el.tagName === 'INPUT') {
        const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
        return !nonTextInputTypes.has(type);
      }
      return false;
    };

    const isAnyModalOpen = (): boolean => {
      if (hasAnyLocalModal) return true;
      const s = useStudioStore.getState();
      return Boolean(
        s.showSettingsModal ||
          s.showNewProjectModal ||
          s.renameProjectTarget ||
          s.showAnalysisModal ||
          s.showBatchExportModal ||
          s.trimTarget ||
          s.exportPlayerRecord ||
          s.snapshot?.pendingImportConflict ||
          s.snapshot?.issue
      );
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (isAnyModalOpen()) return;
      if (e.key === 'Escape' && drawMaskMode) {
        setDrawMaskMode(false);
        return;
      }
      if (isEditableTarget(e.target)) return;

      const mod = e.metaKey || e.ctrlKey;
      const lower = e.key.toLowerCase();
      if (mod && !e.altKey && !e.shiftKey && lower === 'c' && selectedLayerRaw) {
        if (window.getSelection()?.toString()) return;
        e.preventDefault();
        handleCopyLayer(selectedLayerRaw.id);
        return;
      }
      if (mod && !e.altKey && !e.shiftKey && lower === 'v' && effectsLayerClipboard) {
        e.preventDefault();
        handlePasteLayer();
        return;
      }
      if (mod && !e.altKey && !e.shiftKey && lower === 'd' && selectedLayerRaw) {
        e.preventDefault();
        handleDuplicateLayer(selectedLayerRaw.id);
        return;
      }
      if (e.code === 'Space' && !mod && !e.altKey && baseItem) {
        e.preventDefault();
        togglePlayback();
      } else if (
        (e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
        !mod &&
        !e.altKey &&
        baseItem &&
        (e.target as HTMLElement | null)?.tagName !== 'INPUT'
      ) {
        e.preventDefault();
        pauseIfPlaying();
        const curPlayhead = useStudioStore.getState().effectsRuntime.playhead;
        const step = e.shiftKey ? 1.0 : 0.04;
        const delta = e.key === 'ArrowRight' ? step : -step;
        seekTo(curPlayhead + delta);
      } else if (
        (e.key === 'Home' || e.key === 'End') &&
        !mod &&
        !e.altKey &&
        !e.shiftKey &&
        baseItem &&
        (e.target as HTMLElement | null)?.tagName !== 'INPUT'
      ) {
        e.preventDefault();
        pauseIfPlaying();
        seekTo(e.key === 'Home' ? 0 : baseDuration);
      } else if ((e.key === 'b' || e.key === 'B') && !mod && !e.altKey && baseItem) {
        e.preventDefault();
        const curPlayhead = useStudioStore.getState().effectsRuntime.playhead;
        void runStudioAction(() =>
          window.dramacut.splitEffectsVideoAt(baseItem.id, curPlayhead)
        );
      } else if (
        (e.key === 's' || e.key === 'S') &&
        !mod &&
        !e.altKey &&
        baseItem &&
        selectedLayerRaw &&
        !selectedLayerRaw.locked
      ) {
        e.preventDefault();
        handleSplitLayer(selectedLayerRaw.id);
      }
    };

    const onCopy = (e: ClipboardEvent) => {
      if (isAnyModalOpen()) return;
      if (isEditableTarget(e.target) || isEditableTarget(document.activeElement)) return;
      if (window.getSelection()?.toString()) return;
      if (!selectedLayerRaw) return;
      e.preventDefault();
      handleCopyLayer(selectedLayerRaw.id);
    };

    const onPaste = (e: ClipboardEvent) => {
      if (isAnyModalOpen()) return;
      if (isEditableTarget(e.target) || isEditableTarget(document.activeElement)) return;
      if (!effectsLayerClipboard) return;
      e.preventDefault();
      handlePasteLayer();
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('copy', onCopy);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('copy', onCopy);
      window.removeEventListener('paste', onPaste);
    };
  }, [
    baseItem,
    baseDuration,
    drawMaskMode,
    hasAnyLocalModal,
    togglePlayback,
    pauseIfPlaying,
    seekTo,
    selectedLayerRaw,
    effectsLayerClipboard,
    handleCopyLayer,
    handlePasteLayer,
    handleDuplicateLayer,
    handleSplitLayer
  ]);

  // Compute unified tag catalog synced with Media Library (.dramacut-tags.json)
  const enrichedLibraryAssets = useMemo(() => {
    return libraryEffectFiles.map((file) => {
      const key = effectsPoolAssetKey(file);
      const cachedThumb = getCachedMediaThumbMeta(file);
      const allTags = resolveAssetTags(file, poolMeta, { hasAlpha: cachedThumb?.hasAlpha });
      const verified = Boolean(poolMeta.verifiedAssets[key]);
      const preset = resolvePresetForTags(allTags, poolMeta.tagPresets, poolMeta.tagCatalog);
      return { file, key, allTags, verified, preset };
    });
  }, [libraryEffectFiles, poolMeta, poolThumbRevision]);

  const poolTagUsageCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const item of enrichedLibraryAssets) {
      for (const t of item.allTags) counts[t] = (counts[t] ?? 0) + 1;
    }
    return counts;
  }, [enrichedLibraryAssets]);

  const allTags = useMemo(() => {
    const set = new Set<string>(['全部']);
    for (const def of poolTagCatalog) {
      set.add(def.name);
    }
    for (const item of enrichedLibraryAssets) {
      for (const t of item.allTags) set.add(t);
    }
    set.add('已核验');
    return Array.from(set);
  }, [poolTagCatalog, enrichedLibraryAssets]);

  useEffect(() => {
    if (selectedTag !== '全部' && !allTags.includes(selectedTag)) {
      setSelectedTag('全部');
    }
  }, [allTags, selectedTag]);

  const filteredPoolAssets = useMemo(() => {
    return enrichedLibraryAssets.filter((entry) => {
      const tagOk =
        selectedTag === '全部' ||
        (selectedTag === '已核验' ? entry.verified : entry.allTags.includes(selectedTag));
      if (!tagOk) return false;
      if (!poolSearch.trim()) return true;
      return matchesMediaSearch({ file: entry.file, tags: entry.allTags }, poolSearch);
    });
  }, [enrichedLibraryAssets, selectedTag, poolSearch]);

  // Slot choices combining Stitch Workbench slots + current video's slotSpans
  const availableSlotNames = useMemo(() => {
    const set = new Set<string>(['整条视频']);
    if (project?.stitch.slots) {
      for (const sl of project.stitch.slots) {
        if (sl.name.trim()) set.add(sl.name.trim());
      }
    }
    if (baseItem?.slotSpans) {
      for (const sp of baseItem.slotSpans) {
        if (sp.name.trim()) set.add(sp.name.trim());
      }
    }
    return Array.from(set);
  }, [project?.stitch.slots, baseItem]);

  if (!project || !snapshot || !fx) return null;

  const checkedItems = fx.items.filter((i) => i.selectedForBatch);
  const batchTargetCount = checkedItems.length > 0 ? checkedItems.length : fx.items.length;
  const baseHasOverride = Boolean(
    baseItem?.layerOverrides && Object.keys(baseItem.layerOverrides).length > 0
  );

  const commitLayerPatch = (layerID: string, patch: EffectsLayerOverride) => {
    const raw = layers.find((l) => l.id === layerID);
    if (editScopeMode === 'videoOnly' && baseItem && raw?.scope !== 'videoOnly') {
      void runStudioAction(() =>
        window.dramacut.updateEffectsLayerForVideo(baseItem.id, layerID, patch)
      );
    } else {
      void runStudioAction(() => window.dramacut.updateEffectsLayer(layerID, patch));
    }
  };

  const handleChangeLayerSpeed = (layer: EffectsLayer, nextRateRaw: number) => {
    const rate = normalizePlaybackRate(nextRateRaw);
    const nextDuration = computeLayerDurationForSpeedChange(layer, rate);
    const patch: EffectsLayerOverride = { playbackRate: rate };
    if (nextDuration !== undefined) {
      patch.duration = nextDuration;
    }
    commitLayerPatch(layer.id, patch);
  };

  const selectedSubtitleCue =
    baseItem?.subtitleCues?.find((c) => c.id === selectedSubtitleCueID) ?? null;

  const handleSelectSubtitleCue = (cueID: string | null, seekToCue = false) => {
    setSelectedSubtitleCueID(cueID);
    setInspectSubtitleMode(true);
    if (fx.selectedLayerID) {
      void runStudioAction(() => window.dramacut.selectEffectsLayer(null));
    }
    if (seekToCue && cueID && baseItem?.subtitleCues) {
      const target = baseItem.subtitleCues.find((c) => c.id === cueID);
      if (target) {
        const jumpT = Math.min(target.end - 0.04, target.start + Math.min(0.15, (target.end - target.start) * 0.2));
        seekTo(Math.max(target.start, jumpT));
      }
    }
  };

  const handleAddSubtitleCue = async (options: { start: number; coverOriginal: boolean }) => {
    if (!baseItem) return;
    try {
      const res = await window.dramacut.addEffectsSubtitleCue(baseItem.id, {
        start: options.start,
        coverOriginal: options.coverOriginal
      });
      if (res?.snapshot) {
        useStudioStore.getState().setSnapshot(res.snapshot);
      }
      if (res?.createdCueID) {
        setSelectedSubtitleCueID(res.createdCueID);
        setInspectSubtitleMode(true);
        setLeftTab('subtitles');
        if (fx.selectedLayerID) {
          void runStudioAction(() => window.dramacut.selectEffectsLayer(null));
        }
      }
    } catch (err) {
      const errSnap = await window.dramacut.setStatusMessage(formatIPCError(err)).catch(() => null);
      if (errSnap) useStudioStore.getState().setSnapshot(errSnap);
    }
  };

  const handleImportSRT = async () => {
    if (!baseItem) return;
    try {
      const picked = await window.dramacut.pickFilesOrFolders({
        title: '选择 SRT 字幕文件',
        multiple: false,
        directories: false,
        filters: [{ name: 'SRT 字幕', extensions: ['srt'] }]
      });
      if (picked.length === 0) return;
      const snap = await runStudioAction(() =>
        window.dramacut.importSRTToEffectsVideo(baseItem.id, picked[0], subtitleConfig.workMode)
      );
      if (snap) {
        setSelectedSubtitleCueID(null);
        setLeftTab('subtitles');
        setInspectSubtitleMode(true);
      }
    } catch (err) {
      const errSnap = await window.dramacut.setStatusMessage(formatIPCError(err)).catch(() => null);
      if (errSnap) useStudioStore.getState().setSnapshot(errSnap);
    }
  };

  const handleExportSRT = async () => {
    if (!baseItem) return;
    try {
      const exportRoot =
        snapshot.displaySettings.exportFolderPath || snapshot.defaultExportFolderPath;
      const defaultDir = getModuleExportDirPreview(exportRoot, project.name, 'effects');
      const dest = await window.dramacut.pickSavePath(`${baseItem.name}.srt`, defaultDir);
      if (!dest) return;
      const onlyEnabled = subtitleConfig.workMode === 'patchSelected';
      await runStudioAction(() =>
        window.dramacut.exportEffectsVideoSRT(
          baseItem.id,
          dest,
          subtitleConfig.displayMode,
          onlyEnabled
        )
      );
    } catch (err) {
      const errSnap = await window.dramacut.setStatusMessage(formatIPCError(err)).catch(() => null);
      if (errSnap) useStudioStore.getState().setSnapshot(errSnap);
    }
  };

  const startEffectDrag = (e: React.DragEvent, payload: EffectsDragPayload) => {
    e.dataTransfer.effectAllowed = 'copy';
    try {
      e.dataTransfer.setData(EFFECTS_DRAG_MIME, JSON.stringify(payload));
      e.dataTransfer.setData('text/plain', payload.label);
    } catch {
      // ignore dataTransfer restriction
    }
    setDraggingEffect(payload);
  };

  const handleDropEffectOnStage = (
    payload: EffectsDragPayload,
    coords: { x: number; y: number }
  ) => {
    setDraggingEffect(null);
    const t = Number(effectsRuntime.playhead.toFixed(2));
    if (payload.kind === 'mediaFile') {
      void runStudioAction(() =>
        window.dramacut.addEffectsLayerFromMediaFile(payload.file, t, {
          x: coords.x,
          y: coords.y,
          anchor: 'custom'
        })
      );
      return;
    }
    if (payload.builtinKind === 'audio') {
      void runStudioAction(() =>
        window.dramacut.addEffectsBuiltinLayer('audio', {
          startTime: t,
          sfxSlot: '到账提示音'
        })
      );
      return;
    }
    void runStudioAction(() =>
      window.dramacut.addEffectsBuiltinLayer(payload.builtinKind, {
        startTime: t,
        x: coords.x,
        y: coords.y,
        anchor: 'custom',
        textVariant: payload.builtinKind === 'text' ? payload.textVariant : undefined,
        scope: payload.builtinKind === 'mosaicMask' ? editScopeMode : undefined
      })
    );
  };

  const handleDropEffectOnTimeline = (payload: EffectsDragPayload, dropTime: number) => {
    setDraggingEffect(null);
    const t = Math.max(0, Number(dropTime.toFixed(2)));
    if (payload.kind === 'mediaFile') {
      void runStudioAction(() =>
        window.dramacut.addEffectsLayerFromMediaFile(payload.file, t, {
          timingMode: t > 0.05 ? 'fromStart' : undefined
        })
      );
      return;
    }
    if (payload.builtinKind === 'audio') {
      void runStudioAction(() =>
        window.dramacut.addEffectsBuiltinLayer('audio', {
          startTime: t,
          sfxSlot: '到账提示音'
        })
      );
      return;
    }
    if (payload.builtinKind === 'text') {
      const isTitle = payload.textVariant === 'title';
      void runStudioAction(() =>
        window.dramacut.addEffectsBuiltinLayer('text', {
          textVariant: isTitle ? 'title' : 'disclaimer',
          startTime: t,
          timingMode: isTitle ? 'fromStart' : t > 0.1 ? 'fromStart' : 'fullDuration'
        })
      );
      return;
    }
    void runStudioAction(() =>
      window.dramacut.addEffectsBuiltinLayer(payload.builtinKind, {
        startTime: t,
        scope: payload.builtinKind === 'mosaicMask' ? editScopeMode : undefined
      })
    );
  };

  const auditionBuiltinSFX = async (
    pack: EffectsSoundPack,
    slot: EffectsSFXSlot,
    playbackRate?: number
  ) => {
    try {
      if (auditionAudioRef.current) {
        try {
          auditionAudioRef.current.pause();
        } catch {
          // ignore
        }
        auditionAudioRef.current = null;
      }
      const filePath = await window.dramacut.auditionEffectsSFX(slot, {
        ...fx.config,
        soundPack: pack
      });
      if (!mountedRef.current || !filePath) return;
      const audio = new Audio(toMediaURL(filePath));
      audio.volume = 0.85;
      try {
        audio.playbackRate = normalizePlaybackRate(playbackRate);
      } catch {
        // ignore
      }
      auditionAudioRef.current = audio;
      audio.onended = () => {
        if (auditionAudioRef.current === audio) auditionAudioRef.current = null;
      };
      await audio.play();
    } catch {
      // ignore
    }
  };

  return (
    <div
      ref={bodyRef}
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        background: 'var(--window-bg)'
      }}
    >
      {/* UPPER 3-COLUMN WORKSPACE (版式 A 主结构) */}
      <div
        ref={upperRef}
        style={{
          flex: 1,
          minHeight: 220,
          display: 'flex',
          overflow: 'hidden'
        }}
      >
        {/* LEFT PANE: Effects Pool / Videos Batch List / Templates */}
        <div
          style={{
            width: sideWidths.left,
            flexShrink: 0,
            display: 'flex',
            flexDirection: 'column',
            background: 'var(--panel)',
            overflow: 'hidden'
          }}
        >
          {/* Left Primary Tab Bar (视频首位，特效池次位，字幕第三位，模板末位) */}
          <div
            style={{
              padding: '7px 8px',
              borderBottom: '1px solid var(--border)',
              background: 'var(--surface)',
              display: 'grid',
              gridTemplateColumns: '1.15fr 0.92fr 0.95fr 0.92fr',
              gap: 4
            }}
          >
            <button
              className={`dc-btn dc-btn-xs ${leftTab === 'videos' ? 'dc-btn-primary' : ''}`}
              onClick={() => setLeftTab('videos')}
            >
              <Film size={11} />
              视频({checkedItems.length}/{fx.items.length})
            </button>
            <button
              className={`dc-btn dc-btn-xs ${leftTab === 'pool' ? 'dc-btn-primary' : ''}`}
              onClick={() => setLeftTab('pool')}
            >
              <Sparkles size={11} />
              特效池
            </button>
            <button
              className={`dc-btn dc-btn-xs ${leftTab === 'subtitles' ? 'dc-btn-primary' : ''}`}
              onClick={() => {
                setLeftTab('subtitles');
                setInspectSubtitleMode(true);
              }}
              title="无字幕加字幕 / 有字幕局部遮盖改字"
            >
              <Subtitles size={11} />
              字幕{(baseItem?.subtitleCues?.length ?? 0) > 0 ? `(${baseItem!.subtitleCues!.length})` : ''}
            </button>
            <button
              className={`dc-btn dc-btn-xs ${leftTab === 'templates' ? 'dc-btn-primary' : ''}`}
              onClick={() => setLeftTab('templates')}
            >
              <Layers size={11} />
              模板({sharedTemplates.length})
            </button>
          </div>

          {/* TAB 1: Smart Effects Pool (Direct Media Library Sync + Tags + Built-in Components) */}
          {leftTab === 'pool' && (
            <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
              {/* Search + Quick Actions */}
              <div style={{ padding: '7px 8px', borderBottom: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', gap: 4 }}>
                  <div style={{ position: 'relative', flex: 1, minWidth: 0 }}>
                    <Search
                      size={12}
                      style={{
                        position: 'absolute',
                        left: 7,
                        top: '50%',
                        transform: 'translateY(-50%)',
                        color: 'var(--text-tertiary)'
                      }}
                    />
                    <input
                      className="dc-input"
                      style={{ paddingLeft: 24, paddingRight: poolSearch ? 22 : 8, paddingTop: 4, paddingBottom: 4 }}
                      placeholder="搜文件名/标签/拼音(jby)…"
                      value={poolSearch}
                      onChange={(e) => setPoolSearch(e.target.value)}
                    />
                    {poolSearch && (
                      <button
                        type="button"
                        onClick={() => setPoolSearch('')}
                        style={{
                          position: 'absolute',
                          right: 6,
                          top: '50%',
                          transform: 'translateY(-50%)',
                          color: 'var(--text-tertiary)'
                        }}
                      >
                        <X size={11} />
                      </button>
                    )}
                  </div>
                  <button
                    className="dc-btn dc-btn-xs"
                    title="从本地导入特效视频/图片/音效直接加为图层"
                    onClick={async () => {
                      try {
                        const paths = await window.dramacut.pickFilesOrFolders({
                          title: '选择本地特效素材（视频/图片/音效）',
                          multiple: true,
                          directories: false
                        });
                        if (paths.length > 0) {
                          await runStudioAction(() =>
                            window.dramacut.addEffectsLayerFromLocalPaths(paths, effectsRuntime.playhead)
                          );
                        }
                      } catch (err) {
                        const errSnap = await window.dramacut
                          .setStatusMessage(formatIPCError(err))
                          .catch(() => null);
                        if (errSnap) useStudioStore.getState().setSnapshot(errSnap);
                      }
                    }}
                  >
                    <Plus size={11} />
                    本地
                  </button>
                  <button
                    className="dc-btn dc-btn-xs"
                    title="设置各分类/标签的默认落点位置（顶部/居中/底部）"
                    onClick={() => setEffectsModal('tagPresets')}
                  >
                    <Sliders size={11} />
                  </button>
                </div>

                {/* Built-in First-Class Components Strip (支持点击按预设添加，或拖拽到画布/时间轴) */}
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns:
                      sideWidths.left >= 780
                        ? 'repeat(6, minmax(0, 1fr))'
                        : sideWidths.left >= 420
                          ? 'repeat(3, minmax(0, 1fr))'
                          : 'repeat(2, minmax(0, 1fr))',
                    gap: 4
                  }}
                >
                  <button
                    draggable
                    onDragStart={(e) =>
                      startEffectDrag(e, {
                        kind: 'builtin',
                        builtinKind: 'text',
                        textVariant: 'title',
                        label: '添加标题文字',
                        defaultAnchor: 'center'
                      })
                    }
                    onDragEnd={() => setDraggingEffect(null)}
                    title="点击添加短剧花字/标题文字（支持自定义导入字体），或拖拽到画布自定义落点 / 底部时间轴"
                    className="dc-btn dc-btn-xs"
                    style={{
                      justifyContent: 'space-between',
                      minWidth: 0,
                      cursor: 'grab',
                      borderColor: 'color-mix(in srgb, var(--warning) 48%, transparent)',
                      color: 'var(--warning)'
                    }}
                    onClick={() =>
                      void runStudioAction(() =>
                        window.dramacut.addEffectsBuiltinLayer('text', {
                          textVariant: 'title',
                          startTime: effectsRuntime.playhead
                        })
                      )
                    }
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
                      <Type size={11} style={{ flexShrink: 0 }} />
                      <span className="truncate">添加标题文字</span>
                    </span>
                    <GripVertical size={10} style={{ opacity: 0.5, flexShrink: 0 }} />
                  </button>
                  <button
                    draggable
                    onDragStart={(e) =>
                      startEffectDrag(e, {
                        kind: 'builtin',
                        builtinKind: 'text',
                        textVariant: 'disclaimer',
                        label: '免责声明文字',
                        defaultAnchor: 'bottom'
                      })
                    }
                    onDragEnd={() => setDraggingEffect(null)}
                    title="点击按底部全片常驻添加，或拖拽到画布自定义落点 / 底部时间轴指定时刻"
                    className="dc-btn dc-btn-xs"
                    style={{
                      justifyContent: 'space-between',
                      minWidth: 0,
                      cursor: 'grab',
                      borderColor: 'color-mix(in srgb, var(--processing) 40%, transparent)'
                    }}
                    onClick={() =>
                      void runStudioAction(() =>
                        window.dramacut.addEffectsBuiltinLayer('text', {
                          textVariant: 'disclaimer'
                        })
                      )
                    }
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
                      <Type size={11} color="var(--processing)" style={{ flexShrink: 0 }} />
                      <span className="truncate">免责声明文字</span>
                    </span>
                    <GripVertical size={10} style={{ opacity: 0.45, flexShrink: 0 }} />
                  </button>
                  <button
                    draggable
                    onDragStart={(e) =>
                      startEffectDrag(e, {
                        kind: 'builtin',
                        builtinKind: 'dynamicBanner',
                        label: '银行到账通知',
                        defaultAnchor: 'top'
                      })
                    }
                    onDragEnd={() => setDraggingEffect(null)}
                    title="点击按顶部预设添加，或拖拽到画布自定义落点 / 底部时间轴指定时刻"
                    className="dc-btn dc-btn-xs"
                    style={{
                      justifyContent: 'space-between',
                      minWidth: 0,
                      cursor: 'grab',
                      borderColor: 'color-mix(in srgb, var(--accent) 40%, transparent)'
                    }}
                    onClick={() =>
                      void runStudioAction(() =>
                        window.dramacut.addEffectsBuiltinLayer('dynamicBanner', {
                          startTime: effectsRuntime.playhead
                        })
                      )
                    }
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
                      <Sparkles size={11} color="var(--accent)" style={{ flexShrink: 0 }} />
                      <span className="truncate">银行到账通知</span>
                    </span>
                    <GripVertical size={10} style={{ opacity: 0.45, flexShrink: 0 }} />
                  </button>
                  <button
                    draggable
                    onDragStart={(e) =>
                      startEffectDrag(e, {
                        kind: 'builtin',
                        builtinKind: 'mosaicMask',
                        label: '隐私打码遮罩',
                        defaultAnchor: 'center'
                      })
                    }
                    onDragEnd={() => setDraggingEffect(null)}
                    title="点击添加打码遮罩，或直接拖拽到画布需要遮盖的位置"
                    className="dc-btn dc-btn-xs"
                    style={{
                      justifyContent: 'space-between',
                      minWidth: 0,
                      cursor: 'grab',
                      borderColor: 'rgba(168, 85, 247, 0.45)',
                      color: isDark ? '#C084FC' : '#7E22CE'
                    }}
                    onClick={() =>
                      void runStudioAction(() =>
                        window.dramacut.addEffectsBuiltinLayer('mosaicMask', {
                          startTime: effectsRuntime.playhead,
                          scope: editScopeMode
                        })
                      )
                    }
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
                      <ShieldAlert size={11} style={{ flexShrink: 0 }} />
                      <span className="truncate">隐私打码遮罩</span>
                    </span>
                    <GripVertical size={10} style={{ opacity: 0.5, flexShrink: 0 }} />
                  </button>
                  <button
                    draggable
                    onDragStart={(e) =>
                      startEffectDrag(e, {
                        kind: 'builtin',
                        builtinKind: 'audio',
                        label: '到账叮咚音效',
                        defaultAnchor: 'center'
                      })
                    }
                    onDragEnd={() => setDraggingEffect(null)}
                    title="点击或拖拽到底部时间轴指定时刻添加音效"
                    className="dc-btn dc-btn-xs"
                    style={{
                      justifyContent: 'space-between',
                      minWidth: 0,
                      cursor: 'grab',
                      borderColor: 'rgba(236, 72, 153, 0.4)',
                      color: isDark ? '#F472B6' : '#BE185D'
                    }}
                    onClick={() =>
                      void runStudioAction(() =>
                        window.dramacut.addEffectsBuiltinLayer('audio', {
                          startTime: effectsRuntime.playhead,
                          sfxSlot: '到账提示音'
                        })
                      )
                    }
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
                      <Music size={11} style={{ flexShrink: 0 }} />
                      <span className="truncate">到账叮咚音效</span>
                    </span>
                    <GripVertical size={10} style={{ opacity: 0.5, flexShrink: 0 }} />
                  </button>
                  <button
                    title="导入/管理自定义商用字体（存放在 幕剪素材库/字体，随素材库共享）"
                    className="dc-btn dc-btn-xs"
                    style={{
                      justifyContent: 'space-between',
                      minWidth: 0,
                      borderColor: 'color-mix(in srgb, var(--accent) 35%, var(--border))'
                    }}
                    onClick={() => setEffectsModal('fontManager')}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
                      <Type size={11} color="var(--accent)" style={{ flexShrink: 0 }} />
                      <span className="truncate">字体库管理</span>
                    </span>
                    <span className="mono" style={{ fontSize: 10, color: 'var(--text-tertiary)', flexShrink: 0 }}>
                      {effectsFonts.length}
                    </span>
                  </button>
                </div>

                {/* Tag Filter Chips (Synced with Media Library Tag Catalog) */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
                  {allTags.map((tag) => {
                    const active = selectedTag === tag;
                    const dotColor = poolTagColorByName.get(tag);
                    return (
                      <button
                        key={tag}
                        className={`dc-btn dc-btn-xs ${active ? 'dc-btn-primary' : ''}`}
                        style={{ padding: '2px 7px', fontSize: 10.5, borderRadius: 999 }}
                        onClick={() => setSelectedTag(tag)}
                      >
                        {dotColor && (
                          <span
                            style={{
                              width: 5,
                              height: 5,
                              borderRadius: '50%',
                              background: active ? 'currentColor' : dotColor
                            }}
                          />
                        )}
                        {tag}
                      </button>
                    );
                  })}
                  <button
                    className="dc-btn dc-btn-xs"
                    style={{ padding: '2px 7px', fontSize: 10, borderRadius: 999, color: 'var(--accent)' }}
                    title="管理全局特效标签库（改名/改色/增删）"
                    onClick={() => setShowPoolTagManager(true)}
                  >
                    管理标签
                  </button>
                </div>
              </div>

              {/* Direct Media Library Effects Grid (支持拖拽卡片到画布/时间轴，也支持外部拖入本地特效文件) */}
              <div
                onDragOver={(e) => {
                  if (e.dataTransfer.types.includes('Files')) {
                    e.preventDefault();
                    e.stopPropagation();
                    setPoolExternalHover(true);
                  }
                }}
                onDragLeave={(e) => {
                  if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                  setPoolExternalHover(false);
                }}
                onDrop={async (e) => {
                  if (!e.dataTransfer.types.includes('Files')) return;
                  e.preventDefault();
                  e.stopPropagation();
                  setPoolExternalHover(false);
                  const files = Array.from(e.dataTransfer.files);
                  const paths = files
                    .map((f) => window.dramacut.getPathForDroppedFile(f))
                    .filter(Boolean);
                  if (paths.length > 0) {
                    await runStudioAction(() =>
                      window.dramacut.addEffectsLayerFromLocalPaths(paths, effectsRuntime.playhead)
                    );
                  }
                }}
                style={{
                  flex: 1,
                  minHeight: 0,
                  overflowY: 'auto',
                  padding: 7,
                  outline: poolExternalHover ? '2px dashed var(--accent)' : 'none',
                  outlineOffset: -3
                }}
              >
                {filteredPoolAssets.length === 0 ? (
                  <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-tertiary)', fontSize: 11.5, display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'center' }}>
                    <div>
                      {libraryEffectFiles.length === 0
                        ? '素材库「特效素材」暂无文件，可先去素材库导入，或使用上方内置组件'
                        : '当前标签/搜索下暂无匹配特效素材'}
                    </div>
                    <button
                      className="dc-btn dc-btn-xs"
                      onClick={() => setActiveModule('mediaLibrary')}
                    >
                      打开素材库管理特效
                    </button>
                  </div>
                ) : (
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fill, minmax(132px, 1fr))',
                      gap: 6
                    }}
                  >
                    {filteredPoolAssets.map((entry) => {
                      const anchorShort =
                        entry.file.kind === 'audio'
                          ? '音效轨'
                          : ANCHOR_PRESET_SPECS[
                              entry.preset.anchor === 'custom' ? 'center' : entry.preset.anchor
                            ]?.shortLabel ?? '居中';
                      const isBankAsset = entry.allTags.some((t) =>
                        t.includes('到账') || t.includes('银行')
                      );

                      const isBeingDragged =
                        draggingEffect?.kind === 'mediaFile' &&
                        draggingEffect.file.id === entry.file.id;

                      return (
                        <div
                          key={entry.file.id}
                          className="dc-media-card"
                          draggable
                          onDragStart={(e) =>
                            startEffectDrag(e, {
                              kind: 'mediaFile',
                              file: entry.file,
                              label: entry.file.fileName,
                              defaultAnchor: entry.preset.anchor
                            })
                          }
                          onDragEnd={() => setDraggingEffect(null)}
                          title="拖到中央 9:16 画布自定义落点，或拖到底部时间轴指定入画时刻；也可点击「+ 添加」按预设位置落位"
                          style={{
                            minWidth: 0,
                            borderRadius: 8,
                            background: 'var(--card)',
                            border: isBeingDragged
                              ? '1px solid var(--accent)'
                              : '1px solid var(--border)',
                            opacity: isBeingDragged ? 0.55 : 1,
                            overflow: 'hidden',
                            display: 'flex',
                            flexDirection: 'column',
                            cursor: 'grab'
                          }}
                        >
                          {/* Synced Cover Thumbnail (4:3 contain + alpha checkerboard + hover play) */}
                          <MediaCover
                            file={entry.file}
                            aspectRatio="4 / 3"
                            fit="contain"
                            compact
                            enableHoverPlay
                            statusBadge={
                              entry.verified
                                ? { label: '已核验', tone: 'success' }
                                : isBankAsset
                                  ? { label: '留意脱敏', tone: 'warning' }
                                  : null
                            }
                          />

                          <div style={{ padding: '6px 7px', display: 'flex', flexDirection: 'column', gap: 4, flex: 1 }}>
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, minWidth: 0 }}>
                                <GripVertical size={10} style={{ color: 'var(--text-tertiary)', flexShrink: 0 }} />
                                <span
                                  className="truncate"
                                  title={entry.file.fileName}
                                  style={{ fontSize: 11, fontWeight: 600 }}
                                >
                                  <HighlightedText text={entry.file.fileName} query={poolSearch} />
                                </span>
                              </span>
                            </div>

                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4, fontSize: 9.5, color: 'var(--text-tertiary)' }}>
                              <span className="truncate">{entry.file.folderLabel || '特效素材'}</span>
                              <span style={{ flexShrink: 0 }}>落点:{anchorShort}</span>
                            </div>

                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 3 }}>
                              {entry.allTags.slice(0, 2).map((tg) => (
                                <span
                                  key={tg}
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 3,
                                    fontSize: 9.5,
                                    padding: '1px 5px',
                                    borderRadius: 4,
                                    background: 'var(--card-secondary)',
                                    color: 'var(--text-secondary)'
                                  }}
                                >
                                  <span
                                    style={{
                                      width: 4.5,
                                      height: 4.5,
                                      borderRadius: '50%',
                                      background: poolTagColorByName.get(tg) ?? 'var(--accent)'
                                    }}
                                  />
                                  <HighlightedText text={tg} query={poolSearch} />
                                </span>
                              ))}
                              {entry.allTags.length > 2 && (
                                <span style={{ fontSize: 9.5, color: 'var(--text-tertiary)' }}>
                                  +{entry.allTags.length - 2}
                                </span>
                              )}
                            </div>

                            <div style={{ display: 'flex', gap: 4, marginTop: 'auto', paddingTop: 4, borderTop: '1px solid var(--border)' }}>
                              <button
                                className="dc-btn dc-btn-primary dc-btn-xs"
                                style={{ flex: 1 }}
                                onClick={() =>
                                  void runStudioAction(() =>
                                    window.dramacut.addEffectsLayerFromMediaFile(
                                      entry.file,
                                      effectsRuntime.playhead
                                    )
                                  )
                                }
                              >
                                + 添加
                              </button>
                              <button
                                className="dc-btn dc-btn-xs"
                                title="编辑此特效的标签与脱敏核验状态"
                                onClick={() =>
                                  setTagEditorTarget({
                                    assetKey: entry.key,
                                    fileName: entry.file.fileName,
                                    currentTags: entry.allTags
                                  })
                                }
                              >
                                <Tag size={10} />
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div
                style={{
                  padding: '5px 8px',
                  borderTop: '1px solid var(--border)',
                  background: 'var(--surface)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  fontSize: 10.5,
                  color: 'var(--text-tertiary)'
                }}
              >
                <span>直读素材库 {libraryEffectFiles.length} 项 · 可直接拖拽到画布/时间轴</span>
                <button
                  style={{ color: 'var(--accent)', fontSize: 10.5 }}
                  onClick={() => void runStudioAction(() => window.dramacut.refreshMediaLibrary(false))}
                >
                  刷新
                </button>
              </div>
            </div>
          )}

          {/* TAB 2: Pending Videos Pool (Single / Multi-Video Batch) */}
          {leftTab === 'videos' && (
            <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
              <div
                style={{
                  padding: '7px 8px',
                  borderBottom: '1px solid var(--border)',
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 4
                }}
              >
                <button
                  className="dc-btn dc-btn-primary dc-btn-xs"
                  onClick={async () => {
                    try {
                      const paths = await window.dramacut.pickFilesOrFolders({
                        title: '选择待加特效的视频（支持多选或文件夹）',
                        multiple: true,
                        directories: true
                      });
                      if (paths.length > 0) {
                        await runStudioAction(() => window.dramacut.importPathsToEffects(paths));
                      }
                    } catch (err) {
                      const errSnap = await window.dramacut
                        .setStatusMessage(formatIPCError(err))
                        .catch(() => null);
                      if (errSnap) useStudioStore.getState().setSnapshot(errSnap);
                    }
                  }}
                >
                  <FolderPlus size={11} />
                  本地视频
                </button>
                <button
                  className="dc-btn dc-btn-xs"
                  disabled={project.exports.length === 0}
                  onClick={() => setEffectsModal('exportPicker')}
                >
                  本剧成品
                </button>
                <button
                  className="dc-btn dc-btn-xs"
                  disabled={project.stitch.combinations.length === 0}
                  onClick={() => setEffectsModal('importStitchCombo')}
                  title="导入拼接台组合（携带各槽位边界，支持按槽位计时）"
                >
                  拼接组合
                </button>
                {fx.items.length > 0 && (
                  <button
                    className="dc-btn dc-btn-xs"
                    style={{ marginLeft: 'auto' }}
                    onClick={() => {
                      const allSel = fx.items.every((i) => i.selectedForBatch);
                      void runStudioAction(() => window.dramacut.setAllEffectsBatchSelection(!allSel));
                    }}
                  >
                    {fx.items.every((i) => i.selectedForBatch) ? '全不选' : '全选'}
                  </button>
                )}
              </div>

              <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 7, display: 'flex', flexDirection: 'column', gap: 5 }}>
                {fx.items.length === 0 ? (
                  <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-tertiary)', fontSize: 11.5 }}>
                    点击上方导入 1 条或多条视频，或在混剪台点击「合成并送入特效台」
                  </div>
                ) : (
                  fx.items.map((item) => {
                    const isSel = baseItem?.id === item.id;
                    const effDur = getEffectiveVideoDuration(item);
                    const hasOv = Boolean(
                      item.layerOverrides && Object.keys(item.layerOverrides).length > 0
                    );
                    const hasCuts = hasCustomVideoCuts(item);
                    const hasSlots = Boolean(item.slotSpans && item.slotSpans.length > 0);
                    const subCount = item.subtitleCues?.length ?? 0;
                    const patchCount = (item.subtitleCues ?? []).filter(
                      (c) => c.enabled && c.coverOriginal
                    ).length;

                    return (
                      <div
                        key={item.id}
                        onClick={() =>
                          void runStudioAction(() => window.dramacut.selectEffectsItem(item.id))
                        }
                        style={{
                          padding: '7px 8px',
                          borderRadius: 7,
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'flex-start',
                          gap: 7,
                          background: isSel
                            ? 'color-mix(in srgb, var(--accent) 14%, transparent)'
                            : 'var(--card)',
                          border: isSel ? '1px solid var(--accent)' : '1px solid var(--border)'
                        }}
                      >
                        <button
                          onClick={(ev) => {
                            ev.stopPropagation();
                            void runStudioAction(() =>
                              window.dramacut.toggleEffectsBatchSelection(item.id)
                            );
                          }}
                          style={{
                            color: item.selectedForBatch ? 'var(--accent)' : 'var(--text-tertiary)',
                            marginTop: 1
                          }}
                        >
                          {item.selectedForBatch ? <CheckSquare size={14} /> : <Square size={14} />}
                        </button>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div className="truncate" style={{ fontSize: 12, fontWeight: 500 }}>
                            {item.name}
                          </div>
                          <div
                            style={{
                              fontSize: 10.5,
                              color: 'var(--text-tertiary)',
                              display: 'flex',
                              flexWrap: 'wrap',
                              alignItems: 'center',
                              gap: 4,
                              marginTop: 2
                            }}
                          >
                            <span className="mono">{clock(effDur)}</span>
                            <span>· {item.sourceBadge}</span>
                            {hasSlots && (
                              <span style={{ color: 'var(--accent)' }}>· {item.slotSpans!.length}槽位</span>
                            )}
                            {hasOv && <span style={{ color: 'var(--warning)' }}>· 已微调</span>}
                            {hasCuts && <span style={{ color: 'var(--processing)' }}>· 已剪辑</span>}
                            {patchCount > 0 ? (
                              <span style={{ color: '#C084FC' }}>· 改字({patchCount})</span>
                            ) : subCount > 0 ? (
                              <span style={{ color: '#22D3EE' }}>· 字幕({subCount})</span>
                            ) : null}
                          </div>
                        </div>
                        <button
                          onClick={(ev) => {
                            ev.stopPropagation();
                            void runStudioAction(() => window.dramacut.removeEffectsItem(item.id));
                          }}
                          style={{ color: 'var(--text-tertiary)' }}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {/* TAB 3: Cross-Project Multi-Layer Templates */}
          {leftTab === 'templates' && (
            <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
              <div style={{ padding: '7px 8px', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 11.5, fontWeight: 600 }}>跨项目多层特效模板</span>
                <button
                  className="dc-btn dc-btn-primary dc-btn-xs"
                  disabled={layers.length === 0}
                  onClick={() => setEffectsModal('saveTemplateV2')}
                >
                  <Save size={11} />
                  存当前为模板
                </button>
              </div>

              <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 7, display: 'flex', flexDirection: 'column', gap: 6 }}>
                {sharedTemplates.length === 0 ? (
                  <div style={{ padding: 22, textAlign: 'center', color: 'var(--text-tertiary)', fontSize: 11.5 }}>
                    配好「银行到账 + 金币雨 + 免责声明」等多层组合后，点击上方保存为跨项目复用模板
                  </div>
                ) : (
                  sharedTemplates.map((tpl) => (
                    <div
                      key={tpl.id}
                      style={{
                        padding: '8px 9px',
                        borderRadius: 7,
                        background: 'var(--card)',
                        border: '1px solid var(--border)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                        <span className="truncate" style={{ fontSize: 12, fontWeight: 600 }}>
                          {tpl.name}
                        </span>
                        <button
                          onClick={() =>
                            void runStudioAction(() =>
                              window.dramacut.deleteEffectsMultiLayerTemplate(tpl.id)
                            )
                          }
                          style={{ color: 'var(--text-tertiary)' }}
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                      <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
                        含 {tpl.layers.length} 层模板特效 · {tpl.resolution}
                      </div>
                      <button
                        className="dc-btn dc-btn-xs dc-btn-primary"
                        onClick={() =>
                          void runStudioAction(() =>
                            window.dramacut.applyEffectsMultiLayerTemplate(tpl.id)
                          )
                        }
                      >
                        一键套用此模板
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* TAB: Subtitle Track & Partial Subtitle Patching */}
          {leftTab === 'subtitles' && (
            <EffectsSubtitleLeftPanel
              baseItem={baseItem}
              subtitleConfig={subtitleConfig}
              selectedCueID={selectedSubtitleCueID}
              playhead={effectsRuntime.playhead}
              isTranscribing={isTranscribingBaseItem}
              voiceProviderLabel={snapshot.voiceSettings.provider}
              onSelectCue={handleSelectSubtitleCue}
              onOpenInspector={() => {
                setInspectSubtitleMode(true);
                if (fx.selectedLayerID) {
                  void runStudioAction(() => window.dramacut.selectEffectsLayer(null));
                }
              }}
              onUpdateConfig={(patch) =>
                void runStudioAction(() => window.dramacut.updateEffectsSubtitleConfig(patch))
              }
              onSwitchWorkMode={(mode: SubtitleWorkMode) => {
                if (!baseItem) return;
                void runStudioAction(() =>
                  window.dramacut.setEffectsSubtitleWorkMode(baseItem.id, mode, true)
                );
              }}
              onAddCue={(opts) => void handleAddSubtitleCue(opts)}
              onUpdateCue={(cueID, patch) => {
                if (!baseItem) return;
                void runStudioAction(() =>
                  window.dramacut.updateEffectsSubtitleCue(baseItem.id, cueID, patch)
                );
              }}
              onDeleteCue={(cueID) => {
                if (!baseItem) return;
                if (selectedSubtitleCueID === cueID) setSelectedSubtitleCueID(null);
                void runStudioAction(() =>
                  window.dramacut.deleteEffectsSubtitleCue(baseItem.id, cueID)
                );
              }}
              onSplitCue={(cueID, splitTime) => {
                if (!baseItem) return;
                void runStudioAction(() =>
                  window.dramacut.splitEffectsSubtitleCueAt(baseItem.id, cueID, splitTime)
                );
              }}
              onClearCues={() => {
                if (!baseItem) return;
                setSelectedSubtitleCueID(null);
                void runStudioAction(() => window.dramacut.clearEffectsSubtitleCues(baseItem.id));
              }}
              onTranscribeAI={(mode) => {
                if (!baseItem) return;
                void runStudioAction(() =>
                  window.dramacut.enqueueTranscribeEffectsSubtitles(baseItem.id, mode)
                );
              }}
              onImportSRT={() => void handleImportSRT()}
              onExportSRT={() => void handleExportSRT()}
            />
          )}
        </div>

        <VerticalSplitHandle
          onDragStart={() => {
            dragAnchorRef.current.left = sideWidths.left;
            dragAnchorRef.current.right = sideWidths.right;
            latestSplitRef.current.left = sideWidths.left;
            latestSplitRef.current.right = sideWidths.right;
            if (rightW !== sideWidths.right) setRightW(sideWidths.right);
          }}
          onDragTotal={(dx) => {
            const next = LayoutMetrics.clampDragSideWidth({
              startWidth: dragAnchorRef.current.left,
              otherSideWidth: dragAnchorRef.current.right,
              delta: dx,
              minWidth: EFFECTS_MIN_LEFT_W,
              totalWidth: totalBodyW,
              minCenterWidth: minCenterW
            });
            latestSplitRef.current.left = next;
            setLeftW(next);
          }}
          onDragEnd={() => {
            saveSplitNum(EFFECTS_LEFT_SPLIT_KEY, latestSplitRef.current.left);
            saveSplitNum(EFFECTS_RIGHT_SPLIT_KEY, latestSplitRef.current.right);
          }}
          onReset={() => {
            setLeftW(null);
            latestSplitRef.current.left = defaultSides.left;
            clearSplitNum(EFFECTS_LEFT_SPLIT_KEY);
          }}
        />

        {/* CENTER PANE: Stage Top Controls + 9:16 Interactive Canvas + Transport */}
        <div
          style={{
            flex: 1,
            minWidth: minCenterW,
            display: 'flex',
            flexDirection: 'column',
            padding: '8px 8px',
            gap: 7,
            background: 'var(--window-bg)',
            overflow: 'hidden'
          }}
        >
          {/* Stage Top Bar (Adaptive 1-row when wide, crisp non-overlapping 2-row when compact) */}
          {(() => {
            const isWideStageHeader = currentCenterW >= (baseHasOverride && baseItem ? 660 : 600);
            const toolBtnStyle: React.CSSProperties = {
              padding: '3px 6px',
              flex: isWideStageHeader ? '0 0 auto' : '1 0 auto'
            };
            return (
              <div
                style={{
                  display: 'flex',
                  flexDirection: isWideStageHeader ? 'row' : 'column',
                  alignItems: isWideStageHeader ? 'center' : 'stretch',
                  justifyContent: isWideStageHeader ? 'space-between' : 'flex-start',
                  flexWrap: isWideStageHeader ? 'wrap' : 'nowrap',
                  gap: isWideStageHeader ? 6 : 5,
                  padding: '5px 7px',
                  borderRadius: 7,
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  flexShrink: 0
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    minWidth: 0,
                    flex: isWideStageHeader ? '1 1 250px' : '0 1 auto',
                    flexWrap: 'wrap'
                  }}
                >
                  {fx.items.length > 0 ? (
                    <select
                      className="dc-select"
                      style={{
                        flex: '1 1 110px',
                        minWidth: 0,
                        maxWidth: isWideStageHeader ? 220 : '100%',
                        fontSize: 11.5,
                        padding: '3px 6px'
                      }}
                      value={baseItem?.id ?? ''}
                      onChange={(e) =>
                        void runStudioAction(() => window.dramacut.selectEffectsItem(e.target.value))
                      }
                    >
                      {fx.items.map((it, idx) => (
                        <option key={it.id} value={it.id}>
                          [{idx + 1}/{fx.items.length}] {it.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span style={{ fontSize: 12, color: 'var(--text-tertiary)', flex: '1 1 80px', minWidth: 0 }}>
                      待导入视频
                    </span>
                  )}

                  {/* Global Template vs Per-Video Override Switch */}
                  <div
                    style={{
                      display: 'inline-flex',
                      borderRadius: 6,
                      border: '1px solid var(--border)',
                      overflow: 'hidden',
                      flexShrink: 0
                    }}
                  >
                    <button
                      onClick={() => setEditScopeMode('template')}
                      style={{
                        padding: '3px 7px',
                        fontSize: 10.5,
                        whiteSpace: 'nowrap',
                        background: editScopeMode === 'template' ? 'var(--accent)' : 'var(--card)',
                        color: editScopeMode === 'template' ? 'var(--accent-contrast)' : 'var(--text-secondary)',
                        fontWeight: editScopeMode === 'template' ? 600 : 400
                      }}
                    >
                      全局模板
                    </button>
                    <button
                      onClick={() => setEditScopeMode('videoOnly')}
                      style={{
                        padding: '3px 7px',
                        fontSize: 10.5,
                        whiteSpace: 'nowrap',
                        background: editScopeMode === 'videoOnly' ? 'var(--warning)' : 'var(--card)',
                        color: editScopeMode === 'videoOnly' ? 'var(--accent-contrast)' : 'var(--text-secondary)',
                        fontWeight: editScopeMode === 'videoOnly' ? 600 : 400
                      }}
                    >
                      仅微调本条
                    </button>
                  </div>

                  {baseHasOverride && baseItem && (
                    <button
                      className="dc-btn dc-btn-xs"
                      style={{ color: 'var(--warning)', borderColor: 'var(--warning)', flexShrink: 0 }}
                      onClick={() =>
                        void runStudioAction(() => window.dramacut.resetEffectsVideoOverrides(baseItem.id))
                      }
                    >
                      还原模板
                    </button>
                  )}
                </div>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4,
                    flexWrap: 'wrap',
                    flex: isWideStageHeader ? '0 1 auto' : '0 0 auto'
                  }}
                >
                  <button
                    className="dc-btn dc-btn-xs"
                    disabled={!baseItem}
                    style={
                      drawMaskMode
                        ? { ...toolBtnStyle, background: '#9333EA', borderColor: '#A855F7', color: '#fff', fontWeight: 600 }
                        : toolBtnStyle
                    }
                    onClick={() => setDrawMaskMode((v) => !v)}
                    title="开启后在画布上直接拖拽矩形添加马赛克/模糊打码"
                  >
                    <ShieldAlert size={11} />
                    {drawMaskMode ? '退出框选' : '框选打码'}
                  </button>

                  <button
                    className={`dc-btn dc-btn-xs ${showSafeZone ? 'dc-btn-primary' : ''}`}
                    style={toolBtnStyle}
                    onClick={() => setShowSafeZone((v) => !v)}
                    title="显示/隐藏抖音/TikTok 安全区与字幕参考线"
                  >
                    安全区
                  </button>

                  <button
                    className={`dc-btn dc-btn-xs ${effectsRuntime.compareOriginal ? 'dc-btn-primary' : ''}`}
                    style={toolBtnStyle}
                    onClick={() =>
                      setEffectsRuntime({ compareOriginal: !effectsRuntime.compareOriginal })
                    }
                  >
                    原片对比
                  </button>

                  <button
                    className="dc-btn dc-btn-xs"
                    style={toolBtnStyle}
                    disabled={fx.items.length === 0}
                    onClick={() => setEffectsModal('quadCheck')}
                    title="四联画布同时预览多条视频的特效位置防遮挡"
                  >
                    <Grid2x2 size={11} />
                    四联快检
                  </button>
                </div>
              </div>
            );
          })()}

          {/* 9:16 Interactive Preview Canvas */}
          <div
            ref={stageRef}
            style={{
              flex: 1,
              minHeight: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              overflow: 'hidden'
            }}
          >
            <div
              style={
                fittedStageBox
                  ? {
                      width: fittedStageBox.width,
                      height: fittedStageBox.height,
                      flexShrink: 0,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center'
                    }
                  : {
                      width: '100%',
                      height: '100%',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center'
                    }
              }
            >
              <EffectsStage
                baseItem={baseItem}
                layers={layers}
                availableFonts={effectsFonts}
                subtitleConfig={subtitleConfig}
                selectedSubtitleCueID={selectedSubtitleCueID}
                showSubtitleCoverGuides={
                  inspectSubtitleMode || (leftTab === 'subtitles' && !fx.selectedLayerID)
                }
                selectedLayerID={fx.selectedLayerID ?? null}
                aspectFit={fx.aspectFit}
                originalVolume={fx.originalVolume}
                smartDucking={fx.smartDucking}
                duckingFloorRatio={fx.duckingFloorRatio}
                playhead={effectsRuntime.playhead}
                isPlaying={effectsRuntime.isPlaying}
                compareOriginal={effectsRuntime.compareOriginal}
                showSafeZone={showSafeZone}
                drawMaskMode={drawMaskMode}
                draggingEffect={draggingEffect}
                seekSignal={seekSignal}
                onPlayheadUpdate={(t) => setEffectsRuntime({ playhead: t })}
                onPausePlayback={() => setEffectsRuntime({ isPlaying: false })}
                onEnded={() => setEffectsRuntime({ isPlaying: false })}
                onSelectLayer={(lid) => {
                  if (lid) {
                    setInspectSubtitleMode(false);
                    setSelectedSubtitleCueID(null);
                  }
                  void runStudioAction(() => window.dramacut.selectEffectsLayer(lid));
                }}
                onCommitLayerPatch={commitLayerPatch}
                onUpdateSubtitleConfig={(patch) =>
                  void runStudioAction(() => window.dramacut.updateEffectsSubtitleConfig(patch))
                }
                onUpdateSubtitleCue={(cueID, patch) => {
                  if (!baseItem) return;
                  void runStudioAction(() =>
                    window.dramacut.updateEffectsSubtitleCue(baseItem.id, cueID, patch)
                  );
                }}
                onCreateMaskBox={(box) => {
                  setDrawMaskMode(false);
                  void runStudioAction(() =>
                    window.dramacut.addEffectsBuiltinLayer('mosaicMask', {
                      x: box.x,
                      y: box.y,
                      width: box.width,
                      height: box.height,
                      startTime: Math.max(0, Number((effectsRuntime.playhead - 0.3).toFixed(2))),
                      duration: Math.min(5.0, Math.max(1.5, baseDuration)),
                      scope: editScopeMode,
                      name: '手动框选打码'
                    })
                  );
                }}
                onDropEffectOnStage={handleDropEffectOnStage}
              />
            </div>
          </div>

          {/* Compact Playhead Bar */}
          <div
            style={{
              padding: '5px 8px',
              borderRadius: 7,
              background: 'var(--surface)',
              border: '1px solid var(--border)',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              flexShrink: 0
            }}
          >
            <button
              className="dc-btn dc-btn-primary dc-btn-xs"
              disabled={!baseItem}
              onClick={togglePlayback}
            >
              {effectsRuntime.isPlaying ? <Pause size={12} /> : <Play size={12} fill="currentColor" />}
            </button>
            <span
              className="mono"
              style={{
                fontSize: 11,
                color: 'var(--text-secondary)',
                minWidth: 84,
                whiteSpace: 'nowrap',
                flexShrink: 0
              }}
            >
              {clock(effectsRuntime.playhead)} / {clock(baseDuration)}
            </span>
            <input
              type="range"
              className="dc-slider"
              style={{ flex: 1, minWidth: 0 }}
              min={0}
              max={baseDuration}
              step={0.04}
              value={Math.min(baseDuration, effectsRuntime.playhead)}
              onPointerDown={pauseIfPlaying}
              onMouseDown={pauseIfPlaying}
              onChange={(e) => seekTo(Number(e.target.value))}
            />
          </div>
        </div>

        <VerticalSplitHandle
          onDragStart={() => {
            dragAnchorRef.current.left = sideWidths.left;
            dragAnchorRef.current.right = sideWidths.right;
            latestSplitRef.current.left = sideWidths.left;
            latestSplitRef.current.right = sideWidths.right;
            if (leftW !== sideWidths.left) setLeftW(sideWidths.left);
          }}
          onDragTotal={(dx) => {
            const next = LayoutMetrics.clampDragSideWidth({
              startWidth: dragAnchorRef.current.right,
              otherSideWidth: dragAnchorRef.current.left,
              delta: -dx,
              minWidth: EFFECTS_MIN_RIGHT_W,
              totalWidth: totalBodyW,
              minCenterWidth: minCenterW
            });
            latestSplitRef.current.right = next;
            setRightW(next);
          }}
          onDragEnd={() => {
            saveSplitNum(EFFECTS_LEFT_SPLIT_KEY, latestSplitRef.current.left);
            saveSplitNum(EFFECTS_RIGHT_SPLIT_KEY, latestSplitRef.current.right);
          }}
          onReset={() => {
            setRightW(null);
            latestSplitRef.current.right = defaultSides.right;
            clearSplitNum(EFFECTS_RIGHT_SPLIT_KEY);
          }}
        />

        {/* RIGHT PANE: Property Inspector + Global Audio/Export + Action Footer */}
        <div
          style={{
            width: sideWidths.right,
            flexShrink: 0,
            display: 'flex',
            flexDirection: 'column',
            background: 'var(--panel)',
            overflow: 'hidden'
          }}
        >
          <div
            style={{
              padding: '7px 10px',
              borderBottom: '1px solid var(--border)',
              background: 'var(--surface)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 6
            }}
          >
            <strong className="truncate" style={{ fontSize: 12, minWidth: 0 }}>
              {selectedLayer
                ? `属性 · ${selectedLayer.name}`
                : inspectSubtitleMode
                  ? '字幕样式与原字幕遮盖'
                  : '全局音频与输出参数'}
            </strong>
            <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
              {selectedLayer ? (
                <button
                  className="dc-btn dc-btn-xs"
                  onClick={() => {
                    setInspectSubtitleMode(false);
                    void runStudioAction(() => window.dramacut.selectEffectsLayer(null));
                  }}
                >
                  全局设置
                </button>
              ) : inspectSubtitleMode ? (
                <button
                  className="dc-btn dc-btn-xs"
                  onClick={() => setInspectSubtitleMode(false)}
                >
                  全局设置
                </button>
              ) : (
                <button
                  className="dc-btn dc-btn-xs"
                  onClick={() => setInspectSubtitleMode(true)}
                  title="编辑字幕字体、样式与原字幕遮盖框"
                >
                  <Subtitles size={11} />
                  字幕样式
                </button>
              )}
              <button
                className="dc-btn dc-btn-xs"
                disabled={layers.length === 0}
                onClick={() => setEffectsModal('saveTemplateV2')}
              >
                <Save size={11} />
                存模板
              </button>
            </div>
          </div>

          <div
            style={{
              flex: 1,
              minHeight: 0,
              overflowY: 'auto',
              padding: 9,
              display: 'flex',
              flexDirection: 'column',
              gap: 9
            }}
          >
            {selectedLayer ? (
              <>
                {/* Layer Scope & Override Info */}
                <div
                  style={{
                    padding: 8,
                    borderRadius: 7,
                    background: 'var(--card)',
                    border: '1px solid var(--border)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 5 }}>
                    <ImeInput
                      className="dc-input"
                      resetKey={selectedLayer.id}
                      style={{ flex: 1, padding: '3px 7px', fontWeight: 600 }}
                      value={selectedLayer.name}
                      onCommit={(nextVal) =>
                        void runStudioAction(() =>
                          window.dramacut.updateEffectsLayer(selectedLayer.id, { name: nextVal })
                        )
                      }
                    />
                    <button
                      className="dc-btn dc-btn-xs"
                      title={`复制此特效（${shortcutPrefix}C）`}
                      onClick={() => handleCopyLayer(selectedLayer.id)}
                    >
                      <Copy size={11} />
                    </button>
                    <button
                      className="dc-btn dc-btn-xs"
                      title={`在同轨道紧接创建副本（${shortcutPrefix}D）`}
                      onClick={() => handleDuplicateLayer(selectedLayer.id)}
                    >
                      <CopyPlus size={11} />
                    </button>
                    <button
                      className="dc-btn dc-btn-xs dc-btn-danger"
                      title="删除此特效片段"
                      onClick={() =>
                        void runStudioAction(() => window.dramacut.deleteEffectsLayer(selectedLayer.id))
                      }
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11 }}>
                    <span style={{ color: 'var(--text-secondary)' }}>
                      图层生效范围
                      {selectedLayer.hasOverride && (
                        <span style={{ color: 'var(--warning)', marginLeft: 6 }}>· 本条已微调</span>
                      )}
                    </span>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button
                        className={`dc-btn dc-btn-xs ${selectedLayer.scope === 'template' ? 'dc-btn-primary' : ''}`}
                        onClick={() =>
                          void runStudioAction(() =>
                            window.dramacut.updateEffectsLayer(selectedLayer.id, { scope: 'template' })
                          )
                        }
                      >
                        全局模板
                      </button>
                      <button
                        className={`dc-btn dc-btn-xs ${selectedLayer.scope === 'videoOnly' ? 'dc-btn-primary' : ''}`}
                        onClick={() =>
                          void runStudioAction(() =>
                            window.dramacut.updateEffectsLayer(selectedLayer.id, { scope: 'videoOnly' })
                          )
                        }
                      >
                        仅当前视频
                      </button>
                    </div>
                  </div>
                </div>

                {/* Spatial Placement (for all visual layers) */}
                {selectedLayer.kind !== 'audio' &&
                  (() => {
                    const spatialRng = baseItem
                      ? resolveLayerTimeRange(selectedLayer, baseItem)
                      : {
                          start: selectedLayer.startOffset,
                          end: selectedLayer.startOffset + selectedLayer.duration,
                          duration: selectedLayer.duration,
                          clipped: false,
                          outOfBounds: false,
                          boundSlotName: null
                        };
                    const hasKfs = Boolean(selectedLayer.keyframes && selectedLayer.keyframes.length > 0);
                    const spatialLocalT = Math.max(
                      0,
                      Math.min(
                        spatialRng.duration,
                        Number((effectsRuntime.playhead - spatialRng.start).toFixed(2))
                      )
                    );
                    const evaluatedTransform = hasKfs
                      ? evaluateLayerTransformAtTime(
                          { ...selectedLayer, enterAnim: 'none', exitAnim: 'none' },
                          spatialRng,
                          spatialRng.start + spatialLocalT
                        )
                      : {
                          x: selectedLayer.x,
                          y: selectedLayer.y,
                          width: selectedLayer.width,
                          height: selectedLayer.height,
                          scale: selectedLayer.scale,
                          opacity: selectedLayer.opacity
                        };

                    const commitTransformPatch = (patch: EffectsLayerOverride) => {
                      if (!hasKfs) {
                        commitLayerPatch(selectedLayer.id, patch);
                        return;
                      }
                      const nextKfs = upsertLayerKeyframe(selectedLayer.keyframes, {
                        time: spatialLocalT,
                        x: patch.x ?? evaluatedTransform.x,
                        y: patch.y ?? evaluatedTransform.y,
                        width: patch.width ?? evaluatedTransform.width,
                        height: patch.height ?? evaluatedTransform.height,
                        scale: patch.scale ?? evaluatedTransform.scale,
                        opacity: patch.opacity ?? evaluatedTransform.opacity
                      });
                      commitLayerPatch(selectedLayer.id, { ...patch, keyframes: nextKfs });
                    };

                    return (
                  <div
                    style={{
                      padding: 8,
                      borderRadius: 7,
                      background: 'var(--card)',
                      border: '1px solid var(--border)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 7
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <span style={{ fontSize: 11.5, fontWeight: 600 }}>
                        位置定位（固定预设 / 自定义）
                        {hasKfs && (
                          <span style={{ color: '#FBBF24', fontSize: 10, marginLeft: 4 }}>
                            · 关键帧联动
                          </span>
                        )}
                      </span>
                      <span style={{ fontSize: 10.5, color: 'var(--accent)' }}>
                        {anchorDisplayLabel(selectedLayer.anchor)}
                      </span>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr auto', gap: 4 }}>
                      {(
                        [
                          ['top', '画面顶部'],
                          ['center', '画面居中'],
                          ['bottom', '画面底部']
                        ] as const
                      ).map(([anc, lbl]) => (
                        <button
                          key={anc}
                          className={`dc-btn dc-btn-xs ${selectedLayer.anchor === anc ? 'dc-btn-primary' : ''}`}
                          onClick={() => commitTransformPatch(getAnchorPositionPatch(anc))}
                        >
                          {lbl}
                        </button>
                      ))}
                      <button
                        className="dc-btn dc-btn-xs"
                        onClick={() => setShowNineGrid((v) => !v)}
                      >
                        九宫格
                      </button>
                    </div>

                    {showNineGrid && (
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 3 }}>
                        {NINE_GRID_ANCHORS.map((g) => (
                          <button
                            key={g.id}
                            className={`dc-btn dc-btn-xs ${selectedLayer.anchor === g.id ? 'dc-btn-primary' : ''}`}
                            onClick={() =>
                              commitTransformPatch(getAnchorPositionPatch(g.id))
                            }
                          >
                            {g.label}
                          </button>
                        ))}
                      </div>
                    )}

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                      <label style={{ fontSize: 10.5 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                          <span>水平 X</span>
                          <span className="mono">{Math.round(evaluatedTransform.x)}%</span>
                        </div>
                        <input
                          type="range"
                          className="dc-slider"
                          style={{ width: '100%' }}
                          min={0}
                          max={100}
                          step={0.5}
                          value={evaluatedTransform.x}
                          onChange={(e) =>
                            commitTransformPatch({
                              anchor: 'custom',
                              x: Number(e.target.value)
                            })
                          }
                        />
                      </label>
                      <label style={{ fontSize: 10.5 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                          <span>垂直 Y</span>
                          <span className="mono">{Math.round(evaluatedTransform.y)}%</span>
                        </div>
                        <input
                          type="range"
                          className="dc-slider"
                          style={{ width: '100%' }}
                          min={0}
                          max={100}
                          step={0.5}
                          value={evaluatedTransform.y}
                          onChange={(e) =>
                            commitTransformPatch({
                              anchor: 'custom',
                              y: Number(e.target.value)
                            })
                          }
                        />
                      </label>
                      <label style={{ fontSize: 10.5 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                          <span>框宽 W</span>
                          <span className="mono">{Math.round(evaluatedTransform.width)}%</span>
                        </div>
                        <input
                          type="range"
                          className="dc-slider"
                          style={{ width: '100%' }}
                          min={8}
                          max={100}
                          step={1}
                          value={evaluatedTransform.width}
                          onChange={(e) =>
                            commitTransformPatch({ width: Number(e.target.value) })
                          }
                        />
                      </label>
                      <label style={{ fontSize: 10.5 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                          <span>框高 H</span>
                          <span className="mono">{Math.round(evaluatedTransform.height)}%</span>
                        </div>
                        <input
                          type="range"
                          className="dc-slider"
                          style={{ width: '100%' }}
                          min={4}
                          max={100}
                          step={1}
                          value={evaluatedTransform.height}
                          onChange={(e) =>
                            commitTransformPatch({ height: Number(e.target.value) })
                          }
                        />
                      </label>
                      <label style={{ fontSize: 10.5 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                          <span>整体缩放</span>
                          <span className="mono">{Math.round(evaluatedTransform.scale * 100)}%</span>
                        </div>
                        <input
                          type="range"
                          className="dc-slider"
                          style={{ width: '100%' }}
                          min={0.3}
                          max={2.0}
                          step={0.05}
                          value={evaluatedTransform.scale}
                          onChange={(e) =>
                            commitTransformPatch({ scale: Number(e.target.value) })
                          }
                        />
                      </label>
                      <label style={{ fontSize: 10.5 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                          <span>不透明度</span>
                          <span className="mono">{Math.round(evaluatedTransform.opacity * 100)}%</span>
                        </div>
                        <input
                          type="range"
                          className="dc-slider"
                          style={{ width: '100%' }}
                          min={0.1}
                          max={1.0}
                          step={0.05}
                          value={evaluatedTransform.opacity}
                          onChange={(e) =>
                            commitTransformPatch({ opacity: Number(e.target.value) })
                          }
                        />
                      </label>
                    </div>
                  </div>
                    );
                  })()}

                {/* Entry/Exit Motion & Transform Keyframes (for all visual layers) */}
                {selectedLayer.kind !== 'audio' &&
                  (() => {
                    const rng = baseItem
                      ? resolveLayerTimeRange(selectedLayer, baseItem)
                      : {
                          start: selectedLayer.startOffset,
                          end: selectedLayer.startOffset + selectedLayer.duration,
                          duration: selectedLayer.duration,
                          clipped: false,
                          outOfBounds: false,
                          boundSlotName: null
                        };
                    const localT = Math.max(
                      0,
                      Math.min(rng.duration, Number((effectsRuntime.playhead - rng.start).toFixed(2)))
                    );
                    const sortedKfs = sortLayerKeyframes(selectedLayer.keyframes);
                    const activeKf = findLayerKeyframeNear(sortedKfs, localT, 0.12);
                    const prevKf = [...sortedKfs].reverse().find((k) => k.time < localT - 0.12);
                    const nextKf = sortedKfs.find((k) => k.time > localT + 0.12);
                    const hasAnim =
                      (selectedLayer.enterAnim && selectedLayer.enterAnim !== 'none') ||
                      (selectedLayer.exitAnim && selectedLayer.exitAnim !== 'none');

                    const handleRecordKeyframe = () => {
                      const evaluated = evaluateLayerTransformAtTime(
                        { ...selectedLayer, enterAnim: 'none', exitAnim: 'none' },
                        rng,
                        rng.start + localT
                      );
                      const nextList = upsertLayerKeyframe(sortedKfs, {
                        time: localT,
                        x: evaluated.x,
                        y: evaluated.y,
                        width: evaluated.width,
                        height: evaluated.height,
                        scale: evaluated.scale,
                        opacity: evaluated.opacity
                      });
                      commitLayerPatch(selectedLayer.id, { keyframes: nextList });
                    };

                    return (
                      <div
                        style={{
                          padding: 8,
                          borderRadius: 7,
                          background: 'var(--card)',
                          border: '1px solid var(--border)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5, fontWeight: 600 }}>
                            <Diamond size={11} color="#FBBF24" />
                            出入场动效与关键帧
                          </span>
                          {sortedKfs.length > 0 && (
                            <span className="mono" style={{ fontSize: 10, color: '#FBBF24' }}>
                              {sortedKfs.length} 个关键帧
                            </span>
                          )}
                        </div>

                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                          <label style={{ fontSize: 10.5 }}>
                            <span>入场动效</span>
                            <select
                              className="dc-select"
                              style={{ width: '100%', marginTop: 2 }}
                              value={selectedLayer.enterAnim ?? 'none'}
                              onChange={(e) =>
                                commitLayerPatch(selectedLayer.id, {
                                  enterAnim: e.target.value as EffectsMotionPreset
                                })
                              }
                            >
                              {EFFECTS_MOTION_PRESETS.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.label}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label style={{ fontSize: 10.5 }}>
                            <span>出场动效</span>
                            <select
                              className="dc-select"
                              style={{ width: '100%', marginTop: 2 }}
                              value={selectedLayer.exitAnim ?? 'none'}
                              onChange={(e) =>
                                commitLayerPatch(selectedLayer.id, {
                                  exitAnim: e.target.value as EffectsMotionPreset
                                })
                              }
                            >
                              {EFFECTS_MOTION_PRESETS.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.label}
                                </option>
                              ))}
                            </select>
                          </label>
                        </div>

                        {hasAnim && (
                          <label style={{ fontSize: 10.5 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                              <span>出入场时长</span>
                              <span className="mono">{(selectedLayer.animDuration ?? 0.35).toFixed(2)}s</span>
                            </div>
                            <input
                              type="range"
                              className="dc-slider"
                              style={{ width: '100%' }}
                              min={0.15}
                              max={1.2}
                              step={0.05}
                              value={selectedLayer.animDuration ?? 0.35}
                              onChange={(e) =>
                                commitLayerPatch(selectedLayer.id, {
                                  animDuration: Number(e.target.value)
                                })
                              }
                            />
                          </label>
                        )}

                        <div
                          style={{
                            paddingTop: 5,
                            borderTop: '1px solid var(--border)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 5
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                            <button
                              className="dc-btn dc-btn-xs"
                              disabled={!prevKf}
                              title="跳到上一个关键帧"
                              onClick={() => {
                                if (prevKf) seekTo(Number((rng.start + prevKf.time).toFixed(2)));
                              }}
                            >
                              <ChevronLeft size={11} />
                            </button>
                            <button
                              className={`dc-btn dc-btn-xs ${activeKf ? 'dc-btn-primary' : ''}`}
                              style={{ flex: 1 }}
                              disabled={rng.outOfBounds}
                              onClick={handleRecordKeyframe}
                              title="在当前播放头记录位置/缩放/透明度关键帧"
                            >
                              <Diamond size={10} />
                              {activeKf ? `更新当前帧 (${localT.toFixed(1)}s)` : `+ 当前帧打关键帧 (${localT.toFixed(1)}s)`}
                            </button>
                            <button
                              className="dc-btn dc-btn-xs"
                              disabled={!nextKf}
                              title="跳到下一个关键帧"
                              onClick={() => {
                                if (nextKf) seekTo(Number((rng.start + nextKf.time).toFixed(2)));
                              }}
                            >
                              <ChevronRight size={11} />
                            </button>
                          </div>

                          {sortedKfs.length > 0 && (
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                              <button
                                className="dc-btn dc-btn-xs"
                                disabled={!activeKf}
                                onClick={() => {
                                  const nextList = removeLayerKeyframeNear(sortedKfs, localT, 0.12);
                                  commitLayerPatch(selectedLayer.id, { keyframes: nextList });
                                }}
                              >
                                删除当前关键帧
                              </button>
                              <button
                                className="dc-btn dc-btn-xs dc-btn-danger"
                                onClick={() =>
                                  commitLayerPatch(selectedLayer.id, { keyframes: [] })
                                }
                              >
                                清空全部关键帧
                              </button>
                            </div>
                          )}

                          <div style={{ fontSize: 10, color: 'var(--text-tertiary)', lineHeight: 1.4 }}>
                            提示：打下第 1 个关键帧后，移动播放头再拖拽画布位置或隐私打码框，将自动生成跟随轨迹关键帧。
                          </div>
                        </div>
                      </div>
                    );
                  })()}

                {/* Timing Strategy & Slot Binding */}
                <div
                  style={{
                    padding: 8,
                    borderRadius: 7,
                    background: 'var(--card)',
                    border: '1px solid var(--border)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span style={{ fontSize: 11.5, fontWeight: 600 }}>时间策略与槽位绑定</span>
                    {selectedLayer.timingMode === 'fromStart' && (
                      <button
                        className="dc-btn dc-btn-xs"
                        onClick={() =>
                          commitLayerPatch(selectedLayer.id, {
                            startOffset: Number(effectsRuntime.playhead.toFixed(2))
                          })
                        }
                      >
                        设为当前帧
                      </button>
                    )}
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                    <label style={{ fontSize: 10.5 }}>
                      <span>计时方式</span>
                      <select
                        className="dc-select"
                        style={{ width: '100%', marginTop: 2 }}
                        value={selectedLayer.timingMode}
                        onChange={(e) =>
                          commitLayerPatch(selectedLayer.id, {
                            timingMode: e.target.value as EffectsTimingMode
                          })
                        }
                      >
                        {EFFECTS_TIMING_MODES.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label style={{ fontSize: 10.5 }}>
                      <span>绑定槽位</span>
                      <select
                        className="dc-select"
                        style={{ width: '100%', marginTop: 2 }}
                        value={selectedLayer.slotBinding || '整条视频'}
                        onChange={(e) =>
                          commitLayerPatch(selectedLayer.id, { slotBinding: e.target.value })
                        }
                      >
                        {availableSlotNames.map((sn) => (
                          <option key={sn} value={sn}>
                            {sn}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  {selectedLayer.timingMode !== 'fullDuration' && (
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                      <label style={{ fontSize: 10.5 }}>
                        <span>
                          {selectedLayer.timingMode === 'percent'
                            ? '触发进度 (%)'
                            : selectedLayer.timingMode === 'fromEnd'
                              ? '距结尾提前 (s)'
                              : '开始时间 (s)'}
                        </span>
                        <input
                          type="number"
                          className="dc-input mono"
                          step={selectedLayer.timingMode === 'percent' ? 5 : 0.2}
                          min={0}
                          max={selectedLayer.timingMode === 'percent' ? 99 : 600}
                          value={selectedLayer.startOffset}
                          onChange={(e) => {
                            const rawNum = Number(e.target.value);
                            if (!Number.isFinite(rawNum)) return;
                            const maxVal = selectedLayer.timingMode === 'percent' ? 99 : 600;
                            commitLayerPatch(selectedLayer.id, {
                              startOffset: Math.max(0, Math.min(maxVal, rawNum))
                            });
                          }}
                        />
                      </label>
                      <label style={{ fontSize: 10.5 }}>
                        <span>持续时长 (s)</span>
                        <input
                          type="number"
                          className="dc-input mono"
                          step={0.2}
                          min={0.2}
                          max={600}
                          value={selectedLayer.duration}
                          onChange={(e) => {
                            const rawNum = Number(e.target.value);
                            if (!Number.isFinite(rawNum)) return;
                            commitLayerPatch(selectedLayer.id, {
                              duration: Math.max(0.2, Math.min(600, rawNum))
                            });
                          }}
                        />
                      </label>
                    </div>
                  )}
                </div>

                {/* LAYER-KIND SPECIFIC CONTROLS */}
                {selectedLayer.kind === 'mosaicMask' && (
                  <div
                    style={{
                      padding: 8,
                      borderRadius: 7,
                      background: 'var(--card)',
                      border: '1px solid rgba(168, 85, 247, 0.4)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 7
                    }}
                  >
                    <div style={{ fontSize: 11.5, fontWeight: 600, color: '#C084FC' }}>
                      隐私打码 / 遮罩样式
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 4 }}>
                      {EFFECTS_MASK_STYLES.map((st) => (
                        <button
                          key={st.id}
                          className={`dc-btn dc-btn-xs ${selectedLayer.maskStyle === st.id ? 'dc-btn-primary' : ''}`}
                          onClick={() =>
                            commitLayerPatch(selectedLayer.id, {
                              maskStyle: st.id as EffectsMaskStyle
                            })
                          }
                        >
                          {st.label}
                        </button>
                      ))}
                    </div>
                    {selectedLayer.maskStyle !== 'solid' ? (
                      <label style={{ fontSize: 10.5 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                          <span>{selectedLayer.maskStyle === 'blur' ? '模糊强度' : '马赛克颗粒度'}</span>
                          <span className="mono">{selectedLayer.maskIntensity ?? 14}</span>
                        </div>
                        <input
                          type="range"
                          className="dc-slider"
                          style={{ width: '100%' }}
                          min={4}
                          max={36}
                          step={1}
                          value={selectedLayer.maskIntensity ?? 14}
                          onChange={(e) =>
                            commitLayerPatch(selectedLayer.id, {
                              maskIntensity: Number(e.target.value)
                            })
                          }
                        />
                      </label>
                    ) : (
                      <label style={{ fontSize: 10.5, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <span>遮罩填充颜色</span>
                        <input
                          type="color"
                          value={selectedLayer.maskColor || '#0F172A'}
                          onChange={(e) =>
                            commitLayerPatch(selectedLayer.id, { maskColor: e.target.value })
                          }
                        />
                      </label>
                    )}
                  </div>
                )}

                {selectedLayer.kind === 'text' && (
                  <EffectsTextInspectorPanel
                    layer={selectedLayer}
                    fonts={effectsFonts}
                    customStylePresets={sharedTextStylePresets}
                    onPatch={(patch) => commitLayerPatch(selectedLayer.id, patch)}
                    onOpenFontManager={() => setEffectsModal('fontManager')}
                  />
                )}

                {selectedLayer.kind === 'dynamicBanner' && (
                  <div
                    style={{
                      padding: 8,
                      borderRadius: 7,
                      background: 'var(--card)',
                      border: '1px solid var(--border)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6
                    }}
                  >
                    <div style={{ fontSize: 11.5, fontWeight: 600 }}>动态银行/钱包到账通知</div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                      <label style={{ fontSize: 10.5 }}>
                        <span>应用 / 银行名</span>
                        <ImeInput
                          className="dc-input"
                          resetKey={selectedLayer.id}
                          value={selectedLayer.bannerAppName ?? ''}
                          onCommit={(nextVal) =>
                            commitLayerPatch(selectedLayer.id, { bannerAppName: nextVal })
                          }
                        />
                      </label>
                      <label style={{ fontSize: 10.5 }}>
                        <span>到账金额</span>
                        <ImeInput
                          className="dc-input mono"
                          resetKey={selectedLayer.id}
                          value={selectedLayer.bannerAmountText ?? ''}
                          onCommit={(nextVal) =>
                            commitLayerPatch(selectedLayer.id, { bannerAmountText: nextVal })
                          }
                        />
                      </label>
                    </div>
                    <label style={{ fontSize: 10.5 }}>
                      <span>副标题文案</span>
                      <ImeInput
                        className="dc-input"
                        resetKey={selectedLayer.id}
                        value={selectedLayer.bannerSubText ?? ''}
                        onCommit={(nextVal) =>
                          commitLayerPatch(selectedLayer.id, { bannerSubText: nextVal })
                        }
                      />
                    </label>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                      <label style={{ fontSize: 10.5 }}>
                        <span>图标样式</span>
                        <select
                          className="dc-select"
                          style={{ width: '100%' }}
                          value={selectedLayer.bannerWalletStyle ?? 'PayPal'}
                          onChange={(e) =>
                            commitLayerPatch(selectedLayer.id, {
                              bannerWalletStyle: e.target.value as EffectsWalletBadgeStyle
                            })
                          }
                        >
                          {EFFECTS_WALLET_STYLES.map((w) => (
                            <option key={w} value={w}>
                              {w}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label style={{ fontSize: 10.5 }}>
                        <span>时间角标</span>
                        <ImeInput
                          className="dc-input"
                          resetKey={selectedLayer.id}
                          value={selectedLayer.bannerTimeLabel ?? '刚刚'}
                          onCommit={(nextVal) =>
                            commitLayerPatch(selectedLayer.id, { bannerTimeLabel: nextVal })
                          }
                        />
                      </label>
                    </div>
                  </div>
                )}

                {selectedLayer.kind === 'media' && selectedLayer.mediaKind === 'video' && (
                  <div
                    style={{
                      padding: 8,
                      borderRadius: 7,
                      background: 'var(--card)',
                      border: '1px solid var(--border)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6
                    }}
                  >
                    <div style={{ fontSize: 11.5, fontWeight: 600 }}>视频抠像、倍速、循环与声音</div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5 }}>
                      <select
                        className="dc-select"
                        value={selectedLayer.blendMode ?? '透明通道直叠'}
                        onChange={(e) =>
                          commitLayerPatch(selectedLayer.id, {
                            blendMode: e.target.value as EffectsOverlayBlendMode
                          })
                        }
                      >
                        {EFFECTS_OVERLAY_BLEND_MODES.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </select>
                      <select
                        className="dc-select"
                        value={selectedLayer.playbackMode}
                        onChange={(e) =>
                          commitLayerPatch(selectedLayer.id, {
                            playbackMode: e.target.value as EffectsOverlayPlaybackMode
                          })
                        }
                      >
                        {EFFECTS_OVERLAY_PLAYBACK_MODES.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Effect Playback Speed Controls */}
                    {(() => {
                      const curRate = normalizePlaybackRate(selectedLayer.playbackRate);
                      const trimStart = Math.max(0, selectedLayer.mediaTrimStart ?? 0);
                      const rawDur = selectedLayer.mediaDuration ?? 0;
                      const trimEnd =
                        selectedLayer.mediaTrimEnd != null
                          ? Math.min(rawDur, selectedLayer.mediaTrimEnd)
                          : rawDur;
                      const srcClipLen = Math.max(0, trimEnd - trimStart);
                      return (
                        <div
                          style={{
                            padding: '6px 7px',
                            borderRadius: 6,
                            background: 'var(--surface)',
                            border: '1px solid var(--border)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 5
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10.5, fontWeight: 600 }}>
                              <Gauge size={11} color="var(--accent)" />
                              特效倍速
                            </span>
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                              <span
                                className="mono"
                                style={{
                                  fontSize: 11,
                                  fontWeight: 700,
                                  color: Math.abs(curRate - 1) > 0.005 ? 'var(--accent)' : 'var(--text-secondary)'
                                }}
                              >
                                {formatPlaybackRate(curRate)}
                              </span>
                              {Math.abs(curRate - 1) > 0.005 && (
                                <button
                                  className="dc-btn dc-btn-xs"
                                  style={{ padding: '0px 5px', fontSize: 10 }}
                                  onClick={() => handleChangeLayerSpeed(selectedLayer, 1.0)}
                                >
                                  重置 1x
                                </button>
                              )}
                            </div>
                          </div>

                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 3 }}>
                            {EFFECTS_SPEED_PRESETS.map((sp) => (
                              <button
                                key={sp}
                                className={`dc-btn dc-btn-xs mono ${Math.abs(curRate - sp) < 0.01 ? 'dc-btn-primary' : ''}`}
                                style={{ padding: '2px 0', justifyContent: 'center', fontSize: 10.5 }}
                                onClick={() => handleChangeLayerSpeed(selectedLayer, sp)}
                              >
                                {sp}x
                              </button>
                            ))}
                          </div>

                          <input
                            type="range"
                            className="dc-slider"
                            style={{ width: '100%' }}
                            min={MIN_EFFECT_PLAYBACK_RATE}
                            max={MAX_EFFECT_PLAYBACK_RATE}
                            step={0.05}
                            value={curRate}
                            onChange={(e) =>
                              handleChangeLayerSpeed(selectedLayer, Number(e.target.value))
                            }
                          />

                          <div style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>
                            {selectedLayer.playbackMode === '循环铺满（跟随高光）'
                              ? `循环铺满模式 · 动画将以 ${formatPlaybackRate(curRate)} 速率循环播放`
                              : srcClipLen > 0.1
                                ? `素材 ${srcClipLen.toFixed(1)}s @ ${formatPlaybackRate(curRate)} ≈ ${(srcClipLen / curRate).toFixed(2)}s`
                                : `当前倍速 ${formatPlaybackRate(curRate)}（预览与导出同步生效）`}
                          </div>
                        </div>
                      );
                    })()}

                    {selectedLayer.blendMode === '绿幕抠像' && (
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                        <label style={{ fontSize: 10.5 }}>
                          <span>色度容差 ({(selectedLayer.chromaSimilarity ?? 0.3).toFixed(2)})</span>
                          <input
                            type="range"
                            className="dc-slider"
                            style={{ width: '100%' }}
                            min={0.08}
                            max={0.6}
                            step={0.02}
                            value={selectedLayer.chromaSimilarity ?? 0.3}
                            onChange={(e) =>
                              commitLayerPatch(selectedLayer.id, {
                                chromaSimilarity: Number(e.target.value)
                              })
                            }
                          />
                        </label>
                        <label style={{ fontSize: 10.5 }}>
                          <span>边缘柔化 ({(selectedLayer.chromaBlend ?? 0.1).toFixed(2)})</span>
                          <input
                            type="range"
                            className="dc-slider"
                            style={{ width: '100%' }}
                            min={0.02}
                            max={0.35}
                            step={0.01}
                            value={selectedLayer.chromaBlend ?? 0.1}
                            onChange={(e) =>
                              commitLayerPatch(selectedLayer.id, {
                                chromaBlend: Number(e.target.value)
                              })
                            }
                          />
                        </label>
                      </div>
                    )}

                    {selectedLayer.mediaDuration != null && selectedLayer.mediaDuration > 0.2 && (
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                        <label style={{ fontSize: 10.5 }}>
                          <span>素材入点 (s)</span>
                          <input
                            type="number"
                            className="dc-input mono"
                            step={0.1}
                            min={0}
                            max={Math.max(0, (selectedLayer.mediaTrimEnd ?? selectedLayer.mediaDuration) - 0.1)}
                            value={selectedLayer.mediaTrimStart ?? 0}
                            onChange={(e) => {
                              const rawNum = Number(e.target.value);
                              if (!Number.isFinite(rawNum)) return;
                              const maxStart = Math.max(
                                0,
                                (selectedLayer.mediaTrimEnd ?? selectedLayer.mediaDuration!) - 0.1
                              );
                              commitLayerPatch(selectedLayer.id, {
                                mediaTrimStart: Math.max(0, Math.min(maxStart, rawNum))
                              });
                            }}
                          />
                        </label>
                        <label style={{ fontSize: 10.5 }}>
                          <span>素材出点 (s)</span>
                          <input
                            type="number"
                            className="dc-input mono"
                            step={0.1}
                            min={(selectedLayer.mediaTrimStart ?? 0) + 0.1}
                            max={selectedLayer.mediaDuration}
                            value={selectedLayer.mediaTrimEnd ?? Number(selectedLayer.mediaDuration.toFixed(2))}
                            onChange={(e) => {
                              const rawNum = Number(e.target.value);
                              if (!Number.isFinite(rawNum)) return;
                              commitLayerPatch(selectedLayer.id, {
                                mediaTrimEnd: Math.min(
                                  selectedLayer.mediaDuration!,
                                  Math.max((selectedLayer.mediaTrimStart ?? 0) + 0.1, rawNum)
                                )
                              });
                            }}
                          />
                        </label>
                      </div>
                    )}

                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11 }}>
                      <input
                        type="checkbox"
                        checked={Boolean(selectedLayer.muteMediaAudio)}
                        onChange={(e) =>
                          commitLayerPatch(selectedLayer.id, { muteMediaAudio: e.target.checked })
                        }
                      />
                      静音该特效自带音轨
                    </label>
                    {!selectedLayer.muteMediaAudio && (
                      <label style={{ fontSize: 10.5 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                          <span>特效音量</span>
                          <span className="mono">{Math.round((selectedLayer.mediaVolume ?? 1) * 100)}%</span>
                        </div>
                        <input
                          type="range"
                          className="dc-slider"
                          style={{ width: '100%' }}
                          min={0}
                          max={1.5}
                          step={0.05}
                          value={selectedLayer.mediaVolume ?? 1}
                          onChange={(e) =>
                            commitLayerPatch(selectedLayer.id, {
                              mediaVolume: Number(e.target.value)
                            })
                          }
                        />
                      </label>
                    )}
                  </div>
                )}

                {selectedLayer.kind === 'audio' && (
                  <div
                    style={{
                      padding: 8,
                      borderRadius: 7,
                      background: 'var(--card)',
                      border: '1px solid var(--border)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 7
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <span style={{ fontSize: 11.5, fontWeight: 600 }}>独立音效轨设置</span>
                      {!selectedLayer.audioPath && (
                        <button
                          className="dc-btn dc-btn-xs"
                          onClick={() =>
                            void auditionBuiltinSFX(
                              selectedLayer.builtinSoundPack ?? '清脆金币收银风',
                              selectedLayer.builtinSFXSlot ?? '到账提示音',
                              selectedLayer.playbackRate
                            )
                          }
                        >
                          <Volume2 size={11} />
                          试听
                        </button>
                      )}
                    </div>
                    {!selectedLayer.audioPath && (
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                        <select
                          className="dc-select"
                          value={selectedLayer.builtinSoundPack ?? '清脆金币收银风'}
                          onChange={(e) =>
                            commitLayerPatch(selectedLayer.id, {
                              builtinSoundPack: e.target.value as EffectsSoundPack
                            })
                          }
                        >
                          {EFFECTS_SOUND_PACKS.map((p) => (
                            <option key={p} value={p}>
                              {p}
                            </option>
                          ))}
                        </select>
                        <select
                          className="dc-select"
                          value={selectedLayer.builtinSFXSlot ?? '到账提示音'}
                          onChange={(e) =>
                            commitLayerPatch(selectedLayer.id, {
                              builtinSFXSlot: e.target.value as EffectsSFXSlot
                            })
                          }
                        >
                          {EFFECTS_SFX_SLOTS.map((sl) => (
                            <option key={sl} value={sl}>
                              {sl}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    {/* Audio SFX Playback Speed Controls */}
                    {(() => {
                      const curRate = normalizePlaybackRate(selectedLayer.playbackRate);
                      return (
                        <div
                          style={{
                            padding: '6px 7px',
                            borderRadius: 6,
                            background: 'var(--surface)',
                            border: '1px solid var(--border)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 5
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10.5, fontWeight: 600 }}>
                              <Gauge size={11} color="#F472B6" />
                              音效倍速
                            </span>
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                              <span
                                className="mono"
                                style={{
                                  fontSize: 11,
                                  fontWeight: 700,
                                  color: Math.abs(curRate - 1) > 0.005 ? 'var(--accent)' : 'var(--text-secondary)'
                                }}
                              >
                                {formatPlaybackRate(curRate)}
                              </span>
                              {Math.abs(curRate - 1) > 0.005 && (
                                <button
                                  className="dc-btn dc-btn-xs"
                                  style={{ padding: '0px 5px', fontSize: 10 }}
                                  onClick={() => handleChangeLayerSpeed(selectedLayer, 1.0)}
                                >
                                  重置 1x
                                </button>
                              )}
                            </div>
                          </div>
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 3 }}>
                            {EFFECTS_SPEED_PRESETS.map((sp) => (
                              <button
                                key={sp}
                                className={`dc-btn dc-btn-xs mono ${Math.abs(curRate - sp) < 0.01 ? 'dc-btn-primary' : ''}`}
                                style={{ padding: '2px 0', justifyContent: 'center', fontSize: 10.5 }}
                                onClick={() => handleChangeLayerSpeed(selectedLayer, sp)}
                              >
                                {sp}x
                              </button>
                            ))}
                          </div>
                          <input
                            type="range"
                            className="dc-slider"
                            style={{ width: '100%' }}
                            min={MIN_EFFECT_PLAYBACK_RATE}
                            max={MAX_EFFECT_PLAYBACK_RATE}
                            step={0.05}
                            value={curRate}
                            onChange={(e) =>
                              handleChangeLayerSpeed(selectedLayer, Number(e.target.value))
                            }
                          />
                        </div>
                      );
                    })()}
                    <label style={{ fontSize: 10.5 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span>音效音量</span>
                        <span className="mono">{Math.round((selectedLayer.audioVolume ?? 0.9) * 100)}%</span>
                      </div>
                      <input
                        type="range"
                        className="dc-slider"
                        style={{ width: '100%' }}
                        min={0}
                        max={1.5}
                        step={0.05}
                        value={selectedLayer.audioVolume ?? 0.9}
                        onChange={(e) =>
                          commitLayerPatch(selectedLayer.id, { audioVolume: Number(e.target.value) })
                        }
                      />
                    </label>
                  </div>
                )}
              </>
            ) : inspectSubtitleMode ? (
              <EffectsSubtitleInspectorPanel
                baseItem={baseItem}
                subtitleConfig={subtitleConfig}
                selectedCue={selectedSubtitleCue}
                fonts={effectsFonts}
                onUpdateConfig={(patch: Partial<EffectsSubtitleConfig>) =>
                  void runStudioAction(() => window.dramacut.updateEffectsSubtitleConfig(patch))
                }
                onUpdateCue={(cueID: string, patch: Partial<SubtitleCue>) => {
                  if (!baseItem) return;
                  void runStudioAction(() =>
                    window.dramacut.updateEffectsSubtitleCue(baseItem.id, cueID, patch)
                  );
                }}
                onDeleteCue={(cueID: string) => {
                  if (!baseItem) return;
                  if (selectedSubtitleCueID === cueID) setSelectedSubtitleCueID(null);
                  void runStudioAction(() =>
                    window.dramacut.deleteEffectsSubtitleCue(baseItem.id, cueID)
                  );
                }}
                onOpenFontManager={() => setEffectsModal('fontManager')}
              />
            ) : (
              /* Global Audio & Export Settings */
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div
                  style={{
                    padding: 9,
                    borderRadius: 7,
                    background: 'var(--card)',
                    border: '1px solid var(--border)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 7
                  }}
                >
                  <div style={{ fontSize: 11.5, fontWeight: 600 }}>全局音频与人声闪避</div>
                  <label style={{ fontSize: 11 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>底片原声音量</span>
                      <span className="mono">{Math.round(fx.originalVolume * 100)}%</span>
                    </div>
                    <input
                      type="range"
                      className="dc-slider"
                      style={{ width: '100%' }}
                      min={0}
                      max={1.2}
                      step={0.05}
                      value={fx.originalVolume}
                      onChange={(e) =>
                        void runStudioAction(() =>
                          window.dramacut.updateEffectsV2Settings({
                            originalVolume: Number(e.target.value)
                          })
                        )
                      }
                    />
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11 }}>
                    <input
                      type="checkbox"
                      checked={fx.smartDucking}
                      onChange={(e) =>
                        void runStudioAction(() =>
                          window.dramacut.updateEffectsV2Settings({ smartDucking: e.target.checked })
                        )
                      }
                    />
                    特效/音效响起时自动压低底片人声
                  </label>
                  {fx.smartDucking && (
                    <label style={{ fontSize: 10.5 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span>压低保留比例</span>
                        <span className="mono">{Math.round(fx.duckingFloorRatio * 100)}%</span>
                      </div>
                      <input
                        type="range"
                        className="dc-slider"
                        style={{ width: '100%' }}
                        min={0.2}
                        max={0.95}
                        step={0.05}
                        value={fx.duckingFloorRatio}
                        onChange={(e) =>
                          void runStudioAction(() =>
                            window.dramacut.updateEffectsV2Settings({
                              duckingFloorRatio: Number(e.target.value)
                            })
                          )
                        }
                      />
                    </label>
                  )}
                </div>

                <div
                  style={{
                    padding: 9,
                    borderRadius: 7,
                    background: 'var(--card)',
                    border: '1px solid var(--border)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 7
                  }}
                >
                  <div style={{ fontSize: 11.5, fontWeight: 600 }}>输出画幅与分辨率</div>
                  <label style={{ fontSize: 11 }}>
                    <span>画幅填充</span>
                    <select
                      className="dc-select"
                      style={{ width: '100%', marginTop: 3 }}
                      value={fx.aspectFit}
                      onChange={(e) =>
                        void runStudioAction(() =>
                          window.dramacut.updateEffectsV2Settings({
                            aspectFit: e.target.value as StitchAspectFitMode
                          })
                        )
                      }
                    >
                      {STITCH_ASPECT_FIT_MODES.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label style={{ fontSize: 11 }}>
                    <span>输出分辨率</span>
                    <select
                      className="dc-select"
                      style={{ width: '100%', marginTop: 3 }}
                      value={fx.resolution}
                      onChange={(e) =>
                        void runStudioAction(() =>
                          window.dramacut.updateEffectsV2Settings({
                            resolution: e.target.value as ExportResolution
                          })
                        )
                      }
                    >
                      {EXPORT_RESOLUTIONS.map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div style={{ fontSize: 11, color: 'var(--text-tertiary)', padding: '2px 4px', lineHeight: 1.5 }}>
                  提示：点击画布或底部时间轴中的任意特效层，即可调整固定位置预设、精确坐标、时间策略、槽位绑定及打码样式。
                </div>
              </div>
            )}
          </div>

          {/* Fixed Bottom Export & Stitch Handoff Footer */}
          <div
            style={{
              padding: 9,
              borderTop: '1px solid var(--border)',
              background: 'var(--surface)',
              display: 'flex',
              flexDirection: 'column',
              gap: 6
            }}
          >
            <button
              className="dc-btn dc-btn-primary"
              disabled={fx.items.length === 0}
              onClick={() => setEffectsModal('batchExportV2')}
            >
              <Layers size={13} />
              批量套用导出（{batchTargetCount} 条视频）
            </button>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr auto 1fr', gap: 5 }}>
              <button
                className="dc-btn dc-btn-xs"
                disabled={!baseItem}
                onClick={() => {
                  if (!baseItem) return;
                  const missing = findMissingFontsInLayers(
                    layers,
                    fx.items,
                    effectsFonts,
                    [baseItem.id],
                    subtitleConfig
                  );
                  if (missing.length > 0) {
                    setMissingFontConfirm({
                      missingFonts: missing,
                      actionLabel: '导出当前视频',
                      onProceed: () =>
                        void runStudioAction(() => window.dramacut.exportEffectsV2Single())
                    });
                    return;
                  }
                  void runStudioAction(() => window.dramacut.exportEffectsV2Single());
                }}
              >
                <Download size={11} />
                导出当前条
              </button>
              <button
                className="dc-btn dc-btn-xs"
                disabled={!baseItem}
                title="选择保存位置与文件名导出当前视频"
                onClick={async () => {
                  if (!baseItem) return;
                  const runSaveAs = async () => {
                    try {
                      const exportRoot =
                        snapshot.displaySettings.exportFolderPath || snapshot.defaultExportFolderPath;
                      const defaultDir = getModuleExportDirPreview(exportRoot, project.name, 'effects');
                      const stem = buildEffectsExportStem({
                        projectName: project.name,
                        baseVideoName: baseItem.name,
                        templateName: fx.activeTemplateName,
                        durationSeconds: getEffectiveVideoDuration(baseItem),
                        includeProjectName: Boolean(snapshot.displaySettings.includeProjectNameInExport)
                      });
                      const dest = await window.dramacut.pickSavePath(`${stem}.mp4`, defaultDir);
                      if (dest) {
                        await runStudioAction(() =>
                          window.dramacut.exportEffectsV2Single({ customDestination: dest })
                        );
                      }
                    } catch (err) {
                      const errSnap = await window.dramacut
                        .setStatusMessage(formatIPCError(err))
                        .catch(() => null);
                      if (errSnap) useStudioStore.getState().setSnapshot(errSnap);
                    }
                  };
                  const missing = findMissingFontsInLayers(
                    layers,
                    fx.items,
                    effectsFonts,
                    [baseItem.id],
                    subtitleConfig
                  );
                  if (missing.length > 0) {
                    setMissingFontConfirm({
                      missingFonts: missing,
                      actionLabel: '另存当前视频',
                      onProceed: () => void runSaveAs()
                    });
                    return;
                  }
                  await runSaveAs();
                }}
              >
                另存…
              </button>
              <button
                className="dc-btn dc-btn-xs"
                disabled={fx.items.length === 0 || project.stitch.slots.length === 0}
                style={{ borderColor: 'var(--accent)', color: 'var(--accent)' }}
                onClick={() => setEffectsModal('sendToStitch')}
              >
                <Send size={11} />
                送入拼接台
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* RESIZABLE HORIZONTAL SPLIT BETWEEN UPPER STAGE & BOTTOM TIMELINE */}
      <HorizontalSplitHandle
        onDragStart={() => {
          dragAnchorRef.current.upperH = upperSize.height > 0 ? upperSize.height : upperAvailH;
          latestSplitRef.current.timelineH = clampedTimelineH;
        }}
        onDragTotal={(dy) => {
          const nextUpper = LayoutMetrics.clampVerticalSplitHeight({
            startHeight: dragAnchorRef.current.upperH,
            deltaY: dy,
            minUpper: 220,
            minLower: 150,
            availableHeight: totalBodyH
          });
          const nextTimelineH = Math.max(150, totalBodyH - nextUpper - 8);
          latestSplitRef.current.timelineH = nextTimelineH;
          setTimelineH(nextTimelineH);
        }}
        onDragEnd={() => {
          saveSplitNum('effectsV2TimelineHeight', latestSplitRef.current.timelineH);
        }}
        onReset={() => {
          setTimelineH(216);
          latestSplitRef.current.timelineH = 216;
          saveSplitNum('effectsV2TimelineHeight', 216);
        }}
      />

      {/* BOTTOM FULL-WIDTH MULTI-TRACK EDITING TIMELINE */}
      <div style={{ height: clampedTimelineH, flexShrink: 0, overflow: 'hidden' }}>
        <EffectsTimeline
          baseItem={baseItem}
          layers={layers}
          subtitleConfig={subtitleConfig}
          selectedSubtitleCueID={selectedSubtitleCueID}
          selectedLayerID={fx.selectedLayerID ?? null}
          copiedLayerName={effectsLayerClipboard?.name ?? null}
          shortcutPrefix={shortcutPrefix}
          selectedSegmentIdx={selectedSegmentIdx}
          playhead={effectsRuntime.playhead}
          isPlaying={effectsRuntime.isPlaying}
          smartDucking={fx.smartDucking}
          canUndo={Boolean(snapshot.canUndoEffects) && !snapshot.locked}
          canRedo={Boolean(snapshot.canRedoEffects) && !snapshot.locked}
          draggingEffect={draggingEffect}
          onUndo={() => void runStudioAction(() => window.dramacut.undoEffects())}
          onRedo={() => void runStudioAction(() => window.dramacut.redoEffects())}
          onSelectSegment={setSelectedSegmentIdx}
          onSeek={seekTo}
          onScrubStart={pauseIfPlaying}
          onSelectLayer={(lid) => {
            if (lid) {
              setInspectSubtitleMode(false);
              setSelectedSubtitleCueID(null);
            }
            void runStudioAction(() => window.dramacut.selectEffectsLayer(lid));
          }}
          onSelectSubtitleCue={(cid, shouldSeek) => {
            handleSelectSubtitleCue(cid, shouldSeek);
            setLeftTab('subtitles');
          }}
          onCommitSubtitleCueTiming={(cid, patch) => {
            if (!baseItem) return;
            void runStudioAction(() =>
              window.dramacut.updateEffectsSubtitleCue(baseItem.id, cid, patch)
            );
          }}
          onToggleSubtitleEnabled={(enabled) =>
            void runStudioAction(() => window.dramacut.updateEffectsSubtitleConfig({ enabled }))
          }
          onQuickAddSubtitle={() =>
            void handleAddSubtitleCue({ start: effectsRuntime.playhead, coverOriginal: false })
          }
          onQuickAddPatchSubtitle={() =>
            void handleAddSubtitleCue({ start: effectsRuntime.playhead, coverOriginal: true })
          }
          onCopyLayer={handleCopyLayer}
          onPasteLayer={handlePasteLayer}
          onDuplicateLayer={handleDuplicateLayer}
          onDuplicateLayerNewTrack={handleDuplicateLayerNewTrack}
          onDetachLayerToNewTrack={handleDetachLayerToNewTrack}
          onSplitLayer={handleSplitLayer}
          onCommitLayerTiming={commitLayerPatch}
          onToggleLayerVisible={(lid, nextVis) => commitLayerPatch(lid, { visible: nextVis })}
          onToggleLayerLocked={(lid, nextLock) =>
            void runStudioAction(() =>
              window.dramacut.updateEffectsLayer(lid, { locked: nextLock })
            )
          }
          onToggleTrackVisible={(tid, nextVis) =>
            void runStudioAction(() =>
              window.dramacut.updateEffectsTrack(tid, { visible: nextVis })
            )
          }
          onToggleTrackLocked={(tid, nextLock) =>
            void runStudioAction(() =>
              window.dramacut.updateEffectsTrack(tid, { locked: nextLock })
            )
          }
          onDeleteTrack={(tid) =>
            void runStudioAction(() => window.dramacut.deleteEffectsTrack(tid))
          }
          onReorderLayerZ={(lid, dir) =>
            void runStudioAction(() => window.dramacut.reorderEffectsLayerZ(lid, dir))
          }
          onDeleteLayer={(lid) =>
            void runStudioAction(() => window.dramacut.deleteEffectsLayer(lid))
          }
          onSplitMain={() => {
            if (!baseItem) return;
            void runStudioAction(() =>
              window.dramacut.splitEffectsVideoAt(baseItem.id, effectsRuntime.playhead)
            );
          }}
          onDeleteMainSegment={() => {
            if (!baseItem) return;
            void runStudioAction(() =>
              window.dramacut.deleteEffectsVideoSegment(baseItem.id, selectedSegmentIdx)
            );
          }}
          onToggleMainSegmentMute={() => {
            if (!baseItem) return;
            void runStudioAction(() =>
              window.dramacut.toggleEffectsVideoSegmentMute(baseItem.id, selectedSegmentIdx)
            );
          }}
          onSetMainSegmentSpeed={(segIdx, rate) => {
            if (!baseItem) return;
            void runStudioAction(() =>
              window.dramacut.setEffectsVideoSegmentSpeed(baseItem.id, segIdx, rate)
            );
          }}
          onTrimMainSegment={(segIdx, newStart, newEnd) => {
            if (!baseItem) return;
            void runStudioAction(() =>
              window.dramacut.trimEffectsVideoSegment(baseItem.id, segIdx, newStart, newEnd)
            );
          }}
          onResetMainCuts={() => {
            if (!baseItem) return;
            void runStudioAction(() => window.dramacut.resetEffectsVideoCuts(baseItem.id));
          }}
          onQuickAddMask={() =>
            void runStudioAction(() =>
              window.dramacut.addEffectsBuiltinLayer('mosaicMask', {
                startTime: effectsRuntime.playhead,
                scope: editScopeMode
              })
            )
          }
          onQuickAddText={() =>
            void runStudioAction(() => window.dramacut.addEffectsBuiltinLayer('text'))
          }
          onQuickAddBanner={() =>
            void runStudioAction(() =>
              window.dramacut.addEffectsBuiltinLayer('dynamicBanner', {
                startTime: effectsRuntime.playhead
              })
            )
          }
          onQuickAddAudio={() =>
            void runStudioAction(() =>
              window.dramacut.addEffectsBuiltinLayer('audio', {
                startTime: effectsRuntime.playhead,
                sfxSlot: '到账提示音'
              })
            )
          }
          onDropEffectOnTimeline={handleDropEffectOnTimeline}
        />
      </div>

      {/* MODALS */}
      {effectsModal === 'exportPicker' && (
        <EffectsExportPickerModal
          exports={project.exports}
          onClose={() => setEffectsModal(null)}
        />
      )}
      {effectsModal === 'importStitchCombo' && (
        <ImportStitchComboModal
          combinations={project.stitch.combinations}
          onClose={() => setEffectsModal(null)}
        />
      )}
      {effectsModal === 'quadCheck' && (
        <QuadCheckModal
          items={fx.items}
          layers={layers}
          playhead={effectsRuntime.playhead}
          onSelectVideo={(id) => {
            void runStudioAction(() => window.dramacut.selectEffectsItem(id));
            setEffectsModal(null);
          }}
          onClose={() => setEffectsModal(null)}
        />
      )}
      {effectsModal === 'batchExportV2' && (
        <BatchExportV2Modal
          items={fx.items}
          layers={layers}
          templates={sharedTemplates}
          stitchSlots={project.stitch.slots}
          allTags={allTags.filter((t) => t !== '全部' && t !== '已核验' && t !== '音效')}
          availableFonts={effectsFonts}
          subtitleConfig={subtitleConfig}
          onOpenFontManager={() => setEffectsModal('fontManager')}
          onClose={() => setEffectsModal(null)}
        />
      )}
      {effectsModal === 'sendToStitch' && (
        <SendToStitchModal
          items={fx.items}
          baseItem={baseItem}
          layers={layers}
          stitchSlots={project.stitch.slots}
          availableFonts={effectsFonts}
          subtitleConfig={subtitleConfig}
          onOpenFontManager={() => setEffectsModal('fontManager')}
          onClose={() => setEffectsModal(null)}
        />
      )}
      {effectsModal === 'fontManager' && (
        <EffectsFontManagerModal
          fonts={effectsFonts}
          fontsRootPath={effectsFontsRootPath}
          selectedTextLayer={selectedLayer?.kind === 'text' ? selectedLayer : null}
          usedFontMap={usedFontMap}
          onApplyFontToSelected={
            selectedLayer?.kind === 'text'
              ? (fontId, fontLabel) => {
                  commitLayerPatch(selectedLayer.id, { fontId, fontLabel });
                }
              : undefined
          }
          onClose={() => setEffectsModal(null)}
        />
      )}
      {missingFontConfirm && (
        <MissingFontExportConfirmModal
          missingFonts={missingFontConfirm.missingFonts}
          actionLabel={missingFontConfirm.actionLabel}
          onOpenFontManager={() => setEffectsModal('fontManager')}
          onProceedWithFallback={missingFontConfirm.onProceed}
          onClose={() => setMissingFontConfirm(null)}
        />
      )}
      {effectsModal === 'saveTemplateV2' && (
        <SaveTemplateV2Modal onClose={() => setEffectsModal(null)} />
      )}
      {effectsModal === 'tagPresets' && (
        <TagPresetsModal
          presets={poolMeta.tagPresets}
          tagCatalog={poolTagCatalog}
          extraTags={allTags.filter((t) => t !== '全部' && t !== '已核验' && t !== '音效')}
          onClose={() => setEffectsModal(null)}
        />
      )}
      {tagEditorTarget && (
        <SingleAssetTagModal
          assetKey={tagEditorTarget.assetKey}
          fileName={tagEditorTarget.fileName}
          currentTags={tagEditorTarget.currentTags}
          verified={Boolean(poolMeta.verifiedAssets[tagEditorTarget.assetKey])}
          poolMeta={poolMeta}
          onOpenTagManager={() => setShowPoolTagManager(true)}
          onClose={() => setTagEditorTarget(null)}
        />
      )}
      {showPoolTagManager && (
        <TagCatalogManagerModal
          poolMeta={poolMeta}
          tagUsageCounts={poolTagUsageCounts}
          onClose={() => setShowPoolTagManager(false)}
        />
      )}
    </div>
  );
};

// ============================================================================
// Effects 2.0 Modals
// ============================================================================

const EffectsExportPickerModal: React.FC<{ exports: ExportRecord[]; onClose: () => void }> = ({
  exports,
  onClose
}) => {
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [submitting, onClose]);

  const selected = exports.filter((e) => picked[e.id]);
  return (
    <div className="dc-modal-backdrop" onClick={() => { if (!submitting) onClose(); }}>
      <div className="dc-modal" onClick={(e) => e.stopPropagation()} style={{ width: 460, padding: 16, gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 14 }}>从本剧导出成品导入待处理视频池</strong>
          <button disabled={submitting} onClick={onClose}><X size={16} /></button>
        </div>
        <div style={{ maxHeight: 280, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
          {exports.map((ex) => (
            <label
              key={ex.id}
              style={{
                padding: '7px 9px',
                borderRadius: 7,
                background: 'var(--card)',
                border: '1px solid var(--border)',
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                cursor: 'pointer'
              }}
            >
              <input
                type="checkbox"
                checked={Boolean(picked[ex.id])}
                onChange={(e) => setPicked((p) => ({ ...p, [ex.id]: e.target.checked }))}
              />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="truncate" style={{ fontSize: 12, fontWeight: 600 }}>{ex.title}</div>
                <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                  {clock(ex.duration)} · {ex.width}×{ex.height}
                </div>
              </div>
            </label>
          ))}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button className="dc-btn" disabled={submitting} onClick={onClose}>取消</button>
          <button
            className="dc-btn dc-btn-primary"
            disabled={submitting || selected.length === 0}
            onClick={async () => {
              if (submitting) return;
              setSubmitting(true);
              try {
                const snap = await runStudioAction(() =>
                  window.dramacut.importExportsToEffects(selected, false)
                );
                if (snap) onClose();
              } finally {
                setSubmitting(false);
              }
            }}
          >
            导入 ({selected.length})
          </button>
        </div>
      </div>
    </div>
  );
};

const ImportStitchComboModal: React.FC<{
  combinations: Array<{ id: string; index: number; segments: Array<{ slotName: string }> }>;
  onClose: () => void;
}> = ({ combinations, onClose }) => {
  const [busyID, setBusyID] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && busyID === null) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busyID, onClose]);

  return (
    <div className="dc-modal-backdrop" onClick={() => { if (busyID === null) onClose(); }}>
      <div className="dc-modal" onClick={(e) => e.stopPropagation()} style={{ width: 480, padding: 16, gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 14 }}>从拼接台导入多段组合（保留槽位边界）</strong>
          <button disabled={busyID !== null} onClick={onClose}><X size={16} /></button>
        </div>
        <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
          导入后特效台时间轴将自动标记各槽位起止时间，绑定指定槽位的特效将从该槽位开头计时。
        </div>
        <div style={{ maxHeight: 280, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
          {combinations.map((c) => (
            <div
              key={c.id}
              style={{
                padding: '8px 10px',
                borderRadius: 7,
                background: 'var(--card)',
                border: '1px solid var(--border)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 12, fontWeight: 600 }}>组合 #{c.index}</div>
                <div className="truncate" style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                  {c.segments.map((s) => s.slotName).join(' → ')}
                </div>
              </div>
              <button
                className="dc-btn dc-btn-primary dc-btn-xs"
                disabled={busyID !== null}
                onClick={async () => {
                  if (busyID !== null) return;
                  setBusyID(c.id);
                  try {
                    const snap = await runStudioAction(() =>
                      window.dramacut.importStitchComboToEffects(c.id)
                    );
                    if (snap) onClose();
                  } finally {
                    setBusyID(null);
                  }
                }}
              >
                {busyID === c.id ? '生成中…' : '导入'}
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

const QuadCheckModal: React.FC<{
  items: EffectsVideoItem[];
  layers: EffectsLayer[];
  playhead: number;
  onSelectVideo: (id: string) => void;
  onClose: () => void;
}> = ({ items, layers, playhead, onSelectVideo, onClose }) => {
  const [page, setPage] = useState(0);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const pageCount = Math.max(1, Math.ceil(items.length / 4));
  const safePage = Math.min(page, pageCount - 1);
  const sample = items.slice(safePage * 4, safePage * 4 + 4);
  return (
    <div className="dc-modal-backdrop" onClick={onClose}>
      <div className="dc-modal" onClick={(e) => e.stopPropagation()} style={{ width: 820, padding: 16, gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <strong style={{ fontSize: 14 }}>套用前 · 四联画布快检（排查字幕/人物遮挡）</strong>
            <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
              点击任意视频画面立即切换到该条进行单独微调或框选打码（共 {items.length} 条）
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {pageCount > 1 && (
              <>
                <button
                  className="dc-btn dc-btn-xs"
                  disabled={safePage === 0}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                >
                  上一组
                </button>
                <span className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                  {safePage + 1}/{pageCount}
                </span>
                <button
                  className="dc-btn dc-btn-xs"
                  disabled={safePage >= pageCount - 1}
                  onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
                >
                  下一组
                </button>
              </>
            )}
            <button onClick={onClose}><X size={16} /></button>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 10 }}>
          {sample.map((item) => {
            const effDur = getEffectiveVideoDuration(item);
            const itemSegs = getEffectiveVideoSegments(item);
            const hasOv = Boolean(item.layerOverrides && Object.keys(item.layerOverrides).length > 0);
            const checkT = Math.min(effDur * 0.4, Math.max(0.5, playhead));
            const mappedSourceT = timelineToSourceTime(itemSegs, checkT).sourceTime;
            const activeVisuals = layers
              .filter((l) => l.kind !== 'audio' && isLayerVisibleOnVideo(l, item))
              .map((l) => getEffectiveLayerForVideo(l, item))
              .sort((a, b) => a.zIndex - b.zIndex)
              .flatMap((l) => {
                if (!l.visible) return [];
                const rng = resolveLayerTimeRange(l, item);
                if (rng.outOfBounds || checkT < rng.start || checkT > rng.end) return [];
                const anim = evaluateLayerTransformAtTime(l, rng, checkT);
                return [{ ...l, ...anim }];
              });

            return (
              <div
                key={item.id}
                onClick={() => onSelectVideo(item.id)}
                style={{
                  borderRadius: 8,
                  background: 'var(--card)',
                  border: '1px solid var(--border)',
                  padding: 8,
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6
                }}
              >
                <div
                  style={{
                    position: 'relative',
                    aspectRatio: '9 / 16',
                    borderRadius: 6,
                    overflow: 'hidden',
                    background: '#05070B',
                    border: '1px solid var(--border)'
                  }}
                >
                  <video
                    src={toMediaURL(item.path)}
                    muted
                    preload="metadata"
                    onLoadedMetadata={(e) => {
                      try {
                        e.currentTarget.currentTime = Math.max(
                          0,
                          Math.min(Math.max(0, item.duration - 0.05), mappedSourceT)
                        );
                      } catch {
                        // ignore
                      }
                    }}
                    style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                  />
                  {activeVisuals.map((l) => (
                    <div
                      key={l.id}
                      style={{
                        position: 'absolute',
                        left: `${l.x}%`,
                        top: `${l.y}%`,
                        width: `${Math.min(96, l.width * l.scale)}%`,
                        height: `${Math.min(96, l.height * l.scale)}%`,
                        transform: 'translate(-50%, -50%)',
                        opacity: Math.max(0, Math.min(1, l.opacity ?? 1)),
                        borderRadius: 4,
                        border: '1px dashed var(--accent)',
                        background:
                          l.kind === 'mosaicMask'
                            ? 'rgba(168, 85, 247, 0.55)'
                            : l.kind === 'dynamicBanner'
                              ? 'rgba(18, 24, 38, 0.88)'
                              : l.kind === 'text'
                                ? 'rgba(0, 0, 0, 0.62)'
                                : 'rgba(245, 158, 11, 0.22)',
                        color: '#fff',
                        fontSize: 9,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        textAlign: 'center',
                        padding: 2,
                        overflow: 'hidden'
                      }}
                    >
                      {l.kind === 'dynamicBanner'
                        ? `${l.bannerAppName} ${l.bannerAmountText}`
                        : l.kind === 'text'
                          ? (l.text ?? '免责声明').slice(0, 14)
                          : l.name}
                    </div>
                  ))}
                </div>
                <div className="truncate" style={{ fontSize: 11.5, fontWeight: 500 }}>
                  {item.name}
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: 'var(--text-tertiary)' }}>
                  <span className="mono">{clock(effDur)}</span>
                  <span style={{ color: hasOv ? 'var(--warning)' : 'var(--accent)' }}>
                    {hasOv ? '已单独微调' : '模板同步'}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

const BatchExportV2Modal: React.FC<{
  items: EffectsVideoItem[];
  layers: EffectsLayer[];
  templates: Array<{ id: string; name: string; layers: EffectsLayer[]; subtitleConfig?: EffectsSubtitleConfig }>;
  stitchSlots: Array<{ id: string; name: string }>;
  allTags: string[];
  availableFonts: EffectsFontItem[];
  subtitleConfig: EffectsSubtitleConfig;
  onOpenFontManager: () => void;
  onClose: () => void;
}> = ({
  items,
  layers,
  templates,
  stitchSlots,
  allTags,
  availableFonts,
  subtitleConfig,
  onOpenFontManager,
  onClose
}) => {
  const snapshot = useStudioStore((s) => s.snapshot);
  const project = getCurrentProject(snapshot);
  const checked = items.filter((i) => i.selectedForBatch);
  const targets = checked.length > 0 ? checked : items;

  const [sendToSlotID, setSendToSlotID] = useState<string>('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [pickedTemplateIDs, setPickedTemplateIDs] = useState<Record<string, boolean>>({});
  const [rotByLayer, setRotByLayer] = useState<Record<string, string>>({});
  const [customParentDir, setCustomParentDir] = useState('');
  const [customBatchName, setCustomBatchName] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [submitting, onClose]);

  const selectedTemplates = templates.filter((t) => pickedTemplateIDs[t.id]);
  const mediaLayers = layers.filter((l) => l.kind === 'media' && l.scope === 'template');
  const totalOutputs = targets.length * Math.max(1, selectedTemplates.length);

  const exportRoot =
    snapshot?.displaySettings.exportFolderPath || snapshot?.defaultExportFolderPath || '';
  const projectName = project?.name || '未命名项目';
  const activeTplName = project?.effects.activeTemplateName ?? null;
  const defaultParentDir = getModuleExportDirPreview(exportRoot, projectName, 'effects');
  const activeParentDir = customParentDir.trim() || defaultParentDir;
  const defaultBatchName = buildEffectsBatchFolderName({
    templateNames:
      selectedTemplates.length > 0
        ? selectedTemplates.map((t) => t.name)
        : activeTplName
          ? [activeTplName]
          : [],
    outputCount: Math.max(1, totalOutputs),
    fallbackLabel: '多层特效'
  });
  const effectiveBatchName = sanitizeNameSegment(
    customBatchName.trim() || defaultBatchName,
    64,
    defaultBatchName
  );
  const previewFolderPath = joinDisplayPath(activeParentDir, effectiveBatchName);
  const firstSampleFile =
    targets.length > 0
      ? `${buildEffectsExportStem({
          projectName,
          baseVideoName: targets[0].name,
          templateName: selectedTemplates[0]?.name ?? activeTplName,
          durationSeconds: getEffectiveVideoDuration(targets[0]),
          batchIndex: 1,
          includeProjectName: Boolean(snapshot?.displaySettings.includeProjectNameInExport)
        })}.mp4`
      : '';

  const missingFonts = useMemo(() => {
    const targetIDs = targets.map((t) => t.id);
    if (selectedTemplates.length === 0) {
      return findMissingFontsInLayers(layers, items, availableFonts, targetIDs, subtitleConfig);
    }
    const mergedMap = new Map<string, MissingFontReference>();
    for (const tpl of selectedTemplates) {
      const checkLayers = [
        ...tpl.layers,
        ...layers.filter((l) => l.scope === 'videoOnly')
      ];
      const tplMissing = findMissingFontsInLayers(
        checkLayers,
        items,
        availableFonts,
        targetIDs,
        tpl.subtitleConfig ?? subtitleConfig
      );
      for (const mf of tplMissing) {
        const existing = mergedMap.get(mf.fontId);
        if (!existing) {
          mergedMap.set(mf.fontId, { ...mf, layerNames: [...mf.layerNames] });
        } else {
          for (const ln of mf.layerNames) {
            if (!existing.layerNames.includes(ln)) existing.layerNames.push(ln);
          }
        }
      }
    }
    return Array.from(mergedMap.values());
  }, [selectedTemplates, layers, items, availableFonts, targets, subtitleConfig]);

  return (
    <div className="dc-modal-backdrop" onClick={() => { if (!submitting) onClose(); }}>
      <div className="dc-modal" onClick={(e) => e.stopPropagation()} style={{ width: 500, padding: 16, gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 14 }}>批量统一套用多层特效导出</strong>
          <button disabled={submitting} onClick={onClose}><X size={16} /></button>
        </div>

        <div style={{ padding: 10, borderRadius: 8, background: 'var(--card)', border: '1px solid var(--border)', fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div>
            将为 <strong>{targets.length} 条视频</strong> 统一应用当前 <strong>{layers.filter((l) => l.visible).length} 层特效</strong>，预计输出 <strong>{totalOutputs} 条成片</strong>。
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
            • 已单独微调位置/打码或裁剪主轨的视频，会自动保留各自专属微调与剪辑结果。
          </div>
        </div>

        {missingFonts.length > 0 && (
          <div
            style={{
              padding: 10,
              borderRadius: 8,
              background: 'color-mix(in srgb, var(--warning) 12%, var(--card))',
              border: '1px solid var(--warning)',
              display: 'flex',
              flexDirection: 'column',
              gap: 6
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: 'var(--warning)' }}>
              <AlertTriangle size={14} />
              检测到 {missingFonts.length} 款字体缺失，导出将回退为系统默认字体
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
              {missingFonts.map((m) => `「${m.fontLabel}」（${m.layerNames.join('、')}）`).join('；')}
            </div>
            <div>
              <button
                type="button"
                className="dc-btn dc-btn-xs dc-btn-primary"
                onClick={onOpenFontManager}
              >
                去字体库补导字体
              </button>
            </div>
          </div>
        )}

        {stitchSlots.length > 0 && (
          <label style={{ fontSize: 11.5, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span>导出完成后自动送入「拼接台」槽位（可选）</span>
            <select
              className="dc-select"
              value={sendToSlotID}
              onChange={(e) => setSendToSlotID(e.target.value)}
            >
              <option value="">仅导出到文件夹，不送入拼接台</option>
              {stitchSlots.map((sl) => (
                <option key={sl.id} value={sl.id}>
                  自动送入拼接台槽位：{sl.name}
                </option>
              ))}
            </select>
          </label>
        )}

        {/* Advanced Fission & Tag Pool Rotation */}
        <div style={{ borderRadius: 8, border: '1px solid var(--border)', overflow: 'hidden' }}>
          <button
            onClick={() => setShowAdvanced((v) => !v)}
            style={{
              width: '100%',
              padding: '8px 10px',
              background: 'var(--card)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              fontSize: 11.5,
              fontWeight: 600,
              color: 'var(--accent)'
            }}
          >
            <span>进阶裂变选项（标签池素材轮换 / 多模板交叉裂变）</span>
            <span>{showAdvanced ? '收起 ▲' : '展开 ▼'}</span>
          </button>

          {showAdvanced && (
            <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 10, background: 'var(--surface)' }}>
              {mediaLayers.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <div style={{ fontSize: 11, fontWeight: 600 }}>单层按标签池轮换素材（防素材同质化）</div>
                  {mediaLayers.map((ml) => (
                    <div key={ml.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <span className="truncate" style={{ fontSize: 11 }}>{ml.name}</span>
                      <select
                        className="dc-select"
                        style={{ fontSize: 11, padding: '3px 6px' }}
                        value={rotByLayer[ml.id] ?? ''}
                        onChange={(e) =>
                          setRotByLayer((prev) => ({ ...prev, [ml.id]: e.target.value }))
                        }
                      >
                        <option value="">固定使用当前素材</option>
                        {allTags.map((tg) => (
                          <option key={tg} value={tg}>
                            从 #{tg} 标签池轮换抽素材
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              )}

              {templates.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <div style={{ fontSize: 11, fontWeight: 600 }}>勾选多套模板批量裂变（不勾选则仅用当前画布模板）</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 110, overflowY: 'auto' }}>
                    {templates.map((t) => (
                      <label key={t.id} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11 }}>
                        <input
                          type="checkbox"
                          checked={Boolean(pickedTemplateIDs[t.id])}
                          onChange={(e) =>
                            setPickedTemplateIDs((p) => ({ ...p, [t.id]: e.target.checked }))
                          }
                        />
                        {t.name}（{t.layers.length} 层）
                      </label>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Export Destination & Batch Folder Preview */}
        <div
          style={{
            padding: 10,
            borderRadius: 8,
            background: 'var(--card)',
            border: '1px solid var(--border)',
            display: 'flex',
            flexDirection: 'column',
            gap: 7
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span style={{ fontSize: 11.5, fontWeight: 600 }}>导出位置与批次目录</span>
            <div style={{ display: 'flex', gap: 4 }}>
              <button
                className="dc-btn dc-btn-xs"
                onClick={async () => {
                  try {
                    const picked = await window.dramacut.pickFilesOrFolders({
                      title: '选择本次特效批量导出父目录',
                      multiple: false,
                      directories: true
                    });
                    if (picked[0]) setCustomParentDir(picked[0]);
                  } catch (err) {
                    const errSnap = await window.dramacut
                      .setStatusMessage(formatIPCError(err))
                      .catch(() => null);
                    if (errSnap) useStudioStore.getState().setSnapshot(errSnap);
                  }
                }}
              >
                <FolderOpen size={11} />
                换目录…
              </button>
              {customParentDir && (
                <button
                  className="dc-btn dc-btn-xs"
                  onClick={() => setCustomParentDir('')}
                >
                  恢复默认
                </button>
              )}
            </div>
          </div>

          <input
            className="dc-input"
            style={{ fontSize: 11.5 }}
            placeholder={`批次文件夹名（默认：${defaultBatchName}）`}
            value={customBatchName}
            onChange={(e) => setCustomBatchName(e.target.value)}
          />

          <div
            className="mono"
            style={{
              fontSize: 10.5,
              color: 'var(--text-tertiary)',
              lineHeight: 1.45,
              wordBreak: 'break-all'
            }}
          >
            <div>保存至：{previewFolderPath}</div>
            {firstSampleFile && <div>首条示例：{firstSampleFile}</div>}
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button className="dc-btn" disabled={submitting} onClick={onClose}>取消</button>
          <button
            className="dc-btn dc-btn-primary"
            disabled={submitting || targets.length === 0}
            onClick={async () => {
              if (submitting) return;
              setSubmitting(true);
              try {
                const cleanedRot: Record<string, string> = {};
                for (const [k, v] of Object.entries(rotByLayer)) {
                  if (v) cleanedRot[k] = v;
                }
                const snap = await runStudioAction(() =>
                  window.dramacut.enqueueEffectsV2Batch({
                    itemIDs: targets.map((i) => i.id),
                    autoSendToStitchSlotID: sendToSlotID || null,
                    templateIDs: selectedTemplates.map((t) => t.id),
                    tagRotationByLayerID: cleanedRot,
                    customParentDir: customParentDir.trim() || null,
                    batchName: customBatchName.trim() || null
                  })
                );
                if (snap) onClose();
              } finally {
                setSubmitting(false);
              }
            }}
          >
            加入导出队列 ({totalOutputs} 条){missingFonts.length > 0 ? ' · 按默认字体' : ''}
          </button>
        </div>
      </div>
    </div>
  );
};

const SendToStitchModal: React.FC<{
  items: EffectsVideoItem[];
  baseItem: EffectsVideoItem | null;
  layers: EffectsLayer[];
  stitchSlots: Array<{ id: string; name: string }>;
  availableFonts: EffectsFontItem[];
  subtitleConfig: EffectsSubtitleConfig;
  onOpenFontManager: () => void;
  onClose: () => void;
}> = ({
  items,
  baseItem,
  layers,
  stitchSlots,
  availableFonts,
  subtitleConfig,
  onOpenFontManager,
  onClose
}) => {
  const checked = items.filter((i) => i.selectedForBatch);
  const [slotID, setSlotID] = useState(stitchSlots[0]?.id ?? '');
  const [mode, setMode] = useState<'single' | 'batch'>(checked.length > 1 ? 'batch' : 'single');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [submitting, onClose]);

  const missingFonts = useMemo(() => {
    const targetIDs =
      mode === 'single' && baseItem
        ? [baseItem.id]
        : (checked.length > 0 ? checked : items).map((i) => i.id);
    return findMissingFontsInLayers(layers, items, availableFonts, targetIDs, subtitleConfig);
  }, [mode, baseItem, checked, items, layers, availableFonts, subtitleConfig]);

  return (
    <div className="dc-modal-backdrop" onClick={() => { if (!submitting) onClose(); }}>
      <div className="dc-modal" onClick={(e) => e.stopPropagation()} style={{ width: 420, padding: 16, gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 14 }}>导出并一键送入拼接台槽位</strong>
          <button disabled={submitting} onClick={onClose}><X size={16} /></button>
        </div>

        <div style={{ display: 'flex', gap: 6 }}>
          <button
            className={`dc-btn dc-btn-xs ${mode === 'single' ? 'dc-btn-primary' : ''}`}
            style={{ flex: 1 }}
            disabled={!baseItem}
            onClick={() => setMode('single')}
          >
            仅当前视频 (1 条)
          </button>
          <button
            className={`dc-btn dc-btn-xs ${mode === 'batch' ? 'dc-btn-primary' : ''}`}
            style={{ flex: 1 }}
            onClick={() => setMode('batch')}
          >
            全部已勾选 ({checked.length > 0 ? checked.length : items.length} 条)
          </button>
        </div>

        {missingFonts.length > 0 && (
          <div
            style={{
              padding: 9,
              borderRadius: 8,
              background: 'color-mix(in srgb, var(--warning) 12%, var(--card))',
              border: '1px solid var(--warning)',
              display: 'flex',
              flexDirection: 'column',
              gap: 5
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11.5, fontWeight: 600, color: 'var(--warning)' }}>
              <AlertTriangle size={13} />
              缺失字体（{missingFonts.map((m) => m.fontLabel).join('、')}）将回退默认字体
            </div>
            <div>
              <button
                type="button"
                className="dc-btn dc-btn-xs dc-btn-primary"
                onClick={onOpenFontManager}
              >
                先去补导字体
              </button>
            </div>
          </div>
        )}

        <label style={{ fontSize: 11.5, display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span>目标拼接台槽位</span>
          <select className="dc-select" value={slotID} onChange={(e) => setSlotID(e.target.value)}>
            {stitchSlots.map((sl) => (
              <option key={sl.id} value={sl.id}>
                {sl.name}
              </option>
            ))}
          </select>
        </label>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button className="dc-btn" disabled={submitting} onClick={onClose}>取消</button>
          <button
            className="dc-btn dc-btn-primary"
            disabled={submitting || !slotID}
            onClick={async () => {
              if (submitting) return;
              setSubmitting(true);
              try {
                let snap = null;
                if (mode === 'single' && baseItem) {
                  snap = await runStudioAction(() =>
                    window.dramacut.exportEffectsV2Single({ autoSendToStitchSlotID: slotID })
                  );
                } else {
                  const targets = checked.length > 0 ? checked : items;
                  snap = await runStudioAction(() =>
                    window.dramacut.enqueueEffectsV2Batch({
                      itemIDs: targets.map((i) => i.id),
                      autoSendToStitchSlotID: slotID
                    })
                  );
                }
                if (snap) onClose();
              } finally {
                setSubmitting(false);
              }
            }}
          >
            渲染并送入槽位
          </button>
        </div>
      </div>
    </div>
  );
};

const SaveTemplateV2Modal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [name, setName] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [submitting, onClose]);

  const submit = async () => {
    if (submitting || !name.trim()) return;
    setSubmitting(true);
    try {
      const snap = await runStudioAction(() =>
        window.dramacut.saveEffectsMultiLayerTemplate(name.trim())
      );
      if (snap) onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="dc-modal-backdrop" onClick={() => { if (!submitting) onClose(); }}>
      <div className="dc-modal" onClick={(e) => e.stopPropagation()} style={{ width: 390, padding: 16, gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 14 }}>保存为跨项目多层特效模板</strong>
          <button disabled={submitting} onClick={onClose}><X size={16} /></button>
        </div>
        <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
          将保存所有「全局模板」作用域图层的位置、时间策略、槽位绑定与混音参数，跨剧项目随时一键复用。
        </div>
        <input
          className="dc-input"
          autoFocus
          placeholder="例如：美区 PayPal 到账+金币雨+底部免责"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) void submit();
          }}
        />
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button className="dc-btn" disabled={submitting} onClick={onClose}>取消</button>
          <button
            className="dc-btn dc-btn-primary"
            disabled={submitting || !name.trim()}
            onClick={() => void submit()}
          >
            保存模板
          </button>
        </div>
      </div>
    </div>
  );
};

const TagPresetsModal: React.FC<{
  presets: Record<string, EffectsTagDefaultPreset>;
  tagCatalog: EffectsTagDef[];
  extraTags: string[];
  onClose: () => void;
}> = ({ presets, tagCatalog, extraTags, onClose }) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const keys = Array.from(
    new Set([
      ...Object.keys(presets),
      ...extraTags
    ])
  );
  const merged: Record<string, EffectsTagDefaultPreset> = {};
  for (const tag of keys) {
    merged[tag] = presets[tag] ?? resolvePresetForTags([tag], presets, tagCatalog);
  }

  return (
    <div className="dc-modal-backdrop" onClick={onClose}>
      <div className="dc-modal" onClick={(e) => e.stopPropagation()} style={{ width: 520, padding: 16, gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 14 }}>分类/标签默认落点位置配置</strong>
          <button onClick={onClose}><X size={16} /></button>
        </div>
        <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
          从特效池点选带该标签的特效时，系统将自动落到此处设定的固定位置。
        </div>
        <div style={{ maxHeight: 320, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
          {keys.map((tag) => {
            const p = merged[tag];
            return (
              <div
                key={tag}
                style={{
                  padding: '7px 10px',
                  borderRadius: 7,
                  background: 'var(--card)',
                  border: '1px solid var(--border)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8
                }}
              >
                <span style={{ fontSize: 12, fontWeight: 600 }}>#{tag}</span>
                <div style={{ display: 'flex', gap: 4 }}>
                  {(
                    [
                      ['top', '顶部'],
                      ['center', '居中'],
                      ['bottom', '底部']
                    ] as const
                  ).map(([anc, lbl]) => (
                    <button
                      key={anc}
                      className={`dc-btn dc-btn-xs ${p.anchor === anc ? 'dc-btn-primary' : ''}`}
                      onClick={() => {
                        const pos = getAnchorPositionPatch(anc);
                        void runStudioAction(() =>
                          window.dramacut.updateEffectsTagDefaultPreset(tag, {
                            ...p,
                            anchor: pos.anchor,
                            x: pos.x,
                            y: pos.y
                          })
                        );
                      }}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button className="dc-btn dc-btn-primary" onClick={onClose}>完成</button>
        </div>
      </div>
    </div>
  );
};
