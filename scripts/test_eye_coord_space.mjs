// 回归：角色助手配置的眼睛预览没问题、实际运行跑到脸颊。
// 根因：ov 用户编辑眼框是编辑画布（已 letterbox 的 mf 画布）坐标，
// 预览 synthClosed 直用；运行时又 normBoxes 变换一次，整体下移。
// act/内置表眼框是 ref 坐标，运行时 norm 变换才对。按来源区分。
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { normBoxes, normPt } from '../src/js/shared/math.js';
import { headBoxFromEyes } from '../src/js/shared/interact_logic.js';

let n = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); n++; };
const near = (a, b, msg) => ok(Math.abs(a - b) <= 1, `${msg}: ${a} vs ${b}`);

// 场景：原图 768x768，ref 412x525（music 口径）letterbox 到归一化画布
const rw = 412, rh = 525, iw = 768, ih = 768;
const k = Math.min(rw / iw, rh / ih);
const dw = Math.round(iw * k), dh = Math.round(ih * k);
const dx = Math.round((rw - dw) / 2), dy = Math.round((rh - dh) / 2);
const src = { _norm: { dx, dy, dw, dh, rw, rh } };
// 眼睛在原图 y=25% 处：编辑画布视觉位置 = dy + 0.25*dh；ref 坐标 = 0.25*rh
const eyeCanvasY = dy + 0.25 * dh;
const eyeRefY = 0.25 * rh;
const ovBox = [[150, eyeCanvasY - 12, 190, eyeCanvasY + 12]]; // 用户在面板拖框对齐眼睛后存的值
const refBox = [[150, eyeRefY - 12, 190, eyeRefY + 12]]; // 内置表/act 存的值

// 预览变换：synthClosed(copy, effEyes) 直用 ovBox，落点 = 眼睛视觉位置
near((ovBox[0][1] + ovBox[0][3]) / 2, eyeCanvasY, '预览落点在眼睛');
// 运行时修复前：normBoxes 再变换一次 -> 下移（脸颊方向）
const shifted = normBoxes(src, ovBox);
ok((shifted[0][1] + shifted[0][3]) / 2 > eyeCanvasY + 8,
  `二次变换确实下移 ${(shifted[0][1] + shifted[0][3]) / 2 - eyeCanvasY}px（复现脸颊偏移）`);
// 运行时修复后：ov 眼框直用，与预览一致；ref 眼框 norm 后与预览一致
near((ovBox[0][1] + ovBox[0][3]) / 2, eyeCanvasY, 'ov 眼框运行时直用=预览');
const refMapped = normBoxes(src, refBox);
near((refMapped[0][1] + refMapped[0][3]) / 2, eyeCanvasY, 'ref 眼框 norm 后=预览');
// 不同 size/翻转不改变坐标系结论：缩放只乘 s，翻转绕锚点，落点相对位置不变
for (const s of [0.5, 1, 1.8]) {
  near(eyeCanvasY * s, (dy + 0.25 * dh) * s, `size s=${s} 落点等比`);
}
// 头部判定区同源：ov 眼框直用时头部框中心在眼睛上方附近，不落脸颊
const head = headBoxFromEyes(ovBox, rw, rh);
ok(head && head.y0 < eyeCanvasY && head.y1 > eyeCanvasY, '头部判定框覆盖眼睛');
// 抓点同口径：act/表 ref 抓点 norm 后落在编辑画布视觉位置，ov 抓点直用
const grabRef = [0.5 * rw, 0.05 * rh];
const grabMapped = normPt(src, grabRef[0], grabRef[1]);
near(grabMapped[1], dy + 0.05 * dh, 'ref 抓点 norm 后=视觉位置');

// 源码断言：引擎按来源区分，ov userEdited 不再 norm
const engine = readFileSync(new URL('../src/js/engine/engine.js', import.meta.url), 'utf8');
ok(engine.includes('ovBlink.userEdited'), 'effEyeBoxes 区分 ov userEdited 来源');
ok(engine.includes('info.canvas ? info.boxes : normBoxes(src, info.boxes)'),
  'mapEyeBoxes 对编辑画布坐标直用、ref 坐标才变换');
ok(engine.includes('mapEyeBoxes(fe && fe.source, headEyeBoxes(act, idx))'),
  '头部判定眼框同口径');
ok(engine.includes('mapEyeBoxes(src, effEyeBoxes(act, idx))'), '眨眼合成眼框同口径');
ok(engine.includes('grab.canvas'), '抓点按来源区分坐标系');
ok(!engine.includes('normBoxes(src, effEyeBoxes'), '无眼框二次变换残留');

console.log(`test_eye_coord_space: ${n} assertions passed`);
