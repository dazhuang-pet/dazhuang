// 截图编辑器：整屏抓图 → 框选 + 简单标注（矩形/箭头/画笔/文字/马赛克）→ 保存 PNG / 复制
import { bridge } from './bridge.js';
import {
  normalizeSelection,
  selectionHandles,
  hitSelectionHandle,
  selectionCursor,
  applySelectionDrag,
  shapeBounds,
  findTopHitShapeIndex,
  computeToolbarPosition,
  pickActiveMonitorRect,
  computeOverlayHintPosition
} from './shared/shot_selection.js';

const view = document.getElementById('view');
const ctx = view.getContext('2d');
const FONT = '"Microsoft YaHei UI","Microsoft YaHei","PingFang SC",sans-serif';

let shot = null;          // { w, h, x, y, monX, monY, monW, monH } 物理像素
let base = null;          // 原始截图 canvas（物理像素）
let dpr = 1;
let tool = 'select';
let color = '#ff3b30';
let size = 4;
let sel = null;           // 框选区域（物理像素）
let selDrag = null;
let shape = null;         // 正在绘制的标注
let shapes = [];          // 已完成标注
let undoStack = [];       // 撤销历史（支持新增与橡皮擦删除恢复）
let erasing = false;      // 橡皮擦按住划过逐个删除
let eraserHoverIdx = -1;  // 橡皮擦悬停高亮的标记索引
let sizeDragging = false; // 是否正在拖动粗细滑块
let loadingShot = false;
let reloadQueued = false;
let ioBusy = false;
let closeTimer = 0;
let redrawRaf = 0;
let activeTextCancel = null;
let lastShotSeq = 0;

function scheduleRedraw() {
  if (!redrawRaf) {
    redrawRaf = requestAnimationFrame(() => {
      redrawRaf = 0;
      redraw();
    });
  }
}

function toast(msg, isErr = false) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.toggle('err', !!isErr);
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), 2200);
}

function logShot(msg) {
  try {
    if (window.__TAURI__ && window.__TAURI__.core) {
      window.__TAURI__.core.invoke('debug_log', { msg: 'shot: ' + String(msg) });
    }
  } catch (e) { /* 忽略 */ }
}

function activeMonCssRect(selRectCss = null, avoidPt = null) {
  if (!shot) return { left: 0, top: 0, width: window.innerWidth || 800, height: window.innerHeight || 600 };
  const r = view.getBoundingClientRect();
  const sx = (r.width || 1) / Math.max(1, shot.w);
  const sy = (r.height || 1) / Math.max(1, shot.h);
  const fallbackMon = {
    left: (shot.monX - shot.x) * sx,
    top: (shot.monY - shot.y) * sy,
    width: shot.monW * sx,
    height: shot.monH * sy
  };
  const mons = Array.isArray(shot.monitors) && shot.monitors.length
    ? shot.monitors.map(m => ({
        left: (m.x - shot.x) * sx,
        top: (m.y - shot.y) * sy,
        width: m.w * sx,
        height: m.h * sy
      }))
    : [fallbackMon];
  return pickActiveMonitorRect(mons, selRectCss, avoidPt, fallbackMon);
}

