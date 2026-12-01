import React, { useEffect, useMemo, useRef, useState } from 'react';
import { getPalette, resolveIsDark, type StudioPalette } from '@shared/theme';
import { drawLayerOverlayToCanvas, drawSubtitleCueOnCanvas } from '@shared/effects-v2';
import {
  isComposingEvent,
  isEditableKeyboardTarget,
  isPrimaryMod,
  matchPhysicalKey
} from '@shared/shortcuts';
import {
  ensureFontLoadedForLayer,
  syncEffectsFontsWithDocument
} from './utils/effectsFontLoader';
import {
  getCurrentProject,
  requestConfirm,
  runStudioAction,
  useStudioStore,
  type StudioUIState
} from './store/useStudioStore';
import { TopBar } from './components/TopBar';
import { BrandIcon } from './components/BrandIcon';
import { LeftRail } from './components/LeftRail';
import { StatusBar } from './components/StatusBar';
import { MontageWorkbench } from './components/MontageWorkbench';
import { TrimModal } from './components/TrimModal';
import { EffectsWorkbench } from './components/EffectsWorkbench';
import { StitchWorkbench } from './components/StitchWorkbench';
import { MediaLibraryView } from './components/MediaLibraryView';
import { MyProjectsView } from './components/MyProjectsView';
import { SettingsModal } from './components/SettingsModal';
import { AppModals } from './components/Modals';
import { ErrorBoundary } from './components/ErrorBoundary';

const MODULE_LABELS: Record<string, string> = {
  montage: '混剪台',
  effects: '特效台',
  stitch: '拼接台',
  mediaLibrary: '素材库',
  projects: '我的项目'
};

function hasBlockingGlobalModal(state: StudioUIState): boolean {
  const issueModalVisible =
    Boolean(state.snapshot?.issue) && !(state.snapshot?.locked && state.lockedModalDismissed);
  if (
    state.confirmDialog ||
    state.showSettingsModal ||
    state.showNewProjectModal ||
    state.renameProjectTarget ||
    state.showAnalysisModal ||
    state.showBatchExportModal ||
    state.trimTarget ||
    state.editEpisodeSourceID ||
    state.exportPlayerRecord ||
    state.stitchTrimTarget ||
    state.stitchMontagePickerSlotID ||
    state.stitchLibraryPickerSlotID ||
    state.stitchExportPickerSlotID ||
    state.stitchSaveToPoolTarget ||
    state.stitchSharedPoolImportOpen ||
    state.effectsModal ||
    state.snapshot?.pendingImportConflict ||
    issueModalVisible
  ) {
    return true;
  }
  if (
    typeof document !== 'undefined' &&
    document.querySelector('[role="dialog"], .dc-modal-backdrop, .modal-backdrop')
  ) {
    return true;
  }
  return false;
}

function isTextEditableElement(el: Element | null): boolean {
  return isEditableKeyboardTarget(el, { includeFormControls: false });
}

function applyPaletteVariables(palette: StudioPalette): void {
  const root = document.documentElement.style;
  document.documentElement.dataset.theme = palette.isDark ? 'dark' : 'light';
  root.colorScheme = palette.isDark ? 'dark' : 'light';
  root.setProperty('--window-bg', palette.windowBg);
  root.setProperty('--surface', palette.surface);
  root.setProperty('--panel', palette.panel);
  root.setProperty('--card', palette.card);
  root.setProperty('--card-secondary', palette.cardSecondary);
  root.setProperty('--border', palette.border);
  root.setProperty('--accent', palette.accent);
  root.setProperty('--accent-contrast', palette.accentContrast);
  root.setProperty('--stage-bg', palette.stageBg);
  root.setProperty('--success', palette.success);
  root.setProperty('--processing', palette.processing);
  root.setProperty('--danger', palette.danger);
  root.setProperty('--warning', palette.warning);
  root.setProperty('--text-primary', palette.textPrimary);
  root.setProperty('--text-secondary', palette.textSecondary);
  root.setProperty('--text-tertiary', palette.textTertiary);
  // Adaptive high-contrast accent tokens for both Light and Dark themes (BUG-073 / BUG-078)
  root.setProperty('--fx-purple', palette.isDark ? '#D8B4FE' : '#7E22CE');
  root.setProperty('--fx-purple-strong', palette.isDark ? '#E9D5FF' : '#6B21A8');
  root.setProperty('--fx-purple-accent', palette.isDark ? '#C084FC' : '#7E22CE');
  root.setProperty('--fx-cyan', palette.isDark ? '#22D3EE' : '#0E7490');
  root.setProperty('--fx-sky', palette.isDark ? '#38BDF8' : '#0369A1');
  root.setProperty('--fx-amber', palette.isDark ? '#FBBF24' : '#B45309');
  root.setProperty('--overlay-bg', palette.isDark ? 'rgba(14, 18, 24, 0.88)' : 'rgba(255, 255, 255, 0.92)');
  root.setProperty('--overlay-text', palette.isDark ? '#38DEC2' : '#0F766E');
}

