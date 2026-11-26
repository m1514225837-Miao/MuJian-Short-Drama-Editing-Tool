import React, { useEffect, useRef, useState } from 'react';
import { getPalette, resolveIsDark, type StudioPalette } from '@shared/theme';
import { drawEffectsOverlay } from '@shared/effects-canvas';
import { drawLayerOverlayToCanvas, drawSubtitleCueOnCanvas } from '@shared/effects-v2';
import {
  ensureFontLoadedForLayer,
  syncEffectsFontsWithDocument
} from './utils/effectsFontLoader';
import {
  getCurrentProject,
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
  stitch: '串联工作台',
  mediaLibrary: '素材库',
  projects: '我的项目'
};

function hasBlockingGlobalModal(state: StudioUIState): boolean {
  return Boolean(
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
      state.snapshot?.issue
  );
}

function isTextEditableElement(el: Element | null): boolean {
  if (!el || !(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === 'TEXTAREA') return true;
  if (el.tagName === 'INPUT') {
    const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
    return !['range', 'checkbox', 'radio', 'color', 'button', 'submit', 'reset', 'file'].includes(
      type
    );
  }
  return false;
}

function applyPaletteVariables(palette: StudioPalette): void {
  const root = document.documentElement.style;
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
}

async function loadImageFromDataURL(dataURL: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = dataURL;
  });
}

