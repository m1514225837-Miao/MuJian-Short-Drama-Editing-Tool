import os from 'node:os';
import type { ExportConcurrencySetting, HardwareConcurrencyInfo } from '../shared/types';

export interface ConcurrencyDetectionEnv {
  platform?: NodeJS.Platform;
  arch?: string;
  cpuCores?: number;
}

/**
 * Computes recommended and effective FFmpeg export concurrency across heterogeneous
 * macOS (Apple Silicon / Intel) and Windows (NVIDIA / Intel QSV / AMD AMF / CPU laptops).
 */
export function resolveHardwareConcurrencyInfo(
  setting: ExportConcurrencySetting | undefined,
  hwEncoderName: string | null | undefined,
  env?: ConcurrencyDetectionEnv
): HardwareConcurrencyInfo {
  const platform = env?.platform ?? process.platform;
  const arch = env?.arch ?? process.arch;
  const cpuCores = Math.max(1, env?.cpuCores ?? os.cpus().length ?? 4);
  const enc = (hwEncoderName ?? '').trim().toLowerCase();

  let recommended = 1;
  let encoderLabel = 'CPU 软件编码 (libx264)';
  let reason = '普通多核 CPU 自动保护线程防卡顿';

  if (enc === 'h264_videotoolbox') {
    if (platform === 'darwin' && arch === 'arm64') {
      recommended = cpuCores >= 10 ? 4 : 3;
      encoderLabel = 'Apple Silicon VideoToolbox';
      reason = `M 系列硬件编解码引擎（${cpuCores} 核），多路并行吞吐高`;
    } else {
      recommended = 2;
      encoderLabel = 'macOS VideoToolbox';
      reason = 'Intel Mac 硬件编解码，2 路兼顾速度与发热';
    }
  } else if (enc === 'h264_nvenc') {
    recommended = 2;
    encoderLabel = 'NVIDIA NVENC';
    reason = '兼顾消费级显卡并发会话上限与高速渲染（超限时自动退避）';
  } else if (enc === 'h264_qsv') {
    recommended = 2;
    encoderLabel = 'Intel QuickSync (QSV)';
    reason = '核显硬件编码，2 路并行均衡流畅';
  } else if (enc === 'h264_amf') {
    recommended = 2;
    encoderLabel = 'AMD AMF';
    reason = 'AMD 硬件编码，2 路并行均衡流畅';
  } else {
    // Pure software libx264 (office laptops / no GPU)
    recommended = Math.max(1, Math.min(2, Math.floor(cpuCores / 4)));
    encoderLabel = 'CPU 软件编码 (libx264)';
    reason =
      recommended > 1
        ? `${cpuCores} 核 CPU 软编，2 路限线程并行避免办公本卡顿`
        : `${cpuCores} 核轻量设备，单路软编优先保障系统流畅`;
  }

  let effective = recommended;
  if (setting !== undefined && setting !== 'auto') {
    const parsed = Number(setting);
    if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 4) {
      effective = Math.round(parsed);
    }
  }

  return {
    effective,
    recommended,
    encoderLabel,
    cpuCores,
    reason
  };
}

/**
 * Returns a per-FFmpeg `-threads` limit when multiple software libx264 encodes
 * execute simultaneously, preventing CPU oversubscription on laptops.
 */
export function computeSoftwareThreadLimit(concurrency: number, cpuCores = os.cpus().length || 4): number | undefined {
  if (concurrency <= 1) return undefined;
  return Math.max(2, Math.floor(Math.max(2, cpuCores) / concurrency));
}

/**
 * Detects NVIDIA NVENC concurrent session limit or VRAM exhaustion errors so
 * the render pool can dynamically throttle concurrency or fall back cleanly.
 */
export function isNVENCConcurrencyError(errOrMsg: unknown): boolean {
  const text = (
    errOrMsg instanceof Error ? errOrMsg.message : typeof errOrMsg === 'string' ? errOrMsg : ''
  ).toLowerCase();
  if (!text) return false;
  return (
    text.includes('incompatible client key') ||
    text.includes('max number of concurrent') ||
    text.includes('too many sessions') ||
    text.includes('openencodesessionex failed') ||
    (text.includes('nvenc') &&
      (text.includes('out of memory') || text.includes('session') || text.includes('busy')))
  );
}

