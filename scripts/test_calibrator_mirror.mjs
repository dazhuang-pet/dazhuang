// 回归测试：角色助手水平/垂直镜像按当前状态翻转
// 背景：先生报告旋转过角色后再镜像，仍按原图锚点方向镜像，朝向不对，
// 旋转角度数值应跟随镜像实时变更。
// 帧变换 M = R(rot)·diag(fx, fy)（绕锚点）。当前状态水平镜像 = Sx·M，
// 垂直镜像 = Sy·M；等价参数为翻转对应 flip 且 rot 取反，锚点不动。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { mirrorFrameTransform, thumbTransformCss } = await import(pathToFileURL(path.join(root, 'src/js/shared/math.js')));

// 变换作用于相对锚点的向量（与 engine drawTransformed / 编辑器映射同口径）
function applyT(t, [x, y]) {
  const rad = (Number(t.rot) || 0) * Math.PI / 180;
  const px = x * (t.flipX ? -1 : 1), py = y * (t.flipY ? -1 : 1);
  return [px * Math.cos(rad) - py * Math.sin(rad), px * Math.sin(rad) + py * Math.cos(rad)];
}
const near = (a, b) => Math.abs(a - b) < 1e-9;
function assertPt(actual, expected, msg) {
  assert.ok(near(actual[0], expected[0]) && near(actual[1], expected[1]),
    `${msg}: got [${actual}] want [${expected}]`);
}

const pts = [[30, -80], [-55, 12], [0, -100], [72, 40]];
for (const cur of [
  { rot: 30, flipX: false, flipY: false },
  { rot: -75, flipX: true, flipY: false },
  { rot: 120, flipX: false, flipY: true },
  { rot: 0, flipX: false, flipY: false },
  { rot: 179.9, flipX: true, flipY: true },
]) {
  // 水平镜像：每个点的新位置 = 当前位置关于锚点竖轴左右翻转
  const mx = mirrorFrameTransform(cur, 'x');
  assert.equal(mx.flipX, !cur.flipX, '水平镜像翻转 flipX');
  assert.equal(mx.flipY, cur.flipY, '水平镜像不动 flipY');
  assert.ok(near(Math.abs(mx.rot), Math.abs(cur.rot)) || near(Math.abs(mx.rot), 360 - Math.abs(cur.rot)),
    `水平镜像角度取反: ${cur.rot} -> ${mx.rot}`);
  for (const p of pts) {
    const before = applyT(cur, p);
    assertPt(applyT(mx, p), [-before[0], before[1]], `rot=${cur.rot} 水平镜像点位`);
  }
  // 垂直镜像：关于锚点横轴上下翻转
  const my = mirrorFrameTransform(cur, 'y');
  assert.equal(my.flipY, !cur.flipY, '垂直镜像翻转 flipY');
  assert.equal(my.flipX, cur.flipX, '垂直镜像不动 flipX');
  for (const p of pts) {
    const before = applyT(cur, p);
    assertPt(applyT(my, p), [before[0], -before[1]], `rot=${cur.rot} 垂直镜像点位`);
  }
  // 锚点本身（相对向量零）镜像后不动
  assertPt(applyT(mx, [0, 0]), [0, 0], '水平镜像锚点不动');
  assertPt(applyT(my, [0, 0]), [0, 0], '垂直镜像锚点不动');
  // 镜像两次还原参数与点位
  const backX = mirrorFrameTransform(mx, 'x');
  assert.equal(backX.flipX, cur.flipX); assert.equal(backX.flipY, cur.flipY);
  assert.ok(near(backX.rot, cur.rot), `水平镜像两次角度还原: ${backX.rot} vs ${cur.rot}`);
  const backY = mirrorFrameTransform(my, 'y');
  assert.equal(backY.flipX, cur.flipX); assert.equal(backY.flipY, cur.flipY);
  assert.ok(near(backY.rot, cur.rot), `垂直镜像两次角度还原: ${backY.rot} vs ${cur.rot}`);
}

