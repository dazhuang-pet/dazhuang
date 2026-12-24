import { rewriteManifestExportPaths } from './webp_utils.js';
export { rewriteManifestExportPaths };
// 角色助手：角色 CRUD、导出目录偏好（IndexedDB）与文件保存对话框
import { bridge } from '../bridge.js';
import { BUILTIN_DAZHUANG, normalizeManifest, resolveAssetUrls } from '../character.js';
import { sourceToCanvas, buildZipBlob } from '../matting.js';
import { parseZipBlob } from '../shared/zip.js';
import { CS, GITHUB_ASSETS_BASE, assetKey, buildUniqueVariantId, collectUsedCharNames, editedAssets, effectiveFrameFile, effectiveGrabPoint, effectiveProjectile, ensureWritableFrameParams, escHtml, frameKey, frameMatteMap, getVariantObj, isReservedName, mediaCache, pendingDeleteAssets, pendingRawBlobs, rawSourceBackup, registry, resolveDiskRelPath, sessionChars, setToast, setWritableGrabPoint , $, readRawBytes } from './state.js';
import { buildSpecFromVirtualFiles } from './importer.js';
import { STATIC_COMPRESSIBLE_EXT_RE, assetRootFor, canvasToRuntimeProxyBytes, ensureWebpExt, getActionMedia, isWebpBytes, isAnimatedWebpBytes, transcodeBytesToWebp } from './media.js';
import { buildExportManifest, canAutoSaveNow, isDirty, markDirtyAndScheduleAutoSave, performRedo, performUndo, saveAllChanges, syncCanvasInputs, updateExportBox, updateSaveUI } from './history.js';
import { inspectRemoteCharacterUrl, fetchRemoteCharacterPackage, installRemoteCharacterPackage } from '../shared/remote_import.js';
import { loadCharacterSpec, scheduleDraw } from './renderer.js';
import { canModifyCurCharMeta, refreshListRow, renderActionList, renderSourceSelectors, selectAction, syncInputs } from './actions_ui.js';
import { appendPickedImageFiles, deleteSelectedBox } from './main.js';
import { getSelectedBoxOBB, syncMicroInputs, writeBoxOBB } from './geometry.js';

export function openConfirmDialog({ title, html, onConfirm }) {
  $('confirmTitle').textContent = title || '确认操作';
  $('confirmMsg').innerHTML = html || '';
  $('confirmModal').hidden = false;
  const close = () => { $('confirmModal').hidden = true; };
  $('btnConfirmCancel').onclick = close;
  $('btnConfirmCloseX').onclick = close;
  $('confirmModal').onclick = e => { if (e.target === $('confirmModal')) close(); };
  $('btnConfirmOk').onclick = async () => {
    close();
    if (onConfirm) await onConfirm();
  };
}

export function openRenameDialog() {
  if (!canModifyCurCharMeta()) return setToast('内置「大壮」不可重命名', true);
  const inp = $('renameInput');
  const errEl = $('renameErr');
  errEl.textContent = '';
  inp.value = CS.curSpec.name || '';
  $('renameModal').hidden = false;
  inp.focus();
  inp.select();
  const close = () => { $('renameModal').hidden = true; };
  const submit = async () => {
    const nextName = inp.value.trim();
    if (!nextName) { errEl.textContent = '角色名称不能为空'; return; }
    if (isReservedName(nextName)) { errEl.textContent = '不能与内置角色“大壮”重名，请换一个名称'; return; }
    const taken = collectUsedCharNames(CS.curSpec.installed ? CS.curSpec.id : CS.curSessionKey);
    if (taken.has(nextName.toLowerCase())) {
      errEl.textContent = `已存在名为“${nextName}”的角色，请换一个名称`;
      return;
    }
    if (nextName === CS.curSpec.name) { close(); return; }
    try {
      if (CS.curSpec.installed && bridge.isDesktop()) {
        const entry = await bridge.renameCharacter(CS.curSpec.id, nextName);
        CS.curSpec.name = nextName;
        if (CS.curSpec.raw) CS.curSpec.raw.name = nextName;
        CS.curSpec.rev = (entry && entry.rev) || (CS.curSpec.rev + 1);
        CS.lastSavedManifestJson = JSON.stringify(buildExportManifest());
        CS.initialSpecJson = CS.lastSavedManifestJson;
        await registry.refresh();
        renderSourceSelectors();
        updateExportBox();
        updateSaveUI();
      } else {
        CS.curSpec.name = nextName;
        if (CS.curSpec.raw) CS.curSpec.raw.name = nextName;
        if (sessionChars.has(CS.curSessionKey)) {
          const item = sessionChars.get(CS.curSessionKey);
          const tag = item.label.match(/（[^）]+）$/)?.[0] || '（临时）';
          item.label = `${nextName}${tag}`;
          item.spec.name = nextName;
        }
        renderSourceSelectors();
        markDirtyAndScheduleAutoSave();
      }
      close();
      setToast(`已重命名为「${nextName}」`);
    } catch (err) {
      errEl.textContent = String(err.message || err);
    }
  };
  $('btnRenameCancel').onclick = close;
  $('btnRenameCloseX').onclick = close;
  $('renameModal').onclick = e => { if (e.target === $('renameModal')) close(); };
  $('btnRenameOk').onclick = submit;
  inp.onkeydown = e => {
    if (e.key === 'Enter') { e.preventDefault(); submit(); }
    else if (e.key === 'Escape') { e.preventDefault(); close(); }
  };
}

export function deleteCurrentCharacter() {
  if (!canModifyCurCharMeta()) return setToast('内置「大壮」不可删除', true);
  const targetName = CS.curSpec.name || CS.curSpec.id;
  const targetId = CS.curSpec.id;
  const targetSession = CS.curSessionKey;
  const isDisk = !!CS.curSpec.installed && bridge.isDesktop();
  openConfirmDialog({
    title: '删除自定义角色',
    html: isDisk
      ? `确定删除已安装角色「<b>${escHtml(targetName)}</b>」吗？该角色目录与素材将从磁盘永久移除。`
      : `确定移除导入的临时角色「<b>${escHtml(targetName)}</b>」吗？将释放其本地缓存并切回内置大壮。`,
    async onConfirm() {
      try {
        if (isDisk) {
          await bridge.deleteCharacter(targetId);
          await registry.refresh();
        }
        if (CS.curSpec && CS.curSpec.blobMap instanceof Map) {
          for (const u of new Set(CS.curSpec.blobMap.values())) {
            if (typeof u === 'string' && u.startsWith('blob:')) URL.revokeObjectURL(u);
          }
        }
        sessionChars.delete(targetSession);
        try { localStorage.removeItem('deskboy.calibrator.draft.' + targetSession); } catch (_) {}
        try { localStorage.removeItem('deskboy.calibrator.draft.' + targetId); } catch (_) {}
        mediaCache.clear();
        loadCharacterSpec(registry.get('dazhuang'), null, 'dazhuang');
        setToast(`已${isDisk ? '删除' : '移除'}角色「${targetName}」`);
      } catch (err) {
        setToast('删除失败：' + (err.message || err), true);
      }
    }
  });
}

