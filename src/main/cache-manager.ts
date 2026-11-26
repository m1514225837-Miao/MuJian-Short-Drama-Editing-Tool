import fs from 'node:fs';
import path from 'node:path';
import type {
  CacheCategoryKey,
  CacheCategoryStats,
  CacheCleanupResult,
  StorageCacheSummary
} from '../shared/types';
import { getStorageRoot } from './paths';

export const ALL_CACHE_CATEGORIES: readonly CacheCategoryKey[] = [
  'previews',
  'proxies',
  'thumbnails',
  'sfx'
] as const;

export const DEFAULT_PREVIEW_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000; // 3 days
export const DEFAULT_PREVIEW_MAX_FILES = 20;
export const DEFAULT_PREVIEW_CAP_MIN_AGE_MS = 5 * 60 * 1000; // 5 minutes
export const DEFAULT_STALE_TMP_MAX_AGE_MS = 60 * 60 * 1000; // 1 hour

const PREVIEW_VIDEO_RE = /^preview-(stitch|timeline)-.+\.mp4$/i;
const CACHE_TMP_FILE_RE = /\.tmp(?:\.[^./\\]+)?$/i;
const HIDDEN_PROXY_TMP_RE = /^\.[0-9a-f-]{8,}\.(?:webm|mp4)$/i;
const ACTIVE_TMP_PROTECT_MS = 10 * 60 * 1000; // 10 minutes

const PROTECTED_ROOT_FILES = ['library.json', 'preferences.json', 'secrets.json'] as const;

interface WalkedFile {
  fullPath: string;
  name: string;
  size: number;
  mtimeMs: number;
}

function isPathStrictlyInside(targetPath: string, rootDir: string): boolean {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  const rel = path.relative(resolvedRoot, resolvedTarget);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function walkFilesSafe(dirPath: string): WalkedFile[] {
  if (!dirPath || !fs.existsSync(dirPath)) return [];
  let rootStat: fs.Stats;
  try {
    rootStat = fs.lstatSync(dirPath);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) return [];
  } catch {
    return [];
  }

  const out: WalkedFile[] = [];
  const stack: string[] = [dirPath];

  while (stack.length > 0) {
    const cur = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile()) {
        try {
          const st = fs.lstatSync(fullPath);
          if (st.isFile() && !st.isSymbolicLink()) {
            out.push({
              fullPath,
              name: entry.name,
              size: st.size,
              mtimeMs: st.mtimeMs
            });
          }
        } catch {
          // ignore race conditions / disappeared files
        }
      }
    }
  }
  return out;
}

function removeEmptySubdirsSafe(dirPath: string): void {
  if (!fs.existsSync(dirPath)) return;
  try {
    const st = fs.lstatSync(dirPath);
    if (!st.isDirectory() || st.isSymbolicLink()) return;
  } catch {
    return;
  }
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const sub = path.join(dirPath, entry.name);
    removeEmptySubdirsSafe(sub);
    try {
      if (fs.readdirSync(sub).length === 0) {
        fs.rmdirSync(sub);
      }
    } catch {
      // ignore non-empty or busy dir
    }
  }
}

function isPreviewCacheFileName(name: string): boolean {
  return PREVIEW_VIDEO_RE.test(name) || CACHE_TMP_FILE_RE.test(name);
}

function collectCategoryFiles(storageRoot: string): Record<CacheCategoryKey, WalkedFile[]> {
  const cacheDir = path.join(storageRoot, 'Cache');
  const mediaThumbsDir = path.join(storageRoot, 'media-thumbs');
  const proxyDir = path.join(storageRoot, 'EffectsOverlayProxyCache');
  const sfxDir = path.join(storageRoot, 'EffectsSFXCache');

  const cacheAll = walkFilesSafe(cacheDir);
  const previews: WalkedFile[] = [];
  const cacheThumbs: WalkedFile[] = [];

  for (const f of cacheAll) {
    if (isPreviewCacheFileName(f.name)) {
      previews.push(f);
    } else {
      cacheThumbs.push(f);
    }
  }

  return {
    previews,
    proxies: walkFilesSafe(proxyDir),
    thumbnails: [...walkFilesSafe(mediaThumbsDir), ...cacheThumbs],
    sfx: walkFilesSafe(sfxDir)
  };
}

