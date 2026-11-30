import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { StudioController } from '@main/studio-controller';
import { WhisperDownloader, type HttpTransport } from '@main/ai-providers';
import { ensureBuiltinSFXFile, resolvePlayableOverlayProxy } from '@main/effects-export';
import { disposeThumbnails, getMediaAssetThumbMeta } from '@main/media-thumbnails';
import {
  ensureFontsFolder,
  parseEmbeddedFontNameFromBuffer,
  renameEffectsFontAlias,
  scanEffectsFonts
} from '@main/effects-fonts';
import {
  ensureStandardMediaLibraryStructure,
  ingestExternalPaths,
  scanSectionMedia
} from '@main/media-library-fs';
import {
  isPrivateOrLoopbackHost,
  normalizePathForCompare,
  redactSensitiveText,
  resolveCanonicalPathAllowMissing
} from '@main/security-utils';
import {
  defaultDisplaySettings,
  defaultVoiceSettings,
  savePreferences
} from '@main/disk-and-secrets';
import { normalizeRestoredWindowBounds } from '@main/window-state';
import { DiskExistenceCache } from '@main/persistence-manager';
import { DualLaneQueueCoordinator } from '@main/task-queue-runner';
import {
  DesktopLifecycleCoordinator,
  type ActiveWorkSummary,
  type DesktopLifecycleHost
} from '@main/tray-and-lifecycle';
import { clearStorageCache, pruneStalePreviewCache } from '@main/cache-manager';
import { runFFmpeg } from '@main/media-engine';
import { resolveBinaryPath } from '@main/paths';
import {
  createTextTitleLayer,
  defaultEffectsPoolMeta,
  effectsPoolAssetKey,
  isSubtitleCueModified,
  normalizeEffectsLayerZIndices,
  resolveAssetTags,
  sortSubtitleCues
} from '@shared/effects-v2';
import { filterMediaEntries, parseSearchTokens } from '@shared/media-search';
import { EffectsBatchPairPlanner } from '@shared/effects-schedule';
import { computeAnalysisWindowSpans } from '@shared/ai-pricing';
import { resolveExportDimensions, type LocalMediaFile, type QueuedJob } from '@shared/types';
import { formatShortDate } from '@shared/theme';

function hasBundledFFmpeg(): boolean {
  try {
    return fs.existsSync(resolveBinaryPath('ffmpeg')) && fs.existsSync(resolveBinaryPath('ffprobe'));
  } catch {
    return false;
  }
}

async function generateSampleVideo(
  destPath: string,
  options?: { durationSec?: number; width?: number; height?: number; color?: string; freqHz?: number }
): Promise<string> {
  const dur = options?.durationSec ?? 2;
  const w = options?.width ?? 360;
  const h = options?.height ?? 640;
  const color = options?.color ?? 'blue';
  const freq = options?.freqHz ?? 440;
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  await runFFmpeg([
    '-y',
    '-f', 'lavfi',
    '-i', `color=c=${color}:s=${w}x${h}:d=${dur}:r=24`,
    '-f', 'lavfi',
    '-i', `sine=frequency=${freq}:duration=${dur}:sample_rate=44100`,
    '-c:v', 'libx264',
    '-preset', 'ultrafast',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-b:a', '64k',
    '-shortest',
    destPath
  ]);
  return destPath;
}

async function generateSampleAlphaMov(destPath: string, durationSec = 4): Promise<string> {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  await runFFmpeg([
    '-y',
    '-f', 'lavfi',
    '-i', `testsrc2=size=320x320:duration=${durationSec}:rate=24,format=argb`,
    '-c:v', 'qtrle',
    '-pix_fmt', 'argb',
    destPath
  ]);
  return destPath;
}

function buildOpenTypeNameBombTTF(recordCount: number, stringByteLen: number): Buffer {
  const headerSize = 12 + 16;
  const nameTableHeader = 6;
  const recordsBytes = recordCount * 12;
  const storageOffset = nameTableHeader + recordsBytes;
  const alignedStrLen = stringByteLen % 2 === 0 ? stringByteLen : stringByteLen - 1;
  const nameTableSize = storageOffset + alignedStrLen;
  const buf = Buffer.alloc(headerSize + nameTableSize);

  buf.writeUInt32BE(0x00010000, 0);
  buf.writeUInt16BE(1, 4);
  buf.writeUInt16BE(16, 6);
  buf.write('name', 12, 'ascii');
  buf.writeUInt32BE(headerSize, 20);
  buf.writeUInt32BE(nameTableSize, 24);

  const nt = headerSize;
  buf.writeUInt16BE(0, nt);
  buf.writeUInt16BE(recordCount, nt + 2);
  buf.writeUInt16BE(storageOffset, nt + 4);

  for (let i = 0; i < recordCount; i += 1) {
    const off = nt + 6 + i * 12;
    buf.writeUInt16BE(3, off);
    buf.writeUInt16BE(1, off + 2);
    buf.writeUInt16BE(0x0409, off + 4);
    buf.writeUInt16BE(4, off + 6);
    buf.writeUInt16BE(alignedStrLen, off + 8);
    buf.writeUInt16BE(0, off + 10);
  }
  const strBase = nt + storageOffset;
  for (let j = 0; j < alignedStrLen; j += 2) {
    buf[strBase + j] = 0x00;
    buf[strBase + j + 1] = 0x41;
  }
  return buf;
}

