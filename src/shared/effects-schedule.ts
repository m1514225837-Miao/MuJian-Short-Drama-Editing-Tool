import type {
  EffectsBatchPairingStrategy,
  EffectsEvent,
  EffectsOverlayVideoItem,
  EffectsRegionPreset,
  EffectsRhythmPreset,
  EffectsTemplateConfig,
  EffectsVideoItem,
  EffectsVideoOverlaySettings,
  EffectsWalletBadgeStyle
} from './types';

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

export interface RegionPresetSpec {
  id: EffectsRegionPreset;
  shortTag: string;
  currencySymbol: string;
  symbolPrefix: boolean;
  decimalPlaces: number;
  decimalSeparator: string;
  thousandsSeparator: string;
  walletStyle: EffectsWalletBadgeStyle;
  defaultSenderAppName: string;
  defaultStartingBalance: number;
  defaultRewardStep: number;
  defaultWatchText: string;
  defaultRewardTitle: string;
  defaultWithdrawButtonText: string;
  defaultArrivalTemplate: string;
  defaultArrivalSubtitle: string;
  defaultNotificationTimeLabel: string;
}

export const REGION_PRESET_SPECS: Record<EffectsRegionPreset, RegionPresetSpec> = {
  '美区 · PayPal ($)': {
    id: '美区 · PayPal ($)',
    shortTag: '美区PayPal',
    currencySymbol: '$',
    symbolPrefix: true,
    decimalPlaces: 2,
    decimalSeparator: '.',
    thousandsSeparator: ',',
    walletStyle: 'PayPal',
    defaultSenderAppName: 'DramaCash',
    defaultStartingBalance: 18.5,
    defaultRewardStep: 8.5,
    defaultWatchText: 'Watch & Earn',
    defaultRewardTitle: 'Drama Reward Unlocked!',
    defaultWithdrawButtonText: 'Withdraw',
    defaultArrivalTemplate: '{app} sent {amount} to your PayPal',
    defaultArrivalSubtitle: 'Instant Payout Verified',
    defaultNotificationTimeLabel: 'now'
  },
  '美区 · Cash App ($)': {
    id: '美区 · Cash App ($)',
    shortTag: '美区CashApp',
    currencySymbol: '$',
    symbolPrefix: true,
    decimalPlaces: 2,
    decimalSeparator: '.',
    thousandsSeparator: ',',
    walletStyle: 'Cash App',
    defaultSenderAppName: 'ReelReward',
    defaultStartingBalance: 24.0,
    defaultRewardStep: 10.0,
    defaultWatchText: 'Watch & Earn',
    defaultRewardTitle: 'Drama Reward Unlocked!',
    defaultWithdrawButtonText: 'Cash Out',
    defaultArrivalTemplate: 'You received {amount} from {app}',
    defaultArrivalSubtitle: 'Direct Deposit Completed',
    defaultNotificationTimeLabel: 'now'
  },
  '巴西 · PIX (R$)': {
    id: '巴西 · PIX (R$)',
    shortTag: '巴西PIX',
    currencySymbol: 'R$ ',
    symbolPrefix: true,
    decimalPlaces: 2,
    decimalSeparator: ',',
    thousandsSeparator: '.',
    walletStyle: 'PIX',
    defaultSenderAppName: 'NovelaCash',
    defaultStartingBalance: 48.0,
    defaultRewardStep: 25.0,
    defaultWatchText: 'Assistir e Ganhar',
    defaultRewardTitle: 'Recompensa Recebida!',
    defaultWithdrawButtonText: 'Sacar',
    defaultArrivalTemplate: 'Pix recebido de {app}: {amount}',
    defaultArrivalSubtitle: 'Transferência instantânea concluída',
    defaultNotificationTimeLabel: 'agora'
  },
  '印尼 · DANA (Rp)': {
    id: '印尼 · DANA (Rp)',
    shortTag: '印尼DANA',
    currencySymbol: 'Rp ',
    symbolPrefix: true,
    decimalPlaces: 0,
    decimalSeparator: ',',
    thousandsSeparator: '.',
    walletStyle: 'DANA',
    defaultSenderAppName: 'DramaCuan',
    defaultStartingBalance: 85000,
    defaultRewardStep: 50000,
    defaultWatchText: 'Nonton Dapat Saldo',
    defaultRewardTitle: 'Hadiah Nonton Cair!',
    defaultWithdrawButtonText: 'Tarik',
    defaultArrivalTemplate: 'Saldo {amount} masuk dari {app}',
    defaultArrivalSubtitle: 'Berhasil masuk ke akun DANA',
    defaultNotificationTimeLabel: 'baru saja'
  },
  '欧洲 · PayPal (€)': {
    id: '欧洲 · PayPal (€)',
    shortTag: '欧洲PayPal',
    currencySymbol: '€',
    symbolPrefix: true,
    decimalPlaces: 2,
    decimalSeparator: ',',
    thousandsSeparator: '.',
    walletStyle: 'PayPal',
    defaultSenderAppName: 'EuroDrama',
    defaultStartingBalance: 16.0,
    defaultRewardStep: 7.5,
    defaultWatchText: 'Watch & Collect',
    defaultRewardTitle: 'Bonus Credited!',
    defaultWithdrawButtonText: 'Withdraw',
    defaultArrivalTemplate: '{app} sent {amount} to your PayPal',
    defaultArrivalSubtitle: 'Instant Payout Verified',
    defaultNotificationTimeLabel: 'now'
  },
  '拉美西语 · Mercado Pago ($)': {
    id: '拉美西语 · Mercado Pago ($)',
    shortTag: '拉美Mercado',
    currencySymbol: '$',
    symbolPrefix: true,
    decimalPlaces: 2,
    decimalSeparator: '.',
    thousandsSeparator: ',',
    walletStyle: 'Mercado Pago',
    defaultSenderAppName: 'DramaPremio',
    defaultStartingBalance: 120.0,
    defaultRewardStep: 60.0,
    defaultWatchText: 'Mira y Gana',
    defaultRewardTitle: '¡Premio Desbloqueado!',
    defaultWithdrawButtonText: 'Retirar',
    defaultArrivalTemplate: 'Recibiste {amount} de {app}',
    defaultArrivalSubtitle: 'Acreditado en tu cuenta',
    defaultNotificationTimeLabel: 'ahora'
  },
  '中文 · 微信零钱 (¥)': {
    id: '中文 · 微信零钱 (¥)',
    shortTag: '中文微信',
    currencySymbol: '¥',
    symbolPrefix: true,
    decimalPlaces: 2,
    decimalSeparator: '.',
    thousandsSeparator: ',',
    walletStyle: '微信零钱',
    defaultSenderAppName: '短剧福利中心',
    defaultStartingBalance: 28.8,
    defaultRewardStep: 18.8,
    defaultWatchText: '看剧领现金',
    defaultRewardTitle: '恭喜获得看剧红包',
    defaultWithdrawButtonText: '提现',
    defaultArrivalTemplate: '{app} 向你转账 {amount}',
    defaultArrivalSubtitle: '已存入微信零钱 · 实时到账',
    defaultNotificationTimeLabel: '刚刚'
  },
  '中文 · 支付宝 (¥)': {
    id: '中文 · 支付宝 (¥)',
    shortTag: '中文支付宝',
    currencySymbol: '¥',
    symbolPrefix: true,
    decimalPlaces: 2,
    decimalSeparator: '.',
    thousandsSeparator: ',',
    walletStyle: '支付宝',
    defaultSenderAppName: '剧场现金宝',
    defaultStartingBalance: 32.5,
    defaultRewardStep: 20.0,
    defaultWatchText: '看剧领福利',
    defaultRewardTitle: '剧场奖励已发放',
    defaultWithdrawButtonText: '提现',
    defaultArrivalTemplate: '{app} 已转入支付宝 {amount}',
    defaultArrivalSubtitle: '余额已更新 · 极速到账',
    defaultNotificationTimeLabel: '刚刚'
  }
};