function selCssRect() {
  const r = normSel();
  if (!r || !shot) return null;
  const vr = view.getBoundingClientRect();
  const sx = (vr.width || 1) / Math.max(1, shot.w);
  const sy = (vr.height || 1) / Math.max(1, shot.h);
  const left = vr.left + r.x0 * sx;
  const top = vr.top + r.y0 * sy;
  const right = vr.left + r.x1 * sx;
  const bottom = vr.top + r.y1 * sy;
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

function positionUI(avoidPt = null) {
  const sr = selCssRect();
  const mon = activeMonCssRect(sr, avoidPt);
  const bar = document.getElementById('bar');
  const tip = document.getElementById('tip');
  const toastEl = document.getElementById('toast');
  const avoidRects = [];
  if (bar) {
    const bw = bar.offsetWidth || 540;
    const bh = bar.offsetHeight || 42;
    const pos = computeToolbarPosition(sr, { width: bw, height: bh }, mon, avoidPt, 10);
    bar.style.left = pos.left + 'px';
    bar.style.top = pos.top + 'px';
    avoidRects.push({ left: pos.left, top: pos.top, width: bw, height: bh });
    const pop = document.getElementById('sizePop');
    if (pop) {
      const below = pos.top < mon.top + 84;
      pop.classList.toggle('below', below);
      if (!pop.hidden) {
        const pr = pop.getBoundingClientRect();
        if (pr.width > 0 && pr.height > 0) avoidRects.push({ left: pr.left, top: pr.top, width: pr.width, height: pr.height });
      }
    }
  }
  if (tip) {
    const tipPos = computeOverlayHintPosition(
      { width: tip.offsetWidth || 320, height: tip.offsetHeight || 28 },
      mon, avoidRects, 'bottom', 8
    );
    tip.style.left = tipPos.left + 'px';
    tip.style.bottom = 'auto';
    tip.style.top = tipPos.top + 'px';
    tip.style.visibility = tipPos.hidden ? 'hidden' : '';
  }
  if (toastEl) {
    const toastPos = computeOverlayHintPosition(
      { width: toastEl.offsetWidth || 200, height: toastEl.offsetHeight || 34 },
      mon, avoidRects, 'top', 8
    );
    toastEl.style.left = toastPos.left + 'px';
    toastEl.style.top = toastPos.top + 'px';
  }
}

function setBarPassThrough(active) {
  const bar = document.getElementById('bar');
  if (bar) bar.classList.toggle('dragging-pass', !!active);
}

function measureTextWidth(s, fs) {
  ctx.save();
  ctx.font = `600 ${fs}px ${FONT}`;
  const w = ctx.measureText(s.text || '').width;
  ctx.restore();
  return w;
}

function commitShape(s) {
  shapes.push(s);
  undoStack.push({ op: 'add', shape: s });
}

function eraseAt(px, py) {
  const idx = findTopHitShapeIndex(shapes, px, py, dpr, measureTextWidth);
  if (idx < 0) return false;
  const [removed] = shapes.splice(idx, 1);
  undoStack.push({ op: 'erase', shape: removed, index: idx });
  eraserHoverIdx = findTopHitShapeIndex(shapes, px, py, dpr, measureTextWidth);
  scheduleRedraw();
  return true;
}

function performUndo() {
  if (undoStack.length) {
    const rec = undoStack.pop();
    if (rec.op === 'add') {
      const idx = shapes.lastIndexOf(rec.shape);
      if (idx >= 0) shapes.splice(idx, 1);
      else if (shapes.length) shapes.pop();
    } else if (rec.op === 'erase') {
      const at = Math.max(0, Math.min(rec.index, shapes.length));
      shapes.splice(at, 0, rec.shape);
    }
  } else if (shapes.length) {
    shapes.pop();
  }
  eraserHoverIdx = -1;
  redraw();
}

function updateSizePreview(showPop = false) {
  const dot = document.getElementById('sizeDot');
  const val = document.getElementById('sizeVal');
  const pop = document.getElementById('sizePop');
  const popDot = document.getElementById('sizePopDot');
  const popVal = document.getElementById('sizePopVal');
  const inlineDia = Math.max(4, Math.min(16, Math.round(size * 0.7 + 2)));
  const realDia = Math.max(2, Math.min(24, Math.round(size)));
  if (dot) {
    dot.style.width = inlineDia + 'px';
    dot.style.height = inlineDia + 'px';
    dot.style.background = color;
  }
  if (val) val.textContent = `${realDia}px`;
  if (popDot) {
    popDot.style.width = realDia + 'px';
    popDot.style.height = realDia + 'px';
    popDot.style.background = color;
  }
  if (popVal) popVal.textContent = `${realDia}px`;
  if (pop) pop.hidden = !showPop;
}

async function loadShot() {
  if (loadingShot) {
    reloadQueued = true;
    return;
  }
  loadingShot = true;
  try {
    do {
      reloadQueued = false;
      const data = await bridge.takeShotData();
      logShot('data ' + (data ? `${data.w}x${data.h}` : 'null'));
      if (!data || !data.w || !data.h) {
        toast('没有可用的截图数据', true);
        clearTimeout(closeTimer);
        closeTimer = setTimeout(() => bridge.closeShot(), 800);
        return;
      }
      if (data.seq && data.seq === lastShotSeq) {
        continue;
      }
      if (data.seq) lastShotSeq = data.seq;
      if (activeTextCancel) activeTextCancel();
      shapes = [];
      undoStack = [];
      sel = null;
      selDrag = null;
      shape = null;
      erasing = false;
      eraserHoverIdx = -1;
      setBarPassThrough(false);
      shot = {
        w: data.w, h: data.h, x: data.x || 0, y: data.y || 0,
        monX: Number.isFinite(data.monX) ? data.monX : (data.x || 0),
        monY: Number.isFinite(data.monY) ? data.monY : (data.y || 0),
        monW: Number.isFinite(data.monW) ? data.monW : data.w,
        monH: Number.isFinite(data.monH) ? data.monH : data.h,
        monitors: Array.isArray(data.monitors) ? data.monitors.filter(m => m && Number.isFinite(m.x) && Number.isFinite(m.y) && m.w > 0 && m.h > 0) : []
      };
      const protoBase = (bridge.info && bridge.info.shot_protocol_base) || 'http://petshot.localhost';
      const url = `${protoBase}/current.bmp?t=${Date.now()}`;
      const img = new Image();
      img.crossOrigin = 'anonymous';
      await new Promise((res, rej) => {
        img.onload = res;
        img.onerror = () => rej(new Error('load current.bmp failed'));
        img.src = url;
      });
      base = document.createElement('canvas');
      base.width = shot.w;
      base.height = shot.h;
      base.getContext('2d', { willReadFrequently: true }).drawImage(img, 0, 0);
      bridge.releaseShotRaw();
      layout();
      positionUI();
      redraw();
    } while (reloadQueued);
  } finally {
    loadingShot = false;
  }
}

function layout() {
  dpr = window.devicePixelRatio || 1;
  const vw = window.innerWidth || shot.w;
  const vh = window.innerHeight || shot.h;
  view.width = shot.w;
  view.height = shot.h;
  view.style.width = (shot.w / dpr) + 'px';
  view.style.height = (shot.h / dpr) + 'px';
  // 画布铺满窗口（抓屏尺寸与虚拟屏幕一致），仅实际缩小时等比缩放，避免 subpixel 触发轻微模糊
  const k = Math.min(1, vw / (shot.w / dpr), vh / (shot.h / dpr));
  view.style.transformOrigin = '0 0';
  view.style.transform = k < 0.995 ? `scale(${k})` : '';
  view._k = k;
}

function toImg(ev) {
  const r = view.getBoundingClientRect();
  return [
    (ev.clientX - r.left) * (shot.w / Math.max(1, r.width)),
    (ev.clientY - r.top) * (shot.h / Math.max(1, r.height))
  ];
}

function clampPt(p) {
  return [Math.max(0, Math.min(shot.w, p[0])), Math.max(0, Math.min(shot.h, p[1]))];
}

function uiScale() {
  return (dpr || 1) / Math.max(0.25, view._k || 1);
}

function hitRadius() {
  return Math.max(8, 10 * uiScale());
}

// 马赛克结果缓存：redraw 每帧重算 getImageData+逐像素循环会卡（M13）
const mosaicCache = new WeakMap();
function mosaicCanvas(s, isPreview = false) {
  const x0 = Math.max(0, Math.min(shot.w - 1, Math.round(Math.min(s.x0, s.x1))));
  const y0 = Math.max(0, Math.min(shot.h - 1, Math.round(Math.min(s.y0, s.y1))));
  const x1 = Math.max(0, Math.min(shot.w, Math.round(Math.max(s.x0, s.x1))));
  const y1 = Math.max(0, Math.min(shot.h, Math.round(Math.max(s.y0, s.y1))));
  const w = x1 - x0, h = y1 - y0;
  if (w <= 2 || h <= 2) return null;
  const scaleK = s.dpr || dpr || 1;
  const cell = Math.max(8, Math.round(s.size * 3 * scaleK));
  const key = `${x0},${y0},${w},${h},${cell}`;
  const hit = mosaicCache.get(s);
  if (hit && hit.key === key) return hit;
  if (isPreview && hit && performance.now() - (hit.at || 0) < 60) {
    return hit;
  }
  const src = base.getContext('2d', { willReadFrequently: true }).getImageData(x0, y0, w, h);
  const out = ctx.createImageData(w, h);
  for (let by = 0; by < h; by += cell) {
    for (let bx = 0; bx < w; bx += cell) {
      const i = (Math.min(h - 1, by) * w + Math.min(w - 1, bx)) * 4;
      for (let yy = by; yy < Math.min(h, by + cell); yy++) {
        for (let xx = bx; xx < Math.min(w, bx + cell); xx++) {
          const o = (yy * w + xx) * 4;
          out.data[o] = src.data[i];
          out.data[o + 1] = src.data[i + 1];
          out.data[o + 2] = src.data[i + 2];
          out.data[o + 3] = 255;
        }
      }
    }
  }
  const cvs = document.createElement('canvas');
  cvs.width = w; cvs.height = h;
  cvs.getContext('2d').putImageData(out, 0, 0);
  const entry = { key, x: x0, y: y0, canvas: cvs, at: performance.now() };
  mosaicCache.set(s, entry);
  return entry;
}

// ox/oy 为合成偏移（选区裁剪）：马赛克用 drawImage 绘制以服从偏移，
// 不能用 putImageData（不受 transform 影响，选区不在原点时错位，M13）
function drawShape(c, s, ox = 0, oy = 0, isPreview = false) {
  const k = s.dpr || dpr || 1;
  c.save();
  c.strokeStyle = s.color;
  c.fillStyle = s.color;
  c.lineWidth = s.size * k;
  c.lineCap = 'round';
  c.lineJoin = 'round';
  if (s.type === 'rect') {
    c.strokeRect(s.x0, s.y0, s.x1 - s.x0, s.y1 - s.y0);
  } else if (s.type === 'arrow') {
    const dx = s.x1 - s.x0;
    const dy = s.y1 - s.y0;
    const dist = Math.hypot(dx, dy);
    if (dist < 1) { c.restore(); return; }
    const ang = Math.atan2(dy, dx);
    const head = Math.max(10, s.size * 4) * k;
    // 线段终点回缩到箭头底边内侧，避免粗线圆帽盖住箭头尖端
    const shaftBack = head * Math.cos(0.45) * 0.85;
    if (dist > shaftBack) {
      const sx = s.x1 - shaftBack * Math.cos(ang);
      const sy = s.y1 - shaftBack * Math.sin(ang);
      c.beginPath();
      c.moveTo(s.x0, s.y0);
      c.lineTo(sx, sy);
      c.stroke();
    }
    c.beginPath();
    c.moveTo(s.x1, s.y1);
    c.lineTo(s.x1 - head * Math.cos(ang - 0.45), s.y1 - head * Math.sin(ang - 0.45));
    c.lineTo(s.x1 - head * Math.cos(ang + 0.45), s.y1 - head * Math.sin(ang + 0.45));
    c.closePath();
    c.fill();
  } else if (s.type === 'pen') {
    if (s.points.length === 1) {
      c.fillStyle = s.color;
      c.beginPath();
      c.arc(s.points[0][0], s.points[0][1], Math.max(1, s.size * 0.5), 0, Math.PI * 2);
      c.fill();
    } else if (s.points.length > 1) {
      c.beginPath();
      s.points.forEach((p, i) => (i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1])));
      c.stroke();
    }
  } else if (s.type === 'text') {
    c.font = `600 ${Math.round(Math.max(14, s.size * 5) * k)}px ${FONT}`;
    c.textBaseline = 'top';
    c.fillText(s.text, s.x0, s.y0);
  } else if (s.type === 'mosaic') {
    const m = mosaicCanvas(s, isPreview);
    if (m) c.drawImage(m.canvas, m.x + ox, m.y + oy);
  }
  c.restore();
}

