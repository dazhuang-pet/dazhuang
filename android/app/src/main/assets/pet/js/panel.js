// 设置面板：首页 / 外观 / 动作 / 提醒 / 设置 / 帮助
import { bridge } from './bridge.js';
import {
  loadConfig, serializeConfig, getActiveCharState, setActiveCharState,
  actionLabelFor, fmtDuration, SKINS, SKIN_DIRS, DEFAULT_SKIN, todayStr
} from './config.js';
import {
  BUILTIN_DAZHUANG, BINDING_SLOTS, CharacterRegistry,
  resolveAssetUrls, resolveAvatarUrl, resolveAvatarUrls, isTriggerAction
} from './character.js';

const PAGES = [
  ['home', '首页'], ['look', '外观'], ['actions', '动作'],
  ['remind', '提醒'], ['setup', '设置'], ['help', '帮助']
];
// 移动端不提供圆环菜单（避免与长按打开设置面板冲突），隐藏对应配置页
function visiblePages() {
  return PAGES.filter(([k]) => !(bridge.isAndroid() && k === 'ring'));
}
let scrollToRingAfterRender = false;

let cfg = null;
const registry = new CharacterRegistry();
let activeChar = BUILTIN_DAZHUANG;
let charState = null;
let rootEl = null;
let page = 'home';
let embedded = false;
let updateInfo = null;
let updateState = '';
let updateProgressPct = 0;
let updateProgressVisible = false;
let updateBusy = false; // 检查/下载单飞锁：忙时禁用按钮，防并发下载截断同一临时文件（S8）
let installStartedFor = ''; // 已启动安装的包路径，防 download-done 事件与 await 返回双装
function setUpdateStatus(text) {
  updateState = text;
  const el = document.getElementById('up-status'); // 切页/关面板后元素可能不存在，空守卫（S8）
  if (el) el.textContent = text;
}
function setUpdateBusy(busy) {
  updateBusy = busy;
  for (const id of ['up-check', 'up-dl']) {
    const btn = document.getElementById(id);
    if (btn) btn.disabled = busy;
  }
}
async function handleDownloadDone(path) {
  if (!path || installStartedFor === path) return;
  installStartedFor = path;
  updateProgressPct = 100;
  const bar = document.getElementById('up-bar');
  if (bar) bar.style.width = '100%';
  setUpdateStatus('下载完成，正在启动安装…');
  try {
    await bridge.installUpdate(path);
  } catch (e) {
    // 启动安装器失败必须让用户看见（此前吞掉错误，表现为点了升级没反应）
    installStartedFor = ''; // 允许重试
    setUpdateStatus('启动安装失败：' + (e && e.message ? e.message : e) + '，请重试或手动运行安装包');
  } finally {
    setUpdateBusy(false);
  }
}
let remindPrefill = '';
let saveTimer = 0;
let savePending = false;
let saveChain = Promise.resolve();
let latestSaveRun = 0; // 保存串行队列：防连续勾选的 apply 乱序落盘互相覆盖
let toastTimer = 0;
let captureHotkey = false;
let hotkeyHandler = null;
let appliedWaiters = new Map(); // reqId -> resolve，applied 带请求 id 对应（M21）
let saveReqSeq = 0;
let panelInitialized = false;
const HOVER_PREVIEW_DELAY = 600;
let endHoverPreview = null;

function cancelHotkeyCapture() {
  if (hotkeyHandler) {
    document.removeEventListener('keydown', hotkeyHandler, true);
    hotkeyHandler = null;
  }
  captureHotkey = false;
  document.querySelectorAll('#hotkey-cap, #shotkey-cap').forEach(btn => {
    btn.textContent = '修改';
  });
}

const availKeys = () => activeChar.actions.map(a => a.id);
const esc = s => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

function syncActiveChar() {
  activeChar = registry.get((cfg && cfg.pet && cfg.pet.character) || 'dazhuang');
  if (cfg) {
    cfg.pet.character = activeChar.id;
    charState = getActiveCharState(cfg, activeChar);
    cfg.pet.scale = charState.scale;
    cfg.pet.hip = charState.hip;
    cfg.pet.skin = charState.variant;
    cfg.pet.sock_black = charState.sock_black;
    cfg.pet.loop = charState.loop.slice();
    cfg.pet.action_order = charState.action_order.slice();
    cfg.pet.action = charState.action;
  }
}

function actionBindingsMap(spec) {
  const map = new Map();
  for (const slot of BINDING_SLOTS) {
    const aid = spec && spec.bindings && spec.bindings[slot.key];
    if (!aid) continue;
    if (!map.has(aid)) map.set(aid, []);
    map.get(aid).push(slot);
  }
  return map;
}

function openModalDialog({ title, bodyHtml, footHtml, onMount, className = '' }) {
  if (endHoverPreview) endHoverPreview();
  const existing = document.getElementById('panel-modal');
  if (existing) {
    try { if (existing.open) existing.close(''); } catch (_) { /* 忽略 */ }
    existing.remove();
  }
  const dlg = document.createElement('dialog');
  dlg.id = 'panel-modal';
  dlg.className = 'modal-dialog' + (className ? ' ' + className : '');
  dlg.setAttribute('closedby', 'any');
  dlg.setAttribute('aria-labelledby', 'panel-modal-title');
  dlg.innerHTML = `
    <div class="modal-head">
      <h1 id="panel-modal-title">${esc(title)}</h1>
      <button type="button" class="icon-btn" id="modal-x" aria-label="关闭">✕</button>
    </div>
    <div class="modal-body">${bodyHtml}</div>
    <div class="modal-foot">${footHtml}</div>`;
  document.body.appendChild(dlg);

  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const outside = e => {
      const r = dlg.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    dlg.addEventListener('pointerdown', e => { pressedOutside = outside(e); });
    dlg.addEventListener('pointerup', e => { if (pressedOutside && outside(e)) dlg.close(''); });
  }
  dlg.querySelector('#modal-x').addEventListener('click', () => dlg.close('cancel'));
  dlg.addEventListener('close', () => {
    dlg.returnValue = '';
    dlg.remove();
  });
  dlg.showModal();
  if (onMount) onMount(dlg);
  return dlg;
}

// 单行文本输入弹窗：WebView 里 window.prompt 在部分平台直接返回空，
// 会让「圆环 ＋网址」这类入口点了没反应，所以统一用面板内弹窗
function askText({ title, label, placeholder = '', value = '', okText = '确定' }) {
  return new Promise(resolve => {
    let settled = false;
    const finish = v => { if (!settled) { settled = true; resolve(v); } };
    const dlg = openModalDialog({
      title,
      bodyHtml: `<div class="form-field"><label>${esc(label)}</label>
        <input class="input left" id="ask-input" value="${esc(value)}" placeholder="${esc(placeholder)}"></div>`,
      footHtml: `<button class="btn ghost" id="ask-cancel">取消</button>
        <button class="btn primary" id="ask-ok">${esc(okText)}</button>`,
      onMount(d) {
        const input = d.querySelector('#ask-input');
        input.focus();
        try { input.select(); } catch (e) { /* 忽略 */ }
        d.querySelector('#ask-ok').addEventListener('click', () => {
          const v = input.value;
          finish(v);
          d.close('ok');
        });
        d.querySelector('#ask-cancel').addEventListener('click', () => {
          finish(null);
          d.close('cancel');
        });
        input.addEventListener('keydown', e => {
          if (e.key === 'Enter') {
            e.preventDefault();
            const v = input.value;
            finish(v);
            d.close('ok');
          }
        });
      }
    });
    dlg.addEventListener('close', () => finish(null));
  });
}

function fmtDue(due) {  const d = new Date(due * 1000);
  const p = n => String(n).padStart(2, '0');
  const today = todayStr();
  const day = todayStr(d);
  const hm = `${p(d.getHours())}:${p(d.getMinutes())}`;
  if (day === today) return `今天 ${hm}`;
  return `${day.slice(5)} ${hm}`;
}

function defaultTimeValue(offsetMin = 10) {
  const d = new Date(Date.now() + offsetMin * 60000);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export async function initPanel(container, opts = {}) {
  if (panelInitialized) return;
  panelInitialized = true;
  rootEl = container || document.getElementById('panel-root');
  embedded = !!opts.embedded;
  rootEl.classList.toggle('embedded', embedded);
  if (embedded) rootEl.hidden = true;
  if (!embedded) {
    try {
      const qPage = new URLSearchParams(location.search).get('page');
      if (qPage && visiblePages().some(x => x[0] === qPage)) page = qPage;
    } catch (_) { /* 忽略 */ }
  }
  const env = await bridge.init();
  const initialPrefill = await bridge.takePanelPrefill().catch(() => null);
  if (initialPrefill) {
    remindPrefill = initialPrefill;
    page = 'remind';
  }
  await registry.refresh();
  const text = env && env.config !== undefined ? env.config : await bridge.loadConfig();
  cfg = loadConfig(text, []);
  syncActiveChar();
  await render();
  applyDprZoom();
  bridge.on('panel-open', async p => {
    if (embedded) rootEl.hidden = false;
    cancelHotkeyCapture();
    page = (p && p.page) || 'home';
    const pre = await bridge.takePanelPrefill().catch(() => null);
    if (pre) {
      remindPrefill = pre;
      page = 'remind';
    }
    await reload();
    await render();
  });
  bridge.on('panel-close', () => {
    if (endHoverPreview) endHoverPreview();
    cancelHotkeyCapture();
    if (savePending) saveNow();
    const dlg = document.getElementById('panel-modal');
    if (dlg) {
      try { if (dlg.open) dlg.close(''); } catch (_) { /* 忽略 */ }
      dlg.remove();
    }
    if (embedded) rootEl.hidden = true;
  });
  bridge.on('characters-changed', async () => {
    await reload(); // reload 内等 saveChain 落盘
    await render();
  });
  bridge.on('panel-cmd', p => {
    if (!p) return;
    if (p.cmd === 'applied') {
      if (p.reqId && appliedWaiters.has(p.reqId)) {
        appliedWaiters.get(p.reqId)(true);
        appliedWaiters.delete(p.reqId);
      } else if (!p.reqId) {
        // 旧版 applied 无 id：全部放行兼容
        const waiters = Array.from(appliedWaiters.values());
        appliedWaiters.clear();
        waiters.forEach(fn => fn(true));
      }
    } else if (p.cmd === 'prefill-remind') {
      remindPrefill = p.text || '';
      bridge.takePanelPrefill().catch(() => null);
      switchPage('remind');
    }
  });
  bridge.on('update-progress', p => {
    if (!p) return;
    updateProgressPct = p.total ? Math.min(100, p.received / p.total * 100) : 0;
    const bar = document.getElementById('up-bar');
    if (bar) bar.style.width = updateProgressPct.toFixed(1) + '%';
  });
  // 下载完成回调：桌面端 download_update 完成时 emit，Android 协程完成时 emit。
  // 桌面端 await 返回值也会走 handleDownloadDone，靠 installStartedFor 去重。
  bridge.on('download-done', p => { handleDownloadDone(p && p.path); });
  bridge.on('download-failed', p => {
    setUpdateBusy(false);
    updateProgressPct = 0;
    updateProgressVisible = false;
    const b = document.getElementById('up-progress');
    if (b) b.style.display = 'none';
    setUpdateStatus('下载失败：' + ((p && p.msg) || '下载失败'));
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || captureHotkey) return;
    const dlg = document.getElementById('panel-modal');
    if (dlg && dlg.open) {
      dlg.close('cancel');
      return;
    }
    if (!embedded && bridge.isDesktop()) bridge.closePanel();
  });
  window.addEventListener('blur', () => { if (endHoverPreview) endHoverPreview(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && endHoverPreview) endHoverPreview();
  });
}

let reloadChain = Promise.resolve();
function reload() {
  // 串行：panel-open 与 characters-changed 并发 reload 时，registry.refresh
  // 会先重置 map，另一路 syncActiveChar 的 get(自定义角色) 会回退大壮刷掉勾选
  const run = async () => {
    try {
      await saveChain; // 等在途保存落盘再回读，防读到旧 ini 把刚勾选的动作刷掉
      await registry.refresh();
      const text = await bridge.loadConfig();
      cfg = loadConfig(text, []);
      syncActiveChar();
    } catch (e) { /* 忽略读取失败 */ }
  };
  reloadChain = reloadChain.then(run, run);
  return reloadChain;
}

