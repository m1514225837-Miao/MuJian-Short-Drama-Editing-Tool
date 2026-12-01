import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { generateAllIcons } from './generate-icons.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const NEW_ROOT = path.resolve(__dirname, '..');
const LEGACY_ROOT = path.resolve(NEW_ROOT, '..', '短剧工具');

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function copyTree(srcDir, dstDir, filterFn = () => true) {
  if (!fs.existsSync(srcDir)) return 0;
  ensureDir(dstDir);
  let count = 0;
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const src = path.join(srcDir, entry.name);
    const dst = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      ensureDir(dst);
      count += copyTree(src, dst, filterFn);
    } else if (entry.isFile() && filterFn(entry.name)) {
      fs.copyFileSync(src, dst);
      count += 1;
    }
  }
  return count;
}

function setup() {
  // 1. Runtime placeholders for all cross-platform targets
  for (const target of ['darwin-arm64', 'darwin-x64', 'win32-x64', 'linux-x64']) {
    const targetDir = path.join(NEW_ROOT, 'resources', 'runtime', target);
    ensureDir(targetDir);
    fs.writeFileSync(path.join(targetDir, '.gitkeep'), '');
  }

  // 2. Copy darwin-arm64 FFmpeg / FFprobe / whisper-cli + dylibs from sibling legacy app (read-only)
  const legacyMacOS = path.join(LEGACY_ROOT, '交付', '幕剪.app', 'Contents', 'MacOS');
  const darwinBinDst = path.join(NEW_ROOT, 'resources', 'runtime', 'darwin-arm64', 'bin');
  const darwinLibDst = path.join(NEW_ROOT, 'resources', 'runtime', 'darwin-arm64', 'lib');
  if (fs.existsSync(path.join(legacyMacOS, 'bin'))) {
    ensureDir(darwinBinDst);
    ensureDir(darwinLibDst);
    for (const tool of ['ffmpeg', 'ffprobe', 'whisper-cli']) {
      const src = path.join(legacyMacOS, 'bin', tool);
      const dst = path.join(darwinBinDst, tool);
      if (fs.existsSync(src)) {
        fs.copyFileSync(src, dst);
        fs.chmodSync(dst, 0o755);
      }
    }
    const legacyLib = path.join(legacyMacOS, 'lib');
    if (fs.existsSync(legacyLib)) {
      for (const f of fs.readdirSync(legacyLib)) {
        if (f.startsWith('.')) continue;
        const src = path.join(legacyLib, f);
        const dst = path.join(darwinLibDst, f);
        if (fs.statSync(src).isFile()) {
          fs.copyFileSync(src, dst);
          fs.chmodSync(dst, 0o755);
        }
      }
    }
    if (process.platform === 'darwin') {
      for (const file of fs.readdirSync(darwinLibDst)) {
        if (file.startsWith('.')) continue;
        const p = path.join(darwinLibDst, file);
        if (fs.lstatSync(p).isFile()) {
          execFileSync('codesign', ['--force', '--sign', '-', p], { stdio: 'ignore' });
        }
      }
      for (const file of fs.readdirSync(darwinBinDst)) {
        if (file.startsWith('.')) continue;
        const p = path.join(darwinBinDst, file);
        if (fs.lstatSync(p).isFile()) {
          execFileSync('codesign', ['--force', '--sign', '-', p], { stdio: 'ignore' });
        }
      }
    }
    console.log('Copied darwin-arm64 runtime binaries & dylibs from:', legacyMacOS);
  } else {
    console.warn('Warning: legacy darwin-arm64 runtime not found at', legacyMacOS);
  }

  // 3. Copy third-party licenses
  const legacyLicenses = path.join(LEGACY_ROOT, '交付', '幕剪.app', 'Contents', 'Resources', '第三方许可');
  const licenseCount = copyTree(legacyLicenses, path.join(NEW_ROOT, 'resources', '第三方许可'));
  console.log(`Synced ${licenseCount} third-party license files.`);

  // 4. Ensure bundled preset directory structure + copy any non-doc assets
  const presetRoot = path.join(NEW_ROOT, 'resources', '预置素材');
  ensureDir(path.join(presetRoot, '剧情素材'));
  for (const sub of ['金币雨', '倒计时', '到账动画', '银行页面', '钱包']) {
    ensureDir(path.join(presetRoot, '特效素材', sub));
  }
  const legacyPresets = path.join(LEGACY_ROOT, '预置素材');
  const presetCount = copyTree(legacyPresets, presetRoot, (name) => {
    const lower = name.toLowerCase();
    return !lower.endsWith('.txt') && !lower.endsWith('.md');
  });
  console.log(`Synced ${presetCount} preset media files into resources/预置素材.`);

  // 5. Generate cross-platform icons (PNG + ICO + ICNS)
  const iconDir = generateAllIcons();
  console.log('Generated app icons:', iconDir);

  // 6. Verify bundled darwin-arm64 binaries if on darwin arm64
  if (process.platform === 'darwin' && process.arch === 'arm64' && fs.existsSync(path.join(darwinBinDst, 'ffmpeg'))) {
    const ffOut = execFileSync(path.join(darwinBinDst, 'ffmpeg'), ['-version'], { encoding: 'utf8' });
    console.log('Verified ffmpeg:', ffOut.split(/\r?\n/)[0]);
    const whisperBin = path.join(darwinBinDst, 'whisper-cli');
    if (fs.existsSync(whisperBin)) {
      try {
        execFileSync(whisperBin, ['-h'], { stdio: 'pipe' });
        console.log('Verified whisper-cli.');
      } catch (err) {
        if (err && typeof err === 'object' && 'status' in err && err.status != null && !('signal' in err && err.signal)) {
          console.log('Verified whisper-cli (usage exit code).');
        } else {
          console.warn('Warning: whisper-cli failed to execute:', err instanceof Error ? err.message : String(err));
        }
      }
    }
  }
}

setup();
