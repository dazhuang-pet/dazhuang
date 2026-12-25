// 角色助手：动作列表拖拽排序、属性弹窗、JSON 弹窗与窗格分割线
import { bridge } from '../bridge.js';
import { BUILTIN_DAZHUANG, BINDING_SLOTS, deriveBuiltinBarefootBaseActions, resolveAssetUrls } from '../character.js';
import { computeAutoFit } from '../matting.js';
import { resolveFrameCoordIdx } from '../shared/frame_layout.js';
import { thumbTransformCss } from '../shared/math.js';
import { CS, assetKey, clamp, currentVariantLabel, editedAssets, effectiveFrameDur, effectiveFrameFile, effectiveFrameParams, effectiveGrabPoint, effectiveProjectile, ensureWritableFrameParams, escHtml, frameMatteMap, isMultiVariantSpec, pendingRawBlobs, registry, sanitizeId, sessionChars, setBlobMapUrl, setToast, syncSkinFramesDelete, syncSkinFramesSwap, variantOverride , $ } from './state.js';
import { assetRootFor, getActionMedia, getRawActionMedia, loadMatteStateForCurrentFrame, normalizeUploadedStaticProxy, syncMatteStatusBadge } from './media.js';
import { fitZoomToView, markDirtyAndScheduleAutoSave, syncCanvasInputs, updateExportBox, updateSaveUI } from './history.js';
import { effectiveBlinkCfg, effectiveMicroMotionCfg, microRegionsOf, syncMicroInputs } from './geometry.js';
import { isMicroFxMode } from '../shared/micro_fx.js';
import { drawEditor, drawPreviews, drawSeatPreview } from './renderer.js';
import { openConfirmDialog } from './io.js';

export function actionBindingBadges(actId) {
  const out = [];
  for (const s of BINDING_SLOTS) {
    if (CS.curSpec.bindings && CS.curSpec.bindings[s.key] === actId) out.push(s.label);
  }
  return out;
}

export function canModifyCurCharMeta() {
  return !!CS.curSpec && !CS.curSpec.builtin && CS.curSessionKey !== 'dazhuang_online';
}

export function renderSourceSelectors() {
  const sel = $('charSelect');
  const all = new Map();
  const dzSpec = registry.get('dazhuang') || BUILTIN_DAZHUANG;
  all.set('dazhuang', {
    spec: dzSpec,
    label: dzSpec.hasOverride ? '大壮（原装 · 已修改）' : '大壮（原装）'
  });
  for (const c of registry.list()) {
    if (c.id !== 'dazhuang') all.set(c.id, { spec: c, label: `${c.name}（已安装）` });
  }
  for (const [key, item] of sessionChars) {
    all.set(key, item);
  }

  sel.innerHTML = '';
  for (const [key, item] of all) {
    const opt = document.createElement('option');
    opt.value = key;
    opt.textContent = item.label;
    sel.appendChild(opt);
  }
  if (all.has(CS.curSessionKey)) sel.value = CS.curSessionKey;
  else if (CS.curSpec && all.has(CS.curSpec.id)) sel.value = CS.curSpec.id;

  const vSel = $('varSelect');
  const vars = (CS.curSpec && CS.curSpec.variants && CS.curSpec.variants.length)
    ? CS.curSpec.variants : [{ id: 'default', name: '默认' }];
  vSel.innerHTML = '';
  for (const v of vars) {
    const opt = document.createElement('option');
    opt.value = v.id;
    opt.textContent = v.name == null ? v.id : v.name;
    vSel.appendChild(opt);
  }
  if (!vars.some(v => v.id === CS.curVariant)) CS.curVariant = vars[0].id;
  vSel.value = CS.curVariant;

  const canModify = canModifyCurCharMeta();
  if ($('btnRenameChar')) $('btnRenameChar').style.display = canModify ? 'inline-block' : 'none';
  if ($('btnNewChar')) $('btnNewChar').style.display = bridge.isDesktop() ? 'inline-block' : 'none';
  if ($('btnDeleteChar')) $('btnDeleteChar').style.display = canModify ? 'inline-block' : 'none';
  if ($('btnNewVariant')) $('btnNewVariant').style.display = canModify ? 'inline-block' : 'none';
  if ($('btnDeleteVariant')) {
    $('btnDeleteVariant').style.display = (canModify && vars.length > 1) ? 'inline-block' : 'none';
  }
  if ($('btnRenameVariant')) {
    $('btnRenameVariant').style.display = canModify ? 'inline-block' : 'none';
  }
  if ($('btnDeleteActTop')) {
    $('btnDeleteActTop').style.display = (CS.curSpec && CS.curSpec.actions && CS.curSpec.actions.length > 1) ? 'inline-block' : 'none';
  }
  if ($('btnResetBuiltin')) {
    $('btnResetBuiltin').style.display = (bridge.isDesktop() && CS.curSpec && CS.curSpec.builtin && CS.curSpec.hasOverride)
      ? 'inline-block' : 'none';
  }

  updateSaveUI();
}

export function bindThumbFallback(img, urls, spec, relFile) {
  const list = Array.isArray(urls) ? urls.filter(Boolean) : [];
  if (spec && spec.blobMap instanceof Map && relFile) {
    const fname = String(relFile).split('/').pop().toLowerCase();
    for (const [k, u] of spec.blobMap.entries()) {
      if (k.split('/').pop().toLowerCase() === fname && u && !list.includes(u)) list.push(u);
    }
  }
  let idx = 0;
  img.addEventListener('error', () => {
    idx += 1;
    if (idx < list.length) {
      img.src = list[idx];
    } else {
      img.style.visibility = 'hidden';
    }
  });
  if (list[0]) img.src = list[0];
  else img.style.visibility = 'hidden';
}


