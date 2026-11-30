import type { NarrativeRole, Source } from './types';
import { pathParentName, pathStem } from './theme';

export const EpisodeParser = {
  patterns: [
    /(?:^|[^a-z0-9])(?:ep|episode)[\s._-]*0*([1-9]\d{0,3})(?![a-z0-9])/i,
    /第\s*0*([1-9]\d{0,3})\s*[集话期节回]/,
    /(?:^|[^a-z0-9])s\d{1,2}e0*([1-9]\d{0,3})(?![a-z0-9])/i,
    /(?:^|[^a-z0-9])e0*([1-9]\d{0,3})(?![a-z0-9])/i
  ],
  trailingPattern: /(?:^|[\s._-]+)0*([1-9]\d{0,2})$/,
  rejectedNumbers: new Set([264, 265, 360, 480]),

  parse(rawName: string): number | null {
    const trimmed = rawName.trim();
    if (!trimmed) return null;
    for (const re of this.patterns) {
      const m = re.exec(trimmed);
      if (m && m[1]) {
        const val = Number.parseInt(m[1], 10);
        if (Number.isFinite(val) && val >= 1) return val;
      }
    }
    const tm = this.trailingPattern.exec(trimmed);
    if (tm && tm[1]) {
      const val = Number.parseInt(tm[1], 10);
      if (Number.isFinite(val) && val >= 1 && val <= 500 && !this.rejectedNumbers.has(val)) {
        return val;
      }
    }
    return null;
  }
};

export const NarrativeRoleResolver = {
  resolve(raw: string | null | undefined, kind: string, reason: string, score: number): NarrativeRole {
    if (raw) {
      const cleaned = raw.trim().toLowerCase();
      if (
        cleaned === 'hook' ||
        cleaned === 'conflict' ||
        cleaned === 'climax' ||
        cleaned === 'cliffhanger' ||
        cleaned === 'resolution'
      ) {
        return cleaned;
      }
      if (cleaned.includes('悬念') || cleaned.includes('卡点') || cleaned.includes('cliff')) {
        return 'cliffhanger';
      }
      if (cleaned.includes('结局') || cleaned.includes('收尾') || cleaned.includes('和解') || cleaned.includes('resol')) {
        return 'resolution';
      }
      if (cleaned.includes('钩子') || cleaned.includes('开场') || cleaned.includes('hook')) {
        return 'hook';
      }
      if (cleaned.includes('爽') || cleaned.includes('打脸') || cleaned.includes('反击') || cleaned.includes('climax')) {
        return 'climax';
      }
      if (cleaned.includes('冲突') || cleaned.includes('conflict')) {
        return 'conflict';
      }
    }

    const haystack = `${kind} ${reason}`.toLowerCase();
    for (const kw of ['悬念', '卡点', '危机', '未解', '电话', '惊变', '骤停']) {
      if (haystack.includes(kw)) return 'cliffhanger';
    }
    for (const kw of ['结局', '圆满', '相认', '和解', '真相大白', '大结局']) {
      if (haystack.includes(kw)) return 'resolution';
    }
    for (const kw of ['钩子', '开场', '亮明身份', '亮身份']) {
      if (haystack.includes(kw)) return 'hook';
    }
    for (const kw of ['打脸', '反击', '爆发', '爽', '碾压']) {
      if (haystack.includes(kw)) return 'climax';
    }
    if (score >= 92) return 'climax';
    return 'conflict';
  }
};