function bindImgFallbacks(scope) {
  if (!scope) return;
  scope.querySelectorAll('img[data-fallbacks]').forEach(img => {
    let urls = [];
    try { urls = JSON.parse(img.getAttribute('data-fallbacks') || '[]'); } catch (_) {}
    let idx = 0;
    // 首图可能在绑定前已 error：complete 且 naturalWidth=0 时主动推进兜底
    if (img.complete && img.naturalWidth === 0 && urls.length > 1) { idx = 1; img.src = urls[1]; }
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

let lastToastMsg = '', lastToastAt = 0;
function toast(msg, ms = 1800) {
  // 相同提醒 3 秒内去重，避免保存队列逐个失败时「一直弹」
  const tNow = Date.now();
  if (msg === lastToastMsg && tNow - lastToastAt < 3000) return;
  lastToastMsg = msg; lastToastAt = tNow;
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.className = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

let pendingSaveOpts = { reminders: false, ring: false, deleteCharId: '' };
function mergeSaveOpts(opts = {}) {
  if (opts && opts.reminders) pendingSaveOpts.reminders = true;
  if (opts && opts.ring) pendingSaveOpts.ring = true;
  if (opts && opts.deleteCharId) pendingSaveOpts.deleteCharId = opts.deleteCharId;
}

function scheduleSave(opts = {}) {
  mergeSaveOpts(opts);
  savePending = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => save(), 350);
}

// 换肤/换袜子这类“原版点了就立刻变”的操作跳过防抖，立即下发
function saveNow(opts = {}) {
  mergeSaveOpts(opts);
  savePending = true;
  clearTimeout(saveTimer);
  return save();
}

function waitApplied(reqId, timeout = 2500) {
  return new Promise(resolve => {
    appliedWaiters.set(reqId, resolve);
    setTimeout(() => {
      if (appliedWaiters.delete(reqId)) resolve(false); // 超时=未确认，不再当保存完成
    }, timeout);
  });
}

// 热键名规范化（M21）：Space/Dead/Numpad/Meta/标点统一成 global-hotkey 可注册名
function normalizeHotkey(e) {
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

function save(opts = {}) {
  clearTimeout(saveTimer);
  mergeSaveOpts(opts);
  const includeReminders = pendingSaveOpts.reminders;
  const includeRing = pendingSaveOpts.ring;
  const deleteCharId = pendingSaveOpts.deleteCharId;
  pendingSaveOpts = { reminders: false, ring: false, deleteCharId: '' };

  // 调用瞬间快照（数组深拷贝），排队期间后续勾选不污染本次 patch
  const keep = ['character', 'scale', 'loop', 'action_order', 'seq', 'follow', 'pin', 'clip',
    'music', 'remember', 'skin', 'hide_key',
    'autostart', 'backlight', 'music_peak', 'right_click',
    'key_log', 'pin_topmost', 'beta_update',
    'taskbar_guard', 'zzz', 'snap_edge', 'peek_folder', 'ring_menu', 'shot_enabled', 'shot_key',
    'summon_menu', 'instances', 'proxy_mode', 'proxy_url'];
  const pet = {};
  for (const k of keep) pet[k] = Array.isArray(cfg.pet[k]) ? cfg.pet[k].slice() : cfg.pet[k];
  const patch = { pet };
  if (includeReminders) {
    patch.reminders = (cfg.reminders || []).map(r => ({ ...r }));
    patch.nextRemindId = cfg.nextRemindId;
  }
  if (includeRing) {
    patch.ring = (cfg.ring || []).map(it => ({ kind: it.kind, path: it.path, name: it.name || '' }));
  }
  const charSnap = charState ? { ...charState, loop: charState.loop.slice(), action_order: charState.action_order.slice() } : null;
  const charSpecSnap = activeChar;
  savePending = true;
  const reqId = 'save' + (++saveReqSeq) + '-' + Date.now();
  const myRun = ++latestSaveRun;
  const run = async () => {
    if (myRun !== latestSaveRun) return; // 已被更新的保存取代，跳过防队列逐个弹
    try {
      if (bridge.isAndroid()) {
        // 安卓设置页与悬浮窗分属独立 WebView，直接读取并原子合并写入 pet.ini，
        // 避免单向通道导致 2.5s 等待超时误报“保存失败”，也防止服务未运行时丢配置或旧 reminders 覆盖
        const freshText = await bridge.loadConfig();
        const fresh = loadConfig(freshText, []);
        const charChanged = (patch.pet.character || 'dazhuang') !== (fresh.pet.character || 'dazhuang');
        for (const k of Object.keys(patch.pet)) {
          if (charChanged && ['scale', 'hip', 'loop', 'action_order', 'skin', 'sock_black', 'action'].includes(k)) {
            continue;
          }
          if (k in fresh.pet) fresh.pet[k] = Array.isArray(patch.pet[k]) ? patch.pet[k].slice() : patch.pet[k];
        }
        if (deleteCharId && fresh.chars) delete fresh.chars[deleteCharId];
        if (!charChanged && charSpecSnap && charSnap) {
          setActiveCharState(fresh, charSpecSnap, {
            scale: charSnap.scale,
            hip: charSnap.hip,
            loop: charSnap.loop,
            action_order: charSnap.action_order,
            variant: charSnap.variant,
            sock_black: charSnap.sock_black
          });
        }
        if (includeReminders) {
          fresh.reminders = patch.reminders.map(r => ({ ...r }));
          fresh.nextRemindId = patch.nextRemindId;
        }
        if (includeRing) {
          fresh.ring = patch.ring.map(it => ({ ...it }));
        }
        const savedOk = await bridge.saveConfig(serializeConfig(fresh));
        if (savedOk === false) throw new Error('原生写入返回失败');
        cfg = fresh;
        syncActiveChar();
        await bridge.emit('panel-cmd', { cmd: 'reload', reqId }).catch(() => {});
        return;
      }
      const wait = waitApplied(reqId);
      await bridge.emit('panel-cmd', { cmd: 'apply', patch, reqId });
      const ok = await wait;
      if (!ok) toast('保存未确认：桌宠窗口无响应，设置可能未生效');
    } catch (e) {
      toast('保存失败：' + e);
    }
  };
  // 串行执行：连续勾选时后一次 apply 必须等前一次落盘，防旧 patch 后到覆盖新勾选
  saveChain = saveChain.then(run, run);
  const mine = saveChain;
  mine.then(() => { if (saveChain === mine) savePending = false; });
  return mine;
}

function switchPage(p) {
  if (endHoverPreview) endHoverPreview();
  cancelHotkeyCapture();
  if (p === 'ring') {
    page = 'setup';
    scrollToRingAfterRender = true;
  } else {
    page = p;
  }
  render();
}

async function render() {
  if (!cfg) return;
  if (endHoverPreview) endHoverPreview();
  endHoverPreview = null;
  syncActiveChar();
  const v = bridge.version();
  const verText = `全平台版 v${esc(v)}`;
  const avatarUrls = resolveAvatarUrls(activeChar, charState.variant);
  const avatarUrl = avatarUrls[0] || resolveAvatarUrl(activeChar, charState.variant);
  rootEl.innerHTML = `
    <div class="card">
      <div class="header" ${embedded ? '' : 'data-tauri-drag-region'}>
        <img class="avatar" src="${esc(avatarUrl)}" data-fallbacks="${esc(JSON.stringify(avatarUrls))}" alt="" title="${esc(activeChar.name)}">
        <div>
          <div class="title">${esc(activeChar.name)}</div>
          <div class="sub">${embedded ? '安卓悬浮桌宠' : verText}</div>
        </div>
        <div class="spacer"></div>
        <button class="icon-btn" id="btn-close" title="关闭">✕</button>
      </div>
      <div class="nav">${visiblePages().map(([k, n]) =>
        `<button class="${k === page ? 'active' : ''}" data-page="${k}">${n}</button>`).join('')}</div>
      <div class="content" id="content"></div>
      <div class="footer"><span class="chip">${embedded ? 'Android' : (window.__TAURI__ ? 'Desktop' : 'Preview')}</span><span>${verText}</span></div>
    </div>`;

  rootEl.querySelectorAll('.nav button').forEach(btn => {
    btn.addEventListener('click', () => switchPage(btn.dataset.page));
  });
  rootEl.querySelector('#btn-close').addEventListener('click', () => {
    // 安卓悬浮窗是整屏窗口，必须走原生关闭，否则窗口不会还原成桌宠尺寸，
    // 整块屏幕都会卡住（不能滑动、不能切换应用）
    bridge.closePanel();
  });

  if (bridge.isAndroid() && page === 'ring') page = 'home';
  const content = rootEl.querySelector('#content');
  const build = {
    home: renderHome, actions: renderActions, look: renderLook,
    remind: renderRemind, ring: renderRing, setup: renderSetup, help: renderHelp
  }[page] || renderHome;
  const view = build();
  content.innerHTML = view.html();
  content.classList.toggle('help-page', page === 'help');
  view.bind(content);
  bindImgFallbacks(rootEl);
}

const switchHtml = (on, tag) =>
  `<button class="switch ${on ? 'on' : ''}" data-tag="${tag}"></button>`;

function bindSwitches(scope, onChange, excludeSelector = '') {
  scope.querySelectorAll('.switch').forEach(el => {
    if (excludeSelector && el.closest(excludeSelector)) return;
    el.addEventListener('click', () => {
      const tag = el.dataset.tag;
      const val = !el.classList.contains('on');
      el.classList.toggle('on', val);
      onChange(tag, val);
    });
  });
}

// ---------------- 首页 ----------------
function scaleRow(id) {
  const p = cfg.pet;
  return `
    <div class="row"><div class="grow">
      <div class="label">桌宠大小</div>
      <div class="slider-row">
        <input type="range" id="${id}" min="15" max="400" value="${Math.round(p.scale * 100)}">
        <span class="chip" id="${id}-label">${Math.round(p.scale * 100)}%</span>
      </div>
    </div></div>`;
}

function bindScaleRow(scope, id) {
  const range = scope.querySelector('#' + id);
  const label = scope.querySelector('#' + id + '-label');
  if (!range) return;
  range.addEventListener('input', () => {
    label.textContent = range.value + '%';
    const sc = Number(range.value) / 100;
    cfg.pet.scale = sc;
    charState = setActiveCharState(cfg, activeChar, { scale: sc });
    scheduleSave();
  });
  range.addEventListener('change', () => saveNow());
}

function renderHome() {
  const mobile = bridge.isAndroid();
  return {
    html() {
      const p = cfg.pet, st = cfg.stat;
      // 安卓：配置项固定在首页最上方，打开面板就能看到，不需要长按；
      // 采用紧凑两列布局，小屏、横屏都不会撑出屏幕
      const mobileCfg = mobile ? `
      <div class="section">
        <div class="section-title">桌宠设置</div>
        ${scaleRow('mob-scale')}
        <div class="grid2">
          <div class="row"><div class="grow"><div class="label">顺序播放</div></div>${switchHtml(!!p.seq, 'seq')}</div>
          <div class="row"><div class="grow"><div class="label">长按面板</div></div>${switchHtml(p.right_click !== 0, 'right_click')}</div>
          <div class="row"><div class="grow"><div class="label">剪贴板</div></div>${switchHtml(!!p.clip, 'clip')}</div>
          <div class="row"><div class="grow"><div class="label">听歌检测</div></div>${switchHtml(!!p.music, 'music')}</div>
          <div class="row"><div class="grow"><div class="label">记住位置</div></div>${switchHtml(!!p.remember, 'remember')}</div>
        </div>
        <div class="hint">拖动滑杆调整桌宠大小，松手后窗口会按新尺寸贴回原位。</div>
      </div>` : '';
      const deskQuick = mobile ? '' : `
      <div class="section">
        <div class="section-title">常用开关</div>
        <div class="grid2">
          <div class="row"><div class="grow"><div class="label">右键菜单</div></div>${switchHtml(p.right_click !== 0, 'right_click')}</div>
          <div class="row"><div class="grow"><div class="label">吸附窗口</div></div>${switchHtml(!!p.follow, 'follow')}</div>
          <div class="row"><div class="grow"><div class="label">全屏置顶</div></div>${switchHtml(p.pin_topmost !== 0, 'pin_topmost')}</div>
          <div class="row"><div class="grow"><div class="label">开机自启</div></div>${switchHtml(!!p.autostart, 'autostart')}</div>
        </div>
        <div class="hint">全部交互、互动、快捷键、代理与更新选项已归类整理至「设置」页；动作循环与排序在「动作」页。</div>
      </div>`;
      return `
      ${mobileCfg}
      <div class="section">
        <div class="section-title">陪伴概览</div>
        <div class="kv">
          <div class="box"><div class="k">当前动作</div><div class="v">${esc(actionLabelFor(activeChar, charState.action || activeChar.defaultAction))}</div></div>
          <div class="box"><div class="k">今日陪伴</div><div class="v">${fmtDuration(st.secs || 0)}</div></div>
          <div class="box"><div class="k">摸头次数</div><div class="v">${st.touch | 0}</div></div>
          <div class="box"><div class="k">敲键次数</div><div class="v">${st.keys | 0}</div></div>
        </div>
      </div>
      ${deskQuick}
      <div class="section">
        <div class="section-title">快捷操作</div>
        <div class="btn-row">
          ${mobile ? '' : '<button class="btn" id="btn-hide">隐藏桌宠</button>'}
          <button class="btn" id="btn-recall">把大壮叫回来</button>
          <button class="btn danger" id="btn-quit">退出程序</button>
        </div>
      </div>`;
    },
    bind(scope) {
      bindSwitches(scope, (tag, val) => {
        // autostart 只由 petmain 在 apply 时 setAutostart 一次，面板不再重复调用（M21）
        cfg.pet[tag] = val ? 1 : 0;
        scheduleSave();
      });
      bindScaleRow(scope, 'mob-scale');
      const seg = scope.querySelector('#inst-seg');
      if (seg) {
        seg.querySelectorAll('button').forEach(btn => {
          btn.addEventListener('click', () => {
            const n = Number(btn.dataset.n) || 0;
            cfg.pet.instances = n;
            seg.querySelectorAll('button').forEach(b => b.classList.toggle('active', b === btn));
            save();
          });
        });
      }
      const hideBtn = scope.querySelector('#btn-hide');
      if (hideBtn) hideBtn.addEventListener('click', async () => {
        await bridge.emit('panel-cmd', { cmd: 'set-hidden', hidden: true });
        toast(embedded ? '已隐藏，可在 APP 首页重新显示' : `已隐藏，按快捷键 ${cfg.pet.hide_key || 'Ctrl+Alt+H'} 唤回`);
      });
      scope.querySelector('#btn-recall').addEventListener('click', async () => {
        await bridge.emit('panel-cmd', { cmd: 'recall' });
        toast('已经把人叫回屏幕右下角');
      });
      scope.querySelector('#btn-quit').addEventListener('click', async () => {
        await save();
        await bridge.emit('panel-cmd', { cmd: 'quit' });
      });
    }
  };
}

// ---------------- 动作 ----------------
function openActionEditorModal(existingAct) {
  const isNew = !existingAct;
  const bMap = actionBindingsMap(activeChar);
  const currentBound = new Set(existingAct ? (bMap.get(existingAct.id) || []).map(s => s.key) : []);
  let frameSources = existingAct ? existingAct.frames.map(f => f.file) : [];
  let closedSource = (existingAct && existingAct.blink && existingAct.blink.closedFile) || '';
  let closedCleared = false;
  let projectileSource = (existingAct && existingAct.projectile && existingAct.projectile.file) || '';

  const f0 = existingAct && existingAct.frames && existingAct.frames[0] ? existingAct.frames[0] : {};
  const bodyHtml = `
    <div class="form-grid">
      <div class="form-field">
        <label for="act-id">动作 ID（英文标识）</label>
        <input class="input left" id="act-id" value="${esc(existingAct ? existingAct.id : '')}"
          placeholder="例如: dance 或 drink_coffee" ${isNew ? '' : 'readonly'}>
      </div>
      <div class="form-field">
        <label for="act-label">动作名称</label>
        <input class="input left" id="act-label" value="${esc(existingAct ? existingAct.label : '')}"
          placeholder="例如: 喝咖啡">
      </div>
      <div class="form-field">
        <label for="act-cat">动作分类</label>
        <select class="select" id="act-cat">
          <option value="idle" ${(existingAct?.category || 'idle') === 'idle' ? 'selected' : ''}>日常循环（idle）</option>
          <option value="oneshot" ${existingAct?.category === 'oneshot' ? 'selected' : ''}>偶发短动作（oneshot）</option>
          <option value="trigger" ${existingAct?.category === 'trigger' ? 'selected' : ''}>仅事件触发（trigger）</option>
        </select>
      </div>
      <div class="form-field">
        <label for="act-play">多帧播放模式</label>
        <select class="select" id="act-play">
          <option value="loop" ${(existingAct?.playback || 'loop') === 'loop' ? 'selected' : ''}>循环播放（loop）</option>
          <option value="pingpong" ${existingAct?.playback === 'pingpong' ? 'selected' : ''}>往返播放（pingpong）</option>
          <option value="once" ${existingAct?.playback === 'once' ? 'selected' : ''}>单次停在末帧（once）</option>
        </select>
      </div>
      <div class="form-field">
        <label for="act-dur">默认帧间隔（秒）</label>
        <input class="input left" id="act-dur" type="number" step="0.02" min="0.02" max="5"
          value="${existingAct ? (existingAct.frameDur || 0.24) : 0.24}">
      </div>
      <div class="form-field">
        <label for="act-s">体型缩放 s（0.01 ~ 20）</label>
        <input class="input left" id="act-s" type="number" step="0.01" min="0.01" max="20"
          value="${Number.isFinite(f0.s) ? f0.s : ''}" placeholder="自动">
      </div>
      <div class="form-field">
        <label for="act-ax">锚点 X（ax，像素）</label>
        <input class="input left" id="act-ax" type="number" step="1"
          value="${Number.isFinite(f0.ax) ? f0.ax : ''}" placeholder="留空自动居中">
      </div>
      <div class="form-field">
        <label for="act-ay">着地锚点 Y（ay，像素）</label>
        <input class="input left" id="act-ay" type="number" step="1"
          value="${Number.isFinite(f0.ay) ? f0.ay : ''}" placeholder="留空自动脚底">
      </div>
    </div>

    <div class="form-field">
      <label>动作素材图片（支持单张 PNG / 多张序列帧 / 动态 GIF·WebP）</label>
      <div style="display:flex;gap:8px;align-items:center">
        <button type="button" class="btn" id="pick-frames">选择图片 / 动图…</button>
        <span class="hint" style="margin:0">多选图片将按顺序合成帧动画</span>
      </div>
      <div class="file-pills" id="frame-pills"></div>
    </div>

    <div class="form-grid">
      <div class="form-field">
        <label>闭眼帧图片（可选）</label>
        <div style="display:flex;gap:6px">
          <button type="button" class="btn ghost sm" id="pick-closed">选择闭眼图…</button>
          <button type="button" class="btn ghost sm" id="clear-closed">清除</button>
        </div>
        <div class="hint" id="closed-info" style="margin:2px 0 0"></div>
      </div>
      <div class="form-field">
        <label>投掷物图片（绑定超时投掷时可选）</label>
        <div style="display:flex;gap:6px">
          <button type="button" class="btn ghost sm" id="pick-proj">选择道具图…</button>
          <button type="button" class="btn ghost sm" id="clear-proj">清除</button>
        </div>
        <div class="hint" id="proj-info" style="margin:2px 0 0"></div>
      </div>
    </div>

    <div class="form-field">
      <label>绑定到系统交互事件（可选）</label>
      <div class="binding-grid">
        ${BINDING_SLOTS.map(s => `
          <label class="binding-opt" title="${esc(s.desc)}">
            <input type="checkbox" data-bind="${s.key}" ${currentBound.has(s.key) ? 'checked' : ''}>
            <span>${esc(s.label)}</span>
          </label>`).join('')}
      </div>
    </div>`;

  const footHtml = `
    <button type="button" class="btn ghost" id="act-cancel">取消</button>
    <button type="button" class="btn primary" id="act-save" autofocus>${isNew ? '添加动作' : '保存修改'}</button>`;

  openModalDialog({
    className: 'no-frost',
    title: isNew ? `为「${activeChar.name}」添加动作` : `编辑动作 · ${existingAct.label}`,
    bodyHtml,
    footHtml,
    onMount(dlg) {
      const renderFiles = () => {
        const pills = dlg.querySelector('#frame-pills');
        pills.innerHTML = frameSources.length
          ? frameSources.map((p, i) => `<span class="file-pill" title="${esc(p)}">#${i + 1} ${esc(p.split(/[/\\]/).pop())}</span>`).join('')
          : '<span class="hint" style="margin:0">尚未选择图片</span>';
        dlg.querySelector('#closed-info').textContent = closedSource ? closedSource.split(/[/\\]/).pop() : '无';
        dlg.querySelector('#proj-info').textContent = projectileSource ? projectileSource.split(/[/\\]/).pop() : '无';
      };
      renderFiles();

      dlg.querySelector('#pick-frames').addEventListener('click', async () => {
        let picked;
        try { picked = await bridge.pickActionFiles(true); }
        catch (e) { return toast('选择图片失败：' + e); }
        if (picked && picked.length) {
          frameSources = picked;
          const firstName = picked[0].split(/[/\\]/).pop().replace(/\.[^.]+$/, '').replace(/[_-]?\d+$/, '');
          const idInput = dlg.querySelector('#act-id');
          const lblInput = dlg.querySelector('#act-label');
          if (isNew && !idInput.value.trim() && firstName) idInput.value = firstName;
          if (!lblInput.value.trim() && firstName) lblInput.value = firstName;
          renderFiles();
        }
      });
      dlg.querySelector('#pick-closed').addEventListener('click', async () => {
        let picked;
        try { picked = await bridge.pickActionFiles(false); }
        catch (e) { return toast('选择图片失败：' + e); }
        if (picked && picked[0]) { closedSource = picked[0]; closedCleared = false; renderFiles(); }
      });
      dlg.querySelector('#clear-closed').addEventListener('click', () => { closedSource = ''; closedCleared = true; renderFiles(); });
      dlg.querySelector('#pick-proj').addEventListener('click', async () => {
        let picked;
        try { picked = await bridge.pickActionFiles(false); }
        catch (e) { return toast('选择图片失败：' + e); }
        if (picked && picked[0]) { projectileSource = picked[0]; renderFiles(); }
      });
      dlg.querySelector('#clear-proj').addEventListener('click', () => { projectileSource = ''; renderFiles(); });
      dlg.querySelector('#act-cancel').addEventListener('click', () => dlg.close('cancel'));

      dlg.querySelector('#act-save').addEventListener('click', async () => {
        const idRaw = dlg.querySelector('#act-id').value.trim();
        const label = dlg.querySelector('#act-label').value.trim() || idRaw;
        if (!idRaw) return toast('请填写动作 ID');
        if (!frameSources.length) return toast('请至少选择一张动作图片');
        const category = dlg.querySelector('#act-cat').value;
        const playback = dlg.querySelector('#act-play').value;
        const frameDur = Math.max(0.02, parseFloat(dlg.querySelector('#act-dur').value) || 0.24);
        const axVal = parseFloat(dlg.querySelector('#act-ax').value);
        const ayVal = parseFloat(dlg.querySelector('#act-ay').value);
        const sVal = parseFloat(dlg.querySelector('#act-s').value);

        const oldFrames = existingAct ? existingAct.frames : [];
        const frames = frameSources.map((f, idx) => {
          const prev = oldFrames[idx] || {};
          const entry = { file: f };
          if (idx === 0) {
            if (Number.isFinite(axVal)) entry.ax = Math.round(axVal);
            if (Number.isFinite(ayVal)) entry.ay = Math.round(ayVal);
            if (Number.isFinite(sVal) && sVal > 0) entry.s = sVal;
          } else {
            if (Number.isFinite(prev.ax)) entry.ax = prev.ax;
            if (Number.isFinite(prev.ay)) entry.ay = prev.ay;
            if (Number.isFinite(prev.s)) entry.s = prev.s;
          }
          if (Number.isFinite(prev.dur)) entry.dur = prev.dur;
          if (Number(prev.rot)) entry.rot = Number(prev.rot);
          if (prev.flipX) entry.flipX = true;
          if (prev.flipY) entry.flipY = true;
          return entry;
        });

        const bindingsPatch = {};
        dlg.querySelectorAll('input[data-bind]').forEach(cb => {
          bindingsPatch[cb.dataset.bind] = cb.checked;
        });

        let nextBlink;
        if (closedSource) {
          nextBlink = { mode: 'frame', closedFile: closedSource };
        } else if (!closedCleared && !isNew && existingAct && existingAct.blink && existingAct.blink.mode !== 'frame') {
          nextBlink = { ...existingAct.blink };
        } else {
          nextBlink = { mode: 'none' };
        }

        const actionObj = {
          ...(existingAct || {}),
          id: idRaw,
          label,
          category,
          playback,
          frameDur,
          dwell: (existingAct && existingAct.dwell) || [8, 18],
          frames,
          blink: nextBlink
        };
        if (projectileSource) {
          actionObj.projectile = {
            ...((existingAct && existingAct.projectile) || {}),
            file: projectileSource
          };
        } else {
          delete actionObj.projectile;
        }
        if (!isNew && actionObj.skinOverrides && typeof actionObj.skinOverrides === 'object') {
          const curOv = actionObj.skinOverrides[charState.variant];
          if (curOv && typeof curOv === 'object') {
            if (Number.isFinite(axVal)) curOv.ax = Math.round(axVal);
            if (Number.isFinite(ayVal)) curOv.ay = Math.round(ayVal);
            if (Number.isFinite(sVal) && sVal > 0) curOv.s = sVal;
          }
        }

        try {
          if (activeChar.builtin && !activeChar.hasOverride && activeChar.raw) {
            await bridge.saveCharacterManifest(activeChar.id, JSON.parse(JSON.stringify(activeChar.raw)));
          }
          await bridge.upsertCharacterAction({
            charId: activeChar.id,
            action: actionObj,
            frameSources,
            closedSource: closedSource || null,
            projectileSource: projectileSource || null,
            bindingsPatch
          });
          dlg.close('ok');
          await reload();
          if (isNew && category !== 'trigger') {
            const curOrder = charState.action_order.includes(idRaw)
              ? charState.action_order.slice()
              : [...charState.action_order, idRaw];
            const curLoop = charState.loop.includes(idRaw)
              ? charState.loop.slice()
              : [...charState.loop, idRaw];
            charState = setActiveCharState(cfg, activeChar, { action_order: curOrder, loop: curLoop });
            cfg.pet.loop = charState.loop.slice();
            cfg.pet.action_order = charState.action_order.slice();
            await saveNow();
          }
          await render();
          toast(isNew ? '动作已添加并默认激活' : '动作已更新');
        } catch (err) {
          toast('保存动作失败：' + err);
        }
      });
    }
  });
}

function renderActions() {
  const bMap = actionBindingsMap(activeChar);
  const canEdit = bridge.isDesktop(); // 原装角色也可增删改动作（写入覆盖清单，可恢复默认）
  return {
    html() {
      const order = charState.action_order.length ? charState.action_order : availKeys();
      const loop = new Set(charState.loop);
      return `
      <div class="section">
        <div class="row"><div class="grow"><div class="label">顺序播放</div>
          <div class="desc">按下面的顺序依次播放（当前角色：${esc(activeChar.name)}）</div></div>${switchHtml(!!cfg.pet.seq, 'seq')}</div>
        <div class="hint">勾选参与循环的动作，按住左侧把手可拖动排序；鼠标停留 0.6 秒（触屏长按）动作项可循环预览，移开恢复。</div>
        ${bridge.isDesktop() ? `
        <div class="btn-row" style="margin-top:8px">
          ${canEdit ? '<button class="btn primary" id="btn-add-action">+ 添加动作</button>' : ''}
          <button class="btn" id="btn-open-cal">打开角色助手</button>
        </div>` : ''}
        ${activeChar.builtin && bridge.isDesktop() ? '<div class="hint">原装角色动作修改写入本地覆盖清单，在角色助手可恢复原装默认。</div>' : ''}
      </div>
      <div class="section list" id="act-list">
        ${order.map(k => {
          const meta = activeChar.actionMap.get(k);
          const fCount = meta && meta.frames ? meta.frames.length : 1;
          const binds = bMap.get(k) || [];
          const trig = isTriggerAction(activeChar, k);
          return `
          <div class="list-item" data-key="${esc(k)}">
            <span class="grip">≡</span>
            <label class="grow">
              <input type="checkbox" ${loop.has(k) ? 'checked' : ''} data-loop="${esc(k)}">
              ${esc(actionLabelFor(activeChar, k))}
              ${fCount > 1 ? `<span class="chip subtle">${fCount}帧</span>` : ''}
              ${trig ? '<span class="chip">触发</span>' : ''}
              ${binds.map(b => `<span class="chip bind">${esc(b.label)}</span>`).join(' ')}
            </label>
            <div class="action-btns">
              <button class="btn ghost sm" data-preview="${esc(k)}">预览</button>
              ${canEdit ? `<button class="btn ghost sm" data-edit-act="${esc(k)}">编辑</button>` : ''}
              ${canEdit ? `<button class="btn danger sm" data-del-act="${esc(k)}">删</button>` : ''}
            </div>
          </div>`;
        }).join('')}
      </div>`;
    },
    bind(scope) {
      bindSwitches(scope, (tag, val) => { cfg.pet[tag] = val ? 1 : 0; scheduleSave(); });
      const addBtn = scope.querySelector('#btn-add-action');
      if (addBtn) addBtn.addEventListener('click', () => openActionEditorModal(null));
      const calBtn = scope.querySelector('#btn-open-cal');
      if (calBtn) calBtn.addEventListener('click', () => bridge.openCalibrator(activeChar.id));

      scope.querySelectorAll('[data-edit-act]').forEach(el => {
        el.addEventListener('click', () => {
          const meta = activeChar.actionMap.get(el.dataset.editAct);
          if (meta) openActionEditorModal(meta);
        });
      });
      scope.querySelectorAll('[data-del-act]').forEach(el => {
        el.addEventListener('click', () => {
          const actId = el.dataset.delAct;
          const label = actionLabelFor(activeChar, actId);
          openModalDialog({
            title: '删除动作',
            bodyHtml: `<p style="margin:0;font-size:13px">确定删除动作「<b>${esc(label)}</b>」吗？删除后绑定到它的触发事件也会一并解除。</p>`,
            footHtml: `
              <button type="button" class="btn ghost" id="del-cancel" autofocus>取消</button>
              <button type="button" class="btn danger" id="del-ok">确认删除</button>`,
            onMount(dlg) {
              dlg.querySelector('#del-cancel').addEventListener('click', () => dlg.close('cancel'));
              dlg.querySelector('#del-ok').addEventListener('click', async () => {
                try {
                  if (activeChar.builtin && !activeChar.hasOverride && activeChar.raw) {
                    await bridge.saveCharacterManifest(activeChar.id, JSON.parse(JSON.stringify(activeChar.raw)));
                  }
                  await bridge.deleteCharacterAction(activeChar.id, actId);
                  dlg.close('ok');
                  await reload();
                  await render();
                  toast('已删除动作');
                } catch (err) {
                  toast('删除失败：' + err);
                }
              });
            }
          });
        });
      });

      scope.querySelectorAll('input[data-loop]').forEach(el => {
        el.addEventListener('change', () => {
          const key = el.dataset.loop;
          // charState 必须用最新值：setActiveCharState 每次生成新对象，
          // 若不回写 charState，下一次勾选会基于旧 loop 把上一次勾选回滚
          const set = new Set(charState.loop);
          if (el.checked) set.add(key); else set.delete(key);
          // 新动作可能不在 action_order 里，补进去再过滤，否则勾选被过滤掉无法启用
          const order = charState.action_order.includes(key)
            ? charState.action_order.slice()
            : [...charState.action_order, key];
          const nextLoop = order.filter(k => set.has(k));
          if (!nextLoop.length) {
            el.checked = true; // 至少保留一个循环动作
            return;
          }
          charState = setActiveCharState(cfg, activeChar, { loop: nextLoop, action_order: order });
          cfg.pet.loop = charState.loop.slice();
          cfg.pet.action_order = charState.action_order.slice();
          saveNow();
        });
      });
      const actList = scope.querySelector('#act-list');
      let dragEl = null;
      let hoverTimer = null, longTimer = null, hoverKey = null;
      const cancelHoverWait = () => {
        clearTimeout(hoverTimer); hoverTimer = null;
        clearTimeout(longTimer); longTimer = null;
      };
      const startHover = key => {
        if (dragEl) return;
        clearTimeout(hoverTimer);
        hoverTimer = setTimeout(() => {
          hoverTimer = null;
          if (dragEl) return;
          hoverKey = key;
          bridge.emit('panel-cmd', { cmd: 'preview-hover', action: key });
        }, HOVER_PREVIEW_DELAY);
      };
      const endHover = () => {
        cancelHoverWait();
        if (hoverKey) { hoverKey = null; bridge.emit('panel-cmd', { cmd: 'preview-end' }); }
      };
      endHoverPreview = endHover;

      scope.querySelectorAll('[data-preview]').forEach(el => {
        el.addEventListener('click', () => {
          cancelHoverWait();
          hoverKey = null;
          bridge.emit('panel-cmd', { cmd: 'preview', action: el.dataset.preview });
        });
      });
      // 停留预览：悬停动作项达到停留阈值后桌宠实时预览该动作，移开列表恢复；触屏长按等价
      if (actList) {
        actList.querySelectorAll('.list-item').forEach(item => {
          item.addEventListener('mouseenter', () => startHover(item.dataset.key));
          item.addEventListener('mouseleave', () => { clearTimeout(hoverTimer); hoverTimer = null; });
          item.addEventListener('pointerdown', ev => {
            if (ev.pointerType === 'mouse') return;
            if (ev.target.closest('input,button,.grip')) return;
            clearTimeout(longTimer);
            longTimer = setTimeout(() => {
              longTimer = null;
              if (dragEl) return;
              hoverKey = item.dataset.key;
              bridge.emit('panel-cmd', { cmd: 'preview-hover', action: hoverKey });
            }, 350);
          });
          item.addEventListener('pointerup', ev => {
            if (ev.pointerType === 'mouse') return;
            endHover();
          });
          item.addEventListener('pointercancel', endHover);
        });
        actList.addEventListener('mouseleave', endHover);
        actList.addEventListener('scroll', endHover, { passive: true });
      }
      const list = actList;
      if (!list) return;
      const items = () => Array.from(list.querySelectorAll('.list-item'));
      const onMove = ev => {
        if (!dragEl) return;
        ev.preventDefault();
        const y = ev.clientY;
        let before = null;
        for (const el of items()) {
          if (el === dragEl) continue;
          const r = el.getBoundingClientRect();
          if (y < r.top + r.height / 2) { before = el; break; }
        }
        if (before) {
          if (before !== dragEl.nextSibling) list.insertBefore(dragEl, before);
        } else if (list.lastElementChild !== dragEl) {
          list.appendChild(dragEl);
        }
      };
      const onUp = () => {
        if (!dragEl) return;
        dragEl.classList.remove('dragging');
        dragEl = null;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        const order = items().map(el => el.dataset.key);
        const set = new Set(charState.loop);
        const loop = order.filter(k => set.has(k));
        charState = setActiveCharState(cfg, activeChar, { action_order: order, loop });
        cfg.pet.action_order = charState.action_order.slice();
        cfg.pet.loop = charState.loop.slice();
        save();
      };
      list.querySelectorAll('.list-item').forEach(item => {
        const grip = item.querySelector('.grip') || item;
        grip.addEventListener('pointerdown', ev => {
          if (ev.button !== 0) return;
          endHover();
          dragEl = item;
          item.classList.add('dragging');
          window.addEventListener('pointermove', onMove, { passive: false });
          window.addEventListener('pointerup', onUp);
          window.addEventListener('pointercancel', onUp);
          ev.preventDefault();
        });
      });
    }
  };
}

// ---------------- 外观 ----------------
function renderLook() {
  const chars = registry.list();
  const isDazhuang = activeChar.builtin && activeChar.id === 'dazhuang';
  const variants = activeChar.variants && activeChar.variants.length
    ? activeChar.variants : [{ id: 'default', name: '默认', dir: '' }];
  return {
    html() {
      const p = cfg.pet;
      return `
      <div class="section">
        <div class="section-title">角色形象</div>
        <div class="char-cards">
          ${chars.map(c => {
            const cState = getActiveCharState(cfg, c);
            const avList = resolveAvatarUrls(c, cState.variant);
            const av = avList[0] || '';
            return `
            <div class="char-card ${c.id === activeChar.id ? 'active' : ''}" data-char="${esc(c.id)}">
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
          <button class="btn" id="btn-new-char">新建角色</button>
          <button class="btn ghost" id="btn-cal">角色助手</button>
          <button class="btn ghost" id="btn-char-dir">打开目录</button>
          ${!activeChar.builtin ? '<button class="btn" id="btn-rename-char">重命名角色</button><button class="btn danger" id="btn-del-char">删除当前角色</button>' : ''}
        </div>
        <div class="hint">支持标准角色包（含 character.json）或纯 PNG / GIF / WebP 图片文件夹自动识别导入，重名将自动避让。</div>` : ''}
        ${registry.errors.length ? `<div class="hint" style="color:#c93b3b">部分角色加载失败：${registry.errors.map(e => `${esc(e.id)}(${esc(e.error)})`).join('；')}</div>` : ''}
      </div>
      ${variants.length > 1 || isDazhuang ? `
      <div class="section">
        <div class="section-title">${isDazhuang ? '皮肤' : '形象变体'}</div>
        <div class="skin-cards">
          ${variants.map(v => {
            const thumbFile = isDazhuang
              ? 'e444b9ae.webp'
              : (activeChar.avatar || (activeChar.actions[0] && activeChar.actions[0].frames[0].file) || '');
            const thumbList = resolveAssetUrls(activeChar, v.id, thumbFile);
            const fallbackAv = resolveAvatarUrls(activeChar, v.id);
            for (const u of fallbackAv) if (!thumbList.includes(u)) thumbList.push(u);
            // 兜底：某套皮肤目录缺图时退回当前正在用的皮肤缩略图，绝不留空白卡片
            const liveThumb = resolveAssetUrls(activeChar, charState.variant, thumbFile)[0] || '';
            if (liveThumb && !thumbList.includes(liveThumb)) thumbList.push(liveThumb);
            const thumb = thumbList[0] || '';
            return `
            <div class="skin-card ${charState.variant === v.id ? 'active' : ''}" data-skin="${esc(v.id)}">
              <img src="${esc(thumb)}" data-fallbacks="${esc(JSON.stringify(thumbList))}" alt="">
              ${esc(v.name)}
            </div>`;
          }).join('')}
        </div>
      </div>` : ''}
      <div class="section">
        <div class="section-title">大小</div>
        ${bridge.isAndroid() ? '<div class="hint">安卓端的缩放统一在「首页 → 移动端」里调整。</div>'
          : scaleRow('look-scale') + '<div class="hint">也可以在桌宠上按住 Ctrl 滚动鼠标滚轮缩放（每个角色独立记忆大小）。</div>'}
      </div>`;
    },
    bind(scope) {
      scope.querySelectorAll('[data-char]').forEach(el => {
        el.addEventListener('click', () => {
          const id = el.dataset.char;
          if (cfg.pet.character === id) return;
          cfg.pet.character = id;
          syncActiveChar();
          saveNow();
          render();
        });
      });

      const switchToImported = async entry => {
        if (!entry || !entry.id) return;
        await registry.refresh();
        cfg.pet.character = entry.id;
        syncActiveChar();
        saveNow();
        await render();
        if (entry.notice) {
          toast(`已导入「${activeChar.name}」· ${entry.notice}`, 4200);
        } else {
          toast(`已导入角色「${activeChar.name}」`);
        }
      };

      const impDir = scope.querySelector('#btn-imp-dir');
      if (impDir) impDir.addEventListener('click', async () => {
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
        } catch (err) { toast('导入失败：' + err); }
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
      if (calBtn) calBtn.addEventListener('click', () => bridge.openCalibrator(activeChar.id));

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
              <label for="rc-name">新的角色名称（ID：${esc(activeChar.id)}）</label>
              <input class="input left" id="rc-name" value="${esc(activeChar.name)}" placeholder="请输入新的角色名称" autofocus>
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
              if (nextName === activeChar.name) { dlg.close('cancel'); return; }
              try {
                await bridge.renameCharacter(activeChar.id, nextName);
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
          bodyHtml: `<p style="margin:0;font-size:13px">确定删除自定义角色「<b>${esc(activeChar.name)}</b>」吗？该角色目录与素材将被永久移除。</p>`,
          footHtml: `
            <button type="button" class="btn ghost" id="dc-cancel" autofocus>取消</button>
            <button type="button" class="btn danger" id="dc-ok">确认删除</button>`,
          onMount(dlg) {
            dlg.querySelector('#dc-cancel').addEventListener('click', () => dlg.close('cancel'));
            dlg.querySelector('#dc-ok').addEventListener('click', async () => {
              try {
                const delId = activeChar.id;
                await bridge.deleteCharacter(delId);
                delete cfg.chars[delId];
                cfg.pet.character = 'dazhuang';
                dlg.close('ok');
                await registry.refresh();
                syncActiveChar();
                saveNow({ deleteCharId: delId });
                await render();
                toast('已删除角色');
              } catch (err) { toast('删除失败：' + err); }
            });
          }
        });
      });

      scope.querySelectorAll('[data-skin]').forEach(el => {
        el.addEventListener('click', () => {
          const v = el.dataset.skin;
          if (charState.variant === v) return;
          charState = setActiveCharState(cfg, activeChar, { variant: v });
          cfg.pet.skin = v;
          saveNow();
          render();
        });
      });
      bindScaleRow(scope, 'look-scale');
    }
  };
}

// ---------------- 提醒 ----------------
function renderRemind() {
  // 安卓悬浮窗不是 Activity，WebView 里的 datetime-local/time 原生选择器
  // 拿不到窗口 token，点击后不弹窗，导致“提醒时间没法设置”，这里改用纯文本输入
  const mob = bridge.isAndroid();
  const timeRow = mob
    ? `<div style="display:flex;gap:8px;margin-top:8px;align-items:center;flex-wrap:wrap">
        <input class="input" id="rem-time" type="text" inputmode="numeric"
          placeholder="HH:mm，留空=10分钟后" style="flex:1;min-width:130px">
        <label style="display:flex;align-items:center;gap:6px;font-size:12px;white-space:nowrap">
          <input type="checkbox" id="rem-daily"> 每日
        </label>
        <button class="btn primary" id="rem-add">添加</button>
      </div>
      <div style="display:flex;gap:6px;margin-top:6px;flex-wrap:wrap">
        <button class="btn" data-quick="10">10 分钟后</button>
        <button class="btn" data-quick="30">30 分钟后</button>
        <button class="btn" data-quick="60">1 小时后</button>
        <button class="btn" data-quick="2100">今晚 21:00</button>
      </div>`
    : `<div style="display:flex;gap:8px;margin-top:8px;align-items:center">
          <input class="input" type="datetime-local" id="rem-due" value="${defaultTimeValue()}" style="flex:1">
          <label style="display:flex;align-items:center;gap:6px;font-size:12px;white-space:nowrap">
            <input type="checkbox" id="rem-daily"> 每日
          </label>
          <button class="btn primary" id="rem-add">添加</button>
        </div>`;
  return {
    html() {
      const list = cfg.reminders.slice().sort((a, b) => a.due - b.due);
      return `
      <div class="section">
        <div class="section-title">新建提醒</div>
        <textarea class="input" id="rem-text" placeholder="提醒内容，例如：起来喝水">${esc(remindPrefill)}</textarea>
        ${timeRow}
      </div>
      <div class="section">
        <div class="section-title">提醒列表</div>
        <div class="list" id="rem-list">
          ${list.length ? list.map(r => `
            <div class="list-item">
              <div class="grow" title="${esc(r.text)}">${esc(r.text)}</div>
              ${r.daily ? '<span class="chip">每日</span>' : ''}
              <span style="font-size:11px;color:#64748b;white-space:nowrap">${fmtDue(r.due)}</span>
              <button class="icon-btn" data-del="${r.id}" title="删除">✕</button>
            </div>`).join('') : '<div class="hint">暂无提醒。到点后大壮会举牌提醒，超时会扔袜子。</div>'}
        </div>
      </div>`;
    },
    bind(scope) {
      briefly(scope, 'remind');
      if (mob) {
        scope.querySelectorAll('[data-quick]').forEach(el => {
          el.addEventListener('click', () => {
            const q = el.dataset.quick;
            const input = scope.querySelector('#rem-time');
            if (q === '2100') { input.value = '21:00'; return; }
            const d = new Date(Date.now() + Number(q) * 60000);
            const p = n => String(n).padStart(2, '0');
            input.value = `${p(d.getHours())}:${p(d.getMinutes())}`;
          });
        });
      }
      scope.querySelector('#rem-add').addEventListener('click', () => {
        const text = scope.querySelector('#rem-text').value.trim();
        const daily = scope.querySelector('#rem-daily').checked;
        if (!text) return toast('请填写提醒内容');
        let due;
        if (mob) {
          const v = scope.querySelector('#rem-time').value.trim();
          due = v ? parseTimeText(v) : Date.now() / 1000 + 600;
          if (!Number.isFinite(due)) return toast('时间请写成 10:30 这样');
        } else {
          const dueStr = scope.querySelector('#rem-due').value;
          due = dueStr ? Date.parse(dueStr) / 1000 : NaN;
          if (!Number.isFinite(due)) return toast('请选择提醒时间');
        }
        addReminder(text, due, daily);
        remindPrefill = '';
        saveNow({ reminders: true }).then(render);
      });
      scope.querySelectorAll('[data-del]').forEach(el => {
        el.addEventListener('click', () => {
          cfg.reminders = cfg.reminders.filter(r => r.id !== el.dataset.del);
          saveNow({ reminders: true }).then(render);
        });
      });
    }
  };
}

function briefly(scope, pageName) {
  // 占位：为提醒页预留滚动位置等行为
  if (pageName === 'remind') {
    const ta = scope.querySelector('#rem-text');
    if (ta) ta.scrollIntoView({ block: 'nearest' });
  }
}

function parseTimeText(s) {
  const now = new Date();
  const m = String(s).match(/^(\d{1,2}):(\d{2})$/);
  if (m) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(),
      Number(m[1]), Number(m[2]), 0, 0);
    if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
    return d.getTime() / 1000;
  }
  const full = String(s).match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})$/);
  if (full) {
    const d = new Date(Number(full[1]), Number(full[2]) - 1, Number(full[3]),
      Number(full[4]), Number(full[5]), 0, 0);
    return d.getTime() / 1000;
  }
  return NaN;
}

