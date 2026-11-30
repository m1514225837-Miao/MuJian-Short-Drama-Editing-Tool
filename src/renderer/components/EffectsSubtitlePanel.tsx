import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Download,
  Eye,
  EyeOff,
  FileUp,
  Layers,
  Loader2,
  Plus,
  RotateCcw,
  Scissors,
  Search,
  ShieldAlert,
  Sliders,
  Sparkles,
  Subtitles,
  Trash2,
  X
} from 'lucide-react';
import {
  EFFECTS_MASK_STYLES,
  SUBTITLE_DISPLAY_MODES,
  SUBTITLE_WORK_MODES,
  type EffectsFontItem,
  type EffectsMaskStyle,
  type EffectsSubtitleConfig,
  type EffectsVideoItem,
  type SubtitleCue,
  type SubtitleDisplayMode,
  type SubtitleWorkMode
} from '@shared/types';
import { clock } from '@shared/theme';
import {
  BUILTIN_SUBTITLE_PRESETS,
  getEffectiveVideoDuration,
  isSubtitleCueModified,
  normalizeEffectsSubtitleConfig,
  resolveSubtitleCoverBox
} from '@shared/effects-v2';
import { EffectsFontPicker } from './EffectsFontComponents';
import { ImeInput, ImeTextarea } from './ImeFields';
import { useVirtualList } from '../hooks/useVirtualWindow';

const QUICK_TEXT_COLORS = ['#FFFFFF', '#FFE047', '#38DEC2', '#FF6B6B', '#60A5FA', '#000000'];
const QUICK_COVER_COLORS = ['#000000', '#0B101A', '#1E293B', '#18181B', '#FFFFFF'];

// ============================================================================
// 1. Left Pane: Subtitle Cue List, Mode Switch, ASR / SRT / Partial Patching
// ============================================================================

export interface EffectsSubtitleLeftPanelProps {
  baseItem: EffectsVideoItem | null;
  subtitleConfig: EffectsSubtitleConfig;
  selectedCueID: string | null;
  playhead: number;
  isTranscribing: boolean;
  voiceProviderLabel: string;
  onSelectCue: (cueID: string | null, seekToCue?: boolean) => void;
  onOpenInspector: () => void;
  onUpdateConfig: (patch: Partial<EffectsSubtitleConfig>) => void;
  onSwitchWorkMode: (mode: SubtitleWorkMode) => void;
  onAddCue: (options: { start: number; coverOriginal: boolean }) => void;
  onUpdateCue: (cueID: string, patch: Partial<SubtitleCue>) => void;
  onDeleteCue: (cueID: string) => void;
  onSplitCue: (cueID: string, splitTime: number) => void;
  onClearCues: () => void;
  onTranscribeAI: (workMode: SubtitleWorkMode) => void;
  onImportSRT: () => void;
  onExportSRT: () => void;
}

