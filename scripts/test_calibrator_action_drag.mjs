// 回归测试：角色助手左侧动作列表拖拽排序真实 DOM 路径
// 背景：先生报告拖动显示禁止光标（🚫）、不能排序。JS 拖放逻辑本身无误，
// 根因是 Tauri 在 Windows 上默认接管 WebView2 拖放生成 DragDropEvent，
// 拦截前端 HTML5 拖放；角色助手窗口必须 disable_drag_drop_handler()。
// 本测试构造 dragstart→dragover→drop 真实事件断言顺序变化，
// 并守卫 Rust 侧窗口配置与缩略图不劫持整行拖拽。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---- Rust 侧守卫：calibrator 窗口必须关掉 Tauri 默认拖放处理器 ----
const libRs = fs.readFileSync(path.join(root, 'src-tauri/src/lib.rs'), 'utf8');
const calIdx = libRs.indexOf('WebviewWindowBuilder::new(&app, "calibrator"');
assert.ok(calIdx >= 0, '应存在 calibrator 窗口构建');
const calBuilder = libRs.slice(calIdx, calIdx + 900);
assert.ok(calBuilder.includes('.disable_drag_drop_handler()'),
  'calibrator 窗口必须 disable_drag_drop_handler()，否则 Windows 上 HTML5 拖放被拦截显示禁止光标');

