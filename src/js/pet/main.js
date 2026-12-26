// 桌宠主生命周期装配器（启动、配置应用、事件总线、面板命令与主渲染循环）
import { bridge } from '../bridge.js';
import { loadConfig, serializeConfig, getActiveCharState, setActiveCharState, todayStr, DEFAULT_SKIN, SCALE_MIN, SCALE_MAX, SIZE_MIN, SIZE_MAX, DEFAULT_SIZE, effectiveScaleBoundsForMetrics, resolveCharEffectiveMetrics } from '../config.js';
import { BUILTIN_DAZHUANG, isTriggerAction } from '../character.js';
import { canvas, engine, registry, INST, LABEL, IS_MAIN, CLIP_EXPIRE, MUSIC_START, MUSIC_STOP, NOTE_GAP, AUDIO_LOST, S, wall, now, clamp, enqueuePanelCmd, pushWindowRect, log , CLAMP_FRAC, HOLD_DUR, HOLD_RING_LEN, RING_DELAY, sleep, isRectBusy } from './state.js';
import { fallbackMonitor, updateLayoutMeta, monitorAt, currentScale, hasMonitorOverlap, headLine, footLine, petReachable, defaultSeat, mySlot, recallPet, seatBottomY, applyResizeKeepAnchor, rollDailyStatsIfNeeded, clampToVisibleMonitors } from './geometry.js';
import { setHidden, reportInstState, recordInstState, dockPetForPanel, layoutNow, moveWindow, onSeat, applySeat, onHover } from './seat.js';
import { openRing, closeRing, updateRingCursor, syncDragSpinPad, finishRingDrag } from './ring.js';
import { exitPeek, maybeSnapEdge, updatePeek, onFolderNew, onSummon, updateCollide, onPointerDown, onPointerMove, pollDragCursor, onPointerUp, onPointerCancel, abortDrag, cancelHold, watchViewport, updatePhysics } from './physics.js';
import { onKey, onVolume, onAudio, stopMusic, onClip, endRemind, updateThrowMirror, throwGuardActive, updateRemind } from './reactions.js';
import { updateInteract, interactHeadPress, interactHoverMove, interactCancel, interactResetForReload, interactCfg } from './interact.js';
import { applyReminderOps } from '../shared/save_merge.js';
import { pickDistinct } from '../shared/inst_dedup.js';
import { applyInstCollidePatch } from '../shared/inst_collide.js';
import { remindStartGate, pickDueReminder } from '../shared/remind_logic.js';
import { perfModeOn, perfBusy, perfTickDelayMs, perfRenderInterval, perfPollInterval } from '../shared/perf_mode.js';
import { devOverlayOn, devOverlayRects, drawDevOverlay } from '../shared/dev_overlay.js';
import { CROP_MARGIN, visibleBoxRect, unionBoxes } from '../shared/android_crop.js';

// 只有桌面端常驻旋转留白；移动端每帧扩窗会让悬浮窗在拖拽中抖动、偏离手指
engine._onDragSpinPadSync = () => { if (bridge.isDesktop()) syncDragSpinPad(true); };
// 桌面端常驻拖拽旋转留白：抓起/松手不再动态扩缩 Win32 窗口和偏移画布原点，
// 从根源消除 DWM 与 WebView2 异步合成导致的左上移位消失、松手右下瞬移裁切
if (bridge.isDesktop()) engine.alwaysSpinPad = true;

// ---------- 安卓透明区域穿透：静态裁切窗口到全部动作帧可见像素并集包围盒 ----------
// 与 v2.3.0-5 一致：只在换缩放/换皮肤/换角色（帧表重建）时变窗口矩形，
// 换动作/换帧/拖拽/抛飞全程窗口尺寸与位置不动；否则每次改裁切都要 resize/move 悬浮窗，
// 原生重排与 WebView 重绘不同步，人物会剧烈抖动（interact.39 按当前动作绿框裁切即根因）。
// 窗口保持可触摸：Android 12+ 会限制"可穿透点击"悬浮窗的不透明度（≤0.8），
// 设 FLAG_NOT_TOUCHABLE 会被系统压成半透明、人物透字；透明区穿透交给 TouchableRegion。
// 异常回退整窗一轮，下一轮自动重试，绝不闪退。
// currentVisibleBox 仅用于开发者模式绿框（当前动作可见范围可视化），不参与裁切。
function currentVisibleBox() {
  let box = engine.actionContentBox ? engine.actionContentBox() : null;
  if (!engine.actionContentBox) return box;
  if (engine.blend && engine.prevAct) {
    box = unionBoxes(box, engine.actionContentBox(engine.prevAct));
  }
  if (bridge.isAndroid() && (S.dragging || S.phys)) {
    for (const slot of ['drag', 'throwFly', 'throwLand']) {
      const act = engine.resolveBinding ? engine.resolveBinding(slot) : null;
      if (act) box = unionBoxes(box, engine.actionContentBox(act));
    }
  }
  return box;
}
// 角色/缩放变化后立即重算裁切；动作切换/拖拽时调用为幂等空操作（结果不变）。
export function updateAndroidCropNow() {
  if (!bridge.isAndroid() || !S.ready || S.hidden) return;
  S.cropAt = now();
  applyCrop(computeAndroidCrop());
}
function computeAndroidCrop() {
  try {
    if (!bridge.isAndroid() || !S.ready || S.hidden || S.ring || S.ringOpening || S.peek) return null;
    const lay = layoutNow();
    if (lay.padL || lay.padR || lay.padT || lay.padB) return null;
    // 静态并集盒：所有动作帧可见像素并集，动作切换/帧切换/拖拽/抛飞都不改窗口矩形，
    // 窗口保持可触摸（不透明），透明区穿透由原生 TouchableRegion 按命中掩膜像素级负责。
    const box = engine.unionContentBox ? engine.unionContentBox() : null;
    const v = visibleBoxRect(lay, box);
    if (!v) return null;
    const x = Math.max(0, Math.floor(v.x) - CROP_MARGIN);
    const x2 = Math.min(lay.W, Math.ceil(v.x + v.w) + CROP_MARGIN);
    const y = 0; // 顶部留出画布内气泡/音符/举牌空间，特效出现时不扩窗
    const y2 = Math.min(lay.H, Math.ceil(v.y + v.h) + CROP_MARGIN);
    if (x2 - x < 1 || y2 - y < 1) return null;
    return { x, y, w: x2 - x, h: y2 - y };
  } catch (e) {
    return null;
  }
}

function applyCrop(next) {
  const prev = S.crop;
  if (prev === next) return false;
  if (prev && next && prev.x === next.x && prev.y === next.y && prev.w === next.w && prev.h === next.h) return false;
  S.crop = next;
  const lay = layoutNow();
  if (next) bridge.setCropRect(next.x, next.y, next.w, next.h);
  else bridge.setCropRect(0, 0, lay.W, lay.H);
  pushWindowRect(S.x, S.y, lay.W, lay.H);
  return true;
}

