const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

/**
 * Unified cross-platform electron-builder afterPack hook (BUG-071, BUG-072, BUG-080):
 * 1. Verifies bundled FFmpeg/ffprobe/whisper-cli runtime binaries exist and are non-empty.
 * 2. Enforces 0o755 executable bits on macOS/Linux runtime binaries & shared libraries (AppImage safety).
 * 3. Guarantees `预置素材` standard folders are present inside packed Resources.
 * 4. Chains Windows `resedit` icon/metadata patching when cross-building without Wine/Rosetta.
 */
module.exports = async function afterPackCommon(context) {
  const platformName = context.electronPlatformName; // 'darwin' | 'win32' | 'linux'
  const appOutDir = context.appOutDir;
  const productFilename = context.packager?.appInfo?.productFilename || '幕剪';

  const resourcesDir =
    platformName === 'darwin'
      ? path.join(appOutDir, `${productFilename}.app`, 'Contents', 'Resources')
      : path.join(appOutDir, 'resources');

  // 1. Verify bundled runtime binaries exist and are non-empty (BUG-072)
  const allowMissingRuntime = process.env.DRAMACUT_ALLOW_MISSING_RUNTIME === '1';
  const binDir = path.join(resourcesDir, 'runtime', 'bin');
  const exeSuffix = platformName === 'win32' ? '.exe' : '';
  const requiredBins = [
    `ffmpeg${exeSuffix}`,
    `ffprobe${exeSuffix}`,
    `whisper-cli${exeSuffix}`,
    ...(platformName === 'win32' ? ['whisper.dll', 'ggml.dll', 'ggml-base.dll'] : [])
  ];
  const missingOrEmpty = [];

  for (const name of requiredBins) {
    const full = path.join(binDir, name);
    try {
      const st = fs.statSync(full);
      if (!st.isFile() || st.size <= 0) {
        missingOrEmpty.push(name);
      }
    } catch {
      missingOrEmpty.push(name);
    }
  }

  if (missingOrEmpty.length > 0) {
    const msg = `[afterPack] 目标平台 (${platformName}) 打包产物缺少运行时组件：${missingOrEmpty.join(', ')}（目录：${binDir}）。请先运行 npm run fetch:runtime 或设置 DRAMACUT_ALLOW_MISSING_RUNTIME=1 跳过检查。`;
    if (allowMissingRuntime) {
      console.warn(msg);
    } else {
      throw new Error(msg);
    }
  }

  // 2. Enforce 0o755 executable bits on POSIX runtime binaries & libraries (BUG-071)
  if (platformName !== 'win32') {
    for (const sub of ['bin', 'lib']) {
      const dir = path.join(resourcesDir, 'runtime', sub);
      if (!fs.existsSync(dir)) continue;
      for (const entry of fs.readdirSync(dir)) {
        if (entry.startsWith('.')) continue;
        const p = path.join(dir, entry);
        try {
          const lst = fs.lstatSync(p);
          if (lst.isFile()) {
            fs.chmodSync(p, 0o755);
          }
        } catch {
          // ignore non-regular entries
        }
      }
    }
  }

  // 3. Ensure `预置素材` standard folder skeleton always exists in packed Resources (BUG-072)
  const presetsDir = path.join(resourcesDir, '预置素材');
  for (const sub of ['特效素材', '剧情素材', '字体']) {
    fs.mkdirSync(path.join(presetsDir, sub), { recursive: true });
  }

  // 4. Chain pure-JS resedit Windows executable icon/version patcher when enabled (BUG-072)
  if (platformName === 'win32' && process.env.DRAMACUT_USE_RESEDIT === '1') {
    const winResedit = require('./after-pack-win-resedit.cjs');
    await winResedit(context);
  }

  // 5. Sign macOS app cleanly inside-out without deprecated `--deep` or `--identifier` override (BUG-080, QA-P1-18)
  if (platformName === 'darwin' && process.platform === 'darwin') {
    const appPath = path.join(appOutDir, `${productFilename}.app`);
    if (fs.existsSync(appPath)) {
      const configuredIdentity =
        context?.packager?.platformSpecificBuildOptions?.identity;
      const hasOfficialCertEnv = Boolean(process.env.CSC_LINK || process.env.CSC_NAME);

      if (hasOfficialCertEnv && configuredIdentity === null) {
        throw new Error(
          '[afterPack] 检测到正式签名环境变量（CSC_LINK / CSC_NAME），但 electron-builder.yml 中 mac.identity 为 null 会导致跳过签名并产出未签名包。正式签名构建请传入 -c.mac.identity="<证书名>" 覆盖。'
        );
      }

      if (!hasOfficialCertEnv) {
        const signTarget = (target) => {
          execFileSync('codesign', ['--force', '--sign', '-', target], { stdio: 'pipe' });
        };
        try {
          // Clear Finder/macOS extended attributes so codesign never fails with resource fork / detritus errors (QA-P1-18)
          execFileSync('xattr', ['-cr', appPath], { stdio: 'pipe' });
          // 1) Sign bundled runtime dylibs & binaries first
          for (const sub of ['lib', 'bin']) {
            const dir = path.join(resourcesDir, 'runtime', sub);
            if (!fs.existsSync(dir)) continue;
            for (const entry of fs.readdirSync(dir).sort()) {
              if (entry.startsWith('.')) continue;
              const full = path.join(dir, entry);
              const lst = fs.lstatSync(full);
              if (lst.isFile() && !lst.isSymbolicLink()) {
                signTarget(full);
              }
            }
          }
          // 2) Sign inner nested libraries & helper executables before outer Frameworks/Apps
          const frameworksDir = path.join(appPath, 'Contents', 'Frameworks');
          if (fs.existsSync(frameworksDir)) {
            const innerTargets = [
              path.join(frameworksDir, 'Electron Framework.framework', 'Versions', 'A', 'Libraries'),
              path.join(frameworksDir, 'Electron Framework.framework', 'Versions', 'A', 'Helpers'),
              path.join(frameworksDir, 'Squirrel.framework', 'Versions', 'A', 'Resources', 'ShipIt')
            ];
            for (const inner of innerTargets) {
              if (!fs.existsSync(inner)) continue;
              const st = fs.lstatSync(inner);
              if (st.isFile() && !st.isSymbolicLink()) {
                signTarget(inner);
              } else if (st.isDirectory()) {
                for (const subEntry of fs.readdirSync(inner).sort()) {
                  if (subEntry.startsWith('.')) continue;
                  const subFull = path.join(inner, subEntry);
                  const subSt = fs.lstatSync(subFull);
                  if (subSt.isFile() && !subSt.isSymbolicLink()) {
                    signTarget(subFull);
                  }
                }
              }
            }
            const fwEntries = fs.readdirSync(frameworksDir).sort();
            for (const entry of fwEntries) {
              if (entry.endsWith('.dylib')) {
                signTarget(path.join(frameworksDir, entry));
              }
            }
            for (const entry of fwEntries) {
              if (entry.endsWith('.framework') || entry.endsWith('.app')) {
                signTarget(path.join(frameworksDir, entry));
              }
            }
          }
          // 3) Finally sign the outer .app so macOS binds Contents/Info.plist CFBundleIdentifier cleanly
          signTarget(appPath);
        } catch (err) {
          const detail = err && err.stderr ? String(err.stderr) : String(err?.message || err);
          throw new Error(`[afterPack] macOS ad-hoc codesign 失败，已阻断打包避免产出坏签名包：${detail.trim()}`);
        }
      }
    }
  }
};
