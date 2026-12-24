// 全屏穿透特效层：圆环快捷菜单、纸飞机、废纸团
// 所有坐标与尺寸都是桌面物理像素（画布后备尺寸 = 虚拟屏幕物理尺寸）
const canvas = document.getElementById('fx');
const ctx = canvas.getContext('2d');
const TAURI = window.__TAURI__;

let origin = { x: 0, y: 0 };
// 分层 scene（M11）：圆环与纸飞机/废纸团互不覆盖，clear 只清指定层；
// 每层自带 t0，plane-ball 的 ball 阶段单独计时不跳变
const scenes = { ring: null, fx: null };
let rafId = 0;

const KIND_ICON = { dir: '📁', file: '📄', url: '🌐', add: '＋' };
const FONT = '"Microsoft YaHei UI","Microsoft YaHei","PingFang SC",sans-serif';

function resize(w, h) {
  const dpr = window.devicePixelRatio || 1;
  const vw = window.innerWidth || 1;
  const vh = window.innerHeight || 1;
  const pw = Math.max(1, Math.round(w || vw * dpr));
  const ph = Math.max(1, Math.round(h || vh * dpr));
  if (canvas.width !== pw) canvas.width = pw;
  if (canvas.height !== ph) canvas.height = ph;
  canvas.style.width = (pw / dpr) + 'px';
  canvas.style.height = (ph / dpr) + 'px';
}

function toLocal(px, py) {
  return [px - origin.x, py - origin.y];
}

// 圆环扇区内的文字排版：名字过长时先缩字号，缩到最小还放不下就截断加省略号。
// 返回最终字号，保证文字宽度永远不超过 maxW（不会被撑到相邻扇区或圆环外）。
function fitLabel(c, text, maxW, maxFont = 12, minFont = 9) {
  let font = maxFont;
  const setFont = f => { c.font = `500 ${f}px ${FONT}`; };
  setFont(font);
  let str = String(text == null ? '' : text);
  while (font > minFont && c.measureText(str).width > maxW) {
    font = Math.max(minFont, Math.round((font - 0.5) * 10) / 10);
    setFont(font);
  }
  if (c.measureText(str).width > maxW) {
    let cut = str;
    while (cut.length > 1 && c.measureText(cut + '…').width > maxW) cut = cut.slice(0, -1);
    if (cut.length < str.length) str = cut.replace(/\s+$/, '') + '…';
  }
  return { str, font };
}

