// 角色助手：主编辑器画布、任务栏坐姿预览与动作总览网格渲染
import { normalizeManifest, resolveAssetUrls } from '../character.js';
import { loadMediaFrames } from '../anim_decoder.js';
import { sourceToCanvas, computeOpaqueBounds, computeAutoFit } from '../matting.js';
import { groupEyeBoxes, resolveBlinkGroupTiming, synthClosed, synthClosedGroupPatch } from '../eyes.js';
import { applyMicroRegionToCanvas } from '../shared/micro_motion.js';
import { seatPreviewBounds, seatPreviewGeom } from '../shared/math.js';
import { computeFrameLayout, resolveFrameCoordIdx } from '../shared/frame_layout.js';
import { drawMicroFxRegion, isMicroOverlayFxMode } from '../shared/micro_fx.js';
import { CS, clamp, drawInfiniteChecker, editedAssets, effectiveFrameParams, effectiveGrabPoint, frameMatteMap, mediaCache, pendingDeleteAssets, pendingRawBlobs, rawSourceBackup, refreshLivePetScale, resolvePreviewCharScale, sessionChars, syncViewportCanvasSize , $ } from './state.js';
import { assetRootFor, getActionMedia } from './media.js';
import { buildExportManifest, resetHistory, syncCanvasInputs, updateSaveUI } from './history.js';
import { drawMicroOverlays, effectiveBlinkCfg, effectiveEyeFixedList, effectiveMicroMotionCfg, listVisibleBoxes, microRegionsOf } from './geometry.js';
import { renderActionList, renderSourceSelectors, selectAction, syncInputs } from './actions_ui.js';

export function drawCrosshair(ctx, x, y, color, label) {
  ctx.save();
  ctx.strokeStyle = 'rgba(0,0,0,0.75)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(x - 22, y); ctx.lineTo(x + 22, y);
  ctx.moveTo(x, y - 22); ctx.lineTo(x, y + 22);
  ctx.stroke();

  ctx.strokeStyle = color;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(0, y); ctx.lineTo(ctx.canvas.width, y);
  ctx.moveTo(x, 0); ctx.lineTo(x, ctx.canvas.height);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(x, y, 6, 0, Math.PI * 2);
  ctx.stroke();

  ctx.font = 'bold 11px Consolas, sans-serif';
  const tw = ctx.measureText(label).width;
  const lx = Math.min(ctx.canvas.width - tw - 10, x + 10);
  const ly = Math.max(18, y - 10);
  ctx.fillStyle = 'rgba(15,18,24,0.85)';
  ctx.fillRect(lx - 4, ly - 13, tw + 8, 17);
  ctx.fillStyle = color;
  ctx.fillText(label, lx, ly);
  ctx.restore();
}


// 编辑器变换映射：图像坐标经镜像/绕锚点旋转/体型缩放 s 后落到画布，
// 画布尺寸取图像与全部可见选区框（含手柄与旋转钮）的联合包围盒，避免超界选区被裁切；
// 编辑逻辑仍用图像坐标，指针逆变换回图像坐标。
export function computeEditorView(mf, f, zoomVal, act = null) {
  const ax = Number.isFinite(f.ax) ? f.ax : mf.w * 0.5;
  const ay = Number.isFinite(f.ay) ? f.ay : mf.h * 0.85;
  // 以图像中心为编辑视口原点（与落地锚点 ax/ay 解耦）：拖动落地锚点时图不动、锚点跟鼠标动
  const pivX = mf.w * 0.5;
  const pivY = mf.h * 0.5;
  const fs = Number.isFinite(f.s) && f.s > 0 ? f.s : 1;
  const rot = Number(f.rot) || 0;
  const rad = rot * Math.PI / 180;
  const cosA = Math.cos(rad), sinA = Math.sin(rad);
  const fx = f.flipX ? -1 : 1, fy = f.flipY ? -1 : 1;
  const toView = (x, y) => {
    const px = (x - pivX) * fx, py = (y - pivY) * fy;
    return [px * cosA - py * sinA, px * sinA + py * cosA];
  };
  const imgPts = [[0,0],[mf.w,0],[0,mf.h],[mf.w,mf.h]].map(([x,y]) => toView(x, y));
  const imgMinX = Math.min(...imgPts.map(q=>q[0])), imgMaxX = Math.max(...imgPts.map(q=>q[0]));
  const imgMinY = Math.min(...imgPts.map(q=>q[1])), imgMaxY = Math.max(...imgPts.map(q=>q[1]));
  let minX = imgMinX, maxX = imgMaxX, minY = imgMinY, maxY = imgMaxY;
  const rawK = zoomVal * fs;
  const safeK = Math.max(0.08, rawK);
  const maxPad = Math.max(mf.w, mf.h) * 0.5;
  const handleDist = Math.min(maxPad, 28 / safeK);
  const boxPad = Math.min(maxPad, 22 / safeK);
  const expandWithPt = (vx, vy, pad = 0) => {
    if (vx - pad < minX) minX = vx - pad;
    if (vx + pad > maxX) maxX = vx + pad;
    if (vy - pad < minY) minY = vy - pad;
    if (vy + pad > maxY) maxY = vy + pad;
  };
  if (act) {
    for (const item of listVisibleBoxes(act, mf)) {
      const obb = item.obb;
      const br = (obb.deg || 0) * Math.PI / 180;
      const bc = Math.cos(br), bs = Math.sin(br);
      const hw = obb.w * 0.5, hh = obb.h * 0.5;
      for (const [lx, ly] of [[-hw,-hh],[hw,-hh],[hw,hh],[-hw,hh],[0,-hh - handleDist]]) {
        const [vx, vy] = toView(obb.cx + lx * bc - ly * bs, obb.cy + lx * bs + ly * bc);
        expandWithPt(vx, vy, boxPad);
      }
    }
  }
  if (typeof CS.boxInteract !== 'undefined' && CS.boxInteract && CS.boxInteract.op === 'create') {
    for (const [ix, iy] of [[CS.boxInteract.x0, CS.boxInteract.y0], [CS.boxInteract.x1, CS.boxInteract.y1]]) {
      const [vx, vy] = toView(ix, iy);
      expandWithPt(vx, vy, boxPad * 0.6);
    }
  }
  const hasExtraMargin = minX < imgMinX - 0.5 || minY < imgMinY - 0.5 || maxX > imgMaxX + 0.5 || maxY > imgMaxY + 0.5;
  const bw = Math.max(1, maxX - minX);
  const bh = Math.max(1, maxY - minY);
  const dpr = CS.editorCam.dpr || 1;
  const ox = CS.editorCam.vw * 0.5 + CS.editorCam.panX;
  const oy = CS.editorCam.vh * 0.5 + CS.editorCam.panY;
  return { k: rawK * dpr, rawK, dpr, ox, oy, ax, ay, pivX, pivY, minX, maxX, minY, maxY, rot, flipX: !!f.flipX, flipY: !!f.flipY, bw, bh, fs, hasExtraMargin };
}
export function imgToCanvasPt(x, y) {
  const v = CS.editorView;
  if (!v) return [x * CS.zoom, y * CS.zoom];
  const rad = v.rot * Math.PI / 180;
  const cosA = Math.cos(rad), sinA = Math.sin(rad);
  const ox0 = Number.isFinite(v.pivX) ? v.pivX : v.ax;
  const oy0 = Number.isFinite(v.pivY) ? v.pivY : v.ay;
  const px = (x - ox0) * (v.flipX ? -1 : 1), py = (y - oy0) * (v.flipY ? -1 : 1);
  const vx = px * cosA - py * sinA, vy = px * sinA + py * cosA;
  return [(v.ox + vx * v.rawK) * v.dpr, (v.oy + vy * v.rawK) * v.dpr];
}
export function canvasToImgPt(cx, cy) {
  const v = CS.editorView;
  if (!v) return [cx / CS.zoom, cy / CS.zoom];
  const rad = v.rot * Math.PI / 180;
  const cosA = Math.cos(rad), sinA = Math.sin(rad);
  const ox0 = Number.isFinite(v.pivX) ? v.pivX : v.ax;
  const oy0 = Number.isFinite(v.pivY) ? v.pivY : v.ay;
  const qx = (cx / v.dpr - v.ox) / Math.max(1e-6, v.rawK);
  const qy = (cy / v.dpr - v.oy) / Math.max(1e-6, v.rawK);
  const px = qx * cosA + qy * sinA, py = -qx * sinA + qy * cosA;
  return [ox0 + px * (v.flipX ? -1 : 1), oy0 + py * (v.flipY ? -1 : 1)];
}
export function editorK() { return CS.editorView ? CS.editorView.k : CS.zoom; }

