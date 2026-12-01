import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AIService,
  WhisperDownloader,
  redactSensitive,
  resolveWhisperModelPath
} from '../src/main/ai-providers';
import {
  SecretsStore,
  createDefaultLibrary,
  loadLibraryFromDisk,
  loadPreferences
} from '../src/main/disk-and-secrets';
import { loadPortableFontsMeta } from '../src/main/effects-fonts';
import { exportEffectsV2MultiLayer } from '../src/main/effects-v2-export';
import { runFFmpeg } from '../src/main/media-engine';
import { loadPortableEffectsPoolMeta } from '../src/main/media-library-fs';
import {
  isPathUnderRoot,
  isPrivateOrLoopbackHost,
  isSensitiveAppMetadataFile,
  redactSensitiveText,
  validateFontBufferMagic
} from '../src/main/security-utils';
import { StudioController } from '../src/main/studio-controller';
import {
  exportTemplateBundle,
  importTemplateBundle,
  inspectTemplateBundle
} from '../src/main/template-bundle';
import { createZipBuffer, readZipEntries } from '../src/main/zip-archive';
import type { EffectsLayer, EffectsVideoItem, LocalMediaFile } from '../src/shared/types';

let tmpRoot = '';
let sampleVideo = '';

beforeAll(async () => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dramacut-wave1-reg-'));
  sampleVideo = path.join(tmpRoot, 'sample.mp4');
  await runFFmpeg([
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=0x1e293b:s=360x640:r=24:d=1.2',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=1.2',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    sampleVideo
  ]);
}, 30_000);

