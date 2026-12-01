import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  ipcMain,
  nativeImage,
  nativeTheme,
  Notification,
  powerMonitor,
  powerSaveBlocker,
  protocol,
  screen,
  session,
  Tray
} from 'electron';
import { toMediaURL } from '../shared/theme';
import type {
  EffectsLayerPNGRenderer,
  EffectsSubtitlePNGRenderer
} from './effects-v2-export';
import { getCrashLogsFolder, resolveAppIconPath, resolveTrayIconPath } from './paths';
import {
  isSensitiveAppMetadataFile,
  isSymlinkPath,
  isUncPath,
  redactSensitiveText,
  resolveCanonicalPathAllowMissing
} from './security-utils';
import { StudioController } from './studio-controller';
import { DesktopLifecycleCoordinator, type TrayMenuItemSpec } from './tray-and-lifecycle';
import {
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  loadWindowState,
  normalizeRestoredWindowBounds,
  resolveEffectiveMinWindowSize,
  saveWindowState,
  type DisplayWorkArea
} from './window-state';

// Must be called before app.whenReady()
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'dramacut-media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true
    }
  }
]);

app.commandLine.appendSwitch('enable-blink-features', 'AudioVideoTracks');

const ALLOWED_PROTOCOL_EXTS = new Set([
  'mp4',
  'm4v',
  'mov',
  'webm',
  'mkv',
  'avi',
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'bmp',
  'heic',
  'wav',
  'mp3',
  'm4a',
  'aac',
  'flac',
  'ogg',
  'ttf',
  'otf',
  'woff',
  'woff2'
]);

function mimeTypeForPath(filePath: string): string {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  switch (ext) {
    case 'mp4':
    case 'm4v':
      return 'video/mp4';
    case 'mov':
      return 'video/quicktime';
    case 'webm':
      return 'video/webm';
    case 'mkv':
      return 'video/x-matroska';
    case 'avi':
      return 'video/x-msvideo';
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
    case 'gif':
      return 'image/gif';
    case 'bmp':
      return 'image/bmp';
    case 'heic':
      return 'image/heic';
    case 'svg':
      return 'image/svg+xml';
    case 'wav':
      return 'audio/wav';
    case 'mp3':
      return 'audio/mpeg';
    case 'm4a':
    case 'aac':
      return 'audio/mp4';
    case 'flac':
      return 'audio/flac';
    case 'ogg':
      return 'audio/ogg';
    case 'ttf':
      return 'font/ttf';
    case 'otf':
      return 'font/otf';
    case 'woff':
      return 'font/woff';
    case 'woff2':
      return 'font/woff2';
    default:
      return 'application/octet-stream';
  }
}

// Only trust ELECTRON_RENDERER_URL in unpackaged development builds (BUG-060)
const DEV_RENDERER_URL = !app.isPackaged ? (process.env.ELECTRON_RENDERER_URL || '').trim() : '';

const DEV_RENDERER_ORIGIN = (() => {
  if (!DEV_RENDERER_URL) return '';
  try {
    return new URL(DEV_RENDERER_URL).origin;
  } catch {
    return '';
  }
})();

function buildMediaHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get('origin');
  const allowOrigin =
    origin === 'null' || (DEV_RENDERER_ORIGIN && origin === DEV_RENDERER_ORIGIN) ? origin : null;
  return {
    ...(allowOrigin
      ? {
          'Access-Control-Allow-Origin': allowOrigin,
          Vary: 'Origin'
        }
      : {}),
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Range',
    'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges',
    'Cross-Origin-Resource-Policy': 'cross-origin',
    'X-Content-Type-Options': 'nosniff'
  };
}

function getCrashLogPath(): string {
  return path.join(getCrashLogsFolder(), 'crash.log');
}

function appendCrashLog(tag: string, details: string): void {
  const safeDetails = redactSensitiveText(details);
  const entry = `[${new Date().toISOString()}] [${tag}]\n${safeDetails}\n${'-'.repeat(60)}\n`;
  // eslint-disable-next-line no-console
  console.error(entry);
  try {
    const logPath = getCrashLogPath();
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    if (fs.existsSync(logPath) && fs.statSync(logPath).size > 2 * 1024 * 1024) {
      const prev = fs.readFileSync(logPath, 'utf8');
      fs.writeFileSync(logPath, prev.slice(-512 * 1024), { encoding: 'utf8', mode: 0o600 });
    }
    fs.appendFileSync(logPath, entry, { encoding: 'utf8', mode: 0o600 });
    if (process.platform !== 'win32') {
      try {
        fs.chmodSync(logPath, 0o600);
      } catch {
        // non-fatal chmod failure
      }
    }
  } catch {
    // ignore disk write failures
  }
}

function registerMediaProtocol(): void {
  protocol.handle('dramacut-media', async (request) => {
    const baseHeaders = buildMediaHeaders(request);
    try {
      const method = request.method.toUpperCase();
      if (method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: baseHeaders });
      }
      if (method !== 'GET' && method !== 'HEAD') {
        return new Response('Method Not Allowed', { status: 405, headers: baseHeaders });
      }
      // Fail-closed if StudioController has not initialized (BUG-061)
      if (!studio) {
        return new Response('Forbidden', { status: 403, headers: baseHeaders });
      }
      const url = new URL(request.url);
      const rawPath = url.searchParams.get('path');
      if (!rawPath || rawPath.includes('\0') || isUncPath(rawPath)) {
        return new Response('Missing path', { status: 400, headers: baseHeaders });
      }
      const resolvedPath = path.resolve(rawPath);
      const rawExt = path.extname(resolvedPath).slice(1).toLowerCase();
      // Authorize BEFORE probing disk existence so unauthorized paths uniformly return 403
      // without exposing a 403-vs-404 file existence side-channel (QA-P2-08)
      if (
        !ALLOWED_PROTOCOL_EXTS.has(rawExt) ||
        isSensitiveAppMetadataFile(resolvedPath) ||
        !studio.isAllowedMediaProtocolPath(resolvedPath)
      ) {
        return new Response('Forbidden', { status: 403, headers: baseHeaders });
      }
      // Resolve symlink realpath and re-verify extension & authorization against TOCTOU symlink swaps (BUG-061)
      let realPath: string;
      let stat: fs.Stats;
      try {
        realPath = await fs.promises.realpath(resolvedPath);
        stat = await fs.promises.stat(realPath);
      } catch {
        return new Response('Not Found', { status: 404, headers: baseHeaders });
      }
      if (!stat.isFile()) {
        return new Response('Not Found', { status: 404, headers: baseHeaders });
      }
      const realExt = path.extname(realPath).slice(1).toLowerCase();
      if (
        !ALLOWED_PROTOCOL_EXTS.has(realExt) ||
        isSensitiveAppMetadataFile(resolvedPath) ||
        isSensitiveAppMetadataFile(realPath) ||
        !studio.isAllowedMediaProtocolPath(realPath, { alreadyCanonical: true })
      ) {
        return new Response('Forbidden', { status: 403, headers: baseHeaders });
      }
      const filePath = realPath;
      const total = stat.size;
      const mime = mimeTypeForPath(filePath);
      if (total === 0) {
        return new Response(method === 'HEAD' ? null : new Uint8Array(0), {
          status: 200,
          headers: {
            ...baseHeaders,
            'Content-Type': mime,
            'Content-Length': '0',
            'Accept-Ranges': 'bytes'
          }
        });
      }
      const rangeHeader = request.headers.get('range');

      if (rangeHeader && rangeHeader.startsWith('bytes=')) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
        if (match) {
          let start = match[1] ? Number.parseInt(match[1], 10) : 0;
          let end = match[2] ? Number.parseInt(match[2], 10) : total - 1;
          if (!match[1] && match[2]) {
            const suffixLen = Number.parseInt(match[2], 10);
            if (!Number.isFinite(suffixLen) || suffixLen <= 0) {
              return new Response('Range Not Satisfiable', {
                status: 416,
                headers: { ...baseHeaders, 'Content-Range': `bytes */${total}` }
              });
            }
            start = Math.max(0, total - suffixLen);
            end = total - 1;
          } else if (match[1] && match[2] && start > end) {
            return new Response('Range Not Satisfiable', {
              status: 416,
              headers: { ...baseHeaders, 'Content-Range': `bytes */${total}` }
            });
          } else if (match[1] && start >= total) {
            return new Response('Range Not Satisfiable', {
              status: 416,
              headers: { ...baseHeaders, 'Content-Range': `bytes */${total}` }
            });
          } else if (!match[1] && !match[2]) {
            return new Response('Range Not Satisfiable', {
              status: 416,
              headers: { ...baseHeaders, 'Content-Range': `bytes */${total}` }
            });
          }
          start = Math.max(0, Math.min(start, total - 1));
          end = Math.max(start, Math.min(end, total - 1));
          const chunkSize = end - start + 1;
          if (method === 'HEAD') {
            return new Response(null, {
              status: 206,
              headers: {
                ...baseHeaders,
                'Content-Type': mime,
                'Content-Range': `bytes ${start}-${end}/${total}`,
                'Content-Length': String(chunkSize),
                'Accept-Ranges': 'bytes'
              }
            });
          }
          if (request.signal?.aborted) {
            return new Response(null, { status: 499, headers: baseHeaders });
          }
          const stream = fs.createReadStream(filePath, { start, end });
          const onAbort = () => stream.destroy();
          stream.on('error', () => stream.destroy());
          stream.once('close', () => request.signal?.removeEventListener('abort', onAbort));
          request.signal?.addEventListener('abort', onAbort, { once: true });
          const webStream = Readable.toWeb(stream) as unknown as ReadableStream;
          return new Response(webStream, {
            status: 206,
            headers: {
              ...baseHeaders,
              'Content-Type': mime,
              'Content-Range': `bytes ${start}-${end}/${total}`,
              'Content-Length': String(chunkSize),
              'Accept-Ranges': 'bytes'
            }
          });
        }
      }

      if (method === 'HEAD') {
        return new Response(null, {
          status: 200,
          headers: {
            ...baseHeaders,
            'Content-Type': mime,
            'Content-Length': String(total),
            'Accept-Ranges': 'bytes'
          }
        });
      }
      if (request.signal?.aborted) {
        return new Response(null, { status: 499, headers: baseHeaders });
      }
      const stream = fs.createReadStream(filePath);
      const onAbort = () => stream.destroy();
      stream.on('error', () => stream.destroy());
      stream.once('close', () => request.signal?.removeEventListener('abort', onAbort));
      request.signal?.addEventListener('abort', onAbort, { once: true });
      const webStream = Readable.toWeb(stream) as unknown as ReadableStream;
      return new Response(webStream, {
        status: 200,
        headers: {
          ...baseHeaders,
          'Content-Type': mime,
          'Content-Length': String(total),
          'Accept-Ranges': 'bytes'
        }
      });
    } catch (err) {
      return new Response(err instanceof Error ? err.message : 'Server Error', {
        status: 500,
        headers: baseHeaders
      });
    }
  });
}

