import React, { useEffect, useState } from 'react';
import { AlignStartVertical, Eye, EyeOff, Flag, Trash2, X } from 'lucide-react';
import type { EffectsTimelineMarker, VideoFilmstripInfo } from '@shared/types';
import { clock } from '@shared/theme';
import { subscribeRendererMediaCacheCleared } from './MediaCover';

const MAX_FILMSTRIP_CACHE = 80;
const filmstripCache = new Map<string, VideoFilmstripInfo | null>();
const filmstripPending = new Map<string, Promise<VideoFilmstripInfo | null>>();

function setFilmstripCacheEntry(key: string, value: VideoFilmstripInfo | null): void {
  if (filmstripCache.has(key)) {
    filmstripCache.delete(key);
  } else if (filmstripCache.size >= MAX_FILMSTRIP_CACHE) {
    const oldest = filmstripCache.keys().next().value;
    if (oldest !== undefined) filmstripCache.delete(oldest);
  }
  filmstripCache.set(key, value);
}

export function useVideoFilmstrip(filePath: string | null | undefined, frameCount = 36): VideoFilmstripInfo | null {
  const key = filePath ? `${filePath}::${frameCount}` : '';
  const [cacheEpoch, setCacheEpoch] = useState(0);
  const [info, setInfo] = useState<VideoFilmstripInfo | null>(() =>
    key && filmstripCache.has(key) ? (filmstripCache.get(key) ?? null) : null
  );

  useEffect(() => {
    return subscribeRendererMediaCacheCleared(() => {
      filmstripCache.clear();
      filmstripPending.clear();
      setInfo(null);
      setCacheEpoch((n) => n + 1);
    });
  }, []);

  useEffect(() => {
    if (!filePath || !key) {
      setInfo(null);
      return;
    }
    if (filmstripCache.has(key)) {
      const hit = filmstripCache.get(key) ?? null;
      // True LRU recency refresh on cache hit (BUG-057)
      filmstripCache.delete(key);
      filmstripCache.set(key, hit);
      setInfo(hit);
      return;
    }
    let cancelled = false;
    let promise = filmstripPending.get(key);
    if (!promise) {
      promise = window.dramacut
        .getVideoFilmstrip(filePath, frameCount)
        .then((res) => {
          if (res) setFilmstripCacheEntry(key, res);
          return res;
        })
        .catch(() => null)
        .finally(() => {
          filmstripPending.delete(key);
        });
      filmstripPending.set(key, promise);
    }
    void promise.then((res) => {
      if (!cancelled) setInfo(res);
    });
    return () => {
      cancelled = true;
    };
  }, [filePath, frameCount, key, cacheEpoch]);

  return info;
}

export const SegmentFilmstripBackdrop: React.FC<{
  filmstrip: VideoFilmstripInfo | null;
  segStart: number;
  segEnd: number;
  rawDuration: number;
  segmentWidthPx: number;
  stripHeightPx: number;
  viewportLeftInSegmentPx?: number;
  viewportWidthPx?: number;
  muted?: boolean;
}> = ({
  filmstrip,
  segStart,
  segEnd,
  rawDuration,
  segmentWidthPx,
  stripHeightPx,
  viewportLeftInSegmentPx,
  viewportWidthPx,
  muted = false
}) => {
  if (!filmstrip || !filmstrip.spriteUrl || filmstrip.frameCount <= 0) {
    return (
      <div
        style={{
          position: 'absolute',
          inset: 0,
          pointerEvents: 'none',
          backgroundColor: '#11161F',
          backgroundImage:
            'repeating-linear-gradient(90deg, transparent 0px, transparent 35px, rgba(255, 255, 255, 0.05) 35px, rgba(255, 255, 255, 0.05) 36px)',
          zIndex: 0
        }}
      />
    );
  }

  const safeRawDur = Math.max(0.1, rawDuration || filmstrip.duration || 1);
  const segSpan = Math.max(0.05, segEnd - segStart);
  const N = filmstrip.frameCount;
  const frameAspect =
    filmstrip.frameWidth > 0 && filmstrip.frameHeight > 0
      ? filmstrip.frameWidth / filmstrip.frameHeight
      : 2 / 3;
  const safeStripH = Math.max(24, stripHeightPx);
  const tileW = Math.max(18, Math.round(safeStripH * frameAspect));
  const safeSegW = Math.max(1, segmentWidthPx);
  const totalTiles = Math.max(1, Math.ceil(safeSegW / tileW));

  const overscanPx = 400;
  let firstIdx = 0;
  let lastIdx = totalTiles - 1;
  if (viewportLeftInSegmentPx != null && viewportWidthPx != null) {
    const visStartPx = Math.max(0, viewportLeftInSegmentPx - overscanPx);
    const visEndPx = Math.min(safeSegW, viewportLeftInSegmentPx + viewportWidthPx + overscanPx);
    if (visEndPx <= 0 || visStartPx >= safeSegW) {
      return (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            backgroundColor: '#0D1117',
            pointerEvents: 'none',
            zIndex: 0
          }}
        />
      );
    }
    firstIdx = Math.max(0, Math.floor(visStartPx / tileW));
    lastIdx = Math.min(totalTiles - 1, Math.ceil(visEndPx / tileW));
  }

  const tileCount = Math.max(0, lastIdx - firstIdx + 1);

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        overflow: 'hidden',
        pointerEvents: 'none',
        backgroundColor: '#0D1117',
        opacity: muted ? 0.92 : 1,
        zIndex: 0
      }}
    >
      {Array.from({ length: tileCount }, (_, offset) => {
        const idx = firstIdx + offset;
        const tileCenterPx = totalTiles === 1 ? safeSegW * 0.5 : Math.min(safeSegW, (idx + 0.5) * tileW);
        const fracInSeg = Math.max(0, Math.min(1, tileCenterPx / safeSegW));
        const sampleT = segStart + fracInSeg * segSpan;
        const ratio = Math.max(0, Math.min(0.9999, sampleT / safeRawDur));
        const frameIdx = Math.max(0, Math.min(N - 1, Math.floor(ratio * N)));
        const posX = N > 1 ? (frameIdx / (N - 1)) * 100 : 0;
        return (
          <div
            key={idx}
            style={{
              position: 'absolute',
              left: idx * tileW,
              top: 0,
              width: tileW,
              height: '100%',
              backgroundImage: `url("${filmstrip.spriteUrl}")`,
              backgroundSize: `${N * 100}% 100%`,
              backgroundPosition: `${posX}% 50%`,
              backgroundRepeat: 'no-repeat',
              boxShadow: idx < totalTiles - 1 ? 'inset -1px 0 0 rgba(0, 0, 0, 0.36)' : undefined
            }}
          />
        );
      })}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.08)',
          pointerEvents: 'none'
        }}
      />
    </div>
  );
};