function createIsolatedStudio(
  baseDir: string,
  name: string,
  extra?: { whisperTransport?: HttpTransport }
): { ctrl: StudioController; storageRoot: string; mediaRoot: string; exportRoot: string } {
  const storageRoot = path.join(baseDir, `${name}-storage`);
  const mediaRoot = path.join(baseDir, `${name}-media`);
  const exportRoot = path.join(baseDir, `${name}-export`);
  ensureStandardMediaLibraryStructure(mediaRoot);
  fs.mkdirSync(exportRoot, { recursive: true });
  savePreferences(
    {
      voiceSettings: defaultVoiceSettings(),
      displaySettings: {
        ...defaultDisplaySettings(),
        mediaLibraryFolderPath: mediaRoot,
        exportFolderPath: exportRoot
      },
      mediaImportOperation: '复制（保留原件）'
    },
    storageRoot
  );
  const ctrl = new StudioController({
    storageRoot,
    persistDebounceMs: 0,
    enforceStrictPathGrants: false
  });
  if (extra?.whisperTransport) {
    (ctrl as unknown as { whisperDownloader: WhisperDownloader }).whisperDownloader =
      new WhisperDownloader(extra.whisperTransport);
  }
  return { ctrl, storageRoot, mediaRoot, exportRoot };
}

