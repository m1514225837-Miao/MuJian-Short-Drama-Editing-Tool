import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Check,
  LayoutTemplate,
  Plus,
  Sparkles,
  Trash2,
  X
} from 'lucide-react';
import {
  STITCH_POOL_CATEGORIES,
  type BuiltinStitchTemplate,
  type CustomStitchTemplate,
  type StitchPoolCategory,
  type StitchSlot,
  type StitchTemplateSlotSpec
} from '@shared/types';
import {
  BUILTIN_STITCH_TEMPLATES,
  STITCH_QUICK_SLOT_PRESETS,
  countMatchingSlotItems,
  sanitizeTemplateSlotSpecs
} from '@shared/stitch-combiner';
import { slotColor, type StudioPalette } from '@shared/theme';
import { runStudioAction } from '../store/useStudioStore';
import { ModalBackdrop } from './ModalBackdrop';

interface DraftSlotRow {
  uid: string;
  name: string;
  requirement: string;
  recommendedPoolCategory: StitchPoolCategory | '';
}

let draftUidSeq = 1;
function nextDraftUid(): string {
  draftUidSeq += 1;
  return `draft-slot-${draftUidSeq}`;
}

function specsToDraftRows(specs: StitchTemplateSlotSpec[]): DraftSlotRow[] {
  if (specs.length === 0) {
    return [
      {
        uid: nextDraftUid(),
        name: '槽位 1',
        requirement: '',
        recommendedPoolCategory: ''
      }
    ];
  }
  return specs.map((spec) => ({
    uid: nextDraftUid(),
    name: spec.name,
    requirement: spec.requirement ?? '',
    recommendedPoolCategory: spec.recommendedPoolCategory ?? ''
  }));
}

export interface StitchTemplateEditorModalProps {
  mode: 'create' | 'edit' | 'saveCurrent';
  editingTemplate?: CustomStitchTemplate;
  currentSlots: StitchSlot[];
  palette: StudioPalette;
  onClose: () => void;
  onSaved?: (applied: boolean) => void;
}

