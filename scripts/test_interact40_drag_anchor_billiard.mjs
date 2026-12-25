// interact.40: 拖拽扩窗防裁切 + 切动作锚点固定 + 移动端台球滑动
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { androidCropRect, unionBoxes } from '../src/js/shared/android_crop.js';
import { visibleOffsets, stepBilliard } from '../src/js/shared/billiard.js';
let n = 0; const ok = (name, c) => { assert(c, name); n++; };
const near = (a, b, eps, name) => { assert(Math.abs(a - b) <= eps, `${name}: ${a} vs ${b}`); n++; };

// ---- 1. 拖拽扩窗：趴姿绿框小，拎起动作盒大，并集裁切完整包住拎起动作 ----
const lay = { W: 300, H: 400, baseW: 300, petH: 340, padL: 0, padT: 0, headroom: 60 };
const prone = { x: 0.25, y: 0.55, w: 0.5, h: 0.35 };       // 趴姿
const drag = { x: 0.15, y: 0.05, w: 0.7, h: 0.85 };        // 拎起挣扎
const cropIdle = androidCropRect({ lay, box: prone });
const cropDrag = androidCropRect({ lay, box: unionBoxes(prone, drag) });
const cropDragOnly = androidCropRect({ lay, box: drag });
ok('拖拽裁切包住拎起动作左', cropDrag.x <= cropDragOnly.x);
ok('拖拽裁切包住拎起动作上', cropDrag.y <= cropDragOnly.y);
ok('拖拽裁切包住拎起动作右', cropDrag.x + cropDrag.w >= cropDragOnly.x + cropDragOnly.w);
ok('拖拽裁切包住拎起动作下', cropDrag.y + cropDrag.h >= cropDragOnly.y + cropDragOnly.h);
ok('静止裁切仍贴趴姿绿框不常态扩大', cropIdle.h < cropDrag.h && cropIdle.y > cropDrag.y);

// ---- 2. 锚点固定：画布原点恒定，裁切变化只改原生窗口位置+平移补偿 ----
// 原生: params = canvas + crop, translation = -crop => 画布像素 p 屏幕位置恒为 canvas+p
const canvas = { x: 500, y: 900 };
const anchorPx = { x: 150, y: 330 }; // 锚点在画布内像素
for (const [name, box] of [['趴姿', prone], ['站姿', { x: 0.3, y: 0.1, w: 0.4, h: 0.8 }],
  ['侧卧', { x: 0.05, y: 0.6, w: 0.9, h: 0.3 }], ['拎起', drag]]) {
  const c = androidCropRect({ lay, box });
  const screenX = (canvas.x + c.x) + (anchorPx.x - c.x);
  const screenY = (canvas.y + c.y) + (anchorPx.y - c.y);
  ok(`${name}锚点屏幕坐标不变`, screenX === canvas.x + anchorPx.x && screenY === canvas.y + anchorPx.y);
}
// 布局轮询不再采纳安卓哨兵坐标
const main = readFileSync(new URL('../src/js/pet/main.js', import.meta.url), 'utf8');
const bridge = readFileSync(new URL('../src/js/bridge.js', import.meta.url), 'utf8');
ok('安卓getLayout坐标为null', (bridge.match(/x: null, y: null/g) || []).length === 2);
ok('轮询只采纳有限坐标', main.includes('Number.isFinite(l.x)') && main.includes('Number.isFinite(l.y)'));
ok('拖拽并集盒裁切接线', main.includes("for (const slot of ['drag', 'throwFly', 'throwLand'])"));
ok('裁切不再拖拽冻结', !/!S\.dragging && !S\.phys\s*\n\s*&& !S\.ring/.test(main));
ok('即时裁切函数', main.includes('export function updateAndroidCropNow()'));

