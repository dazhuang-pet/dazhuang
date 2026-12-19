// 渲染引擎：多角色/多帧/动图合成、眨眼、腿部/手部微动、举牌、气泡、音符、特效
import {
  HIP_RATIO, POSE_CANVAS, DEFAULT_SCALE, SCALE_MIN, SCALE_MAX, DWELL, DEFAULT_SKIN,
  STRUGGLE_GRAB_BY_SKIN, EYE_FIXED, EYE_FIXED_BY_SKIN, POSE_LAYOUT, POSE_LAYOUT_BY_SKIN,
  MICRO_MOTION, MICRO_MOTION_BY_SKIN
} from './config.js';
import { BUILTIN_DAZHUANG, resolveAssetUrls, inferLegacyRefSize } from './character.js';
import { loadMediaFrames } from './anim_decoder.js';
import { buildClosedMap } from './eyes.js';
import { computeAutoFit } from './matting.js';

// 动作切换短交叉淡化 150ms：配合各动作体型校正，减少忽大忽小的跳变感；时长短不叠出明显残影
const SWITCH_FADE = 0.15;
const LEG_PERIOD = 3.4;
const LEG_SWING = 0.06;
const FX_DUR = 0.55;
const HAND_TAP_DUR = 0.18;
const DEFAULT_HAND_BOX_L = [0.205, 0.44, 0.440, 0.605];
const DEFAULT_HAND_BOX_R = [0.590, 0.43, 0.855, 0.605];
const DEFAULT_SHY_HAND_BOX = [0.300, 0.095, 0.475, 0.215];
const DEFAULT_SHY_CHEEK = [[0.545, 0.325, 0.058], [0.695, 0.320, 0.050]];
const SCRATCH_GAP = [1.8, 3.2];
const SCRATCH_DUR = 1.0;
// 真人每分钟眨眼 15~20 次，对应 3.0~7.5s 的随机间隔
const BLINK_GAP = [2.0, 6.0]; // 真人约10~20次/分，随机间隔
// 单次眨眼总时长：配合 blinkCurve 半闭过渡，闭眼图 alpha>=0.5 的显示时长约 0.65 倍总时长，
// 下限 0.22s 保证闭眼至少显示约 140ms，不再闪一下就没
const BLINK_DUR = [0.22, 0.34];
// 打字时也不该每敲一下眨一次：两次眨眼之间至少隔这么久
const BLINK_TYPING_GAP = 2.6;
const KEY_ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
const KEY_INDENT = [0.0, 0.28, 0.72];
const MAX_BUBBLES = 6;
const BUBBLE_LIFE = 1.15;
const NOTE_LIFE = 2.1;
const NOTE_GLYPHS = ['♪', '♫', '♩', '♬'];
const NOTE_COLORS = ['#ffbe54', '#ff9478', '#74c0ff'];
const NOTE_SPOTS = [[0.250, 0.200], [0.195, 0.100], [0.325, 0.045],
  [0.675, 0.045], [0.805, 0.100], [0.750, 0.200]];

const FONT_STACK = '"Microsoft YaHei UI","Microsoft YaHei","PingFang SC","Hiragino Sans GB","Noto Sans SC",sans-serif';
// 举牌作为日常动作显示时（非提醒触发）双手之间牌面轮换的温馨文案
const SIGN_PHRASES = [
  '大壮最爱主人了', '主人今天辛苦啦', '记得喝水哦', '大壮陪着你',
  '主人最棒了', '休息一下眼睛吧', '今天也要开心呀', '大壮给你加油'
];
const SIGN_PHRASE_DUR = 5;

// 眨眼开合曲线：返回值作闭眼图叠加 alpha，0=睁眼 1=全闭，中间值即半闭过渡
export function blinkCurve(p) {
  if (p < 0.25) return p / 0.25;
  if (p < 0.55) return 1;
  return Math.max(0, 1 - (p - 0.55) / 0.45);
}

export function keyPos(ch) {
  if (ch.length === 1 && ch >= '0' && ch <= '9') {
    return [0, 0.05 + 0.075 * Number(ch)];
  }
  const low = ch.toLowerCase();
  for (let r = 0; r < KEY_ROWS.length; r++) {
    const i = KEY_ROWS[r].indexOf(low);
    if (i >= 0) return [r, (KEY_INDENT[r] + i + 0.5) / 10.6];
  }
  return [1, 0.5];
}

const nowSec = () => performance.now() / 1000;
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const ease = t => t * t * (3 - 2 * t);

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

function sourceWidth(src) {
  return src.naturalWidth || src.videoWidth || src.width || 1;
}

function sourceHeight(src) {
  return src.naturalHeight || src.videoHeight || src.height || 1;
}

function normalizeRefCanvas(src, refSize) {
  if (!Array.isArray(refSize) || refSize.length < 2) return src;
  const rw = Math.round(Number(refSize[0]) || 0);
  const rh = Math.round(Number(refSize[1]) || 0);
  if (rw <= 0 || rh <= 0) return src;
  const iw = sourceWidth(src);
  const ih = sourceHeight(src);
  if (iw === rw && ih === rh) return src;
  const k = Math.min(rw / iw, rh / ih);
  const dw = Math.max(1, Math.round(iw * k));
  const dh = Math.max(1, Math.round(ih * k));
  const c = makeCanvas(rw, rh);
  const cx = c.getContext('2d', { willReadFrequently: true });
  cx.imageSmoothingEnabled = true;
  cx.imageSmoothingQuality = 'high';
  const dx = Math.round((rw - dw) / 2), dy = Math.round((rh - dh) / 2);
  cx.drawImage(src, 0, 0, iw, ih, dx, dy, dw, dh);
  // 宽高比不一致时内容被 letterbox 居中缩小：锚点/眼位标定是 ref 坐标系，
  // 必须按同一变换映射到新画布，否则锚点与眨眼框整体偏移（M18）
  c._norm = { dx, dy, dw, dh, rw, rh };
  return c;
}

// ref 坐标 -> letterbox 后画布坐标；无 _norm（尺寸一致）时原样返回
function normPt(src, x, y) {
  const n = src && src._norm;
  if (!n) return [x, y];
  return [n.dx + x * n.dw / n.rw, n.dy + y * n.dh / n.rh];
}
function normBox(src, box) {
  if (!Array.isArray(box) || box.length < 4) return box;
  const [x0, y0] = normPt(src, box[0], box[1]);
  const [x1, y1] = normPt(src, box[2], box[3]);
  return box.length >= 5 && Number.isFinite(Number(box[4]))
    ? [x0, y0, x1, y1, Number(box[4])]
    : [x0, y0, x1, y1];
}
function normBoxes(src, boxes) {
  return Array.isArray(boxes) ? boxes.map(b => normBox(src, b)) : boxes;
}

