// 多只大壮去重纯逻辑：额外大壮生成/换装/自动轮换时避开主宠与彼此
// pool: 可选 id 数组；taken: 已被其他大壮占用的 id 集合（Set 或数组）
// preferred: 本只原本想用的（存档恢复）；seed: 本只序号，用于错开挑选次序

export function pickDistinct(pool, taken, preferred = '', seed = 0) {
  const list = (Array.isArray(pool) ? pool : []).filter(Boolean);
  if (!list.length) return preferred || '';
  const used = taken instanceof Set ? taken : new Set(taken || []);
  if (preferred && list.includes(preferred) && !used.has(preferred)) return preferred;
  const start = ((Number(seed) || 0) % list.length + list.length) % list.length;
  for (let i = 0; i < list.length; i++) {
    const cand = list[(start + i) % list.length];
    if (!used.has(cand)) return cand;
  }
  // 池子不够分：允许重复，退回 preferred 或按序号错开取一个（时机错开由调用方 dwell 负责）
  if (preferred && list.includes(preferred)) return preferred;
  return list[start];
}

// 自动轮换避让：从候选池里剔除其他大壮正在播的动作；剔完为空则不避让（池子不够允许重复）
export function avoidPool(pool, taken) {
  const list = (Array.isArray(pool) ? pool : []).filter(Boolean);
  const used = taken instanceof Set ? taken : new Set(taken || []);
  if (!used.size) return list;
  const filtered = list.filter(k => !used.has(k));
  return filtered.length ? filtered : list;
}
