// 角色助手：视图缩放、Undo/Redo 历史快照栈、清单导出与自动保存
import { bridge } from '../bridge.js';
import { EYE_FIXED_BY_SKIN, MICRO_MOTION_BY_SKIN } from '../config.js';
import { normalizeManifest, resolveAssetUrls, fallbackEffectiveRefH } from '../character.js';
import { canvasToPngBytes } from '../matting.js';
import { CS, MAX_HISTORY, allocateUniqueCharMeta, assetKey, clamp, editedAssets, effectiveFrameParams, frameMatteMap, isBuiltinDazhuang, isReservedId, mediaCache, pendingDeleteAssets, pendingRawBlobs, rawSourceBackup, registry, resolveDiskRelPath, sessionChars, setToast , $ } from './state.js';
import { applyMatteToFrame, assetRootFor, blobUrlFromBytes, canvasToRuntimeProxyBytes, getActionMedia, syncMatteControlsUI } from './media.js';
import { computeEditorView, drawEditor, drawPreviews } from './renderer.js';
import { renderActionList, renderSourceSelectors, selectAction, syncInputs } from './actions_ui.js';

// ---------------- 视图自由缩放 ----------------
export const MAX_EDITOR_ZOOM = 64;
export const MAX_EDITOR_CANVAS_DIM = 4096;
export const MAX_PREVIEW_ZOOM = 16;

export function applyZoomUI() {
  const pct = Math.round(CS.zoom * 100);
  $('inZoomPct').value = pct;
  $('zoomRange').value = clamp(pct, 5, 1600);
}

export function setZoom(nextZoom, anchor = null) {
  const next = clamp(Number(nextZoom) || 1, 0.05, MAX_EDITOR_ZOOM);
  if (Math.abs(next - CS.zoom) < 1e-6) return;
  const wrap = $('canvasWrap');
  const prevZoom = CS.zoom;
  if (wrap) {
    const wr = wrap.getBoundingClientRect();
    const vw = Math.max(1, wrap.clientWidth);
    const vh = Math.max(1, wrap.clientHeight);
    const ax = (anchor && Number.isFinite(anchor.clientX)) ? (anchor.clientX - wr.left) : vw * 0.5;
    const ay = (anchor && Number.isFinite(anchor.clientY)) ? (anchor.clientY - wr.top) : vh * 0.5;
    const ratio = next / Math.max(1e-6, prevZoom);
    const dx = ax - vw * 0.5;
    const dy = ay - vh * 0.5;
    CS.editorCam.panX = dx - (dx - CS.editorCam.panX) * ratio;
    CS.editorCam.panY = dy - (dy - CS.editorCam.panY) * ratio;
  }
  CS.zoom = next;
  applyZoomUI();
  drawEditor();
}

export async function fitZoomToView() {
  const act = CS.curSpec && CS.curSpec.actionMap.get(CS.curActId);
  if (!act) return;
  const media = await getActionMedia(CS.curSpec, CS.curVariant, act);
  const mf = media[Math.min(CS.curFrameIdx, media.length - 1)];
  if (!mf) return;
  const wrap = $('canvasWrap');
  const availW = Math.max(120, wrap.clientWidth - 64);
  const availH = Math.max(120, wrap.clientHeight - 64);
  const fv = computeEditorView(mf, effectiveFrameParams(act, CS.curFrameIdx), 1, act);
  const fit = Math.min(availW / Math.max(1, fv.bw * fv.fs), availH / Math.max(1, fv.bh * fv.fs));
  CS.zoom = clamp(Math.round(fit * 100) / 100, 0.05, 8);
  CS.editorCam.panX = -((fv.minX + fv.maxX) * 0.5) * CS.zoom * fv.fs;
  CS.editorCam.panY = -((fv.minY + fv.maxY) * 0.5) * CS.zoom * fv.fs;
  applyZoomUI();
  drawEditor();
}

export function syncCanvasInputs() {
  const c = CS.curSpec.canvas;
  $('cW').value = c.width;
  $('cH').value = c.height;
  $('cAx').value = c.anchorX;
  $('cAy').value = c.anchorY;
  $('cHead').value = c.headTopY;
  $('cFeet').value = c.feetY;
  $('canvasBadge').textContent = `${c.width}×${c.height}`;
}

