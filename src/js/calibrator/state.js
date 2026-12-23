// 角色助手集中状态与变体/帧参数访问器
import {
  DEFAULT_SKIN, SCALE_MIN, SCALE_MAX, DEFAULT_SIZE, POSE_LAYOUT, POSE_LAYOUT_BY_SKIN, STRUGGLE_GRAB_BY_SKIN,
  loadConfig, getActiveCharState, resolveCharEffectiveMetrics, sizeToScale
} from '../config.js';
import { CharacterRegistry } from '../character.js';
import { clamp, rgbToHex, hexToRgb } from '../shared/math.js';
import { esc as escHtml } from '../shared/modal.js';

export { clamp, rgbToHex, hexToRgb, escHtml };

export const GITHUB_ASSETS_BASE = 'https://raw.githubusercontent.com/LOWERTOP/DeskBoy/main/src/assets';
export const IMAGE_EXT_RE = /\.(png|gif|webp|jpg|jpeg)$/i;
export const MAX_HISTORY = 60;

export const registry = new CharacterRegistry();
export const sessionChars = new Map();
export const mediaCache = new Map();
export const editedAssets = new Map();
export const rawSourceBackup = new Map();
export const pendingRawBlobs = new Map();
export const pendingDeleteAssets = new Set();
export const frameMatteMap = new Map();

export const $ = id => document.getElementById(id);

export const CS = {
  curSpec: null,
  curSessionKey: 'dazhuang',
  initialSpecJson: '',
  curVariant: DEFAULT_SKIN,
  curActId: 'glance',
  curFrameIdx: 0,
  scaleScope: 'all', // 显示尺寸作用域（会话状态，不进角色数据）：'all' 全部帧等比 / 'frame' 仅当前帧
  zoom: 1.5,
  editorCam: { panX: 0, panY: 0, dpr: 1, vw: 0, vh: 0 },
  seatCam: { panX: 0, panY: 0, dpr: 1, vw: 0, vh: 0 },
  livePetScale: null,
  pendingEffectiveRef: null, // 旧角色无 canvas.effectiveH 时加载期捕获的冻结参考高度，保存时盖章
  livePetSize: DEFAULT_SIZE,
  liveCfg: null,
  liveTaskbarLogicalH: 48,
  spacePanKeyDown: false,
  editorPanDrag: null,
  seatPanDrag: null,
  lastEditorFrameSize: { w: 0, h: 0 },
  editMode: 'anchor',
  selectedBox: null,
  previewZoom: 1,
  previewFit: true,
  blinkPreviewOn: true,
  boxInteract: null,
  previewBlinkCache: { key: '', canvas: null },
  historyUndo: [],
  historyRedo: [],
  curHistorySnap: null,
  historyCoalesce: { key: '', at: 0 },
  restoringHistory: false,
  previewTab: 'seat',
  ghostOn: true,
  animOn: true,
  cycleTimer: null,
  draggingPt: false,
  animTimer: 0,
  editorRenderSeq: 0,
  editorView: null,
  lastEditorParams: null,
  lastPreviewScale: 0,
  lastPreviewGeom: null,
  seatRefBoundsCache: null, // 右侧预览冻结参考包围盒 {key, bounds}，切换动作不重算，锚点基准不跳
  pendingPrevZoomAnchor: null,
  lastSavedManifestJson: '',
  saveInFlight: false,
  savePromise: null,
  saveQueued: false,
  autoSaveTimer: 0,
  pendingDirtyTimer: 0,
  pendingHistoryKey: '',
  drawRafId: 0,
  drawWantEditor: false,
  drawWantPreviews: false,
  seatRenderSeq: 0,
  exportBoxTimer: 0,
  gridRenderSeq: 0,
  autoSaveEnabled: true,
  userTouchedSinceLoad: false,
  matteOpen: false,
  compareOriginal: false,
  matteBgStyle: 'checker',
  theme: 'dark',
  brushSize: 18,
  curStroke: null,
  lastHoverPt: null,
  matteVersion: 1,
  hoverSample: { key: '', canvas: null, data: null, w: 0, h: 0 },
  matteState: {
    mode: 'flood',
    color: [255, 255, 255],
    includeEdges: true,
    seeds: [],
    strokes: [],
    undoStack: [],
    tolerance: 32,
    feather: 2.0,
    erode: 0,
    defringe: 0.7,
    previewActive: false,
    dirty: false,
  },
  mattePreviewCache: { key: '', canvas: null },
  matteScheduleTimer: 0,
  draggingActionId: null,
  _webpFallbackWarned: false,
  desktopExportDir: '',
  browserExportDirHandle: null,
  exportInFlight: false,
  apProjDraft: null,
  apClosedDraft: null,
};

