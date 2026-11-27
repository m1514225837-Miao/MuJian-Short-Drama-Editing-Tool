import type {
  EffectsLayer,
  EffectsRegionPreset,
  EffectsRegionFissionOptions,
  EffectsSubtitleConfig,
  EffectsVideoItem,
  EffectsWalletBadgeStyle,
  LocalMediaFile,
  SubtitleCue
} from './types';
import { EFFECTS_REGION_PRESETS } from './types';

export interface V2RegionSpec {
  id: EffectsRegionPreset;
  shortTag: string;
  folderTag: string;
  /** Matching region tag in Media Library (`投放地区` group) */
  regionMediaTag: string;
  /** Optional fallback region tags if primary regionMediaTag has no matches */
  fallbackRegionMediaTags?: string[];
  /** Target language code matching Montage `Dialogue.translations[langCode]` */
  langCode: string;
  langLabel: string;
  walletStyle: EffectsWalletBadgeStyle;
  currencySymbol: string;
  symbolPrefix: boolean;
  decimalPlaces: number;
  decimalSeparator: string;
  thousandsSeparator: string;
  /** Approximate exchange rate relative to 1 USD (used for natural marketing FX conversion) */
  usdRate: number;
  defaultAppName: string;
  defaultAmountUSD: number;
  defaultSubText: string;
  defaultTimeLabel: string;
  defaultDisclaimer: string;
}