export function buildExportManifest(variantIds = null) {
  const raw = JSON.parse(JSON.stringify(CS.curSpec.raw || {}));
  delete raw.builtin;
  raw.schemaVersion = CS.curSpec.schemaVersion || 1;
  raw.id = CS.curSpec.id;
  raw.name = CS.curSpec.name;
  raw.version = CS.curSpec.version || '1.0.0';
  if (CS.curSpec.avatar) raw.avatar = CS.curSpec.avatar;
  raw.defaultScale = CS.curSpec.defaultScale;
  raw.defaultAction = CS.curSpec.defaultAction;
  // 投掷（remindThrow）显式勾选可参与自动轮换；兜底 defaultLoop 不自动塞入
  const interactionBound = new Set(['drag', 'throwFly', 'throwLand']
    .map(slot => CS.curSpec.bindings && CS.curSpec.bindings[slot]).filter(Boolean));
  // 导出兜底 defaultLoop 不自动塞超时投掷动作（清单自带显式 defaultLoop 保留）：
  // 未勾选轮换的投掷动作不应因导出/导入变成日常轮换
  if (CS.curSpec.bindings && CS.curSpec.bindings.remindThrow) {
    interactionBound.add(CS.curSpec.bindings.remindThrow);
  }
  // 清单自带 defaultLoop（用户自定义子集/顺序）保留，只过滤已不存在的动作；
  // 旧逻辑无条件重算为全部非 trigger，首次保存即丢失自定义
  const actIds = new Set(CS.curSpec.actions.map(a => a.id));
  const rawLoop = Array.isArray(raw.defaultLoop)
    ? raw.defaultLoop.filter(k => actIds.has(k)) : [];
  raw.defaultLoop = rawLoop.length ? rawLoop
    : CS.curSpec.actions
      .filter(a => a.category !== 'trigger' && !interactionBound.has(a.id)).map(a => a.id);
  if (Number(CS.curSpec.orderUpdatedAt) > 0) raw.orderUpdatedAt = Math.round(Number(CS.curSpec.orderUpdatedAt));
  raw.canvas = { ...(raw.canvas && typeof raw.canvas === 'object' ? raw.canvas : {}), ...CS.curSpec.canvas };
  // 旧角色首次在角色助手保存时盖章冻结参考高度（加载期基线），此后调默认待机
  // 显示尺寸 s 桌宠同步变化，不再被实测标尺抵消
  if (!(Number(raw.canvas.effectiveH) > 0)
    && CS.pendingEffectiveRef && CS.pendingEffectiveRef.charId === CS.curSpec.id
    && Number(CS.pendingEffectiveRef.effectiveH) > 0) {
    raw.canvas.effectiveH = Math.round(CS.pendingEffectiveRef.effectiveH);
  } else if (!(Number(raw.canvas.effectiveH) > 0)) {
    // 基线捕获未完成/失败时兜底盖章（画布头脚高）：宁可标尺略偏，
    // 也不能让默认待机调 s 继续被实测标尺抵消
    raw.canvas.effectiveH = fallbackEffectiveRefH(raw.canvas);
  }
  const exportVariants = Array.isArray(variantIds) && variantIds.length
    ? CS.curSpec.variants.filter(v => variantIds.includes(v.id))
    : CS.curSpec.variants;
  const rawVarById = new Map((Array.isArray(raw.variants) ? raw.variants : [])
    .filter(v => v && v.id).map(v => [v.id, v]));
  raw.variants = exportVariants.map(v => {
    const vo = { ...(rawVarById.get(v.id) || {}), id: v.id, name: v.name, dir: v.dir };
    if (v.avatar) vo.avatar = v.avatar;
    if (v.fixedSocks) vo.fixedSocks = true;
    return vo;
  });
  raw.bindings = { ...CS.curSpec.bindings };
  // 互动台词随角色包导出（无台词时不写字段，保持旧包干净）
  if (CS.curSpec.interactLines && Object.keys(CS.curSpec.interactLines).length) {
    raw.interactLines = JSON.parse(JSON.stringify(CS.curSpec.interactLines));
  } else {
    delete raw.interactLines;
  }
  const rawActById = new Map((Array.isArray(raw.actions) ? raw.actions : [])
    .filter(a => a && a.id).map(a => [a.id, a]));
  raw.actions = CS.curSpec.actions.map(a => {
    const rawAct = rawActById.get(a.id) || {};
    const obj = {
      ...rawAct,
      id: a.id,
      label: a.label,
      category: a.category,
      playback: a.playback,
      frameDur: a.frameDur,
      dwell: a.dwell,
      frames: a.frames.map((f, fi) => {
        const rawFrame = (Array.isArray(rawAct.frames) && rawAct.frames[fi]
          && rawAct.frames[fi].file === f.file) ? rawAct.frames[fi] : {};
        const fo = { ...rawFrame, file: f.file };
        if (Number.isFinite(f.ax)) fo.ax = Math.round(f.ax);
        if (Number.isFinite(f.ay)) fo.ay = Math.round(f.ay);
        if (Number.isFinite(f.s)) fo.s = Math.round(f.s * 10000) / 10000;
        if (Number.isFinite(f.dur)) fo.dur = f.dur;
        if (Number(f.rot)) fo.rot = Math.round(Number(f.rot) * 10) / 10;
        if (f.flipX) fo.flipX = true;
        if (f.flipY) fo.flipY = true;
        if (f.noLegacyRef) fo.noLegacyRef = true;
        if (!f.noLegacyRef && Array.isArray(f.refSize) && f.refSize.length >= 2) {
          fo.refSize = [Math.round(f.refSize[0]), Math.round(f.refSize[1])];
        }
        if (Number.isFinite(Number(f.proxySize)) && Number(f.proxySize) > 0) {
          fo.proxySize = Math.round(Number(f.proxySize));
        }
        return fo;
      }),
      blink: a.blink,
      effects: a.effects
    };
    if (a.userEdited) obj.userEdited = true; else delete obj.userEdited;
    if (a.legacyVariantId) obj.legacyVariantId = a.legacyVariantId;
    else delete obj.legacyVariantId;
    const mergedOverrides = {};
    if (a.skinOverrides && typeof a.skinOverrides === 'object') {
      for (const [vid, ov] of Object.entries(a.skinOverrides)) {
        if (!ov || (Array.isArray(variantIds) && variantIds.length && !variantIds.includes(vid))) continue;
        mergedOverrides[vid] = JSON.parse(JSON.stringify(ov));
      }
    }
    // 导出内置大壮 ZIP 时会移除 builtin 并重命名 id，必须把内置皮肤表中的眨眼/微动基线物化到 skinOverrides，
    // 否则重新导入后 isBuiltinDazhuang() 为 false，未手动覆盖过的变体都会丢失专属选区导致漂移。
    if (isBuiltinDazhuang()) {
      const fks = Array.isArray(a.blink && a.blink.frameKeys) && a.blink.frameKeys.length
        ? a.blink.frameKeys
        : [a.id];
      for (const v of exportVariants) {
        const vid = v.id;
        const curOv = mergedOverrides[vid] ? mergedOverrides[vid] : {};
        let touched = !!mergedOverrides[vid];
        const hasEyeOv = curOv.blink && (curOv.blink.mode === 'off'
          || Array.isArray(curOv.blink.eyeFixed) || Array.isArray(curOv.blink.eyeFixedList));
        if (!hasEyeOv) {
          if (fks.length > 1) {
            const list = fks.map(fk => (fk && EYE_FIXED_BY_SKIN[fk] && EYE_FIXED_BY_SKIN[fk][vid]) || null);
            if (list.some(Boolean)) {
              curOv.blink = { ...(curOv.blink || {}), mode: 'auto', eyeFixedList: list.map(x => x ? x.map(r => r.slice()) : null) };
              touched = true;
            }
          } else {
            const fk0 = fks[0];
            const eye0 = fk0 && EYE_FIXED_BY_SKIN[fk0] && EYE_FIXED_BY_SKIN[fk0][vid];
            if (Array.isArray(eye0)) {
              curOv.blink = { ...(curOv.blink || {}), mode: 'auto', eyeFixed: eye0.map(r => r.slice()) };
              touched = true;
            }
          }
        }
        if (!curOv.microMotion) {
          const fk0 = fks[0];
          const mm0 = fk0 && MICRO_MOTION_BY_SKIN[fk0] && MICRO_MOTION_BY_SKIN[fk0][vid];
          if (mm0) {
            curOv.microMotion = JSON.parse(JSON.stringify(mm0));
            touched = true;
          }
        }
        if (touched) mergedOverrides[vid] = curOv;
      }
    }
    if (Object.keys(mergedOverrides).length) obj.skinOverrides = mergedOverrides;
    else delete obj.skinOverrides;
    if (a.grabPoint) obj.grabPoint = { x: Math.round(a.grabPoint.x), y: Math.round(a.grabPoint.y) };
    else delete obj.grabPoint;
    if (a.projectile) obj.projectile = a.projectile;
    else delete obj.projectile;
    return obj;
  });
  return raw;
}

