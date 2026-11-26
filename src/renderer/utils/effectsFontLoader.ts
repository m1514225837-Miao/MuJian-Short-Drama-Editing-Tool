import type { EffectsFontItem, EffectsLayer } from '@shared/types';
import { toMediaURL } from '@shared/theme';

export type LoadedFontStatus = 'loading' | 'loaded' | 'error';

interface FontRegistryEntry {
  signature: string;
  cssFamily: string;
  face: FontFace;
  status: LoadedFontStatus;
  promise: Promise<boolean>;
}

const registry = new Map<string, FontRegistryEntry>();
const listeners = new Set<() => void>();
let fontRevision = 0;

function notifyFontListeners(): void {
  fontRevision += 1;
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // ignore listener error
    }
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
  try {
    document.fonts.delete(existing.face);
  } catch {
    // ignore
  }
  registry.delete(fontId);
  return true;
}

export function loadSingleEffectsFont(font: EffectsFontItem): Promise<boolean> {
  if (typeof window === 'undefined' || typeof FontFace === 'undefined' || !document?.fonts) {
    return Promise.resolve(false);
  }
  const sig = buildFontSignature(font);
  const existing = registry.get(font.id);
  if (existing && existing.signature === sig && existing.status !== 'error') {
    return existing.promise;
  }
  if (existing) {
    removeRegistryEntry(font.id);
  }

  const mediaUrl = `${toMediaURL(font.path)}&v=${Math.round(font.modifiedAt)}`;
  const face = new FontFace(font.cssFamily, `url("${mediaUrl}")`);

  const entry: FontRegistryEntry = {
    signature: sig,
    cssFamily: font.cssFamily,
    face,
    status: 'loading',
    promise: Promise.resolve(false)
  };

  entry.promise = face
    .load()
    .then((loadedFace) => {
      // Guard against race if font was removed/replaced while loading
      if (registry.get(font.id) !== entry) return false;
      document.fonts.add(loadedFace);
      entry.status = 'loaded';
      notifyFontListeners();
      return true;
    })
    .catch(() => {
      if (registry.get(font.id) !== entry) return false;
      entry.status = 'error';
      notifyFontListeners();
      return false;
    });

  registry.set(font.id, entry);
  return entry.promise;
}

/**
 * Synchronizes the browser's `document.fonts` FontFaceSet with the current
 * `effectsFontsSnapshot.fonts` from main process.
 */
export function syncEffectsFontsWithDocument(fonts: ReadonlyArray<EffectsFontItem>): void {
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
  for (const font of fonts) {
    void loadSingleEffectsFont(font);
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
  const id = (layer.fontId ?? '').trim();
  if (!id) return;
  const font = availableFonts.find((f) => f.id === id);
  if (!font) return;
  try {
    await loadSingleEffectsFont(font);
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      await document.fonts.ready;
    }
  } catch {
    // Graceful fallback to default font
  }
}
