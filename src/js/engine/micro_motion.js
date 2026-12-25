// 渲染引擎微动模块（内置晃腿/敲手/害羞腮红 + 自定义区域微动缓存与共享变形）

import {
  MICRO_MOTION,
  MICRO_MOTION_BY_SKIN,
} from '../config.js';
import { clamp, makeCanvas } from '../shared/math.js';
import {
  LEG_PERIOD, LEG_SWING, DEFAULT_SHY_CHEEK,
} from './constants.js';
import { computeRotatedAABB, planMicroWarpBudget, warpMicroRegionPixels } from '../shared/micro_motion.js';
import { fxRegionActive, isMicroOverlayFxMode } from '../shared/micro_fx.js';
import { perfMicroQuantSteps } from '../shared/perf_mode.js';

export const MICRO_QUANT_STEPS = 60;
export const LEG_SWING_STEPS = 48;

class MicroMotionMixin {
  // ---------- 微动（16 档相位离屏缓存，避免每帧 GPU->CPU getImageData 回读） ----------
  _legSwing(now, frame) {
    const y0 = Math.min(this.petH, Math.round(this.hip * this.petH));
    if (this.petH - y0 <= 4) return;
    const frameIdx = frame ? frame.idx : 0;
    const box = this.legBox(this.act, frameIdx, frame ? frame.canvas : null);
    if (!box || box.heff <= 4 || box.x1 - box.x0 <= 2) return;
    const bx0 = box.x0, bx1 = box.x1, heff = box.heff;
    const bw = bx1 - bx0;
    const normPh = (((now / LEG_PERIOD) % 1) + 1) % 1;
    const step = Math.floor(normPh * LEG_SWING_STEPS) % LEG_SWING_STEPS;
    const cacheKey = `${this.act}#${frameIdx}@${this.W}x${this.petH}@${this.hip.toFixed(4)}#${step}`;
    const ctx = this.stageCtx;
    const hit = this.legSwingCache.get(cacheKey);
    if (hit) {
      this.legSwingCache.delete(cacheKey);
      this.legSwingCache.set(cacheKey, hit);
      ctx.clearRect(bx0, y0, bw, heff);
      ctx.drawImage(hit, bx0, y0);
      return;
    }

    const ph = ((step + 0.5) / LEG_SWING_STEPS) * Math.PI * 2;
    const half = 0.5 + 0.5 * Math.sin(ph);
    const kL = 1 - LEG_SWING * half;
    const kR = 1 - LEG_SWING * (1 - half);
    const band = Math.max(2, this.W * 0.09);
    const cx = this.W * (this.anchorX / this.CW);
    const src = ctx.getImageData(bx0, y0, bw, heff).data;
    const out = new Uint8ClampedArray(bw * heff * 4);
    const tmp = new Float32Array(4), tmp2 = new Float32Array(4);
    const sample = (cy, x, k, dst) => {
      const sy = cy / k;
      if (sy > heff - 1) { dst[0] = dst[1] = dst[2] = dst[3] = 0; return; }
      const i0 = Math.floor(sy);
      const fr = sy - i0;
      const y0i = Math.min(i0, heff - 1);
      const y1i = Math.min(i0 + 1, heff - 1);
      const o0 = (y0i * bw + x) * 4, o1 = (y1i * bw + x) * 4;
      const a0 = src[o0 + 3] / 255;
      const a1 = src[o1 + 3] / 255;
      const a = a0 + (a1 - a0) * fr;
      if (a <= 1e-4) { dst[0] = dst[1] = dst[2] = dst[3] = 0; return; }
      const w0 = (1 - fr) * a0;
      const w1 = fr * a1;
      dst[0] = src[o0] * w0 + src[o1] * w1;
      dst[1] = src[o0 + 1] * w0 + src[o1 + 1] * w1;
      dst[2] = src[o0 + 2] * w0 + src[o1 + 2] * w1;
      dst[3] = a * 255;
    };

    const cxc = Math.round(cx - bx0);
    const halfBand = Math.max(2, Math.round(band));
    const xl = Math.max(0, cxc - halfBand);
    const xr = Math.min(bw, cxc + halfBand);
    if (xr > xl) {
      for (let cy = 0; cy < heff; cy++) {
        for (let x = 0; x < bw; x++) {
          const idx = (cy * bw + x) * 4;
          if (x < xl) {
            sample(cy, x, kL, tmp);
            out[idx] = tmp[0]; out[idx + 1] = tmp[1];
            out[idx + 2] = tmp[2]; out[idx + 3] = tmp[3];
          } else if (x >= xr) {
            sample(cy, x, kR, tmp);
            out[idx] = tmp[0]; out[idx + 1] = tmp[1];
            out[idx + 2] = tmp[2]; out[idx + 3] = tmp[3];
          } else {
            const w = clamp((x - (cxc - halfBand)) / (halfBand * 2), 0, 1);
            sample(cy, x, kL, tmp);
            sample(cy, x, kR, tmp2);
            out[idx] = tmp[0] * (1 - w) + tmp2[0] * w;
            out[idx + 1] = tmp[1] * (1 - w) + tmp2[1] * w;
            out[idx + 2] = tmp[2] * (1 - w) + tmp2[2] * w;
            out[idx + 3] = tmp[3] * (1 - w) + tmp2[3] * w;
          }
        }
      }
    } else {
      const k = (kL + kR) * 0.5;
      for (let cy = 0; cy < heff; cy++) {
        for (let x = 0; x < bw; x++) {
          sample(cy, x, k, tmp);
          const idx = (cy * bw + x) * 4;
          out[idx] = tmp[0]; out[idx + 1] = tmp[1];
          out[idx + 2] = tmp[2]; out[idx + 3] = tmp[3];
        }
      }
    }
    for (let i = 0; i < out.length; i += 4) {
      const a = out[i + 3];
      if (a > 0) {
        out[i] = out[i] * 255 / a;
        out[i + 1] = out[i + 1] * 255 / a;
        out[i + 2] = out[i + 2] * 255 / a;
      }
    }
    const tile = makeCanvas(bw, heff);
    tile.getContext('2d').putImageData(new ImageData(out, bw, heff), 0, 0);
    if (this.legSwingCache.has(cacheKey)) this.legSwingCache.delete(cacheKey);
    else if (this.legSwingCache.size >= 128) {
      const oldestKey = this.legSwingCache.keys().next().value;
      if (oldestKey !== undefined) this.legSwingCache.delete(oldestKey);
    }
    this.legSwingCache.set(cacheKey, tile);
    ctx.clearRect(bx0, y0, bw, heff);
    ctx.drawImage(tile, bx0, y0);
  }

