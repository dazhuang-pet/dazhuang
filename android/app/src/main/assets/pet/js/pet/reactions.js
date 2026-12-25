// 键盘打字、音量/音频听歌、剪贴板监听、提醒调度与投掷物发射
import { bridge } from '../bridge.js';
import { resolveAssetUrls } from '../character.js';
import { engine, IS_MAIN, KEY_COOLDOWN, TYPING_HOLD, REMIND_SHOW, CLIP_EXPIRE, MUSIC_STOP, S, wall, now } from './state.js';
import { currentScale } from './geometry.js';
import { layoutNow } from './seat.js';
import { pickUserLoopAction } from './main.js';
import { remindStartGate, pickDueReminder, throwLaunchAllowed } from '../shared/remind_logic.js';

// ---------- 键盘 / 音量 / 听歌 / 剪贴板 ----------
export function onKey(p) {
  if (!p || !p.ch || S.hidden) return;
  if (S.cfg && S.cfg.pet && S.cfg.pet.key_log === 0) return;
  const t = now();
  if (t - S.lastKey < KEY_COOLDOWN) return;
  S.lastKey = t;
  S.cfg.stat.keys = (S.cfg.stat.keys || 0) + 1;
  S.dirty = true;
  const typingAct = engine.resolveBinding('typing');
  // 角色未配置「敲键盘」动作时仅计按键统计，不触发飘动键盘按键动画或打断当前动作
  if (!typingAct || !engine.hasAction(typingAct)) return;
  S.typingUntil = t + TYPING_HOLD;
  S.shyActive = false;
  if (!S.phys && !S.remind && !S.dragging && !S.peek && !S.show && !S.hoverPreview) {
    S.typingActive = true;
    if (engine.act !== typingAct) {
      // 淡化过渡期（如刚切完其它动作）也直接抢占到打字动作，不能把按键反馈吞掉
      engine.setAction(typingAct, t, { dwell: 1e9 });
    }
    engine.addBubble(p.ch, t);
    // 先切到敲键盘动作再触发眨眼：从无眨眼动作敲键时不把眨眼耗在切换淡化期
    if (engine.act === typingAct) engine.tryBlink(t);
  }
}

export function onVolume(p) {
  if (!p) return;
  const pct = Math.round(p.pct);
  // 隐藏/拖拽期间也更新缓存基线（M23 前端侧）：否则恢复可见后
  // 第一个事件拿旧值比较，误报音量变化；只抑制 OSD 展示
  const changed = S.lastVolume !== null && S.lastVolume !== pct;
  S.lastVolume = pct;
  if (!changed || S.hidden || S.dragging) return;
  const t = now();
  if (t - S.volAt < 0.35) return;
  S.volAt = t;
  engine.setOSD('vol', `音量 ${pct}%`, pct, 1.4);
}

export function onAudio(p) {
  const t = now();
  S.audioAt = t;
  const peak = p && p.peak ? p.peak : 0;
  if (!S.cfg || !S.cfg.pet.music) {
    S.musicLoudT0 = 0;
    if (S.musicOn) stopMusic(t);
    return;
  }
  const thr = Number.isFinite(S.cfg.pet.music_peak) ? S.cfg.pet.music_peak : 0.003;
  // 无论是否被拖拽 / 提醒 / 隐藏打断，都持续记录「正在出声」，
  // 真正的动作切换交给 tick 里的守护逻辑，避免状态被切走后人物再也不动
  if (peak > thr) {
    if (!S.musicLoudT0) S.musicLoudT0 = t;
    S.musicLoudLast = t;
  } else {
    if (S.musicOn && t - S.musicLoudLast >= MUSIC_STOP) stopMusic(t);
    if (!S.musicOn) S.musicLoudT0 = 0;
  }
}

export function stopMusic(t) {
  S.musicOn = false;
  S.musicLoudT0 = 0;
  const musicAct = engine.resolveBinding('music');
  if (musicAct && engine.act === musicAct && !S.hoverPreview) {
    engine.setAction(pickUserLoopAction(), t, { dwell: 3 });
  }
}

export function onClip(p) {
  if (!S.cfg || !S.cfg.pet.clip || S.hidden) return;
  if (!p || !p.text) return;
  S.clipText = String(p.text).slice(0, 2000);
  S.clipAt = now();
  engine.setOSD('clip', '已复制，点我加提醒', 0, CLIP_EXPIRE);
}