export class Engine {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.scale = DEFAULT_SCALE;
    this.maxScale = 4;
    this.dpr = 1;
    this.ps = DEFAULT_SCALE;
    this.scaleCache = new Map();
    this.hip = HIP_RATIO;
    this._origCanvas = null;
    this.charSpec = BUILTIN_DAZHUANG;
    this.charId = BUILTIN_DAZHUANG.id;
    this.variantId = DEFAULT_SKIN;
    this.skin = DEFAULT_SKIN;
    this.sockBlack = true;
    this.charRev = 0;
    this.CW = POSE_CANVAS.W;
    this.CH = POSE_CANVAS.H;
    this.anchorX = POSE_CANVAS.anchorX;
    this.anchorY = POSE_CANVAS.anchorY;
    this.headTopY = 125;
    this.feetY = 605;
    this.W = 226;
    this.H = 500;
    this.petH = 278;
    this.headroom = 110;
    // 安卓悬浮窗无法做像素级穿透，头顶留白会挡住下方应用的点击，
    // 因此安卓端把头顶留白压成 0，窗口只包住人物本身
    this.headroomFlat = false;
    this.stage = null;
    this.stageCtx = null;
    this.scratch = null;
    this.scratchCtx = null;
    this.blend = null;
    this.sprites = new Map();
    this.closed = new Map();
    this.actionFrames = new Map();
    this.poseTransform = new Map();
    this.sig = new Map();
    this.legBoxCache = new Map();
    this.legSwingCache = new Map();
    this.microCache = new Map();
    this.hitMaskCache = new Map();
    this._stageMaskKey = '';
    this._lastMaskObj = null;
    this._lastRenderSway = 0;
    this._lastRenderTilt = 0;
    this.history = [];
    this.shuffleBag = []; // 随机模式公平轮播袋：勾选动作每轮各播一次再洗牌
    this.seqMode = false;
    this.loopOrder = [];
    this.actionOrder = [];
    this.dragging = false;
    this.phys = false;
    this.remind = false;
    this.handT0 = -10;
    this.handSide = 1;
    this.scratchT0 = -10;
    this.scratchNext = 0;
    this.bubbles = [];
    this.notes = [];
    this.fx = [];
    this.board = null;
    this.osd = null;
    this.squashK = 1;
    // 拖拽阻尼单摆物理状态（绕抓取锚点旋转，零平移偏移）
    this.dragAngle = 0;
    this.dragOmega = 0;
    this.dragVelX = 0;
    this.dragVelY = 0;
    this.dragAccX = 0;
    this.dragAccY = 0;
    this.dragLastPushT = 0;
    this.dragShake = 0;
    // 拖拽 360°/无限旋转画布外扩留白（仅拖拽移动时按需开启，松手归零）
    this.spinPadL = 0;
    this.spinPadR = 0;
    this.spinPadT = 0;
    this.spinPadB = 0;
    this.spinPadLc = 0;
    this.spinPadRc = 0;
    this.spinPadTc = 0;
    this.spinPadBc = 0;
    // 安卓悬浮窗不能像桌面透明窗那样随时放大画布：关闭拖拽旋转外扩，拖拽只移动窗口
    this.dragSpinDisabled = false;
    // 待机脏重绘标志
    this._dirty = true;
    this._lastPeekTilt = 0;
    this._lastThrowMirror = false;
    // 窗口真实物理缩放（原生 set_window_rect 返回的显示器缩放）；0 表示按 WebView dpr
    this.winScale = 0;
    this._webDpr = 1;
    // 犯困 / 睡着时头顶飘 Z（总开关，由 petmain 按配置设置）
    this.zzzEnabled = true;
    // 吸附屏幕边缘偷看时的头部倾角（弧度），朝向光标
    this.peekTilt = 0;
    // 传送门特效：{ t0, dur, dir: 'in' | 'out' }
    this.portal = null;
    this.throwMirror = false; // 扔袜子后两帧随鼠标位置左右镜像（原图手朝左）
    this.forceLoop = false; // 悬停预览期间强制循环当前动作（含 once 模式）
    // 打字流汗：最近按键时间戳 → 每秒按键数 → 汗量
    this.keyTimes = [];
    this.sweat = 0;
    this.sweatDrops = [];
    this.lastSweatSpawn = 0;
    this._lastFrameNow = 0;
    this._stageRendered = false;
    this._lastBoardIdx = -1;
    this.act = 'glance';
    this.prevAct = 'glance';
    this.actT0 = 0;
    this.dwellUntil = 0;
    this.blinkT0 = 0;
    this.blinkDur = 0.26;
    this.pendingBlink = false; // 淡化期内请求的眨眼顺延到淡化结束，不被吞
    this.lastBlinkFire = 0;
    this.nextBlink = nowSec() + rand(2.2, 6.2);
  }

  /**
   * 支持新签名 load(charSpec, variantId, opts) 与旧签名 load(skin, keepStyle / sockBlack)
   */
  async load(charSpecOrSkin, variantOrSockBlack, optsOrKeepStyle = {}) {
    let charSpec = charSpecOrSkin;
    let variantId = variantOrSockBlack;
    let opts = optsOrKeepStyle;
    if (!charSpec || typeof charSpec === 'string') {
      charSpec = BUILTIN_DAZHUANG;
      variantId = typeof charSpecOrSkin === 'string' && charSpecOrSkin ? charSpecOrSkin : DEFAULT_SKIN;
      opts = typeof variantOrSockBlack === 'boolean'
        ? { sockBlack: variantOrSockBlack, keepStyle: !!optsOrKeepStyle }
        : { keepStyle: !!variantOrSockBlack || !!(optsOrKeepStyle && optsOrKeepStyle.keepStyle) };
    }
    const keepStyle = !!(opts && opts.keepStyle);
    const sockBlack = opts && opts.sockBlack !== undefined ? !!opts.sockBlack : this.sockBlack;
    const urlOpts = {
      sockBlack,
      assetRoot: opts && opts.assetRoot,
      baseUrl: opts && opts.baseUrl
    };

    const kept = keepStyle ? {
      act: this.act, prevAct: this.prevAct, history: this.history,
      dwellUntil: this.dwellUntil, blinkT0: this.blinkT0,
      nextBlink: this.nextBlink, handT0: this.handT0, handSide: this.handSide,
      bubbles: this.bubbles, notes: this.notes, fx: this.fx,
      scratchT0: this.scratchT0, scratchNext: this.scratchNext
    } : null;

    const canvasCfg = charSpec.canvas || POSE_CANVAS;
    let CW = Math.max(64, Number(canvasCfg.width) || POSE_CANVAS.W);
    let CH = Math.max(64, Number(canvasCfg.height) || POSE_CANVAS.H);
    let anchorX = Number.isFinite(Number(canvasCfg.anchorX)) ? Number(canvasCfg.anchorX) : Math.round(CW * 0.5);
    let anchorY = Number.isFinite(Number(canvasCfg.anchorY)) ? Number(canvasCfg.anchorY) : Math.round(CH * 0.8);
    let headTopY = Number.isFinite(Number(canvasCfg.headTopY)) ? Number(canvasCfg.headTopY) : Math.round(CH * 0.14);
    let feetY = Number.isFinite(Number(canvasCfg.feetY)) ? Number(canvasCfg.feetY) : Math.round(CH * 0.9);
    const staticOnly = !!charSpec.builtin;

    const missingFrames = [];
    const loadedActions = await Promise.all(charSpec.actions.map(async act => {
      const ovAct = (act.skinOverrides && act.skinOverrides[variantId]) || null;
      const frameEntries = [];
      for (let fi = 0; fi < act.frames.length; fi++) {
        const f = act.frames[fi];
        const skinPose = fi === 0 ? ovAct
          : (ovAct && Array.isArray(ovAct.frames) ? ovAct.frames[fi] : null);
        const urls = resolveAssetUrls(charSpec, variantId, f.file, urlOpts);
        const media = await loadMediaFrames(urls, f.file, { staticOnly });
        if (!media || !media.frames.length) { missingFrames.push(`${act.id}:${f.file}`); continue; }
        for (const mf of media.frames) {
          const rawW = sourceWidth(mf.source);
          const rawH = sourceHeight(mf.source);
          const effRef = inferLegacyRefSize(f.file, rawW, rawH, f, skinPose);
          const source = normalizeRefCanvas(mf.source, effRef);
          const [ax, ay] = (Number.isFinite(f.ax) && Number.isFinite(f.ay))
            ? normPt(source, f.ax, f.ay) : [f.ax, f.ay];
          frameEntries.push({
            source,
            dur: mf.dur ?? f.dur ?? act.frameDur ?? 0.24,
            ax,
            ay,
            s: f.s,
            rot: Number(f.rot) || 0,
            flipX: !!f.flipX,
            flipY: !!f.flipY,
            sourceFrameIdx: fi
          });
        }
      }
      if (!frameEntries.length) return null;

      let closedImg = null;
      if (act.blink && act.blink.mode === 'frame' && act.blink.closedFile) {
        const cUrls = resolveAssetUrls(charSpec, variantId, act.blink.closedFile, urlOpts);
        const cMedia = await loadMediaFrames(cUrls, act.blink.closedFile, { staticOnly });
        if (cMedia && cMedia.frames.length) closedImg = cMedia.frames[0].source;
      }
      return { act, frameEntries, closedImg };
    }));

    const validActions = loadedActions.filter(Boolean);
    if (!validActions.length) {
      throw new Error(`角色「${charSpec.name || charSpec.id}」没有可用的动作图片`);
    }
    // 缺失动作/帧不再静默吞掉（M18）：记录报告供上层提示，绑定指向缺失动作也列出
    const loadedIds = new Set(validActions.map(v => v.act.id));
    const missingActions = charSpec.actions.map(a => a.id).filter(id => !loadedIds.has(id));
    const missingBindings = Object.entries(charSpec.bindings || {})
      .filter(([, target]) => target && !loadedIds.has(target))
      .map(([slot, target]) => `${slot}->${target}`);
    this.loadReport = { missingActions, missingFrames, missingBindings };
    if (missingActions.length || missingFrames.length) {
      console.warn('[engine] 资产缺失', this.loadReport);
    }

    // 变体设定隔离:skinOverrides[variantId] 优先,其次内置按皮肤表,
    // 最后动作共享基础值;旧版共享编辑未记录变体,按首个变体归属,
    // 其余变体回落各自按皮肤表,不继承首个变体的调整。
    const firstVariantId = charSpec.variants && charSpec.variants[0]
      ? charSpec.variants[0].id : null;
    const isLegacySharedEdit = act => !!act.legacyVariantId
      || (!!act.userEdited
        && !Object.values(act.skinOverrides || {}).some(o => o && o.userEdited));
    const legacySharedApplies = act => !isLegacySharedEdit(act)
      || variantId === (act.legacyVariantId || firstVariantId);
    const variantOv = act => (act.skinOverrides && act.skinOverrides[variantId]) || null;
    const effBlinkCfg = act => {
      const ov = variantOv(act);
      if (ov && ov.blink && typeof ov.blink === 'object') {
        return { ...(act.blink || {}), ...ov.blink };
      }
      const legacyVar = (act.legacyVariantId || firstVariantId);
      if (charSpec.builtin && charSpec.id === 'dazhuang' && isLegacySharedEdit(act)
        && variantId !== legacyVar) {
        const b = act.blink || {};
        return { mode: b.mode === 'frame' ? 'frame' : 'auto', frameKeys: b.frameKeys, closedFile: b.closedFile };
      }
      return act.blink || {};
    };
    const effEyeBoxes = (act, idx) => {
      const ov = variantOv(act);
      const ovBlink = ov && ov.blink && typeof ov.blink === 'object' ? ov.blink : null;
      if (ovBlink && ovBlink.mode === 'off') return null;
      if (ovBlink) {
        // 逐帧清单存在时该槽位即最终结果，null 表示该帧明确无眼框，不回落复活
        if (Array.isArray(ovBlink.eyeFixedList)) return ovBlink.eyeFixedList[idx] || null;
        if (Array.isArray(ovBlink.eyeFixed)) return ovBlink.eyeFixed;
      }
      const fk = (act.blink && Array.isArray(act.blink.frameKeys)) ? act.blink.frameKeys[idx] : act.id;
      const table = (charSpec.builtin && charSpec.id === 'dazhuang' && fk && EYE_FIXED_BY_SKIN[fk])
        ? EYE_FIXED_BY_SKIN[fk][variantId] : null;
      if (!legacySharedApplies(act)) return table || (fk ? EYE_FIXED[fk] : null) || null;
      if (table && !isLegacySharedEdit(act)) return table;
      if (!act.blink || act.blink.mode === 'off') return null;
      if (Array.isArray(act.blink.eyeFixedList) && act.blink.eyeFixedList[idx]) return act.blink.eyeFixedList[idx];
      return act.blink.eyeFixed || null;
    };
    this._effBlinkCfg = effBlinkCfg;

    // 为开启 mode === 'auto' 的动作收集原始尺寸画布以合成闭眼帧
    const autoBlinkSprites = new Map();
    const eyeCoarseMap = {};
    const eyeFixedMap = {};
    for (const item of validActions) {
      const { act, frameEntries } = item;
      if (effBlinkCfg(act).mode === 'auto' && frameEntries[0]) {
        // 多帧动作（含自定义多帧 GIF / 戴耳机 / 扔袜子）逐帧合成闭眼帧，键为 act#idx；单帧沿用 act.id
        const ovBlink0 = variantOv(act) && variantOv(act).blink;
        const perFrame = frameEntries.length > 1
          || Array.isArray(act.blink.eyeCoarseList) || Array.isArray(act.blink.eyeFixedList)
          || (ovBlink0 && Array.isArray(ovBlink0.eyeFixedList))
          || (act.blink && Array.isArray(act.blink.frameKeys) && frameEntries.length > 1);
        const idxs = perFrame ? frameEntries.map((_, i) => i) : [0];
        for (const idx of idxs) {
          const src = frameEntries[idx] && frameEntries[idx].source;
          if (!src) continue;
          const iw = sourceWidth(src), ih = sourceHeight(src);
          // 闭眼合成必须在原帧尺寸画布上做：眼位标定是原帧坐标。
          // 旧版把帧居中填充到全动作最大画布（rawCW×rawCH）再合成，眼位未加填充偏移；
          // 侧卧宽帧（640）加入后偏移涨到上百像素，眨眼几乎全部失效。
          const rc = makeCanvas(iw, ih);
          const rx = rc.getContext('2d', { willReadFrequently: true });
          rx.drawImage(src, 0, 0);
          const key = perFrame ? `${act.id}#${idx}` : act.id;
          autoBlinkSprites.set(key, rc);
          const rawCoarse = perFrame
            ? (Array.isArray(act.blink.eyeCoarseList) ? act.blink.eyeCoarseList[idx] : (idx === 0 ? act.blink.eyeCoarse : null))
            : act.blink.eyeCoarse;
          const coarse = normBoxes(src, rawCoarse);
          const fixed = normBoxes(src, effEyeBoxes(act, idx));
          if (coarse) eyeCoarseMap[key] = coarse;
          if (fixed) eyeFixedMap[key] = fixed;
        }
      }
    }
    const autoClosedRaw = autoBlinkSprites.size
      ? buildClosedMap(autoBlinkSprites, eyeCoarseMap, eyeFixedMap)
      : new Map();

    // 眼位中心（已做 letterbox 变换的原帧坐标）供 peekMetrics 使用
    this.eyeCenterNorm = new Map();
    for (const item of validActions) {
      const { act, frameEntries } = item;
      const src0 = frameEntries[0] && frameEntries[0].source;
      const boxes = normBoxes(src0, effEyeBoxes(act, 0)
        || (act.blink && (act.blink.eyeCoarse || (act.blink.eyeCoarseList || [])[0])));
      if (Array.isArray(boxes) && boxes.length) {
        let sx = 0, sy = 0, n = 0;
        for (const e of boxes) {
          if (!Array.isArray(e) || e.length < 4) continue;
          sx += (e[0] + e[2]) / 2; sy += (e[1] + e[3]) / 2; n += 1;
        }
        if (n) this.eyeCenterNorm.set(act.id, [sx / n, sy / n]);
      }
    }
    this._frameSeqCache = new Map();

    this.charSpec = charSpec;
    this.charId = charSpec.id;
    this.variantId = variantId;
    this.skin = variantId;
    this.sockBlack = !!sockBlack;
    this.charRev = charSpec.rev || 0;
    this._unionBoxRev = -1;
    this._unionBox = null;
    this.CW = CW;
    this.CH = CH;
    this.anchorX = anchorX;
    this.anchorY = anchorY;
    this.headTopY = headTopY;
    this.feetY = feetY;
    this._origCanvas = null;
    this.hip = clamp(anchorY / CH, 0.3, 0.9);
    this.sprites = new Map();
    this.closed = new Map();
    this.actionFrames = new Map();
    this.poseTransform = new Map();

    let rawCW = 1, rawCH = 1;
    const resolvedItems = validActions.map(item => {
      const { act, frameEntries, closedImg } = item;
      const ovPose = variantOv(act);
      const tablePose = (charSpec.builtin && charSpec.id === 'dazhuang'
        && legacySharedApplies(act) === false)
        ? ((POSE_LAYOUT_BY_SKIN[act.id] && POSE_LAYOUT_BY_SKIN[act.id][variantId])
          || POSE_LAYOUT[act.id] || null)
        : ((charSpec.builtin && charSpec.id === 'dazhuang' && POSE_LAYOUT_BY_SKIN[act.id]
          && !isLegacySharedEdit(act))
          ? POSE_LAYOUT_BY_SKIN[act.id][variantId] : null);
      const resolvedFrames = frameEntries.map((fe, idx) => {
        const iw = sourceWidth(fe.source);
        const ih = sourceHeight(fe.source);
        const sfi = Number.isInteger(fe.sourceFrameIdx) ? fe.sourceFrameIdx : idx;
        const frameOv = sfi === 0 ? ovPose
          : (ovPose && Array.isArray(ovPose.frames) ? ovPose.frames[sfi] : null);
        const skinPose = (frameOv && (Number.isFinite(frameOv.ax) || Number.isFinite(frameOv.ay)
          || Number.isFinite(frameOv.s) || Number.isFinite(Number(frameOv.rot))
          || frameOv.flipX || frameOv.flipY)) ? frameOv : (sfi === 0 ? tablePose : null);
        let s = (skinPose && Number.isFinite(skinPose.s)) ? skinPose.s : fe.s;
        let ax = (skinPose && Number.isFinite(skinPose.ax)) ? skinPose.ax : fe.ax;
        let ay = (skinPose && Number.isFinite(skinPose.ay)) ? skinPose.ay : fe.ay;
        if (!Number.isFinite(s) || s <= 0 || !Number.isFinite(ax) || !Number.isFinite(ay)) {
          const fit = computeAutoFit(fe.source, { width: CW, height: CH, anchorY });
          if (!Number.isFinite(s) || s <= 0) {
            const bw = fit.bounds.w, bh = fit.bounds.h;
            s = (iw > CW * 0.92 || ih > CH * 0.92 || (bw < CW * 0.22 && bh < CH * 0.22))
              ? fit.s : 1.0;
          }
          if (!Number.isFinite(ax)) ax = fit.ax;
          if (!Number.isFinite(ay)) ay = fit.ay;
        }
        const rot = (skinPose && Number.isFinite(Number(skinPose.rot))) ? Number(skinPose.rot) : (fe.rot || 0);
        const flipX = skinPose && 'flipX' in skinPose ? !!skinPose.flipX : !!fe.flipX;
        const flipY = skinPose && 'flipY' in skinPose ? !!skinPose.flipY : !!fe.flipY;
        const dw = iw * s;
        const dh = ih * s;
        const dx = Math.round(anchorX - ax * s);
        const dy = Math.round(anchorY - ay * s);
        const isHiRes = s < 0.75;
        const effW = isHiRes ? dw : iw;
        const effH = isHiRes ? dh : ih;
        const effS = isHiRes ? 1.0 : s;
        rawCW = Math.max(rawCW, Math.min(effW, CW * 1.15));
        rawCH = Math.max(rawCH, Math.min(effH, CH * 1.15));
        return { idx, fe, iw, ih, s, effS, effW, effH, dw, dh, dx, dy, ax, ay, rot, flipX, flipY };
      });
      return { act, resolvedFrames, closedImg };
    });
    if (charSpec.id === 'dazhuang') {
      // 原生角色效应归一化坐标统一对齐到标准竖姿基准画布（472×525），
      // 防止任意动作替换为 2K/4K 高清图或被侧卧宽图（640）拉大全局基准、把听歌音符/打字气泡推离角色
      rawCW = 472;
      rawCH = 525;
    } else {
      // 自定义角色（含旧版 600×600 画布附带基础动作的角色）：若任意动作缩放/旋转后超出画布，自动安全补边防止裁切
      let minX = 0, minY = 0, maxX = CW, maxY = CH;
      for (const item of resolvedItems) {
        for (const rf of item.resolvedFrames) {
          const { iw, ih, s, ax, ay, rot, flipX, flipY } = rf;
          const rad = rot * Math.PI / 180;
          const cosA = Math.cos(rad), sinA = Math.sin(rad);
          const fx = (flipX ? -1 : 1) * s, fy = (flipY ? -1 : 1) * s;
          for (const [cx0, cy0] of [[0, 0], [iw, 0], [0, ih], [iw, ih]]) {
            const px = (cx0 - ax) * fx, py = (cy0 - ay) * fy;
            const gx = anchorX + px * cosA - py * sinA;
            const gy = anchorY + px * sinA + py * cosA;
            if (gx < minX) minX = gx;
            if (gy < minY) minY = gy;
            if (gx > maxX) maxX = gx;
            if (gy > maxY) maxY = gy;
          }
        }
      }
      const MAX_EXTRA_PAD = 360;
      const padL = Math.min(MAX_EXTRA_PAD, Math.ceil(Math.max(0, -minX)));
      const padT = Math.min(MAX_EXTRA_PAD, Math.ceil(Math.max(0, -minY)));
      const padR = Math.min(MAX_EXTRA_PAD, Math.ceil(Math.max(0, maxX - CW)));
      const padB = Math.min(MAX_EXTRA_PAD, Math.ceil(Math.max(0, maxY - CH)));
      if (padL || padT || padR || padB) {
        const origCW = CW;
        const origCH = CH;
        const origAnchorY = anchorY;
        CW += padL + padR;
        CH += padT + padB;
        anchorX += padL;
        anchorY += padT;
        headTopY += padT;
        feetY += padT;
        this.CW = CW;
        this.CH = CH;
        this.anchorX = anchorX;
        this.anchorY = anchorY;
        this.headTopY = headTopY;
        this.feetY = feetY;
        // 保存原始画布尺寸与补边偏移：外部配置的 hip 比例始终相对原始画布，避免自动补边导致任务栏/窗口吸附锚点偏移
        this._origCanvas = { W: origCW, H: origCH, padL, padT, padR, padB };
        this.hip = this._mapHip(origAnchorY / origCH);
        for (const item of resolvedItems) {
          for (const rf of item.resolvedFrames) {
            rf.dx += padL;
            rf.dy += padT;
          }
        }
      }
    }

    const drawTransformed = (ctx2, src, sw, sh, rf) => {
      const { iw, ih, s, ax, ay, rot, flipX, flipY } = rf;
      ctx2.save();
      ctx2.translate(anchorX, anchorY);
      if (rot) ctx2.rotate(rot * Math.PI / 180);
      ctx2.scale((flipX ? -1 : 1) * s, (flipY ? -1 : 1) * s);
      ctx2.drawImage(src, 0, 0, sw, sh, -ax, -ay, iw, ih);
      ctx2.restore();
    };
    for (const item of resolvedItems) {
      const { act, resolvedFrames, closedImg } = item;
      const compiledFrames = [];

      for (const rf of resolvedFrames) {
        const { idx, fe, iw, ih, s, effS, effW, effH, dw, dh, dx, dy, ax, ay, rot, flipX, flipY } = rf;
        const rawOffX = Math.floor((rawCW - effW) / 2);
        const rawOffY = rawCH - effH;

        const c = makeCanvas(CW, CH);
        const cx = c.getContext('2d');
        cx.imageSmoothingEnabled = true;
        cx.imageSmoothingQuality = 'high';
        drawTransformed(cx, fe.source, iw, ih, rf);

        let closedCanvas = null;
        if (idx === 0 && closedImg) {
          const cw = sourceWidth(closedImg), ch = sourceHeight(closedImg);
          closedCanvas = makeCanvas(CW, CH);
          const ccx = closedCanvas.getContext('2d');
          ccx.imageSmoothingEnabled = true;
          ccx.imageSmoothingQuality = 'high';
          drawTransformed(ccx, closedImg, cw, ch, rf);
        } else if (autoClosedRaw.has(`${act.id}#${idx}`) || (idx === 0 && autoClosedRaw.has(act.id))) {
          const rc = autoClosedRaw.get(`${act.id}#${idx}`) || autoClosedRaw.get(act.id);
          closedCanvas = makeCanvas(CW, CH);
          const ccx = closedCanvas.getContext('2d');
          ccx.imageSmoothingEnabled = true;
          ccx.imageSmoothingQuality = 'high';
          drawTransformed(ccx, rc, iw, ih, rf);
        }

        const tr = { dx, dy, s, effS, rawOffX, rawOffY, rawCW, rawCH, iw, ih, ax, ay, rot, flipX, flipY };
        compiledFrames.push({
          idx,
          sourceFrameIdx: Number.isInteger(fe.sourceFrameIdx) ? fe.sourceFrameIdx : idx,
          canvas: c,
          closedCanvas,
          dur: fe.dur || act.frameDur || 0.24,
          transform: tr
        });

        if (idx === 0) {
          this.sprites.set(act.id, c);
          if (closedCanvas) this.closed.set(act.id, closedCanvas);
          this.poseTransform.set(act.id, tr);
        }
      }
      this.actionFrames.set(act.id, compiledFrames);
    }

    this._buildSig();
    this.legBoxCache.clear();
    this.legSwingCache.clear();
    this._clearCache(this.microCache);
    this.hitMaskCache.clear();
    this._stageMaskKey = '';
    this._lastMaskObj = null;
    this.resize();
    this._dirty = true;
    const firstLoopAct = () => {
      const enabled = (this.loopOrder || []).filter(k => this.hasAction(k));
      return enabled.length ? enabled[0] : this.defaultActionId();
    };
    if (kept) {
      const meta = this.getActionMeta(kept.act);
      const isTrigger = meta && meta.category && meta.category !== 'idle';
      const isLocked = kept.dwellUntil >= nowSec() + 60;
      const inLoop = this.loopOrder && this.loopOrder.length
        ? this.loopOrder.includes(kept.act) : true;
      this.act = (this.hasAction(kept.act) && (inLoop || isTrigger || isLocked)) ? kept.act : firstLoopAct();
      this.prevAct = this.hasAction(kept.prevAct) ? kept.prevAct : this.act;
      this.history = kept.history.filter(k => this.hasAction(k));
      this.dwellUntil = kept.dwellUntil;
      this.blinkT0 = kept.blinkT0;
      this.nextBlink = kept.nextBlink;
      this.handT0 = kept.handT0;
      this.handSide = kept.handSide;
      this.bubbles = kept.bubbles;
      this.notes = kept.notes;
      this.fx = kept.fx;
      this.scratchT0 = kept.scratchT0;
      this.scratchNext = kept.scratchNext;
    } else {
      const def = this.defaultActionId();
      this.act = def;
      this.prevAct = def;
    }
  }

  async reloadCharacter(charSpec, variantId, opts = {}) {
    // 合并高频切换（coalesce）：快速连点皮肤/角色只保留最后一次，跳过中间无用解码
    this._pendingReload = { charSpec, variantId, opts };
    if (this._reloadLoop) return this._reloadLoop;
    this._reloadLoop = (async () => {
      try {
        while (this._pendingReload) {
          const job = this._pendingReload;
          this._pendingReload = null;
          const baseW = this._origCanvas ? this._origCanvas.W : this.CW;
          const baseH = this._origCanvas ? this._origCanvas.H : this.CH;
          const sameDims = this.charSpec && job.charSpec && job.charSpec.canvas
            && baseW === (job.charSpec.canvas.width || baseW)
            && baseH === (job.charSpec.canvas.height || baseH);
          const snapshot = sameDims ? this._snapshotPet() : null;
          await this.load(job.charSpec, job.variantId, { ...job.opts, keepStyle: true });
          if (snapshot && !this._pendingReload) {
            this.blend = { snap: snapshot, t0: nowSec(), dur: 0.3 };
          }
        }
        return true;
      } finally {
        this._reloadLoop = null;
      }
    })();
    return this._reloadLoop;
  }

  async reload(skin, sockBlack) {
    return this.reloadCharacter(this.charSpec || BUILTIN_DAZHUANG, skin,
      sockBlack !== undefined ? { sockBlack } : {});
  }

  defaultActionId() {
    if (this.charSpec && this.charSpec.defaultAction && this.hasAction(this.charSpec.defaultAction)) {
      return this.charSpec.defaultAction;
    }
    const first = this.actionFrames.keys().next();
    return first.done ? 'glance' : first.value;
  }

  resolveBinding(slot) {
    const b = this.charSpec && this.charSpec.bindings;
    const target = b && b[slot];
    if (target && this.hasAction(target)) return target;
    if (slot === 'default') return this.defaultActionId();
    return null;
  }

  _buildSig() {
    this.sig.clear();
    for (const [key, src] of this.sprites) {
      const c = makeCanvas(16, 16);
      const cx = c.getContext('2d', { willReadFrequently: true });
      cx.drawImage(src, 0, 0, 16, 16);
      const d = cx.getImageData(0, 0, 16, 16).data;
      const alpha = new Float32Array(256);
      for (let i = 0; i < 256; i++) alpha[i] = d[i * 4 + 3] / 255;
      this.sig.set(key, alpha);
    }
  }

  _mapNormPt(key, nx, ny) {
    const tr = this.poseTransform.get(key);
    if (!tr) return [nx, ny];
    const es = tr.effS ?? tr.s;
    const rx = nx * tr.rawCW - tr.rawOffX;
    const ry = ny * tr.rawCH - tr.rawOffY;
    return [(tr.dx + rx * es) / this.CW, (tr.dy + ry * es) / this.CH];
  }

  _mapNormBox(key, [x0, y0, x1, y1]) {
    const [nx0, ny0] = this._mapNormPt(key, x0, y0);
    const [nx1, ny1] = this._mapNormPt(key, x1, y1);
    return [nx0, ny0, nx1, ny1];
  }

  // 自定义微动框按当前帧原图 (iw x ih) 归一化保存，直接用该帧 tr.iw / tr.ih 映射回主画布
  _mapImageNormBox(key, frameIdx, [x0, y0, x1, y1]) {
    const frames = this.actionFrames.get(key);
    const tr = (frames && frames[frameIdx] && frames[frameIdx].transform) || this.poseTransform.get(key);
    if (!tr || !tr.iw || !tr.ih) return [x0, y0, x1, y1];
    const ax = Number.isFinite(tr.ax) ? tr.ax : tr.iw * 0.5;
    const ay = Number.isFinite(tr.ay) ? tr.ay : tr.ih * 0.85;
    const rad = (Number(tr.rot) || 0) * Math.PI / 180;
    const cosA = Math.cos(rad), sinA = Math.sin(rad);
    const pts = [[x0,y0],[x1,y0],[x0,y1],[x1,y1]].map(([nx,ny]) => {
      let px = (clamp(nx,0,1) * tr.iw - ax) * (tr.flipX ? -1 : 1);
      let py = (clamp(ny,0,1) * tr.ih - ay) * (tr.flipY ? -1 : 1);
      const rx = px * cosA - py * sinA, ry = px * sinA + py * cosA;
      return [(this.anchorX + rx * tr.s) / this.CW, (this.anchorY + ry * tr.s) / this.CH];
    });
    const xs = pts.map(p=>p[0]), ys = pts.map(p=>p[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }

  resetDragPendulum() {
    this.dragAngle = 0;
    this.dragOmega = 0;
    this.dragVelX = 0;
    this.dragVelY = 0;
    this.dragAccX = 0;
    this.dragAccY = 0;
    this.dragLastPushT = nowSec();
    this.dragShake = 0;
    this._dirty = true;
  }

  pushDragMotion(vx, vy, dt) {
    const dtp = clamp(dt || 0.016, 0.008, 0.08);
    const ax = clamp((vx - this.dragVelX) / dtp, -45000, 45000);
    const ay = clamp((vy - this.dragVelY) / dtp, -45000, 45000);
    this.dragVelX = this.dragVelX * 0.35 + vx * 0.65;
    this.dragVelY = this.dragVelY * 0.35 + vy * 0.65;
    this.dragAccX = this.dragAccX * 0.35 + ax * 0.65;
    this.dragAccY = this.dragAccY * 0.35 + ay * 0.65;
    this.dragLastPushT = nowSec();
    const speed = Math.hypot(vx, vy);
    this.dragShake = clamp(Math.max(this.dragShake * 0.85, speed / 2200), 0, 1);
    this._dirty = true;
  }

  setScale(scale) {
    this.scale = clamp(scale, SCALE_MIN, Math.min(SCALE_MAX, this.maxScale || SCALE_MAX));
    this.resize();
    this._dirty = true;
  }

  /** 原生返回的窗口物理缩放：与 WebView dpr 不一致时据此重算画布，避免自己放大/被裁 */
  setWinScale(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return false;
    if (Math.abs(n - (this.winScale || 0)) < 1e-3) return false;
    this.winScale = n;
    this.resize(true);
    this._dirty = true;
    return true;
  }

  /** 传送门特效：dir='out' 收缩消失，dir='in' 展开出现 */
  setPortal(dir, dur = 0.45) {
    this.portal = { t0: nowSec(), dur, dir: dir === 'in' ? 'in' : 'out' };
    this._dirty = true;
  }

  _mapHip(rawHip) {
    const base = clamp(rawHip, 0.3, 0.9);
    const oc = this._origCanvas;
    if (!oc || (!oc.padT && !oc.padB)) return base;
    return clamp((base * oc.H + oc.padT) / Math.max(1, this.CH), 0.05, 0.98);
  }

  setHip(hip) {
    const next = this._mapHip(hip);
    if (Math.abs(next - this.hip) <= 1e-5) return false;
    this.hip = next;
    this.legBoxCache.clear();
    this.resize(true);
    this._dirty = true;
    return true;
  }

  resize(preserveFx = false) {
    const oldDpr = this.dpr || 1;
    const oldHeadroom = this.headroom || 0;
    // 画布后备尺寸按「窗口真实物理缩放」winScale 算，CSS 尺寸再按 WebView 的
    // devicePixelRatio 反向补偿：窗口物理尺寸 = Wc*winScale，WebView 视口 = Wc*winScale/webDpr，
    // 两者不一致时（跨屏 / 系统缩放切换瞬间）画布仍然正好铺满窗口且人物物理大小不变，
    // 不会出现「桌宠自己变大 / 被裁掉一截」的问题
    const webDpr = clamp(window.devicePixelRatio || 1, 1, 3);
    const ws = clamp(this.winScale > 0 ? this.winScale : webDpr, 0.5, 4);
    const cssK = ws / webDpr;
    const dpr = this.dpr = ws;
    this._webDpr = webDpr;
    const Wc = Math.max(1, Math.round(this.CW * this.scale));
    const petHc = Math.max(1, Math.round(this.CH * this.scale));
    const headroomC = this.headroomFlat ? 0
      : Math.round(clamp(70 + 70 * this.scale, 70, 180));
    const W = Math.max(1, Math.round(Wc * dpr));
    const petH = Math.max(1, Math.round(petHc * dpr));
    const headroom = Math.round(headroomC * dpr);
    this.Wc = Wc;
    this.petHc = petHc;
    this.headroomC = headroomC;
    this.Hc = petHc + headroomC;
    this.ps = this.scale * dpr;
    this.spinPadL = 0;
    this.spinPadR = 0;
    this.spinPadT = 0;
    this.spinPadB = 0;
    this.spinPadLc = 0;
    this.spinPadRc = 0;
    this.spinPadTc = 0;
    this.spinPadBc = 0;
    this.W = W;
    this.petH = petH;
    this.headroom = headroom;
    this.H = petH + headroom;
    this.canvas.width = W;
    this.canvas.height = this.H;
    this.canvas.style.width = (Wc * cssK).toFixed(2) + 'px';
    this.canvas.style.height = (this.Hc * cssK).toFixed(2) + 'px';
    this.stage = makeCanvas(W, petH);
    this.stageCtx = this.stage.getContext('2d', { willReadFrequently: true });
    this.stageCtx.imageSmoothingQuality = 'high';
    this.blendBuf = makeCanvas(W, petH);
    this.blendBufCtx = this.blendBuf.getContext('2d');
    this.blendBufCtx.imageSmoothingQuality = 'high';
    this.blinkBuf = makeCanvas(W, petH); // 半闭过渡：睁眼图上按 alpha 叠闭眼图
    this.blinkBufCtx = this.blinkBuf.getContext('2d');
    this.blinkBufCtx.imageSmoothingQuality = 'high';
    this.scratch = makeCanvas(W, petH);
    this.scratchCtx = this.scratch.getContext('2d');
    this.scratchCtx.imageSmoothingQuality = 'high';
    this.ctx.imageSmoothingQuality = 'high';
    this._clearCache(this.scaleCache);
    this.legBoxCache.clear();
    this.legSwingCache.clear();
    this._clearCache(this.microCache);
    this.hitMaskCache.clear();
    this._stageMaskKey = '';
    this._lastMaskObj = null;
    this.blend = null;
    this._lastMicroKey = '';
    this._stageRendered = false;
    this._dirty = true;
    if (preserveFx && oldDpr > 0) {
      const ratio = dpr / oldDpr;
      for (const b of this.bubbles) {
        b.x *= ratio;
        b.y = headroom + (b.y - oldHeadroom) * ratio;
      }
      for (const n of this.notes) {
        n.x *= ratio;
        n.y = headroom + (n.y - oldHeadroom) * ratio;
      }
      for (const f of this.fx) {
        f.x *= ratio;
        f.y = headroom + (f.y - oldHeadroom) * ratio;
      }
    } else {
      this.bubbles = [];
      this.notes = [];
      this.fx = [];
      this.sweatDrops = [];
    }
    if (this.dragging) this.setDragSpinPad(true);
  }

  _scaleTo(src, tw, th) {
    let cur = src, cw = src.width, ch = src.height;
    while (cw / 2 >= tw && ch / 2 >= th) {
      const nc = makeCanvas(Math.round(cw / 2), Math.round(ch / 2));
      const c2 = nc.getContext('2d');
      c2.imageSmoothingEnabled = true;
      c2.imageSmoothingQuality = 'high';
      c2.drawImage(cur, 0, 0, cw, ch, 0, 0, nc.width, nc.height);
      cur = nc; cw = nc.width; ch = nc.height;
    }
    const out = makeCanvas(tw, th);
    const o = out.getContext('2d');
    o.imageSmoothingEnabled = true;
    o.imageSmoothingQuality = 'high';
    o.drawImage(cur, 0, 0, cw, ch, 0, 0, tw, th);
    return out;
  }

  _clearCache(cache) {
    cache.clear();
    cache._totalBytes = 0;
  }

  _lruGet(cache, key) {
    const hit = cache.get(key);
    if (!hit) return null;
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }

  _lruPut(cache, key, val, bytes, maxCount, maxBytes) {
    const prev = cache.get(key);
    if (prev) {
      cache._totalBytes = Math.max(0, (cache._totalBytes || 0) - (prev._bytes || 0));
      cache.delete(key);
    }
    const entry = { ...val, _bytes: bytes };
    cache.set(key, entry);
    cache._totalBytes = (cache._totalBytes || 0) + bytes;
    while (cache.size > maxCount || cache._totalBytes > maxBytes) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldestVal = cache.get(oldestKey);
      cache._totalBytes = Math.max(0, cache._totalBytes - (oldestVal?._bytes || 0));
      cache.delete(oldestKey);
    }
  }

  _sc(key, canvas) {
    if (!canvas) return null;
    const hit = this._lruGet(this.scaleCache, key);
    if (hit && hit.src === canvas && hit.w === this.W && hit.h === this.petH) return hit.c;
    const c = this._scaleTo(canvas, this.W, this.petH);
    this._lruPut(
      this.scaleCache,
      key,
      { src: canvas, c, w: this.W, h: this.petH },
      this.W * this.petH * 4,
      32,
      24 * 1024 * 1024
    );
    return c;
  }

  feetPoint() {
    return [this.W * (this.anchorX / this.CW), this.headroom + this.petH * this.hip];
  }

  // 拖拽抓点：优先使用用户覆盖的皮肤抓点，再按默认皮肤表，最后回退动作自带 grabPoint
  dragGrabPoint(dragAct) {
    if (!dragAct) return null;
    const ov = dragAct.skinOverrides && dragAct.skinOverrides[this.variantId];
    if (ov && 'grabPoint' in ov) return ov.grabPoint || null;
    const firstId = this.charSpec && this.charSpec.variants && this.charSpec.variants[0]
      ? this.charSpec.variants[0].id : null;
    const legacyGrab = !!dragAct.legacyVariantId
      || (!!dragAct.userEdited
        && !Object.values(dragAct.skinOverrides || {}).some(o => o && o.userEdited));
    if (this.charSpec && this.charSpec.builtin && this.charSpec.id === 'dazhuang'
      && (!legacyGrab || this.variantId !== (dragAct.legacyVariantId || firstId))) {
      const bySkin = STRUGGLE_GRAB_BY_SKIN[this.variantId];
      if (bySkin) return bySkin;
    }
    return dragAct.grabPoint;
  }

  _clampedDragMetrics() {
    const dragId = this.resolveBinding('drag');
    const dragAct = dragId && this.charSpec && this.charSpec.actionMap.get(dragId);
    const tr = dragId ? this.poseTransform.get(dragId) : null;
    const grab = this.dragGrabPoint(dragAct);
    const Wc = Math.max(1, this.Wc || 1);
    const petHc = Math.max(1, this.petHc || 1);
    const rawGx = (grab && tr && Number.isFinite(grab.x) && Number.isFinite(tr.dx) && Number.isFinite(tr.s))
      ? ((tr.dx + grab.x * tr.s) / Math.max(1, this.CW)) * Wc
      : Wc * 0.5;
    const rawGy = (grab && tr && Number.isFinite(grab.y) && Number.isFinite(tr.dy) && Number.isFinite(tr.s))
      ? ((tr.dy + grab.y * tr.s) / Math.max(1, this.CH)) * petHc
      : petHc * 0.25;
    const gxc = clamp(Number.isFinite(rawGx) ? rawGx : Wc * 0.5, 0, Wc);
    const gyc = clamp(Number.isFinite(rawGy) ? rawGy : petHc * 0.25, 0, petHc);
    // 动作帧已裁剪到 CW×CH 主画布内，旋转包围盒不应按未裁剪的原图外框无限膨胀
    const sx0 = tr ? clamp((tr.dx / Math.max(1, this.CW)) * Wc, 0, Wc) : 0;
    const sy0 = tr ? clamp((tr.dy / Math.max(1, this.CH)) * petHc, 0, petHc) : 0;
    const sx1 = tr ? clamp(((tr.dx + tr.iw * tr.s) / Math.max(1, this.CW)) * Wc, 0, Wc) : Wc;
    const sy1 = tr ? clamp(((tr.dy + tr.ih * tr.s) / Math.max(1, this.CH)) * petHc, 0, petHc) : petHc;
    return { gxc, gyc, sx0, sy0, sx1, sy1, Wc, petHc };
  }

  grabPointStage() {
    const m = this._clampedDragMetrics();
    return [(m.gxc / m.Wc) * this.W, (m.gyc / m.petHc) * this.petH];
  }

  /**
   * 拖拽旋转外扩画布：按抓取点到挣扎动作包围盒的最大旋转半径给四周补齐留白，
   * 支持 360° 倒立与连续无限旋转不裁脚/不裁头；只改主画布尺寸，不清空缓存。
   */
  setDragSpinPad(on) {
    let padLc = 0, padRc = 0, padTc = 0, padBc = 0;
    if (this.dragSpinDisabled) {
      return { padLc: 0, padRc: 0, padTc: 0, padBc: 0, changed: false };
    }
    if (on && this.Wc > 0 && this.petHc > 0) {
      const m = this._clampedDragMetrics();
      const rawR = Math.ceil(Math.hypot(
        Math.max(Math.abs(m.gxc - m.sx0), Math.abs(m.sx1 - m.gxc)),
        Math.max(Math.abs(m.gyc - m.sy0), Math.abs(m.sy1 - m.gyc))
      ) + 10);
      const R = Math.min(rawR, Math.ceil(Math.hypot(m.Wc, m.petHc) + 12));
      padLc = Math.max(0, Math.ceil(R - m.gxc));
      padRc = Math.max(0, Math.ceil(R - (m.Wc - m.gxc)));
      padTc = Math.max(0, Math.ceil(R - (this.headroomC + m.gyc)));
      padBc = Math.max(0, Math.ceil(R - (this.Hc - (this.headroomC + m.gyc))));
    }
    const changed = padLc !== this.spinPadLc || padRc !== this.spinPadRc
      || padTc !== this.spinPadTc || padBc !== this.spinPadBc;
    if (!changed) return { padLc, padRc, padTc, padBc, changed: false };
    const prevSnap = this._stageRendered ? this._snapshotPet() : null;
    this.hitMaskCache.clear();
    this._stageMaskKey = '';
    const dpr = this.dpr || 1;
    const webDpr = this._webDpr || dpr;
    const cssK = dpr / webDpr;
    this.spinPadLc = padLc;
    this.spinPadRc = padRc;
    this.spinPadTc = padTc;
    this.spinPadBc = padBc;
    this.spinPadL = Math.round(padLc * dpr);
    this.spinPadR = Math.round(padRc * dpr);
    this.spinPadT = Math.round(padTc * dpr);
    this.spinPadB = Math.round(padBc * dpr);
    const totalW = this.W + this.spinPadL + this.spinPadR;
    const totalH = this.H + this.spinPadT + this.spinPadB;
    const totalWc = this.Wc + padLc + padRc;
    const totalHc = this.Hc + padTc + padBc;
    this.canvas.width = Math.max(1, totalW);
    this.canvas.height = Math.max(1, totalH);
    this.canvas.style.width = (totalWc * cssK).toFixed(2) + 'px';
    this.canvas.style.height = (totalHc * cssK).toFixed(2) + 'px';
    this.ctx.imageSmoothingQuality = 'high';
    if (prevSnap) {
      this.ctx.drawImage(prevSnap, this.spinPadL, this.spinPadT + this.headroom);
      this._stageRendered = true;
    } else {
      this._stageRendered = false;
    }
    this._dirty = true;
    return { padLc, padRc, padTc, padBc, changed: true };
  }

  layout() {
    const padL = this.spinPadLc || 0;
    const padR = this.spinPadRc || 0;
    const padT = this.spinPadTc || 0;
    const padB = this.spinPadBc || 0;
    const headTopY = padT + this.headroomC + (this.headTopY / this.CH) * this.petHc;
    const feetY = padT + this.headroomC + (this.feetY / this.CH) * this.petHc;
    const m = this._clampedDragMetrics();
    const grabX = padL + m.gxc;
    const grabY = padT + this.headroomC + m.gyc;
    return {
      W: this.Wc + padL + padR, H: this.Hc + padT + padB,
      baseW: this.Wc, baseH: this.Hc,
      padL, padR, padT, padB,
      petH: this.petHc, headroom: this.headroomC,
      anchorY: padT + this.headroomC + this.hip * this.petHc,
      headTopY,
      feetY,
      grabX,
      grabY,
      scale: this.scale
    };
  }

  /** 吸附边缘偷看用：眼睛线中心与头部半宽（窗口逻辑像素坐标系，原点=窗口左上角） */
  peekMetrics() {
    const tr = this.poseTransform.get(this.act);
    let hx = this.W * (this.anchorX / this.CW);
    let hy = this.petH * 0.30;
    // EYE 坐标已是原帧坐标（blink 合成同口径），不能再加全动作最大画布的
    // rawOff 填充偏移，否则眼位右偏、左右贴边露出不对称（M10）。
    // eyeCenterNorm 已含 letterbox 变换（M18），直接套 pose transform。
    const ec = this.eyeCenterNorm && this.eyeCenterNorm.get(this.act);
    if (tr && ec) {
      hx = ((tr.dx + ec[0] * tr.s) / this.CW) * this.W;
      hy = ((tr.dy + ec[1] * tr.s) / this.CH) * this.petH;
    }
    const dpr = this.dpr || 1;
    return {
      cx: hx / dpr,
      cy: this.headroomC + hy / dpr,
      headHalf: Math.max(8, this.W * 0.22) / dpr,
      W: this.Wc,
      H: this.Hc
    };
  }

  _snapshotPet() {
    if (!this.canvas || !this.W) return null;
    const c = makeCanvas(this.W, this.petH);
    const cx = c.getContext('2d');
    cx.drawImage(this.canvas, this.spinPadL || 0, (this.spinPadT || 0) + this.headroom, this.W, this.petH, 0, 0, this.W, this.petH);
    return c;
  }

  // ---------- 动作 ----------
  hasAction(key) {
    return this.actionFrames.has(key);
  }

  getActionMeta(key) {
    return this.charSpec && this.charSpec.actionMap ? this.charSpec.actionMap.get(key) : null;
  }

  currentFrame(now) {
    const frames = this.actionFrames.get(this.act) || this.actionFrames.values().next().value;
    if (!frames || !frames.length) return null;
    if (frames.length === 1) return frames[0];
    const meta = this.getActionMeta(this.act);
    const mode = (meta && meta.playback) || 'loop';
    const elapsed = Math.max(0, now - (this.actT0 || 0));

    // seq/durs/total 按动作缓存，避免 30fps 每帧分配数组（轻微#2）
    if (!this._frameSeqCache) this._frameSeqCache = new Map();
    const cacheKey = `${this.act}|${mode}|${frames.length}`;
    let cached = this._frameSeqCache.get(cacheKey);
    if (!cached || cached.frames !== frames) {
      const seq = frames.map((_, i) => i);
      if (mode === 'pingpong' && frames.length >= 2) {
        for (let i = frames.length - 2; i >= 1; i--) seq.push(i);
      }
      const durs = seq.map(i => Math.max(0.02, frames[i].dur || (meta && meta.frameDur) || 0.24));
      cached = { frames, seq, durs, total: durs.reduce((a, b) => a + b, 0) };
      this._frameSeqCache.set(cacheKey, cached);
    }
    const { seq, durs, total } = cached;
    let t = (mode === 'once' && !this.forceLoop)
      ? Math.min(elapsed, Math.max(0, total - 1e-4))
      : (elapsed % total);
    for (let i = 0; i < seq.length; i++) {
      if (t < durs[i] || i === seq.length - 1) {
        return frames[seq[i]];
      }
      t -= durs[i];
    }
    return frames[0];
  }

  currentKey(now) {
    const f = this.currentFrame(now);
    return f ? `${this.act}#${f.idx}` : this.act;
  }

  // 外部触发眨眼（打字）：当前帧无闭眼图时不消耗眨眼计时；切换淡化期内顺延到淡化结束
  tryBlink(now = nowSec(), minGap = BLINK_TYPING_GAP, dur = 0.26) {
    if (this.blinkT0 || this.pendingBlink) return false;
    if (now - this.lastBlinkFire < minGap) return false;
    const frame = this.currentFrame(now);
    if (!frame || !frame.closedCanvas) return false;
    this.lastBlinkFire = now;
    this.blinkDur = Math.max(dur, BLINK_DUR[0]);
    this.nextBlink = now + rand(BLINK_GAP[0], BLINK_GAP[1]);
    if (this.blend) this.pendingBlink = true;
    else this.blinkT0 = now;
    this._dirty = true;
    return true;
  }

  setAction(key, now = nowSec(), opts = {}) {
    if (!this.hasAction(key)) return false;
    const meta = this.getActionMeta(key);
    const dwellRange = (meta && meta.dwell) || DWELL;
    const isOne = meta && meta.category === 'oneshot';
    const dflt = Math.max(3.5, rand(dwellRange[0], dwellRange[1]) * (isOne ? 0.4 : 1));
    let dwell = opts.dwell !== undefined ? opts.dwell : dflt;
    // 投掷动作停留保底：至少播完一整轮并留出飞袜过场，否则短 dwell
    // （如切回时给的 2.5s）会在抛掷帧/飞行途中被自动切换打断，表现为扔不出袜子。
    // 1e9 量级的事件锁定 dwell 不受影响。
    if (meta && meta.projectile && dwell < 3600) {
      const fr = this.actionFrames.get(key) || [];
      const cycle = fr.reduce((a, f) => a + Math.max(0.05, f.dur || meta.frameDur || 0.45), 0);
      // 对齐到整轮边界+飞行余量：末轮不播半截就被切走
      dwell = Math.max(cycle, Math.ceil(Math.max(0.1, dwell - 0.7) / cycle) * cycle) + 0.7;
    }
    if (key === this.act) {
      this.actT0 = now;
      this.dwellUntil = now + dwell;
      this._dirty = true;
      return false;
    }
    this.prevAct = this.act;
    this.act = key;
    this.actT0 = now;
    this.history.push(key);
    if (this.history.length > 8) this.history = this.history.slice(-8);
    const dur = opts.dur !== undefined ? opts.dur : SWITCH_FADE;
    const prevSnap = this.blend ? this.blend.snap : null;
    this.blend = null;
    if (dur > 0) {
      const snapshot = prevSnap || this._snapshotPet();
      if (snapshot) this.blend = { snap: snapshot, t0: now, dur };
    }
    this.dwellUntil = now + dwell;
    this.handT0 = -10;
    this._dirty = true;
    return true;
  }

  poseDiff(a, b) {
    const sa = this.sig.get(a), sb = this.sig.get(b);
    if (!sa || !sb) return 0.5;
    let s = 0;
    for (let i = 0; i < sa.length; i++) s += Math.abs(sa[i] - sb[i]);
    return s / sa.length;
  }

  pickNext() {
    const avail = this.actionOrder.filter(k => this.hasAction(k));
    const enabled = this.loopOrder.filter(k => this.hasAction(k));
    const poolAll = enabled.length ? enabled : (this.loopOrder.length ? [] : avail);
    if (!poolAll.length) return null;
    if (poolAll.length === 1) return poolAll[0];
    if (this.seqMode) {
      const i = poolAll.indexOf(this.act);
      return poolAll[(i + 1) % poolAll.length];
    }
    // 随机模式公平轮播（洗牌袋）：勾选的动作每轮各播一次再重新洗牌，
    // 保证覆盖。旧逻辑按 poseDiff 取最小+小噪声，姿势差异大的动作
    // （被拎起/飞出/翻滚/举牌/扔袜子等）几乎永远落选，oneshot 也被
    // 18% 总概率稀释，勾选了也极少自动播放。
    // 当前动作若是手动预览/打字返回等路径进入的，它在本轮还没被自动播到，
    // 不能从袋里删掉破坏覆盖保证；只是本次不选它（避免立刻重复）
    this.shuffleBag = this.shuffleBag.filter(k => poolAll.includes(k));
    if (!this.shuffleBag.some(k => k !== this.act)) {
      const keepCurrent = this.shuffleBag.includes(this.act);
      this.shuffleBag = poolAll.filter(k => k !== this.act);
      for (let i = this.shuffleBag.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [this.shuffleBag[i], this.shuffleBag[j]] = [this.shuffleBag[j], this.shuffleBag[i]];
      }
      if (keepCurrent) this.shuffleBag.push(this.act);
    }
    // 袋内优先避开最近播过的（不破坏覆盖：只是本轮内先后次序）
    const recent = this.history.slice(-Math.min(3, poolAll.length - 1));
    let idx = this.shuffleBag.findIndex(k => k !== this.act && !recent.includes(k));
    if (idx < 0) idx = this.shuffleBag.findIndex(k => k !== this.act);
    if (idx < 0) idx = 0;
    return this.shuffleBag.splice(idx, 1)[0];
  }

  setLoop(loop, order, seqMode) {
    const prev = new Set(this.loopOrder);
    this.loopOrder = loop.slice();
    this.actionOrder = order.slice();
    this.seqMode = !!seqMode;
    // 新勾选的动作立即入袋（排在袋首附近尽快播到），取消勾选的移出袋
    this.shuffleBag = this.shuffleBag.filter(k => this.loopOrder.includes(k));
    const fresh = this.loopOrder.filter(k => !prev.has(k) && k !== this.act && !this.shuffleBag.includes(k));
    this.shuffleBag = fresh.concat(this.shuffleBag);
    // 取消勾选当前正在播放的动作时：立即结束停留，下一帧切到已启用动作中的下一个
    // （dwellUntil=1e9 量级为拖拽/打字等事件锁定，不打断）
    if (this.loopOrder.length && !this.loopOrder.includes(this.act)
        && this.dwellUntil < nowSec() + 60) {
      this.dwellUntil = 0;
    }
  }

  legBox(actId, frameIdx, canvasSrc) {
    const cacheKey = `${actId}#${frameIdx}@${this.scale.toFixed(3)}@${this.hip}@${this.dpr}`;
    if (this.legBoxCache.has(cacheKey)) return this.legBoxCache.get(cacheKey);
    const src = canvasSrc || this.sprites.get(actId) || this.sprites.values().next().value;
    let box = null;
    if (src) {
      const w = src.width, h = src.height;
      const cx = src.getContext('2d', { willReadFrequently: true });
      const d = cx.getImageData(0, 0, w, h).data;
      const y0 = Math.min(h, Math.round(this.hip * h));
      let minX = w, maxX = -1, maxY = y0 - 1;
      for (let y = y0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          if (d[(y * w + x) * 4 + 3] > 8) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX >= minX) {
        const sx = this.W / w, sy = this.petH / h;
        box = {
          x0: Math.round(minX * sx), x1: Math.round((maxX + 1) * sx),
          y0: Math.round(y0 * sy), heff: Math.round((maxY + 1 - y0) * sy)
        };
      }
    }
    this.legBoxCache.set(cacheKey, box);
    return box;
  }

  // ---------- 微动（16 档相位离屏缓存，避免每帧 GPU->CPU getImageData 回读） ----------
  _legSwing(now, frame) {
    const y0 = Math.min(this.petH, Math.round(this.hip * this.petH));
    if (this.petH - y0 <= 4) return;
    const frameIdx = frame ? frame.idx : 0;
    const box = this.legBox(this.act, frameIdx, frame ? frame.canvas : null);
    if (!box || box.heff <= 4 || box.x1 - box.x0 <= 2) return;
    const bx0 = box.x0, bx1 = box.x1, heff = box.heff;
    const bw = bx1 - bx0;
    const normPh = (((now / LEG_PERIOD) % 1) + 1) % 1;
    const step = Math.floor(normPh * 16) % 16;
    const cacheKey = `${this.act}#${frameIdx}@${this.W}x${this.petH}@${this.hip.toFixed(4)}#${step}`;
    const ctx = this.stageCtx;
    const hit = this.legSwingCache.get(cacheKey);
    if (hit) {
      ctx.clearRect(bx0, y0, bw, heff);
      ctx.drawImage(hit, bx0, y0);
      return;
    }

    const ph = ((step + 0.5) / 16) * Math.PI * 2;
    const half = 0.5 + 0.5 * Math.sin(ph);
    const kL = 1 - LEG_SWING * half;
    const kR = 1 - LEG_SWING * (1 - half);
    const band = Math.max(2, this.W * 0.09);
    const cx = this.W * (this.anchorX / this.CW);
    const src = ctx.getImageData(bx0, y0, bw, heff).data;
    const out = new Uint8ClampedArray(bw * heff * 4);
    const tmp = new Float32Array(4), tmp2 = new Float32Array(4);
    const sample = (cy, x, k, dst) => {
      const sy = cy / k;
      if (sy > heff - 1) { dst[0] = dst[1] = dst[2] = dst[3] = 0; return; }
      const i0 = Math.floor(sy);
      const fr = sy - i0;
      const y0i = Math.min(i0, heff - 1);
      const y1i = Math.min(i0 + 1, heff - 1);
      const o0 = (y0i * bw + x) * 4, o1 = (y1i * bw + x) * 4;
      const a0 = src[o0 + 3] / 255;
      const a1 = src[o1 + 3] / 255;
      const a = a0 + (a1 - a0) * fr;
      if (a <= 1e-4) { dst[0] = dst[1] = dst[2] = dst[3] = 0; return; }
      const w0 = (1 - fr) * a0;
      const w1 = fr * a1;
      dst[0] = src[o0] * w0 + src[o1] * w1;
      dst[1] = src[o0 + 1] * w0 + src[o1 + 1] * w1;
      dst[2] = src[o0 + 2] * w0 + src[o1 + 2] * w1;
      dst[3] = a * 255;
    };

    const cxc = Math.round(cx - bx0);
    const halfBand = Math.max(2, Math.round(band));
    const xl = Math.max(0, cxc - halfBand);
    const xr = Math.min(bw, cxc + halfBand);
    if (xr > xl) {
      for (let cy = 0; cy < heff; cy++) {
        for (let x = 0; x < bw; x++) {
          const idx = (cy * bw + x) * 4;
          if (x < xl) {
            sample(cy, x, kL, tmp);
            out[idx] = tmp[0]; out[idx + 1] = tmp[1];
            out[idx + 2] = tmp[2]; out[idx + 3] = tmp[3];
          } else if (x >= xr) {
            sample(cy, x, kR, tmp);
            out[idx] = tmp[0]; out[idx + 1] = tmp[1];
            out[idx + 2] = tmp[2]; out[idx + 3] = tmp[3];
          } else {
            const w = clamp((x - (cxc - halfBand)) / (halfBand * 2), 0, 1);
            sample(cy, x, kL, tmp);
            sample(cy, x, kR, tmp2);
            out[idx] = tmp[0] * (1 - w) + tmp2[0] * w;
            out[idx + 1] = tmp[1] * (1 - w) + tmp2[1] * w;
            out[idx + 2] = tmp[2] * (1 - w) + tmp2[2] * w;
            out[idx + 3] = tmp[3] * (1 - w) + tmp2[3] * w;
          }
        }
      }
    } else {
      const k = (kL + kR) * 0.5;
      for (let cy = 0; cy < heff; cy++) {
        for (let x = 0; x < bw; x++) {
          sample(cy, x, k, tmp);
          const idx = (cy * bw + x) * 4;
          out[idx] = tmp[0]; out[idx + 1] = tmp[1];
          out[idx + 2] = tmp[2]; out[idx + 3] = tmp[3];
        }
      }
    }
    for (let i = 0; i < out.length; i += 4) {
      const a = out[i + 3];
      if (a > 0) {
        out[i] = out[i] * 255 / a;
        out[i + 1] = out[i + 1] * 255 / a;
        out[i + 2] = out[i + 2] * 255 / a;
      }
    }
    const tile = makeCanvas(bw, heff);
    tile.getContext('2d').putImageData(new ImageData(out, bw, heff), 0, 0);
    if (this.legSwingCache.size >= 64) this.legSwingCache.clear();
    this.legSwingCache.set(cacheKey, tile);
    ctx.clearRect(bx0, y0, bw, heff);
    ctx.drawImage(tile, bx0, y0);
  }

  _handTap(now, cfg) {
    if (now - this.handT0 >= HAND_TAP_DUR || now < this.handT0) return;
    const p = (now - this.handT0) / HAND_TAP_DUR;
    const amt = Math.sin(Math.PI * clamp(p, 0, 1));
    const dy = Math.round(Math.max(1, 3 * this.ps) * amt);
    if (dy <= 0) return;
    const boxL = (cfg && cfg.boxL) || DEFAULT_HAND_BOX_L;
    const boxR = (cfg && cfg.boxR) || DEFAULT_HAND_BOX_R;
    const box = this._mapNormBox(this.act, this.handSide > 0 ? boxR : boxL);
    const x0 = Math.round(box[0] * this.W);
    const x1 = Math.round(box[2] * this.W);
    const y0 = Math.round(box[1] * this.petH);
    const y1 = Math.min(Math.round(box[3] * this.petH), this.petH - dy);
    if (x1 <= x0 || y1 <= y0 + dy) return;
    const w = x1 - x0, h = y1 - y0;
    const sx = this.scratchCtx;
    sx.clearRect(0, 0, this.W, this.petH);
    sx.drawImage(this.stage, 0, 0);
    const ctx = this.stageCtx;
    ctx.clearRect(x0, y0, w, h + dy);
    ctx.drawImage(this.scratch, x0, y0, w, h, x0, y0 + dy, w, h);
    ctx.drawImage(this.scratch, x0, y0, w, dy, x0, y0, w, dy);
  }

  _shyExtras(now, cfg, frame) {
    if (now >= this.scratchNext && now >= this.scratchT0 + SCRATCH_DUR) {
      this.scratchT0 = now;
      this.scratchNext = now + SCRATCH_DUR + rand(SCRATCH_GAP[0], SCRATCH_GAP[1]);
    }
    const p = this.scratchT0 > 0 ? (now - this.scratchT0) / SCRATCH_DUR : 2;
    if (p >= 0 && p <= 1) {
      const env = Math.sin(Math.PI * p);
      const amp = Math.max(1.5, 3 * this.ps) * env;
      const ph = now * Math.PI * 2 * 5;
      const dx = Math.round(amp * Math.sin(ph));
      const dy = Math.round(amp * 0.8 * (Math.cos(ph) - 1));
      if (dx || dy) {
        const sbox = this._mapNormBox(this.act, (cfg && cfg.box) || DEFAULT_SHY_HAND_BOX);
        const x0 = Math.max(0, Math.floor(sbox[0] * this.W));
        const y0 = Math.max(0, Math.floor(sbox[1] * this.petH));
        const x1 = Math.min(this.W, Math.floor(sbox[2] * this.W));
        const y1 = Math.min(this.petH, Math.floor(sbox[3] * this.petH));
        const w = x1 - x0, h = y1 - y0;
        if (w >= 4 && h >= 4) {
          const ctx = this.stageCtx;
          const frameIdx = frame ? frame.idx : 0;
          const useCache = !this.blinkT0 && !this.blend;
          const cacheKey = `shy|${this.act}|${frameIdx}|${dx}|${dy}|${x0}|${y0}|${w}|${h}`;
          if (useCache) {
            const hit = this._lruGet(this.microCache, cacheKey);
            if (hit && hit.tile) {
              ctx.clearRect(x0, y0, w, h);
              ctx.drawImage(hit.tile, x0, y0);
              return;
            }
          }
          const src = ctx.getImageData(x0, y0, w, h).data;
          const out = new Uint8ClampedArray(src);
          const wxArr = new Float32Array(w);
          const wyArr = new Float32Array(h);
          // 用完整 2π 汉宁窗让上下左右四条边界都平滑归零，消除右/下边缘接缝断层
          for (let x = 0; x < w; x++) {
            wxArr[x] = w > 1 ? (1 - Math.cos((x / (w - 1)) * Math.PI * 2)) * 0.5 : 0;
          }
          for (let y = 0; y < h; y++) {
            wyArr[y] = h > 1 ? (1 - Math.cos((y / (h - 1)) * Math.PI * 2)) * 0.5 : 0;
          }
          for (let y = 0; y < h; y++) {
            const wy = wyArr[y];
            for (let x = 0; x < w; x++) {
              const wgt = wy * wxArr[x];
              const fx = clamp(x - dx * wgt, 0, w - 1);
              const fy = clamp(y - dy * wgt, 0, h - 1);
              const x0f = Math.floor(fx), y0f = Math.floor(fy);
              const x1f = Math.min(w - 1, x0f + 1), y1f = Math.min(h - 1, y0f + 1);
              const tx = fx - x0f, ty = fy - y0f;
              const i00 = (y0f * w + x0f) * 4;
              const i10 = (y0f * w + x1f) * 4;
              const i01 = (y1f * w + x0f) * 4;
              const i11 = (y1f * w + x1f) * 4;
              const w00 = (1 - tx) * (1 - ty) * (src[i00 + 3] / 255);
              const w10 = tx * (1 - ty) * (src[i10 + 3] / 255);
              const w01 = (1 - tx) * ty * (src[i01 + 3] / 255);
              const w11 = tx * ty * (src[i11 + 3] / 255);
              const aSum = w00 + w10 + w01 + w11;
              const di = (y * w + x) * 4;
              if (aSum <= 1e-4) {
                out[di] = out[di + 1] = out[di + 2] = out[di + 3] = 0;
              } else {
                out[di] = Math.round((src[i00] * w00 + src[i10] * w10 + src[i01] * w01 + src[i11] * w11) / aSum);
                out[di + 1] = Math.round((src[i00 + 1] * w00 + src[i10 + 1] * w10 + src[i01 + 1] * w01 + src[i11 + 1] * w11) / aSum);
                out[di + 2] = Math.round((src[i00 + 2] * w00 + src[i10 + 2] * w10 + src[i01 + 2] * w01 + src[i11 + 2] * w11) / aSum);
                out[di + 3] = Math.round(clamp(aSum, 0, 1) * 255);
              }
            }
          }
          if (useCache) {
            const tile = makeCanvas(w, h);
            tile.getContext('2d').putImageData(new ImageData(out, w, h), 0, 0);
            this._lruPut(this.microCache, cacheKey, { tile }, w * h * 4, 64, 16 * 1024 * 1024);
            ctx.clearRect(x0, y0, w, h);
            ctx.drawImage(tile, x0, y0);
          } else {
            ctx.putImageData(new ImageData(out, w, h), x0, y0);
          }
        }
      }
    }
  }

  _blush(now, cfg) {
    const pulse = 0.55 + 0.45 * Math.sin(now * 1.9);
    const ctx = this.stageCtx;
    const tr = this.poseTransform.get(this.act);
    const rk = tr ? (tr.rawCW * (tr.effS ?? tr.s) / this.CW) : 1;
    const cheeks = (cfg && cfg.cheeks) || DEFAULT_SHY_CHEEK;
    ctx.save();
    ctx.globalCompositeOperation = 'source-atop';
    for (const [cxr, cyr, rr] of cheeks) {
      const [mx, my] = this._mapNormPt(this.act, cxr, cyr);
      const r = Math.max(3, rr * rk * this.W * (1 + 0.06 * pulse));
      const x = mx * this.W, y = my * this.petH;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, `rgba(255,120,130,${0.30 * pulse * 0.6})`);
      g.addColorStop(1, 'rgba(255,120,130,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // ---------- 气泡 / 音符 / 特效 ----------
  addBubble(ch, now = nowSec()) {
    if (this.bubbles.length >= MAX_BUBBLES) this.bubbles.shift();
    this.keyTimes.push(now);
    if (this.keyTimes.length > 60) this.keyTimes.shift();
    const [row, frac] = keyPos(ch);
    const size = Math.max(16, 46 * this.ps);
    const typingId = this.resolveBinding('typing') || this.act;
    const meta = this.getActionMeta(typingId);
    const bCfg = meta && meta.effects && meta.effects.typingBubbles;
    let mx, my;
    if (bCfg && Array.isArray(bCfg.origin)) {
      mx = clamp(bCfg.origin[0] + (frac - 0.5) * 0.36, 0.1, 0.9);
      my = clamp(bCfg.origin[1] + 0.03 * row, 0.1, 0.85);
    } else {
      [mx, my] = this._mapNormPt(typingId, 0.10 + 0.80 * frac, 0.55 + 0.03 * row);
    }
    const x = this.W * mx;
    const y = this.headroom + this.petH * my - size * 0.5;
    this.bubbles.push({
      ch, x: x + rand(-this.W * 0.03, this.W * 0.03),
      y: y + rand(-this.petH * 0.02, this.petH * 0.02), t0: now
    });
    this.handT0 = now;
    this.handSide = -this.handSide;
    this._dirty = true;
  }

  addNote(now = nowSec()) {
    const musicId = this.resolveBinding('music') || this.act;
    const meta = this.getActionMeta(musicId);
    const spots = (meta && meta.effects && meta.effects.notes && meta.effects.notes.spots) || NOTE_SPOTS;
    const spot = spots[Math.floor(Math.random() * spots.length)];
    const [mx, my] = meta && meta.effects && meta.effects.notes && meta.effects.notes.spots
      ? this._mapNormPt(musicId, spot[0], spot[1])
      : spot;
    this.notes.push({
      glyph: NOTE_GLYPHS[Math.floor(Math.random() * NOTE_GLYPHS.length)],
      color: NOTE_COLORS[Math.floor(Math.random() * NOTE_COLORS.length)],
      x: this.W * mx, y: this.headroom + this.petH * my,
      t0: now, life: NOTE_LIFE
    });
    this._dirty = true;
  }

  addFx(kind, x, y, now = nowSec()) {
    this.fx.push({ kind, x, y, t0: now });
    this._dirty = true;
  }

  setBoard(text, dur = 10) {
    this.board = { text, t0: nowSec(), dur };
    this._dirty = true;
  }

  clearBoard() { this.board = null; this._dirty = true; }

  clearOSD() { this.osd = null; this._dirty = true; }

  setOSD(kind, text, pct = 0, dur = 1.8) {
    this.osd = { kind, text, pct, t0: nowSec(), dur };
    this._dirty = true;
  }

  _wrapText(ctx, text, maxw) {
    const out = [];
    for (const para of String(text).split('\n')) {
      let line = '';
      for (const ch of para) {
        const trial = line + ch;
        if (ctx.measureText(trial).width > maxw && line) {
          out.push(line);
          line = ch;
        } else line = trial;
      }
      out.push(line);
    }
    return out;
  }

  // ---------- 自定义微动（区域 / 旋转 / 缩放 / 方向 / 幅度 / 周期） ----------
  _effMicroCfg(meta, cfg, frameIdx = 0) {
    const base = cfg || (meta && meta.effects && meta.effects.microMotion) || {};
    const firstId = this.charSpec && this.charSpec.variants && this.charSpec.variants[0]
      ? this.charSpec.variants[0].id : null;
    const legacyVar = (meta && meta.legacyVariantId) || firstId;
    const legacyShared = !!(meta && meta.legacyVariantId)
      || (!!(meta && meta.userEdited)
        && !Object.values((meta && meta.skinOverrides) || {}).some(o => o && o.userEdited));
    const userEdited = legacyShared;
    const ovMicro = meta && meta.skinOverrides && meta.skinOverrides[this.variantId]
      ? meta.skinOverrides[this.variantId].microMotion : null;
    let effCfg = base;
    if (ovMicro && typeof ovMicro === 'object') {
      // 逐帧清单存在时 null 槽位表示该帧明确无微动，不回落到顶层/共享配置
      if (Array.isArray(ovMicro.list)) {
        const slot = ovMicro.list[frameIdx];
        return (slot && typeof slot === 'object') ? slot : null;
      }
      effCfg = ovMicro;
    } else if (!userEdited || this.variantId !== legacyVar) {
      const fk = Array.isArray(base.frameKeys) ? base.frameKeys[frameIdx] : this.act;
      const bySkin = (this.charSpec && this.charSpec.builtin && this.charSpec.id === 'dazhuang'
        && fk && MICRO_MOTION_BY_SKIN[fk]) ? MICRO_MOTION_BY_SKIN[fk][this.variantId] : null;
      if (bySkin && (!userEdited || this.variantId !== legacyVar)) effCfg = bySkin;
      else if (userEdited && this.variantId !== legacyVar
        && this.charSpec && this.charSpec.builtin && this.charSpec.id === 'dazhuang') {
        effCfg = (fk ? MICRO_MOTION[fk] : null) || null;
      }
      else if (Array.isArray(base.list) && base.list[frameIdx]) effCfg = base.list[frameIdx];
    } else if (Array.isArray(base.list) && base.list[frameIdx]) {
      effCfg = base.list[frameIdx];
    }
    if (effCfg === base && !Object.keys(base).length) return null;
    return effCfg;
  }

  _microQuantizedStep(now, period) {
    const p = Math.max(0.4, Number(period) > 0 ? Number(period) : 3);
    const phase = ((now / p) % 1 + 1) % 1;
    return Math.round(phase * 20) % 20;
  }

  _microMotion(now, cfg, frame) {
    const frameIdx = frame ? frame.idx : 0;
    const meta = this.getActionMeta(this.act);
    const eff = this._effMicroCfg(meta, cfg, frameIdx);
    const regions = eff && Array.isArray(eff.regions) && eff.regions.length ? eff.regions.slice(0, 8) : null;
    if (!regions) { this._microMotionOne(now, cfg, frame); return; }
    for (const r of regions) {
      if (r && r.enabled !== false && Array.isArray(r.box)) this._microMotionOne(now, cfg, frame, r);
    }
  }

  _microMotionOne(now, cfg, frame, region = null) {
    const frameIdx = frame ? frame.idx : 0;
    const meta = this.getActionMeta(this.act);
    const baseCfg = this._effMicroCfg(meta, cfg, frameIdx);
    const effCfg = region ? { ...(baseCfg || {}), ...region } : baseCfg;
    if (!effCfg || effCfg.enabled === false) return;
    const rawBox = Array.isArray(effCfg.box) && effCfg.box.length >= 4
      ? effCfg.box : [0.30, 0.52, 0.70, 0.98];
    const box = this._mapImageNormBox(this.act, frameIdx, rawBox);
    const x0 = Math.floor(box[0] * this.W);
    const y0 = Math.floor(box[1] * this.petH);
    const x1 = Math.ceil(box[2] * this.W);
    const y1 = Math.ceil(box[3] * this.petH);
    const w = x1 - x0, h = y1 - y0;
    if (w < 4 || h < 4) return;
    if (x1 <= 0 || y1 <= 0 || x0 >= this.W || y0 >= this.petH) return;
    const angleDeg = Number.isFinite(Number(effCfg.angle))
      ? Number(effCfg.angle)
      : (rawBox.length >= 5 && Number.isFinite(Number(rawBox[4])) ? Number(rawBox[4]) : 0);
    const trM = (() => { const fr = this.actionFrames.get(this.act); return (fr && fr[frameIdx] && fr[frameIdx].transform) || this.poseTransform.get(this.act) || {}; })();
    const adjAngle = (trM.flipX ? -angleDeg : angleDeg) + (Number(trM.rot) || 0) * (trM.flipX ? -1 : 1);
    const rad = adjAngle * Math.PI / 180;
    const hasRot = Math.abs(adjAngle) >= 0.25;
    const cx = x0 + w * 0.5, cy = y0 + h * 0.5;
    const mode = ['sway', 'nod', 'rotate', 'breath'].includes(effCfg.mode) ? effCfg.mode : 'sway';
    const rawAmp = Number(effCfg.amp) > 0 ? Number(effCfg.amp) : 6;
    const amp = Math.max(0.5, rawAmp * this.ps);
    const period = Math.max(0.4, Number(effCfg.period) > 0 ? Number(effCfg.period) : 3);
    const qStep = this._microQuantizedStep(now, period);
    const ph = (qStep / 20) * Math.PI * 2;
    const s = Math.sin(ph);
    const ctx = this.stageCtx;
    // 上下点头自动判定固定端：选区在下半身（如坐姿小腿 y0+y1>1）固定膝盖上沿 (v=0) 防穿帮，上半身（如点头）固定颈部下沿 (1-v)
    const nodTopHinge = (rawBox[1] + rawBox[3]) > 1.0;
    // 四边严格归零的平滑窗：选区边界位移严格为 0，与外部像素 1:1 相接，无裁切缝隙
    const pinEnv = (t, edge = 0.22) => {
      if (t <= 0 || t >= 1) return 0;
      if (t < edge) return 0.5 * (1 - Math.cos((t / edge) * Math.PI));
      if (t > 1 - edge) return 0.5 * (1 - Math.cos(((1 - t) / edge) * Math.PI));
      return 1;
    };
    const dx = mode === 'sway' ? Math.round(amp * s) : 0;
    const dy = mode === 'nod' ? Math.round(amp * s) : 0;
    const rotRad = mode === 'rotate' ? (rawAmp * s * Math.PI / 180) : 0;
    const breathDelta = mode === 'breath' ? (0.03 * s * Math.min(4, rawAmp / 4)) : 0;
    if (mode === 'sway' || mode === 'nod') {
      if (!dx && !dy) return;
    } else if (Math.abs(s) < 1e-4) {
      return;
    }

    const cosA = hasRot ? Math.cos(rad) : 1;
    const sinA = hasRot ? Math.sin(rad) : 0;
    const halfW = w * 0.5, halfH = h * 0.5;
    const extX = hasRot ? (Math.abs(halfW * cosA) + Math.abs(halfH * sinA)) : halfW;
    const extY = hasRot ? (Math.abs(halfW * sinA) + Math.abs(halfH * cosA)) : halfH;
    const ax0 = clamp(Math.floor(cx - extX), 0, this.W - 2);
    const ay0 = clamp(Math.floor(cy - extY), 0, this.petH - 2);
    const ax1 = clamp(Math.ceil(cx + extX), ax0 + 2, this.W);
    const ay1 = clamp(Math.ceil(cy + extY), ay0 + 2, this.petH);
    const aw = ax1 - ax0, ah = ay1 - ay0;
    if (aw < 4 || ah < 4) return;

    const useCache = !this.blinkT0 && !this.blend;
    const cacheKey = `mms|${this.act}|${frameIdx}|${mode}|${qStep}|${Math.round(rawAmp * 10)}|${Math.round(adjAngle * 2)}|${ax0}|${ay0}|${aw}|${ah}|${nodTopHinge ? 1 : 0}`;
    if (useCache) {
      const hit = this._lruGet(this.microCache, cacheKey);
      if (hit && hit.tile) {
        ctx.clearRect(ax0, ay0, aw, ah);
        ctx.drawImage(hit.tile, ax0, ay0);
        return;
      }
    }
    const src = ctx.getImageData(ax0, ay0, aw, ah).data;
    const out = new Uint8ClampedArray(src);
    for (let y = 0; y < ah; y++) {
      const py = ay0 + y + 0.5 - cy;
      for (let x = 0; x < aw; x++) {
        const px = ax0 + x + 0.5 - cx;
        const lx = hasRot ? (px * cosA + py * sinA) : px;
        const ly = hasRot ? (-px * sinA + py * cosA) : py;
        const u = (lx + halfW) / w;
        const v = (ly + halfH) / h;
        if (u <= 0 || u >= 1 || v <= 0 || v >= 1) continue;
        const win = pinEnv(u, 0.22) * pinEnv(v, 0.22);
        if (win <= 0) continue;
        let slx = lx, sly = ly;
        if (mode === 'rotate') {
          const theta = -rotRad * win;
          const cr = Math.cos(theta), sr = Math.sin(theta);
          slx = lx * cr - ly * sr;
          sly = lx * sr + ly * cr;
        } else if (mode === 'breath') {
          const sc = Math.max(0.25, 1 + breathDelta * win);
          slx = lx / sc;
        } else {
          const dir = (mode === 'sway' || nodTopHinge) ? (0.25 + 0.75 * v) : (0.25 + 0.75 * (1 - v));
          const k = dir * win;
          slx = lx - dx * k;
          sly = ly - dy * k;
        }
        const spx = hasRot ? (slx * cosA - sly * sinA + cx - ax0 - 0.5) : (slx + cx - ax0 - 0.5);
        const spy = hasRot ? (slx * sinA + sly * cosA + cy - ay0 - 0.5) : (sly + cy - ay0 - 0.5);
        const fx = clamp(spx, 0, aw - 1);
        const fy = clamp(spy, 0, ah - 1);
        const xa = Math.floor(fx), ya = Math.floor(fy);
        const xb = Math.min(aw - 1, xa + 1), yb = Math.min(ah - 1, ya + 1);
        const tx = fx - xa, ty = fy - ya;
        const i00 = (ya * aw + xa) * 4, i10 = (ya * aw + xb) * 4;
        const i01 = (yb * aw + xa) * 4, i11 = (yb * aw + xb) * 4;
        const w00 = (1 - tx) * (1 - ty) * (src[i00 + 3] / 255);
        const w10 = tx * (1 - ty) * (src[i10 + 3] / 255);
        const w01 = (1 - tx) * ty * (src[i01 + 3] / 255);
        const w11 = tx * ty * (src[i11 + 3] / 255);
        const aSum = w00 + w10 + w01 + w11;
        const di = (y * aw + x) * 4;
        if (aSum <= 1e-4) {
          out[di] = out[di + 1] = out[di + 2] = out[di + 3] = 0;
        } else {
          out[di] = Math.round((src[i00] * w00 + src[i10] * w10 + src[i01] * w01 + src[i11] * w11) / aSum);
          out[di + 1] = Math.round((src[i00 + 1] * w00 + src[i10 + 1] * w10 + src[i01 + 1] * w01 + src[i11 + 1] * w11) / aSum);
          out[di + 2] = Math.round((src[i00 + 2] * w00 + src[i10 + 2] * w10 + src[i01 + 2] * w01 + src[i11 + 2] * w11) / aSum);
          out[di + 3] = Math.round(clamp(aSum, 0, 1) * 255);
        }
      }
    }
    if (useCache) {
      const tile = makeCanvas(aw, ah);
      tile.getContext('2d').putImageData(new ImageData(out, aw, ah), 0, 0);
      this._lruPut(this.microCache, cacheKey, { tile }, aw * ah * 4, 64, 16 * 1024 * 1024);
      ctx.clearRect(ax0, ay0, aw, ah);
      ctx.drawImage(tile, ax0, ay0);
    } else {
      ctx.putImageData(new ImageData(out, aw, ah), ax0, ay0);
    }
  }

  // ---------- 犯困 Z ----------
  _drawZzz(ctx, now, cfg) {
    const origin = (cfg && Array.isArray(cfg.origin)) ? cfg.origin : [0.60, 0.16];
    const [mx, my] = this._mapNormPt(this.act, origin[0], origin[1]);
    const bx = this.W * mx;
    const by = this.headroom + this.petH * my;
    const k = Math.max(0.6, this.ps * 1.5);
    const period = 2.6;
    ctx.save();
    for (let i = 0; i < 3; i++) {
      const p = ((now / period) + i / 3) % 1;
      const alpha = p < 0.15 ? p / 0.15 : (p > 0.7 ? (1 - p) / 0.3 : 1);
      if (alpha <= 0.01) continue;
      const px = Math.round((12 + 22 * p + 6 * Math.sin(p * 6.0 + i)) * k);
      const size = Math.round((13 + 15 * p) * k);
      ctx.globalAlpha = clamp(alpha * 0.92, 0, 1);
      ctx.font = `800 ${size}px ${FONT_STACK}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const margin = size * 0.6 + 2;
      const x = clamp(bx + px, margin, Math.max(margin, this.W - margin));
      const y = clamp(by - p * 34 * k, margin, Math.max(margin, this.H - margin));
      ctx.lineWidth = Math.max(2, size * 0.18);
      ctx.strokeStyle = 'rgba(38,48,66,0.9)';
      ctx.strokeText('Z', x, y);
      ctx.fillStyle = 'rgb(190,225,255)';
      ctx.fillText('Z', x, y);
    }
    ctx.restore();
  }

  // ---------- 传送门 ----------
  _drawPortal(ctx, now) {
    const p = this.portal;
    if (!p) return;
    const t = (now - p.t0) / p.dur;
    if (t >= 1 || t < 0) { this.portal = null; return; }
    const rawK = p.dir === 'in' ? t : 1 - t; // 0=完全收拢 1=完全展开
    const k = rawK * rawK * (3 - 2 * rawK);
    const cx = this.W * 0.5;
    const cy = this.headroom + this.petH * 0.48;
    // 确保时空之门明显大于当前角色尺寸（略留画布安全边距避免裁切）
    const baseRx = Math.max(24, this.W * 0.62);
    const baseRy = Math.max(28, this.petH * 0.60);
    const maxRx = Math.max(24, Math.min(baseRx, this.W * 0.5 + (this.spinPadL || 0) - 2));
    const maxRy = Math.max(28, Math.min(baseRy, (this.petH + this.headroom) * 0.5 - 2));
    const rx = Math.max(12, Math.max(this.W * 0.49, maxRx)) * (0.22 + 0.78 * k);
    const ry = Math.max(16, Math.max(this.petH * 0.52, maxRy)) * (0.22 + 0.78 * k);
    ctx.save();
    ctx.globalAlpha = clamp(1 - Math.abs(k - 0.5) * 0.9, 0.35, 1);
    const g = ctx.createRadialGradient(cx, cy, Math.max(1, rx * 0.12), cx, cy, Math.max(4, Math.max(rx, ry) * 1.08));
    g.addColorStop(0, 'rgba(186,238,255,0.92)');
    g.addColorStop(0.45, 'rgba(56,189,248,0.62)');
    g.addColorStop(0.75, 'rgba(79,70,229,0.34)');
    g.addColorStop(1, 'rgba(30,41,110,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    // 外层光环与旋转能量弧
    ctx.lineWidth = Math.max(2.5, 4 * this.ps);
    ctx.strokeStyle = 'rgba(200,244,255,0.92)';
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx * 0.94, ry * 0.94, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.lineWidth = Math.max(1.8, 2.8 * this.ps);
    ctx.strokeStyle = 'rgba(125,211,252,0.88)';
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx * 0.78, ry * 0.84, now * 3.4, 0, Math.PI * 1.35);
    ctx.stroke();
    ctx.restore();
  }

  // ---------- 脏重绘判定（纯静止待机时跳过无意义合成，降 CPU） ----------
  needsRender(now) {
    if (this._dirty) return true;
    const webDpr = clamp(window.devicePixelRatio || 1, 1, 3);
    const ws = clamp(this.winScale > 0 ? this.winScale : webDpr, 0.5, 4);
    if (Math.abs(ws - this.dpr) > 0.01 || Math.abs(webDpr - (this._webDpr || webDpr)) > 0.01) {
      return true;
    }
    if (this.blend || this.dragging || this.phys || this.squashK < 0.995) return true;
    if (this.blinkT0 || this.pendingBlink) return true;
    const frames = this.actionFrames.get(this.act);
    if (!frames || frames.length > 1) return true;
    const frame0 = frames[0];
    if (frame0 && frame0.closedCanvas && now >= this.nextBlink) return true;
    const meta = this.getActionMeta(this.act);
    const eff = (meta && meta.effects) || {};
    if (eff.legSwing || eff.blush?.enabled || eff.hugSway?.enabled) return true;
    if (eff.shyScratch?.enabled) return true;
    const microCfg0 = this._effMicroCfg(meta, eff.microMotion, 0);
    if (microCfg0 && microCfg0.enabled !== false) {
      const qStep = this._microQuantizedStep(now, microCfg0.period);
      if (this._lastMicroKey !== `${this.act}|0|${qStep}`) return true;
    }
    if (eff.handTap?.enabled && now - this.handT0 < HAND_TAP_DUR && now >= this.handT0) return true;
    if (this.zzzEnabled && eff.zzz && eff.zzz.enabled !== false) return true;
    if (this.portal || this.dragShake > 0.001 || Math.abs(this.dragAngle) > 0.001) return true;
    if (this.sweat > 0.02 || this.sweatDrops.length || this.keyTimes.length) return true;
    if (this.bubbles.length || this.notes.length || this.fx.length || this.board || this.osd) return true;
    const boardAct = this.resolveBinding ? this.resolveBinding('remindBoard') : null;
    if (!this.remind && (this.act === 'sign' || this.act === boardAct)
      && (this.charId === 'dazhuang' || this.act === 'sign')) {
      const idx = Math.floor(Math.max(0, now - (this.actT0 || now)) / SIGN_PHRASE_DUR) % SIGN_PHRASES.length;
      if (idx !== (this._lastBoardIdx ?? -1)) return true;
    }
    if (Math.abs((this.peekTilt || 0) - (this._lastPeekTilt || 0)) > 0.0005) return true;
    if (!!this.throwMirror !== !!this._lastThrowMirror) return true;
    return false;
  }

  // ---------- 每帧合成 ----------
  render(now) {
    this._dirty = false;
    this._lastPeekTilt = this.peekTilt || 0;
    this._lastThrowMirror = !!this.throwMirror;
    const ctx = this.ctx;
    const webDpr = clamp(window.devicePixelRatio || 1, 1, 3);
    const ws = clamp(this.winScale > 0 ? this.winScale : webDpr, 0.5, 4);
    if (Math.abs(ws - this.dpr) > 0.01 || Math.abs(webDpr - (this._webDpr || webDpr)) > 0.01) {
      this.resize(true);
    }
    const dt = this._lastFrameNow
      ? clamp(now - this._lastFrameNow, 0.001, 0.1) : 0.016;
    this._lastFrameNow = now;
    const { W, petH, headroom } = this;
    const padL = this.spinPadL || 0;
    const padT = this.spinPadT || 0;
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    if (!this.actionFrames.size) return;

    const frame = this.currentFrame(now);
    if (!frame) return;
    // 只用当前帧自己的闭眼图：多帧动作某帧合成失败时该帧不眨，不闪现第1帧闭眼图
    const hasClosed = !!(frame && frame.closedCanvas);
    const meta0 = this.getActionMeta(this.act);

    // 眨眼调度（仅对支持闭眼帧的动作生效）；切换淡化期顺延不吞：
    // 进行中的眨眼暂停计时、到期/外部请求的眨眼等淡化结束再触发
    if (this.blend && this.blinkT0) this.blinkT0 += dt;
    const blinkCfg = (meta0 && this._effBlinkCfg) ? this._effBlinkCfg(meta0) : ((meta0 && meta0.blink) || {});
    const blinkGap = Array.isArray(blinkCfg.gap) && blinkCfg.gap.length >= 2
      ? [Math.max(0.3, Number(blinkCfg.gap[0]) || BLINK_GAP[0]), Math.max(0.4, Number(blinkCfg.gap[1]) || BLINK_GAP[1])]
      : BLINK_GAP;
    const blinkDur = Array.isArray(blinkCfg.dur) && blinkCfg.dur.length >= 2
      ? [Math.max(0.05, Number(blinkCfg.dur[0]) || 0.12), Math.max(0.06, Number(blinkCfg.dur[1]) || 0.30)]
      : BLINK_DUR; // 默认沿用先生修复的闭眼时长
    if (this.blinkT0) {
      if (now - this.blinkT0 >= this.blinkDur) this.blinkT0 = 0;
    } else if (!this.dragging && !this.phys && !this.remind && !this.blend && hasClosed &&
      (this.pendingBlink || now >= this.nextBlink)) {
      const queued = this.pendingBlink;
      this.pendingBlink = false;
      this.blinkT0 = now;
      this.lastBlinkFire = now;
      if (!queued) {
        this.blinkDur = rand(blinkDur[0], blinkDur[1]);
        this.nextBlink = now + (Math.random() < 0.12
          ? this.blinkDur + rand(0.14, 0.22) : rand(blinkGap[0], blinkGap[1]));
      }
    } else if (this.pendingBlink && !this.blend && !hasClosed) {
      this.pendingBlink = false; // 已切到无闭眼图动作，丢弃顺延请求
    } else if (!hasClosed && now >= this.nextBlink) {
      // 无闭眼动作期间眨眼计时过期：顺延到稍后，切回有闭眼动作时不立刻眨（轻微#3）
      this.nextBlink = now + rand(1.2, 3.5);
    }

    let img = this._sc(`${this.act}#${frame.idx}`, frame.canvas);
    if (this.blinkT0 && !this.blend && hasClosed) {
      // 半闭过渡：闭眼图按曲线 alpha 叠在睁眼图上，不再阈值硬切换
      const c = blinkCurve(clamp((now - this.blinkT0) / this.blinkDur, 0, 1));
      const closedImg = this._sc(`closed:${this.act}#${frame.idx}`, frame.closedCanvas);
      if (closedImg && c >= 0.99) img = closedImg;
      else if (closedImg && c > 0.01 && this.blinkBuf) {
        const bb = this.blinkBufCtx;
        bb.clearRect(0, 0, W, petH);
        bb.globalAlpha = 1;
        bb.drawImage(img, 0, 0);
        bb.globalAlpha = c;
        bb.drawImage(closedImg, 0, 0);
        bb.globalAlpha = 1;
        img = this.blinkBuf;
      }
    }
    const st = this.stageCtx;
    st.clearRect(0, 0, W, petH);
    let directDragDrawn = false;

    if (this.dragging) {
      // 拖拽阻尼单摆：以抓取锚点 (gx, gy) 为固定圆心，支持 360° 倒立与连续无限旋转。
      // 安卓同样保留拎起摇晃（dragSpinDisabled 只禁止扩画布，不再关闭摆动）
      // 拖拽阻尼单摆：以鼠标抓取锚点 (gx, gy) 为固定圆心，支持 360° 倒立与连续无限旋转
      if (now - (this.dragLastPushT || 0) > 0.045) {
        const stopAx = -this.dragVelX / 0.06;
        const stopAy = -this.dragVelY / 0.06;
        this.dragAccX = this.dragAccX * 0.45 + stopAx * 0.55;
        this.dragAccY = this.dragAccY * 0.45 + stopAy * 0.55;
        this.dragVelX *= Math.exp(-dt * 18);
        this.dragVelY *= Math.exp(-dt * 18);
      }
      const gOverL = 44.0;
      const damping = 1.45;
      const axIn = clamp(this.dragAccX || 0, -45000, 45000);
      const ayIn = clamp(this.dragAccY || 0, -45000, 45000);
      const subDt = dt * 0.25;
      for (let k = 0; k < 4; k++) {
        // 二维支撑点加速度驱动力矩：水平/竖直甩动都按切向分量作用于当前摆角，可顺势越过顶点整圈旋转
        const drive = (axIn * Math.cos(this.dragAngle) + ayIn * Math.sin(this.dragAngle)) / 620;
        const alpha = -gOverL * Math.sin(this.dragAngle) - damping * this.dragOmega + drive;
        this.dragOmega = clamp(this.dragOmega + alpha * subDt, -45, 45);
        this.dragAngle += this.dragOmega * subDt;
      }
      this.dragAccX *= Math.exp(-dt * 12);
      this.dragAccY *= Math.exp(-dt * 12);
      const [gx, gy] = this.grabPointStage();
      if (!this.blend) {
        ctx.save();
        ctx.translate(padL + gx, padT + headroom + gy);
        if (Math.abs(this.dragAngle) > 0.001) ctx.rotate(this.dragAngle);
        ctx.drawImage(img, -gx, -gy);
        ctx.restore();
        directDragDrawn = true;
      } else if (Math.abs(this.dragAngle) > 0.001) {
        st.save();
        st.translate(gx, gy);
        st.rotate(this.dragAngle);
        st.drawImage(img, -gx, -gy);
        st.restore();
      } else {
        st.drawImage(img, 0, 0);
      }
    } else if (this.squashK < 0.995) {
      const ay = Math.round(this.hip * petH);
      st.save();
      st.translate(0, ay);
      st.scale(1, this.squashK);
      st.drawImage(img, 0, -ay);
      st.restore();
    } else {
      st.drawImage(img, 0, 0);
    }

    if (this.blend) {
      const t = ease(clamp((now - this.blend.t0) / this.blend.dur, 0, 1));
      const bb = this.blendBufCtx;
      bb.clearRect(0, 0, W, petH);
      bb.globalAlpha = 1 - t;
      bb.drawImage(this.blend.snap, 0, 0, W, petH);
      bb.globalAlpha = t;
      bb.drawImage(this.stage, 0, 0);
      bb.globalAlpha = 1;
      st.clearRect(0, 0, W, petH);
      st.drawImage(this.blendBuf, 0, 0);
      if (t >= 1) this.blend = null;
    }

    const meta = this.getActionMeta(this.act);
    const eff = (meta && meta.effects) || {};
    if (!this.dragging && !this.phys && !this.remind && !this.blend && eff.legSwing) {
      this._legSwing(now, frame);
    }
    if (eff.handTap && eff.handTap.enabled) this._handTap(now, eff.handTap);
    if (eff.shyScratch && eff.shyScratch.enabled) this._shyExtras(now, eff.shyScratch, frame);
    if (eff.blush && eff.blush.enabled) this._blush(now, eff.blush);
    const microCfg = this._effMicroCfg(meta, eff.microMotion, frame ? frame.idx : 0);
    if (microCfg && microCfg.enabled !== false
      && !this.dragging && !this.phys && !this.blend) {
      this._microMotion(now, eff.microMotion, frame);
      this._lastMicroKey = `${this.act}|${frame ? frame.idx : 0}|${this._microQuantizedStep(now, microCfg.period)}`;
    } else {
      this._lastMicroKey = '';
    }
    // 后两帧（准备投掷与出手帧）在微动等特效完成后绕锚点竖轴翻转，使局部特效与手势方向同步镜像
    const mirror = this.isThrowMirrorFrame(meta, frame.idx) ? 1 : 0;
    if (mirror && !directDragDrawn) {
      const axStage = W * (this.anchorX / this.CW);
      const sx = this.scratchCtx;
      sx.clearRect(0, 0, W, petH);
      sx.drawImage(this.stage, 0, 0);
      st.clearRect(0, 0, W, petH);
      st.save();
      st.translate(axStage * 2, 0);
      st.scale(-1, 1);
      st.drawImage(this.scratch, 0, 0);
      st.restore();
    }
    // 鼠标摇晃不再驱动身体抖动；只保留「委屈抱腿」自身的轻晃
    let sway = 0;
    if (eff.hugSway && eff.hugSway.enabled && !this.dragging && !this.phys) {
      sway = Math.sin(now * 2.4) * 1.6 + Math.sin(now * 5.1) * 0.5;
    }
    const tilt = this.peekTilt || 0;
    this._lastRenderSway = sway;
    this._lastRenderTilt = tilt;
    this._stageMaskKey = (!directDragDrawn && !this.dragging && !this.phys && !this.blend
      && Math.abs(sway) <= 0.2 && Math.abs(tilt) <= 0.002
      && this.squashK >= 0.995 && !this.portal && !padL && !padT && !this.spinPadR && !this.spinPadB)
      ? `${this.charRev}|${this.act}#${frame.idx}@${this.W}x${this.H}@${mirror}`
      : '';
    ctx.save();
    ctx.translate(padL, padT);
    if (!directDragDrawn) {
      if (Math.abs(sway) > 0.2) {
        const ay = this.hip * petH;
        ctx.save();
        ctx.translate(W * 0.5 + sway, headroom + ay);
        ctx.rotate(sway * 0.0028);
        ctx.drawImage(this.stage, -W * 0.5, -ay);
        ctx.restore();
      } else if (Math.abs(tilt) > 0.002) {
        // 吸附边缘偷看：以头部中心为轴朝光标方向歪头
        const pm = this.peekMetrics();
        const px = pm.cx * (this.dpr || 1);
        const py = pm.cy * (this.dpr || 1);
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(tilt);
        ctx.drawImage(this.stage, -px, -py + headroom);
        ctx.restore();
      } else {
        ctx.drawImage(this.stage, 0, headroom);
      }
    }
    this._drawPortal(ctx, now);
    if (this.zzzEnabled && eff.zzz && eff.zzz.enabled !== false
      && !this.dragging && !this.phys) {
      this._drawZzz(ctx, now, eff.zzz);
    }

    // 拖拽晃动衰减 + 头晕星星
    if (this.dragging) {
      this.dragShake *= Math.exp(-dt * 4.5);
      if (!eff.dizzy || eff.dizzy.enabled !== false) {
        const swingRatio = clamp(Math.abs(Math.sin(this.dragAngle * 0.5)) * 1.2 + Math.abs(this.dragOmega) / 5.0, 0, 1);
        this._drawDizzy(ctx, now, 0.35 + 0.65 * Math.max(this.dragShake, swingRatio), eff.dizzy);
      }
    } else if (this.dragShake > 0.001 || Math.abs(this.dragAngle) > 0.001) {
      this.dragShake *= Math.exp(-dt * 12.0);
      this.dragAngle = Math.atan2(Math.sin(this.dragAngle), Math.cos(this.dragAngle)) * Math.exp(-dt * 12.0);
      this.dragOmega = 0;
      if (this.dragShake < 0.01) this.dragShake = 0;
      if (Math.abs(this.dragAngle) < 0.001) this.dragAngle = 0;
    }

    // 打字流汗：按最近 1 秒按键频率平滑触发
    const typingId = this.resolveBinding('typing');
    const sweatEnabled = !!(eff.sweat && eff.sweat.enabled) || (typingId && this.act === typingId && eff.sweat?.enabled !== false);
    const keyRate = this._keyRate(now);
    const sweatTarget = sweatEnabled && this.act === typingId
      ? clamp((keyRate - 4) / 7, 0, 1) : 0;
    this.sweat += (sweatTarget - this.sweat) * Math.min(1, dt * 5);
    if (sweatTarget <= 0 && this.sweat < 0.01) this.sweat = 0;
    if (this.sweat > 0.02 || this.sweatDrops.length) this._drawSweat(ctx, now, eff.sweat);

    this._drawFx(ctx, now);
    this._drawNotes(ctx, now);
    this._drawBubbles(ctx, now);
    this._drawBoard(ctx, now);
    this._drawOSD(ctx, now);
    ctx.restore();
    this._stageRendered = true;
  }

  _keyRate(now) {
    this.keyTimes = this.keyTimes.filter(t => now - t < 1.0);
    return this.keyTimes.length;
  }

  _drawDizzy(ctx, now, intensity, cfg) {
    const k = this.ps * 1.35;
    const origin = (cfg && cfg.origin) || [0.5, 0.14];
    const [mx, my] = (cfg && cfg.origin)
      ? this._mapNormPt(this.act, origin[0], origin[1])
      : origin;
    const cx = this.W * mx;
    const cy = Math.max(8 * k, this.headroom + this.petH * my);
    const orbit = Math.max(10, 44 * this.ps);
    const speed = 2.6;
    ctx.save();
    for (let i = 0; i < 3; i++) {
      const a = now * speed + (i * Math.PI * 2) / 3;
      const x = cx + Math.cos(a) * orbit;
      const y = clamp(cy + Math.sin(a) * orbit * 0.30, 2, this.H - 2);
      const twinkle = 0.7 + 0.3 * Math.sin(a * 2.3 + i);
      ctx.globalAlpha = clamp(intensity * twinkle, 0, 1);
      ctx.fillStyle = 'rgb(255,214,88)';
      this._starPath(ctx, x, y, (3.4 + 1.2 * Math.sin(a * 3)) * k);
    }
    ctx.restore();
  }

  _drawSweat(ctx, now, cfg) {
    const s = this.sweat;
    const k = Math.max(0.35, this.ps * 1.25);
    const interval = 0.62 - 0.48 * s;
    if (s > 0.02 && now - this.lastSweatSpawn >= interval) {
      this.lastSweatSpawn = now;
      const side = Math.random() < 0.5 ? -1 : 1;
      const base = (cfg && Array.isArray(cfg.origin)) ? cfg.origin : [0.5, 0.24];
      const [mx, my] = this._mapNormPt(this.act,
        base[0] + side * (0.14 + Math.random() * 0.08), base[1] + Math.random() * 0.10);
      const x = this.W * mx;
      const y = this.headroom + this.petH * my;
      this.sweatDrops.push({
        x, y,
        vy: (22 + 30 * s + Math.random() * 12) * k,
        t0: now, life: 0.55 + Math.random() * 0.45,
        r: (2.6 + 1.4 * Math.random()) * k,
        k
      });
    }
    this.sweatDrops = this.sweatDrops.filter(d => now - d.t0 < d.life);
    for (const d of this.sweatDrops) {
      const t = now - d.t0;
      const p = t / d.life;
      const alpha = (p < 0.2 ? p / 0.2 : 1 - (p - 0.2) / 0.8) * (0.55 + 0.45 * s);
      if (alpha <= 0.01) continue;
      const x = d.x + Math.sin(t * 9 + d.t0) * 1.2 * (d.k || k);
      const y = d.y + d.vy * t;
      const r = d.r * (1 - 0.25 * p);
      ctx.save();
      ctx.globalAlpha = clamp(alpha, 0, 1);
      ctx.beginPath();
      ctx.moveTo(x, y - r * 1.8);
      ctx.bezierCurveTo(x + r * 2.2, y - r * 0.4, x + r * 1.5, y + r * 1.4, x, y + r * 1.4);
      ctx.bezierCurveTo(x - r * 1.5, y + r * 1.4, x - r * 2.2, y - r * 0.4, x, y - r * 1.8);
      ctx.fillStyle = 'rgba(126,196,255,0.92)';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x - r * 0.45, y + r * 0.1, r * 0.42, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(240,250,255,0.85)';
      ctx.fill();
      ctx.restore();
    }
  }

  _drawBubbles(ctx, now) {
    if (!this.bubbles.length) return;
    this.bubbles = this.bubbles.filter(b => now - b.t0 < BUBBLE_LIFE);
    const size = Math.max(16, 46 * this.ps);
    for (const b of this.bubbles) {
      const p = (now - b.t0) / BUBBLE_LIFE;
      const alpha = Math.min(1, p / 0.12) * (1 - Math.pow(p, 1.6));
      const symbol = [...b.ch].every(c => c.charCodeAt(0) > 127);
      const px = Math.max(9, Math.round(size * (symbol ? 0.72 : 0.60)));
      ctx.save();
      ctx.globalAlpha = clamp(alpha, 0, 1);
      ctx.font = `600 ${px}px ${FONT_STACK}`;
      const tw = ctx.measureText(b.ch).width;
      const pad = Math.max(2, size * 0.20);
      const maxW = Math.max(20, this.W - 4);
      let fitPx = px;
      let fitTw = tw;
      if (tw + pad * 2 > maxW) {
        fitPx = Math.max(8, Math.floor(px * Math.max(8, maxW - pad * 2) / Math.max(1, tw)));
        ctx.font = `600 ${fitPx}px ${FONT_STACK}`;
        fitTw = ctx.measureText(b.ch).width;
      }
      const w = Math.min(maxW, Math.max(size, fitTw + pad * 2));
      const h = size;
      const rise = this.petH * 0.20 * p;
      const x = clamp(b.x + 2 * this.ps * p - w / 2, 2, Math.max(2, this.W - w - 2));
      const y = clamp(b.y - rise - h / 2, 2, Math.max(2, this.H - h - 2));
      ctx.fillStyle = 'rgba(252,253,255,0.94)';
      ctx.strokeStyle = 'rgba(64,78,104,1)';
      ctx.lineWidth = Math.max(1, h * 0.055);
      this._roundRect(ctx, x, y, w, h, h * 0.34);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = 'rgba(38,52,78,1)';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(b.ch, x + w / 2, y + h / 2 + 1, Math.max(8, w - pad * 2));
      ctx.restore();
    }
  }

  _drawNotes(ctx, now) {
    if (!this.notes.length) return;
    this.notes = this.notes.filter(n => now - n.t0 < n.life);
    for (const n of this.notes) {
      const p = (now - n.t0) / n.life;
      const alpha = p < 0.15 ? p / 0.15 : 1 - (p - 0.15) / 0.85;
      const px = Math.max(12, 44 * this.ps * (1 + 0.15 * Math.sin(p * Math.PI * 3)));
      const margin = px * 0.6 + 2;
      const nx = clamp(n.x + Math.sin(p * Math.PI * 3.2) * 6 * this.ps, margin, Math.max(margin, this.W - margin));
      const ny = clamp(n.y - p * 46 * this.ps, margin, Math.max(margin, this.H - margin));
      ctx.save();
      ctx.globalAlpha = clamp(alpha, 0, 1);
      ctx.font = `600 ${px}px ${FONT_STACK}`;
      ctx.fillStyle = n.color;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(n.glyph, nx, ny);
      ctx.restore();
    }
  }

  _drawFx(ctx, now) {
    if (!this.fx.length) return;
    this.fx = this.fx.filter(f => now - f.t0 < FX_DUR);
    const k = this.ps * 1.5;
    for (const f of this.fx) {
      const t = clamp((now - f.t0) / FX_DUR, 0, 1);
      const fade = Math.pow(1 - t, 1.5);
      ctx.save();
      ctx.globalAlpha = fade;
      if (f.kind === 'star') {
        ctx.fillStyle = 'rgb(255,226,120)';
        for (let i = 0; i < 6; i++) {
          const ang = -Math.PI / 2 + (i * Math.PI) / 3;
          const rad = (5 + 28 * t) * k;
          this._starPath(ctx, f.x + Math.cos(ang) * rad, f.y + Math.sin(ang) * rad,
            (5 - 3 * t) * k);
        }
      } else {
        ctx.fillStyle = 'rgb(206,209,215)';
        ctx.globalAlpha = fade * 0.92;
        for (let i = 0; i < 9; i++) {
          const side = i % 2 ? -1 : 1;
          const rad = (7 + 26 * t) * k * (0.55 + 0.65 * (i / 9));
          const cx = f.x + side * rad;
          const cy = f.y + 7 * k - 9 * t * k - (i % 3) * 2.5 * k;
          const rr = (4 + 5.5 * t) * k;
          ctx.beginPath();
          ctx.ellipse(cx, cy, rr, rr, 0, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
    }
  }

  _starPath(ctx, cx, cy, s) {
    const a = 0.34 * s;
    ctx.beginPath();
    ctx.moveTo(cx, cy - s); ctx.lineTo(cx + a, cy);
    ctx.lineTo(cx, cy + s); ctx.lineTo(cx - a, cy);
    ctx.closePath(); ctx.fill();
    ctx.beginPath();
    ctx.moveTo(cx - s, cy); ctx.lineTo(cx, cy + a);
    ctx.lineTo(cx + s, cy); ctx.lineTo(cx, cy - a);
    ctx.closePath(); ctx.fill();
  }

  _roundRect(ctx, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  _drawBoard(ctx, now) {
    let b = this.board;
    if (b && now - b.t0 > b.dur) { this.board = null; b = null; }
    if (!b) {
      // 举牌设为日常动作显示时：双手之间（头顶牌面区，与提醒触发同一渲染）
      // 轮换显示一句温馨话；提醒触发时 board 已有提醒文字，不走这里
      const boardAct = this.resolveBinding ? this.resolveBinding('remindBoard') : null;
      if (this.remind || (this.act !== 'sign' && this.act !== boardAct)
        || (this.charId !== 'dazhuang' && this.act === 'sign')) return;
      const idx = Math.floor(Math.max(0, now - (this.actT0 || now)) / SIGN_PHRASE_DUR)
        % SIGN_PHRASES.length;
      this._lastBoardIdx = idx;
      b = { text: SIGN_PHRASES[idx], t0: now, dur: SIGN_PHRASE_DUR };
    }
    let px = Math.round(clamp(34 * this.ps, 12, Math.max(26, 26 * (this.dpr || 1))));
    const minPx = Math.max(10, Math.round(px * 0.72));
    ctx.save();
    const headTop = this.headroom + Math.round(this.headTopY * (this.petH / this.CH));
    // 举牌帧双手高举过头：牌面下沿锚定大拇指上边缘、左右边对齐双手，
    // 牌子在手指前方、手指在牌子后面握持，而不是牌子悬在头顶。
    // 锚点为 sign 原帧坐标（394x525：左手心约 (65,52)、右手心约 (322,52)；
    // 左拇指上边缘 y≈38、右拇指尖 y≈33，两拇指不在同一水平线，
    // 取更高的右拇指 y=33 为锚点，下沿贴住右拇指上边缘（9 皮肤实测一致），
    // 经 poseTransform 映射到
    // 当前画布，随缩放/皮肤自动对齐；不做独立摇摆、不做手指抠图重绘。
    let grip = null;
    const tr = this.act === 'sign' ? this.poseTransform.get('sign') : null;
    if (tr) {
      const toX = gx => (tr.dx + gx * tr.s) / this.CW * this.W;
      const toY = gy => this.headroom + (tr.dy + gy * tr.s) / this.CH * this.petH;
      grip = { lx: toX(65), rx: toX(322), bottom: toY(33) };
    }
    const maxBoardW = Math.max(48, this.W - 8);
    const maxBoardH = Math.max(36, this.H - 8);
    const boardH = Math.min(maxBoardH, grip ? Math.max(px * 1.55 + 16, grip.bottom - 4)
      : Math.max(headTop, Math.round(this.petH * 0.42)));
    let pad = 8, lh = 20, maxLines = 1, lines = [''], innerMaxW = 28;
    for (;;) {
      ctx.font = `600 ${px}px ${FONT_STACK}`;
      pad = Math.max(8, px * 0.72);
      lh = Math.round(px * 1.5);
      maxLines = Math.max(1, Math.floor((boardH - pad * 1.6) / lh));
      innerMaxW = Math.max(28, maxBoardW - pad * 2);
      const prefWrapW = grip
        ? Math.max(48, (grip.rx - grip.lx) * 1.25 - pad * 2)
        : Math.min(300 * (this.dpr || 1), innerMaxW);
      const wrapW = Math.min(innerMaxW, prefWrapW);
      lines = this._wrapText(ctx, b.text, wrapW);
      if (lines.length <= maxLines || px <= minPx) break;
      px--;
    }
    if (lines.length > maxLines) {
      lines = lines.slice(0, maxLines);
      let last = lines[maxLines - 1];
      while (last.length > 1 && ctx.measureText(last + '…').width > innerMaxW) {
        last = last.slice(0, -1);
      }
      lines[maxLines - 1] = last + '…';
    }
    const tw = Math.max(...lines.map(l => ctx.measureText(l).width), 0);
    const baseW = grip
      ? Math.min(maxBoardW, (grip.rx - grip.lx) * 1.25)
      : Math.min(maxBoardW, 120 * Math.max(this.dpr || 1, this.ps));
    const bw = Math.min(maxBoardW, Math.max(baseW, tw + pad * 2));
    const bh = Math.min(maxBoardH, Math.round(lines.length * lh + pad * 1.6));
    const cx = grip ? (grip.lx + grip.rx) / 2 : this.W / 2;
    const x = clamp(cx - bw / 2, 4, Math.max(4, this.W - bw - 4));
    const y = clamp(grip ? (grip.bottom - bh) : (headTop - 8 - bh), 4, Math.max(4, this.H - bh - 4));
    ctx.fillStyle = 'rgba(253,254,255,0.98)';
    ctx.strokeStyle = 'rgba(70,84,110,1)';
    ctx.lineWidth = Math.max(1, px * 0.14);
    this._roundRect(ctx, x, y, bw, bh, Math.max(6, px * 0.7));
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = 'rgb(38,48,66)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const ty = y + (bh - lines.length * lh) / 2 + lh / 2;
    const textMaxW = Math.max(16, bw - pad * 2);
    lines.forEach((line, i) => {
      ctx.fillText(line, x + bw / 2, ty + i * lh, textMaxW);
    });
    ctx.restore();
  }

  _drawOSD(ctx, now) {
    const o = this.osd;
    if (!o) return;
    if (now - o.t0 > o.dur) { this.osd = null; return; }
    const p = (now - o.t0) / o.dur;
    const alpha = p < 0.1 ? p / 0.1 : p > 0.75 ? (1 - p) / 0.25 : 1;
    let px = Math.round(clamp(30 * this.ps, 12, 22));
    const label = String(o.text == null ? '' : o.text);
    const maxW = Math.max(48, this.W - 12);
    const headTop = this.headroom + Math.round(this.headTopY * (this.petH / this.CH));
    const maxH = Math.max(36, headTop - 10);
    ctx.save();
    ctx.globalAlpha = clamp(alpha, 0, 1);
    if (o.kind === 'vol') {
      let padX = Math.max(10, Math.round(px * 0.75));
      ctx.font = `600 ${px}px ${FONT_STACK}`;
      while (px > 10 && ctx.measureText(label).width > maxW - padX * 2) {
        px--;
        padX = Math.max(10, Math.round(px * 0.75));
        ctx.font = `600 ${px}px ${FONT_STACK}`;
      }
      const tw = ctx.measureText(label).width;
      const barW = Math.max(40, this.W * 0.5);
      const w = Math.min(maxW, Math.max(tw + padX * 2, barW + padX * 2));
      const h = px * 3.2;
      const x = (this.W - w) / 2;
      const y = Math.max(4, headTop - h - 8);
      ctx.fillStyle = 'rgba(30,40,58,0.86)';
      this._roundRect(ctx, x, y, w, h, Math.min(h * 0.35, 16 * (this.dpr || 1)));
      ctx.fill();
      ctx.fillStyle = '#f2f6ff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, x + w / 2, y + h * 0.32, Math.max(16, w - padX * 2));
      const bx = x + padX, by = y + h * 0.62, bw = Math.max(16, w - padX * 2), bh = Math.max(4, px * 0.35);
      ctx.fillStyle = 'rgba(255,255,255,0.22)';
      this._roundRect(ctx, bx, by, bw, bh, bh / 2);
      ctx.fill();
      ctx.fillStyle = '#8fd0ff';
      this._roundRect(ctx, bx, by, Math.max(bh, bw * clamp(o.pct / 100, 0, 1)), bh, bh / 2);
      ctx.fill();
      ctx.restore();
      return;
    }

    let padX = 12, padY = 8, lh = 18, maxTextW = 28, lines = [label], maxLines = 1;
    for (;;) {
      ctx.font = `600 ${px}px ${FONT_STACK}`;
      padX = Math.max(10, Math.round(px * 0.75));
      padY = Math.max(6, Math.round(px * 0.45));
      lh = Math.round(px * 1.38);
      maxTextW = Math.max(28, maxW - padX * 2);
      lines = this._wrapText(ctx, label, maxTextW);
      maxLines = Math.max(1, Math.floor((maxH - padY * 2) / lh));
      if ((lines.length <= maxLines && lines.length * lh + padY * 2 <= maxH) || px <= 10) break;
      px--;
    }
    if (lines.length > maxLines) {
      lines = lines.slice(0, maxLines);
      let last = lines[maxLines - 1];
      while (last.length > 1 && ctx.measureText(last + '…').width > maxTextW) {
        last = last.slice(0, -1);
      }
      lines[maxLines - 1] = last + '…';
    }
    const tw = Math.max(...lines.map(l => ctx.measureText(l).width), 0);
    const w = Math.min(maxW, Math.max(tw + padX * 2, 48));
    const h = Math.round(lines.length * lh + padY * 2);
    const x = (this.W - w) / 2;
    const y = Math.max(4, headTop - h - 8);
    ctx.fillStyle = 'rgba(30,40,58,0.86)';
    this._roundRect(ctx, x, y, w, h, Math.min(h * 0.35, 16 * (this.dpr || 1)));
    ctx.fill();
    ctx.fillStyle = '#f2f6ff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const ty = y + (h - lines.length * lh) / 2 + lh / 2;
    const lineMaxW = Math.max(16, w - padX * 2);
    lines.forEach((line, i) => {
      ctx.fillText(line, x + w / 2, ty + i * lh, lineMaxW);
    });
    ctx.restore();
  }

  isThrowMirrorFrame(meta, frameIdx) {
    if (!this.throwMirror || !meta || !meta.projectile) return false;
    const frames = this.actionFrames.get(this.act) || [];
    if (!frames.length) return false;
    const launchIdx = Math.min(frames.length - 1, meta.projectile.launchFrame || 0);
    const startIdx = frames.length >= 2 ? Math.max(0, launchIdx - 1) : launchIdx;
    return frameIdx >= startIdx && frameIdx <= launchIdx;
  }

  /** 所有动作帧不透明像素的并集包围盒（相对画布 CW×CH 的 0~1 比例）。
   *  用于安卓静态窗口裁切：换动作/换帧窗口尺寸不变，避免画面弹跳 */
  unionContentBox() {
    if (this._unionBoxRev === this.charRev && this._unionBox !== undefined) return this._unionBox;
    const cols = 64, rows = 76;
    if (!this._unionSmall) {
      this._unionSmall = makeCanvas(cols, rows);
      this._unionSmallCtx = this._unionSmall.getContext('2d', { willReadFrequently: true });
    }
    const sx = this._unionSmallCtx;
    let minC = cols, minR = rows, maxC = -1, maxR = -1;
    for (const frames of this.actionFrames.values()) {
      for (const f of frames) {
        if (!f || !f.canvas) continue;
        sx.clearRect(0, 0, cols, rows);
        sx.drawImage(f.canvas, 0, 0, this.CW, this.CH, 0, 0, cols, rows);
        const d = sx.getImageData(0, 0, cols, rows).data;
        for (let r = 0; r < rows; r++) {
          const base = r * cols;
          for (let c = 0; c < cols; c++) {
            if (d[(base + c) * 4 + 3] > 24) {
              if (c < minC) minC = c;
              if (c > maxC) maxC = c;
              if (r < minR) minR = r;
              if (r > maxR) maxR = r;
            }
          }
        }
      }
    }
    this._unionBoxRev = this.charRev;
    this._unionBox = maxC >= 0 ? {
      x: minC / cols,
      y: minR / rows,
      w: (maxC + 1 - minC) / cols,
      h: (maxR + 1 - minR) / rows
    } : null;
    return this._unionBox;
  }

  hitMask(cols = 144, rows = 216) {
    const ckey = this._stageMaskKey ? `${this._stageMaskKey}:${cols}x${rows}` : '';
    if (ckey && this.hitMaskCache.has(ckey)) {
      const obj = { w: cols, h: rows, data: this.hitMaskCache.get(ckey) };
      this._lastMaskObj = obj;
      return obj;
    }
    const m = new Uint8Array(cols * rows);
    const cw = this.canvas.width, ch = this.canvas.height;
    if (!cw || !ch || !this.stage) return { w: cols, h: rows, data: m };
    // 只按人物本体算命中，复用持久离屏画布，避免每次重绘分配临时画布
    if (!this._hitSrc || this._hitSrc.width !== cw || this._hitSrc.height !== ch) {
      this._hitSrc = makeCanvas(cw, ch);
      this._hitSrcCtx = this._hitSrc.getContext('2d');
    }
    const hctx = this._hitSrcCtx;
    hctx.clearRect(0, 0, cw, ch);
    hctx.save();
    hctx.translate(this.spinPadL || 0, this.spinPadT || 0);
    const sway = this._lastRenderSway || 0;
    const tilt = this._lastRenderTilt || 0;
    if (Math.abs(sway) > 0.2) {
      const ay = this.hip * this.petH;
      hctx.translate(this.W * 0.5 + sway, this.headroom + ay);
      hctx.rotate(sway * 0.0028);
      hctx.drawImage(this.stage, -this.W * 0.5, -ay);
    } else if (Math.abs(tilt) > 0.002) {
      const pm = this.peekMetrics();
      const px = pm.cx * (this.dpr || 1);
      const py = pm.cy * (this.dpr || 1);
      hctx.translate(px, py);
      hctx.rotate(tilt);
      hctx.drawImage(this.stage, -px, -py + this.headroom);
    } else {
      hctx.drawImage(this.stage, 0, this.headroom);
    }
    hctx.restore();
    if (!this._hitSmall || this._hitSmall.width !== cols || this._hitSmall.height !== rows) {
      this._hitSmall = makeCanvas(cols, rows);
      this._hitSmallCtx = this._hitSmall.getContext('2d', { willReadFrequently: true });
      this._hitSmallCtx.imageSmoothingEnabled = true;
      this._hitSmallCtx.imageSmoothingQuality = 'medium';
    }
    const sx = this._hitSmallCtx;
    sx.clearRect(0, 0, cols, rows);
    sx.drawImage(this._hitSrc, 0, 0, cw, ch, 0, 0, cols, rows);
    const d = sx.getImageData(0, 0, cols, rows).data;
    // 严格仅按实际可见像素（alpha > 96）判定命中，不做向外膨胀，避免遮挡背后桌面与窗口
    for (let i = 0; i < m.length; i++) m[i] = d[i * 4 + 3] > 96 ? 1 : 0;
    if (ckey) {
      if (this.hitMaskCache.size >= 64) this.hitMaskCache.clear();
      this.hitMaskCache.set(ckey, m);
    }
    const obj = { w: cols, h: rows, data: m };
    this._lastMaskObj = obj;
    return obj;
  }

  isOpaqueAtClient(clientX, clientY) {
    if (!this._stageRendered) return true;
    const rect = this.canvas && this.canvas.getBoundingClientRect
      ? this.canvas.getBoundingClientRect() : null;
    if (!rect || rect.width <= 0 || rect.height <= 0) return true;
    const lx = clientX - rect.left;
    const ly = clientY - rect.top;
    if (lx < 0 || ly < 0 || lx >= rect.width || ly >= rect.height) return false;
    const mask = this._lastMaskObj || this.hitMask(144, 216);
    if (!mask || !mask.w || !mask.h || !mask.data || !mask.data.length) return true;
    const gx = clamp(Math.floor((lx / rect.width) * mask.w), 0, mask.w - 1);
    const gy = clamp(Math.floor((ly / rect.height) * mask.h), 0, mask.h - 1);
    return mask.data[gy * mask.w + gx] === 1;
  }
}