export function updateExportBox(force = false) {
  // 导出框是全量清单 pretty 序列化+大文本域赋值,高频调用会卡主线程;
  // 默认合并到停顿 250ms 后写一次,下载/复制等需立即读值时传 force。
  if (!force) {
    clearTimeout(CS.exportBoxTimer);
    CS.exportBoxTimer = setTimeout(() => updateExportBox(true), 250);
    return;
  }
  clearTimeout(CS.exportBoxTimer);
  CS.exportBoxTimer = 0;
  $('outBox').value = JSON.stringify(buildExportManifest(), null, 2);
}

export function isDesktopWritable() {
  return bridge.isDesktop() && !!CS.curSpec && !CS.curSpec.baseUrl;
}

export function isDirty() {
  if (!CS.curSpec) return false;
  if (JSON.stringify(buildExportManifest()) !== CS.lastSavedManifestJson) return true;
  if (pendingRawBlobs.size > 0) return true;
  const desk = isDesktopWritable();
  for (const item of editedAssets.values()) {
    if (!item) continue;
    if (desk ? !item.savedToDisk : !item.savedDraft) return true;
  }
  return false;
}

export function canAutoSaveNow() {
  if (!CS.curSpec) return false;
  if (bridge.isDesktop()) {
    return (isDesktopWritable() && (!!CS.curSpec.installed || !!CS.curSpec.builtin)) || !!CS.curSpec.baseUrl;
  }
  return true;
}

