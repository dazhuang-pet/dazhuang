// 主桌宠运行时状态、常量与窗口矩形队列（纯底层依赖，无循环引用）
import { bridge } from '../bridge.js';
import { Engine } from '../engine.js';
import { CharacterRegistry, BUILTIN_DAZHUANG } from '../character.js';

export const canvas = document.getElementById('pet');
export const engine = new Engine(canvas);
export const registry = new CharacterRegistry();

// 多只大壮：pet.html?inst=2..6 表示额外的大壮窗口
export const INST = (() => {
  try { return new URLSearchParams(location.search).get('inst') || ''; } catch (_) { return ''; }
})();
export const LABEL = INST ? `pet${INST}` : 'pet';
export const IS_MAIN = !INST;

export const THROW_MIN = 620, THROW_MAX = 3200, GRAVITY = 2600;
export const BOUNCE_K = 0.42, THROW_FRICTION = 0.72, TUMBLE_HOLD = 0.75;
export const KEY_COOLDOWN = 0.035, TYPING_HOLD = 1.2;
export const HOVER_DELAY = 2.0, HOVER_KEEP = 2.6, SHY_HOLD = 3.0;
export const REMIND_SHOW = 6.0;
export const CLIP_EXPIRE = 2.5;
export const MUSIC_START = 0.8;
export const MUSIC_STOP = 1.5;
export const NOTE_GAP = [0.34, 0.62];
export const AUDIO_LOST = 2.5;
export const SLIDE_DUR = 0.34;
export const BODY_X0 = 0.16, BODY_X1 = 0.84;
export const CLAMP_FRAC = 0.75;
export const HOLD_DUR = 3.0, HOLD_RING_LEN = 138.23;
export const RING_DELAY = 0.35;
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const isRectBusy = () => !!(rectInFlight || rectPending);


export const S = {
  cfg: null, charSpec: BUILTIN_DAZHUANG, ready: false,
  x: 0, y: 0, coordScale: 1,
  work: { x: 0, y: 0, w: 1920, h: 1080 },
  monitors: [],
  slide: null, dragging: false, dragPrev: 'glance',
  dragSeq: 0, dragGrab: null, dragPolling: false,
  dragSamples: [], phys: null,
  hoverInside: false, hoverT0: 0, shyUntil: 0, typingUntil: 0,
  typingActive: false, shyActive: false,
  musicOn: false, musicLoudT0: 0, musicLoudLast: 0, noteAt: 0, audioAt: 0,
  remind: null, lastKey: 0, hidden: false, autoHidden: false,
  clipText: '', clipAt: 0, followPausedUntil: 0,
  seat: null, seatDirty: false, skipNextSeatFall: false, attached: null, dropHoldId: 0, snapHold: null, seatApplied: null, statSaveAt: 0, maskAt: 0, lastMask: null,
  lastMaskAct: '', lastMaskScale: 0,
  lastRenderAt: 0, saveAt: 0, dirty: false,
  panelOpen: false, volAt: 0, lastVolume: null,
  fullscreen: false,
  holdStartAt: 0, holdX: 0, holdY: 0, holdRing: null, lastPtrAt: 0,
  hoverPreview: null, // 动作界面划过预览: {restore, remain} 移开恢复原动作
  previewUntil: 0,
  lastTapAt: 0,
  // 圆环快捷菜单
  ring: null, ringInfo: null, ringOpening: false, ringResolving: false,
  lastRightOpenAt: 0, rightDownAt: 0,
  // 吸附边缘偷看：{ side: 'left'|'right'|'top'|'bottom' }
  peek: null, peekCursorAt: 0, peekCur: null,
  // 上次 applyConfig 已生效的 snap_edge 值（null=尚未应用）：只在开关真正
  // 切换时才强制进/出偷看，见 applyConfig 处说明
  snapEdgeApplied: null,
  // 传送演出（新建文件夹围观 / 右键召唤删除）
  show: null,
  // 多只大壮碰撞
  collide: { vx: 0, vy: 0 }, instAt: 0, instBusy: false,
  // 安卓透明穿透：静态裁切矩形（相对画布左上角）与上次计算时间
  crop: null, cropAt: 0
};

export const wall = () => Date.now() / 1000;
export const now = () => performance.now() / 1000;
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

let rectPending = null;
let rectInFlight = false;
let rectPromise = Promise.resolve();
// 面板命令/角色变更串行队列（见 bindEvents 处说明）
let panelCmdChain = Promise.resolve();
export const enqueuePanelCmd = fn => {
  panelCmdChain = panelCmdChain.then(fn, fn);
  return panelCmdChain;
};

let rectLastSent = null;
export function pushWindowRect(x, y, w, h) {
  const rx = Math.round(x), ry = Math.round(y);
  // 与已发送/待发送矩形完全相同就不发 IPC（抛飞顶点慢速段、静止轮询常见）
  const ref = rectPending || rectLastSent;
  if (ref && ref.x === rx && ref.y === ry && ref.w === w && ref.h === h) {
    return rectPromise;
  }
  rectPending = { x: rx, y: ry, w, h };
  if (rectInFlight) return rectPromise;
  rectPromise = (async () => {
    rectInFlight = true;
    try {
      while (rectPending) {
        const r = rectPending;
        rectPending = null;
        rectLastSent = r;
        const res = await bridge.setWindowRect(r.x, r.y, r.w, r.h);
        // 原生按「最大重叠显示器」设置物理尺寸并返回该显示器的缩放：
        // 用它同步坐标比例与画布后备尺寸，WebView dpr 与窗口物理尺寸不一致时
        // 人物也不会自己变大 / 被裁
        if (res && Number.isFinite(res.scale) && res.scale > 0 && !S.dragging) {
          S.coordScale = res.scale;
          engine.setWinScale(res.scale);
        }
      }
    } finally {
      rectInFlight = false;
    }
  })();
  return rectPromise;
}

export function log(msg) {
  try {
    if (window.__TAURI__ && window.__TAURI__.core) {
      window.__TAURI__.core.invoke('debug_log', { msg: String(msg) });
    }
  } catch (e) { /* 忽略 */ }
}

window.addEventListener('error', e => log('ERROR ' + e.message + ' @' + e.filename + ':' + e.lineno));
window.addEventListener('unhandledrejection', e => {
  const r = e.reason;
  log('REJECT ' + (r && (r.stack || r.message || String(r))));
});

