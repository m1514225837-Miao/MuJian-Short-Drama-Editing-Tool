import React, { useEffect, useState } from 'react';
import { AlertTriangle, FolderOpen, Play, Wand2, X } from 'lucide-react';
import {
  DRAMA_FOCUS_STYLES,
  DRAMA_FOCUS_SUBTITLES,
  IMPORT_CONFLICT_ACTIONS,
  type DramaFocusStyle,
  type ImportConflictAction,
  type ImportConflictSession
} from '@shared/types';
import { clock, toMediaURL } from '@shared/theme';
import {
  DEFAULT_PROJECT_NAME,
  getProjectExportDirPreview,
  isProjectNameTaken,
  sanitizeProjectFolderName
} from '@shared/export-naming';
import { getCheckedSourceIDs, getCurrentProject, runStudioAction, useStudioStore } from '../store/useStudioStore';

export const AppModals: React.FC = () => {
  return (
    <>
      <NewProjectModal />
      <RenameProjectModal />
      <AnalysisModal />
      <ImportConflictModal />
      <ExportPlayerModal />
      <IssueAlertModal />
    </>
  );
};

const NewProjectModal: React.FC = () => {
  const snapshot = useStudioStore((s) => s.snapshot);
  const open = useStudioStore((s) => s.showNewProjectModal);
  const setOpen = useStudioStore((s) => s.setShowNewProjectModal);
  const [name, setName] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) {
      setName('');
      setSubmitting(false);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, submitting, setOpen]);

  if (!open) return null;

  const exportRoot =
    snapshot?.displaySettings.exportFolderPath || snapshot?.defaultExportFolderPath || '';
  const previewName = name.trim() || DEFAULT_PROJECT_NAME;

  const submit = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const snap = await runStudioAction(() => window.dramacut.createProject(name.trim()));
      if (snap) {
        setName('');
        setOpen(false);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="dc-modal-backdrop" onClick={() => { if (!submitting) setOpen(false); }}>
      <div className="dc-modal" onClick={(e) => e.stopPropagation()} style={{ width: 410, padding: 16, gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 14 }}>新建短剧项目</strong>
          <button disabled={submitting} onClick={() => setOpen(false)}><X size={16} /></button>
        </div>
        <input
          className="dc-input"
          autoFocus
          placeholder={`请输入剧名或项目名称（留空默认「${DEFAULT_PROJECT_NAME}」）…`}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) void submit();
          }}
        />
        {exportRoot && (
          <div style={{ fontSize: 11, color: 'var(--text-tertiary)', wordBreak: 'break-all' }}>
            导出目录将自动归档至：{getProjectExportDirPreview(exportRoot, previewName)}
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button className="dc-btn" disabled={submitting} onClick={() => setOpen(false)}>取消</button>
          <button className="dc-btn dc-btn-primary" disabled={submitting} onClick={() => void submit()}>
            创建项目
          </button>
        </div>
      </div>
    </div>
  );
};

