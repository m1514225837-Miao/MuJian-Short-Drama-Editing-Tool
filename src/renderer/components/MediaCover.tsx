import React, { useEffect, useRef, useState } from 'react';
import { Film, Image as ImageIcon, Pause, Play, Volume2 } from 'lucide-react';
import type { LocalMediaFile, MediaAssetThumbMeta } from '@shared/types';
import { buildHighlightSegments } from '@shared/media-search';
import { clock, toMediaURL } from '@shared/theme';
import { clipThumbCache } from '../utils/clipThumbCache';

// ============================================================================
// Shared Renderer Thumbnail & Metadata Cache (MediaLibrary + EffectsWorkbench)
// ============================================================================

const MAX_THUMB_CACHE = 6000;
const MAX_FAILED_THUMB_KEYS = 2000;
const MAX_PROXY_CACHE = 500;
const thumbCache = new Map<string, MediaAssetThumbMeta>();
const thumbFailedKeys = new Set<string>();
const thumbInFlight = new Map<string, Promise<MediaAssetThumbMeta | null>>();
const playableProxyCache = new Map<string, string>();
const cacheListeners = new Set<() => void>();
const cacheResetListeners = new Set<() => void>();
let cacheGeneration = 0;
let notifyTimer: number | null = null;

function markThumbFailedKey(key: string): void {
  if (thumbFailedKeys.has(key)) return;
  if (thumbFailedKeys.size >= MAX_FAILED_THUMB_KEYS) {
    const oldest = thumbFailedKeys.values().next().value;
    if (oldest !== undefined) thumbFailedKeys.delete(oldest);
  }
  thumbFailedKeys.add(key);
}

function setThumbCacheEntry(key: string, meta: MediaAssetThumbMeta): void {
  if (thumbCache.has(key)) {
    thumbCache.delete(key);
  } else if (thumbCache.size >= MAX_THUMB_CACHE) {
    const oldest = thumbCache.keys().next().value;
    if (oldest !== undefined) thumbCache.delete(oldest);
  }
  thumbFailedKeys.delete(key);
  thumbCache.set(key, meta);
}

// Single shared IntersectionObserver across all MediaCover cards (avoids mounting 5,000 observers - BUG-049)
let sharedCoverObserver: IntersectionObserver | null = null;
const sharedCoverCallbacks = new WeakMap<Element, () => void>();

function observeCoverVisibility(el: Element, onVisible: () => void): () => void {
  if (typeof IntersectionObserver === 'undefined') {
    onVisible();
    return () => {};
  }
  if (!sharedCoverObserver) {
    sharedCoverObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const cb = sharedCoverCallbacks.get(entry.target);
          sharedCoverObserver?.unobserve(entry.target);
          sharedCoverCallbacks.delete(entry.target);
          cb?.();
        }
      },
      { rootMargin: '240px' }
    );
  }
  sharedCoverCallbacks.set(el, onVisible);
  sharedCoverObserver.observe(el);
  return () => {
    sharedCoverCallbacks.delete(el);
    sharedCoverObserver?.unobserve(el);
  };
}

function setProxyCacheEntry(key: string, proxyPath: string): void {
  if (playableProxyCache.has(key)) {
    playableProxyCache.delete(key);
  } else if (playableProxyCache.size >= MAX_PROXY_CACHE) {
    const oldest = playableProxyCache.keys().next().value;
    if (oldest !== undefined) playableProxyCache.delete(oldest);
  }
  playableProxyCache.set(key, proxyPath);
}

function touchThumbCache(key: string): MediaAssetThumbMeta | undefined {
  const existing = thumbCache.get(key);
  if (existing !== undefined) {
    // True LRU recency refresh on cache hit (BUG-057)
    thumbCache.delete(key);
    thumbCache.set(key, existing);
  }
  return existing;
}

function touchProxyCache(key: string): string | undefined {
  const existing = playableProxyCache.get(key);
  if (existing !== undefined) {
    playableProxyCache.delete(key);
    playableProxyCache.set(key, existing);
  }
  return existing;
}

export function subscribeRendererMediaCacheCleared(listener: () => void): () => void {
  cacheResetListeners.add(listener);
  return () => {
    cacheResetListeners.delete(listener);
  };
}

