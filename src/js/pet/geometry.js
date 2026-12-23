// 多显示器坐标计算、安全区裁剪、锚点与身体包围盒
import { todayStr } from '../config.js';
import { engine, INST, S, pushWindowRect, log , BODY_X0, BODY_X1, CLAMP_FRAC } from './state.js';
import { layoutNow, moveWindow } from './seat.js';
import { clearPhysicsState } from './main.js';

// ---------- 多显示器坐标工具 ----------
export function fallbackMonitor() {
  const w = S.work || { x: 0, y: 0, w: 1920, h: 1080 };
  const sc = S.coordScale || 1;
  return {
    x: w.x, y: w.y, w: w.w, h: w.h,
    work_x: w.x, work_y: w.y, work_w: w.w, work_h: w.h,
    scale: sc, dpr: window.devicePixelRatio || 1, primary: true
  };
}

export function updateLayoutMeta(lay) {
  if (!lay) return;
  if (Array.isArray(lay.monitors) && lay.monitors.length) S.monitors = lay.monitors;
  if (lay.work) S.work = lay.work;
  // 拖拽/抛飞/滑行/偷看/演出/圆环期间不采纳轮询 scale，防 coordScale 被
  // 过期布局覆盖导致抓点与落座偏移（M9）
  if (lay.scale && !S.dragging && !S.phys && !S.slide && !S.peek && !S.show && !S.ring) {
    S.coordScale = lay.scale;
  }
  if (S.cfg) S.cfg._work = S.work;
}

export function distSqToRect(px, py, rx, ry, rw, rh) {
  const dx = px < rx ? rx - px : px > rx + rw ? px - (rx + rw) : 0;
  const dy = py < ry ? ry - py : py > ry + rh ? py - (ry + rh) : 0;
  return dx * dx + dy * dy;
}

export function monitorAt(x, y, w = 0, h = 0) {
  const mons = S.monitors;
  if (!mons || !mons.length) return fallbackMonitor();
  const cx = x + w * 0.5;
  const cy = y + h * 0.5;
  const hit = mons.find(m => cx >= m.x && cx < m.x + m.w && cy >= m.y && cy < m.y + m.h);
  if (hit) return hit;
  let best = mons[0], bestD = Infinity;
  for (const m of mons) {
    const d = distSqToRect(cx, cy, m.x, m.y, m.w, m.h);
    if (d < bestD) { best = m; bestD = d; }
  }
  return best;
}

export function currentScale() {
  const lay = layoutNow();
  const s0 = S.coordScale || 1;
  // 按屁股锚点所在显示器取缩放：整窗中心在跨屏/坐任务栏时可能落在另一块屏上
  return monitorAt(S.x + lay.W * s0 * 0.5, S.y + seatAnchorY(lay, s0)).scale
    || s0;
}

export function hasMonitorOverlap(x, y, logLay) {
  const mons = S.monitors && S.monitors.length ? S.monitors : [fallbackMonitor()];
  for (const m of mons) {
    const s = m.scale || 1;
    const mw = logLay.W * s;
    const mh = logLay.H * s;
    const ix = Math.min(x + mw, m.work_x + m.work_w) - Math.max(x, m.work_x);
    const iy = Math.min(y + mh, m.work_y + m.work_h) - Math.max(y, m.work_y);
    const refArea = Math.min(mw * mh, m.work_w * m.work_h);
    const minEdge = Math.min(16, mw * 0.5, mh * 0.5);
    if (ix > minEdge && iy > minEdge && ix * iy >= refArea * 0.20) return true;
  }
  return false;
}

// 人物「本体」在桌面上的矩形（物理像素）。窗口顶部有一大截留给气泡/问号的空白，
// 左右也有透明边，所以判断「还看不看得见 / 点不点得到」必须用本体：
// 用整窗重叠率判断时，透明边占满那点重叠，人物其实已经整只在屏幕外，
// 命中掩膜又全是透明 → 鼠标直接穿透窗口，桌宠就再也拉不回来了。
// 纵向头顶/脚底必须由 layout 的 headTopY/feetY 派生，不能写死占窗高比例：
// headroom 是固定像素（70+70×缩放），不随人物等比，写死比例在默认缩放下
// 头顶就差约 37px、脚底差约 8px，缩放越大差得越多（见 seat-anchor 审计）。
// 横向 layout 没有本体边界数据，暂保留左右各 16% 透明边的实测占比。

export function headLine(lay, s) {
  const sc = Number.isFinite(s) ? s : (S.coordScale || 1);
  const L = lay || layoutNow();
  return (Number.isFinite(L.headTopY) ? L.headTopY : L.H * 0.30) * sc;
}

// 脚底线（窗口顶到脚底的物理像素距离）
export function footLine(lay, s) {
  const sc = Number.isFinite(s) ? s : (S.coordScale || 1);
  const L = lay || layoutNow();
  return (Number.isFinite(L.feetY) ? L.feetY : L.H * 0.92) * sc;
}

