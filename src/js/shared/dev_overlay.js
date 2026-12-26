// 开发者模式：覆盖范围可视化（纯函数+绘制，零 DOM 事件，不吃点击）
// 红框/红斜纹 = 窗口（安卓为裁切后实际窗口）覆盖范围，即会挡点击的范围；
// 绿框 = 当前动作人物可见像素包围盒。只画在桌宠画布上，不改裁切/穿透/拖拽。

export function devOverlayOn(pet) {
  return !!(pet && pet.dev_overlay);
}

const fin = v => Number.isFinite(v);

// crop: 安卓裁切矩形（画布逻辑坐标）或 null（整窗）；lay: engine.layout()；
// box: actionContentBox 画布比例盒或 null。返回逻辑坐标矩形，坏数据回退整窗/无可见框，绝不抛错。
export function devOverlayRects({ crop = null, lay = null, box = null } = {}) {
  const W = lay && fin(lay.W) && lay.W > 0 ? lay.W : 0;
  const H = lay && fin(lay.H) && lay.H > 0 ? lay.H : 0;
  if (!W || !H) return null;
  let win = { x: 0, y: 0, w: W, h: H };
  if (crop && [crop.x, crop.y, crop.w, crop.h].every(fin) && crop.w > 0 && crop.h > 0) {
    const x = Math.max(0, Math.min(W, crop.x));
    const y = Math.max(0, Math.min(H, crop.y));
    win = {
      x, y,
      w: Math.max(1, Math.min(W - x, crop.w)),
      h: Math.max(1, Math.min(H - y, crop.h)),
    };
  }
  let visible = null;
  if (box && [box.x, box.y, box.w, box.h].every(fin) && box.w > 0 && box.h > 0) {
    const baseW = fin(lay.baseW) && lay.baseW > 0 ? lay.baseW : W;
    const petH = fin(lay.petH) && lay.petH > 0 ? lay.petH : H;
    const x = (lay.padL || 0) + box.x * baseW;
    const y = (lay.padT || 0) + (lay.headroom || 0) + box.y * petH;
    visible = {
      x: Math.max(0, Math.min(W, x)),
      y: Math.max(0, Math.min(H, y)),
      w: Math.max(1, Math.min(W, box.w * baseW)),
      h: Math.max(1, Math.min(H, box.h * petH)),
    };
  }
  return { window: win, visible };
}

function label(ctx, text, x, y, bg, s) {
  const fs = Math.max(10, 11 * s);
  ctx.font = `bold ${fs}px sans-serif`;
  const tw = ctx.measureText(text).width;
  const pad = 3 * s;
  ctx.fillStyle = bg;
  ctx.fillRect(x, y, tw + pad * 2, fs + pad * 2);
  ctx.fillStyle = '#fff';
  ctx.textBaseline = 'top';
  ctx.fillText(text, x + pad, y + pad);
}

// scale: 画布位图/逻辑坐标比（dpr）。绘制不拦截任何指针事件（无 DOM 叠加层）。
export function drawDevOverlay(ctx, rects, scale = 1) {
  if (!ctx || !rects || !rects.window) return false;
  const s = fin(scale) && scale > 0 ? scale : 1;
  const w = rects.window;
  const v = rects.visible;
  // 可见框与窗口的交集：红底/斜纹只铺在"窗口内、可见框外"，人物本体不被半透明色覆盖
  let vv = null;
  if (v) {
    const x0 = Math.max(w.x, v.x), y0 = Math.max(w.y, v.y);
    const x1 = Math.min(w.x + w.w, v.x + v.w), y1 = Math.min(w.y + w.h, v.y + v.h);
    if (x1 > x0 && y1 > y0) vv = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  ctx.save();
  ctx.scale(s, s);
  // 窗口覆盖：半透明红底 + 红斜纹，只画在可见框外的挡点击区域（evenodd 挖空人物本体）
  ctx.beginPath();
  ctx.rect(w.x, w.y, w.w, w.h);
  if (vv) ctx.rect(vv.x, vv.y, vv.w, vv.h);
  ctx.clip('evenodd');
  ctx.fillStyle = 'rgba(255,48,48,0.16)';
  ctx.fillRect(w.x, w.y, w.w, w.h);
  ctx.beginPath();
  ctx.rect(w.x, w.y, w.w, w.h);
  ctx.clip();
  ctx.strokeStyle = 'rgba(255,48,48,0.45)';
  ctx.lineWidth = 1;
  const step = 14;
  ctx.beginPath();
  for (let d = -w.h; d < w.w + w.h; d += step) {
    ctx.moveTo(w.x + d, w.y + w.h);
    ctx.lineTo(w.x + d + w.h, w.y);
  }
  ctx.stroke();
  ctx.restore();
  ctx.save();
  ctx.scale(s, s);
  // 可见像素包围盒：只描边不填充，人物本体保持原色不被染绿
  if (v) {
    ctx.strokeStyle = '#00c878';
    ctx.lineWidth = 2;
    ctx.strokeRect(v.x + 1, v.y + 1, Math.max(1, v.w - 2), Math.max(1, v.h - 2));
  }
  ctx.strokeStyle = '#ff3030';
  ctx.lineWidth = 2;
  ctx.strokeRect(w.x + 1, w.y + 1, Math.max(1, w.w - 2), Math.max(1, w.h - 2));
  label(ctx, '窗口/挡点击', w.x + 2, w.y + 2, 'rgba(200,30,30,0.9)', 1);
  if (v) label(ctx, '可见', v.x + 2, Math.max(w.y + 2, v.y + 2), 'rgba(0,140,85,0.9)', 1);
  ctx.restore();
  return true;
}
