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
import { matchesFileHash } from './disk-and-secrets';
import { inspectEffectOverlay } from './media-engine';
import { getDefaultMediaLibraryFolderPath, getElectronModule, resolveBundledPresetsRoot } from './paths';

const VIDEO_EXTS = new Set(['mp4', 'mov', 'm4v', 'webm']);
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'heic']);
const AUDIO_EXTS = new Set(['mp3', 'wav', 'm4a', 'aac', 'flac']);

export const EFFECTS_INITIALIZED_MARKER = '.dramacut_effects_initialized';
export const PORTABLE_TAGS_FILENAME = '.dramacut-tags.json';

export function sectionFolderName(section: MediaLibrarySection): string {
  return section === 'effects' ? '特效素材' : '剧情素材';
}

export function sectionRootTitle(section: MediaLibrarySection): string {
  return section === 'effects' ? '全部特效' : '全部剧集';
}

export function sectionAllowedKinds(section: MediaLibrarySection): Set<MediaAssetKind> {
  return section === 'effects' ? new Set(['video', 'image', 'audio']) : new Set(['video']);
}

export function assetKindFromPath(filePath: string): MediaAssetKind | null {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  if (VIDEO_EXTS.has(ext)) return 'video';
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (AUDIO_EXTS.has(ext)) return 'audio';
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
    } catch {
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
  const rel = path.relative(canonicalRoot, canonicalTarget);
  const inside =
    rel === ''
      ? allowRoot
      : rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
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
    return sa.dev === sb.dev && sa.ino === sb.ino;
  } catch {
    return false;
  }
}

export function renameWithCaseSupport(oldPath: string, newPath: string): void {
  if (oldPath === newPath) return;
  if (fs.existsSync(newPath) && isSameInode(oldPath, newPath)) {
    const tempPath = path.join(
      path.dirname(oldPath),
      `.rename-${crypto.randomUUID()}.tmp`
    );
    fs.renameSync(oldPath, tempPath);
    try {
      fs.renameSync(tempPath, newPath);
    } catch (err) {
      try {
        fs.renameSync(tempPath, oldPath);
      } catch {
        // ignore rollback error
      }
      throw err;
    }
    return;
  }
  fs.renameSync(oldPath, newPath);
}

function moveFileSafe(src: string, dst: string): void {
  try {
    fs.renameSync(src, dst);
    return;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== 'EXDEV') throw err;
  }
  const tmp = path.join(path.dirname(dst), `.move-${crypto.randomUUID()}.tmp`);
  try {
    fs.copyFileSync(src, tmp);
    fs.renameSync(tmp, dst);
    fs.unlinkSync(src);
  } catch (err) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      // ignore cleanup error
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

  function walk(dirPath: string): void {
    if (collected.length >= maxFiles) return;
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
        const rel = toPosixRelative(resolvedRoot, fullPath);
        if (includeEmptyFolders && rel && !folderCounts.has(rel)) {
          folderCounts.set(rel, 0);
        }
        walk(fullPath);
      } else if (entry.isFile()) {
        if (collected.length >= maxFiles) return;
        const kind = assetKindFromPath(fullPath);
        if (!kind || !allowedKinds.has(kind)) continue;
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

  walk(resolvedRoot);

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
    files: collected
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
  const allVideosForStitch = scanSectionMedia({
    rootPath: stdRoot,
    section: 'drama',
    allowedKinds: new Set(['video']),
    includeEmptyFolders: false,
    rootTitle: '全部视频'
  });
  return { rootPath: stdRoot, rootExists, effects, drama, allVideosForStitch };
}

function copyPresetTree(srcDir: string, dstDir: string, allowedKinds: Set<MediaAssetKind>): void {
  if (!fs.existsSync(srcDir) || !fs.statSync(srcDir).isDirectory()) return;
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const lower = entry.name.toLowerCase();
    if (lower.endsWith('.txt') || lower.endsWith('.md')) continue;
    const src = path.join(srcDir, entry.name);
    const dst = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyPresetTree(src, dst, allowedKinds);
    } else if (entry.isFile()) {
      const kind = assetKindFromPath(src);
      if (kind && allowedKinds.has(kind) && !fs.existsSync(dst)) {
        const tmp = path.join(dstDir, `.preset-${crypto.randomUUID()}.tmp`);
        try {
          fs.copyFileSync(src, tmp);
          fs.renameSync(tmp, dst);
        } catch {
          try {
            if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
          } catch {
            // ignore cleanup error
          }
        }
      }
    }
  }
}

