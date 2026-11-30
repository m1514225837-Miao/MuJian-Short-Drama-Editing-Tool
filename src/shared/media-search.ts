import type { LocalMediaFile, MediaAssetKind } from './types';

// ============================================================================
// Zero-Dependency Mandarin Pinyin Initials & Common Full-Pinyin Engine
// ============================================================================

const zhCollator = new Intl.Collator('zh-CN', { sensitivity: 'base' });

// Standard Mandarin pinyin initial boundaries (sorted in zh-CN pinyin order)
const PINYIN_BOUNDARIES: Array<[string, string]> = [
  ['a', '吖'],
  ['b', '八'],
  ['c', '嚓'],
  ['d', '哒'],
  ['e', '妸'],
  ['f', '发'],
  ['g', '旮'],
  ['h', '哈'],
  ['j', '丌'],
  ['k', '咔'],
  ['l', '垃'],
  ['m', '妈'],
  ['n', '拿'],
  ['o', '喔'],
  ['p', '趴'],
  ['q', '七'],
  ['r', '呥'],
  ['s', '仨'],
  ['t', '他'],
  ['w', '挖'],
  ['x', '夕'],
  ['y', '丫'],
  ['z', '匝']
];

// High-frequency short-drama / effects vocabulary full-pinyin dictionary (supports polyphones)
const COMMON_CHAR_PINYIN: Record<string, string[]> = {
  金: ['jin'],
  币: ['bi'],
  雨: ['yu'],
  到: ['dao'],
  账: ['zhang'],
  动: ['dong'],
  画: ['hua'],
  银: ['yin'],
  行: ['hang', 'xing'],
  页: ['ye'],
  面: ['mian'],
  钱: ['qian'],
  包: ['bao'],
  倒: ['dao'],
  计: ['ji'],
  时: ['shi'],
  免: ['mian'],
  责: ['ze'],
  声: ['sheng'],
  明: ['ming'],
  打: ['da'],
  码: ['ma'],
  遮: ['zhe'],
  罩: ['zhao'],
  美: ['mei'],
  区: ['qu'],
  巴: ['ba'],
  西: ['xi'],
  印: ['yin'],
  尼: ['ni'],
  欧: ['ou'],
  洲: ['zhou'],
  中: ['zhong'],
  文: ['wen'],
  透: ['tou'],
  绿: ['lv', 'lu'],
  幕: ['mu'],
  黑: ['hei'],
  底: ['di'],
  音: ['yin'],
  效: ['xiao'],
  特: ['te'],
  剧: ['ju'],
  情: ['qing'],
  素: ['su'],
  材: ['cai'],
  视: ['shi'],
  频: ['pin'],
  图: ['tu'],
  片: ['pian'],
  弹: ['tan', 'dan'],
  窗: ['chuang'],
  横: ['heng'],
  幅: ['fu'],
  纸: ['zhi'],
  钞: ['chao'],
  元: ['yuan'],
  爆: ['bao'],
  款: ['kuan'],
  发: ['fa'],
  提: ['ti'],
  现: ['xian'],
  领: ['ling'],
  奖: ['jiang'],
  励: ['li'],
  余: ['yu'],
  额: ['e'],
  零: ['ling'],
  微: ['wei'],
  信: ['xin'],
  支: ['zhi'],
  付: ['fu'],
  宝: ['bao'],
  通: ['tong'],
  道: ['dao'],
  知: ['zhi'],
  示: ['shi'],
  叮: ['ding'],
  咚: ['dong'],
  收: ['shou'],
  口: ['kou'],
  播: ['bo'],
  录: ['lu'],
  屏: ['ping'],
  霸: ['ba'],
  总: ['zong'],
  逆: ['ni'],
  袭: ['xi'],
  豪: ['hao'],
  门: ['men'],
  脸: ['lian'],
  爽: ['shuang'],
  悬: ['xuan'],
  念: ['nian'],
  甜: ['tian'],
  宠: ['chong'],
  集: ['ji'],
  第: ['di'],
  核: ['he'],
  验: ['yan'],
  贴: ['tie'],
  顶: ['ding'],
  居: ['ju'],
  部: ['bu'],
  抠: ['kou'],
  像: ['xiang'],
  滤: ['lv', 'lu'],
  色: ['se'],
  转: ['zhuan'],
  场: ['chang'],
  闪: ['shan'],
  光: ['guang'],
  红: ['hong'],
  手: ['shou'],
  势: ['shi'],
  引: ['yin'],
  导: ['dao'],
  下: ['xia'],
  载: ['zai'],
  主: ['zhu'],
  妇: ['fu'],
  骑: ['qi'],
  店: ['dian'],
  工: ['gong'],
  人: ['ren'],
  全: ['quan'],
  竖: ['shu'],
  标: ['biao'],
  角: ['jiao'],
  字: ['zi']
};