export const V2_REGION_SPECS: Record<EffectsRegionPreset, V2RegionSpec> = {
  '美区 · PayPal ($)': {
    id: '美区 · PayPal ($)',
    shortTag: 'US-PayPal',
    folderTag: '美区PayPal',
    regionMediaTag: '美区',
    langCode: 'en',
    langLabel: '英语',
    walletStyle: 'PayPal',
    currencySymbol: '$',
    symbolPrefix: true,
    decimalPlaces: 2,
    decimalSeparator: '.',
    thousandsSeparator: ',',
    usdRate: 1.0,
    defaultAppName: 'PayPal',
    defaultAmountUSD: 85,
    defaultSubText: 'Instant payout received in your PayPal balance',
    defaultTimeLabel: 'now',
    defaultDisclaimer: 'For entertainment only · Rewards subject to in-app rules'
  },
  '美区 · Cash App ($)': {
    id: '美区 · Cash App ($)',
    shortTag: 'US-CashApp',
    folderTag: '美区CashApp',
    regionMediaTag: '美区',
    langCode: 'en',
    langLabel: '英语',
    walletStyle: 'Cash App',
    currencySymbol: '$',
    symbolPrefix: true,
    decimalPlaces: 2,
    decimalSeparator: '.',
    thousandsSeparator: ',',
    usdRate: 1.0,
    defaultAppName: 'Cash App',
    defaultAmountUSD: 90,
    defaultSubText: 'Direct deposit completed to your Cash Card',
    defaultTimeLabel: 'now',
    defaultDisclaimer: 'For entertainment only · Rewards subject to in-app rules'
  },
  '巴西 · PIX (R$)': {
    id: '巴西 · PIX (R$)',
    shortTag: 'BR-PIX',
    folderTag: '巴西PIX',
    regionMediaTag: '巴西',
    langCode: 'pt',
    langLabel: '葡萄牙语',
    walletStyle: 'PIX',
    currencySymbol: 'R$ ',
    symbolPrefix: true,
    decimalPlaces: 2,
    decimalSeparator: ',',
    thousandsSeparator: '.',
    usdRate: 5.2,
    defaultAppName: 'PIX',
    defaultAmountUSD: 85,
    defaultSubText: 'Transferência PIX recebida na sua conta',
    defaultTimeLabel: 'agora',
    defaultDisclaimer: 'Apenas entretenimento · Recompensas sujeitas às regras'
  },
  '印尼 · DANA (Rp)': {
    id: '印尼 · DANA (Rp)',
    shortTag: 'ID-DANA',
    folderTag: '印尼DANA',
    regionMediaTag: '印尼',
    langCode: 'id',
    langLabel: '印尼语',
    walletStyle: 'DANA',
    currencySymbol: 'Rp ',
    symbolPrefix: true,
    decimalPlaces: 0,
    decimalSeparator: ',',
    thousandsSeparator: '.',
    usdRate: 15800,
    defaultAppName: 'DANA',
    defaultAmountUSD: 85,
    defaultSubText: 'Saldo berhasil masuk ke akun DANA kamu',
    defaultTimeLabel: 'baru saja',
    defaultDisclaimer: 'Hanya hiburan · Hadiah sesuai ketentuan aplikasi'
  },
  '欧洲 · PayPal (€)': {
    id: '欧洲 · PayPal (€)',
    shortTag: 'EU-PayPal',
    folderTag: '欧洲PayPal',
    regionMediaTag: '欧洲',
    langCode: 'en',
    langLabel: '英语',
    walletStyle: 'PayPal',
    currencySymbol: '€',
    symbolPrefix: true,
    decimalPlaces: 2,
    decimalSeparator: ',',
    thousandsSeparator: '.',
    usdRate: 0.92,
    defaultAppName: 'PayPal',
    defaultAmountUSD: 85,
    defaultSubText: 'Instant payout received in your PayPal balance',
    defaultTimeLabel: 'now',
    defaultDisclaimer: 'For entertainment only · Rewards subject to in-app rules'
  },
  '拉美西语 · Mercado Pago ($)': {
    id: '拉美西语 · Mercado Pago ($)',
    shortTag: 'LATAM-MP',
    folderTag: '拉美Mercado',
    regionMediaTag: '拉美',
    fallbackRegionMediaTags: ['美区'],
    langCode: 'es',
    langLabel: '西班牙语',
    walletStyle: 'Mercado Pago',
    currencySymbol: '$',
    symbolPrefix: true,
    decimalPlaces: 2,
    decimalSeparator: '.',
    thousandsSeparator: ',',
    usdRate: 18.0,
    defaultAppName: 'Mercado Pago',
    defaultAmountUSD: 85,
    defaultSubText: 'Dinero acreditado al instante en tu cuenta',
    defaultTimeLabel: 'ahora',
    defaultDisclaimer: 'Solo entretenimiento · Premios sujetos a reglas'
  },
  '中文 · 微信零钱 (¥)': {
    id: '中文 · 微信零钱 (¥)',
    shortTag: 'CN-WeChat',
    folderTag: '中文微信',
    regionMediaTag: '中文',
    langCode: 'zh',
    langLabel: '中文',
    walletStyle: '微信零钱',
    currencySymbol: '¥',
    symbolPrefix: true,
    decimalPlaces: 2,
    decimalSeparator: '.',
    thousandsSeparator: ',',
    usdRate: 7.2,
    defaultAppName: '微信零钱',
    defaultAmountUSD: 85,
    defaultSubText: '已存入微信零钱 · 实时到账',
    defaultTimeLabel: '刚刚',
    defaultDisclaimer: '仅供娱乐展示 · 实际奖励以应用内规则为准'
  },
  '中文 · 支付宝 (¥)': {
    id: '中文 · 支付宝 (¥)',
    shortTag: 'CN-Alipay',
    folderTag: '中文支付宝',
    regionMediaTag: '中文',
    langCode: 'zh',
    langLabel: '中文',
    walletStyle: '支付宝',
    currencySymbol: '¥',
    symbolPrefix: true,
    decimalPlaces: 2,
    decimalSeparator: '.',
    thousandsSeparator: ',',
    usdRate: 7.2,
    defaultAppName: '支付宝',
    defaultAmountUSD: 85,
    defaultSubText: '已转入支付宝余额 · 极速到账',
    defaultTimeLabel: '刚刚',
    defaultDisclaimer: '仅供娱乐展示 · 实际奖励以应用内规则为准'
  }
};

