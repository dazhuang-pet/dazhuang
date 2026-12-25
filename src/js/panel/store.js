// 设置面板共享状态与核心服务（PC 独立窗口与 Android 嵌入式面板共用）
import { bridge } from '../bridge.js';
import {
  loadConfig, serializeConfig, getActiveCharState, setActiveCharState,
  todayStr,
  SIZE_MIN, SIZE_MAX, DEFAULT_SIZE, SIZE_PX_PER_UNIT, resolveCharEffectiveMetrics, sizeToScale
} from '../config.js';
import {
  BUILTIN_DAZHUANG, BINDING_SLOTS, CharacterRegistry
} from '../character.js';
import { esc, openModalDialog as _openModal, askText as _askText } from '../shared/modal.js';
import { snapshotPanelState, diffPanelPatch, applyReminderOps, mergeBaselineWithPatch } from '../shared/save_merge.js';

export { esc };

// 导航菜单（导入皮肤在「外观」页，氛围/多只在「互动」页）
export const PAGES = [
  ['look', '外观'], ['actions', '动作'], ['interact', '互动'],
  ['ring', '圆环'], ['remind', '提醒'], ['setup', '设置']
];
// 移动端不显示圆环页（kaiwen 2026-12-21：长按冲突且没必要配置）
export const visiblePages = () => PAGES.filter(([k]) => k !== 'ring' || !bridge.isAndroid());
export const HOVER_PREVIEW_DELAY = 600;

export const PS = {
  scrollByPage: Object.create(null),
  lastRenderedPage: '',
  cfg: null,
  registry: new CharacterRegistry(),
  activeChar: BUILTIN_DAZHUANG,
  charState: null,
  rootEl: null,
  page: 'look',
  embedded: false,
  updateInfo: null,
  updateState: '',
  updateProgressPct: 0,
  updateProgressVisible: false,
  updateBusy: false,
  installStartedFor: '',
  remindPrefill: '',
  saveTimer: 0,
  savePending: false,
  saveChain: Promise.resolve(),
  toastTimer: 0,
  captureHotkey: false,
  hotkeyHandler: null,
  appliedWaiters: new Map(),
  saveReqSeq: 0,
  saveBaseline: null,
  panelInitialized: false,
  endHoverPreview: null,
};

export const PAGE_RENDERERS = {};
export function registerPageRenderers(renderers) {
  Object.assign(PAGE_RENDERERS, renderers);
}
let _openHelpModal = null;
export function registerHelpOpener(fn) { _openHelpModal = fn; }

export function openModalDialog(opts) {
  return _openModal({
    ...opts,
    onBeforeOpen: () => { if (PS.endHoverPreview) PS.endHoverPreview(); },
  });
}

export function askText(opts) {
  return _askText({
    ...opts,
    onBeforeOpen: () => { if (PS.endHoverPreview) PS.endHoverPreview(); },
  });
}

export function setUpdateStatus(text) {
  PS.updateState = text;
  const el = document.getElementById('up-status'); // 切页/关面板后元素可能不存在，空守卫（S8）
  if (el) el.textContent = text;
}
export function setUpdateBusy(busy) {
  PS.updateBusy = busy;
  for (const id of ['up-check', 'up-dl']) {
    const btn = document.getElementById(id);
    if (btn) btn.disabled = busy;
  }
}
export async function handleDownloadDone(path) {
  if (!path || PS.installStartedFor === path) return;
  PS.installStartedFor = path;
  PS.updateProgressPct = 100;
  const bar = document.getElementById('up-bar');
  if (bar) bar.style.width = '100%';
  setUpdateStatus('下载完成，正在启动安装…');
  try {
    await bridge.installUpdate(path);
  } catch (e) {
    // 启动安装器失败必须让用户看见（此前吞掉错误，表现为点了升级没反应）
    PS.installStartedFor = ''; // 允许重试
    setUpdateStatus('启动安装失败：' + (e && e.message ? e.message : e) + '，请重试或手动运行安装包');
  } finally {
    setUpdateBusy(false);
  }
}

