import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildActiveWorkCloseDialogSpec,
  buildTrayMenuItems,
  buildTrayTooltip,
  DesktopLifecycleCoordinator,
  truncateTrayText,
  type ActiveWorkDialogSpec,
  type ActiveWorkSummary,
  type DesktopLifecycleHost,
  type TrayMenuItemSpec
} from '../src/main/tray-and-lifecycle';
import { DualLaneQueueCoordinator } from '../src/main/task-queue-runner';
import { resolveAppIconPath, resolveTrayIconPath } from '../src/main/paths';
import { StudioController } from '../src/main/studio-controller';

interface HarnessOptions {
  platform?: NodeJS.Platform;
  trayAvailable?: boolean;
  menuThrottleMs?: number;
  initialSummary?: ActiveWorkSummary;
  initialWindow?: { exists: boolean; visible: boolean; minimized: boolean };
}

function createCoordinatorHarness(options: HarnessOptions = {}) {
  let summary: ActiveWorkSummary = options.initialSummary ?? {
    count: 0,
    phase: '',
    progressFraction: null
  };
  let winState = options.initialWindow ?? {
    exists: true,
    visible: true,
    minimized: false
  };
  let trayAvailable = options.trayAvailable ?? true;

  let nextDialogResponse: number | (() => Promise<number>) = 0;
  const dialogSpecs: ActiveWorkDialogSpec[] = [];
  const trayMenuUpdates: Array<{ items: TrayMenuItemSpec[]; tooltip: string }> = [];
  const taskbarUpdates: Array<{ count: number; fraction: number | null }> = [];
  const callLog: string[] = [];

  const host: DesktopLifecycleHost = {
    platform: options.platform ?? 'win32',
    getActiveWorkSummary: () => summary,
    isTrayAvailable: () => trayAvailable,
    getWindowState: () => ({ ...winState }),
    showAndFocusWindow: vi.fn(() => {
      callLog.push('showAndFocusWindow');
      winState = { exists: true, visible: true, minimized: false };
    }),
    hideWindow: vi.fn(() => {
      callLog.push('hideWindow');
      winState = { ...winState, visible: false };
    }),
    closeWindowNow: vi.fn(() => {
      callLog.push('closeWindowNow');
      // Simulate Electron emitting close event synchronously on win.close()
      let prevented = false;
      coordinator.handleWindowClose(() => {
        prevented = true;
      });
      if (!prevented) {
        winState = { exists: false, visible: false, minimized: false };
        coordinator.onWindowClosed();
      }
    }),
    quitAppNow: vi.fn(() => {
      callLog.push('quitAppNow');
      let quitPrevented = false;
      coordinator.handleBeforeQuit(() => {
        quitPrevented = true;
      });
      if (!quitPrevented && winState.exists) {
        let closePrevented = false;
        coordinator.handleWindowClose(() => {
          closePrevented = true;
        });
        if (!closePrevented) {
          winState = { exists: false, visible: false, minimized: false };
        }
      }
    }),
    cancelAllBackgroundWork: vi.fn(() => {
      callLog.push('cancelAllBackgroundWork');
      summary = { count: 0, phase: '', progressFraction: null };
      coordinator.syncStatus();
    }),
    settleRenderSessions: vi.fn(() => {
      callLog.push('settleRenderSessions');
    }),
    openSettings: vi.fn(() => {
      callLog.push('openSettings');
      winState = { exists: true, visible: true, minimized: false };
    }),
    showConfirmDialog: vi.fn(async (spec) => {
      callLog.push(`showConfirmDialog:${spec.buttons.length}`);
      dialogSpecs.push(spec);
      if (typeof nextDialogResponse === 'function') {
        return await nextDialogResponse();
      }
      return nextDialogResponse;
    }),
    applyTrayMenu: vi.fn((items, tooltip) => {
      trayMenuUpdates.push({ items, tooltip });
    }),
    applyTaskbarProgress: vi.fn((count, fraction) => {
      taskbarUpdates.push({ count, fraction });
    }),
    notifyMinimizedToTray: vi.fn((count) => {
      callLog.push(`notifyMinimizedToTray:${count}`);
    }),
    notifyBackgroundWorkCompleted: vi.fn(() => {
      callLog.push('notifyBackgroundWorkCompleted');
    }),
    destroyTray: vi.fn(() => {
      callLog.push('destroyTray');
      trayAvailable = false;
    }),
    menuThrottleMs: options.menuThrottleMs ?? 0
  };

  const coordinator = new DesktopLifecycleCoordinator(host);

  return {
    coordinator,
    host,
    dialogSpecs,
    trayMenuUpdates,
    taskbarUpdates,
    callLog,
    setSummary: (next: ActiveWorkSummary) => {
      summary = next;
    },
    setWindowState: (next: { exists: boolean; visible: boolean; minimized: boolean }) => {
      winState = next;
    },
    setTrayAvailable: (available: boolean) => {
      trayAvailable = available;
    },
    setDialogResponse: (resp: number | (() => Promise<number>)) => {
      nextDialogResponse = resp;
    }
  };
}

