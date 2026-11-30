import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StudioController } from '../src/main/studio-controller';
import { LayoutMetrics } from '../src/shared/episode-parser';
import { clampTrimTime, parseTrimTimecode, roundTrimTime } from '../src/shared/trim-utils';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('Wave 5: Light/Dark Contrast, Responsive Layout, Drag-Drop & Polish', () => {
  it('[BUG-073/078] toggleQuickAppearance flips effective system theme in 1 click & UI tokens eliminate dark-only hexes', () => {
    const dir = makeTempDir('dc-w5-theme-');
    const ctrl = new StudioController({ storageRoot: dir });
    try {
      const base = ctrl.getSnapshot().displaySettings;
      ctrl.updateDisplaySettings({ ...base, appearance: '跟随系统' });
      // System is Light -> 1 click must jump straight to Dark
      const s1 = ctrl.toggleQuickAppearance(false);
      expect(s1.displaySettings.appearance).toBe('黑夜模式');

      ctrl.updateDisplaySettings({ ...base, appearance: '跟随系统' });
      // System is Dark -> 1 click must jump straight to Light
      const s2 = ctrl.toggleQuickAppearance(true);
      expect(s2.displaySettings.appearance).toBe('白天模式');
    } finally {
      ctrl.dispose();
      fs.rmSync(dir, { recursive: true, force: true });
    }

    const subtitlePanelSrc = fs.readFileSync(
      path.resolve('src/renderer/components/EffectsSubtitlePanel.tsx'),
      'utf8'
    );
    expect(subtitlePanelSrc).not.toContain('#E9D5FF');
    expect(subtitlePanelSrc).not.toContain('#D8B4FE');
    expect(subtitlePanelSrc).not.toContain('#C084FC');

    const fontCompSrc = fs.readFileSync(
      path.resolve('src/renderer/components/EffectsFontComponents.tsx'),
      'utf8'
    );
    expect(fontCompSrc).toContain("s.bgEnabled ? s.bgColor : 'var(--stage-bg)'");

    const cssSrc = fs.readFileSync(path.resolve('src/renderer/styles/global.css'), 'utf8');
    expect(cssSrc).toContain('.dc-select option');

    const mainIndexSrc = fs.readFileSync(path.resolve('src/main/index.ts'), 'utf8');
    expect(mainIndexSrc).toContain("initialDark ? '#0E1218' : '#F0F4F9'");
  });

  it('[BUG-074/077] LayoutMetrics handles Infinity/NaN safely & responsive layout invariants hold', () => {
    const resInf = LayoutMetrics.resolveSideWidths({
      storedLeft: Number.POSITIVE_INFINITY,
      storedRight: Number.POSITIVE_INFINITY,
      minLeft: 240,
      minRight: 300,
      maxBudget: 700
    });
    expect(Number.isFinite(resInf.left)).toBe(true);
    expect(Number.isFinite(resInf.right)).toBe(true);
    expect(resInf.left + resInf.right).toBeLessThanOrEqual(700);
    expect(resInf.left).toBeGreaterThanOrEqual(240);
    expect(resInf.right).toBeGreaterThanOrEqual(300);

    const resNaN = LayoutMetrics.resolveSideWidths({
      storedLeft: Number.NaN,
      storedRight: Number.NEGATIVE_INFINITY,
      minLeft: 240,
      minRight: 300,
      maxBudget: Number.NaN
    });
    expect(resNaN.left).toBe(240);
    expect(resNaN.right).toBe(300);

    const stitchSrc = fs.readFileSync(
      path.resolve('src/renderer/components/StitchWorkbench.tsx'),
      'utf8'
    );
    expect(stitchSrc).not.toContain('className="spin"');

    const projectsSrc = fs.readFileSync(
      path.resolve('src/renderer/components/MyProjectsView.tsx'),
      'utf8'
    );
    expect(projectsSrc).toContain('latestSidebarWidthRef');
    expect(projectsSrc).toContain('effectiveSidebarWidth');

    const effectsSrc = fs.readFileSync(
      path.resolve('src/renderer/components/EffectsWorkbench.tsx'),
      'utf8'
    );
    expect(effectsSrc).toContain('maxTimelineH');
  });

  it('[BUG-075] App.tsx global drag-drop guards Escape/dragleave, routes Effects image/audio & protects Projects view', () => {
    const appSrc = fs.readFileSync(path.resolve('src/renderer/App.tsx'), 'utf8');
    expect(appSrc).toContain('addEffectsLayerFromLocalPaths');
    expect(appSrc).toContain('isEffectsAssetDropPath');
    expect(appSrc).toContain('visibilitychange');
    expect(appSrc).toContain("state.activeModule === 'projects'");
    expect(appSrc).toContain('仅支持拖入本机磁盘文件');
  });

  it('[BUG-040/042/043/044] friendly media errors, atomic batch pool insert, Infinity trim clamp & 0-transcript guard', () => {
    const dir = makeTempDir('dc-w5-ctrl-');
    const ctrl = new StudioController({ storageRoot: dir });
    try {
      // BUG-040: sanitized media errors never leak pointer dumps or raw host paths
      const internal = ctrl as unknown as {
        formatFriendlyMediaError: (err: unknown, label?: string) => string;
        library: ReturnType<StudioController['getSnapshot']>['library'];
      };
      const moovMsg = internal.formatFriendlyMediaError(
        new Error('[mov,mp4,m4a @ 0x75d0c28000] moov atom not found /private/var/folders/xx/bad.mp4'),
        'bad.mp4'
      );
      expect(moovMsg).not.toContain('0x75d0c28000');
      expect(moovMsg).not.toContain('/private/var');
      expect(moovMsg).toContain('bad.mp4');

      const ctrlSrc = fs.readFileSync(path.resolve('src/main/studio-controller.ts'), 'utf8');
      expect(ctrlSrc).not.toContain('当前正有任务锁定中，暂无法');

      // BUG-042: atomic batch insert from shared stitch pool uses 1 single Undo step
      const snap0 = ctrl.getSnapshot();
      const slotID = snap0.library.projects[0].stitch.slots[0].id;
      internal.library.sharedStitchPool.push(
        {
          id: 'pool-1',
          name: '片头A',
          category: '到账证明',
          path: '/tmp/a.mp4',
          width: 1080,
          height: 1920,
          rawDuration: 5,
          trimStart: 0,
          trimEnd: 5,
          muted: false,
          note: '',
          createdAt: Date.now()
        },
        {
          id: 'pool-2',
          name: '片头B',
          category: '到账证明',
          path: '/tmp/b.mp4',
          width: 1080,
          height: 1920,
          rawDuration: 6,
          trimStart: 0,
          trimEnd: 6,
          muted: false,
          note: '',
          createdAt: Date.now()
        }
      );
      const afterBatch = ctrl.insertSharedPoolItemsToSlot(['pool-1', 'pool-2'], slotID);
      expect(afterBatch.library.projects[0].stitch.slots[0].items.length).toBe(2);
      // Single undo removes BOTH items atomically
      const afterUndo = ctrl.undoStitch();
      expect(afterUndo.library.projects[0].stitch.slots[0].items.length).toBe(0);

      // BUG-044: 0-transcript translateAllTranscribed reports honest Chinese prompt
      const transSnap = ctrl.translateAllTranscribed('zh', '中文');
      expect(transSnap.message).toContain('还没有已转写台词');
    } finally {
      ctrl.dispose();
      fs.rmSync(dir, { recursive: true, force: true });
    }

    // BUG-043: huge timecode "1e308" clamps to duration max instead of snapping back to 0
    const parsedHuge = parseTrimTimecode('1e308');
    expect(parsedHuge).toBe(Number.POSITIVE_INFINITY);
    expect(clampTrimTime(parsedHuge!, 0, 120)).toBe(120);
    expect(clampTrimTime(roundTrimTime(1e308), 0, 95)).toBe(95);
    expect(clampTrimTime(Number.NEGATIVE_INFINITY, 0, 95)).toBe(0);
    expect(clampTrimTime(Number.NaN, 5, 95)).toBe(5);

    // BUG-043/044 structural UI checks
    const leftRailSrc = fs.readFileSync(path.resolve('src/renderer/components/LeftRail.tsx'), 'utf8');
    expect(leftRailSrc).toContain('!p.archived && Boolean(p.lastError)');

    const stageSrc = fs.readFileSync(path.resolve('src/renderer/components/EffectsStage.tsx'), 'utf8');
    expect(stageSrc).toContain('activeDragCleanupRef.current?.()');
  });

  it('Adversarial closure (BUG-033/036/040/041/073/074/077/078): LayoutMetrics all-5 non-finite guards, import createProject issue, path redaction, SettingsModal decoupled seqs & capture Escape', () => {
    // 1. BUG-077: ALL 5 LayoutMetrics methods tolerate NaN / Infinity / 0 / negatives
    const box = LayoutMetrics.fittedVideoBox(Number.NaN, Number.POSITIVE_INFINITY, Number.NaN);
    expect(Number.isFinite(box.width) && Number.isFinite(box.height)).toBe(true);

    const minC = LayoutMetrics.effectsMinimumCenterWidth({
      totalWidth: Number.NaN,
      minLeft: Number.POSITIVE_INFINITY,
      minRight: -10,
      minCenter: Number.NaN
    });
    expect(Number.isFinite(minC) && minC > 0).toBe(true);

    const defSides = LayoutMetrics.effectsDefaultSideWidths({
      totalWidth: Number.POSITIVE_INFINITY,
      minLeft: 260,
      minRight: 300,
      minCenterWidth: Number.NaN
    });
    expect(Number.isFinite(defSides.left) && Number.isFinite(defSides.right)).toBe(true);

    const clampedDrag = LayoutMetrics.clampDragSideWidth({
      startWidth: Number.NaN,
      otherSideWidth: Number.POSITIVE_INFINITY,
      delta: Number.NaN,
      minWidth: 220,
      totalWidth: 1200,
      minCenterWidth: 320
    });
    expect(Number.isFinite(clampedDrag) && clampedDrag >= 220).toBe(true);

    // 2. BUG-040 & BUG-041: Unix/Windows path redaction & createProject during active import sets friendly issue
    const dir = makeTempDir('dc-w5-adv-');
    const ctrl = new StudioController({ storageRoot: dir });
    try {
      const internal = ctrl as unknown as {
        formatFriendlyMediaError: (err: unknown, label?: string) => string;
        importPhase: string;
      };
      const sanitized = internal.formatFriendlyMediaError(
        new Error('ENOENT: failed to read /Users/alice/Desktop/secret.mp4 and C:\\Users\\bob\\private.mov')
      );
      expect(sanitized).not.toContain('/Users/alice');
      expect(sanitized).not.toContain('C:\\Users\\bob');

      internal.importPhase = '正在扫描导入 3 个文件…';
      const snap = ctrl.createProject('冲突项目');
      expect(snap.issue.length).toBeGreaterThan(0);
    } finally {
      ctrl.dispose();
      fs.rmSync(dir, { recursive: true, force: true });
    }

    // 3. BUG-033 / BUG-036 / BUG-073 / BUG-074 / BUG-078 structural closure checks
    const settingsSrc = fs.readFileSync(path.resolve('src/renderer/components/SettingsModal.tsx'), 'utf8');
    expect(settingsSrc).toContain('openAIFetchLoadSeqRef');
    expect(settingsSrc).toContain('magpieFetchLoadSeqRef');
    expect(settingsSrc).toContain('clearCacheSeqRef');

    const modalsSrc = fs.readFileSync(path.resolve('src/renderer/components/Modals.tsx'), 'utf8');
    expect(modalsSrc).toContain('e.stopImmediatePropagation()');
    expect(modalsSrc).toContain('重试估算');

    const bundleModalSrc = fs.readFileSync(path.resolve('src/renderer/components/TemplateBundleModal.tsx'), 'utf8');
    expect(bundleModalSrc).not.toContain('className="spin"');
    expect(bundleModalSrc).toContain('className="dc-spin"');

    const cssSrc = fs.readFileSync(path.resolve('src/renderer/styles/global.css'), 'utf8');
    expect(cssSrc).toContain(":root[data-theme='light']");
    expect(cssSrc).toContain('--window-bg: #f0f4f9');

    const timelineSrc = fs.readFileSync(path.resolve('src/renderer/components/EffectsTimeline.tsx'), 'utf8');
    expect(timelineSrc).toContain("color: 'var(--fx-amber)'");
    expect(timelineSrc).toContain('mkTextColor');
  });
});