const initialCache = new Map<string, string>();

function isCJKChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return code >= 0x4e00 && code <= 0x9fff;
}

export function getChineseInitial(ch: string): string {
  if (!ch) return '';
  const cached = initialCache.get(ch);
  if (cached !== undefined) return cached;

  const known = COMMON_CHAR_PINYIN[ch];
  if (known && known.length > 0) {
    const init = known[0][0];
    initialCache.set(ch, init);
    return init;
  }

  if (!isCJKChar(ch)) {
    const low = ch.toLowerCase();
    initialCache.set(ch, low);
    return low;
  }

  let matched = '';
  for (let i = PINYIN_BOUNDARIES.length - 1; i >= 0; i--) {
    if (zhCollator.compare(ch, PINYIN_BOUNDARIES[i][1]) >= 0) {
      matched = PINYIN_BOUNDARIES[i][0];
      break;
    }
  }
  initialCache.set(ch, matched);
  return matched;
}

export function getChineseInitials(ch: string): string[] {
  if (!ch) return [];
  const known = COMMON_CHAR_PINYIN[ch];
  if (known && known.length > 0) {
    return Array.from(new Set(known.map((py) => py[0]).filter(Boolean)));
  }
  const single = getChineseInitial(ch);
  return single ? [single] : [];
}

export function toPinyinInitials(text: string): string {
  let out = '';
  for (const ch of text) {
    if (isCJKChar(ch)) {
      out += getChineseInitial(ch);
    } else if (/[a-zA-Z0-9]/.test(ch)) {
      out += ch.toLowerCase();
    }
  }
  return out;
}

const MAX_PINYIN_VARIANTS_CACHE = 8000;
const initialVariantsCache = new Map<string, string[]>();
const fullVariantsCache = new Map<string, string[]>();

function putBoundedPinyinCache(cache: Map<string, string[]>, key: string, val: string[]): string[] {
  if (cache.size >= MAX_PINYIN_VARIANTS_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, val);
  return val;
}

export function toPinyinInitialVariants(text: string): string[] {
  const cached = initialVariantsCache.get(text);
  if (cached) return cached;
  let variants = [''];
  for (const ch of text) {
    if (isCJKChar(ch)) {
      const inits = getChineseInitials(ch);
      if (inits.length > 1) {
        const next: string[] = [];
        for (const base of variants) {
          for (const init of inits) {
            if (next.length < 16) next.push(base + init);
          }
        }
        variants = next;
      } else if (inits.length === 1) {
        variants = variants.map((v) => v + inits[0]);
      }
    } else if (/[a-zA-Z0-9]/.test(ch)) {
      const low = ch.toLowerCase();
      variants = variants.map((v) => v + low);
    }
  }
  return putBoundedPinyinCache(initialVariantsCache, text, variants);
}

export function toFullPinyinVariants(text: string): string[] {
  const cached = fullVariantsCache.get(text);
  if (cached) return cached;
  let variants = [''];
  for (const ch of text) {
    if (isCJKChar(ch)) {
      const pys = COMMON_CHAR_PINYIN[ch];
      if (pys && pys.length > 0) {
        const next: string[] = [];
        for (const base of variants) {
          for (const py of pys) {
            if (next.length < 8) next.push(base + py);
          }
        }
        variants = next;
      } else {
        const init = getChineseInitial(ch);
        variants = variants.map((v) => v + init);
      }
    } else if (/[a-zA-Z0-9]/.test(ch)) {
      const low = ch.toLowerCase();
      variants = variants.map((v) => v + low);
    }
  }
  return putBoundedPinyinCache(fullVariantsCache, text, variants);
}

export function matchesTextOrPinyin(target: string, token: string): boolean {
  const q = token.trim().toLowerCase();
  if (!q) return true;
  if (!target) return false;

  const lowTarget = target.toLowerCase();
  if (lowTarget.includes(q)) return true;

  // Only run pinyin matching when query contains ASCII letters
  if (/^[a-z0-9]+$/.test(q)) {
    const initialVariants = toPinyinInitialVariants(target);
    if (initialVariants.some((v) => v.includes(q))) return true;
    const fullVariants = toFullPinyinVariants(target);
    if (fullVariants.some((v) => v.includes(q))) return true;
  }
  return false;
}

// ============================================================================
// Structured Query Parsing, Filtering, Highlighting & Sorting
// ============================================================================

export type MediaSortBy = 'modifiedAt' | 'name' | 'size' | 'duration';
export type MediaSortDir = 'asc' | 'desc';
export type TagMatchMode = 'all' | 'any';