  _blush(now, cfg) {
    const pulse = 0.55 + 0.45 * Math.sin(now * 1.9);
    const ctx = this.stageCtx;
    const tr = this.poseTransform.get(this.act);
    const rk = tr ? (tr.rawCW * (tr.effS ?? tr.s) / this.CW) : 1;
    const cheeks = (cfg && cfg.cheeks) || DEFAULT_SHY_CHEEK;
    if (!this._blushSprite) {
      const sz = 64, half = sz / 2;
      const spr = makeCanvas(sz, sz);
      const sc = spr.getContext('2d');
      const g = sc.createRadialGradient(half, half, 0, half, half, half);
      g.addColorStop(0, 'rgba(255,120,130,1)');
      g.addColorStop(1, 'rgba(255,120,130,0)');
      sc.fillStyle = g;
      sc.fillRect(0, 0, sz, sz);
      this._blushSprite = spr;
    }
    ctx.save();
    ctx.globalCompositeOperation = 'source-atop';
    ctx.globalAlpha = 0.30 * pulse * 0.6;
    for (const [cxr, cyr, rr] of cheeks) {
      const [mx, my] = this._mapNormPt(this.act, cxr, cyr);
      const r = Math.max(3, rr * rk * this.W * (1 + 0.06 * pulse));
      const x = mx * this.W, y = my * this.petH;
      ctx.drawImage(this._blushSprite, x - r, y - r, r * 2, r * 2);
    }
    ctx.restore();
  }


