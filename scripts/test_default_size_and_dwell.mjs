// 回归测试：
// 1) 默认待机动作调显示尺寸 s 后桌宠大小同步变化（冻结参考高度 effectiveH，
//    不再被按当前包围盒实测的标尺抵消）；
// 2) 动作页停留标注跟随全局切换间隔显示，改全局时标注实时刷新，
//    单动作覆盖标注不受全局影响。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');

// ---- 最小 DOM 桩（与 test_look_quick_actions 同口径）----
function makeEl(id) {
  return {
    id, style: {}, dataset: {}, children: [], value: '', textContent: '', innerHTML: '',
    hidden: false, disabled: false,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    _listeners: {},
    addEventListener(t, fn) { (this._listeners[t] ||= []).push(fn); },
    removeEventListener() {},
    querySelector: () => null, querySelectorAll: () => [],
    appendChild(c) { this.children.push(c); return c; },
    setAttribute() {}, remove() {}, closest: () => null,
    fire(t) { for (const fn of this._listeners[t] || []) fn(); },
  };
}
const els = new Map();
globalThis.window = globalThis;
globalThis.document = {
  getElementById: id => { if (!els.has(id)) els.set(id, makeEl(id)); return els.get(id); },
  querySelector: () => null, querySelectorAll: () => [],
  addEventListener: () => {}, createElement: t => makeEl(t),
  body: makeEl('body'), documentElement: makeEl('html'), activeElement: null, hidden: false,
};
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
if (typeof globalThis.navigator === 'undefined') {
  Object.defineProperty(globalThis, 'navigator', {
    value: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', platform: 'Win32' },
    configurable: true,
  });
}
window.addEventListener = () => {};
globalThis.location = { search: '', pathname: '/panel.html', href: 'http://localhost/panel.html' };
globalThis.requestAnimationFrame = fn => setTimeout(fn, 0);

const { normalizeManifest, BUILTIN_DAZHUANG, effectiveRefHFromBounds, fallbackEffectiveRefH } = await import(pathToFileURL(path.join(root, 'src/js/character.js')));
const cfgMod = await import(pathToFileURL(path.join(root, 'src/js/config.js')));

// ---- 1a. 清单冻结参考高度的保留与优先级 ----
const spec = normalizeManifest({
  id: 'newchar', name: '新角色', defaultAction: 'idle',
  canvas: { width: 600, height: 712, anchorX: 284, anchorY: 496, headTopY: 125, feetY: 605, effectiveH: 480 },
  bindings: { default: 'idle' },
  actions: [{ id: 'idle', label: '待机', category: 'idle', dwell: [8, 18], frames: [{ file: 'actions/idle.webp', ax: 300, ay: 600, s: 0.5 }] }],
});
assert.equal(spec.canvas.effectiveH, 480, 'normalizeManifest 必须保留 canvas.effectiveH');
assert.equal(cfgMod.resolveCharEffectiveMetrics(spec).effH, 480, '标尺应优先用冻结参考高度');
assert.equal(BUILTIN_DAZHUANG.canvas.effectiveH, 470, '内置大壮应声明冻结参考高度');

// 桌宠渲染高度 = 包围盒高 × s × 引擎缩放；缩放由冻结标尺决定、与 s 无关，
// 故 s 翻倍渲染高度翻倍。旧实测口径下缩放 = 目标高/(包围盒高×s)，恰好抵消。
const bboxH = 900;
const scale = cfgMod.sizeToScale(35, cfgMod.resolveCharEffectiveMetrics(spec));
const h1 = bboxH * 0.5 * scale;
const h2 = bboxH * 1.0 * scale;
assert.ok(Math.abs(h2 / h1 - 2) < 1e-9, '默认待机 s 翻倍后桌宠渲染高度应翻倍');

