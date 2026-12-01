import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isComposingEvent } from '@shared/shortcuts';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  ArchiveRestore,
  ArrowRight,
  Ban,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Coins,
  Columns3,
  Eye,
  EyeOff,
  Film,
  FolderOpen,
  HardDrive,
  LayoutGrid,
  Layers,
  List,
  Loader2,
  Maximize2,
  Pause,
  Pencil,
  Pin,
  PinOff,
  Play,
  Plus,
  RefreshCw,
  Rocket,
  Search,
  Sparkles,
  Star,
  Trash2,
  Volume2,
  VolumeX,
  Wand2,
  X
} from 'lucide-react';
import {
  EXPORT_REVIEW_META,
  type ExportModuleKind,
  type ExportRecord,
  type ExportReviewStatus,
  type LocalMediaFile,
  type Project,
  type QueuedJob,
  type Source
} from '@shared/types';
import {
  clock,
  fileManagerLabel,
  formatFileSize,
  formatShortDate,
  pathBasename,
  resolveIsDark,
  toMediaURL
} from '@shared/theme';
import {
  EXPORT_MODULE_LABELS,
  EXPORT_MODULE_ORDER,
  getExportRecordBatchFolderLabel,
  getProjectExportDirPreview,
  inferExportRecordModule
} from '@shared/export-naming';
import {
  type ExportSortBy,
  type ProjectSortBy,
  type ProjectStatusFilterValue,
  filterAndSortExports,
  filterAndSortProjects,
  formatTokenCount,
  formatUSDCompact,
  getProjectLifecycleStatus,
  groupExportsByBatch,
  normalizeExportReviewStatus,
  summarizeProjectAIUsage,
  summarizeProjectExports
} from '@shared/project-review';
import { projectDuration } from '@shared/montage-engine';
import {
  hasBlockingIssue,
  requestConfirm,
  runStudioAction,
  useStudioStore
} from '../store/useStudioStore';
import { MediaCover, preloadMediaThumbMetaBatch } from './MediaCover';
import { VerticalSplitHandle, loadSplitNum, saveSplitNum } from './SplitHandles';

const SIDEBAR_WIDTH_KEY = 'dramacut.projects.sidebarWidth.v1';
const DEFAULT_SIDEBAR_WIDTH = 292;
const MIN_SIDEBAR_WIDTH = 236;
const MAX_SIDEBAR_WIDTH = 400;

