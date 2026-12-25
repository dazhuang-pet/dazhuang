// 渲染引擎：多角色/多帧/动图合成、眨眼、腿部/手部微动、举牌、气泡、音符、特效
import {
  HIP_RATIO, POSE_CANVAS, DEFAULT_SCALE, SCALE_MIN, SCALE_MAX, resolveCharEffectiveMetrics, sizeToScale, scaleToSize, effectiveScaleBoundsForMetrics, DWELL, DEFAULT_SKIN,
  STRUGGLE_GRAB_BY_SKIN, EYE_FIXED, EYE_FIXED_BY_SKIN, POSE_LAYOUT, POSE_LAYOUT_BY_SKIN
} from '../config.js';
import { BUILTIN_DAZHUANG, resolveAssetUrls, inferLegacyRefSize } from '../character.js';
import { loadMediaFrames } from '../anim_decoder.js';
import { buildClosedMap, buildClosedGroupsMap, resolveBlinkGroupTiming } from '../eyes.js';
import { computeAutoFit } from '../matting.js';
import { computeFrameLayout, projectFramePoint, projectNormPoint, computeEffectMetrics, resolveFxConfig } from '../shared/frame_layout.js';
import { drawMicroFxRegion, fxRegionActive, isFxTrigger, isMicroOverlayFxMode } from '../shared/micro_fx.js';
import { perfParticleCount, perfParticleDensity } from '../shared/perf_mode.js';
import { avoidPool } from '../shared/inst_dedup.js';
import { resolveInteractSlot } from '../shared/interact_logic.js';

import {
  SWITCH_FADE, FX_DUR, BLINK_GAP, BLINK_DUR, BLINK_TYPING_GAP,
  KEY_ROWS, KEY_INDENT, MAX_BUBBLES, MAX_NOTES, MAX_FX, BUBBLE_LIFE, NOTE_LIFE,
  NOTE_GLYPHS, NOTE_COLORS, NOTE_SPOTS, SIGN_PHRASES, SIGN_PHRASE_DUR,
} from './constants.js';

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

import {
  nowSec, rand, clamp, ease,
  makeCanvas, sourceWidth, sourceHeight,
  normalizeRefCanvas, normPt, normBoxes,
} from '../shared/math.js';
import { attachMicroMotion } from './micro_motion.js';
import { attachEffects } from './effects.js';
import { headBoxFromEyes, pointInBox, inverseFramePoint } from '../shared/interact_logic.js';

