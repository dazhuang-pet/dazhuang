// 面板保存字段级合并纯函数（零 DOM 依赖，面板与桌宠共用）
// 面板打开时捕获基线快照，保存时只下发相对基线真正改动的字段；
// 桌宠侧在面板打开期间的改动（滚轮调大小、提醒到期滚动等）不再被旧快照覆盖。

export const PANEL_PET_FIELDS = [
  'character', 'size', 'scale', 'loop', 'action_order', 'seq', 'follow', 'pin', 'clip',
  'music', 'remember', 'skin', 'hide_key',
  'autostart', 'backlight', 'music_peak', 'right_click',
  'key_log', 'pin_topmost', 'beta_update',
  'taskbar_guard', 'zzz', 'snap_edge', 'peek_folder', 'ring_menu', 'shot_enabled', 'shot_key',
  'summon_menu', 'instances', 'inst_collide', 'perf_mode', 'dev_overlay', 'proxy_mode', 'proxy_url', 'char_order',
  'switch_min', 'switch_max', 'frame_speed', 'sign_phrases', 'interact',
  // 角色维度字段（此前未进 keep 清单，播放节奏保存实际丢失，一并纳入）
  'variant_order', 'hip', 'sock_black', 'action_dur', 'action_dwell', 'action_weight',
];

const cloneVal = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const sameVal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// 当前面板状态的字段快照：pet 字段取 cfg.pet，角色维度字段以 charState 为准
export function snapshotPanelState(cfg, charState) {
  const pet = (cfg && cfg.pet) || {};
  const cs = charState || {};
  const fields = {};
  for (const k of PANEL_PET_FIELDS) {
    if (k === 'variant_order') fields[k] = cloneVal(cs.variant_order);
    else if (k === 'hip') fields[k] = cloneVal(cs.hip !== undefined ? cs.hip : pet.hip);
    else if (k === 'sock_black') fields[k] = cloneVal(cs.sock_black !== undefined ? cs.sock_black : pet.sock_black);
    else if (k === 'skin') fields[k] = cloneVal(cs.variant !== undefined ? cs.variant : pet.skin);
    else if (k === 'action_dur' || k === 'action_dwell' || k === 'action_weight') fields[k] = cloneVal(cs[k] || {});
    else fields[k] = cloneVal(pet[k]);
  }
  return {
    pet: fields,
    reminders: cloneVal((cfg && cfg.reminders) || []),
    nextRemindId: (cfg && cfg.nextRemindId) || 0,
    ring: cloneVal((cfg && cfg.ring) || []),
  };
}

// 相对基线的字段级 patch。baseline 为 null（未捕获）时退回全量，兼容旧路径。
export function diffPanelPatch(baseline, cfg, charState, { reminders = false, ring = false } = {}) {
  const cur = snapshotPanelState(cfg, charState);
  const patch = { pet: {} };
  for (const k of PANEL_PET_FIELDS) {
    if (cur.pet[k] === undefined) continue;
    // 身份字段（角色/皮肤）每次保存都下发：导入切换时桌宠解码慢、applied
    // 确认超时会让基线停在旧角色，之后切回基线值 diff 为空、桌宠永不切换，
    // 面板选中与运行时皮肤三方混乱。重发身份字段是幂等的，桌宠侧同值不重载。
    if (k === 'character' || k === 'skin' || !baseline || !sameVal(cur.pet[k], baseline.pet[k])) {
      patch.pet[k] = cloneVal(cur.pet[k]);
    }
  }
  if (reminders) {
    patch.reminderOps = diffReminders(baseline ? baseline.reminders : null, cur.reminders);
    patch.nextRemindId = cur.nextRemindId;
  }
  if (ring) {
    patch.ring = cur.ring.map(it => ({ kind: it.kind, path: it.path, name: it.name || '' }));
  }
  return patch;
}

// 提醒按 id 做增删改 diff，桌宠侧到期滚动/删除的条目不被旧列表复活或回滚
export function diffReminders(baselineList, curList) {
  const cur = Array.isArray(curList) ? curList : [];
  if (!Array.isArray(baselineList)) {
    return { upsert: cur.map(r => ({ ...r })), deleteIds: [], replaceAll: true };
  }
  const baseById = new Map(baselineList.map(r => [r.id, r]));
  const curIds = new Set(cur.map(r => r.id));
  const upsert = cur.filter(r => !baseById.has(r.id) || !sameVal(r, baseById.get(r.id)))
    .map(r => ({ ...r }));
  const deleteIds = baselineList.filter(r => !curIds.has(r.id)).map(r => r.id);
  return { upsert, deleteIds };
}

export function applyReminderOps(currentList, ops) {
  const cur = Array.isArray(currentList) ? currentList.map(r => ({ ...r })) : [];
  if (!ops || typeof ops !== 'object') return cur;
  if (ops.replaceAll) {
    return (Array.isArray(ops.upsert) ? ops.upsert.map(r => ({ ...r })) : [])
      .sort((a, b) => a.due - b.due);
  }
  const deleteIds = new Set(Array.isArray(ops.deleteIds) ? ops.deleteIds : []);
  const byId = new Map(cur.filter(r => !deleteIds.has(r.id)).map(r => [r.id, r]));
  for (const r of (Array.isArray(ops.upsert) ? ops.upsert : [])) {
    if (r && r.id) byId.set(r.id, { ...r });
  }
  return Array.from(byId.values()).sort((a, b) => a.due - b.due);
}

// 保存成功后把已下发字段并入基线；保存期间的新编辑不在 patch 内，仍保持 diff
export function mergeBaselineWithPatch(baseline, patch, cfg, charState) {
  const base = baseline || snapshotPanelState(cfg, charState);
  if (patch && patch.pet) {
    for (const k of Object.keys(patch.pet)) base.pet[k] = cloneVal(patch.pet[k]);
  }
  if (patch && patch.reminderOps) {
    base.reminders = applyReminderOps(base.reminders, patch.reminderOps);
    if (patch.nextRemindId) base.nextRemindId = Math.max(base.nextRemindId || 0, patch.nextRemindId);
  }
  if (patch && Array.isArray(patch.ring)) base.ring = cloneVal(patch.ring);
  return base;
}