export function bodyRect(x, y, lay, s) {
  const sc = Number.isFinite(s) ? s : (S.coordScale || 1);
  const baseW = (lay.baseW || lay.W) * sc;
  const bx = x + (lay.padL || 0) * sc;
  return {
    x0: bx + baseW * BODY_X0,
    x1: bx + baseW * BODY_X1,
    y0: y + headLine(lay, sc),
    y1: y + footLine(lay, sc)
  };
}

// 本体至少要露出多少（宽/高，物理像素）：够看清，也够点中
export function visibleNeed(lay, frac, s) {
  const sc = Number.isFinite(s) ? s : (S.coordScale || 1);
  const bw = Math.max(1, (lay.baseW || lay.W) * (BODY_X1 - BODY_X0) * sc);
  const bh = Math.max(1, (footLine(lay, sc) - headLine(lay, sc)));
  // 需求露出像素不得超过本体自身宽高，否则小尺寸下 petReachable 恒为 false 导致多屏反复拉回主屏
  const maxRatio = Math.min(frac, 0.72);
  return {
    w: Math.min(bw * maxRatio, Math.max(20 * sc, bw * frac)),
    h: Math.min(bh * maxRatio, Math.max(20 * sc, bh * frac))
  };
}

// 落位时本体至少要露出 75%：只留 45% 时人物其实已被切掉大半个身子，
// 看着就是「人卡在屏幕边上」，而且点中全靠那点边角，非常难抓回来。
// 注意坐任务栏时双腿垂到工作区底边以下，本体露出比约 77%（头顶到锚点 /
// 头顶到脚底，与缩放无关），刚好在 75% 之上——别把这个比例再调高。

// 本体在某块显示器的工作区里是否还「看得见、点得到」。
// 本体尺寸按各显示器自己的缩放算：跨 DPI 屏时用当前屏缩放判另一块屏会误判。
export function petReachable(x, y, lay, frac) {
  const f = Number.isFinite(frac) ? frac : 0.45;
  const mons = S.monitors && S.monitors.length ? S.monitors : [fallbackMonitor()];
  for (const m of mons) {
    const s = m.scale || S.coordScale || 1;
    const a = bodyRect(x, y, lay, s);
    const need = visibleNeed(lay, f, s);
    const ix = Math.min(a.x1, m.work_x + m.work_w) - Math.max(a.x0, m.work_x);
    const iy = Math.min(a.y1, m.work_y + m.work_h) - Math.max(a.y0, m.work_y);
    if (ix >= need.w && iy >= need.h) return true;
  }
  return false;
}

export function clampToVisibleMonitors(x, y, logLay) {
  const lay = logLay || layoutNow();
  // 纵向约束按「锚点线」而不是脚底：坐任务栏/窗口顶的正常形态就是锚点贴边、
  // 双腿垂到工作区外。旧实现强制脚底不低于工作区底边，把人整体上推一截，
  // 屁股悬空不说，拖拽时锚点根本够不到任务栏上沿，任务栏磁吸永不触发。
  // 目标显示器按本体水平中心与锚点位置选（展开 spinPad 或上下叠屏时不误选邻屏）。
  const s0 = S.coordScale || 1;
  const padL = lay.padL || 0;
  const baseW = lay.baseW || lay.W;
  const anchorXOff = Number.isFinite(lay.anchorX) ? lay.anchorX : (padL + baseW * 0.5);
  const m = monitorAt(x + anchorXOff * s0, y + seatAnchorY(lay, s0));
  const s = m.scale || s0;
  const a = bodyRect(x, y, lay, s);
  const anchor = y + seatAnchorY(lay, s);
  const workBottom = m.work_y + m.work_h;
  let dy = 0;
  if (anchor > workBottom) dy = workBottom - anchor;
  // 头顶不能出工作区顶；与锚点约束冲突时（人物比工作区还高）优先保头顶可见可点
  if (a.y0 + dy < m.work_y) dy = m.work_y - a.y0;
  if (petReachable(x, y + dy, lay, CLAMP_FRAC)) {
    // 横向允许挂出去一点（塞到屏幕边），纵向只做上面的锚点/头顶约束
    return [Math.round(x), Math.round(y + dy)];
  }
  const need = visibleNeed(lay, CLAMP_FRAC, s);
  let dx = 0;
  const xMin = m.work_x + need.w;              // 本体右沿至少推到这里
  const xMax = m.work_x + m.work_w - need.w;   // 本体左沿至少留在这里
  if (a.x1 < xMin) dx = xMin - a.x1;
  else if (a.x0 > xMax) dx = xMax - a.x0;
  return [Math.round(x + dx), Math.round(y + dy)];
}

