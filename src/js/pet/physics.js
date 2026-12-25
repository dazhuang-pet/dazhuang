// 拖拽吸附、抛飞物理引擎、屏幕边缘偷看、多实例碰撞与传送演出
import { bridge } from '../bridge.js';
import { resolveAssetUrls } from '../character.js';
import { canvas, engine, IS_MAIN, THROW_MIN, THROW_MAX, GRAVITY, BOUNCE_K, THROW_FRICTION, TUMBLE_HOLD, CLIP_EXPIRE, S, now, clamp, pushWindowRect, log , BODY_X0, BODY_X1, HOLD_RING_LEN, sleep } from './state.js';
import { updateLayoutMeta, monitorAt, currentScale, headLine, footLine, clampToVisibleMonitors, mySlot, seatAnchorY, seatBottomY } from './geometry.js';
import { layoutNow, moveWindow } from './seat.js';
import { closeRing, updateRingCursor, syncDragSpinPad, finishRingDrag } from './ring.js';
import { openReminderWithClip, endRemind } from './reactions.js';
import { clearPhysicsState, isInUserLoop, pickUserLoopAction, wakeTick, persist, updateAndroidCropNow } from './main.js';
import { instCollideEnabled, collideStep } from '../shared/inst_collide.js';
import { visibleThrowEdges, resolveThrowWallX } from '../shared/throw_wall.js';
import { visibleOffsets, stepBilliard } from '../shared/billiard.js';
import { unionBoxes } from '../shared/android_crop.js';
import { interactPointerDown, interactPointerMove, interactPointerUp, interactCancel, interactSuppressDrag, interactReleaseSuppressDragIfFar } from './interact.js';

// ---------- 吸附屏幕边缘偷看 ----------
// 多屏拼接时，相邻两块屏幕之间的公共接缝不是真正的屏幕外边，贴边偷看应避开接缝，
// 否则拖到双屏交界处会被异常吸进另一块屏幕里。
export function isSharedMonitorEdge(mon, side, hx, hy, mons = S.monitors) {
  if (!mon || !Array.isArray(mons) || mons.length <= 1) return false;
  const tol = 24;
  for (const other of mons) {
    if (!other || (other.x === mon.x && other.y === mon.y && other.w === mon.w && other.h === mon.h)) continue;
    if (side === 'left') {
      if (Math.abs((other.x + other.w) - mon.x) <= tol && hy >= other.y - tol && hy <= other.y + other.h + tol) return true;
    } else if (side === 'right') {
      if (Math.abs(other.x - (mon.x + mon.w)) <= tol && hy >= other.y - tol && hy <= other.y + other.h + tol) return true;
    } else if (side === 'top') {
      if (Math.abs((other.y + other.h) - mon.y) <= tol && hx >= other.x - tol && hx <= other.x + other.w + tol) return true;
    } else if (side === 'bottom') {
      if (Math.abs(other.y - (mon.y + mon.h)) <= tol && hx >= other.x - tol && hx <= other.x + other.w + tol) return true;
    }
  }
  return false;
}

export function nearestEdge() {
  const lay = layoutNow();
  const s = S.coordScale || 1;
  const padL = lay.padL || 0;
  const padT = lay.padT || 0;
  const baseW = lay.baseW || lay.W;
  const pm = engine.peekMetrics();
  const mon = monitorAt(S.x + (padL + baseW * 0.5) * s, S.y + seatAnchorY(lay, s));
  const hx = S.x + (padL + pm.cx) * s;
  const hy = S.y + (padT + pm.cy) * s;
  const all = [
    ['left', Math.abs(hx - mon.x)],
    ['right', Math.abs(mon.x + mon.w - hx)],
    ['top', Math.abs(hy - mon.y)],
    ['bottom', Math.abs(mon.y + mon.h - hy)]
  ];
  const outer = all.filter(([side]) => !isSharedMonitorEdge(mon, side, hx, hy));
  const cands = (outer.length ? outer : all).sort((a, b) => a[1] - b[1]);
  return { side: cands[0][0], dist: cands[0][1], mon };
}

export function enterPeek(side) {
  if (!S.ready || S.dragging || S.show || side === 'bottom') return;
  const lay = layoutNow();
  const s = S.coordScale || 1;
  const padL = lay.padL || 0;
  const padT = lay.padT || 0;
  const baseW = lay.baseW || lay.W;
  const baseH = lay.baseH || lay.H;
  const mon = monitorAt(S.x + (padL + baseW * 0.5) * s, S.y + seatAnchorY(lay, s));
  const pm = engine.peekMetrics();
  const sc = mon.scale || s;
  const eyeX = (padL + pm.cx) * sc;
  const eyeY = (padT + pm.cy) * sc;
  let x = S.x;
  let y = S.y;
  if (side === 'left') x = mon.x - eyeX;
  else if (side === 'right') x = mon.x + mon.w - eyeX;
  else if (side === 'top') y = mon.y - eyeY;
  // 从下边偷看：贴工作区底边（任务栏上沿）而不是屏幕底边，
  // 否则整张脸压在任务栏上，看着别扭、点起来还容易点到任务栏
  else y = mon.work_y + mon.work_h - eyeY;
  // 屏幕内至少留一条能看清、能点中的本体边：按本体区域（不含旋转留白）校验可见宽度/高度 >= sliver
  const bx0 = padL * sc, by0 = padT * sc;
  const wPhys = baseW * sc;
  const hPhys = baseH * sc;
  const sliverX = Math.min(36 * sc, wPhys * 0.45);
  const sliverY = Math.min(36 * sc, hPhys * 0.45);
  if (side === 'left' && x + bx0 + wPhys - mon.x < sliverX) x = mon.x - bx0 - wPhys + sliverX;
  else if (side === 'right' && mon.x + mon.w - (x + bx0) < sliverX) x = mon.x + mon.w - bx0 - sliverX;
  else if (side === 'top' && y + by0 + hPhys - mon.y < sliverY) y = mon.y - by0 - hPhys + sliverY;
  else if (side === 'bottom' && mon.work_y + mon.work_h - (y + by0) < sliverY) y = mon.work_y + mon.work_h - by0 - sliverY;
  S.peek = { side };
  S.snapHold = null;
  S.peekHome = { x: S.x, y: S.y };
  S.slide = null;
  clearPhysicsState();
  moveWindow(Math.round(x), Math.round(y));
  const def = pickUserLoopAction();
  engine.setAction(def, now(), { dwell: 1e9 });
  // 记的是「偷看前的位置」：偷看只是临时演出，重启后不能把半个身子藏在屏幕边
  S.cfg.pet.x = S.peekHome.x;
  S.cfg.pet.y = S.peekHome.y;
  S.dirty = true;
}

export function exitPeek(restore) {
  if (!S.peek) return;
  const home = S.peekHome;
  S.peek = null;
  S.peekHome = null;
  engine.peekTilt = 0;
  if (restore && home) {
    const [hx, hy] = clampToVisibleMonitors(home.x, home.y, layoutNow());
    moveWindow(hx, hy);
    S.cfg.pet.x = S.x;
    S.cfg.pet.y = S.y;
    S.dirty = true;
  }
  engine.dwellUntil = now() + 1.5;
}

export function maybeSnapEdge(force) {
  if (!S.cfg || !S.cfg.pet.snap_edge || S.show) return;
  const e = nearestEdge();
  // 底边不偷看（interact.7）：底边偷看把眼睛贴到工作区底边、身体大半
  // 沉到任务栏下方，与「边界」预期冲突，拖到任务栏松手/启动时都会触发，
  // 是上一轮钳制后仍能拉下去的主因。任务栏上只坐不藏。
  if (e.side === 'bottom') { if (S.peek) exitPeek(true); return; }
  const s = S.coordScale || 1;
  // 阈值随人物缩放走：大尺寸保底够得到，小尺寸下限降至 84px 避免远距离误吸屏幕边
  const lay = layoutNow();
  if (force || e.dist <= Math.max(84 * s, (lay.baseH || lay.H) * s * 0.45)) enterPeek(e.side);
  else if (S.peek) exitPeek(false);
}