let mainWindow: BrowserWindow | null = null;
let studio: StudioController | null = null;
let appTray: Tray | null = null;
let lifecycle: DesktopLifecycleCoordinator | null = null;
let pendingOpenSettingsAfterLoad = false;
let rendererReadyForMenuCommands = false;
let lastTaskbarProgressKey = '';

// Renderer OffscreenCanvas PNG bridge (Effects 2.0 text/banner/subtitle layers)
interface RenderSessionCallbacks {
  resolve: (png: Uint8Array | null) => void;
  reject: (err: Error) => void;
  touchHeartbeat: () => void;
}
const activeLayerPNGSessions = new Map<string, RenderSessionCallbacks>();
const activeSubtitlePNGSessions = new Map<string, RenderSessionCallbacks>();

function notifyRendererCancelOffscreen(requestId: string): void {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('effects:cancelOffscreenRender', requestId);
    }
  } catch {
    // ignore send failure during teardown
  }
}

function settleAllRenderSessions(): void {
  const err = new Error('主窗口已关闭或重载，离屏图层渲染已中止。');
  for (const [id, cb] of Array.from(activeLayerPNGSessions.entries())) {
    activeLayerPNGSessions.delete(id);
    cb.reject(err);
  }
  for (const [id, cb] of Array.from(activeSubtitlePNGSessions.entries())) {
    activeSubtitlePNGSessions.delete(id);
    cb.reject(err);
  }
}

const rendererLayerPNGRenderer: EffectsLayerPNGRenderer = async (params) => {
  if (params.signal?.aborted) throw new DOMException('已取消', 'AbortError');
  if (!mainWindow || mainWindow.isDestroyed()) {
    throw new Error('主窗口不可用，无法执行文字/横幅图层离屏渲染。');
  }
  const requestId = crypto.randomUUID();
  return await new Promise<Uint8Array | null>((resolve, reject) => {
    let done = false;
    let timer: NodeJS.Timeout;
    const armTimer = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        notifyRendererCancelOffscreen(requestId);
        finishErr(new Error('文字/横幅图层离屏渲染超时（45 秒），请重试。'));
      }, 45000);
    };
    const cleanup = () => {
      clearTimeout(timer);
      params.signal?.removeEventListener('abort', onAbort);
      activeLayerPNGSessions.delete(requestId);
    };
    const finishOk = (png: Uint8Array | null) => {
      if (done) return;
      done = true;
      cleanup();
      if (!png || png.byteLength === 0) {
        reject(new Error('渲染进程未能生成有效的文字/横幅 PNG 图像，已中止导出以避免生成纯色块。'));
        return;
      }
      resolve(png);
    };
    const finishErr = (err: Error) => {
      if (done) return;
      done = true;
      cleanup();
      reject(err);
    };
    const onAbort = () => {
      notifyRendererCancelOffscreen(requestId);
      finishErr(new DOMException('已取消', 'AbortError'));
    };
    armTimer();
    params.signal?.addEventListener('abort', onAbort, { once: true });
    activeLayerPNGSessions.set(requestId, {
      resolve: finishOk,
      reject: finishErr,
      touchHeartbeat: () => {
        if (!done) armTimer();
      }
    });
    try {
      mainWindow!.webContents.send('effects:renderLayerPNG', {
        requestId,
        width: params.width,
        height: params.height,
        layer: params.layer
      });
    } catch (err) {
      finishErr(err instanceof Error ? err : new Error(String(err)));
    }
  });
};

const rendererSubtitlePNGRenderer: EffectsSubtitlePNGRenderer = async (params) => {
  if (params.signal?.aborted) throw new DOMException('已取消', 'AbortError');
  if (!mainWindow || mainWindow.isDestroyed()) {
    throw new Error('主窗口不可用，无法执行字幕图层离屏渲染。');
  }
  const requestId = crypto.randomUUID();
  return await new Promise<Uint8Array | null>((resolve, reject) => {
    let done = false;
    let timer: NodeJS.Timeout;
    const armTimer = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        notifyRendererCancelOffscreen(requestId);
        finishErr(new Error('字幕图层离屏渲染超时（45 秒），请重试。'));
      }, 45000);
    };
    const cleanup = () => {
      clearTimeout(timer);
      params.signal?.removeEventListener('abort', onAbort);
      activeSubtitlePNGSessions.delete(requestId);
    };
    const finishOk = (png: Uint8Array | null) => {
      if (done) return;
      done = true;
      cleanup();
      if (!png || png.byteLength === 0) {
        reject(new Error('渲染进程未能生成有效的字幕 PNG 图像，已中止导出以避免生成空白字幕块。'));
        return;
      }
      resolve(png);
    };
    const finishErr = (err: Error) => {
      if (done) return;
      done = true;
      cleanup();
      reject(err);
    };
    const onAbort = () => {
      notifyRendererCancelOffscreen(requestId);
      finishErr(new DOMException('已取消', 'AbortError'));
    };
    armTimer();
    params.signal?.addEventListener('abort', onAbort, { once: true });
    activeSubtitlePNGSessions.set(requestId, {
      resolve: finishOk,
      reject: finishErr,
      touchHeartbeat: () => {
        if (!done) armTimer();
      }
    });
    try {
      mainWindow!.webContents.send('effects:renderSubtitlePNG', {
        requestId,
        width: params.width,
        height: params.height,
        cue: params.cue,
        config: params.config,
        cropBand: params.cropBand
      });
    } catch (err) {
      finishErr(err instanceof Error ? err : new Error(String(err)));
    }
  });
};

function createTrayImage(): Electron.NativeImage | null {
  const iconPath = resolveTrayIconPath(process.platform);
  if (!iconPath) return null;
  try {
    const raw = nativeImage.createFromPath(iconPath);
    if (raw.isEmpty()) return null;
    if (process.platform === 'win32') {
      return raw;
    }
    if (process.platform === 'darwin') {
      // Build crisp 1x (18px) + 2x (36px) menu bar icon for Retina displays
      const trayImg = nativeImage.createEmpty();
      const png1x = raw.resize({ width: 18, height: 18, quality: 'best' }).toPNG();
      const png2x = raw.resize({ width: 36, height: 36, quality: 'best' }).toPNG();
      trayImg.addRepresentation({ scaleFactor: 1.0, width: 18, height: 18, buffer: png1x });
      trayImg.addRepresentation({ scaleFactor: 2.0, width: 36, height: 36, buffer: png2x });
      return trayImg;
    }
    return raw.resize({ width: 24, height: 24, quality: 'best' });
  } catch {
    return null;
  }
}

function showDesktopNotification(title: string, body: string, onClick?: () => void): void {
  try {
    if (Notification.isSupported()) {
      const iconPath = resolveAppIconPath();
      const notification = new Notification({
        title,
        body,
        ...(iconPath && process.platform !== 'darwin' ? { icon: iconPath } : {})
      });
      if (onClick) {
        notification.on('click', () => onClick());
      }
      notification.show();
      return;
    }
  } catch {
    // Fallback to Windows tray balloon below if available
  }
  if (process.platform === 'win32' && appTray && !appTray.isDestroyed()) {
    try {
      appTray.displayBalloon({
        title,
        content: body,
        respectQuietTime: true
      });
    } catch {
      // ignore balloon errors
    }
  }
}

function showAndFocusMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    if (!app.isReady()) return;
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  if (!mainWindow.isVisible()) {
    mainWindow.show();
  }
  if (process.platform === 'darwin') {
    app.show?.();
  }
  mainWindow.focus();
}

function openSettingsInMainWindow(): void {
  const needsFreshWindow = !mainWindow || mainWindow.isDestroyed();
  showAndFocusMainWindow();
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (needsFreshWindow || !rendererReadyForMenuCommands) {
    pendingOpenSettingsAfterLoad = true;
  } else {
    mainWindow.webContents.send('menu:command', 'open-settings');
  }
}

function applyTrayMenuSpec(items: TrayMenuItemSpec[], tooltip: string): void {
  if (!appTray || appTray.isDestroyed()) return;
  try {
    appTray.setToolTip(tooltip);
    const template: Electron.MenuItemConstructorOptions[] = items.map((item) => {
      if (item.type === 'separator') {
        return { type: 'separator' as const };
      }
      return {
        label: item.label ?? '',
        enabled: item.enabled ?? true,
        ...(item.action
          ? {
              click: () => {
                lifecycle?.handleTrayAction(item.action!);
              }
            }
          : {})
      };
    });
    appTray.setContextMenu(Menu.buildFromTemplate(template));
  } catch {
    // ignore tray menu update errors during shutdown
  }
}

function applyTaskbarProgressState(activeCount: number, progressFraction: number | null): void {
  const winAlive = Boolean(mainWindow && !mainWindow.isDestroyed());
  const quantized =
    activeCount > 0
      ? typeof progressFraction === 'number' && Number.isFinite(progressFraction)
        ? Math.max(0, Math.min(1, Math.round(progressFraction * 100) / 100))
        : 2
      : -1;
  const key = `${winAlive ? 1 : 0}:${activeCount}:${quantized}`;
  if (key === lastTaskbarProgressKey) return;
  lastTaskbarProgressKey = key;

  if (winAlive && mainWindow) {
    try {
      mainWindow.setProgressBar(quantized);
    } catch {
      // ignore unsupported desktop environments
    }
  }
  if (process.platform === 'darwin') {
    try {
      app.dock?.setBadge(activeCount > 0 ? String(activeCount) : '');
    } catch {
      // ignore dock badge errors
    }
  }
}

