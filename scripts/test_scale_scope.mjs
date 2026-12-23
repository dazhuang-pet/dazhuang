// 回归测试：显示尺寸作用域分段开关「全部帧 / 当前帧」真实点击路径
// 全部帧（默认）调一帧全部等比；当前帧只变当前；同步尺寸推全部；偏离标记。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const els = new Map();
function makeEl(id) {
  const classes = new Set();
  return {
    id, style: {}, dataset: {}, children: [], options: [], value: '', textContent: '', innerHTML: '',
    hidden: false, disabled: false, checked: false, width: 800, height: 600,
    clientWidth: 800, clientHeight: 600,
    classList: {
      add: c => classes.add(c), remove: c => classes.delete(c),
      toggle: (c, force) => { if (force === undefined ? !classes.has(c) : force) classes.add(c); else classes.delete(c); },
      contains: c => classes.has(c),
    },
    _listeners: {},
    addEventListener(t, fn) { (this._listeners[t] ||= []).push(fn); },
    removeEventListener() {},
    querySelector: () => makeEl('q'), querySelectorAll: () => [],
    appendChild(c) { this.children.push(c); return c; },
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 }),
    getContext: () => new Proxy({}, {
      get: (t, p) => {
        if (p === 'measureText') return () => ({ width: 10 });
        if (p === 'getImageData') return () => ({ data: new Uint8ClampedArray(800 * 600 * 4), width: 800, height: 600 });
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
const { CS, effectiveFrameParams, ensureWritableFrameParams, rawSourceBackup, assetKey } = st;
for (const id of ['btnScaleAll', 'btnScaleFrame', 'btnSyncScaleAll']) {
  assert.equal(typeof els.get(id)?.onclick, 'function', `${id} 必须已绑定处理函数`);
}

CS.curVariant = 'default';
const act = {
  id: 'seq', label: 'seq', category: 'idle', playback: 'loop', frameDur: 0.24,
  dwell: [8, 18], userEdited: true,
  frames: [0, 1, 2].map(i => ({ file: `actions/seq_${i}.webp`, ax: 100, ay: 200, s: null, dur: null })),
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
const scales = () => act.frames.map((_, i) => effectiveFrameParams(act, i).s);
const setRange = v => {
  const el = els.get('inSRange'); el.value = String(v);
  for (const fn of el._listeners.input || []) fn();
};
const { refreshFrameSelectorUI, frameScaleDeviations } = await import(
  pathToFileURL(path.join(root, 'src/js/calibrator/actions_ui.js')));

// 默认全部帧：跨坐标系 s 不同，调当前帧全部等比
[0.5, 1, 0.25].forEach((s, i) => { ensureWritableFrameParams(act, i).s = s; });
refreshFrameSelectorUI(act);
assert.equal(els.get('scaleScopeRow').style.display, 'flex', '多帧时作用域开关显示');
assert.equal(els.get('inSLabel').textContent, '显示尺寸（全部帧）', '默认标签全部帧');
setRange(1);
assert.deepEqual(scales(), [1, 2, 0.5], '全部帧模式调一帧全部等比');

// 点「当前帧」：标签变、醒目色、只变当前帧
await els.get('btnScaleFrame').click();
assert.equal(CS.scaleScope, 'frame');
assert.equal(els.get('inSLabel').textContent, '显示尺寸（当前帧）', '当前帧模式标签随模式变');
assert.ok(els.get('inSLabel').classList.contains('scope-frame'), '当前帧标签醒目色');
assert.ok(els.get('btnScaleFrame').classList.contains('active'), '当前帧分段高亮');
CS.curFrameIdx = 1;
setRange(3);
assert.deepEqual(scales(), [1, 3, 0.5], '当前帧模式只变当前帧');
assert.deepEqual(frameScaleDeviations(act), [false, true, true], '偏离中位数帧被标记');
assert.ok(els.get('frameSelect').innerHTML.includes('尺寸偏离'), '帧列表显示偏离标记');

// 同步尺寸到全部帧：确认弹窗后全部等于当前帧 s，锚点不动
await els.get('btnSyncScaleAll').click();
assert.equal(els.get('confirmModal').hidden, false, '同步尺寸必须弹出确认框');
await els.get('btnConfirmOk').onclick();
await new Promise(r => setTimeout(r, 20));
assert.deepEqual(scales(), [3, 3, 3], '同步后全部帧尺寸一致');
assert.deepEqual(act.frames.map((_, i) => effectiveFrameParams(act, i).ax), [100, 100, 100], '同步尺寸不动锚点');
assert.ok(!els.get('frameSelect').innerHTML.includes('尺寸偏离'), '同步后偏离标记消失');

// 切回全部帧；单帧动作开关隐藏且标签回全部帧
await els.get('btnScaleAll').click();
assert.equal(els.get('inSLabel').textContent, '显示尺寸（全部帧）');
refreshFrameSelectorUI({ frames: [act.frames[0]] });
assert.equal(els.get('scaleScopeRow').style.display, 'none', '单帧时作用域开关隐藏');

// 会话状态不进数据：导出 manifest 不含 scaleScope；historyKey 两模式不同
const hist = await import(pathToFileURL(path.join(root, 'src/js/calibrator/history.js')));
assert.ok(!JSON.stringify(hist.buildExportManifest()).includes('scaleScope'), '作用域不进角色数据');
const mainJs = fs.readFileSync(path.join(root, 'src/js/calibrator/main.js'), 'utf8');
assert.ok(mainJs.includes("'body_s_frame'") && mainJs.includes("'body_s_all'"), '两模式不同 historyKey');
const html = fs.readFileSync(path.join(root, 'src/calibrator.html'), 'utf8');
assert.ok(html.includes('>当前帧适配</button>'), '自动适配改名当前帧适配');
assert.ok(html.includes('>本动作全部帧适配</button>'), '全部适配改名本动作全部帧适配');

// 本动作全部帧适配：只适配当前动作全部帧，其他动作 s/锚点不变（先生纠正）
const other = {
  id: 'other', label: 'other', category: 'idle', playback: 'loop', frameDur: 0.24,
  dwell: [8, 18], userEdited: true,
  frames: [{ file: 'actions/other_0.webp', ax: 7, ay: 8, s: 9, dur: null }],
  blink: { mode: 'auto' }, effects: {},
};
CS.curSpec.actions.push(other);
CS.curSpec.actionMap.set('other', other);
rawSourceBackup.set(assetKey('default', other.frames[0].file), {
  origRel: other.frames[0].file,
  frames: [{ source: { width: 768, height: 768 }, w: 768, h: 768, dur: 0.24 }],
});
CS.curActId = 'seq'; CS.curFrameIdx = 0;
await els.get('btnAutoFitAll').click();
await new Promise(r => setTimeout(r, 20));
const oe = effectiveFrameParams(other, 0);
assert.deepEqual([oe.s, oe.ax, oe.ay], [9, 7, 8], '本动作全部帧适配不动其他动作');
assert.ok(scales().every(v => Number.isFinite(v) && v > 0), `当前动作全部帧已被适配: ${scales()}`);
assert.notDeepEqual(scales(), [3, 3, 3], '适配后尺寸应已变更');

// 作用域审计修复回归：文案与实际作用域一致
for (const txt of ['批量抠全部动作', '还原当前动作', '重置全角色']) {
  assert.ok(html.includes(`>${txt}</button>`), `按钮文案应为「${txt}」`);
}
assert.ok(!html.includes('>批量抠全部</button>') && !html.includes('>还原当前</button>'), '旧误导文案应消失');
// 清除眼睛 = 恢复自动找眼（mode auto），不是关闭眨眼
const { variantOverride } = st;
variantOverride(act, true).blink = { mode: 'frame', closedFile: 'x.webp', gap: [2, 6], dur: [0.1, 0.3] };
await els.get('btnClearEyes').click();
assert.equal(variantOverride(act).blink.mode, 'auto', '清除眼睛应恢复自动找眼而非关闭');
assert.deepEqual(variantOverride(act).blink.gap, [2, 6], '清除眼睛保留眨眼间隔');
// 批量抠全部动作先确认，不直接执行
els.get('confirmModal').hidden = true;
await els.get('btnMatteApplyAll').click();
assert.equal(els.get('confirmModal').hidden, false, '批量抠全部动作应先弹确认');
assert.ok(els.get('confirmMsg').innerHTML.includes('全部'), '确认框写明全部动作');
// 切动作重置尺寸作用域回全部帧
CS.scaleScope = 'frame';
const { selectAction } = await import(pathToFileURL(path.join(root, 'src/js/calibrator/actions_ui.js')));
await selectAction('seq');
assert.equal(CS.scaleScope, 'all', '切动作应重置作用域为全部帧');

console.log('PASS test_scale_scope');
process.exit(0);
