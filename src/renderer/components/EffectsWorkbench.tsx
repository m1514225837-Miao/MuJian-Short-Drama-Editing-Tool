import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ModalBackdrop } from './ModalBackdrop';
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
  GripVertical,
  Layers,
  Music,
  Package,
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
  isComposingEvent,
  isEditableKeyboardTarget,
  isPrimaryMod,
  matchPhysicalKey
} from '@shared/shortcuts';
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
  defaultEffectsSubtitleConfig,
  effectsPoolAssetKey,
  evaluateLayerTransformAtTime,
  findLayerKeyframeNear,
  findMissingFontsInLayers,
  formatPlaybackRate,
  getAnchorPositionPatch,
  getEffectiveLayerForVideo,
  getEffectiveVideoDuration,
  getEffectiveVideoSegments,
  getLayerAnchorPositionPatch,
  hasCustomVideoCuts,
  isLayerVisibleOnVideo,
  measureTextLayerLayout,
  normalizeEffectsPoolMeta,
  normalizeEffectsSubtitleConfig,
  normalizePlaybackRate,
  removeLayerKeyframeNear,
  resolveAssetTags,
  resolveLayerTimeRange,
  resolvePresetForTags,
  sortLayerKeyframes,
  upsertLayerKeyframe
} from '@shared/effects-v2';
import { matchesMediaSearch } from '@shared/media-search';
import { formatIPCError, getCurrentProject, runStudioAction, useStudioStore } from '../store/useStudioStore';
import { useVirtualGrid } from '../hooks/useVirtualWindow';
import {
  HorizontalSplitHandle,
  VerticalSplitHandle,
  clearSplitNum,
  hasSavedSplitNum,
  loadSplitNum,
  saveSplitNum,
  useElementSize
} from './SplitHandles';
import { EffectsStage, type EffectsStageProps } from './EffectsStage';
import { EffectsTimeline, type EffectsTimelineProps } from './EffectsTimeline';
import {
  HighlightedText,
  MediaCover,
  getCachedMediaThumbMeta,
  subscribeMediaThumbCache
} from './MediaCover';
import { SingleAssetTagModal, TagCatalogManagerModal } from './TagManagerModal';
import { BatchExportV2Modal } from './EffectsBatchExportModal';
import { TemplateBundleModal } from './TemplateBundleModal';
import {
  EffectsFontManagerModal,
  EffectsTextInspectorPanel,
  MissingFontExportConfirmModal
} from './EffectsFontComponents';
import {
  EffectsSubtitleInspectorPanel,
  EffectsSubtitleLeftPanel,
  type EffectsSubtitleLeftPanelProps
} from './EffectsSubtitlePanel';
import { ImeInput } from './ImeFields';

type LeftTab = 'pool' | 'videos' | 'subtitles' | 'templates';

const NINE_GRID_ANCHORS: Array<{ id: Exclude<EffectsAnchorPreset, 'custom'>; label: string }> = [
  { id: 'tl', label: '左上（贴顶靠左）' },
  { id: 'tc', label: '顶中（贴顶居中）' },
  { id: 'tr', label: '右上（贴顶靠右）' },
  { id: 'ml', label: '左中（靠左居中）' },
  { id: 'mc', label: '正中（画面居中）' },
  { id: 'mr', label: '右中（靠右居中）' },
  { id: 'bl', label: '左下（贴底靠左）' },
  { id: 'bc', label: '底中（贴底居中）' },
  { id: 'br', label: '右下（贴底靠右）' }
];

const EFFECTS_LEFT_SPLIT_KEY = 'effectsV2LeftWidthV2';
const EFFECTS_RIGHT_SPLIT_KEY = 'effectsV2RightWidthV2';
const EFFECTS_MIN_LEFT_W = 300;
const EFFECTS_MIN_RIGHT_W = 320;
const EFFECTS_MIN_CENTER_W = 296;

let sharedTextMeasureCtx: CanvasRenderingContext2D | null = null;
function getSharedTextMeasureCtx(): CanvasRenderingContext2D | null {
  if (sharedTextMeasureCtx) return sharedTextMeasureCtx;
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 540;
  c.height = 960;
  sharedTextMeasureCtx = c.getContext('2d');
  return sharedTextMeasureCtx;
}

/**
 * Unified eligibility check shared by toolbar 「存模板」 buttons, SaveTemplateV2Modal,
 * and backend `saveEffectsMultiLayerTemplate` (QA-P3-08).
 */
export function canSaveMultiLayerTemplate(
  layers: EffectsLayer[],
  subtitleConfig?: EffectsSubtitleConfig | null
): boolean {
  const hasTemplateLayer = layers.some((l) => (l.scope ?? 'template') === 'template');
  if (hasTemplateLayer) return true;
  if (layers.length > 0 || !subtitleConfig) return false;
  return (
    JSON.stringify(normalizeEffectsSubtitleConfig(subtitleConfig)) !==
    JSON.stringify(defaultEffectsSubtitleConfig())
  );
}

interface ScrubNumberPillProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  inputStep?: number;
  precision?: number;
  trimTrailingZero?: boolean;
  unit?: string;
  title?: string;
  onChange: (next: number) => void;
}

const ScrubNumberPill: React.FC<ScrubNumberPillProps> = ({
  label,
  value,
  min,
  max,
  step = 1,
  inputStep,
  precision = 0,
  trimTrailingZero = false,
  unit = '',
  title,
  onChange
}) => {
  const formatVal = useCallback(
    (v: number) => {
      if (precision <= 0) return String(Math.round(v));
      const fixed = Number(v.toFixed(precision));
      return trimTrailingZero ? String(fixed) : fixed.toFixed(precision);
    },
    [precision, trimTrailingZero]
  );

  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState(() => formatVal(value));
  const dragRef = useRef<{ startX: number; startVal: number } | null>(null);
  const skipBlurCommitRef = useRef(false);

  useEffect(() => {
    if (!focused) {
      setDraft(formatVal(value));
    }
  }, [value, focused, formatVal]);

  const clampAndRound = useCallback(
    (raw: number) => {
      const clamped = Math.max(min, Math.min(max, raw));
      return precision > 0 ? Number(clamped.toFixed(precision)) : Math.round(clamped);
    },
    [min, max, precision]
  );

  const commitDraft = useCallback(() => {
    const trimmed = draft.trim();
    if (trimmed === '' || trimmed === formatVal(value)) {
      setDraft(formatVal(value));
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      setDraft(formatVal(value));
      return;
    }
    const next = clampAndRound(parsed);
    setDraft(formatVal(next));
    if (Math.abs(next - value) > 1e-6) {
      onChange(next);
    }
  }, [draft, formatVal, value, clampAndRound, onChange]);

  return (
    <label className="dc-fx-num-pill" title={title ?? `${label}（可左右拖动标签微调，或直接输入数值）`}>
      <span
        className="dc-fx-num-lbl"
        onPointerDown={(e) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          dragRef.current = { startX: e.clientX, startVal: value };
        }}
        onPointerMove={(e) => {
          if (!dragRef.current) return;
          const dx = e.clientX - dragRef.current.startX;
          const steps = Math.round(dx / 3);
          const next = clampAndRound(dragRef.current.startVal + steps * step);
          if (Math.abs(next - value) > 1e-6) {
            onChange(next);
          }
        }}
        onPointerUp={(e) => {
          if (dragRef.current) {
            e.currentTarget.releasePointerCapture(e.pointerId);
            dragRef.current = null;
          }
        }}
        onPointerCancel={() => {
          dragRef.current = null;
        }}
      >
        {label}
      </span>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2, minWidth: 0 }}>
        <input
          type="number"
          className="dc-fx-num-input mono"
          step={inputStep ?? step}
          min={min}
          max={max}
          value={draft}
          onFocus={(e) => {
            setFocused(true);
            e.currentTarget.select();
          }}
          onChange={(e) => {
            const rawStr = e.target.value;
            setDraft(rawStr);
            if (rawStr.trim() === '' || rawStr === '-' || rawStr.endsWith('.')) return;
            const parsed = Number(rawStr);
            if (Number.isFinite(parsed)) {
              const next = clampAndRound(parsed);
              if (Math.abs(next - value) > 1e-6) {
                onChange(next);
              }
            }
          }}
          onBlur={() => {
            setFocused(false);
            if (skipBlurCommitRef.current) {
              skipBlurCommitRef.current = false;
              return;
            }
            commitDraft();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              // Let blur perform the single commit (prevents duplicate Enter+blur onChange - BUG-028)
              e.currentTarget.blur();
            } else if (e.key === 'Escape') {
              skipBlurCommitRef.current = true;
              setDraft(formatVal(value));
              e.currentTarget.blur();
            }
          }}
        />
        {unit && <span className="dc-fx-num-unit mono">{unit}</span>}
      </span>
    </label>
  );
};

// Isolated 60 FPS playhead wrappers so EffectsWorkbench never re-renders on playback frames (BUG-049)
const EffectsStageWithPlayhead: React.FC<Omit<EffectsStageProps, 'playhead'>> = (props) => {
  const playhead = useStudioStore((s) => s.effectsRuntime.playhead);
  return <EffectsStage {...props} playhead={playhead} />;
};

const EffectsTimelineWithPlayhead: React.FC<Omit<EffectsTimelineProps, 'playhead'>> = (props) => {
  const playhead = useStudioStore((s) => s.effectsRuntime.playhead);
  return <EffectsTimeline {...props} playhead={playhead} />;
};