export function defaultEffectsTemplateConfig(): EffectsTemplateConfig {
  const us = REGION_PRESET_SPECS['美区 · PayPal ($)'];
  return {
    regionPreset: us.id,
    currencySymbol: us.currencySymbol,
    symbolPrefix: us.symbolPrefix,
    decimalPlaces: us.decimalPlaces,
    decimalSeparator: us.decimalSeparator,
    thousandsSeparator: us.thousandsSeparator,
    walletStyle: us.walletStyle,
    walletDisplayName: us.walletStyle,
    senderAppName: us.defaultSenderAppName,
    customIconPath: '',
    watchText: us.defaultWatchText,
    rewardTitle: us.defaultRewardTitle,
    withdrawButtonText: us.defaultWithdrawButtonText,
    arrivalTemplate: us.defaultArrivalTemplate,
    arrivalSubtitle: us.defaultArrivalSubtitle,
    notificationTimeLabel: us.defaultNotificationTimeLabel,
    layoutStyle: '轻量避让风',
    toggles: {
      watchProgress: true,
      balanceBar: true,
      rewardPopup: true,
      coinParticles: true,
      withdrawAction: true,
      arrivalBanner: true
    },
    overlayScale: 1.0,
    topSafeInsetRatio: 0.055,
    rhythmPreset: '标准每 8s',
    customIntervalSeconds: 7.0,
    openingHookIn3Seconds: true,
    startingBalance: us.defaultStartingBalance,
    rewardStepAmount: us.defaultRewardStep,
    withdrawEveryNRewards: 1,
    soundPack: '清脆金币收银风',
    customSFXPaths: {},
    originalVolume: 1.0,
    sfxVolume: 0.85,
    smartDucking: true,
    duckingFloorRatio: 0.68,
    aspectFit: '模糊填充',
    resolution: '1080×1920 高清竖屏'
  };
}