export function detectDefaultTaskbarLogicalHeight(envInfo = null) {
  const platform = String(
    (envInfo && envInfo.platform)
    || (typeof navigator !== 'undefined' && navigator.userAgentData && navigator.userAgentData.platform)
    || (typeof navigator !== 'undefined' && navigator.platform)
    || ''
  );
  const platformVersion = String((envInfo && envInfo.platformVersion) || '');
  if (/win/i.test(platform)) {
    const major = parseInt(platformVersion.split('.')[0], 10);
    if (Number.isFinite(major) && major > 0) {
      // Chromium / WebView2 UA-CH 规范：platformVersion 主版本号 >= 13 为 Windows 11（默认 48px），1~12 为 Windows 10（默认 40px）
      return major >= 13 ? 48 : 40;
    }
  }
  return 48;
}

export function resolveTaskbarLogicalHeight(layout, screenFallback = null, defaultH = 48) {
  const mons = Array.isArray(layout && layout.monitors) ? layout.monitors : [];
  const pm = mons.find(m => m && m.primary) || mons[0] || null;
  if (pm && Number.isFinite(Number(pm.h)) && Number.isFinite(Number(pm.work_h))) {
    const div = Number(pm.scale) > 0 ? Number(pm.scale) : 1;
    const monY = Number(pm.y) || 0;
    const monH = Number(pm.h) || 0;
    const workY = Number.isFinite(Number(pm.work_y)) ? Number(pm.work_y) : monY;
    const workH = Number(pm.work_h) || 0;
    const bottomGap = ((monY + monH) - (workY + workH)) / div;
    if (Number.isFinite(bottomGap) && bottomGap >= 16 && bottomGap <= 200) {
      return Math.round(bottomGap * 10) / 10;
    }
    const topGap = (workY - monY) / div;
    if (Number.isFinite(topGap) && topGap >= 16 && topGap <= 200) {
      return Math.round(topGap * 10) / 10;
    }
  }
  const fb = Number(screenFallback);
  if (Number.isFinite(fb) && fb >= 16 && fb <= 200) return Math.round(fb * 10) / 10;
  return Number.isFinite(Number(defaultH)) && Number(defaultH) >= 16 ? Number(defaultH) : 48;
}

export function resolvePreviewCharScale(spec, liveCfg = null) {
  const targetSpec = spec || CS.curSpec || null;
  if (liveCfg && targetSpec) {
    const st = getActiveCharState(liveCfg, targetSpec);
    const charId = targetSpec.id || '';
    const hasSavedCharEntry = !!(
      (liveCfg.chars && charId && liveCfg.chars[charId])
      || (liveCfg.pet && liveCfg.pet.character === charId)
    );
    if (hasSavedCharEntry && st && Number.isFinite(Number(st.scale)) && Number(st.scale) >= SCALE_MIN && Number(st.scale) <= SCALE_MAX) {
      return Number(st.scale);
    }
    const sz = Number(st && st.size !== undefined ? st.size : (liveCfg.pet && liveCfg.pet.size));
    if (Number.isFinite(sz) && sz > 0) {
      return sizeToScale(sz, resolveCharEffectiveMetrics(targetSpec));
    }
  }
  if (targetSpec && Number.isFinite(Number(CS.livePetSize)) && Number(CS.livePetSize) > 0) {
    return sizeToScale(Number(CS.livePetSize), resolveCharEffectiveMetrics(targetSpec));
  }
  if (Number.isFinite(Number(CS.livePetScale)) && Number(CS.livePetScale) >= SCALE_MIN) {
    return Number(CS.livePetScale);
  }
  return Math.max(SCALE_MIN, Number(targetSpec && targetSpec.defaultScale) || 0.35);
}

