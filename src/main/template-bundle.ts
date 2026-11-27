import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  CustomStitchTemplate,
  EffectsMultiLayerTemplate,
  EffectsTextStylePreset,
  Library,
  TemplateBundleAssetEntry,
  TemplateBundleConflictPolicy,
  TemplateBundleExportOptions,
  TemplateBundleExportResult,
  TemplateBundleFontEntry,
  TemplateBundleImportOptions,
  TemplateBundleImportResult,
  TemplateBundleInspectReport,
  TemplateBundleManifest
} from '../shared/types';
import {
  effectsPoolAssetKey,
  normalizeEffectsPoolMeta,
  resolveAssetTags
} from '../shared/effects-v2';
import {
  ensureFontsFolder,
  renameEffectsFontAlias,
  scanEffectsFonts
} from './effects-fonts';
import {
  assetKindFromPath,
  scanSectionMedia,
  sectionAllowedKinds,
  sectionFolderName,
  uniqueDestinationPath
} from './media-library-fs';
import {
  createZipBuffer,
  readZipEntries,
  readZipEntryByName,
  type ZipInputEntry
} from './zip-archive';

const BUNDLE_MANIFEST_FILENAME = 'manifest.json';
const BUNDLE_ASSET_PREFIX = 'bundle://';
const BUNDLE_FONT_PREFIX = 'bundle-font://';
const DEFAULT_IMPORT_SUBFOLDER = '团队模板素材';