export async function importZipFile(file) {
  const entries = await parseZipBlob(file);
  const name = file.name.replace(/\.(zip|deskboy)$/i, '');
  const spec = await buildSpecFromVirtualFiles(entries, name);
  loadCharacterSpec(spec, `${spec.name}（ZIP）`, spec.id);
  const tip = spec._notice
    ? `已载入 ZIP「${spec.name}」（${spec.actions.length} 动作）· ${spec._notice}`
    : `已载入 ZIP「${spec.name}」（${spec.actions.length} 个动作）`;
  setToast(tip);
}

export function fileStemLower(relPath) {
  return String(relPath || '').replace(/\\/g, '/').split('/').pop().replace(/\.[^.]+$/, '').toLowerCase();
}

export async function applyImportedJson(parsed) {
  if (!parsed || typeof parsed !== 'object') throw new Error('JSON 内容不是有效对象');
  delete parsed.builtin;

  if (parsed.POSE_LAYOUT) {
    if (parsed.POSE_CANVAS && typeof parsed.POSE_CANVAS === 'object') {
      const pc = parsed.POSE_CANVAS;
      if (Number.isFinite(Number(pc.W || pc.width))) CS.curSpec.canvas.width = Math.max(64, Math.round(Number(pc.W || pc.width)));
      if (Number.isFinite(Number(pc.H || pc.height))) CS.curSpec.canvas.height = Math.max(64, Math.round(Number(pc.H || pc.height)));
      if (Number.isFinite(Number(pc.anchorX))) CS.curSpec.canvas.anchorX = Math.round(Number(pc.anchorX));
      if (Number.isFinite(Number(pc.anchorY))) CS.curSpec.canvas.anchorY = Math.round(Number(pc.anchorY));
    }
    let matched = 0;
    for (const act of CS.curSpec.actions) {
      const hit = parsed.POSE_LAYOUT[act.id];
      if (hit && Number.isFinite(hit.ax) && Number.isFinite(hit.ay)) {
        act.frames[0].ax = Math.round(hit.ax);
        act.frames[0].ay = Math.round(hit.ay);
        if (Number.isFinite(hit.s) && hit.s > 0) act.frames[0].s = Number(hit.s);
        matched++;
      }
    }
    if (CS.curSpec.actionMap.has('sock')) {
      const sockAct = CS.curSpec.actionMap.get('sock');
      for (let i = 0; i < sockAct.frames.length; i++) {
        const hit = parsed.POSE_LAYOUT[`sock${i + 1}`];
        if (hit && Number.isFinite(hit.ax) && Number.isFinite(hit.ay)) {
          sockAct.frames[i].ax = Math.round(hit.ax);
          sockAct.frames[i].ay = Math.round(hit.ay);
          if (Number.isFinite(hit.s) && hit.s > 0) sockAct.frames[i].s = Number(hit.s);
        }
      }
    }
    if (CS.curSpec.actionMap.has('music')) {
      const mAct = CS.curSpec.actionMap.get('music');
      ['music', 'music2', 'music3', 'music2'].forEach((k, i) => {
        const hit = parsed.POSE_LAYOUT[k];
        if (hit && mAct.frames[i] && Number.isFinite(hit.ax) && Number.isFinite(hit.ay)) {
          mAct.frames[i].ax = Math.round(hit.ax);
          mAct.frames[i].ay = Math.round(hit.ay);
          if (Number.isFinite(hit.s) && hit.s > 0) mAct.frames[i].s = Number(hit.s);
        }
      });
    }
    if (parsed.STRUGGLE_GRAB && CS.curSpec.actionMap.has('struggle')) {
      CS.curSpec.actionMap.get('struggle').grabPoint = {
        x: Math.round(parsed.STRUGGLE_GRAB.x),
        y: Math.round(parsed.STRUGGLE_GRAB.y)
      };
    }
    syncCanvasInputs();
    renderActionList();
    await selectAction(CS.curActId, false);
    markDirtyAndScheduleAutoSave();
    setToast(`已导入旧版 POSE_LAYOUT（匹配 ${matched} 个动作）`);
    return;
  }

  const incoming = normalizeManifest(parsed, {
    id: CS.curSpec.id,
    rev: CS.curSpec.rev,
    installed: CS.curSpec.installed,
    isBuiltin: CS.curSpec.builtin,
    hasOverride: CS.curSpec.hasOverride,
    baseUrl: CS.curSpec.baseUrl,
    blobMap: CS.curSpec.blobMap,
    rawFileMap: CS.curSpec.rawFileMap
  });
  if (!incoming.actions.length) throw new Error('JSON 中缺少有效的 actions 数组');

  // 将导入的画布、绑定与动作参数精确套用到当前角色（保留本地可用素材路径与 blobMap）
  CS.curSpec.canvas = { ...incoming.canvas };
  if (Number.isFinite(incoming.defaultScale) && incoming.defaultScale > 0) {
    CS.curSpec.defaultScale = incoming.defaultScale;
  }
  if (incoming.defaultAction && CS.curSpec.actionMap.has(incoming.defaultAction)) {
    CS.curSpec.defaultAction = incoming.defaultAction;
  }
  for (const [slot, target] of Object.entries(incoming.bindings || {})) {
    if (target && CS.curSpec.actionMap.has(target)) CS.curSpec.bindings[slot] = target;
  }
  // 导入清单带互动台词时一并套用（导出时随包带走）
  if (incoming.interactLines && Object.keys(incoming.interactLines).length) {
    CS.curSpec.interactLines = JSON.parse(JSON.stringify(incoming.interactLines));
  }

  const inById = incoming.actionMap;
  const inByStem = new Map();
  for (const ia of incoming.actions) {
    const f0 = ia.frames[0];
    if (f0) inByStem.set(fileStemLower(f0.file), ia);
  }

  let matched = 0;
  let refSizeChanged = false;
  for (const curAct of CS.curSpec.actions) {
    const inAct = inById.get(curAct.id)
      || (curAct.frames[0] ? inByStem.get(fileStemLower(curAct.frames[0].file)) : null);
    if (!inAct) continue;
    matched++;
    if (inAct.label) curAct.label = inAct.label;
    if (inAct.category) curAct.category = inAct.category;
    if (inAct.playback) curAct.playback = inAct.playback;
    if (Number.isFinite(inAct.frameDur)) curAct.frameDur = inAct.frameDur;
    if (Array.isArray(inAct.dwell) && inAct.dwell.length >= 2) curAct.dwell = inAct.dwell.slice();
    curAct.grabPoint = inAct.grabPoint ? { ...inAct.grabPoint } : null;
    curAct.userEdited = !!inAct.userEdited;
    curAct.skinOverrides = inAct.skinOverrides
      ? JSON.parse(JSON.stringify(inAct.skinOverrides)) : null;
    if (inAct.effects && typeof inAct.effects === 'object') curAct.effects = { ...inAct.effects };
    if (inAct.blink && typeof inAct.blink === 'object') {
      curAct.blink = {
        ...inAct.blink,
        ...(curAct.blink && curAct.blink.closedFile && !inAct.blink.closedFile ? { closedFile: curAct.blink.closedFile } : {})
      };
    }

    for (let i = 0; i < curAct.frames.length; i++) {
      const cf = curAct.frames[i];
      const cfStem = fileStemLower(cf.file);
      const inf = inAct.frames.find(x => fileStemLower(x.file) === cfStem)
        || inAct.frames[Math.min(i, inAct.frames.length - 1)];
      if (!inf) continue;
      const oldRef = JSON.stringify(cf.refSize || null);
      const nextRef = inf.refSize ? inf.refSize.slice() : null;
      if (oldRef !== JSON.stringify(nextRef)) {
        refSizeChanged = true;
        rawSourceBackup.delete(assetKey(CS.curVariant, cf.file));
      }
      cf.ax = inf.ax;
      cf.ay = inf.ay;
      cf.s = inf.s;
      // 旋转/镜像/代理尺寸同样套用，漏掉会让导入后朝向与导出前不一致
      if (Number.isFinite(Number(inf.rot)) && Number(inf.rot)) cf.rot = Number(inf.rot);
      else delete cf.rot;
      if (inf.flipX) cf.flipX = true; else delete cf.flipX;
      if (inf.flipY) cf.flipY = true; else delete cf.flipY;
      if (Number.isFinite(Number(inf.proxySize)) && Number(inf.proxySize) > 0) cf.proxySize = Math.round(Number(inf.proxySize));
      else delete cf.proxySize;
      if (Number.isFinite(inf.dur)) cf.dur = inf.dur;
      cf.refSize = nextRef;
      if (inf.noLegacyRef) cf.noLegacyRef = true;
      else delete cf.noLegacyRef;
    }
  }
  if (refSizeChanged) mediaCache.clear();

  syncCanvasInputs();
  renderActionList();
  await selectAction(CS.curActId, false);
  markDirtyAndScheduleAutoSave();
  setToast(`已导入 JSON：成功匹配并更新 ${matched}/${CS.curSpec.actions.length} 个动作参数`);
}

