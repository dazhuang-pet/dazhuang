// interact.35：抛飞左右墙按可见像素边缘反弹，不按透明整窗包围盒
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { visibleThrowEdges, resolveThrowWallX } from '../src/js/shared/throw_wall.js';
let n = 0; const ok = (name, c) => { assert(c, name); n++; };
const near = (a, b, e = 0.6) => Math.abs(a - b) < e;

// 真实素材：fall.webp（297×520，可见 x 2..296）锚点 ax=160、s=1.26、
// 画布 600 宽 anchorX=284 → 合成可见 x 82.4..455.4，比例盒如下
const fallBox = { x: 82.4 / 600, y: 0, w: 373 / 600, h: 1 };
// 窗口布局示例：旋转留白 padL=50、baseW=420、整窗 520，显示缩放 1.5
const e = visibleThrowEdges({ box: fallBox, padL: 50, baseW: 420, winW: 520, scale: 1.5 });
ok('可见左缘含 pad+缩放', near(e.left, (50 + fallBox.x * 420) * 1.5));
ok('可见右缘含 pad+缩放', near(e.right, (50 + (fallBox.x + fallBox.w) * 420) * 1.5));
ok('可见宽小于整窗', e.width < 520 * 1.5 - 200);

// 左墙：透明边已出屏但可见像素未碰墙 → 不弹；可见碰墙才弹且贴墙
const workX = 0, workW = 1920;
let r = resolveThrowWallX({ x: -100, vx: -800, left: e.left, right: e.right, workX, workW });
ok('左透明边出屏不弹', !r.bounced && r.x === -100 && r.vx === -800);
r = resolveThrowWallX({ x: -e.left - 30, vx: -800, left: e.left, right: e.right, workX, workW });
ok('左可见碰墙才弹', r.bounced && near(r.x + e.left, 0) && r.vx === 400);
// 右墙同理
r = resolveThrowWallX({ x: workW - 520 * 1.5 + 100, vx: 800, left: e.left, right: e.right, workX, workW });
ok('右透明边出屏不弹', !r.bounced && r.vx === 800);
r = resolveThrowWallX({ x: workW - e.right + 30, vx: 800, left: e.left, right: e.right, workX, workW });
ok('右可见碰墙才弹', r.bounced && near(r.x + e.right, workW) && r.vx === -400);
// 与旧整窗判定落点差 = 透明边宽（左约161px、右约227px @1.5缩放）
ok('左落点差=透明边', near(0 - (-e.left), e.left) && e.left > 150);
ok('右落点差=透明边', near((workW - e.right) - (workW - 520 * 1.5), 520 * 1.5 - e.right) && 520 * 1.5 - e.right > 200);

// flip/自加图：盒已含变换，左右不对称照样成立（人物贴右、左侧大透明）
const flip = visibleThrowEdges({ box: { x: 0.55, y: 0, w: 0.4, h: 1 }, padL: 0, baseW: 400, winW: 400, scale: 1 });
ok('flip 盒左缘', near(flip.left,220) && near(flip.right,380));
r = resolveThrowWallX({ x: -200, vx: -500, left: flip.left, right: flip.right, workX, workW });
ok('flip 左透明区不弹', !r.bounced);

// 无盒/坏盒回退整窗旧行为；邻屏接缝不弹；超宽以可见中心判定
const fb = visibleThrowEdges({ box: null, padL: 50, baseW: 420, winW: 520, scale: 1.5 });
ok('无盒回退整窗', fb.left === 0 && fb.right === 780);
r = resolveThrowWallX({ x: -30, vx: -800, left: e.left, right: e.right, workX, workW, hasLeft: true });
ok('左邻屏不弹', !r.bounced);
r = resolveThrowWallX({ x: -1200, vx: -800, left: 100, right: 2100, workX, workW });
ok('超宽可见中心越界弹', r.bounced && r.vx === 400);

// 接线：physics 用当前动作盒+并集混合，上下/落地未动
const phys = readFileSync(new URL('../src/js/pet/physics.js', import.meta.url), 'utf8');
ok('physics 接线可见边缘', phys.includes('visibleThrowEdges') && phys.includes('engine.actionContentBox()')
  && phys.includes('engine.unionContentBox()'));
ok('旧整窗左右判定已去', !phys.includes('p.x + pw > mon.work_x + mon.work_w'));
ok('天花板/地板判定保留', phys.includes('const ceiling = mon.work_y - headLine(lay, s)')
  && phys.includes('if (p.y >= floor && !canFallThrough)'));
console.log(`test_interact35_throw_wall: ${n} passed`);
