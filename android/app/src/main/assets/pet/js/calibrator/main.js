// 角色助手：画布指针交互、快捷键、引导流程与 boot 启动入口
import { bridge } from '../bridge.js';
import { decodeBlobMedia } from '../anim_decoder.js';
import { sourceToCanvas, computeOpaqueBounds, computeAutoFit, analyzeBackground, removeBackground, canvasToPngBytes } from '../matting.js';
import { mirrorFrameTransform, normDeg } from '../shared/math.js';
import { computeSyncedAnchorParams, computeSyncedFrameParams, resolveFrameCoordIdx } from '../shared/frame_layout.js';
import { MAX_EYE_BOXES, MAX_EYE_GROUPS, eyeBoxGroup, nextAutoEyeGroup } from '../eyes.js';
import { defaultFxTrigger, isFxTrigger, isMicroFxMode, } from '../shared/micro_fx.js';
import { CS, IMAGE_EXT_RE, assetKey, clamp, editedAssets, effectiveFrameDur, escHtml, effectiveFrameFile, effectiveFrameParams, effectiveGrabPoint, ensureWritableFrameParams, frameKey, frameMatteMap, hexToRgb, isMultiVariantSpec, mediaCache, pendingDeleteAssets, pendingRawBlobs, rawSourceBackup, registry, resolveDiskRelPath, rgbToHex, sanitizeId, sessionChars, setBlobMapUrl, setToast, setWritableGrabPoint, syncSkinFramesDelete, variantOverride , $ , refreshLivePetScale } from './state.js';
import { buildSpecFromVirtualFiles } from './importer.js';
import { RUNTIME_PROXY_SIZE, RUNTIME_SAFE_PAD, applyMatteToFrame, blobUrlFromBytes, bumpMattePreview, canvasToRuntimeProxyBytes, ensureExpandedGifFrames, ensurePngExt, ensureWebpExt, getActionMedia, getMatteConfigForFrame, getRawActionMedia, loadMatteStateForCurrentFrame, normalizeToRuntimeProxy, normalizeUploadedStaticProxy, syncMatteControlsUI, syncMatteStatusBadge, transcodeBytesToWebp } from './media.js';
import { MAX_PREVIEW_ZOOM, canAutoSaveNow, fitZoomToView, flushPendingDirtyWork, isDirty, markDirtyAndScheduleAutoSave, performRedo, performUndo, recordHistory, saveAllChanges, setZoom, updateExportBox, updateSaveUI } from './history.js';
import { applyMicroInputs, effectiveBlinkCfg, effectiveEyeFixedList, effectiveMicroMotionCfg, ensureEditableEyeList, ensureEditableMicroCfg, hitTestBoxes, microRegionsOf, setMicroPerFrameMode, syncBoxAngleUI, syncMicroCompat, syncMicroInputs, toBoxLocal, writeBoxOBB } from './geometry.js';
import { applyCanvasBgClass, canvasToImgPt, drawEditor, drawPreviews, drawSeatPreview, editorK, imgToCanvasPt, loadCharacterSpec, scheduleDraw } from './renderer.js';
import { initSplitters, refreshActionPropsMediaUI, refreshFrameSelectorUI, refreshListRow, renderActionList, renderSourceSelectors, selectAction, setEditMode, syncInputs, updateScaleScopeUI, wireActionPropsAndJsonUI } from './actions_ui.js';
import { initExportDirPrefs, openConfirmDialog, saveFileWithDialog } from './io.js';

export async function appendPickedImageFiles(fileList) {
  CS.blinkPreviewOn = true; // 新图/换图预览眨眼默认开启
  const files = Array.from(fileList || []).filter(f => IMAGE_EXT_RE.test(f.name));
  if (!files.length) return setToast('未识别到 PNG / GIF / WebP / JPG 图片', true);
  if (CS.curSpec.builtin && !bridge.isDesktop()) {
    const spec = await buildSpecFromVirtualFiles(files.map(f => ({ path: f.name, file: f })), 'custom_pet');
    loadCharacterSpec(spec, `${spec.name}（本地图片）`, spec.id);
    const tip = spec._notice ? `已创建新角色「${spec.name}」· ${spec._notice}` : `已创建新角色「${spec.name}」并载入 ${files.length} 张素材`;
    setToast(tip);
    return;
  }

  if (!(CS.curSpec.blobMap instanceof Map)) CS.curSpec.blobMap = new Map();
  const baseRaw = files[0].name.replace(/\.[^.]+$/, '').replace(/[_\-\s]*\d+$/, '') || 'new_action';
  let aid = sanitizeId(baseRaw, 'act');
  let n = 2;
  while (CS.curSpec.actionMap.has(aid)) { aid = `${sanitizeId(baseRaw, 'act')}_${n++}`; }

  const frames = [];
  for (const f of files) {
    const extMatch = f.name.match(/(\.[^.]+)$/);
    let ext = extMatch ? extMatch[1].toLowerCase() : '.png';
    const stem = f.name.slice(0, f.name.length - (extMatch ? extMatch[1].length : 0)) || 'pose';
    let rawBytes = new Uint8Array(await f.arrayBuffer());
    let url = '';
    if (!/\.gif$/i.test(ext)) {
      const converted = await transcodeBytesToWebp(rawBytes, { maxSide: RUNTIME_PROXY_SIZE });
      if (converted && converted.bytes && converted.bytes.length) {
        rawBytes = converted.bytes;
        ext = `.${converted.ext || 'png'}`;
        url = blobUrlFromBytes(rawBytes, converted.mime);
      }
    }
    if (!url) url = URL.createObjectURL(f);
    let rel = `actions/${stem}${ext}`;
    let kIdx = 2;
    while (CS.curSpec.blobMap.has(rel) || CS.curSpec.blobMap.has(rel.toLowerCase()) || pendingRawBlobs.has(rel)) {
      rel = `actions/${stem}_${kIdx++}${ext}`;
    }
    const diskRel = resolveDiskRelPath(CS.curSpec, CS.curVariant, rel);
    setBlobMapUrl(CS.curSpec.blobMap, diskRel !== rel ? [rel, rel.toLowerCase(), diskRel, diskRel.toLowerCase()] : [rel, rel.toLowerCase()], url);
    if (CS.curSpec.rawFileMap instanceof Map) CS.curSpec.rawFileMap.set(rel, rawBytes);
    if (CS.curSpec.installed || CS.curSpec.builtin) {
      // 原装多皮肤共用同一份动作清单:新动作素材存覆盖根目录,
      // 各皮肤解析时都能命中;存当前皮肤目录则切到其他皮肤图片丢失
      pendingRawBlobs.set(CS.curSpec.builtin ? rel : diskRel, rawBytes);
      if (CS.curSpec.overrideFiles instanceof Set) {
        CS.curSpec.overrideFiles.add(rel.toLowerCase());
        CS.curSpec.overrideFiles.add(diskRel.toLowerCase());
      }
    }
    frames.push({ file: rel, ax: null, ay: null, s: null, dur: null });
  }
  const act = {
    id: aid, label: baseRaw, category: 'idle', playback: 'loop',
    frameDur: 0.24, dwell: [8, 18], frames, grabPoint: null,
    blink: { mode: 'auto', source: 'default', preview: false }, projectile: null, effects: {}, userEdited: true
  };
  CS.curSpec.actions.push(act);
  CS.curSpec.actionMap.set(aid, act);
  renderSourceSelectors();
  renderActionList();
  await selectAction(aid, true);
  markDirtyAndScheduleAutoSave();
  setToast(`已追加动作「${act.label}」（${frames.length} 帧）`);
}


// ---------------- 鼠标画布取色、点选镂空、画笔擦除与恢复 ----------------
export async function getRawSampleForCurrentFrame() {
  const act = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
  if (!act) return null;
  const rawList = await getRawActionMedia(CS.curSpec, CS.curVariant, act);
  const rawItem = rawList[Math.min(CS.curFrameIdx, rawList.length - 1)];
  if (!rawItem) return null;
  const key = `${CS.curVariant}|${act.id}|${CS.curFrameIdx}|${rawItem.relFile}`;
  if (CS.hoverSample.key !== key) {
    try {
      const c = sourceToCanvas(rawItem.source);
      const img = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height);
      CS.hoverSample = { key, canvas: c, data: img.data, w: c.width, h: c.height };
    } catch (_) {
      return null;
    }
  }
  return CS.hoverSample;
}

export async function applyPointClick(px, py, isDown, ev = null) {
  const act = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
  if (!act) return;

  // 微动区域 / 眼睛范围：支持拖框新建、选中、平移、8角缩放、顶部旋转手柄
  if (CS.editMode === 'micro' || CS.editMode === 'fx' || CS.editMode === 'eyes') {
    const downSeq = isDown ? ++_pointerDownSeq : _pointerDownSeq;
    const media = await getActionMedia(CS.curSpec, CS.curVariant, act);
    const mf = media[Math.min(CS.curFrameIdx, media.length - 1)];
    if (!mf) return;
    if (isDown) {
      if (downSeq !== _pointerDownSeq || !CS.draggingPt) return;
      const hit = hitTestBoxes(px, py, act, mf);
      if (hit) {
        CS.selectedBox = { ...hit.target };
        CS.boxInteract = {
          op: hit.op,
          target: { ...hit.target },
          startPx: px,
          startPy: py,
          startOBB: { ...hit.obb },
          handle: hit.handle,
          hx: hit.hx || 0,
          hy: hit.hy || 0,
          mf,
          changed: false
        };
        syncMicroInputs();
        drawEditor();
        return;
      }
      CS.selectedBox = null;
      // 只清选中态角度 UI，不 syncMicroInputs：否则用户预选的新选区类型/幅度/周期
      // 会被第 1 个选区参数覆盖，拖出的新框类型与下拉所选不一致
      syncBoxAngleUI();
      const [cx0, cy0] = imgToCanvasPt(px, py);
      CS.boxInteract = { op: 'create', mode: CS.editMode, x0: px, y0: py, x1: px, y1: py, cx0, cy0, cx1: cx0, cy1: cy0, mf };
      drawEditor();
      return;
    }
    if (!CS.boxInteract) return;
    if (CS.boxInteract.op === 'create') {
      const [cx1, cy1] = imgToCanvasPt(px, py);
      CS.boxInteract.x1 = px;
      CS.boxInteract.y1 = py;
      CS.boxInteract.cx1 = cx1;
      CS.boxInteract.cy1 = cy1;
      drawEditor();
      return;
    }
    const { startOBB, target } = CS.boxInteract;
    if (CS.boxInteract.op === 'move') {
      let dx = px - CS.boxInteract.startPx;
      let dy = py - CS.boxInteract.startPy;
      if (ev && ev.shiftKey) {
        if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
        else dx = 0;
      }
      if (Math.abs(dx) > 0.2 || Math.abs(dy) > 0.2) CS.boxInteract.changed = true;
      writeBoxOBB(act, mf, target, {
        ...startOBB,
        cx: clamp(startOBB.cx + dx, -mf.w * 3, mf.w * 4),
        cy: clamp(startOBB.cy + dy, -mf.h * 3, mf.h * 4)
      });
    } else if (CS.boxInteract.op === 'rotate') {
      CS.boxInteract.changed = true;
      let deg = Math.atan2(py - startOBB.cy, px - startOBB.cx) * 180 / Math.PI + 90;
      if (ev && ev.shiftKey) deg = Math.round(deg / 15) * 15;
      writeBoxOBB(act, mf, target, { ...startOBB, deg: normDeg(deg) });
    } else if (CS.boxInteract.op === 'resize') {
      CS.boxInteract.changed = true;
      const [lx, ly] = toBoxLocal(startOBB, px, py);
      let left = -startOBB.w * 0.5, right = startOBB.w * 0.5;
      let top = -startOBB.h * 0.5, bottom = startOBB.h * 0.5;
      const hx = CS.boxInteract.hx, hy = CS.boxInteract.hy;
      if (hx < 0) left = Math.min(right - 4, lx);
      else if (hx > 0) right = Math.max(left + 4, lx);
      if (hy < 0) top = Math.min(bottom - 4, ly);
      else if (hy > 0) bottom = Math.max(top + 4, ly);
      const nw = right - left, nh = bottom - top;
      const lcx = (left + right) * 0.5, lcy = (top + bottom) * 0.5;
      const rad = (startOBB.deg || 0) * Math.PI / 180;
      const cosA = Math.cos(rad), sinA = Math.sin(rad);
      const ncx = startOBB.cx + lcx * cosA - lcy * sinA;
      const ncy = startOBB.cy + lcx * sinA + lcy * cosA;
      writeBoxOBB(act, mf, target, { cx: ncx, cy: ncy, w: nw, h: nh, deg: startOBB.deg });
    }
    syncMicroInputs();
    updateExportBox();
    drawEditor();
    drawPreviews();
    return;
  }

  if (CS.editMode === 'eyedropper') {
    if (!isDown) return;
    const sample = await getRawSampleForCurrentFrame();
    if (!sample) return setToast('无法读取当前图片像素（可能受跨域限制）', true);
    const ix = clamp(Math.round(px), 0, sample.w - 1);
    const iy = clamp(Math.round(py), 0, sample.h - 1);
    const p = (iy * sample.w + ix) * 4;
    const r = sample.data[p], g = sample.data[p + 1], b = sample.data[p + 2], a = sample.data[p + 3];
    if (a < 16) {
      return setToast('点击位置原本就是透明像素，请点击有颜色的背景区域', true);
    }
    CS.matteState.color = [r, g, b];
    CS.matteState.includeEdges = true;
    CS.matteOpen = true;
    $('matteBar').hidden = false;
    $('btnToggleMatte').classList.add('active');
    bumpMattePreview();
    setToast(`已采样背景色 rgb(${r}, ${g}, ${b})`);
    return;
  }

  if (CS.editMode === 'hole') {
    if (!isDown) return;
    const sample = await getRawSampleForCurrentFrame();
    if (!sample) return setToast('无法读取当前图片像素', true);
    const ix = clamp(Math.round(px), 0, sample.w - 1);
    const iy = clamp(Math.round(py), 0, sample.h - 1);
    const p = (iy * sample.w + ix) * 4;
    const r = sample.data[p], g = sample.data[p + 1], b = sample.data[p + 2], a = sample.data[p + 3];
    if (a < 16) {
      return setToast('该位置原本已经是透明区域', true);
    }
    CS.matteState.mode = 'flood';
    CS.matteState.seeds.push({ x: ix, y: iy, color: [r, g, b] });
    CS.matteState.undoStack.push('seed');
    CS.matteOpen = true;
    $('matteBar').hidden = false;
    $('btnToggleMatte').classList.add('active');
    bumpMattePreview();
    setToast(`已添加封闭镂空点 (${ix}, ${iy}) · rgb(${r}, ${g}, ${b})（右键黄点可取消）`);
    return;
  }

  if (CS.editMode === 'erase' || CS.editMode === 'restore') {
    const sample = await getRawSampleForCurrentFrame();
    const w = sample ? sample.w : 2000;
    const h = sample ? sample.h : 2000;
    const ix = clamp(Math.round(px), 0, w - 1);
    const iy = clamp(Math.round(py), 0, h - 1);
    if (isDown) {
      CS.curStroke = { type: CS.editMode, radius: CS.brushSize, softness: 0.35, points: [[ix, iy]] };
      CS.matteState.strokes.push(CS.curStroke);
      CS.matteState.undoStack.push('stroke');
      bumpMattePreview();
    } else if (CS.curStroke) {
      const last = CS.curStroke.points[CS.curStroke.points.length - 1];
      const dx = ix - last[0], dy = iy - last[1];
      if (dx * dx + dy * dy >= Math.max(4, CS.brushSize * CS.brushSize * 0.04)) {
        CS.curStroke.points.push([ix, iy]);
        bumpMattePreview();
      }
    }
    return;
  }

  // 直接选取：锚点/抓点模式下，点中微动框/眼睛框直接选中拖动，点中抓点直接拖抓点，
  // 无需先切换到对应模式按钮；点空白处仍按当前模式放置锚点/抓点。
  if ((CS.editMode === 'anchor' || CS.editMode === 'grab') && !CS.boxInteract) {
    const media = await getActionMedia(CS.curSpec, CS.curVariant, act);
    const mf = media[Math.min(CS.curFrameIdx, media.length - 1)];
    if (mf && isDown) {
      const hit = hitTestBoxes(px, py, act, mf);
      const coordIdx = resolveFrameCoordIdx(media, CS.curFrameIdx, act.frames.length);
      const f0 = effectiveFrameParams(act, coordIdx);
      const grab = effectiveGrabPoint(act);
      const near = (pt) => pt && Math.hypot(px - pt.x, py - pt.y) <= 12 / editorK();
      const anchorPt = (Number.isFinite(f0.ax) && Number.isFinite(f0.ay)) ? { x: f0.ax, y: f0.ay } : null;
      // 锚点/抓点十字优先于选框内部（手柄命中仍归选框）
      if (hit && hit.op !== 'move') {
        CS.selectedBox = { ...hit.target };
        CS.boxInteract = { op: hit.op, target: { ...hit.target }, startPx: px, startPy: py, startOBB: { ...hit.obb }, handle: hit.handle, hx: hit.hx || 0, hy: hit.hy || 0, mf, changed: false };
        syncMicroInputs(); drawEditor(); return;
      }
      if (CS.editMode === 'anchor' && grab && near(grab) && !near(anchorPt)) {
        setEditMode('grab'); return;
      } else if (CS.editMode === 'grab' && anchorPt && near(anchorPt) && !near(grab)) {
        setEditMode('anchor'); return;
      } else if (hit && !near(anchorPt) && !near(grab)) {
        CS.selectedBox = { ...hit.target };
        CS.boxInteract = { op: hit.op, target: { ...hit.target }, startPx: px, startPy: py, startOBB: { ...hit.obb }, handle: hit.handle, hx: hit.hx || 0, hy: hit.hy || 0, mf, changed: false };
        syncMicroInputs(); drawEditor(); return;
      } else if (!hit) {
        CS.selectedBox = null; syncMicroInputs();
      }
    }
  }
  if (CS.boxInteract && (CS.editMode === 'anchor' || CS.editMode === 'grab')) {
    // 直接选取拖动中：复用微动/眼睛的移动缩放旋转逻辑
    const saved = CS.editMode; CS.editMode = CS.boxInteract.target.kind === 'micro' ? 'micro' : 'eyes';
    try { await applyPointClick(px, py, isDown, ev); } finally { CS.editMode = saved; }
    return;
  }

  if (CS.editMode === 'grab') {
    setWritableGrabPoint(act, { x: Math.round(px), y: Math.round(py) });
  } else {
    const dragMedia = await getActionMedia(CS.curSpec, CS.curVariant, act);
    const coordIdx = resolveFrameCoordIdx(dragMedia, CS.curFrameIdx, act.frames.length);
    const f = ensureWritableFrameParams(act, coordIdx);
    f.ax = Math.round(px);
    f.ay = Math.round(py);
  }
  await syncInputs();
  refreshListRow(CS.curActId);
  scheduleDraw();
  markDirtyAndScheduleAutoSave({ historyKey: CS.editMode === 'grab' ? 'drag_grab' : 'drag_anchor' });
}

