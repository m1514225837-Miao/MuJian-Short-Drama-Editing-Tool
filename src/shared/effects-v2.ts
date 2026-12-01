import type {
  Clip,
  Dialogue,
  EffectsAnchorPreset,
  EffectsFontItem,
  EffectsLayer,
  EffectsLayerKeyframe,
  EffectsLayerOverride,
  EffectsLayerScope,
  EffectsMaskStyle,
  EffectsMotionPreset,
  EffectsOverlayBlendMode,
  EffectsPoolMeta,
  EffectsSFXSlot,
  EffectsSoundPack,
  EffectsSubtitleConfig,
  EffectsTagDef,
  EffectsTagDefaultPreset,
  EffectsTagGroup,
  EffectsTextStylePreset,
  EffectsTextStyleSpec,
  EffectsTimelineMarker,
  EffectsVideoItem,
  EffectsVideoSegment,
  EffectsWalletBadgeStyle,
  LocalMediaFile,
  Source,
  SubtitleCoverBox,
  SubtitleCue,
  SubtitleDisplayMode,
  SubtitleWorkMode
} from './types';

function makeID(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID().toUpperCase();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16).toUpperCase();
  });
}

// ============================================================================
// Anchor Presets (Fixed Positions + 9-Grid)
// ============================================================================

export const ANCHOR_PRESET_SPECS: Record<
  Exclude<EffectsAnchorPreset, 'custom'>,
  { label: string; shortLabel: string; x: number; y: number }
> = {
  top: { label: '画面顶部', shortLabel: '顶部', x: 50, y: 13 },
  center: { label: '画面居中', shortLabel: '居中', x: 50, y: 48 },
  bottom: { label: '画面底部', shortLabel: '底部', x: 50, y: 90 },
  tl: { label: '左上角', shortLabel: '左上', x: 24, y: 15 },
  tc: { label: '上中', shortLabel: '上中', x: 50, y: 13 },
  tr: { label: '右上角', shortLabel: '右上', x: 76, y: 15 },
  ml: { label: '左中', shortLabel: '左中', x: 24, y: 48 },
  mc: { label: '正中', shortLabel: '正中', x: 50, y: 48 },
  mr: { label: '右中', shortLabel: '右中', x: 76, y: 48 },
  bl: { label: '左下角', shortLabel: '左下', x: 24, y: 87 },
  bc: { label: '下中', shortLabel: '下中', x: 50, y: 90 },
  br: { label: '右下角', shortLabel: '右下', x: 76, y: 87 }
};

export function getAnchorPositionPatch(
  anchor: EffectsAnchorPreset
): { anchor: EffectsAnchorPreset; x: number; y: number } {
  if (anchor === 'custom') {
    return { anchor: 'custom', x: 50, y: 50 };
  }
  const spec = ANCHOR_PRESET_SPECS[anchor] ?? ANCHOR_PRESET_SPECS.center;
  return { anchor, x: spec.x, y: spec.y };
}

export function getLayerAnchorPositionPatch(
  anchor: EffectsAnchorPreset,
  layer: Pick<
    EffectsLayer,
    'kind' | 'x' | 'y' | 'width' | 'height' | 'scale' | 'mediaKind' | 'mediaWidth' | 'mediaHeight'
  >,
  options?: {
    canvasW?: number;
    canvasH?: number;
    overrideVisualSize?: { width: number; height: number } | null;
    overrideMediaSize?: { width: number; height: number } | null;
  }
): { anchor: EffectsAnchorPreset; x: number; y: number } {
  if (anchor === 'custom') {
    return {
      anchor: 'custom',
      x: Number.isFinite(layer.x) ? layer.x : 50,
      y: Number.isFinite(layer.y) ? layer.y : 50
    };
  }
  const canvasW = options?.canvasW ?? 540;
  const canvasH = options?.canvasH ?? 960;
  const contentRect = options?.overrideVisualSize
    ? options.overrideVisualSize
    : resolveLayerContentPixelRect(layer, canvasW, canvasH, options?.overrideMediaSize);
  const halfW = ((contentRect.width / Math.max(1, canvasW)) * 100) / 2;
  const halfH = ((contentRect.height / Math.max(1, canvasH)) * 100) / 2;

  const isLeft = anchor === 'tl' || anchor === 'ml' || anchor === 'bl';
  const isRight = anchor === 'tr' || anchor === 'mr' || anchor === 'br';
  const isTop = anchor === 'top' || anchor === 'tl' || anchor === 'tc' || anchor === 'tr';
  const isBottom = anchor === 'bottom' || anchor === 'bl' || anchor === 'bc' || anchor === 'br';

  const clampPos = (v: number) => Math.max(-50, Math.min(150, v));
  const rawX = isLeft
    ? Math.floor(clampPos(halfW) * 100) / 100
    : isRight
      ? Math.ceil(clampPos(100 - halfW) * 100) / 100
      : 50;
  const rawY = isTop
    ? Math.floor(clampPos(halfH) * 100) / 100
    : isBottom
      ? Math.ceil(clampPos(100 - halfH) * 100) / 100
      : 50;

  return {
    anchor,
    x: Number(rawX.toFixed(2)),
    y: Number(rawY.toFixed(2))
  };
}

export interface LayerStageDragSnapResult {
  x: number;
  y: number;
  snappedCenterX: boolean;
  snappedCenterY: boolean;
  snappedLeft: boolean;
  snappedRight: boolean;
  snappedTop: boolean;
  snappedBottom: boolean;
}

export function computeLayerStageDragPosition(params: {
  rawX: number;
  rawY: number;
  visualWidthPct: number;
  visualHeightPct: number;
  disableSnap?: boolean;
}): LayerStageDragSnapResult {
  const halfW = Math.max(0.5, params.visualWidthPct / 2);
  const halfH = Math.max(0.5, params.visualHeightPct / 2);

  // Allow dragging freely to and slightly past canvas edges (for thin strips & stickers with transparent margins)
  // while always keeping a small clickable sliver inside the stage.
  const minX = Math.max(-50, Math.min(0, 4 - halfW));
  const maxX = Math.min(150, Math.max(100, 96 + halfW));
  const minY = Math.max(-50, Math.min(0, 3 - halfH));
  const maxY = Math.min(150, Math.max(100, 97 + halfH));

  let nx = Math.max(minX, Math.min(maxX, params.rawX));
  let ny = Math.max(minY, Math.min(maxY, params.rawY));

  let snappedCenterX = false;
  let snappedCenterY = false;
  let snappedLeft = false;
  let snappedRight = false;
  let snappedTop = false;
  let snappedBottom = false;

  if (!params.disableSnap) {
    const centerTol = 2.0;
    const edgeTol = 1.6;
    const leftTarget = Math.floor(halfW * 100) / 100;
    const rightTarget = Math.ceil((100 - halfW) * 100) / 100;
    const topTarget = Math.floor(halfH * 100) / 100;
    const bottomTarget = Math.ceil((100 - halfH) * 100) / 100;

    const xCandidates: Array<{
      target: number;
      dist: number;
      tol: number;
      kind: 'center' | 'left' | 'right';
    }> = [{ target: 50, dist: Math.abs(nx - 50), tol: centerTol, kind: 'center' }];
    if (halfW < 49.5) {
      xCandidates.push(
        { target: leftTarget, dist: Math.abs(nx - leftTarget), tol: edgeTol, kind: 'left' },
        { target: rightTarget, dist: Math.abs(nx - rightTarget), tol: edgeTol, kind: 'right' }
      );
    }
    const bestX = xCandidates
      .filter((c) => c.dist <= c.tol)
      .sort((a, b) => a.dist - b.dist)[0];
    if (bestX) {
      nx = bestX.target;
      if (bestX.kind === 'center') snappedCenterX = true;
      else if (bestX.kind === 'left') snappedLeft = true;
      else snappedRight = true;
    }

    const yCandidates: Array<{
      target: number;
      dist: number;
      tol: number;
      kind: 'center' | 'top' | 'bottom';
    }> = [{ target: 50, dist: Math.abs(ny - 50), tol: 1.6, kind: 'center' }];
    if (halfH < 49.5) {
      yCandidates.push(
        { target: topTarget, dist: Math.abs(ny - topTarget), tol: edgeTol, kind: 'top' },
        { target: bottomTarget, dist: Math.abs(ny - bottomTarget), tol: edgeTol, kind: 'bottom' }
      );
    }
    const bestY = yCandidates
      .filter((c) => c.dist <= c.tol)
      .sort((a, b) => a.dist - b.dist)[0];
    if (bestY) {
      ny = bestY.target;
      if (bestY.kind === 'center') snappedCenterY = true;
      else if (bestY.kind === 'top') snappedTop = true;
      else snappedBottom = true;
    }
  }

  const xPrecision = snappedLeft || snappedRight ? 2 : 1;
  const yPrecision = snappedTop || snappedBottom ? 2 : 1;

  return {
    x: Number(nx.toFixed(xPrecision)),
    y: Number(ny.toFixed(yPrecision)),
    snappedCenterX,
    snappedCenterY,
    snappedLeft,
    snappedRight,
    snappedTop,
    snappedBottom
  };
}

export function anchorDisplayLabel(anchor: EffectsAnchorPreset): string {
  if (anchor === 'custom') return '自定义位置';
  return ANCHOR_PRESET_SPECS[anchor]?.label ?? '自定义位置';
}

// ============================================================================
// Effects Pool Tags & Default Placement Presets
// ============================================================================

export const DEFAULT_EFFECTS_TAG_PRESETS: Record<string, EffectsTagDefaultPreset> = {
  银行到账: {
    anchor: 'top',
    x: 50,
    y: 13,
    width: 88,
    height: 13,
    timingMode: 'fromStart',
    defaultDuration: 4.5,
    blendMode: '透明通道直叠',
    zPriority: 30
  },
  到账动画: {
    anchor: 'top',
    x: 50,
    y: 14,
    width: 86,
    height: 18,
    timingMode: 'fromStart',
    defaultDuration: 4.5,
    blendMode: '透明通道直叠',
    zPriority: 30
  },
  银行页面: {
    anchor: 'center',
    x: 50,
    y: 48,
    width: 78,
    height: 56,
    timingMode: 'fromStart',
    defaultDuration: 4.0,
    blendMode: '透明通道直叠',
    zPriority: 22
  },
  金币雨: {
    anchor: 'center',
    x: 50,
    y: 48,
    width: 96,
    height: 70,
    timingMode: 'fromStart',
    defaultDuration: 5.0,
    blendMode: '透明通道直叠',
    zPriority: 20
  },
  免责声明: {
    anchor: 'bottom',
    x: 50,
    y: 91,
    width: 92,
    height: 7,
    timingMode: 'fullDuration',
    defaultDuration: 15.0,
    blendMode: '透明通道直叠',
    zPriority: 35
  },
  打码遮罩: {
    anchor: 'center',
    x: 50,
    y: 26,
    width: 44,
    height: 8,
    timingMode: 'fromStart',
    defaultDuration: 5.0,
    blendMode: '透明通道直叠',
    zPriority: 40
  },
  倒计时: {
    anchor: 'tr',
    x: 78,
    y: 16,
    width: 34,
    height: 16,
    timingMode: 'fromStart',
    defaultDuration: 5.0,
    blendMode: '透明通道直叠',
    zPriority: 28
  },
  钱包: {
    anchor: 'bottom',
    x: 50,
    y: 80,
    width: 68,
    height: 22,
    timingMode: 'fromStart',
    defaultDuration: 4.0,
    blendMode: '透明通道直叠',
    zPriority: 25
  }
};

export const EFFECTS_TAG_COLOR_SWATCHES: string[] = [
  '#10B981',
  '#14B8A6',
  '#F59E0B',
  '#3B82F6',
  '#8B5CF6',
  '#EF4444',
  '#EC4899',
  '#06B6D4',
  '#22C55E',
  '#F97316',
  '#6366F1',
  '#84CC16',
  '#A855F7',
  '#64748B'
];

export const DEFAULT_EFFECTS_TAG_CATALOG: EffectsTagDef[] = [
  // 功能场景（绑定特效台默认画布落点）
  { id: 'builtin:bank_arrival', name: '银行到账', defaultName: '银行到账', group: '功能场景', color: '#10B981', builtin: true },
  { id: 'builtin:arrival_anim', name: '到账动画', defaultName: '到账动画', group: '功能场景', color: '#14B8A6', builtin: true },
  { id: 'builtin:coin_rain', name: '金币雨', defaultName: '金币雨', group: '功能场景', color: '#F59E0B', builtin: true },
  { id: 'builtin:bank_page', name: '银行页面', defaultName: '银行页面', group: '功能场景', color: '#3B82F6', builtin: true },
  { id: 'builtin:wallet', name: '钱包', defaultName: '钱包', group: '功能场景', color: '#8B5CF6', builtin: true },
  { id: 'builtin:countdown', name: '倒计时', defaultName: '倒计时', group: '功能场景', color: '#EF4444', builtin: true },
  { id: 'builtin:disclaimer', name: '免责声明', defaultName: '免责声明', group: '功能场景', color: '#64748B', builtin: true },
  { id: 'builtin:mosaic_mask', name: '打码遮罩', defaultName: '打码遮罩', group: '功能场景', color: '#A855F7', builtin: true },
  // 投放地区
  { id: 'builtin:region_us', name: '美区', defaultName: '美区', group: '投放地区', color: '#06B6D4', builtin: true },
  { id: 'builtin:region_br', name: '巴西', defaultName: '巴西', group: '投放地区', color: '#22C55E', builtin: true },
  { id: 'builtin:region_id', name: '印尼', defaultName: '印尼', group: '投放地区', color: '#F97316', builtin: true },
  { id: 'builtin:region_eu', name: '欧洲', defaultName: '欧洲', group: '投放地区', color: '#6366F1', builtin: true },
  { id: 'builtin:region_latam', name: '拉美', defaultName: '拉美', group: '投放地区', color: '#EAB308', builtin: true },
  { id: 'builtin:region_zh', name: '中文', defaultName: '中文', group: '投放地区', color: '#E11D48', builtin: true },
  // 画面属性
  { id: 'builtin:attr_alpha', name: '透明通道', defaultName: '透明通道', group: '画面属性', color: '#2DD4BF', builtin: true },
  { id: 'builtin:attr_chroma', name: '绿幕', defaultName: '绿幕', group: '画面属性', color: '#84CC16', builtin: true },
  { id: 'builtin:attr_screen', name: '黑底', defaultName: '黑底', group: '画面属性', color: '#94A3B8', builtin: true },
  { id: 'builtin:attr_audio', name: '音效', defaultName: '音效', group: '画面属性', color: '#EC4899', builtin: true }
];

function validTagGroup(raw: unknown, fallback: EffectsTagGroup = '自定义'): EffectsTagGroup {
  if (raw === '功能场景' || raw === '投放地区' || raw === '画面属性' || raw === '自定义') {
    return raw;
  }
  return fallback;
}

function pickColorForName(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return EFFECTS_TAG_COLOR_SWATCHES[hash % EFFECTS_TAG_COLOR_SWATCHES.length];
}

export function defaultEffectsPoolMeta(): EffectsPoolMeta {
  return {
    assetTags: {},
    verifiedAssets: {},
    tagPresets: structuredClone(DEFAULT_EFFECTS_TAG_PRESETS),
    tagCatalog: structuredClone(DEFAULT_EFFECTS_TAG_CATALOG),
    deletedBuiltinTagIds: []
  };
}

export function normalizeEffectsPoolMeta(raw?: Partial<EffectsPoolMeta> | null): EffectsPoolMeta {
  const base = defaultEffectsPoolMeta();
  if (!raw || typeof raw !== 'object') return base;

  const assetTags: Record<string, string[]> = {};
  if (raw.assetTags && typeof raw.assetTags === 'object') {
    for (const [k, v] of Object.entries(raw.assetTags)) {
      if (Array.isArray(v)) {
        assetTags[k] = Array.from(new Set(v.map((t) => String(t).trim()).filter(Boolean)));
      }
    }
  }

  const verifiedAssets: Record<string, boolean> = {};
  if (raw.verifiedAssets && typeof raw.verifiedAssets === 'object') {
    for (const [k, v] of Object.entries(raw.verifiedAssets)) {
      verifiedAssets[k] = Boolean(v);
    }
  }

  const tagPresets: Record<string, EffectsTagDefaultPreset> = {
    ...structuredClone(DEFAULT_EFFECTS_TAG_PRESETS),
    ...(raw.tagPresets && typeof raw.tagPresets === 'object' ? structuredClone(raw.tagPresets) : {})
  };

  const deletedSet = new Set<string>(
    Array.isArray(raw.deletedBuiltinTagIds)
      ? raw.deletedBuiltinTagIds.map((x) => String(x).trim()).filter(Boolean)
      : []
  );

  const catalogById = new Map<string, EffectsTagDef>();
  const usedNames = new Set<string>();
  const orderedCatalog: EffectsTagDef[] = [];

  const rawCatalog = Array.isArray(raw.tagCatalog) ? raw.tagCatalog : [];
  for (const item of rawCatalog) {
    if (!item || typeof item !== 'object') continue;
    const id = String(item.id ?? '').trim();
    const name = String(item.name ?? '').trim();
    if (!id || !name || catalogById.has(id) || usedNames.has(name)) continue;
    const builtinDef = DEFAULT_EFFECTS_TAG_CATALOG.find((b) => b.id === id);
    if (builtinDef && deletedSet.has(id)) continue;
    const def: EffectsTagDef = {
      id,
      name,
      group: validTagGroup(item.group, builtinDef?.group ?? '自定义'),
      color: typeof item.color === 'string' && item.color.trim() ? item.color.trim() : (builtinDef?.color ?? pickColorForName(name)),
      builtin: Boolean(builtinDef),
      defaultName: builtinDef?.defaultName
    };
    catalogById.set(id, def);
    usedNames.add(name);
    orderedCatalog.push(def);
  }

  // Ensure every non-deleted builtin tag exists in catalog
  for (const builtinDef of DEFAULT_EFFECTS_TAG_CATALOG) {
    if (deletedSet.has(builtinDef.id)) continue;
    if (catalogById.has(builtinDef.id)) continue;
    if (usedNames.has(builtinDef.name)) {
      // Upgrade matching legacy custom tag into the builtin slot
      const idx = orderedCatalog.findIndex((t) => t.name === builtinDef.name);
      if (idx >= 0) {
        orderedCatalog[idx] = {
          ...orderedCatalog[idx],
          id: builtinDef.id,
          builtin: true,
          defaultName: builtinDef.defaultName
        };
        catalogById.set(builtinDef.id, orderedCatalog[idx]);
      }
      continue;
    }
    const clone = structuredClone(builtinDef);
    catalogById.set(clone.id, clone);
    usedNames.add(clone.name);
    orderedCatalog.push(clone);
  }

  // Auto-register any custom tag names already saved on assets
  for (const list of Object.values(assetTags)) {
    for (const tagName of list) {
      if (!usedNames.has(tagName)) {
        const def: EffectsTagDef = {
          id: `custom:${tagName}`,
          name: tagName,
          group: '自定义',
          color: pickColorForName(tagName),
          builtin: false
        };
        usedNames.add(tagName);
        orderedCatalog.push(def);
      }
    }
  }

  // Keep tagPresets aligned with renamed/deleted built-in tags
  for (const b of DEFAULT_EFFECTS_TAG_CATALOG) {
    const defName = b.defaultName ?? b.name;
    if (deletedSet.has(b.id)) {
      delete tagPresets[defName];
      continue;
    }
    const activeDef = catalogById.get(b.id);
    if (activeDef && activeDef.name !== defName) {
      if (!tagPresets[activeDef.name] && tagPresets[defName]) {
        tagPresets[activeDef.name] = structuredClone(tagPresets[defName]);
      }
      delete tagPresets[defName];
    }
  }

  const updatedAt =
    typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) && raw.updatedAt > 0
      ? raw.updatedAt
      : undefined;

  return {
    assetTags,
    verifiedAssets,
    tagPresets,
    tagCatalog: orderedCatalog,
    deletedBuiltinTagIds: Array.from(deletedSet),
    ...(updatedAt !== undefined ? { updatedAt } : {})
  };
}

export function effectsPoolAssetKey(
  file: Pick<LocalMediaFile, 'folderRelativePath' | 'fileName' | 'path'>
): string {
  const rel = file.folderRelativePath
    ? `${file.folderRelativePath}/${file.fileName}`
    : file.fileName;
  return rel || file.path;
}

export function deriveAutoTagsForMediaFile(
  file: Pick<LocalMediaFile, 'folderRelativePath' | 'folderLabel' | 'fileName' | 'kind'>
): string[] {
  const tags = new Set<string>();
  const parts = file.folderRelativePath
    .split('/')
    .map((p) => p.trim())
    .filter(Boolean);
  for (const part of parts) {
    tags.add(part);
  }
  const lower = `${file.folderLabel} ${file.fileName}`.toLowerCase();
  if (lower.includes('到账') || lower.includes('paypal') || lower.includes('pix') || lower.includes('bank') || lower.includes('银行')) {
    tags.add('银行到账');
  }
  if (lower.includes('金币') || lower.includes('coin') || lower.includes('纸币')) {
    tags.add('金币雨');
  }
  if (lower.includes('免责') || lower.includes('disclaimer')) {
    tags.add('免责声明');
  }
  if (file.kind === 'audio') {
    tags.add('音效');
  }
  return Array.from(tags);
}

export function isAssetUsingAutoTags(
  file: Pick<LocalMediaFile, 'folderRelativePath' | 'fileName' | 'path'>,
  meta?: EffectsPoolMeta | null
): boolean {
  if (!meta) return true;
  const key = effectsPoolAssetKey(file);
  return !Object.prototype.hasOwnProperty.call(meta.assetTags, key);
}

const DEFAULT_BUILTIN_TAG_BY_NAME = new Map(
  DEFAULT_EFFECTS_TAG_CATALOG.map((b) => [b.defaultName ?? b.name, b.id])
);
const DEFAULT_BUILTIN_TAG_BY_ID = new Map(DEFAULT_EFFECTS_TAG_CATALOG.map((b) => [b.id, b]));

function resolveTagCatalogIndex(rawMeta?: EffectsPoolMeta | null): {
  byId: Map<string, EffectsTagDef>;
  deletedSet: Set<string>;
} {
  if (!rawMeta || (!rawMeta.tagCatalog && !rawMeta.deletedBuiltinTagIds)) {
    return { byId: DEFAULT_BUILTIN_TAG_BY_ID, deletedSet: new Set<string>() };
  }
  const deletedSet = new Set(Array.isArray(rawMeta.deletedBuiltinTagIds) ? rawMeta.deletedBuiltinTagIds : []);
  if (!Array.isArray(rawMeta.tagCatalog) || rawMeta.tagCatalog.length === 0) {
    return { byId: DEFAULT_BUILTIN_TAG_BY_ID, deletedSet };
  }
  const byId = new Map<string, EffectsTagDef>();
  for (const b of DEFAULT_EFFECTS_TAG_CATALOG) {
    if (!deletedSet.has(b.id)) byId.set(b.id, b);
  }
  for (const t of rawMeta.tagCatalog) {
    if (t && typeof t.id === 'string' && t.id && !deletedSet.has(t.id)) {
      byId.set(t.id, t);
    }
  }
  return { byId, deletedSet };
}

/**
 * Resolves effective display tags for an effects media file:
 * - If the user has explicitly saved tags for this asset key (even []), return them directly (full user control).
 * - Otherwise derive smart initial tags from folder, filename keywords, and optional media probe hints,
 *   respecting custom renames & deletions of built-in tags in tagCatalog.
 * O(1) with respect to assetTags size (avoids O(N^2) normalizeEffectsPoolMeta per file - CHAOS-05).
 */
export function resolveAssetTags(
  file: Pick<LocalMediaFile, 'folderRelativePath' | 'folderLabel' | 'fileName' | 'kind' | 'path'> & {
    fileExtension?: string;
  },
  rawMeta?: EffectsPoolMeta | null,
  extraHint?: { hasAlpha?: boolean }
): string[] {
  const key = effectsPoolAssetKey(file);
  const rawAssetTags = rawMeta?.assetTags;
  if (rawAssetTags && typeof rawAssetTags === 'object' && Object.prototype.hasOwnProperty.call(rawAssetTags, key)) {
    const list = rawAssetTags[key];
    return Array.from(
      new Set((Array.isArray(list) ? list : []).map((t) => String(t ?? '').trim()).filter(Boolean))
    );
  }

  const { byId, deletedSet } = resolveTagCatalogIndex(rawMeta);
  const byDefaultName = DEFAULT_BUILTIN_TAG_BY_NAME;

  const tags = new Set<string>();
  const addBuiltin = (builtinId: string) => {
    if (deletedSet.has(builtinId)) return;
    const def = byId.get(builtinId);
    if (def?.name) tags.add(def.name);
  };

  // Folder path segments -> map to renamed builtin if matched, skip if that builtin was deleted
  const parts = file.folderRelativePath
    .split('/')
    .map((p) => p.trim())
    .filter(Boolean);
  for (const part of parts) {
    const matchedBuiltinId = byDefaultName.get(part);
    if (matchedBuiltinId) {
      addBuiltin(matchedBuiltinId);
    } else {
      tags.add(part);
    }
  }

  const lower = `${file.folderLabel} ${file.fileName}`.toLowerCase();
  const ext = (file.fileExtension ?? file.fileName.split('.').pop() ?? '').toLowerCase();

  // Scene keywords
  if (lower.includes('到账') || lower.includes('paypal') || lower.includes('pix') || lower.includes('bank') || lower.includes('银行')) {
    addBuiltin('builtin:bank_arrival');
  }
  if (lower.includes('金币') || lower.includes('coin') || lower.includes('纸币') || lower.includes('美钞')) {
    addBuiltin('builtin:coin_rain');
  }
  if (lower.includes('倒计时') || lower.includes('countdown') || lower.includes('timer')) {
    addBuiltin('builtin:countdown');
  }
  if (lower.includes('钱包') || lower.includes('wallet') || lower.includes('零钱')) {
    addBuiltin('builtin:wallet');
  }
  if (lower.includes('免责') || lower.includes('disclaimer')) {
    addBuiltin('builtin:disclaimer');
  }
  if (lower.includes('打码') || lower.includes('遮罩') || lower.includes('mosaic')) {
    addBuiltin('builtin:mosaic_mask');
  }

  // Region keywords
  if (lower.includes('美区') || lower.includes('paypal') || lower.includes('cashapp') || lower.includes('usd')) {
    addBuiltin('builtin:region_us');
  }
  if (lower.includes('巴西') || lower.includes('brazil') || lower.includes('pix') || lower.includes('brl')) {
    addBuiltin('builtin:region_br');
  }
  if (lower.includes('印尼') || lower.includes('indonesia') || lower.includes('dana') || lower.includes('idr')) {
    addBuiltin('builtin:region_id');
  }
  if (lower.includes('欧洲') || lower.includes('europe') || lower.includes('eur')) {
    addBuiltin('builtin:region_eu');
  }
  if (lower.includes('中文') || lower.includes('微信') || lower.includes('支付宝')) {
    addBuiltin('builtin:region_zh');
  }

  // Visual / media attributes
  if (
    extraHint?.hasAlpha ||
    lower.includes('透明') ||
    lower.includes('alpha') ||
    (file.kind === 'image' && ext === 'png')
  ) {
    addBuiltin('builtin:attr_alpha');
  }
  if (lower.includes('绿幕') || lower.includes('green') || lower.includes('chroma')) {
    addBuiltin('builtin:attr_chroma');
  }
  if (lower.includes('黑底') || lower.includes('black') || lower.includes('screen')) {
    addBuiltin('builtin:attr_screen');
  }
  if (file.kind === 'audio') {
    addBuiltin('builtin:attr_audio');
  }

  return Array.from(tags);
}

