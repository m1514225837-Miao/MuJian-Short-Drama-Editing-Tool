import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isComposingEvent } from '@shared/shortcuts';
import { ModalBackdrop } from './ModalBackdrop';
import {
  AlertCircle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  BookmarkPlus,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  Copy,
  Download,
  Eraser,
  FolderOpen,
  Layers,
  LayoutTemplate,
  Loader2,
  Maximize2,
  Minimize2,
  Package,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Save,
  Scissors,
  Shield,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  Wand2,
  X
} from 'lucide-react';
import {
  DEDUP_PROFILES,
  EXPORT_RESOLUTIONS,
  STITCH_ASPECT_FIT_MODES,
  STITCH_GENERATION_MODES,
  STITCH_NAMING_MODES,
  STITCH_POOL_CATEGORIES,
  type BuiltinStitchTemplate,
  type CustomStitchTemplate,
  type DedupProfile,
  type ExportRecord,
  type LocalMediaFile,
  type SharedStitchPresetItem,
  type StitchAspectFitMode,
  type StitchCombination,
  type StitchGenerationMode,
  type StitchNamingMode,
  type StitchPoolCategory,
  type StitchSlot
} from '@shared/types';
import { clock, getPalette, resolveIsDark, slotColor, toMediaURL } from '@shared/theme';
import {
  buildStitchBatchFolderName,
  getModuleExportDirPreview,
  joinDisplayPath,
  sanitizeNameSegment
} from '@shared/export-naming';
import { LayoutMetrics } from '@shared/episode-parser';
import { candidateDuration } from '@shared/montage-engine';
import {
  BUILTIN_STITCH_TEMPLATES,
  StitchFilenameHelper,
  combinationTotalDuration,
  doesSlotsMatchSpecs,
  getBuiltinStitchTemplateByID,
  getStitchSlotsReadiness,
  resolveStitchItemSlices,
  stitchItemAspectText,
  stitchItemEffectiveRange,
  stitchItemRawDuration
} from '@shared/stitch-combiner';
import { formatIPCError, getCurrentProject, runStudioAction, useStudioStore } from '../store/useStudioStore';
import { useVirtualList } from '../hooks/useVirtualWindow';
import {
  StageEdgeHandle,
  VerticalSplitHandle,
  loadSplitNum,
  saveSplitNum,
  useElementSize
} from './SplitHandles';
import { SequencePlayer, type SequenceSegment } from './SequencePlayer';
import {
  StitchSwitchTemplateConfirmModal,
  StitchTemplateEditorModal
} from './StitchTemplateModals';
import { TemplateBundleModal } from './TemplateBundleModal';

function contrastTextForHex(hex: string): string {
  const clean = hex.replace('#', '').trim();
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return '#FFFFFF';
  const toLinear = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const r = toLinear(parseInt(clean.slice(0, 2), 16));
  const g = toLinear(parseInt(clean.slice(2, 4), 16));
  const b = toLinear(parseInt(clean.slice(4, 6), 16));
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.179 ? '#071316' : '#FFFFFF';
}

// Isolated 60 FPS playhead clock & transport track so StitchWorkbench never re-renders on playback frames (BUG-049)
const StitchPlayheadClock: React.FC<{ totalDuration: number }> = React.memo(({ totalDuration }) => {
  const playhead = useStudioStore((s) => s.stitchPlayback.playhead);
  return (
    <span className="mono" style={{ fontSize: 11, color: 'var(--accent)' }}>
      {clock(playhead)} / {clock(totalDuration)}
    </span>
  );
});

const StitchTransportTrack: React.FC<{
  ranges: Array<{ id: string; slotName: string; itemName: string; start: number; end: number; color: string }>;
  totalDuration: number;
  hasSegments: boolean;
  isPlaying: boolean;
  onTogglePlay: () => void;
  onSeek: (t: number, idx?: number) => void;
}> = React.memo(({ ranges, totalDuration, hasSegments, isPlaying, onTogglePlay, onSeek }) => {
  const playhead = useStudioStore((s) => s.stitchPlayback.playhead);
  return (
    <div
      style={{
        padding: '8px 10px',
        borderRadius: 8,
        background: 'var(--surface)',
        border: '1px solid var(--border)',
        display: 'flex',
        flexDirection: 'column',
        gap: 6
      }}
    >
      <div style={{ display: 'flex', height: 18, borderRadius: 5, overflow: 'hidden', gap: 2, background: 'var(--card)' }}>
        {ranges.map((r, i) => {
          const pct =
            totalDuration > 0
              ? ((r.end - r.start) / totalDuration) * 100
              : 100 / Math.max(1, ranges.length);
          const isHere = playhead >= r.start && playhead < r.end;
          return (
            <button
              key={r.id}
              title={`${r.slotName} · ${r.itemName} (${(r.end - r.start).toFixed(1)}s)`}
              onClick={() => onSeek(r.start, i)}
              style={{
                width: `${pct}%`,
                height: '100%',
                background: r.color,
                opacity: isHere ? 1 : 0.65,
                color: contrastTextForHex(r.color),
                fontSize: 10,
                fontWeight: 700,
                padding: '0 4px',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap'
              }}
            >
              {r.slotName}
            </button>
          );
        })}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <button
          className="dc-btn dc-btn-primary dc-btn-xs"
          disabled={!hasSegments}
          onClick={onTogglePlay}
        >
          {isPlaying ? <Pause size={12} /> : <Play size={12} fill="currentColor" />}
        </button>
        <input
          type="range"
          className="dc-slider"
          style={{ flex: 1, minWidth: 40 }}
          min={0}
          max={Math.max(0.1, totalDuration)}
          step={0.05}
          value={Math.min(totalDuration, playhead)}
          onChange={(e) => onSeek(Number(e.target.value))}
        />
      </div>
    </div>
  );
});