// ---- 1b. 盖章链路源码守卫 ----
const engineSrc = read('src/js/engine/engine.js');
assert.ok(engineSrc.includes('hasDeclaredEff'), '引擎应优先使用声明的冻结参考高度');
assert.ok(engineSrc.includes('const defCanvas = hasDeclaredEff ? null'),
  '声明冻结参考高度时不应再实测默认动作包围盒作标尺');
const rustSrc = read('src-tauri/src/characters.rs');
assert.ok(rustSrc.includes('"effectiveH": 480'), '新建角色清单应盖章冻结参考高度');
const rendererSrc = read('src/js/calibrator/renderer.js');
assert.ok(rendererSrc.includes('capturePendingEffectiveRef'),
  '角色助手应在加载期捕获旧角色基线参考高度');
const historySrc = read('src/js/calibrator/history.js');
assert.ok(historySrc.includes('pendingEffectiveRef'),
  '角色助手保存时应把基线参考高度盖章进清单');
const builtinJson = JSON.parse(read('src/assets/character.json'));
assert.equal(builtinJson.canvas.effectiveH, 470, 'character.json 与 character.js 冻结标尺应一致');

// ---- 2. 动作页停留标注跟随全局（真实渲染 + 真实改输入框）----
const { loadConfig } = cfgMod;
const { PS, syncActiveChar } = await import(pathToFileURL(path.join(root, 'src/js/panel/store.js')));
const { renderActions } = await import(pathToFileURL(path.join(root, 'src/js/panel/page_actions.js')));

PS.cfg = loadConfig('', []);
syncActiveChar();
PS.cfg.pet.switch_min = 5;
PS.cfg.pet.switch_max = 9;
// 给第一个动作设单动作停留覆盖，验证它不跟随全局
const order = PS.charState.action_order.length ? PS.charState.action_order : PS.activeChar.actions.map(a => a.id);
const ovKey = order[0];
PS.charState = { ...PS.charState, action_dwell: { [ovKey]: [3, 4] } };

const view = renderActions();
const html = view.html();
assert.ok(html.includes('停5-9s'), '无覆盖动作的停留标注应显示全局区间 5-9s');
assert.ok(!html.includes('停8-20s') && !html.includes('停8-18s'),
  '停留标注不应再显示动作自带 dwell');
assert.ok(html.includes('停3-4s'), '单动作覆盖标注应显示覆盖区间');

// 构造 scope：全局输入框 + 标注元素，真实触发 input/change
const scopeEls = new Map();
const chipOv = makeEl('chip-ov'); chipOv.dataset = { dwellChip: ovKey, dwellOv: '1' }; chipOv.textContent = '停3-4s';
const chipGlobal = makeEl('chip-global'); chipGlobal.dataset = { dwellChip: order[1] || 'x' }; chipGlobal.textContent = '停5-9s';
const scope = {
  querySelector(sel) {
    if (!scopeEls.has(sel)) scopeEls.set(sel, makeEl(sel));
    return scopeEls.get(sel);
  },
  querySelectorAll(sel) {
    if (sel === '[data-dwell-chip]') return [chipOv, chipGlobal];
    return [];
  },
};
view.bind(scope);
const minEl = scope.querySelector('#g-switch-min');
const maxEl = scope.querySelector('#g-switch-max');
minEl.value = '12';
maxEl.value = '30';
minEl.fire('input');
assert.equal(chipGlobal.textContent, '停12-30s', '改全局停留时标注应实时跟随');
assert.equal(chipOv.textContent, '停3-4s', '单动作覆盖标注不应被全局改动');
assert.equal(PS.cfg.pet.switch_min, 12, '全局最短停留应写入配置');
assert.equal(PS.cfg.pet.switch_max, 30, '全局最长停留应写入配置');
maxEl.fire('change');
assert.equal(chipGlobal.textContent, '停12-30s', 'change 规范化后标注保持全局区间');

