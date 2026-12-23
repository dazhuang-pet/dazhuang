import { RUNTIME_PROXY_SIZE, RUNTIME_SAFE_PAD, WEBP_ENCODE_QUALITY, STATIC_COMPRESSIBLE_EXT_RE, ensurePngExt, ensureWebpExt, isWebpBytes, isGifBytes, isAnimatedWebpBytes, isAnimatedImageBytes } from './webp_utils.js';
// 角色助手：媒体加载、不可变原图备份、抠图缓存与 GIF 多帧展开
import { resolveAssetUrls, inferLegacyRefSize } from '../character.js';
import { decodeBlobMedia, loadMediaFrames } from '../anim_decoder.js';
import { sourceToCanvas, computeOpaqueBounds, computeAutoFit, analyzeBackground, removeBackground, removeBackgroundPreview, canvasToPngBytes } from '../matting.js';
import { normalizeRefCanvas } from '../shared/math.js';
import { CS, assetKey, clamp, editedAssets, effectiveFrameFile, effectiveFrameParams, ensureWritableFrameParams, frameKey, frameMatteMap, isMultiVariantSpec, mediaCache, pendingRawBlobs, rawSourceBackup, resolveDiskRelPath, rgbToHex, setBlobMapUrl, setToast , $ } from './state.js';
import { buildExportManifest, updateSaveUI } from './history.js';
import { drawEditor, drawPreviews } from './renderer.js';

// ---------------- 媒体加载（原图不可变备份 + 已抠图缓存 + 实时预览） ----------------
export function assetRootFor(spec) {
  if (spec.baseUrl) return spec.baseUrl;
  return location.pathname.includes('/scripts/') ? '../src/assets' : 'assets';
}


export async function getRawActionMedia(spec, variantId, act) {
  const staticOnly = !!(spec && spec.builtin);
  const out = [];
  const ovAct = act.skinOverrides && act.skinOverrides[variantId];
  for (let i = 0; i < act.frames.length; i++) {
    const f = act.frames[i];
    const frameOv = i === 0 ? ovAct : (ovAct && Array.isArray(ovAct.frames) ? ovAct.frames[i] : null);
    const effFile = (frameOv && typeof frameOv.file === 'string' && frameOv.file.trim())
      ? frameOv.file.trim() : f.file;
    const effDur = (frameOv && Number.isFinite(Number(frameOv.dur)) && Number(frameOv.dur) > 0)
      ? Number(frameOv.dur) : f.dur;
    const ak = assetKey(variantId, effFile);
    const backup = rawSourceBackup.get(ak);
    if (backup && backup.frames && backup.frames.length) {
      for (const bf of backup.frames) {
        out.push({
          source: bf.source,
          w: bf.w,
          h: bf.h,
          dur: bf.dur ?? effDur ?? act.frameDur ?? 0.24,
          frameCfg: f,
          sourceFrameIdx: i,
          relFile: effFile,
          origRel: backup.origRel || effFile,
          diskRelPath: backup.diskRelPath || resolveDiskRelPath(spec, variantId, effFile),
          loadedUrl: ''
        });
      }
      continue;
    }

    const urls = resolveAssetUrls(spec, variantId, effFile, {
      assetRoot: assetRootFor(spec),
      baseUrl: spec.baseUrl
    });
    const key = `${spec.id}|${variantId}|${spec.rev || 0}|${urls[0] || f.file}`;
    let media = mediaCache.get(key);
    if (!media) {
      const firstUrl = String((urls && urls[0]) || '');
      const isBundledAsset = /^(?:\.\.\/src\/)?assets\//i.test(firstUrl);
      const frameStaticOnly = staticOnly && isBundledAsset;
      media = await loadMediaFrames(urls, effFile, { staticOnly: frameStaticOnly });
      if (media) mediaCache.set(key, media);
    }
    if (!media) continue;
    const diskRelPath = resolveDiskRelPath(spec, variantId, effFile, media.url || urls[0] || '');
    for (let mi = 0; mi < media.frames.length; mi++) {
      const mf = media.frames[mi];
      const rawW = mf.source.naturalWidth || mf.source.width || 1;
      const rawH = mf.source.naturalHeight || mf.source.height || 1;
      const effFrame = effectiveFrameParams(act, i);
      const anyNoLegacy = !!(f.noLegacyRef || (effFrame && effFrame.noLegacyRef));
      const effRef = anyNoLegacy ? null : inferLegacyRefSize(effFile, rawW, rawH, f, effFrame);
      if (effRef && !f.refSize && !anyNoLegacy) {
        f.refSize = effRef;
        if (!CS.userTouchedSinceLoad) {
          CS.lastSavedManifestJson = JSON.stringify(buildExportManifest());
          updateSaveUI();
        }
      }
      const src = normalizeRefCanvas(mf.source, effRef);
      out.push({
        source: src,
        w: src.naturalWidth || src.width || 1,
        h: src.naturalHeight || src.height || 1,
        dur: mf.dur ?? effDur ?? act.frameDur ?? 0.24,
        frameCfg: f,
        sourceFrameIdx: i,
        relFile: effFile,
        origRel: effFile,
        diskRelPath,
        loadedUrl: media.url || urls[0] || ''
      });
    }
  }
  return out;
}

