// 回归：放置一晚上（显示器休眠/系统睡眠后显示配置或缩放变化）首次拖拽
// 人物脱离抓点，偶发。根因：布局轮询空闲 10s 一次，唤醒后立刻拖拽时
// S.monitors/S.coordScale 还是昨晚的缓存，pollDragCursor 用过期 scale 算
// 抓点偏移 ox=fx*W*s，偏移误差=(过期s-真实s)*fx*W，整段首拖抓点不贴光标；
// 等轮询刷新后第二次拖拽自愈，与「偶发、首拖」特征一致。
// 修复：布局数据超过 30s 未刷新时，按下瞬间先向原生要一份新布局
// （显示器/缩放/窗口真实位置），刷新落定（或 400ms 超时）前不起拖。
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

let n = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); n++; };

// 数值模拟：W=420 逻辑像素、fx=0.5，昨晚 scale=1.5、唤醒后真实 1.25
const W = 420, fx = 0.5, cursor = 1000;
const grabAt = s => (cursor - fx * W * s) + fx * W * 1.25; // 窗口落点+真实抓点偏移
ok(Math.abs(grabAt(1.5) - cursor) >= 50,
  `过期 scale 首拖抓点偏离光标 ${Math.abs(grabAt(1.5) - cursor)}px（复现脱离抓点）`);
ok(Math.abs(grabAt(1.25) - cursor) < 1, '刷新到真实 scale 后抓点与光标重合');

// 源码断言
const geometry = readFileSync(new URL('../src/js/pet/geometry.js', import.meta.url), 'utf8');
const physics = readFileSync(new URL('../src/js/pet/physics.js', import.meta.url), 'utf8');
ok(geometry.includes('S.layoutAt = Date.now()'),
  'updateLayoutMeta 记录布局刷新时刻 layoutAt');
const downFn = physics.slice(physics.indexOf('export function onPointerDown'),
  physics.indexOf('export function clearDragRaf'));
ok(downFn.includes('Date.now() - (S.layoutAt || 0) > 30000'),
  '按下时布局过期（>30s）才刷新，正常拖拽零额外 IPC');
ok(downFn.includes('bridge.getLayout()') && downFn.includes('updateLayoutMeta(l)'),
  '过期时向原生要新布局并更新显示器缓存');
ok(downFn.includes('engine.setWinScale(l.scale)'),
  '新缩放同步到引擎画布（视觉抓点与布局抓点同口径）');
ok(downFn.includes('S.dragGrab.startX = S.x'),
  '窗口真实位置被系统挪过时同步 startX/startY（松手回位不跳回旧位置）');
const pollFn = physics.slice(physics.indexOf('export function pollDragCursor'),
  physics.indexOf('export function onPointerUp'));
ok(pollFn.includes('S.dragLayoutWait'),
  'pollDragCursor 在布局刷新落定前不起拖（不用过期 scale 算偏移）');
ok(downFn.includes('sleep(400)'),
  '刷新等待有 400ms 超时兜底，IPC 卡住不拖死拖拽');

console.log(`test_drag_stale_layout: ${n} assertions passed`);
