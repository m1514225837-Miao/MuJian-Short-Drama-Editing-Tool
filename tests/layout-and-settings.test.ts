import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createBackdropDismissTracker } from '@shared/desktop-ui-utils';
import { LayoutMetrics } from '@shared/episode-parser';
import {
  buildMontageCandidates,
  candidateDuration,
  clampTargetSeconds,
  parseCustomTargetSeconds
} from '@shared/montage-engine';
import { normalizeWheelDeltaY, resolveSettingsOpenState } from '@shared/theme';
import { MONTAGE_TARGET_PRESETS } from '@shared/types';
import { createDefaultProject } from '../src/main/disk-and-secrets';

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

  it('re-computes tight-fit and allows inward border dragging after window expands from default 1360x840', () => {
    // 1. Initial tight-fit at default 1360x840 window (bodyWidth=1292, stageHeight=586)
    const initialMinCenter = LayoutMetrics.minimumCenterWidth({
      totalWidth: 1292,
      totalHeight: 756,
      stageHeight: 586,
      horizontalChrome: 34,
      videoWidth: 720,
      videoHeight: 1280,
      minLeft: 240,
      minRight: 300
    });
    const initialTight = LayoutMetrics.tightFitSideWidths({
      currentLeft: 280,
      currentRight: 350,
      minLeft: 240,
      minRight: 300,
      totalWidth: 1292,
      minCenterWidth: initialMinCenter
    });
    expect(1292 - initialTight.left - initialTight.right - 16).toBe(initialMinCenter);

    // 2. Window maximizes to ~1920x1020 (bodyWidth=1852, stageHeight=745)
    const expandedTotalW = 1852;
    const expandedStageH = 745;
    const expandedMinCenter = LayoutMetrics.minimumCenterWidth({
      totalWidth: expandedTotalW,
      totalHeight: 936,
      stageHeight: expandedStageH,
      horizontalChrome: 34,
      videoWidth: 720,
      videoHeight: 1280,
      minLeft: 240,
      minRight: 300
    });
    const resolvedAfterExpand = LayoutMetrics.resolveSideWidths({
      storedLeft: initialTight.left,
      storedRight: initialTight.right,
      minLeft: 240,
      minRight: 300,
      maxBudget: Math.max(540, expandedTotalW - expandedMinCenter - 16)
    });
    const expandedCenterW = expandedTotalW - resolvedAfterExpand.left - resolvedAfterExpand.right - 16;
    expect(expandedCenterW).toBeGreaterThan(expandedMinCenter + 12);

    // Dragging left edge inward must move smoothly right up to expandedMinCenter
    const draggedLeft = LayoutMetrics.clampDragSideWidth({
      startWidth: resolvedAfterExpand.left,
      otherSideWidth: resolvedAfterExpand.right,
      delta: 200,
      minWidth: 240,
      totalWidth: expandedTotalW,
      minCenterWidth: expandedMinCenter
    });
    expect(draggedLeft).toBe(resolvedAfterExpand.left + 200);

    // Clicking tight-fit again snaps center tightly to expanded full-height portrait video
    const expandedTight = LayoutMetrics.tightFitSideWidths({
      currentLeft: resolvedAfterExpand.left,
      currentRight: resolvedAfterExpand.right,
      minLeft: 240,
      minRight: 300,
      totalWidth: expandedTotalW,
      minCenterWidth: expandedMinCenter
    });
    const finalCenterW = expandedTotalW - expandedTight.left - expandedTight.right - 16;
    expect(finalCenterW).toBe(expandedMinCenter);
    const finalBox = LayoutMetrics.fittedVideoBox(finalCenterW - 34, expandedStageH, 9 / 16);
    expect(finalBox.height).toBe(expandedStageH);
    expect(finalCenterW - 34 - finalBox.width).toBeLessThanOrEqual(1);
  });

  it('keeps useElementSize ResizeObserver lifecycle paired inside a node-dependent effect (React 18 StrictMode safe)', () => {
    const src = fs.readFileSync(path.resolve('src/renderer/components/SplitHandles.tsx'), 'utf8');
    const hookStart = src.indexOf('export function useElementSize');
    const hookEnd = src.indexOf('interface AxisDragCallbacks');
    expect(hookStart).toBeGreaterThan(-1);
    expect(hookEnd).toBeGreaterThan(hookStart);
    const hookBody = src.slice(hookStart, hookEnd);

    // Must store attached DOM node in state and manage ResizeObserver setup+teardown in the same [node] effect
    expect(hookBody).toMatch(/useState<T \| null>\(null\)/);
    expect(hookBody).toMatch(/useIsomorphicLayoutEffect\(/);
    expect(hookBody).toMatch(/new ResizeObserver/);
    expect(hookBody).toMatch(/ro\.observe\(node\)/);
    expect(hookBody).toMatch(/ro\?\.disconnect\(\)/);
    expect(hookBody).toMatch(/window\.addEventListener\('resize', readNow\)/);
    expect(hookBody).toMatch(/window\.removeEventListener\('resize', readNow\)/);
    expect(hookBody).toMatch(/\},\s*\[node\]\);/);
    // Regression guard: never disconnect a callback-ref observer inside an empty-deps cleanup effect
    expect(hookBody).not.toMatch(/useEffect\(\(\)\s*=>\s*\{\s*return\s*\(\)\s*=>\s*\{\s*roRef\.current\?\.disconnect\(\)/);
  });

  it('gives EffectsWorkbench larger left/right defaults, compact center floor, and proportional 9:16 stage scaling', () => {
    // Default 1360x840 window (bodyWidth = 1292): wider left/right than legacy 336/340, compact center
    const minCenter1360 = LayoutMetrics.effectsMinimumCenterWidth({ totalWidth: 1292 });
    const def1360 = LayoutMetrics.effectsDefaultSideWidths({
      totalWidth: 1292,
      minCenterWidth: minCenter1360
    });
    const center1360 = 1292 - def1360.left - def1360.right - 16;
    expect(minCenter1360).toBe(296);
    expect(def1360.left).toBeGreaterThanOrEqual(480);
    expect(def1360.right).toBeGreaterThanOrEqual(440);
    expect(center1360).toBeGreaterThanOrEqual(minCenter1360);
    expect(center1360).toBeLessThanOrEqual(360);

    // Wide 1920x1080 window (bodyWidth = 1852): side panels scale generously while center stays compact
    const minCenter1920 = LayoutMetrics.effectsMinimumCenterWidth({ totalWidth: 1852 });
    const def1920 = LayoutMetrics.effectsDefaultSideWidths({
      totalWidth: 1852,
      minCenterWidth: minCenter1920
    });
    const center1920 = 1852 - def1920.left - def1920.right - 16;
    expect(minCenter1920).toBe(296);
    expect(def1920.left).toBeGreaterThanOrEqual(750);
    expect(def1920.right).toBeGreaterThanOrEqual(500);
    expect(center1920).toBeLessThanOrEqual(440);

    // Minimum 1100x680 window (bodyWidth = 1032): resolves cleanly without dipping below minCenterW
    const minCenter1100 = LayoutMetrics.effectsMinimumCenterWidth({ totalWidth: 1032 });
    const def1100 = LayoutMetrics.effectsDefaultSideWidths({
      totalWidth: 1032,
      minCenterWidth: minCenter1100
    });
    const center1100 = 1032 - def1100.left - def1100.right - 16;
    expect(def1100.left).toBeGreaterThanOrEqual(300);
    expect(def1100.right).toBeGreaterThanOrEqual(320);
    expect(center1100).toBeGreaterThanOrEqual(minCenter1100);

    // Dragging center down to minCenterW scales a tall 9:16 stage proportionally without distortion
    const narrowStageW = minCenter1920 - 16;
    const fitted = LayoutMetrics.fittedVideoBox(narrowStageW, 660, 9 / 16);
    expect(fitted.width).toBe(narrowStageW);
    expect(Math.abs(fitted.width / fitted.height - 9 / 16)).toBeLessThan(0.01);
  });

  it('uses dynamic auto-fill effects pool grid, fitted 9:16 stage box, and non-overlapping stage top bar in EffectsWorkbench', () => {
    const src = fs.readFileSync(path.resolve('src/renderer/components/EffectsWorkbench.tsx'), 'utf8');
    expect(src).toContain("gridTemplateColumns: 'repeat(auto-fill, minmax(132px, 1fr))'");
    expect(src).toContain('LayoutMetrics.effectsMinimumCenterWidth(');
    expect(src).toContain('LayoutMetrics.effectsDefaultSideWidths(');
    expect(src).toContain('LayoutMetrics.fittedVideoBox(stageSize.width, stageSize.height, 9 / 16)');
    expect(src).toContain('isWideStageHeader');
    expect(src).toContain("whiteSpace: 'nowrap'");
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

  it('normalizes wheel deltas across pixel, line, and page modes and wires SettingsModal wheel scrolling', () => {
    expect(normalizeWheelDeltaY(42, 0, 450)).toBe(42);
    expect(normalizeWheelDeltaY(-3, 1, 450)).toBe(-84);
    expect(normalizeWheelDeltaY(1, 2, 400)).toBe(340);
    expect(normalizeWheelDeltaY(1, 2, 100)).toBe(120);
    expect(normalizeWheelDeltaY(0, 0, 450)).toBe(0);
    expect(normalizeWheelDeltaY(Number.NaN, 0, 450)).toBe(0);

    const modalSrc = fs.readFileSync(path.resolve('src/renderer/components/SettingsModal.tsx'), 'utf8');
    expect(modalSrc).toContain("backdrop.addEventListener('wheel', onWheel, { passive: false })");
    expect(modalSrc).toContain("overscrollBehavior: 'contain'");
    expect(modalSrc).toContain('normalizeWheelDeltaY(');
    expect(modalSrc).toContain('bodyRef.current.scrollTop = 0');

    const cssSrc = fs.readFileSync(path.resolve('src/renderer/styles/global.css'), 'utf8');
    expect(cssSrc).toContain('.dc-modal-backdrop::before');
    expect(cssSrc).toContain('.dc-modal-backdrop > .dc-modal');
  });

  it('prevents modal backdrop dismiss when dragging text selection across modal boundaries', () => {
    const tracker = createBackdropDismissTracker();

    // 1. Drag starting inside modal (e.g. selecting text in input) and releasing on backdrop -> MUST NOT close
    tracker.onPointerDown({ isSelfTarget: false, button: 0, isPrimary: true });
    tracker.onPointerUp({ isSelfTarget: true, button: 0, isPrimary: true });
    expect(tracker.shouldDismissOnClick({ isSelfTarget: true })).toBe(false);

    // 2. Drag starting on backdrop and releasing inside modal -> MUST NOT close
    tracker.onPointerDown({ isSelfTarget: true, button: 0, isPrimary: true });
    tracker.onPointerUp({ isSelfTarget: false, button: 0, isPrimary: true });
    expect(tracker.shouldDismissOnClick({ isSelfTarget: true })).toBe(false);

    // 3. Secondary / middle button clicks on backdrop -> MUST NOT close
    tracker.onPointerDown({ isSelfTarget: true, button: 2, isPrimary: true });
    tracker.onPointerUp({ isSelfTarget: true, button: 2, isPrimary: true });
    expect(tracker.shouldDismissOnClick({ isSelfTarget: true })).toBe(false);

    tracker.onPointerDown({ isSelfTarget: true, button: 1, isPrimary: true });
    tracker.onPointerUp({ isSelfTarget: true, button: 1, isPrimary: true });
    expect(tracker.shouldDismissOnClick({ isSelfTarget: true })).toBe(false);

    // 4. Non-primary pointer -> MUST NOT close
    tracker.onPointerDown({ isSelfTarget: true, button: 0, isPrimary: false });
    tracker.onPointerUp({ isSelfTarget: true, button: 0, isPrimary: false });
    expect(tracker.shouldDismissOnClick({ isSelfTarget: true })).toBe(false);

    // 5. Pointer cancel after down on backdrop -> MUST NOT close
    tracker.onPointerDown({ isSelfTarget: true, button: 0, isPrimary: true });
    tracker.reset();
    expect(tracker.shouldDismissOnClick({ isSelfTarget: true })).toBe(false);

    // 6. Direct primary click starting AND ending on backdrop -> MUST close, then reset cleanly
    tracker.onPointerDown({ isSelfTarget: true, button: 0, isPrimary: true });
    tracker.onPointerUp({ isSelfTarget: true, button: 0, isPrimary: true });
    expect(tracker.shouldDismissOnClick({ isSelfTarget: true })).toBe(true);
    expect(tracker.shouldDismissOnClick({ isSelfTarget: true })).toBe(false);

    // 7. Regression guard: all renderer modals must use ModalBackdrop instead of raw dc-modal-backdrop with onClick
    const componentsDir = path.resolve('src/renderer/components');
    const componentFiles = fs
      .readdirSync(componentsDir)
      .filter((f) => f.endsWith('.tsx') && f !== 'ModalBackdrop.tsx');
    for (const file of componentFiles) {
      const src = fs.readFileSync(path.join(componentsDir, file), 'utf8');
      expect(src, `${file} should use ModalBackdrop instead of raw dc-modal-backdrop`).not.toContain(
        'dc-modal-backdrop'
      );
    }

    const settingsSrc = fs.readFileSync(path.join(componentsDir, 'SettingsModal.tsx'), 'utf8');
    expect(settingsSrc).toContain('<ModalBackdrop');
    expect(settingsSrc).toContain('onDismiss=');

    const backdropSrc = fs.readFileSync(path.join(componentsDir, 'ModalBackdrop.tsx'), 'utf8');
    expect(backdropSrc).toContain('onPointerDownCapture=');
    expect(backdropSrc).toContain('onPointerUpCapture=');
    expect(backdropSrc).toContain('createBackdropDismissTracker');
  });
});

describe('Montage target duration presets & small-duration packing', () => {
  it('offers short-duration presets without 90s/120s and wires MontageWorkbench to shared presets', () => {
    expect(MONTAGE_TARGET_PRESETS).toEqual([5, 10, 15, 20, 30, 45, 60]);
    expect(MONTAGE_TARGET_PRESETS).not.toContain(90);
    expect(MONTAGE_TARGET_PRESETS).not.toContain(120);

    const workbenchSrc = fs.readFileSync(
      path.resolve('src/renderer/components/MontageWorkbench.tsx'),
      'utf8'
    );
    expect(workbenchSrc).toContain('MONTAGE_TARGET_PRESETS.map');
    expect(workbenchSrc).toContain('parseCustomTargetSeconds(customTargetInput)');
    expect(workbenchSrc).not.toContain('[30, 45, 60, 90, 120]');
  });

  it('parses and clamps small custom target durations cleanly', () => {
    expect(parseCustomTargetSeconds('1')).toBe(1);
    expect(parseCustomTargetSeconds('3')).toBe(3);
    expect(parseCustomTargetSeconds('5s')).toBe(5);
    expect(parseCustomTargetSeconds(' 8秒 ')).toBe(8);
    expect(parseCustomTargetSeconds('12.5S')).toBe(12.5);
    expect(parseCustomTargetSeconds('600')).toBe(600);

    expect(parseCustomTargetSeconds('')).toBeNull();
    expect(parseCustomTargetSeconds('0')).toBeNull();
    expect(parseCustomTargetSeconds('-5')).toBeNull();
    expect(parseCustomTargetSeconds('601')).toBeNull();
    expect(parseCustomTargetSeconds('abc')).toBeNull();

    expect(clampTargetSeconds(5)).toBe(5);
    expect(clampTargetSeconds(0.2)).toBe(1);
    expect(clampTargetSeconds(999)).toBe(600);
    expect(clampTargetSeconds(Number.NaN)).toBe(30);
  });

  it('falls back to shortest highlights instead of much longer clips when target is very small', () => {
    const proj = createDefaultProject('ShortTargetTest');
    proj.target = 5;
    proj.sources = [
      {
        id: 'SRC-1',
        path: '/tmp/ep01.mp4',
        hash: 'f1-100-1',
        duration: 90,
        width: 720,
        height: 1280,
        tracks: [{ index: 0, name: 'eng', isDefault: true }],
        audio: 0,
        episode: 1,
        forcedLanguage: '',
        segments: [],
        languages: ['en'],
        through: 90,
        proposed: null,
        visualThrough: 90,
        reviewed: [],
        highlights: [
          {
            id: 'C-LONG',
            source: 'SRC-1',
            pick: { start: 0, end: 22, kind: '爽点', reason: '长高能片段', score: 98, role: 'climax' }
          },
          {
            id: 'C-MID',
            source: 'SRC-1',
            pick: { start: 30, end: 44, kind: '冲突', reason: '中段冲突', score: 94, role: 'conflict' }
          },
          {
            id: 'C-SHORT',
            source: 'SRC-1',
            pick: { start: 50, end: 56, kind: '钩子', reason: '短强钩子', score: 88, role: 'hook' }
          }
        ],
        error: null,
        voiceCost: 0,
        bailianTask: null,
        aiCost: 0,
        inputTokens: 0,
        outputTokens: 0,
        analysisRevision: 0,
        displaySuffix: ''
      }
    ];

    const cands5s = buildMontageCandidates(proj, 0, null);
    expect(cands5s.length).toBeGreaterThan(0);
    for (const c of cands5s) {
      expect(candidateDuration(c)).toBeCloseTo(6, 1);
    }

    proj.target = 15;
    const cands15s = buildMontageCandidates(proj, 0, null);
    expect(cands15s.length).toBeGreaterThan(0);
    for (const c of cands15s) {
      expect(candidateDuration(c)).toBeLessThanOrEqual(15.05);
    }
  });
});
