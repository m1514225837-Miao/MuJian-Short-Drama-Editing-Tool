import fs from 'node:fs';
import path from 'node:path';
import { getStorageRoot } from './paths';
import { writeFileAtomicSync } from './disk-and-secrets';

export const DEFAULT_WINDOW_WIDTH = 1360;
export const DEFAULT_WINDOW_HEIGHT = 840;
export const MIN_WINDOW_WIDTH = 920;
export const MIN_WINDOW_HEIGHT = 600;

/**
 * Computes effective minimum window size clamped to the available display work areas
 * so high-DPI small screens (e.g. 1920x1080 @ 200% -> 960x500 workArea) never get forced
 * taller than the screen and clip bottom controls off-screen (QA-P2-09).
 */
export function resolveEffectiveMinWindowSize(
  displays: DisplayWorkArea[],
  preferredMinWidth = MIN_WINDOW_WIDTH,
  preferredMinHeight = MIN_WINDOW_HEIGHT
): { minWidth: number; minHeight: number } {
  const valid = displays.filter(
    (d) =>
      Number.isFinite(d.width) &&
      Number.isFinite(d.height) &&
      d.width > 0 &&
      d.height > 0
  );
  if (valid.length === 0) {
    return { minWidth: preferredMinWidth, minHeight: preferredMinHeight };
  }
  const smallestW = Math.min(...valid.map((d) => Math.floor(d.width)));
  const smallestH = Math.min(...valid.map((d) => Math.floor(d.height)));
  return {
    minWidth: Math.max(320, Math.min(preferredMinWidth, smallestW)),
    minHeight: Math.max(320, Math.min(preferredMinHeight, smallestH))
  };
}

export interface DisplayWorkArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PersistedWindowState {
  x?: number;
  y?: number;
  width: number;
  height: number;
  isMaximized?: boolean;
  isFullScreen?: boolean;
}

export interface RestoredWindowBounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
  isMaximized: boolean;
  isFullScreen: boolean;
}

function overlapRect(
  a: DisplayWorkArea,
  b: DisplayWorkArea
): { width: number; height: number; area: number } {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  const width = Math.max(0, x2 - x1);
  const height = Math.max(0, y2 - y1);
  return { width, height, area: width * height };
}

/**
 * Validates saved window geometry against currently connected display work areas
 * so disconnected secondary monitors, DPI scaling changes, or corrupt state never
 * place the window off-screen or oversized (DESK-008).
 */