// ---- 最小 DOM 桩（够 renderActionList 真实渲染与拖放事件）----
const ctxStub = new Proxy({}, {
  get: (t, p) => {
    if (p === 'measureText') return () => ({ width: 10 });
    if (p === 'createLinearGradient' || p === 'createRadialGradient') return () => ({ addColorStop() {} });
    if (p === 'getImageData') return () => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 });
    return t[p] ?? (() => {});
  },
  set: () => true,
});
class El {
  constructor(tag) {
    this.tagName = tag; this.style = {}; this.dataset = {}; this.children = [];
    this.value = ''; this.textContent = ''; this._innerHTML = '';
    this.hidden = false; this.disabled = false; this.width = 300; this.height = 300;
    this._listeners = {}; this._classes = new Set(); this._top = 0;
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
  set innerHTML(v) { this._innerHTML = v; if (v === '') this.children = []; }
  get innerHTML() { return this._innerHTML; }
  set className(v) { this._classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
  get className() { return [...this._classes].join(' '); }
  addEventListener(t, fn) { (this._listeners[t] ||= []).push(fn); }
  removeEventListener() {}
  querySelector(sel) {
    if (sel === 'img') { if (!this._img) this._img = new El('img'); return this._img; }
    return null;
  }
  querySelectorAll(sel) {
    if (sel === '.pose-item') return this.children.filter(c => c._classes.has('pose-item'));
    return [];
  }
  appendChild(c) { this.children.push(c); return c; }
  setAttribute() {}
  remove() {}
  closest() { return null; }
  getContext() { return ctxStub; }
  getBoundingClientRect() {
    return { top: this._top, height: 50, left: 0, width: 200, bottom: this._top + 50, right: 200 };
  }
  fire(t, ev = {}) { for (const fn of this._listeners[t] || []) fn(ev); }
}
const els = new Map();
globalThis.window = globalThis;
globalThis.document = {
  getElementById: id => { if (!els.has(id)) els.set(id, new El('div')); return els.get(id); },
  querySelector: () => null, querySelectorAll: () => [],
  addEventListener: () => {}, createElement: t => new El(t),
  body: new El('body'), documentElement: new El('html'), activeElement: null, hidden: false,
};
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
if (typeof globalThis.navigator === 'undefined') {
  Object.defineProperty(globalThis, 'navigator', {
    value: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', platform: 'Win32' },
    configurable: true,
  });
}
window.addEventListener = () => {};
globalThis.location = { search: '', pathname: '/calibrator.html', href: 'http://localhost/calibrator.html' };
globalThis.requestAnimationFrame = fn => setTimeout(fn, 0);
// 预览绘制会尝试加载动作图；桩成加载失败即可，不影响排序断言
globalThis.Image = class {
  set src(_v) { setTimeout(() => { if (this.onerror) this.onerror(new Error('stub')); }, 0); }
};
globalThis.fetch = () => Promise.reject(new Error('stub fetch'));

const { CS } = await import(pathToFileURL(path.join(root, 'src/js/calibrator/state.js')));
const { renderActionList } = await import(pathToFileURL(path.join(root, 'src/js/calibrator/actions_ui.js')));

const mk = (id, label) => ({
  id, label, category: 'idle',
  frames: [{ file: `actions/${id}.webp`, ax: 100, ay: 200, s: 1 }],
});
CS.curSpec = {
  id: 'testchar', name: '测试', builtin: false,
  canvas: { width: 600, height: 712, anchorX: 284, anchorY: 496, headTopY: 125, feetY: 605 },
  bindings: { default: 'a' }, defaultAction: 'a',
  variants: [{ id: 'default', name: '默认' }],
  actions: [mk('a', '甲'), mk('b', '乙'), mk('c', '丙')],
};
CS.curSpec.actionMap = new Map(CS.curSpec.actions.map(a => [a.id, a]));
CS.curActId = 'a';
CS.curVariant = 'default';

renderActionList();
const list = els.get('poseList');
assert.equal(list.children.length, 3, '应渲染 3 个动作行');
assert.ok(list.children.every(c => c.draggable === true), '多动作时每行应可拖拽');
assert.ok(list.children.every(c => c.querySelector('img').draggable === false),
  '缩略图不得可拖，否则拖图片劫持整行排序');
list.children.forEach((c, i) => { c._top = i * 54; });

const makeDt = () => ({
  data: {}, effectAllowed: '',
  setData(k, v) { this.data[k] = v; },
  getData(k) { return this.data[k] || ''; },
});

// 把「甲」拖到「丙」下半部 → 顺序变 乙/丙/甲
const dt1 = makeDt();
list.children[0].fire('dragstart', { dataTransfer: dt1, preventDefault() {} });
assert.equal(CS.draggingActionId, 'a', 'dragstart 应记录被拖动作');
assert.equal(dt1.data['text/plain'], 'a', 'dragstart 应写入 dataTransfer');
assert.equal(dt1.effectAllowed, 'move');
let overPrevented = false;
list.children[2].fire('dragover', {
  dataTransfer: dt1, clientY: 2 * 54 + 40,
  preventDefault() { overPrevented = true; },
});
assert.ok(overPrevented, 'dragover 必须 preventDefault，否则浏览器显示禁止光标且不触发 drop');
assert.ok(list.children[2].classList.contains('drag-over-bot'), '落点指示应为下边线');
list.children[2].fire('drop', { dataTransfer: dt1, clientY: 2 * 54 + 40, preventDefault() {} });
assert.deepEqual(CS.curSpec.actions.map(a => a.id), ['b', 'c', 'a'], 'drop 后顺序应更新');
list.children[0].fire('dragend', {});
assert.equal(CS.draggingActionId, null, 'dragend 应清理拖拽状态');

// 再把「甲」（现第 3 位）拖回「乙」上半部 → 恢复 甲/乙/丙
const items2 = els.get('poseList').children;
items2.forEach((c, i) => { c._top = i * 54; });
const dt2 = makeDt();
items2[2].fire('dragstart', { dataTransfer: dt2, preventDefault() {} });
let over2Prevented = false;
items2[0].fire('dragover', {
  dataTransfer: dt2, clientY: 10,
  preventDefault() { over2Prevented = true; },
});
assert.ok(over2Prevented, '向上拖 dragover 同样必须 preventDefault');
assert.ok(items2[0].classList.contains('drag-over-top'), '落点指示应为上边线');
items2[0].fire('drop', { dataTransfer: dt2, clientY: 10, preventDefault() {} });
assert.deepEqual(CS.curSpec.actions.map(a => a.id), ['a', 'b', 'c'], '拖回顶部后顺序应恢复');

// 等自动保存/导出框合并定时器跑完，确保无异步抛错
await new Promise(r => setTimeout(r, 700));

console.log('test_calibrator_action_drag: ok');
// 预览/自动保存的挂起句柄会让 Node 不退出（同 test_sync_frames 口径）
process.exit(0);
