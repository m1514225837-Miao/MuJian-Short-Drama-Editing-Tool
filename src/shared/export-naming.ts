import type {
  Clip,
  CutStyle,
  ExportModuleKind,
  ExportRecord,
  MontageCandidate,
  Source,
  StitchCombination,
  StitchNamingMode
} from './types';

export const DEFAULT_PROJECT_NAME = '未命名项目';

export const EXPORT_MODULE_FOLDERS: Record<ExportModuleKind, string> = {
  montage: '01_高光混剪',
  effects: '02_特效包装',
  stitch: '03_拼接投放'
};

export const EXPORT_MODULE_LABELS: Record<ExportModuleKind, string> = {
  montage: '高光混剪',
  effects: '特效包装',
  stitch: '拼接投放'
};

export const EXPORT_MODULE_ORDER: ExportModuleKind[] = ['montage', 'effects', 'stitch'];

// OS/library root containers: never climb above these to grandparent (which is typically `/Users/<username>`)
const ROOT_BOUNDARY_FOLDERS = new Set([
  'desktop',
  'downloads',
  'documents',
  'movies',
  'videos',
  'pictures',
  'music',
  'tmp',
  'temp',
  'users',
  'home',
  'new folder',
  'untitled folder',
  '桌面',
  '下载',
  '文档',
  '影片',
  '视频',
  '剧情素材',
  '特效素材',
  '幕剪素材库',
  '幕剪成品',
  '新建文件夹',
  '01_高光混剪',
  '02_特效包装',
  '03_拼接投放'
]);

// Sub-containers that commonly live INSIDE a drama folder (e.g. `千金归来/正片/EP01.mp4`)
const SUBCONTAINER_GENERIC_FOLDERS = new Set([
  'raw',
  'clips',
  'episodes',
  'video',
  'media',
  'assets',
  'ep',
  'eps',
  '全集',
  '正片',
  '成片',
  '原片',
  '素材',
  '分集',
  '视频素材',
  '短剧'
]);

const GENERIC_FOLDER_NAMES = new Set([
  ...ROOT_BOUNDARY_FOLDERS,
  ...SUBCONTAINER_GENERIC_FOLDERS
]);

const VIDEO_EXT_RE = /\.(mp4|mov|m4v|webm|mkv|avi)$/i;
const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

function truncateCodePoints(str: string, maxChars: number): string {
  if (maxChars <= 0) return str;
  const chars = Array.from(str);
  if (chars.length <= maxChars) return str;
  return chars.slice(0, maxChars).join('');
}