export async function boot() {
  log('boot: start');
  const info = await bridge.init();
  log('boot: env ' + JSON.stringify(info && { version: info.version, platform: info.platform }));
  await registry.refresh();
  const text = info && info.config !== undefined ? info.config : await bridge.loadConfig();
  // 先读出 character 定 charSpec，再按该角色动作表过滤 loop/order；
  // 旧顺序 charSpec 还是默认大壮，自定义角色动作先被大壮表过滤掉（M9）
  const probe = loadConfig(text, []);
  S.charSpec = registry.get(probe.pet.character || 'dazhuang');
  S.cfg = loadConfig(text, S.charSpec.actions.map(a => a.id));
  S.cfg.pet.character = S.charSpec.id;
  const initCs = getActiveCharState(S.cfg, S.charSpec);
  S.cfg.pet.size = initCs.size;
  S.cfg.pet.scale = initCs.scale;
  S.cfg.pet.hip = initCs.hip;
  S.cfg.pet.skin = initCs.variant;
  S.cfg.pet.sock_black = initCs.sock_black;
  S.cfg.pet.loop = initCs.loop.slice();
  S.cfg.pet.action_order = initCs.action_order.slice();
  S.cfg.pet.action = initCs.action;
  rollDailyStatsIfNeeded();
  if (bridge.isAndroid()) {
    engine.headroomFlat = true;
    const sw = (window.screen && window.screen.width) || 360;
    const sh = (window.screen && window.screen.height) || 640;
    const cw = S.charSpec.canvas.width || engine.CW;
    const ch = S.charSpec.canvas.height || engine.CH;
    const bounds = effectiveScaleBoundsForMetrics(resolveCharEffectiveMetrics(S.charSpec));
    engine.minScale = bounds.minSc;
    engine._androidMaxScale = Math.max(bounds.minSc, Math.min((sw * 0.92) / cw, (sh * 0.86) / ch));
    engine.maxScale = Math.max(bounds.minSc, Math.min(engine._androidMaxScale, bounds.maxSc));
    if (S.cfg.pet.scale > engine.maxScale) S.cfg.pet.scale = engine.maxScale;
  }
  // 额外的大壮：启动前先定好随机皮肤/大小/动作，再只解码一次，避免 boot 期间双次解码全套帧素材
  let instInitialAct = null;
  if (!IS_MAIN) {
    const saved = (S.cfg.inst || {})[INST] || {};
    const variants = (S.charSpec.variants && S.charSpec.variants.length)
      ? S.charSpec.variants : [{ id: initCs.variant }];
    const actionIds = S.charSpec.actions.map(a => a.id);
    const loop = initCs.loop.length ? initCs.loop : [initCs.action];
    // 去重：避开主宠当前皮肤/动作与 cfg.inst 里其他额外大壮的存档，池子不够才允许重复
    const takenVariants = new Set([initCs.variant]);
    const takenActions = new Set([initCs.action]);
    for (const [k, v] of Object.entries(S.cfg.inst || {})) {
      if (String(k) === String(INST) || !v) continue;
      if (v.variant) takenVariants.add(v.variant);
      if (v.action) takenActions.add(v.action);
    }
    const instSeed = Number(INST) || 2;
    const nextVariant = pickDistinct(variants.map(v => v.id), takenVariants,
      variants.some(v => v.id === saved.variant) ? saved.variant : '', instSeed);
    const loopPool = loop.filter(a => actionIds.includes(a));
    const nextAction = pickDistinct(loopPool.length ? loopPool : actionIds, takenActions,
      (saved.action && actionIds.includes(saved.action)) ? saved.action : '', instSeed + 1);
    const k = 0.9 + Math.random() * 0.2;
    const nextScale = Number.isFinite(saved.scale)
      ? clamp(saved.scale, Math.max(SCALE_MIN, engine.minScale || SCALE_MIN), Math.min(SCALE_MAX, engine.maxScale || SCALE_MAX)) : Math.round(initCs.scale * k * 1000) / 1000;
    S.cfg.pet.skin = nextVariant;
    S.cfg.pet.action = nextAction;
    S.cfg.pet.scale = nextScale;
    setActiveCharState(S.cfg, S.charSpec, { variant: nextVariant, action: nextAction, scale: nextScale });
    S.instSaved = { variant: nextVariant, action: nextAction, scale: nextScale };
    S.cfg.pet.follow = 0;
    S.cfg.pet.clip = 0;
    instInitialAct = nextAction;
  }
  await applyConfig(S.cfg, true);
  if (!IS_MAIN && instInitialAct && engine.hasAction(instInitialAct)) {
    engine.setAction(instInitialAct, now(), { dwell: 3 });
  }
  log('boot: config applied, scale=' + engine.scale);

  let lay = null;
  try { lay = await bridge.getLayout(); } catch (e) { lay = null; }
  updateLayoutMeta(lay);

  const layout = engine.layout();
  const hasSavedPos = S.cfg.pet.remember
    && Number.isFinite(S.cfg.pet.x)
    && Number.isFinite(S.cfg.pet.y)
    && !(S.cfg.pet.x === -1 && S.cfg.pet.y === -1);

  if (!IS_MAIN) {
    const saved = (S.cfg.inst || {})[INST] || {};
    const pm = S.monitors.find(m => m.primary) || S.monitors[0] || fallbackMonitor();
    S.coordScale = pm.scale || 1;
    if (Number.isFinite(saved.x) && Number.isFinite(saved.y)
      && hasMonitorOverlap(saved.x, saved.y, layout)) {
      S.x = Math.round(saved.x);
      S.y = Math.round(saved.y);
      S.coordScale = monitorAt(S.x, S.y, layout.W * S.coordScale, layout.H * S.coordScale).scale || S.coordScale;
    } else {
      const mw = layout.W * S.coordScale;
      S.x = Math.round(pm.work_x + Math.random() * Math.max(40, pm.work_w - mw - 80 * S.coordScale)
        + 40 * S.coordScale);
      S.y = seatBottomY({ x: pm.work_x, y: pm.work_y, w: pm.work_w, h: pm.work_h },
        layout, S.coordScale);
    }
  } else if (hasSavedPos && hasMonitorOverlap(S.cfg.pet.x, S.cfg.pet.y, layout)) {
    S.x = Math.round(S.cfg.pet.x);
    S.y = Math.round(S.cfg.pet.y);
    S.coordScale = monitorAt(S.x, S.y, layout.W * S.coordScale, layout.H * S.coordScale).scale || S.coordScale;
  } else {
    const pm = S.monitors.find(m => m.primary) || S.monitors[0] || fallbackMonitor();
    S.coordScale = pm.scale || 1;
    S.x = Math.round(pm.work_x + pm.work_w - layout.W * S.coordScale - 40 * S.coordScale);
    S.y = seatBottomY(
      { x: pm.work_x, y: pm.work_y, w: pm.work_w, h: pm.work_h },
      layout, S.coordScale
    );
  }

  // 启动恢复先钳回工作区：上次坐在任务栏上（锚点贴工作区底边）时，
  // 若任务栏高度/分辨率/DPI 变了或保存坐标已沉到任务栏下方，旧实现只查
  // 「还看不看得见」不钳制，重启后就一直陷在任务栏下面。钳制后锚点
  // 至多贴底边，坐姿不下沉；坐标同步回配置，下次保存即为修正值。
  {
    const [cx, cy] = clampToVisibleMonitors(S.x, S.y, layout);
    if (cx !== S.x || cy !== S.y) {
      log('boot: clamp into work area ' + S.x + ',' + S.y + ' -> ' + cx + ',' + cy);
      S.x = cx; S.y = cy;
      if (IS_MAIN) { S.cfg.pet.x = cx; S.cfg.pet.y = cy; S.dirty = true; }
    }
  }

  // 上次退出时停在看不见的地方（贴边偷看位置、换了分辨率、拔掉第二块屏…）：
  // 一律拉回默认座位，保证启动后一定能看见、一定能点到
  if (!petReachable(S.x, S.y, layout)) {
    const seat = defaultSeat(mySlot());
    S.coordScale = seat.scale;
    S.x = seat.x;
    S.y = seat.y;
    log('boot: reseat off-screen');
  }

  await pushWindowRect(S.x, S.y, layout.W, layout.H);
  log('boot: rect ' + S.x + ',' + S.y + ',' + layout.W + ',' + layout.H);
  log('boot: body W=' + Math.round(layout.W * S.coordScale) + ' H=' + Math.round(layout.H * S.coordScale)
    + ' s=' + S.coordScale + ' head=' + Math.round(headLine(layout, S.coordScale))
    + ' foot=' + Math.round(footLine(layout, S.coordScale))
    + ' reach=' + petReachable(S.x, S.y, layout, CLAMP_FRAC));
  // 贴边偷看开关已开：启动后直接贴到最近的屏幕边
  if (IS_MAIN && S.cfg.pet.snap_edge) {
    setTimeout(() => {
      if (S.ready && !S.dragging && !S.phys && !S.show && !S.peek) maybeSnapEdge(true);
    }, 700);
  }
  if (S.cfg.pet.action && isInUserLoop(S.cfg.pet.action)) {
    engine.act = S.cfg.pet.action;
    engine.prevAct = engine.act;
    engine.actT0 = now();
    // 恢复动作也要给停留时长，否则首 tick 立即自动切换（恢复成扔袜子永不发射）
    const range0 = engine.dwellRangeFor(engine.act).range;
    engine.dwellUntil = now() + Math.max(3.5, range0[0] + Math.random() * Math.max(0, range0[1] - range0[0]));
  } else {
    const firstAct = pickUserLoopAction();
    engine.act = firstAct;
    engine.prevAct = firstAct;
    engine.actT0 = now();
    engine.dwellUntil = now() + 4.5;
  }
  // 先绑事件/注册热键/启动 tick 再 show：旧顺序 show 在 bindEvents 前，
  // 窗口已可见但点不动、热键未注册（M9）
  S.holdRing = document.getElementById('hold-ring');
  bindEvents();
  watchViewport();
  if (IS_MAIN) {
    await bridge.registerHotkey(S.cfg.pet.hide_key).catch(() => false);
    if (S.cfg.pet.shot_enabled && S.cfg.pet.shot_key) {
      bridge.registerShotHotkey(S.cfg.pet.shot_key).catch(() => false);
    } else {
      bridge.registerShotHotkey('').catch(() => false);
    }
    // 启动时按配置补齐额外的大壮：旧实现只在面板下发 patch 时创建，
    // pet.ini 里 instances=2 重启后一只都不会多出来
    if (bridge.isDesktop() && S.cfg.pet.instances > 0) {
      bridge.setInstances(S.cfg.pet.instances).catch(() => 0);
    }
  }
  if (!S.attached) S.attached = { kind: 'taskbar' };
  S.ready = true;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || S.hidden) {
      stopLayoutPoll();
    } else {
      refreshLayoutNow();
    }
  });
  scheduleLayoutPoll();
  wakeTick();
  // 提醒独立看门狗：rAF 在窗口被全屏游戏遮挡/睡眠唤醒后可能停摆，
  // 只靠 tick 提醒会过期不触发。1 秒定时器直接驱动 updateRemind
  // （含举牌→投掷阶段推进），不依赖帧循环；仅主宠、开销可忽略。
  if (IS_MAIN && !S._remindTimer) {
    S._remindTimer = setInterval(() => { try { runRemind(now()); } catch (_) {} }, 1000);
  }
  await bridge.showPet(true);
  log('boot: shown');
  if (!IS_MAIN) reportInstState();
}

export function clearPhysicsState() {
  S.phys = null;
  engine.phys = false;
  engine.squashK = 1;
}

export function availableKeys() {
  const spec = S.charSpec || BUILTIN_DAZHUANG;
  return spec.actions.map(a => a.id);
}

export function isLoopAction(key) {
  const spec = S.charSpec || BUILTIN_DAZHUANG;
  const cs = S.cfg ? getActiveCharState(S.cfg, spec) : null;
  return (cs && cs.loop.includes(key)) || !isTriggerAction(spec, key);
}

export function isInUserLoop(key) {
  if (!key || !engine.hasAction(key)) return false;
  // 交互专属动作（抓起/抛飞/落地）不算自动轮换成员；投掷可参与轮换：
  // 拖拽结束回退、切角色保留当前动作等路径也不能把它们当日常动作恢复
  if (engine.isInteractionBound(key)) return false;
  // 超时投掷动作只有显式勾选轮换才算日常动作；未勾选时恢复/回退路径
  // 不得把它当日常动作保留（否则播到即发射，无提醒也扔袜子）
  if (engine.resolveBinding('remindThrow') === key) {
    return !!(engine.loopOrder && engine.loopOrder.includes(key));
  }
  if (engine.loopOrder && engine.loopOrder.length) return engine.loopOrder.includes(key);
  return isLoopAction(key);
}

export function pickUserLoopAction(preferred) {
  if (preferred && isInUserLoop(preferred)) return preferred;
  const next = engine.pickNext();
  if (next && engine.hasAction(next)) return next;
  return engine.resolveBinding('default') || 'glance';
}

function waitCompositorFrames(count = 1) {
  const n = Math.max(1, Number(count) || 1);
  const raf = typeof requestAnimationFrame === 'function'
    ? fn => requestAnimationFrame(fn)
    : fn => setTimeout(fn, 16);
  return new Promise(resolve => {
    let left = n;
    const step = () => {
      if (--left <= 0) resolve();
      else raf(step);
    };
    raf(step);
  });
}

function waitViewportMatch(targetCssW, targetCssH, sizeChanged, timeoutMs = 140) {
  if (typeof window === 'undefined' || !bridge.isDesktop()) return Promise.resolve();
  const raf = typeof requestAnimationFrame === 'function'
    ? fn => requestAnimationFrame(fn)
    : fn => setTimeout(fn, 16);
  const tw = Math.max(1, Math.round(targetCssW));
  const th = Math.max(1, Math.round(targetCssH));
  const matches = () => Math.abs((window.innerWidth || 0) - tw) <= 2
    && Math.abs((window.innerHeight || 0) - th) <= 2;
  if (!sizeChanged || matches()) {
    return new Promise(res => raf(() => res()));
  }
  return new Promise(resolve => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      window.removeEventListener('resize', onResize);
      clearTimeout(timer);
      raf(() => resolve());
    };
    const onResize = () => {
      if (matches()) finish();
    };
    window.addEventListener('resize', onResize);
    const timer = setTimeout(finish, timeoutMs);
  });
}

