// 平台桥：桌面端走 Tauri 命令，安卓走原生悬浮窗桥，浏览器用于开发预览
const TAURI = window.__TAURI__;
// 惰性计算：原生 JS bridge 可能在 WebView 就绪后才注入，
// 如果模块加载时 PetBridge 还没注入（例如面板动态加载、
// 或 WebView 时序导致 addJavascriptInterface 晚于 JS 执行），
// 后续 init() 再判断时必须重新读 window.PetBridge，不能用缓存的布尔值
const platformDetect = () => {
  if (TAURI && TAURI.core && TAURI.core.invoke) return 'desktop';
  if (window.PetBridge && window.PetBridge.getEnv) return 'android';
  return 'browser';
};

// 事件监听表：bridge.on / off / emit / 原生 __petEmit 都依赖这两个定义。
// 之前重构时被误删，导致 bindEvents 首次调用 bridge.on 就抛
// ReferenceError: listeners is not defined，整个桌宠无法初始化。
const listeners = new Map();
const androidCallbacks = new Map();
let androidCbSeq = 0;

function runAndroidAsync(fn, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    const id = 'cb_' + (++androidCbSeq) + '_' + Date.now();
    const timer = setTimeout(() => {
      if (androidCallbacks.delete(id)) reject(new Error('操作超时'));
    }, timeoutMs);
    androidCallbacks.set(id, {
      resolve: val => { clearTimeout(timer); resolve(val); },
      reject: err => { clearTimeout(timer); reject(err); }
    });
    try {
      fn(id);
    } catch (e) {
      clearTimeout(timer);
      androidCallbacks.delete(id);
      reject(e);
    }
  });
}

window.__petAsyncResolve = (id, json) => {
  const cb = androidCallbacks.get(id);
  if (!cb) return;
  androidCallbacks.delete(id);
  try {
    const parsed = json ? JSON.parse(json) : null;
    if (parsed && parsed.__error) cb.reject(new Error(parsed.__error));
    else cb.resolve(parsed);
  } catch (e) {
    cb.reject(e);
  }
};

function dispatch(name, payload) {
  for (const cb of listeners.get(name) || []) {
    try { cb(payload); } catch (e) { console.error(e); }
  }
}
// 兼容 bridge 内部方法体里大量旧用法 `if (hasTauri)` / `if (hasAndroid)`，
// 用 Object.defineProperty 挂到 globalThis 上做成 getter，
// 每次读取都会实时跑 platformDetect()，天然支持惰性时序
Object.defineProperty(globalThis, 'hasTauri', {
  get: () => platformDetect() === 'desktop',
  configurable: true
});
Object.defineProperty(globalThis, 'hasAndroid', {
  get: () => platformDetect() === 'android',
  configurable: true
});
let _platform = platformDetect();
// __petEmit 只在 Android 环境下存在，后续 init 可以补挂
if (_platform === 'android') {
  window.__petEmit = json => {
    try {
      const msg = JSON.parse(json);
      dispatch(msg.event, msg.payload);
    } catch (e) { console.error(e); }
  };
}

