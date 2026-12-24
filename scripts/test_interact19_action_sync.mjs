// 回归 interact.19：kaiwen 实机——动作编辑勾选「连戳哭泣」保存后，
// 角色助手锚点偏离。ew 真实数据：huglegs 基础帧 ax/ay/s=214/470/1，
// 角色助手 skinOverrides.default=228/407/1.07。旧面板编辑弹窗显示基础帧值，
// 保存时却把显示值写进 skinOverrides，锚点被基础值覆盖；且重建 frames 时
// 丢 refSize。要求动作编辑所有修改与角色助手同步无异常：
// 逐项改一项保存，其余字段逐值不变；反向角色助手改后编辑读回一致；
// 导出 character.json 再导入往返不变。
import assert from 'node:assert';
import fs from 'node:fs';
globalThis.window = globalThis.window || {};
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.strictEqual(a, b, m); n++; };
const deep = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const clone = v => JSON.parse(JSON.stringify(v));

// fixture 是 kaiwen 个人包数据，不进公开仓库；缺失时跳过（本地有则全跑）
const fixtureUrl = new URL('./fixtures/ew_actions_full.json', import.meta.url);
if (!fs.existsSync(fixtureUrl)) {
  console.log('skip test_interact19_action_sync: fixture ew_actions_full.json 缺失（个人包数据未入库）');
  process.exit(0);
}
const ew = JSON.parse(fs.readFileSync(fixtureUrl, 'utf8'));
const hug = ew.actions.find(a => a.id === 'huglegs');
eq(hug.frames[0].ax, 214, 'ew huglegs 基础帧 ax');
eq(hug.skinOverrides.default.ax, 228, 'ew huglegs 角色助手锚点 ax');
eq(hug.skinOverrides.default.ay, 407, 'ew huglegs 角色助手锚点 ay');
ok(hug.frames[0].refSize, 'ew huglegs 有 refSize');

const { normalizeManifest } = await import(new URL('../src/js/character.js', import.meta.url));
const {
  effectiveActionEditFields, buildActionEditSave, applyBindingsPatch,
} = await import(new URL('../src/js/shared/action_edit.js', import.meta.url));

function specOf(actions, bindings = ew.bindings) {
  return normalizeManifest({
    id: 'ew', name: 'ew', canvas: ew.canvas, variants: ew.variants,
    bindings: clone(bindings), defaultAction: 'huglegs', actions: clone(actions),
  }, {});
}
// 面板保存模拟：读有效字段填表单（未改项=有效值），buildActionEditSave 组装，
// 原生 upsert 整对象替换 + bindingsPatch，再 normalize 读回（角色助手口径）
function panelSave(rawActions, actId, patch, bindings = ew.bindings) {
  const spec = specOf(rawActions, bindings);
  const act = spec.actionMap.get(actId);
  const rawAction = clone(rawActions.find(a => a.id === actId));
  const eff = effectiveActionEditFields(act, 'default');
  const edits = {
    id: actId, label: act.label, category: act.category, playback: act.playback,
    frameDur: act.frameDur, ax: eff.ax, ay: eff.ay, s: eff.s,
    frameSources: act.frames.map(f => f.file),
    closedSource: eff.closedFile || '', projectileSource: eff.projectileFile || '',
    ...patch,
  };
  const saved = buildActionEditSave({ existingAct: act, rawAction, variant: 'default', edits });
  const nextActions = rawActions.map(a => (a.id === actId ? saved : clone(a)));
  const nextBindings = applyBindingsPatch(clone(bindings), actId, patch.bindingsPatch || {});
  return { saved, nextActions, nextBindings, specAfter: specOf(nextActions, nextBindings), eff };
}
const strip = (a, keys) => { const c = clone(a); for (const k of keys) delete c[k]; return c; };

// ---- 1. 只勾 cry 保存：动作对象逐值不变，仅 bindings.cry 新增 ----
{
  const { saved, nextBindings } = panelSave(ew.actions, 'huglegs', { bindingsPatch: { cry: true } });
  deep(saved, hug, '只勾 cry：huglegs 全部字段逐值不变（含锚点/refSize/眼睛/微动）');
  eq(nextBindings.cry, 'huglegs', 'cry 绑定生效');
  eq(saved.skinOverrides.default.ax, 228, '角色助手锚点 ax 不偏离');
  eq(saved.skinOverrides.default.ay, 407, '角色助手锚点 ay 不偏离');
  eq(saved.skinOverrides.default.s, 1.07, '角色助手 s 不偏离');
  deep(saved.frames[0].refSize, [426, 525], 'refSize 不丢');
}
// 每个绑定槽位单独勾/取消：动作不变
for (const slot of ['default', 'drag', 'throwFly', 'throwLand', 'typing', 'hover',
  'music', 'remindBoard', 'remindThrow', 'poke', 'pet', 'press', 'angry', 'cry']) {
  const { saved, nextBindings } = panelSave(ew.actions, 'huglegs', { bindingsPatch: { [slot]: true } });
  deep(saved, hug, `勾 ${slot} 动作不变`);
  eq(nextBindings[slot], 'huglegs', `勾 ${slot} 生效`);
  const off = panelSave(ew.actions, 'huglegs', { bindingsPatch: { [slot]: false } },
    { ...ew.bindings, [slot]: 'huglegs' });
  deep(off.saved, hug, `取消 ${slot} 动作不变`);
  ok(!(slot in off.nextBindings), `取消 ${slot} 生效`);
}