describe('Chaos QA P0 + P1 Regression Fixes (Batches 1-5)', () => {
  let rootDir = '';
  let sampleVideoA = '';
  let sampleVideoB = '';
  let sampleAlphaMov = '';

  beforeAll(async () => {
    const realTmp = fs.realpathSync(os.tmpdir());
    rootDir = fs.mkdtempSync(path.join(realTmp, 'dramacut-chaos-fixes-'));
    if (hasBundledFFmpeg()) {
      sampleVideoA = await generateSampleVideo(path.join(rootDir, 'samples', 'ep01.mp4'), {
        durationSec: 2,
        color: 'red',
        freqHz: 440
      });
      sampleVideoB = await generateSampleVideo(path.join(rootDir, 'samples', 'ep02.mp4'), {
        durationSec: 2,
        color: 'green',
        freqHz: 550
      });
      sampleAlphaMov = await generateSampleAlphaMov(
        path.join(rootDir, 'samples', 'fx_alpha.mov'),
        4
      );
    }
  }, 60_000);

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  afterAll(() => {
    if (rootDir && fs.existsSync(rootDir)) {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  // =========================================================================
  // BATCH 1: P0 Infinite Loop / Deadlock / Concurrency Guards
  // =========================================================================
  describe('Batch 1: P0 死循环 / 死锁 / 并发竞争防线', () => {
    it('CHAOS-01: deduplicateProjectNameSafe handles >=48-char identical prefixes without hanging', () => {
      const { ctrl } = createIsolatedStudio(rootDir, 'b1-prefix');
      try {
        const longPrefix = 'A'.repeat(56);
        const t0 = performance.now();
        ctrl.createProject(`${longPrefix}_V1`);
        ctrl.createProject(`${longPrefix}_V2`);
        ctrl.createProject(`${longPrefix}_V3`);
        const elapsed = performance.now() - t0;

        expect(elapsed).toBeLessThan(1000);
        expect(ctrl.library.projects.length).toBeGreaterThanOrEqual(4);
        const dirSet = new Set(
          ctrl.library.projects.slice(1).map((p) => path.basename(ctrl.getProjectExportDir(p)).toLowerCase())
        );
        expect(dirSet.size).toBe(3);
      } finally {
        ctrl.dispose();
      }
    });

    it('CHAOS-02: WhisperDownloader aborts half-open streams promptly, recovers retry, and blocks post-stream commit on abort', async () => {
      let calls = 0;
      const transport: HttpTransport = async (_url, init) => {
        calls += 1;
        if (calls === 1) {
          // Simulate half-open TCP stream: delivers 1 chunk then hangs forever ignoring underlying cancel
          let emitted = false;
          const body = new ReadableStream<Uint8Array>({
            pull(controller) {
              if (!emitted) {
                emitted = true;
                controller.enqueue(new Uint8Array(64 * 1024));
                return;
              }
              return new Promise(() => {
                // Intentionally never resolves to simulate hung TCP socket
              });
            }
          });
          return new Response(body, {
            status: 200,
            headers: { 'content-length': String(10 * 1024 * 1024) }
          });
        }
        // Second call immediately checks signal or returns small error to verify retry was NOT swallowed
        if (init?.signal?.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        return new Response('server unavailable', { status: 503 });
      };

      const { ctrl } = createIsolatedStudio(rootDir, 'b1-whisper', { whisperTransport: transport });
      try {
        ctrl.startWhisperDownload('ggml-small.bin');
        expect(ctrl.whisperDownload?.model).toBe('ggml-small.bin');

        // Wait briefly for first chunk then cancel
        await new Promise((r) => setTimeout(r, 80));
        // Blocking deletion while actively downloading sets issue instead of deleting
        ctrl.removeWhisperModel('ggml-small.bin');
        expect(ctrl.issue).toContain('正在下载');

        const cancelStart = performance.now();
        ctrl.cancelWhisperDownload();

        // Must clear whisperDownload quickly instead of deadlocking forever
        for (let i = 0; i < 40 && ctrl.whisperDownload !== null; i += 1) {
          await new Promise((r) => setTimeout(r, 25));
        }
        expect(performance.now() - cancelStart).toBeLessThan(1500);
        expect(ctrl.whisperDownload).toBeNull();

        // Subsequent retry must NOT be silently swallowed
        ctrl.startWhisperDownload('ggml-small.bin');
        await new Promise((r) => setTimeout(r, 120));
        expect(calls).toBeGreaterThanOrEqual(2);
      } finally {
        ctrl.dispose();
      }

      // Verify post-EOF abort does NOT rename .part staging file into destination
      const postAbortFolder = path.join(rootDir, 'b1-whisper-post-abort');
      fs.mkdirSync(postAbortFolder, { recursive: true });
      const abortCtrl = new AbortController();
      const postAbortDownloader = new WhisperDownloader(async () => {
        const payload = Buffer.alloc(1024);
        payload.write('ggml', 0, 'ascii');
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(payload);
            // Abort right as the last chunk is pushed (before commit/rename)
            abortCtrl.abort(new DOMException('已取消', 'AbortError'));
            c.close();
          }
        });
        return new Response(body, {
          status: 200,
          headers: { 'content-length': String(payload.length) }
        });
      });
      await expect(
        postAbortDownloader.download({
          model: 'ggml-small.bin',
          folder: postAbortFolder,
          signal: abortCtrl.signal,
          onProgress: () => {}
        })
      ).rejects.toThrow();
      expect(fs.existsSync(path.join(postAbortFolder, 'ggml-small.bin'))).toBe(false);
    });

    it('CHAOS-07: trashMediaLibraryFiles & moveMediaLibraryFiles pre-validate full batch atomically before disk mutation', async () => {
      const { ctrl, mediaRoot } = createIsolatedStudio(rootDir, 'b1-atomic-ml');
      try {
        const fxBorderDir = path.join(mediaRoot, '特效素材', '边框');
        fs.mkdirSync(fxBorderDir, { recursive: true });
        const goodFile = path.join(fxBorderDir, 'verified_gold.mp4');
        const trapFile = path.join(fxBorderDir, '.hidden_trap.mp4');
        fs.copyFileSync(sampleVideoA, goodFile);
        fs.writeFileSync(trapFile, Buffer.from('trap'));

        ctrl.refreshMediaLibrary(false);
        const key = effectsPoolAssetKey({ folderRelativePath: '边框', fileName: 'verified_gold.mp4', path: goodFile });
        ctrl.toggleEffectsPoolAssetVerified(key);
        expect(ctrl.library.effectsPoolMeta.verifiedAssets[key]).toBe(true);

        // Batch trash with 1 valid + 1 disallowed dotfile MUST throw BEFORE touching goodFile
        await expect(
          ctrl.trashMediaLibraryFiles([goodFile, trapFile])
        ).rejects.toThrow();
        expect(fs.existsSync(goodFile)).toBe(true);
        expect(ctrl.library.effectsPoolMeta.verifiedAssets[key]).toBe(true);

        // Batch move with 1 valid + 1 disallowed dotfile MUST throw BEFORE moving goodFile
        const targetSubdir = path.join(mediaRoot, '特效素材', '转场');
        fs.mkdirSync(targetSubdir, { recursive: true });
        expect(() =>
          ctrl.moveMediaLibraryFiles([goodFile, trapFile], 'effects', '转场')
        ).toThrow();
        expect(fs.existsSync(goodFile)).toBe(true);
        expect(fs.existsSync(path.join(targetSubdir, 'verified_gold.mp4'))).toBe(false);
      } finally {
        ctrl.dispose();
      }
    });

    it('CHAOS-10: protects importing project from removeSources/renameProject/deleteProject, isolates proxy aborts, and clears thumbnails on dispose', async () => {
      expect(hasBundledFFmpeg()).toBe(true);
      const { ctrl } = createIsolatedStudio(rootDir, 'b1-locks');
      try {
        await ctrl.addSources([sampleVideoA]);
        const proj = ctrl.project;
        const srcId = proj.sources[0].id;

        // Simulate active addSources lock
        ctrl.importingProjectID = proj.id;
        ctrl.removeSources([srcId]);
        expect(ctrl.project.sources.length).toBe(1);
        expect(ctrl.issue).toContain('正在导入');

        ctrl.issue = '';
        ctrl.renameProject(proj.id, 'ShouldBeBlocked');
        expect(ctrl.project.name).not.toBe('ShouldBeBlocked');
        expect(ctrl.issue).toContain('正在导入');
        ctrl.importingProjectID = null;

        // Auxiliary project lock blocks deleteProject during importPathsToEffects
        ctrl.createProject('AuxLockTarget');
        const targetProj = ctrl.project;
        const importPromise = ctrl.importPathsToEffects([sampleVideoA, sampleVideoB]);
        ctrl.deleteProject(targetProj.id);
        expect(ctrl.library.projects.some((p) => p.id === targetProj.id)).toBe(true);
        await importPromise;
        expect(ctrl.library.projects.find((p) => p.id === targetProj.id)?.effects.items.length).toBe(2);
      } finally {
        ctrl.dispose();
      }

      // Ref-counted proxy transcode: aborting Caller A must NOT kill innocent Caller B
      const proxyCacheDir = path.join(rootDir, 'b1-proxy-cache');
      fs.mkdirSync(proxyCacheDir, { recursive: true });
      const ctrlA = new AbortController();
      const ctrlB = new AbortController();
      const pA = resolvePlayableOverlayProxy(sampleAlphaMov, true, proxyCacheDir, ctrlA.signal);
      const pB = resolvePlayableOverlayProxy(sampleAlphaMov, true, proxyCacheDir, ctrlB.signal);
      setTimeout(() => ctrlA.abort(new DOMException('已取消', 'AbortError')), 100);
      const [resA, resB] = await Promise.allSettled([pA, pB]);
      expect(resA.status).toBe('rejected');
      expect(resB.status).toBe('fulfilled');
      if (resB.status === 'fulfilled') {
        expect(fs.existsSync(resB.value)).toBe(true);
      }

      // disposeThumbnails synchronously clears inFlight so immediate next request succeeds
      const thumbStorage = path.join(rootDir, 'b1-thumb-dispose');
      fs.mkdirSync(thumbStorage, { recursive: true });
      const req1 = getMediaAssetThumbMeta(sampleVideoA, thumbStorage);
      disposeThumbnails();
      await req1.catch(() => null);
      const req2 = await getMediaAssetThumbMeta(sampleVideoA, thumbStorage);
      expect(req2).not.toBeNull();
      expect(req2?.duration).toBeGreaterThan(0);

      // Corrupt 0-byte builtin SFX WAV is regenerated instead of reused
      const sfxCacheDir = path.join(rootDir, 'b1-sfx-cache');
      fs.mkdirSync(sfxCacheDir, { recursive: true });
      const sfxPath = ensureBuiltinSFXFile('清脆金币收银风', '领奖弹窗', sfxCacheDir);
      fs.writeFileSync(sfxPath, Buffer.alloc(0));
      const repairedPath = ensureBuiltinSFXFile('清脆金币收银风', '领奖弹窗', sfxCacheDir);
      expect(fs.statSync(repairedPath).size).toBeGreaterThan(44);
    }, 30_000);
  });

  // =========================================================================
  // BATCH 2: Extreme Scale / Memory Safety / Filesystem & Font Consistency
  // =========================================================================
  describe('Batch 2: 极端规模 / 内存安全 / 文件系统与字体一致性', () => {
    it('CHAOS-04: neutralizes OpenType name-table CPU/OOM bomb and skips 0-byte fonts', () => {
      const bombBuf = buildOpenTypeNameBombTTF(3000, 16 * 1024);
      const t0 = performance.now();
      const parsed = parseEmbeddedFontNameFromBuffer(bombBuf);
      const elapsed = performance.now() - t0;

      expect(elapsed).toBeLessThan(80);
      expect(typeof parsed === 'string' || parsed === null).toBe(true);

      const mediaRoot = path.join(rootDir, 'b2-empty-font');
      ensureStandardMediaLibraryStructure(mediaRoot);
      const fontsDir = ensureFontsFolder(mediaRoot);
      fs.writeFileSync(path.join(fontsDir, 'empty.ttf'), Buffer.alloc(0));
      const snap = scanEffectsFonts(mediaRoot);
      expect(snap.fonts.some((f) => f.fileName === 'empty.ttf')).toBe(false);
    });

    it('CHAOS-05: resolveAssetTags stays O(1)/O(N) across 1,200 files instead of O(N²)', () => {
      const mediaRoot = path.join(rootDir, 'b2-tags-root');
      const meta = defaultEffectsPoolMeta();
      const files: LocalMediaFile[] = [];
      for (let i = 0; i < 1200; i += 1) {
        const p = path.join(mediaRoot, '特效素材', '边框', `fx_${i}.mp4`);
        const f: LocalMediaFile = {
          id: `f_${i}`,
          fileName: `fx_${i}.mp4`,
          fileExtension: 'mp4',
          path: p,
          folderRelativePath: '边框',
          folderLabel: '边框',
          kind: 'video',
          fileSizeBytes: 1024,
          modifiedAt: Date.now()
        };
        const key = effectsPoolAssetKey(f);
        meta.assetTags[key] = ['爆款', `tag_${i % 20}`];
        files.push(f);
      }

      const t0 = performance.now();
      let totalTags = 0;
      for (const f of files) {
        totalTags += resolveAssetTags(f, meta).length;
      }
      const elapsed = performance.now() - t0;
      expect(totalTags).toBe(2400);
      expect(elapsed).toBeLessThan(120);
    });

    it('CHAOS-11: sets truncated flag past 5000 files, aligns depth-7 font scan/rename, makes .hidden_pack visible, stops empty dir pollution, and rejects ELOOP', () => {
      // 1. >5000 files -> truncated = true
      const bulkRoot = path.join(rootDir, 'b2-bulk-5010');
      const bulkSub = path.join(bulkRoot, 'batch');
      fs.mkdirSync(bulkSub, { recursive: true });
      for (let i = 0; i < 5010; i += 1) {
        fs.writeFileSync(path.join(bulkSub, `f_${i}.png`), 'x');
      }
      const scanned = scanSectionMedia({
        rootPath: bulkRoot,
        section: 'effects',
        allowedKinds: new Set(['video', 'image', 'audio']),
        includeEmptyFolders: true,
        rootTitle: '特效素材'
      });
      expect(scanned.files.length).toBe(5000);
      expect(scanned.truncated).toBe(true);

      // 2. Depth-7 nested font visible AND renameable consistently
      const fontMediaRoot = path.join(rootDir, 'b2-depth7-font');
      ensureStandardMediaLibraryStructure(fontMediaRoot);
      const fontsRoot = ensureFontsFolder(fontMediaRoot);
      const deepFontDir = path.join(fontsRoot, 'd1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7');
      fs.mkdirSync(deepFontDir, { recursive: true });
      const deepFontPath = path.join(deepFontDir, 'DeepFont.ttf');
      fs.writeFileSync(deepFontPath, buildOpenTypeNameBombTTF(1, 16));

      const snapBefore = scanEffectsFonts(fontMediaRoot);
      const deepFont = snapBefore.fonts.find((f) => f.fileName === 'DeepFont.ttf');
      expect(deepFont).toBeDefined();
      renameEffectsFontAlias(fontMediaRoot, deepFont!.id, '深层测试字体');
      const snapAfter = scanEffectsFonts(fontMediaRoot);
      expect(snapAfter.fonts.find((f) => f.id === deepFont!.id)?.displayName).toBe('深层测试字体');

      // 3. ingestExternalPaths strips leading dot on .hidden_pack so imported file is visible
      const ingestLib = path.join(rootDir, 'b2-ingest-lib');
      ensureStandardMediaLibraryStructure(ingestLib);
      const hiddenSrcDir = path.join(rootDir, 'b2-src-hidden', '.hidden_pack');
      fs.mkdirSync(hiddenSrcDir, { recursive: true });
      fs.copyFileSync(sampleVideoA, path.join(hiddenSrcDir, 'clip.mp4'));
      const resHidden = ingestExternalPaths({
        rootPath: ingestLib,
        section: 'effects',
        targetRelPath: '',
        sourcePaths: [hiddenSrcDir],
        operation: '复制（保留原件）'
      });
      expect(resHidden.importedCount).toBe(1);
      const afterHiddenScan = scanSectionMedia({
        rootPath: path.join(ingestLib, '特效素材'),
        section: 'effects',
        allowedKinds: new Set(['video', 'image', 'audio']),
        includeEmptyFolders: true,
        rootTitle: '特效素材'
      });
      expect(afterHiddenScan.files.some((f) => f.fileName === 'clip.mp4')).toBe(true);

      // 4. 40-level empty directory import creates ZERO empty dirs in library
      let emptyDirCursor = path.join(rootDir, 'b2-empty-40', 'lvl0');
      for (let i = 1; i <= 40; i += 1) {
        emptyDirCursor = path.join(emptyDirCursor, `lvl${i}`);
      }
      fs.mkdirSync(emptyDirCursor, { recursive: true });
      const emptyDestRoot = path.join(ingestLib, '特效素材', '空测');
      fs.mkdirSync(emptyDestRoot, { recursive: true });
      const resEmpty = ingestExternalPaths({
        rootPath: ingestLib,
        section: 'effects',
        targetRelPath: '空测',
        sourcePaths: [path.join(rootDir, 'b2-empty-40', 'lvl0')],
        operation: '复制（保留原件）'
      });
      expect(resEmpty.importedCount).toBe(0);
      expect(fs.readdirSync(emptyDestRoot)).toEqual([]);

      // 5. Cyclic symlink ELOOP throws instead of silently returning unresolved path
      const symDir = path.join(rootDir, 'b2-symlinks');
      fs.mkdirSync(symDir, { recursive: true });
      const cycA = path.join(symDir, 'cycleA');
      const cycB = path.join(symDir, 'cycleB');
      fs.symlinkSync(cycB, cycA);
      fs.symlinkSync(cycA, cycB);
      expect(() => resolveCanonicalPathAllowMissing(cycA)).toThrow();
    });

    it('CHAOS-09B: bounds giant clipboard search paste, 130k layer z-index normalization, cross-product pairing, and analysis windows', () => {
      // 1. Giant clipboard paste token capping + fast search over 5000 items
      const giantQuery = Array.from({ length: 800 }, (_, i) => `词${i}`).join(' ');
      const parsed = parseSearchTokens(giantQuery);
      expect(parsed.textTokens.length).toBeLessThanOrEqual(16);

      const entries = Array.from({ length: 5000 }, (_, i) => ({
        file: {
          id: `e_${i}`,
          fileName: `短视频爆款特效素材_${i}.mp4`,
          fileExtension: 'mp4',
          path: `/tmp/fx_${i}.mp4`,
          folderRelativePath: '边框',
          folderLabel: '边框',
          kind: 'video' as const,
          fileSizeBytes: 1024,
          modifiedAt: 0
        },
        tags: ['热门', '转场']
      }));
      const t0 = performance.now();
      filterMediaEntries(entries, {
        query: giantQuery,
        selectedFolder: '',
        searchScope: 'section',
        selectedTags: [],
        tagMatchMode: 'all',
        kindFilter: 'all'
      });
      expect(performance.now() - t0).toBeLessThan(200);

      // 2. 130,000 layers do NOT throw RangeError: Maximum call stack size exceeded
      const layers = Array.from({ length: 130_000 }, (_, i) =>
        createTextTitleLayer({ existingLayers: [], text: `T${i}` })
      );
      expect(() => normalizeEffectsLayerZIndices(layers)).not.toThrow();

      // 3. EffectsBatchPairPlanner caps huge 400x400 cross product <= 5000
      const baseItems = Array.from({ length: 400 }, (_, i) => ({
        id: `b_${i}`,
        name: `b_${i}`,
        path: `/tmp/b_${i}.mp4`,
        width: 1080,
        height: 1920,
        duration: 10,
        sourceBadge: 'test',
        selectedForBatch: true
      }));
      const ovItems = Array.from({ length: 400 }, (_, i) => ({
        id: `o_${i}`,
        name: `o_${i}`,
        path: `/tmp/o_${i}.mov`,
        width: 1080,
        height: 1920,
        duration: 5,
        hasAlpha: true,
        codecName: 'qtrle',
        sourceBadge: 'test',
        selectedForBatch: true,
        trimStart: 0,
        trimEnd: null
      }));
      const pairs = EffectsBatchPairPlanner.pair({
        baseItems,
        overlayItems: ovItems,
        strategy: '多乘多交叉裂变'
      });
      expect(pairs.length).toBeLessThanOrEqual(5000);

      // 4. computeAnalysisWindowSpans caps extreme duration <= 1000 windows
      const windows = computeAnalysisWindowSpans(1e9, 0);
      expect(windows.length).toBeLessThanOrEqual(1000);
    });
  });

  // =========================================================================
  // BATCH 3: Corrupt Data Defenses / Security / Protocol / Bounds
  // =========================================================================
  describe('Batch 3: 损坏数据防线 / 导出与缩略图加固 / 安全边界', () => {
    it('CHAOS-03: sanitizes tampered library.json inner fields and protects media protocol & subtitle helpers', () => {
      const storageRoot = path.join(rootDir, 'b3-tampered-lib');
      fs.mkdirSync(storageRoot, { recursive: true });
      const tampered = {
        schemaVersion: 2,
        current: 0,
        projects: [
          {
            id: 'proj-tampered-1',
            name: 'Tampered',
            sources: [],
            clips: [],
            exports: [],
            stitch: {
              slots: [
                {
                  id: 'slot-1',
                  name: '槽位1',
                  items: [
                    { id: 'bad-stitch-item', name: 'MissingPayload' }
                  ]
                }
              ],
              combinations: []
            },
            effects: {
              items: [
                {
                  id: 'fx-item-1',
                  name: 'ExtremeDur',
                  path: sampleVideoA,
                  width: 1080,
                  height: 1920,
                  duration: 86400,
                  selectedForBatch: true,
                  subtitleCues: [
                    { id: 'c1', start: 0, end: 2, text: null }
                  ]
                }
              ],
              overlayItems: [{ id: 'bad-ov', name: 'NoPath' }],
              layers: []
            }
          }
        ]
      };
      fs.writeFileSync(path.join(storageRoot, 'library.json'), JSON.stringify(tampered), 'utf8');

      const ctrl = new StudioController({
        storageRoot,
        persistDebounceMs: 0,
        enforceStrictPathGrants: false
      });
      try {
        const proj = ctrl.project;
        // Invalid stitch item without payload was stripped
        expect(proj.stitch.slots[0]?.items.length ?? 0).toBe(0);
        // Invalid overlay item without path was stripped
        expect(proj.effects.overlayItems.length).toBe(0);
        // Extreme duration was clamped <= 14400
        expect(proj.effects.items[0].duration).toBeLessThanOrEqual(14400);
        // Subtitle cue text coerced from null to string
        expect(typeof proj.effects.items[0].subtitleCues?.[0]?.text).toBe('string');
        // Media protocol cache does NOT crash on tampered library
        expect(() => ctrl.isAllowedMediaProtocolPath(sampleVideoA)).not.toThrow();
      } finally {
        ctrl.dispose();
      }

      // Subtitle helpers survive null text / NaN start
      expect(() =>
        isSubtitleCueModified({
          id: '1',
          start: 0,
          end: 1,
          text: null as unknown as string,
          enabled: true,
          coverOriginal: false
        })
      ).not.toThrow();
      expect(() =>
        sortSubtitleCues([
          { id: 'a', start: Number.NaN, end: 2, text: 'a', enabled: true, coverOriginal: false },
          { id: 'b', start: 1, end: 2, text: 'b', enabled: true, coverOriginal: false }
        ])
      ).not.toThrow();
    });

    it('CHAOS-12: blocks .meta.json traversal, clamps window bounds, closes 5 SSRF bypasses, redacts secrets, and guards NaN dimensions/dates', async () => {
      // 1. .meta.json path traversal blocked
      const thumbStorage = path.join(rootDir, 'b3-thumb-traversal');
      const cacheDir = path.join(thumbStorage, 'media-thumbs');
      fs.mkdirSync(cacheDir, { recursive: true });
      const secretFile = path.join(thumbStorage, 'escaped_secret.txt');
      fs.writeFileSync(secretFile, 'TOP_SECRET');
      const realVid = fs.realpathSync(sampleVideoA);
      const st = fs.statSync(realVid);
      const fp = `${st.size}-${Math.round(st.mtimeMs)}`;
      const keyHash = crypto.createHash('sha1').update(`${realVid}|${fp}`).digest('hex').slice(0, 20);
      fs.writeFileSync(
        path.join(cacheDir, `${keyHash}.meta.json`),
        JSON.stringify({
          version: 3,
          fingerprint: fp,
          width: 360,
          height: 640,
          duration: 2,
          hasAudio: true,
          thumbFileName: '../escaped_secret.txt'
        })
      );
      const meta = await getMediaAssetThumbMeta(sampleVideoA, thumbStorage);
      expect(meta).not.toBeNull();
      expect(meta?.thumbPath).not.toContain('escaped_secret.txt');

      // 2. Window bounds clamped when displays list is empty
      const bounds = normalizeRestoredWindowBounds(
        { width: 99999999, height: 99999999, x: 0, y: 0, isMaximized: false },
        []
      );
      expect(bounds.width).toBeLessThanOrEqual(8192);
      expect(bounds.height).toBeLessThanOrEqual(8192);

      // 3. SSRF bypasses closed
      for (const host of [
        'localhost.',
        '0:0:0:0:0:0:0:1',
        '0:0:0:0:0:ffff:127.0.0.1',
        '224.0.0.1',
        '255.255.255.255',
        'ff02::1'
      ]) {
        expect(isPrivateOrLoopbackHost(host), `Expected ${host} to be blocked`).toBe(true);
      }

      // 4. Sensitive text redaction
      const rawLog =
        'Fetch failed at https://admin:SuperSecretPass99@api.example.com/v1?key=AIzaSySecretGeminiKey1234567890&token=mySecretToken999';
      const redacted = redactSensitiveText(rawLog);
      expect(redacted).not.toContain('SuperSecretPass99');
      expect(redacted).not.toContain('AIzaSySecretGeminiKey1234567890');
      expect(redacted).not.toContain('mySecretToken999');

      // 5. Case-folding on darwin/win32
      if (process.platform === 'darwin' || process.platform === 'win32') {
        expect(normalizePathForCompare('/Users/Test/Media')).toBe(
          normalizePathForCompare('/users/test/media')
        );
      }

      // 6. NaN export dimensions & Invalid Date guard
      const dims = resolveExportDimensions('沿用首段画幅', Number.NaN, -100);
      expect(dims.width).toBeGreaterThan(0);
      expect(dims.height).toBeGreaterThan(0);
      expect(Number.isFinite(dims.width)).toBe(true);
      expect(Number.isFinite(dims.height)).toBe(true);
      expect(formatShortDate(Number.NaN)).not.toContain('NaN');
    });
  });

  // =========================================================================
  // BATCH 4: Monotonic Clocks & Lifecycle State Machine
  // =========================================================================
  describe('Batch 4: 全链路单调时钟 + 生命周期状态机修复', () => {
    it('CHAOS-08A: DiskExistenceCache, DualLaneQueueCoordinator & DesktopLifecycleCoordinator survive -1h/-30d clock rollback', async () => {
      // 1. DiskExistenceCache uses monotonic clock (not Date.now)
      const tmpFile = path.join(rootDir, 'b4-exist-test.txt');
      fs.writeFileSync(tmpFile, 'hello');
      const cache = new DiskExistenceCache({ ttlMs: 100 });
      expect(cache.exists(tmpFile)).toBe(true);
      fs.unlinkSync(tmpFile);
      const realNow = Date.now();
      vi.spyOn(Date, 'now').mockReturnValue(realNow - 3600_000);
      await new Promise((r) => setTimeout(r, 125));
      expect(cache.exists(tmpFile)).toBe(false);
      vi.restoreAllMocks();

      // 2. DualLaneQueueCoordinator progress throttle never overflows 32-bit timer on -30d clock jump
      const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
      const progressEvents: unknown[] = [];
      const queue: QueuedJob[] = [];
      const runner = new DualLaneQueueCoordinator({
        getQueue: () => queue,
        executeJob: async () => {},
        onJobError: () => {},
        onStructureChanged: () => {},
        onProgressEvent: (evt) => progressEvents.push(evt),
        getWhisperDownload: () => null,
        getImportPhase: () => '',
        progressThrottleMs: 100
      });
      const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
      runner.reportAuxiliaryProgress('phase-1', true);
      // Roll Date.now() back 30 days!
      nowSpy.mockReturnValue(Date.now() - 30 * 24 * 3600 * 1000);
      runner.reportAuxiliaryProgress('phase-2', false);
      const delays = setTimeoutSpy.mock.calls.map((c) => Number(c[1] ?? 0));
      for (const d of delays) {
        expect(d).toBeLessThanOrEqual(200);
        expect(d).toBeGreaterThanOrEqual(0);
      }
      runner.abortAll();
      vi.restoreAllMocks();

      // 3. StudioController export dedup not poisoned by -1h clock jump
      const { ctrl } = createIsolatedStudio(rootDir, 'b4-export-dedup');
      try {
        const realDateNow = Date.now();
        const spy = vi.spyOn(Date, 'now').mockReturnValue(realDateNow);
        const isDup = (ctrl as unknown as { isDuplicateExportSubmit: (k: string) => boolean }).isDuplicateExportSubmit.bind(ctrl);
        expect(isDup('export-key-1')).toBe(false);
        expect(isDup('export-key-1')).toBe(true);
        // Roll wall clock back 1h, wait >2s or verify monotonic behavior: rolling wall clock does NOT extend dedup indefinitely
        spy.mockReturnValue(realDateNow - 3600_000);
        expect(isDup('export-key-2')).toBe(false);
      } finally {
        ctrl.dispose();
        vi.restoreAllMocks();
      }
    });

    it('CHAOS-08B: +48h forward wall-clock jump does NOT wipe active .tmp files or expire freshly authorized save paths', () => {
      const cacheRoot = path.join(rootDir, 'b4-clock-forward-cache');
      const cacheDir = path.join(cacheRoot, 'Cache');
      fs.mkdirSync(cacheDir, { recursive: true });
      const activeTmp = path.join(cacheDir, 'export_in_progress.tmp');
      fs.writeFileSync(activeTmp, 'active-bytes');

      const realNow = Date.now();
      vi.spyOn(Date, 'now').mockReturnValue(realNow + 48 * 3600 * 1000);

      pruneStalePreviewCache({ storageRoot: cacheRoot });
      expect(fs.existsSync(activeTmp)).toBe(true);

      clearStorageCache({ storageRoot: cacheRoot, categories: ['previews'] });
      expect(fs.existsSync(activeTmp)).toBe(true);

      // Freshly authorized save path remains valid under +48h wall-clock jump
      const { ctrl } = createIsolatedStudio(rootDir, 'b4-save-grant');
      try {
        const targetOut = path.join(rootDir, 'b4-out.mp4');
        (ctrl as unknown as { authorizeSavePath: (p: string) => void }).authorizeSavePath(targetOut);
        expect(() =>
          (
            ctrl as unknown as {
              validateExportDestinationPath: (p: string, exts: string[], l: string) => string;
            }
          ).validateExportDestinationPath(targetOut, ['.mp4'], '混剪成片')
        ).not.toThrow();
      } finally {
        ctrl.dispose();
        vi.restoreAllMocks();
      }
    });

    it('CHAOS-12E: DesktopLifecycleCoordinator suppresses false completion alert on failure and resets isQuitting if confirm dialog rejects', async () => {
      let summary: ActiveWorkSummary = { count: 1, phase: '导出中', progressFraction: 0.5 };
      const notifyCompleted = vi.fn();
      let rejectDialog = false;

      const host: DesktopLifecycleHost = {
        platform: 'darwin',
        getActiveWorkSummary: () => summary,
        isTrayAvailable: () => true,
        getWindowState: () => ({ exists: true, visible: false, minimized: false }),
        showAndFocusWindow: () => {},
        hideWindow: () => {},
        closeWindowNow: () => {},
        quitAppNow: () => {},
        cancelAllBackgroundWork: () => {},
        settleRenderSessions: () => {},
        openSettings: () => {},
        showConfirmDialog: async () => {
          if (rejectDialog) throw new Error('native dialog crashed');
          return 2;
        },
        applyTrayMenu: () => {},
        applyTaskbarProgress: () => {},
        notifyBackgroundWorkCompleted: notifyCompleted
      };

      const coordinator = new DesktopLifecycleCoordinator(host);

      try {
        // Minimize to tray while busy, then finish with failure -> must NOT emit false completion notification
        (coordinator as unknown as { hiddenToTray: boolean }).hiddenToTray = true;
        coordinator.syncStatus({ immediate: true });
        summary = { count: 0, phase: '', progressFraction: null, hasFailure: true };
        coordinator.syncStatus({ immediate: true });
        expect(notifyCompleted).not.toHaveBeenCalled();

        // Dialog reject during handleBeforeQuit resets isQuitting and does NOT leak unhandled rejection
        summary = { count: 1, phase: '导出中', progressFraction: 0.5 };
        rejectDialog = true;
        let prevented = false;
        coordinator.handleBeforeQuit(() => {
          prevented = true;
        });
        expect(prevented).toBe(true);
        await new Promise((r) => setTimeout(r, 30));
        expect(coordinator.quitting).toBe(false);
      } finally {
        coordinator.dispose();
      }
    });
  });

  // =========================================================================
  // BATCH 5: Renderer Store & UI Defense Invariants
  // =========================================================================
  describe('Batch 5: 渲染层 Store / 快捷键 / 跨项目隔离防线', () => {
    it('CHAOS-06 & CHAOS-12F: useStudioStore handles float/NaN current, missing arrays, controllerSessionID reset, confirmDialog cleanup, and hasBlockingIssue', async () => {
      const storePath = '../src/renderer/store/useStudioStore';
      const { useStudioStore, getCurrentProject, hasBlockingIssue } = await import(storePath);
      const { ctrl: ctrl1 } = createIsolatedStudio(rootDir, 'b5-store-1');
      const { ctrl: ctrl2 } = createIsolatedStudio(rootDir, 'b5-store-2');
      try {
        const snap1 = ctrl1.getSnapshot();
        useStudioStore.setState({ snapshot: null, confirmDialog: null, lockedModalDismissed: false });

        // Float & NaN current handled safely
        expect(
          getCurrentProject({ ...snap1, library: { ...snap1.library, current: 0.5 } })?.id
        ).toBe(snap1.library.projects[0].id);
        expect(
          getCurrentProject({ ...snap1, library: { ...snap1.library, current: Number.NaN } })?.id
        ).toBe(snap1.library.projects[0].id);

        // Missing arrays do NOT crash setSnapshot outside ErrorBoundary
        expect(() =>
          useStudioStore.getState().setSnapshot({
            ...snap1,
            stateVersion: 100,
            library: {
              ...snap1.library,
              projects: [
                {
                  ...snap1.library.projects[0],
                  sources: undefined as unknown as [],
                  clips: undefined as unknown as []
                }
              ]
            }
          })
        ).not.toThrow();

        // New controllerSessionID accepted even when stateVersion resets to 0/1
        const snap2 = ctrl2.getSnapshot();
        expect(snap2.controllerSessionID).toBeTruthy();
        expect(snap2.controllerSessionID).not.toBe(snap1.controllerSessionID);
        useStudioStore.getState().setSnapshot({ ...snap2, message: '恢复会话' });
        expect(useStudioStore.getState().snapshot?.message).toBe('恢复会话');

        // Confirm dialog is auto-dismissed (resolved false) on project switch
        let confirmResolved: boolean | null = null;
        const confirmPromise = new Promise<boolean>((resolve) => {
          useStudioStore.getState().openConfirmDialog({
            title: '删除确认',
            message: '确认删除？',
            danger: true,
            resolve: (ok: boolean) => {
              confirmResolved = ok;
              resolve(ok);
            }
          });
        });
        const snap2Switched = ctrl2.createProject('SwitchTarget');
        useStudioStore.getState().setSnapshot(snap2Switched);
        expect(useStudioStore.getState().confirmDialog).toBeNull();
        expect(await confirmPromise).toBe(false);
        expect(confirmResolved).toBe(false);

        // hasBlockingIssue respects lockedModalDismissed
        useStudioStore.setState({
          snapshot: { ...snap2, locked: true, issue: 'library.json 已损坏' },
          lockedModalDismissed: false
        });
        expect(hasBlockingIssue(useStudioStore.getState())).toBe(true);
        useStudioStore.setState({ lockedModalDismissed: true });
        expect(hasBlockingIssue(useStudioStore.getState())).toBe(false);
      } finally {
        ctrl1.dispose();
        ctrl2.dispose();
      }
    });

    it('CHAOS-06/09/12 Source Invariants: verifies Modals, Settings, Trim, EffectsWorkbench, SequencePlayer, Preload, FontLoader & Main index guards', () => {
      const readSrc = (rel: string) =>
        fs.readFileSync(path.join(process.cwd(), rel), 'utf8');

      const modals = readSrc('src/renderer/components/Modals.tsx');
      expect(modals).toContain('hasBlockingIssue(st)');
      expect(modals).toContain('本批已直接导入无冲突新集');
      expect(modals).toContain('cancelBtnRef');
      expect(modals).toContain('e.stopImmediatePropagation()');

      const settings = readSrc('src/renderer/components/SettingsModal.tsx');
      expect(settings).toContain('hasBlockingIssue(st)');
      expect(settings).toContain('voiceSettings.workspace?.region');

      const trim = readSrc('src/renderer/components/TrimModal.tsx');
      expect(trim).toContain('hasBlockingIssue(st)');
      expect(trim).toContain('currentSourcePathRef.current !== originPath');
      expect(trim).toContain('maxTicks = 4000');

      const fxWb = readSrc('src/renderer/components/EffectsWorkbench.tsx');
      expect(fxWb).toContain('pendingLayerPatchRef.current = null');
      expect(fxWb).toContain('pendingSubtitlePatchRef.current = null');
      expect(fxWb).toContain('pendingV2SettingsPatchRef.current = null');

      const seqPlayer = readSrc('src/renderer/components/SequencePlayer.tsx');
      expect(seqPlayer).toContain('el.onerror = null');

      const preload = readSrc('src/preload/index.ts');
      expect(preload).toMatch(/try\s*\{[\s\S]*getPathForFile\(file\)/);

      const fontLoader = readSrc('src/renderer/utils/effectsFontLoader.ts');
      expect(fontLoader).toMatch(/try\s*\{[\s\S]*new FontFace/);

      const mainIndex = readSrc('src/main/index.ts');
      expect(mainIndex).toContain("'bmp'");
      expect(mainIndex).toContain("'ogg'");
      expect(mainIndex).toContain('isInPlace');
      expect(mainIndex).toContain('lastDeliveredStateVersion = -1');

      const fxExport = readSrc('src/main/effects-v2-export.ts');
      expect(fxExport).toContain('MAX_AUDIO_MIX_DURATION_SEC');
      expect(fxExport).toMatch(/Number\.isFinite\(rawY\)\s*\?\s*rawY\s*:\s*82/);
    });
  });
});
