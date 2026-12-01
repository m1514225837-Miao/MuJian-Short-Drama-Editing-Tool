import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, FolderOpen, Globe, Shield, X } from 'lucide-react';
import {
  DEDUP_PROFILES,
  type DedupProfile,
  type EffectsFontItem,
  type EffectsLayer,
  type EffectsRegionPreset,
  type EffectsSubtitleConfig,
  type EffectsVideoItem
} from '@shared/types';
import {
  buildEffectsBatchFolderName,
  buildEffectsExportStem,
  getModuleExportDirPreview,
  joinDisplayPath,
  sanitizeNameSegment
} from '@shared/export-naming';
import {
  ALL_V2_REGIONS,
  V2_OVERSEAS_QUICK_REGIONS,
  V2_REGION_SPECS,
  diagnoseRegionFissionPlan,
  type RegionMediaPoolEntry
} from '@shared/effects-regions';
import {
  findMissingFontsInLayers,
  getEffectiveVideoDuration,
  resolveAssetTags,
  type MissingFontReference
} from '@shared/effects-v2';
import { formatIPCError, getCurrentProject, runStudioAction, useStudioStore } from '../store/useStudioStore';
import { ModalBackdrop } from './ModalBackdrop';

export interface BatchExportV2ModalProps {
  items: EffectsVideoItem[];
  layers: EffectsLayer[];
  templates: Array<{
    id: string;
    name: string;
    layers: EffectsLayer[];
    subtitleConfig?: EffectsSubtitleConfig;
  }>;
  stitchSlots: Array<{ id: string; name: string }>;
  allTags: string[];
  availableFonts: EffectsFontItem[];
  subtitleConfig: EffectsSubtitleConfig;
  onOpenFontManager: () => void;
  onClose: () => void;
}