export const EffectsSubtitleLeftPanel: React.FC<EffectsSubtitleLeftPanelProps> = React.memo(({
  baseItem,
  subtitleConfig: rawConfig,
  selectedCueID,
  playhead,
  isTranscribing,
  voiceProviderLabel,
  onSelectCue,
  onOpenInspector,
  onUpdateConfig,
  onSwitchWorkMode,
  onAddCue,
  onUpdateCue,
  onDeleteCue,
  onSplitCue,
  onClearCues,
  onTranscribeAI,
  onImportSRT,
  onExportSRT
}) => {
  const cfg = useMemo(() => normalizeEffectsSubtitleConfig(rawConfig), [rawConfig]);
  const [search, setSearch] = useState('');
  const [onlyPatched, setOnlyPatched] = useState(false);

  useEffect(() => {
    if (cfg.workMode !== 'patchSelected') {
      setOnlyPatched(false);
    }
  }, [cfg.workMode]);

  const cues = baseItem?.subtitleCues ?? [];
  const enabledCount = useMemo(() => cues.filter((c) => c.enabled).length, [cues]);
  const patchedCount = useMemo(
    () => cues.filter((c) => c.enabled && c.coverOriginal).length,
    [cues]
  );

  const filteredCues = useMemo(() => {
    const q = search.trim().toLowerCase();
    return cues.filter((c) => {
      if (onlyPatched && !(c.enabled && c.coverOriginal)) return false;
      if (!q) return true;
      return (
        c.text.toLowerCase().includes(q) ||
        (c.translation ?? '').toLowerCase().includes(q) ||
        (c.originalText ?? '').toLowerCase().includes(q)
      );
    });
  }, [cues, search, onlyPatched]);

  // Virtualize large subtitle lists (1,000+ cues - BUG-049)
  const cueVirtual = useVirtualList({
    itemCount: filteredCues.length,
    estimateItemHeight: 118,
    overscan: 6
  });

  if (!baseItem) {
    return (
      <div
        style={{
          flex: 1,
          padding: 18,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          textAlign: 'center',
          color: 'var(--text-tertiary)',
          fontSize: 12,
          gap: 8
        }}
      >
        <Subtitles size={22} style={{ opacity: 0.6 }} />
        <div>请先在「视频」页导入至少 1 条视频，即可为无字幕视频加字幕，或对已有字幕视频做局部遮盖改字。</div>
      </div>
    );
  }

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      {/* Mode Selector: 无字幕全片加字幕 vs 有字幕局部改字 */}
      <div
        style={{
          padding: '8px 8px 7px',
          borderBottom: '1px solid var(--border)',
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          background: 'var(--surface)'
        }}
      >
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
          {SUBTITLE_WORK_MODES.map((m) => {
            const active = cfg.workMode === m.id;
            const isPatch = m.id === 'patchSelected';
            return (
              <button
                key={m.id}
                type="button"
                className="dc-btn dc-btn-xs"
                onClick={() => onSwitchWorkMode(m.id)}
                title={m.desc}
                style={{
                  justifyContent: 'center',
                  fontWeight: active ? 700 : 500,
                  background: active
                    ? isPatch
                      ? 'rgba(147, 51, 234, 0.24)'
                      : 'color-mix(in srgb, var(--accent) 20%, transparent)'
                    : 'var(--card)',
                  borderColor: active
                    ? isPatch
                      ? '#A855F7'
                      : 'var(--accent)'
                    : 'var(--border)',
                  color: active
                    ? isPatch
                      ? 'var(--fx-purple)'
                      : 'var(--accent)'
                    : 'var(--text-secondary)'
                }}
              >
                {isPatch ? <ShieldAlert size={11} /> : <Subtitles size={11} />}
                {m.label}
              </button>
            );
          })}
        </div>

        <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)', lineHeight: 1.4 }}>
          {cfg.workMode === 'patchSelected'
            ? '适用已有硬字幕视频：未选句子原片不动；点「改这句」或直接修改文字，自动遮盖原字幕并写上新字。'
            : '适用无字幕视频：全片台词直接烧录，支持 AI 语音转字幕、混剪台自动带入、导入/导出 SRT 与双语。'}
        </div>

        {/* Primary Action Buttons */}
        <div style={{ display: 'grid', gridTemplateColumns: '1.25fr 1fr', gap: 4 }}>
          <button
            type="button"
            className="dc-btn dc-btn-xs dc-btn-primary"
            disabled={isTranscribing}
            title={`调用当前配置的语音引擎（${voiceProviderLabel}）识别整条视频台词`}
            onClick={() => onTranscribeAI(cfg.workMode)}
            style={{ justifyContent: 'center' }}
          >
            {isTranscribing ? <Loader2 size={11} className="dc-spin" /> : <Sparkles size={11} />}
            {isTranscribing ? '识别中…' : 'AI 识别字幕'}
          </button>

          <button
            type="button"
            className="dc-btn dc-btn-xs"
            onClick={() =>
              onAddCue({
                start: playhead,
                coverOriginal: cfg.workMode === 'patchSelected'
              })
            }
            style={{
              justifyContent: 'center',
              color: cfg.workMode === 'patchSelected' ? 'var(--fx-purple)' : 'var(--accent)',
              borderColor:
                cfg.workMode === 'patchSelected'
                  ? 'rgba(168, 85, 247, 0.65)'
                  : 'color-mix(in srgb, var(--accent) 55%, transparent)'
            }}
            title={
              cfg.workMode === 'patchSelected'
                ? '在当前播放头插入一条带遮盖框的替换字幕'
                : '在当前播放头手动插入一条新字幕'
            }
          >
            <Plus size={11} />
            {cfg.workMode === 'patchSelected' ? '遮盖改字' : '加一句'}
          </button>
        </div>

        {/* Secondary Actions: Import SRT / Export SRT / Style / Visibility */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            type="button"
            className="dc-btn dc-btn-xs"
            style={{ flex: 1, justifyContent: 'center' }}
            onClick={onImportSRT}
            title="导入本地 .srt 字幕文件"
          >
            <FileUp size={10.5} />
            导SRT
          </button>
          <button
            type="button"
            className="dc-btn dc-btn-xs"
            style={{ flex: 1, justifyContent: 'center' }}
            disabled={cues.length === 0}
            onClick={onExportSRT}
            title="导出当前视频字幕为标准 .srt 文件"
          >
            <Download size={10.5} />
            存SRT
          </button>
          <button
            type="button"
            className="dc-btn dc-btn-xs"
            style={{ flex: 1, justifyContent: 'center' }}
            onClick={onOpenInspector}
            title="在右侧打开字幕字体、样式与遮盖框设置"
          >
            <Sliders size={10.5} />
            样式
          </button>
          <button
            type="button"
            className="dc-btn dc-btn-xs"
            onClick={() => onUpdateConfig({ enabled: !cfg.enabled })}
            title={cfg.enabled ? '隐藏字幕轨预览与导出' : '开启字幕轨预览与导出'}
            style={{
              color: cfg.enabled ? 'var(--accent)' : 'var(--text-tertiary)'
            }}
          >
            {cfg.enabled ? <Eye size={11} /> : <EyeOff size={11} />}
          </button>
          {cues.length > 0 && (
            <button
              type="button"
              className="dc-btn dc-btn-xs"
              onClick={onClearCues}
              title="清空当前视频的全部字幕（可撤销）"
              style={{ color: 'var(--text-tertiary)' }}
            >
              <Trash2 size={11} />
            </button>
          )}
        </div>
      </div>

      {/* Search & Status Bar */}
      <div
        style={{
          padding: '6px 8px',
          borderBottom: '1px solid var(--border)',
          display: 'flex',
          flexDirection: 'column',
          gap: 5
        }}
      >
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
            placeholder="搜索某句台词 / 错别字 / 敏感词…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{
              width: '100%',
              paddingLeft: 23,
              paddingRight: search ? 22 : 8,
              paddingTop: 3,
              paddingBottom: 3,
              fontSize: 11
            }}
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              style={{
                position: 'absolute',
                right: 6,
                top: '50%',
                transform: 'translateY(-50%)',
                color: 'var(--text-tertiary)'
              }}
            >
              <X size={11} />
            </button>
          )}
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: 10.5,
            color: 'var(--text-tertiary)'
          }}
        >
          <span>
            共 {cues.length} 句 · 生效{' '}
            <strong style={{ color: 'var(--accent)' }}>{enabledCount}</strong>
            {patchedCount > 0 && (
              <>
                {' '}
                · 遮盖改字 <strong style={{ color: 'var(--fx-purple-accent)' }}>{patchedCount}</strong>
              </>
            )}
          </span>
          {cfg.workMode === 'patchSelected' && cues.length > 0 && (
            <button
              type="button"
              onClick={() => setOnlyPatched((v) => !v)}
              style={{
                fontSize: 10,
                padding: '1px 6px',
                borderRadius: 999,
                border: `1px solid ${onlyPatched ? '#A855F7' : 'var(--border)'}`,
                background: onlyPatched ? 'rgba(168, 85, 247, 0.2)' : 'transparent',
                color: onlyPatched ? 'var(--fx-purple)' : 'var(--text-secondary)'
              }}
            >
              {onlyPatched ? '只看已改' : '筛选已改'}
            </button>
          )}
        </div>
      </div>

      {/* Cue List */}
      <div
        ref={cueVirtual.containerRef}
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          padding: 7,
          display: 'flex',
          flexDirection: 'column',
          gap: 6
        }}
      >
        {filteredCues.length === 0 ? (
          <div
            style={{
              padding: '22px 12px',
              textAlign: 'center',
              color: 'var(--text-tertiary)',
              fontSize: 11.5,
              lineHeight: 1.65,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 8
            }}
          >
            {cues.length === 0 ? (
              <>
                <div>当前视频还没有字幕</div>
                <div style={{ fontSize: 10.5, opacity: 0.85 }}>
                  {cfg.workMode === 'patchSelected'
                    ? '点上方「AI 识别字幕」自动定位全部原台词后挑选要改的句子，或直接移到目标画面点「+ 遮盖改字」。'
                    : '点上方「AI 识别字幕」一键转字幕、导入 .srt，或从「混剪台」发送成片自动带入台词。'}
                </div>
              </>
            ) : (
              <div>没有匹配的字幕条目</div>
            )}
          </div>
        ) : (
          <>
          {cueVirtual.topSpacerPx > 0 && (
            <div style={{ height: cueVirtual.topSpacerPx, flexShrink: 0 }} />
          )}
          {filteredCues.slice(cueVirtual.startIndex, cueVirtual.endIndex).map((cue, localIdx) => {
            const idx = cueVirtual.startIndex + localIdx;
            const isSel = selectedCueID === cue.id;
            const isPlayingHere = playhead >= cue.start - 0.02 && playhead <= cue.end + 0.02;
            const modified = isSubtitleCueModified(cue);
            const showOriginalDiff =
              cue.originalText !== undefined && cue.text.trim() !== cue.originalText.trim();
            const isPatched = cue.enabled && cue.coverOriginal;

            return (
              <div
                key={cue.id}
                onClick={() => onSelectCue(cue.id, true)}
                style={{
                  padding: 7,
                  borderRadius: 7,
                  border: isSel
                    ? `1.5px solid ${isPatched ? '#A855F7' : 'var(--accent)'}`
                    : isPlayingHere
                      ? '1px solid color-mix(in srgb, var(--accent) 60%, var(--border))'
                      : '1px solid var(--border)',
                  background: isSel
                    ? isPatched
                      ? 'rgba(147, 51, 234, 0.14)'
                      : 'color-mix(in srgb, var(--accent) 10%, var(--card))'
                    : cue.enabled
                      ? 'var(--card)'
                      : 'color-mix(in srgb, var(--surface) 75%, transparent)',
                  opacity: cue.enabled ? 1 : 0.78,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5,
                  cursor: 'pointer'
                }}
              >
                {/* Cue Header Row */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                    <span
                      className="mono"
                      style={{
                        fontSize: 9.5,
                        color: isPlayingHere ? 'var(--accent)' : 'var(--text-tertiary)',
                        fontWeight: isPlayingHere ? 700 : 500
                      }}
                    >
                      #{idx + 1} {clock(cue.start)}–{clock(cue.end)}
                    </span>
                    {isPatched && (
                      <span
                        style={{
                          fontSize: 9,
                          fontWeight: 700,
                          padding: '0 5px',
                          borderRadius: 999,
                          background: 'rgba(168, 85, 247, 0.24)',
                          color: 'var(--fx-purple)'
                        }}
                      >
                        遮盖改字
                      </span>
                    )}
                    {!cue.enabled && cfg.workMode === 'patchSelected' && (
                      <span
                        style={{
                          fontSize: 9,
                          padding: '0 4px',
                          borderRadius: 4,
                          background: 'var(--surface)',
                          color: 'var(--text-tertiary)'
                        }}
                      >
                        保持原片
                      </span>
                    )}
                  </div>

                  <div
                    style={{ display: 'flex', alignItems: 'center', gap: 3, flexShrink: 0 }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    {cfg.workMode === 'patchSelected' ? (
                      <button
                        type="button"
                        className="dc-btn dc-btn-xs"
                        style={{
                          padding: '1px 6px',
                          fontSize: 9.5,
                          background: cue.enabled ? 'rgba(168, 85, 247, 0.25)' : 'var(--surface)',
                          borderColor: cue.enabled ? '#A855F7' : 'var(--border)',
                          color: cue.enabled ? 'var(--fx-purple-strong)' : 'var(--text-secondary)'
                        }}
                        title={
                          cue.enabled
                            ? '点击取消改写，恢复这段显示原视频字幕'
                            : '启用此句遮盖改字（遮住原字幕并渲染新字）'
                        }
                        onClick={() => {
                          onSelectCue(cue.id, true);
                          onUpdateCue(cue.id, {
                            enabled: !cue.enabled,
                            coverOriginal: !cue.enabled ? true : cue.coverOriginal
                          });
                        }}
                      >
                        {cue.enabled ? (
                          <>
                            <Check size={9.5} />
                            已改
                          </>
                        ) : (
                          '改这句'
                        )}
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          title={cue.coverOriginal ? '关闭本句原字幕遮盖框' : '开启本句原字幕遮盖框'}
                          onClick={() =>
                            onUpdateCue(cue.id, { coverOriginal: !cue.coverOriginal })
                          }
                          style={{
                            fontSize: 9,
                            padding: '1px 4px',
                            borderRadius: 4,
                            border: `1px solid ${cue.coverOriginal ? '#A855F7' : 'var(--border)'}`,
                            color: cue.coverOriginal ? 'var(--fx-purple)' : 'var(--text-tertiary)',
                            background: cue.coverOriginal ? 'rgba(168,85,247,0.18)' : 'transparent'
                          }}
                        >
                          遮
                        </button>
                        <button
                          type="button"
                          title={cue.enabled ? '停用本句字幕' : '启用本句字幕'}
                          onClick={() => onUpdateCue(cue.id, { enabled: !cue.enabled })}
                          style={{
                            color: cue.enabled ? 'var(--accent)' : 'var(--text-tertiary)',
                            padding: 2
                          }}
                        >
                          {cue.enabled ? <Eye size={11} /> : <EyeOff size={11} />}
                        </button>
                      </>
                    )}

                    {showOriginalDiff && (
                      <button
                        type="button"
                        title="恢复为识别原句"
                        onClick={() =>
                          onUpdateCue(cue.id, {
                            text: cue.originalText ?? cue.text
                          })
                        }
                        style={{ color: 'var(--text-tertiary)', padding: 2 }}
                      >
                        <RotateCcw size={10.5} />
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={cue.end - cue.start <= 0.32}
                      title={
                        cue.end - cue.start <= 0.32
                          ? '该句时长不足 0.32s，无法继续拆分'
                          : '在当前播放头（或中点）拆分为两句'
                      }
                      onClick={() => {
                        if (cue.end - cue.start <= 0.32) return;
                        const t =
                          playhead > cue.start + 0.16 && playhead < cue.end - 0.16
                            ? playhead
                            : (cue.start + cue.end) / 2;
                        onSplitCue(cue.id, t);
                      }}
                      style={{
                        color: 'var(--text-tertiary)',
                        padding: 2,
                        opacity: cue.end - cue.start <= 0.32 ? 0.35 : 1,
                        cursor: cue.end - cue.start <= 0.32 ? 'not-allowed' : 'pointer'
                      }}
                    >
                      <Scissors size={10.5} />
                    </button>

                    <button
                      type="button"
                      title="删除此句字幕"
                      onClick={() => onDeleteCue(cue.id)}
                      style={{ color: 'var(--text-tertiary)', padding: 2 }}
                    >
                      <Trash2 size={10.5} />
                    </button>
                  </div>
                </div>

                {/* Primary Text Input (IME-safe for Chinese/Japanese/Korean input methods) */}
                <ImeInput
                  className="dc-input"
                  resetKey={cue.id}
                  maxLength={2000}
                  value={cue.text}
                  placeholder={
                    cue.coverOriginal ? '留空 = 仅擦除原字幕，输入文字 = 替换新字幕' : '输入字幕文字…'
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    if (selectedCueID !== cue.id) {
                      onSelectCue(cue.id, true);
                    }
                  }}
                  onCommit={(nextVal) => {
                    // In patchSelected mode, editing any sentence automatically activates cover-patch!
                    if (cfg.workMode === 'patchSelected' && !cue.enabled) {
                      onUpdateCue(cue.id, {
                        text: nextVal,
                        enabled: true,
                        coverOriginal: true
                      });
                    } else {
                      onUpdateCue(cue.id, { text: nextVal });
                    }
                  }}
                  style={{
                    width: '100%',
                    padding: '4px 7px',
                    fontSize: 11.5,
                    fontWeight: cue.enabled ? 600 : 400
                  }}
                />

                {/* Secondary Translation Input (shown in translation / bilingual mode or when already has translation) */}
                {(cfg.displayMode !== 'original' || (cue.translation ?? '').trim().length > 0) && (
                  <ImeInput
                    className="dc-input"
                    resetKey={cue.id}
                    maxLength={2000}
                    value={cue.translation ?? ''}
                    placeholder="输入第二语言 / 译文字幕…"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (selectedCueID !== cue.id) {
                        onSelectCue(cue.id, true);
                      }
                    }}
                    onCommit={(nextVal) => {
                      if (cfg.workMode === 'patchSelected' && !cue.enabled) {
                        onUpdateCue(cue.id, {
                          translation: nextVal,
                          enabled: true,
                          coverOriginal: true
                        });
                      } else {
                        onUpdateCue(cue.id, { translation: nextVal });
                      }
                    }}
                    style={{
                      width: '100%',
                      padding: '3px 7px',
                      fontSize: 10.5,
                      color: 'var(--warning)'
                    }}
                  />
                )}

                {showOriginalDiff && modified && (
                  <div
                    className="truncate"
                    style={{ fontSize: 10, color: 'var(--text-tertiary)' }}
                    title={`原识别台词：${cue.originalText}`}
                  >
                    原句：{cue.originalText}
                  </div>
                )}
              </div>
            );
          })}
          {cueVirtual.bottomSpacerPx > 0 && (
            <div style={{ height: cueVirtual.bottomSpacerPx, flexShrink: 0 }} />
          )}
          </>
        )}
      </div>
    </div>
  );
});