export const V2_OVERSEAS_QUICK_REGIONS: EffectsRegionPreset[] = [
  '美区 · PayPal ($)',
  '巴西 · PIX (R$)',
  '印尼 · DANA (Rp)',
  '拉美西语 · Mercado Pago ($)'
];

export const ALL_V2_REGIONS: EffectsRegionPreset[] = [...EFFECTS_REGION_PRESETS];

function niceMarketingRound(value: number, spec: V2RegionSpec): number {
  if (!Number.isFinite(value) || value <= 0) return spec.defaultAmountUSD * spec.usdRate;
  if (spec.decimalPlaces === 0) {
    // e.g. IDR: round to clean 5,000 or 10,000 increments
    const step = value >= 500_000 ? 10_000 : value >= 50_000 ? 5_000 : 1_000;
    return Math.max(step, Math.round(value / step) * step);
  }
  if (value >= 100) {
    return Math.round(value / 5) * 5;
  }
  return Math.round(value * 2) / 2;
}

export function formatRegionAmount(amount: number, spec: V2RegionSpec, withPlusPrefix = true): string {
  const safe = Math.max(0, Number.isFinite(amount) ? amount : 0);
  const fixed = safe.toFixed(spec.decimalPlaces);
  const [intRaw, decRaw] = fixed.split('.');
  const grouped = intRaw.replace(/\B(?=(\d{3})+(?!\d))/g, spec.thousandsSeparator);
  const numStr =
    spec.decimalPlaces > 0 && decRaw != null
      ? `${grouped}${spec.decimalSeparator}${decRaw}`
      : grouped;
  const formatted = spec.symbolPrefix
    ? `${spec.currencySymbol}${numStr}`
    : `${numStr}${spec.currencySymbol}`;
  return withPlusPrefix ? `+${formatted}` : formatted;
}

/**
 * Parses an existing banner amount string (e.g. "+$85.00", "R$ 450,00", "Rp 1.350.000", "¥68.8")
 * into an approximate USD value and prefix metadata for clean cross-region conversion.
 */