export const StitchWorkbench: React.FC = () => {
  const snapshot = useStudioStore((s) => s.snapshot);
  const setActiveModule = useStudioStore((s) => s.setActiveModule);
  const systemPrefersDark = useStudioStore((s) => s.systemPrefersDark);
  const selectedSlotID = useStudioStore((s) => s.selectedStitchSlotID);
  const setSelectedSlotID = useStudioStore((s) => s.setSelectedStitchSlotID);
  const selectedComboID = useStudioStore((s) => s.selectedStitchComboID);
  const setSelectedComboID = useStudioStore((s) => s.setSelectedStitchComboID);
  // Subscribe only to coarse stitch playback fields so 60 FPS playhead ticks never re-render StitchWorkbench (BUG-049)
  const stitchIsPlaying = useStudioStore((s) => s.stitchPlayback.isPlaying);
  const stitchPlayToken = useStudioStore((s) => s.stitchPlayback.playToken);
  const stitchSeekTime = useMemo(
    () => useStudioStore.getState().stitchPlayback.playhead,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stitchPlayToken]
  );
  const setStitchPlaying = useStudioStore((s) => s.setStitchPlaying);
  const seekStitchPlayhead = useStudioStore((s) => s.seekStitchPlayhead);
  const setStitchPlayheadTick = useStudioStore((s) => s.setStitchPlayheadTick);

  const stitchTrimTarget = useStudioStore((s) => s.stitchTrimTarget);
  const setStitchTrimTarget = useStudioStore((s) => s.setStitchTrimTarget);
  const stitchMontagePickerSlotID = useStudioStore((s) => s.stitchMontagePickerSlotID);
  const setStitchMontagePickerSlotID = useStudioStore((s) => s.setStitchMontagePickerSlotID);
  const stitchLibraryPickerSlotID = useStudioStore((s) => s.stitchLibraryPickerSlotID);
  const setStitchLibraryPickerSlotID = useStudioStore((s) => s.setStitchLibraryPickerSlotID);
  const stitchExportPickerSlotID = useStudioStore((s) => s.stitchExportPickerSlotID);
  const setStitchExportPickerSlotID = useStudioStore((s) => s.setStitchExportPickerSlotID);
  const stitchSaveToPoolTarget = useStudioStore((s) => s.stitchSaveToPoolTarget);
  const setStitchSaveToPoolTarget = useStudioStore((s) => s.setStitchSaveToPoolTarget);
  const stitchSharedPoolImportOpen = useStudioStore((s) => s.stitchSharedPoolImportOpen);
  const setStitchSharedPoolImportOpen = useStudioStore((s) => s.setStitchSharedPoolImportOpen);

  const project = getCurrentProject(snapshot);
  const isDark = resolveIsDark(snapshot?.displaySettings.appearance ?? '黑夜模式', systemPrefersDark);
  const palette = getPalette(isDark);

  const [bodyRef, bodySize] = useElementSize<HTMLDivElement>();
  const [stageRef, stageSize] = useElementSize<HTMLDivElement>();

  const [winSize, setWinSize] = useState({
    w: typeof window !== 'undefined' ? window.innerWidth : 1360,
    h: typeof window !== 'undefined' ? window.innerHeight : 840
  });
  const [leftW, setLeftW] = useState(() => loadSplitNum('stitchLeftWidth', 380));
  const [rightW, setRightW] = useState(() => loadSplitNum('stitchRightWidth', 370));
  const [addingCustomSlot, setAddingCustomSlot] = useState(false);
  const [newSlotName, setNewSlotName] = useState('');
  const [editingSlotMetaID, setEditingSlotMetaID] = useState<string | null>(null);
  const [editMetaDraft, setEditMetaDraft] = useState<{
    name: string;
    requirement: string;
    recommendedPoolCategory: StitchPoolCategory | '';
  }>({ name: '', requirement: '', recommendedPoolCategory: '' });
  const [templateTab, setTemplateTab] = useState<'builtin' | 'custom'>(() =>
    project?.stitch.activeTemplateKind === 'custom' ? 'custom' : 'builtin'
  );
  const [templateMenuOpen, setTemplateMenuOpen] = useState(false);
  const [customExportParentDir, setCustomExportParentDir] = useState('');
  const [customBatchName, setCustomBatchName] = useState('');
  const [randomCountDraft, setRandomCountDraft] = useState(() =>
    String(project?.stitch.randomCount ?? 10)
  );
  const [assetPickerTab, setAssetPickerTab] = useState<'pool' | 'library'>('pool');
  const [assetPickerCategory, setAssetPickerCategory] = useState<string>('全部');
  const [templateEditorState, setTemplateEditorState] = useState<{
    mode: 'create' | 'edit' | 'saveCurrent';
    editingTemplate?: CustomStitchTemplate;
  } | null>(null);
  const [pendingTemplateSwitch, setPendingTemplateSwitch] = useState<
    | { kind: 'builtin'; template: BuiltinStitchTemplate }
    | { kind: 'custom'; template: CustomStitchTemplate }
    | null
  >(null);
  const [dragOverSlotID, setDragOverSlotID] = useState<string | null>(null);

  // Clear stuck slot drop highlight on drag cancel / window blur / Escape / pointer release (BUG-075)
  useEffect(() => {
    if (!dragOverSlotID) return;
    const clear = () => setDragOverSlotID(null);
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
  }, [dragOverSlotID]);
  const [showTemplateBundleModal, setShowTemplateBundleModal] = useState(false);
  const [sendingToEffectsComboID, setSendingToEffectsComboID] = useState<string | null>(null);
  const [batchExporting, setBatchExporting] = useState(false);
  const stitchMountedRef = useRef(true);
  useEffect(() => {
    stitchMountedRef.current = true;
    return () => {
      stitchMountedRef.current = false;
    };
  }, []);

  const handleSendComboToEffects = async (comboID: string) => {
    if (sendingToEffectsComboID) return;
    const originProjectID = project?.id ?? null;
    setSendingToEffectsComboID(comboID);
    try {
      const snap = await runStudioAction(() =>
        window.dramacut.importStitchComboToEffects(comboID)
      );
      const liveStore = useStudioStore.getState();
      const liveProj =
        liveStore.snapshot?.library.projects[liveStore.snapshot.library.current]?.id ?? null;
      // Only auto-switch to Effects if user stayed in Stitch on the same project (BUG-016)
      if (
        snap &&
        !snap.issue &&
        !snap.locked &&
        stitchMountedRef.current &&
        liveStore.activeModule === 'stitch' &&
        (!originProjectID || liveProj === originProjectID)
      ) {
        setActiveModule('effects');
      }
    } finally {
      if (stitchMountedRef.current) {
        setSendingToEffectsComboID(null);
      }
    }
  };

  useEffect(() => {
    setCustomExportParentDir('');
    setCustomBatchName('');
    setAddingCustomSlot(false);
    setNewSlotName('');
    setEditingSlotMetaID(null);
    setTemplateMenuOpen(false);
    setTemplateEditorState(null);
    setPendingTemplateSwitch(null);
    setDragOverSlotID(null);
  }, [project?.id]);

  useEffect(() => {
    if (project) {
      setRandomCountDraft(String(project.stitch.randomCount));
    }
  }, [project?.id, project?.stitch.randomCount]);

  const slotCardRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const templateMenuWrapRef = useRef<HTMLDivElement | null>(null);
  const dragAnchorRef = useRef({ left: 380, right: 370 });
  const latestSplitRef = useRef({ left: leftW, right: rightW });

  useEffect(() => {
    const onResize = () => setWinSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    if (!templateMenuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (
        templateMenuWrapRef.current &&
        !templateMenuWrapRef.current.contains(e.target as Node | null)
      ) {
        setTemplateMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (isComposingEvent(e)) return;
      if (e.key === 'Escape') setTemplateMenuOpen(false);
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [templateMenuOpen]);

  const totalBodyW = Math.max(820, bodySize.width > 0 ? bodySize.width : winSize.w - 68);
  const totalBodyH = Math.max(400, bodySize.height > 0 ? bodySize.height : winSize.h - 84);
  const minCenterW = LayoutMetrics.minimumCenterWidth({
    totalWidth: totalBodyW,
    totalHeight: totalBodyH,
    stageHeight: stageSize.height > 0 ? stageSize.height : null,
    horizontalChrome: 34,
    videoWidth: 720,
    videoHeight: 1280,
    minLeft: 300,
    minRight: 300
  });
  const sideWidths = LayoutMetrics.resolveSideWidths({
    storedLeft: leftW,
    storedRight: rightW,
    minLeft: 300,
    minRight: 300,
    maxBudget: Math.max(600, totalBodyW - minCenterW - 16)
  });
  const currentCenterW = Math.max(minCenterW, totalBodyW - sideWidths.left - sideWidths.right - 16);
  const isTightVideoFit = currentCenterW <= minCenterW + 12;

  const beginLeftResize = () => {
    dragAnchorRef.current.left = sideWidths.left;
    dragAnchorRef.current.right = sideWidths.right;
    latestSplitRef.current.left = sideWidths.left;
    latestSplitRef.current.right = sideWidths.right;
    if (rightW !== sideWidths.right) setRightW(sideWidths.right);
  };
  const dragLeftTotal = (dx: number) => {
    const next = LayoutMetrics.clampDragSideWidth({
      startWidth: dragAnchorRef.current.left,
      otherSideWidth: dragAnchorRef.current.right,
      delta: dx,
      minWidth: 300,
      totalWidth: totalBodyW,
      minCenterWidth: minCenterW
    });
    latestSplitRef.current.left = next;
    setLeftW(next);
  };
  const beginRightResize = () => {
    dragAnchorRef.current.left = sideWidths.left;
    dragAnchorRef.current.right = sideWidths.right;
    latestSplitRef.current.left = sideWidths.left;
    latestSplitRef.current.right = sideWidths.right;
    if (leftW !== sideWidths.left) setLeftW(sideWidths.left);
  };
  const dragRightTotal = (dx: number) => {
    const next = LayoutMetrics.clampDragSideWidth({
      startWidth: dragAnchorRef.current.right,
      otherSideWidth: dragAnchorRef.current.left,
      delta: -dx,
      minWidth: 300,
      totalWidth: totalBodyW,
      minCenterWidth: minCenterW
    });
    latestSplitRef.current.right = next;
    setRightW(next);
  };
  const finishSideResize = () => {
    saveSplitNum('stitchLeftWidth', latestSplitRef.current.left);
    saveSplitNum('stitchRightWidth', latestSplitRef.current.right);
  };
  const snapCenterToVideo = () => {
    const tight = LayoutMetrics.tightFitSideWidths({
      currentLeft: sideWidths.left,
      currentRight: sideWidths.right,
      minLeft: 300,
      minRight: 300,
      totalWidth: totalBodyW,
      minCenterWidth: minCenterW
    });
    latestSplitRef.current.left = tight.left;
    latestSplitRef.current.right = tight.right;
    setLeftW(tight.left);
    setRightW(tight.right);
    saveSplitNum('stitchLeftWidth', tight.left);
    saveSplitNum('stitchRightWidth', tight.right);
  };
  const resetCenterWidths = () => {
    latestSplitRef.current.left = 380;
    latestSplitRef.current.right = 370;
    setLeftW(380);
    setRightW(370);
    saveSplitNum('stitchLeftWidth', 380);
    saveSplitNum('stitchRightWidth', 370);
  };
  const fittedVideoSize =
    stageSize.width > 0 && stageSize.height > 0
      ? LayoutMetrics.fittedVideoBox(stageSize.width, stageSize.height, 9 / 16)
      : null;

  const stitch = project?.stitch;
  const activeCombo: StitchCombination | null = useMemo(() => {
    if (!stitch) return null;
    return (
      stitch.combinations.find((c) => c.id === selectedComboID) ??
      stitch.combinations[0] ??
      null
    );
  }, [stitch, selectedComboID]);

  const activePlayerData = useMemo<{
    segments: SequenceSegment[];
    ranges: Array<{
      id: string;
      slotName: string;
      itemName: string;
      start: number;
      end: number;
      color: string;
    }>;
    totalDuration: number;
    slices: ReturnType<typeof resolveStitchItemSlices>;
  }>(() => {
    if (!activeCombo || !project) {
      return { segments: [], ranges: [], totalDuration: 0, slices: [] };
    }
    const segs: SequenceSegment[] = [];
    const ranges: Array<{
      id: string;
      slotName: string;
      itemName: string;
      start: number;
      end: number;
      color: string;
    }> = [];
    const allSlices: ReturnType<typeof resolveStitchItemSlices> = [];

    let cursor = 0;
    activeCombo.segments.forEach((seg, sIdx) => {
      try {
        const slices = resolveStitchItemSlices(seg.item, project.sources);
        const segStart = cursor;
        for (const sl of slices) {
          allSlices.push(sl);
          segs.push({
            id: `${seg.id}-${segs.length}`,
            path: sl.path,
            start: sl.start,
            end: sl.start + sl.duration,
            muted: sl.muted
          });
          cursor += sl.duration;
        }
        ranges.push({
          id: seg.id,
          slotName: seg.slotName,
          itemName: seg.item.name,
          start: segStart,
          end: cursor,
          color: slotColor(sIdx, palette)
        });
      } catch {
        // ignore unresolvable segment in preview estimation
      }
    });

    return { segments: segs, ranges, totalDuration: cursor, slices: allSlices };
  }, [activeCombo, project, palette]);

  // Precompute combination duration & sanitized filename outside 60 FPS playback renders (BUG-049)
  const includeProjInExport = Boolean(snapshot?.displaySettings.includeProjectNameInExport);
  const comboMetaMap = useMemo(() => {
    const map = new Map<string, { totalDur: number; filename: string }>();
    if (!project || !stitch) return map;
    for (const combo of stitch.combinations) {
      const totalDur = combinationTotalDuration(combo);
      const filename = StitchFilenameHelper.outputFileName(
        combo,
        project.name,
        stitch.namingMode,
        {
          includeProjectName: includeProjInExport,
          templateName: stitch.activeTemplateName,
          durationSeconds: totalDur
        }
      );
      map.set(combo.id, { totalDur, filename });
    }
    return map;
  }, [
    project,
    stitch,
    includeProjInExport
  ]);

  const comboVirtual = useVirtualList({
    itemCount: stitch?.combinations.length ?? 0,
    estimateItemHeight: 78,
    overscan: 6
  });

  if (!project || !snapshot || !stitch) return null;

  const targetSlot: StitchSlot | null =
    stitch.slots.find((s) => s.id === selectedSlotID) ?? stitch.slots[0] ?? null;
  const selectedCombos = stitch.combinations.filter((c) => c.selected);
  const customTemplates = snapshot.library.sharedStitchTemplates ?? [];
  const activeBuiltinTemplate =
    stitch.activeTemplateKind === 'builtin'
      ? getBuiltinStitchTemplateByID(stitch.activeTemplateID)
      : null;
  const activeCustomTemplate =
    stitch.activeTemplateKind === 'custom'
      ? customTemplates.find((t) => t.id === stitch.activeTemplateID) ?? null
      : null;
  const activeTemplateModified = activeBuiltinTemplate
    ? !doesSlotsMatchSpecs(stitch.slots, activeBuiltinTemplate.slots)
    : activeCustomTemplate
      ? !doesSlotsMatchSpecs(stitch.slots, activeCustomTemplate.slots)
      : false;

  const readiness = getStitchSlotsReadiness(stitch.slots);
  const totalExistingItems = stitch.slots.reduce((sum, s) => sum + s.items.length, 0);

  const focusAndScrollSlot = (slotID: string) => {
    setSelectedSlotID(slotID);
    const el = slotCardRefs.current[slotID];
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  };

  const beginEditSlotMeta = (slot: StitchSlot) => {
    setEditingSlotMetaID(slot.id);
    setEditMetaDraft({
      name: slot.name,
      requirement: slot.requirement ?? '',
      recommendedPoolCategory: slot.recommendedPoolCategory ?? ''
    });
  };

  const commitEditSlotMeta = async (slotID: string) => {
    const cleanName = editMetaDraft.name.trim();
    if (!cleanName) return;
    await runStudioAction(() =>
      window.dramacut.updateStitchSlotMeta(slotID, {
        name: cleanName,
        requirement: editMetaDraft.requirement,
        recommendedPoolCategory: editMetaDraft.recommendedPoolCategory || null
      })
    );
    setEditingSlotMetaID(null);
  };

  const requestApplyBuiltinTemplate = (tpl: BuiltinStitchTemplate) => {
    setTemplateMenuOpen(false);
    if (
      stitch.activeTemplateID === tpl.id &&
      !activeTemplateModified &&
      totalExistingItems === 0
    ) {
      return;
    }
    if (totalExistingItems > 0) {
      setPendingTemplateSwitch({ kind: 'builtin', template: tpl });
      return;
    }
    void runStudioAction(() => window.dramacut.applyStitchTemplate(tpl.templateKey, false));
  };

  const requestApplyCustomTemplate = (tpl: CustomStitchTemplate) => {
    setTemplateMenuOpen(false);
    if (
      stitch.activeTemplateID === tpl.id &&
      !activeTemplateModified &&
      totalExistingItems === 0
    ) {
      return;
    }
    if (totalExistingItems > 0) {
      setPendingTemplateSwitch({ kind: 'custom', template: tpl });
      return;
    }
    void runStudioAction(() => window.dramacut.applyCustomStitchTemplate(tpl.id, false));
  };

  const openAssetPickerForSlot = (slot: StitchSlot, tab: 'pool' | 'library') => {
    setSelectedSlotID(slot.id);
    setAssetPickerTab(tab);
    setAssetPickerCategory(tab === 'pool' ? slot.recommendedPoolCategory ?? '全部' : '全部');
    setStitchLibraryPickerSlotID(slot.id);
  };

  const pickLocalVideosForSlot = async (slot: StitchSlot) => {
    try {
      const paths = await window.dramacut.pickFilesOrFolders({
        title: `按要求选择视频导入到「${slot.name}」`,
        multiple: true,
        directories: true
      });
      if (paths.length > 0) {
        setSelectedSlotID(slot.id);
        await runStudioAction(() => window.dramacut.importPathsToStitchSlot(paths, slot.id));
      }
    } catch (err) {
      const errSnap = await window.dramacut.setStatusMessage(formatIPCError(err)).catch(() => null);
      if (errSnap) useStudioStore.getState().setSnapshot(errSnap);
    }
  };

  const handleDropToSlot = async (e: React.DragEvent<HTMLDivElement>, slot: StitchSlot) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    setDragOverSlotID(null);
    if (
      snapshot?.locked ||
      stitchTrimTarget ||
      stitchMontagePickerSlotID ||
      stitchLibraryPickerSlotID ||
      stitchExportPickerSlotID ||
      stitchSaveToPoolTarget ||
      stitchSharedPoolImportOpen ||
      showTemplateBundleModal ||
      templateEditorState ||
      pendingTemplateSwitch
    ) {
      return;
    }
    const droppedFiles = Array.from(e.dataTransfer.files);
    if (droppedFiles.length === 0) return;
    const paths = droppedFiles
      .map((f) => window.dramacut.getPathForDroppedFile(f))
      .filter(Boolean);
    if (paths.length === 0) {
      const snap = await window.dramacut
        .setStatusMessage('未能获取拖入文件的本地路径：请从系统文件管理器直接拖入本地视频文件。')
        .catch(() => null);
      if (snap) useStudioStore.getState().setSnapshot(snap);
      return;
    }
    setSelectedSlotID(slot.id);
    await runStudioAction(() => window.dramacut.importPathsToStitchSlot(paths, slot.id));
  };

  return (
    <div ref={bodyRef} style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', overflow: 'hidden' }}>
      {/* LEFT PANE: Compact Template Bar + Readiness Strip + Full-Height Guided Slots */}
      <div
        style={{
          width: sideWidths.left,
          flexShrink: 0,
          display: 'flex',
          flexDirection: 'column',
          background: 'var(--panel)',
          overflow: 'hidden',
          position: 'relative'
        }}
      >
        {/* 1. Compact Single-Row Template Bar + Popover */}
        <div
          ref={templateMenuWrapRef}
          style={{
            flexShrink: 0,
            position: 'relative',
            zIndex: 30
          }}
        >
          <div
            style={{
              height: 40,
              padding: '0 8px',
              borderBottom: '1px solid var(--border)',
              background: 'var(--surface)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 6
            }}
          >
            <button
              onClick={() => setTemplateMenuOpen((v) => !v)}
              title={`切换拼接槽位模版（当前：${stitch.activeTemplateName ?? '自定义槽位'}${activeTemplateModified ? ' · 已调整' : ''}）`}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                minWidth: 0,
                maxWidth: '100%',
                padding: '4px 7px',
                borderRadius: 6,
                border: templateMenuOpen ? '1px solid var(--accent)' : '1px solid var(--border)',
                background: 'var(--panel)',
                color: 'var(--text-primary)'
              }}
            >
              <LayoutTemplate size={13} color="var(--accent)" style={{ flexShrink: 0 }} />
              <strong className="truncate" style={{ fontSize: 12 }}>
                {stitch.activeTemplateName || '自定义槽位'}
              </strong>
              <span
                className="dc-badge"
                style={{
                  background: 'color-mix(in srgb, var(--accent) 14%, transparent)',
                  color: 'var(--accent)',
                  fontSize: 10,
                  padding: '1px 5px',
                  flexShrink: 0
                }}
              >
                {stitch.slots.length}槽
              </span>
              {activeTemplateModified && (
                <span
                  className="dc-badge"
                  style={{
                    background: 'color-mix(in srgb, var(--warning) 16%, transparent)',
                    color: 'var(--warning)',
                    fontSize: 9.5,
                    padding: '1px 4px',
                    flexShrink: 0
                  }}
                >
                  已调整
                </span>
              )}
              <ChevronDown
                size={12}
                color="var(--text-secondary)"
                style={{
                  flexShrink: 0,
                  transform: templateMenuOpen ? 'rotate(180deg)' : undefined,
                  transition: 'transform 0.14s ease'
                }}
              />
            </button>

            <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
              <button
                className="dc-btn dc-btn-xs"
                title="将当前槽位结构保存为可复用的自定义模版"
                onClick={() => {
                  setTemplateMenuOpen(false);
                  setTemplateEditorState({ mode: 'saveCurrent' });
                }}
              >
                <BookmarkPlus size={11} />
                存模版
              </button>
              <button
                className="dc-btn dc-btn-xs dc-btn-primary"
                title="按实际需求从零创建自定义槽位模版"
                onClick={() => {
                  setTemplateMenuOpen(false);
                  setTemplateEditorState({ mode: 'create' });
                }}
              >
                <Plus size={11} />
                新建
              </button>
            </div>
          </div>

          {/* Floating Template Dropdown Popover */}
          {templateMenuOpen && (
            <div
              style={{
                position: 'absolute',
                left: 8,
                right: 8,
                top: 44,
                zIndex: 40,
                borderRadius: 10,
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                boxShadow: '0 14px 36px rgba(0, 0, 0, 0.28)',
                padding: 8,
                display: 'flex',
                flexDirection: 'column',
                gap: 7,
                maxHeight: 'min(380px, calc(100vh - 180px))'
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <div
                  style={{
                    display: 'inline-flex',
                    padding: 2,
                    borderRadius: 6,
                    background: 'var(--panel)',
                    border: '1px solid var(--border)',
                    gap: 2
                  }}
                >
                  <button
                    className={`dc-btn dc-btn-xs ${templateTab === 'builtin' ? 'dc-btn-primary' : ''}`}
                    style={
                      templateTab === 'builtin'
                        ? undefined
                        : { border: 'none', background: 'transparent' }
                    }
                    onClick={() => setTemplateTab('builtin')}
                  >
                    内置模版 ({BUILTIN_STITCH_TEMPLATES.length})
                  </button>
                  <button
                    className={`dc-btn dc-btn-xs ${templateTab === 'custom' ? 'dc-btn-primary' : ''}`}
                    style={
                      templateTab === 'custom'
                        ? undefined
                        : { border: 'none', background: 'transparent' }
                    }
                    onClick={() => setTemplateTab('custom')}
                  >
                    自定义模版 ({customTemplates.length})
                  </button>
                </div>

                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <button
                    className="dc-btn dc-btn-xs"
                    title="导出或导入跨平台团队模板包 (.dramacut-tpl.zip)"
                    onClick={() => {
                      setTemplateMenuOpen(false);
                      setShowTemplateBundleModal(true);
                    }}
                  >
                    <Package size={11} />
                    模板包
                  </button>
                  <button
                    className="dc-btn dc-btn-xs"
                    style={{ padding: '2px 5px', border: 'none', background: 'transparent' }}
                    title="收起模版菜单"
                    onClick={() => setTemplateMenuOpen(false)}
                  >
                    <X size={13} />
                  </button>
                </div>
              </div>

              <div
                style={{
                  overflowY: 'auto',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5,
                  paddingRight: 2
                }}
              >
                {templateTab === 'builtin' ? (
                  BUILTIN_STITCH_TEMPLATES.map((tpl) => {
                    const isActive = stitch.activeTemplateID === tpl.id;
                    return (
                      <div
                        key={tpl.id}
                        onClick={() => requestApplyBuiltinTemplate(tpl)}
                        style={{
                          padding: '6px 8px',
                          borderRadius: 7,
                          cursor: 'pointer',
                          background: isActive
                            ? 'color-mix(in srgb, var(--accent) 12%, var(--card))'
                            : 'var(--card)',
                          border: isActive
                            ? '1px solid var(--accent)'
                            : '1px solid var(--border)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 3
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                            <strong className="truncate" style={{ fontSize: 11.5 }}>
                              {tpl.name}
                            </strong>
                            {tpl.badge && (
                              <span
                                className="dc-badge"
                                style={{
                                  fontSize: 9.5,
                                  padding: '1px 5px',
                                  background:
                                    tpl.templateKey === '五段口播转化'
                                      ? 'color-mix(in srgb, var(--accent) 18%, transparent)'
                                      : 'var(--card-secondary)',
                                  color:
                                    tpl.templateKey === '五段口播转化'
                                      ? 'var(--accent)'
                                      : 'var(--text-secondary)'
                                }}
                              >
                                {tpl.badge}
                              </span>
                            )}
                          </div>
                          <span
                            style={{
                              fontSize: 10,
                              fontWeight: 600,
                              color: isActive ? 'var(--accent)' : 'var(--text-tertiary)',
                              flexShrink: 0
                            }}
                          >
                            {isActive ? '当前使用' : '点击套用'}
                          </span>
                        </div>
                        <div
                          style={{
                            fontSize: 10.5,
                            color: 'var(--text-secondary)',
                            lineHeight: 1.35,
                            display: 'flex',
                            alignItems: 'center',
                            gap: 3,
                            flexWrap: 'wrap'
                          }}
                        >
                          {tpl.slots.map((s, idx) => (
                            <React.Fragment key={`${tpl.id}-${idx}`}>
                              <span>{s.name}</span>
                              {idx < tpl.slots.length - 1 && (
                                <ArrowRight size={9} color="var(--text-tertiary)" />
                              )}
                            </React.Fragment>
                          ))}
                        </div>
                      </div>
                    );
                  })
                ) : (
                  <>
                    {activeCustomTemplate && activeTemplateModified && (
                      <div
                        style={{
                          padding: '6px 8px',
                          borderRadius: 6,
                          background: 'color-mix(in srgb, var(--warning) 10%, var(--card))',
                          border: '1px solid color-mix(in srgb, var(--warning) 35%, transparent)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6
                        }}
                      >
                        <span style={{ fontSize: 10.5, color: 'var(--warning)' }}>
                          「{activeCustomTemplate.name}」槽位已调整
                        </span>
                        <button
                          className="dc-btn dc-btn-xs dc-btn-primary"
                          onClick={() =>
                            void runStudioAction(() =>
                              window.dramacut.saveCustomStitchTemplate({
                                id: activeCustomTemplate.id,
                                name: activeCustomTemplate.name,
                                description: activeCustomTemplate.description,
                                slots: stitch.slots.map((s) => ({
                                  name: s.name,
                                  requirement: s.requirement ?? '',
                                  recommendedPoolCategory: s.recommendedPoolCategory
                                })),
                                applyAfterSave: false
                              })
                            )
                          }
                        >
                          同步更新模版
                        </button>
                      </div>
                    )}

                    {customTemplates.length === 0 ? (
                      <div
                        style={{
                          padding: '10px 8px',
                          borderRadius: 7,
                          background: 'var(--card)',
                          border: '1px dashed var(--border)',
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: 'center',
                          gap: 6,
                          textAlign: 'center'
                        }}
                      >
                        <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                          按实际投放需求自由定义槽位数量与要求，保存后跨项目一键复用
                        </div>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'center' }}>
                          <button
                            className="dc-btn dc-btn-xs dc-btn-primary"
                            onClick={() => {
                              setTemplateMenuOpen(false);
                              setTemplateEditorState({ mode: 'create' });
                            }}
                          >
                            <Plus size={11} />
                            创建自定义模版
                          </button>
                          <button
                            className="dc-btn dc-btn-xs"
                            onClick={() => {
                              setTemplateMenuOpen(false);
                              setTemplateEditorState({ mode: 'saveCurrent' });
                            }}
                          >
                            <BookmarkPlus size={11} />
                            保存当前槽位为模版
                          </button>
                        </div>
                      </div>
                    ) : (
                      customTemplates.map((tpl) => {
                        const isActive = stitch.activeTemplateID === tpl.id;
                        return (
                          <div
                            key={tpl.id}
                            style={{
                              padding: '6px 8px',
                              borderRadius: 7,
                              background: isActive
                                ? 'color-mix(in srgb, var(--accent) 12%, var(--card))'
                                : 'var(--card)',
                              border: isActive
                                ? '1px solid var(--accent)'
                                : '1px solid var(--border)',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 4
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 5 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                                <strong className="truncate" style={{ fontSize: 11.5 }}>
                                  {tpl.name}
                                </strong>
                                <span
                                  className="dc-badge"
                                  style={{
                                    fontSize: 9.5,
                                    padding: '1px 5px',
                                    background: 'var(--card-secondary)',
                                    color: 'var(--text-secondary)'
                                  }}
                                >
                                  {tpl.slots.length}槽位
                                </span>
                                {isActive && (
                                  <span
                                    className="dc-badge"
                                    style={{
                                      fontSize: 9.5,
                                      padding: '1px 5px',
                                      background: 'color-mix(in srgb, var(--accent) 18%, transparent)',
                                      color: 'var(--accent)'
                                    }}
                                  >
                                    使用中
                                  </span>
                                )}
                              </div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 3, flexShrink: 0 }}>
                                <button
                                  className={`dc-btn dc-btn-xs ${isActive ? '' : 'dc-btn-primary'}`}
                                  style={{ padding: '2px 6px', fontSize: 10.5 }}
                                  onClick={() => requestApplyCustomTemplate(tpl)}
                                >
                                  套用
                                </button>
                                <button
                                  className="dc-btn dc-btn-xs"
                                  title="编辑此自定义模版"
                                  style={{ padding: '2px 5px' }}
                                  onClick={() => {
                                    setTemplateMenuOpen(false);
                                    setTemplateEditorState({ mode: 'edit', editingTemplate: tpl });
                                  }}
                                >
                                  <Pencil size={10} />
                                </button>
                                <button
                                  className="dc-btn dc-btn-xs"
                                  title="复制一份模版"
                                  style={{ padding: '2px 5px' }}
                                  onClick={() =>
                                    void runStudioAction(() =>
                                      window.dramacut.duplicateCustomStitchTemplate(tpl.id)
                                    )
                                  }
                                >
                                  <Copy size={10} />
                                </button>
                                <button
                                  className="dc-btn dc-btn-xs dc-btn-danger"
                                  title="删除此自定义模版"
                                  style={{ padding: '2px 5px' }}
                                  onClick={() =>
                                    void runStudioAction(() =>
                                      window.dramacut.deleteCustomStitchTemplate(tpl.id)
                                    )
                                  }
                                >
                                  <Trash2 size={10} />
                                </button>
                              </div>
                            </div>
                            {tpl.description && (
                              <div className="truncate" style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>
                                {tpl.description}
                              </div>
                            )}
                            <div
                              style={{
                                fontSize: 10.5,
                                color: 'var(--text-secondary)',
                                display: 'flex',
                                alignItems: 'center',
                                gap: 3,
                                flexWrap: 'wrap'
                              }}
                            >
                              {tpl.slots.map((s, idx) => (
                                <React.Fragment key={`${tpl.id}-s-${idx}`}>
                                  <span>{s.name}</span>
                                  {idx < tpl.slots.length - 1 && (
                                    <ArrowRight size={9} color="var(--text-tertiary)" />
                                  )}
                                </React.Fragment>
                              ))}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </>
                )}
              </div>
            </div>
          )}
        </div>

        {/* 2. Compact Single-Row Assembly Readiness Strip */}
        <div
          style={{
            flexShrink: 0,
            minHeight: 30,
            padding: '4px 10px',
            borderBottom: '1px solid var(--border)',
            background: 'var(--panel)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 6
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flex: 1 }}>
            <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
              装配 {readiness.readySlots}/{readiness.totalSlots}
            </span>
            <div
              style={{
                width: 38,
                height: 4,
                borderRadius: 999,
                background: 'var(--card-secondary)',
                overflow: 'hidden',
                flexShrink: 0
              }}
            >
              <div
                style={{
                  height: '100%',
                  width: `${
                    readiness.totalSlots > 0
                      ? Math.round((readiness.readySlots / readiness.totalSlots) * 100)
                      : 0
                  }%`,
                  background: readiness.allReady ? 'var(--success)' : 'var(--accent)',
                  transition: 'width 0.18s ease'
                }}
              />
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 3, overflowX: 'auto' }}>
              {stitch.slots.map((slot, idx) => {
                const color = slotColor(idx, palette);
                const enabledCount = slot.items.filter((i) => i.enabled).length;
                const isReady = enabledCount > 0;
                const isSelected = targetSlot?.id === slot.id;
                return (
                  <button
                    key={slot.id}
                    onClick={() => focusAndScrollSlot(slot.id)}
                    title={
                      isReady
                        ? `${idx + 1}. ${slot.name}：已启用 ${enabledCount} 条视频`
                        : `${idx + 1}. ${slot.name}：尚未添加启用视频，点击定位`
                    }
                    className="mono"
                    style={{
                      width: 19,
                      height: 19,
                      borderRadius: 999,
                      fontSize: 10,
                      fontWeight: 700,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                      background: isReady ? color : 'var(--card)',
                      color: isReady ? contrastTextForHex(color) : isSelected ? color : 'var(--text-secondary)',
                      border:
                        isReady || isSelected
                          ? `1.5px solid ${color}`
                          : '1.5px dashed var(--border)'
                    }}
                  >
                    {isReady ? <Check size={10} strokeWidth={3} /> : idx + 1}
                  </button>
                );
              })}
            </div>
          </div>

          {readiness.allReady ? (
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 3,
                fontSize: 11,
                fontWeight: 600,
                color: 'var(--success)',
                whiteSpace: 'nowrap',
                flexShrink: 0
              }}
            >
              <CheckCircle2 size={11} />
              可拼{' '}
              {readiness.totalCombinations >= 999_999
                ? '999,999+'
                : readiness.totalCombinations.toLocaleString()}{' '}
              条
            </span>
          ) : (
            <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--warning)', whiteSpace: 'nowrap', flexShrink: 0 }}>
              差 {readiness.missingSlots.length} 槽
            </span>
          )}
        </div>

        {/* 3. Full-Height Scrollable Compact Slot Cards */}
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
          {stitch.slots.map((slot, idx) => {
            const color = slotColor(idx, palette);
            const isSelected = targetSlot?.id === slot.id;
            const enabledCount = slot.items.filter((i) => i.enabled).length;
            const isReady = enabledCount > 0;
            const isEditingMeta = editingSlotMetaID === slot.id;
            const isDragOver = dragOverSlotID === slot.id;

            return (
              <div
                key={slot.id}
                ref={(el) => {
                  slotCardRefs.current[slot.id] = el;
                }}
                className={`dc-stitch-slot-card${isDragOver ? ' drop-highlight' : ''}`}
                data-selected={isSelected ? 'true' : 'false'}
                data-editing={isEditingMeta ? 'true' : 'false'}
                onClick={() => setSelectedSlotID(slot.id)}
                onDragOver={(e) => {
                  if (e.dataTransfer.types.includes('Files')) {
                    e.preventDefault();
                    e.stopPropagation();
                    if (dragOverSlotID !== slot.id) setDragOverSlotID(slot.id);
                  }
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setDragOverSlotID((cur) => (cur === slot.id ? null : cur));
                  }
                }}
                onDrop={(e) => void handleDropToSlot(e, slot)}
                style={{
                  borderRadius: 8,
                  background: 'var(--card)',
                  border: isSelected ? `1px solid ${color}` : '1px solid var(--border)',
                  borderLeft: `4px solid ${color}`,
                  boxShadow: isSelected
                    ? `0 2px 8px color-mix(in srgb, ${color} 14%, transparent)`
                    : undefined,
                  padding: '7px 9px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5
                }}
              >
                {/* Slot Header Row */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, flex: 1 }}>
                    <span
                      className="mono"
                      style={{
                        padding: '1px 5px',
                        borderRadius: 4,
                        fontSize: 10,
                        fontWeight: 700,
                        background: `color-mix(in srgb, ${color} 18%, transparent)`,
                        color,
                        flexShrink: 0
                      }}
                    >
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                    <strong
                      className="truncate"
                      style={{ fontSize: 12, cursor: 'text' }}
                      title="双击编辑槽位名称与视频要求"
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        beginEditSlotMeta(slot);
                      }}
                    >
                      {slot.name}
                    </strong>
                    <span
                      className="dc-badge"
                      style={{
                        fontSize: 9.5,
                        padding: '1px 5px',
                        flexShrink: 0,
                        background: isReady
                          ? 'color-mix(in srgb, var(--success) 16%, transparent)'
                          : 'color-mix(in srgb, var(--warning) 16%, transparent)',
                        color: isReady ? 'var(--success)' : 'var(--warning)'
                      }}
                    >
                      {isReady
                        ? slot.items.length === enabledCount
                          ? `✓ ${enabledCount}条`
                          : `✓ ${enabledCount}/${slot.items.length}`
                        : '待添加'}
                    </span>
                  </div>

                  <div className="dc-slot-hover-actions" style={{ display: 'flex', gap: 2, flexShrink: 0 }}>
                    <button
                      className="dc-btn dc-btn-xs"
                      title="编辑槽位名称与视频要求"
                      style={{ padding: '2px 4px', border: 'none', background: 'transparent' }}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (isEditingMeta) {
                          setEditingSlotMetaID(null);
                        } else {
                          beginEditSlotMeta(slot);
                        }
                      }}
                    >
                      <Pencil size={10.5} />
                    </button>
                    <button
                      className="dc-btn dc-btn-xs"
                      title="上移槽位"
                      style={{ padding: '2px 4px', border: 'none', background: 'transparent' }}
                      disabled={idx === 0}
                      onClick={(e) => {
                        e.stopPropagation();
                        void runStudioAction(() => window.dramacut.moveStitchSlot(slot.id, -1));
                      }}
                    >
                      <ArrowUp size={10.5} />
                    </button>
                    <button
                      className="dc-btn dc-btn-xs"
                      title="下移槽位"
                      style={{ padding: '2px 4px', border: 'none', background: 'transparent' }}
                      disabled={idx === stitch.slots.length - 1}
                      onClick={(e) => {
                        e.stopPropagation();
                        void runStudioAction(() => window.dramacut.moveStitchSlot(slot.id, 1));
                      }}
                    >
                      <ArrowDown size={10.5} />
                    </button>
                    {slot.items.length > 0 && (
                      <button
                        className="dc-btn dc-btn-xs"
                        title="清空此槽位视频（可撤销）"
                        style={{ padding: '2px 4px', border: 'none', background: 'transparent' }}
                        onClick={(e) => {
                          e.stopPropagation();
                          void runStudioAction(() => window.dramacut.clearStitchSlotItems(slot.id));
                        }}
                      >
                        <Eraser size={10.5} />
                      </button>
                    )}
                    <button
                      className="dc-btn dc-btn-xs"
                      title="删除槽位"
                      style={{ padding: '2px 4px', border: 'none', background: 'transparent', color: 'var(--danger)' }}
                      disabled={stitch.slots.length <= 1}
                      onClick={(e) => {
                        e.stopPropagation();
                        void runStudioAction(() => window.dramacut.removeStitchSlot(slot.id));
                      }}
                    >
                      <Trash2 size={10.5} />
                    </button>
                  </div>
                </div>

                  {/* Inline Meta Editor */}
                  {isEditingMeta ? (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      style={{
                        padding: 7,
                        borderRadius: 6,
                        background: 'var(--panel)',
                        border: '1px solid var(--border)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 5
                      }}
                    >
                      <input
                        className="dc-input"
                        autoFocus
                        value={editMetaDraft.name}
                        onChange={(e) =>
                          setEditMetaDraft((d) => ({ ...d, name: e.target.value }))
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.nativeEvent.isComposing) void commitEditSlotMeta(slot.id);
                          if (e.key === 'Escape') setEditingSlotMetaID(null);
                        }}
                        placeholder="槽位名称"
                      />
                      <input
                        className="dc-input"
                        style={{ fontSize: 11 }}
                        value={editMetaDraft.requirement}
                        onChange={(e) =>
                          setEditMetaDraft((d) => ({ ...d, requirement: e.target.value }))
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.nativeEvent.isComposing) void commitEditSlotMeta(slot.id);
                          if (e.key === 'Escape') setEditingSlotMetaID(null);
                        }}
                        placeholder="视频内容要求提示（可选）"
                      />
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                        <select
                          className="dc-select"
                          style={{ flex: 1, fontSize: 11 }}
                          value={editMetaDraft.recommendedPoolCategory}
                          onChange={(e) =>
                            setEditMetaDraft((d) => ({
                              ...d,
                              recommendedPoolCategory: e.target.value as StitchPoolCategory | ''
                            }))
                          }
                        >
                          <option value="">推荐公共池：不限定</option>
                          {STITCH_POOL_CATEGORIES.map((cat) => (
                            <option key={cat} value={cat}>
                              推荐公共池：{cat}
                            </option>
                          ))}
                        </select>
                        <button
                          className="dc-btn dc-btn-xs"
                          onClick={() => setEditingSlotMetaID(null)}
                        >
                          取消
                        </button>
                        <button
                          className="dc-btn dc-btn-xs dc-btn-primary"
                          disabled={!editMetaDraft.name.trim()}
                          onClick={() => void commitEditSlotMeta(slot.id)}
                        >
                          保存
                        </button>
                      </div>
                    </div>
                  ) : slot.requirement ? (
                    <div
                      className="truncate"
                      onClick={(e) => {
                        e.stopPropagation();
                        beginEditSlotMeta(slot);
                      }}
                      title={`要求：${slot.requirement}（点击修改）`}
                      style={{
                        fontSize: 11,
                        color: 'var(--text-secondary)',
                        lineHeight: 1.35,
                        cursor: 'pointer'
                      }}
                    >
                      {slot.requirement}
                    </div>
                  ) : isSelected ? (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        beginEditSlotMeta(slot);
                      }}
                      style={{
                        textAlign: 'left',
                        fontSize: 11,
                        color: 'var(--text-tertiary)',
                        padding: '1px 0'
                      }}
                    >
                      + 添加槽位视频要求说明…
                    </button>
                  ) : (
                    <div className="truncate" style={{ fontSize: 11, color: 'var(--text-tertiary)', lineHeight: 1.35 }}>
                      支持直接拖入本地视频到此槽位
                    </div>
                  )}

                  {/* Unified Single-Row Import Bar (replaces redundant empty drop zone) */}
                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
                    <button
                      className="dc-btn dc-btn-xs"
                      style={{
                        padding: '2px 6px',
                        borderStyle: slot.items.length === 0 ? 'dashed' : 'solid'
                      }}
                      title={`点击选择本地视频，或直接拖入文件到「${slot.name}」卡片任意位置`}
                      onClick={async (e) => {
                        e.stopPropagation();
                        await pickLocalVideosForSlot(slot);
                      }}
                    >
                      <Upload size={11} />
                      本地/拖入
                    </button>
                    <button
                      className="dc-btn dc-btn-xs"
                      style={{ padding: '2px 6px' }}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedSlotID(slot.id);
                        setStitchMontagePickerSlotID(slot.id);
                      }}
                    >
                      <Sparkles size={11} />
                      混剪
                    </button>
                    <button
                      className="dc-btn dc-btn-xs"
                      style={{ padding: '2px 6px' }}
                      disabled={project.exports.length === 0}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedSlotID(slot.id);
                        setStitchExportPickerSlotID(slot.id);
                      }}
                    >
                      成品
                    </button>
                    <button
                      className="dc-btn dc-btn-xs"
                      style={{ padding: '2px 6px' }}
                      onClick={(e) => {
                        e.stopPropagation();
                        openAssetPickerForSlot(slot, 'library');
                      }}
                    >
                      素材库
                    </button>
                    <button
                      className="dc-btn dc-btn-xs"
                      style={{
                        padding: '2px 6px',
                        borderColor: `color-mix(in srgb, ${color} 45%, transparent)`,
                        background: `color-mix(in srgb, ${color} 8%, transparent)`,
                        color
                      }}
                      title={
                        slot.recommendedPoolCategory
                          ? `打开跨项目公共素材池（自动定位「${slot.recommendedPoolCategory}」分类）`
                          : '从跨项目公共素材池选取视频'
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        openAssetPickerForSlot(slot, 'pool');
                      }}
                    >
                      <Layers size={11} />
                      {slot.recommendedPoolCategory
                        ? `池·${
                            slot.recommendedPoolCategory.length > 4
                              ? slot.recommendedPoolCategory.slice(0, 4)
                              : slot.recommendedPoolCategory
                          }`
                        : '公共池'}
                    </button>
                  </div>

                  {/* Active Drag-Over Feedback */}
                  {isDragOver && (
                    <div
                      style={{
                        padding: '5px 8px',
                        borderRadius: 6,
                        border: `1px dashed ${color}`,
                        background: `color-mix(in srgb, ${color} 12%, var(--panel))`,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 5,
                        fontSize: 11,
                        fontWeight: 600,
                        color
                      }}
                    >
                      <Upload size={11} />
                      <span>松开鼠标导入到「{slot.name}」</span>
                    </div>
                  )}

                  {/* Slot items */}
                  {slot.items.length > 0 && (
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                        paddingTop: 5,
                        borderTop: '1px solid var(--border)'
                      }}
                    >
                      {slot.items.map((item) => {
                        const eff = stitchItemEffectiveRange(item);
                        return (
                          <div
                            key={item.id}
                            style={{
                              padding: '4px 6px',
                              borderRadius: 6,
                              background: 'var(--panel)',
                              border: '1px solid var(--border)',
                              opacity: item.enabled ? 1 : 0.5,
                              display: 'flex',
                              alignItems: 'center',
                              gap: 6
                            }}
                          >
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                void runStudioAction(() => window.dramacut.toggleStitchItemEnabled(slot.id, item.id));
                              }}
                              style={{ color: item.enabled ? 'var(--accent)' : 'var(--text-tertiary)' }}
                            >
                              {item.enabled ? <CheckSquare size={13} /> : <Square size={13} />}
                            </button>

                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div className="truncate" style={{ fontSize: 11.5, fontWeight: 500 }}>
                                {item.name}
                              </div>
                              <div style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>
                                {eff.duration.toFixed(1)}s {eff.isTrimmed ? '(已裁剪)' : ''} ·{' '}
                                {stitchItemAspectText(item)} · {item.sourceBadge}
                              </div>
                            </div>

                            <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
                              <button
                                className="dc-btn dc-btn-xs"
                                title={item.muted ? '取消静音' : '静音此片段'}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void runStudioAction(() => window.dramacut.toggleStitchItemMuted(slot.id, item.id));
                                }}
                              >
                                {item.muted ? <VolumeX size={11} color="var(--danger)" /> : <Volume2 size={11} />}
                              </button>
                              <button
                                className="dc-btn dc-btn-xs"
                                title={eff.isTrimmed ? '调整或还原裁剪' : '裁剪此片段'}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setStitchTrimTarget({ slotID: slot.id, itemID: item.id });
                                }}
                              >
                                <Scissors size={11} color={eff.isTrimmed ? 'var(--accent)' : undefined} />
                              </button>
                              {item.payload.kind === 'videoFile' && (
                                <button
                                  className="dc-btn dc-btn-xs"
                                  title="存入跨项目公共素材池"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setStitchSaveToPoolTarget({ slotID: slot.id, itemID: item.id });
                                  }}
                                >
                                  <Save size={11} />
                                </button>
                              )}
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void runStudioAction(() => window.dramacut.removeStitchItem(slot.id, item.id));
                                }}
                                style={{ color: 'var(--text-tertiary)', padding: 2 }}
                              >
                                <Trash2 size={11} />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}

          {/* Inline Add Custom Slot at End of List */}
          {addingCustomSlot ? (
            <div
              style={{
                padding: 7,
                borderRadius: 8,
                border: '1px solid var(--accent)',
                background: 'var(--surface)',
                display: 'flex',
                gap: 5,
                alignItems: 'center'
              }}
            >
              <input
                className="dc-input"
                autoFocus
                style={{ padding: '4px 8px', fontSize: 11.5 }}
                placeholder="输入槽位名称（如：展示到账 / 福利引导）"
                value={newSlotName}
                onChange={(e) => setNewSlotName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing && newSlotName.trim()) {
                    void runStudioAction(() => window.dramacut.addStitchSlot(newSlotName.trim()));
                    setNewSlotName('');
                    setAddingCustomSlot(false);
                  } else if (e.key === 'Escape') {
                    setAddingCustomSlot(false);
                    setNewSlotName('');
                  }
                }}
              />
              <button
                className="dc-btn dc-btn-xs dc-btn-primary"
                disabled={!newSlotName.trim()}
                onClick={() => {
                  void runStudioAction(() => window.dramacut.addStitchSlot(newSlotName.trim()));
                  setNewSlotName('');
                  setAddingCustomSlot(false);
                }}
              >
                添加
              </button>
              <button
                className="dc-btn dc-btn-xs"
                onClick={() => {
                  setAddingCustomSlot(false);
                  setNewSlotName('');
                }}
              >
                取消
              </button>
            </div>
          ) : (
            <button
              onClick={() => setAddingCustomSlot(true)}
              style={{
                width: '100%',
                padding: '7px 10px',
                borderRadius: 8,
                border: '1px dashed var(--border)',
                color: 'var(--text-secondary)',
                fontSize: 11.5,
                fontWeight: 500,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 5,
                background: 'transparent'
              }}
            >
              <Plus size={12} />
              按需新增自定义槽位
            </button>
          )}
        </div>
      </div>

      <VerticalSplitHandle
        onDragStart={beginLeftResize}
        onDragTotal={dragLeftTotal}
        onDragEnd={finishSideResize}
        onReset={() => {
          setLeftW(380);
          latestSplitRef.current.left = 380;
          saveSplitNum('stitchLeftWidth', 380);
        }}
      />

      {/* CENTER: Multi-Segment 9:16 Theater */}
      <div
        style={{
          flex: 1,
          minWidth: minCenterW,
          display: 'flex',
          flexDirection: 'column',
          padding: 10,
          gap: 8,
          background: 'var(--window-bg)',
          overflow: 'hidden'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', rowGap: 4, columnGap: 6 }}>
          <span className="truncate" style={{ fontSize: 12, fontWeight: 600, minWidth: 80, flex: '1 1 110px' }}>
            {activeCombo
              ? `预览组合 #${String(activeCombo.index).padStart(2, '0')} · 共 ${activeCombo.segments.length} 段`
              : '请在两侧配置槽位素材并生成拼装组合'}
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0, flexWrap: 'wrap' }}>
            {activeCombo && (
              <button
                className="dc-btn dc-btn-xs dc-btn-primary"
                disabled={sendingToEffectsComboID !== null}
                title="将当前拼接组合导出/复用并送入特效台（自动携带槽位时间边界）"
                onClick={() => void handleSendComboToEffects(activeCombo.id)}
              >
                {sendingToEffectsComboID === activeCombo.id ? (
                  <Loader2 size={11} className="dc-spin" />
                ) : (
                  <Wand2 size={11} />
                )}
                送去加特效
              </button>
            )}
            <button
              className="dc-btn dc-btn-xs"
              title={isTightVideoFit ? '恢复默认分栏比例' : '收窄播放区至紧贴视频宽度，消除两侧黑边'}
              onClick={isTightVideoFit ? resetCenterWidths : snapCenterToVideo}
            >
              {isTightVideoFit ? <Maximize2 size={11} /> : <Minimize2 size={11} />}
              {isTightVideoFit ? '还原比例' : '紧贴视频'}
            </button>
            <StitchPlayheadClock totalDuration={activePlayerData.totalDuration} />
          </div>
        </div>

        <div
          ref={stageRef}
          style={{
            position: 'relative',
            flex: 1,
            minHeight: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'var(--stage-bg)',
            borderRadius: 10,
            border: '1px solid var(--border)',
            overflow: 'hidden',
            padding: 6
          }}
        >
          <StageEdgeHandle
            side="left"
            onDragStart={beginLeftResize}
            onDragTotal={dragLeftTotal}
            onDragEnd={finishSideResize}
            onDoubleClick={snapCenterToVideo}
          />
          <StageEdgeHandle
            side="right"
            onDragStart={beginRightResize}
            onDragTotal={dragRightTotal}
            onDragEnd={finishSideResize}
            onDoubleClick={snapCenterToVideo}
          />
          <div
            style={
              fittedVideoSize
                ? { width: fittedVideoSize.width, height: fittedVideoSize.height, flexShrink: 0 }
                : { height: '100%', aspectRatio: '9 / 16', maxWidth: '100%', maxHeight: '100%' }
            }
          >
            <SequencePlayer
              segments={activePlayerData.segments}
              isPlaying={stitchIsPlaying}
              seekTime={stitchSeekTime}
              seekToken={stitchPlayToken}
              aspectBlurBackdrop={stitch.aspectFit === '模糊填充'}
              emptyText="请先向左侧槽位导入片段，再点击右侧「生成拼装组合」预览"
              onPlayheadUpdate={(t, idx) => setStitchPlayheadTick(t, idx)}
              onEnded={() => setStitchPlaying(false)}
              onRequestFallbackProxy={async () => {
                if (activePlayerData.slices.length === 0) return null;
                return window.dramacut.renderCompatibleStitchPreview(
                  activePlayerData.slices,
                  stitch.aspectFit,
                  stitch.resolution
                );
              }}
            />
          </div>
        </div>

        {/* Color-Coded Segment Track */}
        <StitchTransportTrack
          ranges={activePlayerData.ranges}
          totalDuration={activePlayerData.totalDuration}
          hasSegments={activePlayerData.segments.length > 0}
          isPlaying={stitchIsPlaying}
          onTogglePlay={() => setStitchPlaying(!stitchIsPlaying)}
          onSeek={seekStitchPlayhead}
        />
      </div>

      <VerticalSplitHandle
        onDragStart={beginRightResize}
        onDragTotal={dragRightTotal}
        onDragEnd={finishSideResize}
        onReset={() => {
          setRightW(370);
          latestSplitRef.current.right = 370;
          saveSplitNum('stitchRightWidth', 370);
        }}
      />

      {/* RIGHT: Combination Generator & Settings */}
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
        <div style={{ padding: 10, borderBottom: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <strong style={{ fontSize: 12.5 }}>裂变组合与导出 ({stitch.combinations.length})</strong>
            <button
              className="dc-btn dc-btn-primary dc-btn-xs"
              onClick={() => void runStudioAction(() => window.dramacut.regenerateStitchCombinations())}
            >
              <RefreshCw size={11} />
              生成组合
            </button>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 6 }}>
            <select
              className="dc-select"
              value={stitch.generationMode}
              onChange={(e) =>
                void runStudioAction(() =>
                  window.dramacut.updateStitchSettings(
                    { generationMode: e.target.value as StitchGenerationMode },
                    true
                  )
                )
              }
            >
              {STITCH_GENERATION_MODES.map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
            {stitch.generationMode === '随机均衡抽取' && (
              <input
                type="number"
                className="dc-input mono"
                style={{ width: 68 }}
                min={1}
                max={300}
                value={randomCountDraft}
                onChange={(e) => setRandomCountDraft(e.target.value)}
                onBlur={() => {
                  if (randomCountDraft.trim() === '') {
                    setRandomCountDraft(String(stitch.randomCount));
                    return;
                  }
                  const parsed = Math.round(Number(randomCountDraft));
                  const next = Number.isFinite(parsed)
                    ? Math.max(1, Math.min(300, parsed))
                    : stitch.randomCount;
                  setRandomCountDraft(String(next));
                  if (next !== stitch.randomCount) {
                    void runStudioAction(() =>
                      window.dramacut.updateStitchSettings({ randomCount: next }, false)
                    );
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    (e.currentTarget as HTMLInputElement).blur();
                  }
                }}
              />
            )}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
            <select
              className="dc-select"
              value={stitch.aspectFit}
              onChange={(e) =>
                void runStudioAction(() =>
                  window.dramacut.updateStitchSettings({ aspectFit: e.target.value as StitchAspectFitMode })
                )
              }
            >
              {STITCH_ASPECT_FIT_MODES.map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
            <select
              className="dc-select"
              value={stitch.resolution}
              onChange={(e) =>
                void runStudioAction(() =>
                  window.dramacut.updateStitchSettings({ resolution: e.target.value as any })
                )
              }
            >
              {EXPORT_RESOLUTIONS.map((r) => (
                <option key={r} value={r}>{r}</option>
              ))}
            </select>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5 }}>
              <input
                type="checkbox"
                checked={stitch.normalizeAudio}
                onChange={(e) =>
                  void runStudioAction(() =>
                    window.dramacut.updateStitchSettings({ normalizeAudio: e.target.checked })
                  )
                }
              />
              统一响度 (-18 dBFS)
            </label>
            <select
              className="dc-select"
              style={{ fontSize: 11 }}
              value={stitch.namingMode}
              onChange={(e) =>
                void runStudioAction(() =>
                  window.dramacut.updateStitchSettings({ namingMode: e.target.value as StitchNamingMode })
                )
              }
            >
              {STITCH_NAMING_MODES.map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
          </div>

          {/* Anti-duplicate / Ad-platform Dedup Controls (default: off) */}
          <div
            style={{
              padding: '6px 8px',
              borderRadius: 6,
              background: 'var(--card)',
              border:
                (stitch.dedupProfile ?? 'off') !== 'off'
                  ? '1px solid color-mix(in srgb, var(--accent) 42%, var(--border))'
                  : '1px solid var(--border)',
              display: 'flex',
              flexDirection: 'column',
              gap: 5
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 600 }}>
                <Shield
                  size={12}
                  color={(stitch.dedupProfile ?? 'off') !== 'off' ? 'var(--accent)' : 'var(--text-tertiary)'}
                />
                防搬运去重
              </span>
              <select
                className="dc-select"
                style={{ fontSize: 11, padding: '2px 6px' }}
                value={stitch.dedupProfile ?? 'off'}
                onChange={(e) =>
                  void runStudioAction(() =>
                    window.dramacut.updateStitchSettings({
                      dedupProfile: e.target.value as DedupProfile
                    })
                  )
                }
              >
                {DEDUP_PROFILES.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.shortLabel}
                    {p.id === 'off' ? '（默认）' : p.id === 'light' ? '（极速多变体）' : p.id === 'strong' ? '（全重编）' : ''}
                  </option>
                ))}
              </select>
            </div>
            {(stitch.dedupProfile === 'light' || stitch.dedupProfile === 'medium') && (
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 10.5, color: 'var(--text-secondary)' }}>
                <input
                  type="checkbox"
                  checked={Boolean(stitch.dedupForceReencode)}
                  onChange={(e) =>
                    void runStudioAction(() =>
                      window.dramacut.updateStitchSettings({
                        dedupForceReencode: e.target.checked
                      })
                    )
                  }
                />
                高敏户强制每条独立重编（默认用多变体交叉秒拼）
              </label>
            )}
            {stitch.dedupProfile === 'strong' && (
              <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
                强力档将自动启用每条独立画音微扰重编码（自动多路并发）
              </div>
            )}
          </div>

          {readiness.allReady ? (
            <div
              style={{
                padding: '5px 8px',
                borderRadius: 6,
                background: 'color-mix(in srgb, var(--success) 10%, var(--card))',
                border: '1px solid color-mix(in srgb, var(--success) 30%, transparent)',
                fontSize: 11,
                color: 'var(--success)',
                display: 'flex',
                alignItems: 'center',
                gap: 5
              }}
            >
              <CheckCircle2 size={12} style={{ flexShrink: 0 }} />
              <span className="truncate">
                全部 {readiness.totalSlots} 槽就绪 · {readiness.factorCounts.join(' × ')} ={' '}
                {readiness.totalCombinations >= 999_999
                  ? '999,999+'
                  : readiness.totalCombinations.toLocaleString()}{' '}
                条组合
              </span>
            </div>
          ) : (
            <div
              style={{
                padding: '6px 8px',
                borderRadius: 6,
                background: 'color-mix(in srgb, var(--warning) 10%, var(--card))',
                border: '1px solid color-mix(in srgb, var(--warning) 30%, transparent)',
                display: 'flex',
                flexDirection: 'column',
                gap: 5
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: 'var(--warning)' }}>
                <AlertCircle size={12} style={{ flexShrink: 0 }} />
                <span>还差 {readiness.missingSlots.length} 个槽位待添加启用视频：</span>
              </div>
              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                {readiness.missingSlots.map((ms) => (
                  <button
                    key={ms.id}
                    className="dc-btn dc-btn-xs"
                    style={{
                      padding: '1px 6px',
                      fontSize: 10.5,
                      borderColor: 'color-mix(in srgb, var(--warning) 45%, transparent)',
                      color: 'var(--warning)'
                    }}
                    onClick={() => focusAndScrollSlot(ms.id)}
                  >
                    去补「{ms.name}」
                  </button>
                ))}
              </div>
            </div>
          )}

          {stitch.combinations.length > 0 && (
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                className="dc-btn dc-btn-xs"
                onClick={() => void runStudioAction(() => window.dramacut.selectAllStitchCombos(true))}
              >
                全选
              </button>
              <button
                className="dc-btn dc-btn-xs"
                onClick={() => void runStudioAction(() => window.dramacut.selectAllStitchCombos(false))}
              >
                清空选中
              </button>
            </div>
          )}
        </div>

        <div
          ref={comboVirtual.containerRef}
          style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 8, display: 'flex', flexDirection: 'column', gap: 6 }}
        >
          {comboVirtual.topSpacerPx > 0 && (
            <div style={{ height: comboVirtual.topSpacerPx, flexShrink: 0 }} />
          )}
          {stitch.combinations
            .slice(comboVirtual.startIndex, comboVirtual.endIndex)
            .map((combo) => {
            const isSel = activeCombo?.id === combo.id;
            const meta = comboMetaMap.get(combo.id);
            const totalDur = meta?.totalDur ?? combinationTotalDuration(combo);
            const filename = meta?.filename ?? combo.id;

            return (
              <div
                key={combo.id}
                onClick={() => setSelectedComboID(combo.id)}
                style={{
                  padding: 8,
                  borderRadius: 7,
                  cursor: 'pointer',
                  background: isSel
                    ? 'color-mix(in srgb, var(--accent) 14%, transparent)'
                    : 'var(--card)',
                  border: isSel ? '1px solid var(--accent)' : '1px solid var(--border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                    <input
                      type="checkbox"
                      checked={combo.selected}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() =>
                        void runStudioAction(() => window.dramacut.toggleStitchComboSelected(combo.id))
                      }
                    />
                    <span className="truncate" style={{ fontSize: 12, fontWeight: 600 }}>
                      {filename}
                    </span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span className="mono" style={{ fontSize: 11, color: 'var(--accent)' }}>
                      {clock(totalDur)}
                    </span>
                    <button
                      disabled={sendingToEffectsComboID !== null}
                      title="送入特效台（自动携带槽位边界）"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleSendComboToEffects(combo.id);
                      }}
                      style={{ color: 'var(--accent)' }}
                    >
                      {sendingToEffectsComboID === combo.id ? (
                        <Loader2 size={11} className="dc-spin" />
                      ) : (
                        <Wand2 size={11} />
                      )}
                    </button>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        void runStudioAction(() => window.dramacut.removeStitchCombo(combo.id));
                      }}
                      style={{ color: 'var(--text-tertiary)' }}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {combo.segments.map((seg, i) => (
                    <span
                      key={seg.id}
                      className="dc-badge"
                      style={{
                        background: `color-mix(in srgb, ${slotColor(i, palette)} 18%, transparent)`,
                        color: slotColor(i, palette),
                        fontSize: 10
                      }}
                    >
                      {seg.item.name}
                    </span>
                  ))}
                </div>
              </div>
            );
          })}
          {comboVirtual.bottomSpacerPx > 0 && (
            <div style={{ height: comboVirtual.bottomSpacerPx, flexShrink: 0 }} />
          )}
        </div>

        <div
          style={{
            padding: 10,
            borderTop: '1px solid var(--border)',
            background: 'var(--surface)',
            display: 'flex',
            flexDirection: 'column',
            gap: 6
          }}
        >
          {(() => {
            const exportRoot =
              snapshot.displaySettings.exportFolderPath || snapshot.defaultExportFolderPath;
            const defaultParent = getModuleExportDirPreview(exportRoot, project.name, 'stitch');
            const activeParent = customExportParentDir.trim() || defaultParent;
            const defaultBatch = buildStitchBatchFolderName({
              templateName: stitch.activeTemplateName,
              count: Math.max(1, selectedCombos.length)
            });
            const effectiveBatch = sanitizeNameSegment(
              customBatchName.trim() || defaultBatch,
              64,
              defaultBatch
            );
            const fullDestPreview = joinDisplayPath(activeParent, effectiveBatch);

            return (
              <div
                style={{
                  padding: '6px 8px',
                  borderRadius: 7,
                  background: 'var(--card)',
                  border: '1px solid var(--border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <input
                    className="dc-input"
                    maxLength={64}
                    style={{ flex: 1, fontSize: 11, padding: '3px 7px' }}
                    placeholder={`批次名（默认：${defaultBatch}）`}
                    value={customBatchName}
                    onChange={(e) => setCustomBatchName(e.target.value)}
                  />
                  <button
                    className="dc-btn dc-btn-xs"
                    title="临时更改本次拼接导出目录"
                    onClick={async () => {
                      try {
                        const picked = await window.dramacut.pickFilesOrFolders({
                          title: '选择本次拼接批量导出父目录',
                          multiple: false,
                          directories: true
                        });
                        if (picked[0]) setCustomExportParentDir(picked[0]);
                      } catch (err) {
                        const errSnap = await window.dramacut
                          .setStatusMessage(formatIPCError(err))
                          .catch(() => null);
                        if (errSnap) useStudioStore.getState().setSnapshot(errSnap);
                      }
                    }}
                  >
                    <FolderOpen size={11} />
                    换目录
                  </button>
                  {customExportParentDir && (
                    <button
                      className="dc-btn dc-btn-xs"
                      title="恢复默认项目拼接目录"
                      onClick={() => setCustomExportParentDir('')}
                    >
                      <X size={10} />
                    </button>
                  )}
                </div>
                <div
                  className="truncate mono"
                  title={fullDestPreview}
                  style={{ fontSize: 10, color: 'var(--text-tertiary)' }}
                >
                  输出至：{fullDestPreview}
                </div>
              </div>
            );
          })()}

          <button
            className="dc-btn dc-btn-primary"
            style={{ width: '100%' }}
            disabled={selectedCombos.length === 0 || batchExporting}
            onClick={async () => {
              if (batchExporting) return;
              setBatchExporting(true);
              try {
                await runStudioAction(() =>
                  window.dramacut.enqueueStitchBatchExport(
                    customExportParentDir.trim() || null,
                    customBatchName.trim() || null
                  )
                );
              } finally {
                setBatchExporting(false);
              }
            }}
          >
            <Download size={13} />
            批量导出选中组合 ({selectedCombos.length})
          </button>
        </div>
      </div>

      {/* Stitch Modals */}
      {stitchTrimTarget && (
        <StitchTrimModal
          slotID={stitchTrimTarget.slotID}
          itemID={stitchTrimTarget.itemID}
          onClose={() => setStitchTrimTarget(null)}
        />
      )}
      {stitchMontagePickerSlotID && (
        <StitchMontagePickerModal
          slotID={stitchMontagePickerSlotID}
          onClose={() => setStitchMontagePickerSlotID(null)}
        />
      )}
      {stitchExportPickerSlotID && (
        <StitchExportPickerModal
          slotID={stitchExportPickerSlotID}
          exports={project.exports}
          onClose={() => setStitchExportPickerSlotID(null)}
        />
      )}
      {stitchLibraryPickerSlotID && (
        <StitchAssetPickerModal
          slotID={stitchLibraryPickerSlotID}
          slotName={
            stitch.slots.find((s) => s.id === stitchLibraryPickerSlotID)?.name ?? '目标槽位'
          }
          initialTab={assetPickerTab}
          initialCategory={assetPickerCategory}
          poolItems={snapshot.library.sharedStitchPool}
          files={snapshot.mediaLibrarySnapshot.allVideosForStitch.files}
          onOpenPoolImport={(cat) => {
            if (cat && cat !== '全部') {
              setAssetPickerCategory(cat);
            }
            setStitchSharedPoolImportOpen(true);
          }}
          onClose={() => setStitchLibraryPickerSlotID(null)}
        />
      )}
      {stitchSaveToPoolTarget && (
        <StitchSaveToPoolModal
          slotID={stitchSaveToPoolTarget.slotID}
          itemID={stitchSaveToPoolTarget.itemID}
          onClose={() => setStitchSaveToPoolTarget(null)}
        />
      )}
      {stitchSharedPoolImportOpen && (
        <StitchSharedPoolImportModal
          defaultCategory={
            assetPickerCategory !== '全部'
              ? (assetPickerCategory as StitchPoolCategory)
              : undefined
          }
          onClose={() => setStitchSharedPoolImportOpen(false)}
        />
      )}
      {templateEditorState && (
        <StitchTemplateEditorModal
          mode={templateEditorState.mode}
          editingTemplate={templateEditorState.editingTemplate}
          currentSlots={stitch.slots}
          palette={palette}
          onClose={() => setTemplateEditorState(null)}
          onSaved={() => setTemplateTab('custom')}
        />
      )}
      {showTemplateBundleModal && (
        <TemplateBundleModal
          onClose={() => setShowTemplateBundleModal(false)}
        />
      )}
      {pendingTemplateSwitch && (
        <StitchSwitchTemplateConfirmModal
          target={pendingTemplateSwitch}
          currentSlots={stitch.slots}
          palette={palette}
          onClose={() => setPendingTemplateSwitch(null)}
          onApplied={(preserveMatching) => {
            if (pendingTemplateSwitch.kind === 'builtin') {
              void runStudioAction(() =>
                window.dramacut.applyStitchTemplate(
                  pendingTemplateSwitch.template.templateKey,
                  preserveMatching
                )
              );
            } else {
              void runStudioAction(() =>
                window.dramacut.applyCustomStitchTemplate(
                  pendingTemplateSwitch.template.id,
                  preserveMatching
                )
              );
            }
          }}
        />
      )}
    </div>
  );
};

