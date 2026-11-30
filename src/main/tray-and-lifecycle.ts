export type CloseActionOutcome = 'minimize-to-tray' | 'abort-and-proceed' | 'stay';

export interface ActiveWorkSummary {
  count: number;
  phase: string;
  progressFraction: number | null;
  hasFailure?: boolean;
}

export interface TrayStatusState {
  activeWorkCount: number;
  activePhase: string;
  windowExists: boolean;
  windowVisible: boolean;
  windowMinimized: boolean;
  platform: NodeJS.Platform;
}

export interface TrayMenuItemSpec {
  id: string;
  type: 'normal' | 'separator';
  label?: string;
  enabled?: boolean;
  action?: 'toggle-window' | 'open-settings' | 'quit';
}

export interface ActiveWorkDialogSpec {
  title: string;
  message: string;
  detail: string;
  buttons: string[];
  defaultId: number;
  cancelId: number;
  mapResponse: (responseIndex: number) => CloseActionOutcome;
}

export function truncateTrayText(raw: string, maxChars: number): string {
  const clean = String(raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  const chars = Array.from(clean);
  if (chars.length <= maxChars) return clean;
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join('')}…`;
}

/**
 * Builds a Windows-safe (<= 120 chars, within NOTIFYICONDATA.szTip 128-char limit)
 * tooltip string reflecting live background task status.
 */
export function buildTrayTooltip(state: Pick<TrayStatusState, 'activeWorkCount' | 'activePhase'>): string {
  if (state.activeWorkCount <= 0) {
    return '幕剪 · 竖屏短剧剪辑台';
  }
  const head = `幕剪 · 后台运行中（${state.activeWorkCount} 个任务）`;
  const phase = truncateTrayText(state.activePhase, 56);
  if (!phase) return head;
  return `${head}\n${phase}`;
}

/**
 * Builds the system tray right-click menu structure dynamically synced with
 * window visibility and background task queue status.
 */
export function buildTrayMenuItems(state: TrayStatusState): TrayMenuItemSpec[] {
  const items: TrayMenuItemSpec[] = [];
  if (state.activeWorkCount > 0) {
    items.push({
      id: 'status',
      type: 'normal',
      label: `后台运行中（${state.activeWorkCount} 个任务）`,
      enabled: false
    });
    const phase = truncateTrayText(state.activePhase, 34);
    if (phase) {
      items.push({
        id: 'phase',
        type: 'normal',
        label: `  ${phase}`,
        enabled: false
      });
    }
  } else {
    items.push({
      id: 'status',
      type: 'normal',
      label: '幕剪 · 就绪',
      enabled: false
    });
  }

  items.push({ id: 'sep-1', type: 'separator' });

  const isForegroundVisible = state.windowExists && state.windowVisible && !state.windowMinimized;
  items.push({
    id: 'toggle-window',
    type: 'normal',
    label: isForegroundVisible ? '隐藏到系统托盘' : '显示主窗口',
    enabled: true,
    action: 'toggle-window'
  });

  items.push({
    id: 'open-settings',
    type: 'normal',
    label: '设置…',
    enabled: true,
    action: 'open-settings'
  });

  items.push({ id: 'sep-2', type: 'separator' });

  items.push({
    id: 'quit',
    type: 'normal',
    label: '退出 幕剪',
    enabled: true,
    action: 'quit'
  });

  return items;
}

export function buildActiveWorkCloseDialogSpec(params: {
  activeCount: number;
  intent: 'close-window' | 'quit-app';
  trayAvailable: boolean;
  platform: NodeJS.Platform;
}): ActiveWorkDialogSpec {
  const { activeCount, intent, trayAvailable, platform } = params;
  const willExitApp = intent === 'quit-app' || platform !== 'darwin';
  const abortLabel = willExitApp ? '中止任务并退出' : '中止任务并关闭';

  if (trayAvailable) {
    return {
      title: '仍有后台任务正在运行',
      message:
        intent === 'quit-app'
          ? `当前有 ${activeCount} 个分析、导出、下载或导入任务正在后台执行，确定要退出幕剪吗？`
          : `当前有 ${activeCount} 个分析、导出、下载或导入任务正在后台执行。`,
      detail:
        '您可以将窗口最小化到系统托盘让任务继续在后台执行（完成后会自动提醒），或中止所有任务（已完成的项目数据会自动保存）。',
      buttons: [
        '最小化到托盘继续运行',
        abortLabel,
        intent === 'quit-app' ? '取消' : '继续留在前台'
      ],
      defaultId: 0,
      cancelId: 2,
      mapResponse: (idx) => {
        if (idx === 0) return 'minimize-to-tray';
        if (idx === 1) return 'abort-and-proceed';
        return 'stay';
      }
    };
  }

  return {
    title: '仍有后台任务正在运行',
    message: `当前有 ${activeCount} 个分析、导出、下载或导入任务正在后台执行。`,
    detail: willExitApp
      ? '退出将会中止这些进行中的任务（已完成的数据会自动保存）。确定要退出吗？'
      : '关闭窗口将会中止这些进行中的任务（已完成的数据会自动保存）。确定要关闭吗？',
    buttons: ['继续留在后台执行', abortLabel],
    defaultId: 0,
    cancelId: 0,
    mapResponse: (idx) => (idx === 1 ? 'abort-and-proceed' : 'stay')
  };
}

export interface DesktopLifecycleHost {
  platform: NodeJS.Platform;
  getActiveWorkSummary: () => ActiveWorkSummary;
  isTrayAvailable: () => boolean;
  getWindowState: () => { exists: boolean; visible: boolean; minimized: boolean };
  showAndFocusWindow: () => void;
  hideWindow: () => void;
  closeWindowNow: () => void;
  quitAppNow: () => void;
  cancelAllBackgroundWork: () => void;
  settleRenderSessions: () => void;
  openSettings: () => void;
  showConfirmDialog: (spec: ActiveWorkDialogSpec) => Promise<number>;
  applyTrayMenu: (items: TrayMenuItemSpec[], tooltip: string) => void;
  applyTaskbarProgress: (activeCount: number, progressFraction: number | null) => void;
  notifyMinimizedToTray?: (activeCount: number) => void;
  notifyBackgroundWorkCompleted?: () => void;
  destroyTray?: () => void;
  menuThrottleMs?: number;
}

/**
 * Coordinates window close/quit confirmation, minimize-to-tray persistence,
 * throttled tray menu/tooltip/taskbar state sync, and completion notifications.
 */
export class DesktopLifecycleCoordinator {
  private readonly host: DesktopLifecycleHost;
  private readonly menuThrottleMs: number;

  private isQuitting = false;
  private forceQuitConfirmed = false;
  private allowWindowCloseOnce = false;
  private confirmDialogOpen = false;
  private hiddenToTray = false;
  private trayMinimizeNotifiedOnce = false;
  private prevActiveWorkCount = 0;

  private lastMenuSignature = '';
  private lastMenuSyncAt = -Infinity;
  private pendingSyncTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(host: DesktopLifecycleHost) {
    this.host = host;
    this.menuThrottleMs = Math.max(0, host.menuThrottleMs ?? 1200);
  }

  get isHiddenToTray(): boolean {
    return this.hiddenToTray;
  }

  get quitting(): boolean {
    return this.isQuitting;
  }

  /**
   * Handles BrowserWindow `close` event.
   * Returns `true` if close was intercepted (caller should call `event.preventDefault()`).
   */
  handleWindowClose(preventDefault: () => void): boolean {
    if (this.disposed || this.forceQuitConfirmed) {
      return false;
    }
    if (this.allowWindowCloseOnce) {
      this.allowWindowCloseOnce = false;
      return false;
    }

    const summary = this.host.getActiveWorkSummary();
    if (summary.count <= 0) {
      return false;
    }

    preventDefault();
    const intent: 'close-window' | 'quit-app' = this.isQuitting ? 'quit-app' : 'close-window';
    void this.promptActiveWorkDecision(intent, summary.count);
    return true;
  }

  /**
   * Handles Electron `app.on('before-quit')`.
   * Returns `true` if quit was intercepted to confirm active background tasks.
   */
  handleBeforeQuit(preventDefault: () => void): boolean {
    if (this.disposed || this.forceQuitConfirmed) {
      this.isQuitting = true;
      return false;
    }

    const summary = this.host.getActiveWorkSummary();
    if (summary.count <= 0) {
      this.isQuitting = true;
      this.forceQuitConfirmed = true;
      return false;
    }

    preventDefault();
    this.isQuitting = true;
    void this.promptActiveWorkDecision('quit-app', summary.count);
    return true;
  }

  /**
   * Triggered by tray context menu "退出 幕剪" or explicit app quit trigger.
   */
  requestQuit(): void {
    if (this.disposed) return;
    const summary = this.host.getActiveWorkSummary();
    if (summary.count <= 0) {
      this.isQuitting = true;
      this.forceQuitConfirmed = true;
      this.host.quitAppNow();
      return;
    }
    this.isQuitting = true;
    void this.promptActiveWorkDecision('quit-app', summary.count);
  }

  hideWindowToTray(notifyIfFirst = false): void {
    if (!this.host.isTrayAvailable()) return;
    const ws = this.host.getWindowState();
    if (!ws.exists) return;
    this.hiddenToTray = true;
    this.host.hideWindow();
    if (notifyIfFirst && !this.trayMinimizeNotifiedOnce) {
      this.trayMinimizeNotifiedOnce = true;
      const count = this.host.getActiveWorkSummary().count;
      this.host.notifyMinimizedToTray?.(count);
    }
    this.syncStatus({ immediate: true });
  }

  showWindowFromTray(): void {
    this.hiddenToTray = false;
    this.host.showAndFocusWindow();
    this.syncStatus({ immediate: true });
  }

  handleTrayAction(action: NonNullable<TrayMenuItemSpec['action']>): void {
    if (this.disposed) return;
    if (action === 'toggle-window') {
      const ws = this.host.getWindowState();
      const isForegroundVisible = ws.exists && ws.visible && !ws.minimized;
      if (isForegroundVisible) {
        this.hideWindowToTray(false);
      } else {
        this.showWindowFromTray();
      }
      return;
    }
    if (action === 'open-settings') {
      this.hiddenToTray = false;
      this.host.openSettings();
      this.syncStatus({ immediate: true });
      return;
    }
    if (action === 'quit') {
      this.requestQuit();
    }
  }

  handleTrayPrimaryClick(): void {
    if (this.disposed) return;
    this.showWindowFromTray();
  }

  onWindowShown(): void {
    this.hiddenToTray = false;
    this.syncStatus({ immediate: true });
  }

  onWindowHidden(): void {
    this.syncStatus({ immediate: true });
  }

  onWindowMinimizedOrRestored(): void {
    this.syncStatus({ immediate: true });
  }

  onWindowClosed(): void {
    this.hiddenToTray = false;
    this.syncStatus({ immediate: true });
  }

  syncStatus(options?: { immediate?: boolean }): void {
    if (this.disposed) return;
    const summary = this.host.getActiveWorkSummary();
    const ws = this.host.getWindowState();

    // Detect transition from busy -> idle while hidden in tray (do NOT notify success if background work failed - CHAOS-12)
    if (
      this.prevActiveWorkCount > 0 &&
      summary.count === 0 &&
      !summary.hasFailure &&
      (this.hiddenToTray || (ws.exists && !ws.visible))
    ) {
      this.host.notifyBackgroundWorkCompleted?.();
    }
    this.prevActiveWorkCount = summary.count;

    // Always keep taskbar progress / Dock badge responsive
    this.host.applyTaskbarProgress(summary.count, summary.progressFraction);

    if (!this.host.isTrayAvailable()) return;

    const state: TrayStatusState = {
      activeWorkCount: summary.count,
      activePhase: summary.phase,
      windowExists: ws.exists,
      windowVisible: ws.visible,
      windowMinimized: ws.minimized,
      platform: this.host.platform
    };

    const tooltip = buildTrayTooltip(state);
    const items = buildTrayMenuItems(state);
    const sig = JSON.stringify({
      tooltip,
      items: items.map((i) => [i.id, i.label, i.enabled, i.action])
    });

    if (sig === this.lastMenuSignature) return;

    // Use monotonic clock & clamp waitMs so backward clock jumps never freeze tray updates (CHAOS-08)
    const now = performance.now();
    const elapsed = now - this.lastMenuSyncAt;
    const forceNow = Boolean(options?.immediate) || this.menuThrottleMs <= 0;
    if (forceNow || elapsed < 0 || elapsed >= this.menuThrottleMs) {
      if (this.pendingSyncTimer) {
        clearTimeout(this.pendingSyncTimer);
        this.pendingSyncTimer = null;
      }
      this.lastMenuSignature = sig;
      this.lastMenuSyncAt = now;
      this.host.applyTrayMenu(items, tooltip);
      return;
    }

    if (!this.pendingSyncTimer) {
      const waitMs = Math.max(20, Math.min(this.menuThrottleMs, this.menuThrottleMs - elapsed));
      this.pendingSyncTimer = setTimeout(() => {
        this.pendingSyncTimer = null;
        this.syncStatus({ immediate: true });
      }, waitMs);
      (this.pendingSyncTimer as NodeJS.Timeout).unref?.();
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.pendingSyncTimer) {
      clearTimeout(this.pendingSyncTimer);
      this.pendingSyncTimer = null;
    }
    this.host.destroyTray?.();
  }

  private async promptActiveWorkDecision(
    intent: 'close-window' | 'quit-app',
    activeCount: number
  ): Promise<void> {
    if (this.confirmDialogOpen || this.disposed) return;
    this.confirmDialogOpen = true;
    try {
      // Ensure dialog has a visible parent window if user triggered quit while hidden in tray
      const ws = this.host.getWindowState();
      if (intent === 'quit-app' && ws.exists && (!ws.visible || ws.minimized)) {
        this.hiddenToTray = false;
        this.host.showAndFocusWindow();
      }

      const spec = buildActiveWorkCloseDialogSpec({
        activeCount,
        intent,
        trayAvailable: this.host.isTrayAvailable(),
        platform: this.host.platform
      });
      const response = await this.host.showConfirmDialog(spec);
      if (this.disposed) return;

      const outcome = spec.mapResponse(response);
      if (outcome === 'minimize-to-tray') {
        this.isQuitting = false;
        this.hideWindowToTray(true);
        return;
      }

      if (outcome === 'abort-and-proceed') {
        // User explicitly cancelled active jobs; never emit a false "completed" notification.
        this.hiddenToTray = false;
        this.prevActiveWorkCount = 0;
        this.host.settleRenderSessions();
        this.host.cancelAllBackgroundWork();
        if (intent === 'quit-app' || this.host.platform !== 'darwin') {
          this.isQuitting = true;
          this.forceQuitConfirmed = true;
          this.host.quitAppNow();
        } else {
          this.isQuitting = false;
          this.allowWindowCloseOnce = true;
          this.host.closeWindowNow();
        }
        return;
      }

      // 'stay' / cancelled
      this.isQuitting = false;
      this.syncStatus({ immediate: true });
    } catch {
      // Never leak unhandled rejection or leave isQuitting permanently stuck if native dialog fails (CHAOS-05)
      this.isQuitting = false;
    } finally {
      this.confirmDialogOpen = false;
    }
  }
}