export function clearRendererMediaCaches(): void {
  cacheGeneration += 1;
  thumbCache.clear();
  thumbFailedKeys.clear();
  thumbInFlight.clear();
  playableProxyCache.clear();
  clipThumbCache.clear();
  if (notifyTimer !== null) {
    window.clearTimeout(notifyTimer);
    notifyTimer = null;
  }
  notifyThumbCacheImmediate();
  for (const fn of cacheResetListeners) fn();
}

export function mediaThumbCacheKey(
  file: Pick<LocalMediaFile, 'path' | 'fileSizeBytes' | 'modifiedAt'>
): string {
  return `${file.path}|${file.fileSizeBytes}|${Math.round(file.modifiedAt)}`;
}

export function getCachedMediaThumbMeta(
  file: Pick<LocalMediaFile, 'path' | 'fileSizeBytes' | 'modifiedAt'>
): MediaAssetThumbMeta | undefined {
  return touchThumbCache(mediaThumbCacheKey(file));
}

export function subscribeMediaThumbCache(listener: () => void): () => void {
  cacheListeners.add(listener);
  return () => {
    cacheListeners.delete(listener);
  };
}

function notifyThumbCacheImmediate(): void {
  for (const fn of cacheListeners) fn();
}

function notifyThumbCache(): void {
  if (notifyTimer !== null) return;
  notifyTimer = window.setTimeout(() => {
    notifyTimer = null;
    notifyThumbCacheImmediate();
  }, 250);
}

export async function loadMediaThumbMeta(
  file: Pick<LocalMediaFile, 'path' | 'fileSizeBytes' | 'modifiedAt'>
): Promise<MediaAssetThumbMeta | null> {
  const key = mediaThumbCacheKey(file);
  const existing = touchThumbCache(key);
  if (existing) return existing;
  if (thumbFailedKeys.has(key)) return null;

  const pending = thumbInFlight.get(key);
  if (pending) return await pending;

  const gen = cacheGeneration;
  const promise = window.dramacut
    .getMediaAssetThumbMeta(file.path)
    .then((meta) => {
      if (gen !== cacheGeneration) return null;
      if (meta) {
        setThumbCacheEntry(key, meta);
        notifyThumbCache();
      } else {
        markThumbFailedKey(key);
      }
      return meta;
    })
    .catch(() => {
      if (gen === cacheGeneration) markThumbFailedKey(key);
      return null;
    })
    .finally(() => {
      if (thumbInFlight.get(key) === promise) {
        thumbInFlight.delete(key);
      }
    });

  thumbInFlight.set(key, promise);
  return await promise;
}

export async function preloadMediaThumbMetaBatch(
  files: LocalMediaFile[],
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) return;
  const missing = files.filter((f) => {
    const k = mediaThumbCacheKey(f);
    return !thumbCache.has(k) && !thumbFailedKeys.has(k);
  });
  if (missing.length === 0) return;

  const gen = cacheGeneration;
  const chunkSize = 18;
  for (let i = 0; i < missing.length; i += chunkSize) {
    if (gen !== cacheGeneration || signal?.aborted) return;
    const slice = missing.slice(i, i + chunkSize);
    try {
      const batch = await window.dramacut.getMediaAssetThumbMetaBatch(slice.map((f) => f.path));
      if (gen !== cacheGeneration || signal?.aborted) return;
      let updated = false;
      for (const file of slice) {
        const meta = batch[file.path];
        if (meta) {
          setThumbCacheEntry(mediaThumbCacheKey(file), meta);
          updated = true;
        }
      }
      if (updated) notifyThumbCache();
    } catch {
      // non-fatal batch failure
    }
  }
}

