import React, { useEffect, useMemo, useState } from 'react';
import { Check, CheckCircle2, Pencil, Plus, RotateCcw, Tag, Trash2, X } from 'lucide-react';
import {
  EFFECTS_TAG_GROUPS,
  type EffectsPoolMeta,
  type EffectsTagDef,
  type EffectsTagGroup
} from '@shared/types';
import {
  EFFECTS_TAG_COLOR_SWATCHES,
  normalizeEffectsPoolMeta
} from '@shared/effects-v2';
import { formatIPCError, runStudioAction, useStudioStore } from '../store/useStudioStore';
import { ModalBackdrop } from './ModalBackdrop';

// ============================================================================
// 1. Tag Catalog Manager Modal (Built-in + Custom Tag Rename / Recolor / CRUD)
// ============================================================================

export const TagCatalogManagerModal: React.FC<{
  poolMeta: EffectsPoolMeta;
  tagUsageCounts: Record<string, number>;
  onClose: () => void;
}> = ({ poolMeta, tagUsageCounts, onClose }) => {
  const normalized = useMemo(() => normalizeEffectsPoolMeta(poolMeta), [poolMeta]);
  const catalog = normalized.tagCatalog ?? [];

  const [newName, setNewName] = useState('');
  const [newGroup, setNewGroup] = useState<EffectsTagGroup>('自定义');
  const [newColor, setNewColor] = useState(EFFECTS_TAG_COLOR_SWATCHES[0]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editGroup, setEditGroup] = useState<EffectsTagGroup>('自定义');
  const [editColor, setEditColor] = useState('#10B981');
  const [colorPickerForId, setColorPickerForId] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (busy) return;
      if (editingId) {
        setEditingId(null);
      } else if (colorPickerForId) {
        setColorPickerForId(null);
      } else {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, editingId, colorPickerForId, onClose]);

  const grouped = useMemo(() => {
    return EFFECTS_TAG_GROUPS.map((g) => ({
      group: g,
      items: catalog.filter((t) => t.group === g)
    })).filter((sec) => sec.items.length > 0 || sec.group === '自定义');
  }, [catalog]);

  const startEdit = (tag: EffectsTagDef) => {
    setErrMsg('');
    setEditingId(tag.id);
    setEditName(tag.name);
    setEditGroup(tag.group);
    setEditColor(tag.color);
    setColorPickerForId(null);
  };

  const commitEdit = async (tag: EffectsTagDef) => {
    if (busy) return;
    const clean = editName.trim();
    if (!clean) {
      setErrMsg('标签名不能为空。');
      return;
    }
    setBusy(true);
    try {
      setErrMsg('');
      const snap = await window.dramacut.updateEffectsTag(tag.id, {
        name: clean,
        group: editGroup,
        color: editColor
      });
      useStudioStore.getState().setSnapshot(snap);
      setEditingId(null);
    } catch (err) {
      setErrMsg(formatIPCError(err) || '更新标签失败');
    } finally {
      setBusy(false);
    }
  };

  const handleCreate = async () => {
    if (busy) return;
    const clean = newName.trim();
    if (!clean) return;
    setBusy(true);
    try {
      setErrMsg('');
      const snap = await window.dramacut.createEffectsTag({
        name: clean,
        group: newGroup,
        color: newColor
      });
      useStudioStore.getState().setSnapshot(snap);
      setNewName('');
    } catch (err) {
      setErrMsg(formatIPCError(err) || '新建标签失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalBackdrop onDismiss={() => { if (!busy) onClose(); }}>
      <div
        className="dc-modal"
        onClick={(e) => e.stopPropagation()}
        style={{ width: 620, maxHeight: '86vh', padding: 18, gap: 12 }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
          <div>
            <strong style={{ fontSize: 15, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Tag size={15} color="var(--accent)" />
              特效标签库管理
            </strong>
            <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 3 }}>
              所有内置标签与自定义标签均可自由改名、改色、调整分组或删除；重命名后自动同步至全部已关联素材与特效台默认落点，并便携保存在素材库目录的 <code className="mono">.dramacut-tags.json</code> 中。
            </div>
          </div>
          <button disabled={busy} onClick={onClose} style={{ color: 'var(--text-secondary)', padding: 2 }}>
            <X size={16} />
          </button>
        </div>

        {/* Create New Tag Bar */}
        <div
          style={{
            padding: 10,
            borderRadius: 9,
            background: 'var(--card)',
            border: '1px solid var(--border)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8
          }}
        >
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input
              className="dc-input"
              maxLength={40}
              style={{ flex: 1 }}
              placeholder="输入新标签名（如：美区爆款、手势引导、竖屏弹窗）…"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) void handleCreate();
              }}
            />
            <select
              className="dc-select"
              value={newGroup}
              onChange={(e) => setNewGroup(e.target.value as EffectsTagGroup)}
            >
              {EFFECTS_TAG_GROUPS.map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </select>
            <button
              className="dc-btn dc-btn-primary"
              disabled={busy || !newName.trim()}
              onClick={() => void handleCreate()}
            >
              <Plus size={13} />
              新建标签
            </button>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>色点：</span>
            {EFFECTS_TAG_COLOR_SWATCHES.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setNewColor(c)}
                style={{
                  width: 16,
                  height: 16,
                  borderRadius: '50%',
                  background: c,
                  outline: newColor === c ? '2px solid var(--text-primary)' : 'none',
                  outlineOffset: 2
                }}
              />
            ))}
          </div>
        </div>

        {errMsg && (
          <div
            style={{
              padding: '6px 10px',
              borderRadius: 6,
              background: 'color-mix(in srgb, var(--danger) 14%, transparent)',
              color: 'var(--danger)',
              fontSize: 11.5
            }}
          >
            {errMsg}
          </div>
        )}

        {/* Grouped Tag List */}
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12, paddingRight: 4 }}>
          {grouped.map(({ group, items }) => (
            <div key={group} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--text-secondary)', display: 'flex', justifyContent: 'space-between' }}>
                <span>{group}</span>
                <span style={{ color: 'var(--text-tertiary)', fontWeight: 400 }}>{items.length} 个标签</span>
              </div>

              {items.length === 0 ? (
                <div style={{ fontSize: 11, color: 'var(--text-tertiary)', padding: '6px 10px', borderRadius: 7, border: '1px dashed var(--border)' }}>
                  暂无自定义标签，可在上方新建或直接在素材卡片/抽屉中输入创建
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {items.map((tag) => {
                    const isEditing = editingId === tag.id;
                    const usage = tagUsageCounts[tag.name] ?? 0;

                    return (
                      <div
                        key={tag.id}
                        style={{
                          padding: '7px 10px',
                          borderRadius: 8,
                          background: 'var(--card)',
                          border: isEditing ? '1px solid var(--accent)' : '1px solid var(--border)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 0 }}>
                            <button
                              type="button"
                              title="点击更换色点"
                              onClick={() =>
                                setColorPickerForId((prev) => (prev === tag.id ? null : tag.id))
                              }
                              style={{
                                width: 13,
                                height: 13,
                                borderRadius: '50%',
                                background: isEditing ? editColor : tag.color,
                                flexShrink: 0,
                                border: '1px solid rgba(255,255,255,0.25)'
                              }}
                            />

                            {isEditing ? (
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1 }}>
                                <input
                                  className="dc-input"
                                  autoFocus
                                  maxLength={40}
                                  style={{ padding: '3px 8px', flex: 1 }}
                                  value={editName}
                                  onChange={(e) => setEditName(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) void commitEdit(tag);
                                    if (e.key === 'Escape') {
                                      e.stopPropagation();
                                      setEditingId(null);
                                    }
                                  }}
                                />
                                <select
                                  className="dc-select"
                                  style={{ padding: '3px 6px', fontSize: 11 }}
                                  value={editGroup}
                                  onChange={(e) => setEditGroup(e.target.value as EffectsTagGroup)}
                                >
                                  {EFFECTS_TAG_GROUPS.map((g) => (
                                    <option key={g} value={g}>
                                      {g}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            ) : (
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                                <span
                                  onDoubleClick={() => startEdit(tag)}
                                  title="双击重命名"
                                  className="truncate"
                                  style={{ fontSize: 12.5, fontWeight: 600, cursor: 'text' }}
                                >
                                  {tag.name}
                                </span>
                                {tag.builtin && (
                                  <span
                                    style={{
                                      fontSize: 9.5,
                                      padding: '1px 5px',
                                      borderRadius: 4,
                                      background: 'var(--card-secondary)',
                                      color: 'var(--text-tertiary)',
                                      flexShrink: 0
                                    }}
                                  >
                                    {tag.defaultName && tag.defaultName !== tag.name
                                      ? `内置 · 原「${tag.defaultName}」`
                                      : '内置 · 可改名'}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                            <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                              {usage} 项素材
                            </span>
                            {isEditing ? (
                              <>
                                <button
                                  className="dc-btn dc-btn-xs dc-btn-primary"
                                  onClick={() => void commitEdit(tag)}
                                >
                                  <Check size={11} />
                                  保存
                                </button>
                                <button
                                  className="dc-btn dc-btn-xs"
                                  onClick={() => setEditingId(null)}
                                >
                                  取消
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  className="dc-btn dc-btn-xs"
                                  title="重命名或调整分组"
                                  onClick={() => startEdit(tag)}
                                >
                                  <Pencil size={11} />
                                </button>
                                <button
                                  className="dc-btn dc-btn-xs dc-btn-danger"
                                  disabled={busy}
                                  title="删除该标签"
                                  onClick={async () => {
                                    if (busy) return;
                                    setBusy(true);
                                    setErrMsg('');
                                    try {
                                      const snap = await window.dramacut.deleteEffectsTag(tag.id);
                                      useStudioStore.getState().setSnapshot(snap);
                                    } catch (err) {
                                      setErrMsg(formatIPCError(err) || '删除标签失败');
                                    } finally {
                                      setBusy(false);
                                    }
                                  }}
                                >
                                  <Trash2 size={11} />
                                </button>
                              </>
                            )}
                          </div>
                        </div>

                        {colorPickerForId === tag.id && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, paddingTop: 4, borderTop: '1px solid var(--border)', flexWrap: 'wrap' }}>
                            <span style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>选择颜色：</span>
                            {EFFECTS_TAG_COLOR_SWATCHES.map((c) => (
                              <button
                                key={c}
                                type="button"
                                disabled={busy}
                                onClick={async () => {
                                  if (isEditing) {
                                    setEditColor(c);
                                    setColorPickerForId(null);
                                    return;
                                  }
                                  if (busy) return;
                                  setBusy(true);
                                  setErrMsg('');
                                  try {
                                    const snap = await window.dramacut.updateEffectsTag(tag.id, { color: c });
                                    useStudioStore.getState().setSnapshot(snap);
                                    setColorPickerForId(null);
                                  } catch (err) {
                                    setErrMsg(formatIPCError(err) || '更新标签颜色失败');
                                  } finally {
                                    setBusy(false);
                                  }
                                }}
                                style={{
                                  width: 16,
                                  height: 16,
                                  borderRadius: '50%',
                                  background: c,
                                  outline: (isEditing ? editColor : tag.color) === c ? '2px solid var(--text-primary)' : 'none',
                                  outlineOffset: 2
                                }}
                              />
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ))}
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: 8, borderTop: '1px solid var(--border)' }}>
          <button
            className="dc-btn dc-btn-xs"
            disabled={busy}
            title="恢复全部内置标签默认名称与颜色，自定义标签保持不变"
            onClick={async () => {
              if (busy) return;
              setBusy(true);
              setErrMsg('');
              try {
                const snap = await window.dramacut.resetBuiltinEffectsTags();
                useStudioStore.getState().setSnapshot(snap);
              } catch (err) {
                setErrMsg(formatIPCError(err) || '恢复默认标签失败');
              } finally {
                setBusy(false);
              }
            }}
          >
            <RotateCcw size={11} />
            恢复默认内置标签
          </button>
          <button className="dc-btn dc-btn-primary" disabled={busy} onClick={onClose}>
            完成
          </button>
        </div>
      </div>
    </ModalBackdrop>
  );
};

// ============================================================================
// 2. Batch Tagging Modal (Add / Remove Tags Across Multi-Selected Effects)
// ============================================================================

export const BatchTagAssetsModal: React.FC<{
  assetKeys: string[];
  existingTagsAcrossSelection: string[];
  poolMeta: EffectsPoolMeta;
  onClose: () => void;
}> = ({ assetKeys, existingTagsAcrossSelection, poolMeta, onClose }) => {
  const normalized = useMemo(() => normalizeEffectsPoolMeta(poolMeta), [poolMeta]);
  const catalog = normalized.tagCatalog ?? [];

  const [addTags, setAddTags] = useState<string[]>([]);
  const [removeTags, setRemoveTags] = useState<string[]>([]);
  const [customInput, setCustomInput] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [saving, onClose]);

  const toggleAdd = (name: string) => {
    setRemoveTags((prev) => prev.filter((x) => x !== name));
    setAddTags((prev) => (prev.includes(name) ? prev.filter((x) => x !== name) : [...prev, name]));
  };

  const toggleRemove = (name: string) => {
    setAddTags((prev) => prev.filter((x) => x !== name));
    setRemoveTags((prev) =>
      prev.includes(name) ? prev.filter((x) => x !== name) : [...prev, name]
    );
  };

  const appendCustom = () => {
    const clean = customInput.trim();
    if (!clean) return;
    setRemoveTags((prev) => prev.filter((x) => x !== clean));
    setAddTags((prev) => (prev.includes(clean) ? prev : [...prev, clean]));
    setCustomInput('');
  };

  return (
    <ModalBackdrop onDismiss={() => { if (!saving) onClose(); }}>
      <div
        className="dc-modal"
        onClick={(e) => e.stopPropagation()}
        style={{ width: 520, maxHeight: '85vh', padding: 18, gap: 14 }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 14.5 }}>
            批量管理标签（已选 {assetKeys.length} 项特效素材）
          </strong>
          <button disabled={saving} onClick={onClose} style={{ color: 'var(--text-secondary)' }}>
            <X size={16} />
          </button>
        </div>

        {/* Add Tags Section */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ fontSize: 12, fontWeight: 600 }}>1. 批量追加标签</div>
          <div style={{ display: 'flex', gap: 6 }}>
            <input
              className="dc-input"
              maxLength={40}
              disabled={saving}
              placeholder="输入新标签名后回车，自动加入标签库并批量贴标…"
              value={customInput}
              onChange={(e) => setCustomInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) appendCustom();
              }}
            />
            <button className="dc-btn dc-btn-xs dc-btn-primary" onClick={appendCustom}>
              加入待追加
            </button>
          </div>

          {addTags.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
              {addTags.map((t) => (
                <span
                  key={t}
                  className="dc-badge"
                  style={{
                    background: 'color-mix(in srgb, var(--accent) 20%, transparent)',
                    color: 'var(--accent)'
                  }}
                >
                  +{t}
                  <button onClick={() => setAddTags((prev) => prev.filter((x) => x !== t))}>
                    <X size={10} />
                  </button>
                </span>
              ))}
            </div>
          )}

          <div style={{ maxHeight: 160, overflowY: 'auto', display: 'flex', flexWrap: 'wrap', gap: 5, padding: 8, borderRadius: 8, background: 'var(--card)', border: '1px solid var(--border)' }}>
            {catalog.map((t) => {
              const active = addTags.includes(t.name);
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => toggleAdd(t.name)}
                  className={`dc-btn dc-btn-xs ${active ? 'dc-btn-primary' : ''}`}
                  style={{ borderRadius: 999 }}
                >
                  <span
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: '50%',
                      background: active ? 'currentColor' : t.color
                    }}
                  />
                  {t.name}
                </button>
              );
            })}
          </div>
        </div>

        {/* Remove Tags Section */}
        {existingTagsAcrossSelection.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
            <div style={{ fontSize: 12, fontWeight: 600 }}>
              2. 批量移出已有标签（点击选中要移除的标签）
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
              {existingTagsAcrossSelection.map((t) => {
                const marked = removeTags.includes(t);
                return (
                  <button
                    key={t}
                    type="button"
                    onClick={() => toggleRemove(t)}
                    className={`dc-btn dc-btn-xs ${marked ? 'dc-btn-danger' : ''}`}
                    style={{
                      borderRadius: 999,
                      textDecoration: marked ? 'line-through' : 'none'
                    }}
                  >
                    {marked ? `将移除 #${t}` : `#${t}`}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 8, borderTop: '1px solid var(--border)' }}>
          <button className="dc-btn" disabled={saving} onClick={onClose}>
            取消
          </button>
          <button
            className="dc-btn dc-btn-primary"
            disabled={saving || (addTags.length === 0 && removeTags.length === 0)}
            onClick={async () => {
              if (saving) return;
              setSaving(true);
              try {
                const snap = await runStudioAction(() =>
                  window.dramacut.batchUpdateEffectsAssetTags({
                    assetKeys,
                    addTags,
                    removeTags
                  })
                );
                if (snap) onClose();
              } finally {
                setSaving(false);
              }
            }}
          >
            应用到已选 {assetKeys.length} 项素材
          </button>
        </div>
      </div>
    </ModalBackdrop>
  );
};

// ============================================================================
// 3. Single Asset Quick Tag & Verification Modal
// ============================================================================

export const SingleAssetTagModal: React.FC<{
  assetKey: string;
  fileName: string;
  currentTags: string[];
  verified: boolean;
  poolMeta: EffectsPoolMeta;
  onOpenTagManager?: () => void;
  onClose: () => void;
}> = ({ assetKey, fileName, currentTags, verified, poolMeta, onOpenTagManager, onClose }) => {
  const normalized = useMemo(() => normalizeEffectsPoolMeta(poolMeta), [poolMeta]);
  const catalog = normalized.tagCatalog ?? [];
  const colorByName = useMemo(
    () => new Map(catalog.map((t) => [t.name, t.color])),
    [catalog]
  );

  const [tags, setTags] = useState<string[]>(currentTags);
  const [newTag, setNewTag] = useState('');
  const [isVerified, setIsVerified] = useState(verified);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [saving, onClose]);

  const addTag = (raw: string) => {
    const clean = raw.trim();
    if (!clean || tags.includes(clean)) {
      setNewTag('');
      return;
    }
    setTags((prev) => [...prev, clean]);
    setNewTag('');
  };

  return (
    <ModalBackdrop onDismiss={() => { if (!saving) onClose(); }}>
      <div
        className="dc-modal"
        onClick={(e) => e.stopPropagation()}
        style={{ width: 460, padding: 16, gap: 12 }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <strong className="truncate" style={{ fontSize: 13.5 }}>
            编辑特效标签：{fileName}
          </strong>
          <button disabled={saving} onClick={onClose} style={{ color: 'var(--text-secondary)' }}>
            <X size={16} />
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
              当前标签（点击 × 可移除任意标签）：
            </span>
            {onOpenTagManager && (
              <button
                disabled={saving}
                style={{ fontSize: 11, color: 'var(--accent)', opacity: saving ? 0.5 : 1 }}
                onClick={() => {
                  if (saving) return;
                  onClose();
                  onOpenTagManager();
                }}
              >
                管理标签库…
              </button>
            )}
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, minHeight: 26 }}>
            {tags.length === 0 ? (
              <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>
                暂无标签，可在下方输入或点选快速添加
              </span>
            ) : (
              tags.map((t) => (
                <span
                  key={t}
                  className="dc-badge"
                  style={{
                    background: 'color-mix(in srgb, var(--accent) 16%, transparent)',
                    color: 'var(--text-primary)',
                    border: '1px solid color-mix(in srgb, var(--accent) 36%, transparent)'
                  }}
                >
                  <span
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: '50%',
                      background: colorByName.get(t) ?? 'var(--accent)'
                    }}
                  />
                  {t}
                  <button
                    onClick={() => setTags((prev) => prev.filter((x) => x !== t))}
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    <X size={10} />
                  </button>
                </span>
              ))
            )}
          </div>

          <div style={{ display: 'flex', gap: 6 }}>
            <input
              className="dc-input"
              autoFocus
              maxLength={40}
              disabled={saving}
              placeholder="输入新标签回车添加（自动同步到标签库）…"
              value={newTag}
              onChange={(e) => setNewTag(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) addTag(newTag);
              }}
            />
            <button className="dc-btn dc-btn-xs dc-btn-primary" disabled={saving} onClick={() => addTag(newTag)}>
              添加
            </button>
          </div>
        </div>

        {/* Grouped quick pick from live tag catalog */}
        <div style={{ maxHeight: 190, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8, padding: 9, borderRadius: 8, background: 'var(--card)', border: '1px solid var(--border)' }}>
          {EFFECTS_TAG_GROUPS.map((grp) => {
            const items = catalog.filter((t) => t.group === grp && !tags.includes(t.name));
            if (items.length === 0) return null;
            return (
              <div key={grp} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ fontSize: 10.5, color: 'var(--text-tertiary)', fontWeight: 600 }}>
                  {grp}
                </span>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {items.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      className="dc-btn dc-btn-xs"
                      style={{ borderRadius: 999, fontSize: 10.5 }}
                      onClick={() => addTag(t.name)}
                    >
                      <span style={{ width: 6, height: 6, borderRadius: '50%', background: t.color }} />
                      +{t.name}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>

        <label
          style={{
            padding: '8px 10px',
            borderRadius: 7,
            background: 'var(--card)',
            border: '1px solid var(--border)',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            fontSize: 11.5,
            cursor: 'pointer'
          }}
        >
          <input
            type="checkbox"
            disabled={saving}
            checked={isVerified}
            onChange={(e) => setIsVerified(e.target.checked)}
          />
          <CheckCircle2 size={14} color={isVerified ? 'var(--success)' : 'var(--text-tertiary)'} />
          <span>标记为「已脱敏核验」（姓名/账号/手机号已遮盖）</span>
        </label>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button className="dc-btn" disabled={saving} onClick={onClose}>
            取消
          </button>
          <button
            className="dc-btn dc-btn-primary"
            disabled={saving}
            onClick={async () => {
              if (saving) return;
              setSaving(true);
              // Auto-commit any pending text typed in the new-tag input (BUG-038)
              const pending = newTag.trim().slice(0, 40);
              const finalTags =
                pending && !tags.includes(pending) ? [...tags, pending] : tags;
              if (pending) {
                setTags(finalTags);
                setNewTag('');
              }
              try {
                if (window.dramacut.updateEffectsPoolAssetMeta) {
                  const snap = await runStudioAction(() =>
                    window.dramacut.updateEffectsPoolAssetMeta!(assetKey, {
                      tags: finalTags,
                      verified: isVerified
                    })
                  );
                  if (!snap || snap.issue) return;
                } else {
                  const snap1 = await runStudioAction(() =>
                    window.dramacut.setEffectsPoolAssetTags(assetKey, finalTags)
                  );
                  if (!snap1 || snap1.issue) return;
                  if (isVerified !== verified) {
                    const snap2 = await runStudioAction(() =>
                      window.dramacut.toggleEffectsPoolAssetVerified(assetKey)
                    );
                    if (!snap2 || snap2.issue) return;
                  }
                }
                onClose();
              } finally {
                setSaving(false);
              }
            }}
          >
            保存标签
          </button>
        </div>
      </div>
    </ModalBackdrop>
  );
};
