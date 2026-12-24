// 渲染引擎特效与 HUD 覆盖层模块（犯困 Z / 传送门 / 晕眩 / 汗滴 / 打字气泡 / 音符 / 提醒牌 / OSD）

import { clamp } from '../shared/math.js';
import { FONT_STACK } from './constants.js';

class EffectsMixin {
  _wrapText(ctx, text, maxw) {
    const out = [];
    for (const para of String(text).split('\n')) {
      let line = '';
      for (const ch of para) {
        const trial = line + ch;
        if (ctx.measureText(trial).width > maxw && line) {
          out.push(line);
          line = ch;
        } else line = trial;
      }
      out.push(line);
    }
    return out;
  }


  // ---------- 传送门 ----------
  _drawPortal(ctx, now) {
    const p = this.portal;
    if (!p) return;
    const t = (now - p.t0) / p.dur;
    if (t >= 1 || t < 0) { this.portal = null; return; }
    const rawK = p.dir === 'in' ? t : 1 - t; // 0=完全收拢 1=完全展开
    const k = rawK * rawK * (3 - 2 * rawK);
    const cx = this.W * 0.5;
    const cy = this.headroom + this.petH * 0.48;
    // 确保时空之门明显大于当前角色尺寸（略留画布安全边距避免裁切）
    const baseRx = Math.max(24, this.W * 0.62);
    const baseRy = Math.max(28, this.petH * 0.60);
    const maxRx = Math.max(24, Math.min(baseRx, this.W * 0.5 + (this.spinPadL || 0) - 2));
    const maxRy = Math.max(28, Math.min(baseRy, (this.petH + this.headroom) * 0.5 - 2));
    const rx = Math.max(12, Math.max(this.W * 0.49, maxRx)) * (0.22 + 0.78 * k);
    const ry = Math.max(16, Math.max(this.petH * 0.52, maxRy)) * (0.22 + 0.78 * k);
    ctx.save();
    ctx.globalAlpha = clamp(1 - Math.abs(k - 0.5) * 0.9, 0.35, 1);
    const g = ctx.createRadialGradient(cx, cy, Math.max(1, rx * 0.12), cx, cy, Math.max(4, Math.max(rx, ry) * 1.08));
    g.addColorStop(0, 'rgba(186,238,255,0.92)');
    g.addColorStop(0.45, 'rgba(56,189,248,0.62)');
    g.addColorStop(0.75, 'rgba(79,70,229,0.34)');
    g.addColorStop(1, 'rgba(30,41,110,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    // 外层光环与旋转能量弧
    const es = this.effectScale();
    ctx.lineWidth = Math.max(2.5, 4 * es);
    ctx.strokeStyle = 'rgba(200,244,255,0.92)';
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx * 0.94, ry * 0.94, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.lineWidth = Math.max(1.8, 2.8 * es);
    ctx.strokeStyle = 'rgba(125,211,252,0.88)';
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx * 0.78, ry * 0.84, now * 3.4, 0, Math.PI * 1.35);
    ctx.stroke();
    ctx.restore();
  }


  _keyRate(now) {
    this.keyTimes = this.keyTimes.filter(t => now - t < 1.0);
    return this.keyTimes.length;
  }