function initTrayAndLifecycle(): void {
  const trayImage = createTrayImage();
  if (trayImage) {
    try {
      const tray = new Tray(trayImage);
      appTray = tray;
      if (process.platform !== 'darwin') {
        tray.on('click', () => lifecycle?.handleTrayPrimaryClick());
        tray.on('double-click', () => lifecycle?.handleTrayPrimaryClick());
      }
      if (process.platform === 'win32') {
        tray.on('balloon-click', () => lifecycle?.showWindowFromTray());
      }
    } catch (err) {
      appTray = null;
      appendCrashLog(
        'TRAY_INIT_FAILED',
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  lifecycle = new DesktopLifecycleCoordinator({
    platform: process.platform,
    getActiveWorkSummary: () =>
      studio?.getActiveBackgroundStatusSummary() ?? {
        count: 0,
        phase: '',
        progressFraction: null
      },
    isTrayAvailable: () => Boolean(appTray && !appTray.isDestroyed()),
    getWindowState: () => {
      const exists = Boolean(mainWindow && !mainWindow.isDestroyed());
      return {
        exists,
        visible: exists ? mainWindow!.isVisible() : false,
        minimized: exists ? mainWindow!.isMinimized() : false
      };
    },
    showAndFocusWindow: () => showAndFocusMainWindow(),
    hideWindow: () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.hide();
      }
    },
    closeWindowNow: () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.close();
      }
    },
    quitAppNow: () => {
      app.quit();
    },
    cancelAllBackgroundWork: () => {
      studio?.cancelAllBackgroundWork();
      syncPowerSaveBlocker();
    },
    settleRenderSessions: () => {
      settleAllRenderSessions();
    },
    openSettings: () => {
      openSettingsInMainWindow();
    },
    showConfirmDialog: async (spec) => {
      const opts: Electron.MessageBoxOptions = {
        type: 'warning',
        title: spec.title,
        message: spec.message,
        detail: spec.detail,
        buttons: spec.buttons,
        defaultId: spec.defaultId,
        cancelId: spec.cancelId
      };
      const targetWin =
        mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() ? mainWindow : null;
      const res = targetWin
        ? await dialog.showMessageBox(targetWin, opts)
        : await dialog.showMessageBox(opts);
      return res.response;
    },
    applyTrayMenu: (items, tooltip) => applyTrayMenuSpec(items, tooltip),
    applyTaskbarProgress: (activeCount, progressFraction) =>
      applyTaskbarProgressState(activeCount, progressFraction),
    notifyMinimizedToTray: (activeCount) => {
      showDesktopNotification(
        '幕剪已最小化到系统托盘',
        activeCount > 0
          ? `当前有 ${activeCount} 个后台任务继续执行，点击托盘图标可随时恢复窗口。`
          : '点击托盘图标可随时恢复窗口。',
        () => lifecycle?.showWindowFromTray()
      );
    },
    notifyBackgroundWorkCompleted: () => {
      showDesktopNotification(
        '幕剪 · 后台任务已完成',
        '所有分析或导出任务已执行完毕，点击返回幕剪查看结果。',
        () => lifecycle?.showWindowFromTray()
      );
    },
    destroyTray: () => {
      if (appTray && !appTray.isDestroyed()) {
        try {
          appTray.destroy();
        } catch {
          // ignore
        }
      }
      appTray = null;
    }
  });
}

function setupApplicationMenu(): void {
  const isMac = process.platform === 'darwin';
  const sendCmd = (cmd: 'open-settings' | 'undo' | 'redo') => {
    if (cmd === 'open-settings') {
      openSettingsInMainWindow();
      return;
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('menu:command', cmd);
    }
  };

  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: '幕剪',
            submenu: [
              { role: 'about' as const, label: '关于 幕剪' },
              { type: 'separator' as const },
              {
                label: '设置…',
                accelerator: 'CmdOrCtrl+,',
                click: () => sendCmd('open-settings')
              },
              { type: 'separator' as const },
              { role: 'hide' as const, label: '隐藏 幕剪' },
              { role: 'hideOthers' as const, label: '隐藏其他' },
              { role: 'unhide' as const, label: '显示全部' },
              { type: 'separator' as const },
              { role: 'quit' as const, label: '退出 幕剪' }
            ]
          }
        ]
      : []),
    {
      label: '文件',
      submenu: [
        ...(!isMac
          ? [
              {
                label: '设置…',
                accelerator: 'CmdOrCtrl+,',
                click: () => sendCmd('open-settings')
              },
              { type: 'separator' as const }
            ]
          : []),
        isMac ? { role: 'close' as const, label: '关闭窗口' } : { role: 'quit' as const, label: '退出' }
      ]
    },
    {
      label: '编辑',
      submenu: [
        {
          label: '撤销上一步操作',
          accelerator: 'CmdOrCtrl+Z',
          click: () => sendCmd('undo')
        },
        {
          label: '重做上一步操作',
          accelerator: isMac ? 'Cmd+Shift+Z' : 'Ctrl+Shift+Z',
          click: () => sendCmd('redo')
        },
        ...(!isMac
          ? [
              {
                label: '重做（Ctrl+Y）',
                accelerator: 'Ctrl+Y',
                visible: false,
                click: () => sendCmd('redo')
              }
            ]
          : []),
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '拷贝' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' }
      ]
    },
    {
      label: '视图',
      submenu: [
        {
          label: '重新加载界面',
          accelerator: 'CmdOrCtrl+R',
          click: () => {
            if (!mainWindow || mainWindow.isDestroyed()) return;
            const activeCount = studio?.getActiveBackgroundWorkCount() ?? 0;
            if (app.isPackaged && activeCount > 0) {
              void dialog
                .showMessageBox(mainWindow, {
                  type: 'warning',
                  title: '仍有后台任务正在运行',
                  message: `当前有 ${activeCount} 个任务正在后台执行，重新加载界面会中止正在进行的特效离屏渲染。`,
                  detail: '确定要现在重新加载界面吗？',
                  buttons: ['取消', '仍要重新加载'],
                  defaultId: 0,
                  cancelId: 0
                })
                .then((res) => {
                  if (res.response === 1 && mainWindow && !mainWindow.isDestroyed()) {
                    rendererCrashTimestamps.length = 0;
                    loadRendererEntry(mainWindow);
                  }
                })
                .catch((err) => {
                  appendCrashLog('RELOAD_DIALOG_ERROR', err instanceof Error ? err.message : String(err));
                });
              return;
            }
            rendererCrashTimestamps.length = 0;
            loadRendererEntry(mainWindow);
          }
        },
        ...(!app.isPackaged
          ? [{ role: 'toggleDevTools' as const, label: '开发者工具' }]
          : []),
        { type: 'separator' as const },
        { role: 'togglefullscreen', label: '全屏' }
      ]
    }
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function isTrustedIpcSender(
  event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent
): boolean {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (event.sender !== mainWindow.webContents) return false;
  const frame = event.senderFrame;
  if (!frame || frame !== mainWindow.webContents.mainFrame) return false;
  const frameUrl = frame.url || event.sender.getURL();
  return Boolean(frameUrl && isAllowedRendererNavigation(frameUrl));
}

let lastDeliveredStateVersion = -1;
let pendingBroadcastSnapshot: import('../shared/types').StudioStateSnapshot | null = null;
let broadcastScheduled = false;

/**
 * Coalesced macrotask (`setImmediate`) state broadcaster (BUG-045):
 * Unlike `queueMicrotask`, `setImmediate` always drains AFTER all microtask continuations
 * (including `await listener()` -> `markReturnedSnapshotDelivered(res)`), guaranteeing
 * zero duplicate 3.4MB IPC-return + `studio:stateUpdated` snapshot clones.
 */
function scheduleStateBroadcast(snapshot: import('../shared/types').StudioStateSnapshot): void {
  pendingBroadcastSnapshot = snapshot;
  if (broadcastScheduled) return;
  broadcastScheduled = true;
  setImmediate(() => {
    broadcastScheduled = false;
    const snap = pendingBroadcastSnapshot;
    pendingBroadcastSnapshot = null;
    const ver = typeof snap?.stateVersion === 'number' ? snap.stateVersion : -1;
    if (!snap || (ver >= 0 && ver <= lastDeliveredStateVersion)) return;
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (ver >= 0) {
        lastDeliveredStateVersion = ver;
      }
      mainWindow.webContents.send('studio:stateUpdated', snap);
    }
  });
}

function markReturnedSnapshotDelivered(result: unknown): void {
  if (!result || typeof result !== 'object') return;
  const obj = result as Record<string, unknown>;
  if (typeof obj.stateVersion === 'number') {
    lastDeliveredStateVersion = Math.max(lastDeliveredStateVersion, obj.stateVersion);
  } else if (
    obj.snapshot &&
    typeof obj.snapshot === 'object' &&
    typeof (obj.snapshot as Record<string, unknown>).stateVersion === 'number'
  ) {
    lastDeliveredStateVersion = Math.max(
      lastDeliveredStateVersion,
      (obj.snapshot as Record<string, unknown>).stateVersion as number
    );
  }
}