export async function applyConfig(cfg, initial) {
  const pet = cfg.pet;
  const charSpec = registry.get(pet.character || 'dazhuang');
  S.charSpec = charSpec;
  pet.character = charSpec.id;
  const cs = getActiveCharState(cfg, charSpec);
  pet.size = cs.size;
  pet.scale = cs.scale;
  pet.hip = cs.hip;
  pet.skin = cs.variant;
  pet.sock_black = cs.sock_black;
  pet.loop = cs.loop.slice();
  pet.action_order = cs.action_order.slice();
  pet.action = cs.action;

  const firstLoad = !S.cfg || initial;
  const oldLay = layoutNow();
  const oldScale = firstLoad ? (S.coordScale || 1) : currentScale();
  S.cfg = cfg;
  const needReload = !engine.actionFrames.size
    || engine.charId !== charSpec.id
    || engine.variantId !== cs.variant
    || engine.charRev !== (charSpec.rev || 0);

  engine.setLoop(cs.loop, cs.action_order, pet.seq, {
    dur: cs.action_dur,
    dwell: cs.action_dwell,
    weight: cs.action_weight,
    switchMin: Number.isFinite(Number(pet.switch_min)) ? Number(pet.switch_min) : 8,
    switchMax: Number.isFinite(Number(pet.switch_max)) ? Number(pet.switch_max) : 20,
    frameSpeed: Number.isFinite(Number(pet.frame_speed)) ? Number(pet.frame_speed) : 1.0,
    signPhrases: Array.isArray(pet.sign_phrases) ? pet.sign_phrases : [],
  });
  // 切换角色/皮肤时不提前把新角色的 hip/scale 套到旧角色画布上，避免异步加载期间瞬间放大/缩小/错位
  let deferredLocalResize = false;
  if (!needReload) {
    const useDefer = !firstLoad && bridge.isDesktop();
    const hipChanged = engine.setHip(cs.hip, { deferCanvas: useDefer });
    if (hipChanged && useDefer) deferredLocalResize = true;
    const curSize = engine.getDisplaySize();
    // 有明确 size 时以 size 为唯一权威真源，避免面板估算 scale 与引擎实测 scale 的微小误差触发多余二次 resize
    const needSizeResize = Number.isFinite(cs.size)
      ? (firstLoad || curSize !== cs.size)
      : (firstLoad || Math.abs(engine.scale - cs.scale) > 1e-4);
    if (needSizeResize) {
      if (Number.isFinite(cs.size)) {
        engine.setSize(cs.size, { deferCanvas: useDefer });
        pet.scale = Math.round(engine.scale * 1000) / 1000;
      } else {
        engine.setScale(cs.scale, { deferCanvas: useDefer });
      }
      if (useDefer) deferredLocalResize = true;
    }
  }

  const prevCharIdBeforeReload = engine.charId;
  if (needReload) {
    // 切换角色/皮肤瞬间立即阻断后台动作轮播、淡入淡出过渡、滑行、物理与待处理吸附，
    // 确保以当前落座锚点为基准一步直切，切换落定后再重新激活干净的动作循环间隔
    S.reloading = true;
    S.slide = null;
    S.seatDirty = false;
    S.skipNextSeatFall = true;
    S.hoverPreview = null;
    S.previewUntil = 0;
    interactResetForReload();
    engine.forceLoop = false;
    engine.blend = null;
    engine.dwellUntil = now() + 1e9;
    S.typingActive = false;
    S.typingUntil = 0;
    S.shyActive = false;
    S.shyUntil = 0;
    if (!firstLoad && S.phys) {
      S.phys = null;
      engine.phys = false;
      engine.squashK = 1;
    }
    S.maskForce = true;
    const prev = engine.act;
    const sameChar = !firstLoad && prevCharIdBeforeReload === charSpec.id;
    try {
      const applied = await engine.reloadCharacter(charSpec, cs.variant, {
        targetSize: cs.size,
        targetScale: cs.scale,
        targetHip: cs.hip,
        deferResize: !firstLoad,
        noBlend: !firstLoad
      });
      if (applied !== false) {
        pet.scale = Math.round(engine.scale * 1000) / 1000;
        setActiveCharState(cfg, charSpec, { size: cs.size, scale: pet.scale });
      }
      if (applied !== false) {
        clearFatal();
        const tSw = now();
        let nextAct;
        if (sameChar && engine.hasAction(prev) && isInUserLoop(prev)) {
          nextAct = prev;
        } else {
          nextAct = pickUserLoopAction();
        }
        engine.act = nextAct;
        engine.prevAct = nextAct;
        engine.actT0 = tSw;
        engine.blend = null;
        // 切换完成后按新动作的停留区间重新激活后台动作循环，避免刚切完立刻跳动作
        const swRange = engine.dwellRangeFor(nextAct).range;
        engine.dwellUntil = tSw + Math.max(3.5, swRange[0] + Math.random() * Math.max(0, swRange[1] - swRange[0]));
        // 切换角色/皮肤刚落定期间屏蔽自由落体翻滚
        S.noFallUntil = tSw + 3.0;
        engine.bubbles = [];
        if (!engine.resolveBinding('typing')) {
          S.typingActive = false;
          S.typingUntil = 0;
        }
        const rep = engine.loadReport;
        if (rep && (rep.missingActions.length || rep.missingFrames.length)) {
          log('asset missing: ' + JSON.stringify(rep));
          const missKey = `${charSpec.id}|${cs.variant}`;
          if (!S.missingWarned) S.missingWarned = new Set();
          if (!firstLoad && !S.missingWarned.has(missKey)) {
            S.missingWarned.add(missKey);
            engine.setOSD('info', '部分动作素材缺失，已跳过', 0, 2.5);
          }
        }
      }
    } catch (err) {
      log('reloadCharacter failed: ' + (err && (err.stack || err.message || err)));
      if (!firstLoad && engine.actionFrames.size > 0) {
        engine.setOSD('info', '热更新加载失败，已保留当前形象', 0, 2.5);
      } else if (charSpec.id !== 'dazhuang') {
        try {
          await engine.reloadCharacter(BUILTIN_DAZHUANG, DEFAULT_SKIN);
          clearFatal();
          S.charSpec = BUILTIN_DAZHUANG;
          pet.character = 'dazhuang';
          engine.setOSD('info', '自定义角色加载失败，已回退大壮', 0, 2.6);
        } catch (fbErr) {
          showFatal(fbErr);
        }
      } else {
        showFatal(err);
      }
    }
  }

  if (S.dragging && S.dragGrab && S.dragGrab.moved) {
    if (bridge.isDesktop()) syncDragSpinPad(true);
    const layAfter = layoutNow();
    if (S.dragFromPeek) {
      S.dragGrab.fx = clamp((Number.isFinite(S.dragGrab.fx) ? S.dragGrab.fx : 0.5), 0, 1);
      S.dragGrab.fy = clamp((Number.isFinite(S.dragGrab.fy) ? S.dragGrab.fy : 0.25), 0, 1);
    } else {
      S.dragGrab.fx = clamp((Number.isFinite(layAfter.grabX) ? layAfter.grabX : layAfter.W * 0.5) / Math.max(1, layAfter.W), 0, 1);
      S.dragGrab.fy = clamp((Number.isFinite(layAfter.grabY) ? layAfter.grabY : layAfter.H * 0.25) / Math.max(1, layAfter.H), 0, 1);
    }
  } else if (!firstLoad) {
    const newLay = layoutNow();
    const sizeChanged = Math.abs(newLay.W - oldLay.W) > 0.5 || Math.abs(newLay.H - oldLay.H) > 0.5;
    const anchorChanged = Math.abs((newLay.anchorX || 0) - (oldLay.anchorX || 0)) > 0.01
      || Math.abs(newLay.anchorY - oldLay.anchorY) > 0.01;
    const hidForResize = !!(
      (needReload || deferredLocalResize)
      && sizeChanged
      && bridge.isDesktop()
      && !S.hidden
      && !S.autoHidden
    );
    if (sizeChanged || anchorChanged) {
      if ((needReload || deferredLocalResize) && bridge.isDesktop()) {
        // 先让 WebView2 合成器冲刷出全透明空帧，再调用原生 SetWindowPos 改尺寸/位置，
        // 从根源杜绝 DWM 在窗口左上/右下跳变瞬间携带旧角色像素产生瞬移
        await waitCompositorFrames(2);
        if (hidForResize) {
          await bridge.showPet(false).catch(() => {});
        }
      }
      const rectP = applyResizeKeepAnchor(oldLay, oldScale);
      if ((needReload || deferredLocalResize) && rectP && typeof rectP.then === 'function') {
        await rectP.catch(() => {});
        // 等待 WebView2 视口与原生 SetWindowPos 同步落定再提交画布，杜绝 DWM 拉伸/缩小到左上角与放大裁切
        const dpr = engine.dpr || 1;
        const webDpr = engine._webDpr || dpr;
        const cssK = dpr / webDpr;
        await waitViewportMatch(newLay.W * cssK, newLay.H * cssK, sizeChanged);
      }
    }
    if (deferredLocalResize && !needReload && engine._reloadResizeDeferred) {
      engine.commitReloadCanvas();
      if (hidForResize) {
        await waitCompositorFrames(1);
        bridge.showPet(true).catch(() => {});
      }
    }
    if (needReload && engine._reloadResizeDeferred) {
      engine.commitReloadCanvas();
      if (hidForResize) {
        await waitCompositorFrames(1);
      }
    }
  }
  if (needReload) {
    S.seatDirty = false;
    S.skipNextSeatFall = true;
    S.noFallUntil = Math.max(S.noFallUntil || 0, now() + 3.0);
    if (!firstLoad && S.cfg && S.cfg.pet) {
      S.cfg.pet.x = S.x;
      S.cfg.pet.y = S.y;
    }
    if (engine._reloadResizeDeferred) engine.commitReloadCanvas();
    if (canvas && canvas.style && canvas.style.visibility === 'hidden') {
      canvas.style.visibility = '';
    }
    S.maskForce = true;
    S.lastMaskKey = '';
    if ((bridge.isDesktop() || bridge.isAndroid()) && !S.hidden && engine._stageRendered) {
      const m = engine.hitMask(144, 216);
      if (m && m.data && m.data.some(v => v)) {
        S.lastMask = new Uint8Array(m.data);
        S.lastMaskAct = engine.act;
        S.lastMaskScale = engine.scale;
        S.lastMaskKey = engine._stageMaskKey || '';
        S.maskForce = false;
        bridge.setHitMask(m.w, m.h, m.data);
      }
    }
    S.reloading = false;
  } else if (canvas && canvas.style && canvas.style.visibility === 'hidden') {
    canvas.style.visibility = '';
  }
  if (needReload && !firstLoad) {
    if (!Number.isFinite(S.x) || !Number.isFinite(S.y)
      || (!S.dragging && !S.peek && !S.phys && !petReachable(S.x, S.y, layoutNow(), 0.32))) {
      recallPet('reload-offscreen');
    }
    if (!S.hidden && !S.autoHidden && bridge.isDesktop()) {
      bridge.showPet(true).catch(() => {});
    }
  }

  engine.zzzEnabled = pet.zzz !== 0;
  if (IS_MAIN) {
    bridge.setTaskbarGuard(pet.taskbar_guard !== 0);
    // 贴边偷看只在 snap_edge 开关真正切换时强制进/出。旧实现每次
    // applyConfig（面板里勾选/取消任一动作都会走 apply）都 maybeSnapEdge(true)
    // 无条件强制偷看：大壮明明已磁吸坐在任务栏上（或用户点一下退出了偷看），
    // 勾一个动作就被底边偷看再往下挪一截（只露半个头），且 enterPeek 把
    // dwell 锁到 1e9、applySeat 又被 peek 挡住，动作不再切换，看着像卡死。
    // 开关没变时不重定位：拖拽松手（maybeSnapEdge(false)）与启动定时器
    // 已负责该贴边时贴边。
    const snapEdgeOn = !!pet.snap_edge;
    const snapEdgeChanged = S.snapEdgeApplied !== null
      && S.snapEdgeApplied !== snapEdgeOn;
    S.snapEdgeApplied = snapEdgeOn;
    if (snapEdgeChanged && !snapEdgeOn && S.peek) exitPeek(true);
    else if (snapEdgeChanged && snapEdgeOn && !S.peek && !S.dragging && !S.phys && !firstLoad) maybeSnapEdge(true);
  }

  // 改设置（大小/锚点/吸附等）后立即按边界钳制当前位置，不等重启/拖拽
  if (!firstLoad && S.ready && bridge.isDesktop() && !S.dragging && !S.phys
    && !S.peek && !S.show && !S.ring && !S.slide) {
    const [cx, cy] = clampToVisibleMonitors(S.x, S.y, layoutNow());
    if (cx !== S.x || cy !== S.y) {
      moveWindow(cx, cy);
      if (IS_MAIN) { S.cfg.pet.x = S.x; S.cfg.pet.y = S.y; S.dirty = true; }
    }
  }

  if (S.fullscreen && pet.pin_topmost && S.autoHidden) {
    S.autoHidden = false;
    setHidden(false);
  }
}