export function updatePeek(t) {
  if (!S.peek || S.dragging || S.show) return;
  engine.dwellUntil = Math.max(engine.dwellUntil, t + 1);
  if (engine.nextBlink > t + 1.8) engine.nextBlink = t + 0.3 + Math.random() * 1.2;
  if (t - S.peekCursorAt < 0.2) return;
  S.peekCursorAt = t;
  bridge.cursorPos().then(cur => {
    if (!cur || !S.peek) return;
    const lay = layoutNow();
    const s = S.coordScale || 1;
    const pm = engine.peekMetrics();
    const dx = cur[0] - (S.x + ((lay.padL || 0) + pm.cx) * s);
    engine.peekTilt = clamp(dx / 700, -1, 1) * 0.2;
  }).catch(() => {});
}

// ---------- 传送演出 ----------
export async function teleportTo(x, y) {
  engine.setPortal('out', 0.42);
  await sleep(400);
  moveWindow(x, y);
  engine.setPortal('in', 0.42);
  await sleep(400);
}

export function showBusy() {
  return !!(S.show || S.dragging || S.phys || S.remind || S.panelOpen || S.peek);
}

export async function onFolderNew(p) {
  if (!p || !S.cfg || !S.cfg.pet.peek_folder || showBusy()) return;
  S.show = { kind: 'folder' };
  const home = { x: S.x, y: S.y };
  const lay = layoutNow();
  const s = S.coordScale || 1;
  try {
    const cur = await bridge.cursorPos().catch(() => null);
    const cxOff = ((lay.padL || 0) + (lay.baseW || lay.W) * 0.5) * s;
    const cyOff = ((lay.padT || 0) + (lay.baseH || lay.H) * 0.62) * s;
    let tx = cur ? cur[0] - cxOff : S.x;
    let ty = cur ? cur[1] - cyOff : S.y;
    [tx, ty] = clampToVisibleMonitors(tx, ty, lay);
    await teleportTo(tx, ty);
    engine.setOSD('info', '咦，新建文件夹？', 0, 2.4);
    await sleep(2600);
    await teleportTo(home.x, home.y);
  } finally {
    S.show = null;
  }
}

export async function onSummon(p) {
  if (!p || !p.path || !S.cfg || showBusy()) return;
  S.show = { kind: 'summon' };
  const home = { x: S.x, y: S.y };
  const lay = layoutNow();
  const s = S.coordScale || 1;
  let info = null;
  try {
    const rawInfo = await bridge.fxShow();
    if (rawInfo && !rawInfo.error && rawInfo.w !== undefined) {
      info = rawInfo;
      // 1) 纸飞机从桌宠左上角飞到文件处，文件团成废纸
      bridge.fxSend({
        type: 'plane-ball', id: 'sum' + Date.now(), ox: info.x, oy: info.y, w: info.w, h: info.h,
        x0: home.x, y0: home.y, x1: p.x, y1: p.y, dur: 900, size: 26
      });
      await sleep(1450);
    }
    // 2) 大壮开传送门到文件旁
    const [px, py] = clampToVisibleMonitors(
      p.x - ((lay.padL || 0) + (lay.baseW || lay.W) * 0.5) * s,
      p.y - ((lay.padT || 0) + (lay.baseH || lay.H) * 0.55) * s,
      lay
    );
    await teleportTo(px, py);
    // 3) 脱袜子把废纸团扔出屏幕
    const throwAct = engine.resolveBinding('remindThrow');
    if (throwAct && engine.hasAction(throwAct)) {
      engine.setAction(throwAct, now(), { dwell: 1e9 });
      const meta = engine.getActionMeta(throwAct);
      const proj = meta && engine.getEffectiveProjectile(meta);
      const spriteUrl = (proj && proj.file)
        ? resolveAssetUrls(S.charSpec, engine.variantId, proj.file) : '';
      bridge.sockPrepare(engine.variantId || S.cfg.pet.skin, spriteUrl);
      await sleep(950);
      const hx = S.x + ((lay.padL || 0) + (lay.baseW || lay.W) * 0.26) * s;
      const hy = S.y + ((lay.headroom || 0) + (lay.petH || lay.H) * 0.28) * s;
      const mon = monitorAt(p.x, p.y);
      const offY = mon.y - 240;
      bridge.sockStart(hx, hy, p.x, offY, engine.scale,
        engine.variantId || S.cfg.pet.skin, spriteUrl, '', proj && proj.flyDur);
      if (info) {
        bridge.fxSend({
          type: 'ball-fly', id: 'ball' + Date.now(), ox: info.x, oy: info.y, w: info.w, h: info.h,
          x0: p.x, y0: p.y, x1: p.x, y1: offY, dur: 520, size: 20
        });
      }
      await sleep(1750); // 等飞袜+命中特效播完再隐藏，冷窗时不截断/不清 pending
      bridge.sockHide();
    }
    if (info) bridge.fxSend({ type: 'clear', layer: 'fx' });
    // 4) 开传送门回原位（仅互动演出，不实际删除任何文件）
    await teleportTo(home.x, home.y);
    engine.setOSD('info', '废纸扔飞啦（原文件完好无损）', 0, 2.4);
  } finally {
    if (info) bridge.fxHide();
    S.show = null;
    // 演出结束切走投掷动作，避免 updateThrowMirror 再朝光标补发一发
    const throwAct2 = engine.resolveBinding('remindThrow');
    if (throwAct2 && engine.act === throwAct2) engine.setAction(pickUserLoopAction(), now(), { dwell: 2.5 });
    else engine.dwellUntil = now() + 1;
  }
}

// ---------- 多只大壮：物理碰撞 ----------
// interact.21：位置分离求解（连通簇目标队形），约 0.3–0.5 秒完全分离；
// 节流 0.08→0.04 秒仍在现有帧循环内，无新增常驻轮询。
export async function updateCollide(t) {
  if (S.hidden || S.instBusy) return;
  if (IS_MAIN && (!S.cfg || (S.cfg.pet.instances || 0) <= 0)) return;
  const dtRaw = t - S.instAt;
  if (dtRaw < 0.04) return;
  S.instAt = t;
  const dt = Math.min(0.08, Math.max(0.04, dtRaw));
  S.instBusy = true;
  try {
    const lay = layoutNow();
    const s = S.coordScale || 1;
    const w = lay.W * s;
    const h = lay.H * s;
    await bridge.instReport(S.x, S.y, w, h, S.collide.vx, S.collide.vy);
    // 物理碰撞开关关闭：只上报位置（重新开启时同伴数据不过期），不推开、可重叠
    if (!instCollideEnabled(S.cfg && S.cfg.pet)) { S.collide.vx = 0; return; }
    // 本体拖拽/抛飞/偷看/演出中不被碰撞位移（同伴那边会及时让开）；
    // 面板打开不挡分离：开关打开瞬间就要弹开，不等关面板
    if (S.dragging || S.phys || S.slide || S.show || S.peek || S.hidden) return;
    const peers = await bridge.instPeers();
    if (!peers.length) { S.collide.vx = 0; return; }
    // 用身体中段矩形做碰撞（忽略头顶留白与左右透明边）
    const bxBase = S.x + (lay.padL || 0) * s;
    const bwBase = (lay.baseW || lay.W) * s;
    const bodyW = bwBase * (BODY_X1 - BODY_X0);
    const hy = lay.H > 0 ? headLine(lay, 1) / lay.H : 0.35;
    const fy = lay.H > 0 ? footLine(lay, 1) / lay.H : 1;
    // 队形贴边内移的中心范围：按锚点所在显示器工作区，身体不越界；
    // 同伴跨屏时不套单屏边界（各只按自己屏算会互相拽），只靠中央钳制
    const mon = monitorAt(S.x + (lay.padL || 0) * s + bwBase * 0.5, S.y + seatAnchorY(lay, s));
    const peerCx = p => p.x + p.w * (BODY_X0 + BODY_X1) / 2;
    const sameMon = peers.every(p => {
      const pcx = peerCx(p);
      return pcx >= mon.work_x - bodyW && pcx <= mon.work_x + mon.work_w + bodyW;
    });
    const dx = collideStep({
      cx: bxBase + bwBase * (BODY_X0 + BODY_X1) / 2,
      ay0: S.y + headLine(lay, s), ay1: S.y + footLine(lay, s),
      bodyW,
      peers: peers.map(p => ({
        cx: peerCx(p),
        ay0: p.y + p.h * hy, ay1: p.y + p.h * fy,
        slot: p.label === 'pet' ? 0 : Math.max(1, (parseInt(String(p.label || '').replace('pet', ''), 10) || 2) - 1),
      })),
      slot: mySlot(), dt,
      minCx: sameMon ? mon.work_x + bodyW / 2 : -Infinity,
      maxCx: sameMon ? mon.work_x + mon.work_w - bodyW / 2 : Infinity,
    });
    S.collide.vx = dx / dt;
    if (Math.abs(dx) >= 0.5) {
      const [cx, cy] = clampToVisibleMonitors(S.x + dx, S.y, lay);
      moveWindow(cx, cy);
    }
  } finally {
    S.instBusy = false;
  }
}

