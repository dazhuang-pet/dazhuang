// 飞向鼠标的投掷道具（袜子或自定义道具）：独立小窗沿抛物线飞行，命中后夸张星爆特效
import { SKIN_DIRS, DEFAULT_SKIN } from './config.js';
import { loadMediaFrames } from './anim_decoder.js';

const TAURI = window.__TAURI__;
const invoke = (cmd, args = {}) => TAURI.core.invoke(cmd, args);

const BOX = 180; // 命中特效大窗:星爆/冲击波/弹字需足够画布(与 Rust SOCK_BOX、tauri.conf 同步)
const SOCK_FLY_DUR = 0.5;
const FX_DUR = 1.15;

const canvas = document.getElementById('sock');
const ctx = canvas.getContext('2d');
let dpr = window.devicePixelRatio || 1;

function setupCanvas() {
  dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(BOX * dpr);
  canvas.height = Math.round(BOX * dpr);
  canvas.style.width = BOX + 'px';
  canvas.style.height = BOX + 'px';
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.scale(dpr, dpr);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
}

setupCanvas();
window.addEventListener('resize', setupCanvas);

let spriteFrames = null;
let spriteKey = '';
let spriteReqKey = ''; // 最近一次请求的 key，过期加载不覆盖缓存（M12）
let fly = null;
let fx = null;
let flySeq = 0; // 单飞序号：并发 onFly 只认最后一次
let rafId = 0;
let lastMoveAt = 0;
let lastMoveX = NaN, lastMoveY = NaN;
let curGen = null; // 当前飞袜代次（M17 来源仲裁）：过期动画的 move/hide 带旧 gen，Rust 侧忽略
let handledGen = null; // emit 与 pending 双投递同 gen 只处理一次，防飞行 t0 被重置

function scheduleFrame() {
  if (!rafId) rafId = requestAnimationFrame(frame);
}
function sockMove(cx, cy, force = false) {
  const t = performance.now();
  // IPC 节流：位置几乎没变且距上次 <16ms 就跳过；失败不抛未捕获 rejection
  if (!force && t - lastMoveAt < 16
    && Math.abs(cx - lastMoveX) < 0.5 && Math.abs(cy - lastMoveY) < 0.5) return;
  lastMoveAt = t; lastMoveX = cx; lastMoveY = cy;
  invoke('sock_move', { cx, cy, gen: curGen }).catch(() => {});
}
function sockHide() {
  invoke('sock_hide', { gen: curGen }).catch(() => {});
}

invoke('debug_log', { msg: 'sock boot ' + (TAURI ? 'tauri' : 'no-tauri') }).catch(() => {});
window.addEventListener('error', e => {
  invoke('debug_log', { msg: 'sock ERROR ' + e.message + ' @' + e.lineno }).catch(() => {});
});

async function getSpriteFrames(skin, spriteUrl) {
  const dir = SKIN_DIRS[skin] || SKIN_DIRS[DEFAULT_SKIN];
  const cand = (Array.isArray(spriteUrl) ? spriteUrl : [spriteUrl]).filter(Boolean);
  const key = cand.length ? ('url|' + cand.join('|')) : ('skin|' + dir);
  spriteReqKey = key;
  if (spriteFrames && spriteKey === key) return spriteFrames;

  // 候选依次尝试（覆盖目录缺文件时回退随包素材），最后再兜底默认皮肤
  const urls = cand.length
    ? [...cand, `assets/${dir}/sockfly.webp`, `assets/${SKIN_DIRS[DEFAULT_SKIN]}/sockfly.webp`]
    : [
        `assets/${dir}/sockfly.webp`,
        `assets/${SKIN_DIRS[DEFAULT_SKIN]}/sockfly.webp`
      ];

  const allBundledStatic = cand.length
    ? cand.every(u => /(^|\/)assets\/[^/]+\/.+\.webp(\?|$)/i.test(u))
    : true;
  const media = await loadMediaFrames(urls, '', { staticOnly: allBundledStatic });
  if (!media || !media.frames.length) return null;
  const frames = media.frames.map(f => {
    const c = document.createElement('canvas');
    const src = f.source;
    c.width = src.naturalWidth || src.width || 64;
    c.height = src.naturalHeight || src.height || 64;
    c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
    return { canvas: c, dur: f.dur || 0.12 };
  });
  // 只有仍是最近一次请求时才写缓存，过期加载不覆盖新皮肤（M12）
  if (spriteReqKey === key) { spriteFrames = frames; spriteKey = key; }
  return frames;
}

