import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { computeFastHash } from '../src/main/disk-and-secrets';
import { exportEffectsV2MultiLayer } from '../src/main/effects-v2-export';
import { inspectVideo, renderStitchBatch, renderTimeline, runFFmpeg } from '../src/main/media-engine';
import { StudioController } from '../src/main/studio-controller';
import { buildLayerFFmpegMotionSpec } from '../src/shared/effects-v2';
import { computeSafeExportNameBudget } from '../src/shared/export-naming';
import { resolveStitchItemSlices } from '../src/shared/stitch-combiner';
import { resolveSmartEnd, resolveSmartStart } from '../src/shared/trim-utils';
import type { Clip, EffectsLayer, EffectsVideoItem, Source, StitchItem } from '../src/shared/types';

let tmpRoot = '';
let clip44k = '';
let shortClip02s = '';
let clip3s = '';

beforeAll(async () => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dramacut-wave2-reg-'));
  clip44k = path.join(tmpRoot, 'clip_44k.mp4');
  shortClip02s = path.join(tmpRoot, 'clip_02s.mp4');
  clip3s = path.join(tmpRoot, 'clip_3s.mp4');

  await runFFmpeg([
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=0x0f172a:s=360x640:r=30:d=2.0',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=44100:duration=2.0',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-ar',
    '44100',
    clip44k
  ]);

  await runFFmpeg([
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=0x1e3a8a:s=360x640:r=30:d=0.22',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=520:duration=0.22',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    shortClip02s
  ]);

  await runFFmpeg([
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=0x14532d:s=360x640:r=30:d=3.0',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=330:duration=3.0',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    clip3s
  ]);
}, 45_000);

