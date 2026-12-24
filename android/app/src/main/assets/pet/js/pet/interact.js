// 头部互动：戳 / 按压 / 摸头 / 连戳升级（桌面+移动共用指针路径，interact.2）
// 全场景规则：
// - 总开关/分项开关关闭时手势完全回退原有拖拽/圆环/长按行为（零开销：入口直接返回）
// - 提醒举牌/打字/听歌/拖拽抛飞/贴边偷看/圆环/隐藏/全屏自动隐藏/动作预览期间抑制，
//   不打断提醒；设置面板打开时只抑制悬停摸头（戳/按压仍可在悬浮窗上试，方便调台词）
// - 额外大壮（多窗口非主宠）不响应，避免重复触发
// - 台词：用户设定（含清空）> 角色包 interactLines > 全局默认，多句随机抽一句
// - 动作：用户在互动页选的覆盖 > 角色 bindings 槽位 > 默认动作
// - 换角色/换皮肤时怒气清零、台词随角色包切换；哭状态中再戳不叠加、摸头可安抚
import { bridge } from '../bridge.js';
import { engine, S, now, IS_MAIN } from './state.js';
import { moveWindow } from './seat.js';
import {
  INTERACT, createAngerState, angerPoke, angerRelieve,
  trackStats, classifyGesture, normalizeInteractConfig,
  pickInteractLine, interactAllowed,
} from '../shared/interact_logic.js';

const anger = createAngerState();
let lastCharId = '';
const pointOf = e => [
  Number.isFinite(e.screenX) ? e.screenX : e.clientX,
  Number.isFinite(e.screenY) ? e.screenY : e.clientY,
];
let gesture = null;       // 本次按下手势 {t0, head, nx, ny, points, pressed, petting, suppressDrag}
let hoverTrack = null;    // 桌面悬停摸头轨迹 {points, lastAt, lastPetAt}
let lastPetFxAt = 0;
let guideShownThisRun = false;

export function interactGesture() { return gesture; }
export function interactSuppressDrag() { return !!(gesture && gesture.suppressDrag); }
export function interactHeadPress() { return !!(gesture && gesture.head); }

/** 当前生效互动配置（每次读 S.cfg，面板改完保存即时生效不用重启）。 */
export function interactCfg() {
  return normalizeInteractConfig(S.cfg && S.cfg.pet && S.cfg.pet.interact);
}

function flags(hover = false) {
  return {
    isMain: IS_MAIN,
    ready: S.ready,
    hidden: S.hidden,
    autoHidden: S.autoHidden,
    remind: !!S.remind,
    show: !!S.show,
    peek: !!S.peek,
    phys: !!S.phys,
    ring: !!(S.ring || S.ringOpening),
    hoverPreview: !!S.hoverPreview,
    panelOpen: !!S.panelOpen,
    hover,
  };
}

function allowed(kind, hover = false) {
  // 打字/听歌进行中不抢动作（与 reactions 的优先级一致）
  if (S.typingActive || S.musicOn) return false;
  return interactAllowed(interactCfg(), kind, flags(hover));
}

function syncChar() {
  const id = (S.charSpec && S.charSpec.id) || '';
  if (id !== lastCharId) {
    lastCharId = id;
    anger.count = 0;
    anger.cryUntil = 0;
    anger.lastPokeAt = -Infinity;
  }
}

function bumpStat(key) {
  if (!S.cfg || !S.cfg.stat) return;
  S.cfg.stat[key] = (S.cfg.stat[key] || 0) + 1;
  S.dirty = true;
}

function say(cat, dur, nx, ny) {
  const cfg = interactCfg();
  if (!cfg.bubble) return;
  const text = pickInteractLine(cfg.lines, S.charSpec && S.charSpec.interactLines, cat);
  if (text) engine.sayBubble(text, dur, nx, ny);
}

function particles(kind, nx, ny, count) {
  if (!interactCfg().particles) return;
  engine.addParticles(kind, nx, ny, count);
}

