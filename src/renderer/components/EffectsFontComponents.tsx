import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Check,
  ChevronDown,
  FolderOpen,
  FolderPlus,
  Italic,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Trash2,
  Type,
  Upload,
  X
} from 'lucide-react';
import type {
  EffectsFontItem,
  EffectsLayer,
  EffectsLayerOverride,
  EffectsTextStylePreset
} from '@shared/types';
import { ModalBackdrop } from './ModalBackdrop';
import {
  BUILTIN_TEXT_STYLE_PRESETS,
  DEFAULT_TEXT_FONT_STACK,
  type MissingFontReference,
  buildPatchFromTextStylePreset,
  extractTextStyleSpecFromLayer,
  isLayerFontMissing
} from '@shared/effects-v2';
import { formatFileSize } from '@shared/theme';
import { formatIPCError, runStudioAction, useStudioStore } from '../store/useStudioStore';
import {
  getEffectsFontLoadStatus,
  prioritizeEffectsFontLoad,
  subscribeEffectsFontsLoaded
} from '../utils/effectsFontLoader';
import { ImeTextarea } from './ImeFields';

/** Relative sRGB luminance (0..1) used to keep custom text-style chips readable on both Light & Dark themes (BUG-073). */
function getHexLuminance(hex: string | undefined): number {
  const clean = (hex ?? '').trim().replace(/^#/, '');
  let r = 255;
  let g = 255;
  let b = 255;
  if (/^[0-9a-f]{3}$/i.test(clean)) {
    r = parseInt(clean[0] + clean[0], 16);
    g = parseInt(clean[1] + clean[1], 16);
    b = parseInt(clean[2] + clean[2], 16);
  } else if (/^[0-9a-f]{6}$/i.test(clean)) {
    r = parseInt(clean.slice(0, 2), 16);
    g = parseInt(clean.slice(2, 4), 16);
    b = parseInt(clean.slice(4, 6), 16);
  } else {
    return 0.5;
  }
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

// ============================================================================
// 1. Custom Font Picker Dropdown (with live glyph rendering)
// ============================================================================

export interface EffectsFontPickerProps {
  valueFontId: string | null | undefined;
  valueFontLabel?: string;
  fonts: EffectsFontItem[];
  onSelect: (fontId: string | null, fontLabel: string) => void;
  onOpenManager: () => void;
}

export const EffectsFontPicker: React.FC<EffectsFontPickerProps> = ({
  valueFontId,
  valueFontLabel,
  fonts,
  onSelect,
  onOpenManager
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [, setFontRev] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => subscribeEffectsFontsLoaded(() => setFontRev((n) => n + 1)), []);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDocDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDocDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const cleanId = (valueFontId ?? '').trim();
  const activeFont = useMemo(
    () => (cleanId ? fonts.find((f) => f.id === cleanId) ?? null : null),
    [cleanId, fonts]
  );
  const isMissing = Boolean(cleanId && !activeFont);

  const filteredFonts = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return fonts;
    return fonts.filter(
      (f) =>
        f.displayName.toLowerCase().includes(q) ||
        f.detectedName.toLowerCase().includes(q) ||
        f.fileName.toLowerCase().includes(q)
    );
  }, [fonts, query]);

  // Lazy-load the active font and first visible batch in the picker dropdown on demand (BUG-047)
  useEffect(() => {
    if (activeFont) prioritizeEffectsFontLoad(activeFont);
  }, [activeFont]);

  useEffect(() => {
    if (!open) return;
    const limit = Math.min(filteredFonts.length, 24);
    for (let i = 0; i < limit; i += 1) {
      prioritizeEffectsFontLoad(filteredFonts[i]);
    }
  }, [open, filteredFonts]);

  const missingDisplayName =
    (valueFontLabel || '').trim() ||
    cleanId.split('/').pop()?.replace(/\.[^.]+$/, '') ||
    cleanId;

  return (
    <div ref={rootRef} style={{ position: 'relative', flex: 1, minWidth: 0 }}>
      <button
        type="button"
        className="dc-input"
        onClick={() => {
          setOpen((v) => !v);
          setQuery('');
        }}
        style={{
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          padding: '5px 8px',
          cursor: 'pointer',
          textAlign: 'left',
          borderColor: isMissing
            ? 'var(--warning)'
            : open
              ? 'var(--accent)'
              : 'var(--border)'
        }}
      >
        <span
          className="truncate"
          style={{
            fontSize: 12,
            fontFamily: activeFont
              ? `"${activeFont.cssFamily}", ${DEFAULT_TEXT_FONT_STACK}`
              : DEFAULT_TEXT_FONT_STACK,
            color: isMissing ? 'var(--warning)' : 'var(--text-primary)'
          }}
        >
          {isMissing
            ? `[缺失] ${missingDisplayName}`
            : activeFont
              ? activeFont.displayName
              : '默认无衬线（系统默认）'}
        </span>
        <ChevronDown
          size={13}
          style={{
            flexShrink: 0,
            color: 'var(--text-tertiary)',
            transform: open ? 'rotate(180deg)' : 'none',
            transition: 'transform 0.15s'
          }}
        />
      </button>

      {open && (
        <div
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            top: 'calc(100% + 4px)',
            zIndex: 80,
            background: 'var(--panel)',
            border: '1px solid var(--border)',
            borderRadius: 8,
            boxShadow: '0 10px 28px rgba(0, 0, 0, 0.42)',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden'
          }}
        >
          {fonts.length > 5 && (
            <div style={{ padding: 6, borderBottom: '1px solid var(--border)' }}>
              <div style={{ position: 'relative' }}>
                <Search
                  size={11}
                  style={{
                    position: 'absolute',
                    left: 7,
                    top: '50%',
                    transform: 'translateY(-50%)',
                    color: 'var(--text-tertiary)'
                  }}
                />
                <input
                  className="dc-input"
                  autoFocus
                  placeholder="搜索已导入字体…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  style={{ width: '100%', paddingLeft: 22, paddingTop: 3, paddingBottom: 3, fontSize: 11 }}
                />
              </div>
            </div>
          )}

          <div style={{ maxHeight: 230, overflowY: 'auto', padding: 4, display: 'flex', flexDirection: 'column', gap: 2 }}>
            {/* Built-in Default Sans */}
            <button
              type="button"
              onClick={() => {
                onSelect(null, '');
                setOpen(false);
              }}
              style={{
                width: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 6,
                padding: '6px 8px',
                borderRadius: 6,
                textAlign: 'left',
                background: !cleanId
                  ? 'color-mix(in srgb, var(--accent) 16%, transparent)'
                  : 'transparent',
                color: !cleanId ? 'var(--accent)' : 'var(--text-primary)'
              }}
            >
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontSize: 12, fontFamily: DEFAULT_TEXT_FONT_STACK }}>
                  默认无衬线
                </div>
                <div style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>
                  系统默认 · 跨端兜底字体
                </div>
              </div>
              {!cleanId && <Check size={12} style={{ flexShrink: 0 }} />}
            </button>

            {fonts.length > 0 && (
              <div
                style={{
                  fontSize: 9.5,
                  color: 'var(--text-tertiary)',
                  padding: '4px 8px 2px',
                  borderTop: '1px solid var(--border)',
                  marginTop: 2
                }}
              >
                我导入的字体（{fonts.length}）
              </div>
            )}

            {filteredFonts.map((f) => {
              const isSelected = cleanId === f.id;
              const status = getEffectsFontLoadStatus(f.id);
              return (
                <button
                  key={f.id}
                  type="button"
                  onMouseEnter={() => prioritizeEffectsFontLoad(f)}
                  onFocus={() => prioritizeEffectsFontLoad(f)}
                  onClick={() => {
                    prioritizeEffectsFontLoad(f);
                    onSelect(f.id, f.displayName);
                    setOpen(false);
                  }}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 6,
                    padding: '6px 8px',
                    borderRadius: 6,
                    textAlign: 'left',
                    background: isSelected
                      ? 'color-mix(in srgb, var(--accent) 16%, transparent)'
                      : 'transparent',
                    color: isSelected ? 'var(--accent)' : 'var(--text-primary)'
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div
                      className="truncate"
                      style={{
                        fontSize: 13.5,
                        lineHeight: 1.35,
                        fontFamily: `"${f.cssFamily}", ${DEFAULT_TEXT_FONT_STACK}`
                      }}
                    >
                      {f.displayName}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10, color: 'var(--text-tertiary)' }}>
                      <span style={{ textTransform: 'uppercase' }}>{f.fileExtension}</span>
                      <span
                        className="truncate"
                        style={{
                          fontFamily: `"${f.cssFamily}", ${DEFAULT_TEXT_FONT_STACK}`,
                          color: 'var(--text-secondary)'
                        }}
                      >
                        Aa 字幕 +$50
                      </span>
                      {status === 'error' && (
                        <span style={{ color: 'var(--danger)' }}>加载失败</span>
                      )}
                    </div>
                  </div>
                  {isSelected && <Check size={12} style={{ flexShrink: 0 }} />}
                </button>
              );
            })}

            {fonts.length === 0 && (
              <div style={{ padding: '10px 8px', fontSize: 11, color: 'var(--text-tertiary)', textAlign: 'center' }}>
                尚未导入自定义字体，点击下方即可导入 .ttf / .otf / .woff2
              </div>
            )}
            {fonts.length > 0 && filteredFonts.length === 0 && (
              <div style={{ padding: '10px 8px', fontSize: 11, color: 'var(--text-tertiary)', textAlign: 'center' }}>
                未找到匹配的字体
              </div>
            )}
          </div>

          <div style={{ padding: 6, borderTop: '1px solid var(--border)', background: 'var(--surface)' }}>
            <button
              type="button"
              className="dc-btn dc-btn-xs dc-btn-primary"
              style={{ width: '100%', justifyContent: 'center' }}
              onClick={() => {
                setOpen(false);
                onOpenManager();
              }}
            >
              <Upload size={11} />
              导入 / 管理字体库…
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