export function clearFatal() {
  document.querySelectorAll('.fatal').forEach(el => el.remove());
}

export function showFatal(err) {
  console.error(err);
  log('FATAL ' + (err && (err.stack || err.message || err)));
  bridge.showPet(true).catch(() => {});
  clearFatal();
  const div = document.createElement('div');
  div.className = 'fatal';
  div.textContent = '启动失败：' + (err && err.message ? err.message : err);
  document.body.appendChild(div);
}

export function bindEvents() {
  // WebView2 在部分窗口配置（无边框/不激活/透明）下只派发兼容的 Mouse Events，
  // 不派发 Pointer Events，桌宠就会「点不动、长按也没反应」。
  // 两套都绑，用拖拽状态去重：谁先真正进入拖拽谁生效，另一条路自动跳过。
  // 注意不能用时间戳去重 —— 实测会收到 button=-1 的 pointerdown，
  // 它在 onPointerDown 里被判成非左键直接返回，却把时间戳刷新了，兜底也被跳过。
  const ptrDown = e => { onPointerDown(e); };
  const mouseDown = e => { if (!S.dragging) onPointerDown(e); };
  const ptrMove = e => { onPointerMove(e); };
  const mouseMove = e => { if (S.dragging) onPointerMove(e); };
  const ptrUp = e => { onPointerUp(e); };
  const mouseUp = e => { if (S.dragging) onPointerUp(e); };
  canvas.addEventListener('pointerdown', ptrDown);
  // Mouse 事件兜底绑在 document 捕获阶段：实测 WebView2 只把 mousedown 送到文档，
  // 绑在 canvas 上收不到；捕获阶段先拿到，直接当 pointerdown 用
  document.addEventListener('mousedown', e => {
    if (e.button > 0 || S.dragging || now() - (S.clipHandledAt || 0) < 0.25) return;
    const t = e.target;
    if (t && t.closest && t.closest('#panel-root')) return;
    mouseDown(e);
  }, true);
  canvas.addEventListener('pointermove', ptrMove);
  document.addEventListener('mousemove', e => {
    if (S.dragging) mouseMove(e);
    else interactHoverMove(e); // 桌面悬停摸头
  }, true);
  canvas.addEventListener('pointerup', ptrUp);
  document.addEventListener('mouseup', e => {
    if (e.button > 0 || !S.dragging) return;
    const t = e.target;
    if (t && t.closest && t.closest('#panel-root')) return;
    mouseUp(e);
  }, true);
  canvas.addEventListener('pointercancel', () => onPointerCancel());
  window.addEventListener('pointerup', e => {
    if (S.dragging) onPointerUp(e);
  }, true);
  window.addEventListener('pointercancel', () => {
    if (S.dragging || S.ring) onPointerCancel();
  }, true);
  window.addEventListener('touchend', () => {
    if (S.dragging && !bridge.isDesktop()) onPointerUp();
  }, true);
  window.addEventListener('touchcancel', () => {
    if (S.dragging && !bridge.isDesktop()) onPointerCancel();
  }, true);
  window.__petNativeTouchEnd = () => {
    if (S.dragging) onPointerUp();
  };
  const onDragInterrupt = () => {
    if (!S.dragging || S.ring || S.ringOpening) return;
    if (bridge.isDesktop()) {
      const seq = S.dragSeq;
      // 桌面端调整窗口尺寸/抓点切换常触发 lostpointercapture 或 blur；
      // 物理左键仍按住时由全局光标轮询继续拖动，只有真正松手才收尾
      bridge.lbuttonDown().then(down => {
        if (S.dragging && S.dragSeq === seq && !S.ring && !S.ringOpening && !down) {
          abortDrag();
        }
      }).catch(() => {});
      return;
    }
    abortDrag();
  };
  canvas.addEventListener('lostpointercapture', onDragInterrupt);
  window.addEventListener('blur', onDragInterrupt);
  document.addEventListener('visibilitychange', () => { if (document.hidden) abortDrag(); });
  const openSettingsFromRightClick = () => {
    // 多只大壮：点任意一只右键都能出菜单（面板为全局设置）
    if (!S.cfg || !S.cfg.pet.right_click) return;
    const t = now();
    if (t - (S.lastRightOpenAt || 0) < 0.25) return;
    S.lastRightOpenAt = t;
    bridge.openPanel('look');
  };
  document.addEventListener('contextmenu', e => {
    const t = e.target;
    if (t && t.closest && t.closest('#panel-root')) return;
    e.preventDefault();
    openSettingsFromRightClick();
  }, true);
  document.addEventListener('mousedown', e => {
    if (e.button !== 2) return;
    const t = e.target;
    if (t && t.closest && t.closest('#panel-root')) return;
    S.rightDownAt = now();
  }, true);
  // 部分 WebView2 非激活状态下右键松开会吞掉 contextmenu，用 mouseup 兜底打开设置
  document.addEventListener('mouseup', e => {
    if (e.button !== 2) return;
    const t = e.target;
    if (t && t.closest && t.closest('#panel-root')) return;
    if (!S.cfg || !S.cfg.pet.right_click) return;
    if (now() - (S.rightDownAt || 0) > 1.5) return;
    S.rightDownAt = 0;
    setTimeout(() => {
      if (now() - (S.lastRightOpenAt || 0) > 0.25) openSettingsFromRightClick();
    }, 40);
  }, true);
  canvas.addEventListener('dblclick', e => {
    e.preventDefault();
    if (S.remind) endRemind(true);
  });
  canvas.addEventListener('wheel', e => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    const dir = e.deltaY > 0 ? -1 : 1;
    changeScale(dir);
  }, { passive: false });

  // 广播事件按窗口隔离（S10）：键盘/音量/听歌/剪贴板/吸附只主宠响应，
  // 额外大壮不再跟着一起打字/戴耳机/弹 OSD
  bridge.on('seat', p => { if (IS_MAIN) onSeat(p); });
  bridge.on('hover', p => {
    if (p && p.label && p.label !== LABEL) return;
    onHover(p || {});
  });
  bridge.on('key', p => { if (IS_MAIN) onKey(p); });
  bridge.on('volume', p => { if (IS_MAIN) onVolume(p); });
  bridge.on('audio', p => { if (IS_MAIN) onAudio(p); });
  bridge.on('clip', p => { if (IS_MAIN) onClip(p); });
  bridge.on('folder-new', p => { if (IS_MAIN) onFolderNew(p); });
  bridge.on('summon', p => { if (IS_MAIN) onSummon(p); });
  bridge.on('shot-hotkey', () => {
    if (IS_MAIN && S.cfg && S.cfg.pet && S.cfg.pet.shot_enabled) bridge.startShot();
  });
  bridge.on('window-sync', p => {
    if (!p) return;
    if (p.label && p.label !== LABEL) return;
    if (p.scale && !S.reloading && !S.dragging && !S.phys && !S.slide && !S.peek && !S.show && !S.ring) {
      S.coordScale = p.scale;
      engine.setWinScale(p.scale);
      S.maskForce = true;
    }
    if (!S.reloading && !S.dragging && !S.slide && !S.phys && !S.peek && !S.show && !S.ring
      && !isRectBusy()
      && Number.isFinite(p.x) && Number.isFinite(p.y)) {
      S.x = Math.round(p.x);
      S.y = Math.round(p.y);
    }
    bridge.getLayout().then(updateLayoutMeta).catch(() => {});
  });
  bridge.on('fullscreen', p => {
    if (!IS_MAIN) return; // 全屏隐藏由主宠统一决策并同步状态（S10）
    S.fullscreen = !!(p && p.on);
    const pinTop = !!(S.cfg && S.cfg.pet && S.cfg.pet.pin_topmost);
    if (S.fullscreen && !pinTop && !S.hidden && !S.panelOpen && !S.dragging) {
      S.autoHidden = true;
      setHidden(true);
    } else if (!S.fullscreen && S.autoHidden) {
      S.autoHidden = false;
      setHidden(false);
    } else if (S.fullscreen && pinTop && S.autoHidden) {
      S.autoHidden = false;
      setHidden(false);
    }
  });
  bridge.on('panel-open', () => {
    if (!IS_MAIN) return;
    S.panelOpen = true; // 桌面也要置位：悬停摸头抑制/全屏自动隐藏守卫靠它，跟随冻结由 followPausedUntil 单独控制
    S.followPausedUntil = now() + (bridge.isAndroid() ? 600 : 0.6); // 桌面不永久冻结窗口跟随；安卓停靠期间暂停
  });
  bridge.on('panel-close', () => {
    if (!IS_MAIN) return;
    S.panelOpen = false;
    S.followPausedUntil = 0;
    if (S.hoverPreview) {
      const hp = S.hoverPreview;
      S.hoverPreview = null;
      engine.forceLoop = false;
      if (!S.dragging && !S.phys && !S.remind && engine.hasAction(hp.restore)) {
        engine.setAction(hp.restore, now(), { dwell: hp.remain });
      }
    }
    // 面板打开期间若前台变成了面板自身或任务栏（is_taskbar=true），关闭面板时丢弃该过期 seat；
    // 若已收到具体桌面窗口（is_taskbar=false）的落座目标，则予以保留
    if (!S.seat || S.seat.is_taskbar) {
      S.seatDirty = false;
    }
    if (bridge.isAndroid()) {
      dockPetForPanel(false);
      const lay = layoutNow();
      pushWindowRect(S.x, S.y, lay.W, lay.H);
    }
  });
  // apply/reload/characters-changed 串行：连续勾选时多个 apply 并发会因
  // registry.refresh 时长不同乱序落盘，旧 patch 后完成会覆盖新勾选
  // （表现为动作无法启用/重开消失）；refresh 还会先重置 registry.map，
  // 并发时 get(自定义角色) 会回退到大壮、loop 被过滤
  bridge.on('panel-cmd', p => {
    if (p && (p.cmd === 'apply' || p.cmd === 'reload')) {
      enqueuePanelCmd(() => onPanelCmd(p));
    } else {
      onPanelCmd(p);
    }
  });
  bridge.on('characters-changed', p => {
    enqueuePanelCmd(async () => {
      await registry.refresh();
      if (S.cfg) {
        if (S.cfg.chars) {
          // 只删明确删除的角色：清单暂时解析失败/被占用时 registry 无此角色，
          // 旧逻辑直接删存档并落盘，包修好 loop/大小/皮肤也回不来
          const errIds = new Set((registry.errors || []).map(e => e && e.id));
          for (const cid of Object.keys(S.cfg.chars)) {
            if (cid !== 'dazhuang' && !registry.map.has(cid) && !errIds.has(cid)
              && p && p.deleted === cid) {
              delete S.cfg.chars[cid];
              S.dirty = true;
            }
          }
        }
        const prevCid = S.cfg.pet.character || 'dazhuang';
        if (p && p.deleted && p.deleted === prevCid) {
          S.cfg.pet.character = 'dazhuang';
          S.dirty = true;
          if (S.remind) endRemind(false);
        }
        await applyConfig(S.cfg, false);
      }
    });
  });
  // 热键只主宠响应：setPetsHidden 一次隐藏/显示全部，额外窗口靠
  // hidden-sync 同步状态，不再各自 showPet 与主窗口竞态（S10）
  bridge.on('hotkey', () => {
    if (!IS_MAIN) return;
    S.autoHidden = false;
    setHidden(!S.hidden);
  });
  bridge.on('tray-open-panel', () => {
    if (IS_MAIN) bridge.openPanel('look');
  });
  // 用户用 Alt+F4 / 任务栏关掉某只大壮时 Rust 只隐藏该窗口不销毁，
  // 只同步被关那只的 hidden 状态，不连带隐藏其他大壮（S10）
  bridge.on('pet-hidden', p => {
    if (p && p.label && p.label !== LABEL) return;
    S.autoHidden = false;
    S.hidden = true;
    stopLayoutPoll();
  });
  // 单实例第二进程/托盘叫回等外部 show：同步前端 hidden 状态，
  // 否则之后热键第一次按会反转（M1）。无 label 时按主宠处理并广播同步。
  bridge.on('pet-show', p => {
    if (p && p.label && p.label !== LABEL) return;
    S.autoHidden = false;
    if (IS_MAIN) setHidden(false);
    else { S.hidden = false; bridge.showPet(true).catch(() => {}); }
    refreshLayoutNow();
  });
}