export function ensureTagsExistInCatalog(
  rawMeta: EffectsPoolMeta,
  tagNames: string[],
  defaultGroup: EffectsTagGroup = '自定义'
): EffectsPoolMeta {
  const meta = normalizeEffectsPoolMeta(rawMeta);
  const catalog = [...(meta.tagCatalog ?? [])];
  const existingNames = new Set(catalog.map((t) => t.name));
  for (const rawName of tagNames) {
    const clean = rawName.trim();
    if (!clean || existingNames.has(clean)) continue;
    catalog.push({
      id: `custom:${makeID()}`,
      name: clean,
      group: defaultGroup,
      color: pickColorForName(clean),
      builtin: false
    });
    existingNames.add(clean);
  }
  return { ...meta, tagCatalog: catalog };
}

export function createTagInEffectsPoolMeta(
  rawMeta: EffectsPoolMeta,
  params: { name: string; group?: EffectsTagGroup; color?: string }
): { meta: EffectsPoolMeta; created: EffectsTagDef } {
  const cleanName = params.name.trim();
  if (!cleanName) throw new Error('标签名称不能为空。');
  const meta = normalizeEffectsPoolMeta(rawMeta);
  const catalog = [...(meta.tagCatalog ?? [])];
  const dup = catalog.find((t) => t.name === cleanName);
  if (dup) throw new Error(`标签「${cleanName}」已存在。`);

  const created: EffectsTagDef = {
    id: `custom:${makeID()}`,
    name: cleanName,
    group: validTagGroup(params.group, '自定义'),
    color: params.color?.trim() || pickColorForName(cleanName),
    builtin: false
  };
  catalog.push(created);
  return { meta: { ...meta, tagCatalog: catalog }, created };
}

export function updateTagInEffectsPoolMeta(
  rawMeta: EffectsPoolMeta,
  tagId: string,
  patch: { name?: string; group?: EffectsTagGroup; color?: string }
): { meta: EffectsPoolMeta; oldName: string; newName: string } {
  const meta = normalizeEffectsPoolMeta(rawMeta);
  const catalog = [...(meta.tagCatalog ?? [])];
  const idx = catalog.findIndex((t) => t.id === tagId);
  if (idx < 0) throw new Error('未找到指定的标签。');

  const current = catalog[idx];
  const nextName = patch.name !== undefined ? patch.name.trim() : current.name;
  if (!nextName) throw new Error('标签名称不能为空。');
  if (nextName !== current.name && catalog.some((t, i) => i !== idx && t.name === nextName)) {
    throw new Error(`标签「${nextName}」已存在。`);
  }

  const nextTag: EffectsTagDef = {
    ...current,
    name: nextName,
    group: patch.group !== undefined ? validTagGroup(patch.group, current.group) : current.group,
    color: patch.color !== undefined && patch.color.trim() ? patch.color.trim() : current.color
  };
  catalog[idx] = nextTag;

  const nextAssetTags: Record<string, string[]> = { ...meta.assetTags };
  const nextTagPresets: Record<string, EffectsTagDefaultPreset> = { ...meta.tagPresets };

  if (nextName !== current.name) {
    for (const [k, list] of Object.entries(nextAssetTags)) {
      if (list.includes(current.name)) {
        nextAssetTags[k] = Array.from(
          new Set(list.map((t) => (t === current.name ? nextName : t)))
        );
      }
    }
    const existingPreset =
      nextTagPresets[current.name] ??
      (current.defaultName ? DEFAULT_EFFECTS_TAG_PRESETS[current.defaultName] : undefined);
    if (existingPreset) {
      nextTagPresets[nextName] = structuredClone(existingPreset);
      delete nextTagPresets[current.name];
    }
  }

  return {
    meta: {
      ...meta,
      tagCatalog: catalog,
      assetTags: nextAssetTags,
      tagPresets: nextTagPresets
    },
    oldName: current.name,
    newName: nextName
  };
}

export function deleteTagInEffectsPoolMeta(
  rawMeta: EffectsPoolMeta,
  tagId: string
): { meta: EffectsPoolMeta; deletedName: string } {
  const meta = normalizeEffectsPoolMeta(rawMeta);
  const catalog = [...(meta.tagCatalog ?? [])];
  const target = catalog.find((t) => t.id === tagId);
  if (!target) return { meta, deletedName: '' };

  const nextCatalog = catalog.filter((t) => t.id !== tagId);
  const deletedIds = new Set(meta.deletedBuiltinTagIds ?? []);
  if (target.builtin) {
    deletedIds.add(target.id);
  }

  const nextAssetTags: Record<string, string[]> = {};
  for (const [k, list] of Object.entries(meta.assetTags)) {
    nextAssetTags[k] = list.filter((t) => t !== target.name);
  }

  return {
    meta: {
      ...meta,
      tagCatalog: nextCatalog,
      assetTags: nextAssetTags,
      deletedBuiltinTagIds: Array.from(deletedIds)
    },
    deletedName: target.name
  };
}

export function resetBuiltinTagsInEffectsPoolMeta(rawMeta: EffectsPoolMeta): EffectsPoolMeta {
  const meta = normalizeEffectsPoolMeta(rawMeta);
  const customOnly = (meta.tagCatalog ?? []).filter((t) => !t.builtin);
  const renameMap = new Map<string, string>();
  for (const t of meta.tagCatalog ?? []) {
    if (t.builtin && t.defaultName && t.name !== t.defaultName) {
      renameMap.set(t.name, t.defaultName);
    }
  }

  const nextAssetTags: Record<string, string[]> = {};
  for (const [k, list] of Object.entries(meta.assetTags)) {
    nextAssetTags[k] = Array.from(new Set(list.map((t) => renameMap.get(t) ?? t)));
  }

  const nextPresets: Record<string, EffectsTagDefaultPreset> = {
    ...structuredClone(DEFAULT_EFFECTS_TAG_PRESETS)
  };
  for (const [k, v] of Object.entries(meta.tagPresets)) {
    const mapped = renameMap.get(k) ?? k;
    nextPresets[mapped] = structuredClone(v);
  }

  const builtinNames = new Set(DEFAULT_EFFECTS_TAG_CATALOG.map((b) => b.name));
  const mergedCatalog: EffectsTagDef[] = [
    ...structuredClone(DEFAULT_EFFECTS_TAG_CATALOG),
    ...customOnly.filter((c) => !builtinNames.has(c.name))
  ];

  return {
    ...meta,
    tagCatalog: mergedCatalog,
    deletedBuiltinTagIds: [],
    assetTags: nextAssetTags,
    tagPresets: nextPresets
  };
}

export function remapEffectsPoolMetaKeys(
  rawMeta: EffectsPoolMeta,
  relKeyMoves: Array<[string, string]>
): { meta: EffectsPoolMeta; changed: boolean } {
  if (relKeyMoves.length === 0) return { meta: rawMeta, changed: false };
  const meta = normalizeEffectsPoolMeta(rawMeta);
  let changed = false;

  const remapKey = (key: string): string => {
    for (const [oldPrefixRaw, newPrefixRaw] of relKeyMoves) {
      const oldPrefix = oldPrefixRaw.replace(/^\/+|\/+$/g, '');
      const newPrefix = newPrefixRaw.replace(/^\/+|\/+$/g, '');
      if (!oldPrefix) continue;
      if (key === oldPrefix) return newPrefix;
      if (key.startsWith(`${oldPrefix}/`)) {
        const suffix = key.slice(oldPrefix.length + 1);
        return newPrefix ? `${newPrefix}/${suffix}` : suffix;
      }
    }
    return key;
  };

  const nextAssetTags: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(meta.assetTags)) {
    const nk = remapKey(k);
    if (nk !== k) changed = true;
    nextAssetTags[nk] = v;
  }

  const nextVerified: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(meta.verifiedAssets)) {
    const nk = remapKey(k);
    if (nk !== k) changed = true;
    nextVerified[nk] = v;
  }

  if (!changed) return { meta, changed: false };
  return {
    meta: { ...meta, assetTags: nextAssetTags, verifiedAssets: nextVerified },
    changed: true
  };
}

export function resolvePresetForTags(
  tags: string[],
  customPresets?: Record<string, EffectsTagDefaultPreset>,
  tagCatalog?: EffectsTagDef[]
): EffectsTagDefaultPreset {
  const table = { ...DEFAULT_EFFECTS_TAG_PRESETS, ...(customPresets ?? {}) };
  for (const tag of tags) {
    if (table[tag]) return table[tag];
  }
  // Check renamed built-in tag mapping
  if (tagCatalog && tagCatalog.length > 0) {
    for (const tag of tags) {
      const def = tagCatalog.find((d) => d.name === tag);
      if (def?.defaultName && table[def.defaultName]) {
        return table[def.defaultName];
      }
    }
  }
  // Fuzzy match
  for (const tag of tags) {
    const t = tag.toLowerCase();
    if (t.includes('到账') || t.includes('通知') || t.includes('银行')) return table['银行到账'];
    if (t.includes('金币') || t.includes('雨')) return table['金币雨'];
    if (t.includes('免责') || t.includes('声明')) return table['免责声明'];
    if (t.includes('打码') || t.includes('遮罩')) return table['打码遮罩'];
  }
  return {
    anchor: 'center',
    x: 50,
    y: 48,
    width: 82,
    height: 46,
    timingMode: 'fromStart',
    defaultDuration: 4.5,
    blendMode: '透明通道直叠',
    zPriority: 20
  };
}

// ============================================================================
// Layer Factories
// ============================================================================

export function getLayerTrackID(
  layer: Pick<EffectsLayer, 'id' | 'trackID' | 'kind'>
): string {
  if (layer.kind === 'audio') return '__audio__';
  const raw = typeof layer.trackID === 'string' ? layer.trackID.trim() : '';
  return raw || layer.id;
}

export function getTrackDisplayBaseName(layerName: string): string {
  const trimmed = (layerName || '特效轨').trim();
  const base = trimmed
    .replace(/\s*副本(?:\s+\d+)?$/, '')
    .replace(/\s*\(\d+\)$/, '')
    .trim();
  return base || trimmed;
}

/**
 * Re-assigns contiguous integer zIndex values while keeping all clips belonging to the
 * same visual track adjacent so higher tracks strictly render above lower tracks.
 */
export function normalizeEffectsLayerZIndices(layers: EffectsLayer[]): void {
  const visual = layers.filter((l) => l.kind !== 'audio');
  const audio = layers.filter((l) => l.kind === 'audio');

  const trackMap = new Map<string, EffectsLayer[]>();
  for (const l of visual) {
    const tid = getLayerTrackID(l);
    const list = trackMap.get(tid);
    if (list) list.push(l);
    else trackMap.set(tid, [l]);
  }

  // Iterative min/max avoids spread-operator call stack overflow (`RangeError`) on large tracks (CHAOS-09)
  const trackBounds = new Map<EffectsLayer[], { minZ: number; maxZ: number }>();
  for (const list of trackMap.values()) {
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < list.length; i += 1) {
      const z = list[i].zIndex;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    trackBounds.set(list, { minZ, maxZ });
  }
  const orderedTracks = Array.from(trackMap.values()).sort((a, b) => {
    const ba = trackBounds.get(a)!;
    const bb = trackBounds.get(b)!;
    if (ba.minZ !== bb.minZ) return ba.minZ - bb.minZ;
    return ba.maxZ - bb.maxZ;
  });

  let z = 0;
  for (const clips of orderedTracks) {
    clips.sort((a, b) => a.zIndex - b.zIndex || a.startOffset - b.startOffset);
    for (const c of clips) {
      c.zIndex = z++;
    }
  }

  audio.sort((a, b) => a.zIndex - b.zIndex);
  for (const a of audio) {
    a.zIndex = z++;
  }
}

export function nextLayerZIndex(layers: EffectsLayer[]): number {
  const maxZ = layers.reduce((m, l) => Math.max(m, l.zIndex), 0);
  return maxZ + 1;
}

export const EFFECTS_DRAG_MIME = 'application/x-dramacut-effect';

export type EffectsDragPayload =
  | {
      kind: 'mediaFile';
      file: LocalMediaFile;
      label: string;
      defaultAnchor: EffectsAnchorPreset;
    }
  | {
      kind: 'builtin';
      builtinKind: 'text' | 'dynamicBanner' | 'mosaicMask' | 'audio';
      textVariant?: 'title' | 'disclaimer';
      label: string;
      defaultAnchor: EffectsAnchorPreset;
    };

export function createMediaEffectLayer(params: {
  name: string;
  mediaPath: string;
  mediaKind: 'video' | 'image';
  width: number;
  height: number;
  duration: number;
  hasAlpha: boolean;
  codecName?: string;
  audioTrack?: number | null;
  tags: string[];
  tagPresets?: Record<string, EffectsTagDefaultPreset>;
  tagCatalog?: EffectsTagDef[];
  existingLayers: EffectsLayer[];
  startTime?: number;
  x?: number;
  y?: number;
  anchor?: EffectsAnchorPreset;
}): EffectsLayer {
  const preset = resolvePresetForTags(params.tags, params.tagPresets, params.tagCatalog);
  const effectiveDuration =
    params.mediaKind === 'video' && params.duration > 0.2
      ? Number(params.duration.toFixed(2))
      : preset.defaultDuration;

  let blendMode: EffectsOverlayBlendMode = preset.blendMode;
  if (params.mediaKind === 'video' && !params.hasAlpha) {
    const lower = params.name.toLowerCase();
    if (lower.includes('绿幕') || lower.includes('green') || lower.includes('chroma')) {
      blendMode = '绿幕抠像';
    } else if (lower.includes('黑底') || lower.includes('black') || lower.includes('screen')) {
      blendMode = '黑底去黑（滤色）';
    }
  }

  const hasCustomPos = params.x !== undefined && params.y !== undefined;
  const id = makeID();

  return {
    id,
    trackID: id,
    name: params.name,
    kind: 'media',
    visible: true,
    locked: false,
    zIndex: nextLayerZIndex(params.existingLayers),
    scope: 'template',
    ownerVideoID: null,
    slotBinding: '整条视频',
    anchor: params.anchor ?? (hasCustomPos ? 'custom' : preset.anchor),
    x: hasCustomPos ? Number(Math.max(-50, Math.min(150, params.x!)).toFixed(2)) : preset.x,
    y: hasCustomPos ? Number(Math.max(-50, Math.min(150, params.y!)).toFixed(2)) : preset.y,
    width: preset.width,
    height: preset.height,
    scale: 1.0,
    opacity: 1.0,
    timingMode: preset.timingMode,
    startOffset: preset.timingMode === 'fullDuration' ? 0 : Math.max(0, Number((params.startTime ?? 0).toFixed(2))),
    duration: effectiveDuration,
    playbackMode: '单次播放（播完消失）',
    playbackRate: 1.0,
    mediaPath: params.mediaPath,
    mediaKind: params.mediaKind,
    mediaWidth: params.width,
    mediaHeight: params.height,
    mediaDuration: params.duration,
    mediaHasAlpha: params.hasAlpha,
    mediaCodecName: params.codecName ?? '',
    mediaAudioTrack: params.audioTrack ?? null,
    mediaTrimStart: 0,
    mediaTrimEnd: null,
    blendMode,
    chromaSimilarity: 0.3,
    chromaBlend: 0.1,
    lumaThreshold: 0.06,
    mediaVolume: 1.0,
    muteMediaAudio: false,
    sourceTagHint: params.tags[0] ?? ''
  };
}

// ============================================================================
// Custom Fonts, Text Style Presets, Missing Font Diagnostics & Fade Math
// ============================================================================

export const DEFAULT_TEXT_FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';

/**
 * Computes a deterministic, CSS-safe ASCII font-family identifier for a portable font key.
 * Pure JS (no Node crypto dependency) so renderer, main, and tests produce identical values.
 */
