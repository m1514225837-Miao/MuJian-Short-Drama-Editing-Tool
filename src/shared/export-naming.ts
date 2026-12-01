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
  '字体',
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

const UTF8_ENCODER = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
const GRAPHEME_SEGMENTER =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

function utf8ByteLength(str: string): number {
  if (UTF8_ENCODER) return UTF8_ENCODER.encode(str).length;
  let bytes = 0;
  for (const ch of str) {
    const cp = ch.codePointAt(0) ?? 0;
    bytes += cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
  }
  return bytes;
}

/**
 * Truncates text safely along complete Unicode grapheme clusters (preserving Emoji ZWJ
 * families & flag sequences without splitting surrogate pairs) while respecting both
 * character/UTF-16 budget and UTF-8 byte ceiling (BUG-002, BUG-025, BUG-076).
 */
function truncateCodePoints(str: string, maxChars: number, maxUtf8Bytes = 220): string {
  if (!str) return str;
  const checkChars = maxChars > 0;
  const checkBytes = maxUtf8Bytes > 0;
  if (!checkChars && !checkBytes) return str;
  const useUtf16Units = typeof process !== 'undefined' && process.platform === 'win32';
  let out = '';
  let charCount = 0;
  let byteCount = 0;
  const iter: Iterable<string> = GRAPHEME_SEGMENTER
    ? (function* () {
        for (const seg of GRAPHEME_SEGMENTER.segment(str)) {
          yield seg.segment;
        }
      })()
    : str;
  for (const unit of iter) {
    const unitChars = useUtf16Units ? unit.length : 1;
    if (checkChars && charCount + unitChars > maxChars) break;
    const unitBytes = utf8ByteLength(unit);
    if (checkBytes && byteCount + unitBytes > maxUtf8Bytes) break;
    out += unit;
    charCount += unitChars;
    byteCount += unitBytes;
  }
  return out;
}

/** O(N) edge character trimmer that avoids polynomial regex backtracking (BUG-002). */
function trimEdgeChars(str: string, pred: (code: number) => boolean): string {
  let start = 0;
  let end = str.length;
  while (start < end && pred(str.charCodeAt(start))) start += 1;
  while (end > start && pred(str.charCodeAt(end - 1))) end -= 1;
  return start === 0 && end === str.length ? str : str.slice(start, end);
}

function isSlashChar(code: number): boolean {
  return code === 47 /* / */ || code === 92 /* \ */;
}

function isEpisodeSepChar(code: number): boolean {
  return (
    isTokenTrimChar(code) ||
    code === 0x00b7 /* · */
  );
}

function isPrefixTailTrimChar(code: number): boolean {
  return isEpisodeSepChar(code) || (code >= 48 && code <= 57);
}

function isTokenTrimChar(code: number): boolean {
  return (
    code === 95 /* _ */ ||
    code === 45 /* - */ ||
    code === 46 /* . */ ||
    code === 32 ||
    code === 9 ||
    code === 10 ||
    code === 13 ||
    code === 160 ||
    code === 0x3000
  );
}

function isDecorationTrimChar(code: number): boolean {
  return (
    code === 95 /* _ */ ||
    code === 45 /* - */ ||
    code === 32 ||
    code === 9 ||
    code === 10 ||
    code === 13 ||
    code === 160 ||
    code === 0x3000
  );
}