describe('tray tooltip & right-click menu builders', () => {
  it('truncates text cleanly and keeps Windows tray tooltip under 128 chars', () => {
    expect(truncateTrayText('  第一行\n\t第二行  ', 20)).toBe('第一行 第二行');
    expect(truncateTrayText('一二三四五六七八九十', 5)).toBe('一二三四…');

    expect(buildTrayTooltip({ activeWorkCount: 0, activePhase: '' })).toBe(
      '幕剪 · 竖屏短剧剪辑台'
    );

    const longPhase = '正在导出第 1 集到第 200 集高码率混剪成片：' + '超长文件名片段'.repeat(25);
    const tip = buildTrayTooltip({ activeWorkCount: 3, activePhase: longPhase });
    expect(tip).toContain('幕剪 · 后台运行中（3 个任务）');
    expect(Array.from(tip).length).toBeLessThanOrEqual(120);
  });

  it('builds dynamic tray menu reflecting busy state and window visibility', () => {
    const idleVisible = buildTrayMenuItems({
      activeWorkCount: 0,
      activePhase: '',
      windowExists: true,
      windowVisible: true,
      windowMinimized: false,
      platform: 'win32'
    });
    expect(idleVisible.find((i) => i.id === 'status')).toMatchObject({
      label: '幕剪 · 就绪',
      enabled: false
    });
    expect(idleVisible.find((i) => i.id === 'phase')).toBeUndefined();
    expect(idleVisible.find((i) => i.id === 'toggle-window')).toMatchObject({
      label: '隐藏到系统托盘',
      action: 'toggle-window'
    });
    expect(idleVisible.find((i) => i.id === 'open-settings')).toMatchObject({
      label: '设置…',
      action: 'open-settings'
    });
    expect(idleVisible.find((i) => i.id === 'quit')).toMatchObject({
      label: '退出 幕剪',
      action: 'quit'
    });

    const busyHidden = buildTrayMenuItems({
      activeWorkCount: 2,
      activePhase: '正在导出特效成片 (3/8)…',
      windowExists: true,
      windowVisible: false,
      windowMinimized: false,
      platform: 'darwin'
    });
    expect(busyHidden.find((i) => i.id === 'status')).toMatchObject({
      label: '后台运行中（2 个任务）',
      enabled: false
    });
    expect(busyHidden.find((i) => i.id === 'phase')).toMatchObject({
      label: '  正在导出特效成片 (3/8)…',
      enabled: false
    });
    expect(busyHidden.find((i) => i.id === 'toggle-window')).toMatchObject({
      label: '显示主窗口',
      action: 'toggle-window'
    });

    const minimized = buildTrayMenuItems({
      activeWorkCount: 0,
      activePhase: '',
      windowExists: true,
      windowVisible: true,
      windowMinimized: true,
      platform: 'win32'
    });
    expect(minimized.find((i) => i.id === 'toggle-window')?.label).toBe('显示主窗口');
  });

  it('builds platform-aware confirmation dialogs with graceful fallback when tray unavailable', () => {
    const winClose = buildActiveWorkCloseDialogSpec({
      activeCount: 2,
      intent: 'close-window',
      trayAvailable: true,
      platform: 'win32'
    });
    expect(winClose.buttons).toEqual(['最小化到托盘继续运行', '中止任务并退出', '继续留在前台']);
    expect(winClose.mapResponse(0)).toBe('minimize-to-tray');
    expect(winClose.mapResponse(1)).toBe('abort-and-proceed');
    expect(winClose.mapResponse(2)).toBe('stay');

    const macClose = buildActiveWorkCloseDialogSpec({
      activeCount: 1,
      intent: 'close-window',
      trayAvailable: true,
      platform: 'darwin'
    });
    expect(macClose.buttons).toEqual(['最小化到托盘继续运行', '中止任务并关闭', '继续留在前台']);

    const macQuit = buildActiveWorkCloseDialogSpec({
      activeCount: 1,
      intent: 'quit-app',
      trayAvailable: true,
      platform: 'darwin'
    });
    expect(macQuit.buttons).toEqual(['最小化到托盘继续运行', '中止任务并退出', '取消']);

    const noTray = buildActiveWorkCloseDialogSpec({
      activeCount: 1,
      intent: 'close-window',
      trayAvailable: false,
      platform: 'linux'
    });
    expect(noTray.buttons).toEqual(['继续留在后台执行', '中止任务并退出']);
    expect(noTray.mapResponse(0)).toBe('stay');
    expect(noTray.mapResponse(1)).toBe('abort-and-proceed');
  });
});

