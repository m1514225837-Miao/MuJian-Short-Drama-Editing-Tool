import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const PLATFORM_GUIDE = {
  'win32-x64': {
    ffmpegURL: 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip',
    whisperURL: 'https://github.com/ggml-org/whisper.cpp/releases/latest',
    binaries: ['ffmpeg.exe', 'ffprobe.exe', 'whisper-cli.exe']
  },
  'darwin-arm64': {
    ffmpegURL: 'https://evermeet.cx/ffmpeg/',
    whisperURL: 'https://github.com/ggml-org/whisper.cpp/releases/latest',
    binaries: ['ffmpeg', 'ffprobe', 'whisper-cli']
  },
  'darwin-x64': {
    ffmpegURL: 'https://evermeet.cx/ffmpeg/',
    whisperURL: 'https://github.com/ggml-org/whisper.cpp/releases/latest',
    binaries: ['ffmpeg', 'ffprobe', 'whisper-cli']
  },
  'linux-x64': {
    ffmpegURL: 'https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-amd64-static.tar.xz',
    whisperURL: 'https://github.com/ggml-org/whisper.cpp/releases/latest',
    binaries: ['ffmpeg', 'ffprobe', 'whisper-cli']
  }
};

function parseArgs(argv) {
  const args = { platform: `${process.platform}-${process.arch}`, fromDir: '' };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--platform' && argv[i + 1]) {
      args.platform = argv[++i];
    } else if (argv[i] === '--from-dir' && argv[i + 1]) {
      args.fromDir = argv[++i];
    }
  }
  return args;
}

function main() {
  const { platform, fromDir } = parseArgs(process.argv);
  const spec = PLATFORM_GUIDE[platform];
  if (!spec) {
    console.error(`Unsupported platform "${platform}". Supported: ${Object.keys(PLATFORM_GUIDE).join(', ')}`);
    process.exit(1);
  }

  const binDir = path.join(ROOT, 'resources', 'runtime', platform, 'bin');
  fs.mkdirSync(binDir, { recursive: true });

  if (fromDir) {
    const absFrom = path.resolve(fromDir);
    if (!fs.existsSync(absFrom)) {
      console.error('Source runtime directory does not exist:', absFrom);
      process.exit(1);
    }
    let copied = 0;
    for (const binName of spec.binaries) {
      const candidate = fs.existsSync(path.join(absFrom, binName))
        ? path.join(absFrom, binName)
        : path.join(absFrom, 'bin', binName);
      if (fs.existsSync(candidate)) {
        const dst = path.join(binDir, binName);
        fs.copyFileSync(candidate, dst);
        if (!binName.endsWith('.exe')) fs.chmodSync(dst, 0o755);
        copied += 1;
        console.log(`Copied ${binName} -> ${dst}`);
      }
    }
    // On Windows, companion .dll files (e.g. whisper.dll, ggml*.dll) must live next to .exe in bin/ (deduplicated — QA-P2-12)
    if (platform.startsWith('win32-')) {
      const copiedDlls = new Set();
      for (const searchDir of [absFrom, path.join(absFrom, 'bin'), path.join(absFrom, 'lib')]) {
        if (!fs.existsSync(searchDir)) continue;
        for (const entry of fs.readdirSync(searchDir, { withFileTypes: true })) {
          if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.dll')) continue;
          const dllKey = entry.name.toLowerCase();
          if (copiedDlls.has(dllKey)) continue;
          copiedDlls.add(dllKey);
          const src = path.join(searchDir, entry.name);
          const dst = path.join(binDir, entry.name);
          fs.copyFileSync(src, dst);
          console.log(`Copied DLL ${entry.name} -> ${dst}`);
        }
      }
    }
    const libSrc = path.join(absFrom, 'lib');
    const libDst = path.join(ROOT, 'resources', 'runtime', platform, 'lib');
    if (fs.existsSync(libSrc)) {
      fs.mkdirSync(libDst, { recursive: true });
      for (const file of fs.readdirSync(libSrc)) {
        if (file.startsWith('.')) continue;
        // Avoid duplicating Windows .dll files into lib/ since they are already placed beside .exe in bin/ (QA-P2-12)
        if (platform.startsWith('win32-') && file.toLowerCase().endsWith('.dll')) continue;
        const src = path.join(libSrc, file);
        const dst = path.join(libDst, file);
        const lstat = fs.lstatSync(src);
        if (lstat.isSymbolicLink()) {
          if (fs.existsSync(dst) || fs.lstatSync(dst, { throwIfNoEntry: false })) {
            fs.rmSync(dst, { force: true });
          }
          fs.symlinkSync(fs.readlinkSync(src), dst);
        } else if (lstat.isFile()) {
          fs.copyFileSync(src, dst);
          if (!platform.startsWith('win32-')) fs.chmodSync(dst, 0o755);
        }
      }
    }
    if (platform.startsWith('darwin-') && process.platform === 'darwin') {
      if (fs.existsSync(libDst)) {
        for (const file of fs.readdirSync(libDst)) {
          if (file.startsWith('.')) continue;
          const p = path.join(libDst, file);
          if (fs.lstatSync(p).isFile()) {
            execFileSync('codesign', ['--force', '--sign', '-', p], { stdio: 'ignore' });
          }
        }
      }
      for (const file of fs.readdirSync(binDir)) {
        if (file.startsWith('.')) continue;
        const p = path.join(binDir, file);
        if (fs.lstatSync(p).isFile()) {
          execFileSync('codesign', ['--force', '--sign', '-', p], { stdio: 'ignore' });
        }
      }
    }
    console.log(`Runtime preparation complete (${copied}/${spec.binaries.length} binaries placed in ${binDir}).`);
    return;
  }

  // If on Windows or Linux and system PATH has ffmpeg/ffprobe, verify status; otherwise print download guide
  const missing = spec.binaries.filter((b) => !fs.existsSync(path.join(binDir, b)));
  if (missing.length === 0) {
    console.log(`[${platform}] All runtime binaries are already present in ${binDir}`);
    if (platform === `${process.platform}-${process.arch}` && !missing.includes(spec.binaries[0])) {
      try {
        const out = execFileSync(path.join(binDir, spec.binaries[0]), ['-version'], { encoding: 'utf8' });
        console.log(out.split(/\r?\n/)[0]);
      } catch {
        // ignore
      }
    }
    return;
  }

  console.log(`[${platform}] Missing binaries in ${binDir}: ${missing.join(', ')}`);
  console.log(`Download static builds from:`);
  console.log(`  - FFmpeg / FFprobe: ${spec.ffmpegURL}`);
  console.log(`  - whisper.cpp (whisper-cli): ${spec.whisperURL}`);
  console.log(`Then run: npm run fetch:runtime -- --platform ${platform} --from-dir /path/to/extracted/bin`);
}

main();