function drawRing(s, t) {
  const [cx, cy] = toLocal(s.cx, s.cy);
  const R = s.r || 112;
  const u = R / 112;
  const r0 = R * 0.42;
  const items = Array.isArray(s.items) ? s.items : [];
  const n = items.length;
  const appear = Math.min(1, (t - s.t0) / 170);
  const ease = 1 - Math.pow(1 - appear, 3);
  const k = 0.78 + 0.22 * ease;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(k, k);
  ctx.globalAlpha = ease;

  // 外圈柔和投影 + 深色玻璃渐变底盘
  ctx.save();
  ctx.shadowColor = 'rgba(8, 15, 32, 0.55)';
  ctx.shadowBlur = 22 * u;
  ctx.shadowOffsetY = 6 * u;
  ctx.beginPath();
  ctx.arc(0, 0, R, 0, Math.PI * 2);
  ctx.arc(0, 0, r0, 0, Math.PI * 2, true);
  const baseGrad = ctx.createRadialGradient(0, -R * 0.35, r0 * 0.4, 0, 0, R);
  baseGrad.addColorStop(0, 'rgba(38, 49, 74, 0.90)');
  baseGrad.addColorStop(1, 'rgba(17, 24, 39, 0.92)');
  ctx.fillStyle = baseGrad;
  ctx.fill('evenodd');
  ctx.restore();

  // 扇区高光、分隔线与文字
  if (n > 0) {
    const step = (Math.PI * 2) / n;
    for (let i = 0; i < n; i++) {
      const a0 = -Math.PI / 2 + i * step;
      const a1 = a0 + step;
      const isAct = s.active === i;
      if (isAct) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(0, 0, R - 1.5 * u, a0 + 0.018, a1 - 0.018);
        ctx.arc(0, 0, r0 + 1.5 * u, a1 - 0.018, a0 + 0.018, true);
        ctx.closePath();
        const hi = ctx.createRadialGradient(0, 0, r0, 0, 0, R);
        hi.addColorStop(0, 'rgba(37, 99, 235, 0.92)');
        hi.addColorStop(1, 'rgba(56, 189, 248, 0.96)');
        ctx.fillStyle = hi;
        ctx.fill();
        ctx.lineWidth = 1.6 * u;
        ctx.strokeStyle = 'rgba(224, 242, 254, 0.85)';
        ctx.stroke();
        ctx.restore();
      }
      ctx.beginPath();
      ctx.moveTo(Math.cos(a0) * (r0 + 2 * u), Math.sin(a0) * (r0 + 2 * u));
      ctx.lineTo(Math.cos(a0) * (R - 2 * u), Math.sin(a0) * (R - 2 * u));
      ctx.lineWidth = 1 * u;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.11)';
      ctx.stroke();
      const am = a0 + step / 2;
      const rm = (R + r0) / 2;
      const it = items[i];
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(Math.cos(a0) * r0, Math.sin(a0) * r0);
      ctx.arc(0, 0, R, a0, a1);
      ctx.lineTo(Math.cos(a1) * r0, Math.sin(a1) * r0);
      ctx.arc(0, 0, r0, a1, a0, true);
      ctx.closePath();
      ctx.clip();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
      ctx.shadowBlur = 4 * u;
      ctx.fillStyle = '#f8fafc';
      ctx.font = `600 ${19 * u}px ${FONT}`;
      ctx.fillText(KIND_ICON[it.kind] || '📄', Math.cos(am) * rm, Math.sin(am) * rm - 9 * u);
      const chord = Math.max(26 * u, 2 * rm * Math.sin(Math.min(step, Math.PI) / 2) - 10 * u);
      const fitted = fitLabel(ctx, it.label, Math.min(chord, 84 * u), 11.5 * u, 8.5 * u);
      ctx.fillStyle = isAct ? '#ffffff' : (it.kind === 'add' ? 'rgba(186, 230, 253, 0.96)' : 'rgba(241, 245, 249, 0.95)');
      ctx.fillText(fitted.str, Math.cos(am) * rm, Math.sin(am) * rm + 12.5 * u);
      ctx.restore();
    }
  }

  // 外缘 / 内缘细高光环
  ctx.beginPath();
  ctx.arc(0, 0, R, 0, Math.PI * 2);
  ctx.lineWidth = 1.6 * u;
  ctx.strokeStyle = 'rgba(148, 210, 255, 0.36)';
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(0, 0, r0, 0, Math.PI * 2);
  ctx.lineWidth = 1.2 * u;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.stroke();

  // 中心设置圆钮
  const hubR = r0 - 4 * u;
  ctx.beginPath();
  ctx.arc(0, 0, hubR, 0, Math.PI * 2);
  if (s.active === -2) {
    const hg = ctx.createRadialGradient(0, -hubR * 0.2, 2, 0, 0, hubR);
    hg.addColorStop(0, 'rgba(56, 189, 248, 0.98)');
    hg.addColorStop(1, 'rgba(37, 99, 235, 0.94)');
    ctx.fillStyle = hg;
  } else {
    ctx.fillStyle = 'rgba(25, 34, 52, 0.94)';
  }
  ctx.fill();
  ctx.lineWidth = 1.4 * u;
  ctx.strokeStyle = s.active === -2 ? 'rgba(224, 242, 254, 0.9)' : 'rgba(148, 210, 255, 0.28)';
  ctx.stroke();
  ctx.fillStyle = '#f8fafc';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `600 ${13 * u}px ${FONT}`;
  ctx.fillText('设置', 0, 1 * u);
  ctx.restore();
}

function bezier(p0, c, p1, e) {
  const u = 1 - e;
  return [
    u * u * p0[0] + 2 * u * e * c[0] + e * e * p1[0],
    u * u * p0[1] + 2 * u * e * c[1] + e * e * p1[1]
  ];
}

function drawPlaneAt(x, y, ang, size) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(ang);
  ctx.beginPath();
  ctx.moveTo(size, 0);
  ctx.lineTo(-size * 0.8, -size * 0.55);
  ctx.lineTo(-size * 0.35, 0);
  ctx.lineTo(-size * 0.8, size * 0.55);
  ctx.closePath();
  ctx.fillStyle = 'rgba(255,255,255,0.96)';
  ctx.fill();
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = 'rgba(60,78,110,0.9)';
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-size * 0.35, 0);
  ctx.lineTo(size, 0);
  ctx.stroke();
  ctx.restore();
}

function drawBallAt(x, y, r, rot) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.beginPath();
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2;
    const rr = r * (0.82 + (0.18 * ((i * 7) % 3)) / 2);
    const px = Math.cos(a) * rr;
    const py = Math.sin(a) * rr;
    if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = 'rgba(248,249,252,0.97)';
  ctx.fill();
  ctx.lineWidth = 1.3;
  ctx.strokeStyle = 'rgba(70,84,110,0.95)';
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-r * 0.5, -r * 0.2);
  ctx.lineTo(r * 0.1, r * 0.1);
  ctx.lineTo(r * 0.5, -r * 0.35);
  ctx.moveTo(-r * 0.2, r * 0.5);
  ctx.lineTo(r * 0.35, r * 0.35);
  ctx.stroke();
  ctx.restore();
}

