import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { StitchItem } from '@shared/types';
import {
  BUILTIN_STITCH_TEMPLATES,
  builtinStitchTemplateID,
  countMatchingSlotItems,
  doesSlotsMatchSpecs,
  getBuiltinStitchTemplate,
  getStitchSlotsReadiness,
  getStitchTemplateSlotTitles,
  makeSlotsFromSpecs
} from '@shared/stitch-combiner';
import { loadLibraryFromDisk } from '../src/main/disk-and-secrets';
import { StudioController } from '../src/main/studio-controller';

let tempRoot = '';

beforeAll(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dramacut-stitch-tpl-'));
});

afterAll(() => {
  if (tempRoot) {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

function makeMockVideoItem(id: string, name: string, duration = 6): StitchItem {
  return {
    id,
    name,
    sourceBadge: '本地素材',
    payload: {
      kind: 'videoFile',
      path: `/tmp/${id}.mp4`,
      width: 720,
      height: 1280,
      rawDuration: duration,
      audioTrack: 0
    },
    trimStart: 0,
    trimEnd: duration,
    muted: false,
    enabled: true
  };
}

describe('Stitch Built-in & Custom Slot Templates', () => {
  it('provides the 5-slot built-in template 口播 → 引导下载与提现 → 展示到账 → 引导提现 → 引导下载 as the first built-in preset', () => {
    expect(BUILTIN_STITCH_TEMPLATES[0].templateKey).toBe('五段口播转化');
    const titles = getStitchTemplateSlotTitles('五段口播转化');
    expect(titles).toEqual(['口播', '引导下载与提现', '展示到账', '引导提现', '引导下载']);

    const tpl = getBuiltinStitchTemplate('五段口播转化');
    expect(tpl.slots.length).toBe(5);
    for (const slotSpec of tpl.slots) {
      expect((slotSpec.requirement ?? '').trim().length).toBeGreaterThan(5);
      expect(slotSpec.recommendedPoolCategory).toBeTruthy();
    }
  });

  it('tracks slot readiness, preserves matching slot videos on template switch, and supports Undo/Redo', () => {
    const storageRoot = path.join(tempRoot, 'builtin-readiness');
    const ctrl = new StudioController({ storageRoot });
    try {
      // Apply the 5-slot built-in template
      const afterApply = ctrl.applyStitchTemplate('五段口播转化');
      const proj = afterApply.library.projects[afterApply.library.current];
      expect(proj.stitch.activeTemplateID).toBe(builtinStitchTemplateID('五段口播转化'));
      expect(proj.stitch.activeTemplateName).toBe('五段口播转化');
      expect(proj.stitch.activeTemplateKind).toBe('builtin');
      expect(proj.stitch.slots.map((s) => s.name)).toEqual([
        '口播',
        '引导下载与提现',
        '展示到账',
        '引导提现',
        '引导下载'
      ]);
      expect(proj.stitch.slots.every((s) => Boolean(s.requirement))).toBe(true);

      // Initially 0/5 slots ready
      const r0 = getStitchSlotsReadiness(ctrl.project.stitch.slots);
      expect(r0.totalSlots).toBe(5);
      expect(r0.readySlots).toBe(0);
      expect(r0.allReady).toBe(false);
      expect(r0.missingSlots.length).toBe(5);

      // Fill slots 1 and 5 first -> readiness 2/5, regenerate reports missing slots
      ctrl.project.stitch.slots[0].items.push(
        makeMockVideoItem('ORAL-1', '口播A'),
        makeMockVideoItem('ORAL-2', '口播B')
      );
      ctrl.project.stitch.slots[4].items.push(makeMockVideoItem('DL-1', '下载引导A'));

      const partialSnap = ctrl.regenerateStitchCombinations();
      expect(ctrl.project.stitch.combinations.length).toBe(0);
      expect(partialSnap.message).toContain('3 个槽位');
      expect(partialSnap.message).toContain('展示到账');

      // Fill remaining 3 slots -> 5/5 ready, 2 * 1 * 1 * 1 * 1 = 2 combinations
      ctrl.project.stitch.slots[1].items.push(makeMockVideoItem('GUIDE-DW-1', '下载提现引导A'));
      ctrl.project.stitch.slots[2].items.push(makeMockVideoItem('ARRIVAL-1', '到账证明A'));
      ctrl.project.stitch.slots[3].items.push(makeMockVideoItem('WITHDRAW-1', '引导提现A'));

      const rFull = getStitchSlotsReadiness(ctrl.project.stitch.slots);
      expect(rFull.allReady).toBe(true);
      expect(rFull.readySlots).toBe(5);
      expect(rFull.totalCombinations).toBe(2);

      const readySnap = ctrl.regenerateStitchCombinations();
      expect(ctrl.project.stitch.combinations.length).toBe(2);
      expect(readySnap.message).toContain('2 条拼装组合');

      // Create a custom template that shares 口播 and 引导下载, verify matching count & preservation
      const customSpecs = [
        { name: '口播', requirement: '新版口播要求' },
        { name: '剧情爆点', requirement: '插入剧情片段' },
        { name: '引导下载', requirement: '强 CTA 收尾' }
      ];
      expect(countMatchingSlotItems(ctrl.project.stitch.slots, customSpecs)).toEqual({
        matchingSlotCount: 2,
        matchingItemCount: 3
      });

      const preservedSlots = makeSlotsFromSpecs(customSpecs, ctrl.project.stitch.slots, true);
      expect(preservedSlots[0].items.map((i) => i.id)).toEqual(['ORAL-1', 'ORAL-2']);
      expect(preservedSlots[1].items.length).toBe(0);
      expect(preservedSlots[2].items.map((i) => i.id)).toEqual(['DL-1']);

      // Clear single slot items & undo
      ctrl.clearStitchSlotItems(ctrl.project.stitch.slots[2].id);
      expect(ctrl.project.stitch.slots[2].items.length).toBe(0);
      expect(ctrl.project.stitch.combinations.length).toBe(0);
      ctrl.undoStitch();
      expect(ctrl.project.stitch.slots[2].items.map((i) => i.id)).toEqual(['ARRIVAL-1']);
      expect(ctrl.project.stitch.combinations.length).toBe(2);
    } finally {
      ctrl.dispose();
    }
  });

  it('creates, edits, duplicates, applies, persists across restarts, and deletes custom stitch slot templates', () => {
    const storageRoot = path.join(tempRoot, 'custom-tpl-lifecycle');
    const ctrl = new StudioController({ storageRoot });
    let createdTemplateID = '';
    try {
      // Validation guard on empty name / empty slots
      const badNameSnap = ctrl.saveCustomStitchTemplate({
        name: '   ',
        slots: [{ name: '口播' }]
      });
      expect(badNameSnap.issue).toContain('模版名称');
      expect(ctrl.library.sharedStitchTemplates.length).toBe(0);

      const badSlotsSnap = ctrl.saveCustomStitchTemplate({
        name: '空槽位模版',
        slots: [{ name: '   ' }]
      });
      expect(badSlotsSnap.issue).toContain('至少需要 1 个有效槽位');

      // 1. Create and immediately apply custom template
      const createdSnap = ctrl.saveCustomStitchTemplate({
        name: '美区四段强转化',
        description: '口播+展示到账+引导提现+引导下载',
        slots: [
          { name: '口播', requirement: '3秒强痛点口播', recommendedPoolCategory: '主妇口播' },
          { name: '展示到账', requirement: 'PayPal 到账截图录屏', recommendedPoolCategory: '到账证明' },
          { name: '引导提现', requirement: '强调秒到账', recommendedPoolCategory: '领奖提现录屏' },
          { name: '引导下载', requirement: '点击按钮立即下载', recommendedPoolCategory: '下载引导' }
        ],
        applyAfterSave: true
      });
      expect(createdSnap.library.sharedStitchTemplates.length).toBe(1);
      const saved = createdSnap.library.sharedStitchTemplates[0];
      createdTemplateID = saved.id;
      expect(saved.name).toBe('美区四段强转化');
      expect(saved.slots.length).toBe(4);
      expect(ctrl.project.stitch.activeTemplateID).toBe(createdTemplateID);
      expect(ctrl.project.stitch.activeTemplateKind).toBe('custom');
      expect(ctrl.project.stitch.slots.map((s) => s.name)).toEqual([
        '口播',
        '展示到账',
        '引导提现',
        '引导下载'
      ]);
      expect(doesSlotsMatchSpecs(ctrl.project.stitch.slots, saved.slots)).toBe(true);

      // 2. Edit slot metadata inline -> triggers modification detection, fully undoable
      const firstSlotID = ctrl.project.stitch.slots[0].id;
      ctrl.updateStitchSlotMeta(firstSlotID, {
        name: '开场口播',
        requirement: '改为5秒强共鸣口播',
        recommendedPoolCategory: '骑手/店主/工人'
      });
      expect(ctrl.project.stitch.slots[0].name).toBe('开场口播');
      expect(ctrl.project.stitch.slots[0].requirement).toBe('改为5秒强共鸣口播');
      expect(ctrl.project.stitch.slots[0].recommendedPoolCategory).toBe('骑手/店主/工人');
      expect(doesSlotsMatchSpecs(ctrl.project.stitch.slots, saved.slots)).toBe(false);

      ctrl.undoStitch();
      expect(ctrl.project.stitch.slots[0].name).toBe('口播');
      expect(doesSlotsMatchSpecs(ctrl.project.stitch.slots, saved.slots)).toBe(true);

      // Seed an item into 口播 slot before updating & applying
      ctrl.project.stitch.slots[0].items.push(makeMockVideoItem('KEEP-1', '保留口播'));

      // 3. Edit custom template in place & re-apply preserving matching slot items
      ctrl.saveCustomStitchTemplate({
        id: createdTemplateID,
        name: '美区五段升级版',
        description: '补充中间引导下载与提现',
        slots: [
          { name: '口播', requirement: '开场口播', recommendedPoolCategory: '主妇口播' },
          { name: '引导下载与提现', requirement: '双引导录屏', recommendedPoolCategory: '领奖提现录屏' },
          { name: '展示到账', requirement: '到账录屏', recommendedPoolCategory: '到账证明' },
          { name: '引导提现', requirement: '刺激提现', recommendedPoolCategory: '领奖提现录屏' },
          { name: '引导下载', requirement: '结尾CTA', recommendedPoolCategory: '下载引导' }
        ],
        applyAfterSave: true,
        preserveMatchingItems: true
      });
      expect(ctrl.library.sharedStitchTemplates.length).toBe(1);
      expect(ctrl.library.sharedStitchTemplates[0].name).toBe('美区五段升级版');
      expect(ctrl.project.stitch.slots.length).toBe(5);
      expect(ctrl.project.stitch.slots[0].items.map((i) => i.id)).toEqual(['KEEP-1']);

      // 4. Duplicate custom template
      ctrl.duplicateCustomStitchTemplate(createdTemplateID);
      expect(ctrl.library.sharedStitchTemplates.length).toBe(2);
      expect(ctrl.library.sharedStitchTemplates[0].name).toBe('美区五段升级版 副本');

      // 5. Cross-project sharing: create second project and apply custom template
      ctrl.createProject('第二部测试短剧');
      expect(ctrl.project.name).toBe('第二部测试短剧');
      ctrl.applyCustomStitchTemplate(createdTemplateID, false);
      expect(ctrl.project.stitch.slots.length).toBe(5);
      expect(ctrl.project.stitch.activeTemplateID).toBe(createdTemplateID);
    } finally {
      ctrl.dispose();
    }

    // 6. Verify disk persistence across full restart
    const reloaded = loadLibraryFromDisk(storageRoot);
    expect(reloaded.locked).toBe(false);
    expect(reloaded.library.sharedStitchTemplates.length).toBe(2);
    const persistedTpl = reloaded.library.sharedStitchTemplates.find((t) => t.id === createdTemplateID);
    expect(persistedTpl).toBeDefined();
    expect(persistedTpl!.name).toBe('美区五段升级版');
    expect(persistedTpl!.slots.map((s) => s.name)).toEqual([
      '口播',
      '引导下载与提现',
      '展示到账',
      '引导提现',
      '引导下载'
    ]);

    const ctrl2 = new StudioController({ storageRoot });
    try {
      expect(ctrl2.library.sharedStitchTemplates.length).toBe(2);
      expect(ctrl2.project.stitch.activeTemplateID).toBe(createdTemplateID);

      // 7. Deleting an active custom template clears activeTemplateID without wiping slots
      ctrl2.deleteCustomStitchTemplate(createdTemplateID);
      expect(ctrl2.library.sharedStitchTemplates.length).toBe(1);
      expect(ctrl2.project.stitch.activeTemplateID).toBeNull();
      expect(ctrl2.project.stitch.slots.length).toBe(5);
    } finally {
      ctrl2.dispose();
    }
  });

  it('hydrates legacy library.json files without sharedStitchTemplates safely', () => {
    const legacyRoot = path.join(tempRoot, 'legacy-library');
    fs.mkdirSync(legacyRoot, { recursive: true });
    fs.writeFileSync(
      path.join(legacyRoot, 'library.json'),
      JSON.stringify({
        current: 0,
        projects: [
          {
            id: 'LEGACY-PROJ',
            name: '旧版短剧',
            stitch: {
              slots: [{ id: 'S1', name: '旧槽位1', items: [] }]
            }
          }
        ],
        sharedStitchPool: []
      }),
      'utf8'
    );
    const loaded = loadLibraryFromDisk(legacyRoot);
    expect(loaded.locked).toBe(false);
    expect(loaded.library.sharedStitchTemplates).toEqual([]);
    expect(loaded.library.projects[0].stitch.slots.map((s) => s.name)).toEqual(['旧槽位1']);
    expect(loaded.library.projects[0].stitch.activeTemplateID).toBeNull();
  });
});
