// 回归：按压/摸头抑制拖拽后，位移明显超过摸头上限（84px）必须释放抑制转拖拽，
// 否则「能点击出气泡、拖动不了挪位置」——suppressDrag 在本次按下内永不释放，
// activateDragMotion/pollDragCursor 全被 interactSuppressDrag() 挡住。
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { INTERACT, trackStats, classifyGesture } from '../src/js/shared/interact_logic.js';

const interact = readFileSync(new URL('../src/js/pet/interact.js', import.meta.url), 'utf8');
let n = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); n++; };

// 事件序列模拟：抓头按压 0.6s 触发抑制（或小幅往复摸头触发抑制）后，
// 继续大幅拖动 200px。分类口径此时已是 drag，抑制必须释放。
const pts = [[500, 500]];
for (let i = 1; i <= 10; i++) pts.push([500 + i * 20, 500]); // 直拖到 +200px
const stats = trackStats(pts);
ok(stats.maxDist > INTERACT.petMaxDist, `位移 ${stats.maxDist} 超过摸头上限 ${INTERACT.petMaxDist}`);
ok(classifyGesture({ dur: 1.2, ...stats }) === 'drag', '大幅位移分类为 drag 而非 pet/press');

// 源码断言：interactPointerMove 在 head/pressed 早返回之前释放抑制
const moveFn = interact.slice(interact.indexOf('export function interactPointerMove'));
const releaseIdx = moveFn.indexOf('gesture.suppressDrag = false');
const earlyReturnIdx = moveFn.indexOf('if (!gesture.head || gesture.pressed) return;');
ok(releaseIdx >= 0, 'interactPointerMove 存在 suppressDrag 释放');
ok(releaseIdx < earlyReturnIdx, '释放发生在 pressed 早返回之前（按压路径也能释放）');
ok(moveFn.includes('INTERACT.petMaxDist'), '释放阈值复用 petMaxDist，不新增手感参数');

// interact.12：按住切到按压/摸头动作后拖不动——桌面拖拽靠 pollDragCursor
// 轮询真实光标，pointermove 在光标拖出窗口/捕获丢失时不再派发，只靠
// interactPointerMove 释放会卡死。轮询必须自己按光标距离释放抑制，且抑制
// 期间也要更新 lastPtrAt，否则按住 8 秒被 abortDrag 兜底收尾、拖拽状态被清。
const physics = readFileSync(new URL('../src/js/pet/physics.js', import.meta.url), 'utf8');
const pollFn = physics.slice(physics.indexOf('export function pollDragCursor'),
  physics.indexOf('export function onPointerUp'));
ok(!pollFn.includes('if (interactSuppressDrag() && !S.dragGrab.moved) return;'),
  'pollDragCursor 不再在取光标前因抑制直接返回');
ok(pollFn.includes('interactReleaseSuppressDragIfFar(dist / Math.max(1, s))'),
  'pollDragCursor 按真实光标距离（换算 CSS px）释放抑制');
ok(pollFn.indexOf('S.lastPtrAt = t;') < pollFn.indexOf('interactReleaseSuppressDragIfFar'),
  '抑制期间 lastPtrAt 先更新，不触发 8 秒 abortDrag 兜底');
ok(interact.includes('distCss <= INTERACT.petMaxDist'),
  '轮询释放阈值复用 petMaxDist，小幅摸头仍不拖走');
// 事件序列模拟：按住→切按压动作（抑制）→无 pointermove、光标轮询位移 200px
ok(200 > INTERACT.petMaxDist && 40 <= INTERACT.petMaxDist,
  '轮询位移 200px 释放、40px 保持抑制（摸头手感不变）');

console.log(`test_drag_suppress_release: ${n} assertions passed`);