export interface SearchableMediaEntry {
  file: LocalMediaFile;
  tags: string[];
  duration?: number;
  displayName?: string;
  extraSearchTexts?: string[];
}

const KIND_ALIASES: Record<MediaAssetKind, string[]> = {
  video: ['video', 'vid', '视频', 'sp', 'shipin'],
  image: ['image', 'img', 'pic', '图片', '图', 'tp', 'tupian'],
  audio: ['audio', 'sfx', 'sound', '音频', '音效', '声音', 'yp', 'yx', 'yinpin', 'yinxiao'],
  font: ['font', 'fonts', '字体', '字库', 'zt', 'ziti', 'ttf', 'otf', 'woff', 'woff2']
};

const MAX_SEARCH_QUERY_CHARS = 400;
const MAX_SEARCH_TOKENS = 16;
const MAX_SINGLE_TOKEN_CHARS = 64;

export function parseSearchTokens(rawQuery: string): {
  tagTokens: string[];
  textTokens: string[];
} {
  if (typeof rawQuery !== 'string' || !rawQuery) {
    return { tagTokens: [], textTokens: [] };
  }
  // Cap & deduplicate pasted search input to prevent O(|tokens|*|items|) clipboard-paste freezes (CHAOS-09)
  const bounded = rawQuery.slice(0, MAX_SEARCH_QUERY_CHARS).trim();
  if (!bounded) return { tagTokens: [], textTokens: [] };
  const parts = bounded
    .split(/\s+/)
    .map((p) => p.trim())
    .filter(Boolean);

  const tagTokens: string[] = [];
  const textTokens: string[] = [];
  const seenTags = new Set<string>();
  const seenText = new Set<string>();
  for (const part of parts) {
    if (tagTokens.length + textTokens.length >= MAX_SEARCH_TOKENS) break;
    if (part.startsWith('#') && part.length > 1) {
      const tok = part.slice(1, 1 + MAX_SINGLE_TOKEN_CHARS).toLowerCase();
      if (tok && !seenTags.has(tok)) {
        seenTags.add(tok);
        tagTokens.push(tok);
      }
    } else if (part !== '#') {
      const tok = part.slice(0, MAX_SINGLE_TOKEN_CHARS).toLowerCase();
      if (tok && !seenText.has(tok)) {
        seenText.add(tok);
        textTokens.push(tok);
      }
    }
  }
  return { tagTokens, textTokens };
}

function matchesParsedMediaSearch(
  entry: SearchableMediaEntry,
  tagTokens: string[],
  textTokens: string[]
): boolean {
  if (tagTokens.length === 0 && textTokens.length === 0) return true;

  for (const tt of tagTokens) {
    if (!entry.tags.some((tag) => matchesTextOrPinyin(tag, tt))) {
      return false;
    }
  }

  for (const tok of textTokens) {
    const ext = entry.file.fileExtension.toLowerCase();
    const hitFile = matchesTextOrPinyin(entry.file.fileName, tok);
    const hitDisplay = entry.displayName ? matchesTextOrPinyin(entry.displayName, tok) : false;
    const hitExtra = entry.extraSearchTexts
      ? entry.extraSearchTexts.some((t) => matchesTextOrPinyin(t, tok))
      : false;
    const hitFolder =
      matchesTextOrPinyin(entry.file.folderLabel, tok) ||
      matchesTextOrPinyin(entry.file.folderRelativePath, tok);
    const hitExt = ext === tok || (tok.length >= 2 && ext.startsWith(tok));
    const hitTag = entry.tags.some((tag) => matchesTextOrPinyin(tag, tok));
    const hitKind = (KIND_ALIASES[entry.file.kind] ?? []).includes(tok);

    if (!hitFile && !hitDisplay && !hitExtra && !hitFolder && !hitExt && !hitTag && !hitKind) {
      return false;
    }
  }

  return true;
}

export function matchesMediaSearch(entry: SearchableMediaEntry, rawQuery: string): boolean {
  const { tagTokens, textTokens } = parseSearchTokens(rawQuery);
  return matchesParsedMediaSearch(entry, tagTokens, textTokens);
}