// ---- 2. 动作编辑逐项改：仅目标字段变，角色助手字段全保留 ----
const cases = [
  ['名称', { label: '新名字' }, a => eq(a.label, '新名字', '名称生效')],
  ['分类', { category: 'oneshot' }, a => eq(a.category, 'oneshot', '分类生效')],
  ['播放模式', { playback: 'pingpong' }, a => eq(a.playback, 'pingpong', '播放模式生效')],
  ['帧间隔', { frameDur: 0.5 }, a => eq(a.frameDur, 0.5, '帧间隔生效')],
  ['锚点X', { ax: 240 }, a => {
    eq(a.skinOverrides.default.ax, 240, '锚点X 写角色助手槽位');
    eq(a.skinOverrides.default.ay, 407, '锚点X 不动 ay');
    eq(a.frames[0].ax, 214, '锚点X 不动基础帧');
  }],
  ['锚点Y', { ay: 420 }, a => eq(a.skinOverrides.default.ay, 420, '锚点Y 写角色助手槽位')],
  ['显示尺寸', { s: 1.2 }, a => {
    eq(a.skinOverrides.default.s, 1.2, 's 写角色助手槽位');
    eq(a.frames[0].s, 1, 's 不动基础帧');
  }],
];
for (const [name, patch, check] of cases) {
  const { saved } = panelSave(ew.actions, 'huglegs', patch);
  check(saved);
  // 除目标相关字段外逐值不变：眼睛/微动/特效/抓点/停留全保留
  deep(saved.skinOverrides.default.blink, hug.skinOverrides.default.blink, `${name}：眼睛不变`);
  deep(saved.skinOverrides.default.microMotion, hug.skinOverrides.default.microMotion, `${name}：微动不变`);
  deep(saved.effects, hug.effects, `${name}：特效不变`);
  deep(saved.dwell, hug.dwell, `${name}：停留不变`);
  deep(saved.frames, hug.frames, `${name}：frames 不变`);
  eq(saved.userEdited, hug.userEdited, `${name}：userEdited 不变`);
}
// 多帧动作 hp：只勾绑定，逐帧参数/ov.frames 不变
{
  const hp = ew.actions.find(a => a.id === 'hp');
  const { saved } = panelSave(ew.actions, 'hp', { bindingsPatch: { poke: true } });
  deep(saved, hp, 'hp 多帧只勾绑定逐值不变');
}
// sock 投掷：只勾绑定，projectile/逐帧 refSize 不变
{
  const sock = ew.actions.find(a => a.id === 'sock');
  const { saved } = panelSave(ew.actions, 'sock', { bindingsPatch: { cry: true } });
  deep(saved, sock, 'sock 只勾绑定逐值不变（含 projectile）');
}
// 闭眼帧/投掷物改与清：眼睛框保留
{
  const { saved } = panelSave(ew.actions, 'huglegs', { closedSource: 'closed.webp' });
  eq(saved.skinOverrides.default.blink.closedFile, 'closed.webp', '闭眼帧写入角色助手 blink 槽');
  eq(saved.skinOverrides.default.blink.mode, 'frame', '闭眼帧 mode=frame');
  deep(saved.skinOverrides.default.blink.eyeFixed, hug.skinOverrides.default.blink.eyeFixed, '闭眼帧不丢眼睛框');
  eq(saved.skinOverrides.default.ax, 228, '闭眼帧不动锚点');
  const cleared = panelSave([saved], 'huglegs', { closedSource: '' }).saved;
  ok(!cleared.skinOverrides.default.blink.closedFile, '清除闭眼帧生效');
  deep(cleared.skinOverrides.default.blink.eyeFixed, hug.skinOverrides.default.blink.eyeFixed, '清除闭眼帧不丢眼睛框');
  const proj = panelSave(ew.actions, 'sock', { projectileSource: 'newfly.webp' }).saved;
  eq(proj.projectile.file, 'newfly.webp', '投掷物更换生效');
  deep(proj.projectile.origin, ew.actions.find(a => a.id === 'sock').projectile.origin, '投掷物 origin 保留');
  const noProj = panelSave(ew.actions, 'sock', { projectileSource: '' }).saved;
  eq(noProj.skinOverrides.default.projectile, null, '清除投掷物：ov 置 null 遮蔽基础层（不动其他变体）');
  eq(effectiveActionEditFields(specOf([noProj]).actionMap.get('sock'), 'default').projectileFile, '', '清除后有效投掷物为空');
  eq(noProj.skinOverrides.default.ax, 213, '清除投掷物不动锚点');
}