// ---------- 多只大壮 peer 同步（动作/皮肤去重） ----------
const MY_INST = IS_MAIN ? 1 : (Number(INST) || 2);
function emitPeerState() {
  if (!bridge.isDesktop() || !S.cfg || (S.cfg.pet.instances || 0) <= 0) return;
  S._peerSent = `${engine.variantId}|${engine.act}`;
  bridge.emit('panel-cmd', {
    cmd: 'inst-peer', inst: MY_INST,
    variant: engine.variantId, action: engine.act,
  }).catch(() => {});
}
function peerTaken() {
  const variants = new Set();
  const actions = new Set();
  const t = now();
  for (const [k, v] of Object.entries(S.peerStates || {})) {
    if (Number(k) === MY_INST || !v || t - v.at > 15) continue;
    if (v.variant) variants.add(v.variant);
    if (v.action) actions.add(v.action);
  }
  return { variants, actions };
}
// 优先级：主宠(1) > 额外 2 > 3…；与更高优先级大壮撞皮肤/动作时由本只让开
function higherPriorityConflict() {
  const t = now();
  let variantHit = false;
  let actionHit = false;
  for (const [k, v] of Object.entries(S.peerStates || {})) {
    if (Number(k) >= MY_INST || !v || t - v.at > 15) continue;
    if (v.variant && v.variant === engine.variantId) variantHit = true;
    if (v.action && v.action === engine.act) actionHit = true;
  }
  return { variantHit, actionHit };
}
function updatePeerAvoidance() {
  const { actions } = peerTaken();
  engine.avoidActions = actions;
  if (IS_MAIN || !S.cfg) return;
  const t = now();
  if (t - (S._peerYieldAt || 0) < 8) return; // 让开冷却，防来回横跳
  const { variantHit, actionHit } = higherPriorityConflict();
  const busy = S.dragging || S.phys || S.slide || S.peek || S.show || S.ring || S.remind || S.reloading;
  if (busy) return;
  if (variantHit) {
    const variants = (S.charSpec.variants && S.charSpec.variants.length)
      ? S.charSpec.variants.map(v => v.id) : [];
    const { variants: taken } = peerTaken();
    const next = pickDistinct(variants, taken, '', MY_INST);
    if (next && next !== engine.variantId) {
      S._peerYieldAt = t;
      setActiveCharState(S.cfg, S.charSpec, { variant: next });
      S.cfg.pet.skin = next;
      if (S.instSaved) S.instSaved.variant = next;
      enqueuePanelCmd(() => applyConfig(S.cfg, false));
      reportInstState();
      emitPeerState();
      return;
    }
  }
  if (actionHit) {
    const next = engine.pickNext();
    if (next && next !== engine.act) {
      S._peerYieldAt = t;
      // 按序号错开 dwell，避免多只同时让开又撞到一起
      engine.setAction(next, t, { dwell: 4 + MY_INST * 0.9 });
      if (S.instSaved) S.instSaved.action = next;
      reportInstState();
      emitPeerState();
    }
  }
}