function sha256Buffer(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256File(filePath: string): string {
  return sha256Buffer(fs.readFileSync(filePath));
}

function safeRealpath(target: string): string {
  try {
    return fs.realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}

function toPosixRelative(from: string, to: string): string {
  return path.relative(from, to).split(path.sep).join('/');
}

const WINDOWS_RESERVED_STEM_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * Sanitizes a single filename segment so it is safe on both macOS and Windows.
 * Preserves the file extension when truncating long filenames and guards Windows reserved names.
 */
export function sanitizePortableFileName(rawName: string, fallback = 'asset'): string {
  const base = path.basename(rawName || '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim();
  const collapsed = base.replace(/\.+$/, '').trim();
  if (!collapsed || collapsed === '.' || collapsed === '..') {
    return fallback;
  }
  const ext = path.extname(collapsed);
  let stem = ext ? collapsed.slice(0, -ext.length) : collapsed;
  if (!stem) {
    stem = fallback;
  }
  if (WINDOWS_RESERVED_STEM_RE.test(stem)) {
    stem = `_${stem}`;
  }
  const maxStemLen = Math.max(1, 140 - ext.length);
  if (stem.length > maxStemLen) {
    stem = stem.slice(0, maxStemLen);
  }
  return `${stem}${ext}`;
}

/**
 * Sanitizes a POSIX relative folder hint (e.g. "到账动画/美区") against traversal or illegal chars.
 */
function sanitizePortableRelFolder(rawRel?: string): string {
  if (!rawRel) return '';
  const parts = rawRel
    .replace(/\\/g, '/')
    .split('/')
    .map((seg) => seg.trim())
    .filter((seg) => seg && seg !== '.' && seg !== '..')
    .map((seg) => sanitizePortableFileName(seg, ''))
    .filter(Boolean);
  return parts.join('/');
}

function writeBufferAtomicSync(destPath: string, data: Buffer): void {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmpPath, data);
  try {
    fs.renameSync(tmpPath, destPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup
    }
    throw err;
  }
}

function resolveUniqueName(desiredName: string, existingNames: Set<string>): string {
  const trimmed = desiredName.trim() || '导入模板';
  if (!existingNames.has(trimmed)) return trimmed;
  let idx = 1;
  while (existingNames.has(`${trimmed} (导入${idx === 1 ? '' : ` ${idx}`})`)) {
    idx += 1;
  }
  return `${trimmed} (导入${idx === 1 ? '' : ` ${idx}`})`;
}

export function exportTemplateBundle(params: {
  library: Library;
  mediaLibraryRoot: string;
  options: TemplateBundleExportOptions;
}): TemplateBundleExportResult {
  const { library, mediaLibraryRoot, options } = params;
  const destPath = path.resolve(options.destinationPath);

  const allEffects = library.sharedEffectsTemplates ?? [];
  const allStitch = library.sharedStitchTemplates ?? [];
  const allTextStyles = (library.sharedTextStylePresets ?? []).filter((p) => !p.builtin);

  const selectedEffects =
    options.effectsTemplateIDs !== undefined
      ? allEffects.filter((t) => options.effectsTemplateIDs!.includes(t.id))
      : allEffects;
  const selectedStitch =
    options.stitchTemplateIDs !== undefined
      ? allStitch.filter((t) => options.stitchTemplateIDs!.includes(t.id))
      : allStitch;
  const selectedTextStyles =
    options.textStylePresetIDs !== undefined
      ? allTextStyles.filter((p) => options.textStylePresetIDs!.includes(p.id))
      : allTextStyles;

  if (
    selectedEffects.length === 0 &&
    selectedStitch.length === 0 &&
    selectedTextStyles.length === 0
  ) {
    throw new Error('请至少选择 1 个特效模板、拼接模板或文字样式进行打包导出。');
  }

  const effectsPoolMeta = normalizeEffectsPoolMeta(library.effectsPoolMeta);
  const effectsMediaRoot = safeRealpath(
    path.join(path.resolve(mediaLibraryRoot), sectionFolderName('effects'))
  );
  const fontsSnapshot = scanEffectsFonts(mediaLibraryRoot);
  const fontsById = new Map(fontsSnapshot.fonts.map((f) => [f.id, f]));

  const zipEntries: ZipInputEntry[] = [];
  const manifestAssets: TemplateBundleAssetEntry[] = [];
  const manifestFonts: TemplateBundleFontEntry[] = [];
  const assetBySha = new Map<string, TemplateBundleAssetEntry>();
  const fontBySha = new Map<string, TemplateBundleFontEntry>();
  const usedArchivePaths = new Set<string>();
  const missingAssetPaths = new Set<string>();
  const missingFontIds = new Set<string>();

  const allocateArchivePath = (folder: 'assets' | 'fonts', sha256: string, fileName: string): string => {
    const safeName = sanitizePortableFileName(fileName, 'file');
    const prefix = sha256.slice(0, 12);
    let candidate = `${folder}/${prefix}_${safeName}`;
    let n = 2;
    while (usedArchivePaths.has(candidate)) {
      const ext = path.extname(safeName);
      const stem = ext ? safeName.slice(0, -ext.length) : safeName;
      candidate = `${folder}/${prefix}_${stem}_${n}${ext}`;
      n += 1;
    }
    usedArchivePaths.add(candidate);
    return candidate;
  };

  const bundleLocalAsset = (rawPath?: string | null): string | undefined => {
    const trimmed = (rawPath ?? '').trim();
    if (!trimmed) return undefined;
    if (!fs.existsSync(trimmed)) {
      missingAssetPaths.add(trimmed);
      return trimmed;
    }
    let stat: fs.Stats;
    try {
      stat = fs.statSync(trimmed);
      if (!stat.isFile()) {
        missingAssetPaths.add(trimmed);
        return trimmed;
      }
    } catch {
      missingAssetPaths.add(trimmed);
      return trimmed;
    }

    const stdPath = safeRealpath(trimmed);
    const data = fs.readFileSync(stdPath);
    const sha256 = sha256Buffer(data);

    let entry = assetBySha.get(sha256);
    if (!entry) {
      const fileName = path.basename(stdPath);
      const kind = assetKindFromPath(stdPath) ?? 'video';
      let relFolderHint = '';
      let tags: string[] | undefined;
      let verified = false;

      const relToEffects = toPosixRelative(effectsMediaRoot, stdPath);
      if (
        relToEffects &&
        relToEffects !== '..' &&
        !relToEffects.startsWith('../') &&
        !path.isAbsolute(relToEffects)
      ) {
        const dirRel = path.posix.dirname(relToEffects);
        relFolderHint = dirRel === '.' ? '' : dirRel;
        const resolvedTags = resolveAssetTags(
          {
            folderRelativePath: relFolderHint,
            folderLabel: relFolderHint ? path.posix.basename(relFolderHint) : '全部特效',
            fileName,
            kind,
            path: stdPath
          },
          effectsPoolMeta
        );
        if (resolvedTags.length > 0) {
          tags = resolvedTags;
        }
        const assetKey = effectsPoolAssetKey({
          folderRelativePath: relFolderHint,
          fileName,
          path: stdPath
        });
        verified = Boolean(effectsPoolMeta.verifiedAssets[assetKey]);
      }

      const archivePath = allocateArchivePath('assets', sha256, fileName);
      entry = {
        id: sha256.slice(0, 16),
        archivePath,
        originalFileName: fileName,
        sha256,
        sizeBytes: data.length,
        kind,
        ...(relFolderHint ? { relFolderHint } : {}),
        ...(tags ? { tags } : {}),
        ...(verified ? { verified: true } : {})
      };
      assetBySha.set(sha256, entry);
      manifestAssets.push(entry);
      zipEntries.push({ name: archivePath, data });
    }

    return `${BUNDLE_ASSET_PREFIX}${entry.archivePath}`;
  };

  const bundleFontId = (rawFontId?: string | null): string | null | undefined => {
    if (!rawFontId) return rawFontId;
    const cleanId = rawFontId.trim();
    if (!cleanId) return null;
    const fontItem = fontsById.get(cleanId);
    if (!fontItem || !fs.existsSync(fontItem.path)) {
      missingFontIds.add(cleanId);
      return cleanId;
    }
    const data = fs.readFileSync(fontItem.path);
    const sha256 = sha256Buffer(data);

    let entry = fontBySha.get(sha256);
    if (!entry) {
      const archivePath = allocateArchivePath('fonts', sha256, fontItem.fileName);
      entry = {
        archivePath,
        originalFontId: fontItem.id,
        fileName: fontItem.fileName,
        displayName: fontItem.displayName,
        ...(fontItem.customName ? { customName: fontItem.customName } : {}),
        sha256,
        sizeBytes: data.length
      };
      fontBySha.set(sha256, entry);
      manifestFonts.push(entry);
      zipEntries.push({ name: archivePath, data });
    }

    return `${BUNDLE_FONT_PREFIX}${entry.archivePath}`;
  };

  const clonedEffects: EffectsMultiLayerTemplate[] = selectedEffects.map((tpl) => {
    const copy = structuredClone(tpl);
    copy.layers = copy.layers.map((layer) => {
      if (layer.mediaPath) {
        layer.mediaPath = bundleLocalAsset(layer.mediaPath);
      }
      if (layer.audioPath) {
        layer.audioPath = bundleLocalAsset(layer.audioPath);
      }
      if (layer.fontId) {
        layer.fontId = bundleFontId(layer.fontId) ?? null;
      }
      return layer;
    });
    if (copy.subtitleConfig?.fontId) {
      copy.subtitleConfig = {
        ...copy.subtitleConfig,
        fontId: bundleFontId(copy.subtitleConfig.fontId) ?? null
      };
    }
    return copy;
  });

  const clonedStitch: CustomStitchTemplate[] = selectedStitch.map((tpl) => structuredClone(tpl));

  const clonedTextStyles: EffectsTextStylePreset[] = selectedTextStyles.map((preset) => {
    const copy = structuredClone(preset);
    if (copy.style?.fontId) {
      copy.style.fontId = bundleFontId(copy.style.fontId) ?? null;
    }
    return copy;
  });

  const bundleName =
    (options.bundleName ?? '').trim() ||
    path
      .basename(destPath)
      .replace(/\.dramacut-tpl\.zip$/i, '')
      .replace(/\.zip$/i, '') ||
    '团队模板包';

  const manifest: TemplateBundleManifest = {
    schemaVersion: 1,
    appName: 'DramaCut Studio',
    bundleName,
    createdAt: Date.now(),
    sourcePlatform: `${process.platform}-${process.arch}`,
    effectsTemplates: clonedEffects,
    stitchTemplates: clonedStitch,
    textStylePresets: clonedTextStyles,
    tagCatalog: effectsPoolMeta.tagCatalog,
    tagPresets: effectsPoolMeta.tagPresets,
    assets: manifestAssets,
    fonts: manifestFonts
  };

  const manifestBuf = Buffer.from(JSON.stringify(manifest, null, 2), 'utf8');
  const zipBuf = createZipBuffer([
    { name: BUNDLE_MANIFEST_FILENAME, data: manifestBuf, compress: true },
    ...zipEntries
  ]);

  writeBufferAtomicSync(destPath, zipBuf);

  return {
    zipPath: destPath,
    effectsTemplateCount: clonedEffects.length,
    stitchTemplateCount: clonedStitch.length,
    textStylePresetCount: clonedTextStyles.length,
    bundledAssetCount: manifestAssets.length,
    bundledFontCount: manifestFonts.length,
    missingAssetPaths: Array.from(missingAssetPaths),
    missingFontIds: Array.from(missingFontIds),
    fileSizeBytes: zipBuf.length
  };
}

function parseManifestBuffer(buf: Buffer | null): TemplateBundleManifest {
  if (!buf) {
    throw new Error('该压缩包缺少 manifest.json，不是有效的幕剪团队模板包。');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(buf.toString('utf8'));
  } catch {
    throw new Error('模板包 manifest.json 解析失败（文件可能已损坏）。');
  }
  const m = parsed as Partial<TemplateBundleManifest>;
  if (!m || typeof m !== 'object' || m.schemaVersion !== 1 || m.appName !== 'DramaCut Studio') {
    throw new Error('不支持的模板包格式或版本（仅支持幕剪 Studio schemaVersion=1 模板包）。');
  }
  return {
    schemaVersion: 1,
    appName: 'DramaCut Studio',
    bundleName: String(m.bundleName || '团队模板包'),
    createdAt: Number(m.createdAt) || Date.now(),
    sourcePlatform: String(m.sourcePlatform || 'unknown'),
    effectsTemplates: Array.isArray(m.effectsTemplates) ? m.effectsTemplates : [],
    stitchTemplates: Array.isArray(m.stitchTemplates) ? m.stitchTemplates : [],
    textStylePresets: Array.isArray(m.textStylePresets) ? m.textStylePresets : [],
    tagCatalog: Array.isArray(m.tagCatalog) ? m.tagCatalog : undefined,
    tagPresets: m.tagPresets && typeof m.tagPresets === 'object' ? m.tagPresets : undefined,
    assets: Array.isArray(m.assets) ? m.assets : [],
    fonts: Array.isArray(m.fonts) ? m.fonts : []
  };
}

export function inspectTemplateBundle(zipPath: string): TemplateBundleInspectReport {
  const absPath = path.resolve(zipPath);
  if (!fs.existsSync(absPath)) {
    throw new Error('未找到指定的模板包文件。');
  }
  const buf = fs.readFileSync(absPath);
  const manifestBuf = readZipEntryByName(buf, BUNDLE_MANIFEST_FILENAME);
  const manifest = parseManifestBuffer(manifestBuf);

  const totalAssetBytes =
    manifest.assets.reduce((sum, a) => sum + (Number(a.sizeBytes) || 0), 0) +
    manifest.fonts.reduce((sum, f) => sum + (Number(f.sizeBytes) || 0), 0);

  return {
    zipPath: absPath,
    bundleName: manifest.bundleName,
    createdAt: manifest.createdAt,
    sourcePlatform: manifest.sourcePlatform,
    effectsTemplateNames: manifest.effectsTemplates.map((t) => t.name),
    stitchTemplateNames: manifest.stitchTemplates.map((t) => t.name),
    textStylePresetNames: manifest.textStylePresets.map((p) => p.name),
    assetCount: manifest.assets.length,
    fontCount: manifest.fonts.length,
    totalAssetBytes
  };
}

function applyConflictPolicy<T extends { id: string; name: string }>(params: {
  existingList: T[];
  incoming: T;
  policy: TemplateBundleConflictPolicy;
  prepareNewItem: (item: T, resolvedName: string) => T;
}): 'imported' | 'skipped' {
  const { existingList, incoming, policy, prepareNewItem } = params;
  const cleanName = (incoming.name || '导入模板').trim();
  const existingIdx = existingList.findIndex((it) => it.name.trim() === cleanName);

  if (existingIdx < 0) {
    existingList.unshift(prepareNewItem(incoming, cleanName));
    return 'imported';
  }

  if (policy === 'skip') {
    return 'skipped';
  }

  if (policy === 'overwrite') {
    const keepId = existingList[existingIdx].id;
    const replaced = prepareNewItem(incoming, cleanName);
    replaced.id = keepId;
    existingList[existingIdx] = replaced;
    return 'imported';
  }

  // 'rename'
  const existingNames = new Set(existingList.map((it) => it.name.trim()));
  const uniqueName = resolveUniqueName(cleanName, existingNames);
  existingList.unshift(prepareNewItem(incoming, uniqueName));
  return 'imported';
}

export function importTemplateBundle(params: {
  library: Library;
  mediaLibraryRoot: string;
  options: TemplateBundleImportOptions;
}): TemplateBundleImportResult {
  const { library, mediaLibraryRoot, options } = params;
  const absZipPath = path.resolve(options.zipPath);
  if (!fs.existsSync(absZipPath)) {
    throw new Error('未找到指定的模板包文件。');
  }

  const zipBuf = fs.readFileSync(absZipPath);
  const entries = readZipEntries(zipBuf);
  const entryMap = new Map(entries.map((e) => [e.name, e.data]));
  const manifest = parseManifestBuffer(entryMap.get(BUNDLE_MANIFEST_FILENAME) ?? null);

  // Ensure destination library folders exist
  const effectsMediaRoot = path.join(path.resolve(mediaLibraryRoot), sectionFolderName('effects'));
  fs.mkdirSync(effectsMediaRoot, { recursive: true });
  const stdEffectsRoot = safeRealpath(effectsMediaRoot);
  const fontsDir = ensureFontsFolder(mediaLibraryRoot);
  const stdFontsDir = safeRealpath(fontsDir);

  // Index existing effects assets by file size for fast lazy SHA-256 deduplication
  const existingScan = scanSectionMedia({
    rootPath: stdEffectsRoot,
    section: 'effects',
    allowedKinds: sectionAllowedKinds('effects'),
    includeEmptyFolders: false,
    rootTitle: '全部特效'
  });
  const existingBySize = new Map<number, string[]>();
  for (const f of existingScan.files) {
    const bucket = existingBySize.get(f.fileSizeBytes);
    if (bucket) bucket.push(f.path);
    else existingBySize.set(f.fileSizeBytes, [f.path]);
  }
  const shaCacheByPath = new Map<string, string>();
  const existingPathBySha = new Map<string, string>();

  const findExistingAssetBySha = (sizeBytes: number, targetSha: string): string | null => {
    const cached = existingPathBySha.get(targetSha);
    if (cached && fs.existsSync(cached)) return cached;
    const candidates = existingBySize.get(sizeBytes);
    if (!candidates || candidates.length === 0) return null;
    for (const candPath of candidates) {
      let candSha = shaCacheByPath.get(candPath);
      if (!candSha) {
        try {
          candSha = sha256File(candPath);
          shaCacheByPath.set(candPath, candSha);
          existingPathBySha.set(candSha, candPath);
        } catch {
          continue;
        }
      }
      if (candSha === targetSha) return candPath;
    }
    return null;
  };

  // Normalize pool meta so we can merge tags, catalog & presets cleanly
  const poolMeta = normalizeEffectsPoolMeta(library.effectsPoolMeta);

  // 1. Extract or reuse bundled media assets
  const assetUriToLocalPath = new Map<string, string>();
  let importedAssets = 0;
  let reusedAssets = 0;

  for (const asset of manifest.assets) {
    const rawBytes = entryMap.get(asset.archivePath);
    if (!rawBytes) continue;
    const actualSha = sha256Buffer(rawBytes);

    const existingPath = findExistingAssetBySha(rawBytes.length, actualSha);
    let localPath: string;
    if (existingPath) {
      localPath = existingPath;
      reusedAssets += 1;
    } else {
      const safeRelFolder = sanitizePortableRelFolder(asset.relFolderHint) || DEFAULT_IMPORT_SUBFOLDER;
      const targetDir = path.join(stdEffectsRoot, ...safeRelFolder.split('/'));
      fs.mkdirSync(targetDir, { recursive: true });
      const safeFileName = sanitizePortableFileName(asset.originalFileName, `asset_${actualSha.slice(0, 8)}`);
      const destFile = uniqueDestinationPath(targetDir, safeFileName);
      writeBufferAtomicSync(destFile, rawBytes);
      localPath = safeRealpath(destFile);
      existingPathBySha.set(actualSha, localPath);
      importedAssets += 1;
    }

    assetUriToLocalPath.set(`${BUNDLE_ASSET_PREFIX}${asset.archivePath}`, localPath);

    // Attach bundled tags & verified flag if asset had them
    const relFile = toPosixRelative(stdEffectsRoot, localPath);
    const relFolder = path.posix.dirname(relFile) === '.' ? '' : path.posix.dirname(relFile);
    const assetKey = effectsPoolAssetKey({
      folderRelativePath: relFolder,
      fileName: path.posix.basename(relFile),
      path: localPath
    });
    if (Array.isArray(asset.tags) && asset.tags.length > 0) {
      if (!Object.prototype.hasOwnProperty.call(poolMeta.assetTags, assetKey)) {
        poolMeta.assetTags[assetKey] = Array.from(
          new Set(asset.tags.map((t) => String(t).trim()).filter(Boolean))
        );
      }
    }
    if (asset.verified) {
      poolMeta.verifiedAssets[assetKey] = true;
    }
  }

  // 2. Extract or reuse bundled custom fonts
  const existingFonts = scanEffectsFonts(mediaLibraryRoot).fonts;
  const existingFontsBySize = new Map<number, typeof existingFonts>();
  for (const f of existingFonts) {
    const bucket = existingFontsBySize.get(f.fileSizeBytes);
    if (bucket) bucket.push(f);
    else existingFontsBySize.set(f.fileSizeBytes, [f]);
  }
  const fontShaByPath = new Map<string, string>();
  const fontIdBySha = new Map<string, string>();

  const findExistingFontIdBySha = (sizeBytes: number, targetSha: string): string | null => {
    const cached = fontIdBySha.get(targetSha);
    if (cached) return cached;
    const candidates = existingFontsBySize.get(sizeBytes);
    if (!candidates || candidates.length === 0) return null;
    for (const f of candidates) {
      let fSha = fontShaByPath.get(f.path);
      if (!fSha) {
        try {
          fSha = sha256File(f.path);
          fontShaByPath.set(f.path, fSha);
          fontIdBySha.set(fSha, f.id);
        } catch {
          continue;
        }
      }
      if (fSha === targetSha) return f.id;
    }
    return null;
  };

  const fontUriToLocalId = new Map<string, string>();
  let importedFonts = 0;
  let reusedFonts = 0;

  for (const font of manifest.fonts) {
    const rawBytes = entryMap.get(font.archivePath);
    if (!rawBytes) continue;
    const actualSha = sha256Buffer(rawBytes);

    const existingId = findExistingFontIdBySha(rawBytes.length, actualSha);
    let localFontId: string;
    if (existingId) {
      localFontId = existingId;
      reusedFonts += 1;
    } else {
      const safeName = sanitizePortableFileName(font.fileName, `font_${actualSha.slice(0, 8)}.ttf`);
      const destFile = uniqueDestinationPath(stdFontsDir, safeName);
      writeBufferAtomicSync(destFile, rawBytes);
      localFontId = toPosixRelative(stdFontsDir, safeRealpath(destFile));
      fontIdBySha.set(actualSha, localFontId);
      if (font.customName) {
        try {
          renameEffectsFontAlias(mediaLibraryRoot, localFontId, font.customName);
        } catch {
          // non-fatal
        }
      }
      importedFonts += 1;
    }

    fontUriToLocalId.set(`${BUNDLE_FONT_PREFIX}${font.archivePath}`, localFontId);
    if (font.originalFontId) {
      fontUriToLocalId.set(font.originalFontId, localFontId);
    }
  }

  // 3. Merge custom tag definitions & tag placement presets
  if (manifest.tagCatalog && manifest.tagCatalog.length > 0) {
    const existingTagNames = new Set((poolMeta.tagCatalog ?? []).map((t) => t.name));
    const existingTagIds = new Set((poolMeta.tagCatalog ?? []).map((t) => t.id));
    for (const tagDef of manifest.tagCatalog) {
      if (!tagDef?.name || existingTagNames.has(tagDef.name) || existingTagIds.has(tagDef.id)) {
        continue;
      }
      poolMeta.tagCatalog = [...(poolMeta.tagCatalog ?? []), structuredClone(tagDef)];
      existingTagNames.add(tagDef.name);
      existingTagIds.add(tagDef.id);
    }
  }
  if (manifest.tagPresets) {
    for (const [tagName, preset] of Object.entries(manifest.tagPresets)) {
      if (!poolMeta.tagPresets[tagName]) {
        poolMeta.tagPresets[tagName] = structuredClone(preset);
      }
    }
  }
  library.effectsPoolMeta = normalizeEffectsPoolMeta(poolMeta);

  // Helpers to rewrite template references to local paths / local fontIds
  const remapAssetPath = (raw?: string): string | undefined => {
    if (!raw) return raw;
    if (assetUriToLocalPath.has(raw)) {
      return assetUriToLocalPath.get(raw)!;
    }
    if (raw.startsWith(BUNDLE_ASSET_PREFIX)) {
      return '';
    }
    return raw;
  };

  const remapFontId = (raw?: string | null): string | null | undefined => {
    if (!raw) return raw;
    if (fontUriToLocalId.has(raw)) {
      return fontUriToLocalId.get(raw)!;
    }
    if (raw.startsWith(BUNDLE_FONT_PREFIX)) {
      return null;
    }
    return raw;
  };

  // 4. Import Effects templates
  if (!library.sharedEffectsTemplates) library.sharedEffectsTemplates = [];
  let importedEffectsTemplates = 0;
  let skippedEffectsTemplates = 0;
  for (const tpl of manifest.effectsTemplates) {
    const status = applyConflictPolicy({
      existingList: library.sharedEffectsTemplates,
      incoming: tpl,
      policy: options.conflictPolicy,
      prepareNewItem: (raw, resolvedName) => {
        const copy = structuredClone(raw);
        copy.id = crypto.randomUUID().toUpperCase();
        copy.name = resolvedName;
        copy.createdAt = Date.now();
        copy.layers = copy.layers.map((layer) => ({
          ...layer,
          mediaPath: remapAssetPath(layer.mediaPath),
          audioPath: remapAssetPath(layer.audioPath),
          fontId: remapFontId(layer.fontId) ?? null
        }));
        if (copy.subtitleConfig?.fontId) {
          copy.subtitleConfig = {
            ...copy.subtitleConfig,
            fontId: remapFontId(copy.subtitleConfig.fontId) ?? null
          };
        }
        return copy;
      }
    });
    if (status === 'imported') importedEffectsTemplates += 1;
    else skippedEffectsTemplates += 1;
  }

  // 5. Import Stitch templates
  if (!library.sharedStitchTemplates) library.sharedStitchTemplates = [];
  let importedStitchTemplates = 0;
  let skippedStitchTemplates = 0;
  for (const tpl of manifest.stitchTemplates) {
    const status = applyConflictPolicy({
      existingList: library.sharedStitchTemplates,
      incoming: tpl,
      policy: options.conflictPolicy,
      prepareNewItem: (raw, resolvedName) => {
        const copy = structuredClone(raw);
        copy.id = crypto.randomUUID().toUpperCase();
        copy.name = resolvedName;
        copy.updatedAt = Date.now();
        return copy;
      }
    });
    if (status === 'imported') importedStitchTemplates += 1;
    else skippedStitchTemplates += 1;
  }

  // 6. Import Text Style Presets
  if (!library.sharedTextStylePresets) library.sharedTextStylePresets = [];
  let importedTextStylePresets = 0;
  let skippedTextStylePresets = 0;
  for (const preset of manifest.textStylePresets) {
    const status = applyConflictPolicy({
      existingList: library.sharedTextStylePresets,
      incoming: preset,
      policy: options.conflictPolicy,
      prepareNewItem: (raw, resolvedName) => {
        const copy = structuredClone(raw);
        copy.id = crypto.randomUUID().toUpperCase();
        copy.name = resolvedName;
        copy.builtin = false;
        copy.createdAt = Date.now();
        if (copy.style?.fontId) {
          copy.style = {
            ...copy.style,
            fontId: remapFontId(copy.style.fontId) ?? null
          };
        }
        return copy;
      }
    });
    if (status === 'imported') importedTextStylePresets += 1;
    else skippedTextStylePresets += 1;
  }

  return {
    bundleName: manifest.bundleName,
    importedEffectsTemplates,
    skippedEffectsTemplates,
    importedStitchTemplates,
    skippedStitchTemplates,
    importedTextStylePresets,
    skippedTextStylePresets,
    importedAssets,
    reusedAssets,
    importedFonts,
    reusedFonts
  };
}
