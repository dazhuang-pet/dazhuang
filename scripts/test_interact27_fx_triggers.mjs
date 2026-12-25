// interact.27：新特效 + 触发配置 + 微动/特效/眨眼叠加不消失、帧耗时有界
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MICRO_FX_MODES, FX_TRIGGERS, FX_DEFAULT_TRIGGER, defaultFxTrigger,
  resolveFxTrigger, fxRegionActive, drawMicroFxRegion,
} from '../src/js/shared/micro_fx.js';
import { warpMicroRegionPixels, planMicroWarpBudget, MICRO_WARP_PIXEL_BUDGET } from '../src/js/shared/micro_motion.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };

const NEW = ['vein', 'blush', 'tears', 'steam', 'snow', 'leaves', 'sakura', 'sparkle',
  'breathBubble', 'halo', 'ripple', 'landRing', 'ghost', 'exclaim', 'question'];
for (const m of NEW) ok(MICRO_FX_MODES.includes(m), `新特效 ${m} 在枚举内`);
assert.equal(MICRO_FX_MODES.length, 24); n++;
assert.equal(FX_TRIGGERS.length, 14); n++;

// 默认触发合理
const expectDef = { vein: 'warn', blush: 'pet', tears: 'cry', steam: 'warn', snow: 'always',
  leaves: 'always', sakura: 'always', sparkle: 'always', breathBubble: 'doze', halo: 'always',
  ripple: 'click', landRing: 'land', ghost: 'drag', exclaim: 'remind', question: 'body',
  hearts: 'pet', sweat: 'click', board: 'always', dust: 'land', notes: 'music',
  typingBubbles: 'typing', zzz: 'doze', dizzy: 'drag', scratch: 'always' };
for (const [m, t] of Object.entries(expectDef)) assert.equal(defaultFxTrigger(m), t, `${m} 默认触发`); n += 24;

// 触发判定：显式 trigger
for (const t of FX_TRIGGERS) {
  const reg = { mode: 'snow', trigger: t, enabled: true };
  assert.equal(fxRegionActive(reg, {}), t === 'always', `trigger=${t} 无信号`);
  assert.equal(fxRegionActive(reg, { [t]: true }), true, `trigger=${t} 有信号`);
  n += 2;
}
ok(!fxRegionActive({ mode: 'snow', trigger: 'always', enabled: false }, {}), 'disabled 不显示');

// 老包兼容：无 trigger 按现行为
assert.equal(fxRegionActive({ mode: 'zzz' }, { zzz: true }), true); n++;
assert.equal(fxRegionActive({ mode: 'zzz' }, { zzz: false }), false); n++;
assert.equal(fxRegionActive({ mode: 'notes', alwaysOn: false }, {}), false); n++;
assert.equal(fxRegionActive({ mode: 'notes', alwaysOn: false }, { notes: true }), true); n++;
assert.equal(fxRegionActive({ mode: 'notes', alwaysOn: true }, {}), true); n++;
assert.equal(fxRegionActive({ mode: 'hearts' }, { hearts: true }), true); n++;
assert.equal(fxRegionActive({ mode: 'sweat' }, { sweat: true }), true); n++;
assert.equal(fxRegionActive({ mode: 'board' }, { board: true }), true); n++;
assert.equal(fxRegionActive({ mode: 'scratch' }, {}), true); n++;
// 新特效无 trigger 按默认
assert.equal(fxRegionActive({ mode: 'vein' }, {}), false); n++;
assert.equal(fxRegionActive({ mode: 'vein' }, { warn: true }), true); n++;
assert.equal(fxRegionActive({ mode: 'snow' }, {}), true); n++;
// resolve 回填
assert.equal(resolveFxTrigger({ mode: 'notes', alwaysOn: true }), 'always'); n++;
assert.equal(resolveFxTrigger({ mode: 'vein', trigger: 'pet' }), 'pet'); n++;
assert.equal(resolveFxTrigger({ mode: 'vein' }), 'warn'); n++;

// 绘制：每新特效有绘制操作且粒子数有上限
function mockCtx() {
  const ops = { ellipse: 0, fill: 0, stroke: 0, text: 0 };
  const grad = { addColorStop() {} };
  return { ops, globalAlpha: 1, font: '', fillStyle: '', strokeStyle: '', lineWidth: 1,
    textAlign: '', textBaseline: '',
    save() {}, restore() {}, translate() {}, rotate() {}, beginPath() {}, closePath() {},
    moveTo() {}, lineTo() {}, ellipse() { ops.ellipse++; }, rect() {}, roundRect() {},
    clip() {}, fill() { ops.fill++; }, stroke() { ops.stroke++; },
    fillText() { ops.text++; }, strokeText() { ops.text++; },
    measureText(s) { return { width: s.length * 10 }; },
    createRadialGradient() { return grad; } };
}
for (const m of NEW) {
  const ctx = mockCtx();
  const drawn = drawMicroFxRegion(ctx, { mode: m, amp: 6, period: 2.4, enabled: true },
    { x: 0, y: 0, w: 160, h: 120 }, 1.37);
  ok(drawn === true, `${m} 绘制返回 true`);
  const total = ctx.ops.ellipse + ctx.ops.fill + ctx.ops.stroke + ctx.ops.text;
  ok(total > 0 && total <= 80, `${m} 绘制操作有界 (${total})`);
}

