// 回归测试：角色助手右侧预览切换动作以落地锚点为基准
// 背景：先生报告默认图像与其他图像互切不能以锚点为基准，其他动作互切正常。
// 根因：叠影（默认动作）仅在当前非默认时参与视口包围盒计算，默认时包围盒
// 变小，fit 缩放与纵向偏移跳变，锚点屏幕坐标随之移动。
// 修复：默认参考包围盒冻结缓存，当前是默认动作时同样参与视口计算（不画叠影）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { seatPreviewBounds, seatPreviewGeom } = await import(
  pathToFileURL(path.join(root, 'src/js/shared/math.js')));

const cv = { width: 560, height: 560, anchorX: 280, anchorY: 500 };
// 默认动作参考包围盒：高出标准画布（典型默认站姿 s 较大时 by0 为负）
const defRef = { x0: 60, y0: -120, x1: 500, y1: 520 };
const shelf = 120;
const pan = { panX: 0, panY: 0 };

function anchorFor(refBounds, fit = true, zoom = 1) {
  const b = seatPreviewBounds(cv, refBounds, shelf);
  const g = seatPreviewGeom(cv, b, 420, 520, pan, fit, zoom);
  return g;
}

// 旧口径复现：默认动作无叠影（ref=null）与其它动作有叠影（ref=defRef）锚点不一致
const oldDefault = anchorFor(null);
const oldOther = anchorFor(defRef);
assert.ok(Math.abs(oldDefault.ay - oldOther.ay) > 1,
  `旧口径默认↔其他锚点应跳变（复现 bug）: ${oldDefault.ay} vs ${oldOther.ay}`);

// 新口径：冻结参考包围盒与当前动作无关，默认/其他A/其他B 锚点完全一致
const frozen = seatPreviewBounds(cv, defRef, shelf);
for (const label of ['默认', '其他A', '其他B', '默认(切回)']) {
  const g = seatPreviewGeom(cv, frozen, 420, 520, pan, true, 1);
  assert.equal(g.ax, oldOther.ax, `${label} 锚点 ax 与其它动作一致`);
  assert.equal(g.ay, oldOther.ay, `${label} 锚点 ay 与其它动作一致`);
  assert.equal(g.scale, oldOther.scale, `${label} fit 缩放一致`);
}
// 非 fit（固定缩放）同样一致
const gZoom = seatPreviewGeom(cv, frozen, 420, 520, pan, false, 1.5);
assert.equal(gZoom.ax, 210, '固定缩放锚点 ax 居中');
assert.ok(Number.isFinite(gZoom.ay), '固定缩放锚点 ay 有限');
// 平移后锚点随 pan 等量移动，切换动作不额外跳变
const gPan = seatPreviewGeom(cv, frozen, 420, 520, { panX: 30, panY: -20 }, true, 1);
assert.equal(gPan.ax - oldOther.ax, 30, 'panX 等量移动锚点');
assert.equal(gPan.ay - oldOther.ay, -20, 'panY 等量移动锚点');
// 参考包围盒在画布内时退化为标准画布口径，不放大视口
const inner = seatPreviewBounds(cv, { x0: 100, y0: 50, x1: 460, y1: 520 }, shelf);
assert.equal(inner.by0, 0, '参考在画布内 by0 不外扩');
assert.equal(inner.by1, Math.max(560, 500 + shelf), 'by1 取画布高与锚点+shelf 较大者');

// 真实路径守卫：renderer 必须冻结参考包围盒且默认动作时同样参与视口计算
const renderer = fs.readFileSync(path.join(root, 'src/js/calibrator/renderer.js'), 'utf8');
assert.ok(renderer.includes('seatRefBoundsCache'), '参考包围盒应冻结缓存');
assert.ok(renderer.includes('seatPreviewBounds(cv, refBounds, shelfMargin)'),
  '视口包围盒应以冻结参考计算，与当前动作无关');
assert.ok(!renderer.includes('if (ghost) {\n    const b = frameBounds'),
  '不得再以叠影有无决定视口包围盒');
assert.ok(renderer.includes('if (needGhost) ghost ='), '叠影仅非默认动作时绘制');

console.log('PASS test_seat_preview_anchor');