export function cancelHotkeyCapture() {
  if (PS.hotkeyHandler) {
    document.removeEventListener('keydown', PS.hotkeyHandler, true);
    PS.hotkeyHandler = null;
  }
  PS.captureHotkey = false;
  document.querySelectorAll('#hotkey-cap, #shotkey-cap').forEach(btn => {
    btn.textContent = '修改';
  });
}

export const availKeys = () => PS.activeChar.actions.map(a => a.id);

export function syncActiveChar() {
  PS.activeChar = PS.registry.get((PS.cfg && PS.cfg.pet && PS.cfg.pet.character) || 'dazhuang');
  if (PS.cfg) {
    PS.cfg.pet.character = PS.activeChar.id;
    PS.charState = getActiveCharState(PS.cfg, PS.activeChar);
    PS.cfg.pet.size = PS.charState.size;
    PS.cfg.pet.scale = PS.charState.scale;
    PS.cfg.pet.hip = PS.charState.hip;
    PS.cfg.pet.skin = PS.charState.variant;
    PS.cfg.pet.sock_black = PS.charState.sock_black;
    PS.cfg.pet.loop = PS.charState.loop.slice();
    PS.cfg.pet.action_order = PS.charState.action_order.slice();
    PS.cfg.pet.action = PS.charState.action;
  }
}

export function actionBindingsMap(spec) {
  const map = new Map();
  for (const slot of BINDING_SLOTS) {
    const aid = spec && spec.bindings && spec.bindings[slot.key];
    if (!aid) continue;
    if (!map.has(aid)) map.set(aid, []);
    map.get(aid).push(slot);
  }
  return map;
}


export function fmtDue(due) {  const d = new Date(due * 1000);
  const p = n => String(n).padStart(2, '0');
  const today = todayStr();
  const day = todayStr(d);
  const hm = `${p(d.getHours())}:${p(d.getMinutes())}`;
  if (day === today) return `今天 ${hm}`;
  return `${day.slice(5)} ${hm}`;
}

export function defaultTimeValue(offsetMin = 10) {
  const d = new Date(Date.now() + offsetMin * 60000);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}


export async function syncAutostartFromSystem() {
  if (!bridge.isDesktop() || !PS.cfg || !PS.cfg.pet) return;
  const actual = await bridge.getAutostart().catch(() => null);
  if (actual !== null && actual !== undefined) PS.cfg.pet.autostart = actual ? 1 : 0;
}
// 捕获保存基线：此后 save() 只下发相对基线改动的字段，
// 面板打开期间桌宠侧的改动不会被旧快照覆盖
export function captureSaveBaseline() {
  if (PS.cfg) PS.saveBaseline = snapshotPanelState(PS.cfg, PS.charState);
}

let reloadChain = Promise.resolve();
export function reload() {
  // 串行：panel-open 与 characters-changed 并发 reload 时，registry.refresh
  // 会先重置 map，另一路 syncActiveChar 的 get(自定义角色) 会回退大壮刷掉勾选
  const run = async () => {
    try {
      if (PS.saveTimer) saveNow(); // 防抖待保存的编辑先冲刷，防 reload 回读刷掉未落盘勾选
      // 等保存链稳定再回读：导入时 characters-changed 先于 switchToImported 到达，
      // reload 若在新保存入队前捕获旧链、又在桌宠落盘前读 ini，会把面板刚切换的
      // 角色覆盖回旧角色（面板/运行时/配置三方不一致）。链在回读期间变化就重读。
      let text = '';
      for (let attempt = 0; attempt < 4; attempt++) {
        let chain;
        do { chain = PS.saveChain; await chain; } while (chain !== PS.saveChain);
        await PS.registry.refresh();
        text = await bridge.loadConfig();
        if (PS.saveChain === chain) break;
      }
      PS.cfg = loadConfig(text, []);
      syncActiveChar();
      await syncAutostartFromSystem();
      captureSaveBaseline();
    } catch (e) { /* 忽略读取失败 */ }
  };
  reloadChain = reloadChain.then(run, run);
  return reloadChain;
}