export function normalizeRestoredWindowBounds(
  saved: Partial<PersistedWindowState> | null | undefined,
  displays: DisplayWorkArea[],
  options?: {
    defaultWidth?: number;
    defaultHeight?: number;
    minWidth?: number;
    minHeight?: number;
  }
): RestoredWindowBounds {
  const defW = options?.defaultWidth ?? DEFAULT_WINDOW_WIDTH;
  const defH = options?.defaultHeight ?? DEFAULT_WINDOW_HEIGHT;
  const minW = options?.minWidth ?? MIN_WINDOW_WIDTH;
  const minH = options?.minHeight ?? MIN_WINDOW_HEIGHT;

  const validDisplays = displays.filter(
    (d) =>
      Number.isFinite(d.x) &&
      Number.isFinite(d.y) &&
      Number.isFinite(d.width) &&
      Number.isFinite(d.height) &&
      d.width > 0 &&
      d.height > 0
  );

  const rawW = typeof saved?.width === 'number' && Number.isFinite(saved.width) ? Math.round(saved.width) : defW;
  const rawH = typeof saved?.height === 'number' && Number.isFinite(saved.height) ? Math.round(saved.height) : defH;
  const isMaximized = Boolean(saved?.isMaximized);
  const isFullScreen = Boolean(saved?.isFullScreen);

  if (validDisplays.length === 0) {
    // Clamp absurd tampered dimensions even in headless / disconnected-display environments (CHAOS-10)
    const MAX_FALLBACK_WINDOW_DIM = 8192;
    return {
      width: Math.max(minW, Math.min(MAX_FALLBACK_WINDOW_DIM, rawW)),
      height: Math.max(minH, Math.min(MAX_FALLBACK_WINDOW_DIM, rawH)),
      isMaximized,
      isFullScreen
    };
  }

  const primary = validDisplays[0];
  const fitSizeToDisplay = (w: number, h: number, disp: DisplayWorkArea) => {
    const clampedMinW = Math.min(minW, disp.width);
    const clampedMinH = Math.min(minH, disp.height);
    return {
      width: Math.max(clampedMinW, Math.min(disp.width, w)),
      height: Math.max(clampedMinH, Math.min(disp.height, h))
    };
  };

  const hasSavedPos =
    typeof saved?.x === 'number' &&
    Number.isFinite(saved.x) &&
    typeof saved?.y === 'number' &&
    Number.isFinite(saved.y);

  if (hasSavedPos) {
    const sx = Math.round(saved!.x!);
    const sy = Math.round(saved!.y!);
    const probeRect: DisplayWorkArea = {
      x: sx,
      y: sy,
      width: Math.max(minW, rawW),
      height: Math.max(minH, rawH)
    };

    let bestDisplay: DisplayWorkArea | null = null;
    let bestArea = 0;
    for (const disp of validDisplays) {
      const ov = overlapRect(probeRect, disp);
      const titleBarReachable = sy >= disp.y - 8 && sy <= disp.y + disp.height - 40;
      if (ov.width >= 120 && ov.height >= 60 && titleBarReachable && ov.area > bestArea) {
        bestArea = ov.area;
        bestDisplay = disp;
      }
    }

    if (bestDisplay) {
      const { width, height } = fitSizeToDisplay(rawW, rawH, bestDisplay);
      const maxX = bestDisplay.x + Math.max(0, bestDisplay.width - width);
      const maxY = bestDisplay.y + Math.max(0, bestDisplay.height - height);
      const clampedX = Math.max(bestDisplay.x, Math.min(maxX, sx));
      const clampedY = Math.max(bestDisplay.y, Math.min(maxY, sy));
      return {
        x: clampedX,
        y: clampedY,
        width,
        height,
        isMaximized,
        isFullScreen
      };
    }
  }

  // Fallback: center cleanly inside the primary display work area
  const { width, height } = fitSizeToDisplay(rawW, rawH, primary);
  const x = Math.round(primary.x + Math.max(0, (primary.width - width) / 2));
  const y = Math.round(primary.y + Math.max(0, (primary.height - height) / 2));
  return {
    x,
    y,
    width,
    height,
    isMaximized,
    isFullScreen
  };
}

export function getWindowStateFilePath(storageRoot = getStorageRoot()): string {
  return path.join(storageRoot, 'window-state.json');
}

export function loadWindowState(storageRoot = getStorageRoot()): PersistedWindowState | null {
  const filePath = getWindowStateFilePath(storageRoot);
  if (!fs.existsSync(filePath)) return null;
  try {
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw) as Partial<PersistedWindowState>;
    if (!parsed || typeof parsed !== 'object') return null;
    if (
      typeof parsed.width !== 'number' ||
      !Number.isFinite(parsed.width) ||
      typeof parsed.height !== 'number' ||
      !Number.isFinite(parsed.height)
    ) {
      return null;
    }
    return {
      ...(typeof parsed.x === 'number' && Number.isFinite(parsed.x) ? { x: Math.round(parsed.x) } : {}),
      ...(typeof parsed.y === 'number' && Number.isFinite(parsed.y) ? { y: Math.round(parsed.y) } : {}),
      width: Math.round(parsed.width),
      height: Math.round(parsed.height),
      isMaximized: Boolean(parsed.isMaximized),
      isFullScreen: Boolean(parsed.isFullScreen)
    };
  } catch {
    return null;
  }
}

export function saveWindowState(
  state: PersistedWindowState,
  storageRoot = getStorageRoot()
): void {
  try {
    fs.mkdirSync(storageRoot, { recursive: true });
    writeFileAtomicSync(getWindowStateFilePath(storageRoot), JSON.stringify(state, null, 2));
  } catch {
    // non-fatal window geometry persistence failure
  }
}
