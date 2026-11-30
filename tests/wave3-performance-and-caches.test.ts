import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StudioController } from '../src/main/studio-controller';
import { LibraryPersistenceScheduler } from '../src/main/persistence-manager';
import { pruneOrphanEffectsAssets, pruneStalePreviewCache } from '../src/main/cache-manager';
import { getOverlayProxyCacheFolder } from '../src/main/effects-export';
import { scanUnifiedMediaLibrary, scanUnifiedMediaLibraryAsync } from '../src/main/media-library-fs';
import { scanEffectsFontsFromSection } from '../src/main/effects-fonts';
import {
  getActiveSubtitleCueAtTime,
  defaultEffectsSubtitleConfig
} from '../src/shared/effects-v2';
import { filterMediaEntries, sortMediaEntries } from '../src/shared/media-search';
import type { EffectsFontItem, SubtitleCue, LocalMediaFile } from '../src/shared/types';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('Wave 3: Performance, Memory Governance & Cache Reclamation', () => {
  it('[BUG-045/053] dynamic undo cap, inactive project pruning & 64-byte hash PersistenceManager', () => {
    const dir = makeTempDir('dc-w3-undo-');
    const ctrl = new StudioController({ storageRoot: dir });
    try {
      const snap = ctrl.getSnapshot();
      const internalLib = (ctrl as unknown as { library: { projects: Array<typeof snap.library.projects[0]> } }).library;
      const projA = internalLib.projects[0];
      const cues: SubtitleCue[] = [];
      for (let i = 0; i < 1000; i += 1) {
        cues.push({
          id: `cue-${i}`,
          start: i * 1.0,
          end: i * 1.0 + 0.8,
          text: `第${i + 1}句台词测试内容`,
          enabled: true,
          coverOriginal: false
        });
      }
      projA.effects.items.push({
        id: 'fx-vid-1',
        name: 'demo.mp4',
        path: path.join(dir, 'demo.mp4'),
        duration: 1200,
        width: 1080,
        height: 1920,
        audioTrack: 1,
        sourceBadge: '本地',
        selectedForBatch: true,
        subtitleCues: cues
      });
      projA.effects.selectedItemID = 'fx-vid-1';
      ctrl.addEffectsBuiltinLayer('text');
      const layerId = projA.effects.layers[0].id;

      // 30 coalesced drag updates should stay fast via fast-path
      const t0 = performance.now();
      for (let i = 0; i < 30; i += 1) {
        ctrl.updateEffectsLayer(layerId, { opacity: 0.4 + i * 0.01 });
      }
      const dragMs = performance.now() - t0;
      expect(dragMs).toBeLessThan(800);

      // Push >15 distinct undo steps — 1,000-cue project dynamically caps to <= 10
      for (let i = 0; i < 15; i += 1) {
        ctrl.updateEffectsLayer(layerId, { name: `图层_${i}` });
        ctrl.updateEffectsLayer(layerId, { opacity: 0.5 + (i % 4) * 0.1 });
      }
      const undoMap = (
        ctrl as unknown as { effectsUndoStacks: Map<string, unknown[]> }
      ).effectsUndoStacks;
      const undoStackA = undoMap.get(projA.id);
      expect(undoStackA).toBeDefined();
      expect(undoStackA!.length).toBeLessThanOrEqual(10);

      // Switching to project B trims inactive project A to <= 5; switching to project C evicts project A completely
      ctrl.createProject('项目B');
      ctrl.addEffectsBuiltinLayer('text');
      expect((undoMap.get(projA.id)?.length ?? 0)).toBeLessThanOrEqual(5);
      ctrl.createProject('项目C');
      ctrl.addEffectsBuiltinLayer('text');
      expect(undoMap.get(projA.id)).toBeUndefined();

      // LibraryPersistenceScheduler keeps compact 64-char SHA-256 hash, skips redundant write
      const pmDir = makeTempDir('dc-w3-pm-');
      try {
        const pm = new LibraryPersistenceScheduler({
          storageRoot: pmDir,
          getLibrary: () => ctrl.getSnapshot().library,
          isLocked: () => false
        });
        pm.flushSync(true);
        pm.flushSync(false);
        expect(pm.writeCount).toBe(1);
        const internalHash = (pm as unknown as { lastCommittedHash: string }).lastCommittedHash;
        expect(internalHash.length).toBe(64);
        pm.dispose();
      } finally {
        fs.rmSync(pmDir, { recursive: true, force: true });
      }
    } finally {
      ctrl.dispose();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('[BUG-046] isAllowedMediaProtocolPath O(1) cache stays < 40ms across 40 calls under 300 combos', () => {
    const dir = makeTempDir('dc-w3-proto-');
    const ctrl = new StudioController({ storageRoot: dir });
    try {
      const snap = ctrl.getSnapshot();
      const internalLib = (ctrl as unknown as { library: { projects: Array<typeof snap.library.projects[0]> } }).library;
      const proj = internalLib.projects[0];
      const allowedVideo = path.join(dir, 'clip-hit.mp4');
      const outsideVideo = path.join(os.tmpdir(), `outside-miss-${Date.now()}.mp4`);
      fs.writeFileSync(allowedVideo, 'fake');
      fs.writeFileSync(outsideVideo, 'fake');

      proj.stitch.combinations = Array.from({ length: 300 }, (_, i) => ({
        id: `combo-${i}`,
        index: i,
        selected: true,
        segments: Array.from({ length: 5 }, (__, j) => ({
          id: `seg-${i}-${j}`,
          slotID: `slot-${j}`,
          slotName: `槽位${j}`,
          item: {
            id: `item-${i}-${j}`,
            name: `clip-${i}-${j}.mp4`,
            payload: {
              kind: 'videoFile' as const,
              path:
                i === 299 && j === 4
                  ? allowedVideo
                  : path.join(dir, `nonexistent-${i}-${j}.mp4`),
              rawDuration: 3,
              width: 1080,
              height: 1920,
              audioTrack: 1
            },
            trimStart: 0,
            trimEnd: 3,
            muted: false,
            sourceBadge: '素材库',
            enabled: true
          }
        }))
      }));

      // Warm cache once, then benchmark 40 consecutive checks
      expect(ctrl.isAllowedMediaProtocolPath(allowedVideo)).toBe(true);
      expect(ctrl.isAllowedMediaProtocolPath(outsideVideo)).toBe(false);

      const t0 = performance.now();
      for (let i = 0; i < 20; i += 1) {
        expect(ctrl.isAllowedMediaProtocolPath(outsideVideo)).toBe(false);
        expect(ctrl.isAllowedMediaProtocolPath(allowedVideo)).toBe(true);
      }
      const elapsedMs = performance.now() - t0;
      expect(elapsedMs).toBeLessThan(40);

      fs.rmSync(outsideVideo, { force: true });
    } finally {
      ctrl.dispose();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('[BUG-047] lazy priority font loading & broken-font circuit breaker prevent retry storm', async () => {
    const prevWindow = (globalThis as Record<string, unknown>).window;
    const prevDocument = (globalThis as Record<string, unknown>).document;
    const prevFontFace = (globalThis as Record<string, unknown>).FontFace;

    const loadCallsByFamily: Record<string, number> = {};
    const addedFaces = new Set<unknown>();

    class MockFontFace {
      family: string;
      source: string;
      constructor(family: string, source: string) {
        this.family = family;
        this.source = source;
      }
      async load(): Promise<MockFontFace> {
        loadCallsByFamily[this.family] = (loadCallsByFamily[this.family] ?? 0) + 1;
        if (this.family.includes('broken')) {
          throw new Error('corrupt font');
        }
        return this;
      }
    }

    (globalThis as Record<string, unknown>).window = {};
    (globalThis as Record<string, unknown>).document = {
      fonts: {
        add: (f: unknown) => addedFaces.add(f),
        delete: (f: unknown) => addedFaces.delete(f),
        ready: Promise.resolve()
      }
    };
    (globalThis as Record<string, unknown>).FontFace = MockFontFace;

    const fontLoaderPath = '../src/renderer/utils/effectsFontLoader';
    const {
      loadSingleEffectsFont,
      resetEffectsFontLoaderStateForTests,
      syncEffectsFontsWithDocument
    } = (await import(fontLoaderPath)) as {
      loadSingleEffectsFont: (font: EffectsFontItem) => Promise<boolean>;
      resetEffectsFontLoaderStateForTests: () => void;
      syncEffectsFontsWithDocument: (
        fonts: EffectsFontItem[],
        opts?: { priorityFontIds?: string[] }
      ) => void;
    };

    try {
      resetEffectsFontLoaderStateForTests();
      const fonts: EffectsFontItem[] = Array.from({ length: 200 }, (_, i) => ({
        id: `font-${i}`,
        fileName: `f${i}.ttf`,
        fileExtension: 'ttf',
        path: `/tmp/fonts/f${i}.ttf`,
        folderRelativePath: '',
        detectedName: `Font ${i}`,
        displayName: `Font ${i}`,
        cssFamily: i === 1 ? 'dc-broken-1' : `dc-font-${i}`,
        fileSizeBytes: 1024 + i,
        modifiedAt: 1700000000000
      }));

      syncEffectsFontsWithDocument(fonts, { priorityFontIds: ['font-0', 'font-1'] });
      await new Promise((r) => setTimeout(r, 30));

      expect(Object.keys(loadCallsByFamily).length).toBe(2);
      expect(loadCallsByFamily['dc-font-0']).toBe(1);
      expect(loadCallsByFamily['dc-broken-1']).toBe(1);

      for (let i = 0; i < 5; i += 1) {
        syncEffectsFontsWithDocument(fonts, { priorityFontIds: ['font-0', 'font-1'] });
        await loadSingleEffectsFont(fonts[1]);
      }
      await new Promise((r) => setTimeout(r, 30));
      expect(loadCallsByFamily['dc-broken-1']).toBe(1);
    } finally {
      resetEffectsFontLoaderStateForTests();
      (globalThis as Record<string, unknown>).window = prevWindow;
      (globalThis as Record<string, unknown>).document = prevDocument;
      (globalThis as Record<string, unknown>).FontFace = prevFontFace;
    }
  });

  it('[BUG-048/049] derived allVideosForStitch, O(log N) binary subtitle lookup & cached pinyin search', () => {
    const root = makeTempDir('dc-w3-scan-');
    try {
      fs.mkdirSync(path.join(root, '剧情素材', '短剧A'), { recursive: true });
      fs.mkdirSync(path.join(root, '特效素材', '金币雨'), { recursive: true });
      fs.mkdirSync(path.join(root, '字体'), { recursive: true });
      fs.writeFileSync(path.join(root, '剧情素材', '短剧A', 'ep01.mp4'), 'vid');
      fs.writeFileSync(path.join(root, '特效素材', '金币雨', 'coin.mov'), 'mov');
      fs.writeFileSync(path.join(root, '特效素材', '金币雨', 'icon.png'), 'png');

      const snap = scanUnifiedMediaLibrary(root);
      expect(snap.allVideosForStitch.files.length).toBe(2);
      expect(
        snap.allVideosForStitch.folders.some((f) => f.relativePath === '剧情素材' && f.count === 1)
      ).toBe(true);
      expect(
        snap.allVideosForStitch.folders.some(
          (f) => f.relativePath === '剧情素材/短剧A' && f.count === 1
        )
      ).toBe(true);
      expect(
        snap.allVideosForStitch.folders.some(
          (f) => f.relativePath === '特效素材/金币雨' && f.count === 1
        )
      ).toBe(true);

      const cfg = defaultEffectsSubtitleConfig();
      const cues: SubtitleCue[] = Array.from({ length: 1500 }, (_, i) => ({
        id: `c-${i}`,
        start: i * 1.2,
        end: i * 1.2 + 1.0,
        text: `字幕 ${i}`,
        enabled: i % 7 !== 0,
        coverOriginal: false
      }));
      for (let k = 0; k < 2000; k += 1) {
        const t = (k * 0.91) % 1800;
        const got = getActiveSubtitleCueAtTime(cues, cfg, t);
        let expected: SubtitleCue | null = null;
        for (const c of cues) {
          if (!c.enabled) continue;
          if (t >= c.start - 0.001 && t <= c.end + 0.001) {
            if (!expected || c.start >= expected.start) expected = c;
          }
        }
        expect(got?.id ?? null).toBe(expected?.id ?? null);
      }

      const files: LocalMediaFile[] = Array.from({ length: 2000 }, (_, i) => ({
        id: `/tmp/f-${i}.mp4`,
        path: `/tmp/f-${i}.mp4`,
        fileName: i % 50 === 0 ? `金币雨特效_${i}.mp4` : `普通素材_${i}.mp4`,
        fileExtension: 'mp4',
        kind: 'video',
        folderRelativePath: '特效',
        folderLabel: '特效',
        fileSizeBytes: 1000 + i,
        modifiedAt: 1700000000000 + i
      }));
      const entries = files.map((file) => ({ file, tags: ['美区'] }));
      const filtered = filterMediaEntries(entries, {
        query: 'jby #美区',
        selectedFolder: '',
        searchScope: 'section',
        selectedTags: [],
        tagMatchMode: 'all',
        kindFilter: 'all'
      });
      expect(filtered.length).toBe(40);
      const sorted = sortMediaEntries(entries, 'name', 'asc');
      expect(sorted.length).toBe(2000);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('[BUG-055/056] pruneStalePreviewCache reclaims whisper tmp dirs, old proxies, thumbs & Cache jpgs', () => {
    const storageRoot = makeTempDir('dc-w3-cache-');
    const staleWhisperDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dramacut-whisper-'));
    try {
      const oldTime = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);

      const staleWav = path.join(staleWhisperDir, 'audio.wav');
      fs.writeFileSync(staleWav, 'wav');
      fs.utimesSync(staleWav, oldTime, oldTime);
      fs.utimesSync(staleWhisperDir, oldTime, oldTime);

      const proxyDir = getOverlayProxyCacheFolder(storageRoot);
      fs.mkdirSync(proxyDir, { recursive: true });
      const staleProxy = path.join(proxyDir, 'old-proxy.webm');
      fs.writeFileSync(staleProxy, 'webm-data');
      fs.utimesSync(staleProxy, oldTime, oldTime);

      const thumbDir = path.join(storageRoot, 'media-thumbs');
      fs.mkdirSync(thumbDir, { recursive: true });
      const staleThumb = path.join(thumbDir, 'old-thumb.jpg');
      fs.writeFileSync(staleThumb, 'jpg-data');
      fs.utimesSync(staleThumb, oldTime, oldTime);

      const coverDir = path.join(storageRoot, 'Cache');
      fs.mkdirSync(coverDir, { recursive: true });
      const staleCover = path.join(coverDir, 'old-cover.jpg');
      fs.writeFileSync(staleCover, 'cover-data');
      fs.utimesSync(staleCover, oldTime, oldTime);

      const freshProxy = path.join(proxyDir, 'fresh-proxy.webm');
      fs.writeFileSync(freshProxy, 'fresh');

      const res = pruneStalePreviewCache({ storageRoot, includeOsTemp: true });
      expect(res.deletedFiles).toBeGreaterThanOrEqual(4);
      expect(fs.existsSync(staleWhisperDir)).toBe(false);
      expect(fs.existsSync(staleProxy)).toBe(false);
      expect(fs.existsSync(staleThumb)).toBe(false);
      expect(fs.existsSync(staleCover)).toBe(false);
      expect(fs.existsSync(freshProxy)).toBe(true);
    } finally {
      fs.rmSync(storageRoot, { recursive: true, force: true });
      fs.rmSync(staleWhisperDir, { recursive: true, force: true });
    }
  });

  it('Adversarial closure (BUG-046/048/049/055): stable mediaPathRevision, async scanner, orphan EffectsAssets pruning & 60 FPS playhead isolation', async () => {
    // 1. BUG-046: unrelated status updates / slider edits must NOT bump mediaPathRevision
    const dir = makeTempDir('dc-w3-adv-');
    const ctrl = new StudioController({ storageRoot: dir });
    try {
      const internal = ctrl as unknown as { mediaPathRevision: number };
      ctrl.addEffectsBuiltinLayer('text', { text: 'drag' });
      const layerId = ctrl.project.effects.layers[0].id;
      const revBefore = internal.mediaPathRevision;
      ctrl.setStatusMessage('进度更新');
      ctrl.updateEffectsLayer(layerId, { opacity: 0.7 });
      ctrl.updateEffectsLayer(layerId, { opacity: 0.5 });
      expect(internal.mediaPathRevision).toBe(revBefore);
    } finally {
      ctrl.dispose();
      fs.rmSync(dir, { recursive: true, force: true });
    }

    // 2. BUG-048: async scanner + scanEffectsFontsFromSection match sync scan
    const libRoot = makeTempDir('dc-w3-asyncscan-');
    try {
      fs.mkdirSync(path.join(libRoot, '剧情素材', 'S1'), { recursive: true });
      fs.mkdirSync(path.join(libRoot, '特效素材', 'FX1'), { recursive: true });
      fs.mkdirSync(path.join(libRoot, '字体', '粗体'), { recursive: true });
      fs.writeFileSync(path.join(libRoot, '剧情素材', 'S1', 'ep1.mp4'), 'vid');
      fs.writeFileSync(path.join(libRoot, '特效素材', 'FX1', 'glow.mov'), 'mov');
      fs.writeFileSync(
        path.join(libRoot, '字体', '粗体', 'bold.ttf'),
        Buffer.concat([Buffer.from([0x00, 0x01, 0x00, 0x00]), Buffer.alloc(64)])
      );
      const syncSnap = scanUnifiedMediaLibrary(libRoot);
      const asyncSnap = await scanUnifiedMediaLibraryAsync(libRoot);
      expect(asyncSnap.drama.files.length).toBe(syncSnap.drama.files.length);
      expect(asyncSnap.effects.files.length).toBe(syncSnap.effects.files.length);
      expect(asyncSnap.fonts.files.length).toBe(syncSnap.fonts.files.length);
      const fontSnap = scanEffectsFontsFromSection(libRoot, asyncSnap.fonts);
      expect(fontSnap.fonts.length).toBe(1);
    } finally {
      fs.rmSync(libRoot, { recursive: true, force: true });
    }

    // 3. BUG-055: pruneOrphanEffectsAssets deletes stale unreferenced files but preserves active ones
    const orphanDir = makeTempDir('dc-w3-orphan-');
    try {
      const assetsDir = path.join(orphanDir, 'EffectsAssets');
      fs.mkdirSync(assetsDir, { recursive: true });
      const activeFile = path.join(assetsDir, 'referenced.png');
      const orphanFile = path.join(assetsDir, 'orphan.png');
      fs.writeFileSync(activeFile, 'keep');
      fs.writeFileSync(orphanFile, 'drop');
      const old = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
      fs.utimesSync(activeFile, old, old);
      fs.utimesSync(orphanFile, old, old);
      const pruned = pruneOrphanEffectsAssets({
        storageRoot: orphanDir,
        referencedPaths: new Set([activeFile]),
        gracePeriodMs: 24 * 60 * 60 * 1000
      });
      expect(pruned.deletedFiles).toBe(1);
      expect(fs.existsSync(activeFile)).toBe(true);
      expect(fs.existsSync(orphanFile)).toBe(false);
    } finally {
      fs.rmSync(orphanDir, { recursive: true, force: true });
    }

    // 4. BUG-049: RefCallback virtualizer + 60 FPS playhead isolation in all 3 giant workbenches
    const virtualHookSrc = fs.readFileSync(
      path.resolve('src/renderer/hooks/useVirtualWindow.ts'),
      'utf8'
    );
    expect(virtualHookSrc).toContain('React.RefCallback<HTMLDivElement>');
    expect(virtualHookSrc).toContain('typeof estimateRowHeight');

    const montageSrc = fs.readFileSync(
      path.resolve('src/renderer/components/MontageWorkbench.tsx'),
      'utf8'
    );
    expect(montageSrc).not.toContain('useStudioStore((s) => s.montagePlayback);');
    expect(montageSrc).toContain('MontagePlayheadScrubber');

    const stitchSrc = fs.readFileSync(
      path.resolve('src/renderer/components/StitchWorkbench.tsx'),
      'utf8'
    );
    expect(stitchSrc).not.toContain('useStudioStore((s) => s.stitchPlayback);');
    expect(stitchSrc).toContain('StitchTransportTrack');

    const effectsSrc = fs.readFileSync(
      path.resolve('src/renderer/components/EffectsWorkbench.tsx'),
      'utf8'
    );
    expect(effectsSrc).not.toContain('useStudioStore((s) => s.effectsRuntime);');
    expect(effectsSrc).toContain('EffectsStageWithPlayhead');
    expect(effectsSrc).toContain('EffectsTimelineWithPlayhead');
  });
});
