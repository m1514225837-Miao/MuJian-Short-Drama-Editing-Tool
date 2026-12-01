import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  CacheCategoryKey,
  CacheCategoryStats,
  CacheCleanupResult,
  StorageCacheSummary
} from '../shared/types';
import { getStorageRoot } from './paths';
import { isActiveTempWorkDir } from './disk-and-secrets';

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
export const DEFAULT_STALE_OS_TMP_DIR_MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours
export const DEFAULT_PROXY_CACHE_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
export const DEFAULT_PROXY_CACHE_MAX_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB
export const DEFAULT_THUMB_CACHE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const DEFAULT_THUMB_CACHE_MAX_BYTES = 1 * 1024 * 1024 * 1024; // 1 GB

const PREVIEW_VIDEO_RE = /^preview-(stitch|timeline)-.+\.mp4$/i;
const CACHE_TMP_FILE_RE = /\.tmp(?:\.[^./\\]+)?$/i;
const HIDDEN_PROXY_TMP_RE = /^\.[0-9a-f-]{8,}\.(?:webm|mp4)$/i;
// Orphan atomic-write temp files left in storageRoot root after kill -9 / power loss (DESK-014)
const ROOT_ATOMIC_TMP_RE = /^\.(?:library|preferences|secrets|window-state|\.keychain-migrated)\.json\.[A-Za-z0-9._-]+\.tmp$/i;
// Include dramacut-whisper-* temp work directories alongside render/stitch/fxv2 (BUG-056 / DESK-014)
const OS_TMP_WORK_DIR_RE = /^dramacut-(?:render|stitch|fxv2|whisper)-[A-Za-z0-9_-]{4,}$/i;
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
  return PREVIEW_VIDEO_RE.test(name) || CACHE_TMP_FILE_RE.test(name) || HIDDEN_PROXY_TMP_RE.test(name);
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

const CACHE_BOOT_WALL_MS = Date.now();
const CACHE_BOOT_MONO_MS = performance.now();

/**
 * Computes a clock-jump-resilient reference timestamp for protecting active in-flight `.tmp` files:
 * if system wall clock jumps forward suddenly (>60s ahead of monotonic elapsed time since boot),
 * cap the `.tmp` age clock at `CACHE_BOOT_WALL_MS + monotonicElapsed` so freshly created active
 * temp files are not mistakenly purged mid-export (CHAOS-08).
 */
