// interact.31 性能模式：待机降帧上限、无变化零重绘、忙碌全帧、关闭逐值恢复
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import {
  perfModeOn, perfBusy, perfTickDelayMs, perfRenderInterval,
  perfParticleDensity, perfParticleCount, perfMicroQuantSteps, perfPollInterval,
  PERF_IDLE_TICK_MS,
} from '../src/js/shared/perf_mode.js';
import { loadConfig, serializeConfig, DEFAULTS } from '../src/js/config.js';
import { diffPanelPatch, snapshotPanelState } from '../src/js/shared/save_merge.js';

let n = 0;
const eq = (a, b, m) => { assert.strictEqual(a, b, m); n++; };
const ok = (v, m) => { assert.ok(v, m); n++; };

// 默认关 / 老配置兼容
eq(perfModeOn(null), false, '无配置关');
eq(perfModeOn({}), false, '老配置无键关');
eq(perfModeOn({ perf_mode: 0 }), false, '0 关');
eq(perfModeOn({ perf_mode: 1 }), true, '1 开');
eq(DEFAULTS.pet.perf_mode, 0, '默认关');

// 关闭逐值恢复原行为
eq(perfTickDelayMs({ on: false, hidden: true, highRate: true, busy: true }), 250, '关隐藏250');
eq(perfTickDelayMs({ on: false, hidden: false, highRate: true, busy: false }), 0, '关高频0');
eq(perfTickDelayMs({ on: false, hidden: false, highRate: false, busy: true }), 32, '关待机32');
eq(perfRenderInterval({ on: false, busy: true }), 1 / 30, '关渲染1/30');
eq(perfParticleDensity(false), 1, '关密度1');
eq(perfParticleCount(false, 8), 8, '关粒子不变');
eq(perfMicroQuantSteps(false), 60, '关微动60档');
eq(perfPollInterval(false, false, 0.2), 0.2, '关轮询不变');

// 开启待机降帧上限 12-15fps
eq(perfTickDelayMs({ on: true, hidden: false, highRate: true, busy: false }), PERF_IDLE_TICK_MS, '开待机72ms');
ok(1000 / PERF_IDLE_TICK_MS >= 12 && 1000 / PERF_IDLE_TICK_MS <= 15, '待机12-15fps');
eq(perfRenderInterval({ on: true, busy: false }), 1 / 14, '开待机渲染1/14');
eq(perfTickDelayMs({ on: true, hidden: true, busy: false }), 250, '开隐藏250');

// 忙碌全帧：拖拽/抛飞/互动/提醒/预览
for (const k of ['dragging', 'phys', 'slide', 'blend', 'holdStartAt', 'ring', 'remind', 'hoverPreview', 'previewActive', 'say', 'particlesActive']) {
  eq(perfBusy({ [k]: true }), true, `忙碌 ${k}`);
  eq(perfTickDelayMs({ on: true, hidden: false, busy: perfBusy({ [k]: true }) }), 0, `忙碌全帧 ${k}`);
  eq(perfRenderInterval({ on: true, busy: true }), 0, '忙碌渲染不限');
}
eq(perfBusy({}), false, '待机不忙');
eq(perfBusy(null), false, '空不忙');

// 状态序列：待机->拖拽->松手回落；开关热切换
{
  const seq = [
    { on: true, busy: false, want: PERF_IDLE_TICK_MS },
    { on: true, busy: true, want: 0 },
    { on: true, busy: false, want: PERF_IDLE_TICK_MS },
    { on: false, busy: false, want: 32 },
    { on: false, busy: true, want: 32 }, // 关时 busy 不影响原 highRate 口径
  ];
  for (const s of seq) eq(perfTickDelayMs({ ...s, hidden: false, highRate: false }), s.want, '序列延迟');
}

// 无变化零重绘模拟（与 main 渲染门控同口径）
function renders({ on, busy, needs, frames }) {
  let last = -1; let count = 0;
  for (let i = 0; i < frames; i++) {
    const t = i / 60;
    if (busy || (t - last >= perfRenderInterval({ on, busy }) && needs)) { count++; last = t; }
  }
  return count;
}
eq(renders({ on: true, busy: false, needs: false, frames: 600 }), 0, '开无变化零重绘');
eq(renders({ on: false, busy: false, needs: false, frames: 600 }), 0, '关无变化零重绘');
ok(renders({ on: true, busy: false, needs: true, frames: 600 }) <= 145, '开待机10秒渲染≤145');
ok(renders({ on: false, busy: false, needs: true, frames: 600 }) >= 190, '关待机约30fps');
eq(renders({ on: true, busy: true, needs: true, frames: 60 }), 60, '拖拽全帧60');

// 粒子/微动/轮询
eq(perfParticleDensity(true), 0.5, '开密度减半');
eq(perfParticleCount(true, 8), 4, '开粒子减半');
eq(perfParticleCount(true, 1), 1, '粒子至少1');
eq(perfMicroQuantSteps(true), 30, '开微动30档');
eq(perfPollInterval(true, false, 0.2), 0.4, '开待机轮询翻倍');
eq(perfPollInterval(true, true, 0.2), 0.2, '开忙碌轮询原值');

// 配置往返 pet.ini
{
  const cfg = loadConfig('[pet]\nperf_mode = 1\n', []);
  eq(cfg.pet.perf_mode, 1, 'ini读1');
  const text = serializeConfig(cfg);
  ok(text.includes('perf_mode = 1'), 'ini写1');
  eq(loadConfig(text, []).pet.perf_mode, 1, '往返保留');
  const old = loadConfig('[pet]\nsize = 100\n', []);
  eq(old.pet.perf_mode, 0, '老ini默认关');
  ok(serializeConfig(old).includes('perf_mode = 0'), '老ini写0');
}

// 面板保存字段下发（热生效通道）
{
  const cfg = loadConfig('', []);
  const base = snapshotPanelState(cfg, {});
  cfg.pet.perf_mode = 1;
  const patch = diffPanelPatch(base, cfg, {});
  eq(patch.pet.perf_mode, 1, 'patch含perf_mode');
}

// 接线静态断言
const main = readFileSync(new URL('../src/js/pet/main.js', import.meta.url), 'utf8');
ok(main.includes('perfTickDelayMs('), 'main调度接线');
ok(main.includes('perfRenderInterval(_perf)'), 'main渲染门控接线');
ok(main.includes("petChanged('perf_mode')"), '热生效接线');
ok(main.includes('engine.perfMode = _perf.on'), 'engine同步');
const setup = readFileSync(new URL('../src/js/panel/page_setup.js', import.meta.url), 'utf8');
ok((setup.match(/perf_mode/g) || []).length >= 2, '设置页双端开关');
const help = readFileSync(new URL('../src/js/panel/page_help.js', import.meta.url), 'utf8');
ok((help.match(/性能模式/g) || []).length >= 2, '帮助双端同步');

console.log(`test_interact31_perf_mode: ${n} assertions passed`);