export async function refreshLivePetScale(spec = CS.curSpec) {
  const screenGap = (typeof window !== 'undefined' && window.screen && Number.isFinite(window.screen.height) && Number.isFinite(window.screen.availHeight))
    ? (window.screen.height - window.screen.availHeight)
    : null;
  let osDefaultH = 48;
  try {
    if (typeof navigator !== 'undefined' && navigator.userAgentData && typeof navigator.userAgentData.getHighEntropyValues === 'function') {
      const hi = await navigator.userAgentData.getHighEntropyValues(['platform', 'platformVersion']);
      osDefaultH = detectDefaultTaskbarLogicalHeight(hi);
    } else {
      osDefaultH = detectDefaultTaskbarLogicalHeight(null);
    }
  } catch (_) {}
  try {
    const t = typeof window !== 'undefined' ? window.__TAURI__ : null;
    if (t && t.core && typeof t.core.invoke === 'function') {
      const [cfgRes, layoutRes] = await Promise.allSettled([
        t.core.invoke('load_config'),
        t.core.invoke('get_layout'),
      ]);
      if (layoutRes.status === 'fulfilled' && layoutRes.value) {
        CS.liveTaskbarLogicalH = resolveTaskbarLogicalHeight(layoutRes.value, screenGap, osDefaultH);
      } else {
        CS.liveTaskbarLogicalH = resolveTaskbarLogicalHeight(null, screenGap, osDefaultH);
      }
      if (cfgRes.status === 'fulfilled') {
        const text = cfgRes.value;
        const cfg = loadConfig(typeof text === 'string' ? text : '', []);
        CS.liveCfg = cfg;
        const target = spec || CS.curSpec || { id: cfg.pet.character || 'dazhuang' };
        const st = getActiveCharState(cfg, target);
        const rawSize = Number(st && st.size !== undefined ? st.size : cfg.pet.size);
        if (Number.isFinite(rawSize) && rawSize > 0) CS.livePetSize = rawSize;
        else if (!Number.isFinite(CS.livePetSize)) CS.livePetSize = DEFAULT_SIZE;
        CS.livePetScale = resolvePreviewCharScale(target, cfg);
        return;
      }
    }
  } catch (_) {}
  CS.liveTaskbarLogicalH = resolveTaskbarLogicalHeight(null, screenGap, osDefaultH);
}
refreshLivePetScale();

export function syncViewportCanvasSize(canvas, container, cam) {
  if (!canvas || !container) return { vw: 0, vh: 0, dpr: 1 };
  const vw = Math.max(1, Math.round(container.clientWidth));
  const vh = Math.max(1, Math.round(container.clientHeight));
  const dpr = clamp(window.devicePixelRatio || 1, 1, 2);
  const bw = Math.max(1, Math.round(vw * dpr));
  const bh = Math.max(1, Math.round(vh * dpr));
  if (canvas.width !== bw) canvas.width = bw;
  if (canvas.height !== bh) canvas.height = bh;
  cam.vw = vw; cam.vh = vh; cam.dpr = dpr;
  return { vw, vh, dpr };
}