function playSlot(slot, dwell) {
  const cfg = interactCfg();
  const override = cfg.actions[slot];
  const act = (override && engine.hasAction(override)) ? override : engine.resolveBinding(slot);
  if (act && engine.hasAction(act)) {
    S.shyActive = false;
    S.shyUntil = 0;
    engine.setAction(act, now(), { dwell });
  }
}

/** 首次触发互动时轻量引导一次（seenGuide 落盘后不再提示）。 */
function maybeGuide(nx, ny) {
  const cfg = interactCfg();
  if (cfg.seenGuide || guideShownThisRun || !cfg.bubble) return;
  guideShownThisRun = true;
  if (S.cfg && S.cfg.pet) {
    S.cfg.pet.interact = { ...cfg, seenGuide: 1 };
    S.dirty = true;
  }
  engine.sayBubble('戳我、摸我头、连戳试试？设置→互动可改台词', 3.2, nx, ny);
}

function doPokeHead(nx, ny) {
  syncChar();
  bumpStat('poke');
  const cfg = interactCfg();
  const t = now();
  if (t < anger.cryUntil) {
    // 哭状态中再戳：不叠加计数，只续哭一小段
    anger.cryUntil = Math.min(anger.cryUntil + 0.8, t + INTERACT.cryHoldDur);
    say('cry', 1.6, nx, ny);
    particles('tear', nx, ny, 6);
    return;
  }
  const angerCfg = cfg.escalate
    ? { ...INTERACT, angerWarnAt: cfg.warnAt, angerCryAt: cfg.cryAt }
    : { ...INTERACT, angerWarnAt: Infinity, angerCryAt: Infinity };
  const level = angerPoke(anger, t, angerCfg);
  if (level === 2) {
    bumpStat('cry');
    playSlot('cry', INTERACT.cryHoldDur);
    say('cry', 2.6, nx, ny);
    particles('tear', nx, ny, 12);
  } else if (level === 1) {
    playSlot('angry', 2.2);
    say('angry', 1.8, nx, ny);
  } else {
    playSlot('poke', 1.6);
    say('poke', 1.5, nx, ny);
    maybeGuide(nx, ny);
  }
}

function doPressHead(nx, ny) {
  syncChar();
  bumpStat('press');
  playSlot('press', 1.8);
  say('press', 1.8, nx, ny);
}

function doPetHead(nx, ny) {
  syncChar();
  bumpStat('pet');
  angerRelieve(anger);
  if (now() < anger.cryUntil) anger.cryUntil = 0; // 摸头安抚，提前结束哭
  playSlot('pet', 2.6);
  say('pet', 1.6, nx, ny);
  const t = now();
  if (t - lastPetFxAt >= 0.45) {
    lastPetFxAt = t;
    particles('heart', nx, ny, 9);
  }
}

function doPokeBody(nx, ny) {
  bumpStat('poke');
  say('body', 1.1, nx, ny);
  engine.tryBlink(now(), 0.4);
}

/** 按下时记录手势（physics.onPointerDown 在真正进入拖拽状态后调用）。 */
export function interactPointerDown(e) {
  gesture = null;
  const cfg = interactCfg();
  if (!cfg.enabled || !e || !Number.isFinite(e.clientX)) return;
  if (!allowed('poke') && !allowed('press') && !allowed('pet')) return;
  const hit = engine.headHitAtClient(e.clientX, e.clientY, now());
  gesture = {
    t0: now(),
    head: hit.head === true,
    headKnown: hit.head !== null,
    nx: hit.nx, ny: hit.ny,
    points: [pointOf(e)],
    pressed: false,
    petting: false,
    suppressDrag: false,
  };
}

