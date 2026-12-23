// 圆环快捷菜单与拖拽旋转盘交互
import { bridge } from '../bridge.js';
import { engine, S, now, clamp, pushWindowRect, log  } from './state.js';
import { monitorAt, clampToVisibleMonitors } from './geometry.js';
import { layoutNow, moveWindow } from './seat.js';
import { clearDragRaf, cancelHold } from './physics.js';
import { pickUserLoopAction } from './main.js';

// ---------- 圆环快捷菜单 ----------
const RING_R = 112;

export function ringItems() {
  const list = (S.cfg.ring || []).slice(0, 7).map(it => {
    const kind = it.kind || 'file';
    const name = String(it.name == null ? '' : it.name).trim();
    const path = String(it.path == null ? '' : it.path);
    // 名字优先，没名字才回退到路径；URL 保留域名更好认。长度交给 fx 层按扇区宽度自适应截断
    const raw = name || (kind === 'url'
      ? path.replace(/^https?:\/\//i, '')
      : path.replace(/^.*[\\/]/, ''));
    return {
      kind,
      label: raw.replace(/\s+/g, ' ').slice(0, 24) || (kind === 'url' ? '网址' : '文件')
    };
  });
  list.push({ kind: 'add', label: '添加' });
  return list;
}

export async function openRing(cx, cy) {
  if (S.ring || S.ringOpening) return true;
  // 展开是异步的：全屏特效层一出现，桌宠窗口就会收到 blur / lostpointercapture。
  // 这期间不能把拖拽状态清掉，否则圆环打开后没人负责收尾。
  S.ringOpening = true;
  try {
    const info = await bridge.fxShow();
    if (!info || info.error || info.w === undefined) {
      log('openRing: fx_show failed ' + JSON.stringify(info));
      return false;
    }
    // 展开期间已经松手（或长按被取消）：直接收起，不触发任何扇区
    if (!S.holdStartAt || !(await bridge.lbuttonDown())) {
      bridge.fxHide();
      return false;
    }
    S.ringInfo = info;
    // 半径按光标所在显示器 scale 放大，并将圆心限制在当前显示器边界内，避免跨拓展屏被切半
    const mon = monitorAt(cx, cy);
    const ringScale = mon.scale || S.coordScale || 1;
    const r = RING_R * ringScale;
    const pad = r + 12 * ringScale;
    const rcx = (mon.w > pad * 2) ? clamp(cx, mon.x + pad, mon.x + mon.w - pad) : mon.x + mon.w * 0.5;
    const rcy = (mon.h > pad * 2) ? clamp(cy, mon.y + pad, mon.y + mon.h - pad) : mon.y + mon.h * 0.5;
    S.ring = { cx: rcx, cy: rcy, items: ringItems(), active: -1, id: 'ring' + Date.now(), r };
    S.ring.active = ringHit(cx, cy);
    sendRing();
    cancelHold(); // 圆环已出现，3 秒长按开面板不再计时
    return true;
  } finally {
    S.ringOpening = false;
  }
}

export function sendRing() {
  if (!S.ring) return;
  const info = S.ringInfo || { x: 0, y: 0, w: 0, h: 0 };
  bridge.fxSend({
    type: 'ring', id: S.ring.id, cx: S.ring.cx, cy: S.ring.cy,
    ox: info.x, oy: info.y, w: info.w, h: info.h,
    r: S.ring.r || RING_R, items: S.ring.items, active: S.ring.active
  });
}

export function closeRing() {
  if (!S.ring) return;
  S.ring = null;
  bridge.fxSend({ type: 'clear', layer: 'ring' }); // 只清圆环层，不清纸飞机（M11）
  bridge.fxHide();
}

export function ringHit(x, y) {
  if (!S.ring) return -1;
  const dx = x - S.ring.cx;
  const dy = y - S.ring.cy;
  const d = Math.hypot(dx, dy);
  const R = S.ring.r || RING_R;
  if (d < R * 0.44) return -2;
  if (d > R * 1.3) return -1;
  const n = S.ring.items.length;
  if (!n) return -1;
  let a = Math.atan2(dy, dx) + Math.PI / 2;
  if (a < 0) a += Math.PI * 2;
  return Math.min(n - 1, Math.floor((a / (Math.PI * 2)) * n));
}

export function updateRingCursor(x, y) {
  if (!S.ring) return;
  const hit = ringHit(x, y);
  if (hit !== S.ring.active) {
    S.ring.active = hit;
    sendRing();
  }
}

export function resolveRing() {
  const r = S.ring;
  closeRing();
  if (!r) return;
  if (r.active === -2) { bridge.openPanel('look'); return; }
  if (r.active < 0) return;
  const it = r.items[r.active];
  if (!it) return;
  if (it.kind === 'add') { bridge.openPanel('ring'); return; }
  const item = (S.cfg.ring || [])[r.active];
  if (!item || !item.path) return;
  bridge.openPath(item.path).then(ok => {
    if (ok) return;
    engine.setOSD('info', item.kind === 'url' ? '网址打不开，检查链接' : '找不到这个文件或文件夹', 0, 2.6);
    log('ring open failed ' + item.path);
  });
}

// 同步拖拽旋转外扩画布：起手传入 cursor 时将扩窗与「抓取锚点对齐鼠标」合并为一次原子 SetWindowPos，
// 既保证单摆旋转圆心 grabPoint 始终紧贴鼠标，又彻底消除扩窗先停在旧位置再跳到鼠标下的 1-2 帧闪烁。
export function syncDragSpinPad(on, opts = {}) {
  const prevL = engine.spinPadLc || 0;
  const prevT = engine.spinPadTc || 0;
  const prevR = engine.spinPadRc || 0;
  const prevB = engine.spinPadBc || 0;
  const res = engine.setDragSpinPad(on, { deferShift: true });
  if (!res || !res.changed) {
    // 常驻 spinPad 模式下窗口尺寸与画布原点不变：仅更新抓取锚点比例、必要时纯平移对齐光标并立即同步重绘
    const lay = layoutNow();
    const s = S.coordScale || 1;
    if (on && S.dragGrab && S.dragging) {
      if (!S.dragFromPeek) {
        S.dragGrab.fx = clamp((Number.isFinite(lay.grabX) ? lay.grabX : lay.W * 0.5) / Math.max(1, lay.W), 0, 1);
        S.dragGrab.fy = clamp((Number.isFinite(lay.grabY) ? lay.grabY : lay.H * 0.25) / Math.max(1, lay.H), 0, 1);
      }
      if (Array.isArray(opts.cursor) && opts.cursor.length >= 2) {
        const rawX = opts.cursor[0] - S.dragGrab.fx * lay.W * s;
        const rawY = opts.cursor[1] - S.dragGrab.fy * lay.H * s;
        const [tx, ty] = clampToVisibleMonitors(rawX, rawY, lay);
        S.x = Math.round(tx);
        S.y = Math.round(ty);
        pushWindowRect(S.x, S.y, lay.W, lay.H);
      }
    }
    engine.render(now());
    return false;
  }
  const s = S.coordScale || 1;
  const dx = Math.round((res.padLc - prevL) * s);
  const dy = Math.round((res.padTc - prevT) * s);
  const lay = layoutNow();
  let targetX = S.x - dx;
  let targetY = S.y - dy;
  if (S.dragGrab && S.dragging) {
    if (S.dragFromPeek) {
      const prevLayW = Math.max(1, lay.W - (res.padLc - prevL) - (res.padRc - prevR));
      const prevLayH = Math.max(1, lay.H - (res.padTc - prevT) - (res.padBc - prevB));
      S.dragGrab.fx = clamp((S.dragGrab.fx * prevLayW + (res.padLc - prevL)) / Math.max(1, lay.W), 0, 1);
      S.dragGrab.fy = clamp((S.dragGrab.fy * prevLayH + (res.padTc - prevT)) / Math.max(1, lay.H), 0, 1);
    } else {
      // 必须使用拎起动作的 grabX/grabY，与 engine.render() 中单摆旋转圆心 grabPointStage() 严格同源
      S.dragGrab.fx = clamp((Number.isFinite(lay.grabX) ? lay.grabX : lay.W * 0.5) / Math.max(1, lay.W), 0, 1);
      S.dragGrab.fy = clamp((Number.isFinite(lay.grabY) ? lay.grabY : lay.H * 0.25) / Math.max(1, lay.H), 0, 1);
    }
    if (Number.isFinite(S.dragGrab.startX)) S.dragGrab.startX -= dx;
    if (Number.isFinite(S.dragGrab.startY)) S.dragGrab.startY -= dy;
    if (Array.isArray(opts.cursor) && opts.cursor.length >= 2) {
      const rawX = opts.cursor[0] - S.dragGrab.fx * lay.W * s;
      const rawY = opts.cursor[1] - S.dragGrab.fy * lay.H * s;
      [targetX, targetY] = clampToVisibleMonitors(rawX, rawY, lay);
    }
  }
  S.x = Math.round(targetX);
  S.y = Math.round(targetY);
  S.maskForce = true;
  const padSeq = res.seq;
  pushWindowRect(S.x, S.y, lay.W, lay.H).then(() => {
    engine.commitDragSpinPadCanvas(now(), padSeq);
  }).catch(() => {
    engine.commitDragSpinPadCanvas(now(), padSeq);
  });
  return true;
}

// 圆环菜单打开期间松手：触发扇区并把拖拽收尾（窗口回到按下前的位置）
export function finishRingDrag(grab) {
  resolveRing();
  clearDragRaf(false);
  S.dragging = false;
  S.dragPointerId = null;
  S.dragSamples = [];
  S.dragSeq++;
  S.dragGrab = null;
  S.dragPolling = false;
  engine.dragging = false;
  engine.resetDragPendulum();
  if (grab && grab.moved && !S.remind) engine.setAction(pickUserLoopAction(S.dragPrev), now(), { dwell: 2.5, dur: 0 });
  syncDragSpinPad(false);
  S.maskForce = true;
  bridge.setDragging(false);
  S.snap = null;
  S.snapRect = null;
  if (grab && Number.isFinite(grab.startX) && Number.isFinite(grab.startY)) {
    moveWindow(grab.startX, grab.startY);
  }
}

