// 闭眼帧合成：由睁眼素材自动生成对应闭眼帧（移植自桌面版算法）
import { EYE_COARSE, EYE_FIXED } from './config.js';

function comps(mask, w, h) {
  // 8 邻域连通域，返回 [x0, y0, x1, y1, area]
  const seen = new Uint8Array(w * h);
  const out = [];
  for (let sy = 0; sy < h; sy++) {
    for (let sx = 0; sx < w; sx++) {
      if (!mask[sy * w + sx] || seen[sy * w + sx]) continue;
      const stack = [sy * w + sx];
      seen[sy * w + sx] = 1;
      let minX = sx, maxX = sx, minY = sy, maxY = sy, area = 0;
      while (stack.length) {
        const idx = stack.pop();
        const y = (idx / w) | 0, x = idx % w;
        area++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const ny = y + dy, nx = x + dx;
            if (ny < 0 || ny >= h || nx < 0 || nx >= w) continue;
            const ni = ny * w + nx;
            if (mask[ni] && !seen[ni]) { seen[ni] = 1; stack.push(ni); }
          }
        }
      }
      out.push([minX, minY, maxX, maxY, area]);
    }
  }
  return out;
}

function refineEye(a, W, H, coarse) {
  const [cx0, cy0, cx1, cy1] = coarse;
  const x0 = Math.max(0, cx0), y0 = Math.max(0, cy0);
  const x1 = Math.min(W, cx1), y1 = Math.min(H, cy1);
  const rw = x1 - x0, rh = y1 - y0;
  if (rw < 6 || rh < 6) return null;
  const dark = new Uint8Array(rw * rh);
  const white = new Uint8Array(rw * rh);
  for (let y = 0; y < rh; y++) {
    for (let x = 0; x < rw; x++) {
      const i = ((y + y0) * W + x + x0) * 4;
      const r = a[i], g = a[i + 1], b = a[i + 2], al = a[i + 3];
      const idx = y * rw + x;
      if (al > 200 && r + g + b < 330) dark[idx] = 1;
      if (al > 200 && Math.min(r, g, b) > 85 && r - b < 32) white[idx] = 1;
    }
  }
  // 面积阈值按粗框面积缩放：固定 25/60 对小尺寸自定义图过高、永不眨眼（轻微#3）
  const minWhite = Math.max(4, Math.round(rw * rh * 0.007));
  const strongWhite = Math.max(10, Math.round(rw * rh * 0.018));
  let ws = comps(white, rw, rh).filter(c => c[4] >= minWhite);
  if (!ws.some(c => c[4] >= strongWhite)) {
    // 阴影里的眼白更暖，重新用宽松阈值
    for (let y = 0; y < rh; y++) {
      for (let x = 0; x < rw; x++) {
        const i = ((y + y0) * W + x + x0) * 4;
        const al = a[i + 3];
        const idx = y * rw + x;
        white[idx] = (al > 200 && Math.min(a[i], a[i + 1], a[i + 2]) > 85 &&
          a[i] - a[i + 2] < 46) ? 1 : 0;
      }
    }
    ws = comps(white, rw, rh).filter(c => c[4] >= minWhite);
  }
  if (!ws.length) return null;
  ws.sort((p, q) => q[4] - p[4]);
  const [wx0, wy0, wx1, wy1] = ws[0];
  const wcY = (wy0 + wy1) / 2;
  const ww = wx1 - wx0 + 1;
  let best = null;
  for (const c of comps(dark, rw, rh)) {
    if (c[4] < strongWhite) continue;
    const [dx0, dy0, dx1, dy1] = c;
    const ox = Math.min(wx1, dx1) - Math.max(wx0, dx0);
    const cy = (dy0 + dy1) / 2;
    if (ox < 0 || Math.abs(cy - wcY) > Math.max(10, ww * 0.55)) continue;
    const score = c[4] + ox * 20 - Math.abs(cy - wcY) * 12;
    if (!best || score > best[0]) best = [score, c];
  }
  let bx0 = wx0, by0 = wy0, bx1 = wx1, by1 = wy1;
  if (best) {
    const [dx0, dy0, dx1, dy1] = best[1];
    bx0 = Math.min(wx0, dx0); by0 = Math.min(wy0, dy0);
    bx1 = Math.max(wx1, dx1); by1 = Math.max(wy1, dy1);
  }
  const bw = bx1 - bx0 + 1, bh = by1 - by0 + 1;
  // 外扩须盖住上眼线/眼白月牙：眼白在阴影里偏暖时精修框会缩水，只按眼白包围盒闭眼会残留
  const px = Math.floor(bw * 0.18) + 2;
  return [
    Math.max(0, x0 + bx0 - px),
    Math.max(0, y0 + by0 - Math.floor(bh * 0.25) - 2),
    x0 + bx1 + px,
    y0 + by1 + Math.floor(bh * 0.40) + 1
  ];
}

