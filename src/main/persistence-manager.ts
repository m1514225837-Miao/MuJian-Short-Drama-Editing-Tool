import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Library } from '../shared/types';
import {
  saveLibraryJsonToDiskAsync,
  saveLibraryToDisk,
  serializeLibraryForDisk
} from './disk-and-secrets';

interface StatCacheEntry {
  exists: boolean;
  isDirectory: boolean;
  size: number;
  checkedAt: number;
}

/**
 * Short-TTL filesystem existence & stat cache used by StudioController.getSnapshot()
 * to avoid running hundreds of synchronous fs.existsSync / fs.statSync syscalls
 * on every state update or render progress tick.
 */
export class DiskExistenceCache {
  private readonly cache = new Map<string, StatCacheEntry>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;

  constructor(options?: { ttlMs?: number; maxEntries?: number }) {
    this.ttlMs = Math.max(100, options?.ttlMs ?? 8000);
    this.maxEntries = Math.max(200, options?.maxEntries ?? 4000);
  }

  private normalizeKey(filePath: string): string {
    const resolved = path.resolve(filePath);
    return process.platform === 'win32' || process.platform === 'darwin'
      ? resolved.toLowerCase()
      : resolved;
  }

  private probe(filePath: string): StatCacheEntry {
    const trimmed = filePath.trim();
    if (!trimmed) {
      return { exists: false, isDirectory: false, size: 0, checkedAt: performance.now() };
    }
    const key = this.normalizeKey(trimmed);
    // Use monotonic clock so system clock rollbacks never pin stale filesystem cache entries (CHAOS-08)
    const now = performance.now();
    const cached = this.cache.get(key);
    if (cached && now >= cached.checkedAt && now - cached.checkedAt <= this.ttlMs) {
      return cached;
    }

    let entry: StatCacheEntry;
    try {
      const st = fs.statSync(trimmed);
      entry = {
        exists: true,
        isDirectory: st.isDirectory(),
        size: st.isFile() ? st.size : 0,
        checkedAt: now
      };
    } catch {
      entry = {
        exists: false,
        isDirectory: false,
        size: 0,
        checkedAt: now
      };
    }

    if (this.cache.size >= this.maxEntries) {
      // Evict oldest quarter to keep lookup O(1) without full clears
      const evictCount = Math.floor(this.maxEntries / 4);
      let removed = 0;
      for (const k of this.cache.keys()) {
        this.cache.delete(k);
        removed += 1;
        if (removed >= evictCount) break;
      }
    }
    this.cache.set(key, entry);
    return entry;
  }

  exists(filePath: string): boolean {
    return this.probe(filePath).exists;
  }

  isDirectory(dirPath: string): boolean {
    const entry = this.probe(dirPath);
    return entry.exists && entry.isDirectory;
  }

  fileSize(filePath: string): number | null {
    const entry = this.probe(filePath);
    return entry.exists && !entry.isDirectory ? entry.size : null;
  }

  invalidate(filePath?: string): void {
    if (!filePath) {
      this.cache.clear();
      return;
    }
    const trimmed = filePath.trim();
    if (!trimmed) return;
    this.cache.delete(this.normalizeKey(trimmed));
  }

  invalidateWithAncestors(filePath: string, levels = 4): void {
    const trimmed = filePath.trim();
    if (!trimmed) return;
    let cur = this.normalizeKey(trimmed);
    for (let i = 0; i <= levels; i++) {
      this.cache.delete(cur);
      const parent = path.dirname(cur);
      if (!parent || parent === cur) break;
      cur = parent;
    }
  }

  invalidatePrefix(dirPath: string): void {
    const trimmed = dirPath.trim();
    if (!trimmed) return;
    const prefix = this.normalizeKey(trimmed);
    const withSep = prefix.endsWith(path.sep) ? prefix : `${prefix}${path.sep}`;
    for (const k of Array.from(this.cache.keys())) {
      if (k === prefix || k.startsWith(withSep)) {
        this.cache.delete(k);
      }
    }
  }

  clear(): void {
    this.cache.clear();
  }

  get size(): number {
    return this.cache.size;
  }
}

/**
 * Coalesced asynchronous library persistence scheduler.
 * - In production (debounceMs > 0), batches rapid slider/timeline edits into a single
 *   non-blocking atomic write while preserving .bak backup & Windows rename retries.
 * - Guarantees zero data loss via flushSync() on app quit / dispose / critical structural mutations.
 * - When debounceMs <= 0 (e.g. deterministic unit tests), persists synchronously immediately.
 */
export class LibraryPersistenceScheduler {
  private readonly storageRoot: string;
  private readonly getLibrary: () => Library;
  private readonly isLocked: () => boolean;
  private readonly debounceMs: number;
  private readonly onError?: (err: unknown) => void;

  private timer: NodeJS.Timeout | null = null;
  private dirty = false;
  private writeInFlight: Promise<void> | null = null;
  private rerunRequested = false;
  private totalWrites = 0;
  private syncEpoch = 0;
  private hasScheduledSinceInit = false;
  private disposed = false;
  // Store 64-byte SHA-256 digest instead of pinning a multi-MB formatted JSON copy in V8 heap (BUG-053)
  private lastCommittedHash: string | null = null;

  private static hashJson(json: string): string {
    return crypto.createHash('sha256').update(json, 'utf8').digest('hex');
  }

