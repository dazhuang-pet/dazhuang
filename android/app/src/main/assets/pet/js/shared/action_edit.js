// 动作编辑（面板弹窗）与角色助手共用同一份动作数据的读写口径。
// 角色助手把锚点/抓点/眼睛/微动/特效写在 skinOverrides[变体]（有效值），
// 基础 frames/blink 是共享基线，两者数值可以不同。面板编辑必须：
// 1) 显示有效值（ov 优先），不能显示基础帧值；
// 2) 保存时以原始清单动作深拷贝为底、只 patch 用户改的字段，
//    未改字段（含 refSize/眼睛/微动/未知字段）逐值保留；
// 3) 锚点/s 改动写回它读自的槽位（有 ov 写 ov，无 ov 写基础帧），
//    未改动不触碰任何槽位——只勾绑定保存绝不偏移锚点。
const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const num = v => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : null);

function variantOv(act, variant) {
  const ov = act && act.skinOverrides && variant ? act.skinOverrides[variant] : null;
  return ov && typeof ov === 'object' ? ov : null;
}

// 面板编辑弹窗应显示/回填的有效字段（与角色助手 effectiveFrameParams 同口径：
// ov 优先，其次基础帧；闭眼帧/投掷物同理 ov 优先）
export function effectiveActionEditFields(act, variant) {
  const f0 = (act && act.frames && act.frames[0]) || {};
  const ov = variantOv(act, variant);
  const pick = k => {
    const ovV = ov ? num(ov[k]) : null;
    return ovV !== null ? ovV : num(f0[k]);
  };
  const ovBlink = ov && ov.blink && typeof ov.blink === 'object' ? ov.blink : null;
  const baseBlink = act && act.blink && typeof act.blink === 'object' ? act.blink : {};
  const closedFile = (ovBlink && ovBlink.closedFile) || baseBlink.closedFile || '';
  const hasOvProj = !!(ov && Object.prototype.hasOwnProperty.call(ov, 'projectile'));
  const proj = hasOvProj ? ov.projectile : (act && act.projectile);
  return {
    ax: pick('ax'), ay: pick('ay'), s: pick('s'),
    closedFile: closedFile || '',
    projectileFile: (proj && proj.file) || '',
    hasOverride: !!ov,
  };
}