function cleanRawToken(raw: string): string {
  let clean = (raw ?? '').trim().replace(VIDEO_EXT_RE, '');
  // Strip ASCII control characters (0x00-0x1F, 0x7F)
  clean = clean.replace(/[\x00-\x1f\x7f]+/g, '');
  // Replace OS-illegal characters, middle dots, bullets and whitespace with underscore
  clean = clean.replace(/[\\/:?%*|"<>·•\s]+/g, '_');
  // Collapse repeated underscores and trim edges (including trailing dots/spaces on Windows)
  clean = clean.replace(/_+/g, '_').replace(/^[_\-.\s]+|[_\-.\s]+$/g, '');
  if (clean === '.' || clean === '..') clean = '';
  return clean;
}

/**
 * Pure cross-platform path joiner for UI display previews (no node:path required).
 */
export function joinDisplayPath(base: string, ...segments: string[]): string {
  const cleanBase = base.trim();
  const sep = cleanBase.includes('\\') && !cleanBase.includes('/') ? '\\' : '/';
  const isPosixRoot = cleanBase === '/' || /^\/+$/.test(cleanBase);
  const driveRootMatch = cleanBase.match(/^([a-zA-Z]:)[\\/]*$/);
  const normalizedBase = isPosixRoot
    ? '/'
    : driveRootMatch
      ? `${driveRootMatch[1]}${sep}`
      : cleanBase.replace(/[\\/]+$/, '');
  const parts = segments
    .map((s) =>
      s
        .trim()
        .replace(/[\\/]+/g, sep)
        .replace(new RegExp(`^\\${sep}+|\\${sep}+$`, 'g'), '')
    )
    .filter(Boolean);
  if (!normalizedBase) return parts.join(sep);
  if (parts.length === 0) return normalizedBase;
  if (normalizedBase.endsWith(sep)) {
    return `${normalizedBase}${parts.join(sep)}`;
  }
  return [normalizedBase, ...parts].join(sep);
}

/**
 * Sanitize a filename or folder name segment into a clean, cross-platform safe token
 * using `_` as the unified separator.
 */
export function sanitizeNameSegment(
  raw: string,
  maxChars = 36,
  fallback = '成片'
): string {
  let clean = cleanRawToken(raw);
  const safeFallback = fallback === '' ? '' : cleanRawToken(fallback) || '成片';
  if (!clean) clean = safeFallback;
  if (clean && maxChars > 0) {
    clean = truncateCodePoints(clean, maxChars).replace(/[_\-.\s]+$/g, '');
    if (!clean) {
      clean = safeFallback ? truncateCodePoints(safeFallback, maxChars).replace(/[_\-.\s]+$/g, '') || '成片' : '';
    }
  }
  if (clean && WINDOWS_RESERVED_NAME_RE.test(clean)) {
    clean = `_${clean}`;
    if (maxChars > 0) {
      clean = truncateCodePoints(clean, maxChars).replace(/[_\-.\s]+$/g, '') || '_file';
    }
  }
  return clean;
}

export function sanitizeProjectFolderName(projectName: string): string {
  return sanitizeNameSegment(projectName, 48, DEFAULT_PROJECT_NAME);
}

export function formatBatchStamp(d = new Date()): string {
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${mm}${dd}-${hh}${min}`;
}

export function formatDurationTag(seconds?: number | null): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return '';
  return `${Math.max(1, Math.round(seconds))}s`;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Strip previously appended prefixes/suffixes (project prefix, leading batch numbers,
 * duration suffixes like `_58s`, stage markers like `_特效` / `-待加特效`) so
 * multi-stage handoffs never accumulate stacked names.
 */
export function stripExportDecorations(
  rawStem: string,
  options?: {
    projectName?: string;
    extraSuffixes?: string[];
    maxChars?: number;
    fallback?: string;
  }
): string {
  let s = (rawStem ?? '').trim().replace(VIDEO_EXT_RE, '');
  const cleanProj = options?.projectName
    ? sanitizeNameSegment(options.projectName, 48, '')
    : '';
  const shortProj = options?.projectName
    ? sanitizeNameSegment(options.projectName, 18, '')
    : '';
  const rawProj = (options?.projectName ?? '').trim();
  const projectPrefixes = Array.from(
    new Set([cleanProj, shortProj, rawProj].filter(Boolean))
  ).sort((a, b) => b.length - a.length);
  const extraClean = (options?.extraSuffixes ?? [])
    .map((x) => sanitizeNameSegment(x, 32, ''))
    .filter(Boolean);

  for (let pass = 0; pass < 5; pass++) {
    const before = s;
    s = s.replace(/^[_\-\s]+|[_\-\s]+$/g, '');

    // Strip leading project name prefix (raw, 48-char, or 18-char truncated)
    for (const prefix of projectPrefixes) {
      const re = new RegExp(`^${escapeRegExp(prefix)}[\\s_\\-·]+`, 'i');
      if (re.test(s) && s.replace(re, '').trim().length >= 2) {
        s = s.replace(re, '');
      }
    }

    // Strip leading batch index (e.g. `01_` or `001_`) when meaningful stem remains
    const idxRe = /^\d{2,3}[_\-](?=.{2,})/;
    if (idxRe.test(s)) {
      const stripped = s.replace(idxRe, '');
      // Do not strip if it was actually something like `01-03`
      if (!/^\d{2,3}(?:$|[_\-])/.test(stripped)) {
        s = stripped;
      }
    }

    // Strip trailing duration tag like `_58s` or `-32s`
    s = s.replace(/[_\-\s]+\d{1,4}s$/i, '');

    // Strip trailing duplicate stage tags
    s = s.replace(
      /[_\-\s]+(?:待加特效|多层特效|特效包装|特效成片|特效|混剪成品|高光混剪|拼接成片|拼接投放)$/i,
      ''
    );

    // Strip matching custom suffixes (e.g. template name already appended)
    for (const suf of extraClean) {
      const re = new RegExp(`[\\s_\\-]+${escapeRegExp(suf)}$`, 'i');
      if (re.test(s) && s.replace(re, '').trim().length >= 2) {
        s = s.replace(re, '');
      }
    }

    // Also strip trailing copy counter like `-2` or `_2` only if it looks like export dedup
    s = s.replace(/^[_\-\s]+|[_\-\s]+$/g, '');
    if (s === before) break;
  }

  return sanitizeNameSegment(s, options?.maxChars ?? 44, options?.fallback ?? '成片');
}

function capStemWithTail(parts: string[], maxTotalChars = 96): string {
  const cleanParts = parts.filter(Boolean);
  const full = cleanParts.join('_');
  if (full.length <= maxTotalChars) return full;

  // Preserve the first segment (project/index) and last segment (duration tag) when truncating
  const last = cleanParts[cleanParts.length - 1] ?? '';
  const hasDurTail = /^\d+s$/i.test(last);
  if (hasDurTail && cleanParts.length >= 2) {
    const headBudget = Math.max(12, maxTotalChars - last.length - 1);
    const head = cleanParts
      .slice(0, -1)
      .join('_')
      .slice(0, headBudget)
      .replace(/[_\-.]+$/g, '');
    return head ? `${head}_${last}` : last;
  }
  return full.slice(0, maxTotalChars).replace(/[_\-.]+$/g, '') || '成片';
}

function optionalProjectPrefix(projectName: string, includeProjectName?: boolean): string {
  if (!includeProjectName) return '';
  return sanitizeNameSegment(projectName, 18, '');
}

// ============================================================================
// Directory Path Helpers (Project -> Module -> Batch)
// ============================================================================

export function getProjectExportDirPreview(exportRoot: string, projectName: string): string {
  return joinDisplayPath(exportRoot, sanitizeProjectFolderName(projectName));
}

export function getModuleExportDirPreview(
  exportRoot: string,
  projectName: string,
  module: ExportModuleKind
): string {
  return joinDisplayPath(
    exportRoot,
    sanitizeProjectFolderName(projectName),
    EXPORT_MODULE_FOLDERS[module]
  );
}

// ============================================================================
// Episode Range Formatting
// ============================================================================

export function episodesFromClips(clips: Clip[], sources: Source[]): number[] {
  const epByID = new Map(sources.map((s) => [s.id, s.episode]));
  const eps = new Set<number>();
  for (const c of clips) {
    const ep = epByID.get(c.source);
    if (ep != null) eps.add(ep);
  }
  return Array.from(eps).sort((a, b) => a - b);
}

export function formatEpisodeTag(episodes: number[]): string {
  if (episodes.length === 0) return '';
  const sorted = Array.from(new Set(episodes)).sort((a, b) => a - b);
  const fmt = (n: number) => `EP${String(n).padStart(2, '0')}`;
  if (sorted.length === 1) return fmt(sorted[0]);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  if (last - first + 1 === sorted.length) {
    return `${fmt(first)}-${fmt(last)}`;
  }
  if (sorted.length <= 3) {
    return sorted.map(fmt).join('_');
  }
  return `${fmt(first)}等${sorted.length}集`;
}

// ============================================================================
// Module 1: Montage (01_高光混剪)
// ============================================================================

export function buildMontageExportStem(params: {
  projectName: string;
  clips: Clip[];
  sources: Source[];
  candidateTitle?: string | null;
  cutStyle?: CutStyle | null;
  durationSeconds?: number | null;
  batchIndex?: number | null;
  includeProjectName?: boolean;
}): string {
  const epTag = formatEpisodeTag(episodesFromClips(params.clips, params.sources));
  let rawLabel = (params.candidateTitle ?? '').trim();
  if (rawLabel && epTag) {
    // Remove leading `第1集 · ` or `EP01 - ` to avoid duplicating `EP01_第1集_...`
    rawLabel = rawLabel
      .replace(/^(?:第\s*\d+\s*集|EP?\s*\d{1,4})[\s·•_\-:：]+/i, '')
      .trim();
  }
  const cleanLabel = sanitizeNameSegment(
    rawLabel || params.cutStyle || '顺剪',
    28,
    params.cutStyle || '顺剪'
  );
  const projPrefix = optionalProjectPrefix(params.projectName, params.includeProjectName);
  const idxTag = params.batchIndex != null ? String(params.batchIndex).padStart(2, '0') : '';
  const durTag = formatDurationTag(params.durationSeconds);

  const parts: string[] = [];
  if (projPrefix) parts.push(projPrefix);
  if (idxTag) parts.push(idxTag);
  if (epTag && !cleanLabel.toLowerCase().includes(epTag.toLowerCase())) {
    parts.push(epTag);
  }
  parts.push(cleanLabel);
  if (durTag) parts.push(durTag);
  return capStemWithTail(parts, 96);
}

export function buildMontageBatchFolderName(params: {
  scope: '跨集混剪' | '单集独立';
  candidates: MontageCandidate[];
  sources: Source[];
  date?: Date;
}): string {
  const allEps = new Set<number>();
  for (const cand of params.candidates) {
    for (const ep of episodesFromClips(cand.clips, params.sources)) {
      allEps.add(ep);
    }
  }
  const epTag = formatEpisodeTag(Array.from(allEps));
  const parts = [
    params.scope === '单集独立' ? '单集独立' : '跨集混剪',
    epTag,
    `${params.candidates.length}条`,
    formatBatchStamp(params.date)
  ].filter(Boolean);
  return sanitizeNameSegment(parts.join('_'), 64, `高光混剪_${formatBatchStamp(params.date)}`);
}

// ============================================================================
// Module 2: Effects (02_特效包装)
// ============================================================================

export function buildEffectsExportStem(params: {
  projectName: string;
  baseVideoName: string;
  templateName?: string | null;
  effectTag?: string | null;
  durationSeconds?: number | null;
  batchIndex?: number | null;
  includeProjectName?: boolean;
}): string {
  const rawTpl = (params.templateName ?? '').trim();
  const rawEff = (params.effectTag ?? '').trim();
  const cleanTpl = rawTpl ? sanitizeNameSegment(rawTpl, 22, '') : '';
  const cleanEff = rawEff ? sanitizeNameSegment(rawEff, 22, '') : '';
  const tags: string[] = [];
  if (cleanTpl) tags.push(cleanTpl);
  if (cleanEff && (!cleanTpl || !cleanTpl.toLowerCase().includes(cleanEff.toLowerCase()))) {
    tags.push(cleanEff);
  }
  if (tags.length === 0) tags.push('特效');

  const cleanBase = stripExportDecorations(params.baseVideoName, {
    projectName: params.projectName,
    extraSuffixes: tags,
    maxChars: 42,
    fallback: '视频'
  });
  const projPrefix = optionalProjectPrefix(params.projectName, params.includeProjectName);
  const idxTag = params.batchIndex != null ? String(params.batchIndex).padStart(2, '0') : '';
  const durTag = formatDurationTag(params.durationSeconds);

  const parts: string[] = [];
  if (projPrefix) parts.push(projPrefix);
  if (idxTag) parts.push(idxTag);
  parts.push(cleanBase);
  parts.push(...tags);
  if (durTag) parts.push(durTag);
  return capStemWithTail(parts, 96);
}

export function buildEffectsBatchFolderName(params: {
  templateNames?: string[];
  outputCount: number;
  fallbackLabel?: string;
  date?: Date;
}): string {
  const cleanNames = (params.templateNames ?? [])
    .map((n) => sanitizeNameSegment(n, 24, ''))
    .filter(Boolean);
  let head = sanitizeNameSegment(params.fallbackLabel || '多层特效', 24, '多层特效');
  if (cleanNames.length === 1) {
    head = cleanNames[0];
  } else if (cleanNames.length > 1) {
    head = `${cleanNames.length}套模板裂变`;
  }
  return sanitizeNameSegment(
    `${head}_${params.outputCount}条_${formatBatchStamp(params.date)}`,
    64,
    `多层特效_${formatBatchStamp(params.date)}`
  );
}

// ============================================================================
// Module 3: Stitch (03_拼接投放)
// ============================================================================

export function buildStitchExportStem(params: {
  combo: StitchCombination;
  projectName: string;
  namingMode: StitchNamingMode;
  templateName?: string | null;
  durationSeconds?: number | null;
  includeProjectName?: boolean;
}): string {
  const projPrefix = optionalProjectPrefix(params.projectName, params.includeProjectName);
  const durTag = formatDurationTag(params.durationSeconds);

  if (params.namingMode === '精简序号') {
    const idx = String(params.combo.index).padStart(3, '0');
    const tpl = sanitizeNameSegment((params.templateName ?? '').trim() || '拼接', 20, '拼接');
    const parts = [projPrefix, idx, tpl, durTag].filter(Boolean);
    return capStemWithTail(parts, 96);
  }

  const idx = String(params.combo.index).padStart(2, '0');
  const segBudget = params.combo.segments.length >= 5 ? 10 : 12;
  const segParts = params.combo.segments.map((seg) =>
    stripExportDecorations(seg.item.name, {
      projectName: params.projectName,
      maxChars: segBudget,
      fallback: '片段'
    })
  );
  const parts = [projPrefix, idx, ...segParts, durTag].filter(Boolean);
  return capStemWithTail(parts, 96);
}

export function buildStitchBatchFolderName(params: {
  templateName?: string | null;
  count: number;
  date?: Date;
}): string {
  const tpl = sanitizeNameSegment((params.templateName ?? '').trim() || '拼接组合', 24, '拼接组合');
  return sanitizeNameSegment(
    `${tpl}_${params.count}条_${formatBatchStamp(params.date)}`,
    64,
    `拼接组合_${formatBatchStamp(params.date)}`
  );
}

// ============================================================================
// Project Naming, Auto-Inference & Deduplication
// ============================================================================

export function isDefaultProjectName(name: string): boolean {
  const trimmed = (name ?? '').trim();
  if (!trimmed) return true;
  if (/^未命名项目(?:\s*\d+)?$/.test(trimmed)) return true;
  return (
    trimmed === '我的第一部短剧' ||
    trimmed === '我的短剧项目' ||
    trimmed === '新建短剧项目' ||
    trimmed === '新短剧项目' ||
    trimmed === '未命名剧目'
  );
}

export function deduplicateProjectName(
  desired: string,
  existingNames: string[],
  excludeCurrentName?: string
): string {
  const base = desired.trim() || DEFAULT_PROJECT_NAME;
  const excludeLower = excludeCurrentName?.trim().toLowerCase() ?? '';
  const taken = new Set(
    existingNames
      .map((n) => n.trim().toLowerCase())
      .filter((n) => n && n !== excludeLower)
  );
  if (!taken.has(base.toLowerCase())) {
    return base;
  }
  let idx = 2;
  while (taken.has(`${base} ${idx}`.toLowerCase())) {
    idx += 1;
  }
  return `${base} ${idx}`;
}

export function isProjectNameTaken(
  desired: string,
  existingNames: string[],
  excludeCurrentName?: string
): boolean {
  const target = desired.trim().toLowerCase();
  if (!target) return false;
  const excludeLower = excludeCurrentName?.trim().toLowerCase() ?? '';
  return existingNames.some((n) => {
    const low = n.trim().toLowerCase();
    return low === target && low !== excludeLower;
  });
}

function isGenericFolderName(name: string): boolean {
  const clean = name.trim().toLowerCase();
  if (!clean || clean.length <= 1) return true;
  if (GENERIC_FOLDER_NAMES.has(clean)) return true;
  if (/^[a-z]:?$/i.test(clean)) return true;
  if (/^\d{4}[-_.]?\d{2}[-_.]?\d{2}$/.test(clean)) return true;
  return false;
}

function splitPathParts(filePath: string): string[] {
  return filePath.replace(/\\/g, '/').replace(/\/+$/, '').split('/').filter(Boolean);
}

function stripEpisodeMarkersFromStem(rawStem: string): string {
  let s = rawStem.trim().replace(VIDEO_EXT_RE, '');
  // Strip trailing episode tokens like `_EP01`, `-第01集`, ` S01E02`, ` 01`, `(1)`
  s = s
    .replace(
      /(?:[\s_\-·.]+(?:第\s*\d+\s*[集话回期]|S\d{1,2}E\d{1,3}|EP?\s*\d{1,4}|\d{1,3}\s*[集话回]|[\(\[（【]\d{1,3}[\)\]）】]|\d{1,3}))+$/i,
      ''
    )
    .replace(
      /(?:第\s*\d+\s*[集话回期]|(?<![A-Za-z0-9])S\d{1,2}E\d{1,3}|(?<![A-Za-z0-9])EP?\s*\d{1,4})$/i,
      ''
    )
    .trim();
  // Strip leading episode tokens like `EP01_` or `第01集_`
  s = s
    .replace(/^(?:第\s*\d+\s*[集话回期]|S\d{1,2}E\d{1,3}|EP?\s*\d{1,4})[\s_\-·.]+/i, '')
    .trim();
  s = s.replace(/^[\s_\-·.]+|[\s_\-·.]+$/g, '');
  if (!s || /^\d+$/.test(s) || s.length < 2) return '';
  return s;
}

function longestCommonPrefix(strings: string[]): string {
  if (strings.length === 0) return '';
  let prefix = strings[0];
  for (let i = 1; i < strings.length; i++) {
    const cur = strings[i];
    let j = 0;
    const maxLen = Math.min(prefix.length, cur.length);
    while (j < maxLen && prefix[j] === cur[j]) j++;
    prefix = prefix.slice(0, j);
    if (!prefix) break;
  }
  return prefix.replace(/[\s_\-·.\d]+$/g, '').trim();
}

function isUserHomeSegment(parts: string[], index: number): boolean {
  if (index <= 0) return false;
  const above = (parts[index - 1] ?? '').trim().toLowerCase();
  return above === 'users' || above === 'home';
}

/**
 * Infer a clean human-readable drama title from imported directories or video paths.
 */
export function inferDramaNameFromPaths(params: {
  droppedDirs?: string[];
  videoPaths: string[];
}): string | null {
  // 1. If user explicitly selected/dropped a single directory, prefer its folder name
  //    (climb 1 level only if it's a drama sub-container like `正片` and parent isn't a user home dir)
  const dirs = (params.droppedDirs ?? []).filter(Boolean);
  if (dirs.length === 1) {
    const parts = splitPathParts(dirs[0]);
    const leaf = parts[parts.length - 1] ?? '';
    if (leaf && !isGenericFolderName(leaf) && !isUserHomeSegment(parts, parts.length - 1)) {
      return leaf.slice(0, 40).trim();
    }
    const parentIdx = parts.length - 2;
    const parent = parts[parentIdx] ?? '';
    if (
      SUBCONTAINER_GENERIC_FOLDERS.has(leaf.trim().toLowerCase()) &&
      parent &&
      !isGenericFolderName(parent) &&
      !isUserHomeSegment(parts, parentIdx)
    ) {
      return parent.slice(0, 40).trim();
    }
  }

  // 2. Check common parent folder of all imported videos
  const videos = params.videoPaths.filter(Boolean);
  if (videos.length === 0) return null;

  const parentSets = videos.map((vp) => {
    const parts = splitPathParts(vp);
    const parentIdx = parts.length - 2;
    const grandIdx = parts.length - 3;
    return {
      parent: parts[parentIdx] ?? '',
      parentIsUserHome: isUserHomeSegment(parts, parentIdx),
      grandParent: parts[grandIdx] ?? '',
      grandIsUserHome: isUserHomeSegment(parts, grandIdx),
      stem: (parts[parts.length - 1] ?? '').replace(VIDEO_EXT_RE, '')
    };
  });

  const uniqueParents = Array.from(new Set(parentSets.map((p) => p.parent).filter(Boolean)));
  if (
    uniqueParents.length === 1 &&
    !isGenericFolderName(uniqueParents[0]) &&
    !parentSets[0].parentIsUserHome
  ) {
    return uniqueParents[0].slice(0, 40).trim();
  }
  if (
    uniqueParents.length === 1 &&
    SUBCONTAINER_GENERIC_FOLDERS.has(uniqueParents[0].trim().toLowerCase())
  ) {
    const uniqueGrand = Array.from(new Set(parentSets.map((p) => p.grandParent).filter(Boolean)));
    if (
      uniqueGrand.length === 1 &&
      !isGenericFolderName(uniqueGrand[0]) &&
      !parentSets[0].grandIsUserHome
    ) {
      return uniqueGrand[0].slice(0, 40).trim();
    }
  }

  // 3. Fallback: extract drama title from filename stems after stripping episode tags
  const cleanedStems = parentSets
    .map((p) => stripEpisodeMarkersFromStem(p.stem))
    .filter(Boolean);
  if (cleanedStems.length === 0) return null;

  const uniqueStems = Array.from(new Set(cleanedStems));
  if (uniqueStems.length === 1) {
    return uniqueStems[0].slice(0, 40).trim();
  }

  const lcp = longestCommonPrefix(cleanedStems);
  if (lcp.length >= 2 && !isGenericFolderName(lcp)) {
    return lcp.slice(0, 40).trim();
  }

  return null;
}

// ============================================================================
// Export Record Module Inference & Display Helpers
// ============================================================================

export function inferExportRecordModule(
  rec: Pick<ExportRecord, 'module' | 'styleLabel' | 'path'>
): ExportModuleKind {
  if (rec.module === 'montage' || rec.module === 'effects' || rec.module === 'stitch') {
    return rec.module;
  }
  const normPath = (rec.path || '').replace(/\\/g, '/');
  const label = rec.styleLabel || '';
  if (normPath.includes(`/${EXPORT_MODULE_FOLDERS.stitch}/`) || label.includes('拼接')) {
    return 'stitch';
  }
  if (
    normPath.includes(`/${EXPORT_MODULE_FOLDERS.effects}/`) ||
    label.includes('特效') ||
    label.includes('叠加') ||
    label.includes('裂变')
  ) {
    return 'effects';
  }
  return 'montage';
}

export function getExportRecordBatchFolderLabel(recPath: string): string {
  const parts = splitPathParts(recPath);
  if (parts.length < 3) return '';
  const parent = parts[parts.length - 2] ?? '';
  const grandParent = parts[parts.length - 3] ?? '';
  const moduleFolders = new Set(Object.values(EXPORT_MODULE_FOLDERS));
  if (moduleFolders.has(grandParent) && parent && !moduleFolders.has(parent)) {
    return parent;
  }
  return '';
}
