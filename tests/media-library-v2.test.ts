import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LocalMediaFile } from '@shared/types';
import {
  DEFAULT_EFFECTS_TAG_CATALOG,
  createTagInEffectsPoolMeta,
  defaultEffectsPoolMeta,
  deleteTagInEffectsPoolMeta,
  effectsPoolAssetKey,
  normalizeEffectsPoolMeta,
  resetBuiltinTagsInEffectsPoolMeta,
  resolveAssetTags,
  resolvePresetForTags,
  updateTagInEffectsPoolMeta
} from '@shared/effects-v2';
import {
  buildHighlightSegments,
  filterMediaEntries,
  matchesMediaSearch,
  sortMediaEntries,
  toPinyinInitials
} from '@shared/media-search';
import { loadPreferences, savePreferences } from '@main/disk-and-secrets';
import { loadPortableFontsMeta } from '@main/effects-fonts';
import { runFFmpeg } from '@main/media-engine';
import { PORTABLE_TAGS_FILENAME, savePortableEffectsPoolMeta } from '@main/media-library-fs';
import { normalizeMediaLibraryRoot } from '@main/paths';
import { StudioController } from '@main/studio-controller';

function makeIsolatedController(baseTmpDir: string, name: string, sharedMediaLibDir?: string) {
  const storageRoot = path.join(baseTmpDir, `${name}-storage`);
  const exportDir = path.join(baseTmpDir, `${name}-exports`);
  const mediaLibDir = sharedMediaLibDir ?? path.join(baseTmpDir, `${name}-medialib`);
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

function makeMockFile(partial: Partial<LocalMediaFile> & { fileName: string }): LocalMediaFile {
  const folderRelativePath = partial.folderRelativePath ?? '';
  const folderLabel = partial.folderLabel ?? (folderRelativePath.split('/').pop() || '全部特效');
  const ext = partial.fileExtension ?? (partial.fileName.split('.').pop()?.toLowerCase() ?? 'mp4');
  const p = partial.path ?? `/mock/${folderRelativePath ? `${folderRelativePath}/` : ''}${partial.fileName}`;
  return {
    id: partial.id ?? p,
    path: p,
    fileName: partial.fileName,
    fileExtension: ext,
    kind: partial.kind ?? 'video',
    folderRelativePath,
    folderLabel,
    fileSizeBytes: partial.fileSizeBytes ?? 1024 * 500,
    modifiedAt: partial.modifiedAt ?? 1700000000000
  };
}

describe('Media Library V2 Tag Catalog & Smart Tag Resolution', () => {
  it('provides 3 built-in tag groups, smart auto-init, user removal, and global built-in rename sync', () => {
    let meta = defaultEffectsPoolMeta();
    const groups = new Set((meta.tagCatalog ?? []).map((t) => t.group));
    expect(groups.has('功能场景')).toBe(true);
    expect(groups.has('投放地区')).toBe(true);
    expect(groups.has('画面属性')).toBe(true);
    expect((meta.tagCatalog ?? []).length).toBe(DEFAULT_EFFECTS_TAG_CATALOG.length);

    const coinFile = makeMockFile({
      fileName: 'paypal_coin_rain_alpha.mov',
      folderRelativePath: '金币雨',
      kind: 'video'
    });
    const autoTags = resolveAssetTags(coinFile, meta, { hasAlpha: true });
    expect(autoTags).toContain('金币雨');
    expect(autoTags).toContain('银行到账');
    expect(autoTags).toContain('美区');
    expect(autoTags).toContain('透明通道');

    // Explicit edit allows removing ANY auto-derived tag cleanly (no ghost tags)
    const key = effectsPoolAssetKey(coinFile);
    meta = {
      ...meta,
      assetTags: { ...meta.assetTags, [key]: ['金币雨', '美区'] }
    };
    const explicitTags = resolveAssetTags(coinFile, meta, { hasAlpha: true });
    expect(explicitTags).toEqual(['金币雨', '美区']);
    expect(explicitTags).not.toContain('银行到账');

    // Rename built-in tag 金币雨 -> 爆金币特效
    const renamed = updateTagInEffectsPoolMeta(meta, 'builtin:coin_rain', {
      name: '爆金币特效',
      color: '#EF4444'
    });
    meta = renamed.meta;
    expect(renamed.oldName).toBe('金币雨');
    expect(renamed.newName).toBe('爆金币特效');

    // Explicitly tagged file is synced automatically
    expect(resolveAssetTags(coinFile, meta)).toEqual(['爆金币特效', '美区']);

    // Unedited new file in 金币雨/ folder also inherits renamed built-in tag name
    const uneditedCoinFile = makeMockFile({
      fileName: 'new_drop.mp4',
      folderRelativePath: '金币雨',
      kind: 'video'
    });
    expect(resolveAssetTags(uneditedCoinFile, meta)).toContain('爆金币特效');
    expect(resolveAssetTags(uneditedCoinFile, meta)).not.toContain('金币雨');

    // Default canvas placement preset stays preserved under new tag name
    expect(meta.tagPresets['爆金币特效']?.anchor).toBe('center');
    expect(resolvePresetForTags(['爆金币特效'], meta.tagPresets, meta.tagCatalog).anchor).toBe('center');

    // Custom tag creation + Built-in deletion + Reset built-ins
    const created = createTagInEffectsPoolMeta(meta, {
      name: '高转化钩子',
      group: '自定义',
      color: '#06B6D4'
    });
    meta = created.meta;
    expect(meta.tagCatalog?.some((t) => t.name === '高转化钩子' && !t.builtin)).toBe(true);

    const deleted = deleteTagInEffectsPoolMeta(meta, 'builtin:region_us');
    meta = deleted.meta;
    expect(resolveAssetTags(coinFile, meta)).toEqual(['爆金币特效']);
    expect(meta.deletedBuiltinTagIds).toContain('builtin:region_us');

    // Reset restores all built-ins (names + deleted) while keeping custom tag
    const reset = resetBuiltinTagsInEffectsPoolMeta(meta);
    expect(reset.deletedBuiltinTagIds).toEqual([]);
    expect(reset.tagCatalog?.some((t) => t.id === 'builtin:coin_rain' && t.name === '金币雨')).toBe(true);
    expect(reset.tagCatalog?.some((t) => t.id === 'builtin:region_us' && t.name === '美区')).toBe(true);
    expect(reset.tagCatalog?.some((t) => t.name === '高转化钩子')).toBe(true);
    expect(resolveAssetTags(coinFile, reset)).toEqual(['金币雨']);
  });
});

describe('Media Library V2 Search, Pinyin Initials, Multi-Filter & Sorting', () => {
  const entries = [
    {
      file: makeMockFile({
        fileName: 'PayPal_到账弹窗_透明.mov',
        folderRelativePath: '到账动画',
        fileExtension: 'mov',
        kind: 'video',
        fileSizeBytes: 18_000_000,
        modifiedAt: 3000
      }),
      tags: ['到账动画', '银行到账', '美区', '透明通道'],
      duration: 4.2
    },
    {
      file: makeMockFile({
        fileName: '全屏金币雨爆发_绿幕.mp4',
        folderRelativePath: '金币雨',
        fileExtension: 'mp4',
        kind: 'video',
        fileSizeBytes: 24_000_000,
        modifiedAt: 2000
      }),
      tags: ['金币雨', '绿幕'],
      duration: 5.5
    },
    {
      file: makeMockFile({
        fileName: '巴西PIX银行页面.png',
        folderRelativePath: '银行页面',
        fileExtension: 'png',
        kind: 'image',
        fileSizeBytes: 2_300_000,
        modifiedAt: 4000
      }),
      tags: ['银行页面', '巴西', '透明通道'],
      duration: 0
    },
    {
      file: makeMockFile({
        fileName: '收银叮咚音效.wav',
        folderRelativePath: '到账动画',
        fileExtension: 'wav',
        kind: 'audio',
        fileSizeBytes: 1_100_000,
        modifiedAt: 1000
      }),
      tags: ['银行到账', '音效'],
      duration: 2.1
    }
  ];

  it('computes Mandarin pinyin initials and matches pinyin, #tags, multi-keywords, and highlights', () => {
    expect(toPinyinInitials('金币雨')).toBe('jby');
    expect(toPinyinInitials('到账动画')).toBe('dzdh');
    expect(toPinyinInitials('银行页面')).toBe('yhym');
    expect(toPinyinInitials('透明通道')).toBe('tmtd');
    expect(toPinyinInitials('倒计时')).toBe('djs');
    expect(toPinyinInitials('免责声明')).toBe('mzsm');

    // Pinyin initial & full pinyin search
    expect(matchesMediaSearch(entries[1], 'jby')).toBe(true);
    expect(matchesMediaSearch(entries[1], 'jinbi')).toBe(true);
    expect(matchesMediaSearch(entries[0], 'tmtd')).toBe(true);
    expect(matchesMediaSearch(entries[2], 'bx png')).toBe(true);
    expect(matchesMediaSearch(entries[3], '音频')).toBe(true);

    // Multi-word AND + #tag explicit query
    expect(matchesMediaSearch(entries[0], '#银行到账 mov 美区')).toBe(true);
    expect(matchesMediaSearch(entries[0], '#金币雨 mov')).toBe(false);
    expect(matchesMediaSearch(entries[1], '#jby lvmu')).toBe(true);

    // Highlight segments work for direct & pinyin-initial hits
    const directSegs = buildHighlightSegments('PayPal_到账弹窗', '到账');
    expect(directSegs.some((s) => s.hit && s.text === '到账')).toBe(true);

    const pySegs = buildHighlightSegments('全屏金币雨爆发', 'jby');
    expect(pySegs.some((s) => s.hit && s.text === '金币雨')).toBe(true);
  });

  it('supports section vs folder search scope, tag AND/OR intersection, media type filter, and 4 sort modes', () => {
    // Searching while inside 金币雨 folder automatically searches full section when searchScope='section'
    const fullSecHits = filterMediaEntries(entries, {
      query: 'paypal',
      selectedFolder: '金币雨',
      searchScope: 'section',
      selectedTags: [],
      tagMatchMode: 'all',
      kindFilter: 'all'
    });
    expect(fullSecHits).toHaveLength(1);
    expect(fullSecHits[0].file.fileName).toContain('PayPal');

    // Restricting searchScope='folder' enforces selectedFolder
    const folderOnlyHits = filterMediaEntries(entries, {
      query: 'paypal',
      selectedFolder: '金币雨',
      searchScope: 'folder',
      selectedTags: [],
      tagMatchMode: 'all',
      kindFilter: 'all'
    });
    expect(folderOnlyHits).toHaveLength(0);

    // Tag AND vs OR
    const andHits = filterMediaEntries(entries, {
      query: '',
      selectedFolder: '',
      searchScope: 'section',
      selectedTags: ['银行到账', '透明通道'],
      tagMatchMode: 'all',
      kindFilter: 'all'
    });
    expect(andHits).toHaveLength(1);
    expect(andHits[0].file.fileName).toContain('PayPal');

    const orHits = filterMediaEntries(entries, {
      query: '',
      selectedFolder: '',
      searchScope: 'section',
      selectedTags: ['金币雨', '音效'],
      tagMatchMode: 'any',
      kindFilter: 'all'
    });
    expect(orHits).toHaveLength(2);

    // Kind filter
    const imgOnly = filterMediaEntries(entries, {
      query: '',
      selectedFolder: '',
      searchScope: 'section',
      selectedTags: [],
      tagMatchMode: 'all',
      kindFilter: 'image'
    });
    expect(imgOnly).toHaveLength(1);
    expect(imgOnly[0].file.fileExtension).toBe('png');

    // Sorting by duration, size, modifiedAt, name
    const byDurDesc = sortMediaEntries(entries, 'duration', 'desc');
    expect(byDurDesc[0].duration).toBe(5.5);
    expect(byDurDesc[byDurDesc.length - 1].duration).toBe(0);

    const bySizeAsc = sortMediaEntries(entries, 'size', 'asc');
    expect(bySizeAsc[0].file.fileExtension).toBe('wav');

    const byModDesc = sortMediaEntries(entries, 'modifiedAt', 'desc');
    expect(byModDesc[0].file.fileExtension).toBe('png');
  });
});

describe('Media Library V2 Portable Tags Persistence, File Rename/Move & Real FFmpeg Cover Cache', () => {
  let tmpDir = '';
  let sampleOpaqueMp4 = '';
  let sampleAlphaWebm = '';
  let sampleAlphaPng = '';
  let sampleWav = '';

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dramacut-ml-v2-'));
    sampleOpaqueMp4 = path.join(tmpDir, 'opaque_video.mp4');
    sampleAlphaWebm = path.join(tmpDir, 'alpha_effect.webm');
    sampleAlphaPng = path.join(tmpDir, 'alpha_banner.png');
    sampleWav = path.join(tmpDir, 'sfx_ding.wav');

    // 1. Opaque video with black first 0.2s then bright amber frame
    await runFFmpeg([
      '-f', 'lavfi', '-i', 'color=c=orange:s=360x640:d=1.6:r=24',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', sampleOpaqueMp4
    ]);

    // 2. Transparent WebM video with real alpha channel
    await runFFmpeg([
      '-f', 'lavfi', '-i', 'color=c=0x00FF88@0.5:s=320x180:d=1.2:r=20,format=yuva420p',
      '-c:v', 'libvpx', '-pix_fmt', 'yuva420p', '-auto-alt-ref', '0', '-y', sampleAlphaWebm
    ]);

    // 3. Transparent RGBA PNG image
    await runFFmpeg([
      '-f', 'lavfi', '-i', 'color=c=0x3B82F6@0.6:s=400x160:d=0.1,format=rgba',
      '-frames:v', '1', '-y', sampleAlphaPng
    ]);

    // 4. Real WAV audio tone
    await runFFmpeg([
      '-f', 'lavfi', '-i', 'sine=frequency=880:duration=1.5',
      '-ar', '44100', '-ac', '1', '-y', sampleWav
    ]);
  }, 30000);

  afterAll(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  });

  it('persists tags in .dramacut-tags.json portably across machines, supports batch tag & rename/move migration, and degrades gracefully on read-only path', () => {
    const sharedLibDir = path.join(tmpDir, 'portable-medialib');
    const coinDir = path.join(sharedLibDir, '特效素材', '金币雨');
    const bankDir = path.join(sharedLibDir, '特效素材', '到账动画');
    fs.mkdirSync(coinDir, { recursive: true });
    fs.mkdirSync(bankDir, { recursive: true });

    const f1 = path.join(coinDir, 'coin_a.mp4');
    const f2 = path.join(bankDir, 'banner_b.png');
    fs.copyFileSync(sampleOpaqueMp4, f1);
    fs.copyFileSync(sampleAlphaPng, f2);

    const { ctrl: ctrlA } = makeIsolatedController(tmpDir, 'machine-a', sharedLibDir);
    try {
      ctrlA.refreshMediaLibrary(false);
      // Create custom tag + rename built-in tag + batch tag both assets
      ctrlA.createEffectsTag({ name: '老板推荐', group: '自定义', color: '#EC4899' });
      ctrlA.updateEffectsTag('builtin:coin_rain', { name: '爆金币' });

      ctrlA.batchUpdateEffectsAssetTags({
        assetKeys: ['金币雨/coin_a.mp4', '到账动画/banner_b.png'],
        addTags: ['老板推荐']
      });

      // Verify portable .dramacut-tags.json exists in media library root
      const portableFile = path.join(sharedLibDir, PORTABLE_TAGS_FILENAME);
      expect(fs.existsSync(portableFile)).toBe(true);

      // Rename file and verify tags migrate automatically
      const renamed = ctrlA.renameMediaLibraryFile(f1, 'coin_super');
      expect(path.basename(renamed.newPath)).toBe('coin_super.mp4');
      expect(ctrlA.library.effectsPoolMeta.assetTags['金币雨/coin_super.mp4']).toContain('爆金币');
      expect(ctrlA.library.effectsPoolMeta.assetTags['金币雨/coin_super.mp4']).toContain('老板推荐');
      expect(ctrlA.library.effectsPoolMeta.assetTags['金币雨/coin_a.mp4']).toBeUndefined();

      // Move file to 到账动画 folder and verify tags follow it
      ctrlA.moveMediaLibraryFiles([renamed.newPath], 'effects', '到账动画');
      expect(ctrlA.library.effectsPoolMeta.assetTags['到账动画/coin_super.mp4']).toContain('老板推荐');
      expect(ctrlA.library.effectsPoolMeta.assetTags['金币雨/coin_super.mp4']).toBeUndefined();
    } finally {
      ctrlA.dispose();
    }

    // Open a completely fresh machine (new storageRoot) pointing at the SAME media library folder!
    const { ctrl: ctrlB } = makeIsolatedController(tmpDir, 'machine-b', sharedLibDir);
    try {
      const metaB = normalizeEffectsPoolMeta(ctrlB.library.effectsPoolMeta);
      expect(metaB.tagCatalog?.some((t) => t.id === 'builtin:coin_rain' && t.name === '爆金币')).toBe(true);
      expect(metaB.tagCatalog?.some((t) => t.name === '老板推荐')).toBe(true);
      expect(metaB.assetTags['到账动画/coin_super.mp4']).toContain('老板推荐');
      expect(metaB.assetTags['到账动画/banner_b.png']).toContain('老板推荐');
    } finally {
      ctrlB.dispose();
    }

    // Non-existent / unwritable directory returns false gracefully without throwing
    expect(savePortableEffectsPoolMeta(path.join(tmpDir, 'does-not-exist-root'), defaultEffectsPoolMeta())).toBe(false);
  });

  it('extracts & caches real video JPEG covers, alpha-preserving PNG covers, image dimensions, and audio waveforms', async () => {
    const { ctrl } = makeIsolatedController(tmpDir, 'thumbs-test');
    try {
      const batch = await ctrl.getMediaAssetThumbMetaBatch([
        sampleOpaqueMp4,
        sampleAlphaWebm,
        sampleAlphaPng,
        sampleWav
      ]);

      // 1. Opaque video -> cached .jpg cover + valid dimensions & duration
      const mp4Meta = batch[sampleOpaqueMp4];
      expect(mp4Meta).toBeDefined();
      expect(mp4Meta.kind).toBe('video');
      expect(mp4Meta.width).toBe(360);
      expect(mp4Meta.height).toBe(640);
      expect(mp4Meta.duration).toBeGreaterThan(1.0);
      expect(mp4Meta.hasAlpha).toBe(false);
      expect(mp4Meta.thumbPath && mp4Meta.thumbPath.endsWith('.jpg')).toBe(true);
      expect(mp4Meta.thumbPath && fs.existsSync(mp4Meta.thumbPath)).toBe(true);

      // 2. Transparent WebM -> cached .png cover preserving Alpha!
      const webmMeta = batch[sampleAlphaWebm];
      expect(webmMeta).toBeDefined();
      expect(webmMeta.hasAlpha).toBe(true);
      expect(webmMeta.thumbPath && webmMeta.thumbPath.endsWith('.png')).toBe(true);
      expect(webmMeta.thumbPath && fs.existsSync(webmMeta.thumbPath)).toBe(true);

      // 3. PNG image -> dimensions + hasAlpha
      const pngMeta = batch[sampleAlphaPng];
      expect(pngMeta).toBeDefined();
      expect(pngMeta.kind).toBe('image');
      expect(pngMeta.width).toBe(400);
      expect(pngMeta.height).toBe(160);
      expect(pngMeta.hasAlpha).toBe(true);
      expect(pngMeta.thumbPath && fs.existsSync(pngMeta.thumbPath)).toBe(true);

      // 4. WAV audio -> duration + 36 normalized waveform peaks
      const wavMeta = batch[sampleWav];
      expect(wavMeta).toBeDefined();
      expect(wavMeta.kind).toBe('audio');
      expect(wavMeta.duration).toBeGreaterThan(1.0);
      expect(wavMeta.waveformPeaks).toHaveLength(36);
      expect(wavMeta.waveformPeaks!.every((p) => p >= 0.12 && p <= 1)).toBe(true);

      // 5. Repeat call hits disk cache cleanly
      const cachedSecond = await ctrl.getMediaAssetThumbMeta(sampleOpaqueMp4);
      expect(cachedSecond?.thumbPath).toBe(mp4Meta.thumbPath);
      expect(cachedSecond?.fingerprint).toBe(mp4Meta.fingerprint);
    } finally {
      ctrl.dispose();
    }
  }, 30000);

  it('locks media library import mode to copy (preserving originals) even with legacy move preference', () => {
    const { ctrl, storageRoot } = makeIsolatedController(tmpDir, 'copy-lock');
    try {
      // Simulate legacy preferences.json that persisted "移动（省空间）"
      const prefsFile = path.join(storageRoot, 'preferences.json');
      const rawPrefs = JSON.parse(fs.readFileSync(prefsFile, 'utf8'));
      rawPrefs.mediaImportOperation = '移动（省空间）';
      fs.writeFileSync(prefsFile, JSON.stringify(rawPrefs, null, 2), 'utf8');

      // loadPreferences normalizes back to copy
      expect(loadPreferences(storageRoot).mediaImportOperation).toBe('复制（保留原件）');

      // Calling setMediaImportOperation with move stays locked to copy
      const snapAfterSet = ctrl.setMediaImportOperation('移动（省空间）');
      expect(snapAfterSet.mediaImportOperation).toBe('复制（保留原件）');

      // Ingesting external file ALWAYS copies and preserves source file on disk
      const externalFile = path.join(tmpDir, 'keep_original_fx.png');
      fs.copyFileSync(sampleAlphaPng, externalFile);
      const res = ctrl.ingestPathsToMediaLibrary([externalFile], 'effects', '金币雨');
      expect(res.importedCount).toBe(1);
      expect(fs.existsSync(externalFile)).toBe(true);
      expect(
        res.snapshot.mediaLibrarySnapshot.effects.files.some(
          (f) => f.fileName === 'keep_original_fx.png'
        )
      ).toBe(true);
    } finally {
      ctrl.dispose();
    }
  });

  it('supports fonts as a first-class media library section with categories, copy-import, dedup, fontId remapping, and trash pruning', async () => {
    const { ctrl, mediaLibDir } = makeIsolatedController(tmpDir, 'fonts-section');
    try {
      // 1. Selecting 字体 subfolder auto-normalizes up to media library root
      const fontsDir = path.join(mediaLibDir, '字体');
      expect(normalizeMediaLibraryRoot(fontsDir)).toBe(fs.realpathSync(mediaLibDir));

      // 2. Create nested font category & copy-import a font file (preserving original + deduping repeat)
      const createdCat = ctrl.createMediaCategory('fonts', '英文标题', '');
      expect(createdCat.createdRelPath).toBe('英文标题');
      expect(
        createdCat.snapshot.mediaLibrarySnapshot.fonts.folders.some(
          (f) => f.relativePath === '英文标题'
        )
      ).toBe(true);

      const srcFontPath = path.join(tmpDir, 'Archivo_Condensed-Black.ttf');
      fs.writeFileSync(
        srcFontPath,
        Buffer.concat([
          Buffer.from([0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
          Buffer.from('mock-ttf-binary-content-archivo', 'utf8')
        ])
      );

      const ing1 = ctrl.ingestPathsToMediaLibrary([srcFontPath], 'fonts', '英文标题');
      expect(ing1.importedCount).toBe(1);
      expect(fs.existsSync(srcFontPath)).toBe(true);
      expect(ing1.snapshot.mediaLibrarySnapshot.fonts.files).toHaveLength(1);
      expect(ing1.snapshot.effectsFontsSnapshot.fonts).toHaveLength(1);
      expect(ing1.snapshot.effectsFontsSnapshot.fonts[0].id).toBe(
        '英文标题/Archivo_Condensed-Black.ttf'
      );

      // Re-importing identical file into same folder skips as duplicate
      const ingDup = ctrl.ingestPathsToMediaLibrary([srcFontPath], 'fonts', '英文标题');
      expect(ingDup.importedCount).toBe(0);
      expect(ingDup.skippedCount).toBe(1);
      expect(ingDup.snapshot.mediaLibrarySnapshot.fonts.files).toHaveLength(1);

      // 3. Set custom display alias & bind fontId to a text layer + subtitle config
      const initialFontId = '英文标题/Archivo_Condensed-Black.ttf';
      ctrl.renameEffectsFont(initialFontId, '阿奇沃粗体');
      ctrl.addEffectsBuiltinLayer('text', {
        textVariant: 'title',
        fontId: initialFontId,
        fontLabel: '阿奇沃粗体'
      });
      ctrl.updateEffectsSubtitleConfig({ fontId: initialFontId, fontLabel: '阿奇沃粗体' });

      // 4. Rename font category folder -> remaps .dramacut-fonts.json + text layer + subtitle fontId
      const renamedCat = ctrl.renameMediaCategory('fonts', '英文标题', 'LatinBold');
      expect(renamedCat.renamedRelPath).toBe('LatinBold');
      const afterCatFontId = 'LatinBold/Archivo_Condensed-Black.ttf';
      expect(loadPortableFontsMeta(mediaLibDir)[afterCatFontId]).toBe('阿奇沃粗体');
      expect(loadPortableFontsMeta(mediaLibDir)[initialFontId]).toBeUndefined();
      expect(ctrl.project.effects.layers.some((l) => l.fontId === afterCatFontId)).toBe(true);
      expect(ctrl.project.effects.subtitleConfig?.fontId).toBe(afterCatFontId);

      // 5. Move font file to fonts root -> remaps fontId & alias
      const movedFontFile = renamedCat.snapshot.mediaLibrarySnapshot.fonts.files[0];
      const movedSnap = ctrl.moveMediaLibraryFiles([movedFontFile.path], 'fonts', '');
      const rootFontId = 'Archivo_Condensed-Black.ttf';
      expect(movedSnap.effectsFontsSnapshot.fonts[0].id).toBe(rootFontId);
      expect(loadPortableFontsMeta(mediaLibDir)[rootFontId]).toBe('阿奇沃粗体');
      expect(ctrl.project.effects.layers.some((l) => l.fontId === rootFontId)).toBe(true);

      // 6. Rename font file on disk -> preserves .ttf & remaps fontId + alias
      const curPath = movedSnap.mediaLibrarySnapshot.fonts.files[0].path;
      const renamedFile = ctrl.renameMediaLibraryFile(curPath, 'BrandHeadline');
      const finalFontId = 'BrandHeadline.ttf';
      expect(path.basename(renamedFile.newPath)).toBe(finalFontId);
      expect(loadPortableFontsMeta(mediaLibDir)[finalFontId]).toBe('阿奇沃粗体');
      expect(ctrl.project.effects.layers.some((l) => l.fontId === finalFontId)).toBe(true);
      expect(ctrl.project.effects.subtitleConfig?.fontId).toBe(finalFontId);

      // 7. Searchable font metadata matches displayName, pinyin, and format
      const fontEntries = renamedFile.snapshot.mediaLibrarySnapshot.fonts.files.map((file) => {
        const fontItem = renamedFile.snapshot.effectsFontsSnapshot.fonts.find(
          (f) => f.path === file.path
        );
        return {
          file,
          tags: [],
          displayName: fontItem?.displayName,
          extraSearchTexts: fontItem ? [fontItem.displayName, fontItem.detectedName] : []
        };
      });
      expect(
        filterMediaEntries(fontEntries, {
          query: '阿奇沃',
          selectedFolder: '',
          searchScope: 'section',
          selectedTags: [],
          tagMatchMode: 'all',
          kindFilter: 'all'
        })
      ).toHaveLength(1);
      expect(
        filterMediaEntries(fontEntries, {
          query: 'ttf',
          selectedFolder: '',
          searchScope: 'section',
          selectedTags: [],
          tagMatchMode: 'all',
          kindFilter: 'all'
        })
      ).toHaveLength(1);

      // 8. Trash font file -> syncs both snapshots & prunes .dramacut-fonts.json
      const afterTrash = await ctrl.trashMediaLibraryFiles([renamedFile.newPath]);
      expect(afterTrash.mediaLibrarySnapshot.fonts.files).toHaveLength(0);
      expect(afterTrash.effectsFontsSnapshot.fonts).toHaveLength(0);
      expect(loadPortableFontsMeta(mediaLibDir)[finalFontId]).toBeUndefined();
    } finally {
      ctrl.dispose();
    }
  });
});