function addReminder(text, due, daily) {
  // 换行保留（serializeConfig 负责 ini 转义，S13），只统一 CRLF 并截断
  const clean = String(text).replace(/\r\n?/g, '\n').slice(0, 200);
  cfg.reminders.push({
    id: 'r' + cfg.nextRemindId++, due, text: clean, daily: !!daily
  });
  cfg.reminders.sort((a, b) => a.due - b.due);
}

// ---------------- 圆环快捷菜单 ----------------
function renderRing() {
  const KIND_LABEL = { file: '文件', dir: '文件夹', url: '网址' };
  return {
    html() {
      const list = cfg.ring || [];
      const rows = list.length ? list.map((it, i) => `
        <div class="row">
          <div class="grow">
            <div class="label">${esc(it.name || it.path)}</div>
            <div class="desc">${esc(KIND_LABEL[it.kind] || '文件')} · ${esc(it.path)}</div>
          </div>
          <button class="icon-btn" data-rename="${i}" title="自定义名称">✎</button>
          <button class="icon-btn" data-del="${i}" title="删除">✕</button>
        </div>`).join('') : '<div class="hint">还没有快捷方式。点下面的按钮添加，按住桌宠后在圆环里选中即可打开。</div>';
      return `
      <div class="section setting-group" id="ring-section">
        <div class="section-title">圆环快捷菜单</div>
        <div class="row"><div class="grow"><div class="label">按住出现圆环菜单</div><div class="desc">按住角色约 0.35 秒出现圆环，拖到扇区松手即打开；拖到中心或「添加」回到本处</div></div>${switchHtml(!!cfg.pet.ring_menu, 'ring_menu')}</div>
        <div class="hint">提示：开启后需要先按住角色不动约 0.35 秒再拖动选择扇区；若直接拖动角色不会触发圆环。</div>
        ${rows}
        <div class="btn-row">
          <button class="btn" id="ring-add-file">＋ 文件</button>
          <button class="btn" id="ring-add-dir">＋ 文件夹</button>
          <button class="btn" id="ring-add-url">＋ 网址</button>
        </div>
        <div class="hint">最多 7 个快捷方式，另有一个「添加」扇区。${bridge.isAndroid() ? '移动端目前支持网址快捷方式，本地文件/文件夹请使用桌面端配置。' : ''}</div>
      </div>`;
    },
    bind(scope) {
      bindSwitches(scope, (tag, val) => {
        cfg.pet[tag] = val ? 1 : 0;
        scheduleSave();
      });
      const add = async (kind) => {
        if ((cfg.ring || []).length >= 7) {
          toast('最多 7 个快捷方式');
          return;
        }
        let path = '';
        let name = '';
        if (kind === 'url') {
          const v = await askText({
            title: '添加快捷网址',
            label: '网址（支持 https:// 、直接写域名也行）',
            placeholder: 'https://example.com',
            value: 'https://'
          });
          if (!v || !v.trim()) return;
          path = v.trim();
          if (!/^[a-z][a-z0-9+.-]*:/i.test(path)) path = 'https://' + path;
          // 只填了 "https://" 这种空壳地址时不要造出一条没有名字的空快捷方式
          let parsedUrl = null;
          try { parsedUrl = new URL(path); } catch (_) { parsedUrl = null; }
          if (!parsedUrl || !['http:', 'https:'].includes(parsedUrl.protocol) || !parsedUrl.hostname) {
            toast('网址不完整，需要填上有效域名');
            return;
          }
          name = parsedUrl.hostname || '网址';
        } else {
          if (bridge.isAndroid()) {
            toast('移动端暂不支持选择本地文件，可先添加快捷网址');
            return;
          }
          const picked = await bridge.pickPath(kind);
          if (!picked) return;
          path = picked;
          name = picked.replace(/^.*[\\/]/, '');
        }
        const customName = await askText({
          title: '自定义显示名称',
          label: '圆环扇区上显示的名称（留空则使用默认名）',
          placeholder: name || '快捷方式',
          value: name || ''
        });
        if (customName === null) return;
        const finalName = customName.trim() || name;
        if (!cfg.ring) cfg.ring = [];
        if (cfg.ring.length >= 7) {
          toast('最多 7 个快捷方式');
          return;
        }
        // 路径/名称剔除控制字符（含换行），防写坏 ini（S13，serialize 另有转义兜底）
        cfg.ring.push({
          kind,
          path: path.replace(/[\u0000-\u001f\u007f]/g, ''),
          name: finalName.replace(/[\u0000-\u001f\u007f]/g, '')
        });
        await saveNow({ ring: true });
        render();
      };
      scope.querySelector('#ring-add-file').addEventListener('click', () => add('file'));
      scope.querySelector('#ring-add-dir').addEventListener('click', () => add('dir'));
      scope.querySelector('#ring-add-url').addEventListener('click', () => add('url'));
      scope.querySelectorAll('[data-rename]').forEach(btn => {
        btn.addEventListener('click', async () => {
          const i = Number(btn.dataset.rename);
          const item = cfg.ring && cfg.ring[i];
          if (!item) return;
          const next = await askText({
            title: '修改快捷方式名称',
            label: `路径：${item.path}`,
            placeholder: '输入圆环上显示的自定义名称',
            value: item.name || ''
          });
          if (next === null) return;
          const clean = next.replace(/[\u0000-\u001f\u007f]/g, '').trim();
          item.name = clean || (item.kind === 'url'
            ? item.path.replace(/^https?:\/\//i, '').replace(/\/.*$/, '')
            : item.path.replace(/^.*[\\/]/, '')) || item.path;
          await saveNow({ ring: true });
          render();
        });
      });
      scope.querySelectorAll('[data-del]').forEach(btn => {
        btn.addEventListener('click', async () => {
          const i = Number(btn.dataset.del);
          cfg.ring.splice(i, 1);
          await saveNow({ ring: true });
          render();
        });
      });
    }
  };
}

// ---------------- 设置 ----------------
function renderSetup() {
  const mobile = bridge.isAndroid();
  const ringView = renderRing();
  return {
    html() {
      const p = cfg.pet;
      const v = bridge.version();
      return `
      ${mobile ? '' : `
      <div class="section setting-group">
        <div class="section-title">交互与显示</div>
        <div class="row"><div class="grow"><div class="label">右键菜单</div><div class="desc">右键角色打开本设置面板</div></div>${switchHtml(p.right_click !== 0, 'right_click')}</div>
        <div class="row"><div class="grow"><div class="label">吸附窗口</div><div class="desc">坐到前台窗口上边缘并跟随移动，关闭则固定在原地</div></div>${switchHtml(!!p.follow, 'follow')}</div>
        <div class="row"><div class="grow"><div class="label">任务栏遮挡保护</div><div class="desc">桌宠与任务栏重叠时始终压在任务栏之上</div></div>${switchHtml(p.taskbar_guard !== 0, 'taskbar_guard')}</div>
        <div class="row"><div class="grow"><div class="label">全屏置顶</div><div class="desc">置于所有应用（含全屏与任务栏）之上，重刷频率加快</div></div>${switchHtml(p.pin_topmost !== 0, 'pin_topmost')}</div>
        <div class="row"><div class="grow"><div class="label">贴边偷看</div><div class="desc">靠近屏幕四边时半露头偷偷眨眼，点击或拖出即恢复</div></div>${switchHtml(!!p.snap_edge, 'snap_edge')}</div>
        <div class="row"><div class="grow"><div class="label">多只大壮</div><div class="desc">同屏显示的总数量（1 = 仅当前本体，2~6 = 额外放出同伴且带碰撞）</div></div>
          <div class="seg" id="inst-seg">
            ${[1, 2, 3, 4, 5, 6].map(n => `<button data-n="${n}" class="${(p.instances | 0) + 1 === n ? 'active' : ''}">${n}</button>`).join('')}
          </div>
        </div>
      </div>
      <div class="section setting-group">
        <div class="section-title">陪伴与趣味互动</div>
        <div class="row"><div class="grow"><div class="label">键盘监听</div><div class="desc">敲键盘时切换打字互动（关闭可降低 CPU 占用）</div></div>${switchHtml(p.key_log !== 0, 'key_log')}</div>
        <div class="row"><div class="grow"><div class="label">听歌检测</div><div class="desc">扬声器播放声音时自动戴耳机（仅 Windows）</div></div>${switchHtml(!!p.music, 'music')}</div>
        <div class="row"><div class="grow"><div class="label">剪贴板提醒</div><div class="desc">复制文字后点击角色快速添加提醒</div></div>${switchHtml(!!p.clip, 'clip')}</div>
        <div class="row"><div class="grow"><div class="label">犯困冒 Z</div><div class="desc">犯困、打盹时头顶飘出 Z 气泡</div></div>${switchHtml(p.zzz !== 0, 'zzz')}</div>
        <div class="row"><div class="grow"><div class="label">围观新建文件夹</div><div class="desc">桌面新建文件夹时偷偷传送过来围观（支持 OneDrive 重定向桌面）</div></div>${switchHtml(!!p.peek_folder, 'peek_folder')}</div>
        <div class="row"><div class="grow"><div class="label">桌面右键召唤大壮</div><div class="desc">文件/桌面右键出现「召唤大壮」纸飞机演出（Win11 中位于右键菜单「显示更多选项」内，不删真实文件）</div></div>${switchHtml(!!p.summon_menu, 'summon_menu')}</div>
      </div>
      <div class="section setting-group">
        <div class="section-title">快捷键与截图</div>
        <div class="row"><div class="grow"><div class="label">显示 / 隐藏桌宠</div>
          <div class="desc">点击「修改」后按下新组合键</div></div>
          <input class="input" id="hotkey" readonly value="${esc(p.hide_key)}" style="width:126px">
          <button class="btn" id="hotkey-cap">${captureHotkey ? '请按组合键' : '修改'}</button>
        </div>
        <div class="row"><div class="grow"><div class="label">启用截图功能</div>
          <div class="desc">默认关闭；开启后可使用截图快捷键与「立即截图」</div></div>${switchHtml(!!p.shot_enabled, 'shot_enabled')}</div>
        <div class="row" id="shot-key-row" style="opacity:${p.shot_enabled ? 1 : 0.52}"><div class="grow"><div class="label">截图快捷键</div>
          <div class="desc">框选、标注、文字、马赛克与自定义保存路径</div></div>
          <input class="input" id="shotkey" readonly value="${esc(p.shot_key || 'Ctrl+Alt+S')}" style="width:126px">
          <button class="btn" id="shotkey-cap" ${p.shot_enabled ? '' : 'disabled'}>修改</button>
          <button class="btn primary" id="shot-now" ${p.shot_enabled ? '' : 'disabled'}>立即截图</button>
        </div>
      </div>`}
      ${ringView.html()}
      <div class="section setting-group">
        <div class="section-title">系统与配置</div>
        ${mobile ? '' : `<div class="row"><div class="grow"><div class="label">开机自启</div><div class="desc">登录系统后自动启动桌宠</div></div>${switchHtml(!!p.autostart, 'autostart')}</div>`}
        <div class="row"><div class="grow"><div class="label">配置文件</div>
          <div class="desc">所有设置、统计与提醒统一保存在单个 <code>pet.ini</code> 中，可直接拷贝迁移。</div></div>
        </div>
      </div>
      <div class="section setting-group">
        <div class="section-title">在线更新与网络</div>
        <div class="row"><div class="grow">
          <div class="label">当前版本 v${esc(v)}</div>
          <div class="desc" id="up-status">${esc(updateState || '点击右侧按钮检查是否有新版本')}</div>
        </div>
          <button class="btn primary" id="up-check" ${updateBusy ? 'disabled' : ''}>检查更新</button>
        </div>
        <div class="progress" id="up-progress" style="display:${updateProgressVisible ? 'block' : 'none'}">
          <i id="up-bar" style="width:${updateProgressPct}%"></i>
        </div>
        <div id="up-actions" style="display:flex;gap:8px;margin-top:8px">${updateInfo ? `<button class="btn primary" id="up-dl" ${updateBusy ? 'disabled' : ''}>下载并安装</button><button class="btn ghost" id="up-note">更新说明</button>` : ''}</div>
        <div class="row"><div class="grow"><div class="label">检查测试版更新</div>
          <div class="desc">开启后检查开发测试仓库最新测试版；关闭则仅检查正式版</div></div>${switchHtml(!!p.beta_update, 'beta_update')}</div>
        <div class="row"><div class="grow"><div class="label">网络代理</div>
          <div class="desc">控制检查更新与下载时是否跟随系统代理或指定代理</div></div>
          <select class="select proxy-select" id="proxy-mode">
            <option value="system" ${(p.proxy_mode || 'system') === 'system' ? 'selected' : ''}>跟随系统代理</option>
            <option value="direct" ${p.proxy_mode === 'direct' ? 'selected' : ''}>直连（不用代理）</option>
            <option value="custom" ${p.proxy_mode === 'custom' ? 'selected' : ''}>自定义代理</option>
          </select>
        </div>
        <div class="row" id="proxy-url-row" style="display:${p.proxy_mode === 'custom' ? 'flex' : 'none'}"><div class="grow">
          <div class="label">代理地址</div>
          <div class="desc">支持 http://、socks5://、socks5h://（含 host:port）</div></div>
          <input class="input proxy-input" id="proxy-url" placeholder="http://127.0.0.1:7890" value="${esc(p.proxy_url || '')}">
        </div>
      </div>`;
    },
    bind(scope) {
      const ringEl = scope.querySelector('#ring-section');
      if (ringEl) {
        ringView.bind(ringEl);
        if (scrollToRingAfterRender) {
          scrollToRingAfterRender = false;
          setTimeout(() => ringEl.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
        }
      }
      bindSwitches(scope, (tag, val) => {
        cfg.pet[tag] = val ? 1 : 0;
        if (tag === 'shot_enabled') {
          const on = !!cfg.pet.shot_enabled;
          const row = scope.querySelector('#shot-key-row');
          const capBtn = scope.querySelector('#shotkey-cap');
          const shotBtn = scope.querySelector('#shot-now');
          if (row) row.style.opacity = on ? '1' : '0.52';
          if (capBtn) capBtn.disabled = !on;
          if (shotBtn) shotBtn.disabled = !on;
          if (!on && captureHotkey) {
            cancelHotkeyCapture();
            if (capBtn) capBtn.textContent = '修改';
          }
        }
        scheduleSave();
      }, '#ring-section');
      const seg = scope.querySelector('#inst-seg');
      if (seg) {
        seg.querySelectorAll('button').forEach(btn => {
          btn.addEventListener('click', () => {
            const n = Math.max(1, Number(btn.dataset.n) || 1);
            cfg.pet.instances = Math.max(0, Math.min(5, n - 1));
            seg.querySelectorAll('button').forEach(b => b.classList.toggle('active', b === btn));
            save();
          });
        });
      }
      const wireUpdateActions = act => {
        if (!act || !updateInfo) return;
        const note = (updateInfo.notes || '').trim();
        const noteBtn = act.querySelector('#up-note');
        const dlBtn = act.querySelector('#up-dl');
        if (noteBtn) {
          noteBtn.addEventListener('click', () => {
            openModalDialog({
              title: `v${esc(updateInfo.version || '')} 更新说明`,
              bodyHtml: `<pre style="margin:0;white-space:pre-wrap;word-break:break-word;font-family:inherit;font-size:12.5px;line-height:1.6">${esc(note || '该版本没有更新说明')}</pre>`,
              footHtml: '<button type="button" class="btn primary" id="note-ok" autofocus>知道了</button>',
              onMount(dlg) {
                dlg.querySelector('#note-ok').addEventListener('click', () => dlg.close('ok'));
              }
            });
          });
        }
        if (dlBtn) {
          dlBtn.addEventListener('click', async () => {
            if (updateBusy) return;
            setUpdateBusy(true);
            installStartedFor = '';
            updateProgressVisible = true;
            const bEl = document.getElementById('up-progress');
            if (bEl) bEl.style.display = 'block';
            setUpdateStatus('正在下载…');
            try {
              if (savePending) await save(); else await saveChain;
              const res = await bridge.downloadUpdate();
              if (typeof res === 'string' && /[\\/]/.test(res)) {
                await handleDownloadDone(res);
              } else if (res === 'busy') {
                setUpdateStatus('更新正在下载中，请勿重复点击');
              }
            } catch (e) {
              setUpdateBusy(false);
              updateProgressVisible = false;
              const bEl2 = document.getElementById('up-progress');
              if (bEl2) bEl2.style.display = 'none';
              setUpdateStatus('下载失败：' + (e && e.message ? e.message : e));
            }
          });
        }
      };
      const proxyModeEl = scope.querySelector('#proxy-mode');
      const proxyUrlRow = scope.querySelector('#proxy-url-row');
      const proxyUrlEl = scope.querySelector('#proxy-url');
      const validProxyUrl = raw => {
        const v = String(raw || '').trim();
        if (!v) return false;
        try {
          const u = new URL(v);
          return ['http:', 'socks5:', 'socks5h:'].includes(u.protocol) && !!u.hostname;
        } catch (_) {
          return false;
        }
      };
      if (proxyModeEl) {
        proxyModeEl.addEventListener('change', () => {
          cfg.pet.proxy_mode = proxyModeEl.value;
          if (proxyUrlRow) proxyUrlRow.style.display = cfg.pet.proxy_mode === 'custom' ? 'flex' : 'none';
          scheduleSave();
        });
      }
      if (proxyUrlEl) {
        const onProxyUrl = isChange => {
          const val = proxyUrlEl.value.trim();
          cfg.pet.proxy_url = val;
          if (isChange && cfg.pet.proxy_mode === 'custom' && val && !validProxyUrl(val)) {
            toast('代理地址格式无效，请使用 http://host:port 或 socks5h://host:port', 2600);
          }
          scheduleSave();
        };
        proxyUrlEl.addEventListener('input', () => onProxyUrl(false));
        proxyUrlEl.addEventListener('change', () => onProxyUrl(true));
      }
      wireUpdateActions(scope.querySelector('#up-actions'));
      scope.querySelector('#up-check').addEventListener('click', async () => {
        if (updateBusy) return; // 单飞：检查/下载中重复点击直接忽略（S8）
        if (cfg.pet.proxy_mode === 'custom' && !validProxyUrl(cfg.pet.proxy_url)) {
          toast('请先填写有效的代理地址（http:// 或 socks5://）', 2400);
          return;
        }
        setUpdateBusy(true);
        try {
          // 先落盘再检查：beta_update 等开关还在 350ms 防抖里时不能走旧通道（M21）
          if (savePending) await save(); else await saveChain;
          updateProgressPct = 0;
          updateProgressVisible = true;
          setUpdateStatus('正在检查更新…');
          const barEl = document.getElementById('up-progress');
          if (barEl) barEl.style.display = 'block';
          const actEl = document.getElementById('up-actions');
          if (actEl) actEl.innerHTML = '';
          const info = await bridge.checkUpdate();
          // Android 检查失败返回 {error}（M25）：当检查失败显示，不得误报最新/新版本
          if (info && info.error) throw new Error(info.error);
          updateInfo = info;
          if (!info) {
            updateProgressVisible = false;
            setUpdateStatus('已是最新版本');
            const b = document.getElementById('up-progress');
            if (b) b.style.display = 'none';
            return;
          }
          updateProgressVisible = false;
          const b0 = document.getElementById('up-progress');
          if (b0) b0.style.display = 'none';
          setUpdateStatus(`发现新版本 v${info.version}`);
          const act = document.getElementById('up-actions');
          if (!act) return; // 已切页：状态已记 updateState，回设置页可见
          act.innerHTML = `
            <button class="btn primary" id="up-dl">下载并安装</button>
            <button class="btn ghost" id="up-note">更新说明</button>`;
          wireUpdateActions(act);
        } catch (e) {
          updateProgressVisible = false;
          setUpdateStatus('检查失败：' + (e && e.message ? e.message : e));
          const b = document.getElementById('up-progress');
          if (b) b.style.display = 'none';
        } finally {
          setUpdateBusy(false);
        }
      });
      const hk = scope.querySelector('#hotkey');
      const cap = scope.querySelector('#hotkey-cap');
      if (hk && cap) cap.addEventListener('click', () => {
        cancelHotkeyCapture();
        captureHotkey = true;
        cap.textContent = '请按组合键…';
        const onKey = async e => {
          e.preventDefault();
          e.stopPropagation();
          if (e.key === 'Escape') {
            cancelHotkeyCapture();
            cap.textContent = '修改';
            return;
          }
          const { mods, name } = normalizeHotkey(e);
          if (!name) return;
          if (!mods.length) {
            toast('请至少包含一个修饰键');
            return;
          }
          const accel = [...mods, name].join('+');
          if (accel === cfg.pet.shot_key) {
            toast('与截图快捷键相同，请换一个组合');
            return;
          }
          cancelHotkeyCapture();
          cap.textContent = '修改';
          const prev = cfg.pet.hide_key;
          const ok = await bridge.registerHotkey(accel);
          if (!ok) {
            hk.value = prev;
            toast('快捷键注册失败，可能已被系统或其它软件占用');
            return;
          }
          hk.value = accel;
          cfg.pet.hide_key = accel;
          save();
          toast('快捷键已更新：' + accel);
        };
        hotkeyHandler = onKey;
        document.addEventListener('keydown', onKey, true);
      });
      const sk = scope.querySelector('#shotkey');
      const scap = scope.querySelector('#shotkey-cap');
      const nowBtn = scope.querySelector('#shot-now');
      if (nowBtn) nowBtn.addEventListener('click', () => {
        if (!cfg.pet.shot_enabled) return;
        bridge.closePanel();
        setTimeout(() => bridge.startShot(), 260);
      });
      if (sk && scap) scap.addEventListener('click', () => {
        cancelHotkeyCapture();
        captureHotkey = true;
        scap.textContent = '请按组合键…';
        const onKey = async e => {
          e.preventDefault();
          e.stopPropagation();
          if (e.key === 'Escape') {
            cancelHotkeyCapture();
            scap.textContent = '修改';
            return;
          }
          const { mods, name } = normalizeHotkey(e);
          if (!name) return;
          if (!mods.length) {
            toast('请至少包含一个修饰键');
            return;
          }
          const accel = [...mods, name].join('+');
          if (accel === cfg.pet.hide_key) {
            toast('与显示/隐藏快捷键相同，请换一个组合');
            return;
          }
          cancelHotkeyCapture();
          scap.textContent = '修改';
          const prev = cfg.pet.shot_key;
          const ok = await bridge.registerShotHotkey(accel);
          if (!ok) {
            sk.value = prev;
            toast('快捷键注册失败，可能已被系统或其它软件占用');
            return;
          }
          sk.value = accel;
          cfg.pet.shot_key = accel;
          save();
          toast('截图快捷键已更新：' + accel);
        };
        hotkeyHandler = onKey;
        document.addEventListener('keydown', onKey, true);
      });
    }
  };
}

// ---------------- 帮助 ----------------
function renderHelp() {
  if (bridge.isAndroid()) {
    return {
      html() {
        return `
        <div class="section">
          <div class="section-title">基础操作</div>
          <div class="list">
            <div class="list-item"><div class="grow"><b>单击角色</b>：摸头互动，不会误触发拎起动作。</div></div>
            <div class="list-item"><div class="grow"><b>按住拖动</b>：拎起角色并跟随手指移动，拖拽时有摇晃单摆、头晕星星和 360° 旋转效果；松手后落地带轻微回弹与翻滚，快速甩动会扔出去。</div></div>
            <div class="list-item"><div class="grow"><b>打开设置</b>：在应用首页切换到「设置」页，或在桌宠上按住约 3 秒打开设置页；设置页打开时桌宠依然正常显示，也可以直接拖动。</div></div>
            <div class="list-item"><div class="grow"><b>双击角色</b>：立即取消当前提醒和扔袜子动画。</div></div>
            <div class="list-item"><div class="grow"><b>调整大小</b>：在应用首页拖动「桌宠大小」滑杆实时调整；也可在设置页「外观」里拖动滑杆。</div></div>
            <div class="list-item"><div class="grow"><b>叫回桌宠</b>：在设置页「首页」点击「把大壮叫回来」，或在应用首页点击「启动悬浮桌宠」即可重新显示。</div></div>
          </div>
        </div>
        <div class="section">
          <div class="section-title">外观与自定义角色</div>
          <div class="list">
            <div class="list-item"><div class="grow"><b>内置服装</b>：内置 9 套大壮服装，在「外观」页点击卡片即可实时换装。</div></div>
            <div class="list-item"><div class="grow"><b>导入角色</b>：支持导入 .zip 或 .deskboy 角色包，也可以在已安装角色之间切换。</div></div>
            <div class="list-item"><div class="grow"><b>动作与绑定</b>：支持编辑并热保存原装大壮及自定义角色；原装支持一键恢复默认；可以增删动作并绑定交互事件，包括日常、拎起、抛飞、落地、打字、悬停、听歌、举牌、投掷。</div></div>
            <div class="list-item"><div class="grow"><b>动作编排与预览</b>：支持勾选日常循环动作、拖动把手排序以及顺序或随机播放；点击动作项可立即预览，长按动作项约 0.35 秒可持续循环预览，预览期间暂停后台自动切换，松手恢复。</div></div>
            <div class="list-item"><div class="grow"><b>角色助手</b>：支持校准画布基准线、着地锚点、拎起抓点，拖动旋转与缩放的微动区域（左右摆、点头、旋转、呼吸）以及眨眼眼框；支持替换当前帧图片、向当前动作导入多帧、导出当前帧 PNG、智能去底抠图与笔刷修边，全程支持撤销与重做及 ZIP、JSON 导出。</div></div>
          </div>
        </div>
        <div class="section">
          <div class="section-title">提醒与互动</div>
          <div class="list">
            <div class="list-item"><div class="grow"><b>定时提醒</b>：在「提醒」页添加一次性或每日提醒，到点先举牌展示文字，随后触发扔袜子互动动画。</div></div>
            <div class="list-item"><div class="grow"><b>剪贴板提醒</b>：在「首页」开启剪贴板开关后，复制内容再点一下桌宠即可快速添加提醒。</div></div>
            <div class="list-item"><div class="grow"><b>听歌检测</b>：在「首页」开启听歌检测后，系统媒体播放音乐时大壮会自动戴上耳机并飘出音符。</div></div>
            <div class="list-item"><div class="grow"><b>其他开关</b>：顺序播放、记住位置、犯困冒 Z 等开关可在「首页」按需开启。</div></div>
          </div>
        </div>
        <div class="section">
          <div class="section-title">设置、数据与在线更新</div>
          <div class="list">
            <div class="list-item"><div class="grow"><b>配置文件</b>：所有设置、统计与提醒统一保存在单个 pet.ini 中，可在应用内导出或迁移。</div></div>
            <div class="list-item"><div class="grow"><b>在线更新</b>：在「设置」页点击「检查更新」获取新版，打开「检查测试版更新」可接收测试版；支持跟随系统代理、直连或自定义代理；安装包下载后强制校验 SHA256，校验通过后自动启动安装。</div></div>
            <div class="list-item"><div class="grow"><b>权限说明</b>：需要「悬浮窗权限」才能显示桌宠，需要「安装未知应用」权限才能自动更新；如果桌宠被系统清理，可在应用首页重新启动悬浮桌宠。</div></div>
          </div>
        </div>
        <div class="section">
          <div class="section-title">常见问题</div>
          <div class="list">
            <div class="list-item"><div class="grow"><b>桌宠拖不动怎么办？</b>桌宠在任何时候都会保持正常显示且可拖动，包括设置页打开时；如果仍无法拖动，请在应用首页点击「启动悬浮桌宠」重新拉起。</div></div>
            <div class="list-item"><div class="grow"><b>找不到桌宠了？</b>打开应用首页，点击「启动悬浮桌宠」或「把大壮叫回来」。</div></div>
            <div class="list-item"><div class="grow"><b>设置没有生效？</b>重新打开设置页会重新读取配置；如果提示保存失败，请检查存储权限后重试。</div></div>
            <div class="list-item"><div class="grow"><b>移动端支持哪些功能？</b>支持动作展示、拖拽摇晃与抛飞物理、缩放、换肤、自定义角色、动作编排、定时提醒、剪贴板提醒、听歌检测和在线更新。</div></div>
          </div>
        </div>`;
      },
      bind() {}
    };
  }
  const hideKey = (cfg && cfg.pet && cfg.pet.hide_key) || '未设置';
  const shotKey = (cfg && cfg.pet && cfg.pet.shot_key) || 'Ctrl+Alt+S';
  const shotOn = !!(cfg && cfg.pet && cfg.pet.shot_enabled);
  const ringOn = !!(cfg && cfg.pet && cfg.pet.ring_menu);
  const mobile = bridge.isAndroid();
  return {
    html() {
      return `
      <div class="section">
        <div class="section-title">基础互动</div>
        <div class="list">
          <div class="list-item"><div class="grow"><b>单击 / 拖拽</b>：点击角色不会误切动作；按住拖动会进入拎起摆动（带摇晃单摆与头晕星星，支持 360° 旋转），松手可吸附窗口 / 任务栏或快速甩出，落地后带轻微回弹与翻滚</div></div>
          <div class="list-item"><div class="grow"><b>长按圆环</b>：开启圆环菜单后，按住角色约 0.35 秒（保持不动）呼出径向菜单，拖到扇区松手即可打开对应快捷方式；拖到中心「设置」或「添加」扇区松手打开设置页；继续按住约 3 秒可直接打开设置面板</div></div>
          <div class="list-item"><div class="grow"><b>打开设置面板</b>：${mobile ? '点击应用首页或长按角色 3 秒打开设置页' : '右键角色快速打开设置面板（可在「首页」关闭右键打开，避免与系统操作冲突）'}；双击角色可立即取消当前提醒与飞袜动画</div></div>
          <div class="list-item"><div class="grow"><b>悬停互动</b>：${mobile ? '手指按住动作项约 0.35 秒可预览该动作' : '鼠标悬停角色 2 秒触发互动动作（默认害羞挠头）；鼠标在动作项停留 0.6 秒持续循环预览并暂停后台自动切换，移开恢复'}；双击角色可立即取消提醒</div></div>
          <div class="list-item"><div class="grow"><b>缩放大小</b>：${mobile ? '在「首页 → 桌宠大小」或设置页「外观」拖动滑杆实时调整' : 'Ctrl + 滚轮以当前位置为中心自由缩放桌宠体型；也可在设置页「外观」拖动滑杆'}</div></div>
          <div class="list-item"><div class="grow"><b>隐藏与叫回</b>：${mobile ? '设置页「首页」可隐藏桌宠或把大壮叫回屏幕；也可在应用首页「启动悬浮桌宠」重新显示' : `快捷键（当前：${esc(hideKey)}）一键隐藏/显示，系统托盘可「叫回大壮」并调整同屏多只大壮（1~6 只）碰撞互动`}</div></div>
        </div>
      </div>
      <div class="section">
        <div class="section-title">外观与自定义角色</div>
        <div class="list">
          <div class="list-item"><div class="grow"><b>内置外观</b>：内置 9 套大壮服装（含黑袜/白袜、夏装等），在「外观」页点击卡片即可实时换装</div></div>
          <div class="list-item"><div class="grow"><b>导入角色</b>：${mobile ? '支持导入 .zip / .deskboy 角色包或从已安装角色切换' : '可导入本地角色文件夹、.zip / .deskboy 角色包，或创建全新自定义角色'}</div></div>
          <div class="list-item"><div class="grow"><b>动作与绑定</b>：支持编辑并热保存原装大壮及自定义角色；原装支持一键恢复默认；可增删动作并绑定交互事件（日常 / 拎起 / 抛飞 / 落地 / 打字 / 悬停 / 听歌 / 举牌 / 投掷）</div></div>
          <div class="list-item"><div class="grow"><b>动作编排与预览</b>：支持勾选日常循环动作、拖动把手排序及「顺序 / 随机」播放；点击动作项可立即预览，${mobile ? '长按动作项 0.35 秒可持续预览' : '悬停动作项 0.6 秒持续循环预览'}，后台自动切换会暂停，移开恢复</div></div>
          <div class="list-item"><div class="grow"><b>角色助手（编辑与制作）</b>：支持校准画布基准线、着地锚点、拎起抓点，拖动旋转与缩放的微动区域（左右摆 / 点头 / 旋转 / 呼吸）与眨眼眼框；支持替换当前帧图片、向当前动作导入多帧、导出当前帧 PNG、智能去底抠图与笔刷修边，全程支持${mobile ? '撤销 / 重做' : ' Ctrl+Z / Ctrl+Y 撤销与重做'}及 ZIP / JSON 导出</div></div>
        </div>
      </div>
      <div class="section">
        <div class="section-title">提醒与圆环快捷菜单</div>
        <div class="list">
          <div class="list-item"><div class="grow"><b>定时提醒</b>：在「提醒」页添加一次性或每日提醒，到点先举牌展示文字，随后触发扔袜子互动动画；${mobile ? '剪贴板提醒可在「首页」开关，复制内容后点桌宠即可快速加提醒' : '桌面端复制内容后点角色即可加提醒'}</div></div>
          <div class="list-item"><div class="grow"><b>圆环菜单（当前：${ringOn ? '已开启' : '默认关闭'}）</b>：在「设置 → 圆环快捷菜单」开启后最多可配置 7 个快捷方式（另有 1 个「添加」扇区）；支持${mobile ? '网址（本地文件/文件夹请在桌面端配置）' : '文件、文件夹和网址'}；圆环中可改自定义显示名称或删除</div></div>
          <div class="list-item"><div class="grow"><b>圆环操作提示</b>：按住角色不动约 0.35 秒才会出现圆环，出现后手指/鼠标移动只切换扇区高亮，不会拖动角色；松手即打开所选项目；不选扇区松手或拖出圆环外则取消</div></div>
        </div>
      </div>
      <div class="section">
        <div class="section-title">陪伴与桌面功能${mobile ? '（移动端说明）' : ''}</div>
        <div class="list">
          <div class="list-item"><div class="grow"><b>窗口吸附与置顶</b>：${mobile ? '移动端为悬浮窗模式，不支持跨应用窗口吸附、任务栏防遮挡与全屏置顶' : '可开启跟随前台窗口顶边落座、任务栏防遮挡、全屏应用内强制置顶，以及屏幕边缘贴边偷看 / 新建文件夹围观'}</div></div>
          <div class="list-item"><div class="grow"><b>打字与声音响应</b>：${mobile ? '移动端不支持全局键盘监听与系统音频捕获；听歌检测可用系统媒体播放状态触发戴耳机动作' : '支持敲键盘弹出气泡互动、系统音量变化提示与扬声器播放音乐自动戴耳机听歌'}</div></div>
          <div class="list-item"><div class="grow"><b>其他开关</b>：顺序播放 / 随机播放、记住位置、犯困冒 Z、多只大壮（桌面 1~6 只碰撞互动）等可在「首页」或「设置」页按需开启</div></div>
          <div class="list-item"><div class="grow"><b>全局截图与召唤（仅桌面）</b>（截图当前：${shotOn ? '已开启' : '默认关闭'}）：开启截图后按 ${esc(shotKey)} 可框选/复制/保存截图；桌面右键「召唤大壮」可触发纸飞机趣味互动（仅演出，绝不删除真实文件）</div></div>
        </div>
      </div>
      <div class="section">
        <div class="section-title">设置、数据与在线更新</div>
        <div class="list">
          <div class="list-item"><div class="grow"><b>配置文件</b>：所有设置、统计与提醒统一保存在单个 pet.ini 中，可随程序一起拷贝迁移；移动端与桌面端配置项保持一致（部分桌面专属项移动端不生效）</div></div>
          <div class="list-item"><div class="grow"><b>在线更新</b>：在「设置」页点击「检查更新」获取新版（打开「检查测试版更新」可接收 Dev 测试版）；支持跟随系统代理 / 直连 / 自定义代理；安装包下载后会强制校验 SHA256，校验通过后自动启动安装</div></div>
          <div class="list-item"><div class="grow"><b>权限提示</b>：${mobile ? '移动端需要「悬浮窗权限」才能显示桌宠，需要「安装未知应用」权限才能自动更新；若桌宠被系统清理，可在应用首页重新启动悬浮桌宠' : '桌面端如开启跟随窗口（macOS 需辅助功能权限）、全局键盘或截图功能，请按系统提示授予对应权限'}</div></div>
        </div>
      </div>
      <div class="section">
        <div class="section-title">平台差异一览</div>
        <div class="hint">
          Windows：完整支持跟随前台窗口、全屏置顶、键盘打字互动、扬声器听歌检测、音量提示、剪贴板快捷提醒、全局截图、召唤动画、多只大壮、圆环（文件/文件夹/网址）。<br>
          macOS：支持跟随前台窗口（需在系统设置授予辅助功能权限）与音量提示；受系统权限限制，不支持全局键盘监听与系统音频捕获。<br>
          Android：以悬浮窗模式运行，支持动作展示、拖拽摇晃与抛飞物理、缩放、换肤、自定义角色、定时提醒、圆环网址快捷方式与在线更新；不支持跨应用窗口吸附、任务栏保护、全局键盘监听、全局截图与召唤动画，圆环暂不支持选择本地文件/文件夹。<br>
          在线更新：桌面端与 Android 端均在「设置」页检查更新；安装包下载后强制校验 SHA256，校验通过后自动启动安装。
        </div>
      </div>
      <div class="section">
        <div class="section-title">常见问题</div>
        <div class="list">
          <div class="list-item"><div class="grow"><b>按住圆环不出现？</b>先在「圆环」页打开「按住出现圆环菜单」，按住角色保持不动约 0.35 秒；若直接拖动角色会进入拖拽而不会触发圆环。</div></div>
          <div class="list-item"><div class="grow"><b>桌宠点不动 / 拖不动？</b>${mobile ? '请确认没有打开设置页遮挡触摸（设置页打开时桌宠仅展示不可触摸，关闭设置页即可恢复拖动）；如仍异常可在应用首页重新启动悬浮桌宠' : '请确认没有开启「隐藏桌宠」或快捷键隐藏；若角色处于贴边偷看，点击或拖出即可恢复'}</div></div>
          <div class="list-item"><div class="grow"><b>找不到桌宠了？</b>${mobile ? '打开应用首页点击「启动悬浮桌宠 / 叫回大壮」' : '使用托盘「叫回大壮」或快捷键显示；失位兜底也会在 1 秒内自动拉回可见区域'}</div></div>
          <div class="list-item"><div class="grow"><b>设置没有生效？</b>切换页面或重新打开设置页会重新读取配置；若保存提示失败，请检查存储权限或稍后重试。</div></div>
        </div>
      </div>`;
    },
    bind() {}
  };
}

if (document.body.classList.contains('panel-page')) {
  initPanel(document.getElementById('panel-root'), { embedded: false });
}

/**
 * 高 DPR 适配：Chrome / WebView 默认 CSS 像素已经按 devicePixelRatio 渲染，
 * 但 1.25x 以上缩放下面板内所有元素看起来整体偏小（窗口是固定 CSS 像素创建的，
 * 高 DPI 屏物理区域被固定后字体/按钮都显小）。
 * 做法：缩放 #panel-root，并把它的布局宽高换成 100vw/scale，
 * 缩放后正好铺满窗口，子元素 .card 保持 100% 不会被裁。
 *
 * 移动端（安卓整屏设置页 / 窄屏）不做这层补偿：
 * 屏幕本身只有 360~430 CSS px 宽，再叠加 1.8 倍缩放会直接撑出屏幕，
 * 这正是移动端设置页“没适配”的根因。
 */
function applyDprZoom() {
  if (!rootEl) return;
  const dpr = window.devicePixelRatio || 1;
  if (!applyDprZoom._onResize) {
    applyDprZoom._onResize = () => applyDprZoom();
    window.addEventListener('resize', applyDprZoom._onResize);
    // 也监听 DPR 变化（显示器拖放、系统缩放改了）
    const mql = window.matchMedia(`(resolution: ${dpr}dppx)`);
    if (mql.addEventListener) mql.addEventListener('change', applyDprZoom._onResize);
  }
  const mobileLayout = bridge.isAndroid() || window.innerWidth < 720;
  if (mobileLayout || dpr < 1.2) {
    rootEl.style.zoom = '';
    rootEl.style.width = '';
    rootEl.style.height = '';
    return;
  }
  // 0.8 次幂让缩放保守一些：1.25x→1.19, 1.5x→1.37, 2x→1.74
  const scale = Math.min(1.8, Math.pow(dpr, 0.8));
  rootEl.style.zoom = String(scale);
  rootEl.style.width = `calc(100vw / ${scale})`;
  rootEl.style.height = `calc(100vh / ${scale})`;
}
