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
  RotateCcw,
  Search,
  Settings2,
  Sparkles,
  Tag,
  Trash2,
  Type,
  Wand2,
  X
} from 'lucide-react';
import type {
  EffectsFontItem,
  LocalMediaFile,
  LocalMediaFolder,
  MediaAssetKind,
  MediaLibrarySection,
  SectionMediaSnapshot
} from '@shared/types';
import {
  DEFAULT_TEXT_FONT_STACK,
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
import {
  isComposingEvent,
  isEditableKeyboardTarget,
  isPrimaryMod,
  matchPhysicalKey
} from '@shared/shortcuts';
import { LayoutMetrics } from '@shared/episode-parser';
import { ModalBackdrop } from './ModalBackdrop';
import {
  formatIPCError,
  getCurrentProject,
  hasBlockingIssue,
  requestConfirm,
  runStudioAction,
  useStudioStore
} from '../store/useStudioStore';
import { useVirtualGrid } from '../hooks/useVirtualWindow';
import { useClampedMenuPosition } from '../hooks/useClampedMenuPosition';
import {
  getEffectsFontLoadStatus,
  prioritizeEffectsFontLoad,
  subscribeEffectsFontsLoaded
} from '../utils/effectsFontLoader';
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

const FONT_PREVIEW_SAMPLES: Array<{ label: string; text: string }> = [
  { label: '中英数字', text: 'Aa 爆款短剧 +$50.00' },
  { label: '短剧标题', text: '总裁逆袭！点击解锁全集' },
  { label: '英文金额', text: 'CASH BONUS +$1,250.00' },
  { label: '免责声明', text: '* 实际金额以 App 到账为准' }
];

type FontFormatFilter = 'all' | 'ttf' | 'otf' | 'woff';

function sectionDisplayTitle(sec: MediaLibrarySection): string {
  if (sec === 'effects') return '特效素材';
  if (sec === 'fonts') return '字体素材';
  return '剧情素材';
}

function sectionShortTitle(sec: MediaLibrarySection): string {
  if (sec === 'effects') return '特效';
  if (sec === 'fonts') return '字体';
  return '剧情';
}

// ============================================================================
// Font Specimen Cover & Inspector Stage (for Fonts Section)
// ============================================================================

const FontSpecimenCover: React.FC<{
  file: LocalMediaFile;
  font: EffectsFontItem | null;
  previewText: string;
  previewSize: number;
  usedByLabels: string[];
  topLeftSlot?: React.ReactNode;
  topRightSlot?: React.ReactNode;
  bottomActionSlot?: React.ReactNode;
}> = ({
  file,
  font,
  previewText,
  previewSize,
  usedByLabels,
  topLeftSlot,
  topRightSlot,
  bottomActionSlot
}) => {
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!font) return;
    const el = hostRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      prioritizeEffectsFontLoad(font);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          prioritizeEffectsFontLoad(font);
          observer.disconnect();
        }
      },
      { rootMargin: '220px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [font]);

  const loadStatus = font ? getEffectsFontLoadStatus(font.id) : null;
  const familyStack = font
    ? `"${font.cssFamily}", ${DEFAULT_TEXT_FONT_STACK}`
    : DEFAULT_TEXT_FONT_STACK;
  const sample = previewText.trim() || font?.displayName || pathStem(file.fileName);

  return (
    <div
      ref={hostRef}
      style={{
        position: 'relative',
        width: '100%',
        height: 112,
        backgroundColor: 'var(--stage-bg)',
        overflow: 'hidden',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px 12px 18px',
        userSelect: 'none'
      }}
    >
      {/* Live Typography Specimen */}
      <div
        style={{
          width: '100%',
          textAlign: 'center',
          color: '#FFFFFF',
          fontFamily: familyStack,
          fontSize: previewSize,
          lineHeight: 1.28,
          wordBreak: 'break-word',
          display: '-webkit-box',
          WebkitLineClamp: 2,
          WebkitBoxOrient: 'vertical',
          overflow: 'hidden'
        }}
      >
        {sample}
      </div>

      {/* Top Left Checkbox Slot */}
      {topLeftSlot && (
        <div
          className="dc-card-hover-layer"
          style={{ position: 'absolute', top: 7, left: 7, zIndex: 4 }}
        >
          {topLeftSlot}
        </div>
      )}

      {/* Top Right Format Badge + Lightbox Button */}
      <div
        style={{
          position: 'absolute',
          top: 6,
          right: 6,
          zIndex: 4,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4
        }}
      >
        <span
          className="mono"
          style={{
            fontSize: 9.5,
            fontWeight: 600,
            padding: '1px 5px',
            borderRadius: 4,
            background: 'rgba(6, 8, 12, 0.72)',
            color: 'rgba(255, 255, 255, 0.84)',
            textTransform: 'uppercase'
          }}
        >
          {file.fileExtension}
        </span>
        {topRightSlot && <div className="dc-card-hover-layer">{topRightSlot}</div>}
      </div>

      {/* Bottom Left Status Badge */}
      {(loadStatus === 'error' || usedByLabels.length > 0) && (
        <div
          style={{
            position: 'absolute',
            bottom: 6,
            left: 7,
            zIndex: 3,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4
          }}
        >
          {usedByLabels.length > 0 && (
            <span
              title={`当前项目引用：${usedByLabels.join('、')}`}
              style={{
                fontSize: 9.5,
                padding: '1px 5px',
                borderRadius: 4,
                background: 'var(--accent)',
                color: 'var(--accent-contrast)',
                fontWeight: 700
              }}
            >
              使用中 ({usedByLabels.length})
            </span>
          )}
          {loadStatus === 'error' && (
            <span
              style={{
                fontSize: 9.5,
                padding: '1px 5px',
                borderRadius: 4,
                background: 'rgba(239, 68, 68, 0.85)',
                color: '#FFFFFF',
                fontWeight: 600
              }}
            >
              解析异常
            </span>
          )}
        </div>
      )}

      {/* Hover Bottom Action Bar */}
      {bottomActionSlot && (
        <div
          className="dc-card-hover-layer"
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: 0,
            padding: '16px 8px 7px',
            background: 'linear-gradient(to top, rgba(6, 8, 12, 0.92), rgba(6, 8, 12, 0))',
            zIndex: 5,
            display: 'flex',
            alignItems: 'center'
          }}
        >
          {bottomActionSlot}
        </div>
      )}
    </div>
  );
};