export function defaultEffectsOverlaySettings(): EffectsVideoOverlaySettings {
  return {
    startTimeSeconds: 0.0,
    playbackMode: '单次播放（播完消失）',
    blendMode: '透明通道直叠',
    chromaSimilarity: 0.3,
    chromaBlend: 0.1,
    lumaThreshold: 0.06,
    verticalAlign: '居中对齐',
    scale: 1.0,
    offsetXRatio: 0.0,
    offsetYRatio: 0.0,
    opacity: 1.0,
    overlayVolume: 1.0,
    muteOverlayAudio: false,
    originalVolume: 1.0,
    smartDucking: true,
    duckingFloorRatio: 0.7,
    batchStrategy: '一对一轮流配对'
  };
}

export function getEffectiveIntervalSeconds(config: EffectsTemplateConfig): number {
  const map: Record<EffectsRhythmPreset, number> = {
    '高频每 5s': 5.0,
    '标准每 8s': 8.0,
    '舒缓每 12s': 12.0,
    自定义间隔: config.customIntervalSeconds
  };
  const raw = map[config.rhythmPreset];
  const finite = Number.isFinite(raw) ? raw : 8.0;
  return Math.max(2.8, Math.min(45.0, finite));
}

export function roundNiceAmount(raw: number, decimals: number): number {
  const safeRaw = Number.isFinite(raw) ? raw : 0.01;
  const positive = Math.max(0.01, safeRaw);
  if (decimals === 0) {
    const step = positive >= 10000 ? 1000.0 : positive >= 100 ? 10.0 : 1.0;
    return Math.max(step, Math.round(positive / step) * step);
  }
  const step = positive >= 20 ? 0.5 : 0.1;
  return Math.max(0.1, Math.round(positive / step) * step);
}

