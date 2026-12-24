// 桌宠窗口定位、任务栏/窗口吸附落座、多实例状态上报与隐藏控制
import { bridge } from '../bridge.js';
import { SCALE_MIN, SCALE_MAX } from '../config.js';
import { canvas, engine, INST, IS_MAIN, HOVER_DELAY, SHY_HOLD, SLIDE_DUR, S, now, clamp, pushWindowRect } from './state.js';
import { monitorAt, headLine, seatAnchorY, seatBottomY, clampToVisibleMonitors } from './geometry.js';
import { isLoopAction, refreshLayoutNow, stopLayoutPoll, wakeTick } from './main.js';

export function setHidden(hidden) {
  S.hidden = hidden;
  if (hidden) stopLayoutPoll();
  else { wakeTick(); refreshLayoutNow(); }
  if (IS_MAIN) {
    bridge.setPetsHidden(hidden);
    // 同步额外大壮的 hidden 状态（它们只记状态、不再各自 show/hide 竞态）
    bridge.emit('panel-cmd', { cmd: 'hidden-sync', hidden: !!hidden }).catch(() => {});
  } else bridge.showPet(!hidden);
}

// 额外大壮状态上报（M5）：主窗口汇总写入 cfg.inst 落盘，
// 额外窗口自己不写配置（防互相覆盖的原有防护保留）
export function reportInstState() {
  if (IS_MAIN || !S.cfg) return;
  const home = (S.peek && S.peekHome) ? S.peekHome : null;
  bridge.emit('panel-cmd', {
    cmd: 'inst-state',
    inst: INST,
    variant: engine.variantId,
    action: isLoopAction(engine.act) ? engine.act
      : ((S.instSaved && S.instSaved.action) || engine.act),
    scale: Math.round(engine.scale * 1000) / 1000,
    x: home ? home.x : S.x,
    y: home ? home.y : S.y
  }).catch(() => {});
}

export function recordInstState(p) {
  const n = Number(p && p.inst);
  if (!Number.isInteger(n) || n < 2 || n > 6) return;
  if (!S.cfg.inst) S.cfg.inst = {};
  const next = {
    variant: typeof p.variant === 'string' ? p.variant : '',
    action: typeof p.action === 'string' ? p.action : '',
    scale: Number.isFinite(p.scale) ? clamp(p.scale, SCALE_MIN, SCALE_MAX) : undefined,
    x: Number.isFinite(p.x) ? Math.round(p.x) : undefined,
    y: Number.isFinite(p.y) ? Math.round(p.y) : undefined
  };
  const prev = S.cfg.inst[n] || {};
  if (prev.variant !== next.variant || prev.action !== next.action
    || prev.scale !== next.scale || prev.x !== next.x || prev.y !== next.y) {
    S.cfg.inst[n] = next;
    S.dirty = true;
  }
}

export function dockPetForPanel(on) {
  if (!on) {
    document.body.classList.remove('panel-open');
    canvas.style.transform = '';
    return;
  }
  document.body.classList.add('panel-open');
  const lay = engine.layout();
  const vw = window.innerWidth || 360, vh = window.innerHeight || 640;
  const k = Math.min(1, (vw * 0.42) / Math.max(1, lay.W),
    (vh * 0.38) / Math.max(1, lay.H));
  canvas.style.transform = `scale(${k.toFixed(4)})`;
}

// ---------- 窗口位置 ----------
export function layoutNow() { return engine.layout(); }

export function moveWindow(x, y) {
  const lay = layoutNow();
  x = Math.round(x);
  y = Math.round(y);
  // 中央硬钳制（interact.7）：所有移窗路径（拖拽轮询/滑行/吸附落座/碰撞/
  // 松手收尾）统一在此钳回工作区，不再靠各调用点自觉——上一轮钳制挂在
  // 拖拽落点计算上，磁吸命中时被跳过、松手后贴边偷看又把人挪到任务栏
  // 下方，实机仍能拉下去。贴边偷看（peek）是唯一故意半藏的例外；
  // 圆环展开期窗口已扩窗，钳制会把圆心拽偏，也例外。
  if (bridge.isDesktop() && S.ready && !S.peek && !S.ring && !S.ringOpening) {
    [x, y] = clampToVisibleMonitors(x, y, lay);
  }
  if (x === S.x && y === S.y) return;
  S.x = x;
  S.y = y;
  pushWindowRect(x, y, lay.W, lay.H);
}