export function getMatteConfigForFrame(variantId, actId, fIdx, fallbackRawSource = null) {
  const fk = frameKey(variantId, actId, fIdx);
  if (frameMatteMap.has(fk)) return frameMatteMap.get(fk);
  const bg = fallbackRawSource
    ? analyzeBackground(fallbackRawSource)
    : { hasOpaqueBg: true, color: [255, 255, 255] };
  return {
    mode: CS.matteState.mode,
    color: bg.color.slice(),
    includeEdges: bg.hasOpaqueBg,
    seeds: [],
    strokes: [],
    undoStack: [],
    tolerance: CS.matteState.tolerance,
    feather: CS.matteState.feather,
    erode: CS.matteState.erode,
    defringe: CS.matteState.defringe,
    previewActive: false,
    dirty: false
  };
}

export function saveCurrentMatteStateToMap() {
  if (!CS.curSpec || !CS.curActId) return;
  frameMatteMap.set(frameKey(CS.curVariant, CS.curActId, CS.curFrameIdx), {
    mode: CS.matteState.mode,
    color: CS.matteState.color.slice(),
    includeEdges: CS.matteState.includeEdges,
    seeds: CS.matteState.seeds.map(s => (Array.isArray(s) ? s.slice() : { ...s, color: s.color ? s.color.slice() : null })),
    strokes: CS.matteState.strokes.map(st => ({ ...st, points: st.points.map(p => p.slice()) })),
    undoStack: CS.matteState.undoStack.slice(),
    tolerance: CS.matteState.tolerance,
    feather: CS.matteState.feather,
    erode: CS.matteState.erode,
    defringe: CS.matteState.defringe,
    previewActive: CS.matteState.previewActive,
    dirty: CS.matteState.dirty
  });
}