function registerIPC(ctrl: StudioController): void {
  const safeIpc = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    handle: (channel: string, listener: (event: Electron.IpcMainInvokeEvent, ...args: any[]) => any) => {
      ipcMain.handle(channel, async (event, ...args) => {
        if (!isTrustedIpcSender(event)) {
          throw new Error('拒绝来自未授权帧或窗口上下文的 IPC 调用。');
        }
        const maybePromise = listener(event, ...args);
        const res =
          maybePromise && typeof (maybePromise as PromiseLike<unknown>).then === 'function'
            ? await maybePromise
            : maybePromise;
        // Suppress redundant `studio:stateUpdated` clone when the IPC return value already delivers this exact stateVersion (BUG-045)
        markReturnedSnapshotDelivered(res);
        return res;
      });
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    on: (channel: string, listener: (event: Electron.IpcMainEvent, ...args: any[]) => void) => {
      ipcMain.on(channel, (event, ...args) => {
        if (!isTrustedIpcSender(event)) {
          event.returnValue = false;
          return;
        }
        listener(event, ...args);
      });
    }
  };
  safeIpc.handle('studio:getState', () => {
    rendererReadyForMenuCommands = true;
    const snap = ctrl.getSnapshot();
    if (pendingOpenSettingsAfterLoad) {
      pendingOpenSettingsAfterLoad = false;
      setImmediate(() => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('menu:command', 'open-settings');
        }
      });
    }
    return snap;
  });
  safeIpc.handle('studio:getThumbnailDataURL', (_, sourceID: string, second: number) =>
    ctrl.getThumbnailDataURL(sourceID, second)
  );
  safeIpc.handle('studio:getMediaAssetThumbMeta', (_, filePath: string) =>
    ctrl.getMediaAssetThumbMeta(filePath)
  );
  safeIpc.handle('studio:getMediaAssetThumbMetaBatch', (_, filePaths: string[]) =>
    ctrl.getMediaAssetThumbMetaBatch(filePaths)
  );
  safeIpc.handle('studio:getTimelineWaveform', (_, filePath: string, bucketCount?: number) =>
    ctrl.getTimelineWaveform(filePath, bucketCount)
  );
  safeIpc.handle(
    'studio:getDetailedWaveform',
    (_, filePath: string, audioStreamIndex?: number | null, samplesPerSecond?: number) =>
      ctrl.getDetailedWaveform(filePath, audioStreamIndex, samplesPerSecond)
  );
  safeIpc.handle(
    'studio:getVideoFilmstrip',
    async (_, filePath: string, frameCount?: number) => {
      const info = await ctrl.getVideoFilmstrip(filePath, frameCount);
      if (!info) return null;
      return {
        spriteUrl: toMediaURL(info.spritePath),
        frameCount: info.frameCount,
        frameWidth: info.frameWidth,
        frameHeight: info.frameHeight,
        duration: info.duration
      };
    }
  );
  safeIpc.handle('studio:getLocalImageDimensions', (_, filePath: string) =>
    ctrl.getLocalImageDimensions(filePath)
  );
  safeIpc.handle('studio:probeAudioDuration', (_, filePath: string) =>
    ctrl.probeAudioDuration(filePath)
  );
  safeIpc.handle('studio:resolvePlayableOverlayProxy', async (_, filePath: string, hasAlpha?: boolean) => {
    const playable = await ctrl.resolvePlayableOverlayProxy(filePath, hasAlpha);
    return toMediaURL(playable);
  });
  safeIpc.handle('studio:getEffectsSFXURLs', (_, config) => {
    const paths = ctrl.getEffectsSFXPaths(config);
    return {
      领奖弹窗: toMediaURL(paths['领奖弹窗']),
      金币纸币飞入: toMediaURL(paths['金币纸币飞入']),
      提现点击: toMediaURL(paths['提现点击']),
      到账提示音: toMediaURL(paths['到账提示音'])
    };
  });
  safeIpc.handle('studio:auditionEffectsSFX', (_, slot, config) =>
    toMediaURL(ctrl.auditionEffectsSFX(slot, config))
  );
  safeIpc.handle('studio:getActiveSoundSpans', (_, fp, ord, start, dur) =>
    ctrl.getActiveSoundSpans(fp, ord, start, dur)
  );
  safeIpc.handle('studio:renderCompatibleStitchPreview', async (_, slices, aspectFit, res) =>
    toMediaURL(await ctrl.renderCompatibleStitchPreview(slices, aspectFit, res))
  );
  safeIpc.handle('studio:renderCompatibleTimelinePreview', async (_, clips, res) =>
    toMediaURL(await ctrl.renderCompatibleTimelinePreview(clips, res))
  );

  safeIpc.on('studio:authorizeDroppedPath', (event, rawPath: unknown) => {
    try {
      const trimmed = typeof rawPath === 'string' ? rawPath.trim() : '';
      if (!trimmed || trimmed.includes('\0') || isUncPath(trimmed)) {
        event.returnValue = false;
        return;
      }
      const resolved = path.resolve(trimmed);
      if (isSymlinkPath(resolved)) {
        event.returnValue = false;
        return;
      }
      const canonical = resolveCanonicalPathAllowMissing(resolved);
      if (isSensitiveAppMetadataFile(resolved) || isSensitiveAppMetadataFile(canonical)) {
        event.returnValue = false;
        return;
      }
      const st = fs.lstatSync(canonical);
      if (st.isDirectory()) {
        ctrl.authorizeReadFolderPath(canonical);
      } else if (st.isFile()) {
        ctrl.authorizeOpenPath(canonical);
      }
      event.returnValue = true;
    } catch {
      event.returnValue = false;
    }
  });
  safeIpc.handle('studio:pickFilesOrFolders', (_, opts) => ctrl.pickFilesOrFolders(opts));
  safeIpc.handle('studio:pickSavePath', (_, defName, folder) => ctrl.pickSavePath(defName, folder));
  safeIpc.handle('studio:openInFileManager', (_, target, reveal) =>
    ctrl.openInFileManager(target, reveal)
  );

  safeIpc.handle('studio:selectProject', (_, idx) => ctrl.selectProject(idx));
  safeIpc.handle('studio:selectProjectByID', (_, id) => ctrl.selectProjectByID(id));
  safeIpc.handle('studio:createProject', (_, name) => ctrl.createProject(name));
  safeIpc.handle('studio:renameProject', (_, id, name, opts) =>
    ctrl.renameProject(id, name, opts)
  );
  safeIpc.handle('studio:deleteProject', (_, id) => ctrl.deleteProject(id));
  safeIpc.handle('studio:retryProject', (_, id) => ctrl.retryProject(id));
  safeIpc.handle('studio:updateProjectMeta', (_, pid, patch) =>
    ctrl.updateProjectMeta(pid, patch)
  );
  safeIpc.handle('studio:removeExportRecord', (_, pid, eid) => ctrl.removeExportRecord(pid, eid));
  safeIpc.handle('studio:removeExportRecords', (_, pid, eids) =>
    ctrl.removeExportRecords(pid, eids)
  );
  safeIpc.handle('studio:setExportRecordsReviewStatus', (_, pid, eids, status) =>
    ctrl.setExportRecordsReviewStatus(pid, eids, status)
  );
  safeIpc.handle('studio:cleanMissingExportRecords', (_, pid) =>
    ctrl.cleanMissingExportRecords(pid)
  );

  safeIpc.handle('studio:addSources', (_, paths) => ctrl.addSources(paths));
  safeIpc.handle('studio:resolveImportConflicts', (_, session) => ctrl.resolveImportConflicts(session));
  safeIpc.handle('studio:cancelImportConflicts', () => ctrl.cancelImportConflicts());
  safeIpc.handle('studio:updateSource', (_, sid, patch, inv) => ctrl.updateSource(sid, patch, inv));
  safeIpc.handle('studio:relocateSource', (_, sid) => ctrl.relocateSource(sid));
  safeIpc.handle('studio:removeSource', (_, sid) => ctrl.removeSource(sid));
  safeIpc.handle('studio:removeSources', (_, sids) => ctrl.removeSources(sids));
  safeIpc.handle('studio:redetectEpisodes', () => ctrl.redetectEpisodes());
  safeIpc.handle('studio:updateProject', (_, patch) => ctrl.updateProject(patch));
  safeIpc.handle('studio:refreshLocalCandidates', (_, params) => ctrl.refreshLocalCandidates(params));
  safeIpc.handle('studio:applyCandidate', (_, cid) => ctrl.applyCandidate(cid));
  safeIpc.handle('studio:appendClipsToTimeline', (_, clips, label) =>
    ctrl.appendClipsToTimeline(clips, label)
  );
  safeIpc.handle('studio:replaceTimelineClip', (_, tid, clip) => ctrl.replaceTimelineClip(tid, clip));
  safeIpc.handle('studio:setTimelineClips', (_, clips, label) => ctrl.setTimelineClips(clips, label));
  safeIpc.handle('studio:recordReorderSnapshot', (_, prev) => ctrl.recordReorderSnapshot(prev));
  safeIpc.handle('studio:saveTimelineVersion', () => ctrl.saveTimelineVersion());
  safeIpc.handle('studio:restoreTimelineVersion', (_, vid) => ctrl.restoreTimelineVersion(vid));
  safeIpc.handle('studio:undoTimeline', () => ctrl.undoTimeline());
  safeIpc.handle('studio:redoTimeline', () => ctrl.redoTimeline());

  safeIpc.handle('studio:estimateAnalysis', (_, ids, inc, keep, options) =>
    ctrl.estimateAnalysis(ids, inc, keep, options)
  );
  safeIpc.handle('studio:saveAnalysisPromptPreset', (_, preset) =>
    ctrl.saveAnalysisPromptPreset(preset)
  );
  safeIpc.handle('studio:deleteAnalysisPromptPreset', (_, presetID) =>
    ctrl.deleteAnalysisPromptPreset(presetID)
  );
  safeIpc.handle('studio:polishAnalysisFocusPrompt', (_, params) =>
    ctrl.polishAnalysisFocusPrompt(params)
  );
  safeIpc.handle('studio:enqueueAnalyze', (_, params) => ctrl.enqueueAnalyze(params));
  safeIpc.handle('studio:reanalyzeSingle', (_, sid, keep) => ctrl.reanalyzeSingle(sid, keep));
  safeIpc.handle('studio:translateEpisode', (_, sid, code, label) =>
    ctrl.translateEpisode(sid, code, label)
  );
  safeIpc.handle('studio:translateAllTranscribed', (_, code, label) =>
    ctrl.translateAllTranscribed(code, label)
  );
  safeIpc.handle('studio:requestAIMontageDirection', (_, ids) =>
    ctrl.requestAIMontageDirection(ids)
  );
  safeIpc.handle('studio:cancelJob', (_, jid) => ctrl.cancelJob(jid));
  safeIpc.handle('studio:exportSingle', (_, dest) => ctrl.exportSingle(dest));
  safeIpc.handle('studio:enqueueBatchExport', (_, cids, res, opts) =>
    ctrl.enqueueBatchExport(cids, res, opts)
  );
  safeIpc.handle('studio:sendMontageToEffects', () => ctrl.sendMontageToEffects());
  safeIpc.handle('studio:sendExportRecordToEffects', (_, rec, pid) =>
    ctrl.sendExportRecordToEffects(rec, pid)
  );
  safeIpc.handle('studio:sendExportRecordsToEffects', (_, recs, pid) =>
    ctrl.sendExportRecordsToEffects(recs, pid)
  );
  safeIpc.handle('studio:sendExportRecordsToStitch', (_, recs, pid, slotID) =>
    ctrl.sendExportRecordsToStitch(recs, pid, slotID)
  );

  safeIpc.handle('studio:applyStitchTemplate', (_, tpl, preserve) =>
    ctrl.applyStitchTemplate(tpl, preserve)
  );
  safeIpc.handle('studio:saveCustomStitchTemplate', (_, params) =>
    ctrl.saveCustomStitchTemplate(params)
  );
  safeIpc.handle('studio:applyCustomStitchTemplate', (_, tid, preserve) =>
    ctrl.applyCustomStitchTemplate(tid, preserve)
  );
  safeIpc.handle('studio:duplicateCustomStitchTemplate', (_, tid) =>
    ctrl.duplicateCustomStitchTemplate(tid)
  );
  safeIpc.handle('studio:deleteCustomStitchTemplate', (_, tid) =>
    ctrl.deleteCustomStitchTemplate(tid)
  );
  safeIpc.handle('studio:addStitchSlot', (_, name, req, cat) =>
    ctrl.addStitchSlot(name, req, cat)
  );
  safeIpc.handle('studio:renameStitchSlot', (_, sid, name) => ctrl.renameStitchSlot(sid, name));
  safeIpc.handle('studio:updateStitchSlotMeta', (_, sid, patch) =>
    ctrl.updateStitchSlotMeta(sid, patch)
  );
  safeIpc.handle('studio:clearStitchSlotItems', (_, sid) => ctrl.clearStitchSlotItems(sid));
  safeIpc.handle('studio:moveStitchSlot', (_, sid, delta) => ctrl.moveStitchSlot(sid, delta));
  safeIpc.handle('studio:removeStitchSlot', (_, sid) => ctrl.removeStitchSlot(sid));
  safeIpc.handle('studio:importPathsToStitchSlot', (_, paths, sid) =>
    ctrl.importPathsToStitchSlot(paths, sid)
  );
  safeIpc.handle('studio:importMediaFilesToStitchSlot', (_, files, sid) =>
    ctrl.importMediaFilesToStitchSlot(files, sid)
  );
  safeIpc.handle('studio:importExportsToStitchSlot', (_, recs, sid) =>
    ctrl.importExportsToStitchSlot(recs, sid)
  );
  safeIpc.handle('studio:addMontageCandidatesToStitchSlot', (_, cands, sid) =>
    ctrl.addMontageCandidatesToStitchSlot(cands, sid)
  );
  safeIpc.handle('studio:toggleStitchItemEnabled', (_, sid, iid) =>
    ctrl.toggleStitchItemEnabled(sid, iid)
  );
  safeIpc.handle('studio:toggleStitchItemMuted', (_, sid, iid) =>
    ctrl.toggleStitchItemMuted(sid, iid)
  );
  safeIpc.handle('studio:updateStitchItemTrim', (_, sid, iid, s, e) =>
    ctrl.updateStitchItemTrim(sid, iid, s, e)
  );
  safeIpc.handle('studio:removeStitchItem', (_, sid, iid) => ctrl.removeStitchItem(sid, iid));
  safeIpc.handle('studio:updateStitchSettings', (_, patch, reg) =>
    ctrl.updateStitchSettings(patch, reg)
  );
  safeIpc.handle('studio:regenerateStitchCombinations', () =>
    ctrl.regenerateStitchCombinations()
  );
  safeIpc.handle('studio:toggleStitchComboSelected', (_, cid) =>
    ctrl.toggleStitchComboSelected(cid)
  );
  safeIpc.handle('studio:selectAllStitchCombos', (_, sel) => ctrl.selectAllStitchCombos(sel));
  safeIpc.handle('studio:removeStitchCombo', (_, cid) => ctrl.removeStitchCombo(cid));
  safeIpc.handle('studio:saveStitchItemToPool', (_, sid, iid, name, cat, note) =>
    ctrl.saveStitchItemToPool(sid, iid, name, cat, note)
  );
  safeIpc.handle('studio:importPathsToSharedPool', (_, paths, cat, note) =>
    ctrl.importPathsToSharedPool(paths, cat, note)
  );
  safeIpc.handle('studio:insertSharedPoolItemToSlot', (_, pid, sid) =>
    ctrl.insertSharedPoolItemToSlot(pid, sid)
  );
  safeIpc.handle('studio:insertSharedPoolItemsToSlot', (_, pids, sid) =>
    ctrl.insertSharedPoolItemsToSlot(pids, sid)
  );
  safeIpc.handle('studio:removeSharedPoolItem', (_, pid) => ctrl.removeSharedPoolItem(pid));
  safeIpc.handle('studio:enqueueStitchBatchExport', (_, dir, batchName) =>
    ctrl.enqueueStitchBatchExport(dir, batchName)
  );
  safeIpc.handle('studio:undoStitch', () => ctrl.undoStitch());
  safeIpc.handle('studio:redoStitch', () => ctrl.redoStitch());

  safeIpc.handle('studio:setEffectsMode', (_, mode) => ctrl.setEffectsMode(mode));
  safeIpc.handle('studio:importPathsToEffects', (_, paths) => ctrl.importPathsToEffects(paths));
  safeIpc.handle('studio:importExportsToEffects', (_, recs, sw) =>
    ctrl.importExportsToEffects(recs, sw)
  );
  safeIpc.handle('studio:selectEffectsItem', (_, iid) => ctrl.selectEffectsItem(iid));
  safeIpc.handle('studio:toggleEffectsBatchSelection', (_, iid) =>
    ctrl.toggleEffectsBatchSelection(iid)
  );
  safeIpc.handle('studio:setAllEffectsBatchSelection', (_, sel) =>
    ctrl.setAllEffectsBatchSelection(sel)
  );
  safeIpc.handle('studio:removeEffectsItem', (_, iid) => ctrl.removeEffectsItem(iid));
  safeIpc.handle('studio:importPathsToEffectsOverlay', (_, paths) =>
    ctrl.importPathsToEffectsOverlay(paths)
  );
  safeIpc.handle('studio:importMediaFilesToEffectsOverlay', (_, files, sw) =>
    ctrl.importMediaFilesToEffectsOverlay(files, sw)
  );
  safeIpc.handle('studio:selectEffectsOverlayItem', (_, oid) =>
    ctrl.selectEffectsOverlayItem(oid)
  );
  safeIpc.handle('studio:toggleEffectsOverlayBatchSelection', (_, oid) =>
    ctrl.toggleEffectsOverlayBatchSelection(oid)
  );
  safeIpc.handle('studio:setAllEffectsOverlayBatchSelection', (_, sel) =>
    ctrl.setAllEffectsOverlayBatchSelection(sel)
  );
  safeIpc.handle('studio:removeEffectsOverlayItem', (_, oid) =>
    ctrl.removeEffectsOverlayItem(oid)
  );
  safeIpc.handle('studio:updateSelectedOverlayTrim', (_, s, e) =>
    ctrl.updateSelectedOverlayTrim(s, e)
  );
  safeIpc.handle('studio:updateEffectsOverlaySettings', (_, patch) =>
    ctrl.updateEffectsOverlaySettings(patch)
  );
  safeIpc.handle('studio:resetEffectsOverlayTransform', () =>
    ctrl.resetEffectsOverlayTransform()
  );
  safeIpc.handle('studio:updateEffectsConfig', (_, cfg) => ctrl.updateEffectsConfig(cfg));
  safeIpc.handle('studio:selectEffectsRegion', (_, preset) => ctrl.selectEffectsRegion(preset));
  safeIpc.handle('studio:setEffectsCustomIconFromPath', (_, fp) =>
    ctrl.setEffectsCustomIconFromPath(fp)
  );
  safeIpc.handle('studio:clearEffectsCustomIcon', () => ctrl.clearEffectsCustomIcon());
  safeIpc.handle('studio:setEffectsCustomSFXFromPath', (_, slot, fp) =>
    ctrl.setEffectsCustomSFXFromPath(slot, fp)
  );
  safeIpc.handle('studio:resetEffectsCustomSFX', (_, slot) => ctrl.resetEffectsCustomSFX(slot));
  safeIpc.handle('studio:regenerateEffectsEvents', () => ctrl.regenerateEffectsEvents());
  safeIpc.handle('studio:insertEffectsEventAtTime', (_, kind, ts) =>
    ctrl.insertEffectsEventAtTime(kind, ts)
  );
  safeIpc.handle('studio:toggleEffectsEventEnabled', (_, eid) =>
    ctrl.toggleEffectsEventEnabled(eid)
  );
  safeIpc.handle('studio:nudgeEffectsEvent', (_, eid, d) => ctrl.nudgeEffectsEvent(eid, d));
  safeIpc.handle('studio:updateEffectsEventAmount', (_, eid, amt) =>
    ctrl.updateEffectsEventAmount(eid, amt)
  );
  safeIpc.handle('studio:deleteEffectsEvent', (_, eid) => ctrl.deleteEffectsEvent(eid));
  safeIpc.handle('studio:saveEffectsUserPreset', (_, name) => ctrl.saveEffectsUserPreset(name));
  safeIpc.handle('studio:applyEffectsUserPreset', (_, pid) => ctrl.applyEffectsUserPreset(pid));
  safeIpc.handle('studio:deleteEffectsUserPreset', (_, pid) => ctrl.deleteEffectsUserPreset(pid));

  safeIpc.handle('studio:addEffectsLayerFromMediaFile', (_, file, st, placement) =>
    ctrl.addEffectsLayerFromMediaFile(file, st, placement)
  );
  safeIpc.handle('studio:addEffectsLayerFromLocalPaths', (_, paths, st) =>
    ctrl.addEffectsLayerFromLocalPaths(paths, st)
  );
  safeIpc.handle('studio:addEffectsBuiltinLayer', (_, kind, opts) =>
    ctrl.addEffectsBuiltinLayer(kind, opts)
  );
  safeIpc.handle('studio:selectEffectsLayer', (_, lid) => ctrl.selectEffectsLayer(lid));
  safeIpc.handle('studio:updateEffectsLayer', (_, lid, patch) =>
    ctrl.updateEffectsLayer(lid, patch)
  );
  safeIpc.handle('studio:updateEffectsLayerForVideo', (_, iid, lid, patch) =>
    ctrl.updateEffectsLayerForVideo(iid, lid, patch)
  );
  safeIpc.handle('studio:resetEffectsVideoOverrides', (_, iid) =>
    ctrl.resetEffectsVideoOverrides(iid)
  );
  safeIpc.handle('studio:reorderEffectsLayerZ', (_, lid, dir) =>
    ctrl.reorderEffectsLayerZ(lid, dir)
  );
  safeIpc.handle('studio:moveEffectsLayersToTrackSlot', (_, lids, insertIndex, opts) =>
    ctrl.moveEffectsLayersToTrackSlot(lids, insertIndex, opts)
  );
  safeIpc.handle('studio:pasteEffectsLayer', (_, sourceLayer, opts) =>
    ctrl.pasteEffectsLayer(sourceLayer, opts)
  );
  safeIpc.handle('studio:duplicateEffectsLayer', (_, lid, opts) =>
    ctrl.duplicateEffectsLayer(lid, opts)
  );
  safeIpc.handle('studio:splitEffectsLayerAt', (_, lid, t) => ctrl.splitEffectsLayerAt(lid, t));
  safeIpc.handle('studio:deleteEffectsLayer', (_, lid) => ctrl.deleteEffectsLayer(lid));
  safeIpc.handle('studio:batchUpdateEffectsLayers', (_, updates, vid, label) =>
    ctrl.batchUpdateEffectsLayers(updates, vid, label)
  );
  safeIpc.handle('studio:batchDeleteEffectsLayers', (_, lids) =>
    ctrl.batchDeleteEffectsLayers(lids)
  );
  safeIpc.handle('studio:updateEffectsTrack', (_, tid, patch) =>
    ctrl.updateEffectsTrack(tid, patch)
  );
  safeIpc.handle('studio:deleteEffectsTrack', (_, tid) => ctrl.deleteEffectsTrack(tid));
  safeIpc.handle('studio:detachEffectsLayerToNewTrack', (_, lid) =>
    ctrl.detachEffectsLayerToNewTrack(lid)
  );
  safeIpc.handle('studio:updateEffectsV2Settings', (_, patch) =>
    ctrl.updateEffectsV2Settings(patch)
  );
  safeIpc.handle('studio:splitEffectsVideoAt', (_, iid, t) =>
    ctrl.splitEffectsVideoAt(iid, t)
  );
  safeIpc.handle('studio:deleteEffectsVideoSegment', (_, iid, idx, rippleSync) =>
    ctrl.deleteEffectsVideoSegment(iid, idx, rippleSync)
  );
  safeIpc.handle('studio:toggleEffectsVideoSegmentMute', (_, iid, idx) =>
    ctrl.toggleEffectsVideoSegmentMute(iid, idx)
  );
  safeIpc.handle('studio:trimEffectsVideoSegment', (_, iid, idx, s, e, rippleSync) =>
    ctrl.trimEffectsVideoSegment(iid, idx, s, e, rippleSync)
  );
  safeIpc.handle('studio:setEffectsVideoSegmentSpeed', (_, iid, idx, rate, rippleSync) =>
    ctrl.setEffectsVideoSegmentSpeed(iid, idx, rate, rippleSync)
  );
  safeIpc.handle('studio:resetEffectsVideoCuts', (_, iid) => ctrl.resetEffectsVideoCuts(iid));
  safeIpc.handle('studio:addEffectsMarker', (_, iid, opts) => ctrl.addEffectsMarker(iid, opts));
  safeIpc.handle('studio:updateEffectsMarker', (_, iid, mid, patch) =>
    ctrl.updateEffectsMarker(iid, mid, patch)
  );
  safeIpc.handle('studio:deleteEffectsMarker', (_, iid, mid) =>
    ctrl.deleteEffectsMarker(iid, mid)
  );
  safeIpc.handle('studio:updateEffectsSubtitleConfig', (_, patch) =>
    ctrl.updateEffectsSubtitleConfig(patch)
  );
  safeIpc.handle('studio:setEffectsSubtitleWorkMode', (_, iid, mode, apply) =>
    ctrl.setEffectsSubtitleWorkMode(iid, mode, apply)
  );
  safeIpc.handle('studio:addEffectsSubtitleCue', (_, iid, opts) =>
    ctrl.addEffectsSubtitleCue(iid, opts)
  );
  safeIpc.handle('studio:updateEffectsSubtitleCue', (_, iid, cid, patch) =>
    ctrl.updateEffectsSubtitleCue(iid, cid, patch)
  );
  safeIpc.handle('studio:deleteEffectsSubtitleCue', (_, iid, cid) =>
    ctrl.deleteEffectsSubtitleCue(iid, cid)
  );
  safeIpc.handle('studio:splitEffectsSubtitleCueAt', (_, iid, cid, t) =>
    ctrl.splitEffectsSubtitleCueAt(iid, cid, t)
  );
  safeIpc.handle('studio:clearEffectsSubtitleCues', (_, iid) =>
    ctrl.clearEffectsSubtitleCues(iid)
  );
  safeIpc.handle('studio:importSRTToEffectsVideo', (_, iid, srtPath, mode) =>
    ctrl.importSRTToEffectsVideo(iid, srtPath, mode)
  );
  safeIpc.handle('studio:exportEffectsVideoSRT', (_, iid, dest, dm, onlyEn) =>
    ctrl.exportEffectsVideoSRT(iid, dest, dm, onlyEn)
  );
  safeIpc.handle('studio:enqueueTranscribeEffectsSubtitles', (_, iid, mode) =>
    ctrl.enqueueTranscribeEffectsSubtitles(iid, mode)
  );
  safeIpc.handle('studio:setEffectsPoolAssetTags', (_, key, tags) =>
    ctrl.setEffectsPoolAssetTags(key, tags)
  );
  safeIpc.handle('studio:batchUpdateEffectsAssetTags', (_, params) =>
    ctrl.batchUpdateEffectsAssetTags(params)
  );
  safeIpc.handle('studio:createEffectsTag', (_, params) => ctrl.createEffectsTag(params));
  safeIpc.handle('studio:updateEffectsTag', (_, tagId, patch) =>
    ctrl.updateEffectsTag(tagId, patch)
  );
  safeIpc.handle('studio:deleteEffectsTag', (_, tagId) => ctrl.deleteEffectsTag(tagId));
  safeIpc.handle('studio:resetBuiltinEffectsTags', () => ctrl.resetBuiltinEffectsTags());
  safeIpc.handle('studio:toggleEffectsPoolAssetVerified', (_, key) =>
    ctrl.toggleEffectsPoolAssetVerified(key)
  );
  safeIpc.handle('studio:updateEffectsPoolAssetMeta', (_, key, patch) =>
    ctrl.updateEffectsPoolAssetMeta(key, patch)
  );
  safeIpc.handle('studio:updateEffectsTagDefaultPreset', (_, tag, preset) =>
    ctrl.updateEffectsTagDefaultPreset(tag, preset)
  );
  safeIpc.handle('studio:saveEffectsMultiLayerTemplate', (_, name) =>
    ctrl.saveEffectsMultiLayerTemplate(name)
  );
  safeIpc.handle('studio:applyEffectsMultiLayerTemplate', (_, tid) =>
    ctrl.applyEffectsMultiLayerTemplate(tid)
  );
  safeIpc.handle('studio:deleteEffectsMultiLayerTemplate', (_, tid) =>
    ctrl.deleteEffectsMultiLayerTemplate(tid)
  );
  safeIpc.handle('studio:exportTemplateBundle', (_, opts) => ctrl.exportTemplateBundle(opts));
  safeIpc.handle('studio:inspectTemplateBundle', (_, zipPath) =>
    ctrl.inspectTemplateBundle(zipPath)
  );
  safeIpc.handle('studio:importTemplateBundle', (_, opts) => ctrl.importTemplateBundle(opts));
  safeIpc.handle('studio:refreshEffectsFonts', () => ctrl.refreshEffectsFonts());
  safeIpc.handle('studio:importEffectsFonts', (_, paths) => ctrl.importEffectsFonts(paths));
  safeIpc.handle('studio:renameEffectsFont', (_, fontId, newName) =>
    ctrl.renameEffectsFont(fontId, newName)
  );
  safeIpc.handle('studio:trashEffectsFont', (_, fontId) => ctrl.trashEffectsFont(fontId));
  safeIpc.handle('studio:openEffectsFontsFolder', () => ctrl.openEffectsFontsFolder());
  safeIpc.handle('studio:saveEffectsTextStylePreset', (_, name, style) =>
    ctrl.saveEffectsTextStylePreset(name, style)
  );
  safeIpc.handle('studio:deleteEffectsTextStylePreset', (_, presetID) =>
    ctrl.deleteEffectsTextStylePreset(presetID)
  );
  safeIpc.handle('studio:importStitchComboToEffects', (_, cid) =>
    ctrl.importStitchComboToEffects(cid)
  );
  safeIpc.handle('studio:exportEffectsV2Single', (_, opts) =>
    ctrl.exportEffectsV2Single(opts)
  );
  safeIpc.handle('studio:enqueueEffectsV2Batch', (_, opts) =>
    ctrl.enqueueEffectsV2Batch(opts)
  );
  safeIpc.handle('studio:undoEffects', () => ctrl.undoEffects());
  safeIpc.handle('studio:redoEffects', () => ctrl.redoEffects());

  safeIpc.handle('studio:refreshMediaLibrary', (_, ens) => ctrl.refreshMediaLibrary(ens));
  safeIpc.handle('studio:initializeMediaLibraryRoot', () => ctrl.initializeMediaLibraryRoot());
  safeIpc.handle('studio:setMediaImportOperation', (_, op) => ctrl.setMediaImportOperation(op));
  safeIpc.handle('studio:createMediaCategory', (_, sec, name, parent) =>
    ctrl.createMediaCategory(sec, name, parent)
  );
  safeIpc.handle('studio:renameMediaCategory', (_, sec, rel, name) =>
    ctrl.renameMediaCategory(sec, rel, name)
  );
  safeIpc.handle('studio:trashMediaCategory', (_, sec, rel) => ctrl.trashMediaCategory(sec, rel));
  safeIpc.handle('studio:ingestPathsToMediaLibrary', (_, paths, sec, target) =>
    ctrl.ingestPathsToMediaLibrary(paths, sec, target)
  );
  safeIpc.handle('studio:moveMediaLibraryFiles', (_, fps, sec, target) =>
    ctrl.moveMediaLibraryFiles(fps, sec, target)
  );
  safeIpc.handle('studio:renameMediaLibraryFile', (_, fp, name) =>
    ctrl.renameMediaLibraryFile(fp, name)
  );
  safeIpc.handle('studio:trashMediaLibraryFiles', (_, fps) => ctrl.trashMediaLibraryFiles(fps));
  safeIpc.handle('studio:createProjectFromMediaLibrary', (_, name, fps) =>
    ctrl.createProjectFromMediaLibrary(name, fps)
  );

  safeIpc.handle('studio:updateDisplaySettings', (_, next) => ctrl.updateDisplaySettings(next));
  safeIpc.handle('studio:toggleQuickAppearance', () => ctrl.toggleQuickAppearance());
  safeIpc.handle('studio:selectMediaLibraryFolder', () => ctrl.selectMediaLibraryFolder());
  safeIpc.handle('studio:selectExportFolder', () => ctrl.selectExportFolder());
  safeIpc.handle('studio:getStorageCacheSummary', () => ctrl.getStorageCacheSummary());
  safeIpc.handle('studio:clearStorageCache', (_, categories) =>
    ctrl.clearStorageCache(categories)
  );
  safeIpc.handle('studio:getSecretsAvailability', () => ctrl.secrets.getAvailability());
  safeIpc.handle('studio:saveAPISettings', (_, params) => ctrl.saveAPISettings(params));
  safeIpc.handle('studio:clearMagpieKey', () => ctrl.clearMagpieKey());
  safeIpc.handle('studio:fetchOpenAIModels', (_, base, key) => ctrl.fetchOpenAIModels(base, key));
  safeIpc.handle('studio:fetchMagpieModels', (_, base, mode, key) =>
    ctrl.fetchMagpieModels(base, mode, key)
  );
  safeIpc.handle('studio:testConnections', (_, params) => ctrl.runConnectionTests(params));
  safeIpc.handle('studio:startWhisperDownload', (_, m) => ctrl.startWhisperDownload(m));
  safeIpc.handle('studio:cancelWhisperDownload', () => ctrl.cancelWhisperDownload());
  safeIpc.handle('studio:removeWhisperModel', (_, m) => ctrl.removeWhisperModel(m));
  safeIpc.handle('studio:clearIssue', () => ctrl.clearIssue());
  safeIpc.handle('studio:setStatusMessage', (_, msg) => ctrl.setStatusMessage(msg));
  safeIpc.handle('studio:openStorageFolder', () => ctrl.openStorageFolder());
  safeIpc.handle('studio:resetCorruptLibrary', () => ctrl.resetCorruptLibrary());

  safeIpc.on('effects:renderedLayerPNG', (_, requestId: string, pngBytes: Uint8Array | null) => {
    const session = activeLayerPNGSessions.get(requestId);
    if (session) session.resolve(pngBytes);
  });

  safeIpc.on('effects:renderedSubtitlePNG', (_, requestId: string, pngBytes: Uint8Array | null) => {
    const session = activeSubtitlePNGSessions.get(requestId);
    if (session) session.resolve(pngBytes);
  });

  safeIpc.on('effects:renderHeartbeat', (_, requestId: string) => {
    activeLayerPNGSessions.get(requestId)?.touchHeartbeat();
    activeSubtitlePNGSessions.get(requestId)?.touchHeartbeat();
  });

  safeIpc.on('studio:execNativeEditCommand', (event, cmd: string) => {
    if (cmd === 'undo') {
      event.sender.undo();
    } else if (cmd === 'redo') {
      event.sender.redo();
    }
  });

  safeIpc.on(
    'app:reportRendererError',
    (
      _,
      payload: {
        source?: string;
        message?: string;
        stack?: string;
        componentStack?: string;
      }
    ) => {
      const clampStr = (s: unknown, max: number) =>
        typeof s === 'string' ? s.slice(0, max) : '';
      const lines = [
        `source=${clampStr(payload?.source, 128) || 'unknown'}`,
        `message=${clampStr(payload?.message, 4096)}`,
        payload?.stack ? `stack:\n${clampStr(payload.stack, 16384)}` : '',
        payload?.componentStack
          ? `componentStack:\n${clampStr(payload.componentStack, 12288)}`
          : ''
      ].filter(Boolean);
      appendCrashLog('RENDERER_ERROR', lines.join('\n'));
    }
  );
}

