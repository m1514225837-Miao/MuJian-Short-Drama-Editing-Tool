import React, { useEffect, useState } from 'react';
import { getPalette, resolveIsDark, type StudioPalette } from '@shared/theme';
import { drawEffectsOverlay } from '@shared/effects-canvas';
import { drawLayerOverlayToCanvas } from '@shared/effects-v2';
import {
  ensureFontLoadedForLayer,
  syncEffectsFontsWithDocument
} from './utils/effectsFontLoader';
import { getCurrentProject, runStudioAction, useStudioStore } from './store/useStudioStore';
import { TopBar } from './components/TopBar';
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

function applyPaletteVariables(palette: StudioPalette): void {
  const root = document.documentElement.style;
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

  // 1. Initial load & IPC event subscriptions
  useEffect(() => {
    let mounted = true;
    void window.dramacut.getState().then((initial) => {
      if (mounted) setSnapshot(initial);
    });

    const offState = window.dramacut.onStateUpdated((next) => {
      if (mounted) setSnapshot(next);
    });

    const offMenu = window.dramacut.onMenuCommand((cmd) => {
      if (cmd === 'open-settings') {
        openSettings('storage', 'center');
      } else if (cmd === 'undo') {
        const active = useStudioStore.getState().activeModule;
        void runStudioAction(() =>
          active === 'stitch'
            ? window.dramacut.undoStitch()
            : active === 'effects'
              ? window.dramacut.undoEffects()
              : window.dramacut.undoTimeline()
        );
      } else if (cmd === 'redo') {
        const active = useStudioStore.getState().activeModule;
        void runStudioAction(() =>
          active === 'stitch'
            ? window.dramacut.redoStitch()
            : active === 'effects'
              ? window.dramacut.redoEffects()
              : window.dramacut.redoTimeline()
        );
      }
    });

    const offRender = window.dramacut.onRenderEffectsFramesRequest(async (req) => {
      try {
        const w = Math.max(2, Math.round(req.width));
        const h = Math.max(2, Math.round(req.height));
        const totalFrames = Math.max(0, Math.round(req.totalFrames));
        if (totalFrames === 0) {
          window.dramacut.sendRenderedEffectsFrameChunk(req.requestId, new Uint8Array(0), true);
          return;
        }

        const customIcon = req.customIconDataURL
          ? await loadImageFromDataURL(req.customIconDataURL)
          : null;

        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          window.dramacut.sendRenderedEffectsFrameChunk(req.requestId, new Uint8Array(0), true);
          return;
        }

        const frameByteSize = w * h * 4;
        const batchCount = 2;
        for (let startIdx = 0; startIdx < totalFrames; startIdx += batchCount) {
          const endIdx = Math.min(totalFrames, startIdx + batchCount);
          const count = endIdx - startIdx;
          const chunk = new Uint8Array(frameByteSize * count);

          for (let f = startIdx; f < endIdx; f++) {
            const t = f / Math.max(1, req.fps);
            ctx.clearRect(0, 0, w, h);
            drawEffectsOverlay(ctx as unknown as Parameters<typeof drawEffectsOverlay>[0], w, h, t, req.config, req.events, customIcon);
            const rgba = ctx.getImageData(0, 0, w, h).data;
            chunk.set(rgba, (f - startIdx) * frameByteSize);
          }

          const isLast = endIdx >= totalFrames;
          window.dramacut.sendRenderedEffectsFrameChunk(req.requestId, chunk, isLast);
          if (!isLast) {
            await new Promise((r) => setTimeout(r, 0));
          }
        }
      } catch {
        window.dramacut.sendRenderedEffectsFrameChunk(req.requestId, new Uint8Array(0), true);
      }
    });

    const offLayerPNG = window.dramacut.onRenderEffectsLayerPNGRequest(async (req) => {
      try {
        const w = Math.max(2, Math.round(req.width));
        const h = Math.max(2, Math.round(req.height));
        const canvas = document.createElement('canvas');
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
          canvas.toBlob((b) => resolve(b), 'image/png')
        );
        if (!blob) {
          window.dramacut.sendRenderedEffectsLayerPNG(req.requestId, null);
          return;
        }
        const buf = new Uint8Array(await blob.arrayBuffer());
        window.dramacut.sendRenderedEffectsLayerPNG(req.requestId, buf);
      } catch {
        window.dramacut.sendRenderedEffectsLayerPNG(req.requestId, null);
      }
    });

    return () => {
      mounted = false;
      offState();
      offMenu();
      offRender();
      offLayerPNG();
    };
  }, [setSnapshot, openSettings]);

  // 2. Sync OS Dark/Light preference + apply CSS tokens
  useEffect(() => {
    const clearDrag = () => setIsDraggingExternal(false);
    window.addEventListener('drop', clearDrag, true);
    window.addEventListener('dragend', clearDrag, true);
    return () => {
      window.removeEventListener('drop', clearDrag, true);
      window.removeEventListener('dragend', clearDrag, true);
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
      if (mod && e.key.toLowerCase() === 'i') {
        e.preventDefault();
        const paths = await window.dramacut.pickFilesOrFolders({
          title: '选择视频文件或剧集文件夹',
          multiple: true,
          directories: true
        });
        if (paths.length > 0) {
          await runStudioAction(() => window.dramacut.addSources(paths));
          setActiveModule('montage');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setActiveModule]);

  // 4. Global File Drag & Drop Routing
  const handleGlobalDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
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
      await runStudioAction(() => window.dramacut.addSources(paths));
      setActiveModule('montage');
    }
  };

  if (!snapshot) {
    return (
      <div
        style={{
          width: '100vw',
          height: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'var(--window-bg)',
          color: 'var(--text-secondary)',
          fontSize: 13
        }}
      >
        正在初始化 幕剪 · DramaCut 工作台…
      </div>
    );
  }

  return (
    <div
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setIsDraggingExternal(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDraggingExternal(false);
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
          {activeModule === 'montage' && <MontageWorkbench />}
          {activeModule === 'effects' && <EffectsWorkbench />}
          {activeModule === 'stitch' && <StitchWorkbench />}
          {activeModule === 'mediaLibrary' && <MediaLibraryView />}
          {activeModule === 'projects' && <MyProjectsView />}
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