export const App: React.FC = () => {
  const snapshot = useStudioStore((s) => s.snapshot);
  const activeModule = useStudioStore((s) => s.activeModule);
  const systemPrefersDark = useStudioStore((s) => s.systemPrefersDark);
  const setSnapshot = useStudioStore((s) => s.setSnapshot);
  const setSystemPrefersDark = useStudioStore((s) => s.setSystemPrefersDark);
  const openSettings = useStudioStore((s) => s.openSettings);
  const setActiveModule = useStudioStore((s) => s.setActiveModule);

  const [isDraggingExternal, setIsDraggingExternal] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);
  const dragDepthRef = useRef(0);

  // 1. Initial load & IPC event subscriptions
  useEffect(() => {
    let mounted = true;
    const cancelledFrameReqs = new Set<string>();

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

    const offMenu =
      typeof window.dramacut?.onMenuCommand === 'function'
        ? window.dramacut.onMenuCommand((cmd) => {
            if (cmd === 'open-settings') {
              openSettings('storage', 'center');
            } else if (cmd === 'undo' || cmd === 'redo') {
              if (isTextEditableElement(document.activeElement)) {
                try {
                  document.execCommand(cmd);
                } catch {
                  // ignore native execCommand failure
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

    const offCancelRender =
      typeof window.dramacut?.onCancelEffectsFramesRequest === 'function'
        ? window.dramacut.onCancelEffectsFramesRequest((requestId) => {
            cancelledFrameReqs.add(requestId);
          })
        : undefined;

    const pushChunk = async (
      requestId: string,
      chunkRGBA: Uint8Array,
      done: boolean,
      failed = false
    ): Promise<boolean> => {
      if (typeof window.dramacut?.pushRenderedEffectsFrameChunk === 'function') {
        try {
          const ack = await window.dramacut.pushRenderedEffectsFrameChunk(
            requestId,
            chunkRGBA,
            done,
            failed
          );
          return !ack.cancelled && ack.ok;
        } catch {
          return false;
        }
      }
      window.dramacut.sendRenderedEffectsFrameChunk(requestId, chunkRGBA, done);
      return true;
    };

    const offRender =
      typeof window.dramacut?.onRenderEffectsFramesRequest === 'function'
        ? window.dramacut.onRenderEffectsFramesRequest(async (req) => {
            let canvas: HTMLCanvasElement | null = null;
            try {
              const rawW = Number(req.width);
              const rawH = Number(req.height);
              const rawFrames = Number(req.totalFrames);
              if (
                !Number.isFinite(rawW) ||
                !Number.isFinite(rawH) ||
                !Number.isFinite(rawFrames) ||
                rawW <= 0 ||
                rawH <= 0
              ) {
                await pushChunk(req.requestId, new Uint8Array(0), true, true);
                return;
              }
              const w = Math.max(2, Math.min(4096, Math.round(rawW)));
              const h = Math.max(2, Math.min(4096, Math.round(rawH)));
              const totalFrames = Math.max(0, Math.round(rawFrames));
              if (totalFrames === 0) {
                await pushChunk(req.requestId, new Uint8Array(0), true, false);
                return;
              }

              const customIcon = req.customIconDataURL
                ? await loadImageFromDataURL(req.customIconDataURL)
                : null;
              if (!mounted || cancelledFrameReqs.has(req.requestId)) return;

              canvas = document.createElement('canvas');
              canvas.width = w;
              canvas.height = h;
              const ctx = canvas.getContext('2d', { willReadFrequently: true });
              if (!ctx) {
                await pushChunk(req.requestId, new Uint8Array(0), true, true);
                return;
              }

              const frameByteSize = w * h * 4;
              const batchCount = 2;
              const safeFps = Number.isFinite(req.fps) && req.fps > 0 ? req.fps : 30;
              for (let startIdx = 0; startIdx < totalFrames; startIdx += batchCount) {
                if (!mounted || cancelledFrameReqs.has(req.requestId)) return;
                const endIdx = Math.min(totalFrames, startIdx + batchCount);
                const count = endIdx - startIdx;
                const chunk = new Uint8Array(frameByteSize * count);

                for (let f = startIdx; f < endIdx; f++) {
                  const t = f / Math.max(1, safeFps);
                  ctx.clearRect(0, 0, w, h);
                  drawEffectsOverlay(
                    ctx as unknown as Parameters<typeof drawEffectsOverlay>[0],
                    w,
                    h,
                    t,
                    req.config,
                    req.events,
                    customIcon
                  );
                  const rgba = ctx.getImageData(0, 0, w, h).data;
                  chunk.set(rgba, (f - startIdx) * frameByteSize);
                }

                const isLast = endIdx >= totalFrames;
                const keepGoing = await pushChunk(req.requestId, chunk, isLast, false);
                if (!keepGoing) return;
              }
            } catch {
              await pushChunk(req.requestId, new Uint8Array(0), true, true);
            } finally {
              cancelledFrameReqs.delete(req.requestId);
              if (canvas) {
                canvas.width = 0;
                canvas.height = 0;
              }
            }
          })
        : (missingPreloadAPIs.push('onRenderEffectsFramesRequest'), undefined);

    const offLayerPNG =
      typeof window.dramacut?.onRenderEffectsLayerPNGRequest === 'function'
        ? window.dramacut.onRenderEffectsLayerPNGRequest(async (req) => {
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
              drawLayerOverlayToCanvas(ctx, w, h, req.layer, { availableFonts: fonts });
              const blob = await new Promise<Blob | null>((resolve) =>
                canvas!.toBlob((b) => resolve(b), 'image/png')
              );
              if (!blob) {
                window.dramacut.sendRenderedEffectsLayerPNG(req.requestId, null);
                return;
              }
              const buf = new Uint8Array(await blob.arrayBuffer());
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

    const offSubtitlePNG =
      typeof window.dramacut?.onRenderEffectsSubtitlePNGRequest === 'function'
        ? window.dramacut.onRenderEffectsSubtitlePNGRequest(async (req) => {
            let canvas: HTMLCanvasElement | null = null;
            try {
              const rawW = Number(req.width);
              const rawH = Number(req.height);
              if (!Number.isFinite(rawW) || !Number.isFinite(rawH) || rawW <= 0 || rawH <= 0) {
                window.dramacut.sendRenderedEffectsSubtitlePNG(req.requestId, null);
                return;
              }
              const w = Math.max(2, Math.min(4096, Math.round(rawW)));
              const h = Math.max(2, Math.min(4096, Math.round(rawH)));
              canvas = document.createElement('canvas');
              canvas.width = w;
              canvas.height = h;
              const ctx = canvas.getContext('2d');
              if (!ctx) {
                window.dramacut.sendRenderedEffectsSubtitlePNG(req.requestId, null);
                return;
              }
              ctx.clearRect(0, 0, w, h);
              const fonts = useStudioStore.getState().snapshot?.effectsFontsSnapshot?.fonts ?? [];
              await ensureFontLoadedForLayer({ kind: 'text', fontId: req.config.fontId }, fonts);
              drawSubtitleCueOnCanvas(ctx, w, h, req.cue, req.config, { availableFonts: fonts });
              const blob = await new Promise<Blob | null>((resolve) =>
                canvas!.toBlob((b) => resolve(b), 'image/png')
              );
              if (!blob) {
                window.dramacut.sendRenderedEffectsSubtitlePNG(req.requestId, null);
                return;
              }
              const buf = new Uint8Array(await blob.arrayBuffer());
              window.dramacut.sendRenderedEffectsSubtitlePNG(req.requestId, buf);
            } catch {
              window.dramacut.sendRenderedEffectsSubtitlePNG(req.requestId, null);
            } finally {
              if (canvas) {
                canvas.width = 0;
                canvas.height = 0;
              }
            }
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
      offMenu?.();
      offCancelRender?.();
      offRender?.();
      offLayerPNG?.();
      offSubtitlePNG?.();
    };
  }, [setSnapshot, openSettings]);

  // 2. Sync OS Dark/Light preference + apply CSS tokens
  useEffect(() => {
    const clearDrag = () => {
      dragDepthRef.current = 0;
      setIsDraggingExternal(false);
    };
    window.addEventListener('drop', clearDrag, true);
    window.addEventListener('dragend', clearDrag, true);
    window.addEventListener('blur', clearDrag);
    return () => {
      window.removeEventListener('drop', clearDrag, true);
      window.removeEventListener('dragend', clearDrag, true);
      window.removeEventListener('blur', clearDrag);
    };
  }, []);

  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!mq) return;
    const handler = (e: MediaQueryListEvent) => setSystemPrefersDark(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, [setSystemPrefersDark]);

  const appearance = snapshot?.displaySettings.appearance ?? '黑夜模式';
  useEffect(() => {
    const isDark = resolveIsDark(appearance, systemPrefersDark);
    applyPaletteVariables(getPalette(isDark));
  }, [appearance, systemPrefersDark]);

  // 2.5 Sync imported custom fonts from 幕剪素材库/字体 into document.fonts
  const effectsFonts = snapshot?.effectsFontsSnapshot?.fonts;
  useEffect(() => {
    if (effectsFonts) {
      syncEffectsFontsWithDocument(effectsFonts);
    }
  }, [effectsFonts]);

  // 3. Global Cmd/Ctrl+I quick import
  useEffect(() => {
    const onKeyDown = async (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && !e.altKey && !e.shiftKey && !e.repeat && e.key.toLowerCase() === 'i') {
        if (isTextEditableElement(e.target as Element | null)) return;
        const uiState = useStudioStore.getState();
        if (hasBlockingGlobalModal(uiState)) return;
        e.preventDefault();
        try {
          const paths = await window.dramacut.pickFilesOrFolders({
            title: '选择视频文件或剧集文件夹',
            multiple: true,
            directories: true
          });
          if (paths.length > 0) {
            const snap = await runStudioAction(() => window.dramacut.addSources(paths));
            if (snap) setActiveModule('montage');
          }
        } catch {
          // ignore dialog errors
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setActiveModule]);

  // 4. Global File Drag & Drop Routing
  const handleGlobalDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDraggingExternal(false);
    const droppedFiles = Array.from(e.dataTransfer.files);
    if (droppedFiles.length === 0) return;

    const paths = droppedFiles
      .map((f) => window.dramacut.getPathForDroppedFile(f))
      .filter(Boolean);
    if (paths.length === 0) return;

    const state = useStudioStore.getState();
    if (state.activeModule === 'effects') {
      await runStudioAction(() => window.dramacut.importPathsToEffects(paths));
    } else if (state.activeModule === 'stitch') {
      const proj = getCurrentProject(state.snapshot);
      const slotID = state.selectedStitchSlotID ?? proj?.stitch.slots[0]?.id;
      if (slotID) {
        await runStudioAction(() => window.dramacut.importPathsToStitchSlot(paths, slotID));
      }
    } else if (state.activeModule !== 'mediaLibrary') {
      const snap = await runStudioAction(() => window.dramacut.addSources(paths));
      if (snap) setActiveModule('montage');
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
        if (e.dataTransfer.types.includes('Files')) {
          dragDepthRef.current += 1;
          if (activeModule !== 'mediaLibrary') {
            setIsDraggingExternal(true);
          }
        }
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          if (activeModule !== 'mediaLibrary') {
            setIsDraggingExternal(true);
          }
        }
      }}
      onDragLeave={() => {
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
            background: 'rgba(14, 18, 24, 0.9)',
            color: 'var(--accent)',
            fontSize: 12.5,
            fontWeight: 600,
            boxShadow: '0 8px 24px rgba(0, 0, 0, 0.35)',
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
            background: 'rgba(14, 18, 24, 0.72)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--accent)',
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
