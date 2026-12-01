import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AIService,
  BailianService,
  MagpieService,
  WhisperDownloader,
  resolveOpenAIEndpoint,
  validateBailianWorkspace
} from '../src/main/ai-providers';
import { AnalysisRunner } from '../src/main/analysis-director';
import { inspectStorageCache, pruneStalePreviewCache } from '../src/main/cache-manager';
import {
  createDefaultLibrary,
  defaultDisplaySettings,
  defaultVoiceSettings,
  isSameFilePath,
  loadLibraryFromDisk,
  loadPreferences,
  saveLibraryToDisk,
  savePreferences
} from '../src/main/disk-and-secrets';
import { ensureBuiltinSFXFile } from '../src/main/effects-export';
import { exportEffectsV2MultiLayer } from '../src/main/effects-v2-export';
import {
  inspectEffectOverlay,
  inspectVideo,
  killAllActiveTools,
  probeFileJSON,
  registerActiveToolProcess,
  renderStitchBatch,
  runFFmpeg,
  runTool
} from '../src/main/media-engine';
import {
  ensureStandardMediaLibraryStructure,
  hasAnyOfflineAsset,
  loadPortableEffectsPoolMeta,
  portableTagsFilePath,
  rewriteLibraryPaths,
  savePortableEffectsPoolMeta
} from '../src/main/media-library-fs';
import {
  disposeThumbnails,
  getMediaAssetThumbMeta,
  getTimelineAudioWaveform
} from '../src/main/media-thumbnails';
import { StudioController } from '../src/main/studio-controller';
import { DualLaneQueueCoordinator } from '../src/main/task-queue-runner';
import {
  exportTemplateBundle,
  importTemplateBundle,
  inspectTemplateBundle,
  sanitizePortableFileName
} from '../src/main/template-bundle';
import { createZipBuffer, crc32, readZipEntries } from '../src/main/zip-archive';
import {
  createMediaEffectLayer,
  createTextDisclaimerLayer,
  defaultEffectsPoolMeta
} from '../src/shared/effects-v2';
import { toMediaURL } from '../src/shared/theme';
import type {
  EffectsVideoItem,
  Library,
  Source
} from '../src/shared/types';

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...(headers ?? {}) }
  });
}

/** Builds a raw PKZIP buffer allowing duplicate entry names to test TOCTOU defenses. */
function buildRawZipWithDuplicateEntries(
  entries: Array<{ name: string; data: Buffer }>
): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const c = crc32(e.data);
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0x0800, 6);
    lfh.writeUInt16LE(0, 8);
    lfh.writeUInt32LE(c, 14);
    lfh.writeUInt32LE(e.data.length, 18);
    lfh.writeUInt32LE(e.data.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    localParts.push(lfh, nameBuf, e.data);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(0x0314, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0x0800, 8);
    cdh.writeUInt16LE(0, 10);
    cdh.writeUInt32LE(c, 16);
    cdh.writeUInt32LE(e.data.length, 20);
    cdh.writeUInt32LE(e.data.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt32LE(offset, 42);
    centralParts.push(cdh, nameBuf);

    offset += 30 + nameBuf.length + e.data.length;
  }

  const cd = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cd, eocd]);
}

async function waitForQueueIdle(ctrl: StudioController, timeoutMs = 20_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (ctrl.taskQueue.length === 0) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error('Timed out waiting for StudioController task queue to become idle');
}

