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

  const activeIdxRef = useRef(0);
  const activeSlotRef = useRef<0 | 1>(0);
  const isPlayingRef = useRef(isPlaying);
  const slotUrlsRef = useRef<[string, string]>(['', '']);
  const proxyAttemptedRef = useRef(false);
  const mountedRef = useRef(true);
  const segmentsKeyRef = useRef('');

  isPlayingRef.current = isPlaying;
  activeSlotRef.current = activeSlot;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      for (const el of [videoARef.current, videoBRef.current]) {
        if (!el) continue;
        el.onloadedmetadata = null;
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
  segmentsKeyRef.current = segmentsKey;

  // Reset proxy when segment composition changes
  useEffect(() => {
    setFallbackProxyPath(null);
    proxyAttemptedRef.current = false;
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

    if (currentUrl !== url || !hasDomSrc) {
      const nextUrls: [string, string] = [...slotUrlsRef.current] as [string, string];
      nextUrls[slot] = url;
      slotUrlsRef.current = nextUrls;
      el.src = url;
      el.onloadedmetadata = () => {
        el.onloadedmetadata = null;
        applySeek();
      };
      el.load();
    } else if (el.readyState >= 1) {
      applySeek();
    } else {
      el.onloadedmetadata = () => {
        el.onloadedmetadata = null;
        applySeek();
      };
    }
  };

  // Seek or rebuild active segment when seekToken or meta changes
  useEffect(() => {
    if (meta.length === 0) {
      videoARef.current?.pause();
      videoBRef.current?.pause();
      slotUrlsRef.current = ['', ''];
      return;
    }

    let targetIdx = 0;
    let localTime = meta[0].seg.start;
    for (let i = 0; i < meta.length; i++) {
      const m = meta[i];
      if (seekTime < m.offset + m.duration - 0.02 || i === meta.length - 1) {
        targetIdx = i;
        localTime = m.seg.start + Math.max(0, Math.min(m.duration, seekTime - m.offset));
        break;
      }
    }

    activeIdxRef.current = targetIdx;
    const slot = activeSlotRef.current;
    const standby: 0 | 1 = slot === 0 ? 1 : 0;

    loadSlotMedia(slot, meta[targetIdx].seg, localTime, isPlayingRef.current);

    if (meta[targetIdx + 1]) {
      loadSlotMedia(standby, meta[targetIdx + 1].seg, meta[targetIdx + 1].seg.start, false);
    }
  }, [seekToken, meta]);

  // Play / Pause toggle
  useEffect(() => {
    const activeEl = getVideoEl(activeSlotRef.current);
    const standbyEl = getVideoEl(activeSlotRef.current === 0 ? 1 : 0);
    if (standbyEl) standbyEl.pause();
    if (!activeEl || meta.length === 0) return;

    const currentSeg = meta[activeIdxRef.current]?.seg;
    if (isPlaying) {
      if (currentSeg) activeEl.muted = Boolean(currentSeg.muted);
      void activeEl.play().catch(() => undefined);
    } else {
      activeEl.pause();
    }
  }, [isPlaying, meta]);

  // High-precision playback monitor & 0-second seamless handoff
  useEffect(() => {
    if (!isPlaying || meta.length === 0) return;
    let raf = 0;

    const tick = () => {
      const idx = activeIdxRef.current;
      const m = meta[idx];
      const slot = activeSlotRef.current;
      const activeEl = getVideoEl(slot);
      if (!m || !activeEl) return;

      if (activeEl.seeking || activeEl.readyState < 2) {
        raf = requestAnimationFrame(tick);
        return;
      }

      const t = activeEl.currentTime;
      if (t >= m.seg.end - 0.04 || activeEl.ended) {
        const nextIdx = idx + 1;
        if (nextIdx < meta.length) {
          const nextSlot: 0 | 1 = slot === 0 ? 1 : 0;
          const nextM = meta[nextIdx];
          activeEl.pause();
          activeIdxRef.current = nextIdx;
          activeSlotRef.current = nextSlot;
          setActiveSlot(nextSlot);

          const nextEl = getVideoEl(nextSlot);
          if (
            nextEl &&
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
          } else {
            loadSlotMedia(nextSlot, nextM.seg, nextM.seg.start, true);
          }

          // Preload idx + 2 onto old slot
          if (meta[nextIdx + 1]) {
            loadSlotMedia(slot, meta[nextIdx + 1].seg, meta[nextIdx + 1].seg.start, false);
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
  }, [isPlaying, meta]);

  const handleVideoError = () => {
    if (!onRequestFallbackProxy || proxyAttemptedRef.current || isGeneratingProxy) return;
    proxyAttemptedRef.current = true;
    const reqKey = segmentsKeyRef.current;
    setIsGeneratingProxy(true);
    void onRequestFallbackProxy()
      .catch(() => null)
      .then((proxyPath) => {
        if (!mountedRef.current || segmentsKeyRef.current !== reqKey) return;
        if (proxyPath) {
          setFallbackProxyPath(proxyPath);
        }
      })
      .finally(() => {
        if (mountedRef.current) setIsGeneratingProxy(false);
      });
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
        onError={activeSlot === 0 ? handleVideoError : undefined}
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
        onError={activeSlot === 1 ? handleVideoError : undefined}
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