function activeSprite(elapsed, frames) {
  const list = frames || spriteFrames;
  if (!list || !list.length) return null;
  if (list.length === 1) return list[0].canvas;
  const total = list.reduce((a, f) => a + f.dur, 0);
  let t = elapsed % Math.max(0.05, total);
  for (const f of list) {
    if (t < f.dur) return f.canvas;
    t -= f.dur;
  }
  return list[0].canvas;
}

function drawSock(scale, elapsed, frames) {
  ctx.clearRect(0, 0, BOX, BOX);
  const sp = activeSprite(elapsed, frames);
  if (!sp) return;
  const fit = Math.min(1, (BOX * 0.88) / Math.max(1, sp.width * scale, sp.height * scale));
  const w = Math.max(2, sp.width * scale * fit);
  const h = Math.max(2, sp.height * scale * fit);
  ctx.drawImage(sp, (BOX - w) / 2, (BOX - h) / 2, w, h);
}

// 夸张命中特效:闪光 + 漫画爆裂 + 双冲击波 + 星爆粒子 + 「啪!」弹字 + 袜子拍扁
const FX_COLORS = ['#ffd93b', '#ff8a3b', '#ff4d6d', '#4dc9ff', '#8aff5a', '#ffffff'];
function easeOut(t) { return 1 - Math.pow(1 - t, 3); }
function drawImpact(t, elapsed) {
  ctx.clearRect(0, 0, BOX, BOX);
  const cx = BOX / 2, cy = BOX / 2;
  const k = Math.min(0.8, Math.max(0.425, fx.scale * 1.2)); // 特效独立下限,不随桌宠小缩放缩水
  // 1) 中心闪光(前 18%)
  if (t < 0.18) {
    const ft = t / 0.18;
    const r = (30 + 120 * easeOut(ft)) * k;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, `rgba(255,255,240,${(0.95 * (1 - ft)).toFixed(3)})`);
    g.addColorStop(0.5, `rgba(255,210,80,${(0.55 * (1 - ft)).toFixed(3)})`);
    g.addColorStop(1, 'rgba(255,160,40,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
  }
  // 2) 漫画爆裂尖角(弹入后淡出)
  const burstT = Math.min(1, t / 0.22);
  const burstR = (40 + 95 * easeOut(burstT)) * k;
  const burstA = t < 0.45 ? 0.95 : Math.max(0, 0.95 * (1 - (t - 0.45) / 0.35));
  if (burstA > 0.01) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-0.12 + 0.25 * easeOut(burstT));
    ctx.beginPath();
    const spikes = 14;
    for (let i = 0; i < spikes * 2; i++) {
      const ang = (i / (spikes * 2)) * Math.PI * 2;
      const rr = i % 2 === 0 ? burstR : burstR * 0.38;
      const x = Math.cos(ang) * rr, y = Math.sin(ang) * rr;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fillStyle = `rgba(255,201,40,${burstA.toFixed(3)})`;
    ctx.fill();
    ctx.lineWidth = 5 * k;
    ctx.strokeStyle = `rgba(230,90,20,${burstA.toFixed(3)})`;
    ctx.stroke();
    ctx.restore();
  }
  // 3) 双冲击波圆环
  for (let ring = 0; ring < 2; ring++) {
    const rt = (t - ring * 0.14) / 0.75;
    if (rt <= 0 || rt >= 1) continue;
    ctx.beginPath();
    ctx.arc(cx, cy, (18 + 150 * easeOut(rt)) * k, 0, Math.PI * 2);
    ctx.lineWidth = Math.max(1, (9 - 8 * rt) * k);
    ctx.strokeStyle = `rgba(255,${ring ? 150 : 220},60,${(0.85 * (1 - rt)).toFixed(3)})`;
    ctx.stroke();
  }
  // 4) 袜子拍扁回弹(前 45%):横向拉宽、纵向压扁后弹回消失（限制在 BOX 范围内防裁切）
  if (t < 0.45) {
    const sp = activeSprite(elapsed, fx.frames);
    if (sp) {
      const sq = Math.sin(Math.min(1, t / 0.45) * Math.PI);
      const baseScale = fx.scale * 0.8;
      const fit = Math.min(1, (BOX * 0.6) / Math.max(1, sp.width * baseScale, sp.height * baseScale));
      const w = sp.width * baseScale * fit * (1 + 0.55 * sq);
      const h = sp.height * baseScale * fit * (1 - 0.4 * sq);
      ctx.save();
      ctx.globalAlpha = 1 - Math.max(0, (t - 0.3) / 0.15);
      ctx.drawImage(sp, cx - w / 2, cy - h / 2, w, h);
      ctx.restore();
    }
  }
  // 5) 星爆粒子:24 颗四角星 + 彩纸屑,重力下坠
  const fade = Math.pow(1 - t, 1.2);
  for (let i = 0; i < 24; i++) {
    const ang = (i / 24) * Math.PI * 2 + (i % 3) * 0.13;
    const dist = (24 + (95 + (i % 5) * 18) * easeOut(t)) * k;
    const x = cx + Math.cos(ang) * dist;
    const y = cy + Math.sin(ang) * dist + 55 * t * t * k;
    const s = Math.max(1.5, (11 - 7 * t) * k * (0.7 + (i % 4) * 0.18));
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(ang + t * 5);
    ctx.globalAlpha = fade;
    ctx.fillStyle = FX_COLORS[i % FX_COLORS.length];
    ctx.beginPath();
    ctx.moveTo(0, -s); ctx.lineTo(s * 0.32, 0); ctx.lineTo(0, s); ctx.lineTo(-s * 0.32, 0);
    ctx.closePath(); ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-s, 0); ctx.lineTo(0, s * 0.32); ctx.lineTo(s, 0); ctx.lineTo(0, -s * 0.32);
    ctx.closePath(); ctx.fill();
    ctx.restore();
  }
  // 6) 「啪!」弹字:过冲放大后上浮淡出
  const popT = Math.min(1, t / 0.28);
  const pop = popT < 0.7 ? easeOut(popT / 0.7) * 1.35 : 1.35 - 0.35 * easeOut((popT - 0.7) / 0.3);
  const textA = t < 0.65 ? 1 : Math.max(0, 1 - (t - 0.65) / 0.35);
  if (textA > 0.01) {
    const fontPx = Math.round(54 * k);
    const halfW = fontPx * 0.95 * pop + 6 * k;
    const halfH = fontPx * 0.65 * pop + 6 * k;
    const tx = Math.min(Math.max(halfW, cx + 62 * k), Math.max(halfW, BOX - halfW));
    const ty = Math.min(Math.max(halfH, cy - 68 * k - 26 * t * k), Math.max(halfH, BOX - halfH));
    ctx.save();
    ctx.translate(tx, ty);
    ctx.rotate(-0.18);
    ctx.scale(pop, pop);
    ctx.globalAlpha = textA;
    ctx.font = `900 ${fontPx}px "Microsoft YaHei","PingFang SC",sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 10 * k;
    ctx.strokeStyle = '#c22e00';
    ctx.strokeText('啪!', 0, 0);
    ctx.fillStyle = '#fff3b0';
    ctx.fillText('啪!', 0, 0);
    ctx.restore();
  }
}

function frame() {
  rafId = 0;
  const t = performance.now() / 1000;
  if (fly) {
    // 首个真实动画帧才锁定起飞计时：避免冷建/唤醒首帧迟滞把 SOCK_FLY_DUR 吃掉导致跳过空中飞行
    if (fly.t0 === null) fly.t0 = t;
    const p = (t - fly.t0) / (fly.dur || SOCK_FLY_DUR);
    if (p < 1) {
      const x = fly.x0 + (fly.tx - fly.x0) * p;
      const y = fly.y0 + (fly.ty - fly.y0) * p - 4 * fly.arc * p * (1 - p);
      drawSock(fly.scale, t - fly.t0, fly.frames);
      sockMove(x, y);
      scheduleFrame();
      return;
    }
    const { tx, ty, scale, frames } = fly;
    fly = null;
    sockMove(tx, ty, true);
    fx = { t0: t, scale, tx, ty, frames };
  }
  if (fx) {
    const age = t - fx.t0;
    if (age >= FX_DUR) {
      fx = null;
      ctx.clearRect(0, 0, BOX, BOX);
      sockHide();
      return;
    }
    // 震屏:命中后 0.3 秒窗口抖动衰减
    const shake = age < 0.3 ? (1 - age / 0.3) * 7 : 0;
    sockMove(fx.tx + (Math.random() * 2 - 1) * shake,
      fx.ty + (Math.random() * 2 - 1) * shake);
    drawImpact(age / FX_DUR, age);
    scheduleFrame();
  }
}

async function onFly(p) {
  // 代次仲裁：比当前代次旧的 sock-fly（乱序到达）直接丢弃（M17）
  const nextGen = typeof p.gen === 'number' ? p.gen : null;
  if (nextGen !== null) {
    if (curGen !== null && nextGen < curGen) return;
    if (handledGen === nextGen) return;
  }
  const seq = ++flySeq;
  if (Math.abs((window.devicePixelRatio || 1) - dpr) > 0.01) setupCanvas();
  let sp = null;
  try {
    sp = await getSpriteFrames(p.skin || DEFAULT_SKIN, p.spriteUrls || p.spriteUrl || '');
  } catch (_) { sp = null; }
  if (seq !== flySeq) return; // 已被更新的 onFly 取代，过期结果丢弃
  if (nextGen !== null) {
    if (curGen !== null && nextGen < curGen) return;
    handledGen = nextGen;
    curGen = nextGen;
  }
  if (!sp) {
    // sprite 加载失败必须 hide，否则空白窗常驻起点（M12）
    fly = null; fx = null;
    ctx.clearRect(0, 0, BOX, BOX);
    sockHide();
    return;
  }
  const y0 = p.y0, ty = p.ty;
  fly = {
    t0: null,
    x0: p.x0, y0, tx: p.tx, ty,
    scale: p.scale || 0.4,
    dur: Number.isFinite(Number(p.flyDur)) && Number(p.flyDur) > 0
      ? Number(p.flyDur) : SOCK_FLY_DUR,
    frames: sp,
    arc: Math.max(40, 90 * (p.scale || 0.4)) * dpr
  };
  fx = null;
  drawSock(fly.scale, 0, fly.frames);
  sockMove(fly.x0, fly.y0, true);
  scheduleFrame();
}

async function onPreload(p) {
  if (!p || fly || fx) return;
  try {
    await getSpriteFrames(p.skin || DEFAULT_SKIN, p.spriteUrls || p.spriteUrl || '');
  } catch (_) {}
}

async function boot() {
  if (TAURI && TAURI.event) {
    // 先等事件监听全部就绪，再 take_pending，消除“刚注册完前投递被吞”竞态
    await TAURI.event.listen('sock-fly', e => onFly(e.payload || {}))
      .catch(e => invoke('debug_log', { msg: 'sock listen fail ' + e }).catch(() => {}));
    await TAURI.event.listen('sock-preload', e => onPreload(e.payload || {})).catch(() => {});
    await TAURI.event.listen('window-sync', setupCanvas).catch(() => {});
  }
  if (TAURI && TAURI.core) {
    try {
      const p = await invoke('sock_take_pending');
      if (p) {
        await onFly(p);
        return;
      }
      const pre = await invoke('sock_take_preload');
      if (pre) await onPreload(pre);
    } catch (_) {}
  }
}

boot();
