// interact.30：提醒列表为空、未勾选超时投掷/轮换仍被扔袜子
// 状态序列：无提醒+未勾选→不发射；勾选轮换→发射；手动预览→发射；
// 提醒超时→发射；绑定取消→投掷阶段立即结束；兜底轮换池不抽投掷动作。
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { throwLaunchAllowed, isRemindThrowBound, pickDueReminder } from '../src/js/shared/remind_logic.js';

let n = 0;
const eq = (a, b, m) => { assert.strictEqual(a, b, m); n++; };
const ok = (v, m) => { assert.ok(v, m); n++; };

// 发射门控真值表
eq(throwLaunchAllowed({}), false, '无提醒未勾选不发射');
eq(throwLaunchAllowed({ inLoop: false, preview: false }), false, '未勾轮换非预览不发射');
eq(throwLaunchAllowed({ inLoop: true }), true, '显式勾选轮换可发射');
eq(throwLaunchAllowed({ preview: true }), true, '手动预览可发射');
eq(isRemindThrowBound({ remindThrow: 'sock' }, 'sock'), true, '绑定判定');
eq(isRemindThrowBound({}, 'sock'), false, '未勾超时投掷绑定');
eq(isRemindThrowBound(null, 'sock'), false, '无绑定表不误判');

// 状态序列模拟（与 updateThrowMirror/updateRemind 同口径）
function simulate(events) {
  let remind = null; let launched = 0; let act = 'glance';
  const bindings = { remindThrow: 'sock' };
  let loop = ['glance', 'doze'];
  for (const e of events) {
    if (e === 'remind-due') remind = { phase: 'board' };
    else if (e === 'board-done') {
      if (!bindings.remindThrow) remind = null;
      else { remind = { phase: 'sock' }; act = 'sock'; }
    } else if (e === 'unbind-throw') {
      delete bindings.remindThrow;
      if (remind && remind.phase === 'sock' && !bindings.remindThrow) { remind = null; act = 'glance'; }
    } else if (e === 'check-loop') loop = [...loop, 'sock'];
    else if (e === 'uncheck-loop') loop = loop.filter(k => k !== 'sock');
    else if (e === 'play-sock') act = 'sock';
    else if (e === 'tick') {
      if (remind && remind.phase === 'sock') launched++; // updateRemind 发射
      else if (act === 'sock' && throwLaunchAllowed({ inLoop: loop.includes('sock') })) launched++;
    }
  }
  return { launched, remind, act };
}
// kaiwen 场景：列表为空（无到期提醒）、未勾选，播到投掷动作也不扔
eq(pickDueReminder([], Date.now() / 1000), null, '提醒列表为空无到期');
eq(simulate(['play-sock', 'tick', 'tick']).launched, 0, '无提醒未勾选绝不扔');
// 显式勾选轮换后才扔；取消勾选立即停
eq(simulate(['check-loop', 'play-sock', 'tick']).launched, 1, '勾选轮换后可扔');
eq(simulate(['check-loop', 'play-sock', 'tick', 'uncheck-loop', 'tick']).launched, 1, '取消勾选后不再扔');
// 提醒超时正常扔；中途取消超时投掷绑定立即停阶段
eq(simulate(['remind-due', 'board-done', 'tick']).launched, 1, '提醒超时正常扔');
const s = simulate(['remind-due', 'board-done', 'tick', 'unbind-throw', 'tick', 'tick']);
eq(s.launched, 1, '绑定取消后不再扔');
eq(s.remind, null, '绑定取消投掷阶段结束');
eq(simulate(['remind-due', 'unbind-throw', 'board-done', 'tick']).launched, 0, '举牌期取消绑定不进投掷');

// 源码守卫
const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const react = read('src/js/pet/reactions.js');
ok(react.includes('throwLaunchAllowed({'), '发射走门控纯函数');
ok(react.includes("if (launchAllowed && IS_MAIN"), '预热/发射均受门控');
ok(react.includes("if (!throwId) { endRemind(false); return; }"), 'sock 阶段绑定取消立即结束');
ok(react.includes('bridge.sockHide(); // 结束投掷阶段'), '结束阶段收掉在飞袜子');
const eng = read('src/js/engine/engine.js');
ok(eng.includes("this.resolveBinding('remindThrow') !== k"), '兜底轮换池排除投掷动作');
const main = read('src/js/pet/main.js');
ok(main.includes("engine.resolveBinding('remindThrow') === key"), '恢复/回退不把未勾选投掷当日常');
const cfg = read('src/js/config.js');
ok(cfg.includes('charSpec.bindings.remindThrow === a.id'), '默认轮换不自动塞投掷');
ok(cfg.includes('charSpec.bindings.remindThrow === nid'), '新动作自动入轮换排除投掷');
// 安卓镜像一致
for (const f of ['js/shared/remind_logic.js', 'js/pet/reactions.js', 'js/engine/engine.js',
  'js/pet/main.js', 'js/config.js', 'js/calibrator/history.js']) {
  eq(read('src/' + f), read('android/app/src/main/assets/pet/' + f), `镜像一致 ${f}`);
}
console.log(`test_interact30_no_remind_throw: ${n} assertions passed`);