function sumBytes(files: WalkedFile[]): number {
  let total = 0;
  for (const f of files) total += f.size;
  return total;
}

function measureProtectedData(storageRoot: string): {
  protectedDataBytes: number;
  whisperModelsBytes: number;
} {
  let protectedBytes = 0;
  for (const fileName of PROTECTED_ROOT_FILES) {
    const fp = path.join(storageRoot, fileName);
    try {
      const st = fs.lstatSync(fp);
      if (st.isFile() && !st.isSymbolicLink()) {
        protectedBytes += st.size;
      }
    } catch {
      // ignore missing file
    }
  }

  protectedBytes += sumBytes(walkFilesSafe(path.join(storageRoot, 'EffectsAssets')));
  const whisperModelsBytes = sumBytes(walkFilesSafe(path.join(storageRoot, 'Models')));
  protectedBytes += whisperModelsBytes;

  return { protectedDataBytes: protectedBytes, whisperModelsBytes };
}

export function inspectStorageCache(storageRoot = getStorageRoot()): StorageCacheSummary {
  const byCategory = collectCategoryFiles(storageRoot);
  const categories: CacheCategoryStats[] = [
    {
      key: 'previews',
      label: '临时预览视频',
      description: '拼接台与时间线生成的兼容预览视频',
      sizeBytes: sumBytes(byCategory.previews),
      fileCount: byCategory.previews.length
    },
    {
      key: 'proxies',
      label: '特效代理缓存',
      description: '透明通道与特效视频预览转码代理',
      sizeBytes: sumBytes(byCategory.proxies),
      fileCount: byCategory.proxies.length
    },
    {
      key: 'thumbnails',
      label: '缩略图与波形',
      description: '素材库封面、媒体属性索引与音频波形',
      sizeBytes: sumBytes(byCategory.thumbnails),
      fileCount: byCategory.thumbnails.length
    },
    {
      key: 'sfx',
      label: '内置音效缓存',
      description: '特效音效包合成生成的音频缓存',
      sizeBytes: sumBytes(byCategory.sfx),
      fileCount: byCategory.sfx.length
    }
  ];

  const totalBytes = categories.reduce((sum, c) => sum + c.sizeBytes, 0);
  const totalFiles = categories.reduce((sum, c) => sum + c.fileCount, 0);
  const { protectedDataBytes, whisperModelsBytes } = measureProtectedData(storageRoot);

  return {
    totalBytes,
    totalFiles,
    categories,
    protectedDataBytes,
    whisperModelsBytes,
    computedAt: Date.now()
  };
}

export function clearStorageCache(options?: {
  storageRoot?: string;
  categories?: CacheCategoryKey[];
}): CacheCleanupResult {
  const storageRoot = options?.storageRoot ?? getStorageRoot();
  const requested =
    options?.categories && options.categories.length > 0
      ? Array.from(new Set(options.categories)).filter((c): c is CacheCategoryKey =>
          (ALL_CACHE_CATEGORIES as readonly string[]).includes(c)
        )
      : [...ALL_CACHE_CATEGORIES];

  const byCategory = collectCategoryFiles(storageRoot);
  let freedBytes = 0;
  let deletedFiles = 0;
  let skippedFiles = 0;

  const nowMs = Date.now();
  for (const key of requested) {
    for (const file of byCategory[key]) {
      if (!isPathStrictlyInside(file.fullPath, storageRoot)) {
        skippedFiles += 1;
        continue;
      }
      if (
        (CACHE_TMP_FILE_RE.test(file.name) || HIDDEN_PROXY_TMP_RE.test(file.name)) &&
        nowMs - file.mtimeMs < ACTIVE_TMP_PROTECT_MS
      ) {
        skippedFiles += 1;
        continue;
      }
      try {
        fs.unlinkSync(file.fullPath);
        freedBytes += file.size;
        deletedFiles += 1;
      } catch {
        // File might be locked / currently played by media engine or already gone
        if (fs.existsSync(file.fullPath)) {
          skippedFiles += 1;
        }
      }
    }
  }

  // Clean up any nested empty subdirectories inside cleared cache folders
  if (requested.includes('previews') || requested.includes('thumbnails')) {
    removeEmptySubdirsSafe(path.join(storageRoot, 'Cache'));
  }
  if (requested.includes('thumbnails')) {
    removeEmptySubdirsSafe(path.join(storageRoot, 'media-thumbs'));
  }
  if (requested.includes('proxies')) {
    removeEmptySubdirsSafe(path.join(storageRoot, 'EffectsOverlayProxyCache'));
  }
  if (requested.includes('sfx')) {
    removeEmptySubdirsSafe(path.join(storageRoot, 'EffectsSFXCache'));
  }

  return {
    freedBytes,
    deletedFiles,
    skippedFiles,
    summary: inspectStorageCache(storageRoot)
  };
}