function redraw() {
  if (!base) return;
  ctx.clearRect(0, 0, view.width, view.height);
  ctx.drawImage(base, 0, 0);
  for (let i = 0; i < shapes.length; i++) {
    drawShape(ctx, shapes[i]);
    if (tool === 'eraser' && i === eraserHoverIdx) {
      const b = shapeBounds(shapes[i], dpr, measureTextWidth);
      if (b) {
        const sc = uiScale();
        ctx.save();
        ctx.strokeStyle = '#f87171';
        ctx.lineWidth = Math.max(2, 2 * sc);
        ctx.setLineDash([5 * sc, 3 * sc]);
        ctx.strokeRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0);
        ctx.restore();
      }
    }
  }
  if (shape) drawShape(ctx, shape, 0, 0, true);
  // 选区以外压暗
  ctx.save();
  ctx.fillStyle = 'rgba(8,10,16,0.52)';
  ctx.beginPath();
  ctx.rect(0, 0, view.width, view.height);
  if (sel) ctx.rect(sel.x0, sel.y0, sel.x1 - sel.x0, sel.y1 - sel.y0);
  ctx.fill('evenodd');
  ctx.restore();
  if (sel) {
    const sc = uiScale();
    ctx.save();
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2 * sc;
    ctx.setLineDash([6 * sc, 4 * sc]);
    ctx.strokeRect(sel.x0, sel.y0, sel.x1 - sel.x0, sel.y1 - sel.y0);
    ctx.restore();
    const r = normSel();
    if (r) {
      // 选区 8 个缩放控制点在任意工具下始终显示，随时可拖拽调整截取范围
      const hs = Math.max(4, 4.5 * sc);
      ctx.save();
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = '#0284c7';
      ctx.lineWidth = Math.max(1.5, 1.8 * sc);
      for (const h of selectionHandles(r)) {
        ctx.fillRect(h.x - hs, h.y - hs, hs * 2, hs * 2);
        ctx.strokeRect(h.x - hs, h.y - hs, hs * 2, hs * 2);
      }
      ctx.restore();
      // 实时显示选区宽高（物理像素）
      const label = `${r.x1 - r.x0} × ${r.y1 - r.y0}`;
      const fs = Math.round(12 * sc);
      ctx.save();
      ctx.font = `600 ${fs}px ${FONT}`;
      const tw = ctx.measureText(label).width;
      const padX = Math.round(7 * sc);
      const padY = Math.round(4 * sc);
      const bw = Math.round(tw + padX * 2);
      const bh = Math.round(fs + padY * 2);
      const bx = Math.max(4, Math.min(view.width - bw - 4, r.x0));
      const by = r.y0 >= bh + 6 * sc ? Math.round(r.y0 - bh - 6 * sc) : Math.round(r.y0 + 6 * sc);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.86)';
      ctx.fillRect(bx, by, bw, bh);
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.65)';
      ctx.lineWidth = Math.max(1, sc);
      ctx.strokeRect(bx, by, bw, bh);
      ctx.fillStyle = '#f8fafc';
      ctx.textBaseline = 'top';
      ctx.fillText(label, bx + padX, by + padY);
      ctx.restore();
    }
  }
}