export class Engine {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.scale = DEFAULT_SCALE;
    this.defaultEffectiveH = 480;
    this.defaultEffectiveW = POSE_CANVAS.W;
    const initBounds = effectiveScaleBoundsForMetrics({ effH: this.defaultEffectiveH, effW: this.defaultEffectiveW });
    this.minScale = initBounds.minSc;
    this.maxScale = initBounds.maxSc;
    this.dpr = 1;
    this.ps = DEFAULT_SCALE;
    this.scaleCache = new Map();
    this.hip = HIP_RATIO;
    this._origCanvas = null;
    this._onDragSpinPadSync = null;
    this._dragPadDeferred = false;
    this._reloadResizeDeferred = false;
    this.alwaysSpinPad = false;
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
    this.avoidActions = new Set(); // 多只大壮：其他大壮正在播的动作，自动轮换避开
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
    this.say = null;        // 头部互动台词气泡 {text,t0,dur,nx,ny}
    this.particles = [];    // 头部互动粒子（爱心/泪珠），数量克制、播完即清
    this.eyeBoxes = new Map(); // act#frameIdx -> 原图坐标眼框（头部判定用）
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
    this.sweatUntil = 0; // 点击出汗特效的触发截止时刻（noteClickSweat 写入）
    this.fxEvents = {}; // 特效事件触发截止时刻 {pet/poke/press/warn/cry/body/click/land: until}
    this.fxState = {}; // 特效状态信号 {typing/music/remind/doze}，pet 主循环同步
    this.fxSwitches = {}; // 互动页全局特效开关 {particles/fxEmotion/fxAmbient/fxFeedback}，pet 主循环同步
    this.perfMode = false; // 性能模式（pet 主循环同步）：粒子减半/微动低频，默认关逐值不变
    this.sweatDrops = [];
    this.lastSweatSpawn = 0;
    this._lastFrameNow = 0;
    this._stageRendered = false;
    this._lastBoardIdx = -1;
    this.act = 'glance';
    this.prevAct = 'glance';
    this.actT0 = 0;
    this.dwellUntil = 0;
    this.actionDwellOverrides = Object.create(null);
    this.actionDurOverrides = Object.create(null);
    this.actionWeightOverrides = Object.create(null);
    this.blinkT0 = 0;
    this.blinkDur = 0.26;
    this.blinkGroupStates = new Map();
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
        const effFile = (skinPose && typeof skinPose.file === 'string' && skinPose.file.trim())
          ? skinPose.file.trim() : f.file;
        const effDur = (skinPose && Number.isFinite(Number(skinPose.dur)) && Number(skinPose.dur) > 0)
          ? Number(skinPose.dur) : f.dur;
        const urls = resolveAssetUrls(charSpec, variantId, effFile, urlOpts);
        const isBundledAsset = urls.length > 0 && /^(?:\.\.\/src\/)?assets\//i.test(String(urls[0] || ''));
        const frameStaticOnly = staticOnly && isBundledAsset;
        const media = await loadMediaFrames(urls, effFile, { staticOnly: frameStaticOnly });
        if (!media || !media.frames.length) { missingFrames.push(`${act.id}:${effFile}`); continue; }
        for (const mf of media.frames) {
          const rawW = sourceWidth(mf.source);
          const rawH = sourceHeight(mf.source);
          const effRef = inferLegacyRefSize(effFile, rawW, rawH, f, skinPose);
          const source = normalizeRefCanvas(mf.source, effRef);
          const [ax, ay] = (Number.isFinite(f.ax) && Number.isFinite(f.ay))
            ? normPt(source, f.ax, f.ay) : [f.ax, f.ay];
          frameEntries.push({
            source,
            dur: mf.dur ?? effDur ?? act.frameDur ?? 0.24,
            ax,
            ay,
            s: f.s,
            rot: Number(f.rot) || 0,
            flipX: !!f.flipX,
            flipY: !!f.flipY,
            // 代理标记跟随实际生效文件：皮肤专属文件覆盖时只认覆盖项标记；
            // 同名覆盖（如 webp->webp）未单独写 skinPose.file 时，也应继承 skinPose 的 noLegacyRef/proxySize
            noLegacyRef: !!((skinPose && typeof skinPose.file === 'string' && skinPose.file.trim())
              ? skinPose.noLegacyRef
              : (skinPose && 'noLegacyRef' in skinPose ? skinPose.noLegacyRef : f.noLegacyRef)),
            proxySize: Number((skinPose && typeof skinPose.file === 'string' && skinPose.file.trim())
              ? skinPose.proxySize
              : (skinPose && Number(skinPose.proxySize) > 0 ? skinPose.proxySize : f.proxySize)) || 0,
            sourceFrameIdx: fi
          });
        }
      }
      if (!frameEntries.length) return null;

      let closedImg = null;
      const effBlinkMode = (ovAct && ovAct.blink && ovAct.blink.mode)
        ? ovAct.blink.mode : (act.blink && act.blink.mode);
      const effClosedFile = (ovAct && ovAct.blink && typeof ovAct.blink.closedFile === 'string' && ovAct.blink.closedFile.trim())
        ? ovAct.blink.closedFile.trim() : (act.blink && act.blink.closedFile);
      if (effBlinkMode === 'frame' && effClosedFile) {
        const cUrls = resolveAssetUrls(charSpec, variantId, effClosedFile, urlOpts);
        const cMedia = await loadMediaFrames(cUrls, effClosedFile, { staticOnly });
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
    // 眼框坐标系按来源分：角色助手里用户拖框编辑的 ov 眼框是编辑画布
    // （已 letterbox 的 mf 画布）坐标，预览 synthClosed 亦按此直用；
    // act/内置表眼框是 ref 坐标（原图按 ref 尺寸缩放、无 letterbox 偏移），
    // 须经 normBoxes 变换到归一化画布。ov 再变换一次会整体下移落到脸颊。
    const effEyeBoxes = (act, idx) => {
      const ov = variantOv(act);
      const ovBlink = ov && ov.blink && typeof ov.blink === 'object' ? ov.blink : null;
      if (ovBlink && ovBlink.mode === 'off') return null;
      if (ovBlink && ovBlink.userEdited) {
        // 逐帧清单存在时该槽位即最终结果，null 表示该帧明确无眼框，不回落复活
        if (Array.isArray(ovBlink.eyeFixedList)) {
          const b = ovBlink.eyeFixedList[idx] || null;
          return b ? { boxes: b, canvas: true } : null;
        }
        if (Array.isArray(ovBlink.eyeFixed)) return { boxes: ovBlink.eyeFixed, canvas: true };
      } else if (ovBlink) {
        if (Array.isArray(ovBlink.eyeFixedList)) {
          const b = ovBlink.eyeFixedList[idx] || null;
          return b ? { boxes: b, canvas: false } : null;
        }
        if (Array.isArray(ovBlink.eyeFixed)) return { boxes: ovBlink.eyeFixed, canvas: false };
      }
      const fk = (act.blink && Array.isArray(act.blink.frameKeys)) ? act.blink.frameKeys[idx] : act.id;
      const table = (charSpec.builtin && charSpec.id === 'dazhuang' && fk && EYE_FIXED_BY_SKIN[fk])
        ? EYE_FIXED_BY_SKIN[fk][variantId] : null;
      const ref = b => (b ? { boxes: b, canvas: false } : null);
      if (!legacySharedApplies(act)) return ref(table || (fk ? EYE_FIXED[fk] : null) || null);
      if (table && !isLegacySharedEdit(act)) return ref(table);
      if (!act.blink || act.blink.mode === 'off') return null;
      if (Array.isArray(act.blink.eyeFixedList) && act.blink.eyeFixedList[idx]) return ref(act.blink.eyeFixedList[idx]);
      return ref(act.blink.eyeFixed || null);
    };
    const mapEyeBoxes = (src, info) => {
      if (!info) return null;
      return info.canvas ? info.boxes : normBoxes(src, info.boxes);
    };
    this._effBlinkCfg = effBlinkCfg;
    // 头部判定眼框：与眨眼同源，但不受 blink.mode='off' 影响
    // （拎起/翻滚/听歌/扔袜子不眨眼，眼位标定仍可定位头部）
    const headEyeBoxes = (act, idx) => {
      const ov = variantOv(act);
      const ovBlink = ov && ov.blink && typeof ov.blink === 'object' ? ov.blink : null;
      if (ovBlink) {
        const canvas = !!ovBlink.userEdited;
        if (Array.isArray(ovBlink.eyeFixedList) && ovBlink.eyeFixedList[idx]) return { boxes: ovBlink.eyeFixedList[idx], canvas };
        if (Array.isArray(ovBlink.eyeFixed)) return { boxes: ovBlink.eyeFixed, canvas };
      }
      const fk = (act.blink && Array.isArray(act.blink.frameKeys)) ? act.blink.frameKeys[idx] : act.id;
      const table = (charSpec.builtin && charSpec.id === 'dazhuang' && fk && EYE_FIXED_BY_SKIN[fk])
        ? EYE_FIXED_BY_SKIN[fk][variantId] : null;
      const ref = b => (b ? { boxes: b, canvas: false } : null);
      if (table && (!isLegacySharedEdit(act) || !legacySharedApplies(act))) return ref(table);
      if (act.blink) {
        if (Array.isArray(act.blink.eyeFixedList) && act.blink.eyeFixedList[idx]) return ref(act.blink.eyeFixedList[idx]);
        if (Array.isArray(act.blink.eyeFixed)) return ref(act.blink.eyeFixed);
      }
      return ref((fk ? EYE_FIXED[fk] : null) || table || null);
    };
    this.eyeBoxes = new Map();
    for (const item of validActions) {
      const { act, frameEntries } = item;
      frameEntries.forEach((fe, idx) => {
        const boxes = mapEyeBoxes(fe && fe.source, headEyeBoxes(act, idx));
        if (Array.isArray(boxes) && boxes.length) this.eyeBoxes.set(`${act.id}#${idx}`, boxes);
      });
    }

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
          const fixed = mapEyeBoxes(src, effEyeBoxes(act, idx));
          if (coarse) eyeCoarseMap[key] = coarse;
          if (fixed) eyeFixedMap[key] = fixed;
        }
      }
    }
    const autoClosedRaw = autoBlinkSprites.size
      ? buildClosedMap(autoBlinkSprites, eyeCoarseMap, eyeFixedMap)
      : new Map();
    const autoClosedGroupsRaw = autoBlinkSprites.size
      ? buildClosedGroupsMap(autoBlinkSprites, eyeFixedMap)
      : new Map();

    // 眼位中心（已做 letterbox 变换的原帧坐标）供 peekMetrics 使用
    this.eyeCenterNorm = new Map();
    for (const item of validActions) {
      const { act, frameEntries } = item;
      const src0 = frameEntries[0] && frameEntries[0].source;
      const eff0 = effEyeBoxes(act, 0);
      const boxes = eff0 ? mapEyeBoxes(src0, eff0)
        : normBoxes(src0, act.blink && (act.blink.eyeCoarse || (act.blink.eyeCoarseList || [])[0]));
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
    this.CW = CW;
    this.CH = CH;
    this.anchorX = anchorX;
    this.anchorY = anchorY;
    this.headTopY = headTopY;
    this.feetY = feetY;
    this._origCanvas = null;
    this._dragPadDeferred = false;
    this._dragPadSeq = (this._dragPadSeq || 0) + 1;
    // 与 _mapHip 保持同一钳制区间 [0.05, 0.98]，避免脚底锚点低于画布 90% 时被强行抬高几像素
    this.hip = clamp(anchorY / CH, 0.05, 0.98);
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
        const hasFrameOv = !!(frameOv && (Number.isFinite(frameOv.ax) || Number.isFinite(frameOv.ay)
          || Number.isFinite(frameOv.s) || Number.isFinite(Number(frameOv.rot))
          || 'flipX' in frameOv || 'flipY' in frameOv));
        // 与角色助手 effectiveFrameParams 保持一致：局部变体覆盖叠加在内置按皮肤基线之上，不丢未改字段
        const skinPose = hasFrameOv
          ? (sfi === 0 && tablePose ? { ...tablePose, ...frameOv } : frameOv)
          : (sfi === 0 ? tablePose : null);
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
        // 768×768 规范化代理图（proxySize===768 / noLegacyRef===true）以及用户显式调整过的体型 s
        // 严格按设定值渲染，与角色助手预览 1:1 一致；仅对未规范化且未经用户编辑的异常巨图做防爆兜底
        const isProxy = !!(fe.noLegacyRef || fe.proxySize === 768);
        const hasExplicitScale = !!(act.userEdited || (ovPose && ovPose.userEdited)
          || (frameOv && Number.isFinite(frameOv.s)));
        const rot = (skinPose && Number.isFinite(Number(skinPose.rot))) ? Number(skinPose.rot) : (fe.rot || 0);
        const flipX = skinPose && 'flipX' in skinPose ? !!skinPose.flipX : !!fe.flipX;
        const flipY = skinPose && 'flipY' in skinPose ? !!skinPose.flipY : !!fe.flipY;
        const lay = computeFrameLayout({
          iw, ih, CW, CH, anchorX, anchorY, headTopY, feetY,
          s, ax, ay, rot, flipX, flipY, isProxy, hasExplicitScale
        });
        rawCW = Math.max(rawCW, Math.min(lay.effW, CW * 1.15));
        rawCH = Math.max(rawCH, Math.min(lay.effH, CH * 1.15));
        return {
          idx, fe, iw, ih,
          s: lay.s, effS: lay.effS, effW: lay.effW, effH: lay.effH,
          dw: lay.dw, dh: lay.dh, dx: lay.dx, dy: lay.dy,
          ax: lay.ax, ay: lay.ay, rot: lay.rot, flipX: lay.flipX, flipY: lay.flipY,
          isProxy: lay.isProxy, isHiRes: lay.isHiRes
        };
      });
      return { act, resolvedFrames, closedImg };
    });
    if (charSpec.id === 'dazhuang') {
      // 原生角色效应归一化坐标统一对齐到标准竖姿基准画布（472×525），
      // 防止任意动作替换为 2K/4K 高清图或被侧卧宽图（640）拉大全局基准、把听歌音符/打字气泡推离角色
      rawCW = 472;
      rawCH = 525;
    }
    // 所有角色（含原生大壮替换宽图/高图，以及自定义角色）：若任意动作缩放/旋转后超出画布，自动安全补边防止左右/上下裁切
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
    const MAX_EXTRA_PAD = Math.max(640, Math.max(CW, CH));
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

    if (Number.isFinite(opts.targetHip)) {
      this.hip = this._mapHip(opts.targetHip);
    }
    // 先完成帧编译，再基于默认动作的实际非透明有效高度计算绝对大小标尺（见帧编译后段）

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
        const { idx, fe, iw, ih, s, effS, effW, effH, dx, dy, ax, ay, rot, flipX, flipY } = rf;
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
          const closedRf = (cw > 0 && ch > 0 && iw > 0 && ih > 0 && (Math.abs(cw - iw) > 2 || Math.abs(ch - ih) > 2))
            ? {
                ...rf,
                iw: cw,
                ih: ch,
                s: Math.max(0.01, rf.s * Math.min(iw / cw, ih / ch)),
                ax: clamp(rf.ax * (cw / iw), 0, cw),
                ay: clamp(rf.ay * (ch / ih), 0, ch)
              }
            : rf;
          closedCanvas = makeCanvas(CW, CH);
          const ccx = closedCanvas.getContext('2d');
          ccx.imageSmoothingEnabled = true;
          ccx.imageSmoothingQuality = 'high';
          drawTransformed(ccx, closedImg, cw, ch, closedRf);
        } else if (autoClosedRaw.has(`${act.id}#${idx}`) || (idx === 0 && autoClosedRaw.has(act.id))) {
          const rc = autoClosedRaw.get(`${act.id}#${idx}`) || autoClosedRaw.get(act.id);
          closedCanvas = makeCanvas(CW, CH);
          const ccx = closedCanvas.getContext('2d');
          ccx.imageSmoothingEnabled = true;
          ccx.imageSmoothingQuality = 'high';
          drawTransformed(ccx, rc, iw, ih, rf);
        }

        let closedGroups = null;
        const rawGroups = autoClosedGroupsRaw.get(`${act.id}#${idx}`) || (idx === 0 ? autoClosedGroupsRaw.get(act.id) : null);
        if (Array.isArray(rawGroups) && rawGroups.length >= 2 && !(idx === 0 && closedImg)) {
          closedGroups = rawGroups.map(g => {
            const gc = makeCanvas(CW, CH);
            const gcx = gc.getContext('2d');
            gcx.imageSmoothingEnabled = true;
            gcx.imageSmoothingQuality = 'high';
            drawTransformed(gcx, g.canvas, iw, ih, rf);
            return { group: g.group, canvas: gc };
          });
        }

        const tr = { dx, dy, s, effS, rawOffX, rawOffY, rawCW, rawCH, CW, CH, headTopY, feetY, anchorX, anchorY, iw, ih, ax, ay, rot, flipX, flipY, norm: (fe.source && fe.source._norm) || null };
        compiledFrames.push({
          idx,
          sourceFrameIdx: Number.isInteger(fe.sourceFrameIdx) ? fe.sourceFrameIdx : idx,
          canvas: c,
          closedCanvas,
          closedGroups,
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

    // 绝对大小标尺（10 = 40px Win10 任务栏高度）：清单声明了冻结参考高度
    // canvas.effectiveH 时以它为准；未声明的旧角色才实测默认动作当前非透明
    // 包围盒。实测值含默认动作当前显示尺寸 s，调 s 时标尺同步涨缩会把桌宠
    // 大小变化抵消掉（默认待机调尺寸桌宠不变），故新角色/角色助手保存时盖章冻结。
    const declaredEffH = Number(charSpec.canvas && charSpec.canvas.effectiveH);
    const hasDeclaredEff = Number.isFinite(declaredEffH) && declaredEffH > 0;
    const defActId = this.defaultActionId();
    const defCanvas = hasDeclaredEff ? null
      : (this.sprites.get(defActId) || this.sprites.values().next().value || null);
    let measuredH = 0, measuredW = 0;
    if (defCanvas && defCanvas.width > 0 && defCanvas.height > 0) {
      try {
        const dctx = defCanvas.getContext('2d', { willReadFrequently: true });
        const dimg = dctx.getImageData(0, 0, defCanvas.width, defCanvas.height).data;
        let minX = defCanvas.width, minY = defCanvas.height, maxX = -1, maxY = -1;
        for (let y = 0; y < defCanvas.height; y++) {
          const row = y * defCanvas.width * 4;
          for (let x = 0; x < defCanvas.width; x++) {
            if (dimg[row + x * 4 + 3] >= 16) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }
        if (maxY >= minY && maxX >= minX) {
          measuredH = maxY - minY + 1;
          measuredW = maxX - minX + 1;
        }
      } catch (_) {}
    }
    const fbMetrics = resolveCharEffectiveMetrics(charSpec);
    this.defaultEffectiveH = measuredH > 0 ? measuredH : fbMetrics.effH;
    this.defaultEffectiveW = measuredW > 0 ? measuredW : fbMetrics.effW;
    const effBounds = effectiveScaleBoundsForMetrics({ effH: this.defaultEffectiveH, effW: this.defaultEffectiveW });
    this.minScale = effBounds.minSc;
    this.maxScale = Math.max(
      this.minScale,
      Math.min(this._androidMaxScale || SCALE_MAX, effBounds.maxSc)
    );
    const desiredScale = Number.isFinite(Number(opts.targetSize))
      ? sizeToScale(Number(opts.targetSize), { effH: this.defaultEffectiveH, effW: this.defaultEffectiveW })
      : (Number.isFinite(opts.targetScale) ? opts.targetScale : this.scale);
    this.scale = clamp(desiredScale, this.minScale, Math.min(SCALE_MAX, this.maxScale));

    this._buildSig();
    this.legBoxCache.clear();
    this.legSwingCache.clear();
    this._clearCache(this.microCache);
    this.hitMaskCache.clear();
    this._stageMaskKey = '';
    this._lastMaskObj = null;
    this.resize(false, !!opts.deferResize);
    this._dirty = true;
    const firstLoopAct = () => {
      const enabled = (this.loopOrder || []).filter(k => this.hasAction(k) && !this.isInteractionBound(k));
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
          const targetSc = job.opts && Number.isFinite(job.opts.targetScale) ? job.opts.targetScale : this.scale;
          const sameScale = Math.abs(targetSc - this.scale) <= 1e-4;
          const useBlend = !(job.opts && job.opts.noBlend);
          const snapshot = (useBlend && sameDims && sameScale && !(job.opts && job.opts.deferResize))
            ? this._snapshotPet() : null;
          await this.load(job.charSpec, job.variantId, { ...job.opts, keepStyle: true });
          if (snapshot && !this._pendingReload) {
            this.blend = { snap: snapshot, t0: nowSec(), dur: 0.3 };
          } else {
            this.blend = null;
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
    // 头部互动槽位未配：不切动作（pet 借 hover），绝不回退默认/第一个表情
    if (slot === 'poke' || slot === 'pet' || slot === 'press'
      || slot === 'angry' || slot === 'cry') {
      return resolveInteractSlot(b, id => this.hasAction(id), slot);
    }
    return null;
  }

  // 交互专属动作：绑定到抓起/抛飞/落地槽位的动作只能由交互触发，
  // 自动轮换（dwell 到期）不得抽中——否则没人碰它也会自己播落地/挣扎动画。
  // 投掷（remindThrow，如扔袜子）不排除：轮换选中时 updateThrowMirror
  // 会走完整投掷流程（姿势+飞袜发射），与手动预览一致。
  // 按绑定槽位判定而非 category：自定义角色把这类动作误标 idle/oneshot、
  // 或用户在动作页勾选了它们参与循环时，同样排除；手动预览与交互触发不受影响。
  isInteractionBound(key) {
    if (!key) return false;
    return ['drag', 'throwFly', 'throwLand']
      .some(slot => this.resolveBinding(slot) === key);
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
    return projectNormPoint({
      ...tr,
      CW: this.CW,
      CH: this.CH,
      headTopY: this.headTopY,
      feetY: this.feetY,
    }, nx, ny);
  }

  // 特效显示缩放系数：严格跟随角色在屏幕上的实际显示高度，与素材原始分辨率解耦
  effectScale() {
    return computeEffectMetrics({
      CW: this.CW,
      CH: this.CH,
      headTopY: this.headTopY,
      feetY: this.feetY,
    }, this.petH, this.dpr || 1).baseScale;
  }

  _fxCfg(fxId, actId = this.act) {
    const meta = this.getActionMeta(actId);
    const actEffects = meta && meta.effects;
    if (actEffects && actEffects[fxId]) {
      return resolveFxConfig(actEffects, fxId);
    }
    const charEffects = this.charSpec && this.charSpec.effects;
    return resolveFxConfig(charEffects, fxId);
  }

  _mapNormBox(key, [x0, y0, x1, y1]) {
    const [nx0, ny0] = this._mapNormPt(key, x0, y0);
    const [nx1, ny1] = this._mapNormPt(key, x1, y1);
    return [nx0, ny0, nx1, ny1];
  }

  // 自定义微动框按当前帧原图 (iw x ih) 归一化保存，直接用该帧 tr.iw / tr.ih 映射回主画布
  _mapImageNormBox(key, frameIdx, [x0, y0, x1, y1], unclamped = false) {
    const frames = this.actionFrames.get(key);
    const tr = (frames && frames[frameIdx] && frames[frameIdx].transform) || this.poseTransform.get(key);
    const cw = Math.max(1, Number(this.CW) || 1);
    const ch = Math.max(1, Number(this.CH) || 1);
    const lo = unclamped ? -5 : 0;
    const hi = unclamped ? 5 : 1;
    const bx0 = Number.isFinite(Number(x0)) ? clamp(Number(x0), lo, hi) : 0;
    const by0 = Number.isFinite(Number(y0)) ? clamp(Number(y0), lo, hi) : 0;
    const bx1 = Number.isFinite(Number(x1)) ? clamp(Number(x1), lo, hi) : 1;
    const by1 = Number.isFinite(Number(y1)) ? clamp(Number(y1), lo, hi) : 1;
    if (!tr || !Number.isFinite(tr.iw) || tr.iw <= 0 || !Number.isFinite(tr.ih) || tr.ih <= 0
      || !Number.isFinite(tr.s) || tr.s <= 0) {
      return [Math.min(bx0, bx1), Math.min(by0, by1), Math.max(bx0, bx1), Math.max(by0, by1)];
    }
    const ax = Number.isFinite(tr.ax) ? tr.ax : tr.iw * 0.5;
    const ay = Number.isFinite(tr.ay) ? tr.ay : tr.ih * 0.85;
    const rad = (Number(tr.rot) || 0) * Math.PI / 180;
    const cosA = Math.cos(rad), sinA = Math.sin(rad);
    const pts = [[bx0,by0],[bx1,by0],[bx0,by1],[bx1,by1]].map(([nx,ny]) => {
      const px = (nx * tr.iw - ax) * (tr.flipX ? -1 : 1);
      const py = (ny * tr.ih - ay) * (tr.flipY ? -1 : 1);
      const rx = px * cosA - py * sinA, ry = px * sinA + py * cosA;
      return [(this.anchorX + rx * tr.s) / cw, (this.anchorY + ry * tr.s) / ch];
    });
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    return [
      clamp(Math.min(...xs), lo, hi),
      clamp(Math.min(...ys), lo, hi),
      clamp(Math.max(...xs), lo, hi),
      clamp(Math.max(...ys), lo, hi)
    ];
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

  getEffectiveMetrics() {
    return {
      effH: Math.max(1, this.defaultEffectiveH || 480),
      effW: Math.max(1, this.defaultEffectiveW || this.CW || POSE_CANVAS.W)
    };
  }

  getDisplaySize() {
    return scaleToSize(this.scale, this.getEffectiveMetrics());
  }

  setSize(size, opts = {}) {
    const sc = sizeToScale(size, this.getEffectiveMetrics());
    this.setScale(sc, opts);
    return this.scale;
  }

  setScale(scale, opts = {}) {
    const minSc = Math.max(SCALE_MIN, this.minScale || SCALE_MIN);
    const maxSc = Math.max(minSc, Math.min(SCALE_MAX, this.maxScale || SCALE_MAX));
    this.scale = clamp(scale, minSc, maxSc);
    this.resize(!!(opts && opts.preserveFx), !!(opts && opts.deferCanvas));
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
    const base = clamp(rawHip, 0.05, 0.98);
    const oc = this._origCanvas;
    if (!oc || (!oc.padT && !oc.padB)) return base;
    return clamp((base * oc.H + oc.padT) / Math.max(1, this.CH), 0.05, 0.98);
  }

  setHip(hip, opts = {}) {
    const next = this._mapHip(hip);
    if (Math.abs(next - this.hip) <= 1e-5) return false;
    this.hip = next;
    this.legBoxCache.clear();
    this.resize(true, !!(opts && opts.deferCanvas));
    this._dirty = true;
    return true;
  }

  resize(preserveFx = false, deferCanvas = false) {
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
    this.W = W;
    this.petH = petH;
    this.headroom = headroom;
    this.H = petH + headroom;
    const sp = this.alwaysSpinPad ? this._computeSpinPad() : { padLc: 0, padRc: 0, padTc: 0, padBc: 0 };
    this.spinPadLc = sp.padLc;
    this.spinPadRc = sp.padRc;
    this.spinPadTc = sp.padTc;
    this.spinPadBc = sp.padBc;
    this.spinPadL = Math.round(sp.padLc * dpr);
    this.spinPadR = Math.round(sp.padRc * dpr);
    this.spinPadT = Math.round(sp.padTc * dpr);
    this.spinPadB = Math.round(sp.padBc * dpr);
    const totalW = W + this.spinPadL + this.spinPadR;
    const totalH = this.H + this.spinPadT + this.spinPadB;
    const totalWc = Wc + sp.padLc + sp.padRc;
    const totalHc = this.Hc + sp.padTc + sp.padBc;
    if (deferCanvas || this._reloadResizeDeferred) {
      this._reloadResizeDeferred = true;
      // 角色切换等待原生窗口同步改尺寸/位置后再提交画布，杜绝旧窗口尺寸下瞬间放大/缩小/移位闪动；
      // 同步隐藏 canvas 可见性，防止 WebView2 合成器在 SetWindowPos 前保留旧帧造成左上/右下瞬移
      if (this.canvas && this.canvas.style) {
        this.canvas.style.visibility = 'hidden';
      }
      if (this.ctx && this.canvas && this.canvas.width > 0 && this.canvas.height > 0) {
        this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      }
    } else {
      this.canvas.width = Math.max(1, totalW);
      this.canvas.height = Math.max(1, totalH);
      this.canvas.style.width = (totalWc * cssK).toFixed(2) + 'px';
      this.canvas.style.height = (totalHc * cssK).toFixed(2) + 'px';
    }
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
    if (this.dragging && !this.alwaysSpinPad) {
      if (this._onDragSpinPadSync) this._onDragSpinPadSync();
      else this.setDragSpinPad(true);
    }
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
    // ov 抓点是角色助手编辑画布坐标；act/内置表抓点是 ref 坐标，投影前须 norm 变换（同眼框口径）
    if (ov && 'grabPoint' in ov) return ov.grabPoint ? { ...ov.grabPoint, canvas: true } : null;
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
    return dragAct.grabPoint || null;
  }

  _clampedDragMetrics() {
    const dragId = this.resolveBinding('drag');
    const dragAct = dragId && this.charSpec && this.charSpec.actionMap.get(dragId);
    const tr = dragId ? this.poseTransform.get(dragId) : null;
    const grab = this.dragGrabPoint(dragAct);
    const Wc = Math.max(1, this.Wc || 1);
    const petHc = Math.max(1, this.petHc || 1);
    // 抓点是原图坐标，必须与绘制同口径绕锚点应用 rot/flip 投影；
    // 只用 dx + grab.x·s 会停在未旋转位置，旋转后与画布抓点脱节。
    const grabXY = (grab && tr && !grab.canvas && tr.norm)
      ? normPt({ _norm: tr.norm }, grab.x, grab.y) : (grab ? [grab.x, grab.y] : null);
    const grabPt = (grab && tr && Number.isFinite(grab.x) && Number.isFinite(grab.y)
      && Number.isFinite(tr.dx) && Number.isFinite(tr.dy) && Number.isFinite(tr.s))
      ? projectFramePoint(tr, grabXY[0], grabXY[1])
      : null;
    const rawGx = grabPt ? (grabPt[0] / Math.max(1, this.CW)) * Wc : Wc * 0.5;
    const rawGy = grabPt ? (grabPt[1] / Math.max(1, this.CH)) * petHc : petHc * 0.25;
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
  _computeSpinPad() {
    let padLc = 0, padRc = 0, padTc = 0, padBc = 0;
    if (this.Wc > 0 && this.petHc > 0) {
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
    return { padLc, padRc, padTc, padBc };
  }

  setDragSpinPad(on, opts = {}) {
    const effectiveOn = !!(on || this.alwaysSpinPad);
    const { padLc, padRc, padTc, padBc } = effectiveOn
      ? this._computeSpinPad()
      : { padLc: 0, padRc: 0, padTc: 0, padBc: 0 };
    const changed = padLc !== this.spinPadLc || padRc !== this.spinPadRc
      || padTc !== this.spinPadTc || padBc !== this.spinPadBc;
    if (!changed) return { padLc, padRc, padTc, padBc, changed: false, seq: this._dragPadSeq || 0 };
    const seq = (this._dragPadSeq = (this._dragPadSeq || 0) + 1);
    const prevSnap = (!opts.deferShift && this._stageRendered) ? this._snapshotPet() : null;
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
    if (!opts.deferShift) {
      this._dragPadDeferred = false;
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
    } else {
      this._dragPadDeferred = true;
      // 同步清掉旧姿态像素：SetWindowPos 移动/缩放窗口与 WebView 重绘之间不再把旧图带偏到左上角或右下角裁切
      if (this.ctx && this.canvas && this.canvas.width > 0 && this.canvas.height > 0) {
        this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      }
      this._stageRendered = false;
    }
    this._dirty = true;
    return { padLc, padRc, padTc, padBc, changed: true, seq };
  }

  commitDragSpinPadCanvas(nowSec = performance.now() / 1000, expectedSeq = null) {
    if (expectedSeq != null && expectedSeq !== this._dragPadSeq) return;
    this._dragPadDeferred = false;
    const dpr = this.dpr || 1;
    const webDpr = this._webDpr || dpr;
    const cssK = dpr / webDpr;
    const totalW = this.W + this.spinPadL + this.spinPadR;
    const totalH = this.H + this.spinPadT + this.spinPadB;
    const totalWc = this.Wc + this.spinPadLc + this.spinPadRc;
    const totalHc = this.Hc + this.spinPadTc + this.spinPadBc;
    if (this.canvas.width !== Math.max(1, totalW)) this.canvas.width = Math.max(1, totalW);
    if (this.canvas.height !== Math.max(1, totalH)) this.canvas.height = Math.max(1, totalH);
    this.canvas.style.width = (totalWc * cssK).toFixed(2) + 'px';
    this.canvas.style.height = (totalHc * cssK).toFixed(2) + 'px';
    this.ctx.imageSmoothingQuality = 'high';
    this._dirty = true;
    // canvas.width/height 赋值会同步清空位图：立即重绘一帧，消除扩窗落定瞬间的 1 帧透明闪烁
    this.render(nowSec);
  }

  commitReloadCanvas(nowSec = performance.now() / 1000) {
    if (!this._reloadResizeDeferred) return;
    this._reloadResizeDeferred = false;
    const dpr = this.dpr || 1;
    const webDpr = this._webDpr || dpr;
    const cssK = dpr / webDpr;
    const totalW = this.W + this.spinPadL + this.spinPadR;
    const totalH = this.H + this.spinPadT + this.spinPadB;
    const totalWc = this.Wc + this.spinPadLc + this.spinPadRc;
    const totalHc = this.Hc + this.spinPadTc + this.spinPadBc;
    if (this.canvas.width !== Math.max(1, totalW)) this.canvas.width = Math.max(1, totalW);
    if (this.canvas.height !== Math.max(1, totalH)) this.canvas.height = Math.max(1, totalH);
    this.canvas.style.width = (totalWc * cssK).toFixed(2) + 'px';
    this.canvas.style.height = (totalHc * cssK).toFixed(2) + 'px';
    this.ctx.imageSmoothingQuality = 'high';
    this._dirty = true;
    this.render(nowSec);
    if (this.canvas && this.canvas.style) {
      this.canvas.style.visibility = '';
    }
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
      anchorX: padL + (this.anchorX / Math.max(1, this.CW)) * this.Wc,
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

  getEffectiveProjectile(act) {
    if (!act) return null;
    const ov = act.skinOverrides && act.skinOverrides[this.variantId];
    if (ov && Object.prototype.hasOwnProperty.call(ov, 'projectile')) {
      return ov.projectile || null;
    }
    return act.projectile || null;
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
    const durOv = this.actionDurOverrides && Number(this.actionDurOverrides[this.act]);
    const durKey = (Number.isFinite(durOv) && durOv > 0) ? durOv.toFixed(3) : '';
    const gSpeed = (Number.isFinite(this.globalFrameSpeed) && this.globalFrameSpeed > 0) ? this.globalFrameSpeed : 1.0;
    const cacheKey = `${this.act}|${mode}|${frames.length}|${durKey}|${gSpeed.toFixed(3)}`;
    let cached = this._frameSeqCache.get(cacheKey);
    if (!cached || cached.frames !== frames) {
      const seq = frames.map((_, i) => i);
      if (mode === 'pingpong' && frames.length >= 2) {
        for (let i = frames.length - 2; i >= 1; i--) seq.push(i);
      }
      const durs = seq.map(i => Math.max(0.02, (durKey ? durOv : (frames[i].dur || (meta && meta.frameDur) || 0.24)) / gSpeed));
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
    if (!frame || (!frame.closedCanvas && !(frame.closedGroups && frame.closedGroups.length >= 2))) return false;
    if (frame.closedGroups && frame.closedGroups.length >= 2) {
      this.lastBlinkFire = now;
      const bCfg = (this.getActionMeta(this.act) && this.getActionMeta(this.act).blink) || null;
      for (let i = 0; i < frame.closedGroups.length; i++) {
        const g = frame.closedGroups[i];
        const gt = resolveBlinkGroupTiming(bCfg, g.group, BLINK_GAP, BLINK_DUR);
        const st = this.blinkGroupStates.get(g.group) || { blinkT0: 0, blinkDur: gt.dur[0], nextBlink: now + rand(gt.gap[0], gt.gap[1]) };
        st.blinkDur = Math.max(dur, gt.dur[0]);
        st.blinkT0 = now + i * 0.06;
        st.nextBlink = st.blinkT0 + rand(gt.gap[0], gt.gap[1]);
        this.blinkGroupStates.set(g.group, st);
      }
      this._dirty = true;
      return true;
    }
    this.lastBlinkFire = now;
    this.blinkDur = Math.max(dur, BLINK_DUR[0]);
    this.nextBlink = now + rand(BLINK_GAP[0], BLINK_GAP[1]);
    if (this.blend) this.pendingBlink = true;
    else this.blinkT0 = now;
    this._dirty = true;
    return true;
  }

  // 停留区间唯一口径：单动作覆盖 > 全局切换间隔 > 动作自带 dwell。
  // 启动恢复动作、切换角色/皮肤后手动设 dwellUntil 的地方也必须走这里，
  // 不能直接读 meta.dwell，否则首个动作不跟随全局/覆盖设置。
  dwellRangeFor(key) {
    const meta = this.getActionMeta(key);
    const dwellOv = this.actionDwellOverrides && this.actionDwellOverrides[key];
    const hasDwellOv = Array.isArray(dwellOv) && dwellOv.length >= 2
      && Number.isFinite(dwellOv[0]) && Number.isFinite(dwellOv[1]) && dwellOv[0] > 0;
    const hasGlobalSwitch = Number.isFinite(this.globalSwitchMin) && Number.isFinite(this.globalSwitchMax) && this.globalSwitchMin > 0;
    const range = hasDwellOv
      ? dwellOv
      : (hasGlobalSwitch ? [this.globalSwitchMin, Math.max(this.globalSwitchMin, this.globalSwitchMax)] : ((meta && meta.dwell) || DWELL));
    return { range, hasDwellOv, hasGlobalSwitch };
  }

  setAction(key, now = nowSec(), opts = {}) {
    if (!this.hasAction(key)) return false;
    const meta = this.getActionMeta(key);
    const { range: dwellRange, hasDwellOv, hasGlobalSwitch } = this.dwellRangeFor(key);
    const isOne = meta && meta.category === 'oneshot';
    const dflt = (hasDwellOv || hasGlobalSwitch)
      ? Math.max(1.0, rand(dwellRange[0], Math.max(dwellRange[0], dwellRange[1])))
      : Math.max(3.5, rand(dwellRange[0], dwellRange[1]) * (isOne ? 0.4 : 1));
    let dwell = opts.dwell !== undefined ? opts.dwell : dflt;
    // 投掷动作停留保底：至少播完一整轮并留出飞袜过场，否则短 dwell
    // （如切回时给的 2.5s）会在抛掷帧/飞行途中被自动切换打断，表现为扔不出袜子。
    // 1e9 量级的事件锁定 dwell 不受影响。
    if (meta && this.getEffectiveProjectile(meta) && dwell < 3600) {
      const fr = this.actionFrames.get(key) || [];
      const durOv = this.actionDurOverrides && Number(this.actionDurOverrides[key]);
      const cycle = fr.reduce((a, f) => a + Math.max(0.05, (Number.isFinite(durOv) && durOv > 0) ? durOv : (f.dur || meta.frameDur || 0.45)), 0);
      // 对齐到整轮边界+飞行余量：末轮不播半截就被切走（慢投掷余量随 flyDur 放大）
      const proj = this.getEffectiveProjectile(meta);
      const fd = Number(proj && proj.flyDur);
      const margin = Math.max(0.7, (Number.isFinite(fd) && fd > 0 ? fd : 0.5) + 0.2);
      dwell = Math.max(cycle, Math.ceil(Math.max(0.1, dwell - margin) / cycle) * cycle) + margin;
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
    const nonTrig = avail.filter(k => {
      const m = this.getActionMeta(k);
      return !m || m.category !== 'trigger';
    });
    const enabled = this.loopOrder.filter(k => this.hasAction(k) && !this.isInteractionBound(k));
    // 兜底池（未勾选任何轮换时）不得抽中超时投掷动作：它只能由提醒触发，
    // 或用户显式勾选进 loopOrder（enabled 池）后参与轮换
    const fallback = list => list.filter(k => !this.isInteractionBound(k)
      && this.resolveBinding('remindThrow') !== k);
    const poolAll = enabled.length ? enabled
      : (fallback(nonTrig).length ? fallback(nonTrig) : fallback(avail));
    if (!poolAll.length) return this.act;
    // 多只去重：避开其他大壮当前动作（池子不够时 avoidPool 原样返回，允许重复）
    const pool = avoidPool(poolAll, this.avoidActions);
    if (pool.length === 1 && pool[0] !== this.act) return pool[0];
    if (poolAll.length === 1) return poolAll[0];
    if (this.seqMode) {
      const i = pool.indexOf(this.act);
      return pool[(i + 1) % pool.length];
    }
    const wMap = this.actionWeightOverrides || {};
    const hasCustomWeight = pool.some(k => {
      const w = Number(wMap[k]);
      return Number.isFinite(w) && w > 0 && Math.abs(w - 1) > 1e-6;
    });
    if (hasCustomWeight) {
      const recent = this.history.slice(-Math.min(3, pool.length - 1));
      let cands = pool.filter(k => k !== this.act && !recent.includes(k));
      if (!cands.length) cands = pool.filter(k => k !== this.act);
      if (!cands.length) cands = pool;
      const weights = cands.map(k => {
        const w = Number(wMap[k]);
        return (Number.isFinite(w) && w > 0) ? w : 1;
      });
      const sum = weights.reduce((a, b) => a + b, 0);
      let r = Math.random() * sum;
      for (let i = 0; i < cands.length; i++) {
        r -= weights[i];
        if (r <= 0) return cands[i];
      }
      return cands[cands.length - 1];
    }
    // 随机模式公平轮播（洗牌袋）：勾选的动作每轮各播一次再重新洗牌，
    // 保证覆盖。旧逻辑按 poseDiff 取最小+小噪声，姿势差异大的动作
    // （被拎起/飞出/翻滚/举牌/扔袜子等）几乎永远落选，oneshot 也被
    // 18% 总概率稀释，勾选了也极少自动播放。
    // 当前动作若是手动预览/打字返回等路径进入的，它在本轮还没被自动播到，
    // 不能从袋里删掉破坏覆盖保证；只是本次不选它（避免立刻重复）
    this.shuffleBag = this.shuffleBag.filter(k => pool.includes(k));
    if (!this.shuffleBag.some(k => k !== this.act)) {
      const keepCurrent = this.shuffleBag.includes(this.act);
      this.shuffleBag = pool.filter(k => k !== this.act);
      for (let i = this.shuffleBag.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [this.shuffleBag[i], this.shuffleBag[j]] = [this.shuffleBag[j], this.shuffleBag[i]];
      }
      if (keepCurrent) this.shuffleBag.push(this.act);
    }
    // 袋内优先避开最近播过的（不破坏覆盖：只是本轮内先后次序）
    const recent = this.history.slice(-Math.min(3, pool.length - 1));
    let idx = this.shuffleBag.findIndex(k => k !== this.act && !recent.includes(k));
    if (idx < 0) idx = this.shuffleBag.findIndex(k => k !== this.act);
    if (idx < 0) idx = 0;
    return this.shuffleBag.splice(idx, 1)[0];
  }

  setLoop(loop, order, seqMode, playbackOverrides) {
    const prev = new Set(this.loopOrder);
    this.loopOrder = loop.slice();
    this.actionOrder = order.slice();
    this.seqMode = !!seqMode;
    if (playbackOverrides && typeof playbackOverrides === 'object') {
      if (playbackOverrides.dwell && typeof playbackOverrides.dwell === 'object') {
        this.actionDwellOverrides = { ...playbackOverrides.dwell };
      }
      if (playbackOverrides.dur && typeof playbackOverrides.dur === 'object') {
        this.actionDurOverrides = { ...playbackOverrides.dur };
        if (this._frameSeqCache) this._frameSeqCache.clear();
      }
      if (playbackOverrides.weight && typeof playbackOverrides.weight === 'object') {
        this.actionWeightOverrides = { ...playbackOverrides.weight };
      }
      if (Number.isFinite(Number(playbackOverrides.switchMin)) && Number(playbackOverrides.switchMin) > 0) {
        this.globalSwitchMin = Number(playbackOverrides.switchMin);
      } else if (playbackOverrides.switchMin === null) {
        this.globalSwitchMin = null;
      }
      if (Number.isFinite(Number(playbackOverrides.switchMax)) && Number(playbackOverrides.switchMax) > 0) {
        this.globalSwitchMax = Number(playbackOverrides.switchMax);
      } else if (playbackOverrides.switchMax === null) {
        this.globalSwitchMax = null;
      }
      if (Number.isFinite(Number(playbackOverrides.frameSpeed)) && Number(playbackOverrides.frameSpeed) > 0) {
        const nextSpeed = Number(playbackOverrides.frameSpeed);
        if (nextSpeed !== this.globalFrameSpeed) {
          this.globalFrameSpeed = nextSpeed;
          if (this._frameSeqCache) this._frameSeqCache.clear();
        }
      }
      if (Array.isArray(playbackOverrides.signPhrases)) {
        this.signPhrases = playbackOverrides.signPhrases.filter(Boolean);
      }
    }
    // 新勾选的动作立即入袋（排在袋首附近尽快播到），取消勾选的移出袋
    this.shuffleBag = this.shuffleBag.filter(k => this.loopOrder.includes(k));
    const fresh = this.loopOrder.filter(k => !prev.has(k) && k !== this.act && !this.shuffleBag.includes(k));
    this.shuffleBag = fresh.concat(this.shuffleBag);
    // 取消勾选当前正在播放的动作时：立即结束停留，下一帧切到已启用动作中的下一个
    // （dwellUntil=1e9 量级为拖拽/打字等事件锁定，不打断）。
    // 只认“刚被取消勾选”（prev 里有、新 loop 里没有）：本来就不在轮换池的
    // 动作（面板预览、互动动作、互动后恢复的原动作、用户自加未勾选动作）
    // 不能在每次配置 apply 时被清 dwell 踢回轮换/默认。
    if (this.loopOrder.length && prev.has(this.act) && !this.loopOrder.includes(this.act)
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

  // ---------- 气泡 / 音符 / 特效 ----------
  // 过期清理：气泡/音符/尘土与举牌/OSD 到寿命即移除，
  // 否则数组非空会让 needsRender 恒真，待机退化为永久重绘
  _pruneTransientFx(now) {
    if (this.bubbles.length) {
      this.bubbles = this.bubbles.filter(b => b && now - b.t0 < BUBBLE_LIFE);
    }
    if (this.notes.length) {
      this.notes = this.notes.filter(n => n && now - n.t0 < (n.life || NOTE_LIFE));
    }
    if (this.fx.length) {
      this.fx = this.fx.filter(f => f && now - f.t0 < FX_DUR);
    }
    if (this.board && Number.isFinite(this.board.dur) && now - this.board.t0 >= this.board.dur) {
      this.board = null;
    }
    if (this.osd && Number.isFinite(this.osd.dur) && now - this.osd.t0 >= this.osd.dur) {
      this.osd = null;
    }
    if (this.say && now - this.say.t0 >= this.say.dur) this.say = null;
    if (this.particles.length) {
      this.particles = this.particles.filter(p => p && now - p.t0 < p.life);
    }
  }

  addBubble(ch, now = nowSec()) {
    const typingId = this.resolveBinding('typing');
    if (!typingId || !this.hasAction(typingId)) return false;
    const bCfg = this._fxCfg('typingBubbles', typingId);
    if (bCfg && bCfg.enabled === false) return false;
    if (this.bubbles.length >= MAX_BUBBLES) this.bubbles.shift();
    this.keyTimes.push(now);
    if (this.keyTimes.length > 60) this.keyTimes.shift();
    const [row, frac] = keyPos(ch);
    const size = Math.max(16 * (this.dpr || 1), 46 * this.effectScale() * (bCfg ? bCfg.scale : 1));
    let mx, my;
    if (bCfg && bCfg.hasCustomOrigin) {
      mx = bCfg.origin[0] + (frac - 0.5) * 0.36;
      my = bCfg.origin[1] + 0.03 * row;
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
    const nCfg = this._fxCfg('notes', musicId);
    if (nCfg && nCfg.enabled === false) return;
    const spots = (nCfg && nCfg.hasCustomSpots) ? nCfg.spots : NOTE_SPOTS;
    const spot = spots[Math.floor(Math.random() * spots.length)];
    const [mx, my] = (nCfg && nCfg.hasCustomSpots)
      ? this._mapNormPt(musicId, spot[0], spot[1])
      : spot;
    this._pruneTransientFx(now);
    while (this.notes.length >= MAX_NOTES) this.notes.shift();
    this.notes.push({
      glyph: NOTE_GLYPHS[Math.floor(Math.random() * NOTE_GLYPHS.length)],
      color: NOTE_COLORS[Math.floor(Math.random() * NOTE_COLORS.length)],
      x: this.W * mx, y: this.headroom + this.petH * my,
      t0: now, life: NOTE_LIFE
    });
    this._dirty = true;
  }

  addFx(kind, x, y, now = nowSec()) {
    if (kind === 'dust') {
      const dCfg = this._fxCfg('dust', this.act);
      if (dCfg && dCfg.enabled === false) return;
    }
    this._pruneTransientFx(now);
    while (this.fx.length >= MAX_FX) this.fx.shift();
    this.fx.push({ kind, x, y, t0: now });
    if (kind === 'dust') this.noteFxEvent('land', 1.2, now);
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

  // ---------- 头部互动（判定 / 台词气泡 / 粒子） ----------
  /**
   * 客户端坐标是否落在头部区域。
   * 路径：client -> 画布后备像素 -> 去 spinPad/headroom -> stage 归一化
   * -> 角色画布坐标 (CW×CH) -> 逆帧变换 (rot/flip/s/锚点) -> 原图坐标，
   * 与当前帧眼框外扩的头部框比较。倒立/侧卧/镜像都跟随眼位。
   * 返回 {head: true|false|null, nx, ny}：head=null 表示当前动作无眼框
   * （闭眼动作/第三方皮肤未标定），调用方降级为整身判定；
   * nx/ny 为点击点 stage 归一化坐标（气泡/粒子锚点）。
   */
  headHitAtClient(clientX, clientY, now = nowSec()) {
    const rect = this.canvas && this.canvas.getBoundingClientRect
      ? this.canvas.getBoundingClientRect() : null;
    if (!rect || rect.width <= 0 || rect.height <= 0
      || !Number.isFinite(clientX) || !Number.isFinite(clientY)) {
      return { head: null, nx: 0.5, ny: 0.3 };
    }
    const bx = (clientX - rect.left) / rect.width * this.canvas.width;
    const by = (clientY - rect.top) / rect.height * this.canvas.height;
    const stageX = bx - (this.spinPadL || 0);
    const stageY = by - (this.spinPadT || 0) - this.headroom;
    const nx = clamp(stageX / Math.max(1, this.W), 0, 1);
    const ny = clamp(stageY / Math.max(1, this.petH), 0, 1);
    const frame = this.currentFrame(now);
    if (!frame || !frame.transform) return { head: null, nx, ny };
    const boxes = this.eyeBoxes.get(`${this.act}#${frame.idx}`)
      || this.eyeBoxes.get(`${this.act}#0`);
    if (!boxes) return { head: null, nx, ny };
    const tr = frame.transform;
    const box = headBoxFromEyes(boxes, tr.iw, tr.ih);
    if (!box) return { head: null, nx, ny };
    const [sx, sy] = inverseFramePoint(
      { ...tr, anchorX: this.anchorX, anchorY: this.anchorY },
      nx * this.CW, ny * this.CH);
    return { head: pointInBox(box, sx, sy), nx, ny };
  }

  /** 整句台词气泡（区别于打字飘单字 addBubble），锚点为 stage 归一化坐标。 */
  sayBubble(text, dur = 1.8, nx = 0.5, ny = 0.25, now = nowSec()) {
    this.say = { text: String(text), t0: now, dur, nx, ny };
    this._dirty = true;
  }

  /** 点击出汗：点击桌宠后短时触发 sweat 特效选区（常开选区不受影响）。 */
  noteClickSweat(now = nowSec()) {
    this.sweatUntil = now + 1.6;
    this.sweat = 1;
    this.noteFxEvent('click', 1.6, now);
    this._dirty = true;
  }

  /** 特效事件触发：记截止时刻，期间对应 trigger 的选区显示；过期自动失效不常驻。 */
  noteFxEvent(name, dur = 1.8, now = nowSec()) {
    if (!isFxTrigger(name) || name === 'always') return;
    this.fxEvents[name] = Math.max(this.fxEvents[name] || 0, now + Math.max(0.1, Number(dur) || 1.8));
    this._dirty = true;
  }

  /** 特效触发信号表：事件未过期 + 状态进行中 + legacy 旧信号（老包兼容）。 */
  _fxTriggerState(now) {
    const ev = this.fxEvents || {};
    const st = this.fxState || {};
    const on = k => now < (Number(ev[k]) || 0);
    return {
      pet: on('pet'), poke: on('poke'), press: on('press'), warn: on('warn'),
      cry: on('cry'), body: on('body'), click: on('click') || now < (Number(this.sweatUntil) || 0),
      land: on('land'),
      drag: !!this.dragging,
      remind: st.remind === true || Boolean(this.board && this.board.text) || this.act === 'sign',
      doze: st.doze === true,
      music: st.music === true || (Array.isArray(this.notes) && this.notes.length > 0),
      typing: st.typing === true || (Array.isArray(this.bubbles) && this.bubbles.length > 0),
      // legacy
      zzz: this.zzzEnabled !== false,
      dizzy: (Number(this.dizzy) > 0.02) || !!this.dragging,
      bubbles: Array.isArray(this.bubbles) && this.bubbles.length > 0,
      notes: Array.isArray(this.notes) && this.notes.length > 0,
      dust: Array.isArray(this.fx) && this.fx.some(f => f && f.kind === 'dust'),
      board: Boolean((this.board && this.board.text) || this.act === 'sign'),
      hearts: Array.isArray(this.particles) && this.particles.some(pt => pt && pt.kind === 'heart'),
      sweat: now < (Number(this.sweatUntil) || 0) || !!this.dragging,
    };
  }

  /** 爱心/泪珠粒子：数量克制（≤14/次、总量 ≤28），寿命到自动清，不常驻。 */
  addParticles(kind, nx = 0.5, ny = 0.3, count = 8, now = nowSec()) {
    // 爱心/泪珠粒子与选区同受互动页「爱心 / 泪珠特效」开关管（interact.28 合并）
    if ((kind === 'heart' || kind === 'tear') && this.fxSwitches
      && (this.fxSwitches.particles === 0 || this.fxSwitches.particles === false)) return;
    const n = perfParticleCount(this.perfMode, Math.min(14, Math.max(1, Math.round(count) || 8)));
    for (let i = 0; i < n; i++) {
      this.particles.push({
        kind,
        x: nx + rand(-0.13, 0.13),
        y: ny + rand(-0.05, 0.05),
        vx: rand(-0.05, 0.05),
        vy: kind === 'tear' ? rand(0.10, 0.20) : rand(-0.16, -0.08),
        size: rand(0.7, 1.25),
        t0: now + i * 0.045,
        life: rand(0.9, 1.3),
      });
    }
    while (this.particles.length > (this.perfMode ? 14 : 28)) this.particles.shift();
    this._dirty = true;
  }

  hasActiveMicroMotion() {
    const meta = this.getActionMeta(this.act);
    const eff = (meta && meta.effects) || {};
    if (eff.legSwing) return true;
    const microCfg0 = this._effMicroCfg(meta, eff.microMotion, 0);
    if (microCfg0 && microCfg0.enabled !== false) {
      const regs = Array.isArray(microCfg0.regions) && microCfg0.regions.length ? microCfg0.regions : null;
      if (!regs || regs.some(r => r && r.enabled !== false && Array.isArray(r.box))) return true;
    }
    return false;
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
    if (frame0 && frame0.closedGroups && frame0.closedGroups.length >= 2) {
      for (const g of frame0.closedGroups) {
        const st = this.blinkGroupStates.get(g.group);
        if (!st || st.blinkT0 || now >= st.nextBlink) return true;
      }
    }
    if (frame0 && frame0.closedCanvas && now >= this.nextBlink) return true;
    const meta = this.getActionMeta(this.act);
    const eff = (meta && meta.effects) || {};
    if (eff.legSwing || eff.blush?.enabled) return true;
    const microCfg0 = this._effMicroCfg(meta, eff.microMotion, 0);
    if (microCfg0 && microCfg0.enabled !== false) {
      const mKey = this._microDirtyKey(now, microCfg0, 0);
      if (mKey && this._lastMicroKey !== mKey) return true;
    }
    if (this.portal || this.dragShake > 0.001 || Math.abs(this.dragAngle) > 0.001) return true;
    this._pruneTransientFx(now);
    if (this.bubbles.length || this.notes.length || this.fx.length || this.board || this.osd
      || this.say || this.particles.length) return true;
    const boardAct = this.resolveBinding ? this.resolveBinding('remindBoard') : null;
    if (!this.remind && (this.act === 'sign' || this.act === boardAct)
      && (this.charId === 'dazhuang' || this.act === 'sign')) {
      const _phrases = (Array.isArray(this.signPhrases) && this.signPhrases.length) ? this.signPhrases : SIGN_PHRASES;
      const idx = Math.floor(Math.max(0, now - (this.actT0 || now)) / SIGN_PHRASE_DUR) % _phrases.length;
      if (idx !== (this._lastBoardIdx ?? -1)) return true;
    }
    if (Math.abs((this.peekTilt || 0) - (this._lastPeekTilt || 0)) > 0.0005) return true;
    if (!!this.throwMirror !== !!this._lastThrowMirror) return true;
    return false;
  }

  // ---------- 每帧合成 ----------
  render(now) {
    if (this._dragPadDeferred || this._reloadResizeDeferred) return;
    this._pruneTransientFx(now);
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
    const baseBlinkDur = Array.isArray(blinkCfg.dur) && blinkCfg.dur.length >= 2
      ? [Math.max(0.05, Number(blinkCfg.dur[0]) || 0.12), Math.max(0.06, Number(blinkCfg.dur[1]) || 0.30)]
      : BLINK_DUR; // 默认沿用先生修复的闭眼时长
    const singleGroupId = (frame && Array.isArray(frame.closedGroups) && frame.closedGroups.length === 1)
      ? frame.closedGroups[0].group : 0;
    const singleTiming = resolveBlinkGroupTiming(blinkCfg, singleGroupId, blinkGap, baseBlinkDur);
    const effSingleGap = singleTiming.gap;
    const blinkDur = singleTiming.dur;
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
          ? this.blinkDur + rand(0.14, 0.22) : rand(effSingleGap[0], effSingleGap[1]));
      }
    } else if (this.pendingBlink && !this.blend && !hasClosed) {
      this.pendingBlink = false; // 已切到无闭眼图动作，丢弃顺延请求
    } else if (!hasClosed && now >= this.nextBlink) {
      // 无闭眼动作期间眨眼计时过期：顺延到稍后，切回有闭眼动作时不立刻眨（轻微#3）
      this.nextBlink = now + rand(1.2, 3.5);
    }

    let img = this._sc(`${this.act}#${frame.idx}`, frame.canvas);
    const hasGroups = !!(frame && Array.isArray(frame.closedGroups) && frame.closedGroups.length >= 2);
    if (hasGroups) {
      // 多角色分组异步眨眼：每组独立计时器，仅将各自闭眼贴片按曲线 alpha 叠加到睁眼底图上
      let anyBlinking = false;
      const activeOverlays = [];
      const bCfg = blinkCfg;
      for (let gi = 0; gi < frame.closedGroups.length; gi++) {
        const g = frame.closedGroups[gi];
        const gt = resolveBlinkGroupTiming(bCfg, g.group, blinkGap, blinkDur);
        let st = this.blinkGroupStates.get(g.group);
        if (!st) {
          st = {
            blinkT0: 0,
            blinkDur: rand(gt.dur[0], gt.dur[1]),
            nextBlink: now + rand(Math.min(gt.gap[0], 0.5 + gi * 0.6), Math.max(gt.gap[0], gt.gap[1]))
          };
          this.blinkGroupStates.set(g.group, st);
        }
        if (this.blend && st.blinkT0) st.blinkT0 += dt;
        if (st.blinkT0) {
          if (now >= st.blinkT0 && now - st.blinkT0 >= st.blinkDur) st.blinkT0 = 0;
        } else if (!this.dragging && !this.phys && !this.remind && !this.blend && now >= st.nextBlink) {
          st.blinkT0 = now;
          st.blinkDur = rand(gt.dur[0], gt.dur[1]);
          st.nextBlink = now + (Math.random() < 0.12
            ? st.blinkDur + rand(0.14, 0.22) : rand(gt.gap[0], gt.gap[1]));
        }
        if (st.blinkT0 && now >= st.blinkT0 && !this.blend) {
          const c = blinkCurve(clamp((now - st.blinkT0) / st.blinkDur, 0, 1));
          if (c > 0.01) {
            const gImg = this._sc(`closed:${this.act}#${frame.idx}:g${g.group}`, g.canvas);
            if (gImg) {
              activeOverlays.push({ gImg, c });
              anyBlinking = true;
            }
          }
        }
      }
      if (anyBlinking && this.blinkBuf) {
        const bb = this.blinkBufCtx;
        bb.clearRect(0, 0, W, petH);
        bb.globalAlpha = 1;
        bb.drawImage(img, 0, 0);
        for (const ov of activeOverlays) {
          bb.globalAlpha = ov.c;
          bb.drawImage(ov.gImg, 0, 0);
        }
        bb.globalAlpha = 1;
        img = this.blinkBuf;
      }
    } else if (this.blinkT0 && !this.blend && hasClosed) {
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
    st.globalAlpha = 1; st.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    st.clearRect(0, 0, W, petH);
    let directDragDrawn = false;

    if (this.dragging) {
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
    if (eff.blush && eff.blush.enabled) this._blush(now, eff.blush);
    const microCfg = this._effMicroCfg(meta, eff.microMotion, frame ? frame.idx : 0);
    if (microCfg && microCfg.enabled !== false
      && !this.dragging && !this.phys && !this.blend) {
      this._microMotion(now, eff.microMotion, frame);
      this._lastMicroKey = this._microDirtyKey(now, microCfg, frame ? frame.idx : 0);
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
    // 取消个别动作（如委屈类动作）的整体晃动效果，保持画面稳定
    const sway = 0;
    const tilt = this.peekTilt || 0;
    this._lastRenderSway = sway;
    this._lastRenderTilt = tilt;
    this._stageMaskKey = (!directDragDrawn && !this.dragging && !this.phys && !this.blend
      && Math.abs(sway) <= 0.2 && Math.abs(tilt) <= 0.002
      && this.squashK >= 0.995 && !this.portal)
      ? `${this.charRev}|${this.act}#${frame.idx}@${this.W}x${this.H}+${padL},${padT},${this.spinPadR},${this.spinPadB}@${mirror}`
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
    // 拖拽晃动衰减（头晕星星仅由角色助手微动选框 dizzy 驱动）
    if (this.dragging) {
      this.dragShake *= Math.exp(-dt * 4.5);
    } else if (this.dragShake > 0.001 || Math.abs(this.dragAngle) > 0.001) {
      this.dragShake *= Math.exp(-dt * 12.0);
      this.dragAngle = Math.atan2(Math.sin(this.dragAngle), Math.cos(this.dragAngle)) * Math.exp(-dt * 12.0);
      this.dragOmega = 0;
      if (this.dragShake < 0.01) this.dragShake = 0;
      if (Math.abs(this.dragAngle) < 0.001) this.dragAngle = 0;
    }

    // 仅渲染角色助手中明确配置的 micro 特效选框；移除全部内置硬编码旧版 FX 兜底
    // 外层已执行 ctx.translate(padL, padT)，此处严禁重复 translate
    const _fxFrameIdx = frame ? frame.idx : 0;
    const _mFxCfg = this._effMicroCfg(meta, eff.microMotion, _fxFrameIdx);
    // 旧包只有单框 microMotion{mode,box}（无 regions）时同样渲染特效，与角色助手预览口径一致
    const _mFxRawRegs = (_mFxCfg && Array.isArray(_mFxCfg.regions) && _mFxCfg.regions.length)
      ? _mFxCfg.regions
      : ((_mFxCfg && Array.isArray(_mFxCfg.box)) ? [_mFxCfg] : []);
    const _mFxRegs = (_mFxCfg && _mFxCfg.enabled !== false)
      ? _mFxRawRegs.filter(r => r && r.enabled !== false && isMicroOverlayFxMode(r.mode) && Array.isArray(r.box) && r.box.length >= 4)
      : [];
    if (_mFxRegs.length) {
      const phrases = (Array.isArray(this.signPhrases) && this.signPhrases.length) ? this.signPhrases : SIGN_PHRASES;
      const boardTxt = this.board && this.board.text
        ? this.board.text
        : phrases[Math.floor(Math.max(0, now - (this.actT0 || now)) / SIGN_PHRASE_DUR) % phrases.length];
      const fxState = this._fxTriggerState(now);
      for (const r of _mFxRegs) {
        if (!fxRegionActive(r, fxState, this.fxSwitches)) continue;
        if (r.mode === 'ghost' && this.stage) {
          // 拖拽残影：stage 半透明偏移副本，限 3 重、按拖拽速度反向拖尾，不新增常驻重绘
          const vx = clamp(Number(this.dragVelX) || 0, -1600, 1600);
          const vy = clamp(Number(this.dragVelY) || 0, -1600, 1600);
          const ampK = clamp((Number(r.amp) > 0 ? Number(r.amp) : 6) / 6, 0.25, 3);
          ctx.save();
          for (let i = 3; i >= 1; i--) {
            ctx.globalAlpha = 0.16 - i * 0.035;
            ctx.drawImage(this.stage, -vx * 0.018 * i * ampK, headroom - vy * 0.018 * i * ampK);
          }
          ctx.restore();
          continue;
        }
        const box = this._mapImageNormBox(this.act, _fxFrameIdx, r.box, true);
        drawMicroFxRegion(ctx, r, {
          x: box[0] * W,
          y: headroom + box[1] * petH,
          w: (box[2] - box[0]) * W,
          h: (box[3] - box[1]) * petH,
        }, now, { boardText: boardTxt, density: perfParticleDensity(this.perfMode) });
      }
    }

    this._drawParticles(ctx, now);
    this._drawSayBubble(ctx, now);
    this._drawOSD(ctx, now);
    ctx.restore();
    this._stageRendered = true;
  }

  isThrowMirrorFrame(meta, frameIdx) {
    const effProj = this.getEffectiveProjectile(meta);
    if (!this.throwMirror || !meta || !effProj) return false;
    const frames = this.actionFrames.get(this.act) || [];
    if (!frames.length) return false;
    const launchIdx = Math.min(frames.length - 1, effProj.launchFrame || 0);
    const startIdx = frames.length >= 2 ? Math.max(0, launchIdx - 1) : launchIdx;
    return frameIdx >= startIdx && frameIdx <= launchIdx;
  }

  /** 所有动作帧不透明像素的并集包围盒（相对画布 CW×CH 的 0~1 比例）。
   *  用于安卓静态窗口裁切：换动作/换帧窗口尺寸不变，避免画面弹跳 */
  unionContentBox() {
    if (this._unionBoxFrames === this.actionFrames) return this._unionBox;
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
    this._unionBoxFrames = this.actionFrames;
    this._unionBox = maxC >= 0 ? {
      x: minC / cols,
      y: minR / rows,
      w: (maxC + 1 - minC) / cols,
      h: (maxR + 1 - minR) / rows
    } : null;
    return this._unionBox;
  }

  /** 当前动作所有帧不透明像素的包围盒（相对画布 CW×CH 的 0~1 比例，含闭眼帧）。
   *  用于抛飞左右墙可见像素判定（interact.35 电脑修复，共享逻辑） */
  actionContentBox(actId = this.act) {
    if (!this.actionFrames || !this.CW || !this.CH) return null;
    if (this._actionBoxFrames !== this.actionFrames) {
      this._actionBoxFrames = this.actionFrames;
      this._actionBoxCache = new Map();
    }
    if (this._actionBoxCache.has(actId)) return this._actionBoxCache.get(actId);
    const frames = this.actionFrames.get(actId) || [];
    const cols = 64, rows = 76;
    if (!this._unionSmall) {
      this._unionSmall = makeCanvas(cols, rows);
      this._unionSmallCtx = this._unionSmall.getContext('2d', { willReadFrequently: true });
    }
    const sx = this._unionSmallCtx;
    let minC = cols, minR = rows, maxC = -1, maxR = -1;
    const scan = (cv) => {
      if (!cv) return;
      sx.clearRect(0, 0, cols, rows);
      sx.drawImage(cv, 0, 0, this.CW, this.CH, 0, 0, cols, rows);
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
    };
    for (const f of frames) {
      if (!f) continue;
      scan(f.canvas);
      scan(f.closedCanvas);
    }
    const box = maxC >= 0 ? {
      x: minC / cols,
      y: minR / rows,
      w: (maxC + 1 - minC) / cols,
      h: (maxR + 1 - minR) / rows
    } : null;
    this._actionBoxCache.set(actId, box);
    return box;
  }

  hitMask(cols = 144, rows = 216) {
    if (!this._stageRendered) {
      if (this._lastMaskObj) return this._lastMaskObj;
      return { w: cols, h: rows, data: new Uint8Array(cols * rows) };
    }
    const ckey = this._stageMaskKey ? `${this._stageMaskKey}:${cols}x${rows}` : '';
    if (ckey && this.hitMaskCache.has(ckey)) {
      const cached = this.hitMaskCache.get(ckey);
      this.hitMaskCache.delete(ckey);
      this.hitMaskCache.set(ckey, cached);
      const obj = { w: cols, h: rows, data: cached };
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
      if (this.hitMaskCache.has(ckey)) this.hitMaskCache.delete(ckey);
      else if (this.hitMaskCache.size >= 64) {
        const oldestKey = this.hitMaskCache.keys().next().value;
        if (oldestKey !== undefined) this.hitMaskCache.delete(oldestKey);
      }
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
    // 掩码全空 = 人像还没真正画出来（切角色/首帧瞬间）：不能据此把点击全拒掉
    let anyOpaque = false;
    for (let i = 0; i < mask.data.length; i++) {
      if (mask.data[i]) { anyOpaque = true; break; }
    }
    if (!anyOpaque) return true;
    const gx = clamp(Math.floor((lx / rect.width) * mask.w), 0, mask.w - 1);
    const gy = clamp(Math.floor((ly / rect.height) * mask.h), 0, mask.h - 1);
    return mask.data[gy * mask.w + gx] === 1;
  }
}

attachMicroMotion(Engine);
attachEffects(Engine);
