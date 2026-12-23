// 回归测试：Dev.51 小批修复
// 1) 气泡/音符/尘土/举牌/OSD 过期清理（曾永久 30fps 重绘）
// 2) 远程 ZIP/.deskboy URL 导入全链（曾读不存在的 .blob 必崩）
// 3) 自定义闭眼图/投掷物图静态归一化（曾三重错误被空 catch 吞掉）
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const imp = p => import(pathToFileURL(path.join(root, p)));

// ---- 最小 DOM / Canvas 桩 ----
let imageShouldFail = false;
function makeCtx(canvas) {
  return new Proxy({}, {
    get: (t, p) => {
      if (p === 'canvas') return canvas;
      if (p === 'measureText') return () => ({ width: 10 });
      if (p === 'getImageData') return (x, y, w, h) => {
        const data = new Uint8ClampedArray(Math.max(1, w) * Math.max(1, h) * 4);
        for (let i = 3; i < data.length; i += 4) data[i] = 255;
        return { data, width: w, height: h };
      };
      if (p === 'createLinearGradient' || p === 'createRadialGradient') return () => ({ addColorStop() {} });
      return typeof p === 'string' ? (() => {}) : undefined;
    },
    set: () => true,
  });
}
function makeCanvas(w = 220, h = 460) {
  const c = {
    width: w, height: h, style: {}, dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    getBoundingClientRect: () => ({ left: 0, top: 0, right: w, bottom: h, width: w, height: h }),
    addEventListener() {}, removeEventListener() {}, setAttribute() {}, remove() {},
    toBlob(cb, type) {
      // RIFF....WEBP 魔数，满足 isWebpBytes 校验
      const bytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x10, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 1, 2, 3, 4]);
      cb(new Blob([bytes], { type: type || 'image/webp' }));
    },
    toDataURL: () => 'data:image/png;base64,iVBORw0KGgo=',
  };
  c.getContext = () => makeCtx(c);
  return c;
}
function makeEl(id) {
  const el = makeCanvas(800, 600);
  return Object.assign(el, {
    id, children: [], options: [], value: '', textContent: '', innerHTML: '',
    hidden: false, disabled: false, checked: false, clientWidth: 800, clientHeight: 600,
    _listeners: {},
    addEventListener(t, fn) { (this._listeners[t] ||= []).push(fn); },
    querySelector: () => makeEl('q'), querySelectorAll: () => [],
    appendChild(c) { this.children.push(c); return c; },
    click() { if (this.onclick) return this.onclick(); },
    focus() {}, select() {}, closest: () => null, contains: () => false,
  });
}
const els = new Map();
globalThis.window = globalThis;
globalThis.document = {
  getElementById: id => { if (!els.has(id)) els.set(id, makeEl(id)); return els.get(id); },
  querySelector: () => null, querySelectorAll: () => [],
  addEventListener: () => {},
  createElement: t => (t === 'canvas' ? makeCanvas() : makeEl(t)),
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
window.devicePixelRatio = 1;
globalThis.location = { search: '', pathname: '/calibrator.html', href: 'http://localhost/calibrator.html', origin: 'http://localhost' };
globalThis.requestAnimationFrame = fn => setTimeout(fn, 0);
globalThis.Image = class {
  constructor() { this.naturalWidth = 2000; this.naturalHeight = 1000; this.width = 2000; this.height = 1000; }
  set src(v) {
    this._src = v;
    queueMicrotask(() => {
      if (imageShouldFail) { if (this.onerror) this.onerror(new Error('decode fail')); }
      else if (this.onload) this.onload();
    });
  }
  get src() { return this._src || ''; }
};
if (!URL.createObjectURL) URL.createObjectURL = () => 'blob:stub';
if (!URL.revokeObjectURL) URL.revokeObjectURL = () => {};

// ---- 1) 特效过期清理与上限 ----
{
  const { Engine } = await imp('src/js/engine/engine.js');
  const eng = new Engine(makeCanvas());
  eng.act = 'idle';
  eng.actionFrames = new Map([['idle', [{ idx: 0, closedCanvas: null, closedGroups: [] }]]]);
  eng.dpr = 1; eng.winScale = 1; eng._webDpr = 1;
  eng.nextBlink = 1e12; eng.blinkT0 = 0; eng.pendingBlink = false;
  eng.squashK = 1; eng._dirty = false;

  const t0 = 1000;
  eng.bubbles.push({ ch: 'a', x: 0, y: 0, t0 });
  eng.addNote(t0);
  eng.addFx('dust', 10, 10, t0);
  eng.board = { text: '喝水', t0, dur: 5 };
  eng.osd = { kind: 'info', text: 'hi', pct: 0, t0, dur: 2 };
  eng._dirty = false;
  assert.equal(eng.needsRender(t0 + 0.1), true, '特效存活期内应重绘');

  // 全部过期后 needsRender 必须回落，数组清空（曾永久 true）
  assert.equal(eng.needsRender(t0 + 10), false, '特效全部过期后 needsRender 应回落为 false');
  assert.equal(eng.bubbles.length, 0, '过期气泡应清理');
  assert.equal(eng.notes.length, 0, '过期音符应清理');
  assert.equal(eng.fx.length, 0, '过期尘土应清理');
  assert.equal(eng.board, null, '举牌到 dur 应清除');
  assert.equal(eng.osd, null, 'OSD 到 dur 应清除');

  // 上限：持续触发不无限增长
  for (let i = 0; i < 200; i++) eng.addNote(t0 + 20);
  assert.ok(eng.notes.length <= 24, `音符应有上限，实际 ${eng.notes.length}`);
  for (let i = 0; i < 200; i++) eng.addFx('dust', 0, 0, t0 + 20);
  assert.ok(eng.fx.length <= 24, `尘土应有上限，实际 ${eng.fx.length}`);
  console.log('  [PASS] 特效过期清理：needsRender 回落、数组不无限增长');
}

// ---- 2) 远程 ZIP URL 导入全链 ----
{
  const { buildZipBlob } = await imp('src/js/matting.js');
  const { fetchRemoteCharacterPackage } = await imp('src/js/shared/remote_import.js');
  const enc = new TextEncoder();
  const manifest = {
    id: 'demo', name: 'Demo',
    actions: [{ id: 'idle', label: '待机', frames: [{ file: 'idle.png' }] }],
  };
  const pngBytes = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4, 5]);
  const zipBlob = buildZipBlob([
    { path: 'pack/character.json', data: enc.encode(JSON.stringify(manifest)) },
    { path: 'pack/idle.png', data: pngBytes },
  ]);
  const zipBytes = new Uint8Array(await zipBlob.arrayBuffer());
  const pkg = await fetchRemoteCharacterPackage('https://example.com/pack.zip', {
    fetchImpl: async () => ({
      ok: true, status: 200,
      headers: { get: () => 'application/zip' },
      arrayBuffer: async () => zipBytes.buffer.slice(zipBytes.byteOffset, zipBytes.byteOffset + zipBytes.byteLength),
    }),
  });
  assert.equal(pkg.mode, 'zip');
  assert.equal(pkg.manifest.id, 'demo');
  const got = pkg.rawFileMap.get('idle.png');
  assert.deepEqual(Array.from(got), Array.from(pngBytes), 'ZIP 内素材字节应完整读出');
  assert.equal(got.buffer.byteLength, got.byteLength, 'STORE 条目应 slice 拷贝，不持有整包缓冲');
  console.log('  [PASS] 远程 ZIP URL 导入全链（fetch→parseZipBlob→manifest+素材）');
}

// ---- 3) 静态图归一化 ----
{
  const { normalizeUploadedStaticProxy } = await imp('src/js/calibrator/media.js');
  const pngHead = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
  const file = new Blob([pngHead], { type: 'image/png' });
  file.name = 'closed.png';

  imageShouldFail = false;
  const ok = await normalizeUploadedStaticProxy(file);
  assert.equal(ok.normalized, true, '静态图应成功归一化为运行时代理');
  assert.equal(ok.ext, '.webp');
  assert.ok(ok.bytes.length > 0);

  imageShouldFail = true;
  const bad = await normalizeUploadedStaticProxy(file);
  assert.equal(bad.normalized, false, '解码失败应回退原图');
  assert.equal(bad.normalizeFailed, true, '解码失败必须打失败标记，不得静默吞错');
  assert.ok(bad.normalizeError, '失败应带错误信息');
  imageShouldFail = false;
  console.log('  [PASS] 静态图归一化：成功走 768 代理管线，失败有标记不吞错');
}

console.log('=== Dev.51 修复回归测试全部通过 ===');
process.exit(0);