function skinAt(a, W, H, y, x, step) {
  for (let k = 1; k < 18; k++) {
    const xx = x + step * k;
    if (xx < 0 || xx >= W) break;
    const i = (y * W + xx) * 4;
    const r = a[i], g = a[i + 1], b = a[i + 2];
    if (a[i + 3] > 200 && Math.min(r, g, b) > 90 && r >= g - 5 && g - 5 >= b - 12) {
      return [r, g, b];
    }
  }
  return null;
}

function medianRing(a, W, H, x0, y0, x1, y1) {
  const ring = [[], [], []];
  for (let y = Math.max(0, y0 - 8); y < Math.min(H, y1 + 9); y++) {
    for (let x = Math.max(0, x0 - 8); x < Math.min(W, x1 + 9); x++) {
      if (x >= x0 && x <= x1 && y >= y0 && y <= y1) continue;
      const i = (y * W + x) * 4;
      if (a[i + 3] <= 200) continue;
      const r = a[i], g = a[i + 1], b = a[i + 2];
      if (Math.min(r, g, b) > 90 && r >= g - 5 && g - 5 >= b - 12) {
        ring[0].push(r); ring[1].push(g); ring[2].push(b);
      }
    }
  }
  if (!ring[0].length) return [235, 190, 165];
  return ring.map(arr => {
    arr.sort((p, q) => p - q);
    return arr[Math.floor(arr.length / 2)];
  });
}

