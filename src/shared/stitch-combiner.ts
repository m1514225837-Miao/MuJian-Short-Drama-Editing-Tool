import type {
  BuiltinStitchTemplate,
  Source,
  StitchCombination,
  StitchCombinationSegment,
  StitchGenerationMode,
  StitchItem,
  StitchNamingMode,
  StitchResolvedSlice,
  StitchSlot,
  StitchStructureTemplate,
  StitchTemplateSlotSpec
} from './types';
import { pathBasename } from './theme';
import { clipLength } from './montage-engine';
import { buildStitchExportStem, sanitizeNameSegment } from './export-naming';

function makeUUID(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID().toUpperCase();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16).toUpperCase();
  });
}

export function builtinStitchTemplateID(template: StitchStructureTemplate): string {
  return `builtin:${template}`;
}

export const BUILTIN_STITCH_TEMPLATES: BuiltinStitchTemplate[] = [
  {
    id: builtinStitchTemplateID('五段口播转化'),
    templateKey: '五段口播转化',
    name: '五段口播转化',
    badge: '推荐 · 5槽位',
    description: '口播 → 引导下载与提现 → 展示到账 → 引导提现 → 引导下载',
    slots: [
      {
        name: '口播',
        requirement: '人物口播开场，强钩子吸引停留并引出看剧领奖励卖点',
        recommendedPoolCategory: '主妇口播'
      },
      {
        name: '引导下载与提现',
        requirement: '承接口播画面，展示下载入口及边看边领奖提现操作引导',
        recommendedPoolCategory: '领奖提现录屏'
      },
      {
        name: '展示到账',
        requirement: '展示真实钱包或银行到账通知/余额入账证明，强化信任感',
        recommendedPoolCategory: '到账证明'
      },
      {
        name: '引导提现',
        requirement: '突出低门槛、秒到账的提现动作，刺激用户立即领取',
        recommendedPoolCategory: '领奖提现录屏'
      },
      {
        name: '引导下载',
        requirement: '结尾强行动号召（CTA），引导点击链接或按钮立即下载体验',
        recommendedPoolCategory: '下载引导'
      }
    ]
  },
  {
    id: builtinStitchTemplateID('三段口播标准版'),
    templateKey: '三段口播标准版',
    name: '三段口播标准版',
    badge: '3槽位',
    description: '前贴 · 人物口播 → 剧情 · 高光时刻 → 后贴 · 下载引导',
    slots: [
      {
        name: '前贴 · 人物口播',
        requirement: '开场人物口播切入痛点或福利钩子，建议 3-8 秒',
        recommendedPoolCategory: '主妇口播'
      },
      {
        name: '剧情 · 高光时刻',
        requirement: '插入混剪高光剧情或本剧成品，拉满观看停留'
      },
      {
        name: '后贴 · 下载引导',
        requirement: '结尾行动号召引导下载转化',
        recommendedPoolCategory: '下载引导'
      }
    ]
  },
  {
    id: builtinStitchTemplateID('录屏转化版'),
    templateKey: '录屏转化版',
    name: '录屏转化版',
    badge: '3槽位',
    description: '剧情开头 → 看剧领金币录屏 → 下载引导结尾',
    slots: [
      {
        name: '剧情开头',
        requirement: '强冲突剧情钩子直接开场，迅速留住观众'
      },
      {
        name: '看剧领金币录屏',
        requirement: '展示看剧领金币与提现界面的真实录屏画面',
        recommendedPoolCategory: '领奖提现录屏'
      },
      {
        name: '下载引导结尾',
        requirement: '明确引导点击下载与领取奖励',
        recommendedPoolCategory: '下载引导'
      }
    ]
  },
  {
    id: builtinStitchTemplateID('五段全链路'),
    templateKey: '五段全链路',
    name: '五段全链路',
    badge: '5槽位',
    description: '人物口播推荐 → 剧情高光 → 看剧领奖提现 → 到账证明 → 下载引导',
    slots: [
      {
        name: '人物口播推荐',
        requirement: '人物出镜或口播引入，吸引目标人群停留',
        recommendedPoolCategory: '主妇口播'
      },
      {
        name: '剧情高光',
        requirement: '衔接高光剧情片段，强化内容吸引力'
      },
      {
        name: '看剧领奖提现',
        requirement: '展示看剧赚金币与发起提现的实操过程',
        recommendedPoolCategory: '领奖提现录屏'
      },
      {
        name: '到账证明',
        requirement: '展示钱包或银行到账画面，打消用户顾虑',
        recommendedPoolCategory: '到账证明'
      },
      {
        name: '下载引导',
        requirement: '强引导下载按钮与收口话术',
        recommendedPoolCategory: '下载引导'
      }
    ]
  }
];

