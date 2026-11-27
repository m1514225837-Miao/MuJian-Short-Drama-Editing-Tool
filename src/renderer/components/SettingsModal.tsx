import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Download, FolderOpen, Loader2, RefreshCw, ShieldCheck, Trash2, X, XCircle } from 'lucide-react';
import {
  APPEARANCE_MODES,
  EXPORT_CONCURRENCY_OPTIONS,
  EXPORT_RESOLUTIONS,
  GROQ_MODELS,
  MAGPIE_MODES,
  VISION_PROVIDERS,
  VOICE_PROVIDERS,
  WHISPER_MODELS,
  type BailianRegion,
  type CacheCategoryKey,
  type ConnectionTestReport,
  type DisplaySettings,
  type ExportConcurrencySetting,
  type SecretsAvailability,
  type StorageCacheSummary,
  type VoiceSettings
} from '@shared/types';
import { fileManagerLabel, formatFileSize } from '@shared/theme';
import {
  EXPORT_MODULE_FOLDERS,
  getProjectExportDirPreview,
  isDefaultProjectName,
  sanitizeNameSegment
} from '@shared/export-naming';
import { formatIPCError, getCurrentProject, runStudioAction, useStudioStore } from '../store/useStudioStore';
import { clearRendererMediaCaches } from './MediaCover';

function pickPulledModel(list: string[], currentModel: string): string {
  const cur = currentModel.trim();
  if (cur && list.includes(cur)) return cur;
  if (cur) {
    const suffixMatches = list.filter((m) => m.endsWith(`/${cur}`));
    if (suffixMatches.length === 1) return suffixMatches[0];
  }
  return list[0] ?? cur;
}

