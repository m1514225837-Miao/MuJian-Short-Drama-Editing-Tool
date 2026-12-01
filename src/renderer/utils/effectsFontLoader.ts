import type { EffectsFontItem, EffectsLayer } from '@shared/types';
import { normalizeFontIdKey } from '@shared/effects-v2';
import { toMediaURL } from '@shared/theme';

export type LoadedFontStatus = 'loading' | 'loaded' | 'error';

interface FontRegistryEntry {
  signature: string;
  cssFamily: string;
  face: FontFace;
  status: LoadedFontStatus;
  promise: Promise<boolean>;
  resolveLoad: (ok: boolean) => void;
}

const registry = new Map<string, FontRegistryEntry>();
const listeners = new Set<() => void>();
let fontRevision = 0;
let notifyTimer: ReturnType<typeof setTimeout> | null = null;

const MAX_CONCURRENT_FONT_LOADS = 6;
let activeLoadCount = 0;
const pendingQueue: Array<{
  fontId: string;
  entry: FontRegistryEntry;
  start: () => void;
}> = [];

function flushFontListeners(): void {
  notifyTimer = null;
  fontRevision += 1;
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // ignore listener error
    }
  }
}

function notifyFontListeners(): void {
  if (notifyTimer !== null) return;
  notifyTimer = setTimeout(flushFontListeners, 40);
}

function drainFontLoadQueue(): void {
  while (activeLoadCount < MAX_CONCURRENT_FONT_LOADS && pendingQueue.length > 0) {
    const task = pendingQueue.shift();
    if (!task) break;
    if (registry.get(task.fontId) !== task.entry) continue;
    task.start();
  }
}

export function getEffectsFontsRevision(): number {
  return fontRevision;
}