// ---------- 面板命令 ----------
export async function onPanelCmd(p) {
  if (!p) return;
  // 广播隔离（S10）：额外大壮只响应 hidden-sync 与状态上报请求，
  // preview/recall/set-hidden/quit/apply 等一律只主宠执行，
  // 不再所有大壮一起预览/重复 persist+quit
  if (p.cmd === 'hidden-sync') {
    if (!IS_MAIN) {
      S.hidden = !!p.hidden;
      if (p.hidden) {
        stopLayoutPoll();
      } else {
        S.autoHidden = false;
        refreshLayoutNow();
      }
    }
    return;
  }
  if (p.cmd === 'stat-request') {
    // 互动页打开期间每 1s 请求，主宠回当前统计（内存值，不等 20s 落盘）
    if (IS_MAIN && bridge.isDesktop() && S.cfg && S.cfg.stat) {
      bridge.emit('pet-stat', { ...S.cfg.stat }).catch(() => {});
    }
    return;
  }
  if (p.cmd === 'inst-state') {
    if (IS_MAIN) recordInstState(p);
    return;
  }
  if (p.cmd === 'inst-state-request') {
    if (!IS_MAIN) reportInstState();
    emitPeerState();
    return;
  }
  if (p.cmd === 'inst-peer') {
    const n = Number(p.inst);
    if (Number.isInteger(n) && n >= 1 && n <= 6 && n !== MY_INST) {
      if (!S.peerStates) S.peerStates = {};
      S.peerStates[n] = {
        variant: typeof p.variant === 'string' ? p.variant : '',
        action: typeof p.action === 'string' ? p.action : '',
        at: now(),
      };
      updatePeerAvoidance();
    }
    return;
  }
  // 碰撞开关全实例实时同步（interact.21）：额外大壮不走完整 apply，
  // 但 inst_collide 必须收到——此前广播隔离把 apply 挡在主宠，
  // 开关打开额外只不弹开、关闭额外只还继续推。收到即清节流，
  // 下一帧 updateCollide 立即分离/停止，不等拖拽移动。
  if (!IS_MAIN && (p.cmd === 'apply' || p.cmd === 'reload') && S.cfg && S.cfg.pet) {
    let patchPet = p.patch && p.patch.pet;
    let patchRing = p.patch && p.patch.ring;
    if (p.cmd === 'reload') {
      try {
        const fresh = loadConfig(await bridge.loadConfig(), []);
        patchPet = fresh.pet; patchRing = fresh.ring;
      } catch (e) { patchPet = null; }
    }
    if (patchPet) {
      // 全局设置全实例同步（旧隔离只透传 inst_collide，其余停留在启动快照：
      // 取消勾选动作额外只继续轮播、关圆环/右键/贴边额外只不生效）。
      // 角色/皮肤/大小/位置是每只独立状态，不跟随主宠。
      const PER_INST = ['character', 'size', 'scale', 'skin', 'hip', 'x', 'y', 'action', 'sock_black'];
      for (const k of Object.keys(patchPet)) {
        if (!PER_INST.includes(k) && k in S.cfg.pet) S.cfg.pet[k] = patchPet[k];
      }
      // loop 类字段在 char state 里，同步到本只角色的存档并刷新引擎轮换池
      const cs = getActiveCharState(S.cfg, S.charSpec);
      let loopDirty = false;
      for (const k of ['loop', 'action_order', 'action_dur', 'action_dwell', 'action_weight']) {
        if (k in patchPet) { cs[k] = Array.isArray(patchPet[k]) ? patchPet[k].slice() : patchPet[k]; loopDirty = true; }
      }
      if (loopDirty || 'seq' in patchPet || 'switch_min' in patchPet
        || 'switch_max' in patchPet || 'frame_speed' in patchPet || 'sign_phrases' in patchPet) {
        engine.setLoop(cs.loop, cs.action_order, S.cfg.pet.seq, {
          dur: cs.action_dur, dwell: cs.action_dwell, weight: cs.action_weight,
          switchMin: Number(S.cfg.pet.switch_min) || 8,
          switchMax: Number(S.cfg.pet.switch_max) || 20,
          frameSpeed: Number(S.cfg.pet.frame_speed) || 1.0,
          signPhrases: Array.isArray(S.cfg.pet.sign_phrases) ? S.cfg.pet.sign_phrases : [],
        });
      }
      if ('zzz' in patchPet) engine.zzzEnabled = !!patchPet.zzz;
    }
    if (Array.isArray(patchRing)) S.cfg.ring = patchRing.slice(0, 7);
    if (applyInstCollidePatch(S.cfg.pet, patchPet)) {
      S.instAt = 0;
      if (S.cfg.pet.inst_collide === 0) S.collide.vx = 0;
    }
    return;
  }
  if (p.cmd === 'recall' || p.cmd === 'show') {
    S.autoHidden = false;
    if (IS_MAIN) setHidden(false);
    else { S.hidden = false; bridge.showPet(true).catch(() => {}); }
    if (p.cmd === 'recall') recallPet('panel');
    return;
  }
  if (!IS_MAIN) return;
  wakeTick();
  switch (p.cmd) {
    case 'reload': {
      await registry.refresh();
      const text = await bridge.loadConfig();
      const probe = loadConfig(text, []);
      const targetSpec = registry.get(probe.pet.character || 'dazhuang');
      const keys = targetSpec && targetSpec.actions ? targetSpec.actions.map(a => a.id) : availableKeys();
      await applyConfig(loadConfig(text, keys), false);
      break;
    }
    case 'preview':
      // 与 preview-hover 同守卫：拖拽/抛飞/提醒中点击预览不抢动作
      if (p.action && engine.hasAction(p.action) && !S.dragging && !S.phys && !S.remind) {
        S.hoverPreview = null;
        engine.forceLoop = false;
        S.typingActive = false;
        S.shyActive = false;
        S.previewUntil = now() + 4;
        engine.setAction(p.action, now(), { dwell: 4 });
        // 手动预览投掷：飞袜发射由 tick 的 updateThrowMirror 在抛掷帧统一处理
      }
      break;
    case 'preview-hover':
      // 动作界面鼠标停留/长按预览：实时切到该动作并持续循环且暂停后台自动切换，移开(preview-end)恢复
      if (p.action && engine.hasAction(p.action) && !S.dragging && !S.phys && !S.remind) {
        S.previewUntil = 0;
        if (!S.hoverPreview) {
          S.hoverPreview = {
            restore: engine.act,
            remain: Math.max(2, Math.min(12, engine.dwellUntil - now()))
          };
        }
        engine.forceLoop = true;
        if (engine.act !== p.action) {
          S.typingActive = false;
          S.shyActive = false;
          engine.setAction(p.action, now(), { dwell: 1e9 });
        } else if (engine.getEffectiveProjectile(engine.getActionMeta(p.action))) {
          // 已在投掷动作时预览也要从头播并重新发射，不能只延长停留
          engine.setAction(p.action, now(), { dwell: 1e9 });
        } else {
          engine.dwellUntil = now() + 1e9;
        }
      }
      break;
    case 'preview-end':
      engine.forceLoop = false;
      S.previewUntil = 0;
      if (S.hoverPreview) {
        const hp = S.hoverPreview;
        S.hoverPreview = null;
        if (!S.dragging && !S.phys && !S.remind && engine.hasAction(hp.restore)) {
          engine.setAction(hp.restore, now(), { dwell: hp.remain });
        }
      }
      break;
    case 'recall':
    case 'show':
      // 已在前方对全实例统一处理
      break;
    case 'scale': {
      const oldLay = layoutNow();
      const oldScale = currentScale();
      if (Number.isFinite(S.cfg.pet.size)) {
        engine.setSize(S.cfg.pet.size);
        S.cfg.pet.scale = Math.round(engine.scale * 1000) / 1000;
        setActiveCharState(S.cfg, S.charSpec, { size: S.cfg.pet.size, scale: S.cfg.pet.scale });
      } else {
        const sc = S.cfg.pet.scale;
        setActiveCharState(S.cfg, S.charSpec, { scale: sc });
        engine.setScale(sc);
      }
      applyResizeKeepAnchor(oldLay, oldScale);
      break;
    }
    case 'apply': {
      try {
        const patch = p.patch || {};
        const prevCharId = S.cfg.pet.character || 'dazhuang';
        const nextCharId = (patch.pet && patch.pet.character) || prevCharId;
        const charChanged = nextCharId !== prevCharId;
        const prevPet = { ...S.cfg.pet };
        if (charChanged) await registry.refresh();

        if (patch.pet) {
          for (const k of Object.keys(patch.pet)) {
            if (charChanged && ['size', 'scale', 'hip', 'loop', 'action_order', 'variant_order', 'skin', 'sock_black', 'action', 'action_dur', 'action_dwell', 'action_weight'].includes(k)) {
              continue;
            }
            if (k in S.cfg.pet) S.cfg.pet[k] = patch.pet[k];
          }
        }
        const nextSpec = registry.get(nextCharId);
        S.cfg.pet.character = nextSpec.id;
        if (!charChanged && patch.pet) {
          const charPatch = {};
          if ('size' in patch.pet) charPatch.size = patch.pet.size;
          if ('scale' in patch.pet && !('size' in patch.pet)) charPatch.scale = patch.pet.scale;
          if ('hip' in patch.pet) charPatch.hip = patch.pet.hip;
          if ('loop' in patch.pet) charPatch.loop = patch.pet.loop;
          if ('action_order' in patch.pet) charPatch.action_order = patch.pet.action_order;
          if ('variant_order' in patch.pet) charPatch.variant_order = patch.pet.variant_order;
          if ('action_dur' in patch.pet) charPatch.action_dur = patch.pet.action_dur;
          if ('action_dwell' in patch.pet) charPatch.action_dwell = patch.pet.action_dwell;
          if ('action_weight' in patch.pet) charPatch.action_weight = patch.pet.action_weight;
          if ('skin' in patch.pet) charPatch.variant = patch.pet.skin;
          if ('sock_black' in patch.pet) charPatch.sock_black = patch.pet.sock_black;
          setActiveCharState(S.cfg, nextSpec, charPatch);
        }
        // 提醒按 id 合并：面板打开期间到期滚动/删除的条目不被旧列表覆盖
        if (patch.reminderOps) S.cfg.reminders = applyReminderOps(S.cfg.reminders, patch.reminderOps);
        else if (Array.isArray(patch.reminders)) S.cfg.reminders = patch.reminders;
        if (patch.nextRemindId) S.cfg.nextRemindId = Math.max(S.cfg.nextRemindId || 0, patch.nextRemindId);
        if (Array.isArray(patch.ring)) S.cfg.ring = patch.ring.slice(0, 7); // 与面板/圆环上限一致，第 8 项曾可见不可选
        // 已消费的提醒本就从列表移除（一次性）/推进（每日）：此后任意面板
        // 保存都不能据此误杀投掷阶段；未消费时被用户删掉才结束
        if (S.remind && (charChanged
          || (!S.remind.consumed && !S.cfg.reminders.some(r => r.id === S.remind.id)))) {
          endRemind(false);
        }
        await applyConfig(S.cfg, false);
        const petChanged = k => !!(patch.pet && k in patch.pet
          && String(patch.pet[k]) !== String(prevPet[k]));
        if (petChanged('hide_key')) {
          const hk = patch.pet.hide_key || '';
          bridge.registerHotkey(hk).then(ok => {
            if (hk && !ok) engine.setOSD('info', '隐藏快捷键注册失败（可能已被占用）', 0, 2.4);
          }).catch(() => {});
        }
        if (petChanged('shot_enabled') || petChanged('shot_key')) {
          const accel = S.cfg.pet.shot_enabled ? (S.cfg.pet.shot_key || 'Ctrl+Alt+S') : '';
          bridge.registerShotHotkey(accel).then(ok => {
            if (accel && !ok) engine.setOSD('info', '截图快捷键注册失败（可能已被占用）', 0, 2.4);
          }).catch(() => {});
        }
        if (petChanged('autostart')) {
          const want = !!patch.pet.autostart;
          bridge.setAutostart(want).then(ok => {
            if (!ok) engine.setOSD('info', want ? '开启开机自启失败' : '关闭开机自启失败', 0, 2.4);
          }).catch(() => {});
        }
        if (petChanged('summon_menu')) {
          const want = !!patch.pet.summon_menu;
          bridge.setSummonMenu(want).then(ok => {
            if (want && !ok) engine.setOSD('info', '右键菜单注册失败', 0, 2.4);
          }).catch(() => {});
        }
        if (petChanged('dev_overlay')) {
          S.maskForce = true; // 热生效：强制下一帧重绘，开则画覆盖范围、关则清掉
          wakeTick();
        }
        if (petChanged('perf_mode')) {
          engine.perfMode = perfModeOn(S.cfg.pet);
          wakeTick(); // 热生效：关掉立刻恢复全帧调度，开则下一 tick 降帧
        }
        if (petChanged('inst_collide')) {
          S.instAt = 0; // 开关打开瞬间下一帧立即分离，不等移动
          if (S.cfg.pet.inst_collide === 0) S.collide.vx = 0;
        }
        if (petChanged('instances')) {
          bridge.setInstances(patch.pet.instances || 0).catch(() => 0);
        }
        await persist();
      } finally {
        bridge.emit('panel-cmd', { cmd: 'applied', reqId: p.reqId || '' });
      }
      break;
    }
    case 'set-hidden':
      S.autoHidden = false;
      setHidden(!!p.hidden);
      break;
    case 'quit':
      // 退出前向额外大壮要一次最新状态再落盘（M5）
      if (S.cfg.pet.instances > 0) {
        bridge.emit('panel-cmd', { cmd: 'inst-state-request' }).catch(() => {});
        await sleep(300);
      }
      await persist();
      await bridge.quit();
      break;
  }
}

export function changeScale(dir) {
  const curSize = Number.isFinite(S.cfg.pet.size) ? S.cfg.pet.size : (engine.getDisplaySize ? engine.getDisplaySize() : DEFAULT_SIZE);
  const step = Math.max(1, Math.round(curSize * 0.08));
  const nextSize = Math.round(clamp(curSize + (dir > 0 ? step : -step), SIZE_MIN, SIZE_MAX));
  const oldLay = layoutNow();
  const oldScale = currentScale();
  engine.setSize(nextSize);
  const nextScale = Math.round(engine.scale * 1000) / 1000;
  S.cfg.pet.size = nextSize;
  S.cfg.pet.scale = nextScale;
  setActiveCharState(S.cfg, S.charSpec, { size: nextSize, scale: nextScale });
  applyResizeKeepAnchor(oldLay, oldScale);
  S.dirty = true;
  // 面板打开期间滚轮调大小要实时同步面板数值（此前只落盘，面板滑杆不动，
  // 面板再保存还可能把旧大小写回）
  if (IS_MAIN) bridge.emit('pet-size', { size: nextSize, scale: nextScale }).catch(() => {}); // 额外只滚轮不污染面板主宠大小
}

// ---------- 主循环 ----------
let lastWall = wall();

export function perfState() {
  const on = perfModeOn(S.cfg && S.cfg.pet);
  const busy = perfBusy({
    dragging: S.dragging, phys: S.phys, slide: S.slide, blend: engine.blend,
    holdStartAt: S.holdStartAt, ring: S.ring, ringOpening: S.ringOpening,
    remind: S.remind, show: S.show, hoverPreview: S.hoverPreview,
    previewActive: !!(S.previewUntil && now() < S.previewUntil),
    say: engine.say, particlesActive: !!(engine.particles && engine.particles.length),
  });
  return { on, busy };
}
export function isHighRateTick() {
  return !!(S.dragging || S.slide || S.phys || engine.blend || S.holdStartAt || S.ring
    || (engine.hasActiveMicroMotion && engine.hasActiveMicroMotion()));
}
export function scheduleTick(delayMs) {
  if (S._rafId || S._tickTimer) return;
  if (delayMs <= 0) {
    S._rafId = requestAnimationFrame(tick);
  } else {
    S._tickTimer = setTimeout(() => {
      S._tickTimer = 0;
      if (!S._rafId) S._rafId = requestAnimationFrame(tick);
    }, delayMs);
  }
}
export function wakeTick() {
  if (S._tickTimer) {
    clearTimeout(S._tickTimer);
    S._tickTimer = 0;
  }
  if (!S._rafId) S._rafId = requestAnimationFrame(tick);
}
// 提醒入口（tick 与 1 秒看门狗共用）：贴边偷看时先回位再举牌，
// 否则 peek 无限期挡住到期提醒；异常隔离，提醒出错不拖垮主循环，
// 主循环其它段异常也不再连带跳过提醒（看门狗独立驱动）。
export function runRemind(t) {
  if (!IS_MAIN || !S.ready || !S.cfg) return;
  if (!S.remind && remindStartGate(S) === 'exit-peek'
    && pickDueReminder(S.cfg.reminders, wall())) {
    exitPeek(true);
  }
  updateRemind(t);
}
export function tick(rafTs) {
  S._rafId = 0;
  try {
    // 用 rAF 的 vsync 时间戳而非回调执行时刻的 performance.now()：
    // 后者含回调排队抖动，抛飞 dt 忽大忽小、位移不均匀
    tickInner(Number.isFinite(rafTs) && rafTs > 0 ? rafTs / 1000 : now());
  } catch (e) {
    if (!S.tickErr) {
      S.tickErr = true;
      log('TICK ERROR ' + (e && (e.stack || e.message || e)));
    }
  }
  const _perf = perfState();
  scheduleTick(perfTickDelayMs({ on: _perf.on, hidden: S.hidden, highRate: isHighRateTick(), busy: _perf.busy }));
}

export function maskChanged(data) {
  if (!S.lastMask || S.lastMask.length !== data.length) return true;
  for (let i = 0; i < data.length; i++) {
    if (S.lastMask[i] !== data[i]) return true;
  }
  return false;
}

