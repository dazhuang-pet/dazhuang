// 桌宠位置边界钳制（纯函数，可在 Node 直接单测）
// 坐标系：桌面物理像素（Windows）/ 逻辑点（macOS），与 pet.ini 保存的 x/y 同系，
// 保存与恢复不做任何缩放换算，往返不漂移（DPI 只影响锚点偏移的物理长度）。
//
// 硬边界：屁股锚点不得低于所在显示器工作区底边（任务栏上沿）。
// 坐在任务栏上的正常形态就是锚点贴底边、双腿垂到工作区外，所以纵向按锚点
// 而不是脚底钳制。头顶约束是软的：人物比工作区还高时优先保锚点不沉入任务栏，
// 头顶允许溢出（旧实现反过来保头顶，大尺寸下锚点被压进任务栏下方）。

export function pickMonitor(monitors, px, py) {
  if (!Array.isArray(monitors) || !monitors.length) return null;
  const hit = monitors.find(m => px >= m.x && px < m.x + m.w && py >= m.y && py < m.y + m.h);
  if (hit) return hit;
  let best = monitors[0], bestD = Infinity;
  for (const m of monitors) {
    const dx = px < m.x ? m.x - px : px > m.x + m.w ? px - (m.x + m.w) : 0;
    const dy = py < m.y ? m.y - py : py > m.y + m.h ? py - (m.y + m.h) : 0;
    const d = dx * dx + dy * dy;
    if (d < bestD) { best = m; bestD = d; }
  }
  return best;
}

// offsets 均为「窗口左上角到该点」的物理像素距离（已按目标屏 scale 换算，
// 或传逻辑值 + scaleOf 回调按目标屏缩放——见 geometry 调用处，传的是函数）。
// 这里统一收函数：off(mon) => {anchorX, anchorY, headY, bodyL, bodyR, needW}
export function clampPetPosition(x, y, monitors, off) {
  const probe = off(null);
  const mon = pickMonitor(monitors, x + probe.anchorX, y + probe.anchorY);
  if (!mon) return [Math.round(x), Math.round(y), null];
  const o = off(mon);
  const workBottom = mon.work_y + mon.work_h;
  const workRight = mon.work_x + mon.work_w;
  let dy = 0;
  const anchorY = y + o.anchorY;
  if (anchorY > workBottom) dy = workBottom - anchorY;
  // 头顶出工作区顶时往下推，但绝不把锚点推过工作区底边
  const headY = y + o.headY;
  if (headY + dy < mon.work_y) {
    dy = Math.min(mon.work_y - headY, workBottom - anchorY);
  }
  // 锚点也不能高过工作区顶（拖到屏幕上方只剩腿垂着不算落位）
  if (anchorY + dy < mon.work_y) dy = mon.work_y - anchorY;
  let dx = 0;
  const bodyL = x + o.bodyL;
  const bodyR = x + o.bodyR;
  if (bodyR < mon.work_x + o.needW) dx = mon.work_x + o.needW - bodyR;
  else if (bodyL > workRight - o.needW) dx = workRight - o.needW - bodyL;
  return [Math.round(x + dx), Math.round(y + dy), mon];
}

// 保存/恢复往返：坐标原样取整，不乘除 DPI，保证 clamp 幂等、多次重启不下沉
export function normalizeSavedPos(x, y) {
  return [Math.round(x), Math.round(y)];
}