export function useMediaThumbMeta(
  file: LocalMediaFile,
  enabled = true
): { meta: MediaAssetThumbMeta | null; failed: boolean } {
  const key = mediaThumbCacheKey(file);
  const [meta, setMeta] = useState<MediaAssetThumbMeta | null>(() => thumbCache.get(key) ?? null);
  const [failed, setFailed] = useState<boolean>(() => thumbFailedKeys.has(key));
  const [resetTick, setResetTick] = useState(0);
  const fileRef = useRef(file);
  fileRef.current = file;

  useEffect(() => subscribeRendererMediaCacheCleared(() => setResetTick((n) => n + 1)), []);

  useEffect(() => {
    const hit = touchThumbCache(key) ?? null;
    setMeta(hit);
    setFailed(thumbFailedKeys.has(key));
    if (!enabled || hit || thumbFailedKeys.has(key)) return;

    let cancelled = false;
    void loadMediaThumbMeta(fileRef.current).then((loaded) => {
      if (cancelled) return;
      if (loaded) {
        setMeta(loaded);
        setFailed(false);
      } else {
        setFailed(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [key, file.path, enabled, resetTick]);

  return { meta, failed };
}

// ============================================================================
// Highlighted Text Helper
// ============================================================================

export const HighlightedText: React.FC<{ text: string; query: string }> = ({ text, query }) => {
  if (!query.trim()) return <>{text}</>;
  const segments = buildHighlightSegments(text, query);
  return (
    <>
      {segments.map((seg, i) =>
        seg.hit ? (
          <mark key={i} className="dc-mark">
            {seg.text}
          </mark>
        ) : (
          <React.Fragment key={i}>{seg.text}</React.Fragment>
        )
      )}
    </>
  );
};

// ============================================================================
// Reusable Media Cover Component (Lazy Cache + Alpha Checkerboard + Hover Play)
// ============================================================================

let sharedAuditionAudio: HTMLAudioElement | null = null;
let sharedAuditionPath = '';
const audioStateListeners = new Set<() => void>();

function notifyAudioListeners(): void {
  for (const fn of audioStateListeners) fn();
}

function releaseAudioElement(audio: HTMLAudioElement | null): void {
  if (!audio) return;
  try {
    audio.onended = null;
    audio.onerror = null;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
  } catch {
    // ignore media release errors
  }
}

function toggleInlineAudioAudition(filePath: string): void {
  if (sharedAuditionAudio && sharedAuditionPath === filePath && !sharedAuditionAudio.paused) {
    releaseAudioElement(sharedAuditionAudio);
    sharedAuditionAudio = null;
    sharedAuditionPath = '';
    notifyAudioListeners();
    return;
  }
  if (sharedAuditionAudio) {
    releaseAudioElement(sharedAuditionAudio);
    sharedAuditionAudio = null;
  }
  const audio = new Audio(toMediaURL(filePath));
  audio.volume = 0.85;
  sharedAuditionAudio = audio;
  sharedAuditionPath = filePath;
  audio.onended = () => {
    if (sharedAuditionAudio === audio) {
      releaseAudioElement(audio);
      sharedAuditionAudio = null;
    }
    if (sharedAuditionPath === filePath) {
      sharedAuditionPath = '';
      notifyAudioListeners();
    }
  };
  audio.onerror = () => {
    if (sharedAuditionAudio === audio) {
      releaseAudioElement(audio);
      sharedAuditionAudio = null;
    }
    if (sharedAuditionPath === filePath) {
      sharedAuditionPath = '';
      notifyAudioListeners();
    }
  };
  notifyAudioListeners();
  void audio.play().catch(() => {
    if (sharedAuditionAudio === audio) {
      releaseAudioElement(audio);
      sharedAuditionAudio = null;
    }
    if (sharedAuditionPath === filePath) {
      sharedAuditionPath = '';
      notifyAudioListeners();
    }
  });
}

function formatCompactDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '';
  if (sec < 60) return `${sec.toFixed(sec < 10 ? 1 : 0)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export interface MediaCoverProps {
  file: LocalMediaFile;
  aspectRatio: '4 / 3' | '3 / 4' | '16 / 10' | '9 / 14' | '9 / 16';
  fit: 'contain' | 'cover';
  enableHoverPlay?: boolean;
  compact?: boolean;
  showDurationBadge?: boolean;
  hideFallbackLabel?: boolean;
  statusBadge?: { label: string; tone: 'success' | 'warning' } | null;
  topLeftSlot?: React.ReactNode;
  topRightSlot?: React.ReactNode;
  bottomActionSlot?: React.ReactNode;
}

export const MediaCover: React.FC<MediaCoverProps> = ({
  file,
  aspectRatio,
  fit,
  enableHoverPlay = true,
  compact = false,
  showDurationBadge = true,
  hideFallbackLabel = false,
  statusBadge = null,
  topLeftSlot,
  topRightSlot,
  bottomActionSlot
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const isHoveredRef = useRef(false);
  const mountedRef = useRef(true);
  const hoverSeqRef = useRef(0);

  const [inView, setInView] = useState(() => Boolean(getCachedMediaThumbMeta(file)));
  const [hoverPlaying, setHoverPlaying] = useState(false);
  const [videoSrc, setVideoSrc] = useState<string>('');
  const [videoReady, setVideoReady] = useState(false);
  const [videoFailed, setVideoFailed] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);
  const [playProgress, setPlayProgress] = useState(0);
  const [scrubTime, setScrubTime] = useState<number | null>(null);
  const [isAudioPlaying, setIsAudioPlaying] = useState(() => sharedAuditionPath === file.path);

  // Lazy load thumbnail only when near viewport via single shared IntersectionObserver (BUG-049)
  useEffect(() => {
    if (inView) return;
    const el = containerRef.current;
    if (!el) {
      setInView(true);
      return;
    }
    return observeCoverVisibility(el, () => setInView(true));
  }, [inView]);

  // Sync audio audition indicator across cards and stop orphan playback on last unmount
  useEffect(() => {
    if (file.kind !== 'audio') return;
    const sync = () => setIsAudioPlaying(sharedAuditionPath === file.path);
    audioStateListeners.add(sync);
    return () => {
      audioStateListeners.delete(sync);
      if (audioStateListeners.size === 0 && sharedAuditionAudio) {
        releaseAudioElement(sharedAuditionAudio);
        sharedAuditionAudio = null;
        sharedAuditionPath = '';
      }
    };
  }, [file.kind, file.path]);

  const { meta, failed: metaFailed } = useMediaThumbMeta(file, inView);

  useEffect(() => {
    setImgFailed(false);
  }, [file.path, meta?.thumbPath]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      isHoveredRef.current = false;
      hoverSeqRef.current += 1;
      if (hoverTimerRef.current !== null) {
        window.clearTimeout(hoverTimerRef.current);
      }
    };
  }, []);

  const isAlpha = Boolean(
    meta?.hasAlpha ||
      (file.kind === 'image' &&
        (file.fileExtension === 'png' ||
          file.fileExtension === 'webp' ||
          file.fileExtension === 'gif'))
  );

  const handleMouseEnter = () => {
    if (!enableHoverPlay || file.kind !== 'video') return;
    isHoveredRef.current = true;
    const seq = ++hoverSeqRef.current;
    if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);

    hoverTimerRef.current = window.setTimeout(() => {
      void (async () => {
        try {
          hoverTimerRef.current = null;
          if (!mountedRef.current || !isHoveredRef.current || hoverSeqRef.current !== seq) return;
          setVideoFailed(false);
          setVideoReady(false);
          let src = toMediaURL(file.path);
          const codec = (meta?.codecName ?? '').toLowerCase();
          const needsAlphaProxy =
            Boolean(meta?.hasAlpha) &&
            (file.fileExtension === 'mov' ||
              codec.includes('prores') ||
              codec.includes('qtrle') ||
              codec.includes('hevc'));

          if (needsAlphaProxy) {
            const proxyKey = mediaThumbCacheKey(file);
            const cachedProxy = touchProxyCache(proxyKey);
            if (cachedProxy) {
              src = toMediaURL(cachedProxy);
            } else {
              const gen = cacheGeneration;
              try {
                const proxyPath = await window.dramacut.resolvePlayableOverlayProxy(file.path, true);
                if (!mountedRef.current || !isHoveredRef.current || hoverSeqRef.current !== seq) return;
                if (proxyPath) {
                  if (gen === cacheGeneration) {
                    setProxyCacheEntry(proxyKey, proxyPath);
                  }
                  src = toMediaURL(proxyPath);
                }
              } catch {
                // fallback to direct url
              }
            }
          }
          if (!mountedRef.current || !isHoveredRef.current || hoverSeqRef.current !== seq) return;
          setVideoSrc(src);
          setHoverPlaying(true);
        } catch {
          // ignore unexpected hover preview failures
        }
      })();
    }, 300);
  };

  const handleMouseLeave = () => {
    isHoveredRef.current = false;
    hoverSeqRef.current += 1;
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setHoverPlaying(false);
    setVideoReady(false);
    setScrubTime(null);
    setPlayProgress(0);
  };

  const handleScrubMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const v = videoRef.current;
    const dur = (v && Number.isFinite(v.duration) && v.duration > 0 ? v.duration : meta?.duration) ?? 0;
    if (!v || dur <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const nextTime = ratio * dur;
    try {
      v.currentTime = nextTime;
    } catch {
      // ignore seek error before metadata
    }
    setPlayProgress(ratio);
    setScrubTime(nextTime);
  };

  const thumbUrl = meta?.thumbPath
    ? toMediaURL(meta.thumbPath)
    : file.kind === 'image' && file.fileExtension !== 'heic'
      ? toMediaURL(file.path)
      : '';

  const durationLabel =
    file.kind === 'image'
      ? meta && meta.width > 0
        ? `${meta.width}×${meta.height}`
        : file.fileExtension.toUpperCase()
      : meta && meta.duration > 0
        ? formatCompactDuration(meta.duration)
        : file.fileExtension.toUpperCase();

  return (
    <div
      ref={containerRef}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      className={isAlpha ? 'dc-checkerboard' : undefined}
      style={{
        position: 'relative',
        width: '100%',
        aspectRatio,
        overflow: 'hidden',
        backgroundColor: isAlpha ? undefined : 'var(--stage-bg)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        userSelect: 'none'
      }}
    >
      {/* AUDIO WAVEFORM COVER */}
      {file.kind === 'audio' ? (
        <div
          style={{
            width: '100%',
            height: '100%',
            background:
              'linear-gradient(135deg, rgba(236, 72, 153, 0.16) 0%, rgba(139, 92, 246, 0.14) 100%)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: compact ? 4 : 8,
            padding: compact ? '6px 8px' : '12px 14px'
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'flex-end',
              justifyContent: 'center',
              gap: compact ? 2 : 3,
              height: compact ? 30 : 48,
              width: '100%'
            }}
          >
            {(meta?.waveformPeaks ?? [0.25, 0.55, 0.85, 0.45, 0.92, 0.6, 0.35, 0.78, 0.5, 0.3, 0.7, 0.42, 0.65, 0.38, 0.52, 0.28]).slice(0, compact ? 18 : 30).map((pk, idx) => (
              <span
                key={idx}
                style={{
                  flex: 1,
                  maxWidth: compact ? 3 : 4,
                  height: `${Math.round(Math.max(0.14, pk) * 100)}%`,
                  borderRadius: 999,
                  background: isAudioPlaying ? 'var(--accent)' : '#F472B6',
                  opacity: isAudioPlaying ? 0.95 : 0.75,
                  transition: 'background 0.15s ease'
                }}
              />
            ))}
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              toggleInlineAudioAudition(file.path);
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: compact ? '2px 7px' : '3px 10px',
              borderRadius: 999,
              background: isAudioPlaying
                ? 'var(--accent)'
                : 'rgba(15, 23, 42, 0.72)',
              color: isAudioPlaying ? 'var(--accent-contrast)' : '#FFFFFF',
              fontSize: compact ? 9.5 : 10.5,
              fontWeight: 600,
              border: '1px solid rgba(255,255,255,0.16)'
            }}
          >
            {isAudioPlaying ? <Pause size={compact ? 9 : 10} /> : <Play size={compact ? 9 : 10} fill="currentColor" />}
            {isAudioPlaying ? '停止试听' : '试听音效'}
          </button>
        </div>
      ) : (
        <>
          {/* STATIC COVER IMAGE */}
          {thumbUrl && !imgFailed ? (
            <img
              src={thumbUrl}
              alt={file.fileName}
              draggable={false}
              onError={() => setImgFailed(true)}
              style={{
                width: '100%',
                height: '100%',
                objectFit: fit,
                display: 'block',
                opacity: hoverPlaying && videoReady && !videoFailed ? 0 : 1,
                transition: 'opacity 0.12s ease'
              }}
            />
          ) : (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 5,
                color: 'var(--text-tertiary)'
              }}
            >
              {file.kind === 'video' ? <Film size={hideFallbackLabel ? 14 : compact ? 18 : 24} /> : <ImageIcon size={hideFallbackLabel ? 14 : compact ? 18 : 24} />}
              {!hideFallbackLabel && (
                <span style={{ fontSize: 10 }}>
                  {inView && !metaFailed && !imgFailed ? '生成封面中…' : file.fileExtension.toUpperCase()}
                </span>
              )}
            </div>
          )}

          {/* HOVER VIDEO PREVIEW */}
          {hoverPlaying && !videoFailed && videoSrc && (
            <video
              ref={videoRef}
              src={videoSrc}
              muted
              loop
              autoPlay
              playsInline
              onLoadedData={() => setVideoReady(true)}
              onError={() => setVideoFailed(true)}
              onTimeUpdate={(e) => {
                const v = e.currentTarget;
                if (v.duration > 0 && scrubTime === null) {
                  setPlayProgress(v.currentTime / v.duration);
                }
              }}
              style={{
                position: 'absolute',
                inset: 0,
                width: '100%',
                height: '100%',
                objectFit: fit,
                opacity: videoReady ? 1 : 0,
                transition: 'opacity 0.14s ease',
                pointerEvents: 'none'
              }}
            />
          )}
        </>
      )}

      {/* TOP-LEFT PERSISTENT BADGES (Alpha / Status) */}
      <div
        style={{
          position: 'absolute',
          top: 5,
          left: topLeftSlot ? 28 : 6,
          display: 'flex',
          alignItems: 'center',
          gap: 4,
          pointerEvents: 'none',
          zIndex: 2
        }}
      >
        {isAlpha && file.kind !== 'audio' && (
          <span
            style={{
              fontSize: 9.5,
              fontWeight: 600,
              padding: '1px 5px',
              borderRadius: 4,
              background: 'rgba(13, 148, 136, 0.88)',
              color: '#FFFFFF'
            }}
          >
            透明
          </span>
        )}
        {statusBadge && (
          <span
            style={{
              fontSize: 9.5,
              fontWeight: 600,
              padding: '1px 5px',
              borderRadius: 4,
              background:
                statusBadge.tone === 'success'
                  ? 'rgba(18, 158, 89, 0.88)'
                  : 'rgba(217, 119, 6, 0.9)',
              color: '#FFFFFF'
            }}
          >
            {statusBadge.label}
          </span>
        )}
      </div>

      {/* BOTTOM-RIGHT DURATION / RESOLUTION BADGE */}
      {showDurationBadge && durationLabel && (
        <div
          className="mono"
          style={{
            position: 'absolute',
            bottom: hoverPlaying && videoReady ? 16 : 5,
            right: 6,
            fontSize: 10,
            padding: '1px 5px',
            borderRadius: 4,
            background: 'rgba(6, 8, 12, 0.76)',
            color: '#FFFFFF',
            pointerEvents: 'none',
            zIndex: 2,
            transition: 'bottom 0.12s ease'
          }}
        >
          {scrubTime !== null ? clock(scrubTime) : durationLabel}
        </div>
      )}

      {/* HOVER OVERLAY SLOTS (Checkbox, Big Preview, Quick Action) */}
      {(topLeftSlot || topRightSlot || bottomActionSlot) && (
        <div
          className="dc-card-hover-layer"
          style={{
            position: 'absolute',
            inset: 0,
            zIndex: 3,
            pointerEvents: 'none',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            padding: 5,
            background:
              'linear-gradient(180deg, rgba(0,0,0,0.42) 0%, transparent 38%, transparent 62%, rgba(0,0,0,0.68) 100%)'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
            <div style={{ pointerEvents: 'auto' }}>{topLeftSlot}</div>
            <div style={{ pointerEvents: 'auto' }}>{topRightSlot}</div>
          </div>
          {bottomActionSlot && (
            <div
              style={{
                pointerEvents: 'auto',
                marginBottom: hoverPlaying && videoReady ? 10 : 0
              }}
            >
              {bottomActionSlot}
            </div>
          )}
        </div>
      )}

      {/* HOVER SCRUB PROGRESS BAR (Video only) */}
      {hoverPlaying && videoReady && !videoFailed && file.kind === 'video' && (
        <div
          onClick={(e) => e.stopPropagation()}
          onMouseMove={handleScrubMove}
          onMouseLeave={() => setScrubTime(null)}
          title="左右划动预览进度"
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: 0,
            height: 14,
            padding: '7px 6px 3px',
            cursor: 'ew-resize',
            zIndex: 4,
            background: 'linear-gradient(180deg, transparent, rgba(0,0,0,0.65))'
          }}
        >
          <div
            style={{
              width: '100%',
              height: 3.5,
              borderRadius: 999,
              background: 'rgba(255, 255, 255, 0.28)',
              overflow: 'hidden'
            }}
          >
            <div
              style={{
                width: `${Math.max(2, Math.min(100, playProgress * 100))}%`,
                height: '100%',
                borderRadius: 999,
                background: 'var(--accent)'
              }}
            />
          </div>
        </div>
      )}

      {/* Audio top-left subtle indicator when playing */}
      {file.kind === 'audio' && isAudioPlaying && (
        <span
          style={{
            position: 'absolute',
            top: 5,
            right: 6,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 3,
            fontSize: 9.5,
            padding: '1px 5px',
            borderRadius: 4,
            background: 'var(--accent)',
            color: 'var(--accent-contrast)',
            fontWeight: 600,
            zIndex: 2
          }}
        >
          <Volume2 size={9} />
          播放中
        </span>
      )}
    </div>
  );
};
