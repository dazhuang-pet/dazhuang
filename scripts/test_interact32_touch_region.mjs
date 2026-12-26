// interact.32: 移动端边缘透明穿透回归
// 根因: OnComputeInternalInsetsListener 是 @hide 隐藏 API, Android 9+ 反射被拦,
// 旧代码 catch 后静默退回整窗可触摸; 且监听挂在未 attach 的 WebView 上。
import { readFileSync } from 'node:fs';
import assert from 'node:assert';

const kt = readFileSync(new URL('../android/app/src/main/java/com/dazhuang/pet/PetOverlayService.kt', import.meta.url), 'utf8');

// 1) 先豁免隐藏 API 再反射
assert.ok(kt.includes('setHiddenApiExemptions'), 'missing hidden api exemption');
assert.ok(kt.includes('Landroid/view/ViewTreeObserver"') && !kt.includes('Landroid/view/ViewTreeObserver;"'),
  'exemption must cover ViewTreeObserver nested classes (no trailing semicolon)');
assert.ok(kt.includes('arrayOf("Landroid/view/ViewTreeObserver", "L")'), 'exemption must cover nested hidden APIs');
assert.ok(kt.indexOf('exemptHiddenApi()') < kt.indexOf('addOnComputeInternalInsetsListener'),
  'exemption must run before listener registration');

// 2) 监听挂窗口根视图, addView 之后
assert.ok(kt.includes('addM.invoke(root.viewTreeObserver, proxy)'), 'listener must be on root');
assert.ok(!kt.includes('addM.invoke(web.viewTreeObserver'), 'listener must not be on web');
assert.ok(kt.indexOf('wm.addView(root, params)') < kt.indexOf('installTouchRegionListener()', kt.indexOf('wm.addView')),
  'listener install must be after addView');

// 3) Proxy identity 方法给真值
for (const m of ['"hashCode"', '"equals"', '"toString"']) assert.ok(kt.includes(m), `proxy ${m}`);

// 4) 掩膜变化/裁切变化/面板关闭都触发根视图重算 insets
assert.ok((kt.match(/root\.requestLayout\(\)/g) || []).length >= 3, 'root.requestLayout triggers');

// 5) 区域生成模拟(与 Kotlin rebuildTouchRegionLocked 同公式):
// 边缘透明格不进区域, 人物不透明格进区域
function buildRects(cells, w, h, canvasW, canvasH, cropX, cropY, cropW, cropH, d) {
  const winW = Math.round(cropW * d), winH = Math.round(cropH * d);
  const cw = canvasW * d, ch = canvasH * d, offX = cropX * d, offY = cropY * d;
  const rects = [];
  for (let r = 0; r < h; r++) {
    let c = 0;
    while (c < w) {
      if (!cells[r * w + c]) { c++; continue; }
      const c0 = c;
      while (c < w && cells[r * w + c]) c++;
      const l = Math.max(0, Math.floor(c0 * cw / w - offX) - 1);
      const rr = Math.min(winW, Math.ceil(c * cw / w - offX) + 1);
      const t = Math.max(0, Math.floor(r * ch / h - offY) - 1);
      const b = Math.min(winH, Math.ceil((r + 1) * ch / h - offY) + 1);
      if (rr > l && b > t) rects.push([l, t, rr, b]);
    }
  }
  return rects;
}
const W = 144, H = 216, cells = new Uint8Array(W * H);
// 人物占中间 40%..60% 宽, 30%..90% 高
for (let r = Math.floor(H * 0.3); r < H * 0.9; r++)
  for (let c = Math.floor(W * 0.4); c < W * 0.6; c++) cells[r * W + c] = 1;
const rects = buildRects(cells, W, H, 220, 520, 20, 0, 180, 520, 2.625);
const covers = (x, y) => rects.some(([l, t, r, b]) => x >= l && x < r && y >= t && y < b);
const winW = Math.round(180 * 2.625), winH = Math.round(520 * 2.625);
assert.ok(!covers(2, 2), 'top-left transparent edge must pass through');
assert.ok(!covers(winW - 3, 2), 'top-right transparent edge must pass through');
assert.ok(!covers(2, winH - 3), 'bottom-left transparent edge must pass through');
assert.ok(!covers(winW - 3, winH - 3), 'bottom-right transparent edge must pass through');
assert.ok(covers(Math.floor(winW / 2), Math.floor(winH * 0.6)), 'body center must stay touchable');
// 全透明掩膜 -> 空区域(原生回退整窗, 不锁死)
assert.strictEqual(buildRects(new Uint8Array(W * H), W, H, 220, 520, 0, 0, 220, 520, 2).length, 0);

console.log('test_interact32_touch_region: ok');
