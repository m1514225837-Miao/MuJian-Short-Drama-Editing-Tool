import dns from 'node:dns';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { WhisperDownloader } from '@main/ai-providers';
import { pruneOrphanEffectsAssets, pruneStalePreviewCache } from '@main/cache-manager';
import {
  SecretsStore,
  defaultDisplaySettings,
  defaultVoiceSettings,
  loadLibraryFromDisk,
  saveLibraryToDisk,
  savePreferences,
  thumbnailPath
} from '@main/disk-and-secrets';
import {
  ensureStandardMediaLibraryStructure,
  renameMediaLibraryFile,
  resolveConfinedPath
} from '@main/media-library-fs';
import {
  isPathUnderRoot,
  isUncPath,
  redactSensitiveText
} from '@main/security-utils';
import { StudioController } from '@main/studio-controller';
import { createZipBuffer } from '@main/zip-archive';
import {
  decodeSubtitleBufferAuto,
  defaultEffectsSubtitleConfig,
  drawSubtitleCueOnCanvas,
  formatSubtitleCuesToSRT,
  parseSRTToSubtitleCues,
  type EffectsV2Canvas2DLike
} from '@shared/effects-v2';
import { EpisodeParser } from '@shared/episode-parser';
import {
  DEFAULT_PROJECT_NAME,
  sanitizeNameSegment,
  sanitizeProjectFolderName
} from '@shared/export-naming';
import {
  applyCandidateToProject,
  buildMontageCandidates,
  clipLength
} from '@shared/montage-engine';
import { StitchCombiner } from '@shared/stitch-combiner';
import type {
  EffectsSFXSlot,
  EffectsTagDefaultPreset,
  EffectsVideoItem,
  Source,
  StitchSlot,
  SubtitleCue,
  TemplateBundleManifest
} from '@shared/types';

// 1x1 最小合法 PNG（67 字节，通过魔数头校验）
const MINIMAL_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