const FontInspectorStage: React.FC<{
  file: LocalMediaFile;
  font: EffectsFontItem | null;
  previewText: string;
  onChangePreviewText?: (next: string) => void;
  isLightbox: boolean;
}> = ({ file, font, previewText, onChangePreviewText, isLightbox }) => {
  useEffect(() => {
    if (font) prioritizeEffectsFontLoad(font);
  }, [font]);

  const loadStatus = font ? getEffectsFontLoadStatus(font.id) : null;
  const familyStack = font
    ? `"${font.cssFamily}", ${DEFAULT_TEXT_FONT_STACK}`
    : DEFAULT_TEXT_FONT_STACK;
  const displaySample = previewText.trim() || font?.displayName || pathStem(file.fileName);

  return (
    <div
      style={{
        width: '100%',
        height: isLightbox ? '100%' : 'auto',
        display: 'flex',
        flexDirection: 'column',
        gap: isLightbox ? 10 : 8
      }}
    >
      {isLightbox && onChangePreviewText && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flexShrink: 0 }}>
          <input
            className="dc-input"
            value={previewText}
            onChange={(e) => onChangePreviewText(e.target.value)}
            placeholder="输入任意中文 / 英文 / 数字实时试字…"
            style={{ fontSize: 12.5, padding: '6px 10px' }}
          />
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>快捷样字：</span>
            {FONT_PREVIEW_SAMPLES.map((s) => (
              <button
                key={s.label}
                type="button"
                className="dc-btn dc-btn-xs"
                style={{ fontSize: 10.5, padding: '1px 7px' }}
                onClick={() => onChangePreviewText(s.text)}
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div
        style={{
          flex: isLightbox ? 1 : undefined,
          minHeight: isLightbox ? 0 : 165,
          overflowY: 'auto',
          padding: isLightbox ? '22px 20px' : '14px 12px',
          borderRadius: 9,
          background: 'var(--stage-bg)',
          border: '1px solid var(--border)',
          color: '#FFFFFF',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: isLightbox ? 'center' : 'flex-start',
          gap: isLightbox ? 18 : 10
        }}
      >
        {loadStatus === 'error' && (
          <div
            style={{
              padding: '6px 9px',
              borderRadius: 6,
              background: 'rgba(239, 68, 68, 0.2)',
              border: '1px solid rgba(239, 68, 68, 0.5)',
              color: '#FCA5A5',
              fontSize: 11
            }}
          >
            该字体文件解析异常，预览与导出可能回退为系统默认字体。
          </div>
        )}

        <div>
          {isLightbox && (
            <div style={{ fontSize: 10, color: 'rgba(255,255,255,0.45)', marginBottom: 4 }}>
              40px · 主标题字样
            </div>
          )}
          <div
            style={{
              fontFamily: familyStack,
              fontSize: isLightbox ? 40 : 24,
              lineHeight: 1.28,
              wordBreak: 'break-word'
            }}
          >
            {displaySample}
          </div>
        </div>

        {isLightbox && (
          <div style={{ borderTop: '1px solid rgba(255,255,255,0.1)', paddingTop: 14 }}>
            <div style={{ fontSize: 10, color: 'rgba(255,255,255,0.45)', marginBottom: 4 }}>
              24px · 副标题 / 字幕字样
            </div>
            <div
              style={{
                fontFamily: familyStack,
                fontSize: 24,
                lineHeight: 1.4,
                color: 'rgba(255,255,255,0.92)',
                wordBreak: 'break-word'
              }}
            >
              {displaySample}
            </div>
          </div>
        )}

        <div style={{ borderTop: '1px solid rgba(255,255,255,0.1)', paddingTop: isLightbox ? 14 : 8 }}>
          {isLightbox && (
            <div style={{ fontSize: 10, color: 'rgba(255,255,255,0.45)', marginBottom: 4 }}>
              字符集与金额数字
            </div>
          )}
          <div
            style={{
              fontFamily: familyStack,
              fontSize: isLightbox ? 18 : 13,
              lineHeight: 1.5,
              color: 'rgba(255,255,255,0.84)',
              wordBreak: 'break-word'
            }}
          >
            ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz
          </div>
          <div
            style={{
              fontFamily: familyStack,
              fontSize: isLightbox ? 20 : 14,
              lineHeight: 1.5,
              marginTop: 4,
              color: 'rgba(255,255,255,0.92)',
              wordBreak: 'break-word'
            }}
          >
            0123456789  +$50.00  ¥1,280.00  99.9%  !?@#%&
          </div>
        </div>
      </div>
    </div>
  );
};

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
  const [proxyFallbackTried, setProxyFallbackTried] = useState(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setPlayableURL(toMediaURL(file.path));
    setProxyFallbackTried(false);
    if (file.kind === 'video') {
      const codec = (cached?.codecName ?? '').toLowerCase();
      const hasAlpha = Boolean(cached?.hasAlpha);
      const needsAlphaProxy =
        hasAlpha &&
        (file.fileExtension === 'mov' ||
          codec.includes('prores') ||
          codec.includes('qtrle') ||
          codec.includes('hevc'));
      // Also auto-proxy non-Chromium-native codecs (ProRes, HEVC/H.265, QTRLE, DNxHD, MKV/AVI/TS/FLV) (QA-P3-09)
      const needsCodecProxy =
        !hasAlpha &&
        (codec.includes('prores') ||
          codec.includes('qtrle') ||
          codec.includes('hevc') ||
          codec.includes('h265') ||
          codec.includes('dnxhd') ||
          file.fileExtension === 'mkv' ||
          file.fileExtension === 'avi' ||
          file.fileExtension === 'ts' ||
          file.fileExtension === 'flv');
      if (needsAlphaProxy || needsCodecProxy) {
        setProxyFallbackTried(true);
        void window.dramacut
          .resolvePlayableOverlayProxy(file.path, hasAlpha)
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

  const handleVideoError = () => {
    if (proxyFallbackTried || file.kind !== 'video') return;
    setProxyFallbackTried(true);
    const reqPath = file.path;
    void window.dramacut
      .resolvePlayableOverlayProxy(reqPath, Boolean(cached?.hasAlpha))
      .then((proxyPath) => {
        if (!mountedRef.current || !proxyPath) return;
        const nextUrl = toMediaURL(proxyPath);
        if (nextUrl !== playableURL) {
          setPlayableURL(nextUrl);
        }
      })
      .catch(() => {
        // leave error state as-is
      });
  };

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
          onError={handleVideoError}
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
  const [fontFormatFilter, setFontFormatFilter] = useState<FontFormatFilter>('all');
  const [fontPreviewText, setFontPreviewText] = useState<string>('');
  const [fontPreviewSize, setFontPreviewSize] = useState<number>(24);
  const [editingFontAlias, setEditingFontAlias] = useState<{
    fontId: string;
    draft: string;
  } | null>(null);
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
  const [trashingFolderRelPath, setTrashingFolderRelPath] = useState<string | null>(null);

  // Clear stuck external drop highlight if drag leaves window / is cancelled / Escape pressed (BUG-075)
  useEffect(() => {
    if (!galleryDropHover) return;
    const clear = () => setGalleryDropHover(false);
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
  }, [galleryDropHover]);

  // Modals & Context menu
  const [showTagManager, setShowTagManager] = useState(false);
  const [showBatchTagModal, setShowBatchTagModal] = useState(false);
  const [singleTagTarget, setSingleTagTarget] = useState<LocalMediaFile | null>(null);
  const [renameFileTarget, setRenameFileTarget] = useState<{
    file: LocalMediaFile;
    text: string;
    error: string;
  } | null>(null);
  const [renamingFileSubmitting, setRenamingFileSubmitting] = useState(false);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    file: LocalMediaFile;
  } | null>(null);
  const clampedContextMenu = useClampedMenuPosition(contextMenu, {
    estWidth: 210,
    estHeight: 380
  });
  const [stitchPushPicker, setStitchPushPicker] = useState<{
    x: number;
    y: number;
    files: LocalMediaFile[];
  } | null>(null);

  const currentProject = getCurrentProject(snapshot);
  const currentStitchSlots = currentProject?.stitch.slots ?? [];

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

  // Trigger re-render when cached thumbnails/durations or custom font faces arrive
  const [thumbRevision, setThumbRevision] = useState(0);
  useEffect(() => {
    return subscribeMediaThumbCache(() => setThumbRevision((n) => n + 1));
  }, []);
  const [, setFontLoadRev] = useState(0);
  useEffect(() => {
    return subscribeEffectsFontsLoaded(() => setFontLoadRev((n) => n + 1));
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
  const effectsFonts = snapshot?.effectsFontsSnapshot?.fonts ?? [];
  // Fallback synthesized from effectsFontsSnapshot so HMR / older main snapshots never white-screen or show 0
  const fallbackFontsSnap = useMemo<SectionMediaSnapshot>(() => {
    const ef = snapshot?.effectsFontsSnapshot;
    const fontsRoot = ef?.rootPath || (ml?.rootPath ? `${ml.rootPath}/字体` : '');
    const folderCounts = new Map<string, number>();
    const files: LocalMediaFile[] = effectsFonts.map((f) => {
      const slashIdx = f.id.lastIndexOf('/');
      const relFolder = slashIdx >= 0 ? f.id.slice(0, slashIdx) : '';
      if (relFolder) {
        const parts = relFolder.split('/').filter(Boolean);
        let acc = '';
        for (const part of parts) {
          acc = acc ? `${acc}/${part}` : part;
          folderCounts.set(acc, (folderCounts.get(acc) ?? 0) + 1);
        }
      }
      const folderLabel = relFolder ? relFolder.slice(relFolder.lastIndexOf('/') + 1) : '全部字体';
      return {
        id: f.path,
        path: f.path,
        fileName: f.fileName,
        fileExtension: f.fileExtension,
        kind: 'font',
        folderRelativePath: relFolder,
        folderLabel,
        fileSizeBytes: f.fileSizeBytes,
        modifiedAt: f.modifiedAt
      };
    });
    const folders: LocalMediaFolder[] = [
      { id: 'fonts::', title: '全部字体', relativePath: '', depth: 0, count: files.length },
      ...Array.from(folderCounts.keys())
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }))
        .map((rel) => {
          const parts = rel.split('/').filter(Boolean);
          return {
            id: `fonts::${rel}`,
            title: parts[parts.length - 1] ?? rel,
            relativePath: rel,
            depth: parts.length,
            count: folderCounts.get(rel) ?? 0
          };
        })
    ];
    return {
      section: 'fonts',
      rootPath: fontsRoot,
      rootExists: Boolean(ef?.rootExists),
      folders,
      files
    };
  }, [snapshot?.effectsFontsSnapshot, effectsFonts, ml?.rootPath]);

  const hasMainFontsSection = Boolean(ml?.fonts);
  const fontsSnap = ml?.fonts ?? fallbackFontsSnap;
  const activeSnap =
    section === 'effects' ? ml?.effects : section === 'fonts' ? fontsSnap : ml?.drama;
  const effectsFontByPath = useMemo(() => {
    const map = new Map<string, EffectsFontItem>();
    for (const f of effectsFonts) {
      map.set(f.path, f);
    }
    return map;
  }, [effectsFonts]);

  // Track which fonts are referenced in the active project (layers + subtitle config)
  const usedFontMap = useMemo(() => {
    const map = new Map<string, string[]>();
    const proj = getCurrentProject(snapshot);
    if (!proj) return map;
    for (const layer of proj.effects.layers ?? []) {
      if (layer.kind === 'text' && layer.fontId) {
        const list = map.get(layer.fontId) ?? [];
        list.push(layer.name || '文字图层');
        map.set(layer.fontId, list);
      }
    }
    const subFontId = proj.effects.subtitleConfig?.fontId;
    if (subFontId) {
      const list = map.get(subFontId) ?? [];
      list.push('字幕样式');
      map.set(subFontId, list);
    }
    return map;
  }, [snapshot]);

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
    setEditingFontAlias(null);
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

  // Preload durations/thumbs in background when user sorts by duration, aborting on sort/section change or unmount (BUG-057)
  useEffect(() => {
    if (section !== 'fonts' && sortBy === 'duration' && activeSnap && activeSnap.files.length > 0) {
      const ac = new AbortController();
      void preloadMediaThumbMetaBatch(activeSnap.files, ac.signal);
      return () => ac.abort();
    }
    return undefined;
  }, [section, sortBy, activeSnap]);

  // Enrich active files with resolved tags, cached thumb meta, verified status, and font metadata
  // Only re-enrich on thumbRevision when thumb metadata actually affects active tag filtering or duration sorting (BUG-049)
  const effectiveThumbRev =
    sortBy === 'duration' || (section === 'effects' && selectedTags.length > 0) ? thumbRevision : 0;
  const enrichedEntries = useMemo(() => {
    if (!activeSnap) return [];
    return activeSnap.files.map((file) => {
      const isFont = section === 'fonts' || file.kind === 'font';
      const fontMeta = isFont ? effectsFontByPath.get(file.path) ?? null : null;
      const thumbMeta = isFont ? null : getCachedMediaThumbMeta(file);
      const key = effectsPoolAssetKey(file);
      const tags =
        section === 'effects'
          ? resolveAssetTags(file, poolMeta, { hasAlpha: thumbMeta?.hasAlpha })
          : [];
      const verified = section === 'effects' ? Boolean(poolMeta.verifiedAssets[key]) : false;
      const displayName = fontMeta?.displayName ?? (isFont ? pathStem(file.fileName) : undefined);
      const extraSearchTexts = fontMeta
        ? [fontMeta.displayName, fontMeta.detectedName, fontMeta.id]
        : undefined;
      return {
        file,
        key,
        tags,
        verified,
        thumbMeta,
        fontMeta,
        displayName,
        extraSearchTexts,
        duration: thumbMeta?.duration ?? 0
      };
    });
  }, [activeSnap, section, poolMeta, effectiveThumbRev, effectsFontByPath]);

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
    let filtered = filterMediaEntries(enrichedEntries, {
      query: search,
      selectedFolder,
      searchScope,
      selectedTags: section === 'effects' ? selectedTags : [],
      tagMatchMode,
      kindFilter: section === 'effects' ? kindFilter : 'all'
    });
    if (section === 'fonts' && fontFormatFilter !== 'all') {
      filtered = filtered.filter((e) => {
        const ext = e.file.fileExtension.toLowerCase();
        if (fontFormatFilter === 'woff') return ext === 'woff' || ext === 'woff2';
        return ext === fontFormatFilter;
      });
    }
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
    fontFormatFilter,
    sortBy,
    sortDir
  ]);

  const inspectEntry = useMemo(
    () => enrichedEntries.find((e) => e.file.path === inspectFilePath) ?? null,
    [enrichedEntries, inspectFilePath]
  );

  // Virtualize large media galleries (5,000+ cards - BUG-049) with responsive card aspect-ratio row height
  const estimateGalleryRowHeight = useCallback(
    (colWidth: number) => {
      if (section === 'fonts') return 196;
      if (section === 'effects') return Math.round(colWidth * 0.75 + 84);
      return Math.round((colWidth * 4) / 3 + 68);
    },
    [section]
  );

  const galleryVirtual = useVirtualGrid({
    itemCount: filteredEntries.length,
    minCardWidth: section === 'fonts' ? 236 : section === 'effects' ? 198 : 168,
    gap: 12,
    estimateRowHeight: estimateGalleryRowHeight,
    overscanRows: 3,
    horizontalPadding: 28
  });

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
          ui.confirmDialog ||
          ui.snapshot?.pendingImportConflict ||
          hasBlockingIssue(ui)
      );
      if (hasGlobalModal) return;
      // Check IME composition BEFORE handling Escape so cancelling Chinese pinyin never closes modals/renames (QA-P2-16)
      if (isComposingEvent(e)) return;

      if (e.key === 'Escape') {
        if (editingFontAlias) {
          setEditingFontAlias(null);
          return;
        }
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

      const platform = useStudioStore.getState().snapshot?.platform ?? 'darwin';
      if (isPrimaryMod(e, platform) && !e.altKey && !e.shiftKey && matchPhysicalKey(e, 'KeyK')) {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        setSearchFocused(true);
        return;
      }

      if (isEditableKeyboardTarget(e.target)) return;

      if (e.code === 'Space') {
        if (e.repeat) return;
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
    renameFileTarget,
    editingFontAlias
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
      (section === 'fonts' && fontFormatFilter !== 'all') ||
      selectedFolder
  );

  const switchSection = (next: MediaLibrarySection) => {
    setSection(next);
    setSelectedFolder('');
    setSelectedPaths({});
    setSelectedTags([]);
    setKindFilter('all');
    setFontFormatFilter('all');
    if (next === 'fonts' && sortBy === 'duration') {
      setSortBy('name');
    }
    setDrawerOpen(false);
    setInspectFilePath(null);
    setLightboxPath(null);
    setEditingFontAlias(null);
  };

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

  const ingestPathsForActiveSection = async (paths: string[], targetRelPath: string) => {
    if (paths.length === 0) return;
    if (section === 'fonts' && !hasMainFontsSection) {
      const res = await window.dramacut.importEffectsFonts(paths);
      useStudioStore.getState().setSnapshot(res.snapshot);
      return;
    }
    const res = await window.dramacut.ingestPathsToMediaLibrary(paths, section, targetRelPath);
    useStudioStore.getState().setSnapshot(res.snapshot);
  };

  const handleImportExternal = async (options?: { pickFilesOnly?: boolean }) => {
    try {
      const isFontFiles = section === 'fonts' && Boolean(options?.pickFilesOnly);
      const paths = await window.dramacut.pickFilesOrFolders({
        title: isFontFiles
          ? '选择要导入的字体文件（.ttf / .otf / .woff / .woff2）'
          : `导入文件夹到「${sectionDisplayTitle(section)}」`,
        multiple: true,
        directories: !isFontFiles,
        filters: isFontFiles
          ? [{ name: '字体文件', extensions: ['ttf', 'otf', 'woff', 'woff2'] }]
          : undefined
      });
      await ingestPathsForActiveSection(paths, selectedFolder);
    } catch (err) {
      await reportDirectError(err);
    }
  };

  const handleApplyFontToEffects = async (font: EffectsFontItem | null, file: LocalMediaFile) => {
    const fallbackId = file.folderRelativePath
      ? `${file.folderRelativePath}/${file.fileName}`
      : file.fileName;
    const fontId = font?.id ?? fallbackId;
    const fontLabel = font?.displayName ?? pathStem(file.fileName);
    const snap = await runStudioAction(() =>
      window.dramacut.addEffectsBuiltinLayer('text', {
        textVariant: 'title',
        fontId,
        fontLabel
      })
    );
    if (snap) setActiveModule('effects');
  };

  const handleCommitFontAlias = async (fontId: string, nextAlias: string) => {
    const snap = await runStudioAction(() => window.dramacut.renameEffectsFont(fontId, nextAlias));
    if (snap) setEditingFontAlias(null);
  };

  const handleCreateCategory = async () => {
    const trimmed = newCategoryName.trim();
    if (!trimmed) return;
    if (section === 'fonts' && !hasMainFontsSection) {
      await reportDirectError('主进程尚未更新，请重启应用以启用字体子分类目录管理。');
      return;
    }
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
    if (section === 'fonts' && !hasMainFontsSection) {
      await reportDirectError('主进程尚未更新，请重启应用以启用字体子分类目录管理。');
      return;
    }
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
    const isFont = section === 'fonts' || entry.file.kind === 'font';
    const fontMeta = entry.fontMeta;
    const usedByLabels = fontMeta ? usedFontMap.get(fontMeta.id) ?? [] : [];
    const isEditingAlias = Boolean(fontMeta && editingFontAlias?.fontId === fontMeta.id);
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
            {isFont
              ? isLightbox
                ? '字体详情与名称'
                : '字体预览与详情'
              : isLightbox
                ? '素材详情与标签'
                : '素材预览与标签'}
          </strong>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            {!isLightbox && (
              <button
                className="dc-btn dc-btn-xs"
                title={isFont ? '居中大屏试字 (Space)' : '居中大屏预览 (Space)'}
                onClick={() => setLightboxPath(entry.file.path)}
              >
                <Maximize2 size={11} />
                放大
              </button>
            )}
            <button
              className="dc-btn dc-btn-xs"
              onClick={() => {
                setEditingFontAlias(null);
                if (isLightbox) setLightboxPath(null);
                else setDrawerOpen(false);
              }}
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
          {!isLightbox && !lightboxPath && (
            isFont ? (
              <FontInspectorStage
                file={entry.file}
                font={fontMeta}
                previewText={fontPreviewText}
                isLightbox={false}
              />
            ) : (
              <InspectorMediaPlayer file={entry.file} maxHeight={210} />
            )
          )}

          {/* Title / Display Alias (Font) or File Name + Rename */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {isFont && fontMeta ? (
              isEditingAlias && editingFontAlias ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
                    编辑字体展示名称（保存在 .dramacut-fonts.json，不修改原文件）
                  </div>
                  <input
                    className="dc-input"
                    autoFocus
                    value={editingFontAlias.draft}
                    onChange={(e) =>
                      setEditingFontAlias({ fontId: fontMeta.id, draft: e.target.value })
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                        void handleCommitFontAlias(fontMeta.id, editingFontAlias.draft);
                      } else if (e.key === 'Escape') {
                        e.stopPropagation();
                        setEditingFontAlias(null);
                      }
                    }}
                  />
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                    <button
                      type="button"
                      className="dc-btn dc-btn-xs dc-btn-primary"
                      onClick={() =>
                        void handleCommitFontAlias(fontMeta.id, editingFontAlias.draft)
                      }
                    >
                      保存名称
                    </button>
                    {fontMeta.customName && (
                      <button
                        type="button"
                        className="dc-btn dc-btn-xs"
                        title={`恢复自动识别名称：${fontMeta.detectedName}`}
                        onClick={() => void handleCommitFontAlias(fontMeta.id, '')}
                      >
                        <RotateCcw size={10} />
                        还原
                      </button>
                    )}
                    <button
                      type="button"
                      className="dc-btn dc-btn-xs"
                      onClick={() => setEditingFontAlias(null)}
                    >
                      取消
                    </button>
                  </div>
                </div>
              ) : (
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 6 }}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 13, fontWeight: 700, wordBreak: 'break-word', lineHeight: 1.35 }}>
                      {fontMeta.displayName}
                    </div>
                    <div
                      className="truncate"
                      title={entry.file.fileName}
                      style={{ fontSize: 10.5, color: 'var(--text-tertiary)', marginTop: 2 }}
                    >
                      文件：{entry.file.fileName}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="dc-btn dc-btn-xs"
                    style={{ flexShrink: 0 }}
                    title="修改展示名称（别名）"
                    onClick={() =>
                      setEditingFontAlias({
                        fontId: fontMeta.id,
                        draft: fontMeta.displayName
                      })
                    }
                  >
                    <Pencil size={10} />
                    改名
                  </button>
                </div>
              )
            ) : (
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
            )}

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
                  {isFont ? '字体格式' : entry.file.kind === 'image' ? '画面尺寸' : '时长 / 规格'}
                </div>
                <div className="mono" style={{ marginTop: 1 }}>
                  {isFont
                    ? entry.file.fileExtension.toUpperCase()
                    : entry.file.kind === 'image'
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

            {/* Extra Font Info & Usage Card */}
            {isFont && fontMeta && (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  paddingTop: 8,
                  borderTop: '1px solid var(--border)'
                }}
              >
                <div
                  style={{
                    padding: '6px 8px',
                    borderRadius: 6,
                    background: 'var(--card)',
                    border: '1px solid var(--border)',
                    fontSize: 11,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 3
                  }}
                >
                  <div style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>内嵌识别名称</div>
                  <div style={{ wordBreak: 'break-word' }}>{fontMeta.detectedName}</div>
                </div>

                {usedByLabels.length > 0 && (
                  <div
                    style={{
                      padding: '6px 8px',
                      borderRadius: 6,
                      background: 'color-mix(in srgb, var(--accent) 12%, var(--card))',
                      border: '1px solid color-mix(in srgb, var(--accent) 35%, transparent)',
                      fontSize: 11,
                      color: 'var(--text-primary)'
                    }}
                  >
                    <span style={{ color: 'var(--accent)', fontWeight: 600 }}>
                      当前项目使用中（{usedByLabels.length} 处）：
                    </span>
                    {usedByLabels.join('、')}
                  </div>
                )}

                <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)', lineHeight: 1.45 }}>
                  此字体已自动同步至特效台文字与字幕字体选择器，换机或共享素材库时随「字体」目录便携迁移。
                </div>
              </div>
            )}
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
          ) : section === 'fonts' ? (
            <button
              className="dc-btn dc-btn-primary"
              style={{ flex: 1 }}
              onClick={() => void handleApplyFontToEffects(entry.fontMeta, entry.file)}
            >
              <Type size={13} />
              用此字体加文字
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

          {/* Section Switch (Effects / Drama / Fonts) */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 4 }}>
            {(
              [
                { id: 'effects', label: '特效素材', count: ml.effects.files.length },
                { id: 'drama', label: '剧情素材', count: ml.drama.files.length },
                { id: 'fonts', label: '字体素材', count: fontsSnap.files.length }
              ] as const
            ).map((tab) => {
              const active = section === tab.id;
              return (
                <button
                  key={tab.id}
                  className={`dc-btn dc-btn-xs ${active ? 'dc-btn-primary' : ''}`}
                  style={{
                    flexDirection: 'column',
                    gap: 1,
                    padding: '5px 3px',
                    height: 'auto',
                    lineHeight: 1.2
                  }}
                  onClick={() => switchSection(tab.id)}
                >
                  <span style={{ fontSize: 11, fontWeight: active ? 600 : 500 }}>{tab.label}</span>
                  <span
                    className="mono"
                    style={{
                      fontSize: 10,
                      opacity: active ? 0.9 : 0.6
                    }}
                  >
                    {tab.count}
                  </span>
                </button>
              );
            })}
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
              {section === 'fonts' ? <Type size={13} /> : <FolderOpen size={13} />}
              全部{sectionShortTitle(section)}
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
                        await ingestPathsForActiveSection(paths, folder.relativePath);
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
                      disabled={trashingFolderRelPath !== null}
                      onClick={async (e) => {
                        e.stopPropagation();
                        if (trashingFolderRelPath !== null) return;
                        if (section === 'fonts' && !hasMainFontsSection) {
                          void reportDirectError('主进程尚未更新，请重启应用以启用字体子分类目录管理。');
                          return;
                        }
                        const countHint = folder.count > 0 ? `（含 ${folder.count} 个素材）` : '';
                        const ok = await requestConfirm({
                          title: '移入系统废纸篓',
                          message: `确定将分类目录「${folder.title}」${countHint}移入系统废纸篓吗？`,
                          confirmLabel: '移入废纸篓',
                          danger: true
                        });
                        if (!ok) {
                          return;
                        }
                        setTrashingFolderRelPath(folder.relativePath);
                        try {
                          const snap = await runStudioAction(() =>
                            window.dramacut.trashMediaCategory(section, folder.relativePath)
                          );
                          if (snap && !snap.issue && selectedFolder === folder.relativePath) {
                            setSelectedFolder('');
                          }
                        } finally {
                          setTrashingFolderRelPath(null);
                        }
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
                      : section === 'fonts'
                        ? '搜索字体名、文件名、格式(ttf/otf)、目录、拼音…'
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

              {/* Font Format Filter (Fonts Only) */}
              {section === 'fonts' && (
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
                      ['ttf', 'TTF'],
                      ['otf', 'OTF'],
                      ['woff', 'WOFF']
                    ] as const
                  ).map(([val, lbl]) => (
                    <button
                      key={val}
                      onClick={() => setFontFormatFilter(val)}
                      style={{
                        padding: '3px 8px',
                        borderRadius: 5,
                        fontSize: 11,
                        fontWeight: fontFormatFilter === val ? 600 : 400,
                        background:
                          fontFormatFilter === val
                            ? 'color-mix(in srgb, var(--accent) 18%, transparent)'
                            : 'transparent',
                        color: fontFormatFilter === val ? 'var(--accent)' : 'var(--text-secondary)'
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
                  {section !== 'fonts' && <option value="duration">按时长</option>}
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
              {section === 'fonts' ? (
                <>
                  <button
                    className="dc-btn dc-btn-xs"
                    title="选择包含字体的文件夹递归导入（保留原件）"
                    onClick={() => void handleImportExternal({ pickFilesOnly: false })}
                  >
                    <FolderPlus size={12} />
                    导入文件夹
                  </button>
                  <button
                    className="dc-btn dc-btn-primary dc-btn-xs"
                    title="选择 .ttf / .otf / .woff / .woff2 字体文件导入（保留原件）"
                    onClick={() => void handleImportExternal({ pickFilesOnly: true })}
                  >
                    <Plus size={12} />
                    导入字体
                  </button>
                </>
              ) : (
                <button
                  className="dc-btn dc-btn-primary dc-btn-xs"
                  onClick={() => void handleImportExternal()}
                >
                  <FolderPlus size={12} />
                  导入素材
                </button>
              )}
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

          {/* Row 2 (Fonts): Live Font Specimen Preview Bar */}
          {section === 'fonts' && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                flexWrap: 'wrap'
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1, minWidth: 260 }}>
                <span
                  style={{
                    fontSize: 11,
                    color: 'var(--text-secondary)',
                    fontWeight: 500,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    flexShrink: 0
                  }}
                >
                  <Type size={12} color="var(--accent)" />
                  样字预览
                </span>
                <div style={{ position: 'relative', flex: 1, maxWidth: 320 }}>
                  <input
                    className="dc-input"
                    value={fontPreviewText}
                    onChange={(e) => setFontPreviewText(e.target.value)}
                    placeholder="留空按字体名预览，输入文字可横向对比…"
                    style={{
                      width: '100%',
                      padding: fontPreviewText ? '3px 24px 3px 8px' : '3px 8px',
                      fontSize: 11.5
                    }}
                  />
                  {fontPreviewText && (
                    <button
                      type="button"
                      title="清空样字（恢复按字体名预览）"
                      onClick={() => setFontPreviewText('')}
                      style={{
                        position: 'absolute',
                        right: 5,
                        top: '50%',
                        transform: 'translateY(-50%)',
                        width: 16,
                        height: 16,
                        borderRadius: '50%',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: 'var(--text-tertiary)'
                      }}
                    >
                      <X size={11} />
                    </button>
                  )}
                </div>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                  {FONT_PREVIEW_SAMPLES.map((s) => (
                    <button
                      key={s.label}
                      type="button"
                      className={`dc-btn dc-btn-xs ${fontPreviewText === s.text ? 'dc-btn-primary' : ''}`}
                      style={{ borderRadius: 999, padding: '1px 8px', fontSize: 10.5 }}
                      onClick={() => setFontPreviewText((cur) => (cur === s.text ? '' : s.text))}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>

              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                <span style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>字号</span>
                <input
                  type="range"
                  min={16}
                  max={34}
                  step={2}
                  value={fontPreviewSize}
                  onChange={(e) => setFontPreviewSize(Number(e.target.value))}
                  style={{ width: 82, accentColor: 'var(--accent)', cursor: 'pointer' }}
                />
                <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)', minWidth: 30 }}>
                  {fontPreviewSize}px
                </span>
              </div>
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
                共 <strong style={{ color: 'var(--text-primary)' }}>{filteredEntries.length}</strong>{' '}
                {section === 'fonts' ? '款' : '项'}
                {selectedFolder && (!search.trim() || searchScope === 'folder')
                  ? ` · 目录「${selectedFolder}」`
                  : search.trim() && selectedFolder && searchScope === 'section'
                    ? ` · 已自动搜遍全部${sectionDisplayTitle(section)}`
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
                    setFontFormatFilter('all');
                    setSelectedFolder('');
                  }}
                >
                  清除全部筛选
                </button>
              )}
            </div>
            <span>
              {section === 'fonts'
                ? '单击看详情改名 · 双击或按 Space 大屏试字 · 拖入 .ttf/.otf/.woff/.woff2 自动复制入库'
                : '单击预览打标 · 双击或按 Space 大屏看 · 右键更多操作'}
            </span>
          </div>
        </div>

        {/* GALLERY + DRAWER REGION (Positioned strictly below top toolbar - BUG-077) */}
        <div
          style={{
            flex: 1,
            minHeight: 0,
            position: 'relative',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden'
          }}
        >
        {/* IMMERSIVE COVER GALLERY */}
        <div
          ref={galleryVirtual.containerRef}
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
                await ingestPathsForActiveSection(paths, selectedFolder);
              } catch (err) {
                await reportDirectError(err);
              }
            } else if (files.length > 0) {
              await reportDirectError(
                '未能获取拖入文件的本地路径：请从系统文件管理器直接拖入本地文件或文件夹。'
              );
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
                  ? `没有找到匹配的${section === 'fonts' ? '字体' : '素材'}`
                  : section === 'fonts'
                    ? '当前目录下暂无字体，可拖入 .ttf / .otf / .woff / .woff2 文件或文件夹，或点击右上角「导入字体」'
                    : '当前分类下暂无素材，可拖拽文件进来或点击右上角「导入素材」'}
              </div>
              {hasAnyFilter && (
                <div style={{ display: 'flex', gap: 8 }}>
                  {search.trim() && selectedFolder && searchScope === 'folder' && (
                    <button
                      className="dc-btn dc-btn-primary dc-btn-xs"
                      onClick={() => setSearchScope('section')}
                    >
                      扩大到全部{sectionShortTitle(section)}搜索
                    </button>
                  )}
                  <button
                    className="dc-btn dc-btn-xs"
                    onClick={() => {
                      setSearch('');
                      setSelectedTags([]);
                      setKindFilter('all');
                      setFontFormatFilter('all');
                      setSelectedFolder('');
                    }}
                  >
                    重置全部筛选
                  </button>
                </div>
              )}
              {!hasAnyFilter &&
                section !== 'fonts' &&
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
            <>
            {galleryVirtual.topSpacerPx > 0 && (
              <div style={{ height: galleryVirtual.topSpacerPx }} />
            )}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns:
                  section === 'fonts'
                    ? 'repeat(auto-fill, minmax(236px, 1fr))'
                    : section === 'effects'
                      ? 'repeat(auto-fill, minmax(198px, 1fr))'
                      : 'repeat(auto-fill, minmax(168px, 1fr))',
                gap: 12
              }}
            >
              {filteredEntries
                .slice(galleryVirtual.startIndex, galleryVirtual.endIndex)
                .map((entry, localIdx) => {
                const idx = galleryVirtual.startIndex + localIdx;
                const isChecked = Boolean(selectedPaths[entry.file.path]);
                const isInspecting = inspectFilePath === entry.file.path && drawerOpen;
                const isFont = section === 'fonts' || entry.file.kind === 'font';
                const fontMeta = entry.fontMeta;
                const fontUsedBy = fontMeta ? usedFontMap.get(fontMeta.id) ?? [] : [];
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
                    {/* Adaptive Cover: Font Specimen Stage vs MediaCover */}
                    {isFont ? (
                      <FontSpecimenCover
                        file={entry.file}
                        font={fontMeta}
                        previewText={fontPreviewText}
                        previewSize={fontPreviewSize}
                        usedByLabels={fontUsedBy}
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
                            title="大屏试字 (Space)"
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
                          <button
                            type="button"
                            className="dc-btn dc-btn-primary dc-btn-xs"
                            style={{ width: '100%' }}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleApplyFontToEffects(fontMeta, entry.file);
                            }}
                          >
                            <Type size={11} />
                            用此字体加文字
                          </button>
                        }
                      />
                    ) : (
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
                    )}

                    {/* Card Info Footer */}
                    <div style={{ padding: '8px 9px', display: 'flex', flexDirection: 'column', gap: 5, flex: 1 }}>
                      <div
                        className="truncate"
                        title={isFont && fontMeta ? `${fontMeta.displayName} (${entry.file.fileName})` : entry.file.fileName}
                        style={{ fontSize: 12, fontWeight: 600 }}
                      >
                        <HighlightedText
                          text={isFont && fontMeta ? fontMeta.displayName : entry.file.fileName}
                          query={search}
                        />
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
                          <HighlightedText
                            text={
                              isFont && entry.file.folderRelativePath === ''
                                ? entry.file.fileName
                                : entry.file.folderLabel
                            }
                            query={search}
                          />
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
            {galleryVirtual.bottomSpacerPx > 0 && (
              <div style={{ height: galleryVirtual.bottomSpacerPx }} />
            )}
            </>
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
                <button
                  className="dc-btn dc-btn-primary dc-btn-xs"
                  style={{ borderRadius: 999 }}
                  title={
                    currentProject
                      ? `将选中的视频批量导入当前项目「${currentProject.name}」并进入混剪台`
                      : '将选中的视频批量导入当前项目并进入混剪台'
                  }
                  onClick={async () => {
                    const videoPaths = pickedEntries
                      .filter((e) => e.file.kind === 'video')
                      .map((e) => e.file.path);
                    if (videoPaths.length === 0) return;
                    const snap = await runStudioAction(() =>
                      window.dramacut.addSources(videoPaths)
                    );
                    if (snap) {
                      setSelectedPaths({});
                      setActiveModule('montage');
                    }
                  }}
                >
                  <Sparkles size={11} />
                  导入混剪
                </button>
                <span
                  aria-hidden="true"
                  style={{ width: 1, height: 14, background: 'var(--border)' }}
                />
                <input
                  className="dc-input"
                  style={{ width: 170, padding: '3px 8px', borderRadius: 999 }}
                  placeholder="新项目名（留空自动取剧名）"
                  value={newProjectFromLibName}
                  onChange={(e) => setNewProjectFromLibName(e.target.value)}
                />
                <button
                  className="dc-btn dc-btn-xs"
                  style={{ borderRadius: 999 }}
                  title="以选中的视频新建项目并进入混剪台"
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
                  <Plus size={11} />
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
                if (section === 'fonts' && !hasMainFontsSection) {
                  await reportDirectError('主进程尚未更新，请重启应用以启用字体跨目录移动。');
                  return;
                }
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
        {drawerOpen && inspectEntry && (() => {
          const galleryAvailW = Math.max(320, totalBodyW - resolvedLeftW - 8);
          const responsiveDrawerW = Math.min(
            350,
            Math.max(240, Math.min(Math.round(galleryAvailW * 0.44), galleryAvailW - 210))
          );
          return (
          <aside
            style={{
              position: 'absolute',
              top: 0,
              right: 0,
              bottom: 0,
              width: responsiveDrawerW,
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
          );
        })()}
        </div>
      </div>

      {/* CARD CONTEXT MENU */}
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
          ) : section === 'fonts' ? (
            <>
              <button
                className="dc-context-item"
                onClick={async () => {
                  const target = contextMenu.file;
                  const fontMeta = effectsFontByPath.get(target.path) ?? null;
                  setContextMenu(null);
                  await handleApplyFontToEffects(fontMeta, target);
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Type size={13} color="var(--accent)" />
                  用此字体加文字
                </span>
              </button>
              <button
                className="dc-context-item"
                onClick={() => {
                  const target = contextMenu.file;
                  const fontMeta = effectsFontByPath.get(target.path) ?? null;
                  setContextMenu(null);
                  setInspectFilePath(target.path);
                  setDrawerOpen(true);
                  if (fontMeta) {
                    setEditingFontAlias({ fontId: fontMeta.id, draft: fontMeta.displayName });
                  }
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Edit3 size={13} />
                  修改展示名称…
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
              {section === 'fonts' ? '大屏试字 (Space)' : '大屏预览 (Space)'}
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
        <ModalBackdrop onDismiss={() => setLightboxPath(null)}>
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
                {lightboxEntry.file.kind === 'font' ? (
                  <FontInspectorStage
                    file={lightboxEntry.file}
                    font={lightboxEntry.fontMeta}
                    previewText={fontPreviewText}
                    onChangePreviewText={setFontPreviewText}
                    isLightbox
                  />
                ) : (
                  <InspectorMediaPlayer file={lightboxEntry.file} maxHeight="100%" />
                )}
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
        </ModalBackdrop>
      )}

      {/* RENAME FILE MODAL */}
      {renameFileTarget && (() => {
        const submitFileRename = async () => {
          if (renamingFileSubmitting || !renameFileTarget.text.trim()) return;
          setRenamingFileSubmitting(true);
          const oldPath = renameFileTarget.file.path;
          try {
            const res = await window.dramacut.renameMediaLibraryFile(
              oldPath,
              renameFileTarget.text.trim()
            );
            useStudioStore.getState().setSnapshot(res.snapshot);
            if (inspectFilePath === oldPath) {
              setInspectFilePath(res.newPath);
            }
            if (lightboxPath === oldPath) {
              setLightboxPath(res.newPath);
            }
            setSelectedPaths((prev) => {
              if (!prev[oldPath]) return prev;
              const next = { ...prev };
              delete next[oldPath];
              next[res.newPath] = true;
              return next;
            });
            setRenameFileTarget(null);
          } catch (err) {
            setRenameFileTarget((prev) =>
              prev ? { ...prev, error: formatIPCError(err) || '重命名失败' } : prev
            );
          } finally {
            setRenamingFileSubmitting(false);
          }
        };

        return (
        <ModalBackdrop
          onDismiss={() => {
            if (!renamingFileSubmitting) setRenameFileTarget(null);
          }}
        >
          <div
            className="dc-modal"
            onClick={(e) => e.stopPropagation()}
            style={{ width: 420, padding: 16, gap: 12 }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: 14 }}>重命名素材文件</strong>
              <button
                disabled={renamingFileSubmitting}
                onClick={() => setRenameFileTarget(null)}
              >
                <X size={16} />
              </button>
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
              原文件名：{renameFileTarget.file.fileName}（自动保留扩展名 .{renameFileTarget.file.fileExtension}，并同步更新项目引用与
              {renameFileTarget.file.kind === 'font' ? '字体别名' : '标签'}）
            </div>
            <input
              className="dc-input"
              autoFocus
              maxLength={100}
              disabled={renamingFileSubmitting}
              value={renameFileTarget.text}
              onChange={(e) =>
                setRenameFileTarget({ ...renameFileTarget, text: e.target.value, error: '' })
              }
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  void submitFileRename();
                } else if (e.key === 'Escape' && !renamingFileSubmitting) {
                  setRenameFileTarget(null);
                }
              }}
            />
            {renameFileTarget.error && (
              <div style={{ fontSize: 11.5, color: 'var(--danger)' }}>{renameFileTarget.error}</div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                className="dc-btn"
                disabled={renamingFileSubmitting}
                onClick={() => setRenameFileTarget(null)}
              >
                取消
              </button>
              <button
                className="dc-btn dc-btn-primary"
                disabled={renamingFileSubmitting || !renameFileTarget.text.trim()}
                onClick={() => void submitFileRename()}
              >
                {renamingFileSubmitting ? '重命名中…' : '确认重命名'}
              </button>
            </div>
          </div>
        </ModalBackdrop>
        );
      })()}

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