export function openReminderWithClip() {
  const text = S.clipText;
  S.clipText = '';
  S.clipHandledAt = now();
  engine.clearOSD?.();
  bridge.setPanelPrefill(text);
  bridge.emit('panel-cmd', { cmd: 'prefill-remind', text });
  bridge.openPanel('remind');
}

// ---------- 提醒 ----------
export function startRemind(r) {
  if (S.remind || !IS_MAIN) return;
  S.remind = { id: r.id, text: r.text, daily: r.daily, phase: 'board', t0: now(), cycleT0: 0, launched: false, consumed: false };
  engine.remind = true;
  engine.setBoard(r.text, REMIND_SHOW);
  const boardAct = engine.resolveBinding('remindBoard');
  engine.setAction(boardAct || engine.act, now(), { dwell: 1e9 });
  // 不在展示开始就消费（M16）：举牌完整展示完或用户取消后才 mark，
  // 期间退出/隐藏下次仍会提醒
}

export function consumeRemind() {
  if (!S.remind || S.remind.consumed) return;
  S.remind.consumed = true;
  markReminderShown(S.remind);
}

export function markReminderShown(r) {
  const idx = S.cfg.reminders.findIndex(x => x.id === r.id);
  if (idx < 0) return;
  if (r.daily) {
    // 按原时刻逐天推进到未来，迟到超过一天也不漂移提醒时刻（M16）
    let due = S.cfg.reminders[idx].due + 86400;
    const nowWall = wall();
    let guard = 0;
    while (due <= nowWall && guard++ < 3660) due += 86400;
    if (due <= nowWall) due = nowWall + 86400;
    S.cfg.reminders[idx].due = due;
    S.cfg.reminders.sort((a, b) => a.due - b.due);
  } else {
    S.cfg.reminders.splice(idx, 1);
  }
  S.dirty = true;
}

export function endRemind(cancelled) {
  if (!S.remind) return;
  if (cancelled) consumeRemind(); // 用户双击取消=已确认，消费该提醒
  S.remind = null;
  engine.remind = false;
  engine.clearBoard();
  engine.squashK = 1;
  engine.setAction(pickUserLoopAction(), now(), { dwell: 2.5 });
  bridge.sockHide(); // 结束投掷阶段（含绑定被取消）立即收掉在飞的袜子
}


