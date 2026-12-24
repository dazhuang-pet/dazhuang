// 共享微动特效定义与纯渲染器（零 DOM 依赖）
// 所有特效直接作为 micro 选区类型存在，与 #editCanvas / #seatCanvas / 运行时共享同一套 [x0,y0,x1,y1] 选框坐标

import { clamp } from './math.js';
import { FONT_STACK, NOTE_COLORS, NOTE_GLYPHS } from '../engine/constants.js';

export const MICRO_DEFORM_MODES = ['sway', 'nod', 'rotate', 'breath'];
export const MICRO_OVERLAY_FX_MODES = ['zzz', 'dizzy', 'typingBubbles', 'notes', 'dust', 'board', 'hearts', 'sweat'];
export const MICRO_TRIGGERED_FX_MODES = ['dizzy', 'typingBubbles', 'notes', 'dust', 'board', 'hearts', 'sweat'];
export const MICRO_FX_MODES = [...MICRO_OVERLAY_FX_MODES, 'scratch'];
export const ALL_MICRO_MODES = [...MICRO_DEFORM_MODES, ...MICRO_FX_MODES];

export const MICRO_MODE_LABELS = {
  sway: '左右摆',
  nod: '上下点头',
  rotate: '旋转',
  breath: '呼吸',
  zzz: '犯困 Zzz',
  dizzy: '头晕星星',
  typingBubbles: '打字气泡',
  notes: '音符组',
  dust: '落地灰尘',
  board: '提醒牌',
  scratch: '挠头',
  hearts: '冒爱心',
  sweat: '点击出汗',
};

export function isMicroFxMode(mode) {
  return MICRO_FX_MODES.includes(mode);
}

export function isMicroOverlayFxMode(mode) {
  return MICRO_OVERLAY_FX_MODES.includes(mode);
}

export function isMicroTriggeredFxMode(mode) {
  return MICRO_TRIGGERED_FX_MODES.includes(mode);
}

export function isMicroScratchMode(mode) {
  return mode === 'scratch';
}

const NOTE_REL_SPOTS = [
  [-0.36, 0.34], [-0.44, -0.06], [-0.24, -0.34],
  [0.24, -0.34], [0.44, -0.06], [0.36, 0.34],
];

function starPath(ctx, cx, cy, s) {
  const a = 0.34 * s;
  ctx.beginPath();
  ctx.moveTo(cx, cy - s); ctx.lineTo(cx + a, cy);
  ctx.lineTo(cx, cy + s); ctx.lineTo(cx - a, cy);
  ctx.closePath(); ctx.fill();
  ctx.beginPath();
  ctx.moveTo(cx - s, cy); ctx.lineTo(cx, cy + a);
  ctx.lineTo(cx + s, cy); ctx.lineTo(cx, cy - a);
  ctx.closePath(); ctx.fill();
}

/**
 * 在指定选框矩形 rect={x,y,w,h}（画布像素坐标，允许任意超出图片范围）内绘制对应的微动特效。
 * 参数 amp / period 直接复用 micro 选区字段：
 *   - period 控制循环周期（秒），默认 2.0~3.0s
 *   - amp    控制视觉幅值/字号倍率（默认 6 对应 1.0×，范围无硬性小上限）
 */
/**
 * 绘制标牌文本：未超宽时静态居中，超宽时在裁剪矩形内平滑横向循环跑马灯滚动。
 * 返回 true 表示正在滚动（需要持续重绘），false 表示静态显示。
 */
export function drawBoardTextMarquee(ctx, text, cx, cy, maxW, innerH, now = 0, opts = {}) {
  const s = String(text == null ? '' : text);
  if (!s) return false;
  const safeMaxW = Math.max(8, Number(maxW) || 8);
  const safeH = Math.max(8, Number(innerH) || 16);
  const measured = ctx.measureText ? Number(ctx.measureText(s).width) : 0;
  if (!Number.isFinite(measured) || measured <= safeMaxW) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(s, cx, cy);
    return false;
  }
  const gap = Math.max(24, safeMaxW * 0.28);
  const span = measured + gap;
  const speed = Math.max(16, Number(opts.speed) || 44);
  const offset = (((Number(now) || 0) * speed) % span + span) % span;
  const left = cx - safeMaxW * 0.5;
  const top = cy - safeH * 0.5;
  ctx.save();
  ctx.beginPath();
  ctx.rect(left, top, safeMaxW, safeH);
  if (ctx.clip) ctx.clip();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(s, left - offset, cy);
  ctx.fillText(s, left - offset + span, cy);
  ctx.restore();
  return true;
}

