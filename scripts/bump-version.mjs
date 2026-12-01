import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const INTERMEDIATE_FILES = new Set([
  'builder-debug.yml',
  'builder-effective-config.yaml'
]);

const INTERMEDIATE_DIRS = new Set([
  'win-unpacked',
  'win-ia32-unpacked',
  'win-arm64-unpacked',
  'linux-unpacked',
  'linux-arm64-unpacked',
  'mac',
  'mac-arm64',
  'mac-x64',
  'mac-universal'
]);

/**
 * Read current version string from package.json.
 */
export function getCurrentVersion({ rootDir = ROOT } = {}) {
  const pkgPath = path.join(rootDir, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  return String(pkg.version || '').trim();
}

/**
 * Return the versioned release directory (e.g. "<root>/release/v1.0.1") and its relative path.
 */
export function getVersionReleaseDir(version, { rootDir = ROOT } = {}) {
  const relDir = path.posix.join('release', `v${version}`);
  return {
    relDir,
    absDir: path.join(rootDir, 'release', `v${version}`)
  };
}

/**
 * Clean electron-builder intermediate build artifacts inside a version release folder,
 * leaving only final distributable installers/archives.
 */
export function cleanReleaseIntermediates(releaseDir, { keepIntermediates = false } = {}) {
  if (keepIntermediates || !fs.existsSync(releaseDir)) {
    return { removed: [], kept: fs.existsSync(releaseDir) ? fs.readdirSync(releaseDir) : [] };
  }

  const removed = [];
  for (const entry of fs.readdirSync(releaseDir, { withFileTypes: true })) {
    const fullPath = path.join(releaseDir, entry.name);
    const isIntermediateDir = entry.isDirectory() && INTERMEDIATE_DIRS.has(entry.name);
    const isIntermediateFile =
      !entry.isDirectory() &&
      (INTERMEDIATE_FILES.has(entry.name) ||
        entry.name.endsWith('.blockmap') ||
        entry.name === '.DS_Store' ||
        entry.name === 'Thumbs.db');

    if (isIntermediateDir || isIntermediateFile) {
      fs.rmSync(fullPath, { recursive: true, force: true });
      removed.push(entry.name);
    }
  }

  const kept = fs.readdirSync(releaseDir).filter((name) => !name.startsWith('.')).sort();
  return { removed, kept };
}

/**
 * Increment a semantic version string (e.g. "1.0.0" -> "1.0.1").
 * Preserves numeric major.minor.patch structure and rejects invalid versions.
 */
export function incrementSemver(version, level = 'patch') {
  const match = String(version || '').trim().match(/^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/);
  if (!match) {
    throw new Error(`[bump-version] 无法解析当前版本号 "${version}"，需要形如 X.Y.Z 的语义化版本号。`);
  }
  let major = Number.parseInt(match[1], 10);
  let minor = Number.parseInt(match[2], 10);
  let patch = Number.parseInt(match[3], 10);

  if (level === 'major') {
    major += 1;
    minor = 0;
    patch = 0;
  } else if (level === 'minor') {
    minor += 1;
    patch = 0;
  } else if (level === 'patch') {
    patch += 1;
  } else {
    throw new Error(`[bump-version] 不支持的版本递增级别 "${level}"（仅支持 patch / minor / major）。`);
  }
  return `${major}.${minor}.${patch}`;
}

function serializePreservingFormat(obj, rawText) {
  const eol = rawText.includes('\r\n') ? '\r\n' : '\n';
  const hasTrailingNewline = rawText.endsWith('\n');
  let out = JSON.stringify(obj, null, 2);
  if (eol === '\r\n') {
    out = out.replace(/\n/g, '\r\n');
  }
  if (hasTrailingNewline) {
    out += eol;
  }
  return out;
}

/**
 * Bump package.json (and package-lock.json if present) version and return a rollback handler.
 * If a packaging command fails midway, calling rollback() restores exact original file contents.
 */
export function bumpPackageVersion({ rootDir = ROOT, level = 'patch' } = {}) {
  const pkgPath = path.join(rootDir, 'package.json');
  const lockPath = path.join(rootDir, 'package-lock.json');

  const prevPkgRaw = fs.readFileSync(pkgPath, 'utf8');
  const pkg = JSON.parse(prevPkgRaw);
  const previousVersion = String(pkg.version || '').trim();
  const nextVersion = incrementSemver(previousVersion, level);

  pkg.version = nextVersion;
  const nextPkgRaw = serializePreservingFormat(pkg, prevPkgRaw);

  let prevLockRaw = null;
  let nextLockRaw = null;
  if (fs.existsSync(lockPath)) {
    prevLockRaw = fs.readFileSync(lockPath, 'utf8');
    const lock = JSON.parse(prevLockRaw);
    let lockChanged = false;
    if (typeof lock.version === 'string') {
      lock.version = nextVersion;
      lockChanged = true;
    }
    if (lock.packages && typeof lock.packages[''] === 'object' && lock.packages[''] !== null) {
      if (typeof lock.packages[''].version === 'string') {
        lock.packages[''].version = nextVersion;
        lockChanged = true;
      }
    }
    if (lockChanged) {
      nextLockRaw = serializePreservingFormat(lock, prevLockRaw);
    }
  }

  fs.writeFileSync(pkgPath, nextPkgRaw, 'utf8');
  if (nextLockRaw !== null) {
    fs.writeFileSync(lockPath, nextLockRaw, 'utf8');
  }

  let rolledBack = false;
  const rollback = () => {
    if (rolledBack) return;
    rolledBack = true;
    try {
      fs.writeFileSync(pkgPath, prevPkgRaw, 'utf8');
    } catch {
      // ignore rollback errors
    }
    if (prevLockRaw !== null && nextLockRaw !== null) {
      try {
        fs.writeFileSync(lockPath, prevLockRaw, 'utf8');
      } catch {
        // ignore rollback errors
      }
    }
  };

  return { previousVersion, nextVersion, rollback };
}

// Allow direct CLI usage: `node scripts/bump-version.mjs [patch|minor|major]`
const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const args = process.argv.slice(2);
  const noBump = args.includes('--no-bump') || process.env.DRAMACUT_NO_BUMP === '1';
  if (noBump) {
    console.log(`[version] 已跳过版本号递增，当前版本：${getCurrentVersion()}`);
  } else {
    const level = args.find((a) => ['patch', 'minor', 'major'].includes(a)) || 'patch';
    const { previousVersion, nextVersion } = bumpPackageVersion({ level });
    console.log(`[version] 版本号已自动递增：${previousVersion} -> ${nextVersion}`);
  }
}