export function loadMatteStateForCurrentFrame(rawSource, forcePreviewWhenUnedited = false) {
  const fk = frameKey(CS.curVariant, CS.curActId, CS.curFrameIdx);
  const existing = frameMatteMap.get(fk);
  const act = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
  const f = act ? effectiveFrameParams(act, CS.curFrameIdx) : null;
  const isEdited = !!(f && editedAssets.has(assetKey(CS.curVariant, f.file)));

  if (existing) {
    CS.matteState = {
      mode: existing.mode,
      color: existing.color.slice(),
      includeEdges: existing.includeEdges,
      seeds: existing.seeds.map(s => (Array.isArray(s) ? s.slice() : { ...s, color: s.color ? s.color.slice() : null })),
      strokes: existing.strokes.map(st => ({ ...st, points: st.points.map(p => p.slice()) })),
      undoStack: existing.undoStack.slice(),
      tolerance: existing.tolerance,
      feather: existing.feather,
      erode: existing.erode,
      defringe: existing.defringe,
      previewActive: existing.previewActive || (forcePreviewWhenUnedited && !isEdited),
      dirty: existing.dirty || (forcePreviewWhenUnedited && !isEdited)
    };
  } else {
    const bg = rawSource
      ? analyzeBackground(rawSource)
      : { hasOpaqueBg: true, color: [255, 255, 255], tainted: false };
    const shouldPreview = forcePreviewWhenUnedited && !isEdited;
    CS.matteState = {
      mode: CS.matteState.mode,
      color: bg.color.slice(),
      includeEdges: bg.hasOpaqueBg,
      seeds: [],
      strokes: [],
      undoStack: [],
      tolerance: CS.matteState.tolerance,
      feather: CS.matteState.feather,
      erode: CS.matteState.erode,
      defringe: CS.matteState.defringe,
      previewActive: shouldPreview,
      dirty: shouldPreview
    };
    if (bg.tainted) {
      setToast('当前图源受跨域限制无法读取像素，请点击「导出 ZIP」前改用本地导入或本地服务', true);
    } else if (forcePreviewWhenUnedited && !isEdited && !bg.hasOpaqueBg) {
      setToast('检测到当前素材原本为透明底：已关闭边缘去底以防误伤白色衣服，可用「羽化 / 收缩 / 点选镂空 / 擦除笔」修边');
    }
  }
  syncMatteControlsUI();
}

export function matteCacheKey(relFile, frameIdx) {
  return `${CS.matteVersion}|${CS.curVariant}|${relFile}|${frameIdx}`;
}

export async function getActionMedia(spec, variantId, act, allowLiveMatte = true) {
  const rawList = await getRawActionMedia(spec, variantId, act);
  return rawList.map((m, idx) => {
    const edited = editedAssets.get(assetKey(variantId, m.relFile));
    let src = (CS.compareOriginal && act.id === CS.curActId && idx === CS.curFrameIdx)
      ? m.source
      : (edited ? edited.canvas : m.source);

    if (
      allowLiveMatte
      && CS.matteOpen
      && !CS.compareOriginal
      && CS.matteState.previewActive
      && act.id === CS.curActId
      && idx === CS.curFrameIdx
    ) {
      const mk = matteCacheKey(m.relFile, idx);
      if (CS.mattePreviewCache.key !== mk || !CS.mattePreviewCache.canvas) {
        try {
          CS.mattePreviewCache = { key: mk, canvas: removeBackgroundPreview(m.source, CS.matteState, 960) };
        } catch (err) {
          setToast(err.message || '抠图预览失败', true);
          CS.mattePreviewCache = { key: mk, canvas: null };
        }
      }
      if (CS.mattePreviewCache.canvas) src = CS.mattePreviewCache.canvas;
    }

    return {
      ...m,
      source: src,
      w: m.w,
      h: m.h
    };
  });
}

// 变体设定隔离:锚点/比例/抓点/微动/眼睛的编辑只写当前变体的
// skinOverrides[curVariant],切换变体加载该变体自己的设定
// (变体覆盖 > 内置按皮肤表 > 动作共享基础值),不再串变体。
// 旧版把编辑写在共享字段且未记录变体:按默认加载的首个变体归属,
// 其余变体回落到各自按皮肤表,不再继承首个变体的调整。

// ---------------- 抠图交互、多帧 GIF 展开与批量应用 ----------------
export { RUNTIME_PROXY_SIZE, RUNTIME_SAFE_PAD, WEBP_ENCODE_QUALITY, STATIC_COMPRESSIBLE_EXT_RE, ensurePngExt, ensureWebpExt, isWebpBytes, isGifBytes, isAnimatedWebpBytes, isAnimatedImageBytes };


