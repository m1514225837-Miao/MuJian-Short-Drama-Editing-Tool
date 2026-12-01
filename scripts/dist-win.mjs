import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function run(cmd, args, options = {}) {
  // Always run with shell: false so Windows workspace paths containing spaces never break (BUG-072)
  const res = spawnSync(cmd, args, {
    cwd: ROOT,
    stdio: 'inherit',
    shell: false,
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
  const mergedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dramacut-nsis-arm64-'));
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

function hasWine() {
  if (process.platform === 'win32') return true;
  for (const bin of ['wine64', 'wine']) {
    try {
      const res = spawnSync(bin, ['--version'], { stdio: 'ignore', shell: false });
      if (!res.error && res.status === 0) return true;
    } catch {
      // ignore
    }
  }
  return false;
}

function checkWinRuntime(allowMissing = false) {
  const binDir = path.join(ROOT, 'resources', 'runtime', 'win32-x64', 'bin');
  const required = ['ffmpeg.exe', 'ffprobe.exe', 'whisper-cli.exe', 'whisper.dll', 'ggml.dll', 'ggml-base.dll'];
  const missing = required.filter((name) => {
    const full = path.join(binDir, name);
    try {
      const st = fs.statSync(full);
      return !st.isFile() || st.size <= 0;
    } catch {
      return true;
    }
  });
  if (missing.length > 0) {
    const msg = `[dist:win] 错误：${binDir} 缺少 Windows 运行时组件：${missing.join(', ')}`;
    console.error(msg);
    console.error('[dist:win] 请先运行：npm run fetch:runtime -- --platform win32-x64（或传入 --allow-missing-runtime 强制跳过）');
    if (!allowMissing) {
      process.exit(1);
    }
  }
}

function main() {
  const extraArgs = process.argv.slice(2);
  const skipBuild = extraArgs.includes('--skip-build');
  const allowMissingRuntime =
    extraArgs.includes('--allow-missing-runtime') ||
    process.env.DRAMACUT_ALLOW_MISSING_RUNTIME === '1';
  const builderExtraArgs = extraArgs.filter(
    (arg) => arg !== '--skip-build' && arg !== '--allow-missing-runtime'
  );

  checkWinRuntime(allowMissingRuntime);

  if (!skipBuild) {
    if (process.platform === 'win32') {
      run(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm', 'run', 'build']);
    } else {
      run('npm', ['run', 'build']);
    }
  }

  // Invoke electron-builder JS CLI directly through Node so spaces in ROOT path never fail on Windows (BUG-072)
  const builderCli = path.join(ROOT, 'node_modules', 'electron-builder', 'cli.js');
  const args = [builderCli, '--win', 'nsis', 'portable', '--x64', ...builderExtraArgs];
  const env = {
    ...process.env,
    ...(allowMissingRuntime ? { DRAMACUT_ALLOW_MISSING_RUNTIME: '1' } : {})
  };

  // On non-Windows hosts without Wine (including ARM64 macOS with or without Rosetta 2, Intel macOS, or Linux),
  // bypass wine64/rcedit by using pure-JS resedit (QA-P2-12); also attach ARM64 native makensis when Rosetta 2 is absent.
  let tempNsisDir = null;
  const needResedit = process.platform !== 'win32' && (!hasWine() || (process.platform === 'darwin' && process.arch === 'arm64' && !hasRosetta2()));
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
    tempNsisDir = mergedDir;
    env.ELECTRON_BUILDER_NSIS_DIR = mergedDir;
    args.push('-c.nsis.warningsAsErrors=false');
    args.push('-c.portable.warningsAsErrors=false');
    if (!hasElevate) {
      args.push('-c.nsis.packElevateHelper=false');
    }
    console.log(`[dist:win] 检测到 Apple Silicon Mac（无 Rosetta 2），自动启用 ARM64 原生 makensis + resedit 方案。`);
  }
  if (needResedit) {
    env.DRAMACUT_USE_RESEDIT = '1';
    args.push('-c.win.signAndEditExecutable=false');
    if (!(process.platform === 'darwin' && process.arch === 'arm64' && !hasRosetta2())) {
      console.log(`[dist:win] 未检测到 Wine，自动启用纯 JS resedit 图标/版本信息补丁方案。`);
    }
  }

  try {
    run(process.execPath, args, { env });
  } finally {
    if (tempNsisDir) {
      try {
        fs.rmSync(tempNsisDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }
    }
  }
}

main();
