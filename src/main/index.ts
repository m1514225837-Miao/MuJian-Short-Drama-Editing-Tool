import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { app, BrowserWindow, dialog, Menu, ipcMain, nativeTheme, protocol } from 'electron';
import { toMediaURL } from '../shared/theme';
import type { EffectsFrameStreamProvider } from './effects-export';
import type {
  EffectsLayerPNGRenderer,
  EffectsSubtitlePNGRenderer
} from './effects-v2-export';
import { getCrashLogsFolder, resolveAppIconPath } from './paths';
import { StudioController } from './studio-controller';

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
  'heic',
  'svg',
  'wav',
  'mp3',
  'm4a',
  'aac',
  'flac',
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

const DEV_RENDERER_ORIGIN = (() => {
  if (!process.env.ELECTRON_RENDERER_URL) return '';
  try {
    return new URL(process.env.ELECTRON_RENDERER_URL).origin;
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
  const entry = `[${new Date().toISOString()}] [${tag}]\n${details}\n${'-'.repeat(60)}\n`;
  // eslint-disable-next-line no-console
  console.error(entry);
  try {
    const logPath = getCrashLogPath();
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    if (fs.existsSync(logPath) && fs.statSync(logPath).size > 2 * 1024 * 1024) {
      const prev = fs.readFileSync(logPath, 'utf8');
      fs.writeFileSync(logPath, prev.slice(-512 * 1024), 'utf8');
    }
    fs.appendFileSync(logPath, entry, 'utf8');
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
      const url = new URL(request.url);
      const rawPath = url.searchParams.get('path');
      if (!rawPath || rawPath.includes('\0')) {
        return new Response('Missing path', { status: 400, headers: baseHeaders });
      }
      const filePath = path.resolve(rawPath);
      const ext = path.extname(filePath).slice(1).toLowerCase();
      if (!ALLOWED_PROTOCOL_EXTS.has(ext)) {
        return new Response('Forbidden', { status: 403, headers: baseHeaders });
      }
      let stat: fs.Stats;
      try {
        stat = await fs.promises.stat(filePath);
      } catch {
        return new Response('Not Found', { status: 404, headers: baseHeaders });
      }
      if (!stat.isFile()) {
        return new Response('Not Found', { status: 404, headers: baseHeaders });
      }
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

// Renderer OffscreenCanvas batch frame bridge
interface PendingFrameSession {
  onChunk: (rgba: Uint8Array) => Promise<void>;
  resolve: (ok: boolean) => void;
  touch: () => void;
  settled: boolean;
  chain: Promise<void>;
}
const activeFrameSessions = new Map<string, PendingFrameSession>();
const activeLayerPNGSessions = new Map<string, (png: Uint8Array | null) => void>();
const activeSubtitlePNGSessions = new Map<string, (png: Uint8Array | null) => void>();

function settleAllRenderSessions(): void {
  for (const [id, sess] of Array.from(activeFrameSessions.entries())) {
    activeFrameSessions.delete(id);
    sess.resolve(false);
  }
  for (const [id, resolver] of Array.from(activeLayerPNGSessions.entries())) {
    activeLayerPNGSessions.delete(id);
    resolver(null);
  }
  for (const [id, resolver] of Array.from(activeSubtitlePNGSessions.entries())) {
    activeSubtitlePNGSessions.delete(id);
    resolver(null);
  }
}

const rendererLayerPNGRenderer: EffectsLayerPNGRenderer = async (params) => {
  if (!mainWindow || mainWindow.isDestroyed() || params.signal?.aborted) return null;
  const requestId = crypto.randomUUID();
  return await new Promise<Uint8Array | null>((resolve) => {
    let done = false;
    const finish = (png: Uint8Array | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      params.signal?.removeEventListener('abort', onAbort);
      activeLayerPNGSessions.delete(requestId);
      resolve(png);
    };
    const onAbort = () => finish(null);
    const timer = setTimeout(() => finish(null), 15000);
    params.signal?.addEventListener('abort', onAbort, { once: true });
    activeLayerPNGSessions.set(requestId, finish);
    try {
      mainWindow!.webContents.send('effects:renderLayerPNG', {
        requestId,
        width: params.width,
        height: params.height,
        layer: params.layer
      });
    } catch {
      finish(null);
    }
  });
};

const rendererSubtitlePNGRenderer: EffectsSubtitlePNGRenderer = async (params) => {
  if (!mainWindow || mainWindow.isDestroyed() || params.signal?.aborted) return null;
  const requestId = crypto.randomUUID();
  return await new Promise<Uint8Array | null>((resolve) => {
    let done = false;
    const finish = (png: Uint8Array | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      params.signal?.removeEventListener('abort', onAbort);
      activeSubtitlePNGSessions.delete(requestId);
      resolve(png);
    };
    const onAbort = () => finish(null);
    const timer = setTimeout(() => finish(null), 15000);
    params.signal?.addEventListener('abort', onAbort, { once: true });
    activeSubtitlePNGSessions.set(requestId, finish);
    try {
      mainWindow!.webContents.send('effects:renderSubtitlePNG', {
        requestId,
        width: params.width,
        height: params.height,
        cue: params.cue,
        config: params.config
      });
    } catch {
      finish(null);
    }
  });
};

const rendererFrameStreamProvider: EffectsFrameStreamProvider = async (params) => {
  if (!mainWindow || mainWindow.isDestroyed() || params.signal?.aborted) return false;
  const requestId = crypto.randomUUID();
  let customIconDataURL: string | null = null;
  const iconPath = params.config.customIconPath.trim();
  if (iconPath && fs.existsSync(iconPath)) {
    try {
      const st = fs.statSync(iconPath);
      if (st.isFile() && st.size <= 10 * 1024 * 1024) {
        const ext = path.extname(iconPath).slice(1).toLowerCase() || 'png';
        const mime =
          ext === 'jpg' || ext === 'jpeg'
            ? 'image/jpeg'
            : ext === 'svg'
              ? 'image/svg+xml'
              : `image/${ext}`;
        customIconDataURL = `data:${mime};base64,${fs.readFileSync(iconPath).toString('base64')}`;
      }
    } catch {
      customIconDataURL = null;
    }
  }

  return await new Promise<boolean>((resolve) => {
    const INACTIVITY_TIMEOUT_MS = 60_000;
    let timeout: NodeJS.Timeout | null = null;
    let settled = false;

    const notifyCancel = () => {
      try {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('effects:cancelFrameBatch', requestId);
        }
      } catch {
        // ignore if window gone
      }
    };

    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      if (timeout) {
        clearTimeout(timeout);
        timeout = null;
      }
      params.signal?.removeEventListener('abort', onAbort);
      const sess = activeFrameSessions.get(requestId);
      if (sess) sess.settled = true;
      activeFrameSessions.delete(requestId);
      if (!ok) notifyCancel();
      resolve(ok);
    };

    const resetTimer = () => {
      if (settled) return;
      if (timeout) clearTimeout(timeout);
      timeout = setTimeout(() => finish(false), INACTIVITY_TIMEOUT_MS);
    };

    const onAbort = () => finish(false);
    params.signal?.addEventListener('abort', onAbort, { once: true });

    const session: PendingFrameSession = {
      onChunk: params.onChunk,
      resolve: finish,
      touch: resetTimer,
      settled: false,
      chain: Promise.resolve()
    };
    activeFrameSessions.set(requestId, session);
    resetTimer();

    try {
      mainWindow!.webContents.send('effects:renderFrameBatch', {
        requestId,
        width: params.width,
        height: params.height,
        fps: params.fps,
        totalFrames: params.totalFrames,
        config: params.config,
        events: params.events,
        customIconDataURL
      });
    } catch {
      finish(false);
    }
  });
};

function setupApplicationMenu(): void {
  const isMac = process.platform === 'darwin';
  const sendCmd = (cmd: 'open-settings' | 'undo' | 'redo') => {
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
          accelerator: 'CmdOrCtrl+Shift+Z',
          click: () => sendCmd('redo')
        },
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
        ...(!app.isPackaged
          ? [
              { role: 'reload' as const, label: '重新加载' },
              { role: 'toggleDevTools' as const, label: '开发者工具' },
              { type: 'separator' as const }
            ]
          : []),
        { role: 'togglefullscreen', label: '全屏' }
      ]
    }
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function registerIPC(ctrl: StudioController): void {
  ipcMain.handle('studio:getState', () => ctrl.getSnapshot());
  ipcMain.handle('studio:getThumbnailDataURL', (_, sourceID: string, second: number) =>
    ctrl.getThumbnailDataURL(sourceID, second)
  );
  ipcMain.handle('studio:getMediaAssetThumbMeta', (_, filePath: string) =>
    ctrl.getMediaAssetThumbMeta(filePath)
  );
  ipcMain.handle('studio:getMediaAssetThumbMetaBatch', (_, filePaths: string[]) =>
    ctrl.getMediaAssetThumbMetaBatch(filePaths)
  );
  ipcMain.handle('studio:getTimelineWaveform', (_, filePath: string, bucketCount?: number) =>
    ctrl.getTimelineWaveform(filePath, bucketCount)
  );
  ipcMain.handle('studio:getLocalImageDimensions', (_, filePath: string) =>
    ctrl.getLocalImageDimensions(filePath)
  );
  ipcMain.handle('studio:probeAudioDuration', (_, filePath: string) =>
    ctrl.probeAudioDuration(filePath)
  );
  ipcMain.handle('studio:resolvePlayableOverlayProxy', async (_, filePath: string, hasAlpha?: boolean) => {
    const playable = await ctrl.resolvePlayableOverlayProxy(filePath, hasAlpha);
    return toMediaURL(playable);
  });
  ipcMain.handle('studio:getEffectsSFXURLs', (_, config) => {
    const paths = ctrl.getEffectsSFXPaths(config);
    return {
      领奖弹窗: toMediaURL(paths['领奖弹窗']),
      金币纸币飞入: toMediaURL(paths['金币纸币飞入']),
      提现点击: toMediaURL(paths['提现点击']),
      到账提示音: toMediaURL(paths['到账提示音'])
    };
  });
  ipcMain.handle('studio:auditionEffectsSFX', (_, slot, config) =>
    toMediaURL(ctrl.auditionEffectsSFX(slot, config))
  );
  ipcMain.handle('studio:getActiveSoundSpans', (_, fp, ord, start, dur) =>
    ctrl.getActiveSoundSpans(fp, ord, start, dur)
  );
  ipcMain.handle('studio:renderCompatibleStitchPreview', async (_, slices, aspectFit, res) =>
    toMediaURL(await ctrl.renderCompatibleStitchPreview(slices, aspectFit, res))
  );
  ipcMain.handle('studio:renderCompatibleTimelinePreview', async (_, clips, res) =>
    toMediaURL(await ctrl.renderCompatibleTimelinePreview(clips, res))
  );

  ipcMain.handle('studio:pickFilesOrFolders', (_, opts) => ctrl.pickFilesOrFolders(opts));
  ipcMain.handle('studio:pickSavePath', (_, defName, folder) => ctrl.pickSavePath(defName, folder));
  ipcMain.handle('studio:openInFileManager', (_, target, reveal) =>
    ctrl.openInFileManager(target, reveal)
  );

  ipcMain.handle('studio:selectProject', (_, idx) => ctrl.selectProject(idx));
  ipcMain.handle('studio:selectProjectByID', (_, id) => ctrl.selectProjectByID(id));
  ipcMain.handle('studio:createProject', (_, name) => ctrl.createProject(name));
  ipcMain.handle('studio:renameProject', (_, id, name, opts) =>
    ctrl.renameProject(id, name, opts)
  );
  ipcMain.handle('studio:deleteProject', (_, id) => ctrl.deleteProject(id));
  ipcMain.handle('studio:retryProject', (_, id) => ctrl.retryProject(id));
  ipcMain.handle('studio:removeExportRecord', (_, pid, eid) => ctrl.removeExportRecord(pid, eid));

  ipcMain.handle('studio:addSources', (_, paths) => ctrl.addSources(paths));
  ipcMain.handle('studio:resolveImportConflicts', (_, session) => ctrl.resolveImportConflicts(session));
  ipcMain.handle('studio:cancelImportConflicts', () => ctrl.cancelImportConflicts());
  ipcMain.handle('studio:updateSource', (_, sid, patch, inv) => ctrl.updateSource(sid, patch, inv));
  ipcMain.handle('studio:relocateSource', (_, sid) => ctrl.relocateSource(sid));
  ipcMain.handle('studio:removeSource', (_, sid) => ctrl.removeSource(sid));
  ipcMain.handle('studio:removeSources', (_, sids) => ctrl.removeSources(sids));
  ipcMain.handle('studio:redetectEpisodes', () => ctrl.redetectEpisodes());
  ipcMain.handle('studio:updateProject', (_, patch) => ctrl.updateProject(patch));
  ipcMain.handle('studio:refreshLocalCandidates', (_, params) => ctrl.refreshLocalCandidates(params));
  ipcMain.handle('studio:applyCandidate', (_, cid) => ctrl.applyCandidate(cid));
  ipcMain.handle('studio:appendClipsToTimeline', (_, clips, label) =>
    ctrl.appendClipsToTimeline(clips, label)
  );
  ipcMain.handle('studio:replaceTimelineClip', (_, tid, clip) => ctrl.replaceTimelineClip(tid, clip));
  ipcMain.handle('studio:setTimelineClips', (_, clips, label) => ctrl.setTimelineClips(clips, label));
  ipcMain.handle('studio:recordReorderSnapshot', (_, prev) => ctrl.recordReorderSnapshot(prev));
  ipcMain.handle('studio:saveTimelineVersion', () => ctrl.saveTimelineVersion());
  ipcMain.handle('studio:restoreTimelineVersion', (_, vid) => ctrl.restoreTimelineVersion(vid));
  ipcMain.handle('studio:undoTimeline', () => ctrl.undoTimeline());
  ipcMain.handle('studio:redoTimeline', () => ctrl.redoTimeline());

  ipcMain.handle('studio:estimateAnalysis', (_, ids, inc, keep) =>
    ctrl.estimateAnalysis(ids, inc, keep)
  );
  ipcMain.handle('studio:enqueueAnalyze', (_, params) => ctrl.enqueueAnalyze(params));
  ipcMain.handle('studio:reanalyzeSingle', (_, sid, keep) => ctrl.reanalyzeSingle(sid, keep));
  ipcMain.handle('studio:translateEpisode', (_, sid, code, label) =>
    ctrl.translateEpisode(sid, code, label)
  );
  ipcMain.handle('studio:translateAllTranscribed', (_, code, label) =>
    ctrl.translateAllTranscribed(code, label)
  );
  ipcMain.handle('studio:requestAIMontageDirection', (_, ids) =>
    ctrl.requestAIMontageDirection(ids)
  );
  ipcMain.handle('studio:cancelJob', (_, jid) => ctrl.cancelJob(jid));
  ipcMain.handle('studio:exportSingle', (_, dest) => ctrl.exportSingle(dest));
  ipcMain.handle('studio:enqueueBatchExport', (_, cids, res, opts) =>
    ctrl.enqueueBatchExport(cids, res, opts)
  );
  ipcMain.handle('studio:sendMontageToEffects', () => ctrl.sendMontageToEffects());
  ipcMain.handle('studio:sendExportRecordToEffects', (_, rec, pid) =>
    ctrl.sendExportRecordToEffects(rec, pid)
  );

  ipcMain.handle('studio:applyStitchTemplate', (_, tpl, preserve) =>
    ctrl.applyStitchTemplate(tpl, preserve)
  );
  ipcMain.handle('studio:saveCustomStitchTemplate', (_, params) =>
    ctrl.saveCustomStitchTemplate(params)
  );
  ipcMain.handle('studio:applyCustomStitchTemplate', (_, tid, preserve) =>
    ctrl.applyCustomStitchTemplate(tid, preserve)
  );
  ipcMain.handle('studio:duplicateCustomStitchTemplate', (_, tid) =>
    ctrl.duplicateCustomStitchTemplate(tid)
  );
  ipcMain.handle('studio:deleteCustomStitchTemplate', (_, tid) =>
    ctrl.deleteCustomStitchTemplate(tid)
  );
  ipcMain.handle('studio:addStitchSlot', (_, name, req, cat) =>
    ctrl.addStitchSlot(name, req, cat)
  );
  ipcMain.handle('studio:renameStitchSlot', (_, sid, name) => ctrl.renameStitchSlot(sid, name));
  ipcMain.handle('studio:updateStitchSlotMeta', (_, sid, patch) =>
    ctrl.updateStitchSlotMeta(sid, patch)
  );
  ipcMain.handle('studio:clearStitchSlotItems', (_, sid) => ctrl.clearStitchSlotItems(sid));
  ipcMain.handle('studio:moveStitchSlot', (_, sid, delta) => ctrl.moveStitchSlot(sid, delta));
  ipcMain.handle('studio:removeStitchSlot', (_, sid) => ctrl.removeStitchSlot(sid));
  ipcMain.handle('studio:importPathsToStitchSlot', (_, paths, sid) =>
    ctrl.importPathsToStitchSlot(paths, sid)
  );
  ipcMain.handle('studio:importMediaFilesToStitchSlot', (_, files, sid) =>
    ctrl.importMediaFilesToStitchSlot(files, sid)
  );
  ipcMain.handle('studio:importExportsToStitchSlot', (_, recs, sid) =>
    ctrl.importExportsToStitchSlot(recs, sid)
  );
  ipcMain.handle('studio:addMontageCandidatesToStitchSlot', (_, cands, sid) =>
    ctrl.addMontageCandidatesToStitchSlot(cands, sid)
  );
  ipcMain.handle('studio:toggleStitchItemEnabled', (_, sid, iid) =>
    ctrl.toggleStitchItemEnabled(sid, iid)
  );
  ipcMain.handle('studio:toggleStitchItemMuted', (_, sid, iid) =>
    ctrl.toggleStitchItemMuted(sid, iid)
  );
  ipcMain.handle('studio:updateStitchItemTrim', (_, sid, iid, s, e) =>
    ctrl.updateStitchItemTrim(sid, iid, s, e)
  );
  ipcMain.handle('studio:removeStitchItem', (_, sid, iid) => ctrl.removeStitchItem(sid, iid));
  ipcMain.handle('studio:updateStitchSettings', (_, patch, reg) =>
    ctrl.updateStitchSettings(patch, reg)
  );
  ipcMain.handle('studio:regenerateStitchCombinations', () =>
    ctrl.regenerateStitchCombinations()
  );
  ipcMain.handle('studio:toggleStitchComboSelected', (_, cid) =>
    ctrl.toggleStitchComboSelected(cid)
  );
  ipcMain.handle('studio:selectAllStitchCombos', (_, sel) => ctrl.selectAllStitchCombos(sel));
  ipcMain.handle('studio:removeStitchCombo', (_, cid) => ctrl.removeStitchCombo(cid));
  ipcMain.handle('studio:saveStitchItemToPool', (_, sid, iid, name, cat, note) =>
    ctrl.saveStitchItemToPool(sid, iid, name, cat, note)
  );
  ipcMain.handle('studio:importPathsToSharedPool', (_, paths, cat, note) =>
    ctrl.importPathsToSharedPool(paths, cat, note)
  );
  ipcMain.handle('studio:insertSharedPoolItemToSlot', (_, pid, sid) =>
    ctrl.insertSharedPoolItemToSlot(pid, sid)
  );
  ipcMain.handle('studio:removeSharedPoolItem', (_, pid) => ctrl.removeSharedPoolItem(pid));
  ipcMain.handle('studio:enqueueStitchBatchExport', (_, dir, batchName) =>
    ctrl.enqueueStitchBatchExport(dir, batchName)
  );
  ipcMain.handle('studio:undoStitch', () => ctrl.undoStitch());
  ipcMain.handle('studio:redoStitch', () => ctrl.redoStitch());

  ipcMain.handle('studio:setEffectsMode', (_, mode) => ctrl.setEffectsMode(mode));
  ipcMain.handle('studio:importPathsToEffects', (_, paths) => ctrl.importPathsToEffects(paths));
  ipcMain.handle('studio:importExportsToEffects', (_, recs, sw) =>
    ctrl.importExportsToEffects(recs, sw)
  );
  ipcMain.handle('studio:selectEffectsItem', (_, iid) => ctrl.selectEffectsItem(iid));
  ipcMain.handle('studio:toggleEffectsBatchSelection', (_, iid) =>
    ctrl.toggleEffectsBatchSelection(iid)
  );
  ipcMain.handle('studio:setAllEffectsBatchSelection', (_, sel) =>
    ctrl.setAllEffectsBatchSelection(sel)
  );
  ipcMain.handle('studio:removeEffectsItem', (_, iid) => ctrl.removeEffectsItem(iid));
  ipcMain.handle('studio:importPathsToEffectsOverlay', (_, paths) =>
    ctrl.importPathsToEffectsOverlay(paths)
  );
  ipcMain.handle('studio:importMediaFilesToEffectsOverlay', (_, files, sw) =>
    ctrl.importMediaFilesToEffectsOverlay(files, sw)
  );
  ipcMain.handle('studio:selectEffectsOverlayItem', (_, oid) =>
    ctrl.selectEffectsOverlayItem(oid)
  );
  ipcMain.handle('studio:toggleEffectsOverlayBatchSelection', (_, oid) =>
    ctrl.toggleEffectsOverlayBatchSelection(oid)
  );
  ipcMain.handle('studio:setAllEffectsOverlayBatchSelection', (_, sel) =>
    ctrl.setAllEffectsOverlayBatchSelection(sel)
  );
  ipcMain.handle('studio:removeEffectsOverlayItem', (_, oid) =>
    ctrl.removeEffectsOverlayItem(oid)
  );
  ipcMain.handle('studio:updateSelectedOverlayTrim', (_, s, e) =>
    ctrl.updateSelectedOverlayTrim(s, e)
  );
  ipcMain.handle('studio:updateEffectsOverlaySettings', (_, patch) =>
    ctrl.updateEffectsOverlaySettings(patch)
  );
  ipcMain.handle('studio:resetEffectsOverlayTransform', () =>
    ctrl.resetEffectsOverlayTransform()
  );
  ipcMain.handle('studio:updateEffectsConfig', (_, cfg) => ctrl.updateEffectsConfig(cfg));
  ipcMain.handle('studio:selectEffectsRegion', (_, preset) => ctrl.selectEffectsRegion(preset));
  ipcMain.handle('studio:setEffectsCustomIconFromPath', (_, fp) =>
    ctrl.setEffectsCustomIconFromPath(fp)
  );
  ipcMain.handle('studio:clearEffectsCustomIcon', () => ctrl.clearEffectsCustomIcon());
  ipcMain.handle('studio:setEffectsCustomSFXFromPath', (_, slot, fp) =>
    ctrl.setEffectsCustomSFXFromPath(slot, fp)
  );
  ipcMain.handle('studio:resetEffectsCustomSFX', (_, slot) => ctrl.resetEffectsCustomSFX(slot));
  ipcMain.handle('studio:regenerateEffectsEvents', () => ctrl.regenerateEffectsEvents());
  ipcMain.handle('studio:insertEffectsEventAtTime', (_, kind, ts) =>
    ctrl.insertEffectsEventAtTime(kind, ts)
  );
  ipcMain.handle('studio:toggleEffectsEventEnabled', (_, eid) =>
    ctrl.toggleEffectsEventEnabled(eid)
  );
  ipcMain.handle('studio:nudgeEffectsEvent', (_, eid, d) => ctrl.nudgeEffectsEvent(eid, d));
  ipcMain.handle('studio:updateEffectsEventAmount', (_, eid, amt) =>
    ctrl.updateEffectsEventAmount(eid, amt)
  );
  ipcMain.handle('studio:deleteEffectsEvent', (_, eid) => ctrl.deleteEffectsEvent(eid));
  ipcMain.handle('studio:saveEffectsUserPreset', (_, name) => ctrl.saveEffectsUserPreset(name));
  ipcMain.handle('studio:applyEffectsUserPreset', (_, pid) => ctrl.applyEffectsUserPreset(pid));
  ipcMain.handle('studio:deleteEffectsUserPreset', (_, pid) => ctrl.deleteEffectsUserPreset(pid));
  ipcMain.handle('studio:exportEffectsSingle', (_, dest) => ctrl.exportEffectsSingle(dest));
  ipcMain.handle('studio:enqueueEffectsMultiVideoBatch', (_, ids) =>
    ctrl.enqueueEffectsMultiVideoBatch(ids)
  );
  ipcMain.handle('studio:enqueueEffectsOverlayBatch', (_, bids, oids, strat, seed) =>
    ctrl.enqueueEffectsOverlayBatch(bids, oids, strat, seed)
  );
  ipcMain.handle('studio:enqueueEffectsRegionFission', (_, iid, regions, conv) =>
    ctrl.enqueueEffectsRegionFission(iid, regions, conv)
  );

  ipcMain.handle('studio:addEffectsLayerFromMediaFile', (_, file, st, placement) =>
    ctrl.addEffectsLayerFromMediaFile(file, st, placement)
  );
  ipcMain.handle('studio:addEffectsLayerFromLocalPaths', (_, paths, st) =>
    ctrl.addEffectsLayerFromLocalPaths(paths, st)
  );
  ipcMain.handle('studio:addEffectsBuiltinLayer', (_, kind, opts) =>
    ctrl.addEffectsBuiltinLayer(kind, opts)
  );
  ipcMain.handle('studio:selectEffectsLayer', (_, lid) => ctrl.selectEffectsLayer(lid));
  ipcMain.handle('studio:updateEffectsLayer', (_, lid, patch) =>
    ctrl.updateEffectsLayer(lid, patch)
  );
  ipcMain.handle('studio:updateEffectsLayerForVideo', (_, iid, lid, patch) =>
    ctrl.updateEffectsLayerForVideo(iid, lid, patch)
  );
  ipcMain.handle('studio:resetEffectsVideoOverrides', (_, iid) =>
    ctrl.resetEffectsVideoOverrides(iid)
  );
  ipcMain.handle('studio:reorderEffectsLayerZ', (_, lid, dir) =>
    ctrl.reorderEffectsLayerZ(lid, dir)
  );
  ipcMain.handle('studio:pasteEffectsLayer', (_, sourceLayer, opts) =>
    ctrl.pasteEffectsLayer(sourceLayer, opts)
  );
  ipcMain.handle('studio:duplicateEffectsLayer', (_, lid, opts) =>
    ctrl.duplicateEffectsLayer(lid, opts)
  );
  ipcMain.handle('studio:splitEffectsLayerAt', (_, lid, t) => ctrl.splitEffectsLayerAt(lid, t));
  ipcMain.handle('studio:deleteEffectsLayer', (_, lid) => ctrl.deleteEffectsLayer(lid));
  ipcMain.handle('studio:updateEffectsTrack', (_, tid, patch) =>
    ctrl.updateEffectsTrack(tid, patch)
  );
  ipcMain.handle('studio:deleteEffectsTrack', (_, tid) => ctrl.deleteEffectsTrack(tid));
  ipcMain.handle('studio:detachEffectsLayerToNewTrack', (_, lid) =>
    ctrl.detachEffectsLayerToNewTrack(lid)
  );
  ipcMain.handle('studio:updateEffectsV2Settings', (_, patch) =>
    ctrl.updateEffectsV2Settings(patch)
  );
  ipcMain.handle('studio:splitEffectsVideoAt', (_, iid, t) =>
    ctrl.splitEffectsVideoAt(iid, t)
  );
  ipcMain.handle('studio:deleteEffectsVideoSegment', (_, iid, idx) =>
    ctrl.deleteEffectsVideoSegment(iid, idx)
  );
  ipcMain.handle('studio:toggleEffectsVideoSegmentMute', (_, iid, idx) =>
    ctrl.toggleEffectsVideoSegmentMute(iid, idx)
  );
  ipcMain.handle('studio:trimEffectsVideoSegment', (_, iid, idx, s, e) =>
    ctrl.trimEffectsVideoSegment(iid, idx, s, e)
  );
  ipcMain.handle('studio:setEffectsVideoSegmentSpeed', (_, iid, idx, rate) =>
    ctrl.setEffectsVideoSegmentSpeed(iid, idx, rate)
  );
  ipcMain.handle('studio:resetEffectsVideoCuts', (_, iid) => ctrl.resetEffectsVideoCuts(iid));
  ipcMain.handle('studio:updateEffectsSubtitleConfig', (_, patch) =>
    ctrl.updateEffectsSubtitleConfig(patch)
  );
  ipcMain.handle('studio:setEffectsSubtitleWorkMode', (_, iid, mode, apply) =>
    ctrl.setEffectsSubtitleWorkMode(iid, mode, apply)
  );
  ipcMain.handle('studio:addEffectsSubtitleCue', (_, iid, opts) =>
    ctrl.addEffectsSubtitleCue(iid, opts)
  );
  ipcMain.handle('studio:updateEffectsSubtitleCue', (_, iid, cid, patch) =>
    ctrl.updateEffectsSubtitleCue(iid, cid, patch)
  );
  ipcMain.handle('studio:deleteEffectsSubtitleCue', (_, iid, cid) =>
    ctrl.deleteEffectsSubtitleCue(iid, cid)
  );
  ipcMain.handle('studio:splitEffectsSubtitleCueAt', (_, iid, cid, t) =>
    ctrl.splitEffectsSubtitleCueAt(iid, cid, t)
  );
  ipcMain.handle('studio:clearEffectsSubtitleCues', (_, iid) =>
    ctrl.clearEffectsSubtitleCues(iid)
  );
  ipcMain.handle('studio:importSRTToEffectsVideo', (_, iid, srtPath, mode) =>
    ctrl.importSRTToEffectsVideo(iid, srtPath, mode)
  );
  ipcMain.handle('studio:exportEffectsVideoSRT', (_, iid, dest, dm, onlyEn) =>
    ctrl.exportEffectsVideoSRT(iid, dest, dm, onlyEn)
  );
  ipcMain.handle('studio:enqueueTranscribeEffectsSubtitles', (_, iid, mode) =>
    ctrl.enqueueTranscribeEffectsSubtitles(iid, mode)
  );
  ipcMain.handle('studio:setEffectsPoolAssetTags', (_, key, tags) =>
    ctrl.setEffectsPoolAssetTags(key, tags)
  );
  ipcMain.handle('studio:batchUpdateEffectsAssetTags', (_, params) =>
    ctrl.batchUpdateEffectsAssetTags(params)
  );
  ipcMain.handle('studio:createEffectsTag', (_, params) => ctrl.createEffectsTag(params));
  ipcMain.handle('studio:updateEffectsTag', (_, tagId, patch) =>
    ctrl.updateEffectsTag(tagId, patch)
  );
  ipcMain.handle('studio:deleteEffectsTag', (_, tagId) => ctrl.deleteEffectsTag(tagId));
  ipcMain.handle('studio:resetBuiltinEffectsTags', () => ctrl.resetBuiltinEffectsTags());
  ipcMain.handle('studio:toggleEffectsPoolAssetVerified', (_, key) =>
    ctrl.toggleEffectsPoolAssetVerified(key)
  );
  ipcMain.handle('studio:updateEffectsTagDefaultPreset', (_, tag, preset) =>
    ctrl.updateEffectsTagDefaultPreset(tag, preset)
  );
  ipcMain.handle('studio:saveEffectsMultiLayerTemplate', (_, name) =>
    ctrl.saveEffectsMultiLayerTemplate(name)
  );
  ipcMain.handle('studio:applyEffectsMultiLayerTemplate', (_, tid) =>
    ctrl.applyEffectsMultiLayerTemplate(tid)
  );
  ipcMain.handle('studio:deleteEffectsMultiLayerTemplate', (_, tid) =>
    ctrl.deleteEffectsMultiLayerTemplate(tid)
  );
  ipcMain.handle('studio:refreshEffectsFonts', () => ctrl.refreshEffectsFonts());
  ipcMain.handle('studio:importEffectsFonts', (_, paths) => ctrl.importEffectsFonts(paths));
  ipcMain.handle('studio:renameEffectsFont', (_, fontId, newName) =>
    ctrl.renameEffectsFont(fontId, newName)
  );
  ipcMain.handle('studio:trashEffectsFont', (_, fontId) => ctrl.trashEffectsFont(fontId));
  ipcMain.handle('studio:openEffectsFontsFolder', () => ctrl.openEffectsFontsFolder());
  ipcMain.handle('studio:saveEffectsTextStylePreset', (_, name, style) =>
    ctrl.saveEffectsTextStylePreset(name, style)
  );
  ipcMain.handle('studio:deleteEffectsTextStylePreset', (_, presetID) =>
    ctrl.deleteEffectsTextStylePreset(presetID)
  );
  ipcMain.handle('studio:importStitchComboToEffects', (_, cid) =>
    ctrl.importStitchComboToEffects(cid)
  );
  ipcMain.handle('studio:exportEffectsV2Single', (_, opts) =>
    ctrl.exportEffectsV2Single(opts)
  );
  ipcMain.handle('studio:enqueueEffectsV2Batch', (_, opts) =>
    ctrl.enqueueEffectsV2Batch(opts)
  );
  ipcMain.handle('studio:undoEffects', () => ctrl.undoEffects());
  ipcMain.handle('studio:redoEffects', () => ctrl.redoEffects());

  ipcMain.handle('studio:refreshMediaLibrary', (_, ens) => ctrl.refreshMediaLibrary(ens));
  ipcMain.handle('studio:initializeMediaLibraryRoot', () => ctrl.initializeMediaLibraryRoot());
  ipcMain.handle('studio:setMediaImportOperation', (_, op) => ctrl.setMediaImportOperation(op));
  ipcMain.handle('studio:createMediaCategory', (_, sec, name, parent) =>
    ctrl.createMediaCategory(sec, name, parent)
  );
  ipcMain.handle('studio:renameMediaCategory', (_, sec, rel, name) =>
    ctrl.renameMediaCategory(sec, rel, name)
  );
  ipcMain.handle('studio:trashMediaCategory', (_, sec, rel) => ctrl.trashMediaCategory(sec, rel));
  ipcMain.handle('studio:ingestPathsToMediaLibrary', (_, paths, sec, target) =>
    ctrl.ingestPathsToMediaLibrary(paths, sec, target)
  );
  ipcMain.handle('studio:moveMediaLibraryFiles', (_, fps, sec, target) =>
    ctrl.moveMediaLibraryFiles(fps, sec, target)
  );
  ipcMain.handle('studio:renameMediaLibraryFile', (_, fp, name) =>
    ctrl.renameMediaLibraryFile(fp, name)
  );
  ipcMain.handle('studio:trashMediaLibraryFiles', (_, fps) => ctrl.trashMediaLibraryFiles(fps));
  ipcMain.handle('studio:createProjectFromMediaLibrary', (_, name, fps) =>
    ctrl.createProjectFromMediaLibrary(name, fps)
  );

  ipcMain.handle('studio:updateDisplaySettings', (_, next) => ctrl.updateDisplaySettings(next));
  ipcMain.handle('studio:toggleQuickAppearance', () => ctrl.toggleQuickAppearance());
  ipcMain.handle('studio:selectMediaLibraryFolder', () => ctrl.selectMediaLibraryFolder());
  ipcMain.handle('studio:selectExportFolder', () => ctrl.selectExportFolder());
  ipcMain.handle('studio:getStorageCacheSummary', () => ctrl.getStorageCacheSummary());
  ipcMain.handle('studio:clearStorageCache', (_, categories) =>
    ctrl.clearStorageCache(categories)
  );
  ipcMain.handle('studio:getSecretsAvailability', () => ctrl.secrets.getAvailability());
  ipcMain.handle('studio:saveAPISettings', (_, params) => ctrl.saveAPISettings(params));
  ipcMain.handle('studio:clearMagpieKey', () => ctrl.clearMagpieKey());
  ipcMain.handle('studio:fetchOpenAIModels', (_, base, key) => ctrl.fetchOpenAIModels(base, key));
  ipcMain.handle('studio:fetchMagpieModels', (_, base, mode, key) =>
    ctrl.fetchMagpieModels(base, mode, key)
  );
  ipcMain.handle('studio:testConnections', (_, params) => ctrl.runConnectionTests(params));
  ipcMain.handle('studio:startWhisperDownload', (_, m) => ctrl.startWhisperDownload(m));
  ipcMain.handle('studio:cancelWhisperDownload', () => ctrl.cancelWhisperDownload());
  ipcMain.handle('studio:removeWhisperModel', (_, m) => ctrl.removeWhisperModel(m));
  ipcMain.handle('studio:clearIssue', () => ctrl.clearIssue());
  ipcMain.handle('studio:setStatusMessage', (_, msg) => ctrl.setStatusMessage(msg));

  ipcMain.handle(
    'effects:pushFrameChunk',
    async (
      _,
      requestId: string,
      chunk: Uint8Array,
      done: boolean,
      failed?: boolean
    ): Promise<{ ok: boolean; cancelled: boolean }> => {
      const sess = activeFrameSessions.get(requestId);
      if (!sess || sess.settled) {
        return { ok: false, cancelled: true };
      }
      sess.touch();
      if (failed) {
        sess.resolve(false);
        return { ok: false, cancelled: true };
      }
      let chunkOk = true;
      sess.chain = sess.chain.then(async () => {
        if (sess.settled) {
          chunkOk = false;
          return;
        }
        try {
          if (chunk && chunk.byteLength > 0) {
            await sess.onChunk(chunk);
            sess.touch();
          }
          if (done) sess.resolve(true);
        } catch {
          chunkOk = false;
          sess.resolve(false);
        }
      });
      await sess.chain;
      return { ok: chunkOk && (!sess.settled || done), cancelled: !chunkOk || (sess.settled && !done) };
    }
  );

  ipcMain.on('effects:renderedFrameChunk', (_, requestId: string, chunk: Uint8Array, done: boolean) => {
    const sess = activeFrameSessions.get(requestId);
    if (!sess || sess.settled) return;
    sess.touch();
    sess.chain = sess.chain
      .then(async () => {
        if (sess.settled) return;
        if (chunk && chunk.byteLength > 0) {
          await sess.onChunk(chunk);
          sess.touch();
        }
        if (done) sess.resolve(true);
      })
      .catch(() => sess.resolve(false));
  });

  ipcMain.on('effects:renderedLayerPNG', (_, requestId: string, pngBytes: Uint8Array | null) => {
    const resolver = activeLayerPNGSessions.get(requestId);
    if (resolver) resolver(pngBytes);
  });

  ipcMain.on('effects:renderedSubtitlePNG', (_, requestId: string, pngBytes: Uint8Array | null) => {
    const resolver = activeSubtitlePNGSessions.get(requestId);
    if (resolver) resolver(pngBytes);
  });

  ipcMain.on(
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
let lastFocusRefreshAt = 0;

function isAllowedRendererNavigation(targetUrl: string): boolean {
  try {
    const parsed = new URL(targetUrl);
    if (DEV_RENDERER_ORIGIN && parsed.origin === DEV_RENDERER_ORIGIN) {
      return true;
    }
    if (parsed.protocol === 'file:') {
      const expectedEntry = path.resolve(__dirname, '../renderer/index.html');
      const targetPath = path.resolve(decodeURIComponent(parsed.pathname));
      if (process.platform === 'win32') {
        const cleaned = targetPath.replace(/^\\([a-zA-Z]:)/, '$1');
        return cleaned.toLowerCase() === expectedEntry.toLowerCase();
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
  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'));
  }
}

function createWindow(): void {
  const appIconPath = resolveAppIconPath();
  const win = new BrowserWindow({
    width: 1360,
    height: 840,
    minWidth: 1100,
    minHeight: 680,
    title: '幕剪 · 竖屏短剧剪辑台',
    backgroundColor: '#0E1218',
    ...(appIconPath ? { icon: appIconPath } : {}),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  mainWindow = win;

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  win.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedRendererNavigation(url)) {
      event.preventDefault();
    }
  });

  win.webContents.on('did-start-navigation', (_event, _url, _isInPlace, isMainFrame) => {
    if (isMainFrame) {
      settleAllRenderSessions();
    }
  });

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
    settleAllRenderSessions();
  });

  win.on('focus', () => {
    const now = Date.now();
    if (now - lastFocusRefreshAt < 3000) return;
    lastFocusRefreshAt = now;
    studio?.refreshMediaLibrary(false);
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

    const now = Date.now();
    while (rendererCrashTimestamps.length > 0 && now - rendererCrashTimestamps[0] > 60_000) {
      rendererCrashTimestamps.shift();
    }
    rendererCrashTimestamps.push(now);

    if (rendererCrashTimestamps.length <= 2) {
      setTimeout(() => {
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
      });
  });

  loadRendererEntry(win);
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
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    } else if (app.isReady()) {
      createWindow();
    }
  });

  app.whenReady().then(() => {
    app.on('child-process-gone', (_event, details) => {
      if (details.reason === 'clean-exit') return;
      appendCrashLog(
        'CHILD_PROCESS_GONE',
        `type=${details.type} name=${details.name ?? ''} reason=${details.reason} exitCode=${details.exitCode}`
      );
    });

    registerMediaProtocol();
    studio = new StudioController({
      frameStreamProvider: rendererFrameStreamProvider,
      layerPNGRenderer: rendererLayerPNGRenderer,
      subtitlePNGRenderer: rendererSubtitlePNGRenderer,
      onStateChanged: (snapshot) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('studio:stateUpdated', snapshot);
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
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => {
  settleAllRenderSessions();
  studio?.dispose();
});