afterAll(() => {
  if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe('Wave 2 Regression Suite: Render Engine, Dedup & Cross-Platform (BUG-016..080)', () => {
  it('BUG-016: concurrent double importStitchComboToEffects coalesces into 1 render & 1 export record', async () => {
    const storageRoot = path.join(tmpRoot, 'b16-storage');
    const exportDir = path.join(tmpRoot, 'b16-exports');
    const ctrl = new StudioController({ storageRoot });
    try {
      ctrl.updateDisplaySettings({ ...ctrl.displaySettings, exportFolderPath: exportDir });
      const slot0 = ctrl.project.stitch.slots[0];
      await ctrl.importPathsToStitchSlot([clip44k], slot0.id);
      // Keep only 1 slot so 1 combination is generated
      for (let i = ctrl.project.stitch.slots.length - 1; i >= 1; i--) {
        ctrl.removeStitchSlot(ctrl.project.stitch.slots[i].id);
      }
      ctrl.regenerateStitchCombinations();
      const combo = ctrl.project.stitch.combinations[0];
      expect(combo).toBeDefined();

      const [snapA, snapB] = await Promise.all([
        ctrl.importStitchComboToEffects(combo.id),
        ctrl.importStitchComboToEffects(combo.id)
      ]);
      expect(snapA.issue).toBe('');
      expect(snapB.issue).toBe('');
      expect(ctrl.project.exports.length).toBe(1);
      expect(ctrl.project.effects.items.length).toBe(1);
    } finally {
      ctrl.dispose();
    }
  }, 30_000);

  it('BUG-020: handles ultra-short 0.2s video trim/export and cross-seam 0.10s montage-linked stitch cut', async () => {
    // 1. Ultra-short video stays clamped inside its actual 0.20s duration
    const sRes = resolveSmartStart(0, 0, 0.2, 0.2);
    const eRes = resolveSmartEnd(0.2, sRes.start, sRes.end, 0.2);
    expect(sRes.end).toBeLessThanOrEqual(0.2);
    expect(eRes.end).toBeLessThanOrEqual(0.2);

    const probedShort = await inspectVideo(shortClip02s);
    const srcShort: Source = {
      id: 'SRC-SHORT',
      path: shortClip02s,
      hash: computeFastHash(shortClip02s),
      duration: probedShort.duration,
      width: probedShort.width,
      height: probedShort.height,
      tracks: probedShort.tracks,
      audio: probedShort.audio,
      episode: 1,
      forcedLanguage: '',
      segments: [],
      languages: [],
      through: 0,
      proposed: null,
      visualThrough: 0,
      reviewed: [],
      highlights: null,
      error: null,
      voiceCost: 0,
      bailianTask: null,
      aiCost: 0,
      inputTokens: 0,
      outputTokens: 0,
      analysisRevision: 0,
      displaySuffix: ''
    };
    const clipShort: Clip = {
      id: 'CLIP-SHORT',
      source: srcShort.id,
      audio: srcShort.audio,
      pick: { start: 0, end: probedShort.duration, kind: '高光', reason: '短片', score: 90, role: 'hook' }
    };
    const outShort = path.join(tmpRoot, 'b20-short.mp4');
    await renderTimeline({
      clips: [clipShort],
      sources: [srcShort],
      destination: outShort,
      resolution: '720×1280 标准竖屏'
    });
    expect(fs.existsSync(outShort)).toBe(true);

    // 2. Cross-seam [2.95, 3.05] on two 3.0s montage clips resolves both 0.05s halves without throwing
    const montageItem: StitchItem = {
      id: 'ST-CROSS',
      name: '两段混剪',
      sourceBadge: '混剪台直连',
      payload: {
        kind: 'montage',
        clips: [
          {
            id: 'C1',
            source: 'S1',
            audio: 0,
            pick: { start: 0, end: 3, kind: 'k', reason: 'r', score: 80, role: 'hook' }
          },
          {
            id: 'C2',
            source: 'S1',
            audio: 0,
            pick: { start: 0, end: 3, kind: 'k', reason: 'r', score: 80, role: 'climax' }
          }
        ],
        sourceRefs: [
          { id: 'S1', path: clip3s, hash: '', duration: 3, width: 360, height: 640, episode: 1 }
        ],
        candidateTitle: '两段混剪'
      },
      trimStart: 2.95,
      trimEnd: 3.05,
      muted: false,
      enabled: true
    };
    const slices = resolveStitchItemSlices(montageItem, [], () => true);
    expect(slices.length).toBe(2);
    expect(slices[0].duration).toBeCloseTo(0.05, 2);
    expect(slices[1].duration).toBeCloseTo(0.05, 2);
  }, 30_000);

  it('BUG-021: clamps extreme keyframe scale ratios, emits dynamic opacity/width/height expressions, and exports POSIX backslash overlay paths', async () => {
    const motion = buildLayerFFmpegMotionSpec(
      {
        x: 50,
        y: 50,
        width: 20,
        height: 20,
        scale: 0.25,
        opacity: 1,
        enterAnim: 'none',
        exitAnim: 'none',
        animDuration: 0.35,
        keyframes: [
          { id: 'k1', time: 0, x: 50, y: 50, width: 20, height: 20, scale: 0.25, opacity: 1 },
          { id: 'k2', time: 1, x: 50, y: 50, width: 80, height: 80, scale: 2.5, opacity: 0.2 }
        ]
      },
      { start: 0, end: 1, duration: 1 },
      720,
      1280
    );
    expect(motion.needsDynamicScale).toBe(true);
    expect(motion.needsDynamicOpacity).toBe(true);
    // Clamped to <= 3.5 instead of 10.0x OOM explosion
    expect(motion.scaleRatioExpr).toContain('3.50');
    expect(motion.scaleRatioExpr).not.toContain('10.00');
    expect(motion.opacityRatioExpr).toContain('T');

    if (process.platform !== 'win32') {
      const backslashOverlay = path.join(tmpRoot, 'fx\\spark.mp4');
      fs.copyFileSync(clip44k, backslashOverlay);
      const item: EffectsVideoItem = {
        id: 'V-BS',
        path: clip44k,
        name: 'base',
        duration: 2.0,
        width: 360,
        height: 640,
        audioTrack: 0,
        sourceBadge: '本地',
        selectedForBatch: true,
        customEvents: null,
        subtitleCues: []
      };
      const ovLayer: EffectsLayer = {
        id: 'L-BS',
        name: 'spark',
        kind: 'media',
        visible: true,
        locked: false,
        zIndex: 1,
        scope: 'template',
        slotBinding: '',
        anchor: 'center',
        x: 50,
        y: 50,
        width: 50,
        height: 50,
        scale: 1,
        opacity: 0.8,
        timingMode: 'fromStart',
        startOffset: 0,
        duration: 1.5,
        playbackMode: '循环铺满（跟随高光）',
        mediaPath: backslashOverlay,
        mediaKind: 'video',
        mediaDuration: 2.0,
        mediaTrimStart: 0.2,
        mediaTrimEnd: 1.0
      };
      const outBs = path.join(tmpRoot, 'b21-backslash-out.mp4');
      await exportEffectsV2MultiLayer({
        videoItem: item,
        layers: [ovLayer],
        originalVolume: 1,
        smartDucking: false,
        duckingFloorRatio: 0.68,
        resolution: '720×1280 标准竖屏',
        aspectFit: '模糊填充',
        destination: outBs
      });
      expect(fs.existsSync(outBs)).toBe(true);
    }
  }, 30_000);

  it('BUG-024: 44.1kHz Stitch medium dedup stays reliably within (1.88s, 2.14s) across 6 consecutive runs', async () => {
    for (let i = 0; i < 6; i++) {
      const outPath = path.join(tmpRoot, `b24_run_${i}.mp4`);
      await renderStitchBatch({
        tasks: [
          {
            destination: outPath,
            slices: [
              {
                path: clip44k,
                start: 0,
                duration: 2.0,
                width: 360,
                height: 640,
                muted: false,
                audioTrack: 0
              }
            ]
          }
        ],
        resolution: '720×1280 标准竖屏',
        aspectFit: '居中黑边',
        normalizeAudio: false,
        dedupProfile: 'medium',
        dedupForceReencode: true
      });
      const probed = await inspectVideo(outPath);
      expect(probed.duration).toBeGreaterThan(1.88);
      expect(probed.duration).toBeLessThan(2.14);
    }
  }, 60_000);

  it('BUG-076 & BUG-068/070/071/072/080: enforces Windows MAX_PATH budget & cross-platform runtime/packaging invariants', () => {
    // BUG-076: long Windows parent folder shrinks stem budget to keep full path < 250 chars
    const longWinDir =
      'C:\\Users\\Administrator\\Documents\\ShortDramaWorkspace\\Videos\\幕剪成品\\' +
      '超长短剧项目名称测试测试测试测试测试测试测试测试测试\\03_拼接投放\\' +
      '超长批次文件夹名称_三段口播标准版_100条_20261130_120000_美区投放组';
    const budget = computeSafeExportNameBudget(longWinDir, 12, 96, 'win32');
    expect(budget).toBeLessThan(96);
    expect(longWinDir.length + 1 + budget + 12).toBeLessThanOrEqual(260);

    // Static invariants on cross-platform hardening
    const mediaEngineSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/main/media-engine.ts'),
      'utf8'
    );
    expect(mediaEngineSrc).toContain('color=c=black:s=320x240:r=30');
    expect(mediaEngineSrc).toContain('LD_LIBRARY_PATH');

    const indexSrc = fs.readFileSync(path.resolve(__dirname, '../src/main/index.ts'), 'utf8');
    expect(indexSrc).toContain('backgroundThrottling: false');
    expect(indexSrc).toContain("powerSaveBlocker.start('prevent-app-suspension')");
    expect(indexSrc).toContain("label: '重新加载界面'");

    const builderYml = fs.readFileSync(
      path.resolve(__dirname, '../electron-builder.yml'),
      'utf8'
    );
    expect(builderYml).toContain('afterPack: scripts/after-pack-common.cjs');

    const pkgJson = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8')
    );
    expect(pkgJson.devDependencies.resedit).toBeTruthy();

    // BUG-072: package-lock.json root devDependencies is synced with package.json
    const pkgLock = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../package-lock.json'), 'utf8')
    );
    expect(pkgLock.packages?.['']?.devDependencies?.resedit).toBe(pkgJson.devDependencies.resedit);

    // BUG-071: electron-builder.yml disables auto identity & after-pack-common avoids broken --deep --identifier
    expect(builderYml).toContain('identity: null');
    const afterPackSrc = fs.readFileSync(
      path.resolve(__dirname, '../scripts/after-pack-common.cjs'),
      'utf8'
    );
    expect(afterPackSrc).not.toContain("'--deep'");
    expect(afterPackSrc).not.toContain("'--identifier'");
    const afterPackMod = require(path.resolve(__dirname, '../scripts/after-pack-common.cjs'));
    expect(typeof afterPackMod).toBe('function');
  });

  it('Adversarial closure (BUG-016/020/021): real FFmpeg dynamic scale+opacity normal/screen export, dual 0.05s stitch render, and importStitchComboToEffects offline cleanup', async () => {
    // 1. BUG-021 REAL FFmpeg regression: dynamic scale (0.3 -> 3.5x) + dynamic opacity (1.0 -> 0.2) in BOTH normal & screen blend modes must NOT SIGSEGV
    const item: EffectsVideoItem = {
      id: 'V-DYN',
      path: clip44k,
      name: 'base',
      duration: 2.0,
      width: 360,
      height: 640,
      audioTrack: 0,
      sourceBadge: '本地',
      selectedForBatch: true,
      customEvents: null,
      subtitleCues: []
    };
    const makeDynLayer = (blendMode: '透明通道直叠' | '黑底去黑（滤色）'): EffectsLayer => ({
      id: `L-DYN-${blendMode === '黑底去黑（滤色）' ? 'screen' : 'normal'}`,
      name: `dyn_${blendMode === '黑底去黑（滤色）' ? 'screen' : 'normal'}`,
      kind: 'media',
      visible: true,
      locked: false,
      zIndex: 1,
      scope: 'template',
      slotBinding: '',
      anchor: 'center',
      x: 50,
      y: 50,
      width: 28,
      height: 28,
      scale: 0.3,
      opacity: 1,
      blendMode,
      timingMode: 'fromStart',
      startOffset: 0,
      duration: 1.4,
      playbackMode: '单次播放（播完消失）',
      mediaPath: clip44k,
      mediaKind: 'video',
      mediaDuration: 2.0,
      keyframes: [
        { id: 'k1', time: 0, x: 50, y: 50, width: 28, height: 28, scale: 0.3, opacity: 1.0 },
        { id: 'k2', time: 1.2, x: 50, y: 50, width: 28, height: 28, scale: 3.5, opacity: 0.2 }
      ]
    });

    for (const [tag, mode] of [
      ['normal', '透明通道直叠'],
      ['screen', '黑底去黑（滤色）']
    ] as const) {
      const outDyn = path.join(tmpRoot, `b21-real-dyn-${tag}.mp4`);
      await exportEffectsV2MultiLayer({
        videoItem: item,
        layers: [makeDynLayer(mode)],
        originalVolume: 1,
        smartDucking: false,
        duckingFloorRatio: 0.68,
        resolution: '720×1280 标准竖屏',
        aspectFit: '居中黑边',
        destination: outDyn
      });
      expect(fs.existsSync(outDyn)).toBe(true);
      const probed = await inspectVideo(outDyn);
      expect(probed.width).toBe(720);
      expect(probed.height).toBe(1280);
      expect(probed.duration).toBeGreaterThan(1.5);
    }

    // 2. BUG-020 REAL FFmpeg render of dual 0.05s cross-seam slices
    const crossOut = path.join(tmpRoot, 'b20-dual-005s.mp4');
    await renderStitchBatch({
      tasks: [
        {
          destination: crossOut,
          slices: [
            { path: clip3s, start: 2.95, duration: 0.05, width: 360, height: 640, muted: false, audioTrack: 0 },
            { path: clip3s, start: 0.0, duration: 0.05, width: 360, height: 640, muted: false, audioTrack: 0 }
          ]
        }
      ],
      resolution: '720×1280 标准竖屏',
      aspectFit: '居中黑边',
      normalizeAudio: false
    });
    expect(fs.existsSync(crossOut)).toBe(true);
    const crossProbe = await inspectVideo(crossOut);
    expect(crossProbe.duration).toBeGreaterThan(0.05);

    // 3. BUG-016: offline combo failure cleans up stitchToEffectsInFlight map (zero permanent lock leak)
    const b16ErrStorage = path.join(tmpRoot, 'b16-err-storage');
    const ctrl = new StudioController({ storageRoot: b16ErrStorage });
    try {
      const slot0 = ctrl.project.stitch.slots[0];
      for (let i = ctrl.project.stitch.slots.length - 1; i >= 1; i--) {
        ctrl.removeStitchSlot(ctrl.project.stitch.slots[i].id);
      }
      slot0.items.push({
        id: 'OFFLINE-ITEM',
        name: 'missing.mp4',
        sourceBadge: '本地',
        payload: {
          kind: 'videoFile',
          path: path.join(tmpRoot, 'does-not-exist-offline.mp4'),
          rawDuration: 2,
          width: 360,
          height: 640,
          audioTrack: 0
        },
        trimStart: 0,
        trimEnd: 2,
        muted: false,
        enabled: true
      });
      ctrl.regenerateStitchCombinations();
      const comboId = ctrl.project.stitch.combinations[0].id;
      await expect(ctrl.importStitchComboToEffects(comboId)).rejects.toThrow(/离线/);
      const inFlight = (
        ctrl as unknown as { stitchToEffectsInFlight: Map<string, Promise<unknown>> }
      ).stitchToEffectsInFlight;
      expect(inFlight.size).toBe(0);
    } finally {
      ctrl.dispose();
    }
  }, 60_000);
});