export function ensureStandardMediaLibraryStructure(rootPath: string): void {
  const stdRoot = path.resolve(rootPath);
  const dramaDir = path.join(stdRoot, sectionFolderName('drama'));
  const effectsDir = path.join(stdRoot, sectionFolderName('effects'));
  const fontsDir = path.join(stdRoot, '字体');
  fs.mkdirSync(dramaDir, { recursive: true });
  fs.mkdirSync(effectsDir, { recursive: true });
  fs.mkdirSync(fontsDir, { recursive: true });

  const marker = path.join(effectsDir, EFFECTS_INITIALIZED_MARKER);
  if (!fs.existsSync(marker)) {
    for (const cat of DEFAULT_EFFECTS_CATEGORIES) {
      fs.mkdirSync(path.join(effectsDir, cat), { recursive: true });
    }
    const bundledRoot = resolveBundledPresetsRoot();
    if (bundledRoot) {
      copyPresetTree(path.join(bundledRoot, '特效素材'), effectsDir, sectionAllowedKinds('effects'));
      copyPresetTree(path.join(bundledRoot, '剧情素材'), dramaDir, sectionAllowedKinds('drama'));
    }
    const tmp = path.join(effectsDir, `.marker.${crypto.randomUUID()}.tmp`);
    fs.writeFileSync(tmp, 'initialized\n', 'utf8');
    fs.renameSync(tmp, marker);
  }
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
  fs.mkdirSync(targetDir, { recursive: true });
  const normParent = toPosixRelative(safeRealpath(secRoot), safeRealpath(parentDir));
  return normParent ? `${normParent}/${cleanName}` : cleanName;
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
  const oldDir = resolveConfinedPath(secRoot, relPath, { allowRoot: false, mustExist: true });
  const newDir = resolveConfinedPath(secRoot, path.join(path.dirname(oldDir), cleanName));
  if (oldDir === newDir) {
    return { renamedRelPath: toPosixRelative(secRoot, oldDir), move: [oldDir, newDir] };
  }
  if (fs.existsSync(newDir) && !isSameInode(oldDir, newDir)) {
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

export function uniqueDestinationPath(dir: string, fileName: string): string {
  const ext = path.extname(fileName);
  const stem = ext ? fileName.slice(0, -ext.length) : fileName;
  let candidate = path.join(dir, fileName);
  let idx = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${stem} ${idx}${ext}`);
    idx += 1;
  }
  return candidate;
}

export function ingestExternalPaths(params: {
  sourcePaths: string[];
  rootPath: string;
  section: MediaLibrarySection;
  targetRelPath: string;
  operation: MediaImportFileOperation;
}): { importedCount: number; skippedCount: number; moves: Array<[string, string]> } {
  const { sourcePaths, rootPath, section, targetRelPath, operation } = params;
  const secRoot = path.join(path.resolve(rootPath), sectionFolderName(section));
  fs.mkdirSync(secRoot, { recursive: true });
  const targetDir = resolveConfinedPath(secRoot, targetRelPath, { allowRoot: true });
  fs.mkdirSync(targetDir, { recursive: true });

  const allowed = sectionAllowedKinds(section);
  const moves: Array<[string, string]> = [];
  let importedCount = 0;
  let skippedCount = 0;

  function placeSingleFile(srcFile: string, destDir: string): void {
    const stdSrc = safeRealpath(srcFile);
    const stdDestDir = safeRealpath(destDir);
    if (safeRealpath(path.dirname(stdSrc)) === stdDestDir) {
      skippedCount += 1;
      return;
    }
    const kind = assetKindFromPath(stdSrc);
    if (!kind || !allowed.has(kind)) {
      skippedCount += 1;
      return;
    }
    const dest = uniqueDestinationPath(stdDestDir, path.basename(stdSrc));
    if (operation === '移动（省空间）') {
      moveFileSafe(stdSrc, dest);
      moves.push([stdSrc, safeRealpath(dest)]);
    } else {
      const tmp = path.join(stdDestDir, `.copy-${crypto.randomUUID()}.tmp`);
      try {
        fs.copyFileSync(stdSrc, tmp);
        fs.renameSync(tmp, dest);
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

  function walkDir(srcDir: string, destDir: string): void {
    fs.mkdirSync(destDir, { recursive: true });
    for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      if (entry.isSymbolicLink()) continue;
      const s = path.join(srcDir, entry.name);
      if (entry.isDirectory()) {
        walkDir(s, path.join(destDir, entry.name));
      } else if (entry.isFile()) {
        placeSingleFile(s, destDir);
      }
    }
  }

  for (const p of sourcePaths) {
    if (!fs.existsSync(p)) continue;
    const st = fs.statSync(p);
    if (st.isDirectory()) {
      const realSrc = safeRealpath(p);
      const realTargetDir = safeRealpath(targetDir);
      const destSub = path.join(realTargetDir, path.basename(p));
      const relToTarget = path.relative(realSrc, realTargetDir);
      const targetIsInsideSrc =
        relToTarget === '' ||
        (!relToTarget.startsWith(`..${path.sep}`) &&
          relToTarget !== '..' &&
          !path.isAbsolute(relToTarget));
      if (realSrc === safeRealpath(destSub) || targetIsInsideSrc) {
        skippedCount += 1;
        continue;
      }
      walkDir(realSrc, destSub);
    } else if (st.isFile()) {
      placeSingleFile(p, targetDir);
    }
  }

  return { importedCount, skippedCount, moves };
}

export function moveFilesInMediaLibrary(params: {
  filePaths: string[];
  rootPath: string;
  section: MediaLibrarySection;
  targetRelPath: string;
}): Array<[string, string]> {
  const stdRoot = safeRealpath(params.rootPath);
  const secRoot = path.join(stdRoot, sectionFolderName(params.section));
  fs.mkdirSync(secRoot, { recursive: true });
  const destDir = resolveConfinedPath(secRoot, params.targetRelPath, { allowRoot: true });
  fs.mkdirSync(destDir, { recursive: true });
  const stdDestDir = safeRealpath(destDir);
  const moves: Array<[string, string]> = [];
  for (const src of params.filePaths) {
    if (!fs.existsSync(src)) continue;
    const stdSrc = resolveConfinedPath(stdRoot, src, { allowRoot: false, mustExist: true });
    if (safeRealpath(path.dirname(stdSrc)) === stdDestDir) continue;
    const dst = uniqueDestinationPath(stdDestDir, path.basename(stdSrc));
    moveFileSafe(stdSrc, dst);
    moves.push([stdSrc, safeRealpath(dst)]);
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
    ? resolveConfinedPath(mediaLibraryRoot, filePath, { allowRoot: false, mustExist: true })
    : safeRealpath(filePath);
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
  const dir = path.dirname(stdSrc);
  const dst = path.join(dir, finalFileName);
  if (dst === stdSrc) {
    return { move: [stdSrc, stdSrc], newPath: stdSrc, newFileName: path.basename(stdSrc) };
  }
  if (fs.existsSync(dst) && !isSameInode(stdSrc, dst)) {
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
    const raw = JSON.parse(fs.readFileSync(target, 'utf8')) as Record<string, unknown>;
    const payload = (raw.meta && typeof raw.meta === 'object'
      ? raw.meta
      : raw) as Partial<EffectsPoolMeta>;
    return normalizeEffectsPoolMeta(payload);
  } catch {
    return null;
  }
}

export function savePortableEffectsPoolMeta(rootPath: string, meta: EffectsPoolMeta): boolean {
  try {
    const resolvedRoot = path.resolve(rootPath);
    if (!fs.existsSync(resolvedRoot) || !fs.statSync(resolvedRoot).isDirectory()) {
      return false;
    }
    const target = portableTagsFilePath(resolvedRoot);
    const tmp = path.join(resolvedRoot, `.dramacut-tags.${crypto.randomUUID()}.tmp`);
    const envelope = {
      version: 1,
      updatedAt: Date.now(),
      meta: normalizeEffectsPoolMeta(meta)
    };
    fs.writeFileSync(tmp, JSON.stringify(envelope, null, 2), 'utf8');
    fs.renameSync(tmp, target);
    return true;
  } catch {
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

function remapPath(
  existingPath: string,
  moves: Array<[string, string]>
): string | null {
  if (!existingPath) return null;
  const clean = path.normalize(existingPath);
  if (fs.existsSync(clean)) return null;
  const cmpClean = normalizeForPrefixCompare(clean);
  for (const [oldPrefixRaw, newPrefixRaw] of moves) {
    const oldPrefix = path.normalize(oldPrefixRaw).replace(/[/\\]+$/, '');
    const newPrefix = path.normalize(newPrefixRaw).replace(/[/\\]+$/, '');
    const cmpOld = normalizeForPrefixCompare(oldPrefix);
    if (cmpClean === cmpOld) {
      if (fs.existsSync(newPrefix)) return safeRealpath(newPrefix);
    } else if (cmpClean.startsWith(cmpOld + path.sep)) {
      const suffix = clean.slice(oldPrefix.length);
      const cand = newPrefix + suffix;
      if (fs.existsSync(cand)) return safeRealpath(cand);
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
      if (layer.mediaPath && !fs.existsSync(layer.mediaPath)) return true;
      if (layer.audioPath && !fs.existsSync(layer.audioPath)) return true;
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

function collectSearchRootVideos(roots: string[]): CandidateDiskFile[] {
  const seen = new Set<string>();
  const out: CandidateDiskFile[] = [];

  function walk(dir: string): void {
    if (out.length >= 6000) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        walk(full);
      } else if (e.isFile()) {
        const ext = path.extname(e.name).slice(1).toLowerCase();
        if (!VIDEO_EXTS.has(ext)) continue;
        const std = safeRealpath(full);
        if (seen.has(std)) continue;
        seen.add(std);
        try {
          const st = fs.statSync(std);
          out.push({
            path: std,
            fileNameLower: e.name.normalize('NFC').toLowerCase(),
            parentNameLower: path.basename(path.dirname(std)).normalize('NFC').toLowerCase(),
            size: st.size
          });
        } catch {
          // ignore
        }
      }
    }
  }

  for (const r of roots) {
    if (r && fs.existsSync(r)) {
      walk(safeRealpath(r));
    }
  }
  return out;
}

export async function reconnectOfflineAssets(
  library: Library,
  roots: string[]
): Promise<boolean> {
  if (!hasAnyOfflineAsset(library)) return false;

  const uniqueRoots = Array.from(
    new Set([
      ...roots.filter(Boolean),
      getDefaultMediaLibraryFolderPath()
    ])
  );
  const candidates = collectSearchRootVideos(uniqueRoots);
  if (candidates.length === 0) return false;

  const hashMatchCache = new Map<string, string | null>();
  const metadataCache = new Map<string, { width: number; height: number; duration: number }>();

  const findByHash = (oldPath: string, expectedHash: string): string | null => {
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
    const oldName = path.basename(oldPath).normalize('NFC').toLowerCase();
    const matches = candidates.filter((c) => c.fileNameLower === oldName);
    for (const cand of matches) {
      let meta = metadataCache.get(cand.path);
      if (!meta) {
        try {
          const info = await inspectEffectOverlay(cand.path);
          meta = { width: info.width, height: info.height, duration: info.duration };
          metadataCache.set(cand.path, meta);
        } catch {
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
  private watchedRoot = '';
  private generation = 0;

  start(rootPath: string, onChanged: () => void): void {
    const resolved = path.resolve(rootPath);
    if (this.watchedRoot === resolved && this.watcher) return;
    this.stop();
    if (!fs.existsSync(resolved)) return;
    this.watchedRoot = resolved;
    const gen = ++this.generation;

    import('chokidar')
      .then(({ default: chokidar }) => {
        if (this.generation !== gen || this.watchedRoot !== resolved) return;
        const w = chokidar.watch(resolved, {
          ignoreInitial: true,
          depth: 6,
          ignored: (filePath: string) => {
            const rel = path.relative(resolved, filePath);
            if (!rel || rel.startsWith('..')) return false;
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
        };
        w.on('add', trigger);
        w.on('unlink', trigger);
        w.on('addDir', trigger);
        w.on('unlinkDir', trigger);
        w.on('error', () => {
          // prevent unhandled EventEmitter error crash on deleted/unmounted dirs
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
    if (this.watcher) {
      void this.watcher.close();
      this.watcher = null;
    }
    this.watchedRoot = '';
  }
}