// ============================================================================
// Stitch Modals
// ============================================================================

const StitchTrimModal: React.FC<{ slotID: string; itemID: string; onClose: () => void }> = ({
  slotID,
  itemID,
  onClose
}) => {
  const snapshot = useStudioStore((s) => s.snapshot);
  const project = getCurrentProject(snapshot);
  const slot = project?.stitch.slots.find((s) => s.id === slotID);
  const item = slot?.items.find((i) => i.id === itemID);
  const rawDur = item ? stitchItemRawDuration(item) : 10;
  const eff = item
    ? stitchItemEffectiveRange(item)
    : { rawDuration: rawDur, start: 0, end: rawDur, duration: rawDur, isTrimmed: false };

  const [trimStart, setTrimStart] = useState(eff.start);
  const [trimEnd, setTrimEnd] = useState(eff.end);
  const [submitting, setSubmitting] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const pendingSeekRef = useRef<number | null>(null);

  const resolvePreviewTarget = useCallback(
    (localTime: number): { path: string; seek: number } | null => {
      if (!item || !project) return null;
      const payload = item.payload;
      if (payload.kind === 'videoFile') {
        return { path: payload.path, seek: Math.max(0, localTime) };
      }
      // Walk multi-clip montage payload so seeking across clip boundaries switches to the right source clip (BUG-042)
      let cursor = 0;
      const clips = payload.clips ?? [];
      for (let i = 0; i < clips.length; i += 1) {
        const clip = clips[i];
        const len = Math.max(0.05, clip.pick.end - clip.pick.start);
        const isLast = i === clips.length - 1;
        if (localTime <= cursor + len || isLast) {
          const offset = Math.max(0, Math.min(len, localTime - cursor));
          const srcPath =
            project.sources.find((s) => s.id === clip.source)?.path ??
            payload.sourceRefs.find((r) => r.id === clip.source)?.path ??
            payload.sourceRefs[0]?.path;
          if (!srcPath) return null;
          return { path: srcPath, seek: clip.pick.start + offset };
        }
        cursor += len;
      }
      return null;
    },
    [item, project]
  );

  const initialTarget = resolvePreviewTarget(eff.start);
  const [activePreviewPath, setActivePreviewPath] = useState<string>(initialTarget?.path ?? '');

  useEffect(() => {
    setTrimStart(eff.start);
    setTrimEnd(eff.end);
    setSubmitting(false);
    const tgt = resolvePreviewTarget(eff.start);
    setActivePreviewPath(tgt?.path ?? '');
    pendingSeekRef.current = tgt?.seek ?? null;
  }, [slotID, itemID]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [submitting, onClose]);

  if (!item || !project) return null;

  const isDraftTrimmed = trimStart > 0.05 || trimEnd < rawDur - 0.05;

  const safeSeekTrimVideo = (localTime: number) => {
    const target = resolvePreviewTarget(localTime);
    if (!target || !Number.isFinite(target.seek)) return;
    pendingSeekRef.current = target.seek;
    if (target.path !== activePreviewPath) {
      setActivePreviewPath(target.path);
      return;
    }
    const v = videoRef.current;
    if (!v) return;
    try {
      const clamped =
        Number.isFinite(v.duration) && v.duration > 0
          ? Math.max(0, Math.min(v.duration, target.seek))
          : Math.max(0, target.seek);
      v.currentTime = clamped;
    } catch {
      // ignore unready media seek errors
    }
  };

  return (
    <ModalBackdrop onDismiss={() => { if (!submitting) onClose(); }}>
      <div className="dc-modal" onClick={(e) => e.stopPropagation()} style={{ width: 520, padding: 16, gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 14 }}>槽位片段裁剪 · {item.name}</strong>
          <button disabled={submitting} onClick={onClose}><X size={16} /></button>
        </div>

        {activePreviewPath && (
          <div style={{ height: 260, background: '#05070B', borderRadius: 8, overflow: 'hidden' }}>
            <video
              ref={videoRef}
              src={toMediaURL(activePreviewPath)}
              controls
              onLoadedMetadata={(e) => {
                const targetSeek = pendingSeekRef.current ?? resolvePreviewTarget(trimStart)?.seek ?? 0;
                if (Number.isFinite(targetSeek)) {
                  try {
                    const dur = e.currentTarget.duration;
                    e.currentTarget.currentTime =
                      Number.isFinite(dur) && dur > 0
                        ? Math.max(0, Math.min(dur, targetSeek))
                        : Math.max(0, targetSeek);
                  } catch {
                    // ignore unready media seek errors
                  }
                }
              }}
              style={{ width: '100%', height: '100%', objectFit: 'contain' }}
            />
          </div>
        )}

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <label style={{ fontSize: 12 }}>
            起点 (s) · {clock(trimStart)}
            <input
              type="range"
              className="dc-slider"
              style={{ width: '100%', marginTop: 4 }}
              min={0}
              max={Math.max(0, Number((trimEnd - 0.1).toFixed(2)))}
              step={0.01}
              value={trimStart}
              onChange={(e) => {
                const rawVal = Number(e.target.value);
                const v = rawVal <= 0.02 ? 0 : rawVal;
                setTrimStart(v);
                safeSeekTrimVideo(v);
              }}
            />
          </label>
          <label style={{ fontSize: 12 }}>
            终点 (s) · {clock(trimEnd)}
            <input
              type="range"
              className="dc-slider"
              style={{ width: '100%', marginTop: 4 }}
              min={Math.min(rawDur, Number((trimStart + 0.1).toFixed(2)))}
              max={rawDur}
              step={0.01}
              value={trimEnd}
              onChange={(e) => {
                const rawVal = Number(e.target.value);
                const v = rawDur - rawVal <= 0.02 ? rawDur : rawVal;
                setTrimEnd(v);
                safeSeekTrimVideo(v);
              }}
            />
          </label>
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <button
            className="dc-btn"
            disabled={!isDraftTrimmed || submitting}
            onClick={() => {
              setTrimStart(0);
              setTrimEnd(rawDur);
              safeSeekTrimVideo(0);
            }}
          >
            还原完整时长
          </button>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="dc-btn" disabled={submitting} onClick={onClose}>取消</button>
            <button
              className="dc-btn dc-btn-primary"
              disabled={submitting}
              onClick={async () => {
                if (submitting) return;
                setSubmitting(true);
                try {
                  const snap = await runStudioAction(() =>
                    window.dramacut.updateStitchItemTrim(slotID, itemID, trimStart, trimEnd)
                  );
                  if (snap) onClose();
                } finally {
                  setSubmitting(false);
                }
              }}
            >
              {isDraftTrimmed
                ? `应用裁剪 (${(trimEnd - trimStart).toFixed(1)}s)`
                : eff.isTrimmed
                  ? `恢复完整时长 (${rawDur.toFixed(1)}s)`
                  : `应用裁剪 (${rawDur.toFixed(1)}s)`}
            </button>
          </div>
        </div>
      </div>
    </ModalBackdrop>
  );
};