const EFFECTS_LAYER_DROP_EXTS = new Set([
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'bmp',
  'mp3',
  'wav',
  'm4a',
  'aac',
  'ogg',
  'flac'
]);

function isEffectsAssetDropPath(p: string): boolean {
  const dot = p.lastIndexOf('.');
  if (dot < 0) return false;
  return EFFECTS_LAYER_DROP_EXTS.has(p.slice(dot + 1).toLowerCase());
}

export const App: React.FC = () => {
  const snapshot = useStudioStore((s) => s.snapshot);
  const activeModule = useStudioStore((s) => s.activeModule);
  const systemPrefersDark = useStudioStore((s) => s.systemPrefersDark);
  const setSnapshot = useStudioStore((s) => s.setSnapshot);
  const setLiveJobProgress = useStudioStore((s) => s.setLiveJobProgress);
  const setSystemPrefersDark = useStudioStore((s) => s.setSystemPrefersDark);
  const openSettings = useStudioStore((s) => s.openSettings);
  const setActiveModule = useStudioStore((s) => s.setActiveModule);

  const [isDraggingExternal, setIsDraggingExternal] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);
  const dragDepthRef = useRef(0);
  const cmdImportBusyRef = useRef(false);

  // 1. Initial load & IPC event subscriptions
  useEffect(() => {
    let mounted = true;

    void window.dramacut
      .getState()
      .then((initial) => {
        if (mounted) {
          setInitError(null);
          setSnapshot(initial);
        }
      })
      .catch((err) => {
        if (mounted) {
          setInitError(err instanceof Error ? err.message : String(err));
        }
      });

    const missingPreloadAPIs: string[] = [];

    const offState =
      typeof window.dramacut?.onStateUpdated === 'function'
        ? window.dramacut.onStateUpdated((next) => {
            if (mounted) setSnapshot(next);
          })
        : (missingPreloadAPIs.push('onStateUpdated'), undefined);

    const offJobProgress =
      typeof window.dramacut?.onJobProgress === 'function'
        ? window.dramacut.onJobProgress((evt) => {
            if (mounted) setLiveJobProgress(evt);
          })
        : undefined;

    const offMenu =
      typeof window.dramacut?.onMenuCommand === 'function'
        ? window.dramacut.onMenuCommand((cmd) => {
            if (cmd === 'open-settings') {
              openSettings('storage', 'center');
            } else if (cmd === 'undo' || cmd === 'redo') {
              if (isTextEditableElement(document.activeElement)) {
                if (typeof window.dramacut?.execNativeEditCommand === 'function') {
                  window.dramacut.execNativeEditCommand(cmd);
                } else {
                  try {
                    document.execCommand(cmd);
                  } catch {
                    // ignore native execCommand failure
                  }
                }
                return;
              }
              const uiState = useStudioStore.getState();
              if (hasBlockingGlobalModal(uiState)) return;
              const active = uiState.activeModule;
              if (active !== 'montage' && active !== 'stitch' && active !== 'effects') return;
              if (cmd === 'undo') {
                void runStudioAction(() =>
                  active === 'stitch'
                    ? window.dramacut.undoStitch()
                    : active === 'effects'
                      ? window.dramacut.undoEffects()
                      : window.dramacut.undoTimeline()
                );
              } else {
                void runStudioAction(() =>
                  active === 'stitch'
                    ? window.dramacut.redoStitch()
                    : active === 'effects'
                      ? window.dramacut.redoEffects()
                      : window.dramacut.redoTimeline()
                );
              }
            }
          })
        : (missingPreloadAPIs.push('onMenuCommand'), undefined);

    const cancelledRenderIds = new Set<string>();
    const offCancelOffscreen =
      typeof window.dramacut?.onCancelOffscreenRender === 'function'
        ? window.dramacut.onCancelOffscreenRender((reqId) => {
            if (reqId) cancelledRenderIds.add(reqId);
            if (cancelledRenderIds.size > 500) {
              const first = cancelledRenderIds.values().next().value;
              if (first) cancelledRenderIds.delete(first);
            }
          })
        : undefined;

    const offLayerPNG =
      typeof window.dramacut?.onRenderEffectsLayerPNGRequest === 'function'
        ? window.dramacut.onRenderEffectsLayerPNGRequest(async (req) => {
            if (!mounted || cancelledRenderIds.delete(req.requestId)) return;
            window.dramacut.sendOffscreenRenderHeartbeat?.(req.requestId);
            let canvas: HTMLCanvasElement | null = null;
            try {
              const rawW = Number(req.width);
              const rawH = Number(req.height);
              if (!Number.isFinite(rawW) || !Number.isFinite(rawH) || rawW <= 0 || rawH <= 0) {
                window.dramacut.sendRenderedEffectsLayerPNG(req.requestId, null);
                return;
              }
              const w = Math.max(2, Math.min(4096, Math.round(rawW)));
              const h = Math.max(2, Math.min(4096, Math.round(rawH)));
              canvas = document.createElement('canvas');
              canvas.width = w;
              canvas.height = h;
              const ctx = canvas.getContext('2d');
              if (!ctx) {
                window.dramacut.sendRenderedEffectsLayerPNG(req.requestId, null);
                return;
              }
              ctx.clearRect(0, 0, w, h);
              const fonts = useStudioStore.getState().snapshot?.effectsFontsSnapshot?.fonts ?? [];
              await ensureFontLoadedForLayer(req.layer, fonts);
              if (!mounted || cancelledRenderIds.delete(req.requestId)) return;
              window.dramacut.sendOffscreenRenderHeartbeat?.(req.requestId);
              drawLayerOverlayToCanvas(ctx, w, h, req.layer, { availableFonts: fonts });
              const blob = await new Promise<Blob | null>((resolve) =>
                canvas!.toBlob((b) => resolve(b), 'image/png')
              );
              if (!mounted || cancelledRenderIds.delete(req.requestId)) return;
              if (!blob) {
                window.dramacut.sendRenderedEffectsLayerPNG(req.requestId, null);
                return;
              }
              const buf = new Uint8Array(await blob.arrayBuffer());
              if (!mounted) return;
              window.dramacut.sendRenderedEffectsLayerPNG(req.requestId, buf);
            } catch {
              window.dramacut.sendRenderedEffectsLayerPNG(req.requestId, null);
            } finally {
              if (canvas) {
                canvas.width = 0;
                canvas.height = 0;
              }
            }
          })
        : (missingPreloadAPIs.push('onRenderEffectsLayerPNGRequest'), undefined);

    // Reuse offscreen subtitle + compact band crop canvases across consecutive cue renders (BUG-051 / BUG-070)
    let sharedSubCanvas: HTMLCanvasElement | null = null;
    let sharedSubCropCanvas: HTMLCanvasElement | null = null;
    let subCanvasQueue: Promise<void> = Promise.resolve();

    const offSubtitlePNG =
      typeof window.dramacut?.onRenderEffectsSubtitlePNGRequest === 'function'
        ? window.dramacut.onRenderEffectsSubtitlePNGRequest((req) => {
            try {
              window.dramacut.sendOffscreenRenderHeartbeat?.(req.requestId);
            } catch {
              // ignore heartbeat ipc error
            }
            subCanvasQueue = subCanvasQueue
              .then(async () => {
                try {
                  if (!mounted || cancelledRenderIds.delete(req.requestId)) return;
                  // Yield a macrotask between queued subtitle renders so UI stays responsive during 500+ cue exports (BUG-051)
                  await new Promise<void>((r) => setTimeout(r, 0));
                  if (!mounted || cancelledRenderIds.delete(req.requestId)) return;
                  window.dramacut.sendOffscreenRenderHeartbeat?.(req.requestId);
                  const rawW = Number(req.width);
                  const rawH = Number(req.height);
                  if (!Number.isFinite(rawW) || !Number.isFinite(rawH) || rawW <= 0 || rawH <= 0) {
                    window.dramacut.sendRenderedEffectsSubtitlePNG(req.requestId, null);
                    return;
                  }
                  const w = Math.max(2, Math.min(4096, Math.round(rawW)));
                  const h = Math.max(2, Math.min(4096, Math.round(rawH)));
                  if (!sharedSubCanvas) {
                    sharedSubCanvas = document.createElement('canvas');
                  }
                  if (sharedSubCanvas.width !== w) sharedSubCanvas.width = w;
                  if (sharedSubCanvas.height !== h) sharedSubCanvas.height = h;
                  const ctx = sharedSubCanvas.getContext('2d');
                  if (!ctx) {
                    window.dramacut.sendRenderedEffectsSubtitlePNG(req.requestId, null);
                    return;
                  }
                  ctx.clearRect(0, 0, w, h);
                  const fonts = useStudioStore.getState().snapshot?.effectsFontsSnapshot?.fonts ?? [];
                  await ensureFontLoadedForLayer({ kind: 'text', fontId: req.config.fontId }, fonts);
                  if (!mounted || cancelledRenderIds.delete(req.requestId)) return;
                  window.dramacut.sendOffscreenRenderHeartbeat?.(req.requestId);
                  drawSubtitleCueOnCanvas(ctx, w, h, req.cue, req.config, { availableFonts: fonts });

                  let encodeTarget: HTMLCanvasElement = sharedSubCanvas;
                  const band = req.cropBand;
                  if (
                    band &&
                    Number.isFinite(band.y) &&
                    Number.isFinite(band.height) &&
                    band.height >= 2 &&
                    band.height < h
                  ) {
                    const cropY = Math.max(0, Math.min(h - 2, Math.round(band.y)));
                    const cropH = Math.max(2, Math.min(h - cropY, Math.round(band.height)));
                    if (!sharedSubCropCanvas) {
                      sharedSubCropCanvas = document.createElement('canvas');
                    }
                    if (sharedSubCropCanvas.width !== w) sharedSubCropCanvas.width = w;
                    if (sharedSubCropCanvas.height !== cropH) sharedSubCropCanvas.height = cropH;
                    const cropCtx = sharedSubCropCanvas.getContext('2d');
                    if (cropCtx) {
                      cropCtx.clearRect(0, 0, w, cropH);
                      cropCtx.drawImage(sharedSubCanvas, 0, cropY, w, cropH, 0, 0, w, cropH);
                      encodeTarget = sharedSubCropCanvas;
                    }
                  }

                  const blob = await new Promise<Blob | null>((resolve) =>
                    encodeTarget.toBlob((b) => resolve(b), 'image/png')
                  );
                  if (!mounted || cancelledRenderIds.delete(req.requestId)) return;
                  if (!blob) {
                    window.dramacut.sendRenderedEffectsSubtitlePNG(req.requestId, null);
                    return;
                  }
                  const buf = new Uint8Array(await blob.arrayBuffer());
                  window.dramacut.sendRenderedEffectsSubtitlePNG(req.requestId, buf);
                } catch {
                  try {
                    window.dramacut.sendRenderedEffectsSubtitlePNG(req.requestId, null);
                  } catch {
                    // ignore response send error
                  }
                }
              })
              .catch(() => {
                // Keep subtitle render queue permanently healthy even if an unexpected rejection occurs
              });
          })
        : (missingPreloadAPIs.push('onRenderEffectsSubtitlePNGRequest'), undefined);

    if (missingPreloadAPIs.length > 0) {
      // eslint-disable-next-line no-console
      console.warn(
        `[DramaCut] Preload 桥接缺少接口 (${missingPreloadAPIs.join(', ')})，请重启桌面端进程（npm run dev）以加载最新的 main/preload 构建。`
      );
    }

    return () => {
      mounted = false;
      offState?.();
      offJobProgress?.();
      offMenu?.();
      offCancelOffscreen?.();
      offLayerPNG?.();
      offSubtitlePNG?.();
      if (sharedSubCanvas) {
        sharedSubCanvas.width = 0;
        sharedSubCanvas.height = 0;
        sharedSubCanvas = null;
      }
      if (sharedSubCropCanvas) {
        sharedSubCropCanvas.width = 0;
        sharedSubCropCanvas.height = 0;
        sharedSubCropCanvas = null;
      }
    };
  }, [setSnapshot, setLiveJobProgress, openSettings]);

  // 2. Sync OS Dark/Light preference + apply CSS tokens + stuck-drag guard (BUG-075)
  useEffect(() => {
    const clearDrag = () => {
      dragDepthRef.current = 0;
      setIsDraggingExternal(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        clearDrag();
      }
    };
    const onMouseMoveWatchdog = () => {
      // Standard mousemove does not fire during OS file drags, so any mousemove guarantees drag ended (BUG-075)
      if (dragDepthRef.current > 0) clearDrag();
      else setIsDraggingExternal((prev) => (prev ? false : prev));
    };
    const onDragLeaveWindow = (e: DragEvent) => {
      if (
        e.relatedTarget === null ||
        e.clientX <= 0 ||
        e.clientY <= 0 ||
        e.clientX >= window.innerWidth ||
        e.clientY >= window.innerHeight
      ) {
        clearDrag();
      }
    };
    const onVisibility = () => {
      if (document.hidden) clearDrag();
    };
    window.addEventListener('drop', clearDrag, true);
    window.addEventListener('dragend', clearDrag, true);
    window.addEventListener('dragleave', onDragLeaveWindow, true);
    window.addEventListener('blur', clearDrag);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('mousemove', onMouseMoveWatchdog, { passive: true });
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('drop', clearDrag, true);
      window.removeEventListener('dragend', clearDrag, true);
      window.removeEventListener('dragleave', onDragLeaveWindow, true);
      window.removeEventListener('blur', clearDrag);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('mousemove', onMouseMoveWatchdog);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  useEffect(() => {
    const offNativeTheme =
      typeof window.dramacut?.onNativeThemeUpdated === 'function'
        ? window.dramacut.onNativeThemeUpdated((isDark) => setSystemPrefersDark(isDark))
        : undefined;
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    const handler = (e: MediaQueryListEvent) => setSystemPrefersDark(e.matches);
    mq?.addEventListener('change', handler);
    return () => {
      offNativeTheme?.();
      mq?.removeEventListener('change', handler);
    };
  }, [setSystemPrefersDark]);

  const initialAppearanceFallback =
    window.dramacut?.initialTheme === 'light' ? '白天模式' : '黑夜模式';
  const appearance = snapshot?.displaySettings.appearance ?? initialAppearanceFallback;
  useEffect(() => {
    const isDark = resolveIsDark(appearance, systemPrefersDark);
    applyPaletteVariables(getPalette(isDark));
  }, [appearance, systemPrefersDark]);

  // 2.5 Sync only referenced custom fonts from 幕剪素材库/字体 into document.fonts using a stable signature (BUG-047)
  const effectsFonts = snapshot?.effectsFontsSnapshot?.fonts;
  const activeProjectForFonts = getCurrentProject(snapshot);
  const sharedPresetsForFonts = snapshot?.library.sharedTextStylePresets;
  const referencedFontIdsKey = useMemo(() => {
    const ids = new Set<string>();
    const add = (id: string | null | undefined) => {
      const clean = (id ?? '').trim();
      if (clean) ids.add(clean);
    };
    const eff = activeProjectForFonts?.effects;
    if (eff) {
      for (const layer of eff.layers) add(layer.fontId);
      add(eff.subtitleConfig?.fontId);
      for (const item of eff.items) {
        if (item.layerOverrides) {
          for (const ov of Object.values(item.layerOverrides)) add(ov.fontId);
        }
      }
    }
    if (sharedPresetsForFonts) {
      for (const preset of sharedPresetsForFonts) add(preset.style?.fontId);
    }
    return Array.from(ids).sort().join('|');
  }, [activeProjectForFonts?.effects, sharedPresetsForFonts]);

  const effectsFontsSignature = useMemo(() => {
    if (!effectsFonts || effectsFonts.length === 0) return '';
    return effectsFonts
      .map((f) => `${f.id}:${f.path}:${f.fileSizeBytes}:${Math.round(f.modifiedAt)}`)
      .join('\n');
  }, [effectsFonts]);

  useEffect(() => {
    if (!effectsFonts) return;
    const priorityFontIds = referencedFontIdsKey ? referencedFontIdsKey.split('|') : [];
    syncEffectsFontsWithDocument(effectsFonts, { priorityFontIds });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectsFontsSignature, referencedFontIdsKey]);

  // 3. Global Cmd/Ctrl+I quick import & Windows Ctrl+Y redo (BUG-041 / BUG-044 / DESK-012)
  useEffect(() => {
    const onKeyDown = async (e: KeyboardEvent) => {
      if (isComposingEvent(e)) return;
      const uiState = useStudioStore.getState();
      const platform = uiState.snapshot?.platform ?? 'darwin';
      // Windows/Linux Ctrl+Y redo support outside text inputs (BUG-044 / DESK-012)
      if (
        platform !== 'darwin' &&
        isPrimaryMod(e, platform) &&
        !e.altKey &&
        !e.shiftKey &&
        !e.repeat &&
        matchPhysicalKey(e, 'KeyY')
      ) {
        if (isEditableKeyboardTarget(e.target)) return;
        if (!uiState.snapshot || hasBlockingGlobalModal(uiState)) return;
        const active = uiState.activeModule;
        if (active === 'montage' || active === 'stitch' || active === 'effects') {
          e.preventDefault();
          void runStudioAction(() =>
            active === 'stitch'
              ? window.dramacut.redoStitch()
              : active === 'effects'
                ? window.dramacut.redoEffects()
                : window.dramacut.redoTimeline()
          );
        }
        return;
      }

      if (
        isPrimaryMod(e, platform) &&
        !e.altKey &&
        !e.shiftKey &&
        !e.repeat &&
        matchPhysicalKey(e, 'KeyI')
      ) {
        if (isEditableKeyboardTarget(e.target)) return;
        if (
          !uiState.snapshot ||
          uiState.snapshot.locked ||
          Boolean(uiState.snapshot.importPhase) ||
          hasBlockingGlobalModal(uiState) ||
          cmdImportBusyRef.current
        ) {
          return;
        }
        e.preventDefault();
        cmdImportBusyRef.current = true;
        try {
          const paths = await window.dramacut.pickFilesOrFolders({
            title: '选择视频文件或剧集文件夹',
            multiple: true,
            directories: true
          });
          if (paths.length > 0) {
            const snap = await runStudioAction(() => window.dramacut.addSources(paths));
            if (snap && !snap.issue) setActiveModule('montage');
          }
        } catch {
          // ignore dialog errors
        } finally {
          cmdImportBusyRef.current = false;
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setActiveModule]);

  // 4. Global File Drag & Drop Routing (BUG-075)
  const handleGlobalDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDraggingExternal(false);
    const state = useStudioStore.getState();
    if (
      !state.snapshot ||
      state.snapshot.locked ||
      Boolean(state.snapshot.importPhase) ||
      hasBlockingGlobalModal(state)
    ) {
      return;
    }
    const droppedFiles = Array.from(e.dataTransfer.files);
    if (droppedFiles.length === 0) return;

    const paths = droppedFiles
      .map((f) => window.dramacut.getPathForDroppedFile(f))
      .filter(Boolean);
    if (paths.length === 0) {
      // Non-local file (e.g. web image dragged from browser) -> notify instead of silent failure (BUG-075)
      void runStudioAction(() =>
        window.dramacut.setStatusMessage('仅支持拖入本机磁盘文件（不支持直接拖入网页图片或远程链接）。')
      );
      return;
    }

    if (state.activeModule === 'effects') {
      // Smart-route images & audio to overlay/audio layers, videos to base video items (BUG-075)
      const assetLayerPaths = paths.filter((p) => isEffectsAssetDropPath(p));
      const baseVideoPaths = paths.filter((p) => !isEffectsAssetDropPath(p));
      if (baseVideoPaths.length > 0) {
        await runStudioAction(() => window.dramacut.importPathsToEffects(baseVideoPaths));
      }
      if (assetLayerPaths.length > 0) {
        const playhead = useStudioStore.getState().effectsRuntime.playhead ?? 0;
        await runStudioAction(() =>
          window.dramacut.addEffectsLayerFromLocalPaths(assetLayerPaths, playhead)
        );
      }
    } else if (state.activeModule === 'stitch') {
      const proj = getCurrentProject(state.snapshot);
      const slotID = state.selectedStitchSlotID ?? proj?.stitch.slots[0]?.id;
      if (slotID) {
        await runStudioAction(() => window.dramacut.importPathsToStitchSlot(paths, slotID));
      }
    } else if (state.activeModule === 'projects') {
      // Prevent silently hijacking a background workspace project while browsing another project (BUG-075)
      void runStudioAction(() =>
        window.dramacut.setStatusMessage('请先双击进入目标项目的工作台后再拖入素材，避免误导入后台其他项目。')
      );
    } else if (state.activeModule !== 'mediaLibrary') {
      const snap = await runStudioAction(() => window.dramacut.addSources(paths));
      if (snap && !snap.issue) setActiveModule('montage');
    }
  };

  if (!snapshot) {
    return (
      <div
        style={{
          width: '100vw',
          height: '100vh',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 14,
          background: 'var(--window-bg)',
          color: 'var(--text-secondary)',
          fontSize: 13
        }}
      >
        <BrandIcon size={56} variant="splash" />
        <div>{initError ? `工作台初始化失败：${initError}` : '正在初始化 幕剪 · DramaCut 工作台…'}</div>
        {initError && (
          <button className="dc-btn dc-btn-primary" onClick={() => window.location.reload()}>
            重新加载
          </button>
        )}
      </div>
    );
  }

  const currentProjectID = getCurrentProject(snapshot)?.id ?? '';

  return (
    <div
      onDragEnter={(e) => {
        const uiState = useStudioStore.getState();
        if (
          !uiState.snapshot ||
          uiState.snapshot.locked ||
          Boolean(uiState.snapshot.importPhase) ||
          hasBlockingGlobalModal(uiState)
        ) {
          return;
        }
        if (e.dataTransfer.types.includes('Files')) {
          dragDepthRef.current += 1;
          if (activeModule !== 'mediaLibrary' && activeModule !== 'projects') {
            setIsDraggingExternal(true);
          }
        }
      }}
      onDragOver={(e) => {
        const uiState = useStudioStore.getState();
        if (
          !uiState.snapshot ||
          uiState.snapshot.locked ||
          Boolean(uiState.snapshot.importPhase) ||
          hasBlockingGlobalModal(uiState)
        ) {
          return;
        }
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          if (activeModule !== 'mediaLibrary' && activeModule !== 'projects') {
            setIsDraggingExternal(true);
          }
        }
      }}
      onDragLeave={(e) => {
        if (
          e.relatedTarget === null ||
          !e.currentTarget.contains(e.relatedTarget as Node | null)
        ) {
          dragDepthRef.current = 0;
          setIsDraggingExternal(false);
          return;
        }
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) {
          setIsDraggingExternal(false);
        }
      }}
      onDrop={(e) => void handleGlobalDrop(e)}
      style={{
        width: '100vw',
        height: '100vh',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        position: 'relative',
        background: 'var(--window-bg)',
        color: 'var(--text-primary)'
      }}
    >
      <TopBar />

      {snapshot?.locked && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '6px 14px',
            background: 'color-mix(in srgb, var(--danger) 14%, var(--surface))',
            borderBottom: '1px solid color-mix(in srgb, var(--danger) 40%, var(--border))',
            fontSize: 12,
            color: 'var(--text-primary)',
            flexShrink: 0
          }}
        >
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            本地项目库损坏，当前处于只读保护模式（未写入覆盖原文件）。
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              className="dc-btn dc-btn-xs"
              onClick={() => void window.dramacut.openStorageFolder?.()}
            >
              打开数据目录
            </button>
            <button
              type="button"
              className="dc-btn dc-btn-xs dc-btn-danger"
              onClick={async () => {
                const ok = await requestConfirm({
                  title: '备份损坏文件并新建空项目库',
                  message: '确定将损坏的 library.json 备份为 .corrupt 文件并初始化新的空项目库吗？',
                  detail: '原始损坏文件与磁盘上的视频素材、已导出成片均会完整保留。',
                  confirmLabel: '备份并重建空库',
                  danger: true
                });
                if (!ok) return;
                if (window.dramacut.resetCorruptLibrary) {
                  await runStudioAction(() => window.dramacut.resetCorruptLibrary!());
                }
              }}
            >
              备份损坏文件并重置空库
            </button>
            <button
              type="button"
              className="dc-btn dc-btn-xs"
              onClick={() => useStudioStore.getState().setLockedModalDismissed(false)}
            >
              查看详情
            </button>
          </div>
        </div>
      )}

      <div style={{ flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' }}>
        <LeftRail />

        <main style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', overflow: 'hidden' }}>
          <ErrorBoundary
            scope="module"
            scopeLabel={MODULE_LABELS[activeModule] ?? activeModule}
            resetKey={`${activeModule}:${currentProjectID}`}
            onBackToSafeModule={
              activeModule === 'montage' ? undefined : () => setActiveModule('montage')
            }
          >
            {activeModule === 'montage' && <MontageWorkbench />}
            {activeModule === 'effects' && <EffectsWorkbench />}
            {activeModule === 'stitch' && <StitchWorkbench />}
            {activeModule === 'mediaLibrary' && <MediaLibraryView />}
            {activeModule === 'projects' && <MyProjectsView />}
          </ErrorBoundary>
        </main>
      </div>

      <StatusBar />

      <TrimModal />
      <SettingsModal />
      <AppModals />

      {isDraggingExternal && activeModule === 'stitch' && (
        <div
          style={{
            position: 'fixed',
            top: 62,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 1500,
            padding: '7px 16px',
            borderRadius: 999,
            border: '1px solid var(--accent)',
            background: 'var(--overlay-bg)',
            color: 'var(--overlay-text)',
            fontSize: 12.5,
            fontWeight: 600,
            boxShadow: '0 8px 24px rgba(0, 0, 0, 0.25)',
            pointerEvents: 'none'
          }}
        >
          拖至左侧任意槽位卡片松开即可定向导入，或在空白处释放导入当前选中槽位
        </div>
      )}

      {isDraggingExternal && activeModule !== 'stitch' && (
        <div
          style={{
            position: 'fixed',
            inset: 12,
            zIndex: 1500,
            borderRadius: 14,
            border: '2px dashed var(--accent)',
            background: 'var(--overlay-bg)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--overlay-text)',
            fontSize: 16,
            fontWeight: 700,
            pointerEvents: 'none'
          }}
        >
          释放文件立即导入到当前工作台
        </div>
      )}
    </div>
  );
};