export function applyRegionDefaults(
  config: EffectsTemplateConfig,
  preset: EffectsRegionPreset,
  updateAppName = true,
  updateAmounts = true
): EffectsTemplateConfig {
  const spec = REGION_PRESET_SPECS[preset] ?? REGION_PRESET_SPECS['美区 · PayPal ($)'];
  const next: EffectsTemplateConfig = {
    ...config,
    regionPreset: spec.id,
    currencySymbol: spec.currencySymbol,
    symbolPrefix: spec.symbolPrefix,
    decimalPlaces: spec.decimalPlaces,
    decimalSeparator: spec.decimalSeparator,
    thousandsSeparator: spec.thousandsSeparator,
    walletStyle: spec.walletStyle,
    walletDisplayName: spec.walletStyle,
    watchText: spec.defaultWatchText,
    rewardTitle: spec.defaultRewardTitle,
    withdrawButtonText: spec.defaultWithdrawButtonText,
    arrivalTemplate: spec.defaultArrivalTemplate,
    arrivalSubtitle: spec.defaultArrivalSubtitle,
    notificationTimeLabel: spec.defaultNotificationTimeLabel
  };
  if (updateAppName) next.senderAppName = spec.defaultSenderAppName;
  if (updateAmounts) {
    next.startingBalance = spec.defaultStartingBalance;
    next.rewardStepAmount = spec.defaultRewardStep;
  }
  return next;
}

export function adaptConfigToRegion(
  config: EffectsTemplateConfig,
  target: EffectsRegionPreset,
  convertAmounts: boolean
): EffectsTemplateConfig {
  const oldSpec =
    REGION_PRESET_SPECS[config.regionPreset] ?? REGION_PRESET_SPECS['美区 · PayPal ($)'];
  const targetSpec = REGION_PRESET_SPECS[target] ?? REGION_PRESET_SPECS['美区 · PayPal ($)'];
  const oldReward = Math.max(0.01, oldSpec.defaultRewardStep);
  const trimmedApp = (config.senderAppName ?? '').trim();
  const shouldUpdateApp = !trimmedApp || trimmedApp === oldSpec.defaultSenderAppName;
  const next = applyRegionDefaults(config, targetSpec.id, shouldUpdateApp, false);
  if (convertAmounts) {
    const ratio = targetSpec.defaultRewardStep / oldReward;
    const baseStart = Number.isFinite(config.startingBalance)
      ? config.startingBalance
      : oldSpec.defaultStartingBalance;
    const baseStep = Number.isFinite(config.rewardStepAmount)
      ? config.rewardStepAmount
      : oldSpec.defaultRewardStep;
    next.startingBalance = roundNiceAmount(baseStart * ratio, targetSpec.decimalPlaces);
    next.rewardStepAmount = roundNiceAmount(baseStep * ratio, targetSpec.decimalPlaces);
  }
  return next;
}

export function formatEffectsCurrency(config: EffectsTemplateConfig, amount: number): string {
  const safeAmount = Number.isFinite(amount) ? amount : 0;
  const clamped = Math.max(0, safeAmount);
  const rawPlaces = Number.isFinite(config.decimalPlaces) ? Math.floor(config.decimalPlaces) : 2;
  const places = Math.max(0, Math.min(2, rawPlaces));
  const factor = Math.pow(10, places);

  // Avoid scientific-notation strings ("1e+22" -> "1e,+22.00") for huge finite floats (QA-P2-18)
  let digits: string;
  let fracPart = 0;
  if (clamped > 9_007_199_254_740) {
    digits = BigInt(Math.trunc(clamped)).toString();
    fracPart = 0;
  } else {
    const scaledInt = Math.round(clamped * factor);
    const intPart = Math.floor(scaledInt / factor);
    fracPart = scaledInt % factor;
    digits = String(intPart);
  }
  let grouped = '';
  for (let i = 0; i < digits.length; i++) {
    const revIdx = digits.length - i;
    if (i > 0 && revIdx % 3 === 0) {
      grouped += config.thousandsSeparator;
    }
    grouped += digits[i];
  }
  const numberBody =
    places > 0
      ? `${grouped}${config.decimalSeparator}${String(fracPart).padStart(places, '0')}`
      : grouped;

  return config.symbolPrefix ? `${config.currencySymbol}${numberBody}` : `${numberBody}${config.currencySymbol}`;
}