function normSel() {
  return normalizeSelection(sel, 4);
}

function compose() {
  if (shape) {
    commitShape(shape);
    shape = null;
  }
  const r = normSel() || { x0: 0, y0: 0, x1: shot.w, y1: shot.h };
  const out = document.createElement('canvas');
  out.width = r.x1 - r.x0;
  out.height = r.y1 - r.y0;
  const c = out.getContext('2d');
  c.drawImage(base, -r.x0, -r.y0);
  c.save();
  c.translate(-r.x0, -r.y0);
  for (const s of shapes) {
    drawShape(c, s);
  }
  c.restore();
  return out;
}

// 截图里的文字标注输入：用页面内浮层取代 window.prompt
// （window.prompt 在部分 WebView 平台直接返回空，点了没反应）
function askTextInline() {
  if (activeTextCancel) activeTextCancel();
  return new Promise(resolve => {
    let settled = false;
    const mon = activeMonCssRect();
    const wrap = document.createElement('div');
    wrap.style.cssText = `position:fixed;left:${Math.round(mon.left + mon.width * 0.5)}px;top:${Math.round(mon.top + mon.height * 0.16)}px;transform:translateX(-50%);z-index:9999;`
      + 'display:flex;gap:8px;align-items:center;background:#fff;border:1px solid #cbd5e1;'
      + 'border-radius:10px;padding:10px 12px;box-shadow:0 8px 24px rgba(0,0,0,.18)';
    const input = document.createElement('input');
    input.type = 'text';
    input.placeholder = '输入标注文字，回车确认';
    input.style.cssText = 'width:260px;font-size:13px;padding:6px 8px;border:1px solid #cbd5e1;'
      + 'border-radius:8px;outline:none';
    const ok = document.createElement('button');
    ok.textContent = '确定';
    ok.style.cssText = 'font-size:13px;padding:6px 12px;border-radius:8px;border:0;'
      + 'background:#2563eb;color:#fff;cursor:pointer';
    const cancel = document.createElement('button');
    cancel.textContent = '取消';
    cancel.style.cssText = 'font-size:13px;padding:6px 12px;border-radius:8px;'
      + 'border:1px solid #cbd5e1;background:#fff;cursor:pointer';
    const finish = v => {
      if (settled) return;
      settled = true;
      if (activeTextCancel === cancelFn) activeTextCancel = null;
      wrap.remove();
      resolve(v);
    };
    const cancelFn = () => finish('');
    activeTextCancel = cancelFn;
    ok.addEventListener('click', () => finish(input.value));
    cancel.addEventListener('click', cancelFn);
    input.addEventListener('keydown', e => {
      e.stopPropagation(); // 输入框内的 Esc/Ctrl+C 不触发截图全局快捷键（M13）
      if (e.key === 'Enter') { e.preventDefault(); finish(input.value); }
      else if (e.key === 'Escape') { e.preventDefault(); cancelFn(); }
    });
    wrap.appendChild(input);
    wrap.appendChild(ok);
    wrap.appendChild(cancel);
    document.body.appendChild(wrap);
    input.focus();
  });
}

