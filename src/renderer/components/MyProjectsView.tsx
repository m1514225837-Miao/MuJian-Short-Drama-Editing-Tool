import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  FolderOpen,
  Loader2,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Wand2
} from 'lucide-react';
import {
  PROJECT_FILTERS,
  type ExportModuleKind,
  type Project,
  type ProjectFilter
} from '@shared/types';
import { clock, formatFileSize, formatShortDate } from '@shared/theme';
import {
  EXPORT_MODULE_LABELS,
  EXPORT_MODULE_ORDER,
  getExportRecordBatchFolderLabel,
  getProjectExportDirPreview,
  inferExportRecordModule
} from '@shared/export-naming';
import { projectDuration } from '@shared/montage-engine';
import { runStudioAction, useStudioStore } from '../store/useStudioStore';

function formatTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  if (tokens >= 999_950) return `${(tokens / 1_000_000).toFixed(2)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
  return String(Math.round(tokens));
}

function formatUSDCompact(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return '$0.000';
  if (usd < 0.0005) return '<$0.001';
  return `$${usd.toFixed(3)}`;
}

function summarizeProjectAIUsage(proj: Project): {
  voiceCost: number;
  aiCost: number;
  totalCost: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
} {
  let voiceCost = 0;
  let aiCost = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  for (const s of proj.sources) {
    voiceCost += Number.isFinite(s.voiceCost) ? s.voiceCost : 0;
    aiCost += Number.isFinite(s.aiCost) ? s.aiCost : 0;
    inputTokens += Number.isFinite(s.inputTokens) ? s.inputTokens : 0;
    outputTokens += Number.isFinite(s.outputTokens) ? s.outputTokens : 0;
  }
  return {
    voiceCost,
    aiCost,
    totalCost: voiceCost + aiCost,
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens
  };
}

function moduleBadgeColors(mod: ExportModuleKind): { bg: string; color: string } {
  if (mod === 'effects') {
    return { bg: 'rgba(168, 85, 247, 0.16)', color: '#C084FC' };
  }
  if (mod === 'stitch') {
    return { bg: 'rgba(249, 115, 22, 0.16)', color: '#FB923C' };
  }
  return { bg: 'color-mix(in srgb, var(--accent) 18%, transparent)', color: 'var(--accent)' };
}

export const MyProjectsView: React.FC = () => {
  const snapshot = useStudioStore((s) => s.snapshot);
  const setActiveModule = useStudioStore((s) => s.setActiveModule);
  const setShowNewProjectModal = useStudioStore((s) => s.setShowNewProjectModal);
  const setRenameProjectTarget = useStudioStore((s) => s.setRenameProjectTarget);
  const setExportPlayerRecord = useStudioStore((s) => s.setExportPlayerRecord);

  const [filter, setFilter] = useState<ProjectFilter>('全部状态');
  const [search, setSearch] = useState('');
  const [exportFilterByProj, setExportFilterByProj] = useState<
    Record<string, 'all' | ExportModuleKind>
  >({});

  const projects = snapshot?.library.projects ?? [];
  const queue = snapshot?.taskQueue ?? [];
  const locked = snapshot?.locked ?? false;
  const exportRoot =
    snapshot?.displaySettings.exportFolderPath || snapshot?.defaultExportFolderPath || '';

  const getStatus = (p: Project): 'processing' | 'failed' | 'completed' | 'draft' => {
    if (queue.some((j) => j.projectID === p.id)) return 'processing';
    if (p.lastError) return 'failed';
    if (p.exports.length > 0 || p.clips.length > 0) return 'completed';
    return 'draft';
  };

  const filteredProjects = useMemo(() => {
    const q = search.trim().toLowerCase();
    return projects.filter((p) => {
      const st = getStatus(p);
      if (filter === '已完成' && st !== 'completed') return false;
      if (filter === '处理中' && st !== 'processing') return false;
      if (filter === '处理失败' && st !== 'failed') return false;
      return !q || p.name.toLowerCase().includes(q);
    });
  }, [projects, filter, search, queue]);

  const allProjectsAIUsage = useMemo(() => {
    let totalCost = 0;
    let totalTokens = 0;
    for (const p of projects) {
      const u = summarizeProjectAIUsage(p);
      totalCost += u.totalCost;
      totalTokens += u.totalTokens;
    }
    return { totalCost, totalTokens };
  }, [projects]);

  if (!snapshot) return null;

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', background: 'var(--window-bg)', overflow: 'hidden' }}>
      {/* Header Bar */}
      <div
        style={{
          padding: '10px 16px',
          borderBottom: '1px solid var(--border)',
          background: 'var(--surface)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {PROJECT_FILTERS.map((f) => (
            <button
              key={f}
              className={`dc-btn dc-btn-xs ${filter === f ? 'dc-btn-primary' : ''}`}
              onClick={() => setFilter(f)}
            >
              {f}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {(allProjectsAIUsage.totalCost > 0 || allProjectsAIUsage.totalTokens > 0) && (
            <span
              className="dc-badge mono"
              title={`全部 ${projects.length} 个项目累计消耗：$${allProjectsAIUsage.totalCost.toFixed(4)}（约 ¥${(allProjectsAIUsage.totalCost * 7.2).toFixed(2)}），共 ${allProjectsAIUsage.totalTokens.toLocaleString()} tokens`}
              style={{
                background: 'color-mix(in srgb, var(--accent) 12%, transparent)',
                color: 'var(--text-secondary)',
                fontSize: 11,
                padding: '3px 8px'
              }}
            >
              累计 AI：{formatUSDCompact(allProjectsAIUsage.totalCost)}（约 ¥
              {(allProjectsAIUsage.totalCost * 7.2).toFixed(2)}）
              {allProjectsAIUsage.totalTokens > 0
                ? ` · ${formatTokenCount(allProjectsAIUsage.totalTokens)} tok`
                : ''}
            </span>
          )}
          <div style={{ position: 'relative', width: 220 }}>
            <Search size={13} style={{ position: 'absolute', left: 9, top: 8, color: 'var(--text-tertiary)' }} />
            <input
              className="dc-input"
              style={{ paddingLeft: 26 }}
              placeholder="搜索项目名称…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <button
            className="dc-btn dc-btn-primary dc-btn-xs"
            onClick={() => setShowNewProjectModal(true)}
          >
            <Plus size={12} />
            新建项目
          </button>
        </div>
      </div>

      {/* Project Cards List */}
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
        {filteredProjects.map((proj) => {
          const st = getStatus(proj);
          const idx = projects.findIndex((p) => p.id === proj.id);
          const isCurrent = idx === snapshot.library.current;
          const totalHighlights = proj.sources.reduce((sum, s) => sum + (s.highlights?.length ?? 0), 0);
          const aiUsage = summarizeProjectAIUsage(proj);

          return (
            <div
              key={proj.id}
              style={{
                padding: 14,
                borderRadius: 10,
                background: 'var(--surface)',
                border: isCurrent ? '1px solid var(--accent)' : '1px solid var(--border)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <strong style={{ fontSize: 14.5 }}>{proj.name}</strong>
                  {isCurrent && (
                    <span className="dc-badge" style={{ background: 'color-mix(in srgb, var(--accent) 20%, transparent)', color: 'var(--accent)' }}>
                      当前项目
                    </span>
                  )}
                  {st === 'processing' && (
                    <span className="dc-badge" style={{ background: 'color-mix(in srgb, var(--processing) 20%, transparent)', color: 'var(--processing)' }}>
                      <Loader2 size={11} className="dc-spin" />
                      处理中
                    </span>
                  )}
                  {st === 'failed' && (
                    <span className="dc-badge" style={{ background: 'color-mix(in srgb, var(--danger) 20%, transparent)', color: 'var(--danger)' }}>
                      <AlertCircle size={11} />
                      处理失败 ({proj.lastFailedStage || '未知阶段'})
                    </span>
                  )}
                  {st === 'completed' && (
                    <span className="dc-badge" style={{ background: 'color-mix(in srgb, var(--success) 20%, transparent)', color: 'var(--success)' }}>
                      <CheckCircle2 size={11} />
                      已完成
                    </span>
                  )}
                </div>

                <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                  <button
                    className="dc-btn dc-btn-primary dc-btn-xs"
                    onClick={async () => {
                      const snap = await runStudioAction(() => window.dramacut.selectProjectByID(proj.id));
                      if (snap) setActiveModule('montage');
                    }}
                  >
                    打开工作台
                  </button>
                  <button
                    className="dc-btn dc-btn-xs"
                    onClick={async () => {
                      const snap = await runStudioAction(() => window.dramacut.selectProjectByID(proj.id));
                      if (snap) setActiveModule('effects');
                    }}
                  >
                    <Wand2 size={11} />
                    去加特效
                  </button>
                  {exportRoot && (
                    <button
                      className="dc-btn dc-btn-xs"
                      title={`打开项目导出目录：${getProjectExportDirPreview(exportRoot, proj.name)}`}
                      onClick={() =>
                        void window.dramacut
                          .openInFileManager(getProjectExportDirPreview(exportRoot, proj.name), false)
                          .catch(() => {})
                      }
                    >
                      <FolderOpen size={11} />
                      成品目录
                    </button>
                  )}
                  {st === 'failed' && (
                    <button
                      className="dc-btn dc-btn-xs"
                      onClick={() => void runStudioAction(() => window.dramacut.retryProject(proj.id))}
                    >
                      <RefreshCw size={11} />
                      一键重试
                    </button>
                  )}
                  <button
                    className="dc-btn dc-btn-xs"
                    onClick={() => setRenameProjectTarget({ id: proj.id, name: proj.name })}
                  >
                    <Pencil size={11} />
                  </button>
                  {projects.length > 1 && (
                    <button
                      className="dc-btn dc-btn-xs dc-btn-danger"
                      disabled={locked}
                      onClick={() => void runStudioAction(() => window.dramacut.deleteProject(proj.id))}
                    >
                      <Trash2 size={11} />
                    </button>
                  )}
                </div>
              </div>

              <div style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center' }}>
                <span>{proj.sources.length} 集原片</span>
                <span>{totalHighlights} 条高光</span>
                <span>时间线 {proj.clips.length} 段（{clock(projectDuration(proj.clips))}）</span>
                <span>已导出 {proj.exports.length} 条成品</span>
                {(aiUsage.totalCost > 0 || aiUsage.totalTokens > 0) && (
                  <span
                    className="mono"
                    style={{
                      fontSize: 11.5,
                      color: 'var(--accent)',
                      padding: '1px 6px',
                      borderRadius: 5,
                      background: 'color-mix(in srgb, var(--accent) 10%, transparent)'
                    }}
                    title={`语音转写 $${aiUsage.voiceCost.toFixed(4)} + 视觉/编导/翻译 $${aiUsage.aiCost.toFixed(4)}\n输入 ${aiUsage.inputTokens.toLocaleString()} / 输出 ${aiUsage.outputTokens.toLocaleString()} tokens（预算上限 $${(Number.isFinite(proj.budget) ? proj.budget : 0).toFixed(2)}）`}
                  >
                    AI 花费 {formatUSDCompact(aiUsage.totalCost)}（≈¥{(aiUsage.totalCost * 7.2).toFixed(2)}）
                    {aiUsage.totalTokens > 0 ? ` · ${formatTokenCount(aiUsage.totalTokens)} tok` : ''}
                  </span>
                )}
                <span style={{ color: 'var(--text-tertiary)' }}>更新于 {formatShortDate(proj.updatedAt)}</span>
              </div>

              {proj.lastError && (
                <div style={{ padding: '6px 10px', borderRadius: 6, background: 'color-mix(in srgb, var(--danger) 10%, transparent)', color: 'var(--danger)', fontSize: 11.5 }}>
                  最近报错：{proj.lastError}
                </div>
              )}

              {/* Exports list */}
              {proj.exports.length > 0 && (() => {
                const activeModFilter = exportFilterByProj[proj.id] ?? 'all';
                const counts: Record<ExportModuleKind, number> = {
                  montage: 0,
                  effects: 0,
                  stitch: 0
                };
                for (const rec of proj.exports) {
                  counts[inferExportRecordModule(rec)] += 1;
                }
                const visibleExports =
                  activeModFilter === 'all'
                    ? proj.exports
                    : proj.exports.filter((rec) => inferExportRecordModule(rec) === activeModFilter);

                return (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 2 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <div style={{ fontSize: 11, color: 'var(--text-tertiary)', fontWeight: 600 }}>
                      导出成片记录（{visibleExports.length}
                      {activeModFilter !== 'all' ? ` / ${proj.exports.length}` : ''}）
                    </div>
                    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                      <button
                        className={`dc-btn dc-btn-xs ${activeModFilter === 'all' ? 'dc-btn-primary' : ''}`}
                        style={{ padding: '1px 7px', fontSize: 10.5 }}
                        onClick={() =>
                          setExportFilterByProj((prev) => ({ ...prev, [proj.id]: 'all' }))
                        }
                      >
                        全部 ({proj.exports.length})
                      </button>
                      {EXPORT_MODULE_ORDER.map((mod) => (
                        <button
                          key={mod}
                          className={`dc-btn dc-btn-xs ${activeModFilter === mod ? 'dc-btn-primary' : ''}`}
                          style={{ padding: '1px 7px', fontSize: 10.5 }}
                          disabled={counts[mod] === 0 && activeModFilter !== mod}
                          onClick={() =>
                            setExportFilterByProj((prev) => ({ ...prev, [proj.id]: mod }))
                          }
                        >
                          {EXPORT_MODULE_LABELS[mod]} ({counts[mod]})
                        </button>
                      ))}
                    </div>
                  </div>
                  {visibleExports.map((rec) => {
                    const mod = inferExportRecordModule(rec);
                    const badge = moduleBadgeColors(mod);
                    const batchFolder = getExportRecordBatchFolderLabel(rec.path);
                    return (
                    <div
                      key={rec.id}
                      style={{
                        padding: '6px 10px',
                        borderRadius: 7,
                        background: 'var(--card)',
                        border: '1px solid var(--border)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                          <span
                            className="dc-badge"
                            style={{
                              background: badge.bg,
                              color: badge.color,
                              fontSize: 10,
                              flexShrink: 0
                            }}
                          >
                            {EXPORT_MODULE_LABELS[mod]}
                          </span>
                          <span className="truncate" style={{ fontSize: 12, fontWeight: 500 }}>
                            {rec.title}
                          </span>
                          {batchFolder && (
                            <span
                              className="truncate"
                              title={batchFolder}
                              style={{
                                fontSize: 10,
                                padding: '1px 5px',
                                borderRadius: 4,
                                background: 'var(--card-secondary)',
                                color: 'var(--text-tertiary)',
                                maxWidth: 180,
                                flexShrink: 0
                              }}
                            >
                              {batchFolder}
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 2 }}>
                          {rec.styleLabel} · {clock(rec.duration)} · {rec.width}×{rec.height} ·{' '}
                          {formatFileSize(rec.fileSizeBytes)}
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                        <button
                          className="dc-btn dc-btn-xs dc-btn-primary"
                          onClick={() => setExportPlayerRecord({ record: rec, projectID: proj.id })}
                        >
                          <Play size={11} fill="currentColor" />
                          试看
                        </button>
                        <button
                          className="dc-btn dc-btn-xs"
                          onClick={async () => {
                            const snap = await runStudioAction(() =>
                              window.dramacut.sendExportRecordToEffects(rec, proj.id)
                            );
                            if (snap) setActiveModule('effects');
                          }}
                        >
                          <Wand2 size={11} />
                          加特效
                        </button>
                        <button
                          className="dc-btn dc-btn-xs"
                          title={rec.path}
                          onClick={() =>
                            void window.dramacut.openInFileManager(rec.path, true).catch(() => {})
                          }
                        >
                          <FolderOpen size={11} />
                        </button>
                        <button
                          onClick={() =>
                            void runStudioAction(() => window.dramacut.removeExportRecord(proj.id, rec.id))
                          }
                          style={{ color: 'var(--text-tertiary)', padding: 3 }}
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    </div>
                    );
                  })}
                </div>
                );
              })()}
            </div>
          );
        })}
      </div>
    </div>
  );
};
