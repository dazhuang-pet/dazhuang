// interact.39: 移动端按绿框（当前动作可见像素包围盒）裁切，红框≈绿框+边距
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { androidCropRect, visibleBoxRect, unionBoxes, cropExpandActive, CROP_MARGIN } from '../src/js/shared/android_crop.js';
import { devOverlayRects } from '../src/js/shared/dev_overlay.js';
let n = 0; const ok = (name, c) => { assert(c, name); n++; };
const eq = (a, b, name) => { assert.deepStrictEqual(a, b, name); n++; };

// 趴姿模拟：画布 300x400，headroom 60，可见盒偏下（红框旧版上下大片斜纹）
const lay = { W: 300, H: 400, baseW: 300, petH: 340, padL: 0, padT: 0, headroom: 60 };
const box = { x: 0.25, y: 0.55, w: 0.5, h: 0.35 };
const green = devOverlayRects({ crop: null, lay, box }).visible;
eq(visibleBoxRect(lay, box), green, '裁切可见盒与绿框同映射');
const crop = androidCropRect({ lay, box });
eq(crop, { x: Math.floor(green.x) - CROP_MARGIN, y: Math.floor(green.y) - CROP_MARGIN, w: Math.ceil(green.x + green.w) - Math.floor(green.x) + 2 * CROP_MARGIN, h: Math.ceil(green.y + green.h) - Math.floor(green.y) + 2 * CROP_MARGIN }, '红框=绿框+边距');
ok(crop.y > 100, '趴姿窗口顶下移，不再固定画布上沿');
ok(crop.x > 0 && crop.x + crop.w < lay.W, '左右透明区出窗穿透');

// 贴边盒边距钳制不越界
eq(androidCropRect({ lay, box: { x: 0, y: 0, w: 1, h: 1 } }), { x: 0, y: 56, w: 300, h: 344 }, '满盒钳制不越界(headroom下)');

// 临时扩窗：到画布顶+全宽，底部仍贴可见盒；结束收缩回绿框
const ex = androidCropRect({ lay, box, expand: true });
eq(ex, { x: 0, y: 0, w: 300, h: crop.y + crop.h }, '气泡等活跃临时扩顶');
ok(cropExpandActive({ say: { text: 'x' } }, null), 'say扩窗');
ok(cropExpandActive({ bubbles: [{}] }, null) && cropExpandActive({ notes: [{}] }, null), '气泡/音符扩窗');
ok(cropExpandActive({ particles: [{}] }, null) && cropExpandActive({ fx: [{}] }, null), '粒子/特效扩窗');
ok(cropExpandActive({}, { id: 1 }) && cropExpandActive({ board: {} }, null), '提醒/举牌扩窗');
ok(!cropExpandActive({ bubbles: [], notes: [], particles: [], fx: [] }, null), '全结束收缩');
ok(!cropExpandActive(null, null), '无引擎不扩不抛错');

// 混合并集盒
eq(unionBoxes({ x: 0.1, y: 0.2, w: 0.3, h: 0.3 }, { x: 0.3, y: 0.1, w: 0.3, h: 0.5 }),
  { x: 0.1, y: 0.1, w: 0.5, h: 0.5 }, '混合前后动作并集');
eq(unionBoxes(null, box), box, '并集坏盒回退');
eq(unionBoxes(null, null), null, '并集双坏null');

// 坏数据/启动未就绪：返回null回退整窗一轮，绝不抛错
for (const bad of [null, {}, { x: NaN, y: 0, w: 1, h: 1 }, { x: 0, y: 0, w: 0, h: 1 }, { x: 2, y: 2, w: 0.1, h: 0.1 }]) {
  eq(androidCropRect({ lay, box: bad }), null, '坏盒null不抛错');
}
eq(androidCropRect({ lay: null, box }), null, '无布局null');
eq(androidCropRect(), null, '无参null');

// 接线：当前动作盒+混合并集+异常回退+拖拽抛飞冻结+开发者模式同源
const main = readFileSync(new URL('../src/js/pet/main.js', import.meta.url), 'utf8');
ok('当前动作盒裁切', main.includes('androidCropRect({ lay, box: currentVisibleBox(), expand: cropExpandActive(engine, S.remind) })'));
ok('混合并集prevAct', main.includes('unionBoxes(box, engine.actionContentBox(engine.prevAct))'));
ok('不用全动作并集裁切', !main.includes('unionContentBox'));
ok('异常回退整窗重试', /computeAndroidCrop\(\) \{\s*try \{[\s\S]*?\} catch \(e\) \{\s*return null;/.test(main));
ok('拖拽跟随扩窗(interact.40取代冻结)', main.includes('applyCrop(computeAndroidCrop())') && main.includes('updateAndroidCropNow'));
ok('绿框同源currentVisibleBox', main.includes('try { _box = currentVisibleBox(); }'));
const svc = readFileSync(new URL('../android/app/src/main/java/com/dazhuang/pet/PetOverlayService.kt', import.meta.url), 'utf8');
ok('原生同帧补偿位置', svc.includes('params.x = kotlin.math.round((canvasX + cropX) * d).toInt()')
  && svc.includes('web.translationX = -kotlin.math.round(cropX * d).toFloat()')
  && svc.includes('web.translationY = -kotlin.math.round(cropY * d).toFloat()'));
console.log(`test_interact39_green_crop: ${n} passed`);