export function formattedArrivalMessage(config: EffectsTemplateConfig, amount: number): string {
  const spec =
    REGION_PRESET_SPECS[config.regionPreset] ?? REGION_PRESET_SPECS['美区 · PayPal ($)'];
  const app = (config.senderAppName ?? '').trim() || spec.defaultSenderAppName;
  return (config.arrivalTemplate ?? spec.defaultArrivalTemplate)
    .replaceAll('{amount}', formatEffectsCurrency(config, amount))
    .replaceAll('{app}', app);
}

export const EffectsScheduleEngine = {
  generateEvents(duration: number, config: EffectsTemplateConfig): EffectsEvent[] {
    const safeDuration = Number.isFinite(duration) ? Math.max(0.5, duration) : 0.5;
    if (safeDuration < 1.5) return [];

    const interval = getEffectiveIntervalSeconds(config);
    const rawStep = Number.isFinite(config.rewardStepAmount) ? config.rewardStepAmount : 0.01;
    const baseReward = Math.max(0.01, rawStep);
    const multipliers = [1.0, 1.2, 0.9, 1.4, 1.1];
    const rawCycle = Number.isFinite(config.withdrawEveryNRewards)
      ? Math.round(config.withdrawEveryNRewards)
      : 1;
    const withdrawCycle = Math.max(1, Math.min(3, rawCycle));
    const decimals = Number.isFinite(config.decimalPlaces)
      ? Math.max(0, Math.min(2, Math.floor(config.decimalPlaces)))
      : 2;

    const firstRewardTime = config.openingHookIn3Seconds
      ? safeDuration < 3.6
        ? Math.min(0.65, safeDuration * 0.22)
        : 0.85
      : Math.min(Math.max(1.8, interval * 0.45), Math.max(1.0, safeDuration - 1.6));

    const endMargin = safeDuration < 4.5 ? 0.55 : 1.35;
    const rawEvents: EffectsEvent[] = [];
    let cursor = firstRewardTime;
    let rewardCount = 0;
    let accruedSinceWithdraw = 0;

    while (cursor <= safeDuration - endMargin || rewardCount === 0) {
      if (cursor > safeDuration - 0.55 && rewardCount > 0) break;

      const mult = multipliers[rewardCount % multipliers.length];
      const stepAmount = roundNiceAmount(baseReward * mult, decimals);
      const rewardTime = Math.round(cursor * 20) / 20;

      rawEvents.push({
        id: makeUUID(),
        timestamp: rewardTime,
        kind: '领奖飞币',
        amount: stepAmount,
        balanceBefore: 0,
        balanceAfter: 0,
        enabled: true
      });
      accruedSinceWithdraw += stepAmount;
      rewardCount += 1;

      if (rewardCount % withdrawCycle === 0) {
        const offset = safeDuration < 4.5 ? 0.95 : 1.35;
        const cashoutTime = cursor + offset;
        if (cashoutTime <= safeDuration - 0.65) {
          const cashoutAmount = roundNiceAmount(accruedSinceWithdraw * 0.78, decimals);
          rawEvents.push({
            id: makeUUID(),
            timestamp: Math.round(cashoutTime * 20) / 20,
            kind: '提现到账',
            amount: cashoutAmount,
            balanceBefore: 0,
            balanceAfter: 0,
            enabled: true
          });
          accruedSinceWithdraw = 0;
        }
      }

      cursor += interval;
      if (rewardCount >= 40) break;
    }

    return this.recomputeBalances(rawEvents, config.startingBalance, safeDuration);
  },

  recomputeBalances(
    events: EffectsEvent[],
    startingBalance: number,
    maxDuration: number
  ): EffectsEvent[] {
    const safeMaxDur = Number.isFinite(maxDuration) ? Math.max(0, maxDuration) : 0;
    const prepared = events.map((ev) => {
      const rawT = Number.isFinite(ev.timestamp) ? ev.timestamp : 0;
      const clampedT =
        safeMaxDur > 0.3
          ? Math.max(0.05, Math.min(safeMaxDur - 0.2, rawT))
          : Math.max(0, Math.min(safeMaxDur, rawT));
      const tick = Math.round(clampedT * 20);
      return { ev, tick, quantizedT: tick / 20 };
    });

    prepared.sort((a, b) => {
      if (a.tick !== b.tick) return a.tick - b.tick;
      if (a.ev.kind === b.ev.kind) return a.ev.id.localeCompare(b.ev.id);
      return a.ev.kind === '领奖飞币' ? -1 : 1;
    });

    let running = Number.isFinite(startingBalance) ? Math.max(0, startingBalance) : 0;
    return prepared.map(({ ev, quantizedT }) => {
      const rawAmount = Number.isFinite(ev.amount) ? ev.amount : 0;
      const updated: EffectsEvent = {
        ...ev,
        timestamp: quantizedT,
        balanceBefore: running
      };
      if (!ev.enabled) {
        updated.balanceAfter = running;
      } else if (ev.kind === '领奖飞币') {
        const gain = Math.max(0.01, rawAmount);
        updated.amount = gain;
        running += gain;
        updated.balanceAfter = running;
      } else {
        const actual = Math.min(running, Math.max(0, rawAmount));
        updated.amount = actual;
        running = Math.max(0, running - actual);
        updated.balanceAfter = running;
      }
      return updated;
    });
  }
};

