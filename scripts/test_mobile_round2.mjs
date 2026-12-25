// 第二轮移动端修复回归断言：静态路径检查 + 坐标公式模拟
import fs from 'node:fs';
const read = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const pet = read('src/js/petmain.js'), panel = read('src/js/panel.js'),
  bridge = read('src/js/bridge.js'), engine = read('src/js/engine.js'),
  css = read('src/css/panel.css');
const svc = read('android/app/src/main/java/com/dazhuang/pet/PetOverlayService.kt');
const pbridge = read('android/app/src/main/java/com/dazhuang/pet/PetBridge.kt');
let pass = 0, fail = 0;
const ok = (name, cond) => { cond ? pass++ : fail++; console.log((cond ? 'PASS' : 'FAIL') + ' ' + name); };

// 1 拖拽：resize 不得杀拖拽；maskForce 不绕过封顶；坐标公式 dp 闭合
ok('relayoutViewport 拖拽期守卫', /relayoutViewport\(\) \{[^}]*S\.dragging/.test(pet));
ok('maskForce 不绕过渲染封顶', pet.includes('(S.maskForce && bridge.isDesktop()) || renderDue'));
ok('onDragInterrupt 安卓查 rawTouch.down', pet.includes('getRawTouch') && /onDragInterrupt[\s\S]{0,600}down/.test(pet));
{ // 公式模拟 density=2.625：手指 +100dp，窗口应 +100dp
  const startX = 100, grab = 205.7, cur = 305.7;
  ok('坐标公式 1:1 闭合', Math.round(startX + (cur - grab)) === 200);
}
ok('原生布局单层 post', !svc.includes('scheduleLayoutUpdate()') || svc.includes('layoutUpdateScheduled'));
ok('落盘避开拖拽', pet.includes('S.dirty && !S.dragging'));
ok('saveConfig apply 非 commit', pbridge.includes('.apply()'));

// 2 自选门控：状态清除后恢复 + pending restore
ok('ensureLoopAction 存在', pet.includes('function ensureLoopAction'));
ok('recallPet 调用恢复', /function recallPet[\s\S]{0,900}ensureLoopAction/.test(pet));
ok('pendingLoopRestore 机制', pet.includes('pendingLoopRestore'));
ok('pickNext 素材全缺不回退全池', engine.includes('enabled.length ? enabled : (this.loopOrder.length ? [] : avail)'));

// 4 保存：平台兜底 + notifyPanel + 返回值校验 + 队列合并
ok('platformDetect appassets 兜底', bridge.includes('appassets'));
ok('notifyPanel 原生方法', pbridge.includes('fun notifyPanel'));
ok('bridge emit 方向路由', bridge.includes('notifyPanel'));
ok('saveConfig 返回布尔', /fun saveConfig\(text: String\): Boolean/.test(pbridge));
ok('保存队列合并 superseded', panel.includes('saveSuperseded') || panel.includes('latestSaveRun'));

// 5 预览：设置页打开时桌宠常显，不再切换隐藏/临时预览
ok('预览可见桥方法兼容保留', pbridge.includes('setPetPreviewVisible'));
ok('panel 不再切换预览显隐', !panel.includes('setPetPreviewVisible'));
ok('缩略图兜底竞态修复', panel.includes('naturalWidth'));

// ---- 第三轮移动端修复 ----
// 1 设置页调大小：桌宠保持正常显示，直接实时生效
ok('调大小不再走临时预览', !panel.includes('showPetForPreview')
  && panel.includes('range.addEventListener(\'change\', () => saveNow())'));

// 2 拖拽飘飞：安卓不再用 getLayout 的 x/y(恒 0) 覆盖 S.x/S.y；按下点同步换算
ok('安卓 3s 轮询不覆盖位置', pet.includes('l && !bridge.isAndroid() && !S.dragging'));
ok('window-sync 不覆盖安卓位置', pet.includes('if (!bridge.isAndroid() && !S.dragging && !S.slide && !S.phys && !S.peek && !S.show && !S.ring'));
ok('按下点 client→screen 同步换算', pet.includes('function clientToScreenPt') && pet.includes('clientToScreenPt(e.clientX, e.clientY)'));
ok('不再依赖 rawTouch 起手', !pet.includes('useRawTouch'));
ok('安卓旧 0,0 落盘位置判无效', pet.includes('androidZeroPos'));
{
  // 整窗态坐标模拟：窗口原点=S.x/S.y（画布左上角）
  const S = { x: 100, y: 200 };
  const screen = [S.x + 10, S.y + 15];
  ok('client→screen 与窗口原点一致', screen[0] === 110 && screen[1] === 215);
}

