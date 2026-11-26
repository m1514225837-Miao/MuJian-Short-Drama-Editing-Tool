import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { thumbnailPath } from '@main/disk-and-secrets';
import { ensureThumbnailCached, extractFrameJPEG, runFFmpeg } from '@main/media-engine';
import type { Source } from '@shared/types';
import { ClipThumbCache, clipThumbKey } from '../src/renderer/utils/clipThumbCache';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'dramacut-thumbs-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeFakeSource(filePath: string, duration: number, hash = 'hash-ep1'): Source {
  return {
    id: 'SRC-EP1',
    path: filePath,
    episode: 1,
    duration,
    width: 360,
    height: 640,
    tracks: [],
    hash,
    audio: 1,
    through: 0,
    segments: [],
    languages: [],
    visualThrough: 0,
    reviewed: [],
    highlights: [],
    forcedLanguage: '',
    error: null,
    voiceCost: 0,
    bailianTask: null,
    aiCost: 0,
    inputTokens: 0,
    outputTokens: 0,
    analysisRevision: 1,
    displaySuffix: ''
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }
});

describe('ClipThumbCache (renderer timeline thumbnails)', () => {
  it('survives StrictMode double-mount and rapid timeline mutations without dropping in-flight thumbnails', async () => {
    const cache = new ClipThumbCache({ maxEntries: 10, maxConcurrency: 4 });
    let resolveClip2!: (val: string | null) => void;
    let clip2Calls = 0;

    // Effect run #1 starts fetching clip #1 (fast) and clip #2 (slow)
    const key1 = clipThumbKey('SRC1', 0.0, 'h1');
    const key2 = clipThumbKey('SRC1', 245.6, 'h1');

    const p1 = cache.load(key1, async () => 'data:image/jpeg;base64,CLIP1');
    const p2First = cache.load(key2, () => {
      clip2Calls += 1;
      return new Promise<string | null>((resolve) => {
        resolveClip2 = resolve;
      });
    });

    expect(await p1).toBe('data:image/jpeg;base64,CLIP1');

    // Simulate StrictMode unmount/remount or user editing timeline while clip #2 is still in flight
    let notified = 0;
    const unsub = cache.subscribe(() => {
      notified += 1;
    });
    const p2Second = cache.load(key2, () => {
      clip2Calls += 1;
      return Promise.resolve('data:image/jpeg;base64,DUPLICATE');
    });

    // Deduplicated: still only 1 IPC call
    expect(clip2Calls).toBe(1);
    expect(p2Second).toBe(p2First);

    // Clip #2 resolves after effect re-run
    resolveClip2('data:image/jpeg;base64,CLIP2');
    expect(await p2Second).toBe('data:image/jpeg;base64,CLIP2');
    expect(cache.get(key2)).toBe('data:image/jpeg;base64,CLIP2');
    expect(notified).toBe(1);
    unsub();
  });

  it('re-fetches evicted keys after LRU eviction instead of permanently skipping them', async () => {
    const cache = new ClipThumbCache({ maxEntries: 2, maxConcurrency: 4 });
    let fetchCountA = 0;

    await cache.load('kA', async () => {
      fetchCountA += 1;
      return `data:image/jpeg;base64,A${fetchCountA}`;
    });
    await cache.load('kB', async () => 'data:image/jpeg;base64,B');
    await cache.load('kC', async () => 'data:image/jpeg;base64,C');

    // kA was evicted
    expect(cache.has('kA')).toBe(false);
    expect(cache.size()).toBe(2);

    // Requesting kA again cleanly re-fetches it
    const reloaded = await cache.load('kA', async () => {
      fetchCountA += 1;
      return `data:image/jpeg;base64,A${fetchCountA}`;
    });
    expect(fetchCountA).toBe(2);
    expect(reloaded).toBe('data:image/jpeg;base64,A2');
    expect(cache.get('kA')).toBe('data:image/jpeg;base64,A2');
  });

  it('does not poison keys on transient null or error responses and allows retry', async () => {
    const cache = new ClipThumbCache();
    let attempt = 0;

    const first = await cache.load('kRetry', async () => {
      attempt += 1;
      return null;
    });
    expect(first).toBeNull();
    expect(cache.has('kRetry')).toBe(false);

    const second = await cache.load('kRetry', async () => {
      attempt += 1;
      throw new Error('transient IPC error');
    });
    expect(second).toBeNull();

    const third = await cache.load('kRetry', async () => {
      attempt += 1;
      return 'data:image/jpeg;base64,OK';
    });
    expect(attempt).toBe(3);
    expect(third).toBe('data:image/jpeg;base64,OK');
    expect(cache.get('kRetry')).toBe('data:image/jpeg;base64,OK');
  });

  it('throttles concurrent fetches and ignores stale responses after clear()', async () => {
    const cache = new ClipThumbCache({ maxConcurrency: 2 });
    let active = 0;
    let peakActive = 0;
    const resolvers: Array<(v: string | null) => void> = [];

    const loads = ['k1', 'k2', 'k3', 'k4'].map((k) =>
      cache.load(k, () => {
        active += 1;
        peakActive = Math.max(peakActive, active);
        return new Promise<string | null>((resolve) => {
          resolvers.push((val) => {
            active -= 1;
            resolve(val);
          });
        });
      })
    );

    await Promise.resolve();
    expect(peakActive).toBe(2);

    // Clear while k1/k2 are active and k3/k4 are queued
    cache.clear();
    resolvers.forEach((r) => r('data:image/jpeg;base64,STALE'));
    const results = await Promise.all(loads);

    expect(results).toEqual([null, null, null, null]);
    expect(cache.size()).toBe(0);
  });

  it('changes cache key when source hash changes (relinked/replaced episode) and supports invalidate()', () => {
    const kOld = clipThumbKey('SRC1', 245.6, 'hash-old');
    const kNew = clipThumbKey('SRC1', 245.6, 'hash-new');
    expect(kOld).not.toBe(kNew);

    const cache = new ClipThumbCache();
    let notifications = 0;
    cache.subscribe(() => {
      notifications += 1;
    });
    return cache.load(kOld, async () => 'data:image/jpeg;base64,OLD').then(() => {
      expect(cache.has(kOld)).toBe(true);
      cache.invalidate(kOld);
      expect(cache.has(kOld)).toBe(false);
      expect(notifications).toBe(2);
    });
  });
});

