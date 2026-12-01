import React, { useEffect, useMemo, useRef, useState } from 'react';
import { isComposingEvent } from '@shared/shortcuts';
import {
  AlertTriangle,
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronUp,
  FolderOpen,
  Loader2,
  Play,
  Settings2,
  Sparkles,
  Trash2,
  Wand2,
  X
} from 'lucide-react';
import {
  DRAMA_FOCUS_STYLES,
  DRAMA_FOCUS_SUBTITLES,
  IMPORT_CONFLICT_ACTIONS,
  type AnalysisCostEstimate,
  type AnalysisVisionDetail,
  type DramaFocusStyle,
  type ImportConflictAction,
  type ImportConflictSession
} from '@shared/types';
import {
  DRAMA_FOCUS_STYLE_PROFILES,
  hasPromptSnippet,
  normalizeDramaFocusStyle,
  orderedChipsForStyle,
  togglePromptSnippet
} from '@shared/analysis-config';
import { clock, toMediaURL } from '@shared/theme';
import {
  DEFAULT_PROJECT_NAME,
  getProjectExportDirPreview,
  isProjectNameTaken,
  sanitizeProjectFolderName
} from '@shared/export-naming';
import {
  formatIPCError,
  getCheckedSourceIDs,
  getCurrentProject,
  hasBlockingIssue,
  requestConfirm,
  runStudioAction,
  useStudioStore
} from '../store/useStudioStore';