export function drawInfiniteChecker(ctx, vw, vh, panX, panY, dpr, style, theme = CS.theme) {
  const isLight = theme === 'light';
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (style === 'white') { ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, vw, vh); ctx.restore(); return; }
  if (style === 'black') { ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, vw, vh); ctx.restore(); return; }
  if (style === 'magenta') { ctx.fillStyle = '#ff00ff'; ctx.fillRect(0, 0, vw, vh); ctx.restore(); return; }
  if (style === 'dark') { ctx.fillStyle = '#1c1f26'; ctx.fillRect(0, 0, vw, vh); ctx.restore(); return; }
  if (style === 'theme') { ctx.fillStyle = isLight ? '#f1f5f9' : '#1c1f26'; ctx.fillRect(0, 0, vw, vh); ctx.restore(); return; }
  const cell = 16;
  ctx.fillStyle = isLight ? '#e9edf5' : '#1c2028';
  ctx.fillRect(0, 0, vw, vh);
  const ox = ((vw * 0.5 + panX) % (cell * 2) + cell * 2) % (cell * 2);
  const oy = ((vh * 0.5 + panY) % (cell * 2) + cell * 2) % (cell * 2);
  ctx.fillStyle = isLight ? '#f8fafc' : '#252a34';
  for (let y = oy - cell * 2; y < vh; y += cell) {
    const row = Math.round((y - oy) / cell);
    for (let x = ox - cell * 2 + (row & 1 ? cell : 0); x < vw; x += cell * 2) {
      ctx.fillRect(x, y, cell, cell);
    }
  }
  ctx.restore();
}

export function setToast(msg, isErr = false) {
  const el = $('toast');
  if (!el) return;
  el.textContent = msg;
  el.title = msg;
  el.style.color = isErr ? '#f87171' : '#4ade80';
}


export function assetKey(variantId, relFile) {
  return `${variantId}::${String(relFile || '').replace(/\\/g, '/')}`;
}

export function frameKey(variantId, actId, fIdx) {
  return `${variantId}::${actId}::${fIdx}`;
}

export function getVariantObj(spec, variantId) {
  return (spec && spec.variants || []).find(v => v.id === variantId) || null;
}

