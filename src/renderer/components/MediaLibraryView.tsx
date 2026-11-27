import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Edit3,
  Folder,
  FolderOpen,
  FolderPlus,
  Layers,
  Maximize2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  Tag,
  Trash2,
  Wand2,
  X
} from 'lucide-react';
import type {
  LocalMediaFile,
  MediaAssetKind,
  MediaLibrarySection
} from '@shared/types';
import {
  defaultEffectsPoolMeta,
  effectsPoolAssetKey,
  normalizeEffectsPoolMeta,
  resolveAssetTags
} from '@shared/effects-v2';
import {
  type MediaSortBy,
  type MediaSortDir,
  type TagMatchMode,
  filterMediaEntries,
  matchesTextOrPinyin,
  sortMediaEntries
} from '@shared/media-search';
import { clock, fileManagerLabel, formatFileSize, formatShortDate, pathStem, toMediaURL } from '@shared/theme';
import { LayoutMetrics } from '@shared/episode-parser';
import { formatIPCError, getCurrentProject, runStudioAction, useStudioStore } from '../store/useStudioStore';
import {
  VerticalSplitHandle,
  loadSplitNum,
  saveSplitNum,
  useElementSize
} from './SplitHandles';
import {
  HighlightedText,
  MediaCover,
  getCachedMediaThumbMeta,
  preloadMediaThumbMetaBatch,
  subscribeMediaThumbCache
} from './MediaCover';
import {
  BatchTagAssetsModal,
  SingleAssetTagModal,
  TagCatalogManagerModal
} from './TagManagerModal';

const RECENT_SEARCH_KEY = 'dramacut.mediaLibrary.recentSearches.v1';

function loadRecentSearches(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_SEARCH_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string').slice(0, 8) : [];
  } catch {
    return [];
  }
}

function saveRecentSearches(items: string[]): void {
  try {
    window.localStorage.setItem(RECENT_SEARCH_KEY, JSON.stringify(items.slice(0, 8)));
  } catch {
    // ignore storage quota errors
  }
}

// ============================================================================
// Alpha-Aware Video Player Helper (for Drawer & Lightbox)
// ============================================================================