export function openNewCharDialog() {
  if (!bridge.isDesktop()) return setToast('仅桌面端支持新增本地角色', true);
  const inp = $('newCharInput');
  const errEl = $('newCharErr');
  const okBtn = $('btnNewCharOk');
  const modal = $('newCharModal');
  if (!inp || !errEl || !okBtn || !modal) return;
  errEl.textContent = '';
  inp.value = '';
  okBtn.disabled = false;
  modal.hidden = false;
  inp.focus();
  const close = () => { modal.hidden = true; };
  const submit = async () => {
    const name = inp.value.trim();
    if (!name) { errEl.textContent = '角色名称不能为空'; return; }
    if (isReservedName(name)) { errEl.textContent = '不能与内置角色“大壮”重名，请换一个名称'; return; }
    const taken = collectUsedCharNames(null);
    if (taken.has(name.toLowerCase())) {
      errEl.textContent = `已存在名为“${name}”的角色，请换一个名称`;
      return;
    }
    okBtn.disabled = true;
    try {
      const entry = await bridge.createCharacter(name);
      if (!entry) { okBtn.disabled = false; return; }
      close();
      await registry.refresh();
      const target = registry.get(entry.id);
      if (target) loadCharacterSpec(target, null, entry.id);
      setToast(`已新增角色「${entry.name || name}」${entry.notice ? `（${entry.notice}）` : ''}`);
    } catch (err) {
      okBtn.disabled = false;
      errEl.textContent = String(err || '创建失败');
    }
  };
  okBtn.onclick = submit;
  if ($('btnNewCharCancel')) $('btnNewCharCancel').onclick = close;
  if ($('btnNewCharCloseX')) $('btnNewCharCloseX').onclick = close;
  modal.onclick = e => { if (e.target === modal) close(); };
  inp.onkeydown = e => {
    if (e.key === 'Enter') { e.preventDefault(); submit(); }
    else if (e.key === 'Escape') { e.preventDefault(); close(); }
  };
}

export function openNewVariantDialog() {
  if (!canModifyCurCharMeta()) return setToast('内置「大壮」或在线示例不支持新增皮肤', true);
  const inp = $('newVariantInput');
  const errEl = $('newVariantErr');
  const okBtn = $('btnNewVariantOk');
  const modal = $('newVariantModal');
  if (!inp || !errEl || !okBtn || !modal) return;
  errEl.textContent = '';
  inp.value = '';
  okBtn.disabled = false;
  modal.hidden = false;
  inp.focus();
  const close = () => { modal.hidden = true; };
  const submit = async () => {
    const name = inp.value.trim();
    if (!name) { errEl.textContent = '皮肤名称不能为空'; return; }
    if (!Array.isArray(CS.curSpec.variants) || !CS.curSpec.variants.length) {
      CS.curSpec.variants = [{ id: 'default', name: '默认', dir: '' }];
    }
    const lowerName = name.toLowerCase();
    if (CS.curSpec.variants.some(v => String(v.name || v.id || '').trim().toLowerCase() === lowerName)) {
      errEl.textContent = `已存在名为“${name}”的皮肤，请换一个名称`;
      return;
    }
    okBtn.disabled = true;
    try {
      const id = buildUniqueVariantId(name, CS.curSpec.variants);
      const dir = `variants/${id}`;
      CS.curSpec.variants.push({ id, name, dir });
      CS.curVariant = id;
      CS.compareOriginal = false;
      CS.mattePreviewCache = { key: '', canvas: null };
      CS.hoverSample = { key: '', canvas: null, data: null, w: 0, h: 0 };
      close();
      renderSourceSelectors();
      renderActionList();
      await selectAction(CS.curActId, false);
      updateExportBox();
      if (canAutoSaveNow()) {
        await saveAllChanges({ manual: false, silent: true });
      } else {
        markDirtyAndScheduleAutoSave({ historyKey: 'add_variant' });
      }
      setToast(`已新增皮肤「${name}」（目录：${dir}）`);
    } catch (err) {
      okBtn.disabled = false;
      errEl.textContent = String(err && err.message ? err.message : err);
    }
  };
  okBtn.onclick = submit;
  if ($('btnNewVariantCancel')) $('btnNewVariantCancel').onclick = close;
  if ($('btnNewVariantCloseX')) $('btnNewVariantCloseX').onclick = close;
  modal.onclick = e => { if (e.target === modal) close(); };
  inp.onkeydown = e => {
    if (e.key === 'Enter') { e.preventDefault(); submit(); }
    else if (e.key === 'Escape') { e.preventDefault(); close(); }
  };
}