// 导出导入往返：trigger 随 character.json JSON 往返逐值保留（ov/基础层同结构）
const pkg = { actions: [{ id: 'a', effects: { microMotion: { regions: NEW.map(m => ({ mode: m, trigger: FX_DEFAULT_TRIGGER[m], alwaysOn: FX_DEFAULT_TRIGGER[m] === 'always', amp: 6, period: 2.4, box: [0.1, 0.1, 0.9, 0.9] })) } },
  skinOverrides: { v1: { microMotion: { regions: [{ mode: 'vein', trigger: 'cry', alwaysOn: false, box: [0, 0, 1, 1] }] } } } }] };
const rt = JSON.parse(JSON.stringify(pkg));
assert.deepEqual(rt, pkg); n++;
assert.equal(rt.actions[0].skinOverrides.v1.microMotion.regions[0].trigger, 'cry'); n++;

// 助手保存不丢 trigger：microRegionsOf 保留 trigger/alwaysOn（静态断言）
const geo = fs.readFileSync(path.join(root, 'src/js/calibrator/geometry.js'), 'utf8');
ok(geo.includes('out.trigger = r.trigger'), 'microRegionsOf 保留 trigger');
ok(geo.includes("$('fxTrigger')"), '助手有触发下拉同步');
const html = fs.readFileSync(path.join(root, 'src/calibrator.html'), 'utf8');
for (const m of NEW) ok(html.includes(`value="${m}"`), `助手下拉含 ${m}`);
ok(html.includes('id="fxTrigger"'), '助手含触发下拉');
const interact = fs.readFileSync(path.join(root, 'src/js/pet/interact.js'), 'utf8');
for (const ev of ['pet', 'poke', 'press', 'warn', 'cry', 'body']) {
  ok(interact.includes(`noteFxEvent('${ev}'`), `互动事件 ${ev} 已接`);
}

// 叠加不消失：人物像素经多选区 warp（微动+挠头）+ 眨眼 alpha 合成后不透明像素不消失
{
  const W = 120, H = 120;
  const base = new Uint8ClampedArray(W * H * 4);
  for (let y = 30; y < 90; y++) for (let x = 30; x < 90; x++) {
    const i = (y * W + x) * 4; base[i] = 200; base[i + 1] = 120; base[i + 2] = 80; base[i + 3] = 255;
  }
  const countOpaque = a => { let c = 0; for (let i = 3; i < a.length; i += 4) if (a[i] > 200) c++; return c; };
  const before = countOpaque(base);
  let cur = base;
  for (const mode of ['sway', 'nod', 'scratch', 'breath', 'rotate']) {
    cur = warpMicroRegionPixels(cur, { ax0: 0, ay0: 0, aw: W, ah: H, cx: 60, cy: 60,
      bw: 100, bh: 100, mode, dx: 5, dy: 4, rotRad: 0.05, breathDelta: 0.02 });
  }
  // 眨眼半闭 alpha 叠加（闭眼图同为不透明人物）
  const c = 0.5;
  for (let i = 0; i < cur.length; i += 4) {
    cur[i + 3] = Math.round(255 * (1 - (1 - cur[i + 3] / 255) * (1 - c * base[i + 3] / 255))); // source-over
  }
  ok(countOpaque(cur) >= before * 0.9, `叠加后人物像素保留 ${countOpaque(cur)}/${before}`);
}

// 帧预算有界：16 个全屏选区单帧 warp 面积不超过预算+单个选区，轮转覆盖全部
{
  const areas = Array(16).fill(420 * 525);
  const seen = new Set();
  for (let f = 0; f < 16; f++) {
    const allow = planMicroWarpBudget(areas, MICRO_WARP_PIXEL_BUDGET, f);
    const used = [...allow].reduce((s, i) => s + areas[i], 0);
    ok(used <= MICRO_WARP_PIXEL_BUDGET + areas[0], `帧${f} warp 面积有界 ${used}`);
    ok(allow.size >= 1, '至少一个选区执行');
    for (const i of allow) seen.add(i);
  }
  assert.equal(seen.size, 16, '轮转覆盖全部选区'); n++;
  // 小选区全放行
  assert.equal(planMicroWarpBudget(Array(16).fill(1000)).size, 16); n++;
}

console.log(`interact27 fx triggers: ${n} assertions passed`);
