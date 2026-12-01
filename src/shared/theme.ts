import type { AppearanceMode, NarrativeRole } from './types';

export interface StudioPalette {
  isDark: boolean;
  windowBg: string;
  surface: string;
  panel: string;
  card: string;
  cardSecondary: string;
  border: string;
  accent: string;
  accentContrast: string;
  stageBg: string;
  success: string;
  processing: string;
  danger: string;
  warning: string;
  textPrimary: string;
  textSecondary: string;
  textTertiary: string;
}

export const DARK_PALETTE: StudioPalette = {
  isDark: true,
  windowBg: '#0E1218',
  surface: '#151A22',
  panel: '#1A202A',
  card: '#202835',
  cardSecondary: 'rgba(255, 255, 255, 0.06)',
  border: 'rgba(255, 255, 255, 0.09)',
  accent: '#38DEC2',
  accentContrast: '#071316',
  stageBg: '#06080B',
  success: '#3DD98C',
  processing: '#47B0FA',
  danger: '#F76370',
  warning: '#FF9F2E',
  textPrimary: 'rgba(255, 255, 255, 0.94)',
  textSecondary: 'rgba(255, 255, 255, 0.62)',
  textTertiary: 'rgba(255, 255, 255, 0.36)'
};

export const LIGHT_PALETTE: StudioPalette = {
  isDark: false,
  windowBg: '#F0F4F9',
  surface: '#FFFFFF',
  panel: '#F8FAFD',
  card: '#FFFFFF',
  cardSecondary: '#ECF1F7',
  border: 'rgba(0, 0, 0, 0.09)',
  accent: '#0D9487',
  accentContrast: '#FFFFFF',
  stageBg: '#171C26',
  success: '#129E59',
  processing: '#1473DB',
  danger: '#D6293D',
  warning: '#D97706',
  textPrimary: 'rgba(15, 23, 42, 0.94)',
  textSecondary: 'rgba(15, 23, 42, 0.62)',
  textTertiary: 'rgba(15, 23, 42, 0.38)'
};

export function resolveIsDark(mode: AppearanceMode, systemPrefersDark: boolean): boolean {
  if (mode === '黑夜模式') return true;
  if (mode === '白天模式') return false;
  return systemPrefersDark;
}

export function getPalette(isDark: boolean): StudioPalette {
  return isDark ? DARK_PALETTE : LIGHT_PALETTE;
}

export function roleColor(role: NarrativeRole, palette: StudioPalette): string {
  switch (role) {
    case 'hook':
      return '#F97316';
    case 'conflict':
      return palette.processing;
    case 'climax':
      return '#EC4899';
    case 'cliffhanger':
      return '#A855F7';
    case 'resolution':
      return palette.success;
    default:
      return palette.processing;
  }
}

export function slotColor(index: number, palette: StudioPalette): string {
  const cycle = [
    palette.accent,
    palette.processing,
    '#F97316',
    palette.success,
    '#A855F7',
    '#EC4899'
  ];
  return cycle[((index % cycle.length) + cycle.length) % cycle.length];
}

export function clock(seconds: number): string {
  const tenths = Math.round(Math.max(0, Number.isFinite(seconds) ? seconds : 0) * 10);
  const mins = Math.floor(tenths / 600);
  const secs = Math.floor(tenths / 10) % 60;
  const frac = tenths % 10;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${frac}`;
}

const SAFE_FILENAME_RESERVED_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

export function safeFilename(raw: string): string {
  let clean = (raw ?? '').replace(/[\x00-\x1f\x7f]+/g, '').trim();
  for (const ch of ['/', ':', '\\', '?', '%', '*', '|', '"', '<', '>']) {
    clean = clean.split(ch).join('-');
  }
  // Linear trailing dot/space strip (avoids quadratic backtracking of `/[. ]+$/g`, QA-P3-10)
  let end = clean.length;
  while (end > 0 && (clean[end - 1] === '.' || clean[end - 1] === ' ')) {
    end -= 1;
  }
  clean = clean.slice(0, end).trim();
  if (!clean || clean === '.' || clean === '..') return '幕剪成品';
  if (SAFE_FILENAME_RESERVED_RE.test(clean)) return `_${clean}`;
  return clean;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let val = bytes / 1024;
  let u = 0;
  while (val >= 1024 && u < units.length - 1) {
    val /= 1024;
    u += 1;
  }
  return `${val >= 100 ? val.toFixed(0) : val.toFixed(1)} ${units[u]}`;
}

export function formatShortDate(ms: number): string {
  const candidate = Number.isFinite(ms) && ms > 0 ? new Date(ms) : new Date();
  const d = Number.isNaN(candidate.getTime()) ? new Date() : candidate;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}/${m}/${day} ${hh}:${mm}`;
}