// ============================================================================
// 2. Right Pane: Subtitle Style, Custom Font & Original Cover Mask Inspector
// ============================================================================

export interface EffectsSubtitleInspectorPanelProps {
  baseItem: EffectsVideoItem | null;
  subtitleConfig: EffectsSubtitleConfig;
  selectedCue: SubtitleCue | null;
  fonts: EffectsFontItem[];
  onUpdateConfig: (patch: Partial<EffectsSubtitleConfig>) => void;
  onUpdateCue: (cueID: string, patch: Partial<SubtitleCue>) => void;
  onDeleteCue: (cueID: string) => void;
  onOpenFontManager: () => void;
  isWide?: boolean;
}

export const EffectsSubtitleInspectorPanel: React.FC<EffectsSubtitleInspectorPanelProps> = ({
  baseItem,
  subtitleConfig: rawConfig,
  selectedCue,
  fonts,
  onUpdateConfig,
  onUpdateCue,
  onDeleteCue,
  onOpenFontManager,
  isWide = false
}) => {
  const cfg = useMemo(() => normalizeEffectsSubtitleConfig(rawConfig), [rawConfig]);
  const totalDur = baseItem ? getEffectiveVideoDuration(baseItem) : 60;
  const activeCoverBox = selectedCue ? resolveSubtitleCoverBox(selectedCue, cfg) : {
    x: cfg.coverX,
    y: cfg.coverY,
    width: cfg.coverWidth,
    height: cfg.coverHeight
  };
  const hasPerCueCoverBox = Boolean(selectedCue?.coverBox);

  const [startDraft, setStartDraft] = useState(() =>
    selectedCue ? selectedCue.start.toFixed(2) : '0.00'
  );
  const [endDraft, setEndDraft] = useState(() =>
    selectedCue ? selectedCue.end.toFixed(2) : '0.00'
  );

  useEffect(() => {
    if (!selectedCue) return;
    setStartDraft(selectedCue.start.toFixed(2));
    setEndDraft(selectedCue.end.toFixed(2));
  }, [selectedCue?.id, selectedCue?.start, selectedCue?.end]);

  const commitStartDraft = () => {
    if (!selectedCue) return;
    if (startDraft.trim() === '') {
      setStartDraft(selectedCue.start.toFixed(2));
      return;
    }
    const parsed = Number(startDraft);
    const minLen = Math.min(0.15, Math.max(0.05, totalDur));
    if (!Number.isFinite(parsed)) {
      setStartDraft(selectedCue.start.toFixed(2));
      return;
    }
    const maxStart = Math.max(0, selectedCue.end - minLen);
    const clamped = Math.max(0, Math.min(maxStart, parsed));
    setStartDraft(clamped.toFixed(2));
    if (Math.abs(clamped - selectedCue.start) > 0.001) {
      onUpdateCue(selectedCue.id, { start: clamped });
    }
  };

  const commitEndDraft = () => {
    if (!selectedCue) return;
    if (endDraft.trim() === '') {
      setEndDraft(selectedCue.end.toFixed(2));
      return;
    }
    const parsed = Number(endDraft);
    const minLen = Math.min(0.15, Math.max(0.05, totalDur));
    if (!Number.isFinite(parsed)) {
      setEndDraft(selectedCue.end.toFixed(2));
      return;
    }
    // Never invert end < start on over-length SRT cues (BUG-028)
    const maxEnd = Math.max(totalDur, selectedCue.end, selectedCue.start + minLen);
    const minEnd = Math.min(maxEnd, selectedCue.start + minLen);
    const clamped = Math.max(minEnd, Math.min(maxEnd, parsed));
    setEndDraft(clamped.toFixed(2));
    if (Math.abs(clamped - selectedCue.end) > 0.001) {
      onUpdateCue(selectedCue.id, { end: clamped });
    }
  };

  const patchCoverBox = (patch: Partial<{ x: number; y: number; width: number; height: number }>) => {
    if (selectedCue && hasPerCueCoverBox) {
      onUpdateCue(selectedCue.id, {
        coverBox: { ...activeCoverBox, ...patch }
      });
    } else {
      const cfgPatch: Partial<EffectsSubtitleConfig> = {};
      if (patch.x !== undefined) cfgPatch.coverX = patch.x;
      if (patch.y !== undefined) cfgPatch.coverY = patch.y;
      if (patch.width !== undefined) cfgPatch.coverWidth = patch.width;
      if (patch.height !== undefined) cfgPatch.coverHeight = patch.height;
      onUpdateConfig(cfgPatch);
    }
  };

  return (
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
        {/* Selected Cue Quick Controls */}
      {selectedCue && (
        <div
          style={{
            padding: 8,
            borderRadius: 7,
            background: 'var(--card)',
            border: selectedCue.coverOriginal
              ? '1px solid rgba(168, 85, 247, 0.65)'
              : '1px solid var(--border)',
            display: 'flex',
            flexDirection: 'column',
            gap: 6
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 11.5, fontWeight: 600 }}>当前选中字幕句</span>
            <button
              type="button"
              className="dc-btn dc-btn-xs dc-btn-danger"
              onClick={() => onDeleteCue(selectedCue.id)}
              title="删除此句"
            >
              <Trash2 size={10.5} />
              删除
            </button>
          </div>

          <ImeTextarea
            className="dc-input"
            resetKey={selectedCue.id}
            maxLength={2000}
            rows={2}
            value={selectedCue.text}
            placeholder="留空则仅遮盖擦除原字幕，输入文字即替换显示"
            onCommit={(nextVal) => {
              if (cfg.workMode === 'patchSelected' && !selectedCue.enabled) {
                onUpdateCue(selectedCue.id, {
                  text: nextVal,
                  enabled: true,
                  coverOriginal: true
                });
              } else {
                onUpdateCue(selectedCue.id, { text: nextVal });
              }
            }}
            style={{ width: '100%', padding: '5px 7px', fontSize: 12, resize: 'vertical' }}
          />

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
            <label style={{ fontSize: 10.5 }}>
              <span style={{ color: 'var(--text-secondary)' }}>开始时间 (秒)</span>
              <input
                type="number"
                className="dc-input mono"
                step={0.05}
                min={0}
                max={Math.max(0, selectedCue.end - 0.15)}
                value={startDraft}
                onChange={(e) => setStartDraft(e.target.value)}
                onBlur={commitStartDraft}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    (e.currentTarget as HTMLInputElement).blur();
                  }
                }}
                style={{ width: '100%', marginTop: 2, padding: '3px 6px' }}
              />
            </label>
            <label style={{ fontSize: 10.5 }}>
              <span style={{ color: 'var(--text-secondary)' }}>结束时间 (秒)</span>
              <input
                type="number"
                className="dc-input mono"
                step={0.05}
                min={Math.min(selectedCue.end, selectedCue.start + 0.15)}
                max={Math.max(totalDur, selectedCue.end, selectedCue.start + 0.15)}
                value={endDraft}
                onChange={(e) => setEndDraft(e.target.value)}
                onBlur={commitEndDraft}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    (e.currentTarget as HTMLInputElement).blur();
                  }
                }}
                style={{ width: '100%', marginTop: 2, padding: '3px 6px' }}
              />
            </label>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11 }}>
              <input
                type="checkbox"
                checked={selectedCue.enabled}
                onChange={(e) => onUpdateCue(selectedCue.id, { enabled: e.target.checked })}
              />
              本句生效渲染
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: 'var(--fx-purple)' }}>
              <input
                type="checkbox"
                checked={selectedCue.coverOriginal}
                onChange={(e) =>
                  onUpdateCue(selectedCue.id, {
                    coverOriginal: e.target.checked,
                    ...(e.target.checked ? { enabled: true } : {})
                  })
                }
              />
              遮盖原字幕
            </label>
          </div>
        </div>
      )}

      {/* Cover Mask Section (Original Burned-in Subtitle Masking) */}
      <div
        style={{
          padding: 8,
          borderRadius: 7,
          background: 'var(--card)',
          border:
            cfg.workMode === 'patchSelected' || selectedCue?.coverOriginal
              ? '1px solid rgba(168, 85, 247, 0.55)'
              : '1px solid var(--border)',
          display: 'flex',
          flexDirection: 'column',
          gap: 7
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontSize: 11.5, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <ShieldAlert size={12} style={{ color: 'var(--fx-purple-accent)' }} />
            原字幕遮盖框（局部改字）
          </span>
          {selectedCue && (
            <button
              type="button"
              className="dc-btn dc-btn-xs"
              style={{
                fontSize: 9.5,
                padding: '1px 6px',
                borderColor: hasPerCueCoverBox ? '#A855F7' : 'var(--border)',
                color: hasPerCueCoverBox ? 'var(--fx-purple)' : 'var(--text-secondary)'
              }}
              onClick={() => {
                if (hasPerCueCoverBox) {
                  onUpdateCue(selectedCue.id, { coverBox: null });
                } else {
                  onUpdateCue(selectedCue.id, { coverBox: { ...activeCoverBox } });
                }
              }}
              title="默认所有改字句共用同一套原字幕遮盖框位置；如某句是双行字幕，可单独微调本句遮盖框"
            >
              {hasPerCueCoverBox ? '恢复全局框' : '单句独立框'}
            </button>
          )}
        </div>

        <div style={{ fontSize: 10, color: 'var(--text-tertiary)', lineHeight: 1.4 }}>
          在画布上可直接拖动紫色虚线框及四角对齐原视频硬字幕；遮盖仅作用于底层原片，不会模糊或遮挡金币、贴纸等特效层。
        </div>

        {/* Mask Style Picker */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 4 }}>
          {EFFECTS_MASK_STYLES.map((ms) => (
            <button
              key={ms.id}
              type="button"
              className={`dc-btn dc-btn-xs ${cfg.coverStyle === ms.id ? 'dc-btn-primary' : ''}`}
              onClick={() => onUpdateConfig({ coverStyle: ms.id as EffectsMaskStyle })}
            >
              {ms.label}
            </button>
          ))}
        </div>

        {cfg.coverStyle === 'solid' ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>底色</span>
            <input
              type="color"
              value={cfg.coverColor}
              onChange={(e) => onUpdateConfig({ coverColor: e.target.value })}
              style={{ width: 24, height: 22, border: 'none', background: 'transparent', cursor: 'pointer' }}
            />
            <div style={{ display: 'flex', gap: 4 }}>
              {QUICK_COVER_COLORS.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  onClick={() => onUpdateConfig({ coverColor: hex })}
                  style={{
                    width: 16,
                    height: 16,
                    borderRadius: 4,
                    background: hex,
                    border: cfg.coverColor === hex ? '2px solid var(--accent)' : '1px solid var(--border)'
                  }}
                />
              ))}
            </div>
          </div>
        ) : (
          <label style={{ fontSize: 10.5 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>{cfg.coverStyle === 'blur' ? '模糊强度' : '马赛克颗粒'}</span>
              <span className="mono">{Math.round(cfg.coverIntensity)}</span>
            </div>
            <input
              type="range"
              className="dc-slider"
              style={{ width: '100%' }}
              min={4}
              max={36}
              step={1}
              value={cfg.coverIntensity}
              onChange={(e) => onUpdateConfig({ coverIntensity: Number(e.target.value) })}
            />
          </label>
        )}

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
          <label style={{ fontSize: 10.5 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>遮盖 X</span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <span className="mono">{Math.round(activeCoverBox.x)}%</span>
                {Math.abs(activeCoverBox.x - 50) > 0.5 && (
                  <button
                    type="button"
                    title="水平居中 (50%)"
                    onClick={(e) => {
                      e.preventDefault();
                      patchCoverBox({ x: 50 });
                    }}
                    style={{ fontSize: 9.5, color: 'var(--accent)' }}
                  >
                    居中
                  </button>
                )}
              </span>
            </div>
            <input
              type="range"
              className="dc-slider"
              style={{ width: '100%' }}
              min={5}
              max={95}
              step={0.5}
              value={activeCoverBox.x}
              onChange={(e) => patchCoverBox({ x: Number(e.target.value) })}
            />
          </label>
          <label style={{ fontSize: 10.5 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>遮盖 Y</span>
              <span className="mono">{Math.round(activeCoverBox.y)}%</span>
            </div>
            <input
              type="range"
              className="dc-slider"
              style={{ width: '100%' }}
              min={5}
              max={96}
              step={0.5}
              value={activeCoverBox.y}
              onChange={(e) => patchCoverBox({ y: Number(e.target.value) })}
            />
          </label>
          <label style={{ fontSize: 10.5 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>框宽 W</span>
              <span className="mono">{Math.round(activeCoverBox.width)}%</span>
            </div>
            <input
              type="range"
              className="dc-slider"
              style={{ width: '100%' }}
              min={12}
              max={100}
              step={1}
              value={activeCoverBox.width}
              onChange={(e) => patchCoverBox({ width: Number(e.target.value) })}
            />
          </label>
          <label style={{ fontSize: 10.5 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>框高 H</span>
              <span className="mono">{Math.round(activeCoverBox.height)}%</span>
            </div>
            <input
              type="range"
              className="dc-slider"
              style={{ width: '100%' }}
              min={3}
              max={36}
              step={0.5}
              value={activeCoverBox.height}
              onChange={(e) => patchCoverBox({ height: Number(e.target.value) })}
            />
          </label>
          <label style={{ fontSize: 10.5, gridColumn: '1 / -1' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>遮盖不透明</span>
              <span className="mono">{Math.round(cfg.coverOpacity * 100)}%</span>
            </div>
            <input
              type="range"
              className="dc-slider"
              style={{ width: '100%' }}
              min={0.25}
              max={1}
              step={0.02}
              value={cfg.coverOpacity}
              onChange={(e) => onUpdateConfig({ coverOpacity: Number(e.target.value) })}
            />
          </label>
        </div>

        <button
          type="button"
          className="dc-btn dc-btn-xs"
          onClick={() => {
            if (selectedCue && hasPerCueCoverBox) {
              onUpdateCue(selectedCue.id, { yOverride: activeCoverBox.y });
              onUpdateConfig({ x: activeCoverBox.x });
            } else {
              if (selectedCue && selectedCue.yOverride != null) {
                onUpdateCue(selectedCue.id, { yOverride: null });
              }
              onUpdateConfig({
                y: activeCoverBox.y,
                x: activeCoverBox.x
              });
            }
          }}
          title="将新字幕位置一键居中对齐到当前遮盖框中心"
        >
          <Layers size={10.5} />
          字幕文字居中对齐遮盖框
        </button>
      </div>

      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 9, minWidth: 0 }}>
        {/* Subtitle Display Mode & Style Presets */}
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
          <span style={{ fontSize: 11.5, fontWeight: 600 }}>字幕语言与一键样式</span>
          <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 10.5 }}>
            <input
              type="checkbox"
              checked={cfg.enabled}
              onChange={(e) => onUpdateConfig({ enabled: e.target.checked })}
            />
            显示字幕
          </label>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 4 }}>
          {SUBTITLE_DISPLAY_MODES.map((dm) => (
            <button
              key={dm.id}
              type="button"
              className={`dc-btn dc-btn-xs ${cfg.displayMode === dm.id ? 'dc-btn-primary' : ''}`}
              onClick={() => onUpdateConfig({ displayMode: dm.id as SubtitleDisplayMode })}
            >
              {dm.label}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {BUILTIN_SUBTITLE_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className="dc-btn dc-btn-xs"
              onClick={() => onUpdateConfig(preset.patch)}
            >
              {preset.name}
            </button>
          ))}
        </div>
      </div>

      {/* Typography, Custom Font & Colors */}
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
        <div style={{ fontSize: 11.5, fontWeight: 600 }}>字幕字体与排版</div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ fontSize: 10.5, color: 'var(--text-secondary)', flexShrink: 0 }}>字体</span>
          <EffectsFontPicker
            valueFontId={cfg.fontId}
            valueFontLabel={cfg.fontLabel}
            fonts={fonts}
            onSelect={(fontId, fontLabel) => onUpdateConfig({ fontId, fontLabel })}
            onOpenManager={onOpenFontManager}
          />
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
          <label style={{ fontSize: 10.5 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>字号</span>
              <span className="mono">{Math.round(cfg.fontSize)}px</span>
            </div>
            <input
              type="range"
              className="dc-slider"
              style={{ width: '100%' }}
              min={20}
              max={96}
              step={1}
              value={cfg.fontSize}
              onChange={(e) => onUpdateConfig({ fontSize: Number(e.target.value) })}
            />
          </label>
          <label style={{ fontSize: 10.5 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>{selectedCue?.yOverride != null ? '本句位置 Y' : '垂直位置 Y'}</span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <span className="mono">
                  {Math.round(selectedCue?.yOverride != null ? selectedCue.yOverride : cfg.y)}%
                </span>
                {selectedCue?.yOverride != null && (
                  <button
                    type="button"
                    title="清除本句单独 Y 偏移，跟随全局字幕位置"
                    onClick={(e) => {
                      e.preventDefault();
                      onUpdateCue(selectedCue.id, { yOverride: null });
                    }}
                    style={{ fontSize: 9.5, color: 'var(--accent)' }}
                  >
                    跟随全局
                  </button>
                )}
              </span>
            </div>
            <input
              type="range"
              className="dc-slider"
              style={{ width: '100%' }}
              min={8}
              max={95}
              step={0.5}
              value={selectedCue?.yOverride != null ? selectedCue.yOverride : cfg.y}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (selectedCue && selectedCue.yOverride != null) {
                  onUpdateCue(selectedCue.id, { yOverride: v });
                } else {
                  onUpdateConfig({ y: v });
                }
              }}
            />
          </label>
          <label style={{ fontSize: 10.5 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>文字框宽</span>
              <span className="mono">{Math.round(cfg.width)}%</span>
            </div>
            <input
              type="range"
              className="dc-slider"
              style={{ width: '100%' }}
              min={30}
              max={96}
              step={1}
              value={cfg.width}
              onChange={(e) => onUpdateConfig({ width: Number(e.target.value) })}
            />
          </label>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, alignSelf: 'end' }}>
            <button
              type="button"
              className={`dc-btn dc-btn-xs ${cfg.fontBold ? 'dc-btn-primary' : ''}`}
              onClick={() => onUpdateConfig({ fontBold: !cfg.fontBold })}
              style={{ flex: 1, justifyContent: 'center', fontWeight: 700 }}
            >
              加粗
            </button>
            <button
              type="button"
              className={`dc-btn dc-btn-xs ${cfg.fontItalic ? 'dc-btn-primary' : ''}`}
              onClick={() => onUpdateConfig({ fontItalic: !cfg.fontItalic })}
              style={{ flex: 1, justifyContent: 'center', fontStyle: 'italic' }}
            >
              斜体
            </button>
          </div>
        </div>

        {/* Primary Text Color */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>主色</span>
          <input
            type="color"
            value={cfg.textColor}
            onChange={(e) => onUpdateConfig({ textColor: e.target.value })}
            style={{ width: 24, height: 22, border: 'none', background: 'transparent', cursor: 'pointer' }}
          />
          <div style={{ display: 'flex', gap: 4 }}>
            {QUICK_TEXT_COLORS.map((hex) => (
              <button
                key={hex}
                type="button"
                onClick={() => onUpdateConfig({ textColor: hex })}
                style={{
                  width: 16,
                  height: 16,
                  borderRadius: 4,
                  background: hex,
                  border: cfg.textColor === hex ? '2px solid var(--accent)' : '1px solid var(--border)'
                }}
              />
            ))}
          </div>
        </div>

        {/* Bilingual Secondary Color */}
        {cfg.displayMode === 'bilingual' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>副语色</span>
            <input
              type="color"
              value={cfg.secondaryColor}
              onChange={(e) => onUpdateConfig({ secondaryColor: e.target.value })}
              style={{ width: 24, height: 22, border: 'none', background: 'transparent', cursor: 'pointer' }}
            />
            <label style={{ flex: 1, fontSize: 10, display: 'flex', alignItems: 'center', gap: 4 }}>
              <span>副语比例</span>
              <input
                type="range"
                className="dc-slider"
                style={{ flex: 1 }}
                min={0.6}
                max={1.0}
                step={0.02}
                value={cfg.secondaryScale}
                onChange={(e) => onUpdateConfig({ secondaryScale: Number(e.target.value) })}
              />
              <span className="mono">{Math.round(cfg.secondaryScale * 100)}%</span>
            </label>
          </div>
        )}

        {/* Stroke / Shadow / Background */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5, paddingTop: 3, borderTop: '1px solid var(--border)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 10.5, minWidth: 52 }}>
              <input
                type="checkbox"
                checked={cfg.strokeEnabled}
                onChange={(e) => onUpdateConfig({ strokeEnabled: e.target.checked })}
              />
              描边
            </label>
            {cfg.strokeEnabled && (
              <>
                <input
                  type="color"
                  value={cfg.strokeColor}
                  onChange={(e) => onUpdateConfig({ strokeColor: e.target.value })}
                  style={{ width: 22, height: 20, border: 'none', background: 'transparent' }}
                />
                <input
                  type="range"
                  className="dc-slider"
                  style={{ flex: 1 }}
                  min={1}
                  max={14}
                  step={0.5}
                  value={cfg.strokeWidth}
                  onChange={(e) => onUpdateConfig({ strokeWidth: Number(e.target.value) })}
                />
                <span className="mono" style={{ fontSize: 10, width: 24, textAlign: 'right' }}>
                  {cfg.strokeWidth}
                </span>
              </>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 10.5, minWidth: 52 }}>
              <input
                type="checkbox"
                checked={cfg.shadowEnabled}
                onChange={(e) => onUpdateConfig({ shadowEnabled: e.target.checked })}
              />
              阴影
            </label>
            {cfg.shadowEnabled && (
              <>
                <input
                  type="color"
                  value={cfg.shadowColor}
                  onChange={(e) => onUpdateConfig({ shadowColor: e.target.value })}
                  style={{ width: 22, height: 20, border: 'none', background: 'transparent' }}
                />
                <input
                  type="range"
                  className="dc-slider"
                  style={{ flex: 1 }}
                  min={0}
                  max={20}
                  step={1}
                  value={cfg.shadowBlur}
                  onChange={(e) => onUpdateConfig({ shadowBlur: Number(e.target.value) })}
                />
                <span className="mono" style={{ fontSize: 10, width: 24, textAlign: 'right' }}>
                  {Math.round(cfg.shadowBlur)}
                </span>
              </>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 10.5, minWidth: 52 }}>
              <input
                type="checkbox"
                checked={cfg.bgEnabled}
                onChange={(e) => onUpdateConfig({ bgEnabled: e.target.checked })}
              />
              底条
            </label>
            {cfg.bgEnabled && (
              <>
                <input
                  type="color"
                  value={cfg.bgColor}
                  onChange={(e) => onUpdateConfig({ bgColor: e.target.value })}
                  style={{ width: 22, height: 20, border: 'none', background: 'transparent' }}
                />
                <input
                  type="range"
                  className="dc-slider"
                  style={{ flex: 1 }}
                  min={0.15}
                  max={1}
                  step={0.05}
                  value={cfg.bgAlpha}
                  onChange={(e) => onUpdateConfig({ bgAlpha: Number(e.target.value) })}
                />
                <span className="mono" style={{ fontSize: 10, width: 32, textAlign: 'right' }}>
                  {Math.round(cfg.bgAlpha * 100)}%
                </span>
              </>
            )}
          </div>
        </div>
      </div>
      </div>
    </div>
  );
};
