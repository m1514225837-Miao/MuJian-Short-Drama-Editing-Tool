import React, { useEffect, useMemo, useRef, useState } from 'react';
import { isComposingEvent } from '@shared/shortcuts';
import { ModalBackdrop } from './ModalBackdrop';
import {
  AlertTriangle,
  CheckCircle2,
  CheckSquare,
  Download,
  Film,
  FolderOpen,
  History,
  Languages,
  Layers,
  Loader2,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Scissors,
  Search,
  Sparkles,
  Square,
  Trash2,
  Wand2,
  X
} from 'lucide-react';
import {
  CANDIDATE_SCOPE_MODES,
  CUT_STYLES,
  EXPORT_RESOLUTIONS,
  MONTAGE_TARGET_MAX_SECONDS,
  MONTAGE_TARGET_MIN_SECONDS,
  MONTAGE_TARGET_PRESETS,
  NARRATIVE_ROLE_LABELS,
  type Clip,
  type ExportResolution,
  type Source
} from '@shared/types';
import { clock, getPalette, modShortcutLabel, resolveIsDark, roleColor } from '@shared/theme';
import {
  buildMontageBatchFolderName,
  buildMontageExportStem,
  getModuleExportDirPreview,
  joinDisplayPath,
  sanitizeNameSegment
} from '@shared/export-naming';
import {
  LayoutMetrics,
  SourceLanguageHelper,
  TranslationTarget
} from '@shared/episode-parser';
import {
  candidateDuration,
  clipLength,
  parseCustomTargetSeconds,
  projectDuration
} from '@shared/montage-engine';
import {
  getCheckedSourceIDs,
  getCurrentProject,
  hasBlockingIssue,
  requestConfirm,
  runStudioAction,
  useStudioStore
} from '../store/useStudioStore';
import { useVirtualList } from '../hooks/useVirtualWindow';
import { useClampedMenuPosition } from '../hooks/useClampedMenuPosition';
import {
  HorizontalSplitHandle,
  StageEdgeHandle,
  VerticalSplitHandle,
  loadSplitNum,
  saveSplitNum,
  useElementSize
} from './SplitHandles';
import { SequencePlayer, type SequenceSegment } from './SequencePlayer';
import { subscribeRendererMediaCacheCleared } from './MediaCover';
import { clipThumbCache, clipThumbKey } from '../utils/clipThumbCache';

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
  return lum > 0.179 ? '#090D16' : '#FFFFFF';
}

// Isolated 60 FPS playhead readout + scrubber so MontageWorkbench never re-renders on playback frames (BUG-049)
const MontagePlayheadScrubber: React.FC<{
  totalPlayerDuration: number;
  onSeek: (t: number) => void;
}> = React.memo(({ totalPlayerDuration, onSeek }) => {
  const playhead = useStudioStore((s) => s.montagePlayback.playhead);
  return (
    <>
      <span className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)', minWidth: 88, flexShrink: 0 }}>
        {clock(playhead)} / {clock(totalPlayerDuration)}
      </span>
      <input
        type="range"
        className="dc-slider"
        style={{ flex: 1, minWidth: 40 }}
        min={0}
        max={Math.max(0.1, totalPlayerDuration)}
        step={0.05}
        value={Math.min(totalPlayerDuration, playhead)}
        onChange={(e) => onSeek(Number(e.target.value))}
      />
    </>
  );
});

function isSourceAnalyzed(src: Source): boolean {
  return (
    src.segments.length > 0 ||
    (src.highlights?.length ?? 0) > 0 ||
    src.through > 0 ||
    src.visualThrough > 0
  );
}