/** 移动时跟踪轨迹；识别摸头后取消拖拽、恢复窗口位置并触发反馈。 */
export function interactPointerMove(e) {
  if (!gesture || !e || !Number.isFinite(e.clientX)) return;
  const pt = pointOf(e);
  const last = gesture.points[gesture.points.length - 1];
  if (Math.hypot(pt[0] - last[0], pt[1] - last[1]) < 3) return;
  gesture.points.push(pt);
  if (gesture.points.length > 80) gesture.points.shift();
  if (!gesture.head || gesture.pressed) return;
  if (!allowed('pet')) return;
  const stats = trackStats(gesture.points);
  if (classifyGesture({ dur: now() - gesture.t0, ...stats }) !== 'pet') return;
  if (!gesture.petting) {
    gesture.petting = true;
    gesture.suppressDrag = true;
    // 摸头小幅往复不能把窗口拖走：已激活的拖拽取消并回到按下前位置
    const grab = S.dragGrab;
    if (grab && grab.moved) {
      grab.moved = false;
      engine.dragging = false;
      engine.resetDragPendulum();
      if (Number.isFinite(grab.startX) && Number.isFinite(grab.startY)) {
        moveWindow(grab.startX, grab.startY);
      }
    }
    doPetHead(gesture.nx, gesture.ny);
  } else {
    // 持续抚摸：节流补爱心
    const t = now();
    if (t - lastPetFxAt >= 0.6) {
      lastPetFxAt = t;
      particles('heart', gesture.nx, gesture.ny, 6);
      engine.dwellUntil = Math.max(engine.dwellUntil, t + 1.2);
    }
  }
}

/** 松手时判定戳（physics.onPointerUp 在 wasMoved=false 时调用，返回是否已处理）。 */
export function interactPointerUp(e) {
  const g = gesture;
  gesture = null;
  if (!g) return false;
  if (g.pressed) {
    engine.dwellUntil = Math.max(engine.dwellUntil, now() + 1.2);
    return true;
  }
  if (g.petting) return true;
  if (!allowed(g.head ? 'poke' : 'body')) return false;
  const points = (e && Number.isFinite(e.clientX))
    ? [...g.points, pointOf(e)] : g.points;
  const stats = trackStats(points);
  const kind = classifyGesture({ dur: now() - g.t0, ...stats }, {
    ...INTERACT, pressDur: interactCfg().pressDur,
  });
  if (kind !== 'poke') return false;
  if (g.head) doPokeHead(g.nx, g.ny);
  else doPokeBody(g.nx, g.ny);
  return true;
}

export function interactCancel() { gesture = null; }

/** tick 中调用：按压头部到时触发（时长可调，只触发一次）。 */
export function updateInteract(t = now()) {
  if (!gesture || !gesture.head || gesture.pressed || gesture.petting) return;
  if (!allowed('press')) return;
  if (S.dragGrab && S.dragGrab.moved) return;
  const stats = trackStats(gesture.points);
  if (t - gesture.t0 >= interactCfg().pressDur && stats.maxDist <= INTERACT.pressMaxDist) {
    gesture.pressed = true;
    gesture.suppressDrag = true;
    doPressHead(gesture.nx, gesture.ny);
  }
}

/** 桌面悬停摸头：未按下时光标在头部往复移动也算抚摸（节流 + 轨迹过期清理）。 */
export function interactHoverMove(e) {
  if (!bridge.isDesktop() || S.dragging || !allowed('pet', true)) { hoverTrack = null; return; }
  if (e && e.target && e.target.closest && e.target.closest('#panel-root')) { hoverTrack = null; return; }
  if (!e || !Number.isFinite(e.clientX)) return;
  const t = now();
  const hit = engine.headHitAtClient(e.clientX, e.clientY, t);
  if (hit.head !== true) { hoverTrack = null; return; }
  if (!hoverTrack || t - hoverTrack.lastAt > 0.6) {
    hoverTrack = { points: [pointOf(e)], lastAt: t, nx: hit.nx, ny: hit.ny };
    return;
  }
  hoverTrack.lastAt = t;
  hoverTrack.nx = hit.nx;
  hoverTrack.ny = hit.ny;
  const pt = pointOf(e);
  const last = hoverTrack.points[hoverTrack.points.length - 1];
  if (Math.hypot(pt[0] - last[0], pt[1] - last[1]) < 3) return;
  hoverTrack.points.push(pt);
  if (hoverTrack.points.length > 60) hoverTrack.points.shift();
  const stats = trackStats(hoverTrack.points);
  if (classifyGesture({ dur: 0.9, ...stats }) === 'pet') {
    doPetHead(hoverTrack.nx, hoverTrack.ny);
    hoverTrack.points = [pointOf(e)];
  }
}
