// 回归 interact.18：kaiwen 用 ew.zip 实机——其他表情中滑动鼠标触发爱心
// （悬停摸头）后回到第一个表情。ew 包 bindings 无 poke/pet/press/angry/cry，
// 旧 resolveBinding 把未配互动槽位回退默认动作（=第一个动作睡觉），摸头
// 立刻切到第一个表情；且面板预览期（previewUntil）触发时 updateInteract
// 先清 returnTo 再判抑制，恢复被吞、永不回原表情（18 个有眼框动作全中）。
// interact.17 只验了戳头恢复计划，没验槽位回退与预览期恢复消费。
// 修复：未配槽位不切动作（pet 可借 hover 害羞绑定），恢复被预览挡住时
// 延后重试不丢弃。数据：scripts/fixtures/ew_character_key_fields.json
// （kaiwen ew.zip character.json 关键字段）。
import assert from 'node:assert';
import fs from 'node:fs';
globalThis.window = globalThis.window || {};
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.strictEqual(a, b, m); n++; };

// fixture 是 kaiwen 个人包数据，不进公开仓库；缺失时跳过（本地有则全跑）
const fixtureUrl = new URL('./fixtures/ew_character_key_fields.json', import.meta.url);
if (!fs.existsSync(fixtureUrl)) {
  console.log('skip test_interact18_ew: fixture ew_character_key_fields.json 缺失（个人包数据未入库）');
  process.exit(0);
}
const ew = JSON.parse(fs.readFileSync(fixtureUrl, 'utf8'));
eq(ew.actions[0].id, '090bc39e', 'ew 第一个表情 id');
eq(ew.actions[0].label, '睡觉', 'ew 第一个表情是睡觉');
eq(ew.defaultAction, ew.actions[0].id, 'ew 默认动作即第一个表情');
for (const s of ['poke', 'pet', 'press', 'angry', 'cry']) {
  ok(!(s in ew.bindings), `ew 未配 ${s} 绑定`);
}
eq(ew.bindings.hover, 'shy', 'ew hover 绑定 shy');

// 真导入规范化：用 ew 关键字段组 raw 清单过 normalizeManifest
const { normalizeManifest } = await import(new URL('../src/js/character.js', import.meta.url));
const raw = {
  id: ew.id, name: ew.name, defaultAction: ew.defaultAction,
  bindings: ew.bindings, defaultLoop: ew.defaultLoop,
  variants: [{ id: 'default', name: '默认', dir: '' }],
  actions: ew.actions.map(a => ({
    id: a.id, label: a.label, category: a.category, dwell: a.dwell,
    frames: [{ file: `${a.id}.webp` }],
    blink: { mode: 'none' },
    ...(a.eyeFixed ? { skinOverrides: { default: { blink: { mode: 'auto', eyeFixed: [[1, 1, 2, 2]] } } } } : {}),
  })),
};
const spec = normalizeManifest(raw, {});
eq(spec.defaultAction, '090bc39e', '规范化后默认仍第一个');
const ids = new Set(spec.actions.map(a => a.id));
const has = id => ids.has(id);

const {
  planInteractReturn, resolveInteractSlot, interactReturnStep,
} = await import(new URL('../src/js/shared/interact_logic.js', import.meta.url));

// 槽位解析：pet 借 hover shy，其余未配不切动作（绝不回退第一个/默认）
eq(resolveInteractSlot(spec.bindings, has, 'pet'), 'shy', 'pet 未配借 hover shy，不回第一个');
for (const s of ['poke', 'press', 'angry', 'cry']) {
  eq(resolveInteractSlot(spec.bindings, has, s), null, `${s} 未配返回 null 不切动作`);
}
eq(resolveInteractSlot({ pet: 'scratch', hover: 'shy' }, has, 'pet'), 'scratch', '已配 pet 优先');
eq(resolveInteractSlot({ pet: '不存在', hover: 'shy' }, has, 'pet'), 'shy', 'pet 指向不存在动作时借 hover');
eq(resolveInteractSlot({}, has, 'pet'), null, '无任何绑定 pet 不切动作');
eq(resolveInteractSlot({ hover: '不存在' }, has, 'pet'), null, 'hover 不存在 pet 不切动作');

// 逐个非首有眼框动作：悬停摸头 -> shy -> 恢复原动作（普通 + 预览期延后）
const eyeActs = ew.actions.slice(1).filter(a => a.eyeFixed);
ok(eyeActs.length >= 15, `ew 有眼框非首动作 ${eyeActs.length} 个逐个跑`);
for (const a of eyeActs) {
  // 普通：cur -> shy -> cur（当前就是 shy 时无返回计划、原地不动）
  if (a.id === 'shy') {
    eq(planInteractReturn(null, a.id, 'shy', 10), null, 'shy 本身摸头不产生返回计划');
    continue;
  }
  let plan = planInteractReturn(null, a.id, 'shy', 10);
  eq(plan.act, a.id, `${a.label} 摸头恢复目标是原动作`);
  eq(interactReturnStep(plan, 'shy', {}), 'restore', `${a.label} 到期恢复`);
  // 预览期：先 wait 不丢弃，预览结束（动作仍 shy）再 restore
  eq(interactReturnStep(plan, 'shy', { waitOnly: true }), 'wait', `${a.label} 预览期延后不丢弃`);
  eq(interactReturnStep(plan, a.id, { waitOnly: true }), 'wait', `${a.label} hover 预览切走也延后`);
  eq(interactReturnStep(plan, 'shy', {}), 'restore', `${a.label} 预览后恢复原动作`);
  // 戳头未配槽位：不切动作，停留原表情
  eq(resolveInteractSlot(spec.bindings, has, 'poke'), null, `${a.label} 戳头不切第一个`);
}
// 外部接管（拖拽/打字切走）丢弃恢复，不拽回；已回原动作丢弃
const plan = planInteractReturn(null, '09f322d8', 'shy', 10);
eq(interactReturnStep(plan, 'struggle', {}), 'drop', '拖拽接管后丢弃恢复');
eq(interactReturnStep(plan, 'typing', { blocked: true }), 'drop', '打字接管后丢弃恢复');
eq(interactReturnStep(plan, '09f322d8', {}), 'drop', '已在原动作丢弃');
eq(interactReturnStep(plan, 'shy', { blocked: true }), 'wait', '被挡但仍互动动作延后');
eq(interactReturnStep(null, 'shy', {}), 'drop', '无计划 drop');

// 源码守卫：引擎走纯函数、interact 恢复不先清后判
const engine = fs.readFileSync(new URL('../src/js/engine/engine.js', import.meta.url), 'utf8');
ok(engine.includes('resolveInteractSlot'), 'engine.resolveBinding 用 resolveInteractSlot');
ok(!engine.includes("cry') return this.defaultActionId"), '无未配槽位回退默认旧代码');
const interact = fs.readFileSync(new URL('../src/js/pet/interact.js', import.meta.url), 'utf8');
ok(interact.includes('interactReturnStep'), 'updateInteract 用恢复决策');
ok(interact.includes("step === 'wait'"), 'wait 时保留 returnTo 延后');

console.log(`test_interact18_ew: ${n} assertions passed`);
