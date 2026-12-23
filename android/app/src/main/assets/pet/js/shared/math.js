// 共享基础数学、颜色与参考画布归一化工具（Windows / macOS / Android 通用）

export const nowSec = () => performance.now() / 1000;
export const rand = (a, b) => a + Math.random() * (b - a);
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const ease = t => t * t * (3 - 2 * t);

export function normDeg(deg) {
  let d = Number(deg) || 0;
  d = ((d + 180) % 360 + 360) % 360 - 180;
  return Math.round(d * 10) / 10;
}

// 当前状态镜像：帧变换 M = R(rot)·diag(fx, fy)（绕锚点，fx/fy=±1）。
// 按当前显示状态做屏幕水平镜像 Sx·M = R(-rot)·diag(-fx, fy)，
// 垂直镜像 Sy·M = R(-rot)·diag(fx, -fy)：翻转对应 flip 的同时旋转角取反，
// 锚点位置不变；只翻 flip 不改角度是按原图方向镜像，旋转后朝向不对。
export function mirrorFrameTransform(cur, axis) {
  const rot = normDeg(-(Number(cur && cur.rot) || 0));
  return {
    rot,
    flipX: axis === 'x' ? !(cur && cur.flipX) : !!(cur && cur.flipX),
    flipY: axis === 'y' ? !(cur && cur.flipY) : !!(cur && cur.flipY),
  };
}

// 左侧缩略图与画布状态同步：CSS transform 与画布变换同序
// M = R(rot)·diag(fx, fy)·s；缩略图框固定，s 钳制在可视范围防溢出
export function thumbTransformCss(f) {
  const rot = Number(f && f.rot) || 0;
  const s = Number.isFinite(Number(f && f.s)) && Number(f.s) > 0 ? Number(f.s) : 1;
  const k = Math.min(1.4, Math.max(0.45, s));
  const fx = (f && f.flipX ? -1 : 1) * k;
  const fy = (f && f.flipY ? -1 : 1) * k;
  const fmt = v => Math.round(v * 1000) / 1000;
  return `rotate(${fmt(rot)}deg) scale(${fmt(fx)}, ${fmt(fy)})`;
}

// 右侧坐姿预览视口包围盒：以标准画布与默认动作参考包围盒为基准，
// 与当前选中动作无关。调用方须冻结 refBounds（按角色/变体缓存），
// 否则默认动作（无叠影）与其它动作（有叠影）切换时包围盒变化，
// fit 缩放与纵向偏移随之跳变，落地锚点屏幕坐标不基准。
export function seatPreviewBounds(cv, refBounds, shelfMargin) {
  let bx0 = 0, by0 = 0, bx1 = cv.width, by1 = Math.max(cv.height || 0, cv.anchorY);
  if (refBounds) {
    bx0 = Math.min(bx0, refBounds.x0); by0 = Math.min(by0, refBounds.y0);
    bx1 = Math.max(bx1, refBounds.x1); by1 = Math.max(by1, refBounds.y1);
  }
  const halfW = Math.max(140, cv.anchorX - bx0, bx1 - cv.anchorX);
  bx0 = cv.anchorX - halfW;
  bx1 = cv.anchorX + halfW;
  by1 = Math.max(by1, cv.anchorY + shelfMargin);
  return { bx0, by0, bx1, by1, bw: Math.max(1, bx1 - bx0), bh: Math.max(1, by1 - by0) };
}

// 预览几何：包围盒居中 + fit/固定缩放，落地锚点屏幕坐标由此导出
export function seatPreviewGeom(cv, bounds, rawPW, rawPH, pan, fit, zoom) {
  const availW = Math.max(120, rawPW - 28);
  const availH = Math.max(120, rawPH - 28);
  const scale = fit ? Math.min(availW / bounds.bw, availH / bounds.bh) : (380 / cv.width) * zoom;
  const ox = rawPW * 0.5 + pan.panX - (bounds.bx0 + bounds.bw * 0.5) * scale;
  const oy = rawPH * 0.5 + pan.panY - (bounds.by0 + bounds.bh * 0.5) * scale;
  return { scale, ox, oy, ax: ox + cv.anchorX * scale, ay: oy + cv.anchorY * scale };
}

export function rgbToHex([r, g, b]) {
  return '#' + [r, g, b].map(v => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('');
}

export function hexToRgb(hex) {
  const m = String(hex || '').replace('#', '').match(/^([0-9a-f]{6})$/i);
  if (!m) return [255, 255, 255];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

export function sourceWidth(src) {
  return (src && (src.naturalWidth || src.videoWidth || src.width)) || 1;
}

export function sourceHeight(src) {
  return (src && (src.naturalHeight || src.videoHeight || src.height)) || 1;
}

/**
 * 将素材规范到标定参考画布尺寸（宽高比不一致时 letterbox 居中），
 * 并在结果 canvas._norm 上记录映射参数，供锚点/眼位/微动框同变换映射。
 */
export function normalizeRefCanvas(src, refSize) {
  if (!Array.isArray(refSize) || refSize.length < 2) return src;
  const rw = Math.round(Number(refSize[0]) || 0);
  const rh = Math.round(Number(refSize[1]) || 0);
  if (rw <= 0 || rh <= 0) return src;
  const iw = sourceWidth(src);
  const ih = sourceHeight(src);
  if (iw === rw && ih === rh) return src;
  const k = Math.min(rw / iw, rh / ih);
  const dw = Math.max(1, Math.round(iw * k));
  const dh = Math.max(1, Math.round(ih * k));
  const c = makeCanvas(rw, rh);
  const cx = c.getContext('2d', { willReadFrequently: true });
  cx.imageSmoothingEnabled = true;
  cx.imageSmoothingQuality = 'high';
  const dx = Math.round((rw - dw) / 2);
  const dy = Math.round((rh - dh) / 2);
  cx.drawImage(src, 0, 0, iw, ih, dx, dy, dw, dh);
  c._norm = { dx, dy, dw, dh, rw, rh };
  return c;
}

export function normPt(src, x, y) {
  const n = src && src._norm;
  if (!n) return [x, y];
  return [n.dx + x * n.dw / n.rw, n.dy + y * n.dh / n.rh];
}

export function normBox(src, box) {
  if (!Array.isArray(box) || box.length < 4) return box;
  const [x0, y0] = normPt(src, box[0], box[1]);
  const [x1, y1] = normPt(src, box[2], box[3]);
  const hasDeg = box.length >= 5 && Number.isFinite(Number(box[4]));
  const hasGrp = box.length >= 6 && Number.isFinite(Number(box[5])) && Math.round(Number(box[5])) > 0;
  if (hasGrp) return [x0, y0, x1, y1, hasDeg ? Number(box[4]) : 0, Math.max(0, Math.min(3, Math.round(Number(box[5]))))];
  return hasDeg ? [x0, y0, x1, y1, Number(box[4])] : [x0, y0, x1, y1];
}

export function normBoxes(src, boxes) {
  return Array.isArray(boxes) ? boxes.map(b => normBox(src, b)) : boxes;
}