const RenameProjectModal: React.FC = () => {
  const snapshot = useStudioStore((s) => s.snapshot);
  const target = useStudioStore((s) => s.renameProjectTarget);
  const setTarget = useStudioStore((s) => s.setRenameProjectTarget);
  const [name, setName] = useState('');
  const [renameExportFolder, setRenameExportFolder] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (target) {
      setName(target.name);
      setRenameExportFolder(true);
      setSubmitting(false);
    }
  }, [target]);

  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) setTarget(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [target, submitting, setTarget]);

  if (!target) return null;

  const projects = snapshot?.library.projects ?? [];
  const trimmed = name.trim();
  const hasExportFolder = Boolean(snapshot?.projectExportFoldersExist?.[target.id]);
  const exportRoot =
    snapshot?.displaySettings.exportFolderPath || snapshot?.defaultExportFolderPath || '';
  const nameTaken = Boolean(
    trimmed &&
      trimmed !== target.name &&
      (isProjectNameTaken(
        trimmed,
        projects.map((p) => p.name),
        target.name
      ) ||
        projects.some(
          (p) =>
            p.id !== target.id &&
            sanitizeProjectFolderName(p.name).toLowerCase() ===
              sanitizeProjectFolderName(trimmed).toLowerCase()
        ))
  );

  const submit = async () => {
    if (submitting || !trimmed || nameTaken) return;
    setSubmitting(true);
    try {
      const snap = await runStudioAction(() =>
        window.dramacut.renameProject(target.id, trimmed, {
          renameExportFolder: hasExportFolder ? renameExportFolder : false
        })
      );
      if (snap) {
        setTarget(null);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="dc-modal-backdrop" onClick={() => { if (!submitting) setTarget(null); }}>
      <div className="dc-modal" onClick={(e) => e.stopPropagation()} style={{ width: 420, padding: 16, gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 14 }}>重命名项目</strong>
          <button disabled={submitting} onClick={() => setTarget(null)}><X size={16} /></button>
        </div>
        <input
          className="dc-input"
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) void submit();
          }}
        />
        {nameTaken && (
          <div style={{ fontSize: 11.5, color: 'var(--danger)' }}>
            已存在同名或导出目录冲突的项目，请换一个名称。
          </div>
        )}
        {hasExportFolder && (
          <div
            style={{
              padding: '8px 10px',
              borderRadius: 7,
              background: 'var(--card)',
              border: '1px solid var(--border)',
              display: 'flex',
              flexDirection: 'column',
              gap: 4
            }}
          >
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={renameExportFolder}
                onChange={(e) => setRenameExportFolder(e.target.checked)}
              />
              <span>同步重命名本地导出文件夹</span>
            </label>
            {exportRoot && trimmed && trimmed !== target.name && (
              <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)', paddingLeft: 20, wordBreak: 'break-all' }}>
                {sanitizeProjectFolderName(target.name)} → {sanitizeProjectFolderName(trimmed)}
                （软件内试看/特效/拼接引用会自动同步）
              </div>
            )}
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button className="dc-btn" disabled={submitting} onClick={() => setTarget(null)}>取消</button>
          <button
            className="dc-btn dc-btn-primary"
            disabled={submitting || !trimmed || nameTaken}
            onClick={() => void submit()}
          >
            确定
          </button>
        </div>
      </div>
    </div>
  );
};

const AnalysisModal: React.FC = () => {
  const snapshot = useStudioStore((s) => s.snapshot);
  const open = useStudioStore((s) => s.showAnalysisModal);
  const setOpen = useStudioStore((s) => s.setShowAnalysisModal);
  const checkedMap = useStudioStore((s) => s.checkedSourceMap);

  const project = getCurrentProject(snapshot);
  const [includeAnalyzed, setIncludeAnalyzed] = useState(false);
  const [keepTranscript, setKeepTranscript] = useState(true);
  const [focusStyle, setFocusStyle] = useState<DramaFocusStyle>(project?.focusStyle ?? '均衡综合');
  const [customPrompt, setCustomPrompt] = useState(project?.customFocusPrompt ?? '');
  const [budget, setBudget] = useState(String(project?.budget ?? 15));
  const [estimate, setEstimate] = useState<{ voice: number; vision: number }>({ voice: 0, vision: 0 });
  const [submitting, setSubmitting] = useState(false);

  const checkedIDs = getCheckedSourceIDs(project, checkedMap);

  useEffect(() => {
    if (!open || !project) return;
    setFocusStyle(project.focusStyle);
    setCustomPrompt(project.customFocusPrompt);
    setBudget(String(project.budget));
    setSubmitting(false);
  }, [open, project?.id]);

  useEffect(() => {
    if (!open || !project) return;
    let cancelled = false;
    void window.dramacut
      .estimateAnalysis(checkedIDs, includeAnalyzed, keepTranscript)
      .then((res) => {
        if (!cancelled) setEstimate(res);
      })
      .catch(() => {
        if (!cancelled) setEstimate({ voice: 0, vision: 0 });
      });
    return () => {
      cancelled = true;
    };
  }, [open, project?.id, checkedIDs.join(','), includeAnalyzed, keepTranscript]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, submitting, setOpen]);

  if (!open || !project) return null;

  const totalCost = estimate.voice + estimate.vision;

  const handleStart = async () => {
    if (submitting || checkedIDs.length === 0) return;
    setSubmitting(true);
    try {
      const snap1 = await runStudioAction(() =>
        window.dramacut.updateProject({
          focusStyle,
          customFocusPrompt: customPrompt,
          budget: Math.max(0.5, Number(budget) || 15)
        })
      );
      if (!snap1) return;
      const snap2 = await runStudioAction(() =>
        window.dramacut.enqueueAnalyze({
          checkedIDs,
          includeAnalyzed,
          keepTranscript
        })
      );
      if (snap2) {
        setOpen(false);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="dc-modal-backdrop" onClick={() => { if (!submitting) setOpen(false); }}>
      <div className="dc-modal" onClick={(e) => e.stopPropagation()} style={{ width: 520, padding: 16, gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 14.5 }}>配置并启动 AI 剧集分析 ({checkedIDs.length} 集已勾选)</strong>
          <button disabled={submitting} onClick={() => setOpen(false)}><X size={16} /></button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 12, fontWeight: 600 }}>爆款取材风格</span>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
            {DRAMA_FOCUS_STYLES.map((style) => (
              <button
                key={style}
                onClick={() => setFocusStyle(style)}
                style={{
                  padding: '7px 9px',
                  borderRadius: 7,
                  textAlign: 'left',
                  background:
                    focusStyle === style
                      ? 'color-mix(in srgb, var(--accent) 15%, transparent)'
                      : 'var(--card)',
                  border:
                    focusStyle === style ? '1px solid var(--accent)' : '1px solid var(--border)'
                }}
              >
                <div style={{ fontSize: 12, fontWeight: 600 }}>{style}</div>
                <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
                  {DRAMA_FOCUS_SUBTITLES[style]}
                </div>
              </button>
            ))}
          </div>
        </div>

        <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span>补充选段偏好指令（可选）</span>
          <textarea
            className="dc-input"
            rows={2}
            placeholder="例如：优先保留女主亮出黑卡打脸的完整对白…"
            value={customPrompt}
            onChange={(e) => setCustomPrompt(e.target.value)}
          />
        </label>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, alignItems: 'center' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
            <input
              type="checkbox"
              checked={includeAnalyzed}
              onChange={(e) => setIncludeAnalyzed(e.target.checked)}
            />
            重分析已出高光的剧集
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
            <input
              type="checkbox"
              checked={keepTranscript}
              onChange={(e) => setKeepTranscript(e.target.checked)}
            />
            重分析时复用已有台词
          </label>
        </div>

        <div
          style={{
            padding: '8px 10px',
            borderRadius: 7,
            background: 'var(--card)',
            border: '1px solid var(--border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: 12
          }}
        >
          <span>
            预计成本：语音 {'$'}{estimate.voice.toFixed(3)} + 视觉 {'$'}{estimate.vision.toFixed(3)} ={' '}
            <strong style={{ color: 'var(--accent)' }}>{'$'}{totalCost.toFixed(3)}</strong>
          </span>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span>单项目预算上限 ($)</span>
            <input
              type="number"
              className="dc-input mono"
              style={{ width: 68 }}
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
            />
          </label>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button className="dc-btn" disabled={submitting} onClick={() => setOpen(false)}>取消</button>
          <button
            className="dc-btn dc-btn-primary"
            disabled={submitting || checkedIDs.length === 0}
            onClick={() => void handleStart()}
          >
            <Play size={12} fill="currentColor" />
            立即加入队列
          </button>
        </div>
      </div>
    </div>
  );
};

