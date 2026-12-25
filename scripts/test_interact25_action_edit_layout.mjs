// interact.25: 编辑弹窗去掉帧间隔/尺寸/锚点四项（归角色助手实时预览），
// 弹窗保存不得触碰 frameDur/s/ax/ay 任何槽位
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { buildActionEditSave } from '../src/js/shared/action_edit.js';

let n = 0;
const eq = (a, b, m) => { assert.strictEqual(a, b, m); n++; };
const ok = (v, m) => { assert.ok(v, m); n++; };

const act = {
  id: 'liehead', label: '侧卧', category: 'idle', playback: 'loop', frameDur: 0.24,
  frames: [{ file: 'liehead.webp', ax: 214, ay: 470, s: 1, refSize: [600, 525] }],
  skinOverrides: { default: { ax: 319, ay: 270, s: 1.55, userEdited: true } },
  projectile: { file: 'sock.webp', flyDur: 0.5 },
};
// 弹窗新口径：edits 不带 frameDur/ax/ay/s
const saved = buildActionEditSave({
  existingAct: act, rawAction: JSON.parse(JSON.stringify(act)), variant: 'default',
  edits: { id: 'liehead', label: '侧卧', category: 'idle', playback: 'loop',
    frameSources: ['liehead.webp'], closedSource: '', projectileSource: 'sock.webp', projectileFlyDur: 0.5 },
});
eq(saved.frameDur, 0.24, '保存后 frameDur 不变');
eq(saved.frames[0].ax, 214, '基础帧 ax 不变');
eq(saved.frames[0].ay, 470, '基础帧 ay 不变');
eq(saved.frames[0].s, 1, '基础帧 s 不变');
eq(saved.skinOverrides.default.ax, 319, 'ov ax 不变');
eq(saved.skinOverrides.default.ay, 270, 'ov ay 不变');
eq(saved.skinOverrides.default.s, 1.55, 'ov s 不变');
eq(JSON.stringify(saved.frames[0].refSize), '[600,525]', 'refSize 保留');

// 无 ov 动作同样不触碰
const act2 = { id: 'a', label: 'A', category: 'idle', playback: 'loop', frameDur: 0.36,
  frames: [{ file: 'a.webp', ax: 10, ay: 20, s: 2 }] };
const saved2 = buildActionEditSave({ existingAct: act2, rawAction: JSON.parse(JSON.stringify(act2)),
  variant: 'default', edits: { id: 'a', label: 'A2', category: 'idle', playback: 'loop',
    frameSources: ['a.webp'], closedSource: '', projectileSource: '' } });
eq(saved2.frameDur, 0.36, '无 ov frameDur 不变');
eq(saved2.frames[0].ax, 10, '无 ov ax 不变');
eq(saved2.frames[0].s, 2, '无 ov s 不变');
eq(saved2.label, 'A2', '其它字段照常保存');

// 新动作不带四项：frameDur 默认、锚点不写（自动）
const savedNew = buildActionEditSave({ existingAct: null, rawAction: null, variant: 'default',
  edits: { id: 'new', label: '新', category: 'idle', playback: 'loop',
    frameSources: ['n.webp'], closedSource: '', projectileSource: '' } });
eq(savedNew.frameDur, 0.24, '新动作 frameDur 默认 0.24');
ok(!('ax' in savedNew.frames[0]) && !('s' in savedNew.frames[0]), '新动作锚点/尺寸不写、走自动');

// 角色助手改帧间隔：保存读回一致 + 导出导入往返（JSON 序列化保留）
const act3 = JSON.parse(JSON.stringify(act)); act3.frameDur = 0.12;
const round = JSON.parse(JSON.stringify(act3));
eq(round.frameDur, 0.12, '助手改帧间隔导出导入保留');
const saved3 = buildActionEditSave({ existingAct: act3, rawAction: JSON.parse(JSON.stringify(act3)),
  variant: 'default', edits: { id: 'liehead', label: '侧卧', category: 'idle', playback: 'loop',
    frameSources: ['liehead.webp'], closedSource: '', projectileSource: 'sock.webp', projectileFlyDur: 0.5 } });
eq(saved3.frameDur, 0.12, '助手改后弹窗保存不回滚帧间隔');

