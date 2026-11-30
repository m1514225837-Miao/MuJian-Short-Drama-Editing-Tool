import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Clip, LocalMediaFile, Source } from '../src/shared/types';
import {
  getEffectiveLayerForVideo,
  getEffectiveVideoDuration
} from '../src/shared/effects-v2';
import { runFFmpeg } from '../src/main/media-engine';
import { StudioController } from '../src/main/studio-controller';
import {
  createZipBuffer,
  normalizeZipEntryName,
  readZipEntries,
  readZipEntryByName
} from '../src/main/zip-archive';

async function generateTestClip(
  outPath: string,
  color: string,
  freqHz: number,
  durationSec = 3.0
): Promise<void> {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  await runFFmpeg([
    '-y',
    '-f',
    'lavfi',
    '-i',
    `color=c=${color}:s=360x640:r=30:d=${durationSec}`,
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=${freqHz}:sample_rate=48000:duration=${durationSec}`,
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '96k',
    '-shortest',
    outPath
  ]);
}

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

describe('Phase 2: CapCut/PR NLE Upgrades, Bidirectional Handoffs & Portable Team Template Bundles', () => {
  let tmpRoot = '';
  let sampleVideoA = '';
  let sampleVideoB = '';

  beforeAll(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dramacut-phase2-'));
    sampleVideoA = path.join(tmpRoot, 'clip-a.mp4');
    sampleVideoB = path.join(tmpRoot, 'clip-b.mp4');
    await generateTestClip(sampleVideoA, 'navy', 440, 6.0);
    await generateTestClip(sampleVideoB, 'darkgreen', 660, 4.0);
  }, 60_000);

  afterAll(() => {
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  });

  it('Ripple Sync shifts layers, subtitles & markers cleanly and isolates template overrides in multi-video batches', async () => {
    const storageRoot = path.join(tmpRoot, 'storage-ripple');
    const ctrl = new StudioController({ storageRoot });
    await ctrl.importPathsToEffects([sampleVideoA]);
    let snap = ctrl.getSnapshot();
    const itemA = snap.library.projects[0].effects.items[0];
    expect(itemA).toBeTruthy();

    // Add 3 layers: fromStart @ 0.5s, fromStart @ 3.5s, fullDuration
    ctrl.addEffectsBuiltinLayer('dynamicBanner', { startTime: 0.5, appName: 'EarlyBanner' });
    ctrl.addEffectsBuiltinLayer('dynamicBanner', { startTime: 3.5, appName: 'LateBanner' });
    ctrl.addEffectsBuiltinLayer('text', { textVariant: 'disclaimer', text: 'Bottom Note' });
    // Add 2 subtitle cues (one inside 0..2s, one at 3.8..5.0s) and 2 markers (1.0s and 4.2s)
    ctrl.addEffectsSubtitleCue(itemA.id, { start: 0.4, end: 1.6, text: 'Early line' });
    ctrl.addEffectsSubtitleCue(itemA.id, { start: 3.8, end: 5.0, text: 'Late line' });
    ctrl.addEffectsMarker(itemA.id, { time: 1.0, label: 'DropMe' });
    ctrl.addEffectsMarker(itemA.id, { time: 4.2, label: 'KeepAndShift' });

    // Split main video at 2.0s -> [0..2.0], [2.0..6.0]
    ctrl.splitEffectsVideoAt(itemA.id, 2.0);
    // Delete first segment (0..2.0s) WITH rippleSync = true
    snap = ctrl.deleteEffectsVideoSegment(itemA.id, 0, true);
    let eff = snap.library.projects[0].effects;
    let curA = eff.items.find((i) => i.id === itemA.id)!;

    const earlyLayer = eff.layers.find((l) => l.bannerAppName === 'EarlyBanner')!;
    const lateLayer = eff.layers.find((l) => l.bannerAppName === 'LateBanner')!;
    const fullLayer = eff.layers.find((l) => l.timingMode === 'fullDuration')!;

    // Single video: direct mutation of startOffset
    expect(earlyLayer.startOffset).toBeCloseTo(0, 1);
    expect(lateLayer.startOffset).toBeCloseTo(1.5, 1); // 3.5 - 2.0
    expect(fullLayer.timingMode).toBe('fullDuration');

    // Subtitle cue inside deleted window removed; late cue shifted -2.0s
    expect(curA.subtitleCues?.length).toBe(1);
    expect(curA.subtitleCues?.[0].text).toBe('Late line');
    expect(curA.subtitleCues?.[0].start).toBeCloseTo(1.8, 1);
    expect(curA.subtitleCues?.[0].end).toBeCloseTo(3.0, 1);

    // Marker inside deleted window removed; late marker shifted -2.0s
    expect(curA.markers?.length).toBe(1);
    expect(curA.markers?.[0].label).toBe('KeepAndShift');
    expect(curA.markers?.[0].time).toBeCloseTo(2.2, 1);

    // Undo restores everything atomically
    snap = ctrl.undoEffects();
    eff = snap.library.projects[0].effects;
    curA = eff.items.find((i) => i.id === itemA.id)!;
    expect(eff.layers.find((l) => l.bannerAppName === 'LateBanner')!.startOffset).toBeCloseTo(3.5, 1);
    expect(curA.subtitleCues?.length).toBe(2);
    expect(curA.markers?.length).toBe(2);

    // Multi-video isolation test: add Video B, then speed up Video A's seg 0 (0..2s) to 2x with rippleSync=true
    // Seg 0 shrinks from 2.0s -> 1.0s (delta = -1.0s)
    await ctrl.importPathsToEffects([sampleVideoB]);
    snap = ctrl.setEffectsVideoSegmentSpeed(itemA.id, 0, 2.0, true);
    eff = snap.library.projects[0].effects;
    curA = eff.items.find((i) => i.id === itemA.id)!;
    const curB = eff.items.find((i) => i.id !== itemA.id)!;
    const lateBase = eff.layers.find((l) => l.bannerAppName === 'LateBanner')!;

    // Base template layer stays 3.5s so Video B is untouched, while Video A gets a 2.5s override!
    expect(lateBase.startOffset).toBeCloseTo(3.5, 1);
    expect(getEffectiveLayerForVideo(lateBase, curB).startOffset).toBeCloseTo(3.5, 1);
    expect(getEffectiveLayerForVideo(lateBase, curA).startOffset).toBeCloseTo(2.5, 1);
    expect(getEffectiveVideoDuration(curA)).toBeCloseTo(5.0, 1);
    ctrl.dispose();
  });

  it('supports atomic multi-select batch updates, batch deletion, and persisted timeline markers', async () => {
    const storageRoot = path.join(tmpRoot, 'storage-multiselect');
    const ctrl = new StudioController({ storageRoot });
    await ctrl.importPathsToEffects([sampleVideoA]);
    const item = ctrl.getSnapshot().library.projects[0].effects.items[0];

    ctrl.addEffectsBuiltinLayer('dynamicBanner', { startTime: 1.0, appName: 'L1' });
    ctrl.addEffectsBuiltinLayer('dynamicBanner', { startTime: 2.0, appName: 'L2' });
    ctrl.addEffectsBuiltinLayer('text', { textVariant: 'title', text: 'LockedTitle' });
    let eff = ctrl.getSnapshot().library.projects[0].effects;
    const l1 = eff.layers.find((l) => l.bannerAppName === 'L1')!;
    const l2 = eff.layers.find((l) => l.bannerAppName === 'L2')!;
    const l3 = eff.layers.find((l) => l.text === 'LockedTitle')!;
    ctrl.updateEffectsLayer(l3.id, { locked: true });

    // Batch move L1 & L2 + attempt move on locked L3 (locked layer should remain unchanged)
    let snap = ctrl.batchUpdateEffectsLayers(
      [
        { layerID: l1.id, patch: { startOffset: 2.5 } },
        { layerID: l2.id, patch: { startOffset: 3.5 } },
        { layerID: l3.id, patch: { startOffset: 4.0 } }
      ],
      null,
      '批量平移'
    );
    eff = snap.library.projects[0].effects;
    expect(eff.layers.find((l) => l.id === l1.id)!.startOffset).toBeCloseTo(2.5, 2);
    expect(eff.layers.find((l) => l.id === l2.id)!.startOffset).toBeCloseTo(3.5, 2);
    expect(eff.layers.find((l) => l.id === l3.id)!.startOffset).not.toBeCloseTo(4.0, 2);

    // Batch delete all 3 -> deletes L1 & L2, preserves locked L3
    snap = ctrl.batchDeleteEffectsLayers([l1.id, l2.id, l3.id]);
    expect(snap.library.projects[0].effects.layers.map((l) => l.id)).toEqual([l3.id]);

    // Single Undo restores both L1 & L2 atomically
    snap = ctrl.undoEffects();
    expect(snap.library.projects[0].effects.layers.length).toBe(3);

    // Timeline marker CRUD + persistence across controller restart
    ctrl.addEffectsMarker(item.id, { time: 3.25, label: '高潮反转', color: '#EF4444' });
    ctrl.addEffectsMarker(item.id, { time: 1.1, label: '钩子开场', color: '#10B981' });
    let markers = ctrl.getSnapshot().library.projects[0].effects.items[0].markers ?? [];
    expect(markers.map((m) => m.label)).toEqual(['钩子开场', '高潮反转']);

    ctrl.updateEffectsMarker(item.id, markers[0].id, { label: '黄金三秒', time: 1.5 });
    ctrl.deleteEffectsMarker(item.id, markers[1].id);
    ctrl.flushPersistenceSync();
    ctrl.dispose();

    const ctrl2 = new StudioController({ storageRoot });
    const reloadedMarkers = ctrl2.getSnapshot().library.projects[0].effects.items[0].markers ?? [];
    expect(reloadedMarkers.length).toBe(1);
    expect(reloadedMarkers[0].label).toBe('黄金三秒');
    expect(reloadedMarkers[0].time).toBeCloseTo(1.5, 2);
    ctrl2.dispose();
  });

  it('generates and caches real FFmpeg main-track filmstrip sprites', async () => {
    const storageRoot = path.join(tmpRoot, 'storage-filmstrip');
    const ctrl = new StudioController({ storageRoot });
    const first = await ctrl.getVideoFilmstrip(sampleVideoA, 8);
    expect(first).not.toBeNull();
    expect(first!.frameCount).toBe(8);
    expect(first!.frameWidth).toBe(96);
    expect(first!.frameHeight).toBe(144);
    expect(first!.duration).toBeGreaterThan(5.0);
    expect(fs.existsSync(first!.spritePath)).toBe(true);
    expect(fs.statSync(first!.spritePath).size).toBeGreaterThan(500);

    // Second call hits disk cache identically
    const second = await ctrl.getVideoFilmstrip(sampleVideoA, 8);
    expect(second?.spritePath).toBe(first!.spritePath);
    expect(second?.frameWidth).toBe(96);
    expect(second?.frameHeight).toBe(144);

    // Landscape 16:9 video preserves wide aspect ratio in filmstrip frames
    const landscapePath = path.join(tmpRoot, 'clip-landscape.mp4');
    await runFFmpeg([
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=darkred:s=640x360:r=24:d=2.0',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      landscapePath
    ]);
    const landscapeStrip = await ctrl.getVideoFilmstrip(landscapePath, 8);
    expect(landscapeStrip).not.toBeNull();
    expect(landscapeStrip!.frameWidth).toBe(256);
    expect(landscapeStrip!.frameHeight).toBe(144);
    expect(fs.existsSync(landscapeStrip!.spritePath)).toBe(true);
    ctrl.dispose();
  }, 30_000);

  it('executes full bidirectional handoffs: Montage -> Stitch, Media Library -> Stitch, Stitch Combo -> Effects', async () => {
    const storageRoot = path.join(tmpRoot, 'storage-handoffs');
    const exportDir = path.join(tmpRoot, 'exports-handoffs');
    const ctrl = new StudioController({ storageRoot });
    ctrl.updateDisplaySettings({
      ...ctrl.getSnapshot().displaySettings,
      exportFolderPath: exportDir
    });

    // 1. Add source + montage clips -> push directly to Stitch slot 0
    await ctrl.addSources([sampleVideoA]);
    const src: Source = ctrl.getSnapshot().library.projects[0].sources[0];
    const clips: Clip[] = [
      {
        id: 'C1',
        source: src.id,
        pick: {
          start: 0.2,
          end: 1.6,
          kind: '钩子',
          reason: 'hook',
          score: 90,
          role: 'hook'
        }
      }
    ];
    const stitchSlots = ctrl.getSnapshot().library.projects[0].stitch.slots;
    expect(stitchSlots.length).toBeGreaterThanOrEqual(2);

    ctrl.addMontageCandidatesToStitchSlot([{ title: '高光爆点版', clips }], stitchSlots[0].id);
    expect(ctrl.getSnapshot().library.projects[0].stitch.slots[0].items.length).toBe(1);

    // 2. Push local media library file to Stitch slot 1
    const mediaFile: LocalMediaFile = {
      id: sampleVideoB,
      path: sampleVideoB,
      fileName: path.basename(sampleVideoB),
      fileExtension: 'mp4',
      kind: 'video',
      folderRelativePath: '',
      folderLabel: '全部剧集',
      fileSizeBytes: fs.statSync(sampleVideoB).size,
      modifiedAt: Date.now()
    };
    await ctrl.importMediaFilesToStitchSlot([mediaFile], stitchSlots[1].id);
    expect(ctrl.getSnapshot().library.projects[0].stitch.slots[1].items.length).toBe(1);

    // Trim remaining empty slots so combo generation succeeds cleanly
    for (let i = stitchSlots.length - 1; i >= 2; i--) {
      ctrl.removeStitchSlot(stitchSlots[i].id);
    }
    ctrl.regenerateStitchCombinations();
    const combos = ctrl.getSnapshot().library.projects[0].stitch.combinations;
    expect(combos.length).toBe(1);

    // 3. Push Stitch combination directly to Effects V2 (with slotSpans!)
    const snapAfter = await ctrl.importStitchComboToEffects(combos[0].id);
    const fxItems = snapAfter.library.projects[0].effects.items;
    expect(fxItems.length).toBe(1);
    expect(fs.existsSync(fxItems[0].path)).toBe(true);
    expect(fxItems[0].slotSpans?.length).toBe(2);
    ctrl.dispose();
  }, 45_000);

  it('zero-dependency PKZIP roundtrips UTF-8 paths and blocks path traversal & CRC corruption', () => {
    const jsonBytes = Buffer.from(JSON.stringify({ hello: '幕剪短剧', count: 42 }), 'utf8');
    const binBytes = crypto.randomBytes(4096);
    const zipBuf = createZipBuffer([
      { name: 'manifest.json', data: jsonBytes, compress: true },
      { name: 'assets/美区/金币雨_测试.png', data: binBytes, compress: false }
    ]);

    const onlyManifest = readZipEntryByName(zipBuf, 'manifest.json');
    expect(onlyManifest?.toString('utf8')).toBe(jsonBytes.toString('utf8'));

    const all = readZipEntries(zipBuf);
    expect(all.map((e) => e.name)).toEqual(['manifest.json', 'assets/美区/金币雨_测试.png']);
    expect(all[1].data.equals(binBytes)).toBe(true);

    // Path traversal rejection
    expect(() => normalizeZipEntryName('../escape.txt')).toThrow();
    expect(() => normalizeZipEntryName('/etc/passwd')).toThrow();
    expect(() => normalizeZipEntryName('C:\\Windows\\system.ini')).toThrow();
    expect(() => createZipBuffer([{ name: 'a/../../evil.txt', data: Buffer.from('x') }])).toThrow();

    // Corrupt a payload byte -> CRC mismatch must throw
    const corrupted = Buffer.from(zipBuf);
    const payloadPos = corrupted.indexOf(binBytes.subarray(0, 16));
    expect(payloadPos).toBeGreaterThan(0);
    corrupted[payloadPos] ^= 0xff;
    expect(() => readZipEntries(corrupted)).toThrow(/CRC32/);
  });

  it('exports, inspects, and imports portable Team Template Bundles with SHA-256 asset/font dedup & conflict policies', async () => {
    const senderStorage = path.join(tmpRoot, 'sender-storage');
    const senderLibRoot = path.join(tmpRoot, 'sender-media-lib');
    const receiverStorage = path.join(tmpRoot, 'receiver-storage');
    const receiverLibRoot = path.join(tmpRoot, 'receiver-media-lib');
    const bundleZipPath = path.join(tmpRoot, 'team-pack.dramacut-tpl.zip');

    // Prepare sender's media library with a real effect PNG and a valid minimal font file
    const fxAssetDir = path.join(senderLibRoot, '特效素材', '到账动画', '美区');
    const fontDir = path.join(senderLibRoot, '字体');
    fs.mkdirSync(fxAssetDir, { recursive: true });
    fs.mkdirSync(fontDir, { recursive: true });

    const fxAssetPath = path.join(fxAssetDir, 'paypal_badge.png');
    // Valid 1x1 transparent PNG (so image magic + IHDR dimension validation passes - BUG-001)
    const pngBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64'
    );
    fs.writeFileSync(fxAssetPath, pngBytes);

    const fontPath = path.join(fontDir, 'TeamBold.ttf');
    const fontBytes = Buffer.concat([Buffer.from([0x00, 0x01, 0x00, 0x00]), crypto.randomBytes(256)]);
    fs.writeFileSync(fontPath, fontBytes);

    // 1. Setup Sender controller
    const sender = new StudioController({ storageRoot: senderStorage });
    sender.updateDisplaySettings({
      ...sender.getSnapshot().displaySettings,
      mediaLibraryFolderPath: senderLibRoot
    });
    sender.refreshMediaLibrary(false);
    sender.refreshEffectsFonts();
    sender.renameEffectsFont('TeamBold.ttf', '团队主标题粗体');

    // Tag the asset + create custom tag
    sender.createEffectsTag({ name: '爆量专用', group: '自定义', color: '#EC4899' });
    sender.setEffectsPoolAssetTags('到账动画/美区/paypal_badge.png', ['银行到账', '美区', '爆量专用']);

    // Build an Effects V2 template using both the media asset AND the custom font
    const fxMediaFile: LocalMediaFile = {
      id: fxAssetPath,
      path: fxAssetPath,
      fileName: 'paypal_badge.png',
      fileExtension: 'png',
      kind: 'image',
      folderRelativePath: '到账动画/美区',
      folderLabel: '美区',
      fileSizeBytes: pngBytes.length,
      modifiedAt: Date.now()
    };
    await sender.addEffectsLayerFromMediaFile(fxMediaFile, 1.0);
    sender.addEffectsBuiltinLayer('text', {
      textVariant: 'title',
      text: 'FREE REWARD',
      fontId: 'TeamBold.ttf',
      fontLabel: '团队主标题粗体'
    });
    sender.saveEffectsMultiLayerTemplate('美区高转化模板A');

    // Save a custom Stitch template + custom Text Style preset
    sender.saveCustomStitchTemplate({
      name: '美区三段爆量公式',
      description: '钩子+痛点+转化',
      slots: [
        { name: '黄金钩子' },
        { name: '反转冲突' },
        { name: '到账转化' }
      ]
    });
    sender.saveEffectsTextStylePreset('爆量金字', {
      fontId: 'TeamBold.ttf',
      fontLabel: '团队主标题粗体',
      textColor: '#FDE047',
      strokeEnabled: true,
      strokeColor: '#000000',
      strokeWidth: 6,
      shadowEnabled: true,
      shadowColor: '#000000',
      shadowBlur: 4,
      bgEnabled: false,
      bgColor: '#000000',
      bgAlpha: 0.5,
      bgRadius: 8
    });

    // 2. Export Team Template Bundle
    const exported = sender.exportTemplateBundle({
      destinationPath: bundleZipPath,
      bundleName: '美区Q4爆量套装'
    });
    expect(exported.result.effectsTemplateCount).toBe(1);
    expect(exported.result.stitchTemplateCount).toBe(1);
    expect(exported.result.textStylePresetCount).toBe(1);
    expect(exported.result.bundledAssetCount).toBe(1);
    expect(exported.result.bundledFontCount).toBe(1);
    expect(exported.result.missingAssetPaths).toEqual([]);
    expect(exported.result.missingFontIds).toEqual([]);
    expect(fs.existsSync(bundleZipPath)).toBe(true);
    sender.dispose();

    // 3. Inspect bundle without extracting on Receiver side
    const receiver = new StudioController({ storageRoot: receiverStorage });
    receiver.updateDisplaySettings({
      ...receiver.getSnapshot().displaySettings,
      mediaLibraryFolderPath: receiverLibRoot
    });

    const report = receiver.inspectTemplateBundle(bundleZipPath);
    expect(report.bundleName).toBe('美区Q4爆量套装');
    expect(report.effectsTemplateNames).toEqual(['美区高转化模板A']);
    expect(report.stitchTemplateNames).toEqual(['美区三段爆量公式']);
    expect(report.textStylePresetNames).toEqual(['爆量金字']);
    expect(report.assetCount).toBe(1);
    expect(report.fontCount).toBe(1);

    // 4. First import into clean receiver library
    const imp1 = receiver.importTemplateBundle({
      zipPath: bundleZipPath,
      conflictPolicy: 'rename'
    });
    expect(imp1.result.importedEffectsTemplates).toBe(1);
    expect(imp1.result.importedStitchTemplates).toBe(1);
    expect(imp1.result.importedTextStylePresets).toBe(1);
    expect(imp1.result.importedAssets).toBe(1);
    expect(imp1.result.reusedAssets).toBe(0);
    expect(imp1.result.importedFonts).toBe(1);
    expect(imp1.result.reusedFonts).toBe(0);

    const recSnap = imp1.snapshot;
    const importedTpl = recSnap.library.sharedEffectsTemplates[0];
    const mediaLayer = importedTpl.layers.find((l) => l.kind === 'media')!;
    const textLayer = importedTpl.layers.find((l) => l.kind === 'text')!;

    // Verify local path remapped to receiver's own mediaLibraryFolderPath and bytes match!
    expect(mediaLayer.mediaPath).toBeTruthy();
    expect(mediaLayer.mediaPath!.startsWith(fs.realpathSync(receiverLibRoot))).toBe(true);
    expect(fs.existsSync(mediaLayer.mediaPath!)).toBe(true);
    expect(sha256File(mediaLayer.mediaPath!)).toBe(sha256File(fxAssetPath));

    // Verify custom font extracted + alias preserved + custom tag merged
    expect(textLayer.fontId).toBe('TeamBold.ttf');
    const recFont = recSnap.effectsFontsSnapshot.fonts.find((f) => f.id === 'TeamBold.ttf');
    expect(recFont?.displayName).toBe('团队主标题粗体');
    expect(
      recSnap.library.effectsPoolMeta.tagCatalog?.some((t) => t.name === '爆量专用')
    ).toBe(true);

    // 5. Re-import with 'skip': 0 duplicate templates, 100% SHA-256 asset & font reuse!
    const impSkip = receiver.importTemplateBundle({
      zipPath: bundleZipPath,
      conflictPolicy: 'skip'
    });
    expect(impSkip.result.importedEffectsTemplates).toBe(0);
    expect(impSkip.result.skippedEffectsTemplates).toBe(1);
    expect(impSkip.result.importedAssets).toBe(0);
    expect(impSkip.result.reusedAssets).toBe(1);
    expect(impSkip.result.importedFonts).toBe(0);
    expect(impSkip.result.reusedFonts).toBe(1);

    // 6. Re-import with 'rename': adds renamed copy while keeping SHA-256 dedup!
    const impRename = receiver.importTemplateBundle({
      zipPath: bundleZipPath,
      conflictPolicy: 'rename'
    });
    expect(impRename.result.importedEffectsTemplates).toBe(1);
    expect(impRename.snapshot.library.sharedEffectsTemplates.length).toBe(2);
    expect(impRename.snapshot.library.sharedEffectsTemplates[0].name).toContain('(导入)');
    expect(impRename.result.reusedAssets).toBe(1);
    expect(impRename.result.reusedFonts).toBe(1);

    // 7. Re-import with 'overwrite': replaces matching template without growing count!
    const countBeforeOverwrite = impRename.snapshot.library.sharedEffectsTemplates.length;
    const impOverwrite = receiver.importTemplateBundle({
      zipPath: bundleZipPath,
      conflictPolicy: 'overwrite'
    });
    expect(impOverwrite.result.importedEffectsTemplates).toBe(1);
    expect(impOverwrite.snapshot.library.sharedEffectsTemplates.length).toBe(countBeforeOverwrite);
    receiver.dispose();
  });
});