export function updateSaveUI(mode = null) {
  const badge = $('saveStatusBadge');
  const topBtn = $('btnSaveTop');
  const bottomBtn = $('btnSaveTauri');
  const desktopCustom = isDesktopWritable();
  if (topBtn) {
    topBtn.textContent = desktopCustom
      ? (CS.curSpec.builtin ? '保存' : (CS.curSpec.installed ? '保存修改' : '保存并安装'))
      : '保存草稿';
  }
  if (bottomBtn) {
    bottomBtn.style.display = desktopCustom ? 'inline-block' : 'none';
    bottomBtn.textContent = CS.curSpec && (CS.curSpec.installed || CS.curSpec.builtin) ? '保存到角色并热生效' : '保存并安装到桌宠';
  }
  if (!badge) return;
  if (mode === 'saving') {
    badge.textContent = '保存中…';
    badge.style.color = '#38bdf8';
  } else if (mode === 'dirty') {
    badge.textContent = '未保存 *';
    badge.style.color = '#fbbf24';
  } else if (mode === 'error') {
    badge.textContent = '保存失败';
    badge.style.color = '#f87171';
  } else if (isDirty()) {
    badge.textContent = '未保存 *';
    badge.style.color = '#fbbf24';
  } else {
    badge.textContent = '已保存';
    badge.style.color = '#4ade80';
  }
}