export function parseBannerAmountUSD(
  rawText: string | undefined,
  walletHint?: EffectsWalletBadgeStyle
): { usd: number; hadPlus: boolean } | null {
  const raw = (rawText ?? '').trim();
  if (!raw) return null;
  const hadPlus = raw.startsWith('+');

  let detectedRate = 1.0;
  let preferCommaDecimal = false;
  let zeroDecimalCurrency = false;

  // Detect explicit currency symbols FIRST so user-edited amounts are never overridden by stale walletHint
  if (/R\$|\bBRL\b/i.test(raw)) {
    detectedRate = V2_REGION_SPECS['巴西 · PIX (R$)'].usdRate;
    preferCommaDecimal = true;
  } else if (/\bRp\.?\b|Rp\s*\d|\bIDR\b/i.test(raw)) {
    detectedRate = V2_REGION_SPECS['印尼 · DANA (Rp)'].usdRate;
    preferCommaDecimal = true;
    zeroDecimalCurrency = true;
  } else if (/€|\bEUR\b/i.test(raw)) {
    detectedRate = V2_REGION_SPECS['欧洲 · PayPal (€)'].usdRate;
    preferCommaDecimal = true;
  } else if (/[¥￥]|\bCNY\b|\bRMB\b/i.test(raw)) {
    detectedRate = V2_REGION_SPECS['中文 · 微信零钱 (¥)'].usdRate;
  } else if (/US\$|\bUSD\b/i.test(raw)) {
    detectedRate = 1.0;
  } else if (/\$/.test(raw)) {
    // Disambiguate bare '$' only for Mercado Pago (MXN/LATAM peso) vs USD
    detectedRate =
      walletHint === 'Mercado Pago'
        ? V2_REGION_SPECS['拉美西语 · Mercado Pago ($)'].usdRate
        : 1.0;
  } else if (walletHint === 'PIX') {
    detectedRate = V2_REGION_SPECS['巴西 · PIX (R$)'].usdRate;
    preferCommaDecimal = true;
  } else if (walletHint === 'DANA') {
    detectedRate = V2_REGION_SPECS['印尼 · DANA (Rp)'].usdRate;
    preferCommaDecimal = true;
    zeroDecimalCurrency = true;
  } else if (walletHint === '微信零钱' || walletHint === '支付宝') {
    detectedRate = V2_REGION_SPECS['中文 · 微信零钱 (¥)'].usdRate;
  } else if (walletHint === 'Mercado Pago') {
    detectedRate = V2_REGION_SPECS['拉美西语 · Mercado Pago ($)'].usdRate;
  }

  const numMatch = raw.match(/[\d.,]+/);
  if (!numMatch) return null;
  let token = numMatch[0];
  const lastComma = token.lastIndexOf(',');
  const lastDot = token.lastIndexOf('.');

  if (lastComma >= 0 && lastDot >= 0) {
    // Both separators present: whichever appears last is the decimal separator
    if (lastComma > lastDot) {
      token = token.replace(/\./g, '').replace(',', '.');
    } else {
      token = token.replace(/,/g, '');
    }
  } else if (lastComma >= 0) {
    const commaCount = (token.match(/,/g) ?? []).length;
    const isThousandsPattern = /^\d{1,3}(,\d{3})+$/.test(token);
    if (commaCount >= 2 || (isThousandsPattern && (zeroDecimalCurrency || !preferCommaDecimal))) {
      token = token.replace(/,/g, '');
    } else if (preferCommaDecimal) {
      token = token.replace(',', '.');
    } else {
      token = token.replace(/,/g, '');
    }
  } else if (lastDot >= 0) {
    const dotCount = (token.match(/\./g) ?? []).length;
    if (dotCount >= 2 || (preferCommaDecimal && /^\d{1,3}(\.\d{3})+$/.test(token))) {
      token = token.replace(/\./g, '');
    }
  }

  const val = Number.parseFloat(token);
  if (!Number.isFinite(val) || val <= 0) return null;
  return { usd: val / detectedRate, hadPlus };
}

export function convertBannerAmountToRegion(
  rawAmountText: string | undefined,
  targetRegion: EffectsRegionPreset,
  sourceWalletHint?: EffectsWalletBadgeStyle
): string {
  const spec = V2_REGION_SPECS[targetRegion] ?? V2_REGION_SPECS['美区 · PayPal ($)'];
  const parsed = parseBannerAmountUSD(rawAmountText, sourceWalletHint);
  const usd = parsed?.usd ?? spec.defaultAmountUSD;
  const hadPlus = parsed ? parsed.hadPlus : true;
  const converted = niceMarketingRound(usd * spec.usdRate, spec);
  return formatRegionAmount(converted, spec, hadPlus);
}

const KNOWN_BANNER_APP_NAMES = new Set<string>(
  Object.values(V2_REGION_SPECS).flatMap((s) => [
    s.defaultAppName.toLowerCase(),
    s.walletStyle.toLowerCase(),
    `${s.walletStyle.toLowerCase()} 到账通知`,
    'paypal 到账通知',
    'dramacash',
    'reelreward',
    'novelacash',
    'dramacuan',
    'eurodrama',
    'dramapremio',
    '短剧福利中心',
    '剧场现金宝',
    '银行通知',
    '银行到账通知'
  ])
);

function isAutoLocalizableBannerAppName(rawAppName: string | undefined): boolean {
  const clean = (rawAppName ?? '').trim().toLowerCase();
  if (!clean) return true;
  if (KNOWN_BANNER_APP_NAMES.has(clean)) return true;
  // Also match generic wallet notification titles like "PayPal 到账通知", "Cash App Payout", "PIX 通知"
  const hasKnownWallet =
    clean.includes('paypal') ||
    clean.includes('cash app') ||
    clean.includes('pix') ||
    clean.includes('dana') ||
    clean.includes('mercado pago') ||
    clean.includes('微信') ||
    clean.includes('支付宝') ||
    clean.includes('银行');
  const hasGenericSuffix =
    clean.includes('到账') ||
    clean.includes('通知') ||
    clean.includes('payout') ||
    clean.includes('wallet') ||
    clean.includes('transfer');
  return hasKnownWallet && hasGenericSuffix;
}