export async function canvasToRuntimeProxyBytes(canvas, quality = WEBP_ENCODE_QUALITY) {
  const q = Number.isFinite(Number(quality)) ? clamp(Number(quality), 0.1, 1.0) : WEBP_ENCODE_QUALITY;
  // 优先 toBlob('image/webp', q)：直接校验 RIFF....WEBP 魔数，避免严格比较 blob.type 误判回退 PNG
  try {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', q));
    if (blob && blob.size >= 12) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      if (isWebpBytes(bytes)) return { bytes, mime: 'image/webp', ext: 'webp' };
    }
  } catch (_) {}
  // 二次尝试 toDataURL('image/webp', q)（兼容部分 WebView2/Chromium toBlob 返回空/PNG 的情况）
  try {
    const dataUrl = canvas.toDataURL('image/webp', q);
    if (typeof dataUrl === 'string' && /^data:image\/webp;base64,/i.test(dataUrl)) {
      const bin = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      if (isWebpBytes(bytes)) return { bytes, mime: 'image/webp', ext: 'webp' };
    }
  } catch (_) {}
  if (!CS._webpFallbackWarned) {
    CS._webpFallbackWarned = true;
    try { console.warn('[DeskBoy] 当前运行环境不支持 WebP 编码，已回退为 PNG'); } catch (_) {}
  }
  const pngBytes = await canvasToPngBytes(canvas);
  return { bytes: pngBytes, mime: 'image/png', ext: 'png' };
}

// 将静态图片字节（PNG/JPG/BMP 或超尺寸图）直接压缩为 WebP（保持原宽高比；已为合规 WebP 时跳过二次有损压缩）
export async function transcodeBytesToWebp(rawBytesOrBlob, { maxSide = 0, quality = WEBP_ENCODE_QUALITY, forceReencode = false } = {}) {
  if (!rawBytesOrBlob) return null;
  let bytes = null;
  if (rawBytesOrBlob instanceof Uint8Array) bytes = rawBytesOrBlob;
  else if (rawBytesOrBlob instanceof ArrayBuffer) bytes = new Uint8Array(rawBytesOrBlob);
  else if (rawBytesOrBlob instanceof Blob) bytes = new Uint8Array(await rawBytesOrBlob.arrayBuffer());
  else return null;
  if (!bytes.length) return null;

  const alreadyWebp = isWebpBytes(bytes);
  // 多帧动态 WebP 必须原样保留，绝不经由 new Image() + canvas 压扁成单帧静图
  if (alreadyWebp && isAnimatedWebpBytes(bytes)) {
    return { bytes, mime: 'image/webp', ext: 'webp', transcoded: false, animated: true };
  }
  if (alreadyWebp && !maxSide && !forceReencode) {
    return { bytes, mime: 'image/webp', ext: 'webp', transcoded: false };
  }

  const blobUrl = URL.createObjectURL(new Blob([bytes]));
  let img = null;
  try {
    img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('image decode failed'));
      el.src = blobUrl;
    });
  } catch (_) {
    URL.revokeObjectURL(blobUrl);
    return null;
  }
  const sw = img.naturalWidth || img.width || 0;
  const sh = img.naturalHeight || img.height || 0;
  if (sw <= 0 || sh <= 0) {
    URL.revokeObjectURL(blobUrl);
    return null;
  }
  if (alreadyWebp && !forceReencode && (!maxSide || Math.max(sw, sh) <= maxSide)) {
    URL.revokeObjectURL(blobUrl);
    return { bytes, mime: 'image/webp', ext: 'webp', transcoded: false };
  }
  const scale = (maxSide > 0 && Math.max(sw, sh) > maxSide) ? (maxSide / Math.max(sw, sh)) : 1;
  const dw = Math.max(1, Math.round(sw * scale));
  const dh = Math.max(1, Math.round(sh * scale));
  const c = document.createElement('canvas');
  c.width = dw;
  c.height = dh;
  const ctx = c.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, dw, dh);
  URL.revokeObjectURL(blobUrl);
  const proxy = await canvasToRuntimeProxyBytes(c, quality);
  c.width = 0;
  c.height = 0;
  return { ...proxy, transcoded: proxy.ext === 'webp' };
}

