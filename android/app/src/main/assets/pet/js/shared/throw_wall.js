// 抛飞左右墙反弹（纯函数）：以当前动作可见像素左右边缘判定，
// 不以含透明边/旋转留白的整窗包围盒判定。box 为 actionContentBox 的
// 画布比例盒（帧编译已含 flip/rot/锚点变换）；padL/baseW 为窗口布局逻辑像素，
// scale 为显示器物理缩放。无盒/坏盒回退整窗（旧行为），绝不抛错。
export function visibleThrowEdges({ box, padL = 0, baseW, winW, scale = 1 } = {}) {
  const s = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const W = Number.isFinite(winW) && winW > 0 ? winW : 0;
  const fallback = { left: 0, right: W * s, width: W * s };
  if (!box || ![box.x, box.w, padL, baseW].every(Number.isFinite)
    || !(baseW > 0) || !(box.w > 0)) return fallback;
  const left = Math.max(0, Math.min(W, padL + box.x * baseW)) * s;
  const right = Math.max(0, Math.min(W, padL + (box.x + box.w) * baseW)) * s;
  if (!(right > left)) return fallback;
  return { left, right, width: right - left };
}

// 左右墙碰撞求解：可见左缘 < 工作区左 / 可见右缘 > 工作区右才反弹，
// 落点把可见边缘贴回墙面（透明边可伸出屏幕）。弹性 0.5 与旧逻辑一致。
// 可见宽 > 工作区宽时沿用旧超宽策略：以可见中心越界判定。
export function resolveThrowWallX({ x, vx, left = 0, right, workX, workW, hasLeft = false, hasRight = false } = {}) {
  if (![x, vx, left, right, workX, workW].every(Number.isFinite) || !(right > left) || !(workW > 0)) {
    return { x, vx, bounced: false };
  }
  const width = right - left;
  if (width > workW) {
    const cx = x + (left + right) * 0.5;
    if (!hasLeft && cx < workX) return { x: workX - (left + right) * 0.5, vx: Math.abs(vx) * 0.5, bounced: true };
    if (!hasRight && cx > workX + workW) return { x: workX + workW - (left + right) * 0.5, vx: -Math.abs(vx) * 0.5, bounced: true };
    return { x, vx, bounced: false };
  }
  if (!hasLeft && x + left < workX) {
    return { x: workX - left, vx: Math.abs(vx) * 0.5, bounced: true };
  }
  if (!hasRight && x + right > workX + workW) {
    return { x: workX + workW - right, vx: -Math.abs(vx) * 0.5, bounced: true };
  }
  return { x, vx, bounced: false };
}