describe('QA P0 & P1 Production Regression Suite', () => {
  let rootDir = '';
  let sampleVideo = '';
  let sampleVideoB = '';
  let sampleAlphaWebm = '';

  beforeAll(async () => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dramacut-qa-reg-'));
    sampleVideo = path.join(rootDir, 'drama_ep01.mp4');
    sampleVideoB = path.join(rootDir, 'drama_ep02.mp4');
    sampleAlphaWebm = path.join(rootDir, 'alpha_badge.webm');

    // Generate 2s red video with 48kHz stereo audio
    await runFFmpeg([
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=0xE02020:s=360x640:r=30:d=2.0',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=2.0',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-shortest',
      sampleVideo
    ]);

    // Generate 1.5s blue video with 48kHz audio
    await runFFmpeg([
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=0x2040E0:s=360x640:r=30:d=1.5',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=660:sample_rate=48000:duration=1.5',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-shortest',
      sampleVideoB
    ]);

    // Generate 1s fully-transparent WebM VP9 alpha overlay (yuva420p, alpha=0)
    await runFFmpeg([
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=0x000000@0.0:s=180x180:r=30:d=1.0,format=yuva420p',
      '-c:v',
      'libvpx-vp9',
      '-pix_fmt',
      'yuva420p',
      '-auto-alt-ref',
      '0',
      '-deadline',
      'realtime',
      '-cpu-used',
      '6',
      sampleAlphaWebm
    ]);
  }, 60_000);

  afterAll(() => {
    try {
      fs.rmSync(rootDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup
    }
  });

  // ==========================================================================
  // 1. Persistence, Backup Recovery & Tag Consistency (R3 / P0)
  // ==========================================================================

  it('recovers library.json and preferences.json automatically from .bak on corruption, and rejects corrupt projects array', () => {
    const storage = path.join(rootDir, 'persist_bak');
    fs.mkdirSync(storage, { recursive: true });

    const lib = createDefaultLibrary();
    lib.projects[0].name = '核心短剧项目_v1';
    saveLibraryToDisk(lib, storage);
    lib.projects[0].name = '核心短剧项目_v2';
    saveLibraryToDisk(lib, storage); // creates library.json.bak with v1

    const libFile = path.join(storage, 'library.json');
    const bakFile = path.join(storage, 'library.json.bak');
    expect(fs.existsSync(bakFile)).toBe(true);

    // Corrupt primary library.json
    fs.writeFileSync(libFile, '{"projects":[{broken', 'utf8');
    const recovered = loadLibraryFromDisk(storage);
    expect(recovered.locked).toBe(false);
    expect(recovered.library.projects[0].name).toBe('核心短剧项目_v1');
    expect(recovered.issue).toContain('恢复');

    // Corrupt projects array [null] with no valid backup -> must lock, not silently overwrite with empty default
    fs.rmSync(bakFile, { force: true });
    fs.writeFileSync(libFile, JSON.stringify({ projects: [null], currentID: 'X' }), 'utf8');
    const lockedRes = loadLibraryFromDisk(storage);
    expect(lockedRes.locked).toBe(true);
    expect(lockedRes.issue).toContain('损坏');

    // Preferences backup recovery
    const vs = defaultVoiceSettings();
    const ds = defaultDisplaySettings();
    ds.appearance = '黑夜模式';
    savePreferences({ voiceSettings: vs, displaySettings: ds, mediaImportOperation: '复制（保留原件）' }, storage);
    ds.appearance = '白天模式';
    savePreferences({ voiceSettings: vs, displaySettings: ds, mediaImportOperation: '复制（保留原件）' }, storage);
    fs.writeFileSync(path.join(storage, 'preferences.json'), '{broken-prefs', 'utf8');
    const loadedPrefs = loadPreferences(storage);
    expect(loadedPrefs.displaySettings.appearance).toBe('黑夜模式');
  });

  it('persists resolveImportConflicts "两者共存" across restart and preserves newer library.json tags over read-only .dramacut-tags.json', async () => {
    const storage = path.join(rootDir, 'conflict_and_tags');
    const mediaRoot = path.join(rootDir, 'media_readonly_tags');
    ensureStandardMediaLibraryStructure(mediaRoot);
    fs.mkdirSync(storage, { recursive: true });

    const dirA = path.join(rootDir, 'ep_dir_a');
    const dirB = path.join(rootDir, 'ep_dir_b');
    fs.mkdirSync(dirA, { recursive: true });
    fs.mkdirSync(dirB, { recursive: true });
    const fileA = path.join(dirA, 'ep01.mp4');
    const fileB = path.join(dirB, 'ep01.mp4');
    fs.copyFileSync(sampleVideo, fileA);
    fs.copyFileSync(sampleVideoB, fileB);

    const ctrl = new StudioController({ storageRoot: storage });
    ctrl.updateDisplaySettings({ ...ctrl.displaySettings, mediaLibraryFolderPath: mediaRoot });
    await ctrl.addSources([fileA]);
    await ctrl.addSources([fileB]);
    expect(ctrl.pendingImportConflict?.items.length).toBe(1);
    const session = structuredClone(ctrl.pendingImportConflict!);
    session.items[0].action = '两者共存';
    await ctrl.resolveImportConflicts(session);
    expect(ctrl.project.sources.length).toBe(2);

    // Seed an older .dramacut-tags.json, then make it read-only and save newer tags in controller
    const oldMeta = { ...defaultEffectsPoolMeta(), assetTags: { 'old.mp4': ['旧标签'] }, updatedAt: Date.now() - 60_000 };
    savePortableEffectsPoolMeta(mediaRoot, oldMeta);
    const tagsFile = portableTagsFilePath(mediaRoot);
    fs.chmodSync(tagsFile, 0o444);
    fs.chmodSync(mediaRoot, 0o555);

    try {
      ctrl.setEffectsPoolAssetTags('new_asset.mp4', ['新标签']);
      ctrl.dispose();

      const reloaded = new StudioController({ storageRoot: storage });
      try {
        expect(reloaded.project.sources.length).toBe(2);
        expect(reloaded.library.effectsPoolMeta?.assetTags['new_asset.mp4']).toEqual(['新标签']);
        // Portable file on read-only dir still had older timestamp
        expect(loadPortableEffectsPoolMeta(mediaRoot)?.assetTags['old.mp4']).toEqual(['旧标签']);
      } finally {
        reloaded.dispose();
      }
    } finally {
      fs.chmodSync(mediaRoot, 0o755);
      fs.chmodSync(tagsFile, 0o644);
    }
  });

  it('remaps case-only renamed file paths on case-insensitive filesystems', () => {
    const dir = path.join(rootDir, 'case_remap');
    fs.mkdirSync(dir, { recursive: true });
    const upperFile = path.join(dir, 'CLIP_A.mp4');
    fs.copyFileSync(sampleVideo, upperFile);
    const lowerRef = path.join(dir, 'clip_a.mp4');

    const lib: Library = createDefaultLibrary();
    lib.projects[0].effects.items.push({
      id: 'E1',
      name: 'clip_a',
      path: lowerRef,
      width: 360,
      height: 640,
      duration: 2,
      audioTrack: 0,
      sourceBadge: '本地导入',
      selectedForBatch: true
    });

    const changed = rewriteLibraryPaths(lib, [[lowerRef, upperFile]]);
    if (process.platform === 'darwin' || process.platform === 'win32') {
      expect(changed).toBe(true);
      expect(path.basename(lib.projects[0].effects.items[0].path)).toBe('CLIP_A.mp4');
    }
  });

  // ==========================================================================
  // 2. Effects 2.0 Export Integrity, Alpha WebM, Strict Renderer & Font Loader
  // ==========================================================================

  it('preserves WebM VP9 alpha transparency in Effects V2 export, rejects blank renderer failures & newline ffconcat injection, and blocks case-only overwrite', async () => {
    const baseInfo = await inspectEffectOverlay(sampleVideo);
    const alphaInfo = await inspectEffectOverlay(sampleAlphaWebm);
    expect(alphaInfo.hasAlpha).toBe(true);

    const videoItem: EffectsVideoItem = {
      id: 'VID_ALPHA',
      name: 'red_base',
      path: sampleVideo,
      width: baseInfo.width,
      height: baseInfo.height,
      duration: baseInfo.duration,
      audioTrack: baseInfo.audioTrackOrdinal,
      sourceBadge: '本地导入',
      selectedForBatch: true
    };

    const alphaLayer = createMediaEffectLayer({
      name: '透明WebM',
      mediaPath: sampleAlphaWebm,
      mediaKind: 'video',
      width: alphaInfo.width,
      height: alphaInfo.height,
      duration: alphaInfo.duration,
      hasAlpha: true,
      codecName: alphaInfo.codecName,
      tags: [],
      existingLayers: [],
      startTime: 0
    });
    alphaLayer.x = 50;
    alphaLayer.y = 50;
    alphaLayer.width = 100;
    alphaLayer.height = 100;
    alphaLayer.duration = 1.5;

    const outAlpha = path.join(rootDir, 'out_alpha_check.mp4');
    await exportEffectsV2MultiLayer({
      videoItem,
      layers: [alphaLayer],
      originalVolume: 1,
      smartDucking: false,
      duckingFloorRatio: 0.5,
      aspectFit: '居中黑边',
      resolution: '720×1280 标准竖屏',
      destination: outAlpha
    });

    // Sample center pixel at t=0.4s: since overlay is fully transparent, base red (R>170, G<60, B<60) must show through!
    const rawRgbFile = path.join(rootDir, 'center_pixel.rgb');
    await runFFmpeg([
      '-y',
      '-ss',
      '0.4',
      '-i',
      outAlpha,
      '-frames:v',
      '1',
      '-vf',
      'format=rgb24,crop=1:1:360:640',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      rawRgbFile
    ]);
    const rgbBuf = fs.readFileSync(rawRgbFile);
    expect(rgbBuf.length).toBeGreaterThanOrEqual(3);
    expect(rgbBuf[0]).toBeGreaterThan(160); // Red channel preserved (NOT crushed to black!)
    expect(rgbBuf[1]).toBeLessThan(70);
    expect(rgbBuf[2]).toBeLessThan(70);

    // Strict PNG renderer returning null MUST throw instead of silently drawing a blank solid box
    const textLayer = createTextDisclaimerLayer({ existingLayers: [] });
    await expect(
      exportEffectsV2MultiLayer({
        videoItem,
        layers: [textLayer],
        originalVolume: 1,
        smartDucking: false,
        duckingFloorRatio: 0.5,
        aspectFit: '居中黑边',
        resolution: '720×1280 标准竖屏',
        destination: path.join(rootDir, 'out_strict_fail.mp4'),
        layerPNGRenderer: async () => null,
        strictPNGRenderer: true
      })
    ).rejects.toThrow('纯色废片');

    // Throwing PNG renderer always aborts even when strictPNGRenderer is false
    await expect(
      exportEffectsV2MultiLayer({
        videoItem,
        layers: [textLayer],
        originalVolume: 1,
        smartDucking: false,
        duckingFloorRatio: 0.5,
        aspectFit: '居中黑边',
        resolution: '720×1280 标准竖屏',
        destination: path.join(rootDir, 'out_throw_fail.mp4'),
        layerPNGRenderer: async () => {
          throw new Error('renderer crashed');
        }
      })
    ).rejects.toThrow('离屏渲染失败');

    // Case-only overwrite guard (on macOS/Windows)
    if (process.platform === 'darwin' || process.platform === 'win32') {
      const upperDest = path.join(path.dirname(sampleVideo), path.basename(sampleVideo).toUpperCase());
      expect(isSameFilePath(sampleVideo, upperDest)).toBe(true);
      await expect(
        exportEffectsV2MultiLayer({
          videoItem,
          layers: [],
          originalVolume: 1,
          smartDucking: false,
          duckingFloorRatio: 0.5,
          aspectFit: '居中黑边',
          resolution: '720×1280 标准竖屏',
          destination: upperDest
        })
      ).rejects.toThrow('不能覆盖原片');
    }

    // Trimmed-loop ffconcat rejects newline injection in mediaPath
    const newlinePath = path.join(rootDir, 'bad\nfile.mp4');
    fs.copyFileSync(sampleVideo, newlinePath);
    const badLoopLayer = createMediaEffectLayer({
      name: 'badLoop',
      mediaPath: newlinePath,
      mediaKind: 'video',
      width: 360,
      height: 640,
      duration: 2.0,
      hasAlpha: false,
      tags: [],
      existingLayers: []
    });
    badLoopLayer.playbackMode = '循环铺满（跟随高光）';
    badLoopLayer.mediaTrimStart = 0.2;
    badLoopLayer.mediaTrimEnd = 1.0;
    badLoopLayer.duration = 2.0;
    await expect(
      exportEffectsV2MultiLayer({
        videoItem,
        layers: [badLoopLayer],
        originalVolume: 1,
        smartDucking: false,
        duckingFloorRatio: 0.5,
        aspectFit: '居中黑边',
        resolution: '720×1280 标准竖屏',
        destination: path.join(rootDir, 'out_newline_fail.mp4')
      })
    ).rejects.toThrow('非法换行符');
  }, 45_000);

  it('resolves pending effectsFontLoader promises to false when a queued font is removed instead of hanging forever', async () => {
    const origWindow = (globalThis as Record<string, unknown>).window;
    const origDocument = (globalThis as Record<string, unknown>).document;
    const origFontFace = (globalThis as Record<string, unknown>).FontFace;

    const pendingResolvers: Array<() => void> = [];
    const addedFaces = new Set<unknown>();
    class FakeFontFace {
      family: string;
      source: string;
      constructor(family: string, source: string) {
        this.family = family;
        this.source = source;
      }
      load(): Promise<FakeFontFace> {
        return new Promise((resolve) => {
          pendingResolvers.push(() => resolve(this));
        });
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
    (globalThis as Record<string, unknown>).FontFace = FakeFontFace;

    try {
      const fontLoaderPath = '../src/renderer/utils/effectsFontLoader';
      const { loadSingleEffectsFont, syncEffectsFontsWithDocument } = await import(fontLoaderPath);
      const makeFont = (i: number) => ({
        id: `font_${i}.ttf`,
        path: `/tmp/font_${i}.ttf`,
        fileName: `font_${i}.ttf`,
        fileExtension: 'ttf',
        detectedName: `Font ${i}`,
        displayName: `Font ${i}`,
        cssFamily: `dc_font_${i}`,
        fileSizeBytes: 1024,
        modifiedAt: 1000
      });
      // Fill 6 active slots + queue the 7th font
      const activeFonts = Array.from({ length: 6 }, (_, i) => makeFont(i));
      for (const f of activeFonts) void loadSingleEffectsFont(f);
      const queuedFont = makeFont(99);
      const queuedPromise = loadSingleEffectsFont(queuedFont);

      // Remove queued font via sync -> MUST resolve to false immediately (not hang!)
      syncEffectsFontsWithDocument(activeFonts);
      const result = await Promise.race([
        queuedPromise,
        new Promise<'HUNG'>((r) => setTimeout(() => r('HUNG'), 300))
      ]);
      expect(result).toBe(false);

      // Drain fake active font promises so module state resets cleanly
      syncEffectsFontsWithDocument([]);
      while (pendingResolvers.length > 0) pendingResolvers.shift()!();
    } finally {
      (globalThis as Record<string, unknown>).window = origWindow;
      (globalThis as Record<string, unknown>).document = origDocument;
      (globalThis as Record<string, unknown>).FontFace = origFontFace;
    }
  });

  it('unwraps dramacut-media:// URL in getTimelineAudioWaveform and tracks importPathsToEffects in undo stack', async () => {
    const storage = path.join(rootDir, 'sfx_and_undo');
    fs.mkdirSync(storage, { recursive: true });
    const sfxPath = ensureBuiltinSFXFile('清脆金币收银风', '到账提示音', path.join(storage, 'EffectsSFXCache'));
    const peaks = await getTimelineAudioWaveform(toMediaURL(sfxPath), 40, storage);
    expect(peaks.length).toBeGreaterThan(8);

    const ctrl = new StudioController({ storageRoot: storage });
    try {
      await ctrl.importPathsToEffects([sampleVideo]);
      ctrl.addEffectsBuiltinLayer('text');
      await ctrl.importPathsToEffects([sampleVideoB]);
      expect(ctrl.project.effects.items.length).toBe(2);
      // Undo removes ONLY the second import (tracked explicitly), not wiping untracked state under a wrong label
      ctrl.undoEffects();
      expect(ctrl.project.effects.items.length).toBe(1);
      expect(ctrl.message).toContain('导入视频到特效台');
      ctrl.redoEffects();
      expect(ctrl.project.effects.items.length).toBe(2);
    } finally {
      ctrl.dispose();
    }
  });

  // ==========================================================================
  // 3. Stitch, Media Engine, SIGKILL, Thumbnails & Cache (R6 / R7 / R10)
  // ==========================================================================

  it('accepts 0.09s stitch slices, preserves full slowed-down strong dedup duration, and probes hyphen-prefixed filenames', async () => {
    const dashVideo = path.join(rootDir, '-dash-video.mp4');
    fs.copyFileSync(sampleVideo, dashVideo);
    const probedDash = await probeFileJSON(dashVideo);
    expect(probedDash.streams?.some((s) => s.codec_type === 'video')).toBe(true);

    // 0.09s slice must succeed (threshold aligned to 0.08s)
    const outShort = path.join(rootDir, 'stitch_009s.mp4');
    await renderStitchBatch({
      tasks: [
        {
          destination: outShort,
          slices: [
            { path: sampleVideo, start: 0, duration: 0.09, width: 360, height: 640, muted: false, audioTrack: 1 },
            { path: sampleVideoB, start: 0, duration: 0.5, width: 360, height: 640, muted: false, audioTrack: 1 }
          ]
        }
      ],
      resolution: '720×1280 标准竖屏',
      aspectFit: '居中黑边',
      normalizeAudio: false
    });
    expect(fs.existsSync(outShort)).toBe(true);

    // Strong dedup slowdown check: ensure output duration is NOT truncated below rawDur / speedFactor
    const outSlow = path.join(rootDir, 'stitch_strong_slow.mp4');
    await renderStitchBatch({
      tasks: [
        {
          destination: outSlow,
          slices: [
            { path: sampleVideo, start: 0, duration: 2.0, width: 360, height: 640, muted: false, audioTrack: 1 }
          ]
        }
      ],
      resolution: '720×1280 标准竖屏',
      aspectFit: '居中黑边',
      normalizeAudio: false,
      dedupProfile: 'strong',
      dedupForceReencode: true
    });
    const slowInfo = await inspectVideo(outSlow);
    expect(slowInfo.duration).toBeGreaterThan(1.7);
  }, 45_000);

  it('escalates to SIGKILL for SIGTERM-ignoring child processes in runTool and prevents post-dispose spawns in thumbnails', async () => {
    // 1. Corrupt audio must NOT cache synthetic waveform peaks to .meta.json
    const thumbStorage = path.join(rootDir, 'thumb_cache_test');
    const badWav = path.join(rootDir, 'corrupt_audio.wav');
    fs.writeFileSync(badWav, Buffer.from('RIFFxxxxWAVEfmt garbage'), 'utf8');
    await getMediaAssetThumbMeta(badWav, thumbStorage);
    const thumbDir = path.join(thumbStorage, 'media-thumbs');
    const metaFiles = fs.existsSync(thumbDir)
      ? fs.readdirSync(thumbDir).filter((f) => f.endsWith('.meta.json'))
      : [];
    expect(metaFiles.length).toBe(0);

    // 2. disposeThumbnails aborts queued workers immediately without throwing
    const queuedPromises = Array.from({ length: 6 }, (_, i) => {
      const f = path.join(rootDir, `q_vid_${i}.mp4`);
      fs.copyFileSync(sampleVideo, f);
      return getMediaAssetThumbMeta(f, thumbStorage);
    });
    disposeThumbnails();
    const settled = await Promise.all(queuedPromises);
    expect(settled.length).toBe(6);

    // 3. SIGKILL escalation in killAllActiveTools when child traps SIGTERM (previously dead `!child.killed` check!)
    const stubbornChild = spawn(
      process.execPath,
      ['-e', "process.on('SIGTERM', () => {}); console.log('READY'); setInterval(() => {}, 1000);"],
      { stdio: ['ignore', 'pipe', 'ignore'] }
    );
    registerActiveToolProcess(stubbornChild);
    await new Promise<void>((resolve) => {
      stubbornChild.stdout!.once('data', () => resolve());
    });
    const t0 = Date.now();
    const exitInfo = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      stubbornChild.once('close', (code, signal) => resolve({ code, signal }));
    });
    killAllActiveTools();
    const res = await exitInfo;
    const elapsed = Date.now() - t0;
    expect(res.signal).toBe('SIGKILL');
    expect(elapsed).toBeGreaterThanOrEqual(1300);
    expect(elapsed).toBeLessThan(4500);
  }, 15_000);

  it('classifies and prunes hidden Cache/.<uuid>.mp4 under previews, prunes stale OS temp dirs on opt-in, and guards DualLaneQueueCoordinator on cancel/dispose', async () => {
    const cacheStorage = path.join(rootDir, 'cache_hidden_test');
    const cacheDir = path.join(cacheStorage, 'Cache');
    const fakeOsTmp = path.join(rootDir, 'fake_os_tmp');
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.mkdirSync(fakeOsTmp, { recursive: true });

    const hiddenStaging = path.join(cacheDir, `.${crypto.randomUUID()}.mp4`);
    fs.writeFileSync(hiddenStaging, Buffer.alloc(4096, 1));
    const oldTime = new Date(Date.now() - 3 * 60 * 60 * 1000);
    fs.utimesSync(hiddenStaging, oldTime, oldTime);

    const staleOsWorkDir = path.join(fakeOsTmp, 'dramacut-fxv2-Ab12Cd');
    fs.mkdirSync(staleOsWorkDir, { recursive: true });
    const staleInnerFile = path.join(staleOsWorkDir, 'temp.pcm');
    fs.writeFileSync(staleInnerFile, Buffer.alloc(1024));
    const oldDay = new Date(Date.now() - 48 * 60 * 60 * 1000);
    fs.utimesSync(staleInnerFile, oldDay, oldDay);
    fs.utimesSync(staleOsWorkDir, oldDay, oldDay);

    const summary = inspectStorageCache(cacheStorage);
    const previewCat = summary.categories.find((c) => c.key === 'previews')!;
    const thumbCat = summary.categories.find((c) => c.key === 'thumbnails')!;
    expect(previewCat.fileCount).toBe(1);
    expect(thumbCat.fileCount).toBe(0);

    const pruned = pruneStalePreviewCache({
      storageRoot: cacheStorage,
      includeOsTemp: true,
      osTempDir: fakeOsTmp
    });
    expect(pruned.deletedFiles).toBeGreaterThanOrEqual(2);
    expect(fs.existsSync(hiddenStaging)).toBe(false);
    expect(fs.existsSync(staleOsWorkDir)).toBe(false);

    // DualLaneQueueCoordinator: cancel during onBeforeJob skips executeJob & abortAll silences post-dispose callbacks
    let executed = false;
    let postDisposeErrors = 0;
    const queue = [
      {
        id: 'J1',
        projectID: 'P1',
        projectName: 'Proj',
        title: '测试任务',
        payload: { kind: 'directMontage' as const, sourceIDs: [] }
      }
    ];
    let coord!: DualLaneQueueCoordinator;
    coord = new DualLaneQueueCoordinator({
      getQueue: () => queue,
      onBeforeJob: async (job) => {
        coord.cancelJob(job.id);
        coord.reportJobPhase(job.id, 'ai', '覆盖阶段不应生效');
        expect(coord.getActivePhasesByJobID()[job.id]).toContain('正在停止');
      },
      executeJob: async () => {
        executed = true;
      },
      onJobError: () => {
        postDisposeErrors += 1;
      },
      onStructureChanged: () => {}
    });
    coord.startIfNeeded();
    await new Promise((r) => setTimeout(r, 50));
    expect(executed).toBe(false);
    expect(postDisposeErrors).toBe(1);
    coord.abortAll();
  });

  // ==========================================================================
  // 4. Template Bundle Security & Desktop Sandboxing (R4 / R5)
  // ==========================================================================

  it('hardens ZIP and Template Bundle against duplicate TOCTOU, dangerous extensions, dotfiles, SHA mismatch, local path injection & partial rollback', () => {
    // 1. Duplicate manifest.json rejected
    const dupZip = buildRawZipWithDuplicateEntries([
      { name: 'manifest.json', data: Buffer.from('{"a":1}') },
      { name: 'manifest.json', data: Buffer.from('{"a":2}') }
    ]);
    expect(() => readZipEntries(dupZip)).toThrow('重复条目');

    // 2. Leading dots stripped by sanitizePortableFileName
    expect(sanitizePortableFileName('.dramacut-fonts.json')).toBe('dramacut-fonts.json');
    expect(sanitizePortableFileName('...hidden.png')).toBe('hidden.png');

    // 3. Export does NOT leak missing local paths
    const libExp = createDefaultLibrary();
    const mediaRoot = path.join(rootDir, 'bundle_sec_media');
    ensureStandardMediaLibraryStructure(mediaRoot);
    libExp.sharedEffectsTemplates = [
      {
        id: 'T1',
        name: 'T1',
        createdAt: Date.now(),
        layers: [
          {
            ...createMediaEffectLayer({
              name: 'missing',
              mediaPath: '/Users/alice/private/secret.mp4',
              mediaKind: 'video',
              width: 360,
              height: 640,
              duration: 1,
              hasAlpha: false,
              tags: [],
              existingLayers: []
            })
          }
        ],
        originalVolume: 1,
        smartDucking: false,
        duckingFloorRatio: 0.5,
        aspectFit: '居中黑边',
        resolution: '720×1280 标准竖屏'
      }
    ];
    const expZip = path.join(rootDir, 'no_leak.dramacut-tpl.zip');
    exportTemplateBundle({ library: libExp, mediaLibraryRoot: mediaRoot, options: { destinationPath: expZip } });
    const expEntries = readZipEntries(fs.readFileSync(expZip));
    const expManifestText = expEntries.find((e) => e.name === 'manifest.json')!.data.toString('utf8');
    expect(expManifestText).not.toContain('/Users/alice/private/secret.mp4');

    // 4. Dangerous extension (.command) rejected before disk write
    const payload = Buffer.from('#!/bin/sh\necho pwn\n');
    const payloadSha = crypto.createHash('sha256').update(payload).digest('hex');
    const evilManifest = {
      schemaVersion: 1,
      appName: 'DramaCut Studio',
      bundleName: 'Evil',
      createdAt: Date.now(),
      sourcePlatform: 'darwin',
      effectsTemplates: [],
      stitchTemplates: [],
      textStylePresets: [],
      assets: [
        {
          id: 'a1',
          archivePath: 'assets/pwn.command',
          originalFileName: 'pwn.command',
          sha256: payloadSha,
          sizeBytes: payload.length,
          kind: 'video'
        }
      ],
      fonts: []
    };
    const evilZipPath = path.join(rootDir, 'evil_ext.zip');
    fs.writeFileSync(
      evilZipPath,
      createZipBuffer([
        { name: 'manifest.json', data: Buffer.from(JSON.stringify(evilManifest)) },
        { name: 'assets/pwn.command', data: payload }
      ])
    );
    expect(() =>
      importTemplateBundle({
        library: createDefaultLibrary(),
        mediaLibraryRoot: mediaRoot,
        options: { zipPath: evilZipPath, conflictPolicy: 'rename' }
      })
    ).toThrow('不安全');

    // 5. SHA-256 tamper rejected
    const imgBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const badShaManifest = {
      ...evilManifest,
      assets: [
        {
          id: 'a2',
          archivePath: 'assets/ok.png',
          originalFileName: 'ok.png',
          sha256: '0'.repeat(64),
          sizeBytes: imgBytes.length,
          kind: 'image'
        }
      ]
    };
    const badShaZip = path.join(rootDir, 'bad_sha.zip');
    fs.writeFileSync(
      badShaZip,
      createZipBuffer([
        { name: 'manifest.json', data: Buffer.from(JSON.stringify(badShaManifest)) },
        { name: 'assets/ok.png', data: imgBytes }
      ])
    );
    expect(() =>
      importTemplateBundle({
        library: createDefaultLibrary(),
        mediaLibraryRoot: mediaRoot,
        options: { zipPath: badShaZip, conflictPolicy: 'rename' }
      })
    ).toThrow('SHA-256');

    // 6. Arbitrary non-bundle:// local path is stripped to '' on import
    const injectManifest = {
      ...evilManifest,
      assets: [],
      effectsTemplates: [
        {
          id: 'T_INJ',
          name: 'Inject',
          createdAt: Date.now(),
          layers: [
            {
              ...createTextDisclaimerLayer({ existingLayers: [] }),
              mediaPath: '/etc/passwd',
              audioPath: '/etc/shadow'
            }
          ],
          originalVolume: 1,
          smartDucking: false,
          duckingFloorRatio: 0.5,
          aspectFit: '居中黑边',
          resolution: '720×1280 标准竖屏'
        }
      ]
    };
    const injZip = path.join(rootDir, 'inject_path.zip');
    fs.writeFileSync(
      injZip,
      createZipBuffer([{ name: 'manifest.json', data: Buffer.from(JSON.stringify(injectManifest)) }])
    );
    const libTarget = createDefaultLibrary();
    importTemplateBundle({
      library: libTarget,
      mediaLibraryRoot: mediaRoot,
      options: { zipPath: injZip, conflictPolicy: 'rename' }
    });
    expect(libTarget.sharedEffectsTemplates[0].layers[0].mediaPath).toBe('');
    expect(libTarget.sharedEffectsTemplates[0].layers[0].audioPath).toBe('');

    // 7. Malformed template (missing layers) rejected upfront without writing assets
    const brokenManifest = {
      ...evilManifest,
      effectsTemplates: [{ id: 'BROKEN', name: 'Broken' }],
      assets: [
        {
          id: 'a3',
          archivePath: 'assets/good.png',
          originalFileName: 'should_not_exist.png',
          sha256: crypto.createHash('sha256').update(imgBytes).digest('hex'),
          sizeBytes: imgBytes.length,
          kind: 'image'
        }
      ]
    };
    const brokenZip = path.join(rootDir, 'broken_tpl.zip');
    fs.writeFileSync(
      brokenZip,
      createZipBuffer([
        { name: 'manifest.json', data: Buffer.from(JSON.stringify(brokenManifest)) },
        { name: 'assets/good.png', data: imgBytes }
      ])
    );
    expect(() => inspectTemplateBundle(brokenZip)).toThrow('layers');
    expect(() =>
      importTemplateBundle({
        library: createDefaultLibrary(),
        mediaLibraryRoot: mediaRoot,
        options: { zipPath: brokenZip, conflictPolicy: 'rename' }
      })
    ).toThrow('layers');
  });

  it('enforces API secret origin binding, HTTPS for remote endpoints, Bailian region validation, media library deletion/lock guards, protocol confinement & Whisper size check', async () => {
    // 1. Plaintext HTTP rejected for public/metadata hosts, allowed for loopback & private LAN hosts
    expect(() => resolveOpenAIEndpoint('http://evil.example.com/v1', 'models', 'OpenAI')).toThrow('HTTPS');
    expect(() => resolveOpenAIEndpoint('http://8.8.8.8:3425/v1', 'models', 'Magpie')).toThrow('HTTPS');
    expect(() => resolveOpenAIEndpoint('http://169.254.169.254/v1', 'models', 'Magpie')).toThrow('HTTPS');
    expect(() => resolveOpenAIEndpoint('http://172.32.0.1:3425/v1', 'models', 'Magpie')).toThrow('HTTPS');
    expect(() => resolveOpenAIEndpoint('http://0.0.0.0:3425/v1', 'models', 'Magpie')).toThrow('HTTPS');
    expect(resolveOpenAIEndpoint('http://127.0.0.1:3425/v1', 'models', 'Magpie')).toBe(
      'http://127.0.0.1:3425/v1/models'
    );
    expect(resolveOpenAIEndpoint('http://192.168.0.136:3425/v1', 'models', 'Magpie')).toBe(
      'http://192.168.0.136:3425/v1/models'
    );
    expect(resolveOpenAIEndpoint('http://10.0.0.12:3425/v1', 'models', 'Magpie')).toBe(
      'http://10.0.0.12:3425/v1/models'
    );
    expect(resolveOpenAIEndpoint('http://172.16.8.5:3425/v1', 'models', 'Magpie')).toBe(
      'http://172.16.8.5:3425/v1/models'
    );
    expect(resolveOpenAIEndpoint('http://100.64.0.9:3425/v1', 'models', 'Magpie')).toBe(
      'http://100.64.0.9:3425/v1/models'
    );
    expect(resolveOpenAIEndpoint('http://studio-mac.local:3425/v1', 'models', 'Magpie')).toBe(
      'http://studio-mac.local:3425/v1/models'
    );
    expect(resolveOpenAIEndpoint('http://[fd00::1]:3425/v1', 'models', 'Magpie')).toBe(
      'http://[fd00::1]:3425/v1/models'
    );

    // 2. Bailian invalid region rejected
    expect(() =>
      validateBailianWorkspace({
        region: 'invalid-region' as unknown as 'cn-beijing',
        id: 'ws-123',
        visualModel: 'qwen3-vl-plus',
        asrModel: 'qwen3-asr-flash-filetrans'
      })
    ).toThrow('地域');

    // 3. Origin-bound secret lookup in StudioController
    const storage = path.join(rootDir, 'sec_ctrl');
    const mediaRoot = path.join(rootDir, 'sec_media');
    ensureStandardMediaLibraryStructure(mediaRoot);
    let sentAuthHeader = '';
    const spyAI = new AIService(async (_url, init) => {
      sentAuthHeader = String((init?.headers as Record<string, string>)?.Authorization ?? '');
      return jsonResponse({ data: [{ id: 'gpt-5.4-mini' }] });
    });
    const ctrl = new StudioController({ storageRoot: storage, aiService: spyAI });
    try {
      ctrl.updateDisplaySettings({ ...ctrl.displaySettings, mediaLibraryFolderPath: mediaRoot });
      ctrl.saveAPISettings({
        settings: ctrl.voiceSettings,
        groqKey: '',
        openAIKey: 'sk-secret-prod-12345',
        magpieKey: 'mp-secret-local',
        bailianKey: ''
      });
      // Requesting a DIFFERENT origin with empty typedKey MUST NOT send stored OpenAI key
      await expect(ctrl.fetchOpenAIModels('https://attacker.example/v1', '')).rejects.toThrow('密钥泄露');
      expect(sentAuthHeader).toBe('');

      // Same origin succeeds
      await ctrl.fetchOpenAIModels('https://api.openai.com/v1', '');
      expect(sentAuthHeader).toBe('Bearer sk-secret-prod-12345');

      // 4. trashMediaLibraryFiles blocks dotfiles & section roots
      savePortableEffectsPoolMeta(mediaRoot, defaultEffectsPoolMeta());
      await expect(ctrl.trashMediaLibraryFiles([portableTagsFilePath(mediaRoot)])).rejects.toThrow('系统元数据');
      await expect(ctrl.trashMediaLibraryFiles([path.join(mediaRoot, '特效素材')])).rejects.toThrow('顶级分区');

      // 5. locked=true blocks media library mutations
      ctrl.locked = true;
      expect(() => ctrl.createMediaCategory('effects', 'should_fail', '')).toThrow('锁定');
      await expect(ctrl.trashMediaLibraryFiles([path.join(mediaRoot, '特效素材', 'x.mp4')])).rejects.toThrow('锁定');
      ctrl.locked = false;

      // 6. Media protocol path confinement
      const outsideSecret = path.join(rootDir, 'outside_private.png');
      fs.writeFileSync(outsideSecret, Buffer.from([1, 2, 3, 4]));
      expect(ctrl.isAllowedMediaProtocolPath(outsideSecret)).toBe(false);
      expect(ctrl.isAllowedMediaProtocolPath(path.join(mediaRoot, '特效素材', 'ok.mp4'))).toBe(true);
      await ctrl.addSources([sampleVideo]);
      expect(ctrl.isAllowedMediaProtocolPath(sampleVideo)).toBe(true);

      // 7. importSRTToEffectsVideo rejects non-.srt files
      await ctrl.importPathsToEffects([sampleVideo]);
      const fxId = ctrl.project.effects.items[0].id;
      ctrl.importSRTToEffectsVideo(fxId, outsideSecret);
      expect(ctrl.issue).toContain('.srt');

      // 8. openInFileManager blocks .workflow & .webloc
      await expect(ctrl.openInFileManager('/tmp/evil.workflow', false)).rejects.toThrow('可执行');
      await expect(ctrl.openInFileManager('/tmp/evil.webloc', false)).rejects.toThrow('可执行');
    } finally {
      ctrl.dispose();
    }

    // 9. WhisperDownloader rejects truncated 2MB payload (even with valid GGML magic!)
    const fake2MB = Buffer.alloc(2_000_000, 0x42);
    fake2MB.writeUInt32LE(0x67676d6c, 0);
    const dl = new WhisperDownloader(async () => new Response(fake2MB, { status: 200 }));
    await expect(
      dl.download({
        model: 'ggml-base.bin',
        folder: path.join(rootDir, 'whisper_trunc'),
        onProgress: () => {}
      })
    ).rejects.toThrow();
  });

  // ==========================================================================
  // 5. AI Concurrency, Billing, FS Edge Cases & Zustand Store (R8 / R9 / R10)
  // ==========================================================================

  it('prevents Bailian ASR double-submit on 502, retries Magpie 429, rejects truncated SSE, saves partial translations, tracks polish cost & enforces subtitle ASR budget', async () => {
    // 1. Bailian submitASR must NOT retry on HTTP 502
    let submitCalls = 0;
    const bailianHttp = new AIService(async (url) => {
      if (url.includes('/uploads')) {
        return jsonResponse({
          data: {
            upload_host: 'https://dashscope-file-mgr.oss-cn-beijing.aliyuncs.com',
            upload_dir: 'dir',
            oss_access_key_id: 'id',
            policy: 'pol',
            signature: 'sig',
            x_oss_object_acl: 'private',
            x_oss_forbid_overwrite: 'true'
          }
        });
      }
      if (url.includes('oss-cn-beijing')) {
        return new Response('', { status: 200 });
      }
      submitCalls += 1;
      return new Response('Bad Gateway', { status: 502 });
    });
    const bailian = new BailianService(
      bailianHttp,
      { region: 'cn-beijing', id: 'ws-test', visualModel: 'qwen3-vl-plus', asrModel: 'qwen3-asr-flash-filetrans' },
      'bk-key'
    );
    await expect(bailian.submitASR(Buffer.from('flac'), '')).rejects.toThrow();
    expect(submitCalls).toBe(1);

    // 2. Magpie retries 429 and rejects truncated SSE
    let magpieAttempts = 0;
    const magpieRetryHttp = new AIService(async () => {
      magpieAttempts += 1;
      if (magpieAttempts === 1) {
        return new Response('rate limited', { status: 429, headers: { 'retry-after': '0' } });
      }
      return jsonResponse({
        choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }],
        usage: { prompt_tokens: 10, completion_tokens: 5 }
      });
    });
    const magpie = new MagpieService(
      magpieRetryHttp,
      { baseURL: 'http://127.0.0.1:3425/v1', model: 'p/m', mode: 'chat' },
      ''
    );
    const okRes = await magpie.completeTextJSON('sys', 'usr');
    expect(magpieAttempts).toBe(2);
    expect(okRes.text).toBe('{"ok":true}');

    const truncatedSseHttp = new AIService(async () => {
      const partialSse = 'data: {"choices":[{"delta":{"content":"{\\"partial\\":"}}]}\n\n';
      return new Response(partialSse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    });
    const magpieTrunc = new MagpieService(
      truncatedSseHttp,
      { baseURL: 'http://127.0.0.1:3425/v1', model: 'p/m', mode: 'chat' },
      ''
    );
    await expect(magpieTrunc.completeTextJSON('sys', 'usr')).rejects.toThrow('截断');

    // 3. translateSegments persists partial chunks on mid-batch failure
    let trCalls = 0;
    const trHttp = new AIService(async () => {
      trCalls += 1;
      if (trCalls === 1) {
        return jsonResponse({
          status: 'completed',
          output: [
            {
              type: 'message',
              content: [
                {
                  type: 'output_text',
                  text: JSON.stringify({
                    items: Array.from({ length: 35 }, (_, i) => ({ i, t: `译文${i}` }))
                  })
                }
              ]
            }
          ],
          usage: { input_tokens: 100, output_tokens: 100 }
        });
      }
      return new Response('Server Error', { status: 500 });
    });
    const trRunner = new AnalysisRunner({ service: trHttp });
    const srcForTr: Source = {
      id: 'S_TR',
      path: sampleVideo,
      hash: 'h',
      duration: 60,
      width: 360,
      height: 640,
      tracks: [],
      audio: 1,
      episode: 1,
      forcedLanguage: '',
      segments: Array.from({ length: 45 }, (_, i) => ({
        start: i,
        end: i + 0.8,
        text: `Line ${i}`,
        translations: {}
      })),
      languages: ['en'],
      through: 60,
      proposed: null,
      visualThrough: 60,
      reviewed: [],
      highlights: [],
      error: null,
      voiceCost: 0,
      bailianTask: null,
      aiCost: 0,
      inputTokens: 0,
      outputTokens: 0,
      analysisRevision: 1,
      displaySuffix: ''
    };
    const savedSnapshots: number[] = [];
    await expect(
      trRunner.translateSegments({
        original: srcForTr,
        targetCode: 'zh-Hans',
        targetLabel: '中文',
        gptKey: 'sk-test',
        allow: async () => {},
        save: (s) => {
          savedSnapshots.push(s.segments.filter((seg) => Boolean(seg.translations['zh-hans'])).length);
        }
      })
    ).rejects.toThrow();
    expect(savedSnapshots.some((n) => n >= 24)).toBe(true);

    // 4. transcribeAudioOnly enforces budget callback allow() before cloud ASR
    await expect(
      trRunner.transcribeAudioOnly({
        filePath: sampleVideo,
        duration: 2.0,
        audioStreamIndex: 1,
        voiceKey: 'gsk-key',
        allow: async () => {
          throw new Error('预计超出当前项目预算');
        }
      })
    ).rejects.toThrow('预算');

    // 5. polishAnalysisFocusPrompt records cost even when JSON parse falls back (usedAI=false)
    const fallbackHttp = new AIService(async () =>
      jsonResponse({
        status: 'completed',
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'not valid json' }] }],
        usage: { input_tokens: 500, output_tokens: 200 }
      })
    );
    const ctrl = new StudioController({ storageRoot: path.join(rootDir, 'polish_cost'), aiService: fallbackHttp });
    try {
      await ctrl.addSources([sampleVideo]);
      ctrl.saveAPISettings({
        settings: { ...ctrl.voiceSettings, vision: 'OpenAI' },
        groqKey: '',
        openAIKey: 'sk-ok',
        magpieKey: '',
        bailianKey: ''
      });
      const beforeCost = ctrl.project.sources[0].aiCost;
      const polishRes = await ctrl.polishAnalysisFocusPrompt({
        focusStyle: '均衡综合',
        draft: '只要反转打脸'
      });
      expect(polishRes.cost).toBeGreaterThan(0);
      expect(ctrl.project.sources[0].aiCost).toBeGreaterThan(beforeCost);
    } finally {
      ctrl.dispose();
    }
  });

  it('prevents analyze Lost Update on concurrent episode edit, serializes concurrent enqueueEffectsV2Batch, handles EACCES/circular symlinks, fixes hasAnyOfflineAsset & Zustand version dedup', async () => {
    // 1. EACCES & circular symlink resilience in expandVideoPaths (via addSources)
    const walkRoot = path.join(rootDir, 'walk_edges');
    const unreadableDir = path.join(walkRoot, 'locked_sub');
    const goodSub = path.join(walkRoot, 'good_sub');
    fs.mkdirSync(unreadableDir, { recursive: true });
    fs.mkdirSync(goodSub, { recursive: true });
    fs.copyFileSync(sampleVideo, path.join(goodSub, 'ok.mp4'));
    fs.symlinkSync(walkRoot, path.join(goodSub, 'loop_back'));
    fs.chmodSync(unreadableDir, 0o000);

    const storage = path.join(rootDir, 'concurrency_ctrl');
    const customRunner = new AnalysisRunner({
      service: new AIService(async () => jsonResponse({}))
    });
    customRunner.runSource = async ({ original, save }) => {
      await new Promise((r) => setTimeout(r, 80));
      const updated: Source = {
        ...structuredClone(original),
        through: original.duration,
        visualThrough: original.duration,
        highlights: [
          {
            id: 'C1',
            source: original.id,
            pick: { start: 0, end: 1.0, kind: '钩子', reason: '测试', score: 90, role: 'hook' },
            audio: original.audio
          }
        ]
      };
      await save(updated, '完成');
      return updated;
    };
    const ctrl = new StudioController({ storageRoot: storage, analysisRunner: customRunner });
    try {
      ctrl.saveAPISettings({
        settings: { ...ctrl.voiceSettings, provider: 'Groq', vision: 'OpenAI' },
        groqKey: 'gsk-mock-key',
        openAIKey: 'sk-mock-key',
        magpieKey: '',
        bailianKey: ''
      });
      await ctrl.addSources([walkRoot]);
      expect(ctrl.project.sources.length).toBe(1);

      // 2. Concurrent episode edit during analyze must NOT be overwritten (Lost Update fix)
      const srcID = ctrl.project.sources[0].id;
      ctrl.enqueueAnalyze({ checkedIDs: [srcID], includeAnalyzed: true, keepTranscript: false });
      await new Promise((r) => setTimeout(r, 20));
      ctrl.updateSource(srcID, { episode: 88 });
      await waitForQueueIdle(ctrl, 10_000);
      expect(ctrl.project.sources[0].episode).toBe(88);
      expect(ctrl.project.sources[0].highlights?.length).toBe(1);

      // 3. Concurrent enqueueEffectsV2Batch double-click produces distinct destination paths
      const mediaRoot = path.join(rootDir, 'batch_race_media');
      ensureStandardMediaLibraryStructure(mediaRoot);
      const tagAsset = path.join(mediaRoot, '特效素材', '金币雨', 'coin.mp4');
      fs.copyFileSync(sampleVideoB, tagAsset);
      ctrl.updateDisplaySettings({ ...ctrl.displaySettings, mediaLibraryFolderPath: mediaRoot });
      await ctrl.importPathsToEffects([sampleVideo]);
      const fxItemId = ctrl.project.effects.items[0].id;
      await ctrl.addEffectsLayerFromMediaFile(ctrl.mediaLibrarySnapshot.effects.files[0], 0);
      const layerId = ctrl.project.effects.layers[0].id;
      ctrl.updateEffectsLayer(layerId, { randomPoolTag: '金币雨' });

      // Prevent execution from finishing before we inspect queued destinations by triggering two concurrent distinct enqueues to the same batchName
      const customOut = path.join(rootDir, 'batch_race_out');
      ctrl.authorizeFolderPath(customOut);
      await Promise.all([
        ctrl.enqueueEffectsV2Batch({ itemIDs: [fxItemId], customParentDir: customOut, batchName: 'SameBatch', dedupProfile: 'off' }),
        ctrl.enqueueEffectsV2Batch({ itemIDs: [fxItemId], customParentDir: customOut, batchName: 'SameBatch', dedupProfile: 'light' })
      ]);
      const fxJobs = ctrl.taskQueue.filter((j) => j.payload.kind === 'exportEffectsV2Batch');
      expect(fxJobs.length).toBe(2);
      const dest1 = (fxJobs[0].payload as { tasks: Array<{ destination: string }> }).tasks[0].destination;
      const dest2 = (fxJobs[1].payload as { tasks: Array<{ destination: string }> }).tasks[0].destination;
      expect(dest1).not.toBe(dest2);
      // Cancel jobs before dispose
      for (const j of [...ctrl.taskQueue]) ctrl.cancelJob(j.id);
    } finally {
      fs.chmodSync(unreadableDir, 0o755);
      ctrl.dispose();
    }

    // 4. hasAnyOfflineAsset ignores offline image/audio layers that video reconnect cannot restore
    const libOff = createDefaultLibrary();
    const pOff = libOff.projects[0];
    pOff.name = 'OfflineTest';
    pOff.effects.layers.push({
      ...createTextDisclaimerLayer({ existingLayers: [] }),
      kind: 'audio',
      audioPath: '/nonexistent/missing.mp3'
    });
    pOff.effects.layers.push({
      ...createMediaEffectLayer({
        name: 'img',
        mediaPath: '/nonexistent/missing.png',
        mediaKind: 'image',
        width: 100,
        height: 100,
        duration: 2,
        hasAlpha: true,
        tags: [],
        existingLayers: []
      })
    });
    libOff.projects = [pOff];
    expect(hasAnyOfflineAsset(libOff)).toBe(false);

    // 5. useStudioStore.setSnapshot skips equal stateVersion without re-emitting a new state object
    const storePath = '../src/renderer/store/useStudioStore';
    const { useStudioStore } = await import(storePath);
    const dummyCtrl = new StudioController({ storageRoot: path.join(rootDir, 'store_dedup') });
    try {
      const snap1 = dummyCtrl.getSnapshot();
      useStudioStore.setState({ snapshot: null });
      useStudioStore.getState().setSnapshot(snap1);
      const stateAfterFirst = useStudioStore.getState();
      useStudioStore.getState().setSnapshot({ ...snap1 });
      const stateAfterSameVersion = useStudioStore.getState();
      expect(stateAfterSameVersion).toBe(stateAfterFirst);
    } finally {
      dummyCtrl.dispose();
    }
  }, 30_000);
});