export function getOverlayEffectiveTrim(ov: EffectsOverlayVideoItem): {
  trimStart: number;
  trimEnd: number;
  effectiveDuration: number;
} {
  const dur = Number.isFinite(ov.duration) ? Math.max(0.1, ov.duration) : 0.1;
  const rawStart = Number.isFinite(ov.trimStart) ? ov.trimStart : 0;
  const trimStart = Math.max(0, Math.min(Math.max(0, dur - 0.1), rawStart));
  const rawEnd = ov.trimEnd != null && Number.isFinite(ov.trimEnd) ? ov.trimEnd : dur;
  const trimEnd = Math.max(Math.min(dur, trimStart + 0.1), Math.min(dur, rawEnd));
  return {
    trimStart,
    trimEnd,
    effectiveDuration: Math.max(0.1, trimEnd - trimStart)
  };
}

export function activeOverlayPlacements(
  settings: EffectsVideoOverlaySettings,
  clipDuration: number,
  baseDuration: number
): Array<{ timelineStart: number; duration: number }> {
  const safeBase = Number.isFinite(baseDuration) ? Math.max(0.1, baseDuration) : 0.1;
  const safeClip = Number.isFinite(clipDuration) ? Math.max(0.1, clipDuration) : 0.1;
  const start = Number.isFinite(settings.startTimeSeconds)
    ? Math.max(0, settings.startTimeSeconds)
    : 0;
  if (start >= safeBase - 0.04) return [];

  if (settings.playbackMode === '单次播放（播完消失）') {
    const dur = Math.min(safeClip, safeBase - start);
    return dur >= 0.04 ? [{ timelineStart: start, duration: dur }] : [];
  }

  const out: Array<{ timelineStart: number; duration: number }> = [];
  let cursor = start;
  while (cursor < safeBase - 0.04 && out.length < 200) {
    const dur = Math.min(safeClip, safeBase - cursor);
    if (dur < 0.04) break;
    out.push({ timelineStart: cursor, duration: dur });
    cursor += safeClip;
  }
  return out;
}