export function drawMicroFxRegion(ctx, reg, rect, now, opts = {}) {
  if (!reg || reg.enabled === false || !rect) return false;
  const mode = reg.mode;
  if (!isMicroOverlayFxMode(mode)) return false;

  const w = Math.max(4, Math.abs(Number(rect.w) || 0));
  const h = Math.max(4, Math.abs(Number(rect.h) || 0));
  const x = Number(rect.x) || 0;
  const y = Number(rect.y) || 0;
  const cx = x + w * 0.5;
  const cy = y + h * 0.5;
  const ampMul = clamp((Number.isFinite(Number(reg.amp)) && Number(reg.amp) > 0 ? Number(reg.amp) : 6) / 6, 0.25, 8.0);
  const period = clamp(Number.isFinite(Number(reg.period)) && Number(reg.period) > 0 ? Number(reg.period) : 2.4, 0.3, 30.0);
  const deg = Number.isFinite(Number(reg.angle)) ? Number(reg.angle) : 0;

  ctx.save();
  if (Math.abs(deg) > 0.01) {
    ctx.translate(cx, cy);
    ctx.rotate(deg * Math.PI / 180);
    ctx.translate(-cx, -cy);
  }

  if (mode === 'zzz') {
    const baseSize = Math.max(8, Math.min(w, h) * 0.42 * ampMul);
    for (let i = 0; i < 3; i++) {
      const p = (((now / period) + i / 3) % 1 + 1) % 1;
      const alpha = p < 0.15 ? p / 0.15 : (p > 0.7 ? (1 - p) / 0.3 : 1);
      const size = Math.max(8, Math.round(baseSize * (0.65 + 0.55 * p)));
      const zx = x + w * (0.25 + 0.50 * p) + Math.sin(p * 6 + i) * w * 0.06;
      const zy = y + h * (0.85 - 0.70 * p);
      ctx.globalAlpha = clamp(alpha * 0.94, 0, 1);
      ctx.font = `800 ${size}px ${FONT_STACK}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = Math.max(2, size * 0.18);
      ctx.strokeStyle = 'rgba(38,48,66,0.9)';
      ctx.strokeText('Z', zx, zy);
      ctx.fillStyle = 'rgb(190,225,255)';
      ctx.fillText('Z', zx, zy);
    }
  } else if (mode === 'dizzy') {
    const rx = w * 0.42;
    const ry = h * 0.34;
    const speed = (Math.PI * 2) / period;
    const baseStar = Math.max(4, Math.min(w, h) * 0.18 * ampMul);
    for (let i = 0; i < 3; i++) {
      const a = now * speed + (i * Math.PI * 2) / 3;
      const sx = cx + Math.cos(a) * rx;
      const sy = cy + Math.sin(a) * ry;
      const twinkle = 0.75 + 0.25 * Math.sin(a * 2.3 + i);
      ctx.globalAlpha = clamp(0.92 * twinkle, 0, 1);
      ctx.fillStyle = 'rgb(255,214,88)';
      starPath(ctx, sx, sy, baseStar * (0.85 + 0.25 * Math.sin(a * 3)));
    }
  } else if (mode === 'typingBubbles') {
    const sample = ['A', 'S', 'D', 'K'];
    const size = Math.max(12, Math.min(w / 3.4, h * 0.46) * Math.min(ampMul, 6.0));
    const px = Math.max(8, Math.round(size * 0.58));
    sample.forEach((chGlyph, idx) => {
      const p = (((now / period) + idx * 0.25) % 1 + 1) % 1;
      const alpha = Math.min(1, p / 0.12) * (1 - Math.pow(p, 1.6));
      const bx = x + w * (0.14 + (idx / Math.max(1, sample.length - 1)) * 0.72) - size * 0.5;
      const by = y + h * (0.82 - 0.62 * p) - size * 0.5;
      ctx.globalAlpha = clamp(alpha, 0, 1);
      ctx.fillStyle = 'rgba(252,253,255,0.95)';
      ctx.strokeStyle = 'rgba(64,78,104,1)';
      ctx.lineWidth = Math.max(1, size * 0.055);
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(bx, by, size, size, size * 0.34);
      else ctx.rect(bx, by, size, size);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = 'rgba(38,52,78,1)';
      ctx.font = `600 ${px}px ${FONT_STACK}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(chGlyph, bx + size * 0.5, by + size * 0.5 + 1);
    });
  } else if (mode === 'notes') {
    // 音符组：单个选框统一控制 6 个音符的位置与整体缩放
    const basePx = Math.max(10, Math.min(w * 0.22, h * 0.42) * ampMul);
    NOTE_REL_SPOTS.forEach(([rx, ry], i) => {
      const p = (((now / period) + i / NOTE_REL_SPOTS.length) % 1 + 1) % 1;
      const alpha = p < 0.15 ? p / 0.15 : 1 - (p - 0.15) / 0.85;
      const nx = cx + rx * w + Math.sin(p * Math.PI * 3.2) * Math.max(2, w * 0.03);
      const ny = cy + ry * h - p * h * 0.30;
      const px = Math.max(10, Math.round(basePx * (1 + 0.12 * Math.sin(p * Math.PI * 3))));
      ctx.globalAlpha = clamp(alpha, 0, 1);
      ctx.font = `600 ${px}px ${FONT_STACK}`;
      ctx.fillStyle = NOTE_COLORS[i % NOTE_COLORS.length];
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(NOTE_GLYPHS[i % NOTE_GLYPHS.length], nx, ny);
    });
  } else if (mode === 'dust') {
    const t = (((now / period) % 1) + 1) % 1;
    const fade = Math.pow(1 - t, 1.45);
    const fy = y + h * 0.78;
    const maxR = Math.max(4, h * 0.28 * Math.min(ampMul, 6.0));
    ctx.fillStyle = 'rgb(206,209,215)';
    ctx.globalAlpha = clamp(fade * 0.92, 0, 1);
    for (let i = 0; i < 9; i++) {
      const side = i % 2 ? -1 : 1;
      const spread = (0.12 + 0.38 * t) * w * (0.45 + 0.65 * (i / 9));
      const dx = cx + side * spread;
      const dy = fy - t * h * 0.36 - (i % 3) * (h * 0.06);
      const rr = Math.max(2, (0.35 + 0.55 * t) * maxR);
      ctx.beginPath();
      ctx.ellipse(dx, dy, rr, rr, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (mode === 'hearts') {
    const base = Math.max(6, Math.min(w, h) * 0.22 * ampMul);
    for (let i = 0; i < 5; i++) {
      const p = (((now / period) + i / 5) % 1 + 1) % 1;
      const hx = x + w * (0.2 + 0.6 * ((i * 37 % 10) / 10)) + Math.sin(p * 6 + i) * w * 0.05;
      const hy = y + h * (0.9 - 0.75 * p);
      const r = base * (0.7 + 0.5 * p);
      ctx.globalAlpha = clamp((p < 0.15 ? p / 0.15 : 1 - (p - 0.15) / 0.85) * 0.95, 0, 1);
      ctx.fillStyle = 'rgb(244,114,182)';
      ctx.beginPath();
      ctx.ellipse(hx - r * 0.45, hy - r * 0.35, r * 0.55, r * 0.55, 0, 0, Math.PI * 2);
      ctx.ellipse(hx + r * 0.45, hy - r * 0.35, r * 0.55, r * 0.55, 0, 0, Math.PI * 2);
      ctx.moveTo(hx - r * 0.95, hy - r * 0.1);
      ctx.lineTo(hx + r * 0.95, hy - r * 0.1);
      ctx.lineTo(hx, hy + r * 1.0);
      ctx.closePath();
      ctx.fill();
    }
  } else if (mode === 'sweat') {
    const base = Math.max(5, Math.min(w, h) * 0.16 * ampMul);
    for (let i = 0; i < 6; i++) {
      const p = (((now / period) + i / 6) % 1 + 1) % 1;
      const sx = x + w * (0.12 + 0.76 * ((i * 29 % 10) / 10));
      const sy = y + h * (0.1 + 0.75 * p);
      const r = base * (0.7 + 0.4 * p);
      ctx.globalAlpha = clamp((p < 0.12 ? p / 0.12 : 1 - (p - 0.12) / 0.88) * 0.92, 0, 1);
      ctx.fillStyle = 'rgb(125,211,252)';
      ctx.beginPath();
      ctx.ellipse(sx, sy, r * 0.75, r * 1.05, 0, 0, Math.PI * 2);
      ctx.moveTo(sx - r * 0.55, sy - r * 0.55);
      ctx.lineTo(sx + r * 0.55, sy - r * 0.55);
      ctx.lineTo(sx, sy - r * 1.6);
      ctx.closePath();
      ctx.fill();
    }
  } else if (mode === 'board') {
    const text = (opts && typeof opts.boardText === 'string' && opts.boardText.trim())
      ? opts.boardText.trim()
      : '提醒：喝水休息';
    const px = Math.max(10, Math.round(Math.min(h * 0.42, w * 0.16) * Math.min(ampMul, 6.0)));
    const pad = Math.max(6, px * 0.5);
    ctx.globalAlpha = 0.98;
    ctx.fillStyle = 'rgba(253,254,255,0.98)';
    ctx.strokeStyle = 'rgba(70,84,110,1)';
    ctx.lineWidth = Math.max(1, px * 0.11);
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, w, h, Math.min(Math.max(6, px * 0.5), Math.min(w, h) * 0.4));
    else ctx.rect(x, y, w, h);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = 'rgb(38,48,66)';
    ctx.font = `600 ${px}px ${FONT_STACK}`;
    drawBoardTextMarquee(ctx, text, cx, cy, Math.max(12, w - pad * 2), Math.max(12, h - 4), now, { speed: Math.max(14, Math.round(132 / period)) });
  }

  ctx.restore();
  return true;
}