function safeTmpReferenceNowMs(explicitNowMs?: number): number {
  if (explicitNowMs !== undefined) return explicitNowMs;
  const wallNow = Date.now();
  const monoExpectedWall = CACHE_BOOT_WALL_MS + (performance.now() - CACHE_BOOT_MONO_MS);
  if (wallNow - monoExpectedWall > 60_000) {
    return monoExpectedWall;
  }
  return wallNow;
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

  const nowMs = safeTmpReferenceNowMs();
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
  staleOsTmpMaxAgeMs?: number;
  osTempDir?: string;
  includeOsTemp?: boolean;
  nowMs?: number;
}): { freedBytes: number; deletedFiles: number } {
  const storageRoot = options?.storageRoot ?? getStorageRoot();
  const maxAgeMs = options?.maxAgeMs ?? DEFAULT_PREVIEW_MAX_AGE_MS;
  const maxPreviewFiles = options?.maxPreviewFiles ?? DEFAULT_PREVIEW_MAX_FILES;
  const minAgeForCapMs = options?.minAgeForCapMs ?? DEFAULT_PREVIEW_CAP_MIN_AGE_MS;
  const staleTmpMaxAgeMs = options?.staleTmpMaxAgeMs ?? DEFAULT_STALE_TMP_MAX_AGE_MS;
  const staleOsTmpMaxAgeMs = options?.staleOsTmpMaxAgeMs ?? DEFAULT_STALE_OS_TMP_DIR_MAX_AGE_MS;
  const nowMs = options?.nowMs ?? Date.now();
  const tmpNowMs = safeTmpReferenceNowMs(options?.nowMs);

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
    // Use clock-jump-resilient tmpNowMs so a sudden forward wall-clock jump never purges live cache (QA-P2-10)
    const ageMs = tmpNowMs - file.mtimeMs;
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
    const allowHiddenStaging = dir === proxyDir || dir === cacheDir;
    for (const file of walkFilesSafe(dir)) {
      const isTmp =
        CACHE_TMP_FILE_RE.test(file.name) ||
        (allowHiddenStaging && HIDDEN_PROXY_TMP_RE.test(file.name));
      if (!isTmp) continue;
      if (tmpNowMs - file.mtimeMs > staleTmpMaxAgeMs) {
        tryDelete(file);
      }
    }
  }

  // 2B. Bounded TTL + LRU size-cap eviction for EffectsOverlayProxyCache, media-thumbs, and Cache/*.jpg (BUG-055, QA-P2-10)
  const pruneDirectoryByTtlAndCap = (
    dirPath: string,
    ttlMs: number,
    maxBytes: number,
    predicate?: (f: WalkedFile) => boolean
  ): void => {
    const files = walkFilesSafe(dirPath)
      .filter(
        (f) =>
          !CACHE_TMP_FILE_RE.test(f.name) &&
          !HIDDEN_PROXY_TMP_RE.test(f.name) &&
          (!predicate || predicate(f))
      )
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    let keptBytes = 0;
    for (const file of files) {
      const ageMs = tmpNowMs - file.mtimeMs;
      if (ageMs > ttlMs || (keptBytes + file.size > maxBytes && ageMs >= minAgeForCapMs)) {
        tryDelete(file);
      } else {
        keptBytes += file.size;
      }
    }
  };
  pruneDirectoryByTtlAndCap(
    proxyDir,
    DEFAULT_PROXY_CACHE_MAX_AGE_MS,
    DEFAULT_PROXY_CACHE_MAX_BYTES
  );
  pruneDirectoryByTtlAndCap(
    path.join(storageRoot, 'media-thumbs'),
    DEFAULT_THUMB_CACHE_MAX_AGE_MS,
    DEFAULT_THUMB_CACHE_MAX_BYTES
  );
  pruneDirectoryByTtlAndCap(
    cacheDir,
    DEFAULT_THUMB_CACHE_MAX_AGE_MS,
    512 * 1024 * 1024,
    (f) => !PREVIEW_VIDEO_RE.test(f.name) && /\.(?:jpg|jpeg|png|webp)$/i.test(f.name)
  );

  // 2C. Prune abandoned atomic-write .tmp files in storageRoot top-level (kill -9 residue, never touches live JSON/.bak/.corrupt) (DESK-014)
  try {
    const rootEntries = fs.readdirSync(storageRoot, { withFileTypes: true });
    for (const entry of rootEntries) {
      if (!entry.isFile() || entry.isSymbolicLink()) continue;
      if (!ROOT_ATOMIC_TMP_RE.test(entry.name)) continue;
      const fullPath = path.join(storageRoot, entry.name);
      try {
        const st = fs.lstatSync(fullPath);
        if (!st.isFile() || st.isSymbolicLink()) continue;
        if (tmpNowMs - st.mtimeMs > staleTmpMaxAgeMs) {
          tryDelete({ fullPath, name: entry.name, size: st.size, mtimeMs: st.mtimeMs });
        }
      } catch {
        // ignore transient file race
      }
    }
  } catch {
    // ignore missing storageRoot
  }

  // 3. Prune abandoned OS temp render/stitch/fxv2/whisper work directories & fallback caches (BUG-056)
  if (options?.includeOsTemp === true) {
    const tmpBase = options?.osTempDir ?? os.tmpdir();
    try {
      const entries = fs.readdirSync(tmpBase, { withFileTypes: true });
      for (const entry of entries) {
        if (!OS_TMP_WORK_DIR_RE.test(entry.name)) continue;
        const fullDir = path.join(tmpBase, entry.name);
        // Never delete temp work dirs owned by active in-process Whisper / FFmpeg / export jobs (QA-P1-06)
        if (isActiveTempWorkDir(fullDir)) continue;
        try {
          const st = fs.lstatSync(fullDir);
          if (!st.isDirectory() || st.isSymbolicLink()) continue;
          if (tmpNowMs - st.mtimeMs <= staleOsTmpMaxAgeMs) continue;
          const innerFiles = walkFilesSafe(fullDir);
          // Protect active render/export temp dirs whose inner output files are still being written (parent dir mtime does not update on file content writes)
          let latestMtimeMs = st.mtimeMs;
          for (const inner of innerFiles) {
            if (inner.mtimeMs > latestMtimeMs) latestMtimeMs = inner.mtimeMs;
          }
          if (tmpNowMs - latestMtimeMs <= staleOsTmpMaxAgeMs) continue;
          const dirBytes = sumBytes(innerFiles);
          fs.rmSync(fullDir, { recursive: true, force: true });
          freedBytes += dirBytes;
          deletedFiles += Math.max(1, innerFiles.length);
        } catch {
          // ignore active/protected temp dir
        }
      }
      // Also prune stale files inside OS-temp fallback caches (verify parent dir is NOT a symlink & UID-owned — QA-P2-10)
      const uidTag = typeof process.getuid === 'function' ? String(process.getuid()) : 'user';
      const userTmpRoot = path.join(tmpBase, `dramacut-${uidTag}`);
      const safeFallbackBases: string[] = [tmpBase];
      try {
        const uStat = fs.lstatSync(userTmpRoot);
        const ownerOk = typeof process.getuid !== 'function' || uStat.uid === process.getuid();
        if (uStat.isDirectory() && !uStat.isSymbolicLink() && ownerOk) {
          safeFallbackBases.push(userTmpRoot);
        }
      } catch {
        // userTmpRoot does not exist or unreadable
      }
      for (const base of safeFallbackBases) {
        for (const fbName of ['DramaCutEffectsOverlayProxyCache', 'DramaCutEffectsSFXCache']) {
          const fbDir = path.join(base, fbName);
          for (const f of walkFilesSafe(fbDir)) {
            if (tmpNowMs - f.mtimeMs > DEFAULT_PROXY_CACHE_MAX_AGE_MS) {
              try {
                fs.unlinkSync(f.fullPath);
                freedBytes += f.size;
                deletedFiles += 1;
              } catch {
                // ignore
              }
            }
          }
        }
      }
    } catch {
      // ignore unreadable os tmpdir
    }
  }

  return { freedBytes, deletedFiles };
}

