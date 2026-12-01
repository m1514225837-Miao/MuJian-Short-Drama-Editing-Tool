import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FSWatcher } from 'chokidar';
import type {
  EffectsPoolMeta,
  Library,
  LocalMediaFile,
  LocalMediaFolder,
  MediaAssetKind,
  MediaImportFileOperation,
  MediaLibrarySection,
  SectionMediaSnapshot,
  StitchItem,
  UnifiedMediaLibrarySnapshot
} from '../shared/types';
import { DEFAULT_EFFECTS_CATEGORIES } from '../shared/types';
import { normalizeEffectsPoolMeta } from '../shared/effects-v2';
import { matchesFileHash, renameFileWithRetrySync } from './disk-and-secrets';
import { inspectEffectOverlay } from './media-engine';
import { getDefaultMediaLibraryFolderPath, getElectronModule, resolveBundledPresetsRoot } from './paths';
import {
  isHiddenOrMetadataEntryName,
  isPathUnderRoot,
  isSymlinkPath,
  normalizePathForCompare,
  readJsonFileStripBom,
  validateAudioMagicBytes,
  validateFontMagicBytes,
  validateImageMagicBytes,
  validateVideoMagicBytes
} from './security-utils';

const VIDEO_EXTS = new Set(['mp4', 'mov', 'm4v', 'webm']);
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'heic']);
const AUDIO_EXTS = new Set(['mp3', 'wav', 'm4a', 'aac', 'flac']);
const FONT_EXTS = new Set(['ttf', 'otf', 'woff', 'woff2']);

export const EFFECTS_INITIALIZED_MARKER = '.dramacut_effects_initialized';
export const PORTABLE_TAGS_FILENAME = '.dramacut-tags.json';

export function sectionFolderName(section: MediaLibrarySection): string {
  if (section === 'effects') return '特效素材';
  if (section === 'fonts') return '字体';
  return '剧情素材';
}

export function sectionRootTitle(section: MediaLibrarySection): string {
  if (section === 'effects') return '全部特效';
  if (section === 'fonts') return '全部字体';
  return '全部剧集';
}

export function sectionAllowedKinds(section: MediaLibrarySection): Set<MediaAssetKind> {
  if (section === 'effects') return new Set(['video', 'image', 'audio']);
  if (section === 'fonts') return new Set(['font']);
  return new Set(['video']);
}

export function assetKindFromPath(filePath: string): MediaAssetKind | null {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  if (VIDEO_EXTS.has(ext)) return 'video';
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (AUDIO_EXTS.has(ext)) return 'audio';
  if (FONT_EXTS.has(ext)) return 'font';
  return null;
}

function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

function safeRealpath(target: string): string {
  try {
    return fs.realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}

function canonicalizeExistingPrefix(target: string): string {
  const abs = path.resolve(target);
  let cur = abs;
  const tail: string[] = [];
  while (true) {
    try {
      const real = fs.realpathSync(cur);
      return tail.length > 0 ? path.join(real, ...tail.reverse()) : real;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      // Never swallow circular symlinks (ELOOP) into a fake confined path (QA-P1-10)
      if (code === 'ELOOP') {
        throw new Error('检测到循环符号链接，操作已拒绝。');
      }
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
}

export function resolveConfinedPath(
  rootDir: string,
  targetPathOrRel: string,
  options?: { allowRoot?: boolean; mustExist?: boolean }
): string {
  const raw = String(targetPathOrRel ?? '');
  if (raw.includes('\0')) {
    throw new Error('路径包含非法空字符。');
  }
  const allowRoot = Boolean(options?.allowRoot);
  const trimmed = raw.trim();
  if (!trimmed && !allowRoot) {
    throw new Error('路径不能为空。');
  }
  const canonicalRoot = canonicalizeExistingPrefix(rootDir);
  const candidate = !trimmed
    ? canonicalRoot
    : path.isAbsolute(trimmed)
      ? path.resolve(trimmed)
      : path.resolve(canonicalRoot, ...trimmed.split(/[\\/]+/).filter(Boolean));
  const canonicalTarget = canonicalizeExistingPrefix(candidate);
  const sameAsRoot =
    normalizePathForCompare(canonicalTarget) === normalizePathForCompare(canonicalRoot);
  const inside = sameAsRoot ? allowRoot : isPathUnderRoot(canonicalTarget, canonicalRoot);
  if (!inside) {
    throw new Error('目标路径超出素材库目录范围，操作已拒绝。');
  }
  if (options?.mustExist && !fs.existsSync(canonicalTarget)) {
    throw new Error('目标路径不存在。');
  }
  return canonicalTarget;
}

const WINDOWS_RESERVED_FS_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

export function isSameInode(a: string, b: string): boolean {
  try {
    const sa = fs.statSync(a);
    const sb = fs.statSync(b);
    // Reject ino === 0 (FAT32 / exFAT / SMB shares) so distinct files are never conflated (BUG-079)
    return sa.ino !== 0 && sb.ino !== 0 && sa.dev === sb.dev && sa.ino === sb.ino;
  } catch {
    return false;
  }
}

/**
 * Safely determines whether a case-only rename target in the same directory refers to
 * the exact same filesystem entry on case-insensitive volumes — including exFAT / FAT32 / SMB
 * mounts where stat.ino === 0 (QA-P1-10) without relaxing isSameInode (BUG-079).
 */
export function isCaseOnlySameEntry(oldPath: string, newPath: string): boolean {
  const absOld = path.resolve(oldPath);
  const absNew = path.resolve(newPath);
  if (absOld === absNew) return true;
  if (absOld.toLowerCase() !== absNew.toLowerCase()) return false;
  if (path.dirname(absOld).toLowerCase() !== path.dirname(absNew).toLowerCase()) return false;
  if (!fs.existsSync(absOld) || !fs.existsSync(absNew)) return false;
  if (isSameInode(absOld, absNew)) return true;
  try {
    const sa = fs.lstatSync(absOld);
    const sb = fs.lstatSync(absNew);
    if (
      sa.ino === 0 &&
      sb.ino === 0 &&
      sa.dev === sb.dev &&
      sa.isDirectory() === sb.isDirectory() &&
      sa.size === sb.size &&
      sa.mtimeMs === sb.mtimeMs
    ) {
      const parentDir = path.dirname(absOld);
      const oldBase = path.basename(absOld);
      const targetLower = oldBase.toLowerCase();
      const matches = fs.readdirSync(parentDir).filter((name) => name.toLowerCase() === targetLower);
      return matches.length === 1 && matches[0] === oldBase;
    }
  } catch {
    // ignore probe error
  }
  return false;
}

export function renameWithCaseSupport(oldPath: string, newPath: string): void {
  if (oldPath === newPath) return;
  if (isCaseOnlySameEntry(oldPath, newPath)) {
    const tempPath = path.join(
      path.dirname(oldPath),
      `.rn-${shortTmpTag()}.tmp`
    );
    renameFileWithRetrySync(oldPath, tempPath);
    try {
      renameFileWithRetrySync(tempPath, newPath);
    } catch (err) {
      try {
        renameFileWithRetrySync(tempPath, oldPath);
      } catch {
        // ignore rollback error
      }
      throw err;
    }
    return;
  }
  renameFileWithRetrySync(oldPath, newPath);
}

function moveFileSafe(src: string, dst: string): void {
  try {
    renameFileWithRetrySync(src, dst);
    return;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== 'EXDEV') throw err;
  }
  const tmp = path.join(path.dirname(dst), `.mv-${shortTmpTag()}.tmp`);
  let movedToDst = false;
  try {
    fs.copyFileSync(src, tmp);
    renameFileWithRetrySync(tmp, dst);
    movedToDst = true;
    fs.unlinkSync(src);
  } catch (err) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      // ignore cleanup error
    }
    // Roll back orphan destination copy if cross-device unlink(src) failed (QA-P2-02)
    if (movedToDst) {
      try {
        if (fs.existsSync(dst)) fs.unlinkSync(dst);
      } catch {
        // ignore rollback error
      }
    }
    throw err;
  }
}

function toPosixRelative(from: string, to: string): string {
  return path.relative(from, to).split(path.sep).join('/');
}