function lookupRegionTranslation(
  translations: Record<string, string> | undefined,
  targetLangCode: string
): string {
  if (!translations) return '';
  const direct = translations[targetLangCode]?.trim();
  if (direct) return direct;
  const targetLower = targetLangCode.toLowerCase();
  for (const [key, val] of Object.entries(translations)) {
    const trimmedVal = (val ?? '').trim();
    if (!trimmedVal) continue;
    const normKey = key.trim().toLowerCase();
    const baseKey = normKey.split(/[-_]/)[0];
    if (normKey === targetLower || baseKey === targetLower) {
      return trimmedVal;
    }
  }
  return '';
}

function looksLikeOriginalMatchesLang(cues: SubtitleCue[], langCode: string): boolean {
  const sample = cues
    .filter((c) => c.enabled && c.text.trim())
    .slice(0, 8)
    .map((c) => c.text.trim())
    .join(' ');
  if (!sample) return false;
  const cjkCount = (sample.match(/[\u4E00-\u9FFF]/g) ?? []).length;
  const latinCount = (sample.match(/[A-Za-z]/g) ?? []).length;
  if (langCode === 'zh') {
    return cjkCount >= Math.max(2, latinCount);
  }
  if (langCode === 'en') {
    return cjkCount === 0 && latinCount >= 6;
  }
  return false;
}

const REGION_SENSITIVE_FUNCTION_TAGS = [
  '银行页面',
  '银行到账',
  '钱包',
  '到账动画'
];

function isDisclaimerLayer(layer: EffectsLayer): boolean {
  if (layer.kind !== 'text') return false;
  const hay = `${layer.name ?? ''} ${layer.text ?? ''}`.toLowerCase();
  return (
    hay.includes('免责') ||
    hay.includes('娱乐') ||
    hay.includes('disclaimer') ||
    hay.includes('entertainment only') ||
    hay.includes('apenas entretenimento') ||
    hay.includes('hanya hiburan') ||
    hay.includes('solo entretenimiento')
  );
}

export interface RegionMediaPoolEntry {
  file: LocalMediaFile;
  tags: string[];
}

export interface RegionLayerAdaptationResult {
  region: EffectsRegionPreset;
  spec: V2RegionSpec;
  layers: EffectsLayer[];
  subtitleConfig: EffectsSubtitleConfig;
  subtitleCues: SubtitleCue[] | undefined;
  /** Media layers that were swapped to region-matched library assets */
  swappedMediaLayers: Array<{ layerID: string; layerName: string; targetFile: LocalMediaFile }>;
  /** Human-readable warnings (e.g. missing region-tagged asset or untranslated subtitles) */
  warnings: string[];
}

/**
 * Pure deterministic adapter that localizes a V2 template's layers + subtitles for one target region:
 * 1. Dynamic arrival banners -> auto-switch wallet badge, localized text, and nice-rounded FX amount
 * 2. Media layers -> intersect functional tag with region tag (`银行页面` ∩ `巴西`) from media library
 * 3. Subtitles -> switch to target region's cached translation (`cue.translations[langCode]`)
 * 4. Disclaimer text layers -> auto-localize disclaimer wording
 */