/**
 * Garbage-collects unreferenced orphan custom Icons/SFX files under `storageRoot/EffectsAssets`
 * older than `gracePeriodMs` (default 24h) so replacing custom assets never leaks disk space forever (BUG-055).
 */
export function pruneOrphanEffectsAssets(params: {
  storageRoot?: string;
  referencedPaths: Iterable<string>;
  gracePeriodMs?: number;
  nowMs?: number;
}): { freedBytes: number; deletedFiles: number } {
  const storageRoot = params.storageRoot ?? getStorageRoot();
  const graceMs = params.gracePeriodMs ?? 24 * 3600 * 1000;
  const nowMs = params.nowMs ?? Date.now();
  const assetsDir = path.join(storageRoot, 'EffectsAssets');
  if (!fs.existsSync(assetsDir)) return { freedBytes: 0, deletedFiles: 0 };

  const isCaseInsensitivePlatform = process.platform === 'win32' || process.platform === 'darwin';
  const norm = (p: string): string => {
    try {
      const real = fs.realpathSync(path.resolve(p));
      return isCaseInsensitivePlatform ? real.toLowerCase() : real;
    } catch {
      const res = path.resolve(p);
      return isCaseInsensitivePlatform ? res.toLowerCase() : res;
    }
  };
  const referenced = new Set<string>();
  for (const p of params.referencedPaths) {
    if (p && typeof p === 'string' && p.trim()) {
      referenced.add(norm(p.trim()));
    }
  }

  let freedBytes = 0;
  let deletedFiles = 0;
  for (const file of walkFilesSafe(assetsDir)) {
    if (referenced.has(norm(file.fullPath))) continue;
    if (nowMs - file.mtimeMs < graceMs) continue;
    try {
      fs.unlinkSync(file.fullPath);
      freedBytes += file.size;
      deletedFiles += 1;
    } catch {
      // ignore locked/protected files
    }
  }
  return { freedBytes, deletedFiles };
}