export async function saveAllChanges({ manual = false, silent = false } = {}) {
  if (!CS.curSpec) return false;
  flushPendingDirtyWork();
  clearTimeout(CS.autoSaveTimer);
  if (CS.saveInFlight) {
    CS.saveQueued = true;
    return CS.savePromise;
  }
  CS.saveInFlight = true;
  CS.savePromise = (async () => {
    const topBtn = $('btnSaveTop');
    const bottomBtn = $('btnSaveTauri');
    if (manual && topBtn) topBtn.disabled = true;
    if (manual && bottomBtn) bottomBtn.disabled = true;
    try {
      do {
        CS.saveQueued = false;
        if (manual && CS.matteOpen && CS.matteState.previewActive && CS.matteState.dirty) {
          const curAct = CS.curSpec.actionMap.get(CS.curActId);
          if (curAct) {
            const skipAutoFit = !$('matteAutoFit').checked;
            const res = await applyMatteToFrame(curAct, CS.curFrameIdx, {
              matteOpts: CS.matteState,
              skipAutoFit
            });
            if (!res.ok) {
              updateSaveUI('error');
              setToast('当前抠图结果全透明，已中止保存', true);
              return false;
            }
            renderActionList();
            syncMatteControlsUI();
          }
        }

        updateSaveUI('saving');
        const manifest = buildExportManifest();
        const manifestJson = JSON.stringify(manifest);

        if (isDesktopWritable()) {
          if (!CS.curSpec.installed && !CS.curSpec.builtin && !manual) {
            // 草稿写入失败（配额满/存储异常）必须抛错标保存失败，
            // 不能吞错后把 lastSaved/savedDraft 标成已保存误导用户
            try {
              localStorage.setItem('deskboy.calibrator.draft.' + CS.curSessionKey, manifestJson);
            } catch (e) {
              throw new Error('草稿保存失败（本地存储不可用或空间不足）：' + (e && e.message ? e.message : e));
            }
            for (const item of editedAssets.values()) if (item) item.savedDraft = true;
            CS.lastSavedManifestJson = manifestJson;
            updateSaveUI();
            continue;
          }

          const readRawBytes = async rawEntry => {
            if (!rawEntry) return null;
            if (rawEntry instanceof Uint8Array) return rawEntry;
            if (typeof rawEntry.arrayBuffer === 'function') return new Uint8Array(await rawEntry.arrayBuffer());
            return null;
          };

          if (!CS.curSpec.installed && !CS.curSpec.builtin) {
            await registry.refresh();
            if (registry.list().some(c => c.id === CS.curSpec.id) || isReservedId(CS.curSpec.id)) {
              const nextMeta = allocateUniqueCharMeta(CS.curSpec.id, CS.curSpec.name, 'custom', CS.curSessionKey);
              CS.curSpec.id = nextMeta.id;
              CS.curSpec.name = nextMeta.name;
              manifest.id = CS.curSpec.id;
              manifest.name = CS.curSpec.name;
            }
            const uploadedRels = new Set();
            const failedRels = [];
            // 先从原始虚拟文件映射中无损上传全部素材（涵盖所有变体目录）
            const findAnyEditedForRel = relPath => {
              const direct = editedAssets.get(assetKey(CS.curVariant, relPath));
              if (direct) return direct;
              for (const item of editedAssets.values()) {
                if (item && (item.diskRelPath === relPath || item.relFile === relPath)) return item;
              }
              return null;
            };
            if (CS.curSpec.rawFileMap instanceof Map) {
              for (const [relPath, rawItem] of CS.curSpec.rawFileMap.entries()) {
                const cleanRel = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
                if (!cleanRel || uploadedRels.has(cleanRel)) continue;
                const ed = findAnyEditedForRel(cleanRel);
                const diskRel = ed ? (ed.diskRelPath || cleanRel) : cleanRel;
                if (uploadedRels.has(diskRel)) continue;
                const edBytes = ed ? (ed.pngBytes || (/\.webp$/i.test(diskRel) ? (await canvasToRuntimeProxyBytes(ed.canvas)).bytes : await canvasToPngBytes(ed.canvas))) : null;
                const bytes = edBytes || await readRawBytes(rawItem);
                if (bytes && bytes.length) {
                  await bridge.saveCharacterAsset(CS.curSpec.id, diskRel, bytes, false);
                  uploadedRels.add(diskRel);
                  if (ed) ed.savedToDisk = true;
                }
              }
            }
            const uploadIfNeeded = async (rel, required = false, vid = CS.curVariant) => {
              if (!rel) return;
              const ak = assetKey(vid, rel);
              const ed = editedAssets.get(ak);
              const diskRel = ed ? (ed.diskRelPath || resolveDiskRelPath(CS.curSpec, vid, rel)) : resolveDiskRelPath(CS.curSpec, vid, rel);
              if (uploadedRels.has(diskRel)) return;
              if (ed) {
                const bytes = ed.pngBytes || (/\.webp$/i.test(diskRel) ? (await canvasToRuntimeProxyBytes(ed.canvas)).bytes : await canvasToPngBytes(ed.canvas));
                await bridge.saveCharacterAsset(CS.curSpec.id, diskRel, bytes, false);
                uploadedRels.add(diskRel);
                ed.savedToDisk = true;
                return;
              }
              if (pendingRawBlobs.has(diskRel)) {
                await bridge.saveCharacterAsset(CS.curSpec.id, diskRel, pendingRawBlobs.get(diskRel), false);
                uploadedRels.add(diskRel);
                pendingRawBlobs.delete(diskRel);
                return;
              }
              if (CS.curSpec.rawFileMap instanceof Map) {
                const rawHit = CS.curSpec.rawFileMap.get(diskRel) || CS.curSpec.rawFileMap.get(rel);
                const bytes = await readRawBytes(rawHit);
                if (bytes && bytes.length) {
                  await bridge.saveCharacterAsset(CS.curSpec.id, diskRel, bytes, false);
                  uploadedRels.add(diskRel);
                  return;
                }
              }
              const urls = resolveAssetUrls(CS.curSpec, vid, rel, {
                assetRoot: assetRootFor(CS.curSpec), baseUrl: CS.curSpec.baseUrl
              });
              for (const u of urls) {
                try {
                  const resp = await fetch(u);
                  if (resp.ok) {
                    await bridge.saveCharacterAsset(CS.curSpec.id, diskRel, new Uint8Array(await resp.arrayBuffer()), false);
                    uploadedRels.add(diskRel);
                    return;
                  }
                } catch (_) {}
              }
              if (required) failedRels.push(diskRel);
            };
            if (CS.curSpec.avatar) await uploadIfNeeded(CS.curSpec.avatar, false);
            for (const a of CS.curSpec.actions) {
              for (const fr of a.frames) await uploadIfNeeded(fr.file, true);
              if (a.blink && a.blink.closedFile) await uploadIfNeeded(a.blink.closedFile, false);
              if (a.projectile && a.projectile.file) await uploadIfNeeded(a.projectile.file, false);
              if (a.skinOverrides && typeof a.skinOverrides === 'object') {
                for (const [vid, ov] of Object.entries(a.skinOverrides)) {
                  if (!ov || typeof ov !== 'object') continue;
                  if (typeof ov.file === 'string' && ov.file.trim()) await uploadIfNeeded(ov.file.trim(), false, vid);
                  if (Array.isArray(ov.frames)) {
                    for (const ofr of ov.frames) {
                      if (ofr && typeof ofr.file === 'string' && ofr.file.trim()) await uploadIfNeeded(ofr.file.trim(), false, vid);
                    }
                  }
                  if (ov.blink && ov.blink.closedFile) await uploadIfNeeded(ov.blink.closedFile, false, vid);
                  if (ov.projectile && ov.projectile.file) await uploadIfNeeded(ov.projectile.file, false, vid);
                }
              }
            }
            if (failedRels.length) {
              throw new Error(`以下动作素材未能写入磁盘（已中止覆盖清单以防热更新损坏）：${failedRels.slice(0, 3).join(', ')}`);
            }
          } else {
            const activeDiskRels = new Set();
            for (const item of editedAssets.values()) {
              if (item) activeDiskRels.add(item.diskRelPath || item.relFile);
            }
            for (const diskRel of Array.from(pendingDeleteAssets)) {
              if (!activeDiskRels.has(diskRel)) {
                await bridge.deleteCharacterAsset(CS.curSpec.id, diskRel, false).catch(() => null);
              }
              pendingDeleteAssets.delete(diskRel);
            }
            for (const [diskRel, bytes] of Array.from(pendingRawBlobs.entries())) {
              await bridge.saveCharacterAsset(CS.curSpec.id, diskRel, bytes, false);
              pendingRawBlobs.delete(diskRel);
              pendingDeleteAssets.delete(diskRel);
            }
            for (const item of editedAssets.values()) {
              if (item && !item.savedToDisk) {
                const dRel = item.diskRelPath || item.relFile;
                const pngBytes = item.pngBytes || (/\.webp$/i.test(dRel) ? (await canvasToRuntimeProxyBytes(item.canvas)).bytes : await canvasToPngBytes(item.canvas));
                await bridge.saveCharacterAsset(CS.curSpec.id, dRel, pngBytes, false);
                item.savedToDisk = true;
                pendingDeleteAssets.delete(dRel);
              }
            }
          }

          const wasTemp = !CS.curSpec.installed && !CS.curSpec.builtin;
          const oldSessionKey = CS.curSessionKey;
          const entry = await bridge.saveCharacterManifest(CS.curSpec.id, manifest);
          if (wasTemp) {
            sessionChars.delete(oldSessionKey);
            try { localStorage.removeItem('deskboy.calibrator.draft.' + oldSessionKey); } catch (_) {}
            if (CS.curSpec.blobMap instanceof Map) {
              for (const u of new Set(CS.curSpec.blobMap.values())) {
                if (typeof u === 'string' && u.startsWith('blob:')) URL.revokeObjectURL(u);
              }
              CS.curSpec.blobMap = null;
            }
            CS.curSpec.rawFileMap = null;
          }
          CS.curSpec.installed = true;
          if (CS.curSpec.builtin) CS.curSpec.hasOverride = true;
          CS.curSpec.rev = (entry && entry.rev) || (CS.curSpec.rev + 1);
          CS.curSessionKey = CS.curSpec.id;
          // 只把实际写入的快照记为已保存：保存期间的新编辑保持 dirty，
          // 由 saveQueued/自动保存再落盘，不误标已保存
          CS.lastSavedManifestJson = JSON.stringify(manifest);
          CS.initialSpecJson = CS.lastSavedManifestJson;
          if (JSON.stringify(buildExportManifest()) !== CS.lastSavedManifestJson) CS.saveQueued = true;
          mediaCache.clear();
          await registry.refresh();
          renderSourceSelectors();
          renderActionList();
          updateExportBox();
          updateSaveUI();
          if (!silent) {
            setToast(`已保存「${CS.curSpec.name}」的锚点、体型与素材并热生效！`);
          }
        } else {
          try {
            localStorage.setItem('deskboy.calibrator.draft.' + CS.curSessionKey, manifestJson);
          } catch (e) {
            throw new Error('草稿保存失败（本地存储不可用或空间不足）：' + (e && e.message ? e.message : e));
          }
          for (const item of editedAssets.values()) if (item) item.savedDraft = true;
          CS.lastSavedManifestJson = manifestJson;
          updateExportBox();
          updateSaveUI();
          if (manual) {
            const tip = CS.curSpec.builtin
              ? '内置「大壮」不可直接覆盖安装，已暂存草稿（可点「导出角色 ZIP」或「下载 JSON」）'
              : (bridge.isDesktop()
                ? '在线 URL 角色已暂存草稿，请先导入为本地角色后再直接热保存'
                : '已保存配置草稿（浏览器预览模式请点「导出角色 ZIP」或「下载 JSON」落盘）');
            setToast(tip);
          }
        }
      } while (CS.saveQueued);
      return true;
    } catch (err) {
      updateSaveUI('error');
      if (!silent) setToast('保存失败：' + (err.message || err), true);
      return false;
    } finally {
      CS.saveInFlight = false;
      if (manual && topBtn) topBtn.disabled = false;
      if (manual && bottomBtn) bottomBtn.disabled = false;
    }
  })();
  return CS.savePromise;
}