const StitchMontagePickerModal: React.FC<{ slotID: string; onClose: () => void }> = ({
  slotID,
  onClose
}) => {
  const snapshot = useStudioStore((s) => s.snapshot);
  const project = getCurrentProject(snapshot);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [submitting, onClose]);

  if (!project) return null;

  const entries: Array<{ id: string; title: string; clips: typeof project.clips }> = [];
  if (project.clips.length > 0) {
    entries.push({ id: '__current_timeline__', title: '当前时间线初剪', clips: project.clips });
  }
  for (const cand of project.montageCandidates) {
    entries.push({ id: cand.id, title: cand.title, clips: cand.clips });
  }
  const selected = entries.filter((e) => picked[e.id]);

  return (
    <ModalBackdrop onDismiss={() => { if (!submitting) onClose(); }}>
      <div className="dc-modal" onClick={(e) => e.stopPropagation()} style={{ width: 460, padding: 16, gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 14 }}>从混剪台导入方案（免重复渲染）</strong>
          <button disabled={submitting} onClick={onClose}><X size={16} /></button>
        </div>
        <div style={{ maxHeight: 280, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
          {entries.length === 0 ? (
            <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-tertiary)' }}>
              当前项目暂无候选方案或时间线片段
            </div>
          ) : (
            entries.map((entry) => (
              <label
                key={entry.id}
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
                  checked={Boolean(picked[entry.id])}
                  onChange={(e) => setPicked((p) => ({ ...p, [entry.id]: e.target.checked }))}
                />
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 12, fontWeight: 600 }}>{entry.title}</div>
                  <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                    {entry.clips.length}段 · {clock(candidateDuration({
                      id: entry.id,
                      title: entry.title,
                      subtitle: '',
                      badge: '',
                      style: '顺剪',
                      score: 0,
                      clips: entry.clips,
                      createdAt: 0
                    }))}
                  </div>
                </div>
              </label>
            ))
          )}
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
                  window.dramacut.addMontageCandidatesToStitchSlot(
                    selected.map((s) => ({ title: s.title, clips: s.clips })),
                    slotID
                  )
                );
                if (snap) onClose();
              } finally {
                setSubmitting(false);
              }
            }}
          >
            加入槽位 ({selected.length})
          </button>
        </div>
      </div>
    </ModalBackdrop>
  );
};