const rendererCrashTimestamps: number[] = [];
let lastFocusRefreshAt = -Infinity;
let activePowerSaveBlockerId: number | null = null;

function syncPowerSaveBlocker(): void {
  try {
    const activeWork = studio?.getActiveBackgroundWorkCount() ?? 0;
    if (activeWork > 0) {
      if (activePowerSaveBlockerId === null || !powerSaveBlocker.isStarted(activePowerSaveBlockerId)) {
        activePowerSaveBlockerId = powerSaveBlocker.start('prevent-app-suspension');
      }
    } else if (activePowerSaveBlockerId !== null) {
      if (powerSaveBlocker.isStarted(activePowerSaveBlockerId)) {
        powerSaveBlocker.stop(activePowerSaveBlockerId);
      }
      activePowerSaveBlockerId = null;
    }
  } catch {
    // non-fatal powerSaveBlocker failure
  }
}

function isAllowedRendererNavigation(targetUrl: string): boolean {
  try {
    const parsed = new URL(targetUrl);
    if (DEV_RENDERER_ORIGIN && parsed.origin === DEV_RENDERER_ORIGIN) {
      return true;
    }
    if (parsed.protocol === 'file:') {
      const expectedEntry = path.resolve(__dirname, '../renderer/index.html');
      const targetPath = path.resolve(fileURLToPath(parsed));
      if (process.platform === 'win32' || process.platform === 'darwin') {
        return targetPath.toLowerCase() === expectedEntry.toLowerCase();
      }
      return targetPath === expectedEntry;
    }
    return false;
  } catch {
    return false;
  }
}