export const bridge = {
  get platform() {
    // 惰性求值：每次访问都重新探测，防止模块加载早期 PetBridge 未就绪
    _platform = platformDetect();
    return _platform;
  },
  info: null,

  async init() {
    if (this._inited && this.info) return this.info;
    // 单飞（M20）：并发 init 共用同一 Promise，防重复 listen/拿到 null info；
    // 失败清掉 Promise 允许重试（此前先置 _inited，失败后重试会重复订阅）
    if (this._initPromise) return this._initPromise;
    this._initPromise = this._initOnce().then(info => {
      this._inited = true;
      return info;
    }, err => {
      this._initPromise = null;
      throw err;
    });
    return this._initPromise;
  },

  async _ensureDesktopListen(ev) {
    if (!hasTauri || !TAURI?.event?.listen) return;
    if (!this._boundEvents) this._boundEvents = new Set();
    if (!this._bindingPromises) this._bindingPromises = new Map();
    if (this._boundEvents.has(ev)) return;
    if (this._bindingPromises.has(ev)) return this._bindingPromises.get(ev);
    const p = TAURI.event.listen(ev, e => dispatch(ev, e.payload)).then(() => {
      this._boundEvents.add(ev);
      this._bindingPromises.delete(ev);
    }, err => {
      this._bindingPromises.delete(ev);
      throw err;
    });
    this._bindingPromises.set(ev, p);
    return p;
  },

  async _initOnce() {
    const platform = platformDetect();
    if (platform === 'desktop') {
      this.info = await TAURI.core.invoke('get_env');
      // 仅懒订阅已通过 bridge.on() 注册的事件，避免每个辅窗盲目监听全部 ~30 个事件
      await Promise.all([...listeners.keys()].map(ev => this._ensureDesktopListen(ev)));
    } else if (platform === 'android') {
      this.info = JSON.parse(window.PetBridge.getEnv());
      // 如果 addJavascriptInterface 延迟于 JS 加载，这里再补挂一次 __petEmit
      if (!window.__petEmit) {
        window.__petEmit = json => {
          try {
            const msg = JSON.parse(json);
            dispatch(msg.event, msg.payload);
          } catch (e) { console.error(e); }
        };
      }
      // 安卓事件由原生通过 __petEmit 推送，无需订阅
    } else {
      const cfg = localStorage.getItem('pet.ini') || '';
      this.info = { version: 'preview', platform: 'browser', config: cfg };
    }
    // 桌面端事件监听里的 download-done / download-failed 也在 bridge.on 里处理
    // 无需额外订阅（dispatch 机制复用）
    return this.info;
  },

  on(event, cb) {
    if (!listeners.has(event)) listeners.set(event, []);
    listeners.get(event).push(cb);
    if (hasTauri) {
      this._ensureDesktopListen(event).catch(e => console.error(e));
    }
    return () => this.off(event, cb);
  },

  off(event, cb) {
    const arr = listeners.get(event);
    if (!arr) return;
    const i = arr.indexOf(cb);
    if (i >= 0) arr.splice(i, 1);
  },

  async emit(event, payload) {
    if (hasTauri) {
      await TAURI.event.emit(event, payload);
    } else {
      // 同页面内广播（安卓 / 浏览器）：只 dispatch 一次。
      // 此前 panel-cmd 额外再 dispatch 一次，面板自身监听（applied/
      // prefill-remind）会双执行（M20）。
      dispatch(event, payload);
      // 安卓的设置页与桌宠是两个独立 WebView，本地广播到不了桌宠，
      // 这里走原生转发（否则改服装、改开关会出现“点完不换装/不生效”）
      if (hasAndroid && window.PetBridge && window.PetBridge.notifyPet
        && !/\/pet\.html$/.test(location.pathname)) {
        try {
          window.PetBridge.notifyPet(event, JSON.stringify(payload || {}));
        } catch (e) { /* 原生异常忽略 */ }
      }
    }
  },

  async loadConfig() {
    if (hasTauri) return await TAURI.core.invoke('load_config');
    if (hasAndroid) return window.PetBridge.loadConfig();
    return localStorage.getItem('pet.ini') || '';
  },

  async saveConfig(text) {
    if (hasTauri) return await TAURI.core.invoke('save_config', { text });
    if (hasAndroid) return window.PetBridge.saveConfig(text);
    localStorage.setItem('pet.ini', text);
  },

  async setWindowRect(x, y, w, h) {
    if (hasTauri) {
      return await TAURI.core.invoke('set_window_rect', { x, y, w, h });
    }
    if (hasAndroid && window.PetBridge.setWindowRect) {
      window.PetBridge.setWindowRect(x | 0, y | 0, w | 0, h | 0);
    }
    return null;
  },

  getRawTouch() {
    if (hasAndroid && window.PetBridge && window.PetBridge.getRawTouch) {
      try {
        const s = window.PetBridge.getRawTouch();
        return s ? JSON.parse(s) : null;
      } catch (_) { return null; }
    }
    return null;
  },

  // ---------- 圆环快捷菜单 / 特效覆盖层 ----------
  async fxShow() {
    if (!hasTauri) return null;
    try { return await TAURI.core.invoke('fx_show'); } catch (e) { return { error: String(e) }; }
  },

  async fxHide() {
    if (!hasTauri) return;
    try { await TAURI.core.invoke('fx_hide'); } catch (e) { /* 忽略 */ }
  },

  async fxSend(payload) {
    if (!hasTauri) return;
    try { await TAURI.core.invoke('fx_send', { payload }); } catch (e) { /* 忽略 */ }
  },

  async fxTakePending() {
    if (!hasTauri) return [];
    try { return await TAURI.core.invoke('fx_take_pending'); } catch (e) { return []; }
  },

  async lbuttonDown() {
    if (!hasTauri) return false;
    try { return !!await TAURI.core.invoke('lbutton_down'); } catch (e) { return false; }
  },

  async openPath(path) {
    if (!hasTauri) return false;
    try { await TAURI.core.invoke('open_path', { path }); return true; } catch (e) {
      try { console.warn('open_path failed', path, e); } catch (_) { /* 忽略 */ }
      return false;
    }
  },

  async pickPath(kind = 'file') {
    if (!hasTauri) return null;
    try { return await TAURI.core.invoke('pick_path', { kind }); } catch (e) { return null; }
  },

  // ---------- 截图 ----------
  async startShot() {
    if (!hasTauri) return false;
    try { return await TAURI.core.invoke('start_shot'); } catch (e) { return false; }
  },

  async takeShotData() {
    if (!hasTauri) return null;
    try { return await TAURI.core.invoke('take_shot_data'); } catch (e) { return null; }
  },

  async releaseShotRaw() {
    if (!hasTauri) return;
    try { await TAURI.core.invoke('release_shot_raw'); } catch (e) { /* 忽略 */ }
  },

  async saveShotFile(bytes) {
    if (!hasTauri) return null;
    const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    return await TAURI.core.invoke('save_shot_file', buf);
  },

  async copyImage(w, h, rgba) {
    if (!hasTauri) return { ok: false, error: '当前平台不支持' };
    const buf = rgba instanceof Uint8Array ? rgba : new Uint8Array(rgba);
    try {
      await TAURI.core.invoke('copy_image', buf, {
        headers: { 'x-w': String(w), 'x-h': String(h) }
      });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  },

  async closeShot() {
    if (!hasTauri) return;
    try { await TAURI.core.invoke('close_shot'); } catch (e) { /* 忽略 */ }
  },

  async registerShotHotkey(accel) {
    if (!hasTauri) return false;
    try { return await TAURI.core.invoke('register_shot_hotkey', { accel }); } catch (e) { return false; }
  },

  // ---------- 桌面右键菜单 ----------
  async setSummonMenu(on) {
    if (!hasTauri) return false;
    try { await TAURI.core.invoke('set_summon_menu', { on: !!on }); return true; } catch (e) { return false; }
  },

  async setTaskbarGuard(on) {
    if (!hasTauri) return;
    try { await TAURI.core.invoke('set_taskbar_guard', { on: !!on }); } catch (e) { /* 忽略 */ }
  },

  // ---------- 多只大壮 ----------
  async instReport(x, y, w, h, vx, vy) {
    if (!hasTauri) return;
    try { await TAURI.core.invoke('inst_report', { x, y, w, h, vx, vy }); } catch (e) { /* 忽略 */ }
  },

  async instPeers() {
    if (!hasTauri) return [];
    try { return await TAURI.core.invoke('inst_peers'); } catch (e) { return []; }
  },

  async setInstances(n) {
    if (!hasTauri) return 0;
    try { return await TAURI.core.invoke('set_instances', { n: Number(n) || 0 }); } catch (e) { return 0; }
  },

  async getLayout() {
    if (hasTauri) return await TAURI.core.invoke('get_layout');
    if (hasAndroid && window.PetBridge.getScreen) {
      // 悬浮窗自身只有桌宠那么大，不能用窗口尺寸当屏幕尺寸，
      // 否则拖拽范围会被压在一个小格子里
      try {
        const s = JSON.parse(window.PetBridge.getScreen());
        if (s && s.w > 0 && s.h > 0) {
          return { x: null, y: null, w: s.w, h: s.h, scale: 1,
            work: { x: 0, y: 0, w: s.w, h: s.h },
            monitors: [{ x: 0, y: 0, w: s.w, h: s.h,
              work_x: 0, work_y: 0, work_w: s.w, work_h: s.h,
              scale: 1, dpr: window.devicePixelRatio || 1, primary: true }] };
        }
      } catch (e) { /* 忽略，退回窗口尺寸 */ }
    }
    return { x: null, y: null, w: window.innerWidth, h: window.innerHeight, scale: 1,
      work: { x: 0, y: 0, w: window.innerWidth, h: window.innerHeight },
      monitors: [{ x: 0, y: 0, w: window.innerWidth, h: window.innerHeight,
        work_x: 0, work_y: 0, work_w: window.innerWidth, work_h: window.innerHeight,
        scale: 1, dpr: window.devicePixelRatio || 1, primary: true }] };
  },

  async setHitMask(w, h, cells) {
    if (hasTauri) {
      const iw = w | 0;
      const ih = h | 0;
      const n = iw * ih;
      const packed = new Uint8Array((n + 7) >> 3);
      const len = Math.min(n, cells.length);
      for (let i = 0; i < len; i++) {
        if (cells[i]) packed[i >> 3] |= (1 << (i & 7));
      }
      return await TAURI.core.invoke('set_hit_mask', packed, {
        headers: { 'x-w': String(iw), 'x-h': String(ih), 'x-packed': '1' }
      });
    }
    if (hasAndroid && window.PetBridge.setHitMask) {
      // 分块拼接：大数组展开 String.fromCharCode(...cells) 有栈溢出风险（M20）
      let str = '';
      const CHUNK = 8192;
      for (let i = 0; i < cells.length; i += CHUNK) {
        str += String.fromCharCode.apply(null, cells.subarray
          ? cells.subarray(i, i + CHUNK) : cells.slice(i, i + CHUNK));
      }
      window.PetBridge.setHitMask(w | 0, h | 0, str);
    }
  },

  // 安卓：原生像素级 TouchableRegion 是否可用（不可用时前端回退紧缩窗口防挡点击）
  isTouchRegionActive() {
    if (hasAndroid && window.PetBridge && window.PetBridge.isTouchRegionActive) {
      try { return !!window.PetBridge.isTouchRegionActive(); } catch (_) { return false; }
    }
    return false;
  },

  // 安卓：静态裁切矩形（相对画布左上角，逻辑 dp），窗口收缩到人物并集范围，透明留白不挡点击
  setCropRect(x, y, w, h) {
    if (hasAndroid && window.PetBridge && window.PetBridge.setCropRect) {
      try { window.PetBridge.setCropRect(x | 0, y | 0, w | 0, h | 0); } catch (_) {}
    }
  },

  async setIgnoreCursor(ignore) {
    if (hasTauri) return await TAURI.core.invoke('set_ignore_cursor', { ignore });
  },

  async setDragging(on) {
    if (hasTauri) return await TAURI.core.invoke('set_dragging', { on });
  },

  // 拖拽结束后主动向原生要一次“可吸附位置”。
  // 原生会按桌宠当前所在显示器重新计算，跨屏时不会把桌宠吸回主屏。
  async requestSeat() {
    if (hasTauri) return await TAURI.core.invoke('request_seat').catch(() => null);
    return null;
  },

  async showPet(show) {
    if (hasTauri) return await TAURI.core.invoke('show_pet', { show });
    if (hasAndroid && window.PetBridge.showPet) window.PetBridge.showPet(!!show);
  },

  async setPetsHidden(hidden) {
    if (hasTauri) {
      try { await TAURI.core.invoke('set_pets_hidden', { hidden: !!hidden }); } catch (e) { /* 忽略 */ }
      return;
    }
    // 安卓只有一个悬浮窗（主宠 IS_MAIN）：setHidden 走的是 setPetsHidden 而不是 showPet，
    // 这里原先直接 return，导致「隐藏」只改了内存状态、窗口一直可见
    if (hasAndroid && window.PetBridge.showPet) window.PetBridge.showPet(!hidden);
  },

  async snapTarget(x0, x1, y, tol) {
    if (!hasTauri) return null;
    try { return await TAURI.core.invoke('snap_target', { x0, x1, y, tol }); } catch (e) { return null; }
  },

  async cursorPos() {
    if (!hasTauri) return null;
    try { return await TAURI.core.invoke('cursor_pos'); } catch (e) { return null; }
  },

  async sockPrepare(skin, spriteOrUrls = '') {
    if (!hasTauri) return;
    const spriteUrls = (Array.isArray(spriteOrUrls) ? spriteOrUrls
      : (typeof spriteOrUrls === 'string' && spriteOrUrls ? [spriteOrUrls] : []))
      .filter(u => typeof u === 'string' && u);
    try {
      await TAURI.core.invoke('sock_prepare',
        { skin, spriteUrl: spriteUrls[0] || null, spriteUrls });
    } catch (e) { /* 忽略 */ }
  },

  // 飞袜窗口来源仲裁（M17）：sock_start 由 Rust 按调用窗口 label 记录
  // owner 并返回代次 gen；本窗口记住自己的 gen，sockHide 带 gen，
  // 别的桌宠的飞袜在飞时，本窗口的取消/收尾不会误关它。
  async sockStart(x0, y0, tx, ty, scale, skin, spriteOrSockBlack = '', maybeSpriteUrl = '', flyDur = null) {
    if (!hasTauri) return null;
    const spriteUrls = (Array.isArray(spriteOrSockBlack) ? spriteOrSockBlack
      : (typeof spriteOrSockBlack === 'string' && spriteOrSockBlack ? [spriteOrSockBlack]
        : (Array.isArray(maybeSpriteUrl) ? maybeSpriteUrl
          : (typeof maybeSpriteUrl === 'string' && maybeSpriteUrl ? [maybeSpriteUrl] : []))))
      .filter(u => typeof u === 'string' && u);
    const seq = (this._sockReqSeq = (this._sockReqSeq || 0) + 1);
    const req = TAURI.core.invoke('sock_start',
      { x0, y0, tx, ty, scale, skin, spriteUrl: spriteUrls[0] || null, spriteUrls, flyDur: Number.isFinite(Number(flyDur)) && Number(flyDur) > 0 ? Number(flyDur) : null });
    this._sockStartReq = req; // sockHide 先等它落定，拿到本轮 gen 再 hide
    try {
      const gen = await req;
      if (seq === this._sockReqSeq && typeof gen === 'number') this._sockGen = gen;
      return gen;
    } catch (e) { return null; }
  },

  async sockHide() {
    if (!hasTauri) return;
    if (this._sockStartReq) {
      try { await this._sockStartReq; } catch (e) { /* 忽略 */ }
    }
    try {
      await TAURI.core.invoke('sock_hide',
        { gen: typeof this._sockGen === 'number' ? this._sockGen : null });
    } catch (e) { /* 忽略 */ }
  },

  async openPanel(page = 'look') {
    if (hasTauri) return await TAURI.core.invoke('open_panel', { page });
    if (hasAndroid && window.PetBridge.openPanel) window.PetBridge.openPanel(page);
    else dispatch('panel-open', { page });
  },

  async closePanel() {
    if (hasTauri) return await TAURI.core.invoke('close_panel');
    if (hasAndroid && window.PetBridge.closePanel) window.PetBridge.closePanel();
    else dispatch('panel-close', {});
  },

  async setPanelPrefill(text) {
    if (hasTauri) {
      try { await TAURI.core.invoke('set_panel_prefill', { text: String(text || '') }); } catch (e) { /* 忽略 */ }
    }
  },

  async takePanelPrefill() {
    if (hasTauri) {
      try { return await TAURI.core.invoke('take_panel_prefill'); } catch (e) { return null; }
    }
    return null;
  },

  async registerHotkey(accel) {
    if (hasTauri) return await TAURI.core.invoke('register_hotkey', { accel });
    return false;
  },

  async getAutostart() {
    if (hasTauri) { try { return await TAURI.core.invoke('get_autostart'); } catch (e) { return null; } }
    return null;
  },

  async setAutostart(on) {
    if (hasTauri) return await TAURI.core.invoke('set_autostart', { on });
    return false;
  },

  async checkUpdate() {
    if (hasTauri) return await TAURI.core.invoke('check_update');
    if (hasAndroid && window.PetBridge.checkUpdate) {
      return JSON.parse(window.PetBridge.checkUpdate());
    }
    return null;
  },

  async downloadUpdate() {
    if (hasTauri) return await TAURI.core.invoke('download_update');
    if (hasAndroid && window.PetBridge.downloadUpdate) {
      return window.PetBridge.downloadUpdate();
    }
    return null;
  },

  async installUpdate(path) {
    if (hasTauri) return await TAURI.core.invoke('install_update', { path });
    if (hasAndroid && window.PetBridge.installUpdate) {
      return window.PetBridge.installUpdate(path || '');
    }
  },

  charProtocolBase() {
    if (this.info && this.info.char_protocol_base) return this.info.char_protocol_base;
    return /Win/i.test((typeof navigator !== 'undefined' && navigator.platform) || '') ? 'http://petchar.localhost' : 'petchar://localhost';
  },

  async listCharacters() {
    if (hasTauri) return await TAURI.core.invoke('list_characters');
    if (hasAndroid && window.PetBridge && window.PetBridge.listCharacters) {
      try { return JSON.parse(window.PetBridge.listCharacters()) || []; } catch (_) { return []; }
    }
    return [];
  },

  async importCharacterFolder() {
    if (hasTauri) return await TAURI.core.invoke('import_character_folder');
    return null;
  },

  async importCharacterZip() {
    if (hasTauri) return await TAURI.core.invoke('import_character_zip');
    if (hasAndroid && window.PetBridge && window.PetBridge.importCharacterZip) {
      return await runAndroidAsync(cbId => window.PetBridge.importCharacterZip(cbId));
    }
    return null;
  },

  async exportCharacterZip(charId) {
    if (hasAndroid && window.PetBridge && window.PetBridge.exportCharacterZip) {
      return await runAndroidAsync(cbId => window.PetBridge.exportCharacterZip(String(charId || 'dazhuang'), cbId));
    }
    return null;
  },

  async createCharacter(name) {
    if (hasTauri) return await TAURI.core.invoke('create_character', { name });
    return null;
  },

  async pickActionFiles(multiple = true) {
    if (hasTauri) return await TAURI.core.invoke('pick_action_files', { multiple: !!multiple });
    return [];
  },

  async upsertCharacterAction({ charId, action, frameSources = [], closedSource = null, projectileSource = null, bindingsPatch = null }) {
    if (hasTauri) {
      return await TAURI.core.invoke('upsert_character_action', {
        charId, action, frameSources, closedSource, projectileSource, bindingsPatch
      });
    }
    return null;
  },

  async deleteCharacterAction(charId, actionId) {
    if (hasTauri) return await TAURI.core.invoke('delete_character_action', { charId, actionId });
    if (hasAndroid && window.PetBridge && window.PetBridge.deleteCharacterAction) {
      const res = JSON.parse(window.PetBridge.deleteCharacterAction(String(charId || ''), String(actionId || '')) || '{}');
      if (res && res.__error) throw new Error(res.__error);
      return res;
    }
    return null;
  },

  async saveCharacterManifest(charId, manifest) {
    if (hasTauri) return await TAURI.core.invoke('save_character_manifest', { charId, manifest });
    if (hasAndroid && window.PetBridge && window.PetBridge.saveCharacterManifest) {
      const res = JSON.parse(window.PetBridge.saveCharacterManifest(String(charId || ''), JSON.stringify(manifest || {})) || '{}');
      if (res && res.__error) throw new Error(res.__error);
      return res;
    }
    return null;
  },

  async setPanelTitle(title) {
    if (hasTauri) return await TAURI.core.invoke('set_panel_title', { title: String(title || '') });
  },

  async saveCharacterAsset(charId, relPath, bytes, emitEvent = true) {
    if (hasAndroid && window.PetBridge && window.PetBridge.saveCharacterAsset) {
      const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      let bin = '';
      const CHUNK = 0x8000;
      for (let i = 0; i < buf.length; i += CHUNK) {
        bin += String.fromCharCode.apply(null, buf.subarray(i, i + CHUNK));
      }
      const res = JSON.parse(window.PetBridge.saveCharacterAsset(
        String(charId || ''), String(relPath || ''), btoa(bin)) || '{}');
      if (res && res.__error) throw new Error(res.__error);
      return res;
    }
    if (hasTauri) {
      const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      return await TAURI.core.invoke('save_character_asset', buf, {
        headers: {
          'x-char-id': encodeURIComponent(String(charId || '')),
          'x-rel-path': encodeURIComponent(String(relPath || '')),
          'x-emit-event': emitEvent ? '1' : '0'
        }
      });
    }
    return null;
  },

  async deleteCharacterAsset(charId, relPath, emitEvent = true) {
    if (hasTauri) {
      return await TAURI.core.invoke('delete_character_asset', { charId, relPath, emitEvent: !!emitEvent });
    }
    return null;
  },

  async renameCharacter(charId, name) {
    if (hasTauri) return await TAURI.core.invoke('rename_character', { charId, name });
    if (hasAndroid && window.PetBridge && window.PetBridge.renameCharacter) {
      const res = JSON.parse(window.PetBridge.renameCharacter(String(charId || ''), String(name || '')) || '{}');
      if (res && res.__error) throw new Error(res.__error);
      return res;
    }
    return null;
  },

  async deleteCharacter(charId) {
    if (hasTauri) return await TAURI.core.invoke('delete_character', { charId });
    if (hasAndroid && window.PetBridge && window.PetBridge.deleteCharacter) {
      const res = JSON.parse(window.PetBridge.deleteCharacter(String(charId || '')) || '{}');
      if (res && res.__error) throw new Error(res.__error);
      return res;
    }
  },

  async resetBuiltinCharacter() {
    if (hasTauri) return await TAURI.core.invoke('reset_builtin_character');
    if (hasAndroid && window.PetBridge && window.PetBridge.resetBuiltinCharacter) {
      const res = JSON.parse(window.PetBridge.resetBuiltinCharacter() || '{}');
      if (res && res.__error) throw new Error(res.__error);
      return res;
    }
  },

  async openCharactersDir() {
    if (hasTauri) return await TAURI.core.invoke('open_characters_dir');
  },

  async getExportDir() {
    if (hasTauri) return await TAURI.core.invoke('get_export_dir');
    return '';
  },

  async setExportDir(dir) {
    if (hasTauri) return await TAURI.core.invoke('set_export_dir', { dir: String(dir || '') });
    return '';
  },

  async pickExportDir() {
    if (hasTauri) return await TAURI.core.invoke('pick_export_dir');
    return null;
  },

  async saveExportFile({ defaultName, filterName = '文件', filterExts = [], bytes }) {
    if (!hasTauri) return null;
    const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const exts = Array.isArray(filterExts) ? filterExts.join(',') : '';
    return await TAURI.core.invoke('save_export_file', buf, {
      headers: {
        'x-default-name': encodeURIComponent(String(defaultName || 'export.bin')),
        'x-filter-name': encodeURIComponent(String(filterName || '文件')),
        'x-filter-exts': encodeURIComponent(exts)
      }
    });
  },

  async openCalibrator(charId = null) {
    if (hasTauri) return await TAURI.core.invoke('open_calibrator', { charId });
  },

  async destroyCalibrator(gen = null) {
    if (hasTauri) {
      const args = Number.isFinite(gen) ? { gen } : {};
      return await TAURI.core.invoke('destroy_calibrator', args);
    }
  },

  async quit() {
    if (hasTauri) return await TAURI.core.invoke('quit_app');
    if (hasAndroid && window.PetBridge.quit) return window.PetBridge.quit();
  },

  version() {
    return (this.info && this.info.version) || 'preview';
  },

  isDesktop() { return this.platform === 'desktop'; },
  isAndroid() { return this.platform === 'android'; }
};
