// 回归测试：陪伴概览在外观页顶部，隐藏/召回/退出在标题区始终显示，真实点击路径
// 背景：三按钮先迁外观页顶部，后上移窗口标题区右侧（文案隐藏/召回/退出）。
// 静态断言测不出未导入标识符类点击即抛错，必须构造 DOM 真实点击一遍。
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---- 最小 DOM 桩 ----
function makeEl(id) {
  return {
    id, style: {}, dataset: {}, children: [], value: '', textContent: '', innerHTML: '',
    hidden: false, disabled: false,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    _listeners: {},
    addEventListener(t, fn) { (this._listeners[t] ||= []).push(fn); },
    removeEventListener() {},
    _qs: new Map(),
    querySelector(sel) {
      if (!this._qs.has(sel)) this._qs.set(sel, makeEl(sel));
      return this._qs.get(sel);
    },
    querySelectorAll: () => [],
    showModal() { this.open = true; },
    close() { this.open = false; },
    appendChild(c) { this.children.push(c); this.lastChild = c; return c; },
    setAttribute() {}, remove() {}, closest: () => null,
    async click() {
      for (const fn of this._listeners.click || []) await fn();
    },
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
// Node 20 无 navigator 全局（21+ 才有），CI 用 Node 20；bridge.js 直接读 navigator.platform
if (typeof globalThis.navigator === 'undefined') {
  Object.defineProperty(globalThis, 'navigator', {
    value: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', platform: 'Win32' },
    configurable: true,
  });
}
window.addEventListener = () => {};
globalThis.location = { search: '', pathname: '/panel.html', href: 'http://localhost/panel.html' };
globalThis.requestAnimationFrame = fn => setTimeout(fn, 0);

// 模拟桌面端 Tauri 环境：导入行仅桌面端渲染，浏览器预览会漏渲（先生曾问导入没了）
window.__tauriCmds = [];
window.__TAURI__ = { core: { invoke: async () => null }, event: { listen: async () => () => {}, emit: async (ev, p) => { if (ev === 'panel-cmd') window.__tauriCmds.push(p); } } };
const { bridge } = await import(pathToFileURL(path.join(root, 'src/js/bridge.js')));
const { loadConfig } = await import(pathToFileURL(path.join(root, 'src/js/config.js')));
const { PS, PAGES, syncActiveChar, render, registerPageRenderers } = await import(pathToFileURL(path.join(root, 'src/js/panel/store.js')));
const { renderLook } = await import(pathToFileURL(path.join(root, 'src/js/panel/page_look.js')));

// 首页标签已取消，首个标签与默认页均为外观
assert.deepEqual(PAGES[0], ['look', '外观']);
assert.ok(!PAGES.some(([k]) => k === 'home'), '不应再有首页标签');
assert.equal(PS.page, 'look', '默认打开外观标签');

PS.cfg = loadConfig('', []);
syncActiveChar();
const view = renderLook();
const html = view.html();
assert.ok(html.includes('陪伴概览') && html.includes('kv-compact'), '外观页顶部应有紧凑陪伴概览');
assert.ok(html.indexOf('陪伴概览') < html.indexOf('>角色'), '陪伴概览应在角色区上方');
assert.ok(!html.includes('常用开关'), '常用开关区块应已移除');
assert.equal(bridge.isDesktop(), true, '测试应模拟桌面端');
for (const [id, label] of [['btn-imp-dir', '导入文件夹'], ['btn-imp-zip', '导入 ZIP'], ['btn-imp-url', '导入 URL'], ['btn-new-char', '新建角色'], ['btn-cal', '角色助手'], ['btn-char-dir', '打开目录']]) {
  assert.ok(html.includes(`id="${id}"`) && html.includes(label), `外观页桌面端应含导入行按钮 ${label}`);
}
for (const id of ['btn-hide', 'btn-recall', 'btn-quit']) {
  assert.ok(!html.includes(`id="${id}"`), `外观页内不应再有 ${id}（已上移标题区）`);
}

// 标题区三按钮：走 render() 真实渲染后点击，断言文案与 panel-cmd 事件
registerPageRenderers({ look: renderLook });
const rootEls = new Map();
const contentEl = makeEl('content');
contentEl.querySelector = () => null;
contentEl.querySelectorAll = () => [];
PS.rootEl = {
  innerHTML: '',
  querySelector(sel) {
    if (sel === '#content') return contentEl;
    if (!rootEls.has(sel)) rootEls.set(sel, makeEl(sel));
    return rootEls.get(sel);
  },
  querySelectorAll: () => [],
};
await render();
for (const label of ['>隐藏<', '>召回<', '>退出<']) {
  assert.ok(PS.rootEl.innerHTML.includes(label), `标题区缺少简洁文案 ${label}`);
}
assert.ok(PS.rootEl.innerHTML.indexOf('header-actions') < PS.rootEl.innerHTML.indexOf('class="nav"'),
  '快捷操作应在导航上方标题区，各标签页始终显示');
assert.ok(!PS.rootEl.innerHTML.includes('隐藏桌宠</button>'), '旧长文案不应残留');

const cmds = window.__tauriCmds;

await rootEls.get('#btn-hide').click();
assert.deepEqual(cmds.at(-1), { cmd: 'set-hidden', hidden: true }, '隐藏应发出 set-hidden');

await rootEls.get('#btn-recall').click();
assert.deepEqual(cmds.at(-1), { cmd: 'recall' }, '召回应发出 recall');

await rootEls.get('#btn-quit').click();
// 退出防误触：先弹确认，未确认不发 quit；点确认后才发（save 的 apply 在前）
assert.notDeepEqual(cmds.at(-1), { cmd: 'quit' }, '未确认不应直接退出');
const dlg = document.body.lastChild;
assert.ok(dlg && dlg.innerHTML.includes('确认退出'), '应弹出退出确认弹窗');
await dlg.querySelector('#quit-ok').click();
assert.deepEqual(cmds.at(-1), { cmd: 'quit' }, '确认退出应发出 quit');

console.log('test_look_quick_actions: ok');