export const SettingsModal: React.FC = () => {
  const snapshot = useStudioStore((s) => s.snapshot);
  const showSettingsModal = useStudioStore((s) => s.showSettingsModal);
  const settingsTab = useStudioStore((s) => s.settingsTab);
  const settingsMode = useStudioStore((s) => s.settingsMode);
  const openSettings = useStudioStore((s) => s.openSettings);
  const closeSettings = useStudioStore((s) => s.closeSettings);

  const isApiOnly = settingsMode === 'apiOnly';
  const activeTab = isApiOnly ? 'ai' : settingsTab;

  const [voiceSettings, setVoiceSettings] = useState<VoiceSettings | null>(null);
  const [displaySettings, setDisplaySettings] = useState<DisplaySettings | null>(null);
  const [secrets, setSecrets] = useState<SecretsAvailability>({
    hasGroq: false,
    hasOpenAI: false,
    hasMagpie: false,
    bailianRegions: []
  });

  const [groqKey, setGroqKey] = useState('');
  const [openAIKey, setOpenAIKey] = useState('');
  const [magpieKey, setMagpieKey] = useState('');
  const [bailianKey, setBailianKey] = useState('');

  const [openAIModels, setOpenAIModels] = useState<string[]>([]);
  const [magpieModels, setMagpieModels] = useState<string[]>([]);
  const [fetchingOpenAIModels, setFetchingOpenAIModels] = useState(false);
  const [fetchingMagpieModels, setFetchingMagpieModels] = useState(false);
  const [modelNotice, setModelNotice] = useState('');
  const [testing, setTesting] = useState(false);
  const [testReport, setTestReport] = useState<ConnectionTestReport | null>(null);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const [cacheSummary, setCacheSummary] = useState<StorageCacheSummary | null>(null);
  const [loadingCache, setLoadingCache] = useState(false);
  const [clearingCacheMode, setClearingCacheMode] = useState<'all' | 'previews' | null>(null);
  const [cacheNotice, setCacheNotice] = useState('');
  const openSessionRef = useRef(0);

  useEffect(() => {
    openSessionRef.current += 1;
    const session = openSessionRef.current;
    if (!showSettingsModal) {
      setVoiceSettings(null);
      setDisplaySettings(null);
      setOpenAIModels([]);
      setMagpieModels([]);
      setModelNotice('');
      setCacheNotice('');
      setTesting(false);
      setSaving(false);
      setFetchingOpenAIModels(false);
      setFetchingMagpieModels(false);
      setLoadingCache(false);
      setClearingCacheMode(null);
      return;
    }
    if (!snapshot) return;
    setVoiceSettings(JSON.parse(JSON.stringify(snapshot.voiceSettings)));
    setDisplaySettings(JSON.parse(JSON.stringify(snapshot.displaySettings)));
    setOpenAIModels([]);
    setMagpieModels([]);
    setModelNotice('');
    setCacheNotice('');
    setTestReport(null);
    setErrorMsg('');
    setGroqKey('');
    setOpenAIKey('');
    setMagpieKey('');
    setBailianKey('');
    void window.dramacut
      .getSecretsAvailability()
      .then((res) => {
        if (openSessionRef.current === session) setSecrets(res);
      })
      .catch(() => {
        // non-fatal secrets availability check failure
      });
  }, [showSettingsModal]);

  useEffect(() => {
    if (!showSettingsModal || activeTab !== 'storage') return;
    let cancelled = false;
    setLoadingCache(true);
    void window.dramacut
      .getStorageCacheSummary()
      .then((summary) => {
        if (!cancelled) setCacheSummary(summary);
      })
      .catch(() => {
        // non-fatal cache stats failure
      })
      .finally(() => {
        if (!cancelled) setLoadingCache(false);
      });
    return () => {
      cancelled = true;
    };
  }, [showSettingsModal, activeTab]);

  useEffect(() => {
    if (!showSettingsModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Escape') {
        e.preventDefault();
        closeSettings();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showSettingsModal, closeSettings]);

  useEffect(() => {
    if (!showSettingsModal || activeTab !== 'ai' || !voiceSettings || voiceSettings.vision !== 'Magpie') {
      return;
    }
    let cancelled = false;
    const baseURL = voiceSettings.magpie.baseURL;
    const mode = voiceSettings.magpie.mode;
    void window.dramacut
      .fetchMagpieModels(baseURL, mode, magpieKey)
      .then((list) => {
        if (cancelled || list.length === 0) return;
        setMagpieModels(list);
        setVoiceSettings((prev) => {
          if (!prev || prev.vision !== 'Magpie') return prev;
          const cur = prev.magpie.model.trim();
          if (cur && list.includes(cur)) return prev;
          if (!cur) {
            return { ...prev, magpie: { ...prev.magpie, model: list[0] } };
          }
          const suffixMatches = list.filter((m) => m.endsWith(`/${cur}`));
          if (suffixMatches.length === 1) {
            return { ...prev, magpie: { ...prev.magpie, model: suffixMatches[0] } };
          }
          return prev;
        });
      })
      .catch(() => {
        // Ignore silent auto-fetch failures; manual pull or connectivity test reports errors
      });
    return () => {
      cancelled = true;
    };
  }, [showSettingsModal, activeTab, voiceSettings?.vision]);

  if (!showSettingsModal || !snapshot || !voiceSettings || !displaySettings) return null;

  const fmLabel = fileManagerLabel(snapshot.platform);

  const refreshCacheSummary = async () => {
    const session = openSessionRef.current;
    setLoadingCache(true);
    try {
      const summary = await window.dramacut.getStorageCacheSummary();
      if (openSessionRef.current !== session) return;
      setCacheSummary(summary);
    } catch (err) {
      if (openSessionRef.current !== session) return;
      setErrorMsg(formatIPCError(err));
    } finally {
      if (openSessionRef.current === session) setLoadingCache(false);
    }
  };

  const handleClearCache = async (mode: 'all' | 'previews') => {
    const session = openSessionRef.current;
    setClearingCacheMode(mode);
    setCacheNotice('');
    setErrorMsg('');
    try {
      const categories: CacheCategoryKey[] | undefined = mode === 'previews' ? ['previews'] : undefined;
      const res = await window.dramacut.clearStorageCache(categories);
      if (mode === 'all') {
        clearRendererMediaCaches();
      }
      if (openSessionRef.current !== session) return;
      setCacheSummary(res.summary);
      if (res.deletedFiles > 0) {
        const skippedHint = res.skippedFiles > 0 ? `，另有 ${res.skippedFiles} 个占用中已跳过` : '';
        setCacheNotice(`已释放 ${formatFileSize(res.freedBytes)}（清理 ${res.deletedFiles} 个文件${skippedHint}）`);
      } else if (res.skippedFiles > 0) {
        setCacheNotice(`有 ${res.skippedFiles} 个缓存文件正在使用中，未能清理`);
      } else {
        setCacheNotice(mode === 'previews' ? '当前没有可清理的临时预览视频' : '当前没有可清理的缓存文件');
      }
    } catch (err) {
      if (openSessionRef.current !== session) return;
      setErrorMsg(formatIPCError(err));
    } finally {
      if (openSessionRef.current === session) setClearingCacheMode(null);
    }
  };

  const handleSave = async () => {
    if (saving) return;
    const session = openSessionRef.current;
    setSaving(true);
    setErrorMsg('');
    try {
      if (isApiOnly) {
        const apiSnap = await window.dramacut.saveAPISettings({
          settings: voiceSettings,
          groqKey,
          openAIKey,
          magpieKey,
          bailianKey
        });
        useStudioStore.getState().setSnapshot(apiSnap);
        if (openSessionRef.current === session) closeSettings();
        return;
      }

      const displayDirty =
        JSON.stringify(displaySettings) !== JSON.stringify(snapshot.displaySettings);
      if (activeTab !== 'ai' || displayDirty) {
        const dispSnap = await window.dramacut.updateDisplaySettings(displaySettings);
        useStudioStore.getState().setSnapshot(dispSnap);
      }

      const aiDirty =
        JSON.stringify(voiceSettings) !== JSON.stringify(snapshot.voiceSettings) ||
        Boolean(groqKey.trim() || openAIKey.trim() || magpieKey.trim() || bailianKey.trim());

      if (activeTab === 'ai' || aiDirty) {
        const apiSnap = await window.dramacut.saveAPISettings({
          settings: voiceSettings,
          groqKey,
          openAIKey,
          magpieKey,
          bailianKey
        });
        useStudioStore.getState().setSnapshot(apiSnap);
      }
      if (openSessionRef.current === session) closeSettings();
    } catch (err) {
      if (openSessionRef.current === session) setErrorMsg(formatIPCError(err));
    } finally {
      if (openSessionRef.current === session) setSaving(false);
    }
  };

  const handleTest = async () => {
    if (testing) return;
    const session = openSessionRef.current;
    setTesting(true);
    try {
      const report = await window.dramacut.testConnections({
        settings: voiceSettings,
        groqKey,
        openAIKey,
        magpieKey,
        bailianKey
      });
      if (openSessionRef.current === session) setTestReport(report);
    } catch (err) {
      if (openSessionRef.current !== session) return;
      const msg = formatIPCError(err);
      setTestReport({
        voiceOK: false,
        voiceMessage: msg,
        visionOK: false,
        visionMessage: '检测中断',
        allOK: false,
        summaryText: msg
      });
    } finally {
      if (openSessionRef.current === session) setTesting(false);
    }
  };

  const selectedBailianSaved = secrets.bailianRegions.includes(voiceSettings.workspace.region);

  return (
    <div className="dc-modal-backdrop" onClick={closeSettings}>
      <div
        className="dc-modal"
        onClick={(e) => e.stopPropagation()}
        style={{ width: 600, height: 550 }}
      >
        {/* Header + Optional Tabs */}
        <div
          style={{
            padding: '10px 16px',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <strong style={{ fontSize: 14 }}>{isApiOnly ? 'AI 接口设置' : '设置中心'}</strong>
            {!isApiOnly && (
              <div style={{ display: 'flex', gap: 4 }}>
                {(
                  [
                    ['storage', '存储与目录'],
                    ['display', '显示设置'],
                    ['ai', 'AI 接口']
                  ] as const
                ).map(([tab, label]) => (
                  <button
                    key={tab}
                    className={`dc-btn dc-btn-xs ${activeTab === tab ? 'dc-btn-primary' : ''}`}
                    onClick={() => openSettings(tab, 'center')}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>
          <button onClick={closeSettings} style={{ color: 'var(--text-secondary)' }}>
            <X size={16} />
          </button>
        </div>

        {errorMsg && (
          <div
            style={{
              margin: '10px 16px 0',
              padding: '8px 10px',
              borderRadius: 7,
              background: 'color-mix(in srgb, var(--danger) 14%, transparent)',
              border: '1px solid color-mix(in srgb, var(--danger) 40%, transparent)',
              color: 'var(--danger)',
              fontSize: 12,
              wordBreak: 'break-word'
            }}
          >
            {errorMsg}
          </div>
        )}

        {/* Tab Body */}
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
          {activeTab === 'ai' && (
            <>
              {/* Voice Provider Section */}
              <div style={{ padding: 12, borderRadius: 8, background: 'var(--card)', border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 10 }}>
                <strong style={{ fontSize: 13 }}>语音转录引擎（ASR）</strong>
                <div style={{ display: 'flex', gap: 6 }}>
                  {VOICE_PROVIDERS.map((p) => (
                    <button
                      key={p}
                      className={`dc-btn dc-btn-xs ${voiceSettings.provider === p ? 'dc-btn-primary' : ''}`}
                      style={{ flex: 1 }}
                      onClick={() => setVoiceSettings({ ...voiceSettings, provider: p })}
                    >
                      {p}
                    </button>
                  ))}
                </div>

                {voiceSettings.provider === 'Groq' && (
                  <>
                    <label style={{ fontSize: 11.5, display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <span>Groq API Key</span>
                      <input
                        type="password"
                        className="dc-input"
                        placeholder={secrets.hasGroq ? '已加密保存于本机（留空保持不变）' : 'gsk_...'}
                        value={groqKey}
                        onChange={(e) => setGroqKey(e.target.value)}
                      />
                    </label>
                    <label style={{ fontSize: 11.5, display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <span>Groq 转录模型</span>
                      <select
                        className="dc-select"
                        value={voiceSettings.groqModel}
                        onChange={(e) =>
                          setVoiceSettings({ ...voiceSettings, groqModel: e.target.value as any })
                        }
                      >
                        {GROQ_MODELS.map((m) => (
                          <option key={m.id} value={m.id}>{m.label}</option>
                        ))}
                      </select>
                    </label>
                  </>
                )}

                {voiceSettings.provider === '阿里云百炼' && (
                  <>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                      <label style={{ fontSize: 11.5, display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <span>百炼接入地域</span>
                        <select
                          className="dc-select"
                          value={voiceSettings.workspace.region}
                          onChange={(e) =>
                            setVoiceSettings({
                              ...voiceSettings,
                              workspace: {
                                ...voiceSettings.workspace,
                                region: e.target.value as BailianRegion
                              }
                            })
                          }
                        >
                          <option value="cn-beijing">中国内地（北京）</option>
                          <option value="ap-southeast-1">国际站（新加坡）</option>
                        </select>
                      </label>
                      <label style={{ fontSize: 11.5, display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <span>语音模型</span>
                        <input
                          className="dc-input"
                          value={voiceSettings.workspace.asrModel}
                          onChange={(e) =>
                            setVoiceSettings({
                              ...voiceSettings,
                              workspace: { ...voiceSettings.workspace, asrModel: e.target.value }
                            })
                          }
                        />
                      </label>
                    </div>
                    <label style={{ fontSize: 11.5, display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <span>百炼业务空间 ID（Workspace ID）</span>
                      <input
                        className="dc-input"
                        placeholder="例如 llm-xxxx 或 ws-xxxx"
                        value={voiceSettings.workspace.id}
                        onChange={(e) =>
                          setVoiceSettings({
                            ...voiceSettings,
                            workspace: { ...voiceSettings.workspace, id: e.target.value }
                          })
                        }
                      />
                    </label>
                    <label style={{ fontSize: 11.5, display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <span>百炼 API Key (DashScope)</span>
                      <input
                        type="password"
                        className="dc-input"
                        placeholder={selectedBailianSaved ? '已加密保存（留空保持不变）' : 'sk-...'}
                        value={bailianKey}
                        onChange={(e) => setBailianKey(e.target.value)}
                      />
                    </label>
                  </>
                )}

                {voiceSettings.provider === '本机 Whisper' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {WHISPER_MODELS.filter((m) => m.id !== 'custom').map((m) => {
                      const ready = snapshot.whisperReadyModels[m.id];
                      const sizeLabel = snapshot.whisperModelSizes[m.id];
                      const downloadingThis = snapshot.whisperDownload?.model === m.id;
                      const isActive = voiceSettings.whisper.model === m.id;

                      return (
                        <div
                          key={m.id}
                          style={{
                            padding: '6px 8px',
                            borderRadius: 6,
                            background: 'var(--panel)',
                            border: isActive ? '1px solid var(--accent)' : '1px solid var(--border)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8
                          }}
                        >
                          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, cursor: 'pointer' }}>
                            <input
                              type="radio"
                              checked={isActive}
                              onChange={() =>
                                setVoiceSettings({
                                  ...voiceSettings,
                                  whisper: { ...voiceSettings.whisper, model: m.id }
                                })
                              }
                            />
                            <span>{m.label}</span>
                            {ready && (
                              <span className="dc-badge" style={{ background: 'color-mix(in srgb, var(--success) 20%, transparent)', color: 'var(--success)', fontSize: 10 }}>
                                已就绪 {sizeLabel ? `(${sizeLabel})` : ''}
                              </span>
                            )}
                          </label>
                          <div style={{ display: 'flex', gap: 4 }}>
                            {downloadingThis ? (
                              <button
                                className="dc-btn dc-btn-xs"
                                onClick={() => void runStudioAction(() => window.dramacut.cancelWhisperDownload())}
                              >
                                取消下载
                              </button>
                            ) : ready ? (
                              <button
                                className="dc-btn dc-btn-xs dc-btn-danger"
                                onClick={() => void runStudioAction(() => window.dramacut.removeWhisperModel(m.id))}
                              >
                                删除
                              </button>
                            ) : (
                              <button
                                className="dc-btn dc-btn-xs dc-btn-primary"
                                onClick={() => void runStudioAction(() => window.dramacut.startWhisperDownload(m.id))}
                              >
                                <Download size={11} />
                                下载
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}

                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11.5 }}>
                        <input
                          type="radio"
                          checked={voiceSettings.whisper.model === 'custom'}
                          onChange={() =>
                            setVoiceSettings({
                              ...voiceSettings,
                              whisper: { ...voiceSettings.whisper, model: 'custom' }
                            })
                          }
                        />
                        自定义模型
                      </label>
                      <input
                        className="dc-input"
                        style={{ flex: 1 }}
                        placeholder="选择本地 .bin GGML 模型文件…"
                        value={voiceSettings.whisper.customPath}
                        onChange={(e) =>
                          setVoiceSettings({
                            ...voiceSettings,
                            whisper: { ...voiceSettings.whisper, customPath: e.target.value, model: 'custom' }
                          })
                        }
                      />
                      <button
                        className="dc-btn dc-btn-xs"
                        onClick={async () => {
                          const session = openSessionRef.current;
                          try {
                            const paths = await window.dramacut.pickFilesOrFolders({
                              title: '选择 Whisper GGML 模型 (.bin)',
                              multiple: false,
                              filters: [{ name: 'Whisper Model', extensions: ['bin'] }]
                            });
                            if (openSessionRef.current !== session) return;
                            if (paths[0]) {
                              setVoiceSettings((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      whisper: { ...prev.whisper, model: 'custom', customPath: paths[0] }
                                    }
                                  : prev
                              );
                            }
                          } catch (err) {
                            if (openSessionRef.current === session) {
                              setErrorMsg(formatIPCError(err));
                            }
                          }
                        }}
                      >
                        浏览…
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Vision Provider Section */}
              <div style={{ padding: 12, borderRadius: 8, background: 'var(--card)', border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 10 }}>
                <strong style={{ fontSize: 13 }}>剧集分镜高光分析引擎（Vision / LLM）</strong>
                <div style={{ display: 'flex', gap: 6 }}>
                  {VISION_PROVIDERS.map((v) => (
                    <button
                      key={v}
                      className={`dc-btn dc-btn-xs ${voiceSettings.vision === v ? 'dc-btn-primary' : ''}`}
                      style={{ flex: 1 }}
                      onClick={() => {
                        setModelNotice('');
                        setVoiceSettings({ ...voiceSettings, vision: v });
                      }}
                    >
                      {v}
                    </button>
                  ))}
                </div>

                {voiceSettings.vision === 'OpenAI' && (
                  <>
                    <label style={{ fontSize: 11.5, display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <span>API Base URL</span>
                      <input
                        className="dc-input"
                        value={voiceSettings.openAI.baseURL}
                        onChange={(e) =>
                          setVoiceSettings({
                            ...voiceSettings,
                            openAI: { ...voiceSettings.openAI, baseURL: e.target.value }
                          })
                        }
                      />
                    </label>
                    <label style={{ fontSize: 11.5, display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <span>OpenAI API Key</span>
                      <input
                        type="password"
                        className="dc-input"
                        placeholder={secrets.hasOpenAI ? '已加密保存（留空保持不变）' : 'sk-...'}
                        value={openAIKey}
                        onChange={(e) => setOpenAIKey(e.target.value)}
                      />
                    </label>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'flex-end' }}>
                      <label style={{ flex: 1, fontSize: 11.5, display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <span>视觉大模型名称</span>
                        <input
                          className="dc-input"
                          value={voiceSettings.openAI.model}
                          onChange={(e) =>
                            setVoiceSettings({
                              ...voiceSettings,
                              openAI: { ...voiceSettings.openAI, model: e.target.value }
                            })
                          }
                        />
                      </label>
                      <button
                        className="dc-btn dc-btn-xs"
                        disabled={fetchingOpenAIModels}
                        onClick={async () => {
                          const session = openSessionRef.current;
                          setErrorMsg('');
                          setModelNotice('');
                          setFetchingOpenAIModels(true);
                          try {
                            const list = await window.dramacut.fetchOpenAIModels(
                              voiceSettings.openAI.baseURL,
                              openAIKey
                            );
                            if (openSessionRef.current !== session) return;
                            setOpenAIModels(list);
                            const prevModel = voiceSettings.openAI.model.trim();
                            const nextModel = pickPulledModel(list, prevModel);
                            if (nextModel && nextModel !== prevModel) {
                              setVoiceSettings((prev) =>
                                prev ? { ...prev, openAI: { ...prev.openAI, model: nextModel } } : prev
                              );
                              setModelNotice(`已拉取 ${list.length} 个模型，已自动选中「${nextModel}」`);
                            } else {
                              setModelNotice(`已拉取 ${list.length} 个模型`);
                            }
                          } catch (err) {
                            if (openSessionRef.current === session) {
                              setErrorMsg(formatIPCError(err));
                            }
                          } finally {
                            if (openSessionRef.current === session) {
                              setFetchingOpenAIModels(false);
                            }
                          }
                        }}
                      >
                        {fetchingOpenAIModels ? <Loader2 size={11} className="dc-spin" /> : <RefreshCw size={11} />}
                        拉取模型
                      </button>
                    </div>
                    {openAIModels.length > 0 && (
                      <select
                        className="dc-select"
                        value={openAIModels.includes(voiceSettings.openAI.model.trim()) ? voiceSettings.openAI.model.trim() : ''}
                        onChange={(e) => {
                          if (!e.target.value) return;
                          setModelNotice('');
                          setVoiceSettings({
                            ...voiceSettings,
                            openAI: { ...voiceSettings.openAI, model: e.target.value }
                          });
                        }}
                      >
                        {!openAIModels.includes(voiceSettings.openAI.model.trim()) && (
                          <option value="" disabled>
                            {voiceSettings.openAI.model.trim()
                              ? `当前填写「${voiceSettings.openAI.model.trim()}」不在列表中，请选择可用模型…`
                              : '请选择可用模型…'}
                          </option>
                        )}
                        {openAIModels.map((m) => (
                          <option key={m} value={m}>{m}</option>
                        ))}
                      </select>
                    )}
                    {modelNotice && (
                      <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{modelNotice}</div>
                    )}
                  </>
                )}

                {voiceSettings.vision === 'Magpie' && (
                  <>
                    <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 8 }}>
                      <label style={{ fontSize: 11.5, display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <span>Gateway Base URL</span>
                        <input
                          className="dc-input"
                          value={voiceSettings.magpie.baseURL}
                          onChange={(e) => {
                            setModelNotice('');
                            setVoiceSettings({
                              ...voiceSettings,
                              magpie: { ...voiceSettings.magpie, baseURL: e.target.value }
                            });
                          }}
                        />
                      </label>
                      <label style={{ fontSize: 11.5, display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <span>协议模式</span>
                        <select
                          className="dc-select"
                          value={voiceSettings.magpie.mode}
                          onChange={(e) =>
                            setVoiceSettings({
                              ...voiceSettings,
                              magpie: { ...voiceSettings.magpie, mode: e.target.value as any }
                            })
                          }
                        >
                          {MAGPIE_MODES.map((m) => (
                            <option key={m.id} value={m.id}>{m.label}</option>
                          ))}
                        </select>
                      </label>
                    </div>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'flex-end' }}>
                      <label style={{ flex: 1, fontSize: 11.5, display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <span>Magpie Key / Token</span>
                        <input
                          type="password"
                          className="dc-input"
                          placeholder={secrets.hasMagpie ? '已保存（留空保持不变）' : '可选'}
                          value={magpieKey}
                          onChange={(e) => setMagpieKey(e.target.value)}
                        />
                      </label>
                      {secrets.hasMagpie && (
                        <button
                          className="dc-btn dc-btn-xs dc-btn-danger"
                          onClick={async () => {
                            const session = openSessionRef.current;
                            try {
                              const next = await window.dramacut.clearMagpieKey();
                              if (openSessionRef.current === session) setSecrets(next);
                            } catch (err) {
                              if (openSessionRef.current === session) {
                                setErrorMsg(formatIPCError(err));
                              }
                            }
                          }}
                        >
                          <Trash2 size={11} />
                          清除密钥
                        </button>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'flex-end' }}>
                      <label style={{ flex: 1, fontSize: 11.5, display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <span>视觉模型名（provider/model 格式）</span>
                        <input
                          className="dc-input"
                          placeholder="例如 group/auto-gpt-6-1-sol，点击右侧「拉取模型」选择"
                          value={voiceSettings.magpie.model}
                          onChange={(e) => {
                            setModelNotice('');
                            setVoiceSettings({
                              ...voiceSettings,
                              magpie: { ...voiceSettings.magpie, model: e.target.value }
                            });
                          }}
                        />
                      </label>
                      <button
                        className="dc-btn dc-btn-xs"
                        disabled={fetchingMagpieModels}
                        onClick={async () => {
                          const session = openSessionRef.current;
                          setErrorMsg('');
                          setModelNotice('');
                          setFetchingMagpieModels(true);
                          try {
                            const list = await window.dramacut.fetchMagpieModels(
                              voiceSettings.magpie.baseURL,
                              voiceSettings.magpie.mode,
                              magpieKey
                            );
                            if (openSessionRef.current !== session) return;
                            setMagpieModels(list);
                            const prevModel = voiceSettings.magpie.model.trim();
                            const nextModel = pickPulledModel(list, prevModel);
                            if (nextModel && nextModel !== prevModel) {
                              setVoiceSettings((prev) =>
                                prev ? { ...prev, magpie: { ...prev.magpie, model: nextModel } } : prev
                              );
                              setModelNotice(`已拉取 ${list.length} 个模型，已自动切换为「${nextModel}」（可在下方下拉框更换）`);
                            } else {
                              setModelNotice(`已拉取 ${list.length} 个模型`);
                            }
                          } catch (err) {
                            if (openSessionRef.current === session) {
                              setErrorMsg(formatIPCError(err));
                            }
                          } finally {
                            if (openSessionRef.current === session) {
                              setFetchingMagpieModels(false);
                            }
                          }
                        }}
                      >
                        {fetchingMagpieModels ? <Loader2 size={11} className="dc-spin" /> : <RefreshCw size={11} />}
                        拉取模型
                      </button>
                    </div>
                    {magpieModels.length > 0 && (
                      <select
                        className="dc-select"
                        style={
                          !magpieModels.includes(voiceSettings.magpie.model.trim())
                            ? { borderColor: 'var(--warning)' }
                            : undefined
                        }
                        value={magpieModels.includes(voiceSettings.magpie.model.trim()) ? voiceSettings.magpie.model.trim() : ''}
                        onChange={(e) => {
                          if (!e.target.value) return;
                          setModelNotice('');
                          setVoiceSettings({
                            ...voiceSettings,
                            magpie: { ...voiceSettings.magpie, model: e.target.value }
                          });
                        }}
                      >
                        {!magpieModels.includes(voiceSettings.magpie.model.trim()) && (
                          <option value="" disabled>
                            {voiceSettings.magpie.model.trim()
                              ? `当前填写「${voiceSettings.magpie.model.trim()}」不在列表中，请选择可用模型…`
                              : '请选择可用模型…'}
                          </option>
                        )}
                        {magpieModels.map((m) => (
                          <option key={m} value={m}>{m}</option>
                        ))}
                      </select>
                    )}
                    <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                      {modelNotice || 'Magpie 要求使用 provider/model 格式（如 group/xxx、openai/xxx），请优先选择支持多模态视觉理解的模型。'}
                    </div>
                  </>
                )}

                {voiceSettings.vision === '阿里云百炼' && (
                  <>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                      <label style={{ fontSize: 11.5, display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <span>百炼接入地域</span>
                        <select
                          className="dc-select"
                          value={voiceSettings.workspace.region}
                          onChange={(e) =>
                            setVoiceSettings({
                              ...voiceSettings,
                              workspace: {
                                ...voiceSettings.workspace,
                                region: e.target.value as BailianRegion
                              }
                            })
                          }
                        >
                          <option value="cn-beijing">中国内地（北京）</option>
                          <option value="ap-southeast-1">国际站（新加坡）</option>
                        </select>
                      </label>
                      <label style={{ fontSize: 11.5, display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <span>百炼业务空间 ID（Workspace ID）</span>
                        <input
                          className="dc-input"
                          placeholder="例如 llm-xxxx 或 ws-xxxx"
                          value={voiceSettings.workspace.id}
                          onChange={(e) =>
                            setVoiceSettings({
                              ...voiceSettings,
                              workspace: { ...voiceSettings.workspace, id: e.target.value }
                            })
                          }
                        />
                      </label>
                    </div>
                    <label style={{ fontSize: 11.5, display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <span>百炼视觉模型</span>
                      <input
                        className="dc-input"
                        value={voiceSettings.workspace.visualModel}
                        onChange={(e) =>
                          setVoiceSettings({
                            ...voiceSettings,
                            workspace: { ...voiceSettings.workspace, visualModel: e.target.value }
                          })
                        }
                      />
                    </label>
                    <label style={{ fontSize: 11.5, display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <span>百炼 API Key</span>
                      <input
                        type="password"
                        className="dc-input"
                        placeholder={selectedBailianSaved ? '已加密保存（留空保持不变）' : 'sk-...'}
                        value={bailianKey}
                        onChange={(e) => setBailianKey(e.target.value)}
                      />
                    </label>
                  </>
                )}
              </div>

              {testReport && (
                <div
                  style={{
                    padding: 10,
                    borderRadius: 7,
                    background: 'var(--card)',
                    border: `1px solid ${testReport.allOK ? 'var(--success)' : 'var(--warning)'}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                    fontSize: 11.5
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {testReport.voiceOK ? (
                      <CheckCircle2 size={14} color="var(--success)" />
                    ) : (
                      <XCircle size={14} color="var(--danger)" />
                    )}
                    <span>语音：{testReport.voiceMessage}</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {testReport.visionOK ? (
                      <CheckCircle2 size={14} color="var(--success)" />
                    ) : (
                      <XCircle size={14} color="var(--danger)" />
                    )}
                    <span>视觉：{testReport.visionMessage}</span>
                  </div>
                </div>
              )}
            </>
          )}

          {!isApiOnly && activeTab === 'storage' && (() => {
            const currentProj = getCurrentProject(snapshot);
            const exportRoot =
              displaySettings.exportFolderPath ||
              snapshot.displaySettings.exportFolderPath ||
              snapshot.defaultExportFolderPath;
            const sampleProj =
              currentProj && !isDefaultProjectName(currentProj.name)
                ? currentProj.name
                : '霸总娇妻';
            const includeProj = Boolean(displaySettings.includeProjectNameInExport);
            const prefix = includeProj ? `${sanitizeNameSegment(sampleProj, 18, '剧目')}_` : '';
            const sampleProjDir = getProjectExportDirPreview(exportRoot, sampleProj);

            return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ padding: 12, borderRadius: 8, background: 'var(--card)', border: '1px solid var(--border)' }}>
                <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 4 }}>默认成片导出目录</div>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', wordBreak: 'break-all', marginBottom: 8 }}>
                  {exportRoot}
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    className="dc-btn dc-btn-xs"
                    onClick={async () => {
                      const snap = await runStudioAction(() => window.dramacut.selectExportFolder());
                      if (snap) {
                        setDisplaySettings((prev) =>
                          prev
                            ? { ...prev, exportFolderPath: snap.displaySettings.exportFolderPath }
                            : JSON.parse(JSON.stringify(snap.displaySettings))
                        );
                      }
                    }}
                  >
                    更改目录…
                  </button>
                  <button
                    className="dc-btn dc-btn-xs"
                    onClick={() => void window.dramacut.openInFileManager(exportRoot, false).catch(() => {})}
                  >
                    <FolderOpen size={11} />
                    在{fmLabel}打开
                  </button>
                </div>
              </div>

              <div style={{ padding: 12, borderRadius: 8, background: 'var(--card)', border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div style={{ fontSize: 12.5, fontWeight: 600 }}>导出目录分层与文件命名</div>
                  <span style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
                    按「项目 → 模块 → 语义批次」自动归档
                  </span>
                </div>

                <label style={{ display: 'flex', alignItems: 'flex-start', gap: 7, fontSize: 12, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    style={{ marginTop: 2 }}
                    checked={includeProj}
                    onChange={(e) =>
                      setDisplaySettings({
                        ...displaySettings,
                        includeProjectNameInExport: e.target.checked
                      })
                    }
                  />
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <span style={{ fontWeight: 500 }}>导出文件名包含项目名前缀</span>
                    <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                      默认关闭（外层已按项目名分目录，文件名更短更清爽）；多剧合包上传广告后台时可勾选开启。
                    </span>
                  </div>
                </label>

                <div
                  className="mono"
                  style={{
                    padding: '8px 10px',
                    borderRadius: 6,
                    background: 'var(--panel)',
                    border: '1px solid var(--border)',
                    fontSize: 10.5,
                    lineHeight: 1.6,
                    color: 'var(--text-secondary)',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-all'
                  }}
                >
                  {`${sampleProjDir}/\n` +
                    `├── ${EXPORT_MODULE_FOLDERS.montage}/${prefix}EP01-EP03_投流悬念留钩版_58s.mp4\n` +
                    `├── ${EXPORT_MODULE_FOLDERS.effects}/${prefix}EP01-EP03_投流悬念留钩版_特效_58s.mp4\n` +
                    `└── ${EXPORT_MODULE_FOLDERS.stitch}/五段口播转化_24条_1125-1630/${prefix}001_五段口播转化_32s.mp4`}
                </div>
              </div>

              <div style={{ padding: 12, borderRadius: 8, background: 'var(--card)', border: '1px solid var(--border)' }}>
                <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 4 }}>统一本地素材库根目录</div>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', wordBreak: 'break-all', marginBottom: 8 }}>
                  {snapshot.mediaLibrarySnapshot.rootPath}
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    className="dc-btn dc-btn-xs"
                    onClick={async () => {
                      const snap = await runStudioAction(() => window.dramacut.selectMediaLibraryFolder());
                      if (snap) {
                        setDisplaySettings((prev) =>
                          prev
                            ? { ...prev, mediaLibraryFolderPath: snap.displaySettings.mediaLibraryFolderPath }
                            : JSON.parse(JSON.stringify(snap.displaySettings))
                        );
                      }
                    }}
                  >
                    更改根目录…
                  </button>
                  <button
                    className="dc-btn dc-btn-xs"
                    onClick={() =>
                      void window.dramacut
                        .openInFileManager(snapshot.mediaLibrarySnapshot.rootPath, false)
                        .catch(() => {})
                    }
                  >
                    <FolderOpen size={11} />
                    在{fmLabel}打开
                  </button>
                </div>
              </div>

              <div
                style={{
                  padding: 12,
                  borderRadius: 8,
                  background: 'var(--card)',
                  border: '1px solid var(--border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div>
                    <div style={{ fontSize: 12.5, fontWeight: 600 }}>缓存管理</div>
                    <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 2 }}>
                      仅统计缩略图、波形与临时预览代理，可随时安全清理
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                    <span className="mono" style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>
                      {loadingCache && !cacheSummary
                        ? '统计中…'
                        : formatFileSize(cacheSummary?.totalBytes ?? 0)}
                    </span>
                    <button
                      className="dc-btn dc-btn-xs"
                      disabled={loadingCache || clearingCacheMode !== null}
                      onClick={() => void refreshCacheSummary()}
                      title="重新统计缓存占用"
                    >
                      {loadingCache ? <Loader2 size={11} className="dc-spin" /> : <RefreshCw size={11} />}
                      刷新
                    </button>
                  </div>
                </div>

                {cacheSummary && (
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                      gap: '6px 12px',
                      padding: '8px 10px',
                      borderRadius: 6,
                      background: 'var(--panel)',
                      border: '1px solid var(--border)'
                    }}
                  >
                    {cacheSummary.categories.map((cat) => (
                      <div
                        key={cat.key}
                        title={cat.description}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          fontSize: 11.5
                        }}
                      >
                        <span style={{ color: 'var(--text-secondary)' }}>{cat.label}</span>
                        <span className="mono" style={{ fontSize: 11, color: 'var(--text-primary)' }}>
                          {formatFileSize(cat.sizeBytes)}
                          <span style={{ color: 'var(--text-tertiary)', marginLeft: 4 }}>
                            ({cat.fileCount})
                          </span>
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                <div style={{ fontSize: 11, color: 'var(--text-tertiary)', lineHeight: 1.5 }}>
                  应用启动及生成新预览时会自动回收超过 3 天的临时预览残留；清理缓存不会影响项目工程、模板、素材库、API 密钥或本地语音模型。
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <button
                    className={`dc-btn dc-btn-xs ${(cacheSummary?.totalFiles ?? 0) > 0 ? 'dc-btn-danger' : ''}`}
                    disabled={
                      clearingCacheMode !== null ||
                      loadingCache ||
                      !cacheSummary ||
                      cacheSummary.totalFiles === 0
                    }
                    onClick={() => void handleClearCache('all')}
                  >
                    {clearingCacheMode === 'all' ? <Loader2 size={11} className="dc-spin" /> : <Trash2 size={11} />}
                    {clearingCacheMode === 'all' ? '正在清理…' : '一键清理全部缓存'}
                  </button>
                  <button
                    className="dc-btn dc-btn-xs"
                    disabled={
                      clearingCacheMode !== null ||
                      loadingCache ||
                      (cacheSummary?.categories.find((c) => c.key === 'previews')?.fileCount ?? 0) === 0
                    }
                    onClick={() => void handleClearCache('previews')}
                  >
                    {clearingCacheMode === 'previews' ? <Loader2 size={11} className="dc-spin" /> : <Trash2 size={11} />}
                    仅清临时预览
                  </button>
                </div>

                {cacheNotice && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      fontSize: 11.5,
                      color: 'var(--success)'
                    }}
                  >
                    <CheckCircle2 size={13} />
                    <span>{cacheNotice}</span>
                  </div>
                )}
              </div>

              <div
                style={{
                  padding: 12,
                  borderRadius: 8,
                  background: 'var(--card)',
                  border: '1px solid var(--border)'
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    marginBottom: 4
                  }}
                >
                  <div style={{ fontSize: 12.5, fontWeight: 600 }}>应用数据与配置</div>
                  {cacheSummary && (
                    <span className="mono" style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                      核心数据 {formatFileSize(cacheSummary.protectedDataBytes)}
                      {cacheSummary.whisperModelsBytes > 0
                        ? `（含模型 ${formatFileSize(cacheSummary.whisperModelsBytes)}）`
                        : ''}
                    </span>
                  )}
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-tertiary)', lineHeight: 1.5, marginBottom: 6 }}>
                  保存项目工程、模板预设、偏好设置、API 密钥、自定义特效资产与本地语音模型，请勿直接删除此目录。
                </div>
                <div
                  className="mono"
                  style={{
                    fontSize: 11,
                    color: 'var(--text-secondary)',
                    wordBreak: 'break-all',
                    marginBottom: 8
                  }}
                >
                  {snapshot.storageRoot}
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <button
                    className="dc-btn dc-btn-xs"
                    onClick={() =>
                      void window.dramacut.openInFileManager(snapshot.storageRoot, false).catch(() => {})
                    }
                  >
                    <FolderOpen size={11} />
                    打开数据目录
                  </button>
                  {snapshot.crashLogsDir && (
                    <button
                      className="dc-btn dc-btn-xs"
                      onClick={() =>
                        void window.dramacut.openInFileManager(snapshot.crashLogsDir, false).catch(() => {})
                      }
                    >
                      <FolderOpen size={11} />
                      打开崩溃日志目录
                    </button>
                  )}
                </div>
              </div>
            </div>
            );
          })()}

          {!isApiOnly && activeTab === 'display' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ padding: 12, borderRadius: 8, background: 'var(--card)', border: '1px solid var(--border)' }}>
                <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 8 }}>外观主题模式</div>
                <div style={{ display: 'flex', gap: 6 }}>
                  {APPEARANCE_MODES.map((m) => (
                    <button
                      key={m}
                      className={`dc-btn ${displaySettings.appearance === m ? 'dc-btn-primary' : ''}`}
                      style={{ flex: 1 }}
                      onClick={() => setDisplaySettings({ ...displaySettings, appearance: m })}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              </div>

              <div style={{ padding: 12, borderRadius: 8, background: 'var(--card)', border: '1px solid var(--border)' }}>
                <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 8 }}>默认成品输出画幅</div>
                <select
                  className="dc-select"
                  style={{ width: '100%' }}
                  value={displaySettings.exportResolution}
                  onChange={(e) =>
                    setDisplaySettings({ ...displaySettings, exportResolution: e.target.value as any })
                  }
                >
                  {EXPORT_RESOLUTIONS.map((r) => (
                    <option key={r} value={r}>{r}</option>
                  ))}
                </select>
              </div>

              <div style={{ padding: 12, borderRadius: 8, background: 'var(--card)', border: '1px solid var(--border)' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                  <span style={{ fontSize: 12.5, fontWeight: 600 }}>批量导出并发路数（并行渲染池）</span>
                  {snapshot.recommendedExportConcurrency && (
                    <span
                      className="dc-badge"
                      style={{
                        background: 'color-mix(in srgb, var(--accent) 16%, transparent)',
                        color: 'var(--accent)',
                        fontSize: 10.5
                      }}
                    >
                      自动推荐 {snapshot.recommendedExportConcurrency.recommended} 路
                    </span>
                  )}
                </div>
                <select
                  className="dc-select"
                  style={{ width: '100%' }}
                  value={String(displaySettings.exportConcurrency ?? 'auto')}
                  onChange={(e) => {
                    const raw = e.target.value;
                    const parsed: ExportConcurrencySetting =
                      raw === 'auto' ? 'auto' : (Number(raw) as 1 | 2 | 3 | 4);
                    setDisplaySettings({ ...displaySettings, exportConcurrency: parsed });
                  }}
                >
                  {EXPORT_CONCURRENCY_OPTIONS.map((opt) => (
                    <option key={String(opt.value)} value={String(opt.value)}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                {snapshot.recommendedExportConcurrency && (
                  <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 6, lineHeight: 1.5 }}>
                    本机检测：{snapshot.recommendedExportConcurrency.encoderLabel} ·{' '}
                    {snapshot.recommendedExportConcurrency.cpuCores} 核 CPU（
                    {snapshot.recommendedExportConcurrency.reason}）。后台 AI 分析与导出已独立双通道并行，互相不阻塞。
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          style={{
            padding: '10px 16px',
            borderTop: '1px solid var(--border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between'
          }}
        >
          {activeTab === 'ai' ? (
            <button className="dc-btn" disabled={testing} onClick={() => void handleTest()}>
              {testing ? <Loader2 size={13} className="dc-spin" /> : <ShieldCheck size={13} />}
              测试接口连通性
            </button>
          ) : (
            <div />
          )}

          <div style={{ display: 'flex', gap: 8 }}>
            <button className="dc-btn" onClick={closeSettings}>取消</button>
            <button className="dc-btn dc-btn-primary" disabled={saving} onClick={() => void handleSave()}>
              保存并应用
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