export function bindImgFallbacks(scope) {
  if (!scope) return;
  scope.querySelectorAll('img[data-fallbacks]').forEach(img => {
    let urls = [];
    try { urls = JSON.parse(img.getAttribute('data-fallbacks') || '[]'); } catch (_) {}
    let idx = 0;
    img.addEventListener('error', () => {
      idx += 1;
      if (idx < urls.length && urls[idx]) {
        img.src = urls[idx];
      } else {
        img.style.visibility = 'hidden';
      }
    });
    if (!img.getAttribute('src') && urls[0]) {
      img.src = urls[0];
    }
  });
}

export function toast(msg, ms = 1800) {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.className = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(PS.toastTimer);
  PS.toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

let pendingSaveOpts = { reminders: false, ring: false, deleteCharId: '' };
export function mergeSaveOpts(opts = {}) {
  if (opts && opts.reminders) pendingSaveOpts.reminders = true;
  if (opts && opts.ring) pendingSaveOpts.ring = true;
  if (opts && opts.deleteCharId) pendingSaveOpts.deleteCharId = opts.deleteCharId;
}

export function scheduleSave(opts = {}) {
  mergeSaveOpts(opts);
  PS.savePending = true;
  clearTimeout(PS.saveTimer);
  PS.saveTimer = setTimeout(() => save(), 350);
}

// 换肤/换袜子这类“原版点了就立刻变”的操作跳过防抖，立即下发
export function saveNow(opts = {}) {
  mergeSaveOpts(opts);
  PS.savePending = true;
  clearTimeout(PS.saveTimer);
  return save();
}

export function waitApplied(reqId, timeout = 2500) {
  return new Promise(resolve => {
    PS.appliedWaiters.set(reqId, resolve);
    setTimeout(() => {
      if (PS.appliedWaiters.delete(reqId)) resolve(false); // 超时=未确认，不再当保存完成
    }, timeout);
  });
}

// 热键名规范化（M21）：Space/Dead/Numpad/Meta/标点统一成 global-hotkey 可注册名
export function normalizeHotkey(e) {
  const mods = [];
  if (e.ctrlKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  if (e.metaKey) mods.push('Super');
  const k = e.key;
  if (['Control', 'Alt', 'Shift', 'Meta', 'OS'].includes(k)) return { mods, name: '' };
  let name = '';
  if (k === ' ' || k === 'Spacebar') name = 'Space';
  else if (/^Numpad\d$/.test(e.code || '')) name = e.code;
  else if (e.code === 'NumpadAdd') name = 'NumpadAdd';
  else if (e.code === 'NumpadSubtract') name = 'NumpadSubtract';
  else if (e.code === 'NumpadMultiply') name = 'NumpadMultiply';
  else if (e.code === 'NumpadDivide') name = 'NumpadDivide';
  else if (e.code === 'NumpadDecimal') name = 'NumpadDecimal';
  else if (k === 'Dead' || k === 'Process' || k === 'Unidentified') {
    // 死键/输入法组合键：用物理键位 code 还原
    const m = /^Key([A-Z])$/.exec(e.code || '') || /^Digit(\d)$/.exec(e.code || '');
    name = m ? m[1] : '';
  } else if (k.length === 1) {
    const punct = { '+': 'Plus', '-': 'Minus', '=': 'Equal', ',': 'Comma', '.': 'Period',
      '/': 'Slash', '\\': 'Backslash', ';': 'Semicolon', "'": 'Quote',
      '[': 'BracketLeft', ']': 'BracketRight', '`': 'Backquote' };
    name = punct[k] || k.toUpperCase();
  } else name = k;
  return { mods, name };
}

export function save(opts = {}) {
  clearTimeout(PS.saveTimer);
  mergeSaveOpts(opts);
  const includeReminders = pendingSaveOpts.reminders;
  const includeRing = pendingSaveOpts.ring;
  const deleteCharId = pendingSaveOpts.deleteCharId;
  pendingSaveOpts = { reminders: false, ring: false, deleteCharId: '' };

  // 字段级 patch：只下发相对打开面板时基线真正改动的字段（深拷贝快照），
  // 面板打开期间桌宠侧改动（滚轮大小、提醒滚动等）不被旧快照覆盖；
  // 排队期间后续勾选不污染本次 patch，由下一次 save 的 diff 带出
  const patch = diffPanelPatch(PS.saveBaseline, PS.cfg, PS.charState, {
    reminders: includeReminders, ring: includeRing,
  });
  const charSpecSnap = PS.activeChar;
  PS.savePending = true;
  const reqId = 'save' + (++PS.saveReqSeq) + '-' + Date.now();
  const run = async () => {
    try {
      if (bridge.isAndroid()) {
        // 安卓设置页与悬浮窗分属独立 WebView，直接读取并原子合并写入 pet.ini，
        // 避免单向通道导致 2.5s 等待超时误报“保存失败”，也防止服务未运行时丢配置或旧 reminders 覆盖
        const freshText = await bridge.loadConfig();
        const fresh = loadConfig(freshText, []);
        const charChanged = !!patch.pet.character
          && patch.pet.character !== (fresh.pet.character || 'dazhuang');
        for (const k of Object.keys(patch.pet)) {
          if (charChanged && ['size', 'scale', 'hip', 'loop', 'action_order', 'variant_order', 'skin', 'sock_black', 'action', 'action_dur', 'action_dwell', 'action_weight'].includes(k)) {
            continue;
          }
          if (k in fresh.pet) fresh.pet[k] = Array.isArray(patch.pet[k]) ? patch.pet[k].slice() : patch.pet[k];
        }
        if (deleteCharId && fresh.chars) delete fresh.chars[deleteCharId];
        if (!charChanged && charSpecSnap) {
          // 只把本次真正改动的角色字段写入该角色状态，悬浮窗侧并发改动保留
          const charPatch = {};
          for (const k of ['size', 'scale', 'hip', 'loop', 'action_order', 'variant_order',
            'sock_black', 'action_dur', 'action_dwell', 'action_weight']) {
            if (k in patch.pet) charPatch[k] = patch.pet[k];
          }
          if ('skin' in patch.pet) charPatch.variant = patch.pet.skin;
          if (Object.keys(charPatch).length) setActiveCharState(fresh, charSpecSnap, charPatch);
        }
        if (includeReminders) {
          fresh.reminders = applyReminderOps(fresh.reminders, patch.reminderOps);
          fresh.nextRemindId = Math.max(fresh.nextRemindId || 0, patch.nextRemindId || 0);
        }
        if (includeRing) {
          fresh.ring = patch.ring.map(it => ({ ...it }));
        }
        const saved = await bridge.saveConfig(serializeConfig(fresh));
        if (saved === false) {
          throw new Error('写入本地配置失败');
        }
        PS.cfg = fresh;
        syncActiveChar();
        captureSaveBaseline();
        await bridge.emit('panel-cmd', { cmd: 'reload', reqId }).catch(() => {});
        return;
      }
      // 换角色/皮肤要等桌宠解码整包素材，2.5s 确认窗不够会误报未确认且基线不更新
      const wait = waitApplied(reqId, patch.pet.character ? 15000 : 2500);
      await bridge.emit('panel-cmd', { cmd: 'apply', patch, reqId });
      const ok = await wait;
      if (ok) {
        PS.saveBaseline = mergeBaselineWithPatch(PS.saveBaseline, patch, PS.cfg, PS.charState);
      } else {
        toast('保存未确认：桌宠窗口无响应，设置可能未生效');
      }
    } catch (e) {
      toast('保存失败：' + e);
    }
  };
  // 串行执行：连续勾选时后一次 apply 必须等前一次落盘，防旧 patch 后到覆盖新勾选
  PS.saveChain = PS.saveChain.then(run, run);
  const mine = PS.saveChain;
  mine.then(() => { if (PS.saveChain === mine) PS.savePending = false; });
  return mine;
}

export function switchPage(p) {
  if (PS.endHoverPreview) PS.endHoverPreview();
  cancelHotkeyCapture();
  if (p === 'home') p = 'look'; // 首页已取消，旧入口统一落到外观
  if (p === 'calibrator') {
    PS.page = bridge.isAndroid() ? 'look' : 'calibrator';
    render();
    return;
  }
  if (p === 'ring') {
    PS.page = bridge.isAndroid() ? 'setup' : 'ring';
  } else if (p === 'help') {
    PS.page = 'setup';
    render();
    if (_openHelpModal) _openHelpModal();
    return;
  } else {
    PS.page = p;
  }
  render();
}

export async function render() {
  if (!PS.cfg) return;
  // 离开互动页（或重绘）时停掉统计轮询，避免后台一直回读配置
  if (PS.statSyncTimer) { clearInterval(PS.statSyncTimer); PS.statSyncTimer = null; }
  if (PS.statSyncOff) { PS.statSyncOff(); PS.statSyncOff = null; }
  if (PS.endHoverPreview) PS.endHoverPreview();
  PS.endHoverPreview = null;
  // 保留当前滚动位置，取消所有设置项点击重绘后自动返回顶端的行为
  const prevContent = PS.rootEl && PS.rootEl.querySelector('#content');
  const prevTop = prevContent ? prevContent.scrollTop : 0;
  const prevLeft = prevContent ? prevContent.scrollLeft : 0;
  const prevActList = prevContent && prevContent.querySelector('.act-list');
  const prevActTop = prevActList ? prevActList.scrollTop : 0;
  const samePage = PS.lastRenderedPage === PS.page;
  if (PS.lastRenderedPage) {
    PS.scrollByPage[PS.lastRenderedPage] = prevTop;
  }
  const targetTop = samePage ? prevTop : (Number.isFinite(PS.scrollByPage[PS.page]) ? PS.scrollByPage[PS.page] : 0);
  const targetLeft = samePage ? prevLeft : 0;
  syncActiveChar();
  // 电脑端设置页标题与角色名字一致（托盘/app 名不变）；换角色/改名后 render 同步
  if (bridge.isDesktop()) {
    const title = PS.activeChar.name || '大壮';
    if (document.title !== title) document.title = title;
    if (PS._panelTitle !== title) {
      PS._panelTitle = title;
      bridge.setPanelTitle(title).catch(() => {});
    }
  }
  const v = bridge.version();
  const verText = `全平台版 v${esc(v)}`;
  PS.rootEl.innerHTML = `
    <div class="card">
      <div class="header">
        <div class="header-text">
          <div class="title">${esc(PS.activeChar.name)}</div>
          <div class="sub">${PS.embedded ? '安卓悬浮桌宠' : verText}</div>
        </div>
        <div class="spacer"></div>
        <div class="header-actions">
          <button class="hbtn" id="btn-hide" title="隐藏桌宠">隐藏</button>
          <button class="hbtn" id="btn-recall" title="把大壮叫回来">召回</button>
          <button class="hbtn quit quit-red" id="btn-quit" title="退出程序">退出</button>
        </div>
        ${PS.embedded ? '<button class="icon-btn" id="btn-close" title="关闭" aria-label="关闭面板">✕</button>' : ''}
      </div>
      <div class="nav" role="navigation" aria-label="设置页面">${visiblePages().map(([k, n]) =>
        `<button class="${k === PS.page ? 'active' : ''}" data-page="${k}"${k === PS.page ? ' aria-current="page"' : ''}>${n}</button>`).join('')}</div>
      <div class="content" id="content"></div>
      <div class="scroll-thumb" id="scroll-thumb"></div>
      <div class="footer"><span class="chip">${PS.embedded ? 'Android' : (window.__TAURI__ ? 'Desktop' : 'Preview')}</span><span>${verText}</span></div>
    </div>`;

  PS.rootEl.querySelectorAll('.nav button').forEach(btn => {
    btn.addEventListener('click', () => switchPage(btn.dataset.page));
  });
  // 标题区快捷操作：各标签页始终显示
  PS.rootEl.querySelector('#btn-hide').addEventListener('click', async () => {
    await bridge.emit('panel-cmd', { cmd: 'set-hidden', hidden: true });
    toast(PS.embedded ? '已隐藏，可在 APP 首页重新显示' : `已隐藏，按快捷键 ${PS.cfg.pet.hide_key || 'Ctrl+Alt+H'} 唤回`);
  });
  PS.rootEl.querySelector('#btn-recall').addEventListener('click', async () => {
    await bridge.emit('panel-cmd', { cmd: 'recall' });
    toast('已经把人叫回屏幕右下角');
  });
  PS.rootEl.querySelector('#btn-quit').addEventListener('click', () => {
    // 退出紧挨窗口关闭按钮下方，防误触加确认
    openModalDialog({
      title: '退出程序',
      bodyHtml: '<p style="margin:0;font-size:13px">确定退出大壮吗？桌宠将从桌面消失，下次启动程序可重新唤回。</p>',
      footHtml: '<button type="button" class="btn ghost" id="quit-cancel" autofocus>取消</button><button type="button" class="btn danger" id="quit-ok">确认退出</button>',
      onMount(dlg) {
        dlg.querySelector('#quit-cancel').addEventListener('click', () => dlg.close('cancel'));
        dlg.querySelector('#quit-ok').addEventListener('click', async () => {
          dlg.close('ok');
          await save();
          await bridge.emit('panel-cmd', { cmd: 'quit' });
        });
      }
    });
  });
  const closeBtn = PS.rootEl.querySelector('#btn-close');
  if (closeBtn) closeBtn.addEventListener('click', () => {
    // 安卓悬浮窗是整屏窗口，必须走原生关闭，否则窗口不会还原成桌宠尺寸，
    // 整块屏幕都会卡住（不能滑动、不能切换应用）
    bridge.closePanel();
  });

  const content = PS.rootEl.querySelector('#content');
  const build = PAGE_RENDERERS[PS.page] || PAGE_RENDERERS.look;
  const view = build();
  content.innerHTML = view.html();
  view.bind(content);
  bindImgFallbacks(PS.rootEl);
  const restoreScroll = () => {
    if (content) {
      content.scrollTop = targetTop;
      content.scrollLeft = targetLeft;
    }
    if (samePage && prevActTop > 0) {
      const nextActList = content && content.querySelector('.act-list');
      if (nextActList) nextActList.scrollTop = prevActTop;
    }
  };
  restoreScroll();
  // 自绘浮层滚动指示：原生滚动条已隐藏（零挤压），thumb 浮在内容右侧不占布局
  const thumb = PS.rootEl.querySelector('#scroll-thumb');
  const updateThumb = () => {
    if (!thumb || !content) return;
    const sh = content.scrollHeight || 0;
    const ch = content.clientHeight || 0;
    if (sh <= ch + 1) { thumb.style.opacity = '0'; return; }
    const thumbH = Math.max(36, Math.round(ch * ch / sh));
    const maxTop = ch - thumbH;
    const ratio = (content.scrollTop || 0) / (sh - ch);
    thumb.style.height = thumbH + 'px';
    thumb.style.top = ((content.offsetTop || 0) + Math.round(ratio * maxTop)) + 'px';
    thumb.style.opacity = '1';
  };
  if (content && content.addEventListener) content.addEventListener('scroll', updateThumb, { passive: true });
  updateThumb();
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => { restoreScroll(); updateThumb(); });
  }
  PS.lastRenderedPage = PS.page;
}