export const StitchTemplateEditorModal: React.FC<StitchTemplateEditorModalProps> = ({
  mode,
  editingTemplate,
  currentSlots,
  palette,
  onClose,
  onSaved
}) => {
  const initialSpecs: StitchTemplateSlotSpec[] = useMemo(() => {
    if (mode === 'edit' && editingTemplate) {
      return editingTemplate.slots;
    }
    if (mode === 'saveCurrent') {
      return currentSlots.map((s) => ({
        name: s.name,
        requirement: s.requirement ?? '',
        recommendedPoolCategory: s.recommendedPoolCategory
      }));
    }
    return [
      {
        name: '口播',
        requirement: '人物口播开场，快速吸引停留',
        recommendedPoolCategory: '主妇口播'
      },
      {
        name: '引导下载',
        requirement: '结尾行动号召引导下载',
        recommendedPoolCategory: '下载引导'
      }
    ];
  }, [mode, editingTemplate, currentSlots]);

  const [name, setName] = useState(() => {
    if (mode === 'edit' && editingTemplate) return editingTemplate.name;
    if (mode === 'saveCurrent') return `自定义${currentSlots.length}段模版`;
    return '';
  });
  const [description, setDescription] = useState(() =>
    mode === 'edit' && editingTemplate ? editingTemplate.description : ''
  );
  const [rows, setRows] = useState<DraftSlotRow[]>(() => specsToDraftRows(initialSpecs));
  const [preserveMatching, setPreserveMatching] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [saving, onClose]);

  const sanitizedSpecs = useMemo(
    () =>
      sanitizeTemplateSlotSpecs(
        rows.map((r) => ({
          name: r.name,
          requirement: r.requirement,
          recommendedPoolCategory: r.recommendedPoolCategory || undefined
        }))
      ),
    [rows]
  );

  const totalCurrentItems = useMemo(
    () => currentSlots.reduce((sum, s) => sum + s.items.length, 0),
    [currentSlots]
  );

  const matchInfo = useMemo(
    () => countMatchingSlotItems(currentSlots, sanitizedSpecs),
    [currentSlots, sanitizedSpecs]
  );

  const canSave = name.trim().length > 0 && sanitizedSpecs.length > 0 && !saving;

  const updateRow = (uid: string, patch: Partial<DraftSlotRow>) => {
    setRows((prev) => prev.map((row) => (row.uid === uid ? { ...row, ...patch } : row)));
  };

  const moveRow = (index: number, delta: -1 | 1) => {
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= rows.length) return;
    setRows((prev) => {
      const copy = [...prev];
      [copy[index], copy[nextIdx]] = [copy[nextIdx], copy[index]];
      return copy;
    });
  };

  const removeRow = (uid: string) => {
    setRows((prev) => (prev.length <= 1 ? prev : prev.filter((r) => r.uid !== uid)));
  };

  const appendPresetRow = (spec?: StitchTemplateSlotSpec) => {
    setRows((prev) => [
      ...prev,
      {
        uid: nextDraftUid(),
        name: spec?.name ?? `槽位 ${prev.length + 1}`,
        requirement: spec?.requirement ?? '',
        recommendedPoolCategory: spec?.recommendedPoolCategory ?? ''
      }
    ]);
  };

  const loadStarterSpecs = (specs: StitchTemplateSlotSpec[]) => {
    setRows(specsToDraftRows(specs));
  };

  const handleSubmit = async (applyAfterSave: boolean) => {
    if (!canSave) return;
    setSaving(true);
    try {
      const snap = await runStudioAction(() =>
        window.dramacut.saveCustomStitchTemplate({
          id: mode === 'edit' && editingTemplate ? editingTemplate.id : null,
          name: name.trim(),
          description: description.trim(),
          slots: sanitizedSpecs,
          applyAfterSave,
          preserveMatchingItems: applyAfterSave ? preserveMatching : false
        })
      );
      if (snap) {
        onSaved?.(applyAfterSave);
        onClose();
      }
    } finally {
      setSaving(false);
    }
  };

  const modalTitle =
    mode === 'edit'
      ? '编辑自定义槽位模版'
      : mode === 'saveCurrent'
        ? '保存当前槽位为自定义模版'
        : '创建自定义槽位模版';

  return (
    <ModalBackdrop onDismiss={() => { if (!saving) onClose(); }}>
      <div
        className="dc-modal"
        onClick={(e) => e.stopPropagation()}
        style={{ width: 640, maxWidth: '94vw', padding: 16, gap: 12 }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <LayoutTemplate size={16} color="var(--accent)" />
            <strong style={{ fontSize: 14.5 }}>{modalTitle}</strong>
          </div>
          <button disabled={saving} onClick={() => { if (!saving) onClose(); }} title="关闭">
            <X size={16} />
          </button>
        </div>

        {/* Name & Description */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.2fr', gap: 8 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
            <span style={{ color: 'var(--text-secondary)' }}>
              模版名称 <span style={{ color: 'var(--danger)' }}>*</span>
            </span>
            <input
              className="dc-input"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：美区五段转化模版 / 极简三段口播"
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
            <span style={{ color: 'var(--text-secondary)' }}>模版说明 / 适用场景（可选）</span>
            <input
              className="dc-input"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="例如：适合网赚短剧首轮放量测品"
            />
          </label>
        </div>

        {/* Starter shortcuts for new templates */}
        {mode === 'create' && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 5,
              flexWrap: 'wrap',
              padding: '6px 9px',
              borderRadius: 7,
              background: 'var(--panel)',
              border: '1px solid var(--border)'
            }}
          >
            <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>快速套用起点：</span>
            <button
              className="dc-btn dc-btn-xs"
              onClick={() =>
                loadStarterSpecs(
                  currentSlots.map((s) => ({
                    name: s.name,
                    requirement: s.requirement ?? '',
                    recommendedPoolCategory: s.recommendedPoolCategory
                  }))
                )
              }
            >
              当前工作台 ({currentSlots.length}槽)
            </button>
            {BUILTIN_STITCH_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                className="dc-btn dc-btn-xs"
                onClick={() => loadStarterSpecs(tpl.slots)}
              >
                {tpl.name}
              </button>
            ))}
          </div>
        )}

        {/* Live Flow Preview */}
        <div
          style={{
            padding: '7px 10px',
            borderRadius: 7,
            background: 'var(--card)',
            border: '1px solid var(--border)',
            display: 'flex',
            flexDirection: 'column',
            gap: 5
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 600 }}>
              拼接链路实时预览（{sanitizedSpecs.length} 个有效槽位）
            </span>
            <span style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
              按顺序首尾拼接裂变
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
            {sanitizedSpecs.length === 0 ? (
              <span style={{ fontSize: 11, color: 'var(--warning)' }}>请至少填写 1 个槽位名称</span>
            ) : (
              sanitizedSpecs.map((spec, idx) => {
                const color = slotColor(idx, palette);
                return (
                  <React.Fragment key={`${spec.name}-${idx}`}>
                    <span
                      className="dc-badge"
                      style={{
                        background: `color-mix(in srgb, ${color} 16%, transparent)`,
                        border: `1px solid color-mix(in srgb, ${color} 40%, transparent)`,
                        color,
                        fontSize: 11
                      }}
                    >
                      {idx + 1}. {spec.name}
                    </span>
                    {idx < sanitizedSpecs.length - 1 && (
                      <ArrowRight size={11} color="var(--text-tertiary)" />
                    )}
                  </React.Fragment>
                );
              })
            )}
          </div>
        </div>

        {/* Editable Slot Rows */}
        <div
          style={{
            maxHeight: 280,
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 7,
            paddingRight: 2
          }}
        >
          {rows.map((row, idx) => {
            const color = slotColor(idx, palette);
            return (
              <div
                key={row.uid}
                style={{
                  padding: '8px 9px',
                  borderRadius: 8,
                  background: 'var(--panel)',
                  border: '1px solid var(--border)',
                  borderLeft: `4px solid ${color}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span
                    className="mono"
                    style={{
                      width: 22,
                      height: 22,
                      borderRadius: 5,
                      background: `color-mix(in srgb, ${color} 18%, transparent)`,
                      color,
                      fontSize: 11,
                      fontWeight: 700,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0
                    }}
                  >
                    {String(idx + 1).padStart(2, '0')}
                  </span>

                  <input
                    className="dc-input"
                    style={{ flex: 1.2 }}
                    value={row.name}
                    onChange={(e) => updateRow(row.uid, { name: e.target.value })}
                    placeholder="槽位名称（如：口播 / 展示到账 / 引导下载）"
                  />

                  <select
                    className="dc-select"
                    style={{ width: 136, fontSize: 11 }}
                    title="推荐匹配的跨项目公共素材池分类（可选）"
                    value={row.recommendedPoolCategory}
                    onChange={(e) =>
                      updateRow(row.uid, {
                        recommendedPoolCategory: e.target.value as StitchPoolCategory | ''
                      })
                    }
                  >
                    <option value="">公共池：不限定</option>
                    {STITCH_POOL_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        推荐：{cat}
                      </option>
                    ))}
                  </select>

                  <div style={{ display: 'flex', gap: 3, flexShrink: 0 }}>
                    <button
                      className="dc-btn dc-btn-xs"
                      disabled={idx === 0}
                      title="上移槽位"
                      onClick={() => moveRow(idx, -1)}
                    >
                      <ArrowUp size={11} />
                    </button>
                    <button
                      className="dc-btn dc-btn-xs"
                      disabled={idx === rows.length - 1}
                      title="下移槽位"
                      onClick={() => moveRow(idx, 1)}
                    >
                      <ArrowDown size={11} />
                    </button>
                    <button
                      className="dc-btn dc-btn-xs dc-btn-danger"
                      disabled={rows.length <= 1}
                      title="删除槽位"
                      onClick={() => removeRow(row.uid)}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                </div>

                <input
                  className="dc-input"
                  style={{ fontSize: 11.5 }}
                  value={row.requirement}
                  onChange={(e) => updateRow(row.uid, { requirement: e.target.value })}
                  placeholder="视频内容要求提示（可选，如：展示真实提现到账弹窗，3-5 秒）"
                />
              </div>
            );
          })}
        </div>

        {/* Quick-add slot chips */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>快捷添加槽位：</span>
          {STITCH_QUICK_SLOT_PRESETS.map((preset) => (
            <button
              key={preset.name}
              className="dc-btn dc-btn-xs"
              onClick={() => appendPresetRow(preset)}
            >
              <Plus size={10} />
              {preset.name}
            </button>
          ))}
          <button
            className="dc-btn dc-btn-xs dc-btn-primary"
            onClick={() => appendPresetRow()}
          >
            <Plus size={10} />
            空白槽位
          </button>
        </div>

        {/* Footer */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            paddingTop: 8,
            borderTop: '1px solid var(--border)',
            flexWrap: 'wrap'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {totalCurrentItems > 0 && matchInfo.matchingItemCount > 0 ? (
              <label
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  fontSize: 11.5,
                  color: 'var(--text-secondary)',
                  cursor: 'pointer'
                }}
              >
                <input
                  type="checkbox"
                  checked={preserveMatching}
                  onChange={(e) => setPreserveMatching(e.target.checked)}
                />
                套用时保留同名槽位已添加视频（{matchInfo.matchingItemCount} 条）
              </label>
            ) : (
              <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                自定义模版跨项目保存，随时一键复用
              </span>
            )}
          </div>

          <div style={{ display: 'flex', gap: 7 }}>
            <button className="dc-btn" disabled={saving} onClick={onClose}>
              取消
            </button>
            <button
              className="dc-btn"
              disabled={!canSave}
              onClick={() => void handleSubmit(false)}
            >
              仅保存模版
            </button>
            <button
              className="dc-btn dc-btn-primary"
              disabled={!canSave}
              onClick={() => void handleSubmit(true)}
            >
              <Check size={13} />
              保存并立即套用
            </button>
          </div>
        </div>
      </div>
    </ModalBackdrop>
  );
};

export interface StitchSwitchTemplateConfirmModalProps {
  target:
    | { kind: 'builtin'; template: BuiltinStitchTemplate }
    | { kind: 'custom'; template: CustomStitchTemplate };
  currentSlots: StitchSlot[];
  palette: StudioPalette;
  onClose: () => void;
  onApplied: (preserveMatchingItems: boolean) => void;
}

export const StitchSwitchTemplateConfirmModal: React.FC<StitchSwitchTemplateConfirmModalProps> = ({
  target,
  currentSlots,
  palette,
  onClose,
  onApplied
}) => {
  const totalItems = currentSlots.reduce((sum, s) => sum + s.items.length, 0);
  const matchInfo = countMatchingSlotItems(currentSlots, target.template.slots);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <ModalBackdrop onDismiss={onClose}>
      <div
        className="dc-modal"
        onClick={(e) => e.stopPropagation()}
        style={{ width: 480, maxWidth: '92vw', padding: 16, gap: 12 }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <AlertCircle size={16} color="var(--warning)" />
            <strong style={{ fontSize: 14 }}>
              切换到{target.kind === 'builtin' ? '内置' : '自定义'}模版「{target.template.name}」
            </strong>
          </div>
          <button onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
          当前拼接台槽位中已有 <strong>{totalItems}</strong> 条视频素材。切换模版将按新结构重建槽位（切换后可随时撤销恢复）。
        </div>

        <div
          style={{
            padding: '8px 10px',
            borderRadius: 7,
            background: 'var(--panel)',
            border: '1px solid var(--border)',
            display: 'flex',
            flexDirection: 'column',
            gap: 5
          }}
        >
          <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
            目标模版结构（{target.template.slots.length} 个槽位）：
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
            {target.template.slots.map((slot, idx) => (
              <React.Fragment key={`${slot.name}-${idx}`}>
                <span
                  className="dc-badge"
                  style={{
                    background: `color-mix(in srgb, ${slotColor(idx, palette)} 16%, transparent)`,
                    color: slotColor(idx, palette),
                    fontSize: 10.5
                  }}
                >
                  {idx + 1}. {slot.name}
                </span>
                {idx < target.template.slots.length - 1 && (
                  <ArrowRight size={10} color="var(--text-tertiary)" />
                )}
              </React.Fragment>
            ))}
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 7, flexWrap: 'wrap' }}>
          <button className="dc-btn" onClick={onClose}>
            取消
          </button>
          <button
            className="dc-btn dc-btn-danger"
            onClick={() => {
              onApplied(false);
              onClose();
            }}
          >
            清空并套用新模版
          </button>
          {matchInfo.matchingItemCount > 0 && (
            <button
              className="dc-btn dc-btn-primary"
              onClick={() => {
                onApplied(true);
                onClose();
              }}
            >
              <Sparkles size={12} />
              保留同名槽位视频 ({matchInfo.matchingItemCount}条)
            </button>
          )}
        </div>
      </div>
    </ModalBackdrop>
  );
};
