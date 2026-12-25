// 抛飞卡帧回归：精确弹道积分帧率无关、位移平滑、IPC 去重、抛飞期跳过掩膜/无变化重绘
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const phys = readFileSync(new URL('../src/js/pet/physics.js', import.meta.url), 'utf8');
const main = readFileSync(new URL('../src/js/pet/main.js', import.meta.url), 'utf8');
const state = readFileSync(new URL('../src/js/pet/state.js', import.meta.url), 'utf8');
const win = readFileSync(new URL('../src-tauri/src/win.rs', import.meta.url), 'utf8');

let n = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); n++; };

// 1. 精确弹道积分公式在源码中，且顺序为先位移后速度
ok(phys.includes('p.y += p.vy * dt + 0.5 * GRAVITY * s * dt * dt'), '精确弹道积分');
ok(phys.indexOf('0.5 * GRAVITY') < phys.indexOf('p.vy += GRAVITY'), '先位移后更新速度');
ok(phys.includes('dt = Math.min(Math.max(dt, 0), 0.05)'), 'dt 钳制 0.05 保留');

// 2. 帧率无关：30/60/120/144Hz 与掉帧序列，0.5s 处 y 一致（解析值 -575）
function simulate(frameDts) {
  let y = 0, vy = -1800; const G = 2600;
  for (const dt0 of frameDts) {
    const dt = Math.min(Math.max(dt0, 0), 0.05);
    y += vy * dt + 0.5 * G * dt * dt;
    vy += G * dt;
  }
  return y;
}
for (const hz of [30, 60, 120, 144]) {
  const y = simulate(Array.from({ length: hz / 2 }, () => 1 / hz));
  ok(Math.abs(y - -575) < 1e-6, `${hz}Hz y@0.5s=${y}`);
}
// 掉帧+抖动序列总时长 0.5s，结果仍一致
const jitter = [];
let acc = 0, i = 0;
while (acc < 0.5) { const d = [0.008, 0.025, 0.0167, 0.05, 0.0167][i++ % 5]; jitter.push(Math.min(d, 0.5 - acc)); acc += jitter[jitter.length - 1]; }
ok(Math.abs(simulate(jitter) - -575) < 1e-6, '抖动/掉帧序列 y 一致');

// 3. 位移平滑单调：60Hz 上抛段每帧 |dy| 单调递减、无停顿帧（dy=0）无跳变
{
  let y = 0, vy = -1800; const G = 2600, dt = 1 / 60, dys = [];
  for (let k = 0; k < 30; k++) {
    const dy = vy * dt + 0.5 * G * dt * dt;
    dys.push(dy); y += dy; vy += G * dt;
  }
  ok(dys.every(d => d < 0), '上抛段 dy 恒负无停顿');
  ok(dys.every((d, k) => k === 0 || Math.abs(d) < Math.abs(dys[k - 1])), '|dy| 单调递减');
  const steps = dys.slice(1).map((d, k) => Math.abs(d - dys[k]));
  ok(Math.max(...steps) < 1.0, '相邻帧位移差 <1px 无跳变');
}

// 4. rAF 时间戳驱动 tick
ok(main.includes('export function tick(rafTs)'), 'tick 接收 rAF 时间戳');
ok(main.includes('rafTs / 1000'), 'rAF 时间戳换算秒');

// 5. 抛飞期间跳过掩膜回读，落定补 maskForce
// 安卓分支把拖拽/抛飞/blend 合并进 maskBlocked，桌面分支仍是「拖拽或抛飞就跳过」
ok(main.includes('!maskBlocked') && main.includes('(S.dragging || S.phys)'), '掩膜回读抛飞期跳过');
ok(phys.includes('S.maskForce = true'), 'finishThrow 补掩膜');

// 6. 抛飞无变化跳过重绘，常开特效不冻
ok(main.includes('physVisualSame'), '抛飞无变化跳过重绘');
ok(main.includes('r.alwaysOn === true'), '常开特效不跳过');

// 7. IPC 去重：相同矩形不重复发送
ok(state.includes('rectLastSent'), 'pushWindowRect 去重');
ok(state.includes('ref.x === rx && ref.y === ry'), '去重比较坐标');

// 8. 纯移动异步 SetWindowPos，resize 仍同步
ok(win.includes('SWP_NOSIZE | SWP_ASYNCWINDOWPOS'), '纯移动异步投递');

console.log(`test_throw_smooth: ${n} assertions passed`);
