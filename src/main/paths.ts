import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function getElectronModule(): typeof import('electron') | null {
  if (!process.versions.electron) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('electron') as typeof import('electron');
  } catch {
    return null;
  }
}

let cachedProjectRoot: string | null = null;

export function findProjectRoot(): string {
  if (cachedProjectRoot !== null) return cachedProjectRoot;
  const candidates = [
    ...(typeof __dirname !== 'undefined'
      ? [path.resolve(__dirname, '../..'), path.resolve(__dirname, '..')]
      : []),
    process.cwd()
  ];
  for (const base of candidates) {
    let dir = base;
    for (let depth = 0; depth < 6; depth++) {
      if (fs.existsSync(path.join(dir, 'package.json'))) {
        cachedProjectRoot = dir;
        return dir;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  cachedProjectRoot = process.cwd();
  return cachedProjectRoot;
}

function defaultAppDataRoot(): string {
  const el = getElectronModule();
  if (el?.app) {
    return el.app.getPath('appData');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support');
  }
  if (process.platform === 'win32') {
    return process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  }
  return process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
}

export function getStorageRoot(): string {
  if (process.env.DRAMACUT_STORAGE_ROOT) {
    return path.resolve(process.env.DRAMACUT_STORAGE_ROOT);
  }
  return path.join(defaultAppDataRoot(), 'DramaCutStudio');
}

export function getCrashLogsFolder(): string {
  if (process.env.DRAMACUT_STORAGE_ROOT) {
    return path.join(getStorageRoot(), 'logs');
  }
  const el = getElectronModule();
  if (el?.app) {
    try {
      return path.join(el.app.getPath('userData'), 'logs');
    } catch {
      // fallback below
    }
  }
  return path.join(getStorageRoot(), 'logs');
}

export function getVideosRoot(): string {
  const el = getElectronModule();
  if (el?.app) {
    try {
      return el.app.getPath('videos');
    } catch {
      // fallback below
    }
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Movies');
  }
  return path.join(os.homedir(), 'Videos');
}

export function getDefaultExportFolderPath(): string {
  return path.join(getVideosRoot(), '幕剪成品');
}

export function getDefaultMediaLibraryFolderPath(): string {
  return path.join(getVideosRoot(), '幕剪素材库');
}

export function normalizeMediaLibraryRoot(selectedPath: string): string {
  let resolved = path.resolve(selectedPath);
  try {
    resolved = fs.realpathSync(resolved);
  } catch {
    // directory may not exist yet
  }
  const base = path.basename(resolved);
  const parent = path.dirname(resolved);
  const parts = parent.split(path.sep).filter(Boolean);
  if (parts.length >= 2) {
    if (base === '特效素材' && fs.existsSync(path.join(parent, '剧情素材'))) {
      return parent;
    }
    if (base === '剧情素材' && fs.existsSync(path.join(parent, '特效素材'))) {
      return parent;
    }
    if (
      base === '字体' &&
      (fs.existsSync(path.join(parent, '特效素材')) || fs.existsSync(path.join(parent, '剧情素材')))
    ) {
      return parent;
    }
  }
  return resolved;
}

export type BundledToolName = 'ffmpeg' | 'ffprobe' | 'whisper-cli';

function isExecutableFile(candidate: string): boolean {
  try {
    const st = fs.statSync(candidate);
    if (!st.isFile()) return false;
    if (process.platform !== 'win32') {
      fs.accessSync(candidate, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

export function resolveBinaryPath(tool: BundledToolName): string {
  const exeName = process.platform === 'win32' ? `${tool}.exe` : tool;

  const el = getElectronModule();
  const isPackaged = Boolean(el?.app?.isPackaged);
  const envRuntime = !isPackaged ? process.env.DRAMACUT_RUNTIME_DIR : undefined;
  if (envRuntime) {
    const p1 = path.join(envRuntime, 'bin', exeName);
    if (isExecutableFile(p1)) return p1;
    const p2 = path.join(envRuntime, exeName);
    if (isExecutableFile(p2)) return p2;
  }

  const resPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resPath) {
    const packagedBin = path.join(resPath, 'runtime', 'bin', exeName);
    if (isExecutableFile(packagedBin)) return packagedBin;
  }

  // In packaged production apps, never fall back to arbitrary cwd or PATH binaries (QA-P3-03)
  if (isPackaged) {
    throw new Error(`找不到内置视频处理组件：${exeName}。请重新安装应用以恢复安装包完整性。`);
  }

  const projectRoot = findProjectRoot();
  const devPlatformBin = path.join(
    projectRoot,
    'resources',
    'runtime',
    `${process.platform}-${process.arch}`,
    'bin',
    exeName
  );
  if (isExecutableFile(devPlatformBin)) return devPlatformBin;

  // Fallback to PATH
  const pathEnv = process.env.PATH || '';
  for (const rawDir of pathEnv.split(path.delimiter)) {
    const dir = rawDir.trim().replace(/^"(.*)"$/, '$1');
    if (!dir) continue;
    const candidate = path.join(dir, exeName);
    if (isExecutableFile(candidate)) return candidate;
  }

  throw new Error(`找不到视频处理组件：${exeName}。请确认安装包完整性或运行 npm run fetch:runtime。`);
}

let cachedBundledPresetsRoot: string | null | undefined;

export function resolveBundledPresetsRoot(): string | null {
  if (cachedBundledPresetsRoot !== undefined) return cachedBundledPresetsRoot;
  const resPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resPath) {
    const packaged = path.join(resPath, '预置素材');
    if (fs.existsSync(packaged)) {
      cachedBundledPresetsRoot = packaged;
      return packaged;
    }
  }
  const devPresets = path.join(findProjectRoot(), 'resources', '预置素材');
  if (fs.existsSync(devPresets)) {
    cachedBundledPresetsRoot = devPresets;
    return devPresets;
  }
  cachedBundledPresetsRoot = null;
  return null;
}

export function resolveAppIconPath(): string | null {
  const resPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const candidates = [
    ...(resPath ? [path.join(resPath, 'icons', 'icon.png')] : []),
    path.join(findProjectRoot(), 'resources', 'icons', 'icon.png')
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

export function resolveTrayIconPath(platform: NodeJS.Platform = process.platform): string | null {
  const resPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const projectIcons = path.join(findProjectRoot(), 'resources', 'icons');
  const preferredNames = platform === 'win32' ? ['icon.ico', 'icon.png'] : ['icon.png', 'icon.ico'];
  const candidates: string[] = [];
  for (const name of preferredNames) {
    if (resPath) {
      candidates.push(path.join(resPath, 'icons', name));
    }
    candidates.push(path.join(projectIcons, name));
  }
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}