export function applyCanvasBgClass() {
  const c = $('editCanvas');
  if (!c) return;
  c.classList.remove('checker', 'bg-theme', 'bg-dark', 'bg-white', 'bg-black', 'bg-magenta');
  c.classList.add(CS.matteBgStyle === 'checker' ? 'checker' : `bg-${CS.matteBgStyle}`);
}

export async function drawEditor() {
  const seq = ++CS.editorRenderSeq;
  const act = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
  if (!act) return;
  let media = await getActionMedia(CS.curSpec, CS.curVariant, act);
  if (seq !== CS.editorRenderSeq) return;
  let mf = media[Math.min(CS.curFrameIdx, media.length - 1)];
  if (!mf) {
    // 加载瞬时失败（保存后 rev 变更/缓存清理竞态）：清缓存重试一次，
    // 仍失败保留上一帧不空白
    mediaCache.clear();
    media = await getActionMedia(CS.curSpec, CS.curVariant, act);
    if (seq !== CS.editorRenderSeq) return;
    mf = media[Math.min(CS.curFrameIdx, media.length - 1)];
    if (!mf) return;
  }

  CS.lastEditorFrameSize = { w: mf.w, h: mf.h };
  $('imgSizeBadge').textContent = `原图 ${mf.w}×${mf.h}`;
  applyCanvasBgClass();
  const coordIdx = resolveFrameCoordIdx(media, CS.curFrameIdx, act.frames.length);
  const f = effectiveFrameParams(act, coordIdx);
  CS.lastEditorParams = { ...f };
  const c = $('editCanvas');
  const wrap = $('canvasWrap');
  const vp = syncViewportCanvasSize(c, wrap, CS.editorCam);
  CS.editorView = computeEditorView(mf, f, CS.zoom, act);
  const v = CS.editorView;
  const ctx = c.getContext('2d');
  drawInfiniteChecker(ctx, vp.vw, vp.vh, CS.editorCam.panX, CS.editorCam.panY, vp.dpr, CS.matteBgStyle, CS.theme);
  // Subtle infinite-canvas world crosshair at anchor origin (0,0)
  ctx.save();
  ctx.setTransform(vp.dpr, 0, 0, vp.dpr, 0, 0);
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, v.oy); ctx.lineTo(vp.vw, v.oy);
  ctx.moveTo(v.ox, 0); ctx.lineTo(v.ox, vp.vh);
  ctx.stroke();
  ctx.restore();
  // Frame boundary shadow & dashed outline in world space
  const ic = [[0,0],[mf.w,0],[mf.w,mf.h],[0,mf.h]].map(([ix, iy]) => imgToCanvasPt(ix, iy));
  ctx.save();
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
  ctx.lineWidth = Math.max(1, vp.dpr);
  ctx.setLineDash([5 * vp.dpr, 4 * vp.dpr]);
  ctx.beginPath();
  ctx.moveTo(ic[0][0], ic[0][1]);
  ctx.lineTo(ic[1][0], ic[1][1]);
  ctx.lineTo(ic[2][0], ic[2][1]);
  ctx.lineTo(ic[3][0], ic[3][1]);
  ctx.closePath();
  ctx.stroke();
  ctx.restore();
  const ax = Number.isFinite(f.ax) ? f.ax : Math.round(mf.w * 0.5);
  const ay = Number.isFinite(f.ay) ? f.ay : Math.round(mf.h * 0.85);
  const [cax, cay] = imgToCanvasPt(ax, ay);
  // 锚点下方联动同色虚线（置于角色底层）：标示当前系统真实任务栏高度对应的底边位置
  {
    const realTaskbarLogicalH = Math.max(16, Number(CS.liveTaskbarLogicalH) || 48);
    const charScaleRef = Math.max(0.005, resolvePreviewCharScale(CS.curSpec, CS.liveCfg));
    const cvH = (CS.curSpec && CS.curSpec.canvas && CS.curSpec.canvas.height) || 560;
    const taskbarWorldH = Math.min(Math.max(cvH, 200) * 4, realTaskbarLogicalH / charScaleRef);
    const taskbarBottomY = cay + taskbarWorldH * CS.zoom * v.dpr;
    if (Number.isFinite(taskbarBottomY) && taskbarBottomY > cay + 1) {
      ctx.save();
      ctx.strokeStyle = '#00f0ff';
      ctx.globalAlpha = 0.72;
      ctx.lineWidth = Math.max(1.2, 1.5 * v.dpr);
      ctx.setLineDash([7 * v.dpr, 5 * v.dpr]);
      ctx.beginPath();
      ctx.moveTo(0, taskbarBottomY);
      ctx.lineTo(c.width, taskbarBottomY);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = `bold ${Math.round(11 * v.dpr)}px sans-serif`;
      const tbLabel = '桌面界限示意';
      const tw = ctx.measureText(tbLabel).width;
      const lx = Math.max(8 * v.dpr, c.width - tw - 14 * v.dpr);
      const ly = taskbarBottomY - 6 * v.dpr;
      ctx.fillStyle = 'rgba(0,0,0,0.68)';
      ctx.fillRect(lx - 4 * v.dpr, ly - 11 * v.dpr, tw + 8 * v.dpr, 15 * v.dpr);
      ctx.fillStyle = '#00f0ff';
      ctx.fillText(tbLabel, lx, ly);
      ctx.restore();
    }
  }
  ctx.imageSmoothingEnabled = v.rawK < 2;
  ctx.save();
  ctx.translate(v.ox * v.dpr, v.oy * v.dpr);
  if (v.rot) ctx.rotate(v.rot * Math.PI / 180);
  ctx.scale((v.flipX ? -1 : 1) * v.k, (v.flipY ? -1 : 1) * v.k);
  ctx.translate(-v.pivX, -v.pivY);
  ctx.drawImage(mf.source, 0, 0, mf.w, mf.h);
  ctx.restore();

  drawCrosshair(ctx, cax, cay, '#00f0ff', `锚点 (${ax}, ${ay})`);
  {
    ctx.save();
    ctx.font = `bold ${Math.round(11 * v.dpr)}px sans-serif`;
    const barHint = '任务栏位置示意';
    const tw = ctx.measureText(barHint).width;
    const lx = Math.max(8 * v.dpr, c.width - tw - 14 * v.dpr);
    const ly = Math.min(c.height - 6 * v.dpr, cay + 15 * v.dpr);
    ctx.fillStyle = 'rgba(0,0,0,0.68)';
    ctx.fillRect(lx - 4 * v.dpr, ly - 11 * v.dpr, tw + 8 * v.dpr, 15 * v.dpr);
    ctx.fillStyle = '#00f0ff';
    ctx.fillText(barHint, lx, ly);
    ctx.restore();
  }
  const gp = effectiveGrabPoint(act);
  if (gp) {
    const [cgx, cgy] = imgToCanvasPt(gp.x, gp.y);
    drawCrosshair(ctx, cgx, cgy, '#39ff14', `抓点 (${gp.x}, ${gp.y})`);
  }
  if (CS.matteOpen && CS.matteState.seeds.length) {
    ctx.save();
    for (const s of CS.matteState.seeds) {
      const sx = Array.isArray(s) ? s[0] : s.x;
      const sy = Array.isArray(s) ? s[1] : s.y;
      ctx.fillStyle = '#fbbf24';
      ctx.strokeStyle = '#111827';
      ctx.lineWidth = 2;
      ctx.beginPath();
      const [csx, csy] = imgToCanvasPt(sx, sy);
      ctx.arc(csx, csy, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }
  if (CS.matteOpen && (CS.editMode === 'erase' || CS.editMode === 'restore') && CS.lastHoverPt) {
    ctx.save();
    ctx.strokeStyle = CS.editMode === 'erase' ? '#f87171' : '#4ade80';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    const [chx, chy] = imgToCanvasPt(CS.lastHoverPt[0], CS.lastHoverPt[1]);
    ctx.arc(chx, chy, Math.max(2, CS.brushSize * editorK()), 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
  drawMicroOverlays(ctx, mf);
}

// 选区 OBB 工具：统一将微动归一化框 / 眼睛像素框转为画布像素中心矩形 { cx, cy, w, h, deg }

export function pickAnimFrame(media, act, tSec) {
  if (!media.length) return null;
  if (media.length === 1 || !CS.animOn) {
    const idx = Math.min(CS.curFrameIdx, media.length - 1);
    return { item: media[idx], idx };
  }
  const durs = media.map(m => Math.max(0.03, m.dur || act.frameDur || 0.24));
  const total = durs.reduce((a, b) => a + b, 0);
  let t = tSec % total;
  for (let i = 0; i < media.length; i++) {
    if (t < durs[i] || i === media.length - 1) return { item: media[i], idx: i };
    t -= durs[i];
  }
  return { item: media[0], idx: 0 };
}

export function frameBounds(cv, mf, f) {
  const ax = Number.isFinite(f.ax) ? f.ax : mf.w * 0.5;
  const ay = Number.isFinite(f.ay) ? f.ay : mf.h * 0.85;
  const fs = Number.isFinite(f.s) ? f.s : 1;
  const rad = (Number(f.rot) || 0) * Math.PI / 180;
  const cosA = Math.cos(rad), sinA = Math.sin(rad);
  const pts = [[0,0],[mf.w,0],[0,mf.h],[mf.w,mf.h]].map(([x,y]) => {
    const px = (x - ax) * (f.flipX ? -1 : 1), py = (y - ay) * (f.flipY ? -1 : 1);
    return [cv.anchorX + (px * cosA - py * sinA) * fs, cv.anchorY + (px * sinA + py * cosA) * fs];
  });
  return { x0: Math.min(...pts.map(p=>p[0])), y0: Math.min(...pts.map(p=>p[1])),
           x1: Math.max(...pts.map(p=>p[0])), y1: Math.max(...pts.map(p=>p[1])), ax, ay, fs };
}
export function drawFrameTransformed(ctx, src, mf, f, cv, scale, ox, oy) {
  const lay = computeFrameLayout({
    iw: mf.w,
    ih: mf.h,
    CW: cv.width || mf.w,
    CH: cv.height || mf.h,
    anchorX: cv.anchorX,
    anchorY: cv.anchorY,
    s: Number.isFinite(f.s) ? f.s : 1,
    ax: f.ax,
    ay: f.ay,
    rot: f.rot,
    flipX: f.flipX,
    flipY: f.flipY,
    isProxy: true,
    hasExplicitScale: true,
  });
  ctx.save();
  ctx.translate(ox + lay.anchorX * scale, oy + lay.anchorY * scale);
  if (lay.rot) ctx.rotate(lay.rot * Math.PI / 180);
  ctx.scale((lay.flipX ? -1 : 1) * lay.s * scale, (lay.flipY ? -1 : 1) * lay.s * scale);
  ctx.drawImage(src, -lay.ax, -lay.ay, lay.iw, lay.ih);
  ctx.restore();
}
export function applyMicroRegionPreview(tmp, reg, fs, scale, tSec) {
  const tc = tmp.getContext('2d');
  const rawAmp = Number(reg.amp) > 0 ? Number(reg.amp) : 6;
  const ampPx = Math.max(0.5, rawAmp * fs * scale);
  const period = Math.max(0.4, Number(reg.period) > 0 ? Number(reg.period) : 3);
  const sVal = Math.sin((tSec / period) * Math.PI * 2);
  applyMicroRegionToCanvas(tc, tmp.width, tmp.height, {
    bx0: reg.box[0] * tmp.width,
    by0: reg.box[1] * tmp.height,
    bx1: reg.box[2] * tmp.width,
    by1: reg.box[3] * tmp.height,
    angleDeg: Number(reg.angle) || 0,
    mode: reg.mode || 'sway',
    rawAmp,
    ampPx,
    sVal,
    nodTopHinge: (reg.box[1] + reg.box[3]) > 1.0,
    quantizeTranslation: false,
  });
}

const _rigidTaskbarCache = { key: '', canvas: null, w: 0, h: 0 };

function getRigidTaskbarImage(isLightTheme, tbPx) {
  const roundedH = Math.max(16, Math.round(tbPx));
  const w = Math.max(640, Math.round(roundedH * 15));
  const h = roundedH;
  const dpr = 2;
  const key = `${isLightTheme ? 'L' : 'D'}:${w}x${h}`;
  if (_rigidTaskbarCache.key === key && _rigidTaskbarCache.canvas) {
    return _rigidTaskbarCache;
  }
  if (typeof document === 'undefined' || !document.createElement) return null;
  const off = document.createElement('canvas');
  off.width = Math.round(w * dpr);
  off.height = Math.round(h * dpr);
  const octx = off.getContext('2d');
  if (!octx) return null;
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);
  // 背景与顶边分割线
  octx.fillStyle = isLightTheme ? 'rgba(241, 245, 249, 0.94)' : 'rgba(28, 32, 42, 0.92)';
  octx.fillRect(0, 0, w, h);
  octx.fillStyle = isLightTheme ? 'rgba(15, 23, 42, 0.14)' : 'rgba(255, 255, 255, 0.14)';
  octx.fillRect(0, 0, w, 1);
  // 固定居中 Windows 11 图标占位（与任务栏画布完全绑定）
  const iconSz = Math.round(h * 0.44);
  const gap = Math.round(iconSz * 0.45);
  const count = 5;
  const totalW = count * iconSz + (count - 1) * gap;
  const startX = (w - totalW) * 0.5;
  const iconY = (h - iconSz) * 0.5;
  const qg = Math.max(1, iconSz * 0.12);
  const q = (iconSz - qg) * 0.5;
  octx.fillStyle = '#38bdf8';
  octx.fillRect(startX, iconY, q, q);
  octx.fillRect(startX + q + qg, iconY, q, q);
  octx.fillRect(startX, iconY + q + qg, q, q);
  octx.fillRect(startX + q + qg, iconY + q + qg, q, q);
  octx.fillStyle = isLightTheme ? 'rgba(71, 85, 105, 0.28)' : 'rgba(203, 213, 225, 0.28)';
  const r = Math.max(1.5, iconSz * 0.2);
  for (let i = 1; i < count; i++) {
    const ix = startX + i * (iconSz + gap);
    octx.beginPath();
    if (octx.roundRect) octx.roundRect(ix, iconY, iconSz, iconSz, r); else octx.rect(ix, iconY, iconSz, iconSz);
    octx.fill();
  }
  // 固定左右文字（随整张任务栏图等比缩放，不随视口重排）
  const fontSize = Math.round(h * 0.26);
  octx.font = `${fontSize}px sans-serif`;
  octx.textBaseline = 'middle';
  octx.fillStyle = isLightTheme ? 'rgba(71, 85, 105, 0.85)' : 'rgba(148, 163, 184, 0.85)';
  octx.textAlign = 'left';
  octx.fillText(`模拟任务栏 ${roundedH}px`, 16, h * 0.5);
  octx.fillStyle = isLightTheme ? 'rgba(15, 23, 42, 0.82)' : 'rgba(226, 232, 240, 0.82)';
  octx.textAlign = 'right';
  octx.fillText('12:30', w - 16, h * 0.5);
  _rigidTaskbarCache.key = key;
  _rigidTaskbarCache.canvas = off;
  _rigidTaskbarCache.w = w;
  _rigidTaskbarCache.h = h;
  return _rigidTaskbarCache;
}

export async function drawSeatPreview() {
  const seq = ++CS.seatRenderSeq;
  const c = $('seatCanvas');
  const ctx = c.getContext('2d');
  const cv = CS.curSpec.canvas;
  const act = CS.curSpec.actionMap.get(CS.curActId);
  const defId = CS.curSpec.bindings.default || CS.curSpec.defaultAction;
  let ghost = null;
  // 视口参考包围盒冻结：默认动作参考 bounds 按角色/变体/画布锚点缓存，
  // 当前是默认动作时同样参与视口计算（只是不画叠影），切换动作包围盒不变，
  // 落地锚点屏幕坐标基准不跳；冻结后编辑默认动作 s 也不反向缩放抵消预览。
  const refKey = [CS.curSpec.id, CS.curVariant, defId, cv.width, cv.height, cv.anchorX, cv.anchorY].join('|');
  const needGhost = CS.ghostOn && defId && CS.curActId !== defId;
  if (defId && CS.curSpec.actionMap.has(defId)) {
    const gAct = CS.curSpec.actionMap.get(defId);
    const gm = await getActionMedia(CS.curSpec, CS.curVariant, gAct);
    if (seq !== CS.seatRenderSeq) return;
    if (gm[0]) {
      const gf = effectiveFrameParams(gAct, 0);
      // 失效条件：角色/变体/默认绑定/画布锚点变更（refKey），或默认帧图片
      // 替换/重载（媒体对象、文件或尺寸变化）；编辑 s/锚点参数不失效，保持冻结。
      const cache = CS.seatRefBoundsCache;
      const stale = !cache || cache.key !== refKey || cache.source !== gm[0].source
        || cache.relFile !== gm[0].relFile || cache.w !== gm[0].w || cache.h !== gm[0].h;
      if (stale) {
        CS.seatRefBoundsCache = {
          key: refKey, bounds: frameBounds(cv, gm[0], gf),
          source: gm[0].source, relFile: gm[0].relFile, w: gm[0].w, h: gm[0].h,
        };
      }
      if (needGhost) ghost = { act: gAct, mf: gm[0], f: gf };
    } else if (!CS.seatRefBoundsCache || CS.seatRefBoundsCache.key !== refKey) {
      CS.seatRefBoundsCache = { key: refKey, bounds: null, source: null, relFile: '', w: 0, h: 0 };
    }
  }
  const refBounds = CS.seatRefBoundsCache && CS.seatRefBoundsCache.key === refKey
    ? CS.seatRefBoundsCache.bounds : null;
  // 预览视口锚定角色标准画布（及参考叠影 + 任务栏），不随当前动作的体型 s 反向缩放，
  // 从而拖动「体型 s」时人物（含多帧 WebP / GIF 全部帧）在预览中实时按真实比例变化。
  let cur = null;
  let allMedia = [];
  const tSec = performance.now() / 1000;
  if (act) {
    allMedia = await getActionMedia(CS.curSpec, CS.curVariant, act);
    if (seq !== CS.seatRenderSeq) return;
  }
  if (act && allMedia.length) {
    const picked = pickAnimFrame(allMedia, act, tSec);
    if (picked && picked.item) {
      const paramIdx = Number.isInteger(picked.item.sourceFrameIdx) ? picked.item.sourceFrameIdx : picked.idx;
      cur = { mf: picked.item, idx: picked.idx, f: effectiveFrameParams(act, paramIdx), tSec };
    }
  }
  const realTaskbarLogicalH = Math.max(16, Number(CS.liveTaskbarLogicalH) || 48);
  const charScaleRef = Math.max(0.005, resolvePreviewCharScale(CS.curSpec, CS.liveCfg));
  const taskbarWorldH = Math.min(Math.max(cv.height || 560, 200) * 4, realTaskbarLogicalH / charScaleRef);
  const shelfMargin = Math.max(taskbarWorldH + 10, 58);
  const bounds = seatPreviewBounds(cv, refBounds, shelfMargin);
  const pBody = c.parentElement;
  const vp = syncViewportCanvasSize(c, pBody, CS.seatCam);
  const rawPW = vp.vw;
  const rawPH = vp.vh;
  const geom = seatPreviewGeom(cv, bounds, rawPW, rawPH, CS.seatCam, CS.previewFit, CS.previewZoom);
  const scale = geom.scale, ox = geom.ox, oy = geom.oy;
  CS.lastPreviewScale = scale;
  CS.lastPreviewGeom = { scale, ox, oy, rawPW, rawPH };
  ctx.setTransform(vp.dpr, 0, 0, vp.dpr, 0, 0);
  ctx.imageSmoothingEnabled = CS.previewFit || CS.previewZoom < 2;
  const ax = geom.ax, ay = geom.ay;
  const isLightTheme = CS.theme === 'light';
  ctx.fillStyle = isLightTheme ? '#e8eef6' : '#1b1e25';
  ctx.fillRect(0, 0, rawPW, rawPH);
  // 模拟真实系统任务栏：整条任务栏烘焙为单一刚性图片，随缩放比例整体等比变换，元素绝对绑定不重排
  const taskbarH = taskbarWorldH * scale;
  if (taskbarH > 1 && ay < rawPH) {
    ctx.save();
    ctx.fillStyle = isLightTheme ? 'rgba(241, 245, 249, 0.94)' : 'rgba(28, 32, 42, 0.92)';
    ctx.fillRect(0, ay, rawPW, taskbarH);
    ctx.fillStyle = isLightTheme ? 'rgba(15, 23, 42, 0.14)' : 'rgba(255, 255, 255, 0.14)';
    ctx.fillRect(0, ay, rawPW, 1);
    const tbImg = getRigidTaskbarImage(isLightTheme, realTaskbarLogicalH);
    if (tbImg) {
      const tbScale = taskbarH / tbImg.h;
      const tbDrawW = tbImg.w * tbScale;
      const tbDrawX = ax - tbDrawW * 0.5;
      ctx.drawImage(tbImg.canvas, tbDrawX, ay, tbDrawW, taskbarH);
    }
    ctx.restore();
  }
  if (ghost) {
    ctx.save(); ctx.globalAlpha=0.26;
    drawFrameTransformed(ctx,ghost.mf.source,ghost.mf,ghost.f,cv,scale,ox,oy);
    ctx.restore();
  }
  if (act && cur) {
    const { mf, f, tSec } = cur;
    let drawSrc=mf.source;
    const bl=effectiveBlinkCfg(act);
    const effEyes=effectiveEyeFixedList(act,cur.idx);
    // 眨眼预览默认开启，用户可取消勾选「预览眨眼」关闭；多组眼框按组交错预览异步眨眼
    if (CS.blinkPreviewOn && CS.animOn) {
      if (bl.mode==='frame' && bl.closedFile && (tSec % 2.6) >= 2.2) {
        const bKey=`closed|${CS.curSpec.id}|${CS.curVariant}|${bl.closedFile}`;
        if (CS.previewBlinkCache.key!==bKey) {
          const urls=resolveAssetUrls(CS.curSpec,CS.curVariant,bl.closedFile,{assetRoot:assetRootFor(CS.curSpec),baseUrl:CS.curSpec.baseUrl});
          const cm=await loadMediaFrames(urls,bl.closedFile,{staticOnly:true}).catch(()=>null);
          if (seq!==CS.seatRenderSeq) return;
          CS.previewBlinkCache={key:bKey,canvas:cm&&cm.frames&&cm.frames[0]?cm.frames[0].source:null};
        }
        if (CS.previewBlinkCache.canvas) drawSrc=CS.previewBlinkCache.canvas;
      } else if (bl.mode==='auto' && Array.isArray(effEyes) && effEyes.length>=1) {
        const groups=groupEyeBoxes(effEyes);
        if (groups.length>=2) {
          const bKey=`groups|${CS.curSpec.id}|${CS.curVariant}|${CS.curActId}|${cur.idx}|${JSON.stringify(effEyes)}`;
          if (CS.previewBlinkCache.key!==bKey) {
            const copy=sourceToCanvas(mf.source);
            const refined=['glance','doze','phone','blank','surprise','huglegs','sniff','sitgrieve','scratch','footup','liechin','liehead','lieknee'].includes(CS.curActId) && (!act.frames||act.frames.length<=1);
            const patches=[];
            for (const g of groups) {
              const patch=synthClosedGroupPatch(copy,g.boxes,true,refined);
              if (patch) patches.push({group:g.group,canvas:patch});
            }
            CS.previewBlinkCache={key:bKey,canvas:null,groups:patches};
          }
          const patches=CS.previewBlinkCache.groups||[];
          const active=patches.filter((pItem,gIdx)=>{
            const gt=resolveBlinkGroupTiming(bl,pItem.group,[2,6],[0.12,0.30]);
            const dur=clamp((gt.dur[0]+gt.dur[1])*0.5,0.06,1.5);
            const gap=clamp((gt.gap[0]+gt.gap[1])*0.5,0.4,12);
            const period=gap+dur;
            const phase=(tSec+gIdx*0.83)%period;
            return phase>=period-dur;
          });
          if (active.length) {
            const comp=sourceToCanvas(mf.source);
            const cctx=comp.getContext('2d');
            for (const p of active) cctx.drawImage(p.canvas,0,0);
            drawSrc=comp;
          }
        } else if (groups.length===1) {
          const gt=resolveBlinkGroupTiming(bl,groups[0].group,[2,6],[0.12,0.30]);
          const dur=clamp((gt.dur[0]+gt.dur[1])*0.5,0.06,1.5);
          const gap=clamp((gt.gap[0]+gt.gap[1])*0.5,0.4,12);
          const period=gap+dur;
          if ((tSec % period) >= period - dur) {
            const bKey=`${CS.curSpec.id}|${CS.curVariant}|${CS.curActId}|${cur.idx}|${JSON.stringify(effEyes)}`;
            if (CS.previewBlinkCache.key!==bKey) {
              const copy=sourceToCanvas(mf.source);
              const refined=['glance','doze','phone','blank','surprise','huglegs','sniff','sitgrieve','scratch','footup','liechin','liehead','lieknee'].includes(CS.curActId) && (!act.frames||act.frames.length<=1);
              CS.previewBlinkCache={key:bKey,canvas:synthClosed(copy,effEyes,true,refined)||null};
            }
            if (CS.previewBlinkCache.canvas) drawSrc=CS.previewBlinkCache.canvas;
          }
        }
      }
    }
    const fs=Number.isFinite(f.s)?f.s:1;
    const allRegs=CS.animOn?microRegionsOf(effectiveMicroMotionCfg(act,cur.idx)).filter(r=>r.enabled!==false):[];
    const deformRegs=allRegs.filter(r=>!isMicroOverlayFxMode(r.mode));
    const fxRegs=allRegs.filter(r=>isMicroOverlayFxMode(r.mode));
    const fax=Number.isFinite(f.ax)?f.ax:mf.w*0.5;
    const fay=Number.isFinite(f.ay)?f.ay:mf.h*0.85;
    if (deformRegs.length) {
      const rawTW=Math.max(1,Math.round(mf.w*fs*scale));
      const rawTH=Math.max(1,Math.round(mf.h*fs*scale));
      const microCap=Math.min(1,768/Math.max(rawTW,rawTH));
      const tmp=document.createElement('canvas');
      tmp.width=Math.max(1,Math.round(rawTW*microCap));
      tmp.height=Math.max(1,Math.round(rawTH*microCap));
      tmp.getContext('2d').drawImage(drawSrc,0,0,tmp.width,tmp.height);
      for (const reg of deformRegs) applyMicroRegionPreview(tmp,reg,fs,scale*microCap,tSec);
      ctx.save();
      ctx.translate(ax,ay);
      if (Number(f.rot)) ctx.rotate(Number(f.rot)*Math.PI/180);
      ctx.scale(f.flipX?-1:1,f.flipY?-1:1);
      ctx.drawImage(tmp,-fax*fs*scale,-fay*fs*scale,mf.w*fs*scale,mf.h*fs*scale);
      ctx.restore();
    } else {
      drawFrameTransformed(ctx,drawSrc,mf,f,cv,scale,ox,oy);
    }
    if (fxRegs.length) {
      const sw=mf.w*fs*scale, sh=mf.h*fs*scale;
      const sx0=-fax*fs*scale, sy0=-fay*fs*scale;
      ctx.save();
      ctx.translate(ax,ay);
      if (Number(f.rot)) ctx.rotate(Number(f.rot)*Math.PI/180);
      ctx.scale(f.flipX?-1:1,f.flipY?-1:1);
      for (const reg of fxRegs) {
        const b=reg.box;
        drawMicroFxRegion(ctx, reg, { x: sx0+b[0]*sw, y: sy0+b[1]*sh, w: (b[2]-b[0])*sw, h: (b[3]-b[1])*sh }, tSec);
      }
      ctx.restore();
    }
  }
  ctx.strokeStyle='#00f0ff'; ctx.lineWidth=1.5;
  ctx.beginPath();
  ctx.moveTo(0,ay); ctx.lineTo(rawPW,ay);
  ctx.moveTo(ax,ay-14); ctx.lineTo(ax,ay+14);
  ctx.stroke();
  if (CS.pendingPrevZoomAnchor && pBody && CS.lastPreviewGeom) {
    const anchor = CS.pendingPrevZoomAnchor;
    CS.pendingPrevZoomAnchor = null;
    const g1 = CS.lastPreviewGeom;
    const r1 = c.getBoundingClientRect();
    if (r1.width > 0 && r1.height > 0) {
      const dispK1 = r1.width / Math.max(1, g1.rawPW);
      const px1 = r1.left + (g1.ox + anchor.wx * g1.scale) * dispK1;
      const py1 = r1.top + (g1.oy + anchor.wy * g1.scale) * dispK1;
      const maxL = Math.max(0, pBody.scrollWidth - pBody.clientWidth);
      const maxT = Math.max(0, pBody.scrollHeight - pBody.clientHeight);
      pBody.scrollLeft = clamp(pBody.scrollLeft + (px1 - anchor.clientX), 0, maxL);
      pBody.scrollTop = clamp(pBody.scrollTop + (py1 - anchor.clientY), 0, maxT);
    }
  }
}

export async function drawGridPreview() {
  const seq = ++CS.gridRenderSeq;
  const c = $('gridCanvas');
  const ctx = c.getContext('2d');
  const list = CS.curSpec.actions;
  const cols = 4;
  const rows = Math.max(1, Math.ceil(list.length / cols));
  const cellW = 165, cellH = 190;
  c.width = cols * cellW;
  c.height = rows * cellH;
  ctx.clearRect(0, 0, c.width, c.height);

  const cv = CS.curSpec.canvas;
  const s = Math.min((cellW - 14) / cv.width, (cellH - 30) / cv.height);
  for (let i = 0; i < list.length; i++) {
    const act = list[i];
    const col = i % cols, row = Math.floor(i / cols);
    const ox = col * cellW, oy = row * cellH;
    const baseY = oy + 12 + cv.anchorY * s;

    ctx.fillStyle = act.id === CS.curActId ? 'rgba(56,189,248,0.12)' : '#222630';
    ctx.fillRect(ox + 3, oy + 3, cellW - 6, cellH - 6);
    ctx.strokeStyle = act.id === CS.curActId ? '#38bdf8' : '#2f3442';
    ctx.strokeRect(ox + 3, oy + 3, cellW - 6, cellH - 6);

    ctx.strokeStyle = 'rgba(0,240,255,0.45)';
    ctx.beginPath();
    ctx.moveTo(ox + 6, baseY); ctx.lineTo(ox + cellW - 6, baseY);
    ctx.stroke();

    const media = await getActionMedia(CS.curSpec, CS.curVariant, act);
    if (seq !== CS.gridRenderSeq) return;
    if (media[0]) {
      const paramIdx = Number.isInteger(media[0].sourceFrameIdx) ? media[0].sourceFrameIdx : 0;
      const f = effectiveFrameParams(act, paramIdx);
      ctx.save();
      ctx.beginPath(); ctx.rect(ox + 3, oy + 3, cellW - 6, cellH - 6); ctx.clip();
      drawFrameTransformed(ctx, media[0].source, media[0], f, cv, s,
        ox + cellW / 2 - cv.anchorX * s, baseY - cv.anchorY * s);
      ctx.restore();
    }
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '11px sans-serif';
    ctx.fillText(act.label, ox + 8, oy + cellH - 10);
  }
}

export function drawPreviews() {
  if (CS.previewTab === 'seat') drawSeatPreview();
  else drawGridPreview();
}

// 高频输入时把编辑器+预览重绘合并到下一帧,同一帧内多次输入只画一次
export function scheduleDraw({ editor = true, previews = true } = {}) {
  CS.drawWantEditor = CS.drawWantEditor || editor;
  CS.drawWantPreviews = CS.drawWantPreviews || previews;
  if (CS.drawRafId) return;
  CS.drawRafId = requestAnimationFrame(() => {
    CS.drawRafId = 0;
    const wantEditor = CS.drawWantEditor;
    const wantPreviews = CS.drawWantPreviews;
    CS.drawWantEditor = false;
    CS.drawWantPreviews = false;
    if (wantEditor) drawEditor();
    if (wantPreviews) drawPreviews();
  });
}

export function clearEditingCaches() {
  for (const item of editedAssets.values()) {
    if (item && item.thumbUrl) URL.revokeObjectURL(item.thumbUrl);
  }
  editedAssets.clear();
  rawSourceBackup.clear();
  pendingRawBlobs.clear();
  pendingDeleteAssets.clear();
  frameMatteMap.clear();
  CS.hoverSample = { key: '', canvas: null, data: null, w: 0, h: 0 };
  CS.mattePreviewCache = { key: '', canvas: null };
  CS.compareOriginal = false;
  CS.curStroke = null;
}

// 旧角色清单未声明 canvas.effectiveH 时，在加载期（用户编辑前）按默认动作
// 当前显示尺寸实测非透明包围盒高度作为冻结参考，保存时盖章。必须在编辑前
// 捕获：若按编辑后的 s 盖章，本次调尺寸仍会被标尺抵消。
async function capturePendingEffectiveRef(spec, variantId) {
  CS.pendingEffectiveRef = null;
  // 内置角色已声明 effectiveH 会在下一行返回；本地覆盖清单是旧版未声明时同样要捕获盖章
  if (!spec) return;
  if (Number(spec.canvas && spec.canvas.effectiveH) > 0) return;
  const defId = spec.defaultAction || (spec.bindings && spec.bindings.default)
    || (spec.actions[0] && spec.actions[0].id);
  const act = defId && spec.actionMap.get(defId);
  if (!act) return;
  // 同步快照编辑前的 s，避免媒体异步加载期间用户先改了尺寸污染基线
  const effAtLoad = effectiveFrameParams(act, 0);
  const sAtLoad = Number(effAtLoad && effAtLoad.s);
  try {
    const media = await getActionMedia(spec, variantId, act);
    const mf = media && media[0];
    if (!mf || !mf.source) return;
    if (CS.curSpec !== spec) return; // 已切走，避免串到别的角色
    const bounds = computeOpaqueBounds(mf.source);
    if (!bounds || bounds.empty || !(bounds.h > 0)) return;
    let s = sAtLoad;
    if (!Number.isFinite(s) || s <= 0) {
      const cw = spec.canvas.width, ch = spec.canvas.height;
      const iw = mf.w || mf.source.width || 1;
      const ih = mf.h || mf.source.height || 1;
      // 与引擎 load 的自动适配口径一致
      s = (iw > cw * 0.92 || ih > ch * 0.92 || (bounds.w < cw * 0.22 && bounds.h < ch * 0.22))
        ? computeAutoFit(mf.source, spec.canvas).s : 1.0;
    }
    CS.pendingEffectiveRef = { charId: spec.id, effectiveH: Math.round(bounds.h * s) };
    if (!CS.userTouchedSinceLoad) {
      CS.initialSpecJson = JSON.stringify(buildExportManifest());
      CS.lastSavedManifestJson = CS.initialSpecJson;
      updateSaveUI();
    }
  } catch (_) { /* 捕获失败则保持旧实测口径，不阻断编辑 */ }
}

export function loadCharacterSpec(spec, labelInSession = null, sessionKey = null, preserveState = null) {
  CS.pendingPrevZoomAnchor = null;
  CS.lastPreviewGeom = null;
  clearTimeout(CS.autoSaveTimer);
  clearTimeout(CS.pendingDirtyTimer);
  CS.pendingDirtyTimer = 0;
  CS.pendingHistoryKey = '';
  clearEditingCaches();
  CS.userTouchedSinceLoad = false;
  CS.curSpec = normalizeManifest(JSON.parse(JSON.stringify(spec.raw || spec)), {
    id: spec.id,
    rev: spec.rev || 0,
    installed: !!spec.installed,
    isBuiltin: !!spec.builtin,
    hasOverride: !!spec.hasOverride,
    baseUrl: spec.baseUrl || '',
    blobMap: spec.blobMap || null,
    overrideFiles: spec.overrideFiles ? Array.from(spec.overrideFiles) : null,
    rawFileMap: spec.rawFileMap || null
  });
  // 多变体角色默认勾选「全变体」导出，避免其他变体的编辑被悄悄遗漏在本机
  if ($('chkExportAllVariants')) {
    $('chkExportAllVariants').checked = Array.isArray(CS.curSpec.variants) && CS.curSpec.variants.length > 1;
  }
  CS.selectedBox = null;
  CS.boxInteract = null;
  CS.previewBlinkCache = { key: '', canvas: null };
  CS.initialSpecJson = JSON.stringify(buildExportManifest());
  CS.lastSavedManifestJson = CS.initialSpecJson;
  CS.curSessionKey = sessionKey || CS.curSpec.id;
  if (labelInSession) {
    sessionChars.set(CS.curSessionKey, { spec: CS.curSpec, label: labelInSession });
  }
  CS.livePetScale = resolvePreviewCharScale(CS.curSpec, CS.liveCfg);
  refreshLivePetScale(CS.curSpec).then(() => {
    if (CS.curSpec) {
      drawEditor();
      if (CS.previewTab === 'seat') drawSeatPreview();
    }
  }).catch(() => {});
  CS.curVariant = (preserveState && preserveState.variant && CS.curSpec.variants.some(v => v.id === preserveState.variant))
    ? preserveState.variant
    : ((CS.curSpec.variants[0] && CS.curSpec.variants[0].id) || 'default');
  CS.curActId = (preserveState && preserveState.actId && CS.curSpec.actionMap.has(preserveState.actId))
    ? preserveState.actId
    : (CS.curSpec.defaultAction || (CS.curSpec.actions[0] && CS.curSpec.actions[0].id) || '');
  capturePendingEffectiveRef(CS.curSpec, CS.curVariant);

  renderSourceSelectors();
  syncCanvasInputs();
  renderActionList();
  selectAction(CS.curActId, !preserveState).then(async () => {
    if (preserveState && preserveState.frameIdx > 0) {
      const act = CS.curSpec.actionMap.get(CS.curActId);
      if (act && preserveState.frameIdx < act.frames.length) {
        CS.curFrameIdx = preserveState.frameIdx;
        $('frameSelect').value = String(CS.curFrameIdx);
        await syncInputs();
        await drawEditor();
        drawPreviews();
      }
    }
    if (!CS.userTouchedSinceLoad) {
      CS.lastSavedManifestJson = JSON.stringify(buildExportManifest());
      updateSaveUI();
    }
    resetHistory();
  });
}