/**
 * Automatically prunes stale preview videos (`preview-stitch-*.mp4`, `preview-timeline-*.mp4`)
 * and abandoned `.tmp` cache artifacts without touching thumbnails, projects, secrets, or models.
 */
export function pruneStalePreviewCache(options?: {
  storageRoot?: string;
  maxAgeMs?: number;
  maxPreviewFiles?: number;
  minAgeForCapMs?: number;
  staleTmpMaxAgeMs?: number;
  nowMs?: number;
}): { freedBytes: number; deletedFiles: number } {
  const storageRoot = options?.storageRoot ?? getStorageRoot();
  const maxAgeMs = options?.maxAgeMs ?? DEFAULT_PREVIEW_MAX_AGE_MS;
  const maxPreviewFiles = options?.maxPreviewFiles ?? DEFAULT_PREVIEW_MAX_FILES;
  const minAgeForCapMs = options?.minAgeForCapMs ?? DEFAULT_PREVIEW_CAP_MIN_AGE_MS;
  const staleTmpMaxAgeMs = options?.staleTmpMaxAgeMs ?? DEFAULT_STALE_TMP_MAX_AGE_MS;
  const nowMs = options?.nowMs ?? Date.now();

  let freedBytes = 0;
  let deletedFiles = 0;

  const tryDelete = (file: WalkedFile): void => {
    if (!isPathStrictlyInside(file.fullPath, storageRoot)) return;
    try {
      fs.unlinkSync(file.fullPath);
      freedBytes += file.size;
      deletedFiles += 1;
    } catch {
      // ignore locked / already removed file
    }
  };

  // 1. Prune stale preview videos in Cache/
  const cacheDir = path.join(storageRoot, 'Cache');
  const cacheFiles = walkFilesSafe(cacheDir);
  const previewVideos = cacheFiles
    .filter((f) => PREVIEW_VIDEO_RE.test(f.name))
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  for (let i = 0; i < previewVideos.length; i++) {
    const file = previewVideos[i];
    const ageMs = nowMs - file.mtimeMs;
    const isExpired = ageMs > maxAgeMs;
    const isOverCap = i >= maxPreviewFiles && ageMs >= minAgeForCapMs;
    if (isExpired || isOverCap) {
      tryDelete(file);
    }
  }

  // 2. Prune abandoned .tmp files across known cache directories only
  const proxyDir = path.join(storageRoot, 'EffectsOverlayProxyCache');
  const cacheDirs = [
    cacheDir,
    path.join(storageRoot, 'media-thumbs'),
    proxyDir,
    path.join(storageRoot, 'EffectsSFXCache')
  ];
  for (const dir of cacheDirs) {
    const isProxyDir = dir === proxyDir;
    for (const file of walkFilesSafe(dir)) {
      const isTmp =
        CACHE_TMP_FILE_RE.test(file.name) || (isProxyDir && HIDDEN_PROXY_TMP_RE.test(file.name));
      if (!isTmp) continue;
      if (nowMs - file.mtimeMs > staleTmpMaxAgeMs) {
        tryDelete(file);
      }
    }
  }

  return { freedBytes, deletedFiles };
}