const EffectsSubtitleLeftPanelWithPlayhead: React.FC<Omit<EffectsSubtitleLeftPanelProps, 'playhead'>> = (props) => {
  const playhead = useStudioStore((s) => s.effectsRuntime.playhead);
  return <EffectsSubtitleLeftPanel {...props} playhead={playhead} />;
};

const EffectsKeyframeControlsBar: React.FC<{
  selectedLayer: EffectsLayer;
  rng: { start: number; end: number; duration: number; outOfBounds: boolean };
  onSeek: (t: number) => void;
  onCommitLayerPatch: (layerID: string, patch: EffectsLayerOverride) => void;
}> = React.memo(({ selectedLayer, rng, onSeek, onCommitLayerPatch }) => {
  const playhead = useStudioStore((s) => s.effectsRuntime.playhead);
  const localT = Math.max(
    0,
    Math.min(rng.duration, Number((playhead - rng.start).toFixed(2)))
  );
  const sortedKfs = sortLayerKeyframes(selectedLayer.keyframes);
  const activeKf = findLayerKeyframeNear(sortedKfs, localT, 0.12);
  const prevKf = [...sortedKfs].reverse().find((k) => k.time < localT - 0.12);
  const nextKf = sortedKfs.find((k) => k.time > localT + 0.12);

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
    onCommitLayerPatch(selectedLayer.id, { keyframes: nextList });
  };

  return (
    <div
      style={{
        paddingTop: 6,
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
            if (prevKf) onSeek(Number((rng.start + prevKf.time).toFixed(2)));
          }}
        >
          <ChevronLeft size={11} />
        </button>
        <button
          className={`dc-btn dc-btn-xs ${activeKf ? 'dc-btn-primary' : ''}`}
          style={{ flex: 1, maxWidth: 280 }}
          disabled={rng.outOfBounds}
          onClick={handleRecordKeyframe}
          title="在当前播放头记录位置/缩放/透明度关键帧"
        >
          <Diamond size={10} />
          {activeKf
            ? `更新当前帧 (${localT.toFixed(1)}s)`
            : `+ 当前帧打关键帧 (${localT.toFixed(1)}s)`}
        </button>
        <button
          className="dc-btn dc-btn-xs"
          disabled={!nextKf}
          title="跳到下一个关键帧"
          onClick={() => {
            if (nextKf) onSeek(Number((rng.start + nextKf.time).toFixed(2)));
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
              onCommitLayerPatch(selectedLayer.id, { keyframes: nextList });
            }}
          >
            删除当前关键帧
          </button>
          <button
            className="dc-btn dc-btn-xs dc-btn-danger"
            onClick={() => onCommitLayerPatch(selectedLayer.id, { keyframes: [] })}
          >
            清空全部关键帧
          </button>
        </div>
      )}

      <div style={{ fontSize: 10, color: 'var(--text-tertiary)', lineHeight: 1.4 }}>
        提示：打下第 1 个关键帧后，移动播放头再拖拽画布位置或隐私打码框，将自动生成跟随轨迹关键帧。
      </div>
    </div>
  );
});