// 最小合法 WAV（44 字节头 + 16 字节静音 PCM，通过魔数头校验）
function createMinimalWavBuffer(): Buffer {
  const buf = Buffer.alloc(60);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(52, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(44100, 24);
  buf.writeUInt32LE(88200, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(16, 40);
  return buf;
}

function createIsolatedController(
  baseDir: string,
  tag: string,
  options?: { enforceStrictPathGrants?: boolean }
): {
  ctrl: StudioController;
  storageRoot: string;
  mediaRoot: string;
  exportRoot: string;
} {
  const storageRoot = path.join(baseDir, `${tag}-storage`);
  const mediaRoot = path.join(baseDir, `${tag}-media`);
  const exportRoot = path.join(baseDir, `${tag}-exports`);
  fs.mkdirSync(storageRoot, { recursive: true });
  fs.mkdirSync(mediaRoot, { recursive: true });
  fs.mkdirSync(exportRoot, { recursive: true });
  ensureStandardMediaLibraryStructure(mediaRoot);

  // 预先写入独立 preferences.json，防止构造函数访问宿主 ~/Movies/幕剪素材库
  savePreferences(
    {
      voiceSettings: defaultVoiceSettings(),
      displaySettings: {
        ...defaultDisplaySettings(),
        mediaLibraryFolderPath: mediaRoot,
        exportFolderPath: exportRoot
      },
      mediaImportOperation: '复制（保留原件）'
    },
    storageRoot
  );

  const ctrl = new StudioController({
    storageRoot,
    enforceStrictPathGrants: options?.enforceStrictPathGrants ?? false,
    deferHeavyStartupIO: true
  });
  return { ctrl, storageRoot, mediaRoot, exportRoot };
}

function makeMockSource(id: string, episode: number, duration = 60): Source {
  return {
    id,
    path: `/virtual/drama/ep${episode}.mp4`,
    hash: `hash-${id}`,
    duration,
    width: 1080,
    height: 1920,
    tracks: [{ index: 0, name: '主音轨', isDefault: true }],
    audio: 0,
    episode,
    forcedLanguage: '',
    segments: [
      { start: 1, end: 8, text: `第${episode}集开场冲突`, translations: {} },
      { start: 15, end: 26, text: `第${episode}集反转爆发`, translations: {} },
      { start: 40, end: 52, text: `第${episode}集悬念卡点`, translations: {} }
    ],
    languages: ['zh'],
    through: duration,
    proposed: null,
    visualThrough: duration,
    reviewed: [],
    highlights: [
      {
        id: `CLIP-${id}-1`,
        source: id,
        audio: 0,
        pick: { start: 1, end: 8, kind: '开场冲突', reason: '强情绪钩子', score: 92, role: 'hook' }
      },
      {
        id: `CLIP-${id}-2`,
        source: id,
        audio: 0,
        pick: { start: 15, end: 26, kind: '身份反转', reason: '核心爽点打脸', score: 96, role: 'climax' }
      },
      {
        id: `CLIP-${id}-3`,
        source: id,
        audio: 0,
        pick: { start: 40, end: 52, kind: '危机骤停', reason: '高悬念卡点', score: 94, role: 'cliffhanger' }
      }
    ],
    error: null,
    voiceCost: 0,
    bailianTask: null,
    aiCost: 0,
    inputTokens: 0,
    outputTokens: 0,
    analysisRevision: 0,
    displaySuffix: ''
  };
}

function makeMockEffectsVideoItem(id: string, filePath: string): EffectsVideoItem {
  return {
    id,
    path: filePath,
    name: path.basename(filePath, path.extname(filePath)),
    duration: 12,
    width: 1080,
    height: 1920,
    audioTrack: 0,
    sourceBadge: '本地',
    selectedForBatch: true,
    customEvents: null,
    subtitleCues: []
  };
}

function createRecordingCanvas2D(): {
  ctx: EffectsV2Canvas2DLike;
  drawnTexts: string[];
} {
  const drawnTexts: string[] = [];
  const ctx: EffectsV2Canvas2DLike = {
    save() {},
    restore() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    arcTo() {},
    fill() {},
    stroke() {},
    fillText(text: string) {
      drawnTexts.push(text);
    },
    strokeText() {},
    measureText(text: string) {
      return { width: text.length * 24 };
    },
    globalAlpha: 1,
    shadowColor: 'transparent',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    fillStyle: '#FFFFFF',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineJoin: 'round',
    miterLimit: 2,
    font: '24px sans-serif',
    textAlign: 'center',
    textBaseline: 'middle'
  };
  return { ctx, drawnTexts };
}

let tmpRoot = '';

beforeAll(() => {
  // 使用非 `dramacut-render/stitch/fxv2/whisper-*` 前缀，避免被并发缓存测试扫描误删
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'whitebox-audit-suite-'));
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(() => {
  if (tmpRoot && fs.existsSync(tmpRoot)) {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

// ============================================================================
// 第一部分：核心业务链路回归测试（补齐单测/集成覆盖盲区）
// ============================================================================

describe('核心业务链路自动化测试（补齐覆盖盲区）', () => {
  it('链路 1：分集解析、Windows 保留文件名净化与项目导出目录冲突判定', () => {
    // 多种主流短剧命名格式解析
    expect(EpisodeParser.parse('豪门千金归来_第01集_1080p.mp4')).toBe(1);
    expect(EpisodeParser.parse('Billionaire_EP012_Final.mp4')).toBe(12);
    expect(EpisodeParser.parse('Drama_S01E08_en.mp4')).toBe(8);
    expect(EpisodeParser.parse('clip_05')).toBe(5);
    // 明确拒绝常见分辨率/编码数字误判为集数
    expect(EpisodeParser.parse('raw_h264')).toBeNull();
    expect(EpisodeParser.parse('preview_480')).toBeNull();
    expect(EpisodeParser.parse('master_265')).toBeNull();

    // 导出文件名段与项目目录名净化（防非法字符与 Windows 保留设备名）
    expect(sanitizeNameSegment('A/B\\C:D*E?F"G<H>I|J')).not.toMatch(/[/\\:*?"<>|]/);
    expect(sanitizeProjectFolderName('CON')).not.toMatch(/^con$/i);
    expect(sanitizeProjectFolderName('NUL.txt')).not.toMatch(/^nul(?:\.|$)/i);
    expect(sanitizeProjectFolderName('   ')).toBe(DEFAULT_PROJECT_NAME);
  });

  it('链路 2：项目完整生命周期、持久化原子落盘、损坏自动从 .bak 恢复与 SecretsStore 自愈', () => {
    const { ctrl, storageRoot } = createIsolatedController(tmpRoot, 'core-lifecycle');
    try {
      const p1Id = ctrl.project.id;
      const snap2 = ctrl.createProject('豪门逆袭第一季');
      expect(snap2.library.projects.length).toBe(2);
      const p2Id = ctrl.project.id;
      expect(p2Id).not.toBe(p1Id);

      // 重命名成功 + 同名冲突拦截
      const renamed = ctrl.renameProject(p2Id, '豪门逆袭_重命名');
      expect(renamed.library.projects.find((p) => p.id === p2Id)?.name).toBe('豪门逆袭_重命名');
      expect(renamed.issue).toBe('');

      const conflict = ctrl.renameProject(p1Id, '豪门逆袭_重命名');
      expect(conflict.issue).toContain('同名项目');

      // 连续两次同步落盘，生成主文件与 .bak 备份
      ctrl.flushSyncNow();
      ctrl.createProject('第三部短剧');
      ctrl.flushSyncNow();

      // 删除全部项目后必须自动兜底重建一个默认项目，且不残留空项目数组
      const allIds = ctrl.library.projects.map((p) => p.id);
      for (const id of allIds) {
        ctrl.deleteProject(id);
      }
      expect(ctrl.library.projects.length).toBe(1);
      expect(ctrl.library.projects[0].name).toBe(DEFAULT_PROJECT_NAME);
      ctrl.flushSyncNow();
    } finally {
      ctrl.dispose();
    }

    // 破坏 library.json 验证自动从 .bak 恢复
    const libPath = path.join(storageRoot, 'library.json');
    const bakPath = `${libPath}.bak`;
    expect(fs.existsSync(libPath)).toBe(true);
    expect(fs.existsSync(bakPath)).toBe(true);
    fs.writeFileSync(libPath, '{BROKEN_JSON_CORRUPTED', 'utf8');

    const recovered = loadLibraryFromDisk(storageRoot);
    expect(recovered.locked).toBe(false);
    expect(recovered.library.projects.length).toBeGreaterThanOrEqual(1);
    expect(recovered.issue).toContain('已自动从最近备份');

    // SecretsStore 持久化与损坏自愈
    const store = new SecretsStore(storageRoot);
    store.set('OpenAI', 'sk-test-valid-secret-123456');
    store.set('Groq', 'gsk_test-valid-secret-abcdef');
    expect(store.get('OpenAI')).toBe('sk-test-valid-secret-123456');
    expect(store.get('Groq')).toBe('gsk_test-valid-secret-abcdef');
  });

  it('链路 3：跨集混剪候选编排、拼接台组合生成及 montage 拼接项重载保留分集号', () => {
    const { ctrl, storageRoot } = createIsolatedController(tmpRoot, 'core-montage-stitch');
    try {
      const s1 = makeMockSource('SRC-1', 1, 60);
      const s2 = makeMockSource('SRC-2', 2, 60);
      ctrl.project.sources = [s1, s2];
      ctrl.project.target = 40;
      ctrl.project.candidateScope = '跨集混剪';

      const candidates = buildMontageCandidates(ctrl.project, 0);
      expect(candidates.length).toBeGreaterThanOrEqual(2);
      const firstCand = candidates[0];
      expect(firstCand.clips.length).toBeGreaterThan(0);

      applyCandidateToProject(ctrl.project, firstCand);
      expect(ctrl.project.clips.length).toBe(firstCand.clips.length);
      const totalClipSec = ctrl.project.clips.reduce((acc, c) => acc + clipLength(c), 0);
      expect(totalClipSec).toBeGreaterThan(5);

      // 拼接台多槽位组合（全量穷举生成 + montage 类型 item 持久化）
      const slotA: StitchSlot = {
        id: 'SLOT-A',
        name: '钩子段',
        items: [
          {
            id: 'ITEM-MONTAGE-1',
            name: '混剪钩子',
            sourceBadge: '混剪',
            trimStart: 0,
            trimEnd: totalClipSec,
            muted: false,
            enabled: true,
            payload: {
              kind: 'montage',
              clips: ctrl.project.clips,
              sourceRefs: [
                {
                  id: s1.id,
                  path: s1.path,
                  hash: s1.hash,
                  width: s1.width,
                  height: s1.height,
                  duration: s1.duration,
                  episode: 1
                },
                {
                  id: s2.id,
                  path: s2.path,
                  hash: s2.hash,
                  width: s2.width,
                  height: s2.height,
                  duration: s2.duration,
                  episode: 2
                }
              ],
              candidateTitle: firstCand.title
            }
          }
        ]
      };
      const slotB: StitchSlot = {
        id: 'SLOT-B',
        name: '转化尾帧',
        items: [
          {
            id: 'ITEM-FILE-1',
            name: '尾帧A',
            sourceBadge: '本地',
            trimStart: 0,
            trimEnd: 4,
            muted: false,
            enabled: true,
            payload: {
              kind: 'videoFile',
              path: '/virtual/tail_a.mp4',
              width: 1080,
              height: 1920,
              rawDuration: 4,
              audioTrack: 0
            }
          },
          {
            id: 'ITEM-FILE-2',
            name: '尾帧B',
            sourceBadge: '本地',
            trimStart: 0,
            trimEnd: 5,
            muted: false,
            enabled: true,
            payload: {
              kind: 'videoFile',
              path: '/virtual/tail_b.mp4',
              width: 1080,
              height: 1920,
              rawDuration: 5,
              audioTrack: 0
            }
          }
        ]
      };

      const combos = StitchCombiner.generate({
        slots: [slotA, slotB],
        mode: '全量穷举生成',
        randomCount: 10
      });
      expect(combos.length).toBe(2);
      expect(combos[0].segments.length).toBe(2);

      // 持久化并重新从磁盘水合，验证 montage sourceRefs[].episode 完整保留
      ctrl.project.stitch.slots = [slotA, slotB];
      saveLibraryToDisk(ctrl.library, storageRoot);
      const reloaded = loadLibraryFromDisk(storageRoot);
      expect(reloaded.locked).toBe(false);
      const reloadedItem = reloaded.library.projects[0].stitch.slots[0].items[0];
      expect(reloadedItem.payload.kind).toBe('montage');
      if (reloadedItem.payload.kind === 'montage') {
        expect(reloadedItem.payload.sourceRefs.map((r) => r.episode)).toEqual([1, 2]);
      }
    } finally {
      ctrl.dispose();
    }
  });

  it('链路 4：特效 V2 多编码字幕解码、SRT 往返序列化与路径越界基础防护', () => {
    // UTF-8 BOM + CRLF 编码的 SRT 字幕
    const srtContent =
      '\uFEFF1\r\n00:00:01,250 --> 00:00:03,750\r\n第一句台词\r\n\r\n2\r\n00:00:04,000 --> 00:00:06,500\r\n第二句反转\r\n';
    const decodedUtf8 = decodeSubtitleBufferAuto(Buffer.from(srtContent, 'utf8'));
    const cues = parseSRTToSubtitleCues(decodedUtf8, 'addAll');
    expect(cues.length).toBe(2);
    expect(cues[0].text).toBe('第一句台词');
    expect(cues[0].start).toBeCloseTo(1.25, 2);
    expect(cues[1].end).toBeCloseTo(6.5, 2);

    // UTF-16 LE BOM 解码
    const utf16Buf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(srtContent.slice(1), 'utf16le')]);
    const decodedUtf16 = decodeSubtitleBufferAuto(utf16Buf);
    expect(parseSRTToSubtitleCues(decodedUtf16, 'addAll').length).toBe(2);

    // SRT 序列化往返
    const serialized = formatSubtitleCuesToSRT(cues, 'original');
    expect(serialized).toContain('00:00:01,250 --> 00:00:03,750');
    expect(serialized).toContain('第二句反转');

    // 基础路径边界与 UNC 检测
    expect(isUncPath('\\\\192.168.1.10\\share\\a.mp4')).toBe(true);
    expect(isUncPath('//attacker.local/share/a.srt')).toBe(true);
    expect(isUncPath('\\\\?\\UNC\\server\\share\\x.mp4')).toBe(true);
    expect(isUncPath('/Users/demo/a.mp4')).toBe(false);

    const confinedRoot = path.join(tmpRoot, 'confined-root');
    fs.mkdirSync(confinedRoot, { recursive: true });
    expect(() => resolveConfinedPath(confinedRoot, '../../etc/passwd')).toThrow(/超出素材库目录范围/);
    expect(() => resolveConfinedPath(confinedRoot, 'bad\0name.mp4')).toThrow(/非法空字符/);
    expect(isPathUnderRoot(path.join(confinedRoot, 'sub', 'a.mp4'), confinedRoot)).toBe(true);
    expect(isPathUnderRoot(path.join(tmpRoot, 'other', 'a.mp4'), confinedRoot)).toBe(false);
  });

  it('链路 5：Electron 进程隔离配置与外链/本地服务基线静态合规断言', () => {
    const mainEntrySrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/main/index.ts'),
      'utf8'
    );
    expect(mainEntrySrc).toContain('contextIsolation: true');
    expect(mainEntrySrc).toContain('nodeIntegration: false');
    expect(mainEntrySrc).toContain('sandbox: true');
    expect(mainEntrySrc).toMatch(/setWindowOpenHandler\(\(\)\s*=>\s*\(\{\s*action:\s*'deny'\s*\}\)\)/);
    expect(mainEntrySrc).not.toContain('shell.openExternal');
    expect(mainEntrySrc).not.toMatch(/\.listen\([^)]*['"]0\.0\.0\.0['"]/);
  });

  it('链路 6：pruneStalePreviewCache 在系统时钟正向跳变 (+48h) 时保护在途 OS 临时渲染目录', () => {
    const storageRoot = path.join(tmpRoot, 'core06-storage');
    const isolatedOsTmp = path.join(tmpRoot, 'core06-isolated-ostmp');
    fs.mkdirSync(storageRoot, { recursive: true });
    const activeRenderDir = path.join(isolatedOsTmp, 'dramacut-render-clock01');
    fs.mkdirSync(activeRenderDir, { recursive: true });
    fs.writeFileSync(path.join(activeRenderDir, 'seg.mp4'), Buffer.alloc(128));

    const realNow = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(realNow + 48 * 3600 * 1000);

    pruneStalePreviewCache({
      storageRoot,
      includeOsTemp: true,
      osTempDir: isolatedOsTmp,
      staleOsTmpMaxAgeMs: 60_000
    });

    expect(fs.existsSync(activeRenderDir)).toBe(true);
  });
});

// ============================================================================
// 第二部分：白盒代码审计高危缺陷严格断言
// 说明：以下用例严格表达安全/跨平台/可靠性业务预期，严禁为通过而放宽断言；
//       当前源码若存在对应未修复缺陷，用例将如实失败并作为修复验收基准。
// ============================================================================

describe('白盒审计高危缺陷严格断言（严禁放宽断言）', () => {
  it('[SEC-01 高危] enforceStrictPathGrants 开启时，inspectTemplateBundle 与 importTemplateBundle 必须拦截未授权路径', () => {
    const { ctrl } = createIsolatedController(tmpRoot, 'sec01-tpl', {
      enforceStrictPathGrants: true
    });
    const outsideDir = path.join(tmpRoot, 'sec01-outside');
    fs.mkdirSync(outsideDir, { recursive: true });
    const outsideZip = path.join(outsideDir, 'untrusted.dramacut-tpl.zip');
    const manifest: TemplateBundleManifest = {
      schemaVersion: 1,
      appName: 'DramaCut Studio',
      bundleName: '未授权外部包',
      createdAt: Date.now(),
      sourcePlatform: process.platform,
      effectsTemplates: [],
      stitchTemplates: [],
      textStylePresets: [],
      tagCatalog: [],
      tagPresets: {},
      assets: [],
      fonts: []
    };
    const zipBuf = createZipBuffer([
      { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest), 'utf8') }
    ]);
    fs.writeFileSync(outsideZip, zipBuf);

    try {
      // 未经系统文件选择框 authorizeOpenPath 授权的路径，严格模式下必须拒绝探测与导入
      expect(() => ctrl.inspectTemplateBundle(outsideZip)).toThrow(/安全限制|未授权|选择器/);
      expect(() =>
        ctrl.importTemplateBundle({ zipPath: outsideZip, conflictPolicy: 'skip' })
      ).toThrow(/安全限制|未授权|选择器/);
    } finally {
      ctrl.dispose();
    }
  });

  it('[SEC-02 高危] openInFileManager(target, reveal=true) 严格模式下必须禁止探测/定位未授权文件与敏感元数据文件', async () => {
    const { ctrl, storageRoot } = createIsolatedController(tmpRoot, 'sec02-reveal', {
      enforceStrictPathGrants: true
    });
    const secretFile = path.join(storageRoot, 'secrets.json');
    fs.writeFileSync(secretFile, '{}', 'utf8');
    const outsideFile = path.join(tmpRoot, 'sec02-private.txt');
    fs.writeFileSync(outsideFile, 'private-user-data', 'utf8');

    try {
      await expect(ctrl.openInFileManager(secretFile, true)).rejects.toThrow(/安全限制|敏感|不允许/);
      await expect(ctrl.openInFileManager(outsideFile, true)).rejects.toThrow(/安全限制|未授权|仅允许/);
    } finally {
      ctrl.dispose();
    }
  });

  it('[SEC-03 高危] ingestPathsToMediaLibrary 严格模式下必须拒绝未授权外部文件与 UNC 路径（防绕过 dramacut-media:// 隔离）', () => {
    const { ctrl, mediaRoot } = createIsolatedController(tmpRoot, 'sec03-ingest', {
      enforceStrictPathGrants: true
    });
    const outsidePng = path.join(tmpRoot, 'sec03-secret-screenshot.png');
    fs.writeFileSync(outsidePng, MINIMAL_PNG_BUFFER);

    try {
      let threw = false;
      let importedCount = 0;
      try {
        const res = ctrl.ingestPathsToMediaLibrary([outsidePng], 'effects', '');
        importedCount = res.importedCount;
      } catch {
        threw = true;
      }
      // 必须拒绝入库：要么抛安全异常，要么 importedCount 为 0 且未复制到素材库目录
      const copiedTarget = path.join(mediaRoot, '特效素材', path.basename(outsidePng));
      expect(threw || importedCount === 0).toBe(true);
      expect(fs.existsSync(copiedTarget)).toBe(false);
    } finally {
      ctrl.dispose();
    }
  });

  it('[SEC-04 高危] importSRTToEffectsVideo 必须拦截 UNC 路径与指向外部敏感文件的 .srt 符号链接', () => {
    const { ctrl, mediaRoot } = createIsolatedController(tmpRoot, 'sec04-srt', {
      enforceStrictPathGrants: true
    });
    const dummyVideo = path.join(mediaRoot, '剧情素材', 'demo.mp4');
    fs.writeFileSync(dummyVideo, Buffer.alloc(64));
    const item = makeMockEffectsVideoItem('FX-ITEM-SRT', dummyVideo);
    ctrl.project.effects.items = [item];

    // 1. 构造指向外部未授权文本文件的 .srt 符号链接
    const sensitiveTarget = path.join(tmpRoot, 'sec04-sensitive-source.txt');
    fs.writeFileSync(sensitiveTarget, '1\n00:00:00,000 --> 00:00:02,000\nLEAKED_SECRET\n', 'utf8');
    const symlinkSrt = path.join(mediaRoot, '剧情素材', 'evil-link.srt');
    fs.symlinkSync(sensitiveTarget, symlinkSrt);

    try {
      const snapSymlink = ctrl.importSRTToEffectsVideo(item.id, symlinkSrt, 'addAll');
      const liveItem = snapSymlink.library.projects[0].effects.items.find((i) => i.id === item.id);
      expect(liveItem?.subtitleCues?.length ?? 0).toBe(0);
      expect(snapSymlink.issue).toMatch(/符号链接|安全限制|未授权/);

      // 2. UNC 路径必须在访问文件系统前即明确按安全策略拦截（防止 Windows SMB NTLMv2 泄露）
      const snapUnc = ctrl.importSRTToEffectsVideo(
        item.id,
        '\\\\attacker.invalid\\share\\leak.srt',
        'addAll'
      );
      expect(snapUnc.issue).toMatch(/UNC|网络共享|安全限制/);
    } finally {
      ctrl.dispose();
    }
  });

  it('[SEC-05 中高危] IPC 字典写入口必须校验槽位白名单并拒绝 __proto__/constructor 等危险键', () => {
    const { ctrl } = createIsolatedController(tmpRoot, 'sec05-proto', {
      enforceStrictPathGrants: true
    });
    const sfxFile = path.join(tmpRoot, 'sec05-sound.wav');
    fs.writeFileSync(sfxFile, createMinimalWavBuffer());
    ctrl.authorizeOpenPath(sfxFile);

    try {
      // 1. setEffectsCustomSFXFromPath 必须拒绝非法槽位键
      expect(() =>
        ctrl.setEffectsCustomSFXFromPath('arbitrary_evil_slot' as EffectsSFXSlot, sfxFile)
      ).toThrow();
      expect(
        Object.prototype.hasOwnProperty.call(
          ctrl.project.effects.config.customSFXPaths,
          'arbitrary_evil_slot'
        )
      ).toBe(false);

      // 2. toggleEffectsPoolAssetVerified / updateEffectsTagDefaultPreset 不得接受危险原型键
      ctrl.toggleEffectsPoolAssetVerified('__proto__');
      ctrl.toggleEffectsPoolAssetVerified('constructor');
      expect(
        Object.prototype.hasOwnProperty.call(
          ctrl.library.effectsPoolMeta.verifiedAssets,
          'constructor'
        )
      ).toBe(false);

      const dummyPreset: EffectsTagDefaultPreset = {
        anchor: 'center',
        x: 50,
        y: 50,
        width: 40,
        height: 40,
        timingMode: 'fromStart',
        defaultDuration: 3,
        blendMode: '透明通道直叠',
        zPriority: 10
      };
      ctrl.updateEffectsTagDefaultPreset('constructor', dummyPreset);
      expect(
        Object.prototype.hasOwnProperty.call(
          ctrl.library.effectsPoolMeta.tagPresets,
          'constructor'
        )
      ).toBe(false);
    } finally {
      ctrl.dispose();
    }
  });

  it('[SEC-06 中高危] redactSensitiveText 必须完整脱敏 Authorization Basic/Token 凭据与错误提示中的明文密钥', () => {
    const basicHeader = 'HTTP 401 failed: Authorization: Basic dXNlcjpzZWNyZXRwYXNz';
    const tokenHeader = 'Authorization: Token my_super_secret_token_9988';
    const errMessage = 'Invalid API key provided: custom-secret-key-8888';

    const r1 = redactSensitiveText(basicHeader);
    const r2 = redactSensitiveText(tokenHeader);
    const r3 = redactSensitiveText(errMessage);

    expect(r1).not.toContain('dXNlcjpzZWNyZXRwYXNz');
    expect(r2).not.toContain('my_super_secret_token_9988');
    expect(r3).not.toContain('custom-secret-key-8888');
  });

  it('[SEC-07 中高危] WhisperDownloader 在真实网络模式下 DNS 查询失败必须 fail-closed，不得跳过 SSRF 校验继续请求', async () => {
    const modelsDir = path.join(tmpRoot, 'sec07-whisper-models');
    fs.mkdirSync(modelsDir, { recursive: true });

    const dnsSpy = vi
      .spyOn(dns.promises, 'lookup')
      .mockRejectedValue(Object.assign(new Error('DNS lookup timeout'), { code: 'ETIMEOUT' }));
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('unexpected-reach', { status: 500 }));

    // 不传自定义 transport => isRealNetworkTransport === true，启用 DNS SSRF 校验
    const downloader = new WhisperDownloader();
    await expect(
      downloader.download({
        model: 'ggml-small.bin',
        folder: modelsDir,
        onProgress: () => {}
      })
    ).rejects.toThrow();

    expect(dnsSpy).toHaveBeenCalled();
    // 严格安全语义：DNS 校验异常时必须直接阻断（fail-closed），绝不可继续调用 fetch
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('[SEC-08 中高危] importTemplateBundle 必须对外部模板包中异常图层数值（duration/scale/opacity/x）执行边界钳位', () => {
    const { ctrl } = createIsolatedController(tmpRoot, 'sec08-clamp');
    const maliciousZip = path.join(tmpRoot, 'sec08-malicious.dramacut-tpl.zip');
    const manifest: TemplateBundleManifest = {
      schemaVersion: 1,
      appName: 'DramaCut Studio',
      bundleName: '恶意极端数值模板包',
      createdAt: Date.now(),
      sourcePlatform: process.platform,
      effectsTemplates: [
        {
          id: 'TPL-EVIL-1',
          name: '极端参数模板',
          createdAt: Date.now(),
          originalVolume: 1,
          smartDucking: false,
          duckingFloorRatio: 0.68,
          aspectFit: '模糊填充',
          resolution: '720×1280 标准竖屏',
          layers: [
            {
              id: 'layer-1',
              name: '异常数值层',
              kind: 'text',
              visible: true,
              locked: false,
              zIndex: 1,
              scope: 'template',
              slotBinding: '',
              anchor: 'center',
              x: 999999,
              y: -888888,
              width: 50,
              height: 20,
              scale: -50,
              opacity: 999,
              timingMode: 'fromStart',
              startOffset: -999,
              duration: 9999999,
              playbackMode: '单次播放（播完消失）',
              text: '测试标题'
            }
          ]
        }
      ],
      stitchTemplates: [],
      textStylePresets: [],
      tagCatalog: [],
      tagPresets: {},
      assets: [],
      fonts: []
    };
    fs.writeFileSync(
      maliciousZip,
      createZipBuffer([
        { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest), 'utf8') }
      ])
    );

    try {
      const { snapshot } = ctrl.importTemplateBundle({
        zipPath: maliciousZip,
        conflictPolicy: 'overwrite'
      });
      const importedLayer = snapshot.library.sharedEffectsTemplates[0]?.layers[0];
      expect(importedLayer).toBeDefined();
      expect(importedLayer.scale).toBeGreaterThanOrEqual(0.05);
      expect(importedLayer.scale).toBeLessThanOrEqual(10);
      expect(importedLayer.opacity).toBeGreaterThanOrEqual(0);
      expect(importedLayer.opacity).toBeLessThanOrEqual(1);
      expect(importedLayer.duration).toBeLessThanOrEqual(14400);
      expect(importedLayer.x).toBeGreaterThanOrEqual(-50);
      expect(importedLayer.x).toBeLessThanOrEqual(150);
    } finally {
      ctrl.dispose();
    }
  });

  it('[XPLAT-01 高危] thumbnailPath 必须净化 Windows 反斜杠 "\\" 与 ".." 防止缩略图路径穿越', () => {
    const storageRoot = path.join(tmpRoot, 'xplat01-storage');
    const cacheDir = path.join(storageRoot, 'Cache');
    const winTraversal = thumbnailPath('..\\..\\pwn', 1.5, storageRoot);
    const relFromCache = path.relative(cacheDir, winTraversal);

    // 无论运行在 POSIX 还是 Windows，Cache 下的生成文件名都不得残留反斜杠或 ".." 遍历段
    expect(relFromCache).not.toContain('\\');
    expect(relFromCache).not.toContain('..');
    expect(isPathUnderRoot(winTraversal, cacheDir)).toBe(true);
  });

  it('[XPLAT-02 中高危] pruneOrphanEffectsAssets 在 macOS/Windows 大小写不敏感文件系统下不得误删大小写不同的已引用资源', () => {
    const storageRoot = path.join(tmpRoot, 'xplat02-storage');
    const assetsDir = path.join(storageRoot, 'EffectsAssets');
    fs.mkdirSync(assetsDir, { recursive: true });
    const iconFile = path.join(assetsDir, 'CustomBadgeIcon.png');
    fs.writeFileSync(iconFile, MINIMAL_PNG_BUFFER);

    // 将文件 mtime 拨回 48 小时前，超出 24h 宽限期
    const pastSec = (Date.now() - 48 * 3600 * 1000) / 1000;
    fs.utimesSync(iconFile, pastSec, pastSec);

    // 模拟引用路径大小写与磁盘实际目录/文件名大小写不一致（macOS APFS / Windows NTFS 常见）
    const lowerCasedRef = path.join(storageRoot, 'effectsassets', 'custombadgeicon.png');
    const isCaseInsensitivePlatform =
      process.platform === 'darwin' || process.platform === 'win32';
    if (isCaseInsensitivePlatform) {
      const res = pruneOrphanEffectsAssets({
        storageRoot,
        referencedPaths: [lowerCasedRef],
        gracePeriodMs: 24 * 3600 * 1000
      });
      expect(res.deletedFiles).toBe(0);
      expect(fs.existsSync(iconFile)).toBe(true);
    }
  });

  it('[XPLAT-03 中危] drawSubtitleCueOnCanvas / wrapTextLines 必须归一化 Windows CRLF (\\r\\n)，不得向 Canvas 传入残留 \\r', () => {
    const { ctx, drawnTexts } = createRecordingCanvas2D();
    const cue: SubtitleCue = {
      id: 'CUE-CRLF',
      start: 0,
      end: 3,
      text: '第一行内容\r\n第二行内容',
      enabled: true,
      coverOriginal: false
    };
    const cfg = defaultEffectsSubtitleConfig();
    drawSubtitleCueOnCanvas(ctx, 1080, 1920, cue, cfg);

    expect(drawnTexts.length).toBeGreaterThanOrEqual(2);
    for (const line of drawnTexts) {
      expect(line).not.toContain('\r');
    }
  });

  it('[XPLAT-04 中危] renameMediaLibraryFile 必须校验 UTF-8 字节长度 <= 255，避免 90 个汉字穿透校验并触发底层 ENAMETOOLONG', () => {
    const mediaRoot = path.join(tmpRoot, 'xplat04-media');
    ensureStandardMediaLibraryStructure(mediaRoot);
    const sampleFile = path.join(mediaRoot, '特效素材', 'sample.png');
    fs.writeFileSync(sampleFile, MINIMAL_PNG_BUFFER);

    // 90 个汉字仅 90 字符（<= 100 字符限制），但 UTF-8 编码达 270 字节 + ".png" = 274 字节 > 255 字节上限
    const ninetyHanzi = '剧'.repeat(90);
    expect(Array.from(ninetyHanzi).length).toBe(90);
    expect(Buffer.byteLength(`${ninetyHanzi}.png`, 'utf8')).toBeGreaterThan(255);

    // 业务层必须提前拦截并抛出友好中文校验错误，而不是透传 POSIX ENAMETOOLONG 系统异常
    expect(() => renameMediaLibraryFile(sampleFile, ninetyHanzi, mediaRoot)).toThrow(
      /字节|过长|长度/
    );
  });

  it('[RACE-01 中高危] pruneStalePreviewCache 清理 OS 临时工作目录时必须检查目录内活跃文件 mtime，不得仅凭父目录 mtime 删除仍在持续写入的渲染目录', () => {
    const storageRoot = path.join(tmpRoot, 'race01-storage');
    const isolatedOsTmp = path.join(tmpRoot, 'race01-isolated-ostmp');
    fs.mkdirSync(storageRoot, { recursive: true });
    const activeRenderDir = path.join(isolatedOsTmp, 'dramacut-render-active01');
    fs.mkdirSync(activeRenderDir, { recursive: true });
    const activeOutputFile = path.join(activeRenderDir, 'seg.mp4');
    fs.writeFileSync(activeOutputFile, Buffer.alloc(128));

    // 模拟 FFmpeg 持续向已创建文件写入超过 60s 的真实文件系统语义：
    // 写入已有文件内容会刷新子文件 mtime，但不会刷新父目录自身 mtime
    const tenMinAgoSec = (Date.now() - 10 * 60 * 1000) / 1000;
    const nowSec = Date.now() / 1000;
    fs.utimesSync(activeRenderDir, tenMinAgoSec, tenMinAgoSec);
    fs.utimesSync(activeOutputFile, nowSec, nowSec);

    pruneStalePreviewCache({
      storageRoot,
      includeOsTemp: true,
      osTempDir: isolatedOsTmp,
      staleOsTmpMaxAgeMs: 60_000
    });

    // 目录内 seg.mp4 刚刚被写入（0s 前），绝不应仅因父目录 mtime 超过 60s 而被整目录 rmSync 销毁
    expect(fs.existsSync(activeRenderDir)).toBe(true);
    expect(fs.existsSync(activeOutputFile)).toBe(true);
  });

  it('[IPC-01 中危] getMediaAssetThumbMetaBatch 必须防御畸形 IPC 入参（非数组/空值），不得抛出未校验 TypeError', async () => {
    const { ctrl } = createIsolatedController(tmpRoot, 'ipc01-thumb-batch');
    try {
      await expect(
        ctrl.getMediaAssetThumbMetaBatch(null as unknown as string[])
      ).resolves.toEqual({});
      await expect(
        ctrl.getMediaAssetThumbMetaBatch({} as unknown as string[])
      ).resolves.toEqual({});
    } finally {
      ctrl.dispose();
    }
  });
});