// 扔袜子方向：每轮循环开始判定鼠标在角色左/右侧，末帧（抛掷帧）据此镜像
// 原图手朝左：鼠标在右侧 -> 镜像朝右抛；左侧保持原样。飞袜本就朝鼠标飞。
let throwMirrorCycle = '';
let throwLaunchedCycle = '';
let throwLaunchingCycle = '';
let throwPreparedCycle = '';
let throwLastElapsed = -1; // 上游 2.2.6-17 修复：动作重入时重置发射去重
let throwLastTryAt = -10; // 发射重试节流
let throwMirrorPollAt = -10;
let throwMirrorPolling = false;
let sockFlyUntil = -10; // 上一只投掷物飞完时刻：慢投掷（flyDur>动作周期）期间不重发替换
export function updateThrowMirror(t) {
  const meta = engine.getActionMeta(engine.act);
  if (!meta || !engine.getEffectiveProjectile(meta)) {
    engine.throwMirror = false;
    throwMirrorCycle = '';
    throwLaunchedCycle = '';
    throwLaunchingCycle = '';
    throwPreparedCycle = '';
    throwLastElapsed = -1;
    throwMirrorPollAt = -10;
    throwMirrorPolling = false;
    S.throwOriginX = undefined; // 跨动作不保留上次方向（M17）
    S.throwOriginAct = '';
    return;
  }
  const frames = engine.actionFrames.get(engine.act) || [];
  if (!frames.length) return; // 无帧不发射（M17）
  const total = Math.max(0.5, frames.reduce((a, f) => a + Math.max(0.05, f.dur || meta.frameDur || 0.45), 0));
  const elapsed = Math.max(0, t - engine.actT0);
  // 动作重入（再次预览同一动作）时 actT0 归零，cycle 回到 0，
  // 不清空去重记录会导致首轮不发射飞袜（上游 2.2.6-17 修复）。
  if (elapsed < throwLastElapsed) {
    throwMirrorCycle = '';
    throwLaunchedCycle = '';
    throwLaunchingCycle = '';
    throwPreparedCycle = '';
    throwMirrorPollAt = -10;
  }
  throwLastElapsed = elapsed;
  const cycleIdx = Math.floor(elapsed / total);
  // 去重键必须含 actT0：经其它动作快速切回/恢复预览时，中间动作可能不足一帧
  // tick，去重记录未被清空，旧键 sock:0 会吞掉重入后的第一轮发射
  // （表现为第一轮不扔、第二轮才扔）。每次进入动作 actT0 不同，第一轮必发射。
  const cycle = engine.act + ':' + engine.actT0.toFixed(3) + ':' + cycleIdx;
  // 非提醒发射门控：未勾选轮换、非手动预览时播到投掷动作也不发射
  // （提醒列表为空/未勾超时投掷仍扔袜子的根因）。提醒 sock 阶段由
  // updateRemind 发射；演出 summon 自行发射且 S.show 挡住此处。
  const launchAllowed = throwLaunchAllowed({
    inLoop: !!(engine.loopOrder && engine.loopOrder.includes(engine.act)),
    preview: !!S.hoverPreview || !!(S.previewUntil && t < S.previewUntil),
  });
  // 进入投掷动作首帧即预热 sock 窗口与飞袜贴图，避免到 launchFrame 时冷建 WebView 错失首轮飞行
  if (launchAllowed && IS_MAIN && !S.hidden && !S.show && !S.peek && !S.ring && throwPreparedCycle !== cycle) {
    throwPreparedCycle = cycle;
    const projFile = engine.getEffectiveProjectile(meta)?.file;
    const spriteUrl = projFile ? resolveAssetUrls(S.charSpec, engine.variantId, projFile) : '';
    bridge.sockPrepare(engine.variantId || S.cfg.pet.skin, spriteUrl);
  }
  // 真扔出袜子：所有激活路径（动作循环/手动预览）到抛掷帧每轮发射一次飞袜朝鼠标。
  // 提醒触发路径由 updateRemind 自行发射（带取消校验），此处跳过防双发。
  const launchIdx = Math.min(frames.length - 1, engine.getEffectiveProjectile(meta)?.launchFrame || 0);
  let launchAt = 0;
  for (let i = 0; i < launchIdx; i++) launchAt += Math.max(0.05, frames[i].dur || meta.frameDur || 0.45);
  const inCycle = elapsed - cycleIdx * total;
  if (launchAllowed && IS_MAIN && !S.hidden && !S.show && !S.peek && !S.ring
      && !(S.remind && S.remind.phase === 'sock')
      && t >= sockFlyUntil
      && throwLaunchedCycle !== cycle && throwLaunchingCycle !== cycle
      && inCycle >= launchAt && t - throwLastTryAt > 0.15) {
    // 成功确认后才消费去重：取光标/IPC 失败时本轮帧窗内节流重试，
    // 加 throwLaunchingCycle 在途锁防异步等待期间并发重复发射
    throwLastTryAt = t;
    const cyc = cycle;
    throwLaunchingCycle = cyc;
    launchProjectile(meta, { preview: true, action: engine.act })
      .then(ok => { if (ok) throwLaunchedCycle = cyc; })
      .catch(() => {})
      .finally(() => { if (throwLaunchingCycle === cyc) throwLaunchingCycle = ''; });
  }
  const newCycle = cycle !== throwMirrorCycle;
  if (newCycle) {
    throwMirrorCycle = cycle;
    S.throwOriginX = undefined; // 新一轮先清旧方向，等本轮回调
    S.throwOriginAct = '';
  } else if (throwMirrorPolling || t - throwMirrorPollAt < 0.10) {
    return;
  }
  throwMirrorPollAt = t;
  if (!bridge.isDesktop()) {
    if (Number.isFinite(S.lastTouchX)) {
      const lay2 = layoutNow();
      const cx2 = ((lay2.padL || 0) + (lay2.baseW || lay2.W) * 0.5) * currentScale();
      engine.throwMirror = S.lastTouchX > cx2;
      const o = engine.getEffectiveProjectile(meta)?.origin ? engine.getEffectiveProjectile(meta).origin[0] : 0.26;
      S.throwOriginX = engine.throwMirror ? 1 - o : o;
      S.throwOriginAct = engine.act;
    }
    return;
  }
  throwMirrorPolling = true;
  const actAtStart = engine.act;
  bridge.cursorPos().then(cur => {
    throwMirrorPolling = false;
    // 异步回调竞态（M17）：动作已变化时旧回调不改镜像与起点
    if (engine.act !== actAtStart) return;
    if (!cur) {
      // 安卓：无光标位置，用最后触摸点相对窗口中心判定
      if (Number.isFinite(S.lastTouchX)) {
        const lay2 = layoutNow();
        const cx2 = ((lay2.padL || 0) + (lay2.baseW || lay2.W) * 0.5) * currentScale();
        engine.throwMirror = S.lastTouchX > cx2;
        const o = engine.getEffectiveProjectile(meta)?.origin ? engine.getEffectiveProjectile(meta).origin[0] : 0.26;
        S.throwOriginX = engine.throwMirror ? 1 - o : o;
        S.throwOriginAct = actAtStart;
      }
      return;
    }
    const lay = layoutNow();
    const centerX = S.x + ((lay.padL || 0) + (lay.baseW || lay.W) * 0.5) * currentScale();
    engine.throwMirror = cur[0] > centerX;
    // 飞袜起点随镜像换边（origin.x 关于中心翻转），与手的位置一致
    const effOrigin = engine.getEffectiveProjectile(meta)?.origin;
    S.throwOriginX = engine.throwMirror ? 1 - (effOrigin ? effOrigin[0] : 0.26)
      : (effOrigin ? effOrigin[0] : 0.26);
    S.throwOriginAct = actAtStart;
  }).catch(() => { throwMirrorPolling = false; });
}

