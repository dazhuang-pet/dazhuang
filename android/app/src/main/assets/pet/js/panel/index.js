// 设置面板入口装配器（同时支持 PC 独立窗口 panel.html 与 Android 嵌入式 pet.html）
import { bridge } from '../bridge.js';
import { loadConfig } from '../config.js';
import {
  PS, PAGES, registerPageRenderers, registerHelpOpener, reload, render, switchPage,
  syncActiveChar, syncAutostartFromSystem, saveNow, captureSaveBaseline,
  setUpdateStatus, setUpdateBusy, handleDownloadDone, cancelHotkeyCapture, applyExternalSize,
} from './store.js';
import { renderActions, renderCalibrator } from './page_actions.js';
import { renderLook } from './page_look.js';
import { renderRemind } from './page_remind.js';
import { renderRing } from './page_ring.js';
import { renderSetup } from './page_setup.js';
import { renderHelp, openHelpModal } from './page_help.js';
import { renderInteract } from './page_interact.js';

registerHelpOpener(openHelpModal);
registerPageRenderers({
  actions: renderActions,
  calibrator: renderCalibrator,
  look: renderLook,
  remind: renderRemind,
  ring: renderRing,
  setup: renderSetup,
  help: renderHelp,
  interact: renderInteract,
});

export async function initPanel(container, opts = {}) {
  if (PS.panelInitialized) return;
  PS.panelInitialized = true;
  PS.rootEl = container || document.getElementById('panel-root');
  PS.embedded = !!opts.embedded;
  PS.rootEl.classList.toggle('embedded', PS.embedded);
  if (PS.embedded) PS.rootEl.hidden = true;
  if (!PS.embedded) {
    try {
      const qPage = new URLSearchParams(location.search).get('page');
      if (qPage && (PAGES.some(x => x[0] === qPage) || qPage === 'calibrator')) PS.page = qPage;
    } catch (_) { /* 忽略 */ }
  }
  const env = await bridge.init();
  const initialPrefill = await bridge.takePanelPrefill().catch(() => null);
  if (initialPrefill) {
    PS.remindPrefill = initialPrefill;
    PS.page = 'remind';
  }
  await PS.registry.refresh();
  const text = env && env.config !== undefined ? env.config : await bridge.loadConfig();
  PS.cfg = loadConfig(text, []);
  syncActiveChar();
  await syncAutostartFromSystem();
  captureSaveBaseline();
  await render();
  applyDprZoom();
  bridge.on('panel-open', async p => {
    if (PS.embedded) PS.rootEl.hidden = false;
    cancelHotkeyCapture();
    PS.page = (p && p.page && (PAGES.some(x => x[0] === p.page) || p.page === 'calibrator')) ? p.page : 'look';
    const pre = await bridge.takePanelPrefill().catch(() => null);
    if (pre) {
      PS.remindPrefill = pre;
      PS.page = 'remind';
    }
    await reload();
    await render();
  });
  bridge.on('panel-close', () => {
    if (PS.endHoverPreview) PS.endHoverPreview();
    cancelHotkeyCapture();
    if (PS.savePending) saveNow();
    const dlg = document.getElementById('panel-modal');
    if (dlg) {
      try { if (dlg.open) dlg.close(''); } catch (_) { /* 忽略 */ }
      dlg.remove();
    }
    if (PS.embedded) PS.rootEl.hidden = true;
  });
  bridge.on('pet-size', p => { if (p) applyExternalSize(p.size, p.scale); });
  bridge.on('characters-changed', async () => {
    await reload(); // reload 内等 saveChain 落盘
    await render();
  });
  bridge.on('panel-cmd', p => {
    if (!p) return;
    if (p.cmd === 'applied') {
      if (p.reqId && PS.appliedWaiters.has(p.reqId)) {
        PS.appliedWaiters.get(p.reqId)(true);
        PS.appliedWaiters.delete(p.reqId);
      } else if (!p.reqId) {
        // 旧版 applied 无 id：全部放行兼容
        const waiters = Array.from(PS.appliedWaiters.values());
        PS.appliedWaiters.clear();
        waiters.forEach(fn => fn(true));
      }
    } else if (p.cmd === 'prefill-remind') {
      PS.remindPrefill = p.text || '';
      bridge.takePanelPrefill().catch(() => null);
      switchPage('remind');
    }
  });
  bridge.on('update-progress', p => {
    if (!p) return;
    PS.updateProgressPct = p.total ? Math.min(100, p.received / p.total * 100) : 0;
    const bar = document.getElementById('up-bar');
    if (bar) bar.style.width = PS.updateProgressPct.toFixed(1) + '%';
  });
  // 下载完成回调：桌面端 download_update 完成时 emit，Android 协程完成时 emit。
  // 桌面端 await 返回值也会走 handleDownloadDone，靠 installStartedFor 去重。
  bridge.on('download-done', p => { handleDownloadDone(p && p.path); });
  bridge.on('download-failed', p => {
    setUpdateBusy(false);
    PS.updateProgressPct = 0;
    PS.updateProgressVisible = false;
    const b = document.getElementById('up-progress');
    if (b) b.style.display = 'none';
    setUpdateStatus('下载失败：' + ((p && p.msg) || '下载失败'));
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || PS.captureHotkey) return;
    const dlg = document.getElementById('panel-modal');
    if (dlg && dlg.open) {
      dlg.close('cancel');
      return;
    }
    if (!PS.embedded && bridge.isDesktop()) bridge.closePanel();
  });
  window.addEventListener('blur', () => { if (PS.endHoverPreview) PS.endHoverPreview(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && PS.endHoverPreview) PS.endHoverPreview();
  });
}


if (document.body.classList.contains('panel-page')) {
  initPanel(document.getElementById('panel-root'), { embedded: false }).catch(e => {
    const root = document.getElementById('panel-root');
    if (root) root.textContent = '设置面板加载失败：' + (e && e.message ? e.message : e);
  });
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
  if (!PS.rootEl) return;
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
    PS.rootEl.style.zoom = '';
    PS.rootEl.style.width = '';
    PS.rootEl.style.height = '';
    return;
  }
  // 0.8 次幂让缩放保守一些：1.25x→1.19, 1.5x→1.37, 2x→1.74
  const scale = Math.min(1.8, Math.pow(dpr, 0.8));
  PS.rootEl.style.zoom = String(scale);
  PS.rootEl.style.width = `calc(100vw / ${scale})`;
  PS.rootEl.style.height = `calc(100vh / ${scale})`;
}

