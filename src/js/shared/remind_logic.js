// 提醒触发判定（纯函数）：到期不消费、忙完补触发，过期不丢。
// 旧门控把 panelOpen/peek 也挡住：面板开着不关、贴边偷看不离开时
// 提醒无限期不触发（列表已过期也没动作）。这两者桌宠仍可见/可恢复，
// 不再挡；peek 由主循环先 exitPeek 回位再举牌。
// hidden（用户主动隐藏）/dragging/phys/show/ring 是短暂或主动状态：
// 等待且不消费，状态结束下一轮立即补触发。
// 打字/听歌/互动本就不挡（提醒优先，守护逻辑见 S.remind 检查）。
export function remindStartGate(s) {
  if (!s || s.hidden || s.dragging || s.phys || s.show || s.ring) return 'wait';
  if (s.peek) return 'exit-peek';
  return 'start';
}

// 投掷发射门控：带投掷物的动作只要被播到就会发射，曾导致提醒列表为空、
// 未勾选超时投掷/轮换也扔袜子。非提醒路径只允许两种显式来源：
// 用户在动作页勾选参与轮换（loopOrder 含该动作），或手动预览。
// 提醒超时投掷走 updateRemind 自行发射，不经此门控。
export function throwLaunchAllowed({ inLoop = false, preview = false } = {}) {
  return !!(inLoop || preview);
}

export function isRemindThrowBound(bindings, key) {
  return !!(key && bindings && bindings.remindThrow === key);
}

// 取最早到期的一条（列表未排序/面板合并后顺序变化也不漏最旧的）
export function pickDueReminder(reminders, wallNow) {
  let best = null;
  for (const item of reminders || []) {
    if (!item || !Number.isFinite(item.due) || item.due > wallNow) continue;
    if (!best || item.due < best.due) best = item;
  }
  return best;
}