export function eventToImgPt(ev) {
  const c = $('editCanvas');
  const r = c.getBoundingClientRect();
  const sx = (c.width || 1) / Math.max(1, r.width);
  const sy = (c.height || 1) / Math.max(1, r.height);
  return canvasToImgPt((ev.clientX - r.left) * sx, (ev.clientY - r.top) * sy);
}

window.addEventListener('keydown', ev => {
  if (ev.code === 'Space' && !(ev.target && (ev.target.isContentEditable
    || ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(ev.target.tagName || '')))) {
    ev.preventDefault();
    if (!CS.spacePanKeyDown) {
      CS.spacePanKeyDown = true;
      const ec = $('editCanvas');
      if (ec) ec.classList.add('pan-ready');
    }
  }
});
window.addEventListener('keyup', ev => {
  if (ev.code === 'Space' && CS.spacePanKeyDown) {
    ev.preventDefault();
    CS.spacePanKeyDown = false;
    const ec = $('editCanvas');
    if (ec) ec.classList.remove('pan-ready');
  }
});

$('editCanvas').addEventListener('pointerdown', ev => {
  if (ev.button === 1 || (ev.button === 0 && CS.spacePanKeyDown)) {
    ev.preventDefault();
    CS.editorPanDrag = { id: ev.pointerId, sx: ev.clientX, sy: ev.clientY, px: CS.editorCam.panX, py: CS.editorCam.panY };
    $('editCanvas').classList.add('panning');
    $('editCanvas').setPointerCapture(ev.pointerId);
    return;
  }
  if (ev.button !== 0) return;
  CS.draggingPt = true;
  if (!['eyedropper', 'hole'].includes(CS.editMode)) $('editCanvas').setPointerCapture(ev.pointerId);
  const [x, y] = eventToImgPt(ev);
  CS.lastHoverPt = [x, y];
  applyPointClick(x, y, true, ev);
});

$('editCanvas').addEventListener('pointermove', async ev => {
  if (CS.editorPanDrag && ev.pointerId === CS.editorPanDrag.id) {
    CS.editorCam.panX = CS.editorPanDrag.px + (ev.clientX - CS.editorPanDrag.sx);
    CS.editorCam.panY = CS.editorPanDrag.py + (ev.clientY - CS.editorPanDrag.sy);
    drawEditor();
    return;
  }
  const [x, y] = eventToImgPt(ev);
  CS.lastHoverPt = [x, y];
  const ix = Math.round(x), iy = Math.round(y);
  let info = `鼠标坐标: (${ix}, ${iy})`;
  if (CS.matteOpen) {
    const sample = await getRawSampleForCurrentFrame();
    if (sample && ix >= 0 && iy >= 0 && ix < sample.w && iy < sample.h) {
      const p = (iy * sample.w + ix) * 4;
      const hex = rgbToHex([sample.data[p], sample.data[p + 1], sample.data[p + 2]]);
      info += ` · 原图 ${hex} α=${sample.data[p + 3]}`;
    }
  }
  $('hoverInfo').textContent = info;
  if (CS.draggingPt && !['eyedropper', 'hole'].includes(CS.editMode)) {
    applyPointClick(x, y, false, ev);
  } else {
    if (['micro','fx','eyes','anchor','grab'].includes(CS.editMode)) {
      const act = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
      const media = act ? await getActionMedia(CS.curSpec, CS.curVariant, act) : [];
      const mf = media[Math.min(CS.curFrameIdx, media.length - 1)];
      const hit = (act && mf) ? hitTestBoxes(x, y, act, mf) : null;
      $('editCanvas').style.cursor = hit ? hit.cursor : 'crosshair';
    } else {
      $('editCanvas').style.cursor = '';
    }
    if (CS.matteOpen && (CS.editMode === 'erase' || CS.editMode === 'restore')) {
      drawEditor();
    }
  }
});

let _pointerDownSeq = 0;

function clearTransientPointerDrags(ev = null) {
  _pointerDownSeq++;
  CS.draggingPt = false;
  CS.boxInteract = null;
  if (CS.editorPanDrag && (!ev || ev.pointerId === undefined || ev.pointerId === CS.editorPanDrag.id)) {
    CS.editorPanDrag = null;
    const ec = $('editCanvas');
    if (ec) ec.classList.remove('panning');
  }
  if (CS.seatPanDrag && (!ev || ev.pointerId === undefined || ev.pointerId === CS.seatPanDrag.id)) {
    CS.seatPanDrag = null;
    const sc = $('seatCanvas');
    if (sc) sc.classList.remove('panning');
  }
}

window.addEventListener('pointercancel', ev => clearTransientPointerDrags(ev));
window.addEventListener('lostpointercapture', ev => clearTransientPointerDrags(ev));

$('editCanvas').addEventListener('pointerleave', () => {
  CS.lastHoverPt = null;
  $('editCanvas').style.cursor = '';
  if (CS.matteOpen && (CS.editMode === 'erase' || CS.editMode === 'restore')) drawEditor();
});

$('editCanvas').addEventListener('contextmenu', ev => {
  if (!CS.matteOpen || !CS.matteState.seeds.length) return;
  ev.preventDefault();
  const [x, y] = eventToImgPt(ev);
  const thresh = 14 / editorK();
  let bestIdx = -1, bestDist = thresh * thresh;
  CS.matteState.seeds.forEach((s, i) => {
    const sx = Array.isArray(s) ? s[0] : s.x;
    const sy = Array.isArray(s) ? s[1] : s.y;
    const d2 = (sx - x) * (sx - x) + (sy - y) * (sy - y);
    if (d2 <= bestDist) { bestDist = d2; bestIdx = i; }
  });
  if (bestIdx >= 0) {
    CS.matteState.seeds.splice(bestIdx, 1);
    bumpMattePreview();
    recordHistory('移除镂空点');
    setToast('已移除该镂空点');
  }
});

export async function handleGlobalPointerUp(ev = null) {
  const wasDragging = CS.draggingPt;
  const hadStroke = !!CS.curStroke;
  const inter = CS.boxInteract;
  CS.curStroke = null;
  clearTransientPointerDrags(ev);
  if (hadStroke) {
    recordHistory('抠图涂抹');
  }
  if (inter) {
    if (inter.op === 'create') {
      await finishBoxCreate(inter);
    } else if (inter.changed) {
      CS.previewBlinkCache = { key: '', canvas: null };
      syncMicroInputs();
      updateExportBox();
      drawEditor();
      drawPreviews();
      markDirtyAndScheduleAutoSave({ historyKey: 'edit_box' });
    }
  }
  if (wasDragging && ['anchor', 'grab'].includes(CS.editMode) && CS.autoSaveEnabled && canAutoSaveNow() && isDirty()) {
    saveAllChanges({ manual: false, silent: true });
  }
}

window.addEventListener('pointerup', ev => { handleGlobalPointerUp(ev); });

// 拖框结束：写入新建的微动区域 / 眼睛范围
export async function finishBoxCreate(drag) {
  const act = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
  if (!act || !drag) return;
  const media = await getActionMedia(CS.curSpec, CS.curVariant, act);
  const mf = media[Math.min(CS.curFrameIdx, media.length - 1)];
  if (!mf) return;
  const v = CS.editorView;
  const rotDeg = v ? (Number(v.rot) || 0) : 0;
  let x0, y0, x1, y1, boxAngle = 0;
  if (rotDeg && Number.isFinite(drag.cx0) && Number.isFinite(drag.cx1)) {
    const ccx = (drag.cx0 + drag.cx1) * 0.5;
    const ccy = (drag.cy0 + drag.cy1) * 0.5;
    const [icx, icy] = canvasToImgPt(ccx, ccy);
    const w = Math.abs(drag.cx1 - drag.cx0) / Math.max(1e-6, editorK());
    const h = Math.abs(drag.cy1 - drag.cy0) / Math.max(1e-6, editorK());
    x0 = clamp(icx - w * 0.5, -mf.w * 3, mf.w * 4);
    x1 = clamp(icx + w * 0.5, -mf.w * 3, mf.w * 4);
    y0 = clamp(icy - h * 0.5, -mf.h * 3, mf.h * 4);
    y1 = clamp(icy + h * 0.5, -mf.h * 3, mf.h * 4);
    boxAngle = Math.round(((v.flipX ^ v.flipY) ? rotDeg : -rotDeg) * 10) / 10;
  } else {
    x0 = clamp(Math.min(drag.x0, drag.x1), -mf.w * 3, mf.w * 4);
    y0 = clamp(Math.min(drag.y0, drag.y1), -mf.h * 3, mf.h * 4);
    x1 = clamp(Math.max(drag.x0, drag.x1), -mf.w * 3, mf.w * 4);
    y1 = clamp(Math.max(drag.y0, drag.y1), -mf.h * 3, mf.h * 4);
  }
  if (x1 - x0 < 4 || y1 - y0 < 4) {
    setToast('框太小了，请重新拖一个范围', true);
    drawEditor();
    return;
  }
  act.userEdited = true;
  if (drag.mode === 'micro' || drag.mode === 'fx') {
    const slot = ensureEditableMicroCfg(act, CS.curFrameIdx);
    if (!slot.regions.length) slot.regions = [];
    if (slot.regions.length >= 16) { setToast('微动选区最多 16 个', true); drawEditor(); return; }
    const uiMode = $('microMode') ? $('microMode').value : '';
    const prevReg = slot.regions[slot.regions.length - 1] || {};
    // 建框类型必须属于当前页签分组：下拉残留另一组/未知值时回退本组默认，不串组
    let newMode = uiMode || prevReg.mode || slot.mode || 'sway';
    if (drag.mode === 'fx' ? !isMicroFxMode(newMode) : isMicroFxMode(newMode)) {
      newMode = drag.mode === 'fx' ? 'scratch' : 'sway';
    }
    const newTrigger = isMicroFxMode(newMode)
      ? (($('chkMicroAlwaysOn') && $('chkMicroAlwaysOn').checked) ? 'always'
        : (($('fxTrigger') && isFxTrigger($('fxTrigger').value) && uiMode === newMode)
          ? $('fxTrigger').value : defaultFxTrigger(newMode))) : null;
    slot.regions.push({ enabled: true, mode: newMode,
      ...(newTrigger ? { trigger: newTrigger, alwaysOn: newTrigger === 'always' } : {}),
      amp: clamp(Number($('microAmp')?.value) || prevReg.amp || slot.amp || 6, 0.5, 200),
      period: clamp(Number($('microPeriod')?.value) || prevReg.period || slot.period || 3, 0.3, 30), angle: boxAngle,
      box: [Math.round((x0 / mf.w) * 1000) / 1000, Math.round((y0 / mf.h) * 1000) / 1000,
        Math.round((x1 / mf.w) * 1000) / 1000, Math.round((y1 / mf.h) * 1000) / 1000] });
    slot.enabled = true;
    syncMicroCompat(slot);
    CS.selectedBox = { kind: 'micro', index: slot.regions.length - 1 };
    setToast(`已添加${drag.mode === 'fx' ? '特效' : '微动'}选区 ${slot.regions.length}，可继续拖框添加或拖动角点缩放/旋转`);
  } else {
    const list = ensureEditableEyeList(act, CS.curFrameIdx);
    if (list.length >= MAX_EYE_BOXES) {
      setToast(`眼睛选区最多 ${MAX_EYE_BOXES} 个`, true);
      drawEditor();
      return;
    }
    const rawGrp = $('eyeGroupSelect') ? Number($('eyeGroupSelect').value) : 0;
    const grp = nextAutoEyeGroup(list, rawGrp);
    if ($('eyeGroupSelect')) $('eyeGroupSelect').value = String(grp);
    const rect = [Math.round(x0), Math.round(y0), Math.round(x1), Math.round(y1)];
    if (grp > 0) rect.push(boxAngle || 0, grp);
    else if (boxAngle) rect.push(boxAngle);
    list.push(rect);
    CS.selectedBox = { kind: 'eye', index: list.length - 1 };
    CS.previewBlinkCache = { key: '', canvas: null };
    const grpCount = list.filter(b => eyeBoxGroup(b) === grp).length;
    const nextHint = grpCount >= 2 && grp + 1 < MAX_EYE_GROUPS
      ? `；当前组已满 2 只眼，继续添加将自动切换至组 ${grp + 2}`
      : '；可继续拖框添加更多眼睛或切换眼组实现异步眨眼';
    setToast(`已添加眼 ${list.length}（组 ${grp + 1}）${nextHint}`);
  }
  syncMicroInputs();
  updateExportBox();
  drawEditor();
  drawPreviews();
  markDirtyAndScheduleAutoSave();
}

