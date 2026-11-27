import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function run(cmd, args, options = {}) {
  const res = spawnSync(cmd, args, {
    cwd: ROOT,
    stdio: 'inherit',
    ...options
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

function hasRosetta2() {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') return true;
  try {
    execFileSync('pkgutil', ['--pkg-info', 'com.apple.pkg.RosettaUpdateAuto'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function findHomebrewNsis() {
  const candidates = [
    { bin: '/opt/homebrew/bin/makensis', share: '/opt/homebrew/share/nsis' },
    { bin: '/usr/local/bin/makensis', share: '/usr/local/share/nsis' }
  ];
  for (const c of candidates) {
    if (fs.existsSync(c.bin) && fs.existsSync(c.share)) {
      return c;
    }
  }
  return null;
}

function findCachedElevateExe() {
  const cacheRoot = path.join(os.homedir(), 'Library', 'Caches', 'electron-builder', 'nsis');
  if (!fs.existsSync(cacheRoot)) return null;
  for (const entry of fs.readdirSync(cacheRoot)) {
    const candidate = path.join(cacheRoot, entry, 'elevate.exe');
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function prepareArm64NsisDir(brewNsis) {
  const mergedDir = path.join(os.tmpdir(), 'dramacut-nsis-arm64');
  fs.rmSync(mergedDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(mergedDir, 'mac'), { recursive: true });

  for (const item of ['Contrib', 'Include', 'Plugins', 'Stubs', 'nsisconf.nsh']) {
    const src = path.join(brewNsis.share, item);
    const dst = path.join(mergedDir, item);
    if (fs.existsSync(src)) {
      fs.symlinkSync(src, dst);
    }
  }
  fs.symlinkSync(brewNsis.bin, path.join(mergedDir, 'mac', 'makensis'));

  const elevateSrc = findCachedElevateExe();
  let hasElevate = false;
  if (elevateSrc) {
    fs.copyFileSync(elevateSrc, path.join(mergedDir, 'elevate.exe'));
    hasElevate = true;
  }

  return { mergedDir, hasElevate };
}

function checkWinRuntime() {
  const binDir = path.join(ROOT, 'resources', 'runtime', 'win32-x64', 'bin');
  const required = ['ffmpeg.exe', 'ffprobe.exe', 'whisper-cli.exe'];
  const missing = required.filter((name) => !fs.existsSync(path.join(binDir, name)));
  if (missing.length > 0) {
    console.warn(`[dist:win] 警告：${binDir} 缺少 Windows 运行时组件：${missing.join(', ')}`);
    console.warn('[dist:win] 如需完整剪辑与离线语音转录功能，请先运行：npm run fetch:runtime -- --platform win32-x64');
  }
}

function main() {
  const extraArgs = process.argv.slice(2);
  const skipBuild = extraArgs.includes('--skip-build');
  const builderExtraArgs = extraArgs.filter((arg) => arg !== '--skip-build');

  checkWinRuntime();

  if (!skipBuild) {
    const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    run(npmBin, ['run', 'build']);
  }

  const builderBin = path.join(
    ROOT,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'electron-builder.cmd' : 'electron-builder'
  );

  const args = ['--win', 'nsis', 'portable', '--x64', ...builderExtraArgs];
  const env = { ...process.env };

  // On Apple Silicon macOS without Rosetta 2 (or when Homebrew ARM64 makensis is present),
  // bypass Intel x86_64 wine64/makensis by using pure-JS resedit + native ARM64 makensis.
  if (process.platform === 'darwin' && process.arch === 'arm64' && !hasRosetta2()) {
    const brewNsis = findHomebrewNsis();
    if (!brewNsis) {
      console.error('[dist:win] 当前 Apple Silicon Mac 未安装 Rosetta 2，也未检测到 Homebrew makensis。');
      console.error('[dist:win] 请任选其一：');
      console.error('  1) brew install makensis（推荐，纯 ARM64 原生构建，无需 Rosetta 2 和 Wine）');
      console.error('  2) softwareupdate --install-rosetta --agree-to-license');
      process.exit(1);
    }
    const { mergedDir, hasElevate } = prepareArm64NsisDir(brewNsis);
    env.ELECTRON_BUILDER_NSIS_DIR = mergedDir;
    args.push('-c.win.signAndEditExecutable=false');
    args.push('-c.nsis.warningsAsErrors=false');
    args.push('-c.portable.warningsAsErrors=false');
    args.push(`-c.afterPack=${path.join(ROOT, 'scripts', 'after-pack-win-resedit.cjs')}`);
    if (!hasElevate) {
      args.push('-c.nsis.packElevateHelper=false');
    }
    console.log(`[dist:win] 检测到 Apple Silicon Mac（无 Rosetta 2），自动启用 ARM64 原生 makensis + resedit 方案。`);
  }

  run(builderBin, args, { env });
}

main();