describe('DesktopLifecycleCoordinator', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('allows immediate close when no background tasks are active', () => {
    const h = createCoordinatorHarness();
    const prevent = vi.fn();
    expect(h.coordinator.handleWindowClose(prevent)).toBe(false);
    expect(prevent).not.toHaveBeenCalled();
    expect(h.host.showConfirmDialog).not.toHaveBeenCalled();
  });

  it('minimizes window to tray on busy close (choice 0) and notifies only once', async () => {
    const h = createCoordinatorHarness({
      platform: 'win32',
      initialSummary: { count: 2, phase: '正在批量导出 (1/5)', progressFraction: 0.2 }
    });
    h.setDialogResponse(0);

    const prevent = vi.fn();
    expect(h.coordinator.handleWindowClose(prevent)).toBe(true);
    expect(prevent).toHaveBeenCalledTimes(1);

    await vi.waitFor(() => {
      expect(h.host.hideWindow).toHaveBeenCalledTimes(1);
    });
    expect(h.coordinator.isHiddenToTray).toBe(true);
    expect(h.host.notifyMinimizedToTray).toHaveBeenCalledTimes(1);
    expect(h.host.notifyMinimizedToTray).toHaveBeenCalledWith(2);
    expect(h.trayMenuUpdates.at(-1)?.items.find((i) => i.id === 'toggle-window')?.label).toBe(
      '显示主窗口'
    );

    // Restore from tray and close->minimize a second time: should NOT re-notify
    h.coordinator.showWindowFromTray();
    expect(h.coordinator.isHiddenToTray).toBe(false);

    h.coordinator.handleWindowClose(vi.fn());
    await vi.waitFor(() => {
      expect(h.host.hideWindow).toHaveBeenCalledTimes(2);
    });
    expect(h.host.notifyMinimizedToTray).toHaveBeenCalledTimes(1);
  });

  it('aborts tasks and exits on Windows busy close (choice 1) without bogus completion alert', async () => {
    const h = createCoordinatorHarness({
      platform: 'win32',
      initialSummary: { count: 1, phase: 'AI 分析中 (2/4)', progressFraction: 0.5 }
    });
    h.coordinator.syncStatus({ immediate: true });
    h.setDialogResponse(1);

    const prevent = vi.fn();
    h.coordinator.handleWindowClose(prevent);
    expect(prevent).toHaveBeenCalledTimes(1);

    await vi.waitFor(() => {
      expect(h.host.quitAppNow).toHaveBeenCalledTimes(1);
    });
    expect(h.host.settleRenderSessions).toHaveBeenCalledTimes(1);
    expect(h.host.cancelAllBackgroundWork).toHaveBeenCalledTimes(1);
    expect(h.host.notifyBackgroundWorkCompleted).not.toHaveBeenCalled();

    // Subsequent close / before-quit pass through cleanly without re-prompting
    const nextPrevent = vi.fn();
    expect(h.coordinator.handleBeforeQuit(nextPrevent)).toBe(false);
    expect(h.coordinator.handleWindowClose(nextPrevent)).toBe(false);
    expect(nextPrevent).not.toHaveBeenCalled();
  });

  it('aborts tasks and closes window (keeping app alive) on macOS busy close (DESK-003)', async () => {
    const h = createCoordinatorHarness({
      platform: 'darwin',
      initialSummary: { count: 1, phase: '正在转码视频…', progressFraction: null }
    });
    h.setDialogResponse(1);

    h.coordinator.handleWindowClose(vi.fn());
    await vi.waitFor(() => {
      expect(h.host.closeWindowNow).toHaveBeenCalledTimes(1);
    });

    expect(h.host.cancelAllBackgroundWork).toHaveBeenCalledTimes(1);
    expect(h.host.quitAppNow).not.toHaveBeenCalled();
    expect(h.host.getWindowState().exists).toBe(false);
    expect(h.coordinator.quitting).toBe(false);
  });

  it('keeps window open and tasks running when user chooses stay (choice 2)', async () => {
    const h = createCoordinatorHarness({
      platform: 'win32',
      initialSummary: { count: 1, phase: '导出中', progressFraction: 0.4 }
    });
    h.setDialogResponse(2);

    h.coordinator.handleWindowClose(vi.fn());
    await vi.waitFor(() => {
      expect(h.host.showConfirmDialog).toHaveBeenCalledTimes(1);
    });

    expect(h.host.hideWindow).not.toHaveBeenCalled();
    expect(h.host.cancelAllBackgroundWork).not.toHaveBeenCalled();
    expect(h.host.quitAppNow).not.toHaveBeenCalled();
    expect(h.coordinator.isHiddenToTray).toBe(false);
  });

  it('prevents duplicate stacked confirm dialogs on rapid close / Cmd+Q presses', async () => {
    const h = createCoordinatorHarness({
      platform: 'darwin',
      initialSummary: { count: 1, phase: '分析中', progressFraction: 0.3 }
    });
    let resolveDialog!: (val: number) => void;
    h.setDialogResponse(
      () =>
        new Promise<number>((resolve) => {
          resolveDialog = resolve;
        })
    );

    const p1 = vi.fn();
    const p2 = vi.fn();
    const p3 = vi.fn();
    expect(h.coordinator.handleBeforeQuit(p1)).toBe(true);
    expect(h.coordinator.handleBeforeQuit(p2)).toBe(true);
    expect(h.coordinator.handleWindowClose(p3)).toBe(true);

    expect(p1).toHaveBeenCalledTimes(1);
    expect(p2).toHaveBeenCalledTimes(1);
    expect(p3).toHaveBeenCalledTimes(1);
    expect(h.host.showConfirmDialog).toHaveBeenCalledTimes(1);

    resolveDialog(2);
    await vi.waitFor(() => {
      expect(h.coordinator.quitting).toBe(false);
    });
  });

  it('restores hidden window before showing quit confirmation when quitting from tray while busy', async () => {
    const h = createCoordinatorHarness({
      platform: 'win32',
      initialSummary: { count: 2, phase: '导出中 (1/2)', progressFraction: 0.5 }
    });
    h.coordinator.hideWindowToTray(false);
    expect(h.coordinator.isHiddenToTray).toBe(true);

    // First user picks "最小化到托盘继续运行" -> hides back to tray & cancels quit
    h.setDialogResponse(0);
    h.coordinator.requestQuit();
    await vi.waitFor(() => {
      expect(h.callLog).toContain('showAndFocusWindow');
      expect(h.callLog.filter((c) => c === 'hideWindow').length).toBe(2);
    });
    expect(h.callLog.indexOf('showAndFocusWindow')).toBeLessThan(
      h.callLog.indexOf('showConfirmDialog:3')
    );
    expect(h.coordinator.quitting).toBe(false);
    expect(h.coordinator.isHiddenToTray).toBe(true);

    // Then user picks "中止任务并退出" -> cancels work and quits without bogus completion notification
    h.setDialogResponse(1);
    h.coordinator.requestQuit();
    await vi.waitFor(() => {
      expect(h.host.quitAppNow).toHaveBeenCalledTimes(1);
    });
    expect(h.host.cancelAllBackgroundWork).toHaveBeenCalledTimes(1);
    expect(h.host.notifyBackgroundWorkCompleted).not.toHaveBeenCalled();
  });

  it('handles tray menu actions (toggle-window, open-settings, quit when idle) and primary click', () => {
    const h = createCoordinatorHarness({ platform: 'win32' });

    // Foreground visible -> hides without minimize-for-background-work notification
    h.coordinator.handleTrayAction('toggle-window');
    expect(h.host.hideWindow).toHaveBeenCalledTimes(1);
    expect(h.host.notifyMinimizedToTray).not.toHaveBeenCalled();
    expect(h.coordinator.isHiddenToTray).toBe(true);

    // Primary click restores window
    h.coordinator.handleTrayPrimaryClick();
    expect(h.host.showAndFocusWindow).toHaveBeenCalledTimes(1);
    expect(h.coordinator.isHiddenToTray).toBe(false);

    // Hide again, then open settings restores and triggers openSettings
    h.coordinator.handleTrayAction('toggle-window');
    h.coordinator.handleTrayAction('open-settings');
    expect(h.host.openSettings).toHaveBeenCalledTimes(1);
    expect(h.coordinator.isHiddenToTray).toBe(false);

    // Idle quit exits immediately without confirmation dialog
    h.coordinator.handleTrayAction('quit');
    expect(h.host.showConfirmDialog).not.toHaveBeenCalled();
    expect(h.host.quitAppNow).toHaveBeenCalledTimes(1);
  });

  it('emits completion notification only when busy->idle happens while hidden in tray', () => {
    const h = createCoordinatorHarness({
      platform: 'win32',
      initialSummary: { count: 1, phase: '导出中 (1/2)', progressFraction: 0.5 }
    });
    h.coordinator.syncStatus({ immediate: true });

    // Busy -> idle while visible: no completion notification
    h.setSummary({ count: 0, phase: '', progressFraction: null });
    h.coordinator.syncStatus({ immediate: true });
    expect(h.host.notifyBackgroundWorkCompleted).not.toHaveBeenCalled();

    // Start new work, minimize to tray, then complete -> notifies exactly once
    h.setSummary({ count: 1, phase: '导出中 (1/1)', progressFraction: 0.8 });
    h.coordinator.syncStatus({ immediate: true });
    h.coordinator.hideWindowToTray(false);

    h.setSummary({ count: 0, phase: '', progressFraction: null });
    h.coordinator.syncStatus({ immediate: true });
    h.coordinator.syncStatus({ immediate: true });
    expect(h.host.notifyBackgroundWorkCompleted).toHaveBeenCalledTimes(1);
  });

  it('throttles and deduplicates tray menu rebuilds while keeping taskbar progress responsive', () => {
    vi.useFakeTimers();
    const h = createCoordinatorHarness({
      platform: 'win32',
      menuThrottleMs: 1000,
      initialSummary: { count: 1, phase: '步骤 1 (1/10)', progressFraction: 0.1 }
    });

    // First sync runs immediately
    h.coordinator.syncStatus({ immediate: true });
    expect(h.trayMenuUpdates).toHaveLength(1);
    expect(h.taskbarUpdates).toHaveLength(1);

    // Same signature does not trigger rebuild
    h.coordinator.syncStatus({ immediate: true });
    expect(h.trayMenuUpdates).toHaveLength(1);

    // Rapid progress ticks within throttle window coalesce tray menu rebuilds
    h.setSummary({ count: 1, phase: '步骤 2 (2/10)', progressFraction: 0.2 });
    h.coordinator.syncStatus();
    h.setSummary({ count: 1, phase: '步骤 3 (3/10)', progressFraction: 0.3 });
    h.coordinator.syncStatus();
    h.setSummary({ count: 1, phase: '步骤 4 (4/10)', progressFraction: 0.4 });
    h.coordinator.syncStatus();

    expect(h.trayMenuUpdates).toHaveLength(1);
    expect(h.taskbarUpdates.at(-1)).toEqual({ count: 1, fraction: 0.4 });

    // After throttle interval elapses, trailing menu sync applies latest phase
    vi.advanceTimersByTime(1050);
    expect(h.trayMenuUpdates).toHaveLength(2);
    expect(h.trayMenuUpdates[1].tooltip).toContain('步骤 4 (4/10)');

    // Dispose cleans up tray and ignores further updates
    h.coordinator.dispose();
    expect(h.host.destroyTray).toHaveBeenCalledTimes(1);
    h.setSummary({ count: 0, phase: '', progressFraction: null });
    h.coordinator.syncStatus({ immediate: true });
    expect(h.trayMenuUpdates).toHaveLength(2);
  });

  it('degrades gracefully when system tray is unavailable', async () => {
    const h = createCoordinatorHarness({
      platform: 'linux',
      trayAvailable: false,
      initialSummary: { count: 1, phase: '下载模型中…', progressFraction: 0.6 }
    });
    h.coordinator.syncStatus({ immediate: true });
    expect(h.host.applyTrayMenu).not.toHaveBeenCalled();
    expect(h.taskbarUpdates.at(-1)).toEqual({ count: 1, fraction: 0.6 });

    h.setDialogResponse(0);
    h.coordinator.handleWindowClose(vi.fn());
    await vi.waitFor(() => {
      expect(h.dialogSpecs).toHaveLength(1);
    });
    expect(h.dialogSpecs[0].buttons).toHaveLength(2);
    expect(h.host.hideWindow).not.toHaveBeenCalled();
  });
});