export const STITCH_QUICK_SLOT_PRESETS: StitchTemplateSlotSpec[] = [
  {
    name: '口播',
    requirement: '人物口播开场，强钩子吸引停留并引出看剧领奖励卖点',
    recommendedPoolCategory: '主妇口播'
  },
  {
    name: '引导下载与提现',
    requirement: '展示下载入口与领奖提现流程引导',
    recommendedPoolCategory: '领奖提现录屏'
  },
  {
    name: '展示到账',
    requirement: '展示钱包/银行真实到账记录或通知证明',
    recommendedPoolCategory: '到账证明'
  },
  {
    name: '引导提现',
    requirement: '强调低门槛提现步骤，促发领取动作',
    recommendedPoolCategory: '领奖提现录屏'
  },
  {
    name: '引导下载',
    requirement: '结尾强行动号召，引导点击按钮立即下载',
    recommendedPoolCategory: '下载引导'
  },
  {
    name: '剧情高光',
    requirement: '插入混剪高光剧情片段或本剧成品'
  },
  {
    name: '看剧领金币录屏',
    requirement: '展示看剧赚金币实操录屏画面',
    recommendedPoolCategory: '领奖提现录屏'
  }
];

export function getBuiltinStitchTemplate(template: StitchStructureTemplate): BuiltinStitchTemplate {
  return (
    BUILTIN_STITCH_TEMPLATES.find((t) => t.templateKey === template) ?? BUILTIN_STITCH_TEMPLATES[0]
  );
}

export function getBuiltinStitchTemplateByID(id?: string | null): BuiltinStitchTemplate | null {
  if (!id) return null;
  return BUILTIN_STITCH_TEMPLATES.find((t) => t.id === id) ?? null;
}

export function getStitchTemplateSlotTitles(template: StitchStructureTemplate): string[] {
  return getBuiltinStitchTemplate(template).slots.map((s) => s.name);
}

export function sanitizeTemplateSlotSpecs(specs: StitchTemplateSlotSpec[]): StitchTemplateSlotSpec[] {
  const cleaned: StitchTemplateSlotSpec[] = [];
  for (const raw of specs) {
    const name = (raw?.name ?? '').trim();
    if (!name) continue;
    const requirement = (raw?.requirement ?? '').trim();
    cleaned.push({
      name,
      ...(requirement ? { requirement } : {}),
      ...(raw?.recommendedPoolCategory
        ? { recommendedPoolCategory: raw.recommendedPoolCategory }
        : {})
    });
  }
  return cleaned;
}

export function makeSlotsFromSpecs(
  specs: StitchTemplateSlotSpec[],
  existingSlots: StitchSlot[] = [],
  preserveMatchingItems = false
): StitchSlot[] {
  const cleanSpecs = sanitizeTemplateSlotSpecs(specs);
  const usedExistingIndices = new Set<number>();

  return cleanSpecs.map((spec) => {
    let preservedItems: StitchItem[] = [];
    if (preserveMatchingItems && existingSlots.length > 0) {
      const targetKey = spec.name.trim();
      const matchIdx = existingSlots.findIndex(
        (existing, idx) => !usedExistingIndices.has(idx) && existing.name.trim() === targetKey
      );
      if (matchIdx >= 0) {
        usedExistingIndices.add(matchIdx);
        preservedItems = structuredClone(existingSlots[matchIdx].items);
      }
    }
    return {
      id: makeUUID(),
      name: spec.name,
      ...(spec.requirement ? { requirement: spec.requirement } : {}),
      ...(spec.recommendedPoolCategory
        ? { recommendedPoolCategory: spec.recommendedPoolCategory }
        : {}),
      items: preservedItems
    };
  });
}

