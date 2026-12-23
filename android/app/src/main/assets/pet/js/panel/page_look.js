// 设置面板：外观、角色与皮肤变体
import { bridge } from '../bridge.js';
import { getActiveCharState, setActiveCharState, actionLabelFor, fmtDuration } from '../config.js';
import { resolveAssetUrls, resolveAvatarUrls } from '../character.js';
import { PS, esc, openModalDialog, askText, syncActiveChar, reload, toast, saveNow, render, scaleRow, bindScaleRow } from './store.js';
import { inspectRemoteCharacterUrl, fetchRemoteCharacterPackage, installRemoteCharacterPackage } from '../shared/remote_import.js';

// ---------------- 外观 ----------------
function sortBySavedOrder(list, order, getId) {
  if (!Array.isArray(order) || !order.length) return list.slice();
  const idx = new Map();
  order.forEach((id, i) => { if (!idx.has(id)) idx.set(id, i); });
  return list.slice().sort((a, b) => {
    const ia = idx.has(getId(a)) ? idx.get(getId(a)) : 1e9;
    const ib = idx.has(getId(b)) ? idx.get(getId(b)) : 1e9;
    return ia - ib;
  });
}

function bindGridReorder(container, itemSelector, getId, onReorder) {
  if (!container) return () => false;
  let dragEl = null;
  let dragging = false;
  let startX = 0, startY = 0;
  let startOrder = [];
  let suppressClick = false;
  const DRAG_THRESHOLD = 6;
  const items = () => Array.from(container.querySelectorAll(itemSelector));
  const onMove = ev => {
    if (!dragEl) return;
    if (!dragging) {
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD) return;
      dragging = true;
      suppressClick = true;
      dragEl.classList.add('dragging');
    }
    ev.preventDefault();
    const x = ev.clientX, y = ev.clientY;
    for (const el of items()) {
      if (el === dragEl) continue;
      const r = el.getBoundingClientRect();
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
        const all = items();
        const di = all.indexOf(dragEl);
        const ti = all.indexOf(el);
        if (di < ti) {
          container.insertBefore(dragEl, el.nextSibling);
        } else {
          container.insertBefore(dragEl, el);
        }
        break;
      }
    }
  };
  const onUp = () => {
    if (!dragEl) return;
    const el = dragEl;
    const wasDragging = dragging;
    dragEl = null;
    dragging = false;
    el.classList.remove('dragging');
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    if (wasDragging) {
      const nextOrder = items().map(getId);
      const changed = nextOrder.length !== startOrder.length
        || nextOrder.some((id, i) => id !== startOrder[i]);
      if (changed) onReorder(nextOrder);
      setTimeout(() => { suppressClick = false; }, 0);
    }
  };
  container.querySelectorAll(itemSelector).forEach(item => {
    item.addEventListener('dragstart', ev => ev.preventDefault());
    item.addEventListener('pointerdown', ev => {
      if (ev.pointerType === 'mouse' && ev.button !== 0) return;
      dragEl = item;
      dragging = false;
      startX = ev.clientX;
      startY = ev.clientY;
      startOrder = items().map(getId);
      window.addEventListener('pointermove', onMove, { passive: false });
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });
  });
  return () => suppressClick;
}