export function scanSectionMedia(params: {
  rootPath: string;
  section: MediaLibrarySection;
  allowedKinds: Set<MediaAssetKind>;
  includeEmptyFolders: boolean;
  rootTitle: string;
}): SectionMediaSnapshot {
  const { section, allowedKinds, includeEmptyFolders, rootTitle } = params;
  const resolvedRoot = safeRealpath(params.rootPath);
  if (!fs.existsSync(resolvedRoot) || !fs.statSync(resolvedRoot).isDirectory()) {
    return {
      section,
      rootPath: resolvedRoot,
      rootExists: false,
      folders: [{ id: `${section}::`, title: rootTitle, relativePath: '', depth: 0, count: 0 }],
      files: []
    };
  }

  const collected: LocalMediaFile[] = [];
  const folderCounts = new Map<string, number>();
  const maxFiles = 5000;
  const maxDepth = 16; // Aligned with scanEffectsFonts (CHAOS-11)
  let truncated = false;

  function walk(dirPath: string, depth: number): void {
    if (depth > maxDepth) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        if (collected.length >= maxFiles) {
          truncated = true;
          return;
        }
        const rel = toPosixRelative(resolvedRoot, fullPath);
        if (includeEmptyFolders && rel && !folderCounts.has(rel)) {
          folderCounts.set(rel, 0);
        }
        walk(fullPath, depth + 1);
      } else if (entry.isFile()) {
        const kind = assetKindFromPath(fullPath);
        if (!kind || !allowedKinds.has(kind)) continue;
        if (collected.length >= maxFiles) {
          truncated = true;
          return;
        }
        const stdPath = safeRealpath(fullPath);
        const relFile = toPosixRelative(resolvedRoot, stdPath);
        const relFolder = path.posix.dirname(relFile) === '.' ? '' : path.posix.dirname(relFile);

        let stat: fs.Stats;
        try {
          stat = fs.statSync(stdPath);
        } catch {
          continue;
        }

        // Accumulate into every ancestor directory
        if (relFolder) {
          const parts = relFolder.split('/').filter(Boolean);
          let acc = '';
          for (const part of parts) {
            acc = acc ? `${acc}/${part}` : part;
            folderCounts.set(acc, (folderCounts.get(acc) ?? 0) + 1);
          }
        }

        const folderLabel = relFolder ? path.posix.basename(relFolder) : rootTitle;
        collected.push({
          id: stdPath,
          path: stdPath,
          fileName: entry.name,
          fileExtension: path.extname(entry.name).slice(1).toLowerCase(),
          kind,
          folderRelativePath: relFolder,
          folderLabel,
          fileSizeBytes: stat.size,
          modifiedAt: stat.mtimeMs
        });
      }
    }
  }

  walk(resolvedRoot, 0);

  collected.sort((a, b) => {
    const fc = naturalCompare(a.folderRelativePath, b.folderRelativePath);
    if (fc !== 0) return fc;
    return naturalCompare(a.fileName, b.fileName);
  });

  const sortedRelFolders = Array.from(folderCounts.keys()).sort((a, b) => {
    const pa = a.split('/');
    const pb = b.split('/');
    const minLen = Math.min(pa.length, pb.length);
    for (let i = 0; i < minLen; i++) {
      const c = naturalCompare(pa[i], pb[i]);
      if (c !== 0) return c;
    }
    return pa.length - pb.length;
  });

  const folders: LocalMediaFolder[] = [
    {
      id: `${section}::`,
      title: rootTitle,
      relativePath: '',
      depth: 0,
      count: collected.length
    },
    ...sortedRelFolders.map((rel) => {
      const parts = rel.split('/').filter(Boolean);
      return {
        id: `${section}::${rel}`,
        title: parts[parts.length - 1] ?? rel,
        relativePath: rel,
        depth: parts.length,
        count: folderCounts.get(rel) ?? 0
      };
    })
  ];

  return {
    section,
    rootPath: resolvedRoot,
    rootExists: true,
    folders,
    files: collected,
    ...(truncated ? { truncated: true } : {})
  };
}

export function scanUnifiedMediaLibrary(rootPath: string): UnifiedMediaLibrarySnapshot {
  const stdRoot = safeRealpath(rootPath);
  const rootExists = fs.existsSync(stdRoot) && fs.statSync(stdRoot).isDirectory();
  const effects = scanSectionMedia({
    rootPath: path.join(stdRoot, sectionFolderName('effects')),
    section: 'effects',
    allowedKinds: sectionAllowedKinds('effects'),
    includeEmptyFolders: true,
    rootTitle: sectionRootTitle('effects')
  });
  const drama = scanSectionMedia({
    rootPath: path.join(stdRoot, sectionFolderName('drama')),
    section: 'drama',
    allowedKinds: sectionAllowedKinds('drama'),
    includeEmptyFolders: true,
    rootTitle: sectionRootTitle('drama')
  });
  const fonts = scanSectionMedia({
    rootPath: path.join(stdRoot, sectionFolderName('fonts')),
    section: 'fonts',
    allowedKinds: sectionAllowedKinds('fonts'),
    includeEmptyFolders: true,
    rootTitle: sectionRootTitle('fonts')
  });
  // Derive allVideosForStitch from already-scanned sections in memory instead of re-walking the entire root tree (BUG-048)
  const combinedVideos: LocalMediaFile[] = [];
  const folderCounts = new Map<string, number>();
  const addVideoEntry = (f: LocalMediaFile, sectionPrefix: string) => {
    const relFolder = f.folderRelativePath
      ? `${sectionPrefix}/${f.folderRelativePath}`
      : sectionPrefix;
    const folderLabel = f.folderRelativePath ? f.folderLabel : sectionPrefix;
    combinedVideos.push({
      ...f,
      folderRelativePath: relFolder,
      folderLabel
    });
    const parts = relFolder.split('/').filter(Boolean);
    let acc = '';
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      folderCounts.set(acc, (folderCounts.get(acc) ?? 0) + 1);
    }
  };
  for (const f of drama.files) {
    if (f.kind === 'video') addVideoEntry(f, sectionFolderName('drama'));
  }
  for (const f of effects.files) {
    if (f.kind === 'video') addVideoEntry(f, sectionFolderName('effects'));
  }
  combinedVideos.sort((a, b) => {
    const fc = naturalCompare(a.folderRelativePath, b.folderRelativePath);
    if (fc !== 0) return fc;
    return naturalCompare(a.fileName, b.fileName);
  });
  const sortedRelFolders = Array.from(folderCounts.keys()).sort((a, b) => {
    const pa = a.split('/');
    const pb = b.split('/');
    const minLen = Math.min(pa.length, pb.length);
    for (let i = 0; i < minLen; i++) {
      const c = naturalCompare(pa[i], pb[i]);
      if (c !== 0) return c;
    }
    return pa.length - pb.length;
  });
  const stitchFolders: LocalMediaFolder[] = [
    {
      id: 'drama::',
      title: '全部视频',
      relativePath: '',
      depth: 0,
      count: combinedVideos.length
    },
    ...sortedRelFolders.map((rel) => {
      const parts = rel.split('/').filter(Boolean);
      return {
        id: `drama::${rel}`,
        title: parts[parts.length - 1] ?? rel,
        relativePath: rel,
        depth: parts.length,
        count: folderCounts.get(rel) ?? 0
      };
    })
  ];
  const allVideosForStitch: SectionMediaSnapshot = {
    section: 'drama',
    rootPath: stdRoot,
    rootExists,
    folders: stitchFolders,
    files: combinedVideos
  };
  return { rootPath: stdRoot, rootExists, effects, drama, fonts, allVideosForStitch };
}

/**
 * Non-blocking async scanner for a single Media Library section using `fs.promises`
 * with periodic event-loop yields so large 3,000–5,000 file libraries never freeze main (BUG-048).
 */
export async function scanSectionMediaAsync(params: {
  rootPath: string;
  section: MediaLibrarySection;
  allowedKinds: Set<MediaAssetKind>;
  includeEmptyFolders: boolean;
  rootTitle: string;
}): Promise<SectionMediaSnapshot> {
  const { section, allowedKinds, includeEmptyFolders, rootTitle } = params;
  let resolvedRoot = path.resolve(params.rootPath);
  try {
    resolvedRoot = await fs.promises.realpath(resolvedRoot);
  } catch {
    // keep resolved path
  }
  try {
    const st = await fs.promises.stat(resolvedRoot);
    if (!st.isDirectory()) throw new Error('not-dir');
  } catch {
    return {
      section,
      rootPath: resolvedRoot,
      rootExists: false,
      folders: [{ id: `${section}::`, title: rootTitle, relativePath: '', depth: 0, count: 0 }],
      files: []
    };
  }

  const collected: LocalMediaFile[] = [];
  const folderCounts = new Map<string, number>();
  const maxFiles = 5000;
  const maxDepth = 16; // Aligned with scanEffectsFonts (CHAOS-11)
  let truncated = false;
  let opsSinceYield = 0;
  const maybeYield = async () => {
    opsSinceYield += 1;
    if (opsSinceYield >= 48) {
      opsSinceYield = 0;
      await new Promise<void>((r) => setImmediate(r));
    }
  };

  async function walk(dirPath: string, depth: number): Promise<void> {
    if (depth > maxDepth) return;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
    } catch {
      return;
    }
    await maybeYield();

    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        if (collected.length >= maxFiles) {
          truncated = true;
          return;
        }
        const rel = toPosixRelative(resolvedRoot, fullPath);
        if (includeEmptyFolders && rel && !folderCounts.has(rel)) {
          folderCounts.set(rel, 0);
        }
        await walk(fullPath, depth + 1);
      } else if (entry.isFile()) {
        const kind = assetKindFromPath(fullPath);
        if (!kind || !allowedKinds.has(kind)) continue;
        if (collected.length >= maxFiles) {
          truncated = true;
          return;
        }
        let stdPath = path.resolve(fullPath);
        try {
          stdPath = await fs.promises.realpath(stdPath);
        } catch {
          // keep resolved
        }
        const relFile = toPosixRelative(resolvedRoot, stdPath);
        const relFolder = path.posix.dirname(relFile) === '.' ? '' : path.posix.dirname(relFile);

        let stat: fs.Stats;
        try {
          stat = await fs.promises.stat(stdPath);
        } catch {
          continue;
        }
        await maybeYield();

        if (relFolder) {
          const parts = relFolder.split('/').filter(Boolean);
          let acc = '';
          for (const part of parts) {
            acc = acc ? `${acc}/${part}` : part;
            folderCounts.set(acc, (folderCounts.get(acc) ?? 0) + 1);
          }
        }

        const folderLabel = relFolder ? path.posix.basename(relFolder) : rootTitle;
        collected.push({
          id: stdPath,
          path: stdPath,
          fileName: entry.name,
          fileExtension: path.extname(entry.name).slice(1).toLowerCase(),
          kind,
          folderRelativePath: relFolder,
          folderLabel,
          fileSizeBytes: stat.size,
          modifiedAt: stat.mtimeMs
        });
      }
    }
  }

  await walk(resolvedRoot, 0);

  collected.sort((a, b) => {
    const fc = naturalCompare(a.folderRelativePath, b.folderRelativePath);
    if (fc !== 0) return fc;
    return naturalCompare(a.fileName, b.fileName);
  });

  const sortedRelFolders = Array.from(folderCounts.keys()).sort((a, b) => {
    const pa = a.split('/');
    const pb = b.split('/');
    const minLen = Math.min(pa.length, pb.length);
    for (let i = 0; i < minLen; i++) {
      const c = naturalCompare(pa[i], pb[i]);
      if (c !== 0) return c;
    }
    return pa.length - pb.length;
  });

  const folders: LocalMediaFolder[] = [
    {
      id: `${section}::`,
      title: rootTitle,
      relativePath: '',
      depth: 0,
      count: collected.length
    },
    ...sortedRelFolders.map((rel) => {
      const parts = rel.split('/').filter(Boolean);
      return {
        id: `${section}::${rel}`,
        title: parts[parts.length - 1] ?? rel,
        relativePath: rel,
        depth: parts.length,
        count: folderCounts.get(rel) ?? 0
      };
    })
  ];

  return {
    section,
    rootPath: resolvedRoot,
    rootExists: true,
    folders,
    files: collected,
    ...(truncated ? { truncated: true } : {})
  };
}

