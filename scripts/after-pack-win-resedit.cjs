'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { NtExecutable, NtExecutableResource, Data, Resource } = require('resedit');

function parseVersionParts(versionStr) {
  const nums = String(versionStr || '1.0.0')
    .split(/[^0-9]+/)
    .filter(Boolean)
    .map((n) => Math.max(0, Math.min(65535, Number.parseInt(n, 10) || 0)));
  while (nums.length < 4) nums.push(0);
  return nums.slice(0, 4);
}

/**
 * Pure-JS Windows PE icon & version resource patcher (via `resedit`).
 * Used when cross-building Windows packages on Apple Silicon macOS without Wine/Rosetta 2
 * (`win.signAndEditExecutable = false`).
 */
module.exports = async function afterPackWinResedit(context) {
  if (context.electronPlatformName !== 'win32') return;
  const winOpts = context.packager?.platformSpecificBuildOptions || {};
  if (winOpts.signAndEditExecutable !== false) return;

  const appInfo = context.packager.appInfo;
  const exeName = `${appInfo.productFilename}.exe`;
  const exePath = path.join(context.appOutDir, exeName);
  if (!fs.existsSync(exePath)) {
    throw new Error(`[after-pack-win-resedit] Executable not found: ${exePath}`);
  }

  const iconPath =
    (typeof context.packager.getIconPath === 'function' ? await context.packager.getIconPath() : null) ||
    path.resolve(context.packager.projectDir, 'resources', 'icons', 'icon.ico');

  const exeBuffer = fs.readFileSync(exePath);
  const exe = NtExecutable.from(exeBuffer, { ignoreCert: true });
  const res = NtExecutableResource.from(exe);

  const hadIntegrity = res.entries.some((e) => e.type === 'INTEGRITY' && e.id === 'ELECTRONASAR');

  // 1. Replace application icon group
  if (iconPath && fs.existsSync(iconPath)) {
    const iconFile = Data.IconFile.from(fs.readFileSync(iconPath));
    const existingGroups = Resource.IconGroupEntry.fromEntries(res.entries);
    const groupId = existingGroups.length > 0 ? existingGroups[0].id : 1;
    const groupLang = existingGroups.length > 0 ? existingGroups[0].lang : 1033;
    Resource.IconGroupEntry.replaceIconsForResource(
      res.entries,
      groupId,
      groupLang,
      iconFile.icons.map((item) => item.data)
    );
  }

  // 2. Update Windows VersionInfo metadata
  const versionInfos = Resource.VersionInfo.fromEntries(res.entries);
  const vi = versionInfos.length > 0 ? versionInfos[0] : Resource.VersionInfo.createEmpty();
  const existingLangs = vi.getAllLanguagesForStringValues();
  const targetLang = existingLangs.length > 0 ? existingLangs[0] : { lang: 1033, codepage: 1200 };

  const [v1, v2, v3, v4] = parseVersionParts(appInfo.version);
  vi.setFileVersion(v1, v2, v3, v4, targetLang.lang);
  vi.setProductVersion(v1, v2, v3, v4, targetLang.lang);

  const stringValues = {
    FileDescription: appInfo.description || appInfo.productName,
    ProductName: appInfo.productName,
    LegalCopyright: appInfo.copyright || '',
    FileVersion: appInfo.version,
    ProductVersion: `${v1}.${v2}.${v3}.${v4}`,
    InternalName: appInfo.productFilename,
    OriginalFilename: exeName
  };
  if (appInfo.companyName) {
    stringValues.CompanyName = appInfo.companyName;
  }

  vi.setStringValues(targetLang, stringValues, true);
  vi.outputToResourceEntries(res.entries);

  const stillHasIntegrity = res.entries.some((e) => e.type === 'INTEGRITY' && e.id === 'ELECTRONASAR');
  if (hadIntegrity && !stillHasIntegrity) {
    throw new Error('[after-pack-win-resedit] ELECTRONASAR integrity entry was unexpectedly lost.');
  }

  res.outputResource(exe);
  fs.writeFileSync(exePath, Buffer.from(exe.generate()));
  console.log(`  • patched Windows PE icon & version info (resedit)  executablePath=${path.relative(process.cwd(), exePath)}`);
};