view.addEventListener('pointerdown', async ev => {
  if (ev.button !== 0 || !base) return;
  view.setPointerCapture(ev.pointerId);
  const p = clampPt(toImg(ev));
  const hit = hitSelectionHandle(p[0], p[1], sel, hitRadius());
  // 任意工具下命中选区四角/四边均可直接调整选区大小；仅框选工具下拖拽内部平移或外部重画
  if (hit && (tool === 'select' || hit !== 'move')) {
    const orig = normSel();
    selDrag = { mode: hit, orig, startX: p[0], startY: p[1] };
    view.style.cursor = selectionCursor(hit);
    setBarPassThrough(true);
    positionUI({ x: ev.clientX, y: ev.clientY });
  } else if (tool === 'select') {
    selDrag = { mode: 'new', x0: p[0], y0: p[1] };
    sel = { x0: p[0], y0: p[1], x1: p[0], y1: p[1] };
    view.style.cursor = 'crosshair';
    setBarPassThrough(true);
  } else if (tool === 'eraser') {
    erasing = true;
    setBarPassThrough(true);
    eraseAt(p[0], p[1]);
    positionUI({ x: ev.clientX, y: ev.clientY });
  } else if (tool === 'text') {
    positionUI({ x: ev.clientX, y: ev.clientY });
    const curDpr = dpr;
    const text = await askTextInline();
    if (text) {
      commitShape({ type: 'text', x0: p[0], y0: p[1], text, color, size, dpr: curDpr });
      redraw();
    }
    positionUI();
  } else if (tool === 'pen') {
    shape = { type: 'pen', points: [p], color, size, dpr };
    setBarPassThrough(true);
    positionUI({ x: ev.clientX, y: ev.clientY });
  } else {
    shape = { type: tool, x0: p[0], y0: p[1], x1: p[0], y1: p[1], color, size, dpr };
    setBarPassThrough(true);
    positionUI({ x: ev.clientX, y: ev.clientY });
  }
  redraw();
});