// ---- 3. 台球滑动 ----
const bounds = { x: 0, y: 0, w: 1080, h: 2400 };
const off = visibleOffsets(lay, prone, 1); // left75 top247 right225 bottom366
ok('可见偏移左', off.left === 75); ok('可见偏移右', off.right === 225);
// 无重力：纯横向滑，y 不变、vy 不变（除摩擦）
let r = stepBilliard({ x: 400, y: 1000, vx: 800, vy: 0, dt: 0.1, bounds, offsets: off });
near(r.y, 1000, 1e-9, '无重力y不变'); ok('横向前进', r.x > 400 && r.vx < 800 && r.vx > 0);
// 右墙可见边缘反弹：透明边可出屏，可见右缘贴墙
r = stepBilliard({ x: 850, y: 1000, vx: 2000, vy: 0, dt: 0.05, bounds, offsets: off });
ok('右墙反弹vx反向', r.vx < 0 && r.bounced);
ok('可见右缘不出屏', r.x + off.right <= 1080 + 1e-6);
// 左/上/下墙
r = stepBilliard({ x: -60, y: 1000, vx: -2000, vy: 0, dt: 0.05, bounds, offsets: off });
ok('左墙反弹', r.vx > 0 && r.x + off.left >= -1e-6);
r = stepBilliard({ x: 400, y: -230, vx: 0, vy: -2000, dt: 0.05, bounds, offsets: off });
ok('上墙反弹', r.vy > 0 && r.y + off.top >= -1e-6);
r = stepBilliard({ x: 400, y: 2020, vx: 0, vy: 2000, dt: 0.05, bounds, offsets: off });
ok('下墙反弹不落底', r.vy < 0 && r.y + off.bottom <= 2400 + 1e-6);
// 撞角：双轴同时反弹
r = stepBilliard({ x: 850, y: 2020, vx: 2000, vy: 2000, dt: 0.05, bounds, offsets: off });
ok('撞角双反弹', r.vx < 0 && r.vy < 0);
// 高速防穿墙：3200px/s 大步长仍在界内
r = stepBilliard({ x: 400, y: 1000, vx: 3200, vy: 3200, dt: 0.05, bounds, offsets: off });
ok('高速不穿墙', r.x + off.left >= -1e-6 && r.x + off.right <= 1080 + 1e-6
  && r.y + off.top >= -1e-6 && r.y + off.bottom <= 2400 + 1e-6);
// 摩擦停下：模拟到停，位置在界内、总时长有限
let st = { x: 100, y: 100, vx: 1500, vy: 900 };
let t = 0, bounces = 0;
while (t < 20) {
  const s2 = stepBilliard({ ...st, dt: 1 / 60, bounds, offsets: off });
  st = s2; t += 1 / 60; if (s2.bounced) bounces++;
  assert(st.x + off.left >= -1e-6 && st.x + off.right <= 1080 + 1e-6, '全程x界内');
  assert(st.y + off.top >= -1e-6 && st.y + off.bottom <= 2400 + 1e-6, '全程y界内');
  if (s2.stopped) break;
}
ok('摩擦最终停下', st.vx === 0 && st.vy === 0 && t < 20);
ok('滑动中发生反弹', bounces >= 1);
// 阈值以下直接停
r = stepBilliard({ x: 400, y: 1000, vx: 10, vy: 5, dt: 0.016, bounds, offsets: off });
ok('低速停', r.stopped && r.vx === 0);
// 坏数据不抛错
r = stepBilliard({ x: NaN, y: 0, vx: 1, vy: 1, dt: 0.1, bounds, offsets: off });
ok('坏数据原样返回', Number.isNaN(r.x) && !r.stopped);
// 接线：移动端slide分支、桌面重力保留、停下不落底、帮助文案
const phys = readFileSync(new URL('../src/js/pet/physics.js', import.meta.url), 'utf8');
ok('移动端台球分支', phys.includes("phase: 'slide'") && phys.includes('stepBilliard({'));
ok('桌面重力保留', phys.includes('p.vy += GRAVITY * s * dt'));
ok('停下不落底', phys.includes('台球滑动停下：就停在当前位置'));
ok('向下甩不抑制(移动端)', phys.includes('!bridge.isAndroid() && (S.y >= floorUp - 2)'));
ok('抓回清物理', phys.includes('clearPhysicsState();'));
const help = readFileSync(new URL('../src/js/panel/page_help.js', import.meta.url), 'utf8');
ok('帮助台球文案', help.includes('台球滑动') && help.includes('摩擦减速后停在原地'));
console.log(`test_interact40_drag_anchor_billiard: ${n} passed`);