export const SourceLanguageHelper = {
  labels: {
    '': '自动识别',
    en: '英语',
    id: '印尼语',
    pt: '葡萄牙语',
    de: '德语',
    zh: '中文'
  } as Record<string, string>,

  forcedLanguageOptions: ['', 'id', 'pt', 'en', 'de', 'zh'] as const,

  normalizeCode(value: string): string {
    const lower = value.trim().toLowerCase();
    switch (lower) {
      case 'english':
        return 'en';
      case 'indonesian':
        return 'id';
      case 'portuguese':
        return 'pt';
      case 'german':
        return 'de';
      case 'chinese':
        return 'zh';
      default:
        return lower;
    }
  },

  displayLanguage(source: Pick<Source, 'languages' | 'audio' | 'through' | 'duration'>): string {
    const distinct = Array.from(new Set(source.languages.map((l) => this.normalizeCode(l)).filter(Boolean)));
    if (distinct.length > 1) return '可能混语';
    if (distinct.length === 1) {
      const first = distinct[0];
      return this.labels[first] ?? first;
    }
    return source.audio == null || source.through >= source.duration ? '无可辨对白' : '待识别';
  },

  sourceRawStem(source: Pick<Source, 'path'>): string {
    return pathStem(source.path);
  },

  sourceDisplayName(source: Pick<Source, 'path' | 'displaySuffix'>): string {
    const stem = pathStem(source.path);
    const suffix = (source.displaySuffix || '').trim();
    return suffix ? `${stem} ${suffix}` : stem;
  },

  normalizedStem(raw: string): string {
    return raw.normalize('NFC').trim().toLowerCase();
  },

  expectedFileSizeBytes(hash: string): number | null {
    const parts = hash.split('-');
    if (parts.length !== 3 || parts[0] !== 'f1') return null;
    if (!/^\d+$/.test(parts[1])) return null;
    const size = Number(parts[1]);
    return Number.isSafeInteger(size) && size >= 0 ? size : null;
  }
};

export const TranslationTarget = {
  presets: [
    { code: 'zh', label: '中文' },
    { code: 'en', label: '英语' },
    { code: 'id', label: '印尼语' },
    { code: 'pt', label: '葡萄牙语' },
    { code: 'es', label: '西班牙语' },
    { code: 'de', label: '德语' },
    { code: 'ja', label: '日语' },
    { code: 'ko', label: '韩语' },
    { code: 'th', label: '泰语' }
  ] as const,

  normalizedCode(input: string): string {
    const cleaned = input.trim();
    if (!cleaned) return 'zh';
    const lower = cleaned.toLowerCase();
    const match = this.presets.find((p) => p.code.toLowerCase() === lower || p.label === cleaned);
    return match ? match.code : lower;
  },

  displayLabel(code: string): string {
    const cleaned = code.trim();
    if (!cleaned) return '中文';
    const lower = cleaned.toLowerCase();
    const match = this.presets.find((p) => p.code.toLowerCase() === lower || p.label === cleaned);
    return match ? match.label : cleaned;
  }
};

