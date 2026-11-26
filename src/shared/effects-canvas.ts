import type {
  EffectsEvent,
  EffectsTemplateConfig,
  EffectsWalletBadgeStyle
} from './types';
import {
  formatEffectsCurrency,
  formattedArrivalMessage,
  getEffectiveIntervalSeconds
} from './effects-schedule';

export interface CanvasGradientLike {
  addColorStop(offset: number, color: string): void;
}

export interface TextMetricsLike {
  width: number;
}

export type CanvasImageSourceLike = unknown;

export interface Canvas2DLike {
  save(): void;
  restore(): void;
  beginPath(): void;
  closePath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  arc(x: number, y: number, r: number, startAngle: number, endAngle: number, anticlockwise?: boolean): void;
  ellipse(
    x: number,
    y: number,
    radiusX: number,
    radiusY: number,
    rotation: number,
    startAngle: number,
    endAngle: number,
    anticlockwise?: boolean
  ): void;
  roundRect(x: number, y: number, w: number, h: number, radii: number | number[]): void;
  rect(x: number, y: number, w: number, h: number): void;
  clip(): void;
  fill(): void;
  stroke(): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  translate(x: number, y: number): void;
  rotate(angle: number): void;
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradientLike;
  measureText(text: string): TextMetricsLike;
  fillText(text: string, x: number, y: number): void;
  drawImage(image: never, dx: number, dy: number, dw: number, dh: number): void;
  globalAlpha: number;
  fillStyle: string | CanvasGradientLike | unknown;
  strokeStyle: string | CanvasGradientLike | unknown;
  lineWidth: number;
  lineCap: 'butt' | 'round' | 'square';
  shadowColor: string;
  shadowBlur: number;
  shadowOffsetX: number;
  shadowOffsetY: number;
  font: string;
  textBaseline: 'top' | 'hanging' | 'middle' | 'alphabetic' | 'ideographic' | 'bottom';
  textAlign: 'left' | 'right' | 'center' | 'start' | 'end';
}

interface ParticleSpec {
  isBill: boolean;
  startOffsetX: number;
  startOffsetY: number;
  ctrlOffsetX: number;
  ctrlOffsetY: number;
  delay: number;
  duration: number;
  spinSpeed: number;
  baseScale: number;
}

const ARC_PARTICLES: ParticleSpec[] = [
  { isBill: false, startOffsetX: -0.14, startOffsetY: 0.04, ctrlOffsetX: -0.22, ctrlOffsetY: -0.1, delay: 0.0, duration: 0.72, spinSpeed: 7.5, baseScale: 1.05 },
  { isBill: true, startOffsetX: 0.1, startOffsetY: 0.03, ctrlOffsetX: 0.24, ctrlOffsetY: -0.08, delay: 0.04, duration: 0.78, spinSpeed: 4.8, baseScale: 1.0 },
  { isBill: false, startOffsetX: -0.06, startOffsetY: 0.06, ctrlOffsetX: -0.12, ctrlOffsetY: -0.13, delay: 0.08, duration: 0.74, spinSpeed: 9.2, baseScale: 0.92 },
  { isBill: false, startOffsetX: 0.16, startOffsetY: 0.05, ctrlOffsetX: 0.28, ctrlOffsetY: -0.05, delay: 0.11, duration: 0.76, spinSpeed: 8.1, baseScale: 1.1 },
  { isBill: true, startOffsetX: -0.18, startOffsetY: 0.01, ctrlOffsetX: -0.28, ctrlOffsetY: -0.12, delay: 0.14, duration: 0.8, spinSpeed: 5.4, baseScale: 0.95 },
  { isBill: false, startOffsetX: 0.02, startOffsetY: 0.07, ctrlOffsetX: 0.14, ctrlOffsetY: -0.11, delay: 0.18, duration: 0.72, spinSpeed: 10.0, baseScale: 0.96 },
  { isBill: false, startOffsetX: -0.1, startOffsetY: 0.02, ctrlOffsetX: 0.06, ctrlOffsetY: -0.15, delay: 0.22, duration: 0.75, spinSpeed: 7.0, baseScale: 1.02 },
  { isBill: true, startOffsetX: 0.14, startOffsetY: 0.02, ctrlOffsetX: 0.2, ctrlOffsetY: -0.14, delay: 0.25, duration: 0.82, spinSpeed: 4.5, baseScale: 1.04 },
  { isBill: false, startOffsetX: -0.03, startOffsetY: 0.04, ctrlOffsetX: -0.18, ctrlOffsetY: -0.09, delay: 0.29, duration: 0.7, spinSpeed: 8.6, baseScale: 0.9 },
  { isBill: false, startOffsetX: 0.08, startOffsetY: 0.05, ctrlOffsetX: 0.16, ctrlOffsetY: -0.13, delay: 0.33, duration: 0.74, spinSpeed: 9.5, baseScale: 1.0 },
  { isBill: true, startOffsetX: -0.12, startOffsetY: 0.05, ctrlOffsetX: -0.04, ctrlOffsetY: -0.16, delay: 0.36, duration: 0.78, spinSpeed: 5.1, baseScale: 0.98 },
  { isBill: false, startOffsetX: 0.05, startOffsetY: 0.03, ctrlOffsetX: 0.22, ctrlOffsetY: -0.07, delay: 0.4, duration: 0.72, spinSpeed: 8.4, baseScale: 1.06 }
];