export const MontageWorkbench: React.FC = () => {
  const snapshot = useStudioStore((s) => s.snapshot);
  const liveJobProgress = useStudioStore((s) => s.liveJobProgress);
  const systemPrefersDark = useStudioStore((s) => s.systemPrefersDark);
  const focusSourceID = useStudioStore((s) => s.focusSourceID);
  const setFocusSourceID = useStudioStore((s) => s.setFocusSourceID);
  const checkedSourceMap = useStudioStore((s) => s.checkedSourceMap);
  const setSourceChecked = useStudioStore((s) => s.setSourceChecked);
  const setAllSourcesChecked = useStudioStore((s) => s.setAllSourcesChecked);
  const clearCheckedSources = useStudioStore((s) => s.clearCheckedSources);
  const activeTimelineClipID = useStudioStore((s) => s.activeTimelineClipID);
  const setActiveTimelineClipID = useStudioStore((s) => s.setActiveTimelineClipID);

  // Subscribe only to coarse playback fields so 60 FPS playhead ticks never re-render MontageWorkbench (BUG-049)
  const montageMode = useStudioStore((s) => s.montagePlayback.mode);
  const montageSourceID = useStudioStore((s) => s.montagePlayback.sourceID);
  const montageFrom = useStudioStore((s) => s.montagePlayback.from);
  const montageTo = useStudioStore((s) => s.montagePlayback.to);
  const montageClipIndex = useStudioStore((s) => s.montagePlayback.clipIndex);
  const montageIsPlaying = useStudioStore((s) => s.montagePlayback.isPlaying);
  const montagePlayToken = useStudioStore((s) => s.montagePlayback.playToken);
  const playSourceRange = useStudioStore((s) => s.playSourceRange);
  const playTimelineFromIndex = useStudioStore((s) => s.playTimelineFromIndex);
  const setMontagePlaying = useStudioStore((s) => s.setMontagePlaying);
  const setMontagePlayhead = useStudioStore((s) => s.setMontagePlayhead);

  const setShowAnalysisModal = useStudioStore((s) => s.setShowAnalysisModal);
  const showBatchExportModal = useStudioStore((s) => s.showBatchExportModal);
  const setShowBatchExportModal = useStudioStore((s) => s.setShowBatchExportModal);
  const setTrimTarget = useStudioStore((s) => s.setTrimTarget);
  const editEpisodeSourceID = useStudioStore((s) => s.editEpisodeSourceID);
  const setEditEpisodeSourceID = useStudioStore((s) => s.setEditEpisodeSourceID);
  const setActiveModule = useStudioStore((s) => s.setActiveModule);

  const project = getCurrentProject(snapshot);
  const isDark = resolveIsDark(snapshot?.displaySettings.appearance ?? '黑夜模式', systemPrefersDark);
  const palette = getPalette(isDark);
  const locked = snapshot?.locked ?? false;
  const taskQueue = snapshot?.taskQueue ?? [];
  const directingJobIndex = project
    ? taskQueue.findIndex((j) => j.projectID === project.id && j.payload.kind === 'directMontage')
    : -1;
  const directingJob = directingJobIndex >= 0 ? taskQueue[directingJobIndex] : null;
  const isProjectDirecting = directingJob !== null;
  const activePhasesByJobID =
    liveJobProgress?.activePhasesByJobID ?? snapshot?.activePhasesByJobID ?? {};
  const isDirectingRunning = Boolean(
    directingJob &&
      (directingJob.status === 'running' ||
        directingJob.status === 'stopping' ||
        Boolean(activePhasesByJobID[directingJob.id]))
  );
  const directingAheadAICount =
    directingJobIndex > 0
      ? taskQueue
          .slice(0, directingJobIndex)
          .filter((j) => (j.lane ?? 'ai') === 'ai').length
      : 0;
  const directingCurrentAIJob = taskQueue.find(
    (j) => (j.lane ?? 'ai') === 'ai' && (j.status === 'running' || j.status === 'stopping')
  );
  const directingPhase =
    (directingJob && activePhasesByJobID[directingJob.id]) ||
    'AI 总编导正在编排方案…';
  const isProjectAnalyzing = project
    ? taskQueue.some((j) => j.projectID === project.id && j.payload.kind === 'analyze')
    : false;

  // Layout split dimensions (defaults: 280 / 350 / 265 / 330)
  const [bodyRef, bodySize] = useElementSize<HTMLDivElement>();
  const [stageRef, stageSize] = useElementSize<HTMLDivElement>();

  const [winSize, setWinSize] = useState({
    w: typeof window !== 'undefined' ? window.innerWidth : 1360,
    h: typeof window !== 'undefined' ? window.innerHeight : 840
  });
  const [leftW, setLeftW] = useState(() => loadSplitNum('montageLeftWidth', 280));
  const [rightW, setRightW] = useState(() => loadSplitNum('montageRightWidth', 350));
  const [leftUpperH, setLeftUpperH] = useState(() => loadSplitNum('montageLeftUpperHeight', 265));
  const [rightUpperH, setRightUpperH] = useState(() => loadSplitNum('montageRightUpperHeight', 330));
  const [exportBusy, setExportBusy] = useState(false);

  const dragAnchorRef = useRef({ left: 280, right: 350, leftUpper: 265, rightUpper: 330 });
  const latestSplitRef = useRef({ left: leftW, right: rightW, leftUpper: leftUpperH, rightUpper: rightUpperH });
  const pendingDeletedClipIDsRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const onResize = () => setWinSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const focusSource = useMemo(() => {
    if (!project) return null;
    return project.sources.find((s) => s.id === focusSourceID) ?? project.sources[0] ?? null;
  }, [project, focusSourceID]);

  const activeVideoSource = useMemo(() => {
    if (!project) return null;
    if (montageMode === 'timeline' && project.clips.length > 0) {
      const clip = project.clips[montageClipIndex] ?? project.clips[0];
      const match = clip ? project.sources.find((s) => s.id === clip.source) : null;
      if (match) return match;
    } else if (montageMode === 'pick' && montageSourceID) {
      const match = project.sources.find((s) => s.id === montageSourceID);
      if (match) return match;
    }
    return focusSource;
  }, [project, montageMode, montageClipIndex, montageSourceID, focusSource]);

  const [liveVideoSize, setLiveVideoSize] = useState<{ sourceID: string | null; w: number; h: number } | null>(null);
  const [stitchPushMenu, setStitchPushMenu] = useState<{
    x: number;
    y: number;
    title: string;
    clips: Clip[];
  } | null>(null);

  // Dismiss stale stitch-push popover and pending delete set when switching projects (BUG-044)
  useEffect(() => {
    setStitchPushMenu(null);
    pendingDeletedClipIDsRef.current.clear();
  }, [project?.id]);

  useEffect(() => {
    if (!stitchPushMenu) return;
    const onDown = () => setStitchPushMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (isComposingEvent(e)) return;
      if (e.key === 'Escape') setStitchPushMenu(null);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [stitchPushMenu]);

  const activeSourceKey = activeVideoSource?.id ?? null;
  useEffect(() => {
    setLiveVideoSize((prev) => (prev && prev.sourceID === activeSourceKey ? prev : null));
  }, [activeSourceKey]);

  const videoW =
    liveVideoSize && liveVideoSize.sourceID === activeSourceKey && liveVideoSize.w > 0
      ? liveVideoSize.w
      : activeVideoSource && activeVideoSource.width > 0
        ? activeVideoSource.width
        : 720;
  const videoH =
    liveVideoSize && liveVideoSize.sourceID === activeSourceKey && liveVideoSize.h > 0
      ? liveVideoSize.h
      : activeVideoSource && activeVideoSource.height > 0
        ? activeVideoSource.height
        : 1280;
  const videoAspect = videoW / videoH;

  const totalBodyWidth = Math.max(760, bodySize.width > 0 ? bodySize.width : winSize.w - 68);
  const totalBodyHeight = Math.max(400, bodySize.height > 0 ? bodySize.height : winSize.h - 84);
  const minCenterW = LayoutMetrics.minimumCenterWidth({
    totalWidth: totalBodyWidth,
    totalHeight: totalBodyHeight,
    stageHeight: stageSize.height > 0 ? stageSize.height : null,
    horizontalChrome: 34,
    videoWidth: videoW,
    videoHeight: videoH,
    minLeft: 240,
    minRight: 300
  });
  const sideWidths = LayoutMetrics.resolveSideWidths({
    storedLeft: leftW,
    storedRight: rightW,
    minLeft: 240,
    minRight: 300,
    maxBudget: Math.max(540, totalBodyWidth - minCenterW - 16)
  });
  const currentCenterW = Math.max(minCenterW, totalBodyWidth - sideWidths.left - sideWidths.right - 16);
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
      minWidth: 240,
      totalWidth: totalBodyWidth,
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
      totalWidth: totalBodyWidth,
      minCenterWidth: minCenterW
    });
    latestSplitRef.current.right = next;
    setRightW(next);
  };
  const finishSideResize = () => {
    saveSplitNum('montageLeftWidth', latestSplitRef.current.left);
    saveSplitNum('montageRightWidth', latestSplitRef.current.right);
  };
  const snapCenterToVideo = () => {
    const tight = LayoutMetrics.tightFitSideWidths({
      currentLeft: sideWidths.left,
      currentRight: sideWidths.right,
      minLeft: 240,
      minRight: 300,
      totalWidth: totalBodyWidth,
      minCenterWidth: minCenterW
    });
    latestSplitRef.current.left = tight.left;
    latestSplitRef.current.right = tight.right;
    setLeftW(tight.left);
    setRightW(tight.right);
    saveSplitNum('montageLeftWidth', tight.left);
    saveSplitNum('montageRightWidth', tight.right);
  };
  const resetCenterWidths = () => {
    latestSplitRef.current.left = 280;
    latestSplitRef.current.right = 350;
    setLeftW(280);
    setRightW(350);
    saveSplitNum('montageLeftWidth', 280);
    saveSplitNum('montageRightWidth', 350);
  };
  const resolvedLeftUpperH = LayoutMetrics.clampVerticalSplitHeight({
    startHeight: leftUpperH,
    deltaY: 0,
    minUpper: 150,
    minLower: 180,
    availableHeight: totalBodyHeight
  });
  const resolvedRightUpperH = LayoutMetrics.clampVerticalSplitHeight({
    startHeight: rightUpperH,
    deltaY: 0,
    minUpper: 180,
    minLower: 220,
    availableHeight: totalBodyHeight
  });
  const fittedVideoSize =
    stageSize.width > 0 && stageSize.height > 0
      ? LayoutMetrics.fittedVideoBox(stageSize.width, stageSize.height, videoAspect)
      : null;

  // Left Upper / Lower Pane Switchers
  const [upperTab, setUpperTab] = useState<'sources' | 'library'>('sources');
  const [lowerTab, setLowerTab] = useState<'highlights' | 'dialogue'>('highlights');
  const [libSearch, setLibSearch] = useState('');
  const [dialogueSearch, setDialogueSearch] = useState('');
  const [dialogueAllEpisodes, setDialogueAllEpisodes] = useState(false);
  const [checkedDialogues, setCheckedDialogues] = useState<Record<string, boolean>>({});
  const [customLangOpen, setCustomLangOpen] = useState(false);
  const [customLangDraft, setCustomLangDraft] = useState('');
  const [highlightAllEpisodes, setHighlightAllEpisodes] = useState(false);

  // Center Theater seek state
  const [seekToken, setSeekToken] = useState(0);
  const [seekTarget, setSeekTarget] = useState(0);

  // Right Pane Menus / Drag-drop / Thumbnails
  const [customTargetInput, setCustomTargetInput] = useState('');
  const [versionsOpen, setVersionsOpen] = useState(false);
  const versionsRef = useRef<HTMLDivElement>(null);
  const [draggingClipIndex, setDraggingClipIndex] = useState<number | null>(null);
  const [dragStartSnapshotClips, setDragStartSnapshotClips] = useState<Clip[] | null>(null);
  const [dragPreviewClips, setDragPreviewClips] = useState<Clip[] | null>(null);
  const didDropClipRef = useRef(false);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; source: Source } | null>(null);
  const clampedContextMenu = useClampedMenuPosition(contextMenu, {
    estWidth: 204,
    estHeight: 220
  });
  const [pendingRemoveSourceIDs, setPendingRemoveSourceIDs] = useState<string[] | null>(null);
  const [, setClipThumbRevision] = useState(0);
  const [clipThumbResetTick, setClipThumbResetTick] = useState(0);
  const candidatesListRef = useRef<HTMLDivElement>(null);
  const [aiDirectDoneNotice, setAiDirectDoneNotice] = useState<string | null>(null);
  const prevDirectingRef = useRef<{ projectID: string | null; active: boolean }>({
    projectID: null,
    active: false
  });

  useEffect(() => {
    setPendingRemoveSourceIDs(null);
    setVersionsOpen(false);
    setContextMenu(null);
    setCheckedDialogues({});
    setCustomLangOpen(false);
  }, [project?.id]);

  // Reset single-episode dialogue checkboxes when switching episode in single-episode mode
  useEffect(() => {
    if (!dialogueAllEpisodes) {
      setCheckedDialogues({});
    }
  }, [focusSource?.id, dialogueAllEpisodes]);

  // Drive SequencePlayer seek whenever store playback triggers a new playToken
  useEffect(() => {
    if (montagePlayToken === 0) return;
    const pb = useStudioStore.getState().montagePlayback;
    const nextSeek = pb.mode === 'pick' ? 0 : Math.max(0, pb.playhead);
    setSeekTarget(nextSeek);
    setSeekToken((n) => n + 1);
  }, [montagePlayToken]);

  // Dismiss version history popover on outside click or Escape
  useEffect(() => {
    if (!versionsOpen) return;
    const onDown = (e: MouseEvent) => {
      if (versionsRef.current && !versionsRef.current.contains(e.target as Node)) {
        setVersionsOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (isComposingEvent(e)) return;
      if (e.code === 'Escape') setVersionsOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [versionsOpen]);

  useEffect(() => {
    const pid = project?.id ?? null;
    const prev = prevDirectingRef.current;
    if (prev.projectID !== pid) {
      prevDirectingRef.current = { projectID: pid, active: isProjectDirecting };
      setAiDirectDoneNotice(null);
      return;
    }
    if (prev.active && !isProjectDirecting && project) {
      const msg = snapshot?.message ?? '';
      if (!snapshot?.issue && !msg.startsWith('已取消任务') && project.montageCandidates.length > 0) {
        const activeCand = project.montageCandidates.find((c) => c.id === project.activeCandidateID);
        setAiDirectDoneNotice(
          activeCand
            ? `AI 编排完成，已应用「${activeCand.title}」`
            : `AI 编排完成，已生成 ${project.montageCandidates.length} 套方案`
        );
        candidatesListRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
      }
    } else if (isProjectDirecting && aiDirectDoneNotice) {
      setAiDirectDoneNotice(null);
    }
    prevDirectingRef.current = { projectID: pid, active: isProjectDirecting };
  }, [
    project?.id,
    project?.montageCandidates.length,
    project?.activeCandidateID,
    isProjectDirecting,
    snapshot?.issue,
    snapshot?.message
  ]);

  useEffect(() => {
    if (!aiDirectDoneNotice) return;
    const timer = window.setTimeout(() => setAiDirectDoneNotice(null), 6000);
    return () => window.clearTimeout(timer);
  }, [aiDirectDoneNotice]);

  // Keyboard shortcuts for Center Theater: Space, Esc
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isComposingEvent(e)) return;
      if (pendingRemoveSourceIDs) {
        if (e.code === 'Escape') {
          e.preventDefault();
          setPendingRemoveSourceIDs(null);
        }
        return;
      }
      const targetEl = e.target as HTMLElement | null;
      const tag = targetEl?.tagName;
      const isRangeInput =
        tag === 'INPUT' && ((targetEl as HTMLInputElement).type || '').toLowerCase() === 'range';
      const isEditable =
        Boolean(targetEl?.isContentEditable) ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        (tag === 'INPUT' && !isRangeInput);
      if (isEditable) return;

      const st = useStudioStore.getState();
      if (
        st.trimTarget ||
        st.showSettingsModal ||
        st.showNewProjectModal ||
        st.renameProjectTarget ||
        st.showAnalysisModal ||
        st.showBatchExportModal ||
        st.editEpisodeSourceID ||
        st.exportPlayerRecord ||
        st.confirmDialog ||
        st.snapshot?.pendingImportConflict ||
        hasBlockingIssue(st)
      ) {
        return;
      }

      if (e.code === 'Space') {
        if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
        e.preventDefault();
        setMontagePlaying(!st.montagePlayback.isPlaying);
      } else if (e.code === 'Escape') {
        setContextMenu(null);
        setVersionsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingRemoveSourceIDs, setMontagePlaying]);

  useEffect(() => {
    if (!contextMenu) return;
    const onDown = () => setContextMenu(null);
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [contextMenu]);

  useEffect(() => {
    const offThumb = clipThumbCache.subscribe(() => setClipThumbRevision((n) => n + 1));
    const offReset = subscribeRendererMediaCacheCleared(() =>
      setClipThumbResetTick((n) => n + 1)
    );
    return () => {
      offThumb();
      offReset();
    };
  }, []);

  // Preload thumbnails for timeline clips via shared bounded LRU cache
  const clipThumbTargets = useMemo(() => {
    if (!project) return [];
    const byID = new Map(project.sources.map((s) => [s.id, s]));
    const seen = new Set<string>();
    const targets: Array<{ key: string; sourceID: string; start: number; sourcePath: string }> = [];
    for (const clip of project.clips) {
      const src = byID.get(clip.source);
      const key = clipThumbKey(clip.source, clip.pick.start, src?.hash);
      if (seen.has(key)) continue;
      seen.add(key);
      targets.push({
        key,
        sourceID: clip.source,
        start: clip.pick.start,
        sourcePath: src?.path ?? ''
      });
    }
    return targets;
  }, [project?.clips, project?.sources]);

  const clipThumbSpec = useMemo(
    () => clipThumbTargets.map((t) => `${t.key}@${t.sourcePath}`).join('|'),
    [clipThumbTargets]
  );

  useEffect(() => {
    if (!clipThumbSpec) return;
    let disposed = false;
    const retryTimers = new Set<number>();

    const fetchWithRetry = (
      target: { key: string; sourceID: string; start: number },
      attempt: number
    ) => {
      if (disposed || clipThumbCache.has(target.key)) return;
      void clipThumbCache
        .load(target.key, () =>
          window.dramacut.getThumbnailDataURL(target.sourceID, target.start)
        )
        .then((url) => {
          if (disposed || url || attempt >= 2) return;
          const timer = window.setTimeout(() => {
            retryTimers.delete(timer);
            fetchWithRetry(target, attempt + 1);
          }, (attempt + 1) * 1200);
          retryTimers.add(timer);
        });
    };

    for (const target of clipThumbTargets) {
      fetchWithRetry(target, 0);
    }

    return () => {
      disposed = true;
      for (const timer of retryTimers) {
        window.clearTimeout(timer);
      }
      retryTimers.clear();
    };
  }, [clipThumbSpec, clipThumbResetTick]);

  // Sequence Segments for SequencePlayer
  const playerSegments = useMemo<SequenceSegment[]>(() => {
    if (!project) return [];
    const byID = new Map(project.sources.map((s) => [s.id, s]));

    if (montageMode === 'timeline' && project.clips.length > 0) {
      return project.clips
        .map((c): SequenceSegment | null => {
          const src = byID.get(c.source);
          if (!src) return null;
          return {
            id: c.id,
            path: src.path,
            start: c.pick.start,
            end: c.pick.end,
            muted: false
          };
        })
        .filter((x): x is SequenceSegment => x !== null);
    }

    if (montageMode === 'pick' && montageSourceID) {
      const src = byID.get(montageSourceID);
      if (src) {
        return [
          {
            id: `pick-${src.id}`,
            path: src.path,
            start: montageFrom,
            end: montageTo,
            muted: false
          }
        ];
      }
    }

    if (focusSource) {
      return [
        {
          id: `src-${focusSource.id}`,
          path: focusSource.path,
          start: 0,
          end: Math.max(0.5, focusSource.duration),
          muted: false
        }
      ];
    }
    return [];
  }, [project, montageMode, montageSourceID, montageFrom, montageTo, focusSource]);

  const totalPlayerDuration = useMemo(
    () => playerSegments.reduce((sum, s) => sum + Math.max(0.1, s.end - s.start), 0),
    [playerSegments]
  );

  // Memoize large highlight & dialogue lists so 60 FPS playback never iterates 20k dialogues/frame (BUG-049)
  const displayedHighlights = useMemo(() => {
    const out: Array<{ source: Source; clip: Clip; index: number }> = [];
    if (!project) return out;
    const highlightSources = highlightAllEpisodes
      ? project.sources
      : focusSource
        ? [focusSource]
        : [];
    for (const s of highlightSources) {
      (s.highlights ?? []).forEach((c, idx) => {
        out.push({ source: s, clip: c, index: idx });
      });
    }
    return out;
  }, [project, highlightAllEpisodes, focusSource]);

  const filteredDialogues = useMemo(() => {
    const out: Array<{ source: Source; seg: Source['segments'][number]; idx: number; key: string }> = [];
    if (!project) return out;
    const dialogueSources = dialogueAllEpisodes
      ? [...project.sources].sort((a, b) => a.episode - b.episode)
      : focusSource
        ? [focusSource]
        : [];
    const dialogueQueryLower = dialogueSearch.trim().toLowerCase();
    for (const src of dialogueSources) {
      for (let idx = 0; idx < src.segments.length; idx++) {
        const seg = src.segments[idx];
        if (dialogueQueryLower) {
          const trans = (seg.translations?.[project.translationTarget] ?? '').toLowerCase();
          if (
            !seg.text.toLowerCase().includes(dialogueQueryLower) &&
            !trans.includes(dialogueQueryLower)
          ) {
            continue;
          }
        }
        out.push({ source: src, seg, idx, key: `${src.id}:${idx}` });
      }
    }
    return out;
  }, [project, dialogueAllEpisodes, focusSource, dialogueSearch]);

  const selectedDialogueEntries = useMemo(() => {
    if (!project) return [];
    const byId = new Map(project.sources.map((s) => [s.id, s]));
    const out: Array<{ source: Source; idx: number }> = [];
    for (const [k, checked] of Object.entries(checkedDialogues)) {
      if (!checked) continue;
      const sep = k.lastIndexOf(':');
      if (sep <= 0) continue;
      const sid = k.slice(0, sep);
      const idx = Number(k.slice(sep + 1));
      const src = byId.get(sid);
      if (!src || !Number.isInteger(idx) || idx < 0 || idx >= src.segments.length) continue;
      out.push({ source: src, idx });
    }
    return out;
  }, [project, checkedDialogues]);

  const highlightsVirtual = useVirtualList({
    itemCount: displayedHighlights.length,
    estimateItemHeight: 98,
    overscan: 6
  });

  const dialogueVirtual = useVirtualList({
    itemCount: filteredDialogues.length,
    estimateItemHeight: 62,
    overscan: 8
  });

  const translationLangMeta = useMemo(() => {
    const presetCodes = new Set<string>(TranslationTarget.presets.map((p) => p.code));
    const cachedExtraCodes = new Set<string>();
    if (project) {
      for (const s of project.sources) {
        for (const seg of s.segments) {
          for (const code of Object.keys(seg.translations ?? {})) {
            const norm = TranslationTarget.normalizedCode(code);
            if (norm && norm !== '__custom__' && !presetCodes.has(norm)) {
              cachedExtraCodes.add(norm);
            }
          }
        }
      }
    }
    const curTarget =
      project?.translationTarget && project.translationTarget !== '__custom__'
        ? project.translationTarget
        : 'zh';
    if (!presetCodes.has(curTarget)) cachedExtraCodes.add(curTarget);
    return {
      cachedExtraCodes: Array.from(cachedExtraCodes),
      curTarget,
      isPresetTarget: presetCodes.has(curTarget)
    };
  }, [project?.sources, project?.translationTarget]);

  if (!project || !snapshot) return null;

  const checkedIDs = getCheckedSourceIDs(project, checkedSourceMap);
  const allSourcesChecked = project.sources.length > 0 && checkedIDs.length === project.sources.length;
  const isProjectAIActive = snapshot.taskQueue.some(
    (j) =>
      j.projectID === project.id &&
      (j.payload.kind === 'analyze' ||
        j.payload.kind === 'directMontage' ||
        j.payload.kind === 'translate')
  );
  const removeDisabled = locked || isProjectAIActive;
  const sourceByID = new Map(project.sources.map((s) => [s.id, s]));

  const executeRemoveSources = async (ids: string[]) => {
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    if (focusSource && idSet.has(focusSource.id)) {
      setCheckedDialogues({});
    }
    const next = await runStudioAction(() => window.dramacut.removeSources(ids));
    if (next) {
      const nextProj = getCurrentProject(next);
      const remaining = new Set((nextProj?.sources ?? []).map((s) => s.id));
      const actuallyRemoved = ids.filter((id) => !remaining.has(id));
      if (actuallyRemoved.length > 0) {
        clearCheckedSources(actuallyRemoved);
      }
    }
  };

  const requestRemoveSources = (ids: string[]) => {
    if (removeDisabled) return;
    const idSet = new Set(ids);
    const targets = project.sources.filter((s) => idSet.has(s.id));
    if (targets.length === 0) return;
    const targetSet = new Set(targets.map((s) => s.id));
    const hasAnalyzed = targets.some(isSourceAnalyzed);
    const hasTimelineRefs = project.clips.some((c) => targetSet.has(c.source));
    const hasCandidateRefs = project.montageCandidates.some((cand) =>
      cand.clips.some((c) => targetSet.has(c.source))
    );
    if (targets.length > 1 || hasAnalyzed || hasTimelineRefs || hasCandidateRefs) {
      setPendingRemoveSourceIDs(targets.map((s) => s.id));
    } else {
      void executeRemoveSources(targets.map((s) => s.id));
    }
  };

  const handleAppendSelectedDialogues = async () => {
    if (selectedDialogueEntries.length === 0) return;
    const bySource = new Map<string, { source: Source; indices: number[] }>();
    for (const entry of selectedDialogueEntries) {
      let grp = bySource.get(entry.source.id);
      if (!grp) {
        grp = { source: entry.source, indices: [] };
        bySource.set(entry.source.id, grp);
      }
      grp.indices.push(entry.idx);
    }
    const orderedGroups = Array.from(bySource.values()).sort(
      (a, b) => a.source.episode - b.source.episode
    );
    const clipsToAppend: Clip[] = [];
    for (const { source, indices } of orderedGroups) {
      const sorted = Array.from(new Set(indices)).sort((a, b) => a - b);
      // Split non-adjacent checked dialogue indices into separate clips so middle skipped lines aren't dragged in
      const runs: number[][] = [];
      for (const idx of sorted) {
        const curRun = runs[runs.length - 1];
        if (curRun && idx === curRun[curRun.length - 1] + 1) {
          curRun.push(idx);
        } else {
          runs.push([idx]);
        }
      }
      const maxDur = Math.max(0.05, Number(source.duration) || 0);
      const minRun = Math.min(0.1, maxDur);
      for (const run of runs) {
        const first = source.segments[run[0]];
        const last = source.segments[run[run.length - 1]];
        const clampedStart = Math.max(0, Math.min(maxDur - minRun, Number(first.start) || 0));
        const clampedEnd = Math.min(
          maxDur,
          Math.max(clampedStart + Math.min(0.5, maxDur), Number(last.end) || clampedStart + 0.5)
        );
        const finalStart = Math.max(0, Math.min(clampedStart, clampedEnd - minRun));
        const mergedText = run
          .map((i) => source.segments[i].text)
          .join(' ')
          .slice(0, 60);
        clipsToAppend.push({
          id: crypto.randomUUID().toUpperCase(),
          source: source.id,
          audio: source.audio ?? null,
          pick: {
            start: Number(finalStart.toFixed(3)),
            end: Number(clampedEnd.toFixed(3)),
            kind: '台词合选',
            reason: mergedText || '台词合并选段',
            score: 85,
            role: 'conflict'
          }
        });
      }
    }
    await runStudioAction(() =>
      window.dramacut.appendClipsToTimeline(clipsToAppend, '台词选段加入时间线')
    );
    setCheckedDialogues({});
  };

  const handleDragStartClip = (idx: number) => {
    didDropClipRef.current = false;
    setDraggingClipIndex(idx);
    setDragStartSnapshotClips([...project.clips]);
    setDragPreviewClips([...project.clips]);
  };

  const handleDragOverClip = (overIdx: number) => {
    if (draggingClipIndex === null || draggingClipIndex === overIdx) return;
    const base = dragPreviewClips ?? project.clips;
    const reordered = [...base];
    const [moved] = reordered.splice(draggingClipIndex, 1);
    reordered.splice(overIdx, 0, moved);
    setDraggingClipIndex(overIdx);
    setDragPreviewClips(reordered);
  };

  const handleDragEndClip = () => {
    const committed = didDropClipRef.current;
    didDropClipRef.current = false;
    const finalClips = dragPreviewClips;
    const initialClips = dragStartSnapshotClips;
    setDraggingClipIndex(null);
    setDragStartSnapshotClips(null);
    setDragPreviewClips(null);
    if (
      committed &&
      finalClips &&
      initialClips &&
      JSON.stringify(finalClips) !== JSON.stringify(initialClips)
    ) {
      void runStudioAction(() =>
        window.dramacut.setTimelineClips(
          finalClips,
          `已调整片段顺序（可用 ${modShortcutLabel(snapshot.platform)}Z 撤销）。`
        )
      );
    }
  };

  const mediaDramaFiles = snapshot.mediaLibrarySnapshot.drama.files.filter((f) => {
    const q = libSearch.trim().toLowerCase();
    return !q || f.fileName.toLowerCase().includes(q) || f.folderLabel.toLowerCase().includes(q);
  });

  return (
    <div ref={bodyRef} style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', overflow: 'hidden' }}>
      {/* LEFT PANE: Sources + Highlights/Dialogues */}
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
        {/* Upper Switcher */}
        <div
          style={{
            height: resolvedLeftUpperH,
            flexShrink: 0,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden'
          }}
        >
          <div
            style={{
              padding: '8px 10px',
              borderBottom: '1px solid var(--border)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 6
            }}
          >
            <div style={{ display: 'flex', gap: 4 }}>
              <button
                className={`dc-btn dc-btn-xs ${upperTab === 'sources' ? 'dc-btn-primary' : ''}`}
                onClick={() => setUpperTab('sources')}
              >
                当前剧集 ({project.sources.length})
              </button>
              <button
                className={`dc-btn dc-btn-xs ${upperTab === 'library' ? 'dc-btn-primary' : ''}`}
                onClick={() => setUpperTab('library')}
              >
                剧情素材 ({snapshot.mediaLibrarySnapshot.drama.files.length})
              </button>
            </div>
          </div>

          {upperTab === 'sources' ? (
            <>
              <div
                style={{
                  padding: '6px 10px',
                  borderBottom: '1px solid var(--border)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 5,
                  flexWrap: 'wrap'
                }}
              >
                <button
                  className="dc-btn dc-btn-xs"
                  disabled={project.sources.length === 0}
                  onClick={() =>
                    setAllSourcesChecked(
                      project.sources.map((s) => s.id),
                      !allSourcesChecked
                    )
                  }
                >
                  {allSourcesChecked ? '取消全选' : '全选'}
                </button>
                <button
                  className="dc-btn dc-btn-xs"
                  disabled={project.sources.length === 0}
                  onClick={() => void runStudioAction(() => window.dramacut.redetectEpisodes())}
                >
                  识别集数
                </button>
                <button
                  className="dc-btn dc-btn-xs"
                  disabled={project.sources.length === 0}
                  onClick={() => setShowAnalysisModal(true)}
                >
                  重分析
                </button>
                <button
                  className="dc-btn dc-btn-xs dc-btn-danger"
                  disabled={checkedIDs.length === 0 || removeDisabled}
                  title={
                    removeDisabled
                      ? '当前项目正在执行 AI 任务或已锁定，暂不可移除'
                      : checkedIDs.length === 0
                        ? '请先勾选要从当前项目移除的剧集'
                        : `从当前项目移除已勾选的 ${checkedIDs.length} 集剧集（不删除原文件）`
                  }
                  onClick={() => requestRemoveSources(checkedIDs)}
                >
                  <Trash2 size={11} />
                  {checkedIDs.length > 0 ? `移除 (${checkedIDs.length})` : '移除'}
                </button>
              </div>

              <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
                {project.sources.length === 0 ? (
                  <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-tertiary)', fontSize: 12 }}>
                    拖入视频文件夹或点击右上角「导入素材」
                  </div>
                ) : (
                  project.sources.map((src) => {
                    const isFocused = focusSource?.id === src.id;
                    const isChecked = checkedSourceMap[src.id] !== false;
                    const analyzedCount = src.highlights?.length ?? 0;
                    const pct =
                      src.duration > 0 ? Math.min(100, Math.round((src.visualThrough / src.duration) * 100)) : 0;

                    return (
                      <div
                        key={src.id}
                        className="dc-source-card"
                        onClick={() => {
                          setFocusSourceID(src.id);
                          playSourceRange(src.id, 0, Math.max(1, src.duration), 'source');
                          setMontagePlaying(false);
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setContextMenu({ x: e.clientX, y: e.clientY, source: src });
                        }}
                        style={{
                          padding: '6px 8px',
                          borderRadius: 7,
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          gap: 7,
                          background: isFocused
                            ? 'color-mix(in srgb, var(--accent) 14%, transparent)'
                            : 'var(--card)',
                          border: isFocused
                            ? '1px solid color-mix(in srgb, var(--accent) 45%, transparent)'
                            : '1px solid var(--border)'
                        }}
                      >
                        <button
                          onClick={(ev) => {
                            ev.stopPropagation();
                            setSourceChecked(src.id, !isChecked);
                          }}
                          style={{ color: isChecked ? 'var(--accent)' : 'var(--text-tertiary)', flexShrink: 0 }}
                        >
                          {isChecked ? <CheckSquare size={14} /> : <Square size={14} />}
                        </button>

                        <button
                          className="dc-badge mono"
                          title="点击修改集数"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            setEditEpisodeSourceID(src.id);
                          }}
                          style={{
                            background: 'var(--card-secondary)',
                            color: 'var(--accent)',
                            fontSize: 10.5
                          }}
                        >
                          EP{String(src.episode).padStart(2, '0')}
                        </button>

                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div className="truncate" style={{ fontSize: 12, fontWeight: 500 }}>
                            {SourceLanguageHelper.sourceDisplayName(src)}
                          </div>
                          <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)', display: 'flex', gap: 6 }}>
                            <span>{clock(src.duration)}</span>
                            <span>{SourceLanguageHelper.displayLanguage(src)}</span>
                            {src.error ? (
                              <span style={{ color: 'var(--danger)' }}>异常</span>
                            ) : src.highlights ? (
                              <span style={{ color: 'var(--success)' }}>{analyzedCount} 高光</span>
                            ) : pct > 0 ? (
                              <span style={{ color: 'var(--processing)' }}>{pct}%</span>
                            ) : (
                              <span>待分析</span>
                            )}
                          </div>
                        </div>

                        <button
                          type="button"
                          className="dc-source-remove-btn"
                          disabled={removeDisabled}
                          title={
                            removeDisabled
                              ? '当前项目正在执行 AI 任务或已锁定，暂不可移除'
                              : '从当前项目移除此集（不删除原文件）'
                          }
                          aria-label={`移除 EP${String(src.episode).padStart(2, '0')}`}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            requestRemoveSources([src.id]);
                          }}
                        >
                          <X size={13} />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </>
          ) : (
            <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', padding: 8, gap: 6 }}>
              <div style={{ position: 'relative' }}>
                <Search
                  size={12}
                  style={{ position: 'absolute', left: 8, top: 8, color: 'var(--text-tertiary)' }}
                />
                <input
                  className="dc-input"
                  style={{ paddingLeft: 24 }}
                  placeholder="搜索素材库剧情视频…"
                  value={libSearch}
                  onChange={(e) => setLibSearch(e.target.value)}
                />
              </div>
              <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
                {mediaDramaFiles.slice(0, 60).map((f) => (
                  <div
                    key={f.id}
                    style={{
                      padding: '6px 8px',
                      borderRadius: 6,
                      background: 'var(--card)',
                      border: '1px solid var(--border)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div className="truncate" style={{ fontSize: 11.5 }}>{f.fileName}</div>
                      <div className="truncate" style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>
                        {f.folderLabel}
                      </div>
                    </div>
                    <button
                      className="dc-btn dc-btn-xs"
                      onClick={() => void runStudioAction(() => window.dramacut.addSources([f.path]))}
                    >
                      <Plus size={11} />
                      导入
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <HorizontalSplitHandle
          onDragStart={() => {
            dragAnchorRef.current.leftUpper = resolvedLeftUpperH;
            latestSplitRef.current.leftUpper = resolvedLeftUpperH;
          }}
          onDragTotal={(dy) => {
            const next = LayoutMetrics.clampVerticalSplitHeight({
              startHeight: dragAnchorRef.current.leftUpper,
              deltaY: dy,
              minUpper: 150,
              minLower: 180,
              availableHeight: totalBodyHeight
            });
            latestSplitRef.current.leftUpper = next;
            setLeftUpperH(next);
          }}
          onDragEnd={() => {
            saveSplitNum('montageLeftUpperHeight', latestSplitRef.current.leftUpper);
          }}
          onReset={() => {
            setLeftUpperH(265);
            latestSplitRef.current.leftUpper = 265;
            saveSplitNum('montageLeftUpperHeight', 265);
          }}
        />

        {/* Lower Switcher: Highlights vs Dialogues */}
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          <div
            style={{
              padding: '6px 10px',
              borderBottom: '1px solid var(--border)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between'
            }}
          >
            <div style={{ display: 'flex', gap: 4 }}>
              <button
                className={`dc-btn dc-btn-xs ${lowerTab === 'highlights' ? 'dc-btn-primary' : ''}`}
                onClick={() => setLowerTab('highlights')}
              >
                高光候选 ({displayedHighlights.length})
              </button>
              <button
                className={`dc-btn dc-btn-xs ${lowerTab === 'dialogue' ? 'dc-btn-primary' : ''}`}
                onClick={() => setLowerTab('dialogue')}
              >
                台词 ({focusSource?.segments.length ?? 0})
              </button>
            </div>

            {lowerTab === 'highlights' && (
              <button
                className="dc-btn dc-btn-xs"
                onClick={() => setHighlightAllEpisodes((v) => !v)}
              >
                {highlightAllEpisodes ? '全部集' : '当前集'}
              </button>
            )}
          </div>

          {lowerTab === 'highlights' ? (
            <div
              ref={highlightsVirtual.containerRef}
              style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 8, display: 'flex', flexDirection: 'column', gap: 6 }}
            >
              {displayedHighlights.length === 0 ? (
                <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-tertiary)', fontSize: 12 }}>
                  暂无 AI 高光候选，请点击右上角「开始分析」，或在监视器点击「精修入出点」手动剪辑
                </div>
              ) : (
                <>
                  {highlightsVirtual.topSpacerPx > 0 && (
                    <div style={{ height: highlightsVirtual.topSpacerPx, flexShrink: 0 }} />
                  )}
                  {displayedHighlights
                    .slice(highlightsVirtual.startIndex, highlightsVirtual.endIndex)
                    .map(({ source, clip, index }) => {
                  const color = roleColor(clip.pick.role, palette);
                  return (
                    <div
                      key={`${source.id}-${clip.id}-${index}`}
                      onClick={() => playSourceRange(source.id, clip.pick.start, clip.pick.end, 'pick')}
                      style={{
                        padding: 8,
                        borderRadius: 8,
                        background: 'var(--card)',
                        border: '1px solid var(--border)',
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 5
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                          <span
                            className="dc-badge"
                            style={{ background: color, color: contrastTextForHex(color), fontSize: 10 }}
                          >
                            {NARRATIVE_ROLE_LABELS[clip.pick.role]}
                          </span>
                          <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                            EP{source.episode} · {clipLength(clip).toFixed(1)}s
                          </span>
                        </div>
                        <span className="mono" style={{ fontSize: 11, fontWeight: 700, color: 'var(--accent)' }}>
                          {clip.pick.score}分
                        </span>
                      </div>

                      <div style={{ fontSize: 12, color: 'var(--text-primary)' }}>
                        {clip.pick.reason}
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 2 }}>
                        <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
                          {clock(clip.pick.start)} – {clock(clip.pick.end)}
                        </span>
                        <div style={{ display: 'flex', gap: 4 }}>
                          <button
                            className="dc-btn dc-btn-xs"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              setTrimTarget({
                                kind: 'pickEdit',
                                sourceID: source.id,
                                pickIndex: index,
                                start: clip.pick.start,
                                end: clip.pick.end
                              });
                            }}
                          >
                            精修
                          </button>
                          <button
                            className="dc-btn dc-btn-xs dc-btn-primary"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              const copy: Clip = { ...clip, id: crypto.randomUUID().toUpperCase() };
                              void runStudioAction(() =>
                                window.dramacut.appendClipsToTimeline([copy], '高光加入时间线')
                              );
                            }}
                          >
                            + 时间线
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
                  {highlightsVirtual.bottomSpacerPx > 0 && (
                    <div style={{ height: highlightsVirtual.bottomSpacerPx, flexShrink: 0 }} />
                  )}
                </>
              )}
            </div>
          ) : (
            <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
              <div style={{ padding: 8, borderBottom: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <div style={{ position: 'relative', flex: 1, minWidth: 0 }}>
                    <Search size={12} style={{ position: 'absolute', left: 8, top: 8, color: 'var(--text-tertiary)' }} />
                    <input
                      className="dc-input"
                      style={{ paddingLeft: 24, width: '100%' }}
                      placeholder={dialogueAllEpisodes ? '全剧跨集搜索原声或译文台词…' : '搜索本集原声或译文台词…'}
                      value={dialogueSearch}
                      onChange={(e) => setDialogueSearch(e.target.value)}
                    />
                  </div>
                  <button
                    className={`dc-btn dc-btn-xs ${!dialogueAllEpisodes ? 'dc-btn-primary' : ''}`}
                    style={{ padding: '4px 6px', flexShrink: 0 }}
                    onClick={() => setDialogueAllEpisodes(false)}
                    title="仅搜索当前集台词"
                  >
                    本集
                  </button>
                  <button
                    className={`dc-btn dc-btn-xs ${dialogueAllEpisodes ? 'dc-btn-primary' : ''}`}
                    style={{ padding: '4px 6px', flexShrink: 0 }}
                    onClick={() => setDialogueAllEpisodes(true)}
                    title="跨全剧所有已转写剧集搜索台词"
                  >
                    全剧
                  </button>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    {(() => {
                      const { cachedExtraCodes, curTarget, isPresetTarget } = translationLangMeta;
                      return (
                        <select
                          className="dc-select"
                          style={{ fontSize: 11, padding: '3px 6px' }}
                          disabled={locked}
                          value={curTarget}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (val === '__custom__') {
                              setCustomLangDraft(
                                isPresetTarget ? '' : TranslationTarget.displayLabel(curTarget)
                              );
                              setCustomLangOpen(true);
                              return;
                            }
                            setCustomLangOpen(false);
                            void runStudioAction(() =>
                              window.dramacut.updateProject({ translationTarget: val })
                            );
                          }}
                        >
                          {TranslationTarget.presets.map((p) => (
                            <option key={p.code} value={p.code}>
                              {p.label}
                            </option>
                          ))}
                          {Array.from(cachedExtraCodes).map((code) => (
                            <option key={code} value={code}>
                              自定义：{TranslationTarget.displayLabel(code)}
                            </option>
                          ))}
                          <option value="__custom__">＋ 自定义语种…</option>
                        </select>
                      );
                    })()}
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 11 }}>
                      <input
                        type="checkbox"
                        disabled={locked}
                        checked={project.showTranslation}
                        onChange={(e) =>
                          void runStudioAction(() =>
                            window.dramacut.updateProject({ showTranslation: e.target.checked })
                          )
                        }
                      />
                      译文
                    </label>
                  </div>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <button
                      className="dc-btn dc-btn-xs"
                      disabled={!focusSource || focusSource.segments.length === 0 || locked}
                      onClick={() => {
                        if (!focusSource) return;
                        void runStudioAction(() =>
                          window.dramacut.translateEpisode(
                            focusSource.id,
                            project.translationTarget,
                            TranslationTarget.displayLabel(project.translationTarget)
                          )
                        );
                      }}
                    >
                      <Languages size={11} />
                      译本集
                    </button>
                    <button
                      className="dc-btn dc-btn-xs"
                      disabled={locked}
                      onClick={() =>
                        void runStudioAction(() =>
                          window.dramacut.translateAllTranscribed(
                            project.translationTarget,
                            TranslationTarget.displayLabel(project.translationTarget)
                          )
                        )
                      }
                    >
                      全部译
                    </button>
                  </div>
                </div>
                {customLangOpen && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <input
                      className="dc-input"
                      style={{ flex: 1, fontSize: 11, padding: '3px 7px' }}
                      placeholder="输入目标语种（如：越南语 / 马来语 / 阿拉伯语 / vi）"
                      value={customLangDraft}
                      onChange={(e) => setCustomLangDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing) return;
                        if (e.key === 'Enter' && customLangDraft.trim() && !locked) {
                          const code = TranslationTarget.normalizedCode(customLangDraft);
                          if (!code || code === '__custom__') return;
                          setCustomLangOpen(false);
                          void runStudioAction(() =>
                            window.dramacut.updateProject({ translationTarget: code })
                          );
                        } else if (e.key === 'Escape') {
                          setCustomLangOpen(false);
                        }
                      }}
                    />
                    <button
                      className="dc-btn dc-btn-primary dc-btn-xs"
                      disabled={locked || !customLangDraft.trim() || customLangDraft.trim() === '__custom__'}
                      onClick={() => {
                        const code = TranslationTarget.normalizedCode(customLangDraft);
                        if (!code || code === '__custom__') return;
                        setCustomLangOpen(false);
                        void runStudioAction(() =>
                          window.dramacut.updateProject({ translationTarget: code })
                        );
                      }}
                    >
                      确定
                    </button>
                    <button
                      className="dc-btn dc-btn-xs"
                      onClick={() => setCustomLangOpen(false)}
                    >
                      取消
                    </button>
                  </div>
                )}
              </div>

              <div
                ref={dialogueVirtual.containerRef}
                style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 6, display: 'flex', flexDirection: 'column', gap: 4 }}
              >
                {filteredDialogues.length === 0 ? (
                  <div style={{ padding: '20px 10px', textAlign: 'center', color: 'var(--text-tertiary)', fontSize: 11.5 }}>
                    {dialogueSearch.trim()
                      ? `未在${dialogueAllEpisodes ? '全剧' : '本集'}找到匹配「${dialogueSearch.trim()}」的台词`
                      : '当前暂无已转写台词，请先运行分析'}
                  </div>
                ) : (
                  <>
                    {dialogueVirtual.topSpacerPx > 0 && (
                      <div style={{ height: dialogueVirtual.topSpacerPx, flexShrink: 0 }} />
                    )}
                    {filteredDialogues
                      .slice(dialogueVirtual.startIndex, dialogueVirtual.endIndex)
                      .map(({ source, seg, key }) => {
                    const checked = Boolean(checkedDialogues[key]);
                    const trans = project.showTranslation ? seg.translations?.[project.translationTarget] : '';
                    return (
                      <div
                        key={key}
                        onClick={() => {
                          if (focusSource?.id !== source.id) {
                            setFocusSourceID(source.id);
                          }
                          playSourceRange(
                            source.id,
                            Math.max(0, seg.start),
                            Math.min(Math.max(0.5, source.duration), seg.end + 0.4),
                            'pick'
                          );
                        }}
                        style={{
                          padding: '6px 8px',
                          borderRadius: 6,
                          background: checked
                            ? 'color-mix(in srgb, var(--accent) 12%, transparent)'
                            : 'var(--card)',
                          border: '1px solid var(--border)',
                          display: 'flex',
                          alignItems: 'flex-start',
                          gap: 6,
                          cursor: 'pointer'
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onClick={(ev) => ev.stopPropagation()}
                          onChange={(ev) =>
                            setCheckedDialogues((prev) => ({ ...prev, [key]: ev.target.checked }))
                          }
                          style={{ marginTop: 3 }}
                        />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                            {dialogueAllEpisodes && (
                              <span
                                className="dc-badge mono"
                                style={{
                                  fontSize: 9.5,
                                  padding: '0 4px',
                                  background: 'color-mix(in srgb, var(--accent) 16%, transparent)',
                                  color: 'var(--accent)'
                                }}
                              >
                                EP{String(source.episode).padStart(2, '0')}
                              </span>
                            )}
                            <span className="mono" style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>
                              {clock(seg.start)} – {clock(seg.end)}
                            </span>
                          </div>
                          <div style={{ fontSize: 11.5 }}>{seg.text}</div>
                          {trans && <div style={{ fontSize: 11, color: 'var(--accent)', marginTop: 2 }}>{trans}</div>}
                        </div>
                      </div>
                    );
                  })}
                    {dialogueVirtual.bottomSpacerPx > 0 && (
                      <div style={{ height: dialogueVirtual.bottomSpacerPx, flexShrink: 0 }} />
                    )}
                  </>
                )}
              </div>

              {selectedDialogueEntries.length > 0 && (
                <div
                  style={{
                    padding: '8px 10px',
                    borderTop: '1px solid var(--border)',
                    background: 'var(--surface)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between'
                  }}
                >
                  <span style={{ fontSize: 11.5 }}>已选 {selectedDialogueEntries.length} 句台词</span>
                  <button
                    className="dc-btn dc-btn-primary dc-btn-xs"
                    onClick={() => void handleAppendSelectedDialogues()}
                  >
                    合并加入时间线
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <VerticalSplitHandle
        onDragStart={beginLeftResize}
        onDragTotal={dragLeftTotal}
        onDragEnd={finishSideResize}
        onReset={() => {
          setLeftW(280);
          latestSplitRef.current.left = 280;
          saveSplitNum('montageLeftWidth', 280);
        }}
      />

      {/* CENTER PANE: Video Theater + Inline I/O Controls */}
      <div
        style={{
          flex: 1,
          minWidth: minCenterW,
          display: 'flex',
          flexDirection: 'column',
          background: 'var(--window-bg)',
          padding: 10,
          gap: 8,
          overflow: 'hidden'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', rowGap: 4, columnGap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flex: '1 1 130px' }}>
            <span className="dc-badge" style={{ background: 'var(--card)', color: 'var(--accent)', flexShrink: 0 }}>
              {montageMode === 'timeline'
                ? `时间线连播 (${montageClipIndex + 1}/${Math.max(1, project.clips.length)})`
                : montageMode === 'pick'
                  ? '高光单段试看'
                  : '原片监视'}
            </span>
            <span className="truncate" style={{ fontSize: 12, fontWeight: 600 }}>
              {(() => {
                const headerSource = activeVideoSource ?? focusSource;
                return headerSource
                  ? `EP${String(headerSource.episode).padStart(2, '0')} · ${SourceLanguageHelper.sourceDisplayName(headerSource)}`
                  : '未选择原片';
              })()}
            </span>
          </div>

          <div style={{ display: 'flex', gap: 4, flexShrink: 0, flexWrap: 'wrap' }}>
            <button
              className="dc-btn dc-btn-xs"
              title={isTightVideoFit ? '恢复默认分栏比例' : '收窄播放区至紧贴视频宽度，消除两侧黑边'}
              onClick={isTightVideoFit ? resetCenterWidths : snapCenterToVideo}
            >
              {isTightVideoFit ? <Maximize2 size={11} /> : <Minimize2 size={11} />}
              {isTightVideoFit ? '还原比例' : '紧贴视频'}
            </button>
            <button
              className="dc-btn dc-btn-xs"
              disabled={!focusSource}
              onClick={() => focusSource && setEditEpisodeSourceID(focusSource.id)}
            >
              素材设置
            </button>
            <button
              className="dc-btn dc-btn-xs"
              disabled={!focusSource}
              onClick={() => {
                if (!focusSource) return;
                const pb = useStudioStore.getState().montagePlayback;
                const currentSrcTime =
                  pb.mode === 'pick'
                    ? pb.from + pb.playhead
                    : pb.mode === 'timeline'
                      ? 0
                      : pb.playhead;
                const a = Math.max(0, currentSrcTime - 2);
                const b = Math.min(focusSource.duration, a + 6);
                setTrimTarget({
                  kind: 'appendFromSource',
                  sourceID: focusSource.id,
                  start: Math.min(a, b),
                  end: Math.max(a, b),
                  initialPlayhead: currentSrcTime
                });
              }}
            >
              <Scissors size={11} />
              精修入出点
            </button>
          </div>
        </div>

        {/* Video Container (directly resizable via left/right edges, protected from shrinking below video width) */}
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
                : { height: '100%', aspectRatio: String(videoAspect), maxWidth: '100%', maxHeight: '100%' }
            }
          >
            <SequencePlayer
              segments={playerSegments}
              isPlaying={montageIsPlaying}
              seekTime={seekTarget}
              seekToken={seekToken}
              emptyText="导入剧情素材后，可在此实时播放原片或 0 秒无缝连播时间线"
              onPlayheadUpdate={(t, idx) => setMontagePlayhead(t, idx)}
              onEnded={() => setMontagePlaying(false)}
              onVideoDimensions={(w, h) => {
                setLiveVideoSize((prev) =>
                  prev && prev.sourceID === activeSourceKey && prev.w === w && prev.h === h
                    ? prev
                    : { sourceID: activeSourceKey, w, h }
                );
              }}
              onRequestFallbackProxy={async () => {
                if (montageMode === 'timeline' && project.clips.length > 0) {
                  return window.dramacut.renderCompatibleTimelinePreview(
                    project.clips,
                    snapshot.displaySettings.exportResolution
                  );
                }
                if (montageMode === 'pick' && activeVideoSource) {
                  const pickClip: Clip = {
                    id: 'preview-pick',
                    source: activeVideoSource.id,
                    audio: activeVideoSource.audio ?? null,
                    pick: {
                      start: montageFrom,
                      end: Math.max(montageFrom + 0.1, montageTo),
                      kind: '试看',
                      reason: '',
                      score: 0,
                      role: 'climax'
                    }
                  };
                  return window.dramacut.renderCompatibleTimelinePreview(
                    [pickClip],
                    snapshot.displaySettings.exportResolution
                  );
                }
                if (activeVideoSource?.path) {
                  return window.dramacut.resolvePlayableOverlayProxy(activeVideoSource.path, false);
                }
                return null;
              }}
            />
          </div>
        </div>

        {/* Transport Bar */}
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
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              className="dc-btn dc-btn-primary dc-btn-xs"
              disabled={playerSegments.length === 0}
              onClick={() => setMontagePlaying(!montageIsPlaying)}
            >
              {montageIsPlaying ? <Pause size={12} /> : <Play size={12} fill="currentColor" />}
            </button>

            <MontagePlayheadScrubber
              totalPlayerDuration={totalPlayerDuration}
              onSeek={(t) => {
                setSeekTarget(t);
                setSeekToken((n) => n + 1);
                setMontagePlayhead(t);
              }}
            />
          </div>
        </div>
      </div>

      <VerticalSplitHandle
        onDragStart={beginRightResize}
        onDragTotal={dragRightTotal}
        onDragEnd={finishSideResize}
        onReset={() => {
          setRightW(350);
          latestSplitRef.current.right = 350;
          saveSplitNum('montageRightWidth', 350);
        }}
      />

      {/* RIGHT PANE: Candidates + Rough Timeline */}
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
        {/* Top half: Montage Candidates */}
        <div
          style={{
            height: resolvedRightUpperH,
            flexShrink: 0,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden'
          }}
        >
          <div style={{ padding: '8px 10px', borderBottom: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <strong style={{ fontSize: 12.5 }}>候选方案 ({project.montageCandidates.length})</strong>
              <div style={{ display: 'flex', gap: 4 }}>
                <button
                  className="dc-btn dc-btn-xs"
                  disabled={locked || isProjectDirecting || isProjectAnalyzing}
                  title="0 秒免费本地规则重排候选方案"
                  onClick={() =>
                    void runStudioAction(() =>
                      window.dramacut.refreshLocalCandidates({
                        checkedIDs,
                        incrementSeed: true
                      })
                    )
                  }
                >
                  <RefreshCw size={11} />
                  秒换一批
                </button>
                <button
                  className="dc-btn dc-btn-primary dc-btn-xs"
                  disabled={locked || project.sources.length === 0 || isProjectDirecting}
                  title={
                    isProjectDirecting
                      ? isDirectingRunning
                        ? 'AI 总编导正在编排方案，请稍候…'
                        : `已加入后台队列，前方还有 ${directingAheadAICount} 个 AI 任务`
                      : '调用大模型理解高光剧情，按投流节奏智能编排方案'
                  }
                  onClick={() =>
                    void runStudioAction(() => window.dramacut.requestAIMontageDirection(checkedIDs))
                  }
                >
                  {isProjectDirecting ? (
                    <Loader2 size={11} style={{ animation: 'spin 1s linear infinite' }} />
                  ) : (
                    <Sparkles size={11} />
                  )}
                  {isProjectDirecting ? (isDirectingRunning ? '编排中…' : '排队中…') : 'AI 编排'}
                </button>
              </div>
            </div>

            {/* Target Duration + Scope + Cut Style */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
              {MONTAGE_TARGET_PRESETS.map((sec) => (
                <button
                  key={sec}
                  className={`dc-btn dc-btn-xs ${Math.abs(project.target - sec) < 0.05 ? 'dc-btn-primary' : ''}`}
                  style={{ padding: '3px 6px' }}
                  onClick={() =>
                    void runStudioAction(() =>
                      window.dramacut.refreshLocalCandidates({
                        checkedIDs,
                        incrementSeed: false,
                        newTarget: sec
                      })
                    )
                  }
                >
                  {sec}s
                </button>
              ))}
              <input
                className="dc-input mono"
                style={{ width: 48, padding: '2px 5px', fontSize: 11 }}
                title={`自定义目标时长（${MONTAGE_TARGET_MIN_SECONDS}–${MONTAGE_TARGET_MAX_SECONDS} 秒，回车生效）`}
                placeholder={`${Number.isInteger(project.target) ? project.target : Number(project.target.toFixed(1))}s`}
                value={customTargetInput}
                onChange={(e) => setCustomTargetInput(e.target.value)}
                onKeyDown={async (e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    const v = parseCustomTargetSeconds(customTargetInput);
                    if (v == null) {
                      void runStudioAction(() =>
                        window.dramacut.setStatusMessage(
                          `请输入 ${MONTAGE_TARGET_MIN_SECONDS}–${MONTAGE_TARGET_MAX_SECONDS} 秒之间的有效目标时长。`
                        )
                      );
                      return;
                    }
                    if (isProjectAnalyzing) {
                      void runStudioAction(() =>
                        window.dramacut.setStatusMessage('AI 分析运行中，待完成后再调整目标时长。')
                      );
                      return;
                    }
                    const snap = await runStudioAction(() =>
                      window.dramacut.refreshLocalCandidates({
                        checkedIDs,
                        incrementSeed: false,
                        newTarget: v
                      })
                    );
                    if (snap && !snap.issue) {
                      setCustomTargetInput('');
                    }
                  }
                }}
              />
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                {CANDIDATE_SCOPE_MODES.map((m) => (
                  <button
                    key={m}
                    className={`dc-btn dc-btn-xs ${project.candidateScope === m ? 'dc-btn-primary' : ''}`}
                    onClick={() =>
                      void runStudioAction(() =>
                        window.dramacut.refreshLocalCandidates({
                          checkedIDs,
                          incrementSeed: false,
                          newScope: m
                        })
                      )
                    }
                  >
                    {m}
                  </button>
                ))}
                {CUT_STYLES.map((st) => (
                  <button
                    key={st}
                    className={`dc-btn dc-btn-xs ${project.preferredCutStyle === st ? 'dc-btn-primary' : ''}`}
                    onClick={() =>
                      void runStudioAction(() =>
                        window.dramacut.refreshLocalCandidates({
                          checkedIDs,
                          incrementSeed: false,
                          newCutStyle: st
                        })
                      )
                    }
                  >
                    {st}
                  </button>
                ))}
              </div>
              {project.montageCandidates.length > 0 && (
                <button
                  className="dc-btn dc-btn-xs"
                  onClick={() => setShowBatchExportModal(true)}
                >
                  批量导出
                </button>
              )}
            </div>
          </div>

          <div
            ref={candidatesListRef}
            style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 8, display: 'flex', flexDirection: 'column', gap: 6 }}
          >
            {isProjectDirecting && directingJob && (
              <div
                style={{
                  padding: '8px 10px',
                  borderRadius: 8,
                  background: 'color-mix(in srgb, var(--processing) 12%, transparent)',
                  border: '1px solid color-mix(in srgb, var(--processing) 36%, transparent)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  flexShrink: 0
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <Loader2
                    size={14}
                    color="var(--processing)"
                    style={{ animation: 'spin 1s linear infinite', flexShrink: 0 }}
                  />
                  <div style={{ minWidth: 0 }}>
                    <div className="truncate" style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-primary)' }}>
                      {isDirectingRunning
                        ? directingPhase
                        : `AI 编排排队中（前方 ${directingAheadAICount} 个 AI 任务）`}
                    </div>
                    <div className="truncate" style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 1 }}>
                      {isDirectingRunning
                        ? '正在调用大模型重组高光剧情顺序，请稍候'
                        : `当前执行：${directingCurrentAIJob?.title ?? '后台 AI 任务'}`}
                    </div>
                  </div>
                </div>
                <button
                  className="dc-btn dc-btn-xs dc-btn-danger"
                  style={{ flexShrink: 0 }}
                  onClick={() => void runStudioAction(() => window.dramacut.cancelJob(directingJob.id))}
                >
                  取消
                </button>
              </div>
            )}

            {!isProjectDirecting && aiDirectDoneNotice && (
              <div
                style={{
                  padding: '6px 10px',
                  borderRadius: 8,
                  background: 'color-mix(in srgb, var(--success) 12%, transparent)',
                  border: '1px solid color-mix(in srgb, var(--success) 35%, transparent)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  flexShrink: 0
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                  <CheckCircle2 size={13} color="var(--success)" style={{ flexShrink: 0 }} />
                  <span className="truncate" style={{ fontSize: 11.5, color: 'var(--text-primary)' }}>
                    {aiDirectDoneNotice}
                  </span>
                </div>
                <button
                  onClick={() => setAiDirectDoneNotice(null)}
                  style={{ color: 'var(--text-tertiary)', display: 'inline-flex', flexShrink: 0 }}
                  title="关闭提示"
                >
                  <X size={12} />
                </button>
              </div>
            )}

            {project.montageCandidates.length === 0 ? (
              !isProjectDirecting && (
                <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-tertiary)', fontSize: 12 }}>
                  分析完成后将自动生成多种节奏的候选成片方案
                </div>
              )
            ) : (
              project.montageCandidates.map((cand) => {
                const isActive = project.activeCandidateID === cand.id;
                const dur = candidateDuration(cand);
                const badgeText = cand.badge?.trim() || '';
                const showBadge = Boolean(badgeText) && badgeText !== cand.style;
                const isAIBadge = /ai/i.test(badgeText);
                return (
                  <div
                    key={cand.id}
                    onClick={() => void runStudioAction(() => window.dramacut.applyCandidate(cand.id))}
                    style={{
                      padding: 8,
                      borderRadius: 8,
                      cursor: 'pointer',
                      background: isActive
                        ? 'color-mix(in srgb, var(--accent) 14%, transparent)'
                        : 'var(--card)',
                      border: isActive
                        ? '1px solid var(--accent)'
                        : '1px solid var(--border)',
                      opacity: isProjectDirecting ? 0.72 : 1,
                      transition: 'opacity 0.15s ease'
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                        <span
                          className="dc-badge"
                          style={{
                            background: cand.style === '顺剪' ? 'color-mix(in srgb, var(--processing) 20%, transparent)' : 'color-mix(in srgb, var(--warning) 20%, transparent)',
                            color: cand.style === '顺剪' ? 'var(--processing)' : 'var(--warning)',
                            fontSize: 10
                          }}
                        >
                          {cand.style}
                        </span>
                        <span className="truncate" style={{ fontSize: 12, fontWeight: 600 }}>
                          {cand.title}
                        </span>
                      </div>
                      <span className="mono" style={{ fontSize: 11, color: 'var(--accent)', fontWeight: 700 }}>
                        {clock(dur)}
                      </span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', marginTop: 4 }}>
                      {showBadge && (
                        <span
                          className="dc-badge"
                          style={{
                            padding: '1px 6px',
                            fontSize: 10,
                            background: isAIBadge
                              ? 'color-mix(in srgb, var(--accent) 18%, transparent)'
                              : 'var(--card-secondary)',
                            color: isAIBadge ? 'var(--accent)' : 'var(--text-secondary)',
                            border: isAIBadge
                              ? '1px solid color-mix(in srgb, var(--accent) 35%, transparent)'
                              : '1px solid var(--border)'
                          }}
                        >
                          {isAIBadge && <Sparkles size={9} />}
                          {badgeText}
                        </span>
                      )}
                      <span style={{ fontSize: 11, color: 'var(--text-secondary)', flex: 1 }}>
                        {cand.subtitle} · {cand.clips.length}段 · {cand.score}分
                      </span>
                      <button
                        type="button"
                        className="dc-btn dc-btn-xs"
                        style={{ padding: '1px 6px', fontSize: 10 }}
                        title="直接推送此候选方案到拼接台指定槽位"
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          const rect = e.currentTarget.getBoundingClientRect();
                          setStitchPushMenu((prev) =>
                            prev && prev.title === cand.title
                              ? null
                              : {
                                  x: rect.left,
                                  y: rect.bottom + 4,
                                  title: cand.title,
                                  clips: cand.clips
                                }
                          );
                        }}
                      >
                        <Layers size={10} />
                        送拼接 ▾
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        <HorizontalSplitHandle
          onDragStart={() => {
            dragAnchorRef.current.rightUpper = resolvedRightUpperH;
            latestSplitRef.current.rightUpper = resolvedRightUpperH;
          }}
          onDragTotal={(dy) => {
            const next = LayoutMetrics.clampVerticalSplitHeight({
              startHeight: dragAnchorRef.current.rightUpper,
              deltaY: dy,
              minUpper: 180,
              minLower: 220,
              availableHeight: totalBodyHeight
            });
            latestSplitRef.current.rightUpper = next;
            setRightUpperH(next);
          }}
          onDragEnd={() => {
            saveSplitNum('montageRightUpperHeight', latestSplitRef.current.rightUpper);
          }}
          onReset={() => {
            setRightUpperH(330);
            latestSplitRef.current.rightUpper = 330;
            saveSplitNum('montageRightUpperHeight', 330);
          }}
        />

        {/* Bottom half: Rough Timeline */}
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          <div
            style={{
              padding: '8px 10px',
              borderBottom: '1px solid var(--border)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 6,
              position: 'relative'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <strong style={{ fontSize: 12.5 }}>初剪时间线 ({project.clips.length})</strong>
              <span className="mono" style={{ fontSize: 11, color: 'var(--accent)' }}>
                {clock(projectDuration(project.clips))}
              </span>
            </div>

            <div ref={versionsRef} style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 4 }}>
              <button
                className="dc-btn dc-btn-primary dc-btn-xs"
                disabled={project.clips.length === 0}
                onClick={() => {
                  playTimelineFromIndex(project.clips, 0, 0);
                  setSeekTarget(0);
                  setSeekToken((n) => n + 1);
                }}
              >
                <Play size={11} fill="currentColor" />
                0秒连播
              </button>
              <button
                className="dc-btn dc-btn-xs"
                disabled={project.clips.length === 0}
                title="保存当前时间线快照"
                onClick={() => void runStudioAction(() => window.dramacut.saveTimelineVersion())}
              >
                存快照
              </button>
              <button
                className="dc-btn dc-btn-xs"
                disabled={project.versions.length === 0}
                title="恢复历史版本"
                onClick={() => setVersionsOpen((v) => !v)}
              >
                <History size={12} />
              </button>

              {versionsOpen && (
                <div
                  className="dc-context-menu"
                  style={{
                    position: 'absolute',
                    top: 'calc(100% + 4px)',
                    right: 0,
                    width: 220,
                    maxHeight: 220,
                    overflowY: 'auto'
                  }}
                >
                  {[...project.versions].reverse().map((ver, i) => (
                    <button
                      key={ver.id}
                      className="dc-context-item"
                      onClick={() => {
                        setVersionsOpen(false);
                        void runStudioAction(() => window.dramacut.restoreTimelineVersion(ver.id));
                      }}
                    >
                      <span>版本 #{project.versions.length - i}</span>
                      <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
                        {ver.clips.length}段 · {clock(projectDuration(ver.clips))}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 8, display: 'flex', flexDirection: 'column', gap: 5 }}>
            {project.clips.length === 0 ? (
              <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-tertiary)', fontSize: 12 }}>
                点击高光「+ 时间线」或应用候选方案即可开始排片
              </div>
            ) : (
              (dragPreviewClips ?? project.clips).map((clip, idx) => {
                const src = sourceByID.get(clip.source);
                const thumbKey = clipThumbKey(clip.source, clip.pick.start, src?.hash);
                const thumbUrl = clipThumbCache.get(thumbKey);
                const isSelected = activeTimelineClipID === clip.id;

                return (
                  <div
                    key={clip.id}
                    draggable
                    onDragStart={() => handleDragStartClip(idx)}
                    onDragOver={(e) => {
                      e.preventDefault();
                      handleDragOverClip(idx);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      didDropClipRef.current = true;
                    }}
                    onDragEnd={handleDragEndClip}
                    onClick={() => {
                      setActiveTimelineClipID(clip.id);
                      let offset = 0;
                      for (let k = 0; k < idx; k++) offset += clipLength(project.clips[k]);
                      playTimelineFromIndex(project.clips, idx, 0);
                      setSeekTarget(offset);
                      setSeekToken((n) => n + 1);
                    }}
                    style={{
                      padding: 6,
                      borderRadius: 7,
                      background: isSelected
                        ? 'color-mix(in srgb, var(--accent) 14%, transparent)'
                        : 'var(--card)',
                      border: isSelected ? '1px solid var(--accent)' : '1px solid var(--border)',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      cursor: 'grab'
                    }}
                  >
                    <div
                      style={{
                        width: 32,
                        height: 44,
                        borderRadius: 4,
                        background: thumbUrl ? '#080B10' : 'var(--card-secondary)',
                        overflow: 'hidden',
                        flexShrink: 0,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center'
                      }}
                    >
                      {thumbUrl ? (
                        <img
                          src={thumbUrl}
                          alt=""
                          draggable={false}
                          onError={() => clipThumbCache.invalidate(thumbKey)}
                          style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                        />
                      ) : (
                        <Film size={13} color="var(--text-tertiary)" />
                      )}
                    </div>

                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                        <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
                          #{idx + 1}
                        </span>
                        <span
                          className="dc-badge"
                          style={{
                            background: roleColor(clip.pick.role, palette),
                            color:
                              palette.isDark && (clip.pick.role === 'resolution' || clip.pick.role === 'conflict')
                                ? '#071316'
                                : '#FFFFFF',
                            fontSize: 9.5
                          }}
                        >
                          {NARRATIVE_ROLE_LABELS[clip.pick.role]}
                        </span>
                        <span style={{ fontSize: 11, fontWeight: 600 }}>
                          EP{src?.episode ?? '?'} · {clipLength(clip).toFixed(1)}s
                        </span>
                      </div>
                      <div className="truncate" style={{ fontSize: 11.5, marginTop: 2 }}>
                        {clip.pick.reason}
                      </div>
                      <div className="mono" style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>
                        {clock(clip.pick.start)} – {clock(clip.pick.end)}
                      </div>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                      <button
                        className="dc-btn dc-btn-xs"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          setTrimTarget({
                            kind: 'timelineClip',
                            clipID: clip.id,
                            sourceID: clip.source,
                            start: clip.pick.start,
                            end: clip.pick.end
                          });
                        }}
                      >
                        精修
                      </button>
                      <button
                        className="dc-btn dc-btn-xs dc-btn-danger"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          pendingDeletedClipIDsRef.current.add(clip.id);
                          const liveProject = getCurrentProject(useStudioStore.getState().snapshot);
                          const baseClips =
                            liveProject && liveProject.id === project.id ? liveProject.clips : project.clips;
                          const next = baseClips.filter(
                            (c) => !pendingDeletedClipIDsRef.current.has(c.id)
                          );
                          void runStudioAction(() =>
                            window.dramacut.setTimelineClips(next, '移除片段')
                          ).finally(() => {
                            pendingDeletedClipIDsRef.current.delete(clip.id);
                          });
                        }}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Export Actions Footer */}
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
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                className="dc-btn dc-btn-primary"
                style={{ flex: 1 }}
                disabled={project.clips.length === 0 || exportBusy}
                onClick={async () => {
                  if (exportBusy) return;
                  setExportBusy(true);
                  try {
                    await runStudioAction(() => window.dramacut.exportSingle());
                  } finally {
                    setExportBusy(false);
                  }
                }}
              >
                <Download size={13} />
                导出成品
              </button>
              <button
                className="dc-btn"
                disabled={project.clips.length === 0 || exportBusy}
                onClick={async () => {
                  if (exportBusy) return;
                  setExportBusy(true);
                  const activeCand = project.montageCandidates.find(
                    (c) => c.id === project.activeCandidateID
                  );
                  const stem = buildMontageExportStem({
                    projectName: project.name,
                    clips: project.clips,
                    sources: project.sources,
                    candidateTitle: activeCand?.title ?? null,
                    cutStyle: project.preferredCutStyle ?? '顺剪',
                    durationSeconds: projectDuration(project.clips),
                    includeProjectName: Boolean(snapshot.displaySettings.includeProjectNameInExport)
                  });
                  const defaultDir = getModuleExportDirPreview(
                    snapshot.displaySettings.exportFolderPath || snapshot.defaultExportFolderPath,
                    project.name,
                    'montage'
                  );
                  try {
                    const dest = await window.dramacut.pickSavePath(`${stem}.mp4`, defaultDir);
                    if (dest) {
                      await runStudioAction(() => window.dramacut.exportSingle(dest));
                    }
                  } catch {
                    // ignore dialog errors
                  } finally {
                    setExportBusy(false);
                  }
                }}
              >
                另存…
              </button>
            </div>
            <button
              className="dc-btn"
              disabled={project.clips.length === 0}
              title="将当前成片时间轴直接推入拼接台指定槽位（无需提前渲染）"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                const activeCand = project.montageCandidates.find(
                  (c) => c.id === project.activeCandidateID
                );
                const rect = e.currentTarget.getBoundingClientRect();
                const menuTitle = activeCand?.title || `${project.name}_高光混剪`;
                setStitchPushMenu((prev) =>
                  prev && prev.title === menuTitle
                    ? null
                    : {
                        x: rect.left,
                        y: rect.top - 10,
                        title: menuTitle,
                        clips: project.clips
                      }
                );
              }}
            >
              <Layers size={13} />
              送拼接槽 ▾
            </button>
            <button
              className="dc-btn"
              disabled={project.clips.length === 0 || exportBusy}
              title="保存混剪成片至 01_高光混剪 并送入特效台（同内容未改动时 0 秒复用）"
              onClick={async () => {
                if (exportBusy) return;
                const originProjectID = project?.id ?? null;
                setExportBusy(true);
                try {
                  const snap = await runStudioAction(() => window.dramacut.sendMontageToEffects());
                  const liveStore = useStudioStore.getState();
                  const liveProj =
                    liveStore.snapshot?.library.projects[liveStore.snapshot.library.current]?.id ??
                    null;
                  if (
                    snap &&
                    !snap.issue &&
                    !snap.locked &&
                    mountedRef.current &&
                    liveStore.activeModule === 'montage' &&
                    (!originProjectID || liveProj === originProjectID)
                  ) {
                    setActiveModule('effects');
                  }
                } finally {
                  if (mountedRef.current) {
                    setExportBusy(false);
                  }
                }
              }}
            >
              <Wand2 size={13} />
              导出并送入特效台
            </button>
          </div>
        </div>
      </div>

      {/* Push-to-Stitch Slot Popover */}
      {stitchPushMenu && (
        <div
          className="dc-context-menu"
          style={{
            left: Math.max(8, Math.min(stitchPushMenu.x, winSize.w - 264)),
            top: Math.max(
              8,
              Math.min(
                stitchPushMenu.y > winSize.h - 296
                  ? stitchPushMenu.y - Math.min(280, 52 + project.stitch.slots.length * 32)
                  : stitchPushMenu.y,
                Math.max(8, winSize.h - 296)
              )
            ),
            width: 248,
            maxWidth: 'calc(100vw - 16px)',
            maxHeight: 280,
            overflowY: 'auto',
            zIndex: 80
          }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="truncate" style={{ padding: '4px 10px', fontSize: 10.5, color: 'var(--text-tertiary)', fontWeight: 600 }}>
            推送「{stitchPushMenu.title}」到拼接槽位
          </div>
          <div className="dc-context-sep" />
          {project.stitch.slots.length === 0 ? (
            <div style={{ padding: '6px 10px', fontSize: 11.5, color: 'var(--text-tertiary)' }}>
              当前项目暂无拼接槽位，请先到拼接台配置。
            </div>
          ) : (
            project.stitch.slots.map((slot, idx) => (
              <div
                key={slot.id}
                style={{ display: 'flex', alignItems: 'center', gap: 4, paddingRight: 4, minWidth: 0 }}
              >
                <button
                  className="dc-context-item"
                  style={{ flex: 1, minWidth: 0 }}
                  onClick={async () => {
                    const target = stitchPushMenu;
                    setStitchPushMenu(null);
                    await runStudioAction(() =>
                      window.dramacut.addMontageCandidatesToStitchSlot(
                        [{ title: target.title, clips: target.clips }],
                        slot.id
                      )
                    );
                  }}
                >
                  <span className="truncate" style={{ display: 'block', minWidth: 0 }}>
                    {idx + 1}. {slot.name}{' '}
                    <span style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>
                      ({slot.items.length})
                    </span>
                  </span>
                </button>
                <button
                  className="dc-btn dc-btn-xs"
                  style={{ padding: '2px 5px', fontSize: 10, flexShrink: 0 }}
                  title="推入该槽位并跳转到拼接台"
                  onClick={async () => {
                    const target = stitchPushMenu;
                    const originProjectID = project?.id ?? null;
                    setStitchPushMenu(null);
                    const snap = await runStudioAction(() =>
                      window.dramacut.addMontageCandidatesToStitchSlot(
                        [{ title: target.title, clips: target.clips }],
                        slot.id
                      )
                    );
                    const liveStore = useStudioStore.getState();
                    const liveProj =
                      liveStore.snapshot?.library.projects[liveStore.snapshot.library.current]?.id ??
                      null;
                    if (
                      snap &&
                      !snap.issue &&
                      !snap.locked &&
                      mountedRef.current &&
                      liveStore.activeModule === 'montage' &&
                      (!originProjectID || liveProj === originProjectID)
                    ) {
                      setActiveModule('stitch');
                    }
                  }}
                >
                  跳转
                </button>
              </div>
            ))
          )}
        </div>
      )}

      {/* Source Context Menu */}
      {contextMenu && (
        <div
          ref={clampedContextMenu.ref}
          className="dc-context-menu"
          style={{
            left: clampedContextMenu.left,
            top: clampedContextMenu.top,
            maxHeight: clampedContextMenu.maxHeight
          }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            className="dc-context-item"
            onClick={() => {
              const s = contextMenu.source;
              setContextMenu(null);
              void runStudioAction(() => window.dramacut.reanalyzeSingle(s.id, false));
            }}
          >
            重新分析此集
          </button>
          <button
            className="dc-context-item"
            onClick={() => {
              const s = contextMenu.source;
              setContextMenu(null);
              void runStudioAction(() => window.dramacut.reanalyzeSingle(s.id, true));
            }}
          >
            保留台词重选高光
          </button>
          <button
            className="dc-context-item"
            onClick={() => {
              const s = contextMenu.source;
              setContextMenu(null);
              setEditEpisodeSourceID(s.id);
            }}
          >
            编辑集数与语言…
          </button>
          <button
            className="dc-context-item"
            onClick={() => {
              const s = contextMenu.source;
              setContextMenu(null);
              void runStudioAction(() => window.dramacut.relocateSource(s.id));
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <FolderOpen size={12} />
              重新定位原片…
            </span>
          </button>
          <div className="dc-context-sep" />
          <button
            className="dc-context-item danger"
            disabled={removeDisabled}
            onClick={() => {
              const s = contextMenu.source;
              setContextMenu(null);
              requestRemoveSources([s.id]);
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <Trash2 size={12} />
              从项目移除
            </span>
          </button>
        </div>
      )}

      {/* Confirm Remove Sources Modal */}
      {pendingRemoveSourceIDs && pendingRemoveSourceIDs.length > 0 && (
        <ConfirmRemoveSourcesModal
          sourceIDs={pendingRemoveSourceIDs}
          disabled={removeDisabled}
          onClose={() => setPendingRemoveSourceIDs(null)}
          onConfirm={async (ids) => {
            await executeRemoveSources(ids);
            setPendingRemoveSourceIDs(null);
          }}
        />
      )}

      {/* Batch Export Candidates Modal */}
      {showBatchExportModal && (
        <BatchExportModal onClose={() => setShowBatchExportModal(false)} />
      )}

      {/* Edit Episode Modal */}
      {editEpisodeSourceID && (
        <EditEpisodeModal
          sourceID={editEpisodeSourceID}
          onClose={() => setEditEpisodeSourceID(null)}
        />
      )}
    </div>
  );
};

const BatchExportModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const snapshot = useStudioStore((s) => s.snapshot);
  const project = getCurrentProject(snapshot);
  const [selectedIDs, setSelectedIDs] = useState<Record<string, boolean>>(() => {
    const init: Record<string, boolean> = {};
    for (const c of project?.montageCandidates ?? []) init[c.id] = true;
    return init;
  });
  const [resolution, setResolution] = useState<ExportResolution>(
    snapshot?.displaySettings.exportResolution ?? '沿用首段画幅'
  );
  const [customParentDir, setCustomParentDir] = useState('');
  const [customBatchName, setCustomBatchName] = useState('');
  const [submitting, setSubmitting] = useState(false);

  if (!project || !snapshot) return null;
  const chosenCands = project.montageCandidates.filter((c) => selectedIDs[c.id]);
  const chosen = chosenCands.map((c) => c.id);
  const exportRoot =
    snapshot.displaySettings.exportFolderPath || snapshot.defaultExportFolderPath;
  const defaultParentDir = getModuleExportDirPreview(exportRoot, project.name, 'montage');
  const activeParentDir = customParentDir.trim() || defaultParentDir;
  const defaultBatchName = buildMontageBatchFolderName({
    scope: project.candidateScope,
    candidates: chosenCands.length > 0 ? chosenCands : project.montageCandidates,
    sources: project.sources
  });
  const effectiveBatchName = sanitizeNameSegment(
    customBatchName.trim() || defaultBatchName,
    64,
    defaultBatchName
  );
  const previewFolderPath = joinDisplayPath(activeParentDir, effectiveBatchName);
  const firstSampleFile =
    chosenCands.length > 0
      ? `${buildMontageExportStem({
          projectName: project.name,
          clips: chosenCands[0].clips,
          sources: project.sources,
          candidateTitle: chosenCands[0].title,
          cutStyle: chosenCands[0].style,
          durationSeconds: candidateDuration(chosenCands[0]),
          batchIndex: 1,
          includeProjectName: Boolean(snapshot.displaySettings.includeProjectNameInExport)
        })}.mp4`
      : '';

  return (
    <ModalBackdrop onDismiss={() => { if (!submitting) onClose(); }}>
      <div className="dc-modal" onClick={(e) => e.stopPropagation()} style={{ width: 520, padding: 16, gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 14 }}>批量导出候选成片</strong>
          <button disabled={submitting} onClick={onClose}><X size={16} /></button>
        </div>

        <div style={{ maxHeight: 220, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
          {project.montageCandidates.map((c) => (
            <label
              key={c.id}
              style={{
                padding: '7px 10px',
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
                checked={Boolean(selectedIDs[c.id])}
                onChange={(e) => setSelectedIDs((p) => ({ ...p, [c.id]: e.target.checked }))}
              />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 12, fontWeight: 600 }}>{c.title}</div>
                <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                  {c.style} · {clock(candidateDuration(c))} · {c.clips.length}段
                </div>
              </div>
            </label>
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontSize: 12 }}>输出画幅</span>
          <select
            className="dc-select"
            value={resolution}
            onChange={(e) => setResolution(e.target.value as ExportResolution)}
          >
            {EXPORT_RESOLUTIONS.map((r) => (
              <option key={r} value={r}>{r}</option>
            ))}
          </select>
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
                      title: '选择本次批量导出父目录',
                      multiple: false,
                      directories: true
                    });
                    if (picked[0]) setCustomParentDir(picked[0]);
                  } catch {
                    // ignore dialog errors
                  }
                }}
              >
                <FolderOpen size={11} />
                换目录…
              </button>
              {customParentDir && (
                <button
                  className="dc-btn dc-btn-xs"
                  title="恢复默认目录"
                  onClick={() => setCustomParentDir('')}
                >
                  恢复默认
                </button>
              )}
            </div>
          </div>

          <input
            className="dc-input"
            maxLength={64}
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
            disabled={chosen.length === 0 || submitting}
            onClick={async () => {
              if (submitting) return;
              setSubmitting(true);
              try {
                const snap = await runStudioAction(() =>
                  window.dramacut.enqueueBatchExport(chosen, resolution, {
                    customParentDir: customParentDir.trim() || null,
                    batchName: customBatchName.trim() || null
                  })
                );
                if (snap && !snap.issue) onClose();
              } finally {
                setSubmitting(false);
              }
            }}
          >
            加入导出队列 ({chosen.length})
          </button>
        </div>
      </div>
    </ModalBackdrop>
  );
};

const EditEpisodeModal: React.FC<{ sourceID: string; onClose: () => void }> = ({ sourceID, onClose }) => {
  const snapshot = useStudioStore((s) => s.snapshot);
  const project = getCurrentProject(snapshot);
  const source = project?.sources.find((s) => s.id === sourceID);

  const [episode, setEpisode] = useState(String(source?.episode ?? 1));
  const [audio, setAudio] = useState<string>(source?.audio != null ? String(source.audio) : 'none');
  const [forcedLanguage, setForcedLanguage] = useState(source?.forcedLanguage ?? '');
  const [submitting, setSubmitting] = useState(false);

  if (!source) return null;

  return (
    <ModalBackdrop onDismiss={() => { if (!submitting) onClose(); }}>
      <div className="dc-modal" onClick={(e) => e.stopPropagation()} style={{ width: 420, padding: 16, gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 14 }}>编辑素材信息</strong>
          <button disabled={submitting} onClick={onClose}><X size={16} /></button>
        </div>

        <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }} className="truncate">
          {SourceLanguageHelper.sourceDisplayName(source)}
        </div>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
          <span>集数 (EP)</span>
          <input
            type="number"
            min={1}
            max={99999}
            className="dc-input"
            value={episode}
            onChange={(e) => setEpisode(e.target.value)}
          />
        </label>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
          <span>音轨选择</span>
          <select className="dc-select" value={audio} onChange={(e) => setAudio(e.target.value)}>
            <option value="none">无音轨 / 跳过语音识别</option>
            {source.tracks.map((tr) => (
              <option key={tr.index} value={String(tr.index)}>
                音轨 #{tr.index} {tr.name ? `· ${tr.name}` : ''} {tr.isDefault ? '(默认)' : ''}
              </option>
            ))}
          </select>
        </label>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
          <span>识别语言（留空自动识别）</span>
          <select
            className="dc-select"
            value={forcedLanguage}
            onChange={(e) => setForcedLanguage(e.target.value)}
          >
            {SourceLanguageHelper.forcedLanguageOptions.map((code) => (
              <option key={code} value={code}>
                {SourceLanguageHelper.labels[code] ?? code}
              </option>
            ))}
          </select>
        </label>

        {(source.through > 0 || source.visualThrough > 0 || (source.highlights?.length ?? 0) > 0 || source.segments.length > 0) && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--warning)' }}>
            <AlertTriangle size={13} />
            若修改音轨或语言并清空旧转录，需重新执行分析
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button className="dc-btn" disabled={submitting} onClick={onClose}>取消</button>
          <button
            className="dc-btn dc-btn-primary"
            disabled={submitting}
            onClick={async () => {
              if (submitting) return;
              const ep = Math.max(1, Math.min(99999, Number.parseInt(episode, 10) || 1));
              const rawAudioIdx = audio === 'none' ? null : Number.parseInt(audio, 10);
              const audioIdx =
                rawAudioIdx !== null && Number.isFinite(rawAudioIdx) ? rawAudioIdx : null;
              const changedAudio = audioIdx !== (source.audio ?? null);
              const changedLang = forcedLanguage !== source.forcedLanguage;
              const changedAudioOrLang = changedAudio || changedLang;
              if (
                changedAudioOrLang &&
                (source.through > 0 || source.visualThrough > 0 || (source.highlights?.length ?? 0) > 0 || source.segments.length > 0)
              ) {
                const ok = await requestConfirm({
                  title: '确认修改音轨或识别语言',
                  message: '修改音轨或识别语言将清空该集已完成的语音转录与高光结果（不可撤销），确认继续吗？',
                  confirmLabel: '确认修改并清空',
                  danger: true
                });
                if (!ok) return;
              }
              // Send diff-only patch so episode-only edits succeed during active AI analysis (BUG-031)
              const patch: Partial<Pick<Source, 'episode' | 'audio' | 'forcedLanguage'>> = {
                episode: ep
              };
              if (changedAudio) patch.audio = audioIdx;
              if (changedLang) patch.forcedLanguage = forcedLanguage;
              setSubmitting(true);
              try {
                const snap = await runStudioAction(() =>
                  window.dramacut.updateSource(source.id, patch, changedAudioOrLang)
                );
                if (snap && !snap.issue) onClose();
              } finally {
                setSubmitting(false);
              }
            }}
          >
            保存设置
          </button>
        </div>
      </div>
    </ModalBackdrop>
  );
};

const ConfirmRemoveSourcesModal: React.FC<{
  sourceIDs: string[];
  disabled: boolean;
  onClose: () => void;
  onConfirm: (ids: string[]) => Promise<void>;
}> = ({ sourceIDs, disabled, onClose, onConfirm }) => {
  const snapshot = useStudioStore((s) => s.snapshot);
  const project = getCurrentProject(snapshot);
  const [submitting, setSubmitting] = useState(false);

  if (!project || !snapshot) return null;

  const idSet = new Set(sourceIDs);
  const targets = project.sources.filter((s) => idSet.has(s.id));
  if (targets.length === 0) return null;

  const targetSet = new Set(targets.map((s) => s.id));
  const analyzedCount = targets.filter(isSourceAnalyzed).length;
  const affectedClipCount = project.clips.filter((c) => targetSet.has(c.source)).length;
  const affectedCandidateCount = project.montageCandidates.filter((cand) =>
    cand.clips.some((c) => targetSet.has(c.source))
  ).length;
  const modKey = modShortcutLabel(snapshot.platform);

  const handleConfirm = async () => {
    if (submitting || disabled) return;
    setSubmitting(true);
    try {
      await onConfirm(targets.map((s) => s.id));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalBackdrop onDismiss={onClose}>
      <div
        className="dc-modal"
        onClick={(e) => e.stopPropagation()}
        style={{ width: 440, padding: 16, gap: 12 }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 14, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Trash2 size={15} color="var(--danger)" />
            确认从项目移除剧集
          </strong>
          <button onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>

        <div style={{ fontSize: 12.5, color: 'var(--text-primary)', lineHeight: 1.5 }}>
          确定要从当前项目移除以下 <strong>{targets.length}</strong> 集剧集吗？
        </div>

        <div
          style={{
            maxHeight: 180,
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 5,
            padding: 8,
            borderRadius: 8,
            background: 'var(--card)',
            border: '1px solid var(--border)'
          }}
        >
          {targets.map((src) => {
            const analyzed = isSourceAnalyzed(src);
            const clipRefs = project.clips.filter((c) => c.source === src.id).length;
            return (
              <div
                key={src.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  fontSize: 12
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                  <span
                    className="dc-badge mono"
                    style={{
                      background: 'var(--card-secondary)',
                      color: 'var(--accent)',
                      fontSize: 10.5
                    }}
                  >
                    EP{String(src.episode).padStart(2, '0')}
                  </span>
                  <span className="truncate">{SourceLanguageHelper.sourceDisplayName(src)}</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                  {analyzed && (
                    <span
                      className="dc-badge"
                      style={{
                        background: 'color-mix(in srgb, var(--warning) 16%, transparent)',
                        color: 'var(--warning)',
                        fontSize: 10
                      }}
                    >
                      已分析
                    </span>
                  )}
                  {clipRefs > 0 && (
                    <span
                      className="dc-badge"
                      style={{
                        background: 'color-mix(in srgb, var(--danger) 14%, transparent)',
                        color: 'var(--danger)',
                        fontSize: 10
                      }}
                    >
                      时间线 {clipRefs} 段
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {(analyzedCount > 0 || affectedClipCount > 0 || affectedCandidateCount > 0) && (
          <div
            style={{
              padding: '8px 10px',
              borderRadius: 8,
              background: 'color-mix(in srgb, var(--warning) 12%, transparent)',
              border: '1px solid color-mix(in srgb, var(--warning) 35%, transparent)',
              color: 'var(--warning)',
              fontSize: 11.5,
              display: 'flex',
              alignItems: 'flex-start',
              gap: 7,
              lineHeight: 1.5
            }}
          >
            <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 2 }} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              {analyzedCount > 0 && (
                <span>其中 {analyzedCount} 集已有 AI 分析/台词数据，移出后将从当前项目一并移除。</span>
              )}
              {affectedClipCount > 0 && (
                <span>当前时间线中关联的 {affectedClipCount} 个片段将被同步清理。</span>
              )}
              {affectedCandidateCount > 0 && (
                <span>关联的 {affectedCandidateCount} 套混剪候选方案也将同步更新或清理。</span>
              )}
            </div>
          </div>
        )}

        <div style={{ fontSize: 11.5, color: 'var(--text-tertiary)', lineHeight: 1.5 }}>
          仅从当前项目移除，不会删除本地或素材库中的原视频文件；误删后可按{' '}
          <span className="mono">{modKey}Z</span> 撤销恢复（含台词与高光）。
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button className="dc-btn" disabled={submitting} onClick={onClose}>
            取消
          </button>
          <button
            className="dc-btn dc-btn-danger"
            disabled={submitting || disabled}
            onClick={() => void handleConfirm()}
          >
            <Trash2 size={12} />
            {submitting ? '移除中…' : `确认移除 (${targets.length} 集)`}
          </button>
        </div>
      </div>
    </ModalBackdrop>
  );
};
