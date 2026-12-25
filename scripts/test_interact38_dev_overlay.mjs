// interact.38: 开发者模式覆盖范围可视化（默认关/绘制=裁切/关闭不画/不吃点击）
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { devOverlayOn, devOverlayRects, drawDevOverlay } from '../src/js/shared/dev_overlay.js';
import { DEFAULTS, loadConfig, serializeConfig } from '../src/js/config.js';
let n = 0; const ok = (name, c) => { assert(c, name); n++; };
const eq = (a, b, name) => { assert.deepStrictEqual(a, b, name); n++; };

ok('默认关', DEFAULTS.pet.dev_overlay === 0 && !devOverlayOn(DEFAULTS.pet) && !devOverlayOn(null) && !devOverlayOn({}));
ok('开', devOverlayOn({ dev_overlay: 1 }));
eq(loadConfig('[pet]\ndev_overlay = 1\n', []).pet.dev_overlay, 1, 'ini读1');
const cfg = loadConfig('[pet]\ndev_overlay = 1\n', []);
ok(serializeConfig(cfg).includes('dev_overlay = 1'), 'ini写1');
eq(loadConfig(serializeConfig(cfg), []).pet.dev_overlay, 1, '往返保留');
eq(loadConfig('[pet]\n', []).pet.dev_overlay, 0, '老ini默认关');

const lay = { W: 300, H: 400, baseW: 300, petH: 340, padL: 0, padT: 0, headroom: 60 };
const crop = { x: 40, y: 0, w: 220, h: 360 };
const box = { x: 0.2, y: 0.3, w: 0.5, h: 0.6 };
const r = devOverlayRects({ crop, lay, box });
eq(r.window, crop, '开启绘制窗口范围=裁切范围');
eq(r.visible, { x: 60, y: 162, w: 150, h: 204 }, '可见盒映射');
eq(devOverlayRects({ crop: null, lay, box }).window, { x: 0, y: 0, w: 300, h: 400 }, '无裁切=整窗');
eq(devOverlayRects({ crop: { x: -9, y: 0, w: 9999, h: 9999 }, lay, box: null }).window,
  { x: 0, y: 0, w: 300, h: 400 }, '坏裁切钳制不抛错');
ok(devOverlayRects({ lay: null }) === null, '无布局返回null');

// 绘制：记录调用，关闭路径由 main 门控（_devOverlay 为假不调用）
const calls = [];
const ctx = new Proxy({}, { get: (t, k) => {
  if (k === 'measureText') return () => ({ width: 40 });
  return (...a) => calls.push([k, ...a]);
}, set: () => true });
ok(drawDevOverlay(ctx, r, 2) === true, '绘制成功');
ok(calls.some(c => c[0] === 'strokeRect' && c[1] === 41 && c[3] === 218), '红框按裁切范围描边');
ok(calls.some(c => c[0] === 'fillText' && String(c[1]).includes('窗口')), '窗口标签');
ok(calls.some(c => c[0] === 'fillText' && String(c[1]).includes('可见')), '可见标签');
ok(drawDevOverlay(ctx, null, 1) === false, '无矩形不绘制');

const main = readFileSync(new URL('../src/js/pet/main.js', import.meta.url), 'utf8');
ok('main 门控绘制', main.includes('if (_devOverlay && canvas && engine.ctx)'));
ok('热生效强制重绘', main.includes("petChanged('dev_overlay')"));
ok('裁切接线', main.includes('applyCrop(computeAndroidCrop())') && main.includes('currentVisibleBox()'));
const mod = readFileSync(new URL('../src/js/shared/dev_overlay.js', import.meta.url), 'utf8');
ok('不吃点击(无事件监听/DOM叠加)', !mod.includes('addEventListener') && !mod.includes('document.'));
const setup = readFileSync(new URL('../src/js/panel/page_setup.js', import.meta.url), 'utf8');
ok('设置开关双端', (setup.match(/dev_overlay/g) || []).length >= 2 && setup.includes('开发者模式：显示覆盖范围'));
const help = readFileSync(new URL('../src/js/panel/page_help.js', import.meta.url), 'utf8');
ok('帮助说明双端', (help.match(/开发者模式：显示覆盖范围/g) || []).length >= 2);
console.log(`test_interact38_dev_overlay: ${n} passed`);
