import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StudioController } from '../src/main/studio-controller';
import { LibraryPersistenceScheduler } from '../src/main/persistence-manager';
import { importFontsToLibrary } from '../src/main/effects-fonts';
import { ingestExternalPaths } from '../src/main/media-library-fs';
import { AIService, TruncatedUsageError } from '../src/main/ai-providers';
import { AnalysisRunner } from '../src/main/analysis-director';
import { createDefaultLibrary } from '../src/main/disk-and-secrets';
import {
  joinDisplayPath,
  sanitizeNameSegment,
  stripExportDecorations,
  buildMontageExportStem,
  inferDramaNameFromPaths
} from '../src/shared/export-naming';
import {
  applyMainTrackRippleSync,
  createDynamicBannerLayer,
  createTextTitleLayer,
  decodeSubtitleBufferAuto,
  drawDynamicBannerOnCanvas,
  drawTextLayerOnCanvas,
  parseSRTToSubtitleCues,
  splitSubtitleCueAt,
  type EffectsV2Canvas2DLike
} from '../src/shared/effects-v2';
import { buildChronologicalCandidate } from '../src/shared/montage-engine';
import type {
  Clip,
  EffectsLayer,
  EffectsVideoItem,
  LocalMediaFile,
  Project,
  Source,
  SubtitleCue
} from '../src/shared/types';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function hasLoneSurrogate(s: string): boolean {
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = s.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i += 1;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function makeMockCanvasCtx() {
  const drawnTexts: string[] = [];
  const ctx = {
    font: '',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineJoin: 'round',
    lineCap: 'round',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    shadowColor: '',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    save: () => {},
    restore: () => {},
    translate: () => {},
    rotate: () => {},
    scale: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    arc: () => {},
    arcTo: () => {},
    quadraticCurveTo: () => {},
    roundRect: () => {},
    rect: () => {},
    clip: () => {},
    fill: () => {},
    stroke: () => {},
    fillRect: () => {},
    strokeRect: () => {},
    clearRect: () => {},
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    measureText: (t: string) => ({ width: Array.from(t).length * 14 }),
    fillText: (t: string) => {
      drawnTexts.push(t);
    },
    strokeText: () => {}
  };
  return { ctx: ctx as unknown as EffectsV2Canvas2DLike, drawnTexts };
}

describe('Wave 4: Data Boundaries, Encoding, AI Billing & State Machine', () => {
  it('[BUG-002/025] O(N) export naming prevents ReDoS, preserves Emoji surrogates & caps UTF-8 bytes', () => {
    const evil = '_'.repeat(50_000) + '-'.repeat(50_000) + '短剧测试' + '_'.repeat(20_000);
    const t0 = performance.now();
    const cleaned = sanitizeNameSegment(evil, 40, '默认');
    const stripped = stripExportDecorations(evil);
    const inferred = inferDramaNameFromPaths({
      videoPaths: [`/tmp/${'a'.repeat(5000)}_EP01.mp4`]
    });
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(100);
    expect(cleaned).toBe('短剧测试');
    expect(stripped).toBe('短剧测试');
    expect(inferred).toBeTruthy();

    // Emoji surrogate integrity + Linux 255-byte safety
    const emojis = '🔥🎉👨‍👩‍👧‍👦💰'.repeat(80);
    const safeEmoji = sanitizeNameSegment(emojis, 60, '默认');
    expect(hasLoneSurrogate(safeEmoji)).toBe(false);
    expect(Buffer.byteLength(safeEmoji, 'utf8')).toBeLessThanOrEqual(220);

    const longCjk = '霸总逆袭豪门千金打脸名场面'.repeat(30);
    const stem = buildMontageExportStem({
      projectName: longCjk,
      clips: [],
      sources: [],
      candidateTitle: longCjk,
      cutStyle: '顺剪',
      durationSeconds: 30,
      includeProjectName: true
    });
    expect(hasLoneSurrogate(stem)).toBe(false);
    expect(Buffer.byteLength(`${stem}.mp4`, 'utf8')).toBeLessThanOrEqual(240);
  });

  it('[BUG-003] 100k text wrapping & banner draw finish fast without lone surrogates', () => {
    const layer = createTextTitleLayer({
      existingLayers: [],
      text: '爆款短剧🔥👨‍👩‍👧‍👦'.repeat(12_000)
    });
    const { ctx, drawnTexts } = makeMockCanvasCtx();

    const t0 = performance.now();
    drawTextLayerOnCanvas(ctx, 1080, 1920, layer);
    const banner = createDynamicBannerLayer({
      existingLayers: [],
      amountText: '+$999,999,999,999,999.99💰'.repeat(500),
      appName: '银行到账通知🔥'.repeat(500)
    });
    drawDynamicBannerOnCanvas(ctx, 1080, 1920, banner);
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(250);
    expect(drawnTexts.length).toBeGreaterThan(0);
    for (const dt of drawnTexts) {
      expect(hasLoneSurrogate(dt)).toBe(false);
    }

    // splitSubtitleCueAt keeps complex ZWJ emoji intact
    const cue: SubtitleCue = {
      id: 'c1',
      start: 0,
      end: 4,
      text: '🔥👨‍👩‍👧‍👦🎉🚀',
      enabled: true,
      coverOriginal: false
    };
    const splitRes = splitSubtitleCueAt(cue, 2);
    expect(splitRes.didSplit).toBe(true);
    expect(splitRes.left).toBeDefined();
    expect(splitRes.right).toBeDefined();
    expect(hasLoneSurrogate(splitRes.left!.text)).toBe(false);
    expect(hasLoneSurrogate(splitRes.right!.text)).toBe(false);
    expect(splitRes.left!.text + splitRes.right!.text).toBe(cue.text);
  });

  it('[BUG-009/010] switching media library root adopts target tags; trashing prunes verifiedAssets/assetTags', async () => {
    const storageRoot = makeTempDir('dc-w4-store-');
    const rootA = makeTempDir('dc-w4-libA-');
    const rootB = makeTempDir('dc-w4-libB-');
    try {
      fs.mkdirSync(path.join(rootB, '特效素材', '金币'), { recursive: true });
      fs.writeFileSync(
        path.join(rootB, '特效素材', '金币', 'coin.png'),
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
      );
      const bMeta = {
        version: 1,
        tags: [],
        assetTags: { '金币/coin.png': ['来自目录B'] },
        verifiedAssets: { '金币/coin.png': true }
      };
      fs.writeFileSync(path.join(rootB, '.dramacut-tags.json'), JSON.stringify(bMeta, null, 2));

      const ctrl = new StudioController({ storageRoot });
      try {
        const baseDisp = ctrl.getSnapshot().displaySettings;
        ctrl.updateDisplaySettings({ ...baseDisp, mediaLibraryFolderPath: rootA });
        ctrl.setEffectsPoolAssetTags('旧分类/old.mp4', ['来自目录A']);
        ctrl.toggleEffectsPoolAssetVerified('旧分类/old.mp4');

        // Switch root to B — must adopt B's tags and NEVER overwrite B's file with A's tags!
        ctrl.updateDisplaySettings({ ...baseDisp, mediaLibraryFolderPath: rootB });
        const afterSwitch = ctrl.getSnapshot().library.effectsPoolMeta;
        expect(afterSwitch.assetTags['金币/coin.png']).toEqual(['来自目录B']);
        expect(afterSwitch.assetTags['旧分类/old.mp4']).toBeUndefined();
        const bDisk = JSON.parse(fs.readFileSync(path.join(rootB, '.dramacut-tags.json'), 'utf8'));
        expect(bDisk.assetTags['金币/coin.png']).toEqual(['来自目录B']);
        expect(bDisk.assetTags['旧分类/old.mp4']).toBeUndefined();

        // Trashing file must prune assetTags and verifiedAssets
        const coinPath = path.join(rootB, '特效素材', '金币', 'coin.png');
        await ctrl.trashMediaLibraryFiles([coinPath]);
        const afterTrash = ctrl.getSnapshot().library.effectsPoolMeta;
        expect(afterTrash.assetTags['金币/coin.png']).toBeUndefined();
        expect(afterTrash.verifiedAssets['金币/coin.png']).toBeUndefined();
      } finally {
        ctrl.dispose();
      }
    } finally {
      fs.rmSync(storageRoot, { recursive: true, force: true });
      fs.rmSync(rootA, { recursive: true, force: true });
      fs.rmSync(rootB, { recursive: true, force: true });
    }
  });

  it('[BUG-011] auto-decodes UTF-8 BOM, UTF-16LE/BE BOM, GBK & parses blank-line-missing SRT', () => {
    const srtSample =
      '1\n00:00:01,000 --> 00:00:02,500\n你好世界\n2\n00:00:03,000 --> 00:00:04,500\n第二句台词\n';

    const utf8Bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(srtSample, 'utf8')]);
    const cuesUtf8 = parseSRTToSubtitleCues(decodeSubtitleBufferAuto(utf8Bom));
    expect(cuesUtf8.length).toBe(2);
    expect(cuesUtf8[0].text).toBe('你好世界');
    expect(cuesUtf8[1].text).toBe('第二句台词');

    const utf16Le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(srtSample, 'utf16le')]);
    const cues16Le = parseSRTToSubtitleCues(decodeSubtitleBufferAuto(utf16Le));
    expect(cues16Le.length).toBe(2);
    expect(cues16Le[0].text).toBe('你好世界');

    const leBody = Buffer.from(srtSample, 'utf16le');
    const beBody = Buffer.alloc(leBody.length);
    for (let i = 0; i + 1 < leBody.length; i += 2) {
      beBody[i] = leBody[i + 1];
      beBody[i + 1] = leBody[i];
    }
    const utf16Be = Buffer.concat([Buffer.from([0xfe, 0xff]), beBody]);
    const cues16Be = parseSRTToSubtitleCues(decodeSubtitleBufferAuto(utf16Be));
    expect(cues16Be.length).toBe(2);
    expect(cues16Be[1].text).toBe('第二句台词');

    // GBK bytes for "你好" = C4 E3 BA C3
    const gbkBuf = Buffer.concat([
      Buffer.from('1\n00:00:00,500 --> 00:00:01,500\n', 'ascii'),
      Buffer.from([0xc4, 0xe3, 0xba, 0xc3]),
      Buffer.from('\n', 'ascii')
    ]);
    const cuesGbk = parseSRTToSubtitleCues(decodeSubtitleBufferAuto(gbkBuf));
    expect(cuesGbk.length).toBe(1);
    expect(cuesGbk[0].text).toBe('你好');
  });

  it('[BUG-012] rejects 0-byte and spoofed .ttf / .png files in font & media library ingestion', () => {
    const libRoot = makeTempDir('dc-w4-media-');
    const srcDir = makeTempDir('dc-w4-src-');
    try {
      const zeroFont = path.join(srcDir, 'empty.ttf');
      const fakeFont = path.join(srcDir, 'fake.ttf');
      const zeroPng = path.join(srcDir, 'empty.png');
      const fakePng = path.join(srcDir, 'fake.png');
      const realPng = path.join(srcDir, 'real.png');

      fs.writeFileSync(zeroFont, Buffer.alloc(0));
      fs.writeFileSync(fakeFont, Buffer.from('not a real font file at all!'));
      fs.writeFileSync(zeroPng, Buffer.alloc(0));
      fs.writeFileSync(fakePng, Buffer.from('hello world fake png'));
      fs.writeFileSync(
        realPng,
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
      );

      const fontRes = importFontsToLibrary([zeroFont, fakeFont], libRoot);
      expect(fontRes.importedCount).toBe(0);
      expect(fontRes.unsupportedFiles.length).toBe(2);

      const mediaRes = ingestExternalPaths({
        rootPath: libRoot,
        section: 'effects',
        targetRelPath: '',
        sourcePaths: [zeroPng, fakePng, realPng]
      });
      expect(mediaRes.importedCount).toBe(1);
      expect(mediaRes.skippedCount).toBe(2);
    } finally {
      fs.rmSync(libRoot, { recursive: true, force: true });
      fs.rmSync(srcDir, { recursive: true, force: true });
    }
  });

  it('[BUG-013/026/027/039] numeric/string sanitization, keyframe coalescing & 0-template-layer guard', () => {
    const storageRoot = makeTempDir('dc-w4-ctrl-');
    const ctrl = new StudioController({ storageRoot });
    try {
      ctrl.createProject('剧名'.repeat(200));
      const snap0 = ctrl.getSnapshot();
      const proj = snap0.library.projects[snap0.library.current];
      expect(proj.name.length).toBeLessThanOrEqual(120);

      ctrl.updateProject({ budget: Number.NaN, target: Number.POSITIVE_INFINITY });
      const projAfter = ctrl.getSnapshot().library.projects[ctrl.getSnapshot().library.current];
      expect(Number.isFinite(projAfter.budget)).toBe(true);
      expect(projAfter.budget).toBeGreaterThanOrEqual(0.5);
      expect(Number.isFinite(projAfter.target)).toBe(true);

      const slotCountBefore = projAfter.stitch.slots.length;
      ctrl.addStitchSlot('   ');
      expect(
        ctrl.getSnapshot().library.projects[ctrl.getSnapshot().library.current].stitch.slots.length
      ).toBe(slotCountBefore);
      ctrl.addStitchSlot('槽'.repeat(200));
      const addedSlot =
        ctrl.getSnapshot().library.projects[ctrl.getSnapshot().library.current].stitch.slots.at(-1)!;
      expect(addedSlot.name.length).toBeLessThanOrEqual(60);

      ctrl.updateStitchSettings({ randomCount: Number.NaN });
      expect(
        Number.isFinite(
          ctrl.getSnapshot().library.projects[ctrl.getSnapshot().library.current].stitch.randomCount
        )
      ).toBe(true);

      ctrl.addEffectsBuiltinLayer('text');
      const internalLib = (ctrl as unknown as { library: typeof snap0.library }).library;
      const liveProj = internalLib.projects[internalLib.current];
      const layer = liveProj.effects.layers[0];

      ctrl.updateEffectsLayer(layer.id, {
        opacity: Number.NaN,
        x: Number.POSITIVE_INFINITY,
        scale: -5,
        duration: 999999
      });
      expect(layer.opacity).toBeGreaterThanOrEqual(0);
      expect(layer.opacity).toBeLessThanOrEqual(1);
      expect(Number.isFinite(layer.x)).toBe(true);
      expect(layer.scale).toBeGreaterThan(0);
      expect(layer.duration).toBeLessThanOrEqual(86400);

      // Keyframe slider drag coalesces into 1 step and dragging back pops ghost step
      const undoMap = (
        ctrl as unknown as { effectsUndoStacks: Map<string, unknown[]> }
      ).effectsUndoStacks;
      const origScale = layer.scale;
      const origKf = {
        id: 'kf-1',
        time: 0.5,
        x: layer.x,
        y: layer.y,
        width: layer.width,
        height: layer.height,
        scale: origScale,
        opacity: layer.opacity
      };
      // Seed initial keyframe before drag starts
      ctrl.updateEffectsLayer(layer.id, { keyframes: [origKf] });
      const beforeDragLen = undoMap.get(liveProj.id)?.length ?? 0;
      for (let i = 1; i <= 12; i += 1) {
        ctrl.updateEffectsLayer(layer.id, {
          scale: origScale + i * 0.02,
          keyframes: [{ ...origKf, scale: origScale + i * 0.02 }]
        });
      }
      expect(undoMap.get(liveProj.id)?.length).toBe(beforeDragLen + 1);
      // Drag back to exact pre-drag state -> ghost undo step popped
      ctrl.updateEffectsLayer(layer.id, { scale: origScale, keyframes: [origKf] });
      expect(undoMap.get(liveProj.id)?.length).toBe(beforeDragLen);

      // Save template rejects 0 template-scoped layers
      layer.scope = 'videoOnly';
      ctrl.saveEffectsMultiLayerTemplate('空模板测试');
      expect(ctrl.getSnapshot().library.sharedEffectsTemplates.length).toBe(0);
      expect(ctrl.getSnapshot().issue).toContain('模板层');
    } finally {
      ctrl.dispose();
      fs.rmSync(storageRoot, { recursive: true, force: true });
    }
  });

  it('[BUG-018/019] 0-source cost ledger, non-idempotent POST 502 no-retry & TruncatedUsageError', async () => {
    let postCalls = 0;
    const svc = new AIService(async () => {
      postCalls += 1;
      return new Response('<html>502 Bad Gateway</html>', {
        status: 502,
        headers: { 'content-type': 'text/html' }
      });
    });
    await expect(
      svc.send('https://api.example.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}'
      })
    ).rejects.toThrow();
    expect(postCalls).toBe(1);

    const truncErr = new TruncatedUsageError('output truncated', {
      cost: 0.042,
      inputTokens: 1200,
      outputTokens: 800
    });
    expect(truncErr.cost).toBe(0.042);
    expect(truncErr.inputTokens).toBe(1200);
    expect(truncErr.outputTokens).toBe(800);

    const storageRoot = makeTempDir('dc-w4-bill-');
    const ctrl = new StudioController({ storageRoot });
    try {
      const internal = ctrl as unknown as {
        library: {
          projects: Array<{
            id: string;
            sources: Source[];
            extraAiCost?: number;
            extraVoiceCost?: number;
          }>;
          current: number;
        };
        recordProjectCost: (
          p: unknown,
          delta: { aiCost?: number; voiceCost?: number; inputTokens?: number; outputTokens?: number }
        ) => void;
        getProjectSpentUSD: (p: unknown) => number;
      };
      const proj = internal.library.projects[internal.library.current];
      expect(proj.sources.length).toBe(0);
      internal.recordProjectCost(proj, { aiCost: 0.123 });
      internal.recordProjectCost(proj, { voiceCost: 0.045 });
      expect(internal.getProjectSpentUSD(proj)).toBeCloseTo(0.168, 5);
      expect(proj.extraAiCost).toBeCloseTo(0.123, 5);
      expect(proj.extraVoiceCost).toBeCloseTo(0.045, 5);
    } finally {
      ctrl.dispose();
      fs.rmSync(storageRoot, { recursive: true, force: true });
    }
  });

  it('[BUG-029/032/037] chronological seed rotation, straddling ripple keyframes & PersistenceManager dirty check', () => {
    const storageRoot = makeTempDir('dc-w4-montage-');
    const ctrl = new StudioController({ storageRoot });
    try {
      const snap = ctrl.getSnapshot();
      const baseProj: Project = structuredClone(snap.library.projects[0]);
      baseProj.target = 28;
      const mkClip = (idx: number, start: number, end: number, score: number): Clip => ({
        id: `clip-${idx}`,
        source: 's1',
        pick: {
          start,
          end,
          score,
          kind: '冲突',
          role: idx === 0 ? 'hook' : idx === 4 ? 'cliffhanger' : 'conflict',
          reason: `h${idx}`
        }
      });
      const src: Source = {
        id: 's1',
        path: '/tmp/ep1.mp4',
        hash: 'h1',
        duration: 90,
        width: 1080,
        height: 1920,
        episode: 1,
        tracks: [],
        audio: 0,
        forcedLanguage: '',
        segments: [],
        languages: [],
        through: 90,
        highlights: [
          mkClip(0, 2, 12, 9),
          mkClip(1, 18, 30, 8.5),
          mkClip(2, 35, 48, 8.2),
          mkClip(3, 55, 70, 8.8),
          mkClip(4, 72, 86, 8.4)
        ],
        reviewed: [],
        visualThrough: 90,
        voiceCost: 0,
        aiCost: 0,
        inputTokens: 0,
        outputTokens: 0,
        analysisRevision: 1,
        displaySuffix: ''
      };
      baseProj.sources = [src];
      const c0 = buildChronologicalCandidate(baseProj, [src], 'EP01', 0);
      const c1 = buildChronologicalCandidate(baseProj, [src], 'EP01', 1);
      const c2 = buildChronologicalCandidate(baseProj, [src], 'EP01', 2);
      const sigs = new Set(
        [c0, c1, c2]
          .filter(Boolean)
          .map((c) => c!.clips.map((cl) => `${cl.pick.start}-${cl.pick.end}`).join(','))
      );
      expect(sigs.size).toBeGreaterThan(1);
    } finally {
      ctrl.dispose();
      fs.rmSync(storageRoot, { recursive: true, force: true });
    }

    // BUG-032: straddling layer duration and keyframe remap after ripple delete [3s, 6s]
    const item: EffectsVideoItem = {
      id: 'v1',
      name: 'demo.mp4',
      path: '/tmp/demo.mp4',
      width: 1080,
      height: 1920,
      duration: 10,
      audioTrack: 1,
      sourceBadge: '本地',
      selectedForBatch: true,
      segments: [
        { id: 'seg1', start: 0, end: 3, playbackRate: 1, muted: false },
        { id: 'seg2', start: 6, end: 10, playbackRate: 1, muted: false }
      ],
      subtitleCues: [
        { id: 'q1', start: 7.5, end: 9.0, text: '后段字幕', enabled: true, coverOriginal: false }
      ],
      markers: [{ id: 'm1', time: 8.0, label: '高光', color: '#FF0000' }]
    };
    const straddleLayer: EffectsLayer = {
      ...createTextTitleLayer({ existingLayers: [], startTime: 0, duration: 10 }),
      timingMode: 'fromStart',
      startOffset: 0,
      duration: 10,
      keyframes: [
        { id: 'kf-a', time: 8.0, x: 0.5, y: 0.5, width: 0.5, height: 0.2, scale: 1, opacity: 1 }
      ]
    };
    applyMainTrackRippleSync({
      item,
      layers: [straddleLayer],
      totalVideoCount: 1,
      pivotTime: 3.0,
      deltaSeconds: -3.0,
      deletedWindow: { start: 3.0, end: 6.0 },
      beforeVideo: { duration: 10, segments: null, slotSpans: null }
    });
    expect(straddleLayer.duration).toBeCloseTo(7.0, 2);
    expect(straddleLayer.keyframes![0].time).toBeCloseTo(5.0, 2);
    expect(item.subtitleCues![0].start).toBeCloseTo(4.5, 2);
    expect(item.markers![0].time).toBeCloseTo(5.0, 2);

    // BUG-037: LibraryPersistenceScheduler flushSync(false) detects unscheduled in-memory edits
    const pmDir = makeTempDir('dc-w4-pm-');
    const pmCtrl = new StudioController({ storageRoot: pmDir });
    try {
      pmCtrl.createProject('初始项目');
      pmCtrl.flushSyncNow();
      const liveLib = structuredClone(pmCtrl.getSnapshot().library);
      pmCtrl.dispose();
      // Mutate library in memory WITHOUT calling pm.schedule()
      liveLib.projects[0].name = '内存已改但未调schedule';
      const pm = new LibraryPersistenceScheduler({
        storageRoot: pmDir,
        getLibrary: () => liveLib,
        isLocked: () => false
      });
      pm.flushSync(false);
      expect(pm.writeCount).toBe(1);
      const saved = JSON.parse(fs.readFileSync(path.join(pmDir, 'library.json'), 'utf8'));
      expect(saved.projects[0].name).toBe('内存已改但未调schedule');
      pm.dispose();
    } finally {
      fs.rmSync(pmDir, { recursive: true, force: true });
    }
  });

  it('Adversarial closure (BUG-002/013/019/023/025/026/032/038): ReDoS timing, ZWJ Emoji, enum/Infinity clamp, double-click dedup, atomic overlay undo, resetCuts reverse-map, atomic tag+verified & directMontage TruncatedUsageError', async () => {
    // 1. BUG-002/025: ReDoS timing (<50ms) + ZWJ Emoji + shared high-surrogate prefix safety
    const t0 = performance.now();
    const evilSlash = 'a/'.repeat(15000);
    joinDisplayPath(evilSlash, '///sub///');
    inferDramaNameFromPaths({
      videoPaths: [`/tmp/${'第'.repeat(12000)}集/😀alpha.mp4`, `/tmp/${'第'.repeat(12000)}集/😁beta.mp4`]
    });
    const zwjTrunc = sanitizeNameSegment('👨‍👩‍👧‍👦'.repeat(40), 12);
    expect(hasLoneSurrogate(zwjTrunc)).toBe(false);
    expect(performance.now() - t0).toBeLessThan(200);

    // 2. BUG-013/023/026/032/038: StudioController state-machine closure
    const dir = makeTempDir('dc-w4-adv-');
    const ctrl = new StudioController({ storageRoot: dir });
    try {
      // BUG-013: updateStitchSettings clamps Infinity & rejects invalid enums
      ctrl.updateStitchSettings({
        randomCount: Number.POSITIVE_INFINITY,
        aspectFit: 'INVALID_FIT' as unknown as '居中黑边',
        resolution: 'INVALID_RES' as unknown as '720×1280 标准竖屏'
      });
      expect(Number.isFinite(ctrl.project.stitch.randomCount)).toBe(true);
      expect(ctrl.project.stitch.randomCount).toBeLessThanOrEqual(500);
      expect(ctrl.project.stitch.aspectFit).not.toBe('INVALID_FIT');
      expect(ctrl.project.stitch.resolution).not.toBe('INVALID_RES');

      // BUG-023: importMediaFilesToEffectsOverlay adds multiple image layers in 1 single Undo step
      const pngBytes = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        'base64'
      );
      const imgA = path.join(dir, 'ovA.png');
      const imgB = path.join(dir, 'ovB.png');
      fs.writeFileSync(imgA, pngBytes);
      fs.writeFileSync(imgB, pngBytes);
      const makeLocalImg = (p: string): LocalMediaFile => ({
        id: p,
        path: p,
        fileName: path.basename(p),
        fileExtension: 'png',
        kind: 'image',
        folderRelativePath: '',
        folderLabel: '特效',
        fileSizeBytes: pngBytes.length,
        modifiedAt: Date.now()
      });
      await ctrl.importMediaFilesToEffectsOverlay([makeLocalImg(imgA), makeLocalImg(imgB)], false);
      expect(ctrl.project.effects.layers.length).toBe(2);
      ctrl.undoEffects();
      expect(ctrl.project.effects.layers.length).toBe(0);
      expect(ctrl.project.effects.overlayItems.length).toBe(0);

      // BUG-032: resetEffectsVideoCuts reverse-maps fromStart layer startOffset back to raw coordinates
      const fakeVidA = path.join(dir, 'base.mp4');
      fs.writeFileSync(
        fakeVidA,
        Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0])
      );
      ctrl.project.effects.items.push({
        id: 'FX-RST',
        name: 'demo.mp4',
        path: fakeVidA,
        duration: 10,
        width: 1080,
        height: 1920,
        audioTrack: 0,
        sourceBadge: '本地',
        selectedForBatch: true,
        segments: [
          { id: 's1', start: 0, end: 2, playbackRate: 1, muted: false },
          { id: 's2', start: 5, end: 10, playbackRate: 1, muted: false }
        ],
        subtitleCues: [],
        markers: []
      });
      ctrl.project.effects.selectedItemID = 'FX-RST';
      ctrl.addEffectsBuiltinLayer('text', { textVariant: 'title', text: 'shifted', startTime: 3.0 });
      const shiftedLayer = ctrl.project.effects.layers[ctrl.project.effects.layers.length - 1];
      expect(shiftedLayer.startOffset).toBeCloseTo(3.0, 2);
      ctrl.resetEffectsVideoCuts('FX-RST');
      // Timeline time 3.0s on [0-2, 5-10] corresponds to raw source time 6.0s
      expect(ctrl.project.effects.layers.find((l) => l.id === shiftedLayer.id)?.startOffset).toBeCloseTo(6.0, 2);

      // BUG-026: identical double-click on enqueueEffectsV2Batch within 1.2s deduplicates
      const [, dupSnap] = await Promise.all([
        ctrl.enqueueEffectsV2Batch({ itemIDs: ['FX-RST'], batchName: 'DoubleClickTest' }),
        ctrl.enqueueEffectsV2Batch({ itemIDs: ['FX-RST'], batchName: 'DoubleClickTest' })
      ]);
      expect(dupSnap.message).toContain('请勿重复点击');
      for (const j of [...ctrl.taskQueue]) ctrl.cancelJob(j.id);

      // BUG-038: atomic updateEffectsPoolAssetMeta writes both tags & verified in one step
      const metaSnap = ctrl.updateEffectsPoolAssetMeta('effects/coin.png', {
        tags: ['金币雨', '美区'],
        verified: true
      });
      expect(metaSnap.library.effectsPoolMeta.assetTags['effects/coin.png']).toEqual(['金币雨', '美区']);
      expect(metaSnap.library.effectsPoolMeta.verifiedAssets['effects/coin.png']).toBe(true);
    } finally {
      ctrl.dispose();
      fs.rmSync(dir, { recursive: true, force: true });
    }

    // 3. BUG-019: directMontage truncated JSON response preserves billed cost via TruncatedUsageError
    const mockAi = new AIService(async () => {
      return new Response(
        JSON.stringify({
          status: 'completed',
          output: [{ content: [{ type: 'output_text', text: '{"plans":[{"title":"half-cut' }] }],
          usage: { input_tokens: 1500, output_tokens: 900 }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    const runner = new AnalysisRunner({ service: mockAi });
    const dummyLib = createDefaultLibrary();
    const dummyProj = dummyLib.projects[0];
    dummyProj.target = 30;
    dummyProj.focusStyle = '均衡综合';
    const dummySrc: Source = {
      id: 'S-BILL',
      path: '/tmp/s.mp4',
      hash: 'h',
      duration: 60,
      width: 1080,
      height: 1920,
      episode: 1,
      tracks: [],
      audio: 0,
      forcedLanguage: '',
      segments: [{ start: 0, end: 5, text: 'hello world', translations: {} }],
      languages: ['en'],
      through: 60,
      highlights: [
        {
          id: 'H1',
          source: 'S-BILL',
          pick: { start: 0, end: 5, kind: '钩子', reason: 'r', score: 90, role: 'hook' }
        },
        {
          id: 'H2',
          source: 'S-BILL',
          pick: { start: 10, end: 18, kind: '高潮', reason: 'r2', score: 92, role: 'climax' }
        }
      ],
      reviewed: [],
      visualThrough: 60,
      voiceCost: 0,
      aiCost: 0,
      inputTokens: 0,
      outputTokens: 0,
      analysisRevision: 1,
      displaySuffix: ''
    };
    dummyProj.sources = [dummySrc];
    let caughtErr: unknown = null;
    try {
      await runner.directMontage({
        project: dummyProj,
        gptKey: 'sk-test-key',
        openAIVision: { baseURL: 'https://api.openai.com/v1', model: 'gpt-5.4-mini' },
        allow: async () => undefined
      });
    } catch (err) {
      caughtErr = err;
    }
    expect(caughtErr).toBeInstanceOf(TruncatedUsageError);
    const te = caughtErr as TruncatedUsageError;
    expect(te.inputTokens).toBe(1500);
    expect(te.outputTokens).toBe(900);
    expect(te.cost).toBeGreaterThan(0);
  });
});