// ---------- 拖拽吸附 ----------
const SNAP_PX = 24;
export function snapDrag(nx, ny, lay, s) {
  // 返回 [x,y,snapped]：屁股锚点靠近任务栏顶/窗口顶时磁吸。
  // 缩放按锚点所在显示器取，不按光标所在屏：跨 DPI 屏拖拽时两者不同，
  // 用光标屏缩放算窗宽/锚点会吸偏一截。
  const s0 = Number.isFinite(s) ? s : (S.coordScale || 1);
  const padL = lay.padL || 0;
  const baseW = lay.baseW || lay.W;
  const mon = monitorAt(nx + (padL + baseW * 0.5) * s0, ny + seatAnchorY(lay, s0));
  const ms = mon.scale || s0;
  const anchorOff = seatAnchorY(lay, ms);
  const anchorY = ny + anchorOff;
  const headY = ny + headLine(lay, ms);
  const workBottom = mon.work_y + mon.work_h;
  // 头顶会出工作区顶就不吸（与 applySeat 同一口径）：吸上去人被屏幕顶切掉半个头
  const headOk = headY >= mon.work_y - 8 * ms;
  if (headOk && Math.abs(anchorY - workBottom) <= SNAP_PX * ms) {
    S.snap = { kind: 'taskbar' };
    const minX = mon.work_x - padL * ms;
    const maxX = Math.max(minX, mon.work_x + mon.work_w - (padL + baseW) * ms);
    return [clamp(nx, minX, maxX), Math.round(workBottom - anchorOff), true];
  }
  const r = S.snapRect;
  // 探测结果会过期：窗口已移动/关闭或跨屏切换后仍残留另一块屏的矩形时，不得误吸
  const fresh = r && (now() - (S.snapRectAt || 0) <= 0.4);
  const rectOverlapsMon = !r || (
    r.x + r.w > mon.x && r.x < mon.x + mon.w && r.y + r.h > mon.y && r.y < mon.y + mon.h
  );
  if (fresh && rectOverlapsMon && !r.is_taskbar && r.y <= workBottom + 2
    && Math.abs(anchorY - r.y) <= SNAP_PX * ms &&
      nx + (padL + baseW) * ms > r.x && nx + padL * ms < r.x + r.w &&
      r.y - anchorOff + headLine(lay, ms) >= mon.work_y - 8 * ms) {
    S.snap = { kind: 'window', rect: r };
    const pad = 8 * ms;
    const minX = r.x + pad - padL * ms;
    const maxX = Math.max(minX, r.x + r.w - (padL + baseW) * ms - pad);
    return [clamp(nx, minX, maxX), Math.round(r.y - anchorOff), true];
  }
  S.snap = null;
  return [nx, ny, false];
}
export function pollSnapRect(nx, ny, lay, s) {
  const t = now();
  if (t - (S.snapAt || 0) < 0.12 || S.snapPolling) return;
  S.snapAt = t; S.snapPolling = true;
  // 按屁股锚点探测顶边邻近窗口，不能用光标点：抓取点在头部，
  // 锚点贴近窗口顶边时光标还在窗口外，旧实现窗口吸附从不触发
  const s0 = Number.isFinite(s) ? s : (S.coordScale || 1);
  const padL = lay.padL || 0;
  const baseW = lay.baseW || lay.W;
  const mon = monitorAt(nx + (padL + baseW * 0.5) * s0, ny + seatAnchorY(lay, s0));
  const ms = mon.scale || s0;
  const anchorY = ny + seatAnchorY(lay, ms);
  bridge.snapTarget(nx + padL * ms, nx + (padL + baseW) * ms, anchorY, SNAP_PX * ms)
    .then(r => { S.snapPolling = false; S.snapRect = r; S.snapRectAt = now(); })
    .catch(() => { S.snapPolling = false; });
}

// ---------- 拖拽 / 抛飞 ----------
// 真正开始拖拽位移时才切入抓起动画与单摆物理：避免单击或长按呼出圆环时误闪出抓起姿态
export function activateDragMotion(t = now(), cursor = null) {
  if (!S.dragging || !S.dragGrab || S.dragGrab.moved || S.ring || S.ringOpening) return false;
  if (interactSuppressDrag()) return false; // 摸头/按压手势不拎起
  S.dragGrab.moved = true;
  cancelHold();
  S.snapHold = null; // 真正拖动后才解除手动吸附保持，松手按新落点决定
  engine.dragging = true;
  engine.resetDragPendulum();
  const dragAct = engine.resolveBinding('drag');
  // 切换拎起姿态关闭交叉淡入，消除待机与旋转挣扎姿态重影导致的左右闪烁
  if (!S.remind && dragAct) engine.setAction(dragAct, t, { dwell: 1e9, dur: 0 });
  updateAndroidCropNow(); // 拎起动作确定后立刻按并集盒扩窗，不等轮询、不切人物
  // 移动端禁止拖拽旋转外扩：扩窗会让悬浮窗在拖拽中反复改尺寸/位置（实机表现为人物
  // 甩到手指之外、满屏乱跑），与「拖拽全程窗口尺寸不变」的移动端约束冲突
  if (bridge.isDesktop()) syncDragSpinPad(true, cursor ? { cursor } : {});
  return true;
}

