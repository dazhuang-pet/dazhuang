// 多只大壮物理碰撞纯函数（零 DOM 依赖，桌宠与测试共用）
// 开关 inst_collide：老配置没有这个键时默认开启，与加开关前的常开行为一致。
export function instCollideEnabled(pet) {
  return !pet || pet.inst_collide !== 0;
}

// 面板 apply patch 里的碰撞开关同步到任意实例（额外大壮不走完整 apply，
// 只同步这一键）：返回是否真的变了，调用方据此立即触发/停止分离。
export function applyInstCollidePatch(pet, patchPet) {
  if (!pet || !patchPet || !('inst_collide' in patchPet)) return false;
  const next = patchPet.inst_collide === 0 ? 0 : 1;
  if ((pet.inst_collide === 0 ? 0 : 1) === next) { pet.inst_collide = next; return false; }
  pet.inst_collide = next;
  return true;
}

// 身体中段矩形碰撞：与同伴重叠时累积水平推力速度。
// self: {ax0, ax1, ay0, ay1} 本体身体矩形（物理坐标）
// peers: [{x, y, w, h, vx}] 同伴窗口矩形与水平速度
// hy/fy: 本体头线/脚线占窗高比例（同伴按同比例估身体纵向范围）
// bodyX0/bodyX1: 身体横向占窗宽比例；slot: 本体槽位（完全重合时定方向）
// （interact.21 起运行时改用下方 collideStep 位置分离，此函数保留兼容旧测试口径）
export function collideVx({ vx = 0, ax0, ax1, ay0, ay1, peers = [], hy, fy, bodyX0, bodyX1, slot = 0 }) {
  let out = vx;
  for (const p of peers) {
    const bx0 = p.x + p.w * bodyX0, bx1 = p.x + p.w * bodyX1;
    const by0 = p.y + p.h * hy, by1 = p.y + p.h * fy;
    if (ax1 <= bx0 || bx1 <= ax0 || ay1 <= by0 || by1 <= ay0) continue;
    const ox = Math.min(ax1 - bx0, bx1 - ax0);
    const diff = (ax0 + ax1) - (bx0 + bx1);
    const dir = Math.abs(diff) < 1 ? (slot % 2 === 0 ? -1 : 1) : (diff < 0 ? -1 : 1);
    out += dir * Math.min(90, ox * 5) + (p.vx || 0) * 0.35;
  }
  return Math.min(1600, Math.max(-1600, out));
}

// interact.21 位置分离求解：旧速度累积公式 4 只同点时槽位奇偶两两同向、
// 同向两只永远叠在一起慢慢挪。改为连通簇目标队形：与本体身体重叠链
// 连通的同伴按 (中心, 槽位) 排序，以簇质心为中心排成间距=身体宽的队形，
// 本体朝自己的目标位平滑移动（指数逼近+最小推进，约 0.3–0.5 秒分离，
// 不过冲不震荡）。贴边时整个队形内移进工作区，不把最边上那只推出去。
// self/peers 中心 cx 为身体中心物理坐标；ay0/ay1 纵向身体范围（纵向错开不碰撞）；
// minCx/maxCx 为本体中心允许范围（工作区），缺省不限。
export function collideStep({ cx, ay0, ay1, bodyW, peers = [], slot = 0, dt = 0.04, minCx = -Infinity, maxCx = Infinity }) {
  if (!(bodyW > 0) || !(dt > 0)) return 0;
  const nodes = [{ cx, slot, self: true }];
  for (const p of peers) {
    if (ay1 <= p.ay0 || p.ay1 <= ay0) continue; // 纵向错开不碰撞
    nodes.push({ cx: p.cx, slot: p.slot || 0 });
  }
  // 与本体身体重叠链连通的簇（A 叠 B、B 叠 C 时三只一起排队形）
  const inCluster = new Set([0]);
  let grew = true;
  while (grew) {
    grew = false;
    for (let i = 1; i < nodes.length; i++) {
      if (inCluster.has(i)) continue;
      for (const j of inCluster) {
        if (Math.abs(nodes[i].cx - nodes[j].cx) < bodyW) { inCluster.add(i); grew = true; break; }
      }
    }
  }
  const cluster = [...inCluster].map(i => nodes[i]);
  if (cluster.length < 2) return 0;
  cluster.sort((a, b) => (a.cx - b.cx) || (a.slot - b.slot));
  const rank = cluster.findIndex(c => c.self);
  const centroid = cluster.reduce((s, c) => s + c.cx, 0) / cluster.length;
  const half = (cluster.length - 1) / 2;
  let desired = centroid + (rank - half) * bodyW;
  // 队形贴边内移：最边目标超出工作区时整队平移进来（队形比工作区还宽则靠左）
  const formL = centroid - half * bodyW, formR = centroid + half * bodyW;
  let shift = 0;
  if (formL < minCx) shift = minCx - formL;
  if (formR + shift > maxCx) shift = maxCx - formR;
  desired += shift;
  const diff = desired - cx;
  if (Math.abs(diff) < 0.5) return 0;
  const k = 1 - Math.exp(-dt / 0.09);
  const minStep = bodyW * dt / 0.32; // 尾段不拖沓：保证有限时间分离
  const cap = bodyW * 0.6; // 单步上限：平滑滑开不瞬移
  const step = Math.min(cap, Math.abs(diff), Math.max(Math.abs(diff) * k, minStep));
  return Math.sign(diff) * step;
}