export function blobUrlFromBytes(bytes, mime) {
  // pngBytes 字段现可能装 WebP 代理字节，未显式给 mime 时按魔数识别，避免恢复草稿后缩略图类型错标
  const type = mime || (isWebpBytes(bytes) ? 'image/webp' : 'image/png');
  return URL.createObjectURL(new Blob([bytes], { type }));
}

// 运行时代理归一化：统一为 768×768 方形画布并保留 8px 安全透明留白（保障 _pinEnv 微动边缘形变不裁切）
// 替换与导入帧共用，避免导入路径绕过管线留下任意分辨率帧
export function normalizeToRuntimeProxy(srcCanvas, sqSize = RUNTIME_PROXY_SIZE, pad = RUNTIME_SAFE_PAD) {
  const sw = srcCanvas.width, sh = srcCanvas.height;
  const innerMax = Math.max(1, sqSize - pad * 2);
  if (sw === sqSize && sh === sqSize) {
    let ob0 = null;
    try { ob0 = computeOpaqueBounds(srcCanvas); } catch (_) { ob0 = null; }
    const safe = !ob0 || ob0.empty || (ob0.minX >= pad && ob0.minY >= pad && ob0.maxX <= sqSize - 1 - pad && ob0.maxY <= sqSize - 1 - pad);
    if (safe) return { canvas: srcCanvas, normalized: false };
  }
  let ob = null;
  try { ob = computeOpaqueBounds(srcCanvas); } catch (_) { ob = null; }
  const cx0 = (ob && !ob.empty) ? ob.minX : 0;
  const cy0 = (ob && !ob.empty) ? ob.minY : 0;
  const cw = (ob && !ob.empty && ob.w > 0) ? ob.w : sw;
  const ch = (ob && !ob.empty && ob.h > 0) ? ob.h : sh;
  const k = Math.min(innerMax / Math.max(1, cw), innerMax / Math.max(1, ch));
  const dw = Math.max(1, Math.round(cw * k));
  const dh = Math.max(1, Math.round(ch * k));
  const ox = Math.round((sqSize - dw) * 0.5);
  const oy = Math.round((sqSize - dh) * 0.5);
  const out = document.createElement('canvas');
  out.width = sqSize;
  out.height = sqSize;
  const octx = out.getContext('2d');
  octx.imageSmoothingEnabled = true;
  octx.imageSmoothingQuality = 'high';
  octx.drawImage(srcCanvas, cx0, cy0, cw, ch, ox, oy, dw, dh);
  return { canvas: out, normalized: true };
}

