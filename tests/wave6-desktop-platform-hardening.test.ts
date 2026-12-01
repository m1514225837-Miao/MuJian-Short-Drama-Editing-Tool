import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CURRENT_LIBRARY_SCHEMA_VERSION,
  CURRENT_PREFERENCES_SCHEMA_VERSION,
  SecretsStore,
  backupCorruptLibraryAndReset,
  loadLibraryFromDisk,
  loadPreferencesWithMeta,
  savePreferences,
  serializeLibraryForDisk
} from '../src/main/disk-and-secrets';
import {
  EFFECTS_INITIALIZED_MARKER,
  ensureStandardMediaLibraryStructure
} from '../src/main/media-library-fs';
import { StudioController } from '../src/main/studio-controller';
import {
  assertWritableExportDir,
  formatFriendlyFFmpegError,
  makeCompactStagingPath,
  runFFmpeg
} from '../src/main/media-engine';
import { exportEffectsV2MultiLayer } from '../src/main/effects-v2-export';
import { pruneStalePreviewCache } from '../src/main/cache-manager';
import {
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  loadWindowState,
  normalizeRestoredWindowBounds,
  saveWindowState,
  type DisplayWorkArea
} from '../src/main/window-state';
import { computeSafeExportNameBudget } from '../src/shared/export-naming';
import {
  isComposingEvent,
  isEditableKeyboardTarget,
  isPrimaryMod,
  matchPhysicalKey
} from '../src/shared/shortcuts';
import {
  clampMenuToViewport,
  computeCanvasBackingSize
} from '../src/shared/desktop-ui-utils';
import type { EffectsLayer, EffectsVideoItem } from '../src/shared/types';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      // Restore write perms in case a test chmodded a directory to 0o555
      const restorePerms = (p: string) => {
        try {
          const st = fs.lstatSync(p);
          if (st.isDirectory() && !st.isSymbolicLink()) {
            fs.chmodSync(p, 0o755);
            for (const entry of fs.readdirSync(p)) {
              restorePerms(path.join(p, entry));
            }
          }
        } catch {
          // ignore
        }
      };
      restorePerms(dir);
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe('Wave 6 Desktop Hardening — Wave 1 (P0 Clear-Out)', () => {
  it('DESK-001: corrupt library.json locks safely, preserves .corrupt backup, and recovers cleanly via resetCorruptLibrary', () => {
    const root = makeTempDir('dramacut-desk001-');
    const corruptContent = '{"projects":[{"id":"broken"';
    fs.writeFileSync(path.join(root, 'library.json'), corruptContent, 'utf8');

    const loaded = loadLibraryFromDisk(root);
    expect(loaded.locked).toBe(true);
    expect(loaded.issue).toContain('读取失败');

    const ctrl = new StudioController({ storageRoot: root });
    try {
      expect(ctrl.locked).toBe(true);
      const origIssue = ctrl.issue;
      // BUG-017 invariant preserved: clearIssue does not silently clear locked warning
      ctrl.clearIssue();
      expect(ctrl.issue).toBe(origIssue);

      // DESK-001 recovery: backs up corrupt file, writes clean empty library, lifts read-only lock
      const recoveredSnap = ctrl.resetCorruptLibrary();
      expect(recoveredSnap.locked).toBe(false);
      expect(recoveredSnap.issue).toBe('');
      expect(ctrl.locked).toBe(false);

      const corruptBackups = fs
        .readdirSync(root)
        .filter((f) => f.startsWith('library.json.corrupt-'));
      expect(corruptBackups.length).toBeGreaterThanOrEqual(1);
      expect(fs.readFileSync(path.join(root, corruptBackups[0]), 'utf8')).toBe(corruptContent);

      // Subsequent mutations work normally and persist cleanly
      const afterCreate = ctrl.createProject('恢复后的新项目');
      expect(afterCreate.library.projects.some((p) => p.name === '恢复后的新项目')).toBe(true);
      ctrl.flushSyncNow();
      const reloaded = loadLibraryFromDisk(root);
      expect(reloaded.locked).toBe(false);
      expect(reloaded.library.projects.some((p) => p.name === '恢复后的新项目')).toBe(true);
    } finally {
      ctrl.dispose();
    }

    // Also test direct backupCorruptLibraryAndReset with invalid .bak
    const root2 = makeTempDir('dramacut-desk001-bak-');
    fs.writeFileSync(path.join(root2, 'library.json'), '{bad', 'utf8');
    fs.writeFileSync(path.join(root2, 'library.json.bak'), '{also-bad', 'utf8');
    const resetRes = backupCorruptLibraryAndReset(root2);
    expect(resetRes.backupPath).toBeTruthy();
    expect(fs.existsSync(resetRes.backupPath!)).toBe(true);
    expect(loadLibraryFromDisk(root2).locked).toBe(false);
  });

  it('DESK-002: SecretsStore maintains .bak, auto-recovers from backup, and quarantines unrecoverable corruption without write deadlock', () => {
    // Case A: valid .bak exists -> auto-recovers keys and preserves .corrupt forensic copy
    const rootA = makeTempDir('dramacut-desk002-bak-');
    const storeA = new SecretsStore(rootA);
    storeA.set('OpenAI', 'sk-first-key');
    storeA.set('Groq', 'gsk-second-key');
    expect(fs.existsSync(path.join(rootA, 'secrets.json.bak'))).toBe(true);

    // Corrupt primary secrets.json
    fs.writeFileSync(path.join(rootA, 'secrets.json'), '{"OpenAI": broken', 'utf8');

    // Read path falls back to .bak instead of silently returning empty
    const storeA2 = new SecretsStore(rootA);
    expect(storeA2.get('OpenAI')).toBe('sk-first-key');

    // StudioController startup automatically repairs from .bak and surfaces notice
    const ctrlA = new StudioController({ storageRoot: rootA });
    try {
      expect(ctrlA.issue).toContain('secrets.json');
      expect(ctrlA.issue).toContain('自动从最近备份恢复');
      expect(ctrlA.secrets.get('OpenAI')).toBe('sk-first-key');
      const backups = fs.readdirSync(rootA).filter((f) => f.startsWith('secrets.json.corrupt-'));
      expect(backups.length).toBeGreaterThanOrEqual(1);
    } finally {
      ctrlA.dispose();
    }

    // Case B: corrupt secrets.json with NO .bak -> quarantined & reset so user can save new keys
    const rootB = makeTempDir('dramacut-desk002-nobak-');
    fs.writeFileSync(path.join(rootB, 'secrets.json'), '{truncated', 'utf8');
    const ctrlB = new StudioController({ storageRoot: rootB });
    try {
      expect(ctrlB.issue).toContain('secrets.json');
      expect(ctrlB.issue).toContain('重置密钥存储');
      const backups = fs.readdirSync(rootB).filter((f) => f.startsWith('secrets.json.corrupt-'));
      expect(backups.length).toBe(1);

      // Saving a new API key succeeds instead of being permanently deadlocked
      ctrlB.saveAPISettings({
        settings: ctrlB.voiceSettings,
        groqKey: 'gsk-brand-new-key',
        openAIKey: '',
        magpieKey: '',
        bailianKey: ''
      });
      expect(ctrlB.secrets.get('Groq')).toBe('gsk-brand-new-key');
    } finally {
      ctrlB.dispose();
    }
  });

  it('DESK-004: eliminates all synchronous window.confirm() calls in renderer and supports async requestConfirm', async () => {
    const rendererRoot = path.resolve(__dirname, '../src/renderer');
    const offenders: string[] = [];

    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (/\.(?:ts|tsx)$/.test(entry.name)) {
          const src = fs
            .readFileSync(full, 'utf8')
            .replace(/\/\*[\s\S]*?\*\//g, '')
            .replace(/\/\/[^\n]*/g, '');
          if (/\bwindow\.confirm\s*\(/.test(src)) {
            offenders.push(path.relative(rendererRoot, full));
          }
        }
      }
    };
    walk(rendererRoot);
    expect(offenders).toEqual([]);

    // Verify GlobalConfirmModal & requestConfirm async non-blocking flow are wired
    const storeSrc = fs.readFileSync(path.join(rendererRoot, 'store/useStudioStore.ts'), 'utf8');
    const modalsSrc = fs.readFileSync(path.join(rendererRoot, 'components/Modals.tsx'), 'utf8');
    const appSrc = fs.readFileSync(path.join(rendererRoot, 'App.tsx'), 'utf8');
    expect(storeSrc).toContain('export function requestConfirm(');
    expect(modalsSrc).toContain('const GlobalConfirmModal');
    expect(modalsSrc).toContain('openStorageFolder');
    expect(modalsSrc).toContain('resetCorruptLibrary');
    expect(appSrc).toContain('lockedModalDismissed');
  });
});