// 主屏右下角的默认座位：「把人叫回来」和失位兜底都落到这里。
// slot 是第几只额外的大壮（pet2=1, pet3=2 …），依次往左错开排队，
// 否则几只全叠在同一个点上，碰撞互相猛推，最边上那只直接被推出屏幕
export function defaultSeat(slot) {
  const lay = layoutNow();
  const pm = (S.monitors && (S.monitors.find(m => m.primary) || S.monitors[0])) || fallbackMonitor();
  const s = pm.scale || S.coordScale || 1;
  const idx = Math.max(0, Number(slot) || 0);
  const padL = lay.padL || 0;
  const baseW = lay.baseW || lay.W;
  const step = baseW * s * 0.62;
  let x = pm.work_x + pm.work_w - (padL + baseW) * s - 40 * s - idx * step;
  x = Math.max(pm.work_x + 20 * s - padL * s, x);
  return {
    x: Math.round(x),
    y: seatBottomY({ x: pm.work_x, y: pm.work_y, w: pm.work_w, h: pm.work_h }, lay, s),
    scale: s
  };
}

// 自己这只的排队序号：主窗口 0，pet2 → 1，pet6 → 5
export function mySlot() {
  return INST ? Math.max(1, (Number(INST) || 2) - 1) : 0;
}

// 无条件拉回默认座位：脱离贴边偷看 / 抛飞 / 滑行 / 明明已经看不见的失位状态
export function recallPet(reason) {
  if (!S.ready || S.dragging) return false;
  const seat = defaultSeat(mySlot());
  S.snapHold = null;
  S.seatDirty = false;
  S.peek = null;
  S.peekHome = null;
  engine.peekTilt = 0;
  clearPhysicsState();
  S.slide = null;
  S.show = null;
  S.collide.vx = 0;
  S.collide.vy = 0;
  S.coordScale = seat.scale;
  // 注意：不能先把 S.x/S.y 改成目标点再 moveWindow —— moveWindow 开头
  // 「x===S.x && y===S.y 就直接 return」会以为不用动，窗口其实一动不动
  // （旧实现就是这样：日志说回位了，屏幕上的大壮还杵在原地）。
  const [nx, ny] = clampToVisibleMonitors(seat.x, seat.y, layoutNow());
  moveWindow(nx, ny);
  S.cfg.pet.x = S.x;
  S.cfg.pet.y = S.y;
  S.dirty = true;
  log('recall ' + (reason || '') + ' -> ' + S.x + ',' + S.y);
  return true;
}

// 落座锚点线（窗口顶到「用户设定锚点」的物理像素距离）。
// 角色助手里的锚点是用户对「坐在哪儿」的定义，落座 / 抛飞落地 / 窗口吸附
// 都必须按它对齐，不能再拿固定的本体底边代替，否则改锚点没有任何效果。
export function seatAnchorY(lay, s) {
  const sc = Number.isFinite(s) ? s : (S.coordScale || 1);
  const L = lay || layoutNow();
  // 直接用真锚点，不再夹取：旧实现把锚点夹进「本体底边 0.92H ±8%H」，
  // 下限 0.84H 恒高于真锚点（默认缩放真锚点约 0.79H，缩放越大占比越低），
  // 锚点被截断、屁股悬空，用户在角色助手里改锚点也毫无效果。
  // 极端值已在上游挡住：engine.setHip 把 hip 夹在 0.3~0.9，锚点恒在窗内。
  return (Number.isFinite(L.anchorY) ? L.anchorY : footLine(L, 1)) * sc;
}

// 任务栏/屏幕底部落坐 Y：让用户设定的锚点贴在工作区底边（任务栏上沿）
export function seatBottomY(work, lay, s) {
  return Math.round(work.y + work.h - seatAnchorY(lay, s));
}

export function applyResizeKeepAnchor(oldLay, oldScale) {
  const newLay = layoutNow();
  const oldAnchorXOff = Number.isFinite(oldLay.anchorX)
    ? oldLay.anchorX * oldScale
    : ((oldLay.padL || 0) + (oldLay.baseW || oldLay.W) * 0.5) * oldScale;
  const oldAnchorY = seatAnchorY(oldLay, oldScale);
  const ax = S.x + oldAnchorXOff;
  const anchorY = S.y + oldAnchorY;
  const mon = monitorAt(ax, anchorY);
  const newScale = mon.scale || oldScale || 1;
  S.coordScale = newScale;
  const newAnchorXOff = Number.isFinite(newLay.anchorX)
    ? newLay.anchorX * newScale
    : ((newLay.padL || 0) + (newLay.baseW || newLay.W) * 0.5) * newScale;
  const newAnchorY = seatAnchorY(newLay, newScale);
  const [nx, ny] = clampToVisibleMonitors(ax - newAnchorXOff, anchorY - newAnchorY, newLay);
  S.x = nx;
  S.y = ny;
  return pushWindowRect(S.x, S.y, newLay.W, newLay.H);
}

export function rollDailyStatsIfNeeded() {
  if (!S.cfg) return;
  const today = todayStr();
  if (!S.cfg.stat.date) {
    S.cfg.stat.date = today;
    return;
  }
  if (S.cfg.stat.date !== today) {
    S.cfg.stat.date = today;
    S.cfg.stat.secs = 0;
    S.cfg.stat.touch = 0;
    S.cfg.stat.keys = 0;
    S.dirty = true;
  }
}

