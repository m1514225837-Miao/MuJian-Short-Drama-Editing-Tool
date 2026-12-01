import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type {
  EffectsFontItem,
  EffectsLayer,
  EffectsLayerOverride,
  EffectsSubtitleConfig,
  EffectsVideoItem,
  StitchAspectFitMode,
  SubtitleCoverBox,
  SubtitleCue
} from '@shared/types';
import { resolveContrastingTextEditorBg, toMediaURL } from '@shared/theme';
import {
  EFFECTS_DRAG_MIME,
  type EffectsDragPayload,
  computeLayerStageDragPosition,
  drawDynamicBannerOnCanvas,
  drawSubtitleCueOnCanvas,
  drawTextLayerOnCanvas,
  evaluateLayerTransformAtTime,
  getActiveSubtitleCueAtTime,
  getEffectiveLayerForVideo,
  getEffectiveVideoDuration,
  getEffectiveVideoSegments,
  isLayerVisibleOnVideo,
  measureTextLayerLayout,
  normalizeEffectsSubtitleConfig,
  normalizePlaybackRate,
  resolveLayerContentPixelRect,
  resolveLayerFadeAlpha,
  resolveLayerPixelRect,
  resolveLayerTimeRange,
  resolveSubtitleCoverBox,
  resolveSubtitleCoverPixelRect,
  resolveTextFontStack,
  segmentEffectiveDuration,
  timelineToSourceTime,
  upsertLayerKeyframe
} from '@shared/effects-v2';
import { subscribeEffectsFontsLoaded } from '../utils/effectsFontLoader';
import { subscribeRendererMediaCacheCleared } from './MediaCover';

export interface EffectsStageProps {
  baseItem: EffectsVideoItem | null;
  layers: EffectsLayer[];
  availableFonts?: EffectsFontItem[];
  subtitleConfig?: EffectsSubtitleConfig | null;
  selectedSubtitleCueID?: string | null;
  showSubtitleCoverGuides?: boolean;
  selectedLayerID: string | null;
  aspectFit: StitchAspectFitMode;
  originalVolume: number;
  smartDucking: boolean;
  duckingFloorRatio: number;
  playhead: number;
  isPlaying: boolean;
  /** Preview shuttle speed multiplier (1, 2, 3 from J/K/L shuttle controls) */
  playbackSpeed?: number;
  compareOriginal: boolean;
  showSafeZone: boolean;
  draggingEffect: EffectsDragPayload | null;
  seekSignal: number;
  onPlayheadUpdate: (t: number) => void;
  onPausePlayback?: () => void;
  onEnded: () => void;
  onSelectLayer: (layerID: string | null) => void;
  onCommitLayerPatch: (layerID: string, patch: EffectsLayerOverride) => void;
  onUpdateSubtitleConfig?: (patch: Partial<EffectsSubtitleConfig>) => void;
  onUpdateSubtitleCue?: (cueID: string, patch: Partial<SubtitleCue>) => void;
  onDropEffectOnStage: (payload: EffectsDragPayload, coords: { x: number; y: number }) => void;
}

const CANVAS_W = 540;
const CANVAS_H = 960;

interface OverlayVideoElementProps {
  layerID: string;
  src: string;
  onRegister: (layerID: string, el: HTMLVideoElement | null) => void;
  onMediaReady: () => void;
}

const OverlayVideoElement: React.FC<OverlayVideoElementProps> = React.memo(
  ({ layerID, src, onRegister, onMediaReady }) => {
    const videoRef = useRef<HTMLVideoElement>(null);

    useEffect(() => {
      const el = videoRef.current;
      if (!el || !src) return;
      onRegister(layerID, el);
      if (el.getAttribute('src') !== src) {
        el.src = src;
        el.load();
      }
      return () => {
        onRegister(layerID, null);
        try {
          el.pause();
          el.removeAttribute('src');
          el.load();
        } catch {
          // ignore
        }
      };
    }, [layerID, src, onRegister]);

    return (
      <video
        ref={videoRef}
        crossOrigin="anonymous"
        playsInline
        preload="auto"
        onLoadedData={onMediaReady}
        onSeeked={onMediaReady}
        style={{
          position: 'absolute',
          width: 16,
          height: 16,
          opacity: 0.001,
          pointerEvents: 'none',
          zIndex: 0
        }}
      />
    );
  }
);

