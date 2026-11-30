import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  FolderPlus,
  Pencil,
  Play,
  Plus,
  Redo2,
  SlidersHorizontal,
  Trash2,
  Undo2
} from 'lucide-react';
import { modShortcutLabel } from '@shared/theme';
import {
  getCurrentProject,
  requestConfirm,
  runStudioAction,
  useStudioStore
} from '../store/useStudioStore';
import { BrandIcon } from './BrandIcon';

export const TopBar: React.FC = () => {
  const snapshot = useStudioStore((s) => s.snapshot);
  const activeModule = useStudioStore((s) => s.activeModule);
  const openSettings = useStudioStore((s) => s.openSettings);
  const setShowNewProjectModal = useStudioStore((s) => s.setShowNewProjectModal);
  const setRenameProjectTarget = useStudioStore((s) => s.setRenameProjectTarget);
  const setShowAnalysisModal = useStudioStore((s) => s.setShowAnalysisModal);
  const setActiveModule = useStudioStore((s) => s.setActiveModule);

  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const project = getCurrentProject(snapshot);
  const projects = snapshot?.library.projects ?? [];
  const locked = snapshot?.locked ?? false;
  const modKey = modShortcutLabel(snapshot?.platform ?? 'darwin');
  const isStitchModule = activeModule === 'stitch';
  const isEffectsModule = activeModule === 'effects';
  const isMontageModule = activeModule === 'montage';
  const canUndo = isStitchModule
    ? Boolean(snapshot?.canUndoStitch)
    : isEffectsModule
      ? Boolean(snapshot?.canUndoEffects)
      : isMontageModule
        ? Boolean(snapshot?.canUndo)
        : false;
  const canRedo = isStitchModule
    ? Boolean(snapshot?.canRedoStitch)
    : isEffectsModule
      ? Boolean(snapshot?.canRedoEffects)
      : isMontageModule
        ? Boolean(snapshot?.canRedo)
        : false;

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [menuOpen]);

  const [importingClick, setImportingClick] = useState(false);
  const busyProjectSwitch =
    locked || Boolean(snapshot?.importPhase) || Boolean(snapshot?.pendingImportConflict);
  const currentProjectHasTask = Boolean(
    project && snapshot?.taskQueue.some((t) => t.projectID === project.id)
  );
  const isProjectAnalyzing = Boolean(
    project &&
      snapshot?.taskQueue.some((t) => t.projectID === project.id && t.payload.kind === 'analyze')
  );

  const handleImportMedia = async () => {
    if (importingClick || busyProjectSwitch) return;
    setImportingClick(true);
    try {
      const paths = await window.dramacut.pickFilesOrFolders({
        title: '选择视频文件或剧集文件夹',
        multiple: true,
        directories: true
      });
      if (paths.length > 0) {
        const snap = await runStudioAction(() => window.dramacut.addSources(paths));
        if (snap && !snap.issue) setActiveModule('montage');
      }
    } catch {
      // ignore dialog errors
    } finally {
      setImportingClick(false);
    }
  };

  return (
    <header
      style={{
        height: 54,
        flexShrink: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '0 14px',
        background: 'var(--surface)',
        borderBottom: '1px solid var(--border)'
      }}
    >
      {/* Left: Brand & Project Switcher */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 9,
            paddingRight: 2
          }}
        >
          <BrandIcon size={32} variant="topbar" />
          <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 2 }}>
            <div
              style={{
                fontSize: 14,
                fontWeight: 700,
                letterSpacing: 0.5,
                lineHeight: 1.1,
                color: 'var(--text-primary)'
              }}
            >
              幕剪
            </div>
            <div
              style={{
                fontSize: 10,
                color: 'var(--text-tertiary)',
                letterSpacing: 0.2,
                lineHeight: 1.1
              }}
            >
              短剧爆款投放工坊
            </div>
          </div>
        </div>

        <div style={{ width: 1, height: 22, background: 'var(--border)' }} />

        {/* Project Dropdown */}
        <div ref={menuRef} style={{ position: 'relative' }}>
          <button
            className="dc-btn"
            onClick={() => setMenuOpen((v) => !v)}
            style={{
              background: 'var(--card)',
              padding: '5px 10px',
              minWidth: 165,
              justifyContent: 'space-between'
            }}
          >
            <span className="truncate" style={{ maxWidth: 200, fontWeight: 600 }}>
              {project ? project.name : '未选择项目'}
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              {project && (
                <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                  {project.sources.length}集
                </span>
              )}
              <ChevronDown size={13} color="var(--text-secondary)" />
            </span>
          </button>

          {menuOpen && (
            <div
              className="dc-context-menu"
              style={{
                position: 'absolute',
                top: 'calc(100% + 6px)',
                left: 0,
                width: 260,
                maxHeight: 360,
                overflowY: 'auto'
              }}
            >
              <div
                style={{
                  padding: '4px 8px',
                  fontSize: 11,
                  color: 'var(--text-tertiary)',
                  fontWeight: 600
                }}
              >
                切换项目（{projects.length}）
              </div>
              {projects.map((p, idx) => {
                const isCurrent = p.id === project?.id;
                return (
                  <button
                    key={p.id}
                    className="dc-context-item"
                    disabled={!isCurrent && busyProjectSwitch}
                    onClick={() => {
                      setMenuOpen(false);
                      void runStudioAction(() => window.dramacut.selectProject(idx));
                    }}
                    style={{
                      background: isCurrent ? 'color-mix(in srgb, var(--accent) 16%, transparent)' : undefined,
                      color: isCurrent ? 'var(--accent)' : 'var(--text-primary)'
                    }}
                  >
                    <span className="truncate" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      {p.pinned && <span style={{ color: 'var(--accent)', fontSize: 10 }}>★</span>}
                      <span className="truncate">{p.name}</span>
                      {p.archived && (
                        <span style={{ fontSize: 10, color: 'var(--text-tertiary)', flexShrink: 0 }}>
                          (已归档)
                        </span>
                      )}
                    </span>
                    <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                      {p.sources.length}集 · {p.clips.length}段
                    </span>
                  </button>
                );
              })}

              <div className="dc-context-sep" />

              <button
                className="dc-context-item"
                disabled={busyProjectSwitch}
                onClick={() => {
                  setMenuOpen(false);
                  setShowNewProjectModal(true);
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Plus size={13} />
                  新建项目…
                </span>
              </button>

              {project && (
                <button
                  className="dc-context-item"
                  disabled={locked || currentProjectHasTask}
                  onClick={() => {
                    setMenuOpen(false);
                    setRenameProjectTarget({ id: project.id, name: project.name });
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <Pencil size={13} />
                    重命名当前项目…
                  </span>
                </button>
              )}

              {project && projects.length > 1 && (
                <button
                  className="dc-context-item danger"
                  disabled={busyProjectSwitch || currentProjectHasTask}
                  title={
                    currentProjectHasTask
                      ? '当前项目有后台任务运行或排队中，请先等待完成或取消任务'
                      : undefined
                  }
                  onClick={async () => {
                    setMenuOpen(false);
                    const ok = await requestConfirm({
                      title: '删除当前项目',
                      message: `确定删除项目「${project.name}」吗？`,
                      detail: '删除后项目剪辑与分析记录将不可恢复（已导出的磁盘成片文件会被保留）。',
                      confirmLabel: '确认删除',
                      danger: true
                    });
                    if (ok) {
                      void runStudioAction(() => window.dramacut.deleteProject(project.id));
                    }
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <Trash2 size={13} />
                    删除当前项目
                  </span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* Undo / Redo */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            className="dc-btn dc-btn-xs"
            disabled={!canUndo || locked}
            title={
              isStitchModule
                ? `撤销拼接台操作 (${modKey}Z)`
                : isEffectsModule
                  ? `撤销特效台操作 (${modKey}Z)`
                  : `撤销时间线 (${modKey}Z)`
            }
            onClick={() =>
              void runStudioAction(() =>
                isStitchModule
                  ? window.dramacut.undoStitch()
                  : isEffectsModule
                    ? window.dramacut.undoEffects()
                    : window.dramacut.undoTimeline()
              )
            }
          >
            <Undo2 size={13} />
          </button>
          <button
            className="dc-btn dc-btn-xs"
            disabled={!canRedo || locked}
            title={
              isStitchModule
                ? `重做拼接台操作 (${modKey}⇧Z)`
                : isEffectsModule
                  ? `重做特效台操作 (${modKey}⇧Z)`
                  : `重做时间线 (${modKey}⇧Z)`
            }
            onClick={() =>
              void runStudioAction(() =>
                isStitchModule
                  ? window.dramacut.redoStitch()
                  : isEffectsModule
                    ? window.dramacut.redoEffects()
                    : window.dramacut.redoTimeline()
              )
            }
          >
            <Redo2 size={13} />
          </button>
        </div>
      </div>

      {/* Right: AI Settings, Import, Start Analysis */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <button className="dc-btn" onClick={() => openSettings('ai', 'apiOnly')}>
          <SlidersHorizontal size={13} />
          AI 接口设置
        </button>

        <button
          className="dc-btn"
          disabled={importingClick || busyProjectSwitch}
          onClick={() => void handleImportMedia()}
          title={`导入素材 (${modKey}I)`}
        >
          <FolderPlus size={13} />
          导入素材
        </button>

        <button
          className="dc-btn dc-btn-primary"
          disabled={!project || project.sources.length === 0 || locked || isProjectAnalyzing}
          title={isProjectAnalyzing ? '当前项目正在分析中' : undefined}
          onClick={() => setShowAnalysisModal(true)}
        >
          <Play size={13} fill="currentColor" />
          开始分析
        </button>
      </div>
    </header>
  );
};
