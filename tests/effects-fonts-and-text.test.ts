import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BUILTIN_TEXT_STYLE_PRESETS,
  DEFAULT_TEXT_FONT_STACK,
  type EffectsV2Canvas2DLike,
  buildPatchFromTextStylePreset,
  clampLayerFadeDurations,
  createTextDisclaimerLayer,
  createTextTitleLayer,
  drawTextLayerOnCanvas,
  extractTextStyleSpecFromLayer,
  findMissingFontsInLayers,
  fontCssFamilyForId,
  isLayerFontMissing,
  measureTextLayerLayout,
  resolveLayerFadeAlpha,
  resolveTextFontStack
} from '@shared/effects-v2';
import type { EffectsVideoItem } from '@shared/types';
import {
  PORTABLE_FONTS_META_FILENAME,
  fontsRootPath,
  parseEmbeddedFontNameFromBuffer
} from '@main/effects-fonts';
import { exportEffectsV2MultiLayer } from '@main/effects-v2-export';
import { loadPreferences, savePreferences } from '@main/disk-and-secrets';
import { inspectEffectOverlay, runFFmpeg } from '@main/media-engine';
import { StudioController } from '@main/studio-controller';

function encodeUTF16BE(str: string): Buffer {
  const buf = Buffer.alloc(str.length * 2);
  for (let i = 0; i < str.length; i++) {
    buf.writeUInt16BE(str.charCodeAt(i), i * 2);
  }
  return buf;
}

/**
 * Builds a valid minimal TrueType SFNT buffer with a real OpenType `name` table.
 */
function buildSyntheticTTF(
  records: Array<{
    platformID: number;
    encodingID: number;
    languageID: number;
    nameID: number;
    text: string;
  }>
): Buffer {
  const stringBuffers = records.map((r) =>
    r.platformID === 1 && r.encodingID === 0
      ? Buffer.from(r.text, 'latin1')
      : encodeUTF16BE(r.text)
  );
  const stringStorageOffset = 6 + records.length * 12;
  const totalStringLen = stringBuffers.reduce((s, b) => s + b.length, 0);
  const nameTable = Buffer.alloc(stringStorageOffset + totalStringLen);

  nameTable.writeUInt16BE(0, 0); // format 0
  nameTable.writeUInt16BE(records.length, 2);
  nameTable.writeUInt16BE(stringStorageOffset, 4);

  let strCursor = 0;
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const sb = stringBuffers[i];
    const recOff = 6 + i * 12;
    nameTable.writeUInt16BE(r.platformID, recOff);
    nameTable.writeUInt16BE(r.encodingID, recOff + 2);
    nameTable.writeUInt16BE(r.languageID, recOff + 4);
    nameTable.writeUInt16BE(r.nameID, recOff + 6);
    nameTable.writeUInt16BE(sb.length, recOff + 8);
    nameTable.writeUInt16BE(strCursor, recOff + 10);
    sb.copy(nameTable, stringStorageOffset + strCursor);
    strCursor += sb.length;
  }

  // SFNT header (12 bytes) + 1 table record (16 bytes) = 28 bytes
  const headerLen = 28;
  const out = Buffer.alloc(headerLen + nameTable.length);
  out.writeUInt32BE(0x00010000, 0); // TrueType signature
  out.writeUInt16BE(1, 4); // numTables = 1
  out.write('name', 12, 'ascii');
  out.writeUInt32BE(0, 16); // checksum
  out.writeUInt32BE(headerLen, 20); // offset
  out.writeUInt32BE(nameTable.length, 24); // length
  nameTable.copy(out, headerLen);
  return out;
}

function buildSyntheticWOFF(ttfWithSingleNameTable: Buffer): Buffer {
  const nameOffset = ttfWithSingleNameTable.readUInt32BE(20);
  const nameLength = ttfWithSingleNameTable.readUInt32BE(24);
  const rawName = ttfWithSingleNameTable.subarray(nameOffset, nameOffset + nameLength);
  const compressed = zlib.deflateSync(rawName);
  const useCompressed = compressed.length < rawName.length ? compressed : rawName;

  const headerLen = 44;
  const tableDirLen = 20;
  const dataOffset = headerLen + tableDirLen;
  const out = Buffer.alloc(dataOffset + useCompressed.length);
  out.write('wOFF', 0, 'ascii');
  out.writeUInt32BE(0x00010000, 4);
  out.writeUInt32BE(out.length, 8);
  out.writeUInt16BE(1, 12); // numTables = 1
  out.write('name', headerLen, 'ascii');
  out.writeUInt32BE(dataOffset, headerLen + 4);
  out.writeUInt32BE(useCompressed.length, headerLen + 8);
  out.writeUInt32BE(rawName.length, headerLen + 12);
  useCompressed.copy(out, dataOffset);
  return out;
}