export const MARKER_COLOR_SWATCHES = [
  '#F59E0B',
  '#EF4444',
  '#10B981',
  '#38BDF8',
  '#A855F7',
  '#EC4899'
] as const;

export const MarkerEditorPopover: React.FC<{
  marker: EffectsTimelineMarker;
  x: number;
  y: number;
  onSave: (patch: { label?: string; color?: string }) => void;
  onDelete: () => void;
  onClose: () => void;
}> = ({ marker, x, y, onSave, onDelete, onClose }) => {
  const [label, setLabel] = useState(marker.label);
  const [color, setColor] = useState(marker.color || '#F59E0B');

  return (
    <div
      className="dc-context-menu"
      style={{
        left: Math.max(8, Math.min(x, window.innerWidth - 245)),
        top: Math.max(8, Math.min(y, window.innerHeight - 170)),
        width: 235,
        padding: 10,
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        zIndex: 90
      }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <span style={{ fontSize: 11.5, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <Flag size={11} color={color} />
          标记点 · <span className="mono">{clock(marker.time)}</span>
        </span>
        <button onClick={onClose} style={{ color: 'var(--text-tertiary)' }}>
          <X size={12} />
        </button>
      </div>

      <input
        className="dc-input"
        style={{ fontSize: 11.5, padding: '4px 7px' }}
        value={label}
        autoFocus
        placeholder="输入标记说明（如：高潮反转 / 金币弹出）"
        onChange={(e) => setLabel(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            onSave({ label: label.trim() || '标记点', color });
            onClose();
          } else if (e.key === 'Escape') {
            onClose();
          }
        }}
      />

      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        {MARKER_COLOR_SWATCHES.map((sw) => (
          <button
            key={sw}
            type="button"
            onClick={() => setColor(sw)}
            style={{
              width: 16,
              height: 16,
              borderRadius: '50%',
              background: sw,
              border: color === sw ? '2px solid var(--text-primary)' : '1px solid var(--border)',
              boxShadow: color === sw ? `0 0 0 1.5px ${sw}` : undefined
            }}
          />
        ))}
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
        <button
          className="dc-btn dc-btn-xs dc-btn-danger"
          onClick={() => {
            onDelete();
            onClose();
          }}
        >
          <Trash2 size={10} />
          删除
        </button>
        <button
          className="dc-btn dc-btn-xs dc-btn-primary"
          onClick={() => {
            onSave({ label: label.trim() || '标记点', color });
            onClose();
          }}
        >
          保存
        </button>
      </div>
    </div>
  );
};

export const MultiSelectTimelineBar: React.FC<{
  count: number;
  anyVisible: boolean;
  onAlignToPlayhead: () => void;
  onToggleVisible: () => void;
  onBatchDelete: () => void;
  onClear: () => void;
}> = ({ count, anyVisible, onAlignToPlayhead, onToggleVisible, onBatchDelete, onClear }) => {
  if (count < 2) return null;
  return (
    <div
      onMouseDown={(e) => e.stopPropagation()}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        padding: '3px 10px',
        background: 'color-mix(in srgb, var(--accent) 14%, var(--surface))',
        borderBottom: '1px solid color-mix(in srgb, var(--accent) 38%, var(--border))',
        fontSize: 11,
        flexShrink: 0,
        flexWrap: 'wrap'
      }}
    >
      <strong style={{ color: 'var(--accent)', fontSize: 11 }}>
        已多选 {count} 个图层（可一起水平拖动）
      </strong>
      <button
        className="dc-btn dc-btn-xs"
        title="将所选图层保持相对位置整体对齐到当前播放头"
        onClick={onAlignToPlayhead}
      >
        <AlignStartVertical size={11} />
        对齐到播放头
      </button>
      <button
        className="dc-btn dc-btn-xs"
        title={anyVisible ? '批量隐藏所选图层' : '批量显示所选图层'}
        onClick={onToggleVisible}
      >
        {anyVisible ? <EyeOff size={11} /> : <Eye size={11} />}
        {anyVisible ? '批量隐藏' : '批量显示'}
      </button>
      <button
        className="dc-btn dc-btn-xs dc-btn-danger"
        title="批量删除所选未锁定图层（可撤销）"
        onClick={onBatchDelete}
      >
        <Trash2 size={11} />
        批量删除
      </button>
      <button
        className="dc-btn dc-btn-xs"
        style={{ marginLeft: 'auto' }}
        onClick={onClear}
      >
        <X size={10} />
        取消多选
      </button>
    </div>
  );
};