function cleanRawToken(raw: string): string {
  // Trim edge separators linearly BEFORE capping length so long leading runs don't erase real text (BUG-002)
  const edgeTrimmed = trimEdgeChars(raw ?? '', isTokenTrimChar);
  const bounded = edgeTrimmed.length > 8192 ? truncateCodePoints(edgeTrimmed, 8192, 0) : edgeTrimmed;
  let clean = bounded.trim().replace(VIDEO_EXT_RE, '');
  // Strip ASCII control characters (0x00-0x1F, 0x7F)
  clean = clean.replace(/[\x00-\x1f\x7f]+/g, '');
  // Replace OS-illegal characters, middle dots, bullets and whitespace with underscore
  clean = clean.replace(/[\\/:?%*|"<>·•\s]+/g, '_');
  // Collapse repeated underscores and trim edges linearly (O(N), zero ReDoS)
  clean = trimEdgeChars(clean.replace(/_+/g, '_'), isTokenTrimChar);
  if (clean === '.' || clean === '..') clean = '';
  return clean;
}

/**
 * Pure cross-platform path joiner for UI display previews (no node:path required).
 */
export function joinDisplayPath(base: string, ...segments: string[]): string {
  const cleanBase = base.trim();
  const sep = cleanBase.includes('\\') && !cleanBase.includes('/') ? '\\' : '/';
  const sepCode = sep.charCodeAt(0);
  const isPosixRoot = cleanBase.length > 0 && trimEdgeChars(cleanBase, (c) => c === 47).length === 0;
  const driveRootMatch =
    cleanBase.length >= 2 &&
    /^[a-zA-Z]:/.test(cleanBase) &&
    trimEdgeChars(cleanBase.slice(2), isSlashChar).length === 0
      ? cleanBase.slice(0, 2)
      : null;
  let normalizedBase = cleanBase;
  if (isPosixRoot) {
    normalizedBase = '/';
  } else if (driveRootMatch) {
    normalizedBase = `${driveRootMatch}${sep}`;
  } else {
    let end = cleanBase.length;
    while (end > 0 && isSlashChar(cleanBase.charCodeAt(end - 1))) end -= 1;
    normalizedBase = end === cleanBase.length ? cleanBase : cleanBase.slice(0, end);
  }
  const parts = segments
    .map((s) => {
      const normalized = s.trim().replace(/[\\/]+/g, sep);
      return trimEdgeChars(normalized, (c) => c === sepCode);
    })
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
  if (clean) {
    const capChars = maxChars > 0 ? maxChars : 0;
    clean = trimEdgeChars(truncateCodePoints(clean, capChars, 220), isTokenTrimChar);
    if (!clean) {
      clean = safeFallback
        ? trimEdgeChars(truncateCodePoints(safeFallback, capChars, 220), isTokenTrimChar) || '成片'
        : '';
    }
  }
  if (clean && WINDOWS_RESERVED_NAME_RE.test(clean)) {
    const prefixed = truncateCodePoints(`_${clean}`, maxChars > 0 ? maxChars : 0, 220);
    // Strip trailing dots/spaces/separators only (preserving leading '_' escape prefix — QA-P1-20)
    let end = prefixed.length;
    while (end > 1 && isTokenTrimChar(prefixed.charCodeAt(end - 1))) {
      end -= 1;
    }
    clean = end > 1 ? prefixed.slice(0, end) : '_file';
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
const DUPLICATE_STAGE_SUFFIXES = [
  '待加特效',
  '多层特效',
  '特效包装',
  '特效成片',
  '特效',
  '混剪成品',
  '高光混剪',
  '拼接成片',
  '拼接投放'
];

function stripTrailingTaggedSuffix(s: string, suffixLower: string, minRemain = 0): string {
  const sLower = s.toLowerCase();
  if (!sLower.endsWith(suffixLower)) return s;
  const beforeEnd = s.length - suffixLower.length;
  if (beforeEnd <= 0) return s;
  let cut = beforeEnd;
  while (cut > 0 && isDecorationTrimChar(s.charCodeAt(cut - 1))) cut -= 1;
  if (cut === beforeEnd) return s; // no separator before suffix
  const candidate = s.slice(0, cut);
  if (minRemain > 0 && candidate.trim().length < minRemain) return s;
  return candidate;
}

export function stripExportDecorations(
  rawStem: string,
  options?: {
    projectName?: string;
    extraSuffixes?: string[];
    maxChars?: number;
    fallback?: string;
  }
): string {
  const edgeTrimmed = trimEdgeChars(rawStem ?? '', isDecorationTrimChar);
  const rawBounded = edgeTrimmed.length > 8192 ? truncateCodePoints(edgeTrimmed, 8192, 0) : edgeTrimmed;
  let s = rawBounded.trim().replace(VIDEO_EXT_RE, '');
  const cleanProj = options?.projectName
    ? sanitizeNameSegment(options.projectName, 48, '')
    : '';
  const shortProj = options?.projectName
    ? sanitizeNameSegment(options.projectName, 18, '')
    : '';
  const rawProj = truncateCodePoints((options?.projectName ?? '').trim(), 128, 0);
  const projectPrefixes = Array.from(
    new Set([cleanProj, shortProj, rawProj].filter(Boolean))
  ).sort((a, b) => b.length - a.length);
  const extraClean = (options?.extraSuffixes ?? [])
    .map((x) => sanitizeNameSegment(x, 32, ''))
    .filter(Boolean);

  for (let pass = 0; pass < 5; pass++) {
    const before = s;
    s = trimEdgeChars(s, isDecorationTrimChar);

    // Strip leading project name prefix (O(N), zero backtracking)
    for (const prefix of projectPrefixes) {
      const pLower = prefix.toLowerCase();
      if (s.length > prefix.length && s.slice(0, prefix.length).toLowerCase() === pLower) {
        let idx = prefix.length;
        while (idx < s.length && (isDecorationTrimChar(s.charCodeAt(idx)) || s.charCodeAt(idx) === 0x00b7)) {
          idx += 1;
        }
        if (idx > prefix.length) {
          const rest = s.slice(idx);
          if (rest.trim().length >= 2) {
            s = rest;
          }
        }
      }
    }

    // Strip leading batch index (e.g. `01_` or `001_`) when meaningful stem remains
    const idxRe = /^\d{2,3}[_\-](?=.{2,})/;
    if (idxRe.test(s)) {
      const stripped = s.replace(idxRe, '');
      if (!/^\d{2,3}(?:$|[_\-])/.test(stripped)) {
        s = stripped;
      }
    }

    // Strip trailing duration tag like `_58s` or `-32s` in O(1) from the end (BUG-002)
    if (s.length >= 3 && (s.charCodeAt(s.length - 1) === 115 || s.charCodeAt(s.length - 1) === 83)) {
      let dStart = s.length - 1;
      while (dStart > 0 && dStart > s.length - 5) {
        const c = s.charCodeAt(dStart - 1);
        if (c >= 48 && c <= 57) dStart -= 1;
        else break;
      }
      if (dStart < s.length - 1 && dStart > 0 && isDecorationTrimChar(s.charCodeAt(dStart - 1))) {
        let sepStart = dStart;
        while (sepStart > 0 && isDecorationTrimChar(s.charCodeAt(sepStart - 1))) sepStart -= 1;
        if (sepStart < dStart) {
          s = s.slice(0, sepStart);
        }
      }
    }

    // Strip trailing duplicate stage tags in O(N)
    for (const tag of DUPLICATE_STAGE_SUFFIXES) {
      s = stripTrailingTaggedSuffix(s, tag);
    }

    // Strip matching custom suffixes (e.g. template name already appended)
    for (const suf of extraClean) {
      s = stripTrailingTaggedSuffix(s, suf.toLowerCase(), 2);
    }

    s = trimEdgeChars(s, isDecorationTrimChar);
    if (s === before) break;
  }

  return sanitizeNameSegment(s, options?.maxChars ?? 44, options?.fallback ?? '成片');
}

function capStemWithTail(parts: string[], maxTotalChars = 96): string {
  // Keep UTF-8 bytes <= 220 so `<stem>.mp4` + `_99` counter ALWAYS fits <= 255 bytes on Linux ext4 (BUG-025)
  const MAX_STEM_UTF8_BYTES = 220;
  const cleanParts = parts.filter(Boolean);
  const full = cleanParts.join('_');
  if (Array.from(full).length <= maxTotalChars && utf8ByteLength(full) <= MAX_STEM_UTF8_BYTES) {
    return full;
  }

  // Preserve the first segment (project/index) and last segment (duration tag) when truncating
  const last = cleanParts[cleanParts.length - 1] ?? '';
  const hasDurTail = /^\d+s$/i.test(last);
  if (hasDurTail && cleanParts.length >= 2) {
    const lastChars = Array.from(last).length;
    const lastBytes = utf8ByteLength(last);
    const headCharBudget = Math.max(12, maxTotalChars - lastChars - 1);
    const headByteBudget = Math.max(24, MAX_STEM_UTF8_BYTES - lastBytes - 1);
    const rawHead = cleanParts.slice(0, -1).join('_');
    const head = trimEdgeChars(
      truncateCodePoints(rawHead, headCharBudget, headByteBudget),
      isTokenTrimChar
    );
    return head ? `${head}_${last}` : last;
  }
  return (
    trimEdgeChars(truncateCodePoints(full, maxTotalChars, MAX_STEM_UTF8_BYTES), isTokenTrimChar) ||
    '成片'
  );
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
  const normalized = (filePath ?? '').replace(/\\/g, '/');
  let end = normalized.length;
  while (end > 0 && normalized.charCodeAt(end - 1) === 47) end -= 1;
  return (end === normalized.length ? normalized : normalized.slice(0, end)).split('/').filter(Boolean);
}

const TRAILING_EPISODE_TOKEN_RE =
  /^(?:第\s*\d+\s*[集话回期]|S\d{1,2}E\d{1,3}|EP?\s*\d{1,4}|\d{1,3}\s*[集话回]|[\(\[（【]\d{1,3}[\)\]）】]|\d{1,3})$/i;

function stripEpisodeMarkersFromStem(rawStem: string): string {
  const edgeTrimmed = trimEdgeChars(rawStem ?? '', isEpisodeSepChar);
  const bounded = edgeTrimmed.length > 4096 ? truncateCodePoints(edgeTrimmed, 4096, 0) : edgeTrimmed;
  let s = bounded.trim().replace(VIDEO_EXT_RE, '');
  // Linear O(N) tail scan to strip trailing episode tokens like `_EP01`, `-第01集`, ` S01E02`, ` 01`, `(1)` (BUG-002)
  for (let pass = 0; pass < 8; pass += 1) {
    let end = s.length;
    while (end > 0 && isEpisodeSepChar(s.charCodeAt(end - 1))) end -= 1;
    if (end !== s.length) s = s.slice(0, end);
    if (!s) break;
    // Find last separator boundary before trailing token
    let sepIdx = s.length - 1;
    while (sepIdx >= 0 && !isEpisodeSepChar(s.charCodeAt(sepIdx))) sepIdx -= 1;
    if (sepIdx >= 0) {
      const tailToken = s.slice(sepIdx + 1);
      if (tailToken && TRAILING_EPISODE_TOKEN_RE.test(tailToken)) {
        let cut = sepIdx;
        while (cut > 0 && isEpisodeSepChar(s.charCodeAt(cut - 1))) cut -= 1;
        s = s.slice(0, cut);
        continue;
      }
    }
    break;
  }
  // Also strip attached suffix like `剧名第01集` or `剧名EP01` (bounded small tail only)
  const tailWindowStart = Math.max(0, s.length - 32);
  const tailSlice = s.slice(tailWindowStart);
  const strippedTail = tailSlice.replace(
    /(?:第\s*\d+\s*[集话回期]|(?<![A-Za-z0-9])S\d{1,2}E\d{1,3}|(?<![A-Za-z0-9])EP?\s*\d{1,4})$/i,
    ''
  );
  if (strippedTail.length !== tailSlice.length) {
    s = (s.slice(0, tailWindowStart) + strippedTail).trim();
  }
  // Strip leading episode tokens like `EP01_` or `第01集_`
  const headWindowEnd = Math.min(s.length, 32);
  const headSlice = s.slice(0, headWindowEnd);
  const leadMatch = /^(?:第\s*\d+\s*[集话回期]|S\d{1,2}E\d{1,3}|EP?\s*\d{1,4})([\s_\-·.]+)/i.exec(
    headSlice
  );
  if (leadMatch) {
    let idx = leadMatch[0].length;
    while (idx < s.length && isEpisodeSepChar(s.charCodeAt(idx))) idx += 1;
    s = s.slice(idx).trim();
  }
  s = trimEdgeChars(s, isEpisodeSepChar);
  if (!s || /^\d+$/.test(s) || s.length < 2) return '';
  return s;
}

function longestCommonPrefix(strings: string[]): string {
  if (strings.length === 0) return '';
  // Compare by complete Unicode grapheme clusters/code points so shared high-surrogate Emojis never split (BUG-002, BUG-025)
  const splitUnits = (s: string): string[] => {
    const capped = s.length > 4096 ? truncateCodePoints(s, 4096, 0) : s;
    if (GRAPHEME_SEGMENTER) {
      return Array.from(GRAPHEME_SEGMENTER.segment(capped), (seg) => seg.segment);
    }
    return Array.from(capped);
  };
  let prefixUnits = splitUnits(strings[0]);
  for (let i = 1; i < strings.length; i++) {
    const curUnits = splitUnits(strings[i]);
    let j = 0;
    const maxLen = Math.min(prefixUnits.length, curUnits.length);
    while (j < maxLen && prefixUnits[j] === curUnits[j]) j++;
    prefixUnits = prefixUnits.slice(0, j);
    if (prefixUnits.length === 0) break;
  }
  const joined = prefixUnits.join('');
  let end = joined.length;
  while (end > 0 && isPrefixTailTrimChar(joined.charCodeAt(end - 1))) end -= 1;
  return (end === joined.length ? joined : joined.slice(0, end)).trim();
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
      return truncateCodePoints(leaf, 40, 120).trim();
    }
    const parentIdx = parts.length - 2;
    const parent = parts[parentIdx] ?? '';
    if (
      SUBCONTAINER_GENERIC_FOLDERS.has(leaf.trim().toLowerCase()) &&
      parent &&
      !isGenericFolderName(parent) &&
      !isUserHomeSegment(parts, parentIdx)
    ) {
      return truncateCodePoints(parent, 40, 120).trim();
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
    return truncateCodePoints(uniqueParents[0], 40, 120).trim();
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
      return truncateCodePoints(uniqueGrand[0], 40, 120).trim();
    }
  }

  // 3. Fallback: extract drama title from filename stems after stripping episode tags
  const cleanedStems = parentSets
    .map((p) => stripEpisodeMarkersFromStem(p.stem))
    .filter(Boolean);
  if (cleanedStems.length === 0) return null;

  const uniqueStems = Array.from(new Set(cleanedStems));
  if (uniqueStems.length === 1) {
    return truncateCodePoints(uniqueStems[0], 40, 120).trim();
  }

  const lcp = longestCommonPrefix(cleanedStems);
  if (lcp.length >= 2 && !isGenericFolderName(lcp)) {
    return truncateCodePoints(lcp, 40, 120).trim();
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

/**
 * Computes a safe filename/subfolder character budget that stays under Windows MAX_PATH (260 chars)
 * when combined with `parentDir` and reserved suffix bytes (BUG-076).
 */
export function computeSafeExportNameBudget(
  parentDir: string,
  suffixReserveChars: number,
  defaultMaxChars: number,
  platform: string = typeof process !== 'undefined' ? process.platform : 'darwin'
): number {
  if (platform !== 'win32') return defaultMaxChars;
  // Windows legacy MAX_PATH is 260 (259 usable + NUL); reserve 18 chars so even 16-char staging files stay safely under 260 (BUG-076)
  const WIN_SAFE_PATH_LIMIT = 240;
  const dirLen = (parentDir ?? '').length + 1;
  const remaining = WIN_SAFE_PATH_LIMIT - dirLen - Math.max(0, suffixReserveChars);
  return Math.max(6, Math.min(defaultMaxChars, remaining));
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