// 组装保存对象：rawAction 为清单原始动作（深拷贝底），existingAct 为规范化动作
// （新动作传 null）。edits 为弹窗当前值；与有效值相同的锚点/s/闭眼/投掷不 patch。
export function buildActionEditSave({ existingAct, rawAction, variant, edits }) {
  const isNew = !existingAct;
  const base = rawAction && typeof rawAction === 'object'
    ? clone(rawAction)
    : (existingAct ? clone(existingAct) : {});
  if (!rawAction && existingAct) {
    // 规范化动作带派生字段，落盘前去掉，避免污染清单
    delete base.legacyVariantId;
    if (!base.grabPoint) delete base.grabPoint;
    if (!base.projectile) delete base.projectile;
    if (!base.skinOverrides) delete base.skinOverrides;
  }
  const eff = isNew
    ? { ax: null, ay: null, s: null, closedFile: '', projectileFile: '', hasOverride: false }
    : effectiveActionEditFields(existingAct, variant);

  base.id = edits.id;
  base.label = edits.label;
  base.category = edits.category;
  base.playback = edits.playback;
  base.frameDur = Math.min(5, Math.max(0.02, Number(edits.frameDur) || 0.24));
  if (!Array.isArray(base.dwell) || base.dwell.length < 2) base.dwell = [8, 18];

  // frames：同文件逐字段保留（含 refSize/noLegacyRef/proxySize/rot/flip/dur）；
  // 换了新图只保留 dur/rot/flip（旧图 refSize 对新图无效）
  const oldFrames = Array.isArray(base.frames) ? base.frames : [];
  const sources = Array.isArray(edits.frameSources) ? edits.frameSources : [];
  base.frames = sources.map((file, idx) => {
    const prev = oldFrames[idx] && typeof oldFrames[idx] === 'object' ? oldFrames[idx] : {};
    if (prev.file === file) return { ...clone(prev), file };
    const entry = { file };
    if (Number.isFinite(prev.dur)) entry.dur = prev.dur;
    if (Number(prev.rot)) entry.rot = Number(prev.rot);
    if (prev.flipX) entry.flipX = true;
    if (prev.flipY) entry.flipY = true;
    return entry;
  });

  // 锚点/s：仅用户改动时写回读自的槽位；写 ov 时先补齐未改项的有效值，
  // 避免局部覆盖让其余两项回落基础值漂移（与角色助手 ensureWritable 同口径）
  const ax = num(edits.ax), ay = num(edits.ay);
  const sRaw = num(edits.s);
  const s = sRaw !== null && sRaw > 0 ? Math.min(20, Math.max(0.01, sRaw)) : null;
  const anchorChanged = ax !== eff.ax || ay !== eff.ay || s !== eff.s;
  if (isNew) {
    const f0 = base.frames[0] || (base.frames[0] = { file: sources[0] || '' });
    if (ax !== null) f0.ax = Math.round(ax);
    if (ay !== null) f0.ay = Math.round(ay);
    if (s !== null && s > 0) f0.s = s;
  } else if (anchorChanged) {
    if (eff.hasOverride) {
      if (!base.skinOverrides || typeof base.skinOverrides !== 'object') base.skinOverrides = {};
      const ov = base.skinOverrides[variant] && typeof base.skinOverrides[variant] === 'object'
        ? base.skinOverrides[variant] : (base.skinOverrides[variant] = {});
      // 清空=删 ov 值回落自动（placeholder「留空自动」），与无 ov 路径一致；
      // 旧逻辑清空仍保留旧 ov，改不动
      if (ax !== null) ov.ax = Math.round(ax); else delete ov.ax;
      if (ay !== null) ov.ay = Math.round(ay); else delete ov.ay;
      if (s !== null) ov.s = s; else delete ov.s;
      ov.userEdited = true;
      base.userEdited = true;
    } else {
      const f0 = base.frames[0] || (base.frames[0] = { file: sources[0] || '' });
      if (ax !== null) f0.ax = Math.round(ax); else delete f0.ax;
      if (ay !== null) f0.ay = Math.round(ay); else delete f0.ay;
      if (s !== null && s > 0) f0.s = s; else delete f0.s;
    }
  }

  // 闭眼帧：未改不动 blink/ov.blink；改/清写读自的槽位并保留眼睛框等字段
  const closed = edits.closedSource || '';
  if (closed !== (eff.closedFile || '')) {
    const ov = eff.hasOverride && base.skinOverrides ? base.skinOverrides[variant] : null;
    if (ov) {
      const blink = ov.blink && typeof ov.blink === 'object' ? ov.blink : (ov.blink = {});
      if (closed) { blink.mode = 'frame'; blink.closedFile = closed; }
      else {
        delete blink.closedFile;
        if (blink.mode === 'frame') blink.mode = 'auto';
      }
      blink.userEdited = true;
    } else if (closed) {
      base.blink = { ...(base.blink && typeof base.blink === 'object' ? base.blink : {}),
        mode: 'frame', closedFile: closed };
    } else if (base.blink && typeof base.blink === 'object') {
      delete base.blink.closedFile;
      if (base.blink.mode === 'frame') base.blink.mode = 'none';
    }
  } else if (!base.blink || typeof base.blink !== 'object') {
    base.blink = { mode: 'none' };
  }

  // 投掷物：未改不动；改/清写读自的槽位并保留 launchFrame/origin
  const projFile = edits.projectileSource || '';
  if (projFile !== (eff.projectileFile || '')) {
    const ov = eff.hasOverride && base.skinOverrides ? base.skinOverrides[variant] : null;
    const hasOvProj = !!(ov && Object.prototype.hasOwnProperty.call(ov, 'projectile'));
    if (projFile) {
      const prev = (hasOvProj ? ov.projectile : base.projectile) || {};
      const next = { ...clone(prev), file: projFile };
      if (hasOvProj) ov.projectile = next; else base.projectile = next;
    } else if (hasOvProj) {
      ov.projectile = null;
    } else if (ov && base.projectile) {
      ov.projectile = null; // 基础层有、当前变体清除：ov 置 null 遮蔽，不动其他变体
    } else {
      delete base.projectile;
    }
  }
  return base;
}

// bindingsPatch 应用（与原生 upsert 同口径，供审计模拟与面板预期一致）
export function applyBindingsPatch(bindings, actId, patch) {
  const out = { ...(bindings || {}) };
  for (const [slot, bound] of Object.entries(patch || {})) {
    if (bound) out[slot] = actId;
    else if (out[slot] === actId) delete out[slot];
  }
  return out;
}