export function adaptEffectsForRegion(params: {
  layers: EffectsLayer[];
  item: EffectsVideoItem;
  subtitleConfig: EffectsSubtitleConfig;
  targetRegion: EffectsRegionPreset;
  mediaPool: RegionMediaPoolEntry[];
  rotTagByLayerID?: Record<string, string>;
  pairIndex?: number;
  options?: Omit<EffectsRegionFissionOptions, 'regions'>;
}): RegionLayerAdaptationResult {
  const {
    layers,
    item,
    subtitleConfig,
    targetRegion,
    mediaPool,
    rotTagByLayerID = {},
    pairIndex = 0,
    options = {}
  } = params;
  const spec = V2_REGION_SPECS[targetRegion] ?? V2_REGION_SPECS['美区 · PayPal ($)'];
  const convertBanner = options.convertBannerCurrency !== false;
  const matchMedia = options.matchRegionMediaTags !== false;
  const switchSubs = options.switchSubtitleLanguage !== false;
  const localizeDisclaimer = options.localizeDisclaimerText !== false;

  const nextLayers = structuredClone(layers);
  const nextSubCfg: EffectsSubtitleConfig = structuredClone(subtitleConfig);
  const swappedMediaLayers: Array<{ layerID: string; layerName: string; targetFile: LocalMediaFile }> = [];
  const warnings: string[] = [];

  for (const layer of nextLayers) {
    // 1. Dynamic Arrival Banner FX & wallet localization
    if (layer.kind === 'dynamicBanner' && convertBanner) {
      const prevWallet = layer.bannerWalletStyle;
      layer.bannerWalletStyle = spec.walletStyle;
      if (isAutoLocalizableBannerAppName(layer.bannerAppName)) {
        layer.bannerAppName = spec.defaultAppName;
      }
      layer.bannerAmountText = convertBannerAmountToRegion(
        layer.bannerAmountText,
        targetRegion,
        prevWallet
      );
      layer.bannerSubText = spec.defaultSubText;
      layer.bannerTimeLabel = spec.defaultTimeLabel;
      continue;
    }

    // 2. Disclaimer text layer localization
    if (localizeDisclaimer && isDisclaimerLayer(layer)) {
      layer.text = spec.defaultDisclaimer;
      continue;
    }

    // 3. Region-aware media pool intersection (`functionalTag ∩ regionMediaTag`)
    if (layer.kind === 'media' && matchMedia) {
      const explicitTag = (rotTagByLayerID[layer.id] || layer.randomPoolTag || '').trim();
      let functionalTag = explicitTag;
      if (!functionalTag && layer.mediaPath) {
        const curEntry = mediaPool.find((m) => m.file.path === layer.mediaPath);
        functionalTag =
          curEntry?.tags.find((t) => REGION_SENSITIVE_FUNCTION_TAGS.includes(t)) ?? '';
      }
      if (!functionalTag) continue;

      const isRegionSensitive =
        REGION_SENSITIVE_FUNCTION_TAGS.includes(functionalTag) || Boolean(explicitTag);
      if (!isRegionSensitive) continue;

      let regionMatches = mediaPool.filter(
        (m) =>
          (m.file.kind === 'video' || m.file.kind === 'image') &&
          m.tags.includes(functionalTag) &&
          m.tags.includes(spec.regionMediaTag)
      );
      if (regionMatches.length === 0 && spec.fallbackRegionMediaTags?.length) {
        for (const fbTag of spec.fallbackRegionMediaTags) {
          regionMatches = mediaPool.filter(
            (m) =>
              (m.file.kind === 'video' || m.file.kind === 'image') &&
              m.tags.includes(functionalTag) &&
              m.tags.includes(fbTag)
          );
          if (regionMatches.length > 0) break;
        }
      }

      if (regionMatches.length > 0) {
        const chosen = regionMatches[pairIndex % regionMatches.length].file;
        layer.mediaPath = chosen.path;
        layer.name = chosen.fileName.replace(/\.[^.]+$/, '');
        layer.mediaKind = chosen.kind === 'image' ? 'image' : 'video';
        layer.mediaTrimStart = 0;
        layer.mediaTrimEnd = null;
        swappedMediaLayers.push({
          layerID: layer.id,
          layerName: layer.name,
          targetFile: chosen
        });
      } else if (REGION_SENSITIVE_FUNCTION_TAGS.includes(functionalTag)) {
        warnings.push(
          `${spec.shortTag}：图层「${layer.name}」未找到同时带 #${functionalTag} 与 #${spec.regionMediaTag} 标签的素材，已沿用原素材`
        );
      }
    }
  }

  // 4. Multi-language subtitle adaptation
  let nextCues = item.subtitleCues ? structuredClone(item.subtitleCues) : undefined;
  if (switchSubs && nextSubCfg.enabled && nextCues && nextCues.length > 0) {
    let matchedLangCount = 0;
    let enabledCount = 0;
    const matchedValues = new Map<string, string>();
    for (const cue of nextCues) {
      if (!cue.enabled) continue;
      enabledCount += 1;
      const cached = lookupRegionTranslation(cue.translations, spec.langCode);
      if (cached) {
        matchedValues.set(cue.id, cached);
        matchedLangCount += 1;
      }
    }
    if (matchedLangCount > 0) {
      for (const cue of nextCues) {
        if (!cue.enabled) continue;
        const matched = matchedValues.get(cue.id);
        if (matched) {
          cue.translation = matched;
        } else {
          // Avoid mixing stale previous-language translations with the new target language
          cue.translation = '';
        }
      }
      if (nextSubCfg.displayMode === 'original') {
        nextSubCfg.displayMode = 'translation';
      }
      if (matchedLangCount < enabledCount) {
        warnings.push(
          `${spec.shortTag}：${enabledCount - matchedLangCount}/${enabledCount} 句字幕缺少「${spec.langLabel}」译文缓存`
        );
      }
    } else if (enabledCount > 0) {
      if (looksLikeOriginalMatchesLang(nextCues, spec.langCode)) {
        // Target region language matches source original audio language -> show original cleanly
        nextSubCfg.displayMode = 'original';
      } else {
        warnings.push(
          `${spec.shortTag}：视频「${item.name}」尚未缓存「${spec.langLabel} (${spec.langCode})」字幕译文，将沿用当前字幕显示`
        );
      }
    }
  }

  return {
    region: targetRegion,
    spec,
    layers: nextLayers,
    subtitleConfig: nextSubCfg,
    subtitleCues: nextCues,
    swappedMediaLayers,
    warnings
  };
}