export interface PoolWorkerControls {
  /** Dynamically reduce maximum concurrent workers (e.g. after NVENC session limit). */
  throttleTo: (nextMaxConcurrency: number) => void;
  getConcurrencyLimit: () => number;
  /** Pool-scoped AbortSignal: aborts on parent signal OR fatal sibling error when continueOnError is false. */
  signal: AbortSignal;
}

export interface ConcurrentPoolResult<T, R> {
  results: Array<R | undefined>;
  errors: Array<{ index: number; item: T; error: unknown }>;
  peakConcurrency: number;
}

/**
 * Bounded, abortable worker pool with optional single-item fault tolerance and
 * dynamic concurrency throttling.
 */
export async function runConcurrentPool<T, R>(
  items: readonly T[],
  initialConcurrency: number,
  worker: (item: T, index: number, controls: PoolWorkerControls) => Promise<R>,
  options?: {
    signal?: AbortSignal;
    continueOnError?: boolean;
  }
): Promise<ConcurrentPoolResult<T, R>> {
  if (options?.signal?.aborted) {
    throw new DOMException('已取消', 'AbortError');
  }
  const total = items.length;
  const results: Array<R | undefined> = new Array(total);
  const errors: Array<{ index: number; item: T; error: unknown }> = [];
  if (total === 0) {
    return { results, errors, peakConcurrency: 0 };
  }

  let maxConcurrency = Math.max(1, Math.min(total, Math.floor(initialConcurrency || 1)));
  let nextIndex = 0;
  let activeCount = 0;
  let peakConcurrency = 0;
  let hasFatalError = false;
  let fatalError: unknown = undefined;
  let stopped = false;

  const poolAC = new AbortController();
  const controls: PoolWorkerControls = {
    throttleTo: (nextMax: number) => {
      const clamped = Math.max(1, Math.floor(nextMax));
      if (clamped < maxConcurrency) {
        maxConcurrency = clamped;
      }
    },
    getConcurrencyLimit: () => maxConcurrency,
    signal: poolAC.signal
  };

  return await new Promise<ConcurrentPoolResult<T, R>>((resolve, reject) => {
    const onParentAbort = () => {
      stopped = true;
      if (!poolAC.signal.aborted) {
        poolAC.abort(new DOMException('已取消', 'AbortError'));
      }
    };
    options?.signal?.addEventListener('abort', onParentAbort, { once: true });

    const cleanup = () => {
      options?.signal?.removeEventListener('abort', onParentAbort);
    };

    const pump = () => {
      if (activeCount === 0 && (stopped || nextIndex >= total)) {
        cleanup();
        if (options?.signal?.aborted) {
          reject(new DOMException('已取消', 'AbortError'));
          return;
        }
        if (hasFatalError) {
          reject(fatalError);
          return;
        }
        resolve({ results, errors, peakConcurrency });
        return;
      }

      while (!stopped && nextIndex < total && activeCount < maxConcurrency) {
        if (options?.signal?.aborted || poolAC.signal.aborted) {
          stopped = true;
          break;
        }
        const idx = nextIndex++;
        const item = items[idx];
        activeCount += 1;
        if (activeCount > peakConcurrency) peakConcurrency = activeCount;

        Promise.resolve()
          .then(() => worker(item, idx, controls))
          .then(
            (res) => {
              results[idx] = res;
            },
            (err) => {
              // Only suppress AbortError when actually triggered by parent or pool abort
              if (options?.signal?.aborted) {
                stopped = true;
                return;
              }
              if (poolAC.signal.aborted && hasFatalError && (err as Error)?.name === 'AbortError') {
                stopped = true;
                return;
              }
              errors.push({ index: idx, item, error: err });
              if (!options?.continueOnError) {
                if (!hasFatalError) {
                  hasFatalError = true;
                  fatalError = err;
                }
                stopped = true;
                if (!poolAC.signal.aborted) {
                  poolAC.abort(err);
                }
              }
            }
          )
          .finally(() => {
            activeCount -= 1;
            pump();
          });
      }

      if (activeCount === 0 && (stopped || nextIndex >= total)) {
        pump();
      }
    };

    pump();
  });
}
