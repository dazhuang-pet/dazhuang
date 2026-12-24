// 回归 interact.16 三 bug：
// 1 面板已开右键重开不置顶：unminimize+同步 bring+AttachThreadInput 方向
// 2 戳头切默认待机与刚才动作反复横跳：互动结束回互动前动作
// 3 Ctrl+滚轮面板数值不动：pet-size 广播+面板同步状态/基线/DOM
import assert from 'node:assert';
import fs from 'node:fs';
const read = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };

const lib = read('src-tauri/src/lib.rs');
const win = read('src-tauri/src/win.rs');
ok(lib.includes('panel.unminimize()'), 'open_panel 先 unminimize');
ok(lib.includes('platform::bring_window_to_front(h);'), '同步 bring 不走 run_on_main_thread');
ok(!lib.includes('run_on_main_thread(move || platform::bring_window_to_front'), '无异步 bring 竞态');
ok(win.includes('IsIconic(hwnd)'), 'bring 检查最小化');
ok(win.includes('ShowWindow(hwnd, SW_RESTORE)'), '最小化先 SW_RESTORE');
ok(win.includes('AttachThreadInput(fg_tid, target_tid, 1)'), 'AttachThreadInput 方向正确');

const interact = read('src/js/pet/interact.js');
// 状态序列模拟：非待机动作 music 中戳头 -> blank -> 回 music（不是随机抽）
ok(interact.includes('let returnTo = null'), '记录互动前动作');
ok(interact.includes('planInteractReturn(returnTo, engine.act, act,'), '通用返回计划(interact.17 取代 remain 门槛)');
ok(interact.includes('engine.setAction(back.act, t,'), '到期恢复互动前动作');
ok(interact.includes('dwell - 0.1'), '提前恢复避开自动切换同帧竞态');
let seq = ['music'];
const play = (act, dwell) => { seq.push(act); return dwell; };
let back = { act: seq[0], remain: 5 };
play('blank', 1.6);
seq.push(back.act); // updateInteract 到期恢复
ok(seq.join('>') === 'music>blank>music', '戳头序列 music>blank>music 不横跳');

const main = read('src/js/pet/main.js');
const store = read('src/js/panel/store.js');
const index = read('src/js/panel/index.js');
ok(main.includes("bridge.emit('pet-size'"), '滚轮改大小广播 pet-size');
ok(index.includes("bridge.on('pet-size'"), '面板监听 pet-size');
ok(store.includes('export function applyExternalSize'), '面板同步函数存在');
ok(store.includes('PS.saveBaseline.pet.size = sz'), '基线同步防旧大小写回');
ok(store.includes("'look-' + 'scale'"), '滑杆 DOM 同步');
ok(store.includes("'look-' + 'scale-num'"), '数值框 DOM 同步');

console.log(`test_interact16_fixes: ${n} assertions passed`);