export const LayoutMetrics = {
  minimumCenterWidth(params: {
    totalWidth: number;
    totalHeight: number;
    videoWidth: number;
    videoHeight: number;
    overrideAspect?: number | null;
    minLeft?: number;
    minRight?: number;
    splitterWidth?: number;
    stageHeight?: number | null;
    horizontalChrome?: number;
  }): number {
    const minLeft = params.minLeft ?? 240;
    const minRight = params.minRight ?? 300;
    const splitterWidth = params.splitterWidth ?? 8;
    const horizontalChrome = params.horizontalChrome ?? 34;
    const stageAvailH =
      params.stageHeight && params.stageHeight > 0
        ? params.stageHeight
        : Math.max(220, params.totalHeight - 43 - 49 - 28);
    const aspect =
      params.overrideAspect && params.overrideAspect > 0
        ? params.overrideAspect
        : params.videoWidth > 0 && params.videoHeight > 0
          ? params.videoWidth / params.videoHeight
          : 9 / 16;

    const maxPossibleCenter = Math.max(240, params.totalWidth - minLeft - minRight - splitterWidth * 2);
    const fullHeightVideoW = stageAvailH * aspect;
    const rawRequired =
      aspect <= 1.05
        ? Math.ceil(fullHeightVideoW + horizontalChrome)
        : Math.min(
            Math.ceil(fullHeightVideoW + horizontalChrome),
            Math.max(400, Math.floor(maxPossibleCenter * 0.62))
          );
    return Math.min(maxPossibleCenter, Math.max(240, rawRequired));
  },

  resolveSideWidths(params: {
    storedLeft: number;
    storedRight: number;
    minLeft: number;
    minRight: number;
    maxBudget: number;
  }): { left: number; right: number } {
    const minLeft = Number.isFinite(params.minLeft) ? Math.max(0, Math.floor(params.minLeft)) : 0;
    const minRight = Number.isFinite(params.minRight) ? Math.max(0, Math.floor(params.minRight)) : 0;
    const rawBudget = Number.isFinite(params.maxBudget)
      ? Math.floor(params.maxBudget)
      : minLeft + minRight;
    const budget = Math.max(minLeft + minRight, rawBudget);
    const safeStoredLeft = Number.isFinite(params.storedLeft)
      ? Math.floor(params.storedLeft)
      : params.storedLeft === Number.POSITIVE_INFINITY
        ? budget
        : minLeft;
    const safeStoredRight = Number.isFinite(params.storedRight)
      ? Math.floor(params.storedRight)
      : params.storedRight === Number.POSITIVE_INFINITY
        ? budget
        : minRight;
    let lw = Math.max(minLeft, Math.min(budget, safeStoredLeft));
    let rw = Math.max(minRight, Math.min(budget, safeStoredRight));
    if (lw + rw <= budget) {
      return { left: lw, right: rw };
    }
    const excess = lw + rw - budget;
    const leftSlack = Math.max(0, lw - minLeft);
    const rightSlack = Math.max(0, rw - minRight);
    const totalSlack = leftSlack + rightSlack;
    if (totalSlack <= 0) {
      return { left: minLeft, right: minRight };
    }
    const cutLeft = Math.ceil(excess * (leftSlack / totalSlack));
    const cutRight = Math.max(0, excess - cutLeft);
    lw = Math.max(minLeft, lw - cutLeft);
    rw = Math.max(minRight, rw - cutRight);
    // If clamping one side left remaining excess, absorb it from the other side's slack
    const rem = lw + rw - budget;
    if (rem > 0) {
      const extraLeft = Math.min(rem, Math.max(0, lw - minLeft));
      lw -= extraLeft;
      const rem2 = rem - extraLeft;
      if (rem2 > 0) {
        rw = Math.max(minRight, rw - rem2);
      }
    }
    return { left: lw, right: rw };
  },

  clampDragSideWidth(params: {
    startWidth: number;
    otherSideWidth: number;
    delta: number;
    minWidth: number;
    totalWidth: number;
    minCenterWidth: number;
    splitterWidth?: number;
  }): number {
    const minW = Number.isFinite(params.minWidth) ? Math.max(0, params.minWidth) : 200;
    const splitterWidth = Number.isFinite(params.splitterWidth) ? Math.max(0, params.splitterWidth!) : 8;
    const totalW = Number.isFinite(params.totalWidth) ? Math.max(0, params.totalWidth) : minW * 3;
    const otherW = Number.isFinite(params.otherSideWidth) ? Math.max(0, params.otherSideWidth) : minW;
    const minC = Number.isFinite(params.minCenterWidth) ? Math.max(0, params.minCenterWidth) : 240;
    const startW = Number.isFinite(params.startWidth) ? params.startWidth : minW;
    const delta = Number.isFinite(params.delta) ? params.delta : 0;
    const maxWidth = Math.max(
      minW,
      Math.floor(totalW - otherW - minC - splitterWidth * 2)
    );
    return Math.round(Math.max(minW, Math.min(maxWidth, startW + delta)));
  },

  clampVerticalSplitHeight(params: {
    startHeight: number;
    deltaY: number;
    minUpper: number;
    minLower: number;
    availableHeight: number;
    splitterHeight?: number;
  }): number {
    const minU = Number.isFinite(params.minUpper) ? Math.max(0, params.minUpper) : 120;
    const minL = Number.isFinite(params.minLower) ? Math.max(0, params.minLower) : 120;
    const splitterHeight = Number.isFinite(params.splitterHeight) ? Math.max(0, params.splitterHeight!) : 8;
    const availH = Number.isFinite(params.availableHeight) ? Math.max(0, params.availableHeight) : minU + minL;
    const startH = Number.isFinite(params.startHeight) ? params.startHeight : minU;
    const deltaY = Number.isFinite(params.deltaY) ? params.deltaY : 0;
    const maxUpper = Math.max(
      minU,
      Math.floor(availH - minL - splitterHeight)
    );
    return Math.round(Math.max(minU, Math.min(maxUpper, startH + deltaY)));
  },

  fittedVideoBox(availWidth: number, availHeight: number, aspect: number): { width: number; height: number } {
    const safeW = Number.isFinite(availWidth) ? Math.max(1, Math.floor(availWidth)) : 1;
    const safeH = Number.isFinite(availHeight) ? Math.max(1, Math.floor(availHeight)) : 1;
    const safeAspect = aspect > 0 && Number.isFinite(aspect) ? aspect : 9 / 16;
    if (safeW / safeH >= safeAspect) {
      const h = safeH;
      const w = Math.min(safeW, Math.max(1, Math.round(h * safeAspect)));
      return { width: w, height: h };
    }
    const w = safeW;
    const h = Math.min(safeH, Math.max(1, Math.round(w / safeAspect)));
    return { width: w, height: h };
  },

  tightFitSideWidths(params: {
    currentLeft: number;
    currentRight: number;
    minLeft: number;
    minRight: number;
    totalWidth: number;
    minCenterWidth: number;
    splitterWidth?: number;
  }): { left: number; right: number } {
    const minL = Number.isFinite(params.minLeft) ? Math.max(0, params.minLeft) : 200;
    const minR = Number.isFinite(params.minRight) ? Math.max(0, params.minRight) : 200;
    const splitterWidth = Number.isFinite(params.splitterWidth) ? Math.max(0, params.splitterWidth!) : 8;
    const totalW = Number.isFinite(params.totalWidth) ? Math.max(0, params.totalWidth) : minL + minR + 300;
    const minC = Number.isFinite(params.minCenterWidth) ? Math.max(0, params.minCenterWidth) : 240;
    const targetBudget = Math.max(
      minL + minR,
      Math.floor(totalW - minC - splitterWidth * 2)
    );
    const curL = Number.isFinite(params.currentLeft) ? Math.max(minL, Math.floor(params.currentLeft)) : minL;
    const curR = Number.isFinite(params.currentRight) ? Math.max(minR, Math.floor(params.currentRight)) : minR;
    const extra = targetBudget - (curL + curR);
    if (extra <= 0) {
      return this.resolveSideWidths({
        storedLeft: curL,
        storedRight: curR,
        minLeft: minL,
        minRight: minR,
        maxBudget: targetBudget
      });
    }
    const addLeft = Math.floor(extra / 2);
    const addRight = extra - addLeft;
    return { left: curL + addLeft, right: curR + addRight };
  },

  effectsMinimumCenterWidth(params: {
    totalWidth: number;
    minLeft?: number;
    minRight?: number;
    minCenter?: number;
    splitterWidth?: number;
  }): number {
    const minLeft = Number.isFinite(params.minLeft) ? Math.max(0, params.minLeft!) : 300;
    const minRight = Number.isFinite(params.minRight) ? Math.max(0, params.minRight!) : 320;
    const minCenter = Number.isFinite(params.minCenter) ? Math.max(240, params.minCenter!) : 296;
    const splitterWidth = Number.isFinite(params.splitterWidth) ? Math.max(0, params.splitterWidth!) : 8;
    const totalW = Number.isFinite(params.totalWidth) ? Math.max(0, params.totalWidth) : minLeft + minRight + minCenter + splitterWidth * 2;
    const maxPossibleCenter = Math.max(240, totalW - minLeft - minRight - splitterWidth * 2);
    return Math.min(maxPossibleCenter, Math.max(240, minCenter));
  },

  effectsDefaultSideWidths(params: {
    totalWidth: number;
    minLeft?: number;
    minRight?: number;
    minCenterWidth: number;
    splitterWidth?: number;
  }): { left: number; right: number } {
    const minLeft = Number.isFinite(params.minLeft) ? Math.max(0, params.minLeft!) : 300;
    const minRight = Number.isFinite(params.minRight) ? Math.max(0, params.minRight!) : 320;
    const splitterWidth = Number.isFinite(params.splitterWidth) ? Math.max(0, params.splitterWidth!) : 8;
    const minCenter = Number.isFinite(params.minCenterWidth) ? Math.max(240, params.minCenterWidth) : 296;
    const totalW = Number.isFinite(params.totalWidth) ? Math.max(0, params.totalWidth) : minLeft + minRight + minCenter + splitterWidth * 2;
    const targetCenter = Math.max(
      minCenter,
      Math.round(Math.max(326, Math.min(440, totalW * 0.24)))
    );
    const maxBudget = Math.max(
      minLeft + minRight,
      Math.floor(totalW - minCenter - splitterWidth * 2)
    );
    const targetBudget = Math.max(
      minLeft + minRight,
      Math.floor(totalW - targetCenter - splitterWidth * 2)
    );
    const desiredRight = Math.min(580, Math.max(440, Math.round(targetBudget * 0.44)));
    const desiredLeft = Math.max(480, targetBudget - desiredRight);
    return this.resolveSideWidths({
      storedLeft: desiredLeft,
      storedRight: desiredRight,
      minLeft,
      minRight,
      maxBudget
    });
  }
};