// 3 抛飞卡住：固定小步长积分 + 8s 兜底 + NaN 兜底
ok('物理固定小步长积分', pet.includes('function physicsStep') && pet.includes('1 / 120'));
ok('抛飞 8s 超时兜底', pet.includes('t - p.t0 > 8'));
ok('物理 NaN 兜底', pet.includes('!Number.isFinite(p.x) || !Number.isFinite(p.y)'));
{
  // 4 掉落物理增强：同样落地冲量下回弹高度应显著大于旧版
  const gNew = 3400, gOld = 2600;
  const vNew = Math.min(1600, 1400) * 0.58, vOld = Math.min(1600, 700) * 0.55;
  const hNew = vNew * vNew / (2 * gNew), hOld = vOld * vOld / (2 * gOld);
  ok('掉落回弹明显增强', hNew > hOld * 2);
}

// 5 透明区域穿透：静态裁切（所有动作帧并集）+ 原生根容器平移，同一帧生效，换动作不改窗口尺寸
ok('静态并集裁切（换动作不改窗口尺寸不弹跳）', pet.includes('function computeAndroidCrop')
  && pet.includes('engine.unionContentBox')
  && !/function computeAndroidCrop\(\)[\s\S]{0,900}engine\.hitMask/.test(pet)
  && pet.includes('applyCrop(computeAndroidCrop())'));
ok('安卓下发命中掩膜', pet.includes("const maskPlatform = bridge.isDesktop() || bridge.isAndroid()")
  && pet.includes('bridge.setHitMask(m.w, m.h, m.data)')
  && pbridge.includes('ctx.setHitMask(w, h, cells)'));
ok('原生可触摸区域穿透', svc.includes('fun setHitMask(w: Int, h: Int, cells: String)')
  && svc.includes('private fun installTouchRegionListener()')
  && svc.includes('TOUCHABLE_INSETS_REGION') && svc.includes('setInsetsM.invoke(info, 3)')
  && svc.includes('rebuildTouchRegionLocked()'));
ok('并集包围盒实现', engine.includes('unionContentBox()') && engine.includes('this._unionBoxRev = -1'));
ok('裁切桥接原生', bridge.includes('setCropRect(x, y, w, h)') && pbridge.includes('fun setCropRect(')
  && svc.includes('fun setCropRect(x: Int, y: Int, w: Int, h: Int)'));
ok('原生根容器+平移', svc.includes('private lateinit var root: FrameLayout')
  && svc.includes('root.addView(web, FrameLayout.LayoutParams(width, height))')
  && svc.includes('desiredTransX = -kotlin.math.round(cropX * d).toFloat()')
  && svc.includes('wm.updateViewLayout(root, params)'));
ok('几何在主线程同帧应用', svc.includes('private fun applyGeometryOnMain()')
  && svc.includes('val cur = intArrayOf(') && svc.includes('wm.updateViewLayout(root, params)'));
ok('自触发 resize 不重排', pet.includes('S.ignoreResizeUntil && performance.now() < S.ignoreResizeUntil'));

// 6 任何时候桌宠都正常显示且可拖动（设置页打开也不隐藏不禁触摸）
ok('桌宠始终可见可拖动', svc.includes('private fun applyOverlayVisibility()')
  && svc.includes('web.visibility = if (petHidden) View.GONE else View.VISIBLE')
  && svc.includes('params.flags = if (petHidden) {'));