const StitchExportPickerModal: React.FC<{ slotID: string; exports: ExportRecord[]; onClose: () => void }> = ({
  slotID,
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
          <strong style={{ fontSize: 14 }}>导入本剧已导出成品</strong>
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
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 12, fontWeight: 600 }}>{ex.title}</div>
                <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>{clock(ex.duration)}</div>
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
                  window.dramacut.importExportsToStitchSlot(selected, slotID)
                );
                if (snap) onClose();
              } finally {
                setSubmitting(false);
              }
            }}
          >
            加入槽位 ({selected.length})
          </button>
        </div>
      </div>
    </ModalBackdrop>
  );
};

const StitchAssetPickerModal: React.FC<{
  slotID: string;
  slotName: string;
  initialTab: 'pool' | 'library';
  initialCategory: string;
  poolItems: SharedStitchPresetItem[];
  files: LocalMediaFile[];
  onOpenPoolImport: (activeCategory: string) => void;
  onClose: () => void;
}> = ({
  slotID,
  slotName,
  initialTab,
  initialCategory,
  poolItems,
  files,
  onOpenPoolImport,
  onClose
}) => {
  const [tab, setTab] = useState<'pool' | 'library'>(initialTab);
  const [category, setCategory] = useState<string>(initialCategory || '全部');
  const [q, setQ] = useState('');
  const [pickedPool, setPickedPool] = useState<Record<string, boolean>>({});
  const [pickedLib, setPickedLib] = useState<Record<string, boolean>>({});
  const [submitting, setSubmitting] = useState(false);

  // Only reset tab when switching slot or initialTab — NOT when initialCategory changes during batch import (BUG-042)
  useEffect(() => {
    setTab(initialTab);
  }, [slotID, initialTab]);

  useEffect(() => {
    setCategory(initialCategory || '全部');
  }, [slotID, initialCategory]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        e.key === 'Escape' &&
        !submitting &&
        !useStudioStore.getState().stitchSharedPoolImportOpen
      ) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [submitting, onClose]);

  const cleanQ = q.trim().toLowerCase();
  const filteredPool = poolItems.filter((p) => {
    if (category !== '全部' && p.category !== category) return false;
    if (!cleanQ) return true;
    return (
      p.name.toLowerCase().includes(cleanQ) ||
      p.category.toLowerCase().includes(cleanQ) ||
      (p.note ?? '').toLowerCase().includes(cleanQ)
    );
  });
  const filteredFiles = files.filter(
    (f) =>
      !cleanQ ||
      f.fileName.toLowerCase().includes(cleanQ) ||
      f.folderLabel.toLowerCase().includes(cleanQ)
  );

  const selectedPool = poolItems.filter((p) => pickedPool[p.id]);
  const selectedFiles = files.filter((f) => pickedLib[f.id]);
  const totalSelected = selectedPool.length + selectedFiles.length;

  return (
    <ModalBackdrop onDismiss={() => { if (!submitting) onClose(); }}>
      <div
        className="dc-modal"
        onClick={(e) => e.stopPropagation()}
        style={{ width: 540, padding: 16, gap: 10 }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <strong className="truncate" style={{ fontSize: 14 }}>
              为「{slotName}」选取视频素材
            </strong>
          </div>
          <button disabled={submitting} onClick={onClose} title="关闭">
            <X size={16} />
          </button>
        </div>

        {/* Unified Tabs + Pool Import Trigger */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div
            style={{
              display: 'inline-flex',
              padding: 2,
              borderRadius: 7,
              background: 'var(--panel)',
              border: '1px solid var(--border)',
              gap: 2
            }}
          >
            <button
              className={`dc-btn dc-btn-xs ${tab === 'pool' ? 'dc-btn-primary' : ''}`}
              style={tab === 'pool' ? undefined : { border: 'none', background: 'transparent' }}
              onClick={() => setTab('pool')}
            >
              <Layers size={11} />
              跨项目公共素材池 ({poolItems.length})
            </button>
            <button
              className={`dc-btn dc-btn-xs ${tab === 'library' ? 'dc-btn-primary' : ''}`}
              style={tab === 'library' ? undefined : { border: 'none', background: 'transparent' }}
              onClick={() => setTab('library')}
            >
              本地素材库 ({files.length})
            </button>
          </div>

          {tab === 'pool' && (
            <button
              className="dc-btn dc-btn-xs"
              onClick={() => onOpenPoolImport(category)}
            >
              <Plus size={11} />
              批量入库
            </button>
          )}
        </div>

        <input
          className="dc-input"
          placeholder={tab === 'pool' ? '搜索公共池素材名称、分类或备注…' : '筛选素材库文件名或目录…'}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />

        {tab === 'pool' && (
          <div style={{ display: 'flex', gap: 4, overflowX: 'auto', paddingBottom: 2 }}>
            {['全部', ...STITCH_POOL_CATEGORIES].map((cat) => (
              <button
                key={cat}
                className={`dc-btn dc-btn-xs ${category === cat ? 'dc-btn-primary' : ''}`}
                onClick={() => setCategory(cat)}
              >
                {cat}
              </button>
            ))}
          </div>
        )}

        <div style={{ maxHeight: 300, minHeight: 160, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 5 }}>
          {tab === 'pool' ? (
            filteredPool.length === 0 ? (
              <div
                style={{
                  padding: '28px 12px',
                  borderRadius: 8,
                  border: '1px dashed var(--border)',
                  background: 'var(--panel)',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 8,
                  textAlign: 'center'
                }}
              >
                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  {poolItems.length === 0
                    ? '跨项目公共素材池暂无素材，入库后可在所有短剧项目中一键复用'
                    : `当前「${category}」分类下暂无匹配素材`}
                </div>
                <button
                  className="dc-btn dc-btn-xs dc-btn-primary"
                  onClick={() => onOpenPoolImport(category)}
                >
                  <Plus size={11} />
                  立即入库视频
                </button>
              </div>
            ) : (
              filteredPool.map((preset) => {
                const dur = Math.max(0, preset.trimEnd - preset.trimStart);
                const isTrimmed =
                  preset.trimStart > 0.05 || preset.trimEnd < preset.rawDuration - 0.05;
                return (
                  <label
                    key={preset.id}
                    style={{
                      padding: '6px 8px',
                      borderRadius: 6,
                      background: 'var(--card)',
                      border: pickedPool[preset.id]
                        ? '1px solid var(--accent)'
                        : '1px solid var(--border)',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      cursor: 'pointer'
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={Boolean(pickedPool[preset.id])}
                      onChange={(e) =>
                        setPickedPool((p) => ({ ...p, [preset.id]: e.target.checked }))
                      }
                    />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="truncate" style={{ fontSize: 12, fontWeight: 500 }}>
                        {preset.name}
                      </div>
                      <div
                        className="truncate"
                        style={{
                          fontSize: 10.5,
                          color: 'var(--text-tertiary)',
                          display: 'flex',
                          alignItems: 'center',
                          gap: 5
                        }}
                      >
                        <span>{preset.category}</span>
                        <span>·</span>
                        <span className="mono">{dur.toFixed(1)}s</span>
                        {isTrimmed && (
                          <span
                            className="dc-badge"
                            style={{
                              fontSize: 9.5,
                              padding: '0 4px',
                              background: 'color-mix(in srgb, var(--accent) 14%, transparent)',
                              color: 'var(--accent)'
                            }}
                          >
                            已裁剪
                          </span>
                        )}
                        {preset.note && <span>· {preset.note}</span>}
                      </div>
                    </div>
                    <button
                      title="从公共素材池移除"
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setPickedPool((p) => {
                          if (!p[preset.id]) return p;
                          const next = { ...p };
                          delete next[preset.id];
                          return next;
                        });
                        void runStudioAction(() => window.dramacut.removeSharedPoolItem(preset.id));
                      }}
                      style={{ color: 'var(--text-tertiary)', padding: 3, flexShrink: 0 }}
                    >
                      <Trash2 size={12} />
                    </button>
                  </label>
                );
              })
            )
          ) : filteredFiles.length === 0 ? (
            <div style={{ padding: 28, textAlign: 'center', fontSize: 12, color: 'var(--text-tertiary)' }}>
              素材库中暂无匹配的视频文件
            </div>
          ) : (
            filteredFiles.map((f) => (
              <label
                key={f.id}
                style={{
                  padding: '6px 8px',
                  borderRadius: 6,
                  background: 'var(--card)',
                  border: pickedLib[f.id]
                    ? '1px solid var(--accent)'
                    : '1px solid var(--border)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  cursor: 'pointer'
                }}
              >
                <input
                  type="checkbox"
                  checked={Boolean(pickedLib[f.id])}
                  onChange={(e) => setPickedLib((p) => ({ ...p, [f.id]: e.target.checked }))}
                />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="truncate" style={{ fontSize: 12 }}>{f.fileName}</div>
                  <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>{f.folderLabel}</div>
                </div>
              </label>
            ))
          )}
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
            {selectedPool.length > 0 && selectedFiles.length > 0
              ? `已选公共池 ${selectedPool.length} 项 + 素材库 ${selectedFiles.length} 项`
              : '支持勾选多项批量加入槽位'}
          </span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="dc-btn" disabled={submitting} onClick={onClose}>取消</button>
            <button
              className="dc-btn dc-btn-primary"
              disabled={totalSelected === 0 || submitting}
              onClick={async () => {
                if (submitting) return;
                setSubmitting(true);
                try {
                  let allOk = true;
                  if (selectedPool.length > 0) {
                    const snap = await runStudioAction(() =>
                      window.dramacut.insertSharedPoolItemsToSlot(
                        selectedPool.map((p) => p.id),
                        slotID
                      )
                    );
                    if (!snap || snap.issue) {
                      allOk = false;
                    } else {
                      // Clear already-imported pool picks so retry never duplicates them (BUG-042)
                      setPickedPool({});
                    }
                  }
                  if (selectedFiles.length > 0) {
                    const snap = await runStudioAction(() =>
                      window.dramacut.importMediaFilesToStitchSlot(selectedFiles, slotID)
                    );
                    if (!snap || snap.issue) {
                      allOk = false;
                    } else {
                      setPickedLib({});
                    }
                  }
                  if (allOk) onClose();
                } finally {
                  setSubmitting(false);
                }
              }}
            >
              加入「{slotName}」 ({totalSelected})
            </button>
          </div>
        </div>
      </div>
    </ModalBackdrop>
  );
};

const StitchSaveToPoolModal: React.FC<{ slotID: string; itemID: string; onClose: () => void }> = ({
  slotID,
  itemID,
  onClose
}) => {
  const snapshot = useStudioStore((s) => s.snapshot);
  const project = getCurrentProject(snapshot);
  const slot = project?.stitch.slots.find((s) => s.id === slotID);
  const item = slot?.items.find((i) => i.id === itemID);
  const [name, setName] = useState(item?.name ?? '');
  const [category, setCategory] = useState<StitchPoolCategory>(
    slot?.recommendedPoolCategory ?? '主妇口播'
  );
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [submitting, onClose]);

  if (!item) return null;

  return (
    <ModalBackdrop onDismiss={() => { if (!submitting) onClose(); }}>
      <div className="dc-modal" onClick={(e) => e.stopPropagation()} style={{ width: 400, padding: 16, gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 14 }}>保存到跨项目公共素材池</strong>
          <button disabled={submitting} onClick={onClose}><X size={16} /></button>
        </div>
        <input className="dc-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="展示名称" />
        <select className="dc-select" value={category} onChange={(e) => setCategory(e.target.value as StitchPoolCategory)}>
          {STITCH_POOL_CATEGORIES.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
        <input className="dc-input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="备注（如适用区域/人群）" />
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button className="dc-btn" disabled={submitting} onClick={onClose}>取消</button>
          <button
            className="dc-btn dc-btn-primary"
            disabled={submitting || !name.trim()}
            onClick={async () => {
              if (submitting) return;
              setSubmitting(true);
              try {
                const snap = await runStudioAction(() =>
                  window.dramacut.saveStitchItemToPool(slotID, itemID, name.trim(), category, note.trim())
                );
                if (snap) onClose();
              } finally {
                setSubmitting(false);
              }
            }}
          >
            保存入池
          </button>
        </div>
      </div>
    </ModalBackdrop>
  );
};

const StitchSharedPoolImportModal: React.FC<{
  defaultCategory?: StitchPoolCategory;
  onClose: () => void;
}> = ({ defaultCategory, onClose }) => {
  const [category, setCategory] = useState<StitchPoolCategory>(defaultCategory ?? '下载引导');
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [submitting, onClose]);

  return (
    <ModalBackdrop style={{ zIndex: 1050 }} onDismiss={() => { if (!submitting) onClose(); }}>
      <div className="dc-modal" onClick={(e) => e.stopPropagation()} style={{ width: 400, padding: 16, gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 14 }}>批量入库到公共素材池</strong>
          <button disabled={submitting} onClick={onClose}><X size={16} /></button>
        </div>
        <select className="dc-select" value={category} onChange={(e) => setCategory(e.target.value as StitchPoolCategory)}>
          {STITCH_POOL_CATEGORIES.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
        <input className="dc-input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="统一备注（可选）" />
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button className="dc-btn" disabled={submitting} onClick={onClose}>取消</button>
          <button
            className="dc-btn dc-btn-primary"
            disabled={submitting}
            onClick={async () => {
              if (submitting) return;
              setSubmitting(true);
              try {
                const paths = await window.dramacut.pickFilesOrFolders({
                  title: '选择视频加入公共素材池',
                  multiple: true,
                  directories: true
                });
                if (paths.length === 0) return;
                const snap = await runStudioAction(() =>
                  window.dramacut.importPathsToSharedPool(paths, category, note.trim())
                );
                if (snap) onClose();
              } catch (err) {
                const errSnap = await window.dramacut
                  .setStatusMessage(formatIPCError(err))
                  .catch(() => null);
                if (errSnap) useStudioStore.getState().setSnapshot(errSnap);
              } finally {
                setSubmitting(false);
              }
            }}
          >
            选择视频文件…
          </button>
        </div>
      </div>
    </ModalBackdrop>
  );
};
