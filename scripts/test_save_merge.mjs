// 回归测试：第二批小修复
// 1) 草稿保存失败（localStorage 配额/异常）不得标已保存，成功才标
// 2) 面板字段级 patch：只下发改动字段，桌宠侧并发改动不被旧快照覆盖；
//    提醒按 id 合并；播放节奏 action_dur 等角色字段纳入 patch
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const imp = rel => import(pathToFileURL(path.join(root, rel)));

// ---------- 2) 字段级合并纯逻辑 ----------
const { snapshotPanelState, diffPanelPatch, applyReminderOps, mergeBaselineWithPatch } =
  await imp('src/js/shared/save_merge.js');

const cfg = {
  pet: {
    character: 'dazhuang', size: 40, scale: 1, loop: ['idle'], action_order: ['idle'],
    seq: 1, follow: 1, pin: 0, skin: 'std_white', hide_key: 'Ctrl+Alt+H',
    switch_min: 5, switch_max: 15, char_order: ['dazhuang'],
  },
  reminders: [
    { id: 'r1', due: 1000, text: '喝水', daily: true },
    { id: 'r2', due: 2000, text: '开会', daily: false },
  ],
  nextRemindId: 3,
  ring: [],
};
const charState = {
  variant: 'std_white', variant_order: ['std_white'], hip: 0.5, sock_black: 0,
  action_dur: {}, action_dwell: {}, action_weight: {},
};
const baseline = snapshotPanelState(cfg, charState);

// 面板只改 follow 与播放节奏；桌宠侧并发改了 size 与 skin
cfg.pet.follow = 0;
charState.action_dur = { idle: 0.12 };
const patch = diffPanelPatch(baseline, cfg, charState, { reminders: true });
assert.deepEqual(Object.keys(patch.pet).sort(), ['action_dur', 'character', 'follow', 'skin'],
  'patch 只含真正改动的字段 + 身份字段 character/skin 每次重发（含此前丢失的 action_dur）');
assert.equal(patch.pet.follow, 0);
assert.deepEqual(patch.pet.action_dur, { idle: 0.12 });

// 模拟桌宠侧 apply：只写 patch 字段，并发改动保留
const petCfg = JSON.parse(JSON.stringify({
  pet: { ...cfg.pet, follow: 1, size: 55, skin: 'std_black' },
  reminders: [
    { id: 'r1', due: 1000 + 86400, text: '喝水', daily: true }, // 到期已滚动
    // r2 已在桌宠侧触发删除
  ],
  nextRemindId: 3,
}));
for (const k of Object.keys(patch.pet)) petCfg.pet[k] = patch.pet[k];
assert.equal(petCfg.pet.size, 55, '桌宠侧并发 size 不被旧快照覆盖');
assert.equal(petCfg.pet.skin, 'std_white', 'skin 为身份字段以面板选中为准重发，防三方不一致');
assert.equal(petCfg.pet.follow, 0, '面板改动正常下发');

// 提醒：面板新增 r3、删除 r2；桌宠侧 r1 已滚动、r2 已删
cfg.reminders = [
  { id: 'r1', due: 1000, text: '喝水', daily: true },
  { id: 'r3', due: 3000, text: '新提醒', daily: false },
];
cfg.nextRemindId = 4;
const rPatch = diffPanelPatch(baseline, cfg, charState, { reminders: true });
assert.deepEqual(rPatch.reminderOps.upsert.map(r => r.id), ['r3'], '只 upsert 新增提醒');
assert.deepEqual(rPatch.reminderOps.deleteIds, ['r2'], '只删除面板删掉的提醒');
const merged = applyReminderOps(petCfg.reminders, rPatch.reminderOps);
assert.deepEqual(merged.map(r => r.id), ['r3', 'r1'], '合并后按 due 排序');
assert.equal(merged.find(r => r.id === 'r1').due, 1000 + 86400, 'r1 到期滚动不被旧值回滚');

// 保存成功并入基线后无 diff；保存期间的新编辑仍保留 diff
let base2 = mergeBaselineWithPatch(
  snapshotPanelState({ pet: { ...cfg.pet, follow: 1 }, reminders: [], nextRemindId: 3, ring: [] }, charState),
  patch, cfg, charState);
cfg.pet.pin = 1; // 保存期间新编辑
const patch2 = diffPanelPatch(base2, cfg, charState, {});
assert.deepEqual(Object.keys(patch2.pet).sort(), ['character', 'pin', 'skin'],
  '已保存字段不再重复下发（身份字段除外），新编辑仍在 diff');

// 无基线退回全量（兼容首次保存）
const full = diffPanelPatch(null, cfg, charState, {});
assert.ok('character' in full.pet && 'size' in full.pet, '无基线时全量 patch');

