// 回归测试：多图序列帧点击「同步」真实处理路径
// 背景：btnSyncFrames 处理函数曾使用未导入的 escHtml，点击即抛 ReferenceError、
// 确认弹窗不出现、锚点永不同步。静态断言测不出，必须真实点击一遍。
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---- 最小 DOM 桩（只够 calibrator 模块加载与同步路径运行）----
const els = new Map();
function makeEl(id) {
  return {
    id, style: {}, dataset: {}, children: [], options: [], value: '', textContent: '', innerHTML: '',
    hidden: false, disabled: false, checked: false, width: 800, height: 600,
    clientWidth: 800, clientHeight: 600,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    _listeners: {},
    addEventListener(t, fn) { (this._listeners[t] ||= []).push(fn); },
    removeEventListener() {},
    querySelector: () => makeEl('q'), querySelectorAll: () => [],
    appendChild(c) { this.children.push(c); return c; },
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 }),
    getContext: () => new Proxy({}, {
      get: (t, p) => {
        if (p === 'measureText') return () => ({ width: 10 });
        if (p === 'getImageData') return () => ({ data: new Uint8ClampedArray(4) });
        if (p === 'createLinearGradient') return () => ({ addColorStop() {} });
        return typeof p === 'string' ? (() => {}) : undefined;
      },
      set: () => true,
    }),
    click() { if (this.onclick) return this.onclick(); },
    focus() {}, select() {}, setAttribute() {}, remove() {},
    closest: () => null, contains: () => false,
  };
}
globalThis.window = globalThis;
globalThis.document = {
  getElementById: id => { if (!els.has(id)) els.set(id, makeEl(id)); return els.get(id); },
  querySelector: () => null, querySelectorAll: () => [],
  addEventListener: () => {}, createElement: t => makeEl(t),
  body: makeEl('body'), documentElement: makeEl('html'), activeElement: null, hidden: false,
};
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
// Node 20 无 navigator 全局（21+ 才有），CI 用 Node 20；bridge.js charProtocolBase 直接读 navigator.platform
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

const st = await import(pathToFileURL(path.join(root, 'src/js/calibrator/state.js')));
// 只放行已知 DOM 桩缺失类 TypeError（桩不全的浏览器 API/属性），并打印留痕；
// 其余错误（未定义标识符、语法、真实逻辑错误）一律抛出，防假绿。
const KNOWN_DOM_GAP = /(matchMedia|ResizeObserver|IntersectionObserver|MutationObserver|requestAnimationFrame|scrollIntoView|setPointerCapture|releasePointerCapture|getContext|addEventListener|querySelector(All)?|classList|dataset|style|children|offsetWidth|offsetHeight|clientWidth|clientHeight|getBoundingClientRect)/;
await import(pathToFileURL(path.join(root, 'src/js/calibrator/main.js'))).catch(err => {
  if (err instanceof TypeError && KNOWN_DOM_GAP.test(err.message)) {
    console.log('  [note] calibrator/main.js 加载期 DOM 桩缺失（已放行）:', err.message);
    return;
  }
  throw err;
});
await new Promise(r => setTimeout(r, 50));
const { CS, effectiveFrameParams, rawSourceBackup, assetKey } = st;
assert.equal(typeof els.get('btnSyncFrames')?.onclick, 'function', '同步按钮必须已绑定处理函数');

// ---- 多图导入新建动作的真实数据形态（frames 的 ax/ay/s 为 null）----
CS.curVariant = 'default';
const act = {
  id: 'seq', label: 'seq', category: 'idle', playback: 'loop', frameDur: 0.24,
  dwell: [8, 18], userEdited: true,
  frames: [0, 1, 2].map(i => ({ file: `actions/seq_${i}.webp`, ax: null, ay: null, s: null, dur: null })),
  blink: { mode: 'auto' }, effects: {},
};
CS.curSpec = {
  id: 'custom', name: 'custom', builtin: false, installed: false, rev: 0,
  variants: [{ id: 'default', name: '默认', dir: '' }],
  canvas: { width: 600, height: 712, anchorX: 300, anchorY: 600, headTopY: 80, feetY: 650 },
  actions: [act], actionMap: new Map([['seq', act]]), bindings: { default: 'seq' },
  blobMap: new Map(), raw: {},
};
CS.curActId = 'seq'; CS.curFrameIdx = 0; CS.editMode = 'anchor'; CS.autoSaveEnabled = false;
for (let i = 0; i < 3; i++) {
  rawSourceBackup.set(assetKey('default', act.frames[i].file), {
    origRel: act.frames[i].file,
    frames: [{ source: { width: 768, height: 768 }, w: 768, h: 768, dur: 0.24 }],
  });
}
const anchors = () => act.frames.map((_, i) => {
  const e = effectiveFrameParams(act, i); return [e.ax, e.ay];
});