export async function scanUnifiedMediaLibraryAsync(
  rootPath: string
): Promise<UnifiedMediaLibrarySnapshot> {
  let stdRoot = path.resolve(rootPath);
  try {
    stdRoot = await fs.promises.realpath(stdRoot);
  } catch {
    // keep resolved
  }
  let rootExists = false;
  try {
    rootExists = (await fs.promises.stat(stdRoot)).isDirectory();
  } catch {
    rootExists = false;
  }
  const [effects, drama, fonts] = await Promise.all([
    scanSectionMediaAsync({
      rootPath: path.join(stdRoot, sectionFolderName('effects')),
      section: 'effects',
      allowedKinds: sectionAllowedKinds('effects'),
      includeEmptyFolders: true,
      rootTitle: sectionRootTitle('effects')
    }),
    scanSectionMediaAsync({
      rootPath: path.join(stdRoot, sectionFolderName('drama')),
      section: 'drama',
      allowedKinds: sectionAllowedKinds('drama'),
      includeEmptyFolders: true,
      rootTitle: sectionRootTitle('drama')
    }),
    scanSectionMediaAsync({
      rootPath: path.join(stdRoot, sectionFolderName('fonts')),
      section: 'fonts',
      allowedKinds: sectionAllowedKinds('fonts'),
      includeEmptyFolders: true,
      rootTitle: sectionRootTitle('fonts')
    })
  ]);

  const combinedVideos: LocalMediaFile[] = [];
  const folderCounts = new Map<string, number>();
  const addVideoEntry = (f: LocalMediaFile, sectionPrefix: string) => {
    const relFolder = f.folderRelativePath
      ? `${sectionPrefix}/${f.folderRelativePath}`
      : sectionPrefix;
    const folderLabel = f.folderRelativePath ? f.folderLabel : sectionPrefix;
    combinedVideos.push({
      ...f,
      folderRelativePath: relFolder,
      folderLabel
    });
    const parts = relFolder.split('/').filter(Boolean);
    let acc = '';
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      folderCounts.set(acc, (folderCounts.get(acc) ?? 0) + 1);
    }
  };
  for (const f of drama.files) {
    if (f.kind === 'video') addVideoEntry(f, sectionFolderName('drama'));
  }
  for (const f of effects.files) {
    if (f.kind === 'video') addVideoEntry(f, sectionFolderName('effects'));
  }
  combinedVideos.sort((a, b) => {
    const fc = naturalCompare(a.folderRelativePath, b.folderRelativePath);
    if (fc !== 0) return fc;
    return naturalCompare(a.fileName, b.fileName);
  });
  const sortedRelFolders = Array.from(folderCounts.keys()).sort((a, b) => {
    const pa = a.split('/');
    const pb = b.split('/');
    const minLen = Math.min(pa.length, pb.length);
    for (let i = 0; i < minLen; i++) {
      const c = naturalCompare(pa[i], pb[i]);
      if (c !== 0) return c;
    }
    return pa.length - pb.length;
  });
  const stitchFolders: LocalMediaFolder[] = [
    {
      id: 'drama::',
      title: '全部视频',
      relativePath: '',
      depth: 0,
      count: combinedVideos.length
    },
    ...sortedRelFolders.map((rel) => {
      const parts = rel.split('/').filter(Boolean);
      return {
        id: `drama::${rel}`,
        title: parts[parts.length - 1] ?? rel,
        relativePath: rel,
        depth: parts.length,
        count: folderCounts.get(rel) ?? 0
      };
    })
  ];
  const allVideosForStitch: SectionMediaSnapshot = {
    section: 'drama',
    rootPath: stdRoot,
    rootExists,
    folders: stitchFolders,
    files: combinedVideos
  };
  return { rootPath: stdRoot, rootExists, effects, drama, fonts, allVideosForStitch };
}

interface PresetInitManifest {
  version: number;
  syncedFiles: string[];
  updatedAt: number;
}

function readPresetInitManifest(markerPath: string): {
  exists: boolean;
  isStructured: boolean;
  syncedFiles: Set<string>;
} {
  if (!fs.existsSync(markerPath)) {
    return { exists: false, isStructured: false, syncedFiles: new Set() };
  }
  try {
    const raw = fs.readFileSync(markerPath, 'utf8').replace(/^\uFEFF/, '').trim();
    if (raw.startsWith('{')) {
      const parsed = JSON.parse(raw) as Partial<PresetInitManifest>;
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.syncedFiles)) {
        const set = new Set<string>();
        for (const item of parsed.syncedFiles) {
          if (typeof item === 'string' && item.trim()) set.add(item.trim());
        }
        return { exists: true, isStructured: true, syncedFiles: set };
      }
    }
  } catch {
    // Legacy plain-text marker ("initialized\n") or unreadable marker -> upgrade smoothly
  }
  return { exists: true, isStructured: false, syncedFiles: new Set() };
}

function collectBundledPresetEntries(
  srcDir: string,
  sectionKey: string,
  allowedKinds: Set<MediaAssetKind>,
  relPrefix = ''
): Array<{ key: string; src: string; relPath: string }> {
  if (!fs.existsSync(srcDir) || !fs.statSync(srcDir).isDirectory()) return [];
  const results: Array<{ key: string; src: string; relPath: string }> = [];
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const lower = entry.name.toLowerCase();
    if (lower.endsWith('.txt') || lower.endsWith('.md')) continue;
    const src = path.join(srcDir, entry.name);
    const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      results.push(...collectBundledPresetEntries(src, sectionKey, allowedKinds, relPath));
    } else if (entry.isFile()) {
      const kind = assetKindFromPath(src);
      if (kind && allowedKinds.has(kind)) {
        results.push({ key: `${sectionKey}/${relPath}`, src, relPath });
      }
    }
  }
  return results;
}