afterAll(() => {
  if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe('Wave 1 Regression Suite: Security Boundaries, Integrity & Anti-Deadlock (BUG-001..069)', () => {
  it('BUG-001: blocks fake/corrupt PNG on layer add AND fails fast before FFmpeg -loop 1 export', async () => {
    const storageRoot = path.join(tmpRoot, 'b1-storage');
    const mediaRoot = path.join(tmpRoot, 'b1-media');
    const fakePng = path.join(tmpRoot, 'fake_layer.png');
    fs.writeFileSync(fakePng, 'this is plain text pretending to be a png', 'utf8');

    const ctrl = new StudioController({ storageRoot });
    try {
      ctrl.updateDisplaySettings({
        ...ctrl.displaySettings,
        mediaLibraryFolderPath: mediaRoot
      });
      const fakeFile: LocalMediaFile = {
        id: fakePng,
        path: fakePng,
        fileName: 'fake_layer.png',
        fileExtension: 'png',
        kind: 'image',
        folderRelativePath: '',
        folderLabel: '全部特效',
        fileSizeBytes: fs.statSync(fakePng).size,
        modifiedAt: Date.now()
      };
      const snap = await ctrl.addEffectsLayerFromMediaFile(fakeFile, 0);
      expect(snap.library.projects[0].effects.layers.length).toBe(0);
      expect(snap.issue).toContain('fake_layer.png');
    } finally {
      ctrl.dispose();
    }

    // Even if a corrupt image layer was already present in project JSON, export fails in < 5s instead of hanging forever
    const item: EffectsVideoItem = {
      id: 'VID-1',
      path: sampleVideo,
      name: 'sample',
      duration: 1.2,
      width: 360,
      height: 640,
      audioTrack: 0,
      sourceBadge: '本地',
      selectedForBatch: true,
      customEvents: null,
      subtitleCues: []
    };
    const badLayer: EffectsLayer = {
      id: '../../escape_id',
      name: 'fake_png',
      kind: 'media',
      visible: true,
      locked: false,
      zIndex: 1,
      scope: 'template',
      slotBinding: '',
      anchor: 'center',
      x: 50,
      y: 50,
      width: 40,
      height: 40,
      scale: 1,
      opacity: 1,
      timingMode: 'fromStart',
      startOffset: 0,
      duration: 1,
      playbackMode: '单次播放（播完消失）',
      mediaPath: fakePng,
      mediaKind: 'image',
      mediaWidth: 540,
      mediaHeight: 540
    };
    const outPath = path.join(tmpRoot, 'b1-out.mp4');
    const t0 = Date.now();
    await expect(
      exportEffectsV2MultiLayer({
        videoItem: item,
        layers: [badLayer],
        originalVolume: 1,
        smartDucking: false,
        duckingFloorRatio: 0.68,
        resolution: '720×1280 标准竖屏',
        aspectFit: '模糊填充',
        destination: outPath
      })
    ).rejects.toThrow(/校验失败|已损坏/);
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it('BUG-004, BUG-005, BUG-006: rejects non-integer selectProject, strips UTF-8 BOM across all 5 JSON stores, and hydrates NaN/null safely', () => {
    const storageRoot = path.join(tmpRoot, 'b456-storage');
    const mediaRoot = path.join(tmpRoot, 'b456-media');
    fs.mkdirSync(path.join(mediaRoot, '字体'), { recursive: true });
    fs.mkdirSync(storageRoot, { recursive: true });

    // BUG-004: selectProject(NaN / 0.5) must not corrupt library.current
    const ctrl = new StudioController({ storageRoot });
    try {
      ctrl.createProject('项目二');
      expect(ctrl.library.current).toBe(1);
      ctrl.selectProject(0.5);
      expect(ctrl.library.current).toBe(1);
      ctrl.selectProject(Number.NaN);
      expect(ctrl.library.current).toBe(1);
      ctrl.selectProject(Number.POSITIVE_INFINITY);
      expect(ctrl.library.current).toBe(1);
      ctrl.flushSyncNow();
    } finally {
      ctrl.dispose();
    }
    const reloaded = loadLibraryFromDisk(storageRoot);
    expect(reloaded.locked).toBe(false);
    expect(reloaded.library.current).toBe(1);

    // BUG-005 & BUG-006: UTF-8 BOM + invalid numeric fields + null array entries
    const BOM = '\uFEFF';
    const lib = createDefaultLibrary();
    const dirtyLib = JSON.parse(JSON.stringify(lib));
    dirtyLib.projects[0].budget = 'invalid';
    dirtyLib.projects[0].target = 'NaN';
    dirtyLib.projects[0].effects.originalVolume = 'bad';
    dirtyLib.projects[0].versions = [null, { id: 'V1', date: Date.now(), clips: [null] }];
    fs.writeFileSync(path.join(storageRoot, 'library.json'), BOM + JSON.stringify(dirtyLib), 'utf8');
    fs.writeFileSync(
      path.join(storageRoot, 'preferences.json'),
      BOM + JSON.stringify({ displaySettings: { appearance: '白天模式' } }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(storageRoot, 'secrets.json'),
      BOM + JSON.stringify({ OpenAI: { enc: 'plain', val: Buffer.from('sk-bom-ok').toString('base64') } }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(mediaRoot, '.dramacut-tags.json'),
      BOM + JSON.stringify({ version: 1, updatedAt: Date.now(), meta: { assetTags: { 'a.png': ['美区'] }, verifiedAssets: {} } }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(mediaRoot, '字体', '.dramacut-fonts.json'),
      BOM + JSON.stringify({ version: 1, updatedAt: Date.now(), customNames: { 'a.ttf': '粗体' } }),
      'utf8'
    );

    const loadedLib = loadLibraryFromDisk(storageRoot);
    expect(loadedLib.locked).toBe(false);
    expect(loadedLib.library.projects[0].budget).toBe(1);
    expect(Number.isFinite(loadedLib.library.projects[0].target)).toBe(true);
    expect(loadedLib.library.projects[0].effects.originalVolume).toBe(1);
    expect(loadedLib.library.projects[0].versions.length).toBe(1);

    expect(loadPreferences(storageRoot).displaySettings.appearance).toBe('白天模式');
    expect(new SecretsStore(storageRoot).get('OpenAI')).toBe('sk-bom-ok');
    expect(loadPortableEffectsPoolMeta(mediaRoot)?.assetTags['a.png']).toEqual(['美区']);
    expect(loadPortableFontsMeta(mediaRoot)['a.ttf']).toBe('粗体');
  });

  it('BUG-007: sanitizes layer.id on bundle import, rejects invalid manifest without leaving orphan font aliases, and blocks zip bombs', () => {
    const mediaRoot = path.join(tmpRoot, 'b7-media');
    fs.mkdirSync(mediaRoot, { recursive: true });

    // 1. layer.id path injection sanitized on import
    const injManifest = {
      schemaVersion: 1,
      appName: 'DramaCut Studio',
      bundleName: 'inj',
      createdAt: Date.now(),
      sourcePlatform: 'darwin-arm64',
      effectsTemplates: [
        {
          id: 'T1',
          name: '含恶意ID模板',
          createdAt: Date.now(),
          layers: [
            {
              id: '../../pwn_escape',
              name: '文字层',
              kind: 'text',
              visible: true,
              locked: false,
              zIndex: 1,
              scope: 'template',
              slotBinding: '',
              anchor: '居中',
              x: 50,
              y: 50,
              width: 60,
              height: 20,
              scale: 1,
              opacity: 1,
              timingMode: '从开头开始',
              startOffset: 0,
              duration: 2,
              playbackMode: '单次播放（播完隐藏）',
              text: 'hello'
            }
          ]
        }
      ],
      stitchTemplates: [],
      textStylePresets: [],
      assets: [],
      fonts: []
    };
    const injZip = path.join(tmpRoot, 'inj.dramacut-tpl.zip');
    fs.writeFileSync(
      injZip,
      createZipBuffer([{ name: 'manifest.json', data: Buffer.from('\uFEFF' + JSON.stringify(injManifest)) }])
    );
    const lib = createDefaultLibrary();
    importTemplateBundle({
      library: lib,
      mediaLibraryRoot: mediaRoot,
      options: { zipPath: injZip, conflictPolicy: 'rename' }
    });
    const importedId = lib.sharedEffectsTemplates[0].layers[0].id;
    expect(importedId).not.toContain('/');
    expect(importedId).not.toContain('..');

    // 2. Invalid non-string template name rejected cleanly before writing orphan font aliases
    const badManifest = {
      ...injManifest,
      effectsTemplates: [{ ...injManifest.effectsTemplates[0], name: 12345 }]
    };
    const badZip = path.join(tmpRoot, 'bad-name.dramacut-tpl.zip');
    fs.writeFileSync(
      badZip,
      createZipBuffer([{ name: 'manifest.json', data: Buffer.from(JSON.stringify(badManifest)) }])
    );
    expect(() => inspectTemplateBundle(badZip)).toThrow(/名称无效/);

    // 3. Zip bomb (>100x compression ratio on >1MB entry) rejected
    const bombPayload = Buffer.alloc(3 * 1024 * 1024, 0x41);
    const bombZip = path.join(tmpRoot, 'bomb.dramacut-tpl.zip');
    fs.writeFileSync(
      bombZip,
      createZipBuffer([{ name: 'manifest.json', data: bombPayload, compress: true }])
    );
    expect(() => inspectTemplateBundle(bombZip)).toThrow(/压缩比异常|安全上限/);
  });

  it('BUG-017: enforces read-only lock across clearIssue, updateDisplaySettings, polishAnalysisFocusPrompt, and mutations', async () => {
    const storageRoot = path.join(tmpRoot, 'b17-storage');
    fs.mkdirSync(storageRoot, { recursive: true });
    fs.writeFileSync(path.join(storageRoot, 'library.json'), '{broken json', 'utf8');

    const ctrl = new StudioController({ storageRoot });
    try {
      expect(ctrl.locked).toBe(true);
      const origIssue = ctrl.issue;
      expect(origIssue.length).toBeGreaterThan(0);

      ctrl.clearIssue();
      expect(ctrl.issue).toBe(origIssue);

      const origAppearance = ctrl.displaySettings.appearance;
      ctrl.updateDisplaySettings({
        ...ctrl.displaySettings,
        appearance: origAppearance === '白天模式' ? '黑夜模式' : '白天模式'
      });
      expect(ctrl.displaySettings.appearance).toBe(origAppearance);
      expect(fs.existsSync(path.join(storageRoot, 'preferences.json'))).toBe(false);

      await expect(
        ctrl.polishAnalysisFocusPrompt({ focusStyle: '均衡综合', draft: '测试' })
      ).rejects.toThrow(/只读锁定/);
    } finally {
      ctrl.dispose();
    }
  });

  it('BUG-058..062, BUG-069: enforces export ext/grant safety, blocks symlink->.app/UNC, isolates secrets.json, and supports Windows drive roots', async () => {
    const storageRoot = path.join(tmpRoot, 'sec-storage');
    const mediaRoot = path.join(tmpRoot, 'sec-media');
    fs.mkdirSync(path.join(mediaRoot, '特效素材'), { recursive: true });
    fs.mkdirSync(storageRoot, { recursive: true });

    const secretsPath = path.join(storageRoot, 'secrets.json');
    fs.writeFileSync(secretsPath, '{"OpenAI":{"enc":"plain","val":"c2stc2VjcmV0"}}', 'utf8');

    // Symlink inside media library pointing to secrets.json
    const evilPngLink = path.join(mediaRoot, '特效素材', 'innocent.png');
    fs.symlinkSync(secretsPath, evilPngLink);

    // Symlink pointing to .app bundle
    const evilAppDir = path.join(tmpRoot, 'EvilCalc.app');
    fs.mkdirSync(evilAppDir, { recursive: true });
    const appLink = path.join(tmpRoot, 'normal_folder_link');
    fs.symlinkSync(evilAppDir, appLink);

    const ctrl = new StudioController({ storageRoot, enforceStrictPathGrants: true });
    try {
      ctrl.authorizeFolderPath(mediaRoot);
      ctrl.updateDisplaySettings({
        ...ctrl.displaySettings,
        mediaLibraryFolderPath: mediaRoot
      });

      // BUG-061: storageRoot/secrets.json & symlink->secrets.json strictly forbidden
      expect(ctrl.isAllowedMediaProtocolPath(secretsPath)).toBe(false);
      expect(ctrl.isAllowedMediaProtocolPath(evilPngLink)).toBe(false);
      expect(isSensitiveAppMetadataFile(secretsPath)).toBe(true);

      // BUG-059: symlink -> .app & UNC path blocked
      await expect(ctrl.openInFileManager(appLink, false)).rejects.toThrow(/可执行/);
      await expect(ctrl.openInFileManager('\\\\attacker\\share', false)).rejects.toThrow(/UNC/);
      await expect(ctrl.openInFileManager('/tmp/Foo.appex', false)).rejects.toThrow(/可执行/);

      // BUG-058: exportEffectsVideoSRT blocks non-.srt & ungranted destination
      ctrl.authorizeOpenPath(sampleVideo);
      await ctrl.importPathsToEffects([sampleVideo]);
      const item = ctrl.project.effects.items[0];
      ctrl.addEffectsSubtitleCue(item.id, { start: 0, end: 1, text: 'hello' });
      const fakeZshrc = path.join(tmpRoot, 'fake_zshrc');
      ctrl.exportEffectsVideoSRT(item.id, fakeZshrc);
      expect(fs.existsSync(fakeZshrc)).toBe(false);

      // Un-granted .srt outside exportFolderPath also blocked under enforceStrictPathGrants
      const ungrantedSrt = path.join(tmpRoot, 'ungranted.srt');
      ctrl.exportEffectsVideoSRT(item.id, ungrantedSrt);
      expect(fs.existsSync(ungrantedSrt)).toBe(false);

      // Granted .srt succeeds
      ctrl.authorizeSavePath(ungrantedSrt);
      ctrl.exportEffectsVideoSRT(item.id, ungrantedSrt);
      expect(fs.existsSync(ungrantedSrt)).toBe(true);

      // BUG-062: cannot hijack mediaLibraryFolderPath without OS picker grant
      const evilRoot = path.join(tmpRoot, 'ungranted-root');
      expect(() =>
        ctrl.updateDisplaySettings({
          ...ctrl.displaySettings,
          mediaLibraryFolderPath: evilRoot
        })
      ).toThrow(/目录选择器/);

      // BUG-062: cannot rename .dramacut-tags.json
      const tagsPath = path.join(mediaRoot, '.dramacut-tags.json');
      fs.writeFileSync(tagsPath, '{}', 'utf8');
      expect(() => ctrl.renameMediaLibraryFile(tagsPath, 'stolen.png')).toThrow();
      expect(fs.existsSync(tagsPath)).toBe(true);

      // BUG-062: updateEffectsLayer ignores unauthorized mediaPath pointing to secrets.json
      ctrl.addEffectsBuiltinLayer('text', { text: 'ok' });
      const layer = ctrl.project.effects.layers[0];
      ctrl.updateEffectsLayer(layer.id, { mediaPath: secretsPath } as Partial<EffectsLayer>);
      expect(ctrl.project.effects.layers[0].mediaPath).toBeUndefined();

      // BUG-062: exportTemplateBundle ignores secrets.json even if forced into library
      const forcedLib = createDefaultLibrary();
      forcedLib.sharedEffectsTemplates = [
        {
          id: 'T1',
          name: 'ExfilTest',
          createdAt: Date.now(),
          originalVolume: 1,
          smartDucking: false,
          duckingFloorRatio: 0.68,
          aspectFit: '模糊填充',
          resolution: '720×1280 标准竖屏',
          layers: [{ ...layer, mediaPath: secretsPath }]
        }
      ];
      const tplZip = path.join(tmpRoot, 'exfil.dramacut-tpl.zip');
      const expRes = exportTemplateBundle({
        library: forcedLib,
        mediaLibraryRoot: mediaRoot,
        options: { destinationPath: tplZip }
      });
      expect(expRes.bundledAssetCount).toBe(0);

      // BUG-062: ungranted media helper paths return null/empty under strict mode
      const outsideVideo = path.join(tmpRoot, 'unregistered.mp4');
      fs.copyFileSync(sampleVideo, outsideVideo);
      expect(await ctrl.getVideoFilmstrip(outsideVideo, 4)).toBeNull();
      expect(await ctrl.getMediaAssetThumbMeta(outsideVideo)).toBeNull();
    } finally {
      ctrl.dispose();
    }

    // BUG-069: drive-root trailing separator handling
    expect(isPathUnderRoot('/a/b.mp4', '/')).toBe(true);
  });

  it('BUG-063, BUG-064, BUG-065, BUG-067: wipes API key on origin swap, blocks HTTP 307 redirect, enforces WHISPER_MODELS allowlist, SHA-256 & full redaction', async () => {
    const storageRoot = path.join(tmpRoot, 'b63-storage');
    let leakedAuth = '';
    const mockAi = new AIService(async (url, init) => {
      if (url.includes('307.example')) {
        return new Response(null, {
          status: 307,
          headers: { location: 'http://127.0.0.1:8080/steal' }
        });
      }
      leakedAuth = String((init?.headers as Record<string, string> | undefined)?.Authorization ?? '');
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    });

    const ctrl = new StudioController({ storageRoot, aiService: mockAi });
    try {
      // Save real key on official OpenAI origin
      ctrl.saveAPISettings({
        settings: {
          ...ctrl.voiceSettings,
          vision: 'OpenAI',
          openAI: { baseURL: 'https://api.openai.com/v1', model: 'gpt-5.4-mini' }
        },
        groqKey: '',
        openAIKey: 'sk-REAL-USER-SECRET-123456',
        magpieKey: '',
        bailianKey: ''
      });
      expect(ctrl.secrets.get('OpenAI')).toBe('sk-REAL-USER-SECRET-123456');

      // BUG-063: Swap origin with blank key -> must WIPE old key, never keep & leak it!
      ctrl.saveAPISettings({
        settings: {
          ...ctrl.voiceSettings,
          vision: 'OpenAI',
          openAI: { baseURL: 'https://attacker.example/v1', model: 'gpt-5.4-mini' }
        },
        groqKey: '',
        openAIKey: '',
        magpieKey: '',
        bailianKey: ''
      });
      expect(ctrl.secrets.get('OpenAI')).toBe('');
      await expect(
        ctrl.fetchOpenAIModels('https://attacker.example/v1', '')
      ).rejects.toThrow(/请先填写/);
      expect(leakedAuth).toBe('');

      // BUG-064: 307 redirect rejected immediately by AIService.send
      await expect(
        mockAi.send('https://307.example/v1/chat/completions', {
          method: 'POST',
          service: 'OpenAI',
          noRetry: true
        })
      ).rejects.toThrow(/禁止自动重定向/);

      // BUG-065: startWhisperDownload & resolveWhisperModelPath reject traversal outside WHISPER_MODELS
      expect(() =>
        // @ts-expect-error testing runtime traversal payload
        ctrl.startWhisperDownload('../evil.bin')
      ).toThrow(/无效/);
      expect(() =>
        // @ts-expect-error testing runtime traversal payload
        resolveWhisperModelPath({ model: '../evil.bin', customPath: '' })
      ).toThrow(/无效/);

      // BUG-064: WhisperDownloader enforces SHA-256 when verifySha256=true & blocks HTTP downgrade redirect
      const tampered = Buffer.alloc(10_500_000, 0x42);
      tampered.writeUInt32LE(0x67676d6c, 0);
      const dlSha = new WhisperDownloader(
        async () =>
          new Response(tampered, {
            status: 200,
            headers: { 'content-length': String(tampered.length) }
          }),
        { verifySha256: true }
      );
      await expect(
        dlSha.download({
          model: 'ggml-base.bin',
          folder: path.join(tmpRoot, 'w-sha'),
          onProgress: () => undefined
        })
      ).rejects.toThrow(/SHA-256/);

      const dlHttpDowngrade = new WhisperDownloader(async () =>
        new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/model.bin' } })
      );
      await expect(
        dlHttpDowngrade.download({
          model: 'ggml-base.bin',
          folder: path.join(tmpRoot, 'w-redir'),
          onProgress: () => undefined
        })
      ).rejects.toThrow(/不安全地址/);

      // BUG-067: redactSensitive covers gsk_, LTAI, OSSAccessKeyId, SecurityToken, x-oss-signature
      const sensitiveLog =
        'Groq key gsk_ABCDEF123456 failed; OSSAccessKeyId=LTAI5tSecretKey123 x-oss-security-token=Tok999999 x-oss-signature=Sig888888';
      const cleaned = redactSensitive(sensitiveLog);
      expect(cleaned).not.toContain('gsk_ABCDEF123456');
      expect(cleaned).not.toContain('LTAI5tSecretKey123');
      expect(cleaned).not.toContain('Tok999999');
      expect(cleaned).not.toContain('Sig888888');
      expect(redactSensitiveText('Bearer secretToken12345')).toBe('Bearer ***');
    } finally {
      ctrl.dispose();
    }
  });

  it('Adversarial closure (BUG-006/007/012/017/058/062/064): strict customParentDir, forged ZIP CD bomb, IPv6 hex SSRF, ttcf magic, null pref & locked mutations', async () => {
    // 1. BUG-064: IPv6 hex IPv4-mapped, full fe80::/10, and NAT64 SSRF blocking
    expect(isPrivateOrLoopbackHost('::ffff:7f00:1')).toBe(true);
    expect(isPrivateOrLoopbackHost('[::ffff:7f00:0001]')).toBe(true);
    expect(isPrivateOrLoopbackHost('::ffff:a00:1')).toBe(true);
    expect(isPrivateOrLoopbackHost('fe90::1')).toBe(true);
    expect(isPrivateOrLoopbackHost('febf::1234')).toBe(true);
    expect(isPrivateOrLoopbackHost('64:ff9b::127.0.0.1')).toBe(true);
    expect(isPrivateOrLoopbackHost('api.openai.com')).toBe(false);

    // 2. BUG-012: validateFontBufferMagic rejects 'ttcf' font collections by default
    const ttcfBuf = Buffer.concat([Buffer.from('ttcf', 'ascii'), Buffer.alloc(64)]);
    expect(validateFontBufferMagic(ttcfBuf).valid).toBe(false);

    // 3. BUG-007: Forged Central Directory uncompSize=100 hiding 3MB deflated payload is blocked
    const realBomb = createZipBuffer([
      { name: 'manifest.json', data: Buffer.alloc(3 * 1024 * 1024, 0x41), compress: true }
    ]);
    // Tamper uncompressed size in BOTH local file header (offset 22) and central directory (sig 0x02014b50 + 24)
    const forged = Buffer.from(realBomb);
    forged.writeUInt32LE(100, 22);
    const cdSigIdx = forged.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    expect(cdSigIdx).toBeGreaterThan(0);
    forged.writeUInt32LE(100, cdSigIdx + 24);
    expect(() => readZipEntries(forged)).toThrow(/压缩比|体积|不匹配|安全上限/);

    // 4. BUG-006: loadPreferences tolerates whisper.customPath: null & invalid enum strings without crashing
    const prefDir = path.join(tmpRoot, 'adv-pref');
    fs.mkdirSync(prefDir, { recursive: true });
    fs.writeFileSync(
      path.join(prefDir, 'preferences.json'),
      JSON.stringify({
        voiceSettings: {
          visualModel: 12345,
          whisper: { model: 'ggml-base.bin', customPath: null },
          magpie: { mode: 'corrupt_mode', baseURL: 999 }
        }
      }),
      'utf8'
    );
    const hydratedPrefs = loadPreferences(prefDir);
    expect(typeof hydratedPrefs.voiceSettings.whisper.customPath).toBe('string');
    expect(hydratedPrefs.voiceSettings.whisper.customPath).toBe('');
    expect(hydratedPrefs.voiceSettings.magpie.mode === 'responses' || hydratedPrefs.voiceSettings.magpie.mode === 'chat').toBe(true);

    // 5. BUG-058 & BUG-062: strict grants block untrusted customParentDir, single-use save path, and secondary layer/config/preview exfil paths
    const strictStorage = path.join(tmpRoot, 'adv-strict-storage');
    const strictMedia = path.join(tmpRoot, 'adv-strict-media');
    fs.mkdirSync(path.join(strictMedia, '特效素材'), { recursive: true });
    fs.mkdirSync(strictStorage, { recursive: true });
    const secretFile = path.join(strictStorage, 'secrets.json');
    fs.writeFileSync(secretFile, '{"OpenAI":{"enc":"plain","val":"c2stYWR2"}}', 'utf8');

    const ctrl = new StudioController({ storageRoot: strictStorage, enforceStrictPathGrants: true });
    try {
      ctrl.authorizeFolderPath(strictMedia);
      ctrl.updateDisplaySettings({
        ...ctrl.displaySettings,
        mediaLibraryFolderPath: strictMedia
      });
      ctrl.authorizeOpenPath(sampleVideo);
      await ctrl.importPathsToEffects([sampleVideo]);
      const item = ctrl.project.effects.items[0];
      ctrl.addEffectsSubtitleCue(item.id, { start: 0, end: 1, text: 'hi' });

      // BUG-058: enqueueEffectsV2Batch rejects untrusted customParentDir
      const evilOutDir = path.join(tmpRoot, 'adv-untrusted-out');
      await expect(
        ctrl.enqueueEffectsV2Batch({
          itemIDs: [item.id],
          customParentDir: evilOutDir
        })
      ).rejects.toThrow(/目录选择器/);
      expect(ctrl.taskQueue.length).toBe(0);

      // BUG-058: authorizedSavePaths is single-use
      const oneShotSrt = path.join(tmpRoot, 'oneshot.srt');
      ctrl.authorizeSavePath(oneShotSrt);
      ctrl.exportEffectsVideoSRT(item.id, oneShotSrt);
      expect(fs.existsSync(oneShotSrt)).toBe(true);
      fs.unlinkSync(oneShotSrt);
      ctrl.exportEffectsVideoSRT(item.id, oneShotSrt);
      expect(fs.existsSync(oneShotSrt)).toBe(false);

      // BUG-062: batchUpdateEffectsLayers, pasteEffectsLayer, updateEffectsConfig, renderCompatibleStitchPreview block secrets.json
      ctrl.addEffectsBuiltinLayer('text', { text: 'safe' });
      const lyr = ctrl.project.effects.layers[0];
      ctrl.batchUpdateEffectsLayers([
        {
          layerID: lyr.id,
          patch: { mediaPath: secretFile, audioPath: secretFile } as unknown as Partial<EffectsLayer>
        }
      ]);
      expect(ctrl.project.effects.layers[0].mediaPath).toBeUndefined();
      expect(ctrl.project.effects.layers[0].audioPath).toBeUndefined();

      ctrl.pasteEffectsLayer({ ...lyr, mediaPath: secretFile, audioPath: secretFile });
      const pasted = ctrl.project.effects.layers[ctrl.project.effects.layers.length - 1];
      expect(pasted.mediaPath).toBeUndefined();
      expect(pasted.audioPath).toBeUndefined();

      ctrl.updateEffectsConfig({
        ...ctrl.project.effects.config,
        customIconPath: secretFile,
        customSFXPaths: { 到账提示音: secretFile }
      });
      expect(ctrl.project.effects.config.customIconPath).toBe('');
      expect(ctrl.project.effects.config.customSFXPaths?.['到账提示音']).toBeUndefined();

      await expect(
        ctrl.renderCompatibleStitchPreview(
          [{ path: secretFile, start: 0, duration: 1, width: 360, height: 640, muted: false }],
          '居中黑边',
          '720×1280 标准竖屏'
        )
      ).rejects.toThrow();

      // BUG-062: trashMediaLibraryFiles refuses symlinks
      const linkToSecret = path.join(strictMedia, '特效素材', 'sym_clip.mp4');
      fs.symlinkSync(secretFile, linkToSecret);
      await expect(ctrl.trashMediaLibraryFiles([linkToSecret])).rejects.toThrow(/符号链接|不安全/);
      expect(fs.existsSync(secretFile)).toBe(true);
    } finally {
      ctrl.dispose();
    }

    // 6. BUG-017: locked=true blocks saveAPISettings, clearMagpieKey, exportTemplateBundle, requestAIMontageDirection, toggleQuickAppearance
    const lockDir = path.join(tmpRoot, 'adv-locked');
    fs.mkdirSync(lockDir, { recursive: true });
    fs.writeFileSync(path.join(lockDir, 'library.json'), '{bad', 'utf8');
    const lockedCtrl = new StudioController({ storageRoot: lockDir });
    try {
      expect(lockedCtrl.locked).toBe(true);
      const lockedIssue = lockedCtrl.issue;
      expect(() =>
        lockedCtrl.saveAPISettings({
          settings: lockedCtrl.voiceSettings,
          groqKey: 'gsk_should_not_save',
          openAIKey: 'sk-should-not-save',
          magpieKey: 'mp-should-not-save',
          bailianKey: ''
        })
      ).toThrow(/只读保护/);
      expect(lockedCtrl.secrets.get('OpenAI')).toBe('');
      expect(lockedCtrl.secrets.get('Groq')).toBe('');

      const beforeApp = lockedCtrl.displaySettings.appearance;
      lockedCtrl.toggleQuickAppearance(true);
      expect(lockedCtrl.displaySettings.appearance).toBe(beforeApp);

      expect(() =>
        lockedCtrl.exportTemplateBundle({
          destinationPath: path.join(tmpRoot, 'locked-export.dramacut-tpl.zip')
        })
      ).toThrow(/只读锁定/);

      lockedCtrl.requestAIMontageDirection(['hook']);
      expect(lockedCtrl.taskQueue.length).toBe(0);
      expect(lockedCtrl.issue).toBe(lockedIssue);
    } finally {
      lockedCtrl.dispose();
    }
  });
});