  // ---------- 自定义微动（区域 / 旋转 / 缩放 / 方向 / 幅度 / 周期） ----------
  _effMicroCfg(meta, cfg, frameIdx = 0) {
    const base = cfg || (meta && meta.effects && meta.effects.microMotion) || {};
    const firstId = this.charSpec && this.charSpec.variants && this.charSpec.variants[0]
      ? this.charSpec.variants[0].id : null;
    const legacyVar = (meta && meta.legacyVariantId) || firstId;
    const legacyShared = !!(meta && meta.legacyVariantId)
      || (!!(meta && meta.userEdited)
        && !Object.values((meta && meta.skinOverrides) || {}).some(o => o && o.userEdited));
    const userEdited = legacyShared;
    const ovMicro = meta && meta.skinOverrides && meta.skinOverrides[this.variantId]
      ? meta.skinOverrides[this.variantId].microMotion : null;
    let effCfg = base;
    if (ovMicro && typeof ovMicro === 'object') {
      // 逐帧清单存在时 null 槽位表示该帧明确无微动，不回落到顶层/共享配置
      if (Array.isArray(ovMicro.list)) {
        const slot = ovMicro.list[frameIdx];
        return (slot && typeof slot === 'object') ? slot : null;
      }
      effCfg = ovMicro;
    } else if (Array.isArray(base.regions) && base.regions.length) {
      effCfg = base;
    } else if (!userEdited || this.variantId !== legacyVar) {
      const fk = Array.isArray(base.frameKeys) ? base.frameKeys[frameIdx] : this.act;
      const bySkin = (this.charSpec && this.charSpec.builtin && this.charSpec.id === 'dazhuang'
        && fk && MICRO_MOTION_BY_SKIN[fk]) ? MICRO_MOTION_BY_SKIN[fk][this.variantId] : null;
      if (bySkin && (!userEdited || this.variantId !== legacyVar)) effCfg = bySkin;
      else if (userEdited && this.variantId !== legacyVar
        && this.charSpec && this.charSpec.builtin && this.charSpec.id === 'dazhuang') {
        effCfg = (fk ? MICRO_MOTION[fk] : null) || null;
      }
      else if (Array.isArray(base.list) && base.list[frameIdx]) effCfg = base.list[frameIdx];
    } else if (Array.isArray(base.list) && base.list[frameIdx]) {
      effCfg = base.list[frameIdx];
    }
    if (effCfg === base && !Object.keys(base).length) return null;
    return effCfg;
  }

  _microQuantSteps() { return perfMicroQuantSteps(!!this.perfMode); }
  _microQuantizedStep(now, period) {
    const steps = this._microQuantSteps();
    const p = Math.max(0.3, Number(period) > 0 ? Number(period) : 3);
    const phase = ((now / p) % 1 + 1) % 1;
    return Math.round(phase * steps) % steps;
  }

  _microDirtyKey(now, effCfg, frameIdx = 0) {
    if (!effCfg || effCfg.enabled === false) return '';
    const regions = Array.isArray(effCfg.regions) && effCfg.regions.length ? effCfg.regions.slice(0, 16) : null;
    if (!regions) {
      return `${this.act}|${frameIdx}|${this._microQuantizedStep(now, effCfg.period)}`;
    }
    const parts = [];
    const fxState = this._fxTriggerState ? this._fxTriggerState(now) : {};
    for (let i = 0; i < regions.length; i++) {
      const r = regions[i];
      if (!r || r.enabled === false || !Array.isArray(r.box)) continue;
      // 未触发的特效选区不驱动重绘（默认关类不常驻，打游戏不加开销）
      if ((isMicroOverlayFxMode(r.mode) || r.mode === 'scratch') && !fxRegionActive(r, fxState, this.fxSwitches)) continue;
      parts.push(`${i}:${this._microQuantizedStep(now, r.period || effCfg.period)}`);
    }
    return parts.length ? `${this.act}|${frameIdx}|${parts.join(',')}` : '';
  }