export function filterMediaEntries<T extends SearchableMediaEntry>(
  entries: T[],
  params: {
    query: string;
    selectedFolder: string;
    searchScope: 'section' | 'folder';
    selectedTags: string[];
    tagMatchMode: TagMatchMode;
    kindFilter: 'all' | MediaAssetKind;
  }
): T[] {
  const parsed = parseSearchTokens(params.query);
  const hasQuery = parsed.tagTokens.length > 0 || parsed.textTokens.length > 0;
  const enforceFolder = !hasQuery || params.searchScope === 'folder';

  return entries.filter((entry) => {
    if (enforceFolder && params.selectedFolder) {
      const rel = entry.file.folderRelativePath;
      if (rel !== params.selectedFolder && !rel.startsWith(`${params.selectedFolder}/`)) {
        return false;
      }
    }

    if (params.kindFilter !== 'all' && entry.file.kind !== params.kindFilter) {
      return false;
    }

    if (params.selectedTags.length > 0) {
      if (params.tagMatchMode === 'all') {
        if (!params.selectedTags.every((t) => entry.tags.includes(t))) return false;
      } else {
        if (!params.selectedTags.some((t) => entry.tags.includes(t))) return false;
      }
    }

    if (hasQuery && !matchesParsedMediaSearch(entry, parsed.tagTokens, parsed.textTokens)) {
      return false;
    }

    return true;
  });
}

const naturalCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function naturalCompare(a: string, b: string): number {
  return naturalCollator.compare(a, b);
}

export function sortMediaEntries<T extends SearchableMediaEntry>(
  entries: T[],
  sortBy: MediaSortBy,
  sortDir: MediaSortDir
): T[] {
  const dir = sortDir === 'asc' ? 1 : -1;
  return [...entries].sort((a, b) => {
    let cmp = 0;
    switch (sortBy) {
      case 'name':
        cmp = naturalCompare(a.displayName || a.file.fileName, b.displayName || b.file.fileName);
        break;
      case 'size':
        cmp = a.file.fileSizeBytes - b.file.fileSizeBytes;
        break;
      case 'duration':
        cmp = (a.duration ?? 0) - (b.duration ?? 0);
        break;
      case 'modifiedAt':
      default:
        cmp = a.file.modifiedAt - b.file.modifiedAt;
        break;
    }
    if (cmp !== 0) return cmp * dir;
    return naturalCompare(a.file.fileName, b.file.fileName);
  });
}

export interface HighlightSegment {
  text: string;
  hit: boolean;
}

/**
 * Splits display text into highlighted/plain spans for direct substring OR pinyin-initial hits.
 */
export function buildHighlightSegments(text: string, rawQuery: string): HighlightSegment[] {
  if (!text) return [];
  const { tagTokens, textTokens } = parseSearchTokens(rawQuery);
  const tokens = [...textTokens, ...tagTokens].filter((t) => t.length > 0);
  if (tokens.length === 0) return [{ text, hit: false }];

  const chars = Array.from(text);
  const lowerChars = chars.map((ch) => ch.toLowerCase());
  const hitMask = new Array<boolean>(chars.length).fill(false);

  for (const tok of tokens) {
    const tokChars = Array.from(tok.toLowerCase());
    if (tokChars.length === 0) continue;

    // 1. Direct substring match on code points (safe for surrogate pairs / emoji)
    let directMatched = false;
    for (let i = 0; i <= lowerChars.length - tokChars.length; i++) {
      let ok = true;
      for (let j = 0; j < tokChars.length; j++) {
        if (lowerChars[i + j] !== tokChars[j]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        directMatched = true;
        for (let j = 0; j < tokChars.length; j++) {
          hitMask[i + j] = true;
        }
      }
    }

    // 2. Pinyin-initial match span fallback (supporting polyphones)
    if (!directMatched && /^[a-z0-9]+$/.test(tok)) {
      const charInitials: Array<{ chIdx: number; inits: string[] }> = [];
      for (let i = 0; i < chars.length; i++) {
        const ch = chars[i];
        if (isCJKChar(ch)) {
          const inits = getChineseInitials(ch);
          if (inits.length > 0) charInitials.push({ chIdx: i, inits });
        } else if (/[a-zA-Z0-9]/.test(ch)) {
          charInitials.push({ chIdx: i, inits: [ch.toLowerCase()] });
        }
      }
      for (let start = 0; start <= charInitials.length - tokChars.length; start++) {
        let ok = true;
        for (let j = 0; j < tokChars.length; j++) {
          if (!charInitials[start + j].inits.includes(tokChars[j])) {
            ok = false;
            break;
          }
        }
        if (ok) {
          for (let j = 0; j < tokChars.length; j++) {
            hitMask[charInitials[start + j].chIdx] = true;
          }
          break;
        }
      }
    }
  }

  const segments: HighlightSegment[] = [];
  for (let i = 0; i < chars.length; i++) {
    const prev = segments[segments.length - 1];
    if (prev && prev.hit === hitMask[i]) {
      prev.text += chars[i];
    } else {
      segments.push({ text: chars[i], hit: hitMask[i] });
    }
  }
  return segments;
}