view.addEventListener('pointermove', ev => {
  if (!base) return;
  const p = clampPt(toImg(ev));
  if (!selDrag && !shape && !erasing) {
    const hit = hitSelectionHandle(p[0], p[1], sel, hitRadius());
    if (hit && (tool === 'select' || hit !== 'move')) {
      view.style.cursor = selectionCursor(hit);
      if (eraserHoverIdx !== -1) { eraserHoverIdx = -1; scheduleRedraw(); }
    } else if (tool === 'eraser') {
      const idx = findTopHitShapeIndex(shapes, p[0], p[1], dpr, measureTextWidth);
      view.style.cursor = idx >= 0 ? 'pointer' : 'cell';
      if (idx !== eraserHoverIdx) { eraserHoverIdx = idx; scheduleRedraw(); }
    } else {
      view.style.cursor = 'crosshair';
      if (eraserHoverIdx !== -1) { eraserHoverIdx = -1; scheduleRedraw(); }
    }
    return;
  }
  if (selDrag) {
    sel = applySelectionDrag(selDrag, p[0], p[1], shot.w, shot.h);
    positionUI({ x: ev.clientX, y: ev.clientY });
    scheduleRedraw();
  } else if (erasing) {
    eraseAt(p[0], p[1]);
    positionUI({ x: ev.clientX, y: ev.clientY });
  } else if (shape) {
    if (shape.type === 'pen') {
      // 点数上限 + 最小间距，防全量重绘 O(n²) 卡顿（M13）
      const last = shape.points[shape.points.length - 1];
      if (shape.points.length < 5000
        && (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= 2)) {
        shape.points.push(p);
      }
    } else { shape.x1 = p[0]; shape.y1 = p[1]; }
    positionUI({ x: ev.clientX, y: ev.clientY });
    scheduleRedraw();
  }
});