export function reorderActionByIndex(fromIdx, toIdx) {
  if (!CS.curSpec || fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;
  if (fromIdx >= CS.curSpec.actions.length || toIdx >= CS.curSpec.actions.length) return;
  const [moved] = CS.curSpec.actions.splice(fromIdx, 1);
  CS.curSpec.actions.splice(toIdx, 0, moved);
  CS.curSpec.actionMap = new Map(CS.curSpec.actions.map(a => [a.id, a]));
  CS.curSpec.orderUpdatedAt = Date.now();
  renderActionList();
  updateExportBox();
  drawPreviews();
  markDirtyAndScheduleAutoSave({ historyKey: 'reorder_actions' });
  setToast(`已调整动作顺序：「${moved.label}」 → 第 ${toIdx + 1} 位`);
}

export function renderActionList() {
  const list = $('poseList');
  list.innerHTML = '';
  const total = CS.curSpec.actions.length;
  CS.curSpec.actions.forEach((act, idx) => {
    const item = document.createElement('div');
    item.className = 'pose-item' + (act.id === CS.curActId ? ' active' : '');
    item.dataset.key = act.id;
    item.draggable = total > 1;
    const f0 = act.frames[0] || {};
    const eff0File = effectiveFrameFile(act, 0);
    const edited0 = editedAssets.get(assetKey(CS.curVariant, eff0File));
    const thumbUrls = edited0 ? [edited0.thumbUrl] : resolveAssetUrls(CS.curSpec, CS.curVariant, eff0File, {
      assetRoot: assetRootFor(CS.curSpec),
      baseUrl: CS.curSpec.baseUrl
    });
    const binds = actionBindingBadges(act.id);
    const hasEdited = act.frames.some((fr, fi) => editedAssets.has(assetKey(CS.curVariant, effectiveFrameFile(act, fi))));
    const hasCustomFx = !!(act.effects && typeof act.effects === 'object' && Object.keys(act.effects).length > 0);
    const hasCustomDot = !!(act.userEdited || hasCustomFx || hasEdited);
    const ef0 = effectiveFrameParams(act, 0);
    const axStr = Number.isFinite(ef0.ax) ? ef0.ax : 'auto';
    const ayStr = Number.isFinite(ef0.ay) ? ef0.ay : 'auto';
    const sStr = Number.isFinite(ef0.s) ? ef0.s.toFixed(2) : 'auto';
    item.innerHTML = `
      <img alt="">
      <div class="pose-meta">
        <div class="pose-name">
          ${hasCustomDot ? '<span title="已自定义修改" style="display:inline-block;width:6px;height:6px;border-radius:50%;background:#38bdf8;margin-right:4px;vertical-align:middle;flex-shrink:0"></span>' : ''}<span>${escHtml(act.label)}</span>
          ${act.frames.length > 1 ? `<span class="tag">${act.frames.length}帧</span>` : ''}
          ${hasEdited ? '<span class="tag matte">已抠图</span>' : ''}
          ${binds.map(b => `<span class="tag bind">${escHtml(b)}</span>`).join('')}
        </div>
        <div class="pose-coord">(${axStr}, ${ayStr}) · s=${sStr}</div>
      </div>
      ${total > 1 ? `<div class="pose-ord-btns">
        <button type="button" data-move="-1" title="上移"${idx === 0 ? ' disabled' : ''}>↑</button>
        <button type="button" data-move="top" title="置顶"${idx === 0 ? ' disabled' : ''}>⤒</button>
        <button type="button" data-move="1" title="下移"${idx === total - 1 ? ' disabled' : ''}>↓</button>
        <button type="button" data-move="bottom" title="置底"${idx === total - 1 ? ' disabled' : ''}>⤓</button>
      </div>` : ''}`;
    const thumbImg = item.querySelector('img');
    // 缩略图本身默认可拖，会劫持整行拖拽排序变成拖图片；关掉后拖任意位置都是拖整行
    if (thumbImg) {
      thumbImg.draggable = false;
      thumbImg.style.transform = thumbTransformCss(ef0);
    }
    bindThumbFallback(thumbImg, thumbUrls, CS.curSpec, f0.file);
    item.onclick = () => selectAction(act.id);
    item.oncontextmenu = ev => {
      ev.preventDefault();
      deleteActionById(act.id);
    };
    item.querySelectorAll('[data-move]').forEach(btn => {
      btn.onclick = ev => {
        ev.stopPropagation();
        const mv = btn.dataset.move;
        if (mv === 'top') reorderActionByIndex(idx, 0);
        else if (mv === 'bottom') reorderActionByIndex(idx, total - 1);
        else reorderActionByIndex(idx, idx + (Number(mv) || 0));
      };
    });
    if (total > 1) {
      item.addEventListener('dragstart', ev => {
        CS.draggingActionId = act.id;
        item.classList.add('dragging');
        if (ev.dataTransfer) {
          ev.dataTransfer.effectAllowed = 'move';
          try { ev.dataTransfer.setData('text/plain', act.id); } catch (_) {}
        }
      });
      item.addEventListener('dragend', () => {
        CS.draggingActionId = null;
        list.querySelectorAll('.pose-item').forEach(el => {
          el.classList.remove('dragging', 'drag-over-top', 'drag-over-bot');
        });
      });
      item.addEventListener('dragover', ev => {
        if (!CS.draggingActionId || CS.draggingActionId === act.id) return;
        ev.preventDefault();
        const rect = item.getBoundingClientRect();
        const before = ev.clientY < rect.top + rect.height * 0.5;
        item.classList.toggle('drag-over-top', before);
        item.classList.toggle('drag-over-bot', !before);
      });
      item.addEventListener('dragleave', () => {
        item.classList.remove('drag-over-top', 'drag-over-bot');
      });
      item.addEventListener('drop', ev => {
        ev.preventDefault();
        item.classList.remove('drag-over-top', 'drag-over-bot');
        const srcId = CS.draggingActionId || (ev.dataTransfer && ev.dataTransfer.getData('text/plain'));
        if (!srcId || srcId === act.id) return;
        const fromIdx = CS.curSpec.actions.findIndex(a => a.id === srcId);
        let toIdx = CS.curSpec.actions.findIndex(a => a.id === act.id);
        if (fromIdx < 0 || toIdx < 0) return;
        const rect = item.getBoundingClientRect();
        const before = ev.clientY < rect.top + rect.height * 0.5;
        if (!before) toIdx += 1;
        if (fromIdx < toIdx) toIdx -= 1;
        reorderActionByIndex(fromIdx, toIdx);
      });
    }
    list.appendChild(item);
  });
}

export function refreshListRow(actId) {
  const item = document.querySelector(`.pose-item[data-key="${actId}"]`);
  const act = CS.curSpec.actionMap.get(actId);
  if (!item || !act) return;
  const f = effectiveFrameParams(act, actId === CS.curActId ? CS.curFrameIdx : 0);
  const axStr = Number.isFinite(f.ax) ? f.ax : 'auto';
  const ayStr = Number.isFinite(f.ay) ? f.ay : 'auto';
  const sStr = Number.isFinite(f.s) ? f.s.toFixed(2) : 'auto';
  item.querySelector('.pose-coord').textContent = `(${axStr}, ${ayStr}) · s=${sStr}`;
  const thumbImg = item.querySelector('img');
  if (thumbImg) thumbImg.style.transform = thumbTransformCss(f);
}

// 显示尺寸作用域分段开关：仅多帧动作显示；标签随模式变，当前帧模式醒目色防误改
export function updateScaleScopeUI(act) {
  const row = $('scaleScopeRow');
  const multi = !!(act && Array.isArray(act.frames) && act.frames.length > 1);
  if (row) row.style.display = multi ? 'flex' : 'none';
  const frameMode = multi && CS.scaleScope === 'frame';
  const btnAll = $('btnScaleAll'), btnFrame = $('btnScaleFrame'), label = $('inSLabel');
  if (btnAll) btnAll.classList.toggle('active', !frameMode);
  if (btnFrame) btnFrame.classList.toggle('active', frameMode);
  if (label) {
    label.textContent = frameMode ? '显示尺寸（当前帧）' : '显示尺寸（全部帧）';
    label.classList.toggle('scope-frame', frameMode);
  }
}

// 帧尺寸偏离标记：与本动作各帧 s 中位数相对偏差 >1% 的帧（跨坐标系帧 s 本就不同，标记仅作提示）
export function frameScaleDeviations(act) {
  const n = act && Array.isArray(act.frames) ? act.frames.length : 0;
  if (n <= 1) return [];
  const scales = act.frames.map((_, i) => effectiveFrameParams(act, i).s);
  const valid = scales.filter(v => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (!valid.length) return scales.map(() => false);
  const med = valid[Math.floor(valid.length / 2)];
  return scales.map(v => Number.isFinite(v) && v > 0 && Math.abs(v - med) / med > 0.01);
}

export function refreshFrameSelectorUI(act, rawCount = 0) {
  const fc = $('frameCtrl');
  const sel = $('frameSelect');
  const delBtn = $('btnDelFrame');
  const syncBtn = $('btnSyncFrames');
  const cfgCount = act && Array.isArray(act.frames) ? act.frames.length : 0;
  const count = Math.max(cfgCount, rawCount || 0);
  updateScaleScopeUI(act);
  if (act && count > 1) {
    fc.style.display = 'flex';
    const devs = count === cfgCount ? frameScaleDeviations(act) : [];
    sel.innerHTML = Array.from({ length: count }, (_, i) =>
      `<option value="${i}">帧 ${i + 1}/${count}${devs[i] ? ' · 尺寸偏离' : ''}</option>`).join('');
    CS.curFrameIdx = clamp(CS.curFrameIdx, 0, count - 1);
    sel.value = String(CS.curFrameIdx);
    if (delBtn) delBtn.style.display = 'inline-block';
    if (syncBtn) {
      const singleFileAnim = cfgCount <= 1;
      syncBtn.disabled = singleFileAnim;
      syncBtn.title = singleFileAnim
        ? '单文件动图全部帧共用第 0 帧锚点，无需同步锚点'
        : '点击后把当前帧的锚点 ax/ay 一次性同步到本动作所有帧（跨坐标系自动换算，不动显示尺寸）；同步后仍可单帧修改';
    }
  } else {
    fc.style.display = 'none';
    CS.curFrameIdx = 0;
    if (delBtn) delBtn.style.display = 'none';
    if (syncBtn) {
      syncBtn.disabled = true;
      syncBtn.title = '只有一帧，无需同步锚点';
    }
  }
}

export async function selectAction(actId, fitView = false) {
  if (!CS.curSpec.actionMap.has(actId)) {
    actId = CS.curSpec.actions[0] ? CS.curSpec.actions[0].id : '';
  }
  CS.curActId = actId;
  CS.curFrameIdx = 0;
  CS.scaleScope = 'all'; // 切动作回默认全部帧，防当前帧模式粘性误改
  CS.selectedBox = null;
  CS.boxInteract = null;
  CS.previewBlinkCache = { key: '', canvas: null };
  CS.compareOriginal = false;
  CS.curStroke = null;
  CS.hoverSample = { key: '', canvas: null, data: null, w: 0, h: 0 };
  CS.mattePreviewCache = { key: '', canvas: null };
  document.querySelectorAll('.pose-item').forEach(el => el.classList.toggle('active', el.dataset.key === actId));
  const act = CS.curSpec.actionMap.get(CS.curActId);
  if (!act) return;

  const rawList = await getRawActionMedia(CS.curSpec, CS.curVariant, act);
  refreshFrameSelectorUI(act, rawList.length);

  if (CS.matteOpen) {
    const rawItem = rawList[0];
    loadMatteStateForCurrentFrame(rawItem ? rawItem.source : null, true);
  } else {
    syncMatteStatusBadge();
  }

  await syncInputs();
  if (fitView) await fitZoomToView();
  else await drawEditor();
  drawPreviews();
}


// 微动/特效分组：微动只留前四项（左右摆/上下点头/旋转/呼吸），其余（含冒爱心/点击出汗）归特效
export const MICRO_TAB_MODES = ['sway', 'nod', 'rotate', 'breath'];
export function applyMicroGroupUI(group) {
  const sel = $('microMode');
  if (sel) {
    for (const opt of sel.options) {
      const inGroup = group === 'fx' ? !MICRO_TAB_MODES.includes(opt.value) : MICRO_TAB_MODES.includes(opt.value);
      opt.hidden = !inGroup;
      opt.disabled = !inGroup;
    }
    if (group === 'fx' && MICRO_TAB_MODES.includes(sel.value)) sel.value = 'scratch';
    if (group !== 'fx' && !MICRO_TAB_MODES.includes(sel.value)) sel.value = 'sway';
  }
  const lbl = $('microOnLabel');
  if (lbl) lbl.textContent = group === 'fx' ? '特效' : '微动';
  const clr = $('btnClearMicro');
  if (clr) clr.textContent = group === 'fx' ? '清除特效' : '清除微动';
}

export async function setEditMode(m) {
  // 显式切微动/特效页签时清掉异组选中选区，否则 syncMicroInputs 会按选中选区
  // 把页签拽回另一组，用户点微动页签却停在特效（点选选区自动切页签走 syncMicroInputs，不受影响）
  if ((m === 'micro' || m === 'fx') && CS.selectedBox && CS.selectedBox.kind === 'micro') {
    const act0 = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
    const reg0 = act0 ? microRegionsOf(effectiveMicroMotionCfg(act0, CS.curFrameIdx))[CS.selectedBox.index || 0] : null;
    if (reg0 && isMicroFxMode(reg0.mode) !== (m === 'fx')) CS.selectedBox = null;
  }
  CS.editMode = m;
  $('modeAnchor').classList.toggle('active', m === 'anchor');
  $('modeGrab').classList.toggle('active', m === 'grab');
  $('modeEyedropper').classList.toggle('active', m === 'eyedropper');
  $('modeHole').classList.toggle('active', m === 'hole');
  $('modeErase').classList.toggle('active', m === 'erase');
  $('modeRestore').classList.toggle('active', m === 'restore');
  const microBtn = $('modeMicro');
  if (microBtn) microBtn.classList.toggle('active', m === 'micro');
  const fxBtn = $('modeFx');
  if (fxBtn) fxBtn.classList.toggle('active', m === 'fx');
  for (const [id, mode] of [['modeAnchor','anchor'],['modeGrab','grab'],['modeEyes','eyes'],['modeMicro','micro'],['modeFx','fx']]) {
    const b = $(id);
    if (b) b.setAttribute('aria-selected', m === mode ? 'true' : 'false');
  }
  if (m === 'micro' || m === 'fx') applyMicroGroupUI(m);
  const eyesBtn = $('modeEyes');
  if (eyesBtn) eyesBtn.classList.toggle('active', m === 'eyes');
  $('brushSizeWrap').style.display = (m === 'erase' || m === 'restore') ? 'flex' : 'none';
  const c = $('editCanvas');
  c.classList.toggle('eyedropper', m === 'eyedropper');
  c.classList.toggle('hole', m === 'hole');
  const act = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
  $('btnClearGrab').style.display = (act && effectiveGrabPoint(act)) ? 'inline-block' : 'none';
  if (!['eyedropper', 'hole', 'erase', 'restore'].includes(m)) await syncInputs();
  drawEditor();
}

export async function syncInputs() {
  const act = CS.curSpec.actionMap.get(CS.curActId);
  if (!act) return;
  const media = await getActionMedia(CS.curSpec, CS.curVariant, act);
  const mf = media[Math.min(CS.curFrameIdx, media.length - 1)];
  const coordIdx = resolveFrameCoordIdx(media, CS.curFrameIdx, act.frames.length);
  const f = effectiveFrameParams(act, coordIdx);
  if (mf) $('imgSizeBadge').textContent = `原图 ${mf.w}×${mf.h}`;

  if ((!Number.isFinite(f.ax) || !Number.isFinite(f.ay) || !Number.isFinite(f.s)) && mf) {
    const fit = computeAutoFit(mf.source, CS.curSpec.canvas);
    if (!Number.isFinite(f.ax)) f.ax = fit.ax;
    if (!Number.isFinite(f.ay)) f.ay = fit.ay;
    if (!Number.isFinite(f.s)) {
      const cw = CS.curSpec.canvas.width, ch = CS.curSpec.canvas.height;
      f.s = (mf.w > cw * 0.92 || mf.h > ch * 0.92 || (fit.bounds.w < cw * 0.22 && fit.bounds.h < ch * 0.22))
        ? fit.s : 1.0;
    }
  }
  if (!Number.isFinite(f.ax)) f.ax = 150;
  if (!Number.isFinite(f.ay)) f.ay = 300;
  if (!Number.isFinite(f.s)) f.s = 1.0;

  if (CS.editMode === 'grab') {
    const gp = effectiveGrabPoint(act) || { x: Math.round(f.ax), y: 12 };
    $('inAx').value = Math.round(gp.x);
    $('inAy').value = Math.round(gp.y);
  } else {
    $('inAx').value = Math.round(f.ax);
    $('inAy').value = Math.round(f.ay);
  }
  $('inS').value = String(Number(f.s.toFixed(4)));
  if ($('inFrameDur') && document.activeElement !== $('inFrameDur')) {
    $('inFrameDur').value = String(act.frameDur || 0.24);
  }
  $('inSRange').value = clamp(f.s, 0.02, 8);
  if ($('inImgRot')) $('inImgRot').value = String(Math.round(Number(f.rot) || 0));
  if ($('chkFlipX')) $('chkFlipX').checked = !!f.flipX;
  if ($('chkFlipY')) $('chkFlipY').checked = !!f.flipY;
  if ($('inActId') && document.activeElement !== $('inActId')) $('inActId').value = act.id || '';
  if ($('inActLabel') && document.activeElement !== $('inActLabel')) $('inActLabel').value = act.label || '';
  if ($('inFrameFile') && document.activeElement !== $('inFrameFile')) {
    const effRel = effectiveFrameFile(act, CS.curFrameIdx);
    $('inFrameFile').value = effRel ? String(effRel).split('/').pop() : '';
  }
  $('btnClearGrab').style.display = effectiveGrabPoint(act) ? 'inline-block' : 'none';
  syncMicroInputs();
  updateExportBox();
}


// ---------------- 可拖动窗格分割线 + JSON 弹窗 + 完整动作属性与改 ID ----------------
export const PANE_WIDTHS_KEY = 'deskboy.calibrator.paneWidths';
export const DEFAULT_LEFT_W = 265;
export const DEFAULT_RIGHT_W = 400;

export function applyPaneWidths(leftW, rightW, save = false) {
  const mainEl = document.querySelector('main');
  if (!mainEl) return;
  const totalW = mainEl.clientWidth || window.innerWidth || 1280;
  const minCenter = 320;
  let lw = clamp(Math.round(Number(leftW) || DEFAULT_LEFT_W), 170, 520);
  let rw = clamp(Math.round(Number(rightW) || DEFAULT_RIGHT_W), 260, 720);
  if (lw + rw + minCenter + 10 > totalW) {
    const excess = lw + rw + minCenter + 10 - totalW;
    const takeR = Math.min(Math.max(0, rw - 260), Math.ceil(excess * 0.55));
    rw -= takeR;
    const takeL = Math.min(Math.max(0, lw - 170), excess - takeR);
    lw -= takeL;
  }
  mainEl.style.setProperty('--left-w', `${lw}px`);
  mainEl.style.setProperty('--right-w', `${rw}px`);
  if (save) {
    try { localStorage.setItem(PANE_WIDTHS_KEY, JSON.stringify({ leftW: lw, rightW: rw })); } catch (_) {}
  }
}

export function initSplitters() {
  const mainEl = document.querySelector('main');
  const sL = $('splitLeft');
  const sR = $('splitRight');
  if (!mainEl) return;
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(PANE_WIDTHS_KEY) || 'null'); } catch (_) {}
  let curL = saved && Number.isFinite(saved.leftW) ? saved.leftW : DEFAULT_LEFT_W;
  let curR = saved && Number.isFinite(saved.rightW) ? saved.rightW : DEFAULT_RIGHT_W;
  applyPaneWidths(curL, curR, false);

  let resizeRaf = 0;
  const schedulePreviewFit = () => {
    if (resizeRaf) return;
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0;
      if (CS.curSpec && CS.previewFit && CS.previewTab === 'seat') drawSeatPreview();
    });
  };
  const readNumVar = (name, fallback) => {
    const v = parseFloat(getComputedStyle(mainEl).getPropertyValue(name));
    return Number.isFinite(v) ? v : fallback;
  };
  const wire = (handle, side) => {
    if (!handle) return;
    handle.addEventListener('dblclick', () => {
      if (side === 'left') curL = DEFAULT_LEFT_W; else curR = DEFAULT_RIGHT_W;
      applyPaneWidths(curL, curR, true);
      schedulePreviewFit();
    });
    handle.addEventListener('pointerdown', ev => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      handle.classList.add('dragging');
      try { handle.setPointerCapture(ev.pointerId); } catch (_) {}
      const startX = ev.clientX;
      const startL = readNumVar('--left-w', DEFAULT_LEFT_W);
      const startR = readNumVar('--right-w', DEFAULT_RIGHT_W);
      const onMove = mv => {
        const dx = mv.clientX - startX;
        if (side === 'left') curL = startL + dx;
        else curR = startR - dx;
        applyPaneWidths(curL, curR, false);
        schedulePreviewFit();
      };
      const onUp = () => {
        handle.classList.remove('dragging');
        handle.removeEventListener('pointermove', onMove);
        handle.removeEventListener('pointerup', onUp);
        handle.removeEventListener('pointercancel', onUp);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        curL = readNumVar('--left-w', DEFAULT_LEFT_W);
        curR = readNumVar('--right-w', DEFAULT_RIGHT_W);
        applyPaneWidths(curL, curR, true);
        schedulePreviewFit();
      };
      handle.addEventListener('pointermove', onMove);
      handle.addEventListener('pointerup', onUp);
      handle.addEventListener('pointercancel', onUp);
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
  };
  wire(sL, 'left');
  wire(sR, 'right');

  // 右侧预览区与属性参数区上下拖拽分隔条
  const sV = $('splitPreviewProps');
  const propPanel = $('propPanel');
  const previewPane = propPanel && propPanel.parentElement;
  const PROPS_KEY = 'deskboy.calibrator.propsH';
  const DEFAULT_PROPS_H = 230;
  const MIN_PROPS_H = 96;
  const MIN_PREVIEW_BODY_H = 120;
  let curPropsH = DEFAULT_PROPS_H;
  try {
    const savedH = Number(localStorage.getItem(PROPS_KEY));
    if (Number.isFinite(savedH) && savedH >= MIN_PROPS_H) curPropsH = savedH;
  } catch (_) {}
  const applyPropsHeight = (h, persist = false) => {
    if (!previewPane) return;
    const totalH = previewPane.clientHeight || 520;
    const tabsH = previewPane.querySelector('.preview-tabs')?.offsetHeight || 34;
    const splitH = sV ? (sV.offsetHeight || 6) : 6;
    const maxH = Math.max(MIN_PROPS_H, totalH - tabsH - splitH - MIN_PREVIEW_BODY_H);
    const clamped = clamp(Math.round(h), MIN_PROPS_H, maxH);
    previewPane.style.setProperty('--props-h', `${clamped}px`);
    curPropsH = clamped;
    if (persist) {
      try { localStorage.setItem(PROPS_KEY, String(clamped)); } catch (_) {}
    }
  };
  const syncPropsSplitterVisibility = () => {
    if (!sV || !propPanel) return;
    sV.style.display = propPanel.open ? '' : 'none';
  };
  if (sV && propPanel && previewPane) {
    applyPropsHeight(curPropsH, false);
    syncPropsSplitterVisibility();
    propPanel.addEventListener('toggle', () => {
      syncPropsSplitterVisibility();
      if (propPanel.open) applyPropsHeight(curPropsH, false);
      schedulePreviewFit();
    });
    sV.addEventListener('dblclick', () => {
      curPropsH = DEFAULT_PROPS_H;
      applyPropsHeight(curPropsH, true);
      schedulePreviewFit();
    });
    sV.addEventListener('pointerdown', ev => {
      if (ev.button !== 0 || !propPanel.open) return;
      ev.preventDefault();
      sV.classList.add('dragging');
      try { sV.setPointerCapture(ev.pointerId); } catch (_) {}
      const startY = ev.clientY;
      const startH = propPanel.getBoundingClientRect().height || curPropsH;
      const onMove = mv => {
        const dy = mv.clientY - startY;
        applyPropsHeight(startH - dy, false);
        schedulePreviewFit();
      };
      const onUp = () => {
        sV.classList.remove('dragging');
        sV.removeEventListener('pointermove', onMove);
        sV.removeEventListener('pointerup', onUp);
        sV.removeEventListener('pointercancel', onUp);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        applyPropsHeight(curPropsH, true);
        schedulePreviewFit();
      };
      sV.addEventListener('pointermove', onMove);
      sV.addEventListener('pointerup', onUp);
      sV.addEventListener('pointercancel', onUp);
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
  }

  window.addEventListener('resize', () => {
    applyPaneWidths(readNumVar('--left-w', curL), readNumVar('--right-w', curR), false);
    if (propPanel && propPanel.open) applyPropsHeight(curPropsH, false);
    schedulePreviewFit();
  });
}

export function isValidActionId(id) {
  if (!id || id.length > 64) return false;
  if (!/^[A-Za-z0-9_-]+$/.test(id)) return false;
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(id)) return false;
  return true;
}

export function renameActionId(oldId, rawNewId, { silent = false } = {}) {
  if (!CS.curSpec || !oldId) return { ok: false, error: '当前无动作' };
  const act = CS.curSpec.actionMap.get(oldId);
  if (!act) return { ok: false, error: '找不到目标动作' };
  const nextId = String(rawNewId || '').trim();
  if (!nextId) return { ok: false, error: '动作 ID 不能为空' };
  if (nextId === oldId) return { ok: true, id: oldId, changed: false };
  if (!isValidActionId(nextId)) {
    return { ok: false, error: 'ID 仅支持 1~64 位英文字母、数字、- 或 _，且不能为 Windows 保留名' };
  }
  if (CS.curSpec.actionMap.has(nextId)) {
    return { ok: false, error: `动作 ID「${nextId}」已存在，请换一个` };
  }
  act.id = nextId;
  act.userEdited = true;
  CS.curSpec.actionMap.delete(oldId);
  CS.curSpec.actionMap.set(nextId, act);
  if (CS.curSpec.bindings && typeof CS.curSpec.bindings === 'object') {
    for (const k of Object.keys(CS.curSpec.bindings)) {
      if (CS.curSpec.bindings[k] === oldId) CS.curSpec.bindings[k] = nextId;
    }
  }
  if (CS.curSpec.defaultAction === oldId) CS.curSpec.defaultAction = nextId;
  const newFm = new Map();
  for (const [k, v] of frameMatteMap.entries()) {
    const parts = k.split('::');
    if (parts.length >= 3 && parts[1] === oldId) {
      parts[1] = nextId;
      newFm.set(parts.join('::'), v);
    } else {
      newFm.set(k, v);
    }
  }
  frameMatteMap.clear();
  for (const [k, v] of newFm.entries()) frameMatteMap.set(k, v);
  if (CS.curActId === oldId) CS.curActId = nextId;
  if (CS.curSpec.bindings && CS.curSpec.bindings.remindThrow === nextId) {
    act.playback = 'loop';
  }
  renderActionList();
  syncInputs();
  updateExportBox();
  drawPreviews();
  markDirtyAndScheduleAutoSave();
  if (!silent) setToast(`动作 ID 已改为「${nextId}」（已同步全部绑定与配置）`);
  return { ok: true, id: nextId, changed: true };
}

export function deleteActionById(actId) {
  if (!CS.curSpec || !actId) return;
  const act = CS.curSpec.actionMap.get(actId);
  if (!act) return;
  if (CS.curSpec.actions.length <= 1) {
    return setToast('至少保留一个动作，无法删除最后一个动作', true);
  }
  openConfirmDialog({
    title: '删除动作',
    html: `确定删除动作「<b>${escHtml(act.label)}</b>」（${escHtml(act.id)}）吗？关联的交互绑定也会一并解除。`,
    onConfirm: async () => {
      const idx = CS.curSpec.actions.findIndex(a => a.id === actId);
      if (idx < 0) return;
      CS.curSpec.actions.splice(idx, 1);
      CS.curSpec.actionMap.delete(actId);
      CS.curSpec.orderUpdatedAt = Date.now();
      if (CS.curSpec.bindings && typeof CS.curSpec.bindings === 'object') {
        for (const k of Object.keys(CS.curSpec.bindings)) {
          if (CS.curSpec.bindings[k] === actId) delete CS.curSpec.bindings[k];
        }
      }
      const nextFallback = CS.curSpec.actions[Math.min(idx, CS.curSpec.actions.length - 1)]?.id || '';
      if (CS.curSpec.defaultAction === actId) {
        CS.curSpec.defaultAction = nextFallback;
        if (!CS.curSpec.bindings.default && nextFallback) CS.curSpec.bindings.default = nextFallback;
      }
      for (const k of Array.from(frameMatteMap.keys())) {
        const parts = k.split('::');
        if (parts.length >= 3 && parts[1] === actId) frameMatteMap.delete(k);
      }
      const apModal = $('actionPropsModal');
      if (apModal) apModal.hidden = true;
      renderSourceSelectors();
      renderActionList();
      await selectAction(CS.curActId === actId ? nextFallback : CS.curActId, false);
      updateExportBox();
      markDirtyAndScheduleAutoSave();
      setToast(`已删除动作「${act.label}」`);
    }
  });
}


export function refreshActionPropsMediaUI() {
  const act = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
  if (!act) return;
  const listEl = $('apFrameList');
  if (listEl) {
    listEl.innerHTML = '';
    act.frames.forEach((fr, i) => {
      const row = document.createElement('div');
      row.className = 'ap-frame-row' + (i === CS.curFrameIdx ? ' active' : '');
      const effFile = effectiveFrameFile(act, i);
      const urls = resolveAssetUrls(CS.curSpec, CS.curVariant, effFile, {
        assetRoot: assetRootFor(CS.curSpec), baseUrl: CS.curSpec.baseUrl
      });
      const edited = editedAssets.get(assetKey(CS.curVariant, effFile));
      const thumbUrls = edited ? [edited.thumbUrl] : urls;
      const fname = String(effFile || '').split('/').pop() || effFile;
      row.innerHTML = `
        <img alt="">
        <span class="fname" title="${escHtml(effFile)}">#${i + 1} ${escHtml(fname)}</span>
        <button data-ap-up="${i}" title="上移" ${i === 0 ? 'disabled' : ''}>↑</button>
        <button data-ap-dn="${i}" title="下移" ${i >= act.frames.length - 1 ? 'disabled' : ''}>↓</button>
        <button data-ap-del="${i}" class="danger" title="删除此帧" ${act.frames.length <= 1 ? 'disabled' : ''}>删</button>`;
      bindThumbFallback(row.querySelector('img'), thumbUrls, CS.curSpec, effFile);
      row.addEventListener('click', ev => {
        if (ev.target.closest('button')) return;
        CS.curFrameIdx = i;
        if ($('frameSelect')) $('frameSelect').value = String(i);
        const f = effectiveFrameParams(act, CS.curFrameIdx);
        if ($('apS')) $('apS').value = Number.isFinite(f.s) ? Number(f.s.toFixed(4)) : 1;
        if ($('apAx')) $('apAx').value = Number.isFinite(f.ax) ? Math.round(f.ax) : '';
        if ($('apAy')) $('apAy').value = Number.isFinite(f.ay) ? Math.round(f.ay) : '';
        const _ed = effectiveFrameDur(act, i); if ($('apCurFrameDur')) $('apCurFrameDur').value = Number.isFinite(_ed) ? _ed : '';
        refreshActionPropsMediaUI();
        drawEditor();
        drawPreviews();
      });
      row.querySelector('[data-ap-up]').onclick = () => {
        if (i <= 0) return;
        [act.frames[i - 1], act.frames[i]] = [act.frames[i], act.frames[i - 1]];
        syncSkinFramesSwap(act, i - 1, i);
        if (CS.curFrameIdx === i) CS.curFrameIdx = i - 1;
        else if (CS.curFrameIdx === i - 1) CS.curFrameIdx = i;
        act.userEdited = true;
        refreshFrameSelectorUI(act);
        refreshActionPropsMediaUI();
        renderActionList();
        markDirtyAndScheduleAutoSave();
      };
      row.querySelector('[data-ap-dn]').onclick = () => {
        if (i >= act.frames.length - 1) return;
        [act.frames[i], act.frames[i + 1]] = [act.frames[i + 1], act.frames[i]];
        syncSkinFramesSwap(act, i, i + 1);
        if (CS.curFrameIdx === i) CS.curFrameIdx = i + 1;
        else if (CS.curFrameIdx === i + 1) CS.curFrameIdx = i;
        act.userEdited = true;
        refreshFrameSelectorUI(act);
        refreshActionPropsMediaUI();
        renderActionList();
        markDirtyAndScheduleAutoSave();
      };
      row.querySelector('[data-ap-del]').onclick = () => {
        if (act.frames.length <= 1) return;
        act.frames.splice(i, 1);
        syncSkinFramesDelete(act, i);
        CS.curFrameIdx = clamp(CS.curFrameIdx, 0, act.frames.length - 1);
        act.userEdited = true;
        refreshFrameSelectorUI(act);
        refreshActionPropsMediaUI();
        renderActionList();
        drawEditor();
        drawPreviews();
        markDirtyAndScheduleAutoSave();
      };
      listEl.appendChild(row);
    });
  }
  const cVal = CS.apClosedDraft !== null ? CS.apClosedDraft : ((effectiveBlinkCfg(act).closedFile) || '');
  if ($('apClosedInfo')) $('apClosedInfo').textContent = cVal ? String(cVal).split('/').pop() : '无';
  const effP = effectiveProjectile(act);
  const pVal = CS.apProjDraft !== null ? CS.apProjDraft : ((effP && effP.file) || '');
  if ($('apProjInfo')) $('apProjInfo').textContent = pVal ? String(pVal).split('/').pop() : '无';
  if ($('apProjLaunch')) $('apProjLaunch').max = String(Math.max(0, act.frames.length - 1));
}

export function openActionPropsModal() {
  const act = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
  if (!act) return;
  CS.apProjDraft = null;
  CS.apClosedDraft = null;
  if ($('apTitle')) $('apTitle').textContent = isMultiVariantSpec()
    ? `动作属性 · ${act.label} (${act.id}) · 皮肤：${currentVariantLabel()}`
    : `动作属性 · ${act.label} (${act.id})`;
  if ($('apId')) $('apId').value = act.id;
  if ($('apLabel')) $('apLabel').value = act.label || '';
  if ($('apCat')) $('apCat').value = act.category || 'idle';
  if ($('apPlayback')) $('apPlayback').value = act.playback || 'loop';
  if ($('apFrameDur')) $('apFrameDur').value = act.frameDur || 0.24;
  const effDurVal = effectiveFrameDur(act, CS.curFrameIdx);
  if ($('apCurFrameDur')) $('apCurFrameDur').value = Number.isFinite(effDurVal) ? effDurVal : '';
  const dw = Array.isArray(act.dwell) && act.dwell.length >= 2 ? act.dwell : [8, 18];
  if ($('apDwellMin')) $('apDwellMin').value = dw[0];
  if ($('apDwellMax')) $('apDwellMax').value = dw[1];
  const ef = effectiveFrameParams(act, CS.curFrameIdx);
  if ($('apS')) $('apS').value = Number.isFinite(ef.s) ? Number(ef.s.toFixed(4)) : 1;
  if ($('apAx')) $('apAx').value = Number.isFinite(ef.ax) ? Math.round(ef.ax) : '';
  if ($('apAy')) $('apAy').value = Number.isFinite(ef.ay) ? Math.round(ef.ay) : '';
  const bl = effectiveBlinkCfg(act);
  if ($('apBlinkMode')) {
    $('apBlinkMode').value = bl.mode === 'frame' ? 'frame' : (bl.mode === 'off' || bl.mode === 'none' ? 'off' : 'auto');
  }
  const effProjOpen = effectiveProjectile(act);
  if ($('apProjLaunch')) {
    $('apProjLaunch').value = String((effProjOpen && Number.isFinite(effProjOpen.launchFrame)) ? effProjOpen.launchFrame : Math.max(0, act.frames.length - 1));
  }
  if ($('apProjFlyDur')) {
    const fd = Number(effProjOpen && effProjOpen.flyDur);
    $('apProjFlyDur').value = String(Number.isFinite(fd) && fd > 0 ? fd : 0.5);
  }
  const bGrid = $('apBindingsGrid');
  if (bGrid) {
    bGrid.innerHTML = BINDING_SLOTS.map(s => {
      const checked = CS.curSpec.bindings && CS.curSpec.bindings[s.key] === act.id;
      return `<label class="ap-bind-opt" title="${escHtml(s.desc)}">
        <input type="checkbox" data-ap-bind="${escHtml(s.key)}" ${checked ? 'checked' : ''}>
        <span>${escHtml(s.label)}</span>
      </label>`;
    }).join('');
  }
  if ($('apErr')) $('apErr').textContent = '';
  refreshActionPropsMediaUI();
  if ($('actionPropsModal')) $('actionPropsModal').hidden = false;
}

export async function addBase3ActionsFromBarefoot() {
  if (!CS.curSpec) return;
  // 三基础动作直接读取当前内置角色「白内 · 光脚」版的动作数据
  // （含微动等全部参数），不再另行内置一份硬编码参数
  const defs = deriveBuiltinBarefootBaseActions();
  const addedLabels = [];
  const usedIds = new Set(CS.curSpec.actions.map(a => String(a.id || '').toLowerCase()));
  if (!(CS.curSpec.blobMap instanceof Map)) CS.curSpec.blobMap = new Map();
  if (!CS.curSpec.bindings || typeof CS.curSpec.bindings !== 'object') CS.curSpec.bindings = {};
  const cv = CS.curSpec.canvas || { width: 600, height: 712, anchorX: 284, anchorY: 496, headTopY: 125, feetY: 605 };
  let minX = 0, minY = 0, maxX = cv.width, maxY = cv.height;
  for (const d of defs) {
    const act = JSON.parse(JSON.stringify(d.action));
    let aid = act.id;
    let k = 2;
    while (usedIds.has(aid.toLowerCase())) aid = `${act.id}_${k++}`;
    let ok = true;
    for (let fi = 0; fi < act.frames.length; fi++) {
      const src = d.frameSrcs[fi] || d.src;
      const resp = await fetch(src).catch(() => null);
      if (!resp || !resp.ok) {
        setToast(`读取内置素材失败：${src}`, true);
        ok = false;
        break;
      }
      const bytes = new Uint8Array(await resp.arrayBuffer());
      const ext = (String(act.frames[fi].file).split('.').pop() || 'webp').toLowerCase();
      const file = fi === 0 ? `actions/base_${act.id}.${ext}` : `actions/base_${act.id}_${fi + 1}.${ext}`;
      act.frames[fi].file = file;
      const url = URL.createObjectURL(new Blob([bytes], { type: 'image/webp' }));
      setBlobMapUrl(CS.curSpec.blobMap, [file, file.toLowerCase()], url);
      if (CS.curSpec.rawFileMap instanceof Map) CS.curSpec.rawFileMap.set(file, bytes);
      if (CS.curSpec.installed || CS.curSpec.builtin) pendingRawBlobs.set(file, bytes);
    }
    if (!ok) continue;
    usedIds.add(aid.toLowerCase());
    act.id = aid;
    const f0 = act.frames[0];
    const x0 = cv.anchorX - f0.ax * f0.s;
    const y0 = cv.anchorY - f0.ay * f0.s;
    const x1 = x0 + d.w * f0.s;
    const y1 = y0 + d.h * f0.s;
    if (x0 < minX) minX = x0;
    if (y0 < minY) minY = y0;
    if (x1 > maxX) maxX = x1;
    if (y1 > maxY) maxY = y1;
    CS.curSpec.actions.push(act);
    CS.curSpec.actionMap.set(aid, act);
    CS.curSpec.bindings[d.slot] = aid;
    addedLabels.push(act.label);
  }
  if (!addedLabels.length) return;
  // 若目标角色画布过小（如旧版 600×600），安全扩展四边并同步平移锚点，避免新增动作被裁切
  const padL = Math.ceil(Math.max(0, -minX));
  const padT = Math.ceil(Math.max(0, -minY));
  const padR = Math.ceil(Math.max(0, maxX - cv.width));
  const padB = Math.ceil(Math.max(0, maxY - cv.height));
  let expandedNote = '';
  if (padL || padT || padR || padB) {
    cv.width += padL + padR;
    cv.height += padT + padB;
    cv.anchorX += padL;
    cv.anchorY += padT;
    cv.headTopY = (Number.isFinite(cv.headTopY) ? cv.headTopY : 125) + padT;
    cv.feetY = (Number.isFinite(cv.feetY) ? cv.feetY : 605) + padT;
    CS.curSpec.canvas = cv;
    syncCanvasInputs();
    expandedNote = `，并自动扩展画布至 ${cv.width}×${cv.height}`;
  }
  renderSourceSelectors();
  renderActionList();
  updateExportBox();
  drawEditor();
  drawPreviews();
  markDirtyAndScheduleAutoSave();
  setToast(`已添加基础动作：${addedLabels.join('、')}（白内·光脚形象）${expandedNote}`);
}

export function wireActionPropsAndJsonUI() {
  if ($('btnAddActionLeft')) $('btnAddActionLeft').onclick = () => $('inImgs').click();
  if ($('btnAddBase3Actions')) $('btnAddBase3Actions').onclick = () => addBase3ActionsFromBarefoot();
  if ($('btnDeleteActTop')) $('btnDeleteActTop').onclick = () => deleteActionById(CS.curActId);
  if ($('btnRenameActId')) {
    $('btnRenameActId').onclick = () => {
      const res = renameActionId(CS.curActId, $('inActId').value);
      if (!res.ok) setToast(res.error, true);
    };
  }
  if ($('inActId')) {
    $('inActId').addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const res = renameActionId(CS.curActId, $('inActId').value);
        if (!res.ok) setToast(res.error, true);
      }
    });
  }
  if ($('btnActionProps')) $('btnActionProps').onclick = openActionPropsModal;
  const closeAp = () => { if ($('actionPropsModal')) $('actionPropsModal').hidden = true; };
  if ($('btnApCloseX')) $('btnApCloseX').onclick = closeAp;
  if ($('apCancel')) $('apCancel').onclick = closeAp;
  if ($('apDeleteAct')) $('apDeleteAct').onclick = () => deleteActionById(CS.curActId);
  if ($('apBtnReplaceFrame')) $('apBtnReplaceFrame').onclick = () => $('inReplaceImg').click();
  if ($('apBtnImportFrame')) $('apBtnImportFrame').onclick = () => $('inImportFrameImgs').click();
  if ($('apBtnPickClosed')) $('apBtnPickClosed').onclick = () => $('inClosedImg').click();
  if ($('apBtnClearClosed')) {
    $('apBtnClearClosed').onclick = () => {
      CS.apClosedDraft = '';
      if ($('apBlinkMode') && $('apBlinkMode').value === 'frame') $('apBlinkMode').value = 'auto';
      refreshActionPropsMediaUI();
    };
  }
  if ($('apBtnPickProj')) $('apBtnPickProj').onclick = () => $('inProjectileImg').click();
  if ($('apBtnClearProj')) {
    $('apBtnClearProj').onclick = () => {
      CS.apProjDraft = '';
      refreshActionPropsMediaUI();
    };
  }
  if ($('inProjectileImg')) {
    $('inProjectileImg').onchange = async e => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      const act = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
      if (!file || !act) return;
      const proxy = await normalizeUploadedStaticProxy(file);
      const rel = isMultiVariantSpec()
        ? `actions/${sanitizeId(act.id, 'act')}_${sanitizeId(CS.curVariant, 'skin')}_proj${proxy.ext}`
        : `actions/${sanitizeId(act.id, 'act')}_proj${proxy.ext}`;
      const bytes = proxy.bytes;
      if (!(CS.curSpec.blobMap instanceof Map)) CS.curSpec.blobMap = new Map();
      setBlobMapUrl(CS.curSpec.blobMap, [rel, rel.toLowerCase()], proxy.url);
      if (CS.curSpec.rawFileMap instanceof Map) CS.curSpec.rawFileMap.set(rel, bytes);
      if (CS.curSpec.installed || CS.curSpec.builtin) pendingRawBlobs.set(rel, bytes);
      CS.apProjDraft = rel;
      refreshActionPropsMediaUI();
      setToast('已载入投掷物图片（点「保存属性」生效）');
    };
  }
  if ($('apSave')) {
    $('apSave').onclick = () => {
      const act = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
      if (!act) return;
      const errEl = $('apErr');
      const newId = $('apId').value.trim();
      if (newId !== act.id) {
        const rr = renameActionId(act.id, newId, { silent: true });
        if (!rr.ok) { if (errEl) errEl.textContent = rr.error; return; }
      }
      const nextLabel = $('apLabel').value.trim() || act.id;
      act.label = nextLabel;
      const nextCat = $('apCat').value;
      act.category = ['idle', 'oneshot', 'trigger'].includes(nextCat) ? nextCat : 'idle';
      let nextPlay = $('apPlayback').value;
      act.playback = ['loop', 'pingpong', 'once'].includes(nextPlay) ? nextPlay : 'loop';
      const fd = parseFloat($('apFrameDur').value);
      act.frameDur = Number.isFinite(fd) ? clamp(fd, 0.02, 5) : 0.24;
      const cfdRaw = $('apCurFrameDur').value.trim();
      const durSlot = isMultiVariantSpec()
        ? ensureWritableFrameParams(act, CS.curFrameIdx)
        : act.frames[Math.min(CS.curFrameIdx, act.frames.length - 1)];
      if (durSlot) {
        if (cfdRaw === '') delete durSlot.dur;
        else {
          const cfd = parseFloat(cfdRaw);
          if (Number.isFinite(cfd)) durSlot.dur = clamp(cfd, 0.02, 5);
        }
      }
      const dwMin = clamp(parseInt($('apDwellMin').value, 10) || 8, 1, 3600);
      const dwMax = Math.max(dwMin + 1, clamp(parseInt($('apDwellMax').value, 10) || 18, 2, 3600));
      act.dwell = [dwMin, dwMax];

      const sVal = parseFloat($('apS').value);
      const axVal = parseFloat($('apAx').value);
      const ayVal = parseFloat($('apAy').value);
      const slot = ensureWritableFrameParams(act, CS.curFrameIdx);
      if (Number.isFinite(sVal) && sVal > 0) slot.s = clamp(sVal, 0.01, 20);
      if (Number.isFinite(axVal)) slot.ax = Math.round(axVal);
      if (Number.isFinite(ayVal)) slot.ay = Math.round(ayVal);

      const bMode = $('apBlinkMode').value;
      const ov = variantOverride(act, true);
      const prevBlink = (ov.blink && typeof ov.blink === 'object') ? { ...ov.blink } : {};
      if (bMode === 'off') {
        prevBlink.mode = 'off';
        if (CS.apClosedDraft === '') delete prevBlink.closedFile;
      } else if (bMode === 'frame') {
        const cf = CS.apClosedDraft !== null ? CS.apClosedDraft : (prevBlink.closedFile || (act.blink && act.blink.closedFile) || '');
        if (cf) { prevBlink.mode = 'frame'; prevBlink.closedFile = cf; }
        else { prevBlink.mode = 'auto'; delete prevBlink.closedFile; }
      } else {
        prevBlink.mode = 'auto';
        if (CS.apClosedDraft === '') delete prevBlink.closedFile;
      }
      prevBlink.userEdited = true;
      ov.blink = prevBlink;

      const baseProj = effectiveProjectile(act);
      const finalProj = CS.apProjDraft !== null ? CS.apProjDraft : ((baseProj && baseProj.file) || '');
      const projTarget = isMultiVariantSpec() ? ov : act;
      if (finalProj) {
        const lf = clamp(parseInt($('apProjLaunch').value, 10) || 0, 0, Math.max(0, act.frames.length - 1));
        projTarget.projectile = {
          ...(baseProj || {}),
          file: finalProj,
          launchFrame: lf,
          origin: (baseProj && Array.isArray(baseProj.origin) && baseProj.origin.length >= 2)
            ? baseProj.origin.slice(0, 2) : [0.3, 0.3],
          flyDur: (() => { const fd = parseFloat($('apProjFlyDur') && $('apProjFlyDur').value);
            return Number.isFinite(fd) && fd > 0 ? fd : 0.5; })()
        };
      } else {
        projTarget.projectile = null;
      }

      if (!CS.curSpec.bindings || typeof CS.curSpec.bindings !== 'object') CS.curSpec.bindings = {};
      document.querySelectorAll('input[data-ap-bind]').forEach(cb => {
        const key = cb.dataset.apBind;
        if (cb.checked) {
          CS.curSpec.bindings[key] = act.id;
          if (key === 'default') CS.curSpec.defaultAction = act.id;
        } else if (CS.curSpec.bindings[key] === act.id) {
          delete CS.curSpec.bindings[key];
        }
      });
      if (!CS.curSpec.bindings.default && CS.curSpec.actions.length) {
        CS.curSpec.bindings.default = CS.curSpec.actions[0].id;
        CS.curSpec.defaultAction = CS.curSpec.actions[0].id;
      }
      if (effectiveProjectile(act) || CS.curSpec.bindings.remindThrow === act.id) {
        act.playback = 'loop';
      }
      act.userEdited = true;
      CS.previewBlinkCache = { key: '', canvas: null };
      closeAp();
      renderActionList();
      syncInputs();
      updateExportBox();
      drawEditor();
      drawPreviews();
      markDirtyAndScheduleAutoSave();
      setToast(`已更新动作「${act.label}」（${act.id}）`);
    };
  }

  const openJson = () => {
    updateExportBox(true);
    if ($('jsonModal')) $('jsonModal').hidden = false;
  };
  const closeJson = () => { if ($('jsonModal')) $('jsonModal').hidden = true; };
  if ($('btnOpenJsonModal')) $('btnOpenJsonModal').onclick = openJson;
  if ($('btnJsonClose')) $('btnJsonClose').onclick = closeJson;
  if ($('btnJsonCloseX')) $('btnJsonCloseX').onclick = closeJson;
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      if ($('newCharModal') && !$('newCharModal').hidden) $('newCharModal').hidden = true;
      else if ($('actionPropsModal') && !$('actionPropsModal').hidden) closeAp();
      else if ($('jsonModal') && !$('jsonModal').hidden) closeJson();
    }
  });
}