function makeIsolatedController(baseTmpDir: string, name: string) {
  const storageRoot = path.join(baseTmpDir, `${name}-storage`);
  const exportDir = path.join(baseTmpDir, `${name}-exports`);
  const mediaLibDir = path.join(baseTmpDir, `${name}-medialib`);
  fs.mkdirSync(storageRoot, { recursive: true });
  fs.mkdirSync(exportDir, { recursive: true });
  fs.mkdirSync(mediaLibDir, { recursive: true });
  const prefs = loadPreferences(storageRoot);
  savePreferences(
    {
      ...prefs,
      displaySettings: {
        ...prefs.displaySettings,
        exportFolderPath: exportDir,
        mediaLibraryFolderPath: mediaLibDir
      }
    },
    storageRoot
  );
  const ctrl = new StudioController({ storageRoot });
  return { ctrl, storageRoot, exportDir, mediaLibDir };
}

function createMockCanvas2D(): {
  ctx: EffectsV2Canvas2DLike;
  calls: Array<{ op: string; args: unknown[]; font: string; fillStyle: unknown; strokeStyle: unknown; lineWidth: number; globalAlpha: number }>;
} {
  const calls: Array<{
    op: string;
    args: unknown[];
    font: string;
    fillStyle: unknown;
    strokeStyle: unknown;
    lineWidth: number;
    globalAlpha: number;
  }> = [];

  const ctx: EffectsV2Canvas2DLike = {
    globalAlpha: 1,
    shadowColor: 'transparent',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    fillStyle: '#FFFFFF',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineJoin: 'miter',
    miterLimit: 10,
    font: '30px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {
      calls.push({ op: 'save', args: [], font: this.font, fillStyle: this.fillStyle, strokeStyle: this.strokeStyle, lineWidth: this.lineWidth, globalAlpha: this.globalAlpha });
    },
    restore() {
      calls.push({ op: 'restore', args: [], font: this.font, fillStyle: this.fillStyle, strokeStyle: this.strokeStyle, lineWidth: this.lineWidth, globalAlpha: this.globalAlpha });
    },
    beginPath() {},
    closePath() {},
    moveTo() {},
    arcTo() {},
    fill() {
      calls.push({ op: 'fill', args: [], font: this.font, fillStyle: this.fillStyle, strokeStyle: this.strokeStyle, lineWidth: this.lineWidth, globalAlpha: this.globalAlpha });
    },
    stroke() {},
    measureText(text: string) {
      const m = /(\d+)px/.exec(this.font);
      const px = m ? Number(m[1]) : 24;
      return { width: Array.from(text).length * px * 0.6 };
    },
    strokeText(text: string, x: number, y: number) {
      calls.push({ op: 'strokeText', args: [text, x, y], font: this.font, fillStyle: this.fillStyle, strokeStyle: this.strokeStyle, lineWidth: this.lineWidth, globalAlpha: this.globalAlpha });
    },
    fillText(text: string, x: number, y: number) {
      calls.push({ op: 'fillText', args: [text, x, y], font: this.font, fillStyle: this.fillStyle, strokeStyle: this.strokeStyle, lineWidth: this.lineWidth, globalAlpha: this.globalAlpha });
    }
  };
  return { ctx, calls };
}