export function cloneMatteEntry(st) {
  return {
    mode: st.mode,
    color: Array.isArray(st.color) ? st.color.slice() : [255, 255, 255],
    includeEdges: !!st.includeEdges,
    seeds: (st.seeds || []).map(s => (Array.isArray(s) ? s.slice() : { ...s, color: s.color ? s.color.slice() : null })),
    strokes: (st.strokes || []).map(sk => ({ ...sk, points: (sk.points || []).map(p => p.slice()) })),
    undoStack: (st.undoStack || []).slice(),
    tolerance: st.tolerance,
    feather: st.feather,
    erode: st.erode,
    defringe: st.defringe,
    previewActive: !!st.previewActive,
    dirty: !!st.dirty
  };
}

export function captureHistorySnapshot() {
  if (!CS.curSpec) return null;
  const manifestJson = JSON.stringify(buildExportManifest());
  const edMap = new Map();
  const edSig = [];
  for (const [k, item] of editedAssets.entries()) {
    if (!item) continue;
    edMap.set(k, { ...item });
    edSig.push(`${k}:${item.thumbUrl || ''}:${item.pngBytes ? item.pngBytes.length : 0}`);
  }
  const rawMap = new Map();
  const rawSig = [];
  for (const [k, buf] of pendingRawBlobs.entries()) {
    rawMap.set(k, buf);
    rawSig.push(`${k}:${buf ? buf.length : 0}`);
  }
  const fmMap = new Map();
  const fmSig = [];
  for (const [k, st] of frameMatteMap.entries()) {
    const c = cloneMatteEntry(st);
    fmMap.set(k, c);
    fmSig.push(`${k}:${c.seeds.length}:${c.strokes.length}:${c.tolerance}:${c.feather}:${c.erode}:${c.defringe}:${c.includeEdges}:${c.color.join(',')}`);
  }
  const mCopy = cloneMatteEntry(CS.matteState);
  const curMSig = `${mCopy.mode}:${mCopy.seeds.length}:${mCopy.strokes.length}:${mCopy.tolerance}:${mCopy.feather}:${mCopy.erode}:${mCopy.defringe}:${mCopy.includeEdges}:${mCopy.color.join(',')}`;
  const rawBkMap = new Map();
  for (const [k, bk] of rawSourceBackup.entries()) {
    if (bk) rawBkMap.set(k, { ...bk });
  }
  return {
    sig: [manifestJson, edSig.join('|'), rawSig.join('|'), fmSig.join('|'), curMSig].join('@@'),
    manifestJson,
    curVariant: CS.curVariant,
    curActId: CS.curActId,
    curFrameIdx: CS.curFrameIdx,
    selectedBox: CS.selectedBox ? { ...CS.selectedBox } : null,
    editedAssets: edMap,
    pendingRawBlobs: rawMap,
    rawSourceBackup: rawBkMap,
    frameMatteMap: fmMap,
    matteState: mCopy,
    blobMapEntries: CS.curSpec.blobMap instanceof Map ? Array.from(CS.curSpec.blobMap.entries()) : null
  };
}

