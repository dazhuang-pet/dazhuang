// interact.24: 投掷物飞行时长 projectile.flyDur（默认 0.5s，老包无此字段不变）
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { effectiveActionEditFields, buildActionEditSave, normalizeProjFlyDur, PROJ_FLY_DUR_DEFAULT } from '../src/js/shared/action_edit.js';

let n = 0;
const eq = (a, b, m) => { assert.strictEqual(a, b, m); n++; };
const ok = (v, m) => { assert.ok(v, m); n++; };

eq(PROJ_FLY_DUR_DEFAULT, 0.5, '默认飞行时长 0.5s（与旧写死值一致）');
eq(normalizeProjFlyDur(undefined), 0.5, '老包无 flyDur 用默认');
eq(normalizeProjFlyDur(1.2), 1.2, '合法值保留');
eq(normalizeProjFlyDur(0.01), 0.01, '极小值用户说了算');
eq(normalizeProjFlyDur(5), 5, '5 秒慢投掷保留不钳回');
eq(normalizeProjFlyDur(99), 99, '不设上限 99 保留');
eq(normalizeProjFlyDur(120), 120, '120 秒保留');
eq(normalizeProjFlyDur(Infinity), 0.5, 'Infinity 无效回默认');
eq(normalizeProjFlyDur(-3), 0.5, '非正数回默认');
eq(normalizeProjFlyDur('x'), 0.5, '非法值回默认');

const act = {
  id: 'sock', label: '扔袜子', category: 'trigger', playback: 'loop', frameDur: 0.45,
  frames: [{ file: 'sock1.webp', ax: 180, ay: 346, s: 1 }],
  projectile: { file: 'sockfly.webp', launchFrame: 4, origin: [0.26, 0.28] },
};
eq(effectiveActionEditFields(act, 'default').projectileFlyDur, 0.5, '无 flyDur 有效值默认 0.5');

const edits = fly => ({
  id: 'sock', label: '扔袜子', category: 'trigger', playback: 'loop', frameDur: 0.45,
  ax: 180, ay: 346, s: 1, frameSources: ['sock1.webp'], closedSource: '',
  projectileSource: 'sockfly.webp', projectileFlyDur: fly,
});
// 改慢一倍：飞行时长 1.0（速度减半）
let saved = buildActionEditSave({ existingAct: act, rawAction: JSON.parse(JSON.stringify(act)), variant: 'default', edits: edits(1.0) });
eq(saved.projectile.flyDur, 1.0, '改慢保存 flyDur=1.0');
eq(saved.projectile.launchFrame, 4, 'launchFrame 保留');
eq(JSON.stringify(saved.projectile.origin), '[0.26,0.28]', 'origin 保留');
// 改快一倍
saved = buildActionEditSave({ existingAct: act, rawAction: JSON.parse(JSON.stringify(act)), variant: 'default', edits: edits(0.25) });
eq(saved.projectile.flyDur, 0.25, '改快保存 flyDur=0.25');
// 未改（默认）不 patch，老包逐值不变
saved = buildActionEditSave({ existingAct: act, rawAction: JSON.parse(JSON.stringify(act)), variant: 'default', edits: edits(0.5) });
eq(JSON.stringify(saved.projectile), JSON.stringify(act.projectile), '未改默认 projectile 逐值不变');
// 老配置读回：已存 flyDur 显示有效值，ov 优先
const act2 = { ...act, projectile: { ...act.projectile, flyDur: 1.4 },
  skinOverrides: { v2: { projectile: { file: 'x.webp', launchFrame: 2, origin: [0.3, 0.3], flyDur: 0.3 } } } };
eq(effectiveActionEditFields(act2, 'default').projectileFlyDur, 1.4, '基础层 flyDur 读回');
eq(effectiveActionEditFields(act2, 'v2').projectileFlyDur, 0.3, 'ov flyDur 优先');
// ov 槽位改 flyDur 只动 ov
saved = buildActionEditSave({ existingAct: act2, rawAction: JSON.parse(JSON.stringify(act2)), variant: 'v2',
  edits: { ...edits(0.9), projectileSource: 'x.webp' } });
eq(saved.skinOverrides.v2.projectile.flyDur, 0.9, 'ov flyDur 更新');
eq(saved.projectile.flyDur, 1.4, '基础层 flyDur 不动');
// 清除投掷物仍清除
saved = buildActionEditSave({ existingAct: act, rawAction: JSON.parse(JSON.stringify(act)), variant: 'default',
  edits: { ...edits(1.0), projectileSource: '' } });
eq(saved.projectile, undefined, '清除投掷物删除 projectile');

// 运行时链路源码守卫：normalize 保留、launch 传参、sock 按 flyDur 飞行
const read = p => readFileSync(new URL(p, import.meta.url), 'utf8');
ok(read('../src/js/character.js').includes('flyDur'), 'character normalize 保留 flyDur');
ok(read('../src/js/pet/reactions.js').includes('proj.flyDur'), 'launchProjectile 下发 flyDur');
ok(read('../src/js/bridge.js').includes('flyDur'), 'bridge sockStart 传 flyDur');
ok(read('../src/js/sock.js').includes('p.flyDur'), 'sock 窗口按 payload flyDur 飞行');
ok(read('../src/js/panel/page_actions.js').includes('act-proj-flydur'), '动作编辑投掷物旁有飞行时长入口');
ok(read('../src/calibrator.html').includes('apProjFlyDur'), '角色助手投掷物旁有飞行时长入口');

console.log(`test_interact24_proj_flydur: ${n} assertions passed`);

// ---- 互动统计实时刷新（桌面）----
const { mergeStatSnapshot } = await import('../src/js/shared/interact_logic.js');
let m = mergeStatSnapshot({ date: '2026-12-25', secs: 100, keys: 5, touch: 2, poke: 1, pet: 1, press: 0, cry: 0, total: 999 },
  { date: '2026-12-25', secs: 102, keys: 4, touch: 3, poke: 1, pet: 2, press: 0, cry: 0, total: 1001 });
eq(m.secs, 102, '陪伴时长前进');
eq(m.keys, 5, '敲键不回退（旧快照不覆盖）');
eq(m.touch, 3, '摸头前进');
m = mergeStatSnapshot(m, { date: '2026-12-26', secs: 3, keys: 0, touch: 0, poke: 0, pet: 0, press: 0, cry: 0, total: 1004 });
eq(m.secs, 3, '跨天接受新日清零');
eq(m.date, '2026-12-26', '跨天日期更新');
const pi = read('../src/js/panel/page_interact.js');
ok(!pi.includes("if (!bridge.isAndroid()) return;"), '桌面不再被 isAndroid 门控挡住统计刷新');
ok(pi.includes("cmd: 'stat-request'"), '面板打开期间周期请求统计');
ok(pi.includes("bridge.on('pet-stat'"), '面板监听主宠统计回传');
ok(read('../src/js/pet/main.js').includes("p.cmd === 'stat-request'"), '主宠响应统计请求');
ok(read('../src/js/panel/store.js').includes('statSyncOff'), '切页清理统计监听不常驻');
console.log(`test_interact24 total: ${n} assertions passed`);