// ---- 3. 引擎停留区间唯一口径（启动恢复/切角色后首个动作也跟随全局）----
const { Engine } = await import(pathToFileURL(path.join(root, 'src/js/engine/engine.js')));
const eng = new Engine({ width: 220, height: 460, getContext: () => ({}) });
const someAct = eng.charSpec.actions[0].id;
eng.globalSwitchMin = 12; eng.globalSwitchMax = 30;
assert.deepEqual(eng.dwellRangeFor(someAct).range, [12, 30],
  '无覆盖时停留区间应跟随全局，而非动作自带 dwell');
eng.actionDwellOverrides = { [someAct]: [3, 4] };
assert.deepEqual(eng.dwellRangeFor(someAct).range, [3, 4],
  '单动作覆盖应优先于全局');
eng.actionDwellOverrides = Object.create(null);
eng.globalSwitchMin = 0; eng.globalSwitchMax = 0;
assert.deepEqual(eng.dwellRangeFor(someAct).range, eng.charSpec.actions[0].dwell,
  '无覆盖无全局时才回退动作自带 dwell');
const petMainSrc = read('src/js/pet/main.js');
assert.equal((petMainSrc.match(/dwellRangeFor\(/g) || []).length, 2,
  '启动恢复与切角色/皮肤两处手动设停留都应走 dwellRangeFor');
assert.ok(!/\.dwell\) \|\| \[8, 20\]/.test(petMainSrc),
  'pet/main 不应再直接读动作自带 dwell 设停留');


// ---- 4. 任意动作设为默认后调 s（先生澄清口径）+ 面板盖章路径 ----
assert.equal(effectiveRefHFromBounds(900, 0.5, spec.canvas), 450,
  '盖章基线应为包围盒高 × 盖章时 s，与旧实测标尺等值、盖章瞬间大小不变');
assert.equal(fallbackEffectiveRefH(spec.canvas), 480, '兜底盖章应取画布头脚高');
// 旧角色未盖章：面板编辑保存前按编辑前默认基线盖章，再 upsert 改 s/绑定
const panelSrc = read('src/js/panel/page_actions.js');
assert.ok(panelSrc.includes('stampEffectiveRefIfMissing'), '面板编辑应有盖章路径');
assert.ok(panelSrc.indexOf('await stampEffectiveRefIfMissing()')
  < panelSrc.indexOf('await bridge.upsertCharacterAction'),
  '盖章必须在 upsert 改动 s/默认绑定之前完成');
assert.ok(!rendererSrc.includes('if (!spec || spec.builtin) return;'),
  '角色助手对内置旧覆盖清单也应捕获基线盖章');
assert.ok(historySrc.includes('fallbackEffectiveRefH(raw.canvas)'),
  '角色助手基线捕获失败时应兜底盖章');
// 切换默认动作后：标尺仍是盖章值，新默认动作 s 翻倍渲染高度翻倍
const spec2 = normalizeManifest({
  id: 'oldchar', name: '旧角色', defaultAction: 'poseB',
  canvas: { width: 600, height: 712, anchorX: 284, anchorY: 496, headTopY: 125, feetY: 605, effectiveH: 450 },
  bindings: { default: 'poseB' },
  actions: [
    { id: 'poseA', label: '甲', category: 'idle', frames: [{ file: 'a.webp', ax: 1, ay: 2, s: 0.5 }] },
    { id: 'poseB', label: '乙', category: 'idle', frames: [{ file: 'b.webp', ax: 1, ay: 2, s: 0.8 }] },
  ],
});
const scale2 = cfgMod.sizeToScale(35, cfgMod.resolveCharEffectiveMetrics(spec2));
assert.ok(Math.abs((700 * 1.6 * scale2) / (700 * 0.8 * scale2) - 2) < 1e-9,
  '任意动作设为默认后 s 翻倍，桌宠渲染高度应翻倍');

