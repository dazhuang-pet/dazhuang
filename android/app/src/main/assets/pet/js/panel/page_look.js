// 设置面板：外观、角色与皮肤变体
import { bridge } from '../bridge.js';
import { getActiveCharState, setActiveCharState } from '../config.js';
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
      return `
      <div class="section">
        <div class="section-title">角色${chars.length > 1 ? '<span class="drag-hint">（可拖动调整顺序）</span>' : ''}</div>
        <div class="char-cards">
          ${chars.map(c => {
            const cState = getActiveCharState(PS.cfg, c);
            const avList = resolveAvatarUrls(c, cState.variant);
            const av = avList[0] || '';
            return `
            <div class="char-card ${c.id === PS.activeChar.id ? 'active' : ''}" data-char="${esc(c.id)}" tabindex="0" role="button" aria-pressed="${c.id === PS.activeChar.id}" aria-label="选择角色 ${esc(c.name)}">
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
          <button class="btn ghost" id="btn-char-dir">打开目录</button>
          ${!PS.activeChar.builtin ? '<button class="btn" id="btn-rename-char">重命名角色</button><button class="btn danger" id="btn-del-char">删除当前角色</button>' : ''}
          ${PS.activeChar.builtin && PS.activeChar.hasOverride ? '<button class="btn ghost" id="btn-reset-builtin">恢复原装默认</button>' : ''}
        </div>
        <div class="hint">支持标准角色包（含 character.json）或纯 PNG / GIF / WebP 图片文件夹自动识别导入，重名将自动避让。</div>` : (bridge.isAndroid() ? `
        <div class="btn-row" style="margin-top:10px">
          <button class="btn primary" id="btn-imp-zip">导入角色 / 皮肤包 (ZIP)</button>
          <button class="btn primary" id="btn-imp-url">导入 URL</button>
          <button class="btn" id="btn-exp-zip">导出当前角色 (ZIP)</button>
          ${!PS.activeChar.builtin ? '<button class="btn" id="btn-rename-char">重命名角色</button><button class="btn danger" id="btn-del-char">删除当前角色</button>' : ''}
          ${PS.activeChar.builtin && PS.activeChar.hasOverride ? '<button class="btn ghost" id="btn-reset-builtin">恢复原装默认</button>' : ''}
        </div>
        <div class="hint">支持导入电脑端导出的 <code>.zip</code> / <code>.deskboy</code> 角色与皮肤包，或粘贴在线 <code>character.json</code> / ZIP 的 URL 导入（推荐 https://，http 或内网地址会先提醒）；也可导出当前角色包分享或备份。</div>` : '')}
        ${PS.registry.errors.length ? `<div class="hint" style="color:#b02a2a">部分角色加载失败：${PS.registry.errors.map(e => `${esc(e.id)}(${esc(e.error)})`).join('；')}</div>` : ''}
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
            <div class="skin-card ${PS.charState.variant === v.id ? 'active' : ''}" data-skin="${esc(v.id)}" tabindex="0" role="button" aria-pressed="${PS.charState.variant === v.id}" aria-label="选择皮肤 ${esc(v.name)}">
              <img src="${esc(thumb)}" data-fallbacks="${esc(JSON.stringify(thumbList))}" alt="">
              ${esc(v.name)}
            </div>`;
          }).join('')}
        </div>
      </div>` : ''}
      `;
    },
    bind(scope) {
      // F1 卡片键盘可达：Enter/Space 等同点击（拖拽排序仍走指针）
      scope.querySelectorAll('.char-card[data-char], .skin-card[data-skin]').forEach(el => {
        el.addEventListener('keydown', e => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            el.click();
          }
        });
      });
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
          // 点已选中的角色也重新下发切换：面板选中与运行时不一致时靠再点一次自愈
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
        await saveNow(); // 等桌宠应用并落盘再渲染选中态，防面板先切、运行时还停在旧皮肤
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
          toast('安卓端不支持导入文件夹，请用 ZIP 或 URL 导入', 2800);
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
            <div class="hint">点击「选择图片并创建」后，请选择至少一张待机图片（支持 PNG / GIF / WebP / JPG，可多选）。</div>`,
          footHtml: `
            <button type="button" class="btn ghost" id="nc-cancel">取消</button>
            <button type="button" class="btn primary" id="nc-ok">选择图片并创建</button>`,
          onMount(dlg) {
            dlg.querySelector('#nc-cancel').addEventListener('click', () => dlg.close('cancel'));
            dlg.querySelector('#nc-ok').addEventListener('click', async () => {
              const name = dlg.querySelector('#new-char-name').value.trim();
              if (!name) return toast('请输入角色名称');
              try {
                const entry = await bridge.createCharacter(name);
                if (entry) {
                  dlg.close('ok');
                  await switchToImported(entry);
                }
              } catch (err) { toast('创建失败：' + err); }
            });
          }
        });
      });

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

      // 删除角色（桌面/移动共用）：选中自定义/导入角色后才出现「删除当前角色」按钮
      // （卡片上不放 ✕，内置角色不出现）；二次确认写清不可恢复；正在使用的先切回大壮再删；
      // bridge 删除成功后才清配置，失败只提示不留半删状态；多只大壮靠
      // characters-changed 广播同步切回大壮（pet/main 已处理 deleted）
      const confirmDeleteChar = (delId, delName) => {
        if (!delId || delId === 'dazhuang') return;
        const inUse = PS.cfg.pet.character === delId;
        openModalDialog({
          title: '删除角色',
          bodyHtml: `<p style="margin:0;font-size:13px">确定删除角色「<b>${esc(delName)}</b>」吗？该角色的目录、素材与配置将被永久移除，<b>不可恢复</b>。${inUse ? '该角色正在使用，将先切回「大壮」再删除。' : ''}</p>`,
          footHtml: `
            <button type="button" class="btn ghost" id="dc-cancel" autofocus>取消</button>
            <button type="button" class="btn danger" id="dc-ok">确认删除</button>`,
          onMount(dlg) {
            dlg.querySelector('#dc-cancel').addEventListener('click', () => dlg.close('cancel'));
            dlg.querySelector('#dc-ok').addEventListener('click', async () => {
              try {
                if (inUse) {
                  PS.cfg.pet.character = 'dazhuang';
                  syncActiveChar();
                  await saveNow();
                }
                await bridge.deleteCharacter(delId);
                if (PS.cfg.chars) delete PS.cfg.chars[delId];
                if (Array.isArray(PS.cfg.pet.char_order)) {
                  PS.cfg.pet.char_order = PS.cfg.pet.char_order.filter(cid => cid !== delId);
                }
                dlg.close('ok');
                await PS.registry.refresh();
                syncActiveChar();
                await saveNow({ deleteCharId: delId });
                await render();
                toast(`已删除角色「${delName}」`);
              } catch (err) {
                toast('删除失败：' + (err && err.message ? err.message : err), 3600);
              }
            });
          }
        });
      };
      const delBtn = scope.querySelector('#btn-del-char');
      if (delBtn) delBtn.addEventListener('click', () => confirmDeleteChar(PS.activeChar.id, PS.activeChar.name));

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
          // 点已选中的皮肤也重新下发，同角色卡片的自愈路径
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