// 源码守卫：弹窗无四项、助手预览旁有实时帧间隔
const panel = readFileSync(new URL('../src/js/panel/page_actions.js', import.meta.url), 'utf8');
for (const id of ['act-dur', 'act-s', 'act-ax', 'act-ay']) ok(!panel.includes(`id="${id}"`), `弹窗已去掉 ${id}`);
ok(panel.includes('角色助手中调整'), '弹窗有去助手调整提示');
const cal = readFileSync(new URL('../src/calibrator.html', import.meta.url), 'utf8');
ok(cal.includes('id="inFrameDur"'), '助手预览旁有帧间隔输入');
ok(cal.includes('id="apFrameDur"'), '助手动作属性帧间隔保留');
ok(cal.includes('id="apS"') && cal.includes('id="apAx"'), '助手尺寸/锚点已有');
const main = readFileSync(new URL('../src/js/calibrator/main.js', import.meta.url), 'utf8');
ok(main.includes("inFrameDur') &&") || main.includes('inFrameDur'), '帧间隔实时接线');
ok(main.includes('act.frameDur = Math.min(5'), '改值即写 frameDur 预览生效');

console.log(`test_interact25_action_edit_layout: ${n} assertions passed`);

// flyDur 不设人为上限：5/30/120 全链逐值保留，只防无效值
import { normalizeProjFlyDur } from '../src/js/shared/action_edit.js';
for (const v of [5, 30, 120]) eq(normalizeProjFlyDur(v), v, `flyDur=${v} 保留`);
eq(normalizeProjFlyDur(undefined), 0.5, '默认 0.5 不变');
eq(normalizeProjFlyDur(Infinity), 0.5, 'Infinity 回默认');
eq(normalizeProjFlyDur(NaN), 0.5, 'NaN 回默认');
eq(normalizeProjFlyDur(0), 0.5, '0 回默认');
// 保存/ov/导出导入逐值
for (const v of [5, 30, 120]) {
  const a = { id:'sock', label:'扔袜子', category:'trigger', playback:'loop', frameDur:0.45,
    frames:[{file:'s.webp',ax:1,ay:2,s:1}], projectile:{file:'f.webp',flyDur:0.5},
    skinOverrides:{default:{ax:3,ay:4,s:1,projectile:{file:'f.webp',flyDur:0.5}}} };
  const sv = buildActionEditSave({ existingAct:a, rawAction:JSON.parse(JSON.stringify(a)), variant:'default',
    edits:{ id:'sock',label:'扔袜子',category:'trigger',playback:'loop',frameSources:['s.webp'],
      closedSource:'',projectileSource:'f.webp',projectileFlyDur:v } });
  eq(sv.skinOverrides.default.projectile.flyDur, v, `ov 保存 flyDur=${v}`);
  eq(JSON.parse(JSON.stringify(sv)).skinOverrides.default.projectile.flyDur, v, `导出导入 flyDur=${v}`);
}
for (const f of ['../src/js/sock.js','../src/js/pet/reactions.js','../src/js/engine/engine.js','../src/js/shared/action_edit.js','../src/js/calibrator/actions_ui.js']) {
  const src = readFileSync(new URL(f, import.meta.url), 'utf8');
  ok(!/flyDur[^\n]*(Math\.min|Math\.max\(0\.15)/.test(src), f + ' flyDur 无钳制');
}
const react = readFileSync(new URL('../src/js/pet/reactions.js', import.meta.url), 'utf8');
ok(react.includes('sockFlyUntil = performance.now() / 1000 + flyDur + 0.2'), '存活守卫跟随 flyDur+0.2');
ok((react.match(/t >= sockFlyUntil/g) || []).length >= 2, '循环/提醒两路等飞完不替换');
const rust = readFileSync(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8');
ok(rust.includes('fly_dur.filter(|v| v.is_finite() && *v > 0.0)') && !rust.includes('clamp(0.15'), 'Rust 只防无效不钳制');
const panelSrc = readFileSync(new URL('../src/js/panel/page_actions.js', import.meta.url), 'utf8');
ok(!/act-proj-flydur[^>]*max=/.test(panelSrc), '弹窗输入无 max 上限');
const calHtml = readFileSync(new URL('../src/calibrator.html', import.meta.url), 'utf8');
ok(!/apProjFlyDur[^>]*max=/.test(calHtml), '助手输入无 max 上限');
console.log(`test_interact25 flyDur-nocap: total ${n} assertions passed`);
