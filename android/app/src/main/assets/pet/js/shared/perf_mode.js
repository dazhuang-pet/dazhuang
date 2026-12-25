// 性能模式纯逻辑（零 DOM 依赖）：待机降帧 + 无变化不重绘。
// 关闭时所有数值与加开关前逐值一致；开启且忙碌（拖拽/抛飞/互动/
// 提醒/预览等）自动恢复全帧，结束回落待机降帧。不新增常驻轮询。

export const PERF_IDLE_TICK_MS = 72; // ≈14fps 待机逻辑+渲染上限
export const PERF_RENDER_INTERVAL = 1 / 14;
export const BASE_IDLE_TICK_MS = 32;
export const BASE_RENDER_INTERVAL = 1 / 30;

export function perfModeOn(pet) {
  return !!(pet && pet.perf_mode);
}

// 忙碌 = 需要全帧手感/反馈的状态。入参为普通对象，便于状态序列测试。
export function perfBusy(s) {
  if (!s) return false;
  return !!(s.dragging || s.phys || s.slide || s.blend || s.holdStartAt
    || s.ring || s.ringOpening || s.remind || s.show || s.hoverPreview
    || s.previewActive || s.interactActive || s.say || s.particlesActive);
}

// 下一 tick 延迟：关闭=原行为（隐藏250/高频0/待机32）；
// 开启忙碌=0 全帧，待机=72ms，隐藏仍 250。
export function perfTickDelayMs({ on, hidden, highRate, busy }) {
  if (hidden) return 250;
  if (!on) return highRate ? 0 : BASE_IDLE_TICK_MS;
  return busy ? 0 : PERF_IDLE_TICK_MS;
}

// 渲染间隔门控：关闭=1/30；开启忙碌=0（每帧可画），待机=1/14。
// 是否真画仍由 needsRender 决定，无变化零重绘两档一致。
export function perfRenderInterval({ on, busy }) {
  if (!on) return BASE_RENDER_INTERVAL;
  return busy ? 0 : PERF_RENDER_INTERVAL;
}

// 常开特效粒子密度：开启减半。
export function perfParticleDensity(on) {
  return on ? 0.5 : 1;
}
export function perfParticleCount(on, count) {
  const n = Math.max(1, Math.round(count) || 1);
  return on ? Math.max(1, Math.ceil(n / 2)) : n;
}

// 微动相位量化档数：开启减半（更新频率减半，幅度/周期不变）。
export function perfMicroQuantSteps(on) {
  return on ? 30 : 60;
}

// 轮询间隔：开启且待机时翻倍，忙碌/关闭保持原值。
export function perfPollInterval(on, busy, base) {
  return (on && !busy) ? base * 2 : base;
}