export function deleteCurrentVariant() {
  if (!canModifyCurCharMeta()) return setToast('内置「大壮」或在线示例不支持删除皮肤', true);
  const vars = Array.isArray(CS.curSpec.variants) ? CS.curSpec.variants : [];
  if (vars.length <= 1) return setToast('至少需要保留一套皮肤', true);
  const delIdx = vars.findIndex(v => v.id === CS.curVariant);
  if (delIdx < 0) return;
  const target = vars[delIdx];
  const delId = target.id;
  const delName = target.name || delId;
  const delDir = target.dir ? String(target.dir).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') : '';
  const sharedDir = delDir && vars.some((v, i) => i !== delIdx && String(v.dir || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') === delDir);

  openConfirmDialog({
    title: '删除皮肤',
    html: `确定删除皮肤「<b>${escHtml(delName)}</b>」吗？该皮肤下的独立参数覆盖与专属素材引用将被移除，设置面板将自动回退到其余皮肤。`,
    async onConfirm() {
      try {
        CS.curSpec.variants.splice(delIdx, 1);
        for (const act of CS.curSpec.actions || []) {
          if (act && act.skinOverrides && typeof act.skinOverrides === 'object' && Object.prototype.hasOwnProperty.call(act.skinOverrides, delId)) {
            delete act.skinOverrides[delId];
            if (!Object.keys(act.skinOverrides).length) act.skinOverrides = null;
          }
        }
        const prefix = `${delId}::`;
        for (const [k, item] of Array.from(editedAssets.entries())) {
          if (k.startsWith(prefix)) {
            if (!sharedDir && delDir && item && item.diskRelPath && String(item.diskRelPath).startsWith(delDir + '/')) {
              pendingDeleteAssets.add(item.diskRelPath);
            }
            if (item && item.thumbUrl && String(item.thumbUrl).startsWith('blob:')) {
              try { URL.revokeObjectURL(item.thumbUrl); } catch (_) {}
            }
            editedAssets.delete(k);
          }
        }
        for (const k of Array.from(pendingRawBlobs.keys())) {
          if (k.startsWith(prefix)) pendingRawBlobs.delete(k);
        }
        for (const k of Array.from(rawSourceBackup.keys())) {
          if (k.startsWith(prefix)) rawSourceBackup.delete(k);
        }
        for (const k of Array.from(frameMatteMap.keys())) {
          if (k.startsWith(prefix)) frameMatteMap.delete(k);
        }
        const nextVar = CS.curSpec.variants[0];
        CS.curVariant = nextVar.id;
        CS.compareOriginal = false;
        CS.mattePreviewCache = { key: '', canvas: null };
        CS.hoverSample = { key: '', canvas: null, data: null, w: 0, h: 0 };
        mediaCache.clear();
        renderSourceSelectors();
        renderActionList();
        await selectAction(CS.curActId, false);
        updateExportBox();
        if (canAutoSaveNow()) {
          await saveAllChanges({ manual: false, silent: true });
        } else {
          markDirtyAndScheduleAutoSave({ historyKey: 'delete_variant' });
        }
        setToast(`已删除皮肤「${delName}」，已切回「${nextVar.name || nextVar.id}」`);
      } catch (err) {
        setToast('删除皮肤失败：' + (err && err.message ? err.message : err), true);
      }
    }
  });
}

if ($('btnRenameChar')) $('btnRenameChar').onclick = openRenameDialog;
if ($('btnNewChar')) $('btnNewChar').onclick = openNewCharDialog;
if ($('btnDeleteChar')) $('btnDeleteChar').onclick = deleteCurrentCharacter;
export function openRenameVariantDialog() {
  if (!canModifyCurCharMeta()) return setToast('内置「大壮」或在线示例不支持修改皮肤名称', true);
  const vars = Array.isArray(CS.curSpec.variants) ? CS.curSpec.variants : [];
  const target = vars.find(v => v.id === CS.curVariant) || vars[0];
  if (!target) return setToast('未找到可修改的皮肤', true);
  const inp = $('renameVariantInput');
  const errEl = $('renameVariantErr');
  const okBtn = $('btnRenameVariantOk');
  const modal = $('renameVariantModal');
  if (!inp || !errEl || !okBtn || !modal) return;
  errEl.textContent = '';
  inp.value = target.name || target.id;
  okBtn.disabled = false;
  modal.hidden = false;
  inp.focus();
  inp.select();
  const close = () => { modal.hidden = true; };
  const submit = async () => {
    const nextName = inp.value.trim();
    if (!nextName) { errEl.textContent = '皮肤名称不能为空'; return; }
    if (nextName === (target.name || target.id)) { close(); return; }
    const lowerName = nextName.toLowerCase();
    if (vars.some(v => v !== target && String(v.name || v.id || '').trim().toLowerCase() === lowerName)) {
      errEl.textContent = `已存在名为“${nextName}”的皮肤，请换一个名称`;
      return;
    }
    okBtn.disabled = true;
    const prevName = target.name;
    try {
      target.name = nextName;
      renderSourceSelectors();
      updateExportBox();
      if (canAutoSaveNow()) {
        await saveAllChanges({ manual: false, silent: true });
      } else {
        markDirtyAndScheduleAutoSave({ historyKey: 'rename_variant' });
      }
      close();
      setToast(`已修改皮肤名称为「${nextName}」`);
    } catch (err) {
      target.name = prevName;
      renderSourceSelectors();
      updateExportBox();
      okBtn.disabled = false;
      errEl.textContent = String(err && err.message ? err.message : err);
    }
  };
  okBtn.onclick = submit;
  if ($('btnRenameVariantCancel')) $('btnRenameVariantCancel').onclick = close;
  if ($('btnRenameVariantCloseX')) $('btnRenameVariantCloseX').onclick = close;
  modal.onclick = e => { if (e.target === modal) close(); };
  inp.onkeydown = e => {
    if (e.key === 'Enter') { e.preventDefault(); submit(); }
    else if (e.key === 'Escape') { e.preventDefault(); close(); }
  };
}

if ($('btnNewVariant')) $('btnNewVariant').onclick = openNewVariantDialog;
if ($('btnDeleteVariant')) $('btnDeleteVariant').onclick = deleteCurrentVariant;
if ($('btnRenameVariant')) $('btnRenameVariant').onclick = openRenameVariantDialog;
if ($('btnGuide')) $('btnGuide').onclick = () => { $('guideModal').hidden = false; };
if ($('btnGuideClose')) $('btnGuideClose').onclick = () => { $('guideModal').hidden = true; };
if ($('btnGuideCloseX')) $('btnGuideCloseX').onclick = () => { $('guideModal').hidden = true; };
if ($('guideModal')) $('guideModal').onclick = e => { if (e.target === $('guideModal')) $('guideModal').hidden = true; };

async function loadNativeImportedCharacter(entry) {
  if (!entry || !entry.id) return;
  await registry.refresh();
  const target = registry.get(entry.id);
  if (target) loadCharacterSpec(target, null, entry.id);
  const finalName = (target && target.name) || entry.name || entry.id;
  setToast(entry.notice ? `已导入角色「${finalName}」· ${entry.notice}` : `已导入角色「${finalName}」`);
}

if (bridge.isAndroid && bridge.isAndroid()) {
  if ($('btnPickDir')) $('btnPickDir').hidden = true;
  if ($('btnLoadUrl')) $('btnLoadUrl').hidden = true;
  if ($('remoteUrl')) $('remoteUrl').hidden = true;
}

$('btnPickDir').onclick = async () => {
  if (bridge.isAndroid && bridge.isAndroid()) {
    setToast('安卓端仅支持导入 ZIP 角色包', true);
    return;
  }
  if (bridge.isDesktop()) {
    try {
      const entry = await bridge.importCharacterFolder();
      if (entry) await loadNativeImportedCharacter(entry);
    } catch (err) {
      setToast('导入目录失败：' + (err && err.message ? err.message : err), true);
    }
    return;
  }
  $('inDir').click();
};
$('inDir').onchange = async e => {
  if (bridge.isAndroid && bridge.isAndroid()) {
    e.target.value = '';
    setToast('安卓端仅支持导入 ZIP 角色包', true);
    return;
  }
  const files = Array.from(e.target.files || []);
  e.target.value = '';
  if (!files.length) return;
  try {
    const firstRel = files[0].webkitRelativePath || files[0].name;
    const folderName = firstRel.includes('/') ? firstRel.split('/')[0] : 'custom';
    const spec = await buildSpecFromVirtualFiles(
      files.map(f => ({ path: f.webkitRelativePath || f.name, file: f })),
      folderName
    );
    loadCharacterSpec(spec, `${spec.name}（本地目录）`, spec.id);
    const tip = spec._notice
      ? `已载入本地目录「${spec.name}」（${spec.actions.length} 动作）· ${spec._notice}`
      : `已载入本地目录「${spec.name}」（${spec.actions.length} 个动作）`;
    setToast(tip);
  } catch (err) {
    setToast('导入目录失败：' + err.message, true);
  }
};

$('btnPickZip').onclick = async () => {
  if (bridge.isDesktop()) {
    try {
      const entry = await bridge.importCharacterZip();
      if (entry) await loadNativeImportedCharacter(entry);
    } catch (err) {
      setToast('导入 ZIP 失败：' + (err && err.message ? err.message : err), true);
    }
    return;
  }
  $('inZip').click();
};
$('inZip').onchange = async e => {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    await importZipFile(file);
  } catch (err) {
    setToast('解析 ZIP 失败：' + err.message, true);
  }
};

if ($('btnImportJson')) $('btnImportJson').onclick = () => $('inJson').click();
if ($('inJson')) $('inJson').onchange = async e => {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    await applyImportedJson(parsed);
  } catch (err) {
    setToast('导入 JSON 失败：' + err.message, true);
  }
};