  _microMotion(now, cfg, frame) {
    const frameIdx = frame ? frame.idx : 0;
    const meta = this.getActionMeta(this.act);
    const eff = this._effMicroCfg(meta, cfg, frameIdx);
    const regions = eff && Array.isArray(eff.regions) && eff.regions.length ? eff.regions.slice(0, 16) : null;
    if (!regions) { this._microMotionOne(now, cfg, frame); return; }
    // 帧预算：多选区逐像素 warp 总面积有界，超限轮转跳帧不卡死；底图已先画，人物始终可见
    const areas = regions.map(r => (r && r.enabled !== false && Array.isArray(r.box))
      ? Math.abs(r.box[2] - r.box[0]) * this.W * Math.abs(r.box[3] - r.box[1]) * this.petH : 0);
    this._microWarpStart = ((this._microWarpStart || 0) + 1) % Math.max(1, regions.length);
    const allow = planMicroWarpBudget(areas, undefined, this._microWarpStart);
    regions.forEach((r, i) => {
      if (allow.has(i) && r && r.enabled !== false && Array.isArray(r.box)) {
        this._microMotionOne(now, cfg, frame, r, i);
      }
    });
  }

  _microMotionOne(now, cfg, frame, region = null, regionIdx = -1) {
    const frameIdx = frame ? frame.idx : 0;
    const meta = this.getActionMeta(this.act);
    const baseCfg = this._effMicroCfg(meta, cfg, frameIdx);
    const effCfg = region ? { ...(baseCfg || {}), ...region } : baseCfg;
    if (!effCfg || effCfg.enabled === false) return;
    const rawBox = Array.isArray(effCfg.box) && effCfg.box.length >= 4
      ? effCfg.box : [0.30, 0.52, 0.70, 0.98];
    const box = this._mapImageNormBox(this.act, frameIdx, rawBox);
    const x0 = Math.floor(box[0] * this.W);
    const y0 = Math.floor(box[1] * this.petH);
    const x1 = Math.ceil(box[2] * this.W);
    const y1 = Math.ceil(box[3] * this.petH);
    const w = x1 - x0, h = y1 - y0;
    if (w < 4 || h < 4) return;
    if (x1 <= 0 || y1 <= 0 || x0 >= this.W || y0 >= this.petH) return;
    const angleDeg = Number.isFinite(Number(effCfg.angle))
      ? Number(effCfg.angle)
      : (rawBox.length >= 5 && Number.isFinite(Number(rawBox[4])) ? Number(rawBox[4]) : 0);
    const trM = (() => { const fr = this.actionFrames.get(this.act); return (fr && fr[frameIdx] && fr[frameIdx].transform) || this.poseTransform.get(this.act) || {}; })();
    const adjAngle = (trM.flipX ? -angleDeg : angleDeg) + (Number(trM.rot) || 0) * (trM.flipX ? -1 : 1);
    const rad = adjAngle * Math.PI / 180;
    const hasRot = Math.abs(adjAngle) >= 0.25;
    const cx = x0 + w * 0.5, cy = y0 + h * 0.5;
    if (isMicroOverlayFxMode(effCfg.mode)) return;
    if (effCfg.mode === 'scratch' && this._fxTriggerState
      && !fxRegionActive(effCfg, this._fxTriggerState(now))) return;
    // 未知 mode 容错为不形变（与角色助手预览一致），不当作左右摆误动
    if (!['sway', 'nod', 'rotate', 'breath', 'scratch'].includes(effCfg.mode)) return;
    const mode = effCfg.mode;
    const rawAmp = Number(effCfg.amp) > 0 ? Number(effCfg.amp) : 6;
    const amp = Math.max(0.5 * (this.dpr || 1), rawAmp * this.effectScale());
    const period = Math.max(0.3, Number(effCfg.period) > 0 ? Number(effCfg.period) : 3);
    const qStep = this._microQuantizedStep(now, period);
    const ph = (qStep / this._microQuantSteps()) * Math.PI * 2;
    const s = Math.sin(ph);
    const ctx = this.stageCtx;
    // 上下点头自动判定固定端：选区在下半身（如坐姿小腿 y0+y1>1）固定膝盖上沿 (v=0) 防穿帮，上半身（如点头）固定颈部下沿 (1-v)
    const nodTopHinge = (rawBox[1] + rawBox[3]) > 1.0;
    const scratchActive = mode === 'scratch' ? (0.5 + 0.5 * Math.sin(s * Math.PI)) : 0;
    const scratchPh = s * Math.PI * 10;
    const dx = mode === 'sway' ? (amp * s) : (mode === 'scratch' ? amp * 0.85 * scratchActive * Math.sin(scratchPh) : 0);
    const dy = mode === 'nod' ? (amp * s) : (mode === 'scratch' ? amp * 0.65 * scratchActive * (Math.cos(scratchPh) - 1) : 0);
    const rotRad = mode === 'rotate' ? (rawAmp * s * Math.PI / 180) : 0;
    const breathDelta = mode === 'breath' ? (0.03 * s * Math.min(4, rawAmp / 4)) : 0;
    if (mode === 'sway' || mode === 'nod' || mode === 'scratch') {
      if (Math.abs(dx) < 1e-4 && Math.abs(dy) < 1e-4) return;
    } else if (Math.abs(s) < 1e-4) {
      return;
    }

    const cosA = hasRot ? Math.cos(rad) : 1;
    const sinA = hasRot ? Math.sin(rad) : 0;
    const { ax0, ay0, aw, ah } = computeRotatedAABB(cx, cy, w, h, cosA, sinA, this.W, this.petH);
    if (aw < 4 || ah < 4) return;

    // 眨眼不再全失效缓存（旧逻辑眨眼期每帧全区域 warp 是叠加卡顿主因）：
    // 眨眼相位分 4 桶进键，图块与当前眨眼合成对应，不会贴回睁眼/空白旧块擦掉人物
    const blinkBucket = this.blinkT0
      ? Math.min(3, Math.floor(clamp((now - this.blinkT0) / Math.max(0.05, this.blinkDur || 0.2), 0, 0.999) * 4)) : -1;
    const useCache = !this.blend;
    const cacheKey = `mms${this._microQuantSteps()}|${this.charRev || 0}|${this.variantId || ''}|${this.act}|${frameIdx}|${regionIdx}|${mode}|${qStep}|${blinkBucket}|${Math.round(rawAmp * 10)}|${Math.round(adjAngle * 2)}|${ax0}|${ay0}|${aw}|${ah}|${nodTopHinge ? 1 : 0}`;
    if (useCache) {
      const hit = this._lruGet(this.microCache, cacheKey);
      if (hit && hit.tile) {
        ctx.clearRect(ax0, ay0, aw, ah);
        ctx.drawImage(hit.tile, ax0, ay0);
        return;
      }
    }
    const src = ctx.getImageData(ax0, ay0, aw, ah).data;
    const out = warpMicroRegionPixels(src, {
      ax0, ay0, aw, ah,
      cx, cy, bw: w, bh: h,
      cosA, sinA,
      mode, dx, dy, rotRad, breathDelta,
      nodTopHinge,
    });
    if (useCache) {
      const tile = makeCanvas(aw, ah);
      tile.getContext('2d').putImageData(new ImageData(out, aw, ah), 0, 0);
      this._lruPut(this.microCache, cacheKey, { tile }, aw * ah * 4, 160, 32 * 1024 * 1024);
      ctx.clearRect(ax0, ay0, aw, ah);
      ctx.drawImage(tile, ax0, ay0);
    } else {
      ctx.putImageData(new ImageData(out, aw, ah), ax0, ay0);
    }
  }


}

export function attachMicroMotion(EngineClass) {
  for (const name of Object.getOwnPropertyNames(MicroMotionMixin.prototype)) {
    if (name === 'constructor') continue;
    EngineClass.prototype[name] = MicroMotionMixin.prototype[name];
  }
}