describe('Backend thumbnail extraction & caching (media-engine)', () => {
  it('extracts valid JPEGs even when seeking near/past video stream end (audio longer than video) and repairs corrupt 0-byte cache files', async () => {
    const workDir = makeTempDir();
    const storageRoot = path.join(workDir, 'storage');
    const videoPath = path.join(workDir, 'audio_longer_than_video.mp4');

    // Create a 3.0s video with 3.6s audio (container duration ~3.6s, video ends at 3.0s)
    await runFFmpeg([
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=3.0:size=360x640:rate=25',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=3.6',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-color_range',
      'tv',
      '-c:a',
      'aac',
      '-y',
      videoPath
    ]);

    const src = makeFakeSource(videoPath, 3.6, 'test-audio-longer');

    // 1. Mid-video frame extraction works cleanly
    const midBuf = await extractFrameJPEG(src, 1.5);
    expect(midBuf.length).toBeGreaterThan(500);
    expect(midBuf[0]).toBe(0xff);
    expect(midBuf[1]).toBe(0xd8);

    // 2. Seeking past video EOF (3.4s when video ends at 3.0s) previously threw FFmpeg exit 234 -> null cover!
    const eofCachedPath = await ensureThumbnailCached(src, 3.4, storageRoot);
    expect(eofCachedPath).not.toBe('');
    const eofBytes = fs.readFileSync(eofCachedPath);
    expect(eofBytes.length).toBeGreaterThan(500);
    expect(eofBytes[0]).toBe(0xff);
    expect(eofBytes[1]).toBe(0xd8);

    // 3. Corrupt / 0-byte cached file on disk is automatically regenerated instead of returning broken data
    const cachedDst = thumbnailPath(src.hash, 1.2, storageRoot);
    fs.mkdirSync(path.dirname(cachedDst), { recursive: true });
    fs.writeFileSync(cachedDst, Buffer.alloc(0));

    const [p1, p2] = await Promise.all([
      ensureThumbnailCached(src, 1.2, storageRoot),
      ensureThumbnailCached(src, 1.2, storageRoot)
    ]);
    expect(p1).toBe(cachedDst);
    expect(p2).toBe(cachedDst);
    const repaired = fs.readFileSync(cachedDst);
    expect(repaired.length).toBeGreaterThan(500);
    expect(repaired[0]).toBe(0xff);
    expect(repaired[1]).toBe(0xd8);
  });
});
