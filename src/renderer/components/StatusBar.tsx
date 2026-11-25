import React, { useEffect, useRef } from 'react';
import { FolderOpen, ListTodo, Loader2, X } from 'lucide-react';
import { clock, formatFileSize } from '@shared/theme';
import { projectDuration } from '@shared/montage-engine';
import { getCurrentProject, runStudioAction, useStudioStore } from '../store/useStudioStore';

export const StatusBar: React.FC = () => {
  const snapshot = useStudioStore((s) => s.snapshot);
  const activeModule = useStudioStore((s) => s.activeModule);
  const showQueuePopover = useStudioStore((s) => s.showQueuePopover);
  const setShowQueuePopover = useStudioStore((s) => s.setShowQueuePopover);

  const popRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!showQueuePopover) return;
    const onDown = (e: MouseEvent) => {
      if (popRef.current && !popRef.current.contains(e.target as Node)) {
        setShowQueuePopover(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [showQueuePopover, setShowQueuePopover]);

  const project = getCurrentProject(snapshot);
  const queue = snapshot?.taskQueue ?? [];
  const activePhase = snapshot?.activeJobPhase ?? '';
  const whisperDl = snapshot?.whisperDownload;
  const isBusy = queue.length > 0 || Boolean(activePhase) || Boolean(snapshot?.importPhase);

  const summaryText = (() => {
    if (!project) return '暂无项目';
    if (activeModule === 'montage') {
      const dur = projectDuration(project.clips);
      return `${project.sources.length} 集原片 · ${project.montageCandidates.length} 条方案 · 时间线 ${clock(dur)}`;
    }
    if (activeModule === 'effects') {
      const layerCount = project.effects.layers?.length ?? 0;
      const checkedCount = project.effects.items.filter((i) => i.selectedForBatch).length;
      return `${project.effects.items.length} 条待加特效视频（已勾选 ${checkedCount} 条） · ${layerCount} 层特效轨`;
    }
    if (activeModule === 'stitch') {
      const readyCount = project.stitch.slots.filter((s) => s.items.some((i) => i.enabled)).length;
      const tplPrefix = project.stitch.activeTemplateName
        ? `模版「${project.stitch.activeTemplateName}」 · `
        : '';
      return `${tplPrefix}已就绪 ${readyCount}/${project.stitch.slots.length} 槽 · ${project.stitch.combinations.length} 条拼装组合`;
    }
    if (activeModule === 'mediaLibrary') {
      const fxCount = snapshot?.mediaLibrarySnapshot.effects.files.length ?? 0;
      const drCount = snapshot?.mediaLibrarySnapshot.drama.files.length ?? 0;
      return `特效素材 ${fxCount} 个 · 剧情素材 ${drCount} 个`;
    }
    return `共 ${snapshot?.library.projects.length ?? 0} 个项目`;
  })();

  const lastExportTarget = snapshot?.lastExportTarget ?? null;

  return (
    <footer
      style={{
        height: 30,
        flexShrink: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '0 12px',
        background: 'var(--surface)',
        borderTop: '1px solid var(--border)',
        fontSize: 11.5,
        color: 'var(--text-secondary)',
        position: 'relative'
      }}
    >
      {/* Left: Active phase / message + quick open last export */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
        {isBusy && (
          <Loader2
            size={12}
            color="var(--processing)"
            style={{ animation: 'spin 1s linear infinite', flexShrink: 0 }}
          />
        )}
        <span className="truncate">
          {snapshot?.importPhase || activePhase || snapshot?.message || '就绪'}
        </span>
        {!isBusy && lastExportTarget && (
          <button
            className="dc-btn dc-btn-xs"
            style={{
              padding: '1px 7px',
              fontSize: 10.5,
              flexShrink: 0,
              color: 'var(--accent)',
              borderColor: 'color-mix(in srgb, var(--accent) 38%, transparent)'
            }}
            title={lastExportTarget.path}
            onClick={() =>
              void window.dramacut.openInFileManager(
                lastExportTarget.path,
                !lastExportTarget.isDirectory
              )
            }
          >
            <FolderOpen size={11} />
            {lastExportTarget.label}
          </button>
        )}
      </div>

      {/* Right: Whisper download + Queue popover + Summary */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexShrink: 0 }}>
        {whisperDl && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ fontSize: 11, color: 'var(--processing)' }}>
              下载 {whisperDl.model} ({formatFileSize(whisperDl.written)}
              {whisperDl.expected > 0 ? ` / ${formatFileSize(whisperDl.expected)}` : ''})
            </span>
            <button
              className="dc-btn dc-btn-xs"
              onClick={() => void runStudioAction(() => window.dramacut.cancelWhisperDownload())}
            >
              取消
            </button>
          </div>
        )}

        <div ref={popRef} style={{ position: 'relative' }}>
          <button
            className="dc-btn dc-btn-xs"
            onClick={() => setShowQueuePopover(!showQueuePopover)}
            style={{
              background: queue.length > 0 ? 'color-mix(in srgb, var(--processing) 16%, transparent)' : undefined,
              color: queue.length > 0 ? 'var(--processing)' : 'var(--text-secondary)'
            }}
          >
            <ListTodo size={12} />
            任务队列 ({queue.length})
          </button>

          {showQueuePopover && (
            <div
              className="dc-modal"
              style={{
                position: 'absolute',
                bottom: 'calc(100% + 8px)',
                right: 0,
                width: 340,
                maxHeight: 320,
                padding: 12,
                zIndex: 900
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: 8
                }}
              >
                <strong style={{ fontSize: 12.5 }}>后台任务队列 ({queue.length})</strong>
                <button onClick={() => setShowQueuePopover(false)} style={{ color: 'var(--text-tertiary)' }}>
                  <X size={14} />
                </button>
              </div>
              {queue.length === 0 ? (
                <div style={{ padding: '20px 0', textAlign: 'center', color: 'var(--text-tertiary)' }}>
                  当前无排队任务
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, overflowY: 'auto' }}>
                  {queue.map((job, idx) => (
                    <div
                      key={job.id}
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
                        <div style={{ fontSize: 12, fontWeight: 600 }} className="truncate">
                          {idx === 0 && activePhase ? '▶ ' : ''}
                          {job.title}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }} className="truncate">
                          {job.projectName} · {idx === 0 && activePhase ? activePhase : '排队等待中'}
                        </div>
                      </div>
                      <button
                        className="dc-btn dc-btn-xs dc-btn-danger"
                        onClick={() => void runStudioAction(() => window.dramacut.cancelJob(job.id))}
                      >
                        取消
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <span style={{ color: 'var(--text-tertiary)' }}>{summaryText}</span>
      </div>

      <style>{`@keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`}</style>
    </footer>
  );
};