describe('DualLaneQueueCoordinator.cancelAllJobs & StudioController tray summary', () => {
  it('cancels running and queued jobs without permanently disposing the queue coordinator', async () => {
    const samplePayload: import('../src/shared/types').QueuedJobKind = {
      kind: 'exportSingle',
      clips: [],
      sourcesSnapshot: [],
      destination: '/tmp/out.mp4',
      styleLabel: '默认',
      resolution: '1080×1920 高清竖屏'
    };
    const queue: import('../src/shared/types').QueuedJob[] = [
      {
        id: 'job-1',
        projectID: 'p1',
        projectName: '测试项目',
        title: '导出任务 1',
        lane: 'render',
        payload: samplePayload
      },
      {
        id: 'job-2',
        projectID: 'p1',
        projectName: '测试项目',
        title: '导出任务 2',
        lane: 'render',
        payload: samplePayload
      }
    ];

    let job1Started!: () => void;
    const job1StartedPromise = new Promise<void>((r) => {
      job1Started = r;
    });
    let job1Aborted = false;
    const executedIds: string[] = [];
    const cancelledIds: string[] = [];

    const runner = new DualLaneQueueCoordinator({
      getQueue: () => queue,
      executeJob: async (job, _lane, signal) => {
        executedIds.push(job.id);
        if (job.id === 'job-1') {
          job1Started();
          await new Promise<void>((_resolve, reject) => {
            signal.addEventListener('abort', () => {
              job1Aborted = true;
              reject(new DOMException('任务已取消', 'AbortError'));
            });
          });
        }
      },
      onJobError: (job, _lane, _err, isCancel) => {
        if (isCancel) cancelledIds.push(job.id);
      },
      onStructureChanged: () => {}
    });

    runner.startIfNeeded();
    await job1StartedPromise;
    expect(runner.isJobRunning('job-1')).toBe(true);
    expect(queue).toHaveLength(2);

    const affected = runner.cancelAllJobs();
    expect(affected).toBe(2);

    await vi.waitFor(() => {
      expect(job1Aborted).toBe(true);
      expect(runner.isJobRunning('job-1')).toBe(false);
      expect(queue).toHaveLength(0);
    });
    expect(executedIds).toEqual(['job-1']);
    expect(cancelledIds).toEqual(['job-1']);

    // Queue remains usable for future jobs (critical for macOS close-window -> reopen)
    queue.push({
      id: 'job-3',
      projectID: 'p1',
      projectName: '测试项目',
      title: '后续导出任务 3',
      lane: 'render',
      payload: samplePayload
    });
    runner.startIfNeeded();
    await vi.waitFor(() => {
      expect(executedIds).toEqual(['job-1', 'job-3']);
      expect(queue).toHaveLength(0);
    });
    runner.abortAll();
  });

  it('extracts active background status summary and cancels cleanly in StudioController', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dramacut-tray-ctrl-'));
    const prevStorage = process.env.DRAMACUT_STORAGE_ROOT;
    process.env.DRAMACUT_STORAGE_ROOT = tmpRoot;
    let ctrl: StudioController | null = null;
    try {
      ctrl = new StudioController({ enforceStrictPathGrants: false });
      expect(ctrl.getActiveBackgroundStatusSummary()).toEqual({
        count: 0,
        phase: '',
        progressFraction: null
      });

      // Verify ratio progress fraction parsing from importPhase
      ctrl.importingProjectID = 'proj-test-1';
      ctrl.importPhase = '正在导入剧集素材 (3/10)…';
      const summaryImport = ctrl.getActiveBackgroundStatusSummary();
      expect(summaryImport.count).toBe(1);
      expect(summaryImport.phase).toBe('正在导入剧集素材 (3/10)…');
      expect(summaryImport.progressFraction).toBeCloseTo(0.3, 4);

      // Verify byte progress fraction parsing from whisperDownload
      ctrl.importingProjectID = null;
      ctrl.importPhase = '';
      ctrl.whisperDownload = {
        model: 'ggml-small.bin',
        written: 250,
        expected: 1000,
        source: 'mirror'
      };
      const summaryDl = ctrl.getActiveBackgroundStatusSummary();
      expect(summaryDl.count).toBe(1);
      expect(summaryDl.phase).toContain('ggml-small.bin');
      expect(summaryDl.progressFraction).toBeCloseTo(0.25, 4);

      // Verify safe non-disposing cancellation
      const auxAbort = new AbortController();
      (
        ctrl as unknown as { activeAuxiliaryAbortControllers: Set<AbortController> }
      ).activeAuxiliaryAbortControllers.add(auxAbort);
      expect(() => ctrl!.cancelAllBackgroundWork()).not.toThrow();
      expect(auxAbort.signal.aborted).toBe(true);
    } finally {
      ctrl?.dispose();
      if (prevStorage === undefined) {
        delete process.env.DRAMACUT_STORAGE_ROOT;
      } else {
        process.env.DRAMACUT_STORAGE_ROOT = prevStorage;
      }
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe('Tray icon assets, packaging & main-process wiring invariants', () => {
  it('resolves platform-specific tray and app icon paths on disk', () => {
    const appIcon = resolveAppIconPath();
    const winTray = resolveTrayIconPath('win32');
    const macTray = resolveTrayIconPath('darwin');
    const linuxTray = resolveTrayIconPath('linux');

    expect(appIcon).toBeTruthy();
    expect(fs.existsSync(appIcon!)).toBe(true);
    expect(winTray?.endsWith('icon.ico')).toBe(true);
    expect(fs.existsSync(winTray!)).toBe(true);
    expect(macTray?.endsWith('icon.png')).toBe(true);
    expect(fs.existsSync(macTray!)).toBe(true);
    expect(linuxTray?.endsWith('icon.png')).toBe(true);
  });

  it('bundles tray icons in electron-builder.yml extraResources and wires lifecycle in main/index.ts', () => {
    const root = path.resolve(__dirname, '..');
    const builderYml = fs.readFileSync(path.join(root, 'electron-builder.yml'), 'utf8');
    expect(builderYml).toContain('from: resources/icons');
    expect(builderYml).toContain('icon.png');
    expect(builderYml).toContain('icon.ico');
    expect(builderYml).toContain('afterPack: scripts/after-pack-common.cjs');

    const mainIndex = fs.readFileSync(path.join(root, 'src/main/index.ts'), 'utf8');
    expect(mainIndex).toContain('new Tray(');
    expect(mainIndex).toContain('DesktopLifecycleCoordinator');
    expect(mainIndex).toContain("app.on('before-quit'");
    expect(mainIndex).toContain('showAndFocusMainWindow()');
    expect(mainIndex).toContain('backgroundThrottling: false');
    expect(mainIndex).toContain("powerSaveBlocker.start('prevent-app-suspension')");
    expect(mainIndex).toContain("label: '重新加载界面'");
  });
});
