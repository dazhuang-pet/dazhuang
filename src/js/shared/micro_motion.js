// 共享微动变形算法（Engine 实时渲染与 Calibrator 预览共用唯一实现）
// 核心约束：边界像素位移严格归零（pinEnv），选区内部双线性预乘 Alpha 采样，无硬切缝隙。

import { clamp } from './math.js';

/**
 * 四边严格归零的余弦平滑窗：
 * t <= 0 或 t >= 1 时返回 0，保证选区边界像素与外部像素 1:1 无缝衔接。
 */
export function pinEnv(t, edge = 0.22) {
  if (t <= 0 || t >= 1) return 0;
  if (t < edge) return 0.5 * (1 - Math.cos((t / edge) * Math.PI));
  if (t > 1 - edge) return 0.5 * (1 - Math.cos(((1 - t) / edge) * Math.PI));
  return 1;
}

/**
 * 计算旋转 OBB 在画布坐标系中的紧包围 AABB。
 */
export function computeRotatedAABB(cx, cy, w, h, cosA, sinA, maxW, maxH) {
  const halfW = w * 0.5;
  const halfH = h * 0.5;
  const extX = Math.abs(halfW * cosA) + Math.abs(halfH * sinA);
  const extY = Math.abs(halfW * sinA) + Math.abs(halfH * cosA);
  const ax0 = clamp(Math.floor(cx - extX), 0, maxW - 2);
  const ay0 = clamp(Math.floor(cy - extY), 0, maxH - 2);
  const ax1 = clamp(Math.ceil(cx + extX), ax0 + 2, maxW);
  const ay1 = clamp(Math.ceil(cy + extY), ay0 + 2, maxH);
  return { ax0, ay0, ax1, ay1, aw: ax1 - ax0, ah: ay1 - ay0 };
}

/**
 * 对给定 AABB 像素缓冲区执行边界固定微动变形（纯函数，可在 Node.js 直接单测）。
 * @param {Uint8ClampedArray} src - 源 RGBA 数据（aw * ah * 4）
 * @param {object} params
 * @returns {Uint8ClampedArray} 变形后的 RGBA 数据
 */
export function warpMicroRegionPixels(src, {
  ax0, ay0, aw, ah,
  cx, cy, bw, bh,
  cosA = 1, sinA = 0,
  mode = 'sway',
  dx = 0, dy = 0,
  rotRad = 0, breathDelta = 0,
  nodTopHinge = false,
  edge = 0.22,
}) {
  const out = new Uint8ClampedArray(src);
  const halfW = bw * 0.5;
  const halfH = bh * 0.5;
  for (let y = 0; y < ah; y++) {
    const py = ay0 + y + 0.5 - cy;
    for (let x = 0; x < aw; x++) {
      const px = ax0 + x + 0.5 - cx;
      const lx = px * cosA + py * sinA;
      const ly = -px * sinA + py * cosA;
      const u = (lx + halfW) / bw;
      const v = (ly + halfH) / bh;
      if (u <= 0 || u >= 1 || v <= 0 || v >= 1) continue;
      const win = pinEnv(u, edge) * pinEnv(v, edge);
      if (win <= 0) continue;

      let slx = lx;
      let sly = ly;
      if (mode === 'rotate') {
        const theta = -rotRad * win;
        const cr = Math.cos(theta);
        const sr = Math.sin(theta);
        slx = lx * cr - ly * sr;
        sly = lx * sr + ly * cr;
      } else if (mode === 'breath') {
        const sc = Math.max(0.25, 1 + breathDelta * win);
        slx = lx / sc;
      } else {
        const dir = mode === 'scratch' ? 1.0 : ((mode === 'sway' || nodTopHinge) ? (0.25 + 0.75 * v) : (0.25 + 0.75 * (1 - v)));
        const k = dir * win;
        slx = lx - dx * k;
        sly = ly - dy * k;
      }

      const spx = slx * cosA - sly * sinA + cx - ax0 - 0.5;
      const spy = slx * sinA + sly * cosA + cy - ay0 - 0.5;
      const fx = clamp(spx, 0, aw - 1);
      const fy = clamp(spy, 0, ah - 1);
      const xa = Math.floor(fx);
      const ya = Math.floor(fy);
      const xb = Math.min(aw - 1, xa + 1);
      const yb = Math.min(ah - 1, ya + 1);
      const tx = fx - xa;
      const ty = fy - ya;
      const i00 = (ya * aw + xa) * 4;
      const i10 = (ya * aw + xb) * 4;
      const i01 = (yb * aw + xa) * 4;
      const i11 = (yb * aw + xb) * 4;
      const w00 = (1 - tx) * (1 - ty) * (src[i00 + 3] / 255);
      const w10 = tx * (1 - ty) * (src[i10 + 3] / 255);
      const w01 = (1 - tx) * ty * (src[i01 + 3] / 255);
      const w11 = tx * ty * (src[i11 + 3] / 255);
      const aSum = w00 + w10 + w01 + w11;
      const di = (y * aw + x) * 4;
      if (aSum <= 1e-4) {
        out[di] = out[di + 1] = out[di + 2] = out[di + 3] = 0;
      } else {
        out[di] = Math.round((src[i00] * w00 + src[i10] * w10 + src[i01] * w01 + src[i11] * w11) / aSum);
        out[di + 1] = Math.round((src[i00 + 1] * w00 + src[i10 + 1] * w10 + src[i01 + 1] * w01 + src[i11 + 1] * w11) / aSum);
        out[di + 2] = Math.round((src[i00 + 2] * w00 + src[i10 + 2] * w10 + src[i01 + 2] * w01 + src[i11 + 2] * w11) / aSum);
        out[di + 3] = Math.round(clamp(aSum, 0, 1) * 255);
      }
    }
  }
  return out;
}