  _roundRect(ctx, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  _drawOSD(ctx, now) {
    const o = this.osd;
    if (!o) return;
    if (now - o.t0 > o.dur) { this.osd = null; return; }
    const p = (now - o.t0) / o.dur;
    const alpha = p < 0.1 ? p / 0.1 : p > 0.75 ? (1 - p) / 0.25 : 1;
    let px = Math.round(clamp(30 * this.effectScale(), 12 * (this.dpr || 1), 22 * (this.dpr || 1)));
    const label = String(o.text == null ? '' : o.text);
    const maxW = Math.max(48, this.W - 12);
    const headTop = this.headroom + Math.round(this.headTopY * (this.petH / this.CH));
    const maxH = Math.max(36, headTop - 10);
    ctx.save();
    ctx.globalAlpha = clamp(alpha, 0, 1);
    if (o.kind === 'vol') {
      let padX = Math.max(10, Math.round(px * 0.75));
      ctx.font = `600 ${px}px ${FONT_STACK}`;
      while (px > 10 && ctx.measureText(label).width > maxW - padX * 2) {
        px--;
        padX = Math.max(10, Math.round(px * 0.75));
        ctx.font = `600 ${px}px ${FONT_STACK}`;
      }
      const tw = ctx.measureText(label).width;
      const barW = Math.max(40, this.W * 0.5);
      const w = Math.min(maxW, Math.max(tw + padX * 2, barW + padX * 2));
      const h = px * 3.2;
      const x = (this.W - w) / 2;
      const y = Math.max(4, headTop - h - 8);
      ctx.fillStyle = 'rgba(30,40,58,0.86)';
      this._roundRect(ctx, x, y, w, h, Math.min(h * 0.35, 16 * (this.dpr || 1)));
      ctx.fill();
      ctx.fillStyle = '#f2f6ff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, x + w / 2, y + h * 0.32, Math.max(16, w - padX * 2));
      const bx = x + padX, by = y + h * 0.62, bw = Math.max(16, w - padX * 2), bh = Math.max(4, px * 0.35);
      ctx.fillStyle = 'rgba(255,255,255,0.22)';
      this._roundRect(ctx, bx, by, bw, bh, bh / 2);
      ctx.fill();
      ctx.fillStyle = '#8fd0ff';
      this._roundRect(ctx, bx, by, Math.max(bh, bw * clamp(o.pct / 100, 0, 1)), bh, bh / 2);
      ctx.fill();
      ctx.restore();
      return;
    }

    let padX = 12, padY = 8, lh = 18, maxTextW = 28, lines = [label], maxLines = 1;
    for (;;) {
      ctx.font = `600 ${px}px ${FONT_STACK}`;
      padX = Math.max(10, Math.round(px * 0.75));
      padY = Math.max(6, Math.round(px * 0.45));
      lh = Math.round(px * 1.38);
      maxTextW = Math.max(28, maxW - padX * 2);
      lines = this._wrapText(ctx, label, maxTextW);
      maxLines = Math.max(1, Math.floor((maxH - padY * 2) / lh));
      if ((lines.length <= maxLines && lines.length * lh + padY * 2 <= maxH) || px <= 10) break;
      px--;
    }
    if (lines.length > maxLines) {
      lines = lines.slice(0, maxLines);
      let last = lines[maxLines - 1];
      while (last.length > 1 && ctx.measureText(last + '…').width > maxTextW) {
        last = last.slice(0, -1);
      }
      lines[maxLines - 1] = last + '…';
    }
    const tw = Math.max(...lines.map(l => ctx.measureText(l).width), 0);
    const w = Math.min(maxW, Math.max(tw + padX * 2, 48));
    const h = Math.round(lines.length * lh + padY * 2);
    const x = (this.W - w) / 2;
    const y = Math.max(4, headTop - h - 8);
    ctx.fillStyle = 'rgba(30,40,58,0.86)';
    this._roundRect(ctx, x, y, w, h, Math.min(h * 0.35, 16 * (this.dpr || 1)));
    ctx.fill();
    ctx.fillStyle = '#f2f6ff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const ty = y + (h - lines.length * lh) / 2 + lh / 2;
    const lineMaxW = Math.max(16, w - padX * 2);
    lines.forEach((line, i) => {
      ctx.fillText(line, x + w / 2, ty + i * lh, lineMaxW);
    });
    ctx.restore();
  }


  // ---------- 头部互动台词气泡 ----------
  _drawSayBubble(ctx, now) {
    const s = this.say;
    if (!s) return;
    const age = now - s.t0;
    if (age < 0 || age >= s.dur) { this.say = null; return; }
    const alpha = age < 0.12 ? age / 0.12 : (age > s.dur - 0.35 ? (s.dur - age) / 0.35 : 1);
    const px = Math.round(clamp(26 * this.effectScale(), 13 * (this.dpr || 1), 24 * (this.dpr || 1)));
    ctx.save();
    ctx.globalAlpha = clamp(alpha, 0, 1);
    ctx.font = `600 ${px}px ${FONT_STACK}`;
    const padX = Math.max(10, Math.round(px * 0.7));
    // 长台词自动换行（最多 3 行，超出省略），气泡不溢出画布
    const maxTextW = Math.max(px * 4, this.W - padX * 2 - 8);
    const lines = [];
    let cur = '';
    for (const ch of String(s.text)) {
      if (cur && ctx.measureText(cur + ch).width > maxTextW) {
        lines.push(cur);
        cur = ch;
        if (lines.length >= 3) break;
      } else {
        cur += ch;
      }
    }
    if (lines.length < 3 && cur) lines.push(cur);
    if (lines.length === 3 && ctx.measureText(lines[2]).width > maxTextW) {
      while (lines[2].length > 1 && ctx.measureText(lines[2] + '…').width > maxTextW) {
        lines[2] = lines[2].slice(0, -1);
      }
      lines[2] += '…';
    }
    const tw = Math.max(...lines.map(l => ctx.measureText(l).width), px);
    const w = Math.min(this.W - 8, tw + padX * 2);
    const lh = Math.round(px * 1.35);
    const h = Math.round(lh * lines.length + px * 0.55);
    // 锚点在头部点击处上方，钳制在画布内不遮出窗口
    const ax = clamp(s.nx, 0, 1) * this.W;
    const ay = this.headroom + clamp(s.ny, 0, 1) * this.petH;
    const x = clamp(ax - w / 2, 4, Math.max(4, this.W - w - 4));
    const y = clamp(ay - h - px * 0.9, 4, Math.max(4, this.headroom + this.petH - h - 4));
    ctx.fillStyle = 'rgba(255,252,248,0.96)';
    ctx.strokeStyle = 'rgba(60,45,35,0.85)';
    ctx.lineWidth = Math.max(1.5, px * 0.09);
    ctx.lineJoin = 'round';
    // 框+尾巴单路径一体轮廓（interact.7）：旧画法框与三角分开描边，
    // 三角顶边在框底画出一道缝、描边断开。现把尾巴并入底边路径，
    // 一次 fill+stroke，底色描边无缝衔接。
    const tailX = clamp(ax, x + px * 0.7, x + w - px * 0.7);
    const tailHalf = px * 0.32;
    const tailTipY = y + h + px * 0.42;
    const r = Math.min(h * 0.42, px * 0.8, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.lineTo(tailX + tailHalf, y + h);
    ctx.lineTo(tailX, tailTipY);
    ctx.lineTo(tailX - tailHalf, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#3a2c22';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    lines.forEach((line, i) => {
      ctx.fillText(line, x + w / 2, y + (h - lh * lines.length) / 2 + lh * (i + 0.5) + 1,
        Math.max(16, w - padX));
    });
    ctx.restore();
  }

  // ---------- 头部互动粒子（爱心上飘 / 泪珠下落） ----------
  _drawParticles(ctx, now) {
    if (!this.particles || !this.particles.length) return;
    const base = clamp(22 * this.effectScale(), 10 * (this.dpr || 1), 26 * (this.dpr || 1));
    ctx.save();
    for (const p of this.particles) {
      const age = now - p.t0;
      if (age < 0 || age >= p.life) continue;
      const k = age / p.life;
      const x = (p.x + p.vx * age) * this.W;
      const y = this.headroom + (p.y + p.vy * age) * this.petH;
      const size = base * p.size * (0.7 + 0.3 * Math.min(1, k * 3));
      ctx.globalAlpha = clamp(k < 0.15 ? k / 0.15 : 1 - (k - 0.15) / 0.85, 0, 1);
      if (p.kind === 'tear') {
        ctx.fillStyle = '#7cc4ff';
        ctx.beginPath();
        ctx.moveTo(x, y - size * 0.55);
        ctx.quadraticCurveTo(x + size * 0.42, y + size * 0.18, x, y + size * 0.48);
        ctx.quadraticCurveTo(x - size * 0.42, y + size * 0.18, x, y - size * 0.55);
        ctx.fill();
      } else {
        // 爱心：两圆弧 + 下尖
        ctx.fillStyle = '#ff7fa5';
        const r = size * 0.32;
        ctx.beginPath();
        ctx.arc(x - r * 0.95, y - r * 0.35, r, Math.PI * 0.9, Math.PI * 1.95);
        ctx.arc(x + r * 0.95, y - r * 0.35, r, Math.PI * 1.05, Math.PI * 2.1);
        ctx.lineTo(x, y + size * 0.62);
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.restore();
  }
}

export function attachEffects(EngineClass) {
  for (const name of Object.getOwnPropertyNames(EffectsMixin.prototype)) {
    if (name === 'constructor') continue;
    EngineClass.prototype[name] = EffectsMixin.prototype[name];
  }
}