// 投掷动作保护期：进入后到抛掷帧发射+飞袜过场结束前，打字/听歌/悬停守卫
// 不得抢走动作，否则自动切换到扔袜子后第一轮还没扔就被切走。
export function throwGuardActive(t) {
  // 未获发射许可的投掷动作不设保护期：打字/听歌可正常抢走，不卡在投掷姿势
  if (!throwLaunchAllowed({
    inLoop: !!(engine.loopOrder && engine.loopOrder.includes(engine.act)),
    preview: !!S.hoverPreview || !!(S.previewUntil && t < S.previewUntil),
  })) return false;
  const meta = engine.getActionMeta(engine.act);
  if (!meta || !engine.getEffectiveProjectile(meta) || (S.remind && S.remind.phase === 'sock')) return false;
  const frames = engine.actionFrames.get(engine.act) || [];
  if (!frames.length) return false;
  const launchIdx = Math.min(frames.length - 1, engine.getEffectiveProjectile(meta)?.launchFrame || 0);
  let launchAt = 0;
  for (let i = 0; i < launchIdx; i++) launchAt += Math.max(0.05, frames[i].dur || meta.frameDur || 0.45);
  const total = Math.max(0.5, frames.reduce((a, f) => a + Math.max(0.05, f.dur || meta.frameDur || 0.45), 0));
  const inCycle = Math.max(0, t - engine.actT0) % total;
  const fd = Number(engine.getEffectiveProjectile(meta)?.flyDur);
  const flyDur = Number.isFinite(fd) && fd > 0 ? fd : 0.5;
  return inCycle < launchAt + flyDur + 0.2 || t < sockFlyUntil;
}

