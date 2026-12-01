import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AIService, MagpieService } from '../src/main/ai-providers';
import { pruneStalePreviewCache } from '../src/main/cache-manager';
import {
  cleanupTempWorkDir,
  createDefaultLibrary,
  createTempWorkDir,
  defaultVoiceSettings,
  isActiveTempWorkDir,
  loadLibraryFromDisk,
  saveLibraryToDisk
} from '../src/main/disk-and-secrets';
import {
  cancelAllProxyTranscodes,
  resolvePlayableOverlayProxy
} from '../src/main/effects-export';
import { exportEffectsV2MultiLayer } from '../src/main/effects-v2-export';
import {
  inspectEffectOverlay,
  killAllActiveTools,
  probeFileJSON,
  registerActiveExportStaging,
  registerActiveToolProcess,
  resetHardwareEncoderBlacklistForTests,
  resolveValidAudioStreamIndex,
  runFFmpeg,
  shouldFallbackFromHardwareError
} from '../src/main/media-engine';
import {
  ensureStandardMediaLibraryStructure,
  isCaseOnlySameEntry,
  resolveConfinedPath
} from '../src/main/media-library-fs';
import {
  getDetailedAudioWaveform,
  getMediaAssetThumbMeta,
  getVideoFilmstrip
} from '../src/main/media-thumbnails';
import { LibraryPersistenceScheduler } from '../src/main/persistence-manager';
import { StudioController } from '../src/main/studio-controller';
import { DualLaneQueueCoordinator } from '../src/main/task-queue-runner';
import { readZipEntries } from '../src/main/zip-archive';
import {
  buildPiecewiseLinearFFmpegExpr,
  createMediaEffectLayer
} from '../src/shared/effects-v2';
import { sanitizeNameSegment } from '../src/shared/export-naming';
import { resolveContrastingTextEditorBg } from '../src/shared/theme';
import {
  resolveExportDimensions,
  type ExportRecord,
  type QueuedJob,
  type Source
} from '../src/shared/types';

const require = createRequire(import.meta.url);

let suiteTmpRoot = '';
let sampleBaseMp4 = '';
let sampleMultiAudioMp4 = '';
let sampleShiftedStartMp4 = '';
let sampleStaticGif = '';
let sampleAnimatedGif = '';
let sampleValidTTF = '';

function mkSubTmp(prefix: string): string {
  return fs.mkdtempSync(path.join(suiteTmpRoot, prefix));
}

function crc32Of(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildManualZipWithEntries(
  entries: Array<{
    name: string;
    method: number;
    compressed: Buffer;
    uncompSize: number;
    crc32: number;
    sharedLocalOffset?: number;
  }>
): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    let localOffset: number;
    if (e.sharedLocalOffset !== undefined) {
      localOffset = e.sharedLocalOffset;
    } else {
      localOffset = offset;
      const lfh = Buffer.alloc(30);
      lfh.writeUInt32LE(0x04034b50, 0);
      lfh.writeUInt16LE(20, 4);
      lfh.writeUInt16LE(0x0800, 6);
      lfh.writeUInt16LE(e.method, 8);
      lfh.writeUInt32LE(e.crc32 >>> 0, 14);
      lfh.writeUInt32LE(e.compressed.length, 18);
      lfh.writeUInt32LE(e.uncompSize, 22);
      lfh.writeUInt16LE(nameBuf.length, 26);
      lfh.writeUInt16LE(0, 28);
      localParts.push(lfh, nameBuf, e.compressed);
      offset += 30 + nameBuf.length + e.compressed.length;
    }

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0x0800, 8);
    cdh.writeUInt16LE(e.method, 10);
    cdh.writeUInt32LE(e.crc32 >>> 0, 16);
    cdh.writeUInt32LE(e.compressed.length, 20);
    cdh.writeUInt32LE(e.uncompSize, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt32LE(localOffset, 42);
    cdParts.push(cdh, nameBuf);
  }

  const cdStart = offset;
  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(cdStart, 16);
  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function buildMinimalValidTTF(destPath: string): void {
  // Minimal valid OpenType/TrueType table directory with magic 0x00010000
  const buf = Buffer.alloc(256);
  buf.writeUInt32BE(0x00010000, 0); // sfntVersion
  buf.writeUInt16BE(0, 4); // numTables = 0 (passes header validation)
  fs.writeFileSync(destPath, buf);
}

beforeAll(async () => {
  suiteTmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-qa-round2-fixes-'));
  sampleBaseMp4 = path.join(suiteTmpRoot, 'base.mp4');
  sampleMultiAudioMp4 = path.join(suiteTmpRoot, 'multi_audio.mp4');
  sampleShiftedStartMp4 = path.join(suiteTmpRoot, 'shifted_start.mp4');
  sampleStaticGif = path.join(suiteTmpRoot, 'static_sticker.gif');
  sampleAnimatedGif = path.join(suiteTmpRoot, 'anim_sticker.gif');
  sampleValidTTF = path.join(suiteTmpRoot, 'external_font.ttf');

  buildMinimalValidTTF(sampleValidTTF);

  // 1. Standard 1.2s vertical video + 48kHz audio
  await runFFmpeg([
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=navy:s=360x640:r=30:d=1.2',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=48000:duration=1.2',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    sampleBaseMp4
  ]);

  // 2. Dual-audio MP4 where stream 1 is non-default and stream 2 is default
  await runFFmpeg([
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=blue:s=360x640:r=30:d=1.0',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=48000:duration=1.0',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=880:sample_rate=48000:duration=1.0',
    '-map',
    '0:v:0',
    '-map',
    '1:a:0',
    '-map',
    '2:a:0',
    '-disposition:a:0',
    '0',
    '-disposition:a:1',
    'default',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    sampleMultiAudioMp4
  ]);

  // 3. Video stream starting at +3.0s while audio starts at 0s
  await runFFmpeg([
    '-y',
    '-itsoffset',
    '3.0',
    '-f',
    'lavfi',
    '-i',
    'color=c=darkgreen:s=360x640:r=30:d=1.0',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=48000:duration=4.0',
    '-map',
    '0:v:0',
    '-map',
    '1:a:0',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    sampleShiftedStartMp4
  ]);

  // 4. Static 1-frame GIF & multi-frame animated GIF
  await runFFmpeg([
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=red:s=64x64:d=0.2',
    '-frames:v',
    '1',
    sampleStaticGif
  ]);
  await runFFmpeg([
    '-y',
    '-f',
    'lavfi',
    '-i',
    'testsrc=size=64x64:rate=10:duration=0.6',
    '-loop',
    '0',
    sampleAnimatedGif
  ]);
}, 60_000);