export function countMatchingSlotItems(
  existingSlots: StitchSlot[],
  targetSpecs: StitchTemplateSlotSpec[]
): { matchingSlotCount: number; matchingItemCount: number } {
  const cleanSpecs = sanitizeTemplateSlotSpecs(targetSpecs);
  const usedExistingIndices = new Set<number>();
  let matchingSlotCount = 0;
  let matchingItemCount = 0;
  for (const spec of cleanSpecs) {
    const targetKey = spec.name.trim();
    const matchIdx = existingSlots.findIndex(
      (existing, idx) => !usedExistingIndices.has(idx) && existing.name.trim() === targetKey
    );
    if (matchIdx >= 0) {
      usedExistingIndices.add(matchIdx);
      if (existingSlots[matchIdx].items.length > 0) {
        matchingSlotCount += 1;
        matchingItemCount += existingSlots[matchIdx].items.length;
      }
    }
  }
  return { matchingSlotCount, matchingItemCount };
}

export function makeEmptyStitchSlots(template: StitchStructureTemplate): StitchSlot[] {
  return makeSlotsFromSpecs(getBuiltinStitchTemplate(template).slots);
}

export function doesSlotsMatchSpecs(
  slots: StitchSlot[],
  specs: StitchTemplateSlotSpec[]
): boolean {
  const cleanSpecs = sanitizeTemplateSlotSpecs(specs);
  if (slots.length !== cleanSpecs.length) return false;
  for (let i = 0; i < slots.length; i++) {
    if (slots[i].name.trim() !== cleanSpecs[i].name.trim()) return false;
    if ((slots[i].requirement ?? '').trim() !== (cleanSpecs[i].requirement ?? '').trim()) {
      return false;
    }
    if ((slots[i].recommendedPoolCategory ?? '') !== (cleanSpecs[i].recommendedPoolCategory ?? '')) {
      return false;
    }
  }
  return true;
}

export interface StitchSlotsReadiness {
  totalSlots: number;
  readySlots: number;
  missingSlots: StitchSlot[];
  allReady: boolean;
  totalCombinations: number;
  factorCounts: number[];
}

export function getStitchSlotsReadiness(slots: StitchSlot[]): StitchSlotsReadiness {
  const factorCounts = slots.map((s) => s.items.filter((i) => i.enabled).length);
  const missingSlots = slots.filter((_, idx) => factorCounts[idx] === 0);
  const readySlots = slots.length - missingSlots.length;
  const allReady = slots.length > 0 && missingSlots.length === 0;
  const totalCombinations = StitchCombiner.totalCombinationCount(slots);
  return {
    totalSlots: slots.length,
    readySlots,
    missingSlots,
    allReady,
    totalCombinations,
    factorCounts
  };
}

export function stitchItemRawDuration(item: StitchItem): number {
  if (item.payload.kind === 'videoFile') {
    const raw = item.payload.rawDuration;
    return Number.isFinite(raw) ? Math.max(0.1, raw) : 0.1;
  }
  const sum = item.payload.clips.reduce((acc, c) => {
    const len = clipLength(c);
    return acc + (Number.isFinite(len) && len >= 0.02 ? len : 0);
  }, 0);
  return Math.max(0.1, sum);
}

export function stitchItemEffectiveRange(item: StitchItem): {
  rawDuration: number;
  start: number;
  end: number;
  duration: number;
  isTrimmed: boolean;
} {
  const raw = stitchItemRawDuration(item);
  const rawStart = Number.isFinite(item.trimStart) ? item.trimStart : 0;
  const rawEnd = Number.isFinite(item.trimEnd) ? item.trimEnd : raw;
  const start = Math.max(0, Math.min(Math.max(0, raw - 0.1), rawStart));
  const end = Math.max(Math.min(raw, start + 0.1), Math.min(raw, rawEnd));
  const duration = Math.max(0.1, end - start);
  const isTrimmed = start > 0.05 || end < raw - 0.05;
  return { rawDuration: raw, start, end, duration, isTrimmed };
}

export function stitchItemDimensions(item: StitchItem): { width: number; height: number } {
  const safeDim = (v: unknown, fallback: number) =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.max(2, v) : fallback;
  if (item.payload.kind === 'videoFile') {
    return {
      width: safeDim(item.payload.width, 720),
      height: safeDim(item.payload.height, 1280)
    };
  }
  const firstClip = item.payload.clips[0];
  const ref = firstClip ? item.payload.sourceRefs.find((r) => r.id === firstClip.source) : item.payload.sourceRefs[0];
  if (ref) {
    return {
      width: safeDim(ref.width, 720),
      height: safeDim(ref.height, 1280)
    };
  }
  return { width: 720, height: 1280 };
}

