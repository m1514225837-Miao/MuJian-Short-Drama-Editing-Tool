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
import { renameFileWithRetrySync } from './disk-and-secrets';
import {
  ensureFontsFolder,
  isSupportedFontExtension,
  renameEffectsFontAlias,
  scanEffectsFonts
} from './effects-fonts';
import {
  assetKindFromPath,
  resolveConfinedPath,
  scanSectionMedia,
  sectionAllowedKinds,
  sectionFolderName,
  uniqueDestinationPath
} from './media-library-fs';
import {
  createZipBuffer,
  normalizeZipEntryName,
  readZipEntries,
  readZipEntryByName,
  type ZipInputEntry
} from './zip-archive';
import {
  isPlainObject,
  isSensitiveAppMetadataFile,
  isSymlinkPath,
  isUncPath,
  parseJsonStripBom,
  safeFiniteNumber,
  sanitizeLayerIdForFilename,
  validateAudioBufferMagic,
  validateFontBufferMagic,
  validateImageBufferMagic,
  validateVideoBufferMagic
} from './security-utils';

const MAX_TEMPLATE_BUNDLE_FILE_BYTES = 1024 * 1024 * 1024; // 1 GB max archive size
const MAX_TEMPLATE_MANIFEST_BYTES = 16 * 1024 * 1024; // 16 MB max manifest.json size
const MAX_TEMPLATE_IMPORT_TOTAL_BYTES = 1024 * 1024 * 1024; // 1 GB max extracted total

const BUNDLE_MANIFEST_FILENAME = 'manifest.json';
const BUNDLE_ASSET_PREFIX = 'bundle://';
const BUNDLE_FONT_PREFIX = 'bundle-font://';
const DEFAULT_IMPORT_SUBFOLDER = '团队模板素材';

