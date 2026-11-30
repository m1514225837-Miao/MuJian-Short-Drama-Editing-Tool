import React, { useEffect, useMemo, useRef, useState } from 'react';
import { toMediaURL } from '@shared/theme';

export interface SequenceSegment {
  id: string;
  path: string;
  start: number;
  end: number;
  muted?: boolean;
  label?: string;
}

interface SequencePlayerProps {
  segments: SequenceSegment[];
  isPlaying: boolean;
  seekTime: number;
  seekToken: number;
  aspectBlurBackdrop?: boolean;
  emptyText?: string;
  onPlayheadUpdate: (globalTime: number, activeIndex: number) => void;
  onEnded: () => void;
  onRequestFallbackProxy?: () => Promise<string | null>;
  onVideoDimensions?: (width: number, height: number) => void;
}

interface SegmentTimelineMeta {
  seg: SequenceSegment;
  offset: number;
  duration: number;
}

export const SequencePlayer: React.FC<SequencePlayerProps> = ({
  segments,
  isPlaying,
  seekTime,
  seekToken,
  aspectBlurBackdrop = false,
  emptyText = '暂无可预览片段',
  onPlayheadUpdate,
  onEnded,
  onRequestFallbackProxy,
  onVideoDimensions
}) => {
  const videoARef = useRef<HTMLVideoElement>(null);
  const videoBRef = useRef<HTMLVideoElement>(null);

  const [activeSlot, setActiveSlot] = useState<0 | 1>(0);
  const [fallbackProxyPath, setFallbackProxyPath] = useState<string | null>(null);
  const [isGeneratingProxy, setIsGeneratingProxy] = useState(false);
  const [playbackError, setPlaybackError] = useState<string | null>(null);

  const activeIdxRef = useRef(0);
  const activeSlotRef = useRef<0 | 1>(0);
  const isPlayingRef = useRef(isPlaying);
  const slotUrlsRef = useRef<[string, string]>(['', '']);
  const slotErrorsRef = useRef<[boolean, boolean]>([false, false]);
  const proxyAttemptedRef = useRef(false);
  const proxyReqTokenRef = useRef(0);
  const isGeneratingProxyRef = useRef(false);
  const mountedRef = useRef(true);
  const segmentsKeyRef = useRef('');

  isPlayingRef.current = isPlaying;
  activeSlotRef.current = activeSlot;
  isGeneratingProxyRef.current = isGeneratingProxy;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      for (const el of [videoARef.current, videoBRef.current]) {
        if (!el) continue;
        el.onloadedmetadata = null;
        el.onerror = null;
        el.pause();
        el.removeAttribute('src');
        el.load();
      }
      slotUrlsRef.current = ['', ''];
    };
  }, []);

  const effectiveSegments = useMemo<SequenceSegment[]>(() => {
    if (fallbackProxyPath && segments.length > 0) {
      const total = segments.reduce((sum, s) => sum + Math.max(0.1, s.end - s.start), 0);
      return [
        {
          id: 'compat-proxy',
          path: fallbackProxyPath,
          start: 0,
          end: total,
          muted: false
        }
      ];
    }
    return segments;
  }, [segments, fallbackProxyPath]);

  const meta = useMemo<SegmentTimelineMeta[]>(() => {
    let cursor = 0;
    return effectiveSegments.map((seg) => {
      const dur = Math.max(0.05, seg.end - seg.start);
      const entry = { seg, offset: cursor, duration: dur };
      cursor += dur;
      return entry;
    });
  }, [effectiveSegments]);

  const segmentsKey = useMemo(
    () => segments.map((s) => `${s.id}:${s.path}:${s.start.toFixed(2)}-${s.end.toFixed(2)}:${s.muted ? 1 : 0}`).join('|'),
    [segments]
  );
  const effectiveSegmentsKey = useMemo(
    () => `${fallbackProxyPath ?? ''}|${segmentsKey}`,
    [fallbackProxyPath, segmentsKey]
  );
  const metaRef = useRef<SegmentTimelineMeta[]>(meta);
  metaRef.current = meta;
  segmentsKeyRef.current = segmentsKey;

  // Reset proxy, errors & in-flight token whenever segment composition changes (BUG-008)
  useEffect(() => {
    proxyReqTokenRef.current += 1;
    setFallbackProxyPath(null);
    setIsGeneratingProxy(false);
    isGeneratingProxyRef.current = false;
    setPlaybackError(null);
    proxyAttemptedRef.current = false;
    slotErrorsRef.current = [false, false];
  }, [segmentsKey]);

  const getVideoEl = (slot: 0 | 1) => (slot === 0 ? videoARef.current : videoBRef.current);

  const onVideoDimensionsRef = useRef(onVideoDimensions);
  onVideoDimensionsRef.current = onVideoDimensions;
  const onPlayheadUpdateRef = useRef(onPlayheadUpdate);
  onPlayheadUpdateRef.current = onPlayheadUpdate;
  const onEndedRef = useRef(onEnded);
  onEndedRef.current = onEnded;

  const reportActiveDimensions = (el: HTMLVideoElement | null) => {
    if (!el || el.videoWidth <= 0 || el.videoHeight <= 0) return;
    onVideoDimensionsRef.current?.(el.videoWidth, el.videoHeight);
  };

  const loadSlotMedia = (slot: 0 | 1, seg: SequenceSegment, startAt: number, shouldPlay: boolean) => {
    const url = toMediaURL(seg.path);
    const el = getVideoEl(slot);
    if (!el) return;
    el.muted = Boolean(seg.muted) || !shouldPlay;

    const currentUrl = slotUrlsRef.current[slot];
    const hasDomSrc = Boolean(el.getAttribute('src'));
    const applySeek = () => {
      const wantPlay = isPlayingRef.current && slot === activeSlotRef.current;
      if (slot === activeSlotRef.current) {
        reportActiveDimensions(el);
      }
      const targetTime = Math.max(0, startAt);
      if (Math.abs(el.currentTime - targetTime) > 0.04) {
        try {
          el.currentTime = targetTime;
        } catch {
          // ignore before metadata
        }
      }
      el.muted = Boolean(seg.muted);
      if (wantPlay) {
        void el.play().catch(() => undefined);
      } else {
        el.pause();
      }
    };

    const hasError = Boolean(el.error || slotErrorsRef.current[slot]);
    if (currentUrl !== url || !hasDomSrc || hasError) {
      const nextUrls: [string, string] = [...slotUrlsRef.current] as [string, string];
      nextUrls[slot] = url;
      slotUrlsRef.current = nextUrls;
      slotErrorsRef.current[slot] = false;
      el.src = url;
      el.onloadedmetadata = () => {
        el.onloadedmetadata = null;
        slotErrorsRef.current[slot] = false;
        applySeek();
      };
      el.load();
    } else if (el.readyState >= 1) {
      applySeek();
    } else {
      el.onloadedmetadata = () => {
        el.onloadedmetadata = null;
        slotErrorsRef.current[slot] = false;
        applySeek();
      };
    }
  };

  // Seek or rebuild active segment ONLY when seekToken or actual segment composition changes
  useEffect(() => {
    const curMeta = metaRef.current;
    if (curMeta.length === 0) {
      videoARef.current?.pause();
      videoBRef.current?.pause();
      slotUrlsRef.current = ['', ''];
      return;
    }

    let targetIdx = 0;
    let localTime = curMeta[0].seg.start;
    for (let i = 0; i < curMeta.length; i++) {
      const m = curMeta[i];
      if (seekTime < m.offset + m.duration - 0.02 || i === curMeta.length - 1) {
        targetIdx = i;
        localTime = m.seg.start + Math.max(0, Math.min(m.duration, seekTime - m.offset));
        break;
      }
    }

    activeIdxRef.current = targetIdx;
    const slot = activeSlotRef.current;
    const standby: 0 | 1 = slot === 0 ? 1 : 0;

    loadSlotMedia(slot, curMeta[targetIdx].seg, localTime, isPlayingRef.current);

    if (curMeta[targetIdx + 1]) {
      loadSlotMedia(standby, curMeta[targetIdx + 1].seg, curMeta[targetIdx + 1].seg.start, false);
    }
  }, [seekToken, effectiveSegmentsKey]);

  // Play / Pause toggle
  useEffect(() => {
    const curMeta = metaRef.current;
    const activeEl = getVideoEl(activeSlotRef.current);
    const standbyEl = getVideoEl(activeSlotRef.current === 0 ? 1 : 0);
    if (standbyEl) standbyEl.pause();
    if (!activeEl || curMeta.length === 0) return;

    const currentSeg = curMeta[activeIdxRef.current]?.seg;
    if (isPlaying) {
      if (currentSeg) activeEl.muted = Boolean(currentSeg.muted);
      void activeEl.play().catch(() => undefined);
    } else {
      activeEl.pause();
    }
  }, [isPlaying, effectiveSegmentsKey]);

  // High-precision playback monitor & 0-second seamless handoff
  useEffect(() => {
    const curMeta = metaRef.current;
    if (!isPlaying || curMeta.length === 0) return;
    let raf = 0;

    const tick = () => {
      const liveMeta = metaRef.current;
      const idx = activeIdxRef.current;
      const m = liveMeta[idx];
      const slot = activeSlotRef.current;
      const activeEl = getVideoEl(slot);
      if (!m || !activeEl) return;

      if (activeEl.error || slotErrorsRef.current[slot]) {
        triggerActiveMediaError();
        return;
      }

      if (activeEl.seeking || activeEl.readyState < 2) {
        raf = requestAnimationFrame(tick);
        return;
      }

      const t = activeEl.currentTime;
      if (t >= m.seg.end - 0.04 || activeEl.ended) {
        const nextIdx = idx + 1;
        if (nextIdx < liveMeta.length) {
          const nextSlot: 0 | 1 = slot === 0 ? 1 : 0;
          const nextM = liveMeta[nextIdx];
          activeEl.pause();
          activeIdxRef.current = nextIdx;
          activeSlotRef.current = nextSlot;
          setActiveSlot(nextSlot);

          const nextEl = getVideoEl(nextSlot);
          if (
            nextEl &&
            !nextEl.error &&
            !slotErrorsRef.current[nextSlot] &&
            nextEl.readyState >= 1 &&
            slotUrlsRef.current[nextSlot] === toMediaURL(nextM.seg.path) &&
            Boolean(nextEl.getAttribute('src'))
          ) {
            reportActiveDimensions(nextEl);
            if (Math.abs(nextEl.currentTime - nextM.seg.start) > 0.08) {
              try {
                nextEl.currentTime = nextM.seg.start;
              } catch {
                // ignore
              }
            }
            nextEl.muted = Boolean(nextM.seg.muted);
            void nextEl.play().catch(() => undefined);
          } else if (nextEl && (nextEl.error || slotErrorsRef.current[nextSlot])) {
            // Standby preload already failed: surface error / trigger fallback proxy immediately instead of hanging (BUG-008)
            triggerActiveMediaError();
            return;
          } else {
            loadSlotMedia(nextSlot, nextM.seg, nextM.seg.start, true);
          }

          // Preload idx + 2 onto old slot
          if (liveMeta[nextIdx + 1]) {
            loadSlotMedia(slot, liveMeta[nextIdx + 1].seg, liveMeta[nextIdx + 1].seg.start, false);
          }
          onPlayheadUpdateRef.current(nextM.offset, nextIdx);
        } else {
          activeEl.pause();
          onPlayheadUpdateRef.current(m.offset + m.duration, idx);
          onEndedRef.current();
          return;
        }
      } else {
        const rel = Math.max(0, Math.min(m.duration, t - m.seg.start));
        onPlayheadUpdateRef.current(m.offset + rel, idx);
      }

      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [isPlaying, effectiveSegmentsKey]);

  const triggerActiveMediaError = () => {
    if (!mountedRef.current || isGeneratingProxyRef.current) return;
    if (!onRequestFallbackProxy || proxyAttemptedRef.current) {
      setPlaybackError('该视频片段编码不兼容或文件损坏，预览解码失败');
      onEndedRef.current();
      return;
    }
    proxyAttemptedRef.current = true;
    const reqKey = segmentsKeyRef.current;
    const reqToken = ++proxyReqTokenRef.current;
    isGeneratingProxyRef.current = true;
    setIsGeneratingProxy(true);
    setPlaybackError(null);
    void onRequestFallbackProxy()
      .catch(() => null)
      .then((proxyPath) => {
        if (!mountedRef.current || segmentsKeyRef.current !== reqKey || proxyReqTokenRef.current !== reqToken) {
          return;
        }
        if (proxyPath) {
          slotErrorsRef.current = [false, false];
          setFallbackProxyPath(proxyPath);
        } else {
          setPlaybackError('兼容预览代理生成失败，请检查该原片是否损坏');
          onEndedRef.current();
        }
      })
      .finally(() => {
        if (mountedRef.current && proxyReqTokenRef.current === reqToken) {
          isGeneratingProxyRef.current = false;
          setIsGeneratingProxy(false);
        }
      });
  };

  const handleSlotError = (slot: 0 | 1) => {
    slotErrorsRef.current[slot] = true;
    if (slot === activeSlotRef.current) {
      triggerActiveMediaError();
    }
  };

  if (segments.length === 0) {
    return (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: 'var(--text-tertiary)',
          fontSize: 12,
          padding: 16,
          textAlign: 'center'
        }}
      >
        {emptyText}
      </div>
    );
  }

  return (
    <div
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        overflow: 'hidden',
        background: '#05070A'
      }}
    >
      {aspectBlurBackdrop && (
        <div
          style={{
            position: 'absolute',
            inset: -24,
            background:
              'radial-gradient(circle at 50% 45%, rgba(56, 222, 194, 0.16), rgba(14, 18, 24, 0.96))',
            filter: 'blur(26px)',
            pointerEvents: 'none'
          }}
        />
      )}

      <video
        ref={videoARef}
        playsInline
        preload="auto"
        onError={() => handleSlotError(0)}
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          objectFit: 'contain',
          opacity: activeSlot === 0 ? 1 : 0,
          zIndex: activeSlot === 0 ? 2 : 1,
          pointerEvents: 'none'
        }}
      />

      <video
        ref={videoBRef}
        playsInline
        preload="auto"
        onError={() => handleSlotError(1)}
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          objectFit: 'contain',
          opacity: activeSlot === 1 ? 1 : 0,
          zIndex: activeSlot === 1 ? 2 : 1,
          pointerEvents: 'none'
        }}
      />

      {playbackError && !isGeneratingProxy && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            zIndex: 9,
            background: 'rgba(6, 8, 11, 0.82)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: '#F87171',
            fontSize: 12,
            padding: 16,
            textAlign: 'center'
          }}
        >
          {playbackError}
        </div>
      )}

      {isGeneratingProxy && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            zIndex: 10,
            background: 'rgba(6, 8, 11, 0.72)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: '#fff',
            fontSize: 12
          }}
        >
          正在转码兼容预览代理…
        </div>
      )}
    </div>
  );
};