function loadRendererEntry(win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  const loader = DEV_RENDERER_URL
    ? win.loadURL(DEV_RENDERER_URL)
    : win.loadFile(path.join(__dirname, '../renderer/index.html'));
  void loader.catch((err) => {
    appendCrashLog('LOAD_RENDERER_ERROR', err instanceof Error ? err.message : String(err));
  });
}

let windowBoundsSaveTimer: NodeJS.Timeout | null = null;
let renderCrashReloadTimer: NodeJS.Timeout | null = null;
let lastAppliedWindowBgColor = '';

function resolveEffectiveDarkMode(): boolean {
  const appearance = studio?.displaySettings.appearance ?? '黑夜模式';
  if (appearance === '黑夜模式') return true;
  if (appearance === '白天模式') return false;
  return nativeTheme.shouldUseDarkColors;
}

function syncWindowThemeBackground(notifyRenderer = false): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const isDark = resolveEffectiveDarkMode();
  const nextBg = isDark ? '#0E1218' : '#F0F4F9';
  if (nextBg !== lastAppliedWindowBgColor) {
    lastAppliedWindowBgColor = nextBg;
    try {
      mainWindow.setBackgroundColor(nextBg);
    } catch {
      // ignore unsupported window background update
    }
  }
  if (notifyRenderer) {
    try {
      mainWindow.webContents.send('nativeTheme:updated', nativeTheme.shouldUseDarkColors);
    } catch {
      // ignore disposed webContents
    }
  }
}