// ============================================================================
// 2. Text Style & Typography Inspector Panel (Right Sidebar)
// ============================================================================

export interface EffectsTextInspectorPanelProps {
  layer: EffectsLayer;
  fonts: EffectsFontItem[];
  customStylePresets: EffectsTextStylePreset[];
  onPatch: (patch: EffectsLayerOverride) => void;
  onOpenFontManager: () => void;
  isWide?: boolean;
}

export const EffectsTextInspectorPanel: React.FC<EffectsTextInspectorPanelProps> = ({
  layer,
  fonts,
  customStylePresets,
  onPatch,
  onOpenFontManager,
  isWide = false
}) => {
  const [savingPreset, setSavingPreset] = useState(false);
  const [presetSubmitting, setPresetSubmitting] = useState(false);
  const [presetName, setPresetName] = useState('');
  const [showAdvancedLayout, setShowAdvancedLayout] = useState(false);

  const fontMissing = isLayerFontMissing(layer, fonts);
  const missingName =
    (layer.fontLabel || '').trim() ||
    (layer.fontId || '').split('/').pop()?.replace(/\.[^.]+$/, '') ||
    layer.fontId ||
    '未知字体';

  const fontSize = Math.max(16, Math.min(140, Math.round(layer.fontSize ?? 30)));
  const fontBold = layer.fontBold ?? false;
  const fontItalic = Boolean(layer.fontItalic);
  const textColor = layer.textColor || '#FFFFFF';
  const textAlign = layer.textAlign ?? 'center';
  const letterSpacing = Number(layer.letterSpacing ?? 0);
  const lineHeight = Number(layer.lineHeight ?? 1.32);

  const strokeEnabled = Boolean(layer.strokeEnabled);
  const strokeColor = layer.strokeColor || '#000000';
  const strokeWidth = Number(layer.strokeWidth ?? 6);

  const shadowEnabled = layer.shadowEnabled !== undefined ? Boolean(layer.shadowEnabled) : true;
  const shadowColor = layer.shadowColor || '#000000';
  const shadowBlur = Number(layer.shadowBlur ?? 6);

  const bgAlpha = Math.max(0, Math.min(1, layer.bgAlpha ?? 0.55));
  const bgEnabled = layer.bgEnabled !== undefined ? Boolean(layer.bgEnabled) : bgAlpha > 0.01;
  const bgColor = layer.bgColor || '#000000';
  const bgRadius = Number(layer.bgRadius ?? 12);
  const bgFitText = layer.bgFitText !== false;

  const fadeIn = Number(layer.fadeInDuration ?? 0);
  const fadeOut = Number(layer.fadeOutDuration ?? 0);

  const handleSaveStylePreset = async () => {
    if (presetSubmitting) return;
    const clean = presetName.trim();
    if (!clean) return;
    setPresetSubmitting(true);
    try {
      const spec = extractTextStyleSpecFromLayer(layer);
      const snap = await runStudioAction(() =>
        window.dramacut.saveEffectsTextStylePreset(clean, spec)
      );
      if (snap && !snap.issue) {
        setPresetName('');
        setSavingPreset(false);
      }
    } finally {
      setPresetSubmitting(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 9, minWidth: 0 }}>
      {/* Missing Font Warning Banner */}
      {fontMissing && (
        <div
          style={{
            padding: 8,
            borderRadius: 8,
            background: 'color-mix(in srgb, var(--warning) 14%, var(--card))',
            border: '1px solid var(--warning)',
            display: 'flex',
            flexDirection: 'column',
            gap: 6
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6, fontSize: 11, color: 'var(--warning)' }}>
            <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: 1 }} />
            <span>
              字体「<strong>{missingName}</strong>」在当前素材库缺失，预览已自动回退为默认无衬线字体。
            </span>
          </div>
          <div style={{ display: 'flex', gap: 5 }}>
            <button
              type="button"
              className="dc-btn dc-btn-xs dc-btn-primary"
              onClick={onOpenFontManager}
            >
              <Upload size={10} />
              补导字体
            </button>
            <button
              type="button"
              className="dc-btn dc-btn-xs"
              onClick={() => onPatch({ fontId: null, fontLabel: '' })}
            >
              改回默认字体
            </button>
          </div>
        </div>
      )}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: isWide ? '1fr 1fr' : '1fr',
          gap: 9,
          alignItems: 'start',
          minWidth: 0
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 9, minWidth: 0 }}>
          {/* 1. Text Content & Font Selector */}
      <div
        style={{
          padding: 8,
          borderRadius: 7,
          background: 'var(--card)',
          border: '1px solid var(--border)',
          display: 'flex',
          flexDirection: 'column',
          gap: 7
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontSize: 11.5, fontWeight: 600 }}>文字文案与字体</span>
          <span style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>画布双击可直接改字</span>
        </div>

        <ImeTextarea
          className="dc-input"
          resetKey={layer.id}
          maxLength={4000}
          rows={3}
          placeholder="输入标题文案或免责声明…"
          value={layer.text ?? ''}
          onCommit={(nextVal) => onPatch({ text: nextVal })}
        />

        {/* Font Picker + Manage Button */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          <EffectsFontPicker
            valueFontId={layer.fontId}
            valueFontLabel={layer.fontLabel}
            fonts={fonts}
            onSelect={(fontId, fontLabel) => onPatch({ fontId, fontLabel })}
            onOpenManager={onOpenFontManager}
          />
          <button
            type="button"
            className="dc-btn dc-btn-xs"
            title="打开字体库管理（导入/重命名/删除/样字对比）"
            onClick={onOpenFontManager}
          >
            <Type size={11} />
            字体库
          </button>
        </div>

        {/* Font Size */}
        <label style={{ fontSize: 10.5 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span>字号大小</span>
            <span className="mono">{fontSize} px</span>
          </div>
          <input
            type="range"
            className="dc-slider"
            style={{ width: '100%' }}
            min={16}
            max={140}
            step={1}
            value={fontSize}
            onChange={(e) => onPatch({ fontSize: Number(e.target.value) })}
          />
        </label>

        {/* Bold / Italic / Align / Color Strip */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
          <div style={{ display: 'flex', gap: 3 }}>
            <button
              type="button"
              title="加粗"
              className={`dc-btn dc-btn-xs ${fontBold ? 'dc-btn-primary' : ''}`}
              onClick={() => onPatch({ fontBold: !fontBold })}
            >
              <Bold size={11} />
            </button>
            <button
              type="button"
              title="斜体"
              className={`dc-btn dc-btn-xs ${fontItalic ? 'dc-btn-primary' : ''}`}
              onClick={() => onPatch({ fontItalic: !fontItalic })}
            >
              <Italic size={11} />
            </button>
            <div style={{ width: 1, background: 'var(--border)', margin: '2px 2px' }} />
            <button
              type="button"
              title="左对齐"
              className={`dc-btn dc-btn-xs ${textAlign === 'left' ? 'dc-btn-primary' : ''}`}
              onClick={() => onPatch({ textAlign: 'left' })}
            >
              <AlignLeft size={11} />
            </button>
            <button
              type="button"
              title="居中对齐"
              className={`dc-btn dc-btn-xs ${textAlign === 'center' ? 'dc-btn-primary' : ''}`}
              onClick={() => onPatch({ textAlign: 'center' })}
            >
              <AlignCenter size={11} />
            </button>
            <button
              type="button"
              title="右对齐"
              className={`dc-btn dc-btn-xs ${textAlign === 'right' ? 'dc-btn-primary' : ''}`}
              onClick={() => onPatch({ textAlign: 'right' })}
            >
              <AlignRight size={11} />
            </button>
          </div>

          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              fontSize: 10.5,
              color: 'var(--text-secondary)',
              cursor: 'pointer'
            }}
          >
            <span>字色</span>
            <input
              type="color"
              value={textColor}
              onChange={(e) => onPatch({ textColor: e.target.value })}
              style={{ width: 24, height: 22, padding: 0, border: 'none', background: 'transparent', cursor: 'pointer' }}
            />
          </label>
        </div>
      </div>

      {/* 2. Quick Short-Drama Style Presets (Built-in + Saved Custom Presets) */}
      <div
        style={{
          padding: 8,
          borderRadius: 7,
          background: 'var(--card)',
          border: '1px solid var(--border)',
          display: 'flex',
          flexDirection: 'column',
          gap: 6
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontSize: 11.5, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <Sparkles size={11} color="var(--accent)" />
            花字样式预设
          </span>
          <button
            type="button"
            className="dc-btn dc-btn-xs"
            onClick={() => setSavingPreset((v) => !v)}
          >
            <Save size={10} />
            存为常用样式
          </button>
        </div>

        {savingPreset && (
          <div style={{ display: 'flex', gap: 4 }}>
            <input
              className="dc-input"
              autoFocus
              maxLength={80}
              disabled={presetSubmitting}
              placeholder="样式名，如：美区爆款黄字"
              value={presetName}
              onChange={(e) => setPresetName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && !presetSubmitting) {
                  void handleSaveStylePreset();
                }
                if (e.key === 'Escape' && !presetSubmitting) setSavingPreset(false);
              }}
              style={{ flex: 1, padding: '3px 7px', fontSize: 11 }}
            />
            <button
              type="button"
              className="dc-btn dc-btn-xs dc-btn-primary"
              disabled={!presetName.trim() || presetSubmitting}
              onClick={() => void handleSaveStylePreset()}
            >
              {presetSubmitting ? '保存中…' : '保存'}
            </button>
          </div>
        )}

        {/* Built-in Presets Grid */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {BUILTIN_TEXT_STYLE_PRESETS.map((preset) => {
            const s = preset.style;
            return (
              <button
                key={preset.id}
                type="button"
                title={`一键套用「${preset.name}」（保留当前所选字体）`}
                onClick={() => onPatch(buildPatchFromTextStylePreset(preset))}
                style={{
                  padding: '4px 8px',
                  borderRadius: 6,
                  fontSize: 11,
                  fontWeight: s.fontBold ? 700 : 500,
                  border: '1px solid var(--border)',
                  background: s.bgEnabled ? s.bgColor : 'var(--stage-bg)',
                  color: s.textColor,
                  textShadow: s.strokeEnabled
                    ? `0 0 2px ${s.strokeColor}, 1px 1px 0 ${s.strokeColor}, -1px -1px 0 ${s.strokeColor}`
                    : s.shadowEnabled
                      ? `0 1px 3px ${s.shadowColor}`
                      : 'none',
                  cursor: 'pointer'
                }}
              >
                {preset.name}
              </button>
            );
          })}
        </div>

        {/* User Saved Custom Presets */}
        {customStylePresets.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, borderTop: '1px solid var(--border)', paddingTop: 6 }}>
            <div style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>我的自定义样式（含已存字体）</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {customStylePresets.map((preset) => {
                const s = preset.style;
                // Keep dark unstroked text visible by using a light neutral backdrop; adapt X contrast to chip bg (BUG-073)
                const useLightBackdrop =
                  !s.bgEnabled && !s.strokeEnabled && getHexLuminance(s.textColor) < 0.28;
                const chipBg = s.bgEnabled
                  ? s.bgColor
                  : useLightBackdrop
                    ? '#E2E8F0'
                    : 'var(--stage-bg)';
                const chipBgIsLight = s.bgEnabled
                  ? getHexLuminance(s.bgColor) > 0.55
                  : useLightBackdrop;
                return (
                  <div
                    key={preset.id}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      borderRadius: 6,
                      border: '1px solid color-mix(in srgb, var(--accent) 40%, var(--border))',
                      overflow: 'hidden',
                      background: chipBg
                    }}
                  >
                    <button
                      type="button"
                      title={`套用自定义样式「${preset.name}」${s.fontLabel ? `（字体：${s.fontLabel}）` : ''}`}
                      onClick={() => onPatch(buildPatchFromTextStylePreset(preset))}
                      style={{
                        padding: '3px 7px',
                        fontSize: 11,
                        fontWeight: s.fontBold ? 700 : 500,
                        color: s.textColor,
                        textShadow: s.strokeEnabled
                          ? `1px 1px 0 ${s.strokeColor}, -1px -1px 0 ${s.strokeColor}`
                          : s.shadowEnabled
                            ? `0 1px 3px ${s.shadowColor}`
                            : 'none',
                        cursor: 'pointer'
                      }}
                    >
                      {preset.name}
                    </button>
                    <button
                      type="button"
                      title="删除此样式预设"
                      onClick={() =>
                        void runStudioAction(() =>
                          window.dramacut.deleteEffectsTextStylePreset(preset.id)
                        )
                      }
                      style={{
                        padding: '3px 4px',
                        color: chipBgIsLight ? 'rgba(15,23,42,0.78)' : 'rgba(255,255,255,0.82)',
                        background: chipBgIsLight ? 'rgba(15,23,42,0.12)' : 'rgba(0,0,0,0.34)',
                        display: 'inline-flex',
                        alignItems: 'center'
                      }}
                    >
                      <X size={10} />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 9, minWidth: 0 }}>
          {/* 3. Stroke, Shadow & Background Pill */}
      <div
        style={{
          padding: 8,
          borderRadius: 7,
          background: 'var(--card)',
          border: '1px solid var(--border)',
          display: 'flex',
          flexDirection: 'column',
          gap: 8
        }}
      >
        <div style={{ fontSize: 11.5, fontWeight: 600 }}>描边、阴影与底框</div>

        {/* Stroke */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={strokeEnabled}
                onChange={(e) => onPatch({ strokeEnabled: e.target.checked })}
              />
              文字描边
            </label>
            {strokeEnabled && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                  {strokeWidth}px
                </span>
                <input
                  type="color"
                  value={strokeColor}
                  onChange={(e) => onPatch({ strokeColor: e.target.value })}
                  style={{ width: 22, height: 18, padding: 0, border: 'none', background: 'transparent', cursor: 'pointer' }}
                />
              </div>
            )}
          </div>
          {strokeEnabled && (
            <input
              type="range"
              className="dc-slider"
              style={{ width: '100%' }}
              min={1}
              max={20}
              step={0.5}
              value={strokeWidth}
              onChange={(e) => onPatch({ strokeWidth: Number(e.target.value) })}
            />
          )}
        </div>

        {/* Shadow */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, borderTop: '1px solid var(--border)', paddingTop: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={shadowEnabled}
                onChange={(e) => onPatch({ shadowEnabled: e.target.checked })}
              />
              文字投影
            </label>
            {shadowEnabled && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                  模糊 {shadowBlur}
                </span>
                <input
                  type="color"
                  value={shadowColor}
                  onChange={(e) => onPatch({ shadowColor: e.target.value })}
                  style={{ width: 22, height: 18, padding: 0, border: 'none', background: 'transparent', cursor: 'pointer' }}
                />
              </div>
            )}
          </div>
          {shadowEnabled && (
            <input
              type="range"
              className="dc-slider"
              style={{ width: '100%' }}
              min={0}
              max={32}
              step={1}
              value={shadowBlur}
              onChange={(e) => onPatch({ shadowBlur: Number(e.target.value) })}
            />
          )}
        </div>

        {/* Background Pill */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5, borderTop: '1px solid var(--border)', paddingTop: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={bgEnabled}
                onChange={(e) =>
                  onPatch({
                    bgEnabled: e.target.checked,
                    ...(e.target.checked && bgAlpha <= 0.02 ? { bgAlpha: 0.65 } : {})
                  })
                }
              />
              背景底框
            </label>
            {bgEnabled && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 10, color: 'var(--text-secondary)', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={bgFitText}
                    onChange={(e) => onPatch({ bgFitText: e.target.checked })}
                  />
                  紧贴文字
                </label>
                <input
                  type="color"
                  value={bgColor}
                  onChange={(e) => onPatch({ bgColor: e.target.value })}
                  style={{ width: 22, height: 18, padding: 0, border: 'none', background: 'transparent', cursor: 'pointer' }}
                />
              </div>
            )}
          </div>
          {bgEnabled && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              <label style={{ fontSize: 10.5 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>不透明度</span>
                  <span className="mono">{Math.round(bgAlpha * 100)}%</span>
                </div>
                <input
                  type="range"
                  className="dc-slider"
                  style={{ width: '100%' }}
                  min={0.05}
                  max={1}
                  step={0.05}
                  value={bgAlpha}
                  onChange={(e) => onPatch({ bgAlpha: Number(e.target.value) })}
                />
              </label>
              <label style={{ fontSize: 10.5 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>圆角</span>
                  <span className="mono">{bgRadius}</span>
                </div>
                <input
                  type="range"
                  className="dc-slider"
                  style={{ width: '100%' }}
                  min={0}
                  max={40}
                  step={1}
                  value={bgRadius}
                  onChange={(e) => onPatch({ bgRadius: Number(e.target.value) })}
                />
              </label>
            </div>
          )}
        </div>
      </div>

      {/* 4. Spacing & Fade In/Out */}
      <div
        style={{
          padding: 8,
          borderRadius: 7,
          background: 'var(--card)',
          border: '1px solid var(--border)',
          display: 'flex',
          flexDirection: 'column',
          gap: 6
        }}
      >
        <button
          type="button"
          onClick={() => setShowAdvancedLayout((v) => !v)}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: 11.5,
            fontWeight: 600,
            color: 'var(--text-primary)',
            width: '100%',
            textAlign: 'left'
          }}
        >
          <span>字间距 / 行距与淡入淡出</span>
          <span style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
            {showAdvancedLayout ? '收起 ▲' : '展开 ▼'}
          </span>
        </button>

        {showAdvancedLayout && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 2 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              <label style={{ fontSize: 10.5 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>字间距</span>
                  <span className="mono">{letterSpacing}</span>
                </div>
                <input
                  type="range"
                  className="dc-slider"
                  style={{ width: '100%' }}
                  min={-4}
                  max={30}
                  step={0.5}
                  value={letterSpacing}
                  onChange={(e) => onPatch({ letterSpacing: Number(e.target.value) })}
                />
              </label>
              <label style={{ fontSize: 10.5 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>行距</span>
                  <span className="mono">{lineHeight.toFixed(2)}×</span>
                </div>
                <input
                  type="range"
                  className="dc-slider"
                  style={{ width: '100%' }}
                  min={1.0}
                  max={2.2}
                  step={0.04}
                  value={lineHeight}
                  onChange={(e) => onPatch({ lineHeight: Number(e.target.value) })}
                />
              </label>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              <label style={{ fontSize: 10.5 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>淡入时长</span>
                  <span className="mono">{fadeIn.toFixed(1)}s</span>
                </div>
                <input
                  type="range"
                  className="dc-slider"
                  style={{ width: '100%' }}
                  min={0}
                  max={3}
                  step={0.1}
                  value={fadeIn}
                  onChange={(e) => onPatch({ fadeInDuration: Number(e.target.value) })}
                />
              </label>
              <label style={{ fontSize: 10.5 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>淡出时长</span>
                  <span className="mono">{fadeOut.toFixed(1)}s</span>
                </div>
                <input
                  type="range"
                  className="dc-slider"
                  style={{ width: '100%' }}
                  min={0}
                  max={3}
                  step={0.1}
                  value={fadeOut}
                  onChange={(e) => onPatch({ fadeOutDuration: Number(e.target.value) })}
                />
              </label>
            </div>
          </div>
        )}
      </div>
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// 3. Font Library Manager Modal (Import / Preview / Rename / Delete)
// ============================================================================

export interface EffectsFontManagerModalProps {
  fonts: EffectsFontItem[];
  fontsRootPath: string;
  selectedTextLayer: EffectsLayer | null;
  usedFontMap: Map<string, string[]>;
  onApplyFontToSelected?: (fontId: string, fontLabel: string) => void;
  onClose: () => void;
}

const PREVIEW_TEXT_SAMPLES = [
  '爆款短剧 限时领奖 +$50.00',
  '总裁逆袭！点击立即解锁全集',
  '* 奖励金额以 App 内实际到账为准'
];

export const EffectsFontManagerModal: React.FC<EffectsFontManagerModalProps> = ({
  fonts,
  fontsRootPath,
  selectedTextLayer,
  usedFontMap,
  onApplyFontToSelected,
  onClose
}) => {
  const setSnapshot = useStudioStore((s) => s.setSnapshot);
  const [previewSample, setPreviewSample] = useState(PREVIEW_TEXT_SAMPLES[0]);
  const [search, setSearch] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [fontBusy, setFontBusy] = useState(false);
  const [deletingFontId, setDeletingFontId] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [importNotice, setImportNotice] = useState<{
    kind: 'info' | 'warning';
    text: string;
  } | null>(null);
  const [, setFontRev] = useState(0);
  const fontListRef = useRef<HTMLDivElement>(null);
  const modalBusy = fontBusy || deletingFontId !== null;

  useEffect(() => subscribeEffectsFontsLoaded(() => setFontRev((n) => n + 1)), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (modalBusy) return;
      if (renamingId) {
        setRenamingId(null);
      } else {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [renamingId, modalBusy, onClose]);

  const filteredFonts = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return fonts;
    return fonts.filter(
      (f) =>
        f.displayName.toLowerCase().includes(q) ||
        f.detectedName.toLowerCase().includes(q) ||
        f.fileName.toLowerCase().includes(q)
    );
  }, [fonts, search]);

  // Lazy-load visible font cards on scroll via IntersectionObserver so 500+ fonts render live glyphs on demand (BUG-047)
  useEffect(() => {
    const root = fontListRef.current;
    if (!root || filteredFonts.length === 0) return;
    const byId = new Map(filteredFonts.map((f) => [f.id, f]));
    // Prime first visible batch immediately
    for (let i = 0; i < Math.min(filteredFonts.length, 12); i += 1) {
      prioritizeEffectsFontLoad(filteredFonts[i]);
    }
    if (typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const fid = (entry.target as HTMLElement).dataset.fontId;
          if (!fid) continue;
          const font = byId.get(fid);
          if (font) prioritizeEffectsFontLoad(font);
          io.unobserve(entry.target);
        }
      },
      { root, rootMargin: '160px 0px' }
    );
    const nodes = root.querySelectorAll<HTMLElement>('[data-font-id]');
    nodes.forEach((n) => io.observe(n));
    return () => io.disconnect();
  }, [filteredFonts]);

  const runImportPaths = async (paths: string[]) => {
    if (paths.length === 0 || fontBusy) return;
    setFontBusy(true);
    try {
      const res = await window.dramacut.importEffectsFonts(paths);
      setSnapshot(res.snapshot);
      if (res.unsupportedFiles.length > 0) {
        const hasTTC = res.unsupportedFiles.some((u) => u.ext === 'ttc' || u.ext === 'otc');
        const names = res.unsupportedFiles
          .slice(0, 3)
          .map((u) => u.name)
          .join('、');
        setImportNotice({
          kind: 'warning',
          text: hasTTC
            ? `成功导入 ${res.importedCount} 款；已跳过不支持的字体合集 ${names}（请转换为 .ttf / .otf / .woff2 格式）。`
            : `成功导入 ${res.importedCount} 款；已跳过不支持文件 ${names}（仅支持 .ttf / .otf / .woff / .woff2）。`
        });
      } else if (res.importedCount > 0) {
        setImportNotice({
          kind: 'info',
          text: `已成功导入 ${res.importedCount} 款字体${res.duplicateCount > 0 ? `（另有 ${res.duplicateCount} 款已存在）` : ''}。`
        });
      } else if (res.duplicateCount > 0) {
        setImportNotice({
          kind: 'info',
          text: `所选的 ${res.duplicateCount} 款字体已在字体库中。`
        });
      }
    } catch (err) {
      setImportNotice({
        kind: 'warning',
        text: formatIPCError(err)
      });
    } finally {
      setFontBusy(false);
    }
  };

  const handlePickFiles = async () => {
    if (fontBusy) return;
    setFontBusy(true);
    let paths: string[] = [];
    try {
      paths = await window.dramacut.pickFilesOrFolders({
        title: '选择要导入的商用字体文件（.ttf / .otf / .woff / .woff2）',
        multiple: true,
        directories: false,
        filters: [{ name: '字体文件', extensions: ['ttf', 'otf', 'woff', 'woff2'] }]
      });
    } catch (err) {
      setImportNotice({ kind: 'warning', text: formatIPCError(err) });
      setFontBusy(false);
      return;
    }
    setFontBusy(false);
    await runImportPaths(paths);
  };

  const handlePickFolder = async () => {
    if (fontBusy) return;
    setFontBusy(true);
    let paths: string[] = [];
    try {
      paths = await window.dramacut.pickFilesOrFolders({
        title: '选择包含字体的文件夹（自动递归导入）',
        multiple: true,
        directories: true
      });
    } catch (err) {
      setImportNotice({ kind: 'warning', text: formatIPCError(err) });
      setFontBusy(false);
      return;
    }
    setFontBusy(false);
    await runImportPaths(paths);
  };

  const commitRename = async (fontId: string) => {
    if (fontBusy) return;
    setFontBusy(true);
    try {
      const snap = await runStudioAction(() =>
        window.dramacut.renameEffectsFont(fontId, renameDraft)
      );
      if (snap && !snap.issue) setRenamingId(null);
    } finally {
      setFontBusy(false);
    }
  };

  return (
    <ModalBackdrop
      onDismiss={() => {
        if (!modalBusy) onClose();
      }}
    >
      <div
        className="dc-modal"
        onClick={(e) => e.stopPropagation()}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) {
            e.preventDefault();
            e.stopPropagation();
            setDragOver(true);
          }
        }}
        onDragLeave={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
          setDragOver(false);
        }}
        onDrop={async (e) => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          e.stopPropagation();
          setDragOver(false);
          const files = Array.from(e.dataTransfer.files);
          const paths = files.map((f) => window.dramacut.getPathForDroppedFile(f)).filter(Boolean);
          await runImportPaths(paths);
        }}
        style={{
          width: 720,
          maxWidth: '92vw',
          maxHeight: '84vh',
          padding: 16,
          gap: 10,
          outline: dragOver ? '2px dashed var(--accent)' : 'none',
          outlineOffset: -4
        }}
      >
        {/* Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
          <div>
            <strong style={{ fontSize: 15, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Type size={16} color="var(--accent)" />
              特效台字体库管理（{fonts.length} 款）
            </strong>
            <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 2 }}>
              存储于素材库便携目录：<span className="mono">{fontsRootPath}</span>（换机或团队共享素材库时字体自动跟随）
            </div>
          </div>
          <button type="button" disabled={modalBusy} onClick={() => { if (!modalBusy) onClose(); }}>
            <X size={16} />
          </button>
        </div>

        {/* Action Toolbar */}
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
            <button type="button" className="dc-btn dc-btn-xs dc-btn-primary" disabled={fontBusy} onClick={() => void handlePickFiles()}>
              <Plus size={12} />
              导入字体文件
            </button>
            <button type="button" className="dc-btn dc-btn-xs" disabled={fontBusy} onClick={() => void handlePickFolder()}>
              <FolderPlus size={12} />
              导入整个文件夹
            </button>
            <button
              type="button"
              className="dc-btn dc-btn-xs"
              onClick={() => void runStudioAction(() => window.dramacut.openEffectsFontsFolder())}
            >
              <FolderOpen size={12} />
              打开字体目录
            </button>
            <button
              type="button"
              className="dc-btn dc-btn-xs"
              title="重新扫描字体目录"
              onClick={() => void runStudioAction(() => window.dramacut.refreshEffectsFonts())}
            >
              <RefreshCw size={11} />
            </button>
          </div>

          <div style={{ position: 'relative', width: 190 }}>
            <Search
              size={11}
              style={{
                position: 'absolute',
                left: 7,
                top: '50%',
                transform: 'translateY(-50%)',
                color: 'var(--text-tertiary)'
              }}
            />
            <input
              className="dc-input"
              placeholder="筛选字体名称…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{ width: '100%', paddingLeft: 23, paddingTop: 4, paddingBottom: 4, fontSize: 11 }}
            />
          </div>
        </div>

        {/* Live Sample Comparison Input */}
        <div
          style={{
            padding: '8px 10px',
            borderRadius: 8,
            background: 'var(--card)',
            border: '1px solid var(--border)',
            display: 'flex',
            flexDirection: 'column',
            gap: 6
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 11, color: 'var(--text-secondary)', flexShrink: 0 }}>实时预览样字</span>
            <input
              className="dc-input"
              maxLength={120}
              value={previewSample}
              onChange={(e) => setPreviewSample(e.target.value)}
              placeholder="输入任意中文/英文/数字横向对比所有字体效果…"
              style={{ flex: 1, padding: '4px 8px', fontSize: 12 }}
            />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>快捷样字：</span>
            {PREVIEW_TEXT_SAMPLES.map((s) => (
              <button
                key={s}
                type="button"
                className="dc-btn dc-btn-xs"
                style={{ fontSize: 10, padding: '1px 7px' }}
                onClick={() => setPreviewSample(s)}
              >
                {s.slice(0, 14)}
              </button>
            ))}
          </div>
        </div>

        {importNotice && (
          <div
            style={{
              padding: '7px 10px',
              borderRadius: 7,
              fontSize: 11.5,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              background:
                importNotice.kind === 'warning'
                  ? 'color-mix(in srgb, var(--warning) 14%, var(--card))'
                  : 'color-mix(in srgb, var(--accent) 14%, var(--card))',
              border: `1px solid ${importNotice.kind === 'warning' ? 'var(--warning)' : 'var(--accent)'}`,
              color: importNotice.kind === 'warning' ? 'var(--warning)' : 'var(--accent)'
            }}
          >
            <span>{importNotice.text}</span>
            <button type="button" onClick={() => setImportNotice(null)}>
              <X size={12} />
            </button>
          </div>
        )}

        {/* Font List */}
        <div
          ref={fontListRef}
          style={{
            flex: 1,
            minHeight: 220,
            maxHeight: 380,
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 7,
            paddingRight: 2
          }}
        >
          {filteredFonts.length === 0 ? (
            <div
              style={{
                flex: 1,
                minHeight: 190,
                borderRadius: 10,
                border: '1.5px dashed var(--border)',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8,
                color: 'var(--text-tertiary)',
                padding: 20,
                textAlign: 'center'
              }}
            >
              <Upload size={26} style={{ opacity: 0.55 }} />
              <div style={{ fontSize: 13, color: 'var(--text-secondary)', fontWeight: 500 }}>
                {fonts.length === 0
                  ? '把 .ttf / .otf / .woff / .woff2 字体文件或文件夹拖到这里导入'
                  : '没有匹配的字体'}
              </div>
              <div style={{ fontSize: 11 }}>
                仅展示你手动导入的商用字体，避免误用无版权系统字体；也支持直接把字体放入「幕剪素材库/字体」自动识别。
              </div>
            </div>
          ) : (
            filteredFonts.map((font) => {
              const isSelectedOnLayer = selectedTextLayer?.fontId === font.id;
              const usedByLayers = usedFontMap.get(font.id) ?? [];
              const isRenaming = renamingId === font.id;
              const isConfirmingDel = confirmDeleteId === font.id;
              const loadStatus = getEffectsFontLoadStatus(font.id);

              return (
                <div
                  key={font.id}
                  data-font-id={font.id}
                  style={{
                    padding: '9px 11px',
                    borderRadius: 8,
                    background: 'var(--card)',
                    border: isSelectedOnLayer
                      ? '1px solid var(--accent)'
                      : '1px solid var(--border)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6
                  }}
                >
                  {/* Top Meta & Actions */}
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flex: 1 }}>
                      {isRenaming ? (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flex: 1 }}>
                          <input
                            className="dc-input"
                            autoFocus
                            maxLength={80}
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && !e.nativeEvent.isComposing) void commitRename(font.id);
                              if (e.key === 'Escape') {
                                e.stopPropagation();
                                setRenamingId(null);
                              }
                            }}
                            style={{ flex: 1, maxWidth: 240, padding: '2px 7px', fontSize: 12 }}
                          />
                          <button
                            type="button"
                            className="dc-btn dc-btn-xs dc-btn-primary"
                            onClick={() => void commitRename(font.id)}
                          >
                            保存
                          </button>
                          {font.customName && (
                            <button
                              type="button"
                              className="dc-btn dc-btn-xs"
                              title={`恢复自动识别名称：${font.detectedName}`}
                              onClick={() => {
                                setRenameDraft('');
                                void runStudioAction(() =>
                                  window.dramacut.renameEffectsFont(font.id, '')
                                ).then(() => setRenamingId(null));
                              }}
                            >
                              <RotateCcw size={10} />
                              还原
                            </button>
                          )}
                          <button
                            type="button"
                            className="dc-btn dc-btn-xs"
                            onClick={() => setRenamingId(null)}
                          >
                            取消
                          </button>
                        </div>
                      ) : (
                        <>
                          <strong className="truncate" style={{ fontSize: 12.5 }}>
                            {font.displayName}
                          </strong>
                          <span
                            className="mono"
                            style={{
                              fontSize: 9.5,
                              padding: '1px 5px',
                              borderRadius: 4,
                              background: 'var(--surface)',
                              color: 'var(--text-secondary)',
                              textTransform: 'uppercase'
                            }}
                          >
                            {font.fileExtension}
                          </span>
                          <span className="mono" style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>
                            {formatFileSize(font.fileSizeBytes)}
                          </span>
                          {usedByLayers.length > 0 && (
                            <span
                              style={{
                                fontSize: 9.5,
                                padding: '1px 5px',
                                borderRadius: 4,
                                background: 'color-mix(in srgb, var(--accent) 16%, transparent)',
                                color: 'var(--accent)'
                              }}
                              title={`使用该字体的图层：${usedByLayers.join('、')}`}
                            >
                              {usedByLayers.length} 层使用中
                            </span>
                          )}
                          {loadStatus === 'error' && (
                            <span style={{ fontSize: 10, color: 'var(--danger)' }}>
                              字库解析异常
                            </span>
                          )}
                        </>
                      )}
                    </div>

                    {!isRenaming && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                        {selectedTextLayer && onApplyFontToSelected && (
                          <button
                            type="button"
                            className={`dc-btn dc-btn-xs ${isSelectedOnLayer ? 'dc-btn-primary' : ''}`}
                            onClick={() => onApplyFontToSelected(font.id, font.displayName)}
                          >
                            {isSelectedOnLayer ? '当前已用' : '套用到当前文字'}
                          </button>
                        )}
                        <button
                          type="button"
                          className="dc-btn dc-btn-xs"
                          title="重命名展示名称（不破坏原文件）"
                          onClick={() => {
                            setRenamingId(font.id);
                            setRenameDraft(font.displayName);
                            setConfirmDeleteId(null);
                          }}
                        >
                          <Pencil size={10} />
                          改名
                        </button>
                        <button
                          type="button"
                          className="dc-btn dc-btn-xs dc-btn-danger"
                          disabled={deletingFontId === font.id || fontBusy}
                          title="移入系统回收站"
                          onClick={async () => {
                            if (deletingFontId === font.id || fontBusy) return;
                            if (usedByLayers.length > 0 && !isConfirmingDel) {
                              setConfirmDeleteId(font.id);
                              return;
                            }
                            setConfirmDeleteId(null);
                            setDeletingFontId(font.id);
                            try {
                              await runStudioAction(() => window.dramacut.trashEffectsFont(font.id));
                            } finally {
                              setDeletingFontId(null);
                            }
                          }}
                        >
                          <Trash2 size={10} />
                          {isConfirmingDel ? '确认删除' : '删除'}
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Live Rendered Glyph Preview */}
                  <div
                    style={{
                      padding: '8px 10px',
                      borderRadius: 6,
                      background: 'var(--stage-bg)',
                      color: '#FFFFFF',
                      fontSize: 21,
                      lineHeight: 1.35,
                      fontFamily: `"${font.cssFamily}", ${DEFAULT_TEXT_FONT_STACK}`,
                      wordBreak: 'break-word'
                    }}
                  >
                    {previewSample.trim() || font.displayName}
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 10, color: 'var(--text-tertiary)' }}>
                    <span className="truncate">
                      文件：{font.id}
                      {font.customName && font.detectedName !== font.customName
                        ? ` · 原识别名：${font.detectedName}`
                        : ''}
                    </span>
                    {isConfirmingDel && (
                      <span style={{ color: 'var(--warning)' }}>
                        当前有 {usedByLayers.length} 个文字层引用此字体，再次点击「确认删除」将移入回收站
                      </span>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Footer */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: 4 }}>
          <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
            支持直接拖入 .ttf / .otf / .woff / .woff2 文件或整个字体文件夹
          </span>
          <button type="button" className="dc-btn" onClick={onClose}>
            完成
          </button>
        </div>
      </div>
    </ModalBackdrop>
  );
};