export function fontCssFamilyForId(fontId: string): string {
  const clean = fontId.normalize('NFC');
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch + ((i + 1) * 31);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `DCFont_${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/**
 * Canonical Unicode-NFC + case-insensitive lookup key for portable font IDs so
 * macOS NFD filenames (`Cafe\u0301Font.ttf`) match NFC/Windows references cleanly (QA-P2-14).
 */
export function normalizeFontIdKey(fontId?: string | null): string {
  return (fontId ?? '').trim().normalize('NFC').toLowerCase();
}

export function resolveTextFontStack(
  layer: Pick<EffectsLayer, 'fontId'>,
  availableFonts?: ReadonlyArray<Pick<EffectsFontItem, 'id' | 'cssFamily'>>
): { cssStack: string; isMissing: boolean; matchedCssFamily: string | null } {
  const id = (layer.fontId ?? '').trim();
  if (!id) {
    return { cssStack: DEFAULT_TEXT_FONT_STACK, isMissing: false, matchedCssFamily: null };
  }
  const targetKey = normalizeFontIdKey(id);
  if (availableFonts) {
    const matched = availableFonts.find((f) => normalizeFontIdKey(f.id) === targetKey);
    if (!matched) {
      return { cssStack: DEFAULT_TEXT_FONT_STACK, isMissing: true, matchedCssFamily: null };
    }
    return {
      cssStack: `"${matched.cssFamily}", ${DEFAULT_TEXT_FONT_STACK}`,
      isMissing: false,
      matchedCssFamily: matched.cssFamily
    };
  }
  const fam = fontCssFamilyForId(id);
  return {
    cssStack: `"${fam}", ${DEFAULT_TEXT_FONT_STACK}`,
    isMissing: false,
    matchedCssFamily: fam
  };
}

export function isLayerFontMissing(
  layer: Pick<EffectsLayer, 'kind' | 'fontId'>,
  availableFonts: ReadonlyArray<Pick<EffectsFontItem, 'id'>>
): boolean {
  if (layer.kind !== 'text') return false;
  const targetKey = normalizeFontIdKey(layer.fontId);
  if (!targetKey) return false;
  return !availableFonts.some((f) => normalizeFontIdKey(f.id) === targetKey);
}

export interface MissingFontReference {
  fontId: string;
  fontLabel: string;
  layerNames: string[];
}

export function findMissingFontsInLayers(
  layers: EffectsLayer[],
  videos: EffectsVideoItem[],
  availableFonts: ReadonlyArray<Pick<EffectsFontItem, 'id'>>,
  targetVideoIDs?: string[],
  subtitleConfig?: EffectsSubtitleConfig | null
): MissingFontReference[] {
  const installed = new Set(availableFonts.map((f) => normalizeFontIdKey(f.id)));
  const missingMap = new Map<string, { fontLabel: string; layerNames: Set<string> }>();

  const record = (fontId: string, fontLabel: string | undefined, layerName: string) => {
    const cleanId = fontId.trim();
    const normKey = normalizeFontIdKey(cleanId);
    if (!normKey || installed.has(normKey)) return;
    let entry = missingMap.get(cleanId);
    if (!entry) {
      const fallbackName = cleanId.split('/').pop()?.replace(/\.[^.]+$/, '') || cleanId;
      entry = {
        fontLabel: (fontLabel || '').trim() || fallbackName,
        layerNames: new Set<string>()
      };
      missingMap.set(cleanId, entry);
    }
    entry.layerNames.add(layerName || '文字图层');
  };

  const targetVideos =
    targetVideoIDs && targetVideoIDs.length > 0
      ? videos.filter((v) => targetVideoIDs.includes(v.id))
      : videos;

  if (targetVideos.length === 0) {
    for (const layer of layers) {
      if (layer.kind !== 'text' || !layer.visible) continue;
      if (layer.fontId) record(layer.fontId, layer.fontLabel, layer.name);
    }
  } else {
    for (const vid of targetVideos) {
      for (const layer of layers) {
        if (layer.kind !== 'text') continue;
        if (!isLayerVisibleOnVideo(layer, vid)) continue;
        const eff = getEffectiveLayerForVideo(layer, vid);
        if (!eff.visible) continue;
        if (eff.fontId) record(eff.fontId, eff.fontLabel, eff.name);
      }
      if (
        subtitleConfig?.enabled &&
        subtitleConfig.fontId &&
        Array.isArray(vid.subtitleCues) &&
        vid.subtitleCues.some((c) => c.enabled && (c.text.trim() || (c.translation ?? '').trim()))
      ) {
        record(subtitleConfig.fontId, subtitleConfig.fontLabel, '字幕轨');
      }
    }
  }

  return Array.from(missingMap.entries()).map(([fontId, info]) => ({
    fontId,
    fontLabel: info.fontLabel,
    layerNames: Array.from(info.layerNames)
  }));
}

export const BUILTIN_TEXT_STYLE_PRESETS: EffectsTextStylePreset[] = [
  {
    id: 'builtin:text_yellow_stroke',
    name: '黄字黑边大字',
    builtin: true,
    createdAt: 0,
    style: {
      fontSize: 66,
      fontBold: true,
      fontItalic: false,
      textColor: '#FFE047',
      textAlign: 'center',
      letterSpacing: 1,
      lineHeight: 1.24,
      strokeEnabled: true,
      strokeColor: '#000000',
      strokeWidth: 7,
      shadowEnabled: true,
      shadowColor: '#000000',
      shadowBlur: 10,
      bgEnabled: false,
      bgColor: '#000000',
      bgAlpha: 0.7,
      bgRadius: 14,
      bgFitText: true
    }
  },
  {
    id: 'builtin:text_red_bar',
    name: '红底白字爆款条',
    builtin: true,
    createdAt: 0,
    style: {
      fontSize: 54,
      fontBold: true,
      fontItalic: false,
      textColor: '#FFFFFF',
      textAlign: 'center',
      letterSpacing: 1,
      lineHeight: 1.28,
      strokeEnabled: false,
      strokeColor: '#7F1D1D',
      strokeWidth: 3,
      shadowEnabled: true,
      shadowColor: '#000000',
      shadowBlur: 6,
      bgEnabled: true,
      bgColor: '#DC2626',
      bgAlpha: 0.94,
      bgRadius: 16,
      bgFitText: true
    }
  },
  {
    id: 'builtin:text_white_stroke',
    name: '白字黑边钩子',
    builtin: true,
    createdAt: 0,
    style: {
      fontSize: 58,
      fontBold: true,
      fontItalic: false,
      textColor: '#FFFFFF',
      textAlign: 'center',
      letterSpacing: 0.5,
      lineHeight: 1.28,
      strokeEnabled: true,
      strokeColor: '#0F172A',
      strokeWidth: 6,
      shadowEnabled: true,
      shadowColor: '#000000',
      shadowBlur: 12,
      bgEnabled: false,
      bgColor: '#000000',
      bgAlpha: 0.6,
      bgRadius: 12,
      bgFitText: true
    }
  },
  {
    id: 'builtin:text_dark_gold',
    name: '黑底金字高端',
    builtin: true,
    createdAt: 0,
    style: {
      fontSize: 50,
      fontBold: true,
      fontItalic: false,
      textColor: '#FDE047',
      textAlign: 'center',
      letterSpacing: 2,
      lineHeight: 1.3,
      strokeEnabled: false,
      strokeColor: '#000000',
      strokeWidth: 2,
      shadowEnabled: false,
      shadowColor: '#000000',
      shadowBlur: 6,
      bgEnabled: true,
      bgColor: '#0B1120',
      bgAlpha: 0.86,
      bgRadius: 14,
      bgFitText: true
    }
  },
  {
    id: 'builtin:text_disclaimer',
    name: '清透免责小字',
    builtin: true,
    createdAt: 0,
    style: {
      fontSize: 30,
      fontBold: false,
      fontItalic: false,
      textColor: '#FFFFFF',
      textAlign: 'center',
      letterSpacing: 0,
      lineHeight: 1.32,
      strokeEnabled: false,
      strokeColor: '#000000',
      strokeWidth: 2,
      shadowEnabled: true,
      shadowColor: '#000000',
      shadowBlur: 5,
      bgEnabled: true,
      bgColor: '#000000',
      bgAlpha: 0.55,
      bgRadius: 10,
      bgFitText: true
    }
  }
];

export function extractTextStyleSpecFromLayer(layer: EffectsLayer): EffectsTextStyleSpec {
  const bgAlpha = Math.max(0, Math.min(1, layer.bgAlpha ?? 0.55));
  const bgEnabled = layer.bgEnabled !== undefined ? Boolean(layer.bgEnabled) : bgAlpha > 0.01;
  return {
    fontId: layer.fontId ?? null,
    fontLabel: layer.fontLabel ?? '',
    fontSize: layer.fontSize ?? 30,
    fontBold: layer.fontBold ?? true,
    fontItalic: layer.fontItalic ?? false,
    textColor: layer.textColor || '#FFFFFF',
    textAlign: layer.textAlign ?? 'center',
    letterSpacing: layer.letterSpacing ?? 0,
    lineHeight: layer.lineHeight ?? 1.32,
    strokeEnabled: Boolean(layer.strokeEnabled),
    strokeColor: layer.strokeColor || '#000000',
    strokeWidth: layer.strokeWidth ?? 6,
    shadowEnabled: layer.shadowEnabled !== undefined ? Boolean(layer.shadowEnabled) : true,
    shadowColor: layer.shadowColor || '#000000',
    shadowBlur: layer.shadowBlur ?? 6,
    bgEnabled,
    bgColor: layer.bgColor || '#000000',
    bgAlpha,
    bgRadius: layer.bgRadius ?? 12,
    bgFitText: layer.bgFitText !== false
  };
}

export function buildPatchFromTextStylePreset(
  preset: EffectsTextStylePreset
): EffectsLayerOverride {
  const s = preset.style;
  const patch: EffectsLayerOverride = {
    fontSize: s.fontSize,
    fontBold: s.fontBold,
    fontItalic: s.fontItalic,
    textColor: s.textColor,
    textAlign: s.textAlign,
    letterSpacing: s.letterSpacing,
    lineHeight: s.lineHeight,
    strokeEnabled: s.strokeEnabled,
    strokeColor: s.strokeColor,
    strokeWidth: s.strokeWidth,
    shadowEnabled: s.shadowEnabled,
    shadowColor: s.shadowColor,
    shadowBlur: s.shadowBlur,
    bgEnabled: s.bgEnabled,
    bgColor: s.bgColor,
    bgAlpha: s.bgAlpha,
    bgRadius: s.bgRadius,
    bgFitText: s.bgFitText !== false
  };
  // Built-in style presets preserve the layer's current imported font; user presets restore their saved font!
  if (!preset.builtin && s.fontId !== undefined) {
    patch.fontId = s.fontId;
    patch.fontLabel = s.fontLabel ?? '';
  }
  return patch;
}

export function clampLayerFadeDurations(
  layerDuration: number,
  fadeInRaw?: number | null,
  fadeOutRaw?: number | null
): { fadeIn: number; fadeOut: number } {
  const dur = Math.max(0.05, Number.isFinite(layerDuration) ? layerDuration : 0.05);
  let fadeIn = Math.max(0, Math.min(3.0, Number(fadeInRaw) || 0));
  let fadeOut = Math.max(0, Math.min(3.0, Number(fadeOutRaw) || 0));
  const sum = fadeIn + fadeOut;
  if (sum > dur && sum > 0.001) {
    const ratio = dur / sum;
    fadeIn = Number((fadeIn * ratio).toFixed(3));
    fadeOut = Number((fadeOut * ratio).toFixed(3));
  }
  return {
    fadeIn: fadeIn >= 0.02 ? Number(fadeIn.toFixed(3)) : 0,
    fadeOut: fadeOut >= 0.02 ? Number(fadeOut.toFixed(3)) : 0
  };
}

export function resolveLayerFadeAlpha(
  layer: Pick<EffectsLayer, 'fadeInDuration' | 'fadeOutDuration'>,
  elapsed: number,
  layerDuration: number
): number {
  const { fadeIn, fadeOut } = clampLayerFadeDurations(
    layerDuration,
    layer.fadeInDuration,
    layer.fadeOutDuration
  );
  let mult = 1.0;
  if (fadeIn > 0 && elapsed < fadeIn) {
    mult = Math.min(mult, Math.max(0, elapsed / fadeIn));
  }
  if (fadeOut > 0 && elapsed > layerDuration - fadeOut) {
    mult = Math.min(mult, Math.max(0, (layerDuration - elapsed) / fadeOut));
  }
  return Math.max(0, Math.min(1, mult));
}

export function createTextTitleLayer(params: {
  existingLayers: EffectsLayer[];
  text?: string;
  name?: string;
  startTime?: number;
  duration?: number;
  timingMode?: EffectsLayer['timingMode'];
  x?: number;
  y?: number;
  anchor?: EffectsAnchorPreset;
  fontId?: string | null;
  fontLabel?: string;
}): EffectsLayer {
  const hasCustomPos = params.x !== undefined && params.y !== undefined;
  const timingMode = params.timingMode ?? 'fromStart';
  const defaultStyle = BUILTIN_TEXT_STYLE_PRESETS[0].style;
  const id = makeID();
  return {
    id,
    trackID: id,
    name: params.name ?? '标题文字',
    kind: 'text',
    visible: true,
    locked: false,
    zIndex: nextLayerZIndex(params.existingLayers),
    scope: 'template',
    ownerVideoID: null,
    slotBinding: '整条视频',
    anchor: params.anchor ?? (hasCustomPos ? 'custom' : 'center'),
    x: hasCustomPos ? Number(Math.max(-50, Math.min(150, params.x!)).toFixed(2)) : 50,
    y: hasCustomPos ? Number(Math.max(-50, Math.min(150, params.y!)).toFixed(2)) : 28,
    width: 88,
    height: 14,
    scale: 1.0,
    opacity: 1.0,
    timingMode,
    startOffset: timingMode === 'fullDuration' ? 0 : Math.max(0, Number((params.startTime ?? 0).toFixed(2))),
    duration: Math.max(0.5, Number((params.duration ?? 4.0).toFixed(2))),
    playbackMode: '单次播放（播完消失）',
    text: params.text ?? '限时领取看剧奖励',
    fontId: params.fontId ?? null,
    fontLabel: params.fontLabel ?? '',
    fontSize: defaultStyle.fontSize ?? 66,
    fontBold: defaultStyle.fontBold ?? true,
    fontItalic: defaultStyle.fontItalic ?? false,
    textColor: defaultStyle.textColor,
    textAlign: defaultStyle.textAlign ?? 'center',
    letterSpacing: defaultStyle.letterSpacing ?? 1,
    lineHeight: defaultStyle.lineHeight ?? 1.24,
    strokeEnabled: defaultStyle.strokeEnabled,
    strokeColor: defaultStyle.strokeColor,
    strokeWidth: defaultStyle.strokeWidth,
    shadowEnabled: defaultStyle.shadowEnabled,
    shadowColor: defaultStyle.shadowColor,
    shadowBlur: defaultStyle.shadowBlur,
    bgEnabled: defaultStyle.bgEnabled,
    bgColor: defaultStyle.bgColor,
    bgAlpha: defaultStyle.bgAlpha,
    bgRadius: defaultStyle.bgRadius,
    bgFitText: true,
    fadeInDuration: 0,
    fadeOutDuration: 0,
    sourceTagHint: '标题文字'
  };
}

export function createTextDisclaimerLayer(params: {
  existingLayers: EffectsLayer[];
  text?: string;
  name?: string;
  startTime?: number;
  timingMode?: EffectsLayer['timingMode'];
  x?: number;
  y?: number;
  anchor?: EffectsAnchorPreset;
  tagPresets?: Record<string, EffectsTagDefaultPreset>;
  fontId?: string | null;
  fontLabel?: string;
}): EffectsLayer {
  const preset = resolvePresetForTags(['免责声明'], params.tagPresets);
  const hasCustomPos = params.x !== undefined && params.y !== undefined;
  const timingMode = params.timingMode ?? 'fullDuration';
  const id = makeID();
  return {
    id,
    trackID: id,
    name: params.name ?? '底部免责声明',
    kind: 'text',
    visible: true,
    locked: false,
    zIndex: nextLayerZIndex(params.existingLayers),
    scope: 'template',
    ownerVideoID: null,
    slotBinding: '整条视频',
    anchor: params.anchor ?? (hasCustomPos ? 'custom' : preset.anchor),
    x: hasCustomPos ? Number(Math.max(-50, Math.min(150, params.x!)).toFixed(2)) : preset.x,
    y: hasCustomPos ? Number(Math.max(-50, Math.min(150, params.y!)).toFixed(2)) : preset.y,
    width: preset.width,
    height: preset.height,
    scale: 1.0,
    opacity: 0.95,
    timingMode,
    startOffset: timingMode === 'fullDuration' ? 0 : Math.max(0, Number((params.startTime ?? 0).toFixed(2))),
    duration: timingMode === 'fullDuration' ? 15 : 5.0,
    playbackMode: '单次播放（播完消失）',
    text: params.text ?? '* 奖励金额因活动规则而异，具体以 App 内实际到账为准',
    fontId: params.fontId ?? null,
    fontLabel: params.fontLabel ?? '',
    fontSize: 30,
    fontBold: false,
    fontItalic: false,
    textColor: '#FFFFFF',
    bgEnabled: true,
    bgColor: '#000000',
    bgAlpha: 0.55,
    bgRadius: 10,
    bgFitText: true,
    textAlign: 'center',
    letterSpacing: 0,
    lineHeight: 1.32,
    strokeEnabled: false,
    strokeColor: '#000000',
    strokeWidth: 4,
    shadowEnabled: true,
    shadowColor: '#000000',
    shadowBlur: 5,
    fadeInDuration: 0,
    fadeOutDuration: 0,
    sourceTagHint: '免责声明'
  };
}

export function createDynamicBannerLayer(params: {
  existingLayers: EffectsLayer[];
  startTime?: number;
  walletStyle?: EffectsWalletBadgeStyle;
  appName?: string;
  amountText?: string;
  subText?: string;
  timeLabel?: string;
  x?: number;
  y?: number;
  anchor?: EffectsAnchorPreset;
  tagPresets?: Record<string, EffectsTagDefaultPreset>;
}): EffectsLayer {
  const preset = resolvePresetForTags(['银行到账'], params.tagPresets);
  const hasCustomPos = params.x !== undefined && params.y !== undefined;
  const id = makeID();
  return {
    id,
    trackID: id,
    name: params.appName ? `到账通知·${params.appName}` : '银行到账通知（动态）',
    kind: 'dynamicBanner',
    visible: true,
    locked: false,
    zIndex: nextLayerZIndex(params.existingLayers),
    scope: 'template',
    ownerVideoID: null,
    slotBinding: '整条视频',
    anchor: params.anchor ?? (hasCustomPos ? 'custom' : preset.anchor),
    x: hasCustomPos ? Number(Math.max(-50, Math.min(150, params.x!)).toFixed(2)) : preset.x,
    y: hasCustomPos ? Number(Math.max(-50, Math.min(150, params.y!)).toFixed(2)) : preset.y,
    width: preset.width,
    height: preset.height,
    scale: 1.0,
    opacity: 1.0,
    timingMode: 'fromStart',
    startOffset: Math.max(0, Number((params.startTime ?? 1.5).toFixed(2))),
    duration: preset.defaultDuration,
    playbackMode: '单次播放（播完消失）',
    bannerAppName: params.appName ?? 'PayPal 到账通知',
    bannerAmountText: params.amountText ?? '+$50.00',
    bannerSubText: params.subText ?? '您已收到一笔看剧奖励转账，点击查看详情',
    bannerTimeLabel: params.timeLabel ?? '刚刚',
    bannerAccentColor: '#22C55E',
    bannerWalletStyle: params.walletStyle ?? 'PayPal',
    sourceTagHint: '银行到账'
  };
}

export function createMosaicMaskLayer(params: {
  existingLayers: EffectsLayer[];
  ownerVideoID?: string | null;
  scope?: 'template' | 'videoOnly';
  startTime?: number;
  duration?: number;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  maskStyle?: EffectsMaskStyle;
  name?: string;
}): EffectsLayer {
  const isCustomBox = params.x !== undefined && params.y !== undefined;
  const id = makeID();
  return {
    id,
    trackID: id,
    name: params.name ?? '隐私打码遮罩',
    kind: 'mosaicMask',
    visible: true,
    locked: false,
    zIndex: nextLayerZIndex(params.existingLayers),
    scope: params.scope ?? (params.ownerVideoID ? 'videoOnly' : 'template'),
    ownerVideoID: params.scope === 'template' ? null : (params.ownerVideoID ?? null),
    slotBinding: '整条视频',
    anchor: isCustomBox ? 'custom' : 'center',
    x: params.x ?? 50,
    y: params.y ?? 26,
    width: params.width ?? 44,
    height: params.height ?? 9,
    scale: 1.0,
    opacity: 1.0,
    timingMode: 'fromStart',
    startOffset: Math.max(0, Number((params.startTime ?? 0).toFixed(2))),
    duration: Math.max(0.5, Number((params.duration ?? 5.0).toFixed(2))),
    playbackMode: '单次播放（播完消失）',
    maskStyle: params.maskStyle ?? 'mosaic',
    maskIntensity: 14,
    maskColor: '#0F172A',
    sourceTagHint: '打码遮罩'
  };
}

export function createAudioSFXLayer(params: {
  existingLayers: EffectsLayer[];
  name: string;
  startTime?: number;
  duration?: number;
  audioPath?: string;
  builtinSoundPack?: EffectsSoundPack;
  builtinSFXSlot?: EffectsSFXSlot;
}): EffectsLayer {
  return {
    id: makeID(),
    name: params.name,
    kind: 'audio',
    visible: true,
    locked: false,
    zIndex: nextLayerZIndex(params.existingLayers),
    scope: 'template',
    ownerVideoID: null,
    slotBinding: '整条视频',
    anchor: 'center',
    x: 50,
    y: 50,
    width: 10,
    height: 10,
    scale: 1.0,
    opacity: 1.0,
    timingMode: 'fromStart',
    startOffset: Math.max(0, Number((params.startTime ?? 1.5).toFixed(2))),
    duration: Math.max(0.4, Number((params.duration ?? 2.2).toFixed(2))),
    playbackMode: '单次播放（播完消失）',
    playbackRate: 1.0,
    audioPath: params.audioPath ?? '',
    builtinSoundPack: params.builtinSoundPack ?? '清脆金币收银风',
    builtinSFXSlot: params.builtinSFXSlot ?? '到账提示音',
    audioVolume: 0.9,
    sourceTagHint: '音效'
  };
}

// ============================================================================
// Effects Speed (Playback Rate) & Layer Copy/Paste Helpers
// ============================================================================

export const EFFECTS_SPEED_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const;
export const MIN_EFFECT_PLAYBACK_RATE = 0.25;
export const MAX_EFFECT_PLAYBACK_RATE = 4.0;

export function normalizePlaybackRate(rate?: number | null): number {
  const n = Number(rate);
  if (!Number.isFinite(n) || n <= 0) return 1.0;
  return Number(
    Math.max(MIN_EFFECT_PLAYBACK_RATE, Math.min(MAX_EFFECT_PLAYBACK_RATE, n)).toFixed(2)
  );
}

export function formatPlaybackRate(rate?: number | null): string {
  const r = normalizePlaybackRate(rate);
  const txt = Number.isInteger(r) ? `${r}` : `${Number(r.toFixed(2))}`;
  return `${txt}x`;
}

export function isLayerSpeedAdjustable(layer: Pick<EffectsLayer, 'kind' | 'mediaKind'>): boolean {
  return (layer.kind === 'media' && layer.mediaKind === 'video') || layer.kind === 'audio';
}

/**
 * Builds a universally compatible FFmpeg `atempo` filter chain for rates in [0.25, 4.0].
 * Returns null when rate is effectively 1.0x.
 */
export function buildFFmpegAtempoFilter(rate?: number | null): string | null {
  const r = normalizePlaybackRate(rate);
  if (Math.abs(r - 1.0) < 0.005) return null;
  return buildExactFFmpegAtempoFilter(r);
}

/**
 * Builds an FFmpeg `atempo` filter chain WITHOUT 2-decimal rounding or tight [0.25, 4.0] clamping
 * so fine dedup speed multipliers (e.g. 1.0149x or 4.0 * 1.02 = 4.08x) stay frame-accurate with setpts.
 */
export function buildExactFFmpegAtempoFilter(rate?: number | null): string | null {
  const n = Number(rate);
  if (!Number.isFinite(n) || n <= 0) return null;
  const r = Math.max(0.2, Math.min(4.5, n));
  if (Math.abs(r - 1.0) < 0.0005) return null;
  const parts: string[] = [];
  let rem = r;
  while (rem > 2.0) {
    parts.push('atempo=2.0');
    rem /= 2.0;
  }
  while (rem < 0.5) {
    parts.push('atempo=0.5');
    rem /= 0.5;
  }
  if (Math.abs(rem - 1.0) > 0.0002) {
    parts.push(`atempo=${rem.toFixed(4)}`);
  }
  return parts.length > 0 ? parts.join(',') : null;
}

/**
 * Computes the updated timeline duration when changing a layer's playbackRate.
 * - Full-duration layers or looping video layers keep their existing timeline duration.
 * - Single-play video layers and audio layers scale duration inversely with speed.
 */
export function computeLayerDurationForSpeedChange(
  layer: Pick<
    EffectsLayer,
    | 'kind'
    | 'mediaKind'
    | 'timingMode'
    | 'playbackMode'
    | 'playbackRate'
    | 'duration'
    | 'mediaDuration'
    | 'mediaTrimStart'
    | 'mediaTrimEnd'
  >,
  nextRateRaw: number
): number | undefined {
  if (!isLayerSpeedAdjustable(layer)) return undefined;
  if (layer.timingMode === 'fullDuration') return undefined;
  if (layer.kind === 'media' && layer.playbackMode === '循环铺满（跟随高光）') return undefined;

  const oldRate = normalizePlaybackRate(layer.playbackRate);
  const newRate = normalizePlaybackRate(nextRateRaw);
  if (Math.abs(oldRate - newRate) < 0.001) return undefined;

  if (
    layer.kind === 'media' &&
    layer.mediaKind === 'video' &&
    layer.mediaDuration != null &&
    layer.mediaDuration > 0.1
  ) {
    const trimStart = Math.max(0, layer.mediaTrimStart ?? 0);
    const trimEnd =
      layer.mediaTrimEnd != null
        ? Math.min(layer.mediaDuration, layer.mediaTrimEnd)
        : layer.mediaDuration;
    const sourceLen = Math.max(0.1, trimEnd - trimStart);
    const expectedOldDur = sourceLen / oldRate;
    if (Math.abs(layer.duration - expectedOldDur) <= 0.15) {
      return Math.max(0.2, Math.min(600, Number((sourceLen / newRate).toFixed(2))));
    }
  }

  const scaled = (Math.max(0.2, layer.duration) * oldRate) / newRate;
  return Math.max(0.2, Math.min(600, Number(scaled.toFixed(2))));
}

export function nextDuplicateLayerName(
  sourceName: string,
  existingLayers: Array<Pick<EffectsLayer, 'name'>>
): string {
  const trimmed = (sourceName || '特效层').trim();
  const base = trimmed.replace(/\s*副本(?:\s+\d+)?$/, '').trim() || trimmed;
  const used = new Set(existingLayers.map((l) => l.name));
  const first = `${base} 副本`;
  if (!used.has(first)) return first;
  let idx = 2;
  while (used.has(`${base} 副本 ${idx}`)) {
    idx += 1;
  }
  return `${base} 副本 ${idx}`;
}

export interface TrackTimeInterval {
  start: number;
  end: number;
}

export function findNonOverlappingTrackSlot(params: {
  occupied: TrackTimeInterval[];
  preferredStart: number;
  duration: number;
  scopeStart: number;
  scopeEnd: number;
  explicitTargetTime?: boolean;
  searchBeforeFallback?: boolean;
}): number | null {
  const EPS = 0.02;
  const MIN_TAIL_ROOM = 0.25;
  const {
    scopeStart,
    scopeEnd,
    explicitTargetTime = false,
    searchBeforeFallback = true
  } = params;
  const dur = Math.max(0.2, params.duration);
  if (scopeEnd - scopeStart < 0.2) return null;

  const intervals = params.occupied
    .map((iv) => ({
      start: Math.max(scopeStart, iv.start),
      end: Math.min(scopeEnd, iv.end)
    }))
    .filter((iv) => iv.end - iv.start > EPS)
    .sort((a, b) => a.start - b.start || a.end - b.end);

  const merged: TrackTimeInterval[] = [];
  for (const iv of intervals) {
    const last = merged[merged.length - 1];
    if (last && iv.start <= last.end + EPS) {
      last.end = Math.max(last.end, iv.end);
    } else {
      merged.push({ start: iv.start, end: iv.end });
    }
  }

  const gaps: TrackTimeInterval[] = [];
  let cursor = scopeStart;
  for (const iv of merged) {
    if (iv.start > cursor + EPS) {
      gaps.push({ start: cursor, end: iv.start });
    }
    cursor = Math.max(cursor, iv.end);
  }
  if (scopeEnd > cursor + EPS) {
    gaps.push({ start: cursor, end: scopeEnd });
  }

  if (gaps.length === 0) return null;

  const pref = Math.max(scopeStart, Math.min(scopeEnd, params.preferredStart));

  // Pass 1: First full-duration fit at or after preferredStart (or direct empty open-tail paste)
  for (const g of gaps) {
    if (g.end <= pref + EPS) continue;
    const cand = Math.max(g.start, pref);
    if (cand + dur <= g.end + EPS) {
      return Number(cand.toFixed(2));
    }
    const isOpenTail = Math.abs(g.end - scopeEnd) <= EPS;
    if (
      explicitTargetTime &&
      isOpenTail &&
      Math.abs(cand - pref) <= EPS &&
      scopeEnd - cand >= Math.min(dur, MIN_TAIL_ROOM)
    ) {
      return Number(cand.toFixed(2));
    }
  }

  // Pass 2: Full-duration gap earlier on the same track (nearest before preferredStart)
  if (searchBeforeFallback) {
    for (let i = gaps.length - 1; i >= 0; i--) {
      const g = gaps[i];
      if (g.start >= pref - EPS) continue;
      if (g.end - g.start + EPS >= dur) {
        const cand = Math.max(g.start, Math.min(pref, g.end - dur));
        return Number(cand.toFixed(2));
      }
    }
  }

  // Pass 3: Meaningful open-tail space at or after preferredStart
  const lastGap = gaps[gaps.length - 1];
  if (lastGap && Math.abs(lastGap.end - scopeEnd) <= EPS) {
    const cand = Math.max(lastGap.start, pref);
    if (scopeEnd - cand >= Math.min(dur, MIN_TAIL_ROOM)) {
      return Number(cand.toFixed(2));
    }
  }

  return null;
}

export function clampDragStartOnTrack(params: {
  siblings: TrackTimeInterval[];
  candidateStart: number;
  duration: number;
  scopeStart: number;
  scopeEnd: number;
  fallbackStart: number;
}): number {
  const EPS = 0.02;
  const { scopeStart, scopeEnd, fallbackStart } = params;
  const dur = Math.max(0.2, params.duration);
  const maxAllowedStart = Math.max(scopeStart, scopeEnd - 0.2);
  const rawCand = Math.max(scopeStart, Math.min(maxAllowedStart, params.candidateStart));

  const intervals = params.siblings
    .map((iv) => ({
      start: Math.max(scopeStart, iv.start),
      end: Math.min(scopeEnd, iv.end)
    }))
    .filter((iv) => iv.end - iv.start > EPS)
    .sort((a, b) => a.start - b.start || a.end - b.end);

  if (intervals.length === 0) return Number(rawCand.toFixed(2));

  const merged: TrackTimeInterval[] = [];
  for (const iv of intervals) {
    const last = merged[merged.length - 1];
    if (last && iv.start <= last.end + EPS) {
      last.end = Math.max(last.end, iv.end);
    } else {
      merged.push({ start: iv.start, end: iv.end });
    }
  }

  const gaps: TrackTimeInterval[] = [];
  let cursor = scopeStart;
  for (const iv of merged) {
    if (iv.start > cursor + EPS) {
      gaps.push({ start: cursor, end: iv.start });
    }
    cursor = Math.max(cursor, iv.end);
  }
  if (scopeEnd > cursor + EPS) {
    gaps.push({ start: cursor, end: scopeEnd });
  }

  const validRanges: Array<{ min: number; max: number }> = [];
  for (const g of gaps) {
    const isOpenTail = Math.abs(g.end - scopeEnd) <= EPS;
    if (isOpenTail) {
      if (g.end - g.start >= 0.2 - EPS) {
        validRanges.push({ min: g.start, max: Math.max(g.start, maxAllowedStart) });
      }
    } else if (g.end - g.start + EPS >= dur) {
      validRanges.push({ min: g.start, max: Math.max(g.start, g.end - dur) });
    }
  }

  if (validRanges.length === 0) {
    return Number(Math.max(scopeStart, Math.min(maxAllowedStart, fallbackStart)).toFixed(2));
  }

  let bestStart = validRanges[0].min;
  let bestDist = Infinity;
  for (const r of validRanges) {
    const clamped = Math.max(r.min, Math.min(r.max, rawCand));
    const dist = Math.abs(clamped - rawCand);
    if (dist < bestDist) {
      bestDist = dist;
      bestStart = clamped;
    }
  }

  return Number(bestStart.toFixed(2));
}

export interface VisualTrackRow {
  trackID: string;
  displayName: string;
  accentLayer: EffectsLayer;
  zIndex: number;
  clips: EffectsLayer[];
  clipSubRows: Map<string, number>;
  subRowCount: number;
  allVideoOnly: boolean;
  anyVisible: boolean;
  allLocked: boolean;
}

export function groupVisualLayersIntoTracks(
  layers: EffectsLayer[],
  baseItem: Pick<EffectsVideoItem, 'duration' | 'segments' | 'slotSpans'> | null
): VisualTrackRow[] {
  const visual = layers.filter((l) => l.kind !== 'audio');
  const map = new Map<string, EffectsLayer[]>();
  for (const l of visual) {
    const tid = getLayerTrackID(l);
    const list = map.get(tid);
    if (list) list.push(l);
    else map.set(tid, [l]);
  }

  const rows: VisualTrackRow[] = [];
  const EPS = 0.02;

  for (const [trackID, rawClips] of map.entries()) {
    const ranges = new Map<string, ResolvedLayerTimeRange>();
    for (const c of rawClips) {
      ranges.set(
        c.id,
        baseItem
          ? resolveLayerTimeRange(c, baseItem)
          : {
              start: c.startOffset,
              end: c.startOffset + c.duration,
              duration: c.duration,
              clipped: false,
              outOfBounds: false,
              boundSlotName: null
            }
      );
    }

    const clips = [...rawClips].sort((a, b) => {
      const ra = ranges.get(a.id)!;
      const rb = ranges.get(b.id)!;
      if (ra.outOfBounds !== rb.outOfBounds) return ra.outOfBounds ? 1 : -1;
      if (Math.abs(ra.start - rb.start) > 0.005) return ra.start - rb.start;
      return a.zIndex - b.zIndex;
    });

    const laneEnds: number[] = [];
    const clipSubRows = new Map<string, number>();
    for (const clip of clips) {
      const rng = ranges.get(clip.id)!;
      if (rng.outOfBounds) {
        clipSubRows.set(clip.id, 0);
        continue;
      }
      let laneIdx = -1;
      for (let i = 0; i < laneEnds.length; i++) {
        if (laneEnds[i] <= rng.start + EPS) {
          laneIdx = i;
          laneEnds[i] = rng.end;
          break;
        }
      }
      if (laneIdx < 0) {
        laneIdx = laneEnds.length;
        laneEnds.push(rng.end);
      }
      clipSubRows.set(clip.id, laneIdx);
    }

    const lowestZClip = [...rawClips].sort((a, b) => a.zIndex - b.zIndex)[0];
    const displayName =
      clips.length === 1 ? clips[0].name : getTrackDisplayBaseName(lowestZClip.name);
    let maxZ = -Infinity;
    for (let i = 0; i < rawClips.length; i += 1) {
      if (rawClips[i].zIndex > maxZ) maxZ = rawClips[i].zIndex;
    }
    if (!Number.isFinite(maxZ)) maxZ = 0;

    rows.push({
      trackID,
      displayName,
      accentLayer: lowestZClip,
      zIndex: maxZ,
      clips,
      clipSubRows,
      subRowCount: Math.max(1, laneEnds.length),
      allVideoOnly: clips.every((c) => c.scope === 'videoOnly'),
      anyVisible: clips.some((c) => c.visible),
      allLocked: clips.every((c) => c.locked)
    });
  }

  return rows.sort((a, b) => b.zIndex - a.zIndex);
}

export interface VisualTrackRect {
  trackID: string;
  top: number;
  bottom: number;
}

/**
 * Computes the vertical track insertion slot (0..trackRects.length in top-to-bottom descending z-order)
 * when dragging one or more visual clips vertically across the timeline (Jianying-style new-layer insertion).
 * Returns null if the pointer stays within the source track's deadzone or maps to a no-op position.
 */
export function computeVerticalDropInsertIndex(params: {
  pointerY: number;
  trackRects: VisualTrackRect[];
  sourceTrackIndex: number;
  isSoleClipOnSourceTrack: boolean;
  /** Optional list of track indices where ALL visible clips on each track are moving together. */
  fullyMovedTrackIndices?: number[];
}): number | null {
  const { pointerY, trackRects, sourceTrackIndex, isSoleClipOnSourceTrack } = params;
  const n = trackRects.length;
  if (n === 0 || sourceTrackIndex < 0 || sourceTrackIndex >= n) return null;

  const srcRect = trackRects[sourceTrackIndex];
  const srcH = Math.max(1, srcRect.bottom - srcRect.top);
  const edgeZone = Math.min(5, Math.max(3, srcH * 0.16));

  if (!isSoleClipOnSourceTrack) {
    if (pointerY >= srcRect.top + edgeZone && pointerY <= srcRect.bottom - edgeZone) {
      return null;
    }
  } else if (pointerY >= srcRect.top && pointerY <= srcRect.bottom) {
    return null;
  }

  let insertIndex: number;
  if (pointerY < trackRects[0].top) {
    insertIndex = 0;
  } else if (pointerY > trackRects[n - 1].bottom) {
    insertIndex = n;
  } else {
    insertIndex = n;
    for (let i = 0; i < n; i++) {
      const r = trackRects[i];
      const mid = (r.top + r.bottom) / 2;
      if (pointerY <= mid) {
        insertIndex = i;
        break;
      }
      if (pointerY <= r.bottom) {
        insertIndex = i + 1;
        break;
      }
      const nextR = trackRects[i + 1];
      if (nextR && pointerY < nextR.top) {
        insertIndex = i + 1;
        break;
      }
    }
  }

  const fullyMoved = params.fullyMovedTrackIndices;
  if (fullyMoved && fullyMoved.length > 0) {
    if (isSoleClipOnSourceTrack) {
      const sorted = Array.from(new Set(fullyMoved)).sort((a, b) => a - b);
      const isContiguous = sorted[sorted.length - 1] - sorted[0] + 1 === sorted.length;
      if (isContiguous && insertIndex >= sorted[0] && insertIndex <= sorted[sorted.length - 1] + 1) {
        return null;
      }
    }
  } else if (isSoleClipOnSourceTrack) {
    if (insertIndex === sourceTrackIndex || insertIndex === sourceTrackIndex + 1) {
      return null;
    }
  }

  return insertIndex;
}

export interface TimelineRulerTick {
  time: number;
  pct: number;
}

export interface TimelineRulerTicks {
  majorStep: number;
  major: TimelineRulerTick[];
  minor: TimelineRulerTick[];
}

const RULER_CANDIDATE_STEPS = [0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];

export function computeTimelineRulerTicks(
  totalDuration: number,
  trackWidthPx: number
): TimelineRulerTicks {
  const safeDur = Math.max(0.1, Number.isFinite(totalDuration) ? totalDuration : 10);
  const safeW = Math.max(120, Number.isFinite(trackWidthPx) ? trackWidthPx : 600);
  const minMajorGapPx = 86;

  let majorStep = RULER_CANDIDATE_STEPS[RULER_CANDIDATE_STEPS.length - 1];
  for (const step of RULER_CANDIDATE_STEPS) {
    if ((step / safeDur) * safeW >= minMajorGapPx) {
      majorStep = step;
      break;
    }
  }
  if ((majorStep / safeDur) * safeW < minMajorGapPx) {
    const desiredCount = Math.max(2, Math.floor(safeW / minMajorGapPx));
    majorStep = Math.max(60, Math.ceil(safeDur / desiredCount / 60) * 60);
  }

  let subdivisions = 5;
  if (majorStep <= 0.2) subdivisions = 2;
  else if (majorStep === 2) subdivisions = 4;
  else if (majorStep === 15) subdivisions = 3;
  else if (majorStep >= 30) subdivisions = 6;

  const minorStepCandidate = majorStep / subdivisions;
  if ((minorStepCandidate / safeDur) * safeW < 10) {
    subdivisions = (majorStep / 2 / safeDur) * safeW >= 10 ? 2 : 1;
  }

  const major: TimelineRulerTick[] = [];
  const minor: TimelineRulerTick[] = [];
  const maxMajorSteps = Math.min(240, Math.floor((safeDur + 1e-6) / majorStep));

  for (let i = 0; i <= maxMajorSteps; i++) {
    const t = Math.min(safeDur, Math.round(i * majorStep * 1000) / 1000);
    major.push({ time: t, pct: Math.max(0, Math.min(100, (t / safeDur) * 100)) });
    if (subdivisions > 1) {
      for (let sub = 1; sub < subdivisions; sub++) {
        const mt = Math.round((i * majorStep + (majorStep * sub) / subdivisions) * 1000) / 1000;
        if (mt >= safeDur - 1e-4) break;
        minor.push({ time: mt, pct: Math.max(0, Math.min(100, (mt / safeDur) * 100)) });
      }
    }
  }

  return { majorStep, major, minor };
}

export interface PlayheadScrubResult {
  time: number;
  snappedTo: number | null;
}

export function computePlayheadScrubTime(params: {
  clientX: number;
  trackLeft: number;
  trackWidth: number;
  totalDuration: number;
  snapEnabled: boolean;
  snapAnchors?: number[];
  snapThresholdPx?: number;
  grabOffsetPx?: number;
}): PlayheadScrubResult {
  const safeDur = Math.max(0.01, Number.isFinite(params.totalDuration) ? params.totalDuration : 0.01);
  const safeWidth = Math.max(1, Number.isFinite(params.trackWidth) ? params.trackWidth : 1);
  const effectiveX = params.clientX - (params.grabOffsetPx ?? 0);
  const pct = Math.max(0, Math.min(1, (effectiveX - params.trackLeft) / safeWidth));
  const rawTime = pct * safeDur;

  if (params.snapEnabled && params.snapAnchors && params.snapAnchors.length > 0) {
    const thresholdPx = Math.max(0, params.snapThresholdPx ?? 6);
    const thresholdSec = (thresholdPx / safeWidth) * safeDur;
    let bestAnchor: number | null = null;
    let bestDist = thresholdSec;
    for (const a of params.snapAnchors) {
      if (!Number.isFinite(a) || a < -0.001 || a > safeDur + 0.001) continue;
      const dist = Math.abs(rawTime - a);
      if (dist <= bestDist) {
        bestDist = dist;
        bestAnchor = a;
      }
    }
    if (bestAnchor !== null) {
      const snapped = Math.max(0, Math.min(safeDur, Number(bestAnchor.toFixed(2))));
      return { time: snapped, snappedTo: snapped };
    }
  }

  const clamped = Math.max(0, Math.min(safeDur, Number(rawTime.toFixed(2))));
  return { time: clamped, snappedTo: null };
}

export function computeEdgeAutoScrollDelta(params: {
  clientX: number;
  viewportLeft: number;
  viewportRight: number;
  edgeZonePx?: number;
  maxSpeedPx?: number;
}): number {
  const zone = Math.max(4, params.edgeZonePx ?? 28);
  const maxSpeed = Math.max(1, params.maxSpeedPx ?? 14);
  const rightOverflow = params.clientX - (params.viewportRight - zone);
  if (rightOverflow > 0) {
    const ratio = Math.min(1, rightOverflow / zone);
    return Math.max(1, Math.round(ratio * maxSpeed));
  }
  const leftOverflow = params.viewportLeft + zone - params.clientX;
  if (leftOverflow > 0) {
    const ratio = Math.min(1, leftOverflow / zone);
    return -Math.max(1, Math.round(ratio * maxSpeed));
  }
  return 0;
}

export interface CloneEffectsLayerOptions {
  existingLayers: EffectsLayer[];
  sourceLayer: EffectsLayer;
  pasteAtTime?: number | null;
  targetVideo?:
    | (Pick<EffectsVideoItem, 'id' | 'duration' | 'segments' | 'slotSpans'> & {
        layerOverrides?: EffectsVideoItem['layerOverrides'];
      })
    | null;
  scope?: EffectsLayerScope;
  keepOriginalTiming?: boolean;
  /**
   * 'sameTrack' (default): place onto the same track as sourceLayer (finding the nearest
   * non-overlapping slot on that track; only spills to a new track when completely full).
   * 'newTrack': explicitly place onto a fresh separate track above existing tracks.
   */
  placement?: 'sameTrack' | 'newTrack';
  /** When true (used by duplicate), prefer placing directly after the source clip on the same track. */
  preferAfterSource?: boolean;
}

export function cloneEffectsLayerForPaste(options: CloneEffectsLayerOptions): EffectsLayer {
  const {
    existingLayers,
    sourceLayer,
    pasteAtTime,
    targetVideo,
    scope,
    keepOriginalTiming,
    preferAfterSource = false
  } = options;

  const cloned: EffectsLayer = structuredClone(sourceLayer);
  // Strip any runtime-only field such as `hasOverride` if caller passed an effective layer
  delete (cloned as unknown as Record<string, unknown>).hasOverride;

  cloned.id = makeID();
  cloned.name = nextDuplicateLayerName(sourceLayer.name, existingLayers);
  cloned.locked = false;

  const resolvedScope: EffectsLayerScope = scope ?? sourceLayer.scope;
  cloned.scope = resolvedScope;
  cloned.ownerVideoID =
    resolvedScope === 'videoOnly' ? (targetVideo?.id ?? sourceLayer.ownerVideoID ?? null) : null;

  if (isLayerSpeedAdjustable(cloned)) {
    cloned.playbackRate = normalizePlaybackRate(cloned.playbackRate);
  }

  const effectivePlacement: 'sameTrack' | 'newTrack' =
    options.placement ?? (keepOriginalTiming ? 'newTrack' : 'sameTrack');

  const resolveScope = (fallbackEnd: number): { scopeStart: number; scopeEnd: number } => {
    let scopeStart = 0;
    let scopeEnd = targetVideo ? getEffectiveVideoDuration(targetVideo) : Math.max(fallbackEnd, 10);
    const binding = (cloned.slotBinding || '').trim();
    if (binding && binding !== '整条视频' && targetVideo?.slotSpans?.length) {
      const matched = targetVideo.slotSpans.find(
        (s) => s.name === binding || s.name.includes(binding) || binding.includes(s.name)
      );
      if (matched) {
        scopeStart = Math.max(0, Math.min(scopeEnd, matched.start));
        scopeEnd = Math.max(scopeStart + 0.05, Math.min(scopeEnd, matched.end));
      }
    }
    return { scopeStart, scopeEnd };
  };

  const applyTimelineStart = (targetStart: number, scopeStart: number, scopeEnd: number): void => {
    const scopeLen = Math.max(0.05, scopeEnd - scopeStart);
    if (cloned.timingMode === 'percent') {
      const pct = Math.max(0, Math.min(99, ((targetStart - scopeStart) / scopeLen) * 100));
      cloned.startOffset = Number(pct.toFixed(1));
    } else {
      if (cloned.timingMode === 'fromEnd') {
        cloned.timingMode = 'fromStart';
      }
      const rel = Math.max(0, targetStart - scopeStart);
      cloned.startOffset = Number(rel.toFixed(2));
    }
  };

  const resolveExistingInterval = (l: EffectsLayer): TrackTimeInterval | null => {
    const eff = targetVideo ? getEffectiveLayerForVideo(l, targetVideo) : l;
    if (targetVideo) {
      const rng = resolveLayerTimeRange(eff, targetVideo);
      if (rng.outOfBounds) return null;
      return { start: rng.start, end: rng.end };
    }
    if (eff.timingMode === 'fullDuration') {
      return { start: 0, end: Math.max(10, eff.duration || 10) };
    }
    const s = Math.max(0, eff.startOffset || 0);
    return { start: s, end: s + Math.max(0.2, eff.duration || 3) };
  };

  // Audio layers always share the single Independent Audio Track lane
  if (cloned.kind === 'audio') {
    cloned.zIndex = nextLayerZIndex(existingLayers);
    delete cloned.trackID;
    if (!keepOriginalTiming && preferAfterSource) {
      const srcRange = resolveExistingInterval(sourceLayer);
      const srcDur = Math.max(0.2, cloned.duration || (srcRange ? srcRange.end - srcRange.start : 2));
      const desiredStart =
        pasteAtTime != null && Number.isFinite(pasteAtTime)
          ? Math.max(0, pasteAtTime)
          : srcRange
            ? srcRange.end
            : Math.max(0, (sourceLayer.startOffset || 0) + srcDur);
      const { scopeStart, scopeEnd } = resolveScope(desiredStart + srcDur);
      // Avoid overlapping only identical-source SFX clips so BGM never blocks SFX duplication
      const srcKey =
        sourceLayer.audioPath?.trim() ||
        `${sourceLayer.builtinSoundPack ?? ''}:${sourceLayer.builtinSFXSlot ?? ''}`;
      const sameSourceAudio = existingLayers.filter((l) => {
        if (l.kind !== 'audio') return false;
        if (targetVideo && !isLayerVisibleOnVideo(l, targetVideo)) return false;
        const k = l.audioPath?.trim() || `${l.builtinSoundPack ?? ''}:${l.builtinSFXSlot ?? ''}`;
        return k === srcKey;
      });
      const occupied = sameSourceAudio
        .map(resolveExistingInterval)
        .filter((iv): iv is TrackTimeInterval => iv !== null);
      const slot = findNonOverlappingTrackSlot({
        occupied,
        preferredStart: desiredStart,
        duration: srcDur,
        scopeStart,
        scopeEnd,
        explicitTargetTime: false,
        searchBeforeFallback: true
      });
      if (slot !== null && cloned.timingMode !== 'fullDuration') {
        applyTimelineStart(slot, scopeStart, scopeEnd);
      }
    } else if (!keepOriginalTiming && pasteAtTime != null && Number.isFinite(pasteAtTime)) {
      const t = Math.max(0, pasteAtTime);
      if (cloned.timingMode === 'fullDuration') {
        cloned.startOffset = 0;
      } else {
        const { scopeStart, scopeEnd } = resolveScope(t + cloned.duration);
        applyTimelineStart(t, scopeStart, scopeEnd);
      }
    }
    return cloned;
  }

  // Visual layers
  if (effectivePlacement === 'newTrack') {
    cloned.trackID = cloned.id;
    cloned.zIndex = nextLayerZIndex(existingLayers);
    if (!keepOriginalTiming && pasteAtTime != null && Number.isFinite(pasteAtTime)) {
      const t = Math.max(0, pasteAtTime);
      if (cloned.timingMode === 'fullDuration') {
        cloned.startOffset = 0;
      } else {
        const { scopeStart, scopeEnd } = resolveScope(t + cloned.duration);
        applyTimelineStart(t, scopeStart, scopeEnd);
      }
    }
    return cloned;
  }

  // Same-track visual placement (default for Copy/Paste and Duplicate)
  const rawSourceTrackID = getLayerTrackID(sourceLayer);
  const sourceTrackID =
    resolvedScope === 'videoOnly' &&
    targetVideo?.id &&
    sourceLayer.ownerVideoID &&
    targetVideo.id !== sourceLayer.ownerVideoID
      ? `${rawSourceTrackID}::${targetVideo.id}`
      : rawSourceTrackID;
  const sameTrackLayers = existingLayers.filter((l) => {
    if (l.kind === 'audio') return false;
    if (getLayerTrackID(l) !== sourceTrackID) return false;
    if (targetVideo && !isLayerVisibleOnVideo(l, targetVideo)) return false;
    return true;
  });

  const occupied = sameTrackLayers
    .map(resolveExistingInterval)
    .filter((iv): iv is TrackTimeInterval => iv !== null);

  if (cloned.timingMode === 'fullDuration') {
    if (occupied.length === 0) {
      cloned.trackID = sourceTrackID;
      cloned.zIndex = nextLayerZIndex(existingLayers);
      cloned.startOffset = 0;
    } else {
      // A full-duration layer fills 100% of the track; spill cleanly to a new track
      cloned.trackID = cloned.id;
      cloned.zIndex = nextLayerZIndex(existingLayers);
      cloned.startOffset = 0;
    }
    return cloned;
  }

  const srcInterval = resolveExistingInterval(sourceLayer);
  const dur = Math.max(0.2, cloned.duration || (srcInterval ? srcInterval.end - srcInterval.start : 3));
  const hasExplicitPasteTime = !preferAfterSource && pasteAtTime != null && Number.isFinite(pasteAtTime);
  const desiredStart =
    pasteAtTime != null && Number.isFinite(pasteAtTime)
      ? Math.max(0, pasteAtTime)
      : preferAfterSource && srcInterval
        ? srcInterval.end
        : srcInterval
          ? srcInterval.start
          : Math.max(0, sourceLayer.startOffset || 0);

  const maxOccEnd = occupied.reduce((m, iv) => Math.max(m, iv.end), 0);
  const { scopeStart, scopeEnd } = resolveScope(Math.max(desiredStart + dur, maxOccEnd + dur));

  const slotStart = findNonOverlappingTrackSlot({
    occupied,
    preferredStart: desiredStart,
    duration: dur,
    scopeStart,
    scopeEnd,
    explicitTargetTime: hasExplicitPasteTime,
    searchBeforeFallback: true
  });

  if (slotStart !== null) {
    cloned.trackID = sourceTrackID;
    let maxSameTrackZ = -Infinity;
    for (let i = 0; i < sameTrackLayers.length; i += 1) {
      if (sameTrackLayers[i].zIndex > maxSameTrackZ) maxSameTrackZ = sameTrackLayers[i].zIndex;
    }
    cloned.zIndex =
      sameTrackLayers.length > 0 && Number.isFinite(maxSameTrackZ)
        ? maxSameTrackZ + 1
        : nextLayerZIndex(existingLayers);
    applyTimelineStart(slotStart, scopeStart, scopeEnd);
    return cloned;
  }

  // Fallback only when the entire track has zero non-overlapping space left
  cloned.trackID = cloned.id;
  cloned.zIndex = nextLayerZIndex(existingLayers);
  if (!keepOriginalTiming && pasteAtTime != null && Number.isFinite(pasteAtTime)) {
    applyTimelineStart(Math.max(0, pasteAtTime), scopeStart, scopeEnd);
  }
  return cloned;
}

// ============================================================================
// Main Video Track Light-Editing Math (Per-Video Segments + Segment Speed)
// ============================================================================

export const MAIN_SEGMENT_SPEED_PRESETS = [0.5, 0.75, 1, 1.1, 1.25, 1.5, 2, 3, 4] as const;

export function segmentEffectiveDuration(
  seg: Pick<EffectsVideoSegment, 'start' | 'end' | 'playbackRate'>
): number {
  const rawLen = Math.max(0.05, seg.end - seg.start);
  const rate = normalizePlaybackRate(seg.playbackRate);
  return Math.max(0.05, Number((rawLen / rate).toFixed(3)));
}

export function getEffectiveVideoSegments(
  item: Pick<EffectsVideoItem, 'duration' | 'segments'>
): EffectsVideoSegment[] {
  const maxDur = Math.max(0.1, Number.isFinite(item.duration) ? item.duration : 0.1);
  if (!item.segments || item.segments.length === 0) {
    return [{ id: 'FULL', start: 0, end: maxDur, muted: false, playbackRate: 1.0 }];
  }
  const cleaned = item.segments
    .map((s) => {
      const rawStart = Number(s.start);
      const start = Math.max(0, Math.min(maxDur - 0.05, Number.isFinite(rawStart) ? rawStart : 0));
      const rawEnd = s.end != null ? Number(s.end) : maxDur;
      const end = Math.max(
        start + 0.05,
        Math.min(maxDur, Number.isFinite(rawEnd) ? rawEnd : maxDur)
      );
      return {
        id: s.id || makeID(),
        start: Number(start.toFixed(3)),
        end: Number(end.toFixed(3)),
        muted: Boolean(s.muted),
        playbackRate: normalizePlaybackRate(s.playbackRate)
      };
    })
    .filter((s) => s.end - s.start >= 0.05);

  return cleaned.length > 0
    ? cleaned
    : [{ id: 'FULL', start: 0, end: maxDur, muted: false, playbackRate: 1.0 }];
}

export function getEffectiveVideoDuration(
  item: Pick<EffectsVideoItem, 'duration' | 'segments'>
): number {
  const segs = getEffectiveVideoSegments(item);
  return Math.max(
    0.1,
    Number(segs.reduce((sum, s) => sum + segmentEffectiveDuration(s), 0).toFixed(3))
  );
}

export function hasCustomVideoCuts(item: Pick<EffectsVideoItem, 'duration' | 'segments'>): boolean {
  if (!item.segments || item.segments.length === 0) return false;
  if (item.segments.length > 1) return true;
  const s = item.segments[0];
  return (
    s.start > 0.05 ||
    s.end < item.duration - 0.05 ||
    s.muted ||
    Math.abs(normalizePlaybackRate(s.playbackRate) - 1) > 0.005
  );
}

export function timelineToSourceTime(
  segments: EffectsVideoSegment[],
  timelineTime: number
): {
  segmentIndex: number;
  segment: EffectsVideoSegment;
  sourceTime: number;
  segmentStartOnTimeline: number;
  playbackRate: number;
} {
  if (!segments || segments.length === 0) {
    const fallback: EffectsVideoSegment = {
      id: 'EMPTY',
      start: 0,
      end: 0.1,
      muted: false,
      playbackRate: 1.0
    };
    return {
      segmentIndex: 0,
      segment: fallback,
      sourceTime: 0,
      segmentStartOnTimeline: 0,
      playbackRate: 1.0
    };
  }
  const t = Number.isFinite(timelineTime) ? Math.max(0, timelineTime) : 0;
  let cursor = 0;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const rate = normalizePlaybackRate(seg.playbackRate);
    const effLen = segmentEffectiveDuration(seg);
    if (t < cursor + effLen - 1e-6 || i === segments.length - 1) {
      const localTL = Math.max(0, Math.min(effLen, t - cursor));
      const src = Math.min(seg.end, seg.start + localTL * rate);
      return {
        segmentIndex: i,
        segment: seg,
        sourceTime: Number(src.toFixed(3)),
        segmentStartOnTimeline: Number(cursor.toFixed(3)),
        playbackRate: rate
      };
    }
    cursor += effLen;
  }
  const last = segments[segments.length - 1];
  const lastRate = normalizePlaybackRate(last.playbackRate);
  return {
    segmentIndex: segments.length - 1,
    segment: last,
    sourceTime: last.end,
    segmentStartOnTimeline: Math.max(0, Number((cursor - segmentEffectiveDuration(last)).toFixed(3))),
    playbackRate: lastRate
  };
}

export function splitVideoSegmentsAt(
  segments: EffectsVideoSegment[],
  timelineTime: number,
  minPieceSeconds = 0.25
): { segments: EffectsVideoSegment[]; didSplit: boolean; newSelectedIndex: number } {
  let cursor = 0;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const rate = normalizePlaybackRate(seg.playbackRate);
    const effLen = segmentEffectiveDuration(seg);
    if (timelineTime > cursor + minPieceSeconds && timelineTime < cursor + effLen - minPieceSeconds) {
      const rawSplit = seg.start + (timelineTime - cursor) * rate;
      const splitSourceTime = Number(
        Math.max(seg.start + 0.05, Math.min(seg.end - 0.05, rawSplit)).toFixed(3)
      );
      const left: EffectsVideoSegment = {
        id: makeID(),
        start: seg.start,
        end: splitSourceTime,
        muted: seg.muted,
        playbackRate: rate
      };
      const right: EffectsVideoSegment = {
        id: makeID(),
        start: splitSourceTime,
        end: seg.end,
        muted: seg.muted,
        playbackRate: rate
      };
      const next = [...segments];
      next.splice(i, 1, left, right);
      return { segments: next, didSplit: true, newSelectedIndex: i + 1 };
    }
    cursor += effLen;
  }
  return { segments, didSplit: false, newSelectedIndex: 0 };
}

export function deleteVideoSegmentAt(
  segments: EffectsVideoSegment[],
  index: number
): { segments: EffectsVideoSegment[]; deleted: boolean } {
  if (segments.length <= 1 || index < 0 || index >= segments.length) {
    return { segments, deleted: false };
  }
  const next = segments.filter((_, i) => i !== index);
  return { segments: next, deleted: true };
}

export function trimVideoSegment(
  segments: EffectsVideoSegment[],
  index: number,
  newStart: number,
  newEnd: number,
  rawDuration: number
): EffectsVideoSegment[] {
  if (index < 0 || index >= segments.length) return segments;
  const cur = segments[index];
  const maxD = Math.max(0.2, Number.isFinite(rawDuration) ? rawDuration : cur.end);
  const safeStart = Number.isFinite(newStart) ? newStart : cur.start;
  const safeEnd = Number.isFinite(newEnd) ? newEnd : cur.end;
  const clampedStart = Math.max(0, Math.min(maxD - 0.15, safeStart));
  const clampedEnd = Math.max(clampedStart + 0.15, Math.min(maxD, safeEnd));
  return segments.map((s, i) =>
    i === index
      ? {
          ...s,
          start: Number(clampedStart.toFixed(3)),
          end: Number(clampedEnd.toFixed(3)),
          playbackRate: normalizePlaybackRate(s.playbackRate)
        }
      : s
  );
}

export function setVideoSegmentPlaybackRate(
  segments: EffectsVideoSegment[],
  index: number,
  nextRate: number
): EffectsVideoSegment[] {
  if (index < 0 || index >= segments.length) return segments;
  const rate = normalizePlaybackRate(nextRate);
  return segments.map((s, i) => (i === index ? { ...s, playbackRate: rate } : s));
}

export function computeSegmentTimelineSpan(
  segments: EffectsVideoSegment[],
  index: number
): { start: number; end: number; duration: number } | null {
  if (index < 0 || index >= segments.length) return null;
  let cursor = 0;
  for (let i = 0; i < segments.length; i++) {
    const dur = segmentEffectiveDuration(segments[i]);
    if (i === index) {
      return {
        start: Number(cursor.toFixed(3)),
        end: Number((cursor + dur).toFixed(3)),
        duration: Number(dur.toFixed(3))
      };
    }
    cursor += dur;
  }
  return null;
}

export interface MainTrackRippleSyncResult {
  shiftedLayerCount: number;
  shiftedCueCount: number;
  removedCueCount: number;
  shiftedMarkerCount: number;
  removedMarkerCount: number;
}

/**
 * Ripple-syncs overlay layers (`fromStart`), subtitle cues, and timeline markers
 * after a main-track segment delete, trim, or speed change.
 *
 * Isolation rule:
 * - For `videoOnly` layers (owned by `item`) or single-video workspaces (`totalVideoCount <= 1`),
 *   updates `layer.startOffset` directly (and clears redundant `startOffset` override).
 * - For shared `template` layers in multi-video batches (`totalVideoCount > 1`),
 *   writes shifted `startOffset` into `item.layerOverrides[layer.id]` so sibling videos stay intact.
 */
export function applyMainTrackRippleSync(params: {
  item: EffectsVideoItem;
  layers: EffectsLayer[];
  totalVideoCount: number;
  pivotTime: number;
  deltaSeconds: number;
  deletedWindow?: { start: number; end: number } | null;
  rescaledWindow?: { start: number; end: number; scale: number } | null;
  beforeVideo?: Pick<EffectsVideoItem, 'duration' | 'segments' | 'slotSpans'>;
}): MainTrackRippleSyncResult {
  const { item, layers, totalVideoCount, deletedWindow, rescaledWindow } = params;
  const delta = Number(params.deltaSeconds.toFixed(3));
  const pivot = Math.max(0, Number(params.pivotTime.toFixed(3)));
  const result: MainTrackRippleSyncResult = {
    shiftedLayerCount: 0,
    shiftedCueCount: 0,
    removedCueCount: 0,
    shiftedMarkerCount: 0,
    removedMarkerCount: 0
  };
  if (Math.abs(delta) < 0.005 && !deletedWindow && !rescaledWindow) {
    return result;
  }

  const refVideo = params.beforeVideo ?? item;
  const EPS = 0.05;
  const STRICT_EPS = 0.005;

  // 0. Update stitch slotSpans first and record which slot starts shifted by `delta`,
  //    so slot-bound layers are NOT double-shifted (`2 * delta`).
  const shiftedSlotNames = new Set<string>();
  if (Array.isArray(item.slotSpans) && item.slotSpans.length > 0) {
    const nextSpans = [];
    for (const span of item.slotSpans) {
      if (deletedWindow && span.start >= deletedWindow.start - STRICT_EPS && span.end <= deletedWindow.end + STRICT_EPS) {
        continue;
      }
      let ns = span.start;
      let ne = span.end;
      if (deletedWindow) {
        if (ns >= deletedWindow.end - STRICT_EPS) {
          ns = Math.max(0, ns + delta);
          shiftedSlotNames.add(span.name);
        } else if (ns > deletedWindow.start + STRICT_EPS) {
          ns = deletedWindow.start;
        }
        if (ne >= deletedWindow.end - STRICT_EPS) {
          ne = Math.max(ns, ne + delta);
        } else if (ne > deletedWindow.start + STRICT_EPS) {
          ne = deletedWindow.start;
        }
      } else if (rescaledWindow) {
        if (ns >= rescaledWindow.end - STRICT_EPS) {
          ns = Math.max(0, ns + delta);
          shiftedSlotNames.add(span.name);
        } else if (ns > rescaledWindow.start + STRICT_EPS) {
          ns = rescaledWindow.start + (ns - rescaledWindow.start) * rescaledWindow.scale;
        }
        if (ne >= rescaledWindow.end - STRICT_EPS) {
          ne = Math.max(ns, ne + delta);
        } else if (ne > rescaledWindow.start + STRICT_EPS) {
          ne = rescaledWindow.start + (ne - rescaledWindow.start) * rescaledWindow.scale;
        }
      } else {
        if (ns >= pivot - STRICT_EPS) {
          ns = Math.max(0, ns + delta);
          shiftedSlotNames.add(span.name);
        }
        if (ne > pivot + STRICT_EPS) {
          ne = Math.max(ns, ne + delta);
        }
      }
      if (ne - ns >= 0.05) {
        nextSpans.push({
          ...span,
          start: Number(ns.toFixed(3)),
          end: Number(ne.toFixed(3))
        });
      }
    }
    item.slotSpans = nextSpans;
  }

  const boundaryEps = delta > 0 ? STRICT_EPS : EPS;

  // 1. Shift & straddle-resize `fromStart` overlay & audio layers (and their keyframes) visible on this video (BUG-032)
  for (const layer of layers) {
    if (!isLayerVisibleOnVideo(layer, item)) continue;
    const eff = getEffectiveLayerForVideo(layer, item);
    if (eff.timingMode !== 'fromStart') continue;

    const rng = resolveLayerTimeRange(eff, refVideo);
    // Avoid double-shifting layers anchored inside a downstream stitch slot whose start already moved!
    if (rng.boundSlotName && shiftedSlotNames.has(rng.boundSlotName)) {
      continue;
    }
    const effStart = rng.outOfBounds ? Math.max(0, Number(eff.startOffset) || 0) : rng.start;
    const effEnd = rng.outOfBounds
      ? effStart + Math.max(0.1, Number(eff.duration) || 0)
      : rng.end;

    const mapAbsTime = (t: number): number => {
      if (deletedWindow) {
        if (t <= deletedWindow.start + STRICT_EPS) return t;
        if (t >= deletedWindow.end - STRICT_EPS) return Math.max(0, t + delta);
        return deletedWindow.start;
      }
      if (rescaledWindow) {
        if (t <= rescaledWindow.start + STRICT_EPS) return t;
        if (t >= rescaledWindow.end - STRICT_EPS) return Math.max(0, t + delta);
        return rescaledWindow.start + (t - rescaledWindow.start) * rescaledWindow.scale;
      }
      return t >= pivot - boundaryEps ? Math.max(0, t + delta) : t;
    };

    let nextStartOffset: number | null = null;
    let nextDuration: number | null = null;
    let nextKeyframes: EffectsLayerKeyframe[] | null = null;

    if (deletedWindow && effStart >= deletedWindow.start + STRICT_EPS && effStart < deletedWindow.end - STRICT_EPS) {
      const shiftBack = effStart - deletedWindow.start;
      nextStartOffset = Math.max(0, Number((Math.max(0, eff.startOffset) - shiftBack).toFixed(2)));
    } else if (
      rescaledWindow &&
      effStart >= rescaledWindow.start + STRICT_EPS &&
      effStart < rescaledWindow.end - STRICT_EPS
    ) {
      const newTimelineStart =
        rescaledWindow.start + (effStart - rescaledWindow.start) * rescaledWindow.scale;
      const offsetDelta = newTimelineStart - effStart;
      nextStartOffset = Math.max(0, Number((Math.max(0, eff.startOffset) + offsetDelta).toFixed(2)));
    } else if (deletedWindow ? effStart >= deletedWindow.end - EPS : effStart >= pivot - boundaryEps) {
      nextStartOffset = Math.max(0, Number((Math.max(0, eff.startOffset) + delta).toFixed(2)));
    }

    // Handle layers straddling a deleted / expanded window or crossing a rescaled segment boundary (BUG-032)
    // Note: layers wholly inside a rescaled segment keep their own overlay duration (only startOffset scales - P2-01).
    const straddlesEdit = deletedWindow
      ? effStart < deletedWindow.end - STRICT_EPS && effEnd > deletedWindow.start + STRICT_EPS
      : rescaledWindow
        ? effStart < rescaledWindow.end - STRICT_EPS && effEnd > rescaledWindow.end + STRICT_EPS
        : effStart < pivot - boundaryEps && effEnd > pivot + STRICT_EPS;

    if (straddlesEdit) {
      const mappedStart = mapAbsTime(effStart);
      const mappedEnd = mapAbsTime(effEnd);
      const curDur = Math.max(0.1, effEnd - effStart);
      const mappedDur = Math.max(0.1, Number((mappedEnd - mappedStart).toFixed(2)));
      if (Math.abs(mappedDur - curDur) >= 0.01) {
        nextDuration = mappedDur;
      }
      if (Array.isArray(eff.keyframes) && eff.keyframes.length > 0) {
        let kfChanged = false;
        const remapped = eff.keyframes.map((kf) => {
          const absT = effStart + Math.max(0, Number(kf.time) || 0);
          const newAbsT = mapAbsTime(absT);
          const localT = Math.max(
            0,
            Math.min(mappedDur, Number((newAbsT - mappedStart).toFixed(3)))
          );
          if (Math.abs(localT - kf.time) >= 0.005) kfChanged = true;
          return { ...kf, time: localT };
        });
        if (kfChanged) {
          nextKeyframes = sortLayerKeyframes(remapped);
        }
      }
    }

    const startChanged =
      nextStartOffset !== null && Math.abs(nextStartOffset - eff.startOffset) >= 0.005;
    if (!startChanged && nextDuration === null && nextKeyframes === null) {
      continue;
    }

    const usePerVideoOverride = layer.scope === 'template' && totalVideoCount > 1;
    if (usePerVideoOverride) {
      if (!item.layerOverrides) item.layerOverrides = {};
      item.layerOverrides[layer.id] = {
        ...(item.layerOverrides[layer.id] ?? {}),
        ...(startChanged ? { startOffset: nextStartOffset! } : {}),
        ...(nextDuration !== null ? { duration: nextDuration } : {}),
        ...(nextKeyframes !== null ? { keyframes: nextKeyframes } : {})
      };
    } else {
      if (startChanged) layer.startOffset = nextStartOffset!;
      if (nextDuration !== null) layer.duration = nextDuration;
      if (nextKeyframes !== null) layer.keyframes = nextKeyframes;
      if (item.layerOverrides?.[layer.id]) {
        if (startChanged) delete item.layerOverrides[layer.id].startOffset;
        if (nextDuration !== null) delete item.layerOverrides[layer.id].duration;
        if (nextKeyframes !== null) delete item.layerOverrides[layer.id].keyframes;
        if (Object.keys(item.layerOverrides[layer.id]).length === 0) {
          delete item.layerOverrides[layer.id];
          if (Object.keys(item.layerOverrides).length === 0) {
            item.layerOverrides = null;
          }
        }
      }
    }
    result.shiftedLayerCount += 1;
  }

  // 2. Shift, rescale, or prune subtitle cues
  if (Array.isArray(item.subtitleCues) && item.subtitleCues.length > 0) {
    const nextCues: SubtitleCue[] = [];
    for (const cue of item.subtitleCues) {
      if (deletedWindow) {
        if (cue.start >= deletedWindow.start - EPS && cue.end <= deletedWindow.end + EPS) {
          result.removedCueCount += 1;
          continue;
        }
        if (cue.end <= deletedWindow.start + STRICT_EPS) {
          nextCues.push(cue);
          continue;
        }
        if (cue.start >= deletedWindow.end - EPS) {
          const ns = Math.max(0, Number((cue.start + delta).toFixed(3)));
          const ne = Math.max(ns + 0.1, Number((cue.end + delta).toFixed(3)));
          nextCues.push({ ...cue, start: ns, end: ne });
          result.shiftedCueCount += 1;
          continue;
        }
        // Straddling cue: collapse deleted window
        const ns = cue.start < deletedWindow.start ? cue.start : deletedWindow.start;
        const ne =
          cue.end > deletedWindow.end
            ? Number((cue.end + delta).toFixed(3))
            : deletedWindow.start;
        if (ne - ns >= 0.1) {
          nextCues.push({
            ...cue,
            start: Math.max(0, Number(ns.toFixed(3))),
            end: Math.max(ns + 0.1, Number(ne.toFixed(3)))
          });
          result.shiftedCueCount += 1;
        } else {
          result.removedCueCount += 1;
        }
      } else if (rescaledWindow) {
        const mapPoint = (t: number): number => {
          if (t <= rescaledWindow.start + STRICT_EPS) return t;
          if (t >= rescaledWindow.end - STRICT_EPS) return Math.max(0, t + delta);
          return rescaledWindow.start + (t - rescaledWindow.start) * rescaledWindow.scale;
        };
        const ns = Number(mapPoint(cue.start).toFixed(3));
        const ne = Number(Math.max(ns + 0.1, mapPoint(cue.end)).toFixed(3));
        if (Math.abs(ns - cue.start) >= 0.005 || Math.abs(ne - cue.end) >= 0.005) {
          nextCues.push({ ...cue, start: ns, end: ne });
          result.shiftedCueCount += 1;
        } else {
          nextCues.push(cue);
        }
      } else {
        if (cue.start >= pivot - boundaryEps) {
          const ns = Math.max(0, Number((cue.start + delta).toFixed(3)));
          const ne = Math.max(ns + 0.1, Number((cue.end + delta).toFixed(3)));
          nextCues.push({ ...cue, start: ns, end: ne });
          result.shiftedCueCount += 1;
        } else if (cue.end > pivot + boundaryEps) {
          const ne = Math.max(cue.start + 0.1, Number((cue.end + delta).toFixed(3)));
          nextCues.push({ ...cue, end: ne });
          result.shiftedCueCount += 1;
        } else {
          nextCues.push(cue);
        }
      }
    }
    item.subtitleCues = nextCues;
  }

  // 3. Shift, rescale, or prune timeline markers
  if (Array.isArray(item.markers) && item.markers.length > 0) {
    const nextMarkers: EffectsTimelineMarker[] = [];
    for (const marker of item.markers) {
      if (deletedWindow) {
        if (marker.time >= deletedWindow.start + 0.02 && marker.time <= deletedWindow.end - 0.02) {
          result.removedMarkerCount += 1;
          continue;
        }
        if (marker.time >= deletedWindow.end - EPS) {
          nextMarkers.push({
            ...marker,
            time: Math.max(0, Number((marker.time + delta).toFixed(3)))
          });
          result.shiftedMarkerCount += 1;
        } else {
          nextMarkers.push(marker);
        }
      } else if (rescaledWindow) {
        if (marker.time >= rescaledWindow.end - EPS) {
          nextMarkers.push({
            ...marker,
            time: Math.max(0, Number((marker.time + delta).toFixed(3)))
          });
          result.shiftedMarkerCount += 1;
        } else if (marker.time > rescaledWindow.start + STRICT_EPS) {
          const nt =
            rescaledWindow.start + (marker.time - rescaledWindow.start) * rescaledWindow.scale;
          nextMarkers.push({
            ...marker,
            time: Math.max(0, Number(nt.toFixed(3)))
          });
          result.shiftedMarkerCount += 1;
        } else {
          nextMarkers.push(marker);
        }
      } else {
        if (marker.time >= pivot - boundaryEps) {
          nextMarkers.push({
            ...marker,
            time: Math.max(0, Number((marker.time + delta).toFixed(3)))
          });
          result.shiftedMarkerCount += 1;
        } else {
          nextMarkers.push(marker);
        }
      }
    }
    item.markers = nextMarkers;
  }

  return result;
}

// ============================================================================
// Effects Layer Motion Presets, Keyframes, Left-Edge Trim & Playhead Split
// ============================================================================

export function sortLayerKeyframes(
  keyframes?: EffectsLayerKeyframe[] | null
): EffectsLayerKeyframe[] {
  if (!keyframes || keyframes.length === 0) return [];
  return [...keyframes]
    .map((k) => ({
      ...k,
      time: Math.max(0, Number((Number(k.time) || 0).toFixed(3)))
    }))
    .sort((a, b) => a.time - b.time);
}

export function findLayerKeyframeNear(
  keyframes: EffectsLayerKeyframe[] | undefined | null,
  localTime: number,
  tolerance = 0.12
): EffectsLayerKeyframe | null {
  const sorted = sortLayerKeyframes(keyframes);
  let best: EffectsLayerKeyframe | null = null;
  let bestDist = tolerance;
  for (const kf of sorted) {
    const d = Math.abs(kf.time - localTime);
    if (d <= bestDist) {
      bestDist = d;
      best = kf;
    }
  }
  return best;
}

export function upsertLayerKeyframe(
  keyframes: EffectsLayerKeyframe[] | undefined | null,
  point: Omit<EffectsLayerKeyframe, 'id'> & { id?: string },
  tolerance = 0.08
): EffectsLayerKeyframe[] {
  const sorted = sortLayerKeyframes(keyframes);
  const safeTime = Number.isFinite(point.time) ? point.time : 0;
  const safeX = Number.isFinite(point.x) ? point.x : 50;
  const safeY = Number.isFinite(point.y) ? point.y : 50;
  const safeW = Number.isFinite(point.width) ? point.width : 40;
  const safeH = Number.isFinite(point.height) ? point.height : 20;
  const safeScale = Number.isFinite(point.scale) ? point.scale : 1;
  const safeOpacity = Number.isFinite(point.opacity) ? point.opacity : 1;
  const cleanTime = Math.max(0, Number(safeTime.toFixed(3)));
  const clean: EffectsLayerKeyframe = {
    id: point.id || makeID(),
    time: cleanTime,
    x: Number(Math.max(-50, Math.min(150, safeX)).toFixed(2)),
    y: Number(Math.max(-50, Math.min(150, safeY)).toFixed(2)),
    width: Number(Math.max(4, Math.min(100, safeW)).toFixed(1)),
    height: Number(Math.max(2, Math.min(100, safeH)).toFixed(1)),
    scale: Number(Math.max(0.25, Math.min(2.5, safeScale)).toFixed(2)),
    opacity: Number(Math.max(0.05, Math.min(1, safeOpacity)).toFixed(2))
  };
  let bestIdx = -1;
  let bestDist = tolerance;
  for (let i = 0; i < sorted.length; i++) {
    const d = Math.abs(sorted[i].time - cleanTime);
    if (d <= bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  if (bestIdx >= 0) {
    sorted[bestIdx] = { ...clean, id: sorted[bestIdx].id };
  } else {
    sorted.push(clean);
  }
  return sorted.sort((a, b) => a.time - b.time);
}

export function removeLayerKeyframeNear(
  keyframes: EffectsLayerKeyframe[] | undefined | null,
  localTime: number,
  tolerance = 0.12
): EffectsLayerKeyframe[] {
  const sorted = sortLayerKeyframes(keyframes);
  const hit = findLayerKeyframeNear(sorted, localTime, tolerance);
  if (!hit) return sorted;
  return sorted.filter((k) => k.id !== hit.id);
}

export function hasLayerMotionOrKeyframes(
  layer: Pick<EffectsLayer, 'enterAnim' | 'exitAnim' | 'keyframes'>
): boolean {
  const hasEnter = Boolean(layer.enterAnim && layer.enterAnim !== 'none');
  const hasExit = Boolean(layer.exitAnim && layer.exitAnim !== 'none');
  const hasKf = Boolean(layer.keyframes && layer.keyframes.length >= 1);
  return hasEnter || hasExit || hasKf;
}

export interface EvaluatedLayerTransform {
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
  opacity: number;
}

export function clampMotionDuration(
  layerDuration: number,
  enterAnim?: EffectsMotionPreset,
  exitAnim?: EffectsMotionPreset,
  animDurationRaw?: number
): { enterDur: number; exitDur: number } {
  const baseDur = Math.max(0.1, Math.min(1.5, Number(animDurationRaw) || 0.35));
  let enterDur = enterAnim && enterAnim !== 'none' ? baseDur : 0;
  let exitDur = exitAnim && exitAnim !== 'none' ? baseDur : 0;
  const maxTotal = Math.max(0.05, layerDuration);
  if (enterDur + exitDur > maxTotal && enterDur + exitDur > 0.001) {
    const ratio = maxTotal / (enterDur + exitDur);
    enterDur = Number((enterDur * ratio).toFixed(3));
    exitDur = Number((exitDur * ratio).toFixed(3));
  }
  return {
    enterDur: enterDur >= 0.03 ? Number(enterDur.toFixed(3)) : 0,
    exitDur: exitDur >= 0.03 ? Number(exitDur.toFixed(3)) : 0
  };
}

export function evaluateLayerTransformAtTime(
  layer: Pick<
    EffectsLayer,
    | 'x'
    | 'y'
    | 'width'
    | 'height'
    | 'scale'
    | 'opacity'
    | 'enterAnim'
    | 'exitAnim'
    | 'animDuration'
    | 'keyframes'
  >,
  range: Pick<ResolvedLayerTimeRange, 'start' | 'end' | 'duration'>,
  timelineTime: number
): EvaluatedLayerTransform {
  const safeStart = Number.isFinite(range?.start) ? range.start : 0;
  const safeEnd = Number.isFinite(range?.end) ? range.end : safeStart;
  const safeDuration = Number.isFinite(range?.duration) ? Math.max(0, range.duration) : Math.max(0, safeEnd - safeStart);
  const safeTime = Number.isFinite(timelineTime) ? timelineTime : safeStart;
  const localT = Math.max(0, safeTime - safeStart);
  const finiteOr = (v: unknown, fallback: number) =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  let x = finiteOr(layer?.x, 50);
  let y = finiteOr(layer?.y, 50);
  let width = finiteOr(layer?.width, 40);
  let height = finiteOr(layer?.height, 40);
  let scale = finiteOr(layer?.scale, 1);
  let opacity = finiteOr(layer?.opacity, 1);

  const kfs = sortLayerKeyframes(layer?.keyframes);
  if (kfs.length === 1) {
    x = finiteOr(kfs[0].x, x);
    y = finiteOr(kfs[0].y, y);
    width = finiteOr(kfs[0].width, width);
    height = finiteOr(kfs[0].height, height);
    scale = finiteOr(kfs[0].scale, scale);
    opacity = finiteOr(kfs[0].opacity, opacity);
  } else if (kfs.length >= 2) {
    if (localT <= kfs[0].time) {
      x = finiteOr(kfs[0].x, x);
      y = finiteOr(kfs[0].y, y);
      width = finiteOr(kfs[0].width, width);
      height = finiteOr(kfs[0].height, height);
      scale = finiteOr(kfs[0].scale, scale);
      opacity = finiteOr(kfs[0].opacity, opacity);
    } else if (localT >= kfs[kfs.length - 1].time) {
      const last = kfs[kfs.length - 1];
      x = finiteOr(last.x, x);
      y = finiteOr(last.y, y);
      width = finiteOr(last.width, width);
      height = finiteOr(last.height, height);
      scale = finiteOr(last.scale, scale);
      opacity = finiteOr(last.opacity, opacity);
    } else {
      for (let i = 0; i < kfs.length - 1; i++) {
        const a = kfs[i];
        const b = kfs[i + 1];
        if (localT >= a.time && localT <= b.time) {
          const span = Math.max(0.001, b.time - a.time);
          const f = Math.max(0, Math.min(1, (localT - a.time) / span));
          const ax = finiteOr(a.x, x);
          const ay = finiteOr(a.y, y);
          const aw = finiteOr(a.width, width);
          const ah = finiteOr(a.height, height);
          const as = finiteOr(a.scale, scale);
          const ao = finiteOr(a.opacity, opacity);
          x = ax + (finiteOr(b.x, ax) - ax) * f;
          y = ay + (finiteOr(b.y, ay) - ay) * f;
          width = aw + (finiteOr(b.width, aw) - aw) * f;
          height = ah + (finiteOr(b.height, ah) - ah) * f;
          scale = as + (finiteOr(b.scale, as) - as) * f;
          opacity = ao + (finiteOr(b.opacity, ao) - ao) * f;
          break;
        }
      }
    }
  }

  const { enterDur, exitDur } = clampMotionDuration(
    safeDuration,
    layer?.enterAnim,
    layer?.exitAnim,
    layer?.animDuration
  );

  const applyMotion = (preset: EffectsMotionPreset | undefined, progress: number) => {
    if (!preset || preset === 'none' || progress >= 1) return;
    const p = Math.max(0, Math.min(1, progress));
    const ease = 1 - Math.pow(1 - p, 3);
    if (preset === 'fade') {
      opacity *= ease;
    } else if (preset === 'slideTop') {
      y -= (1 - ease) * 14;
      opacity *= Math.min(1, p * 2.2);
    } else if (preset === 'slideBottom') {
      y += (1 - ease) * 14;
      opacity *= Math.min(1, p * 2.2);
    } else if (preset === 'pop') {
      scale *= 0.45 + 0.55 * ease;
      opacity *= Math.min(1, p * 2.4);
    }
  };

  if (enterDur > 0 && localT < enterDur) {
    applyMotion(layer?.enterAnim, localT / enterDur);
  }
  const remT = Math.max(0, safeEnd - safeTime);
  if (exitDur > 0 && remT < exitDur) {
    applyMotion(layer?.exitAnim, remT / exitDur);
  }

  return {
    x: Number(x.toFixed(2)),
    y: Number(y.toFixed(2)),
    width: Number(width.toFixed(2)),
    height: Number(height.toFixed(2)),
    scale: Number(Math.max(0.1, scale).toFixed(3)),
    opacity: Number(Math.max(0, Math.min(1, opacity)).toFixed(3))
  };
}

export function buildPiecewiseLinearFFmpegExpr(
  points: Array<{ t: number; v: number }>
): string {
  if (points.length === 0) return '0';
  if (points.length === 1) return points[0].v.toFixed(2);
  const sorted = [...points].sort((a, b) => a.t - b.t);
  // Build balanced binary tree (depth O(log2 N)) instead of right-recursive O(N) chain
  // so >= 98 keyframes never overflow FFmpeg eval.c parser recursion stack (QA-P1-16).
  const segExprs: string[] = [];
  const segStarts: number[] = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    const dt = Math.max(0.001, b.t - a.t);
    const dv = b.v - a.v;
    const segExpr =
      Math.abs(dv) < 0.005
        ? a.v.toFixed(2)
        : `(${a.v.toFixed(2)}+(${dv.toFixed(3)})*(t-${a.t.toFixed(3)})/${dt.toFixed(3)})`;
    segExprs.push(segExpr);
    segStarts.push(a.t);
  }
  const last = sorted[sorted.length - 1];
  segExprs.push(last.v.toFixed(2));
  segStarts.push(last.t);

  const buildBalanced = (lo: number, hi: number): string => {
    if (lo === hi) return segExprs[lo];
    const mid = Math.floor((lo + hi) / 2);
    const splitT = segStarts[mid + 1];
    return `if(lt(t,${splitT.toFixed(3)}),${buildBalanced(lo, mid)},${buildBalanced(mid + 1, hi)})`;
  };

  return `if(lte(t,${sorted[0].t.toFixed(3)}),${sorted[0].v.toFixed(2)},${buildBalanced(0, segExprs.length - 1)})`;
}

export interface LayerFFmpegMotionSpec {
  animated: boolean;
  needsTransform: boolean;
  cxExpr: string;
  cyExpr: string;
  scaleRatioExpr: string;
  scaleXRatioExpr: string;
  scaleYRatioExpr: string;
  needsDynamicScale: boolean;
  opacityRatioExpr: string;
  needsDynamicOpacity: boolean;
  fadeInDur: number;
  fadeOutDur: number;
  baseScale: number;
  baseOpacity: number;
}

const MAX_FFMPEG_SCALE_RATIO = 3.5;
const MIN_FFMPEG_SCALE_RATIO = 0.1;

function clampScaleRatio(v: number): number {
  if (!Number.isFinite(v)) return 1;
  return Math.max(MIN_FFMPEG_SCALE_RATIO, Math.min(MAX_FFMPEG_SCALE_RATIO, v));
}

export function buildLayerFFmpegMotionSpec(
  layer: Pick<
    EffectsLayer,
    | 'x'
    | 'y'
    | 'width'
    | 'height'
    | 'scale'
    | 'opacity'
    | 'enterAnim'
    | 'exitAnim'
    | 'animDuration'
    | 'keyframes'
  >,
  range: Pick<ResolvedLayerTimeRange, 'start' | 'end' | 'duration'>,
  canvasW: number,
  canvasH: number
): LayerFFmpegMotionSpec {
  const animated = hasLayerMotionOrKeyframes(layer);
  const kfs = sortLayerKeyframes(layer.keyframes);
  const rawScale = Number(layer.scale);
  const baseScale = Math.max(0.25, Math.min(2.5, Number.isFinite(rawScale) && rawScale > 0 ? rawScale : 1));
  const baseW = Math.max(1, Number.isFinite(Number(layer.width)) ? Number(layer.width) : 50);
  const baseH = Math.max(1, Number.isFinite(Number(layer.height)) ? Number(layer.height) : 20);
  const rawOpacity = layer.opacity != null ? Number(layer.opacity) : 1;
  const baseOpacity = Math.max(0.05, Math.min(1, Number.isFinite(rawOpacity) ? rawOpacity : 1));
  const t0 = range.start;
  const t1 = range.end;
  const { enterDur, exitDur } = clampMotionDuration(
    range.duration,
    layer.enterAnim,
    layer.exitAnim,
    layer.animDuration
  );

  // Base center X/Y expressions (px)
  let cxExpr = kfs.length >= 2
    ? buildPiecewiseLinearFFmpegExpr(
        kfs.map((k) => ({ t: t0 + k.time, v: (k.x / 100) * canvasW }))
      )
    : (((kfs[0]?.x ?? layer.x) / 100) * canvasW).toFixed(2);

  let cyExpr = kfs.length >= 2
    ? buildPiecewiseLinearFFmpegExpr(
        kfs.map((k) => ({ t: t0 + k.time, v: (k.y / 100) * canvasH }))
      )
    : (((kfs[0]?.y ?? layer.y) / 100) * canvasH).toFixed(2);

  let hasPositionMotion = kfs.length >= 1;
  const slidePx = (0.14 * canvasH).toFixed(2);
  if (enterDur > 0 && (layer.enterAnim === 'slideTop' || layer.enterAnim === 'slideBottom')) {
    const sign = layer.enterAnim === 'slideTop' ? '-' : '+';
    cyExpr = `(${cyExpr}${sign}${slidePx}*pow(1-clip((t-${t0.toFixed(3)})/${enterDur.toFixed(3)},0,1),3))`;
    hasPositionMotion = true;
  }
  if (exitDur > 0 && (layer.exitAnim === 'slideTop' || layer.exitAnim === 'slideBottom')) {
    const sign = layer.exitAnim === 'slideTop' ? '-' : '+';
    cyExpr = `(${cyExpr}${sign}${slidePx}*pow(1-clip((${t1.toFixed(3)}-t)/${exitDur.toFixed(3)},0,1),3))`;
    hasPositionMotion = true;
  }

  // Scale ratio relative to baseScale & base width/height, safely clamped against FFmpeg OOM (BUG-021)
  let scaleRatioExpr = '1';
  let scaleXRatioExpr = '1';
  let scaleYRatioExpr = '1';
  let needsDynamicScale = false;
  if (kfs.length >= 2) {
    const ratios = kfs.map((k) => ({ t: t0 + k.time, v: clampScaleRatio(k.scale / baseScale) }));
    const xRatios = kfs.map((k) => ({
      t: t0 + k.time,
      v: clampScaleRatio((k.scale / baseScale) * (k.width / baseW))
    }));
    const yRatios = kfs.map((k) => ({
      t: t0 + k.time,
      v: clampScaleRatio((k.scale / baseScale) * (k.height / baseH))
    }));
    const variesS = ratios.some((r) => Math.abs(r.v - 1) > 0.015);
    const variesX = xRatios.some((r) => Math.abs(r.v - 1) > 0.015);
    const variesY = yRatios.some((r) => Math.abs(r.v - 1) > 0.015);
    if (variesS || variesX || variesY) {
      scaleRatioExpr = variesS ? buildPiecewiseLinearFFmpegExpr(ratios) : '1';
      scaleXRatioExpr = variesX ? buildPiecewiseLinearFFmpegExpr(xRatios) : scaleRatioExpr;
      scaleYRatioExpr = variesY ? buildPiecewiseLinearFFmpegExpr(yRatios) : scaleRatioExpr;
      needsDynamicScale = true;
    }
  } else if (kfs.length === 1) {
    const ratio = clampScaleRatio(kfs[0].scale / baseScale);
    const rx = clampScaleRatio(ratio * (kfs[0].width / baseW));
    const ry = clampScaleRatio(ratio * (kfs[0].height / baseH));
    if (Math.abs(ratio - 1) > 0.015 || Math.abs(rx - 1) > 0.015 || Math.abs(ry - 1) > 0.015) {
      scaleRatioExpr = ratio.toFixed(3);
      scaleXRatioExpr = rx.toFixed(3);
      scaleYRatioExpr = ry.toFixed(3);
      needsDynamicScale = true;
    }
  }
  if (enterDur > 0 && layer.enterAnim === 'pop') {
    const popFactor = `(0.45+0.55*(1-pow(1-clip((t-${t0.toFixed(3)})/${enterDur.toFixed(3)},0,1),3)))`;
    scaleRatioExpr = `(${scaleRatioExpr})*${popFactor}`;
    scaleXRatioExpr = `(${scaleXRatioExpr})*${popFactor}`;
    scaleYRatioExpr = `(${scaleYRatioExpr})*${popFactor}`;
    needsDynamicScale = true;
  }
  if (exitDur > 0 && layer.exitAnim === 'pop') {
    const popFactor = `(0.45+0.55*(1-pow(1-clip((${t1.toFixed(3)}-t)/${exitDur.toFixed(3)},0,1),3)))`;
    scaleRatioExpr = `(${scaleRatioExpr})*${popFactor}`;
    scaleXRatioExpr = `(${scaleXRatioExpr})*${popFactor}`;
    scaleYRatioExpr = `(${scaleYRatioExpr})*${popFactor}`;
    needsDynamicScale = true;
  }

  // Keyframe opacity ratio expression (BUG-021)
  let opacityRatioExpr = '1';
  let needsDynamicOpacity = false;
  if (kfs.length >= 2) {
    const opRatios = kfs.map((k) => ({
      t: t0 + k.time,
      v: Math.max(0, Math.min(1, k.opacity)) / Math.max(0.05, baseOpacity)
    }));
    const variesOp = opRatios.some((r) => Math.abs(r.v - 1) > 0.015);
    if (variesOp) {
      // FFmpeg geq uses uppercase `T` for timestamp
      opacityRatioExpr = buildPiecewiseLinearFFmpegExpr(opRatios).replace(/\bt\b/g, 'T');
      needsDynamicOpacity = true;
    }
  } else if (kfs.length === 1) {
    const opRatio = Math.max(0, Math.min(1, kfs[0].opacity)) / Math.max(0.05, baseOpacity);
    if (Math.abs(opRatio - 1) > 0.015) {
      opacityRatioExpr = opRatio.toFixed(3);
      needsDynamicOpacity = true;
    }
  }

  let fadeInDur = 0;
  if (enterDur > 0) {
    fadeInDur = layer.enterAnim === 'fade' ? enterDur : Number((enterDur * 0.45).toFixed(3));
  }
  let fadeOutDur = 0;
  if (exitDur > 0) {
    fadeOutDur = layer.exitAnim === 'fade' ? exitDur : Number((exitDur * 0.45).toFixed(3));
  }

  return {
    animated,
    needsTransform: hasPositionMotion || needsDynamicScale || needsDynamicOpacity,
    cxExpr,
    cyExpr,
    scaleRatioExpr,
    scaleXRatioExpr,
    scaleYRatioExpr,
    needsDynamicScale,
    opacityRatioExpr,
    needsDynamicOpacity,
    fadeInDur,
    fadeOutDur,
    baseScale,
    baseOpacity
  };
}

function resolveLayerScopeBounds(
  layer: Pick<EffectsLayer, 'slotBinding'>,
  video: Pick<EffectsVideoItem, 'duration' | 'segments' | 'slotSpans'>
): { scopeStart: number; scopeEnd: number; scopeLen: number } {
  const total = getEffectiveVideoDuration(video);
  let scopeStart = 0;
  let scopeEnd = total;
  const binding = (layer.slotBinding || '').trim();
  if (binding && binding !== '整条视频' && video.slotSpans && video.slotSpans.length > 0) {
    const matched = video.slotSpans.find(
      (s) => s.name === binding || s.name.includes(binding) || binding.includes(s.name)
    );
    if (matched) {
      scopeStart = Math.max(0, Math.min(total, matched.start));
      scopeEnd = Math.max(scopeStart + 0.05, Math.min(total, matched.end));
    }
  }
  return { scopeStart, scopeEnd, scopeLen: Math.max(0.05, scopeEnd - scopeStart) };
}

/**
 * Computes a patch when dragging the LEFT edge of an effect or audio clip on the timeline.
 * Adjusts startOffset, duration, mediaTrimStart (for single-play video), and shifts keyframes.
 */
export function trimEffectsLayerLeftEdge(
  layer: EffectsLayer,
  video: Pick<EffectsVideoItem, 'duration' | 'segments' | 'slotSpans'>,
  newStartTimeline: number
): EffectsLayerOverride | null {
  const rng = resolveLayerTimeRange(layer, video);
  if (rng.outOfBounds) return null;
  const { scopeStart, scopeLen } = resolveLayerScopeBounds(layer, video);
  const minDur = 0.2;
  const clampedStart = Math.max(scopeStart, Math.min(rng.end - minDur, newStartTimeline));
  const delta = Number((clampedStart - rng.start).toFixed(3));
  if (Math.abs(delta) < 0.01) return null;

  const nextDuration = Math.max(minDur, Number((rng.end - clampedStart).toFixed(2)));
  const patch: EffectsLayerOverride = { duration: nextDuration };

  if (layer.timingMode === 'fullDuration') {
    patch.timingMode = 'fromStart';
    patch.startOffset = Math.max(0, Number((clampedStart - scopeStart).toFixed(2)));
  } else if (layer.timingMode === 'fromEnd') {
    // In fromEnd mode, end stays pinned at scopeEnd - startOffset; changing duration trims left edge!
  } else if (layer.timingMode === 'percent') {
    const pct = Math.max(0, Math.min(99, ((clampedStart - scopeStart) / scopeLen) * 100));
    patch.startOffset = Number(pct.toFixed(1));
  } else {
    patch.startOffset = Math.max(0, Number((clampedStart - scopeStart).toFixed(2)));
  }

  // Keep single-play video media anchored in time by advancing/rewinding mediaTrimStart
  if (
    layer.kind === 'media' &&
    layer.mediaKind === 'video' &&
    layer.playbackMode !== '循环铺满（跟随高光）'
  ) {
    const rate = normalizePlaybackRate(layer.playbackRate);
    const maxSrc = Math.max(0.2, layer.mediaDuration ?? rng.duration * rate);
    const maxTrim = Math.max(0, (layer.mediaTrimEnd ?? maxSrc) - 0.1);
    const nextTrim = Math.max(
      0,
      Math.min(maxTrim, Number(((layer.mediaTrimStart ?? 0) + delta * rate).toFixed(3)))
    );
    patch.mediaTrimStart = nextTrim;
  }

  // Shift keyframes so they remain locked to their timeline positions
  if (layer.keyframes && layer.keyframes.length > 0) {
    const sortedKfs = sortLayerKeyframes(layer.keyframes);
    if (delta > 0 && sortedKfs.some((k) => k.time < delta - 0.001)) {
      const mid = evaluateLayerTransformAtTime(
        { ...layer, enterAnim: 'none', exitAnim: 'none' },
        rng,
        rng.start + delta
      );
      const remaining = sortedKfs
        .filter((k) => k.time > delta + 0.03)
        .map((k) => ({ ...k, time: Math.max(0, Number((k.time - delta).toFixed(3))) }));
      patch.keyframes = [{ id: makeID(), time: 0, ...mid }, ...remaining];
    } else {
      patch.keyframes = sortedKfs.map((k) => ({
        ...k,
        time: Math.max(0, Number((k.time - delta).toFixed(3)))
      }));
    }
  }

  return patch;
}

function nextSplitLayerName(
  sourceName: string,
  existingLayers: Array<Pick<EffectsLayer, 'name'>>
): string {
  const trimmed = (sourceName || '特效层').trim();
  const base = trimmed.replace(/\s*\(\d+\)$/, '').trim() || trimmed;
  const used = new Set(existingLayers.map((l) => l.name));
  let idx = 2;
  while (used.has(`${base} (${idx})`)) {
    idx += 1;
  }
  return `${base} (${idx})`;
}

export function splitEffectsLayerAt(
  layer: EffectsLayer,
  video: Pick<EffectsVideoItem, 'id' | 'duration' | 'segments' | 'slotSpans'>,
  splitTime: number,
  existingLayers: EffectsLayer[],
  minPieceSeconds = 0.15
): { didSplit: boolean; leftPatch?: Partial<EffectsLayer>; rightLayer?: EffectsLayer } {
  const rng = resolveLayerTimeRange(layer, video);
  if (
    rng.outOfBounds ||
    !Number.isFinite(splitTime) ||
    !(splitTime > rng.start + minPieceSeconds && splitTime < rng.end - minPieceSeconds)
  ) {
    return { didSplit: false };
  }

  const { scopeStart } = resolveLayerScopeBounds(layer, video);
  const leftDur = Number((splitTime - rng.start).toFixed(2));
  const rightDur = Number((rng.end - splitTime).toFixed(2));

  const sharedTrackID = layer.kind === 'audio' ? undefined : getLayerTrackID(layer);

  const leftPatch: Partial<EffectsLayer> = {
    duration: leftDur,
    exitAnim: 'none',
    fadeOutDuration: 0
  };
  if (sharedTrackID) {
    leftPatch.trackID = sharedTrackID;
  }
  if (layer.timingMode === 'fullDuration' || layer.timingMode === 'fromEnd') {
    leftPatch.timingMode = 'fromStart';
    leftPatch.startOffset = Math.max(0, Number((rng.start - scopeStart).toFixed(2)));
  }

  const rightLayer: EffectsLayer = structuredClone(layer);
  delete (rightLayer as unknown as Record<string, unknown>).hasOverride;
  rightLayer.id = makeID();
  rightLayer.name = nextSplitLayerName(layer.name, existingLayers);
  if (sharedTrackID) {
    rightLayer.trackID = sharedTrackID;
    const sameTrackMaxZ = existingLayers
      .filter((l) => l.kind !== 'audio' && getLayerTrackID(l) === sharedTrackID)
      .reduce((m, l) => Math.max(m, l.zIndex), layer.zIndex);
    rightLayer.zIndex = sameTrackMaxZ + 1;
  } else {
    delete rightLayer.trackID;
    rightLayer.zIndex = nextLayerZIndex(existingLayers);
  }
  rightLayer.locked = false;
  rightLayer.timingMode = 'fromStart';
  rightLayer.startOffset = Math.max(0, Number((splitTime - scopeStart).toFixed(2)));
  rightLayer.duration = rightDur;
  rightLayer.enterAnim = 'none';
  rightLayer.fadeInDuration = 0;
  if (rightLayer.scope === 'videoOnly') {
    rightLayer.ownerVideoID = video.id;
  }

  if (
    layer.kind === 'media' &&
    layer.mediaKind === 'video' &&
    layer.playbackMode !== '循环铺满（跟随高光）'
  ) {
    const rate = normalizePlaybackRate(layer.playbackRate);
    const maxSrc = Math.max(0.2, layer.mediaDuration ?? rng.duration * rate);
    const maxTrim = Math.max(0, (layer.mediaTrimEnd ?? maxSrc) - 0.1);
    rightLayer.mediaTrimStart = Math.max(
      0,
      Math.min(maxTrim, Number(((layer.mediaTrimStart ?? 0) + leftDur * rate).toFixed(3)))
    );
  }

  // Split keyframes cleanly with interpolated boundary keyframe
  const kfs = sortLayerKeyframes(layer.keyframes);
  if (kfs.length > 0) {
    const mid = evaluateLayerTransformAtTime(
      { ...layer, enterAnim: 'none', exitAnim: 'none' },
      rng,
      splitTime
    );
    const leftKfs = kfs.filter((k) => k.time < leftDur - 0.03);
    leftKfs.push({ id: makeID(), time: leftDur, ...mid });
    leftPatch.keyframes = leftKfs;

    const rightKfs: EffectsLayerKeyframe[] = [
      { id: makeID(), time: 0, ...mid },
      ...kfs
        .filter((k) => k.time > leftDur + 0.03)
        .map((k) => ({ ...k, id: makeID(), time: Number((k.time - leftDur).toFixed(3)) }))
    ];
    rightLayer.keyframes = rightKfs;
  }

  return { didSplit: true, leftPatch, rightLayer };
}

// ============================================================================
// Multi-Layer Resolution, Per-Video Overrides & 4 Timing Modes + Slot Binding
// ============================================================================

export function isLayerVisibleOnVideo(
  layer: EffectsLayer,
  video: Pick<EffectsVideoItem, 'id'> | null
): boolean {
  if (!video) return layer.scope === 'template';
  if (layer.scope === 'videoOnly') {
    return !layer.ownerVideoID || layer.ownerVideoID === video.id;
  }
  return true;
}

export function getEffectiveLayerForVideo(
  layer: EffectsLayer,
  video: { layerOverrides?: EffectsVideoItem['layerOverrides'] } | null
): EffectsLayer & { hasOverride: boolean } {
  const override: EffectsLayerOverride | undefined = video?.layerOverrides?.[layer.id];
  if (!override) {
    return { ...layer, hasOverride: false };
  }
  return { ...layer, ...override, hasOverride: true };
}

export interface ResolvedLayerTimeRange {
  start: number;
  end: number;
  duration: number;
  clipped: boolean;
  outOfBounds: boolean;
  boundSlotName: string | null;
}

export function resolveLayerTimeRange(
  layer: EffectsLayer,
  video: Pick<EffectsVideoItem, 'duration' | 'segments' | 'slotSpans'>
): ResolvedLayerTimeRange {
  const total = getEffectiveVideoDuration(video);
  let scopeStart = 0;
  let scopeEnd = total;
  let boundSlotName: string | null = null;

  const binding = (layer.slotBinding || '').trim();
  if (binding && binding !== '整条视频' && video.slotSpans && video.slotSpans.length > 0) {
    const matched = video.slotSpans.find(
      (s) => s.name === binding || s.name.includes(binding) || binding.includes(s.name)
    );
    if (matched) {
      scopeStart = Math.max(0, Math.min(total, matched.start));
      scopeEnd = Math.max(scopeStart, Math.min(total, matched.end));
      boundSlotName = matched.name;
    }
  }

  const rawScopeLen = scopeEnd - scopeStart;
  if (rawScopeLen < 0.05) {
    return {
      start: Number(scopeStart.toFixed(3)),
      end: Number(scopeStart.toFixed(3)),
      duration: 0,
      clipped: true,
      outOfBounds: true,
      boundSlotName
    };
  }
  const scopeLen = rawScopeLen;
  const reqDur = Math.max(0.1, Number.isFinite(layer.duration) ? layer.duration : 3.0);

  if (layer.timingMode === 'fullDuration') {
    return {
      start: Number(scopeStart.toFixed(3)),
      end: Number(scopeEnd.toFixed(3)),
      duration: Number(scopeLen.toFixed(3)),
      clipped: false,
      outOfBounds: false,
      boundSlotName
    };
  }

  if (layer.timingMode === 'fromEnd') {
    const tailOffset = Math.max(0, Number(layer.startOffset) || 0);
    const desiredEnd = scopeEnd - tailOffset;
    if (desiredEnd <= scopeStart + 0.05) {
      return {
        start: Number(scopeStart.toFixed(3)),
        end: Number(scopeStart.toFixed(3)),
        duration: 0,
        clipped: true,
        outOfBounds: true,
        boundSlotName
      };
    }
    const end = Math.min(scopeEnd, desiredEnd);
    const start = Math.max(scopeStart, end - reqDur);
    const actualDur = Math.max(0, end - start);
    return {
      start: Number(start.toFixed(3)),
      end: Number(end.toFixed(3)),
      duration: Number(actualDur.toFixed(3)),
      clipped: reqDur > end - scopeStart + 0.02,
      outOfBounds: actualDur < 0.05,
      boundSlotName
    };
  }

  if (layer.timingMode === 'percent') {
    const pct = Math.max(0, Math.min(100, Number(layer.startOffset) || 0));
    const start = scopeStart + (pct / 100) * scopeLen;
    if (start >= scopeEnd - 0.02) {
      return {
        start: Number(scopeEnd.toFixed(3)),
        end: Number(scopeEnd.toFixed(3)),
        duration: 0,
        clipped: true,
        outOfBounds: true,
        boundSlotName
      };
    }
    const end = Math.min(scopeEnd, start + reqDur);
    return {
      start: Number(start.toFixed(3)),
      end: Number(end.toFixed(3)),
      duration: Number(Math.max(0, end - start).toFixed(3)),
      clipped: start + reqDur > scopeEnd + 0.02,
      outOfBounds: false,
      boundSlotName
    };
  }

  // Default: 'fromStart'
  const offset = Math.max(0, Number(layer.startOffset) || 0);
  const start = scopeStart + offset;
  if (start >= scopeEnd - 0.02) {
    return {
      start: Number(scopeEnd.toFixed(3)),
      end: Number(scopeEnd.toFixed(3)),
      duration: 0,
      clipped: true,
      outOfBounds: true,
      boundSlotName
    };
  }
  const end = Math.min(scopeEnd, start + reqDur);
  return {
    start: Number(start.toFixed(3)),
    end: Number(end.toFixed(3)),
    duration: Number(Math.max(0, end - start).toFixed(3)),
    clipped: start + reqDur > scopeEnd + 0.02,
    outOfBounds: false,
    boundSlotName
  };
}

export function resolveLayerPixelRect(
  layer: Pick<EffectsLayer, 'x' | 'y' | 'width' | 'height' | 'scale'>,
  canvasW: number,
  canvasH: number
): { x: number; y: number; width: number; height: number } {
  const rawScale = Number(layer.scale);
  const scale = Math.max(0.1, Math.min(2.5, Number.isFinite(rawScale) && rawScale > 0 ? rawScale : 1));
  const rawW = Number.isFinite(layer.width) ? layer.width : 40;
  const rawH = Number.isFinite(layer.height) ? layer.height : 20;
  const rawX = Number.isFinite(layer.x) ? layer.x : 50;
  const rawY = Number.isFinite(layer.y) ? layer.y : 50;
  const w = Math.max(12, Math.round(((Math.max(4, Math.min(100, rawW)) / 100) * canvasW) * scale));
  const h = Math.max(12, Math.round(((Math.max(2, Math.min(100, rawH)) / 100) * canvasH) * scale));
  const cx = (Math.max(-50, Math.min(150, rawX)) / 100) * canvasW;
  const cy = (Math.max(-50, Math.min(150, rawY)) / 100) * canvasH;
  return {
    x: Math.round(cx - w / 2),
    y: Math.round(cy - h / 2),
    width: w,
    height: h
  };
}

export function resolveLayerContentPixelRect(
  layer: Pick<
    EffectsLayer,
    'kind' | 'x' | 'y' | 'width' | 'height' | 'scale' | 'mediaKind' | 'mediaWidth' | 'mediaHeight'
  >,
  canvasW: number,
  canvasH: number,
  overrideMediaSize?: { width: number; height: number } | null
): { x: number; y: number; width: number; height: number } {
  const rect = resolveLayerPixelRect(layer, canvasW, canvasH);
  if (layer.kind !== 'media') return rect;

  const mw =
    overrideMediaSize && overrideMediaSize.width > 0
      ? overrideMediaSize.width
      : Number(layer.mediaWidth) > 0
        ? Number(layer.mediaWidth)
        : 0;
  const mh =
    overrideMediaSize && overrideMediaSize.height > 0
      ? overrideMediaSize.height
      : Number(layer.mediaHeight) > 0
        ? Number(layer.mediaHeight)
        : 0;
  if (mw <= 0 || mh <= 0) return rect;

  const mRatio = mw / mh;
  const rRatio = rect.width / Math.max(1, rect.height);
  const drawW = mRatio > rRatio ? rect.width : rect.height * mRatio;
  const drawH = mRatio > rRatio ? rect.width / mRatio : rect.height;
  const rawX = Number.isFinite(layer.x) ? layer.x : 50;
  const rawY = Number.isFinite(layer.y) ? layer.y : 50;
  const cx = (Math.max(-50, Math.min(150, rawX)) / 100) * canvasW;
  const cy = (Math.max(-50, Math.min(150, rawY)) / 100) * canvasH;

  return {
    x: cx - drawW / 2,
    y: cy - drawH / 2,
    width: drawW,
    height: drawH
  };
}

// ============================================================================
// Shared Canvas2D Renderers for Text & Dynamic Banner Layers
// (Used identically by Preview Stage & Offline Export PNG Bridge)
// ============================================================================

export interface EffectsV2Canvas2DLike {
  save(): void;
  restore(): void;
  beginPath(): void;
  closePath(): void;
  moveTo(x: number, y: number): void;
  arcTo(x1: number, y1: number, x2: number, y2: number, radius: number): void;
  fill(): void;
  stroke(): void;
  fillText(text: string, x: number, y: number): void;
  strokeText?(text: string, x: number, y: number): void;
  measureText(text: string): { width: number };
  globalAlpha: number;
  shadowColor: string;
  shadowBlur: number;
  shadowOffsetX?: number;
  shadowOffsetY: number;
  fillStyle: string | unknown;
  strokeStyle: string | unknown;
  lineWidth: number;
  lineJoin?: string;
  miterLimit?: number;
  font: string;
  textAlign: string;
  textBaseline: string;
}

export interface DrawTextLayerOptions {
  /** Alpha multiplier 0..1 for fade-in/fade-out preview on stage (default 1) */
  fadeAlpha?: number;
  /** Currently installed custom fonts; missing fontIds cleanly fall back to default sans-serif */
  availableFonts?: ReadonlyArray<Pick<EffectsFontItem, 'id' | 'cssFamily'>>;
}

function parseHexToRGB(hexRaw: string | undefined, fallback: [number, number, number]): [number, number, number] {
  const clean = (hexRaw || '').trim().replace('#', '');
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return [r, g, b];
  }
  if (clean.length >= 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return [r, g, b];
  }
  return fallback;
}

function drawRoundedRectPath(
  ctx: EffectsV2Canvas2DLike,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

const MAX_RENDER_TEXT_GRAPHEMES = 2000;
const GRAPHEME_SEGMENTER =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

/** Grapheme-cluster safe splitter so ZWJ emojis (👨‍👩‍👧‍👦) and flags (🇺🇸) are never torn apart (BUG-003). */
export function splitGraphemes(text: string, maxClusters = 0): string[] {
  if (!text) return [];
  if (GRAPHEME_SEGMENTER) {
    const out: string[] = [];
    for (const seg of GRAPHEME_SEGMENTER.segment(text)) {
      out.push(seg.segment);
      if (maxClusters > 0 && out.length >= maxClusters) break;
    }
    return out;
  }
  const arr = Array.from(text);
  return maxClusters > 0 && arr.length > maxClusters ? arr.slice(0, maxClusters) : arr;
}

/** O(log N) binary-search grapheme truncation with ellipsis (replaces O(N^2) while-slice loop - BUG-003). */
function truncateTextToFitWidth(
  ctx: EffectsV2Canvas2DLike,
  rawText: string,
  maxWidth: number
): string {
  const clusters = splitGraphemes(rawText, 240);
  const full = clusters.join('');
  if (clusters.length <= 1 || ctx.measureText(full).width <= maxWidth) {
    return full;
  }
  const ellipsisW = ctx.measureText('…').width;
  const targetW = Math.max(8, maxWidth - ellipsisW);
  let lo = 1;
  let hi = clusters.length - 1;
  let best = 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const candidate = clusters.slice(0, mid).join('');
    if (ctx.measureText(candidate).width <= targetW) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return `${clusters.slice(0, best).join('')}…`;
}

function measureTextWidthWithSpacing(
  ctx: EffectsV2Canvas2DLike,
  text: string,
  letterSpacingPx: number
): number {
  if (!text) return 0;
  if (Math.abs(letterSpacingPx) < 0.05) {
    return ctx.measureText(text).width;
  }
  const clusters = splitGraphemes(text, MAX_RENDER_TEXT_GRAPHEMES);
  let width = 0;
  for (let i = 0; i < clusters.length; i++) {
    width += ctx.measureText(clusters[i]).width;
    if (i < clusters.length - 1) width += letterSpacingPx;
  }
  return Math.max(0, width);
}

/** O(N) grapheme-safe line wrapper with incremental running width (eliminates O(N^2) UI freeze on 100k text - BUG-003). */
function wrapTextLines(
  ctx: EffectsV2Canvas2DLike,
  text: string,
  maxWidth: number,
  letterSpacingPx = 0
): string[] {
  const capped = splitGraphemes(text, MAX_RENDER_TEXT_GRAPHEMES).join('');
  const paragraphs = capped.replace(/\r\n?/g, '\n').split('\n');
  const lines: string[] = [];
  const hasSpacing = Math.abs(letterSpacingPx) >= 0.05;
  const MAX_LINES = 48;

  for (const para of paragraphs) {
    if (lines.length >= MAX_LINES) break;
    if (!para) {
      lines.push('');
      continue;
    }
    const clusters = splitGraphemes(para);
    let current = '';
    let currentWidth = 0;
    for (let i = 0; i < clusters.length; i += 1) {
      const ch = clusters[i];
      const chWidth = ctx.measureText(ch).width;
      const nextWidth = current.length === 0 ? chWidth : currentWidth + (hasSpacing ? letterSpacingPx : 0) + chWidth;
      if (nextWidth > maxWidth && current.length > 0) {
        lines.push(current);
        if (lines.length >= MAX_LINES) break;
        current = ch;
        currentWidth = chWidth;
      } else {
        current += ch;
        currentWidth = nextWidth;
      }
    }
    if (current && lines.length < MAX_LINES) lines.push(current);
  }
  return lines.length > 0 ? lines : [''];
}

function renderLineWithSpacing(
  ctx: EffectsV2Canvas2DLike,
  mode: 'fill' | 'stroke',
  line: string,
  anchorX: number,
  y: number,
  align: 'left' | 'center' | 'right',
  letterSpacingPx: number
): void {
  if (!line) return;
  if (mode === 'stroke' && !ctx.strokeText) return;
  if (Math.abs(letterSpacingPx) < 0.05) {
    ctx.textAlign = align;
    if (mode === 'stroke') ctx.strokeText!(line, anchorX, y);
    else ctx.fillText(line, anchorX, y);
    return;
  }
  const clusters = splitGraphemes(line, MAX_RENDER_TEXT_GRAPHEMES);
  const totalW = measureTextWidthWithSpacing(ctx, line, letterSpacingPx);
  let cursorX =
    align === 'center' ? anchorX - totalW / 2 : align === 'right' ? anchorX - totalW : anchorX;
  const prevAlign = ctx.textAlign;
  ctx.textAlign = 'left';
  for (let i = 0; i < clusters.length; i++) {
    const ch = clusters[i];
    if (mode === 'stroke') ctx.strokeText!(ch, cursorX, y);
    else ctx.fillText(ch, cursorX, y);
    cursorX += ctx.measureText(ch).width + letterSpacingPx;
  }
  ctx.textAlign = prevAlign;
}

export interface TextLayerLayoutMetrics {
  rect: { x: number; y: number; width: number; height: number };
  bgRect: { x: number; y: number; width: number; height: number };
  fontSize: number;
  letterSpacingPx: number;
  lineHeightPx: number;
  lines: string[];
  startY: number;
  anchorX: number;
  align: 'left' | 'center' | 'right';
  fontCSS: string;
}

export function measureTextLayerLayout(
  ctx: EffectsV2Canvas2DLike,
  canvasW: number,
  canvasH: number,
  layer: EffectsLayer,
  options?: DrawTextLayerOptions
): TextLayerLayoutMetrics {
  const rect = resolveLayerPixelRect(layer, canvasW, canvasH);
  const { x, y, width: w, height: h } = rect;
  const scaleRatio = canvasW / 1080;
  const rawLayerScale = Number(layer.scale);
  const layerScale = Math.max(
    0.1,
    Math.min(2.5, Number.isFinite(rawLayerScale) && rawLayerScale > 0 ? rawLayerScale : 1)
  );
  const clampedFontSize = Math.max(16, Math.min(140, Number(layer.fontSize ?? 30) || 30));
  const fontSize = Math.max(10, Math.round(clampedFontSize * scaleRatio * layerScale));
  const letterSpacingPx =
    Math.max(-4, Math.min(30, Number(layer.letterSpacing ?? 0) || 0)) * scaleRatio * layerScale;
  const lineHeightMult = Math.max(0.95, Math.min(2.4, Number(layer.lineHeight ?? 1.32) || 1.32));

  const { cssStack } = resolveTextFontStack(layer, options?.availableFonts);
  const fontStyle = layer.fontItalic ? 'italic' : 'normal';
  const fontWeight = layer.fontBold === undefined ? 600 : layer.fontBold ? 800 : 400;
  const fontCSS = `${fontStyle} ${fontWeight} ${fontSize}px ${cssStack}`;
  ctx.font = fontCSS;

  const align = layer.textAlign ?? 'center';
  const bgFitText = layer.bgFitText !== false;
  const pillPadX = Math.max(10, Math.round(fontSize * 0.44));
  const pillPadY = Math.max(6, Math.round(fontSize * 0.24));
  const boxPadX = bgFitText ? pillPadX : Math.max(8, Math.round(w * 0.04));

  const maxWrapW = Math.max(36, w - boxPadX * 2);
  const displayText = layer.text && layer.text.length > 0 ? layer.text : '请输入文字内容';
  const lines = wrapTextLines(ctx, displayText, maxWrapW, letterSpacingPx);
  const lineHeightPx = Math.max(fontSize, Math.round(fontSize * lineHeightMult));
  const totalTextH = lines.length * lineHeightPx;

  let maxLineW = 0;
  for (const line of lines) {
    const lw = measureTextWidthWithSpacing(ctx, line, letterSpacingPx);
    if (lw > maxLineW) maxLineW = lw;
  }
  maxLineW = Math.max(maxLineW, fontSize * 1.1);

  let bgRect = { x, y, width: w, height: h };
  if (bgFitText) {
    const bgW = Math.min(Math.max(w, canvasW - 12), Math.round(maxLineW + pillPadX * 2));
    const bgH = Math.round(totalTextH + pillPadY * 2);
    const bgX =
      align === 'left'
        ? x
        : align === 'right'
          ? x + w - bgW
          : Math.round(x + (w - bgW) / 2);
    const bgY = Math.round(y + (h - bgH) / 2);
    bgRect = { x: bgX, y: bgY, width: bgW, height: bgH };
  }

  const startY = Math.round(y + (h - totalTextH) / 2 + lineHeightPx / 2);
  const anchorX =
    align === 'left'
      ? bgRect.x + boxPadX
      : align === 'right'
        ? bgRect.x + bgRect.width - boxPadX
        : bgRect.x + bgRect.width / 2;

  return {
    rect,
    bgRect,
    fontSize,
    letterSpacingPx,
    lineHeightPx,
    lines,
    startY,
    anchorX,
    align,
    fontCSS
  };
}

export function drawDynamicBannerOnCanvas(
  ctx: EffectsV2Canvas2DLike,
  canvasW: number,
  canvasH: number,
  layer: EffectsLayer
): void {
  const rect = resolveLayerPixelRect(layer, canvasW, canvasH);
  const { x, y, width: w, height: h } = rect;
  const radius = Math.max(10, Math.round(h * 0.22));
  const accent = layer.bannerAccentColor || '#22C55E';

  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, layer.opacity ?? 1));

  // Shadow & frosted card backdrop
  ctx.shadowColor = 'rgba(0, 0, 0, 0.42)';
  ctx.shadowBlur = Math.round(h * 0.22);
  ctx.shadowOffsetY = Math.round(h * 0.06);
  drawRoundedRectPath(ctx, x, y, w, h, radius);
  ctx.fillStyle = 'rgba(18, 24, 38, 0.90)';
  ctx.fill();

  ctx.shadowColor = 'transparent';
  ctx.lineWidth = Math.max(1.5, Math.round(canvasW * 0.0022));
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
  ctx.stroke();

  // Wallet icon badge on left
  const padX = Math.round(h * 0.16);
  const iconSize = Math.round(h * 0.64);
  const iconX = x + padX;
  const iconY = y + Math.round((h - iconSize) / 2);
  drawRoundedRectPath(ctx, iconX, iconY, iconSize, iconSize, Math.round(iconSize * 0.24));
  ctx.fillStyle = accent;
  ctx.fill();

  const badgeSymbol =
    layer.bannerWalletStyle === '微信零钱'
      ? '微'
      : layer.bannerWalletStyle === '支付宝'
        ? '支'
        : layer.bannerWalletStyle === 'PIX'
          ? 'P'
          : layer.bannerWalletStyle === 'DANA'
            ? 'D'
            : (layer.bannerAmountText ?? '').includes('€')
              ? '€'
              : '$';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 ${Math.round(iconSize * 0.56)}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(badgeSymbol, iconX + iconSize / 2, iconY + iconSize / 2 + 1);

  // Text region
  const textLeft = iconX + iconSize + Math.round(padX * 0.9);
  const textRight = x + w - padX;
  const titleFontSize = Math.max(12, Math.round(h * 0.24));
  const subFontSize = Math.max(10, Math.round(h * 0.19));
  const amountFontSize = Math.max(13, Math.round(h * 0.27));

  // Top row: App Name + Amount (shrink & clamp extreme amount text so it never overflows left edge - BUG-003)
  const topY = y + Math.round(h * 0.34);
  ctx.textBaseline = 'middle';

  const rowTotalW = Math.max(60, textRight - textLeft);
  const maxAmountW = Math.max(48, Math.round(rowTotalW * 0.52));
  const rawAmountText = splitGraphemes(layer.bannerAmountText || '+$50.00', 48).join('');
  ctx.textAlign = 'right';
  ctx.fillStyle = accent;
  let effAmountFontSize = amountFontSize;
  ctx.font = `800 ${effAmountFontSize}px -apple-system, BlinkMacSystemFont, "SF Pro Display", sans-serif`;
  const rawAmountW = ctx.measureText(rawAmountText).width;
  if (rawAmountW > maxAmountW && rawAmountW > 0) {
    effAmountFontSize = Math.max(10, Math.floor((effAmountFontSize * maxAmountW) / rawAmountW));
    ctx.font = `800 ${effAmountFontSize}px -apple-system, BlinkMacSystemFont, "SF Pro Display", sans-serif`;
  }
  const amountText = truncateTextToFitWidth(ctx, rawAmountText, maxAmountW);
  const amountWidth = Math.min(maxAmountW, ctx.measureText(amountText).width) + 10;
  ctx.fillText(amountText, textRight, topY);

  ctx.textAlign = 'left';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 ${titleFontSize}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
  const rawTitle = layer.bannerAppName || '银行到账通知';
  const maxTitleW = Math.max(36, textRight - textLeft - amountWidth);
  const title = truncateTextToFitWidth(ctx, rawTitle, maxTitleW);
  ctx.fillText(title, textLeft, topY);

  // Bottom row: Subtitle + time label
  const botY = y + Math.round(h * 0.7);
  ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(226, 232, 240, 0.85)';
  ctx.font = `500 ${subFontSize}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
  const maxTimeW = Math.max(36, Math.round(rowTotalW * 0.35));
  const timeText = truncateTextToFitWidth(ctx, layer.bannerTimeLabel || '刚刚', maxTimeW);
  const timeWidth = Math.min(maxTimeW, ctx.measureText(timeText).width) + 12;
  const maxSubW = Math.max(40, textRight - textLeft - timeWidth);
  const sub = truncateTextToFitWidth(ctx, layer.bannerSubText || '您已收到一笔奖励转账', maxSubW);
  ctx.fillText(sub, textLeft, botY);

  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(148, 163, 184, 0.9)';
  ctx.fillText(timeText, textRight, botY);

  ctx.restore();
}

