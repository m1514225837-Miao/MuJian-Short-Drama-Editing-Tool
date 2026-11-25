import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ClipboardPaste,
  Copy,
  CopyPlus,
  Eye,
  EyeOff,
  Lock,
  Magnet,
  Music,
  Redo2,
  RotateCcw,
  Scissors,
  ShieldAlert,
  Sparkles,
  Trash2,
  Type,
  Undo2,
  Unlock,
  Volume2,
  VolumeX
} from 'lucide-react';
import type { EffectsLayer, EffectsLayerOverride, EffectsVideoItem } from '@shared/types';
import { clock } from '@shared/theme';
import {
  EFFECTS_DRAG_MIME,
  MAIN_SEGMENT_SPEED_PRESETS,
  type EffectsDragPayload,
  formatPlaybackRate,
  getEffectiveLayerForVideo,
  getEffectiveVideoDuration,
  getEffectiveVideoSegments,
  hasCustomVideoCuts,
  isLayerSpeedAdjustable,
  isLayerVisibleOnVideo,
  normalizePlaybackRate,
  resolveLayerTimeRange,
  segmentEffectiveDuration,
  sortLayerKeyframes,
  trimEffectsLayerLeftEdge
} from '@shared/effects-v2';

const WaveformStrip: React.FC<{
  peaks: number[];
  color: string;
  opacity?: number;
}> = ({ peaks, color, opacity = 0.28 }) => {
  if (!peaks || peaks.length === 0) return null;
  const n = peaks.length;
  return (
    <svg
      viewBox={`0 0 ${n} 24`}
      preserveAspectRatio="none"
      style={{
        position: 'absolute',
        inset: '2px 2px',
        width: 'calc(100% - 4px)',
        height: 'calc(100% - 4px)',
        pointerEvents: 'none',
        opacity
      }}
    >
      {peaks.map((pk, idx) => {
        const h = Math.max(2, Math.min(22, pk * 22));
        const y = (24 - h) / 2;
        return (
          <rect
            key={idx}
            x={idx + 0.12}
            y={y}
            width={0.74}
            height={h}
            rx={0.3}
            fill={color}
          />
        );
      })}
    </svg>
  );
};

export interface EffectsTimelineProps {
  baseItem: EffectsVideoItem | null;
  layers: EffectsLayer[];
  selectedLayerID: string | null;
  copiedLayerName: string | null;
  shortcutPrefix?: string;
  selectedSegmentIdx: number;
  playhead: number;
  smartDucking: boolean;
  canUndo: boolean;
  canRedo: boolean;
  draggingEffect: EffectsDragPayload | null;
  onUndo: () => void;
  onRedo: () => void;
  onSelectSegment: (idx: number) => void;
  onSeek: (t: number) => void;
  onSelectLayer: (layerID: string | null) => void;
  onCopyLayer: (layerID: string) => void;
  onPasteLayer: () => void;
  onDuplicateLayer: (layerID: string) => void;
  onSplitLayer: (layerID: string) => void;
  onCommitLayerTiming: (layerID: string, patch: EffectsLayerOverride) => void;
  onToggleLayerVisible: (layerID: string, nextVisible: boolean) => void;
  onToggleLayerLocked: (layerID: string, nextLocked: boolean) => void;
  onReorderLayerZ: (layerID: string, dir: 'up' | 'down') => void;
  onDeleteLayer: (layerID: string) => void;
  onSplitMain: () => void;
  onDeleteMainSegment: () => void;
  onToggleMainSegmentMute: () => void;
  onSetMainSegmentSpeed: (segIndex: number, playbackRate: number) => void;
  onTrimMainSegment: (segIndex: number, newStart: number, newEnd: number) => void;
  onResetMainCuts: () => void;
  onQuickAddMask: () => void;
  onQuickAddText: () => void;
  onQuickAddBanner: () => void;
  onQuickAddAudio: () => void;
  onDropEffectOnTimeline: (payload: EffectsDragPayload, dropTime: number) => void;
}

function layerAccentColor(layer: EffectsLayer): string {
  switch (layer.kind) {
    case 'mosaicMask':
      return '#A855F7';
    case 'dynamicBanner':
      return '#38DEC2';
    case 'text':
      return '#38BDF8';
    case 'audio':
      return '#EC4899';
    case 'media':
    default:
      return '#F59E0B';
  }
}