function sha256Buffer(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256File(filePath: string): string {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const chunk = Buffer.allocUnsafe(64 * 1024);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) {
      hash.update(bytesRead === chunk.length ? chunk : chunk.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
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

const WINDOWS_RESERVED_STEM_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

/**
 * Sanitizes a single filename segment so it is safe on both macOS and Windows.
 * Preserves the file extension when truncating long filenames and guards Windows reserved names.
 */
export function sanitizePortableFileName(rawName: string, fallback = 'asset'): string {
  const base = path.basename(rawName || '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim();
  const collapsed = base.replace(/^\.+/, '').replace(/\.+$/, '').trim();
  if (!collapsed || collapsed === '.' || collapsed === '..') {
    return fallback;
  }
  const ext = path.extname(collapsed);
  let stem = ext ? collapsed.slice(0, -ext.length) : collapsed;
  stem = stem.replace(/^\.+/, '').trim();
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
  // Enforce UTF-8 byte ceiling <= 200 bytes so CJK filenames never trigger ENAMETOOLONG on Linux/NAS
  const maxUtf8Bytes = Math.max(8, 200 - Buffer.byteLength(ext, 'utf8'));
  if (Buffer.byteLength(stem, 'utf8') > maxUtf8Bytes) {
    let trimmedStem = '';
    let usedBytes = 0;
    for (const ch of Array.from(stem)) {
      const chBytes = Buffer.byteLength(ch, 'utf8');
      if (usedBytes + chBytes > maxUtf8Bytes) break;
      trimmedStem += ch;
      usedBytes += chBytes;
    }
    stem = trimmedStem.trim() || fallback;
  }
  return `${stem}${ext}`;
}

const MAX_TEMPLATE_REL_FOLDER_DEPTH = 6;

/**
 * Sanitizes a POSIX relative folder hint (e.g. "到账动画/美区") against traversal, dotfiles,
 * excessive nesting depth, or illegal chars (QA-P2-01).
 */
function sanitizePortableRelFolder(rawRel?: string): string {
  if (!rawRel) return '';
  const parts = rawRel
    .replace(/\\/g, '/')
    .split('/')
    .map((seg) => seg.trim())
    .filter((seg) => seg && seg !== '.' && seg !== '..' && !seg.startsWith('.'))
    .map((seg) => sanitizePortableFileName(seg, ''))
    .filter(Boolean)
    .slice(0, MAX_TEMPLATE_REL_FOLDER_DEPTH);
  return parts.join('/');
}

function writeBufferAtomicSync(destPath: string, data: Buffer): void {
  const dir = path.dirname(destPath);
  fs.mkdirSync(dir, { recursive: true });
  // Compact temp filename (20 chars) so near-255B/MAX_PATH destinations never hit ENAMETOOLONG (QA-P3-06)
  const tmpPath = path.join(dir, `.dc.${crypto.randomBytes(6).toString('hex')}.tmp`);
  fs.writeFileSync(tmpPath, data);
  try {
    renameFileWithRetrySync(tmpPath, destPath);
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
  /** Optional access-control predicate to restrict which local asset paths may be bundled (BUG-062). */
  isAllowedAssetPath?: (filePath: string) => boolean;
}): TemplateBundleExportResult {
  const { library, mediaLibraryRoot, options, isAllowedAssetPath } = params;
  const rawDest = String(options.destinationPath ?? '').trim();
  if (!rawDest || rawDest.includes('\0') || isUncPath(rawDest)) {
    throw new Error('模板包导出路径无效或不受支持。');
  }
  const destPath = path.resolve(rawDest);
  if (!/\.zip$/i.test(destPath)) {
    throw new Error('模板包导出路径必须以 .dramacut-tpl.zip 或 .zip 结尾。');
  }
  if (isSymlinkPath(destPath) || isSensitiveAppMetadataFile(destPath)) {
    throw new Error('出于安全限制，不允许覆写符号链接或应用内部数据文件。');
  }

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
  let totalBundledBytes = 0;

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
    if (trimmed.includes('\0') || isUncPath(trimmed) || !fs.existsSync(trimmed)) {
      missingAssetPaths.add(trimmed);
      return '';
    }
    let stat: fs.Stats;
    try {
      stat = fs.statSync(trimmed);
      if (!stat.isFile()) {
        missingAssetPaths.add(trimmed);
        return '';
      }
    } catch {
      missingAssetPaths.add(trimmed);
      return '';
    }

    const stdPath = safeRealpath(trimmed);
    const detectedKind = assetKindFromPath(stdPath);
    // Reject non-media, sensitive app metadata, or unauthorized paths (BUG-062)
    if (
      isSensitiveAppMetadataFile(stdPath) ||
      !detectedKind ||
      detectedKind === 'font' ||
      (isAllowedAssetPath && !isAllowedAssetPath(stdPath))
    ) {
      missingAssetPaths.add(trimmed);
      return '';
    }
    if (totalBundledBytes + stat.size > MAX_TEMPLATE_BUNDLE_FILE_BYTES) {
      throw new Error('模板包内嵌素材总大小超过 1 GB 上限，请减少打包模板数量或剔除超大素材后重试。');
    }
    const data = fs.readFileSync(stdPath);
    const sha256 = sha256Buffer(data);

    let entry = assetBySha.get(sha256);
    if (!entry) {
      totalBundledBytes += data.length;
      if (totalBundledBytes > MAX_TEMPLATE_BUNDLE_FILE_BYTES) {
        throw new Error('模板包内嵌素材总大小超过 1 GB 上限，请减少打包模板数量或剔除超大素材后重试。');
      }
      const fileName = path.basename(stdPath);
      const kind = detectedKind;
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
    const fontStat = fs.statSync(fontItem.path);
    if (totalBundledBytes + fontStat.size > MAX_TEMPLATE_BUNDLE_FILE_BYTES) {
      throw new Error('模板包总大小超过 1 GB 上限，已中止打包。');
    }
    const data = fs.readFileSync(fontItem.path);
    const sha256 = sha256Buffer(data);

    let entry = fontBySha.get(sha256);
    if (!entry) {
      totalBundledBytes += data.length;
      if (totalBundledBytes > MAX_TEMPLATE_BUNDLE_FILE_BYTES) {
        throw new Error('模板包总大小超过 1 GB 上限，已中止打包。');
      }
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
  if (buf.length > MAX_TEMPLATE_MANIFEST_BYTES) {
    throw new Error('模板包 manifest.json 体积超出安全上限，已拒绝解析。');
  }
  let parsed: unknown;
  try {
    parsed = parseJsonStripBom(buf.toString('utf8'));
  } catch {
    throw new Error('模板包 manifest.json 解析失败（文件可能已损坏）。');
  }
  const m = parsed as Partial<TemplateBundleManifest>;
  if (!isPlainObject(m) || m.schemaVersion !== 1 || m.appName !== 'DramaCut Studio') {
    throw new Error('不支持的模板包格式或版本（仅支持幕剪 Studio schemaVersion=1 模板包）。');
  }
  const effectsTemplates = Array.isArray(m.effectsTemplates) ? m.effectsTemplates : [];
  for (const tpl of effectsTemplates) {
    if (!isPlainObject(tpl) || !Array.isArray(tpl.layers)) {
      throw new Error('模板包 manifest.json 中的特效模板结构损坏（缺少 layers 数组）。');
    }
    if (typeof tpl.name !== 'string' || !tpl.name.trim()) {
      throw new Error('模板包 manifest.json 中的特效模板名称无效。');
    }
    if (
      tpl.subtitleConfig !== undefined &&
      tpl.subtitleConfig !== null &&
      (!isPlainObject(tpl.subtitleConfig) ||
        (tpl.subtitleConfig.fontId !== undefined &&
          tpl.subtitleConfig.fontId !== null &&
          typeof tpl.subtitleConfig.fontId !== 'string'))
    ) {
      throw new Error('模板包 manifest.json 中的字幕字体配置损坏。');
    }
    for (const layer of tpl.layers) {
      if (!isPlainObject(layer)) {
        throw new Error('模板包 manifest.json 中的特效图层结构损坏。');
      }
      if (
        layer.fontId !== undefined &&
        layer.fontId !== null &&
        typeof layer.fontId !== 'string'
      ) {
        throw new Error('模板包 manifest.json 中的图层字体字段格式无效。');
      }
      if (
        layer.mediaPath !== undefined &&
        layer.mediaPath !== null &&
        typeof layer.mediaPath !== 'string'
      ) {
        throw new Error('模板包 manifest.json 中的图层素材路径字段无效。');
      }
      if (
        layer.audioPath !== undefined &&
        layer.audioPath !== null &&
        typeof layer.audioPath !== 'string'
      ) {
        throw new Error('模板包 manifest.json 中的图层音频路径字段无效。');
      }
    }
  }
  const stitchTemplates = Array.isArray(m.stitchTemplates) ? m.stitchTemplates : [];
  for (const tpl of stitchTemplates) {
    if (!isPlainObject(tpl) || !Array.isArray(tpl.slots)) {
      throw new Error('模板包 manifest.json 中的拼接模板结构损坏（缺少 slots 数组）。');
    }
    if (typeof tpl.name !== 'string' || !tpl.name.trim()) {
      throw new Error('模板包 manifest.json 中的拼接模板名称无效。');
    }
    if (!tpl.slots.every(isPlainObject)) {
      throw new Error('模板包 manifest.json 中的拼接槽位结构损坏。');
    }
  }
  const textStylePresets = Array.isArray(m.textStylePresets) ? m.textStylePresets : [];
  for (const preset of textStylePresets) {
    if (!isPlainObject(preset) || !isPlainObject(preset.style)) {
      throw new Error('模板包 manifest.json 中的文字样式预设结构损坏。');
    }
    if (typeof preset.name !== 'string' || !preset.name.trim()) {
      throw new Error('模板包 manifest.json 中的文字样式预设名称无效。');
    }
    if (
      preset.style.fontId !== undefined &&
      preset.style.fontId !== null &&
      typeof preset.style.fontId !== 'string'
    ) {
      throw new Error('模板包 manifest.json 中的文字样式字体字段格式无效。');
    }
  }
  return {
    schemaVersion: 1,
    appName: 'DramaCut Studio',
    bundleName: String(m.bundleName || '团队模板包'),
    createdAt: Number(m.createdAt) || Date.now(),
    sourcePlatform: String(m.sourcePlatform || 'unknown'),
    effectsTemplates: effectsTemplates as EffectsMultiLayerTemplate[],
    stitchTemplates: stitchTemplates as CustomStitchTemplate[],
    textStylePresets: textStylePresets as EffectsTextStylePreset[],
    tagCatalog: Array.isArray(m.tagCatalog) ? m.tagCatalog : undefined,
    tagPresets: isPlainObject(m.tagPresets)
      ? (m.tagPresets as TemplateBundleManifest['tagPresets'])
      : undefined,
    assets: Array.isArray(m.assets) ? m.assets : [],
    fonts: Array.isArray(m.fonts) ? m.fonts : []
  };
}

function readBundleZipBufferSafely(rawZipPath: string): { absPath: string; buf: Buffer } {
  if (!rawZipPath || rawZipPath.includes('\0') || isUncPath(rawZipPath)) {
    throw new Error('出于安全限制，不允许从网络共享路径或非法路径读取模板包。');
  }
  const absPath = path.resolve(rawZipPath);
  if (!fs.existsSync(absPath)) {
    throw new Error('未找到指定的模板包文件。');
  }
  const stat = fs.statSync(absPath);
  if (!stat.isFile()) {
    throw new Error('指定的模板包路径不是有效文件。');
  }
  if (stat.size <= 0) {
    throw new Error('模板包文件为空（0 字节）。');
  }
  if (stat.size > MAX_TEMPLATE_BUNDLE_FILE_BYTES) {
    throw new Error('模板包文件体积超过 1GB 安全上限，已拒绝读取。');
  }
  return { absPath, buf: fs.readFileSync(absPath) };
}

export function inspectTemplateBundle(zipPath: string): TemplateBundleInspectReport {
  const { absPath, buf } = readBundleZipBufferSafely(zipPath);
  const manifestBuf = readZipEntryByName(buf, BUNDLE_MANIFEST_FILENAME, {
    maxEntryBytes: MAX_TEMPLATE_MANIFEST_BYTES,
    maxTotalBytes: MAX_TEMPLATE_MANIFEST_BYTES
  });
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
  const { buf: zipBuf } = readBundleZipBufferSafely(options.zipPath);
  // 1. Always read & validate manifest.json FIRST under tight 16MB cap before extracting any payload (BUG-007)
  const manifestBuf = readZipEntryByName(zipBuf, BUNDLE_MANIFEST_FILENAME, {
    maxEntryBytes: MAX_TEMPLATE_MANIFEST_BYTES,
    maxTotalBytes: MAX_TEMPLATE_MANIFEST_BYTES
  });
  const manifest = parseManifestBuffer(manifestBuf);

  // 2. Only extract archive entries explicitly declared in the validated manifest, under strict size/total budgets
  const allowedArchivePaths = new Set<string>();
  for (const a of manifest.assets) {
    if (a && typeof a === 'object' && typeof a.archivePath === 'string' && a.archivePath.trim()) {
      allowedArchivePaths.add(normalizeZipEntryName(a.archivePath));
    }
  }
  for (const f of manifest.fonts) {
    if (f && typeof f === 'object' && typeof f.archivePath === 'string' && f.archivePath.trim()) {
      allowedArchivePaths.add(normalizeZipEntryName(f.archivePath));
    }
  }
  const entries =
    allowedArchivePaths.size > 0
      ? readZipEntries(zipBuf, {
          filter: (name) => allowedArchivePaths.has(name),
          maxEntryBytes: 512 * 1024 * 1024,
          maxTotalBytes: MAX_TEMPLATE_IMPORT_TOTAL_BYTES
        })
      : [];
  const entryMap = new Map(entries.map((e) => [e.name, e.data]));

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

  // Pre-validate all manifest assets & fonts (extensions, paths, SHA-256 integrity) BEFORE writing anything to disk
  const validatedAssets: Array<{
    asset: TemplateBundleAssetEntry;
    normalizedArchivePath: string;
    rawBytes: Buffer;
    actualSha: string;
    safeFileName: string;
  }> = [];
  for (const asset of manifest.assets) {
    if (!asset || typeof asset !== 'object' || typeof asset.archivePath !== 'string') {
      throw new Error('模板包 manifest.json 包含无效的素材条目。');
    }
    const normalizedArchivePath = normalizeZipEntryName(asset.archivePath);
    const rawBytes = entryMap.get(normalizedArchivePath);
    if (!rawBytes) continue;
    if (rawBytes.length <= 0) {
      throw new Error(
        `模板包素材「${asset.originalFileName || normalizedArchivePath}」为空文件（0 字节），已拒绝导入。`
      );
    }
    const actualSha = sha256Buffer(rawBytes);
    const expectedSha = typeof asset.sha256 === 'string' ? asset.sha256.trim().toLowerCase() : '';
    if (expectedSha && actualSha !== expectedSha) {
      throw new Error(
        `模板包素材「${asset.originalFileName || normalizedArchivePath}」SHA-256 校验失败，文件可能已损坏或被篡改。`
      );
    }
    const safeFileName = sanitizePortableFileName(
      asset.originalFileName,
      `asset_${actualSha.slice(0, 8)}`
    );
    const assetKind = assetKindFromPath(safeFileName);
    if (!assetKind || assetKind === 'font') {
      throw new Error(
        `模板包包含不受支持或不安全的素材文件类型「${asset.originalFileName || safeFileName}」，已拒绝导入。`
      );
    }
    if (assetKind === 'image') {
      const magic = validateImageBufferMagic(rawBytes);
      if (!magic.valid) {
        throw new Error(
          `模板包图片素材「${asset.originalFileName || safeFileName}」校验失败：${magic.reason}`
        );
      }
    } else if (assetKind === 'video') {
      const magic = validateVideoBufferMagic(rawBytes);
      if (!magic.valid) {
        throw new Error(
          `模板包视频素材「${asset.originalFileName || safeFileName}」校验失败：${magic.reason}`
        );
      }
    } else if (assetKind === 'audio') {
      const magic = validateAudioBufferMagic(rawBytes);
      if (!magic.valid) {
        throw new Error(
          `模板包音频素材「${asset.originalFileName || safeFileName}」校验失败：${magic.reason}`
        );
      }
    }
    validatedAssets.push({ asset, normalizedArchivePath, rawBytes, actualSha, safeFileName });
  }

  const validatedFonts: Array<{
    font: TemplateBundleFontEntry;
    normalizedArchivePath: string;
    rawBytes: Buffer;
    actualSha: string;
    safeName: string;
  }> = [];
  for (const font of manifest.fonts) {
    if (!font || typeof font !== 'object' || typeof font.archivePath !== 'string') {
      throw new Error('模板包 manifest.json 包含无效的字体条目。');
    }
    const normalizedArchivePath = normalizeZipEntryName(font.archivePath);
    const rawBytes = entryMap.get(normalizedArchivePath);
    if (!rawBytes) continue;
    if (rawBytes.length <= 0) {
      throw new Error(
        `模板包字体「${font.fileName || normalizedArchivePath}」为空文件（0 字节），已拒绝导入。`
      );
    }
    const actualSha = sha256Buffer(rawBytes);
    const expectedSha = typeof font.sha256 === 'string' ? font.sha256.trim().toLowerCase() : '';
    if (expectedSha && actualSha !== expectedSha) {
      throw new Error(
        `模板包字体「${font.fileName || normalizedArchivePath}」SHA-256 校验失败，文件可能已损坏或被篡改。`
      );
    }
    const safeName = sanitizePortableFileName(font.fileName, `font_${actualSha.slice(0, 8)}.ttf`);
    if (!isSupportedFontExtension(path.extname(safeName))) {
      throw new Error(
        `模板包包含不受支持或不安全的字体文件类型「${font.fileName || safeName}」，已拒绝导入。`
      );
    }
    const fontMagic = validateFontBufferMagic(rawBytes);
    if (!fontMagic.valid) {
      throw new Error(
        `模板包字体「${font.fileName || safeName}」校验失败：${fontMagic.reason}`
      );
    }
    validatedFonts.push({ font, normalizedArchivePath, rawBytes, actualSha, safeName });
  }

  // Normalize pool meta so we can merge tags, catalog & presets cleanly
  const poolMeta = normalizeEffectsPoolMeta(library.effectsPoolMeta);

  // Track newly written files so we can roll back cleanly if import fails mid-way
  const writtenFiles: string[] = [];

  // When conflictPolicy === 'skip', pre-compute which templates/presets will actually be imported
  // so fully skipped templates never pollute local disk with unused assets/fonts or stale tags (QA-P2-01)
  const existingEffectsNames = new Set((library.sharedEffectsTemplates ?? []).map((t) => t.name.trim()));
  const existingTextNames = new Set((library.sharedTextStylePresets ?? []).map((t) => t.name.trim()));
  const willImportEffectsTemplates =
    options.conflictPolicy === 'skip'
      ? manifest.effectsTemplates.filter((t) => !existingEffectsNames.has(t.name.trim()))
      : manifest.effectsTemplates;
  const willImportTextPresets =
    options.conflictPolicy === 'skip'
      ? manifest.textStylePresets.filter((p) => !existingTextNames.has(p.name.trim()))
      : manifest.textStylePresets;
  const filterBySkipPolicy =
    options.conflictPolicy === 'skip' &&
    manifest.effectsTemplates.length + manifest.stitchTemplates.length + manifest.textStylePresets.length > 0;
  const neededAssetRefs = new Set<string>();
  const neededFontRefs = new Set<string>();
  if (filterBySkipPolicy) {
    for (const tpl of willImportEffectsTemplates) {
      for (const l of tpl.layers) {
        if (typeof l.mediaPath === 'string' && l.mediaPath) neededAssetRefs.add(l.mediaPath);
        if (typeof l.audioPath === 'string' && l.audioPath) neededAssetRefs.add(l.audioPath);
        if (typeof l.fontId === 'string' && l.fontId) neededFontRefs.add(l.fontId);
      }
      if (typeof tpl.subtitleConfig?.fontId === 'string' && tpl.subtitleConfig.fontId) {
        neededFontRefs.add(tpl.subtitleConfig.fontId);
      }
    }
    for (const p of willImportTextPresets) {
      if (typeof p.style?.fontId === 'string' && p.style.fontId) {
        neededFontRefs.add(p.style.fontId);
      }
    }
  }

  try {
    // 1. Extract or reuse bundled media assets
    const assetUriToLocalPath = new Map<string, string>();
    let importedAssets = 0;
    let reusedAssets = 0;

    for (const { asset, normalizedArchivePath, rawBytes, actualSha, safeFileName } of validatedAssets) {
      const unneededBySkipPolicy =
        filterBySkipPolicy &&
        !neededAssetRefs.has(`${BUNDLE_ASSET_PREFIX}${asset.archivePath}`) &&
        !neededAssetRefs.has(`${BUNDLE_ASSET_PREFIX}${normalizedArchivePath}`);
      const existingPath = findExistingAssetBySha(rawBytes.length, actualSha);
      let localPath: string;
      if (existingPath) {
        localPath = existingPath;
        reusedAssets += 1;
        if (unneededBySkipPolicy) {
          continue;
        }
      } else {
        if (unneededBySkipPolicy) {
          // Do not extract unused assets onto disk when referencing templates were skipped (QA-P2-01)
          continue;
        }
        const safeRelFolder = sanitizePortableRelFolder(asset.relFolderHint) || DEFAULT_IMPORT_SUBFOLDER;
        // Confine relative folder strictly inside stdEffectsRoot to block symlink traversal escapes (QA-P2-01)
        const targetDir = resolveConfinedPath(stdEffectsRoot, safeRelFolder, { allowRoot: true });
        fs.mkdirSync(targetDir, { recursive: true });
        const destFile = uniqueDestinationPath(targetDir, safeFileName);
        writeBufferAtomicSync(destFile, rawBytes);
        writtenFiles.push(destFile);
        localPath = safeRealpath(destFile);
        existingPathBySha.set(actualSha, localPath);
        importedAssets += 1;
      }

      assetUriToLocalPath.set(`${BUNDLE_ASSET_PREFIX}${asset.archivePath}`, localPath);
      assetUriToLocalPath.set(`${BUNDLE_ASSET_PREFIX}${normalizedArchivePath}`, localPath);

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
    const pendingFontAliases: Array<{ fontId: string; alias: string }> = [];
    let importedFonts = 0;
    let reusedFonts = 0;

    for (const { font, normalizedArchivePath, rawBytes, actualSha, safeName } of validatedFonts) {
      const unneededBySkipPolicy =
        filterBySkipPolicy &&
        !neededFontRefs.has(`${BUNDLE_FONT_PREFIX}${font.archivePath}`) &&
        !neededFontRefs.has(`${BUNDLE_FONT_PREFIX}${normalizedArchivePath}`) &&
        !(font.originalFontId && neededFontRefs.has(font.originalFontId));
      const existingId = findExistingFontIdBySha(rawBytes.length, actualSha);
      let localFontId: string;
      if (existingId) {
        localFontId = existingId;
        reusedFonts += 1;
        if (unneededBySkipPolicy) {
          continue;
        }
      } else {
        if (unneededBySkipPolicy) {
          // Do not extract unused fonts onto disk when referencing templates were skipped (QA-P2-01)
          continue;
        }
        const destFile = uniqueDestinationPath(stdFontsDir, safeName);
        writeBufferAtomicSync(destFile, rawBytes);
        writtenFiles.push(destFile);
        localFontId = toPosixRelative(stdFontsDir, safeRealpath(destFile));
        fontIdBySha.set(actualSha, localFontId);
        if (typeof font.customName === 'string' && font.customName.trim()) {
          // Defer writing `.dramacut-fonts.json` until after all templates stage cleanly (BUG-007)
          pendingFontAliases.push({ fontId: localFontId, alias: font.customName });
        }
        importedFonts += 1;
      }

      fontUriToLocalId.set(`${BUNDLE_FONT_PREFIX}${font.archivePath}`, localFontId);
      fontUriToLocalId.set(`${BUNDLE_FONT_PREFIX}${normalizedArchivePath}`, localFontId);
      if (font.originalFontId) {
        fontUriToLocalId.set(font.originalFontId, localFontId);
      }
    }

    // 3. Merge custom tag definitions & tag placement presets (skip when all effects templates are skipped — QA-P2-01)
    if (!filterBySkipPolicy || willImportEffectsTemplates.length > 0) {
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
    }

    // Helpers to rewrite template references to local paths / local fontIds
    const remapAssetPath = (raw?: string): string | undefined => {
      if (!raw) return raw;
      if (assetUriToLocalPath.has(raw)) {
        return assetUriToLocalPath.get(raw)!;
      }
      // Never retain arbitrary local paths from untrusted template manifests
      return '';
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

    // Stage library mutations on cloned arrays and commit atomically once all succeed
    const nextEffectsTemplates = [...(library.sharedEffectsTemplates ?? [])];
    let importedEffectsTemplates = 0;
    let skippedEffectsTemplates = 0;
    for (const tpl of manifest.effectsTemplates) {
      const status = applyConflictPolicy({
        existingList: nextEffectsTemplates,
        incoming: tpl,
        policy: options.conflictPolicy,
        prepareNewItem: (raw, resolvedName) => {
          const copy = structuredClone(raw);
          copy.id = crypto.randomUUID().toUpperCase();
          copy.name = resolvedName;
          copy.createdAt = Date.now();
          copy.layers = copy.layers.map((layer, layerIdx) => {
            const safeLayer = {
              ...layer,
              // Re-sign/sanitize layer.id on import to prevent path injection in export temp filenames (BUG-007)
              id: sanitizeLayerIdForFilename(
                typeof layer.id === 'string' && /^[A-Za-z0-9_-]{1,48}$/.test(layer.id)
                  ? layer.id
                  : crypto.randomUUID().toUpperCase(),
                layerIdx
              ),
              zIndex: Math.round(safeFiniteNumber(layer.zIndex, layerIdx + 1, -1000, 10000)),
              x: safeFiniteNumber(layer.x, 50, -50, 150),
              y: safeFiniteNumber(layer.y, 50, -50, 150),
              width: safeFiniteNumber(layer.width, 40, 1, 200),
              height: safeFiniteNumber(layer.height, 40, 1, 200),
              scale: safeFiniteNumber(layer.scale, 1, 0.05, 10),
              opacity: safeFiniteNumber(layer.opacity, 1, 0, 1),
              startOffset: safeFiniteNumber(layer.startOffset, 0, 0, 14400),
              duration: safeFiniteNumber(layer.duration, 3, 0.05, 14400),
              ...(layer.playbackRate !== undefined
                ? { playbackRate: safeFiniteNumber(layer.playbackRate, 1, 0.25, 4) }
                : {}),
              ...(layer.animDuration !== undefined
                ? { animDuration: safeFiniteNumber(layer.animDuration, 0.35, 0.05, 5) }
                : {}),
              ...(layer.mediaVolume !== undefined
                ? { mediaVolume: safeFiniteNumber(layer.mediaVolume, 1, 0, 2) }
                : {}),
              ...(layer.audioVolume !== undefined
                ? { audioVolume: safeFiniteNumber(layer.audioVolume, 1, 0, 2) }
                : {}),
              ...(layer.fadeInDuration !== undefined
                ? { fadeInDuration: safeFiniteNumber(layer.fadeInDuration, 0, 0, 30) }
                : {}),
              ...(layer.fadeOutDuration !== undefined
                ? { fadeOutDuration: safeFiniteNumber(layer.fadeOutDuration, 0, 0, 30) }
                : {}),
              ...(layer.mediaTrimStart !== undefined
                ? { mediaTrimStart: safeFiniteNumber(layer.mediaTrimStart, 0, 0, 14400) }
                : {}),
              ...(layer.mediaTrimEnd != null
                ? { mediaTrimEnd: safeFiniteNumber(layer.mediaTrimEnd, 0, 0, 14400) }
                : {}),
              ...(layer.maskIntensity !== undefined
                ? { maskIntensity: safeFiniteNumber(layer.maskIntensity, 16, 4, 64) }
                : {}),
              ...(layer.fontSize !== undefined
                ? { fontSize: safeFiniteNumber(layer.fontSize, 48, 8, 400) }
                : {}),
              ...(layer.strokeWidth !== undefined
                ? { strokeWidth: safeFiniteNumber(layer.strokeWidth, 4, 0, 60) }
                : {}),
              ...(layer.shadowBlur !== undefined
                ? { shadowBlur: safeFiniteNumber(layer.shadowBlur, 4, 0, 60) }
                : {}),
              ...(layer.bgAlpha !== undefined
                ? { bgAlpha: safeFiniteNumber(layer.bgAlpha, 0.5, 0, 1) }
                : {}),
              ...(layer.bgRadius !== undefined
                ? { bgRadius: safeFiniteNumber(layer.bgRadius, 8, 0, 200) }
                : {}),
              ...(layer.letterSpacing !== undefined
                ? { letterSpacing: safeFiniteNumber(layer.letterSpacing, 0, -20, 100) }
                : {}),
              ...(layer.lineHeight !== undefined
                ? { lineHeight: safeFiniteNumber(layer.lineHeight, 1.25, 0.8, 3) }
                : {}),
              ...(Array.isArray(layer.keyframes)
                ? {
                    // Filter out malformed/null keyframe entries before sanitizing fields (QA-P2-01)
                    keyframes: layer.keyframes
                      .slice(0, 200)
                      .filter((kf): kf is NonNullable<typeof kf> => isPlainObject(kf))
                      .map((kf) => ({
                        ...kf,
                        time: safeFiniteNumber(kf.time, 0, 0, 14400),
                        x: safeFiniteNumber(kf.x, 50, -50, 150),
                        y: safeFiniteNumber(kf.y, 50, -50, 150),
                        width: safeFiniteNumber(kf.width, 40, 1, 200),
                        height: safeFiniteNumber(kf.height, 40, 1, 200),
                        scale: safeFiniteNumber(kf.scale, 1, 0.05, 10),
                        opacity: safeFiniteNumber(kf.opacity, 1, 0, 1)
                      }))
                  }
                : {}),
              mediaPath: remapAssetPath(layer.mediaPath),
              audioPath: remapAssetPath(layer.audioPath),
              fontId: remapFontId(layer.fontId) ?? null
            };
            return safeLayer;
          });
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

    const nextStitchTemplates = [...(library.sharedStitchTemplates ?? [])];
    let importedStitchTemplates = 0;
    let skippedStitchTemplates = 0;
    for (const tpl of manifest.stitchTemplates) {
      const status = applyConflictPolicy({
        existingList: nextStitchTemplates,
        incoming: tpl,
        policy: options.conflictPolicy,
        prepareNewItem: (raw, resolvedName) => {
          const copy = structuredClone(raw);
          copy.id = crypto.randomUUID().toUpperCase();
          copy.name = resolvedName;
          copy.createdAt =
            typeof copy.createdAt === 'number' && Number.isFinite(copy.createdAt)
              ? copy.createdAt
              : Date.now();
          copy.updatedAt = Date.now();
          return copy;
        }
      });
      if (status === 'imported') importedStitchTemplates += 1;
      else skippedStitchTemplates += 1;
    }

    const nextTextStylePresets = [...(library.sharedTextStylePresets ?? [])];
    let importedTextStylePresets = 0;
    let skippedTextStylePresets = 0;
    for (const preset of manifest.textStylePresets) {
      const status = applyConflictPolicy({
        existingList: nextTextStylePresets,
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

    // Apply deferred font aliases only after all staging succeeds so failures never leave orphan metadata
    for (const { fontId, alias } of pendingFontAliases) {
      try {
        renameEffectsFontAlias(mediaLibraryRoot, fontId, alias);
      } catch {
        // non-fatal
      }
    }

    // Commit staged mutations to library
    library.effectsPoolMeta = normalizeEffectsPoolMeta({
      ...poolMeta,
      updatedAt: Date.now()
    });
    library.sharedEffectsTemplates = nextEffectsTemplates;
    library.sharedStitchTemplates = nextStitchTemplates;
    library.sharedTextStylePresets = nextTextStylePresets;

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
  } catch (err) {
    for (const fp of writtenFiles) {
      try {
        if (fs.existsSync(fp)) fs.unlinkSync(fp);
      } catch {
        // ignore rollback cleanup failure
      }
    }
    throw err;
  }
}