export const BatchExportV2Modal: React.FC<BatchExportV2ModalProps> = ({
  items,
  layers,
  templates,
  stitchSlots,
  allTags,
  availableFonts,
  subtitleConfig,
  onOpenFontManager,
  onClose
}) => {
  const snapshot = useStudioStore((s) => s.snapshot);
  const project = getCurrentProject(snapshot);
  const checked = items.filter((i) => i.selectedForBatch);
  const targets = checked.length > 0 ? checked : items;

  const [sendToSlotID, setSendToSlotID] = useState<string>('');
  const [dedupProfile, setDedupProfile] = useState<DedupProfile>('off');

  // V2 One-Click Multi-Region Automatic Fission
  const [enableRegionFission, setEnableRegionFission] = useState(false);
  const [selectedRegions, setSelectedRegions] = useState<EffectsRegionPreset[]>([
    ...V2_OVERSEAS_QUICK_REGIONS
  ]);
  const [convertBannerCurrency, setConvertBannerCurrency] = useState(true);
  const [matchRegionMediaTags, setMatchRegionMediaTags] = useState(true);
  const [switchSubtitleLanguage, setSwitchSubtitleLanguage] = useState(true);
  const [localizeDisclaimerText, setLocalizeDisclaimerText] = useState(true);
  const [createRegionSubfolders, setCreateRegionSubfolders] = useState(true);

  const [showAdvanced, setShowAdvanced] = useState(false);
  const [pickedTemplateIDs, setPickedTemplateIDs] = useState<Record<string, boolean>>({});
  const [rotByLayer, setRotByLayer] = useState<Record<string, string>>({});
  const [customParentDir, setCustomParentDir] = useState('');
  const [customBatchName, setCustomBatchName] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [submitting, onClose]);

  const selectedTemplates = templates.filter((t) => pickedTemplateIDs[t.id]);
  const mediaLayers = layers.filter((l) => l.kind === 'media' && l.scope === 'template');
  const activeRegions = enableRegionFission ? selectedRegions : [];
  const regionMultiplier = enableRegionFission ? activeRegions.length : 1;
  const totalOutputs = targets.length * Math.max(1, selectedTemplates.length) * regionMultiplier;

  const mediaPoolEntries = useMemo<RegionMediaPoolEntry[]>(() => {
    const files = snapshot?.mediaLibrarySnapshot.effects.files ?? [];
    const poolMeta = snapshot?.library.effectsPoolMeta;
    return files
      .filter((f) => f.kind === 'video' || f.kind === 'image')
      .map((file) => ({
        file,
        tags: resolveAssetTags(file, poolMeta)
      }));
  }, [snapshot?.mediaLibrarySnapshot.effects.files, snapshot?.library.effectsPoolMeta]);

  const regionDiagnostics = useMemo(() => {
    if (!enableRegionFission || activeRegions.length === 0) return [];
    const templateChecks =
      selectedTemplates.length > 0
        ? selectedTemplates.map((tpl) => ({
            layers: [...tpl.layers, ...layers.filter((l) => l.scope === 'videoOnly')],
            subCfg: tpl.subtitleConfig ?? subtitleConfig
          }))
        : [{ layers, subCfg: subtitleConfig }];

    const mergedByRegion = new Map<
      EffectsRegionPreset,
      {
        region: EffectsRegionPreset;
        spec: (typeof V2_REGION_SPECS)[EffectsRegionPreset];
        matchedMediaCount: number;
        warnings: Set<string>;
      }
    >();
    for (const check of templateChecks) {
      const diags = diagnoseRegionFissionPlan({
        regions: activeRegions,
        items: targets,
        layers: check.layers,
        subtitleConfig: check.subCfg,
        mediaPool: mediaPoolEntries,
        rotTagByLayerID: rotByLayer,
        options: {
          convertBannerCurrency,
          matchRegionMediaTags,
          switchSubtitleLanguage,
          localizeDisclaimerText,
          createRegionSubfolders
        }
      });
      for (const d of diags) {
        const prev = mergedByRegion.get(d.region);
        if (!prev) {
          mergedByRegion.set(d.region, {
            region: d.region,
            spec: d.spec,
            matchedMediaCount: d.matchedMediaCount,
            warnings: new Set(d.warnings)
          });
        } else {
          prev.matchedMediaCount = Math.max(prev.matchedMediaCount, d.matchedMediaCount);
          for (const w of d.warnings) prev.warnings.add(w);
        }
      }
    }
    return activeRegions
      .map((r) => mergedByRegion.get(r))
      .filter((x): x is NonNullable<typeof x> => Boolean(x))
      .map((entry) => ({
        region: entry.region,
        spec: entry.spec,
        matchedMediaCount: entry.matchedMediaCount,
        warnings: Array.from(entry.warnings)
      }));
  }, [
    enableRegionFission,
    activeRegions,
    selectedTemplates,
    layers,
    targets,
    subtitleConfig,
    mediaPoolEntries,
    rotByLayer,
    convertBannerCurrency,
    matchRegionMediaTags,
    switchSubtitleLanguage,
    localizeDisclaimerText,
    createRegionSubfolders
  ]);

  const allRegionWarnings = useMemo(() => {
    const out: string[] = [];
    for (const d of regionDiagnostics) {
      for (const w of d.warnings) {
        if (!out.includes(w)) out.push(w);
      }
    }
    return out;
  }, [regionDiagnostics]);

  const exportRoot =
    snapshot?.displaySettings.exportFolderPath || snapshot?.defaultExportFolderPath || '';
  const projectName = project?.name || '未命名项目';
  const activeTplName = project?.effects.activeTemplateName ?? null;
  const defaultParentDir = getModuleExportDirPreview(exportRoot, projectName, 'effects');
  const activeParentDir = customParentDir.trim() || defaultParentDir;
  const defaultBatchName = buildEffectsBatchFolderName({
    templateNames:
      activeRegions.length > 0
        ? [`多地区裂变_${activeRegions.length}国`]
        : selectedTemplates.length > 0
          ? selectedTemplates.map((t) => t.name)
          : activeTplName
            ? [activeTplName]
            : [],
    outputCount: Math.max(1, totalOutputs),
    fallbackLabel: activeRegions.length > 0 ? `多地区裂变_${activeRegions.length}国` : '多层特效'
  });
  const effectiveBatchName = sanitizeNameSegment(
    customBatchName.trim() || defaultBatchName,
    64,
    defaultBatchName
  );
  const previewFolderPath = joinDisplayPath(activeParentDir, effectiveBatchName);
  const firstRegionSpec = activeRegions.length > 0 ? V2_REGION_SPECS[activeRegions[0]] : null;
  const firstSampleFile =
    targets.length > 0
      ? `${buildEffectsExportStem({
          projectName,
          baseVideoName: targets[0].name,
          templateName: selectedTemplates[0]?.name ?? activeTplName,
          effectTag: firstRegionSpec?.shortTag ?? null,
          durationSeconds: getEffectiveVideoDuration(targets[0]),
          batchIndex: 1,
          includeProjectName: Boolean(snapshot?.displaySettings.includeProjectNameInExport)
        })}.mp4`
      : '';

  const missingFonts = useMemo(() => {
    const targetIDs = targets.map((t) => t.id);
    if (selectedTemplates.length === 0) {
      return findMissingFontsInLayers(layers, items, availableFonts, targetIDs, subtitleConfig);
    }
    const mergedMap = new Map<string, MissingFontReference>();
    for (const tpl of selectedTemplates) {
      const checkLayers = [...tpl.layers, ...layers.filter((l) => l.scope === 'videoOnly')];
      const tplMissing = findMissingFontsInLayers(
        checkLayers,
        items,
        availableFonts,
        targetIDs,
        tpl.subtitleConfig ?? subtitleConfig
      );
      for (const mf of tplMissing) {
        const existing = mergedMap.get(mf.fontId);
        if (!existing) {
          mergedMap.set(mf.fontId, { ...mf, layerNames: [...mf.layerNames] });
        } else {
          for (const ln of mf.layerNames) {
            if (!existing.layerNames.includes(ln)) existing.layerNames.push(ln);
          }
        }
      }
    }
    return Array.from(mergedMap.values());
  }, [selectedTemplates, layers, items, availableFonts, targets, subtitleConfig]);

  const activeDedupSpec = DEDUP_PROFILES.find((p) => p.id === dedupProfile) ?? DEDUP_PROFILES[0];

  const toggleRegion = (r: EffectsRegionPreset) => {
    setSelectedRegions((prev) =>
      prev.includes(r) ? prev.filter((x) => x !== r) : [...prev, r]
    );
  };

  return (
    <ModalBackdrop
      onDismiss={() => {
        if (!submitting) onClose();
      }}
    >
      <div
        className="dc-modal"
        onClick={(e) => e.stopPropagation()}
        style={{ width: 560, maxHeight: '88vh', overflowY: 'auto', padding: 16, gap: 11 }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 14 }}>批量套用多层特效 / 多地区自动裂变导出</strong>
          <button disabled={submitting} onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div
          style={{
            padding: 10,
            borderRadius: 8,
            background: 'var(--card)',
            border: '1px solid var(--border)',
            fontSize: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 4
          }}
        >
          <div>
            将为 <strong>{targets.length} 条视频</strong> 应用{' '}
            <strong>
              {selectedTemplates.length > 0
                ? `${selectedTemplates.length} 套模板`
                : `当前 ${layers.filter((l) => l.visible).length} 层特效`}
            </strong>
            {activeRegions.length > 0 && (
              <>
                {' '}
                × <strong>{activeRegions.length} 个投放地区</strong>
              </>
            )}
            ，预计输出 <strong>{totalOutputs} 条成片</strong>。
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
            • 已单独微调位置/打码或裁剪主轨的视频，会自动保留各自专属微调与剪辑结果。
          </div>
        </div>

        {missingFonts.length > 0 && (
          <div
            style={{
              padding: 10,
              borderRadius: 8,
              background: 'color-mix(in srgb, var(--warning) 12%, var(--card))',
              border: '1px solid var(--warning)',
              display: 'flex',
              flexDirection: 'column',
              gap: 6
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 12,
                fontWeight: 600,
                color: 'var(--warning)'
              }}
            >
              <AlertTriangle size={14} />
              检测到 {missingFonts.length} 款字体缺失，导出将回退为系统默认字体
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
              {missingFonts.map((m) => `「${m.fontLabel}」（${m.layerNames.join('、')}）`).join('；')}
            </div>
            <div>
              <button
                type="button"
                className="dc-btn dc-btn-xs dc-btn-primary"
                onClick={onOpenFontManager}
              >
                去字体库补导字体
              </button>
            </div>
          </div>
        )}

        {/* Anti-Duplicate / Ad-Platform Dedup Engine */}
        <div
          style={{
            padding: 10,
            borderRadius: 8,
            background: 'var(--card)',
            border:
              dedupProfile !== 'off'
                ? '1px solid color-mix(in srgb, var(--accent) 45%, var(--border))'
                : '1px solid var(--border)',
            display: 'flex',
            flexDirection: 'column',
            gap: 6
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, fontWeight: 600 }}>
              <Shield size={13} color={dedupProfile !== 'off' ? 'var(--accent)' : 'var(--text-tertiary)'} />
              投流防搬运去重（仅作用于底层视频，不模糊横幅/花字/字幕）
            </span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 5 }}>
            {DEDUP_PROFILES.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`dc-btn dc-btn-xs ${dedupProfile === p.id ? 'dc-btn-primary' : ''}`}
                style={{ justifyContent: 'center' }}
                onClick={() => setDedupProfile(p.id)}
              >
                {p.shortLabel}
              </button>
            ))}
          </div>
          <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)', lineHeight: 1.45 }}>
            {activeDedupSpec.description}
          </div>
        </div>

        {/* One-Click Multi-Region Automatic Fission (V2 Native) */}
        <div
          style={{
            borderRadius: 8,
            border: enableRegionFission
              ? '1px solid color-mix(in srgb, var(--accent) 50%, var(--border))'
              : '1px solid var(--border)',
            overflow: 'hidden'
          }}
        >
          <label
            style={{
              padding: '8px 10px',
              background: 'var(--card)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              cursor: 'pointer',
              fontSize: 11.5,
              fontWeight: 600
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <input
                type="checkbox"
                checked={enableRegionFission}
                onChange={(e) => setEnableRegionFission(e.target.checked)}
              />
              <Globe size={13} color="var(--accent)" />
              一键多地区自动裂变（1 套母版同步出多国版本）
            </span>
            <span style={{ fontSize: 10.5, color: 'var(--accent)' }}>
              {enableRegionFission ? `已选 ${selectedRegions.length} 国` : '未开启'}
            </span>
          </label>

          {enableRegionFission && (
            <div
              style={{
                padding: 10,
                background: 'var(--surface)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>选择目标投放地区与钱包：</span>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button
                    type="button"
                    className="dc-btn dc-btn-xs"
                    onClick={() => setSelectedRegions([...V2_OVERSEAS_QUICK_REGIONS])}
                  >
                    出海 4 国
                  </button>
                  <button
                    type="button"
                    className="dc-btn dc-btn-xs"
                    onClick={() => setSelectedRegions([...ALL_V2_REGIONS])}
                  >
                    全选
                  </button>
                  <button
                    type="button"
                    className="dc-btn dc-btn-xs"
                    onClick={() => setSelectedRegions([])}
                  >
                    清空
                  </button>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5 }}>
                {ALL_V2_REGIONS.map((region) => {
                  const isPicked = selectedRegions.includes(region);
                  const spec = V2_REGION_SPECS[region];
                  return (
                    <label
                      key={region}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 6,
                        padding: '5px 8px',
                        borderRadius: 6,
                        cursor: 'pointer',
                        fontSize: 11,
                        background: isPicked
                          ? 'color-mix(in srgb, var(--accent) 14%, var(--card))'
                          : 'var(--card)',
                        border: isPicked
                          ? '1px solid color-mix(in srgb, var(--accent) 55%, transparent)'
                          : '1px solid var(--border)'
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                        <input
                          type="checkbox"
                          checked={isPicked}
                          onChange={() => toggleRegion(region)}
                        />
                        <span>{region}</span>
                      </span>
                      <span style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>
                        {spec.langLabel}
                      </span>
                    </label>
                  );
                })}
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: '4px 10px',
                  fontSize: 11,
                  color: 'var(--text-secondary)'
                }}
              >
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <input
                    type="checkbox"
                    checked={convertBannerCurrency}
                    onChange={(e) => setConvertBannerCurrency(e.target.checked)}
                  />
                  横幅自动换汇与切钱包图标
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <input
                    type="checkbox"
                    checked={matchRegionMediaTags}
                    onChange={(e) => setMatchRegionMediaTags(e.target.checked)}
                  />
                  按地区标签交集自动换素材
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <input
                    type="checkbox"
                    checked={switchSubtitleLanguage}
                    onChange={(e) => setSwitchSubtitleLanguage(e.target.checked)}
                  />
                  自动切对应语种缓存字幕
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <input
                    type="checkbox"
                    checked={localizeDisclaimerText}
                    onChange={(e) => setLocalizeDisclaimerText(e.target.checked)}
                  />
                  免责声明花字自动本地化
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <input
                    type="checkbox"
                    checked={createRegionSubfolders}
                    onChange={(e) => setCreateRegionSubfolders(e.target.checked)}
                  />
                  按地区分建子文件夹归档
                </label>
              </div>

              {allRegionWarnings.length > 0 && (
                <div
                  style={{
                    padding: '7px 9px',
                    borderRadius: 6,
                    background: 'color-mix(in srgb, var(--warning) 10%, var(--card))',
                    border: '1px solid color-mix(in srgb, var(--warning) 45%, transparent)',
                    fontSize: 10.5,
                    color: 'var(--warning)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 3,
                    maxHeight: 90,
                    overflowY: 'auto'
                  }}
                >
                  <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <AlertTriangle size={12} />
                    裂变前诊断提示（{allRegionWarnings.length} 项回退提醒）
                  </strong>
                  {allRegionWarnings.slice(0, 6).map((w, i) => (
                    <div key={i} style={{ color: 'var(--text-secondary)' }}>
                      • {w}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {stitchSlots.length > 0 && (
          <label style={{ fontSize: 11.5, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span>导出完成后自动送入「拼接台」槽位（可选）</span>
            <select
              className="dc-select"
              value={sendToSlotID}
              onChange={(e) => setSendToSlotID(e.target.value)}
            >
              <option value="">仅导出到文件夹，不送入拼接台</option>
              {stitchSlots.map((sl) => (
                <option key={sl.id} value={sl.id}>
                  自动送入拼接台槽位：{sl.name}
                </option>
              ))}
            </select>
          </label>
        )}

        {/* Advanced Fission & Tag Pool Rotation */}
        <div style={{ borderRadius: 8, border: '1px solid var(--border)', overflow: 'hidden' }}>
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            style={{
              width: '100%',
              padding: '8px 10px',
              background: 'var(--card)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              fontSize: 11.5,
              fontWeight: 600,
              color: 'var(--accent)'
            }}
          >
            <span>进阶裂变选项（标签池素材轮换 / 多模板交叉裂变）</span>
            <span>{showAdvanced ? '收起 ▲' : '展开 ▼'}</span>
          </button>

          {showAdvanced && (
            <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 10, background: 'var(--surface)' }}>
              {mediaLayers.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <div style={{ fontSize: 11, fontWeight: 600 }}>单层按标签池轮换素材（防素材同质化）</div>
                  {mediaLayers.map((ml) => (
                    <div key={ml.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <span className="truncate" style={{ fontSize: 11 }}>{ml.name}</span>
                      <select
                        className="dc-select"
                        style={{ fontSize: 11, padding: '3px 6px' }}
                        value={rotByLayer[ml.id] ?? ''}
                        onChange={(e) =>
                          setRotByLayer((prev) => ({ ...prev, [ml.id]: e.target.value }))
                        }
                      >
                        <option value="">固定使用当前素材</option>
                        {allTags.map((tg) => (
                          <option key={tg} value={tg}>
                            从 #{tg} 标签池轮换抽素材
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              )}

              {templates.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <div style={{ fontSize: 11, fontWeight: 600 }}>勾选多套模板批量裂变（不勾选则仅用当前画布模板）</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 110, overflowY: 'auto' }}>
                    {templates.map((t) => (
                      <label key={t.id} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11 }}>
                        <input
                          type="checkbox"
                          checked={Boolean(pickedTemplateIDs[t.id])}
                          onChange={(e) =>
                            setPickedTemplateIDs((p) => ({ ...p, [t.id]: e.target.checked }))
                          }
                        />
                        {t.name}（{t.layers.length} 层）
                      </label>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Export Destination & Batch Folder Preview */}
        <div
          style={{
            padding: 10,
            borderRadius: 8,
            background: 'var(--card)',
            border: '1px solid var(--border)',
            display: 'flex',
            flexDirection: 'column',
            gap: 7
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span style={{ fontSize: 11.5, fontWeight: 600 }}>导出位置与批次目录</span>
            <div style={{ display: 'flex', gap: 4 }}>
              <button
                type="button"
                className="dc-btn dc-btn-xs"
                onClick={async () => {
                  try {
                    const picked = await window.dramacut.pickFilesOrFolders({
                      title: '选择本次特效批量导出父目录',
                      multiple: false,
                      directories: true
                    });
                    if (picked[0]) setCustomParentDir(picked[0]);
                  } catch (err) {
                    const errSnap = await window.dramacut
                      .setStatusMessage(formatIPCError(err))
                      .catch(() => null);
                    if (errSnap) useStudioStore.getState().setSnapshot(errSnap);
                  }
                }}
              >
                <FolderOpen size={11} />
                换目录…
              </button>
              {customParentDir && (
                <button
                  type="button"
                  className="dc-btn dc-btn-xs"
                  onClick={() => setCustomParentDir('')}
                >
                  恢复默认
                </button>
              )}
            </div>
          </div>

          <input
            className="dc-input"
            style={{ fontSize: 11.5 }}
            placeholder={`批次文件夹名（默认：${defaultBatchName}）`}
            value={customBatchName}
            onChange={(e) => setCustomBatchName(e.target.value)}
          />

          <div
            className="mono"
            style={{
              fontSize: 10.5,
              color: 'var(--text-tertiary)',
              lineHeight: 1.45,
              wordBreak: 'break-all'
            }}
          >
            <div>保存至：{previewFolderPath}</div>
            {firstSampleFile && (
              <div>
                首条示例：
                {createRegionSubfolders && activeRegions.length > 1 && firstRegionSpec
                  ? `${firstRegionSpec.folderTag}/${firstSampleFile}`
                  : firstSampleFile}
              </div>
            )}
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="dc-btn" disabled={submitting} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="dc-btn dc-btn-primary"
            disabled={
              submitting ||
              targets.length === 0 ||
              (enableRegionFission && selectedRegions.length === 0)
            }
            onClick={async () => {
              if (submitting) return;
              setSubmitting(true);
              try {
                const cleanedRot: Record<string, string> = {};
                for (const [k, v] of Object.entries(rotByLayer)) {
                  if (v) cleanedRot[k] = v;
                }
                const snap = await runStudioAction(() =>
                  window.dramacut.enqueueEffectsV2Batch({
                    itemIDs: targets.map((i) => i.id),
                    autoSendToStitchSlotID: sendToSlotID || null,
                    templateIDs: selectedTemplates.map((t) => t.id),
                    tagRotationByLayerID: cleanedRot,
                    customParentDir: customParentDir.trim() || null,
                    batchName: customBatchName.trim() || null,
                    dedupProfile,
                    regionFission:
                      enableRegionFission && selectedRegions.length > 0
                        ? {
                            regions: selectedRegions,
                            convertBannerCurrency,
                            matchRegionMediaTags,
                            switchSubtitleLanguage,
                            localizeDisclaimerText,
                            createRegionSubfolders
                          }
                        : null
                  })
                );
                if (snap) onClose();
              } finally {
                setSubmitting(false);
              }
            }}
          >
            加入导出队列 ({totalOutputs} 条){missingFonts.length > 0 ? ' · 按默认字体' : ''}
          </button>
        </div>
      </div>
    </ModalBackdrop>
  );
};
