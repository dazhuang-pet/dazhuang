// 冒烟深测：角色助手五页签（锚点/抓点/眼睛/微动/特效）事件序列模拟 + 静态断言
// 用最小 DOM 桩驱动真实 main/geometry/history/io/renderer 代码路径（非复制逻辑）：
// 页签切换与键盘/aria、锚点抓点拖拽坐标变换、眼睛框与头部判定联动、
// 微动/特效选区增删改与参数钳制、撤销重做、character.json 往返（含旧包/未知 mode）、
// 预览生效、换动作/换角色/换皮肤不串、冒爱心/点击出汗触发、窄窗口 CSS。
// 不能模拟的真机项（真实指针/触摸、WebView 渲染、安卓）不在此宣称，见交付报告清单。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
let N = 0;
const ok = (v, m) => { N++; assert.ok(v, m); };
const eq = (a, b, m) => { N++; assert.equal(a, b, m); };
const deep = (a, b, m) => { N++; assert.deepEqual(a, b, m); };
const near = (a, b, eps, m) => { N++; assert.ok(Math.abs(a - b) <= eps, `${m}: ${a} vs ${b}`); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------------- 最小 DOM 桩（select 值语义与浏览器一致：无此选项则 value='') ----------------
const ctxCalls = new Map();
const ctxStub = new Proxy({ canvas: { width: 800, height: 800 } }, {
  get: (t, p) => {
    if (p === 'measureText') return () => ({ width: 10 });
    if (p === 'createLinearGradient' || p === 'createRadialGradient') return () => ({ addColorStop() {} });
    if (p === 'getImageData') return (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(4, w * h * 4)), width: w, height: h });
    if (p in t) return t[p];
    return (...a) => { ctxCalls.set(p, (ctxCalls.get(p) || 0) + 1); };
  },
  set: () => true,
});
class El {
  constructor(tag = 'div', id = '') {
    this.tagName = tag.toUpperCase(); this.id = id; this.style = {}; this.dataset = {};
    this.children = []; this._value = ''; this.textContent = ''; this._innerHTML = '';
    this.hidden = false; this.disabled = false; this.checked = false;
    this.width = 800; this.height = 800; this.clientWidth = 800; this.clientHeight = 800;
    this._listeners = {}; this._classes = new Set(); this.attrs = {}; this.options = [];
    this.parentElement = {
      style: {}, addEventListener() {}, setAttribute() {}, closest: () => null,
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      querySelector: () => null, querySelectorAll: () => [],
    };
    this.classList = {
      add: (...c) => c.forEach(x => this._classes.add(x)),
      remove: (...c) => c.forEach(x => this._classes.delete(x)),
      toggle: (c, f) => {
        if (f === undefined) f = !this._classes.has(c);
        if (f) this._classes.add(c); else this._classes.delete(c);
        return f;
      },
      contains: c => this._classes.has(c),
    };
  }
  set innerHTML(v) { this._innerHTML = v; if (v === '') { this.children = []; if (this.tagName === 'SELECT' && this.id !== 'microMode' && this.id !== 'eyeGroupSelect') this.options = []; } }
  get innerHTML() { return this._innerHTML; }
  set className(v) { this._classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
  get className() { return [...this._classes].join(' '); }
  set value(v) {
    v = String(v);
    this._value = (this.options.length && !this.options.some(o => o.value === v)) ? '' : v;
  }
  get value() { return this._value; }
  addEventListener(t, fn) { (this._listeners[t] ||= []).push(fn); }
  removeEventListener() {}
  querySelector(sel) { if (sel === 'img') { if (!this._img) this._img = new El('img'); return this._img; } return null; }
  querySelectorAll(sel) {
    if (sel === '.pose-item') return this.children.filter(c => c._classes.has('pose-item'));
    return [];
  }
  appendChild(c) { this.children.push(c); if (c.tagName === 'OPTION') this.options.push(c); return c; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  remove() {} closest() { return null; } getContext() { return ctxStub; }
  getBoundingClientRect() { return { top: 0, height: 800, left: 0, width: 800, bottom: 800, right: 800 }; }
  setPointerCapture() {}
  focus() { globalThis.document.activeElement = this; }
  click() { if (this.onclick) this.onclick({}); this.fire('click', {}); }
  fire(t, ev = {}) {
    ev.target ??= this; ev.preventDefault ??= () => {};
    for (const fn of this._listeners[t] || []) fn(ev);
  }
}
const els = new Map();
const winListeners = {}, docListeners = {};
globalThis.window = globalThis;
globalThis.document = {
  getElementById: id => {
    if (!els.has(id)) {
      const isSel = ['microMode', 'eyeGroupSelect', 'frameSelect', 'charSelect', 'varSelect', 'fxTrigger'].includes(id);
      els.set(id, new El(isSel ? 'select' : 'div', id));
    }
    return els.get(id);
  },
  querySelector: () => null,
  querySelectorAll: sel => (sel === '.pose-item' && els.has('poseList'))
    ? els.get('poseList').children.filter(c => c._classes.has('pose-item')) : [],
  addEventListener: (t, fn) => { (docListeners[t] ||= []).push(fn); },
  createElement: t => new El(t),
  body: new El('body'), documentElement: new El('html'), activeElement: null, hidden: false,
};
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
if (typeof globalThis.navigator === 'undefined') {
  Object.defineProperty(globalThis, 'navigator', {
    value: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', platform: 'Win32' },
    configurable: true,
  });
}
window.addEventListener = (t, fn) => { (winListeners[t] ||= []).push(fn); };
globalThis.location = { search: '', pathname: '/calibrator.html', href: 'http://localhost/calibrator.html' };
globalThis.requestAnimationFrame = fn => setTimeout(fn, 0);
globalThis.Image = class { set src(_v) { setTimeout(() => this.onerror && this.onerror(new Error('stub')), 0); } };
globalThis.fetch = () => Promise.reject(new Error('stub fetch'));
globalThis.ImageData = class { constructor(data, w, h) { this.data = data; this.width = w; this.height = h; } };

const $ = id => document.getElementById(id);
for (const v of ['sway', 'nod', 'rotate', 'breath', 'scratch', 'zzz', 'dizzy', 'typingBubbles', 'notes', 'dust', 'board', 'hearts', 'sweat', 'vein', 'blush', 'tears', 'steam', 'snow', 'leaves', 'sakura', 'sparkle', 'breathBubble', 'halo', 'ripple', 'landRing', 'ghost', 'exclaim', 'question']) {
  const o = new El('option'); o.value = v; $('microMode').appendChild(o);
}
$('microMode')._value = 'sway';
for (const v of ['always', 'pet', 'poke', 'press', 'warn', 'cry', 'body', 'click', 'land', 'drag', 'remind', 'doze', 'music', 'typing']) {
  const o = new El('option'); o.value = v; $('fxTrigger').appendChild(o);
}
$('fxTrigger')._value = 'always';
for (const v of ['0', '1', '2', '3']) { const o = new El('option'); o.value = v; $('eyeGroupSelect').appendChild(o); }
$('eyeGroupSelect')._value = '0';
for (const id of ['modeAnchor', 'modeGrab', 'modeEyes', 'modeMicro', 'modeFx']) $(id).setAttribute('role', 'tab');

const fireWindow = (t, ev = {}) => {
  ev.preventDefault ??= () => {};
  for (const fn of winListeners[t] || []) fn(ev);
};

// ---------------- 载入真实模块（main.js boot 会跑，桩下应静默降级） ----------------
const main = await import(pathToFileURL(path.join(root, 'src/js/calibrator/main.js')));
await sleep(250);
const { CS, rawSourceBackup, mediaCache, editedAssets, pendingRawBlobs, frameMatteMap, assetKey, effectiveFrameParams, effectiveGrabPoint } =
  await import(pathToFileURL(path.join(root, 'src/js/calibrator/state.js')));
const geo = await import(pathToFileURL(path.join(root, 'src/js/calibrator/geometry.js')));
const hist = await import(pathToFileURL(path.join(root, 'src/js/calibrator/history.js')));
const rend = await import(pathToFileURL(path.join(root, 'src/js/calibrator/renderer.js')));
const actUi = await import(pathToFileURL(path.join(root, 'src/js/calibrator/actions_ui.js')));
const io = await import(pathToFileURL(path.join(root, 'src/js/calibrator/io.js')));
const { normalizeManifest } = await import(pathToFileURL(path.join(root, 'src/js/character.js')));
const fx = await import(pathToFileURL(path.join(root, 'src/js/shared/micro_fx.js')));
const mmShared = await import(pathToFileURL(path.join(root, 'src/js/shared/micro_motion.js')));
const interact = await import(pathToFileURL(path.join(root, 'src/js/shared/interact_logic.js')));
const { projectFramePoint } = await import(pathToFileURL(path.join(root, 'src/js/shared/frame_layout.js')));

const MF = { w: 400, h: 500 };
function manifest(id = 'smoke') {
  return {
    id, name: '冒烟角色', version: '1.0.0', defaultScale: 0.35, defaultAction: 'a',
    canvas: { width: 600, height: 712, anchorX: 284, anchorY: 496, headTopY: 125, feetY: 605, effectiveH: 480 },
    variants: [{ id: 'default', name: '默认', dir: '' }, { id: 'alt', name: '备选', dir: 'alt/' }],
    bindings: { default: 'a', drag: 'a' },
    actions: [
      {
        id: 'a', label: '甲', category: 'idle', playback: 'loop', frameDur: 0.24, dwell: [8, 18],
        frames: [{ file: 'actions/a.webp', ax: 200, ay: 400, s: 0.8, rot: 30, flipX: true }],
        grabPoint: { x: 200, y: 60 },
        blink: { mode: 'auto', eyeFixed: [[150, 100, 180, 120], [220, 100, 250, 120]] },
        effects: {
          microMotion: {
            enabled: true, mode: 'sway', amp: 6, period: 3, angle: 0, box: [0.1, 0.6, 0.9, 0.95],
            regions: [
              { enabled: true, mode: 'sway', amp: 6, period: 3, angle: 0, box: [0.1, 0.6, 0.9, 0.95] },
              { enabled: true, mode: 'hearts', alwaysOn: false, amp: 6, period: 2, angle: 0, box: [0.3, 0.05, 0.7, 0.3] },
            ],
          },
        },
      },
      {
        id: 'b', label: '乙', category: 'idle', playback: 'loop', frameDur: 0.24, dwell: [8, 18],
        frames: [{ file: 'actions/b.webp', ax: 180, ay: 380, s: 1 }],
        grabPoint: null,
        blink: { mode: 'off' },
        // 旧包：只有单框微动选区（无 regions）
        effects: { microMotion: { enabled: true, mode: 'nod', amp: 5, period: 2.5, angle: 0, box: [0.2, 0.1, 0.8, 0.4] } },
      },
    ],
  };
}
async function loadSpec(m = manifest()) {
  rawSourceBackup.clear(); mediaCache.clear(); editedAssets.clear();
  pendingRawBlobs.clear(); frameMatteMap.clear();
  CS.autoSaveEnabled = false;
  rend.loadCharacterSpec({ id: m.id, raw: m, installed: false, builtin: false }, null, m.id);
  await sleep(320);
  // loadCharacterSpec 会清编辑缓存，媒体桩须在载入后播种
  for (const vid of ['default', 'alt']) {
    for (const f of ['actions/a.webp', 'actions/b.webp']) {
      rawSourceBackup.set(assetKey(vid, f), {
        frames: [{ source: { width: MF.w, height: MF.h, naturalWidth: MF.w, naturalHeight: MF.h }, w: MF.w, h: MF.h, dur: 0.24 }],
        origRel: f, diskRelPath: f,
      });
    }
  }
  CS.autoSaveEnabled = false;
  CS.zoom = 1;
  hist.flushPendingDirtyWork();
  hist.resetHistory();
  await rend.drawEditor();
}
const act = id => CS.curSpec.actionMap.get(id || CS.curActId);
const regs = (id) => geo.microRegionsOf(geo.effectiveMicroMotionCfg(act(id), 0));
const eyes = (id) => geo.effectiveEyeFixedList(act(id), 0);
// 按画布轴对齐拖框（旋转/镜像视图下用户实际拖法）：中心图像坐标 + 画布宽高
async function dragCreate(cx, cy, cw, ch) {
  await rend.drawEditor();
  const [ccx, ccy] = rend.imgToCanvasPt(cx, cy);
  const [x0, y0] = rend.canvasToImgPt(ccx - cw / 2, ccy - ch / 2);
  const [x1, y1] = rend.canvasToImgPt(ccx + cw / 2, ccy + ch / 2);
  CS.draggingPt = true;
  await main.applyPointClick(x0, y0, true);
  await main.applyPointClick(x1, y1, false);
  await main.handleGlobalPointerUp({ pointerId: 1 });
  await sleep(20);
}

// ================= 1. 五页签切换 / 键盘 / aria / 窄窗口 CSS =================
await loadSpec();
eq(CS.curActId, 'a', '载入默认动作');
const tabSeq = [['modeAnchor', 'anchor'], ['modeGrab', 'grab'], ['modeEyes', 'eyes'], ['modeMicro', 'micro'], ['modeFx', 'fx']];
for (const [id, mode] of tabSeq) {
  $(id).click(); await sleep(20);
  eq(CS.editMode, mode, `点页签切到 ${mode}`);
  eq($(id).getAttribute('aria-selected'), 'true', `${id} aria-selected`);
  ok($(id).classList.contains('active'), `${id} active 类`);
  for (const [oid] of tabSeq) if (oid !== id) eq($(oid).getAttribute('aria-selected'), 'false', `${oid} 未选中 aria`);
}
// 微动页签下拉只露前四项，特效页签只露其余
$('modeMicro').click(); await sleep(20);
deep($('microMode').options.filter(o => !o.hidden).map(o => o.value),
  ['sway', 'nod', 'rotate', 'breath'], '微动下拉只露左右摆/上下点头/旋转/呼吸');
$('modeFx').click(); await sleep(20);
deep($('microMode').options.filter(o => !o.hidden).map(o => o.value),
  ['scratch', 'zzz', 'dizzy', 'typingBubbles', 'notes', 'dust', 'board', 'hearts', 'sweat',
    'vein', 'blush', 'tears', 'steam', 'snow', 'leaves', 'sakura', 'sparkle', 'breathBubble',
    'halo', 'ripple', 'landRing', 'ghost', 'exclaim', 'question'],
  '特效下拉含旧九项+新十五项');
// 左右方向键切页签并移焦，且不得冒泡挪锚点（回归）
const axBeforeKeys = effectiveFrameParams(act(), 0).ax;
$('modeFx').focus();
$('modeFx').fire('keydown', { key: 'ArrowRight' });
fireWindow('keydown', { key: 'ArrowRight' }); await sleep(20);
eq(CS.editMode, 'anchor', '特效页签 ArrowRight 回绕到锚点');
eq(document.activeElement, $('modeAnchor'), '方向键后焦点跟随页签');
eq(effectiveFrameParams(act(), 0).ax, axBeforeKeys, '页签方向键不得挪锚点');
$('modeAnchor').fire('keydown', { key: 'ArrowLeft' });
fireWindow('keydown', { key: 'ArrowLeft' }); await sleep(20);
eq(CS.editMode, 'fx', '锚点页签 ArrowLeft 回绕到特效');
eq(effectiveFrameParams(act(), 0).ax, axBeforeKeys, 'ArrowLeft 同样不挪锚点');
// 静态：tablist/aria/原生 button 可 Tab 聚焦（无 tabindex=-1）、窄窗口不溢出靠横向滚动+nowrap
const html = read('src/calibrator.html');
ok(/class="tb-group mode-tabs" role="tablist" aria-label="编辑模式"/.test(html), '五页签 tablist+aria-label');
for (const [id] of tabSeq) {
  const m = html.match(new RegExp(`<button id="${id}"[^>]*>`));
  ok(m && /role="tab"/.test(m[0]) && /aria-selected=/.test(m[0]) && !/tabindex="-1"/.test(m[0]),
    `${id} role=tab 且可键盘 Tab 聚焦`);
}
ok(/#editorSubbar \.subbar-row \{[^}]*flex-wrap: nowrap;[^}]*overflow-x: auto;/.test(html),
  '窄窗口工具栏横向滚动不撑破页面');
ok(/\.mode-tabs\{flex-wrap:nowrap;min-width:0\}\.mode-tabs button\{flex:1 1 auto;min-width:0/.test(html),
  '五页签 nowrap+min-width:0 可收缩');

// ================= 2. 锚点/抓点拖拽坐标变换（rot/flip/缩放逆变换往返） =================
for (const f of [
  { ax: 200, ay: 400, s: 0.8, rot: 30, flipX: true, flipY: false },
  { ax: 200, ay: 400, s: 1.7, rot: -75, flipX: false, flipY: true },
  { ax: 120, ay: 300, s: 0.35, rot: 180, flipX: true, flipY: true },
  { ax: 200, ay: 400, s: 2.5, rot: 0, flipX: false, flipY: false },
]) {
  CS.editorView = rend.computeEditorView(MF, f, 1.3, null);
  for (const [x, y] of [[200, 400], [200, 60], [0, 0], [400, 500], [37, 481]]) {
    const [cx, cy] = rend.imgToCanvasPt(x, y);
    const [bx, by] = rend.canvasToImgPt(cx, cy);
    near(bx, x, 1e-6, `编辑器逆变换往返 x rot=${f.rot} flipX=${f.flipX}`);
    near(by, y, 1e-6, `编辑器逆变换往返 y rot=${f.rot} flipY=${f.flipY}`);
  }
}
await loadSpec();
await actUi.setEditMode('anchor');
await rend.drawEditor();
// 真实指针事件：画布坐标 -> 图像坐标落锚点（rot=30/flipX/s=0.8 下拖到空地 20,480）
{
  const [cx, cy] = rend.imgToCanvasPt(20, 480);
  $('editCanvas').fire('pointerdown', { button: 0, pointerId: 1, clientX: cx, clientY: cy });
  await sleep(30);
  eq(effectiveFrameParams(act(), 0).ax, 20, '锚点拖拽落点 ax（逆变换）');
  eq(effectiveFrameParams(act(), 0).ay, 480, '锚点拖拽落点 ay（逆变换）');
  const [mx, my] = rend.imgToCanvasPt(30, 470);
  $('editCanvas').fire('pointermove', { pointerId: 1, clientX: mx, clientY: my });
  await sleep(30);
  eq(effectiveFrameParams(act(), 0).ax, 30, '锚点拖动中跟随鼠标 ax');
  fireWindow('pointerup', { pointerId: 1 }); await sleep(20);
  eq(CS.draggingPt, false, '松手清拖拽状态');
}
// 抓点拖拽不带动锚点
await actUi.setEditMode('grab');
await main.applyPointClick(20, 60, true); await sleep(40);
deep(effectiveGrabPoint(act()), { x: 20, y: 60 }, '抓点拖到新位置');
eq(effectiveFrameParams(act(), 0).ax, 30, '拖抓点不带动锚点');
// 直接点选：锚点页签点抓点切抓点页签、抓点页签点锚点切回（不误挪）
await actUi.setEditMode('anchor');
await main.applyPointClick(20, 60, true); await sleep(40);
eq(CS.editMode, 'grab', '锚点页签点中抓点自动切抓点');
deep(effectiveGrabPoint(act()), { x: 20, y: 60 }, '点选抓点不挪抓点');
await main.applyPointClick(30, 470, true); await sleep(40);
eq(CS.editMode, 'anchor', '抓点页签点中锚点自动切锚点');
eq(effectiveFrameParams(act(), 0).ax, 30, '点选锚点不挪锚点');
// 方向键微调：未选中选区挪锚点/抓点，Shift ±5
CS.selectedBox = null; document.activeElement = $('editCanvas');
fireWindow('keydown', { key: 'ArrowRight' });
eq(effectiveFrameParams(act(), 0).ax, 31, '方向键锚点 +1');
fireWindow('keydown', { key: 'ArrowDown', shiftKey: true });
eq(effectiveFrameParams(act(), 0).ay, 475, 'Shift+方向键锚点 +5');
await actUi.setEditMode('grab');
fireWindow('keydown', { key: 'ArrowLeft' });
eq(effectiveGrabPoint(act()).x, 19, '抓点页签方向键挪抓点');
// 数值输入 ax/ay 在抓点页签改抓点、锚点页签改锚点
$('inAx').value = '215'; $('inAx').fire('input', {});
eq(effectiveGrabPoint(act()).x, 215, '抓点页签 ax 输入改抓点');
await actUi.setEditMode('anchor');
$('inAy').value = '460'; $('inAy').fire('input', {});
eq(effectiveFrameParams(act(), 0).ay, 460, '锚点页签 ay 输入改锚点');
hist.flushPendingDirtyWork();

// ================= 3. 眼睛框编辑与头部判定联动 =================
await loadSpec();
await actUi.setEditMode('eyes');
eq(eyes().length, 2, '初始双眼框');
// 拖框新建第三只眼（空地），自动进下一眼组
await dragCreate(45, 195, 64, 40);
eq(eyes().length, 3, '眼睛页签拖框新建眼框');
near((eyes()[2][0] + eyes()[2][2]) / 2, 45, 2, '新建眼框中心 x 跟随拖框');
near((eyes()[2][1] + eyes()[2][3]) / 2, 195, 2, '新建眼框中心 y 跟随拖框');
eq(eyes()[2][4], 30, '旋转视图拖框眼框带补偿角度');
eq(eyes()[2][5], 1, '双眼已满组时新眼自动进组 2');
ok(main.deleteSelectedBox(), '删除选中眼框');
eq(eyes().length, 2, '删眼框后剩双眼');
// 移动眼框 -> 头部框跟随移动；预览眨眼缓存失效
const head0 = interact.headBoxFromEyes(eyes(), MF.w, MF.h);
CS.previewBlinkCache = { key: 'sentinel', canvas: {} };
CS.draggingPt = true;
await main.applyPointClick(165, 110, true); // 眼1中心（同时在爱心框内，眼睛页签优先命中眼）
eq(CS.selectedBox && CS.selectedBox.kind, 'eye', '眼睛页签点选优先眼框');
await main.applyPointClick(175, 115, false);
await main.handleGlobalPointerUp({ pointerId: 1 });
deep(eyes()[0].slice(0, 4), [160, 105, 190, 125], '眼框拖动平移');
const head1 = interact.headBoxFromEyes(eyes(), MF.w, MF.h);
near(head1.cx - head0.cx, 5, 0.01, '头部判定中心随眼框移动');
eq(CS.previewBlinkCache.key, '', '眼框编辑失效眨眼预览缓存');
// 选中眼框时方向键挪眼框不挪锚点（回归）
const axE = effectiveFrameParams(act(), 0).ax;
document.activeElement = $('editCanvas');
fireWindow('keydown', { key: 'ArrowRight' });
eq(eyes()[0][0], 161, '选中眼框方向键挪眼框');
eq(effectiveFrameParams(act(), 0).ax, axE, '选中眼框方向键不挪锚点');
hist.flushPendingDirtyWork();
// 眼框旋转角写入/清零
CS.selectedBox = { kind: 'eye', index: 0 };
main.setActiveBoxAngle(45);
eq(eyes()[0][4], 45, '眼框角度写入');
main.setActiveBoxAngle(0);
eq(eyes()[0].length, 4, '眼框角度清零不留冗余字段');
// 侧卧（头在右侧、双眼纵排）与倒立（rot=180 投影）头部判定
const sideHead = interact.headBoxFromEyes([[480, 100, 510, 130], [480, 170, 510, 200]], 640, 400);
ok(interact.pointInBox(sideHead, 530, 150), '侧卧头部在右侧判定内');
ok(!interact.pointInBox(sideHead, 200, 150), '侧卧身体左侧不误判头部');
const lay180 = { iw: 400, ih: 500, ax: 200, ay: 400, s: 1, rot: 180, flipX: false, flipY: false, anchorX: 284, anchorY: 496 };
const [hcx, hcy] = projectFramePoint(lay180, head1.cx, head1.cy);
const [bsx, bsy] = interact.inverseFramePoint(lay180, hcx, hcy);
ok(interact.pointInBox(head1, bsx, bsy), '倒立时头部判定跟随旋转');
ok(hcy > 496, '倒立后头部落在锚点下方');
// 无眼框降级：动作 b 眨眼 off -> 无眼框 -> 头部判定 null（戳按身体处理）
await actUi.selectAction('b', false); await sleep(20);
eq(eyes('b'), null, '无眼框动作 effectiveEyeFixedList 为 null');
eq(interact.headBoxFromEyes(eyes('b'), MF.w, MF.h), null, '无眼框头部判定降级 null');
eq(interact.headBoxFromEyes([['x', 1, 2, 3], null, [1, 2]], MF.w, MF.h), null, '坏眼框全部过滤降级');
await actUi.selectAction('a', false); await sleep(20);
// 清除眼睛恢复自动找眼
$('btnClearEyes').click(); await sleep(40);
deep(eyes(), [], '清除眼睛后眼框为空（不回落复活动作自带眼框）');
eq(interact.headBoxFromEyes(eyes(), MF.w, MF.h), null, '清除眼睛后头部判定降级');

// ================= 4. 微动/特效选区增删改 + 参数钳制 + 常开 =================
await loadSpec();
await actUi.setEditMode('micro');
CS.draggingPt = true;
await main.applyPointClick(200, 390, true); // sway 选区中心
eq(CS.editMode, 'micro', '微动页签点微动选区留在微动');
eq($('microMode').value, 'sway', '选中微动选区下拉同步 sway');
// 微动页签点特效选区自动切特效页签
await main.applyPointClick(200, 87, true); // hearts 选区中心
eq(CS.editMode, 'fx', '点特效选区自动切特效页签');
eq($('modeFx').getAttribute('aria-selected'), 'true', '自动切页签 aria 同步');
eq($('microMode').value, 'hearts', '选中特效选区下拉同步 hearts');
eq($('microOnLabel').textContent, '特效', '特效分组标签');
// 锚点页签直接点特效框：不抢页签，但下拉分组跟随（回归：选项不被 hidden 清空值）
await actUi.setEditMode('anchor');
CS.selectedBox = { kind: 'micro', index: 1 };
geo.syncMicroInputs();
eq(CS.editMode, 'anchor', '锚点页签点选特效不抢页签');
eq($('microMode').value, 'hearts', '锚点页签下拉值跟随特效选区不被清空');
ok(!$('microMode').options.find(o => o.value === 'hearts').hidden, 'hearts 选项可见');
// 新建特效选区：幅度/周期钳制 + 常开写入
await actUi.setEditMode('fx');
$('microMode').value = 'sweat';
$('microAmp').value = '999'; $('microPeriod').value = '999';
$('chkMicroAlwaysOn').checked = true;
CS.selectedBox = null;
await dragCreate(55, 220, 80, 90);
eq(regs().length, 3, '特效页签拖框新建选区');
eq(regs()[2].mode, 'sweat', '新建选区为点击出汗');
eq(regs()[2].amp, 200, '建框幅度钳制上限 200');
eq(regs()[2].period, 30, '建框周期钳制上限 30');
eq(regs()[2].alwaysOn, true, '触发型特效常开写入');
// 新建微动选区时下拉残留特效值不得串组（回归）
await actUi.setEditMode('micro');
$('microMode')._value = 'hearts'; // 模拟残留
$('microAmp').value = '0.1'; $('microPeriod').value = '0.01';
CS.selectedBox = null;
await dragCreate(350, 220, 80, 90);
eq(regs().length, 4, '微动页签拖框新建选区');
eq(regs()[3].mode, 'sway', '微动建框不串特效类型');
eq(regs()[3].amp, 0.5, '建框幅度钳制下限 0.5');
eq(regs()[3].period, 0.3, '建框周期钳制下限 0.3');
// 参数改：幅度/周期钳制、常开仅触发型保留
CS.selectedBox = { kind: 'micro', index: 1 }; geo.syncMicroInputs();
$('microAmp').value = '10000'; $('microPeriod').value = '0.01';
$('chkMicroAlwaysOn').checked = true; $('chkMicroOn').checked = true;
geo.applyMicroInputs('micro');
eq(regs()[1].amp, 200, '改幅度钳制上限');
eq(regs()[1].period, 0.3, '改周期钳制下限');
eq(regs()[1].alwaysOn, true, '冒爱心常开可开');
$('microMode').value = 'zzz'; geo.applyMicroInputs('micro');
eq(regs()[1].mode, 'zzz', '选区类型可改犯困 Zzz');
eq(regs()[1].trigger, 'doze', '改 Zzz 默认犯困时触发'); eq(regs()[1].alwaysOn, false, 'Zzz 非常开');
$('microMode').value = 'hearts'; $('chkMicroAlwaysOn').checked = false; geo.applyMicroInputs('micro');
eq(regs()[1].alwaysOn, false, '冒爱心常开可关');
hist.flushPendingDirtyWork();
// 选区移动/缩放/旋转手柄
{
  const obb = geo.getSelectedBoxOBB(act(), MF, { kind: 'micro', index: 0 });
  const hit = geo.hitTestBoxes(obb.cx + obb.w / 2, obb.cy + obb.h / 2, act(), MF);
  eq(hit && hit.op, 'resize', '选区角点命中缩放手柄');
  eq(hit && hit.handle, 'se', '东南角手柄');
  const rotHit = geo.hitTestBoxes(obb.cx, obb.cy - obb.h / 2 - 22 / rend.editorK(), act(), MF);
  eq(rotHit && rotHit.op, 'rotate', '选区顶部命中旋转手柄');
  geo.writeBoxOBB(act(), MF, { kind: 'micro', index: 0 }, { ...obb, cx: obb.cx + 40, w: obb.w / 2, deg: 30 });
  const after = geo.getSelectedBoxOBB(act(), MF, { kind: 'micro', index: 0 });
  near(after.cx, obb.cx + 40, 1, '选区移动写入');
  near(after.w, obb.w / 2, 1, '选区缩放写入');
  eq(after.deg, 30, '选区旋转写入');
  geo.writeBoxOBB(act(), MF, { kind: 'micro', index: 0 }, obb);
}
// 删除选中特效选区 / 清除只清本组（回归：清除特效不删微动）
CS.selectedBox = { kind: 'micro', index: 2 }; // sweat
ok(main.deleteSelectedBox(), '删除选中特效选区');
eq(regs().length, 3, '删特效选区后数量');
await actUi.setEditMode('fx');
$('btnClearMicro').click(); await sleep(40);
deep(regs().map(r => r.mode), ['sway', 'sway'], '清除特效只清特效、保留微动');
await actUi.setEditMode('micro');
$('btnClearMicro').click(); await sleep(40);
eq(regs().length, 0, '清除微动清掉剩余微动');
// 未知 mode：保留、改参数不清空、坏 box 过滤、幅度周期兜底钳制
deep(geo.microRegionsOf({ regions: [
  { mode: 'bogusFx', amp: -5, period: 999, box: [0, 0, 0.5, 0.5] },
  { mode: 'sway', box: ['x', 0, 1, 1] },
  null, { mode: 'nod' },
] }).map(r => [r.mode, r.amp, r.period]), [['bogusFx', 6, 30]], '未知 mode 保留/坏选区过滤/参数兜底');
await loadSpec();
act().skinOverrides = { default: { microMotion: { enabled: true, regions: [
  { enabled: true, mode: 'bogusFx', amp: 6, period: 3, angle: 0, box: [0.2, 0.2, 0.6, 0.6] },
] } } };
CS.selectedBox = { kind: 'micro', index: 0 };
geo.syncMicroInputs();
eq($('microMode').value, '', '未知 mode 下拉无对应选项值为空');
$('microAmp').value = '9'; $('chkMicroOn').checked = true;
geo.applyMicroInputs('micro');
eq(regs()[0].mode, 'bogusFx', '改参数不清空未知 mode');
eq(regs()[0].amp, 9, '未知 mode 选区幅度可改');
hist.flushPendingDirtyWork();

// ================= 5. 撤销重做 history（多步、换动作不串） =================
await loadSpec();
await actUi.setEditMode('anchor');
await main.applyPointClick(20, 480, true); await sleep(40);
hist.flushPendingDirtyWork();
eq(effectiveFrameParams(act('a'), 0).ax, 20, '历史步1 改锚点');
CS.selectedBox = { kind: 'micro', index: 0 }; geo.syncMicroInputs();
$('microAmp').value = '12'; geo.applyMicroInputs('micro');
hist.flushPendingDirtyWork();
eq(regs('a')[0].amp, 12, '历史步2 改微动幅度');
await actUi.selectAction('b', false); await sleep(20);
await main.applyPointClick(50, 470, true); await sleep(40);
hist.flushPendingDirtyWork();
eq(effectiveFrameParams(act('b'), 0).ax, 50, '历史步3 换动作改锚点');
await hist.performUndo(); await sleep(30);
eq(CS.curActId, 'a', '撤销步3 回到快照动作上下文 a（数据不串）');
eq(effectiveFrameParams(act('b'), 0).ax, 180, '撤销步3 恢复 b 锚点');
eq(regs('a')[0].amp, 12, '撤销步3 不串 a 的微动');
await hist.performUndo(); await sleep(30);
eq(regs('a')[0].amp, 6, '撤销步2 恢复幅度');
eq(effectiveFrameParams(act('a'), 0).ax, 20, '撤销步2 不串锚点');
await hist.performUndo(); await sleep(30);
eq(effectiveFrameParams(act('a'), 0).ax, 200, '撤销步1 恢复锚点');
eq(CS.historyUndo.length, 0, '撤销到底栈空');
await hist.performRedo(); await sleep(30);
eq(effectiveFrameParams(act('a'), 0).ax, 20, '重做步1');
await hist.performRedo(); await sleep(30);
eq(regs('a')[0].amp, 12, '重做步2');
// 撤销后新编辑清重做栈
await hist.performUndo(); await sleep(30);
ok(CS.historyRedo.length > 0, '撤销后有重做栈');
await actUi.selectAction('a', false); await sleep(20);
await actUi.setEditMode('grab');
await main.applyPointClick(20, 60, true); await sleep(40);
hist.flushPendingDirtyWork();
eq(CS.historyRedo.length, 0, '新编辑清重做栈');

// ================= 6. 保存/导出/导入 character.json 往返 =================
await loadSpec();
// 先编辑出 hearts+sweat+常开，验证往返
act().skinOverrides = { default: { microMotion: { enabled: true, mode: 'sway', amp: 6, period: 3, angle: 0, box: [0.1, 0.6, 0.9, 0.95], regions: [
  { enabled: true, mode: 'sway', amp: 6, period: 3, angle: 0, box: [0.1, 0.6, 0.9, 0.95] },
  { enabled: true, mode: 'hearts', alwaysOn: true, amp: 8, period: 2, angle: 0, box: [0.3, 0.05, 0.7, 0.3] },
  { enabled: true, mode: 'sweat', alwaysOn: false, amp: 7, period: 1.5, angle: 0, box: [0.35, 0.02, 0.65, 0.25] },
  { enabled: true, mode: 'bogusFx', amp: 6, period: 3, angle: 0, box: [0.2, 0.2, 0.4, 0.4] },
] } } };
const exported = JSON.parse(JSON.stringify(hist.buildExportManifest()));
const expA = exported.actions.find(a => a.id === 'a');
eq(expA.frames[0].rot, 30, '导出保留帧旋转');
eq(expA.frames[0].flipX, true, '导出保留帧镜像');
deep(expA.grabPoint, { x: 200, y: 60 }, '导出保留抓点');
deep(expA.blink.eyeFixed, [[150, 100, 180, 120], [220, 100, 250, 120]], '导出保留眼框');
const expRegs = expA.skinOverrides.default.microMotion.regions;
deep(expRegs.map(r => r.mode), ['sway', 'hearts', 'sweat', 'bogusFx'],
  '导出 microMotion.regions[].mode 结构不变（含冒爱心/点击出汗/未知 mode）');
eq(expRegs[1].alwaysOn, true, '导出冒爱心常开');
eq(expRegs[2].alwaysOn, false, '导出点击出汗非常开');
const expB = exported.actions.find(a => a.id === 'b');
eq(expB.effects.microMotion.mode, 'nod', '旧包单框微动导出保留');
ok(!expB.effects.microMotion.regions, '旧包单框不强行改结构');
// 导入到另一角色（同动作 id、参数全不同）套用
const other = manifest('other');
other.actions[0].frames[0] = { file: 'actions/a.webp', ax: 111, ay: 222, s: 1 };
other.actions[0].grabPoint = null;
other.actions[0].blink = { mode: 'off' };
other.actions[0].effects = {};
await loadSpec(other);
eq(effectiveFrameParams(act('a'), 0).ax, 111, '换角色后是新角色数据不串');
await io.applyImportedJson(JSON.parse(JSON.stringify(exported)));
await sleep(30);
eq(effectiveFrameParams(act('a'), 0).ax, 200, '导入 JSON 套用锚点');
eq(effectiveFrameParams(act('a'), 0).rot, 30, '导入 JSON 套用旋转（回归）');
eq(effectiveFrameParams(act('a'), 0).flipX, true, '导入 JSON 套用镜像（回归）');
deep(effectiveGrabPoint(act('a')), { x: 200, y: 60 }, '导入 JSON 套用抓点');
deep(eyes('a'), [[150, 100, 180, 120], [220, 100, 250, 120]], '导入 JSON 套用眼框');
deep(regs('a').map(r => r.mode), ['sway', 'hearts', 'sweat', 'bogusFx'], '导入 JSON 套用特效选区往返');
eq(regs('a')[1].alwaysOn, true, '导入冒爱心常开往返');
deep(regs('b').map(r => r.mode), ['nod'], '旧包单框微动导入后可读为选区');
// normalizeManifest 直读导出包（运行时加载口径）
const reloaded = normalizeManifest(JSON.parse(JSON.stringify(exported)), { id: 'smoke' });
eq(reloaded.actions[0].frames[0].rot, 30, '运行时加载保留旋转');
eq(reloaded.actions[0].skinOverrides.default.microMotion.regions[2].mode, 'sweat', '运行时加载保留点击出汗选区');

// ================= 7. 预览生效路径 =================
await loadSpec();
ctxCalls.clear();
await rend.drawSeatPreview();
ok((ctxCalls.get('drawImage') || 0) > 0, '任务栏预览绘制角色');
ok((ctxCalls.get('ellipse') || 0) > 0, '预览绘制冒爱心特效（非常开也预览）');
// 微动变形预览：边界像素归零、中心位移
eq(mmShared.pinEnv(0), 0, '微动窗边界归零');
eq(mmShared.pinEnv(0.5), 1, '微动窗中心全幅');
{
  const w = 40, h = 40;
  const src = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) { src[i * 4] = i % w * 6; src[i * 4 + 3] = 255; }
  const out = mmShared.warpMicroRegionPixels(src, {
    ax0: 0, ay0: 0, aw: w, ah: h, cx: 20, cy: 20, bw: 40, bh: 40, mode: 'sway', dx: 6, dy: 0,
  });
  eq(out[3], 255, '变形后边界 alpha 不破');
  ok(Buffer.from(out).compare(Buffer.from(src)) !== 0, '变形中心像素发生位移');
}
// 全部特效模式可绘制、scratch 走形变不走 overlay、禁用不绘制、未知不绘制
for (const mode of fx.MICRO_OVERLAY_FX_MODES) {
  eq(fx.drawMicroFxRegion(ctxStub, { mode, amp: 6, period: 2 }, { x: 0, y: 0, w: 120, h: 90 }, 0.7), true,
    `特效 ${mode} 预览可绘制`);
}
eq(fx.drawMicroFxRegion(ctxStub, { mode: 'scratch' }, { x: 0, y: 0, w: 10, h: 10 }, 0), false, '挠头走形变非 overlay');
eq(fx.drawMicroFxRegion(ctxStub, { mode: 'hearts', enabled: false }, { x: 0, y: 0, w: 10, h: 10 }, 0), false, '禁用选区不绘制');
eq(fx.drawMicroFxRegion(ctxStub, { mode: 'bogusFx' }, { x: 0, y: 0, w: 10, h: 10 }, 0), false, '未知 mode 不绘制不崩');
deep(fx.MICRO_DEFORM_MODES, ['sway', 'nod', 'rotate', 'breath'], '微动只留四项');
ok(fx.isMicroTriggeredFxMode('hearts') && fx.isMicroTriggeredFxMode('sweat'), '冒爱心/点击出汗为触发型');
ok(!fx.isMicroTriggeredFxMode('zzz') && !fx.isMicroTriggeredFxMode('scratch'), 'Zzz/挠头非常开开关对象');

// ================= 8. 换动作/换皮肤数据不串 =================
await loadSpec();
await actUi.setEditMode('anchor');
await main.applyPointClick(20, 480, true); await sleep(40);
hist.flushPendingDirtyWork();
await actUi.selectAction('b', false); await sleep(20);
eq(effectiveFrameParams(act('b'), 0).ax, 180, '换动作锚点不串');
eq(CS.selectedBox, null, '换动作清选中选区');
await actUi.selectAction('a', false); await sleep(20);
eq(effectiveFrameParams(act('a'), 0).ax, 20, '切回动作编辑保留');
// 换皮肤：default 的编辑不串 alt
CS.curVariant = 'alt';
await actUi.selectAction('a', false); await sleep(20);
eq(effectiveFrameParams(act('a'), 0).ax, 200, '换皮肤锚点不串（alt 用基础值）');
CS.curVariant = 'default';
await actUi.selectAction('a', false); await sleep(20);
eq(effectiveFrameParams(act('a'), 0).ax, 20, '切回皮肤编辑保留');
// 换角色清历史
await loadSpec(manifest('smoke2'));
eq(CS.historyUndo.length, 0, '换角色历史清空不串');
eq(effectiveFrameParams(act('a'), 0).ax, 200, '换角色数据不串');

// ================= 9. 冒爱心/点击出汗触发条件（引擎真实路径静态守卫 + 方法实测） =================
const engineSrc = read('src/js/engine/engine.js');
ok(engineSrc.includes("hearts: Array.isArray(this.particles)"), '冒爱心 legacy 信号由爱心粒子（摸头）触发');
ok(engineSrc.includes("sweat: now < (Number(this.sweatUntil) || 0) || !!this.dragging"), '点击出汗 legacy 信号由点击窗口/拖拽触发');
ok(engineSrc.includes('fxRegionActive(r, fxState, this.fxSwitches)'), '特效触发统一判定');
ok(/_mFxRawRegs/.test(engineSrc) && /\? \[.*_mFxCfg.*\] : \[\]\)/.test(engineSrc.replace(/\n/g, ' ')),
  '旧包单框特效运行时合成选区渲染');
const physicsSrc = read('src/js/pet/physics.js');
ok(/!wasMoved && engine\.noteClickSweat/.test(physicsSrc), '点击桌宠（未拖动松手）触发出汗');
const interactSrc = read('src/js/pet/interact.js');
ok(/particles\('heart'/.test(interactSrc), '摸头产生爱心粒子触发冒爱心');
const { Engine } = await import(pathToFileURL(path.join(root, 'src/js/engine/engine.js')));
const eng = new Engine({ width: 220, height: 460, style: {}, getContext: () => ctxStub });
eng.noteClickSweat(100);
near(eng.sweatUntil, 101.6, 1e-9, 'noteClickSweat 写入 1.6s 触发窗');
ok(100.5 < eng.sweatUntil && !(102 < eng.sweatUntil), '出汗触发窗内有效、窗外失效');
// 未知 mode 引擎不形变（静态守卫）
const microEngSrc = read('src/js/engine/micro_motion.js');
ok(/if \(!\['sway', 'nod', 'rotate', 'breath', 'scratch'\]\.includes\(effCfg\.mode\)\) return;/.test(microEngSrc),
  '未知 mode 引擎不形变不当左右摆');
// 安卓镜像与桌面逐字节一致（本次改动文件）
for (const f of ['js/calibrator/geometry.js', 'js/calibrator/main.js', 'js/calibrator/io.js',
  'js/calibrator/actions_ui.js', 'js/engine/engine.js', 'js/engine/micro_motion.js', 'js/pet/physics.js', 'calibrator.html']) {
  eq(read(`android/app/src/main/assets/pet/${f}`), read(`src/${f}`), `安卓镜像一致 ${f}`);
}

console.log(`test_smoke_calibrator: ok (${N} assertions)`);
process.exit(0);