export function onPointerDown(e) {
  // 只排除右键/中键：WebView2 偶尔给出 button=-1 的 pointerdown，
  // 用 e.button !== 0 会把正常按下也挡掉（表现为完全点不动）
  if (e.button > 0) return;
  if (now() - (S.clipHandledAt || 0) < 0.25) return;
  // 重入守卫（M15）：第二指/重复事件不重置 dragSeq/grab/hold、不重复计 touch
  if (S.dragging) return;
  if (S.ring) closeRing();
  if (S.show) return;
  if (S.clipText) {
    if (now() - S.clipAt <= CLIP_EXPIRE) {
      openReminderWithClip();
      return;
    }
    S.clipText = '';
  }
  // 只在人物真实非透明像素范围内允许抓起：落在透明留白或气泡外缘时直接忽略。
  // 桌面与安卓统一：安卓没有像素级穿透 API，至少让透明区域不眨眼、不出台词、不起拖拽
  if (Number.isFinite(e.clientX) && Number.isFinite(e.clientY)
    && !engine.isOpaqueAtClient(e.clientX, e.clientY)) {
    return;
  }
  // 贴边偷看状态下点一下：先整个人回到偷看前的位置（true = 回位），再按普通拖拽处理。
  // 旧实现 exitPeek(false) 只清状态不回位，看着就像「点了没反应、拉不回来」。
  const fromPeek = !!S.peek;
  if (fromPeek) exitPeek(true);
  S.dragFromPeek = fromPeek;
  S.lastTouchX = e.clientX; // 安卓无光标：以最后触摸点判左右
  const rt0Raw = !bridge.isDesktop() ? bridge.getRawTouch() : null;
  const rt0Fresh = !!(rt0Raw && rt0Raw.down !== false && Number.isFinite(rt0Raw.x) && Number.isFinite(rt0Raw.y)
    && (!rt0Raw.ts || Math.abs(Date.now() - rt0Raw.ts) < 300));
  const rt0 = rt0Fresh ? rt0Raw : null;
  // 拖拽基准（屏幕坐标）：优先用「画布原点 + 画布内坐标」推导。
  // rawTouch 在按下瞬间可能还是上一次手势的残留值，拿它当基准会让整段位移整体错位
  // （表现：下方拖拽人物跳到上方、右边拖到左边）。之后每一帧的增量仍用 rawTouch，
  // 它不受窗口移动影响，不会和窗口位置形成反馈回路（clientX 会，导致抖动/拉不动）。
  const ptX0 = Number.isFinite(e.clientX) ? S.x + e.clientX
    : (rt0 ? rt0.x : e.screenX);
  const ptY0 = Number.isFinite(e.clientY) ? S.y + e.clientY
    : (rt0 ? rt0.y : e.screenY);
  startHold(e.clientX, e.clientY, ptX0, ptY0);
  S.cfg.stat.touch = (S.cfg.stat.touch || 0) + 1;
  S.dirty = true;
  const wasPhys = !!S.phys;
  clearPhysicsState();
  S.slide = null;
  S.previewUntil = 0;
  S.dragging = true;
  S.dragPointerId = (e.pointerId !== undefined) ? e.pointerId : null;
  S.dragSeq++;
  S.dragGrab = null;
  S.dragPolling = false;
  S.dragSamples = [];
  clearDragRaf(false);
  S.lastPtrAt = now();
  S.dragPrev = isInUserLoop(engine.act) ? engine.act : pickUserLoopAction(S.dragPrev);
  if (!fromPeek) interactPointerDown(e);
  bridge.setDragging(true);
  wakeTick();
  try { canvas.setPointerCapture(e.pointerId); } catch (_) {}

  if (bridge.isDesktop()) {
    const seq = S.dragSeq;
    const startX = S.x, startY = S.y;
    const lay = layoutNow();
    const dpr = Math.max(1, S.coordScale || window.devicePixelRatio || 1);
    const initFx = fromPeek
      ? clamp((Number(e.clientX) * dpr) / Math.max(1, lay.W * dpr), 0, 1)
      : clamp((Number.isFinite(lay.grabX) ? lay.grabX : lay.W * 0.5) / Math.max(1, lay.W), 0, 1);
    const initFy = fromPeek
      ? clamp((Number(e.clientY) * dpr) / Math.max(1, lay.H * dpr), 0, 1)
      : clamp((Number.isFinite(lay.grabY) ? lay.grabY : lay.H * 0.25) / Math.max(1, lay.H), 0, 1);
    // 立即建立临时 dragGrab，消除等待异步 cursorPos() 返回期间的快拖起手空窗
    S.dragGrab = {
      fx: initFx, fy: initFy,
      startX, startY,
      startScreenX: Number.isFinite(e.screenX) ? e.screenX : NaN,
      startScreenY: Number.isFinite(e.screenY) ? e.screenY : NaN,
      startCurX: NaN, startCurY: NaN,
      wasPhys,
      moved: false
    };
    bridge.cursorPos().then(cur => {
      if (!S.dragging || S.dragSeq !== seq || !cur || !S.dragGrab) return;
      if (S.dragGrab.moved) return;
      const mon = monitorAt(cur[0], cur[1]);
      const s = mon.scale || S.coordScale || 1;
      S.coordScale = s;
      const layNow = layoutNow();
      const fx = fromPeek
        ? clamp((cur[0] - S.dragGrab.startX) / Math.max(1, layNow.W * s), 0, 1)
        : clamp((Number.isFinite(layNow.grabX) ? layNow.grabX : layNow.W * 0.5) / Math.max(1, layNow.W), 0, 1);
      const fy = fromPeek
        ? clamp((cur[1] - S.dragGrab.startY) / Math.max(1, layNow.H * s), 0, 1)
        : clamp((Number.isFinite(layNow.grabY) ? layNow.grabY : layNow.H * 0.25) / Math.max(1, layNow.H), 0, 1);
      S.dragGrab.fx = fx;
      S.dragGrab.fy = fy;
      S.dragGrab.startCurX = cur[0];
      S.dragGrab.startCurY = cur[1];
      S.dragSamples = [{ t: now(), x: cur[0], y: cur[1] }];
    }).catch(() => {});
    // 放置一晚上后首拖脱离抓点：布局轮询空闲 10s 一次，显示器休眠/系统
    // 睡眠唤醒后立刻拖拽时 monitors/coordScale 还是昨晚缓存，显示配置或
    // 缩放变过则抓点偏移按过期 scale 算、整段首拖不贴光标（第二次自愈）。
    // 布局超过 30s 未刷新才在按下时补要一份，刷新落定前 poll 不起拖。
    if (Date.now() - (S.layoutAt || 0) > 30000) {
      const wait = Promise.race([
        bridge.getLayout().then(l => {
          if (!l || !S.dragging || S.dragSeq !== seq || !S.dragGrab || S.dragGrab.moved) return;
          updateLayoutMeta(l);
          if (l.scale) { S.coordScale = l.scale; engine.setWinScale(l.scale); }
          if (Number.isFinite(l.x) && Number.isFinite(l.y)) {
            S.x = Math.round(l.x); S.y = Math.round(l.y);
            S.dragGrab.startX = S.x; S.dragGrab.startY = S.y;
          }
          log('drag: stale layout refreshed scale=' + S.coordScale);
        }).catch(() => {}),
        sleep(400)
      ]).finally(() => { if (S.dragLayoutWait === wait) S.dragLayoutWait = null; });
      S.dragLayoutWait = wait;
    }
  } else {
    S.dragGrab = {
      startX: S.x, startY: S.y,
      // 画布内坐标只作 rawTouch 不可用时的兜底基准（screenX/Y 已由它换算成屏幕坐标）
      clientX: Number.isFinite(e.clientX) ? e.clientX : 0,
      clientY: Number.isFinite(e.clientY) ? e.clientY : 0,
      screenX: ptX0, screenY: ptY0,
      wasPhys,
      moved: false
    };
    S.dragSamples = [{ t: now(), x: ptX0, y: ptY0 }];
  }
}

export function clearDragRaf(flush = false) {
  if (S.dragRaf) {
    cancelAnimationFrame(S.dragRaf);
    S.dragRaf = 0;
  }
  const tx = S.dragTargetX, ty = S.dragTargetY;
  S.dragTargetX = NaN;
  S.dragTargetY = NaN;
  if (flush && Number.isFinite(tx) && Number.isFinite(ty)) {
    moveWindow(tx, ty);
  }
}