  constructor(options: {
    storageRoot: string;
    getLibrary: () => Library;
    isLocked: () => boolean;
    debounceMs?: number;
    onError?: (err: unknown) => void;
  }) {
    this.storageRoot = options.storageRoot;
    this.getLibrary = options.getLibrary;
    this.isLocked = options.isLocked;
    this.debounceMs = Math.max(0, options.debounceMs ?? 300);
    this.onError = options.onError;
  }

  get writeCount(): number {
    return this.totalWrites;
  }

  get hasPendingWrite(): boolean {
    return this.dirty || this.timer !== null || this.writeInFlight !== null || this.rerunRequested;
  }

  schedule(): void {
    if (this.disposed || this.isLocked()) return;
    this.hasScheduledSinceInit = true;
    if (this.debounceMs <= 0) {
      this.writeSyncNow();
      return;
    }

    this.dirty = true;
    if (this.timer) {
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.triggerAsyncFlush();
    }, this.debounceMs);
    this.timer.unref?.();
  }

  /**
   * Immediately writes pending or current state synchronously.
   * Safe to invoke before app quit, process exit, or structural filesystem mutations.
   */
  flushSync(force = false): void {
    if (this.isLocked()) {
      this.cancel();
      return;
    }
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    let currentJson: string | null = null;
    if (!force && !this.dirty && !this.rerunRequested && !this.writeInFlight) {
      // Even before first commit, compare against existing library.json on disk so unscheduled in-memory mutations flush on exit (BUG-037)
      if (this.lastCommittedHash === null) {
        const libPath = path.join(this.storageRoot, 'library.json');
        if (!fs.existsSync(libPath)) {
          if (!this.hasScheduledSinceInit) {
            return;
          }
          // Prior scheduled async write never succeeded; must flush synchronously on exit (QA-P1-05)
        } else {
          try {
            const onDisk = fs.readFileSync(libPath, 'utf8');
            this.lastCommittedHash = LibraryPersistenceScheduler.hashJson(onDisk);
          } catch {
            // Unreadable on-disk file: proceed to overwrite with healthy in-memory state instead of silently dropping data
          }
        }
      }
      try {
        currentJson = serializeLibraryForDisk(this.getLibrary());
      } catch (err) {
        this.onError?.(err);
        return;
      }
      if (
        this.lastCommittedHash !== null &&
        LibraryPersistenceScheduler.hashJson(currentJson) === this.lastCommittedHash
      ) {
        return;
      }
    }
    this.syncEpoch += 1;
    this.dirty = false;
    this.rerunRequested = false;
    this.writeSyncNow(currentJson ?? undefined);
  }

  async waitForIdle(): Promise<void> {
    while (this.timer || this.writeInFlight || this.dirty || this.rerunRequested) {
      if (this.timer) {
        clearTimeout(this.timer);
        this.timer = null;
        await this.triggerAsyncFlush();
      } else if (this.writeInFlight) {
        await this.writeInFlight;
      } else if (this.dirty || this.rerunRequested) {
        await this.triggerAsyncFlush();
      }
    }
  }

  cancel(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.syncEpoch += 1;
    this.dirty = false;
    this.rerunRequested = false;
  }

  dispose(): void {
    this.disposed = true;
    this.flushSync(false);
  }

  private writeSyncNow(preSerialized?: string): void {
    try {
      const lib = this.getLibrary();
      const json = preSerialized ?? serializeLibraryForDisk(lib);
      saveLibraryToDisk(lib, this.storageRoot, json);
      this.lastCommittedHash = LibraryPersistenceScheduler.hashJson(json);
      this.totalWrites += 1;
    } catch (err) {
      this.onError?.(err);
    }
  }

  private async triggerAsyncFlush(): Promise<void> {
    if (this.isLocked()) {
      this.dirty = false;
      this.rerunRequested = false;
      return;
    }
    if (this.writeInFlight) {
      this.rerunRequested = true;
      return;
    }
    if (!this.dirty && !this.rerunRequested) return;

    this.dirty = false;
    this.rerunRequested = false;
    const capturedEpoch = this.syncEpoch;
    let json: string;
    try {
      json = serializeLibraryForDisk(this.getLibrary());
    } catch (err) {
      this.onError?.(err);
      return;
    }
    const jsonHash = LibraryPersistenceScheduler.hashJson(json);

    const p = saveLibraryJsonToDiskAsync(json, this.storageRoot, {
      shouldCommit: () => this.syncEpoch === capturedEpoch
    })
      .then((committed) => {
        if (committed) {
          this.lastCommittedHash = jsonHash;
          this.totalWrites += 1;
        }
      })
      .catch((err) => {
        // Restore dirty flag on non-superseded write failure so flushSync() / dispose() retries persisting instead of dropping data (QA-P1-05)
        if (this.syncEpoch === capturedEpoch) {
          this.dirty = true;
          this.onError?.(err);
        }
      })
      .finally(() => {
        if (this.writeInFlight === p) {
          this.writeInFlight = null;
        }
        // If flushSync ran while async rename was already on libuv thread, converge disk to newest state
        const supersededAfterStart = this.syncEpoch !== capturedEpoch && !this.disposed;
        if (
          (this.rerunRequested || supersededAfterStart) &&
          !this.timer &&
          !this.isLocked() &&
          !this.disposed
        ) {
          if (supersededAfterStart) {
            this.dirty = true;
          }
          void this.triggerAsyncFlush();
        }
      });

    this.writeInFlight = p;
    await p;
  }
}