$('canvasWrap').addEventListener('wheel', ev => {
  if (!CS.curSpec) return;
  ev.preventDefault();
  const factor = ev.deltaY < 0 ? 1.12 : 1 / 1.12;
  setZoom(CS.zoom * factor, { clientX: ev.clientX, clientY: ev.clientY });
}, { passive: false });

$('btnZoomFit').onclick = () => fitZoomToView();
$('btnZoom100').onclick = () => setZoom(1);
$('btnZoomOut').onclick = () => setZoom(CS.zoom / 1.25);
$('btnZoomIn').onclick = () => setZoom(CS.zoom * 1.25);
$('zoomRange').oninput = () => setZoom(parseFloat($('zoomRange').value) / 100);
$('inZoomPct').onchange = () => setZoom((parseFloat($('inZoomPct').value) || 100) / 100);

for (const [id, key] of [['cW', 'width'], ['cH', 'height'], ['cAx', 'anchorX'], ['cAy', 'anchorY'], ['cHead', 'headTopY'], ['cFeet', 'feetY']]) {
  $(id).addEventListener('input', () => {
    const v = parseInt($(id).value, 10);
    if (!Number.isFinite(v)) return;
    CS.curSpec.canvas[key] = v;
    $('canvasBadge').textContent = `${CS.curSpec.canvas.width}×${CS.curSpec.canvas.height}`;
    scheduleDraw({ editor: false });
    markDirtyAndScheduleAutoSave({ historyKey: `canvas_${key}` });
  });
  $(id).addEventListener('change', () => {
    if (CS.autoSaveEnabled && canAutoSaveNow() && isDirty()) saveAllChanges({ manual: false, silent: true });
  });
}

$('inAx').addEventListener('input', () => {
  const v = parseInt($('inAx').value, 10);
  const act = CS.curSpec.actionMap.get(CS.curActId);
  if (!Number.isFinite(v) || !act) return;
  if (CS.editMode === 'grab') {
    const cur = effectiveGrabPoint(act) || { x: 0, y: 0 };
    setWritableGrabPoint(act, { x: v, y: cur.y });
  } else {
    ensureWritableFrameParams(act, act.frames.length <= 1 ? 0 : CS.curFrameIdx).ax = v;
  }
  refreshListRow(CS.curActId); scheduleDraw(); markDirtyAndScheduleAutoSave({ historyKey: 'in_ax' });
});
$('inAx').addEventListener('change', () => {
  if (CS.autoSaveEnabled && canAutoSaveNow() && isDirty()) saveAllChanges({ manual: false, silent: true });
});

$('inAy').addEventListener('input', () => {
  const v = parseInt($('inAy').value, 10);
  const act = CS.curSpec.actionMap.get(CS.curActId);
  if (!Number.isFinite(v) || !act) return;
  if (CS.editMode === 'grab') {
    const cur = effectiveGrabPoint(act) || { x: 0, y: 0 };
    setWritableGrabPoint(act, { x: cur.x, y: v });
  } else {
    ensureWritableFrameParams(act, act.frames.length <= 1 ? 0 : CS.curFrameIdx).ay = v;
  }
  refreshListRow(CS.curActId); scheduleDraw(); markDirtyAndScheduleAutoSave({ historyKey: 'in_ay' });
});
$('inAy').addEventListener('change', () => {
  if (CS.autoSaveEnabled && canAutoSaveNow() && isDirty()) saveAllChanges({ manual: false, silent: true });
});

export function setBodyScale(val, { syncNumberInput = true } = {}) {
  const v = clamp(Math.round(val * 100) / 100, 0.01, 20);
  const act = CS.curSpec.actionMap.get(CS.curActId);
  if (!act) return;
  // 多帧动作（含拆帧后的多帧 WebP / GIF）调体型 s 时等比缩放本动作全部帧，避免预览仅当前帧变化；
  // 跨坐标系帧的 s 本就不同，不能把同一原始值写进全部帧，否则会冲掉同步时的换算比例
  const frameCount = Math.max(1, Array.isArray(act.frames) ? act.frames.length : 1);
  const curIdx = frameCount <= 1 ? 0 : clamp(CS.curFrameIdx || 0, 0, frameCount - 1);
  // 作用域：'all' 全部帧等比（默认）；'frame' 只调当前帧。单帧动作两者等价
  const frameOnly = frameCount > 1 && CS.scaleScope === 'frame';
  if (frameOnly) {
    ensureWritableFrameParams(act, curIdx).s = v;
  } else {
    const oldScales = Array.from({ length: frameCount }, (_, i) => effectiveFrameParams(act, i).s);
    const curS = oldScales[curIdx];
    const ratio = Number.isFinite(curS) && curS > 0 ? v / curS : null;
    for (let i = 0; i < frameCount; i++) {
      const oldS = oldScales[i];
      ensureWritableFrameParams(act, i).s = ratio !== null && Number.isFinite(oldS) && oldS > 0
        ? clamp(Math.round(oldS * ratio * 10000) / 10000, 0.01, 20)
        : v;
    }
  }
  if (syncNumberInput) $('inS').value = v.toFixed(2);
  $('inSRange').value = clamp(v, 0.02, 8);
  refreshListRow(CS.curActId);
  if (frameCount > 1) refreshFrameSelectorUI(act);
  scheduleDraw();
  // 两种作用域用不同 historyKey，避免撤销合并串扰
  markDirtyAndScheduleAutoSave({ historyKey: frameOnly ? 'body_s_frame' : 'body_s_all' });
}

$('inS').addEventListener('input', () => {
  const v = parseFloat($('inS').value);
  if (Number.isFinite(v) && v >= 0.01 && v <= 20) {
    setBodyScale(v, { syncNumberInput: false });
  }
});
export const commitBodyScaleInput = () => {
  const act = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
  const v = parseFloat($('inS').value);
  if (Number.isFinite(v)) {
    setBodyScale(v, { syncNumberInput: true });
  } else if (act) {
    const f = effectiveFrameParams(act, CS.curFrameIdx);
    $('inS').value = (Number.isFinite(f.s) ? f.s : 1).toFixed(2);
  }
  if (CS.autoSaveEnabled && canAutoSaveNow() && isDirty()) saveAllChanges({ manual: false, silent: true });
};
$('inS').addEventListener('change', commitBodyScaleInput);
$('inS').addEventListener('blur', commitBodyScaleInput);

$('inSRange').addEventListener('input', () => {
  const v = parseFloat($('inSRange').value);
  if (Number.isFinite(v)) setBodyScale(v, { syncNumberInput: true });
});
$('inSRange').addEventListener('change', () => {
  if (CS.autoSaveEnabled && canAutoSaveNow() && isDirty()) saveAllChanges({ manual: false, silent: true });
});

export function setScaleScope(scope) {
  CS.scaleScope = scope === 'frame' ? 'frame' : 'all';
  const act = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
  updateScaleScopeUI(act);
}
if ($('btnScaleAll')) $('btnScaleAll').onclick = () => setScaleScope('all');
if ($('btnScaleFrame')) $('btnScaleFrame').onclick = () => setScaleScope('frame');
if ($('btnSyncScaleAll')) $('btnSyncScaleAll').onclick = async () => {
  const act = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
  if (!act || !Array.isArray(act.frames) || act.frames.length <= 1) return;
  const media = await getActionMedia(CS.curSpec, CS.curVariant, act);
  const sizeByFrameIdx = new Map();
  for (let mi = 0; mi < media.length; mi++) {
    const item = media[mi];
    const fi = Number.isInteger(item && item.sourceFrameIdx) ? item.sourceFrameIdx : mi;
    if (!sizeByFrameIdx.has(fi) && item && item.w > 0 && item.h > 0) sizeByFrameIdx.set(fi, { w: item.w, h: item.h });
  }
  const srcIdx = resolveFrameCoordIdx(media, CS.curFrameIdx, act.frames.length);
  const srcS = effectiveFrameParams(act, srcIdx).s;
  if (!Number.isFinite(srcS) || srcS <= 0) { setToast('当前帧暂无有效显示尺寸可同步', true); return; }
  const srcSize = sizeByFrameIdx.get(srcIdx) || null;
  openConfirmDialog({
    title: '确认同步尺寸到全部帧',
    html: `将把当前帧（第 <b>${srcIdx + 1}</b> 帧）的显示尺寸 <b>${srcS}</b> 同步到「<b>${escHtml(act.label || act.id)}</b>」的全部 <b>${act.frames.length}</b> 帧（跨坐标系自动换算，不动锚点）。确定吗？`,
    onConfirm: async () => {
      for (let i = 0; i < act.frames.length; i++) {
        const syncedS = computeSyncedFrameParams({ s: srcS }, srcSize, sizeByFrameIdx.get(i) || srcSize).s;
        if (syncedS !== null) ensureWritableFrameParams(act, i).s = syncedS;
      }
      markDirtyAndScheduleAutoSave({ historyKey: 'body_s_sync' });
      refreshListRow(CS.curActId); refreshFrameSelectorUI(act);
      await syncInputs(); await drawEditor(); drawPreviews();
      setToast(`已把当前帧显示尺寸同步到本动作全部 ${act.frames.length} 帧`);
    }
  });
};