export function onPointerMove(e) {
  if (S.dragging && S.dragPointerId !== null && e.pointerId !== undefined
    && e.pointerId !== S.dragPointerId) return;
  if (S.dragging) interactPointerMove(e);
  // 移动端优先用原生 rawTouch，但只在帧间隔内合并窗口更新，避免每条 touchmove 阻塞动画
  const rt = (!bridge.isDesktop() && S.dragGrab) ? bridge.getRawTouch() : null;
  if (rt && rt.down === false && S.dragging) {
    onPointerUp();
    return;
  }
  // 兜底（rawTouch 不可用时）按「按下基准 + 画布内坐标增量」折算回屏幕坐标
  const g0 = S.dragGrab;
  const fbX = g0 && Number.isFinite(e.clientX) ? g0.screenX + (e.clientX - g0.clientX) : NaN;
  const fbY = g0 && Number.isFinite(e.clientY) ? g0.screenY + (e.clientY - g0.clientY) : NaN;
  const curX = (rt && Number.isFinite(rt.x)) ? rt.x
    : (Number.isFinite(fbX) ? fbX : (Number.isFinite(e.screenX) ? e.screenX : e.clientX));
  const curY = (rt && Number.isFinite(rt.y)) ? rt.y
    : (Number.isFinite(fbY) ? fbY : (Number.isFinite(e.screenY) ? e.screenY : e.clientY));
  // 按住判定用屏幕坐标：桌面端真正拖动后才会移动窗口，避免 clientX/Y 相对变化误取消按住
  if (S.holdStartAt && Number.isFinite(S.holdScreenX)) {
    if (Math.hypot(curX - S.holdScreenX, curY - S.holdScreenY) > 10) cancelHold();
  }
  // 桌面端统一由 pollDragCursor 在获得真实 cursorPos 后激活拖拽，避免双重起手与窗口瞬移
  if (bridge.isDesktop()) {
    if (S.dragging && S.dragGrab && !S.dragGrab.moved && !S.holdStartAt
      && !interactSuppressDrag()
      && Number.isFinite(S.dragGrab.startCurX)
      && Number.isFinite(S.dragGrab.startScreenX) && Number.isFinite(e.screenX)
      && Math.hypot(e.screenX - S.dragGrab.startScreenX, e.screenY - S.dragGrab.startScreenY) >= 5) {
      pollDragCursor();
    }
    return;
  }
  if (!S.dragging || !S.dragGrab) return;
  e.preventDefault();
  if (interactSuppressDrag()) return; // 移动端摸头/按压：不移窗
  const t = now();
  S.lastPtrAt = t;
  if (Number.isFinite(e.clientX)) S.lastTouchX = e.clientX;
  if (!S.dragGrab.moved) {
    // 移动端起手阈值放宽到 16px：手指微抖 6~14px 就判拖拽会把「戳/按压」全部吃掉
    // （戳的上限是 20px），表现为点了没反应、台词几乎不触发
    if (Math.hypot(curX - S.dragGrab.screenX, curY - S.dragGrab.screenY) < 16) return;
    if (!activateDragMotion(t)) return;
    S.dragSamples = [{ t, x: curX, y: curY }];
  }
  // 注：移动端不再调用 engine.pushDragMotion —— 没有旋转留白时单摆旋转会把人物边缘裁掉
  const rawX = S.dragGrab.startX + (curX - S.dragGrab.screenX);
  const rawY = S.dragGrab.startY + (curY - S.dragGrab.screenY);
  const [nx, ny] = clampToVisibleMonitors(rawX, rawY, layoutNow());
  S.dragTargetX = nx;
  S.dragTargetY = ny;
  if (!S.dragRaf) {
    S.dragRaf = requestAnimationFrame(() => {
      S.dragRaf = 0;
      if (S.dragging && Number.isFinite(S.dragTargetX) && Number.isFinite(S.dragTargetY)) {
        moveWindow(S.dragTargetX, S.dragTargetY);
      }
    });
  }
  S.dragSamples.push({ t, x: curX, y: curY });
  S.dragSamples = S.dragSamples.filter(s => t - s.t < 0.25);
}

export function pollDragCursor() {
  if (!S.dragging || !S.dragGrab || S.dragPolling || !Number.isFinite(S.dragGrab.startCurX)) return;
  if (S.dragLayoutWait && !S.dragGrab.moved) return; // 等过期布局刷新落定再起拖
  const seq = S.dragSeq;
  S.dragPolling = true;
  bridge.cursorPos().then(cur => {
    S.dragPolling = false;
    if (!S.dragging || S.dragSeq !== seq || !cur) return;
    const t = now();
    S.lastPtrAt = t;
    if (S.ring || S.ringOpening) return;
    const mon = monitorAt(cur[0], cur[1]);
    const s = mon.scale || S.coordScale || 1;
    S.coordScale = s;
    const dist = Math.hypot(cur[0] - S.dragGrab.startCurX, cur[1] - S.dragGrab.startCurY);
    // 按压/摸头抑制中：小幅移动不拖走（摸头手感不变），大幅拖动按真实光标
    // 距离释放抑制转拖拽；不依赖 pointermove 是否还派发。lastPtrAt 已在上方
    // 更新，按住抑制期间不会被 8 秒无指针活动兜底 abortDrag 收尾。
    if (!S.dragGrab.moved && interactSuppressDrag()
      && !interactReleaseSuppressDragIfFar(dist / Math.max(1, s))) return;
    if (!S.dragGrab.moved) {
      if (dist < 6 * s) {
        S.dragSamples = [{ t, x: cur[0], y: cur[1] }];
        return;
      }
      if (!activateDragMotion(t, cur)) return;
      S.dragSamples = [{ t, x: cur[0], y: cur[1] }];
      // 若本帧刚触发 spinPad 异步扩窗，跳过紧随其后的二次 moveWindow，等扩窗落定避免 1-2 帧瞬移闪烁
      if (engine._dragPadDeferred) return;
    } else {
      const last = S.dragSamples[S.dragSamples.length - 1];
      if (last) {
        const dtp = Math.max(0.008, t - last.t);
        const mdx = cur[0] - last.x, mdy = cur[1] - last.y;
        const sc = Math.max(1, s);
        engine.pushDragMotion(mdx / (dtp * sc), mdy / (dtp * sc), dtp);
      }
    }
    const layNow = layoutNow();
    const ox = S.dragGrab.fx * layNow.W * s;
    const oy = S.dragGrab.fy * layNow.H * s;
    // 先磁吸、后夹取：先夹取会把锚点挡在吸附线之外（旧顺序下任务栏磁吸够不到），
    // 磁吸命中时落点本身就是合法座位，不再过夹取
    const rawX = cur[0] - ox, rawY = cur[1] - oy;
    pollSnapRect(rawX, rawY, layNow, s);
    let [nx, ny] = snapDrag(rawX, rawY, layNow, s);
    // 磁吸命中也不跳过钳制（interact.7）：窗口磁吸的 r.y 可贴到工作区
    // 底边+2，旧顺序下锚点能越过任务栏上沿；钳制对合法座位是恒等变换。
    [nx, ny] = clampToVisibleMonitors(nx, ny, layNow);
    moveWindow(nx, ny);
    S.dragSamples.push({ t, x: cur[0], y: cur[1] });
    S.dragSamples = S.dragSamples.filter(sp => t - sp.t < 0.25);
  }).catch(() => { S.dragPolling = false; });
}

// pointercancel/touchcancel 是系统取消不是松手：圆环不触发扇区、
 // 拖拽不抛飞，走 abort 收尾（旧路由 onPointerUp 会误触发）