$('inImgs').onchange = async e => {
  const files = e.target.files;
  await appendPickedImageFiles(files);
  e.target.value = '';
};

const wrap = $('canvasWrap');
wrap.addEventListener('dragover', e => { e.preventDefault(); wrap.classList.add('dragover'); });
wrap.addEventListener('dragleave', () => wrap.classList.remove('dragover'));
wrap.addEventListener('drop', async e => {
  e.preventDefault();
  wrap.classList.remove('dragover');
  const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
  if (!files.length) return;
  const zipFile = files.find(f => /\.(zip|deskboy)$/i.test(f.name));
  if (zipFile) {
    try { await importZipFile(zipFile); } catch (err) { setToast('解析 ZIP 失败：' + err.message, true); }
    return;
  }
  const jsonFile = files.find(f => /\.json$/i.test(f.name));
  if (jsonFile) {
    try { await applyImportedJson(JSON.parse(await jsonFile.text())); } catch (err) { setToast('导入 JSON 失败：' + err.message, true); }
    return;
  }
  await appendPickedImageFiles(files);
});

export async function loadFromRemoteUrl(url) {
  if (bridge.isAndroid && bridge.isAndroid()) {
    setToast('安卓端仅支持导入 ZIP 角色包，请使用「导入 ZIP」', true);
    return;
  }
  let info;
  try {
    info = inspectRemoteCharacterUrl(url);
  } catch (err) {
    setToast(err.message, true);
    return;
  }
  if (info.warnings.length) {
    setToast(`提示：${info.warnings.join('、')}，继续加载`);
  }
  const clean = info.url;
  const btn = $('btnLoadUrl');
  if (btn) btn.disabled = true;
  try {
    const pkg = await fetchRemoteCharacterPackage(clean, {
      onProgress: msg => setToast(msg)
    });
    const spec = normalizeManifest(pkg.manifest, {
      id: pkg.manifest.id || 'online_char',
      baseUrl: pkg.baseUrl
    });
    if (!spec.actions.length) throw new Error('清单中缺少动作');
    spec.rawFileMap = pkg.rawFileMap;
    spec.sourceUrl = clean;

    if (bridge.isDesktop && bridge.isDesktop() && typeof bridge.saveCharacterAsset === 'function') {
      await registry.refresh();
      const existingIds = new Set(registry.list().map(c => c.id));
      const installed = await installRemoteCharacterPackage(pkg, {
        bridge,
        existingIds,
        onProgress: msg => setToast(msg)
      });
      await registry.refresh();
      const installedSpec = registry.get(installed.id);
      if (installedSpec) {
        loadCharacterSpec(installedSpec, null, installed.id);
      } else {
        spec.id = installed.id;
        spec.name = installed.name;
        spec.installed = true;
        loadCharacterSpec(spec, `${installed.name}（在线）`, installed.id);
      }
      const extra = installed.notice ? ` · ${installed.notice}` : '';
      setToast(`已在线加载并保存到角色列表「${installed.name}」（${spec.actions.length} 个动作，${installed.assetCount} 个素材）${extra}`);
    } else {
      loadCharacterSpec(spec, `${spec.name}（在线）`, spec.id);
      setToast(`已在线加载「${spec.name}」（${spec.actions.length} 个动作）`);
    }
  } catch (err) {
    setToast('在线加载失败：' + (err && err.message ? err.message : err), true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

$('btnLoadUrl').onclick = () => loadFromRemoteUrl($('remoteUrl').value);
$('btnLoadGithub').onclick = () => {
  const onlineDz = normalizeManifest(BUILTIN_DAZHUANG.raw, {
    id: 'dazhuang',
    baseUrl: GITHUB_ASSETS_BASE,
    isBuiltin: true
  });
  loadCharacterSpec(onlineDz, '大壮（GitHub 在线）', 'dazhuang_online');
  setToast('已切换到 GitHub main 分支在线素材源');
};

$('btnSaveTop').onclick = () => saveAllChanges({ manual: true });
$('btnSaveTauri').onclick = () => saveAllChanges({ manual: true });
$('chkAutoSave').onchange = () => {
  CS.autoSaveEnabled = !!$('chkAutoSave').checked;
  if (CS.autoSaveEnabled && canAutoSaveNow() && isDirty()) {
    saveAllChanges({ manual: false, silent: true });
  }
};


export function openPrefsDb() {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise(resolve => {
    try {
      const req = indexedDB.open('deskboy-helper-prefs', 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains('kv')) req.result.createObjectStore('kv');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch (_) { resolve(null); }
  });
}

export async function idbGetPref(key) {
  const db = await openPrefsDb();
  if (!db) return null;
  return new Promise(resolve => {
    try {
      const tx = db.transaction('kv', 'readonly');
      const req = tx.objectStore('kv').get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    } catch (_) { resolve(null); }
  });
}

export async function idbSetPref(key, val) {
  const db = await openPrefsDb();
  if (!db) return;
  await new Promise(resolve => {
    try {
      const tx = db.transaction('kv', 'readwrite');
      if (val === null || val === undefined) tx.objectStore('kv').delete(key);
      else tx.objectStore('kv').put(val, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch (_) { resolve(); }
  });
}

export function updateExportDirUI() {
  const lbl = $('exportDirLabel');
  const clearBtn = $('btnClearExportDir');
  if (!lbl) return;
  if (bridge.isDesktop()) {
    if (CS.desktopExportDir) {
      lbl.textContent = `路径：${CS.desktopExportDir}`;
      lbl.title = `默认导出路径：${CS.desktopExportDir}`;
      if (clearBtn) clearBtn.style.display = 'inline-block';
    } else {
      lbl.textContent = '路径：未设置';
      lbl.title = '默认导出路径未设置（导出时手动选择），点击右侧「设路径」可预设目录';
      if (clearBtn) clearBtn.style.display = 'none';
    }
  } else if (CS.browserExportDirHandle && CS.browserExportDirHandle.name) {
    lbl.textContent = `路径：${CS.browserExportDirHandle.name}`;
    lbl.title = `浏览器默认起始文件夹：${CS.browserExportDirHandle.name}`;
    if (clearBtn) clearBtn.style.display = 'inline-block';
  } else {
    lbl.textContent = '路径：未设置';
    lbl.title = typeof window.showSaveFilePicker === 'function'
      ? '导出时弹出保存位置窗口，也可设置默认起始目录'
      : '当前浏览器不支持目录选择，将直接下载到系统下载目录';
    if (clearBtn) clearBtn.style.display = 'none';
  }
}

export async function initExportDirPrefs() {
  try {
    if (bridge.isDesktop()) {
      CS.desktopExportDir = (await bridge.getExportDir()) || '';
    } else {
      const handle = await idbGetPref('export_dir_handle');
      if (handle && handle.kind === 'directory') CS.browserExportDirHandle = handle;
    }
  } catch (_) {}
  updateExportDirUI();
}

export async function pickDefaultExportDir() {
  try {
    if (bridge.isDesktop()) {
      const dir = await bridge.pickExportDir();
      if (dir) {
        CS.desktopExportDir = dir;
        updateExportDirUI();
        setToast(`已设置默认导出路径：${dir}`);
      }
      return;
    }
    if (typeof window.showDirectoryPicker !== 'function') {
      return setToast('当前浏览器不支持默认目录选择（保存时可手动选路径或直接下载）', true);
    }
    const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
    if (handle) {
      CS.browserExportDirHandle = handle;
      await idbSetPref('export_dir_handle', handle);
      updateExportDirUI();
      setToast(`已设置默认导出目录：${handle.name}`);
    }
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    setToast('设置默认路径失败：' + (err.message || err), true);
  }
}

export async function clearDefaultExportDir() {
  try {
    if (bridge.isDesktop()) {
      await bridge.setExportDir('');
      CS.desktopExportDir = '';
    } else {
      CS.browserExportDirHandle = null;
      await idbSetPref('export_dir_handle', null);
    }
    updateExportDirUI();
    setToast('已清除默认导出路径');
  } catch (err) {
    setToast('清除失败：' + (err.message || err), true);
  }
}

export async function saveFileWithDialog({ defaultName, filterName, filterExts, mimeType, bytesOrBlob }) {
  if (bridge.isDesktop()) {
    const bytes = bytesOrBlob instanceof Blob
      ? new Uint8Array(await bytesOrBlob.arrayBuffer())
      : (bytesOrBlob instanceof Uint8Array ? bytesOrBlob : new TextEncoder().encode(String(bytesOrBlob)));
    const savedPath = await bridge.saveExportFile({
      defaultName,
      filterName,
      filterExts,
      bytes
    });
    if (!savedPath) return { saved: false, cancelled: true };
    return { saved: true, path: savedPath };
  }

  if (typeof window.showSaveFilePicker === 'function') {
    const acceptExts = (filterExts || []).map(e => (e.startsWith('.') ? e : '.' + e));
    const pickerOpts = {
      suggestedName: defaultName,
      types: acceptExts.length ? [{
        description: filterName || '文件',
        accept: { [mimeType || 'application/octet-stream']: acceptExts }
      }] : undefined
    };
    let handle = null;
    try {
      handle = await window.showSaveFilePicker({
        ...pickerOpts,
        startIn: CS.browserExportDirHandle || 'downloads'
      });
    } catch (err) {
      if (err && err.name === 'AbortError') return { saved: false, cancelled: true };
      if (CS.browserExportDirHandle) {
        try {
          handle = await window.showSaveFilePicker(pickerOpts);
        } catch (err2) {
          if (err2 && err2.name === 'AbortError') return { saved: false, cancelled: true };
          throw err2;
        }
      } else {
        throw err;
      }
    }
    const writable = await handle.createWritable();
    await writable.write(bytesOrBlob);
    await writable.close();
    return { saved: true, path: handle.name || defaultName };
  }

  const blob = bytesOrBlob instanceof Blob
    ? bytesOrBlob
    : new Blob([bytesOrBlob], { type: mimeType || 'application/octet-stream' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = defaultName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  return { saved: true, fallback: true, path: defaultName };
}

if ($('btnSetExportDir')) $('btnSetExportDir').onclick = pickDefaultExportDir;
if ($('btnClearExportDir')) $('btnClearExportDir').onclick = clearDefaultExportDir;

$('btnExportZip').onclick = async () => {
  if (CS.exportInFlight) return setToast('正在导出，请勿重复点击');
  CS.exportInFlight = true;
  try {
    const exportAllVariants = !!($('chkExportAllVariants') && $('chkExportAllVariants').checked);
    const variantIds = exportAllVariants
      ? CS.curSpec.variants.map(v => v.id)
      : [CS.curVariant];
    const manifest = buildExportManifest(variantIds);
    const entries = [];
    const added = new Set(['character.json']);
    const diskPathRemap = new Map();
    let webpCount = 0;
    const normDir = v => (v && v.dir ? v.dir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') : '');
    const otherDirs = CS.curSpec.variants
      .filter(v => !variantIds.includes(v.id))
      .map(normDir).filter(Boolean);
    const belongsToExport = relPath => !otherDirs.some(d => relPath === d || relPath.startsWith(d + '/'));
    const findEdited = relPath => {
      for (const vid of variantIds) {
        const hit = editedAssets.get(assetKey(vid, relPath));
        if (hit) return hit;
      }
      // 只认导出变体的编辑图，不把未导出变体的图带进单变体包
      for (const [key, item] of editedAssets.entries()) {
        if (item && item.diskRelPath === relPath
          && variantIds.some(vid => key.startsWith(vid + '::'))) return item;
      }
      return null;
    };

    const addExportEntry = async (origPath, bytes, canvasHint = null, extraSourcePaths = []) => {
      const cleanPath = String(origPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
      if (!cleanPath) return false;
      let finalPath = cleanPath;
      let finalBytes = bytes;
      const isAnimWebp = isAnimatedWebpBytes(finalBytes);
      const isStaticImg = !/\.gif$/i.test(cleanPath) && !isAnimWebp && STATIC_COMPRESSIBLE_EXT_RE.test(cleanPath);
      if (isStaticImg) {
        if (/\.webp$/i.test(cleanPath) && isWebpBytes(finalBytes)) {
          webpCount++;
        } else if (canvasHint) {
          const proxy = await canvasToRuntimeProxyBytes(canvasHint);
          if (proxy && proxy.ext === 'webp') {
            finalPath = ensureWebpExt(cleanPath);
            finalBytes = proxy.bytes;
            webpCount++;
          } else if (!finalBytes && proxy && proxy.bytes) {
            finalBytes = proxy.bytes;
          }
        } else if (finalBytes && finalBytes.length) {
          const converted = await transcodeBytesToWebp(finalBytes);
          if (converted && converted.ext === 'webp') {
            finalPath = ensureWebpExt(cleanPath);
            finalBytes = converted.bytes;
            webpCount++;
          }
        }
      }
      if (!finalBytes || !finalBytes.length) return false;
      const finalKey = finalPath.toLowerCase();
      if (added.has(finalKey)) return true;
      added.add(finalKey);
      added.add(cleanPath.toLowerCase());
      diskPathRemap.set(cleanPath.toLowerCase(), finalPath);
      for (const sp of extraSourcePaths) {
        const sc = String(sp || '').replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
        if (sc) {
          added.add(sc);
          diskPathRemap.set(sc, finalPath);
        }
      }
      entries.push({ path: finalPath, data: finalBytes });
      return true;
    };

    setToast('正在将素材压缩为 WebP 并打包 ZIP…');

    if (CS.curSpec.rawFileMap instanceof Map) {
      for (const [relPath, rawItem] of CS.curSpec.rawFileMap.entries()) {
        const cleanRel = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
        if (!cleanRel || added.has(cleanRel.toLowerCase()) || !belongsToExport(cleanRel)) continue;
        const edited = findEdited(cleanRel);
        const zipPath = edited ? (edited.diskRelPath || cleanRel) : cleanRel;
        if (added.has(zipPath.toLowerCase()) || !belongsToExport(zipPath)) continue;
        if (edited) {
          await addExportEntry(zipPath, edited.pngBytes || null, edited.canvas, [cleanRel]);
        } else {
          const bytes = await readRawBytes(rawItem);
          if (bytes && bytes.length) await addExportEntry(zipPath, bytes, null, [cleanRel]);
        }
      }
    }

    const missingAssets = [];
    const pushAsset = async (variantId, rel, canvasFallback = null, zipPathOverride = '') => {
      if (!rel) return;
      const diskRel = resolveDiskRelPath(CS.curSpec, variantId, rel);
      const edited = editedAssets.get(assetKey(variantId, rel)) || findEdited(diskRel);
      const zipPath = zipPathOverride || (edited ? (edited.diskRelPath || diskRel) : diskRel);
      if (added.has(zipPath.toLowerCase())) return;
      if (edited) {
        if (await addExportEntry(zipPath, edited.pngBytes || null, edited.canvas, [diskRel])) return;
      }
      if (pendingRawBlobs.has(diskRel)) {
        if (await addExportEntry(zipPath, pendingRawBlobs.get(diskRel), null, [diskRel])) return;
      }
      const urls = resolveAssetUrls(CS.curSpec, variantId, rel, {
        assetRoot: assetRootFor(CS.curSpec), baseUrl: CS.curSpec.baseUrl
      });
      for (const u of urls) {
        try {
          if (/^https?:\/\/(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|localhost|\[::1\])/i.test(u)) continue;
          const resp = await fetch(u, { signal: AbortSignal.timeout(15000) });
          if (resp.ok) {
            const buf = await resp.arrayBuffer();
            if (buf.byteLength > 64 * 1024 * 1024) continue;
            if (await addExportEntry(zipPath, new Uint8Array(buf), null, [diskRel])) return;
          }
        } catch (_) {}
      }
      if (canvasFallback) {
        if (await addExportEntry(zipPath, null, canvasFallback, [diskRel])) return;
      }
      missingAssets.push(zipPath);
    };

    let firstMediaCanvas = null;
    for (const variantId of variantIds) {
      for (const act of CS.curSpec.actions) {
        const media = await getActionMedia(CS.curSpec, variantId, act, false);
        for (let i = 0; i < act.frames.length; i++) {
          const rel = effectiveFrameFile(act, i, variantId);
          const mf = media[Math.min(i, media.length - 1)];
          const c = mf ? sourceToCanvas(mf.source) : null;
          if (!firstMediaCanvas && c) firstMediaCanvas = c;
          await pushAsset(variantId, rel, c);
        }
        if (act.blink && act.blink.closedFile) await pushAsset(variantId, act.blink.closedFile);
        const ovClosed = act.skinOverrides && act.skinOverrides[variantId] && act.skinOverrides[variantId].blink
          && act.skinOverrides[variantId].blink.closedFile;
        if (ovClosed) await pushAsset(variantId, ovClosed);
        if (act.projectile && act.projectile.file) await pushAsset(variantId, act.projectile.file);
        const ovProj = effectiveProjectile(act, variantId);
        if (ovProj && ovProj.file) await pushAsset(variantId, ovProj.file);
      }
    }
    if (CS.curSpec.avatar) {
      const avRel = CS.curSpec.avatar;
      if (CS.curSpec.builtin && CS.curSpec.id === 'dazhuang' && avRel === 'avatar_shy.webp') {
        try {
          const resp = await fetch(`${assetRootFor(CS.curSpec)}/avatar_shy.webp`);
          if (resp.ok) {
            await addExportEntry(avRel, new Uint8Array(await resp.arrayBuffer()));
          } else {
            await pushAsset(variantIds[0], avRel, firstMediaCanvas, avRel);
          }
        } catch (_) {
          await pushAsset(variantIds[0], avRel, firstMediaCanvas, avRel);
        }
      } else {
        await pushAsset(variantIds[0], avRel, firstMediaCanvas, avRel);
      }
    }

    rewriteManifestExportPaths(manifest, diskPathRemap);
    entries.unshift({ path: 'character.json', data: JSON.stringify(manifest, null, 2) });

    const blob = buildZipBlob(entries);
    const defaultName = exportAllVariants
      ? `${CS.curSpec.id || 'character'}.zip`
      : `${CS.curSpec.id || 'character'}-${CS.curVariant}.zip`;
    const res = await saveFileWithDialog({
      defaultName,
      filterName: '角色压缩包 (.zip)',
      filterExts: ['zip', 'deskboy'],
      mimeType: 'application/zip',
      bytesOrBlob: blob
    });
    if (!res.saved) return setToast('已取消导出 ZIP');
    const scopeLabel = exportAllVariants
      ? `全部 ${variantIds.length} 套皮肤`
      : `当前皮肤「${(getVariantObj(CS.curSpec, CS.curVariant) || {}).name || CS.curVariant}」`;
    const webpTip = webpCount > 0 ? `，含 ${webpCount} 张 WebP` : '';
    setToast(`已导出${scopeLabel}角色包（${entries.length} 个文件${webpTip}${missingAssets.length ? `，缺 ${missingAssets.length} 个素材` : ''}）：${res.path}`, missingAssets.length > 0);
  } catch (err) {
    setToast('导出 ZIP 失败：' + err.message, true);
  } finally {
    CS.exportInFlight = false;
  }
};

$('btnDownload').onclick = async () => {
  try {
    updateExportBox(true);
    const blob = new Blob([$('outBox').value], { type: 'application/json;charset=utf-8' });
    const res = await saveFileWithDialog({
      defaultName: 'character.json',
      filterName: 'JSON 配置文件 (.json)',
      filterExts: ['json'],
      mimeType: 'application/json',
      bytesOrBlob: blob
    });
    if (!res.saved) return setToast('已取消保存 character.json');
    setToast(`已保存 JSON：${res.path}`);
  } catch (err) {
    setToast('导出 JSON 失败：' + err.message, true);
  }
};

$('btnCopy').onclick = async () => {
  updateExportBox(true);
  const box = $('outBox');
  let ok = false;
  try { await navigator.clipboard.writeText(box.value); ok = true; } catch (_) {}
  if (!ok) { box.select(); ok = document.execCommand('copy'); }
  setToast(ok ? '已复制 character.json 到剪贴板' : '请手动全选文本框复制');
};

$('btnImportText').onclick = async () => {
  try {
    const parsed = JSON.parse($('outBox').value.trim());
    await applyImportedJson(parsed);
  } catch (err) {
    setToast('JSON 解析失败：' + err.message, true);
  }
};

$('btnResetOne').onclick = () => {
  openConfirmDialog({
    title: '确认还原当前动作',
    html: '将把<b>当前动作全部帧与全部皮肤参数</b>还原到载入时初始值，不是只还原当前帧。确定吗？',
    onConfirm: () => resetCurrentAction()
  });
};
async function resetCurrentAction() {
  const orig = JSON.parse(CS.initialSpecJson);
  const origAct = (orig.actions || []).find(a => a.id === CS.curActId);
  const curAct = CS.curSpec.actionMap.get(CS.curActId);
  if (!origAct || !curAct) return;
  for (let i = 0; i < curAct.frames.length; i++) {
    const fr = curAct.frames[i];
    const ak = assetKey(CS.curVariant, fr.file);
    const prev = editedAssets.get(ak);
    if (prev) {
      if (prev.thumbUrl) URL.revokeObjectURL(prev.thumbUrl);
      if (CS.curSpec.builtin || CS.curSpec.installed) {
        pendingDeleteAssets.add(prev.diskRelPath || resolveDiskRelPath(CS.curSpec, CS.curVariant, fr.file));
      }
    }
    editedAssets.delete(ak);
    frameMatteMap.delete(frameKey(CS.curVariant, CS.curActId, i));
  }
  const normalizedOrig = normalizeManifest({ actions: [origAct] }).actions[0];
  if (CS.curSpec.avatar !== orig.avatar) CS.curSpec.avatar = orig.avatar || CS.curSpec.avatar;
  curAct.frames = normalizedOrig.frames;
  curAct.grabPoint = normalizedOrig.grabPoint || null;
  curAct.userEdited = normalizedOrig.userEdited;
  curAct.skinOverrides = normalizedOrig.skinOverrides;
  curAct.effects = normalizedOrig.effects;
  curAct.blink = normalizedOrig.blink;
  curAct.label = normalizedOrig.label;
  CS.selectedBox = null;
  CS.previewBlinkCache = { key: '', canvas: null };
  CS.curFrameIdx = 0;
  CS.compareOriginal = false;
  CS.mattePreviewCache = { key: '', canvas: null };
  renderActionList();
  await selectAction(CS.curActId, false);
  markDirtyAndScheduleAutoSave();
  setToast(`已还原动作「${curAct.label}」`);
}

$('btnResetAll').onclick = () => {
  openConfirmDialog({
    title: '确认重置全角色',
    html: '将把<b>全角色全部动作与全部皮肤</b>恢复到载入时初始参数并清除草稿，未保存修改将丢失。确定吗？',
    onConfirm: () => resetWholeCharacter()
  });
};
function resetWholeCharacter() {
  try { localStorage.removeItem('deskboy.calibrator.draft.' + CS.curSessionKey); } catch (_) {}
  const orig = JSON.parse(CS.initialSpecJson);
  const spec = normalizeManifest(orig, {
    id: CS.curSpec.id,
    rev: CS.curSpec.rev,
    installed: CS.curSpec.installed,
    isBuiltin: CS.curSpec.builtin,
    hasOverride: CS.curSpec.hasOverride,
    baseUrl: CS.curSpec.baseUrl,
    blobMap: CS.curSpec.blobMap,
    rawFileMap: CS.curSpec.rawFileMap
  });
  loadCharacterSpec(spec, null, CS.curSessionKey);
  setToast('已恢复初始参数');
}

window.addEventListener('keydown', e => {
  const ae = document.activeElement;
  const inTextField = ae && (
    ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT'
    || (ae.tagName === 'INPUT' && !['range', 'checkbox', 'button', 'color'].includes(ae.type))
  );
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    saveAllChanges({ manual: true });
    return;
  }
  if ((e.ctrlKey || e.metaKey) && !inTextField) {
    const k = e.key.toLowerCase();
    if (k === 'z' && e.shiftKey) {
      e.preventDefault();
      performRedo();
      return;
    }
    if (k === 'z') {
      e.preventDefault();
      performUndo();
      return;
    }
    if (k === 'y') {
      e.preventDefault();
      performRedo();
      return;
    }
  }
  if (inTextField || (ae && ['INPUT', 'TEXTAREA', 'SELECT'].includes(ae.tagName))) return;
  // 焦点在五页签上时左右方向键只切页签（main.js 页签 handler），不得冒泡到这里再挪锚点
  if (ae && ae.getAttribute && ae.getAttribute('role') === 'tab'
    && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return;
  if ((e.key === 'Delete' || e.key === 'Backspace') && CS.selectedBox) {
    if (deleteSelectedBox()) {
      e.preventDefault();
      return;
    }
  }
  const step = e.shiftKey ? 5 : 1;
  let dx = 0, dy = 0;
  if (e.key === 'ArrowLeft') dx = -step;
  else if (e.key === 'ArrowRight') dx = step;
  else if (e.key === 'ArrowUp') dy = -step;
  else if (e.key === 'ArrowDown') dy = step;
  else return;
  e.preventDefault();
  const act = CS.curSpec.actionMap.get(CS.curActId);
  if (!act) return;
  // 选中选区时方向键微调选区（与 Delete 删选区同口径），未选中才挪锚点/抓点
  const mfSize = CS.lastEditorFrameSize;
  if (CS.selectedBox && mfSize && mfSize.w > 0 && mfSize.h > 0) {
    const obb = getSelectedBoxOBB(act, mfSize, CS.selectedBox);
    if (obb) {
      writeBoxOBB(act, mfSize, CS.selectedBox, { ...obb, cx: obb.cx + dx, cy: obb.cy + dy });
      CS.previewBlinkCache = { key: '', canvas: null };
      syncMicroInputs(); scheduleDraw();
      markDirtyAndScheduleAutoSave({ historyKey: 'arrow_nudge_box' });
      return;
    }
  }
  if (CS.editMode === 'grab') {
    const cur = effectiveGrabPoint(act) || { x: 0, y: 0 };
    setWritableGrabPoint(act, { x: cur.x + dx, y: cur.y + dy });
  } else {
    const f = ensureWritableFrameParams(act, CS.curFrameIdx);
    f.ax = (f.ax || 0) + dx;
    f.ay = (f.ay || 0) + dy;
  }
  syncInputs(); refreshListRow(CS.curActId); scheduleDraw(); markDirtyAndScheduleAutoSave({ historyKey: 'arrow_nudge' });
});