// 数值对照（汇报口径）：rot=30 水平镜像 -> rot=-30；再垂直镜像 -> rot=30 且双 flip
assert.deepEqual(mirrorFrameTransform({ rot: 30, flipX: false, flipY: false }, 'x'),
  { rot: -30, flipX: true, flipY: false });
assert.deepEqual(mirrorFrameTransform({ rot: 30, flipX: false, flipY: false }, 'y'),
  { rot: -30, flipX: false, flipY: true });

// 真实路径守卫：角色助手 flip 勾选必须走 mirrorFrameTransform 并回写角度输入框
const mainJs = fs.readFileSync(path.join(root, 'src/js/calibrator/main.js'), 'utf8');
assert.ok(mainJs.includes("mirrorFrameTransform(cur, 'x')"), '水平镜像勾选应走当前状态镜像');
assert.ok(mainJs.includes("mirrorFrameTransform(mirrored || cur, 'y')"), '垂直镜像勾选应走当前状态镜像');
assert.ok(mainJs.includes("$('inImgRot').value = String(Math.round(Number(eff.rot) || 0))"),
  '镜像后角度数值应回写输入框实时变更');

// 左侧缩略图与画布状态同步：transform 与画布变换同序同参
assert.equal(thumbTransformCss({ rot: 30, flipX: true, flipY: false, s: 0.7 }),
  'rotate(30deg) scale(-0.7, 0.7)');
assert.equal(thumbTransformCss({ rot: -30, flipX: false, flipY: true, s: 1.2 }),
  'rotate(-30deg) scale(1.2, -1.2)');
assert.equal(thumbTransformCss({ rot: 0, flipX: false, flipY: false, s: 5 }),
  'rotate(0deg) scale(1.4, 1.4)', '缩略图缩放钳制防溢出');
assert.equal(thumbTransformCss({}), 'rotate(0deg) scale(1, 1)');
// 镜像后缩略图随新参数变化（rot 取反 + flip 翻转）
const beforeThumb = thumbTransformCss({ rot: 30, flipX: false, flipY: false, s: 1 });
const afterThumb = thumbTransformCss({ ...mirrorFrameTransform({ rot: 30, flipX: false, flipY: false }, 'x'), s: 1 });
assert.equal(beforeThumb, 'rotate(30deg) scale(1, 1)');
assert.equal(afterThumb, 'rotate(-30deg) scale(-1, 1)');
const actionsUi = fs.readFileSync(path.join(root, 'src/js/calibrator/actions_ui.js'), 'utf8');
assert.ok(actionsUi.includes('thumbImg.style.transform = thumbTransformCss(ef0)'), '列表渲染缩略图应同步变换');
assert.ok(actionsUi.includes('thumbImg.style.transform = thumbTransformCss(f)'), '刷新行缩略图应同步变换');
assert.ok(mainJs.includes('refreshListRow(CS.curActId);'), '变换后应刷新左侧列表行');

// 顺序播放默认开启：新装/无保存值默认开，已有保存值不覆盖（桌面 + 安卓口径一致）
const { loadConfig, DEFAULTS } = await import(pathToFileURL(path.join(root, 'src/js/config.js')));
assert.equal(DEFAULTS.pet.seq, 1, '顺序播放默认值应为开启');
assert.equal(loadConfig('', []).pet.seq, 1, '无保存值时顺序播放默认开');
assert.equal(loadConfig('[pet]\nseq=0\n', []).pet.seq, 0, '已有保存值 seq=0 不覆盖');
assert.equal(loadConfig('[pet]\nseq=1\n', []).pet.seq, 1, '已有保存值 seq=1 保持');
const kt = fs.readFileSync(path.join(root, 'android/app/src/main/java/com/dazhuang/pet/MainActivity.kt'), 'utf8');
assert.ok(kt.includes('var seq = true'), '安卓顺序播放默认开');
assert.ok(kt.includes('v.seq = iniGet(txt, "pet", "seq") != "0"'), '安卓无保存值默认开、保存 0 不覆盖');

console.log('PASS test_calibrator_mirror');
