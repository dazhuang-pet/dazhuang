// 设置面板：帮助与使用说明
import { bridge } from '../bridge.js';
import { PS, esc, openModalDialog } from './store.js';

// ---------------- 帮助 ----------------
export function buildHelpHtml() {
  if (bridge.isAndroid()) {
    return `
    <div class="help-section">
      <h4>触控互动与实时预览</h4>
      <ul class="help-list">
        <li><b>拖拽与抛飞</b>：按住桌宠拖动可拎起摆动，横向或向上快速甩出可触发抛飞与落地翻滚；贴近屏幕底边向下拖拽会平稳落位，不会误触发反向飞起。</li>
        <li><b>长按打开设置</b>：长按桌宠约 0.8 秒（可在「设置」页开关「长按面板」）直接打开设置面板；双击桌宠可立即取消正在进行的提醒。</li>
        <li><b>设置页实时可见</b>：打开设置面板时桌宠保持悬浮显示，调整大小、切换皮肤/角色或预览动作均可实时看到效果（可随时将桌宠拖到屏幕角落避让）。</li>
      </ul>
    </div>
    <div class="help-section">
      <h4>角色、皮肤与动作管理</h4>
      <ul class="help-list">
        <li><b>大小统一同步</b>：「外观」页与 APP 首页共用同一套角色大小数值（10~150，每个角色独立记忆），拖动滑杆实时同步。</li>
        <li><b>导入与导出角色 / 皮肤包</b>：在「外观」页可导入电脑端角色助手导出的 <code>.zip</code> / <code>.deskboy</code> 角色与皮肤包，也可导出当前角色包用于备份或分享。</li>
        <li><b>动作循环与删除</b>：在「动作」页可勾选循环动作、拖动把手排序、点击「预览」或长按动作项实时预览，也可点击「删」移除不需要的动作（原装大壮可在「外观」页恢复原装默认）。</li>
        <li><b>定时提醒与听歌检测</b>：在「提醒」页添加定时或每日提醒；开启「听歌检测」后播放音频时自动戴耳机。</li>
      </ul>
    </div>
    <div class="help-section">
      <h4>在线更新与网络代理</h4>
      <ul class="help-list">
        <li>在「设置 → 在线更新与网络」检查正式版或测试版更新（测试版使用独立包名「大壮 Beta」，可与正式版共存）。</li>
        <li>支持「跟随系统代理 / 直连 / 自定义代理（http、socks5）」。</li>
      </ul>
    </div>`;
  }
  const hideKey = (PS.cfg && PS.cfg.pet && PS.cfg.pet.hide_key) || '未设置';
  const shotKey = (PS.cfg && PS.cfg.pet && PS.cfg.pet.shot_key) || 'Ctrl+Alt+S';
  const shotOn = !!(PS.cfg && PS.cfg.pet && PS.cfg.pet.shot_enabled);
  const ringOn = !!(PS.cfg && PS.cfg.pet && PS.cfg.pet.ring_menu);
  return `
    <div class="help-section">
      <h4>基础互动与快捷操作</h4>
      <ul class="help-list">
        <li><b>左键单击 / 拖拽</b>：单击不会误触抓起动画；拖动移动时进入拎起摆动（支持 360° 无限旋转），松手可自动吸附窗口顶边或任务栏，快速甩出触发抛飞与落地翻滚。</li>
        <li><b>右键角色</b>：快速打开设置面板（可在「设置 → 基础行为」关闭右键打开，避免与系统操作冲突）。</li>
        <li><b>悬停与双击</b>：鼠标悬停角色约 2 秒触发互动动作（默认害羞挠头）；双击角色立即取消当前提醒与飞袜。</li>
        <li><b>Ctrl + 滚轮</b>：在桌宠上按住 Ctrl 滚动滚轮，以当前位置为中心自由缩放体型（每个角色独立记忆大小）。</li>
        <li><b>显示 / 隐藏与多只大壮</b>：全局快捷键（当前：<code>${esc(hideKey)}</code>）一键显隐；系统托盘支持「叫回大壮」；「设置」可调整同屏 1~6 只大壮碰撞互动。</li>
      </ul>
    </div>
    <div class="help-section">
      <h4>外观、自定义角色与动作编排</h4>
      <ul class="help-list">
        <li><b>内置与自定义角色</b>：内置 9 套大壮皮肤；支持导入本地角色文件夹、<code>.zip</code> / <code>.deskboy</code> 角色包，或在角色助手点击「新增角色」创建空白角色（自动附带「白内·光脚」三个基础动作）。</li>
        <li><b>动作循环与排序</b>：在「动作」页勾选日常循环动作、拖动把手排序、切换顺序/随机播放；鼠标在动作项停留 0.6 秒会持续循环预览该动作并暂停后台自动切换，移开恢复。</li>
        <li><b>定时提醒</b>：在「提醒」页添加一次性或每日提醒；到点先举牌展示文字，随后触发扔袜子互动动画。</li>
      </ul>
    </div>
    <div class="help-section">
      <h4>陪伴、圆环与桌面功能</h4>
      <ul class="help-list">
        <li><b>窗口吸附与置顶</b>：支持跟随前台窗口顶边落座、任务栏防遮挡、全屏应用内强制置顶，以及屏幕边缘贴边偷看与新建文件夹围观（支持 OneDrive 重定向桌面）。</li>
        <li><b>打字与声音响应</b>：支持敲键盘弹出气泡互动、系统音量变化提示与扬声器播放声音自动戴耳机听歌。</li>
        <li><b>圆环快捷菜单（当前：${ringOn ? '已开启' : '默认关闭'}）</b>：在「设置 → 圆环快捷菜单」配置最多 7 个快捷方式（文件/文件夹/网址），按住角色不动约 0.35 秒呼出径向菜单，拖到扇区或中心设置松手即可打开。</li>
        <li><b>全局截图与召唤（截图当前：${shotOn ? '已开启' : '默认关闭'}）</b>：开启截图后按 <code>${esc(shotKey)}</code> 可框选、标注、复制与保存截图；开启「桌面右键召唤大壮」后（Windows 11 位于「显示更多选项」内）可触发纸飞机演出，绝不删除真实文件。</li>
      </ul>
    </div>
    <div class="help-section">
      <h4>角色助手（编辑、抠图与导出）</h4>
      <ul class="help-list">
        <li><b>深浅色主题与视图底图</b>：右上角支持一键切换深色/浅色主题；编辑工具栏「视图 ▾」与「抠图」均为浮动弹出栏不挤压画布，「视图 ▾」内可随时切换画布底图（棋盘格、跟随主题、深灰、纯白、纯黑、品红查边）。</li>
        <li><b>真实任务栏与锚点示意</b>：画布锚点横向实线下方标有「任务栏位置示意」，下方同色虚线标有「桌面界限示意」，与右侧模拟任务栏预览共同按当前系统真实任务栏高度及角色桌面大小 1:1 联动；预览区与属性参数区支持上下拖动分隔条自由调整高度。</li>
        <li><b>动作与帧管理</b>：左侧列表支持拖动或 ↑/↓ 排序、右键删动作、一键「+基础3动作」；导入按钮位于第二行在线示例右侧；帧栏提供 ‹/› 快速切帧与带确认框的「同步锚点」按钮（只同步锚点，不动显示尺寸）；「替换图片」与「动作属性」常显在工具栏。</li>
        <li><b>眨眼与微动选区</b>：添加眨眼选区每满 2 个自动切入下一眼组，调整眨眼间隔不会误增微动选区；支持超界拖放、缩放与旋转选区；高清透明图导入时自动归一化并重算锚点与选区。</li>
        <li><b>快捷与导出</b>：支持 <code>Ctrl+Z</code> / <code>Ctrl+Y</code> 撤销重做、方向键 ±1px（Shift ±5px）、<code>Ctrl+S</code> 保存；多变体角色默认勾选「全变体」导出完整 ZIP / <code>character.json</code>，桌面端与安卓端均可直接导入。</li>
      </ul>
    </div>
    <div class="help-section">
      <h4>在线更新与网络代理</h4>
      <ul class="help-list">
        <li>在「设置 → 在线更新与网络」点击「检查更新」获取新版（开启「检查测试版更新」可接收 Dev 测试版）；下载后强制校验 SHA256，校验通过后自动启动安装。</li>
        <li>支持「跟随系统代理 / 直连 / 自定义代理（http、socks5、socks5h）」。</li>
      </ul>
    </div>`;
}

export function openHelpModal() {
  openModalDialog({
    title: '使用帮助与详细说明',
    className: 'help-dialog',
    bodyHtml: buildHelpHtml(),
    footHtml: '<button type="button" class="btn primary" id="help-ok">我知道了</button>',
    onMount(dlg) {
      const ok = dlg.querySelector('#help-ok');
      if (ok) ok.addEventListener('click', () => dlg.close('ok'));
    }
  });
}

export function renderHelp() {
  return {
    html() {
      return buildHelpHtml();
    },
    bind() {}
  };
}