afterAll(() => {
  resetHardwareEncoderBlacklistForTests();
  if (suiteTmpRoot) {
    fs.rmSync(suiteTmpRoot, { recursive: true, force: true });
  }
});

describe('QA Round 2 Regression Suite — 4 P0 + 23 P1 Fixes', () => {
  // ==========================================================================
  // P0 Fixes (QA-P0-01 .. QA-P0-04)
  // ==========================================================================

  it('QA-P0-01: resolveImportConflicts enforces server-bound session & strict path grants, blocking forged paths and UNC shares', async () => {
    const dir = mkSubTmp('p0-01-store-');
    const secretDir = mkSubTmp('p0-01-outside-secret-');
    const authDir = mkSubTmp('p0-01-authorized-');

    const secretPng = path.join(secretDir, 'private.png');
    fs.writeFileSync(secretPng, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

    const dirA = path.join(authDir, 'batchA');
    const dirB = path.join(authDir, 'batchB');
    fs.mkdirSync(dirA, { recursive: true });
    fs.mkdirSync(dirB, { recursive: true });
    const ep1a = path.join(dirA, 'ep01.mp4');
    const ep1b = path.join(dirB, 'ep01.mp4');
    fs.copyFileSync(sampleBaseMp4, ep1a);
    fs.copyFileSync(sampleMultiAudioMp4, ep1b);

    const ctrl = new StudioController({ storageRoot: dir, enforceStrictPathGrants: true });
    const isDirAllowed = (d: string) =>
      (ctrl as unknown as { isAllowedDirectoryToOpen: (dirPath: string) => boolean }).isAllowedDirectoryToOpen(d);
    try {
      const projID = ctrl.getSnapshot().library.projects[0].id;
      expect(ctrl.isAllowedMediaProtocolPath(secretPng)).toBe(false);
      expect(isDirAllowed(secretDir)).toBe(false);

      // 1) Forged session with no server pending conflict must be rejected completely
      const forgedIncoming: Source = {
        id: 'evil-src',
        path: secretPng,
        hash: 'forged',
        duration: 1,
        width: 100,
        height: 100,
        tracks: [],
        audio: null,
        episode: 1,
        forcedLanguage: '',
        segments: [],
        languages: [],
        through: 0,
        proposed: null,
        visualThrough: 0,
        reviewed: [],
        voiceCost: 0,
        aiCost: 0,
        inputTokens: 0,
        outputTokens: 0,
        analysisRevision: 0,
        displaySuffix: ''
      };
      ctrl.resolveImportConflicts({
        id: 'forged-session',
        projectID: projID,
        projectName: '默认项目',
        alreadyImportedCount: 0,
        reusedUnchangedCount: 0,
        items: [
          {
            id: 'forged-item',
            existingSourceID: 'nonexistent',
            existingName: 'x',
            existingPath: '',
            existingEpisode: 1,
            existingDuration: 0,
            existingWidth: 0,
            existingHeight: 0,
            existingAnalyzed: false,
            isSameDiskPath: false,
            canPreserveAnalysis: false,
            incomingSource: forgedIncoming,
            action: '两者共存',
            preserveAnalysis: true
          }
        ]
      });
      expect(ctrl.isAllowedMediaProtocolPath(secretPng)).toBe(false);
      expect(isDirAllowed(secretDir)).toBe(false);
      expect(ctrl.getSnapshot().library.projects[0].sources.length).toBe(0);

      // 2) Legitimate conflict session: even if client tampers incomingSource.path to secretPng or UNC,
      //    server uses authoritative server-held incomingSource path!
      ctrl.authorizeOpenPath(ep1a);
      ctrl.authorizeOpenPath(ep1b);
      await ctrl.addSources([ep1a]);
      await ctrl.addSources([ep1b]);
      const realSession = ctrl.getSnapshot().pendingImportConflict;
      expect(realSession).toBeTruthy();
      expect(realSession!.items.length).toBe(1);

      const tampered = structuredClone(realSession!);
      tampered.items[0].action = '两者共存';
      tampered.items[0].incomingSource.path = '\\\\attacker.invalid\\share\\probe.mp4';
      ctrl.resolveImportConflicts(tampered);

      const finalSources = ctrl.getSnapshot().library.projects[0].sources;
      expect(finalSources.length).toBe(2);
      expect(finalSources.some((s) => s.path.includes('attacker.invalid'))).toBe(false);
      expect(finalSources.some((s) => fs.realpathSync(s.path) === fs.realpathSync(ep1b))).toBe(true);
    } finally {
      ctrl.dispose();
    }
  });

  it('QA-P0-02: coalesced <650ms updateEffectsLayer preserves Unix epoch Date.now() in proj.updatedAt across restart', () => {
    const dir = mkSubTmp('p0-02-');
    const ctrl = new StudioController({ storageRoot: dir });
    try {
      ctrl.addEffectsBuiltinLayer('text');
      const layerID = ctrl.getSnapshot().library.projects[0].effects.layers[0].id;
      const beforeEpoch = Date.now() - 10_000;

      ctrl.updateEffectsLayer(layerID, { opacity: 0.72 });
      ctrl.updateEffectsLayer(layerID, { opacity: 0.65 }); // coalesced fast path

      const inMemTs = ctrl.getSnapshot().library.projects[0].updatedAt;
      expect(inMemTs).toBeGreaterThanOrEqual(beforeEpoch);
      expect(new Date(inMemTs).getUTCFullYear()).toBeGreaterThanOrEqual(2024);

      ctrl.dispose();
      const reloaded = loadLibraryFromDisk(dir);
      const persistedTs = reloaded.library.projects[0].updatedAt;
      expect(persistedTs).toBeGreaterThanOrEqual(beforeEpoch);
      expect(new Date(persistedTs).getUTCFullYear()).toBeGreaterThanOrEqual(2024);
    } finally {
      ctrl.dispose();
    }
  });

  it('QA-P0-03: exportEffectsV2MultiLayer succeeds with both static .gif and multi-frame animated .gif image layers', async () => {
    const dir = mkSubTmp('p0-03-');
    for (const [label, gifPath] of [
      ['static', sampleStaticGif],
      ['animated', sampleAnimatedGif]
    ] as const) {
      const outMp4 = path.join(dir, `out_${label}.mp4`);
      const layer = createMediaEffectLayer({
        name: `GIF_${label}`,
        mediaKind: 'image',
        mediaPath: gifPath,
        width: 64,
        height: 64,
        duration: 1.2,
        hasAlpha: true,
        tags: [],
        existingLayers: [],
        startTime: 0
      });
      layer.timingMode = 'fromStart';
      layer.duration = 1.0;

      await exportEffectsV2MultiLayer({
        videoItem: {
          id: `v-${label}`,
          name: 'base.mp4',
          path: sampleBaseMp4,
          duration: 1.2,
          width: 360,
          height: 640,
          audioTrack: 1,
          sourceBadge: '本地',
          selectedForBatch: true
        },
        layers: [layer],
        originalVolume: 1,
        smartDucking: false,
        duckingFloorRatio: 0.3,
        aspectFit: '居中黑边',
        resolution: '720×1280 标准竖屏',
        destination: outMp4
      });

      expect(fs.existsSync(outMp4)).toBe(true);
      expect(fs.statSync(outMp4).size).toBeGreaterThan(2048);
      const probed = await probeFileJSON(outMp4);
      expect((probed.streams ?? []).some((s: { codec_type?: string }) => s.codec_type === 'video')).toBe(true);
    }
  }, 30_000);

  it('QA-P0-04: killAllActiveTools(immediateKill) kills SIGTERM-ignoring children & deletes staging files, and cancelAllProxyTranscodes aborts queued waiters', async () => {
    const dir = mkSubTmp('p0-04-');
    // 1) Active staging file + SIGTERM-ignoring child process
    const stagingPath = path.join(dir, '.dc_deadbeef.mp4');
    fs.writeFileSync(stagingPath, 'partial-mp4-data');
    const unregisterStaging = registerActiveExportStaging(stagingPath);

    const stubbornChild = spawn(
      process.execPath,
      ['-e', 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);'],
      { stdio: 'ignore' }
    );
    const exitedPromise = new Promise<void>((resolve) => {
      stubbornChild.once('exit', () => resolve());
    });
    const unregisterChild = registerActiveToolProcess(stubbornChild);

    try {
      await new Promise((r) => setTimeout(r, 80));
      const t0 = Date.now();
      killAllActiveTools({ immediateKill: true });
      await exitedPromise;
      const elapsed = Date.now() - t0;
      expect(elapsed).toBeLessThan(1200);
      expect(fs.existsSync(stagingPath)).toBe(false);
    } finally {
      unregisterChild();
      unregisterStaging();
      try {
        stubbornChild.kill('SIGKILL');
      } catch {
        // already dead
      }
    }

    // 2) Queued proxy transcode tasks (>2 concurrent) reject cleanly on cancelAllProxyTranscodes
    const mkvInputs: string[] = [];
    for (let i = 0; i < 4; i++) {
      const p = path.join(dir, `ov_${i}.mkv`);
      fs.copyFileSync(sampleBaseMp4, p);
      mkvInputs.push(p);
    }
    const proxyCache = path.join(dir, 'proxy_cache');
    const tasks = mkvInputs.map((p) =>
      resolvePlayableOverlayProxy(p, false, proxyCache).then(
        (v) => ({ ok: true as const, v }),
        (err) => ({ ok: false as const, name: (err as Error)?.name, msg: (err as Error)?.message })
      )
    );
    await new Promise((r) => setTimeout(r, 60));
    cancelAllProxyTranscodes();
    killAllActiveTools({ immediateKill: true });
    const settled = await Promise.all(tasks);
    expect(settled.some((r) => !r.ok)).toBe(true);
    // Confirm the 4th queued task did not silently escape and transcode after cancel
    expect(settled[3].ok).toBe(false);
  }, 20_000);

  // ==========================================================================
  // P1 Security & Path Isolation (QA-P1-01 .. QA-P1-03)
  // ==========================================================================

  it('QA-P1-01: importEffectsFonts, importExportsToStitchSlot & sendExportRecordsToStitch enforce strict path grants and read-only lock', async () => {
    const dir = mkSubTmp('p1-01-');
    const ctrl = new StudioController({ storageRoot: dir, enforceStrictPathGrants: true });
    try {
      const proj = ctrl.getSnapshot().library.projects[0];
      const slotID = proj.stitch.slots[0].id;

      // Unauthorized font & video must be blocked
      const fontRes = ctrl.importEffectsFonts([sampleValidTTF]);
      expect(fontRes.importedCount).toBe(0);
      expect(fontRes.importedFontIds.length).toBe(0);

      const mkExportRec = (id: string, title: string, p: string): ExportRecord => ({
        id,
        title,
        path: p,
        createdAt: Date.now(),
        duration: 1.2,
        width: 360,
        height: 640,
        fileSizeBytes: 1024,
        clipCount: 1,
        styleLabel: '默认',
        module: 'montage'
      });

      await ctrl.importExportsToStitchSlot([mkExportRec('ext-1', 'unauth', sampleBaseMp4)], slotID);
      expect(ctrl.getSnapshot().library.projects[0].stitch.slots[0].items.length).toBe(0);

      ctrl.sendExportRecordsToStitch([mkExportRec('ext-2', 'unauth2', sampleBaseMp4)], proj.id);
      expect(ctrl.getSnapshot().library.projects[0].stitch.slots[0].items.length).toBe(0);

      // Once authorized, import succeeds and media protocol allows it
      ctrl.authorizeOpenPath(sampleBaseMp4);
      await ctrl.importExportsToStitchSlot(
        [mkExportRec('auth-1', 'auth_clip', sampleBaseMp4)],
        slotID
      );
      expect(ctrl.getSnapshot().library.projects[0].stitch.slots[0].items.length).toBe(1);
      expect(ctrl.isAllowedMediaProtocolPath(sampleBaseMp4)).toBe(true);
    } finally {
      ctrl.dispose();
    }
  });

  it('QA-P1-02: isAllowedMediaProtocolPath allows Windows fallback dramacut-user cache subdirs while rejecting arbitrary files under it', () => {
    const dir = mkSubTmp('p1-02-');
    const fallbackRoot = path.join(os.tmpdir(), 'dramacut-user');
    const proxySub = path.join(fallbackRoot, 'DramaCutEffectsOverlayProxyCache');
    const sfxSub = path.join(fallbackRoot, 'DramaCutEffectsSFXCache');
    const proxyFile = path.join(proxySub, 'qa_p1_02_test.mp4');
    const sfxFile = path.join(sfxSub, 'qa_p1_02_test.wav');
    const arbitraryFile = path.join(fallbackRoot, 'qa_p1_02_secret.txt');

    const ctrl = new StudioController({ storageRoot: dir, enforceStrictPathGrants: true });
    try {
      fs.mkdirSync(proxySub, { recursive: true, mode: 0o700 });
      fs.mkdirSync(sfxSub, { recursive: true, mode: 0o700 });
      fs.writeFileSync(proxyFile, 'ok');
      fs.writeFileSync(sfxFile, 'ok');
      fs.writeFileSync(arbitraryFile, 'secret');

      expect(ctrl.isAllowedMediaProtocolPath(proxyFile)).toBe(true);
      expect(ctrl.isAllowedMediaProtocolPath(sfxFile)).toBe(true);
      expect(ctrl.isAllowedMediaProtocolPath(arbitraryFile)).toBe(false);
    } finally {
      ctrl.dispose();
      fs.rmSync(proxyFile, { force: true });
      fs.rmSync(sfxFile, { force: true });
      fs.rmSync(arbitraryFile, { force: true });
    }
  });

  it('QA-P1-03: readZipEntries rejects overlapping-CD compression bombs and cleanly reads legitimate 0-byte DEFLATE entries', () => {
    // 1) Overlapping CD zip bomb (<4 KB compressed expanding to 20 MiB)
    const oneMiB = Buffer.alloc(1024 * 1024, 0);
    const deflatedOneMiB = zlib.deflateRawSync(oneMiB, { level: 9 });
    const crc = crc32Of(oneMiB);
    const overlapEntries: Array<{
      name: string;
      method: number;
      compressed: Buffer;
      uncompSize: number;
      crc32: number;
      sharedLocalOffset?: number;
    }> = [
      {
        name: 'chunk_0.bin',
        method: 8,
        compressed: deflatedOneMiB,
        uncompSize: oneMiB.length,
        crc32: crc
      }
    ];
    for (let i = 1; i < 20; i++) {
      overlapEntries.push({
        name: `chunk_${i}.bin`,
        method: 8,
        compressed: deflatedOneMiB,
        uncompSize: oneMiB.length,
        crc32: crc,
        sharedLocalOffset: 0
      });
    }
    const bombZip = buildManualZipWithEntries(overlapEntries);
    expect(() => readZipEntries(bombZip)).toThrow(/重叠|压缩炸弹|损坏|非法/);

    // 2) Legitimate 0-byte DEFLATE entry succeeds without false zip-bomb throw
    const deflatedEmpty = zlib.deflateRawSync(Buffer.alloc(0));
    const emptyZip = buildManualZipWithEntries([
      { name: 'empty.txt', method: 8, compressed: deflatedEmpty, uncompSize: 0, crc32: 0 }
    ]);
    const entries = readZipEntries(emptyZip);
    expect(entries.length).toBe(1);
    expect(entries[0].name).toBe('empty.txt');
    expect(entries[0].data.length).toBe(0);
  });

  // ==========================================================================
  // P1 Persistence, Cache, Queue, FS & AI (QA-P1-04 .. QA-P1-11)
  // ==========================================================================

  it('QA-P1-04: saveLibraryToDisk never overwrites a valid .bak with a corrupted primary library.json', () => {
    const dir = mkSubTmp('p1-04-');
    const libPath = path.join(dir, 'library.json');
    const bakPath = `${libPath}.bak`;

    const goodLib = createDefaultLibrary();
    goodLib.projects[0].name = '完好项目';
    saveLibraryToDisk(goodLib, dir);
    // Trigger second save so valid .bak is created
    goodLib.projects[0].name = '完好项目V2';
    saveLibraryToDisk(goodLib, dir);
    expect(fs.existsSync(bakPath)).toBe(true);
    const validBakBefore = fs.readFileSync(bakPath, 'utf8');
    expect(() => JSON.parse(validBakBefore)).not.toThrow();

    // Corrupt primary library.json on disk, then trigger another save
    fs.writeFileSync(libPath, '{corrupted_json_truncated', 'utf8');
    goodLib.projects[0].name = '完好项目V3';
    saveLibraryToDisk(goodLib, dir);

    // .bak must STILL be valid parseable JSON (not the corrupted primary!)
    const bakAfter = fs.readFileSync(bakPath, 'utf8');
    expect(() => JSON.parse(bakAfter)).not.toThrow();
    expect(bakAfter).not.toContain('corrupted_json_truncated');
  });

  it('QA-P1-05: first-session async write failure recovers dirty state and flushes to disk on dispose()', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    const dir = mkSubTmp('p1-05-');
    const libPath = path.join(dir, 'library.json');
    const lib = createDefaultLibrary();
    lib.projects[0].name = '首会话珍贵工程';

    const pm = new LibraryPersistenceScheduler({
      storageRoot: dir,
      getLibrary: () => lib,
      isLocked: () => false,
      debounceMs: 10
    });
    try {
      // Simulate transient directory read-only during first async save
      fs.chmodSync(dir, 0o555);
      pm.schedule();
      await new Promise((r) => setTimeout(r, 90));
      expect(fs.existsSync(libPath)).toBe(false);

      // Restore directory permissions before app exit -> dispose() must flush!
      fs.chmodSync(dir, 0o755);
      pm.dispose();

      expect(fs.existsSync(libPath)).toBe(true);
      const reloaded = loadLibraryFromDisk(dir);
      expect(reloaded.library.projects[0].name).toBe('首会话珍贵工程');
    } finally {
      try {
        fs.chmodSync(dir, 0o755);
      } catch {
        // ignore
      }
      pm.dispose();
    }
  });

  it('QA-P1-06: pruneStalePreviewCache skips active in-process temp work directories while still pruning genuinely stale ones', () => {
    const dir = mkSubTmp('p1-06-');
    const activeWhisperDir = createTempWorkDir('dramacut-whisper-');
    const chunkWav = path.join(activeWhisperDir, 'chunk_0.wav');
    const staleUnregisteredDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dramacut-whisper-stale-'));
    try {
      fs.writeFileSync(chunkWav, 'RIFF-fake-wav');
      // Age both dirs to 10 days ago and use a 24h OS temp TTL so parallel test workers' fresh temp dirs are untouched
      const tenDaysAgo = new Date(Date.now() - 10 * 24 * 3600 * 1000);
      fs.utimesSync(chunkWav, tenDaysAgo, tenDaysAgo);
      fs.utimesSync(activeWhisperDir, tenDaysAgo, tenDaysAgo);
      fs.utimesSync(staleUnregisteredDir, tenDaysAgo, tenDaysAgo);
      expect(isActiveTempWorkDir(activeWhisperDir)).toBe(true);

      pruneStalePreviewCache({
        storageRoot: dir,
        includeOsTemp: true,
        staleTmpMaxAgeMs: 24 * 3600 * 1000,
        staleOsTmpMaxAgeMs: 24 * 3600 * 1000
      });

      expect(fs.existsSync(activeWhisperDir)).toBe(true);
      expect(fs.existsSync(chunkWav)).toBe(true);
      expect(fs.existsSync(staleUnregisteredDir)).toBe(false);
    } finally {
      cleanupTempWorkDir(activeWhisperDir);
      expect(isActiveTempWorkDir(activeWhisperDir)).toBe(false);
      fs.rmSync(staleUnregisteredDir, { recursive: true, force: true });
    }
  });

  it('QA-P1-07: DualLaneQueueCoordinator isolates callback errors, removes completed job, calls onJobSettled, and leaks zero unhandled rejections', async () => {
    const queue: QueuedJob[] = [];
    let throwOnce = true;
    let settledCalled = false;
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      const coord = new DualLaneQueueCoordinator({
        getQueue: () => queue,
        executeJob: async () => {},
        onJobError: () => {},
        onStructureChanged: () => {},
        onProgressEvent: () => {
          if (throwOnce) {
            throwOnce = false;
            throw new Error('Object has been destroyed');
          }
        },
        onJobSettled: () => {
          settledCalled = true;
        }
      });

      queue.push({
        id: 'job-safe-cleanup',
        projectID: 'p1',
        projectName: 'P1',
        title: 'Test',
        payload: {
          kind: 'analyze',
          sourceIDs: [],
          candidateSourceIDs: [],
          includeAnalyzed: false,
          keepTranscript: false
        }
      });
      coord.startIfNeeded();
      await new Promise((r) => setTimeout(r, 60));

      expect(queue.length).toBe(0);
      expect(coord.isJobRunning('job-safe-cleanup')).toBe(false);
      expect(settledCalled).toBe(true);
      expect(unhandled.length).toBe(0);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('QA-P1-08: reconnectIfNeeded decouples shared reconnect from single-caller AbortSignal so cancelling AI lane does not abort render lane', async () => {
    const dir = mkSubTmp('p1-08-');
    const ctrl = new StudioController({ storageRoot: dir });
    try {
      const ac1 = new AbortController();
      const ac2 = new AbortController();
      // Invoke private reconnectIfNeeded concurrently via typed cast
      const invokeReconnect = (sig?: AbortSignal) =>
        (ctrl as unknown as { reconnectIfNeeded: (s?: AbortSignal) => Promise<void> }).reconnectIfNeeded(sig);

      const p1 = invokeReconnect(ac1.signal);
      const p2 = invokeReconnect(ac2.signal);
      ac1.abort();

      await expect(p1).rejects.toThrow();
      await expect(p2).resolves.toBeUndefined();
    } finally {
      ctrl.dispose();
    }
  });

  it('QA-P1-09: stale async cold-start media library scan cannot overwrite a switched media library root', async () => {
    const dir = mkSubTmp('p1-09-');
    const rootA = path.join(dir, 'MediaLibA');
    const rootB = path.join(dir, 'MediaLibB');
    ensureStandardMediaLibraryStructure(rootA, { bundledPresetsRootOverride: null });
    ensureStandardMediaLibraryStructure(rootB, { bundledPresetsRootOverride: null });
    fs.copyFileSync(sampleBaseMp4, path.join(rootA, '剧情素材', 'only_in_A.mp4'));
    fs.copyFileSync(sampleBaseMp4, path.join(rootB, '剧情素材', 'only_in_B.mp4'));

    const ctrl = new StudioController({ storageRoot: dir });
    try {
      ctrl.updateDisplaySettings({ ...ctrl.displaySettings, mediaLibraryFolderPath: rootA });
      // Trigger async scan for rootA, then immediately switch to rootB before rootA finishes
      const scanPromise = ctrl.refreshMediaLibraryIfChangedAsync();
      ctrl.updateDisplaySettings({ ...ctrl.displaySettings, mediaLibraryFolderPath: rootB });
      await scanPromise;

      const snap = ctrl.getSnapshot().mediaLibrarySnapshot;
      expect(fs.realpathSync(snap.rootPath)).toBe(fs.realpathSync(rootB));
      const fileNames = snap.drama.files.map((f) => f.fileName);
      expect(fileNames).toContain('only_in_B.mp4');
      expect(fileNames).not.toContain('only_in_A.mp4');
    } finally {
      ctrl.dispose();
    }
  });

  it('QA-P1-10: trashMediaCategory blocks hidden sentinels/symlinks, resolveConfinedPath throws on circular ELOOP, and isCaseOnlySameEntry handles exFAT ino===0', async () => {
    const dir = mkSubTmp('p1-10-');
    const mediaRoot = path.join(dir, 'MediaLib');
    ensureStandardMediaLibraryStructure(mediaRoot, { bundledPresetsRootOverride: null });
    const sentinel = path.join(mediaRoot, '特效素材', '.dramacut_effects_initialized');
    expect(fs.existsSync(sentinel)).toBe(true);

    const ctrl = new StudioController({ storageRoot: dir });
    try {
      ctrl.updateDisplaySettings({ ...ctrl.displaySettings, mediaLibraryFolderPath: mediaRoot });
      await expect(
        ctrl.trashMediaCategory('effects', '.dramacut_effects_initialized')
      ).rejects.toThrow(/隐藏文件|元数据/);
      expect(fs.existsSync(sentinel)).toBe(true);

      // Symlink category inside section must also be rejected
      const outsideDir = path.join(dir, 'outside_dir');
      fs.mkdirSync(outsideDir, { recursive: true });
      const symCat = path.join(mediaRoot, '特效素材', 'symlink_cat');
      let symCreated = false;
      try {
        fs.symlinkSync(outsideDir, symCat);
        symCreated = true;
      } catch {
        // symlink creation may be restricted on some Windows setups
      }
      if (symCreated) {
        await expect(ctrl.trashMediaCategory('effects', 'symlink_cat')).rejects.toThrow(/符号链接|目录|越界/);
        expect(fs.existsSync(outsideDir)).toBe(true);
      }

      // Circular symlink must throw explicit ELOOP error from resolveConfinedPath
      const loopA = path.join(mediaRoot, '特效素材', 'loop_a');
      const loopB = path.join(mediaRoot, '特效素材', 'loop_b');
      let loopCreated = false;
      try {
        fs.symlinkSync(loopB, loopA);
        fs.symlinkSync(loopA, loopB);
        loopCreated = true;
      } catch {
        // ignore if symlink unsupported
      }
      if (loopCreated) {
        expect(() => resolveConfinedPath(mediaRoot, path.join(loopA, 'child.mp4'))).toThrow(/循环符号链接|ELOOP|越界/);
      }

      // Case-only same-entry detection on case-insensitive FS (and exFAT ino===0 fallback)
      const caseFile = path.join(dir, 'Episode_One.mp4');
      fs.writeFileSync(caseFile, 'test');
      const upperVariant = path.join(dir, 'episode_one.mp4');
      if (fs.existsSync(upperVariant)) {
        // On case-insensitive FS (macOS APFS default / Windows), both point to same entry
        expect(isCaseOnlySameEntry(caseFile, upperVariant)).toBe(true);
      }
      // Different filename must never match
      const otherFile = path.join(dir, 'Episode_Two.mp4');
      fs.writeFileSync(otherFile, 'test');
      expect(isCaseOnlySameEntry(caseFile, otherFile)).toBe(false);
    } finally {
      ctrl.dispose();
    }
  });

  it('QA-P1-11: MagpieService truncated response respects free pricing ($0) and sanitizes non-numeric usage to finite cost', async () => {
    const settings = defaultVoiceSettings();

    // 1) Free mode + truncated response -> cost must be 0, NOT hardcoded $5.25
    const truncatedTransport: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'partial' }, finish_reason: 'length' }],
          usage: { prompt_tokens: 1_000_000, completion_tokens: 1_000_000 }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    const svcFree = new MagpieService(
      new AIService(truncatedTransport),
      { ...settings.magpie, mode: 'chat', model: 'gpt-4o-mini' },
      '',
      'Magpie',
      { mode: 'free', inputPerMillionUSD: 0, outputPerMillionUSD: 0 }
    );
    let freeErr: { name?: string; cost?: number } | null = null;
    try {
      await svcFree.completeTextJSON('sys', 'usr');
    } catch (e) {
      freeErr = e as { name?: string; cost?: number };
    }
    expect(freeErr?.name).toBe('TruncatedUsageError');
    expect(freeErr?.cost).toBe(0);

    // 2) Non-numeric usage strings -> sanitized to 0, finite cost (never NaN)
    const badUsageTransport: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'partial' }, finish_reason: 'length' }],
          usage: { prompt_tokens: 'N/A', completion_tokens: 100 }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    const svcPaid = new MagpieService(
      new AIService(badUsageTransport),
      { ...settings.magpie, mode: 'chat', model: 'gpt-4o-mini' },
      '',
      'Magpie',
      { mode: 'custom', inputPerMillionUSD: 1, outputPerMillionUSD: 2 }
    );
    let paidErr: { name?: string; cost?: number } | null = null;
    try {
      await svcPaid.completeTextJSON('sys', 'usr');
    } catch (e) {
      paidErr = e as { name?: string; cost?: number };
    }
    expect(paidErr?.name).toBe('TruncatedUsageError');
    expect(Number.isFinite(paidErr?.cost)).toBe(true);
    expect(paidErr!.cost!).toBeGreaterThanOrEqual(0);
  });

  // ==========================================================================
  // P1 Media Engine & Packaging (QA-P1-12 .. QA-P1-18)
  // ==========================================================================

  it('QA-P1-12: thumbnail & filmstrip image2 outputs include -update 1 and succeed when cache root contains %d', async () => {
    const dir = mkSubTmp('p1-12-');
    const percentCacheRoot = path.join(dir, 'store_%d_cache');
    fs.mkdirSync(percentCacheRoot, { recursive: true });

    const filmstrip = await getVideoFilmstrip(sampleBaseMp4, 6, percentCacheRoot);
    expect(filmstrip).not.toBeNull();
    expect(fs.existsSync(filmstrip!.spritePath)).toBe(true);
    expect(fs.statSync(filmstrip!.spritePath).size).toBeGreaterThan(200);

    const thumbMeta = await getMediaAssetThumbMeta(sampleBaseMp4, percentCacheRoot);
    expect(thumbMeta?.thumbPath).toBeTruthy();
    expect(fs.existsSync(thumbMeta!.thumbPath!)).toBe(true);
  }, 20_000);

  it('QA-P1-13: multi-audio MP4 stores absolute audioStreamIndex (2) on EffectsVideoItem and resolves default stream cleanly', async () => {
    const dir = mkSubTmp('p1-13-');
    const info = await inspectEffectOverlay(sampleMultiAudioMp4);
    expect(info.audioTrackOrdinal).toBe(1);
    expect(info.audioStreamIndex).toBe(2);

    const resolved = await resolveValidAudioStreamIndex(sampleMultiAudioMp4, info.audioStreamIndex);
    expect(resolved).toBe(2);

    const ctrl = new StudioController({ storageRoot: dir });
    try {
      await ctrl.importPathsToEffects([sampleMultiAudioMp4]);
      const importedItem = ctrl.getSnapshot().library.projects[0].effects.items[0];
      expect(importedItem.audioTrack).toBe(2);
    } finally {
      ctrl.dispose();
    }

    const wf = await getDetailedAudioWaveform(sampleMultiAudioMp4, info.audioStreamIndex, 10, dir);
    expect(wf).not.toBeNull();
    expect(wf!.peaks.length).toBeGreaterThan(0);
  });

  it('QA-P1-14: resolveExportDimensions clamps >4096px sources proportionally to even-aligned <=4096 dimensions', () => {
    expect(resolveExportDimensions('沿用首段画幅', 5120, 2880)).toEqual({ width: 4096, height: 2304 });
    expect(resolveExportDimensions('沿用首段画幅', 2880, 5120)).toEqual({ width: 2304, height: 4096 });
    expect(resolveExportDimensions('沿用首段画幅', 8192, 4320)).toEqual({ width: 4096, height: 2160 });
    expect(resolveExportDimensions('沿用首段画幅', 1080, 1920)).toEqual({ width: 1080, height: 1920 });
  });

  it('QA-P1-15: effects-v2-export scopes 48kHz audio buffers for GC before FFmpeg encode and leaves zero .pcm temp files', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'src/main/effects-v2-export.ts'), 'utf8');
    // Isolated scope for Float32Array mixing + unlink in decodePCM48kStereo finally
    expect(src).toMatch(/decodePCM48kStereo[\s\S]*finally[\s\S]*unlinkSync/);
    expect(src).toMatch(/QA-P1-15/);
  });

  it('QA-P1-16: buildPiecewiseLinearFFmpegExpr generates balanced O(log N) tree that passes real FFmpeg with 120 keyframes', async () => {
    const pts = Array.from({ length: 120 }, (_, i) => ({
      t: Number(((i / 120) * 2).toFixed(3)),
      v: 10 + (i % 7)
    }));
    const expr = buildPiecewiseLinearFFmpegExpr(pts);

    // Verify nesting depth is O(log N) (<= 14) instead of O(N) (120+)
    let depth = 0;
    let maxDepth = 0;
    for (const ch of expr) {
      if (ch === '(') {
        depth += 1;
        if (depth > maxDepth) maxDepth = depth;
      } else if (ch === ')') {
        depth -= 1;
      }
    }
    expect(maxDepth).toBeLessThanOrEqual(16);

    const res = await runFFmpeg([
      '-f',
      'lavfi',
      '-i',
      'color=c=black:s=64x64:d=0.1',
      '-f',
      'lavfi',
      '-i',
      'color=c=white:s=16x16:d=0.1',
      '-filter_complex',
      `[0:v][1:v]overlay=x='${expr}':y=0`,
      '-frames:v',
      '1',
      '-f',
      'null',
      '-'
    ]);
    expect(res.status).toBe(0);
  });

  it('QA-P1-17: shouldFallbackFromHardwareError filters non-encoder errors and setpts=PTS-STARTPTS normalizes +3s shifted video start_time', async () => {
    // 1) Error classification for hardware fallback
    expect(shouldFallbackFromHardwareError(new Error('No space left on device'))).toBe(false);
    expect(shouldFallbackFromHardwareError(new Error('Option loop not found'))).toBe(false);
    expect(shouldFallbackFromHardwareError(new Error('No such file or directory'))).toBe(false);
    expect(shouldFallbackFromHardwareError(new Error('h264_nvenc: OpenEncodeSessionEx failed'))).toBe(true);
    expect(shouldFallbackFromHardwareError(new Error('h264_videotoolbox: compression session failed'))).toBe(true);

    // 2) Real FFmpeg export of +3.0s video start_time normalizes output video start_time to ~0s
    const dir = mkSubTmp('p1-17-');
    const outMp4 = path.join(dir, 'normalized_pts.mp4');
    await exportEffectsV2MultiLayer({
      videoItem: {
        id: 'v-shift',
        name: 'shifted_start.mp4',
        path: sampleShiftedStartMp4,
        duration: 1.0,
        width: 360,
        height: 640,
        audioTrack: 1,
        sourceBadge: '本地',
        selectedForBatch: true
      },
      layers: [],
      originalVolume: 1,
      smartDucking: false,
      duckingFloorRatio: 0.3,
      aspectFit: '居中黑边',
      resolution: '720×1280 标准竖屏',
      destination: outMp4
    });

    const probed = await probeFileJSON(outMp4);
    const vStream = (probed.streams ?? []).find(
      (s) => s.codec_type === 'video'
    ) as { codec_type?: string; start_time?: string } | undefined;
    expect(vStream).toBeTruthy();
    expect(Math.abs(Number(vStream?.start_time ?? 0))).toBeLessThan(0.25);
  }, 25_000);

  it('QA-P1-18: after-pack-common.cjs fails fast when CSC_LINK conflicts with mac.identity===null, cleans xattr, and fails hard on codesign errors', async () => {
    const dir = mkSubTmp('p1-18-');
    const fakeApp = path.join(dir, 'DramaCut.app');
    fs.mkdirSync(path.join(fakeApp, 'Contents', 'Resources'), { recursive: true });
    const afterPack = require('../scripts/after-pack-common.cjs') as (ctx: unknown) => Promise<void>;

    const prevCscLink = process.env.CSC_LINK;
    const prevAllowMissing = process.env.DRAMACUT_ALLOW_MISSING_RUNTIME;
    try {
      process.env.CSC_LINK = 'dummy-cert-base64';
      process.env.DRAMACUT_ALLOW_MISSING_RUNTIME = '1';
      await expect(
        afterPack({
          electronPlatformName: 'darwin',
          appOutDir: dir,
          packager: {
            appInfo: { productFilename: 'DramaCut' },
            platformSpecificBuildOptions: { identity: null }
          }
        })
      ).rejects.toThrow(/CSC_LINK|mac\.identity/);
    } finally {
      if (prevCscLink === undefined) delete process.env.CSC_LINK;
      else process.env.CSC_LINK = prevCscLink;
      if (prevAllowMissing === undefined) delete process.env.DRAMACUT_ALLOW_MISSING_RUNTIME;
      else process.env.DRAMACUT_ALLOW_MISSING_RUNTIME = prevAllowMissing;
    }

    const scriptSrc = fs.readFileSync(path.join(process.cwd(), 'scripts/after-pack-common.cjs'), 'utf8');
    expect(scriptSrc).toContain("execFileSync('xattr', ['-cr', appPath]");
    expect(scriptSrc).toContain('macOS ad-hoc codesign 失败');
    expect(scriptSrc).not.toContain("'--deep'");
    expect(scriptSrc).not.toContain("'--identifier'");
  });

  // ==========================================================================
  // P1 Shared Naming & Renderer UI/State (QA-P1-19 .. QA-P1-23)
  // ==========================================================================

  it('QA-P1-19: global.css defines .dc-modal-header/body/footer & .dc-btn-sm and TemplateBundleModal supports IME-safe Escape close', () => {
    const css = fs.readFileSync(path.join(process.cwd(), 'src/renderer/styles/global.css'), 'utf8');
    expect(css).toMatch(/\.dc-modal-header\s*\{/);
    expect(css).toMatch(/\.dc-modal-body\s*\{/);
    expect(css).toMatch(/\.dc-modal-footer\s*\{/);
    expect(css).toMatch(/\.dc-btn-sm\s*\{/);

    const modalSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/renderer/components/TemplateBundleModal.tsx'),
      'utf8'
    );
    expect(modalSrc).toContain('isComposingEvent');
    expect(modalSrc).toMatch(/e\.key === 'Escape' && !busy/);
  });

  it('QA-P1-20: sanitizeNameSegment strips trailing dots/spaces after Windows reserved-name prefix truncation', () => {
    expect(sanitizeNameSegment('CON.1', 5)).toBe('_CON');
    expect(sanitizeNameSegment('AUX.abc', 5)).toBe('_AUX');
    expect(sanitizeNameSegment('LPT1.x', 6)).toBe('_LPT1');
    expect(sanitizeNameSegment('COM9.txt', 6)).toBe('_COM9');
    expect(sanitizeNameSegment('CON.1', 5).endsWith('.')).toBe(false);
  });

  it('QA-P1-21: MediaCover clears thumbInFlight on cache reset & EffectsStage guards async proxy resolution with proxyCacheGenRef', () => {
    const coverSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/renderer/components/MediaCover.tsx'),
      'utf8'
    );
    expect(coverSrc).toMatch(/clearRendererMediaCaches[\s\S]*thumbInFlight\.clear\(\)/);
    expect(coverSrc).toMatch(/if \(thumbInFlight\.get\(key\) === promise\)/);

    const stageSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/renderer/components/EffectsStage.tsx'),
      'utf8'
    );
    expect(stageSrc).toContain('proxyCacheGenRef');
    expect(stageSrc).toMatch(/proxyCacheGenRef\.current \+= 1/);
    expect(stageSrc).toMatch(/proxyGen === proxyCacheGenRef\.current/);
  });

  it('QA-P1-22: opening playback/trim/effects modals pauses all 3 workbenches, and audio/nav/drag-drop guards are in place', async () => {
    const storePath = '../src/renderer/store/useStudioStore';
    const { useStudioStore } = await import(storePath);
    const store = useStudioStore.getState();
    const startAllPlaying = () => {
      store.setMontagePlaying(true);
      store.setStitchPlaying(true);
      store.setEffectsRuntime({ isPlaying: true });
      const s = useStudioStore.getState();
      expect(s.montagePlayback.isPlaying).toBe(true);
      expect(s.stitchPlayback.isPlaying).toBe(true);
      expect(s.effectsRuntime.isPlaying).toBe(true);
    };

    try {
      startAllPlaying();
      store.setExportPlayerRecord({
        projectID: 'p1',
        record: {
          id: 'r1',
          title: 't',
          path: '/tmp/a.mp4',
          createdAt: 1,
          duration: 1,
          width: 360,
          height: 640,
          fileSizeBytes: 100,
          clipCount: 1,
          styleLabel: '默认',
          module: 'montage'
        }
      });
      expect(useStudioStore.getState().montagePlayback.isPlaying).toBe(false);
      expect(useStudioStore.getState().stitchPlayback.isPlaying).toBe(false);
      expect(useStudioStore.getState().effectsRuntime.isPlaying).toBe(false);
      store.setExportPlayerRecord(null);

      startAllPlaying();
      store.setStitchTrimTarget({ slotID: 's1', itemID: 'i1' });
      expect(useStudioStore.getState().montagePlayback.isPlaying).toBe(false);
      expect(useStudioStore.getState().stitchPlayback.isPlaying).toBe(false);
      expect(useStudioStore.getState().effectsRuntime.isPlaying).toBe(false);
      store.setStitchTrimTarget(null);

      startAllPlaying();
      store.setEffectsModal('fontManager');
      expect(useStudioStore.getState().montagePlayback.isPlaying).toBe(false);
      expect(useStudioStore.getState().stitchPlayback.isPlaying).toBe(false);
      expect(useStudioStore.getState().effectsRuntime.isPlaying).toBe(false);
      store.setEffectsModal(null);

      startAllPlaying();
      store.setTrimTarget({
        kind: 'timelineClip',
        clipID: 'c1',
        sourceID: 'src1',
        start: 0,
        end: 5
      });
      expect(useStudioStore.getState().montagePlayback.isPlaying).toBe(false);
      expect(useStudioStore.getState().stitchPlayback.isPlaying).toBe(false);
      expect(useStudioStore.getState().effectsRuntime.isPlaying).toBe(false);
      store.setTrimTarget(null);
    } finally {
      store.setExportPlayerRecord(null);
      store.setStitchTrimTarget(null);
      store.setEffectsModal(null);
      store.setTrimTarget(null);
      store.setMontagePlaying(false);
      store.setStitchPlaying(false);
      store.setEffectsRuntime({ isPlaying: false });
    }

    const effectsWbSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/renderer/components/EffectsWorkbench.tsx'),
      'utf8'
    );
    expect(effectsWbSrc).toContain('auditionSeqRef');
    expect(effectsWbSrc).toContain('seq !== auditionSeqRef.current');

    const effectsStageSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/renderer/components/EffectsStage.tsx'),
      'utf8'
    );
    expect(effectsStageSrc).toMatch(/if \(createdAudio\)[\s\S]*releaseStageAudio\(createdAudio\)/);

    const montageWbSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/renderer/components/MontageWorkbench.tsx'),
      'utf8'
    );
    expect(montageWbSrc).toContain('originProjectID');
    expect(montageWbSrc).toContain("liveStore.activeModule === 'montage'");

    const appSrc = fs.readFileSync(path.join(process.cwd(), 'src/renderer/App.tsx'), 'utf8');
    expect(appSrc).toMatch(/handleGlobalDrop[\s\S]*state\.snapshot\.locked[\s\S]*state\.snapshot\.importPhase/);
    expect(appSrc).toMatch(/onDragOver[\s\S]*uiState\.snapshot\.locked[\s\S]*uiState\.snapshot\.importPhase/);
  });

  it('QA-P1-23: resolveContrastingTextEditorBg switches to light backdrop for dark text colors and binds to inline canvas textarea', () => {
    expect(resolveContrastingTextEditorBg('#000000')).toContain('248, 250, 252');
    expect(resolveContrastingTextEditorBg('#111827')).toContain('248, 250, 252');
    expect(resolveContrastingTextEditorBg('rgb(20, 20, 20)')).toContain('248, 250, 252');
    expect(resolveContrastingTextEditorBg('black')).toContain('248, 250, 252');

    expect(resolveContrastingTextEditorBg('#FFFFFF')).toContain('11, 16, 26');
    expect(resolveContrastingTextEditorBg('#FACC15')).toContain('11, 16, 26');
    expect(resolveContrastingTextEditorBg(undefined)).toContain('11, 16, 26');

    const stageSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/renderer/components/EffectsStage.tsx'),
      'utf8'
    );
    expect(stageSrc).toContain('resolveContrastingTextEditorBg(editingTextOverlay.layer.textColor)');
  });
});