function finishPointer() {
  setBarPassThrough(false);
  if (selDrag) {
    selDrag = null;
    sel = normSel();
    positionUI();
    redraw();
  }
  if (erasing) {
    erasing = false;
    positionUI();
    redraw();
  }
  if (shape) {
    commitShape(shape);
    shape = null;
    positionUI();
    redraw();
  }
}
view.addEventListener('pointerup', finishPointer);
view.addEventListener('pointercancel', finishPointer);

document.querySelectorAll('#tools button').forEach(btn => {
  btn.addEventListener('click', () => {
    tool = btn.dataset.tool;
    eraserHoverIdx = -1;
    document.querySelectorAll('#tools button').forEach(b => b.classList.toggle('active', b === btn));
    if (tool === 'eraser') view.style.cursor = 'cell';
    else if (tool !== 'select') view.style.cursor = 'crosshair';
    redraw();
  });
});
document.getElementById('color').addEventListener('input', e => {
  color = e.target.value;
  updateSizePreview(sizeDragging);
});
const sizeInput = document.getElementById('size');
if (sizeInput) {
  sizeInput.addEventListener('input', e => {
    size = Number(e.target.value) || 4;
    updateSizePreview(true);
  });
  sizeInput.addEventListener('pointerenter', () => updateSizePreview(true));
  sizeInput.addEventListener('pointerdown', () => { sizeDragging = true; updateSizePreview(true); });
  sizeInput.addEventListener('pointerleave', () => { if (!sizeDragging) updateSizePreview(false); });
  sizeInput.addEventListener('blur', () => { sizeDragging = false; updateSizePreview(false); });
  window.addEventListener('pointerup', () => {
    if (sizeDragging) { sizeDragging = false; updateSizePreview(false); }
  });
}
updateSizePreview(false);
document.getElementById('undo').addEventListener('click', performUndo);
document.getElementById('cancel').addEventListener('click', () => bridge.closeShot());