export interface RegionFissionDiagnostic {
  region: EffectsRegionPreset;
  spec: V2RegionSpec;
  matchedMediaCount: number;
  warnings: string[];
}

export function diagnoseRegionFissionPlan(params: {
  regions: EffectsRegionPreset[];
  items: EffectsVideoItem[];
  layers: EffectsLayer[];
  subtitleConfig: EffectsSubtitleConfig;
  mediaPool: RegionMediaPoolEntry[];
  rotTagByLayerID?: Record<string, string>;
  options?: Omit<EffectsRegionFissionOptions, 'regions'>;
}): RegionFissionDiagnostic[] {
  const { regions, items, layers, subtitleConfig, mediaPool, rotTagByLayerID, options } = params;
  return regions.map((region) => {
    const spec = V2_REGION_SPECS[region] ?? V2_REGION_SPECS['美区 · PayPal ($)'];
    const allWarnings = new Set<string>();
    let matchedMediaCount = 0;
    const sampleItems = items.slice(0, 12);
    for (let i = 0; i < sampleItems.length; i++) {
      const res = adaptEffectsForRegion({
        layers,
        item: sampleItems[i],
        subtitleConfig,
        targetRegion: region,
        mediaPool,
        rotTagByLayerID,
        pairIndex: i,
        options
      });
      if (i === 0) matchedMediaCount = res.swappedMediaLayers.length;
      for (const w of res.warnings) allWarnings.add(w);
    }
    return {
      region,
      spec,
      matchedMediaCount,
      warnings: Array.from(allWarnings)
    };
  });
}