export function renderLook() {
  const chars = sortBySavedOrder(PS.registry.list(), PS.cfg && PS.cfg.pet && PS.cfg.pet.char_order, c => c.id);
  const isDazhuang = PS.activeChar.builtin && PS.activeChar.id === 'dazhuang';
  const rawVariants = PS.activeChar.variants && PS.activeChar.variants.length
    ? PS.activeChar.variants : [{ id: 'default', name: '默认', dir: '' }];
  const variants = sortBySavedOrder(rawVariants, PS.charState && PS.charState.variant_order, v => v.id);
  return {
    html() {
      const st = PS.cfg.stat;
      return `
      <div class="section">
        <div class="section-title">陪伴概览</div>
        <div class="kv kv-compact">
          <div class="box"><div class="k">当前动作</div><div class="v">${esc(actionLabelFor(PS.activeChar, PS.charState.action || PS.activeChar.defaultAction))}</div></div>
          <div class="box"><div class="k">今日陪伴</div><div class="v">${fmtDuration(st.secs || 0)}</div></div>
          <div class="box"><div class="k">摸头次数</div><div class="v">${st.touch | 0}</div></div>
          <div class="box"><div class="k">敲键次数</div><div class="v">${st.keys | 0}</div></div>
        </div>
      </div>
      <div class="section">
        <div class="section-title">角色${chars.length > 1 ? '<span class="drag-hint">（可拖动调整顺序）</span>' : ''}</div>
        <div class="char-cards">
          ${chars.map(c => {
            const cState = getActiveCharState(PS.cfg, c);
            const avList = resolveAvatarUrls(c, cState.variant);
            const av = avList[0] || '';
            return `
            <div class="char-card ${c.id === PS.activeChar.id ? 'active' : ''}" data-char="${esc(c.id)}">
              <img src="${esc(av)}" data-fallbacks="${esc(JSON.stringify(avList))}" alt="">
              <div class="cname">${esc(c.name)}</div>
              <div class="cmeta">${c.actions.length} 动作${c.builtin ? '' : ' · 自定义'}</div>
            </div>`;
          }).join('')}
        </div>
        ${bridge.isDesktop() ? `
        <div class="btn-row" style="margin-top:10px">
          <button class="btn primary" id="btn-imp-dir">导入文件夹</button>
          <button class="btn" id="btn-imp-zip">导入 ZIP</button>
          <button class="btn" id="btn-imp-url">导入 URL</button>
          <button class="btn" id="btn-new-char">新建角色</button>
          <button class="btn ghost" id="btn-cal">角色助手</button>
          <button class="btn ghost" id="btn-char-dir">打开目录</button>
          ${!PS.activeChar.builtin ? '<button class="btn" id="btn-rename-char">重命名角色</button><button class="btn danger" id="btn-del-char">删除当前角色</button>' : ''}
        </div>
        <div class="hint">支持标准角色包（含 character.json）或纯 PNG / GIF / WebP 图片文件夹自动识别导入，重名将自动避让。</div>` : (bridge.isAndroid() ? `
        <div class="btn-row" style="margin-top:10px">
          <button class="btn primary" id="btn-imp-zip">导入角色 / 皮肤包 (ZIP)</button>
          <button class="btn" id="btn-exp-zip">导出当前角色 (ZIP)</button>
          ${!PS.activeChar.builtin ? '<button class="btn" id="btn-rename-char">重命名角色</button><button class="btn danger" id="btn-del-char">删除当前角色</button>' : ''}
          ${PS.activeChar.builtin && PS.activeChar.hasOverride ? '<button class="btn ghost" id="btn-reset-builtin">恢复原装默认</button>' : ''}
        </div>
        <div class="hint">支持导入电脑端角色助手导出的 <code>.zip</code> / <code>.deskboy</code> 角色与皮肤包，也可导出当前角色包分享或备份。</div>` : '')}
        ${PS.registry.errors.length ? `<div class="hint" style="color:#c93b3b">部分角色加载失败：${PS.registry.errors.map(e => `${esc(e.id)}(${esc(e.error)})`).join('；')}</div>` : ''}
      </div>
      <div class="section">
        <div class="section-title">大小</div>
        ${scaleRow('look-scale')}
        <div class="hint">${bridge.isAndroid()
          ? '与 APP 首页大小实时同步，每个角色独立记忆大小。'
          : '也可以在桌宠上按住 Ctrl 滚动鼠标滚轮缩放（每个角色独立记忆大小）。'}</div>
      </div>
      ${variants.length > 1 || isDazhuang ? `
      <div class="section">
        <div class="section-title">皮肤${variants.length > 1 ? '<span class="drag-hint">（可拖动调整顺序）</span>' : ''}</div>
        <div class="skin-cards">
          ${variants.map(v => {
            const defAct = (PS.activeChar.actionMap && PS.activeChar.defaultAction && PS.activeChar.actionMap.get(PS.activeChar.defaultAction))
              || (PS.activeChar.actions && PS.activeChar.actions[0]);
            const defFrameFile = (defAct && defAct.frames && defAct.frames[0] && defAct.frames[0].file) || '';
            const thumbList = [];
            const pushUniq = arr => {
              for (const u of arr) if (u && !thumbList.includes(u)) thumbList.push(u);
            };
            if (isDazhuang) {
              pushUniq(resolveAssetUrls(PS.activeChar, v.id, 'e444b9ae.webp'));
            } else if (v.avatar) {
              pushUniq(resolveAssetUrls(PS.activeChar, v.id, v.avatar));
            }
            if (defFrameFile) {
              pushUniq(resolveAssetUrls(PS.activeChar, v.id, defFrameFile));
            }
            pushUniq(resolveAvatarUrls(PS.activeChar, v.id));
            if (defFrameFile) {
              pushUniq(resolveAssetUrls(PS.activeChar, PS.charState.variant, defFrameFile));
            }
            const thumb = thumbList[0] || '';
            return `
            <div class="skin-card ${PS.charState.variant === v.id ? 'active' : ''}" data-skin="${esc(v.id)}">
              <img src="${esc(thumb)}" data-fallbacks="${esc(JSON.stringify(thumbList))}" alt="">
              ${esc(v.name)}
            </div>`;
          }).join('')}
        </div>
      </div>` : ''}
      `;
    },
    bind(scope) {
      const isCharDragging = bindGridReorder(
        scope.querySelector('.char-cards'),
        '.char-card[data-char]',
        el => el.dataset.char,
        order => {
          PS.cfg.pet.char_order = order;
          saveNow();
        }
      );
      scope.querySelectorAll('[data-char]').forEach(el => {
        el.addEventListener('click', () => {
          if (isCharDragging()) return;
          const id = el.dataset.char;
          if (PS.cfg.pet.character === id) return;
          // 先把当前角色未落盘的大小/配置防抖保存冲刷出去，避免切换角色时丢掉刚调好的大小
          if (PS.saveTimer) saveNow();
          PS.cfg.pet.character = id;
          syncActiveChar();
          saveNow();
          render();
        });
      });

      const switchToImported = async entry => {
        if (!entry || !entry.id) return;
        await PS.registry.refresh();
        PS.cfg.pet.character = entry.id;
        syncActiveChar();
        saveNow();
        await render();
        if (entry.notice) {
          toast(`已导入「${PS.activeChar.name}」· ${entry.notice}`, 4200);
        } else {
          toast(`已导入角色「${PS.activeChar.name}」`);
        }
      };

      const impDir = scope.querySelector('#btn-imp-dir');
      if (impDir) impDir.addEventListener('click', async () => {
        if (bridge.isAndroid && bridge.isAndroid()) {
          toast('安卓端仅支持导入 ZIP 角色包', 2800);
          return;
        }
        try {
          const entry = await bridge.importCharacterFolder();
          if (entry) await switchToImported(entry);
        } catch (err) { toast('导入失败：' + err); }
      });

      const impZip = scope.querySelector('#btn-imp-zip');
      if (impZip) impZip.addEventListener('click', async () => {
        try {
          const entry = await bridge.importCharacterZip();
          if (entry) await switchToImported(entry);
        } catch (err) { toast('导入失败：' + (err && err.message ? err.message : err), 3200); }
      });

      const impUrl = scope.querySelector('#btn-imp-url');
      if (impUrl) impUrl.addEventListener('click', async () => {
        if (bridge.isAndroid && bridge.isAndroid()) {
          toast('安卓端仅支持导入 ZIP 角色包', 2800);
          return;
        }
        if (impUrl.disabled) return;
        const rawUrl = await askText({
          title: '从在线 URL 导入角色',
          label: '支持在线 character.json 或 .zip / .deskboy 角色包（推荐 https://）',
          placeholder: 'https://example.com/character.json 或 .zip',
          value: ''
        });
        if (rawUrl === null) return;
        let info;
        try {
          info = inspectRemoteCharacterUrl(rawUrl);
        } catch (err) {
          toast(err.message, 3200);
          return;
        }
        if (info.warnings.length) {
          toast(`注意：${info.warnings.join('、')}，正在继续导入`, 2400);
        }
        impUrl.disabled = true;
        try {
          const pkg = await fetchRemoteCharacterPackage(info.url, {
            onProgress: msg => toast(msg, 1800)
          });
          await PS.registry.refresh();
          const existingIds = new Set(PS.registry.list().map(c => c.id));
          const entry = await installRemoteCharacterPackage(pkg, {
            bridge,
            existingIds,
            onProgress: msg => toast(msg, 1800)
          });
          await switchToImported(entry);
        } catch (err) {
          toast('URL 导入失败：' + (err && err.message ? err.message : err), 4200);
        } finally {
          impUrl.disabled = false;
        }
      });

      const expZip = scope.querySelector('#btn-exp-zip');
      if (expZip) expZip.addEventListener('click', async () => {
        try {
          toast('正在打包导出…', 1500);
          const res = await bridge.exportCharacterZip(PS.activeChar.id);
          if (res && res.fileName) toast(`已导出：${res.fileName}`, 2600);
        } catch (err) { toast('导出失败：' + (err && err.message ? err.message : err), 3200); }
      });

      const resetBuiltinBtn = scope.querySelector('#btn-reset-builtin');
      if (resetBuiltinBtn) resetBuiltinBtn.addEventListener('click', () => {
        openModalDialog({
          title: '恢复原装默认',
          bodyHtml: '<p style="margin:0;font-size:13px">确定恢复内置「大壮」的全部默认动作与配置吗？已删除的内置动作将重新恢复。</p>',
          footHtml: '<button type="button" class="btn ghost" id="rb-cancel" autofocus>取消</button><button type="button" class="btn danger" id="rb-ok">确认恢复</button>',
          onMount(dlg) {
            dlg.querySelector('#rb-cancel').addEventListener('click', () => dlg.close('cancel'));
            dlg.querySelector('#rb-ok').addEventListener('click', async () => {
              try {
                await bridge.resetBuiltinCharacter();
                dlg.close('ok');
                await reload();
                await render();
                toast('已恢复原装默认');
              } catch (err) { toast('恢复失败：' + err); }
            });
          }
        });
      });

      const newCharBtn = scope.querySelector('#btn-new-char');
      if (newCharBtn) newCharBtn.addEventListener('click', () => {
        openModalDialog({
          title: '新建自定义角色',
          bodyHtml: `
            <div class="form-field">
              <label for="new-char-name">角色名称</label>
              <input class="input left" id="new-char-name" placeholder="例如：橘猫摩摩" autofocus>
            </div>
            <label style="display:flex;align-items:center;gap:6px;font-size:12px;margin-top:2px;cursor:pointer">
              <input type="checkbox" id="nc-open-cal" checked>
              <span>创建后立即打开角色助手（自由缩放 / 锚点 / 智能抠图）</span>
            </label>
            <div class="hint">点击「选择图片并创建」后，请选择至少一张待机图片（支持 PNG / GIF / WebP / JPG，可多选）。</div>`,
          footHtml: `
            <button type="button" class="btn ghost" id="nc-cancel">取消</button>
            <button type="button" class="btn primary" id="nc-ok">选择图片并创建</button>`,
          onMount(dlg) {
            dlg.querySelector('#nc-cancel').addEventListener('click', () => dlg.close('cancel'));
            dlg.querySelector('#nc-ok').addEventListener('click', async () => {
              const name = dlg.querySelector('#new-char-name').value.trim();
              const openCal = dlg.querySelector('#nc-open-cal').checked;
              if (!name) return toast('请输入角色名称');
              try {
                const entry = await bridge.createCharacter(name);
                if (entry) {
                  dlg.close('ok');
                  await switchToImported(entry);
                  if (openCal) bridge.openCalibrator(entry.id);
                }
              } catch (err) { toast('创建失败：' + err); }
            });
          }
        });
      });

      const calBtn = scope.querySelector('#btn-cal');
      if (calBtn) calBtn.addEventListener('click', () => bridge.openCalibrator(PS.activeChar.id));

      const dirBtn = scope.querySelector('#btn-char-dir');
      if (dirBtn) dirBtn.addEventListener('click', () => {
        bridge.openCharactersDir().catch(err => toast('打开失败：' + err));
      });

      const renameBtn = scope.querySelector('#btn-rename-char');
      if (renameBtn) renameBtn.addEventListener('click', () => {
        openModalDialog({
          title: '重命名角色',
          bodyHtml: `
            <div class="form-field">
              <label for="rc-name">新的角色名称（ID：${esc(PS.activeChar.id)}）</label>
              <input class="input left" id="rc-name" value="${esc(PS.activeChar.name)}" placeholder="请输入新的角色名称" autofocus>
            </div>
            <div class="hint">重命名不会丢失该角色的动作配置、统计与桌面位置记忆，且不能与内置「大壮」或已有角色重名。</div>`,
          footHtml: `
            <button type="button" class="btn ghost" id="rc-cancel">取消</button>
            <button type="button" class="btn primary" id="rc-ok">保存名称</button>`,
          onMount(dlg) {
            const inp = dlg.querySelector('#rc-name');
            inp.select();
            const submit = async () => {
              const nextName = inp.value.trim();
              if (!nextName) return toast('请输入角色名称');
              if (nextName === PS.activeChar.name) { dlg.close('cancel'); return; }
              try {
                await bridge.renameCharacter(PS.activeChar.id, nextName);
                dlg.close('ok');
                await reload();
                await render();
                toast(`已重命名为「${nextName}」`);
              } catch (err) {
                toast('重命名失败：' + err, 3200);
              }
            };
            dlg.querySelector('#rc-cancel').addEventListener('click', () => dlg.close('cancel'));
            dlg.querySelector('#rc-ok').addEventListener('click', submit);
            inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
          }
        });
      });

      const delBtn = scope.querySelector('#btn-del-char');
      if (delBtn) delBtn.addEventListener('click', () => {
        openModalDialog({
          title: '删除角色',
          bodyHtml: `<p style="margin:0;font-size:13px">确定删除自定义角色「<b>${esc(PS.activeChar.name)}</b>」吗？该角色目录与素材将被永久移除。</p>`,
          footHtml: `
            <button type="button" class="btn ghost" id="dc-cancel" autofocus>取消</button>
            <button type="button" class="btn danger" id="dc-ok">确认删除</button>`,
          onMount(dlg) {
            dlg.querySelector('#dc-cancel').addEventListener('click', () => dlg.close('cancel'));
            dlg.querySelector('#dc-ok').addEventListener('click', async () => {
              try {
                const delId = PS.activeChar.id;
                await bridge.deleteCharacter(delId);
                delete PS.cfg.chars[delId];
                if (Array.isArray(PS.cfg.pet.char_order)) {
                  PS.cfg.pet.char_order = PS.cfg.pet.char_order.filter(cid => cid !== delId);
                }
                PS.cfg.pet.character = 'dazhuang';
                dlg.close('ok');
                await PS.registry.refresh();
                syncActiveChar();
                saveNow({ deleteCharId: delId });
                await render();
                toast('已删除角色');
              } catch (err) { toast('删除失败：' + err); }
            });
          }
        });
      });

      const isSkinDragging = bindGridReorder(
        scope.querySelector('.skin-cards'),
        '.skin-card[data-skin]',
        el => el.dataset.skin,
        order => {
          PS.charState = setActiveCharState(PS.cfg, PS.activeChar, { variant_order: order });
          saveNow();
        }
      );
      scope.querySelectorAll('[data-skin]').forEach(el => {
        el.addEventListener('click', () => {
          if (isSkinDragging()) return;
          const v = el.dataset.skin;
          if (PS.charState.variant === v) return;
          PS.charState = setActiveCharState(PS.cfg, PS.activeChar, { variant: v });
          PS.cfg.pet.skin = v;
          saveNow();
          render();
        });
      });
      bindScaleRow(scope, 'look-scale');
    }
  };
}