document.getElementById('save').addEventListener('click', async () => {
  if (!base || ioBusy) return;
  ioBusy = true;
  try {
    const out = compose();
    const blob = await new Promise(r => out.toBlob(r, 'image/png'));
    if (!blob) return toast('生成图片失败', true);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const path = await bridge.saveShotFile(bytes);
    logShot('saved ' + (path || 'null') + ' bytes=' + bytes.length);
    if (path) {
      toast('已保存：' + path);
      clearTimeout(closeTimer);
      closeTimer = setTimeout(() => bridge.closeShot(), 900);
    }
    // path === null 表示用户在文件对话框点了取消，保留当前编辑状态不退出
  } catch (e) {
    logShot('save error ' + e);
    toast('保存失败：' + e, true);
  } finally {
    ioBusy = false;
  }
});

document.getElementById('copy').addEventListener('click', async () => {
  if (!base || ioBusy) return;
  ioBusy = true;
  try {
    const out = compose();
    const d = out.getContext('2d').getImageData(0, 0, out.width, out.height);
    const res = await bridge.copyImage(out.width, out.height, new Uint8Array(d.data.buffer));
    if (res && res.ok) {
      toast('已复制到剪贴板');
      clearTimeout(closeTimer);
      closeTimer = setTimeout(() => bridge.closeShot(), 650);
    } else {
      toast('复制失败：' + ((res && res.error) || ''), true);
    }
  } catch (e) {
    logShot('copy error ' + e);
    toast('复制失败：' + e, true);
  } finally {
    ioBusy = false;
  }
});

window.addEventListener('keydown', ev => {
  const t = ev.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA'
    || t.tagName === 'SELECT' || t.isContentEditable)) return;
  if (ev.key === 'Escape') bridge.closeShot();
  else if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 's') {
    ev.preventDefault();
    document.getElementById('save').click();
  } else if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z') {
    ev.preventDefault();
    performUndo();
  } else if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'c') {
    ev.preventDefault();
    document.getElementById('copy').click();
  }
});

window.addEventListener('resize', () => { if (base) { layout(); positionUI(); redraw(); } });

// 懒加载窗口：启动时直接取本次抓图数据，同时也兼容 shot-open 事件复用
async function boot() {
  try { await bridge.init(); } catch (e) { logShot('bridge init failed ' + e); }
  const openLoad = () => {
    clearTimeout(closeTimer);
    closeTimer = 0;
    loadShot().catch(e => {
      logShot('init error ' + (e && (e.stack || e.message || e)));
      toast('截图初始化失败：' + e, true);
    });
  };
  bridge.on('shot-open', openLoad);
  openLoad();
}

boot();
