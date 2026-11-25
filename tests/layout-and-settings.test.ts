import { describe, expect, it } from 'vitest';
import { LayoutMetrics } from '@shared/episode-parser';
import { resolveSettingsOpenState } from '@shared/theme';

describe('LayoutMetrics resizable module boundaries & video floor protection', () => {
  it('protects full-height portrait video display width as center pane floor', () => {
    const stageHeight = 608;
    const horizontalChrome = 34; // pane padding 20 + stage border 2 + stage padding 12
    const minCenterW = LayoutMetrics.minimumCenterWidth({
      totalWidth: 1292,
      totalHeight: 756,
      stageHeight,
      horizontalChrome,
      videoWidth: 720,
      videoHeight: 1280,
      minLeft: 240,
      minRight: 300
    });

    const expectedVideoW = stageHeight * (720 / 1280);
    expect(minCenterW).toBe(Math.ceil(expectedVideoW + horizontalChrome));

    // When center is at minCenterW, inner available width fits the full-height video with zero squeezing
    const innerAvailW = minCenterW - horizontalChrome;
    const box = LayoutMetrics.fittedVideoBox(innerAvailW, stageHeight, 720 / 1280);
    expect(box.height).toBe(stageHeight);
    expect(box.width).toBe(Math.round(stageHeight * (9 / 16)));
  });

  it('allows side panels to expand on wide monitors without artificial 480/520 caps while stopping at video size', () => {
    const totalWidth = 1852; // 1920px window - 68px left rail
    const minCenterW = LayoutMetrics.minimumCenterWidth({
      totalWidth,
      totalHeight: 996,
      stageHeight: 840,
      horizontalChrome: 34,
      videoWidth: 720,
      videoHeight: 1280,
      minLeft: 240,
      minRight: 300
    });
    // 840 * 9/16 = 472.5 -> +34 = 507
    expect(minCenterW).toBe(507);

    // Dragging left handle way to the right stops cleanly when center hits minCenterW
    const draggedLeft = LayoutMetrics.clampDragSideWidth({
      startWidth: 280,
      otherSideWidth: 350,
      delta: 1200,
      minWidth: 240,
      totalWidth,
      minCenterWidth: minCenterW
    });
    expect(draggedLeft).toBeGreaterThan(480);
    expect(totalWidth - draggedLeft - 350 - 16).toBe(minCenterW);

    // Dragging right handle way to the left stops cleanly when center hits minCenterW
    const draggedRight = LayoutMetrics.clampDragSideWidth({
      startWidth: 350,
      otherSideWidth: 280,
      delta: 1200,
      minWidth: 300,
      totalWidth,
      minCenterWidth: minCenterW
    });
    expect(draggedRight).toBeGreaterThan(520);
    expect(totalWidth - 280 - draggedRight - 16).toBe(minCenterW);
  });

  it('resolves side widths to integer pixels without ever dipping center below minCenterWidth', () => {
    const totalWidth = 1100 - 68; // min Electron window width
    const minCenterW = LayoutMetrics.minimumCenterWidth({
      totalWidth,
      totalHeight: 680 - 84,
      stageHeight: 456,
      horizontalChrome: 34,
      videoWidth: 720,
      videoHeight: 1280,
      minLeft: 240,
      minRight: 300
    });

    const resolved = LayoutMetrics.resolveSideWidths({
      storedLeft: 700,
      storedRight: 650,
      minLeft: 240,
      minRight: 300,
      maxBudget: totalWidth - minCenterW - 16
    });

    expect(Number.isInteger(resolved.left)).toBe(true);
    expect(Number.isInteger(resolved.right)).toBe(true);
    expect(resolved.left).toBeGreaterThanOrEqual(240);
    expect(resolved.right).toBeGreaterThanOrEqual(300);
    expect(totalWidth - resolved.left - resolved.right - 16).toBeGreaterThanOrEqual(minCenterW);
  });

  it('clamps vertical split heights cleanly within upper and lower bounds', () => {
    const hTooHigh = LayoutMetrics.clampVerticalSplitHeight({
      startHeight: 330,
      deltaY: 900,
      minUpper: 180,
      minLower: 220,
      availableHeight: 756
    });
    expect(hTooHigh).toBe(756 - 220 - 8);

    const hTooLow = LayoutMetrics.clampVerticalSplitHeight({
      startHeight: 330,
      deltaY: -900,
      minUpper: 180,
      minLower: 220,
      availableHeight: 756
    });
    expect(hTooLow).toBe(180);
  });

  it('fits both portrait and landscape videos inside stage box cleanly', () => {
    const portrait = LayoutMetrics.fittedVideoBox(600, 600, 9 / 16);
    expect(portrait).toEqual({ width: 338, height: 600 });

    const landscape = LayoutMetrics.fittedVideoBox(600, 600, 16 / 9);
    expect(landscape).toEqual({ width: 600, height: 338 });
  });

  it('snaps center pane tightly to video width eliminating dark sidebars without shrinking video', () => {
    const totalWidth = 1592; // wide screen where default 280+350 leaves ~946px center
    const stageHeight = 713;
    const minCenterW = LayoutMetrics.minimumCenterWidth({
      totalWidth,
      totalHeight: 862,
      stageHeight,
      horizontalChrome: 34,
      videoWidth: 720,
      videoHeight: 1280,
      minLeft: 240,
      minRight: 300
    });

    const tight = LayoutMetrics.tightFitSideWidths({
      currentLeft: 280,
      currentRight: 350,
      minLeft: 240,
      minRight: 300,
      totalWidth,
      minCenterWidth: minCenterW
    });

    const resultingCenterW = totalWidth - tight.left - tight.right - 16;
    expect(resultingCenterW).toBe(minCenterW);
    expect(tight.left).toBeGreaterThan(280);
    expect(tight.right).toBeGreaterThan(350);

    // Inner stage width matches full-height portrait video width with 0px wasted dark sidebar
    const innerW = resultingCenterW - 34;
    const videoBox = LayoutMetrics.fittedVideoBox(innerW, stageHeight, 9 / 16);
    expect(videoBox.height).toBe(stageHeight);
    expect(innerW - videoBox.width).toBeLessThanOrEqual(1);
  });
});

describe('Settings modal mode separation', () => {
  it('opens pure API settings mode from top-right button and full settings center from sidebar/menu', () => {
    const apiOnly = resolveSettingsOpenState('storage', 'ai', 'apiOnly');
    expect(apiOnly).toEqual({
      showSettingsModal: true,
      settingsMode: 'apiOnly',
      settingsTab: 'ai'
    });

    // Even if another tab argument is passed in apiOnly mode, tab stays locked to 'ai'
    const apiOnlyForced = resolveSettingsOpenState('storage', 'display', 'apiOnly');
    expect(apiOnlyForced).toEqual({
      showSettingsModal: true,
      settingsMode: 'apiOnly',
      settingsTab: 'ai'
    });

    // Sidebar / Cmd+, opens full settings center with all tabs
    const centerStorage = resolveSettingsOpenState('ai', 'storage', 'center');
    expect(centerStorage).toEqual({
      showSettingsModal: true,
      settingsMode: 'center',
      settingsTab: 'storage'
    });

    // Switching tabs in center mode preserves center mode
    const centerDisplay = resolveSettingsOpenState('storage', 'display', 'center');
    expect(centerDisplay).toEqual({
      showSettingsModal: true,
      settingsMode: 'center',
      settingsTab: 'display'
    });
  });
});