export function stitchItemAspectText(item: StitchItem): string {
  const { width, height } = stitchItemDimensions(item);
  const r = width / Math.max(1, height);
  if (Math.abs(r - 9 / 16) < 0.03) return '9:16';
  if (r < 0.5) return '9:19.5';
  if (r > 1.2) return '16:9';
  if (Math.abs(r - 1.0) < 0.05) return '1:1';
  return `${width}×${height}`;
}

export function isStitchItemAvailable(
  item: StitchItem,
  projectSources: Source[],
  fileExists: (filePath: string) => boolean = () => true
): boolean {
  if (item.payload.kind === 'videoFile') {
    return fileExists(item.payload.path);
  }
  if (item.payload.clips.length === 0) return false;
  const sourceByID = new Map(projectSources.map((s) => [s.id, s]));
  const refByID = new Map(item.payload.sourceRefs.map((r) => [r.id, r]));
  for (const clip of item.payload.clips) {
    const filePath = sourceByID.get(clip.source)?.path ?? refByID.get(clip.source)?.path;
    if (!filePath || !fileExists(filePath)) return false;
  }
  return true;
}

export function resolveStitchItemSlices(
  item: StitchItem,
  projectSources: Source[],
  fileExists: (filePath: string) => boolean = () => true
): StitchResolvedSlice[] {
  const range = stitchItemEffectiveRange(item);
  if (item.payload.kind === 'videoFile') {
    if (!fileExists(item.payload.path)) {
      throw new Error(`素材文件离线或已被移动：${pathBasename(item.payload.path)}`);
    }
    return [
      {
        path: item.payload.path,
        start: range.start,
        duration: range.duration,
        width: Math.max(2, item.payload.width),
        height: Math.max(2, item.payload.height),
        audioTrack: item.payload.audioTrack ?? null,
        muted: item.muted
      }
    ];
  }

  const sourceByID = new Map(projectSources.map((s) => [s.id, s]));
  const refByID = new Map(item.payload.sourceRefs.map((r) => [r.id, r]));
  const resolved: StitchResolvedSlice[] = [];
  let cursor = 0;

  for (const clip of item.payload.clips) {
    const rawClipLen = clipLength(clip);
    if (!Number.isFinite(rawClipLen) || rawClipLen < 0.02) continue;
    const clipLen = rawClipLen;
    const clipEndCursor = cursor + clipLen;
    if (clipEndCursor > range.start && cursor < range.end) {
      const segStartOffset = Math.max(range.start, cursor) - cursor;
      const segEndOffset = Math.min(range.end, clipEndCursor) - cursor;
      if (segEndOffset - segStartOffset >= 0.02) {
        const live = sourceByID.get(clip.source);
        const ref = refByID.get(clip.source);
        const filePath = live?.path ?? ref?.path;
        if (!filePath || !fileExists(filePath)) {
          throw new Error('混剪片段对应的原片离线或已被移动，请先重新定位原片。');
        }
        const totalDur = live?.duration ?? ref?.duration ?? clip.pick.end;
        const w = live?.width ?? ref?.width ?? 720;
        const h = live?.height ?? ref?.height ?? 1280;
        const actualStart = Math.max(0, clip.pick.start + segStartOffset);
        const maxAvail = Math.max(0, totalDur - actualStart);
        const pickAvail = Math.max(0, clip.pick.end - actualStart);
        const actualDur = Math.min(maxAvail, pickAvail, segEndOffset - segStartOffset);
        if (actualDur >= 0.02) {
          resolved.push({
            path: filePath,
            start: actualStart,
            duration: actualDur,
            width: Math.max(2, w),
            height: Math.max(2, h),
            audioTrack: clip.audio ?? null,
            muted: item.muted
          });
        }
      }
    }
    cursor = clipEndCursor;
  }

  if (resolved.length === 0) {
    throw new Error(`片段「${item.name}」裁剪区间过短，无法拼接。`);
  }
  return resolved;
}