export const switchHtml = (on, tag, disabled = false) =>
  `<button type="button" class="switch ${on ? 'on' : ''}" role="switch" aria-checked="${on ? 'true' : 'false'}" data-tag="${tag}"${disabled ? ' disabled aria-disabled="true"' : ''}></button>`;

export function bindSwitches(scope, onChange, excludeSelector = '') {
  scope.querySelectorAll('.switch').forEach(el => {
    if (excludeSelector && el.closest(excludeSelector)) return;
    if (!el.getAttribute('aria-label')) {
      const row = el.closest('.row');
      const label = row && row.querySelector('.label');
      if (label) el.setAttribute('aria-label', label.textContent.trim());
    }
    el.addEventListener('click', () => {
      const tag = el.dataset.tag;
      const val = !el.classList.contains('on');
      el.classList.toggle('on', val);
      el.setAttribute('aria-checked', val ? 'true' : 'false');
      onChange(tag, val);
    });
  });
}


// ---------------- 大小滑杆（外观页） ----------------
export function scaleRow(id) {
  const p = PS.cfg.pet;
  const curSize = Math.round(Math.max(SIZE_MIN, Math.min(SIZE_MAX, Number.isFinite(Number(p.size)) ? Number(p.size) : DEFAULT_SIZE)));
  return `
    <div class="row"><div class="grow">
      <div class="label">桌宠大小</div>
      <div class="slider-row">
        <input type="range" aria-label="桌宠大小" id="${id}" min="${SIZE_MIN}" max="${SIZE_MAX}" step="1" value="${curSize}">
        <input class="input num-inline" type="number" aria-label="桌宠大小数值" id="${id}-num" min="${SIZE_MIN}" max="${SIZE_MAX}" step="1" value="${curSize}" title="直接输入大小数值（${SIZE_MIN} ~ ${SIZE_MAX}，10 = 1 倍 Win10 任务栏高度 ${10 * SIZE_PX_PER_UNIT}px，默认 ${DEFAULT_SIZE}）">
      </div>
    </div></div>`;
}