function writePresetInitManifest(markerPath: string, effectsDir: string, syncedFiles: Set<string>): void {
  const payload: PresetInitManifest = {
    version: 2,
    syncedFiles: Array.from(syncedFiles).sort(),
    updatedAt: Date.now()
  };
  const tmp = path.join(effectsDir, `.mk-${shortTmpTag()}.tmp`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    renameFileWithRetrySync(tmp, markerPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

export function ensureStandardMediaLibraryStructure(
  rootPath: string,
  options?: { bundledPresetsRootOverride?: string | null }
): { copiedCount: number; upgradedManifest: boolean } {
  const stdRoot = path.resolve(rootPath);
  const dramaDir = path.join(stdRoot, sectionFolderName('drama'));
  const effectsDir = path.join(stdRoot, sectionFolderName('effects'));
  const fontsDir = path.join(stdRoot, '字体');
  fs.mkdirSync(dramaDir, { recursive: true });
  fs.mkdirSync(effectsDir, { recursive: true });
  fs.mkdirSync(fontsDir, { recursive: true });

  const marker = path.join(effectsDir, EFFECTS_INITIALIZED_MARKER);
  const manifest = readPresetInitManifest(marker);

  if (!manifest.exists) {
    for (const cat of DEFAULT_EFFECTS_CATEGORIES) {
      fs.mkdirSync(path.join(effectsDir, cat), { recursive: true });
    }
  }

  const bundledRoot =
    options?.bundledPresetsRootOverride !== undefined
      ? options.bundledPresetsRootOverride
      : resolveBundledPresetsRoot();

  const sections: Array<{
    sectionKey: string;
    srcDir: string;
    dstDir: string;
    allowedKinds: Set<MediaAssetKind>;
  }> = bundledRoot
    ? [
        {
          sectionKey: '特效素材',
          srcDir: path.join(bundledRoot, '特效素材'),
          dstDir: effectsDir,
          allowedKinds: sectionAllowedKinds('effects')
        },
        {
          sectionKey: '剧情素材',
          srcDir: path.join(bundledRoot, '剧情素材'),
          dstDir: dramaDir,
          allowedKinds: sectionAllowedKinds('drama')
        },
        {
          sectionKey: '字体',
          srcDir: path.join(bundledRoot, '字体'),
          dstDir: fontsDir,
          allowedKinds: sectionAllowedKinds('fonts')
        }
      ]
    : [];

  const allEntries: Array<{ key: string; src: string; dst: string }> = [];
  for (const sec of sections) {
    const items = collectBundledPresetEntries(sec.srcDir, sec.sectionKey, sec.allowedKinds);
    for (const item of items) {
      allEntries.push({
        key: item.key,
        src: item.src,
        dst: path.join(sec.dstDir, ...item.relPath.split('/'))
      });
    }
  }

  const pendingEntries = allEntries.filter((e) => !manifest.syncedFiles.has(e.key));
  // Fast exit when manifest v2 is already up-to-date and no new bundled presets exist (DESK-016)
  if (manifest.exists && manifest.isStructured && pendingEntries.length === 0) {
    return { copiedCount: 0, upgradedManifest: false };
  }

  let copiedCount = 0;
  let failedCopies = 0;
  const nextSynced = new Set(manifest.syncedFiles);

  for (const entry of pendingEntries) {
    if (fs.existsSync(entry.dst)) {
      // Never overwrite user's existing file; mark as synced
      nextSynced.add(entry.key);
      continue;
    }
    const dstDir = path.dirname(entry.dst);
    const tmp = path.join(dstDir, `.pr-${shortTmpTag()}.tmp`);
    try {
      fs.mkdirSync(dstDir, { recursive: true });
      fs.copyFileSync(entry.src, tmp);
      renameFileWithRetrySync(tmp, entry.dst);
      nextSynced.add(entry.key);
      copiedCount += 1;
    } catch {
      failedCopies += 1;
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // ignore cleanup error
      }
    }
  }

  // Persist all successfully synced entries even when some failed, so succeeded presets never resurrect
  // if deleted by the user while failed ones remain eligible to retry next launch (BUG-079 / QA-P2-02)
  if (failedCopies === 0 || copiedCount > 0 || nextSynced.size > manifest.syncedFiles.size) {
    writePresetInitManifest(marker, effectsDir, nextSynced);
    return {
      copiedCount,
      upgradedManifest: failedCopies === 0 && (!manifest.isStructured || pendingEntries.length > 0)
    };
  }
  return { copiedCount, upgradedManifest: false };
}

// ============================================================================
// Category CRUD, Ingest & Trash
// ============================================================================

export function validateFolderName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('分类名称不能为空。');
  if (trimmed.startsWith('.')) throw new Error('分类名称不能以「.」开头。');
  if (trimmed === '.' || trimmed === '..') throw new Error('分类名称无效。');
  if (/[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new Error('分类名称不能包含控制字符。');
  }
  if (/[. ]$/.test(trimmed)) {
    throw new Error('分类名称不能以点号或空格结尾。');
  }
  if (Array.from(trimmed).length > 80 || Buffer.byteLength(trimmed, 'utf8') > 200) {
    throw new Error('分类名称过长，请控制在 80 个字符（200 字节）以内。');
  }
  for (const bad of ['/', '\\', ':', '*', '?', '"', '<', '>', '|']) {
    if (trimmed.includes(bad)) {
      throw new Error('分类名称不能包含斜杠或特殊非法字符。');
    }
  }
  if (WINDOWS_RESERVED_FS_NAME_RE.test(trimmed)) {
    throw new Error(`分类名称「${trimmed}」为系统保留名称，请换一个名称。`);
  }
  return trimmed;
}

export function createCategory(
  rootPath: string,
  section: MediaLibrarySection,
  name: string,
  parentRelPath: string
): string {
  const cleanName = validateFolderName(name);
  const secRoot = path.join(path.resolve(rootPath), sectionFolderName(section));
  fs.mkdirSync(secRoot, { recursive: true });
  const parentDir = resolveConfinedPath(secRoot, parentRelPath, { allowRoot: true });
  const targetDir = resolveConfinedPath(secRoot, path.join(parentDir, cleanName));
  if (fs.existsSync(targetDir)) {
    throw new Error(`分类「${cleanName}」已存在。`);
  }
  try {
    fs.mkdirSync(targetDir, { recursive: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENAMETOOLONG') {
      throw new Error('分类路径过长，请缩短分类名称后重试。');
    }
    if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
      throw new Error('素材库目录无写入权限，请检查文件夹权限设置。');
    }
    throw new Error(`创建分类「${cleanName}」失败，请检查目标目录状态。`);
  }
  const normParent = toPosixRelative(safeRealpath(secRoot), safeRealpath(parentDir));
  return normParent ? `${normParent}/${cleanName}` : cleanName;
}

export function assertManagedCategoryDirectory(secRoot: string, relPath: string): string {
  const rawSegs = String(relPath ?? '')
    .split(/[\\/]+/)
    .filter(Boolean);
  if (rawSegs.length === 0 || rawSegs.some((seg) => isHiddenOrMetadataEntryName(seg))) {
    throw new Error('不允许操作隐藏文件或应用内部元数据。');
  }
  const canonicalSecRoot = canonicalizeExistingPrefix(secRoot);
  const unresolvedCandidate = path.resolve(canonicalSecRoot, ...rawSegs);
  if (isSymlinkPath(unresolvedCandidate)) {
    throw new Error('出于安全限制，不允许直接操作符号链接目录。');
  }
  const targetDir = resolveConfinedPath(secRoot, relPath, { allowRoot: false, mustExist: true });
  const lst = fs.lstatSync(targetDir);
  if (!lst.isDirectory() || lst.isSymbolicLink()) {
    throw new Error('目标不是有效的分类目录，操作已拒绝。');
  }
  const normRel = toPosixRelative(canonicalSecRoot, targetDir);
  if (!normRel || normRel.split('/').some((seg) => isHiddenOrMetadataEntryName(seg))) {
    throw new Error('不允许操作隐藏文件或应用内部元数据。');
  }
  return targetDir;
}

export function renameCategory(
  rootPath: string,
  section: MediaLibrarySection,
  relPath: string,
  newName: string
): { renamedRelPath: string; move: [string, string] } {
  if (!relPath) throw new Error('根目录不可重命名。');
  const cleanName = validateFolderName(newName);
  const secRoot = safeRealpath(path.join(path.resolve(rootPath), sectionFolderName(section)));
  const oldDir = assertManagedCategoryDirectory(secRoot, relPath);
  const newDir = resolveConfinedPath(secRoot, path.join(path.dirname(oldDir), cleanName));
  if (oldDir === newDir) {
    return { renamedRelPath: toPosixRelative(secRoot, oldDir), move: [oldDir, newDir] };
  }
  if (fs.existsSync(newDir) && !isCaseOnlySameEntry(oldDir, newDir)) {
    throw new Error(`同级目录下已存在「${cleanName}」。`);
  }
  renameWithCaseSupport(oldDir, newDir);
  const stdNew = safeRealpath(newDir);
  const renamedRelPath = toPosixRelative(secRoot, stdNew);
  return { renamedRelPath, move: [oldDir, stdNew] };
}

export async function moveToTrashOrDelete(targetPath: string): Promise<void> {
  const el = getElectronModule();
  if (el?.shell?.trashItem) {
    await el.shell.trashItem(targetPath);
    return;
  }
  fs.rmSync(targetPath, { recursive: true, force: true });
}

function shortTmpTag(): string {
  return crypto.randomBytes(6).toString('hex');
}

function truncateUtf8ByCodepoints(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  let out = '';
  let used = 0;
  for (const ch of Array.from(text)) {
    const b = Buffer.byteLength(ch, 'utf8');
    if (used + b > maxBytes) break;
    out += ch;
    used += b;
  }
  return out;
}

export function uniqueDestinationPath(dir: string, fileName: string): string {
  const ext = path.extname(fileName);
  const rawStem = ext ? fileName.slice(0, -ext.length) : fileName;
  const extBytes = Buffer.byteLength(ext, 'utf8');
  // Keep filename <= 220 UTF-8 bytes (and compact on Windows MAX_PATH) so collisions & .tmp never hit ENAMETOOLONG (QA-P3-06)
  const suffixReserveBytes = 12;
  let maxStemBytes = Math.max(8, 220 - extBytes - suffixReserveBytes);
  if (process.platform === 'win32') {
    const winRemaining = Math.max(8, 248 - dir.length - 1 - ext.length - suffixReserveBytes);
    maxStemBytes = Math.min(maxStemBytes, winRemaining);
  }
  const stem = truncateUtf8ByCodepoints(rawStem, maxStemBytes).trim() || 'file';
  let candidate = path.join(dir, `${stem}${ext}`);
  let idx = 2;
  while (fs.existsSync(candidate)) {
    const idxTag = ` ${idx}`;
    const trimmedStem =
      truncateUtf8ByCodepoints(stem, Math.max(4, maxStemBytes - Buffer.byteLength(idxTag, 'utf8'))).trim() ||
      'file';
    candidate = path.join(dir, `${trimmedStem}${idxTag}${ext}`);
    idx += 1;
  }
  return candidate;
}

function sha256FileChunked(filePath: string): string {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const chunk = Buffer.allocUnsafe(64 * 1024);
    let n = 0;
    while ((n = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) {
      h.update(n === chunk.length ? chunk : chunk.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return h.digest('hex');
}

export function ingestExternalPaths(params: {
  sourcePaths: string[];
  rootPath: string;
  section: MediaLibrarySection;
  targetRelPath: string;
  operation?: MediaImportFileOperation;
}): { importedCount: number; skippedCount: number; moves: Array<[string, string]> } {
  const { sourcePaths, rootPath, section, targetRelPath } = params;
  const operation: MediaImportFileOperation = params.operation ?? '复制（保留原件）';
  const secRoot = path.join(path.resolve(rootPath), sectionFolderName(section));
  fs.mkdirSync(secRoot, { recursive: true });
  const targetDir = resolveConfinedPath(secRoot, targetRelPath, { allowRoot: true });
  try {
    fs.mkdirSync(targetDir, { recursive: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENAMETOOLONG') {
      throw new Error('目标目录路径过长，请缩短目录名称后重试。');
    }
    if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
      throw new Error('素材库目录无写入权限，请检查文件夹权限设置。');
    }
    throw new Error('无法准备素材库目标目录，请检查目录状态。');
  }

  const allowed = sectionAllowedKinds(section);
  const moves: Array<[string, string]> = [];
  let importedCount = 0;
  let skippedCount = 0;

  function placeSingleFile(srcFile: string, destDir: string): void {
    const stdSrc = safeRealpath(srcFile);
    if (
      fs.existsSync(destDir) &&
      normalizePathForCompare(safeRealpath(path.dirname(stdSrc))) ===
        normalizePathForCompare(safeRealpath(destDir))
    ) {
      skippedCount += 1;
      return;
    }
    const kind = assetKindFromPath(stdSrc);
    if (!kind || !allowed.has(kind)) {
      skippedCount += 1;
      return;
    }
    // Reject 0-byte files and forged image/font binaries before ingesting into the media library (BUG-012)
    let stSrc: fs.Stats;
    try {
      stSrc = fs.statSync(stdSrc);
    } catch {
      skippedCount += 1;
      return;
    }
    if (stSrc.size <= 0) {
      skippedCount += 1;
      return;
    }
    if (kind === 'image' && !validateImageMagicBytes(stdSrc).valid) {
      skippedCount += 1;
      return;
    }
    if (kind === 'video' && !validateVideoMagicBytes(stdSrc).valid) {
      skippedCount += 1;
      return;
    }
    if (kind === 'audio' && !validateAudioMagicBytes(stdSrc).valid) {
      skippedCount += 1;
      return;
    }
    if (kind === 'font' && (stSrc.size > 100 * 1024 * 1024 || !validateFontMagicBytes(stdSrc).valid)) {
      skippedCount += 1;
      return;
    }
    // Create destination directory lazily ONLY once a valid media file is ready to be placed (CHAOS-11)
    fs.mkdirSync(destDir, { recursive: true });
    const stdDestDir = safeRealpath(destDir);
    if (safeRealpath(path.dirname(stdSrc)) === stdDestDir) {
      skippedCount += 1;
      return;
    }
    const rawBaseName = path.basename(stdSrc);
    const baseName = rawBaseName.startsWith('.')
      ? rawBaseName.replace(/^\.+/, '') || `media.${kind}`
      : rawBaseName;
    if (section === 'fonts') {
      const sameNameDest = path.join(stdDestDir, baseName);
      if (fs.existsSync(sameNameDest)) {
        try {
          const stDst = fs.statSync(sameNameDest);
          if (stSrc.size === stDst.size) {
            const hSrc = sha256FileChunked(stdSrc);
            const hDst = sha256FileChunked(sameNameDest);
            if (hSrc === hDst) {
              skippedCount += 1;
              return;
            }
          }
        } catch {
          // fall through to uniqueDestinationPath
        }
      }
    }
    const dest = uniqueDestinationPath(stdDestDir, baseName);
    if (operation === '移动（省空间）') {
      moveFileSafe(stdSrc, dest);
      moves.push([stdSrc, safeRealpath(dest)]);
    } else {
      const tmp = path.join(stdDestDir, `.cp-${shortTmpTag()}.tmp`);
      try {
        fs.copyFileSync(stdSrc, tmp);
        renameFileWithRetrySync(tmp, dest);
      } catch (err) {
        try {
          if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
        } catch {
          // ignore
        }
        throw err;
      }
    }
    importedCount += 1;
  }

  const MAX_INGEST_DEPTH = 16;
  function walkDir(srcDir: string, destDir: string, depth: number): void {
    if (depth > MAX_INGEST_DEPTH) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(srcDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      if (entry.isSymbolicLink()) continue;
      const s = path.join(srcDir, entry.name);
      if (entry.isDirectory()) {
        walkDir(s, path.join(destDir, entry.name), depth + 1);
      } else if (entry.isFile()) {
        placeSingleFile(s, destDir);
      }
    }
  }

  for (const p of sourcePaths) {
    let st: fs.Stats;
    try {
      st = fs.statSync(p);
    } catch {
      skippedCount += 1;
      continue;
    }
    if (st.isDirectory()) {
      const realSrc = safeRealpath(p);
      const realTargetDir = safeRealpath(targetDir);
      // Strip leading dots from imported folder name so imported assets are never hidden from scanner (CHAOS-11)
      const rawFolderName = path.basename(p);
      const safeFolderName = rawFolderName.startsWith('.')
        ? rawFolderName.replace(/^\.+/, '').trim() || '导入素材'
        : rawFolderName;
      const destSub = path.join(realTargetDir, safeFolderName);
      const targetIsInsideSrc = isPathUnderRoot(realTargetDir, realSrc);
      if (
        normalizePathForCompare(realSrc) === normalizePathForCompare(safeRealpath(destSub)) ||
        targetIsInsideSrc
      ) {
        skippedCount += 1;
        continue;
      }
      walkDir(realSrc, destSub, 0);
    } else if (st.isFile()) {
      placeSingleFile(p, targetDir);
    }
  }

  return { importedCount, skippedCount, moves };
}

function assertManagedSectionMediaFile(rootPath: string, rawPath: string): string {
  if (isSymlinkPath(rawPath)) {
    throw new Error('出于安全限制，不允许操作符号链接文件。');
  }
  const stdRoot = safeRealpath(rootPath);
  const stdSrc = resolveConfinedPath(stdRoot, rawPath, { allowRoot: false, mustExist: true });
  const stat = fs.statSync(stdSrc);
  if (!stat.isFile()) {
    throw new Error('目标路径不是有效的媒体文件。');
  }
  if (isHiddenOrMetadataEntryName(path.basename(stdSrc))) {
    throw new Error('出于安全限制，不允许移动或重命名应用内部元数据或隐藏文件。');
  }
  const sectionDirs = (['drama', 'effects', 'fonts'] as MediaLibrarySection[]).map((sec) =>
    safeRealpath(path.join(stdRoot, sectionFolderName(sec)))
  );
  const inManagedSection = sectionDirs.some(
    (secDir) => stdSrc !== secDir && isPathUnderRoot(stdSrc, secDir)
  );
  if (!inManagedSection) {
    throw new Error('仅允许操作素材库分区（剧情素材 / 特效素材 / 字体）内的媒体文件。');
  }
  if (!assetKindFromPath(stdSrc)) {
    throw new Error('仅允许操作受支持的媒体或字体文件。');
  }
  return stdSrc;
}

export function moveFilesInMediaLibrary(params: {
  filePaths: string[];
  rootPath: string;
  section: MediaLibrarySection;
  targetRelPath: string;
  onMoveCommitted?: (move: [string, string]) => void;
}): Array<[string, string]> {
  const stdRoot = safeRealpath(params.rootPath);
  const secRoot = path.join(stdRoot, sectionFolderName(params.section));
  fs.mkdirSync(secRoot, { recursive: true });
  const destDir = resolveConfinedPath(secRoot, params.targetRelPath, { allowRoot: true });
  fs.mkdirSync(destDir, { recursive: true });
  const stdDestDir = safeRealpath(destDir);

  // Phase 1: Validate every file (including target section allowed media kinds) before mutating disk (CHAOS-07 / QA-P2-02)
  const allowedTargetKinds = sectionAllowedKinds(params.section);
  const validatedSources: string[] = [];
  for (const src of params.filePaths) {
    if (!fs.existsSync(src)) continue;
    const stdSrc = assertManagedSectionMediaFile(stdRoot, src);
    const kind = assetKindFromPath(stdSrc);
    if (!kind || !allowedTargetKinds.has(kind)) {
      throw new Error(
        `文件「${path.basename(stdSrc)}」的类型与目标分区「${sectionFolderName(params.section)}」不匹配，无法跨区移动。`
      );
    }
    if (normalizePathForCompare(safeRealpath(path.dirname(stdSrc))) === normalizePathForCompare(stdDestDir)) continue;
    validatedSources.push(stdSrc);
  }

  // Phase 2: Execute filesystem moves and report every committed move immediately
  const moves: Array<[string, string]> = [];
  for (const stdSrc of validatedSources) {
    if (!fs.existsSync(stdSrc)) continue;
    const dst = uniqueDestinationPath(stdDestDir, path.basename(stdSrc));
    moveFileSafe(stdSrc, dst);
    const pair: [string, string] = [stdSrc, safeRealpath(dst)];
    moves.push(pair);
    params.onMoveCommitted?.(pair);
  }
  return moves;
}

export function renameMediaLibraryFile(
  filePath: string,
  rawNewName: string,
  mediaLibraryRoot?: string
): { move: [string, string]; newPath: string; newFileName: string } {
  if (!fs.existsSync(filePath)) {
    throw new Error('目标素材文件不存在。');
  }
  const stdSrc = mediaLibraryRoot
    ? assertManagedSectionMediaFile(mediaLibraryRoot, filePath)
    : (() => {
        if (isSymlinkPath(filePath)) {
          throw new Error('出于安全限制，不允许重命名符号链接文件。');
        }
        const resolved = safeRealpath(filePath);
        if (isHiddenOrMetadataEntryName(path.basename(resolved))) {
          throw new Error('出于安全限制，不允许重命名应用内部元数据或隐藏文件。');
        }
        if (!assetKindFromPath(resolved)) {
          throw new Error('仅允许重命名受支持的媒体或字体文件。');
        }
        return resolved;
      })();
  const oldExt = path.extname(stdSrc);
  const trimmed = rawNewName.trim();
  if (!trimmed) throw new Error('文件名不能为空。');
  if (trimmed.startsWith('.')) throw new Error('文件名不能以「.」开头。');
  if (trimmed === '.' || trimmed === '..') throw new Error('文件名无效。');
  if (/[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new Error('文件名不能包含控制字符。');
  }
  if (/[. ]$/.test(trimmed)) {
    throw new Error('文件名不能以点号或空格结尾。');
  }
  if (Array.from(trimmed).length > 100) {
    throw new Error('文件名过长，请控制在 100 个字符以内。');
  }
  for (const bad of ['/', '\\', ':', '*', '?', '"', '<', '>', '|']) {
    if (trimmed.includes(bad)) {
      throw new Error('文件名不能包含斜杠或特殊非法字符。');
    }
  }
  if (WINDOWS_RESERVED_FS_NAME_RE.test(trimmed)) {
    throw new Error(`文件名「${trimmed}」为系统保留名称，请换一个名称。`);
  }

  // Keep original extension automatically if user omits it
  const hasMatchingExt =
    oldExt && trimmed.toLowerCase().endsWith(oldExt.toLowerCase()) && trimmed.length > oldExt.length;
  const finalFileName = hasMatchingExt ? trimmed : `${trimmed}${oldExt}`;
  if (Buffer.byteLength(finalFileName, 'utf8') > 200) {
    throw new Error('文件名 UTF-8 字节长度超出跨平台安全上限（最多 200 字节），请适当缩短。');
  }
  const dir = path.dirname(stdSrc);
  const dst = path.join(dir, finalFileName);
  if (dst === stdSrc) {
    return { move: [stdSrc, stdSrc], newPath: stdSrc, newFileName: path.basename(stdSrc) };
  }
  if (fs.existsSync(dst) && !isCaseOnlySameEntry(stdSrc, dst)) {
    throw new Error(`同目录下已存在同名文件「${finalFileName}」。`);
  }
  renameWithCaseSupport(stdSrc, dst);
  const stdDst = safeRealpath(dst);
  return { move: [stdSrc, stdDst], newPath: stdDst, newFileName: path.basename(stdDst) };
}

export function extractEffectsRelMoves(
  rootPath: string,
  moves: Array<[string, string]>
): Array<[string, string]> {
  const effectsRoot = safeRealpath(path.join(path.resolve(rootPath), sectionFolderName('effects')));
  const relMoves: Array<[string, string]> = [];
  for (const [oldAbs, newAbs] of moves) {
    const relOld = toPosixRelative(effectsRoot, oldAbs);
    const relNew = toPosixRelative(effectsRoot, newAbs);
    if (!relOld || relOld.startsWith('..') || !relNew || relNew.startsWith('..')) continue;
    if (relOld !== relNew) {
      relMoves.push([relOld, relNew]);
    }
  }
  return relMoves;
}

export function extractFontsRelMoves(
  rootPath: string,
  moves: Array<[string, string]>
): Array<[string, string]> {
  const fontsRoot = safeRealpath(path.join(path.resolve(rootPath), sectionFolderName('fonts')));
  const relMoves: Array<[string, string]> = [];
  for (const [oldAbs, newAbs] of moves) {
    const relOld = toPosixRelative(fontsRoot, oldAbs);
    const relNew = toPosixRelative(fontsRoot, newAbs);
    if (!relOld || relOld.startsWith('..') || !relNew || relNew.startsWith('..')) continue;
    if (relOld !== relNew) {
      relMoves.push([relOld, relNew]);
    }
  }
  return relMoves;
}

// ============================================================================
// Portable Effects Tag Metadata (.dramacut-tags.json in Media Library Root)
// ============================================================================

export function portableTagsFilePath(rootPath: string): string {
  return path.join(path.resolve(rootPath), PORTABLE_TAGS_FILENAME);
}

export function loadPortableEffectsPoolMeta(rootPath: string): EffectsPoolMeta | null {
  try {
    const target = portableTagsFilePath(rootPath);
    if (!fs.existsSync(target) || !fs.statSync(target).isFile()) return null;
    const raw = readJsonFileStripBom(target) as Record<string, unknown>;
    const payload = (raw.meta && typeof raw.meta === 'object'
      ? raw.meta
      : raw) as Partial<EffectsPoolMeta>;
    const normalized = normalizeEffectsPoolMeta(payload);
    if (
      normalized.updatedAt == null &&
      typeof raw.updatedAt === 'number' &&
      Number.isFinite(raw.updatedAt)
    ) {
      normalized.updatedAt = raw.updatedAt;
    }
    return normalized;
  } catch {
    return null;
  }
}

export function savePortableEffectsPoolMeta(rootPath: string, meta: EffectsPoolMeta): boolean {
  let tmp = '';
  try {
    const resolvedRoot = path.resolve(rootPath);
    if (!fs.existsSync(resolvedRoot) || !fs.statSync(resolvedRoot).isDirectory()) {
      return false;
    }
    const target = portableTagsFilePath(resolvedRoot);
    tmp = path.join(resolvedRoot, `.tg-${shortTmpTag()}.tmp`);
    const updatedAt =
      typeof meta.updatedAt === 'number' && Number.isFinite(meta.updatedAt)
        ? meta.updatedAt
        : Date.now();
    const envelope = {
      version: 1,
      updatedAt,
      meta: normalizeEffectsPoolMeta({ ...meta, updatedAt })
    };
    fs.writeFileSync(tmp, JSON.stringify(envelope, null, 2), 'utf8');
    renameFileWithRetrySync(tmp, target);
    return true;
  } catch {
    if (tmp) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // ignore cleanup error
      }
    }
    // Gracefully degrade on read-only / unwritable directories; library.json retains full backup
    return false;
  }
}

// ============================================================================
// Path Rewriting & Offline Fingerprint Reconnection
// ============================================================================

function normalizeForPrefixCompare(p: string): string {
  const norm = path.normalize(p).replace(/[/\\]+$/, '');
  return process.platform === 'win32' || process.platform === 'darwin' ? norm.toLowerCase() : norm;
}

export function remapPath(
  existingPath: string,
  moves: Array<[string, string]>
): string | null {
  if (!existingPath) return null;
  const clean = path.normalize(existingPath);
  const candidates: string[] = [clean];
  if (path.isAbsolute(clean)) {
    try {
      const canonicalClean = path.normalize(canonicalizeExistingPrefix(clean));
      if (canonicalClean !== clean) candidates.push(canonicalClean);
    } catch {
      // ignore ELOOP or unreadable parent during remap
    }
  }
  for (const [oldPrefixRaw, newPrefixRaw] of moves) {
    const oldPrefix = path.normalize(oldPrefixRaw).replace(/[/\\]+$/, '');
    const newPrefix = path.normalize(newPrefixRaw).replace(/[/\\]+$/, '');
    if (oldPrefix === newPrefix) continue;
    const oldPrefixes: string[] = [oldPrefix];
    if (path.isAbsolute(oldPrefix)) {
      try {
        const canonicalOld = path.normalize(canonicalizeExistingPrefix(oldPrefix)).replace(/[/\\]+$/, '');
        if (canonicalOld !== oldPrefix) oldPrefixes.push(canonicalOld);
      } catch {
        // ignore
      }
    }
    const cmpNew = normalizeForPrefixCompare(newPrefix);
    for (const oldPref of oldPrefixes) {
      const cmpOld = normalizeForPrefixCompare(oldPref);
      const isCaseOnlyMove = cmpOld === cmpNew;
      for (const candidate of candidates) {
        const cmpCandidate = normalizeForPrefixCompare(candidate);
        if (cmpCandidate === cmpOld) {
          if (isCaseOnlyMove || !fs.existsSync(candidate)) {
            if (fs.existsSync(newPrefix)) {
              const resolved = safeRealpath(newPrefix);
              return resolved !== clean ? resolved : null;
            }
          }
        } else if (cmpCandidate.startsWith(cmpOld + path.sep)) {
          if (isCaseOnlyMove || !fs.existsSync(candidate)) {
            const suffix = candidate.slice(oldPref.length);
            const cand = newPrefix + suffix;
            if (fs.existsSync(cand)) {
              const resolved = safeRealpath(cand);
              return resolved !== clean ? resolved : null;
            }
          }
        }
      }
    }
  }
  return null;
}

function updateStitchItemPath(item: StitchItem, fn: (p: string) => string | null): boolean {
  let changed = false;
  if (item.payload.kind === 'videoFile') {
    const next = fn(item.payload.path);
    if (next) {
      item.payload.path = next;
      changed = true;
    }
  } else {
    for (const ref of item.payload.sourceRefs) {
      const next = fn(ref.path);
      if (next) {
        ref.path = next;
        changed = true;
      }
    }
  }
  return changed;
}

export function rewriteLibraryPaths(library: Library, moves: Array<[string, string]>): boolean {
  if (moves.length === 0) return false;
  let updated = false;
  const check = (p: string) => remapPath(p, moves);

  for (const proj of library.projects) {
    for (const src of proj.sources) {
      const next = check(src.path);
      if (next) {
        src.path = next;
        if (src.error?.includes('离线') || src.error?.includes('缺失')) {
          src.error = null;
        }
        updated = true;
      }
    }
    for (const slot of proj.stitch.slots) {
      for (const item of slot.items) {
        if (updateStitchItemPath(item, check)) updated = true;
      }
    }
    for (const combo of proj.stitch.combinations) {
      for (const seg of combo.segments) {
        if (updateStitchItemPath(seg.item, check)) updated = true;
      }
    }
    for (const item of proj.effects.items) {
      const next = check(item.path);
      if (next) {
        item.path = next;
        updated = true;
      }
    }
    for (const ov of proj.effects.overlayItems) {
      const next = check(ov.path);
      if (next) {
        ov.path = next;
        updated = true;
      }
    }
    for (const layer of proj.effects.layers ?? []) {
      if (layer.mediaPath) {
        const next = check(layer.mediaPath);
        if (next) {
          layer.mediaPath = next;
          updated = true;
        }
      }
      if (layer.audioPath) {
        const next = check(layer.audioPath);
        if (next) {
          layer.audioPath = next;
          updated = true;
        }
      }
    }
    if (proj.effects.config.customIconPath) {
      const next = check(proj.effects.config.customIconPath);
      if (next) {
        proj.effects.config.customIconPath = next;
        updated = true;
      }
    }
    if (proj.effects.config.customSFXPaths) {
      for (const slotKey of Object.keys(proj.effects.config.customSFXPaths) as Array<
        keyof typeof proj.effects.config.customSFXPaths
      >) {
        const sfxPath = proj.effects.config.customSFXPaths[slotKey];
        if (sfxPath) {
          const next = check(sfxPath);
          if (next) {
            proj.effects.config.customSFXPaths[slotKey] = next;
            updated = true;
          }
        }
      }
    }
    for (const exp of proj.exports) {
      const next = check(exp.path);
      if (next) {
        exp.path = next;
        updated = true;
      }
    }
  }

  for (const tpl of library.sharedEffectsTemplates ?? []) {
    for (const layer of tpl.layers ?? []) {
      if (layer.mediaPath) {
        const next = check(layer.mediaPath);
        if (next) {
          layer.mediaPath = next;
          updated = true;
        }
      }
      if (layer.audioPath) {
        const next = check(layer.audioPath);
        if (next) {
          layer.audioPath = next;
          updated = true;
        }
      }
    }
  }

  for (const preset of library.sharedEffectsPresets ?? []) {
    if (preset.config?.customIconPath) {
      const next = check(preset.config.customIconPath);
      if (next) {
        preset.config.customIconPath = next;
        updated = true;
      }
    }
    if (preset.config?.customSFXPaths) {
      for (const slotKey of Object.keys(preset.config.customSFXPaths) as Array<
        keyof typeof preset.config.customSFXPaths
      >) {
        const sfxPath = preset.config.customSFXPaths[slotKey];
        if (sfxPath) {
          const next = check(sfxPath);
          if (next) {
            preset.config.customSFXPaths[slotKey] = next;
            updated = true;
          }
        }
      }
    }
  }

  for (const pool of library.sharedStitchPool) {
    const next = check(pool.path);
    if (next) {
      pool.path = next;
      updated = true;
    }
  }

  return updated;
}

export function hasAnyOfflineAsset(library: Library): boolean {
  for (const proj of library.projects) {
    for (const s of proj.sources) {
      if (!fs.existsSync(s.path)) return true;
    }
    for (const slot of proj.stitch.slots) {
      for (const it of slot.items) {
        if (it.payload.kind === 'videoFile') {
          if (!fs.existsSync(it.payload.path)) return true;
        } else {
          for (const ref of it.payload.sourceRefs) {
            if (!fs.existsSync(ref.path)) return true;
          }
        }
      }
    }
    for (const combo of proj.stitch.combinations) {
      for (const seg of combo.segments) {
        const it = seg.item;
        if (it.payload.kind === 'videoFile') {
          if (!fs.existsSync(it.payload.path)) return true;
        } else {
          for (const ref of it.payload.sourceRefs) {
            if (!fs.existsSync(ref.path)) return true;
          }
        }
      }
    }
    for (const it of proj.effects.items) {
      if (!fs.existsSync(it.path)) return true;
    }
    for (const ov of proj.effects.overlayItems) {
      if (!fs.existsSync(ov.path)) return true;
    }
    for (const layer of proj.effects.layers ?? []) {
      if (
        layer.kind === 'media' &&
        layer.mediaKind === 'video' &&
        layer.mediaPath &&
        layer.mediaWidth &&
        layer.mediaHeight &&
        layer.mediaDuration &&
        !fs.existsSync(layer.mediaPath)
      ) {
        return true;
      }
    }
  }
  for (const pool of library.sharedStitchPool) {
    if (!fs.existsSync(pool.path)) return true;
  }
  return false;
}

interface CandidateDiskFile {
  path: string;
  fileNameLower: string;
  parentNameLower: string;
  size: number;
}

async function collectSearchRootVideosAsync(
  roots: string[],
  signal?: AbortSignal
): Promise<CandidateDiskFile[]> {
  const seen = new Set<string>();
  const out: CandidateDiskFile[] = [];
  let ops = 0;
  const maybeYield = async () => {
    ops += 1;
    if (ops >= 32) {
      ops = 0;
      await new Promise<void>((r) => setImmediate(r));
    }
  };

  const MAX_SEARCH_DEPTH = 16;
  const visitedDirs = new Set<string>();

  async function walk(dir: string, depth: number): Promise<void> {
    if (out.length >= 6000 || depth > MAX_SEARCH_DEPTH || signal?.aborted) return;
    const dirKey = normalizePathForCompare(dir);
    if (visitedDirs.has(dirKey)) return;
    visitedDirs.add(dirKey);
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    await maybeYield();
    for (const e of entries) {
      if (signal?.aborted) return;
      if (e.name.startsWith('.') || e.isSymbolicLink()) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        await walk(full, depth + 1);
      } else if (e.isFile()) {
        const ext = path.extname(e.name).slice(1).toLowerCase();
        if (!VIDEO_EXTS.has(ext)) continue;
        let std = path.resolve(full);
        try {
          std = await fs.promises.realpath(std);
        } catch {
          // keep resolved
        }
        if (seen.has(std)) continue;
        seen.add(std);
        try {
          const st = await fs.promises.stat(std);
          out.push({
            path: std,
            fileNameLower: e.name.normalize('NFC').toLowerCase(),
            parentNameLower: path.basename(path.dirname(std)).normalize('NFC').toLowerCase(),
            size: st.size
          });
        } catch {
          // ignore
        }
        await maybeYield();
      }
    }
  }

  for (const r of roots) {
    if (signal?.aborted) break;
    if (!r) continue;
    try {
      const realR = await fs.promises.realpath(r);
      await walk(realR, 0);
    } catch {
      // ignore missing root
    }
  }
  return out;
}

export async function reconnectOfflineAssets(
  library: Library,
  roots: string[],
  signal?: AbortSignal
): Promise<boolean> {
  if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
  if (!hasAnyOfflineAsset(library)) return false;

  const uniqueRoots = Array.from(
    new Set([
      ...roots.filter(Boolean),
      getDefaultMediaLibraryFolderPath()
    ])
  );
  const candidates = await collectSearchRootVideosAsync(uniqueRoots, signal);
  if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
  if (candidates.length === 0) return false;

  const hashMatchCache = new Map<string, string | null>();
  const metadataCache = new Map<string, { width: number; height: number; duration: number }>();

  const findByHash = (oldPath: string, expectedHash: string): string | null => {
    if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
    if (hashMatchCache.has(expectedHash)) {
      return hashMatchCache.get(expectedHash) ?? null;
    }
    const oldName = path.basename(oldPath).normalize('NFC').toLowerCase();
    const oldParent = path.basename(path.dirname(oldPath)).normalize('NFC').toLowerCase();

    let pool = candidates;
    const parts = expectedHash.split('-');
    if (parts.length === 3 && parts[0] === 'f1' && /^\d+$/.test(parts[1])) {
      const expectedSize = Number(parts[1]);
      if (Number.isSafeInteger(expectedSize)) {
        pool = candidates.filter((c) => c.size === expectedSize);
      }
    }

    const sorted = [...pool].sort((a, b) => {
      const scoreA =
        (a.fileNameLower === oldName ? 2 : 0) + (a.parentNameLower === oldParent ? 1 : 0);
      const scoreB =
        (b.fileNameLower === oldName ? 2 : 0) + (b.parentNameLower === oldParent ? 1 : 0);
      if (scoreA !== scoreB) return scoreB - scoreA;
      return a.path.localeCompare(b.path);
    });

    for (const cand of sorted) {
      if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
      try {
        if (matchesFileHash(cand.path, expectedHash)) {
          hashMatchCache.set(expectedHash, cand.path);
          return cand.path;
        }
      } catch {
        // ignore transient unreadable file during reconnect scan
      }
    }
    hashMatchCache.set(expectedHash, null);
    return null;
  };

  const findUnhashed = async (
    oldPath: string,
    expW: number,
    expH: number,
    expDur: number
  ): Promise<string | null> => {
    if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
    const oldName = path.basename(oldPath).normalize('NFC').toLowerCase();
    const matches = candidates.filter((c) => c.fileNameLower === oldName);
    for (const cand of matches) {
      if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
      let meta = metadataCache.get(cand.path);
      if (!meta) {
        try {
          const info = await inspectEffectOverlay(cand.path, signal);
          meta = { width: info.width, height: info.height, duration: info.duration };
          metadataCache.set(cand.path, meta);
        } catch (err) {
          if ((err as Error)?.name === 'AbortError' || signal?.aborted) throw err;
          continue;
        }
      }
      if (
        meta.width === expW &&
        meta.height === expH &&
        Math.abs(meta.duration - expDur) <= 0.35
      ) {
        return cand.path;
      }
    }
    return null;
  };

  let changed = false;

  for (const proj of library.projects) {
    for (const src of proj.sources) {
      if (!fs.existsSync(src.path)) {
        const hit = findByHash(src.path, src.hash);
        if (hit) {
          src.path = hit;
          if (src.error?.includes('离线') || src.error?.includes('缺失')) src.error = null;
          changed = true;
        }
      }
    }
    for (const slot of proj.stitch.slots) {
      for (const it of slot.items) {
        if (it.payload.kind === 'videoFile') {
          if (!fs.existsSync(it.payload.path)) {
            const hit = await findUnhashed(
              it.payload.path,
              it.payload.width,
              it.payload.height,
              it.payload.rawDuration
            );
            if (hit) {
              it.payload.path = hit;
              changed = true;
            }
          }
        } else {
          for (const ref of it.payload.sourceRefs) {
            if (!fs.existsSync(ref.path)) {
              const hit = findByHash(ref.path, ref.hash);
              if (hit) {
                ref.path = hit;
                changed = true;
              }
            }
          }
        }
      }
    }
    for (const combo of proj.stitch.combinations) {
      for (const seg of combo.segments) {
        const it = seg.item;
        if (it.payload.kind === 'videoFile') {
          if (!fs.existsSync(it.payload.path)) {
            const hit = await findUnhashed(
              it.payload.path,
              it.payload.width,
              it.payload.height,
              it.payload.rawDuration
            );
            if (hit) {
              it.payload.path = hit;
              changed = true;
            }
          }
        } else {
          for (const ref of it.payload.sourceRefs) {
            if (!fs.existsSync(ref.path)) {
              const hit = findByHash(ref.path, ref.hash);
              if (hit) {
                ref.path = hit;
                changed = true;
              }
            }
          }
        }
      }
    }
    for (const it of proj.effects.items) {
      if (!fs.existsSync(it.path)) {
        const hit = await findUnhashed(it.path, it.width, it.height, it.duration);
        if (hit) {
          it.path = hit;
          changed = true;
        }
      }
    }
    for (const ov of proj.effects.overlayItems) {
      if (!fs.existsSync(ov.path)) {
        const hit = await findUnhashed(ov.path, ov.width, ov.height, ov.duration);
        if (hit) {
          ov.path = hit;
          changed = true;
        }
      }
    }
    for (const layer of proj.effects.layers ?? []) {
      if (
        layer.kind === 'media' &&
        layer.mediaKind === 'video' &&
        layer.mediaPath &&
        !fs.existsSync(layer.mediaPath) &&
        layer.mediaWidth &&
        layer.mediaHeight &&
        layer.mediaDuration
      ) {
        const hit = await findUnhashed(
          layer.mediaPath,
          layer.mediaWidth,
          layer.mediaHeight,
          layer.mediaDuration
        );
        if (hit) {
          layer.mediaPath = hit;
          changed = true;
        }
      }
    }
  }

  for (const pool of library.sharedStitchPool) {
    if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
    if (!fs.existsSync(pool.path)) {
      const hit = await findUnhashed(pool.path, pool.width, pool.height, pool.rawDuration);
      if (hit) {
        pool.path = hit;
        changed = true;
      }
    }
  }

  return changed;
}

// ============================================================================
// Live Chokidar Watcher for Two-Way OS File Manager Sync
// ============================================================================

export class MediaLibraryWatcher {
  private watcher: FSWatcher | null = null;
  private debounceTimer: NodeJS.Timeout | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private watchedRoot = '';
  private lastCallback: (() => void) | null = null;
  private generation = 0;
  private errorRetries = 0;

  start(rootPath: string, onChanged: () => void, options?: { force?: boolean }): void {
    const resolved = safeRealpath(rootPath);
    if (!options?.force && this.watchedRoot === resolved && this.watcher) return;
    this.stop();
    if (!fs.existsSync(resolved)) return;
    this.watchedRoot = resolved;
    this.lastCallback = onChanged;
    this.errorRetries = 0;
    this.spawnWatcher(resolved, onChanged);
  }

  /**
   * Forces tearing down and recreating the underlying Chokidar handle (used after
   * OS sleep/resume or screen unlock when FSEvents / ReadDirectoryChangesW handles can stall) (DESK-013).
   */
  restart(rootPath?: string, onChanged?: () => void): void {
    const targetRoot = rootPath || this.watchedRoot;
    const cb = onChanged || this.lastCallback;
    if (!targetRoot || !cb) return;
    this.start(targetRoot, cb, { force: true });
  }

  private spawnWatcher(resolved: string, onChanged: () => void): void {
    const gen = ++this.generation;
    import('chokidar')
      .then(({ default: chokidar }) => {
        if (this.generation !== gen || this.watchedRoot !== resolved) return;
        const w = chokidar.watch(resolved, {
          ignoreInitial: true,
          depth: 16,
          followSymlinks: false,
          ignored: (filePath: string) => {
            const candidate = safeRealpath(filePath);
            const rel = path.relative(resolved, candidate);
            if (!rel) return false;
            // Ignore any path escaping outside the library root via symlink (CHAOS-11)
            if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
              return true;
            }
            return rel.split(path.sep).some((seg) => seg.startsWith('.'));
          }
        });
        this.watcher = w;
        const trigger = () => {
          if (this.generation !== gen) return;
          if (this.debounceTimer) clearTimeout(this.debounceTimer);
          this.debounceTimer = setTimeout(() => {
            if (this.generation !== gen) return;
            onChanged();
          }, 300);
          this.debounceTimer.unref?.();
        };
        w.on('ready', () => {
          if (this.generation === gen) {
            this.errorRetries = 0;
          }
        });
        w.on('add', trigger);
        w.on('change', trigger);
        w.on('unlink', trigger);
        w.on('addDir', trigger);
        w.on('unlinkDir', trigger);
        w.on('error', () => {
          // Recover from transient watch handle failures (e.g. sleep/wake, volume remount) with bounded backoff (DESK-013)
          if (this.generation !== gen) return;
          try {
            void w.close().catch(() => {
              // ignore async close rejection
            });
          } catch {
            // ignore close error
          }
          if (this.watcher === w) {
            this.watcher = null;
          }
          // Recover continuously from transient watch failures / unplugged removable drives with capped 30s backoff (DESK-013 / QA-P2-02)
          const scheduleReconnect = (delayMs: number) => {
            if (this.retryTimer) clearTimeout(this.retryTimer);
            this.retryTimer = setTimeout(() => {
              this.retryTimer = null;
              if (this.generation !== gen || this.watchedRoot !== resolved) return;
              if (fs.existsSync(resolved)) {
                this.spawnWatcher(resolved, onChanged);
              } else {
                // Volume still unplugged; keep probing lazily every 30s until remounted
                scheduleReconnect(30_000);
              }
            }, delayMs);
            this.retryTimer.unref?.();
          };
          const delayMs = Math.min(30_000, 2000 * Math.pow(2, Math.min(this.errorRetries, 4)));
          this.errorRetries = Math.min(this.errorRetries + 1, 10);
          scheduleReconnect(delayMs);
        });
      })
      .catch(() => {
        // optional in stripped environments
      });
  }

  stop(): void {
    this.generation += 1;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.watcher) {
      void this.watcher.close().catch(() => {
        // ignore async close rejection
      });
      this.watcher = null;
    }
    this.watchedRoot = '';
  }
}
