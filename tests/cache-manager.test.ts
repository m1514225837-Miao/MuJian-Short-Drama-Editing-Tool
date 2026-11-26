import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_PREVIEW_MAX_AGE_MS,
  clearStorageCache,
  inspectStorageCache,
  pruneStalePreviewCache
} from '@main/cache-manager';
import { StudioController } from '@main/studio-controller';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'dramacut-cache-test-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeSizedFile(filePath: string, sizeBytes: number, mtimeMs?: number): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, Buffer.alloc(sizeBytes, 0x61));
  if (mtimeMs !== undefined) {
    const sec = mtimeMs / 1000;
    fs.utimesSync(filePath, sec, sec);
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
});

describe('cache-manager: inspection, safe cleanup & stale preview pruning', () => {
  it('classifies all 4 cache categories and keeps protected data completely separate', () => {
    const root = makeTempDir();

    // Protected data
    writeSizedFile(path.join(root, 'library.json'), 1000);
    writeSizedFile(path.join(root, 'preferences.json'), 300);
    writeSizedFile(path.join(root, 'secrets.json'), 200);
    writeSizedFile(path.join(root, 'EffectsAssets', 'Icons', 'coin.png'), 400);
    writeSizedFile(path.join(root, 'EffectsAssets', 'SFX', 'ding.wav'), 500);
    writeSizedFile(path.join(root, 'Models', 'ggml-base.bin'), 8000);

    // Cache files
    writeSizedFile(path.join(root, 'Cache', 'preview-stitch-AAA.mp4'), 2048);
    writeSizedFile(path.join(root, 'Cache', 'preview-timeline-BBB.mp4'), 1024);
    writeSizedFile(path.join(root, 'Cache', 'hash123-100.jpg'), 512);
    writeSizedFile(path.join(root, 'media-thumbs', 'thumb1.jpg'), 600);
    writeSizedFile(path.join(root, 'media-thumbs', 'thumb1.meta.json'), 100);
    writeSizedFile(path.join(root, 'media-thumbs', 'wf-abc.json'), 88);
    writeSizedFile(path.join(root, 'EffectsOverlayProxyCache', 'proxy_1_v1.webm'), 4096);
    writeSizedFile(path.join(root, 'EffectsSFXCache', 'sfx_v1_pack_coin.wav'), 768);

    const summary = inspectStorageCache(root);
    const byKey = Object.fromEntries(summary.categories.map((c) => [c.key, c]));

    expect(byKey.previews.sizeBytes).toBe(2048 + 1024);
    expect(byKey.previews.fileCount).toBe(2);

    expect(byKey.proxies.sizeBytes).toBe(4096);
    expect(byKey.proxies.fileCount).toBe(1);

    expect(byKey.thumbnails.sizeBytes).toBe(512 + 600 + 100 + 88);
    expect(byKey.thumbnails.fileCount).toBe(4);

    expect(byKey.sfx.sizeBytes).toBe(768);
    expect(byKey.sfx.fileCount).toBe(1);

    expect(summary.totalBytes).toBe(2048 + 1024 + 4096 + 512 + 600 + 100 + 88 + 768);
    expect(summary.totalFiles).toBe(8);
    expect(summary.whisperModelsBytes).toBe(8000);
    expect(summary.protectedDataBytes).toBe(1000 + 300 + 200 + 400 + 500 + 8000);
  });

  it('clears selected or all cache categories without ever touching projects, secrets, assets, or models', () => {
    const root = makeTempDir();
    const outsideDir = makeTempDir('dramacut-outside-');
    const outsideTarget = path.join(outsideDir, 'must-survive.txt');
    writeSizedFile(outsideTarget, 128);

    // Protected files
    const libraryFile = path.join(root, 'library.json');
    const prefsFile = path.join(root, 'preferences.json');
    const secretsFile = path.join(root, 'secrets.json');
    const customIcon = path.join(root, 'EffectsAssets', 'Icons', 'badge.png');
    const customSFX = path.join(root, 'EffectsAssets', 'SFX', 'boom.wav');
    const modelFile = path.join(root, 'Models', 'ggml-large.bin');
    const customUserNote = path.join(root, 'user-note.txt');

    writeSizedFile(libraryFile, 900);
    writeSizedFile(prefsFile, 300);
    writeSizedFile(secretsFile, 250);
    writeSizedFile(customIcon, 450);
    writeSizedFile(customSFX, 550);
    writeSizedFile(modelFile, 5000);
    writeSizedFile(customUserNote, 50);

    // Cache files
    const preview1 = path.join(root, 'Cache', 'preview-stitch-1.mp4');
    const sourceThumb = path.join(root, 'Cache', 'abc-100.jpg');
    const mediaThumb = path.join(root, 'media-thumbs', 'sub', 'm1.jpg');
    const proxyFile = path.join(root, 'EffectsOverlayProxyCache', 'proxy_a_v1.mp4');
    const sfxCacheFile = path.join(root, 'EffectsSFXCache', 'sfx_v1_x.wav');

    writeSizedFile(preview1, 2000);
    writeSizedFile(sourceThumb, 400);
    writeSizedFile(mediaThumb, 600);
    writeSizedFile(proxyFile, 3000);
    writeSizedFile(sfxCacheFile, 500);

    // Put a symlink inside Cache/ pointing outside storageRoot -> must NOT follow/delete target
    fs.symlinkSync(outsideTarget, path.join(root, 'Cache', 'preview-stitch-link.mp4'));

    // 1. Selective clear: previews only
    const previewRes = clearStorageCache({ storageRoot: root, categories: ['previews'] });
    expect(previewRes.deletedFiles).toBe(1);
    expect(previewRes.freedBytes).toBe(2000);
    expect(fs.existsSync(preview1)).toBe(false);
    expect(fs.existsSync(sourceThumb)).toBe(true);
    expect(fs.existsSync(mediaThumb)).toBe(true);
    expect(fs.existsSync(proxyFile)).toBe(true);
    expect(fs.existsSync(sfxCacheFile)).toBe(true);
    expect(fs.existsSync(outsideTarget)).toBe(true);

    // 2. Full cache clear
    const allRes = clearStorageCache({ storageRoot: root });
    expect(allRes.deletedFiles).toBe(4);
    expect(allRes.freedBytes).toBe(400 + 600 + 3000 + 500);
    expect(allRes.skippedFiles).toBe(0);
    expect(allRes.summary.totalFiles).toBe(0);
    expect(allRes.summary.totalBytes).toBe(0);

    // All protected files & outside symlink target must remain intact
    for (const p of [
      libraryFile,
      prefsFile,
      secretsFile,
      customIcon,
      customSFX,
      modelFile,
      customUserNote,
      outsideTarget
    ]) {
      expect(fs.existsSync(p)).toBe(true);
    }
    expect(allRes.summary.protectedDataBytes).toBe(900 + 300 + 250 + 450 + 550 + 5000);
  });

  it('prunes expired previews, over-cap older previews, and abandoned .tmp files while preserving fresh previews & thumbnails', () => {
    const root = makeTempDir();
    const now = 1_800_000_000_000;
    const hour = 60 * 60 * 1000;
    const day = 24 * hour;

    // Expired preview (> 3 days old) -> deleted
    const expiredPreview = path.join(root, 'Cache', 'preview-stitch-old.mp4');
    writeSizedFile(expiredPreview, 1500, now - DEFAULT_PREVIEW_MAX_AGE_MS - hour);

    // 3 previews within 3 days; test maxPreviewFiles = 2 with minAgeForCapMs = 5 min
    const newestPreview = path.join(root, 'Cache', 'preview-timeline-new1.mp4');
    const secondPreview = path.join(root, 'Cache', 'preview-timeline-new2.mp4');
    const thirdOlderPreview = path.join(root, 'Cache', 'preview-stitch-older3.mp4');
    writeSizedFile(newestPreview, 1000, now - 60_000);
    writeSizedFile(secondPreview, 1000, now - 10 * 60_000);
    writeSizedFile(thirdOlderPreview, 1200, now - 20 * 60_000);

    // Brand-new preview beyond cap (age < 5 min) -> kept to avoid disrupting active playback
    const root2 = makeTempDir();
    writeSizedFile(path.join(root2, 'Cache', 'preview-stitch-a.mp4'), 500, now - 1000);
    writeSizedFile(path.join(root2, 'Cache', 'preview-stitch-b.mp4'), 500, now - 2000);
    const activePreview = path.join(root2, 'Cache', 'preview-stitch-c.mp4');
    writeSizedFile(activePreview, 500, now - 3000);

    // Normal thumbnail older than 3 days -> MUST NOT be touched by preview pruner
    const oldThumb = path.join(root, 'Cache', 'sourcehash-50.jpg');
    writeSizedFile(oldThumb, 400, now - 10 * day);

    // Abandoned .tmp file (> 1h) -> deleted; fresh .tmp file (< 1h) -> kept
    const staleTmp = path.join(root, 'media-thumbs', 'x.jpg.uuid.tmp.jpg');
    const freshTmp = path.join(root, 'EffectsSFXCache', 'sfx.wav.uuid.tmp');
    writeSizedFile(staleTmp, 300, now - 2 * hour);
    writeSizedFile(freshTmp, 300, now - 5 * 60_000);

    const res = pruneStalePreviewCache({
      storageRoot: root,
      maxPreviewFiles: 2,
      nowMs: now
    });

    expect(res.deletedFiles).toBe(3); // expiredPreview + thirdOlderPreview + staleTmp
    expect(res.freedBytes).toBe(1500 + 1200 + 300);
    expect(fs.existsSync(expiredPreview)).toBe(false);
    expect(fs.existsSync(thirdOlderPreview)).toBe(false);
    expect(fs.existsSync(staleTmp)).toBe(false);

    expect(fs.existsSync(newestPreview)).toBe(true);
    expect(fs.existsSync(secondPreview)).toBe(true);
    expect(fs.existsSync(oldThumb)).toBe(true);
    expect(fs.existsSync(freshTmp)).toBe(true);

    // Check active recent previews are protected from cap eviction
    const res2 = pruneStalePreviewCache({
      storageRoot: root2,
      maxPreviewFiles: 2,
      nowMs: now
    });
    expect(res2.deletedFiles).toBe(0);
    expect(fs.existsSync(activePreview)).toBe(true);
  });

  it('integrates automatic startup pruning, inspection, and cleanup in StudioController', () => {
    const root = makeTempDir();
    const stalePreview = path.join(root, 'Cache', 'preview-stitch-stale.mp4');
    const freshPreview = path.join(root, 'Cache', 'preview-timeline-fresh.mp4');
    const thumbFile = path.join(root, 'media-thumbs', 'sample.jpg');

    const fourDaysAgo = Date.now() - 4 * 24 * 60 * 60 * 1000;
    writeSizedFile(stalePreview, 2048, fourDaysAgo);
    writeSizedFile(freshPreview, 1024, Date.now());
    writeSizedFile(thumbFile, 512, fourDaysAgo);

    const ctrl = new StudioController({ storageRoot: root });
    try {
      // Stale preview auto-pruned on startup; fresh preview and thumbnail kept
      expect(fs.existsSync(stalePreview)).toBe(false);
      expect(fs.existsSync(freshPreview)).toBe(true);
      expect(fs.existsSync(thumbFile)).toBe(true);

      const snap = ctrl.getSnapshot();
      expect(snap.storageRoot).toBe(root);
      expect(snap.crashLogsDir).toBeTruthy();

      const before = ctrl.getStorageCacheSummary();
      expect(before.totalFiles).toBe(2);
      expect(before.totalBytes).toBe(1024 + 512);

      const cleaned = ctrl.clearStorageCache();
      expect(cleaned.deletedFiles).toBe(2);
      expect(cleaned.freedBytes).toBe(1024 + 512);
      expect(cleaned.summary.totalFiles).toBe(0);
      expect(ctrl.message).toContain('已清理缓存');
    } finally {
      ctrl.dispose();
    }
  });
});