function drawPlane(s, t) {
  const p = Math.min(1, (t - s.t0) / (s.dur || 900));
  const e = p * p * (3 - 2 * p);
  const sc = Math.max(1, s.scale || window.devicePixelRatio || 1);
  const a = toLocal(s.x0, s.y0);
  const b = toLocal(s.x1, s.y1);
  const c = [(a[0] + b[0]) / 2, Math.min(a[1], b[1]) - 90 * sc];
  const [x, y] = bezier(a, c, b, e);
  const [x2, y2] = bezier(a, c, b, Math.min(1, e + 0.02));
  drawPlaneAt(x, y, Math.atan2(y2 - y, x2 - x), (s.size || 26) * sc);
  return p >= 1;
}

function drawBall(s, t) {
  const p = Math.min(1, (t - (s.ballT0 || s.t0)) / (s.dur || 420));
  const sc = Math.max(1, s.scale || window.devicePixelRatio || 1);
  const [x, y] = toLocal(s.x, s.y);
  drawBallAt(x, y, (s.size || 22) * sc * (0.55 + 0.45 * p), p * 3.2);
  return p >= 1;
}

function drawBallFly(s, t) {
  const p = Math.min(1, (t - s.t0) / (s.dur || 600));
  const e = p * p;
  const sc = Math.max(1, s.scale || window.devicePixelRatio || 1);
  const a = toLocal(s.x0, s.y0);
  const b = toLocal(s.x1, s.y1);
  const c = [(a[0] + b[0]) / 2, Math.min(a[1], b[1]) - 120 * sc];
  const [x, y] = bezier(a, c, b, e);
  drawBallAt(x, y, (s.size || 20) * sc, p * 9);
  return p >= 1;
}

function frame() {
  rafId = 0;
  const t = performance.now();
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  // 先画特效层再画圆环，圆环永远在最上
  const fxScene = scenes.fx;
  if (fxScene) {
    let done = false;
    if (fxScene.type === 'plane') done = drawPlane(fxScene, t);
    else if (fxScene.type === 'ball') done = drawBall(fxScene, t);
    else if (fxScene.type === 'ball-fly') done = drawBallFly(fxScene, t);
    else if (fxScene.type === 'plane-ball') {
      if (!fxScene.planeDone) {
        fxScene.planeDone = drawPlane(fxScene, t);
      }
      if (fxScene.planeDone) {
        // ball 阶段从纸飞机结束时单独计时，进度不跳变（M11）
        if (!fxScene.ballT0) fxScene.ballT0 = t;
        done = drawBall({ ...fxScene, x: fxScene.x1, y: fxScene.y1, dur: 420 }, t);
      }
    }
    if (done) {
      if (fxScene.keep) {
        fxScene.ballDone = true;
      } else {
        scenes.fx = null;
      }
    }
  }
  if (scenes.ring) drawRing(scenes.ring, t);
  // 圆环入场展开后处于静止态时不空转 rAF；有鼠标/指令变化时再由 apply() 触发单帧重绘
  const ringAnimating = !!(scenes.ring && (t - scenes.ring.t0 < 200));
  const fxAnimating = !!(scenes.fx && !(scenes.fx.keep && scenes.fx.ballDone));
  if (ringAnimating || fxAnimating) scheduleFrame();
}

function scheduleFrame() {
  if (!rafId) rafId = requestAnimationFrame(frame);
}

function apply(payload) {
  if (!payload) return;
  if (payload.ox !== undefined) origin = { x: payload.ox || 0, y: payload.oy || 0 };
  if (payload.w && payload.h) resize(payload.w, payload.h);
  if (payload.type === 'clear') {
    // 只清指定层；旧调用无 layer 时两层都清（兼容）
    if (payload.layer === 'ring' || payload.layer === 'fx') scenes[payload.layer] = null;
    else { scenes.ring = null; scenes.fx = null; }
    scheduleFrame();
    return;
  }
  const layer = payload.type === 'ring' ? 'ring' : 'fx';
  const prev = scenes[layer];
  const same = prev && prev.type === payload.type && prev.id === payload.id;
  scenes[layer] = { ...payload, t0: same ? prev.t0 : performance.now(), ballT0: same ? prev.ballT0 : 0 };
  scheduleFrame();
}

async function boot() {
  resize();
  window.addEventListener('resize', () => resize());
  if (TAURI && TAURI.event) {
    await TAURI.event.listen('fx-cmd', e => apply(e.payload));
  }
  if (TAURI && TAURI.core) {
    try {
      const pending = await TAURI.core.invoke('fx_take_pending');
      if (Array.isArray(pending)) pending.forEach(apply);
    } catch (_) { /* 忽略 */ }
  }
}

boot().catch(e => console.error(e));