/**
 * 在 2D Canvas 上直接应用一个自定义微动区域变形。
 */
export function applyMicroRegionToCanvas(ctx, canvasW, canvasH, {
  bx0, by0, bx1, by1,
  angleDeg = 0,
  mode = 'sway',
  rawAmp = 6,
  ampPx = 6,
  sVal = 0,
  nodTopHinge = false,
  quantizeTranslation = false,
}) {
  const bw = Math.max(4, Math.round(bx1 - bx0));
  const bh = Math.max(4, Math.round(by1 - by0));
  if (bx1 <= 0 || by1 <= 0 || bx0 >= canvasW || by0 >= canvasH) return;

  const scratchActive = mode === 'scratch' ? (0.5 + 0.5 * Math.sin(sVal * Math.PI)) : 0;
  const scratchPh = sVal * Math.PI * 10;
  const dx = mode === 'sway'
    ? (quantizeTranslation ? Math.round(ampPx * sVal) : ampPx * sVal)
    : (mode === 'scratch' ? ampPx * 0.85 * scratchActive * Math.sin(scratchPh) : 0);
  const dy = mode === 'nod'
    ? (quantizeTranslation ? Math.round(ampPx * sVal) : ampPx * sVal)
    : (mode === 'scratch' ? ampPx * 0.65 * scratchActive * (Math.cos(scratchPh) - 1) : 0);
  const rotRad = mode === 'rotate' ? (rawAmp * sVal * Math.PI / 180) : 0;
  const breathDelta = mode === 'breath' ? (0.03 * sVal * Math.min(4, rawAmp / 4)) : 0;

  if (mode === 'sway' || mode === 'nod' || mode === 'scratch') {
    if (Math.abs(dx) < 1e-4 && Math.abs(dy) < 1e-4) return;
  } else if (Math.abs(sVal) < 1e-4) {
    return;
  }

  const cx = (bx0 + bx1) * 0.5;
  const cy = (by0 + by1) * 0.5;
  const hasRot = Math.abs(angleDeg) >= 0.25;
  const rad = angleDeg * Math.PI / 180;
  const cosA = hasRot ? Math.cos(rad) : 1;
  const sinA = hasRot ? Math.sin(rad) : 0;

  const { ax0, ay0, aw, ah } = computeRotatedAABB(cx, cy, bw, bh, cosA, sinA, canvasW, canvasH);
  if (aw < 4 || ah < 4) return;

  const srcImg = ctx.getImageData(ax0, ay0, aw, ah);
  const out = warpMicroRegionPixels(srcImg.data, {
    ax0, ay0, aw, ah,
    cx, cy, bw, bh,
    cosA, sinA,
    mode, dx, dy, rotRad, breathDelta,
    nodTopHinge,
  });
  ctx.putImageData(new ImageData(out, aw, ah), ax0, ay0);
}

/**
 * 微动 warp 帧预算：按选区面积轮转分配，超预算的选区本帧跳过（下一帧轮到），
 * 保证选区再多单帧逐像素耗时有界、人物底图始终先画不被拖没。
 * areas: 各选区像素面积；返回本帧允许 warp 的下标集合。
 */
export const MICRO_WARP_PIXEL_BUDGET = 900000;
export function planMicroWarpBudget(areas, budget = MICRO_WARP_PIXEL_BUDGET, startIdx = 0) {
  const n = Array.isArray(areas) ? areas.length : 0;
  const allow = new Set();
  if (!n) return allow;
  let used = 0;
  for (let k = 0; k < n; k++) {
    const i = (((startIdx + k) % n) + n) % n;
    const a = Math.max(0, Number(areas[i]) || 0);
    if (allow.size && used + a > budget) continue;
    allow.add(i); used += a;
  }
  return allow;
}