describe('Wave 6 Desktop Hardening — Wave 2 (P1 High-Frequency Defects)', () => {
  it('DESK-005: blocks Effects V2 export with actionable error when visible layer media or custom audio is missing', async () => {
    const dir = makeTempDir('dramacut-desk005-');
    const baseVideo = path.join(dir, 'base.mp4');
    await runFFmpeg([
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=0x1e293b:s=360x640:d=1',
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=48000:cl=stereo:d=1',
      '-shortest',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      baseVideo
    ]);

    const videoItem: EffectsVideoItem = {
      id: 'v-1',
      path: baseVideo,
      name: 'base.mp4',
      sourceBadge: '测试',
      duration: 1.0,
      width: 360,
      height: 640,
      audioTrack: 1,
      selectedForBatch: true
    };

    const missingStickerPath = path.join(dir, 'deleted_sticker.png');
    const missingMediaLayer: EffectsLayer = {
      id: 'layer-missing-img',
      kind: 'media',
      name: '爆款贴纸',
      visible: true,
      locked: false,
      zIndex: 1,
      scope: 'template',
      slotBinding: '',
      anchor: 'center',
      timingMode: 'fromStart',
      startOffset: 0,
      duration: 0.8,
      x: 50,
      y: 50,
      width: 40,
      height: 20,
      scale: 1,
      opacity: 1,
      mediaPath: missingStickerPath,
      mediaKind: 'image',
      blendMode: '透明通道直叠',
      playbackMode: '单次播放（播完消失）',
      mediaVolume: 0
    };

    await expect(
      exportEffectsV2MultiLayer({
        videoItem,
        layers: [missingMediaLayer],
        resolution: '720×1280 标准竖屏',
        aspectFit: '居中黑边',
        originalVolume: 1,
        smartDucking: false,
        duckingFloorRatio: 0.45,
        destination: path.join(dir, 'out_missing_img.mp4')
      })
    ).rejects.toThrow(/导出已中止.*爆款贴纸.*deleted_sticker\.png/s);

    const missingAudioLayer: EffectsLayer = {
      id: 'layer-missing-audio',
      kind: 'audio',
      name: '自定义金币音效',
      visible: true,
      locked: false,
      zIndex: 2,
      scope: 'template',
      slotBinding: '',
      anchor: 'center',
      timingMode: 'fromStart',
      startOffset: 0,
      duration: 0.5,
      x: 50,
      y: 50,
      width: 20,
      height: 10,
      scale: 1,
      opacity: 1,
      playbackMode: '单次播放（播完消失）',
      audioPath: path.join(dir, 'missing_sfx.wav'),
      audioVolume: 0.85
    };

    await expect(
      exportEffectsV2MultiLayer({
        videoItem,
        layers: [missingAudioLayer],
        resolution: '720×1280 标准竖屏',
        aspectFit: '居中黑边',
        originalVolume: 1,
        smartDucking: false,
        duckingFloorRatio: 0.45,
        destination: path.join(dir, 'out_missing_audio.mp4')
      })
    ).rejects.toThrow(/导出已中止.*自定义金币音效.*missing_sfx\.wav/s);
  });

  it('DESK-006: generates 16-char staging names and guards Windows MAX_PATH export budgets', () => {
    const staging = makeCompactStagingPath('/tmp/exports/movie.mp4');
    const base = path.basename(staging);
    expect(base.length).toBe(16);
    expect(base).toMatch(/^\.dc_[0-9a-f]{8}\.mp4$/);

    const deepWinDir = 'C:\\' + 'a'.repeat(236);
    expect(() =>
      assertWritableExportDir(`${deepWinDir}\\out.mp4`, 'win32')
    ).toThrow(/Windows 260 字符/);

    const budget = computeSafeExportNameBudget('C:\\' + 'd'.repeat(215), 8, 96, 'win32');
    expect(('C:\\' + 'd'.repeat(215)).length + 1 + budget + 8).toBeLessThan(260);
    expect(('C:\\' + 'd'.repeat(215)).length + 1 + 16).toBeLessThan(260);
  });

  it('DESK-007: detects read-only directories cleanly, classifies FFmpeg stderr without leaking paths/hex, and checks reveal existence', async () => {
    expect(formatFriendlyFFmpegError('Error: Permission denied on /Users/alice/video.mp4')).toContain(
      '无读写权限'
    );
    expect(formatFriendlyFFmpegError('Read-only file system')).toContain('只读文件系统');
    expect(formatFriendlyFFmpegError('No space left on device')).toContain('磁盘空间不足');
    expect(formatFriendlyFFmpegError('Resource busy')).toContain('占用');

    const fallback = formatFriendlyFFmpegError(
      '[mov @ 0x7fa3c0124000] /Users/alice/secret/clip.mp4: Invalid data found'
    );
    expect(fallback).not.toContain('0x7fa3c0124000');
    expect(fallback).not.toContain('/Users/alice/secret');

    // Read-only filesystem permission test (non-root POSIX)
    if (process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0) {
      const roBase = makeTempDir('dramacut-desk007-ro-');
      const roExportDir = path.join(roBase, 'readonly-export');
      fs.mkdirSync(roExportDir, { recursive: true });
      fs.chmodSync(roExportDir, 0o555);

      expect(() => assertWritableExportDir(path.join(roExportDir, 'final.mp4'))).toThrow(
        /没有写入权限/
      );

      // Read-only media library root on startup surfaces a clear warning instead of silent swallow
      const storageRoot = path.join(roBase, 'storage');
      const roMedia = path.join(roBase, 'readonly-media');
      fs.mkdirSync(storageRoot, { recursive: true });
      fs.mkdirSync(roMedia, { recursive: true });
      fs.chmodSync(roMedia, 0o555);

      const bootstrapCtrl = new StudioController({ storageRoot });
      const prefsVoice = bootstrapCtrl.voiceSettings;
      const prefsDisplay = { ...bootstrapCtrl.displaySettings, mediaLibraryFolderPath: roMedia };
      bootstrapCtrl.dispose();
      savePreferences(
        {
          voiceSettings: prefsVoice,
          displaySettings: prefsDisplay,
          mediaImportOperation: '复制（保留原件）'
        },
        storageRoot
      );

      const roCtrl = new StudioController({ storageRoot });
      try {
        expect(roCtrl.issue).toContain('没有写入权限');
        await expect(
          roCtrl.openInFileManager(path.join(roBase, 'nonexistent-file.mp4'), true)
        ).rejects.toThrow(/不存在/);
      } finally {
        roCtrl.dispose();
      }
    }
  });

  it('DESK-008: restores window bounds safely across multi-display disconnect, high-DPI workAreas, and corrupt window-state.json', () => {
    expect(MIN_WINDOW_WIDTH).toBe(920);
    expect(MIN_WINDOW_HEIGHT).toBe(600);

    const primary: DisplayWorkArea = { x: 0, y: 25, width: 1920, height: 1015 };
    const secondary: DisplayWorkArea = { x: 1920, y: 0, width: 2560, height: 1400 };

    // 1. Secondary monitor connected -> restores saved bounds on secondary monitor
    const onSecondary = normalizeRestoredWindowBounds(
      { x: 2100, y: 120, width: 1400, height: 860, isMaximized: false },
      [primary, secondary]
    );
    expect(onSecondary).toMatchObject({ x: 2100, y: 120, width: 1400, height: 860 });

    // 2. Secondary monitor disconnected -> snaps cleanly centered inside primary workArea
    const afterDisconnect = normalizeRestoredWindowBounds(
      { x: 2100, y: 120, width: 1400, height: 860 },
      [primary]
    );
    expect(afterDisconnect.x).toBeGreaterThanOrEqual(primary.x);
    expect(afterDisconnect.x! + afterDisconnect.width).toBeLessThanOrEqual(
      primary.x + primary.width
    );
    expect(afterDisconnect.y).toBeGreaterThanOrEqual(primary.y);
    expect(afterDisconnect.y! + afterDisconnect.height).toBeLessThanOrEqual(
      primary.y + primary.height
    );

    // 3. Compact high-DPI screen (1366x768 @ 125% = 1092x614) -> clamps size to workArea
    const compactLaptop: DisplayWorkArea = { x: 0, y: 0, width: 1092, height: 614 };
    const clamped = normalizeRestoredWindowBounds(
      { x: 100, y: 100, width: 1360, height: 840 },
      [compactLaptop]
    );
    expect(clamped.width).toBeLessThanOrEqual(1092);
    expect(clamped.height).toBeLessThanOrEqual(614);
    expect(clamped.x).toBe(0);
    expect(clamped.y).toBe(0);

    // 4. Persistence round-trip & corrupt resilience
    const root = makeTempDir('dramacut-desk008-');
    saveWindowState({ x: 80, y: 60, width: 1200, height: 760, isMaximized: true }, root);
    expect(loadWindowState(root)).toEqual({
      x: 80,
      y: 60,
      width: 1200,
      height: 760,
      isMaximized: true,
      isFullScreen: false
    });
    fs.writeFileSync(path.join(root, 'window-state.json'), '{broken', 'utf8');
    expect(loadWindowState(root)).toBeNull();
  });

  it('DESK-009: rounds fractional DPI (125%/150%) canvas backing dimensions to exact integers', () => {
    const s125 = computeCanvasBackingSize(723, 141, 1.25);
    expect(Number.isInteger(s125.width)).toBe(true);
    expect(Number.isInteger(s125.height)).toBe(true);
    expect(s125.width).toBe(904);
    expect(s125.height).toBe(176);

    const s150 = computeCanvasBackingSize(723, 141, 1.5);
    expect(Number.isInteger(s150.width)).toBe(true);
    expect(Number.isInteger(s150.height)).toBe(true);
    expect(s150.width).toBe(1085);
    expect(s150.height).toBe(212);

    const trimSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/renderer/components/TrimModal.tsx'),
      'utf8'
    );
    expect(trimSrc).toContain('useDevicePixelRatio');
    expect(trimSrc).toContain('computeCanvasBackingSize');
  });

  it('DESK-010: clamps context menus strictly within viewport edges and provides scroll maxHeight', () => {
    // Tall menu near bottom-right on 960x620 split-screen window
    const pos1 = clampMenuToViewport(
      { x: 920, y: 580 },
      { width: 210, height: 480 },
      { width: 960, height: 620 }
    );
    expect(pos1.left).toBeGreaterThanOrEqual(8);
    expect(pos1.left + 210).toBeLessThanOrEqual(960 - 8);
    expect(pos1.top).toBeGreaterThanOrEqual(8);
    expect(pos1.top + 480).toBeLessThanOrEqual(620 - 8);
    expect(pos1.maxHeight).toBe(620 - 16);

    // Negative / out-of-bounds anchor on tiny viewport
    const pos2 = clampMenuToViewport(
      { x: -30, y: -15 },
      { width: 220, height: 700 },
      { width: 500, height: 400 }
    );
    expect(pos2.left).toBe(8);
    expect(pos2.top).toBe(8);
    expect(pos2.maxHeight).toBe(384);

    const css = fs.readFileSync(
      path.resolve(__dirname, '../src/renderer/styles/global.css'),
      'utf8'
    );
    expect(css).toContain('max-height: calc(100vh - 16px)');
    expect(css).toContain('overflow-y: auto');
  });

  it('DESK-011 & DESK-012: handles IME composition, physical key codes, strict platform primary mod, editable targets & theme sync wiring', () => {
    // IME composition guards
    expect(isComposingEvent({ isComposing: true, key: 'a', keyCode: 65 })).toBe(true);
    expect(isComposingEvent({ isComposing: false, key: 'a', keyCode: 229 })).toBe(true);
    expect(isComposingEvent({ isComposing: false, key: 'Process', keyCode: 0 })).toBe(true);
    expect(isComposingEvent({ isComposing: false, key: 'b', keyCode: 66 })).toBe(false);

    // Platform-strict primary modifier
    expect(isPrimaryMod({ metaKey: true, ctrlKey: false }, 'darwin')).toBe(true);
    expect(isPrimaryMod({ metaKey: false, ctrlKey: true }, 'darwin')).toBe(false);
    expect(isPrimaryMod({ metaKey: false, ctrlKey: true }, 'win32')).toBe(true);
    expect(isPrimaryMod({ metaKey: true, ctrlKey: false }, 'win32')).toBe(false);

    // Physical e.code immune to Chinese IME full-width punctuation or Process key
    expect(matchPhysicalKey({ code: 'BracketLeft', key: '【' }, 'BracketLeft', ['['])).toBe(true);
    expect(matchPhysicalKey({ code: 'KeyB', key: 'Process' }, 'KeyB')).toBe(true);
    expect(matchPhysicalKey({ code: 'KeyK', key: 'Process' }, 'KeyK')).toBe(true);

    // Editable target protection (checkbox guarded by default so Backspace cannot delete layers)
    expect(isEditableKeyboardTarget({ tagName: 'INPUT', type: 'checkbox' })).toBe(true);
    expect(
      isEditableKeyboardTarget({ tagName: 'INPUT', type: 'checkbox' }, { includeFormControls: false })
    ).toBe(false);
    expect(
      isEditableKeyboardTarget({ tagName: 'INPUT', type: 'text' }, { includeFormControls: false })
    ).toBe(true);
    expect(isEditableKeyboardTarget({ tagName: 'SELECT' })).toBe(true);
    expect(isEditableKeyboardTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true);

    // Main/renderer wiring checks for DESK-011 / DESK-012
    const mainSrc = fs.readFileSync(path.resolve(__dirname, '../src/main/index.ts'), 'utf8');
    expect(mainSrc).toContain("nativeTheme.on('updated'");
    expect(mainSrc).toContain("nativeTheme:updated");
    expect(mainSrc).toContain("accelerator: 'Ctrl+Y'");
    expect(mainSrc).toContain("powerMonitor.on('resume'");
    expect(mainSrc).toContain("powerMonitor.on('unlock-screen'");
    expect(mainSrc).toContain("screen.on('display-removed'");

    const trimSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/renderer/components/TrimModal.tsx'),
      'utf8'
    );
    expect(trimSrc).toContain('if (guardAction) return;');
    expect(trimSrc).toContain("window.addEventListener('blur', onBlur)");
  });

  it('DESK-013: detects new media files added inside nested level-2 subcategories and handles system resume cleanly', () => {
    const base = makeTempDir('dramacut-desk013-');
    const storageRoot = path.join(base, 'storage');
    const mediaRoot = path.join(base, 'media');
    const nestedDir = path.join(mediaRoot, '特效素材', '贴纸', '弹窗');
    fs.mkdirSync(storageRoot, { recursive: true });
    fs.mkdirSync(nestedDir, { recursive: true });

    const bootstrapCtrl = new StudioController({ storageRoot });
    savePreferences(
      {
        voiceSettings: bootstrapCtrl.voiceSettings,
        displaySettings: { ...bootstrapCtrl.displaySettings, mediaLibraryFolderPath: mediaRoot },
        mediaImportOperation: '复制（保留原件）'
      },
      storageRoot
    );
    bootstrapCtrl.dispose();

    const ctrl = new StudioController({ storageRoot });
    try {
      const countBefore = ctrl.mediaLibrarySnapshot.effects.files.length;
      const newFile = path.join(nestedDir, 'nested-new.png');
      fs.writeFileSync(newFile, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
      // Bump directory mtime deterministically so fast filesystems with coarse mtime granularity see the change
      const future = new Date(Date.now() + 5000);
      fs.utimesSync(nestedDir, future, future);

      ctrl.refreshMediaLibraryIfChanged();
      expect(ctrl.mediaLibrarySnapshot.effects.files.length).toBe(countBefore + 1);
      expect(() => ctrl.handleSystemResume()).not.toThrow();
    } finally {
      ctrl.dispose();
    }
  });

  it('DESK-014: reclaims kill -9 orphan root .tmp files and recent abandoned OS temp render dirs on cold start', () => {
    const base = makeTempDir('dramacut-desk014-');
    const storageRoot = path.join(base, 'storage');
    const fakeOsTmp = path.join(base, 'ostmp');
    fs.mkdirSync(storageRoot, { recursive: true });
    fs.mkdirSync(fakeOsTmp, { recursive: true });

    // Live protected files MUST survive
    const liveLib = path.join(storageRoot, 'library.json');
    const liveBak = path.join(storageRoot, 'library.json.bak');
    fs.writeFileSync(liveLib, '{}', 'utf8');
    fs.writeFileSync(liveBak, '{}', 'utf8');

    // Simulated kill -9 orphan atomic-write temp files in storageRoot top-level
    const orphans = [
      path.join(storageRoot, '.library.json.12345.tmp'),
      path.join(storageRoot, '.preferences.json.67890.tmp'),
      path.join(storageRoot, '.secrets.json.99999.tmp')
    ];
    const oldDate = new Date(Date.now() - 5 * 60_000); // 5 minutes ago
    for (const f of orphans) {
      fs.writeFileSync(f, 'partial-write-data', 'utf8');
      fs.utimesSync(f, oldDate, oldDate);
    }

    // Simulated kill -9 abandoned render temp directory (5 minutes old)
    const orphanRenderDir = path.join(fakeOsTmp, 'dramacut-render-abc123');
    fs.mkdirSync(orphanRenderDir, { recursive: true });
    const orphanRenderFile = path.join(orphanRenderDir, '0.mp4');
    fs.writeFileSync(orphanRenderFile, Buffer.alloc(4096, 1));
    fs.utimesSync(orphanRenderFile, oldDate, oldDate);
    fs.utimesSync(orphanRenderDir, oldDate, oldDate);

    const res = pruneStalePreviewCache({
      storageRoot,
      includeOsTemp: true,
      osTempDir: fakeOsTmp,
      staleTmpMaxAgeMs: 60_000,
      staleOsTmpMaxAgeMs: 60_000
    });

    expect(res.deletedFiles).toBeGreaterThanOrEqual(4);
    expect(res.freedBytes).toBeGreaterThanOrEqual(4096);
    for (const f of orphans) {
      expect(fs.existsSync(f)).toBe(false);
    }
    expect(fs.existsSync(orphanRenderDir)).toBe(false);
    expect(fs.existsSync(liveLib)).toBe(true);
    expect(fs.existsSync(liveBak)).toBe(true);
  });
});