export const EffectsWorkbench: React.FC = () => {
  const snapshot = useStudioStore((s) => s.snapshot);
  const systemPrefersDark = useStudioStore((s) => s.systemPrefersDark);
  // Subscribe only to coarse runtime flags so 60 FPS playhead ticks never re-render EffectsWorkbench (BUG-049)
  const effectsIsPlaying = useStudioStore((s) => s.effectsRuntime.isPlaying);
  const effectsCompareOriginal = useStudioStore((s) => s.effectsRuntime.compareOriginal);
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
  const auditionSeqRef = useRef(0);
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
  const [selectedSegmentIdx, setSelectedSegmentIdx] = useState(0);
  const [rippleSync, setRippleSync] = useState(false);
  const [shuttleSpeed, setShuttleSpeed] = useState<number>(0);
  const [showTemplateBundleModal, setShowTemplateBundleModal] = useState(false);
  const [seekSignal, setSeekSignal] = useState(0);
  const [draggingEffect, setDraggingEffect] = useState<EffectsDragPayload | null>(null);
  const [poolExternalHover, setPoolExternalHover] = useState(false);

  // Clear stuck external drop highlight on drag cancel / blur / Escape / pointer release (BUG-075)
  useEffect(() => {
    if (!poolExternalHover) return;
    const clear = () => setPoolExternalHover(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') clear();
    };
    const onMove = (e: MouseEvent) => {
      if (e.buttons === 0) clear();
    };
    window.addEventListener('dragend', clear);
    window.addEventListener('drop', clear);
    window.addEventListener('blur', clear);
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousemove', onMove);
    return () => {
      window.removeEventListener('dragend', clear);
      window.removeEventListener('drop', clear);
      window.removeEventListener('blur', clear);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousemove', onMove);
    };
  }, [poolExternalHover]);
  const [tagEditorTarget, setTagEditorTarget] = useState<{
    assetKey: string;
    fileName: string;
    currentTags: string[];
  } | null>(null);
  const [showPoolTagManager, setShowPoolTagManager] = useState(false);
  const [poolThumbRevision, setPoolThumbRevision] = useState(0);
  const [exportBusy, setExportBusy] = useState(false);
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
      auditionSeqRef.current += 1;
      if (auditionAudioRef.current) {
        try {
          auditionAudioRef.current.onended = null;
          auditionAudioRef.current.onerror = null;
          auditionAudioRef.current.pause();
          auditionAudioRef.current.removeAttribute('src');
          auditionAudioRef.current.load();
        } catch {
          // ignore
        }
        auditionAudioRef.current = null;
      }
      useStudioStore.getState().setEffectsRuntime({ isPlaying: false });
    };
  }, []);

  useEffect(() => {
    // Discard any pending 48ms throttled slider patches from the previous project so they can NEVER
    // fire after project switch and silently overwrite the newly selected project's config (CHAOS-09)
    if (layerPatchTimerRef.current !== null) {
      window.clearTimeout(layerPatchTimerRef.current);
      layerPatchTimerRef.current = null;
    }
    pendingLayerPatchRef.current = null;
    if (subtitlePatchTimerRef.current !== null) {
      window.clearTimeout(subtitlePatchTimerRef.current);
      subtitlePatchTimerRef.current = null;
    }
    pendingSubtitlePatchRef.current = null;
    if (v2SettingsPatchTimerRef.current !== null) {
      window.clearTimeout(v2SettingsPatchTimerRef.current);
      v2SettingsPatchTimerRef.current = null;
    }
    pendingV2SettingsPatchRef.current = null;
    setSelectedSubtitleCueID(null);
    setInspectSubtitleMode(false);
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
  // Unified timeline height cap shared by layout render & split drag (eliminates 82px deadzone - BUG-077)
  const maxTimelineH = Math.max(150, Math.min(totalBodyH - 228, Math.round(totalBodyH * 0.48)));
  const clampedTimelineH = Math.max(150, Math.min(maxTimelineH, timelineH));
  const upperAvailH = Math.max(220, totalBodyH - clampedTimelineH - 8);

  // Relax pane minimums slightly on compact 1366x768@150% (~910px logical width) to prevent right-panel clip (BUG-077)
  const effMinLeftW = totalBodyW < 940 ? Math.max(240, Math.floor(totalBodyW * 0.29)) : EFFECTS_MIN_LEFT_W;
  const effMinRightW = totalBodyW < 940 ? Math.max(270, Math.floor(totalBodyW * 0.32)) : EFFECTS_MIN_RIGHT_W;
  const effMinCenterW = totalBodyW < 940 ? Math.max(240, totalBodyW - effMinLeftW - effMinRightW - 16) : EFFECTS_MIN_CENTER_W;

  const minCenterW = LayoutMetrics.effectsMinimumCenterWidth({
    totalWidth: totalBodyW,
    minLeft: effMinLeftW,
    minRight: effMinRightW,
    minCenter: effMinCenterW
  });
  const defaultSides = LayoutMetrics.effectsDefaultSideWidths({
    totalWidth: totalBodyW,
    minLeft: effMinLeftW,
    minRight: effMinRightW,
    minCenterWidth: minCenterW
  });
  const sideWidths = LayoutMetrics.resolveSideWidths({
    storedLeft: leftW ?? defaultSides.left,
    storedRight: rightW ?? defaultSides.right,
    minLeft: effMinLeftW,
    minRight: effMinRightW,
    maxBudget: Math.max(effMinLeftW + effMinRightW, totalBodyW - minCenterW - 16)
  });
  const currentCenterW = Math.max(minCenterW, totalBodyW - sideWidths.left - sideWidths.right - 16);
  const isWideInspector = sideWidths.right >= 540;
  const isWideInspectorFooter = sideWidths.right >= 520;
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

  // Only read live playhead in EffectsWorkbench when paused on a keyframed layer (0 re-renders during 60 FPS playback - BUG-049)
  const selectedLayerHasKeyframes = Boolean(
    selectedLayer?.keyframes && selectedLayer.keyframes.length > 0
  );
  const spatialInspectorPlayhead = useStudioStore((s) =>
    !s.effectsRuntime.isPlaying && selectedLayerHasKeyframes ? s.effectsRuntime.playhead : 0
  );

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
      setShuttleSpeed(0);
      setEffectsRuntime({ playhead: Math.max(0, Number((baseDuration - 0.05).toFixed(2))), isPlaying: false });
      setSeekSignal((n) => n + 1);
    }
  }, [baseItem?.id, baseItem?.segments?.length, baseItem?.subtitleCues, baseDuration, selectedSubtitleCueID, selectedSegmentIdx, setEffectsRuntime]);

  const togglePlayback = useCallback(() => {
    if (!baseItem) return;
    const rt = useStudioStore.getState().effectsRuntime;
    if (rt.isPlaying || shuttleSpeed < 0) {
      setShuttleSpeed(0);
      setEffectsRuntime({ isPlaying: false });
      return;
    }
    setShuttleSpeed(1);
    if (rt.playhead >= baseDuration - 0.08) {
      setEffectsRuntime({ playhead: 0, isPlaying: true });
      setSeekSignal((n) => n + 1);
    } else {
      setEffectsRuntime({ isPlaying: true });
    }
  }, [baseItem, baseDuration, setEffectsRuntime, shuttleSpeed]);

  const pauseIfPlaying = useCallback(() => {
    setShuttleSpeed(0);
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

  // Reverse shuttle loop for J key (-1x / -2x / -3x smooth backward scrub)
  useEffect(() => {
    if (shuttleSpeed >= 0 || !baseItem) return;
    let raf = 0;
    let lastTs = performance.now();
    let pos = useStudioStore.getState().effectsRuntime.playhead;
    let lastCommittedPos = pos;
    const rate = Math.abs(shuttleSpeed);
    const tick = (now: number) => {
      const dt = Math.min(0.1, Math.max(0, (now - lastTs) / 1000));
      lastTs = now;
      pos = Math.max(0, pos - dt * rate);
      if (Math.abs(pos - lastCommittedPos) >= 0.03 || pos <= 0.005) {
        const rounded = pos <= 0.005 ? 0 : Number(pos.toFixed(2));
        lastCommittedPos = pos;
        setEffectsRuntime({ playhead: rounded, isPlaying: false });
        setSeekSignal((n) => n + 1);
      }
      if (pos <= 0.005) {
        setShuttleSpeed(0);
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [shuttleSpeed, baseItem?.id, setEffectsRuntime]);

  useEffect(() => {
    setShuttleSpeed(0);
  }, [baseItem?.id]);

  // Keep shuttleSpeed indicator consistent if playback stops externally (e.g. reached end of video)
  useEffect(() => {
    if (!effectsIsPlaying && shuttleSpeed > 0) {
      setShuttleSpeed(0);
    }
  }, [effectsIsPlaying, shuttleSpeed]);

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
    effectsModal || showPoolTagManager || tagEditorTarget || missingFontConfirm || showTemplateBundleModal
  );

  // Stop shuttle when a modal opens so reverse scrub cannot run behind a dialog
  useEffect(() => {
    if (hasAnyLocalModal && shuttleSpeed !== 0) {
      setShuttleSpeed(0);
      if (useStudioStore.getState().effectsRuntime.isPlaying) {
        setEffectsRuntime({ isPlaying: false });
      }
    }
  }, [hasAnyLocalModal, shuttleSpeed, setEffectsRuntime]);

  // Keyboard & clipboard shortcuts: Escape, Space, B (split main), S (split layer), Cmd/Ctrl+C/V/D
  useEffect(() => {
    const isEditableTarget = (target: EventTarget | null): boolean =>
      isEditableKeyboardTarget(target, { includeFormControls: false });

    const isAnyModalOpen = (): boolean => {
      if (hasAnyLocalModal) return true;
      const s = useStudioStore.getState();
      const issueVisible =
        Boolean(s.snapshot?.issue) && !(s.snapshot?.locked && s.lockedModalDismissed);
      return Boolean(
        s.confirmDialog ||
          s.showSettingsModal ||
          s.showNewProjectModal ||
          s.renameProjectTarget ||
          s.showAnalysisModal ||
          s.showBatchExportModal ||
          s.trimTarget ||
          s.exportPlayerRecord ||
          s.snapshot?.pendingImportConflict ||
          issueVisible
      );
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (isComposingEvent(e)) return;
      if (isAnyModalOpen()) return;
      if (isEditableTarget(e.target)) return;

      const platform = useStudioStore.getState().snapshot?.platform ?? 'darwin';
      const primaryMod = isPrimaryMod(e, platform);
      const anyMod = e.metaKey || e.ctrlKey;
      if (primaryMod && !e.altKey && !e.shiftKey && matchPhysicalKey(e, 'KeyC') && selectedLayerRaw) {
        if (window.getSelection()?.toString()) return;
        e.preventDefault();
        handleCopyLayer(selectedLayerRaw.id);
        return;
      }
      if (primaryMod && !e.altKey && !e.shiftKey && matchPhysicalKey(e, 'KeyV') && effectsLayerClipboard) {
        e.preventDefault();
        handlePasteLayer();
        return;
      }
      if (primaryMod && !e.altKey && !e.shiftKey && matchPhysicalKey(e, 'KeyD') && selectedLayerRaw) {
        e.preventDefault();
        handleDuplicateLayer(selectedLayerRaw.id);
        return;
      }
      if (e.code === 'Space' && !anyMod && !e.altKey && baseItem) {
        if (e.repeat) return;
        e.preventDefault();
        togglePlayback();
      } else if (
        (e.code === 'ArrowLeft' || e.code === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
        !anyMod &&
        !e.altKey &&
        baseItem &&
        !isEditableKeyboardTarget(e.target)
      ) {
        e.preventDefault();
        pauseIfPlaying();
        const curPlayhead = useStudioStore.getState().effectsRuntime.playhead;
        const step = e.shiftKey ? 1.0 : 0.04;
        const isRight = e.code === 'ArrowRight' || e.key === 'ArrowRight';
        const delta = isRight ? step : -step;
        seekTo(curPlayhead + delta);
      } else if (
        (e.code === 'Home' || e.code === 'End' || e.key === 'Home' || e.key === 'End') &&
        !anyMod &&
        !e.altKey &&
        !e.shiftKey &&
        baseItem &&
        !isEditableKeyboardTarget(e.target)
      ) {
        e.preventDefault();
        pauseIfPlaying();
        seekTo(e.code === 'Home' || e.key === 'Home' ? 0 : baseDuration);
      } else if (matchPhysicalKey(e, 'KeyB') && !anyMod && !e.altKey && baseItem) {
        if (e.repeat) return;
        e.preventDefault();
        const curPlayhead = useStudioStore.getState().effectsRuntime.playhead;
        void runStudioAction(() =>
          window.dramacut.splitEffectsVideoAt(baseItem.id, curPlayhead)
        );
      } else if (
        matchPhysicalKey(e, 'KeyS') &&
        !anyMod &&
        !e.altKey &&
        baseItem &&
        selectedLayerRaw &&
        !selectedLayerRaw.locked
      ) {
        if (e.repeat) return;
        e.preventDefault();
        handleSplitLayer(selectedLayerRaw.id);
      } else if (matchPhysicalKey(e, 'KeyM') && !anyMod && !e.altKey && baseItem) {
        if (e.repeat) return;
        e.preventDefault();
        const curPlayhead = useStudioStore.getState().effectsRuntime.playhead;
        void runStudioAction(() =>
          window.dramacut.addEffectsMarker(baseItem.id, { time: curPlayhead })
        );
      } else if (matchPhysicalKey(e, 'KeyK') && !anyMod && !e.altKey && baseItem) {
        if (e.repeat) return;
        e.preventDefault();
        pauseIfPlaying();
      } else if (matchPhysicalKey(e, 'KeyL') && !anyMod && !e.altKey && baseItem) {
        if (e.repeat) return;
        e.preventDefault();
        const rt = useStudioStore.getState().effectsRuntime;
        setShuttleSpeed((prev) => {
          if (!rt.isPlaying || prev <= 0) return 1;
          return prev === 1 ? 2 : prev === 2 ? 3 : 3;
        });
        if (!rt.isPlaying) {
          if (rt.playhead >= baseDuration - 0.08) {
            setEffectsRuntime({ playhead: 0, isPlaying: true });
            setSeekSignal((n) => n + 1);
          } else {
            setEffectsRuntime({ isPlaying: true });
          }
        }
      } else if (matchPhysicalKey(e, 'KeyJ') && !anyMod && !e.altKey && baseItem) {
        if (e.repeat) return;
        e.preventDefault();
        setEffectsRuntime({ isPlaying: false });
        setShuttleSpeed((prev) => {
          if (prev >= 0) return -1;
          return prev === -1 ? -2 : prev === -2 ? -3 : -3;
        });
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

  const poolVirtual = useVirtualGrid({
    itemCount: filteredPoolAssets.length,
    minCardWidth: 132,
    gap: 6,
    estimateRowHeight: 172,
    overscanRows: 3,
    horizontalPadding: 14
  });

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

  // Leading + trailing coalesced IPC dispatch for continuous slider drags (prevents 60-120 Hz IPC flood - BUG-045)
  const pendingLayerPatchRef = useRef<{
    videoId: string | null;
    layerID: string;
    patch: EffectsLayerOverride;
  } | null>(null);
  const layerPatchTimerRef = useRef<number | null>(null);
  const lastLayerPatchSentAtRef = useRef<number>(0);

  const flushPendingLayerPatch = useCallback(() => {
    if (layerPatchTimerRef.current !== null) {
      window.clearTimeout(layerPatchTimerRef.current);
      layerPatchTimerRef.current = null;
    }
    const pending = pendingLayerPatchRef.current;
    if (!pending) return;
    pendingLayerPatchRef.current = null;
    lastLayerPatchSentAtRef.current = performance.now();
    const { videoId, layerID, patch } = pending;
    if (videoId) {
      void runStudioAction(() =>
        window.dramacut.updateEffectsLayerForVideo(videoId, layerID, patch)
      );
    } else {
      void runStudioAction(() => window.dramacut.updateEffectsLayer(layerID, patch));
    }
  }, []);

  // Leading + trailing coalesced IPC dispatch for subtitle config & V2 global sliders (BUG-045)
  const pendingSubtitlePatchRef = useRef<Partial<EffectsSubtitleConfig> | null>(null);
  const subtitlePatchTimerRef = useRef<number | null>(null);
  const lastSubtitlePatchSentAtRef = useRef<number>(0);

  const flushPendingSubtitlePatch = useCallback(() => {
    if (subtitlePatchTimerRef.current !== null) {
      window.clearTimeout(subtitlePatchTimerRef.current);
      subtitlePatchTimerRef.current = null;
    }
    const pending = pendingSubtitlePatchRef.current;
    if (!pending) return;
    pendingSubtitlePatchRef.current = null;
    lastSubtitlePatchSentAtRef.current = performance.now();
    void runStudioAction(() => window.dramacut.updateEffectsSubtitleConfig(pending));
  }, []);

  const commitSubtitleConfigPatch = useCallback(
    (patch: Partial<EffectsSubtitleConfig>) => {
      pendingSubtitlePatchRef.current = pendingSubtitlePatchRef.current
        ? { ...pendingSubtitlePatchRef.current, ...patch }
        : { ...patch };
      const elapsed = performance.now() - lastSubtitlePatchSentAtRef.current;
      const THROTTLE_MS = 48;
      if (elapsed >= THROTTLE_MS && subtitlePatchTimerRef.current === null) {
        flushPendingSubtitlePatch();
      } else if (subtitlePatchTimerRef.current === null) {
        subtitlePatchTimerRef.current = window.setTimeout(
          flushPendingSubtitlePatch,
          Math.max(12, THROTTLE_MS - elapsed)
        );
      }
    },
    [flushPendingSubtitlePatch]
  );

  const pendingV2SettingsPatchRef = useRef<
    Partial<{
      originalVolume: number;
      smartDucking: boolean;
      duckingFloorRatio: number;
      aspectFit: StitchAspectFitMode;
      resolution: ExportResolution;
    }> | null
  >(null);
  const v2SettingsPatchTimerRef = useRef<number | null>(null);
  const lastV2SettingsPatchSentAtRef = useRef<number>(0);

  const flushPendingV2SettingsPatch = useCallback(() => {
    if (v2SettingsPatchTimerRef.current !== null) {
      window.clearTimeout(v2SettingsPatchTimerRef.current);
      v2SettingsPatchTimerRef.current = null;
    }
    const pending = pendingV2SettingsPatchRef.current;
    if (!pending) return;
    pendingV2SettingsPatchRef.current = null;
    lastV2SettingsPatchSentAtRef.current = performance.now();
    void runStudioAction(() => window.dramacut.updateEffectsV2Settings(pending));
  }, []);

  const commitV2SettingsPatch = useCallback(
    (
      patch: Partial<{
        originalVolume: number;
        smartDucking: boolean;
        duckingFloorRatio: number;
        aspectFit: StitchAspectFitMode;
        resolution: ExportResolution;
      }>
    ) => {
      pendingV2SettingsPatchRef.current = pendingV2SettingsPatchRef.current
        ? { ...pendingV2SettingsPatchRef.current, ...patch }
        : { ...patch };
      const elapsed = performance.now() - lastV2SettingsPatchSentAtRef.current;
      const THROTTLE_MS = 48;
      if (elapsed >= THROTTLE_MS && v2SettingsPatchTimerRef.current === null) {
        flushPendingV2SettingsPatch();
      } else if (v2SettingsPatchTimerRef.current === null) {
        v2SettingsPatchTimerRef.current = window.setTimeout(
          flushPendingV2SettingsPatch,
          Math.max(12, THROTTLE_MS - elapsed)
        );
      }
    },
    [flushPendingV2SettingsPatch]
  );

  useEffect(() => {
    return () => {
      flushPendingLayerPatch();
      flushPendingSubtitlePatch();
      flushPendingV2SettingsPatch();
    };
  }, [flushPendingLayerPatch, flushPendingSubtitlePatch, flushPendingV2SettingsPatch]);

  if (!project || !snapshot || !fx) return null;

  const checkedItems = fx.items.filter((i) => i.selectedForBatch);
  const batchTargetCount = checkedItems.length > 0 ? checkedItems.length : fx.items.length;
  const baseHasOverride = Boolean(
    baseItem?.layerOverrides && Object.keys(baseItem.layerOverrides).length > 0
  );

  const commitLayerPatch = (layerID: string, patch: EffectsLayerOverride) => {
    const raw = layers.find((l) => l.id === layerID);
    const videoId =
      editScopeMode === 'videoOnly' && baseItem && raw?.scope !== 'videoOnly'
        ? baseItem.id
        : null;
    const existing = pendingLayerPatchRef.current;
    if (existing && (existing.layerID !== layerID || existing.videoId !== videoId)) {
      flushPendingLayerPatch();
    }
    const merged: EffectsLayerOverride = pendingLayerPatchRef.current
      ? { ...pendingLayerPatchRef.current.patch, ...patch }
      : { ...patch };
    pendingLayerPatchRef.current = { videoId, layerID, patch: merged };

    const elapsed = performance.now() - lastLayerPatchSentAtRef.current;
    const THROTTLE_MS = 48;
    if (elapsed >= THROTTLE_MS && layerPatchTimerRef.current === null) {
      flushPendingLayerPatch();
    } else if (layerPatchTimerRef.current === null) {
      layerPatchTimerRef.current = window.setTimeout(
        flushPendingLayerPatch,
        Math.max(12, THROTTLE_MS - elapsed)
      );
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
      const safeSrtStem = sanitizeNameSegment(baseItem.name, 96, '字幕');
      const dest = await window.dramacut.pickSavePath(`${safeSrtStem}.srt`, defaultDir);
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
    const t = Number(useStudioStore.getState().effectsRuntime.playhead.toFixed(2));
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
    const seq = ++auditionSeqRef.current;
    const stopCurrentAudition = () => {
      if (!auditionAudioRef.current) return;
      try {
        auditionAudioRef.current.onended = null;
        auditionAudioRef.current.onerror = null;
        auditionAudioRef.current.pause();
        auditionAudioRef.current.removeAttribute('src');
        auditionAudioRef.current.load();
      } catch {
        // ignore
      }
      auditionAudioRef.current = null;
    };
    let createdAudio: HTMLAudioElement | null = null;
    try {
      stopCurrentAudition();
      const filePath = await window.dramacut.auditionEffectsSFX(slot, {
        ...fx.config,
        soundPack: pack
      });
      if (!mountedRef.current || !filePath || seq !== auditionSeqRef.current) return;
      stopCurrentAudition();
      const audio = new Audio(toMediaURL(filePath));
      createdAudio = audio;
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
      audio.onerror = () => {
        if (auditionAudioRef.current === audio) auditionAudioRef.current = null;
      };
      await audio.play();
    } catch {
      if (createdAudio && auditionAudioRef.current === createdAudio) {
        stopCurrentAudition();
      }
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
                          const curPlayhead = useStudioStore.getState().effectsRuntime.playhead;
                          await runStudioAction(() =>
                            window.dramacut.addEffectsLayerFromLocalPaths(paths, curPlayhead)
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
                          startTime: useStudioStore.getState().effectsRuntime.playhead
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
                          startTime: useStudioStore.getState().effectsRuntime.playhead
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
                          startTime: useStudioStore.getState().effectsRuntime.playhead,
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
                          startTime: useStudioStore.getState().effectsRuntime.playhead,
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
                ref={poolVirtual.containerRef}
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
                    const curPlayhead = useStudioStore.getState().effectsRuntime.playhead;
                    await runStudioAction(() =>
                      window.dramacut.addEffectsLayerFromLocalPaths(paths, curPlayhead)
                    );
                  } else if (files.length > 0) {
                    const snap = await window.dramacut
                      .setStatusMessage('未能获取拖入文件的本地路径：请从系统文件管理器直接拖入本地特效文件。')
                      .catch(() => null);
                    if (snap) useStudioStore.getState().setSnapshot(snap);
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
                  <>
                  {poolVirtual.topSpacerPx > 0 && (
                    <div style={{ height: poolVirtual.topSpacerPx }} />
                  )}
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fill, minmax(132px, 1fr))',
                      gap: 6
                    }}
                  >
                    {filteredPoolAssets
                      .slice(poolVirtual.startIndex, poolVirtual.endIndex)
                      .map((entry) => {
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
                                      useStudioStore.getState().effectsRuntime.playhead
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
                  {poolVirtual.bottomSpacerPx > 0 && (
                    <div style={{ height: poolVirtual.bottomSpacerPx }} />
                  )}
                  </>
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
                              <span style={{ color: 'var(--fx-purple-accent)' }}>· 改字({patchCount})</span>
                            ) : subCount > 0 ? (
                              <span style={{ color: 'var(--fx-cyan)' }}>· 字幕({subCount})</span>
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
              <div style={{ padding: '7px 8px', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
                <span style={{ fontSize: 11.5, fontWeight: 600 }}>跨项目多层特效模板</span>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <button
                    className="dc-btn dc-btn-xs"
                    title="导入或导出团队模板包（含素材与字体，跨 Mac/Win 复用）"
                    onClick={() => setShowTemplateBundleModal(true)}
                  >
                    <Package size={11} />
                    模板包
                  </button>
                  <button
                    className="dc-btn dc-btn-primary dc-btn-xs"
                    disabled={!canSaveMultiLayerTemplate(layers, subtitleConfig)}
                    title={
                      canSaveMultiLayerTemplate(layers, subtitleConfig)
                        ? '将当前模板级图层与字幕样式保存为跨项目模板'
                        : '当前没有可保存的「全局模板」图层（或自定义字幕样式），仅全局模板层支持存入模板'
                    }
                    onClick={() => setEffectsModal('saveTemplateV2')}
                  >
                    <Save size={11} />
                    存模板
                  </button>
                </div>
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
            <EffectsSubtitleLeftPanelWithPlayhead
              baseItem={baseItem}
              subtitleConfig={subtitleConfig}
              selectedCueID={selectedSubtitleCueID}
              isTranscribing={isTranscribingBaseItem}
              voiceProviderLabel={snapshot.voiceSettings.provider}
              onSelectCue={handleSelectSubtitleCue}
              onOpenInspector={() => {
                setInspectSubtitleMode(true);
                if (fx.selectedLayerID) {
                  void runStudioAction(() => window.dramacut.selectEffectsLayer(null));
                }
              }}
              onUpdateConfig={commitSubtitleConfigPatch}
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
              minWidth: effMinLeftW,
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

        {/* CENTER PANE: Stage Top Controls + 9:16 Interactive Canvas */}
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
            const isWideStageHeader = currentCenterW >= (baseHasOverride && baseItem ? 580 : 520);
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
                    className={`dc-btn dc-btn-xs ${showSafeZone ? 'dc-btn-primary' : ''}`}
                    style={toolBtnStyle}
                    onClick={() => setShowSafeZone((v) => !v)}
                    title="显示/隐藏抖音/TikTok 安全区与字幕参考线"
                  >
                    安全区
                  </button>

                  <button
                    className={`dc-btn dc-btn-xs ${effectsCompareOriginal ? 'dc-btn-primary' : ''}`}
                    style={toolBtnStyle}
                    onClick={() =>
                      setEffectsRuntime({ compareOriginal: !effectsCompareOriginal })
                    }
                  >
                    原片对比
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
              <EffectsStageWithPlayhead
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
                isPlaying={effectsIsPlaying}
                playbackSpeed={shuttleSpeed > 0 ? shuttleSpeed : 1}
                compareOriginal={effectsCompareOriginal}
                showSafeZone={showSafeZone}
                draggingEffect={draggingEffect}
                seekSignal={seekSignal}
                onPlayheadUpdate={(t) => setEffectsRuntime({ playhead: t })}
                onPausePlayback={() => {
                  setShuttleSpeed(0);
                  setEffectsRuntime({ isPlaying: false });
                }}
                onEnded={() => {
                  setShuttleSpeed(0);
                  setEffectsRuntime({ isPlaying: false });
                }}
                onSelectLayer={(lid) => {
                  if (lid) {
                    setInspectSubtitleMode(false);
                    setSelectedSubtitleCueID(null);
                  }
                  void runStudioAction(() => window.dramacut.selectEffectsLayer(lid));
                }}
                onCommitLayerPatch={commitLayerPatch}
                onUpdateSubtitleConfig={commitSubtitleConfigPatch}
                onUpdateSubtitleCue={(cueID, patch) => {
                  if (!baseItem) return;
                  void runStudioAction(() =>
                    window.dramacut.updateEffectsSubtitleCue(baseItem.id, cueID, patch)
                  );
                }}
                onDropEffectOnStage={handleDropEffectOnStage}
              />
            </div>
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
              minWidth: effMinRightW,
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

        {/* RIGHT PANE: Responsive Property Inspector (方案1 响应式双栏仪表盘) + Global Settings + Action Footer */}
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
              gap: 8
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
              <span className="dc-fx-header-dot" />
              <strong className="truncate" style={{ fontSize: 12, minWidth: 0 }}>
                {selectedLayer
                  ? `属性 · ${selectedLayer.name}`
                  : inspectSubtitleMode
                    ? '字幕样式与原字幕遮盖'
                    : '全局音频与输出参数'}
              </strong>
            </div>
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
                disabled={!canSaveMultiLayerTemplate(layers, subtitleConfig)}
                title={
                  canSaveMultiLayerTemplate(layers, subtitleConfig)
                    ? '将当前模板级图层与字幕样式保存为跨项目模板'
                    : '当前没有可保存的「全局模板」图层（或自定义字幕样式），仅全局模板层支持存入模板'
                }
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
            {selectedLayer ? (() => {
              const identityCard = (
                <div className="dc-fx-card" style={{ padding: isWideInspector ? '7px 10px' : '9px 10px' }}>
                  {isWideInspector ? (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: 8
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, flex: '1 1 210px', minWidth: 0 }}>
                        <ImeInput
                          className="dc-input"
                          maxLength={120}
                          resetKey={selectedLayer.id}
                          style={{ flex: 1, maxWidth: 250, minWidth: 110, padding: '3px 8px', fontWeight: 600 }}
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
                      <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexShrink: 0 }}>
                        <span style={{ fontSize: 11, color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                          生效范围
                          {selectedLayer.hasOverride && (
                            <span style={{ color: 'var(--warning)', marginLeft: 5 }}>· 本条已微调</span>
                          )}
                        </span>
                        <div className="dc-fx-seg">
                          <button
                            className={`dc-fx-seg-btn ${selectedLayer.scope === 'template' ? 'active' : ''}`}
                            onClick={() =>
                              void runStudioAction(() =>
                                window.dramacut.updateEffectsLayer(selectedLayer.id, { scope: 'template' })
                              )
                            }
                          >
                            全局模板
                          </button>
                          <button
                            className={`dc-fx-seg-btn ${selectedLayer.scope === 'videoOnly' ? 'active' : ''}`}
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
                  ) : (
                    <>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 5 }}>
                        <ImeInput
                          className="dc-input"
                          maxLength={120}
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
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11, gap: 6 }}>
                        <span style={{ color: 'var(--text-secondary)' }}>
                          图层生效范围
                          {selectedLayer.hasOverride && (
                            <span style={{ color: 'var(--warning)', marginLeft: 5 }}>· 本条已微调</span>
                          )}
                        </span>
                        <div className="dc-fx-seg">
                          <button
                            className={`dc-fx-seg-btn ${selectedLayer.scope === 'template' ? 'active' : ''}`}
                            onClick={() =>
                              void runStudioAction(() =>
                                window.dramacut.updateEffectsLayer(selectedLayer.id, { scope: 'template' })
                              )
                            }
                          >
                            全局模板
                          </button>
                          <button
                            className={`dc-fx-seg-btn ${selectedLayer.scope === 'videoOnly' ? 'active' : ''}`}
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
                    </>
                  )}
                </div>
              );

              const spatialCard =
                selectedLayer.kind !== 'audio'
                  ? (() => {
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
                          Number((spatialInspectorPlayhead - spatialRng.start).toFixed(2))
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
                        const liveLocalT = Math.max(
                          0,
                          Math.min(
                            spatialRng.duration,
                            Number(
                              (useStudioStore.getState().effectsRuntime.playhead - spatialRng.start).toFixed(2)
                            )
                          )
                        );
                        const liveEvaluated = evaluateLayerTransformAtTime(
                          { ...selectedLayer, enterAnim: 'none', exitAnim: 'none' },
                          spatialRng,
                          spatialRng.start + liveLocalT
                        );
                        const nextKfs = upsertLayerKeyframe(selectedLayer.keyframes, {
                          time: liveLocalT,
                          x: patch.x ?? liveEvaluated.x,
                          y: patch.y ?? liveEvaluated.y,
                          width: patch.width ?? liveEvaluated.width,
                          height: patch.height ?? liveEvaluated.height,
                          scale: patch.scale ?? liveEvaluated.scale,
                          opacity: patch.opacity ?? liveEvaluated.opacity
                        });
                        commitLayerPatch(selectedLayer.id, { ...patch, keyframes: nextKfs });
                      };

                      const isAnchorCellActive = (id: Exclude<EffectsAnchorPreset, 'custom'>) =>
                        selectedLayer.anchor === id ||
                        (id === 'tc' && selectedLayer.anchor === 'top') ||
                        (id === 'mc' && selectedLayer.anchor === 'center') ||
                        (id === 'bc' && selectedLayer.anchor === 'bottom');

                      const applyNineGridAnchor = (id: Exclude<EffectsAnchorPreset, 'custom'>) => {
                        const layerForAnchor: EffectsLayer = {
                          ...selectedLayer,
                          x: evaluatedTransform.x,
                          y: evaluatedTransform.y,
                          width: evaluatedTransform.width,
                          height: evaluatedTransform.height,
                          scale: evaluatedTransform.scale,
                          opacity: evaluatedTransform.opacity
                        };
                        let overrideVisualSize: { width: number; height: number } | null = null;
                        if (layerForAnchor.kind === 'text') {
                          const ctx = getSharedTextMeasureCtx();
                          if (ctx) {
                            const layout = measureTextLayerLayout(ctx, 540, 960, layerForAnchor, {
                              availableFonts: effectsFonts
                            });
                            overrideVisualSize = {
                              width:
                                (layerForAnchor.textAlign ?? 'center') === 'center'
                                  ? layout.bgRect.width
                                  : layout.rect.width,
                              height: layout.bgRect.height
                            };
                          }
                        }
                        commitTransformPatch(
                          getLayerAnchorPositionPatch(id, layerForAnchor, {
                            canvasW: 540,
                            canvasH: 960,
                            overrideVisualSize
                          })
                        );
                      };

                      return (
                        <div className="dc-fx-card">
                          <div className="dc-fx-sec-head">
                            <span className="dc-fx-sec-title">
                              位置定位与几何变换
                              {hasKfs && (
                                <span style={{ color: 'var(--fx-amber)', fontSize: 10, fontWeight: 500 }}>
                                  · 关键帧联动
                                </span>
                              )}
                            </span>
                            <span style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--accent)', flexShrink: 0 }}>
                              {anchorDisplayLabel(selectedLayer.anchor)}
                            </span>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            <div className="dc-fx-nine-grid" title="点击九宫格一键贴边或居中对齐">
                              {NINE_GRID_ANCHORS.map((g) => (
                                <button
                                  key={g.id}
                                  type="button"
                                  title={g.label}
                                  aria-label={g.label}
                                  className={`dc-fx-nine-cell ${isAnchorCellActive(g.id) ? 'active' : ''}`}
                                  onClick={() => applyNineGridAnchor(g.id)}
                                >
                                  <span />
                                </button>
                              ))}
                            </div>

                            <div style={{ flex: 1, minWidth: 0, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                              <ScrubNumberPill
                                label="X"
                                value={evaluatedTransform.x}
                                min={-50}
                                max={150}
                                step={0.5}
                                inputStep={0.1}
                                precision={2}
                                trimTrailingZero
                                unit="%"
                                title="水平位置 X（左右拖动标签微调或直接输入，支持小数与贴边外推）"
                                onChange={(val) => commitTransformPatch({ anchor: 'custom', x: val })}
                              />
                              <ScrubNumberPill
                                label="Y"
                                value={evaluatedTransform.y}
                                min={-50}
                                max={150}
                                step={0.5}
                                inputStep={0.1}
                                precision={2}
                                trimTrailingZero
                                unit="%"
                                title="垂直位置 Y（左右拖动标签微调或直接输入，支持小数与贴边外推）"
                                onChange={(val) => commitTransformPatch({ anchor: 'custom', y: val })}
                              />
                              <ScrubNumberPill
                                label="W"
                                value={evaluatedTransform.width}
                                min={8}
                                max={100}
                                step={1}
                                precision={0}
                                unit="%"
                                title="框宽 W（左右拖动标签微调或直接输入）"
                                onChange={(val) => commitTransformPatch({ width: val })}
                              />
                              <ScrubNumberPill
                                label="H"
                                value={evaluatedTransform.height}
                                min={2}
                                max={100}
                                step={1}
                                precision={0}
                                unit="%"
                                title="框高 H（左右拖动标签微调或直接输入）"
                                onChange={(val) => commitTransformPatch({ height: val })}
                              />
                            </div>
                          </div>

                          <div
                            style={{
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 6,
                              paddingTop: 6,
                              borderTop: '1px solid var(--border)'
                            }}
                          >
                            <label className="dc-fx-inline-slider">
                              <span className="dc-fx-slider-lbl">整体缩放</span>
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
                              <span className="dc-fx-slider-val mono">
                                {Math.round(evaluatedTransform.scale * 100)}%
                              </span>
                            </label>
                            <label className="dc-fx-inline-slider">
                              <span className="dc-fx-slider-lbl">不透明度</span>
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
                              <span className="dc-fx-slider-val mono">
                                {Math.round(evaluatedTransform.opacity * 100)}%
                              </span>
                            </label>
                          </div>
                        </div>
                      );
                    })()
                  : null;

              const motionCard =
                selectedLayer.kind !== 'audio'
                  ? (() => {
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
                      const sortedKfs = sortLayerKeyframes(selectedLayer.keyframes);
                      const hasAnim =
                        (selectedLayer.enterAnim && selectedLayer.enterAnim !== 'none') ||
                        (selectedLayer.exitAnim && selectedLayer.exitAnim !== 'none');

                      return (
                        <div className="dc-fx-card">
                          <div className="dc-fx-sec-head">
                            <span className="dc-fx-sec-title">
                              <Diamond size={11} color="var(--fx-amber)" />
                              出入场动效与关键帧
                            </span>
                            <span
                              className="mono"
                              style={{
                                fontSize: 10,
                                color: sortedKfs.length > 0 ? 'var(--fx-amber)' : 'var(--text-tertiary)',
                                flexShrink: 0
                              }}
                            >
                              {sortedKfs.length} 个关键帧
                            </span>
                          </div>

                          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                            <label style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                              <span>入场动效</span>
                              <select
                                className="dc-select"
                                style={{ width: '100%', marginTop: 3 }}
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
                            <label style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                              <span>出场动效</span>
                              <select
                                className="dc-select"
                                style={{ width: '100%', marginTop: 3 }}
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
                            <label className="dc-fx-inline-slider">
                              <span className="dc-fx-slider-lbl">动效时长</span>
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
                              <span className="dc-fx-slider-val mono">
                                {(selectedLayer.animDuration ?? 0.35).toFixed(2)}s
                              </span>
                            </label>
                          )}

                          <EffectsKeyframeControlsBar
                            selectedLayer={selectedLayer}
                            rng={rng}
                            onSeek={seekTo}
                            onCommitLayerPatch={commitLayerPatch}
                          />
                        </div>
                      );
                    })()
                  : null;

              const timingCard = (
                <div className="dc-fx-card">
                  <div className="dc-fx-sec-head">
                    <span className="dc-fx-sec-title">时间策略与槽位绑定</span>
                    {selectedLayer.timingMode === 'fromStart' && (
                      <button
                        className="dc-btn dc-btn-xs"
                        onClick={() => {
                          const binding = (selectedLayer.slotBinding || '').trim();
                          const boundSlot =
                            binding && binding !== '整条视频' && baseItem?.slotSpans?.length
                              ? baseItem.slotSpans.find(
                                  (s) =>
                                    s.name === binding ||
                                    s.name.includes(binding) ||
                                    binding.includes(s.name)
                                )
                              : null;
                          const curPlayhead = useStudioStore.getState().effectsRuntime.playhead;
                          const relOffset = boundSlot
                            ? Math.max(0, curPlayhead - boundSlot.start)
                            : Math.max(0, curPlayhead);
                          commitLayerPatch(selectedLayer.id, {
                            startOffset: Number(relOffset.toFixed(2))
                          });
                        }}
                      >
                        设为当前帧
                      </button>
                    )}
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                    <label style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                      <span>计时方式</span>
                      <select
                        className="dc-select"
                        style={{ width: '100%', marginTop: 3 }}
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

                    <label style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                      <span>绑定槽位</span>
                      <select
                        className="dc-select"
                        style={{ width: '100%', marginTop: 3 }}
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
                      <ScrubNumberPill
                        label={
                          selectedLayer.timingMode === 'percent'
                            ? '进度'
                            : selectedLayer.timingMode === 'fromEnd'
                              ? '提前'
                              : '开始'
                        }
                        value={selectedLayer.startOffset}
                        min={0}
                        max={selectedLayer.timingMode === 'percent' ? 99 : 600}
                        step={selectedLayer.timingMode === 'percent' ? 5 : 0.2}
                        precision={selectedLayer.timingMode === 'percent' ? 0 : 1}
                        unit={selectedLayer.timingMode === 'percent' ? '%' : 's'}
                        title={
                          selectedLayer.timingMode === 'percent'
                            ? '触发进度 (%)'
                            : selectedLayer.timingMode === 'fromEnd'
                              ? '距结尾提前 (s)'
                              : '开始时间 (s)'
                        }
                        onChange={(val) =>
                          commitLayerPatch(selectedLayer.id, { startOffset: val })
                        }
                      />
                      <ScrubNumberPill
                        label="时长"
                        value={selectedLayer.duration}
                        min={0.2}
                        max={600}
                        step={0.2}
                        precision={1}
                        unit="s"
                        title="持续时长 (s)"
                        onChange={(val) =>
                          commitLayerPatch(selectedLayer.id, { duration: val })
                        }
                      />
                    </div>
                  )}
                </div>
              );

              const nonTextSpecificCard =
                selectedLayer.kind === 'mosaicMask' ? (
                  <div
                    className="dc-fx-card"
                    style={{ borderColor: 'rgba(168, 85, 247, 0.45)' }}
                  >
                    <div className="dc-fx-sec-title" style={{ color: 'var(--fx-purple-accent)' }}>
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
                      <label className="dc-fx-inline-slider" style={{ gridTemplateColumns: '68px 1fr 34px' }}>
                        <span className="dc-fx-slider-lbl">
                          {selectedLayer.maskStyle === 'blur' ? '模糊强度' : '马赛克颗粒'}
                        </span>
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
                        <span className="dc-fx-slider-val mono">{selectedLayer.maskIntensity ?? 14}</span>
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
                ) : selectedLayer.kind === 'dynamicBanner' ? (
                  <div className="dc-fx-card">
                    <div className="dc-fx-sec-title">动态银行/钱包到账通知</div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                      <label style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                        <span>应用 / 银行名</span>
                        <ImeInput
                          className="dc-input"
                          maxLength={120}
                          style={{ marginTop: 2 }}
                          resetKey={selectedLayer.id}
                          value={selectedLayer.bannerAppName ?? ''}
                          onCommit={(nextVal) =>
                            commitLayerPatch(selectedLayer.id, { bannerAppName: nextVal })
                          }
                        />
                      </label>
                      <label style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                        <span>到账金额</span>
                        <ImeInput
                          className="dc-input mono"
                          maxLength={64}
                          style={{ marginTop: 2 }}
                          resetKey={selectedLayer.id}
                          value={selectedLayer.bannerAmountText ?? ''}
                          onCommit={(nextVal) =>
                            commitLayerPatch(selectedLayer.id, { bannerAmountText: nextVal })
                          }
                        />
                      </label>
                    </div>
                    <label style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                      <span>副标题文案</span>
                      <ImeInput
                        className="dc-input"
                        maxLength={240}
                        style={{ marginTop: 2 }}
                        resetKey={selectedLayer.id}
                        value={selectedLayer.bannerSubText ?? ''}
                        onCommit={(nextVal) =>
                          commitLayerPatch(selectedLayer.id, { bannerSubText: nextVal })
                        }
                      />
                    </label>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                      <label style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                        <span>图标样式</span>
                        <select
                          className="dc-select"
                          style={{ width: '100%', marginTop: 2 }}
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
                      <label style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                        <span>时间角标</span>
                        <ImeInput
                          className="dc-input"
                          maxLength={48}
                          style={{ marginTop: 2 }}
                          resetKey={selectedLayer.id}
                          value={selectedLayer.bannerTimeLabel ?? '刚刚'}
                          onCommit={(nextVal) =>
                            commitLayerPatch(selectedLayer.id, { bannerTimeLabel: nextVal })
                          }
                        />
                      </label>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginTop: 2 }}>
                      <span style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>金额与徽章强调色</span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        {['#22C55E', '#38DEC2', '#F59E0B', '#3B82F6', '#EF4444'].map((hex) => {
                          const active =
                            (selectedLayer.bannerAccentColor || '#22C55E').toUpperCase() === hex;
                          return (
                            <button
                              key={hex}
                              title={hex}
                              onClick={() =>
                                commitLayerPatch(selectedLayer.id, { bannerAccentColor: hex })
                              }
                              style={{
                                width: 16,
                                height: 16,
                                borderRadius: 4,
                                background: hex,
                                border: active
                                  ? '2px solid var(--text-primary)'
                                  : '1px solid var(--border)',
                                cursor: 'pointer',
                                padding: 0
                              }}
                            />
                          );
                        })}
                        <input
                          type="color"
                          title="自定义强调色"
                          value={selectedLayer.bannerAccentColor || '#22C55E'}
                          onChange={(e) =>
                            commitLayerPatch(selectedLayer.id, {
                              bannerAccentColor: e.target.value
                            })
                          }
                          style={{
                            width: 22,
                            height: 18,
                            border: '1px solid var(--border)',
                            borderRadius: 4,
                            background: 'transparent',
                            cursor: 'pointer',
                            padding: 0
                          }}
                        />
                      </div>
                    </div>
                  </div>
                ) : selectedLayer.kind === 'media' && selectedLayer.mediaKind === 'video' ? (
                  <div className="dc-fx-card">
                    <div className="dc-fx-sec-title">视频抠像、倍速、循环与声音</div>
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
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                        <label className="dc-fx-inline-slider">
                          <span className="dc-fx-slider-lbl">色度容差</span>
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
                          <span className="dc-fx-slider-val mono">
                            {(selectedLayer.chromaSimilarity ?? 0.3).toFixed(2)}
                          </span>
                        </label>
                        <label className="dc-fx-inline-slider">
                          <span className="dc-fx-slider-lbl">边缘柔化</span>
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
                          <span className="dc-fx-slider-val mono">
                            {(selectedLayer.chromaBlend ?? 0.1).toFixed(2)}
                          </span>
                        </label>
                      </div>
                    )}

                    {selectedLayer.blendMode === '黑底去黑（滤色）' && (
                      <label className="dc-fx-inline-slider" style={{ gridTemplateColumns: '76px 1fr 38px' }}>
                        <span className="dc-fx-slider-lbl" title="越高去黑越彻底">去黑阈值</span>
                        <input
                          type="range"
                          className="dc-slider"
                          style={{ width: '100%' }}
                          min={0}
                          max={0.35}
                          step={0.01}
                          value={selectedLayer.lumaThreshold ?? 0.06}
                          onChange={(e) =>
                            commitLayerPatch(selectedLayer.id, {
                              lumaThreshold: Number(e.target.value)
                            })
                          }
                        />
                        <span className="dc-fx-slider-val mono">
                          {(selectedLayer.lumaThreshold ?? 0.06).toFixed(2)}
                        </span>
                      </label>
                    )}

                    {selectedLayer.mediaDuration != null && selectedLayer.mediaDuration > 0.2 && (
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                        <ScrubNumberPill
                          label="入点"
                          value={selectedLayer.mediaTrimStart ?? 0}
                          min={0}
                          max={Math.max(0, (selectedLayer.mediaTrimEnd ?? selectedLayer.mediaDuration) - 0.1)}
                          step={0.1}
                          precision={1}
                          unit="s"
                          title="素材入点 (s)"
                          onChange={(val) =>
                            commitLayerPatch(selectedLayer.id, { mediaTrimStart: val })
                          }
                        />
                        <ScrubNumberPill
                          label="出点"
                          value={selectedLayer.mediaTrimEnd ?? Number(selectedLayer.mediaDuration.toFixed(2))}
                          min={Math.min(selectedLayer.mediaDuration, (selectedLayer.mediaTrimStart ?? 0) + 0.1)}
                          max={selectedLayer.mediaDuration}
                          step={0.1}
                          precision={1}
                          unit="s"
                          title="素材出点 (s)"
                          onChange={(val) =>
                            commitLayerPatch(selectedLayer.id, { mediaTrimEnd: val })
                          }
                        />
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
                      <label className="dc-fx-inline-slider">
                        <span className="dc-fx-slider-lbl">特效音量</span>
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
                        <span className="dc-fx-slider-val mono">
                          {Math.round((selectedLayer.mediaVolume ?? 1) * 100)}%
                        </span>
                      </label>
                    )}
                  </div>
                ) : null;

              const audioCard =
                selectedLayer.kind === 'audio' ? (
                  <div className="dc-fx-card">
                    <div className="dc-fx-sec-head">
                      <span className="dc-fx-sec-title">独立音效轨设置</span>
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
                              <Gauge size={11} color={isDark ? '#F472B6' : '#BE185D'} />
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

                    <label className="dc-fx-inline-slider">
                      <span className="dc-fx-slider-lbl">音效音量</span>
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
                      <span className="dc-fx-slider-val mono">
                        {Math.round((selectedLayer.audioVolume ?? 0.9) * 100)}%
                      </span>
                    </label>
                  </div>
                ) : null;

              return (
                <>
                  {identityCard}
                  {selectedLayer.kind === 'audio' ? (
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: isWideInspector ? '1fr 1fr' : '1fr',
                        gap: 9,
                        alignItems: 'start',
                        minWidth: 0
                      }}
                    >
                      {audioCard}
                      {timingCard}
                    </div>
                  ) : selectedLayer.kind === 'text' ? (
                    <>
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: isWideInspector ? '1fr 1fr' : '1fr',
                          gap: 9,
                          alignItems: 'start',
                          minWidth: 0
                        }}
                      >
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 9, minWidth: 0 }}>
                          {spatialCard}
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 9, minWidth: 0 }}>
                          {motionCard}
                          {timingCard}
                        </div>
                      </div>
                      <EffectsTextInspectorPanel
                        layer={selectedLayer}
                        fonts={effectsFonts}
                        customStylePresets={sharedTextStylePresets}
                        onPatch={(patch) => commitLayerPatch(selectedLayer.id, patch)}
                        onOpenFontManager={() => setEffectsModal('fontManager')}
                        isWide={isWideInspector}
                      />
                    </>
                  ) : (
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: isWideInspector ? '1fr 1fr' : '1fr',
                        gap: 9,
                        alignItems: 'start',
                        minWidth: 0
                      }}
                    >
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 9, minWidth: 0 }}>
                        {spatialCard}
                        {nonTextSpecificCard}
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 9, minWidth: 0 }}>
                        {motionCard}
                        {timingCard}
                      </div>
                    </div>
                  )}
                </>
              );
            })() : inspectSubtitleMode ? (
              <EffectsSubtitleInspectorPanel
                baseItem={baseItem}
                subtitleConfig={subtitleConfig}
                selectedCue={selectedSubtitleCue}
                fonts={effectsFonts}
                isWide={isWideInspector}
                onUpdateConfig={commitSubtitleConfigPatch}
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
              <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: isWideInspector ? '1fr 1fr' : '1fr',
                    gap: 9,
                    alignItems: 'start'
                  }}
                >
                  <div className="dc-fx-card">
                    <div className="dc-fx-sec-title">全局音频与人声闪避</div>
                    <label className="dc-fx-inline-slider" style={{ gridTemplateColumns: '76px 1fr 40px' }}>
                      <span className="dc-fx-slider-lbl">底片原声音量</span>
                      <input
                        type="range"
                        className="dc-slider"
                        style={{ width: '100%' }}
                        min={0}
                        max={1.2}
                        step={0.05}
                        value={fx.originalVolume}
                        onChange={(e) =>
                          commitV2SettingsPatch({
                            originalVolume: Number(e.target.value)
                          })
                        }
                      />
                      <span className="dc-fx-slider-val mono">
                        {Math.round(fx.originalVolume * 100)}%
                      </span>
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
                      <label className="dc-fx-inline-slider" style={{ gridTemplateColumns: '76px 1fr 40px' }}>
                        <span className="dc-fx-slider-lbl">压低保留比例</span>
                        <input
                          type="range"
                          className="dc-slider"
                          style={{ width: '100%' }}
                          min={0.2}
                          max={0.95}
                          step={0.05}
                          value={fx.duckingFloorRatio}
                          onChange={(e) =>
                            commitV2SettingsPatch({
                              duckingFloorRatio: Number(e.target.value)
                            })
                          }
                        />
                        <span className="dc-fx-slider-val mono">
                          {Math.round(fx.duckingFloorRatio * 100)}%
                        </span>
                      </label>
                    )}
                  </div>

                  <div className="dc-fx-card">
                    <div className="dc-fx-sec-title">输出画幅与分辨率</div>
                    <label style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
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
                    <label style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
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
                </div>

                <div style={{ fontSize: 11, color: 'var(--text-tertiary)', padding: '2px 4px', lineHeight: 1.5 }}>
                  提示：点击画布或底部时间轴中的任意特效层，即可调整固定位置预设、精确坐标、时间策略、槽位绑定及打码样式。
                </div>
              </div>
            )}
          </div>

          {/* Fixed Bottom Export & Stitch Handoff Footer (Adaptive 1-row when wide, compact 2-row when narrow) */}
          {(() => {
            const runSingleExport = async () => {
              if (exportBusy) return;
              setExportBusy(true);
              try {
                await runStudioAction(() => window.dramacut.exportEffectsV2Single());
              } finally {
                setExportBusy(false);
              }
            };

            const handleExportSingleClick = () => {
              if (!baseItem || exportBusy) return;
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
                  onProceed: () => void runSingleExport()
                });
                return;
              }
              void runSingleExport();
            };

            const handleSaveAsClick = async () => {
              if (!baseItem || exportBusy) return;
              const runSaveAs = async () => {
                if (exportBusy) return;
                setExportBusy(true);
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
                } finally {
                  setExportBusy(false);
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
            };

            return (
              <div
                style={{
                  padding: '8px 10px',
                  borderTop: '1px solid var(--border)',
                  background: 'var(--surface)',
                  display: 'flex',
                  flexDirection: isWideInspectorFooter ? 'row' : 'column',
                  alignItems: isWideInspectorFooter ? 'center' : 'stretch',
                  justifyContent: isWideInspectorFooter ? 'space-between' : 'flex-start',
                  gap: isWideInspectorFooter ? 8 : 6
                }}
              >
                {isWideInspectorFooter ? (
                  <>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                      <button
                        className="dc-btn dc-btn-xs"
                        disabled={!baseItem || exportBusy}
                        onClick={handleExportSingleClick}
                      >
                        <Download size={11} />
                        导出当前条
                      </button>
                      <button
                        className="dc-btn dc-btn-xs"
                        disabled={!baseItem || exportBusy}
                        title="选择保存位置与文件名导出当前视频"
                        onClick={() => void handleSaveAsClick()}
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
                    <button
                      className="dc-btn dc-btn-primary"
                      style={{ flexShrink: 0, padding: '5px 13px' }}
                      disabled={fx.items.length === 0}
                      onClick={() => setEffectsModal('batchExportV2')}
                    >
                      <Layers size={13} />
                      批量套用导出（{batchTargetCount} 条视频）
                    </button>
                  </>
                ) : (
                  <>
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
                        disabled={!baseItem || exportBusy}
                        onClick={handleExportSingleClick}
                      >
                        <Download size={11} />
                        导出当前条
                      </button>
                      <button
                        className="dc-btn dc-btn-xs"
                        disabled={!baseItem || exportBusy}
                        title="选择保存位置与文件名导出当前视频"
                        onClick={() => void handleSaveAsClick()}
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
                  </>
                )}
              </div>
            );
          })()}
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
            minUpper: Math.max(220, totalBodyH - maxTimelineH - 8),
            minLower: 150,
            availableHeight: totalBodyH
          });
          const nextTimelineH = Math.max(150, Math.min(maxTimelineH, totalBodyH - nextUpper - 8));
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
        <EffectsTimelineWithPlayhead
          baseItem={baseItem}
          layers={layers}
          subtitleConfig={subtitleConfig}
          selectedSubtitleCueID={selectedSubtitleCueID}
          selectedLayerID={fx.selectedLayerID ?? null}
          copiedLayerName={effectsLayerClipboard?.name ?? null}
          shortcutPrefix={shortcutPrefix}
          selectedSegmentIdx={selectedSegmentIdx}
          isPlaying={effectsIsPlaying || shuttleSpeed < 0}
          modalOpen={hasAnyLocalModal}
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
          onMoveLayersToTrackSlot={(layerIDs, insertIndex, timingUpdates) => {
            const vid = editScopeMode === 'videoOnly' && baseItem ? baseItem.id : null;
            void runStudioAction(() =>
              window.dramacut.moveEffectsLayersToTrackSlot(layerIDs, insertIndex, {
                timingUpdates,
                videoItemID: vid
              })
            );
          }}
          onDeleteLayer={(lid) =>
            void runStudioAction(() => window.dramacut.deleteEffectsLayer(lid))
          }
          onSplitMain={() => {
            if (!baseItem) return;
            const curPlayhead = useStudioStore.getState().effectsRuntime.playhead;
            void runStudioAction(() =>
              window.dramacut.splitEffectsVideoAt(baseItem.id, curPlayhead)
            );
          }}
          onDeleteMainSegment={() => {
            if (!baseItem) return;
            void runStudioAction(() =>
              window.dramacut.deleteEffectsVideoSegment(baseItem.id, selectedSegmentIdx, rippleSync)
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
              window.dramacut.setEffectsVideoSegmentSpeed(baseItem.id, segIdx, rate, rippleSync)
            );
          }}
          onTrimMainSegment={(segIdx, newStart, newEnd) => {
            if (!baseItem) return;
            void runStudioAction(() =>
              window.dramacut.trimEffectsVideoSegment(baseItem.id, segIdx, newStart, newEnd, rippleSync)
            );
          }}
          onResetMainCuts={() => {
            if (!baseItem) return;
            void runStudioAction(() => window.dramacut.resetEffectsVideoCuts(baseItem.id));
          }}
          rippleSync={rippleSync}
          onToggleRippleSync={() => setRippleSync((v) => !v)}
          onBatchCommitLayerTiming={(updates, actionLabel) => {
            const vid = editScopeMode === 'videoOnly' && baseItem ? baseItem.id : null;
            void runStudioAction(() =>
              window.dramacut.batchUpdateEffectsLayers(updates, vid, actionLabel)
            );
          }}
          onBatchDeleteLayers={(layerIDs) => {
            void runStudioAction(() => window.dramacut.batchDeleteEffectsLayers(layerIDs));
          }}
          onAddMarker={(time) => {
            if (!baseItem) return;
            void runStudioAction(() => window.dramacut.addEffectsMarker(baseItem.id, { time }));
          }}
          onUpdateMarker={(markerID, patch) => {
            if (!baseItem) return;
            void runStudioAction(() =>
              window.dramacut.updateEffectsMarker(baseItem.id, markerID, patch)
            );
          }}
          onDeleteMarker={(markerID) => {
            if (!baseItem) return;
            void runStudioAction(() => window.dramacut.deleteEffectsMarker(baseItem.id, markerID));
          }}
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
      {showTemplateBundleModal && (
        <TemplateBundleModal
          onClose={() => setShowTemplateBundleModal(false)}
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
    <ModalBackdrop onDismiss={() => { if (!submitting) onClose(); }}>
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
    </ModalBackdrop>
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
    <ModalBackdrop onDismiss={() => { if (busyID === null) onClose(); }}>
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
    </ModalBackdrop>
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
    <ModalBackdrop onDismiss={() => { if (!submitting) onClose(); }}>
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
    </ModalBackdrop>
  );
};