export async function launchProjectile(throwMeta, opts = {}) {
  if (!bridge.isDesktop()) return false;
  const rid = S.remind && S.remind.id;
  const proj = throwMeta && engine.getEffectiveProjectile(throwMeta);
  const origin = (proj && Array.isArray(proj.origin)) ? proj.origin : [0.26, 0.28];
  // 候选 URL 全部下发：本地覆盖目录可能没有 sockfly，只取 [0] 会 404 导致整轮不飞
  const spriteUrl = (proj && proj.file)
    ? resolveAssetUrls(S.charSpec, engine.variantId, proj.file)
    : '';
  let cur = null;
  try { cur = await bridge.cursorPos(); } catch (_) { return false; }
  if (!cur) return false;
  // 取光标是异步的：期间提醒可能已被双击取消，取消后不再飞出一只
  // 手动预览触发（opts.preview）不依赖提醒状态，动作仍在播放即飞
  if (!opts.preview && (!S.remind || S.remind.id !== rid)) return false;
  if (opts.preview && engine.act !== opts.action) return false;
  const lay = layoutNow();
  const s = currentScale();
  const centerX = S.x + ((lay.padL || 0) + (lay.baseW || lay.W) * 0.5) * s;
  engine.throwMirror = cur[0] > centerX;
  const ox = engine.throwMirror ? (1 - origin[0]) : origin[0];
  S.throwOriginX = ox;
  S.throwOriginAct = engine.act;
  const x0 = S.x + ((lay.padL || 0) + (lay.baseW || lay.W) * ox) * s;
  const petH = Number.isFinite(lay.petH) ? lay.petH : (lay.H - (lay.headroom || 0));
  const headroom = Number.isFinite(lay.headroom) ? lay.headroom : (lay.padT || 0);
  const y0 = S.y + (headroom + petH * origin[1]) * s;
  const fdRaw = Number(proj && proj.flyDur);
  const flyDur = Number.isFinite(fdRaw) && fdRaw > 0 ? fdRaw : 0.5;
  sockFlyUntil = performance.now() / 1000 + flyDur + 0.2;
  const gen = await bridge.sockStart(x0, y0, cur[0], cur[1], engine.scale,
    engine.variantId || S.cfg.pet.skin, spriteUrl, '', flyDur);
  return typeof gen === 'number';
}

export function updateRemind(t) {
  if (!IS_MAIN) return; // 提醒只主宠触发，额外大壮不重复举牌/扔袜（S10）
  const r = S.remind;
  if (!r) {
    S._remindPausedAt = 0;
    // 隐藏/拖拽/抛飞/演出/圆环时不触发也不消费（M16），忙完补触发；
    // 面板开着不再挡（开着不关会无限期过期无动作），peek 由主循环
    // 先 exitPeek 回位（gate='exit-peek' 时此处等待回位后下一轮）
    if (remindStartGate(S) !== 'start') return;
    const due = pickDueReminder(S.cfg.reminders, wall());
    if (due) startRemind(due);
    return;
  }
  if (S.hidden) {
    if (S._remindPausedAt) {
      const dtR = Math.max(0, t - S._remindPausedAt);
      r.t0 += dtR;
      if (r.cycleT0) r.cycleT0 += dtR;
      if (engine.board && engine.board.t0) engine.board.t0 += dtR;
    }
    S._remindPausedAt = t;
    return;
  }
  S._remindPausedAt = 0;
  const throwId = engine.resolveBinding('remindThrow');
  if (r.phase === 'board') {
    if (t - r.t0 >= REMIND_SHOW) {
      consumeRemind(); // 举牌已完整展示，此时才消费
      if (!throwId) { endRemind(false); return; }
      r.phase = 'sock';
      r.cycleT0 = t;
      r.launched = false;
      engine.setAction(throwId, t, { dwell: 1e9 });
    }
    return;
  }
  if (!throwId) { endRemind(false); return; } // 超时投掷绑定被取消：立即停投掷阶段，不卡 dwell
  const meta = engine.getActionMeta(throwId);
  const frames = engine.actionFrames.get(throwId) || [];
  if (!frames.length) return; // 无帧不发射（launchIdx=-1 误发，M17）
  const durs = frames.map(f => Math.max(0.05, f.dur || (meta && meta.frameDur) || 0.45));
  const total = Math.max(0.5, durs.reduce((a, b) => a + b, 0));
  const effProj2 = meta && engine.getEffectiveProjectile(meta);
  const launchIdx = effProj2 ? Math.min(durs.length - 1, effProj2.launchFrame || 0) : Math.max(0, durs.length - 1);
  let launchAt = 0;
  for (let i = 0; i < launchIdx; i++) launchAt += durs[i];

  const elapsed = t - r.cycleT0;
  if (!r.launched && !r.launching && t >= sockFlyUntil && elapsed >= launchAt && t - (r.lastTryAt || -10) > 0.15) {
    if ((meta && engine.getEffectiveProjectile(meta)) || S.charSpec.id === 'dazhuang') {
      r.launching = true;
      r.lastTryAt = t;
      launchProjectile(meta).then(ok => {
        r.launching = false;
        if (ok) r.launched = true; // 成功才消费，失败本轮重试
      }).catch(() => { r.launching = false; });
    } else r.launched = true;
  }
  if (elapsed >= total) {
    r.cycleT0 = t;
    r.launched = false;
    r.launching = false;
    engine.actT0 = t;
  }
}