// 桌宠侧外部改大小（Ctrl+滚轮）同步面板：更新状态+保存基线+滑杆 DOM，
// 基线同步保证面板后续保存不把旧大小写回桌宠
export function applyExternalSize(size, scale) {
  const sz = Math.round(Math.max(SIZE_MIN, Math.min(SIZE_MAX, Number(size))));
  if (!PS.cfg || !Number.isFinite(sz)) return;
  const sc = Number.isFinite(Number(scale)) ? Number(scale)
    : Math.round(sizeToScale(sz, resolveCharEffectiveMetrics(PS.activeChar)) * 1000) / 1000;
  PS.cfg.pet.size = sz;
  PS.cfg.pet.scale = sc;
  PS.charState = setActiveCharState(PS.cfg, PS.activeChar, { size: sz, scale: sc });
  if (PS.saveBaseline && PS.saveBaseline.pet) {
    PS.saveBaseline.pet.size = sz;
    PS.saveBaseline.pet.scale = sc;
  }
  const range = document.getElementById('look-' + 'scale') // scaleRow('look-scale') 动态生成 id;
  const num = document.getElementById('look-' + 'scale-num');
  if (range) range.value = String(sz);
  if (num && document.activeElement !== num) num.value = String(sz);
}

export function bindScaleRow(scope, id) {
  const range = scope.querySelector('#' + id);
  const num = scope.querySelector('#' + id + '-num');
  if (!range) return;
  const applySize = (sz, immediate = false) => {
    const clampedSize = Math.round(Math.max(SIZE_MIN, Math.min(SIZE_MAX, Number.isFinite(Number(sz)) ? Number(sz) : DEFAULT_SIZE)));
    const sc = Math.round(sizeToScale(clampedSize, resolveCharEffectiveMetrics(PS.activeChar)) * 1000) / 1000;
    PS.cfg.pet.size = clampedSize;
    PS.cfg.pet.scale = sc;
    PS.charState = setActiveCharState(PS.cfg, PS.activeChar, { size: clampedSize, scale: sc });
    if (immediate) saveNow();
    else scheduleSave();
    return clampedSize;
  };
  range.addEventListener('input', () => {
    const sz = applySize(range.value, false);
    if (num) num.value = String(sz);
  });
  range.addEventListener('change', () => saveNow());
  if (num) {
    num.addEventListener('input', () => {
      const v = Number(num.value);
      if (!Number.isFinite(v) || v <= 0) return;
      const sz = applySize(v, false);
      range.value = String(sz);
    });
    num.addEventListener('change', () => {
      const v = Number(num.value);
      const sz = applySize(Number.isFinite(v) ? v : PS.cfg.pet.size, true);
      num.value = String(sz);
      range.value = String(sz);
    });
  }
}