export function fileManagerLabel(platform: string): string {
  if (platform === 'darwin') return '访达';
  if (platform === 'win32') return '资源管理器';
  return '文件管理器';
}

export function modShortcutLabel(platform: string): string {
  return platform === 'darwin' ? '⌘' : 'Ctrl+';
}

export function toMediaURL(filePath: string): string {
  if (!filePath) return '';
  if (
    filePath.startsWith('dramacut-media://') ||
    filePath.startsWith('data:') ||
    filePath.startsWith('blob:')
  ) {
    return filePath;
  }
  return `dramacut-media://local?path=${encodeURIComponent(filePath)}`;
}

export function pathBasename(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!normalized) return filePath.startsWith('/') ? '/' : '';
  const idx = normalized.lastIndexOf('/');
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

export function pathStem(filePath: string): string {
  const base = pathBasename(filePath);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

export function pathParentName(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/').replace(/\/+$/, '');
  const idx = normalized.lastIndexOf('/');
  if (idx <= 0) return '';
  const parent = normalized.slice(0, idx);
  const pIdx = parent.lastIndexOf('/');
  const segment = pIdx >= 0 ? parent.slice(pIdx + 1) : parent;
  if (/^[a-zA-Z]:$/.test(segment)) return '';
  return segment;
}

export type SettingsTab = 'ai' | 'storage' | 'display';
export type SettingsMode = 'center' | 'apiOnly';

export function resolveSettingsOpenState(
  currentTab: SettingsTab,
  requestedTab?: SettingsTab,
  requestedMode?: SettingsMode
): { showSettingsModal: true; settingsMode: SettingsMode; settingsTab: SettingsTab } {
  const settingsMode: SettingsMode = requestedMode ?? 'center';
  const settingsTab: SettingsTab =
    settingsMode === 'apiOnly' ? 'ai' : (requestedTab ?? currentTab);
  return {
    showSettingsModal: true,
    settingsMode,
    settingsTab
  };
}

export function normalizeWheelDeltaY(
  deltaY: number,
  deltaMode: number,
  viewportHeight: number
): number {
  if (!Number.isFinite(deltaY) || deltaY === 0) return 0;
  if (deltaMode === 1) {
    // DOM_DELTA_LINE (discrete mouse wheel on some OS/drivers)
    return deltaY * 28;
  }
  if (deltaMode === 2) {
    // DOM_DELTA_PAGE
    const pagePx = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight * 0.85 : 360;
    return deltaY * Math.max(120, pagePx);
  }
  return deltaY;
}

/**
 * Picks a high-contrast translucent backdrop for inline canvas text editing so dark text
 * (e.g. #000000 / #111827) remains legible instead of disappearing into a fixed dark box (QA-P1-23).
 */
export function resolveContrastingTextEditorBg(textColor?: string | null): string {
  const darkBg = 'rgba(11, 16, 26, 0.88)';
  const lightBg = 'rgba(248, 250, 252, 0.94)';
  const raw = (textColor || '').trim().toLowerCase();
  if (!raw) return darkBg;

  let r: number | null = null;
  let g: number | null = null;
  let b: number | null = null;

  if (raw === 'black') {
    r = 0;
    g = 0;
    b = 0;
  } else if (raw === 'white') {
    r = 255;
    g = 255;
    b = 255;
  } else if (raw.startsWith('#')) {
    const hex = raw.slice(1);
    if (/^[0-9a-f]{3}$/.test(hex) || /^[0-9a-f]{4}$/.test(hex)) {
      r = parseInt(hex[0] + hex[0], 16);
      g = parseInt(hex[1] + hex[1], 16);
      b = parseInt(hex[2] + hex[2], 16);
    } else if (/^[0-9a-f]{6}$/.test(hex) || /^[0-9a-f]{8}$/.test(hex)) {
      r = parseInt(hex.slice(0, 2), 16);
      g = parseInt(hex.slice(2, 4), 16);
      b = parseInt(hex.slice(4, 6), 16);
    }
  } else {
    const m = /^rgba?\(\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)/.exec(raw);
    if (m) {
      r = Math.max(0, Math.min(255, Number(m[1])));
      g = Math.max(0, Math.min(255, Number(m[2])));
      b = Math.max(0, Math.min(255, Number(m[3])));
    }
  }

  if (r == null || g == null || b == null || !Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
    return darkBg;
  }
  // Perceived relative luminance (ITU-R BT.709)
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return luminance < 0.35 ? lightBg : darkBg;
}