export function updateHistoryUI() {
  const uBtn = $('btnUndo');
  const rBtn = $('btnRedo');
  if (uBtn) uBtn.disabled = CS.historyUndo.length === 0;
  if (rBtn) rBtn.disabled = CS.historyRedo.length === 0;
}

export function resetHistory() {
  clearTimeout(CS.pendingDirtyTimer);
  CS.pendingDirtyTimer = 0;
  CS.pendingHistoryKey = '';
  CS.historyUndo = [];
  CS.historyRedo = [];
  CS.historyCoalesce = { key: '', at: 0 };
  CS.curHistorySnap = captureHistorySnapshot();
  updateHistoryUI();
}

export function recordHistory(label = '', { coalesceKey = '' } = {}) {
  if (CS.restoringHistory || !CS.curSpec) return;
  const next = captureHistorySnapshot();
  if (!next) return;
  if (!CS.curHistorySnap) {
    CS.curHistorySnap = next;
    updateHistoryUI();
    return;
  }
  if (next.sig === CS.curHistorySnap.sig) return;
  const t = performance.now();
  if (coalesceKey && CS.historyCoalesce.key === coalesceKey && t - CS.historyCoalesce.at < 550 && CS.historyUndo.length > 0) {
    CS.curHistorySnap = next;
    CS.historyCoalesce.at = t;
    CS.historyRedo = [];
    updateHistoryUI();
    return;
  }
  CS.historyUndo.push(CS.curHistorySnap);
  if (CS.historyUndo.length > MAX_HISTORY) CS.historyUndo.shift();
  CS.curHistorySnap = next;
  CS.historyRedo = [];
  CS.historyCoalesce = { key: coalesceKey || '', at: t };
  updateHistoryUI();
}