function synthClosedAligned(sourceCanvas, coarseList, fixed = false, refined = false) {
  const W = sourceCanvas.width, H = sourceCanvas.height;
  const ctx = sourceCanvas.getContext('2d', { willReadFrequently: true });
  const img = ctx.getImageData(0, 0, W, H);
  const a = img.data;
  let rects;
  if (fixed) rects = coarseList.map(r => r.slice());
  else rects = coarseList.map(c => refineEye(a, W, H, c)).filter(Boolean);
  // 单眼精修失败时只闭成功的那只，不整帧放弃眨眼；双眼都失败才不眨
  if (rects.length < 1) return null;

  const lashes = [];
  for (const rect of rects) {
    // 不外扩：标定框已不小于眼睛，外扩会压眉毛/鼻子像素
    let [x0, y0, x1, y1] = [rect[0], rect[1], rect[2], rect[3]];
    x0 = Math.max(0, Math.round(x0)); y0 = Math.max(0, Math.round(y0));
    x1 = Math.min(W - 1, Math.round(x1)); y1 = Math.min(H - 1, Math.round(y1));
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    if (w < 3 || h < 3) continue;
    // 虹膜颜色：眼框内最暗且不透明像素（忽略 alpha <= 128 的透明背景）
    let iris = [40, 40, 40], minSum = 1e9;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const i = (y * W + x) * 4;
        if (a[i + 3] <= 128) continue;
        const s = a[i] + a[i + 1] + a[i + 2];
        if (s < minSum) { minSum = s; iris = [a[i], a[i + 1], a[i + 2]]; }
      }
    }
    const ref = medianRing(a, W, H, x0, y0, x1, y1);
    let prev = null;
    for (let y = y0; y <= y1; y++) {
      let lcol = skinAt(a, W, H, y, x0, -1);
      let rcol = skinAt(a, W, H, y, x1, 1);
      if (!lcol && !rcol) {
        const c = prev || ref;
        if (!c) continue;
        for (let x = x0; x <= x1; x++) {
          const i = (y * W + x) * 4;
          a[i] = c[0]; a[i + 1] = c[1]; a[i + 2] = c[2];
          a[i + 3] = Math.max(a[i + 3], 255);
        }
        continue;
      }
      if (!lcol) lcol = rcol.slice();
      if (!rcol) rcol = lcol.slice();
      const clampBand = refined ? 12 : 22;
      lcol = lcol.map((v, k) => Math.min(ref[k] + clampBand, Math.max(ref[k] - clampBand, v)));
      rcol = rcol.map((v, k) => Math.min(ref[k] + clampBand, Math.max(ref[k] - clampBand, v)));
      // 行间平滑：逐行取色在发际/衣领附近会跳变形成横向色带（sock5 右眼）
      if (refined && prev) {
        lcol = lcol.map((v, k) => v * 0.55 + prev[k] * 0.45);
        rcol = rcol.map((v, k) => v * 0.55 + prev[k] * 0.45);
      }
      prev = [(lcol[0] + rcol[0]) / 2, (lcol[1] + rcol[1]) / 2, (lcol[2] + rcol[2]) / 2];
      for (let x = 0; x < w; x++) {
        const t = w > 1 ? x / (w - 1) : 0;
        const i = (y * W + x0 + x) * 4;
        let m;
        if (refined) {
          // 单图睁眼：标定框 = 眼盒外扩 1-2px；框内（距边 >=1px）全覆盖，
          // 否则眼角像素只混合 41-83% 留残色；底/侧边行半覆盖清下眼睑高光，
          // 顶边行不触碰防擦眉，框外眉毛/鼻子像素不触碰
          const dx = Math.min(x, w - 1 - x), dy = Math.min(y - y0, y1 - y);
          if (dx >= 1 && dy >= 1) m = 1;
          else if (y === y1 && dx >= 1) m = 0.75;
          else if (dx === 0 && dy >= 1) m = 0.5;
          else m = 0;
        } else {
          const fx = Math.max(1, w * 0.10), fy = Math.max(1, h * 0.10);
          const ex = Math.min(x, w - 1 - x) / fx;
          const ey = Math.min(y - y0, y1 - y) / fy;
          m = Math.min(1, Math.max(0, Math.min(ex, ey)));
        }
        if (m <= 0) continue;
        a[i] = a[i] * (1 - m) + (lcol[0] * (1 - t) + rcol[0] * t) * m;
        a[i + 1] = a[i + 1] * (1 - m) + (lcol[1] * (1 - t) + rcol[1] * t) * m;
        a[i + 2] = a[i + 2] * (1 - m) + (lcol[2] * (1 - t) + rcol[2] * t) * m;
        // 透明边缘也要补 alpha，否则闭眼图边缘残留半透明原像素（轻微#3）
        a[i + 3] = Math.max(a[i + 3], Math.round(255 * m));
      }
    }
    lashes.push({ x0, y0, x1, y1, w, h, iris });
  }
  if (!lashes.length) return null;
  ctx.putImageData(img, 0, 0);
  for (const l of lashes) {
    ctx.save();
    ctx.strokeStyle = `rgb(${l.iris[0]},${l.iris[1]},${l.iris[2]})`;
    ctx.lineWidth = refined ? Math.max(1.2, l.h * 0.055) : Math.max(2, l.h * 0.15);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (let k = 0; k <= 40; k++) {
      const t = k / 40;
      const span = Math.max(1, l.w - 5);
      const x = refined ? l.x0 + Math.min(2, l.w * 0.2) + span * t : l.x0 + (0.08 + 0.84 * t) * l.w;
      const y = l.y0 + l.h * (refined ? 0.50 : 0.52) + l.h * (refined ? 0.18 : 0.20) * Math.sin(Math.PI * t);
      if (k === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.restore();
  }
  return sourceCanvas;
}

export function synthClosed(sourceCanvas, coarseList, fixed = false, refined = false) {
  if (!sourceCanvas || !Array.isArray(coarseList) || !coarseList.length) return null;
  const items = coarseList
    .filter(r => Array.isArray(r) && r.length >= 4)
    .map(r => ({
      rect: [Number(r[0]) || 0, Number(r[1]) || 0, Number(r[2]) || 0, Number(r[3]) || 0],
      deg: r.length >= 5 && Number.isFinite(Number(r[4])) ? Number(r[4]) : 0
    }));
  if (!items.length) return null;
  const aligned = items.filter(it => Math.abs(it.deg) < 0.25);
  const rotated = items.filter(it => Math.abs(it.deg) >= 0.25);
  let okCount = 0;
  if (aligned.length) {
    if (synthClosedAligned(sourceCanvas, aligned.map(it => it.rect), fixed, refined)) okCount++;
  }
  if (rotated.length) {
    const dstCtx = sourceCanvas.getContext('2d');
    for (const it of rotated) {
      const [x0, y0, x1, y1] = it.rect;
      const bw = Math.max(3, x1 - x0);
      const bh = Math.max(3, y1 - y0);
      const cx = (x0 + x1) * 0.5;
      const cy = (y0 + y1) * 0.5;
      const rad = it.deg * Math.PI / 180;
      const pad = 20;
      const pw = Math.ceil(bw) + pad * 2;
      const ph = Math.ceil(bh) + pad * 2;
      const patch = document.createElement('canvas');
      patch.width = pw;
      patch.height = ph;
      const pctx = patch.getContext('2d', { willReadFrequently: true });
      pctx.save();
      pctx.translate(pw * 0.5, ph * 0.5);
      pctx.rotate(-rad);
      pctx.drawImage(sourceCanvas, -cx, -cy);
      pctx.restore();
      const localRect = [
        Math.round(pw * 0.5 - bw * 0.5),
        Math.round(ph * 0.5 - bh * 0.5),
        Math.round(pw * 0.5 + bw * 0.5),
        Math.round(ph * 0.5 + bh * 0.5)
      ];
      if (!synthClosedAligned(patch, [localRect], fixed, refined)) continue;
      okCount++;
      dstCtx.save();
      dstCtx.translate(cx, cy);
      dstCtx.rotate(rad);
      dstCtx.beginPath();
      // refined 贴回须含框底行/右列（bw+1/bh+1），否则底边残留未遮盖像素
      if (refined) dstCtx.roundRect(-bw * 0.5, -bh * 0.5, bw + 1, bh + 1, 2);
      else dstCtx.rect(-bw * 0.5, -bh * 0.5, bw, bh);
      dstCtx.clip();
      if (refined) {
        dstCtx.drawImage(
          patch,
          pw * 0.5 - bw * 0.5, ph * 0.5 - bh * 0.5, bw + 1, bh + 1,
          -bw * 0.5, -bh * 0.5, bw + 1, bh + 1
        );
      } else {
        dstCtx.drawImage(
          patch,
          pw * 0.5 - bw * 0.5, ph * 0.5 - bh * 0.5, bw, bh,
          -bw * 0.5, -bh * 0.5, bw, bh
        );
      }
      dstCtx.restore();
    }
  }
  return okCount > 0 ? sourceCanvas : null;
}

function cloneCanvas(src) {
  const c = document.createElement('canvas');
  c.width = src.width;
  c.height = src.height;
  c.getContext('2d').drawImage(src, 0, 0);
  return c;
}

// 无标定坐标时自动找眼：上半部找成对深色连通域（瞳孔/眼线），大小相近、水平对齐
export function detectEyeCoarse(canvas) {
  const W=canvas.width,H=canvas.height,ctx=canvas.getContext('2d',{willReadFrequently:true});
  const a=ctx.getImageData(0,0,W,H).data, yMax=Math.floor(H*0.55);
  const dark=new Uint8Array(W*yMax);
  for(let y=0;y<yMax;y++)for(let x=0;x<W;x++){const i=(y*W+x)*4;
    if(a[i+3]>200&&a[i]+a[i+1]+a[i+2]<300)dark[y*W+x]=1;}
  const minArea=Math.max(8,Math.round(W*H*0.0002));
  const cs=comps(dark,W,yMax).filter(c=>{const w=c[2]-c[0]+1,h=c[3]-c[1]+1;
    return c[4]>=minArea&&w>=Math.max(3,W*0.02)&&w<=W*0.22&&h>=Math.max(2,H*0.01)&&h<=H*0.16&&w/h>0.5&&w/h<4;});
  let best=null;
  for(const p of cs)for(const q of cs){if(p===q)continue;
    const pcx=(p[0]+p[2])/2,qcx=(q[0]+q[2])/2; if(pcx>=qcx)continue;
    const pcy=(p[1]+p[3])/2,qcy=(q[1]+q[3])/2;
    if(Math.abs(pcy-qcy)>Math.max(12,H*0.04))continue;
    const ratio=Math.min(p[4],q[4])/Math.max(p[4],q[4]); if(ratio<0.35)continue;
    const gap=qcx-pcx; if(gap<W*0.08||gap>W*0.55)continue;
    const score=ratio*100-Math.abs(pcy-qcy);
    if(!best||score>best[0])best=[score,p,q];}
  if(!best)return null;
  return [best[1],best[2]].map(c=>{const w=c[2]-c[0]+1,h=c[3]-c[1]+1;
    return [Math.max(0,c[0]-w*0.5),Math.max(0,c[1]-h*0.7),Math.min(W,c[2]+w*0.5),Math.min(H,c[3]+h*0.9)];});
}
const REFINED_BLINK_POSES = new Set([
  'glance', 'doze', 'phone', 'blank', 'surprise', 'huglegs', 'sniff',
  'sitgrieve', 'scratch', 'footup', 'liechin', 'liehead', 'lieknee', 'typing', 'shy'
]);
export function buildClosedMap(sprites, eyeCoarse = EYE_COARSE, eyeFixed = EYE_FIXED) {
  // sprites: Map key -> canvas（原尺寸）；合成时在副本上操作，绝不改睁眼素材
  const map = new Map();
  for (const key of Object.keys(eyeCoarse || {})) {
    const src = sprites.get(key);
    if (!src) continue;
    try {
      const out = synthClosed(cloneCanvas(src), eyeCoarse[key], false, REFINED_BLINK_POSES.has(key));
      if (out) map.set(key, out);
    } catch (e) { /* 忽略单帧失败 */ }
  }
  for (const [key, src] of sprites) {
    if (map.has(key) || (eyeCoarse && eyeCoarse[key]) || (eyeFixed && eyeFixed[key])) continue;
    try { const coarse = detectEyeCoarse(src);
      if (coarse) { const out = synthClosed(cloneCanvas(src), coarse, false, REFINED_BLINK_POSES.has(key)); if (out) map.set(key, out); }
    } catch (e) {}
  }
  for (const key of Object.keys(eyeFixed || {})) {
    const src = sprites.get(key);
    if (!src) continue;
    try {
      const out = synthClosed(cloneCanvas(src), eyeFixed[key], true, REFINED_BLINK_POSES.has(key));
      if (out) map.set(key, out);
    } catch (e) { /* 忽略单帧失败 */ }
  }
  return map;
}


export const MAX_EYE_BOXES = 8;
export const MAX_EYE_GROUPS = 4;

export function eyeBoxGroup(rect) {
  if (!Array.isArray(rect) || rect.length < 6) return 0;
  const g = Number(rect[5]);
  return Number.isFinite(g) ? Math.max(0, Math.min(MAX_EYE_GROUPS - 1, Math.round(g))) : 0;
}


// 按眼组读取绑定的眨眼间隔与闭眼时长（组专属配置 > 动作默认配置 > 兜底默认），
// 保证同一眼组内所有眼睛严格共用同一套参数与动画计时。
export function resolveBlinkGroupTiming(blinkCfg, groupIdx = 0, fallbackGap = [2, 6], fallbackDur = [0.12, 0.30]) {
  const gKey = String(Math.max(0, Math.min(MAX_EYE_GROUPS - 1, Math.round(Number(groupIdx) || 0))));
  const groups = blinkCfg && blinkCfg.groups && typeof blinkCfg.groups === 'object' ? blinkCfg.groups : null;
  const gCfg = groups ? (groups[gKey] || groups[Number(gKey)] || null) : null;
  const rawGap = (gCfg && Array.isArray(gCfg.gap) && gCfg.gap.length >= 2)
    ? gCfg.gap
    : ((blinkCfg && Array.isArray(blinkCfg.gap) && blinkCfg.gap.length >= 2) ? blinkCfg.gap : fallbackGap);
  const rawDur = (gCfg && Array.isArray(gCfg.dur) && gCfg.dur.length >= 2)
    ? gCfg.dur
    : ((blinkCfg && Array.isArray(blinkCfg.dur) && blinkCfg.dur.length >= 2) ? blinkCfg.dur : fallbackDur);
  const g0 = Math.max(0.3, Number(rawGap[0]) || fallbackGap[0]);
  const g1 = Math.max(g0, Number(rawGap[1]) || fallbackGap[1]);
  const d0 = Math.max(0.05, Number(rawDur[0]) || fallbackDur[0]);
  const d1 = Math.max(d0, Number(rawDur[1]) || fallbackDur[1]);
  return { gap: [g0, g1], dur: [d0, d1] };
}

export function groupEyeBoxes(boxes) {
  if (!Array.isArray(boxes) || !boxes.length) return [];
  const buckets = new Map();
  for (const r of boxes) {
    if (!Array.isArray(r) || r.length < 4) continue;
    const g = eyeBoxGroup(r);
    if (!buckets.has(g)) buckets.set(g, []);
    buckets.get(g).push(r);
  }
  return Array.from(buckets.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([group, list]) => ({ group, boxes: list }));
}

// 仅保留指定分组眼睛区域（含旋转外接盒与 4px 羽化边距）的透明闭眼贴片，
// 使多个角色分组同时眨眼时可独立叠加、互不覆盖。
export function synthClosedGroupPatch(sourceCanvas, groupBoxes, fixed = true, refined = false) {
  if (!sourceCanvas || !Array.isArray(groupBoxes) || !groupBoxes.length) return null;
  const W = sourceCanvas.width, H = sourceCanvas.height;
  if (W <= 0 || H <= 0) return null;
  const full = synthClosed(cloneCanvas(sourceCanvas), groupBoxes, fixed, refined);
  if (!full) return null;
  const patch = document.createElement('canvas');
  patch.width = W;
  patch.height = H;
  const pctx = patch.getContext('2d');
  const pad = 4;
  let copied = 0;
  for (const r of groupBoxes) {
    if (!Array.isArray(r) || r.length < 4) continue;
    const x0 = Number(r[0]) || 0, y0 = Number(r[1]) || 0;
    const x1 = Number(r[2]) || 0, y1 = Number(r[3]) || 0;
    const deg = r.length >= 5 && Number.isFinite(Number(r[4])) ? Number(r[4]) : 0;
    const cx = (x0 + x1) * 0.5, cy = (y0 + y1) * 0.5;
    const hw = Math.abs(x1 - x0) * 0.5 + pad;
    const hh = Math.abs(y1 - y0) * 0.5 + pad;
    const rad = deg * Math.PI / 180;
    const cosA = Math.abs(Math.cos(rad)), sinA = Math.abs(Math.sin(rad));
    const ex = hw * cosA + hh * sinA;
    const ey = hw * sinA + hh * cosA;
    const ax0 = Math.max(0, Math.floor(cx - ex));
    const ay0 = Math.max(0, Math.floor(cy - ey));
    const ax1 = Math.min(W, Math.ceil(cx + ex));
    const ay1 = Math.min(H, Math.ceil(cy + ey));
    if (ax1 <= ax0 || ay1 <= ay0) continue;
    pctx.drawImage(full, ax0, ay0, ax1 - ax0, ay1 - ay0, ax0, ay0, ax1 - ax0, ay1 - ay0);
    copied++;
  }
  return copied > 0 ? patch : null;
}

export function buildClosedGroupsMap(sprites, eyeFixed = {}) {
  const map = new Map();
  for (const key of Object.keys(eyeFixed || {})) {
    const src = sprites.get(key);
    if (!src) continue;
    const groups = groupEyeBoxes(eyeFixed[key]);
    if (groups.length < 2) continue;
    const refined = REFINED_BLINK_POSES.has(key);
    const out = [];
    for (const g of groups) {
      try {
        const patch = synthClosedGroupPatch(src, g.boxes, true, refined);
        if (patch) out.push({ group: g.group, canvas: patch });
      } catch (_) {}
    }
    if (out.length >= 2) map.set(key, out);
  }
  return map;
}

/**
 * 添加眼睛选区时的默认分组：每组满 2 只眼后，再添加自动切换到下一个未满 2 只眼的分组（组1→组2→组3→组4）。
 */
export function nextAutoEyeGroup(existingList, selectedGrp = 0) {
  const base = Number.isFinite(Number(selectedGrp))
    ? Math.max(0, Math.min(MAX_EYE_GROUPS - 1, Math.round(Number(selectedGrp))))
    : 0;
  const list = Array.isArray(existingList) ? existingList : [];
  const countOf = g => list.reduce((n, b) => n + (eyeBoxGroup(b) === g ? 1 : 0), 0);
  if (countOf(base) < 2) return base;
  for (let g = base + 1; g < MAX_EYE_GROUPS; g++) {
    if (countOf(g) < 2) return g;
  }
  return base;
}