export async function ensureExpandedGifFrames(act, variantId, rawList) {
  if (act.frames.length !== 1 || rawList.length <= 1) return rawList;
  const baseFrame = act.frames[0];
  const stem = ensurePngExt(baseFrame.file).replace(/\.png$/i, '');
  const diskBase = resolveDiskRelPath(CS.curSpec, variantId, baseFrame.file, rawList[0].loadedUrl || '');
  const diskStem = ensurePngExt(diskBase).replace(/\.png$/i, '');
  if (!(CS.curSpec.blobMap instanceof Map)) CS.curSpec.blobMap = new Map();

  const newFrames = [];
  for (let i = 0; i < rawList.length; i++) {
    const mf = rawList[i];
    const proxy = await canvasToRuntimeProxyBytes(sourceToCanvas(mf.source));
    const ext = proxy.ext || 'png';
    const rel = `${stem}_f${i + 1}.${ext}`;
    const diskRel = `${diskStem}_f${i + 1}.${ext}`;
    const frameObj = {
      file: rel,
      ax: baseFrame.ax,
      ay: baseFrame.ay,
      s: baseFrame.s,
      dur: mf.dur ?? baseFrame.dur ?? act.frameDur ?? 0.24
    };
    rawSourceBackup.set(assetKey(variantId, rel), {
      origRel: baseFrame.file,
      diskRelPath: diskRel,
      frames: [{ source: mf.source, w: mf.w, h: mf.h, dur: frameObj.dur }]
    });
    const url = blobUrlFromBytes(proxy.bytes, proxy.mime);
    setBlobMapUrl(CS.curSpec.blobMap, [rel, rel.toLowerCase()], url);
    // 原装角色也要落盘,否则清单引用展开帧而覆盖目录里没有,重载后丢失
    if (CS.curSpec.installed || CS.curSpec.builtin) pendingRawBlobs.set(diskRel, proxy.bytes);
    newFrames.push(frameObj);
  }
  act.frames = newFrames;
  if (CS.curSpec.avatar === baseFrame.file && newFrames[0]) {
    CS.curSpec.avatar = newFrames[0].file;
  }
  const sel = $('frameSelect');
  if (sel) {
    sel.innerHTML = newFrames.map((_, i) => `<option value="${i}">帧 ${i + 1}/${newFrames.length}</option>`).join('');
    sel.value = String(clamp(CS.curFrameIdx, 0, newFrames.length - 1));
  }
  // 展开后已是多帧动作：解除单文件动图时对「同步」按钮的禁用，
  // 否则编辑第一帧锚点后无法点击同步到全部帧
  const syncBtn = $('btnSyncFrames');
  if (syncBtn && newFrames.length > 1) {
    syncBtn.disabled = false;
    syncBtn.title = '点击后把当前帧的锚点 ax/ay 一次性同步到本动作所有帧（跨坐标系自动换算，不动显示尺寸）；同步后仍可单帧修改';
  }
  return await getRawActionMedia(CS.curSpec, variantId, act);
}