// ---------- 1) 草稿保存真实路径 ----------
const els = new Map();
function makeEl(id) {
  return {
    id, style: {}, dataset: {}, children: [], value: '', textContent: '',
    disabled: false, checked: false,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener() {}, removeEventListener() {},
    querySelector: () => makeEl('q'), querySelectorAll: () => [],
    appendChild(c) { this.children.push(c); return c; },
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 }),
    click() {}, focus() {}, setAttribute() {}, remove() {},
    width: 800, height: 600, clientWidth: 800, clientHeight: 600,
    getContext: () => new Proxy({}, {
      get: (t, p) => {
        if (p === 'measureText') return () => ({ width: 10 });
        if (p === 'getImageData') return () => ({ data: new Uint8ClampedArray(800 * 600 * 4), width: 800, height: 600 });
        if (p === 'createLinearGradient') return () => ({ addColorStop() {} });
        return typeof p === 'string' ? (() => {}) : undefined;
      },
      set: () => true,
    }),
  };
}
globalThis.window = globalThis;
globalThis.document = {
  getElementById: id => { if (!els.has(id)) els.set(id, makeEl(id)); return els.get(id); },
  querySelector: () => null, querySelectorAll: () => [],
  addEventListener: () => {}, createElement: t => makeEl(t),
  body: makeEl('body'), documentElement: makeEl('html'), activeElement: null, hidden: false,
};
let storageFails = true;
const store = new Map();
globalThis.localStorage = {
  getItem: k => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => {
    if (storageFails) {
      const e = new Error('QuotaExceededError: storage full');
      e.name = 'QuotaExceededError';
      throw e;
    }
    store.set(k, String(v));
  },
  removeItem: k => store.delete(k),
};
if (typeof globalThis.navigator === 'undefined') {
  Object.defineProperty(globalThis, 'navigator', {
    value: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', platform: 'Win32' },
    configurable: true,
  });
}
window.addEventListener = () => {};
globalThis.location = { search: '', pathname: '/calibrator.html', href: 'http://localhost/calibrator.html' };
globalThis.requestAnimationFrame = fn => setTimeout(fn, 0);
globalThis.Image = class { constructor() { this.width = 768; this.height = 768; } };
if (!URL.createObjectURL) URL.createObjectURL = () => 'blob:stub';
if (!URL.revokeObjectURL) URL.revokeObjectURL = () => {};

const st = await imp('src/js/calibrator/state.js');
const hist = await imp('src/js/calibrator/history.js');
await new Promise(r => setTimeout(r, 100)); // 等导入期异步初始化落定
const { CS, editedAssets } = st;
CS.curSpec = {
  raw: {}, schemaVersion: 1, id: 'testchar', name: '测试角色', version: '1.0.0',
  defaultScale: 1, defaultAction: 'idle', bindings: {}, actions: [], variants: [],
  canvas: { width: 768, height: 768, anchorX: 384, anchorY: 650, headTopY: 40, feetY: 720, effectiveH: 680 },
  builtin: false, installed: false, baseUrl: null, actionMap: new Map(),
};
CS.curSessionKey = 'testchar';
CS.lastSavedManifestJson = 'OLD_SAVED';
editedAssets.set('k1', { savedDraft: false, savedToDisk: false });

// 存储失败：返回 false、徽标保存失败、lastSaved 不变、素材不标 savedDraft
const okFail = await hist.saveAllChanges({ manual: true });
assert.equal(okFail, false, '草稿写入失败 saveAllChanges 返回 false');
assert.equal(els.get('saveStatusBadge').textContent, '保存失败', '徽标明确标保存失败');
assert.equal(CS.lastSavedManifestJson, 'OLD_SAVED', '失败时不把快照记为已保存');
assert.equal(editedAssets.get('k1').savedDraft, false, '失败时素材不标 savedDraft');
assert.equal(hist.isDirty(), true, '失败后仍为 dirty');
assert.equal(store.size, 0, '失败时草稿确实未落盘');

// 存储恢复：保存成功才标已保存
storageFails = false;
const okSave = await hist.saveAllChanges({ manual: true });
assert.equal(okSave, true, '草稿写入成功返回 true');
assert.equal(els.get('saveStatusBadge').textContent, '已保存', '成功后徽标已保存');
assert.notEqual(CS.lastSavedManifestJson, 'OLD_SAVED');
assert.equal(editedAssets.get('k1').savedDraft, true);
assert.ok(store.get('deskboy.calibrator.draft.testchar'), '草稿已落盘');

console.log('test_save_merge: PASS');
process.exit(0);
