// 回归测试：抓点跟随图像旋转/镜像
// 背景：先生报告图像旋转后画布里抓点锚点跟随旋转，但实际桌宠抓取点不变。
// 根因：engine _clampedDragMetrics 只用 dx + grab.x·s（未旋转口径），
// 未应用绘制的绕锚点 R(rot)·diag(flipX, flipY)·s 变换。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');

// 最小 DOM 桩（与 test_default_size_and_dwell 同口径，供 Engine 导入）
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
globalThis.location = { search: '', pathname: '/pet.html', href: 'http://localhost/pet.html' };
globalThis.requestAnimationFrame = fn => setTimeout(fn, 0);

const { projectFramePoint } = await import(pathToFileURL(path.join(root, 'src/js/shared/frame_layout.js')));

// 与 drawTransformed 同口径的手算期望：translate(锚点) → rotate → scale(flip·s)
function expected(tr, gx, gy) {
  const rad = (tr.rot || 0) * Math.PI / 180;
  const px = (gx - tr.ax) * (tr.flipX ? -1 : 1) * tr.s;
  const py = (gy - tr.ay) * (tr.flipY ? -1 : 1) * tr.s;
  return [
    tr.anchorX + px * Math.cos(rad) - py * Math.sin(rad),
    tr.anchorY + px * Math.sin(rad) + py * Math.cos(rad),
  ];
}
const near = (a, b) => Math.abs(a - b) < 1e-9;

// ---- 1. 纯投影：旋转/镜像组合下抓点等于变换后坐标 ----
const base = { dx: 100, dy: 80, anchorX: 241, anchorY: 361, ax: 200, ay: 400, s: 0.7, iw: 400, ih: 500 };
for (const t of [
  { rot: 0, flipX: false, flipY: false },
  { rot: 30, flipX: false, flipY: false },
  { rot: -75, flipX: true, flipY: false },
  { rot: 120, flipX: false, flipY: true },
  { rot: 179.9, flipX: true, flipY: true },
  { rot: 90, flipX: false, flipY: false },
]) {
  const tr = { ...base, ...t };
  const got = projectFramePoint(tr, 210, 60);
  const want = expected(tr, 210, 60);
  assert.ok(near(got[0], want[0]) && near(got[1], want[1]),
    `rot=${t.rot} flipX=${t.flipX} flipY=${t.flipY} 抓点应为变换后坐标: got [${got}] want [${want}]`);
}
// rot=0 无镜像：anchor + (grab-anchor)·s，与旧口径仅差 dx 取整的亚像素
const flat = projectFramePoint({ ...base, rot: 0, flipX: false, flipY: false }, 210, 60);
assert.ok(near(flat[0], base.anchorX + (210 - base.ax) * base.s)
  && near(flat[1], base.anchorY + (60 - base.ay) * base.s),
  'rot=0 无镜像应为 anchor 直用口径');
// 锚点自身投影恒为锚点落点，旋转/镜像不漂移
for (const t of [{ rot: 45, flipX: true, flipY: false }, { rot: -160, flipX: false, flipY: true }]) {
  const p = projectFramePoint({ ...base, ...t }, base.ax, base.ay);
  assert.ok(near(p[0], base.anchorX) && near(p[1], base.anchorY),
    '锚点投影应恒定');
}

// ---- 2. 引擎真实路径：layout().grabX/grabY 与 grabPointStage 跟随旋转 ----
const { Engine } = await import(pathToFileURL(path.join(root, 'src/js/engine/engine.js')));
const eng = new Engine({ width: 220, height: 460, style: {}, getContext: () => ({}) });
eng.CW = 600; eng.CH = 712; eng.Wc = 300; eng.petHc = 356; eng.W = 300; eng.petH = 356;
eng.Hc = 460; eng.headroomC = 40; eng.anchorX = 284; eng.anchorY = 496; eng.hip = 0.7;
eng.headTopY = 125; eng.feetY = 605;
eng.charSpec = {
  id: 'custom', builtin: false, variants: [{ id: 'v1' }],
  bindings: { drag: 'struggle' },
  actionMap: new Map([['struggle', { id: 'struggle', grabPoint: { x: 210, y: 60 }, skinOverrides: {} }]]),
};
eng.variantId = 'v1';
eng.actionFrames.set('struggle', []);
const tr = { ...base, rot: 30, flipX: false, flipY: false };
eng.poseTransform.set('struggle', tr);
const want = expected(tr, 210, 60);
const lay = eng.layout();
assert.ok(near(lay.grabX, (want[0] / eng.CW) * eng.Wc),
  `layout grabX 应为旋转后抓点: got ${lay.grabX} want ${(want[0] / eng.CW) * eng.Wc}`);
assert.ok(near(lay.grabY, eng.headroomC + (want[1] / eng.CH) * eng.petHc),
  `layout grabY 应为旋转后抓点: got ${lay.grabY} want ${eng.headroomC + (want[1] / eng.CH) * eng.petHc}`);
// 与旧未旋转口径确有差异（防回归到旧公式时测试假绿）
assert.ok(Math.abs(lay.grabX - ((base.dx + 210 * base.s) / eng.CW) * eng.Wc) > 1,
  'rot=30 时抓点应明显偏离未旋转位置');
const [stageX, stageY] = eng.grabPointStage();
assert.ok(near(stageX, lay.grabX) && near(stageY, lay.grabY - eng.headroomC),
  'grabPointStage（单摆圆心）应与 layout 抓点同源');
// 镜像情形同样跟随
const trM = { ...base, rot: -30, flipX: true, flipY: false };
eng.poseTransform.set('struggle', trM);
const wantM = expected(trM, 210, 60);
const layM = eng.layout();
assert.ok(near(layM.grabX, (wantM[0] / eng.CW) * eng.Wc)
  && near(layM.grabY, eng.headroomC + (wantM[1] / eng.CH) * eng.petHc),
  '镜像后抓点应为变换后坐标');

// ---- 3. 源码守卫：引擎不得再用未旋转公式算抓点 ----
const engineSrc = read('src/js/engine/engine.js');
assert.ok(engineSrc.includes('projectFramePoint(tr, grabXY[0], grabXY[1])'),
  '_clampedDragMetrics 应走 projectFramePoint 投影抓点');
assert.ok(!/tr\.dx \+ grab\.x \* tr\.s/.test(engineSrc),
  '引擎不应残留未旋转抓点公式 dx + grab.x·s');

console.log('PASS test_grab_point_rotation');