function getDisplayWorkAreas(): DisplayWorkArea[] {
  try {
    const primary = screen.getPrimaryDisplay();
    const all = screen.getAllDisplays();
    const ordered = [primary, ...all.filter((d) => d.id !== primary.id)];
    return ordered.map((d) => ({
      x: d.workArea.x,
      y: d.workArea.y,
      width: d.workArea.width,
      height: d.workArea.height
    }));
  } catch {
    return [];
  }
}

function persistMainWindowBounds(win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  try {
    const normal = win.getNormalBounds();
    saveWindowState(
      {
        x: normal.x,
        y: normal.y,
        width: normal.width,
        height: normal.height,
        isMaximized: win.isMaximized(),
        isFullScreen: win.isFullScreen()
      },
      studio?.storageRoot
    );
  } catch {
    // non-fatal window bounds capture failure
  }
}

function schedulePersistMainWindowBounds(win: BrowserWindow): void {
  if (windowBoundsSaveTimer) clearTimeout(windowBoundsSaveTimer);
  windowBoundsSaveTimer = setTimeout(() => {
    windowBoundsSaveTimer = null;
    persistMainWindowBounds(win);
  }, 350);
  windowBoundsSaveTimer.unref?.();
}

function ensureMainWindowOnVisibleDisplay(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const displays = getDisplayWorkAreas();
  try {
    const effMin = resolveEffectiveMinWindowSize(displays, MIN_WINDOW_WIDTH, MIN_WINDOW_HEIGHT);
    mainWindow.setMinimumSize(effMin.minWidth, effMin.minHeight);
  } catch {
    // ignore minimum size update failure
  }
  // Never un-maximize a maximized or fullscreen window on display-metrics-changed (QA-P2-09)
  if (mainWindow.isMinimized() || mainWindow.isFullScreen() || mainWindow.isMaximized()) return;
  try {
    const current = mainWindow.getNormalBounds();
    const normalized = normalizeRestoredWindowBounds(
      {
        x: current.x,
        y: current.y,
        width: current.width,
        height: current.height
      },
      displays
    );
    if (
      normalized.x !== undefined &&
      normalized.y !== undefined &&
      (normalized.x !== current.x ||
        normalized.y !== current.y ||
        normalized.width !== current.width ||
        normalized.height !== current.height)
    ) {
      mainWindow.setBounds({
        x: normalized.x,
        y: normalized.y,
        width: normalized.width,
        height: normalized.height
      });
    }
  } catch {
    // ignore display reconfiguration race
  }
}