export function onPointerCancel() {
  if (S.ring || S.ringOpening) {
    interactCancel();
    cancelHold();
    closeRing();
    S.ringOpening = false;
    if (S.dragging) { S.dragging = false; S.dragGrab = null; engine.dragging = false; bridge.setDragging(false); }
    return;
  }
  abortDrag();
}
export function onPointerUp(e) {
  if (e && S.dragging && S.dragPointerId !== null && e.pointerId !== undefined
    && e.pointerId !== S.dragPointerId) return;
  if (S.ring) {
    // 圆环菜单打开时松手 = 先对齐最新物理光标坐标再触发扇区，窗口回到按下前的位置
    if (S.ringResolving) return;
    interactCancel();
    cancelHold();
    const grab = S.dragGrab;
    if (bridge.isDesktop()) {
      S.ringResolving = true;
      bridge.cursorPos().then(cur => {
        if (cur && S.ring) updateRingCursor(cur[0], cur[1]);
      }).catch(() => {}).finally(() => {
        S.ringResolving = false;
        if (S.ring) finishRingDrag(grab);
      });
    } else {
      finishRingDrag(grab);
    }
    return;
  }
  cancelHold();
  if (!S.dragging) return;
  const grab = S.dragGrab;
  const wasMoved = !!(grab && grab.moved);
  clearDragRaf(wasMoved && !S.snap);
  S.dragging = false;
  S.dragPointerId = null;
  S.dragSeq++;
  S.dragGrab = null;
  S.dragPolling = false;
  engine.dragging = false;
  engine.resetDragPendulum();
  const snapped = !!(S.snap && wasMoved);
  if (snapped) {
    S.attached = S.snap.kind === 'taskbar' ? { kind: 'taskbar' } : { kind: 'window', id: (S.snap.rect && S.snap.rect.id) || 0 };
    S.dropHoldId = 0;
    // 记住手动吸附：跟随逻辑不得立刻把人从刚吸住的位置抢走（见 applySeat）
    S.snapHold = {
      kind: S.snap.kind,
      id: (S.snap.rect && S.snap.rect.id) || 0,
      fgId: (S.seat && !S.seat.is_taskbar && S.seat.id) || 0
    };
    S.seatDirty = false;
    if (S.snap.kind === 'window' && S.snap.rect) {
      S.seatApplied = { id: S.snap.rect.id || 0, x: S.snap.rect.x };
    }
  }
  else if (wasMoved) S.attached = null;
  S.snap = null; S.snapRect = null;
  const [vx, vy] = (snapped || !wasMoved) ? [0, 0] : dragVelocity(now());
  S.dragSamples = []; // 松手后清理样本，不留到下一次拖拽（M15）
  const speed = Math.hypot(vx, vy);
  const s = currentScale();
  const flyAct = engine.resolveBinding('throwFly');
  const layUp = layoutNow();
  const monUp = monitorAt(S.x + layUp.W * s * 0.5, S.y + seatAnchorY(layUp, s) - 1);
  const floorUp = seatBottomY(
    { x: monUp.work_x, y: monUp.work_y, w: monUp.work_w, h: monUp.work_h }, layUp, s
  );
  // 贴近底边向下拖拽松手：不反向抛飞上天，直接平稳落位
  const downwardIntoFloor = !bridge.isAndroid() && (S.y >= floorUp - 2) && vy > 0 && vy >= Math.abs(vx) * 0.65; // 移动端台球滑动：向下甩照常滑到底边反弹
  const willThrow = !!(wasMoved && flyAct && speed > THROW_MIN * s && !downwardIntoFloor);
  // 先切回松手后的目标动作（零淡入），再收起旋转补边与缩窗，彻底杜绝松手瞬间旧抓取图右下角闪现/裁切
  if (willThrow) {
    engine.setAction(flyAct, now(), { dwell: 1e9, dur: 0 });
  } else if (!S.remind && (wasMoved || (grab && grab.wasPhys))) {
    engine.setAction(pickUserLoopAction(S.dragPrev), now(), { dwell: 2.5, dur: 0 });
  }
  syncDragSpinPad(false);
  S.maskForce = true;
  bridge.setDragging(false);
  // 松手收起旋转留白后布局变了，按新布局再钳一次：
  // 拖拽中按展开布局钳住的位置，收 pad 后锚点可能已越过工作区底边
  if (!willThrow && wasMoved && !snapped) {
    const [cx, cy] = clampToVisibleMonitors(S.x, S.y, layoutNow());
    if (cx !== S.x || cy !== S.y) moveWindow(cx, cy);
  }
  if (willThrow) {
    startThrow(vx, vy);
  } else {
    if (!wasMoved && grab && Number.isFinite(grab.startX) && Number.isFinite(grab.startY)) {
      moveWindow(grab.startX, grab.startY);
    }
    if (!wasMoved) interactPointerUp(e);
    else interactCancel();
    if (!wasMoved && engine.noteClickSweat) engine.noteClickSweat(now());
    if (!wasMoved) noteTap();
    S.followPausedUntil = now() + 0.35;
    S.cfg.pet.x = S.x;
    S.cfg.pet.y = S.y;
    S.dirty = true;
    if (!snapped && S.cfg.pet.follow) bridge.requestSeat(); // 已吸附落座不被前台窗口覆盖
    // 贴边偷看模式：松手后靠近屏幕边就贴边偷看；但已磁吸落座的不再抢——
    // 坐在任务栏上时眼睛离屏幕底很近，不加这个守卫每次落座都会变成底边偷看
    if (wasMoved && !snapped) maybeSnapEdge(false);
    updateAndroidCropNow(); // 松手落定收缩回当前动作绿框
  }
}

// 双击取消提醒：桌宠窗口在点击后会重新吸附/换动作，浏览器 dblclick 经常被吞掉，
// 这里自己按两次点击的间隔判定双击，保证「双击人物」一定能取消举牌提醒和扔袜子
export function noteTap() {
  if (!S.remind) { S.lastTapAt = 0; return; } // 无提醒的戳不计入双击取消计数
  const t = now();
  if (t - S.lastTapAt <= 0.5) {
    S.lastTapAt = 0;
    if (S.remind) endRemind(true);
  } else {
    S.lastTapAt = t;
  }
}

// 拖拽事件流被系统/长按打断时的兜底收尾
export function abortDrag() {
  if (S.ring || S.ringOpening) {
    // 圆环打开（或正在展开）期间指针捕获可能被系统收回（窗口对抓点 / 全屏覆盖层出现都会触发）：
    // 不结束圆环，等左键真正松开时由轮询触发当前高亮扇区
    return;
  }
  interactCancel();
  cancelHold();
  if (!S.dragging) return;
  const grab = S.dragGrab;
  const wasMoved = !!(grab && grab.moved);
  const abortedSnap = (S.snap && wasMoved) ? S.snap : null;
  clearDragRaf(false);
  S.dragging = false;
  S.dragPointerId = null;
  S.dragSeq++;
  S.dragGrab = null;
  S.dragPolling = false;
  engine.dragging = false;
  engine.resetDragPendulum();
  if (!S.remind && (wasMoved || (grab && grab.wasPhys))) {
    engine.setAction(pickUserLoopAction(S.dragPrev), now(), { dwell: 2.5, dur: 0 });
  }
  syncDragSpinPad(false);
  S.maskForce = true;
  bridge.setDragging(false);
  S.dragSamples = [];
  S.snap = null; S.snapRect = null;
  if (abortedSnap) {
    S.attached = abortedSnap.kind === 'taskbar' ? { kind: 'taskbar' } : { kind: 'window', id: (abortedSnap.rect && abortedSnap.rect.id) || 0 };
    S.snapHold = {
      kind: abortedSnap.kind,
      id: (abortedSnap.rect && abortedSnap.rect.id) || 0,
      fgId: (S.seat && !S.seat.is_taskbar && S.seat.id) || 0
    };
    S.seatDirty = false;
    if (abortedSnap.kind === 'window' && abortedSnap.rect) {
      S.seatApplied = { id: abortedSnap.rect.id || 0, x: abortedSnap.rect.x };
    }
  }
  if (!wasMoved && grab && Number.isFinite(grab.startX) && Number.isFinite(grab.startY)) {
    moveWindow(grab.startX, grab.startY);
  } else if (wasMoved && !abortedSnap) {
    const [cx, cy] = clampToVisibleMonitors(S.x, S.y, layoutNow());
    if (cx !== S.x || cy !== S.y) moveWindow(cx, cy);
  }
  S.followPausedUntil = now() + 0.35;
  S.cfg.pet.x = S.x;
  S.cfg.pet.y = S.y;
  S.dirty = true;
  if (!abortedSnap && S.cfg.pet.follow) bridge.requestSeat();
  updateAndroidCropNow();
  log('drag aborted');
}