describe('Wave 6 Desktop Hardening — Wave 3 (Cold-Start, Schema Versioning, Preset Sync & Packaging)', () => {
  it('DESK-015: defers heavy cold-start media scan via runDeferredStartupAsync and persists macOS Keychain migration marker', async () => {
    const base = makeTempDir('dramacut-desk015-');
    const storageRoot = path.join(base, 'storage');
    const mediaRoot = path.join(base, 'media');
    const effectsDir = path.join(mediaRoot, '特效素材', '贴纸');
    fs.mkdirSync(storageRoot, { recursive: true });
    fs.mkdirSync(effectsDir, { recursive: true });
    fs.writeFileSync(
      path.join(effectsDir, 'fast-boot.png'),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    );

    const bootstrap = new StudioController({ storageRoot });
    savePreferences(
      {
        voiceSettings: bootstrap.voiceSettings,
        displaySettings: { ...bootstrap.displaySettings, mediaLibraryFolderPath: mediaRoot },
        mediaImportOperation: '复制（保留原件）'
      },
      storageRoot
    );
    bootstrap.dispose();

    // Deferred mode skips synchronous media tree scan in constructor
    const ctrl = new StudioController({ storageRoot, deferHeavyStartupIO: true });
    try {
      expect(ctrl.scanningMediaLibrary).toBe(true);
      expect(ctrl.mediaLibrarySnapshot.effects.files).toHaveLength(0);

      await ctrl.runDeferredStartupAsync();
      expect(ctrl.scanningMediaLibrary).toBe(false);
      expect(ctrl.mediaLibrarySnapshot.effects.files.some((f) => f.fileName === 'fast-boot.png')).toBe(
        true
      );
    } finally {
      ctrl.dispose();
    }

    // One-time macOS Keychain migration marker eliminates repeated cold-start spawns
    if (process.platform === 'darwin') {
      const prevDisable = process.env.DRAMACUT_DISABLE_KEYCHAIN_FALLBACK;
      delete process.env.DRAMACUT_DISABLE_KEYCHAIN_FALLBACK;
      try {
        const secRoot = makeTempDir('dramacut-desk015-sec-');
        const store1 = new SecretsStore(secRoot);
        store1.getAvailability();
        expect(fs.existsSync(path.join(secRoot, '.keychain-migrated.json'))).toBe(true);

        // Second cold start reads the persisted marker -> 0 /usr/bin/security spawns!
        const store2 = new SecretsStore(secRoot);
        store2.getAvailability();
        expect(store2.getKeychainProbeCount()).toBe(0);
      } finally {
        if (prevDisable !== undefined) {
          process.env.DRAMACUT_DISABLE_KEYCHAIN_FALLBACK = prevDisable;
        }
      }
    }
  });

  it('DESK-016: versions library/preferences schemas, writes pre-migration backups, blocks future-version downgrade, and syncs bundled presets incrementally', () => {
    // 1. Legacy unversioned library.json -> creates .pre-v2.bak & stamps schemaVersion on serialize
    const libRoot = makeTempDir('dramacut-desk016-lib-');
    const legacyLib = { projects: [], current: 0 };
    fs.writeFileSync(path.join(libRoot, 'library.json'), JSON.stringify(legacyLib), 'utf8');
    const loadedLegacy = loadLibraryFromDisk(libRoot);
    expect(loadedLegacy.locked).toBe(false);
    expect(loadedLegacy.library.schemaVersion).toBe(CURRENT_LIBRARY_SCHEMA_VERSION);
    expect(
      fs.existsSync(path.join(libRoot, `library.json.pre-v${CURRENT_LIBRARY_SCHEMA_VERSION}.bak`))
    ).toBe(true);

    const serialized = JSON.parse(serializeLibraryForDisk(loadedLegacy.library)) as {
      schemaVersion?: number;
    };
    expect(serialized.schemaVersion).toBe(CURRENT_LIBRARY_SCHEMA_VERSION);

    // 2. Future schemaVersion (> current) -> locks read-only & refuses downgrade overwrite from older .bak
    const futureRoot = makeTempDir('dramacut-desk016-future-');
    fs.writeFileSync(
      path.join(futureRoot, 'library.json'),
      JSON.stringify({ schemaVersion: CURRENT_LIBRARY_SCHEMA_VERSION + 10, projects: [], current: 0 }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(futureRoot, 'library.json.bak'),
      JSON.stringify({ schemaVersion: 1, projects: [], current: 0 }),
      'utf8'
    );
    const loadedFuture = loadLibraryFromDisk(futureRoot);
    expect(loadedFuture.locked).toBe(true);
    expect(loadedFuture.issue).toContain('更新版本');

    // 3. Incremental bundled presets sync respects user deletions while delivering new v2 presets
    const presetBase = makeTempDir('dramacut-desk016-presets-');
    const bundled = path.join(presetBase, 'bundled');
    const userMedia = path.join(presetBase, 'user-media');
    const bundledStickerDir = path.join(bundled, '特效素材', '贴纸');
    fs.mkdirSync(bundledStickerDir, { recursive: true });
    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    fs.writeFileSync(path.join(bundledStickerDir, 'v1_preset.png'), pngHeader);

    // First launch copies v1_preset.png and writes structured v2 manifest
    const r1 = ensureStandardMediaLibraryStructure(userMedia, { bundledPresetsRootOverride: bundled });
    expect(r1.copiedCount).toBe(1);
    const userV1Path = path.join(userMedia, '特效素材', '贴纸', 'v1_preset.png');
    expect(fs.existsSync(userV1Path)).toBe(true);

    const markerPath = path.join(userMedia, '特效素材', EFFECTS_INITIALIZED_MARKER);
    const manifest1 = JSON.parse(fs.readFileSync(markerPath, 'utf8')) as {
      version: number;
      syncedFiles: string[];
    };
    expect(manifest1.version).toBe(2);
    expect(manifest1.syncedFiles).toContain('特效素材/贴纸/v1_preset.png');

    // User deletes v1_preset.png, and an app update ships v2_new_preset.png
    fs.unlinkSync(userV1Path);
    fs.writeFileSync(path.join(bundledStickerDir, 'v2_new_preset.png'), pngHeader);

    const r2 = ensureStandardMediaLibraryStructure(userMedia, { bundledPresetsRootOverride: bundled });
    expect(r2.copiedCount).toBe(1);
    expect(fs.existsSync(userV1Path)).toBe(false); // user deletion respected!
    expect(fs.existsSync(path.join(userMedia, '特效素材', '贴纸', 'v2_new_preset.png'))).toBe(true);
  });

  it('DESK-017: self-heals corrupt preferences.json from .bak, saves .corrupt backup, and surfaces user notice', () => {
    const root = makeTempDir('dramacut-desk017-');
    const bootstrap = new StudioController({ storageRoot: root });
    const basePrefs = {
      voiceSettings: bootstrap.voiceSettings,
      displaySettings: { ...bootstrap.displaySettings, appearance: '白天模式' as const },
      mediaImportOperation: '复制（保留原件）' as const
    };
    bootstrap.dispose();

    // Two saves create both preferences.json (v2) and valid preferences.json.bak
    savePreferences(basePrefs, root);
    savePreferences(
      {
        ...basePrefs,
        displaySettings: { ...basePrefs.displaySettings, includeProjectNameInExport: true }
      },
      root
    );
    const savedRaw = JSON.parse(fs.readFileSync(path.join(root, 'preferences.json'), 'utf8')) as {
      schemaVersion?: number;
    };
    expect(savedRaw.schemaVersion).toBe(CURRENT_PREFERENCES_SCHEMA_VERSION);

    // Corrupt primary preferences.json
    fs.writeFileSync(path.join(root, 'preferences.json'), '{"displaySettings":', 'utf8');

    const res = loadPreferencesWithMeta(root);
    expect(res.prefs.displaySettings.appearance).toBe('白天模式');
    expect(res.notice).toContain('preferences.json');
    expect(res.notice).toContain('恢复');
    expect(res.corruptBackupPath && fs.existsSync(res.corruptBackupPath)).toBe(true);

    // Primary preferences.json on disk is self-healed to valid JSON
    const healed = JSON.parse(fs.readFileSync(path.join(root, 'preferences.json'), 'utf8')) as {
      displaySettings?: { appearance?: string };
    };
    expect(healed.displaySettings?.appearance).toBe('白天模式');
  });

  it('DESK-019 / DESK-021 / DESK-022 / DESK-023: enforces reload guard, audio release, macOS permissions & NSIS safe install options', () => {
    const rootDir = path.resolve(__dirname, '..');

    const builderYml = fs.readFileSync(path.join(rootDir, 'electron-builder.yml'), 'utf8');
    expect(builderYml).toContain('NSDesktopFolderUsageDescription');
    expect(builderYml).toContain('NSDocumentsFolderUsageDescription');
    expect(builderYml).toContain('NSDownloadsFolderUsageDescription');
    expect(builderYml).toContain('NSRemovableVolumesUsageDescription');
    expect(builderYml).toContain('perMachine: false');
    expect(builderYml).toContain('deleteAppDataOnUninstall: false');
    expect(builderYml).toContain('createDesktopShortcut: true');
    expect(builderYml).toContain('createStartMenuShortcut: true');

    const mainSrc = fs.readFileSync(path.join(rootDir, 'src/main/index.ts'), 'utf8');
    expect(mainSrc).toContain('deferHeavyStartupIO: true');
    expect(mainSrc).toContain('runDeferredStartupAsync()');
    expect(mainSrc).toContain('仍要重新加载');

    const mediaCoverSrc = fs.readFileSync(
      path.join(rootDir, 'src/renderer/components/MediaCover.tsx'),
      'utf8'
    );
    expect(mediaCoverSrc).toContain("audio.removeAttribute('src')");
    expect(mediaCoverSrc).toContain('audio.load()');

    const effectsStageSrc = fs.readFileSync(
      path.join(rootDir, 'src/renderer/components/EffectsStage.tsx'),
      'utf8'
    );
    expect(effectsStageSrc).toContain("audio.removeAttribute('src')");
    expect(effectsStageSrc).toContain('releaseStageAudio');
  });
});