const ImportConflictModal: React.FC = () => {
  const snapshot = useStudioStore((s) => s.snapshot);
  const conflict = snapshot?.pendingImportConflict;
  const [session, setSession] = useState<ImportConflictSession | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (conflict) {
      setSession(JSON.parse(JSON.stringify(conflict)));
      setSubmitting(false);
    } else {
      setSession(null);
      setSubmitting(false);
    }
  }, [conflict?.id]);

  if (!session) return null;

  const setAllAction = (action: ImportConflictAction) => {
    setSession({
      ...session,
      items: session.items.map((it) => ({ ...it, action }))
    });
  };

  return (
    <div className="dc-modal-backdrop">
      <div className="dc-modal" style={{ width: 680, padding: 16, gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <AlertTriangle size={16} color="var(--warning)" />
            <strong style={{ fontSize: 14 }}>检测到同名或同集数素材冲突（{session.items.length} 条）</strong>
          </div>
          <div style={{ display: 'flex', gap: 4 }}>
            {IMPORT_CONFLICT_ACTIONS.map((a) => (
              <button key={a} className="dc-btn dc-btn-xs" onClick={() => setAllAction(a)}>
                全部「{a}」
              </button>
            ))}
          </div>
        </div>

        {(session.alreadyImportedCount > 0 || session.reusedUnchangedCount > 0) && (
          <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
            已自动跳过同文件重复：{session.alreadyImportedCount} 个；复用未改动文件分析缓存：
            {session.reusedUnchangedCount} 个。
          </div>
        )}

        <div style={{ maxHeight: 320, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
          {session.items.map((item, idx) => (
            <div
              key={item.id}
              style={{
                padding: 10,
                borderRadius: 8,
                background: 'var(--card)',
                border: '1px solid var(--border)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10
              }}
            >
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="truncate" style={{ fontSize: 12.5, fontWeight: 600 }}>
                  EP{item.existingEpisode} · {item.existingName}
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                  现有 {clock(item.existingDuration)} ({item.existingWidth}×{item.existingHeight}) → 新文件{' '}
                  {clock(item.incomingSource.duration)} ({item.incomingSource.width}×{item.incomingSource.height})
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {item.canPreserveAnalysis && item.action === '覆盖原集' && (
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
                    <input
                      type="checkbox"
                      checked={item.preserveAnalysis}
                      onChange={(e) => {
                        const next = [...session.items];
                        next[idx] = { ...item, preserveAnalysis: e.target.checked };
                        setSession({ ...session, items: next });
                      }}
                    />
                    保留已分析高光
                  </label>
                )}

                <select
                  className="dc-select"
                  value={item.action}
                  onChange={(e) => {
                    const next = [...session.items];
                    next[idx] = { ...item, action: e.target.value as ImportConflictAction };
                    setSession({ ...session, items: next });
                  }}
                >
                  {IMPORT_CONFLICT_ACTIONS.map((a) => (
                    <option key={a} value={a}>{a}</option>
                  ))}
                </select>
              </div>
            </div>
          ))}
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button
            className="dc-btn"
            disabled={submitting}
            onClick={async () => {
              if (submitting) return;
              setSubmitting(true);
              try {
                await runStudioAction(() => window.dramacut.cancelImportConflicts());
              } finally {
                setSubmitting(false);
              }
            }}
          >
            放弃冲突导入
          </button>
          <button
            className="dc-btn dc-btn-primary"
            disabled={submitting}
            onClick={async () => {
              if (submitting) return;
              setSubmitting(true);
              try {
                await runStudioAction(() => window.dramacut.resolveImportConflicts(session));
              } finally {
                setSubmitting(false);
              }
            }}
          >
            确认处理并导入
          </button>
        </div>
      </div>
    </div>
  );
};

const ExportPlayerModal: React.FC = () => {
  const target = useStudioStore((s) => s.exportPlayerRecord);
  const setTarget = useStudioStore((s) => s.setExportPlayerRecord);
  const setActiveModule = useStudioStore((s) => s.setActiveModule);

  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTarget(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [target, setTarget]);

  if (!target) return null;
  const { record, projectID } = target;

  return (
    <div className="dc-modal-backdrop" onClick={() => setTarget(null)}>
      <div className="dc-modal" onClick={(e) => e.stopPropagation()} style={{ width: 520, padding: 14, gap: 10 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong className="truncate" style={{ fontSize: 13.5 }}>{record.title}</strong>
          <button onClick={() => setTarget(null)}><X size={16} /></button>
        </div>
        <div style={{ height: 480, background: '#05070B', borderRadius: 8, overflow: 'hidden' }}>
          <video
            src={toMediaURL(record.path)}
            controls
            autoPlay
            style={{ width: '100%', height: '100%', objectFit: 'contain' }}
          />
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
            {record.styleLabel} · {clock(record.duration)} · {record.width}×{record.height}
          </span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              className="dc-btn dc-btn-xs"
              onClick={() => void window.dramacut.openInFileManager(record.path, true).catch(() => {})}
            >
              <FolderOpen size={12} />
              打开位置
            </button>
            <button
              className="dc-btn dc-btn-primary dc-btn-xs"
              onClick={async () => {
                const snap = await runStudioAction(() =>
                  window.dramacut.sendExportRecordToEffects(record, projectID)
                );
                if (snap) {
                  setTarget(null);
                  setActiveModule('effects');
                }
              }}
            >
              <Wand2 size={12} />
              送去加特效
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

const IssueAlertModal: React.FC = () => {
  const issue = useStudioStore((s) => s.snapshot?.issue ?? '');

  useEffect(() => {
    if (!issue) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        void runStudioAction(() => window.dramacut.clearIssue());
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [issue]);

  if (!issue) return null;

  return (
    <div className="dc-modal-backdrop" onClick={() => void runStudioAction(() => window.dramacut.clearIssue())}>
      <div className="dc-modal" onClick={(e) => e.stopPropagation()} style={{ width: 420, padding: 16, gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <AlertTriangle size={18} color="var(--warning)" />
          <strong style={{ fontSize: 14 }}>操作提示</strong>
        </div>
        <div style={{ fontSize: 12.5, lineHeight: 1.5, color: 'var(--text-secondary)', wordBreak: 'break-word', whiteSpace: 'pre-wrap' }}>
          {issue}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button
            className="dc-btn dc-btn-primary"
            onClick={() => void runStudioAction(() => window.dramacut.clearIssue())}
          >
            我知道了
          </button>
        </div>
      </div>
    </div>
  );
};