export function startHold(x, y, sx, sy) {
  S._ringTried = false;
  S.holdStartAt = now();
  S.holdX = x; S.holdY = y;
  S.holdScreenX = Number.isFinite(sx) ? sx : NaN;
  S.holdScreenY = Number.isFinite(sy) ? sy : NaN;
  if (S.holdRing) {
    S.holdRing.hidden = false;
    S.holdRing.style.left = (x - 28) + 'px';
    S.holdRing.style.top = (y - 28) + 'px';
    const fg = S.holdRing.querySelector('.fg');
    if (fg) fg.style.strokeDashoffset = String(HOLD_RING_LEN);
  }
}

export function cancelHold() {
  S.holdStartAt = 0;
  if (S.holdRing) S.holdRing.hidden = true;
}

let viewW = 0, viewH = 0;
export async function relayoutViewport() {
  if (!bridge.isAndroid()) return;
  let lay = null;
  try { lay = await bridge.getLayout(); } catch (e) { lay = null; }
  updateLayoutMeta(lay);
  const l = layoutNow();
  const [nx, ny] = clampToVisibleMonitors(S.x, S.y, l);
  S.x = nx; S.y = ny;
  clearPhysicsState();
  S.slide = null;
  S.seat = null;
  // 旋转/视口变化手势收尾与 abortDrag 同等：不清 gesture/hold 时
  // 手已离开 tick 仍会到 3s 自发开面板、补触发按压
  interactCancel();
  cancelHold();
  S.dragGrab = null;
  S.dragging = false;
  engine.dragging = false;
  bridge.setDragging(false);
  engine.resetDragPendulum();
  const stuckActs = new Set([
    engine.resolveBinding('drag'),
    engine.resolveBinding('throwFly'),
    engine.resolveBinding('throwLand')
  ].filter(Boolean));
  if (!S.remind && stuckActs.has(engine.act)) {
    engine.setAction(pickUserLoopAction(S.dragPrev), now(), { dwell: 2.5, dur: 0 });
  }
  syncDragSpinPad(false);
  await bridge.setWindowRect(S.x, S.y, l.W, l.H);
  persist();
}

export function watchViewport() {
  if (!bridge.isAndroid()) return;
  viewW = window.innerWidth;
  viewH = window.innerHeight;
  const onChange = () => {
    if (window.innerWidth === viewW && window.innerHeight === viewH) return;
    viewW = window.innerWidth;
    viewH = window.innerHeight;
    relayoutViewport();
  };
  window.addEventListener('resize', onChange);
  window.addEventListener('orientationchange', () => setTimeout(onChange, 280));
  window.__petViewportChanged = () => {
    viewW = window.innerWidth;
    viewH = window.innerHeight;
    relayoutViewport();
  };
}

export function dragVelocity(releaseT) {
  // 只用最近 120ms 样本（M15）：快速甩后停顿再松手不再误抛
  const trAll = S.dragSamples;
  if (trAll.length < 2) return [0, 0];
  const b = trAll[trAll.length - 1];
  const rt = Number.isFinite(releaseT) ? releaseT : b.t;
  if (rt - b.t > 0.12) return [0, 0]; // 松手前已停顿
  const tr = trAll.filter(sp => b.t - sp.t <= 0.12);
  if (tr.length < 2) return [0, 0];
  let a = tr[0];
  let dt = b.t - a.t;
  if (dt < 0.016 && tr.length >= 3) {
    a = tr[tr.length - 3];
    dt = b.t - a.t;
  }
  if (dt < 0.016) return [0, 0];
  return [(b.x - a.x) / dt, (b.y - a.y) / dt];
}

export function startThrow(vx, vy) {
  S.snapHold = null;
  if (bridge.isAndroid()) {
    // 移动端台球滑动（interact.40）：无重力直线滑、四边可见边缘反射、摩擦停下。
    // 速度来自松手滑动速度，总速钳到 THROW_MAX 防穿墙；桌面抛飞保持原样。
    const t0 = now();
    const s0 = currentScale();
    const maxV = THROW_MAX * s0;
    const sp = Math.hypot(vx, vy);
    const k = sp > maxV && sp > 0 ? maxV / sp : 1;
    S.phys = {
      phase: 'slide', x: S.x, y: S.y,
      vx: vx * k, vy: vy * k,
      last: t0, t0, startedAt: t0, touch: t0
    };
    engine.phys = true;
    const flyAct0 = engine.resolveBinding('throwFly');
    if (flyAct0) engine.setAction(flyAct0, t0, { dwell: 1e9 });
    updateAndroidCropNow();
    return;
  }
  const t = now();
  const s = currentScale();
  const maxV = THROW_MAX * s;
  const lay = layoutNow();
  const mon = monitorAt(S.x + lay.W * s * 0.5, S.y + seatAnchorY(lay, s) - 1);
  const floor = seatBottomY(
    { x: mon.work_x, y: mon.work_y, w: mon.work_w, h: mon.work_h }, lay, s
  );
  let y = S.y;
  let vyy = clamp(vy, -maxV, maxV);
  // 贴着底边纯横向快速甩出时，给一个轻盈弧线；向下拖入底边绝不反向弹飞上天
  if (y >= floor - 1 && vyy > -THROW_MIN * 0.5 * s) {
    y = floor;
    if (vyy <= THROW_MIN * 0.35 * s && Math.abs(vx) > THROW_MIN * 0.6 * s) {
      vyy = -Math.min(maxV * 0.55, Math.max(THROW_MIN * 0.85 * s, Math.abs(vx) * 0.38));
    } else if (vyy > 0) {
      vyy = 0;
    }
  }
  S.phys = {
    phase: 'fly', x: S.x, y,
    vx: clamp(vx, -maxV, maxV),
    vy: vyy,
    last: t, t0: t, startedAt: t, touch: t
  };
  engine.phys = true;
  const flyAct = engine.resolveBinding('throwFly');
  if (flyAct) engine.setAction(flyAct, t, { dwell: 1e9 });
}