const FOUNTAIN_PARTICLES = [
  { isBill: false, originX: 0.22, vx: -0.16, vy: -0.34, gravity: 0.55, delay: 0.0, spin: 8.2 },
  { isBill: true, originX: 0.35, vx: -0.12, vy: -0.4, gravity: 0.42, delay: 0.05, spin: 5.1 },
  { isBill: false, originX: 0.5, vx: 0.04, vy: -0.44, gravity: 0.58, delay: 0.03, spin: 9.5 },
  { isBill: true, originX: 0.65, vx: 0.14, vy: -0.38, gravity: 0.45, delay: 0.08, spin: 4.7 },
  { isBill: false, originX: 0.78, vx: 0.18, vy: -0.32, gravity: 0.54, delay: 0.1, spin: 7.8 },
  { isBill: false, originX: 0.28, vx: -0.08, vy: -0.42, gravity: 0.56, delay: 0.14, spin: 10.2 },
  { isBill: true, originX: 0.46, vx: -0.04, vy: -0.36, gravity: 0.4, delay: 0.18, spin: 4.9 },
  { isBill: false, originX: 0.6, vx: 0.1, vy: -0.45, gravity: 0.6, delay: 0.16, spin: 8.9 },
  { isBill: true, originX: 0.72, vx: 0.15, vy: -0.35, gravity: 0.44, delay: 0.22, spin: 5.4 },
  { isBill: false, originX: 0.4, vx: 0.02, vy: -0.38, gravity: 0.52, delay: 0.25, spin: 9.0 }
];

interface ActiveSlice {
  event: EffectsEvent;
  elapsed: number;
  duration: number;
}

export interface OverlayFrameState {
  displayBalance: number;
  balancePulse: number;
  watchProgress: number;
  activeReward: ActiveSlice | null;
  activeWithdrawTap: ActiveSlice | null;
  activeArrival: ActiveSlice | null;
}

function easeOutCubic(x: number): number {
  const t = Math.max(0, Math.min(1, x));
  return 1 - Math.pow(1 - t, 3);
}

function easeInCubic(x: number): number {
  const t = Math.max(0, Math.min(1, x));
  return t * t * t;
}