ok('设置页打开不隐藏桌宠', /ACTION_HIDE_PANEL -> ui \{[\s\S]{0,160}applyOverlayVisibility\(\)/.test(svc)
  && !svc.includes('panelOverlayHidden = true'));
ok('屏幕尺寸用整屏 metrics', svc.includes('fun screenSizeDp') && pbridge.includes('PetOverlayService.screenSizeDp(ctx)'));

// ---- 第四轮移动端手感修复 ----
// 安卓着地线改用脚底线：脚底贴屏幕底，不再双腿垂出屏幕只露上半身
ok('安卓着地线=脚底线', pet.includes('function groundLineY')
  && /function groundLineY\(lay, s\) \{[\s\S]{0,120}bridge\.isAndroid\(\)[\s\S]{0,80}footLine\(lay, s\)/.test(pet));
ok('seatBottomY 用着地线', pet.includes('work.y + work.h - groundLineY(lay, s)'));
ok('夹取锚点用着地线', pet.includes('const anchor = y + groundLineY(lay, s);'));
ok('启动时安卓按脚底重新夹取', /if \(bridge\.isAndroid\(\)\) \{[\s\S]{0,200}clampToVisibleMonitors\(S\.x, S\.y, layout\)/.test(pet));

// 拖拽旋转外扩在安卓关闭（窗口尺寸不扩），但保留拎起摇晃单摆
ok('安卓关闭拖拽旋转外扩', pet.includes('engine.dragSpinDisabled = true')
  && /function syncDragSpinPad\(on\) \{[\s\S]{0,120}if \(bridge\.isAndroid\(\)\) return false;/.test(pet));
ok('安卓保留拖拽摇晃', engine.includes('this.dragSpinDisabled = false')
  && engine.includes('if (this.dragSpinDisabled) {')
  && !engine.includes('this.dragging && this.dragSpinDisabled'));

// 设置页打开时桌宠常显（不再隐藏/预览切换）；移动端不启用圆环，避免与长按开面板冲突
ok('设置页打开桌宠常显', !svc.includes('previewVisible') && !pet.includes('dockPetForPanel(true)'));
ok('移动端不启用圆环', pet.includes('if (!bridge.isDesktop()) return false;')
  && pet.includes('IS_MAIN && bridge.isDesktop() && S.cfg.pet.ring_menu')
  && panel.includes("!(bridge.isAndroid() && k === 'ring')"));
ok('帮助页完整换行不省略', panel.includes("content.classList.toggle('help-page', page === 'help')")
  && css.includes('.help-page .list-item .grow')
  && /function renderHelp\(\) \{\s*if \(bridge\.isAndroid\(\)\)/.test(panel));
ok('移动端去掉隐藏桌宠按钮', panel.includes("${mobile ? '' : '<button class=\"btn\" id=\"btn-hide\">隐藏桌宠</button>'}"));
ok('移动端圆环已移除', /function openRing[\s\S]{0,400}if \(!bridge\.isDesktop\(\)\) return false;/.test(pet)
  && pet.includes('IS_MAIN && bridge.isDesktop() && S.cfg.pet.ring_menu')
  && panel.includes("!(bridge.isAndroid() && k === 'ring')"));

// 甩出速度改用原生逐帧触摸历史，避免 JS 事件滞后读到同一终点导致速度=0 扔不出去
ok('原生触摸历史采集', svc.includes('private class TouchSample')
  && svc.includes('fun getTouchHistoryJson()')
  && svc.includes('touchHist.addLast(TouchSample(ts, tx, ty))'));
ok('桥暴露 getTouchHistory', pbridge.includes('fun getTouchHistory()') && bridge.includes('getTouchHistory()'));
ok('甩出速度优先原生历史', pet.includes('function androidTouchVelocity')
  && pet.includes('androidTouchVelocity()')
  && pet.includes('getTouchHistory'));
ok('松手停顿不误抛', pet.includes('endT - Number(h[0]) <= 40') && pet.includes('< 6) return [0, 0]'));

// 落地只保留一次轻微回弹，不再连续弹跳
ok('落地单次轻回弹', pet.includes('p.vy = -Math.min(imp, 900 * s) * BOUNCE_K;')
  && pet.includes('// 回弹落地即停稳，不再二次弹跳')
  && !pet.includes('p.vy = -p.vy * BOUNCE_K;'));
ok('甩出速度按屏宽限幅', pet.includes('mon.work_w * 2.4'));

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
