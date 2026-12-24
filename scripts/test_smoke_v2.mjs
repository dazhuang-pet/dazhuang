// 冒烟重测 v2 回归：真实包/状态序列/多实例/静态同类审计发现的修复
import fs from 'node:fs';
import assert from 'node:assert';
globalThis.window = {};
const { loadConfig, getActiveCharState } = await import('../src/js/config.js');
const { normalizeManifest } = await import('../src/js/character.js');
const { buildActionEditSave, effectiveActionEditFields } = await import('../src/js/shared/action_edit.js');
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };

// B1 校准器重排 bump orderUpdatedAt 后取消勾选不被补回
{
  const spec = { id: 'ew', orderUpdatedAt: 2000, variants: [{ id: 'default' }],
    actions: ['a', 'b', 'c', 'drag'].map(id => ({ id, category: id === 'drag' ? 'trigger' : 'idle' })),
    defaultAction: 'a', defaultLoop: ['a', 'b', 'c'], canvas: { width: 480, height: 525, anchorY: 470 } };
  const cfg = loadConfig('[pet]\ncharacter=ew\n[char:ew]\nloop=a\naction_order=a,b,c,drag\norder_synced_at=1000\n', []);
  const cs = getActiveCharState(cfg, spec);
  assert.deepStrictEqual(cs.loop, ['a'], '重排后 loop 不补回'); n++;
  // 无 action_order 同样不全量补
  const cfg2 = loadConfig('[pet]\ncharacter=ew\n[char:ew]\nloop=a\n', []);
  assert.deepStrictEqual(getActiveCharState(cfg2, spec).loop, ['a']); n++;
  // 真新动作（order 里没有）仍自动加入
  const spec2 = { ...spec, orderUpdatedAt: 500, actions: [...spec.actions, { id: 'new1', category: 'idle' }] };
  const cfg3 = loadConfig('[pet]\ncharacter=ew\n[char:ew]\nloop=a\naction_order=a,b,c,drag\norder_synced_at=1000\n', []);
  ok(getActiveCharState(cfg3, spec2).loop.includes('new1'), '新动作自动入 loop');
}
// blink 无 mode 保眼框 + default 一致
{
  const spec = normalizeManifest({ id: 'x', defaultAction: 'a', bindings: { default: 'b' },
    variants: [{ id: 'default' }],
    actions: [
      { id: 'a', frames: [{ file: 'a.png' }], blink: { eyeFixed: [[1, 2, 3, 4]], gap: [2, 6] } },
      { id: 'b', frames: [{ file: 'b.png' }] }] });
  assert.deepStrictEqual(spec.actions[0].blink.eyeFixed, [[1, 2, 3, 4]]); n++;
  ok(spec.actions[0].blink.mode, 'blink 补 mode');
  assert.strictEqual(spec.bindings.default, spec.defaultAction); n++;
}
// action_edit 清空 ov + s/frameDur 钳制
{
  const act = { id: 'hug', frames: [{ file: 'h.png', ax: 214, ay: 470, s: 1 }],
    blink: { mode: 'auto' }, skinOverrides: { default: { ax: 228, ay: 407, s: 1.07, userEdited: true } } };
  const eff = effectiveActionEditFields(act, 'default');
  const cleared = buildActionEditSave({ existingAct: act, rawAction: act, variant: 'default',
    edits: { id: 'hug', label: 'hug', category: 'idle', playback: 'loop', frameDur: 999,
      ax: null, ay: null, s: null, frameSources: ['h.png'], closedSource: '', projectileSource: '' } });
  ok(!('ax' in cleared.skinOverrides.default) && !('s' in cleared.skinOverrides.default), '清空 ov 生效');
  assert.strictEqual(cleared.frameDur, 5); n++;
  const clamped = buildActionEditSave({ existingAct: act, rawAction: act, variant: 'default',
    edits: { id: 'hug', label: 'hug', category: 'idle', playback: 'loop', frameDur: 0.24,
      ax: eff.ax, ay: eff.ay, s: 999, frameSources: ['h.png'], closedSource: '', projectileSource: '' } });
  assert.strictEqual(clamped.skinOverrides.default.s, 20); n++;
}
// 静态守卫
const read = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const main = read('src/js/pet/main.js');
ok(main.includes('PER_INST') && main.includes('engine.setLoop(cs.loop'), '额外只全局同步');
ok(main.includes("if (IS_MAIN) bridge.emit('pet-size'"), '额外只滚轮不污染面板');
ok(main.includes('errIds') && main.includes('p.deleted === cid'), '注册表暂时缺失不删存档');
ok(main.includes('S.panelOpen = true'), '桌面 panelOpen 置位');
ok(main.includes('onPointerCancel'), 'pointercancel 走 abort');
ok(main.includes('interactResetForReload()'), '重载清互动状态');
ok(main.includes("!S.dragging && !S.phys && !S.remind) {\n        S.hoverPreview = null"), 'preview 守卫');
ok(main.includes('slice(0, 7)'), 'ring 上限统一');
const inter = read('src/js/pet/interact.js');
ok(inter.includes('returnTo.until = Math.max(returnTo.until, anger.cryUntil'), '哭续戳延恢复');
ok(inter.includes('gesture.petting || gesture.pressed'), '按住摸头/按压延恢复');
ok(inter.includes('anger.count = 0; anger.cryUntil = 0'), '升级关闭不计数');
const phys = read('src/js/pet/physics.js');
ok(phys.includes('export function onPointerCancel'), 'onPointerCancel 存在');
ok(phys.includes('interactCancel();\n  cancelHold();\n  S.dragGrab = null'), 'relayout 清手势');
const hist = read('src/js/calibrator/history.js');
ok(hist.includes('rawLoop.length ? rawLoop'), '校准器保留 defaultLoop');
ok(hist.includes('...rawAct,'), '校准器保留动作未知字段');
const pa = read('src/js/panel/page_actions.js');
ok(pa.includes('动作 ID 已存在'), '新动作重名拦截');
ok(pa.includes("sel === '#g-frame-speed') el.addEventListener('input'"), '帧倍速输入即保存');
console.log(`smoke v2 ok ${n}`);