function easeInOutQuad(x: number): number {
  const t = Math.max(0, Math.min(1, x));
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

function springOut(x: number): number {
  const t = Math.max(0, Math.min(1, x));
  const c4 = (2 * Math.PI) / 3;
  if (t === 0) return 0;
  if (t === 1) return 1;
  return Math.pow(2, -9 * t) * Math.sin((t * 10 - 0.75) * c4) + 1;
}

function quadBezier(
  p0: { x: number; y: number },
  p1: { x: number; y: number },
  p2: { x: number; y: number },
  t: number
): { x: number; y: number } {
  const u = 1 - t;
  return {
    x: u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x,
    y: u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y
  };
}

export function evaluateEffectsFrameState(
  time: number,
  config: EffectsTemplateConfig,
  events: EffectsEvent[]
): OverlayFrameState {
  const enabledEvents = events.filter((e) => e.enabled).sort((a, b) => a.timestamp - b.timestamp);
  const rewardDur = 1.5;
  const tapPre = 0.08;
  const tapDur = 0.5;
  const arrivalOffset = 0.38;
  const arrivalDur = 2.28;

  let activeReward: ActiveSlice | null = null;
  let activeTap: ActiveSlice | null = null;
  let activeArrival: ActiveSlice | null = null;
  let displayBalance = Math.max(0, config.startingBalance);
  let balancePulse = 0;

  for (const ev of enabledEvents) {
    if (ev.kind === '领奖飞币') {
      const dt = time - ev.timestamp;
      if (dt >= 0 && dt <= rewardDur) {
        activeReward = { event: ev, elapsed: dt, duration: rewardDur };
      }
      const rollStart = ev.timestamp + 0.38;
      const rollEnd = ev.timestamp + 1.18;
      if (time >= rollEnd) {
        displayBalance = ev.balanceAfter;
      } else if (time > rollStart) {
        const p = easeOutCubic((time - rollStart) / (rollEnd - rollStart));
        displayBalance = ev.balanceBefore + (ev.balanceAfter - ev.balanceBefore) * p;
        balancePulse = Math.sin(Math.PI * p);
      }
    } else {
      const tapDt = time - (ev.timestamp - tapPre);
      if (tapDt >= 0 && tapDt <= tapDur) {
        activeTap = { event: ev, elapsed: tapDt, duration: tapDur };
      }
      const arrDt = time - (ev.timestamp + arrivalOffset);
      if (arrDt >= 0 && arrDt <= arrivalDur) {
        activeArrival = { event: ev, elapsed: arrDt, duration: arrivalDur };
      }
      if (time >= ev.timestamp + 0.25) {
        displayBalance = ev.balanceAfter;
      }
    }
  }

  const safeTime = Number.isFinite(time) ? Math.max(0, time) : 0;
  const rewardEvents = enabledEvents.filter((e) => e.kind === '领奖飞币');
  let watchProgress = 1.0;
  if (rewardEvents.length === 0) {
    const period = Math.max(3.0, getEffectiveIntervalSeconds(config));
    watchProgress = Math.max(0, Math.min(1, (safeTime % period) / period));
  } else {
    const nextIdx = rewardEvents.findIndex((e) => e.timestamp >= safeTime);
    if (nextIdx >= 0) {
      const nextTime = rewardEvents[nextIdx].timestamp;
      const prevReset =
        nextIdx === 0 ? 0.0 : Math.min(nextTime - 0.5, rewardEvents[nextIdx - 1].timestamp + 1.25);
      const span = Math.max(0.4, nextTime - prevReset);
      watchProgress = Math.max(0, Math.min(1, (safeTime - prevReset) / span));
    } else {
      watchProgress = 1.0;
    }
  }

  return {
    displayBalance,
    balancePulse,
    watchProgress,
    activeReward,
    activeWithdrawTap: activeTap,
    activeArrival
  };
}

function arrivalBannerVisibility(arrival: ActiveSlice | null): number {
  if (!arrival) return 0;
  const enterEnd = 0.28;
  const exitStart = arrival.duration - 0.3;
  if (arrival.elapsed < enterEnd) {
    return easeOutCubic(arrival.elapsed / enterEnd);
  }
  if (arrival.elapsed > exitStart) {
    return Math.max(0, 1 - easeInCubic((arrival.elapsed - exitStart) / 0.3));
  }
  return 1.0;
}

function drawText(
  ctx: Canvas2DLike,
  text: string,
  rect: { x: number; y: number; w: number; h: number },
  fontSize: number,
  weight: 500 | 600 | 700 | 800,
  color: string,
  align: 'left' | 'center' | 'right'
): void {
  if (!text || rect.w <= 4 || rect.h <= 4) return;
  const fontFamily = '"PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", system-ui, sans-serif';
  let chosen = Math.max(8, fontSize);
  ctx.font = `${weight} ${chosen}px ${fontFamily}`;
  const measured = ctx.measureText(text).width;
  if (measured > rect.w && measured > 1) {
    const ratio = Math.max(0.55, (rect.w / measured) * 0.96);
    chosen = Math.max(8, chosen * ratio);
    ctx.font = `${weight} ${chosen}px ${fontFamily}`;
  }
  ctx.fillStyle = color;
  ctx.textBaseline = 'middle';
  ctx.textAlign = align;
  const tx = align === 'left' ? rect.x : align === 'right' ? rect.x + rect.w : rect.x + rect.w * 0.5;
  ctx.fillText(text, tx, rect.y + rect.h * 0.5);
}

function drawCoin(
  ctx: Canvas2DLike,
  cx: number,
  cy: number,
  radius: number,
  squashX: number,
  symbol: string,
  unit: number
): void {
  const rx = Math.max(3, radius * squashX);
  const ry = Math.max(3, radius);

  ctx.save();
  ctx.fillStyle = 'rgb(230, 158, 18)';
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
  ctx.fill();

  const insetX = Math.max(1.5, rx * 0.14);
  const insetY = Math.max(1.5, ry * 0.14);
  const innerRx = Math.max(1, rx - insetX);
  const innerRy = Math.max(1, ry - insetY);

  ctx.fillStyle = 'rgb(255, 217, 64)';
  ctx.beginPath();
  ctx.ellipse(cx, cy, innerRx, innerRy, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = 'rgba(209, 133, 13, 0.8)';
  ctx.lineWidth = Math.max(1, 1.5 * unit);
  ctx.stroke();

  if (squashX > 0.45 && symbol) {
    drawText(
      ctx,
      symbol,
      { x: cx - innerRx, y: cy - innerRy, w: innerRx * 2, h: innerRy * 2 },
      Math.max(10, ry * 0.92),
      800,
      'rgba(163, 92, 5, 0.95)',
      'center'
    );
  }
  ctx.restore();
}

function drawBanknote(
  ctx: Canvas2DLike,
  cx: number,
  cy: number,
  width: number,
  height: number,
  rotation: number,
  symbol: string,
  unit: number
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rotation);

  const rx = -width * 0.5;
  const ry = -height * 0.5;
  ctx.fillStyle = 'rgb(38, 184, 97)';
  ctx.beginPath();
  ctx.roundRect(rx, ry, width, height, 4 * unit);
  ctx.fill();

  ctx.strokeStyle = 'rgba(191, 245, 199, 0.92)';
  ctx.lineWidth = Math.max(1, 1.6 * unit);
  ctx.strokeRect(rx + 3 * unit, ry + 3 * unit, Math.max(1, width - 6 * unit), Math.max(1, height - 6 * unit));

  const bandW = width * 0.34;
  ctx.fillStyle = 'rgba(245, 252, 240, 0.35)';
  ctx.fillRect(-bandW * 0.5, ry + 1 * unit, bandW, Math.max(1, height - 2 * unit));

  drawText(
    ctx,
    symbol,
    { x: rx, y: ry, w: width, h: height },
    Math.max(10, height * 0.65),
    800,
    'rgba(250, 255, 242, 0.98)',
    'center'
  );
  ctx.restore();
}

function walletBadgeStyleSpec(style: EffectsWalletBadgeStyle): [string, string, string] {
  switch (style) {
    case 'PayPal':
      return ['rgb(0, 112, 217)', 'rgb(0, 51, 143)', 'P'];
    case 'Cash App':
      return ['rgb(0, 214, 61)', 'rgb(0, 163, 46)', '$'];
    case 'PIX':
      return ['rgb(41, 199, 173)', 'rgb(15, 138, 122)', 'PIX'];
    case 'DANA':
      return ['rgb(18, 148, 245)', 'rgb(8, 99, 204)', 'D'];
    case 'Mercado Pago':
      return ['rgb(0, 173, 240)', 'rgb(0, 122, 199)', 'MP'];
    case '微信零钱':
      return ['rgb(31, 194, 82)', 'rgb(10, 148, 56)', '¥'];
    case '支付宝':
      return ['rgb(23, 128, 250)', 'rgb(10, 87, 209)', '支'];
    default:
      return ['rgb(0, 112, 217)', 'rgb(0, 51, 143)', '$'];
  }
}

function drawWalletBadge(
  ctx: Canvas2DLike,
  rect: { x: number; y: number; w: number; h: number },
  style: EffectsWalletBadgeStyle,
  customIcon: CanvasImageSourceLike | null,
  unit: number
): void {
  const radius = rect.w * 0.24;
  ctx.save();
  try {
    ctx.beginPath();
    ctx.roundRect(rect.x, rect.y, rect.w, rect.h, radius);
    ctx.clip();

    if (customIcon) {
      ctx.drawImage(customIcon as never, rect.x, rect.y, rect.w, rect.h);
      return;
    }

    const [c1, c2, glyph] = walletBadgeStyleSpec(style);
    const grad = ctx.createLinearGradient(rect.x, rect.y, rect.x, rect.y + rect.h);
    grad.addColorStop(0, c1);
    grad.addColorStop(1, c2);
    ctx.fillStyle = grad;
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);

    drawText(
      ctx,
      glyph,
      {
        x: rect.x + 3 * unit,
        y: rect.y + 3 * unit,
        w: rect.w - 6 * unit,
        h: rect.h - 6 * unit
      },
      glyph.length > 1 ? rect.h * 0.36 : rect.h * 0.56,
      800,
      '#ffffff',
      'center'
    );
  } finally {
    ctx.restore();
  }
}