export const AppModals: React.FC = () => {
  return (
    <>
      <NewProjectModal />
      <RenameProjectModal />
      <AnalysisModal />
      <ImportConflictModal />
      <ExportPlayerModal />
      <IssueAlertModal />
      <GlobalConfirmModal />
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
      if (isComposingEvent(e)) return;
      const st = useStudioStore.getState();
      if (st.confirmDialog || st.showSettingsModal || hasBlockingIssue(st)) return;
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
      if (snap && !snap.issue && !snap.locked) {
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
          maxLength={120}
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
      if (isComposingEvent(e)) return;
      const st = useStudioStore.getState();
      if (st.confirmDialog || st.showSettingsModal || hasBlockingIssue(st)) return;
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
      if (snap && !snap.issue && !snap.locked) {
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
          maxLength={120}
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

const EMPTY_ESTIMATE: AnalysisCostEstimate = {
  voice: 0,
  vision: 0,
  director: 0,
  total: 0,
  lowTotal: 0,
  highTotal: 0,
  cnyRate: 7.2,
  episodesCount: 0,
  windowsCount: 0,
  estimatedFrames: 0,
  voiceProviderLabel: '',
  visionModelLabel: '',
  pricingSource: 'catalog',
  calibratedFromEpisodes: 0,
  currentProjectSpent: 0,
  breakdown: {
    voice: 0,
    textScreen: 0,
    visualReview: 0,
    director: 0
  }
};

function fmtUSD(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return '$0.000';
  if (v < 0.0005) return '<$0.001';
  return `$${v.toFixed(3)}`;
}

function fmtCNY(usd: number, rate: number): string {
  const cny = Math.max(0, usd * (rate || 7.2));
  if (cny <= 0) return '¥0.00';
  if (cny < 0.01) return '<¥0.01';
  return `¥${cny.toFixed(2)}`;
}

const AnalysisModal: React.FC = () => {
  const snapshot = useStudioStore((s) => s.snapshot);
  const open = useStudioStore((s) => s.showAnalysisModal);
  const setOpen = useStudioStore((s) => s.setShowAnalysisModal);
  const openSettings = useStudioStore((s) => s.openSettings);
  const checkedMap = useStudioStore((s) => s.checkedSourceMap);

  const project = getCurrentProject(snapshot);
  const [includeAnalyzed, setIncludeAnalyzed] = useState(false);
  const [keepTranscript, setKeepTranscript] = useState(true);
  const [focusStyle, setFocusStyle] = useState<DramaFocusStyle>(
    normalizeDramaFocusStyle(project?.focusStyle)
  );
  const [customPrompt, setCustomPrompt] = useState(project?.customFocusPrompt ?? '');
  const [storyContext, setStoryContext] = useState(project?.storyContext ?? '');
  const [visionDetail, setVisionDetail] = useState<AnalysisVisionDetail>(
    project?.analysisVisionDetail ?? 'standard'
  );
  const [budget, setBudget] = useState(String(project?.budget ?? 1));
  const [estimate, setEstimate] = useState<AnalysisCostEstimate>(EMPTY_ESTIMATE);
  const [estimateError, setEstimateError] = useState(false);
  const [estimateLoading, setEstimateLoading] = useState(false);
  const [estimateRetryTick, setEstimateRetryTick] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [showRubric, setShowRubric] = useState(false);
  const [showAllChips, setShowAllChips] = useState(false);
  const [polishing, setPolishing] = useState(false);
  const [polishNotice, setPolishNotice] = useState('');
  const [savingPreset, setSavingPreset] = useState(false);
  const [presetSubmitting, setPresetSubmitting] = useState(false);
  const [presetName, setPresetName] = useState('');
  const [selectedPresetID, setSelectedPresetID] = useState('');
  const openSessionRef = useRef(0);

  const checkedIDs = getCheckedSourceIDs(project, checkedMap);
  const presets = snapshot?.library.sharedAnalysisPromptPresets ?? [];
  const activeProfile = DRAMA_FOCUS_STYLE_PROFILES[normalizeDramaFocusStyle(focusStyle)];
  const orderedChips = useMemo(() => orderedChipsForStyle(focusStyle), [focusStyle]);
  const visibleChips = showAllChips ? orderedChips : orderedChips.slice(0, 6);
  const recommendedChipSet = useMemo(
    () => new Set(activeProfile.recommendedChipIds),
    [activeProfile]
  );

  useEffect(() => {
    openSessionRef.current += 1;
    if (!open || !project) return;
    setIncludeAnalyzed(false);
    setKeepTranscript(true);
    setFocusStyle(normalizeDramaFocusStyle(project.focusStyle));
    setCustomPrompt(project.customFocusPrompt ?? '');
    setStoryContext(project.storyContext ?? '');
    setVisionDetail(project.analysisVisionDetail === 'high' ? 'high' : 'standard');
    setBudget(String(project.budget));
    setEstimate(EMPTY_ESTIMATE);
    setEstimateError(false);
    setEstimateLoading(false);
    setSubmitting(false);
    setPolishing(false);
    setPolishNotice('');
    setShowRubric(false);
    setShowAllChips(false);
    setSavingPreset(false);
    setPresetSubmitting(false);
    setPresetName('');
    setSelectedPresetID('');
  }, [open, project?.id]);

  useEffect(() => {
    if (!open || !project) return;
    let cancelled = false;
    setEstimateLoading(true);
    const timer = setTimeout(() => {
      void window.dramacut
        .estimateAnalysis(checkedIDs, includeAnalyzed, keepTranscript, {
          visionDetail,
          focusStyle,
          customFocusPrompt: customPrompt,
          storyContext
        })
        .then((res) => {
          if (!cancelled) {
            setEstimate(res);
            setEstimateError(false);
            setEstimateLoading(false);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setEstimate(EMPTY_ESTIMATE);
            setEstimateError(true);
            setEstimateLoading(false);
          }
        });
    }, 80);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    open,
    project?.id,
    checkedIDs.join(','),
    includeAnalyzed,
    keepTranscript,
    visionDetail,
    focusStyle,
    customPrompt,
    storyContext,
    snapshot?.voiceSettings,
    estimateRetryTick
  ]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (isComposingEvent(e)) return;
      const st = useStudioStore.getState();
      if (st.confirmDialog || st.showSettingsModal || hasBlockingIssue(st)) return;
      if (e.key === 'Escape' && !submitting && !polishing) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, submitting, polishing, setOpen]);

  if (!open || !project) return null;

  const trimmedBudget = budget.trim();
  const parsedBudget = trimmedBudget === '' ? NaN : Number(trimmedBudget);
  const budgetInvalid =
    !Number.isFinite(parsedBudget) || parsedBudget < 0.5 || parsedBudget > 100000;
  const numericBudget = budgetInvalid ? 0 : parsedBudget;
  const projectedTotalWithPrior = estimate.currentProjectSpent + estimate.highTotal;
  const budgetTooLow =
    !budgetInvalid &&
    estimate.episodesCount > 0 &&
    estimate.pricingSource !== 'free' &&
    numericBudget > 0 &&
    projectedTotalWithPrior > numericBudget;
  const recommendedBudget = Math.max(
    0.5,
    Math.min(100000, Math.ceil((estimate.currentProjectSpent + estimate.highTotal * 1.35) * 10) / 10)
  );

  const handlePolish = async () => {
    if (polishing) return;
    const session = openSessionRef.current;
    const originProjectID = project.id;
    setPolishing(true);
    setPolishNotice('');
    try {
      const res = await window.dramacut.polishAnalysisFocusPrompt({
        focusStyle,
        draft: customPrompt,
        storyContext
      });
      if (
        openSessionRef.current !== session ||
        getCurrentProject(useStudioStore.getState().snapshot)?.id !== originProjectID
      ) {
        return;
      }
      if (res.polished) {
        setCustomPrompt(res.polished);
        setPolishNotice(
          res.usedAI
            ? `已由 AI 润色为结构化指令（约 ${fmtUSD(res.cost)}）`
            : '未配置云端密钥，已按风格规则生成标准选段指令'
        );
      }
    } catch (err) {
      if (
        openSessionRef.current === session &&
        getCurrentProject(useStudioStore.getState().snapshot)?.id === originProjectID
      ) {
        setPolishNotice(`润色失败：${formatIPCError(err)}`);
      }
    } finally {
      if (openSessionRef.current === session) {
        setPolishing(false);
      }
    }
  };

  const handleSavePreset = async () => {
    const clean = presetName.trim();
    if (!clean || presetSubmitting) return;
    setPresetSubmitting(true);
    try {
      const snap = await runStudioAction(() =>
        window.dramacut.saveAnalysisPromptPreset({
          name: clean,
          focusStyle,
          storyContext,
          customFocusPrompt: customPrompt
        })
      );
      if (snap && !snap.issue) {
        setSavingPreset(false);
        setPresetName('');
        setPolishNotice(`已保存模板「${clean}」`);
      }
    } finally {
      setPresetSubmitting(false);
    }
  };

  const handleApplyPreset = (presetID: string) => {
    setSelectedPresetID(presetID);
    const hit = presets.find((p) => p.id === presetID);
    if (!hit) return;
    setFocusStyle(normalizeDramaFocusStyle(hit.focusStyle));
    setCustomPrompt(hit.customFocusPrompt ?? '');
    if (hit.storyContext) setStoryContext(hit.storyContext);
    setPolishNotice(`已套用模板「${hit.name}」`);
  };

  const handleStart = async () => {
    if (submitting || polishing || budgetInvalid || checkedIDs.length === 0) return;
    const curSnap = useStudioStore.getState().snapshot;
    const isProjectAnalyzing = Boolean(
      curSnap?.taskQueue.some((t) => t.projectID === project.id && t.payload.kind === 'analyze')
    );
    setSubmitting(true);
    try {
      if (!curSnap?.locked && !isProjectAnalyzing) {
        const snap1 = await runStudioAction(() =>
          window.dramacut.updateProject({
            focusStyle,
            customFocusPrompt: customPrompt,
            storyContext,
            analysisVisionDetail: visionDetail,
            budget: parsedBudget
          })
        );
        if (!snap1 || snap1.issue) return;
      }
      const snap2 = await runStudioAction(() =>
        window.dramacut.enqueueAnalyze({
          checkedIDs,
          includeAnalyzed,
          keepTranscript
        })
      );
      if (snap2 && !snap2.issue) {
        setOpen(false);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const pricingBadgeText =
    estimate.pricingSource === 'free'
      ? '订阅/免费网关'
      : estimate.pricingSource === 'custom'
        ? '自定义单价'
        : estimate.pricingSource === 'fallback'
          ? '参考估算价'
          : '内置精准单价';

  return (
    <div className="dc-modal-backdrop" onClick={() => { if (!submitting && !polishing) setOpen(false); }}>
      <div
        className="dc-modal"
        onClick={(e) => e.stopPropagation()}
        style={{ width: 620, maxHeight: '88vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
      >
        {/* Header */}
        <div
          style={{
            flexShrink: 0,
            padding: '12px 16px',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <strong style={{ fontSize: 14.5 }}>
              配置并启动 AI 剧集分析 ({checkedIDs.length} 集已勾选)
            </strong>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              className="dc-btn dc-btn-xs"
              title="打开 AI 接口与计费单价设置"
              onClick={() => openSettings('ai', 'apiOnly')}
              style={{ fontSize: 11, color: 'var(--text-secondary)' }}
            >
              <Settings2 size={11} />
              接口与单价
            </button>
            <button disabled={submitting || polishing} onClick={() => setOpen(false)}>
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            padding: '12px 16px',
            display: 'flex',
            flexDirection: 'column',
            gap: 11
          }}
        >
          {/* 1. Focus Style Grid (2x4 symmetric) */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 12, fontWeight: 600 }}>爆款取材风格</span>
              <button
                type="button"
                onClick={() => setShowRubric((v) => !v)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 3,
                  fontSize: 11,
                  color: 'var(--text-secondary)',
                  background: 'transparent',
                  border: 'none',
                  cursor: 'pointer',
                  padding: 0
                }}
              >
                <span>{showRubric ? '收起风格规则' : '查看风格决策卡'}</span>
                {showRubric ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
              </button>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              {DRAMA_FOCUS_STYLES.map((style) => {
                const prof = DRAMA_FOCUS_STYLE_PROFILES[style];
                const selected = focusStyle === style;
                return (
                  <button
                    key={style}
                    type="button"
                    onClick={() => setFocusStyle(style)}
                    style={{
                      padding: '7px 9px',
                      borderRadius: 7,
                      textAlign: 'left',
                      background: selected
                        ? 'color-mix(in srgb, var(--accent) 15%, transparent)'
                        : 'var(--card)',
                      border: selected ? '1px solid var(--accent)' : '1px solid var(--border)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 2
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <span style={{ fontSize: 12, fontWeight: 600 }}>{style}</span>
                      <span
                        style={{
                          fontSize: 10,
                          padding: '1px 5px',
                          borderRadius: 4,
                          background: selected
                            ? 'color-mix(in srgb, var(--accent) 22%, transparent)'
                            : 'var(--panel)',
                          color: selected ? 'var(--accent)' : 'var(--text-tertiary)'
                        }}
                      >
                        {prof.badge}
                      </span>
                    </div>
                    <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)', lineHeight: 1.35 }}>
                      {DRAMA_FOCUS_SUBTITLES[style]}
                    </div>
                  </button>
                );
              })}
            </div>

            {showRubric && (
              <div
                style={{
                  padding: '8px 10px',
                  borderRadius: 7,
                  background: 'var(--panel)',
                  border: '1px solid var(--border)',
                  fontSize: 11,
                  lineHeight: 1.5,
                  color: 'var(--text-secondary)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 3
                }}
              >
                <div>
                  <strong style={{ color: 'var(--text-primary)' }}>必抓目标：</strong>
                  {activeProfile.targets.join('；')}
                </div>
                <div>
                  <strong style={{ color: 'var(--text-primary)' }}>切点要求：</strong>
                  {activeProfile.cutRule}
                </div>
                <div>
                  <strong style={{ color: 'var(--text-primary)' }}>自动排除：</strong>
                  {activeProfile.exclusions.join('、')}
                </div>
                <div>
                  <strong style={{ color: 'var(--text-primary)' }}>联动编导：</strong>
                  成片方案自动适配为「{activeProfile.directorPlans.map((p) => p.name).join(' / ')}」
                </div>
              </div>
            )}
          </div>

          {/* 2. Optional Story / Character Context */}
          <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontWeight: 600 }}>剧情与人物背景（可选）</span>
              <span style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
                外语剧/反转剧填写一句人物身份，识别更准
              </span>
            </span>
            <input
              className="dc-input"
              maxLength={8000}
              placeholder="例如：穿保洁服的女主其实是隐藏首富千金，西装男主是她失散多年的哥哥…"
              value={storyContext}
              onChange={(e) => setStoryContext(e.target.value)}
            />
          </label>

          {/* 3. Custom Focus Prompt + Presets + Quick Chips + AI Polish */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 12, fontWeight: 600 }}>补充选段偏好指令（高优先级）</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                {presets.length > 0 && (
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                    <select
                      className="dc-select"
                      style={{ height: 24, fontSize: 11, padding: '0 6px', maxWidth: 130 }}
                      value={selectedPresetID}
                      onChange={(e) => handleApplyPreset(e.target.value)}
                    >
                      <option value="">套用常用模板…</option>
                      {presets.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.focusStyle})
                        </option>
                      ))}
                    </select>
                    {selectedPresetID && (
                      <button
                        type="button"
                        className="dc-btn dc-btn-xs"
                        title="删除选中模板"
                        onClick={async () => {
                          await runStudioAction(() =>
                            window.dramacut.deleteAnalysisPromptPreset(selectedPresetID)
                          );
                          setSelectedPresetID('');
                        }}
                      >
                        <Trash2 size={11} />
                      </button>
                    )}
                  </div>
                )}
                <button
                  type="button"
                  className="dc-btn dc-btn-xs"
                  onClick={() => {
                    setSavingPreset((v) => !v);
                    if (!presetName) setPresetName(`${focusStyle}模板`);
                  }}
                  title="把当前风格与指令存为跨项目模板"
                >
                  <BookmarkPlus size={11} />
                  存模板
                </button>
                <button
                  type="button"
                  className="dc-btn dc-btn-xs"
                  disabled={polishing}
                  onClick={() => void handlePolish()}
                  title="把大白话自动润色为包含抓点、切点与排除项的专业指令"
                >
                  {polishing ? <Loader2 size={11} className="dc-spin" /> : <Sparkles size={11} />}
                  AI 润色
                </button>
                {customPrompt.trim() && (
                  <button
                    type="button"
                    className="dc-btn dc-btn-xs"
                    onClick={() => {
                      setCustomPrompt('');
                      setPolishNotice('');
                    }}
                  >
                    清空
                  </button>
                )}
              </div>
            </div>

            {savingPreset && (
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input
                  className="dc-input"
                  maxLength={80}
                  disabled={presetSubmitting}
                  style={{ flex: 1, height: 26, fontSize: 11.5 }}
                  placeholder="输入模板名称（如：欧美霸总买量通用）…"
                  value={presetName}
                  onChange={(e) => setPresetName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) void handleSavePreset();
                  }}
                />
                <button
                  type="button"
                  className="dc-btn dc-btn-xs dc-btn-primary"
                  disabled={presetSubmitting || !presetName.trim()}
                  onClick={() => void handleSavePreset()}
                >
                  {presetSubmitting ? '保存中…' : '保存'}
                </button>
                <button
                  type="button"
                  className="dc-btn dc-btn-xs"
                  disabled={presetSubmitting}
                  onClick={() => setSavingPreset(false)}
                >
                  取消
                </button>
              </div>
            )}

            <textarea
              className="dc-input"
              rows={3}
              maxLength={8000}
              placeholder={activeProfile.placeholder}
              value={customPrompt}
              onChange={(e) => setCustomPrompt(e.target.value)}
              style={{ lineHeight: 1.45 }}
            />

            {polishNotice && (
              <div style={{ fontSize: 11, color: 'var(--accent)' }}>{polishNotice}</div>
            )}

            {/* Quick Preference Chips */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, alignItems: 'center' }}>
              {visibleChips.map((chip) => {
                const active = hasPromptSnippet(customPrompt, chip.snippet);
                const isRec = recommendedChipSet.has(chip.id);
                return (
                  <button
                    key={chip.id}
                    type="button"
                    title={chip.snippet}
                    onClick={() => setCustomPrompt((prev) => togglePromptSnippet(prev, chip.snippet))}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 3,
                      padding: '3px 7px',
                      borderRadius: 999,
                      fontSize: 11,
                      cursor: 'pointer',
                      background: active
                        ? 'color-mix(in srgb, var(--accent) 18%, transparent)'
                        : 'var(--card)',
                      border: active ? '1px solid var(--accent)' : '1px solid var(--border)',
                      color: active ? 'var(--accent)' : 'var(--text-secondary)'
                    }}
                  >
                    {active ? <Check size={10} /> : isRec ? <span style={{ color: 'var(--accent)' }}>★</span> : <span>+</span>}
                    <span>{chip.label}</span>
                  </button>
                );
              })}
              {orderedChips.length > 6 && (
                <button
                  type="button"
                  onClick={() => setShowAllChips((v) => !v)}
                  style={{
                    fontSize: 11,
                    color: 'var(--text-tertiary)',
                    background: 'transparent',
                    border: 'none',
                    cursor: 'pointer',
                    padding: '2px 4px'
                  }}
                >
                  {showAllChips ? '收起标签' : `更多(${orderedChips.length - 6})`}
                </button>
              )}
            </div>
          </div>

          {/* 4. Reanalysis & Vision Detail Options */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 8,
              padding: '6px 0'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={includeAnalyzed}
                  onChange={(e) => setIncludeAnalyzed(e.target.checked)}
                />
                重分析已出高光的剧集
              </label>
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 5,
                  fontSize: 12,
                  cursor: includeAnalyzed ? 'pointer' : 'not-allowed',
                  opacity: includeAnalyzed ? 1 : 0.55
                }}
              >
                <input
                  type="checkbox"
                  disabled={!includeAnalyzed}
                  checked={keepTranscript}
                  onChange={(e) => setKeepTranscript(e.target.checked)}
                />
                重分析时复用已有台词
              </label>
            </div>

            <div
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
              title="精细模式对候选高光以 720p 高清细节看图、10 秒抽背景帧，适合抓黑卡/手机转账/短信小字与微表情"
            >
              <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>识图精度</span>
              <div
                style={{
                  display: 'inline-flex',
                  borderRadius: 6,
                  border: '1px solid var(--border)',
                  overflow: 'hidden'
                }}
              >
                {(
                  [
                    ['standard', '标准省流'],
                    ['high', '精细看图']
                  ] as const
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setVisionDetail(mode)}
                    style={{
                      padding: '3px 8px',
                      fontSize: 11,
                      border: 'none',
                      cursor: 'pointer',
                      background:
                        visionDetail === mode
                          ? 'color-mix(in srgb, var(--accent) 20%, transparent)'
                          : 'var(--card)',
                      color: visionDetail === mode ? 'var(--accent)' : 'var(--text-secondary)',
                      fontWeight: visionDetail === mode ? 600 : 400
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* 5. Accurate Cost Breakdown & Budget Box */}
          <div
            style={{
              padding: '9px 11px',
              borderRadius: 8,
              background: 'var(--card)',
              border: budgetTooLow ? '1px solid var(--warning)' : '1px solid var(--border)',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              fontSize: 12
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, flexWrap: 'wrap' }}>
                <span>预计成本：</span>
                <strong className="mono" style={{ fontSize: 14, color: 'var(--accent)' }}>
                  {fmtUSD(estimate.total)}
                </strong>
                <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                  (约 {fmtCNY(estimate.total, estimate.cnyRate)})
                </span>
                {estimate.total > 0 && estimate.pricingSource !== 'free' && (
                  <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
                    区间 {fmtUSD(estimate.lowTotal)}–{fmtUSD(estimate.highTotal)}
                  </span>
                )}
              </div>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <span style={{ fontSize: 11.5 }}>单项目预算上限 ($)</span>
                <input
                  type="number"
                  step="0.5"
                  min="0.5"
                  max="100000"
                  className="dc-input mono"
                  style={{
                    width: 78,
                    borderColor: budgetInvalid ? 'var(--danger)' : undefined
                  }}
                  value={budget}
                  onChange={(e) => setBudget(e.target.value)}
                />
              </label>
            </div>

            {budgetInvalid && (
              <div style={{ fontSize: 11, color: 'var(--danger)' }}>
                请输入有效预算上限（$0.50 – $100000 之间的数字）
              </div>
            )}

            {estimateError && (
              <div
                style={{
                  fontSize: 11,
                  color: 'var(--warning)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8
                }}
              >
                <span>
                  成本预估暂不可用（接口或状态读取异常），仍可直接点击「立即加入队列」启动分析
                </span>
                <button
                  type="button"
                  className="dc-btn dc-btn-xs"
                  disabled={estimateLoading}
                  onClick={() => setEstimateRetryTick((n) => n + 1)}
                >
                  {estimateLoading ? '估算中…' : '重试估算'}
                </button>
              </div>
            )}

            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 6,
                fontSize: 11,
                color: 'var(--text-secondary)'
              }}
            >
              <span className="mono">
                语音 {fmtUSD(estimate.breakdown.voice)} + 初筛 {fmtUSD(estimate.breakdown.textScreen)} + 视觉{' '}
                {fmtUSD(estimate.breakdown.visualReview)} + 编导 {fmtUSD(estimate.breakdown.director)}
              </span>
              <span style={{ color: 'var(--text-tertiary)' }}>
                待分析 {estimate.episodesCount} 集 · {estimate.windowsCount} 窗口 · 约 {estimate.estimatedFrames} 帧
              </span>
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 6,
                fontSize: 10.5,
                color: 'var(--text-tertiary)'
              }}
            >
              <span className="truncate">
                {estimate.voiceProviderLabel || 'ASR'} · {estimate.visionModelLabel || 'Vision'}
              </span>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <span
                  style={{
                    padding: '1px 5px',
                    borderRadius: 4,
                    background: 'var(--panel)',
                    color:
                      estimate.pricingSource === 'fallback'
                        ? 'var(--warning)'
                        : 'var(--text-secondary)'
                  }}
                >
                  {pricingBadgeText}
                </span>
                {estimate.calibratedFromEpisodes > 0 && (
                  <span
                    style={{
                      padding: '1px 5px',
                      borderRadius: 4,
                      background: 'color-mix(in srgb, var(--success) 16%, transparent)',
                      color: 'var(--success)'
                    }}
                  >
                    已按 {estimate.calibratedFromEpisodes} 集实测校准
                  </span>
                )}
                {estimate.currentProjectSpent > 0 && (
                  <span>本项目已花 {fmtUSD(estimate.currentProjectSpent)}</span>
                )}
              </div>
            </div>

            {budgetTooLow && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  padding: '5px 8px',
                  borderRadius: 6,
                  background: 'color-mix(in srgb, var(--warning) 14%, transparent)',
                  color: 'var(--warning)',
                  fontSize: 11
                }}
              >
                <span>
                  本项目累计+本次上限约 {fmtUSD(projectedTotalWithPrior)}，可能超出预算（${numericBudget.toFixed(2)}）导致中途暂停
                </span>
                <button
                  type="button"
                  className="dc-btn dc-btn-xs"
                  onClick={() => setBudget(String(recommendedBudget))}
                >
                  设为 ${recommendedBudget.toFixed(1)}
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div
          style={{
            flexShrink: 0,
            padding: '10px 16px',
            borderTop: '1px solid var(--border)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8
          }}
        >
          <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
            {budgetInvalid
              ? '请先修正有效的预算上限'
              : estimateError
                ? '成本预估暂不可用，仍可直接加入分析队列'
                : estimate.episodesCount === 0
                  ? '所选剧集均已分析，如需重跑请勾选「重分析已出高光的剧集」'
                  : `将按「${focusStyle}」提取高光并自动生成匹配风格的混剪方案`}
          </span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="dc-btn" disabled={submitting || polishing} onClick={() => setOpen(false)}>取消</button>
            <button
              className="dc-btn dc-btn-primary"
              disabled={
                submitting ||
                polishing ||
                budgetInvalid ||
                checkedIDs.length === 0 ||
                (!estimateError && estimate.episodesCount === 0)
              }
              onClick={() => void handleStart()}
            >
              <Play size={12} fill="currentColor" />
              立即加入队列
            </button>
          </div>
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

  useEffect(() => {
    if (!session) return;
    const onKey = (e: KeyboardEvent) => {
      if (isComposingEvent(e)) return;
      const st = useStudioStore.getState();
      if (st.confirmDialog || st.showSettingsModal || hasBlockingIssue(st)) return;
      if (e.key === 'Escape' && !submitting) {
        e.preventDefault();
        setSubmitting(true);
        void runStudioAction(() => window.dramacut.cancelImportConflicts()).finally(() => {
          setSubmitting(false);
        });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [session, submitting]);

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
              <button
                key={a}
                className="dc-btn dc-btn-xs"
                disabled={submitting}
                onClick={() => setAllAction(a)}
              >
                全部「{a}」
              </button>
            ))}
          </div>
        </div>

        {(session.alreadyImportedCount > 0 || session.reusedUnchangedCount > 0) && (
          <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
            本批已直接导入无冲突新集：{session.alreadyImportedCount} 个；已自动跳过同文件重复：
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
                      disabled={submitting}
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
                  disabled={submitting}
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
  const [sending, setSending] = useState(false);
  const [videoSrc, setVideoSrc] = useState('');
  const proxyAttemptedRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!target) {
      setSending(false);
      setVideoSrc('');
      proxyAttemptedRef.current = null;
      return;
    }
    setVideoSrc(toMediaURL(target.record.path));
    proxyAttemptedRef.current = null;
  }, [target]);

  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => {
      if (isComposingEvent(e)) return;
      const st = useStudioStore.getState();
      if (st.confirmDialog || st.showSettingsModal || hasBlockingIssue(st)) return;
      if (e.key === 'Escape' && !sending) setTarget(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [target, sending, setTarget]);

  if (!target) return null;
  const { record, projectID } = target;

  return (
    <div className="dc-modal-backdrop" onClick={() => { if (!sending) setTarget(null); }}>
      <div className="dc-modal" onClick={(e) => e.stopPropagation()} style={{ width: 520, padding: 14, gap: 10 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0 }}>
          <strong className="truncate" style={{ fontSize: 13.5 }}>{record.title}</strong>
          <button disabled={sending} onClick={() => setTarget(null)}><X size={16} /></button>
        </div>
        <div
          style={{
            height: 'min(480px, calc(85vh - 150px))',
            minHeight: 180,
            background: '#05070B',
            borderRadius: 8,
            overflow: 'hidden',
            flexShrink: 1
          }}
        >
          <video
            src={videoSrc || toMediaURL(record.path)}
            controls
            autoPlay
            onError={() => {
              // Auto-fallback to Chromium-playable H.264 proxy for HEVC/ProRes files (QA-P3-09)
              if (proxyAttemptedRef.current === record.path) return;
              proxyAttemptedRef.current = record.path;
              const reqPath = record.path;
              void window.dramacut
                .resolvePlayableOverlayProxy(reqPath, false)
                .then((proxyPath) => {
                  if (!mountedRef.current || proxyAttemptedRef.current !== reqPath || !proxyPath) return;
                  const nextUrl = toMediaURL(proxyPath);
                  if (nextUrl !== (videoSrc || toMediaURL(reqPath))) {
                    setVideoSrc(nextUrl);
                  }
                })
                .catch(() => {
                  // ignore proxy failure
                });
            }}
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
              disabled={sending}
              onClick={async () => {
                if (sending) return;
                setSending(true);
                try {
                  const snap = await runStudioAction(() =>
                    window.dramacut.sendExportRecordToEffects(record, projectID)
                  );
                  if (snap && !snap.issue && !snap.locked) {
                    setTarget(null);
                    setActiveModule('effects');
                  }
                } finally {
                  setSending(false);
                }
              }}
            >
              <Wand2 size={12} />
              {sending ? '送入中…' : '送去加特效'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

const IssueAlertModal: React.FC = () => {
  const issue = useStudioStore((s) => s.snapshot?.issue ?? '');
  const locked = useStudioStore((s) => Boolean(s.snapshot?.locked));
  const lockedModalDismissed = useStudioStore((s) => s.lockedModalDismissed);
  const setLockedModalDismissed = useStudioStore((s) => s.setLockedModalDismissed);
  const [resetting, setResetting] = useState(false);

  const visible = Boolean(issue) && !(locked && lockedModalDismissed);

  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => {
      if (isComposingEvent(e)) return;
      if (e.key !== 'Escape') return;
      // Let GlobalConfirmModal take precedence when open above IssueAlertModal
      if (useStudioStore.getState().confirmDialog) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (locked) {
        setLockedModalDismissed(true);
      } else {
        void runStudioAction(() => window.dramacut.clearIssue());
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [visible, locked, setLockedModalDismissed]);

  if (!visible) return null;

  const dismiss = () => {
    if (locked) {
      setLockedModalDismissed(true);
    } else {
      void runStudioAction(() => window.dramacut.clearIssue());
    }
  };

  return (
    <div
      className="dc-modal-backdrop"
      role="dialog"
      aria-modal="true"
      style={{ zIndex: 1200 }}
      onClick={dismiss}
    >
      <div
        className="dc-modal"
        onClick={(e) => e.stopPropagation()}
        style={{ width: locked ? 480 : 420, padding: 16, gap: 12 }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <AlertTriangle size={18} color={locked ? 'var(--danger)' : 'var(--warning)'} />
          <strong style={{ fontSize: 14 }}>
            {locked ? '本地项目库损坏（已进入只读保护）' : '操作提示'}
          </strong>
        </div>
        <div
          style={{
            fontSize: 12.5,
            lineHeight: 1.55,
            color: 'var(--text-secondary)',
            wordBreak: 'break-word',
            whiteSpace: 'pre-wrap'
          }}
        >
          {issue}
        </div>
        {locked ? (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="dc-btn dc-btn-sm"
              onClick={() => void window.dramacut.openStorageFolder?.()}
            >
              <FolderOpen size={13} />
              打开数据目录
            </button>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="dc-btn dc-btn-sm dc-btn-danger"
                disabled={resetting}
                onClick={async () => {
                  const ok = await requestConfirm({
                    title: '备份损坏文件并新建空项目库',
                    message: '确定将损坏的 library.json 备份为 .corrupt 文件并初始化新的空项目库吗？',
                    detail: '原始损坏文件与磁盘上的视频素材、已导出成片均会完整保留，不会删除。',
                    confirmLabel: '备份并重建空库',
                    danger: true
                  });
                  if (!ok) return;
                  setResetting(true);
                  try {
                    if (window.dramacut.resetCorruptLibrary) {
                      await runStudioAction(() => window.dramacut.resetCorruptLibrary!());
                    }
                  } finally {
                    setResetting(false);
                  }
                }}
              >
                {resetting ? '恢复中…' : '备份损坏文件并重置空库'}
              </button>
              <button type="button" className="dc-btn dc-btn-sm dc-btn-primary" onClick={dismiss}>
                暂以只读查看
              </button>
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button type="button" className="dc-btn dc-btn-primary" onClick={dismiss}>
              我知道了
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

const GlobalConfirmModal: React.FC = () => {
  const dialog = useStudioStore((s) => s.confirmDialog);
  const resolveConfirmDialog = useStudioStore((s) => s.resolveConfirmDialog);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const confirmBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!dialog) return;
    // Focus safely after paint: destructive confirmations default to Cancel to prevent accidental Enter deletion
    const raf = requestAnimationFrame(() => {
      if (dialog.danger) {
        cancelBtnRef.current?.focus();
      } else {
        confirmBtnRef.current?.focus();
      }
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        resolveConfirmDialog(false);
        return;
      }
      if (e.key === 'Tab') {
        const focusables = [cancelBtnRef.current, confirmBtnRef.current].filter(
          (btn): btn is HTMLButtonElement => Boolean(btn && !btn.disabled)
        );
        if (focusables.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          const idx = focusables.indexOf(document.activeElement as HTMLButtonElement);
          const nextIdx =
            idx === -1
              ? e.shiftKey
                ? focusables.length - 1
                : 0
              : (idx + (e.shiftKey ? -1 : 1) + focusables.length) % focusables.length;
          focusables[nextIdx]?.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [dialog, resolveConfirmDialog]);

  if (!dialog) return null;

  return (
    <div
      className="dc-modal-backdrop"
      role="dialog"
      aria-modal="true"
      style={{ zIndex: 1300 }}
      onClick={() => resolveConfirmDialog(false)}
    >
      <div
        className="dc-modal"
        onClick={(e) => e.stopPropagation()}
        style={{ width: 420, padding: 16, gap: 12 }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <AlertTriangle size={18} color={dialog.danger ? 'var(--danger)' : 'var(--warning)'} />
          <strong style={{ fontSize: 14 }}>{dialog.title}</strong>
        </div>
        <div
          style={{
            fontSize: 12.5,
            lineHeight: 1.55,
            color: 'var(--text-primary)',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word'
          }}
        >
          {dialog.message}
        </div>
        {dialog.detail && (
          <div
            style={{
              fontSize: 11.5,
              lineHeight: 1.5,
              color: 'var(--text-secondary)',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word'
            }}
          >
            {dialog.detail}
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
          <button
            ref={cancelBtnRef}
            type="button"
            className="dc-btn dc-btn-sm"
            onClick={() => resolveConfirmDialog(false)}
          >
            {dialog.cancelLabel ?? '取消'}
          </button>
          <button
            ref={confirmBtnRef}
            type="button"
            className={`dc-btn dc-btn-sm ${dialog.danger ? 'dc-btn-danger' : 'dc-btn-primary'}`}
            onClick={() => resolveConfirmDialog(true)}
          >
            {dialog.confirmLabel ?? '确认'}
          </button>
        </div>
      </div>
    </div>
  );
};
