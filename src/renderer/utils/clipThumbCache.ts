export function clipThumbKey(
  sourceID: string,
  startSecond: number,
  sourceHash?: string
): string {
  const safeStart = Number.isFinite(startSecond) ? Math.max(0, startSecond) : 0;
  const tenths = Math.round(safeStart * 10);
  return sourceHash ? `${sourceID}:${sourceHash}:${tenths}` : `${sourceID}:${tenths}`;
}

interface PendingThumbJob {
  key: string;
  gen: number;
  fetcher: () => Promise<string | null>;
  promise: Promise<string | null>;
  resolve: (url: string | null) => void;
}

/**
 * Bounded LRU thumbnail cache with in-flight deduplication and concurrency throttling.
 *
 * Unlike a component-local `useEffect` cancelled flag + `fetchedKeysRef` Set, in-flight
 * requests are never poisoned or discarded when timeline clips change rapidly or when
 * React StrictMode double-invokes mount effects.
 */
export class ClipThumbCache {
  private readonly maxEntries: number;
  private readonly maxConcurrency: number;
  private readonly cache = new Map<string, string>();
  private readonly inFlight = new Map<string, Promise<string | null>>();
  private readonly queue: PendingThumbJob[] = [];
  private readonly listeners = new Set<() => void>();
  private activeCount = 0;
  private generation = 0;

  constructor(options?: { maxEntries?: number; maxConcurrency?: number }) {
    this.maxEntries = Math.max(1, options?.maxEntries ?? 160);
    this.maxConcurrency = Math.max(1, options?.maxConcurrency ?? 4);
  }

  get(key: string): string | undefined {
    return this.cache.get(key);
  }

  has(key: string): boolean {
    return this.cache.has(key);
  }

  size(): number {
    return this.cache.size;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  private setEntry(key: string, url: string): void {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    } else if (this.cache.size >= this.maxEntries) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) {
        this.cache.delete(oldest);
      }
    }
    this.cache.set(key, url);
  }

  invalidate(key: string): void {
    if (this.cache.delete(key)) {
      this.notify();
    }
  }

  clear(): void {
    this.generation += 1;
    this.cache.clear();
    this.inFlight.clear();
    const stale = this.queue.splice(0, this.queue.length);
    for (const job of stale) {
      job.resolve(null);
    }
    this.notify();
  }

  load(key: string, fetcher: () => Promise<string | null>): Promise<string | null> {
    const cached = this.cache.get(key);
    if (cached !== undefined) {
      // Refresh LRU recency
      this.cache.delete(key);
      this.cache.set(key, cached);
      return Promise.resolve(cached);
    }

    const existing = this.inFlight.get(key);
    if (existing) return existing;

    const gen = this.generation;
    let resolvePromise!: (url: string | null) => void;
    const promise = new Promise<string | null>((resolve) => {
      resolvePromise = resolve;
    });

    this.inFlight.set(key, promise);
    this.queue.push({ key, gen, fetcher, promise, resolve: resolvePromise });
    this.pump();

    return promise;
  }

  private pump(): void {
    while (this.activeCount < this.maxConcurrency && this.queue.length > 0) {
      const job = this.queue.shift()!;
      if (job.gen !== this.generation) {
        job.resolve(null);
        continue;
      }

      this.activeCount += 1;
      void Promise.resolve()
        .then(() => job.fetcher())
        .catch(() => null)
        .then((url) => {
          this.activeCount -= 1;
          const isCurrent = job.gen === this.generation;
          const validUrl =
            isCurrent && typeof url === 'string' && url.length > 0 ? url : null;
          if (isCurrent && this.inFlight.get(job.key) === job.promise) {
            this.inFlight.delete(job.key);
          }
          try {
            if (validUrl) {
              this.setEntry(job.key, validUrl);
              this.notify();
            }
            job.resolve(validUrl);
          } finally {
            this.pump();
          }
        });
    }
  }
}

export const clipThumbCache = new ClipThumbCache();