export function drawEffectsOverlay(
  ctx: Canvas2DLike,
  width: number,
  height: number,
  time: number,
  config: EffectsTemplateConfig,
  events: EffectsEvent[],
  customIcon: CanvasImageSourceLike | null = null
): void {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 16 || height <= 16) return;

  const rawScale = Number.isFinite(config.overlayScale) ? config.overlayScale : 1;
  const rawInset = Number.isFinite(config.topSafeInsetRatio) ? config.topSafeInsetRatio : 0.055;
  const clampedScale = Math.max(0.68, Math.min(1.4, rawScale));
  const clampedInset = Math.max(0.02, Math.min(0.14, rawInset));
  const unit = (Math.min(width, height) / 1080) * clampedScale;
  const safeTime = Number.isFinite(time) ? Math.max(0, time) : 0;
  const state = evaluateEffectsFrameState(safeTime, config, events);
  const toggles = config.toggles;
  const currencyGlyph = (config.currencySymbol || '').trim().slice(0, 1) || '$';

  const topMargin = Math.max(12 * unit, height * clampedInset);
  const sideMargin = Math.max(16 * unit, width * 0.036);
  const hudHeight = 68 * unit;
  const hudMidY = topMargin + hudHeight * 0.5;
  const balancePillWidth = Math.min(width * 0.5, 410 * unit);
  const balanceTarget = { x: width - sideMargin - balancePillWidth * 0.58, y: hudMidY };

  const bannerAlpha = arrivalBannerVisibility(state.activeArrival);
  const hudAlpha = Math.max(0.22, 1 - bannerAlpha * 0.65);

  ctx.save();
  ctx.globalAlpha = hudAlpha;

  // 1. Watch Progress Pill
  if (toggles.watchProgress) {
    const watchPillW = Math.min(width * 0.42, 330 * unit);
    const rx = sideMargin;
    const ry = topMargin;
    const rad = hudHeight * 0.5;

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(rx, ry, watchPillW, hudHeight, rad);
    ctx.fillStyle = 'rgba(15, 20, 33, 0.80)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 209, 77, 0.45)';
    ctx.lineWidth = 1.5 * unit;
    ctx.stroke();

    const ringR = hudHeight * 0.32;
    const ringCx = rx + hudHeight * 0.5;
    const ringCy = ry + hudHeight * 0.5;

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
    ctx.lineWidth = 4.5 * unit;
    ctx.beginPath();
    ctx.arc(ringCx, ringCy, ringR, 0, Math.PI * 2);
    ctx.stroke();

    const endAngle = -Math.PI * 0.5 + Math.PI * 2 * Math.max(0.02, Math.min(1, state.watchProgress));
    ctx.strokeStyle = 'rgba(255, 199, 46, 1)';
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(ringCx, ringCy, ringR, -Math.PI * 0.5, endAngle, false);
    ctx.stroke();

    drawCoin(ctx, ringCx, ringCy, ringR * 0.58, 1.0, currencyGlyph, unit * 0.7);

    drawText(
      ctx,
      config.watchText,
      {
        x: ringCx + ringR + 10 * unit,
        y: ry + 4 * unit,
        w: Math.max(40, rx + watchPillW - (ringCx + ringR + 18 * unit)),
        h: hudHeight - 8 * unit
      },
      22 * unit,
      600,
      'rgba(250, 252, 255, 0.96)',
      'left'
    );
    ctx.restore();
  }

  // 2. Balance & Withdraw Pill
  let withdrawRect: { x: number; y: number; w: number; h: number } | null = null;
  if (toggles.balanceBar || toggles.withdrawAction) {
    const rx = width - sideMargin - balancePillWidth;
    const ry = topMargin;
    const rad = hudHeight * 0.5;

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(rx, ry, balancePillWidth, hudHeight, rad);
    ctx.fillStyle = 'rgba(15, 23, 33, 0.84)';
    ctx.fill();

    const borderAlpha = 0.4 + 0.55 * state.balancePulse;
    ctx.strokeStyle = `rgba(56, 230, 163, ${borderAlpha})`;
    ctx.lineWidth = (1.5 + 1.2 * state.balancePulse) * unit;
    ctx.stroke();

    const btnW = toggles.withdrawAction ? Math.min(balancePillWidth * 0.34, 130 * unit) : 0;
    const btnPad = 6 * unit;

    if (toggles.withdrawAction) {
      let pressScale = 1.0;
      if (state.activeWithdrawTap) {
        const p = state.activeWithdrawTap.elapsed / Math.max(0.01, state.activeWithdrawTap.duration);
        if (p < 0.35) {
          pressScale = 1.0 - 0.12 * Math.sin(Math.PI * (p / 0.35));
        }
      }
      const bx = rx + balancePillWidth - btnW - btnPad;
      const by = ry + btnPad;
      const bh = hudHeight - btnPad * 2;
      withdrawRect = { x: bx, y: by, w: btnW, h: bh };

      const sw = btnW * pressScale;
      const sh = bh * pressScale;
      const dbx = bx + btnW * 0.5 - sw * 0.5;
      const dby = by + bh * 0.5 - sh * 0.5;

      ctx.save();
      ctx.beginPath();
      ctx.roundRect(dbx, dby, sw, sh, sh * 0.5);
      ctx.clip();
      const g = ctx.createLinearGradient(dbx, dby, dbx, dby + sh);
      g.addColorStop(0, 'rgb(36, 219, 143)');
      g.addColorStop(1, 'rgb(15, 168, 112)');
      ctx.fillStyle = g;
      ctx.fillRect(dbx, dby, sw, sh);
      ctx.restore();

      drawText(
        ctx,
        config.withdrawButtonText,
        {
          x: dbx + 6 * unit,
          y: dby + 2 * unit,
          w: Math.max(10, sw - 12 * unit),
          h: Math.max(10, sh - 4 * unit)
        },
        20 * unit,
        700,
        '#ffffff',
        'center'
      );
    }

    if (toggles.balanceBar) {
      const iconSize = hudHeight * 0.58;
      const ix = rx + 10 * unit;
      const iy = ry + hudHeight * 0.5 - iconSize * 0.5;
      drawWalletBadge(ctx, { x: ix, y: iy, w: iconSize, h: iconSize }, config.walletStyle, null, unit * 0.72);

      const textLeft = ix + iconSize + 8 * unit;
      const textRight = withdrawRect ? withdrawRect.x - 6 * unit : rx + balancePillWidth - 14 * unit;
      const scale = 1.0 + 0.12 * state.balancePulse;
      drawText(
        ctx,
        formatEffectsCurrency(config, state.displayBalance),
        {
          x: textLeft,
          y: ry + 4 * unit,
          w: Math.max(40, textRight - textLeft),
          h: hudHeight - 8 * unit
        },
        25 * unit * scale,
        800,
        state.balancePulse > 0.1 ? 'rgb(255, 224, 87)' : 'rgb(250, 255, 250)',
        'left'
      );
    }
    ctx.restore();
  }
  ctx.restore();

  // 3. Reward Popup
  let rewardOrigin = { x: width * 0.5, y: topMargin + hudHeight + 135 * unit };
  const symbolChar = config.currencySymbol.trim().slice(0, 1) || '$';
  if (toggles.rewardPopup && state.activeReward) {
    const t = state.activeReward.elapsed;
    const dur = state.activeReward.duration;
    const enterDur = 0.28;
    const exitStart = dur - 0.24;
    let animScale = 1.0;
    let animAlpha = 1.0;
    if (t < enterDur) {
      const p = t / enterDur;
      animScale = 0.38 + 0.62 * springOut(p);
      animAlpha = Math.min(1, p / 0.45);
    } else if (t > exitStart) {
      const p = (t - exitStart) / 0.24;
      animScale = Math.max(0.75, 1.0 - 0.25 * p);
      animAlpha = Math.max(0, 1.0 - p);
    } else {
      animScale = 1.0 + 0.025 * Math.sin((t - enterDur) * 6.0);
    }

    const isHigh = config.layoutStyle === '强冲击吸睛风';
    const cardW = isHigh ? Math.min(width * 0.78, 720 * unit) : Math.min(width * 0.6, 540 * unit);
    const cardH = isHigh ? 248 * unit : 158 * unit;
    const centerY = isHigh
      ? Math.max(topMargin + hudHeight + cardH * 0.72, height * 0.34)
      : Math.max(topMargin + hudHeight + cardH * 0.64, height * 0.22);
    const cx = width * 0.5;
    rewardOrigin = { x: cx, y: centerY };

    ctx.save();
    ctx.globalAlpha = animAlpha;

    if (isHigh) {
      ctx.save();
      ctx.translate(cx, centerY);
      ctx.rotate(t * 0.9);
      const outerR = cardW * 0.68 * animScale;
      ctx.fillStyle = 'rgba(255, 214, 64, 0.16)';
      for (let i = 0; i < 12; i++) {
        const a0 = i * ((Math.PI * 2) / 12);
        const a1 = a0 + (Math.PI / 12) * 0.55;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(a0) * outerR, Math.sin(a0) * outerR);
        ctx.lineTo(Math.cos(a1) * outerR, Math.sin(a1) * outerR);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }

    const rw = cardW * animScale;
    const rh = cardH * animScale;
    const rx = cx - rw * 0.5;
    const ry = centerY - rh * 0.5;
    const corner = (isHigh ? 32 : 24) * unit * animScale;

    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
    ctx.shadowBlur = 24 * unit;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 10 * unit;
    ctx.beginPath();
    ctx.roundRect(rx, ry, rw, rh, corner);
    ctx.fillStyle = 'rgba(20, 28, 43, 0.92)';
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(rx, ry, rw, rh, corner);
    ctx.clip();
    const grad = ctx.createLinearGradient(rx, ry, rx, ry + rh);
    if (isHigh) {
      grad.addColorStop(0, 'rgba(250, 110, 41, 0.96)');
      grad.addColorStop(1, 'rgba(184, 31, 56, 0.96)');
    } else {
      grad.addColorStop(0, 'rgba(23, 38, 59, 0.94)');
      grad.addColorStop(1, 'rgba(13, 26, 41, 0.94)');
    }
    ctx.fillStyle = grad;
    ctx.fillRect(rx, ry, rw, rh);
    ctx.restore();

    ctx.beginPath();
    ctx.roundRect(rx, ry, rw, rh, corner);
    ctx.strokeStyle = 'rgba(255, 209, 77, 0.88)';
    ctx.lineWidth = 3 * unit * animScale;
    ctx.stroke();

    const coinR = (isHigh ? 44 : 30) * unit * animScale;
    const coinCx = rx + coinR + 24 * unit * animScale;
    drawCoin(ctx, coinCx, centerY, coinR, 1.0, symbolChar, unit * animScale);

    const textX = coinCx + coinR + 18 * unit * animScale;
    const textW = Math.max(60, rx + rw - textX - 20 * unit * animScale);
    drawText(
      ctx,
      config.rewardTitle,
      { x: textX, y: ry + rh * 0.16, w: textW, h: rh * 0.28 },
      (isHigh ? 28 : 22) * unit * animScale,
      700,
      'rgba(255, 242, 204, 0.96)',
      'left'
    );
    drawText(
      ctx,
      `+${formatEffectsCurrency(config, state.activeReward.event.amount)}`,
      { x: textX, y: ry + rh * 0.44, w: textW, h: rh * 0.4 },
      (isHigh ? 50 : 38) * unit * animScale,
      800,
      'rgb(255, 219, 66)',
      'left'
    );
    ctx.restore();
  }

  // 4. Coin & Banknote Particles
  if (toggles.coinParticles && state.activeReward) {
    const particleElapsed = state.activeReward.elapsed - 0.08;
    if (particleElapsed >= 0 && particleElapsed <= 1.25) {
      for (const spec of ARC_PARTICLES) {
        const localT = particleElapsed - spec.delay;
        if (localT < 0 || localT > spec.duration) continue;
        const rawP = localT / spec.duration;
        const p = easeInOutQuad(rawP);
        const startPt = {
          x: rewardOrigin.x + spec.startOffsetX * width,
          y: rewardOrigin.y + spec.startOffsetY * height
        };
        const ctrlPt = {
          x: (startPt.x + balanceTarget.x) * 0.5 + spec.ctrlOffsetX * width,
          y: (startPt.y + balanceTarget.y) * 0.5 + spec.ctrlOffsetY * height
        };
        const pos = quadBezier(startPt, ctrlPt, balanceTarget, p);
        const fade = rawP > 0.82 ? Math.max(0, 1 - (rawP - 0.82) / 0.18) : Math.min(1, rawP / 0.12);
        const sc = spec.baseScale * (1 - 0.3 * p) * unit;

        ctx.save();
        ctx.globalAlpha = fade;
        if (spec.isBill) {
          const rot = Math.sin(particleElapsed * spec.spinSpeed) * 0.55;
          drawBanknote(ctx, pos.x, pos.y, 52 * sc, 28 * sc, rot, symbolChar, sc);
        } else {
          const squash = Math.max(0.22, Math.abs(Math.cos(particleElapsed * spec.spinSpeed)));
          drawCoin(ctx, pos.x, pos.y, 19 * sc, squash, symbolChar, sc);
        }
        ctx.restore();
      }

      if (config.layoutStyle === '强冲击吸睛风') {
        for (const f of FOUNTAIN_PARTICLES) {
          const localT = particleElapsed - f.delay;
          if (localT < 0 || localT > 0.95) continue;
          const px = width * (f.originX + f.vx * localT);
          const py = rewardOrigin.y + height * (f.vy * localT + 0.5 * f.gravity * localT * localT);
          if (py >= height * 0.72) continue;
          const alpha =
            Math.min(1, localT / 0.1) *
            (localT > 0.72 ? Math.max(0, 1 - (localT - 0.72) / 0.23) : 1);
          ctx.save();
          ctx.globalAlpha = alpha;
          if (f.isBill) {
            drawBanknote(
              ctx,
              px,
              py,
              56 * unit,
              30 * unit,
              Math.sin(localT * f.spin) * 0.65,
              symbolChar,
              unit
            );
          } else {
            drawCoin(
              ctx,
              px,
              py,
              20 * unit,
              Math.max(0.25, Math.abs(Math.cos(localT * f.spin))),
              symbolChar,
              unit
            );
          }
          ctx.restore();
        }
      }
    }
  }

  // 5. Withdraw Tap Ripple
  if (toggles.withdrawAction && state.activeWithdrawTap && withdrawRect) {
    const p = Math.max(
      0,
      Math.min(1, state.activeWithdrawTap.elapsed / Math.max(0.01, state.activeWithdrawTap.duration))
    );
    const cx = withdrawRect.x + withdrawRect.w * 0.5;
    const cy = withdrawRect.y + withdrawRect.h * 0.5;
    const maxR = Math.max(withdrawRect.w, withdrawRect.h) * 0.72;
    const ringR = 8 * unit + maxR * easeOutCubic(p);
    const alpha = 1 - p;

    ctx.save();
    ctx.strokeStyle = `rgba(255, 235, 115, ${alpha * 0.9})`;
    ctx.lineWidth = 3.5 * unit;
    ctx.beginPath();
    ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
    ctx.stroke();

    const fingerR = 14 * unit * (1 - 0.25 * Math.sin(Math.PI * Math.min(1, p * 2)));
    ctx.fillStyle = `rgba(255, 255, 255, ${alpha * 0.82})`;
    ctx.beginPath();
    ctx.arc(cx, cy, fingerR, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 6. Arrival Notification Banner
  if (toggles.arrivalBanner && state.activeArrival) {
    const vis = arrivalBannerVisibility(state.activeArrival);
    if (vis > 0.01) {
      const bannerW = Math.min(width - 24 * unit, 960 * unit);
      const bannerH = 128 * unit;
      const targetY = Math.max(10 * unit, topMargin * 0.65);
      const hiddenY = -bannerH - 12 * unit;
      const currentY = hiddenY + (targetY - hiddenY) * vis;
      const bx = (width - bannerW) * 0.5;
      const rad = 26 * unit;

      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
      ctx.shadowBlur = 22 * unit;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 10 * unit;
      ctx.beginPath();
      ctx.roundRect(bx, currentY, bannerW, bannerH, rad);
      ctx.fillStyle = 'rgba(247, 250, 255, 0.96)';
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.beginPath();
      ctx.roundRect(bx, currentY, bannerW, bannerH, rad);
      ctx.strokeStyle = 'rgba(209, 219, 235, 0.9)';
      ctx.lineWidth = 1.5 * unit;
      ctx.stroke();

      const iconSize = 76 * unit;
      const ix = bx + 20 * unit;
      const iy = currentY + bannerH * 0.5 - iconSize * 0.5;
      drawWalletBadge(ctx, { x: ix, y: iy, w: iconSize, h: iconSize }, config.walletStyle, customIcon, unit);

      const contentLeft = ix + iconSize + 18 * unit;
      const contentWidth = Math.max(80, bx + bannerW - contentLeft - 22 * unit);
      const walletText = config.walletDisplayName.trim() || config.walletStyle;

      drawText(
        ctx,
        `${walletText}  ✓`,
        { x: contentLeft, y: currentY + 16 * unit, w: contentWidth, h: 28 * unit },
        21 * unit,
        700,
        'rgba(36, 46, 64, 0.78)',
        'left'
      );
      drawText(
        ctx,
        config.notificationTimeLabel,
        { x: contentLeft, y: currentY + 16 * unit, w: contentWidth, h: 28 * unit },
        19 * unit,
        500,
        'rgba(89, 102, 122, 0.75)',
        'right'
      );
      drawText(
        ctx,
        formattedArrivalMessage(config, state.activeArrival.event.amount),
        { x: contentLeft, y: currentY + 46 * unit, w: contentWidth, h: 36 * unit },
        26 * unit,
        800,
        'rgba(15, 23, 38, 0.98)',
        'left'
      );
      drawText(
        ctx,
        config.arrivalSubtitle,
        { x: contentLeft, y: currentY + 84 * unit, w: contentWidth, h: 28 * unit },
        19 * unit,
        600,
        'rgba(13, 148, 92, 0.96)',
        'left'
      );
      ctx.restore();
    }
  }
}

// ============================================================================
// Headless Node Fallback RGBA Buffer Renderer (used when no Chromium Canvas is
// attached, e.g. pure-Node Vitest smoke suite; renders genuine premultiplied RGBA)
// ============================================================================

function fillRoundedRectStraight(
  buf: Uint8Array,
  w: number,
  h: number,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  rad: number,
  r: number,
  g: number,
  b: number,
  a: number
): void {
  const x0 = Math.max(0, Math.floor(rx));
  const y0 = Math.max(0, Math.floor(ry));
  const x1 = Math.min(w, Math.ceil(rx + rw));
  const y1 = Math.min(h, Math.ceil(ry + rh));
  const cr = Math.max(1, Math.min(rad, rw * 0.5, rh * 0.5));
  const cx = rx + rw * 0.5;
  const cy = ry + rh * 0.5;
  const hw = rw * 0.5 - cr;
  const hh = rh * 0.5 - cr;

  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      const dx = Math.abs(px + 0.5 - cx) - hw;
      const dy = Math.abs(py + 0.5 - cy) - hh;
      const dist = Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - cr;
      if (dist <= 0.5) {
        const cov = dist <= -0.5 ? 1 : 0.5 - dist;
        const srcA = a * cov;
        const idx = (py * w + px) * 4;
        const dstA = buf[idx + 3] / 255;
        const outA = srcA + dstA * (1 - srcA);
        if (outA > 1e-6) {
          buf[idx] = Math.round((r * srcA + buf[idx] * dstA * (1 - srcA)) / outA);
          buf[idx + 1] = Math.round((g * srcA + buf[idx + 1] * dstA * (1 - srcA)) / outA);
          buf[idx + 2] = Math.round((b * srcA + buf[idx + 2] * dstA * (1 - srcA)) / outA);
          buf[idx + 3] = Math.round(outA * 255);
        }
      }
    }
  }
}