export function roundedSliceKey(slice: StitchResolvedSlice): string {
  const rs = Math.round(slice.start * 1000);
  const rd = Math.round(slice.duration * 1000);
  return `${slice.path}|${rs}|${rd}|${slice.audioTrack ?? -1}|${slice.muted ? 1 : 0}`;
}

export function combinationTotalDuration(combo: StitchCombination): number {
  return combo.segments.reduce((acc, s) => acc + stitchItemEffectiveRange(s.item).duration, 0);
}

export function combinationSignature(combo: StitchCombination): string {
  return combo.segments
    .map((seg) => {
      const r = stitchItemEffectiveRange(seg.item);
      return `${seg.slotID}:${seg.item.id}:${Math.round(r.start * 100)}-${Math.round(r.end * 100)}:${seg.item.muted ? 1 : 0}`;
    })
    .join('|');
}

export const StitchFilenameHelper = {
  sanitize(raw: string, maxChars = 24, fallback = '片段'): string {
    return sanitizeNameSegment(raw, maxChars, fallback);
  },

  outputFileName(
    combo: StitchCombination,
    projectName: string,
    namingMode: StitchNamingMode,
    options?: {
      includeProjectName?: boolean;
      templateName?: string | null;
      durationSeconds?: number | null;
    }
  ): string {
    const durationSeconds =
      options?.durationSeconds !== undefined
        ? options.durationSeconds
        : combinationTotalDuration(combo);
    const stem = buildStitchExportStem({
      combo,
      projectName,
      namingMode,
      templateName: options?.templateName,
      durationSeconds,
      includeProjectName: Boolean(options?.includeProjectName)
    });
    return `${stem}.mp4`;
  }
};

