import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  bumpPackageVersion,
  cleanReleaseIntermediates,
  getCurrentVersion,
  getVersionReleaseDir
} from './bump-version.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function run(cmd, args, options = {}) {
  const res = spawnSync(cmd, args, {
    cwd: ROOT,
    stdio: 'inherit',
    shell: false,
    ...options
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    const err = new Error(`Command failed with exit code ${res.status ?? 1}: ${cmd}`);
    err.exitCode = res.status ?? 1;
    throw err;
  }
}

function main() {
  const extraArgs = process.argv.slice(2);
  const skipBuild = extraArgs.includes('--skip-build');
  const noBump = extraArgs.includes('--no-bump') || process.env.DRAMACUT_NO_BUMP === '1';
  const keepIntermediates =
    extraArgs.includes('--keep-intermediates') ||
    extraArgs.includes('--dir') ||
    process.env.DRAMACUT_KEEP_INTERMEDIATES === '1';
  const builderArgs = extraArgs.filter(
    (arg) => arg !== '--skip-build' && arg !== '--no-bump' && arg !== '--keep-intermediates'
  );

  let versionBump = null;
  if (!noBump) {
    versionBump = bumpPackageVersion();
    console.log(`[dist] 版本号已自动递增：${versionBump.previousVersion} -> ${versionBump.nextVersion}`);
  }

  const targetVersion = versionBump ? versionBump.nextVersion : getCurrentVersion();
  const { relDir: releaseRelDir, absDir: releaseAbsDir } = getVersionReleaseDir(targetVersion);
  const hasCustomOutput = builderArgs.some((arg) => arg.startsWith('-c.directories.output='));
  const releaseDirExisted = fs.existsSync(releaseAbsDir);
  if (!hasCustomOutput) {
    builderArgs.push(`-c.directories.output=${releaseRelDir}`);
  }

  let failed = false;
  try {
    if (!skipBuild) {
      if (process.platform === 'win32') {
        run(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm', 'run', 'build']);
      } else {
        run('npm', ['run', 'build']);
      }
    }

    const builderCli = path.join(ROOT, 'node_modules', 'electron-builder', 'cli.js');
    run(process.execPath, [builderCli, ...builderArgs]);

    if (!hasCustomOutput) {
      const { removed, kept } = cleanReleaseIntermediates(releaseAbsDir, { keepIntermediates });
      if (removed.length > 0) {
        console.log(`[dist] 已清理构建中间产物：${removed.join(', ')}`);
      }
      console.log(`[dist] 输出目录：${releaseRelDir}/（${kept.join('、') || '空'}）`);
    }
  } catch (err) {
    failed = true;
    if (versionBump) {
      versionBump.rollback();
      console.error(`[dist] 打包失败，版本号已自动回滚为 ${versionBump.previousVersion}`);
    }
    if (!hasCustomOutput && !releaseDirExisted && fs.existsSync(releaseAbsDir)) {
      try {
        fs.rmSync(releaseAbsDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }
    }
    if (err && typeof err.exitCode === 'number') {
      process.exit(err.exitCode);
    }
    throw err;
  } finally {
    if (!failed && versionBump) {
      console.log(`[dist] 打包完成，当前版本：${versionBump.nextVersion}`);
    }
  }
}

main();