export function subscribeEffectsFontsLoaded(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getEffectsFontLoadStatus(fontId: string): LoadedFontStatus | null {
  return registry.get(fontId)?.status ?? null;
}

function buildFontSignature(font: EffectsFontItem): string {
  return `${font.path}|${font.fileSizeBytes}|${Math.round(font.modifiedAt)}|${font.cssFamily}`;
}

function removeRegistryEntry(fontId: string): boolean {
  const existing = registry.get(fontId);
  if (!existing) return false;
  for (let i = pendingQueue.length - 1; i >= 0; i--) {
    if (pendingQueue[i].fontId === fontId) {
      pendingQueue.splice(i, 1);
    }
  }
  try {
    document.fonts.delete(existing.face);
  } catch {
    // ignore
  }
  registry.delete(fontId);
  existing.resolveLoad(false);
  return true;
}

export function loadSingleEffectsFont(
  font: EffectsFontItem,
  options?: { urgent?: boolean; forceRetry?: boolean }
): Promise<boolean> {
  if (typeof window === 'undefined' || typeof FontFace === 'undefined' || !document?.fonts) {
    return Promise.resolve(false);
  }
  const urgent = Boolean(options?.urgent);
  const forceRetry = Boolean(options?.forceRetry);
  const sig = buildFontSignature(font);
  const existing = registry.get(font.id);
  // Circuit-breaker for broken fonts (BUG-047): do not infinitely retry an errored font with identical file signature
  if (existing && existing.signature === sig && !(forceRetry && existing.status === 'error')) {
    if (urgent && existing.status === 'loading') {
      const idx = pendingQueue.findIndex((t) => t.fontId === font.id && t.entry === existing);
      if (idx >= 0) {
        const [task] = pendingQueue.splice(idx, 1);
        task.start();
      }
    }
    return existing.promise;
  }
  if (existing) {
    removeRegistryEntry(font.id);
  }

  const mediaUrl = `${toMediaURL(font.path)}&v=${Math.round(font.modifiedAt)}`;
  let face: FontFace;
  try {
    const safeUrl = mediaUrl.replace(/["\\]/g, encodeURIComponent);
    face = new FontFace(font.cssFamily, `url("${safeUrl}")`);
  } catch {
    return Promise.resolve(false);
  }

  let resolveLoad!: (ok: boolean) => void;
  const promise = new Promise<boolean>((resolve) => {
    resolveLoad = resolve;
  });

  const entry: FontRegistryEntry = {
    signature: sig,
    cssFamily: font.cssFamily,
    face,
    status: 'loading',
    promise,
    resolveLoad
  };

  let started = false;
  const startLoad = () => {
    if (started) return;
    started = true;
    if (registry.get(font.id) !== entry) {
      resolveLoad(false);
      return;
    }
    activeLoadCount += 1;
    face
      .load()
      .then((loadedFace) => {
        if (registry.get(font.id) !== entry) {
          resolveLoad(false);
          return;
        }
        document.fonts.add(loadedFace);
        entry.status = 'loaded';
        notifyFontListeners();
        resolveLoad(true);
      })
      .catch(() => {
        if (registry.get(font.id) !== entry) {
          resolveLoad(false);
          return;
        }
        entry.status = 'error';
        notifyFontListeners();
        resolveLoad(false);
      })
      .finally(() => {
        activeLoadCount = Math.max(0, activeLoadCount - 1);
        drainFontLoadQueue();
      });
  };

  registry.set(font.id, entry);
  if (urgent || activeLoadCount < MAX_CONCURRENT_FONT_LOADS) {
    startLoad();
  } else {
    pendingQueue.push({ fontId: font.id, entry, start: startLoad });
  }
  return entry.promise;
}

export function prioritizeEffectsFontLoad(font: EffectsFontItem): void {
  if (typeof window === 'undefined' || typeof FontFace === 'undefined' || !document?.fonts) {
    return;
  }
  const sig = buildFontSignature(font);
  const existing = registry.get(font.id);
  if (!existing || existing.signature !== sig) {
    void loadSingleEffectsFont(font, { urgent: true });
    return;
  }
  if (existing.status === 'loaded' || existing.status === 'error') return;
  const idx = pendingQueue.findIndex((t) => t.fontId === font.id && t.entry === existing);
  if (idx > 0) {
    const [task] = pendingQueue.splice(idx, 1);
    pendingQueue.unshift(task);
    drainFontLoadQueue();
  }
}

export interface SyncEffectsFontsOptions {
  /** Font IDs actively referenced by the current project/presets that should be eagerly loaded. */
  priorityFontIds?: Iterable<string>;
  /** Cap eager preload count when priorityFontIds is not provided (prevents loading 5,000 unused fonts at startup). */
  maxEagerLoad?: number;
}

/**
 * Synchronizes the browser's `document.fonts` FontFaceSet with the current
 * `effectsFontsSnapshot.fonts` from main process using lazy demand-driven loading (BUG-047).
 */
export function syncEffectsFontsWithDocument(
  fonts: ReadonlyArray<EffectsFontItem>,
  options?: SyncEffectsFontsOptions
): void {
  if (typeof window === 'undefined' || typeof FontFace === 'undefined' || !document?.fonts) {
    return;
  }
  const activeIds = new Set(fonts.map((f) => f.id));
  let removedAny = false;
  for (const existingId of Array.from(registry.keys())) {
    if (!activeIds.has(existingId)) {
      if (removeRegistryEntry(existingId)) removedAny = true;
    }
  }
  if (removedAny) {
    notifyFontListeners();
  }

  const prioritySet = options?.priorityFontIds ? new Set(options.priorityFontIds) : null;
  const maxEager = Math.max(0, options?.maxEagerLoad ?? 12);
  let eagerCount = 0;

  for (const font of fonts) {
    const existing = registry.get(font.id);
    const sig = buildFontSignature(font);
    const isPriority = prioritySet ? prioritySet.has(font.id) : false;

    if (isPriority) {
      void loadSingleEffectsFont(font, { urgent: true });
      continue;
    }
    if (existing) {
      // Only refresh already-registered fonts when their on-disk file signature actually changed
      if (existing.signature !== sig) {
        void loadSingleEffectsFont(font);
      }
      continue;
    }
    if (!prioritySet && eagerCount < maxEager) {
      eagerCount += 1;
      void loadSingleEffectsFont(font);
    }
  }
}

export function resetEffectsFontLoaderStateForTests(): void {
  for (const fontId of Array.from(registry.keys())) {
    removeRegistryEntry(fontId);
  }
  pendingQueue.length = 0;
  activeLoadCount = 0;
  if (notifyTimer !== null) {
    clearTimeout(notifyTimer);
    notifyTimer = null;
  }
}

/**
 * Awaits font loading for a specific text layer before offline Canvas PNG export
 * so exported videos never suffer from a race-condition fallback font.
 */
export async function ensureFontLoadedForLayer(
  layer: Pick<EffectsLayer, 'kind' | 'fontId'>,
  availableFonts: ReadonlyArray<EffectsFontItem>
): Promise<void> {
  if (layer.kind !== 'text') return;
  const targetKey = normalizeFontIdKey(layer.fontId);
  if (!targetKey) return;
  const font = availableFonts.find((f) => normalizeFontIdKey(f.id) === targetKey);
  if (!font) return;
  try {
    // Allow forceRetry during export so a transient preview load error does not poison exported text (QA-P2-14)
    await loadSingleEffectsFont(font, { urgent: true, forceRetry: true });
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      await document.fonts.ready;
    }
  } catch {
    // Graceful fallback to default font
  }
}
