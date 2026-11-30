import type {
  JobProgressEvent,
  QueuedJob,
  QueuedJobKind,
  TaskLane,
  WhisperDownloadProgress
} from '../shared/types';

export function jobLaneForPayload(payload: QueuedJobKind): TaskLane {
  switch (payload.kind) {
    case 'analyze':
    case 'translate':
    case 'directMontage':
    case 'transcribeEffectsSubtitles':
      return 'ai';
    default:
      return 'render';
  }
}

interface ActiveLaneEntry {
  job: QueuedJob;
  lane: TaskLane;
  abortController: AbortController;
  phase: string;
  stopRequested: boolean;
}

export interface DualLaneQueueCallbacks {
  getQueue: () => QueuedJob[];
  executeJob: (
    job: QueuedJob,
    lane: TaskLane,
    signal: AbortSignal,
    reportPhase: (phase: string) => void
  ) => Promise<void>;
  onBeforeJob?: (job: QueuedJob, lane: TaskLane, signal: AbortSignal) => Promise<void>;
  onJobError: (job: QueuedJob, lane: TaskLane, err: unknown, isCancel: boolean) => void;
  onJobSettled?: (job: QueuedJob) => void;
  onStructureChanged: () => void;
  onProgressEvent?: (evt: JobProgressEvent) => void;
  getWhisperDownload?: () => WhisperDownloadProgress | null;
  getImportPhase?: () => string;
  progressThrottleMs?: number;
}

/**
 * Dual-lane background job runner that decouples AI/network workloads ('ai' lane)
 * from local FFmpeg rendering/export workloads ('render' lane), while keeping full
 * compatibility with StudioController.taskQueue and emitting throttled lightweight
 * progress events without triggering expensive full state snapshots.
 */
export class DualLaneQueueCoordinator {
  private readonly cb: DualLaneQueueCallbacks;
  private readonly throttleMs: number;

  private readonly laneRunning: Record<TaskLane, boolean> = { ai: false, render: false };
  private readonly activeByLane: Record<TaskLane, ActiveLaneEntry | null> = {
    ai: null,
    render: null
  };

  private lastProgressEmitAt = 0;
  private pendingProgressTimer: NodeJS.Timeout | null = null;
  private lastProgressMeta: { jobID?: string; lane?: TaskLane; phase: string } = { phase: '' };
  private disposed = false;

  constructor(callbacks: DualLaneQueueCallbacks) {
    this.cb = callbacks;
    this.throttleMs = Math.max(0, callbacks.progressThrottleMs ?? 200);
  }

  getActiveJob(lane: TaskLane): QueuedJob | null {
    return this.activeByLane[lane]?.job ?? null;
  }

  isJobRunning(jobID: string): boolean {
    return (
      this.activeByLane.ai?.job.id === jobID || this.activeByLane.render?.job.id === jobID
    );
  }

  get hasStopRequested(): boolean {
    return Boolean(this.activeByLane.ai?.stopRequested || this.activeByLane.render?.stopRequested);
  }