export const StitchCombiner = {
  maxGeneratedCombinations: 300,
  maxPoolCartesianSize: 2000,

  totalCombinationCount(slots: StitchSlot[]): number {
    if (slots.length === 0) return 0;
    let total = 1;
    for (const slot of slots) {
      const count = slot.items.filter((i) => i.enabled).length;
      if (count === 0) return 0;
      if (total > Math.floor(999_999 / count)) return 999_999;
      total *= count;
    }
    return total;
  },

  generate(params: {
    slots: StitchSlot[];
    mode: StitchGenerationMode;
    randomCount: number;
    maxLimit?: number;
  }): StitchCombination[] {
    const rawLimit = params.maxLimit ?? this.maxGeneratedCombinations;
    const maxLimit = Number.isFinite(rawLimit) ? Math.floor(rawLimit) : this.maxGeneratedCombinations;
    if (maxLimit <= 0) return [];
    const activeSlots = params.slots.map((slot) => ({
      slotID: slot.id,
      slotName: slot.name,
      items: slot.items.filter((i) => i.enabled)
    }));
    if (activeSlots.length === 0 || activeSlots.some((s) => s.items.length === 0)) {
      return [];
    }

    const total = this.totalCombinationCount(params.slots);
    let sequences: StitchCombinationSegment[][];
    if (params.mode === '全量穷举生成') {
      sequences = this.buildCartesian(activeSlots, Math.min(total, maxLimit));
    } else {
      const safeRandom = Number.isFinite(params.randomCount) ? Math.floor(params.randomCount) : 1;
      const target = Math.max(1, Math.min(safeRandom, Math.min(total, maxLimit)));
      if (total <= this.maxPoolCartesianSize) {
        sequences = this.sampleBalancedFromFullPool(activeSlots, target, total);
      } else {
        sequences = this.sampleBalancedLargeSpace(activeSlots, target);
      }
    }

    return sequences.map((segments, idx) => ({
      id: makeUUID(),
      index: idx + 1,
      segments,
      selected: true
    }));
  },

  buildCartesian(
    activeSlots: Array<{ slotID: string; slotName: string; items: StitchItem[] }>,
    limit: number
  ): StitchCombinationSegment[][] {
    const safeLimit = Number.isFinite(limit) ? Math.floor(limit) : 0;
    if (safeLimit <= 0 || activeSlots.length === 0) return [];
    let sequences: StitchCombinationSegment[][] = [[]];
    for (const entry of activeSlots) {
      const next: StitchCombinationSegment[][] = [];
      for (const prefix of sequences) {
        for (const item of entry.items) {
          const clonedPrefix = prefix.map((seg) => ({
            ...seg,
            id: makeUUID(),
            item: structuredClone(seg.item)
          }));
          next.push([
            ...clonedPrefix,
            {
              id: makeUUID(),
              slotID: entry.slotID,
              slotName: entry.slotName,
              item: structuredClone(item)
            }
          ]);
          if (next.length >= safeLimit) break;
        }
        if (next.length >= safeLimit) break;
      }
      sequences = next;
    }
    return sequences;
  },

  sampleBalancedFromFullPool(
    activeSlots: Array<{ slotID: string; slotName: string; items: StitchItem[] }>,
    target: number,
    total: number
  ): StitchCombinationSegment[][] {
    const pool = this.buildCartesian(activeSlots, total);
    // Fisher-Yates shuffle
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }

    const usage = new Map<string, number>();
    const chosen: StitchCombinationSegment[][] = [];

    for (let step = 0; step < target; step++) {
      if (pool.length === 0) break;
      let bestIdx = 0;
      let bestCost = Infinity;
      for (let idx = 0; idx < pool.length; idx++) {
        const seq = pool[idx];
        let cost = 0;
        for (let s = 0; s < seq.length; s++) {
          cost += usage.get(`${s}:${seq[s].item.id}`) ?? 0;
        }
        if (cost < bestCost) {
          bestCost = cost;
          bestIdx = idx;
          if (cost === 0) break;
        }
      }
      const [picked] = pool.splice(bestIdx, 1);
      for (let s = 0; s < picked.length; s++) {
        const k = `${s}:${picked[s].item.id}`;
        usage.set(k, (usage.get(k) ?? 0) + 1);
      }
      chosen.push(picked);
    }

    return chosen;
  },

  sampleBalancedLargeSpace(
    activeSlots: Array<{ slotID: string; slotName: string; items: StitchItem[] }>,
    target: number
  ): StitchCombinationSegment[][] {
    const usage = new Map<string, number>();
    const seen = new Set<string>();
    const chosen: StitchCombinationSegment[][] = [];

    for (let step = 0; step < target; step++) {
      let accepted: StitchCombinationSegment[] | null = null;
      for (let attempt = 0; attempt < 48; attempt++) {
        const seq: StitchCombinationSegment[] = [];
        for (let slotIdx = 0; slotIdx < activeSlots.length; slotIdx++) {
          const entry = activeSlots[slotIdx];
          let pickedItem: StitchItem;
          if (attempt < 32) {
            let minUse = Infinity;
            for (const it of entry.items) {
              const u = usage.get(`${slotIdx}:${it.id}`) ?? 0;
              if (u < minUse) minUse = u;
            }
            const leastUsed = entry.items.filter(
              (it) => (usage.get(`${slotIdx}:${it.id}`) ?? 0) === minUse
            );
            pickedItem = leastUsed[Math.floor(Math.random() * leastUsed.length)];
          } else {
            pickedItem = entry.items[Math.floor(Math.random() * entry.items.length)];
          }
          seq.push({
            id: makeUUID(),
            slotID: entry.slotID,
            slotName: entry.slotName,
            item: structuredClone(pickedItem)
          });
        }
        const sig = seq.map((s) => `${s.slotID}:${s.item.id}`).join('|');
        if (!seen.has(sig)) {
          seen.add(sig);
          accepted = seq;
          break;
        }
      }
      if (!accepted) break;
      for (let slotIdx = 0; slotIdx < accepted.length; slotIdx++) {
        const k = `${slotIdx}:${accepted[slotIdx].item.id}`;
        usage.set(k, (usage.get(k) ?? 0) + 1);
      }
      chosen.push(accepted);
    }

    return chosen;
  },

  uniqueSliceCount(
    combinations: StitchCombination[],
    projectSources: Source[],
    fileExists: (filePath: string) => boolean = () => true
  ): number {
    const unique = new Set<string>();
    for (const combo of combinations) {
      for (const seg of combo.segments) {
        try {
          const slices = resolveStitchItemSlices(seg.item, projectSources, fileExists);
          for (const sl of slices) {
            unique.add(roundedSliceKey(sl));
          }
        } catch {
          // ignore offline item during count estimation
        }
      }
    }
    return unique.size;
  }
};