describe('Effects Studio Custom Fonts & Fancy Text System', () => {
  let tmpDir = '';
  let sampleVideo = '';
  let sampleTTFZh = '';
  let sampleOTFEn = '';
  let sampleWOFF = '';
  let sampleWOFF2 = '';
  let sampleTTC = '';

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dramacut-fonts-qa-'));
    const srcFontsDir = path.join(tmpDir, 'incoming-fonts');
    fs.mkdirSync(srcFontsDir, { recursive: true });

    const zhBuf = buildSyntheticTTF([
      { platformID: 3, encodingID: 1, languageID: 0x0409, nameID: 4, text: 'PangMenZhengDao Title' },
      { platformID: 3, encodingID: 1, languageID: 0x0804, nameID: 4, text: '庞门正道标题体' }
    ]);
    sampleTTFZh = path.join(srcFontsDir, 'PMZD_Title_2026.ttf');
    fs.writeFileSync(sampleTTFZh, zhBuf);

    const enBuf = buildSyntheticTTF([
      { platformID: 3, encodingID: 1, languageID: 0x0409, nameID: 4, text: 'Impact Drama Bold' }
    ]);
    sampleOTFEn = path.join(srcFontsDir, 'ImpactDrama.otf');
    fs.writeFileSync(sampleOTFEn, enBuf);

    sampleWOFF = path.join(srcFontsDir, 'WebFancy.woff');
    fs.writeFileSync(sampleWOFF, buildSyntheticWOFF(zhBuf));

    sampleWOFF2 = path.join(srcFontsDir, '站酷快乐体.woff2');
    fs.writeFileSync(sampleWOFF2, Buffer.from('wOF2mockdata', 'ascii'));

    sampleTTC = path.join(srcFontsDir, 'PingFangCollection.ttc');
    fs.writeFileSync(sampleTTC, Buffer.from('ttcfmockdata', 'ascii'));

    sampleVideo = path.join(tmpDir, 'sample_base.mp4');
    await runFFmpeg([
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=720x1280:rate=30:duration=3',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=3',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      sampleVideo
    ]);
  }, 40000);

  afterAll(() => {
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('parses Chinese & English embedded names from TTF and compressed WOFF buffers', () => {
    expect(parseEmbeddedFontNameFromBuffer(fs.readFileSync(sampleTTFZh))).toBe('庞门正道标题体');
    expect(parseEmbeddedFontNameFromBuffer(fs.readFileSync(sampleOTFEn))).toBe('Impact Drama Bold');
    expect(parseEmbeddedFontNameFromBuffer(fs.readFileSync(sampleWOFF))).toBe('庞门正道标题体');
    expect(parseEmbeddedFontNameFromBuffer(Buffer.from('not-a-font'))).toBeNull();
  });

  it('imports fonts into portable 幕剪素材库/字体, rejects .ttc with hint, deduplicates, renames alias, persists presets, and handles missing font diagnostics', async () => {
    const { ctrl, storageRoot, mediaLibDir } = makeIsolatedController(tmpDir, 'fonts-lifecycle');
    try {
      // 1. Import mixed valid fonts + unsupported .ttc
      const res = ctrl.importEffectsFonts([
        sampleTTFZh,
        sampleOTFEn,
        sampleWOFF2,
        sampleTTC
      ]);
      expect(res.importedCount).toBe(3);
      expect(res.duplicateCount).toBe(0);
      expect(res.unsupportedFiles).toHaveLength(1);
      expect(res.unsupportedFiles[0].ext).toBe('ttc');
      expect(res.snapshot.message).toContain('.ttc');

      const fonts = res.snapshot.effectsFontsSnapshot.fonts;
      expect(fonts).toHaveLength(3);
      expect(fs.existsSync(fontsRootPath(mediaLibDir))).toBe(true);

      const zhFont = fonts.find((f) => f.fileName === 'PMZD_Title_2026.ttf')!;
      expect(zhFont).toBeDefined();
      expect(zhFont.detectedName).toBe('庞门正道标题体');
      expect(zhFont.displayName).toBe('庞门正道标题体');
      expect(zhFont.cssFamily).toBe(fontCssFamilyForId(zhFont.id));

      const woff2Font = fonts.find((f) => f.fileName === '站酷快乐体.woff2')!;
      expect(woff2Font.displayName).toBe('站酷快乐体');

      // 2. Re-importing same file deduplicates cleanly
      const dupRes = ctrl.importEffectsFonts([sampleTTFZh]);
      expect(dupRes.importedCount).toBe(0);
      expect(dupRes.duplicateCount).toBe(1);
      expect(dupRes.snapshot.effectsFontsSnapshot.fonts).toHaveLength(3);

      // 3. Create title text layer & bind custom font + fancy styles
      await ctrl.importPathsToEffects([sampleVideo]);
      const baseVid = ctrl.project.effects.items[0];
      ctrl.addEffectsBuiltinLayer('text', {
        textVariant: 'title',
        startTime: 0.5,
        text: '爆款短剧 限时领奖',
        fontId: zhFont.id,
        fontLabel: zhFont.displayName
      });
      const titleLayer = ctrl.project.effects.layers[0];
      expect(titleLayer.kind).toBe('text');
      expect(titleLayer.fontId).toBe(zhFont.id);
      expect(titleLayer.strokeEnabled).toBe(true);
      expect(titleLayer.bgFitText).toBe(true);

      // 4. Built-in preset preserves user's custom imported font
      const redBarPatch = buildPatchFromTextStylePreset(BUILTIN_TEXT_STYLE_PRESETS[1]);
      expect(redBarPatch.fontId).toBeUndefined();
      ctrl.updateEffectsLayer(titleLayer.id, redBarPatch);
      expect(ctrl.project.effects.layers[0].fontId).toBe(zhFont.id);
      expect(ctrl.project.effects.layers[0].bgColor).toBe('#DC2626');
      expect(ctrl.project.effects.layers[0].bgEnabled).toBe(true);

      // 5. Save custom text style preset (captures imported font + full styling)
      const spec = extractTextStyleSpecFromLayer(ctrl.project.effects.layers[0]);
      ctrl.saveEffectsTextStylePreset('我的爆款红条', spec);
      expect(ctrl.library.sharedTextStylePresets).toHaveLength(1);
      expect(ctrl.library.sharedTextStylePresets![0].style.fontId).toBe(zhFont.id);

      // 6. Rename font alias -> portable .dramacut-fonts.json written & layer fontLabel updated
      ctrl.renameEffectsFont(zhFont.id, '01-爆款主打标题字');
      expect(
        fs.existsSync(path.join(fontsRootPath(mediaLibDir), PORTABLE_FONTS_META_FILENAME))
      ).toBe(true);
      expect(
        ctrl.effectsFontsSnapshot.fonts.find((f) => f.id === zhFont.id)?.displayName
      ).toBe('01-爆款主打标题字');
      expect(ctrl.project.effects.layers[0].fontLabel).toBe('01-爆款主打标题字');

      // 7. Reset alias back to detectedName when empty string passed
      ctrl.renameEffectsFont(zhFont.id, '');
      expect(
        ctrl.effectsFontsSnapshot.fonts.find((f) => f.id === zhFont.id)?.displayName
      ).toBe('庞门正道标题体');

      // 8. Per-video override missing font detection
      ctrl.updateEffectsLayerForVideo(baseVid.id, titleLayer.id, {
        fontId: 'deleted_font.ttf',
        fontLabel: '已删商用体'
      });
      const missingBefore = findMissingFontsInLayers(
        ctrl.project.effects.layers,
        ctrl.project.effects.items,
        ctrl.effectsFontsSnapshot.fonts,
        [baseVid.id]
      );
      expect(missingBefore).toHaveLength(1);
      expect(missingBefore[0].fontLabel).toBe('已删商用体');

      // Clear override, then trash zhFont -> missing font detected on global layer!
      ctrl.resetEffectsVideoOverrides(baseVid.id);
      expect(
        findMissingFontsInLayers(
          ctrl.project.effects.layers,
          ctrl.project.effects.items,
          ctrl.effectsFontsSnapshot.fonts
        )
      ).toHaveLength(0);

      await ctrl.trashEffectsFont(zhFont.id);
      expect(isLayerFontMissing(ctrl.project.effects.layers[0], ctrl.effectsFontsSnapshot.fonts)).toBe(
        true
      );
      const missingAfterTrash = findMissingFontsInLayers(
        ctrl.project.effects.layers,
        ctrl.project.effects.items,
        ctrl.effectsFontsSnapshot.fonts
      );
      expect(missingAfterTrash).toHaveLength(1);
      expect(missingAfterTrash[0].fontLabel).toBe('庞门正道标题体');

      ctrl.dispose();

      // 9. Restart controller from disk -> custom text presets & remaining fonts survive cleanly
      const reloaded = new StudioController({ storageRoot });
      try {
        expect(reloaded.library.sharedTextStylePresets).toHaveLength(1);
        expect(reloaded.library.sharedTextStylePresets![0].name).toBe('我的爆款红条');
        expect(reloaded.effectsFontsSnapshot.fonts).toHaveLength(2);
      } finally {
        reloaded.dispose();
      }
    } finally {
      ctrl.dispose();
    }
  });

  it('renders adaptive tight-fit background, stroke-before-fill, letterSpacing, font fallback, and fade alpha accurately', () => {
    const installedFonts = [
      { id: 'PMZD.ttf', cssFamily: fontCssFamilyForId('PMZD.ttf') }
    ];

    const title = createTextTitleLayer({
      existingLayers: [],
      text: '限时免费',
      fontId: 'PMZD.ttf',
      fontLabel: '庞门正道'
    });
    title.bgEnabled = true;
    title.bgAlpha = 0.9;
    title.bgColor = '#DC2626';
    title.bgFitText = true;
    title.letterSpacing = 6;
    title.strokeEnabled = true;
    title.strokeWidth = 8;

    const { ctx, calls } = createMockCanvas2D();
    const tightLayout = measureTextLayerLayout(ctx, 1080, 1920, title, {
      availableFonts: installedFonts
    });
    // Tight-fit background must be significantly narrower than the 88% (950px) bounding box for a 4-char title
    expect(tightLayout.bgRect.width).toBeLessThan(tightLayout.rect.width * 0.6);

    const stretched = { ...title, bgFitText: false };
    const stretchedLayout = measureTextLayerLayout(ctx, 1080, 1920, stretched, {
      availableFonts: installedFonts
    });
    expect(stretchedLayout.bgRect.width).toBe(stretchedLayout.rect.width);

    // Draw with installed font: strokeText called before fillText, and uses DCFont css family
    drawTextLayerOnCanvas(ctx, 1080, 1920, title, {
      availableFonts: installedFonts,
      fadeAlpha: 0.5
    });
    const firstStrokeIdx = calls.findIndex((c) => c.op === 'strokeText');
    const firstFillIdx = calls.findIndex((c) => c.op === 'fillText');
    expect(firstStrokeIdx).toBeGreaterThan(-1);
    expect(firstFillIdx).toBeGreaterThan(firstStrokeIdx);
    expect(calls[firstFillIdx].font).toContain(installedFonts[0].cssFamily);
    // With letterSpacing > 0, each of the 4 characters is drawn individually
    expect(calls.filter((c) => c.op === 'fillText')).toHaveLength(4);

    // Missing font falls back cleanly to DEFAULT_TEXT_FONT_STACK
    const missingStack = resolveTextFontStack(
      { fontId: 'not_installed.ttf' },
      installedFonts
    );
    expect(missingStack.isMissing).toBe(true);
    expect(missingStack.cssStack).toBe(DEFAULT_TEXT_FONT_STACK);

    // Fade math & overlap clamping
    expect(clampLayerFadeDurations(1.0, 0.8, 0.8)).toEqual({ fadeIn: 0.5, fadeOut: 0.5 });
    const fading = { fadeInDuration: 0.5, fadeOutDuration: 0.5 };
    expect(resolveLayerFadeAlpha(fading, 0.0, 3.0)).toBeCloseTo(0, 3);
    expect(resolveLayerFadeAlpha(fading, 0.25, 3.0)).toBeCloseTo(0.5, 3);
    expect(resolveLayerFadeAlpha(fading, 1.5, 3.0)).toBeCloseTo(1.0, 3);
    expect(resolveLayerFadeAlpha(fading, 2.75, 3.0)).toBeCloseTo(0.5, 3);
    expect(resolveLayerFadeAlpha(fading, 3.0, 3.0)).toBeCloseTo(0, 3);
  });

  it('exports styled text layers with FFmpeg fade-in and fade-out cleanly', async () => {
    const info = await inspectEffectOverlay(sampleVideo);
    const videoItem: EffectsVideoItem = {
      id: 'VID_FADE',
      name: 'sample_base',
      path: sampleVideo,
      width: info.width,
      height: info.height,
      duration: info.duration,
      audioTrack: info.audioTrackOrdinal,
      sourceBadge: '本地',
      selectedForBatch: true
    };

    const title = createTextTitleLayer({
      existingLayers: [],
      startTime: 0.3,
      duration: 2.2,
      text: '限时福利大放送'
    });
    title.fadeInDuration = 0.4;
    title.fadeOutDuration = 0.5;

    const disclaimer = createTextDisclaimerLayer({
      existingLayers: [title]
    });
    disclaimer.fadeInDuration = 0.2;

    const dest = path.join(tmpDir, 'out_text_fade.mp4');
    await exportEffectsV2MultiLayer({
      videoItem,
      layers: [title, disclaimer],
      originalVolume: 1.0,
      smartDucking: false,
      duckingFloorRatio: 0.65,
      aspectFit: '模糊填充',
      resolution: '720×1280 标准竖屏',
      destination: dest
    });

    expect(fs.existsSync(dest)).toBe(true);
    const outInfo = await inspectEffectOverlay(dest);
    expect(outInfo.width).toBe(720);
    expect(outInfo.height).toBe(1280);
    expect(outInfo.duration).toBeGreaterThan(2.5);
    expect(outInfo.audioTrackOrdinal).not.toBeNull();
  }, 40000);
});