export const EffectsTimeline: React.FC<EffectsTimelineProps> = ({
  baseItem,
  layers,
  selectedLayerID,
  copiedLayerName,
  shortcutPrefix = '⌘',
  selectedSegmentIdx,
  playhead,
  smartDucking,
  canUndo,
  canRedo,
  draggingEffect,
  onUndo,
  onRedo,
  onSelectSegment,
  onSeek,
  onSelectLayer,
  onCopyLayer,
  onPasteLayer,
  onDuplicateLayer,
  onSplitLayer,
  onCommitLayerTiming,
  onToggleLayerVisible,
  onToggleLayerLocked,
  onReorderLayerZ,
  onDeleteLayer,
  onSplitMain,
  onDeleteMainSegment,
  onToggleMainSegmentMute,
  onSetMainSegmentSpeed,
  onTrimMainSegment,
  onResetMainCuts,
  onQuickAddMask,
  onQuickAddText,
  onQuickAddBanner,
  onQuickAddAudio,
  onDropEffectOnTimeline
}) => {
  const lanesRef = useRef<HTMLDivElement>(null);
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [dragPreview, setDragPreview] = useState<{
    layerID: string;
    patch: EffectsLayerOverride;
  } | null>(null);
  const [timelineDropTime, setTimelineDropTime] = useState<number | null>(null);
  const [layerContextMenu, setLayerContextMenu] = useState<{
    x: number;
    y: number;
    layerID: string;
  } | null>(null);
  const [baseWaveform, setBaseWaveform] = useState<number[]>([]);
  const [audioWaveforms, setAudioWaveforms] = useState<Record<string, number[]>>({});

  // Load main video audio waveform peaks asynchronously (disk cached)
  useEffect(() => {
    let cancelled = false;
    const fp = baseItem?.path;
    if (!fp) {
      setBaseWaveform([]);
      return;
    }
    void window.dramacut
      .getTimelineWaveform(fp, 120)
      .then((peaks) => {
        if (!cancelled) setBaseWaveform(Array.isArray(peaks) ? peaks : []);
      })
      .catch(() => {
        if (!cancelled) setBaseWaveform([]);
      });
    return () => {
      cancelled = true;
    };
  }, [baseItem?.path]);

  // Load waveform peaks for independent audio / SFX clips
  const audioWaveformKey = layers
    .filter((l) => l.kind === 'audio')
    .map((l) => `${l.id}:${l.audioPath ?? ''}:${l.builtinSoundPack ?? ''}:${l.builtinSFXSlot ?? ''}`)
    .join('|');

  useEffect(() => {
    let cancelled = false;
    const audioOnly = layers.filter((l) => l.kind === 'audio');
    for (const aLayer of audioOnly) {
      const cacheKey =
        aLayer.audioPath?.trim() ||
        `builtin:${aLayer.builtinSoundPack ?? '清脆金币收银风'}:${aLayer.builtinSFXSlot ?? '到账提示音'}`;
      if (audioWaveforms[cacheKey]) continue;

      const load = async () => {
        try {
          let targetPath = aLayer.audioPath?.trim() || '';
          if (!targetPath) {
            const fakeCfg = {
              soundPack: aLayer.builtinSoundPack ?? '清脆金币收银风',
              customSFXPaths: {}
            } as Parameters<typeof window.dramacut.auditionEffectsSFX>[1];
            targetPath = await window.dramacut.auditionEffectsSFX(
              aLayer.builtinSFXSlot ?? '到账提示音',
              fakeCfg
            );
          }
          if (!targetPath) return;
          const peaks = await window.dramacut.getTimelineWaveform(targetPath, 40);
          if (!cancelled && Array.isArray(peaks) && peaks.length > 0) {
            setAudioWaveforms((prev) => ({ ...prev, [cacheKey]: peaks }));
          }
        } catch {
          // ignore waveform preview error
        }
      };
      void load();
    }
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audioWaveformKey]);

  useEffect(() => {
    if (!layerContextMenu) return;
    const close = () => setLayerContextMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [layerContextMenu]);

  const segments = useMemo(
    () => (baseItem ? getEffectiveVideoSegments(baseItem) : []),
    [baseItem]
  );
  const totalDuration = useMemo(
    () => (baseItem ? getEffectiveVideoDuration(baseItem) : 10),
    [baseItem]
  );
  const videoHasCuts = baseItem ? hasCustomVideoCuts(baseItem) : false;

  const visibleOnThisVideo = useMemo(() => {
    return layers
      .filter((l) => isLayerVisibleOnVideo(l, baseItem))
      .map((l) => {
        const eff = getEffectiveLayerForVideo(l, baseItem);
        if (dragPreview && dragPreview.layerID === l.id) {
          return {
            ...eff,
            ...dragPreview.patch
          };
        }
        return eff;
      });
  }, [layers, baseItem, dragPreview]);

  const visualLayersDesc = useMemo(
    () =>
      visibleOnThisVideo
        .filter((l) => l.kind !== 'audio')
        .sort((a, b) => b.zIndex - a.zIndex),
    [visibleOnThisVideo]
  );

  const audioLayers = useMemo(
    () => visibleOnThisVideo.filter((l) => l.kind === 'audio'),
    [visibleOnThisVideo]
  );

  const snapTime = (rawT: number): number => {
    if (!snapEnabled) return rawT;
    const threshold = Math.max(0.12, totalDuration * 0.012);
    const anchors: number[] = [0, playhead, totalDuration];
    if (baseItem?.slotSpans) {
      for (const sp of baseItem.slotSpans) {
        anchors.push(sp.start, sp.end);
      }
    }
    let segCursor = 0;
    for (const seg of segments) {
      anchors.push(segCursor);
      segCursor += segmentEffectiveDuration(seg);
    }
    for (const a of anchors) {
      if (Math.abs(rawT - a) <= threshold) return Number(a.toFixed(2));
    }
    return rawT;
  };

  const handleRulerMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = lanesRef.current;
    if (!el || !baseItem) return;
    e.preventDefault();
    const updateFromClientX = (clientX: number) => {
      const rect = el.getBoundingClientRect();
      const pct = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      onSeek(Number((pct * totalDuration).toFixed(2)));
    };
    updateFromClientX(e.clientX);
    const onMove = (ev: MouseEvent) => updateFromClientX(ev.clientX);
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const startClipDrag = (
    e: React.MouseEvent,
    layer: EffectsLayer,
    mode: 'move' | 'resizeLeft' | 'resizeRight'
  ) => {
    e.stopPropagation();
    onSelectLayer(layer.id);
    if (e.button !== 0) return;
    if (layer.locked || !baseItem) return;
    if (mode === 'move' && layer.timingMode === 'fullDuration') return;

    const el = lanesRef.current;
    if (!el) return;
    e.preventDefault();
    const rect = el.getBoundingClientRect();
    const startX = e.clientX;
    const origStart = layer.startOffset;
    const origDur = layer.duration;
    const origRng = resolveLayerTimeRange(layer, baseItem);
    let latestPatch: EffectsLayerOverride | null = null;

    const onMove = (ev: MouseEvent) => {
      const dt = ((ev.clientX - startX) / Math.max(1, rect.width)) * totalDuration;
      if (mode === 'move') {
        let latestStart = origStart;
        if (layer.timingMode === 'percent') {
          const dpct = ((ev.clientX - startX) / Math.max(1, rect.width)) * 100;
          latestStart = Number(Math.max(0, Math.min(98, origStart + dpct)).toFixed(1));
        } else if (layer.timingMode === 'fromEnd') {
          latestStart = Number(Math.max(0, Math.min(totalDuration - 0.2, origStart - dt)).toFixed(2));
        } else {
          const raw = Math.max(0, Math.min(Math.max(0, totalDuration - 0.2), origStart + dt));
          latestStart = Number(snapTime(raw).toFixed(2));
        }
        latestPatch = Math.abs(latestStart - origStart) > 0.02 ? { startOffset: latestStart } : null;
        setDragPreview({ layerID: layer.id, patch: { startOffset: latestStart } });
      } else if (mode === 'resizeLeft') {
        const candidateStart = snapTime(Math.max(0, origRng.start + dt));
        const trimPatch = trimEffectsLayerLeftEdge(layer, baseItem, candidateStart);
        if (trimPatch) {
          latestPatch = trimPatch;
          setDragPreview({ layerID: layer.id, patch: trimPatch });
        }
      } else {
        const nextDur = Number(Math.max(0.2, Math.min(totalDuration, origDur + dt)).toFixed(2));
        const p: EffectsLayerOverride = {
          timingMode: layer.timingMode === 'fullDuration' ? 'fromStart' : layer.timingMode,
          duration: nextDur
        };
        latestPatch = Math.abs(nextDur - origDur) > 0.02 ? p : null;
        setDragPreview({ layerID: layer.id, patch: p });
      }
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      setDragPreview(null);
      if (latestPatch) {
        onCommitLayerTiming(layer.id, latestPatch);
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const playheadPct = Math.max(0, Math.min(100, (playhead / Math.max(0.1, totalDuration)) * 100));
  const curSeg = segments[Math.max(0, Math.min(segments.length - 1, selectedSegmentIdx))];
  const curSegRate = normalizePlaybackRate(curSeg?.playbackRate);
  const selectedLayerObj = visibleOnThisVideo.find((l) => l.id === selectedLayerID) ?? null;

  const rulerTicks = useMemo(() => {
    const count = Math.max(4, Math.min(12, Math.round(6 * zoom)));
    return Array.from({ length: count + 1 }, (_, i) => ({
      pct: (i / count) * 100,
      time: (i / count) * totalDuration
    }));
  }, [totalDuration, zoom]);

  return (
    <div
      style={{
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        background: 'var(--panel)',
        borderTop: '1px solid var(--border)',
        overflow: 'hidden'
      }}
    >
      {/* Timeline Toolbar */}
      <div
        style={{
          padding: '5px 10px',
          borderBottom: '1px solid var(--border)',
          background: 'var(--surface)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexShrink: 0
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
          <strong style={{ fontSize: 12, marginRight: 2 }}>多轨剪辑时间轴</strong>

          <button
            className="dc-btn dc-btn-xs"
            disabled={!canUndo}
            title="撤销特效台操作"
            onClick={onUndo}
          >
            <Undo2 size={11} />
          </button>
          <button
            className="dc-btn dc-btn-xs"
            disabled={!canRedo}
            title="重做特效台操作"
            onClick={onRedo}
          >
            <Redo2 size={11} />
          </button>

          <div style={{ width: 1, height: 14, background: 'var(--border)', margin: '0 2px' }} />

          <button
            className="dc-btn dc-btn-xs"
            disabled={!selectedLayerID}
            title={`复制选中的特效轨道（快捷键 ${shortcutPrefix}C）`}
            onClick={() => {
              if (selectedLayerID) onCopyLayer(selectedLayerID);
            }}
          >
            <Copy size={11} />
            复制
          </button>
          <button
            className="dc-btn dc-btn-xs"
            disabled={!copiedLayerName}
            style={
              copiedLayerName
                ? { borderColor: 'color-mix(in srgb, var(--accent) 55%, transparent)', color: 'var(--accent)' }
                : undefined
            }
            title={
              copiedLayerName
                ? `粘贴「${copiedLayerName}」到当前播放头（快捷键 ${shortcutPrefix}V）`
                : `粘贴已复制的特效轨道（快捷键 ${shortcutPrefix}V）`
            }
            onClick={onPasteLayer}
          >
            <ClipboardPaste size={11} />
            粘贴
          </button>
          <button
            className="dc-btn dc-btn-xs"
            disabled={!selectedLayerID}
            title={`快速创建选中特效轨道的原位副本（快捷键 ${shortcutPrefix}D）`}
            onClick={() => {
              if (selectedLayerID) onDuplicateLayer(selectedLayerID);
            }}
          >
            <CopyPlus size={11} />
            副本
          </button>
          <button
            className="dc-btn dc-btn-xs"
            disabled={!baseItem || !selectedLayerObj || selectedLayerObj.locked}
            title="在当前播放头处分割选中的特效/音效轨道（快捷键 S）"
            onClick={() => {
              if (selectedLayerObj) onSplitLayer(selectedLayerObj.id);
            }}
          >
            <Scissors size={11} />
            分割特效 (S)
          </button>

          <div style={{ width: 1, height: 14, background: 'var(--border)', margin: '0 2px' }} />

          <button
            className="dc-btn dc-btn-xs"
            disabled={!baseItem}
            title="在当前播放头处分割主视频轨（快捷键 B）"
            onClick={onSplitMain}
          >
            <Scissors size={11} />
            分割主轨 (B)
          </button>

          <button
            className="dc-btn dc-btn-xs"
            disabled={!baseItem || segments.length <= 1}
            title="删除选中的主视频片段（仅作用于当前视频）"
            onClick={onDeleteMainSegment}
          >
            <Trash2 size={11} />
            删选段
          </button>

          <button
            className={`dc-btn dc-btn-xs ${curSeg?.muted ? 'dc-btn-danger' : ''}`}
            disabled={!baseItem}
            title="静音或取消静音当前选中的主视频片段"
            onClick={onToggleMainSegmentMute}
          >
            {curSeg?.muted ? <VolumeX size={11} /> : <Volume2 size={11} />}
            {curSeg?.muted ? '已静音段' : '静音此段'}
          </button>

          <select
            className="dc-select mono"
            disabled={!baseItem}
            title="调整当前选中主视频片段的播放倍速（仅作用于当前视频）"
            value={curSegRate}
            onChange={(e) => {
              if (!baseItem) return;
              onSetMainSegmentSpeed(
                Math.max(0, Math.min(segments.length - 1, selectedSegmentIdx)),
                Number(e.target.value)
              );
            }}
            style={{
              fontSize: 10.5,
              padding: '2px 5px',
              height: 22,
              borderColor:
                Math.abs(curSegRate - 1) > 0.005 ? 'var(--accent)' : 'var(--border)',
              color: Math.abs(curSegRate - 1) > 0.005 ? 'var(--accent)' : 'var(--text-primary)'
            }}
          >
            {MAIN_SEGMENT_SPEED_PRESETS.map((sp) => (
              <option key={sp} value={sp}>
                主轨 {sp}x
              </option>
            ))}
          </select>

          {videoHasCuts && (
            <button
              className="dc-btn dc-btn-xs"
              title="还原当前底片为未剪辑的完整原片"
              onClick={onResetMainCuts}
            >
              <RotateCcw size={11} />
              还原主轨
            </button>
          )}

          <div style={{ width: 1, height: 14, background: 'var(--border)', margin: '0 2px' }} />

          <button className="dc-btn dc-btn-xs" onClick={onQuickAddMask} style={{ color: '#C084FC' }}>
            <ShieldAlert size={11} />
            +打码层
          </button>
          <button className="dc-btn dc-btn-xs" onClick={onQuickAddBanner} style={{ color: 'var(--accent)' }}>
            <Sparkles size={11} />
            +到账通知
          </button>
          <button className="dc-btn dc-btn-xs" onClick={onQuickAddText} style={{ color: 'var(--processing)' }}>
            <Type size={11} />
            +免责文字
          </button>
          <button className="dc-btn dc-btn-xs" onClick={onQuickAddAudio} style={{ color: '#F472B6' }}>
            <Music size={11} />
            +音效
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
          <button
            className={`dc-btn dc-btn-xs ${snapEnabled ? 'dc-btn-primary' : ''}`}
            onClick={() => setSnapEnabled((v) => !v)}
            title="拖动特效块时磁吸对齐播放头/分割点/槽位边界"
          >
            <Magnet size={11} />
            磁吸
          </button>

          <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: 'var(--text-secondary)' }}>
            缩放
            <input
              type="range"
              className="dc-slider"
              style={{ width: 64 }}
              min={1}
              max={3}
              step={0.25}
              value={zoom}
              onChange={(e) => setZoom(Number(e.target.value))}
            />
          </label>

          <span className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)', minWidth: 94, textAlign: 'right' }}>
            {clock(playhead)} / {clock(totalDuration)}
          </span>
        </div>
      </div>

      {/* Scrollable Multi-Track Body */}
      <div style={{ flex: 1, minHeight: 0, display: 'flex', overflowY: 'auto', overflowX: 'hidden' }}>
        {/* Left Sticky Track Headers */}
        <div
          style={{
            width: 210,
            flexShrink: 0,
            borderRight: '1px solid var(--border)',
            background: 'var(--surface)',
            display: 'flex',
            flexDirection: 'column'
          }}
        >
          {/* Ruler Header */}
          <div
            style={{
              height: 24,
              padding: '0 8px',
              borderBottom: '1px solid var(--border)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: 10.5,
              color: 'var(--text-tertiary)'
            }}
          >
            <span>轨道 / 层级（上盖下）</span>
            <span>{visualLayersDesc.length} 层</span>
          </div>

          {/* Visual Layer Headers */}
          {visualLayersDesc.map((layer, idx) => {
            const isSel = selectedLayerID === layer.id;
            const color = layerAccentColor(layer);
            return (
              <div
                key={layer.id}
                onClick={() => onSelectLayer(layer.id)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  onSelectLayer(layer.id);
                  setLayerContextMenu({ x: e.clientX, y: e.clientY, layerID: layer.id });
                }}
                style={{
                  height: 30,
                  padding: '0 6px',
                  borderBottom: '1px solid var(--border)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 4,
                  cursor: 'pointer',
                  background: isSel ? 'color-mix(in srgb, var(--accent) 12%, transparent)' : 'transparent'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, flex: 1 }}>
                  <span
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: '50%',
                      background: color,
                      flexShrink: 0
                    }}
                  />
                  <span
                    className="truncate"
                    style={{
                      fontSize: 11,
                      fontWeight: isSel ? 600 : 400,
                      opacity: layer.visible ? 1 : 0.45
                    }}
                    title={layer.name}
                  >
                    {layer.name}
                  </span>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
                  {layer.scope === 'videoOnly' && (
                    <span
                      style={{
                        fontSize: 9,
                        padding: '0 3px',
                        borderRadius: 3,
                        background: 'color-mix(in srgb, var(--warning) 20%, transparent)',
                        color: 'var(--warning)'
                      }}
                    >
                      单
                    </span>
                  )}
                  <button
                    title={`复制此特效轨道（${shortcutPrefix}C）`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onCopyLayer(layer.id);
                    }}
                    style={{ color: 'var(--text-tertiary)', padding: 1 }}
                  >
                    <Copy size={10} />
                  </button>
                  <button
                    disabled={idx === 0}
                    title="上移一层（盖住上层）"
                    onClick={(e) => {
                      e.stopPropagation();
                      onReorderLayerZ(layer.id, 'up');
                    }}
                    style={{ color: 'var(--text-tertiary)', padding: 1 }}
                  >
                    <ArrowUp size={11} />
                  </button>
                  <button
                    disabled={idx === visualLayersDesc.length - 1}
                    title="下移一层"
                    onClick={(e) => {
                      e.stopPropagation();
                      onReorderLayerZ(layer.id, 'down');
                    }}
                    style={{ color: 'var(--text-tertiary)', padding: 1 }}
                  >
                    <ArrowDown size={11} />
                  </button>
                  <button
                    title={layer.visible ? '隐藏此层' : '显示此层'}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleLayerVisible(layer.id, !layer.visible);
                    }}
                    style={{ color: layer.visible ? 'var(--text-secondary)' : 'var(--text-tertiary)', padding: 1 }}
                  >
                    {layer.visible ? <Eye size={11} /> : <EyeOff size={11} />}
                  </button>
                  <button
                    title={layer.locked ? '解锁' : '锁定位置与时间'}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleLayerLocked(layer.id, !layer.locked);
                    }}
                    style={{ color: layer.locked ? 'var(--warning)' : 'var(--text-tertiary)', padding: 1 }}
                  >
                    {layer.locked ? <Lock size={10} /> : <Unlock size={10} />}
                  </button>
                  <button
                    title="删除此层"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteLayer(layer.id);
                    }}
                    style={{ color: 'var(--text-tertiary)', padding: 1 }}
                  >
                    <Trash2 size={10} />
                  </button>
                </div>
              </div>
            );
          })}

          {/* Main Video Track Header */}
          <div
            style={{
              height: 38,
              padding: '0 8px',
              borderBottom: '1px solid var(--border)',
              background: 'var(--card)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: 11.5,
              fontWeight: 600
            }}
          >
            <span>主视频轨</span>
            <span style={{ fontSize: 10.5, fontWeight: 400, color: 'var(--text-tertiary)' }}>
              {baseItem ? `${segments.length} 段` : '无视频'}
            </span>
          </div>

          {/* Independent Audio Track Header */}
          <div
            style={{
              height: 30,
              padding: '0 8px',
              borderBottom: '1px solid var(--border)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: 11,
              color: 'var(--text-secondary)'
            }}
          >
            <span>独立音效轨 ({audioLayers.length})</span>
            {smartDucking && (
              <span style={{ fontSize: 9.5, color: 'var(--accent)' }}>闪避开</span>
            )}
          </div>
        </div>

        {/* Right Horizontally Scrollable Lanes */}
        <div
          onDragOver={(e) => {
            const isEffectDrag =
              Boolean(draggingEffect) || e.dataTransfer.types.includes(EFFECTS_DRAG_MIME);
            if (!isEffectDrag) return;
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.dropEffect = 'copy';
            const el = lanesRef.current;
            if (!el) return;
            const rect = el.getBoundingClientRect();
            const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
            const snapped = snapTime(Number((pct * totalDuration).toFixed(2)));
            setTimelineDropTime(Math.max(0, Math.min(totalDuration, snapped)));
          }}
          onDragLeave={(e) => {
            if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
            setTimelineDropTime(null);
          }}
          onDrop={(e) => {
            let payload: EffectsDragPayload | null = draggingEffect;
            if (!payload) {
              const raw = e.dataTransfer.getData(EFFECTS_DRAG_MIME);
              if (raw) {
                try {
                  payload = JSON.parse(raw) as EffectsDragPayload;
                } catch {
                  payload = null;
                }
              }
            }
            if (!payload) return;
            e.preventDefault();
            e.stopPropagation();
            let dropT = timelineDropTime ?? playhead;
            const el = lanesRef.current;
            if (el) {
              const rect = el.getBoundingClientRect();
              const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
              dropT = Math.max(0, Math.min(totalDuration, snapTime(Number((pct * totalDuration).toFixed(2)))));
            }
            setTimelineDropTime(null);
            onDropEffectOnTimeline(payload, dropT);
          }}
          style={{
            flex: 1,
            minWidth: 0,
            overflowX: 'auto',
            position: 'relative',
            outline:
              timelineDropTime != null
                ? '2px dashed var(--accent)'
                : draggingEffect
                  ? '1px dashed color-mix(in srgb, var(--accent) 45%, transparent)'
                  : 'none',
            outlineOffset: -2
          }}
        >
          <div
            ref={lanesRef}
            style={{
              width: `${Math.round(zoom * 100)}%`,
              minWidth: '100%',
              position: 'relative',
              background: 'var(--window-bg)'
            }}
          >
            {/* Time Ruler */}
            <div
              onMouseDown={handleRulerMouseDown}
              style={{
                height: 24,
                borderBottom: '1px solid var(--border)',
                background: 'var(--surface)',
                position: 'relative',
                cursor: 'ew-resize'
              }}
            >
              {rulerTicks.map((tk, i) => (
                <div
                  key={i}
                  style={{
                    position: 'absolute',
                    left: `${Math.min(97, tk.pct)}%`,
                    top: 0,
                    bottom: 0,
                    borderLeft: '1px solid var(--border)',
                    paddingLeft: 4,
                    display: 'flex',
                    alignItems: 'center',
                    fontSize: 10,
                    color: 'var(--text-tertiary)',
                    pointerEvents: 'none'
                  }}
                  className="mono"
                >
                  {clock(tk.time)}
                </div>
              ))}
            </div>

            {/* Visual Effect Layer Lanes */}
            {visualLayersDesc.map((layer) => {
              const color = layerAccentColor(layer);
              const rng = baseItem
                ? resolveLayerTimeRange(layer, baseItem)
                : { start: layer.startOffset, end: layer.startOffset + layer.duration, duration: layer.duration, clipped: false, outOfBounds: false, boundSlotName: null };
              const leftPct = (rng.start / Math.max(0.1, totalDuration)) * 100;
              const widthPct = rng.outOfBounds
                ? 0
                : Math.max(2.5, (rng.duration / Math.max(0.1, totalDuration)) * 100);
              const isSel = selectedLayerID === layer.id;

              const timingTag =
                layer.timingMode === 'fullDuration'
                  ? '全片常驻'
                  : layer.timingMode === 'fromEnd'
                    ? `距尾 ${layer.startOffset.toFixed(1)}s`
                    : layer.timingMode === 'percent'
                      ? `${Math.round(layer.startOffset)}% 处`
                      : `${rng.start.toFixed(1)}-${rng.end.toFixed(1)}s`;

              return (
                <div
                  key={layer.id}
                  style={{
                    height: 30,
                    borderBottom: '1px solid var(--border)',
                    position: 'relative'
                  }}
                >
                  {rng.outOfBounds ? (
                    <div
                      onClick={() => onSelectLayer(layer.id)}
                      style={{
                        position: 'absolute',
                        right: 6,
                        top: 5,
                        fontSize: 10,
                        color: 'var(--danger)',
                        cursor: 'pointer'
                      }}
                    >
                      超出本视频时长（未触发）
                    </div>
                  ) : (
                    <div
                      onMouseDown={(e) => startClipDrag(e, layer, 'move')}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        onSelectLayer(layer.id);
                        setLayerContextMenu({ x: e.clientX, y: e.clientY, layerID: layer.id });
                      }}
                      style={{
                        position: 'absolute',
                        left: `${leftPct}%`,
                        width: `${widthPct}%`,
                        top: 3,
                        bottom: 3,
                        borderRadius: 5,
                        background: `color-mix(in srgb, ${color} 24%, var(--card))`,
                        border: isSel ? '1.5px solid var(--accent)' : `1px solid ${color}`,
                        opacity: layer.visible ? 1 : 0.4,
                        padding: '0 10px 0 10px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 6,
                        overflow: 'hidden',
                        cursor: layer.locked || layer.timingMode === 'fullDuration' ? 'pointer' : 'grab'
                      }}
                    >
                      {/* Left edge trim handle */}
                      {!layer.locked && (
                        <div
                          onMouseDown={(e) => startClipDrag(e, layer, 'resizeLeft')}
                          title="拖动左边缘调整入画时刻与持续时长"
                          style={{
                            position: 'absolute',
                            left: 0,
                            top: 0,
                            bottom: 0,
                            width: 7,
                            cursor: 'ew-resize',
                            background: isSel ? 'var(--accent)' : 'transparent',
                            opacity: 0.7,
                            zIndex: 2
                          }}
                        />
                      )}

                      <span className="truncate" style={{ fontSize: 10.5, fontWeight: 500, position: 'relative', zIndex: 1 }}>
                        {layer.name}
                        {rng.boundSlotName ? ` · [${rng.boundSlotName}]` : ''}
                      </span>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0, position: 'relative', zIndex: 1 }}>
                        {((layer.enterAnim && layer.enterAnim !== 'none') ||
                          (layer.exitAnim && layer.exitAnim !== 'none')) && (
                          <span
                            style={{
                              fontSize: 8.5,
                              fontWeight: 600,
                              padding: '0 3px',
                              borderRadius: 3,
                              background: 'rgba(168, 85, 247, 0.25)',
                              color: '#D8B4FE'
                            }}
                          >
                            动效
                          </span>
                        )}
                        {isLayerSpeedAdjustable(layer) &&
                          Math.abs(normalizePlaybackRate(layer.playbackRate) - 1) > 0.005 && (
                            <span
                              className="mono"
                              style={{
                                fontSize: 9,
                                fontWeight: 700,
                                padding: '0 4px',
                                borderRadius: 3,
                                background: 'color-mix(in srgb, var(--accent) 22%, transparent)',
                                color: 'var(--accent)'
                              }}
                            >
                              {formatPlaybackRate(layer.playbackRate)}
                            </span>
                          )}
                        <span className="mono" style={{ fontSize: 9.5, color: 'var(--text-secondary)' }}>
                          {timingTag}
                        </span>
                      </span>

                      {/* Keyframe diamond markers */}
                      {layer.keyframes &&
                        layer.keyframes.length > 0 &&
                        sortLayerKeyframes(layer.keyframes).map((kf) => {
                          const kfPct = Math.max(
                            2,
                            Math.min(98, (kf.time / Math.max(0.1, rng.duration)) * 100)
                          );
                          return (
                            <button
                              key={kf.id}
                              type="button"
                              title={`关键帧 @ ${clock(rng.start + kf.time)}（点击跳转）`}
                              onMouseDown={(ev) => {
                                ev.stopPropagation();
                              }}
                              onClick={(ev) => {
                                ev.stopPropagation();
                                onSelectLayer(layer.id);
                                onSeek(Number((rng.start + kf.time).toFixed(2)));
                              }}
                              style={{
                                position: 'absolute',
                                left: `${kfPct}%`,
                                bottom: 2,
                                width: 7,
                                height: 7,
                                transform: 'translateX(-50%) rotate(45deg)',
                                background: '#FBBF24',
                                border: '1px solid #0B1220',
                                borderRadius: 1,
                                zIndex: 3,
                                padding: 0
                              }}
                            />
                          );
                        })}

                      {/* Right edge resize handle */}
                      {!layer.locked && (
                        <div
                          onMouseDown={(e) => startClipDrag(e, layer, 'resizeRight')}
                          title="拖动右边缘调整持续时长"
                          style={{
                            position: 'absolute',
                            right: 0,
                            top: 0,
                            bottom: 0,
                            width: 7,
                            cursor: 'ew-resize',
                            background: isSel ? 'var(--accent)' : 'transparent',
                            opacity: 0.7,
                            zIndex: 2
                          }}
                        />
                      )}
                    </div>
                  )}
                </div>
              );
            })}

            {/* Main Video Track Lane */}
            <div
              style={{
                height: 38,
                borderBottom: '1px solid var(--border)',
                background: 'color-mix(in srgb, var(--surface) 60%, transparent)',
                position: 'relative'
              }}
            >
              {/* Stitch Slot Boundary Markers */}
              {baseItem?.slotSpans &&
                baseItem.slotSpans.map((sp) => {
                  const lp = (sp.start / Math.max(0.1, totalDuration)) * 100;
                  const wp = ((sp.end - sp.start) / Math.max(0.1, totalDuration)) * 100;
                  return (
                    <div
                      key={sp.id + sp.start}
                      title={`槽位：${sp.name} (${clock(sp.start)} ~ ${clock(sp.end)})`}
                      style={{
                        position: 'absolute',
                        left: `${lp}%`,
                        width: `${wp}%`,
                        top: 0,
                        height: 6,
                        background: 'color-mix(in srgb, var(--accent) 45%, transparent)',
                        borderLeft: '1px solid var(--accent)',
                        borderRight: '1px solid var(--accent)',
                        zIndex: 2,
                        pointerEvents: 'none'
                      }}
                    />
                  );
                })}

              {baseItem &&
                (() => {
                  let acc = 0;
                  const rawDur = Math.max(0.1, baseItem.duration);
                  return segments.map((seg, idx) => {
                    const segRate = normalizePlaybackRate(seg.playbackRate);
                    const effLen = segmentEffectiveDuration(seg);
                    const lp = (acc / Math.max(0.1, totalDuration)) * 100;
                    const wp = (effLen / Math.max(0.1, totalDuration)) * 100;
                    acc += effLen;
                    const isSel = idx === selectedSegmentIdx;

                    // Slice real base video waveform peaks matching this segment's [start, end]
                    const segPeaks =
                      baseWaveform.length > 0
                        ? baseWaveform.slice(
                            Math.max(0, Math.floor((seg.start / rawDur) * baseWaveform.length)),
                            Math.max(
                              Math.floor((seg.start / rawDur) * baseWaveform.length) + 1,
                              Math.min(
                                baseWaveform.length,
                                Math.ceil((seg.end / rawDur) * baseWaveform.length)
                              )
                            )
                          )
                        : [];

                    const startSegTrim = (
                      ev: React.MouseEvent,
                      edge: 'left' | 'right'
                    ) => {
                      ev.stopPropagation();
                      ev.preventDefault();
                      const el = lanesRef.current;
                      if (!el || !baseItem) return;
                      const rect = el.getBoundingClientRect();
                      const startX = ev.clientX;
                      const origS = seg.start;
                      const origE = seg.end;
                      let nextS = origS;
                      let nextE = origE;
                      const onMove = (mv: MouseEvent) => {
                        const dt =
                          ((mv.clientX - startX) / Math.max(1, rect.width)) *
                          totalDuration *
                          segRate;
                        if (edge === 'left') {
                          nextS = Number(Math.max(0, Math.min(origE - 0.25, origS + dt)).toFixed(2));
                        } else {
                          nextE = Number(
                            Math.max(origS + 0.25, Math.min(baseItem.duration, origE + dt)).toFixed(2)
                          );
                        }
                      };
                      const onUp = () => {
                        window.removeEventListener('mousemove', onMove);
                        window.removeEventListener('mouseup', onUp);
                        if (Math.abs(nextS - origS) > 0.04 || Math.abs(nextE - origE) > 0.04) {
                          onTrimMainSegment(idx, nextS, nextE);
                        }
                      };
                      window.addEventListener('mousemove', onMove);
                      window.addEventListener('mouseup', onUp);
                    };

                    return (
                      <div
                        key={seg.id}
                        onClick={() => onSelectSegment(idx)}
                        style={{
                          position: 'absolute',
                          left: `${lp}%`,
                          width: `calc(${wp}% - 2px)`,
                          top: 6,
                          bottom: 4,
                          borderRadius: 5,
                          padding: '0 10px',
                          background: isSel
                            ? 'color-mix(in srgb, var(--accent) 20%, var(--card))'
                            : 'var(--card)',
                          border: isSel ? '1.5px solid var(--accent)' : '1px solid var(--border)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                          cursor: 'pointer',
                          overflow: 'hidden'
                        }}
                      >
                        <WaveformStrip
                          peaks={segPeaks}
                          color={seg.muted ? 'var(--text-tertiary)' : 'var(--accent)'}
                          opacity={seg.muted ? 0.14 : 0.3}
                        />
                        <div
                          onMouseDown={(ev) => startSegTrim(ev, 'left')}
                          title="拖动左边缘掐头裁剪"
                          style={{
                            position: 'absolute',
                            left: 0,
                            top: 0,
                            bottom: 0,
                            width: 7,
                            cursor: 'ew-resize',
                            background: isSel ? 'var(--accent)' : 'transparent',
                            opacity: 0.65,
                            zIndex: 2
                          }}
                        />
                        <span className="truncate" style={{ fontSize: 11, fontWeight: 500, position: 'relative', zIndex: 1 }}>
                          段 {idx + 1}（{clock(seg.start)}~{clock(seg.end)}）
                          {seg.muted ? ' [静音]' : ''}
                        </span>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0, position: 'relative', zIndex: 1 }}>
                          {Math.abs(segRate - 1) > 0.005 && (
                            <span
                              className="mono"
                              style={{
                                fontSize: 9.5,
                                fontWeight: 700,
                                padding: '0 4px',
                                borderRadius: 3,
                                background: 'color-mix(in srgb, var(--accent) 24%, transparent)',
                                color: 'var(--accent)'
                              }}
                            >
                              {formatPlaybackRate(segRate)}
                            </span>
                          )}
                          <span className="mono" style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>
                            {effLen.toFixed(1)}s
                          </span>
                        </span>
                        <div
                          onMouseDown={(ev) => startSegTrim(ev, 'right')}
                          title="拖动右边缘去尾裁剪"
                          style={{
                            position: 'absolute',
                            right: 0,
                            top: 0,
                            bottom: 0,
                            width: 7,
                            cursor: 'ew-resize',
                            background: isSel ? 'var(--accent)' : 'transparent',
                            opacity: 0.65,
                            zIndex: 2
                          }}
                        />
                      </div>
                    );
                  });
                })()}
            </div>

            {/* Independent Audio / SFX Track Lane */}
            <div
              style={{
                height: 30,
                borderBottom: '1px solid var(--border)',
                position: 'relative'
              }}
            >
              {audioLayers.map((aLayer) => {
                const rng = baseItem
                  ? resolveLayerTimeRange(aLayer, baseItem)
                  : { start: aLayer.startOffset, end: aLayer.startOffset + aLayer.duration, duration: aLayer.duration, outOfBounds: false };
                if (rng.outOfBounds) return null;
                const lp = (rng.start / Math.max(0.1, totalDuration)) * 100;
                const wp = Math.max(3, (rng.duration / Math.max(0.1, totalDuration)) * 100);
                const isSel = selectedLayerID === aLayer.id;
                const audioRate = normalizePlaybackRate(aLayer.playbackRate);
                const wfKey =
                  aLayer.audioPath?.trim() ||
                  `builtin:${aLayer.builtinSoundPack ?? '清脆金币收银风'}:${aLayer.builtinSFXSlot ?? '到账提示音'}`;
                const sfxPeaks = audioWaveforms[wfKey] ?? [];
                return (
                  <div
                    key={aLayer.id}
                    onMouseDown={(e) => startClipDrag(e, aLayer, 'move')}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      onSelectLayer(aLayer.id);
                      setLayerContextMenu({ x: e.clientX, y: e.clientY, layerID: aLayer.id });
                    }}
                    style={{
                      position: 'absolute',
                      left: `${lp}%`,
                      width: `${wp}%`,
                      top: 3,
                      bottom: 3,
                      borderRadius: 5,
                      padding: '0 8px 0 9px',
                      background: 'color-mix(in srgb, #EC4899 22%, var(--card))',
                      border: isSel ? '1.5px solid var(--accent)' : '1px solid #EC4899',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 4,
                      cursor: 'grab',
                      overflow: 'hidden'
                    }}
                  >
                    <WaveformStrip peaks={sfxPeaks} color="#F472B6" opacity={0.34} />
                    {!aLayer.locked && (
                      <div
                        onMouseDown={(e) => startClipDrag(e, aLayer, 'resizeLeft')}
                        title="拖动左边缘调整入画时刻与持续时长"
                        style={{
                          position: 'absolute',
                          left: 0,
                          top: 0,
                          bottom: 0,
                          width: 6,
                          cursor: 'ew-resize',
                          background: isSel ? 'var(--accent)' : 'transparent',
                          opacity: 0.7,
                          zIndex: 2
                        }}
                      />
                    )}
                    <span className="truncate" style={{ fontSize: 10.5, fontWeight: 500, position: 'relative', zIndex: 1 }}>
                      {aLayer.name}
                    </span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, flexShrink: 0, position: 'relative', zIndex: 1 }}>
                      {Math.abs(audioRate - 1) > 0.005 && (
                        <span
                          className="mono"
                          style={{
                            fontSize: 9,
                            fontWeight: 700,
                            padding: '0 3px',
                            borderRadius: 3,
                            background: 'color-mix(in srgb, var(--accent) 22%, transparent)',
                            color: 'var(--accent)'
                          }}
                        >
                          {formatPlaybackRate(audioRate)}
                        </span>
                      )}
                      <button
                        title={`复制此音效（${shortcutPrefix}C）`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onCopyLayer(aLayer.id);
                        }}
                        style={{ color: 'var(--text-secondary)', flexShrink: 0 }}
                      >
                        <Copy size={9.5} />
                      </button>
                      <button
                        title="删除此音效"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteLayer(aLayer.id);
                        }}
                        style={{ color: 'var(--text-secondary)', flexShrink: 0 }}
                      >
                        <Trash2 size={10} />
                      </button>
                    </span>
                    <div
                      onMouseDown={(e) => startClipDrag(e, aLayer, 'resizeRight')}
                      title="拖动右边缘调整持续时长"
                      style={{
                        position: 'absolute',
                        right: 0,
                        top: 0,
                        bottom: 0,
                        width: 6,
                        cursor: 'ew-resize',
                        zIndex: 2
                      }}
                    />
                  </div>
                );
              })}
            </div>

            {/* Drag-and-Drop Vertical Time Insertion Indicator */}
            {timelineDropTime != null && (
              <div
                style={{
                  position: 'absolute',
                  left: `${Math.max(0, Math.min(100, (timelineDropTime / Math.max(0.1, totalDuration)) * 100))}%`,
                  top: 0,
                  bottom: 0,
                  width: 2,
                  background: 'var(--accent)',
                  pointerEvents: 'none',
                  zIndex: 12
                }}
              >
                <div
                  style={{
                    position: 'absolute',
                    top: 2,
                    left: 6,
                    background: 'var(--accent)',
                    color: 'var(--accent-contrast)',
                    fontSize: 10,
                    fontWeight: 700,
                    padding: '1px 6px',
                    borderRadius: 999,
                    whiteSpace: 'nowrap',
                    boxShadow: '0 2px 8px rgba(0,0,0,0.35)'
                  }}
                >
                  松手落在 {clock(timelineDropTime)} · {draggingEffect?.label ?? '特效'}
                </div>
              </div>
            )}

            {/* Playhead Needle */}
            <div
              style={{
                position: 'absolute',
                left: `${playheadPct}%`,
                top: 0,
                bottom: 0,
                width: 1.5,
                background: 'var(--danger)',
                pointerEvents: 'none',
                zIndex: 10
              }}
            >
              <div
                style={{
                  width: 9,
                  height: 8,
                  marginLeft: -4,
                  background: 'var(--danger)',
                  borderRadius: '0 0 3px 3px'
                }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Track / Clip Context Menu */}
      {layerContextMenu &&
        (() => {
          const ctxLayer = visibleOnThisVideo.find((l) => l.id === layerContextMenu.layerID);
          if (!ctxLayer) return null;
          const menuX = Math.min(
            layerContextMenu.x,
            (typeof window !== 'undefined' ? window.innerWidth : 1280) - 196
          );
          const menuY = Math.min(
            layerContextMenu.y,
            (typeof window !== 'undefined' ? window.innerHeight : 800) - 210
          );
          const menuBtnStyle: React.CSSProperties = {
            width: '100%',
            padding: '5px 10px',
            borderRadius: 5,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            fontSize: 11.5,
            color: 'var(--text-primary)',
            textAlign: 'left'
          };
          return (
            <div
              onMouseDown={(e) => e.stopPropagation()}
              style={{
                position: 'fixed',
                left: Math.max(8, menuX),
                top: Math.max(8, menuY),
                zIndex: 1800,
                width: 188,
                padding: 5,
                borderRadius: 8,
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                boxShadow: '0 10px 28px rgba(0,0,0,0.45)',
                display: 'flex',
                flexDirection: 'column',
                gap: 2
              }}
            >
              <div
                className="truncate"
                style={{
                  padding: '3px 8px 5px',
                  fontSize: 10.5,
                  color: 'var(--text-tertiary)',
                  borderBottom: '1px solid var(--border)',
                  marginBottom: 2
                }}
              >
                {ctxLayer.name}
              </div>
              <button
                className="dc-btn dc-btn-xs"
                style={menuBtnStyle}
                onClick={() => {
                  onCopyLayer(ctxLayer.id);
                  setLayerContextMenu(null);
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Copy size={11} />
                  复制此轨道
                </span>
                <span style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>{shortcutPrefix}C</span>
              </button>
              <button
                className="dc-btn dc-btn-xs"
                disabled={!copiedLayerName}
                style={{
                  ...menuBtnStyle,
                  opacity: copiedLayerName ? 1 : 0.45
                }}
                onClick={() => {
                  onPasteLayer();
                  setLayerContextMenu(null);
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <ClipboardPaste size={11} />
                  粘贴到播放头
                </span>
                <span style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>{shortcutPrefix}V</span>
              </button>
              <button
                className="dc-btn dc-btn-xs"
                style={menuBtnStyle}
                onClick={() => {
                  onDuplicateLayer(ctxLayer.id);
                  setLayerContextMenu(null);
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <CopyPlus size={11} />
                  创建原位副本
                </span>
                <span style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>{shortcutPrefix}D</span>
              </button>
              <button
                className="dc-btn dc-btn-xs"
                disabled={!baseItem || ctxLayer.locked}
                style={{
                  ...menuBtnStyle,
                  opacity: baseItem && !ctxLayer.locked ? 1 : 0.45
                }}
                onClick={() => {
                  onSplitLayer(ctxLayer.id);
                  setLayerContextMenu(null);
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Scissors size={11} />
                  在播放头处分割
                </span>
                <span style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>S</span>
              </button>
              <button
                className="dc-btn dc-btn-xs"
                style={menuBtnStyle}
                onClick={() => {
                  onToggleLayerLocked(ctxLayer.id, !ctxLayer.locked);
                  setLayerContextMenu(null);
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  {ctxLayer.locked ? <Unlock size={11} /> : <Lock size={11} />}
                  {ctxLayer.locked ? '解锁轨道' : '锁定轨道'}
                </span>
              </button>
              <button
                className="dc-btn dc-btn-xs dc-btn-danger"
                style={{ ...menuBtnStyle, color: 'var(--danger)' }}
                onClick={() => {
                  onDeleteLayer(ctxLayer.id);
                  setLayerContextMenu(null);
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Trash2 size={11} />
                  删除轨道
                </span>
              </button>
            </div>
          );
        })()}
    </div>
  );
};