export function assignCoexistingDisplaySuffix(sources: Source[], incoming: Source): Source {
  const normStem = SourceLanguageHelper.normalizedStem(pathStem(incoming.path));
  const incomingFolder = pathParentName(incoming.path).trim();
  const siblings = sources.filter(
    (s) => SourceLanguageHelper.normalizedStem(pathStem(s.path)) === normStem
  );
  if (siblings.length === 0) return incoming;

  const existingFolders = new Set(
    siblings.map((s) => pathParentName(s.path).trim().toLowerCase()).filter(Boolean)
  );
  const differsByFolder =
    incomingFolder.length > 0 &&
    !existingFolders.has(incomingFolder.toLowerCase());

  if (differsByFolder) {
    const usedSuffixes = new Set(siblings.map((s) => (s.displaySuffix || '').trim()).filter(Boolean));
    for (const s of siblings) {
      if (!(s.displaySuffix || '').trim()) {
        const folder = pathParentName(s.path).trim();
        if (folder) {
          const candidate = `· ${folder}`;
          if (!usedSuffixes.has(candidate)) {
            s.displaySuffix = candidate;
            usedSuffixes.add(candidate);
          }
        }
      }
    }
    const base = `· ${incomingFolder}`;
    let chosen = base;
    let idx = 2;
    while (usedSuffixes.has(chosen)) {
      chosen = `${base} (${idx})`;
      idx += 1;
    }
    return { ...incoming, displaySuffix: chosen };
  }

  const usedSuffixes = new Set(siblings.map((s) => (s.displaySuffix || '').trim()).filter(Boolean));
  let idx = 2;
  let chosen = `(${idx})`;
  while (usedSuffixes.has(chosen)) {
    idx += 1;
    chosen = `(${idx})`;
  }
  return { ...incoming, displaySuffix: chosen };
}