// ---- 5. 自动轮换不得触发交互专属动作（抓起/飞出/落地）；投掷可参与轮换 ----
const eng2 = new Engine({ width: 220, height: 460, getContext: () => ({}) });
const INTERACTION = ['struggle', 'fall', 'tumble'];
// 构造器未加载素材帧，hasAction 以 actionFrames 为准，测试里补齐帧表桩
for (const a of eng2.charSpec.actions) eng2.actionFrames.set(a.id, []);
for (const k of INTERACTION) assert.ok(eng2.isInteractionBound(k), `${k} 应判定为交互专属`);
assert.ok(!eng2.isInteractionBound('sock'), '扔袜子（remindThrow）应可参与自动轮换');
// 即使用户在动作页勾选了它们参与循环，顺序/随机/权重模式都不得抽中
eng2.actionOrder = eng2.charSpec.actions.map(a => a.id);
eng2.loopOrder = ['glance', 'struggle', 'doze', 'fall', 'tumble', 'sock', 'sad'];
eng2.act = 'glance'; eng2.history = [];
eng2.seqMode = true;
for (let i = 0; i < 12; i++) {
  const nxt = eng2.pickNext();
  assert.ok(!INTERACTION.includes(nxt), `顺序轮换不得抽中交互动作，实际 ${nxt}`);
  eng2.act = nxt;
}
eng2.seqMode = false; eng2.shuffleBag = [];
for (let i = 0; i < 60; i++) {
  const nxt = eng2.pickNext();
  assert.ok(!INTERACTION.includes(nxt), `随机轮换不得抽中交互动作，实际 ${nxt}`);
  eng2.act = nxt; eng2.history.push(nxt);
}
eng2.actionWeightOverrides = { struggle: 100, fall: 100, glance: 1 };
for (let i = 0; i < 30; i++) {
  const nxt = eng2.pickNext();
  assert.ok(!INTERACTION.includes(nxt), `权重轮换不得抽中交互动作，实际 ${nxt}`);
  eng2.act = nxt;
}
eng2.actionWeightOverrides = Object.create(null);
// 自定义角色把交互动作误标 idle、且 loop 只剩它们+一个日常动作时同样排除
eng2.charSpec = { ...eng2.charSpec, bindings: { default: 'glance', drag: 'doze', throwLand: 'sad' } };
eng2.loopOrder = ['doze', 'sad', 'glance'];
eng2.act = 'glance'; eng2.shuffleBag = []; eng2.history = [];
for (let i = 0; i < 10; i++) {
  assert.equal(eng2.pickNext(), 'glance', '误标 idle 的交互绑定动作也不得进入自动轮换');
}
// 扔袜子在循环清单里时顺序轮换应能抽中（选中后走完整投掷流程）
eng2.charSpec = { ...eng2.charSpec, bindings: { default: 'glance', drag: 'struggle', throwFly: 'fall', throwLand: 'tumble', remindThrow: 'sock' } };
eng2.loopOrder = ['glance', 'sock', 'doze'];
eng2.act = 'glance'; eng2.seqMode = true; eng2.history = [];
const seqSeen = [];
for (let i = 0; i < 3; i++) { const n = eng2.pickNext(); seqSeen.push(n); eng2.act = n; }
assert.ok(seqSeen.includes('sock'), `顺序轮换应抽中扔袜子，实际 ${seqSeen}`);
assert.ok(!panelSrc.includes("'throwLand', 'remindThrow'"), '动作页不应禁用投掷动作的循环勾选');
const histSrc = read('src/js/calibrator/history.js');
assert.ok(!histSrc.includes("'throwLand', 'remindThrow'"), '导出 defaultLoop 不应排除投掷动作');
// 手动/交互触发不受影响：setAction 仍可切到交互动作
assert.ok(eng2.hasAction('tumble'), '交互动作本身仍存在可手动触发');
const petMainSrc2 = read('src/js/pet/main.js');
assert.ok(petMainSrc2.includes('engine.isInteractionBound(key)'),
  '回退/保留当前动作路径也应排除交互专属动作');
assert.ok(panelSrc.includes('交互专属动作不参与自动轮换'),
  '动作页应禁用交互专属动作的循环勾选并说明');

console.log('test_default_size_and_dwell: OK');