// 编辑第一帧 ax/ay（走输入框真实监听）
const inAx = els.get('inAx'), inAy = els.get('inAy');
inAx.value = '111'; for (const fn of inAx._listeners.input || []) fn();
inAy.value = '222'; for (const fn of inAy._listeners.input || []) fn();
assert.deepEqual(anchors(), [[111, 222], [null, null], [null, null]], '单帧编辑只改当前帧');

// 各帧预置不同显示尺寸/旋转/镜像：同步锚点不得动这些字段
[0.5, 1, 0.25].forEach((s, i) => { st.ensureWritableFrameParams(act, i).s = s; });
[10, -20, 30].forEach((rot, i) => { st.ensureWritableFrameParams(act, i).rot = rot; });
[false, true, false].forEach((fx, i) => { st.ensureWritableFrameParams(act, i).flipX = fx; });

// 点击同步锚点：确认弹窗必须出现（曾因 escHtml 未导入在此抛错）
await els.get('btnSyncFrames').onclick();
assert.equal(els.get('confirmModal').hidden, false, '点击同步必须弹出确认框');
assert.ok(els.get('confirmMsg').innerHTML.includes('(111, 222)'), '确认框应显示当前帧锚点');

// 点击确认：全部帧 ax/ay 与当前帧一致
await els.get('btnConfirmOk').onclick();
await new Promise(r => setTimeout(r, 20));
assert.deepEqual(anchors(), [[111, 222], [111, 222], [111, 222]], '同步后全部帧锚点一致');
assert.deepEqual(act.frames.map((_, i) => effectiveFrameParams(act, i).s), [0.5, 1, 0.25], '同步锚点不得改各帧显示尺寸 s');
assert.deepEqual(act.frames.map((_, i) => effectiveFrameParams(act, i).rot || 0), [10, -20, 30], '同步锚点不得改各帧旋转');
assert.deepEqual(act.frames.map((_, i) => !!effectiveFrameParams(act, i).flipX), [false, true, false], '同步锚点不得改各帧镜像');

// 同步后改单帧不影响其他帧
CS.curFrameIdx = 1;
inAx.value = '999'; for (const fn of inAx._listeners.input || []) fn();
assert.deepEqual(anchors(), [[111, 222], [999, 222], [111, 222]], '同步后单帧修改不扩散');
CS.curFrameIdx = 0;

// 跨坐标系同步后各帧 s 不同；调体型应等比缩放全部帧，不能把同一原始值写进全部帧
const { ensureWritableFrameParams } = st;
[0.5, 1, 0.25].forEach((s, i) => { ensureWritableFrameParams(act, i).s = s; });
const inSRange = els.get('inSRange');
inSRange.value = '1.00';
for (const fn of inSRange._listeners.input || []) fn();
assert.deepEqual(
  act.frames.map((_, i) => effectiveFrameParams(act, i).s),
  [1, 2, 0.5],
  '调体型 s 应等比缩放全部帧并保留跨坐标系换算比例');

// 保存导出再导入一致
const hist = await import(pathToFileURL(path.join(root, 'src/js/calibrator/history.js')));
const manifest = hist.buildExportManifest();
const ovFrames = manifest.actions[0].skinOverrides.default.frames;
assert.deepEqual([ovFrames[1].ax, ovFrames[1].ay], [999, 222], '导出数据应含同步后的逐帧锚点');
assert.deepEqual([ovFrames[2].ax, ovFrames[2].ay], [111, 222], '导出数据应含同步后的逐帧锚点');
const chr = await import(pathToFileURL(path.join(root, 'src/js/character.js')));
const spec2 = chr.normalizeManifest(JSON.parse(JSON.stringify(manifest)), { id: 'custom' });
const act2 = spec2.actionMap.get('seq');
assert.deepEqual(
  act2.frames.map((_, i) => { const e = effectiveFrameParams(act2, i); return [e.ax, e.ay]; }),
  [[111, 222], [999, 222], [111, 222]],
  '导出再导入后逐帧锚点不变');

// 单帧（含删帧删到只剩一帧）时同步按钮应禁用，多帧时可用
const { refreshFrameSelectorUI } = await import(pathToFileURL(path.join(root, 'src/js/calibrator/actions_ui.js')));
refreshFrameSelectorUI({ frames: [act.frames[0]] });
assert.equal(els.get('btnSyncFrames').disabled, true, '单帧时同步按钮应禁用');
refreshFrameSelectorUI(act);
assert.equal(els.get('btnSyncFrames').disabled, false, '多帧时同步按钮应可用');
refreshFrameSelectorUI({ frames: [act.frames[0]] }, 3);
assert.equal(els.get('btnSyncFrames').disabled, true, '单文件动图未展开时同步按钮应禁用');

console.log('  [PASS] 多图序列帧点击同步真实路径（编辑→同步→确认→全帧一致→单帧可改→导出再导入）');
process.exit(0);
