// 设置面板：系统设置、快捷键、多只大壮与自动更新
import { bridge } from '../bridge.js';
import { PS, esc, openModalDialog, setUpdateStatus, setUpdateBusy, handleDownloadDone, cancelHotkeyCapture, toast, scheduleSave, normalizeHotkey, save, bindSwitches , switchHtml } from './store.js';
import { openHelpModal } from './page_help.js';
import { renderRing } from './page_ring.js';

// ---------------- 设置 ----------------
export function renderSetup() {
  const mobile = bridge.isAndroid();
  const ringView = mobile ? null : renderRing();
  return {
    html() {
      const p = PS.cfg.pet;
      const v = bridge.version();
      return `
      ${mobile ? `
      <div class="section setting-group">
        <div class="section-title">桌宠设置</div>
        <div class="grid2">
          <div class="row"><div class="grow"><div class="label">顺序播放</div></div>${switchHtml(!!p.seq, 'seq')}</div>
          <div class="row"><div class="grow"><div class="label">长按面板</div></div>${switchHtml(p.right_click !== 0, 'right_click')}</div>
          <div class="row"><div class="grow"><div class="label">剪贴板</div></div>${switchHtml(!!p.clip, 'clip')}</div>
          <div class="row"><div class="grow"><div class="label">听歌检测</div></div>${switchHtml(!!p.music, 'music')}</div>
          <div class="row"><div class="grow"><div class="label">记住位置</div></div>${switchHtml(!!p.remember, 'remember')}</div>
        </div>
      </div>` : `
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
          <button class="btn" id="hotkey-cap">${PS.captureHotkey ? '请按组合键' : '修改'}</button>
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
      ${ringView ? ringView.html() : ''}
      <div class="section setting-group">
        <div class="section-title">系统与配置</div>
        ${mobile ? '' : `<div class="row"><div class="grow"><div class="label">开机自启</div><div class="desc">登录系统后自动启动桌宠</div></div>${switchHtml(!!p.autostart, 'autostart')}</div>`}
        <div class="row"><div class="grow"><div class="label">配置文件</div>
          <div class="desc">所有设置、统计与提醒统一保存在单个 <code>pet.ini</code> 中，可直接拷贝迁移。</div></div>
        </div>
        <div class="row"><div class="grow"><div class="label">使用帮助与说明</div>
          <div class="desc">包含基础互动、动作编排、角色助手、导出/导入与平台说明的完整文档</div></div>
          <button class="btn" id="btn-open-help">查看帮助</button>
        </div>
      </div>
      <div class="section setting-group">
        <div class="section-title">在线更新与网络</div>
        <div class="row"><div class="grow">
          <div class="label">当前版本 v${esc(v)}</div>
          <div class="desc" id="up-status">${esc(PS.updateState || '点击右侧按钮检查是否有新版本')}</div>
        </div>
          <button class="btn primary" id="up-check" ${PS.updateBusy ? 'disabled' : ''}>检查更新</button>
        </div>
        <div class="progress" id="up-progress" style="display:${PS.updateProgressVisible ? 'block' : 'none'}">
          <i id="up-bar" style="width:${PS.updateProgressPct}%"></i>
        </div>
        <div id="up-actions" style="display:flex;gap:8px;margin-top:8px">${PS.updateInfo ? `<button class="btn primary" id="up-dl" ${PS.updateBusy ? 'disabled' : ''}>下载并安装</button><button class="btn ghost" id="up-note">更新说明</button>` : ''}</div>
        <div class="row"><div class="grow"><div class="label">检查测试版更新</div>
          <div class="desc">${bridge.isAndroid()
            ? '开启后检查测试版仓库（独立包名「大壮 Beta」，可与正式版共存，避免签名冲突）；关闭则检查正式版'
            : '开启后检查开发测试仓库最新测试版；关闭则仅检查正式版（跨通道覆盖切换若触发安全提示或 macOS 权限失效，重新确认授权即可）'}</div></div>${switchHtml(!!p.beta_update, 'beta_update')}</div>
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
      if (ringEl && ringView) {
        ringView.bind(ringEl);
      }
      bindSwitches(scope, (tag, val) => {
        PS.cfg.pet[tag] = val ? 1 : 0;
        if (tag === 'shot_enabled') {
          const on = !!PS.cfg.pet.shot_enabled;
          const row = scope.querySelector('#shot-key-row');
          const capBtn = scope.querySelector('#shotkey-cap');
          const shotBtn = scope.querySelector('#shot-now');
          if (row) row.style.opacity = on ? '1' : '0.52';
          if (capBtn) capBtn.disabled = !on;
          if (shotBtn) shotBtn.disabled = !on;
          if (!on && PS.captureHotkey) {
            cancelHotkeyCapture();
            if (capBtn) capBtn.textContent = '修改';
          }
        }
        scheduleSave();
      }, '#ring-section');
      const helpBtn = scope.querySelector('#btn-open-help');
      if (helpBtn) helpBtn.addEventListener('click', () => openHelpModal());
      const seg = scope.querySelector('#inst-seg');
      if (seg) {
        seg.querySelectorAll('button').forEach(btn => {
          btn.addEventListener('click', () => {
            const n = Math.max(1, Number(btn.dataset.n) || 1);
            PS.cfg.pet.instances = Math.max(0, Math.min(5, n - 1));
            seg.querySelectorAll('button').forEach(b => b.classList.toggle('active', b === btn));
            save();
          });
        });
      }
      const wireUpdateActions = act => {
        if (!act || !PS.updateInfo) return;
        const note = (PS.updateInfo.notes || '').trim();
        const noteBtn = act.querySelector('#up-note');
        const dlBtn = act.querySelector('#up-dl');
        if (noteBtn) {
          noteBtn.addEventListener('click', () => {
            openModalDialog({
              title: `v${esc(PS.updateInfo.version || '')} 更新说明`,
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
            if (PS.updateBusy) return;
            setUpdateBusy(true);
            PS.installStartedFor = '';
            PS.updateProgressVisible = true;
            const bEl = document.getElementById('up-progress');
            if (bEl) bEl.style.display = 'block';
            setUpdateStatus('正在下载…');
            try {
              if (PS.savePending) await save(); else await PS.saveChain;
              const res = await bridge.downloadUpdate();
              if (typeof res === 'string' && /[\\/]/.test(res)) {
                await handleDownloadDone(res);
              } else if (res === 'busy') {
                setUpdateStatus('更新正在下载中，请勿重复点击');
              }
            } catch (e) {
              setUpdateBusy(false);
              PS.updateProgressVisible = false;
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
          PS.cfg.pet.proxy_mode = proxyModeEl.value;
          if (proxyUrlRow) proxyUrlRow.style.display = PS.cfg.pet.proxy_mode === 'custom' ? 'flex' : 'none';
          scheduleSave();
        });
      }
      if (proxyUrlEl) {
        const onProxyUrl = isChange => {
          const val = proxyUrlEl.value.trim();
          PS.cfg.pet.proxy_url = val;
          if (isChange && PS.cfg.pet.proxy_mode === 'custom' && val && !validProxyUrl(val)) {
            toast('代理地址格式无效，请使用 http://host:port 或 socks5h://host:port', 2600);
          }
          scheduleSave();
        };
        proxyUrlEl.addEventListener('input', () => onProxyUrl(false));
        proxyUrlEl.addEventListener('change', () => onProxyUrl(true));
      }
      wireUpdateActions(scope.querySelector('#up-actions'));
      scope.querySelector('#up-check').addEventListener('click', async () => {
        if (PS.updateBusy) return; // 单飞：检查/下载中重复点击直接忽略（S8）
        if (PS.cfg.pet.proxy_mode === 'custom' && !validProxyUrl(PS.cfg.pet.proxy_url)) {
          toast('请先填写有效的代理地址（http:// 或 socks5://）', 2400);
          return;
        }
        setUpdateBusy(true);
        try {
          // 先落盘再检查：beta_update 等开关还在 350ms 防抖里时不能走旧通道（M21）
          if (PS.savePending) await save(); else await PS.saveChain;
          PS.updateProgressPct = 0;
          PS.updateProgressVisible = true;
          setUpdateStatus('正在检查更新…');
          const barEl = document.getElementById('up-progress');
          if (barEl) barEl.style.display = 'block';
          const actEl = document.getElementById('up-actions');
          if (actEl) actEl.innerHTML = '';
          const info = await bridge.checkUpdate();
          // Android 检查失败返回 {error}（M25）：当检查失败显示，不得误报最新/新版本
          if (info && info.error) throw new Error(info.error);
          PS.updateInfo = info;
          if (!info) {
            PS.updateProgressVisible = false;
            setUpdateStatus('已是最新版本');
            const b = document.getElementById('up-progress');
            if (b) b.style.display = 'none';
            return;
          }
          PS.updateProgressVisible = false;
          const b0 = document.getElementById('up-progress');
          if (b0) b0.style.display = 'none';
          const curIsDev = /-Dev/i.test(String(bridge.version() || ''));
          const crossHint = (bridge.isAndroid() && curIsDev !== !!PS.cfg.pet.beta_update)
            ? '（跨通道安装包将作为独立应用共存安装，如需同步角色请先导出备份）'
            : '';
          setUpdateStatus(`发现新版本 v${info.version}${crossHint}`);
          const act = document.getElementById('up-actions');
          if (!act) return; // 已切页：状态已记 updateState，回设置页可见
          act.innerHTML = `
            <button class="btn primary" id="up-dl">下载并安装</button>
            <button class="btn ghost" id="up-note">更新说明</button>`;
          wireUpdateActions(act);
        } catch (e) {
          PS.updateProgressVisible = false;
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
        PS.captureHotkey = true;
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
          if (accel === PS.cfg.pet.shot_key) {
            toast('与截图快捷键相同，请换一个组合');
            return;
          }
          cancelHotkeyCapture();
          cap.textContent = '修改';
          const prev = PS.cfg.pet.hide_key;
          const ok = await bridge.registerHotkey(accel);
          if (!ok) {
            hk.value = prev;
            toast('快捷键注册失败，可能已被系统或其它软件占用');
            return;
          }
          hk.value = accel;
          PS.cfg.pet.hide_key = accel;
          save();
          toast('快捷键已更新：' + accel);
        };
        PS.hotkeyHandler = onKey;
        document.addEventListener('keydown', onKey, true);
      });
      const sk = scope.querySelector('#shotkey');
      const scap = scope.querySelector('#shotkey-cap');
      const nowBtn = scope.querySelector('#shot-now');
      if (nowBtn) nowBtn.addEventListener('click', () => {
        if (!PS.cfg.pet.shot_enabled) return;
        bridge.closePanel();
        setTimeout(() => bridge.startShot(), 260);
      });
      if (sk && scap) scap.addEventListener('click', () => {
        cancelHotkeyCapture();
        PS.captureHotkey = true;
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
          if (accel === PS.cfg.pet.hide_key) {
            toast('与显示/隐藏快捷键相同，请换一个组合');
            return;
          }
          cancelHotkeyCapture();
          scap.textContent = '修改';
          const prev = PS.cfg.pet.shot_key;
          const ok = await bridge.registerShotHotkey(accel);
          if (!ok) {
            sk.value = prev;
            toast('快捷键注册失败，可能已被系统或其它软件占用');
            return;
          }
          sk.value = accel;
          PS.cfg.pet.shot_key = accel;
          save();
          toast('截图快捷键已更新：' + accel);
        };
        PS.hotkeyHandler = onKey;
        document.addEventListener('keydown', onKey, true);
      });
    }
  };
}