export function tickInner(tIn) {
  if (!S.ready) return;
  if (!S.frameLogged) {
    S.frameLogged = true;
    log('tick: first frame');
  }
  const t = Number.isFinite(tIn) ? tIn : now();

  if (S.clipText && t - S.clipAt > CLIP_EXPIRE) {
    S.clipText = '';
  }

  if (S.dragging && bridge.isDesktop()) {
    pollDragCursor();
  }
  // 松手兜底：mouseup/pointerup 在窗口不激活时可能收不到，
  // 靠系统左键状态把拖拽收尾，否则窗口会一直黏在鼠标上
  if (S.dragging && bridge.isDesktop() && !S.ring && !S.ringOpening
    && t - (S.upPollAt || 0) > 0.08) {
    S.upPollAt = t;
    bridge.lbuttonDown().then(down => {
      if (S.dragging && !S.ring && !down) onPointerUp();
    }).catch(() => {});
  }
  if (S.dragging && !bridge.isDesktop()) {
    const rt = bridge.getRawTouch();
    const staleNative = !!(rt && rt.ts && (Date.now() - rt.ts > 1500) && (t - (S.lastPtrAt || 0) > 1.2));
    if ((rt && rt.down === false) || staleNative) onPointerUp();
  }
  if (S.dragging && t - (S.lastPtrAt || 0) > 8) abortDrag();

  // 位置滑动
  if (S.slide && !S.dragging) {
    const p = (t - S.slide.t0) / S.slide.dur;
    if (p >= 1) {
      moveWindow(S.slide.x1, S.slide.y1);
      S.slide = null;
      S.cfg.pet.x = S.x;
      S.cfg.pet.y = S.y;
      S.dirty = true;
    } else {
      const e = p * p * (3 - 2 * p);
      moveWindow(S.slide.x0 + (S.slide.x1 - S.slide.x0) * e,
        S.slide.y0 + (S.slide.y1 - S.slide.y0) * e);
    }
  }

  // 有新的吸附目标就补一次（拖拽/抛飞/滑行结束后自动恢复跟随）
  applySeat();

  if (S.phys) updatePhysics(t);

  // 动作自动切换（悬停预览期间暂停全部后台自动切换并保持循环预览，避免竞态）
  if (S.hoverPreview) {
    engine.forceLoop = true;
    engine.dwellUntil = Math.max(engine.dwellUntil, t + 60);
  } else if (engine.forceLoop) {
    engine.forceLoop = false;
  }
  const busy = S.reloading || engine.blend || S.dragging || S.phys || S.remind || S.show || !!S.hoverPreview
    || (S.previewUntil && t < S.previewUntil);
  const typingAct = engine.resolveBinding('typing');
  const hoverAct = engine.resolveBinding('hover');
  const musicAct = engine.resolveBinding('music');
  // 防卡死守护：非拖拽/非物理/非预览状态下若仍停留在拎起/抛飞/落地动作，立即恢复日常循环
  if (!busy) {
    const dragActG = engine.resolveBinding('drag');
    const flyActG = engine.resolveBinding('throwFly');
    const landActG = engine.resolveBinding('throwLand');
    if ((dragActG && engine.act === dragActG)
      || (flyActG && engine.act === flyActG)
      || (landActG && engine.act === landActG)) {
      engine.dragging = false;
      engine.phys = false;
      engine.setAction(pickUserLoopAction(S.dragPrev), t, { dwell: 2.5, dur: 0 });
    }
  }
  if (!busy && t >= engine.dwellUntil && !S.musicOn) {
    if (S.typingActive && typingAct && engine.act === typingAct && t < S.typingUntil) engine.dwellUntil = S.typingUntil + 0.1;
    else if (S.shyActive && hoverAct && engine.act === hoverAct && t < S.shyUntil) engine.dwellUntil = S.shyUntil + 0.1;
    else engine.setAction(pickUserLoopAction(), t, {});
  }

  // 悬停害羞已移除（kaiwen 2026-12-24）：鼠标停留不再切害羞挠头，避免与摸头/按压冲突

  // 打字姿态守护：按键窗口内若动作未切过去或被其它状态打断后恢复，立刻切回打字；超时退出
  if (t < S.typingUntil && !S.reloading && !S.hidden && !S.phys && !S.remind && !S.dragging && !S.show && !S.peek
    && !S.hoverPreview && typingAct && engine.hasAction(typingAct)) {
    S.typingActive = true;
    if (engine.act !== typingAct && !engine.blend && !throwGuardActive(t)) {
      S.shyActive = false;
      engine.setAction(typingAct, t, { dwell: 1e9 });
    }
  }
  if (S.typingActive && t >= S.typingUntil && !busy) {
    S.typingActive = false;
    if (typingAct && engine.act === typingAct) {
      if (S.musicOn && musicAct) {
        engine.setAction(musicAct, t, { dwell: 1e9 });
        S.noteAt = 0;
      } else {
        engine.setAction(pickUserLoopAction(), t, { dwell: 2.5 });
      }
    }
  }
  if (S.shyActive && t >= S.shyUntil && !busy && !S.hoverInside) {
    S.shyActive = false;
    if (hoverAct && engine.act === hoverAct) {
      if (S.musicOn && musicAct) {
        engine.setAction(musicAct, t, { dwell: 1e9 });
        S.noteAt = 0;
      } else {
        engine.setAction(pickUserLoopAction(), t, { dwell: 2.5 });
      }
    }
  }

  // 听歌守护：电脑在出声却没在听歌动作（状态被拖拽/提醒/打字/预览切走后没恢复）
  // → 重新戴上耳机；出声停止超过阈值再摘掉
  if (S.cfg.pet.music && !S.reloading && !S.hidden && !S.dragging && !S.remind && !S.phys && !S.show
    && !S.hoverPreview && musicAct && engine.hasAction(musicAct)) {
    const loud = t - S.musicLoudLast < MUSIC_STOP;
    if (loud) {
      if (!S.musicOn) {
        if (S.musicLoudT0 && t - S.musicLoudT0 >= MUSIC_START) {
          S.musicOn = true;
          S.noteAt = 0;
          if (!throwGuardActive(t)) engine.setAction(musicAct, t, { dwell: 1e9 });
        }
      } else if (engine.act !== musicAct && !engine.blend && !throwGuardActive(t)
        && !S.typingActive && !S.shyActive && t >= S.typingUntil) {
        engine.setAction(musicAct, t, { dwell: 1e9 });
        S.noteAt = 0;
      }
    } else if (S.musicOn) {
      stopMusic(t);
    }
  }

  // 吸附边缘偷看：固定待机动作、眨眼更频繁、朝光标歪头
  updatePeek(t);

  // 失位兜底：不管哪条路径（拖拽、抛飞、跨屏、拔掉第二块屏、改分辨率）把人弄到
  // 看不见的地方，1 秒内自动拉回默认座位 —— 「拖出去就找不回来」不可能再发生
  if (t - (S.reachAt || 0) > 1.0) {
    S.reachAt = t;
    if (S.ready && !S.reloading && !S.dragging && !S.peek && !S.phys && !S.slide && !S.show
      && !S.remind && !S.hidden && !petReachable(S.x, S.y, layoutNow(), 0.32)) {
      recallPet('off-screen');
    }
  }

  // 多只大壮互相碰撞
  updateCollide(t);

  // 听歌音符（真实播放或动作轮播/预览进入 music 时都飘音符；悬停预览期间同样放行）
  const noteBlocked = engine.blend || S.dragging || S.phys || S.remind || S.show;
  if (musicAct && engine.act === musicAct && !noteBlocked) {
    if (t >= S.noteAt) {
      engine.addNote(t);
      S.noteAt = t + NOTE_GAP[0] + Math.random() * (NOTE_GAP[1] - NOTE_GAP[0]);
    }
  }

  // 圆环菜单打开期间独立轮询光标与左键状态（拖拽轮询可能因指针捕获丢失而停摆）
  if (S.ring && !S.ringResolving && t - (S.ringPollAt || 0) > 0.05) {
    S.ringPollAt = t;
    bridge.cursorPos().then(cur => {
      if (!S.ring || S.ringResolving) return null;
      if (cur) updateRingCursor(cur[0], cur[1]);
      return bridge.lbuttonDown().then(down => {
        if (S.ring && !S.ringResolving && !down) {
          interactCancel();
          cancelHold();
          finishRingDrag(S.dragGrab);
        }
      });
    }).catch(() => {});
  }

  runRemind(t);
  updateThrowMirror(t);
  updateInteract(t);
  if (!IS_MAIN && t - (S.instReportAt || 0) > 5) {
    S.instReportAt = t;
    reportInstState();
  }
  if (bridge.isDesktop() && S.cfg && (S.cfg.pet.instances || 0) > 0) {
    const cur = `${engine.variantId}|${engine.act}`;
    if (cur !== S._peerSent || t - (S._peerAt || 0) > 5) {
      S._peerAt = t;
      emitPeerState();
      updatePeerAvoidance();
    }
  }
  if (S.holdStartAt) {
    const el = t - S.holdStartAt;
    const p = Math.min(1, el / HOLD_DUR);
    if (S.holdRing) {
      const fg = S.holdRing.querySelector('.fg');
      if (fg) fg.style.strokeDashoffset = String(HOLD_RING_LEN * (1 - p));
    }
    // 按住 0.35 秒且没怎么移动 → 展开圆环快捷菜单（3 秒长按开面板保持不变）
    // 头部按下优先给按压互动，不展开圆环；身体按下照旧
    if (!S.ring && !S._ringTried && el >= RING_DELAY && !(S.dragGrab && S.dragGrab.moved)
      && !interactHeadPress()
      && bridge.isDesktop() && S.cfg.pet.ring_menu) {
      S._ringTried = true;
      bridge.cursorPos().then(cur => {
        if (cur && S.holdStartAt && !S.ring && S.dragging) openRing(cur[0], cur[1]);
      }).catch(() => {});
    }
    if (p >= 1) {
      const grab = S.dragGrab;
      cancelHold();
      if (S.ring) closeRing();
      if (grab && !grab.moved && Number.isFinite(grab.startX) && Number.isFinite(grab.startY)) {
        moveWindow(grab.startX, grab.startY);
      }
      abortDrag();
      // 安卓「长按面板」开关即 right_click，关掉长按不开面板；桌面长按开面板不受右键开关影响
      if (bridge.isDesktop() || S.cfg.pet.right_click) bridge.openPanel('look');
    }
  }
  if (S.musicOn && t - S.audioAt > AUDIO_LOST) stopMusic(t);

  // 特效触发状态同步（隐藏/全屏自动隐藏时 render 不跑，特效随之抑制）
  engine.fxState = {
    typing: !!S.typingActive, music: !!S.musicOn, remind: !!S.remind,
    doze: engine.act === 'doze' || engine.act === 'sleep' || engine.act === 'sleepy',
  };
  // 互动页全局特效开关同步（面板保存即时生效；助手 trigger 仍管每个选区时机）
  const _iaCfg = interactCfg();
  engine.fxSwitches = {
    particles: _iaCfg.particles, fxEmotion: _iaCfg.fxEmotion,
    fxAmbient: _iaCfg.fxAmbient, fxFeedback: _iaCfg.fxFeedback,
  };
  const highRate = !!(S.dragging || S.slide || S.phys || engine.blend);
  const _perf = perfState();
  engine.perfMode = _perf.on;
  // 抛飞期间画面没变（同动作帧、无粒子/气泡/压扁/淡化）就跳过全画布重绘：
  // 窗口在动、图不动时每帧两遍全图 drawImage 只会挤占帧预算、放大卡帧
  let physVisualSame = false;
  if (S.phys && !engine.blend && !engine._dirty && engine.squashK >= 0.995
    && !engine.portal && !engine.say && !engine.osd
    && !(engine.particles && engine.particles.length)
    && !(engine.fx && engine.fx.length)
    && !(engine.bubbles && engine.bubbles.length)
    && !(engine.notes && engine.notes.length)) {
    // 常开特效选区（冒爱心/点击出汗等勾了常开）是时间驱动动画，不能冻住
    const meta = engine.getActionMeta ? engine.getActionMeta(engine.act) : null;
    const regs = meta && meta.effects && meta.effects.microMotion
      && Array.isArray(meta.effects.microMotion.regions)
      ? meta.effects.microMotion.regions : [];
    if (!regs.some(r => r && (r.alwaysOn === true || r.trigger === 'always') && r.enabled !== false)) {
    const fr = engine.currentFrame ? engine.currentFrame(t) : null;
    const key = `${engine.act}#${fr ? fr.idx : -1}|${engine.scale}`;
    physVisualSame = key === S._physRenderKey;
    S._physRenderKey = key;
    }
  } else if (!S.phys) {
    S._physRenderKey = '';
  }
  let rendered = false;
  const _devOverlay = devOverlayOn(S.cfg && S.cfg.pet);
  if (!S.hidden && (_devOverlay || !physVisualSame) && (highRate || (_perf.on && _perf.busy) || S.maskForce || (t - S.lastRenderAt >= perfRenderInterval(_perf) && engine.needsRender(t)))) {
    S.lastRenderAt = t;
    engine.render(t);
    if (_devOverlay && canvas && engine.ctx) {
      // 开发者模式叠加：只画不拦截，裁切/穿透/拖拽逻辑不变
      let _box = null;
      try { _box = currentVisibleBox(); } catch (e) { _box = null; }
      const _lay = layoutNow();
      drawDevOverlay(engine.ctx, devOverlayRects({ crop: S.crop, lay: _lay, box: _box }),
        _lay.W > 0 ? canvas.width / _lay.W : 1);
    }
    if (!engine._dragPadDeferred && !engine._reloadResizeDeferred && engine._stageRendered) {
      rendered = true;
    }
  }

  // 陪伴统计与跨天清零（每 30 秒检查一次 Date 字符串即可，不必每帧格式化日期）
  const curWall = wall();
  if (curWall - (S._dailyCheckAt || 0) >= 30) {
    S._dailyCheckAt = curWall;
    rollDailyStatsIfNeeded();
  }
  const dw = curWall - lastWall;
  lastWall = curWall;
  if (dw > 0 && dw < 3 && !S.hidden) {
    S.cfg.stat.secs = (S.cfg.stat.secs || 0) + dw;
    S.cfg.stat.total = (S.cfg.stat.total || 0) + dw;
  }
  if (curWall - S.statSaveAt > 20) { S.statSaveAt = curWall; S.dirty = true; }

  // 命中掩膜（透明区域穿透；相同静态帧掩膜key复用缓存避免反复 getImageData 回读 GPU）
  const curMaskKey = engine._stageMaskKey || '';
  const frameMaskChanged = !curMaskKey || curMaskKey !== S.lastMaskKey;
  const dynamicMask = !!(S.phys || engine.blend || S.peek || Math.abs(engine._lastRenderSway || 0) > 0.2);
  const maskDue = S.maskForce
    || engine.act !== S.lastMaskAct
    || engine.scale !== S.lastMaskScale
    || (frameMaskChanged && (!curMaskKey ? (dynamicMask && t - S.maskAt > perfPollInterval(_perf.on, _perf.busy, 0.2)) : true));
  // 抛飞期间不回读命中掩膜：getImageData 全图回读+IPC 每 0.2s 一次是周期性顿挫源，
  // 飞行中光标命中无意义，落定 finishThrow 已置 maskForce 立即补
  // 命中掩膜：桌面用于原生逐像素点击穿透；安卓用于原生 TouchableRegion（窗口尺寸不变）
  const maskPlatform = bridge.isDesktop() || bridge.isAndroid();
  // 桌面抛飞/拖拽期间不回读掩膜（全图回读 + IPC 是周期性顿挫源）；安卓再额外按帧率节流
  const maskBlocked = bridge.isAndroid()
    ? (S.dragging || S.phys || engine.blend || t - (S.maskAt || 0) < perfPollInterval(_perf.on, _perf.busy, 0.12))
    : (S.dragging || S.phys);
  if (maskPlatform && !S.hidden && !maskBlocked && !S.reloading
    && !engine._reloadResizeDeferred && !engine._dragPadDeferred
    && engine._stageRendered && maskDue && rendered) {
    S.maskForce = false;
    S.maskAt = t;
    S.lastMaskAct = engine.act;
    S.lastMaskScale = engine.scale;
    S.lastMaskKey = curMaskKey;
    const m = engine.hitMask(144, 216);
    if (maskChanged(m.data)) {
      S.lastMask = new Uint8Array(m.data);
      bridge.setHitMask(m.w, m.h, m.data);
    }
  }

  // 安卓：静态并集裁切（全部动作帧可见像素并集，顶部留到画布顶）。
  // 动作切换/帧切换/拖拽/抛飞不改变裁切结果，applyCrop 字段相同直接跳过，
  // 窗口尺寸位置保持稳定，避免原生重排与 WebView 重绘不同步造成抖动。
  if (bridge.isAndroid() && S.ready && !S.hidden
    && !S.ring && !S.ringOpening && t - (S.cropAt || 0) > perfPollInterval(_perf.on, _perf.busy, 0.15)) {
    S.cropAt = t;
    applyCrop(computeAndroidCrop());
  }

  // 配置落盘
  if (S.dirty && t - S.saveAt > 1.2) {
    S.saveAt = t;
    persist(); // 成功后才清 dirty，失败自动重试（见 persist））
  }
}