export function applyImgTransform(patch) {
  const act = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
  if (!act) return;
  const coordIdx = clamp(CS.curFrameIdx || 0, 0, Math.max(0, act.frames.length - 1));
  const cur = effectiveFrameParams(act, coordIdx);
  const slot = ensureWritableFrameParams(act, coordIdx);
  if ('rot' in patch) slot.rot = normDeg(patch.rot);
  // 镜像按当前状态（当前锚点水平/垂直方向）翻转：flip 变化时旋转角同步取反，
  // 角度输入框随下方回写实时变更；锚点 ax/ay 不动
  let mirrored = null;
  if ('flipX' in patch && !!patch.flipX !== !!cur.flipX) mirrored = mirrorFrameTransform(cur, 'x');
  if ('flipY' in patch && !!patch.flipY !== !!cur.flipY) mirrored = mirrorFrameTransform(mirrored || cur, 'y');
  if (mirrored) {
    slot.rot = mirrored.rot;
    slot.flipX = mirrored.flipX;
    slot.flipY = mirrored.flipY;
  } else {
    if ('flipX' in patch) slot.flipX = !!patch.flipX;
    if ('flipY' in patch) slot.flipY = !!patch.flipY;
  }
  const eff = effectiveFrameParams(act, coordIdx);
  if ($('inImgRot')) $('inImgRot').value = String(Math.round(Number(eff.rot) || 0));
  if ($('chkFlipX')) $('chkFlipX').checked = !!eff.flipX;
  if ($('chkFlipY')) $('chkFlipY').checked = !!eff.flipY;
  refreshListRow(CS.curActId);
  updateExportBox(); scheduleDraw();
  markDirtyAndScheduleAutoSave({ historyKey: 'img_transform' });
}
if ($('inImgRot')) $('inImgRot').addEventListener('change', () => applyImgTransform({ rot: parseFloat($('inImgRot').value) || 0 }));
if ($('btnRotL')) $('btnRotL').onclick = () => { const f = effectiveFrameParams(CS.curSpec.actionMap.get(CS.curActId), CS.curFrameIdx); applyImgTransform({ rot: (Number(f.rot) || 0) - 90 }); };
if ($('btnRotR')) $('btnRotR').onclick = () => { const f = effectiveFrameParams(CS.curSpec.actionMap.get(CS.curActId), CS.curFrameIdx); applyImgTransform({ rot: (Number(f.rot) || 0) + 90 }); };
if ($('chkFlipX')) $('chkFlipX').addEventListener('change', () => applyImgTransform({ flipX: $('chkFlipX').checked }));
if ($('chkFlipY')) $('chkFlipY').addEventListener('change', () => applyImgTransform({ flipY: $('chkFlipY').checked }));
if ($('inActLabel')) $('inActLabel').addEventListener('change', () => {
  const act = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
  const v = $('inActLabel').value.trim();
  if (!act || !v) { if (act) $('inActLabel').value = act.label; return; }
  act.label = v; act.userEdited = true;
  renderActionList(); updateExportBox(); drawPreviews();
  markDirtyAndScheduleAutoSave();
  setToast(`动作名称已改为「${v}」`);
});
export async function renameCurrentFrameFile() {
  const act = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
  if (!act) return;
  const fr = act.frames[Math.min(CS.curFrameIdx, act.frames.length - 1)];
  if (!fr) return;
  const oldRel = effectiveFrameFile(act, CS.curFrameIdx);
  const oldName = String(oldRel).split('/').pop();
  const ext = (oldName.match(/\.[^.]+$/) || ['.png'])[0].toLowerCase();
  let newName = $('inFrameFile').value.trim().replace(/[\\/:*?"<>|]/g, '_');
  if (!newName) return setToast('文件名不能为空', true);
  if (!/\.[^.]+$/.test(newName)) newName += ext;
  if (!newName.toLowerCase().endsWith(ext)) return setToast(`请保持扩展名 ${ext}（改格式请用替换图片）`, true);
  if (newName === oldName) return;
  const dir = String(oldRel).includes('/') ? String(oldRel).slice(0, String(oldRel).lastIndexOf('/') + 1) : '';
  let newRel = dir + newName;
  const clash = CS.curSpec.actions.some(a => a.frames.some(x => x.file.toLowerCase() === newRel.toLowerCase() && x.file !== oldRel));
  if (clash) return setToast('已有同名图片文件，请换一个名字', true);
  // 取得图片字节写入新路径，避免只改引用导致文件丢失（原装素材不删原文件）
  let bytes = null;
  let generatedPng = false;
  if (CS.curSpec.rawFileMap instanceof Map && CS.curSpec.rawFileMap.get(oldRel)) bytes = CS.curSpec.rawFileMap.get(oldRel);
  if (!bytes && pendingRawBlobs.has(oldRel)) bytes = pendingRawBlobs.get(oldRel);
  if (!bytes) {
    const media = await getActionMedia(CS.curSpec, CS.curVariant, act);
    const mf = media[Math.min(CS.curFrameIdx, media.length - 1)];
    if (mf) { bytes = await canvasToPngBytes(sourceToCanvas(mf.source)); generatedPng = true; }
  }
  if (!bytes) return setToast('无法读取当前图片，未改名', true);
  if (generatedPng && ext !== '.png') {
    // 只能取得解码后像素时写 PNG 并同步改扩展名，避免 PNG 内容冒充 webp/jpg
    newName = newName.slice(0, newName.length - ext.length) + '.png';
    newRel = dir + newName;
  }
  const diskNew = resolveDiskRelPath(CS.curSpec, CS.curVariant, newRel);
  if (!(CS.curSpec.blobMap instanceof Map)) CS.curSpec.blobMap = new Map();
  const url = URL.createObjectURL(new Blob([bytes]));
  setBlobMapUrl(CS.curSpec.blobMap, diskNew !== newRel ? [newRel, newRel.toLowerCase(), diskNew, diskNew.toLowerCase()] : [newRel, newRel.toLowerCase()], url);
  if (CS.curSpec.rawFileMap instanceof Map) CS.curSpec.rawFileMap.set(newRel, bytes);
  if (CS.curSpec.installed || CS.curSpec.builtin) pendingRawBlobs.set(CS.curSpec.builtin ? newRel : diskNew, bytes);
  const edited = editedAssets.get(assetKey(CS.curVariant, oldRel));
  if (edited) { editedAssets.delete(assetKey(CS.curVariant, oldRel)); editedAssets.set(assetKey(CS.curVariant, newRel), edited); }
  for (const a of CS.curSpec.actions) {
    for (const x of a.frames) if (x.file === oldRel) x.file = newRel;
    if (a.blink && a.blink.closedFile === oldRel) a.blink.closedFile = newRel;
    if (a.projectile && a.projectile.file === oldRel) a.projectile.file = newRel;
    if (a.skinOverrides && typeof a.skinOverrides === 'object') {
      for (const ov of Object.values(a.skinOverrides)) {
        if (!ov || typeof ov !== 'object') continue;
        if (ov.file === oldRel) ov.file = newRel;
        if (Array.isArray(ov.frames)) for (const ofr of ov.frames) if (ofr && ofr.file === oldRel) ofr.file = newRel;
        if (ov.blink && ov.blink.closedFile === oldRel) ov.blink.closedFile = newRel;
        if (ov.projectile && ov.projectile.file === oldRel) ov.projectile.file = newRel;
      }
    }
  }
  if (CS.curSpec.avatar === oldRel) CS.curSpec.avatar = newRel;
  act.userEdited = true;
  mediaCache.clear();
  renderActionList(); updateExportBox(); await drawEditor(); drawPreviews();
  markDirtyAndScheduleAutoSave();
  setToast(`图片文件名已改为 ${newName}`);
}
if ($('btnRenameFrameFile')) $('btnRenameFrameFile').onclick = () => renameCurrentFrameFile();
if ($('inFrameFile')) $('inFrameFile').addEventListener('keydown', e => { if (e.key === 'Enter') renameCurrentFrameFile(); });
// 眨眼素材：默认素材 / 自定义闭眼图；预览默认开
if ($('chkBlinkPreview')) $('chkBlinkPreview').addEventListener('change', () => {
  CS.blinkPreviewOn = $('chkBlinkPreview').checked;
  CS.previewBlinkCache = { key: '', canvas: null };
  drawPreviews();
});
if ($('btnPickClosed')) $('btnPickClosed').onclick = () => $('inClosedImg').click();
if ($('inClosedImg')) $('inClosedImg').onchange = async e => {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  const act = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
  if (!file || !act) return;
  const proxy = await normalizeUploadedStaticProxy(file);
  const rel = `actions/${act.id}_closed${proxy.ext}`;
  const bytes = proxy.bytes;
  if (!(CS.curSpec.blobMap instanceof Map)) CS.curSpec.blobMap = new Map();
  setBlobMapUrl(CS.curSpec.blobMap, [rel, rel.toLowerCase()], proxy.url);
  if (CS.curSpec.rawFileMap instanceof Map) CS.curSpec.rawFileMap.set(rel, bytes);
  if (CS.curSpec.installed || CS.curSpec.builtin) pendingRawBlobs.set(rel, bytes);
  const ov = variantOverride(act, true);
  const prev = ov.blink && typeof ov.blink === 'object' ? ov.blink : {};
  ov.blink = { ...prev, mode: 'frame', closedFile: rel, source: 'custom', preview: CS.blinkPreviewOn, userEdited: true };
  CS.previewBlinkCache = { key: '', canvas: null };
  syncMicroInputs(); updateExportBox(); drawPreviews();
  if ($('actionPropsModal') && !$('actionPropsModal').hidden) refreshActionPropsMediaUI();
  markDirtyAndScheduleAutoSave();
  setToast('已设置自定义眨眼素材');
};
if ($('btnDefaultClosed')) $('btnDefaultClosed').onclick = () => {
  const act = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
  if (!act) return;
  const ov = variantOverride(act, true);
  const prev = ov.blink && typeof ov.blink === 'object' ? ov.blink : {};
  ov.blink = { ...prev, mode: 'auto', source: 'default', preview: CS.blinkPreviewOn, userEdited: true };
  delete ov.blink.closedFile;
  CS.previewBlinkCache = { key: '', canvas: null };
  syncMicroInputs(); updateExportBox(); drawPreviews();
  markDirtyAndScheduleAutoSave();
  setToast('已恢复默认眨眼素材');
};
// 预览视图缩放
export function syncPreviewZoomUI() {
  if ($('prevZoomLabel')) $('prevZoomLabel').textContent = CS.previewFit ? '适应' : `${Math.round(CS.previewZoom * 100)}%`;
  if ($('btnPrevFit')) $('btnPrevFit').classList.toggle('active', CS.previewFit);
}
export function capturePreviewZoomAnchor(clientX, clientY) {
  const seatC = $('seatCanvas');
  if (!seatC || !CS.lastPreviewGeom) return;
  const g0 = CS.lastPreviewGeom;
  const r0 = seatC.getBoundingClientRect();
  if (r0.width <= 0 || r0.height <= 0) return;
  const dispK0 = r0.width / Math.max(1, g0.rawPW);
  CS.pendingPrevZoomAnchor = {
    wx: ((clientX - r0.left) / Math.max(1e-6, dispK0) - g0.ox) / Math.max(1e-6, g0.scale),
    wy: ((clientY - r0.top) / Math.max(1e-6, dispK0) - g0.oy) / Math.max(1e-6, g0.scale),
    clientX,
    clientY
  };
}
export function currentPreviewEffZoom() {
  const cv = CS.curSpec && CS.curSpec.canvas;
  return (CS.previewFit && CS.lastPreviewScale > 0 && cv) ? CS.lastPreviewScale * cv.width / 380 : CS.previewZoom;
}
export function zoomPreviewByBtn(mult) {
  const eff = currentPreviewEffZoom();
  CS.previewFit = false;
  CS.previewZoom = clamp(eff * mult, 0.2, MAX_PREVIEW_ZOOM);
  const ratio = CS.previewZoom / Math.max(1e-6, eff);
  CS.seatCam.panX *= ratio;
  CS.seatCam.panY *= ratio;
  syncPreviewZoomUI();
  drawPreviews();
}
if ($('btnPrevFit')) $('btnPrevFit').onclick = () => { CS.pendingPrevZoomAnchor = null; CS.previewFit = true; CS.previewZoom = 1; CS.seatCam.panX = 0; CS.seatCam.panY = 0; syncPreviewZoomUI(); drawPreviews(); };
if ($('btnPrevIn')) $('btnPrevIn').onclick = () => zoomPreviewByBtn(1.25);
if ($('btnPrevOut')) $('btnPrevOut').onclick = () => zoomPreviewByBtn(1 / 1.25);
// 预览滚轮缩放：以鼠标位置为精确世界坐标中心（抗并发/动画帧竞争，且不因 padding 或负向居中偏移）
{
  const seatC = $('seatCanvas');
  const body = seatC && seatC.parentElement;
  if (seatC && body) {
    body.addEventListener('wheel', ev => {
      if (!CS.curSpec || CS.previewTab !== 'seat') return;
      ev.preventDefault();
      const effZoom = currentPreviewEffZoom();
      const factor = ev.deltaY < 0 ? 1.12 : 1 / 1.12;
      const next = clamp(effZoom * factor, 0.2, MAX_PREVIEW_ZOOM);
      if (Math.abs(next - effZoom) < 1e-6 && !CS.previewFit) return;
      const sr = seatC.getBoundingClientRect();
      const sx = ev.clientX - sr.left;
      const sy = ev.clientY - sr.top;
      const dx = sx - sr.width * 0.5;
      const dy = sy - sr.height * 0.5;
      const ratio = next / Math.max(1e-6, effZoom);
      CS.seatCam.panX = dx - (dx - CS.seatCam.panX) * ratio;
      CS.seatCam.panY = dy - (dy - CS.seatCam.panY) * ratio;
      CS.previewFit = false;
      CS.previewZoom = next;
      syncPreviewZoomUI();
      drawSeatPreview();
    }, { passive: false });
    seatC.addEventListener('pointerdown', ev => {
      if (ev.button !== 0 && ev.button !== 1) return;
      ev.preventDefault();
      CS.seatPanDrag = { id: ev.pointerId, sx: ev.clientX, sy: ev.clientY, px: CS.seatCam.panX, py: CS.seatCam.panY };
      seatC.classList.add('panning');
      seatC.setPointerCapture(ev.pointerId);
    });
    seatC.addEventListener('pointermove', ev => {
      if (!CS.seatPanDrag || ev.pointerId !== CS.seatPanDrag.id) return;
      CS.seatCam.panX = CS.seatPanDrag.px + (ev.clientX - CS.seatPanDrag.sx);
      CS.seatCam.panY = CS.seatPanDrag.py + (ev.clientY - CS.seatPanDrag.sy);
      drawSeatPreview();
    });
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(() => {
        if (!CS.curSpec) return;
        drawEditor();
        if (CS.previewTab === 'seat') drawSeatPreview();
      });
      if ($('canvasWrap')) ro.observe($('canvasWrap'));
      ro.observe(body);
    }
  }
}

$('btnAutoFitOne').onclick = async () => {
  const act = CS.curSpec.actionMap.get(CS.curActId);
  if (!act) return;
  const media = await getActionMedia(CS.curSpec, CS.curVariant, act);
  const mf = media[Math.min(CS.curFrameIdx, media.length - 1)];
  if (!mf) return;
  const fit = computeAutoFit(mf.source, CS.curSpec.canvas);
  const f = ensureWritableFrameParams(act, clamp(CS.curFrameIdx || 0, 0, Math.max(0, act.frames.length - 1)));
  f.ax = fit.ax; f.ay = fit.ay; f.s = fit.s;
  await syncInputs(); refreshListRow(CS.curActId); await drawEditor(); drawPreviews();
  markDirtyAndScheduleAutoSave();
  setToast(`已当前帧适配「${act.label}」第 ${CS.curFrameIdx + 1} 帧：s=${fit.s.toFixed(2)}, 锚点=(${fit.ax}, ${fit.ay})`);
};

$('btnAutoFitAll').onclick = async () => {
  // 只适配当前动作的全部帧，不动其他动作（先生纠正：全部适配≠所有动作）
  const act = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
  if (!act) return;
  const media = await getActionMedia(CS.curSpec, CS.curVariant, act, false);
  for (let i = 0; i < act.frames.length; i++) {
    const mf = media[Math.min(i, media.length - 1)];
    if (!mf) continue;
    const fit = computeAutoFit(mf.source, CS.curSpec.canvas);
    const slot = ensureWritableFrameParams(act, i);
    slot.ax = fit.ax;
    slot.ay = fit.ay;
    slot.s = fit.s;
  }
  refreshListRow(CS.curActId); refreshFrameSelectorUI(act);
  await syncInputs(); await drawEditor(); drawPreviews();
  markDirtyAndScheduleAutoSave({ historyKey: 'autofit_action_frames' });
  setToast(`已为「${act.label}」全部 ${act.frames.length} 帧自动匹配最佳大小与落脚点`);
};

const positionMatteBar = () => {
  const bar = $('matteBar');
  const sub = $('editorSubbar');
  if (bar && sub) bar.style.top = (sub.offsetHeight + 6) + 'px';
};
$('btnToggleMatte').onclick = async () => {
  CS.matteOpen = !CS.matteOpen;
  $('matteBar').hidden = !CS.matteOpen;
  if (CS.matteOpen) positionMatteBar();
  $('btnToggleMatte').classList.toggle('active', CS.matteOpen);
  if (CS.matteOpen) {
    const act = CS.curSpec.actionMap.get(CS.curActId);
    const rawList = act ? await getRawActionMedia(CS.curSpec, CS.curVariant, act) : [];
    const mf = rawList[Math.min(CS.curFrameIdx, rawList.length - 1)];
    loadMatteStateForCurrentFrame(mf ? mf.source : null, true);
    if (CS.matteState.previewActive) {
      CS.matteVersion++;
      CS.mattePreviewCache = { key: '', canvas: null };
    }
    await drawEditor();
    drawPreviews();
  } else {
    CS.compareOriginal = false;
    if (['eyedropper', 'hole', 'erase', 'restore'].includes(CS.editMode)) setEditMode('anchor');
    syncMatteStatusBadge();
    await drawEditor();
    drawPreviews();
  }
};

$('matteMode').onchange = () => { CS.matteState.mode = $('matteMode').value; bumpMattePreview(); };
$('matteEdges').onchange = () => { CS.matteState.includeEdges = $('matteEdges').checked; bumpMattePreview(); };
$('matteColor').oninput = () => {
  CS.matteState.color = hexToRgb($('matteColor').value);
  CS.matteState.includeEdges = true;
  bumpMattePreview();
};
$('modeEyedropper').onclick = () => setEditMode(CS.editMode === 'eyedropper' ? 'anchor' : 'eyedropper');
$('modeHole').onclick = () => setEditMode(CS.editMode === 'hole' ? 'anchor' : 'hole');
$('modeErase').onclick = () => setEditMode(CS.editMode === 'erase' ? 'anchor' : 'erase');
$('modeRestore').onclick = () => setEditMode(CS.editMode === 'restore' ? 'anchor' : 'restore');
$('matteBrush').oninput = () => {
  CS.brushSize = Number($('matteBrush').value) || 18;
  $('matteBrushVal').textContent = `${CS.brushSize}px`;
  if (CS.editMode === 'erase' || CS.editMode === 'restore') drawEditor();
};

$('btnSampleBg').onclick = async () => {
  const act = CS.curSpec.actionMap.get(CS.curActId);
  const rawList = act ? await getRawActionMedia(CS.curSpec, CS.curVariant, act) : [];
  const mf = rawList[Math.min(CS.curFrameIdx, rawList.length - 1)];
  if (!mf) return;
  const bg = analyzeBackground(mf.source);
  CS.matteState.color = bg.color;
  CS.matteState.includeEdges = bg.hasOpaqueBg;
  bumpMattePreview();
  if (!bg.hasOpaqueBg) {
    setToast('四周已是透明底：已关闭「去除边缘底色」，仅保留点选镂空与边缘修整');
  } else {
    setToast(`已自动采样背景色 rgb(${bg.color.join(', ')})`);
  }
};
$('btnBgWhite').onclick = () => { CS.matteState.color = [255, 255, 255]; CS.matteState.includeEdges = true; bumpMattePreview(); };
$('btnBgGreen').onclick = () => { CS.matteState.color = [0, 255, 0]; CS.matteState.includeEdges = true; bumpMattePreview(); };

$('btnMatteUndo').onclick = () => {
  const lastType = CS.matteState.undoStack.pop();
  if (!lastType) return;
  if (lastType === 'seed') CS.matteState.seeds.pop();
  else if (lastType === 'stroke') CS.matteState.strokes.pop();
  bumpMattePreview();
};

$('btnClearSeeds').onclick = () => {
  CS.matteState.seeds = [];
  CS.matteState.strokes = [];
  CS.matteState.undoStack = [];
  bumpMattePreview();
};

$('matteTol').oninput = () => { CS.matteState.tolerance = Number($('matteTol').value); bumpMattePreview(); };
$('matteFeather').oninput = () => { CS.matteState.feather = Number($('matteFeather').value); bumpMattePreview(); };
$('matteErode').oninput = () => { CS.matteState.erode = Number($('matteErode').value); bumpMattePreview(); };
$('matteDefringe').oninput = () => { CS.matteState.defringe = Number($('matteDefringe').value) / 100; bumpMattePreview(); };

const CAL_THEME_KEY = 'deskboy_calibrator_theme';
const CAL_BG_KEY = 'deskboy_calibrator_bg';
function applyCalibratorTheme(nextTheme, redraw = true) {
  const mode = nextTheme === 'light' ? 'light' : 'dark';
  CS.theme = mode;
  document.documentElement.dataset.theme = mode;
  const btn = $('btnThemeToggle');
  if (btn) {
    btn.textContent = mode === 'light' ? '深色' : '浅色';
    btn.title = mode === 'light' ? '切换到深色主题' : '切换到浅色主题';
  }
  try { localStorage.setItem(CAL_THEME_KEY, mode); } catch (_) {}
  if (redraw) {
    applyCanvasBgClass();
    drawEditor();
    drawPreviews();
  }
}
try {
  const savedTheme = localStorage.getItem(CAL_THEME_KEY);
  if (savedTheme === 'light' || savedTheme === 'dark') applyCalibratorTheme(savedTheme, false);
  const savedBg = localStorage.getItem(CAL_BG_KEY);
  if (savedBg && ['checker', 'theme', 'dark', 'white', 'black', 'magenta'].includes(savedBg)) {
    CS.matteBgStyle = savedBg;
    if ($('matteBgPreview')) $('matteBgPreview').value = savedBg;
    applyCanvasBgClass();
  }
} catch (_) {}
if ($('btnThemeToggle')) {
  $('btnThemeToggle').onclick = () => {
    applyCalibratorTheme(CS.theme === 'light' ? 'dark' : 'light', true);
  };
}
if ($('matteBgPreview')) {
  $('matteBgPreview').onchange = () => {
    CS.matteBgStyle = $('matteBgPreview').value || 'checker';
    try { localStorage.setItem(CAL_BG_KEY, CS.matteBgStyle); } catch (_) {}
    applyCanvasBgClass();
    drawEditor();
  };
}

$('btnMatteCompare').onclick = async () => {
  CS.compareOriginal = !CS.compareOriginal;
  syncMatteStatusBadge();
  await drawEditor();
  drawPreviews();
};

$('btnMatteApplyOne').onclick = async () => {
  const act = CS.curSpec.actionMap.get(CS.curActId);
  if (!act) return;
  try {
    const res = await applyMatteToFrame(act, CS.curFrameIdx, {
      matteOpts: CS.matteState,
      skipAutoFit: !$('matteAutoFit').checked
    });
    if (!res.ok) {
      return setToast('抠图结果全透明，已取消应用（请减小容差、关闭边缘去底或重新取色）', true);
    }
    CS.mattePreviewCache = { key: '', canvas: null };
    if (['eyedropper', 'hole', 'erase', 'restore'].includes(CS.editMode)) setEditMode('anchor');
    renderActionList();
    syncMatteControlsUI();
    await syncInputs();
    await drawEditor();
    drawPreviews();
    markDirtyAndScheduleAutoSave();
    setToast(`已将抠图结果应用到「${act.label}」（后续仍可继续调整羽化/容差覆盖）`);
  } catch (err) {
    setToast('应用抠图失败：' + (err.message || err), true);
  }
};

$('btnMatteApplyAll').onclick = () => {
  const total = CS.curSpec ? CS.curSpec.actions.length : 0;
  openConfirmDialog({
    title: '确认批量抠全部动作',
    html: `将对<b>全部 ${total} 个动作的全部帧</b>批量抠图（当前皮肤），不是只抠当前动作。确定吗？`,
    onConfirm: () => matteApplyAllActions()
  });
};
async function matteApplyAllActions() {
  let count = 0;
  let skipped = 0;
  const skipFit = !$('matteAutoFit').checked;
  const globalPreset = {
    mode: CS.matteState.mode,
    tolerance: CS.matteState.tolerance,
    feather: CS.matteState.feather,
    erode: CS.matteState.erode,
    defringe: CS.matteState.defringe
  };
  try {
    for (const act of CS.curSpec.actions) {
      let rawList = await getRawActionMedia(CS.curSpec, CS.curVariant, act);
      if (act.frames.length === 1 && rawList.length > 1) {
        rawList = await ensureExpandedGifFrames(act, CS.curVariant, rawList);
      }
      for (let i = 0; i < act.frames.length; i++) {
        const mf = rawList[Math.min(i, rawList.length - 1)];
        if (!mf) continue;
        const fk = frameKey(CS.curVariant, act.id, i);
        let frameOpts;
        if (act.id === CS.curActId && i === CS.curFrameIdx) {
          frameOpts = { ...CS.matteState };
        } else if (frameMatteMap.has(fk)) {
          frameOpts = { ...frameMatteMap.get(fk), ...globalPreset };
        } else {
          const bg = analyzeBackground(mf.source);
          frameOpts = {
            ...globalPreset,
            color: bg.color,
            includeEdges: bg.hasOpaqueBg,
            seeds: [],
            strokes: []
          };
        }
        const res = await applyMatteToFrame(act, i, { matteOpts: frameOpts, skipAutoFit: skipFit });
        if (res.ok) count++;
        else skipped++;
      }
    }
    CS.mattePreviewCache = { key: '', canvas: null };
    if (['eyedropper', 'hole', 'erase', 'restore'].includes(CS.editMode)) setEditMode('anchor');
    renderActionList();
    syncMatteControlsUI();
    await syncInputs();
    await drawEditor();
    drawPreviews();
    markDirtyAndScheduleAutoSave();
    if (skipped > 0) {
      setToast(`已完成 ${count} 帧抠图，另有 ${skipped} 帧因结果全透明已自动跳过`, count === 0);
    } else {
      setToast(`已批量完成 ${count} 帧智能抠图`);
    }
  } catch (err) {
    setToast('批量抠图失败：' + (err.message || err), true);
  }
}

$('btnMatteRestore').onclick = async () => {
  const act = CS.curSpec.actionMap.get(CS.curActId);
  if (!act) return;
  const f = effectiveFrameParams(act, CS.curFrameIdx);
  const ak = assetKey(CS.curVariant, f.file);
  const prev = editedAssets.get(ak);
  if (prev) {
    if (prev.thumbUrl) URL.revokeObjectURL(prev.thumbUrl);
    if (CS.curSpec.builtin || CS.curSpec.installed) {
      pendingDeleteAssets.add(prev.diskRelPath || resolveDiskRelPath(CS.curSpec, CS.curVariant, f.file));
    }
    editedAssets.delete(ak);
  }
  const backup = rawSourceBackup.get(ak);
  if (backup && backup.origRel && backup.origRel !== f.file && (ensurePngExt(backup.origRel) === f.file || ensureWebpExt(backup.origRel) === f.file)) {
    const oldRel = f.file;
    if (CS.curSpec.builtin || CS.curSpec.installed) {
      pendingDeleteAssets.add(resolveDiskRelPath(CS.curSpec, CS.curVariant, oldRel));
    }
    // f 可能是 effectiveFrameParams 返回的副本,必须改真实帧,
    // 否则清单仍指向已删除编辑图的 .png,保存后图片整张丢失
    if (isMultiVariantSpec()) {
      ensureWritableFrameParams(act, CS.curFrameIdx).file = backup.origRel;
    } else {
      const realFrame = act.frames[Math.min(CS.curFrameIdx, act.frames.length - 1)];
      if (realFrame) realFrame.file = backup.origRel;
      if (CS.curSpec.avatar === oldRel) CS.curSpec.avatar = backup.origRel;
    }
  }
  frameMatteMap.delete(frameKey(CS.curVariant, CS.curActId, CS.curFrameIdx));
  CS.compareOriginal = false;
  CS.curStroke = null;
  CS.mattePreviewCache = { key: '', canvas: null };

  const rawList = await getRawActionMedia(CS.curSpec, CS.curVariant, act);
  const rawItem = rawList[Math.min(CS.curFrameIdx, rawList.length - 1)];
  loadMatteStateForCurrentFrame(rawItem ? rawItem.source : null, false);

  renderActionList();
  await syncInputs();
  await drawEditor();
  drawPreviews();
  markDirtyAndScheduleAutoSave();
  setToast('已还原当前帧未抠图原图');
};

$('btnDownloadPng').onclick = async () => {
  const act = CS.curSpec.actionMap.get(CS.curActId);
  if (!act) return;
  const wasCompare = CS.compareOriginal;
  CS.compareOriginal = false;
  const media = await getActionMedia(CS.curSpec, CS.curVariant, act, true);
  CS.compareOriginal = wasCompare;
  const mf = media[Math.min(CS.curFrameIdx, media.length - 1)];
  if (!mf) return;
  try {
    const c = sourceToCanvas(mf.source);
    const bytes = await canvasToPngBytes(c);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
    a.download = `${act.id}_${CS.curFrameIdx + 1}_matted.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    setToast('已下载透明底 PNG');
  } catch (err) {
    setToast('导出 PNG 失败：' + (err.message || err), true);
  }
};

const stepFrame = delta => {
  const sel = $('frameSelect');
  if (!sel || !sel.options || sel.options.length <= 1) return;
  const total = sel.options.length;
  const next = ((CS.curFrameIdx || 0) + delta + total) % total;
  sel.value = String(next);
  sel.onchange();
};
if ($('btnPrevFrame')) $('btnPrevFrame').onclick = () => stepFrame(-1);
if ($('btnNextFrame')) $('btnNextFrame').onclick = () => stepFrame(1);

$('frameSelect').onchange = async () => {
  CS.curFrameIdx = parseInt($('frameSelect').value, 10) || 0;
  CS.compareOriginal = false;
  CS.curStroke = null;
  CS.hoverSample = { key: '', canvas: null, data: null, w: 0, h: 0 };
  CS.mattePreviewCache = { key: '', canvas: null };
  if (CS.matteOpen) {
    const act = CS.curSpec.actionMap.get(CS.curActId);
    const rawList = act ? await getRawActionMedia(CS.curSpec, CS.curVariant, act) : [];
    const mf = rawList[Math.min(CS.curFrameIdx, rawList.length - 1)];
    loadMatteStateForCurrentFrame(mf ? mf.source : null, true);
  }
  await syncInputs();
  await drawEditor();
  drawPreviews();
};

$('btnSyncFrames').onclick = async () => {
  const act = CS.curSpec.actionMap.get(CS.curActId);
  if (!act) return;
  if (!Array.isArray(act.frames) || act.frames.length <= 1) {
    setToast('单文件动图全部帧共用第 0 帧锚点，无需同步锚点');
    return;
  }
  const media = await getActionMedia(CS.curSpec, CS.curVariant, act);
  const sizeByFrameIdx = new Map();
  for (let mi = 0; mi < media.length; mi++) {
    const item = media[mi];
    const fi = Number.isInteger(item && item.sourceFrameIdx) ? item.sourceFrameIdx : mi;
    if (!sizeByFrameIdx.has(fi) && item && item.w > 0 && item.h > 0) {
      sizeByFrameIdx.set(fi, { w: item.w, h: item.h });
    }
  }
  const srcIdx = resolveFrameCoordIdx(media, CS.curFrameIdx, act.frames.length);
  const f = effectiveFrameParams(act, srcIdx);
  const srcSize = sizeByFrameIdx.get(srcIdx) || null;
  const syncAx = Number.isFinite(Number(f.ax)) ? Math.round(Number(f.ax)) : null;
  const syncAy = Number.isFinite(Number(f.ay)) ? Math.round(Number(f.ay)) : null;
  if (syncAx === null && syncAy === null) {
    setToast('当前帧暂无有效锚点可同步', true);
    return;
  }
  let convertedCount = 0;
  for (let i = 0; i < act.frames.length; i++) {
    if (i === srcIdx) continue;
    const dstSize = sizeByFrameIdx.get(i) || srcSize;
    if (computeSyncedFrameParams({ ax: syncAx, ay: syncAy }, srcSize, dstSize).converted) {
      convertedCount++;
    }
  }
  const axTxt = syncAx !== null ? syncAx : '—';
  const ayTxt = syncAy !== null ? syncAy : '—';
  const convHint = convertedCount > 0
    ? `<br>其中 <b>${convertedCount}</b> 帧画布尺寸/坐标系不同（如 refSize 与 768 代理图），将自动按比例换算并保持目标帧坐标系不变。`
    : '';
  openConfirmDialog({
    title: '确认同步锚点到全部帧',
    html: `将把当前帧（第 <b>${srcIdx + 1}</b> 帧）的锚点 <b>(${axTxt}, ${ayTxt})</b> 同步到「<b>${escHtml(act.label || act.id)}</b>」的全部 <b>${act.frames.length}</b> 帧（只同步锚点位置，不动显示尺寸、旋转与镜像）。${convHint}<br>只同步一次；同步后各帧仍可单独修改，不会自动跟随。确定吗？`,
    onConfirm: async () => {
      const dstSizes = act.frames.map((_, i) => sizeByFrameIdx.get(i) || srcSize);
      const anchors = computeSyncedAnchorParams(syncAx, syncAy, srcSize, dstSizes);
      for (let i = 0; i < act.frames.length; i++) {
        const slot = ensureWritableFrameParams(act, i);
        const synced = anchors[i];
        if (synced.ax !== null) slot.ax = synced.ax;
        if (synced.ay !== null) slot.ay = synced.ay;
      }
      markDirtyAndScheduleAutoSave();
      refreshListRow(CS.curActId);
      await syncInputs();
      await drawEditor();
      drawPreviews();
      setToast(convertedCount > 0
        ? `已同步锚点到全部 ${act.frames.length} 帧（其中 ${convertedCount} 帧已跨坐标系换算）`
        : '已把当前帧锚点同步到本动作全部帧（显示尺寸未动）');
    }
  });
};

export function allocUniqueActionFrameRel(actId, suffix = 'frame', ext = 'png') {
  const stem = `actions/${sanitizeId(actId || 'act', 'act')}_${suffix}`;
  let idx = 1;
  while (true) {
    const rel = `${stem}_${idx++}.${ext}`;
    const clashAct = CS.curSpec && CS.curSpec.actions.some(a => a.frames.some(fr => fr.file === rel));
    const clashBlob = CS.curSpec && CS.curSpec.blobMap instanceof Map
      && (CS.curSpec.blobMap.has(rel) || CS.curSpec.blobMap.has(rel.toLowerCase()));
    const diskRel = resolveDiskRelPath(CS.curSpec, CS.curVariant, rel);
    if (!clashAct && !clashBlob
      && !editedAssets.has(assetKey(CS.curVariant, rel))
      && !pendingRawBlobs.has(rel) && !pendingRawBlobs.has(diskRel)) {
      return rel;
    }
  }
}

export async function replaceCurrentImageFile(file) {
  CS.blinkPreviewOn = true; // 新图/换图预览眨眼默认开启
  const act = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
  if (!act || !file) return;
  let decoded;
  try {
    decoded = await decodeBlobMedia(file, file.name);
  } catch (err) {
    return setToast('读取图片失败：' + (err.message || err), true);
  }
  if (!decoded || !decoded.frames.length) {
    return setToast('未能识别该图片格式或内容为空', true);
  }

  let rawList = await getRawActionMedia(CS.curSpec, CS.curVariant, act);
  if (act.frames.length === 1 && rawList.length > 1) {
    rawList = await ensureExpandedGifFrames(act, CS.curVariant, rawList);
  }
  const safeIdx = Math.min(CS.curFrameIdx, Math.max(0, act.frames.length - 1));
  const f = act.frames[safeIdx];
  if (!f) return;

  const prevRaw = rawList[Math.min(safeIdx, rawList.length - 1)];
  const prevW = prevRaw ? prevRaw.w : 0;
  const prevH = prevRaw ? prevRaw.h : 0;
  const prevParams = effectiveFrameParams(act, safeIdx);
  let prevBounds = null;
  if (prevRaw && prevRaw.source) {
    try { prevBounds = computeOpaqueBounds(prevRaw.source); } catch (_) { prevBounds = null; }
  }
  const rawCanvas = sourceToCanvas(decoded.frames[0].source);
  const normRes = normalizeToRuntimeProxy(rawCanvas, RUNTIME_PROXY_SIZE, RUNTIME_SAFE_PAD);
  const canvas = normRes.canvas;
  const proxy = await canvasToRuntimeProxyBytes(canvas);
  const pngBytes = proxy.bytes;
  const url = blobUrlFromBytes(pngBytes, proxy.mime);

  const oldRel = effectiveFrameFile(act, safeIdx);
  const ensureProxyExt = proxy.ext === 'webp' ? ensureWebpExt : ensurePngExt;
  const newRel = ensureProxyExt(oldRel);
  const diskNew = ensureProxyExt(resolveDiskRelPath(CS.curSpec, CS.curVariant, oldRel, prevRaw ? prevRaw.loadedUrl : ''));

  const firstDur = (decoded.frames.length > 1 && decoded.frames[0].dur)
    ? decoded.frames[0].dur
    : (effectiveFrameDur(act, safeIdx) || act.frameDur || 0.24);
  if (decoded.frames.length > 1) f.dur = firstDur;
  const backupPayload = {
    origRel: newRel,
    diskRelPath: diskNew,
    frames: [{ source: canvas, w: canvas.width, h: canvas.height, dur: firstDur }]
  };
  rawSourceBackup.set(assetKey(CS.curVariant, newRel), backupPayload);
  if (oldRel !== newRel) rawSourceBackup.delete(assetKey(CS.curVariant, oldRel));

  frameMatteMap.delete(frameKey(CS.curVariant, act.id, safeIdx));
  CS.previewBlinkCache = { key: '', canvas: null };
  CS.mattePreviewCache = { key: '', canvas: null };
  CS.hoverSample = { key: '', canvas: null, data: null, w: 0, h: 0 };
  CS.compareOriginal = false;

  const prevEdited = editedAssets.get(assetKey(CS.curVariant, oldRel));
  if (prevEdited && prevEdited.thumbUrl) URL.revokeObjectURL(prevEdited.thumbUrl);
  if (oldRel !== newRel) editedAssets.delete(assetKey(CS.curVariant, oldRel));

  editedAssets.set(assetKey(CS.curVariant, newRel), {
    relFile: newRel,
    diskRelPath: diskNew,
    origRel: newRel,
    canvas,
    thumbUrl: url,
    pngBytes,
    savedToDisk: false,
    savedDraft: false
  });

  const hasMultiVar = isMultiVariantSpec();
  if (oldRel !== newRel) {
    if (hasMultiVar) {
      const skinSlot = ensureWritableFrameParams(act, safeIdx);
      skinSlot.file = newRel;
    } else {
      f.file = newRel;
      if (CS.curSpec.avatar === oldRel) CS.curSpec.avatar = newRel;
      if (CS.curSpec.rawFileMap instanceof Map) CS.curSpec.rawFileMap.delete(oldRel);
    }
    const stillUsed = CS.curSpec.actions.some(a => a.frames.some(fr => fr.file === oldRel))
      || CS.curSpec.avatar === oldRel;
    if (!hasMultiVar && !stillUsed && (CS.curSpec.builtin || CS.curSpec.installed)) {
      pendingDeleteAssets.add(resolveDiskRelPath(CS.curSpec, CS.curVariant, oldRel, prevRaw ? prevRaw.loadedUrl : ''));
    }
  }
  if (!hasMultiVar) {
    f.noLegacyRef = true;
    delete f.refSize;
    f.proxySize = RUNTIME_PROXY_SIZE;
  }
  setBlobMapUrl(CS.curSpec.blobMap, diskNew !== newRel ? [newRel, newRel.toLowerCase(), diskNew, diskNew.toLowerCase()] : [newRel, newRel.toLowerCase()], url);
  if (CS.curSpec.rawFileMap instanceof Map) {
    CS.curSpec.rawFileMap.set(newRel, pngBytes);
  }

  act.userEdited = true;
  const slot = ensureWritableFrameParams(act, safeIdx);
  slot.noLegacyRef = true;
  slot.proxySize = RUNTIME_PROXY_SIZE;
  delete slot.refSize;
  if (prevW > 0 && prevH > 0 && (prevW !== canvas.width || prevH !== canvas.height)) {
    const prevS = Number.isFinite(prevParams.s) && prevParams.s > 0 ? prevParams.s : 1.0;
    const prevAx = Number.isFinite(prevParams.ax) ? prevParams.ax : prevW * 0.5;
    const prevAy = Number.isFinite(prevParams.ay) ? prevParams.ay : prevH * 0.85;
    let newBounds = null;
    try { newBounds = computeOpaqueBounds(canvas); } catch (_) { newBounds = null; }
    let scaleK, mapX, mapY;
    if (prevBounds && !prevBounds.empty && newBounds && !newBounds.empty
      && prevBounds.w > 0 && prevBounds.h > 0 && newBounds.w > 0 && newBounds.h > 0) {
      // 保持替换前后在标准画布上的实际视觉大小，并按主体包围盒相对位置继承锚点
      const rawScaleK = Math.min(prevBounds.w / newBounds.w, prevBounds.h / newBounds.h);
      scaleK = Number.isFinite(rawScaleK) && rawScaleK > 0 ? rawScaleK : 1;
      mapX = x => newBounds.minX + ((x - prevBounds.minX) / prevBounds.w) * newBounds.w;
      mapY = y => newBounds.minY + ((y - prevBounds.minY) / prevBounds.h) * newBounds.h;
    } else {
      scaleK = Math.min(prevW / Math.max(1, canvas.width), prevH / Math.max(1, canvas.height));
      const kx = canvas.width / Math.max(1, prevW);
      const ky = canvas.height / Math.max(1, prevH);
      mapX = x => x * kx;
      mapY = y => y * ky;
    }
    slot.s = clamp(Math.round(prevS * scaleK * 10000) / 10000, 0.01, 20);
    slot.ax = Math.round(mapX(prevAx));
    slot.ay = Math.round(mapY(prevAy));
    const curEyes = effectiveEyeFixedList(act, safeIdx);
    if (Array.isArray(curEyes) && curEyes.length) {
      const eyeList = ensureEditableEyeList(act, safeIdx);
      for (let ei = 0; ei < eyeList.length; ei++) {
        const eb = eyeList[ei];
        if (!Array.isArray(eb) || eb.length < 4) continue;
        const nx0 = Math.round(clamp(mapX(eb[0]), 0, canvas.width));
        const ny0 = Math.round(clamp(mapY(eb[1]), 0, canvas.height));
        const nx1 = Math.round(clamp(mapX(eb[2]), 0, canvas.width));
        const ny1 = Math.round(clamp(mapY(eb[3]), 0, canvas.height));
        const nextBox = [Math.min(nx0, nx1), Math.min(ny0, ny1), Math.max(nx0, nx1), Math.max(ny0, ny1)];
        if (eb.length >= 5 && Number.isFinite(Number(eb[4]))) nextBox.push(Number(eb[4]));
        eyeList[ei] = nextBox;
      }
    }
    // 同步重投影微动选区归一化框，避免替换/透明边裁剪归一化后选区漂移到空白区域
    const mmEff = effectiveMicroMotionCfg(act, safeIdx);
    const remapNormBox = box => {
      if (!Array.isArray(box) || box.length < 4) return box;
      const nx0 = clamp(mapX(clamp(Number(box[0]) || 0, 0, 1) * prevW) / Math.max(1, canvas.width), 0, 1);
      const ny0 = clamp(mapY(clamp(Number(box[1]) || 0, 0, 1) * prevH) / Math.max(1, canvas.height), 0, 1);
      const nx1 = clamp(mapX(clamp(Number(box[2]) || 0, 0, 1) * prevW) / Math.max(1, canvas.width), 0, 1);
      const ny1 = clamp(mapY(clamp(Number(box[3]) || 0, 0, 1) * prevH) / Math.max(1, canvas.height), 0, 1);
      const r = v => Math.round(v * 1000) / 1000;
      const out = [r(Math.min(nx0, nx1)), r(Math.min(ny0, ny1)), r(Math.max(nx0, nx1)), r(Math.max(ny0, ny1))];
      if (out[2] - out[0] < 0.01) out[2] = clamp(r(out[0] + 0.01), 0, 1);
      if (out[3] - out[1] < 0.01) out[3] = clamp(r(out[1] + 0.01), 0, 1);
      return out;
    };
    // 微动当前关闭也要重投影：选区数据仍在，日后重新启用时不能沿用旧画布坐标
    if (mmEff && typeof mmEff === 'object') {
      const mmRegs = microRegionsOf(mmEff);
      if (mmRegs.length) {
        const mmSlot = ensureEditableMicroCfg(act, safeIdx);
        const mappedRegs = mmRegs.map(r => ({ ...r, box: remapNormBox(r.box) }));
        mmSlot.regions = mappedRegs;
        syncMicroCompat(mmSlot);
      }
    }
    if (safeIdx === 0) {
      const gp = effectiveGrabPoint(act);
      if (gp && Number.isFinite(gp.x) && Number.isFinite(gp.y)) {
        setWritableGrabPoint(act, {
          x: Math.round(clamp(mapX(gp.x), 0, canvas.width)),
          y: Math.round(clamp(mapY(gp.y), 0, canvas.height))
        });
      }
    }
  } else if (!Number.isFinite(slot.ax) || !Number.isFinite(slot.ay) || !Number.isFinite(slot.s)) {
    const fit = computeAutoFit(canvas, CS.curSpec.canvas);
    if (!Number.isFinite(slot.ax)) slot.ax = fit.ax;
    if (!Number.isFinite(slot.ay)) slot.ay = fit.ay;
    if (!Number.isFinite(slot.s)) slot.s = fit.s;
  }

  // 若选中的是多帧动图（多帧 WebP / 多帧 GIF），将其余帧一并展开插入到当前帧之后，不再压成单帧
  if (decoded.frames.length > 1) {
    const baseSlot = effectiveFrameParams(act, safeIdx);
    const extraFrames = [];
    for (let fi = 1; fi < decoded.frames.length; fi++) {
      const mf = decoded.frames[fi];
      const fCanvas = normalizeToRuntimeProxy(sourceToCanvas(mf.source), RUNTIME_PROXY_SIZE, RUNTIME_SAFE_PAD).canvas;
      const fProxy = await canvasToRuntimeProxyBytes(fCanvas);
      const fBytes = fProxy.bytes;
      const fUrl = blobUrlFromBytes(fBytes, fProxy.mime);
      const fRel = allocUniqueActionFrameRel(act.id, 'imp', fProxy.ext);
      const fDisk = resolveDiskRelPath(CS.curSpec, CS.curVariant, fRel);
      const fDur = mf.dur || act.frameDur || 0.24;
      rawSourceBackup.set(assetKey(CS.curVariant, fRel), {
        origRel: fRel,
        diskRelPath: fDisk,
        frames: [{ source: fCanvas, w: fCanvas.width, h: fCanvas.height, dur: fDur }]
      });
      editedAssets.set(assetKey(CS.curVariant, fRel), {
        relFile: fRel,
        diskRelPath: fDisk,
        origRel: fRel,
        canvas: fCanvas,
        thumbUrl: fUrl,
        pngBytes: fBytes,
        savedToDisk: false,
        savedDraft: false
      });
      setBlobMapUrl(CS.curSpec.blobMap, fDisk !== fRel ? [fRel, fRel.toLowerCase(), fDisk, fDisk.toLowerCase()] : [fRel, fRel.toLowerCase()], fUrl);
      if (CS.curSpec.rawFileMap instanceof Map) CS.curSpec.rawFileMap.set(fRel, fBytes);
      extraFrames.push({
        file: fRel,
        ax: baseSlot.ax,
        ay: baseSlot.ay,
        s: baseSlot.s,
        dur: fDur,
        noLegacyRef: true,
        proxySize: RUNTIME_PROXY_SIZE
      });
    }
    act.frames.splice(safeIdx + 1, 0, ...extraFrames);
  }

  mediaCache.clear();
  if (CS.matteOpen) loadMatteStateForCurrentFrame(canvas, false);
  else syncMatteStatusBadge();

  refreshFrameSelectorUI(act, act.frames.length);
  renderActionList();
  await syncInputs();
  await drawEditor();
  drawPreviews();
  markDirtyAndScheduleAutoSave({ historyKey: 'replace_img' });
  // 自动保存会清媒体缓存并 bump rev：保存落定后再重绘一次，
  // 避免闪屏后停留在空白/旧帧（drawEditor 本身离屏原子贴回、失败保留上一帧）
  setTimeout(() => { drawEditor(); drawPreviews(); }, 900);
  const fmtLabel = proxy.ext === 'webp' ? 'WebP 代理' : 'PNG 回退代理';
  const normTip = normRes.normalized ? ` · ${RUNTIME_SAFE_PAD}px 安全留白` : '';
  if (decoded.frames.length > 1) {
    setToast(`已导入多帧动图（共 ${decoded.frames.length} 帧 · ${canvas.width}×${canvas.height} · ${fmtLabel}${normTip}）`);
  } else {
    setToast(`已替换当前帧图片（${canvas.width}×${canvas.height} · ${fmtLabel}${normTip}）`);
  }
}

export async function importFramesToCurrentAction(fileList) {
  CS.blinkPreviewOn = true; // 新图/换图预览眨眼默认开启
  const act = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
  if (!act) return;
  const files = Array.from(fileList || []).filter(f => IMAGE_EXT_RE.test(f.name));
  if (!files.length) return setToast('未选择 PNG / GIF / WebP / JPG 图片', true);

  let rawList = await getRawActionMedia(CS.curSpec, CS.curVariant, act);
  if (act.frames.length === 1 && rawList.length > 1) {
    rawList = await ensureExpandedGifFrames(act, CS.curVariant, rawList);
  }
  const curParams = effectiveFrameParams(act, CS.curFrameIdx);
  const curRaw = rawList[Math.min(CS.curFrameIdx, rawList.length - 1)];
  const refW = curRaw ? curRaw.w : 0;
  const refH = curRaw ? curRaw.h : 0;
  if (!(CS.curSpec.blobMap instanceof Map)) CS.curSpec.blobMap = new Map();

  const firstNewIdx = act.frames.length;
  let added = 0;
  for (const file of files) {
    let decoded = null;
    try { decoded = await decodeBlobMedia(file, file.name); } catch (_) { decoded = null; }
    if (!decoded || !decoded.frames.length) continue;
    for (const mf of decoded.frames) {
      // 与替换路径统一走 768 WebP 代理管线，避免导入帧留下任意分辨率与锚点漂移
      const canvas = normalizeToRuntimeProxy(sourceToCanvas(mf.source)).canvas;
      const proxy = await canvasToRuntimeProxyBytes(canvas);
      const pngBytes = proxy.bytes;
      const url = blobUrlFromBytes(pngBytes, proxy.mime);
      const rel = allocUniqueActionFrameRel(act.id, 'imp', proxy.ext);
      const diskRel = resolveDiskRelPath(CS.curSpec, CS.curVariant, rel);
      const frameIdx = act.frames.length;
      const dur = mf.dur || act.frameDur || 0.24;

      rawSourceBackup.set(assetKey(CS.curVariant, rel), {
        origRel: rel,
        diskRelPath: diskRel,
        frames: [{ source: canvas, w: canvas.width, h: canvas.height, dur }]
      });
      editedAssets.set(assetKey(CS.curVariant, rel), {
        relFile: rel,
        diskRelPath: diskRel,
        origRel: rel,
        canvas,
        thumbUrl: url,
        pngBytes,
        savedToDisk: false,
        savedDraft: false
      });
      setBlobMapUrl(CS.curSpec.blobMap, diskRel !== rel ? [rel, rel.toLowerCase(), diskRel, diskRel.toLowerCase()] : [rel, rel.toLowerCase()], url);
      if (CS.curSpec.rawFileMap instanceof Map) CS.curSpec.rawFileMap.set(rel, pngBytes);

      let ax = curParams.ax, ay = curParams.ay, s = curParams.s;
      if (refW > 0 && refH > 0 && (canvas.width !== refW || canvas.height !== refH)) {
        const refS = Number.isFinite(s) && s > 0 ? s : 1.0;
        const refAx = Number.isFinite(ax) ? ax : refW * 0.5;
        const refAy = Number.isFinite(ay) ? ay : refH * 0.85;
        let refB = null, newB = null;
        try { if (curRaw && curRaw.source) refB = computeOpaqueBounds(curRaw.source); } catch (_) { refB = null; }
        try { newB = computeOpaqueBounds(canvas); } catch (_) { newB = null; }
        if (refB && !refB.empty && newB && !newB.empty && refB.w > 0 && refB.h > 0 && newB.w > 0 && newB.h > 0) {
          const sk = Math.min(refB.w / newB.w, refB.h / newB.h);
          s = clamp(Math.round(refS * sk * 10000) / 10000, 0.01, 20);
          ax = Math.round(newB.minX + ((refAx - refB.minX) / refB.w) * newB.w);
          ay = Math.round(newB.minY + ((refAy - refB.minY) / refB.h) * newB.h);
        } else {
          const sk = Math.min(refW / Math.max(1, canvas.width), refH / Math.max(1, canvas.height));
          s = clamp(Math.round(refS * sk * 10000) / 10000, 0.01, 20);
          ax = Math.round(refAx * (canvas.width / Math.max(1, refW)));
          ay = Math.round(refAy * (canvas.height / Math.max(1, refH)));
        }
      } else if (!Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(s)) {
        const fit = computeAutoFit(canvas, CS.curSpec.canvas);
        if (!Number.isFinite(ax)) ax = fit.ax;
        if (!Number.isFinite(ay)) ay = fit.ay;
        if (!Number.isFinite(s)) s = fit.s;
      }
      act.frames.push({ file: rel, ax, ay, s, dur, noLegacyRef: true, proxySize: RUNTIME_PROXY_SIZE });
      const slot = ensureWritableFrameParams(act, frameIdx);
      slot.ax = ax; slot.ay = ay; slot.s = s; slot.noLegacyRef = true; slot.proxySize = RUNTIME_PROXY_SIZE;
      added++;
    }
  }
  if (!added) return setToast('所选图片解码失败，未导入任何帧', true);

  act.userEdited = true;
  CS.curFrameIdx = firstNewIdx;
  CS.previewBlinkCache = { key: '', canvas: null };
  CS.mattePreviewCache = { key: '', canvas: null };
  mediaCache.clear();
  refreshFrameSelectorUI(act, act.frames.length);
  if (CS.matteOpen) {
    const newRaw = await getRawActionMedia(CS.curSpec, CS.curVariant, act);
    const mf = newRaw[Math.min(CS.curFrameIdx, newRaw.length - 1)];
    loadMatteStateForCurrentFrame(mf ? mf.source : null, false);
  } else {
    syncMatteStatusBadge();
  }
  renderActionList();
  await syncInputs();
  await drawEditor();
  drawPreviews();
  markDirtyAndScheduleAutoSave({ historyKey: 'import_frames' });
  setToast(`已向「${act.label}」导入 ${added} 帧图片`);
}

export async function deleteCurrentFrame() {
  const act = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
  if (!act) return;
  let rawList = await getRawActionMedia(CS.curSpec, CS.curVariant, act);
  if (act.frames.length === 1 && rawList.length > 1) {
    rawList = await ensureExpandedGifFrames(act, CS.curVariant, rawList);
  }
  if (act.frames.length <= 1) return setToast('单帧动作不可删除最后一帧', true);

  const delIdx = clamp(CS.curFrameIdx, 0, act.frames.length - 1);
  const removed = act.frames.splice(delIdx, 1)[0];
  syncSkinFramesDelete(act, delIdx);
  if (removed && removed.file) {
    editedAssets.delete(assetKey(CS.curVariant, removed.file));
    rawSourceBackup.delete(assetKey(CS.curVariant, removed.file));
  }
  CS.curFrameIdx = clamp(delIdx, 0, act.frames.length - 1);
  act.userEdited = true;
  CS.previewBlinkCache = { key: '', canvas: null };
  CS.mattePreviewCache = { key: '', canvas: null };
  mediaCache.clear();
  refreshFrameSelectorUI(act, act.frames.length);
  if (CS.matteOpen) {
    const newRaw = await getRawActionMedia(CS.curSpec, CS.curVariant, act);
    const mf = newRaw[Math.min(CS.curFrameIdx, newRaw.length - 1)];
    loadMatteStateForCurrentFrame(mf ? mf.source : null, false);
  }
  renderActionList();
  await syncInputs();
  await drawEditor();
  drawPreviews();
  markDirtyAndScheduleAutoSave();
  setToast(`已删除第 ${delIdx + 1} 帧`);
}

export async function exportCurrentImage() {
  const act = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
  if (!act) return;
  const wasCompare = CS.compareOriginal;
  CS.compareOriginal = false;
  const media = await getActionMedia(CS.curSpec, CS.curVariant, act, true);
  CS.compareOriginal = wasCompare;
  const mf = media[Math.min(CS.curFrameIdx, media.length - 1)];
  if (!mf) return setToast('当前帧没有可导出的图片', true);
  try {
    const rawList = (CS.matteOpen && CS.matteState.previewActive)
      ? await getRawActionMedia(CS.curSpec, CS.curVariant, act).catch(() => [])
      : [];
    const rawItem = rawList.length ? rawList[Math.min(CS.curFrameIdx, rawList.length - 1)] : null;
    const canvas = (CS.matteOpen && CS.matteState.previewActive && rawItem && rawItem.source)
      ? removeBackground(rawItem.source, getMatteConfigForFrame(CS.curVariant, act.id, CS.curFrameIdx, rawItem.source))
      : ((CS.matteOpen && CS.matteState.previewActive && CS.mattePreviewCache.canvas)
        ? CS.mattePreviewCache.canvas
        : sourceToCanvas(mf.source));
    const proxy = await canvasToRuntimeProxyBytes(canvas);
    const isWebp = proxy.ext === 'webp';
    const defName = `${sanitizeId(CS.curSpec.id, 'char')}_${sanitizeId(act.id, 'act')}_f${CS.curFrameIdx + 1}.${proxy.ext}`;
    const res = await saveFileWithDialog({
      defaultName: defName,
      filterName: isWebp ? 'WebP 图片' : 'PNG 图片',
      filterExts: [proxy.ext],
      mimeType: proxy.mime,
      bytesOrBlob: proxy.bytes
    });
    if (res && res.saved) {
      setToast(`已导出当前图片：${res.path}`);
    }
  } catch (err) {
    setToast('导出当前图片失败：' + (err.message || err), true);
  }
}

if ($('btnReplaceImg') && $('inReplaceImg')) {
  $('btnReplaceImg').onclick = () => $('inReplaceImg').click();
  $('inReplaceImg').onchange = async e => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (file) {
      await replaceCurrentImageFile(file);
      if ($('actionPropsModal') && !$('actionPropsModal').hidden) refreshActionPropsMediaUI();
    }
  };
}
if ($('btnImportFrame') && $('inImportFrameImgs')) {
  $('btnImportFrame').onclick = () => $('inImportFrameImgs').click();
  $('inImportFrameImgs').onchange = async e => {
    const files = e.target.files;
    await importFramesToCurrentAction(files);
    if ($('actionPropsModal') && !$('actionPropsModal').hidden) refreshActionPropsMediaUI();
    e.target.value = '';
  };
}
if ($('btnDelFrame')) $('btnDelFrame').onclick = deleteCurrentFrame;
if ($('btnExportCurImg')) $('btnExportCurImg').onclick = exportCurrentImage;

export function setActiveBoxAngle(degVal) {
  const act = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
  if (!act) return;
  const deg = normDeg(degVal);
  let target = CS.selectedBox;
  const fixed = effectiveEyeFixedList(act, CS.curFrameIdx);
  const mmEff = effectiveMicroMotionCfg(act, CS.curFrameIdx);
  if (!target) {
    if (CS.editMode === 'eyes' && Array.isArray(fixed) && fixed.length) {
      target = { kind: 'eye', index: fixed.length - 1 };
    } else if (microRegionsOf(mmEff).length) {
      target = { kind: 'micro', index: 0 };
    }
  }
  if (!target) return;
  act.userEdited = true;
  if (target.kind === 'micro') {
    const slot = ensureEditableMicroCfg(act, CS.curFrameIdx);
    const reg = slot.regions[target.index || 0];
    if (reg) reg.angle = deg;
    syncMicroCompat(slot);
  } else if (target.kind === 'eye') {
    const list = ensureEditableEyeList(act, CS.curFrameIdx);
    if (!list || !list[target.index]) return;
    const grp = eyeBoxGroup(list[target.index]);
    const b = list[target.index].slice(0, 4);
    if (grp > 0) b.push(Math.abs(deg) >= 0.1 ? deg : 0, grp);
    else if (Math.abs(deg) >= 0.1) b.push(deg);
    list[target.index] = b;
    CS.previewBlinkCache = { key: '', canvas: null };
  }
  syncBoxAngleUI();
  updateExportBox();
  drawEditor();
  drawPreviews();
  markDirtyAndScheduleAutoSave({ historyKey: 'box_angle' });
}

export function deleteSelectedBox() {
  const act = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
  if (!act || !CS.selectedBox) return false;
  act.userEdited = true;
  if (CS.selectedBox.kind === 'micro') {
    const slot = ensureEditableMicroCfg(act, CS.curFrameIdx);
    const removed = slot.regions.splice(CS.selectedBox.index || 0, 1)[0];
    if (!slot.regions.length) variantOverride(act, true).microMotion = { enabled: false };
    else { slot.enabled = slot.regions.some(r => r.enabled !== false); syncMicroCompat(slot); }
    setToast(isMicroFxMode(removed && removed.mode) ? '已删除该特效选区' : '已删除该微动选区');
  } else if (CS.selectedBox.kind === 'eye') {
    const list = ensureEditableEyeList(act, CS.curFrameIdx);
    if (!Array.isArray(list)) return false;
    list.splice(CS.selectedBox.index, 1);
    if (!list.length) variantOverride(act, true).blink = { mode: 'off', userEdited: true };
    CS.previewBlinkCache = { key: '', canvas: null };
    setToast('已删除该眼睛选区');
  } else {
    return false;
  }
  CS.selectedBox = null;
  syncMicroInputs();
  updateExportBox();
  drawEditor();
  drawPreviews();
  markDirtyAndScheduleAutoSave();
  return true;
}

$('modeAnchor').onclick = () => setEditMode('anchor');
$('modeGrab').onclick = () => setEditMode('grab');
$('modeMicro').onclick = () => setEditMode('micro');
$('modeFx').onclick = () => setEditMode('fx');
// 页签左右方向键切换（tab 语义）
for (const _tid of ['modeAnchor','modeGrab','modeEyes','modeMicro','modeFx']) {
  const _tb = $(_tid);
  if (_tb) _tb.addEventListener('keydown', (ev) => {
    if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft') return;
    const ids = ['modeAnchor','modeGrab','modeEyes','modeMicro','modeFx'];
    const modes = ['anchor','grab','eyes','micro','fx'];
    const i = ids.indexOf(_tid);
    const n = (i + (ev.key === 'ArrowRight' ? 1 : ids.length - 1)) % ids.length;
    setEditMode(modes[n]); $(ids[n]).focus(); ev.preventDefault();
  });
}
$('modeEyes').onclick = () => setEditMode('eyes');
if ($('inBoxAngle')) {
  $('inBoxAngle').addEventListener('input', () => setActiveBoxAngle($('inBoxAngle').value));
  $('inBoxAngle').addEventListener('change', () => setActiveBoxAngle($('inBoxAngle').value));
}
if ($('btnBoxAngle0')) $('btnBoxAngle0').onclick = () => setActiveBoxAngle(0);
if ($('eyeGroupSelect')) {
  $('eyeGroupSelect').onchange = () => {
    const act = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
    if (!act) return;
    const rawGrp = Number($('eyeGroupSelect').value);
    const grp = Number.isFinite(rawGrp) ? Math.max(0, Math.min(MAX_EYE_GROUPS - 1, Math.round(rawGrp))) : 0;
    if (CS.selectedBox && CS.selectedBox.kind === 'eye') {
      const list = ensureEditableEyeList(act, CS.curFrameIdx);
      if (Array.isArray(list) && list[CS.selectedBox.index]) {
        const prev = list[CS.selectedBox.index];
        const deg = prev.length >= 5 && Number.isFinite(Number(prev[4])) ? Number(prev[4]) : 0;
        const next = prev.slice(0, 4);
        if (grp > 0) next.push(Math.abs(deg) >= 0.1 ? deg : 0, grp);
        else if (Math.abs(deg) >= 0.1) next.push(deg);
        list[CS.selectedBox.index] = next;
        act.userEdited = true;
        CS.previewBlinkCache = { key: '', canvas: null };
        syncMicroInputs();
        updateExportBox();
        drawEditor();
        drawPreviews();
        markDirtyAndScheduleAutoSave({ historyKey: 'eye_group' });
        return;
      }
    }
    // 未选中具体眼框时切换眼组下拉框，立即刷新该组绑定的眨眼间隔/闭眼时长数值
    syncMicroInputs();
  };
}
if ($('btnDelSelBox')) $('btnDelSelBox').onclick = () => deleteSelectedBox();
if ($('btnUndo')) $('btnUndo').onclick = () => performUndo();
if ($('btnRedo')) $('btnRedo').onclick = () => performRedo();
if ($('btnResetBuiltin')) {
  $('btnResetBuiltin').onclick = () => {
    if (!CS.curSpec || !CS.curSpec.builtin || !bridge.isDesktop()) return;
    openConfirmDialog({
      title: '恢复原装大壮默认',
      html: '确定清除已保存的原装大壮自定义覆盖（锚点、抠图与新增动作）并恢复为安装包默认版本吗？',
      async onConfirm() {
        try {
          await bridge.resetBuiltinCharacter();
          await registry.refresh();
          mediaCache.clear();
          loadCharacterSpec(registry.get('dazhuang'), null, 'dazhuang');
          setToast('已恢复原装大壮默认设置');
        } catch (err) {
          setToast('恢复失败：' + (err.message || err), true);
        }
      }
    });
  };
}
for (const id of ['chkMicroOn', 'microMode', 'microAmp', 'microPeriod', 'chkMicroAlwaysOn', 'fxTrigger']) {
  $(id).addEventListener('change', () => {
    // 常开勾选是触发下拉的快捷方式：先同步下拉再保存，避免下拉旧值覆盖勾选
    if (id === 'chkMicroAlwaysOn' && $('fxTrigger')) {
      if ($('chkMicroAlwaysOn').checked) $('fxTrigger').value = 'always';
      else if ($('fxTrigger').value === 'always') {
        const d = defaultFxTrigger($('microMode') ? $('microMode').value : '');
        $('fxTrigger').value = d === 'always' ? 'pet' : d;
      }
    }
    applyMicroInputs('micro');
  });
}
if ($('chkMicroPerFrame')) {
  $('chkMicroPerFrame').addEventListener('change', () => {
    const act = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
    if (!act) return;
    const enabled = !!$('chkMicroPerFrame').checked;
    setMicroPerFrameMode(act, enabled, CS.curFrameIdx);
    syncMicroInputs();
    updateExportBox();
    drawEditor();
    drawPreviews();
    recordHistory(enabled ? '切换微动为仅当前帧' : '微动应用到所有帧');
    markDirtyAndScheduleAutoSave();
    setToast(enabled ? '已开启：微动/特效仅作用于当前帧' : '已将当前帧微动/特效应用到本动作所有帧');
  });
}
for (const id of ['chkBlinkOn', 'blinkGapMin', 'blinkGapMax', 'blinkDurMin', 'blinkDurMax']) {
  $(id).addEventListener('change', () => applyMicroInputs('blink'));
}
$('btnClearMicro').onclick = () => {
  const act = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
  if (!act || !act.effects) return;
  // 只清当前页签分组：特效页签「清除特效」不得连带删掉微动选区，反之亦然
  const clearFx = CS.editMode === 'fx';
  const slot = ensureEditableMicroCfg(act, CS.curFrameIdx);
  const kept = (slot.regions || []).filter(r => isMicroFxMode(r && r.mode) !== clearFx);
  if (!kept.length) variantOverride(act, true).microMotion = { enabled: false };
  else {
    slot.regions = kept;
    slot.enabled = kept.some(r => r.enabled !== false);
    syncMicroCompat(slot);
  }
  if (CS.selectedBox && CS.selectedBox.kind === 'micro') CS.selectedBox = null;
  syncMicroInputs();
  updateExportBox();
  drawEditor();
  markDirtyAndScheduleAutoSave();
  setToast(CS.editMode === 'fx' ? '已清除特效区域' : '已清除微动区域');
};
$('btnClearEyes').onclick = () => {
  const act = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
  if (!act) return;
  const prevBlink = variantOverride(act, true).blink || {};
  // eyeFixed: [] 明确覆盖动作自带/内置表眼框，否则清除后 effective 会回落复活旧眼框
  variantOverride(act, true).blink = { mode: 'auto', userEdited: true, eyeFixed: [], gap: prevBlink.gap ?? null, dur: prevBlink.dur ?? null };
  if (CS.selectedBox && CS.selectedBox.kind === 'eye') CS.selectedBox = null;
  CS.previewBlinkCache = { key: '', canvas: null };
  syncMicroInputs();
  updateExportBox();
  drawEditor();
  markDirtyAndScheduleAutoSave();
  setToast('已清除眼睛范围，恢复自动找眼');
};
$('btnClearGrab').onclick = () => {
  const act = CS.curSpec.actionMap.get(CS.curActId);
  if (act) {
    setWritableGrabPoint(act, null);
    setEditMode('anchor');
    drawEditor();
    markDirtyAndScheduleAutoSave();
    setToast('已清除抓点');
  }
};

$('tabSeat').onclick = () => {
  CS.pendingPrevZoomAnchor = null;
  CS.previewTab = 'seat';
  $('tabSeat').classList.add('active');
  $('tabGrid').classList.remove('active');
  $('seatCanvas').style.display = 'block';
  $('gridCanvas').style.display = 'none';
  $('seatOpts').style.display = 'flex';
  drawPreviews();
};
$('tabGrid').onclick = () => {
  CS.pendingPrevZoomAnchor = null;
  CS.previewTab = 'grid';
  $('tabGrid').classList.add('active');
  $('tabSeat').classList.remove('active');
  $('seatCanvas').style.display = 'none';
  $('gridCanvas').style.display = 'block';
  $('seatOpts').style.display = 'none';
  drawPreviews();
};

$('btnGhost').onclick = () => {
  CS.ghostOn = !CS.ghostOn;
  $('btnGhost').classList.toggle('active', CS.ghostOn);
  drawSeatPreview();
};
// 帧间隔在助手预览旁实时调试：改值即改当前动作 frameDur，预览循环下一帧
// 按新节奏播放（pickAnimFrame 读 act.frameDur），并走自动保存落盘
if ($('inFrameDur')) {
  $('inFrameDur').addEventListener('input', () => {
    const act = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
    const v = parseFloat($('inFrameDur').value);
    if (!act || !Number.isFinite(v) || v <= 0) return;
    act.frameDur = Math.min(5, Math.max(0.02, v));
    act.userEdited = true;
    if ($('apFrameDur')) $('apFrameDur').value = String(act.frameDur);
    drawSeatPreview();
    markDirtyAndScheduleAutoSave({ historyKey: 'frame_dur' });
  });
}
$('btnAnim').onclick = () => {
  CS.animOn = !CS.animOn;
  $('btnAnim').classList.toggle('active', CS.animOn);
  drawSeatPreview();
};
$('btnCycle').onclick = () => {
  if (CS.cycleTimer) {
    clearInterval(CS.cycleTimer); CS.cycleTimer = null;
    $('btnCycle').classList.remove('active');
    return;
  }
  $('btnCycle').classList.add('active');
  CS.cycleTimer = setInterval(() => {
    const idx = (CS.curSpec.actions.findIndex(a => a.id === CS.curActId) + 1) % CS.curSpec.actions.length;
    selectAction(CS.curSpec.actions[idx].id);
  }, 950);
};

$('charSelect').onchange = async () => {
  const id = $('charSelect').value;
  if (isDirty() && canAutoSaveNow()) {
    await saveAllChanges({ manual: false, silent: true });
  }
  if (sessionChars.has(id)) {
    loadCharacterSpec(sessionChars.get(id).spec, null, id);
  } else {
    loadCharacterSpec(registry.get(id), null, id);
  }
};

$('varSelect').onchange = async () => {
  CS.curVariant = $('varSelect').value;
  CS.compareOriginal = false;
  CS.mattePreviewCache = { key: '', canvas: null };
  CS.hoverSample = { key: '', canvas: null, data: null, w: 0, h: 0 };
  renderActionList();
  await selectAction(CS.curActId, false);
};


export async function boot() {
  const OPTS_COLLAPSED_KEY = 'deskboy_calibrator_opts_collapsed_v1';
  const subbar = $('editorSubbar');
  const btnToggleSubbar = $('btnToggleSubbar');
  const applySubbarCollapsed = (collapsed, save = false) => {
    if (!subbar || !btnToggleSubbar) return;
    subbar.classList.toggle('opts-collapsed', !!collapsed);
    btnToggleSubbar.textContent = collapsed ? '展开选项 ▾' : '收起选项 ▴';
    btnToggleSubbar.classList.toggle('active', !!collapsed);
    if (save) {
      try { localStorage.setItem(OPTS_COLLAPSED_KEY, collapsed ? '1' : '0'); } catch (_) {}
    }
  };
  if (subbar && btnToggleSubbar) {
    let initCollapsed = false;
    try { initCollapsed = localStorage.getItem(OPTS_COLLAPSED_KEY) === '1'; } catch (_) {}
    applySubbarCollapsed(initCollapsed, false);
    btnToggleSubbar.onclick = () => applySubbarCollapsed(!subbar.classList.contains('opts-collapsed'), true);
  }
  // 「视图」悬浮弹出栏：定位在按钮正下方，不挤压编辑画布；点外部/Esc 关闭
  const viewMenu = $('viewMenu');
  const viewPopover = $('viewPopover');
  const viewMenuBtn = $('viewMenuBtn');
  if (viewMenu && viewPopover && viewMenuBtn) {
    const placeViewPopover = () => {
      const r = viewMenuBtn.getBoundingClientRect();
      const pw = viewPopover.offsetWidth || 320;
      const left = Math.max(8, Math.min(window.innerWidth - pw - 8, r.left));
      viewPopover.style.left = Math.round(left) + 'px';
      viewPopover.style.top = Math.round(r.bottom + 6) + 'px';
    };
    viewMenu.addEventListener('toggle', () => {
      if (viewMenu.open) placeViewPopover();
    });
    window.addEventListener('resize', () => { if (viewMenu.open) placeViewPopover(); });
    document.addEventListener('click', e => {
      if (viewMenu.open && !viewMenu.contains(e.target)) viewMenu.open = false;
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && viewMenu.open) viewMenu.open = false;
    });
  }
  // 「更多」菜单：点动作按钮后自动收起，点外部/Esc 关闭，避免浮层遮挡画布
  const moreMenu = $('moreMenu');
  if (moreMenu) {
    moreMenu.addEventListener('click', e => {
      if (e.target.closest('button')) moreMenu.open = false;
    });
    document.addEventListener('click', e => {
      if (moreMenu.open && !moreMenu.contains(e.target)) moreMenu.open = false;
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && moreMenu.open) moreMenu.open = false;
    });
  }
  document.addEventListener('keydown', e => {
  });
  if ($('gridCanvas')) $('gridCanvas').style.display = CS.previewTab === 'grid' ? 'block' : 'none';
  if ($('seatCanvas')) $('seatCanvas').style.display = CS.previewTab === 'seat' ? 'block' : 'none';
  initSplitters();
  wireActionPropsAndJsonUI();
  await bridge.init();
  await initExportDirPrefs();
  await registry.refresh();
  const params = new URLSearchParams(location.search);
  const reqId = params.get('char') || 'dazhuang';
  loadCharacterSpec(registry.get(reqId), null, reqId);

  bridge.on('calibrator-open', async p => {
    await registry.refresh();
    const reqChar = p && p.charId;
    if (!reqChar || (CS.curSpec && CS.curSpec.id === reqChar)) {
      const target = reqChar ? registry.get(reqChar) : CS.curSpec;
      if (target && !isDirty() && target.rev !== CS.curSpec.rev) {
        loadCharacterSpec(target, null, target.id, {
          variant: CS.curVariant, actId: CS.curActId, frameIdx: CS.curFrameIdx
        });
      } else {
        renderSourceSelectors();
        updateSaveUI();
      }
      return;
    }
    if (isDirty() && canAutoSaveNow()) {
      await saveAllChanges({ manual: false, silent: true });
    }
    const target = registry.get(reqChar);
    loadCharacterSpec(target, null, target.id);
  });
  bridge.on('calibrator-hide', () => {
    if (isDirty() && canAutoSaveNow()) {
      saveAllChanges({ manual: false, silent: true });
    }
  });
  bridge.on('calibrator-close-req', async p => {
    flushPendingDirtyWork();
    if (CS.saveInFlight && CS.savePromise) {
      try { await CS.savePromise; } catch (_) {}
    }
    if (isDirty() && canAutoSaveNow()) {
      try { await saveAllChanges({ manual: false, silent: true }); } catch (_) {}
    }
    const gen = (p && Number.isFinite(p.gen)) ? p.gen : null;
    await bridge.destroyCalibrator(gen).catch(() => {});
  });
  bridge.on('characters-changed', async () => {
    await registry.refresh();
    renderSourceSelectors();
  });
  window.addEventListener('pagehide', () => {
    clearTransientPointerDrags();
    if (isDirty() && canAutoSaveNow()) saveAllChanges({ manual: false, silent: true });
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
        clearTransientPointerDrags();
      if (isDirty() && canAutoSaveNow()) saveAllChanges({ manual: false, silent: true });
    }
  });

  clearInterval(CS.animTimer);
  CS.animTimer = setInterval(() => {
    if (CS.previewTab === 'seat' && CS.animOn && CS.curSpec && !document.hidden) {
      const act = CS.curSpec.actionMap.get(CS.curActId);
      const hasAnim = act && (
        act.frames.length > 1
        || (act.frames[0] && /\.(gif|webp)$/i.test(act.frames[0].file))
        || (effectiveMicroMotionCfg(act, CS.curFrameIdx)?.enabled && effectiveMicroMotionCfg(act, CS.curFrameIdx)?.box)
        || (effectiveBlinkCfg(act).mode === 'auto' && Array.isArray(effectiveEyeFixedList(act, CS.curFrameIdx)) && effectiveEyeFixedList(act, CS.curFrameIdx).length > 0)
        || microRegionsOf(effectiveMicroMotionCfg(act, CS.curFrameIdx)).some(r => r && r.enabled !== false && isMicroFxMode(r.mode))
      );
      if (hasAnim) {
        drawSeatPreview();
      }
    }
  }, 120);
}

boot();

// 切回角色助手窗口时，同步最新桌面角色大小与系统真实任务栏高度，确保预览比例始终准确
window.addEventListener('focus', () => {
  refreshLivePetScale(CS.curSpec).then(() => {
    if (CS.curSpec) {
      drawEditor();
      if (CS.previewTab === 'seat') drawSeatPreview();
    }
  }).catch(() => {});
});
