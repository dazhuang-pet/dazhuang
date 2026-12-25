// 移动端台球式滑动（纯函数）：无重力直线滑动，四边按可见像素边缘反射，
// 摩擦指数减速停下。桌面抛飞不走这里。坏数据原样返回，绝不抛错。
import { visibleBoxRect } from './android_crop.js';

const fin = v => Number.isFinite(v);
export const BILLIARD_FRICTION = 0.75;   // 1/s 指数衰减
export const BILLIARD_RESTITUTION = 0.82;
export const BILLIARD_STOP_SPEED = 28;   // 逻辑像素/秒，低于此停下

// 可见像素四边相对画布原点的偏移（物理像素）。无盒/坏盒回退整窗。
export function visibleOffsets(lay, box, scale = 1) {
  const s = fin(scale) && scale > 0 ? scale : 1;
  const W = lay && fin(lay.W) && lay.W > 0 ? lay.W : 0;
  const H = lay && fin(lay.H) && lay.H > 0 ? lay.H : 0;
  const v = visibleBoxRect(lay, box);
  if (!v) return { left: 0, top: 0, right: W * s, bottom: H * s };
  return {
    left: v.x * s, top: v.y * s,
    right: (v.x + v.w) * s, bottom: (v.y + v.h) * s,
  };
}

// 单步台球积分：子步进防高速穿墙，反射用镜像落点（越墙多少弹回多少）。
// bounds 为工作区（物理像素），offsets 为 visibleOffsets。
export function stepBilliard({
  x, y, vx, vy, dt, bounds, offsets,
  friction = BILLIARD_FRICTION,
  restitution = BILLIARD_RESTITUTION,
  stopSpeed = BILLIARD_STOP_SPEED,
} = {}) {
  const bad = ![x, y, vx, vy, dt].every(fin) || dt <= 0
    || !bounds || ![bounds.x, bounds.y, bounds.w, bounds.h].every(fin)
    || bounds.w <= 0 || bounds.h <= 0
    || !offsets || ![offsets.left, offsets.top, offsets.right, offsets.bottom].every(fin)
    || offsets.right <= offsets.left || offsets.bottom <= offsets.top;
  if (bad) return { x, y, vx, vy, bounced: false, stopped: false };
  const rest = fin(restitution) ? Math.min(1, Math.max(0, restitution)) : BILLIARD_RESTITUTION;
  const fric = fin(friction) && friction >= 0 ? friction : BILLIARD_FRICTION;
  const stop = fin(stopSpeed) && stopSpeed > 0 ? stopSpeed : BILLIARD_STOP_SPEED;
  const minX = bounds.x - offsets.left;
  const maxX = bounds.x + bounds.w - offsets.right;
  const minY = bounds.y - offsets.top;
  const maxY = bounds.y + bounds.h - offsets.bottom;
  let bounced = false;
  // 可见范围比工作区还大：居中钉住该轴，不震荡不穿墙
  const pinX = maxX < minX, pinY = maxY < minY;
  if (pinX) { x = (minX + maxX) / 2; vx = 0; }
  if (pinY) { y = (minY + maxY) / 2; vy = 0; }
  const speed = Math.hypot(vx, vy);
  const span = Math.max(8, Math.min(offsets.right - offsets.left, offsets.bottom - offsets.top) / 2);
  const steps = Math.max(1, Math.min(64, Math.ceil((speed * dt) / span)));
  const h = dt / steps;
  for (let i = 0; i < steps; i++) {
    if (!pinX) x += vx * h;
    if (!pinY) y += vy * h;
    if (!pinX && x < minX) { x = 2 * minX - x; vx = Math.abs(vx) * rest; bounced = true; }
    else if (!pinX && x > maxX) { x = 2 * maxX - x; vx = -Math.abs(vx) * rest; bounced = true; }
    if (!pinY && y < minY) { y = 2 * minY - y; vy = Math.abs(vy) * rest; bounced = true; }
    else if (!pinY && y > maxY) { y = 2 * maxY - y; vy = -Math.abs(vy) * rest; bounced = true; }
    // 镜像后仍越界（极端速度/窄区）：钳回墙面
    if (!pinX) x = Math.min(maxX, Math.max(minX, x));
    if (!pinY) y = Math.min(maxY, Math.max(minY, y));
  }
  const decay = Math.exp(-fric * dt);
  vx *= decay; vy *= decay;
  let stopped = false;
  if (Math.hypot(vx, vy) < stop) { vx = 0; vy = 0; stopped = true; }
  return { x, y, vx, vy, bounced, stopped };
}