export function resolveDiskRelPath(spec, variantId, relFile, loadedUrl = '') {
  const clean = String(relFile || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const v = getVariantObj(spec, variantId);
  const vDir = v && v.dir ? v.dir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') : '';
  if (!vDir || clean.startsWith(vDir + '/')) return clean;
  if (loadedUrl && loadedUrl.includes(`/${vDir}/`)) {
    const fname = clean.split('/').pop();
    if (loadedUrl.includes(`/${vDir}/${clean}`)) return `${vDir}/${clean}`;
    return `${vDir}/${fname}`;
  }
  if (spec && (spec.builtin || (Array.isArray(spec.variants) && spec.variants.length > 1))) {
    return `${vDir}/${clean}`;
  }
  return clean;
}

export function buildUniqueVariantId(rawName, existingVariants = []) {
  const used = new Set(
    (Array.isArray(existingVariants) ? existingVariants : [])
      .map(v => String(v && v.id || '').trim().toLowerCase())
      .filter(Boolean)
  );
  const baseRaw = String(rawName || '').trim().toLowerCase()
    .replace(/[\s.·•]+/g, '_')
    .replace(/[^a-z0-9_-]/g, '')
    .replace(/^[_-]+|[_-]+$/g, '');
  const base = (baseRaw && baseRaw !== 'default' && baseRaw !== 'assets' && baseRaw !== 'variants')
    ? baseRaw.slice(0, 36)
    : 'variant';
  let cand = base === 'variant' ? `variant_${Math.max(2, used.size + 1)}` : base;
  let seq = 2;
  while (used.has(cand.toLowerCase())) {
    cand = `${base}_${seq++}`;
  }
  return cand;
}

export const RESERVED_IDS = new Set(['dazhuang', 'dazhuang_online', 'builtin', 'default', 'assets']);
export const RESERVED_NAMES = new Set(['大壮', 'dazhuang', '默认大壮']);

export function isReservedId(id) {
  return RESERVED_IDS.has(String(id || '').trim().toLowerCase());
}

export function isReservedName(name) {
  return RESERVED_NAMES.has(String(name || '').trim().toLowerCase());
}

export function sanitizeId(raw, fallback = 'char') {
  const s = String(raw || '').toLowerCase()
    .replace(/[\s.]+/g, '_')
    .replace(/[^a-z0-9_-]/g, '')
    .replace(/^[_-]+|[_-]+$/g, '');
  if (!s) return `${fallback}_custom`;
  if (isReservedId(s)) return `${s}_custom`;
  return s.slice(0, 48);
}

export function collectUsedCharIds(excludeKey = null) {
  const ids = new Set(RESERVED_IDS);
  for (const c of registry.list()) {
    if (c && c.id && c.id !== excludeKey) ids.add(c.id.toLowerCase());
  }
  for (const [k, item] of sessionChars) {
    if (k === excludeKey) continue;
    ids.add(k.toLowerCase());
    if (item && item.spec && item.spec.id) ids.add(item.spec.id.toLowerCase());
  }
  return ids;
}

export function collectUsedCharNames(excludeKey = null) {
  const names = new Set(['大壮', 'dazhuang', '默认大壮']);
  for (const c of registry.list()) {
    if (c && c.id !== excludeKey && c.name) names.add(c.name.trim().toLowerCase());
  }
  for (const [k, item] of sessionChars) {
    if (k === excludeKey) continue;
    if (item && item.spec && item.spec.name) names.add(item.spec.name.trim().toLowerCase());
  }
  return names;
}

export function allocateUniqueCharMeta(rawId, rawName, fallbackSlug = 'custom', excludeKey = null) {
  const usedIds = collectUsedCharIds(excludeKey);
  const usedNames = collectUsedCharNames(excludeKey);

  const reqIdClean = String(rawId || '').trim();
  const baseId = sanitizeId(reqIdClean || rawName || fallbackSlug, fallbackSlug);
  let id = baseId;
  let idIdx = 2;
  while (usedIds.has(id.toLowerCase())) {
    id = `${baseId.slice(0, 42)}-${idIdx++}`;
  }
  const idChanged = id.toLowerCase() !== reqIdClean.toLowerCase();

  const reqName = String(rawName || '').trim() || id;
  let name = reqName;
  if (usedNames.has(name.toLowerCase())) {
    if (isReservedName(reqName)) {
      let cand = `${reqName} (自定义)`;
      let n = 2;
      while (usedNames.has(cand.toLowerCase())) cand = `${reqName} (自定义 ${n++})`;
      name = cand;
    } else {
      let n = 2;
      let cand = `${reqName} (${n++})`;
      while (usedNames.has(cand.toLowerCase())) cand = `${reqName} (${n++})`;
      name = cand;
    }
  }
  const nameChanged = name !== reqName;
  const notice = (idChanged || nameChanged)
    ? `检测到与内置或已有资源重名，已自动重命名为「${name}」（ID: ${id}）`
    : '';
  return { id, name, idChanged, nameChanged, notice };
}

export function splitFrameStem(stem) {
  const m = String(stem || '').match(/^(.*?)[_\-\s]*(\d+)$/);
  if (!m || !m[1]) return null;
  return { base: m[1], idx: Number(m[2]) };
}

export function guessBindingSlot(id) {
  const k = id.toLowerCase();
  if (['idle', 'glance', 'default', 'stand', 'sit'].includes(k)) return 'default';
  if (['drag', 'struggle', 'pick', 'picked', 'grab', 'hold'].includes(k)) return 'drag';
  if (['fall', 'fly', 'throwfly', 'throw_fly'].includes(k)) return 'throwFly';
  if (['tumble', 'land', 'throwland', 'throw_land'].includes(k)) return 'throwLand';
  if (['typing', 'type', 'keyboard', 'work'].includes(k)) return 'typing';
  if (['shy', 'hover', 'blush', 'pet'].includes(k)) return 'hover';
  if (['music', 'listen', 'hp', 'headphone', 'sing'].includes(k)) return 'music';
  if (['sign', 'remind', 'board'].includes(k)) return 'remindBoard';
  if (['sock', 'throw', 'throw_prop'].includes(k)) return 'remindThrow';
  return null;
}


export function variantOverride(act, create = false) {
  if (!act) return null;
  if (create) {
    if (!act.skinOverrides || typeof act.skinOverrides !== 'object') act.skinOverrides = {};
    if (!act.skinOverrides[CS.curVariant] || typeof act.skinOverrides[CS.curVariant] !== 'object') {
      act.skinOverrides[CS.curVariant] = {};
    }
    act.skinOverrides[CS.curVariant].userEdited = true;
    act.userEdited = true;
  }
  const ov = act.skinOverrides && act.skinOverrides[CS.curVariant];
  return ov && typeof ov === 'object' ? ov : null;
}
export function isFirstVariant() {
  return !!(CS.curSpec && CS.curSpec.variants && CS.curSpec.variants[0]
    && CS.curSpec.variants[0].id === CS.curVariant);
}
export function isBuiltinDazhuang() {
  return !!(CS.curSpec && CS.curSpec.builtin && CS.curSpec.id === 'dazhuang');
}
// 旧版共享编辑(无任何变体覆盖记录)是否应归当前变体(仅首个变体);
// 新版编辑都记在 skinOverrides 里,共享字段保持基础值,各变体照常回落。
export function isLegacySharedEdit(act) {
  if (!act || !act.userEdited) return false;
  const ovs = act.skinOverrides && typeof act.skinOverrides === 'object'
    ? Object.values(act.skinOverrides) : [];
  return !ovs.some(o => o && o.userEdited);
}
export function legacySharedApplies(act) {
  return !isLegacySharedEdit(act) || isFirstVariant();
}

export function effectiveFrameParams(act, frameIdx) {
  const f = act.frames[Math.min(frameIdx, act.frames.length - 1)] || act.frames[0];
  const ov = variantOverride(act);
  const frameOv = frameIdx === 0 ? ov
    : (ov && Array.isArray(ov.frames) ? ov.frames[frameIdx] : null);
  const tableBase = (frameIdx === 0 && isBuiltinDazhuang()
    && ((legacySharedApplies(act) === false)
      || !isLegacySharedEdit(act)))
    ? ((POSE_LAYOUT_BY_SKIN[act.id] && POSE_LAYOUT_BY_SKIN[act.id][CS.curVariant])
      || (legacySharedApplies(act) === false ? POSE_LAYOUT[act.id] : null))
    : null;
  if (frameOv && (Number.isFinite(frameOv.ax) || Number.isFinite(frameOv.ay)
    || Number.isFinite(frameOv.s) || Number.isFinite(Number(frameOv.rot))
    || 'flipX' in frameOv || 'flipY' in frameOv
    || 'noLegacyRef' in frameOv || Array.isArray(frameOv.refSize)
    || (typeof frameOv.file === 'string' && frameOv.file.trim())
    || Number.isFinite(Number(frameOv.dur)))) {
    return {
      ...f,
      ...(tableBase || {}),
      ...(Number.isFinite(frameOv.ax) ? { ax: frameOv.ax } : {}),
      ...(Number.isFinite(frameOv.ay) ? { ay: frameOv.ay } : {}),
      ...(Number.isFinite(frameOv.s) ? { s: frameOv.s } : {}),
      ...(Number.isFinite(Number(frameOv.rot)) ? { rot: Number(frameOv.rot) } : {}),
      ...('flipX' in frameOv ? { flipX: !!frameOv.flipX } : {}),
      ...('flipY' in frameOv ? { flipY: !!frameOv.flipY } : {}),
      ...('noLegacyRef' in frameOv ? { noLegacyRef: !!frameOv.noLegacyRef } : {}),
      ...(Array.isArray(frameOv.refSize) ? { refSize: frameOv.refSize.slice() } : {}),
      ...(typeof frameOv.file === 'string' && frameOv.file.trim() ? { file: frameOv.file.trim() } : {}),
      ...(Number.isFinite(Number(frameOv.dur)) && Number(frameOv.dur) > 0 ? { dur: Number(frameOv.dur) } : {})
    };
  }
  if (frameIdx === 0 && isBuiltinDazhuang() && legacySharedApplies(act) === false) {
    const t = (POSE_LAYOUT_BY_SKIN[act.id] && POSE_LAYOUT_BY_SKIN[act.id][CS.curVariant])
      || POSE_LAYOUT[act.id];
    if (t) return { ...f, ...t };
  }
  if (frameIdx === 0 && isBuiltinDazhuang() && !isLegacySharedEdit(act)) {
    const t = POSE_LAYOUT_BY_SKIN[act.id] && POSE_LAYOUT_BY_SKIN[act.id][CS.curVariant];
    if (t) return { ...f, ...t };
  }
  return f;
}

export function effectiveProjectile(act, vid = CS.curVariant) {
  if (!act) return null;
  const ov = act.skinOverrides && act.skinOverrides[vid];
  if (ov && Object.prototype.hasOwnProperty.call(ov, 'projectile')) {
    return ov.projectile || null;
  }
  return act.projectile || null;
}
export function effectiveFrameFile(act, frameIdx, vid = CS.curVariant) {
  const f = act.frames[Math.min(frameIdx, act.frames.length - 1)] || act.frames[0];
  if (!f) return '';
  const ov = act.skinOverrides && act.skinOverrides[vid];
  const frameOv = frameIdx === 0 ? ov : (ov && Array.isArray(ov.frames) ? ov.frames[frameIdx] : null);
  return (frameOv && typeof frameOv.file === 'string' && frameOv.file.trim())
    ? frameOv.file.trim() : f.file;
}
export function effectiveFrameDur(act, frameIdx, vid = CS.curVariant) {
  const f = act.frames[Math.min(frameIdx, act.frames.length - 1)] || act.frames[0];
  const ov = act.skinOverrides && act.skinOverrides[vid];
  const frameOv = frameIdx === 0 ? ov : (ov && Array.isArray(ov.frames) ? ov.frames[frameIdx] : null);
  if (frameOv && Number.isFinite(Number(frameOv.dur)) && Number(frameOv.dur) > 0) return Number(frameOv.dur);
  return (f && Number.isFinite(Number(f.dur))) ? Number(f.dur) : undefined;
}
export function isMultiVariantSpec() {
  return !!(CS.curSpec && Array.isArray(CS.curSpec.variants) && CS.curSpec.variants.length > 1);
}
export function currentVariantLabel() {
  const v = CS.curSpec && Array.isArray(CS.curSpec.variants)
    ? CS.curSpec.variants.find(x => x.id === CS.curVariant) : null;
  return v ? (v.name || v.id) : CS.curVariant;
}
export function syncSkinFramesSwap(act, i, j) {
  if (!act || !act.skinOverrides) return;
  for (const ov of Object.values(act.skinOverrides)) {
    if (!ov || typeof ov !== 'object') continue;
    const getSlot = idx => idx === 0 ? ov : (Array.isArray(ov.frames) ? ov.frames[idx] : null);
    const a = getSlot(i), b = getSlot(j);
    const keys = ['file', 'dur', 'ax', 'ay', 's', 'rot', 'flipX', 'flipY', 'refSize', 'noLegacyRef', 'proxySize'];
    const av = {}, bv = {};
    for (const k of keys) { if (a && k in a) av[k] = a[k]; if (b && k in b) bv[k] = b[k]; }
    const setSlot = (idx, vals) => {
      let slot = getSlot(idx);
      if (!slot || typeof slot !== 'object') {
        if (!Object.keys(vals).length) return;
        if (!Array.isArray(ov.frames)) ov.frames = [];
        ov.frames[idx] = {};
        slot = ov.frames[idx];
      }
      for (const k of keys) { if (k in vals) slot[k] = vals[k]; else delete slot[k]; }
    };
    setSlot(i, bv); setSlot(j, av);
    if (ov.blink && Array.isArray(ov.blink.eyeFixedList)) {
      [ov.blink.eyeFixedList[i], ov.blink.eyeFixedList[j]] = [ov.blink.eyeFixedList[j], ov.blink.eyeFixedList[i]];
    }
    if (ov.microMotion && Array.isArray(ov.microMotion.list)) {
      [ov.microMotion.list[i], ov.microMotion.list[j]] = [ov.microMotion.list[j], ov.microMotion.list[i]];
    }
  }
}
export function syncSkinFramesDelete(act, delIdx) {
  if (!act || !act.skinOverrides) return;
  for (const ov of Object.values(act.skinOverrides)) {
    if (!ov || typeof ov !== 'object') continue;
    if (Array.isArray(ov.frames) && ov.frames.length > delIdx) {
      if (delIdx === 0 && ov.frames[1] && typeof ov.frames[1] === 'object') {
        for (const k of ['file', 'dur', 'ax', 'ay', 's', 'rot', 'flipX', 'flipY', 'refSize', 'noLegacyRef', 'proxySize']) {
          if (k in ov.frames[1]) ov[k] = ov.frames[1][k]; else delete ov[k];
        }
      }
      ov.frames.splice(delIdx, 1);
      if (delIdx === 0 && ov.frames.length) ov.frames[0] = null;
    } else if (delIdx === 0) {
      for (const k of ['file', 'dur']) delete ov[k];
    }
    if (ov.blink && Array.isArray(ov.blink.eyeFixedList) && ov.blink.eyeFixedList.length > delIdx) {
      ov.blink.eyeFixedList.splice(delIdx, 1);
    }
    if (ov.microMotion && Array.isArray(ov.microMotion.list) && ov.microMotion.list.length > delIdx) {
      ov.microMotion.list.splice(delIdx, 1);
    }
  }
}
export function effectiveGrabPoint(act) {
  if (!act) return null;
  const ov = variantOverride(act);
  if (ov && 'grabPoint' in ov) return ov.grabPoint || null;
  if (isBuiltinDazhuang() && act.id === 'struggle' && !legacySharedApplies(act)) {
    return STRUGGLE_GRAB_BY_SKIN[CS.curVariant] || act.grabPoint;
  }
  if (isBuiltinDazhuang() && act.id === 'struggle' && !isLegacySharedEdit(act)) {
    return STRUGGLE_GRAB_BY_SKIN[CS.curVariant] || act.grabPoint;
  }
  return act.grabPoint;
}

export function ensureWritableFrameParams(act, frameIdx) {
  const ov = variantOverride(act, true);
  if (frameIdx === 0) {
    if (!Number.isFinite(ov.ax) || !Number.isFinite(ov.ay) || !Number.isFinite(ov.s)) {
      const eff = effectiveFrameParams(act, 0);
      if (!Number.isFinite(ov.ax)) ov.ax = eff.ax;
      if (!Number.isFinite(ov.ay)) ov.ay = eff.ay;
      if (!Number.isFinite(ov.s)) ov.s = eff.s;
    }
    return ov;
  }
  if (!Array.isArray(ov.frames)) ov.frames = [];
    if (!ov.frames[frameIdx] || typeof ov.frames[frameIdx] !== 'object') {
    const eff = effectiveFrameParams(act, frameIdx);
    ov.frames[frameIdx] = { ax: eff.ax, ay: eff.ay, s: eff.s, rot: eff.rot || 0, flipX: !!eff.flipX, flipY: !!eff.flipY };
  }
  return ov.frames[frameIdx];
}

export function setWritableGrabPoint(act, pt) {
  const ov = variantOverride(act, true);
  ov.grabPoint = pt ? { x: pt.x, y: pt.y } : null;
}



export async function readRawBytes(rawEntry) {
  if (!rawEntry) return null;
  if (rawEntry instanceof Uint8Array) return rawEntry;
  if (typeof rawEntry === 'object' && typeof rawEntry.arrayBuffer === 'function') {
    return new Uint8Array(await rawEntry.arrayBuffer());
  }
  return null;
}

export function setBlobMapUrl(blobMap, keys, newUrl) {
  if (!(blobMap instanceof Map)) return;
  const keyList = (Array.isArray(keys) ? keys : [keys]).filter(k => typeof k === 'string' && k.length > 0);
  if (!keyList.length) return;
  const prevUrls = new Set();
  for (const k of keyList) {
    const old = blobMap.get(k);
    if (old && old !== newUrl && String(old).startsWith('blob:')) prevUrls.add(old);
    blobMap.set(k, newUrl);
  }
  if (!prevUrls.size) return;
  const stillUsed = new Set(blobMap.values());
  for (const old of prevUrls) {
    if (!stillUsed.has(old)) {
      try { URL.revokeObjectURL(old); } catch {}
    }
  }
}