export async function applyMatteToFrame(act, fIdx, opts = {}) {
  let rawList = await getRawActionMedia(CS.curSpec, CS.curVariant, act);
  if (!rawList.length) return { ok: false, reason: 'missing' };
  if (act.frames.length === 1 && rawList.length > 1) {
    rawList = await ensureExpandedGifFrames(act, CS.curVariant, rawList);
  }
  const safeIdx = Math.min(fIdx, act.frames.length - 1);
  const f = act.frames[safeIdx];
  const rawItem = rawList[Math.min(safeIdx, rawList.length - 1)];
  if (!rawItem) return { ok: false, reason: 'missing' };

  const oldRel = effectiveFrameFile(act, safeIdx);
  const origRel = rawItem.origRel || oldRel;
  const diskOld = rawItem.diskRelPath || resolveDiskRelPath(CS.curSpec, CS.curVariant, oldRel, rawItem.loadedUrl);

  const frameOpts = opts.matteOpts || getMatteConfigForFrame(CS.curVariant, act.id, safeIdx, rawItem.source);
  const matted = removeBackground(rawItem.source, frameOpts);
  const bounds = computeOpaqueBounds(matted);
  if (bounds.empty) {
    return { ok: false, reason: 'empty' };
  }

  const proxy = await canvasToRuntimeProxyBytes(matted);
  const ensureExt = proxy.ext === 'webp' ? ensureWebpExt : ensurePngExt;
  const newRel = ensureExt(oldRel);
  const diskNew = ensureExt(diskOld);

  const backupPayload = {
    origRel: rawItem.origRel || origRel,
    diskRelPath: diskOld,
    frames: [{ source: rawItem.source, w: rawItem.w, h: rawItem.h, dur: rawItem.dur }]
  };
  rawSourceBackup.set(assetKey(CS.curVariant, origRel), backupPayload);
  rawSourceBackup.set(assetKey(CS.curVariant, oldRel), backupPayload);
  rawSourceBackup.set(assetKey(CS.curVariant, newRel), { ...backupPayload, diskRelPath: diskNew });

  const pngBytes = proxy.bytes;
  const url = blobUrlFromBytes(pngBytes, proxy.mime);
  const prevEdited = editedAssets.get(assetKey(CS.curVariant, oldRel));
  if (prevEdited && prevEdited.thumbUrl) URL.revokeObjectURL(prevEdited.thumbUrl);
  if (oldRel !== newRel) editedAssets.delete(assetKey(CS.curVariant, oldRel));

  editedAssets.set(assetKey(CS.curVariant, newRel), {
    relFile: newRel,
    diskRelPath: diskNew,
    origRel,
    canvas: matted,
    thumbUrl: url,
    pngBytes,
    savedToDisk: false,
    savedDraft: false
  });

  if (oldRel !== newRel) {
    if (isMultiVariantSpec()) {
      ensureWritableFrameParams(act, safeIdx).file = newRel;
    } else {
      f.file = newRel;
      if (CS.curSpec.avatar === oldRel) CS.curSpec.avatar = newRel;
    }
    setBlobMapUrl(CS.curSpec.blobMap, [newRel, newRel.toLowerCase()], url);
  }

  if (!opts.skipAutoFit) {
    const fit = computeAutoFit(matted, CS.curSpec.canvas);
    const slot = ensureWritableFrameParams(act, safeIdx);
    slot.ax = fit.ax;
    slot.ay = fit.ay;
    const cw = CS.curSpec.canvas.width, ch = CS.curSpec.canvas.height;
    if (!Number.isFinite(slot.s) || matted.width > cw * 0.92 || matted.height > ch * 0.92
      || (fit.bounds.w < cw * 0.22 && fit.bounds.h < ch * 0.22)) {
      slot.s = fit.s;
    }
  }

  if (act.id === CS.curActId && safeIdx === CS.curFrameIdx) {
    CS.matteState.dirty = false;
    CS.matteState.previewActive = false;
    CS.compareOriginal = false;
    saveCurrentMatteStateToMap();
  }
  return { ok: true, canvas: matted };
}

export function bumpMattePreview() {
  CS.matteVersion++;
  CS.matteState.previewActive = true;
  CS.matteState.dirty = true;
  CS.compareOriginal = false;
  saveCurrentMatteStateToMap();
  syncMatteControlsUI();
  scheduleMattePreview();
}

export function scheduleMattePreview() {
  clearTimeout(CS.matteScheduleTimer);
  CS.matteScheduleTimer = setTimeout(async () => {
    CS.mattePreviewCache = { key: '', canvas: null };
    await drawEditor();
    drawPreviews();
  }, 35);
}

export function syncMatteStatusBadge() {
  const badge = $('matteStatusBadge');
  const act = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
  const f = act ? effectiveFrameParams(act, CS.curFrameIdx) : null;
  const isEdited = !!(f && editedAssets.has(assetKey(CS.curVariant, f.file)));
  $('btnMatteCompare').classList.toggle('active', CS.compareOriginal);

  if (CS.compareOriginal) {
    badge.textContent = '对比原图';
    badge.style.color = '#38bdf8';
  } else if (CS.matteOpen && CS.matteState.previewActive && CS.matteState.dirty) {
    badge.textContent = !CS.matteState.includeEdges && !CS.matteState.seeds.length && !CS.matteState.strokes.length
      ? '透明底修边' : '预览中（未应用）';
    badge.style.color = '#fde047';
  } else if (isEdited) {
    badge.textContent = '已应用';
    badge.style.color = '#4ade80';
  } else {
    badge.textContent = '原图';
    badge.style.color = '#cbd5e1';
  }
}