const SaveTemplateV2Modal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const snapshot = useStudioStore((s) => s.snapshot);
  const project = getCurrentProject(snapshot);
  const [name, setName] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const eff = project?.effects;
  const canSaveTemplate = useMemo(
    () => (eff ? canSaveMultiLayerTemplate(eff.layers, eff.subtitleConfig) : false),
    [eff]
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [submitting, onClose]);

  const submit = async () => {
    if (submitting || !name.trim() || !canSaveTemplate) return;
    setSubmitting(true);
    try {
      const snap = await runStudioAction(() =>
        window.dramacut.saveEffectsMultiLayerTemplate(name.trim())
      );
      if (snap && !snap.issue) onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalBackdrop onDismiss={() => { if (!submitting) onClose(); }}>
      <div className="dc-modal" onClick={(e) => e.stopPropagation()} style={{ width: 390, padding: 16, gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 14 }}>保存为跨项目多层特效模板</strong>
          <button disabled={submitting} onClick={onClose}><X size={16} /></button>
        </div>
        <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
          将保存所有「全局模板」作用域图层的位置、时间策略、槽位绑定与混音参数，跨剧项目随时一键复用。
        </div>
        {!canSaveTemplate && (
          <div
            style={{
              padding: '7px 9px',
              borderRadius: 6,
              background: 'color-mix(in srgb, var(--warning) 14%, transparent)',
              color: 'var(--warning)',
              fontSize: 11.5,
              lineHeight: 1.45
            }}
          >
            当前没有可保存的「全局模板」图层（或自定义字幕样式）。请先添加或将图层切换为「全局模板」作用域后再保存。
          </div>
        )}
        <input
          className="dc-input"
          autoFocus
          maxLength={80}
          disabled={!canSaveTemplate || submitting}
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
            disabled={submitting || !name.trim() || !canSaveTemplate}
            onClick={() => void submit()}
          >
            保存模板
          </button>
        </div>
      </div>
    </ModalBackdrop>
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
    <ModalBackdrop onDismiss={onClose}>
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
    </ModalBackdrop>
  );
};
