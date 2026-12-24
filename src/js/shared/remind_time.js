// 提醒时间呈现纯逻辑（到期时刻 + 倒计时/过期状态）
// 提醒时间呈现：到期时刻 + 倒计时/过期状态；每日提醒按下一 occurrence 计算
export function remindTimeLabel(due, daily, nowSec = Date.now() / 1000) {
  let nextDue = Number(due) || 0;
  if (daily) {
    while (nextDue <= nowSec) nextDue += 86400;
  }
  const diff = nextDue - nowSec;
  if (diff <= 0) {
    const mins = Math.max(1, Math.round(-diff / 60));
    const label = mins < 60 ? `已过期 ${mins} 分钟`
      : mins < 1440 ? `已过期 ${Math.round(mins / 60)} 小时`
      : `已过期 ${Math.round(mins / 1440)} 天`;
    return { nextDue, overdue: true, label };
  }
  const mins = Math.ceil(diff / 60);
  const label = mins < 60 ? `${mins} 分钟后`
    : mins < 1440 ? `${Math.floor(mins / 60)} 小时${mins % 60 ? ` ${mins % 60} 分` : ''}后`
    : `${Math.floor(mins / 1440)} 天后`;
  return { nextDue, overdue: false, label };
}