function isTextEditableElement(el: Element | null): boolean {
  if (!el || !(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
  if (el.tagName === 'INPUT') {
    const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
    return !['range', 'checkbox', 'radio', 'color', 'button', 'submit', 'reset', 'file'].includes(
      type
    );
  }
  return false;
}

function fileExtensionOf(filePath: string): string {
  const base = pathBasename(filePath);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : 'mp4';
}

function exportRecordToLocalMediaFile(rec: ExportRecord): LocalMediaFile {
  return {
    id: `export:${rec.id}`,
    path: rec.path,
    fileName: pathBasename(rec.path) || rec.title,
    fileExtension: fileExtensionOf(rec.path),
    kind: 'video',
    folderRelativePath: '',
    folderLabel: getExportRecordBatchFolderLabel(rec.path) || '成片',
    fileSizeBytes: rec.fileSizeBytes || 0,
    modifiedAt: rec.createdAt || 0
  };
}

function sourceToLocalMediaFile(src: Source): LocalMediaFile {
  return {
    id: `source:${src.id}`,
    path: src.path,
    fileName: pathBasename(src.path) || `EP${src.episode}`,
    fileExtension: fileExtensionOf(src.path),
    kind: 'video',
    folderRelativePath: '',
    folderLabel: `EP${src.episode}`,
    fileSizeBytes: Math.round((src.duration || 0) * 1000),
    modifiedAt: 0
  };
}

function getModuleColors(
  mod: ExportModuleKind,
  isDark: boolean
): { bg: string; fg: string } {
  if (mod === 'effects') {
    return isDark
      ? { bg: 'rgba(192, 132, 252, 0.18)', fg: '#D8B4FE' }
      : { bg: 'rgba(147, 51, 234, 0.12)', fg: '#7E22CE' };
  }
  if (mod === 'stitch') {
    return isDark
      ? { bg: 'rgba(251, 146, 60, 0.18)', fg: '#FDBA74' }
      : { bg: 'rgba(234, 88, 12, 0.12)', fg: '#C2410C' };
  }
  return isDark
    ? { bg: 'rgba(56, 222, 194, 0.16)', fg: '#38DEC2' }
    : { bg: 'rgba(13, 148, 135, 0.12)', fg: '#0B7A6F' };
}

function getReviewColors(
  rev: ExportReviewStatus,
  isDark: boolean
): { bg: string; fg: string; solidBg: string } {
  if (rev === 'picked') {
    return isDark
      ? { bg: 'rgba(61, 217, 140, 0.18)', fg: '#4ADE80', solidBg: '#129E59' }
      : { bg: 'rgba(18, 158, 89, 0.13)', fg: '#0E7C45', solidBg: '#129E59' };
  }
  if (rev === 'published') {
    return isDark
      ? { bg: 'rgba(71, 176, 250, 0.18)', fg: '#60A5FA', solidBg: '#1473DB' }
      : { bg: 'rgba(20, 115, 219, 0.13)', fg: '#125BB0', solidBg: '#1473DB' };
  }
  if (rev === 'rejected') {
    return isDark
      ? { bg: 'rgba(148, 163, 184, 0.16)', fg: '#94A3B8', solidBg: '#475569' }
      : { bg: 'rgba(100, 116, 139, 0.14)', fg: '#475569', solidBg: '#475569' };
  }
  return {
    bg: 'var(--card-secondary)',
    fg: 'var(--text-secondary)',
    solidBg: 'rgba(15, 23, 42, 0.72)'
  };
}

function renderReviewIcon(status: ExportReviewStatus, size = 11, filled = false): React.ReactNode {
  if (status === 'picked') return <Star size={size} fill={filled ? 'currentColor' : 'none'} />;
  if (status === 'published') return <Rocket size={size} />;
  if (status === 'rejected') return <Ban size={size} />;
  return <Eye size={size} />;
}

// ============================================================================
// Inline Stitch Slot Picker Button (Single or Batch Send to Stitch)
// ============================================================================

const SendToStitchMenuButton: React.FC<{
  project: Project;
  disabled?: boolean;
  label: string;
  className?: string;
  openUpward?: boolean;
  fullWidth?: boolean;
  onSelectSlot: (slotID: string) => void;
}> = ({
  project,
  disabled,
  label,
  className = 'dc-btn dc-btn-xs',
  openUpward = false,
  fullWidth = false,
  onSelectSlot
}) => {
  const [open, setOpen] = useState(false);
  const hostRef = useRef<HTMLDivElement>(null);
  const slots = project.stitch.slots;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (hostRef.current && !hostRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open]);

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (disabled) return;
    if (slots.length <= 1) {
      if (slots[0]) onSelectSlot(slots[0].id);
      return;
    }
    setOpen((v) => !v);
  };

  return (
    <div
      ref={hostRef}
      style={{
        position: 'relative',
        display: fullWidth ? 'flex' : 'inline-flex',
        width: fullWidth ? '100%' : undefined
      }}
    >
      <button
        type="button"
        className={className}
        style={fullWidth ? { width: '100%' } : undefined}
        disabled={disabled || slots.length === 0}
        onClick={handleClick}
        title={slots.length === 0 ? '该项目拼接台暂无槽位' : '选择目标槽位导入拼接台'}
      >
        <Columns3 size={11} />
        {label}
        {slots.length > 1 && <ChevronDown size={10} />}
      </button>

      {open && slots.length > 1 && (
        <div
          className="dc-context-menu"
          onClick={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            right: 0,
            ...(openUpward ? { bottom: 'calc(100% + 6px)' } : { top: 'calc(100% + 6px)' }),
            minWidth: 196,
            maxHeight: 240,
            overflowY: 'auto',
            zIndex: 1300
          }}
        >
          <div
            style={{
              padding: '4px 8px',
              fontSize: 10.5,
              color: 'var(--text-tertiary)',
              fontWeight: 600
            }}
          >
            导入到拼接槽位
          </div>
          {slots.map((slot, idx) => (
            <button
              key={slot.id}
              type="button"
              className="dc-context-item"
              onClick={() => {
                setOpen(false);
                onSelectSlot(slot.id);
              }}
            >
              <span className="truncate">
                {idx + 1}. {slot.name}
              </span>
              <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
                {slot.items.length}条
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

// ============================================================================
// Right Collapsible 9:16 Review Inspector Drawer
// ============================================================================

const ReviewInspectorDrawer: React.FC<{
  project: Project;
  record: ExportRecord;
  indexInVisible: number;
  visibleTotal: number;
  isDark: boolean;
  platform: string;
  locked: boolean;
  onNavigate: (delta: -1 | 1) => void;
  onClose: () => void;
  onPopout: () => void;
  onSetReview: (status: ExportReviewStatus) => void;
  onSendToEffects: () => void;
  onSendToStitch: (slotID: string) => void;
  onRemove: () => void;
}> = ({
  project,
  record,
  indexInVisible,
  visibleTotal,
  isDark,
  platform,
  locked,
  onNavigate,
  onClose,
  onPopout,
  onSetReview,
  onSendToEffects,
  onSendToStitch,
  onRemove
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(record.duration || 0);
  const [videoError, setVideoError] = useState(false);
  const [videoSrc, setVideoSrc] = useState<string>(() => toMediaURL(record.path));
  const [transcodingProxy, setTranscodingProxy] = useState(false);
  const proxyAttemptedPathRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const exists = record.existsOnDisk !== false;
  const mod = inferExportRecordModule(record);
  const modColors = getModuleColors(mod, isDark);
  const reviewStatus = normalizeExportReviewStatus(record.reviewStatus);
  const batchFolder = getExportRecordBatchFolderLabel(record.path);

  // Reset player state on record switch
  useEffect(() => {
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(record.duration || 0);
    setVideoError(false);
    setTranscodingProxy(false);
    setVideoSrc(toMediaURL(record.path));
    proxyAttemptedPathRef.current = null;
    const v = videoRef.current;
    if (v) {
      v.pause();
      v.currentTime = 0;
      v.playbackRate = playbackRate;
      v.muted = isMuted;
    }
  }, [record.id, record.path, record.duration]);

  useEffect(() => {
    const v = videoRef.current;
    if (v) v.playbackRate = playbackRate;
  }, [playbackRate]);

  useEffect(() => {
    const v = videoRef.current;
    if (v) v.muted = isMuted;
  }, [isMuted]);

  const togglePlay = useCallback(() => {
    if (!exists || videoError) return;
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      void v.play().catch(() => {});
    } else {
      v.pause();
    }
  }, [exists, videoError]);

  // Listen to custom toggle-play event triggered by Space keyboard shortcut
  useEffect(() => {
    const onSpaceToggle = () => togglePlay();
    window.addEventListener('dc-projects-drawer-toggle-play', onSpaceToggle);
    return () => window.removeEventListener('dc-projects-drawer-toggle-play', onSpaceToggle);
  }, [togglePlay]);

  const handleSeek = (nextSec: number) => {
    const v = videoRef.current;
    setCurrentTime(nextSec);
    if (v && Number.isFinite(nextSec)) {
      try {
        v.currentTime = nextSec;
      } catch {
        // ignore seek error before metadata
      }
    }
  };

  const cycleSpeed = () => {
    const speeds = [1, 1.5, 2];
    const next = speeds[(speeds.indexOf(playbackRate) + 1) % speeds.length] ?? 1;
    setPlaybackRate(next);
  };

  const safeDur = Math.max(duration || record.duration || 0.1, 0.1);
  const clampedTime = Math.min(safeDur, Math.max(0, currentTime));

  return (
    <aside className="dc-proj-review-drawer">
      {/* Header */}
      <div
        style={{
          padding: '10px 13px',
          borderBottom: '1px solid var(--border)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexShrink: 0
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <span
            className="dc-badge"
            style={{ background: modColors.bg, color: modColors.fg, fontSize: 10 }}
          >
            {EXPORT_MODULE_LABELS[mod]}
          </span>
          <span className="mono" style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
            {indexInVisible >= 0 ? `${indexInVisible + 1} / ${visibleTotal}` : '审片检视'}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            type="button"
            className="dc-btn dc-btn-xs"
            style={{ padding: '4px 5px' }}
            disabled={visibleTotal <= 1}
            title="上一条 (↑ / ←)"
            onClick={() => onNavigate(-1)}
          >
            <ChevronUp size={13} />
          </button>
          <button
            type="button"
            className="dc-btn dc-btn-xs"
            style={{ padding: '4px 5px' }}
            disabled={visibleTotal <= 1}
            title="下一条 (↓ / →)"
            onClick={() => onNavigate(1)}
          >
            <ChevronDown size={13} />
          </button>
          <button
            type="button"
            className="dc-btn dc-btn-xs"
            style={{ padding: '4px 5px' }}
            disabled={!exists}
            title="弹窗大屏试看"
            onClick={() => {
              // Pause inline review player before opening popout modal to avoid dual audio (BUG-035)
              if (videoRef.current && !videoRef.current.paused) {
                videoRef.current.pause();
              }
              onPopout();
            }}
          >
            <Maximize2 size={12} />
          </button>
          <button
            type="button"
            className="dc-btn dc-btn-xs"
            style={{ padding: '4px 5px' }}
            title="收起审片抽屉 (Esc)"
            onClick={onClose}
          >
            <X size={13} />
          </button>
        </div>
      </div>

      {/* Body */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          padding: '12px 13px 18px',
          display: 'flex',
          flexDirection: 'column',
          gap: 12
        }}
      >
        {/* 9:16 Vertical Video Player Stage */}
        <div
          style={{
            background: 'var(--stage-bg)',
            borderRadius: 10,
            overflow: 'hidden',
            border: '1px solid var(--border)',
            display: 'flex',
            flexDirection: 'column'
          }}
        >
          <div
            onClick={togglePlay}
            style={{
              position: 'relative',
              width: '100%',
              height: 300,
              background: '#05070B',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: exists && !videoError ? 'pointer' : 'default'
            }}
          >
            {exists && !videoError ? (
              <>
                <video
                  ref={videoRef}
                  src={videoSrc}
                  playsInline
                  preload="metadata"
                  onPlay={() => setIsPlaying(true)}
                  onPause={() => setIsPlaying(false)}
                  onEnded={() => setIsPlaying(false)}
                  onLoadedMetadata={(e) => {
                    const d = e.currentTarget.duration;
                    if (Number.isFinite(d) && d > 0) setDuration(d);
                  }}
                  onTimeUpdate={(e) => {
                    setCurrentTime(e.currentTarget.currentTime);
                  }}
                  onError={() => {
                    // Auto-fallback to Chromium-playable H.264 proxy for HEVC/ProRes exports (QA-P3-09)
                    if (proxyAttemptedPathRef.current === record.path) {
                      setTranscodingProxy(false);
                      setVideoError(true);
                      return;
                    }
                    proxyAttemptedPathRef.current = record.path;
                    const targetPath = record.path;
                    setTranscodingProxy(true);
                    void window.dramacut
                      .resolvePlayableOverlayProxy(targetPath, false)
                      .then((proxyPath) => {
                        if (!mountedRef.current || proxyAttemptedPathRef.current !== targetPath) return;
                        setTranscodingProxy(false);
                        const nextUrl = proxyPath ? toMediaURL(proxyPath) : '';
                        if (nextUrl && nextUrl !== videoSrc) {
                          setVideoSrc(nextUrl);
                        } else {
                          setVideoError(true);
                        }
                      })
                      .catch(() => {
                        if (!mountedRef.current || proxyAttemptedPathRef.current !== targetPath) return;
                        setTranscodingProxy(false);
                        setVideoError(true);
                      });
                  }}
                  style={{
                    width: '100%',
                    height: '100%',
                    objectFit: 'contain',
                    display: 'block'
                  }}
                />
                {transcodingProxy && (
                  <div
                    style={{
                      position: 'absolute',
                      bottom: 8,
                      left: '50%',
                      transform: 'translateX(-50%)',
                      padding: '3px 10px',
                      borderRadius: 999,
                      background: 'rgba(15, 23, 42, 0.84)',
                      color: '#F8FAFC',
                      fontSize: 11,
                      pointerEvents: 'none'
                    }}
                  >
                    正在生成兼容预览代理…
                  </div>
                )}
                {!isPlaying && (
                  <div
                    style={{
                      position: 'absolute',
                      inset: 0,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      background: 'rgba(0, 0, 0, 0.22)',
                      pointerEvents: 'none'
                    }}
                  >
                    <div
                      style={{
                        width: 44,
                        height: 44,
                        borderRadius: '50%',
                        background: 'rgba(13, 148, 135, 0.92)',
                        color: '#FFFFFF',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        boxShadow: '0 6px 18px rgba(0, 0, 0, 0.45)'
                      }}
                    >
                      <Play size={18} fill="currentColor" style={{ marginLeft: 2 }} />
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 8,
                  padding: 20,
                  textAlign: 'center',
                  color: '#FCA5A5'
                }}
              >
                <AlertTriangle size={28} />
                <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                  {!exists ? '本地成片文件已移走或删除' : '视频解码预览失败'}
                </div>
                <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.55)' }}>
                  {!exists ? '可点击下方「移除记录」或头部「清理失效」整理库列表' : '请尝试用系统播放器打开检查文件'}
                </div>
              </div>
            )}
          </div>

          {/* Transport Bar */}
          <div
            style={{
              padding: '8px 10px',
              background: '#0B0F17',
              color: '#E2E8F0',
              display: 'flex',
              flexDirection: 'column',
              gap: 6
            }}
          >
            <input
              type="range"
              className="dc-slider"
              min={0}
              max={safeDur}
              step={0.05}
              value={clampedTime}
              disabled={!exists || videoError}
              onChange={(e) => handleSeek(Number(e.target.value))}
              style={{ width: '100%' }}
            />
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button
                  type="button"
                  disabled={!exists || videoError}
                  onClick={togglePlay}
                  title="播放 / 暂停 (Space)"
                  style={{ color: '#FFFFFF', padding: 2 }}
                >
                  {isPlaying ? <Pause size={13} /> : <Play size={13} fill="currentColor" />}
                </button>
                <span className="mono" style={{ fontSize: 11, color: '#CBD5E1' }}>
                  {clock(clampedTime)} / {clock(duration || record.duration)}
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <button
                  type="button"
                  onClick={cycleSpeed}
                  title="切换倍速播放"
                  className="mono"
                  style={{
                    background: 'rgba(255, 255, 255, 0.1)',
                    color: '#E2E8F0',
                    borderRadius: 4,
                    padding: '1px 6px',
                    fontSize: 10.5
                  }}
                >
                  {playbackRate}x
                </button>
                <button
                  type="button"
                  onClick={() => setIsMuted((m) => !m)}
                  title={isMuted ? '取消静音' : '静音'}
                  style={{ color: '#CBD5E1', padding: 2 }}
                >
                  {isMuted ? <VolumeX size={13} /> : <Volume2 size={13} />}
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Title & Batch */}
        <div>
          <div style={{ fontSize: 13, fontWeight: 700, wordBreak: 'break-word', lineHeight: 1.38 }}>
            {record.title}
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 3 }}>
            {batchFolder ? `${batchFolder} · ` : ''}
            {formatShortDate(record.createdAt)}
          </div>
        </div>

        {/* 4-State投放审片结论 */}
        <div
          style={{
            padding: 9,
            borderRadius: 9,
            background: 'var(--panel)',
            border: '1px solid var(--border)',
            display: 'flex',
            flexDirection: 'column',
            gap: 7
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              fontSize: 11
            }}
          >
            <span style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>投放审片结论</span>
            <span className="mono" style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>
              快捷键 1 / 2 / 3 / 0
            </span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5 }}>
            {(['picked', 'published', 'rejected', 'pending'] as ExportReviewStatus[]).map((st) => {
              const meta = EXPORT_REVIEW_META[st];
              const col = getReviewColors(st, isDark);
              const active = reviewStatus === st;
              return (
                <button
                  key={st}
                  type="button"
                  disabled={locked}
                  onClick={() => onSetReview(st)}
                  style={{
                    padding: '6px 8px',
                    borderRadius: 7,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    fontSize: 11.5,
                    fontWeight: active ? 700 : 500,
                    border: active ? `1px solid ${col.fg}` : '1px solid var(--border)',
                    background: active ? col.bg : 'var(--card)',
                    color: active ? col.fg : 'var(--text-primary)',
                    transition: 'all 0.12s ease'
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    {renderReviewIcon(st, 12, active && st === 'picked')}
                    {meta.label}
                  </span>
                  <span className="mono" style={{ fontSize: 10, opacity: 0.65 }}>
                    {meta.shortcutKey}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Downstream Actions */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
          <button
            type="button"
            className="dc-btn dc-btn-primary"
            disabled={!exists || locked}
            onClick={onSendToEffects}
          >
            <Wand2 size={12} />
            送去加特效
          </button>
          <SendToStitchMenuButton
            project={project}
            disabled={!exists || locked}
            label="送去拼接台"
            className="dc-btn dc-btn-soft"
            fullWidth
            onSelectSlot={onSendToStitch}
          />
          <button
            type="button"
            className="dc-btn"
            disabled={!exists}
            onClick={() =>
              void window.dramacut.openInFileManager(record.path, true).catch(() => {})
            }
          >
            <FolderOpen size={12} />
            在{fileManagerLabel(platform)}显示
          </button>
          <button
            type="button"
            className="dc-btn dc-btn-danger"
            disabled={locked}
            onClick={onRemove}
          >
            <Trash2 size={12} />
            移除记录
          </button>
        </div>

        {/* Spec Metadata Panel */}
        <div
          style={{
            padding: '9px 10px',
            borderRadius: 8,
            background: 'var(--panel)',
            border: '1px solid var(--border)',
            display: 'flex',
            flexDirection: 'column',
            gap: 5,
            fontSize: 11
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ color: 'var(--text-tertiary)' }}>画幅 / 时长</span>
            <span className="mono">
              {record.width}×{record.height} · {clock(record.duration)}
            </span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ color: 'var(--text-tertiary)' }}>文件体积</span>
            <span className="mono">{formatFileSize(record.fileSizeBytes)}</span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ color: 'var(--text-tertiary)' }}>来源标签</span>
            <span className="truncate" style={{ maxWidth: 190 }} title={record.styleLabel}>
              {record.styleLabel || EXPORT_MODULE_LABELS[mod]}
            </span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ color: 'var(--text-tertiary)' }}>磁盘健康</span>
            <span
              style={{
                color: exists ? 'var(--success)' : 'var(--danger)',
                fontWeight: 600
              }}
            >
              {exists ? '● 正常存在' : '● 已移走或删除'}
            </span>
          </div>
          <div
            className="mono"
            title={record.path}
            style={{
              marginTop: 3,
              paddingTop: 5,
              borderTop: '1px solid var(--border)',
              fontSize: 10,
              color: 'var(--text-tertiary)',
              wordBreak: 'break-all',
              userSelect: 'text'
            }}
          >
            {record.path}
          </div>
        </div>
      </div>
    </aside>
  );
};

// ============================================================================
// Main View: 方案 A · 双栏审片台 (MyProjectsView)
// ============================================================================

export const MyProjectsView: React.FC = () => {
  const snapshot = useStudioStore((s) => s.snapshot);
  const liveJobProgress = useStudioStore((s) => s.liveJobProgress);
  const systemPrefersDark = useStudioStore((s) => s.systemPrefersDark);
  const setActiveModule = useStudioStore((s) => s.setActiveModule);
  const setShowNewProjectModal = useStudioStore((s) => s.setShowNewProjectModal);
  const setRenameProjectTarget = useStudioStore((s) => s.setRenameProjectTarget);
  const setExportPlayerRecord = useStudioStore((s) => s.setExportPlayerRecord);

  // Resizable Left Project Sidebar width (with responsive cap for 1100x680 + latestRef for dragEnd - BUG-074)
  const [sidebarWidth, setSidebarWidth] = useState<number>(() =>
    Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, loadSplitNum(SIDEBAR_WIDTH_KEY, DEFAULT_SIDEBAR_WIDTH)))
  );
  const [winWidth, setWinWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1360
  );
  const dragStartWidthRef = useRef(sidebarWidth);
  const latestSidebarWidthRef = useRef(sidebarWidth);

  useEffect(() => {
    const onResize = () => setWinWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Decoupled Browsing Project ID (clicking in sidebar does NOT disturb TopBar active workspace project)
  const projects = snapshot?.library.projects ?? [];
  const currentWorkspaceProj = projects[snapshot?.library.current ?? 0] ?? projects[0] ?? null;
  const [browsingProjectID, setBrowsingProjectID] = useState<string>(
    () => currentWorkspaceProj?.id ?? ''
  );
  const prevProjectCountRef = useRef<number>(projects.length);

  // Project Sidebar Filters
  const [projStatusFilter, setProjStatusFilter] = useState<ProjectStatusFilterValue>('all');
  const [projSearch, setProjSearch] = useState('');
  const [projSort, setProjSort] = useState<ProjectSortBy>('updated');
  const [showArchived, setShowArchived] = useState(false);

  // Export Gallery Filters & State
  const [expModuleFilter, setExpModuleFilter] = useState<'all' | ExportModuleKind>('all');
  const [expReviewFilter, setExpReviewFilter] = useState<'all' | ExportReviewStatus>('all');
  const [actionBusy, setActionBusy] = useState(false);
  const [retryBusy, setRetryBusy] = useState(false);
  const [hideRejected, setHideRejected] = useState(false);
  const [groupByBatch, setGroupByBatch] = useState(true);
  const [collapsedBatches, setCollapsedBatches] = useState<Record<string, boolean>>({});
  const [expViewMode, setExpViewMode] = useState<'grid' | 'list'>('grid');
  const [expSearch, setExpSearch] = useState('');
  const [expSort, setExpSort] = useState<ExportSortBy>('newest');
  const [selectedExportIDs, setSelectedExportIDs] = useState<Set<string>>(() => new Set());
  const [reviewingExportID, setReviewingExportID] = useState<string | null>(null);

  const queue = snapshot?.taskQueue ?? [];
  const locked = snapshot?.locked ?? false;
  const platform = snapshot?.platform ?? 'darwin';
  const exportRoot =
    snapshot?.displaySettings.exportFolderPath || snapshot?.defaultExportFolderPath || '';
  const appearance = snapshot?.displaySettings.appearance ?? '黑夜模式';
  const isDark = resolveIsDark(appearance, systemPrefersDark);

  // Keep browsingProjectID valid; auto-focus newly created project
  useEffect(() => {
    if (projects.length === 0) return;
    if (projects.length > prevProjectCountRef.current && currentWorkspaceProj) {
      setBrowsingProjectID(currentWorkspaceProj.id);
      setSelectedExportIDs(new Set());
      setReviewingExportID(null);
    } else if (!projects.some((p) => p.id === browsingProjectID)) {
      setBrowsingProjectID(currentWorkspaceProj?.id ?? projects[0].id);
      setSelectedExportIDs(new Set());
      setReviewingExportID(null);
    }
    prevProjectCountRef.current = projects.length;
  }, [projects, browsingProjectID, currentWorkspaceProj]);

  const browsingProject = useMemo(
    () => projects.find((p) => p.id === browsingProjectID) ?? currentWorkspaceProj ?? projects[0] ?? null,
    [projects, browsingProjectID, currentWorkspaceProj]
  );

  // Global stats across all projects
  const globalStats = useMemo(() => {
    let totalCost = 0;
    let totalTokens = 0;
    let totalExports = 0;
    let processingCount = 0;
    let failedCount = 0;
    for (const p of projects) {
      const u = summarizeProjectAIUsage(p);
      totalCost += u.totalCost;
      totalTokens += u.totalTokens;
      if (!p.archived) {
        totalExports += p.exports.length;
        const st = getProjectLifecycleStatus(p, queue);
        if (st === 'processing') processingCount += 1;
        if (st === 'failed') failedCount += 1;
      }
    }
    return { totalCost, totalTokens, totalExports, processingCount, failedCount };
  }, [projects, queue]);

  const activeProjectsList = useMemo(
    () =>
      filterAndSortProjects({
        projects,
        queue,
        archived: false,
        statusFilter: projStatusFilter,
        search: projSearch,
        sortBy: projSort
      }),
    [projects, queue, projStatusFilter, projSearch, projSort]
  );

  const archivedProjectsList = useMemo(
    () =>
      filterAndSortProjects({
        projects,
        queue,
        archived: true,
        statusFilter: projStatusFilter,
        search: projSearch,
        sortBy: projSort
      }),
    [projects, queue, projStatusFilter, projSearch, projSort]
  );

  const browsingAI = useMemo(
    () => (browsingProject ? summarizeProjectAIUsage(browsingProject) : null),
    [browsingProject]
  );

  const browsingExportsSummary = useMemo(
    () => (browsingProject ? summarizeProjectExports(browsingProject) : null),
    [browsingProject]
  );

  const browsingJobs = useMemo(
    () => (browsingProject ? queue.filter((j) => j.projectID === browsingProject.id) : []),
    [browsingProject, queue]
  );

  const visibleExports = useMemo(() => {
    if (!browsingProject) return [];
    return filterAndSortExports({
      exports: browsingProject.exports,
      moduleFilter: expModuleFilter,
      reviewFilter: expReviewFilter,
      hideRejected,
      search: expSearch,
      sortBy: expSort
    });
  }, [browsingProject, expModuleFilter, expReviewFilter, hideRejected, expSearch, expSort]);

  const batchGroups = useMemo(
    () => groupExportsByBatch(visibleExports, groupByBatch),
    [visibleExports, groupByBatch]
  );

  const reviewingRecord = useMemo(() => {
    if (!browsingProject || !reviewingExportID) return null;
    return browsingProject.exports.find((r) => r.id === reviewingExportID) ?? null;
  }, [browsingProject, reviewingExportID]);

  const reviewingIndex = useMemo(() => {
    if (!reviewingRecord) return -1;
    return visibleExports.findIndex((r) => r.id === reviewingRecord.id);
  }, [reviewingRecord, visibleExports]);

  // Prune stale selections if exports change
  useEffect(() => {
    if (!browsingProject) return;
    const validIDs = new Set(browsingProject.exports.map((e) => e.id));
    setSelectedExportIDs((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (validIDs.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
    if (reviewingExportID && !validIDs.has(reviewingExportID)) {
      setReviewingExportID(null);
    }
  }, [browsingProject, reviewingExportID]);

  // Preload thumbnails for visible exports & sidebar project covers
  useEffect(() => {
    const files: LocalMediaFile[] = [];
    for (const rec of visibleExports.slice(0, 36)) {
      if (rec.existsOnDisk !== false && rec.path) {
        files.push(exportRecordToLocalMediaFile(rec));
      }
    }
    for (const p of activeProjectsList.slice(0, 20)) {
      const firstExp = p.exports.find((e) => e.existsOnDisk !== false && e.path);
      if (firstExp) {
        files.push(exportRecordToLocalMediaFile(firstExp));
      } else if (p.sources[0]?.path) {
        files.push(sourceToLocalMediaFile(p.sources[0]));
      }
    }
    if (files.length > 0) {
      const ac = new AbortController();
      void preloadMediaThumbMetaBatch(files, ac.signal);
      return () => ac.abort();
    }
    return undefined;
  }, [visibleExports, activeProjectsList]);

  const selectBrowsingProject = useCallback(
    (proj: Project) => {
      setBrowsingProjectID(proj.id);
      setSelectedExportIDs(new Set());
      setExpModuleFilter('all');
      setExpReviewFilter('all');
      setHideRejected(false);
      setExpSearch('');
      const firstVisible = proj.exports.find((e) => e.existsOnDisk !== false) ?? proj.exports[0];
      setReviewingExportID((prev) => (prev ? firstVisible?.id ?? null : null));
    },
    []
  );

  const launchProjectModule = useCallback(
    async (projectID: string, targetModule: 'montage' | 'effects' | 'stitch') => {
      if (actionBusy) return;
      setActionBusy(true);
      try {
        const snap = await runStudioAction(() => window.dramacut.selectProjectByID(projectID));
        const activeProjID = snap ? snap.library.projects[snap.library.current]?.id : null;
        if (snap && !snap.issue && !snap.locked && activeProjID === projectID) {
          setActiveModule(targetModule);
        }
      } finally {
        setActionBusy(false);
      }
    },
    [actionBusy, setActiveModule]
  );

  const handleSetReviewStatus = useCallback(
    async (exportIDs: string[], status: ExportReviewStatus) => {
      if (!browsingProject || exportIDs.length === 0) return;
      await runStudioAction(() =>
        window.dramacut.setExportRecordsReviewStatus(browsingProject.id, exportIDs, status)
      );
    },
    [browsingProject]
  );

  const handleRemoveExports = useCallback(
    async (exportIDs: string[]) => {
      if (!browsingProject || exportIDs.length === 0) return;
      await runStudioAction(() =>
        window.dramacut.removeExportRecords(browsingProject.id, exportIDs)
      );
      setSelectedExportIDs((prev) => {
        const next = new Set(prev);
        for (const id of exportIDs) next.delete(id);
        return next;
      });
    },
    [browsingProject]
  );

  const handleSendToEffects = useCallback(
    async (records: ExportRecord[]) => {
      if (!browsingProject || records.length === 0 || actionBusy) return;
      setActionBusy(true);
      try {
        const snap = await runStudioAction(() =>
          window.dramacut.sendExportRecordsToEffects(records, browsingProject.id)
        );
        if (snap && !snap.issue && !snap.locked) {
          setSelectedExportIDs(new Set());
          setActiveModule('effects');
        }
      } finally {
        setActionBusy(false);
      }
    },
    [actionBusy, browsingProject, setActiveModule]
  );

  const handleSendToStitch = useCallback(
    async (records: ExportRecord[], slotID?: string | null) => {
      if (!browsingProject || records.length === 0 || actionBusy) return;
      setActionBusy(true);
      try {
        const snap = await runStudioAction(() =>
          window.dramacut.sendExportRecordsToStitch(records, browsingProject.id, slotID)
        );
        if (snap && !snap.issue && !snap.locked) {
          setSelectedExportIDs(new Set());
          setActiveModule('stitch');
        }
      } finally {
        setActionBusy(false);
      }
    },
    [actionBusy, browsingProject, setActiveModule]
  );

  const navigateReview = useCallback(
    (delta: -1 | 1) => {
      if (visibleExports.length === 0) return;
      const idx = visibleExports.findIndex((r) => r.id === reviewingExportID);
      const nextIdx =
        idx < 0
          ? 0
          : (idx + delta + visibleExports.length) % visibleExports.length;
      const next = visibleExports[nextIdx];
      if (next) setReviewingExportID(next.id);
    },
    [visibleExports, reviewingExportID]
  );

  // Keyboard shortcuts when Review Drawer is open (↑↓←→ navigate, 1/2/3/0 review status, Space play/pause, Esc close)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isComposingEvent(e)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTextEditableElement(document.activeElement)) return;
      const activeEl = document.activeElement as HTMLElement | null;
      const isRangeFocused =
        activeEl?.tagName === 'INPUT' &&
        ((activeEl as HTMLInputElement).type || '').toLowerCase() === 'range';
      const ui = useStudioStore.getState();
      if (
        ui.activeModule !== 'projects' ||
        ui.showSettingsModal ||
        ui.showNewProjectModal ||
        ui.showAnalysisModal ||
        ui.renameProjectTarget ||
        ui.exportPlayerRecord ||
        ui.confirmDialog ||
        ui.snapshot?.pendingImportConflict ||
        hasBlockingIssue(ui)
      ) {
        return;
      }

      if (e.key === 'Escape') {
        if (reviewingExportID) {
          e.preventDefault();
          setReviewingExportID(null);
        } else if (selectedExportIDs.size > 0) {
          e.preventDefault();
          setSelectedExportIDs(new Set());
        }
        return;
      }

      if (!reviewingRecord) return;

      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        if (isRangeFocused) return;
        e.preventDefault();
        navigateReview(1);
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        if (isRangeFocused) return;
        e.preventDefault();
        navigateReview(-1);
      } else if (e.key === ' ') {
        if (e.repeat) return;
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('dc-projects-drawer-toggle-play'));
      } else if (e.key === '1' || e.key === '2' || e.key === '3' || e.key === '0') {
        if (e.repeat || ui.snapshot?.locked) return;
        e.preventDefault();
        const map: Record<string, ExportReviewStatus> = {
          '1': 'picked',
          '2': 'published',
          '3': 'rejected',
          '0': 'pending'
        };
        void handleSetReviewStatus([reviewingRecord.id], map[e.key]);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [reviewingExportID, reviewingRecord, selectedExportIDs.size, navigateReview, handleSetReviewStatus]);

  if (!snapshot || !browsingProject || !browsingAI || !browsingExportsSummary) return null;

  const isBrowsingWorkspace = browsingProject.id === currentWorkspaceProj?.id;
  const browsingStatus = getProjectLifecycleStatus(browsingProject, queue);
  const analyzedSourcesCount = browsingProject.sources.filter(
    (s) => s.highlights != null && !s.error
  ).length;
  const totalHighlights = browsingProject.sources.reduce(
    (sum, s) => sum + (s.highlights?.length ?? 0),
    0
  );
  const stitchReadySlots = browsingProject.stitch.slots.filter((sl) =>
    sl.items.some((i) => i.enabled)
  ).length;
  const effectsLayersCount = browsingProject.effects.layers?.length ?? 0;
  const effectsItemsCount = browsingProject.effects.items.length;

  const selectedVisibleExports = visibleExports.filter((r) => selectedExportIDs.has(r.id));
  const selectedExistingExports = selectedVisibleExports.filter((r) => r.existsOnDisk !== false);

  const activePhasesByJobID =
    liveJobProgress?.activePhasesByJobID ?? snapshot.activePhasesByJobID ?? {};
  const globalActivePhase = liveJobProgress
    ? liveJobProgress.activeJobPhase
    : snapshot.activeJobPhase ?? '';

  const renderSidebarProjectItem = (proj: Project, dimmed = false) => {
    const isSelected = proj.id === browsingProject.id;
    const isWs = proj.id === currentWorkspaceProj?.id;
    const st = getProjectLifecycleStatus(proj, queue);
    const expSum = summarizeProjectExports(proj);
    const aiSum = summarizeProjectAIUsage(proj);
    const firstValidExp = proj.exports.find((e) => e.existsOnDisk !== false && e.path);
    const coverFile = firstValidExp
      ? exportRecordToLocalMediaFile(firstValidExp)
      : proj.sources[0]?.path
        ? sourceToLocalMediaFile(proj.sources[0])
        : null;
    const projJob = queue.find((j) => j.projectID === proj.id);

    return (
      <div
        key={proj.id}
        role="button"
        tabIndex={0}
        className="dc-proj-side-item"
        data-selected={isSelected ? 'true' : 'false'}
        style={{ opacity: dimmed ? 0.72 : 1 }}
        onClick={() => selectBrowsingProject(proj)}
        onDoubleClick={() => void launchProjectModule(proj.id, 'montage')}
        onKeyDown={(e) => {
          if (e.key === 'Enter') selectBrowsingProject(proj);
        }}
        title={`${proj.name}（单击审片，双击进入混剪台）`}
      >
        {/* Mini 9:16 Drama Poster */}
        <div
          style={{
            width: 34,
            height: 50,
            borderRadius: 5,
            overflow: 'hidden',
            flexShrink: 0,
            background: 'var(--card-secondary)',
            border: '1px solid var(--border)',
            position: 'relative'
          }}
        >
          {coverFile ? (
            <MediaCover
              file={coverFile}
              aspectRatio="9 / 14"
              fit="cover"
              enableHoverPlay={false}
              compact
              showDurationBadge={false}
              hideFallbackLabel
            />
          ) : (
            <div
              style={{
                width: '100%',
                height: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'var(--text-tertiary)'
              }}
            >
              <Film size={13} />
            </div>
          )}
          {proj.pinned && (
            <span
              style={{
                position: 'absolute',
                top: 2,
                left: 2,
                width: 13,
                height: 13,
                borderRadius: 3,
                background: 'var(--accent)',
                color: 'var(--accent-contrast)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                zIndex: 3
              }}
            >
              <Pin size={8} />
            </span>
          )}
        </div>

        {/* Metadata */}
        <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 3 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <span
              className="truncate"
              style={{
                fontSize: 12,
                fontWeight: isSelected ? 700 : 600,
                color: 'var(--text-primary)'
              }}
            >
              {proj.name}
            </span>
            {isWs && (
              <span
                title="当前工作台打开的项目"
                style={{ color: 'var(--accent)', fontSize: 11, flexShrink: 0 }}
              >
                ✦
              </span>
            )}
          </div>

          <div
            className="mono"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 5,
              fontSize: 10.5,
              color: 'var(--text-tertiary)'
            }}
          >
            <span>{proj.sources.length}集</span>
            <span>·</span>
            <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>
              {expSum.totalCount}成片
            </span>
            {expSum.reviewCounts.picked > 0 && (
              <span style={{ color: getReviewColors('picked', isDark).fg, fontWeight: 600 }}>
                ★{expSum.reviewCounts.picked}
              </span>
            )}
            {expSum.missingCount > 0 && (
              <span
                style={{ color: 'var(--danger)', fontWeight: 600 }}
                title={`${expSum.missingCount} 条成品文件在磁盘缺失`}
              >
                ⚠{expSum.missingCount}
              </span>
            )}
          </div>

          {st === 'processing' ? (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 4,
                fontSize: 10,
                color: 'var(--processing)',
                fontWeight: 600
              }}
            >
              <Loader2 size={10} className="dc-spin" style={{ flexShrink: 0 }} />
              <span className="truncate">{projJob?.title || '后台处理中…'}</span>
            </div>
          ) : st === 'failed' ? (
            <div
              className="truncate"
              style={{ fontSize: 10, color: 'var(--danger)', fontWeight: 600 }}
            >
              ● {proj.lastFailedStage || '处理'}失败
            </div>
          ) : (
            <div
              className="mono"
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                fontSize: 10,
                color: 'var(--text-tertiary)'
              }}
            >
              <span>{aiSum.totalCost > 0 ? formatUSDCompact(aiSum.totalCost) : '—'}</span>
              <span>{formatShortDate(proj.updatedAt).slice(5)}</span>
            </div>
          )}
        </div>
      </div>
    );
  };

  const drawerAllowance = reviewingExportID
    ? Math.max(264, Math.min(348, Math.round(winWidth * 0.28)))
    : 0;
  const maxResponsiveSidebarW = Math.max(
    MIN_SIDEBAR_WIDTH,
    Math.min(MAX_SIDEBAR_WIDTH, winWidth - 68 - 8 - drawerAllowance - 380)
  );
  const effectiveSidebarWidth = Math.max(
    MIN_SIDEBAR_WIDTH,
    Math.min(sidebarWidth, maxResponsiveSidebarW)
  );
  const newProjectBlocked =
    locked || Boolean(snapshot?.importPhase) || Boolean(snapshot?.pendingImportConflict);

  return (
    <div
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        display: 'flex',
        background: 'var(--window-bg)',
        overflow: 'hidden'
      }}
    >
      {/* ================================================================= */}
      {/* Left Resizable Project Navigation Rail                            */}
      {/* ================================================================= */}
      <aside
        style={{
          width: effectiveSidebarWidth,
          flexShrink: 0,
          background: 'var(--surface)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden'
        }}
      >
        {/* Sidebar Header + Global AI Telemetry */}
        <div
          style={{
            padding: '11px 12px 9px',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            flexShrink: 0
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 13.5, fontWeight: 700, lineHeight: 1.2 }}>剧目项目库</div>
              <div
                className="mono truncate"
                title={`全部 ${projects.length} 个项目累计 AI 消耗：$${globalStats.totalCost.toFixed(4)}（约 ¥${(globalStats.totalCost * 7.2).toFixed(2)}），共 ${globalStats.totalTokens.toLocaleString()} tokens`}
                style={{ fontSize: 10.5, color: 'var(--text-tertiary)', marginTop: 2 }}
              >
                累计 AI {formatUSDCompact(globalStats.totalCost)} (≈¥
                {(globalStats.totalCost * 7.2).toFixed(2)}) · {globalStats.totalExports} 成品
              </div>
            </div>
            <button
              type="button"
              className="dc-btn dc-btn-primary dc-btn-xs"
              disabled={newProjectBlocked}
              onClick={() => setShowNewProjectModal(true)}
            >
              <Plus size={11} />
              新建
            </button>
          </div>

          <div style={{ position: 'relative' }}>
            <Search
              size={12}
              style={{
                position: 'absolute',
                left: 9,
                top: 7,
                color: 'var(--text-tertiary)',
                pointerEvents: 'none'
              }}
            />
            <input
              className="dc-input"
              style={{ padding: '4px 8px 4px 26px', fontSize: 11.5 }}
              placeholder="搜索剧目名称…"
              value={projSearch}
              onChange={(e) => setProjSearch(e.target.value)}
            />
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 4
            }}
          >
            <div style={{ display: 'flex', gap: 3, flexWrap: 'wrap' }}>
              {(
                [
                  { id: 'all', label: '全部' },
                  {
                    id: 'processing',
                    label:
                      globalStats.processingCount > 0
                        ? `处理中 ${globalStats.processingCount}`
                        : '处理中'
                  },
                  {
                    id: 'failed',
                    label:
                      globalStats.failedCount > 0 ? `失败 ${globalStats.failedCount}` : '失败'
                  },
                  { id: 'completed', label: '已完成' }
                ] as Array<{ id: ProjectStatusFilterValue; label: string }>
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  className={`dc-btn dc-btn-xs ${projStatusFilter === f.id ? 'dc-btn-soft' : ''}`}
                  style={{ padding: '2px 6px', fontSize: 10.5 }}
                  onClick={() => setProjStatusFilter(f.id)}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <select
              className="dc-select"
              value={projSort}
              onChange={(e) => setProjSort(e.target.value as ProjectSortBy)}
              style={{ padding: '2px 4px', fontSize: 10.5 }}
              title="剧目排序方式"
            >
              <option value="updated">最近</option>
              <option value="exports">成品多</option>
              <option value="cost">花费高</option>
              <option value="name">名称</option>
            </select>
          </div>
        </div>

        {/* Scrollable Project List */}
        <div
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            padding: 8,
            display: 'flex',
            flexDirection: 'column',
            gap: 4
          }}
        >
          {activeProjectsList.length === 0 ? (
            <div
              style={{
                padding: '24px 10px',
                textAlign: 'center',
                fontSize: 11.5,
                color: 'var(--text-tertiary)'
              }}
            >
              没有匹配的活跃项目
            </div>
          ) : (
            activeProjectsList.map((proj) => renderSidebarProjectItem(proj, false))
          )}

          {archivedProjectsList.length > 0 && (
            <div
              style={{
                marginTop: 8,
                paddingTop: 8,
                borderTop: '1px solid var(--border)',
                display: 'flex',
                flexDirection: 'column',
                gap: 4
              }}
            >
              <button
                type="button"
                onClick={() => setShowArchived((v) => !v)}
                style={{
                  width: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '4px 6px',
                  fontSize: 11,
                  color: 'var(--text-tertiary)'
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <Archive size={12} />
                  已归档剧目 ({archivedProjectsList.length})
                </span>
                {showArchived ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              </button>
              {showArchived &&
                archivedProjectsList.map((proj) => renderSidebarProjectItem(proj, true))}
            </div>
          )}
        </div>
      </aside>

      {/* Draggable Split Handle */}
      <VerticalSplitHandle
        onDragStart={() => {
          dragStartWidthRef.current = effectiveSidebarWidth;
          latestSidebarWidthRef.current = effectiveSidebarWidth;
        }}
        onDragTotal={(dx) => {
          const next = Math.max(
            MIN_SIDEBAR_WIDTH,
            Math.min(maxResponsiveSidebarW, dragStartWidthRef.current + dx)
          );
          latestSidebarWidthRef.current = next;
          setSidebarWidth(next);
        }}
        onDragEnd={() => saveSplitNum(SIDEBAR_WIDTH_KEY, latestSidebarWidthRef.current)}
        onReset={() => {
          latestSidebarWidthRef.current = DEFAULT_SIDEBAR_WIDTH;
          setSidebarWidth(DEFAULT_SIDEBAR_WIDTH);
          saveSplitNum(SIDEBAR_WIDTH_KEY, DEFAULT_SIDEBAR_WIDTH);
        }}
      />

      {/* ================================================================= */}
      {/* Right Main Area: Command Header + Export Gallery + Review Drawer  */}
      {/* ================================================================= */}
      <div
        style={{
          flex: 1,
          minWidth: 0,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden'
        }}
      >
        {/* Project Command Header */}
        <div
          style={{
            padding: '12px 16px',
            background: 'var(--surface)',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            flexShrink: 0
          }}
        >
          {/* Row 1: Title, Decoupled Workspace State, Status & Project Actions */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
              <h2
                className="truncate"
                style={{ margin: 0, fontSize: 15.5, fontWeight: 700, letterSpacing: -0.1 }}
              >
                {browsingProject.name}
              </h2>

              {isBrowsingWorkspace ? (
                <span
                  className="dc-badge"
                  style={{
                    background: 'color-mix(in srgb, var(--accent) 16%, transparent)',
                    color: 'var(--accent)',
                    border: '1px solid color-mix(in srgb, var(--accent) 34%, transparent)'
                  }}
                >
                  ✦ 当前工作台
                </span>
              ) : (
                <button
                  type="button"
                  className="dc-btn dc-btn-xs"
                  onClick={() =>
                    void runStudioAction(() =>
                      window.dramacut.selectProjectByID(browsingProject.id)
                    )
                  }
                  title="将顶部栏当前工作台切换到此项目"
                >
                  设为当前工作台
                </button>
              )}

              {browsingStatus === 'processing' && (
                <span
                  className="dc-badge"
                  style={{
                    background: 'color-mix(in srgb, var(--processing) 16%, transparent)',
                    color: 'var(--processing)'
                  }}
                >
                  <Loader2 size={11} className="dc-spin" />
                  处理中 ({browsingJobs.length})
                </span>
              )}
              {browsingStatus === 'failed' && (
                <span
                  className="dc-badge"
                  style={{
                    background: 'color-mix(in srgb, var(--danger) 16%, transparent)',
                    color: 'var(--danger)'
                  }}
                >
                  <AlertCircle size={11} />
                  失败 ({browsingProject.lastFailedStage || '未知阶段'})
                </span>
              )}
              {browsingStatus === 'completed' && (
                <span
                  className="dc-badge"
                  style={{
                    background: 'color-mix(in srgb, var(--success) 16%, transparent)',
                    color: 'var(--success)'
                  }}
                >
                  <CheckCircle2 size={11} />
                  已完成
                </span>
              )}
              {browsingStatus === 'draft' && (
                <span
                  className="dc-badge"
                  style={{ background: 'var(--card-secondary)', color: 'var(--text-tertiary)' }}
                >
                  草稿
                </span>
              )}
              {browsingProject.archived && (
                <span
                  className="dc-badge"
                  style={{ background: 'var(--card-secondary)', color: 'var(--text-tertiary)' }}
                >
                  已归档
                </span>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
              {!browsingProject.archived && (
                <button
                  type="button"
                  className={`dc-btn dc-btn-xs ${browsingProject.pinned ? 'dc-btn-soft' : ''}`}
                  disabled={locked}
                  onClick={() =>
                    void runStudioAction(() =>
                      window.dramacut.updateProjectMeta(browsingProject.id, {
                        pinned: !browsingProject.pinned
                      })
                    )
                  }
                >
                  {browsingProject.pinned ? <PinOff size={11} /> : <Pin size={11} />}
                  {browsingProject.pinned ? '取消置顶' : '置顶'}
                </button>
              )}

              {exportRoot && (
                <button
                  type="button"
                  className="dc-btn dc-btn-xs"
                  title={`打开项目导出目录：${getProjectExportDirPreview(exportRoot, browsingProject.name)}`}
                  onClick={() =>
                    void window.dramacut
                      .openInFileManager(
                        getProjectExportDirPreview(exportRoot, browsingProject.name),
                        false
                      )
                      .catch(() => {})
                  }
                >
                  <FolderOpen size={11} />
                  成品目录
                </button>
              )}

              <button
                type="button"
                className="dc-btn dc-btn-xs"
                title="重命名项目"
                onClick={() =>
                  setRenameProjectTarget({ id: browsingProject.id, name: browsingProject.name })
                }
              >
                <Pencil size={11} />
              </button>

              <button
                type="button"
                className="dc-btn dc-btn-xs"
                disabled={locked}
                title={browsingProject.archived ? '从归档恢复' : '归档此项目'}
                onClick={() =>
                  void runStudioAction(() =>
                    window.dramacut.updateProjectMeta(browsingProject.id, {
                      archived: !browsingProject.archived
                    })
                  )
                }
              >
                {browsingProject.archived ? <ArchiveRestore size={11} /> : <Archive size={11} />}
              </button>

              {projects.length > 1 && (
                <button
                  type="button"
                  className="dc-btn dc-btn-xs dc-btn-danger"
                  disabled={locked || browsingJobs.length > 0}
                  title={
                    browsingJobs.length > 0
                      ? '该项目有后台任务进行中，暂不可删除'
                      : '删除项目记录（保留磁盘成品文件）'
                  }
                  onClick={async () => {
                    const ok = await requestConfirm({
                      title: '删除项目',
                      message: `确定删除项目「${browsingProject.name}」吗？`,
                      detail: '删除后项目剪辑与分析记录将不可恢复（已导出的磁盘成片文件会被保留）。',
                      confirmLabel: '确认删除',
                      danger: true
                    });
                    if (ok) {
                      void runStudioAction(() => window.dramacut.deleteProject(browsingProject.id));
                    }
                  }}
                >
                  <Trash2 size={11} />
                </button>
              )}
            </div>
          </div>

          {/* Row 2: 3-Stage Pipeline Direct Launchers + AI Budget + Disk Health */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap'
            }}
          >
            {/* 3-Stage Pipeline Stepper */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="dc-proj-pipe-step"
                onClick={() => void launchProjectModule(browsingProject.id, 'montage')}
                title="切换至该项目并打开混剪台"
              >
                <span
                  style={{
                    width: 18,
                    height: 18,
                    borderRadius: 5,
                    background: getModuleColors('montage', isDark).bg,
                    color: getModuleColors('montage', isDark).fg,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center'
                  }}
                >
                  <Sparkles size={11} />
                </span>
                <span style={{ fontWeight: 600 }}>混剪台</span>
                <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                  {analyzedSourcesCount}/{browsingProject.sources.length}集 · {totalHighlights}高光 ·{' '}
                  {browsingProject.clips.length}段
                  {browsingProject.clips.length > 0
                    ? ` (${clock(projectDuration(browsingProject.clips))})`
                    : ''}
                </span>
              </button>

              <ArrowRight size={12} style={{ color: 'var(--text-tertiary)', flexShrink: 0 }} />

              <button
                type="button"
                className="dc-proj-pipe-step"
                onClick={() => void launchProjectModule(browsingProject.id, 'effects')}
                title="切换至该项目并打开特效台"
              >
                <span
                  style={{
                    width: 18,
                    height: 18,
                    borderRadius: 5,
                    background: getModuleColors('effects', isDark).bg,
                    color: getModuleColors('effects', isDark).fg,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center'
                  }}
                >
                  <Wand2 size={11} />
                </span>
                <span style={{ fontWeight: 600 }}>特效台</span>
                <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                  {effectsLayersCount > 0 || effectsItemsCount > 0
                    ? `${effectsLayersCount}层轨 · ${effectsItemsCount}视频${
                        browsingProject.effects.activeTemplateName
                          ? ` · ${browsingProject.effects.activeTemplateName}`
                          : ''
                      }`
                    : '去加特效'}
                </span>
              </button>

              <ArrowRight size={12} style={{ color: 'var(--text-tertiary)', flexShrink: 0 }} />

              <button
                type="button"
                className="dc-proj-pipe-step"
                onClick={() => void launchProjectModule(browsingProject.id, 'stitch')}
                title="切换至该项目并打开拼接台"
              >
                <span
                  style={{
                    width: 18,
                    height: 18,
                    borderRadius: 5,
                    background: getModuleColors('stitch', isDark).bg,
                    color: getModuleColors('stitch', isDark).fg,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center'
                  }}
                >
                  <Columns3 size={11} />
                </span>
                <span style={{ fontWeight: 600 }}>拼接台</span>
                <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                  {browsingProject.stitch.combinations.length > 0 || stitchReadySlots > 0
                    ? `${stitchReadySlots}/${browsingProject.stitch.slots.length}槽 · ${browsingProject.stitch.combinations.length}组合`
                    : '去拼接组合'}
                </span>
              </button>
            </div>

            {/* Right Telemetry: AI Budget Gauge + Disk Occupancy & Health */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
              {/* AI Budget */}
              <div
                style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 138 }}
                title={`语音转写 $${browsingAI.voiceCost.toFixed(4)} + 视觉/编导/翻译 $${browsingAI.aiCost.toFixed(4)}\n输入 ${browsingAI.inputTokens.toLocaleString()} / 输出 ${browsingAI.outputTokens.toLocaleString()} tokens（预算上限 $${browsingAI.budget.toFixed(2)}）`}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    fontSize: 11
                  }}
                >
                  <span
                    style={{
                      color: 'var(--text-secondary)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 3
                    }}
                  >
                    <Coins size={11} />
                    AI 花费
                  </span>
                  <span
                    className="mono"
                    style={{
                      fontWeight: 700,
                      color: browsingAI.isNearBudget ? 'var(--warning)' : 'var(--text-primary)'
                    }}
                  >
                    {formatUSDCompact(browsingAI.totalCost)}
                    {browsingAI.budget > 0 && (
                      <span style={{ fontWeight: 400, color: 'var(--text-tertiary)' }}>
                        {' '}
                        / ${browsingAI.budget.toFixed(2)}
                      </span>
                    )}
                  </span>
                </div>
                <div
                  style={{
                    height: 4,
                    borderRadius: 999,
                    background: 'var(--card-secondary)',
                    overflow: 'hidden'
                  }}
                >
                  <div
                    style={{
                      width: `${browsingAI.budgetPercent}%`,
                      height: '100%',
                      borderRadius: 999,
                      background: browsingAI.isNearBudget ? 'var(--warning)' : 'var(--accent)',
                      transition: 'width 0.2s ease'
                    }}
                  />
                </div>
                <div
                  className="mono"
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    fontSize: 10,
                    color: 'var(--text-tertiary)'
                  }}
                >
                  <span>
                    ≈¥{(browsingAI.totalCost * 7.2).toFixed(2)}
                    {browsingAI.totalTokens > 0
                      ? ` · ${formatTokenCount(browsingAI.totalTokens)} tok`
                      : ''}
                  </span>
                  <span
                    style={{
                      color: browsingAI.isNearBudget ? 'var(--warning)' : 'var(--text-tertiary)',
                      fontWeight: browsingAI.isNearBudget ? 700 : 400
                    }}
                  >
                    {browsingAI.budgetPercent}%{browsingAI.isNearBudget ? ' 逼近上限' : ''}
                  </span>
                </div>
              </div>

              <div style={{ width: 1, height: 28, background: 'var(--border)' }} />

              {/* Disk Occupancy & File Health */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11 }}>
                  <HardDrive size={11} style={{ color: 'var(--text-secondary)' }} />
                  <span style={{ color: 'var(--text-secondary)' }}>成品占用</span>
                  <span className="mono" style={{ fontWeight: 700 }}>
                    {formatFileSize(browsingExportsSummary.diskBytes)}
                  </span>
                  <span style={{ color: 'var(--text-tertiary)' }}>
                    ({browsingExportsSummary.totalCount} 条)
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 10.5 }}>
                  <span style={{ color: getReviewColors('picked', isDark).fg, fontWeight: 600 }}>
                    ★ 精选 {browsingExportsSummary.reviewCounts.picked}
                  </span>
                  <span style={{ color: getReviewColors('published', isDark).fg, fontWeight: 600 }}>
                    已投 {browsingExportsSummary.reviewCounts.published}
                  </span>
                  {browsingExportsSummary.missingCount > 0 ? (
                    <button
                      type="button"
                      className="dc-btn dc-btn-xs dc-btn-danger"
                      disabled={locked}
                      style={{ padding: '1px 6px', fontSize: 10 }}
                      onClick={() =>
                        void runStudioAction(() =>
                          window.dramacut.cleanMissingExportRecords(browsingProject.id)
                        )
                      }
                    >
                      <AlertTriangle size={10} />
                      清理 {browsingExportsSummary.missingCount} 条失效
                    </button>
                  ) : (
                    <span style={{ color: 'var(--success)' }}>文件完整</span>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Row 3A: Live Task Queue Banner */}
          {browsingJobs.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {browsingJobs.map((job: QueuedJob) => {
                const isStopping = job.status === 'stopping';
                const jobPhase =
                  activePhasesByJobID[job.id] ||
                  (job.status === 'running' ? globalActivePhase : '') ||
                  (isStopping ? '正在停止…' : '排队等待中');
                const laneLabel =
                  job.lane === 'ai' ? 'AI 通道' : job.lane === 'render' ? '导出通道' : null;
                return (
                  <div
                    key={job.id}
                    style={{
                      padding: '7px 11px',
                      borderRadius: 8,
                      background: isStopping
                        ? 'color-mix(in srgb, var(--danger) 10%, transparent)'
                        : 'color-mix(in srgb, var(--processing) 12%, transparent)',
                      border: isStopping
                        ? '1px solid color-mix(in srgb, var(--danger) 32%, transparent)'
                        : '1px solid color-mix(in srgb, var(--processing) 32%, transparent)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        minWidth: 0,
                        flex: 1
                      }}
                    >
                      <Loader2
                        size={13}
                        className="dc-spin"
                        style={{
                          color: isStopping ? 'var(--danger)' : 'var(--processing)',
                          flexShrink: 0
                        }}
                      />
                      {laneLabel && (
                        <span
                          className="dc-badge"
                          style={{
                            fontSize: 10,
                            padding: '1px 6px',
                            background: 'var(--surface)',
                            color: isStopping ? 'var(--danger)' : 'var(--processing)'
                          }}
                        >
                          {laneLabel}
                        </span>
                      )}
                      <strong
                        className="truncate"
                        style={{
                          fontSize: 11.5,
                          color: isStopping ? 'var(--danger)' : 'var(--processing)'
                        }}
                      >
                        {job.title}
                      </strong>
                      <span
                        className="truncate"
                        style={{ fontSize: 11, color: 'var(--text-secondary)' }}
                      >
                        {jobPhase}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="dc-btn dc-btn-xs dc-btn-danger"
                      disabled={isStopping}
                      onClick={() => void runStudioAction(() => window.dramacut.cancelJob(job.id))}
                    >
                      {isStopping ? '停止中…' : '取消'}
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {/* Row 3B: Failure Error Banner with Smart Retry */}
          {browsingProject.lastError && (
            <div
              style={{
                padding: '7px 11px',
                borderRadius: 8,
                background: 'color-mix(in srgb, var(--danger) 11%, transparent)',
                border: '1px solid color-mix(in srgb, var(--danger) 32%, transparent)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  minWidth: 0,
                  color: 'var(--danger)',
                  fontSize: 11.5
                }}
              >
                <AlertCircle size={14} style={{ flexShrink: 0 }} />
                <span className="truncate" title={browsingProject.lastError}>
                  <strong>{browsingProject.lastFailedStage || '处理'}失败：</strong>
                  {browsingProject.lastError}
                </span>
              </div>
              <button
                type="button"
                className="dc-btn dc-btn-xs"
                disabled={retryBusy}
                style={{
                  background: 'var(--danger)',
                  borderColor: 'var(--danger)',
                  color: '#FFFFFF',
                  fontWeight: 600,
                  flexShrink: 0
                }}
                onClick={async () => {
                  if (retryBusy) return;
                  setRetryBusy(true);
                  try {
                    await runStudioAction(() => window.dramacut.retryProject(browsingProject.id));
                  } finally {
                    setRetryBusy(false);
                  }
                }}
              >
                <RefreshCw size={11} />
                一键智能重试
              </button>
            </div>
          )}
        </div>

        {/* Lower Split: Export Gallery + Collapsible Right Review Drawer */}
        <div style={{ flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' }}>
          {/* Export Gallery Column */}
          <div
            style={{
              flex: 1,
              minWidth: 0,
              minHeight: 0,
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden'
            }}
          >
            {/* Export Filter & View Toolbar */}
            <div
              style={{
                padding: '8px 16px',
                background: 'var(--panel)',
                borderBottom: '1px solid var(--border)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                flexWrap: 'wrap',
                flexShrink: 0
              }}
            >
              {/* Left: Module Segmented + 4-State Review Chips */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <div className="dc-fx-seg">
                  <button
                    type="button"
                    className={`dc-fx-seg-btn ${expModuleFilter === 'all' ? 'active' : ''}`}
                    onClick={() => setExpModuleFilter('all')}
                  >
                    全部 {browsingExportsSummary.totalCount}
                  </button>
                  {EXPORT_MODULE_ORDER.map((mod) => (
                    <button
                      key={mod}
                      type="button"
                      className={`dc-fx-seg-btn ${expModuleFilter === mod ? 'active' : ''}`}
                      disabled={
                        browsingExportsSummary.moduleCounts[mod] === 0 && expModuleFilter !== mod
                      }
                      onClick={() => setExpModuleFilter(mod)}
                    >
                      {EXPORT_MODULE_LABELS[mod]} {browsingExportsSummary.moduleCounts[mod]}
                    </button>
                  ))}
                </div>

                <div style={{ width: 1, height: 16, background: 'var(--border)' }} />

                <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                  {(
                    [
                      { id: 'all', label: '全状态' },
                      {
                        id: 'picked',
                        label: `★ 精选可投 ${browsingExportsSummary.reviewCounts.picked}`
                      },
                      {
                        id: 'published',
                        label: `已投放 ${browsingExportsSummary.reviewCounts.published}`
                      },
                      {
                        id: 'pending',
                        label: `待审 ${browsingExportsSummary.reviewCounts.pending}`
                      },
                      {
                        id: 'rejected',
                        label: `淘汰 ${browsingExportsSummary.reviewCounts.rejected}`
                      }
                    ] as Array<{ id: 'all' | ExportReviewStatus; label: string }>
                  ).map((item) => {
                    const active = expReviewFilter === item.id;
                    const colors =
                      item.id === 'all' ? null : getReviewColors(item.id, isDark);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setExpReviewFilter(item.id)}
                        style={{
                          padding: '3px 8px',
                          borderRadius: 999,
                          fontSize: 11,
                          fontWeight: active ? 700 : 500,
                          border: active
                            ? `1px solid ${colors ? colors.fg : 'var(--accent)'}`
                            : '1px solid var(--border)',
                          background: active
                            ? colors
                              ? colors.bg
                              : 'color-mix(in srgb, var(--accent) 14%, transparent)'
                            : 'var(--card)',
                          color: active
                            ? colors
                              ? colors.fg
                              : 'var(--accent)'
                            : 'var(--text-secondary)'
                        }}
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Right: Search, Hide Rejected, Batch Group, Sort, Grid/List */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <div style={{ position: 'relative', width: 152 }}>
                  <Search
                    size={12}
                    style={{
                      position: 'absolute',
                      left: 8,
                      top: 6,
                      color: 'var(--text-tertiary)',
                      pointerEvents: 'none'
                    }}
                  />
                  <input
                    className="dc-input"
                    style={{ padding: '3.5px 8px 3.5px 25px', fontSize: 11.5 }}
                    placeholder="搜文件名 / 批次…"
                    value={expSearch}
                    onChange={(e) => setExpSearch(e.target.value)}
                  />
                </div>

                <button
                  type="button"
                  className={`dc-btn dc-btn-xs ${hideRejected ? 'dc-btn-soft' : ''}`}
                  onClick={() => setHideRejected((v) => !v)}
                  title="隐藏已淘汰的成片"
                >
                  {hideRejected ? <EyeOff size={11} /> : <Eye size={11} />}
                  {hideRejected ? '已藏淘汰' : '藏淘汰'}
                </button>

                <button
                  type="button"
                  className={`dc-btn dc-btn-xs ${groupByBatch ? 'dc-btn-soft' : ''}`}
                  onClick={() => setGroupByBatch((v) => !v)}
                  title="按导出批次目录分组折叠"
                >
                  <Layers size={11} />
                  按批次
                </button>

                <select
                  className="dc-select"
                  value={expSort}
                  onChange={(e) => setExpSort(e.target.value as ExportSortBy)}
                  style={{ padding: '3px 6px', fontSize: 11 }}
                >
                  <option value="newest">最新导出</option>
                  <option value="review">按审片优先级</option>
                  <option value="duration">按时长</option>
                  <option value="size">按文件体积</option>
                </select>

                <div className="dc-fx-seg">
                  <button
                    type="button"
                    className={`dc-fx-seg-btn ${expViewMode === 'grid' ? 'active' : ''}`}
                    style={{ padding: '3px 7px' }}
                    title="9:16 封面画廊"
                    onClick={() => setExpViewMode('grid')}
                  >
                    <LayoutGrid size={12} />
                  </button>
                  <button
                    type="button"
                    className={`dc-fx-seg-btn ${expViewMode === 'list' ? 'active' : ''}`}
                    style={{ padding: '3px 7px' }}
                    title="高密度明细列表"
                    onClick={() => setExpViewMode('list')}
                  >
                    <List size={12} />
                  </button>
                </div>
              </div>
            </div>

            {/* Scrollable Gallery Canvas */}
            <div
              style={{
                flex: 1,
                minHeight: 0,
                overflowY: 'auto',
                padding: '14px 16px 24px',
                display: 'flex',
                flexDirection: 'column',
                gap: 14,
                position: 'relative'
              }}
            >
              {browsingProject.exports.length === 0 ? (
                <div
                  style={{
                    margin: 'auto',
                    textAlign: 'center',
                    padding: '36px 24px',
                    maxWidth: 400
                  }}
                >
                  <div
                    style={{
                      width: 52,
                      height: 52,
                      margin: '0 auto 12px',
                      borderRadius: 14,
                      background: 'color-mix(in srgb, var(--accent) 14%, transparent)',
                      color: 'var(--accent)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center'
                    }}
                  >
                    <Film size={24} />
                  </div>
                  <div style={{ fontSize: 14.5, fontWeight: 700, marginBottom: 6 }}>
                    该项目还没有导出成片
                  </div>
                  <div
                    style={{
                      fontSize: 12,
                      color: 'var(--text-secondary)',
                      lineHeight: 1.6,
                      marginBottom: 16
                    }}
                  >
                    已导入 {browsingProject.sources.length} 集原片，可以先去混剪台用 AI 抓取高光并导出，或直接到特效台 / 拼接台批量生成投流成片。
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'center', gap: 8 }}>
                    <button
                      type="button"
                      className="dc-btn dc-btn-primary"
                      onClick={() => void launchProjectModule(browsingProject.id, 'montage')}
                    >
                      <Sparkles size={13} />
                      打开混剪台
                    </button>
                    <button
                      type="button"
                      className="dc-btn"
                      onClick={() => void launchProjectModule(browsingProject.id, 'effects')}
                    >
                      <Wand2 size={13} />
                      去特效台
                    </button>
                    <button
                      type="button"
                      className="dc-btn"
                      onClick={() => void launchProjectModule(browsingProject.id, 'stitch')}
                    >
                      <Columns3 size={13} />
                      去拼接台
                    </button>
                  </div>
                </div>
              ) : visibleExports.length === 0 ? (
                <div
                  style={{
                    margin: 'auto',
                    textAlign: 'center',
                    padding: '36px 24px',
                    color: 'var(--text-secondary)'
                  }}
                >
                  <div style={{ fontSize: 13.5, fontWeight: 600, marginBottom: 8 }}>
                    当前筛选条件下暂无匹配成片
                  </div>
                  <button
                    type="button"
                    className="dc-btn dc-btn-xs dc-btn-soft"
                    onClick={() => {
                      setExpModuleFilter('all');
                      setExpReviewFilter('all');
                      setHideRejected(false);
                      setExpSearch('');
                    }}
                  >
                    重置全部筛选
                  </button>
                </div>
              ) : (
                batchGroups.map((group) => {
                  const isCollapsed = groupByBatch && Boolean(collapsedBatches[group.key]);
                  const modColors = group.module ? getModuleColors(group.module, isDark) : null;
                  const batchAllSelected =
                    group.items.length > 0 &&
                    group.items.every((item) => selectedExportIDs.has(item.id));

                  return (
                    <section
                      key={group.key}
                      style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
                    >
                      {groupByBatch && (
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 10,
                            padding: '6px 10px',
                            borderRadius: 8,
                            background: 'var(--surface)',
                            border: '1px solid var(--border)'
                          }}
                        >
                          <button
                            type="button"
                            onClick={() =>
                              setCollapsedBatches((prev) => ({
                                ...prev,
                                [group.key]: !prev[group.key]
                              }))
                            }
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 7,
                              minWidth: 0,
                              flex: 1,
                              textAlign: 'left'
                            }}
                          >
                            <span style={{ color: 'var(--text-tertiary)', display: 'inline-flex' }}>
                              {isCollapsed ? (
                                <ChevronRight size={14} />
                              ) : (
                                <ChevronDown size={14} />
                              )}
                            </span>
                            {group.module && modColors && (
                              <span
                                className="dc-badge"
                                style={{
                                  background: modColors.bg,
                                  color: modColors.fg,
                                  fontSize: 10.5
                                }}
                              >
                                {EXPORT_MODULE_LABELS[group.module]}
                              </span>
                            )}
                            <strong className="truncate" style={{ fontSize: 12.5 }}>
                              {group.folderLabel}
                            </strong>
                            <span
                              className="mono"
                              style={{ fontSize: 11, color: 'var(--text-tertiary)', flexShrink: 0 }}
                            >
                              {group.items.length} 条 · {formatFileSize(group.diskBytes)}
                            </span>
                            {group.pickedCount > 0 && (
                              <span
                                className="dc-badge"
                                style={{
                                  background: getReviewColors('picked', isDark).bg,
                                  color: getReviewColors('picked', isDark).fg,
                                  fontSize: 10
                                }}
                              >
                                ★ 精选 {group.pickedCount}
                              </span>
                            )}
                            {group.missingCount > 0 && (
                              <span
                                className="dc-badge"
                                style={{
                                  background: 'color-mix(in srgb, var(--danger) 14%, transparent)',
                                  color: 'var(--danger)',
                                  fontSize: 10
                                }}
                              >
                                缺失 {group.missingCount}
                              </span>
                            )}
                          </button>

                          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                            <button
                              type="button"
                              className={`dc-btn dc-btn-xs ${batchAllSelected ? 'dc-btn-soft' : ''}`}
                              onClick={() => {
                                setSelectedExportIDs((prev) => {
                                  const next = new Set(prev);
                                  for (const item of group.items) {
                                    if (batchAllSelected) next.delete(item.id);
                                    else next.add(item.id);
                                  }
                                  return next;
                                });
                              }}
                            >
                              {batchAllSelected ? '取消全选' : '全选本批'}
                            </button>
                            {group.folderPath && (
                              <button
                                type="button"
                                className="dc-btn dc-btn-xs"
                                title={`打开批次目录：${group.folderPath}`}
                                onClick={() =>
                                  void window.dramacut
                                    .openInFileManager(group.folderPath, false)
                                    .catch(() => {})
                                }
                              >
                                <FolderOpen size={11} />
                                目录
                              </button>
                            )}
                          </div>
                        </div>
                      )}

                      {!isCollapsed &&
                        (expViewMode === 'grid' ? (
                          <div
                            style={{
                              display: 'grid',
                              gridTemplateColumns: 'repeat(auto-fill, minmax(154px, 1fr))',
                              gap: 11
                            }}
                          >
                            {group.items.map((rec) => {
                              const mod = inferExportRecordModule(rec);
                              const rev = normalizeExportReviewStatus(rec.reviewStatus);
                              const revCol = getReviewColors(rev, isDark);
                              const isSelected = selectedExportIDs.has(rec.id);
                              const isActive = reviewingExportID === rec.id;
                              const exists = rec.existsOnDisk !== false;
                              const mediaFile = exportRecordToLocalMediaFile(rec);

                              return (
                                <div
                                  key={rec.id}
                                  className="dc-proj-exp-card"
                                  data-active={isActive ? 'true' : 'false'}
                                  data-selected={isSelected ? 'true' : 'false'}
                                  data-missing={!exists ? 'true' : 'false'}
                                  data-rejected={rev === 'rejected' ? 'true' : 'false'}
                                  onClick={() => setReviewingExportID(rec.id)}
                                >
                                  <div style={{ position: 'relative' }}>
                                    {exists ? (
                                      <MediaCover
                                        file={mediaFile}
                                        aspectRatio="9 / 14"
                                        fit="cover"
                                        enableHoverPlay
                                        compact
                                        topLeftSlot={
                                          <button
                                            type="button"
                                            title="勾选批量操作"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              setSelectedExportIDs((prev) => {
                                                const next = new Set(prev);
                                                if (next.has(rec.id)) next.delete(rec.id);
                                                else next.add(rec.id);
                                                return next;
                                              });
                                            }}
                                            style={{
                                              width: 20,
                                              height: 20,
                                              borderRadius: 5,
                                              border: isSelected
                                                ? '1.5px solid var(--accent)'
                                                : '1.5px solid rgba(255,255,255,0.8)',
                                              background: isSelected
                                                ? 'var(--accent)'
                                                : 'rgba(15, 23, 42, 0.6)',
                                              color: isSelected
                                                ? 'var(--accent-contrast)'
                                                : '#FFFFFF',
                                              display: 'flex',
                                              alignItems: 'center',
                                              justifyContent: 'center'
                                            }}
                                          >
                                            {isSelected && <Check size={12} strokeWidth={2.8} />}
                                          </button>
                                        }
                                        bottomActionSlot={
                                          <div
                                            style={{
                                              display: 'flex',
                                              alignItems: 'center',
                                              justifyContent: 'space-between',
                                              gap: 4
                                            }}
                                            onClick={(e) => e.stopPropagation()}
                                          >
                                            <div style={{ display: 'flex', gap: 3 }}>
                                              {(
                                                [
                                                  { st: 'picked', title: '标为精选可投 (1)' },
                                                  { st: 'published', title: '标为已投放 (2)' },
                                                  { st: 'rejected', title: '标为淘汰 (3)' }
                                                ] as Array<{
                                                  st: ExportReviewStatus;
                                                  title: string;
                                                }>
                                              ).map((btn) => {
                                                const activeBtn = rev === btn.st;
                                                const btnCol = getReviewColors(btn.st, isDark);
                                                return (
                                                  <button
                                                    key={btn.st}
                                                    type="button"
                                                    disabled={locked}
                                                    title={btn.title}
                                                    onClick={() =>
                                                      void handleSetReviewStatus(
                                                        [rec.id],
                                                        activeBtn ? 'pending' : btn.st
                                                      )
                                                    }
                                                    style={{
                                                      width: 24,
                                                      height: 24,
                                                      borderRadius: 6,
                                                      background: activeBtn
                                                        ? btnCol.solidBg
                                                        : 'rgba(15, 23, 42, 0.78)',
                                                      color: '#FFFFFF',
                                                      display: 'flex',
                                                      alignItems: 'center',
                                                      justifyContent: 'center'
                                                    }}
                                                  >
                                                    {renderReviewIcon(
                                                      btn.st,
                                                      11,
                                                      activeBtn && btn.st === 'picked'
                                                    )}
                                                  </button>
                                                );
                                              })}
                                            </div>

                                            <button
                                              type="button"
                                              disabled={locked || actionBusy}
                                              title="送去加特效"
                                              onClick={() => void handleSendToEffects([rec])}
                                              style={{
                                                padding: '3px 7px',
                                                borderRadius: 5,
                                                background: 'var(--accent)',
                                                color: 'var(--accent-contrast)',
                                                fontSize: 10,
                                                fontWeight: 700,
                                                display: 'inline-flex',
                                                alignItems: 'center',
                                                gap: 3
                                              }}
                                            >
                                              <Wand2 size={10} />
                                              特效
                                            </button>
                                          </div>
                                        }
                                      />
                                    ) : (
                                      <div
                                        style={{
                                          position: 'relative',
                                          width: '100%',
                                          aspectRatio: '9 / 14',
                                          background: 'var(--stage-bg)',
                                          display: 'flex',
                                          flexDirection: 'column',
                                          alignItems: 'center',
                                          justifyContent: 'center',
                                          gap: 6,
                                          padding: 10,
                                          textAlign: 'center',
                                          color: '#FCA5A5'
                                        }}
                                      >
                                        <button
                                          type="button"
                                          title="勾选批量操作"
                                          className="dc-card-hover-layer"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            setSelectedExportIDs((prev) => {
                                              const next = new Set(prev);
                                              if (next.has(rec.id)) next.delete(rec.id);
                                              else next.add(rec.id);
                                              return next;
                                            });
                                          }}
                                          style={{
                                            position: 'absolute',
                                            top: 6,
                                            left: 6,
                                            width: 20,
                                            height: 20,
                                            borderRadius: 5,
                                            border: isSelected
                                              ? '1.5px solid var(--accent)'
                                              : '1.5px solid rgba(255,255,255,0.8)',
                                            background: isSelected
                                              ? 'var(--accent)'
                                              : 'rgba(15, 23, 42, 0.6)',
                                            color: isSelected
                                              ? 'var(--accent-contrast)'
                                              : '#FFFFFF',
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            opacity: isSelected ? 1 : undefined
                                          }}
                                        >
                                          {isSelected && <Check size={12} strokeWidth={2.8} />}
                                        </button>
                                        <AlertTriangle size={22} />
                                        <span style={{ fontSize: 10.5, fontWeight: 600 }}>
                                          文件已移走或删除
                                        </span>
                                      </div>
                                    )}

                                    {/* Persistent Top-Right Review / Module Badge */}
                                    <div
                                      style={{
                                        position: 'absolute',
                                        top: 6,
                                        right: 6,
                                        zIndex: 4,
                                        pointerEvents: 'none'
                                      }}
                                    >
                                      {rev !== 'pending' ? (
                                        <span
                                          style={{
                                            padding: '1px 6px',
                                            borderRadius: 999,
                                            fontSize: 9.5,
                                            fontWeight: 700,
                                            background: revCol.solidBg,
                                            color: '#FFFFFF',
                                            boxShadow: '0 2px 6px rgba(0, 0, 0, 0.35)'
                                          }}
                                        >
                                          {rev === 'picked' ? '★ ' : ''}
                                          {EXPORT_REVIEW_META[rev].shortLabel}
                                        </span>
                                      ) : (
                                        <span
                                          style={{
                                            padding: '1px 5px',
                                            borderRadius: 4,
                                            fontSize: 9,
                                            fontWeight: 600,
                                            background: 'rgba(15, 23, 42, 0.72)',
                                            color: '#E2E8F0'
                                          }}
                                        >
                                          {EXPORT_MODULE_LABELS[mod]}
                                        </span>
                                      )}
                                    </div>
                                  </div>

                                  {/* Footer */}
                                  <div
                                    style={{
                                      padding: '7px 8px 8px',
                                      display: 'flex',
                                      flexDirection: 'column',
                                      gap: 3
                                    }}
                                  >
                                    <div
                                      className="truncate"
                                      title={rec.title}
                                      style={{
                                        fontSize: 11.5,
                                        fontWeight: 600,
                                        color: 'var(--text-primary)'
                                      }}
                                    >
                                      {rec.title}
                                    </div>
                                    <div
                                      style={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'space-between',
                                        gap: 4,
                                        fontSize: 10.5,
                                        color: 'var(--text-tertiary)'
                                      }}
                                    >
                                      <span className="truncate">{rec.styleLabel}</span>
                                      <span className="mono" style={{ flexShrink: 0 }}>
                                        {formatFileSize(rec.fileSizeBytes)}
                                      </span>
                                    </div>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        ) : (
                          /* High-Density List View */
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                            {group.items.map((rec) => {
                              const mod = inferExportRecordModule(rec);
                              const modCol = getModuleColors(mod, isDark);
                              const rev = normalizeExportReviewStatus(rec.reviewStatus);
                              const revCol = getReviewColors(rev, isDark);
                              const isSelected = selectedExportIDs.has(rec.id);
                              const isActive = reviewingExportID === rec.id;
                              const exists = rec.existsOnDisk !== false;

                              return (
                                <div
                                  key={rec.id}
                                  className="dc-proj-exp-row"
                                  data-active={isActive ? 'true' : 'false'}
                                  data-missing={!exists ? 'true' : 'false'}
                                  data-rejected={rev === 'rejected' ? 'true' : 'false'}
                                  onClick={() => setReviewingExportID(rec.id)}
                                >
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setSelectedExportIDs((prev) => {
                                        const next = new Set(prev);
                                        if (next.has(rec.id)) next.delete(rec.id);
                                        else next.add(rec.id);
                                        return next;
                                      });
                                    }}
                                    style={{
                                      width: 18,
                                      height: 18,
                                      borderRadius: 4,
                                      border: isSelected
                                        ? '1.5px solid var(--accent)'
                                        : '1.5px solid var(--text-tertiary)',
                                      background: isSelected ? 'var(--accent)' : 'transparent',
                                      color: 'var(--accent-contrast)',
                                      display: 'flex',
                                      alignItems: 'center',
                                      justifyContent: 'center',
                                      flexShrink: 0
                                    }}
                                  >
                                    {isSelected && <Check size={11} strokeWidth={2.8} />}
                                  </button>

                                  {/* Mini 9:16 thumb */}
                                  <div
                                    style={{
                                      width: 28,
                                      height: 42,
                                      borderRadius: 4,
                                      overflow: 'hidden',
                                      flexShrink: 0,
                                      background: 'var(--stage-bg)'
                                    }}
                                  >
                                    {exists ? (
                                      <MediaCover
                                        file={exportRecordToLocalMediaFile(rec)}
                                        aspectRatio="9 / 14"
                                        fit="cover"
                                        enableHoverPlay={false}
                                        compact
                                        showDurationBadge={false}
                                        hideFallbackLabel
                                      />
                                    ) : (
                                      <div
                                        style={{
                                          width: '100%',
                                          height: '100%',
                                          display: 'flex',
                                          alignItems: 'center',
                                          justifyContent: 'center',
                                          color: '#FCA5A5'
                                        }}
                                      >
                                        <AlertTriangle size={12} />
                                      </div>
                                    )}
                                  </div>

                                  <div style={{ minWidth: 0, flex: 1 }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                                      <span
                                        className="dc-badge"
                                        style={{
                                          background: modCol.bg,
                                          color: modCol.fg,
                                          fontSize: 10,
                                          padding: '1px 6px'
                                        }}
                                      >
                                        {EXPORT_MODULE_LABELS[mod]}
                                      </span>
                                      <span className="truncate" style={{ fontSize: 12, fontWeight: 600 }}>
                                        {rec.title}
                                      </span>
                                      {!exists && (
                                        <span
                                          className="dc-badge"
                                          style={{
                                            background:
                                              'color-mix(in srgb, var(--danger) 14%, transparent)',
                                            color: 'var(--danger)',
                                            fontSize: 10
                                          }}
                                        >
                                          磁盘缺失
                                        </span>
                                      )}
                                    </div>
                                    <div
                                      className="mono"
                                      style={{
                                        fontSize: 10.5,
                                        color: 'var(--text-tertiary)',
                                        marginTop: 2,
                                        display: 'flex',
                                        gap: 10,
                                        flexWrap: 'wrap'
                                      }}
                                    >
                                      <span>{rec.styleLabel}</span>
                                      <span>{clock(rec.duration)}</span>
                                      <span>
                                        {rec.width}×{rec.height}
                                      </span>
                                      <span>{formatFileSize(rec.fileSizeBytes)}</span>
                                      <span>{formatShortDate(rec.createdAt)}</span>
                                    </div>
                                  </div>

                                  <button
                                    type="button"
                                    className="dc-badge"
                                    disabled={locked}
                                    title="点击快速切换精选可投 / 待审"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleSetReviewStatus(
                                        [rec.id],
                                        rev === 'picked' ? 'pending' : 'picked'
                                      );
                                    }}
                                    style={{
                                      background: revCol.bg,
                                      color: revCol.fg,
                                      flexShrink: 0
                                    }}
                                  >
                                    {renderReviewIcon(rev, 10, rev === 'picked')}
                                    {EXPORT_REVIEW_META[rev].label}
                                  </button>

                                  <div
                                    style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    <button
                                      type="button"
                                      className="dc-btn dc-btn-xs dc-btn-primary"
                                      onClick={() => setReviewingExportID(rec.id)}
                                    >
                                      <Play size={10} fill="currentColor" />
                                      审片
                                    </button>
                                    <button
                                      type="button"
                                      className="dc-btn dc-btn-xs"
                                      disabled={!exists || locked || actionBusy}
                                      onClick={() => void handleSendToEffects([rec])}
                                    >
                                      <Wand2 size={11} />
                                      特效
                                    </button>
                                    <SendToStitchMenuButton
                                      project={browsingProject}
                                      disabled={!exists || locked || actionBusy}
                                      label="拼接"
                                      onSelectSlot={(slotID) =>
                                        void handleSendToStitch([rec], slotID)
                                      }
                                    />
                                    <button
                                      type="button"
                                      className="dc-btn dc-btn-xs"
                                      disabled={!exists}
                                      title={rec.path}
                                      onClick={() =>
                                        void window.dramacut
                                          .openInFileManager(rec.path, true)
                                          .catch(() => {})
                                      }
                                    >
                                      <FolderOpen size={11} />
                                    </button>
                                    <button
                                      type="button"
                                      disabled={locked}
                                      title="移除记录"
                                      onClick={() => void handleRemoveExports([rec.id])}
                                      style={{ color: 'var(--text-tertiary)', padding: 3 }}
                                    >
                                      <Trash2 size={11} />
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        ))}
                    </section>
                  );
                })
              )}

              {/* Floating Multi-Select Bulk Action Bar */}
              {selectedVisibleExports.length > 0 && (
                <div className="dc-proj-bulk-bar">
                  <span style={{ fontWeight: 700, color: 'var(--accent)', fontSize: 12 }}>
                    已选 {selectedVisibleExports.length} 条
                  </span>
                  <div style={{ width: 1, height: 16, background: 'var(--border)' }} />
                  <button
                    type="button"
                    className="dc-btn dc-btn-xs"
                    disabled={locked}
                    style={{
                      background: getReviewColors('picked', isDark).bg,
                      color: getReviewColors('picked', isDark).fg,
                      borderColor: 'transparent'
                    }}
                    onClick={() =>
                      void handleSetReviewStatus(
                        selectedVisibleExports.map((r) => r.id),
                        'picked'
                      )
                    }
                  >
                    ★ 标为精选
                  </button>
                  <button
                    type="button"
                    className="dc-btn dc-btn-xs"
                    disabled={locked}
                    style={{
                      background: getReviewColors('published', isDark).bg,
                      color: getReviewColors('published', isDark).fg,
                      borderColor: 'transparent'
                    }}
                    onClick={() =>
                      void handleSetReviewStatus(
                        selectedVisibleExports.map((r) => r.id),
                        'published'
                      )
                    }
                  >
                    标为已投
                  </button>
                  <button
                    type="button"
                    className="dc-btn dc-btn-xs"
                    disabled={locked}
                    onClick={() =>
                      void handleSetReviewStatus(
                        selectedVisibleExports.map((r) => r.id),
                        'rejected'
                      )
                    }
                  >
                    淘汰
                  </button>
                  <div style={{ width: 1, height: 16, background: 'var(--border)' }} />
                  <button
                    type="button"
                    className="dc-btn dc-btn-xs dc-btn-primary"
                    disabled={locked || actionBusy || selectedExistingExports.length === 0}
                    onClick={() => void handleSendToEffects(selectedExistingExports)}
                  >
                    <Wand2 size={11} />
                    批量送特效 ({selectedExistingExports.length})
                  </button>
                  <SendToStitchMenuButton
                    project={browsingProject}
                    disabled={locked || actionBusy || selectedExistingExports.length === 0}
                    label={`批量送拼接 (${selectedExistingExports.length})`}
                    className="dc-btn dc-btn-xs dc-btn-soft"
                    openUpward
                    onSelectSlot={(slotID) =>
                      void handleSendToStitch(selectedExistingExports, slotID)
                    }
                  />
                  <button
                    type="button"
                    className="dc-btn dc-btn-xs dc-btn-danger"
                    disabled={locked}
                    onClick={() =>
                      void handleRemoveExports(selectedVisibleExports.map((r) => r.id))
                    }
                  >
                    <Trash2 size={11} />
                    移除记录
                  </button>
                  <button
                    type="button"
                    className="dc-btn dc-btn-xs"
                    style={{ padding: '3px 5px' }}
                    title="取消多选"
                    onClick={() => setSelectedExportIDs(new Set())}
                  >
                    <X size={12} />
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Collapsible Right 9:16 Review Inspector Drawer */}
          {reviewingRecord && (
            <ReviewInspectorDrawer
              project={browsingProject}
              record={reviewingRecord}
              indexInVisible={reviewingIndex}
              visibleTotal={visibleExports.length}
              isDark={isDark}
              platform={platform}
              locked={locked || actionBusy}
              onNavigate={navigateReview}
              onClose={() => setReviewingExportID(null)}
              onPopout={() =>
                setExportPlayerRecord({ record: reviewingRecord, projectID: browsingProject.id })
              }
              onSetReview={(st) => void handleSetReviewStatus([reviewingRecord.id], st)}
              onSendToEffects={() => void handleSendToEffects([reviewingRecord])}
              onSendToStitch={(slotID) => void handleSendToStitch([reviewingRecord], slotID)}
              onRemove={() => {
                const targetID = reviewingRecord.id;
                if (visibleExports.length > 1) {
                  navigateReview(1);
                } else {
                  setReviewingExportID(null);
                }
                void handleRemoveExports([targetID]);
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
};
