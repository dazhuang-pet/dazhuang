// interact.26 追加：提醒有时候不触发（列表已过期没动作）
// 状态序列：到期忙碌→不消费→忙完补触发；panelOpen/peek 不再无限期挡；
// 多条取最早；消费后不被面板保存误杀；rAF 停摆有 1 秒看门狗。
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { remindStartGate, pickDueReminder } from '../src/js/shared/remind_logic.js';

let n = 0;
const eq = (a, b, m) => { assert.strictEqual(a, b, m); n++; };
const ok = (v, m) => { assert.ok(v, m); n++; };

const idle = { hidden: false, dragging: false, phys: null, show: null, ring: null, peek: null, panelOpen: false };
eq(remindStartGate(idle), 'start', '空闲触发');
eq(remindStartGate({ ...idle, panelOpen: true }), 'start', '面板开着也触发（旧门控无限期挡）');
eq(remindStartGate({ ...idle, peek: { side: 'left' } }), 'exit-peek', '偷看先回位再触发');
for (const k of ['hidden', 'dragging']) eq(remindStartGate({ ...idle, [k]: true }), 'wait', `${k} 等待不消费`);
for (const k of ['phys', 'show', 'ring']) eq(remindStartGate({ ...idle, [k]: {} }), 'wait', `${k} 等待不消费`);

// 状态序列模拟（与 updateRemind 同口径：wait 不消费、start 消费一条）
function simulate(states, reminders, wallNow) {
  const list = reminders.slice();
  const fired = [];
  for (const s of states) {
    if (remindStartGate(s) === 'exit-peek') s.peek = null; // 主循环 exitPeek 后下一轮
    if (remindStartGate(s) !== 'start') continue;
    const due = pickDueReminder(list, wallNow);
    if (due) { fired.push(due.id); list.splice(list.indexOf(due), 1); }
  }
  return { fired, left: list.map(r => r.id) };
}
const W = 100000;
// 到期瞬间拖拽/抛飞/隐藏/圆环 → 忙完补触发，不丢
let r = simulate([{ ...idle, dragging: true }, { ...idle, phys: {} }, { ...idle, hidden: true }, { ...idle, ring: {} }, { ...idle }],
  [{ id: 'r1', due: W - 60 }], W);
eq(r.fired.join(), 'r1', '到期忙碌忙完补触发');
eq(r.left.length, 0, '补触发后消费');
// 面板开着到期直接触发；偷看回位后触发
r = simulate([{ ...idle, panelOpen: true }], [{ id: 'r1', due: W - 5 }], W);
eq(r.fired.join(), 'r1', '面板打开时到期触发');
const peekState = { ...idle, peek: { side: 'right' } };
r = simulate([peekState, peekState], [{ id: 'r1', due: W - 5 }], W);
eq(r.fired.join(), 'r1', '偷看回位后触发');
// 过期很久（睡眠唤醒）仍触发；未到期不触发
r = simulate([{ ...idle }], [{ id: 'r1', due: W - 86400 }, { id: 'r2', due: W + 600 }], W);
eq(r.fired.join(), 'r1', '过期一天唤醒补触发');
eq(r.left.join(), 'r2', '未到期保留');
// 多条过期：逐轮取最早到期，全部补触发不丢
r = simulate([{ ...idle }, { ...idle }, { ...idle }],
  [{ id: 'r3', due: W - 10 }, { id: 'r1', due: W - 300 }, { id: 'r2', due: W - 100 }], W);
eq(r.fired.join(), 'r1,r2,r3', '多条按到期先后补触发');
// 无效 due 不误触发
eq(pickDueReminder([{ id: 'x', due: NaN }, { id: 'y' }], W), null, '无效 due 跳过');

// 源码守卫：看门狗/回位/消费误杀/投掷守卫
const main = readFileSync(new URL('../src/js/pet/main.js', import.meta.url), 'utf8');
const react = readFileSync(new URL('../src/js/pet/reactions.js', import.meta.url), 'utf8');
ok(main.includes("setInterval(() => { try { runRemind(now()); } catch (_) {} }, 1000)"), '1 秒看门狗独立驱动提醒');
ok(main.includes("remindStartGate(S) === 'exit-peek'") && main.includes('exitPeek(true);'), '到期偷看先回位');
ok(main.includes('!S.remind.consumed && !S.cfg.reminders.some'), '消费后面板保存不误杀投掷阶段');
ok(!react.includes('S.panelOpen || S.peek'), '旧 panelOpen/peek 门控已移除');
ok(react.includes("remindStartGate(S) !== 'start'"), '调度走纯函数门控');
ok(react.includes('t >= sockFlyUntil') && react.includes('r.launched = false;'), '超时投掷等上一只飞完且每轮重置发射（不被 flyDur 守卫吞掉）');
ok(react.includes("r.phase = 'sock'") && react.includes('consumeRemind(); // 举牌已完整展示'), '举牌完整展示后才消费、再进投掷');
// 安卓镜像一致
for (const f of ['js/pet/main.js', 'js/pet/reactions.js', 'js/shared/remind_logic.js']) {
  const a = readFileSync(new URL('../src/' + f, import.meta.url), 'utf8');
  const b = readFileSync(new URL('../android/app/src/main/assets/pet/' + f, import.meta.url), 'utf8');
  eq(a, b, `镜像一致 ${f}`);
}
console.log(`test_remind_trigger: ${n} assertions passed`);