let persistChain = Promise.resolve();
export function persist() {
  // 串行化：并发 persist 的旧快照不得后完成覆盖新配置
  persistChain = persistChain.then(() => persistOnce()).catch(() => {});
  return persistChain;
}
export async function persistOnce() {
  // 额外的大壮不写配置：它们的皮肤 / 动作 / 大小每次启动随机，
  // 写盘只会和主窗口互相覆盖
  if (!IS_MAIN) return;
  // 贴边偷看只是临时演出：落盘必须写「偷看前的位置」，
  // 否则下次启动直接继承半个身子在屏幕外的坐标（用户看到的就是「拉不回来」）
  const home = (S.peek && S.peekHome) ? S.peekHome : null;
  S.cfg.pet.x = home ? home.x : S.x;
  S.cfg.pet.y = home ? home.y : S.y;
  const savedAct = (S.dragging || S.phys || S.remind || !isLoopAction(engine.act))
    ? pickUserLoopAction(S.dragPrev) : engine.act;
  S.cfg.pet.action = savedAct;
  setActiveCharState(S.cfg, S.charSpec, { action: savedAct });
  // 清理超出当前 instances 数量的旧 inst 条目（M5）
  if (S.cfg.inst) {
    const maxInst = 1 + Math.min(5, Math.max(0, Math.round(Number(S.cfg.pet.instances) || 0)));
    for (const k of Object.keys(S.cfg.inst)) {
      const n = Number(k);
      if (!Number.isInteger(n) || n < 2 || n > maxInst) delete S.cfg.inst[k];
    }
  }
  S.cfg.stat.date = S.cfg.stat.date || todayStr();
  const snapshot = serializeConfig(S.cfg);
  try {
    await bridge.saveConfig(snapshot);
    if (serializeConfig(S.cfg) === snapshot) S.dirty = false;
  } catch (e) {
    log('SAVE FAIL ' + e);
    S.dirty = true; // 失败保持 dirty，tick 退避后重试
    S.saveAt = now();
  }
}

boot().catch(showFatal);

const LAYOUT_POLL_ACTIVE_MS = 3000;
const LAYOUT_POLL_IDLE_MS = 10000;
let layoutPollTimer = 0;
let layoutPollInFlight = false;

function isLayoutPollPaused() {
  return !!(S.hidden || (typeof document !== 'undefined' && document.hidden));
}

function isLayoutPollActive() {
  return !!(S.dragging || S.slide || S.phys || S.peek || S.show || S.ring || isRectBusy());
}

export function stopLayoutPoll() {
  if (layoutPollTimer) {
    clearTimeout(layoutPollTimer);
    layoutPollTimer = 0;
  }
}

async function syncLayoutOnce() {
  if (layoutPollInFlight || isLayoutPollPaused()) return;
  layoutPollInFlight = true;
  try {
    const l = await bridge.getLayout();
    updateLayoutMeta(l);
    // peek/show/ring/hidden 期间不采纳轮询位置，防演出位置被改写（M9）
    if (l && !S.reloading && !S.dragging && !S.slide && !S.phys && !S.peek && !S.show
      && !S.ring && !S.hidden && !isRectBusy()) {
      // 安卓 getLayout 不提供窗口坐标（x/y 为 null）：绝不能采纳，
      // 旧实现恒返回 0,0，轮询把 S.x/S.y 改成 0，切动作触发裁切下发
      // 时 applyCrop 把窗口推到左上角——「切换动作自己跑到其他位置」根因。
      const lx = Number.isFinite(l.x) ? Math.round(l.x) : S.x;
      const ly = Number.isFinite(l.y) ? Math.round(l.y) : S.y;
      if (Math.abs(lx - S.x) > 1 || Math.abs(ly - S.y) > 1) {
        S.x = lx;
        S.y = ly;
      }
      // 任务栏高度/分辨率/DPI 变化后锚点可能已沉到工作区底边以下：
      // 轮询发现就钳回（坐任务栏时锚点贴底边，不会被误推）
      if (bridge.isDesktop()) {
        const [cx, cy] = clampToVisibleMonitors(S.x, S.y, layoutNow());
        if (cx !== S.x || cy !== S.y) {
          moveWindow(cx, cy);
          if (IS_MAIN) { S.cfg.pet.x = S.x; S.cfg.pet.y = S.y; S.dirty = true; }
        }
      }
    }
  } catch (e) { /* ignore */ }
  finally {
    layoutPollInFlight = false;
  }
}

function scheduleLayoutPoll() {
  stopLayoutPoll();
  if (isLayoutPollPaused()) return;
  const delay = isLayoutPollActive() ? LAYOUT_POLL_ACTIVE_MS
    : perfPollInterval(perfModeOn(S.cfg && S.cfg.pet), false, LAYOUT_POLL_IDLE_MS);
  layoutPollTimer = setTimeout(async () => {
    layoutPollTimer = 0;
    await syncLayoutOnce();
    scheduleLayoutPoll();
  }, delay);
}

export function refreshLayoutNow() {
  if (isLayoutPollPaused()) return;
  syncLayoutOnce().finally(() => scheduleLayoutPoll());
}