export const EffectsStage: React.FC<EffectsStageProps> = ({
  baseItem,
  layers,
  availableFonts = [],
  subtitleConfig: rawSubtitleConfig,
  selectedSubtitleCueID = null,
  showSubtitleCoverGuides = false,
  selectedLayerID,
  aspectFit,
  originalVolume,
  smartDucking,
  duckingFloorRatio,
  playhead,
  isPlaying,
  playbackSpeed = 1,
  compareOriginal,
  showSafeZone,
  draggingEffect,
  seekSignal,
  onPlayheadUpdate,
  onPausePlayback,
  onEnded,
  onSelectLayer,
  onCommitLayerPatch,
  onUpdateSubtitleConfig,
  onUpdateSubtitleCue,
  onDropEffectOnStage
}) => {
  const stageBoxRef = useRef<HTMLDivElement>(null);
  const baseVideoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // Persistent offscreen frame cache prevents ANY black flash while seeking or updating layers
  const baseFrameCacheRef = useRef<HTMLCanvasElement | null>(null);
  const cachedVideoIDRef = useRef<string | null>(null);
  const chromaScratchCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const maskScratchCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoElementsRef = useRef<Map<string, HTMLVideoElement>>(new Map());
  const lastOverlaySeekTargetRef = useRef<Map<string, number>>(new Map());
  const lastDrawErrorRef = useRef<string>('');
  const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const inFlightProxyPathsRef = useRef<Set<string>>(new Set());
  const proxyCacheGenRef = useRef(0);
  const audioTriggersPlayedRef = useRef<Set<string>>(new Set());
  const activeAudioMapRef = useRef<Map<string, { audio: HTMLAudioElement; end: number }>>(new Map());
  const audioSessionTokenRef = useRef(0);
  const pendingSeekTimeRef = useRef<number | null>(null);
  const activeDragCleanupRef = useRef<(() => void) | null>(null);
  const mountedRef = useRef(true);

  const [proxyMap, setProxyMap] = useState<Record<string, string>>({});
  const [proxyResetTick, setProxyResetTick] = useState(0);
  const [preparingCount, setPreparingCount] = useState(0);
  const [mediaTick, setMediaTick] = useState(0);
  const [fontTick, setFontTick] = useState(0);
  const [editingTextLayerID, setEditingTextLayerID] = useState<string | null>(null);
  const [editingTextDraft, setEditingTextDraft] = useState('');
  const inlineTextInputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      activeDragCleanupRef.current?.();
      activeDragCleanupRef.current = null;
      imageCacheRef.current.clear();
      inFlightProxyPathsRef.current.clear();
      cachedVideoIDRef.current = null;
      if (baseFrameCacheRef.current) {
        baseFrameCacheRef.current.width = 0;
        baseFrameCacheRef.current.height = 0;
        baseFrameCacheRef.current = null;
      }
      if (chromaScratchCanvasRef.current) {
        chromaScratchCanvasRef.current.width = 0;
        chromaScratchCanvasRef.current.height = 0;
        chromaScratchCanvasRef.current = null;
      }
      if (maskScratchCanvasRef.current) {
        maskScratchCanvasRef.current.width = 0;
        maskScratchCanvasRef.current.height = 0;
        maskScratchCanvasRef.current = null;
      }
    };
  }, []);

  useEffect(() => subscribeEffectsFontsLoaded(() => setFontTick((n) => n + 1)), []);

  useEffect(
    () =>
      subscribeRendererMediaCacheCleared(() => {
        proxyCacheGenRef.current += 1;
        lastOverlaySeekTargetRef.current.clear();
        imageCacheRef.current.clear();
        inFlightProxyPathsRef.current.clear();
        setPreparingCount(0);
        setProxyMap({});
        setProxyResetTick((n) => n + 1);
      }),
    []
  );

  // Close inline text edit & abort any active canvas drag when switching videos (BUG-043)
  useEffect(() => {
    activeDragCleanupRef.current?.();
    setEditingTextLayerID(null);
  }, [baseItem?.id]);

  // Close inline text edit if layer disappears or enters play/compare mode
  useEffect(() => {
    if (!editingTextLayerID) return;
    if (isPlaying || compareOriginal) {
      setEditingTextLayerID(null);
      return;
    }
    const stillExists = layers.some((l) => l.id === editingTextLayerID && l.kind === 'text');
    if (!stillExists) {
      setEditingTextLayerID(null);
    }
  }, [editingTextLayerID, isPlaying, compareOriginal, layers]);

  useEffect(() => {
    if (editingTextLayerID) {
      const el = inlineTextInputRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    }
  }, [editingTextLayerID]);

  const [livePatch, setLivePatch] = useState<{
    layerID: string;
    x: number;
    y: number;
    width: number;
    height: number;
    snappedCenterX: boolean;
    snappedCenterY?: boolean;
    snappedLeft?: boolean;
    snappedRight?: boolean;
    snappedTop?: boolean;
    snappedBottom?: boolean;
  } | null>(null);
  const [liveCoverBox, setLiveCoverBox] = useState<
    (SubtitleCoverBox & { snappedCenterX: boolean }) | null
  >(null);
  const [liveSubY, setLiveSubY] = useState<number | null>(null);
  const [stageDropHover, setStageDropHover] = useState<{
    x: number;
    y: number;
    snappedCenterX: boolean;
  } | null>(null);

  // Value-stable segment signature prevents spurious re-seeks on unrelated layer/snapshot updates!
  const rawSegmentsKey = baseItem?.segments
    ? baseItem.segments
        .map((s) => `${s.start}:${s.end}:${s.muted ? 1 : 0}:${normalizePlaybackRate(s.playbackRate)}`)
        .join('|')
    : `FULL:${baseItem?.duration ?? 0}`;

  const segments = useMemo(
    () => (baseItem ? getEffectiveVideoSegments(baseItem) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [baseItem?.id, baseItem?.duration, rawSegmentsKey]
  );

  const totalDuration = useMemo(
    () => (baseItem ? getEffectiveVideoDuration(baseItem) : 1),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [baseItem?.id, baseItem?.duration, rawSegmentsKey]
  );

  const effectiveLayers = useMemo(() => {
    return layers
      .filter((l) => isLayerVisibleOnVideo(l, baseItem))
      .map((l) => {
        const eff = getEffectiveLayerForVideo(l, baseItem);
        if (livePatch && livePatch.layerID === l.id) {
          return {
            ...eff,
            x: livePatch.x,
            y: livePatch.y,
            width: livePatch.width,
            height: livePatch.height
          };
        }
        return eff;
      });
  }, [layers, baseItem, livePatch]);

  const visualLayersSorted = useMemo(
    () =>
      effectiveLayers
        .filter((l) => l.kind !== 'audio')
        .sort((a, b) => a.zIndex - b.zIndex),
    [effectiveLayers]
  );

  const audioLayers = useMemo(
    () => effectiveLayers.filter((l) => l.kind === 'audio' && l.visible),
    [effectiveLayers]
  );

  // Invalidate frame cache ONLY when switching to a different video
  useEffect(() => {
    if (cachedVideoIDRef.current !== (baseItem?.id ?? null)) {
      cachedVideoIDRef.current = null;
      lastOverlaySeekTargetRef.current.clear();
    }
  }, [baseItem?.id]);

  // Resolve playable proxies for visible media video layers (LRU-capped to 60 entries - BUG-052/BUG-057)
  const videoLayerSignature = visualLayersSorted
    .filter((l) => l.visible && l.kind === 'media' && l.mediaKind === 'video' && l.mediaPath)
    .map((l) => `${l.id}:${l.mediaPath}:${l.mediaHasAlpha ? '1' : '0'}`)
    .join('|');

  useEffect(() => {
    const MAX_STAGE_PROXY_MAP = 60;
    const videoLayers = visualLayersSorted.filter(
      (l) => l.visible && l.kind === 'media' && l.mediaKind === 'video' && l.mediaPath
    );
    const activeVideoPaths = new Set(videoLayers.map((l) => l.mediaPath!));
    const putProxy = (prev: Record<string, string>, pathKey: string, url: string): Record<string, string> => {
      if (prev[pathKey] === url) return prev;
      const entries = Object.entries(prev).filter(([k]) => k !== pathKey);
      // Never evict paths referenced by currently active layers (BUG-057)
      while (entries.length >= MAX_STAGE_PROXY_MAP) {
        const evictIdx = entries.findIndex(([k]) => !activeVideoPaths.has(k));
        if (evictIdx < 0) break;
        entries.splice(evictIdx, 1);
      }
      const next: Record<string, string> = {};
      for (const [k, v] of entries) next[k] = v;
      next[pathKey] = url;
      return next;
    };
    const deduped = new Map<string, boolean>();
    for (const l of videoLayers) {
      const p = l.mediaPath!;
      if (proxyMap[p] || inFlightProxyPathsRef.current.has(p)) continue;
      deduped.set(p, Boolean(deduped.get(p) || l.mediaHasAlpha));
    }
    if (deduped.size === 0) return;

    const proxyGen = proxyCacheGenRef.current;
    for (const [p, hasAlpha] of deduped.entries()) {
      inFlightProxyPathsRef.current.add(p);
      setPreparingCount(inFlightProxyPathsRef.current.size);
      void window.dramacut
        .resolvePlayableOverlayProxy(p, hasAlpha)
        .then((resolved) => {
          if (mountedRef.current && proxyGen === proxyCacheGenRef.current) {
            setProxyMap((prev) => putProxy(prev, p, resolved));
          }
        })
        .catch(() => {
          if (mountedRef.current && proxyGen === proxyCacheGenRef.current) {
            setProxyMap((prev) => putProxy(prev, p, toMediaURL(p)));
          }
        })
        .finally(() => {
          if (proxyGen === proxyCacheGenRef.current) {
            inFlightProxyPathsRef.current.delete(p);
            if (mountedRef.current) {
              setPreparingCount(inFlightProxyPathsRef.current.size);
            }
          }
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoLayerSignature, proxyResetTick]);

  // Preload image media layers
  const imageLayerSignature = visualLayersSorted
    .filter((l) => l.kind === 'media' && l.mediaKind === 'image' && l.mediaPath)
    .map((l) => l.mediaPath!)
    .join('|');

  useEffect(() => {
    const imgLayers = visualLayersSorted.filter(
      (l) => l.kind === 'media' && l.mediaKind === 'image' && l.mediaPath
    );
    const activePaths = new Set(imgLayers.map((l) => l.mediaPath!));
    if (imageCacheRef.current.size > 60) {
      for (const key of Array.from(imageCacheRef.current.keys())) {
        if (!activePaths.has(key)) {
          imageCacheRef.current.delete(key);
        }
      }
    }
    for (const l of imgLayers) {
      const p = l.mediaPath!;
      if (!imageCacheRef.current.has(p)) {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
          if (mountedRef.current) setMediaTick((n) => n + 1);
        };
        img.onerror = () => {
          if (imageCacheRef.current.get(p) === img) {
            imageCacheRef.current.delete(p);
          }
        };
        img.src = toMediaURL(p);
        imageCacheRef.current.set(p, img);
      }
    }
  }, [imageLayerSignature, proxyResetTick]);

  const releaseStageAudio = useCallback((audio: HTMLAudioElement) => {
    try {
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    } catch {
      // ignore media release errors
    }
  }, []);

  const stopAllActiveAudio = useCallback(() => {
    audioSessionTokenRef.current += 1;
    for (const { audio } of activeAudioMapRef.current.values()) {
      releaseStageAudio(audio);
    }
    activeAudioMapRef.current.clear();
    audioTriggersPlayedRef.current.clear();
  }, [releaseStageAudio]);

  useEffect(() => {
    if (!isPlaying) {
      stopAllActiveAudio();
    }
    return () => stopAllActiveAudio();
  }, [isPlaying, baseItem?.id, stopAllActiveAudio]);

  const activeSegIdxRef = useRef(0);
  const lastSeekVideoIDRef = useRef<string | null>(null);
  const baseSrcUrl = baseItem?.path ? toMediaURL(baseItem.path) : '';

  // Symmetric base video src lifecycle (safe under React StrictMode remounts & real unmounts)
  useEffect(() => {
    const baseV = baseVideoRef.current;
    if (!baseV || !baseSrcUrl) return;
    if (baseV.getAttribute('src') !== baseSrcUrl) {
      baseV.src = baseSrcUrl;
      baseV.load();
    }
    return () => {
      try {
        baseV.pause();
        baseV.removeAttribute('src');
        baseV.load();
      } catch {
        // ignore
      }
      cachedVideoIDRef.current = null;
      lastSeekVideoIDRef.current = null;
      pendingSeekTimeRef.current = null;
    };
  }, [baseSrcUrl]);

  // Sync seek ONLY when seekSignal / video ID / segment boundaries genuinely change!
  useEffect(() => {
    const v = baseVideoRef.current;
    if (!v || !baseItem || segments.length === 0) return;
    const mapped = timelineToSourceTime(segments, playhead);
    activeSegIdxRef.current = mapped.segmentIndex;
    const switchedVideo = lastSeekVideoIDRef.current !== baseItem.id;
    lastSeekVideoIDRef.current = baseItem.id;
    // Skip redundant seeks when already at target timestamp (e.g., splitting right at playhead -> ZERO flicker!)
    if (switchedVideo) {
      pendingSeekTimeRef.current = null;
    }
    if (switchedVideo || Math.abs(v.currentTime - mapped.sourceTime) > 0.015) {
      if (v.readyState < 1 || (!switchedVideo && v.seeking)) {
        pendingSeekTimeRef.current = mapped.sourceTime;
      } else {
        pendingSeekTimeRef.current = null;
        try {
          v.currentTime = mapped.sourceTime;
        } catch {
          pendingSeekTimeRef.current = mapped.sourceTime;
        }
      }
    } else if (!switchedVideo && v.seeking) {
      // Scrubbed back to the in-flight target: drop stale queued seek
      pendingSeekTimeRef.current = null;
    }
    stopAllActiveAudio();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seekSignal, baseItem?.id, rawSegmentsKey]);

  // Sync play/pause on base <video>
  useEffect(() => {
    const v = baseVideoRef.current;
    if (!v || !baseItem || segments.length === 0) return;
    if (isPlaying) {
      const mapped = timelineToSourceTime(segments, playhead);
      activeSegIdxRef.current = mapped.segmentIndex;
      const shuttleMult = Math.max(0.25, Math.min(4, Number(playbackSpeed) || 1));
      const targetRate = Math.max(0.25, Math.min(4, mapped.playbackRate * shuttleMult));
      try {
        if (Math.abs(v.playbackRate - targetRate) > 0.005) {
          v.playbackRate = targetRate;
        }
      } catch {
        // ignore
      }
      if (
        pendingSeekTimeRef.current != null ||
        Math.abs(v.currentTime - mapped.sourceTime) > 0.04
      ) {
        if (v.readyState < 1) {
          pendingSeekTimeRef.current = mapped.sourceTime;
        } else {
          pendingSeekTimeRef.current = null;
          try {
            v.currentTime = mapped.sourceTime;
          } catch {
            pendingSeekTimeRef.current = mapped.sourceTime;
          }
        }
      }
      if (v.readyState >= 1) {
        void v.play().catch(() => undefined);
      }
    } else {
      v.pause();
      for (const ov of videoElementsRef.current.values()) {
        ov.pause();
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying, baseItem?.id]);

  // Immediately update base <video> playbackRate when shuttle speed changes mid-playback
  useEffect(() => {
    const v = baseVideoRef.current;
    if (!v || !isPlaying || segments.length === 0) return;
    const mapped = timelineToSourceTime(segments, playhead);
    const shuttleMult = Math.max(0.25, Math.min(4, Number(playbackSpeed) || 1));
    const targetRate = Math.max(0.25, Math.min(4, mapped.playbackRate * shuttleMult));
    try {
      if (Math.abs(v.playbackRate - targetRate) > 0.005) {
        v.playbackRate = targetRate;
      }
    } catch {
      // ignore
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playbackSpeed]);

  const triggerAudioLayerPreview = useCallback(
    async (layer: EffectsLayer, startOffsetSec: number, endTime: number) => {
      const session = audioSessionTokenRef.current;
      let createdAudio: HTMLAudioElement | null = null;
      try {
        let srcUrl = '';
        if (layer.audioPath) {
          srcUrl = toMediaURL(layer.audioPath);
        } else {
          const fakeCfg = {
            soundPack: layer.builtinSoundPack ?? '清脆金币收银风',
            customSFXPaths: {}
          } as Parameters<typeof window.dramacut.auditionEffectsSFX>[1];
          const filePath = await window.dramacut.auditionEffectsSFX(
            layer.builtinSFXSlot ?? '到账提示音',
            fakeCfg
          );
          srcUrl = toMediaURL(filePath);
        }
        if (
          !srcUrl ||
          !mountedRef.current ||
          audioSessionTokenRef.current !== session ||
          !renderStateRef.current.isPlaying ||
          renderStateRef.current.compareOriginal
        ) {
          return;
        }
        const audio = new Audio(srcUrl);
        createdAudio = audio;
        audio.volume = Math.max(0, Math.min(1, layer.audioVolume ?? 0.9));
        const rate = normalizePlaybackRate(layer.playbackRate);
        const shuttleMult = Math.max(
          0.25,
          Math.min(4, Number(renderStateRef.current.playbackSpeed) || 1)
        );
        const effectiveRate = Math.max(0.25, Math.min(4, rate * shuttleMult));
        try {
          audio.playbackRate = effectiveRate;
        } catch {
          // ignore playbackRate bounds
        }
        const prevEntry = activeAudioMapRef.current.get(layer.id);
        if (prevEntry) {
          releaseStageAudio(prevEntry.audio);
        }
        const targetOffset = Math.max(0, startOffsetSec * rate);
        if (targetOffset > 0.04) {
          const seekOnMeta = () => {
            try {
              const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null;
              if (dur != null && targetOffset >= dur - 0.04) {
                releaseStageAudio(audio);
                if (activeAudioMapRef.current.get(layer.id)?.audio === audio) {
                  activeAudioMapRef.current.delete(layer.id);
                }
                return;
              }
              audio.currentTime = targetOffset;
            } catch {
              // ignore
            }
          };
          if (audio.readyState >= 1) {
            seekOnMeta();
          } else {
            audio.addEventListener('loadedmetadata', seekOnMeta, { once: true });
          }
        }
        activeAudioMapRef.current.set(layer.id, { audio, end: endTime });
        audio.onended = () => {
          releaseStageAudio(audio);
          if (activeAudioMapRef.current.get(layer.id)?.audio === audio) {
            activeAudioMapRef.current.delete(layer.id);
          }
        };
        audio.onerror = () => {
          releaseStageAudio(audio);
          if (activeAudioMapRef.current.get(layer.id)?.audio === audio) {
            activeAudioMapRef.current.delete(layer.id);
          }
        };
        await audio.play();
      } catch {
        // Release leaked HTMLAudioElement & map slot when audio.play() rejects (QA-P1-22)
        if (createdAudio) {
          releaseStageAudio(createdAudio);
          if (activeAudioMapRef.current.get(layer.id)?.audio === createdAudio) {
            activeAudioMapRef.current.delete(layer.id);
          }
        }
      }
    },
    [releaseStageAudio]
  );

  const subtitleConfig = useMemo(
    () => (rawSubtitleConfig ? normalizeEffectsSubtitleConfig(rawSubtitleConfig) : null),
    [rawSubtitleConfig]
  );

  // Keep latest render parameters in a ref so the RAF loop NEVER restarts on slider/layer edits!
  const renderStateRef = useRef({
    baseItem,
    segments,
    totalDuration,
    visualLayersSorted,
    audioLayers,
    availableFonts,
    subtitleConfig,
    liveCoverBox,
    liveSubY,
    editingTextLayerID,
    aspectFit,
    originalVolume,
    smartDucking,
    duckingFloorRatio,
    playhead,
    isPlaying,
    playbackSpeed,
    compareOriginal,
    livePatch,
    onPlayheadUpdate,
    onEnded
  });
  renderStateRef.current = {
    baseItem,
    segments,
    totalDuration,
    visualLayersSorted,
    audioLayers,
    availableFonts,
    subtitleConfig,
    liveCoverBox,
    liveSubY,
    editingTextLayerID,
    aspectFit,
    originalVolume,
    smartDucking,
    duckingFloorRatio,
    playhead,
    isPlaying,
    playbackSpeed,
    compareOriginal,
    livePatch,
    onPlayheadUpdate,
    onEnded
  };

  const drawFrameNow = useCallback((): boolean => {
    const st = renderStateRef.current;
    const baseV = baseVideoRef.current;
    const canvas = canvasRef.current;
    let currentT = st.playhead;

    const basePlaybackReady = Boolean(
      baseV &&
        st.baseItem &&
        st.segments.length > 0 &&
        baseV.readyState >= 2 &&
        !baseV.seeking &&
        pendingSeekTimeRef.current == null &&
        !baseV.error
    );
    const activelyPlaying = st.isPlaying && basePlaybackReady;

    // 1. Advance playhead across cut & speed-adjusted segments when playing
    if (activelyPlaying && baseV && st.baseItem && st.segments.length > 0) {
      const segIdx = Math.max(0, Math.min(st.segments.length - 1, activeSegIdxRef.current));
      const curSeg = st.segments[segIdx];
      const curSegRate = normalizePlaybackRate(curSeg.playbackRate);
      const shuttleMult = Math.max(0.25, Math.min(4, Number(st.playbackSpeed) || 1));
      const effectiveBaseRate = Math.max(0.25, Math.min(4, curSegRate * shuttleMult));
      try {
        if (Math.abs(baseV.playbackRate - effectiveBaseRate) > 0.005) {
          baseV.playbackRate = effectiveBaseRate;
        }
      } catch {
        // ignore playbackRate error
      }
      let segStartOnTL = 0;
      for (let i = 0; i < segIdx; i++) segStartOnTL += segmentEffectiveDuration(st.segments[i]);
      const curSegEffDur = segmentEffectiveDuration(curSeg);

      if (baseV.currentTime >= curSeg.end - Math.max(0.03, 0.03 * effectiveBaseRate) || baseV.ended) {
        if (segIdx + 1 < st.segments.length) {
          activeSegIdxRef.current = segIdx + 1;
          const nextSeg = st.segments[segIdx + 1];
          try {
            baseV.currentTime = nextSeg.start;
            baseV.playbackRate = Math.max(
              0.25,
              Math.min(4, normalizePlaybackRate(nextSeg.playbackRate) * shuttleMult)
            );
            if (baseV.paused || baseV.ended) {
              void baseV.play().catch(() => undefined);
            }
          } catch {
            // ignore
          }
          currentT = segStartOnTL + curSegEffDur;
          st.onPlayheadUpdate(currentT);
        } else {
          baseV.pause();
          for (const ov of videoElementsRef.current.values()) ov.pause();
          stopAllActiveAudio();
          st.onPlayheadUpdate(st.totalDuration);
          st.onEnded();
          return false;
        }
      } else {
        const local = Math.max(0, (baseV.currentTime - curSeg.start) / curSegRate);
        currentT = Math.min(st.totalDuration, segStartOnTL + local);
        st.onPlayheadUpdate(currentT);
      }
    }

    // 2. Compute ducking & trigger / sync / prune SFX layers
    let duckingActive = false;
    if (st.baseItem && !st.compareOriginal) {
      const activeAudioIDs = new Set<string>();
      for (const aLayer of st.audioLayers) {
        const rng = resolveLayerTimeRange(aLayer, st.baseItem);
        if (rng.outOfBounds) continue;
        if (currentT >= rng.start && currentT <= rng.end) {
          activeAudioIDs.add(aLayer.id);
          const vol = Math.max(0, Math.min(1, aLayer.audioVolume ?? 0.9));
          if (vol > 0.01) {
            duckingActive = true;
          }
          if (activelyPlaying) {
            const existingAudio = activeAudioMapRef.current.get(aLayer.id);
            if (existingAudio) {
              existingAudio.end = rng.end;
              existingAudio.audio.volume = vol;
              const rate = Math.max(
                0.25,
                Math.min(4, normalizePlaybackRate(aLayer.playbackRate) * (Math.max(0.25, Math.min(4, Number(st.playbackSpeed) || 1))))
              );
              try {
                if (Math.abs(existingAudio.audio.playbackRate - rate) > 0.005) {
                  existingAudio.audio.playbackRate = rate;
                }
              } catch {
                // ignore
              }
            } else if (!audioTriggersPlayedRef.current.has(aLayer.id)) {
              audioTriggersPlayedRef.current.add(aLayer.id);
              void triggerAudioLayerPreview(aLayer, Math.max(0, currentT - rng.start), rng.end);
            }
          }
        }
      }
      // Stop any SFX whose layer was removed, hidden, or playhead moved past its range
      for (const [id, entry] of Array.from(activeAudioMapRef.current.entries())) {
        if (!st.isPlaying || !activeAudioIDs.has(id) || currentT > entry.end + 0.05) {
          releaseStageAudio(entry.audio);
          activeAudioMapRef.current.delete(id);
          audioTriggersPlayedRef.current.delete(id);
        }
      }
    } else if (activeAudioMapRef.current.size > 0 || audioTriggersPlayedRef.current.size > 0) {
      stopAllActiveAudio();
    }

    // 3. Render onto Display Canvas using persistent Base Frame Cache (zero black flash!)
    if (canvas) {
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (ctx) {
        if (!st.baseItem) {
          ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);
          return true;
        }

        if (!baseFrameCacheRef.current) {
          const off = document.createElement('canvas');
          off.width = CANVAS_W;
          off.height = CANVAS_H;
          baseFrameCacheRef.current = off;
        }
        const cacheCanvas = baseFrameCacheRef.current;
        const cacheCtx = cacheCanvas.getContext('2d');

        // Update cached base video frame whenever decoder has a valid decoded frame (not mid-seek!)
        if (cacheCtx && baseV && baseV.readyState >= 2 && !baseV.seeking && baseV.videoWidth > 0) {
          const vw = Math.max(2, baseV.videoWidth || st.baseItem.width);
          const vh = Math.max(2, baseV.videoHeight || st.baseItem.height);
          const vRatio = vw / vh;
          const cRatio = CANVAS_W / CANVAS_H;

          if (st.aspectFit === '模糊填充' && Math.abs(vRatio - cRatio) > 0.02) {
            cacheCtx.save();
            cacheCtx.filter = 'blur(18px)';
            const coverScale = Math.max(CANVAS_W / vw, CANVAS_H / vh);
            const bw = vw * coverScale;
            const bh = vh * coverScale;
            cacheCtx.drawImage(baseV, (CANVAS_W - bw) / 2, (CANVAS_H - bh) / 2, bw, bh);
            cacheCtx.restore();
          } else {
            cacheCtx.fillStyle = '#05070B';
            cacheCtx.fillRect(0, 0, CANVAS_W, CANVAS_H);
          }

          const fitScale = Math.min(CANVAS_W / vw, CANVAS_H / vh);
          const fw = vw * fitScale;
          const fh = vh * fitScale;
          cacheCtx.drawImage(baseV, (CANVAS_W - fw) / 2, (CANVAS_H - fh) / 2, fw, fh);
          cachedVideoIDRef.current = st.baseItem.id;
        }

        // Paint opaque cached frame first (never clears to transparent black while seeking!)
        if (cachedVideoIDRef.current === st.baseItem.id) {
          ctx.drawImage(cacheCanvas, 0, 0);
        } else {
          ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);
        }

        // 4. Composite base-only subtitle cover mask -> visual effect layers -> new subtitle text
        if (!st.compareOriginal) {
          // Resolve active subtitle cue once for both Step 4A (base-only cover mask) and Step 4C (subtitle text)
          let activeSubPair: { cue: SubtitleCue; cfg: EffectsSubtitleConfig } | null = null;
          if (st.subtitleConfig?.enabled && st.baseItem.subtitleCues?.length) {
            const activeCue = getActiveSubtitleCueAtTime(
              st.baseItem.subtitleCues,
              st.subtitleConfig,
              currentT
            );
            if (activeCue) {
              const effectiveSubCfg: EffectsSubtitleConfig =
                st.liveSubY != null && activeCue.yOverride == null
                  ? { ...st.subtitleConfig, y: st.liveSubY }
                  : st.subtitleConfig;
              const effectiveCue: SubtitleCue =
                st.liveSubY != null && activeCue.yOverride != null
                  ? { ...activeCue, yOverride: st.liveSubY }
                  : activeCue;
              activeSubPair = { cue: effectiveCue, cfg: effectiveSubCfg };
            }
          }

          // 4A. Original Burned-in Subtitle Cover Mask (applied ONLY to base video, BEFORE effect layers!)
          if (activeSubPair?.cue.coverOriginal) {
            const { cue: effectiveCue, cfg: effectiveSubCfg } = activeSubPair;
            const coverBox = st.liveCoverBox ?? resolveSubtitleCoverBox(effectiveCue, effectiveSubCfg);
            const cRect = resolveSubtitleCoverPixelRect(coverBox, CANVAS_W, CANVAS_H);
            const { x: bx, y: by, width: bw, height: bh } = cRect;
            const style = effectiveSubCfg.coverStyle;
            const intensity = Math.max(4, Math.min(36, Math.round(effectiveSubCfg.coverIntensity)));

            ctx.save();
            ctx.globalAlpha = Math.max(0.2, Math.min(1, effectiveSubCfg.coverOpacity));
            if (style === 'solid') {
              ctx.fillStyle = effectiveSubCfg.coverColor || '#0B101A';
              ctx.fillRect(bx, by, bw, bh);
            } else {
              if (!maskScratchCanvasRef.current) {
                maskScratchCanvasRef.current = document.createElement('canvas');
              }
              const sc = maskScratchCanvasRef.current;
              if (style === 'mosaic') {
                const sw = Math.max(2, Math.round(bw / Math.max(3, intensity * 0.65)));
                const sh = Math.max(2, Math.round(bh / Math.max(3, intensity * 0.65)));
                if (sc.width !== sw || sc.height !== sh) {
                  sc.width = sw;
                  sc.height = sh;
                }
                const sctx = sc.getContext('2d');
                if (sctx) {
                  sctx.clearRect(0, 0, sw, sh);
                  sctx.imageSmoothingEnabled = true;
                  sctx.drawImage(canvas, bx, by, bw, bh, 0, 0, sw, sh);
                  ctx.imageSmoothingEnabled = false;
                  ctx.drawImage(sc, 0, 0, sw, sh, bx, by, bw, bh);
                  ctx.imageSmoothingEnabled = true;
                }
              } else {
                const blurPx = Math.max(3, Math.round(intensity * 0.6));
                const pad = Math.min(48, Math.ceil(blurPx * 2));
                const sx = Math.max(0, bx - pad);
                const sy = Math.max(0, by - pad);
                const sx1 = Math.min(CANVAS_W, bx + bw + pad);
                const sy1 = Math.min(CANVAS_H, by + bh + pad);
                const sw = Math.max(2, sx1 - sx);
                const sh = Math.max(2, sy1 - sy);
                if (sc.width !== sw || sc.height !== sh) {
                  sc.width = sw;
                  sc.height = sh;
                }
                const sctx = sc.getContext('2d');
                if (sctx) {
                  sctx.clearRect(0, 0, sw, sh);
                  sctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
                  ctx.beginPath();
                  ctx.rect(bx, by, bw, bh);
                  ctx.clip();
                  ctx.filter = `blur(${blurPx}px)`;
                  ctx.drawImage(sc, sx, sy, sw, sh);
                  ctx.filter = 'none';
                }
              }
            }
            ctx.restore();
          }

          // 4B. Composite all active visual effect layers in ascending zIndex order ABOVE base cover mask
          for (const layer of st.visualLayersSorted) {
            if (!layer.visible) {
              if (layer.kind === 'media' && layer.mediaKind === 'video') {
                const hiddenV = videoElementsRef.current.get(layer.id);
                if (hiddenV && !hiddenV.paused) hiddenV.pause();
              }
              continue;
            }
            const rng = resolveLayerTimeRange(layer, st.baseItem);
            const isActive = !rng.outOfBounds && currentT >= rng.start && currentT <= rng.end;
            const animTransform = isActive ? evaluateLayerTransformAtTime(layer, rng, currentT) : null;
            const drawLayer: EffectsLayer =
              animTransform == null
                ? layer
                : st.livePatch && st.livePatch.layerID === layer.id
                  ? {
                      ...layer,
                      ...animTransform,
                      x: st.livePatch.x,
                      y: st.livePatch.y,
                      width: st.livePatch.width,
                      height: st.livePatch.height
                    }
                  : { ...layer, ...animTransform };

            if (layer.kind === 'media' && layer.mediaKind === 'video') {
              const ovV = videoElementsRef.current.get(layer.id);
              if (!isActive || !ovV) {
                if (ovV && !ovV.paused) ovV.pause();
                continue;
              }
              if (ovV.readyState < 2) continue;
              const trimStart = Math.max(0, layer.mediaTrimStart ?? 0);
              const rawDur = Math.max(0.1, layer.mediaDuration ?? rng.duration);
              const trimEnd = layer.mediaTrimEnd != null ? Math.min(rawDur, layer.mediaTrimEnd) : rawDur;
              const clipLen = Math.max(0.1, trimEnd - trimStart);
              const elapsed = Math.max(0, currentT - rng.start);
              const rate = normalizePlaybackRate(layer.playbackRate);
              const scaledElapsed = elapsed * rate;
              const isLoop = layer.playbackMode === '循环铺满（跟随高光）';
              if (!isLoop && scaledElapsed > clipLen + 0.04) {
                if (!ovV.paused) ovV.pause();
                continue;
              }
              const desiredLocalRaw = isLoop
                ? trimStart + (scaledElapsed % clipLen)
                : Math.min(trimEnd, trimStart + scaledElapsed);
              const actualOverlayDur =
                Number.isFinite(ovV.duration) && ovV.duration > 0 ? ovV.duration : trimEnd;
              const desiredLocal = Math.max(
                0,
                Math.min(desiredLocalRaw, Math.max(0, actualOverlayDur - 0.02))
              );

              const shuttleMult = Math.max(0.25, Math.min(4, Number(st.playbackSpeed) || 1));
              const effectiveOverlayRate = Math.max(0.25, Math.min(4, rate * shuttleMult));
              try {
                if (Math.abs(ovV.playbackRate - effectiveOverlayRate) > 0.005) {
                  ovV.playbackRate = effectiveOverlayRate;
                }
              } catch {
                // ignore playbackRate error
              }
              const tol = activelyPlaying ? Math.max(0.16, 0.16 * effectiveOverlayRate) : 0.05;
              const lastPausedTarget = lastOverlaySeekTargetRef.current.get(layer.id);
              const samePausedTarget =
                !activelyPlaying &&
                lastPausedTarget != null &&
                Math.abs(lastPausedTarget - desiredLocal) < 0.02;
              const needsLoopWrap =
                isLoop &&
                activelyPlaying &&
                (ovV.ended || ovV.currentTime >= trimEnd - 0.02 || ovV.currentTime < trimStart - 0.05);
              if ((needsLoopWrap || Math.abs(ovV.currentTime - desiredLocal) > tol) && !samePausedTarget) {
                try {
                  if (!activelyPlaying) {
                    lastOverlaySeekTargetRef.current.set(layer.id, desiredLocal);
                  } else {
                    lastOverlaySeekTargetRef.current.delete(layer.id);
                  }
                  ovV.currentTime = desiredLocal;
                } catch {
                  // ignore
                }
              }
              ovV.muted = Boolean(layer.muteMediaAudio) || !activelyPlaying;
              ovV.volume = Math.max(0, Math.min(1, layer.mediaVolume ?? 1));
              if (
                !layer.muteMediaAudio &&
                layer.mediaAudioTrack != null &&
                (layer.mediaVolume ?? 1) > 0.01
              ) {
                duckingActive = true;
              }
              if (activelyPlaying && ovV.paused) {
                void ovV.play().catch(() => undefined);
              } else if (!st.isPlaying && !ovV.paused) {
                ovV.pause();
              }

              const videoSize =
                layer.mediaWidth && layer.mediaHeight
                  ? { width: layer.mediaWidth, height: layer.mediaHeight }
                  : ovV.videoWidth > 0 && ovV.videoHeight > 0
                    ? { width: ovV.videoWidth, height: ovV.videoHeight }
                    : null;
              const contentRect = resolveLayerContentPixelRect(
                drawLayer,
                CANVAS_W,
                CANVAS_H,
                videoSize
              );
              const drawW = contentRect.width;
              const drawH = contentRect.height;
              const dx = contentRect.x;
              const dy = contentRect.y;

              ctx.save();
              ctx.globalAlpha = Math.max(0, Math.min(1, drawLayer.opacity ?? 1));
              if (layer.blendMode === '黑底去黑（滤色）') {
                ctx.globalCompositeOperation = 'screen';
                const lumaT = Math.max(0, Math.min(0.35, layer.lumaThreshold ?? 0.06));
                if (lumaT > 0.005) {
                  if (!chromaScratchCanvasRef.current) {
                    chromaScratchCanvasRef.current = document.createElement('canvas');
                  }
                  const sc = chromaScratchCanvasRef.current;
                  const sw = Math.max(64, Math.min(320, Math.round(drawW)));
                  const sh = Math.max(64, Math.min(560, Math.round(drawH)));
                  if (sc.width !== sw || sc.height !== sh) {
                    sc.width = sw;
                    sc.height = sh;
                  }
                  const sctx = sc.getContext('2d', { willReadFrequently: true });
                  if (sctx) {
                    try {
                      sctx.clearRect(0, 0, sw, sh);
                      sctx.drawImage(ovV, 0, 0, sw, sh);
                      const imgData = sctx.getImageData(0, 0, sw, sh);
                      const data = imgData.data;
                      const t255 = Math.round(lumaT * 255);
                      const denom = Math.max(1, 255 - t255);
                      const scale255 = 255 / denom;
                      for (let i = 0; i < data.length; i += 4) {
                        const r = data[i];
                        const g = data[i + 1];
                        const b = data[i + 2];
                        data[i] = r <= t255 ? 0 : Math.min(255, Math.round((r - t255) * scale255));
                        data[i + 1] = g <= t255 ? 0 : Math.min(255, Math.round((g - t255) * scale255));
                        data[i + 2] = b <= t255 ? 0 : Math.min(255, Math.round((b - t255) * scale255));
                      }
                      sctx.putImageData(imgData, 0, 0);
                      ctx.drawImage(sc, dx, dy, drawW, drawH);
                    } catch {
                      ctx.drawImage(ovV, dx, dy, drawW, drawH);
                    }
                  } else {
                    ctx.drawImage(ovV, dx, dy, drawW, drawH);
                  }
                } else {
                  ctx.drawImage(ovV, dx, dy, drawW, drawH);
                }
              } else if (layer.blendMode === '绿幕抠像') {
                if (!chromaScratchCanvasRef.current) {
                  chromaScratchCanvasRef.current = document.createElement('canvas');
                }
                const sc = chromaScratchCanvasRef.current;
                const sw = Math.max(64, Math.min(320, Math.round(drawW)));
                const sh = Math.max(64, Math.min(560, Math.round(drawH)));
                if (sc.width !== sw || sc.height !== sh) {
                  sc.width = sw;
                  sc.height = sh;
                }
                const sctx = sc.getContext('2d', { willReadFrequently: true });
                if (sctx) {
                  try {
                    sctx.clearRect(0, 0, sw, sh);
                    sctx.drawImage(ovV, 0, 0, sw, sh);
                    const imgData = sctx.getImageData(0, 0, sw, sh);
                    const data = imgData.data;
                    const sim = (layer.chromaSimilarity ?? 0.3) * 255;
                    const blend = Math.max(1, (layer.chromaBlend ?? 0.1) * 255);
                    for (let i = 0; i < data.length; i += 4) {
                      const r = data[i];
                      const g = data[i + 1];
                      const b = data[i + 2];
                      const greenDom = g - Math.max(r, b);
                      const dist = Math.hypot(r, 255 - g, b) * 0.58;
                      if (greenDom > 24 && dist < sim + blend) {
                        const factor = dist <= sim ? 0 : (dist - sim) / blend;
                        data[i + 3] = Math.round(data[i + 3] * Math.max(0, Math.min(1, factor)));
                      }
                    }
                    sctx.putImageData(imgData, 0, 0);
                    ctx.drawImage(sc, dx, dy, drawW, drawH);
                  } catch {
                    ctx.drawImage(ovV, dx, dy, drawW, drawH);
                  }
                }
              } else {
                ctx.drawImage(ovV, dx, dy, drawW, drawH);
              }
              ctx.restore();
              continue;
            }

            if (!isActive) continue;

            if (layer.kind === 'media' && layer.mediaKind === 'image' && layer.mediaPath) {
              const img = imageCacheRef.current.get(layer.mediaPath);
              if (img && img.complete && img.naturalWidth > 0) {
                const contentRect = resolveLayerContentPixelRect(drawLayer, CANVAS_W, CANVAS_H, {
                  width: img.naturalWidth,
                  height: img.naturalHeight
                });
                ctx.save();
                ctx.globalAlpha = Math.max(0, Math.min(1, drawLayer.opacity ?? 1));
                ctx.drawImage(
                  img,
                  contentRect.x,
                  contentRect.y,
                  contentRect.width,
                  contentRect.height
                );
                ctx.restore();
              }
              continue;
            }

            if (layer.kind === 'mosaicMask') {
              const rect = resolveLayerPixelRect(drawLayer, CANVAS_W, CANVAS_H);
              const bx = Math.max(0, Math.min(CANVAS_W - 4, Math.round(rect.x)));
              const by = Math.max(0, Math.min(CANVAS_H - 4, Math.round(rect.y)));
              const x1 = Math.max(bx + 4, Math.min(CANVAS_W, Math.round(rect.x + rect.width)));
              const y1 = Math.max(by + 4, Math.min(CANVAS_H, Math.round(rect.y + rect.height)));
              const bw = Math.max(4, x1 - bx);
              const bh = Math.max(4, y1 - by);
              const style = layer.maskStyle ?? 'mosaic';
              const intensity = Math.max(4, Math.min(36, Math.round(layer.maskIntensity ?? 14)));

              ctx.save();
              ctx.globalAlpha = Math.max(0, Math.min(1, drawLayer.opacity ?? 1));
              if (style === 'solid') {
                ctx.fillStyle = layer.maskColor || '#0F172A';
                ctx.fillRect(bx, by, bw, bh);
              } else {
                if (!maskScratchCanvasRef.current) {
                  maskScratchCanvasRef.current = document.createElement('canvas');
                }
                const sc = maskScratchCanvasRef.current;
                if (style === 'mosaic') {
                  const sw = Math.max(2, Math.round(bw / Math.max(3, intensity * 0.65)));
                  const sh = Math.max(2, Math.round(bh / Math.max(3, intensity * 0.65)));
                  if (sc.width !== sw || sc.height !== sh) {
                    sc.width = sw;
                    sc.height = sh;
                  }
                  const sctx = sc.getContext('2d');
                  if (sctx) {
                    sctx.clearRect(0, 0, sw, sh);
                    sctx.imageSmoothingEnabled = true;
                    sctx.drawImage(canvas, bx, by, bw, bh, 0, 0, sw, sh);
                    ctx.imageSmoothingEnabled = false;
                    ctx.drawImage(sc, 0, 0, sw, sh, bx, by, bw, bh);
                    ctx.imageSmoothingEnabled = true;
                  }
                } else {
                  const blurPx = Math.max(3, Math.round(intensity * 0.6));
                  // Expand scratch sample by 2x blur radius with edge clamping so blur never darkens mask borders (QA-P3-09)
                  const pad = Math.min(48, Math.ceil(blurPx * 2));
                  const paddedW = bw + pad * 2;
                  const paddedH = bh + pad * 2;
                  if (sc.width !== paddedW || sc.height !== paddedH) {
                    sc.width = paddedW;
                    sc.height = paddedH;
                  }
                  const sctx = sc.getContext('2d');
                  if (sctx) {
                    sctx.clearRect(0, 0, paddedW, paddedH);
                    // Base fill stretched from the mask rect covers out-of-canvas margins cleanly without transparent black bleed
                    sctx.drawImage(canvas, bx, by, bw, bh, 0, 0, paddedW, paddedH);
                    const sx = Math.max(0, bx - pad);
                    const sy = Math.max(0, by - pad);
                    const sx1 = Math.min(CANVAS_W, bx + bw + pad);
                    const sy1 = Math.min(CANVAS_H, by + bh + pad);
                    const sw = Math.max(1, sx1 - sx);
                    const sh = Math.max(1, sy1 - sy);
                    sctx.drawImage(canvas, sx, sy, sw, sh, pad - (bx - sx), pad - (by - sy), sw, sh);
                    ctx.beginPath();
                    ctx.rect(bx, by, bw, bh);
                    ctx.clip();
                    ctx.filter = `blur(${blurPx}px)`;
                    ctx.drawImage(sc, bx - pad, by - pad, paddedW, paddedH);
                    ctx.filter = 'none';
                  }
                }
              }
              ctx.restore();
              continue;
            }

            if (layer.kind === 'dynamicBanner') {
              drawDynamicBannerOnCanvas(ctx, CANVAS_W, CANVAS_H, drawLayer);
              continue;
            }

            if (layer.kind === 'text') {
              if (st.editingTextLayerID === layer.id) continue;
              const fadeAlpha = resolveLayerFadeAlpha(
                layer,
                Math.max(0, currentT - rng.start),
                rng.duration
              );
              drawTextLayerOnCanvas(ctx, CANVAS_W, CANVAS_H, drawLayer, {
                fadeAlpha,
                availableFonts: st.availableFonts
              });
            }
          }

          // 4C. Subtitle Track: New / Replacement Subtitle Text on Top
          if (activeSubPair) {
            drawSubtitleCueOnCanvas(ctx, CANVAS_W, CANVAS_H, activeSubPair.cue, activeSubPair.cfg, {
              availableFonts: st.availableFonts
            });
          }
        } else {
          for (const ov of videoElementsRef.current.values()) ov.pause();
        }
      }
    }

    // 5. Base video volume, segment mute & smart ducking
    if (baseV && st.baseItem && st.segments.length > 0) {
      const curSeg = st.segments[Math.max(0, Math.min(st.segments.length - 1, activeSegIdxRef.current))];
      if (curSeg?.muted) {
        baseV.volume = 0;
      } else {
        const baseVol = st.compareOriginal ? 1.0 : st.originalVolume;
        const duckMult =
          !st.compareOriginal && st.smartDucking && duckingActive ? st.duckingFloorRatio : 1.0;
        baseV.volume = Math.max(0, Math.min(1, baseVol * duckMult));
      }
    }

    return true;
  }, [triggerAudioLayerPreview, stopAllActiveAudio]);

  const safeDrawFrameNow = useCallback((): boolean => {
    try {
      return drawFrameNow();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (lastDrawErrorRef.current !== msg) {
        lastDrawErrorRef.current = msg;
        // eslint-disable-next-line no-console
        console.error('[EffectsStage.drawFrameNow]', err);
        try {
          window.dramacut?.reportRendererError({
            source: 'EffectsStage.drawFrameNow',
            message: msg,
            stack: err instanceof Error ? err.stack : undefined
          });
        } catch {
          // ignore
        }
      }
      return false;
    }
  }, [drawFrameNow]);

  // Uninterrupted 60fps RAF loop while playing
  useEffect(() => {
    if (!isPlaying) return;
    lastOverlaySeekTargetRef.current.clear();
    let raf = 0;
    const loop = () => {
      const keepGoing = safeDrawFrameNow();
      if (keepGoing && renderStateRef.current.isPlaying) {
        raf = requestAnimationFrame(loop);
      }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [isPlaying, safeDrawFrameNow]);

  // Synchronous repaint on every visual prop change while paused -> ZERO flicker!
  useLayoutEffect(() => {
    if (!isPlaying) {
      safeDrawFrameNow();
    }
  }, [
    isPlaying,
    safeDrawFrameNow,
    baseItem,
    visualLayersSorted,
    subtitleConfig,
    liveCoverBox,
    liveSubY,
    aspectFit,
    compareOriginal,
    playhead,
    mediaTick,
    fontTick,
    availableFonts,
    editingTextLayerID,
    proxyMap
  ]);

  const resolveVisualLayerRect = useCallback(
    (l: EffectsLayer): { x: number; y: number; width: number; height: number } => {
      if (l.kind === 'media') {
        let overrideSize: { width: number; height: number } | null = null;
        if (l.mediaKind === 'image' && l.mediaPath) {
          const img = imageCacheRef.current.get(l.mediaPath);
          if (img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
            overrideSize = { width: img.naturalWidth, height: img.naturalHeight };
          }
        } else if (l.mediaKind === 'video') {
          const ovV = videoElementsRef.current.get(l.id);
          if (!(l.mediaWidth && l.mediaHeight) && ovV && ovV.videoWidth > 0 && ovV.videoHeight > 0) {
            overrideSize = { width: ovV.videoWidth, height: ovV.videoHeight };
          }
        }
        return resolveLayerContentPixelRect(l, CANVAS_W, CANVAS_H, overrideSize);
      }
      const baseRect = resolveLayerPixelRect(l, CANVAS_W, CANVAS_H);
      if (l.kind !== 'text') return baseRect;
      const ctx = canvasRef.current?.getContext('2d');
      if (!ctx) return baseRect;
      const layout = measureTextLayerLayout(ctx, CANVAS_W, CANVAS_H, l, { availableFonts });
      const bg = layout.bgRect;
      const minX = Math.min(baseRect.x, bg.x);
      const minY = Math.min(baseRect.y, bg.y);
      const maxX = Math.max(baseRect.x + baseRect.width, bg.x + bg.width);
      const maxY = Math.max(baseRect.y + baseRect.height, bg.y + bg.height);
      return {
        x: minX,
        y: minY,
        width: Math.max(12, maxX - minX),
        height: Math.max(12, maxY - minY)
      };
    },
    [availableFonts]
  );

  const hitTestVisualLayerAtClientPoint = (
    clientX: number,
    clientY: number
  ): (EffectsLayer & { hasOverride: boolean }) | null => {
    const stageEl = stageBoxRef.current;
    if (!stageEl || !baseItem) return null;
    const rect = stageEl.getBoundingClientRect();
    const px = ((clientX - rect.left) / rect.width) * CANVAS_W;
    const py = ((clientY - rect.top) / rect.height) * CANVAS_H;

    for (let i = visualLayersSorted.length - 1; i >= 0; i--) {
      const l = visualLayersSorted[i];
      if (!l.visible) continue;
      const rng = resolveLayerTimeRange(l, baseItem);
      if (rng.outOfBounds || playhead < rng.start || playhead > rng.end) continue;
      const anim = evaluateLayerTransformAtTime(l, rng, playhead);
      const lRect = resolveVisualLayerRect({ ...l, ...anim });
      if (px >= lRect.x && px <= lRect.x + lRect.width && py >= lRect.y && py <= lRect.y + lRect.height) {
        return l;
      }
    }
    return null;
  };

  const commitInlineTextEdit = () => {
    if (!editingTextLayerID) return;
    const targetID = editingTextLayerID;
    const draft = editingTextDraft;
    setEditingTextLayerID(null);
    const currentLayer = visualLayersSorted.find((l) => l.id === targetID);
    if (currentLayer && (currentLayer.text ?? '') !== draft) {
      onCommitLayerPatch(targetID, { text: draft });
    }
  };

  const handleStageDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!baseItem || compareOriginal) return;
    const hit = hitTestVisualLayerAtClientPoint(e.clientX, e.clientY);
    if (!hit || hit.kind !== 'text' || hit.locked) return;
    e.preventDefault();
    e.stopPropagation();
    if (isPlaying) onPausePlayback?.();
    onSelectLayer(hit.id);
    setEditingTextDraft(hit.text ?? '');
    setEditingTextLayerID(hit.id);
  };

  const handleStageMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (editingTextLayerID) return;
    const stageEl = stageBoxRef.current;
    if (!stageEl || !baseItem || compareOriginal) return;
    const rect = stageEl.getBoundingClientRect();

    const hit = hitTestVisualLayerAtClientPoint(e.clientX, e.clientY);

    if (!hit) {
      onSelectLayer(null);
      return;
    }

    onSelectLayer(hit.id);
    if (hit.locked) return;

    e.preventDefault();
    activeDragCleanupRef.current?.();
    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const hitRng = resolveLayerTimeRange(hit, baseItem);
    const hasKfs = Boolean(hit.keyframes && hit.keyframes.length > 0);
    const evalStart = hasKfs
      ? evaluateLayerTransformAtTime({ ...hit, enterAnim: 'none', exitAnim: 'none' }, hitRng, playhead)
      : { x: hit.x, y: hit.y, width: hit.width, height: hit.height, scale: hit.scale, opacity: hit.opacity };
    const origX = evalStart.x;
    const origY = evalStart.y;
    const origW = evalStart.width;
    const origH = evalStart.height;
    const startVisRect = resolveVisualLayerRect({ ...hit, ...evalStart });
    const startVisWPct = (startVisRect.width / CANVAS_W) * 100;
    const startVisHPct = (startVisRect.height / CANVAS_H) * 100;
    let latest = { x: origX, y: origY, width: origW, height: origH };

    const onMove = (ev: MouseEvent) => {
      const dxPct = ((ev.clientX - startClientX) / Math.max(1, rect.width)) * 100;
      const dyPct = ((ev.clientY - startClientY) / Math.max(1, rect.height)) * 100;
      const snapped = computeLayerStageDragPosition({
        rawX: origX + dxPct,
        rawY: origY + dyPct,
        visualWidthPct: startVisWPct,
        visualHeightPct: startVisHPct,
        disableSnap: ev.altKey
      });
      latest = {
        x: snapped.x,
        y: snapped.y,
        width: origW,
        height: origH
      };
      setLivePatch({
        layerID: hit!.id,
        x: latest.x,
        y: latest.y,
        width: latest.width,
        height: latest.height,
        snappedCenterX: snapped.snappedCenterX,
        snappedCenterY: snapped.snappedCenterY,
        snappedLeft: snapped.snappedLeft,
        snappedRight: snapped.snappedRight,
        snappedTop: snapped.snappedTop,
        snappedBottom: snapped.snappedBottom
      });
    };

    const cleanup = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onUp);
      if (activeDragCleanupRef.current === cleanup) activeDragCleanupRef.current = null;
      setLivePatch(null);
    };

    const onUp = () => {
      cleanup();
      if (Math.abs(latest.x - origX) > 0.04 || Math.abs(latest.y - origY) > 0.04) {
        if (hasKfs) {
          const localT = Math.max(0, playhead - hitRng.start);
          const nextKfs = upsertLayerKeyframe(hit!.keyframes, {
            time: localT,
            x: latest.x,
            y: latest.y,
            width: latest.width,
            height: latest.height,
            scale: evalStart.scale,
            opacity: evalStart.opacity
          });
          onCommitLayerPatch(hit!.id, {
            anchor: 'custom',
            x: latest.x,
            y: latest.y,
            keyframes: nextKfs
          });
        } else {
          onCommitLayerPatch(hit!.id, {
            anchor: 'custom',
            x: latest.x,
            y: latest.y
          });
        }
      }
    };

    activeDragCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onUp);
  };

  const startResizeSelected = (
    e: React.MouseEvent,
    layer: EffectsLayer,
    corner: 'nw' | 'ne' | 'sw' | 'se'
  ) => {
    e.stopPropagation();
    e.preventDefault();
    const stageEl = stageBoxRef.current;
    if (!stageEl || !baseItem || layer.locked) return;
    activeDragCleanupRef.current?.();
    const rect = stageEl.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const baseLayer = visualLayersSorted.find((x) => x.id === layer.id) ?? layer;
    const rng = resolveLayerTimeRange(baseLayer, baseItem);
    const hasKfs = Boolean(baseLayer.keyframes && baseLayer.keyframes.length > 0);
    const evalStart = hasKfs
      ? evaluateLayerTransformAtTime({ ...baseLayer, enterAnim: 'none', exitAnim: 'none' }, rng, playhead)
      : {
          x: baseLayer.x,
          y: baseLayer.y,
          width: baseLayer.width,
          height: baseLayer.height,
          scale: baseLayer.scale,
          opacity: baseLayer.opacity
        };
    const origW = evalStart.width;
    const origH = evalStart.height;
    const effScale = Math.max(0.1, Math.min(2.5, Number(evalStart.scale) || 1));
    const startVisRect = resolveVisualLayerRect({ ...baseLayer, ...evalStart });
    const visBaseW = Math.max(4, Math.min(100, (startVisRect.width / effScale / CANVAS_W) * 100));
    const visBaseH = Math.max(2, Math.min(100, (startVisRect.height / effScale / CANVAS_H) * 100));
    let latestW = origW;
    let latestH = origH;

    const onMove = (ev: MouseEvent) => {
      const dx = ((ev.clientX - startX) / Math.max(1, rect.width)) * 100;
      const dy = ((ev.clientY - startY) / Math.max(1, rect.height)) * 100;
      const sx = corner === 'ne' || corner === 'se' ? 1 : -1;
      const sy = corner === 'sw' || corner === 'se' ? 1 : -1;
      if (baseLayer.kind === 'media') {
        const relX = (dx * sx * 2) / Math.max(1, visBaseW);
        const relY = (dy * sy * 2) / Math.max(1, visBaseH);
        const rel = Math.abs(relX) >= Math.abs(relY) ? relX : relY;
        const maxFactor = Math.min(100 / visBaseW, 100 / visBaseH);
        const minFactor = Math.min(maxFactor, Math.max(4 / visBaseW, 2 / visBaseH));
        const factor = Math.max(minFactor, Math.min(maxFactor, 1 + rel));
        latestW = Number(Math.max(4, Math.min(100, visBaseW * factor)).toFixed(1));
        latestH = Number(Math.max(2, Math.min(100, visBaseH * factor)).toFixed(1));
      } else {
        latestW = Number(Math.max(8, Math.min(100, origW + dx * sx * 2)).toFixed(1));
        latestH = Number(Math.max(2, Math.min(100, origH + dy * sy * 2)).toFixed(1));
      }
      setLivePatch({
        layerID: baseLayer.id,
        x: evalStart.x,
        y: evalStart.y,
        width: latestW,
        height: latestH,
        snappedCenterX: false
      });
    };

    const cleanup = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onUp);
      if (activeDragCleanupRef.current === cleanup) activeDragCleanupRef.current = null;
      setLivePatch(null);
    };

    const onUp = () => {
      cleanup();
      if (Math.abs(latestW - origW) > 0.3 || Math.abs(latestH - origH) > 0.3) {
        if (hasKfs) {
          const localT = Math.max(0, playhead - rng.start);
          const nextKfs = upsertLayerKeyframe(baseLayer.keyframes, {
            time: localT,
            x: evalStart.x,
            y: evalStart.y,
            width: latestW,
            height: latestH,
            scale: evalStart.scale,
            opacity: evalStart.opacity
          });
          onCommitLayerPatch(baseLayer.id, {
            width: latestW,
            height: latestH,
            keyframes: nextKfs
          });
        } else {
          onCommitLayerPatch(baseLayer.id, { width: latestW, height: latestH });
        }
      }
    };

    activeDragCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onUp);
  };

  const selectedLayerOverlay = useMemo(() => {
    if (!baseItem || !selectedLayerID || compareOriginal) return null;
    const l = visualLayersSorted.find((x) => x.id === selectedLayerID);
    if (!l || !l.visible) return null;
    const rng = resolveLayerTimeRange(l, baseItem);
    if (rng.outOfBounds || playhead < rng.start || playhead > rng.end) return null;
    const anim = evaluateLayerTransformAtTime(l, rng, playhead);
    const evaluatedLayer =
      livePatch && livePatch.layerID === l.id
        ? { ...l, ...anim, x: livePatch.x, y: livePatch.y, width: livePatch.width, height: livePatch.height }
        : { ...l, ...anim };
    const pxRect = resolveVisualLayerRect(evaluatedLayer);
    return {
      layer: evaluatedLayer,
      leftPct: (pxRect.x / CANVAS_W) * 100,
      topPct: (pxRect.y / CANVAS_H) * 100,
      widthPct: (pxRect.width / CANVAS_W) * 100,
      heightPct: (pxRect.height / CANVAS_H) * 100
    };
  }, [baseItem, selectedLayerID, compareOriginal, visualLayersSorted, playhead, livePatch, resolveVisualLayerRect, fontTick, mediaTick]);

  const activeSlotLabel = useMemo(() => {
    if (!baseItem?.slotSpans || baseItem.slotSpans.length === 0) return null;
    const hit = baseItem.slotSpans.find((s) => playhead >= s.start && playhead <= s.end);
    return hit?.name ?? null;
  }, [baseItem, playhead]);

  // Windowed decoder mounting: never mount hidden layers or far-off layers, cap at 8 concurrent hardware decoders (BUG-052)
  const decoderWindowBucket = Math.floor(playhead * 2) / 2;
  const videoLayersToMount = useMemo(() => {
    const WINDOW_BEFORE = 3.5;
    const WINDOW_AFTER = 2.0;
    const MAX_CONCURRENT_VIDEO_DECODERS = 8;
    const candidates = visualLayersSorted.filter((l) => {
      if (!l.visible) return false;
      if (l.kind !== 'media' || l.mediaKind !== 'video' || !l.mediaPath || !proxyMap[l.mediaPath]) {
        return false;
      }
      if (!baseItem) return true;
      const rng = resolveLayerTimeRange(l, baseItem);
      if (rng.outOfBounds) return false;
      return decoderWindowBucket >= rng.start - WINDOW_BEFORE && decoderWindowBucket <= rng.end + WINDOW_AFTER;
    });
    if (candidates.length <= MAX_CONCURRENT_VIDEO_DECODERS) return candidates;
    return candidates
      .slice()
      .sort((a, b) => {
        if (!baseItem) return b.zIndex - a.zIndex;
        const ra = resolveLayerTimeRange(a, baseItem);
        const rb = resolveLayerTimeRange(b, baseItem);
        const da =
          decoderWindowBucket < ra.start
            ? ra.start - decoderWindowBucket
            : decoderWindowBucket > ra.end
              ? decoderWindowBucket - ra.end
              : 0;
        const db =
          decoderWindowBucket < rb.start
            ? rb.start - decoderWindowBucket
            : decoderWindowBucket > rb.end
              ? decoderWindowBucket - rb.end
              : 0;
        if (da !== db) return da - db;
        return b.zIndex - a.zIndex;
      })
      .slice(0, MAX_CONCURRENT_VIDEO_DECODERS);
  }, [visualLayersSorted, proxyMap, baseItem, decoderWindowBucket]);

  const registerOverlayVideo = useCallback((layerID: string, el: HTMLVideoElement | null) => {
    if (el) {
      videoElementsRef.current.set(layerID, el);
    } else {
      videoElementsRef.current.delete(layerID);
      lastOverlaySeekTargetRef.current.delete(layerID);
    }
  }, []);

  const handleOverlayMediaReady = useCallback(() => {
    setMediaTick((n) => n + 1);
  }, []);

  const parseStageDropPayload = (e: React.DragEvent): EffectsDragPayload | null => {
    if (draggingEffect) return draggingEffect;
    const raw = e.dataTransfer.getData(EFFECTS_DRAG_MIME);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as EffectsDragPayload;
    } catch {
      return null;
    }
  };

  const handleStageDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    const isEffectDrag =
      Boolean(draggingEffect) || e.dataTransfer.types.includes(EFFECTS_DRAG_MIME);
    if (!isEffectDrag) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
    const stageEl = stageBoxRef.current;
    if (!stageEl) return;
    const rect = stageEl.getBoundingClientRect();
    let x = Math.max(0, Math.min(100, ((e.clientX - rect.left) / Math.max(1, rect.width)) * 100));
    const y = Math.max(0, Math.min(100, ((e.clientY - rect.top) / Math.max(1, rect.height)) * 100));
    const snappedCenterX = Math.abs(x - 50) < 2.8;
    if (snappedCenterX) x = 50;
    setStageDropHover({
      x: Number(x.toFixed(1)),
      y: Number(y.toFixed(1)),
      snappedCenterX
    });
  };

  const handleStageDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setStageDropHover(null);
  };

  const handleStageDrop = (e: React.DragEvent<HTMLDivElement>) => {
    const payload = parseStageDropPayload(e);
    if (!payload) return;
    e.preventDefault();
    e.stopPropagation();
    const stageEl = stageBoxRef.current;
    let x = 50;
    let y = 50;
    if (stageEl) {
      const rect = stageEl.getBoundingClientRect();
      x = Math.max(0, Math.min(100, ((e.clientX - rect.left) / Math.max(1, rect.width)) * 100));
      y = Math.max(0, Math.min(100, ((e.clientY - rect.top) / Math.max(1, rect.height)) * 100));
      if (Math.abs(x - 50) < 2.8) x = 50;
    }
    setStageDropHover(null);
    onDropEffectOnStage(payload, { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) });
  };

  const isDraggingAudio =
    draggingEffect != null &&
    ((draggingEffect.kind === 'builtin' && draggingEffect.builtinKind === 'audio') ||
      (draggingEffect.kind === 'mediaFile' && draggingEffect.file.kind === 'audio'));

  const editingTextOverlay = useMemo(() => {
    if (!baseItem || !editingTextLayerID || compareOriginal) return null;
    const l = visualLayersSorted.find((x) => x.id === editingTextLayerID && x.kind === 'text');
    if (!l) return null;
    const rng = resolveLayerTimeRange(l, baseItem);
    const evaluated =
      l.keyframes && l.keyframes.length > 0
        ? { ...l, ...evaluateLayerTransformAtTime({ ...l, enterAnim: 'none', exitAnim: 'none' }, rng, playhead) }
        : l;
    const pxRect = resolveLayerPixelRect(evaluated, CANVAS_W, CANVAS_H);
    const { cssStack } = resolveTextFontStack(l, availableFonts);
    return {
      layer: evaluated,
      cssStack,
      leftPct: Math.max(2, Math.min(92, (pxRect.x / CANVAS_W) * 100)),
      topPct: Math.max(2, Math.min(86, (pxRect.y / CANVAS_H) * 100)),
      widthPct: Math.max(22, Math.min(96, (pxRect.width / CANVAS_W) * 100)),
      heightPct: Math.max(10, Math.min(80, (pxRect.height / CANVAS_H) * 100))
    };
  }, [baseItem, editingTextLayerID, compareOriginal, visualLayersSorted, availableFonts, playhead]);

  return (
    <div
      ref={stageBoxRef}
      onMouseDown={handleStageMouseDown}
      onDoubleClick={handleStageDoubleClick}
      onDragOver={handleStageDragOver}
      onDragLeave={handleStageDragLeave}
      onDrop={handleStageDrop}
      style={{
        position: 'relative',
        height: '100%',
        maxHeight: '100%',
        aspectRatio: '9 / 16',
        maxWidth: '100%',
        background: '#05070B',
        borderRadius: 10,
        overflow: 'hidden',
        border: stageDropHover
          ? '2px dashed var(--accent)'
          : draggingEffect
            ? '1.5px dashed color-mix(in srgb, var(--accent) 55%, transparent)'
            : '1px solid var(--border)',
        cursor: 'default',
        userSelect: 'none'
      }}
    >
      {/* Full-size warm hardware-decoded base video sits directly behind opaque composited canvas */}
      {baseItem ? (
        <video
          ref={baseVideoRef}
          crossOrigin="anonymous"
          playsInline
          preload="auto"
          onLoadedMetadata={(e) => {
            const v = e.currentTarget;
            if (!v.getAttribute('src')) return;
            const st = renderStateRef.current;
            let mappedSourceTime: number | null = null;
            if (st.segments.length > 0) {
              const mapped = timelineToSourceTime(st.segments, st.playhead);
              activeSegIdxRef.current = mapped.segmentIndex;
              mappedSourceTime = mapped.sourceTime;
              try {
                const effR = Math.max(
                  0.25,
                  Math.min(4, mapped.playbackRate * Math.max(0.25, Math.min(4, Number(st.playbackSpeed) || 1)))
                );
                if (Math.abs(v.playbackRate - effR) > 0.005) {
                  v.playbackRate = effR;
                }
              } catch {
                // ignore
              }
            }
            const target = pendingSeekTimeRef.current ?? mappedSourceTime;
            pendingSeekTimeRef.current = null;
            if (target != null && Math.abs(v.currentTime - target) > 0.015) {
              try {
                v.currentTime = target;
              } catch {
                // ignore
              }
            }
            if (st.isPlaying && v.paused && !v.ended) {
              void v.play().catch(() => undefined);
            }
            setMediaTick((n) => n + 1);
          }}
          onLoadedData={(e) => {
            const v = e.currentTarget;
            if (!v.getAttribute('src')) return;
            safeDrawFrameNow();
            if (
              renderStateRef.current.isPlaying &&
              v.paused &&
              !v.ended &&
              pendingSeekTimeRef.current == null
            ) {
              void v.play().catch(() => undefined);
            }
            setMediaTick((n) => n + 1);
          }}
          onCanPlay={(e) => {
            const v = e.currentTarget;
            if (!v.getAttribute('src')) return;
            safeDrawFrameNow();
            if (
              renderStateRef.current.isPlaying &&
              v.paused &&
              !v.ended &&
              pendingSeekTimeRef.current == null
            ) {
              void v.play().catch(() => undefined);
            }
            setMediaTick((n) => n + 1);
          }}
          onSeeked={(e) => {
            const v = e.currentTarget;
            if (!v.getAttribute('src')) return;
            safeDrawFrameNow();
            if (pendingSeekTimeRef.current != null) {
              const nextTarget = pendingSeekTimeRef.current;
              pendingSeekTimeRef.current = null;
              if (Math.abs(v.currentTime - nextTarget) > 0.015) {
                try {
                  v.currentTime = nextTarget;
                  return;
                } catch {
                  // ignore
                }
              }
            }
            if (renderStateRef.current.isPlaying && v.paused && !v.ended) {
              void v.play().catch(() => undefined);
            }
            setMediaTick((n) => n + 1);
          }}
          onError={(e) => {
            pendingSeekTimeRef.current = null;
            if (e.currentTarget.getAttribute('src') && renderStateRef.current.isPlaying) {
              onPausePlayback?.();
            }
          }}
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            objectFit: 'contain',
            pointerEvents: 'none',
            zIndex: 1
          }}
        />
      ) : (
        <div
          style={{
            width: '100%',
            height: '100%',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--text-tertiary)',
            fontSize: 12,
            textAlign: 'center',
            padding: 18,
            gap: 8
          }}
        >
          <div>从左侧「视频」导入 1 条或多条视频、从混剪台发送，或拖入本地 MP4</div>
          <div style={{ fontSize: 11, opacity: 0.75 }}>
            支持单条/多条统一套用特效模板、拖拽定位、隐私打码与底部多轨轻剪辑
          </div>
        </div>
      )}

      {/* Warm overlay video decoders */}
      {videoLayersToMount.map((l) => (
        <OverlayVideoElement
          key={l.id}
          layerID={l.id}
          src={proxyMap[l.mediaPath!]}
          onRegister={registerOverlayVideo}
          onMediaReady={handleOverlayMediaReady}
        />
      ))}

      {/* Live 9:16 Composited Canvas */}
      <canvas
        ref={canvasRef}
        width={CANVAS_W}
        height={CANVAS_H}
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          pointerEvents: 'none',
          zIndex: 2
        }}
      />

      {/* Platform Safe Zone & Subtitle Guides */}
      {showSafeZone && baseItem && (
        <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 4 }}>
          <div
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              height: '8%',
              borderBottom: '1px dashed rgba(56, 222, 194, 0.5)',
              background: 'rgba(56, 222, 194, 0.06)',
              display: 'flex',
              alignItems: 'flex-end',
              justifyContent: 'center',
              fontSize: 9.5,
              color: 'rgba(56, 222, 194, 0.85)',
              paddingBottom: 2
            }}
          >
            顶部安全区
          </div>
          <div
            style={{
              position: 'absolute',
              right: 4,
              top: '44%',
              bottom: '22%',
              width: '13%',
              border: '1px dashed rgba(56, 222, 194, 0.45)',
              borderRadius: 6,
              background: 'rgba(56, 222, 194, 0.05)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              writingMode: 'vertical-rl',
              fontSize: 9,
              color: 'rgba(56, 222, 194, 0.8)'
            }}
          >
            互动图标区
          </div>
          <div
            style={{
              position: 'absolute',
              bottom: 0,
              left: 0,
              right: 0,
              height: '16%',
              borderTop: '1px dashed rgba(247, 99, 112, 0.55)',
              background: 'rgba(247, 99, 112, 0.07)',
              display: 'flex',
              alignItems: 'flex-start',
              justifyContent: 'center',
              fontSize: 9.5,
              color: 'rgba(247, 99, 112, 0.9)',
              paddingTop: 2
            }}
          >
            底部字幕/文案高频区
          </div>
        </div>
      )}

      {/* Center & Edge Snap Guide Lines */}
      {(livePatch?.snappedCenterX || liveCoverBox?.snappedCenterX) && (
        <div
          style={{
            position: 'absolute',
            left: '50%',
            top: 0,
            bottom: 0,
            width: 1,
            background: 'var(--accent)',
            zIndex: 6,
            pointerEvents: 'none'
          }}
        />
      )}
      {livePatch?.snappedCenterY && (
        <div
          style={{
            position: 'absolute',
            top: '50%',
            left: 0,
            right: 0,
            height: 1,
            background: 'var(--accent)',
            zIndex: 6,
            pointerEvents: 'none'
          }}
        />
      )}
      {livePatch?.snappedTop && (
        <div
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            height: 2,
            background: 'var(--accent)',
            zIndex: 6,
            pointerEvents: 'none'
          }}
        />
      )}
      {livePatch?.snappedBottom && (
        <div
          style={{
            position: 'absolute',
            bottom: 0,
            left: 0,
            right: 0,
            height: 2,
            background: 'var(--accent)',
            zIndex: 6,
            pointerEvents: 'none'
          }}
        />
      )}
      {livePatch?.snappedLeft && (
        <div
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            bottom: 0,
            width: 2,
            background: 'var(--accent)',
            zIndex: 6,
            pointerEvents: 'none'
          }}
        />
      )}
      {livePatch?.snappedRight && (
        <div
          style={{
            position: 'absolute',
            right: 0,
            top: 0,
            bottom: 0,
            width: 2,
            background: 'var(--accent)',
            zIndex: 6,
            pointerEvents: 'none'
          }}
        />
      )}

      {/* Interactive Subtitle Original Cover Mask Box (Drag & 4-Corner Resize on Canvas!) */}
      {(() => {
        if (compareOriginal || editingTextOverlay || !baseItem || !subtitleConfig?.enabled) {
          return null;
        }
        const activeCue = getActiveSubtitleCueAtTime(baseItem.subtitleCues, subtitleConfig, playhead);
        const showCover =
          Boolean(activeCue?.coverOriginal) &&
          (selectedSubtitleCueID === activeCue?.id || showSubtitleCoverGuides);
        if (!activeCue || !showCover) return null;

        const curBox = liveCoverBox ?? resolveSubtitleCoverBox(activeCue, subtitleConfig);
        const leftPct = curBox.x - curBox.width / 2;
        const topPct = curBox.y - curBox.height / 2;
        const isPerCue = Boolean(activeCue.coverBox);

        const commitBox = (box: SubtitleCoverBox) => {
          if (isPerCue) {
            onUpdateSubtitleCue?.(activeCue.id, { coverBox: box });
          } else {
            onUpdateSubtitleConfig?.({
              coverX: box.x,
              coverY: box.y,
              coverWidth: box.width,
              coverHeight: box.height
            });
          }
        };

        const startDragCover = (
          ev: React.MouseEvent,
          mode: 'move' | 'nw' | 'ne' | 'sw' | 'se'
        ) => {
          ev.stopPropagation();
          ev.preventDefault();
          const el = stageBoxRef.current;
          if (!el) return;
          activeDragCleanupRef.current?.();
          const rect = el.getBoundingClientRect();
          const startClientX = ev.clientX;
          const startClientY = ev.clientY;
          const orig = { ...curBox };
          let latest: SubtitleCoverBox = { ...orig };

          const onMove = (mv: MouseEvent) => {
            const dxPct = ((mv.clientX - startClientX) / Math.max(1, rect.width)) * 100;
            const dyPct = ((mv.clientY - startClientY) / Math.max(1, rect.height)) * 100;
            let nx = orig.x;
            let ny = orig.y;
            let nw = orig.width;
            let nh = orig.height;
            let snapped = false;

            if (mode === 'move') {
              nx = Math.max(5, Math.min(95, orig.x + dxPct));
              ny = Math.max(5, Math.min(96, orig.y + dyPct));
              if (Math.abs(nx - 50) <= 1.8) {
                nx = 50;
                snapped = true;
              }
            } else {
              const signX = mode.includes('e') ? 1 : -1;
              const signY = mode.includes('s') ? 1 : -1;
              nw = Math.max(12, Math.min(100, orig.width + dxPct * signX * 2));
              nh = Math.max(3, Math.min(42, orig.height + dyPct * signY * 2));
            }
            latest = {
              x: Number(nx.toFixed(1)),
              y: Number(ny.toFixed(1)),
              width: Number(nw.toFixed(1)),
              height: Number(nh.toFixed(1))
            };
            setLiveCoverBox({ ...latest, snappedCenterX: snapped });
          };

          const cleanup = () => {
            window.removeEventListener('mousemove', onMove);
            window.removeEventListener('mouseup', onUp);
            window.removeEventListener('blur', onUp);
            if (activeDragCleanupRef.current === cleanup) activeDragCleanupRef.current = null;
            setLiveCoverBox(null);
          };

          const onUp = () => {
            cleanup();
            if (
              Math.abs(latest.x - orig.x) > 0.2 ||
              Math.abs(latest.y - orig.y) > 0.2 ||
              Math.abs(latest.width - orig.width) > 0.2 ||
              Math.abs(latest.height - orig.height) > 0.2
            ) {
              commitBox(latest);
            }
          };

          activeDragCleanupRef.current = cleanup;
          window.addEventListener('mousemove', onMove);
          window.addEventListener('mouseup', onUp);
          window.addEventListener('blur', onUp);
        };

        return (
          <div
            onMouseDown={(ev) => startDragCover(ev, 'move')}
            title="拖动紫框或四角对齐视频原有硬字幕位置"
            style={{
              position: 'absolute',
              left: `${leftPct}%`,
              top: `${topPct}%`,
              width: `${curBox.width}%`,
              height: `${curBox.height}%`,
              border: '1.5px dashed #C084FC',
              borderRadius: 4,
              background: 'rgba(168, 85, 247, 0.08)',
              boxShadow: '0 0 0 1px rgba(0, 0, 0, 0.45)',
              cursor: 'move',
              zIndex: 6
            }}
          >
            <div
              style={{
                position: 'absolute',
                top: -18,
                left: 0,
                background: '#9333EA',
                color: '#FFFFFF',
                fontSize: 9.5,
                fontWeight: 600,
                padding: '1px 6px',
                borderRadius: 4,
                whiteSpace: 'nowrap',
                pointerEvents: 'none'
              }}
            >
              原字幕遮盖框{isPerCue ? '(本句)' : ''} · 拖框对齐原字
            </div>
            {(['nw', 'ne', 'sw', 'se'] as const).map((corner) => (
              <div
                key={corner}
                onMouseDown={(ev) => startDragCover(ev, corner)}
                style={{
                  position: 'absolute',
                  width: 9,
                  height: 9,
                  borderRadius: 2,
                  background: '#FFFFFF',
                  border: '1.5px solid #A855F7',
                  cursor: corner === 'nw' || corner === 'se' ? 'nwse-resize' : 'nesw-resize',
                  left: corner.includes('w') ? -5 : undefined,
                  right: corner.includes('e') ? -5 : undefined,
                  top: corner.includes('n') ? -5 : undefined,
                  bottom: corner.includes('s') ? -5 : undefined
                }}
              />
            ))}
          </div>
        );
      })()}

      {/* Draggable Subtitle Vertical Position Pill (when subtitle cue is active & selected) */}
      {(() => {
        if (compareOriginal || editingTextOverlay || !baseItem || !subtitleConfig?.enabled) {
          return null;
        }
        const activeCue = getActiveSubtitleCueAtTime(baseItem.subtitleCues, subtitleConfig, playhead);
        if (!activeCue || (!showSubtitleCoverGuides && selectedSubtitleCueID !== activeCue.id)) {
          return null;
        }
        if (activeCue.coverOriginal) return null; // avoid handle collision with cover box above
        const yPct = liveSubY ?? (activeCue.yOverride ?? subtitleConfig.y);

        const startDragSubY = (ev: React.MouseEvent) => {
          ev.stopPropagation();
          ev.preventDefault();
          const el = stageBoxRef.current;
          if (!el) return;
          activeDragCleanupRef.current?.();
          const rect = el.getBoundingClientRect();
          const startClientY = ev.clientY;
          const origY = yPct;
          const hasPerCueY = activeCue.yOverride != null;
          let latestY = origY;
          const onMove = (mv: MouseEvent) => {
            const dyPct = ((mv.clientY - startClientY) / Math.max(1, rect.height)) * 100;
            latestY = Number(Math.max(8, Math.min(95, origY + dyPct)).toFixed(1));
            setLiveSubY(latestY);
          };
          const cleanup = () => {
            window.removeEventListener('mousemove', onMove);
            window.removeEventListener('mouseup', onUp);
            window.removeEventListener('blur', onUp);
            if (activeDragCleanupRef.current === cleanup) activeDragCleanupRef.current = null;
            setLiveSubY(null);
          };
          const onUp = () => {
            cleanup();
            if (Math.abs(latestY - origY) > 0.2) {
              if (hasPerCueY) {
                onUpdateSubtitleCue?.(activeCue.id, { yOverride: latestY });
              } else {
                onUpdateSubtitleConfig?.({ y: latestY });
              }
            }
          };
          activeDragCleanupRef.current = cleanup;
          window.addEventListener('mousemove', onMove);
          window.addEventListener('mouseup', onUp);
          window.addEventListener('blur', onUp);
        };

        return (
          <div
            onMouseDown={startDragSubY}
            title="上下拖动调整字幕垂直高度"
            style={{
              position: 'absolute',
              left: '50%',
              top: `${yPct}%`,
              transform: 'translate(-50%, -50%)',
              width: `${Math.min(92, subtitleConfig.width)}%`,
              height: '7%',
              border: '1px dashed rgba(56, 222, 194, 0.7)',
              borderRadius: 4,
              cursor: 'ns-resize',
              zIndex: 5
            }}
          >
            <div
              style={{
                position: 'absolute',
                top: -17,
                right: 0,
                background: 'rgba(14, 18, 24, 0.85)',
                border: '1px solid var(--accent)',
                color: 'var(--accent)',
                fontSize: 9.5,
                fontWeight: 600,
                padding: '0 5px',
                borderRadius: 4,
                whiteSpace: 'nowrap',
                pointerEvents: 'none'
              }}
            >
              字幕 Y:{Math.round(yPct)}% · 上下拖动
            </div>
          </div>
        );
      })()}

      {/* Selected Layer Interactive Selection Box & Corner Resize Handles */}
      {selectedLayerOverlay && !editingTextOverlay && (
        <div
          style={{
            position: 'absolute',
            left: `${selectedLayerOverlay.leftPct}%`,
            top: `${selectedLayerOverlay.topPct}%`,
            width: `${selectedLayerOverlay.widthPct}%`,
            height: `${selectedLayerOverlay.heightPct}%`,
            boxSizing: 'border-box',
            border: '1.5px solid var(--accent)',
            borderRadius: 4,
            boxShadow: '0 0 0 1px rgba(0,0,0,0.45)',
            zIndex: 5,
            pointerEvents: 'none'
          }}
        >
          <div
            style={{
              position: 'absolute',
              ...(selectedLayerOverlay.topPct < 5
                ? selectedLayerOverlay.topPct + selectedLayerOverlay.heightPct < 93
                  ? { top: 'calc(100% + 4px)' }
                  : { top: 2 }
                : { top: -19 }),
              left: 0,
              background: 'var(--accent)',
              color: 'var(--accent-contrast)',
              fontSize: 10,
              fontWeight: 600,
              padding: '1px 6px',
              borderRadius: 4,
              whiteSpace: 'nowrap'
            }}
          >
            {selectedLayerOverlay.layer.name} ({Number(selectedLayerOverlay.layer.x.toFixed(1))}%,{' '}
            {Number(selectedLayerOverlay.layer.y.toFixed(1))}%)
            {selectedLayerOverlay.layer.kind === 'text' && !selectedLayerOverlay.layer.locked
              ? ' · 双击改字'
              : ''}
          </div>
          {!selectedLayerOverlay.layer.locked &&
            (['nw', 'ne', 'sw', 'se'] as const).map((corner) => (
              <div
                key={corner}
                onMouseDown={(ev) => startResizeSelected(ev, selectedLayerOverlay.layer, corner)}
                style={{
                  position: 'absolute',
                  width: 9,
                  height: 9,
                  borderRadius: 2,
                  background: '#FFFFFF',
                  border: '1.5px solid var(--accent)',
                  pointerEvents: 'auto',
                  cursor: corner === 'nw' || corner === 'se' ? 'nwse-resize' : 'nesw-resize',
                  left: corner.includes('w') ? -5 : undefined,
                  right: corner.includes('e') ? -5 : undefined,
                  top: corner.includes('n') ? -5 : undefined,
                  bottom: corner.includes('s') ? -5 : undefined
                }}
              />
            ))}
        </div>
      )}

      {/* Inline Double-Click Text Editor Overlay */}
      {editingTextOverlay && (
        <div
          onMouseDown={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            left: `${editingTextOverlay.leftPct}%`,
            top: `${editingTextOverlay.topPct}%`,
            width: `${editingTextOverlay.widthPct}%`,
            minHeight: `${editingTextOverlay.heightPct}%`,
            zIndex: 10,
            display: 'flex',
            flexDirection: 'column',
            gap: 4
          }}
        >
          <textarea
            ref={inlineTextInputRef}
            value={editingTextDraft}
            onChange={(e) => setEditingTextDraft(e.target.value)}
            onBlur={commitInlineTextEdit}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setEditingTextLayerID(null);
              } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                commitInlineTextEdit();
              }
            }}
            rows={Math.max(2, Math.min(5, editingTextDraft.replace(/\r\n?/g, '\n').split('\n').length + 1))}
            style={{
              width: '100%',
              minHeight: 44,
              padding: '6px 8px',
              borderRadius: 6,
              border: '2px solid var(--accent)',
              background: resolveContrastingTextEditorBg(editingTextOverlay.layer.textColor),
              color: editingTextOverlay.layer.textColor || '#FFFFFF',
              fontFamily: editingTextOverlay.cssStack,
              fontWeight: editingTextOverlay.layer.fontBold ? 800 : 500,
              fontStyle: editingTextOverlay.layer.fontItalic ? 'italic' : 'normal',
              fontSize: Math.max(12, Math.min(26, Math.round((editingTextOverlay.layer.fontSize ?? 30) * 0.34))),
              textAlign: editingTextOverlay.layer.textAlign ?? 'center',
              lineHeight: editingTextOverlay.layer.lineHeight ?? 1.32,
              resize: 'none',
              outline: 'none',
              boxShadow: '0 8px 24px rgba(0,0,0,0.55)'
            }}
          />
          <div
            style={{
              alignSelf: 'center',
              fontSize: 9.5,
              padding: '1px 7px',
              borderRadius: 999,
              background: 'rgba(11, 16, 26, 0.88)',
              color: 'var(--accent)',
              border: '1px solid var(--border)',
              pointerEvents: 'none'
            }}
          >
            点击空白处或 ⌘/Ctrl+Enter 完成 · Esc 取消
          </div>
        </div>
      )}

      {/* Active Stitch Slot Badge */}
      {activeSlotLabel && (
        <div
          style={{
            position: 'absolute',
            top: 8,
            left: 8,
            zIndex: 6,
            background: 'rgba(14, 18, 24, 0.82)',
            border: '1px solid var(--accent)',
            color: 'var(--accent)',
            fontSize: 10,
            fontWeight: 600,
            padding: '2px 8px',
            borderRadius: 999,
            pointerEvents: 'none'
          }}
        >
          {activeSlotLabel}
        </div>
      )}

      {compareOriginal && (
        <div
          style={{
            position: 'absolute',
            top: 10,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 8,
            background: 'rgba(0,0,0,0.72)',
            color: '#fff',
            fontSize: 11,
            fontWeight: 600,
            padding: '3px 10px',
            borderRadius: 999,
            pointerEvents: 'none'
          }}
        >
          原片对比（未叠加特效）
        </div>
      )}

      {/* Drag-and-Drop Placement Reticle Overlay */}
      {stageDropHover && (
        <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 9 }}>
          {stageDropHover.snappedCenterX && !isDraggingAudio && (
            <div
              style={{
                position: 'absolute',
                left: '50%',
                top: 0,
                bottom: 0,
                width: 1,
                background: 'var(--accent)'
              }}
            />
          )}
          {isDraggingAudio ? (
            <div
              style={{
                position: 'absolute',
                top: '50%',
                left: '50%',
                transform: 'translate(-50%, -50%)',
                background: 'rgba(14, 18, 24, 0.88)',
                border: '1px solid #EC4899',
                color: '#F472B6',
                fontSize: 11.5,
                fontWeight: 600,
                padding: '6px 12px',
                borderRadius: 999,
                whiteSpace: 'nowrap'
              }}
            >
              松手添加到独立音效轨（当前时刻）
            </div>
          ) : (
            <div
              style={{
                position: 'absolute',
                left: `${stageDropHover.x}%`,
                top: `${stageDropHover.y}%`,
                transform: 'translate(-50%, -50%)',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 4
              }}
            >
              <div
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: '50%',
                  border: '2px solid var(--accent)',
                  background: 'color-mix(in srgb, var(--accent) 20%, transparent)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center'
                }}
              >
                <div style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--accent)' }} />
              </div>
              <div
                style={{
                  background: 'var(--accent)',
                  color: 'var(--accent-contrast)',
                  fontSize: 10,
                  fontWeight: 700,
                  padding: '2px 7px',
                  borderRadius: 999,
                  whiteSpace: 'nowrap',
                  boxShadow: '0 4px 12px rgba(0,0,0,0.4)'
                }}
              >
                松手落位：{draggingEffect?.label ?? '特效'} ({Math.round(stageDropHover.x)}%,{' '}
                {Math.round(stageDropHover.y)}%)
              </div>
            </div>
          )}
        </div>
      )}

      {preparingCount > 0 && (
        <div
          style={{
            position: 'absolute',
            bottom: 10,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 8,
            background: 'rgba(14,18,24,0.85)',
            color: 'var(--accent)',
            fontSize: 10.5,
            padding: '3px 10px',
            borderRadius: 999,
            border: '1px solid var(--border)'
          }}
        >
          正在转码透明通道预览代理…
        </div>
      )}
    </div>
  );
};