function createWindow(): void {
  const appIconPath = resolveAppIconPath();
  const initialDark = resolveEffectiveDarkMode();
  const initialBg = initialDark ? '#0E1218' : '#F0F4F9';
  lastAppliedWindowBgColor = initialBg;

  const savedState = loadWindowState(studio?.storageRoot);
  const displays = getDisplayWorkAreas();
  const restored = normalizeRestoredWindowBounds(savedState, displays);
  const effMin = resolveEffectiveMinWindowSize(displays, MIN_WINDOW_WIDTH, MIN_WINDOW_HEIGHT);

  const win = new BrowserWindow({
    ...(restored.x !== undefined && restored.y !== undefined
      ? { x: restored.x, y: restored.y }
      : {}),
    width: restored.width,
    height: restored.height,
    minWidth: effMin.minWidth,
    minHeight: effMin.minHeight,
    title: '幕剪 · 竖屏短剧剪辑台',
    backgroundColor: initialBg,
    ...(appIconPath ? { icon: appIconPath } : {}),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      additionalArguments: [
        initialDark ? '--dramacut-initial-theme=dark' : '--dramacut-initial-theme=light'
      ],
      // Prevent Chromium background throttling from freezing offscreen Canvas exports while minimized (BUG-070)
      backgroundThrottling: false
    }
  });
  mainWindow = win;
  rendererReadyForMenuCommands = false;

  if (restored.isFullScreen) {
    win.setFullScreen(true);
  } else if (restored.isMaximized) {
    win.maximize();
  }

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  win.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedRendererNavigation(url)) {
      event.preventDefault();
    }
  });

  win.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    // Ignore in-place hash/history navigations so active render sessions & menu readiness never deadlock (CHAOS-12)
    if (isMainFrame && !isInPlace) {
      rendererReadyForMenuCommands = false;
      lastDeliveredStateVersion = -1;
      settleAllRenderSessions();
    }
  });

  win.on('resize', () => schedulePersistMainWindowBounds(win));
  win.on('move', () => schedulePersistMainWindowBounds(win));
  win.on('maximize', () => schedulePersistMainWindowBounds(win));
  win.on('unmaximize', () => schedulePersistMainWindowBounds(win));
  win.on('enter-full-screen', () => schedulePersistMainWindowBounds(win));
  win.on('leave-full-screen', () => schedulePersistMainWindowBounds(win));

  win.on('close', (event) => {
    persistMainWindowBounds(win);
    lifecycle?.handleWindowClose(() => event.preventDefault());
  });

  win.on('show', () => {
    lifecycle?.onWindowShown();
  });

  win.on('hide', () => {
    lifecycle?.onWindowHidden();
  });

  win.on('minimize', () => {
    lifecycle?.onWindowMinimizedOrRestored();
  });

  win.on('restore', () => {
    lifecycle?.onWindowMinimizedOrRestored();
  });

  win.on('closed', () => {
    if (windowBoundsSaveTimer) {
      clearTimeout(windowBoundsSaveTimer);
      windowBoundsSaveTimer = null;
    }
    if (renderCrashReloadTimer) {
      clearTimeout(renderCrashReloadTimer);
      renderCrashReloadTimer = null;
    }
    if (mainWindow === win) {
      mainWindow = null;
      rendererReadyForMenuCommands = false;
    }
    settleAllRenderSessions();
    syncPowerSaveBlocker();
    lifecycle?.onWindowClosed();
  });

  win.on('focus', () => {
    const now = performance.now();
    // Non-blocking async refresh with 10s monotonic throttle so Alt-Tab & clock rollbacks never stall (BUG-048, CHAOS-08)
    if (now >= lastFocusRefreshAt && now - lastFocusRefreshAt < 10_000) return;
    lastFocusRefreshAt = now;
    void studio?.refreshMediaLibraryIfChangedAsync();
  });

  win.on('unresponsive', () => {
    appendCrashLog('WINDOW_UNRESPONSIVE', 'Main window became unresponsive.');
  });

  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    appendCrashLog(
      'DID_FAIL_LOAD',
      `code=${errorCode} desc=${errorDescription} url=${validatedURL}`
    );
  });

  win.webContents.on('render-process-gone', (_event, details) => {
    settleAllRenderSessions();
    appendCrashLog(
      'RENDER_PROCESS_GONE',
      `reason=${details.reason} exitCode=${details.exitCode}`
    );
    if (details.reason === 'clean-exit' || win.isDestroyed()) return;

    const now = performance.now();
    while (rendererCrashTimestamps.length > 0 && (now < rendererCrashTimestamps[0] || now - rendererCrashTimestamps[0] > 60_000)) {
      rendererCrashTimestamps.shift();
    }
    rendererCrashTimestamps.push(now);

    if (rendererCrashTimestamps.length <= 2) {
      if (renderCrashReloadTimer) clearTimeout(renderCrashReloadTimer);
      renderCrashReloadTimer = setTimeout(() => {
        renderCrashReloadTimer = null;
        if (!win.isDestroyed()) loadRendererEntry(win);
      }, 250);
      return;
    }

    void dialog
      .showMessageBox(win, {
        type: 'error',
        title: '幕剪 · 渲染进程异常退出',
        message: '界面渲染进程连续出现异常退出，已记录日志。',
        detail: `原因：${details.reason}（退出码 ${details.exitCode}）\n日志路径：${getCrashLogPath()}`,
        buttons: ['重新加载界面', '暂不处理'],
        defaultId: 0
      })
      .then((res) => {
        if (res.response === 0 && !win.isDestroyed()) {
          rendererCrashTimestamps.length = 0;
          loadRendererEntry(win);
        }
      })
      .catch((err) => {
        appendCrashLog('CRASH_DIALOG_ERROR', err instanceof Error ? err.message : String(err));
      });
  });

  loadRendererEntry(win);
  lifecycle?.syncStatus({ immediate: true });
}

process.on('uncaughtException', (err) => {
  appendCrashLog('MAIN_UNCAUGHT_EXCEPTION', err.stack || err.message || String(err));
});

process.on('unhandledRejection', (reason) => {
  const details =
    reason instanceof Error ? reason.stack || reason.message : String(reason);
  appendCrashLog('MAIN_UNHANDLED_REJECTION', details);
});

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  // On macOS, calling app.quit() before app.whenReady() can be dropped by AppKit
  // before -[NSApplication run] starts, leaving a windowless Electron icon stuck
  // in the Dock. app.exit(0) terminates the duplicate instance immediately.
  app.exit(0);
} else {
  app.on('second-instance', () => {
    showAndFocusMainWindow();
  });

  app.whenReady().then(() => {
    if (process.platform === 'win32') {
      app.setAppUserModelId('studio.dramacut.crossplatform');
    }

    // Defense-in-depth Electron hardening (BUG-066): deny permissions (except sanitized clipboard write for ErrorBoundary copy), block webview/subframe navigation, enforce CSP response header
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => {
      callback(false);
    });
    session.defaultSession.setPermissionCheckHandler(
      (_wc, permission) => permission === 'clipboard-sanitized-write'
    );

    const cspHeader = DEV_RENDERER_ORIGIN
      ? `default-src 'self' ${DEV_RENDERER_ORIGIN}; script-src 'self' 'unsafe-inline' ${DEV_RENDERER_ORIGIN}; style-src 'self' 'unsafe-inline' ${DEV_RENDERER_ORIGIN}; img-src 'self' data: blob: dramacut-media: ${DEV_RENDERER_ORIGIN}; media-src 'self' blob: dramacut-media: ${DEV_RENDERER_ORIGIN}; font-src 'self' data: dramacut-media: ${DEV_RENDERER_ORIGIN}; connect-src 'self' ws: wss: dramacut-media: ${DEV_RENDERER_ORIGIN}; object-src 'none'; form-action 'none'; frame-ancestors 'none'; base-uri 'self';`
      : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: dramacut-media:; media-src 'self' blob: dramacut-media:; font-src 'self' data: dramacut-media:; connect-src 'self' dramacut-media:; object-src 'none'; form-action 'none'; frame-ancestors 'none'; base-uri 'self';";

    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      if (details.resourceType === 'mainFrame' || details.resourceType === 'subFrame') {
        const headers: Record<string, string[]> = {};
        for (const [k, v] of Object.entries(details.responseHeaders ?? {})) {
          if (k.toLowerCase() === 'content-security-policy') continue;
          headers[k] = v;
        }
        headers['Content-Security-Policy'] = [cspHeader];
        callback({ responseHeaders: headers });
        return;
      }
      callback({ responseHeaders: details.responseHeaders });
    });

    app.on('web-contents-created', (_event, contents) => {
      contents.setWindowOpenHandler(() => ({ action: 'deny' }));
      contents.on('will-navigate', (ev, url) => {
        if (!isAllowedRendererNavigation(url)) {
          ev.preventDefault();
        }
      });
      contents.on('will-attach-webview', (ev) => {
        ev.preventDefault();
      });
      contents.on('will-frame-navigate', (ev) => {
        if (!isAllowedRendererNavigation(ev.url)) {
          ev.preventDefault();
        }
      });
      contents.on('will-redirect', (ev, url) => {
        if (!isAllowedRendererNavigation(url)) {
          ev.preventDefault();
        }
      });
    });

    app.on('child-process-gone', (_event, details) => {
      if (details.reason === 'clean-exit') return;
      appendCrashLog(
        'CHILD_PROCESS_GONE',
        `type=${details.type} name=${details.name ?? ''} reason=${details.reason} exitCode=${details.exitCode}`
      );
    });

    registerMediaProtocol();
    studio = new StudioController({
      enforceStrictPathGrants: true,
      deferHeavyStartupIO: true,
      layerPNGRenderer: rendererLayerPNGRenderer,
      subtitlePNGRenderer: rendererSubtitlePNGRenderer,
      onStateChanged: (snapshot) => {
        syncPowerSaveBlocker();
        syncWindowThemeBackground(false);
        lifecycle?.syncStatus();
        scheduleStateBroadcast(snapshot);
      },
      onJobProgress: (progress) => {
        syncPowerSaveBlocker();
        lifecycle?.syncStatus();
        if (mainWindow && !mainWindow.isDestroyed()) {
          try {
            mainWindow.webContents.send('studio:jobProgress', progress);
          } catch {
            // Ignore race if BrowserWindow / webContents is destroyed mid-emit (QA-P1-07)
          }
        }
      }
    });

    const appearance = studio.displaySettings.appearance;
    nativeTheme.themeSource =
      appearance === '黑夜模式' ? 'dark' : appearance === '白天模式' ? 'light' : 'system';

    if (process.platform === 'darwin' && !app.isPackaged) {
      const dockIcon = resolveAppIconPath();
      if (dockIcon) {
        try {
          app.dock?.setIcon(dockIcon);
        } catch {
          // ignore dock icon errors in headless/CI environments
        }
      }
    }

    setupApplicationMenu();
    registerIPC(studio);
    initTrayAndLifecycle();
    createWindow();
    setImmediate(() => {
      void studio?.runDeferredStartupAsync();
    });

    // Sync window background & renderer when OS light/dark theme flips dynamically (DESK-011)
    nativeTheme.on('updated', () => {
      syncWindowThemeBackground(true);
    });

    // Snap window back onto a visible display if secondary monitor is disconnected or DPI changes (DESK-008)
    screen.on('display-removed', () => ensureMainWindowOnVisibleDisplay());
    screen.on('display-metrics-changed', () => ensureMainWindowOnVisibleDisplay());

    // Recover stalled file watchers and rescan external disk changes after sleep/resume or unlock (DESK-013)
    powerMonitor.on('resume', () => {
      studio?.handleSystemResume();
    });
    powerMonitor.on('unlock-screen', () => {
      studio?.handleSystemResume();
    });

    app.on('activate', () => {
      showAndFocusMainWindow();
    });
  }).catch((err) => {
    appendCrashLog('APP_STARTUP_ERROR', err instanceof Error ? err.stack || err.message : String(err));
  });
}

app.on('before-quit', (event) => {
  lifecycle?.handleBeforeQuit(() => event.preventDefault());
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => {
  if (windowBoundsSaveTimer) {
    clearTimeout(windowBoundsSaveTimer);
    windowBoundsSaveTimer = null;
  }
  if (renderCrashReloadTimer) {
    clearTimeout(renderCrashReloadTimer);
    renderCrashReloadTimer = null;
  }
  lifecycle?.dispose();
  lifecycle = null;
  settleAllRenderSessions();
  studio?.dispose();
  if (activePowerSaveBlockerId !== null) {
    try {
      if (powerSaveBlocker.isStarted(activePowerSaveBlockerId)) {
        powerSaveBlocker.stop(activePowerSaveBlockerId);
      }
    } catch {
      // ignore
    }
    activePowerSaveBlockerId = null;
  }
});
