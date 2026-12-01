import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileArchive,
  FolderOpen,
  Layers,
  Loader2,
  Package,
  Sparkles,
  Type,
  Upload,
  X
} from 'lucide-react';
import type {
  TemplateBundleConflictPolicy,
  TemplateBundleExportResult,
  TemplateBundleImportResult,
  TemplateBundleInspectReport
} from '@shared/types';
import { fileManagerLabel, formatFileSize, formatShortDate } from '@shared/theme';
import { isComposingEvent } from '@shared/shortcuts';
import { formatIPCError, useStudioStore } from '../store/useStudioStore';
import { ModalBackdrop } from './ModalBackdrop';

export interface TemplateBundleModalProps {
  initialTab?: 'export' | 'import';
  onClose: () => void;
}

function defaultBundleName(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `幕剪团队模板包_${y}${m}${day}`;
}

export const TemplateBundleModal: React.FC<TemplateBundleModalProps> = ({
  initialTab,
  onClose
}) => {
  const snapshot = useStudioStore((s) => s.snapshot);
  const setSnapshot = useStudioStore((s) => s.setSnapshot);

  // Export state
  const effectsTemplates = snapshot?.library.sharedEffectsTemplates ?? [];
  const stitchTemplates = snapshot?.library.sharedStitchTemplates ?? [];
  const customTextPresets = useMemo(
    () => (snapshot?.library.sharedTextStylePresets ?? []).filter((p) => !p.builtin),
    [snapshot?.library.sharedTextStylePresets]
  );

  const [tab, setTab] = useState<'export' | 'import'>(() => {
    if (initialTab) return initialTab;
    const hasAnyLocal =
      effectsTemplates.length + stitchTemplates.length + customTextPresets.length > 0;
    return hasAnyLocal ? 'export' : 'import';
  });
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const [bundleName, setBundleName] = useState(defaultBundleName);
  const [selectedEffectsIDs, setSelectedEffectsIDs] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(effectsTemplates.map((t) => [t.id, true]))
  );
  const [selectedStitchIDs, setSelectedStitchIDs] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(stitchTemplates.map((t) => [t.id, true]))
  );
  const [selectedTextIDs, setSelectedTextIDs] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(customTextPresets.map((p) => [p.id, true]))
  );
  const [exportResult, setExportResult] = useState<TemplateBundleExportResult | null>(null);

  // Import state
  const [pickedZipPath, setPickedZipPath] = useState('');
  const [inspectReport, setInspectReport] = useState<TemplateBundleInspectReport | null>(null);
  const [conflictPolicy, setConflictPolicy] = useState<TemplateBundleConflictPolicy>('rename');
  const [importResult, setImportResult] = useState<TemplateBundleImportResult | null>(null);

  // Keep selection maps in sync when templates are added/imported while modal stays open
  useEffect(() => {
    setSelectedEffectsIDs((prev) => {
      const next: Record<string, boolean> = {};
      for (const t of effectsTemplates) {
        next[t.id] = prev[t.id] ?? true;
      }
      return next;
    });
  }, [effectsTemplates]);

  useEffect(() => {
    setSelectedStitchIDs((prev) => {
      const next: Record<string, boolean> = {};
      for (const t of stitchTemplates) {
        next[t.id] = prev[t.id] ?? true;
      }
      return next;
    });
  }, [stitchTemplates]);

  useEffect(() => {
    setSelectedTextIDs((prev) => {
      const next: Record<string, boolean> = {};
      for (const p of customTextPresets) {
        next[p.id] = prev[p.id] ?? true;
      }
      return next;
    });
  }, [customTextPresets]);

  // Close modal cleanly on Escape when not busy or composing IME input (QA-P1-19)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isComposingEvent(e)) return;
      if (e.key === 'Escape' && !busy) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onClose]);

  const chosenEffects = useMemo(
    () => effectsTemplates.filter((t) => selectedEffectsIDs[t.id]),
    [effectsTemplates, selectedEffectsIDs]
  );
  const chosenStitch = useMemo(
    () => stitchTemplates.filter((t) => selectedStitchIDs[t.id]),
    [stitchTemplates, selectedStitchIDs]
  );
  const chosenText = useMemo(
    () => customTextPresets.filter((p) => selectedTextIDs[p.id]),
    [customTextPresets, selectedTextIDs]
  );
  const totalSelectedCount = chosenEffects.length + chosenStitch.length + chosenText.length;

  const estimatedAssetPaths = useMemo(() => {
    const paths = new Set<string>();
    const fontIds = new Set<string>();
    for (const tpl of chosenEffects) {
      for (const layer of tpl.layers) {
        if (layer.mediaPath) paths.add(layer.mediaPath);
        if (layer.audioPath) paths.add(layer.audioPath);
        if (layer.fontId) fontIds.add(layer.fontId);
      }
      if (tpl.subtitleConfig?.fontId) fontIds.add(tpl.subtitleConfig.fontId);
    }
    for (const preset of chosenText) {
      if (preset.style?.fontId) fontIds.add(preset.style.fontId);
    }
    return { assetCount: paths.size, fontCount: fontIds.size };
  }, [chosenEffects, chosenText]);

  if (!snapshot) return null;

  const fmLabel = fileManagerLabel(snapshot.platform);

  const handleExport = async () => {
    if (totalSelectedCount === 0 || busy) return;
    setErrorMsg('');
    setExportResult(null);
    const cleanName = bundleName.trim() || defaultBundleName();
    setBusy(true);
    try {
      const dest = await window.dramacut.pickSavePath(`${cleanName}.dramacut-tpl.zip`);
      if (!dest) return;
      const res = await window.dramacut.exportTemplateBundle({
        destinationPath: dest,
        bundleName: cleanName,
        effectsTemplateIDs: chosenEffects.map((t) => t.id),
        stitchTemplateIDs: chosenStitch.map((t) => t.id),
        textStylePresetIDs: chosenText.map((p) => p.id)
      });
      setSnapshot(res.snapshot);
      setExportResult(res.result);
    } catch (err) {
      setErrorMsg(formatIPCError(err));
    } finally {
      setBusy(false);
    }
  };

  const handlePickImportZip = async () => {
    if (busy) return;
    setErrorMsg('');
    setImportResult(null);
    setBusy(true);
    try {
      const picked = await window.dramacut.pickFilesOrFolders({
        title: '选择幕剪团队模板包 (.dramacut-tpl.zip)',
        multiple: false,
        filters: [{ name: '幕剪团队模板包', extensions: ['zip'] }]
      });
      const zipPath = picked[0];
      if (!zipPath) return;
      const report = await window.dramacut.inspectTemplateBundle(zipPath);
      setPickedZipPath(zipPath);
      setInspectReport(report);
    } catch (err) {
      setPickedZipPath('');
      setInspectReport(null);
      setErrorMsg(formatIPCError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleImport = async () => {
    if (!pickedZipPath || busy) return;
    setErrorMsg('');
    setBusy(true);
    try {
      const res = await window.dramacut.importTemplateBundle({
        zipPath: pickedZipPath,
        conflictPolicy
      });
      setSnapshot(res.snapshot);
      setImportResult(res.result);
    } catch (err) {
      setErrorMsg(formatIPCError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalBackdrop onDismiss={() => { if (!busy) onClose(); }}>
      <div
        className="dc-modal"
        style={{ width: 640, maxWidth: '94vw', maxHeight: '86vh', display: 'flex', flexDirection: 'column' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="dc-modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Package size={16} color="var(--accent)" />
            <strong style={{ fontSize: 14 }}>团队模板包（跨 Mac / Win 一键复用）</strong>
          </div>
          <button disabled={busy} onClick={onClose} style={{ color: 'var(--text-secondary)' }} title="关闭">
            <X size={16} />
          </button>
        </div>

        {/* Mode Switcher Tabs */}
        <div
          style={{
            display: 'flex',
            gap: 6,
            padding: '10px 16px 0',
            borderBottom: '1px solid var(--border)'
          }}
        >
          <button
            className="dc-btn dc-btn-sm"
            disabled={busy}
            style={{
              borderRadius: '7px 7px 0 0',
              borderBottom: tab === 'export' ? '2px solid var(--accent)' : '2px solid transparent',
              background: tab === 'export' ? 'var(--card)' : 'transparent',
              color: tab === 'export' ? 'var(--accent)' : 'var(--text-secondary)',
              fontWeight: tab === 'export' ? 700 : 500
            }}
            onClick={() => {
              if (busy) return;
              setTab('export');
              setErrorMsg('');
            }}
          >
            <Upload size={13} />
            打包导出模板包
          </button>
          <button
            className="dc-btn dc-btn-sm"
            disabled={busy}
            style={{
              borderRadius: '7px 7px 0 0',
              borderBottom: tab === 'import' ? '2px solid var(--accent)' : '2px solid transparent',
              background: tab === 'import' ? 'var(--card)' : 'transparent',
              color: tab === 'import' ? 'var(--accent)' : 'var(--text-secondary)',
              fontWeight: tab === 'import' ? 700 : 500
            }}
            onClick={() => {
              if (busy) return;
              setTab('import');
              setErrorMsg('');
            }}
          >
            <Download size={13} />
            导入团队模板包
          </button>
        </div>

        <div className="dc-modal-body" style={{ overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: 12 }}>
          {errorMsg && (
            <div
              style={{
                padding: '8px 10px',
                borderRadius: 7,
                background: 'color-mix(in srgb, var(--danger) 12%, transparent)',
                border: '1px solid color-mix(in srgb, var(--danger) 35%, transparent)',
                color: 'var(--danger)',
                fontSize: 12,
                display: 'flex',
                alignItems: 'center',
                gap: 6
              }}
            >
              <AlertTriangle size={14} style={{ flexShrink: 0 }} />
              <span>{errorMsg}</span>
            </div>
          )}

          {tab === 'export' ? (
            <>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                将勾选的特效模板、拼接结构模板、自定义花字样式，连同引用的特效素材、音效与自定义字体打包为单个{' '}
                <code className="mono">.dramacut-tpl.zip</code>。队友在 macOS 或 Windows 上一键导入即可原样复现，素材按内容指纹自动去重。
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 12, color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                  模板包名称
                </span>
                <input
                  className="dc-input"
                  maxLength={120}
                  value={bundleName}
                  onChange={(e) => setBundleName(e.target.value)}
                  placeholder="例如：美区高转化到账特效套装_v2"
                />
              </div>

              {/* Effects Templates Section */}
              <div
                style={{
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                  padding: 10,
                  background: 'var(--card)'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                  <span style={{ fontSize: 12, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <Sparkles size={13} color="var(--accent)" />
                    特效台模板 ({chosenEffects.length}/{effectsTemplates.length})
                  </span>
                  {effectsTemplates.length > 0 && (
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        className="dc-btn dc-btn-xs"
                        onClick={() =>
                          setSelectedEffectsIDs(Object.fromEntries(effectsTemplates.map((t) => [t.id, true])))
                        }
                      >
                        全选
                      </button>
                      <button className="dc-btn dc-btn-xs" onClick={() => setSelectedEffectsIDs({})}>
                        清空
                      </button>
                    </div>
                  )}
                </div>
                {effectsTemplates.length === 0 ? (
                  <div style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>
                    暂无已保存的特效模板（可在特效台左侧「模板」面板保存当前轨道配置）。
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 130, overflowY: 'auto' }}>
                    {effectsTemplates.map((t) => (
                      <label
                        key={t.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          fontSize: 12,
                          padding: '3px 6px',
                          borderRadius: 5,
                          cursor: 'pointer',
                          background: selectedEffectsIDs[t.id]
                            ? 'color-mix(in srgb, var(--accent) 10%, transparent)'
                            : 'transparent'
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                          <input
                            type="checkbox"
                            checked={Boolean(selectedEffectsIDs[t.id])}
                            onChange={(e) =>
                              setSelectedEffectsIDs((prev) => ({ ...prev, [t.id]: e.target.checked }))
                            }
                          />
                          <span className="truncate">{t.name}</span>
                        </span>
                        <span style={{ fontSize: 11, color: 'var(--text-tertiary)', flexShrink: 0 }}>
                          {t.layers.length} 个图层
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </div>

              {/* Stitch Templates Section */}
              <div
                style={{
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                  padding: 10,
                  background: 'var(--card)'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                  <span style={{ fontSize: 12, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <Layers size={13} color="var(--accent)" />
                    拼接台结构模板 ({chosenStitch.length}/{stitchTemplates.length})
                  </span>
                  {stitchTemplates.length > 0 && (
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        className="dc-btn dc-btn-xs"
                        onClick={() =>
                          setSelectedStitchIDs(Object.fromEntries(stitchTemplates.map((t) => [t.id, true])))
                        }
                      >
                        全选
                      </button>
                      <button className="dc-btn dc-btn-xs" onClick={() => setSelectedStitchIDs({})}>
                        清空
                      </button>
                    </div>
                  )}
                </div>
                {stitchTemplates.length === 0 ? (
                  <div style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>
                    暂无自定义拼接模板。
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 110, overflowY: 'auto' }}>
                    {stitchTemplates.map((t) => (
                      <label
                        key={t.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          fontSize: 12,
                          padding: '3px 6px',
                          borderRadius: 5,
                          cursor: 'pointer',
                          background: selectedStitchIDs[t.id]
                            ? 'color-mix(in srgb, var(--accent) 10%, transparent)'
                            : 'transparent'
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                          <input
                            type="checkbox"
                            checked={Boolean(selectedStitchIDs[t.id])}
                            onChange={(e) =>
                              setSelectedStitchIDs((prev) => ({ ...prev, [t.id]: e.target.checked }))
                            }
                          />
                          <span className="truncate">{t.name}</span>
                        </span>
                        <span style={{ fontSize: 11, color: 'var(--text-tertiary)', flexShrink: 0 }}>
                          {t.slots.length} 个槽位
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </div>

              {/* Text Style Presets Section */}
              {customTextPresets.length > 0 && (
                <div
                  style={{
                    border: '1px solid var(--border)',
                    borderRadius: 8,
                    padding: 10,
                    background: 'var(--card)'
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                    <span style={{ fontSize: 12, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <Type size={13} color="var(--accent)" />
                      自定义花字样式 ({chosenText.length}/{customTextPresets.length})
                    </span>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {customTextPresets.map((p) => (
                      <label
                        key={p.id}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          fontSize: 11.5,
                          padding: '3px 8px',
                          borderRadius: 999,
                          border: '1px solid var(--border)',
                          background: selectedTextIDs[p.id]
                            ? 'color-mix(in srgb, var(--accent) 14%, transparent)'
                            : 'var(--surface)',
                          cursor: 'pointer'
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={Boolean(selectedTextIDs[p.id])}
                          onChange={(e) =>
                            setSelectedTextIDs((prev) => ({ ...prev, [p.id]: e.target.checked }))
                          }
                        />
                        {p.name}
                      </label>
                    ))}
                  </div>
                </div>
              )}

              <div
                style={{
                  fontSize: 11.5,
                  color: 'var(--text-secondary)',
                  padding: '7px 10px',
                  borderRadius: 7,
                  background: 'var(--surface)',
                  border: '1px solid var(--border)'
                }}
              >
                预计打包：<strong style={{ color: 'var(--text-primary)' }}>{totalSelectedCount}</strong> 项模板/样式，自动随包打入约{' '}
                <strong style={{ color: 'var(--accent)' }}>{estimatedAssetPaths.assetCount}</strong> 个关联素材与{' '}
                <strong style={{ color: 'var(--accent)' }}>{estimatedAssetPaths.fontCount}</strong> 个自定义字体（并附带标签体系与默认落点预设）。
              </div>

              {exportResult && (
                <div
                  style={{
                    padding: 10,
                    borderRadius: 8,
                    background: 'color-mix(in srgb, var(--success) 10%, var(--card))',
                    border: '1px solid color-mix(in srgb, var(--success) 40%, transparent)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--success)', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <CheckCircle2 size={14} />
                      打包导出成功（{formatFileSize(exportResult.fileSizeBytes)}）
                    </span>
                    <button
                      className="dc-btn dc-btn-xs"
                      onClick={() => void window.dramacut.openInFileManager(exportResult.zipPath, true)}
                    >
                      <FolderOpen size={11} />
                      在{fmLabel}中显示
                    </button>
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                    已包含 {exportResult.effectsTemplateCount} 个特效模板、{exportResult.stitchTemplateCount} 个拼接模板、
                    {exportResult.textStylePresetCount} 个花字样式、{exportResult.bundledAssetCount} 个素材、
                    {exportResult.bundledFontCount} 个自定义字体。
                  </div>
                  {(exportResult.missingAssetPaths.length > 0 || exportResult.missingFontIds.length > 0) && (
                    <div style={{ fontSize: 11, color: 'var(--warning)' }}>
                      提示：有 {exportResult.missingAssetPaths.length} 个离线素材、{exportResult.missingFontIds.length} 个缺失字体未能打入包内。
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
            <>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                选择队友发来的 <code className="mono">.dramacut-tpl.zip</code> 模板包。系统会自动将包内素材解包到你的「素材库/特效素材」与「字体」目录，按 SHA-256 指纹跳过重复文件，并把模板内的所有路径自动改写为本机路径。
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button className="dc-btn dc-btn-primary" disabled={busy} onClick={() => void handlePickImportZip()}>
                  {busy && !inspectReport ? <Loader2 size={13} className="dc-spin" /> : <FileArchive size={13} />}
                  选择模板包 (.dramacut-tpl.zip)
                </button>
                {pickedZipPath && (
                  <span className="truncate" style={{ fontSize: 11.5, color: 'var(--text-secondary)', flex: 1 }}>
                    {pickedZipPath}
                  </span>
                )}
              </div>

              {inspectReport && (
                <div
                  style={{
                    border: '1px solid var(--border)',
                    borderRadius: 8,
                    padding: 12,
                    background: 'var(--card)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <strong style={{ fontSize: 13 }}>{inspectReport.bundleName}</strong>
                    <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                      来源：{inspectReport.sourcePlatform} · {formatShortDate(inspectReport.createdAt)}
                    </span>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
                    <div style={{ padding: 7, borderRadius: 6, background: 'var(--surface)', fontSize: 11.5 }}>
                      <div style={{ color: 'var(--text-tertiary)', fontSize: 10.5 }}>特效 / 拼接模板</div>
                      <strong style={{ fontSize: 13 }}>
                        {inspectReport.effectsTemplateNames.length} / {inspectReport.stitchTemplateNames.length}
                      </strong>
                    </div>
                    <div style={{ padding: 7, borderRadius: 6, background: 'var(--surface)', fontSize: 11.5 }}>
                      <div style={{ color: 'var(--text-tertiary)', fontSize: 10.5 }}>花字样式 / 字体</div>
                      <strong style={{ fontSize: 13 }}>
                        {inspectReport.textStylePresetNames.length} / {inspectReport.fontCount}
                      </strong>
                    </div>
                    <div style={{ padding: 7, borderRadius: 6, background: 'var(--surface)', fontSize: 11.5 }}>
                      <div style={{ color: 'var(--text-tertiary)', fontSize: 10.5 }}>随包素材体积</div>
                      <strong style={{ fontSize: 13 }}>
                        {inspectReport.assetCount} 个 · {formatFileSize(inspectReport.totalAssetBytes)}
                      </strong>
                    </div>
                  </div>

                  {inspectReport.effectsTemplateNames.length > 0 && (
                    <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                      特效模板：{inspectReport.effectsTemplateNames.join('、')}
                    </div>
                  )}
                  {inspectReport.stitchTemplateNames.length > 0 && (
                    <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                      拼接模板：{inspectReport.stitchTemplateNames.join('、')}
                    </div>
                  )}

                  {/* Conflict policy */}
                  <div style={{ paddingTop: 6, borderTop: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <span style={{ fontSize: 11.5, fontWeight: 600 }}>遇到本地同名模板时：</span>
                    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                      {(
                        [
                          { id: 'rename', label: '自动改名共存（推荐）' },
                          { id: 'overwrite', label: '覆盖本地同名模板' },
                          { id: 'skip', label: '跳过同名模板' }
                        ] as Array<{ id: TemplateBundleConflictPolicy; label: string }>
                      ).map((opt) => (
                        <label
                          key={opt.id}
                          style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, cursor: 'pointer' }}
                        >
                          <input
                            type="radio"
                            name="tplConflictPolicy"
                            checked={conflictPolicy === opt.id}
                            onChange={() => setConflictPolicy(opt.id)}
                          />
                          {opt.label}
                        </label>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {importResult && (
                <div
                  style={{
                    padding: 10,
                    borderRadius: 8,
                    background: 'color-mix(in srgb, var(--success) 10%, var(--card))',
                    border: '1px solid color-mix(in srgb, var(--success) 40%, transparent)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4
                  }}
                >
                  <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--success)', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <CheckCircle2 size={14} />
                    导入完成！所有模板已立即可用
                  </span>
                  <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                    特效模板 +{importResult.importedEffectsTemplates}（跳过 {importResult.skippedEffectsTemplates}） ·
                    拼接模板 +{importResult.importedStitchTemplates}（跳过 {importResult.skippedStitchTemplates}） ·
                    花字样式 +{importResult.importedTextStylePresets}
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                    素材新增 {importResult.importedAssets} 个 / 指纹去重复用 {importResult.reusedAssets} 个 ·
                    字体新增 {importResult.importedFonts} 个 / 复用 {importResult.reusedFonts} 个
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        <div className="dc-modal-footer">
          <button className="dc-btn" disabled={busy} onClick={onClose}>
            关闭
          </button>
          {tab === 'export' ? (
            <button
              className="dc-btn dc-btn-primary"
              disabled={busy || totalSelectedCount === 0}
              onClick={() => void handleExport()}
            >
              {busy ? <Loader2 size={13} className="dc-spin" /> : <Upload size={13} />}
              打包导出模板包
            </button>
          ) : (
            <button
              className="dc-btn dc-btn-primary"
              disabled={busy || !inspectReport}
              onClick={() => void handleImport()}
            >
              {busy ? <Loader2 size={13} className="dc-spin" /> : <Download size={13} />}
              一键导入到本地库
            </button>
          )}
        </div>
      </div>
    </ModalBackdrop>
  );
};