// ============================================================================
// 4. Missing Font Pre-Export Confirmation Modal
// ============================================================================

export interface MissingFontExportConfirmModalProps {
  missingFonts: MissingFontReference[];
  actionLabel: string;
  onOpenFontManager: () => void;
  onProceedWithFallback: () => void;
  onClose: () => void;
}

export const MissingFontExportConfirmModal: React.FC<MissingFontExportConfirmModalProps> = ({
  missingFonts,
  actionLabel,
  onOpenFontManager,
  onProceedWithFallback,
  onClose
}) => {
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
        style={{ width: 470, padding: 16, gap: 12 }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 14, display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--warning)' }}>
            <AlertTriangle size={16} />
            检测到缺失字体，是否继续{actionLabel}？
          </strong>
          <button type="button" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.55 }}>
          以下文字图层引用的自定义字体不在当前「幕剪素材库/字体」目录中。如果继续导出，这些文字将自动回退为系统默认无衬线字体渲染：
        </div>

        <div
          style={{
            maxHeight: 180,
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 6
          }}
        >
          {missingFonts.map((mf) => (
            <div
              key={mf.fontId}
              style={{
                padding: '7px 10px',
                borderRadius: 7,
                background: 'color-mix(in srgb, var(--warning) 10%, var(--card))',
                border: '1px solid color-mix(in srgb, var(--warning) 45%, var(--border))',
                display: 'flex',
                flexDirection: 'column',
                gap: 2
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--warning)' }}>
                缺失字体：{mf.fontLabel}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                涉及图层：{mf.layerNames.join('、')}
              </div>
            </div>
          ))}
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="dc-btn" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="dc-btn"
            style={{ borderColor: 'var(--warning)', color: 'var(--warning)' }}
            onClick={() => {
              onProceedWithFallback();
              onClose();
            }}
          >
            仍按默认字体继续导出
          </button>
          <button
            type="button"
            className="dc-btn dc-btn-primary"
            onClick={() => {
              onClose();
              onOpenFontManager();
            }}
          >
            <Upload size={12} />
            先去补导 / 换字体
          </button>
        </div>
      </div>
    </ModalBackdrop>
  );
};