export function glideTo(tx, ty) {
  tx = Math.round(tx);
  ty = Math.round(ty);
  if (Math.abs(tx - S.x) < 2 && Math.abs(ty - S.y) < 2) {
    S.slide = null;
    moveWindow(tx, ty);
    return;
  }
  S.slide = { x0: S.x, y0: S.y, x1: tx, y1: ty, t0: now(), dur: SLIDE_DUR };
}

export function onSeat(rect) {
  if (!rect) return;
  // 吸附目标关闭/最小化掉落任务栏后，不自动跳到新前台窗口；
  // 等前台再变化（用户主动切窗口）或拖拽吸附后才恢复跟随
  if (S.dropHoldId && !rect.is_taskbar && rect.id === S.dropHoldId) return;
  if (rect.gone) S.dropHoldId = rect.next_id || -1;
  else if (!rect.is_taskbar) S.dropHoldId = 0;
  // attached 只在 applySeat 真正落座后写：这里提前写会让「是否正坐在该窗口上」
  // 的跟随判定恒为真，人被拖走后窗口一动又把人拽回去
  S.seat = rect;
  S.seatDirty = true;
  applySeat();
}

// 吸附执行：被拖拽 / 抛飞 / 滑动 / 提醒 / 面板挡住时保留目标（seatDirty），
// 状态一解除立刻补上；以前是直接丢弃，于是"拖完再选窗口桌宠不回来"
export function applySeat() {
  const rect = S.seat;
  if (!S.seatDirty || !rect || !S.ready || !S.cfg) return;
  if (S.reloading || S.dragging || S.phys || S.remind || S.panelOpen || S.slide) return; // 重载或滑行中保留dirty，落定后主循环补
  if (!S.cfg.pet.follow) { S.seatDirty = false; return; } // 关着吸附就别攒着，免得日后打开时按过期位置跳
  if (S.peek) return; // 贴边偷看中不被吸附拉走；退出偷看后保留的dirty再补上
  if (now() < S.followPausedUntil) return;

  // 手动拖拽吸附落座后，不被「落座那一刻的前台窗口」移动/缩放或点桌面抢走：
  // 只有用户主动切到另一个前台窗口（新 id）才恢复跟随；吸附的窗口本身成为
  // 前台时跟随它移动；它关闭/最小化（gone）则正常掉落任务栏。
  const hold = S.snapHold;
  if (hold && !rect.gone) {
    if (rect.is_taskbar) {
      if (hold.kind === 'window') { S.seatDirty = false; return; }
    } else if (rect.id && rect.id === hold.id) {
      hold.fgId = rect.id;
    } else if (rect.id && rect.id === hold.fgId) {
      S.seatDirty = false; return;
    } else {
      S.snapHold = null; // 切到了新前台窗口，恢复跟随
    }
  } else if (hold && rect.gone) {
    S.snapHold = null;
  }
  S.seatDirty = false;

  const lay = layoutNow();
  const work = rect.work || null;
  // 显示器按工作区中心选，与原生给的 work（前台窗口所在屏）对齐缩放；
  // 按窗口矩形中心选时，跨屏窗口会拿到另一块屏的缩放。
  const mon = work
    ? monitorAt(work.x + work.w * 0.5, work.y + work.h * 0.5)
    : monitorAt(rect.x, rect.y, rect.w, rect.h);
  const s = mon.scale || 1;
  const wk = work || { x: mon.work_x, y: mon.work_y, w: mon.work_w, h: mon.work_h };
  const s0 = S.coordScale || 1;
  const padL0 = lay.padL || 0;
  const baseW0 = lay.baseW || lay.W;
  const petMon = monitorAt(S.x + (padL0 + baseW0 * 0.5) * s0, S.y + seatAnchorY(lay, s0));
  const cross = petMon.x !== mon.x || petMon.y !== mon.y;
  S.coordScale = s;
  const padL = Math.round(padL0 * s);
  const baseW = Math.round(baseW0 * s);
  const anchorY = Math.round(seatAnchorY(lay, s));
  const headTopY = Math.round(headLine(lay, s));
  const bottom = seatBottomY(wk, lay, s);

  let tx = S.x;
  let ty = bottom;
  let seatedWindow = false;
  if (!rect.is_taskbar) {
    const y0 = Math.round(rect.y - anchorY);
    if (y0 + headTopY >= Math.round(wk.y) - Math.round(8 * s)) {
      // 同一窗口移动时按位移跟随（保持相对位置），旧实现只把 x 夹回窗口范围，
      // 窗口横向拖动时桌宠原地不动，直到被窗口边推着走
      const applied = S.seatApplied;
      const seatedHere = (S.attached && S.attached.kind === 'window' && S.attached.id === rect.id)
        || (S.snapHold && S.snapHold.id === rect.id);
      if (applied && applied.id === rect.id && seatedHere) tx = S.x + (rect.x - applied.x);
      const pad = Math.round(8 * s);
      const xmin = rect.x + pad - padL;
      const xmax = rect.x + rect.w - baseW - pad - padL;
      tx = xmax < xmin ? rect.x + Math.round((rect.w - baseW) / 2) - padL : clamp(tx, xmin, xmax);
      ty = Math.min(y0, bottom);
      seatedWindow = ty < bottom - 1;
    }
  }
  // 水平方向始终按人物本体边界限制在工作区内（忽略常驻旋转透明留白）
  const wkMin = wk.x - padL;
  const wkMax = Math.max(wkMin, wk.x + wk.w - baseW - padL);
  tx = clamp(tx, wkMin, wkMax);
  S.seatApplied = { id: rect.is_taskbar ? 0 : (rect.id || 0), x: rect.x };
  const wasOnWindow = !!(S.attached && S.attached.kind === 'window');
  const wasOnTaskbar = !wasOnWindow;
  const skipFall = !!S.skipNextSeatFall;
  S.skipNextSeatFall = false;
  // 头顶放不下而落回任务栏时不能记成「坐在窗口上」，否则后续跟随位移判定全错
  S.attached = seatedWindow ? { kind: 'window', id: rect.id || 0 } : { kind: 'taskbar' };

  // 仅当桌宠原本确实坐在普通窗口上（wasOnWindow）且窗口关闭/最大化导致落回任务栏时，
  // 才走自由落体 + 落地翻滚；在任务栏上、刚启动（S.attached 为空）或刚切换角色/皮肤时，
  // 绝不触发自由落体与落地翻滚动画。
  const flyAct = engine.resolveBinding('throwFly');
  if (!cross && wasOnWindow && !wasOnTaskbar && !skipFall && now() >= (S.noFallUntil || 0) && ty - S.y > 24 * s && Math.abs(ty - bottom) < 2 && flyAct && engine.hasAction(flyAct)) {
    S.slide = null;
    S.x = Math.round(tx);
    S.phys = {
      phase: 'fly', x: S.x, y: S.y, vx: 0, vy: 0,
      last: now(), t0: now(), touch: now()
    };
    engine.phys = true;
    engine.setAction(flyAct, now(), { dwell: 1e9 });
    return;
  }

  // 跨屏跟随或刚切换角色：直接落位，不播自由落体与多余滑行
  if (cross || skipFall) {
    S.slide = null;
    moveWindow(Math.round(tx), Math.round(ty));
  } else {
    glideTo(tx, ty);
  }
}

export function onHover(p) {
  const inside = !!p.inside;
  if (inside === S.hoverInside) return;
  S.hoverInside = inside;
  if (!inside) {
    S.hoverT0 = 0;
    const hoverAct = engine.resolveBinding('hover');
    if (S.shyActive && hoverAct && engine.act === hoverAct) S.shyUntil = now() + SHY_HOLD - HOVER_DELAY;
    return;
  }
  S.hoverT0 = now();
}