export function syncMatteControlsUI() {
  $('matteMode').value = CS.matteState.mode;
  $('matteColor').value = rgbToHex(CS.matteState.color);
  $('matteEdges').checked = !!CS.matteState.includeEdges;
  $('matteTol').value = String(CS.matteState.tolerance);
  $('matteFeather').value = String(CS.matteState.feather);
  $('matteErode').value = String(CS.matteState.erode);
  $('matteDefringe').value = String(Math.round(CS.matteState.defringe * 100));
  $('matteTolVal').textContent = String(CS.matteState.tolerance);
  $('matteFeatherVal').textContent = `${Number(CS.matteState.feather).toFixed(1)}px`;
  $('matteErodeVal').textContent = `${CS.matteState.erode}px`;
  $('matteDefringeVal').textContent = `${Math.round(CS.matteState.defringe * 100)}%`;
  $('matteBrushVal').textContent = `${CS.brushSize}px`;

  const hasSelections = CS.matteState.seeds.length > 0 || CS.matteState.strokes.length > 0;
  $('btnClearSeeds').style.display = hasSelections ? 'inline-block' : 'none';
  $('btnClearSeeds').textContent = `清除选区(${CS.matteState.seeds.length + CS.matteState.strokes.length})`;
  $('btnMatteUndo').style.display = CS.matteState.undoStack.length ? 'inline-block' : 'none';
  syncMatteStatusBadge();
}


export async function normalizeUploadedStaticProxy(file) {
  const rawExt = ((file && file.name ? file.name : '').match(/\.[^.]+$/) || ['.png'])[0].toLowerCase();
  const rawBytes = new Uint8Array(await file.arrayBuffer());
  if (/\.gif$/i.test(rawExt) || isAnimatedImageBytes(rawBytes)) {
    return {
      bytes: rawBytes,
      ext: rawExt,
      url: blobUrlFromBytes(rawBytes, (file && file.type) || (rawExt === '.webp' ? 'image/webp' : 'image/gif')),
      normalized: false
    };
  }
  try {
    // decodeBlobMedia 期望 Blob/File 本身（读 .size/.type/.arrayBuffer），不能传 URL 字符串
    const decoded = await decodeBlobMedia(file, (file && file.name) || `img${rawExt}`);
    const frame = decoded && Array.isArray(decoded.frames) && decoded.frames[0];
    if (!frame || !frame.source) throw new Error('未能解码静态图片');
    const srcCanvas = sourceToCanvas(frame.source);
    if (!srcCanvas || !(srcCanvas.width > 0) || !(srcCanvas.height > 0)) {
      throw new Error('静态图片画布为空');
    }
    // normalizeToRuntimeProxy 返回 {canvas, normalized}，编码时须传 .canvas
    const sq = normalizeToRuntimeProxy(srcCanvas, RUNTIME_PROXY_SIZE, RUNTIME_SAFE_PAD);
    const out = await canvasToRuntimeProxyBytes(sq.canvas);
    if (!out || !out.bytes || !out.bytes.length) throw new Error('静态图片代理编码失败');
    const outExt = `.${out.ext || 'webp'}`;
    const mime = out.mime || (outExt === '.webp' ? 'image/webp' : 'image/png');
    return { bytes: out.bytes, ext: outExt, url: blobUrlFromBytes(out.bytes, mime), normalized: true };
  } catch (err) {
    // 不再静默吞错：留痕并打失败标记，调用方/测试可据此识别未归一化
    try { console.warn('[DeskBoy] 静态图片归一化失败，已回退原图', err); } catch (_) {}
    return {
      bytes: rawBytes,
      ext: rawExt,
      url: blobUrlFromBytes(rawBytes, (file && file.type) || ''),
      normalized: false,
      normalizeFailed: true,
      normalizeError: String((err && err.message) || err || 'normalize failed'),
    };
  }
}