  getActivePhasesByJobID(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const lane of ['ai', 'render'] as const) {
      const entry = this.activeByLane[lane];
      if (entry) {
        out[entry.job.id] = entry.phase || entry.job.title;
      }
    }
    return out;
  }

  getCombinedActivePhase(): string {
    const ai = this.activeByLane.ai;
    const render = this.activeByLane.render;
    if (ai && render) {
      return `AI: ${ai.phase || ai.job.title}  |  导出: ${render.phase || render.job.title}`;
    }
    if (render) return render.phase || render.job.title;
    if (ai) return ai.phase || ai.job.title;
    return '';
  }

  /**
   * Returns a snapshot-ready copy of the queue annotated with lane and running/queued status,
   * with currently executing lane jobs floated to the top so UI shows active tasks first.
   */
  getAnnotatedQueue(): QueuedJob[] {
    const queue = this.cb.getQueue();
    const running: QueuedJob[] = [];
    const pending: QueuedJob[] = [];
    for (const j of queue) {
      const lane = j.lane ?? jobLaneForPayload(j.payload);
      const activeEntry =
        this.activeByLane.ai?.job.id === j.id
          ? this.activeByLane.ai
          : this.activeByLane.render?.job.id === j.id
            ? this.activeByLane.render
            : null;
      const isRunning = activeEntry !== null;
      const annotated: QueuedJob = {
        ...j,
        lane,
        status: activeEntry ? (activeEntry.stopRequested ? 'stopping' : 'running') : 'queued'
      };
      if (isRunning) running.push(annotated);
      else pending.push(annotated);
    }
    return [...running, ...pending];
  }

  startIfNeeded(): void {
    if (this.disposed) return;
    void this.runLaneLoop('ai');
    void this.runLaneLoop('render');
  }

  /**
   * Cancels either an actively executing job (in either lane) or removes a pending job.
   */
  cancelJob(jobID: string): { kind: 'active' | 'queued' | 'missing'; job?: QueuedJob } {
    for (const lane of ['ai', 'render'] as const) {
      const active = this.activeByLane[lane];
      if (active && active.job.id === jobID) {
        active.stopRequested = true;
        active.phase = `正在停止「${active.job.title}」…`;
        active.abortController.abort(new DOMException('已取消', 'AbortError'));
        this.scheduleProgressEmit({ jobID, lane, phase: active.phase }, true);
        return { kind: 'active', job: active.job };
      }
    }
    const queue = this.cb.getQueue();
    const idx = queue.findIndex((j) => j.id === jobID);
    if (idx >= 0) {
      const removed = queue.splice(idx, 1)[0];
      this.cb.onJobSettled?.(removed);
      return { kind: 'queued', job: removed };
    }
    return { kind: 'missing' };
  }

  reportJobPhase(jobID: string, lane: TaskLane, phase: string, force = false): void {
    if (this.disposed) return;
    const active = this.activeByLane[lane];
    if (active && active.job.id === jobID) {
      if (active.stopRequested) return;
      active.phase = phase;
    }
    this.scheduleProgressEmit({ jobID, lane, phase }, force);
  }

  reportAuxiliaryProgress(phase: string, force = false): void {
    this.scheduleProgressEmit({ phase }, force);
  }

  /**
   * Cancels all running and queued jobs across both lanes without permanently
   * disposing the coordinator, so subsequent jobs can still run if the app
   * remains alive (e.g. macOS window close or tray resume).
   */
  cancelAllJobs(): number {
    if (this.disposed) return 0;
    let affected = 0;
    const activeIds = new Set<string>();
    for (const lane of ['ai', 'render'] as const) {
      const active = this.activeByLane[lane];
      if (active) {
        activeIds.add(active.job.id);
        active.stopRequested = true;
        active.phase = `正在停止「${active.job.title}」…`;
        active.abortController.abort(new DOMException('已取消', 'AbortError'));
        affected += 1;
      }
    }
    const queue = this.cb.getQueue();
    const dropped: QueuedJob[] = [];
    for (let i = queue.length - 1; i >= 0; i--) {
      if (!activeIds.has(queue[i].id)) {
        dropped.push(queue.splice(i, 1)[0]);
        affected += 1;
      }
    }
    for (const d of dropped) {
      this.cb.onJobSettled?.(d);
    }
    if (affected > 0) {
      this.cb.onStructureChanged();
      this.scheduleProgressEmit({ phase: this.getCombinedActivePhase() }, true);
    }
    return affected;
  }

  abortAll(): void {
    this.disposed = true;
    if (this.pendingProgressTimer) {
      clearTimeout(this.pendingProgressTimer);
      this.pendingProgressTimer = null;
    }
    for (const lane of ['ai', 'render'] as const) {
      const active = this.activeByLane[lane];
      if (active) {
        active.stopRequested = true;
        active.abortController.abort(new DOMException('已取消', 'AbortError'));
      }
    }
  }

  private scheduleProgressEmit(
    meta: { jobID?: string; lane?: TaskLane; phase: string },
    force = false
  ): void {
    if (this.disposed || !this.cb.onProgressEvent) return;
    this.lastProgressMeta = meta;
    // Use monotonic clock & clamp waitMs so backward clock jumps never freeze progress or overflow 32-bit timer (CHAOS-08)
    const now = performance.now();
    const elapsed = now - this.lastProgressEmitAt;
    if (force || this.throttleMs <= 0 || elapsed < 0 || elapsed >= this.throttleMs) {
      if (this.pendingProgressTimer) {
        clearTimeout(this.pendingProgressTimer);
        this.pendingProgressTimer = null;
      }
      this.emitProgressNow();
      return;
    }

    if (!this.pendingProgressTimer) {
      const waitMs = Math.max(10, Math.min(this.throttleMs, this.throttleMs - elapsed));
      this.pendingProgressTimer = setTimeout(() => {
        this.pendingProgressTimer = null;
        this.emitProgressNow();
      }, waitMs);
      this.pendingProgressTimer.unref?.();
    }
  }

  private emitProgressNow(): void {
    if (this.disposed || !this.cb.onProgressEvent) return;
    this.lastProgressEmitAt = performance.now();
    this.cb.onProgressEvent({
      jobID: this.lastProgressMeta.jobID,
      lane: this.lastProgressMeta.lane,
      phase: this.lastProgressMeta.phase,
      activeJobPhase: this.getCombinedActivePhase(),
      activePhasesByJobID: this.getActivePhasesByJobID(),
      whisperDownload: this.cb.getWhisperDownload?.(),
      importPhase: this.cb.getImportPhase?.()
    });
  }

  private pickNextJobForLane(lane: TaskLane): QueuedJob | null {
    const queue = this.cb.getQueue();
    for (const job of queue) {
      const jLane = job.lane ?? jobLaneForPayload(job.payload);
      if (jLane !== lane) continue;
      if (this.isJobRunning(job.id)) continue;
      return job;
    }
    return null;
  }

  private async runLaneLoop(lane: TaskLane): Promise<void> {
    if (this.laneRunning[lane] || this.disposed) return;
    this.laneRunning[lane] = true;
    try {
      while (!this.disposed) {
        const job = this.pickNextJobForLane(lane);
        if (!job) break;
        job.lane = lane;
        job.status = 'running';

        const ac = new AbortController();
        const entry: ActiveLaneEntry = {
          job,
          lane,
          abortController: ac,
          phase: job.title,
          stopRequested: false
        };
        this.activeByLane[lane] = entry;
        this.cb.onStructureChanged();
        this.scheduleProgressEmit({ jobID: job.id, lane, phase: job.title }, true);

        try {
          await this.cb.onBeforeJob?.(job, lane, ac.signal);
          if (ac.signal.aborted || this.disposed) {
            throw new DOMException('已取消', 'AbortError');
          }
          await this.cb.executeJob(job, lane, ac.signal, (phase: string) => {
            this.reportJobPhase(job.id, lane, phase, false);
          });
        } catch (err) {
          if (!this.disposed) {
            const isCancel = (err as Error)?.name === 'AbortError' || ac.signal.aborted;
            this.cb.onJobError(job, lane, err, isCancel);
          }
        }

        // Remove completed/failed/cancelled job from shared queue by id
        const queue = this.cb.getQueue();
        const idx = queue.findIndex((q) => q.id === job.id);
        if (idx >= 0) {
          queue.splice(idx, 1);
        }
        this.activeByLane[lane] = null;
        if (!this.disposed) {
          this.cb.onStructureChanged();
          this.scheduleProgressEmit({ phase: this.getCombinedActivePhase() }, true);
        }
        this.cb.onJobSettled?.(job);
      }
    } finally {
      this.laneRunning[lane] = false;
    }
  }
}