export function drawTextLayerOnCanvas(
  ctx: EffectsV2Canvas2DLike,
  canvasW: number,
  canvasH: number,
  layer: EffectsLayer,
  options?: DrawTextLayerOptions
): void {
  const fadeAlpha = options?.fadeAlpha ?? 1;
  if (fadeAlpha <= 0.004) return;

  const scaleRatio = canvasW / 1080;
  const rawLayerScale = Number(layer.scale);
  const layerScale = Math.max(
    0.1,
    Math.min(2.5, Number.isFinite(rawLayerScale) && rawLayerScale > 0 ? rawLayerScale : 1)
  );

  ctx.save();
  const layout = measureTextLayerLayout(ctx, canvasW, canvasH, layer, options);
  ctx.globalAlpha = Math.max(0, Math.min(1, (layer.opacity ?? 1) * fadeAlpha));

  // 1. Optional Background Pill (adaptive tight-fit around text by default)
  const bgAlpha = Math.max(0, Math.min(1, layer.bgAlpha ?? 0.55));
  const bgEnabled = layer.bgEnabled !== undefined ? Boolean(layer.bgEnabled) : bgAlpha > 0.01;
  if (bgEnabled && bgAlpha > 0.01) {
    const rawRadius =
      layer.bgRadius !== undefined
        ? Math.max(0, Math.min(48, Number(layer.bgRadius) || 0)) * scaleRatio * layerScale
        : Math.max(6, Math.round(layout.bgRect.height * 0.2));
    drawRoundedRectPath(
      ctx,
      layout.bgRect.x,
      layout.bgRect.y,
      layout.bgRect.width,
      layout.bgRect.height,
      rawRadius
    );
    const [r, g, b] = parseHexToRGB(layer.bgColor, [0, 0, 0]);
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${bgAlpha})`;
    ctx.fill();
  }

  // 2. Typography & Effects Setup
  ctx.font = layout.fontCSS;
  ctx.textBaseline = 'middle';
  ctx.textAlign = layout.align;

  const strokeWidthPx = layer.strokeEnabled
    ? Math.max(0, Math.min(24, Number(layer.strokeWidth ?? 6) || 0)) * scaleRatio * layerScale
    : 0;
  const hasStroke = Boolean(layer.strokeEnabled && strokeWidthPx > 0.25 && ctx.strokeText);

  const shadowEnabled =
    layer.shadowEnabled !== undefined ? Boolean(layer.shadowEnabled) : true;
  const shadowBlurPx = shadowEnabled
    ? Math.max(
        0,
        Math.round(
          (layer.shadowBlur !== undefined
            ? Math.max(0, Math.min(36, Number(layer.shadowBlur) || 0)) * scaleRatio * layerScale
            : Math.max(2, layout.fontSize * 0.16))
        )
      )
    : 0;
  const [sr, sg, sb] = parseHexToRGB(layer.shadowColor, [0, 0, 0]);
  const shadowColorStr = shadowEnabled
    ? `rgba(${sr}, ${sg}, ${sb}, 0.78)`
    : 'transparent';
  const shadowOffY = shadowEnabled ? Math.max(1, Math.round(shadowBlurPx * 0.28)) : 0;

  // 3. Outer Stroke Pass (drawn beneath fill with 2x lineWidth so letters stay crisp and full-width)
  if (hasStroke) {
    ctx.strokeStyle = layer.strokeColor || '#000000';
    ctx.lineWidth = strokeWidthPx * 2;
    if ('lineJoin' in ctx) ctx.lineJoin = 'round';
    if ('miterLimit' in ctx) ctx.miterLimit = 2;
    ctx.shadowColor = shadowColorStr;
    ctx.shadowBlur = shadowBlurPx;
    ctx.shadowOffsetY = shadowOffY;
    for (let i = 0; i < layout.lines.length; i++) {
      renderLineWithSpacing(
        ctx,
        'stroke',
        layout.lines[i],
        layout.anchorX,
        layout.startY + i * layout.lineHeightPx,
        layout.align,
        layout.letterSpacingPx
      );
    }
  }

  // 4. Fill Pass
  ctx.fillStyle = layer.textColor || '#FFFFFF';
  if (hasStroke) {
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
  } else {
    ctx.shadowColor = shadowColorStr;
    ctx.shadowBlur = shadowBlurPx;
    ctx.shadowOffsetY = shadowOffY;
  }
  for (let i = 0; i < layout.lines.length; i++) {
    renderLineWithSpacing(
      ctx,
      'fill',
      layout.lines[i],
      layout.anchorX,
      layout.startY + i * layout.lineHeightPx,
      layout.align,
      layout.letterSpacingPx
    );
  }

  ctx.restore();
}

export function drawLayerOverlayToCanvas(
  ctx: EffectsV2Canvas2DLike,
  canvasW: number,
  canvasH: number,
  layer: EffectsLayer,
  options?: DrawTextLayerOptions
): void {
  if (layer.kind === 'dynamicBanner') {
    drawDynamicBannerOnCanvas(ctx, canvasW, canvasH, layer);
  } else if (layer.kind === 'text') {
    drawTextLayerOnCanvas(ctx, canvasW, canvasH, layer, options);
  }
}

// ============================================================================
// Subtitle Track & Partial Subtitle Patching (字幕轨 + 局部遮盖改字)
// ============================================================================

export function defaultEffectsSubtitleConfig(): EffectsSubtitleConfig {
  return {
    enabled: true,
    workMode: 'addAll',
    displayMode: 'original',
    x: 50,
    y: 80,
    width: 88,
    fontId: null,
    fontLabel: '',
    fontSize: 46,
    fontBold: true,
    fontItalic: false,
    textColor: '#FFFFFF',
    secondaryColor: '#FFE047',
    secondaryScale: 0.78,
    textAlign: 'center',
    letterSpacing: 0.5,
    lineHeight: 1.28,
    strokeEnabled: true,
    strokeColor: '#000000',
    strokeWidth: 6,
    shadowEnabled: true,
    shadowColor: '#000000',
    shadowBlur: 8,
    bgEnabled: false,
    bgColor: '#000000',
    bgAlpha: 0.68,
    bgRadius: 12,
    bgFitText: true,
    coverStyle: 'blur',
    coverIntensity: 18,
    coverColor: '#0B101A',
    coverOpacity: 0.96,
    coverX: 50,
    coverY: 80,
    coverWidth: 86,
    coverHeight: 11
  };
}

export function normalizeEffectsSubtitleConfig(
  raw?: Partial<EffectsSubtitleConfig> | null
): EffectsSubtitleConfig {
  const base = defaultEffectsSubtitleConfig();
  if (!raw || typeof raw !== 'object') return base;
  const finiteNum = (val: unknown, fallback: number): number => {
    if (val == null || val === '') return fallback;
    const n = Number(val);
    return Number.isFinite(n) ? n : fallback;
  };
  const workMode: SubtitleWorkMode =
    raw.workMode === 'patchSelected' ? 'patchSelected' : 'addAll';
  const displayMode: SubtitleDisplayMode =
    raw.displayMode === 'translation' || raw.displayMode === 'bilingual'
      ? raw.displayMode
      : 'original';
  const coverStyle: EffectsMaskStyle =
    raw.coverStyle === 'mosaic' || raw.coverStyle === 'solid' || raw.coverStyle === 'blur'
      ? raw.coverStyle
      : base.coverStyle;
  const textAlign: 'left' | 'center' | 'right' =
    raw.textAlign === 'left' || raw.textAlign === 'right' ? raw.textAlign : 'center';

  return {
    enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : base.enabled,
    workMode,
    displayMode,
    x: Math.max(5, Math.min(95, finiteNum(raw.x, base.x))),
    y: Math.max(5, Math.min(96, finiteNum(raw.y, base.y))),
    width: Math.max(24, Math.min(98, finiteNum(raw.width, base.width))),
    fontId: raw.fontId !== undefined ? raw.fontId : base.fontId,
    fontLabel: typeof raw.fontLabel === 'string' ? raw.fontLabel : base.fontLabel,
    fontSize: Math.max(18, Math.min(120, finiteNum(raw.fontSize, base.fontSize))),
    fontBold: raw.fontBold !== undefined ? Boolean(raw.fontBold) : base.fontBold,
    fontItalic: raw.fontItalic !== undefined ? Boolean(raw.fontItalic) : base.fontItalic,
    textColor: typeof raw.textColor === 'string' && raw.textColor ? raw.textColor : base.textColor,
    secondaryColor:
      typeof raw.secondaryColor === 'string' && raw.secondaryColor
        ? raw.secondaryColor
        : base.secondaryColor,
    secondaryScale: Math.max(0.55, Math.min(1.1, finiteNum(raw.secondaryScale, base.secondaryScale))),
    textAlign,
    letterSpacing: Math.max(-4, Math.min(20, finiteNum(raw.letterSpacing, base.letterSpacing))),
    lineHeight: Math.max(1.0, Math.min(2.2, finiteNum(raw.lineHeight, base.lineHeight))),
    strokeEnabled:
      raw.strokeEnabled !== undefined ? Boolean(raw.strokeEnabled) : base.strokeEnabled,
    strokeColor:
      typeof raw.strokeColor === 'string' && raw.strokeColor ? raw.strokeColor : base.strokeColor,
    strokeWidth: Math.max(0, Math.min(20, finiteNum(raw.strokeWidth, base.strokeWidth))),
    shadowEnabled:
      raw.shadowEnabled !== undefined ? Boolean(raw.shadowEnabled) : base.shadowEnabled,
    shadowColor:
      typeof raw.shadowColor === 'string' && raw.shadowColor ? raw.shadowColor : base.shadowColor,
    shadowBlur: Math.max(0, Math.min(32, finiteNum(raw.shadowBlur, base.shadowBlur))),
    bgEnabled: raw.bgEnabled !== undefined ? Boolean(raw.bgEnabled) : base.bgEnabled,
    bgColor: typeof raw.bgColor === 'string' && raw.bgColor ? raw.bgColor : base.bgColor,
    bgAlpha: Math.max(0, Math.min(1, finiteNum(raw.bgAlpha, base.bgAlpha))),
    bgRadius: Math.max(0, Math.min(40, finiteNum(raw.bgRadius, base.bgRadius))),
    bgFitText: raw.bgFitText !== undefined ? Boolean(raw.bgFitText) : base.bgFitText,
    coverStyle,
    coverIntensity: Math.max(4, Math.min(36, finiteNum(raw.coverIntensity, base.coverIntensity))),
    coverColor:
      typeof raw.coverColor === 'string' && raw.coverColor ? raw.coverColor : base.coverColor,
    coverOpacity: Math.max(0.2, Math.min(1, finiteNum(raw.coverOpacity, base.coverOpacity))),
    coverX: Math.max(5, Math.min(95, finiteNum(raw.coverX, base.coverX))),
    coverY: Math.max(5, Math.min(96, finiteNum(raw.coverY, base.coverY))),
    coverWidth: Math.max(10, Math.min(100, finiteNum(raw.coverWidth, base.coverWidth))),
    coverHeight: Math.max(3, Math.min(45, finiteNum(raw.coverHeight, base.coverHeight)))
  };
}

export interface BuiltinSubtitlePreset {
  id: string;
  name: string;
  patch: Partial<EffectsSubtitleConfig>;
}

export const BUILTIN_SUBTITLE_PRESETS: BuiltinSubtitlePreset[] = [
  {
    id: 'sub:white_stroke',
    name: '经典白字黑边',
    patch: {
      fontSize: 46,
      fontBold: true,
      textColor: '#FFFFFF',
      secondaryColor: '#FFE047',
      strokeEnabled: true,
      strokeColor: '#000000',
      strokeWidth: 6,
      shadowEnabled: true,
      shadowColor: '#000000',
      shadowBlur: 8,
      bgEnabled: false
    }
  },
  {
    id: 'sub:yellow_viral',
    name: '爆款黄字吸睛',
    patch: {
      fontSize: 50,
      fontBold: true,
      textColor: '#FFE047',
      secondaryColor: '#FFFFFF',
      strokeEnabled: true,
      strokeColor: '#000000',
      strokeWidth: 7,
      shadowEnabled: true,
      shadowColor: '#000000',
      shadowBlur: 10,
      bgEnabled: false
    }
  },
  {
    id: 'sub:dark_pill',
    name: '黑底清晰字幕条',
    patch: {
      fontSize: 42,
      fontBold: true,
      textColor: '#FFFFFF',
      secondaryColor: '#38DEC2',
      strokeEnabled: false,
      shadowEnabled: false,
      bgEnabled: true,
      bgColor: '#000000',
      bgAlpha: 0.72,
      bgRadius: 12,
      bgFitText: true
    }
  },
  {
    id: 'sub:bilingual_overseas',
    name: '出海双语字幕',
    patch: {
      displayMode: 'bilingual',
      fontSize: 44,
      fontBold: true,
      textColor: '#FFFFFF',
      secondaryColor: '#FFE047',
      secondaryScale: 0.78,
      strokeEnabled: true,
      strokeColor: '#0F172A',
      strokeWidth: 6,
      shadowEnabled: true,
      shadowColor: '#000000',
      shadowBlur: 8,
      bgEnabled: false
    }
  },
  {
    id: 'sub:clean_patch',
    name: '遮盖改字推荐',
    patch: {
      fontSize: 46,
      fontBold: true,
      textColor: '#FFFFFF',
      strokeEnabled: true,
      strokeColor: '#000000',
      strokeWidth: 6,
      shadowEnabled: true,
      shadowColor: '#000000',
      shadowBlur: 6,
      bgEnabled: false,
      coverStyle: 'blur',
      coverIntensity: 20,
      coverOpacity: 0.98
    }
  }
];

export function isSubtitleCueModified(cue: SubtitleCue): boolean {
  if (!cue || cue.originalText === undefined || cue.originalText === null) return true;
  return String(cue.text ?? '').trim() !== String(cue.originalText ?? '').trim();
}

export function sortSubtitleCues(cues: ReadonlyArray<SubtitleCue>): SubtitleCue[] {
  return [...cues].sort((a, b) => {
    const sa = Number.isFinite(a?.start) ? a.start : 0;
    const sb = Number.isFinite(b?.start) ? b.start : 0;
    if (sa !== sb) return sa - sb;
    const ea = Number.isFinite(a?.end) ? a.end : 0;
    const eb = Number.isFinite(b?.end) ? b.end : 0;
    return ea - eb;
  });
}

export function createSubtitleCue(params: {
  start: number;
  end?: number;
  maxDuration?: number;
  text?: string;
  translation?: string;
  originalText?: string;
  enabled?: boolean;
  coverOriginal?: boolean;
  coverBox?: SubtitleCoverBox | null;
}): SubtitleCue {
  const maxDur = Math.max(0.5, params.maxDuration ?? 3600);
  const s = Math.max(0, Math.min(maxDur - 0.15, Number(params.start) || 0));
  const rawEnd = params.end !== undefined ? Number(params.end) : s + 2.2;
  const e = Math.max(s + 0.15, Math.min(maxDur, Number.isFinite(rawEnd) ? rawEnd : s + 2.2));
  return {
    id: makeID(),
    start: Number(s.toFixed(3)),
    end: Number(e.toFixed(3)),
    text: params.text ?? (params.coverOriginal ? '在这里输入替换字幕' : '请输入字幕内容'),
    translation: params.translation ?? '',
    ...(params.originalText !== undefined ? { originalText: params.originalText } : {}),
    enabled: params.enabled !== undefined ? Boolean(params.enabled) : true,
    coverOriginal: Boolean(params.coverOriginal),
    ...(params.coverBox ? { coverBox: structuredClone(params.coverBox) } : {})
  };
}

export function applySubtitleWorkModeToCues(
  cues: ReadonlyArray<SubtitleCue>,
  mode: SubtitleWorkMode
): SubtitleCue[] {
  return cues.map((cue) => {
    if (mode === 'addAll') {
      return {
        ...cue,
        enabled: true,
        coverOriginal: false
      };
    }
    // patchSelected mode: keep only already-modified or manually created cues active, with coverOriginal on
    const keepEnabled = isSubtitleCueModified(cue);
    return {
      ...cue,
      enabled: keepEnabled,
      coverOriginal: true
    };
  });
}

export function splitSubtitleCueAt(
  cue: SubtitleCue,
  splitTime: number,
  minPieceSeconds = 0.15
): { didSplit: boolean; left?: SubtitleCue; right?: SubtitleCue } {
  if (
    !Number.isFinite(splitTime) ||
    !Number.isFinite(cue.start) ||
    !Number.isFinite(cue.end) ||
    !(splitTime > cue.start + minPieceSeconds && splitTime < cue.end - minPieceSeconds)
  ) {
    return { didSplit: false };
  }
  const t = Number(splitTime.toFixed(3));
  const ratio = (t - cue.start) / Math.max(0.05, cue.end - cue.start);

  // Grapheme-safe subtitle splitting so Emoji & surrogate pairs are never severed (BUG-003)
  const splitStringSmart = (raw: string): [string, string] => {
    const clean = raw.trim();
    const clusters = splitGraphemes(clean);
    if (clusters.length <= 2) return [clean, clean];
    const targetIdx = Math.max(1, Math.min(clusters.length - 1, Math.round(clusters.length * ratio)));
    let best = -1;
    let bestDist = Infinity;
    for (let i = 1; i < clusters.length - 1; i++) {
      const ch = clusters[i];
      if (/^[，。！？、；：,.!?;:\s]$/.test(ch)) {
        const d = Math.abs(i - targetIdx);
        if (d < bestDist && d <= Math.max(4, Math.floor(clusters.length * 0.3))) {
          bestDist = d;
          best = i;
        }
      }
    }
    const cut = best >= 0 ? best + 1 : targetIdx;
    const leftText = clusters.slice(0, cut).join('').trim();
    const rightText = clusters.slice(cut).join('').trim();
    if (!leftText || !rightText) return [clean, clean];
    return [leftText, rightText];
  };

  const [leftText, rightText] = splitStringSmart(cue.text);
  const [leftTrans, rightTrans] = cue.translation?.trim()
    ? splitStringSmart(cue.translation)
    : ['', ''];
  const [leftOrig, rightOrig] =
    cue.originalText !== undefined
      ? cue.originalText.trim() === cue.text.trim()
        ? [leftText, rightText]
        : splitStringSmart(cue.originalText)
      : [undefined, undefined];

  let leftTranslations: Record<string, string> | undefined;
  let rightTranslations: Record<string, string> | undefined;
  if (cue.translations && Object.keys(cue.translations).length > 0) {
    leftTranslations = {};
    rightTranslations = {};
    for (const [lang, val] of Object.entries(cue.translations)) {
      if (val && val.trim()) {
        const [lt, rt] = splitStringSmart(val);
        leftTranslations[lang] = lt;
        rightTranslations[lang] = rt;
      }
    }
  }

  const left: SubtitleCue = {
    ...cue,
    end: t,
    text: leftText,
    translation: leftTrans,
    ...(leftTranslations ? { translations: leftTranslations } : {}),
    ...(leftOrig !== undefined ? { originalText: leftOrig } : {})
  };
  const right: SubtitleCue = {
    ...cue,
    id: makeID(),
    start: t,
    text: rightText,
    translation: rightTrans,
    ...(rightTranslations ? { translations: rightTranslations } : {}),
    ...(rightOrig !== undefined ? { originalText: rightOrig } : {}),
    ...(cue.coverBox ? { coverBox: structuredClone(cue.coverBox) } : {})
  };
  return { didSplit: true, left, right };
}

export function resolveSubtitleCoverBox(
  cue: Pick<SubtitleCue, 'coverBox'>,
  config: EffectsSubtitleConfig
): SubtitleCoverBox {
  if (cue.coverBox) {
    return {
      x: Math.max(5, Math.min(95, cue.coverBox.x)),
      y: Math.max(5, Math.min(96, cue.coverBox.y)),
      width: Math.max(10, Math.min(100, cue.coverBox.width)),
      height: Math.max(3, Math.min(45, cue.coverBox.height))
    };
  }
  return {
    x: config.coverX,
    y: config.coverY,
    width: config.coverWidth,
    height: config.coverHeight
  };
}

export function resolveSubtitleCoverPixelRect(
  box: SubtitleCoverBox,
  canvasW: number,
  canvasH: number
): { x: number; y: number; width: number; height: number } {
  const rawW = Math.round((Math.max(8, Math.min(100, box.width)) / 100) * canvasW);
  const rawH = Math.round((Math.max(3, Math.min(50, box.height)) / 100) * canvasH);
  const w = Math.max(4, Math.min(canvasW, Math.floor(rawW / 2) * 2));
  const h = Math.max(4, Math.min(canvasH, Math.floor(rawH / 2) * 2));
  const cx = (Math.max(0, Math.min(100, box.x)) / 100) * canvasW;
  const cy = (Math.max(0, Math.min(100, box.y)) / 100) * canvasH;
  const x = Math.max(0, Math.min(canvasW - w, Math.round(cx - w / 2)));
  const y = Math.max(0, Math.min(canvasH - h, Math.round(cy - h / 2)));
  return { x, y, width: w, height: h };
}

export function resolveCueDisplayLines(
  cue: Pick<SubtitleCue, 'text' | 'translation'>,
  displayMode: SubtitleDisplayMode
): { primary: string; secondary: string } {
  const orig = (cue.text ?? '').trim();
  const trans = (cue.translation ?? '').trim();
  if (displayMode === 'translation') {
    return { primary: trans || orig, secondary: '' };
  }
  if (displayMode === 'bilingual') {
    return { primary: orig || trans, secondary: orig && trans ? trans : '' };
  }
  return { primary: orig, secondary: '' };
}

interface SubtitleCueIndex {
  sorted: SubtitleCue[];
  maxDuration: number;
}

const subtitleCueIndexCache = new WeakMap<ReadonlyArray<SubtitleCue>, SubtitleCueIndex>();

function getSubtitleCueIndex(cues: ReadonlyArray<SubtitleCue>): SubtitleCueIndex {
  const cached = subtitleCueIndexCache.get(cues);
  if (cached) return cached;
  let maxDuration = 0;
  const enabledCues: SubtitleCue[] = [];
  for (let i = 0; i < cues.length; i += 1) {
    const c = cues[i];
    if (!c.enabled) continue;
    enabledCues.push(c);
    const dur = c.end - c.start;
    if (dur > maxDuration) maxDuration = dur;
  }
  // JS Array.prototype.sort is stable (ES2019+), preserving original order for equal start times
  enabledCues.sort((a, b) => a.start - b.start);
  const entry: SubtitleCueIndex = { sorted: enabledCues, maxDuration: Math.max(0, maxDuration) };
  subtitleCueIndexCache.set(cues, entry);
  return entry;
}

export function getActiveSubtitleCueAtTime(
  cues: ReadonlyArray<SubtitleCue> | null | undefined,
  config: EffectsSubtitleConfig | null | undefined,
  t: number
): SubtitleCue | null {
  if (!config?.enabled || !cues || cues.length === 0) return null;
  if (cues.length <= 24) {
    let matched: SubtitleCue | null = null;
    for (const cue of cues) {
      if (!cue.enabled) continue;
      if (t >= cue.start - 0.001 && t <= cue.end + 0.001) {
        if (!matched || cue.start >= matched.start) {
          matched = cue;
        }
      }
    }
    return matched;
  }
  // O(log N) binary search for large subtitle tracks (e.g. 1,000+ cues - BUG-049)
  const { sorted, maxDuration } = getSubtitleCueIndex(cues);
  if (sorted.length === 0) return null;
  let lo = 0;
  let hi = sorted.length - 1;
  let rightMost = -1;
  const limit = t + 0.001;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid].start <= limit) {
      rightMost = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (rightMost < 0) return null;
  const minPossibleStart = t - maxDuration - 0.002;
  for (let i = rightMost; i >= 0; i -= 1) {
    const cue = sorted[i];
    if (cue.start < minPossibleStart) break;
    if (t >= cue.start - 0.001 && t <= cue.end + 0.001) {
      return cue;
    }
  }
  return null;
}

/**
 * Remaps Montage Clip[] + Source.segments onto the concatenated montage timeline
 * so sending from 混剪台 → 特效台 automatically carries accurate subtitles & translations!
 */
export function remapMontageDialoguesToSubtitleCues(
  clips: ReadonlyArray<Clip>,
  sources: ReadonlyArray<Source>,
  translationTarget?: string,
  workMode: SubtitleWorkMode = 'addAll'
): SubtitleCue[] {
  const srcMap = new Map(sources.map((s) => [s.id, s]));
  const targetCode = (translationTarget ?? '').trim();
  const out: SubtitleCue[] = [];
  let cursor = 0;

  for (const clip of clips) {
    const clipStart = Math.max(0, Number(clip.pick.start) || 0);
    const clipEnd = Math.max(clipStart, Number(clip.pick.end) || clipStart);
    const clipDur = clipEnd - clipStart;
    if (clipDur < 0.05) continue;

    const src = srcMap.get(clip.source);
    if (src && Array.isArray(src.segments) && src.segments.length > 0) {
      for (const seg of src.segments) {
        const text = (seg.text ?? '').trim();
        if (!text) continue;
        if (!Number.isFinite(seg.start) || !Number.isFinite(seg.end)) continue;
        const ovStart = Math.max(clipStart, seg.start);
        const ovEnd = Math.min(clipEnd, seg.end);
        if (!(ovEnd - ovStart >= 0.12)) continue;

        const mappedStart = Number((cursor + (ovStart - clipStart)).toFixed(3));
        const mappedEnd = Number((cursor + (ovEnd - clipStart)).toFixed(3));
        const trans = targetCode ? (seg.translations?.[targetCode] ?? '').trim() : '';
        const allTrans =
          seg.translations && Object.keys(seg.translations).length > 0
            ? { ...seg.translations }
            : undefined;

        out.push({
          id: makeID(),
          start: mappedStart,
          end: mappedEnd,
          text,
          translation: trans,
          ...(allTrans ? { translations: allTrans } : {}),
          originalText: text,
          enabled: workMode !== 'patchSelected',
          coverOriginal: workMode === 'patchSelected'
        });
      }
    }
    cursor += clipDur;
  }

  return sortSubtitleCues(out);
}

/**
 * Remaps raw video ASR Dialogue[] onto an EffectsVideoItem's edited / sped-up timeline segments.
 */
export function remapRawDialoguesToEffectsTimeline(
  dialogues: ReadonlyArray<Dialogue>,
  video: Pick<EffectsVideoItem, 'duration' | 'segments'>,
  workMode: SubtitleWorkMode = 'addAll',
  translationTarget?: string
): SubtitleCue[] {
  const segments = getEffectiveVideoSegments(video);
  const targetCode = (translationTarget ?? '').trim();
  const out: SubtitleCue[] = [];
  let tlCursor = 0;

  for (const seg of segments) {
    const rate = normalizePlaybackRate(seg.playbackRate);
    const effLen = segmentEffectiveDuration(seg);
    for (const d of dialogues) {
      const text = (d.text ?? '').trim();
      if (!text) continue;
      if (!Number.isFinite(d.start) || !Number.isFinite(d.end)) continue;
      const ovStart = Math.max(seg.start, d.start);
      const ovEnd = Math.min(seg.end, d.end);
      if (!(ovEnd - ovStart >= 0.08)) continue;

      const mappedStart = Number((tlCursor + (ovStart - seg.start) / rate).toFixed(3));
      const mappedEnd = Number((tlCursor + (ovEnd - seg.start) / rate).toFixed(3));
      if (!(mappedEnd - mappedStart >= 0.1)) continue;

      const trans = targetCode ? (d.translations?.[targetCode] ?? '').trim() : '';
      const allTrans =
        d.translations && Object.keys(d.translations).length > 0
          ? { ...d.translations }
          : undefined;
      out.push({
        id: makeID(),
        start: mappedStart,
        end: mappedEnd,
        text,
        translation: trans,
        ...(allTrans ? { translations: allTrans } : {}),
        originalText: text,
        enabled: workMode !== 'patchSelected',
        coverOriginal: workMode === 'patchSelected'
      });
    }
    tlCursor += effLen;
  }

  return sortSubtitleCues(out);
}

// ============================================================================
// SRT Parser & Formatter
// ============================================================================

export function formatSRTTimestamp(rawSeconds: number): string {
  const msTotal = Math.max(0, Math.round((Number.isFinite(rawSeconds) ? rawSeconds : 0) * 1000));
  const hours = Math.floor(msTotal / 3_600_000);
  const mins = Math.floor((msTotal % 3_600_000) / 60_000);
  const secs = Math.floor((msTotal % 60_000) / 1000);
  const ms = msTotal % 1000;
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

export function parseSRTTimestamp(raw: string): number | null {
  const m = raw
    .trim()
    .match(/^(?:(\d{1,2}):)?(\d{1,2}):(\d{1,2})(?:[,.](\d+))?$/);
  if (!m) return null;
  const h = m[1] ? Number.parseInt(m[1], 10) : 0;
  const min = Number.parseInt(m[2], 10);
  const sec = Number.parseInt(m[3], 10);
  const msStr = (m[4] ?? '0').slice(0, 3).padEnd(3, '0');
  const ms = Number.parseInt(msStr, 10);
  if (![h, min, sec, ms].every(Number.isFinite)) return null;
  return Number((h * 3600 + min * 60 + sec + ms / 1000).toFixed(3));
}

/**
 * Auto-decodes raw text bytes supporting UTF-16 LE/BE (BOM or NUL-pattern sniff),
 * UTF-8 (with or without BOM), and legacy Chinese GBK/GB18030 SRT files (BUG-011).
 */
export function decodeSubtitleBufferAuto(bytes: Uint8Array): string {
  if (!bytes || bytes.length === 0) return '';
  // 1. UTF-8 BOM (EF BB BF)
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3));
  }
  // 2. UTF-16 LE BOM (FF FE)
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  // 3. UTF-16 BE BOM (FE FF)
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }
  // 4. BOM-less UTF-16 heuristic (many alternating NUL bytes in first 256 bytes)
  const sampleLen = Math.min(bytes.length, 256);
  let evenZero = 0;
  let oddZero = 0;
  for (let i = 0; i < sampleLen; i += 1) {
    if (bytes[i] === 0) {
      if (i % 2 === 0) evenZero += 1;
      else oddZero += 1;
    }
  }
  if (oddZero > sampleLen * 0.2 && evenZero < oddZero * 0.25) {
    try {
      return new TextDecoder('utf-16le').decode(bytes);
    } catch {
      // fall through
    }
  }
  if (evenZero > sampleLen * 0.2 && oddZero < evenZero * 0.25) {
    try {
      return new TextDecoder('utf-16be').decode(bytes);
    } catch {
      // fall through
    }
  }
  // 5. Strict UTF-8 validation; if invalid byte sequences appear, fall back to GB18030/GBK
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    for (const enc of ['gb18030', 'gbk']) {
      try {
        return new TextDecoder(enc).decode(bytes);
      } catch {
        // try next encoding
      }
    }
    return new TextDecoder('utf-8').decode(bytes);
  }
}

function tryParseSRTTimeLine(line: string): { start: number; end: number } | null {
  if (!line.includes('-->')) return null;
  const timeParts = line.split('-->');
  if (timeParts.length < 2) return null;
  const start = parseSRTTimestamp(timeParts[0]);
  const end = parseSRTTimestamp(timeParts[1].trim().split(/\s+/)[0]);
  if (start == null || end == null || !(end > start + 0.04)) return null;
  return { start, end };
}

export function parseSRTToSubtitleCues(
  srtText: string,
  workMode: SubtitleWorkMode = 'addAll',
  options?: { splitSecondLineAsTranslation?: boolean }
): SubtitleCue[] {
  const clean = srtText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const rawLines = clean.split('\n');
  const cues: SubtitleCue[] = [];

  // Line-oriented tolerant SRT parser: detects every timestamp line even when blank separators are omitted (BUG-011)
  interface PendingCue {
    start: number;
    end: number;
    lines: string[];
  }
  const pending: PendingCue[] = [];
  let current: PendingCue | null = null;

  for (let i = 0; i < rawLines.length; i += 1) {
    const trimmed = rawLines[i].trim();
    if (!trimmed) {
      if (current) {
        pending.push(current);
        current = null;
      }
      continue;
    }
    const parsedTime = tryParseSRTTimeLine(trimmed);
    if (parsedTime) {
      // If a previous cue was still open (no blank line between entries), strip trailing numeric index line from it
      if (current) {
        if (current.lines.length > 0 && /^\d{1,6}$/.test(current.lines[current.lines.length - 1])) {
          current.lines.pop();
        }
        pending.push(current);
      }
      current = { start: parsedTime.start, end: parsedTime.end, lines: [] };
      continue;
    }
    if (current) {
      current.lines.push(trimmed);
    }
  }
  if (current) {
    pending.push(current);
  }

  for (const item of pending) {
    const textLines = item.lines
      .map((l) =>
        l
          .replace(/<\/?(?:[a-z][a-z0-9]*)(?:\s[^>]*)?>/gi, '')
          .replace(/\{\\[^}]*\}/g, '')
          .trim()
      )
      .filter(Boolean);
    if (textLines.length === 0) continue;

    let primaryText = textLines.join('\n');
    let translation = '';
    if (options?.splitSecondLineAsTranslation && textLines.length >= 2) {
      primaryText = textLines[0];
      translation = textLines.slice(1).join('\n');
    }

    cues.push({
      id: makeID(),
      start: item.start,
      end: item.end,
      text: primaryText,
      translation,
      originalText: primaryText,
      enabled: workMode !== 'patchSelected',
      coverOriginal: workMode === 'patchSelected'
    });
  }

  return sortSubtitleCues(cues);
}

export function formatSubtitleCuesToSRT(
  cues: ReadonlyArray<SubtitleCue>,
  displayMode: SubtitleDisplayMode = 'original',
  onlyEnabled = true
): string {
  const sorted = sortSubtitleCues(cues)
    .map((c) => ({
      ...c,
      start: Math.max(0, Number.isFinite(c.start) ? c.start : 0),
      end: Math.max(0, Number.isFinite(c.end) ? c.end : 0)
    }))
    .filter((c) => (!onlyEnabled || c.enabled) && c.end > c.start + 0.04);
  const blocks: string[] = [];
  let seq = 1;

  for (const cue of sorted) {
    const { primary, secondary } = resolveCueDisplayLines(cue, displayMode);
    if (!primary && !secondary) continue;
    const sanitizeBody = (s: string) => s.replace(/\r\n?/g, '\n').replace(/\n[ \t]*\n+/g, '\n').trim();
    const pClean = sanitizeBody(primary);
    const sClean = sanitizeBody(secondary);
    const body = sClean ? `${pClean}\n${sClean}` : pClean;
    if (!body) continue;
    blocks.push(
      `${seq++}\n${formatSRTTimestamp(cue.start)} --> ${formatSRTTimestamp(cue.end)}\n${body}`
    );
  }
  return blocks.join('\n\n') + (blocks.length > 0 ? '\n' : '');
}

// ============================================================================
// FFmpeg ffconcat Timeline Planner for O(1) Subtitle Burn-In
// ============================================================================

export interface SubtitleConcatSegment {
  kind: 'empty' | 'cue';
  cue?: SubtitleCue;
  start: number;
  end: number;
  duration: number;
}

export function buildSubtitleConcatTimeline(
  cues: ReadonlyArray<SubtitleCue>,
  config: EffectsSubtitleConfig,
  totalDuration: number
): SubtitleConcatSegment[] {
  const total = Math.max(0.05, Number.isFinite(Number(totalDuration)) ? Number(totalDuration) : 0.05);
  const totalMs = Math.max(50, Math.round(total * 1000));
  const active = sortSubtitleCues(cues)
    .filter((c) => {
      if (!c.enabled) return false;
      const lines = resolveCueDisplayLines(c, config.displayMode);
      return Boolean(lines.primary || lines.secondary);
    })
    .map((c) => ({
      cue: c,
      startMs: Math.max(0, Math.min(totalMs, Math.round((Number.isFinite(c.start) ? c.start : 0) * 1000))),
      endMs: Math.max(0, Math.min(totalMs, Math.round((Number.isFinite(c.end) ? c.end : 0) * 1000)))
    }))
    .filter((entry) => entry.endMs - entry.startMs >= 20);

  if (active.length === 0) return [];

  // Resolve any minor overlaps deterministically so intervals are strictly non-overlapping
  const normalized: Array<{ cue: SubtitleCue; startMs: number; endMs: number }> = [];
  for (let i = 0; i < active.length; i++) {
    const cur = active[i];
    const nextStartMs = i + 1 < active.length ? active[i + 1].startMs : totalMs;
    const clippedEndMs = Math.min(cur.endMs, Math.max(cur.startMs, nextStartMs));
    if (clippedEndMs - cur.startMs >= 20) {
      normalized.push({ cue: cur.cue, startMs: cur.startMs, endMs: clippedEndMs });
    }
  }

  if (normalized.length === 0) return [];

  const timeline: SubtitleConcatSegment[] = [];
  let emittedMs = 0;
  for (const item of normalized) {
    const gapMs = item.startMs - emittedMs;
    if (gapMs >= 15) {
      timeline.push({
        kind: 'empty',
        start: Number((emittedMs / 1000).toFixed(3)),
        end: Number((item.startMs / 1000).toFixed(3)),
        duration: Number((gapMs / 1000).toFixed(3))
      });
      emittedMs = item.startMs;
    } else if (gapMs > 0 && timeline.length > 0) {
      // Absorb tiny (<15ms) gap into the previous segment so cumulative ffconcat timestamps never drift
      const prev = timeline[timeline.length - 1];
      const newPrevDurMs = Math.round(prev.duration * 1000) + gapMs;
      prev.end = Number((item.startMs / 1000).toFixed(3));
      prev.duration = Number((newPrevDurMs / 1000).toFixed(3));
      emittedMs = item.startMs;
    }

    const segStartMs = emittedMs;
    const segEndMs = Math.min(totalMs, Math.max(segStartMs + 20, item.endMs));
    const segDurMs = segEndMs - segStartMs;
    if (segDurMs < 20) continue;

    timeline.push({
      kind: 'cue',
      cue: item.cue,
      start: Number((segStartMs / 1000).toFixed(3)),
      end: Number((segEndMs / 1000).toFixed(3)),
      duration: Number((segDurMs / 1000).toFixed(3))
    });
    emittedMs = segEndMs;
  }

  const tailMs = totalMs - emittedMs;
  if (tailMs >= 15) {
    timeline.push({
      kind: 'empty',
      start: Number((emittedMs / 1000).toFixed(3)),
      end: Number((totalMs / 1000).toFixed(3)),
      duration: Number((tailMs / 1000).toFixed(3))
    });
  } else if (tailMs > 0 && timeline.length > 0) {
    const prev = timeline[timeline.length - 1];
    const newPrevDurMs = Math.round(prev.duration * 1000) + tailMs;
    prev.end = Number((totalMs / 1000).toFixed(3));
    prev.duration = Number((newPrevDurMs / 1000).toFixed(3));
  }

  return timeline;
}

// ============================================================================
// Shared Canvas2D Subtitle Renderer (Preview Stage + Offline Export PNG Bridge)
// ============================================================================

export function drawSubtitleCueOnCanvas(
  ctx: EffectsV2Canvas2DLike,
  canvasW: number,
  canvasH: number,
  cue: SubtitleCue,
  config: EffectsSubtitleConfig,
  options?: {
    availableFonts?: ReadonlyArray<Pick<EffectsFontItem, 'id' | 'cssFamily'>>;
  }
): {
  textBounds: { x: number; y: number; width: number; height: number } | null;
} {
  const { primary, secondary } = resolveCueDisplayLines(cue, config.displayMode);
  if (!primary && !secondary) {
    return { textBounds: null };
  }

  const scaleRatio = canvasW / 1080;
  const maxBoxW = Math.max(60, Math.round((Math.max(24, Math.min(98, config.width)) / 100) * canvasW));
  const centerX = (Math.max(5, Math.min(95, config.x)) / 100) * canvasW;
  const yPct = cue.yOverride != null ? Math.max(5, Math.min(96, cue.yOverride)) : config.y;
  const centerY = (Math.max(5, Math.min(96, yPct)) / 100) * canvasH;

  const { cssStack } = resolveTextFontStack(
    { fontId: config.fontId ?? null },
    options?.availableFonts
  );
  const fontStyle = config.fontItalic ? 'italic' : 'normal';
  const fontWeight = config.fontBold ? 800 : 500;
  const primaryFontSize = Math.max(12, Math.round(config.fontSize * scaleRatio));
  const secondaryFontSize = Math.max(
    10,
    Math.round(primaryFontSize * Math.max(0.55, Math.min(1.1, config.secondaryScale)))
  );
  const letterSpacingPx = config.letterSpacing * scaleRatio;
  const secondaryLetterSpacingPx = letterSpacingPx * 0.75;
  const lineHeightMult = Math.max(1.0, Math.min(2.2, config.lineHeight));

  const primaryFontCSS = `${fontStyle} ${fontWeight} ${primaryFontSize}px ${cssStack}`;
  const secondaryFontCSS = `${fontStyle} ${Math.max(500, fontWeight - 100)} ${secondaryFontSize}px ${cssStack}`;

  const pillPadX = Math.max(10, Math.round(primaryFontSize * 0.45));
  const pillPadY = Math.max(6, Math.round(primaryFontSize * 0.26));
  const maxWrapW = Math.max(48, maxBoxW - pillPadX * 2);

  ctx.save();

  ctx.font = primaryFontCSS;
  const primaryLines = primary ? wrapTextLines(ctx, primary, maxWrapW, letterSpacingPx) : [];
  const primaryLineH = Math.max(primaryFontSize, Math.round(primaryFontSize * lineHeightMult));

  ctx.font = secondaryFontCSS;
  const secondaryLines = secondary
    ? wrapTextLines(ctx, secondary, maxWrapW, secondaryLetterSpacingPx)
    : [];
  const secondaryLineH = Math.max(secondaryFontSize, Math.round(secondaryFontSize * lineHeightMult));

  const gapBetweenGroups =
    primaryLines.length > 0 && secondaryLines.length > 0
      ? Math.max(4, Math.round(primaryFontSize * 0.16))
      : 0;

  let maxLineW = 0;
  ctx.font = primaryFontCSS;
  for (const line of primaryLines) {
    maxLineW = Math.max(maxLineW, measureTextWidthWithSpacing(ctx, line, letterSpacingPx));
  }
  ctx.font = secondaryFontCSS;
  for (const line of secondaryLines) {
    maxLineW = Math.max(maxLineW, measureTextWidthWithSpacing(ctx, line, secondaryLetterSpacingPx));
  }
  maxLineW = Math.max(maxLineW, primaryFontSize * 1.4);

  const totalTextH =
    primaryLines.length * primaryLineH + gapBetweenGroups + secondaryLines.length * secondaryLineH;
  const bgW = config.bgFitText
    ? Math.min(canvasW - 12, Math.round(maxLineW + pillPadX * 2))
    : maxBoxW;
  const bgH = Math.round(totalTextH + pillPadY * 2);

  const align = config.textAlign ?? 'center';
  const boxLeft = Math.round(centerX - maxBoxW / 2);
  const bgX =
    align === 'left'
      ? boxLeft
      : align === 'right'
        ? boxLeft + maxBoxW - bgW
        : Math.round(centerX - bgW / 2);
  const bgY = Math.round(centerY - bgH / 2);

  const anchorX =
    align === 'left'
      ? bgX + pillPadX
      : align === 'right'
        ? bgX + bgW - pillPadX
        : bgX + bgW / 2;

  ctx.globalAlpha = 1;

  // 1. Optional Background Pill
  const bgAlpha = Math.max(0, Math.min(1, config.bgAlpha));
  if (config.bgEnabled && bgAlpha > 0.01) {
    const radius = Math.max(0, Math.min(48, config.bgRadius)) * scaleRatio;
    drawRoundedRectPath(ctx, bgX, bgY, bgW, bgH, radius);
    const [r, g, b] = parseHexToRGB(config.bgColor, [0, 0, 0]);
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${bgAlpha})`;
    ctx.fill();
  }

  // 2. Stroke & Shadow Setup
  const strokeWidthPx = config.strokeEnabled
    ? Math.max(0, Math.min(24, config.strokeWidth)) * scaleRatio
    : 0;
  const hasStroke = Boolean(config.strokeEnabled && strokeWidthPx > 0.25 && ctx.strokeText);
  const shadowBlurPx = config.shadowEnabled
    ? Math.max(0, Math.round(config.shadowBlur * scaleRatio))
    : 0;
  const [sr, sg, sb] = parseHexToRGB(config.shadowColor, [0, 0, 0]);
  const shadowColorStr = config.shadowEnabled ? `rgba(${sr}, ${sg}, ${sb}, 0.82)` : 'transparent';
  const shadowOffY = config.shadowEnabled ? Math.max(1, Math.round(shadowBlurPx * 0.28)) : 0;

  ctx.textBaseline = 'middle';
  ctx.textAlign = align;

  const drawTextGroup = (
    lines: string[],
    fontCSS: string,
    fillColor: string,
    lineH: number,
    startY: number,
    spacingPx: number,
    strokeScale: number
  ) => {
    if (lines.length === 0) return;
    ctx.font = fontCSS;
    if (hasStroke) {
      ctx.strokeStyle = config.strokeColor || '#000000';
      ctx.lineWidth = strokeWidthPx * 2 * strokeScale;
      if ('lineJoin' in ctx) ctx.lineJoin = 'round';
      if ('miterLimit' in ctx) ctx.miterLimit = 2;
      ctx.shadowColor = shadowColorStr;
      ctx.shadowBlur = shadowBlurPx;
      ctx.shadowOffsetY = shadowOffY;
      for (let i = 0; i < lines.length; i++) {
        renderLineWithSpacing(
          ctx,
          'stroke',
          lines[i],
          anchorX,
          startY + i * lineH,
          align,
          spacingPx
        );
      }
    }
    ctx.fillStyle = fillColor;
    if (hasStroke) {
      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
    } else {
      ctx.shadowColor = shadowColorStr;
      ctx.shadowBlur = shadowBlurPx;
      ctx.shadowOffsetY = shadowOffY;
    }
    for (let i = 0; i < lines.length; i++) {
      renderLineWithSpacing(
        ctx,
        'fill',
        lines[i],
        anchorX,
        startY + i * lineH,
        align,
        spacingPx
      );
    }
  };

  let curY = bgY + pillPadY;
  if (primaryLines.length > 0) {
    drawTextGroup(
      primaryLines,
      primaryFontCSS,
      config.textColor || '#FFFFFF',
      primaryLineH,
      curY + primaryLineH / 2,
      letterSpacingPx,
      1.0
    );
    curY += primaryLines.length * primaryLineH + gapBetweenGroups;
  }

  if (secondaryLines.length > 0) {
    drawTextGroup(
      secondaryLines,
      secondaryFontCSS,
      config.secondaryColor || '#FFE047',
      secondaryLineH,
      curY + secondaryLineH / 2,
      secondaryLetterSpacingPx,
      0.82
    );
  }

  ctx.restore();

  return {
    textBounds: { x: bgX, y: bgY, width: bgW, height: bgH }
  };
}
