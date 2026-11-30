export interface ClampedMenuPoint {
  left: number;
  top: number;
  maxHeight: number;
}

/**
 * Computes exact integer canvas backing-store dimensions so fractional OS DPI
 * scales (Windows 125%/150%/175%) never trigger per-frame GPU buffer reallocation (DESK-009).
 */
export function computeCanvasBackingSize(
  logicalWidth: number,
  logicalHeight: number,
  dpr: number
): { width: number; height: number; scaleX: number; scaleY: number } {
  const safeW = Math.max(1, logicalWidth);
  const safeH = Math.max(1, logicalHeight);
  const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const width = Math.max(1, Math.round(safeW * safeDpr));
  const height = Math.max(1, Math.round(safeH * safeDpr));
  return {
    width,
    height,
    scaleX: width / safeW,
    scaleY: height / safeH
  };
}

/**
 * Pure viewport clamping math for floating context menus (DESK-010):
 * - Flips above/left of anchor when overflowing the bottom/right viewport edges
 * - Always enforces `[margin, viewport - size - margin]` bounds so menus never clip off
 *   left/top/bottom/right on narrow split-screen or high-DPI windows.
 */
export function clampMenuToViewport(
  anchor: { x: number; y: number },
  menuSize: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = 8
): ClampedMenuPoint {
  const safeMargin = Math.max(4, margin);
  const vpW = Math.max(100, viewport.width);
  const vpH = Math.max(100, viewport.height);
  const maxHeight = Math.max(80, vpH - safeMargin * 2);
  const effW = Math.min(Math.max(1, menuSize.width), vpW - safeMargin * 2);
  const effH = Math.min(Math.max(1, menuSize.height), maxHeight);

  let left = anchor.x;
  if (left + effW > vpW - safeMargin) {
    left = Math.max(safeMargin, vpW - effW - safeMargin);
  }
  left = Math.max(safeMargin, Math.min(left, vpW - effW - safeMargin));

  let top = anchor.y;
  if (top + effH > vpH - safeMargin) {
    const flippedTop = anchor.y - effH;
    if (flippedTop >= safeMargin) {
      top = flippedTop;
    } else {
      top = Math.max(safeMargin, vpH - effH - safeMargin);
    }
  }
  top = Math.max(safeMargin, Math.min(top, vpH - effH - safeMargin));

  return {
    left: Math.round(left),
    top: Math.round(top),
    maxHeight: Math.round(maxHeight)
  };
}