export function updatePhysics(t) {
  const p = S.phys;
  if (!p) return;
  let dt = t - p.last;
  p.last = t;
  dt = Math.min(Math.max(dt, 0), 0.05);
  if (dt <= 0) return;

  const lay = layoutNow();
  const estS = S.coordScale || 1;
  if (bridge.isAndroid() && p.phase === 'slide') {
    const mon0 = monitorAt(p.x + lay.W * estS * 0.5, p.y + lay.H * estS * 0.5);
    const s0 = mon0.scale || 1;
    S.coordScale = s0;
    let box = null;
    try {
      box = engine.actionContentBox ? engine.actionContentBox() : null;
      for (const slot of ['throwFly', 'throwLand', 'drag']) {
        const act = engine.resolveBinding ? engine.resolveBinding(slot) : null;
        if (act && engine.actionContentBox) box = unionBoxes(box, engine.actionContentBox(act));
      }
    } catch (e) { box = null; }
    const r = stepBilliard({
      x: p.x, y: p.y, vx: p.vx, vy: p.vy, dt,
      bounds: { x: mon0.work_x, y: mon0.work_y, w: mon0.work_w, h: mon0.work_h },
      offsets: visibleOffsets(lay, box, s0),
      stopSpeed: 28 * s0,
    });
    p.x = r.x; p.y = r.y; p.vx = r.vx; p.vy = r.vy;
    S.x = Math.round(p.x); S.y = Math.round(p.y);
    pushWindowRect(S.x, S.y, lay.W, lay.H);
    engine.squashK = 1;
    if (r.stopped || t - (p.startedAt || p.t0 || t) > 15) finishThrow();
    return;
  }
  const mon = monitorAt(p.x + lay.W * estS * 0.5, p.y + seatAnchorY(lay, estS) - 1);
  const s = mon.scale || 1;
  S.coordScale = s;
  const pw = lay.W * s;
  const ph = lay.H * s;

  // 精确弹道积分：半隐式欧拉的轨迹随帧率漂移（30Hz 与 120Hz 在 0.5s 处差约 16px），
  // 掉帧时单步位移忽大忽小即卡帧感来源之一；解析式与帧率无关、位移平滑单调
  p.x += p.vx * dt;
  p.y += p.vy * dt + 0.5 * GRAVITY * s * dt * dt;
  p.vy += GRAVITY * s * dt;

  const vOverlap = m => Math.min(p.y + ph, m.work_y + m.work_h) - Math.max(p.y, m.work_y) > 8;
  const hOverlap = m => Math.min(p.x + pw, m.work_x + m.work_w) - Math.max(p.x, m.work_x) > 8;
  const hasLeft = S.monitors.some(m =>
    m.x + m.w <= mon.x + 2 && m.x + m.w >= mon.x - 40 && vOverlap(m));
  const hasRight = S.monitors.some(m =>
    m.x >= mon.x + mon.w - 2 && m.x <= mon.x + mon.w + 40 && vOverlap(m));
  // 上下叠屏（M15）：上方/下方有显示器时天花板/地板不封死，允许穿越
  const hasAbove = S.monitors.some(m =>
    m.y + m.h <= mon.y + 2 && m.y + m.h >= mon.y - 40 && hOverlap(m));
  const belowMon = S.monitors.find(m =>
    m.y >= mon.y + mon.h - 2 && m.y <= mon.y + mon.h + 40 && hOverlap(m));
  const cxNow = p.x + pw * 0.5;
  const canFallThrough = !!belowMon
    && cxNow >= belowMon.work_x && cxNow <= belowMon.work_x + belowMon.work_w;

  // 左右墙按可见像素边缘反弹（interact.35）：整窗含透明边+旋转留白，
  // 用 pw 判定时透明包围盒一碰边就弹、人物离墙还有一截。当前动作盒
  // 已含 flip/rot/锚点变换；混合过渡用并集盒；无盒回退整窗旧行为。
  let wallBox = null;
  try {
    wallBox = engine.blend && engine.unionContentBox
      ? engine.unionContentBox()
      : (engine.actionContentBox ? engine.actionContentBox() : null);
  } catch (e) { wallBox = null; }
  const edges = visibleThrowEdges({
    box: wallBox, padL: lay.padL || 0, baseW: lay.baseW || lay.W, winW: lay.W, scale: s
  });
  const wall = resolveThrowWallX({
    x: p.x, vx: p.vx, left: edges.left, right: edges.right,
    workX: mon.work_x, workW: mon.work_w, hasLeft, hasRight
  });
  p.x = wall.x;
  p.vx = wall.vx;

  // 天花板碰撞（M15）：头顶不出工作区顶（窗口顶可高出 headroom 部分）
  const ceiling = mon.work_y - headLine(lay, s);
  if (!hasAbove && p.y < ceiling) {
    p.y = ceiling;
    if (p.vy < 0) p.vy = Math.abs(p.vy) * 0.5;
  }

  const floor = seatBottomY(
    { x: mon.work_x, y: mon.work_y, w: mon.work_w, h: mon.work_h },
    lay, s
  );
  if (p.y >= floor && !canFallThrough) {
    p.y = floor;
    if (p.vy >= 0) {
      if (p.phase === 'fly') {
        const imp = p.vy;
        p.phase = 'land';
        p.t0 = t;
        p.vy = imp > 120 * s ? -Math.min(imp, 700 * s) * 0.55 : 0;
        p.vx *= 0.62;
        p.touch = t;
        const [fx, fy] = engine.feetPoint();
        engine.addFx('dust', fx, fy);
        const landAct = engine.resolveBinding('throwLand');
        if (landAct) {
          engine.setAction(landAct, t, { dwell: 1e9 });
        }
      } else {
        p.vy = -p.vy * BOUNCE_K;
        p.vx *= THROW_FRICTION;
        if (p.vy > -170 * s) p.vy = 0;
        else p.touch = t;
      }
    }
  }

  S.x = Math.round(p.x);
  S.y = Math.round(p.y);
  pushWindowRect(S.x, S.y, lay.W, lay.H);
  engine.squashK = p.phase === 'land'
    ? 1 - 0.10 * Math.exp(-(t - p.touch) * 9) : 1;
  if (p.phase === 'land') {
    if (p.y >= floor - 1 && Math.abs(p.vy) < 12 * s) p.vy = 0;
    if (p.vy === 0) {
      p.vx *= Math.exp(-dt * 6);
      if (Math.abs(p.vx) < 25 * s) p.vx = 0;
    }
    // 落地静止后收尾，或超时兜底收尾（防移动端帧率抖动/屏幕变化导致永久卡在落地翻滚）
    if ((t - p.t0 > TUMBLE_HOLD && p.y >= floor - 1 && p.vy === 0 && !canFallThrough)
      || (t - p.t0 > TUMBLE_HOLD + 2.5)) {
      finishThrow();
      return;
    }
  } else if (t - (p.startedAt || p.t0 || t) > 5.0) {
    // 抛飞超时兜底：防止任何边界异常导致永久卡在抛起状态
    finishThrow();
    return;
  }
}

export function finishThrow() {
  if (bridge.isAndroid()) {
    // 台球滑动停下：就停在当前位置，不落回底边；恢复日常动作并收缩裁切
    S.phys = null;
    engine.phys = false;
    engine.squashK = 1;
    S.maskForce = true;
    engine.setAction(pickUserLoopAction(S.dragPrev), now(), { dwell: 2.5 });
    S.cfg.pet.x = S.x;
    S.cfg.pet.y = S.y;
    S.dirty = true;
    S.followPausedUntil = now() + 0.35;
    S.hoverInside = false;
    updateAndroidCropNow();
    return;
  }
  const lay = layoutNow();
  const estS = S.coordScale || 1;
  const mon = monitorAt(S.x + lay.W * estS * 0.5, S.y + seatAnchorY(lay, estS) - 1);
  const s = mon.scale || 1;
  S.coordScale = s;
  const floor = seatBottomY(
    { x: mon.work_x, y: mon.work_y, w: mon.work_w, h: mon.work_h },
    lay, s
  );
  S.y = floor;
  pushWindowRect(S.x, S.y, lay.W, lay.H);
  S.phys = null;
  engine.phys = false;
  engine.squashK = 1;
  S.maskForce = true; // 抛飞期间跳过掩膜回读（见 main.js），落定后立即补一次
  const prev = pickUserLoopAction(S.dragPrev);
  engine.setAction(prev, now(), { dwell: 2.5 });
  S.cfg.pet.x = S.x;
  S.cfg.pet.y = S.y;
  S.dirty = true;
  S.followPausedUntil = now() + 0.35;
  S.hoverInside = false;
}