export async function restoreHistorySnapshot(snap) {
  if (!snap || !CS.curSpec) return;
  CS.restoringHistory = true;
  try {
    if (Array.isArray(snap.blobMapEntries)) {
      CS.curSpec.blobMap = new Map(snap.blobMapEntries);
    }
    const parsed = JSON.parse(snap.manifestJson);
    const preserved = normalizeManifest(parsed, {
      id: CS.curSpec.id,
      rev: CS.curSpec.rev,
      installed: CS.curSpec.installed,
      isBuiltin: CS.curSpec.builtin,
      hasOverride: CS.curSpec.hasOverride,
      baseUrl: CS.curSpec.baseUrl,
      blobMap: CS.curSpec.blobMap instanceof Map ? new Map(CS.curSpec.blobMap) : CS.curSpec.blobMap,
      overrideFiles: CS.curSpec.overrideFiles ? Array.from(CS.curSpec.overrideFiles) : null,
      rawFileMap: CS.curSpec.rawFileMap
    });
    CS.curSpec.name = preserved.name;
    CS.curSpec.avatar = preserved.avatar;
    CS.curSpec.defaultScale = preserved.defaultScale;
    CS.curSpec.defaultAction = preserved.defaultAction;
    CS.curSpec.defaultLoop = preserved.defaultLoop;
    CS.curSpec.orderUpdatedAt = preserved.orderUpdatedAt || 0;
    CS.curSpec.canvas = preserved.canvas;
    CS.curSpec.variants = preserved.variants;
    CS.curSpec.bindings = preserved.bindings;
    CS.curSpec.interactLines = preserved.interactLines || {};
    CS.curSpec.actions = preserved.actions;
    CS.curSpec.actionMap = preserved.actionMap;

    editedAssets.clear();
    for (const [k, v] of snap.editedAssets.entries()) {
      const item = { ...v, savedToDisk: false, savedDraft: false };
      if (item.pngBytes) item.thumbUrl = blobUrlFromBytes(item.pngBytes);
      editedAssets.set(k, item);
    }
    pendingRawBlobs.clear();
    for (const [k, v] of snap.pendingRawBlobs.entries()) pendingRawBlobs.set(k, v);
    if (snap.rawSourceBackup instanceof Map) {
      rawSourceBackup.clear();
      for (const [k, v] of snap.rawSourceBackup.entries()) {
        if (v) rawSourceBackup.set(k, { ...v });
      }
    }
    frameMatteMap.clear();
    for (const [k, v] of snap.frameMatteMap.entries()) frameMatteMap.set(k, cloneMatteEntry(v));
    CS.matteState = cloneMatteEntry(snap.matteState);

    CS.curVariant = snap.curVariant;
    CS.curActId = CS.curSpec.actionMap.has(snap.curActId) ? snap.curActId : (CS.curSpec.actions[0]?.id || '');
    CS.selectedBox = snap.selectedBox ? { ...snap.selectedBox } : null;
    mediaCache.clear();
    CS.mattePreviewCache = { key: '', canvas: null };
    CS.previewBlinkCache = { key: '', canvas: null };

    renderSourceSelectors();
    syncCanvasInputs();
    renderActionList();
    await selectAction(CS.curActId, false);
    const act = CS.curSpec.actionMap.get(CS.curActId);
    if (act && snap.curFrameIdx > 0 && snap.curFrameIdx < act.frames.length) {
      CS.curFrameIdx = snap.curFrameIdx;
      $('frameSelect').value = String(CS.curFrameIdx);
    }
    await syncInputs();
    syncMatteControlsUI();
    await drawEditor();
    drawPreviews();
    updateSaveUI();
    CS.curHistorySnap = captureHistorySnapshot();
    updateHistoryUI();
    clearTimeout(CS.autoSaveTimer);
    if (CS.autoSaveEnabled && canAutoSaveNow()) {
      CS.autoSaveTimer = setTimeout(() => {
        if (CS.autoSaveEnabled && canAutoSaveNow() && isDirty()) saveAllChanges({ manual: false, silent: true });
      }, 300);
    }
  } finally {
    CS.restoringHistory = false;
  }
}

export async function performUndo() {
  flushPendingDirtyWork();
  if (!CS.historyUndo.length || CS.restoringHistory) return;
  const prev = CS.historyUndo.pop();
  if (CS.curHistorySnap) CS.historyRedo.push(CS.curHistorySnap);
  await restoreHistorySnapshot(prev);
  setToast('已撤销');
}

export async function performRedo() {
  flushPendingDirtyWork();
  if (!CS.historyRedo.length || CS.restoringHistory) return;
  const next = CS.historyRedo.pop();
  if (CS.curHistorySnap) CS.historyUndo.push(CS.curHistorySnap);
  await restoreHistorySnapshot(next);
  setToast('已重做');
}

export function flushPendingDirtyWork() {
  if (!CS.pendingDirtyTimer) return;
  clearTimeout(CS.pendingDirtyTimer);
  CS.pendingDirtyTimer = 0;
  const key = CS.pendingHistoryKey;
  CS.pendingHistoryKey = '';
  if (!CS.restoringHistory) recordHistory('', { coalesceKey: key });
  updateExportBox(true);
  updateSaveUI();
}

export function markDirtyAndScheduleAutoSave({ immediate = false, skipHistory = false, historyKey = '' } = {}) {
  CS.userTouchedSinceLoad = true;
  if (historyKey && !immediate) {
    // 高频连续输入(拖体型滑杆/锚点等):每事件只标脏,历史快照与导出框
    // 全量序列化合并到停顿 300ms 后做一次,避免主线程被反复占满卡死。
    // 历史语义不变:curHistorySnap 仍是本轮修改前快照,停顿后捕获终态入栈。
    if (!skipHistory) CS.pendingHistoryKey = historyKey;
    updateSaveUI('dirty');
    clearTimeout(CS.pendingDirtyTimer);
    CS.pendingDirtyTimer = setTimeout(flushPendingDirtyWork, 300);
  } else {
    flushPendingDirtyWork();
    if (!skipHistory && !CS.restoringHistory) recordHistory('', { coalesceKey: historyKey });
    updateExportBox();
    updateSaveUI('dirty');
  }
  clearTimeout(CS.autoSaveTimer);
  if (!CS.autoSaveEnabled || !canAutoSaveNow()) return;
  if (immediate) {
    saveAllChanges({ manual: false, silent: true });
  } else {
    // 连续调整时拉长自动保存间隔(松手 change 事件仍立即保存),
    // 避免保存的刷盘/重渲染/清媒体缓存与拖动互相抢主线程。
    CS.autoSaveTimer = setTimeout(() => {
      if (CS.autoSaveEnabled && canAutoSaveNow() && isDirty()) {
        saveAllChanges({ manual: false, silent: true });
      }
    }, historyKey ? 1500 : 500);
  }
}