// ---- 3. 反向：角色助手改锚点/抓点/眼睛/微动/特效 → 动作编辑读回一致，再保存不回滚 ----
{
  const mod = clone(ew.actions);
  const h = mod.find(a => a.id === 'huglegs');
  h.skinOverrides.default.ax = 250; h.skinOverrides.default.ay = 430; h.skinOverrides.default.s = 1.3;
  h.skinOverrides.default.grabPoint = { x: 200, y: 20 };
  h.skinOverrides.default.blink.eyeFixed = [[1, 2, 3, 4], [5, 6, 7, 8]];
  h.skinOverrides.default.microMotion.regions[0].amp = 9;
  const spec = specOf(mod);
  const eff = effectiveActionEditFields(spec.actionMap.get('huglegs'), 'default');
  eq(eff.ax, 250, '角色助手改 ax 后编辑读回');
  eq(eff.ay, 430, '角色助手改 ay 后编辑读回');
  eq(eff.s, 1.3, '角色助手改 s 后编辑读回');
  const { saved } = panelSave(mod, 'huglegs', { label: '改名' });
  deep(strip(saved, ['label']), strip(h, ['label']), '角色助手改后动作编辑保存不回滚任何字段');
}
// 无 skinOverrides 的动作：锚点写基础帧，保存后读回一致，其余不变
{
  const plain = [{ id: 'x', label: 'x', category: 'idle', playback: 'loop', frameDur: 0.24,
    dwell: [8, 18], frames: [{ file: 'x.webp', ax: 100, ay: 200, s: 1, refSize: [200, 300] }],
    blink: { mode: 'auto', eyeFixed: [[1, 1, 2, 2]] }, effects: {}, customField: { keep: 1 } }];
  const { saved } = panelSave(plain, 'x', { ax: 110, bindingsPatch: { cry: true } });
  eq(saved.frames[0].ax, 110, '无 ov 锚点写基础帧');
  eq(saved.frames[0].ay, 200, '无 ov ay 不变');
  deep(saved.frames[0].refSize, [200, 300], '无 ov refSize 不丢');
  deep(saved.blink.eyeFixed, [[1, 1, 2, 2]], '无 ov 眼睛框不丢');
  deep(saved.customField, { keep: 1 }, '未知字段保留');
  ok(!saved.skinOverrides, '无 ov 不凭空造 skinOverrides');
  const again = panelSave([saved], 'x', { bindingsPatch: { pet: true } }).saved;
  deep(again, saved, '无 ov 二次保存逐值不变');
}

// ---- 4. 导出 character.json 再导入往返 ----
{
  const { nextActions, nextBindings } = panelSave(ew.actions, 'huglegs', { bindingsPatch: { cry: true } });
  const exported = JSON.parse(JSON.stringify({
    id: 'ew', canvas: ew.canvas, variants: ew.variants, bindings: nextBindings, actions: nextActions,
  }));
  const spec = normalizeManifest(exported, {});
  const act = spec.actionMap.get('huglegs');
  const eff = effectiveActionEditFields(act, 'default');
  eq(eff.ax, 228, '往返后锚点 ax');
  eq(eff.ay, 407, '往返后锚点 ay');
  eq(spec.bindings.cry, 'huglegs', '往返后 cry 绑定');
  deep(act.frames[0].refSize, [426, 525], '往返后 refSize');
  deep(act.skinOverrides.default.microMotion, hug.skinOverrides.default.microMotion, '往返后微动');
  // 往返后再保存一次仍不变（幂等）
  const { saved } = panelSave(exported.actions, 'huglegs', {});
  deep(saved, exported.actions.find(a => a.id === 'huglegs'), '往返后保存幂等');
}

// ---- 5. 源码守卫：面板编辑走共享纯函数，不再基础值覆盖 ov ----
const page = fs.readFileSync(new URL('../src/js/panel/page_actions.js', import.meta.url), 'utf8');
ok(page.includes('buildActionEditSave'), '面板保存用 buildActionEditSave');
ok(page.includes('effectiveActionEditFields'), '面板显示用有效字段');
ok(!page.includes('curOv.ax = Math.round(axVal)'), '无基础值覆盖 ov 旧代码');

// 默认待机绑定与 defaultAction 同步（角色助手两处都写，原生 patch 须一致）
{
  const rust = fs.readFileSync(new URL('../src-tauri/src/characters.rs', import.meta.url), 'utf8');
  ok(rust.includes('manifest["defaultAction"]'), '原生 bindingsPatch 同步 defaultAction');
  ok(rust.includes('保留 eyeFixed'), '原生闭眼帧合并 blink 不整替');
}
console.log(`test_interact19_action_sync: ${n} assertions passed`);
