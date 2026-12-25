// 安卓悬浮窗裁切：窗口收缩到当前动作可见像素包围盒（开发者模式绿框同源同映射），
// 红框（实际挡点击范围）只比绿框多少量边距；气泡/音符/举牌/粒子/特效活跃时临时扩窗。
// 纯函数，坏数据返回 null（调用方回退整窗一轮、下一轮重试），绝不抛错。

const fin = v => Number.isFinite(v);
export const CROP_MARGIN = 4;

// box: actionContentBox 画布比例盒；lay: engine.layout()。
// 映射与 dev_overlay 绿框完全一致：x=padL+box.x*baseW，y=padT+headroom+box.y*petH。
export function visibleBoxRect(lay, box) {
  if (!lay || !fin(lay.W) || !fin(lay.H) || lay.W <= 0 || lay.H <= 0) return null;
  if (!box || ![box.x, box.y, box.w, box.h].every(fin) || box.w <= 0 || box.h <= 0) return null;
  const baseW = fin(lay.baseW) && lay.baseW > 0 ? lay.baseW : lay.W;
  const petH = fin(lay.petH) && lay.petH > 0 ? lay.petH : lay.H;
  const x = (lay.padL || 0) + box.x * baseW;
  const y = (lay.padT || 0) + (lay.headroom || 0) + box.y * petH;
  const cx = Math.max(0, Math.min(lay.W, x));
  const cy = Math.max(0, Math.min(lay.H, y));
  // w/h 与 dev_overlay 绿框同式计算，保证逐值一致；越界再钳到画布内
  let w = Math.max(1, Math.min(lay.W, box.w * baseW));
  let h = Math.max(1, Math.min(lay.H, box.h * petH));
  if (cx + w > lay.W) w = lay.W - cx;
  if (cy + h > lay.H) h = lay.H - cy;
  if (w < 1 || h < 1) return null;
  return { x: cx, y: cy, w, h };
}

export function unionBoxes(a, b) {
  const ok = v => v && [v.x, v.y, v.w, v.h].every(fin) && v.w > 0 && v.h > 0;
  if (!ok(a)) return ok(b) ? b : null;
  if (!ok(b)) return a;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const x2 = Math.max(a.x + a.w, b.x + b.w);
  const y2 = Math.max(a.y + a.h, b.y + b.h);
  return { x, y, w: x2 - x, h: y2 - y };
}

// expand: 气泡/音符/举牌/粒子/特效活跃，临时扩到画布顶+全宽（底部仍贴可见盒），结束收缩。
export function androidCropRect({ lay = null, box = null, expand = false, margin = CROP_MARGIN } = {}) {
  const v = visibleBoxRect(lay, box);
  if (!v) return null;
  const m = fin(margin) && margin >= 0 ? margin : CROP_MARGIN;
  let x = Math.max(0, Math.floor(v.x) - m);
  let y = Math.max(0, Math.floor(v.y) - m);
  let x2 = Math.min(lay.W, Math.ceil(v.x + v.w) + m);
  const y2 = Math.min(lay.H, Math.ceil(v.y + v.h) + m);
  if (expand) { x = 0; y = 0; x2 = lay.W; }
  if (x2 - x < 1 || y2 - y < 1) return null;
  return { x, y, w: x2 - x, h: y2 - y };
}

// 临时扩窗判定：任一画布外溢元素活跃即扩，全部结束自动收缩。
export function cropExpandActive(engine, remind) {
  if (!engine) return false;
  const len = a => Array.isArray(a) && a.length > 0;
  return !!(remind || engine.say || engine.board || engine.osd || engine.portal
    || len(engine.bubbles) || len(engine.notes) || len(engine.particles) || len(engine.fx));
}