export function renderEffectsOverlaySoftwareRGBA(
  width: number,
  height: number,
  time: number,
  config: EffectsTemplateConfig,
  events: EffectsEvent[],
  target?: Uint8Array
): Uint8Array {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return target ?? new Uint8Array(0);
  }
  const safeW = Math.floor(width);
  const safeH = Math.floor(height);
  const buf = target ?? new Uint8Array(safeW * safeH * 4);
  buf.fill(0);

  const rawScale = Number.isFinite(config.overlayScale) ? config.overlayScale : 1;
  const rawInset = Number.isFinite(config.topSafeInsetRatio) ? config.topSafeInsetRatio : 0.055;
  const clampedScale = Math.max(0.68, Math.min(1.4, rawScale));
  const clampedInset = Math.max(0.02, Math.min(0.14, rawInset));
  const unit = (Math.min(safeW, safeH) / 1080) * clampedScale;
  const safeTime = Number.isFinite(time) ? Math.max(0, time) : 0;
  const state = evaluateEffectsFrameState(safeTime, config, events);
  const topMargin = Math.max(12 * unit, height * clampedInset);
  const sideMargin = Math.max(16 * unit, width * 0.036);
  const hudHeight = 68 * unit;
  const balancePillWidth = Math.min(width * 0.5, 410 * unit);

  if (config.toggles.watchProgress) {
    const watchPillW = Math.min(width * 0.42, 330 * unit);
    fillRoundedRectStraight(buf, width, height, sideMargin, topMargin, watchPillW, hudHeight, hudHeight * 0.5, 15, 20, 33, 0.8);
    fillRoundedRectStraight(buf, width, height, sideMargin + 12 * unit, topMargin + 14 * unit, 40 * unit, 40 * unit, 20 * unit, 255, 199, 46, 0.95);
  }
  if (config.toggles.balanceBar || config.toggles.withdrawAction) {
    const bx = width - sideMargin - balancePillWidth;
    fillRoundedRectStraight(buf, width, height, bx, topMargin, balancePillWidth, hudHeight, hudHeight * 0.5, 15, 23, 33, 0.84);
    if (config.toggles.withdrawAction) {
      const btnW = Math.min(balancePillWidth * 0.34, 130 * unit);
      fillRoundedRectStraight(buf, width, height, bx + balancePillWidth - btnW - 6 * unit, topMargin + 6 * unit, btnW, hudHeight - 12 * unit, (hudHeight - 12 * unit) * 0.5, 25, 195, 128, 0.96);
    }
  }
  if (config.toggles.rewardPopup && state.activeReward) {
    const isHigh = config.layoutStyle === '强冲击吸睛风';
    const cw = isHigh ? Math.min(width * 0.78, 720 * unit) : Math.min(width * 0.6, 540 * unit);
    const ch = isHigh ? 248 * unit : 158 * unit;
    const cy = isHigh ? Math.max(topMargin + hudHeight + ch * 0.72, height * 0.34) : Math.max(topMargin + hudHeight + ch * 0.64, height * 0.22);
    fillRoundedRectStraight(buf, width, height, width * 0.5 - cw * 0.5, cy - ch * 0.5, cw, ch, 24 * unit, isHigh ? 230 : 20, isHigh ? 80 : 35, isHigh ? 45 : 55, 0.94);
  }
  if (config.toggles.arrivalBanner && state.activeArrival) {
    const vis = arrivalBannerVisibility(state.activeArrival);
    if (vis > 0.01) {
      const bw = Math.min(width - 24 * unit, 960 * unit);
      const bh = 128 * unit;
      const targetY = Math.max(10 * unit, topMargin * 0.65);
      const hiddenY = -bh - 12 * unit;
      const cy = hiddenY + (targetY - hiddenY) * vis;
      fillRoundedRectStraight(buf, width, height, (width - bw) * 0.5, cy, bw, bh, 26 * unit, 247, 250, 255, 0.96);
    }
  }
  return buf;
}