const InspectorMediaPlayer: React.FC<{
  file: LocalMediaFile;
  maxHeight?: number | string;
}> = ({ file, maxHeight = 220 }) => {
  const cached = getCachedMediaThumbMeta(file);
  const [playableURL, setPlayableURL] = useState<string>(() => toMediaURL(file.path));

  useEffect(() => {
    let cancelled = false;
    setPlayableURL(toMediaURL(file.path));
    if (file.kind === 'video') {
      const codec = (cached?.codecName ?? '').toLowerCase();
      const needsProxy =
        Boolean(cached?.hasAlpha) &&
        (file.fileExtension === 'mov' ||
          codec.includes('prores') ||
          codec.includes('qtrle') ||
          codec.includes('hevc'));
      if (needsProxy) {
        void window.dramacut
          .resolvePlayableOverlayProxy(file.path, true)
          .then((proxyPath) => {
            if (!cancelled && proxyPath) setPlayableURL(toMediaURL(proxyPath));
          })
          .catch(() => {
            // keep direct url
          });
      }
    }
    return () => {
      cancelled = true;
    };
  }, [file.path, file.kind, file.fileExtension, cached?.hasAlpha, cached?.codecName]);

  const isAlpha = Boolean(
    cached?.hasAlpha ||
      (file.kind === 'image' &&
        (file.fileExtension === 'png' ||
          file.fileExtension === 'webp' ||
          file.fileExtension === 'gif'))
  );

  return (
    <div
      className={isAlpha && file.kind !== 'audio' ? 'dc-checkerboard' : undefined}
      style={{
        width: '100%',
        height: maxHeight,
        backgroundColor: isAlpha && file.kind !== 'audio' ? undefined : 'var(--stage-bg)',
        borderRadius: 9,
        border: '1px solid var(--border)',
        overflow: 'hidden',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center'
      }}
    >
      {file.kind === 'video' ? (
        <video
          key={`${file.id}:${playableURL}`}
          src={playableURL}
          controls
          playsInline
          style={{ width: '100%', height: '100%', objectFit: 'contain' }}
        />
      ) : file.kind === 'image' ? (
        <img
          src={cached?.thumbPath && file.fileExtension === 'heic' ? toMediaURL(cached.thumbPath) : toMediaURL(file.path)}
          alt={file.fileName}
          style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
        />
      ) : (
        <div style={{ width: '90%', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
          <audio key={file.id} src={toMediaURL(file.path)} controls style={{ width: '100%' }} />
        </div>
      )}
    </div>
  );
};

// ============================================================================
// Main Media Library View (Plan B: Immersive Gallery + Top Tag Bar + Drawer)
// ============================================================================

export const MediaLibraryView: React.FC = () => {
  const snapshot = useStudioStore((s) => s.snapshot);
  const setActiveModule = useStudioStore((s) => s.setActiveModule);

  const [section, setSection] = useState<MediaLibrarySection>('effects');
  const [selectedFolder, setSelectedFolder] = useState<string>('');
  const [search, setSearch] = useState('');
  const [searchScope, setSearchScope] = useState<'section' | 'folder'>('section');
  const [searchFocused, setSearchFocused] = useState(false);
  const [recentSearches, setRecentSearches] = useState<string[]>(() => loadRecentSearches());
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [tagMatchMode, setTagMatchMode] = useState<TagMatchMode>('all');
  const [tagsExpanded, setTagsExpanded] = useState(false);
  const [kindFilter, setKindFilter] = useState<'all' | MediaAssetKind>('all');
  const [sortBy, setSortBy] = useState<MediaSortBy>('modifiedAt');
  const [sortDir, setSortDir] = useState<MediaSortDir>('desc');

  const [selectedPaths, setSelectedPaths] = useState<Record<string, boolean>>({});
  const [lastClickedPath, setLastClickedPath] = useState<string | null>(null);
  const [inspectFilePath, setInspectFilePath] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [lightboxPath, setLightboxPath] = useState<string | null>(null);

  const [newCategoryName, setNewCategoryName] = useState('');
  const [renamingFolder, setRenamingFolder] = useState<{ relPath: string; originalTitle: string; text: string } | null>(null);
  const renamingCommittedRef = useRef(false);
  const [newProjectFromLibName, setNewProjectFromLibName] = useState('');
  const [drawerNewTag, setDrawerNewTag] = useState('');
  const [galleryDropHover, setGalleryDropHover] = useState(false);

  // Modals & Context menu
  const [showTagManager, setShowTagManager] = useState(false);
  const [showBatchTagModal, setShowBatchTagModal] = useState(false);
  const [singleTagTarget, setSingleTagTarget] = useState<LocalMediaFile | null>(null);
  const [renameFileTarget, setRenameFileTarget] = useState<{
    file: LocalMediaFile;
    text: string;
    error: string;
  } | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    file: LocalMediaFile;
  } | null>(null);
  const [stitchPushPicker, setStitchPushPicker] = useState<{
    x: number;
    y: number;
    files: LocalMediaFile[];
  } | null>(null);

  const currentStitchSlots = getCurrentProject(snapshot)?.stitch.slots ?? [];

  useEffect(() => {
    if (!stitchPushPicker) return;
    const onDown = () => setStitchPushPicker(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setStitchPushPicker(null);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [stitchPushPicker]);

  // Trigger re-render when cached thumbnails/durations arrive
  const [thumbRevision, setThumbRevision] = useState(0);
  useEffect(() => {
    return subscribeMediaThumbCache(() => setThumbRevision((n) => n + 1));
  }, []);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchBoxRef = useRef<HTMLDivElement>(null);
  const [bodyRef, bodySize] = useElementSize<HTMLDivElement>();
  const [winSize, setWinSize] = useState({
    w: typeof window !== 'undefined' ? window.innerWidth : 1360,
    h: typeof window !== 'undefined' ? window.innerHeight : 840
  });
  const [leftW, setLeftW] = useState(() => loadSplitNum('mediaLibraryLeftWidth', 236));
  const dragAnchorRef = useRef({ left: 236 });
  const latestSplitRef = useRef({ left: leftW });

  useEffect(() => {
    const onResize = () => setWinSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const totalBodyW = Math.max(760, bodySize.width > 0 ? bodySize.width : winSize.w - 68);
  const minCenterW = 460;
  const resolvedLeftW = Math.max(
    196,
    Math.min(Math.max(220, totalBodyW - minCenterW - 8), Math.round(leftW))
  );

  const ml = snapshot?.mediaLibrarySnapshot;
  const activeSnap = section === 'effects' ? ml?.effects : ml?.drama;
  const poolMeta = useMemo(
    () => normalizeEffectsPoolMeta(snapshot?.library.effectsPoolMeta ?? defaultEffectsPoolMeta()),
    [snapshot?.library.effectsPoolMeta]
  );
  const tagCatalog = poolMeta.tagCatalog ?? [];
  const tagColorByName = useMemo(
    () => new Map(tagCatalog.map((t) => [t.name, t.color])),
    [tagCatalog]
  );

  // Reset transient state on library root switch
  useEffect(() => {
    setSelectedFolder('');
    setSelectedPaths({});
    setInspectFilePath(null);
    setDrawerOpen(false);
    setLightboxPath(null);
    setRenamingFolder(null);
    setSelectedTags([]);
  }, [ml?.rootPath]);

  // Keep selectedFolder & inspect/lightbox valid if files change on disk
  useEffect(() => {
    if (!activeSnap) return;
    if (selectedFolder && !activeSnap.folders.some((f) => f.relativePath === selectedFolder)) {
      setSelectedFolder('');
    }
    if (inspectFilePath && !activeSnap.files.some((f) => f.path === inspectFilePath)) {
      setInspectFilePath(null);
      setDrawerOpen(false);
    }
    if (lightboxPath && !activeSnap.files.some((f) => f.path === lightboxPath)) {
      setLightboxPath(null);
    }
  }, [activeSnap, selectedFolder, inspectFilePath, lightboxPath]);

  // Preload durations/thumbs in background when user sorts by duration
  useEffect(() => {
    if (sortBy === 'duration' && activeSnap && activeSnap.files.length > 0) {
      void preloadMediaThumbMetaBatch(activeSnap.files);
    }
  }, [sortBy, activeSnap]);

  // Enrich active files with resolved tags, cached thumb meta, verified status
  const enrichedEntries = useMemo(() => {
    if (!activeSnap) return [];
    return activeSnap.files.map((file) => {
      const thumbMeta = getCachedMediaThumbMeta(file);
      const key = effectsPoolAssetKey(file);
      const tags =
        section === 'effects'
          ? resolveAssetTags(file, poolMeta, { hasAlpha: thumbMeta?.hasAlpha })
          : [];
      const verified = section === 'effects' ? Boolean(poolMeta.verifiedAssets[key]) : false;
      return {
        file,
        key,
        tags,
        verified,
        thumbMeta,
        duration: thumbMeta?.duration ?? 0
      };
    });
  }, [activeSnap, section, poolMeta, thumbRevision]);

  // Usage counts per tag across effects section
  const tagUsageCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    if (section !== 'effects') return counts;
    for (const e of enrichedEntries) {
      for (const t of e.tags) {
        counts[t] = (counts[t] ?? 0) + 1;
      }
    }
    return counts;
  }, [enrichedEntries, section]);

  // Complete display tag chips (catalog first, then any extra uncataloged folder tags)
  const displayTags = useMemo(() => {
    if (section !== 'effects') return [];
    const seen = new Set(tagCatalog.map((t) => t.name));
    const extras: Array<{ id: string; name: string; color: string; group: string }> = [];
    for (const e of enrichedEntries) {
      for (const t of e.tags) {
        if (!seen.has(t)) {
          seen.add(t);
          extras.push({ id: `extra:${t}`, name: t, color: '#64748B', group: '目录' });
        }
      }
    }
    return [
      ...tagCatalog.map((t) => ({ id: t.id, name: t.name, color: t.color, group: t.group })),
      ...extras
    ];
  }, [section, tagCatalog, enrichedEntries]);

  // Prune any selectedTags that were deleted from catalog/assets
  useEffect(() => {
    if (section !== 'effects' || selectedTags.length === 0) return;
    const available = new Set(displayTags.map((t) => t.name));
    const next = selectedTags.filter((t) => available.has(t));
    if (next.length !== selectedTags.length) setSelectedTags(next);
  }, [displayTags, section, selectedTags]);

  // Filtered + Sorted list
  const filteredEntries = useMemo(() => {
    const filtered = filterMediaEntries(enrichedEntries, {
      query: search,
      selectedFolder,
      searchScope,
      selectedTags: section === 'effects' ? selectedTags : [],
      tagMatchMode,
      kindFilter: section === 'effects' ? kindFilter : 'all'
    });
    return sortMediaEntries(filtered, sortBy, sortDir);
  }, [
    enrichedEntries,
    search,
    selectedFolder,
    searchScope,
    section,
    selectedTags,
    tagMatchMode,
    kindFilter,
    sortBy,
    sortDir
  ]);

  const inspectEntry = useMemo(
    () => enrichedEntries.find((e) => e.file.path === inspectFilePath) ?? null,
    [enrichedEntries, inspectFilePath]
  );

  const lightboxIndex = useMemo(
    () => (lightboxPath ? filteredEntries.findIndex((e) => e.file.path === lightboxPath) : -1),
    [filteredEntries, lightboxPath]
  );
  const lightboxEntry =
    lightboxIndex >= 0
      ? filteredEntries[lightboxIndex]
      : enrichedEntries.find((e) => e.file.path === lightboxPath) ?? null;

  // `#` tag autocomplete candidates while typing in search box
  const hashAutocomplete = useMemo(() => {
    if (section !== 'effects' || !searchFocused) return null;
    const match = /(?:^|\s)#([^\s]*)$/.exec(search);
    if (!match) return null;
    const partial = match[1];
    const items = displayTags.filter((t) => !partial || matchesTextOrPinyin(t.name, partial));
    return { partial, items: items.slice(0, 10) };
  }, [section, searchFocused, search, displayTags]);

  const commitRecentSearch = useCallback((raw: string) => {
    const clean = raw.trim();
    if (!clean) return;
    setRecentSearches((prev) => {
      const next = [clean, ...prev.filter((x) => x !== clean)].slice(0, 8);
      saveRecentSearches(next);
      return next;
    });
  }, []);

  // Close context menu / search dropdown on outside click
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (contextMenu) setContextMenu(null);
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target as Node)) {
        setSearchFocused(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [contextMenu]);

  // Global keyboard shortcuts: Cmd/Ctrl+K (search), Space (Lightbox), Esc (close), Arrows (Lightbox nav)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const ui = useStudioStore.getState();
      const hasGlobalModal = Boolean(
        ui.showSettingsModal ||
          ui.showNewProjectModal ||
          ui.renameProjectTarget ||
          ui.showAnalysisModal ||
          ui.showBatchExportModal ||
          ui.trimTarget ||
          ui.editEpisodeSourceID ||
          ui.exportPlayerRecord ||
          ui.snapshot?.pendingImportConflict ||
          ui.snapshot?.issue
      );
      if (hasGlobalModal) return;

      if (e.key === 'Escape') {
        if (renameFileTarget) {
          setRenameFileTarget(null);
          return;
        }
        if (showTagManager || showBatchTagModal || singleTagTarget) return;
        if (contextMenu) {
          setContextMenu(null);
          return;
        }
        if (lightboxPath) {
          setLightboxPath(null);
          return;
        }
        if (drawerOpen) {
          setDrawerOpen(false);
          return;
        }
      }

      if (showTagManager || showBatchTagModal || singleTagTarget || renameFileTarget) return;

      const mod = e.metaKey || e.ctrlKey;
      if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        setSearchFocused(true);
        return;
      }

      const target = e.target as HTMLElement | null;
      const isInputFocused =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      if (isInputFocused) return;

      if (e.code === 'Space') {
        e.preventDefault();
        if (lightboxPath) {
          setLightboxPath(null);
        } else if (inspectFilePath) {
          setLightboxPath(inspectFilePath);
        } else if (filteredEntries[0]) {
          setInspectFilePath(filteredEntries[0].file.path);
          setLightboxPath(filteredEntries[0].file.path);
        }
      } else if (lightboxPath && filteredEntries.length > 1) {
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          const nextIdx = (lightboxIndex + 1 + filteredEntries.length) % filteredEntries.length;
          const nextFile = filteredEntries[nextIdx].file.path;
          setLightboxPath(nextFile);
          setInspectFilePath(nextFile);
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          const prevIdx = (lightboxIndex - 1 + filteredEntries.length) % filteredEntries.length;
          const prevFile = filteredEntries[prevIdx].file.path;
          setLightboxPath(prevFile);
          setInspectFilePath(prevFile);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    contextMenu,
    lightboxPath,
    lightboxIndex,
    drawerOpen,
    inspectFilePath,
    filteredEntries,
    showTagManager,
    showBatchTagModal,
    singleTagTarget,
    renameFileTarget
  ]);

  const pickedEntries = useMemo(
    () => enrichedEntries.filter((e) => selectedPaths[e.file.path]),
    [enrichedEntries, selectedPaths]
  );

  // Unique tags present on picked items for BatchTagAssetsModal
  const existingTagsAcrossPicked = useMemo(() => {
    const set = new Set<string>();
    for (const e of pickedEntries) {
      for (const t of e.tags) set.add(t);
    }
    return Array.from(set);
  }, [pickedEntries]);

  if (!snapshot || !ml || !activeSnap) return null;

  const fmLabel = fileManagerLabel(snapshot.platform);
  const hasAnyFilter = Boolean(
    search.trim() ||
      selectedTags.length > 0 ||
      (section === 'effects' && kindFilter !== 'all') ||
      selectedFolder
  );

  const toggleTagFilter = (tagName: string) => {
    setSelectedTags((prev) =>
      prev.includes(tagName) ? prev.filter((x) => x !== tagName) : [...prev, tagName]
    );
  };

  const reportDirectError = async (err: unknown) => {
    const msg = formatIPCError(err);
    const snap = await window.dramacut.setStatusMessage(msg).catch(() => null);
    if (snap) useStudioStore.getState().setSnapshot(snap);
  };

  const handleImportExternal = async () => {
    try {
      const paths = await window.dramacut.pickFilesOrFolders({
        title: `导入到「${section === 'effects' ? '特效素材' : '剧情素材'}」`,
        multiple: true,
        directories: true
      });
      if (paths.length > 0) {
        const res = await window.dramacut.ingestPathsToMediaLibrary(paths, section, selectedFolder);
        useStudioStore.getState().setSnapshot(res.snapshot);
      }
    } catch (err) {
      await reportDirectError(err);
    }
  };

  const handleCreateCategory = async () => {
    const trimmed = newCategoryName.trim();
    if (!trimmed) return;
    try {
      const res = await window.dramacut.createMediaCategory(section, trimmed, selectedFolder);
      useStudioStore.getState().setSnapshot(res.snapshot);
      setNewCategoryName('');
      if (res.createdRelPath) setSelectedFolder(res.createdRelPath);
    } catch (err) {
      await reportDirectError(err);
    }
  };

  const commitRenameFolder = async (folderRelPath: string, originalTitle: string, nextText: string) => {
    if (renamingCommittedRef.current) return;
    renamingCommittedRef.current = true;
    const trimmed = nextText.trim();
    setRenamingFolder(null);
    if (!trimmed || trimmed === originalTitle) return;
    try {
      const res = await window.dramacut.renameMediaCategory(section, folderRelPath, trimmed);
      useStudioStore.getState().setSnapshot(res.snapshot);
      setSelectedFolder(res.renamedRelPath);
    } catch (err) {
      await reportDirectError(err);
    }
  };

  const handleCardClick = (entry: (typeof filteredEntries)[number], idx: number, e: React.MouseEvent) => {
    if (e.shiftKey && lastClickedPath !== null) {
      const anchorIdx = filteredEntries.findIndex((item) => item.file.path === lastClickedPath);
      if (anchorIdx >= 0) {
        const start = Math.min(anchorIdx, idx);
        const end = Math.max(anchorIdx, idx);
        const next = { ...selectedPaths };
        for (let i = start; i <= end; i++) {
          next[filteredEntries[i].file.path] = true;
        }
        setSelectedPaths(next);
        return;
      }
    }
    if (e.metaKey || e.ctrlKey) {
      setSelectedPaths((prev) => ({ ...prev, [entry.file.path]: !prev[entry.file.path] }));
      setLastClickedPath(entry.file.path);
      return;
    }
    setLastClickedPath(entry.file.path);
    setInspectFilePath(entry.file.path);
    setDrawerOpen(true);
  };

  const handleUpdateAssetTags = async (entry: (typeof enrichedEntries)[number], nextTags: string[]) => {
    await runStudioAction(() => window.dramacut.setEffectsPoolAssetTags(entry.key, nextTags));
  };

  const handleDrawerAddTag = async (entry: (typeof enrichedEntries)[number], raw: string) => {
    const clean = raw.trim();
    if (!clean) return;
    if (!entry.tags.includes(clean)) {
      await handleUpdateAssetTags(entry, [...entry.tags, clean]);
    }
    setDrawerNewTag('');
  };

  const renderInspectorPanel = (entry: (typeof enrichedEntries)[number], isLightbox: boolean) => {
    const m = entry.thumbMeta;
    const isBank = entry.tags.some((t) => t.includes('到账') || t.includes('银行'));
    return (
      <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        {/* Header */}
        <div
          style={{
            padding: '10px 12px',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexShrink: 0
          }}
        >
          <strong style={{ fontSize: 12.5 }}>
            {isLightbox ? '素材详情与标签' : '素材预览与标签'}
          </strong>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            {!isLightbox && (
              <button
                className="dc-btn dc-btn-xs"
                title="居中大屏预览 (Space)"
                onClick={() => setLightboxPath(entry.file.path)}
              >
                <Maximize2 size={11} />
                放大
              </button>
            )}
            <button
              className="dc-btn dc-btn-xs"
              onClick={() => (isLightbox ? setLightboxPath(null) : setDrawerOpen(false))}
            >
              <X size={12} />
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            padding: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 12
          }}
        >
          {!isLightbox && !lightboxPath && <InspectorMediaPlayer file={entry.file} maxHeight={210} />}

          {/* File Name + Rename */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 6 }}>
              <div style={{ fontSize: 12.5, fontWeight: 700, wordBreak: 'break-all', lineHeight: 1.35 }}>
                {entry.file.fileName}
              </div>
              <button
                className="dc-btn dc-btn-xs"
                style={{ flexShrink: 0 }}
                title="重命名文件"
                onClick={() =>
                  setRenameFileTarget({
                    file: entry.file,
                    text: pathStem(entry.file.fileName),
                    error: ''
                  })
                }
              >
                <Pencil size={10} />
              </button>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, fontSize: 11 }}>
              <div style={{ padding: '5px 8px', borderRadius: 6, background: 'var(--card)', border: '1px solid var(--border)' }}>
                <div style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>目录分类</div>
                <div className="truncate" style={{ marginTop: 1 }}>{entry.file.folderLabel}</div>
              </div>
              <div style={{ padding: '5px 8px', borderRadius: 6, background: 'var(--card)', border: '1px solid var(--border)' }}>
                <div style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>文件大小</div>
                <div className="mono" style={{ marginTop: 1 }}>{formatFileSize(entry.file.fileSizeBytes)}</div>
              </div>
              <div style={{ padding: '5px 8px', borderRadius: 6, background: 'var(--card)', border: '1px solid var(--border)' }}>
                <div style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>
                  {entry.file.kind === 'image' ? '画面尺寸' : '时长 / 规格'}
                </div>
                <div className="mono" style={{ marginTop: 1 }}>
                  {entry.file.kind === 'image'
                    ? m && m.width > 0
                      ? `${m.width}×${m.height}`
                      : entry.file.fileExtension.toUpperCase()
                    : m && m.duration > 0
                      ? `${clock(m.duration)}${m.width > 0 ? ` · ${m.width}×${m.height}` : ''}`
                      : entry.file.fileExtension.toUpperCase()}
                </div>
              </div>
              <div style={{ padding: '5px 8px', borderRadius: 6, background: 'var(--card)', border: '1px solid var(--border)' }}>
                <div style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>修改时间</div>
                <div style={{ marginTop: 1 }}>{formatShortDate(entry.file.modifiedAt)}</div>
              </div>
            </div>
          </div>

          {/* Inline Tag Editor (Effects Section Only) */}
          {section === 'effects' && (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                paddingTop: 10,
                borderTop: '1px solid var(--border)'
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 12, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <Tag size={12} color="var(--accent)" />
                  特效标签（实时同步特效台）
                </span>
                <button
                  style={{ fontSize: 11, color: 'var(--accent)' }}
                  onClick={() => setShowTagManager(true)}
                >
                  管理标签库
                </button>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, minHeight: 24 }}>
                {entry.tags.length === 0 ? (
                  <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                    暂无标签，输入或点下方快捷标签添加
                  </span>
                ) : (
                  entry.tags.map((t) => (
                    <span
                      key={t}
                      className="dc-badge"
                      style={{
                        background: 'var(--card)',
                        border: '1px solid var(--border)',
                        color: 'var(--text-primary)',
                        fontSize: 11
                      }}
                    >
                      <span
                        style={{
                          width: 6,
                          height: 6,
                          borderRadius: '50%',
                          background: tagColorByName.get(t) ?? 'var(--accent)'
                        }}
                      />
                      {t}
                      <button
                        title={`移除标签「${t}」`}
                        onClick={() =>
                          void handleUpdateAssetTags(
                            entry,
                            entry.tags.filter((x) => x !== t)
                          )
                        }
                        style={{ color: 'var(--text-tertiary)', marginLeft: 1 }}
                      >
                        <X size={10} />
                      </button>
                    </span>
                  ))
                )}
              </div>

              <div style={{ display: 'flex', gap: 5 }}>
                <input
                  className="dc-input"
                  style={{ padding: '4px 8px' }}
                  placeholder="输入自定义标签回车添加…"
                  value={drawerNewTag}
                  onChange={(e) => setDrawerNewTag(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      void handleDrawerAddTag(entry, drawerNewTag);
                    }
                  }}
                />
                <button
                  className="dc-btn dc-btn-xs dc-btn-primary"
                  disabled={!drawerNewTag.trim()}
                  onClick={() => void handleDrawerAddTag(entry, drawerNewTag)}
                >
                  添加
                </button>
              </div>

              {/* Quick add chips from catalog */}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {tagCatalog
                  .filter((t) => !entry.tags.includes(t.name))
                  .slice(0, 10)
                  .map((t) => (
                    <button
                      key={t.id}
                      className="dc-btn dc-btn-xs"
                      style={{ borderRadius: 999, fontSize: 10.5 }}
                      onClick={() => void handleUpdateAssetTags(entry, [...entry.tags, t.name])}
                    >
                      <span style={{ width: 5, height: 5, borderRadius: '50%', background: t.color }} />
                      +{t.name}
                    </button>
                  ))}
              </div>

              {/* Verification toggle */}
              <label
                style={{
                  padding: '7px 9px',
                  borderRadius: 7,
                  background: 'var(--card)',
                  border: isBank && !entry.verified ? '1px solid color-mix(in srgb, var(--warning) 45%, transparent)' : '1px solid var(--border)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 7,
                  fontSize: 11,
                  cursor: 'pointer'
                }}
              >
                <input
                  type="checkbox"
                  checked={entry.verified}
                  onChange={() =>
                    void runStudioAction(() =>
                      window.dramacut.toggleEffectsPoolAssetVerified(entry.key)
                    )
                  }
                />
                <CheckCircle2
                  size={13}
                  color={entry.verified ? 'var(--success)' : 'var(--text-tertiary)'}
                />
                <span>
                  {entry.verified
                    ? '已脱敏核验（可放心投放）'
                    : isBank
                      ? '涉及银行/到账画面，请核验隐私脱敏'
                      : '标记为已脱敏核验'}
                </span>
              </label>
            </div>
          )}

          {/* Path */}
          <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)', wordBreak: 'break-all', paddingTop: 6, borderTop: '1px solid var(--border)' }}>
            {entry.file.path}
          </div>
        </div>

        {/* Sticky Footer CTA */}
        <div
          style={{
            padding: '10px 12px',
            borderTop: '1px solid var(--border)',
            background: 'var(--surface)',
            display: 'flex',
            gap: 6,
            flexShrink: 0
          }}
        >
          {section === 'effects' ? (
            <button
              className="dc-btn dc-btn-primary"
              style={{ flex: 1 }}
              onClick={async () => {
                const snap = await runStudioAction(() =>
                  window.dramacut.addEffectsLayerFromMediaFile(entry.file, 0)
                );
                if (snap) setActiveModule('effects');
              }}
            >
              <Wand2 size={13} />
              加入特效台
            </button>
          ) : (
            <button
              className="dc-btn dc-btn-primary"
              style={{ flex: 1 }}
              onClick={async () => {
                const snap = await runStudioAction(() => window.dramacut.addSources([entry.file.path]));
                if (snap) setActiveModule('montage');
              }}
            >
              <Sparkles size={13} />
              导入混剪台
            </button>
          )}
          {entry.file.kind === 'video' && currentStitchSlots.length > 0 && (
            <button
              className="dc-btn"
              title="直接推入当前项目拼接台指定槽位"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                setStitchPushPicker((prev) =>
                  prev && prev.files.length === 1 && prev.files[0].path === entry.file.path
                    ? null
                    : {
                        x: rect.left,
                        y: rect.top - 10,
                        files: [entry.file]
                      }
                );
              }}
            >
              <Layers size={13} />
              送拼接 ▾
            </button>
          )}
          <button
            className="dc-btn"
            title={`在${fmLabel}中显示`}
            onClick={() => void window.dramacut.openInFileManager(entry.file.path, true).catch(() => {})}
          >
            <FolderOpen size={13} />
            定位
          </button>
        </div>
      </div>
    );
  };

  // Visible tag chips in top bar (show first 14 when collapsed)
  const visibleTopTags = tagsExpanded ? displayTags : displayTags.slice(0, 14);
  const hiddenTagCount = Math.max(0, displayTags.length - visibleTopTags.length);

  return (
    <div
      ref={bodyRef}
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        display: 'flex',
        overflow: 'hidden',
        background: 'var(--window-bg)'
      }}
    >
      {/* LEFT: Compact Navigation & Folder Tree */}
      <div
        style={{
          width: resolvedLeftW,
          flexShrink: 0,
          display: 'flex',
          flexDirection: 'column',
          background: 'var(--panel)',
          overflow: 'hidden'
        }}
      >
        <div
          style={{
            padding: 10,
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8
          }}
        >
          {/* Root Directory Banner */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 6,
              padding: '5px 7px',
              borderRadius: 6,
              background: 'var(--card)',
              border: '1px solid var(--border)'
            }}
          >
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontSize: 10, color: 'var(--text-tertiary)', lineHeight: 1.2 }}>
                素材库根目录
              </div>
              <div
                className="truncate"
                title={ml.rootPath}
                style={{ fontSize: 11, color: 'var(--text-secondary)' }}
              >
                {ml.rootPath}
              </div>
            </div>
            <button
              className="dc-btn dc-btn-xs"
              style={{ flexShrink: 0 }}
              onClick={() => void runStudioAction(() => window.dramacut.selectMediaLibraryFolder())}
            >
              更改…
            </button>
          </div>

          {/* Section Switch */}
          <div style={{ display: 'flex', gap: 4 }}>
            <button
              className={`dc-btn dc-btn-xs ${section === 'effects' ? 'dc-btn-primary' : ''}`}
              style={{ flex: 1 }}
              onClick={() => {
                setSection('effects');
                setSelectedFolder('');
                setSelectedPaths({});
                setSelectedTags([]);
                setKindFilter('all');
                setDrawerOpen(false);
                setInspectFilePath(null);
              }}
            >
              特效素材 ({ml.effects.files.length})
            </button>
            <button
              className={`dc-btn dc-btn-xs ${section === 'drama' ? 'dc-btn-primary' : ''}`}
              style={{ flex: 1 }}
              onClick={() => {
                setSection('drama');
                setSelectedFolder('');
                setSelectedPaths({});
                setSelectedTags([]);
                setKindFilter('all');
                setDrawerOpen(false);
                setInspectFilePath(null);
              }}
            >
              剧情素材 ({ml.drama.files.length})
            </button>
          </div>

          {/* Import Operation Switch */}
          <div style={{ display: 'flex', gap: 4 }}>
            {(['复制（保留原件）', '移动（省空间）'] as const).map((op) => (
              <button
                key={op}
                className={`dc-btn dc-btn-xs ${snapshot.mediaImportOperation === op ? 'dc-btn-primary' : ''}`}
                style={{ flex: 1, fontSize: 10.5 }}
                onClick={() =>
                  void runStudioAction(() => window.dramacut.setMediaImportOperation(op))
                }
              >
                {op === '复制（保留原件）' ? '导入: 复制' : '导入: 移动'}
              </button>
            ))}
          </div>

          {/* New Category Input */}
          <div style={{ display: 'flex', gap: 4 }}>
            <input
              className="dc-input"
              placeholder="新建子分类目录…"
              value={newCategoryName}
              onChange={(e) => setNewCategoryName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && newCategoryName.trim()) {
                  void handleCreateCategory();
                }
              }}
            />
            <button
              className="dc-btn dc-btn-xs dc-btn-primary"
              disabled={!newCategoryName.trim()}
              onClick={() => void handleCreateCategory()}
            >
              <Plus size={12} />
            </button>
          </div>
        </div>

        {/* Folder Tree */}
        <div
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            padding: 6,
            display: 'flex',
            flexDirection: 'column',
            gap: 3
          }}
        >
          {!ml.rootExists && (
            <div
              style={{
                padding: 10,
                borderRadius: 7,
                background: 'var(--card)',
                border: '1px solid var(--border)',
                marginBottom: 6
              }}
            >
              <div style={{ fontSize: 11.5, marginBottom: 6, color: 'var(--text-secondary)' }}>
                素材库根目录尚未创建预设分类与预置素材
              </div>
              <button
                className="dc-btn dc-btn-primary dc-btn-xs"
                style={{ width: '100%' }}
                onClick={() => void runStudioAction(() => window.dramacut.initializeMediaLibraryRoot())}
              >
                一键初始化标准目录与预置素材
              </button>
            </div>
          )}

          <button
            onClick={() => setSelectedFolder('')}
            style={{
              padding: '6px 8px',
              borderRadius: 6,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              background:
                selectedFolder === ''
                  ? 'color-mix(in srgb, var(--accent) 14%, transparent)'
                  : 'transparent',
              color: selectedFolder === '' ? 'var(--accent)' : 'var(--text-primary)',
              fontSize: 12,
              fontWeight: selectedFolder === '' ? 600 : 400
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <FolderOpen size={13} />
              全部{section === 'effects' ? '特效' : '剧情'}
            </span>
            <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
              {activeSnap.files.length}
            </span>
          </button>

          {activeSnap.folders
            .filter((f) => f.relativePath !== '')
            .map((folder) => {
              const isSel = selectedFolder === folder.relativePath;
              return (
                <div
                  key={folder.id}
                  onClick={() => setSelectedFolder(folder.relativePath)}
                  onDragOver={(e) => {
                    if (e.dataTransfer.types.includes('Files')) e.preventDefault();
                  }}
                  onDrop={async (e) => {
                    if (!e.dataTransfer.types.includes('Files')) return;
                    e.preventDefault();
                    e.stopPropagation();
                    const files = Array.from(e.dataTransfer.files);
                    const paths = files
                      .map((f) => window.dramacut.getPathForDroppedFile(f))
                      .filter(Boolean);
                    if (paths.length > 0) {
                      try {
                        const res = await window.dramacut.ingestPathsToMediaLibrary(
                          paths,
                          section,
                          folder.relativePath
                        );
                        useStudioStore.getState().setSnapshot(res.snapshot);
                      } catch (err) {
                        await reportDirectError(err);
                      }
                    }
                  }}
                  style={{
                    padding: '5px 8px',
                    paddingLeft: 8 + Math.max(0, folder.depth - 1) * 12,
                    borderRadius: 6,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 4,
                    cursor: 'pointer',
                    background: isSel
                      ? 'color-mix(in srgb, var(--accent) 14%, transparent)'
                      : 'transparent',
                    color: isSel ? 'var(--accent)' : 'var(--text-primary)',
                    fontSize: 12
                  }}
                >
                  {renamingFolder?.relPath === folder.relativePath ? (
                    <input
                      className="dc-input"
                      autoFocus
                      value={renamingFolder.text}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) =>
                        setRenamingFolder({
                          relPath: folder.relativePath,
                          originalTitle: renamingFolder.originalTitle,
                          text: e.target.value
                        })
                      }
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          renamingCommittedRef.current = true;
                          setRenamingFolder(null);
                        } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                          void commitRenameFolder(
                            folder.relativePath,
                            renamingFolder.originalTitle,
                            renamingFolder.text
                          );
                        }
                      }}
                      onBlur={() => {
                        void commitRenameFolder(
                          folder.relativePath,
                          renamingFolder.originalTitle,
                          renamingFolder.text
                        );
                      }}
                    />
                  ) : (
                    <span className="truncate" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <Folder size={13} />
                      {folder.title}
                    </span>
                  )}

                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                    <span style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
                      {folder.count}
                    </span>
                    <button
                      title="重命名目录"
                      onClick={(e) => {
                        e.stopPropagation();
                        renamingCommittedRef.current = false;
                        setRenamingFolder({
                          relPath: folder.relativePath,
                          originalTitle: folder.title,
                          text: folder.title
                        });
                      }}
                      style={{ color: 'var(--text-tertiary)' }}
                    >
                      <Edit3 size={11} />
                    </button>
                    <button
                      title="移到废纸篓"
                      onClick={(e) => {
                        e.stopPropagation();
                        void runStudioAction(() =>
                          window.dramacut.trashMediaCategory(section, folder.relativePath)
                        );
                        if (selectedFolder === folder.relativePath) setSelectedFolder('');
                      }}
                      style={{ color: 'var(--text-tertiary)' }}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                </div>
              );
            })}
        </div>

        {/* Left Footer */}
        <div style={{ padding: 8, borderTop: '1px solid var(--border)', display: 'flex', gap: 6 }}>
          <button
            className="dc-btn dc-btn-xs"
            style={{ flex: 1 }}
            onClick={() => void runStudioAction(() => window.dramacut.refreshMediaLibrary(false))}
          >
            <RefreshCw size={11} />
            刷新扫描
          </button>
          <button
            className="dc-btn dc-btn-xs"
            style={{ flex: 1 }}
            onClick={() => void window.dramacut.openInFileManager(activeSnap.rootPath, false).catch(() => {})}
          >
            <FolderOpen size={11} />
            在{fmLabel}打开
          </button>
        </div>
      </div>

      <VerticalSplitHandle
        onDragStart={() => {
          dragAnchorRef.current.left = resolvedLeftW;
          latestSplitRef.current.left = resolvedLeftW;
        }}
        onDragTotal={(dx) => {
          const next = LayoutMetrics.clampDragSideWidth({
            startWidth: dragAnchorRef.current.left,
            otherSideWidth: 0,
            delta: dx,
            minWidth: 196,
            totalWidth: totalBodyW,
            minCenterWidth: minCenterW
          });
          latestSplitRef.current.left = next;
          setLeftW(next);
        }}
        onDragEnd={() => {
          saveSplitNum('mediaLibraryLeftWidth', latestSplitRef.current.left);
        }}
        onReset={() => {
          setLeftW(236);
          latestSplitRef.current.left = 236;
          saveSplitNum('mediaLibraryLeftWidth', 236);
        }}
      />

      {/* RIGHT MAIN: Immersive Gallery + Top Search/Tag Toolbar + Slide-Over Drawer */}
      <div
        style={{
          flex: 1,
          minWidth: minCenterW,
          display: 'flex',
          flexDirection: 'column',
          position: 'relative',
          overflow: 'hidden'
        }}
      >
        {/* TOP TOOLBAR */}
        <div
          style={{
            padding: '9px 14px',
            borderBottom: '1px solid var(--border)',
            background: 'var(--surface)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            flexShrink: 0
          }}
        >
          {/* Row 1: Smart Search + Kind Filter + Sort + Primary Actions */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 280 }}>
              {/* Search Box with #tag Autocomplete & Recent History */}
              <div ref={searchBoxRef} style={{ position: 'relative', flex: 1, maxWidth: 440 }}>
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
                  ref={searchInputRef}
                  className="dc-input"
                  style={{ paddingLeft: 28, paddingRight: search ? 118 : 42 }}
                  placeholder={
                    section === 'effects'
                      ? '搜索文件名、标签、拼音(如 jby)、#标签、空格多词…'
                      : '搜索剧集名、目录、拼音首字母、空格多词…'
                  }
                  value={search}
                  onFocus={() => setSearchFocused(true)}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      if (hashAutocomplete && hashAutocomplete.items.length > 0) {
                        e.preventDefault();
                        const chosen = hashAutocomplete.items[0].name;
                        const cleaned = search.replace(/(?:^|\s)#[^\s]*$/, '').trim();
                        setSearch(cleaned);
                        if (!selectedTags.includes(chosen)) {
                          setSelectedTags((prev) => [...prev, chosen]);
                        }
                        return;
                      }
                      commitRecentSearch(search);
                      setSearchFocused(false);
                    }
                  }}
                />

                {search ? (
                  <div
                    style={{
                      position: 'absolute',
                      right: 5,
                      top: '50%',
                      transform: 'translateY(-50%)',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 4
                    }}
                  >
                    {selectedFolder && (
                      <button
                        type="button"
                        title="切换搜索范围：全部当前分区 / 仅当前目录"
                        onClick={() =>
                          setSearchScope((s) => (s === 'section' ? 'folder' : 'section'))
                        }
                        style={{
                          fontSize: 10,
                          padding: '2px 6px',
                          borderRadius: 4,
                          background: 'var(--card)',
                          border: '1px solid var(--border)',
                          color: 'var(--accent)',
                          fontWeight: 600
                        }}
                      >
                        {searchScope === 'section' ? '全部分区' : '仅当前目录'}
                      </button>
                    )}
                    <button
                      type="button"
                      title="清空搜索"
                      onClick={() => {
                        setSearch('');
                        searchInputRef.current?.focus();
                      }}
                      style={{
                        width: 18,
                        height: 18,
                        borderRadius: '50%',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: 'var(--text-secondary)',
                        background: 'var(--card)'
                      }}
                    >
                      <X size={11} />
                    </button>
                  </div>
                ) : (
                  <span
                    className="mono"
                    style={{
                      position: 'absolute',
                      right: 8,
                      top: '50%',
                      transform: 'translateY(-50%)',
                      fontSize: 10,
                      color: 'var(--text-tertiary)',
                      pointerEvents: 'none'
                    }}
                  >
                    {snapshot.platform === 'darwin' ? '⌘K' : 'Ctrl+K'}
                  </span>
                )}

                {/* #Tag Autocomplete Dropdown */}
                {hashAutocomplete && (
                  <div
                    className="dc-context-menu"
                    style={{
                      position: 'absolute',
                      top: 'calc(100% + 4px)',
                      left: 0,
                      right: 0,
                      zIndex: 40,
                      padding: 6
                    }}
                  >
                    <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)', padding: '2px 6px 5px' }}>
                      选择标签加入筛选（回车选中首项）
                    </div>
                    {hashAutocomplete.items.length === 0 ? (
                      <div style={{ fontSize: 11, color: 'var(--text-tertiary)', padding: '4px 6px' }}>
                        无匹配标签
                      </div>
                    ) : (
                      hashAutocomplete.items.map((t) => (
                        <button
                          key={t.id}
                          className="dc-context-item"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            const cleaned = search.replace(/(?:^|\s)#[^\s]*$/, '').trim();
                            setSearch(cleaned);
                            if (!selectedTags.includes(t.name)) {
                              setSelectedTags((prev) => [...prev, t.name]);
                            }
                          }}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                            <span style={{ width: 7, height: 7, borderRadius: '50%', background: t.color }} />
                            #{t.name}
                          </span>
                          <span style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
                            {tagUsageCounts[t.name] ?? 0}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                )}

                {/* Recent Search History Dropdown */}
                {searchFocused && !search.trim() && recentSearches.length > 0 && (
                  <div
                    className="dc-context-menu"
                    style={{
                      position: 'absolute',
                      top: 'calc(100% + 4px)',
                      left: 0,
                      right: 0,
                      zIndex: 40,
                      padding: 6
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '2px 6px 5px',
                        fontSize: 10.5,
                        color: 'var(--text-tertiary)'
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <Clock size={10} />
                        最近搜索
                      </span>
                      <button
                        onMouseDown={(e) => {
                          e.preventDefault();
                          setRecentSearches([]);
                          saveRecentSearches([]);
                        }}
                        style={{ color: 'var(--text-tertiary)', fontSize: 10.5 }}
                      >
                        清空
                      </button>
                    </div>
                    {recentSearches.map((item) => (
                      <div
                        key={item}
                        className="dc-context-item"
                        style={{ cursor: 'pointer' }}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          setSearch(item);
                          setSearchFocused(false);
                        }}
                      >
                        <span className="truncate">{item}</span>
                        <button
                          onMouseDown={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            const next = recentSearches.filter((x) => x !== item);
                            setRecentSearches(next);
                            saveRecentSearches(next);
                          }}
                          style={{ color: 'var(--text-tertiary)' }}
                        >
                          <X size={11} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Media Type Filter (Effects Only) */}
              {section === 'effects' && (
                <div
                  style={{
                    display: 'inline-flex',
                    padding: 2,
                    borderRadius: 7,
                    background: 'var(--card)',
                    border: '1px solid var(--border)',
                    gap: 2
                  }}
                >
                  {(
                    [
                      ['all', '全部'],
                      ['video', '视频'],
                      ['image', '图片'],
                      ['audio', '音频']
                    ] as const
                  ).map(([val, lbl]) => (
                    <button
                      key={val}
                      onClick={() => setKindFilter(val)}
                      style={{
                        padding: '3px 8px',
                        borderRadius: 5,
                        fontSize: 11,
                        fontWeight: kindFilter === val ? 600 : 400,
                        background:
                          kindFilter === val
                            ? 'color-mix(in srgb, var(--accent) 18%, transparent)'
                            : 'transparent',
                        color: kindFilter === val ? 'var(--accent)' : 'var(--text-secondary)'
                      }}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              )}

              {/* Sort Control */}
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                <select
                  className="dc-select"
                  style={{ fontSize: 11.5, padding: '4px 7px' }}
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as MediaSortBy)}
                >
                  <option value="modifiedAt">按修改时间</option>
                  <option value="name">按名称</option>
                  <option value="size">按文件大小</option>
                  <option value="duration">按时长</option>
                </select>
                <button
                  className="dc-btn dc-btn-xs"
                  title={sortDir === 'desc' ? '当前降序，点击切换升序' : '当前升序，点击切换降序'}
                  onClick={() => setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'))}
                >
                  {sortDir === 'desc' ? <ArrowDown size={12} /> : <ArrowUp size={12} />}
                </button>
              </div>
            </div>

            {/* Right Toolbar Actions */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                className="dc-btn dc-btn-xs"
                onClick={() => {
                  const allSel =
                    filteredEntries.length > 0 &&
                    filteredEntries.every((e) => selectedPaths[e.file.path]);
                  const next: Record<string, boolean> = {};
                  if (!allSel) {
                    for (const e of filteredEntries) next[e.file.path] = true;
                  }
                  setSelectedPaths(next);
                }}
              >
                全选 / 反选
              </button>
              <button
                className="dc-btn dc-btn-primary dc-btn-xs"
                onClick={() => void handleImportExternal()}
              >
                <FolderPlus size={12} />
                导入素材
              </button>
            </div>
          </div>

          {/* Row 2: Effects Tag Filter Chips Bar (Effects Section Only) */}
          {section === 'effects' && (
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', flex: 1 }}>
                <button
                  className={`dc-btn dc-btn-xs ${selectedTags.length === 0 ? 'dc-btn-primary' : ''}`}
                  style={{ borderRadius: 999, padding: '2px 9px' }}
                  onClick={() => setSelectedTags([])}
                >
                  全部标签
                </button>

                {selectedTags.length >= 2 && (
                  <button
                    className="dc-btn dc-btn-xs"
                    title="切换多标签筛选规则：满足全部(交集) / 满足任一(并集)"
                    style={{
                      borderRadius: 999,
                      padding: '2px 8px',
                      borderColor: 'color-mix(in srgb, var(--accent) 45%, transparent)',
                      color: 'var(--accent)'
                    }}
                    onClick={() => setTagMatchMode((m) => (m === 'all' ? 'any' : 'all'))}
                  >
                    {tagMatchMode === 'all' ? '交集: 满足全部' : '并集: 满足任一'}
                  </button>
                )}

                {visibleTopTags.map((t) => {
                  const active = selectedTags.includes(t.name);
                  const cnt = tagUsageCounts[t.name] ?? 0;
                  return (
                    <button
                      key={t.id}
                      onClick={() => toggleTagFilter(t.name)}
                      className={`dc-btn dc-btn-xs ${active ? 'dc-btn-primary' : ''}`}
                      style={{ borderRadius: 999, padding: '2px 8px', fontSize: 11 }}
                    >
                      <span
                        style={{
                          width: 6,
                          height: 6,
                          borderRadius: '50%',
                          background: active ? 'currentColor' : t.color,
                          flexShrink: 0
                        }}
                      />
                      {t.name}
                      {cnt > 0 && (
                        <span style={{ opacity: active ? 0.85 : 0.55, fontSize: 10 }}>{cnt}</span>
                      )}
                    </button>
                  );
                })}

                {hiddenTagCount > 0 && (
                  <button
                    className="dc-btn dc-btn-xs"
                    style={{ borderRadius: 999, padding: '2px 8px', color: 'var(--text-secondary)' }}
                    onClick={() => setTagsExpanded(true)}
                  >
                    +{hiddenTagCount} 展开
                  </button>
                )}
                {tagsExpanded && displayTags.length > 14 && (
                  <button
                    className="dc-btn dc-btn-xs"
                    style={{ borderRadius: 999, padding: '2px 8px', color: 'var(--text-secondary)' }}
                    onClick={() => setTagsExpanded(false)}
                  >
                    收起
                  </button>
                )}
              </div>

              <button
                className="dc-btn dc-btn-xs"
                style={{ flexShrink: 0 }}
                onClick={() => setShowTagManager(true)}
              >
                <Settings2 size={11} />
                管理标签
              </button>
            </div>
          )}

          {/* Compact Results Summary Line */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: 11,
              color: 'var(--text-tertiary)'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span>
                共 <strong style={{ color: 'var(--text-primary)' }}>{filteredEntries.length}</strong> 项
                {selectedFolder && (!search.trim() || searchScope === 'folder')
                  ? ` · 目录「${selectedFolder}」`
                  : search.trim() && selectedFolder && searchScope === 'section'
                    ? ` · 已自动搜遍全部${section === 'effects' ? '特效素材' : '剧情素材'}`
                    : ''}
              </span>
              {selectedTags.length > 0 && (
                <span style={{ color: 'var(--accent)' }}>
                  标签筛选：{selectedTags.join(tagMatchMode === 'all' ? ' + ' : ' / ')}
                </span>
              )}
              {hasAnyFilter && (
                <button
                  style={{ color: 'var(--accent)', fontSize: 11 }}
                  onClick={() => {
                    setSearch('');
                    setSelectedTags([]);
                    setKindFilter('all');
                    setSelectedFolder('');
                  }}
                >
                  清除全部筛选
                </button>
              )}
            </div>
            <span>单击预览打标 · 双击或按 Space 大屏看 · 右键更多操作</span>
          </div>
        </div>

        {/* IMMERSIVE COVER GALLERY */}
        <div
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes('Files')) {
              e.preventDefault();
              e.stopPropagation();
              setGalleryDropHover(true);
            }
          }}
          onDragLeave={(e) => {
            if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
            setGalleryDropHover(false);
          }}
          onDrop={async (e) => {
            if (!e.dataTransfer.types.includes('Files')) return;
            e.preventDefault();
            e.stopPropagation();
            setGalleryDropHover(false);
            const files = Array.from(e.dataTransfer.files);
            const paths = files
              .map((f) => window.dramacut.getPathForDroppedFile(f))
              .filter(Boolean);
            if (paths.length > 0) {
              try {
                const res = await window.dramacut.ingestPathsToMediaLibrary(
                  paths,
                  section,
                  selectedFolder
                );
                useStudioStore.getState().setSnapshot(res.snapshot);
              } catch (err) {
                await reportDirectError(err);
              }
            }
          }}
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            padding: 14,
            paddingBottom: pickedEntries.length > 0 ? 74 : 20,
            outline: galleryDropHover ? '2px dashed var(--accent)' : 'none',
            outlineOffset: -4
          }}
        >
          {filteredEntries.length === 0 ? (
            <div
              style={{
                padding: '48px 24px',
                textAlign: 'center',
                color: 'var(--text-tertiary)',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 10
              }}
            >
              <div style={{ fontSize: 13, color: 'var(--text-secondary)', fontWeight: 500 }}>
                {hasAnyFilter
                  ? '没有找到匹配的素材'
                  : '当前分类下暂无素材，可拖拽文件进来或点击右上角「导入素材」'}
              </div>
              {hasAnyFilter && (
                <div style={{ display: 'flex', gap: 8 }}>
                  {search.trim() && selectedFolder && searchScope === 'folder' && (
                    <button
                      className="dc-btn dc-btn-primary dc-btn-xs"
                      onClick={() => setSearchScope('section')}
                    >
                      扩大到全部{section === 'effects' ? '特效' : '剧情'}搜索
                    </button>
                  )}
                  <button
                    className="dc-btn dc-btn-xs"
                    onClick={() => {
                      setSearch('');
                      setSelectedTags([]);
                      setKindFilter('all');
                      setSelectedFolder('');
                    }}
                  >
                    重置全部筛选
                  </button>
                </div>
              )}
              {!hasAnyFilter &&
                ml.allVideosForStitch.files.length >
                  ml.effects.files.length + ml.drama.files.length && (
                  <div
                    style={{
                      marginTop: 8,
                      display: 'inline-flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: 8,
                      padding: '10px 14px',
                      borderRadius: 8,
                      background: 'var(--card)',
                      border: '1px solid var(--border)',
                      fontSize: 11.5,
                      color: 'var(--text-secondary)',
                      maxWidth: 520
                    }}
                  >
                    <span>
                      检测到素材库根目录下存在视频文件，但位于「特效素材」和「剧情素材」之外；请将素材放入或导入对应的目录。
                    </span>
                    <button
                      className="dc-btn dc-btn-xs"
                      onClick={() => void window.dramacut.openInFileManager(ml.rootPath, false).catch(() => {})}
                    >
                      <FolderOpen size={11} />
                      在{fmLabel}打开根目录
                    </button>
                  </div>
                )}
            </div>
          ) : (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns:
                  section === 'effects'
                    ? 'repeat(auto-fill, minmax(198px, 1fr))'
                    : 'repeat(auto-fill, minmax(168px, 1fr))',
                gap: 12
              }}
            >
              {filteredEntries.map((entry, idx) => {
                const isChecked = Boolean(selectedPaths[entry.file.path]);
                const isInspecting = inspectFilePath === entry.file.path && drawerOpen;
                const isBank =
                  section === 'effects' &&
                  entry.tags.some((t) => t.includes('到账') || t.includes('银行'));

                return (
                  <div
                    key={entry.file.id}
                    className="dc-media-card"
                    data-selected={isChecked ? 'true' : 'false'}
                    onClick={(e) => handleCardClick(entry, idx, e)}
                    onDoubleClick={() => {
                      setInspectFilePath(entry.file.path);
                      setLightboxPath(entry.file.path);
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setContextMenu({ x: e.clientX, y: e.clientY, file: entry.file });
                    }}
                    style={{
                      borderRadius: 10,
                      overflow: 'hidden',
                      background: 'var(--card)',
                      border:
                        isInspecting || isChecked
                          ? '1px solid var(--accent)'
                          : '1px solid var(--border)',
                      boxShadow:
                        isInspecting || isChecked
                          ? '0 0 0 1px color-mix(in srgb, var(--accent) 45%, transparent)'
                          : 'none',
                      cursor: 'pointer',
                      display: 'flex',
                      flexDirection: 'column'
                    }}
                  >
                    {/* Adaptive Cover (Effects 4:3 contain + checkerboard / Drama 3:4 cover) */}
                    <MediaCover
                      file={entry.file}
                      aspectRatio={section === 'effects' ? '4 / 3' : '3 / 4'}
                      fit={section === 'effects' ? 'contain' : 'cover'}
                      enableHoverPlay
                      statusBadge={
                        section === 'effects'
                          ? entry.verified
                            ? { label: '已核验', tone: 'success' }
                            : isBank
                              ? { label: '待核验', tone: 'warning' }
                              : null
                          : null
                      }
                      topLeftSlot={
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) =>
                            setSelectedPaths((prev) => ({
                              ...prev,
                              [entry.file.path]: e.target.checked
                            }))
                          }
                          style={{ width: 15, height: 15, accentColor: 'var(--accent)', cursor: 'pointer' }}
                        />
                      }
                      topRightSlot={
                        <button
                          type="button"
                          title="大屏预览 (Space)"
                          onClick={(e) => {
                            e.stopPropagation();
                            setInspectFilePath(entry.file.path);
                            setLightboxPath(entry.file.path);
                          }}
                          style={{
                            width: 24,
                            height: 24,
                            borderRadius: 6,
                            background: 'rgba(6, 8, 12, 0.72)',
                            color: '#FFFFFF',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center'
                          }}
                        >
                          <Maximize2 size={12} />
                        </button>
                      }
                      bottomActionSlot={
                        section === 'effects' ? (
                          <button
                            type="button"
                            className="dc-btn dc-btn-primary dc-btn-xs"
                            style={{ width: '100%' }}
                            onClick={async (e) => {
                              e.stopPropagation();
                              const snap = await runStudioAction(() =>
                                window.dramacut.addEffectsLayerFromMediaFile(entry.file, 0)
                              );
                              if (snap) setActiveModule('effects');
                            }}
                          >
                            <Wand2 size={11} />
                            加入特效台
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="dc-btn dc-btn-primary dc-btn-xs"
                            style={{ width: '100%' }}
                            onClick={async (e) => {
                              e.stopPropagation();
                              const snap = await runStudioAction(() =>
                                window.dramacut.addSources([entry.file.path])
                              );
                              if (snap) setActiveModule('montage');
                            }}
                          >
                            <Sparkles size={11} />
                            导入混剪
                          </button>
                        )
                      }
                    />

                    {/* Card Info Footer */}
                    <div style={{ padding: '8px 9px', display: 'flex', flexDirection: 'column', gap: 5, flex: 1 }}>
                      <div
                        className="truncate"
                        title={entry.file.fileName}
                        style={{ fontSize: 12, fontWeight: 600 }}
                      >
                        <HighlightedText text={entry.file.fileName} query={search} />
                      </div>

                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                          fontSize: 10.5,
                          color: 'var(--text-tertiary)'
                        }}
                      >
                        <span className="truncate">
                          <HighlightedText text={entry.file.folderLabel} query={search} />
                        </span>
                        <span className="mono" style={{ flexShrink: 0 }}>
                          {entry.thumbMeta && entry.thumbMeta.width > 0
                            ? `${entry.thumbMeta.width}×${entry.thumbMeta.height}`
                            : formatFileSize(entry.file.fileSizeBytes)}
                        </span>
                      </div>

                      {/* Effects Tag Chips */}
                      {section === 'effects' && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center', marginTop: 'auto', paddingTop: 2 }}>
                          {entry.tags.slice(0, 3).map((t) => (
                            <span
                              key={t}
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleTagFilter(t);
                              }}
                              title={`按「${t}」筛选`}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                fontSize: 10,
                                padding: '1px 6px',
                                borderRadius: 5,
                                background: selectedTags.includes(t)
                                  ? 'color-mix(in srgb, var(--accent) 20%, transparent)'
                                  : 'var(--card-secondary)',
                                color: selectedTags.includes(t)
                                  ? 'var(--accent)'
                                  : 'var(--text-secondary)',
                                border: '1px solid var(--border)'
                              }}
                            >
                              <span
                                style={{
                                  width: 5,
                                  height: 5,
                                  borderRadius: '50%',
                                  background: tagColorByName.get(t) ?? 'var(--accent)'
                                }}
                              />
                              <HighlightedText text={t} query={search} />
                            </span>
                          ))}
                          {entry.tags.length > 3 && (
                            <span style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>
                              +{entry.tags.length - 3}
                            </span>
                          )}
                          <button
                            type="button"
                            title="编辑此素材标签"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSingleTagTarget(entry.file);
                            }}
                            style={{
                              marginLeft: 'auto',
                              padding: '1px 4px',
                              borderRadius: 4,
                              color: 'var(--text-tertiary)',
                              display: 'inline-flex',
                              alignItems: 'center'
                            }}
                          >
                            <Tag size={10} />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* FLOATING BOTTOM BATCH ACTION BAR */}
        {pickedEntries.length > 0 && (
          <div
            style={{
              position: 'absolute',
              bottom: 14,
              left: '50%',
              transform: 'translateX(-50%)',
              zIndex: 22,
              padding: '8px 14px',
              borderRadius: 999,
              background: 'var(--surface)',
              border: '1px solid var(--accent)',
              boxShadow: '0 14px 36px rgba(0, 0, 0, 0.45)',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              maxWidth: '94%',
              flexWrap: 'wrap'
            }}
          >
            <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--accent)' }}>
              已选 {pickedEntries.length} 项
            </span>

            {section === 'effects' && (
              <button
                className="dc-btn dc-btn-primary dc-btn-xs"
                style={{ borderRadius: 999 }}
                onClick={() => setShowBatchTagModal(true)}
              >
                <Tag size={11} />
                批量打标
              </button>
            )}

            {section === 'drama' && pickedEntries.some((e) => e.file.kind === 'video') && (
              <>
                <input
                  className="dc-input"
                  style={{ width: 170, padding: '3px 8px', borderRadius: 999 }}
                  placeholder="新项目名（留空自动取剧名）"
                  value={newProjectFromLibName}
                  onChange={(e) => setNewProjectFromLibName(e.target.value)}
                />
                <button
                  className="dc-btn dc-btn-primary dc-btn-xs"
                  style={{ borderRadius: 999 }}
                  onClick={async () => {
                    const videoPaths = pickedEntries
                      .filter((e) => e.file.kind === 'video')
                      .map((e) => e.file.path);
                    const snap = await runStudioAction(() =>
                      window.dramacut.createProjectFromMediaLibrary(
                        newProjectFromLibName.trim(),
                        videoPaths
                      )
                    );
                    if (snap) {
                      setNewProjectFromLibName('');
                      setSelectedPaths({});
                      setActiveModule('montage');
                    }
                  }}
                >
                  新建项目去剪辑
                </button>
              </>
            )}

            {pickedEntries.some((e) => e.file.kind === 'video') && currentStitchSlots.length > 0 && (
              <button
                className="dc-btn dc-btn-xs"
                style={{ borderRadius: 999 }}
                title="将选中的视频批量推入拼接台指定槽位"
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  const videos = pickedEntries
                    .filter((item) => item.file.kind === 'video')
                    .map((item) => item.file);
                  const rect = e.currentTarget.getBoundingClientRect();
                  setStitchPushPicker((prev) =>
                    prev
                      ? null
                      : {
                          x: rect.left,
                          y: rect.top - 10,
                          files: videos
                        }
                  );
                }}
              >
                <Layers size={11} />
                送拼接槽 ▾
              </button>
            )}

            <button
              className="dc-btn dc-btn-xs"
              style={{ borderRadius: 999 }}
              onClick={async () => {
                const snap = await runStudioAction(() =>
                  window.dramacut.moveMediaLibraryFiles(
                    pickedEntries.map((e) => e.file.path),
                    section,
                    selectedFolder
                  )
                );
                if (snap) setSelectedPaths({});
              }}
            >
              移至当前目录
            </button>

            <button
              className="dc-btn dc-btn-xs dc-btn-danger"
              style={{ borderRadius: 999 }}
              onClick={async () => {
                const snap = await runStudioAction(() =>
                  window.dramacut.trashMediaLibraryFiles(pickedEntries.map((e) => e.file.path))
                );
                if (snap) setSelectedPaths({});
              }}
            >
              <Trash2 size={11} />
              删除
            </button>

            <button
              className="dc-btn dc-btn-xs"
              style={{ borderRadius: 999 }}
              onClick={() => setSelectedPaths({})}
            >
              取消选择
            </button>
          </div>
        )}

        {/* SLIDE-OVER RIGHT INSPECTOR DRAWER (Plan B On-Demand Drawer) */}
        {drawerOpen && inspectEntry && (
          <aside
            style={{
              position: 'absolute',
              top: 0,
              right: 0,
              bottom: 0,
              width: Math.min(350, Math.max(290, Math.round(totalBodyW * 0.29))),
              zIndex: 25,
              background: 'var(--panel)',
              borderLeft: '1px solid var(--border)',
              boxShadow: '-14px 0 36px rgba(0, 0, 0, 0.36)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden'
            }}
          >
            {renderInspectorPanel(inspectEntry, false)}
          </aside>
        )}
      </div>

      {/* CARD CONTEXT MENU */}
      {contextMenu && (
        <div
          className="dc-context-menu"
          style={{
            left: Math.min(contextMenu.x, winSize.w - 196),
            top: Math.min(contextMenu.y, winSize.h - 240)
          }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {section === 'effects' ? (
            <>
              <button
                className="dc-context-item"
                onClick={async () => {
                  const target = contextMenu.file;
                  setContextMenu(null);
                  const snap = await runStudioAction(() =>
                    window.dramacut.addEffectsLayerFromMediaFile(target, 0)
                  );
                  if (snap) setActiveModule('effects');
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Wand2 size={13} color="var(--accent)" />
                  加入特效台
                </span>
              </button>
              <button
                className="dc-context-item"
                onClick={() => {
                  const target = contextMenu.file;
                  setContextMenu(null);
                  setSingleTagTarget(target);
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Tag size={13} />
                  编辑标签…
                </span>
              </button>
            </>
          ) : (
            <button
              className="dc-context-item"
              onClick={async () => {
                const target = contextMenu.file;
                setContextMenu(null);
                const snap = await runStudioAction(() => window.dramacut.addSources([target.path]));
                if (snap) setActiveModule('montage');
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Sparkles size={13} color="var(--accent)" />
                导入混剪台
              </span>
            </button>
          )}

          {contextMenu.file.kind === 'video' && currentStitchSlots.length > 0 && (
            <>
              <div className="dc-context-sep" />
              <div style={{ padding: '3px 10px', fontSize: 10, color: 'var(--text-tertiary)', fontWeight: 600 }}>
                送入拼接台槽位
              </div>
              {currentStitchSlots.map((slot, idx) => (
                <button
                  key={slot.id}
                  className="dc-context-item"
                  onClick={async () => {
                    const target = contextMenu.file;
                    setContextMenu(null);
                    await runStudioAction(() =>
                      window.dramacut.importMediaFilesToStitchSlot([target], slot.id)
                    );
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <Layers size={12} color="var(--accent)" />
                    {idx + 1}. {slot.name}
                  </span>
                </button>
              ))}
            </>
          )}

          <button
            className="dc-context-item"
            onClick={() => {
              const target = contextMenu.file;
              setContextMenu(null);
              setInspectFilePath(target.path);
              setLightboxPath(target.path);
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Maximize2 size={13} />
              大屏预览 (Space)
            </span>
          </button>

          <div className="dc-context-sep" />

          <button
            className="dc-context-item"
            onClick={() => {
              const target = contextMenu.file;
              setContextMenu(null);
              setRenameFileTarget({
                file: target,
                text: pathStem(target.fileName),
                error: ''
              });
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Pencil size={13} />
              重命名文件…
            </span>
          </button>

          <button
            className="dc-context-item"
            onClick={() => {
              const target = contextMenu.file;
              setContextMenu(null);
              void window.dramacut.openInFileManager(target.path, true).catch(() => {});
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <FolderOpen size={13} />
              在{fmLabel}中定位
            </span>
          </button>

          <div className="dc-context-sep" />

          <button
            className="dc-context-item danger"
            onClick={() => {
              const target = contextMenu.file;
              setContextMenu(null);
              void runStudioAction(() => window.dramacut.trashMediaLibraryFiles([target.path]));
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Trash2 size={13} />
              移到废纸篓
            </span>
          </button>
        </div>
      )}

      {/* STITCH SLOT PICKER POPOVER (Drawer / Multi-select bar) */}
      {stitchPushPicker && (
        <div
          className="dc-context-menu"
          style={{
            left: Math.max(8, Math.min(stitchPushPicker.x, winSize.w - 264)),
            top: Math.max(
              8,
              Math.min(
                stitchPushPicker.y > winSize.h - 240
                  ? stitchPushPicker.y - Math.min(260, 52 + currentStitchSlots.length * 32)
                  : stitchPushPicker.y,
                winSize.h - 220
              )
            ),
            width: 248,
            maxWidth: 'calc(100vw - 16px)',
            maxHeight: 280,
            overflowY: 'auto',
            zIndex: 85
          }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div style={{ padding: '4px 10px', fontSize: 10.5, color: 'var(--text-tertiary)', fontWeight: 600 }}>
            推送 {stitchPushPicker.files.length} 个视频到拼接槽
          </div>
          <div className="dc-context-sep" />
          {currentStitchSlots.map((slot, idx) => (
            <div key={slot.id} style={{ display: 'flex', alignItems: 'center', gap: 4, paddingRight: 4, minWidth: 0 }}>
              <button
                className="dc-context-item"
                style={{ flex: 1, minWidth: 0 }}
                onClick={async () => {
                  const files = stitchPushPicker.files;
                  setStitchPushPicker(null);
                  const snap = await runStudioAction(() =>
                    window.dramacut.importMediaFilesToStitchSlot(files, slot.id)
                  );
                  if (snap && !snap.issue && !snap.locked) setSelectedPaths({});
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
                  const files = stitchPushPicker.files;
                  setStitchPushPicker(null);
                  const snap = await runStudioAction(() =>
                    window.dramacut.importMediaFilesToStitchSlot(files, slot.id)
                  );
                  if (snap && !snap.issue && !snap.locked) {
                    setSelectedPaths({});
                    setActiveModule('stitch');
                  }
                }}
              >
                跳转
              </button>
            </div>
          ))}
        </div>
      )}

      {/* CENTERED LIGHTBOX BIG PREVIEW MODAL (Spacebar / Double Click) */}
      {lightboxEntry && (
        <div className="dc-modal-backdrop" onClick={() => setLightboxPath(null)}>
          <div
            className="dc-modal"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: 'min(980px, 92vw)',
              height: 'min(640px, 86vh)',
              flexDirection: 'row'
            }}
          >
            {/* Left Big Stage */}
            <div
              style={{
                flex: 1.45,
                minWidth: 0,
                padding: 16,
                background: 'var(--window-bg)',
                borderRight: '1px solid var(--border)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10
              }}
            >
              <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
                <InspectorMediaPlayer file={lightboxEntry.file} maxHeight="100%" />
              </div>

              {filteredEntries.length > 1 && lightboxIndex >= 0 && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11.5, color: 'var(--text-secondary)' }}>
                  <button
                    className="dc-btn dc-btn-xs"
                    onClick={() => {
                      const prev =
                        filteredEntries[
                          (lightboxIndex - 1 + filteredEntries.length) % filteredEntries.length
                        ];
                      setLightboxPath(prev.file.path);
                      setInspectFilePath(prev.file.path);
                    }}
                  >
                    <ChevronLeft size={13} />
                    上一个 (←)
                  </button>
                  <span className="mono">
                    {lightboxIndex + 1} / {filteredEntries.length}
                  </span>
                  <button
                    className="dc-btn dc-btn-xs"
                    onClick={() => {
                      const next = filteredEntries[(lightboxIndex + 1) % filteredEntries.length];
                      setLightboxPath(next.file.path);
                      setInspectFilePath(next.file.path);
                    }}
                  >
                    下一个 (→)
                    <ChevronRight size={13} />
                  </button>
                </div>
              )}
            </div>

            {/* Right Metadata & Tag Editor */}
            <div style={{ flex: 1, minWidth: 300, maxWidth: 380, display: 'flex', flexDirection: 'column' }}>
              {renderInspectorPanel(lightboxEntry, true)}
            </div>
          </div>
        </div>
      )}

      {/* RENAME FILE MODAL */}
      {renameFileTarget && (
        <div className="dc-modal-backdrop" onClick={() => setRenameFileTarget(null)}>
          <div
            className="dc-modal"
            onClick={(e) => e.stopPropagation()}
            style={{ width: 420, padding: 16, gap: 12 }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: 14 }}>重命名素材文件</strong>
              <button onClick={() => setRenameFileTarget(null)}>
                <X size={16} />
              </button>
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
              原文件名：{renameFileTarget.file.fileName}（自动保留扩展名 .{renameFileTarget.file.fileExtension}，并同步更新项目引用与标签）
            </div>
            <input
              className="dc-input"
              autoFocus
              value={renameFileTarget.text}
              onChange={(e) =>
                setRenameFileTarget({ ...renameFileTarget, text: e.target.value, error: '' })
              }
              onKeyDown={async (e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && renameFileTarget.text.trim()) {
                  try {
                    const res = await window.dramacut.renameMediaLibraryFile(
                      renameFileTarget.file.path,
                      renameFileTarget.text.trim()
                    );
                    useStudioStore.getState().setSnapshot(res.snapshot);
                    if (inspectFilePath === renameFileTarget.file.path) {
                      setInspectFilePath(res.newPath);
                    }
                    if (lightboxPath === renameFileTarget.file.path) {
                      setLightboxPath(res.newPath);
                    }
                    setRenameFileTarget(null);
                  } catch (err) {
                    setRenameFileTarget({
                      ...renameFileTarget,
                      error: err instanceof Error ? err.message : '重命名失败'
                    });
                  }
                }
              }}
            />
            {renameFileTarget.error && (
              <div style={{ fontSize: 11.5, color: 'var(--danger)' }}>{renameFileTarget.error}</div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button className="dc-btn" onClick={() => setRenameFileTarget(null)}>
                取消
              </button>
              <button
                className="dc-btn dc-btn-primary"
                disabled={!renameFileTarget.text.trim()}
                onClick={async () => {
                  try {
                    const res = await window.dramacut.renameMediaLibraryFile(
                      renameFileTarget.file.path,
                      renameFileTarget.text.trim()
                    );
                    useStudioStore.getState().setSnapshot(res.snapshot);
                    if (inspectFilePath === renameFileTarget.file.path) {
                      setInspectFilePath(res.newPath);
                    }
                    if (lightboxPath === renameFileTarget.file.path) {
                      setLightboxPath(res.newPath);
                    }
                    setRenameFileTarget(null);
                  } catch (err) {
                    setRenameFileTarget({
                      ...renameFileTarget,
                      error: err instanceof Error ? err.message : '重命名失败'
                    });
                  }
                }}
              >
                确认重命名
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAG CATALOG MANAGER MODAL */}
      {showTagManager && (
        <TagCatalogManagerModal
          poolMeta={poolMeta}
          tagUsageCounts={tagUsageCounts}
          onClose={() => setShowTagManager(false)}
        />
      )}

      {/* BATCH TAGGING MODAL */}
      {showBatchTagModal && pickedEntries.length > 0 && (
        <BatchTagAssetsModal
          assetKeys={pickedEntries.map((e) => e.key)}
          existingTagsAcrossSelection={existingTagsAcrossPicked}
          poolMeta={poolMeta}
          onClose={() => setShowBatchTagModal(false)}
        />
      )}

      {/* SINGLE ASSET QUICK TAG MODAL */}
      {singleTagTarget && (
        <SingleAssetTagModal
          assetKey={effectsPoolAssetKey(singleTagTarget)}
          fileName={singleTagTarget.fileName}
          currentTags={resolveAssetTags(singleTagTarget, poolMeta, {
            hasAlpha: getCachedMediaThumbMeta(singleTagTarget)?.hasAlpha
          })}
          verified={Boolean(poolMeta.verifiedAssets[effectsPoolAssetKey(singleTagTarget)])}
          poolMeta={poolMeta}
          onOpenTagManager={() => setShowTagManager(true)}
          onClose={() => setSingleTagTarget(null)}
        />
      )}
    </div>
  );
};