export function overlayLayoutRect(
  settings: EffectsVideoOverlaySettings,
  overlayWidth: number,
  overlayHeight: number,
  canvasWidth: number,
  canvasHeight: number
): { x: number; y: number; width: number; height: number } {
  const safeW = Number.isFinite(overlayWidth) ? Math.max(2, overlayWidth) : 2;
  const safeH = Number.isFinite(overlayHeight) ? Math.max(2, overlayHeight) : 2;
  const safeCW = Number.isFinite(canvasWidth) ? Math.max(2, canvasWidth) : 1080;
  const safeCH = Number.isFinite(canvasHeight) ? Math.max(2, canvasHeight) : 1920;
  const clampedScale = Math.max(0.3, Math.min(2.0, Number.isFinite(settings.scale) ? settings.scale : 1));
  const clampedX = Math.max(
    -0.5,
    Math.min(0.5, Number.isFinite(settings.offsetXRatio) ? settings.offsetXRatio : 0)
  );
  const clampedY = Math.max(
    -0.5,
    Math.min(0.5, Number.isFinite(settings.offsetYRatio) ? settings.offsetYRatio : 0)
  );

  const baseScale = Math.min(safeCW / safeW, safeCH / safeH);
  const finalScale = baseScale * clampedScale;
  const drawW = Math.max(2, safeW * finalScale);
  const drawH = Math.max(2, safeH * finalScale);

  const baseX = (safeCW - drawW) * 0.5;
  let baseY = (safeCH - drawH) * 0.5;
  if (settings.verticalAlign === '贴顶对齐') baseY = 0;
  else if (settings.verticalAlign === '贴底对齐') baseY = safeCH - drawH;

  return {
    x: baseX + clampedX * safeCW,
    y: baseY + clampedY * safeCH,
    width: drawW,
    height: drawH
  };
}

class SplitMix64 {
  private state: bigint;
  constructor(seed: bigint) {
    this.state = seed & 0xffffffffffffffffn;
  }
  nextU64(): bigint {
    this.state = (this.state + 0x9e3779b97f4a7c15n) & 0xffffffffffffffffn;
    let z = this.state;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & 0xffffffffffffffffn;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & 0xffffffffffffffffn;
    return (z ^ (z >> 31n)) & 0xffffffffffffffffn;
  }
  nextIndex(upperBound: number): number {
    if (upperBound <= 1) return 0;
    return Number(this.nextU64() % BigInt(upperBound));
  }
}

export function parseSeedToBigInt(
  raw: string | number | bigint | null | undefined,
  fallback = 42n
): bigint {
  if (typeof raw === 'bigint') return raw;
  if (typeof raw === 'number') return Number.isFinite(raw) ? BigInt(Math.trunc(raw)) : fallback;
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return fallback;
  if (/^-?\d+$/.test(trimmed)) {
    try {
      return BigInt(trimmed);
    } catch {
      // fall through to hash
    }
  }
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < trimmed.length; i++) {
    hash ^= BigInt(trimmed.charCodeAt(i));
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash;
}

export const EffectsBatchPairPlanner = {
  pair(params: {
    baseItems: EffectsVideoItem[];
    overlayItems: EffectsOverlayVideoItem[];
    strategy: EffectsBatchPairingStrategy;
    seed?: bigint;
  }): Array<{ base: EffectsVideoItem; overlay: EffectsOverlayVideoItem }> {
    const { baseItems, overlayItems, strategy } = params;
    if (baseItems.length === 0 || overlayItems.length === 0) return [];

    if (strategy === '一对一轮流配对') {
      return baseItems.map((base, idx) => ({
        base,
        overlay: overlayItems[idx % overlayItems.length]
      }));
    }

    if (strategy === '随机一对一配对') {
      const rng = new SplitMix64(params.seed ?? 42n);
      let bucket: EffectsOverlayVideoItem[] = [];
      const out: Array<{ base: EffectsVideoItem; overlay: EffectsOverlayVideoItem }> = [];
      for (const base of baseItems) {
        if (bucket.length === 0) {
          bucket = [...overlayItems];
          for (let i = bucket.length - 1; i > 0; i--) {
            const j = rng.nextIndex(i + 1);
            [bucket[i], bucket[j]] = [bucket[j], bucket[i]];
          }
        }
        const overlay = bucket.shift()!;
        out.push({ base, overlay });
      }
      return out;
    }

    // Hard safety cap against unbounded Cartesian OOM (e.g. 1000 x 1000 = 1,000,000 pairs - CHAOS-09)
    const MAX_CROSS_PAIRS = 5000;
    const cross: Array<{ base: EffectsVideoItem; overlay: EffectsOverlayVideoItem }> = [];
    for (const base of baseItems) {
      for (const overlay of overlayItems) {
        cross.push({ base, overlay });
        if (cross.length >= MAX_CROSS_PAIRS) return cross;
      }
    }
    return cross;
  }
};
