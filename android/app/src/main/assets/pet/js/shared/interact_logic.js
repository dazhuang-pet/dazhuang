// 头部互动纯逻辑（零 DOM 依赖，供 pet/interact 与单元测试共用）
// 头部判定口径：当前动作 blink.eyeFixed 双眼框外扩推导头部区域，
// 不假设头在上方——侧卧头在右侧、抱腿头偏低、倒立/翻滚都按眼位走。

export const INTERACT = {
  pokeMaxDur: 0.45,        // 戳：按下到松手最长时长（秒）
  pokeMaxDist: 14,         // 戳：最大位移（CSS px）
  pressDur: 0.6,           // 按压头部触发时长（秒）
  pressMaxDist: 14,        // 按压期间允许的最大位移（CSS px）
  petMinPath: 56,          // 摸头：往复轨迹累计长度下限（CSS px）
  petMaxDist: 84,          // 摸头：离起点最大距离上限（超过视为拖拽）
  petMinReversals: 1,      // 摸头：方向反转次数下限
  angerWarnAt: 4,          // 连戳到此次数警告
  angerCryAt: 7,           // 连戳到此次数哭
  angerDecayGap: 2.5,      // 两次戳间隔超过此秒数，怒气清零重计
  petAngerRelief: 2,       // 摸头一次消减的怒气
  cryHoldDur: 4.0,         // 哭状态持续秒数
};

const finite = v => Number.isFinite(Number(v));

/**
 * 由双眼框（原图坐标 [x0,y0,x1,y1,deg?]）外扩推导头部框。
 * 眼距决定头宽量级：左右各扩 0.62 倍眼框并集宽，向上扩盖住头发/额头，
 * 向下扩盖住下巴。单眼（翻滚等）时并集宽很小，用原图宽比例保底。
 * 返回 {x0,y0,x1,y1,cx,cy} 或 null（无有效眼框）。
 */
export function headBoxFromEyes(boxes, iw = 0, ih = 0) {
  if (!Array.isArray(boxes)) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, n = 0;
  for (const b of boxes) {
    if (!Array.isArray(b) || b.length < 4) continue;
    const [bx0, by0, bx1, by1] = b.map(Number);
    if (![bx0, by0, bx1, by1].every(Number.isFinite)) continue;
    x0 = Math.min(x0, bx0, bx1); x1 = Math.max(x1, bx0, bx1);
    y0 = Math.min(y0, by0, by1); y1 = Math.max(y1, by0, by1);
    n++;
  }
  if (!n) return null;
  const spanW = Math.max(x1 - x0, finite(iw) && iw > 0 ? iw * 0.13 : 24);
  const spanH = Math.max(y1 - y0, 12);
  const padX = spanW * 0.62;
  const padTop = spanH * 2.6 + 8;
  const padBottom = spanH * 2.1 + 8;
  const box = {
    x0: x0 - padX, y0: y0 - padTop,
    x1: x1 + padX, y1: y1 + padBottom,
  };
  box.cx = (box.x0 + box.x1) / 2;
  box.cy = (box.y0 + box.y1) / 2;
  return box;
}

export function pointInBox(box, x, y) {
  return !!box && x >= box.x0 && x <= box.x1 && y >= box.y0 && y <= box.y1;
}

/**
 * 画布坐标 -> 原图坐标（projectFramePoint 的逆变换）：
 * 正变换为 anchor + R(rot)·diag(flipX,flipY)·s·(src - a)，
 * 逆变换先绕锚点反旋转，再除以镜像缩放，最后加回 a。
 */
export function inverseFramePoint(layout, cx, cy) {
  const s = (layout && finite(layout.s) && Number(layout.s) > 0) ? Number(layout.s) : 1;
  const ax = (layout && finite(layout.ax)) ? Number(layout.ax)
    : ((layout && finite(layout.iw)) ? Number(layout.iw) * 0.5 : 0);
  const ay = (layout && finite(layout.ay)) ? Number(layout.ay)
    : ((layout && finite(layout.ih)) ? Number(layout.ih) * 0.85 : 0);
  const pivotX = (layout && finite(layout.anchorX)) ? Number(layout.anchorX)
    : ((layout && finite(layout.dx)) ? Number(layout.dx) : 0) + ax * s;
  const pivotY = (layout && finite(layout.anchorY)) ? Number(layout.anchorY)
    : ((layout && finite(layout.dy)) ? Number(layout.dy) : 0) + ay * s;
  const rad = -(((layout && Number(layout.rot)) || 0) * Math.PI / 180);
  const cosA = Math.cos(rad), sinA = Math.sin(rad);
  const dx = cx - pivotX, dy = cy - pivotY;
  const px = dx * cosA - dy * sinA;
  const py = dx * sinA + dy * cosA;
  return [
    ax + px / ((layout && layout.flipX ? -1 : 1) * s),
    ay + py / ((layout && layout.flipY ? -1 : 1) * s),
  ];
}

/** 连戳怒气状态机：poke 返回等级 0=单戳 1=警告 2=哭；间隔过长清零重计。 */
export function createAngerState() {
  return { count: 0, lastPokeAt: -Infinity, cryUntil: 0 };
}

export function angerPoke(state, t, cfg = INTERACT) {
  if (t < state.cryUntil) return 2;
  if (t - state.lastPokeAt > cfg.angerDecayGap) state.count = 0;
  state.count += 1;
  state.lastPokeAt = t;
  if (state.count >= cfg.angerCryAt) {
    state.count = 0;
    state.cryUntil = t + cfg.cryHoldDur;
    return 2;
  }
  return state.count >= cfg.angerWarnAt ? 1 : 0;
}

export function angerRelieve(state, amount = INTERACT.petAngerRelief) {
  state.count = Math.max(0, state.count - amount);
  return state.count;
}

/** 轨迹统计：累计长度、离起点最大距离、方向反转次数（相邻段夹角 > 120°）。 */
export function trackStats(points) {
  let pathLen = 0, maxDist = 0, reversals = 0;
  if (!Array.isArray(points) || points.length < 2) return { pathLen, maxDist, reversals };
  const [sx, sy] = points[0];
  let prevDx = 0, prevDy = 0;
  for (let i = 1; i < points.length; i++) {
    const dx = points[i][0] - points[i - 1][0];
    const dy = points[i][1] - points[i - 1][1];
    const seg = Math.hypot(dx, dy);
    pathLen += seg;
    maxDist = Math.max(maxDist, Math.hypot(points[i][0] - sx, points[i][1] - sy));
    if (seg >= 4 && (prevDx || prevDy)) {
      const prevLen = Math.hypot(prevDx, prevDy);
      const cos = (dx * prevDx + dy * prevDy) / (seg * prevLen);
      if (cos < -0.5) reversals += 1;
    }
    if (seg >= 4) { prevDx = dx; prevDy = dy; }
  }
  return { pathLen, maxDist, reversals };
}

/**
 * 手势分类（松手时判定；press/pet 也可在进行中用同一口径提前触发）：
 * 返回 'poke' | 'press' | 'pet' | 'drag' | 'none'
 */
export function classifyGesture(g, cfg = INTERACT) {
  const dur = Number(g && g.dur) || 0;
  const maxDist = Number(g && g.maxDist) || 0;
  const pathLen = Number(g && g.pathLen) || 0;
  const reversals = Number(g && g.reversals) || 0;
  if (pathLen >= cfg.petMinPath && reversals >= cfg.petMinReversals
    && maxDist <= cfg.petMaxDist) return 'pet';
  if (dur >= cfg.pressDur && maxDist <= cfg.pressMaxDist) return 'press';
  if (dur <= cfg.pokeMaxDur && maxDist <= cfg.pokeMaxDist) return 'poke';
  if (maxDist > cfg.petMaxDist) return 'drag';
  return 'none';
}

/** 桌面悬停滑过头判定：单次滑过（不要求往复反转）轨迹够长即算摸头。
 *  按住摸头仍走 classifyGesture 的往复口径；悬停只是划过，要求反转会让
 *  自然滑过永远不触发、看不到爱心（interact.28）。maxDist 放宽到 1.6 倍，
 *  大尺寸桌宠横滑过整张脸也不超限。 */
export function hoverStrokePet(stats, cfg = INTERACT) {
  const pathLen = Number(stats && stats.pathLen) || 0;
  const maxDist = Number(stats && stats.maxDist) || 0;
  return pathLen >= cfg.petMinPath && maxDist <= cfg.petMaxDist * 1.6;
}

// ---------- 台词与互动配置（interact.2） ----------
export const INTERACT_LINE_CATS = ['poke', 'press', 'angry', 'cry', 'body', 'pet'];
export const INTERACT_LINE_LABELS = {
  poke: '戳头', press: '按压头部', angry: '连戳警告',
  cry: '连戳哭泣', body: '戳身体', pet: '摸头',
};
export const DEFAULT_INTERACT_LINES = {
  poke: ['干嘛。', '别戳啦。', '嗯？有事？'],
  press: ['头要扁了！', '轻点轻点！'],
  angry: ['不许连戳！', '再戳我生气了！'],
  cry: ['……呜。', '呜呜，别戳了……'],
  body: ['嗯？'],
  pet: [], // 摸头默认只冒爱心不说话，用户可自己加台词
};
export const INTERACT_LINE_MAX_LEN = 60;
export const INTERACT_LINE_MAX_COUNT = 20;

/** 规范化一类台词：接受数组或换行文本，去空行、截断超长、限条数。 */
export function normalizeLineList(raw) {
  const arr = Array.isArray(raw) ? raw
    : (typeof raw === 'string' ? raw.split(/\r?\n/) : []);
  const out = [];
  for (const item of arr) {
    const s = String(item == null ? '' : item).trim().slice(0, INTERACT_LINE_MAX_LEN);
    if (s) out.push(s);
    if (out.length >= INTERACT_LINE_MAX_COUNT) break;
  }
  return out;
}

/**
 * 规范化台词表：只保留合法类别中「明确给出」的键。
 * 键存在（含空数组）= 已设定（空数组表示不弹气泡）；
 * 键不存在 = 未设定，解析时向下回退（角色包 -> 全局默认）。
 */
export function normalizeInteractLines(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const cat of INTERACT_LINE_CATS) {
    if (Object.prototype.hasOwnProperty.call(raw, cat)) {
      out[cat] = normalizeLineList(raw[cat]);
    }
  }
  return out;
}

/**
 * 解析某类台词并随机抽一句：
 * 用户设定（含清空）> 角色包 interactLines > 全局默认；抽不到返回 ''（不弹气泡）。
 */
export function pickInteractLine(userLines, charLines, cat, rand = Math.random) {
  let list = null;
  if (userLines && Object.prototype.hasOwnProperty.call(userLines, cat)) {
    list = normalizeLineList(userLines[cat]);
  } else if (charLines && Object.prototype.hasOwnProperty.call(charLines, cat)) {
    list = normalizeLineList(charLines[cat]);
  } else {
    list = DEFAULT_INTERACT_LINES[cat] || [];
  }
  if (!list.length) return '';
  const i = Math.min(list.length - 1, Math.max(0, Math.floor(rand() * list.length)));
  return list[i];
}

/** 当前生效台词表（面板展示用）：用户设定 > 角色包 > 默认，逐类合并。 */
export function effectiveInteractLines(userLines, charLines) {
  const out = {};
  for (const cat of INTERACT_LINE_CATS) {
    if (userLines && Object.prototype.hasOwnProperty.call(userLines, cat)) {
      out[cat] = normalizeLineList(userLines[cat]);
    } else if (charLines && Object.prototype.hasOwnProperty.call(charLines, cat)) {
      out[cat] = normalizeLineList(charLines[cat]);
    } else {
      out[cat] = (DEFAULT_INTERACT_LINES[cat] || []).slice();
    }
  }
  return out;
}

export const INTERACT_SWITCHES = ['enabled', 'poke', 'press', 'pet', 'escalate', 'bubble', 'particles',
  'fxEmotion', 'fxAmbient', 'fxFeedback'];
export const INTERACT_ACTION_SLOTS = ['poke', 'pet', 'press', 'angry', 'cry'];

const clampNum = (v, lo, hi, dflt) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};

/**
 * 互动配置规范化（旧配置无此字段/字段损坏时全默认，向后兼容）：
 * 开关默认全开；阈值钳制 warn 2~20、cry 必须 > warn 且 ≤30、按压 0.3~2 秒；
 * lines 只保留用户明确设定的类别；actions 为槽位->动作 id 的用户覆盖（空=用角色绑定）。
 */
export function normalizeInteractConfig(raw) {
  const src = (raw && typeof raw === 'object') ? raw : {};
  const cfg = {};
  for (const k of INTERACT_SWITCHES) cfg[k] = src[k] === undefined ? 1 : (src[k] ? 1 : 0);
  cfg.warnAt = Math.round(clampNum(src.warnAt, 2, 20, INTERACT.angerWarnAt));
  cfg.cryAt = Math.round(clampNum(src.cryAt, cfg.warnAt + 1, 30, Math.max(INTERACT.angerCryAt, cfg.warnAt + 1)));
  cfg.pressDur = Math.round(clampNum(src.pressDur, 0.3, 2, INTERACT.pressDur) * 100) / 100;
  cfg.lines = normalizeInteractLines(src.lines);
  cfg.actions = {};
  const rawActions = (src.actions && typeof src.actions === 'object') ? src.actions : {};
  for (const slot of INTERACT_ACTION_SLOTS) {
    const v = rawActions[slot];
    if (typeof v === 'string' && v.trim()) cfg.actions[slot] = v.trim();
  }
  cfg.seenGuide = src.seenGuide ? 1 : 0;
  return cfg;
}

export function defaultInteractConfig() {
  return normalizeInteractConfig(null);
}

/**
 * 互动抑制规则（纯函数，pet/interact 与测试共用）：
 * kind: poke|press|pet|body；flags 为当前状态快照。
 * 优先级：总开关 > 分项开关 > 硬状态（隐藏/提醒/偷看/抛飞/圆环/预览/未就绪）
 * > 软状态（打字/听歌/面板打开时只抑制悬停摸头与戳，不打断进行中的提醒类动作）。
 * 额外大壮（非主宠）不响应互动，避免多窗口重复触发。
 */
export function interactAllowed(cfg, kind, flags = {}) {
  const c = normalizeInteractConfig(cfg);
  if (!c.enabled) return false;
  if (kind === 'poke' && !c.poke) return false;
  if (kind === 'body' && !c.poke) return false;
  if (kind === 'press' && !c.press) return false;
  if (kind === 'pet' && !c.pet) return false;
  if (!flags.isMain) return false;
  if (!flags.ready || flags.hidden || flags.autoHidden) return false;
  if (flags.remind || flags.show || flags.peek || flags.phys || flags.ring || flags.hoverPreview) return false;
  // 面板打开不再抑制悬停摸头：刚在角色助手配完特效滑过头应立即冒爱心验证，
  // 旧抑制让 kaiwen 以为滑过头爱心没了（interact.28）。预览/提醒等硬状态仍抑制。
  return true;
}

/**
 * 互动动作的返回计划（纯函数，与动作 id/类别/来源无关）：
 * 任何当前动作——轮换池内、一次性、未勾选轮换、面板预览、坐姿侧卧、
 * 用户自加图片导入的自定义动作——戳头切到互动动作后都必须能回原动作。
 * 旧逻辑只在剩余停留 remain>0 时记录：短停留动作临近到期、或自动切换
 * 被淡入淡出 busy 挡住使 dwellUntil 已过期时戳头，返回目标漏记，互动
 * 动作到期后主循环随机抽/落默认，看起来像切回默认待机。自加动作停留
 * 往往更短、且常不在轮换池，同样中招，所以这里无条件记录当前动作，
 * remain 不可用（<=0/事件锁定量级/非有限）时给保底停留。
 * 连续互动（当前正是上一个互动动作）保留最初返回目标；期间被外部
 * （预览/自动切换/坐姿）切到别的动作再互动，则以那个动作为新返回目标，
 * 不用过期目标把用户拽回旧动作。
 * 返回 {act, remain, played} 或 null（当前就是互动动作本身，无需返回）。
 */
/**
 * 互动槽位解析（纯函数）：已配且动作存在用已配；pet 未配可借 hover
 * （悬停害羞与摸头同义，导入包常只配 hover）；其余未配返回 null 表示
 * 不切动作、只给气泡/粒子反馈。绝不回退默认动作——导入包默认常是
 * 第一个表情，摸头立刻切到第一个表情正是 kaiwen ew.zip 实机现象。
 */
export function resolveInteractSlot(bindings, hasAction, slot) {
  const b = bindings && typeof bindings === 'object' ? bindings : {};
  const has = typeof hasAction === 'function' ? hasAction : () => false;
  if (b[slot] && has(b[slot])) return b[slot];
  if (slot === 'pet' && b.hover && has(b.hover)) return b.hover;
  return null;
}

/**
 * 互动恢复到期决策（纯函数）：'restore' 回原动作 / 'wait' 延后重试 /
 * 'drop' 丢弃。面板预览（waitOnly）挡住时延后不丢弃——旧逻辑先清
 * returnTo 再判抑制，预览期触发的摸头恢复被吞、永不回原表情。
 * 外部接管（拖拽/打字等把动作切走）丢弃，不拽回旧动作。
 */
export function interactReturnStep(back, currentAct, opts = {}) {
  if (!back || !back.act) return 'drop';
  if (opts.waitOnly) return 'wait';
  if (currentAct !== back.played) return 'drop';
  if (opts.blocked) return 'wait';
  return 'restore';
}

export function planInteractReturn(existing, currentAct, slotAct, remain) {
  if (!currentAct || !slotAct) return null;
  if (existing && currentAct === existing.played) {
    return { act: existing.act, remain: existing.remain, played: slotAct };
  }
  if (currentAct === slotAct) return null;
  const r = Number(remain);
  return {
    act: currentAct,
    remain: (Number.isFinite(r) && r > 0 && r < 3600) ? r : 4,
    played: slotAct,
  };
}

// 互动统计快照合并：同日各字段取大不回退（旧落盘快照不得覆盖面板已显示的新值）；
// 跨天接受新日（清零是合法的）。total 为累计陪伴，跨天也不回退。
export function mergeStatSnapshot(cur, next) {
  const c = cur && typeof cur === 'object' ? cur : {};
  const n = next && typeof next === 'object' ? next : {};
  const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
  if (n.date && c.date && n.date !== c.date) {
    return { ...c, ...n, total: Math.max(num(c.total), num(n.total)) };
  }
  const out = { ...c, ...n };
  for (const k of ['secs', 'keys', 'touch', 'poke', 'pet', 'press', 'cry', 'total']) {
    out[k] = Math.max(num(c[k]), num(n[k]));
  }
  if (!out.date) out.date = c.date || '';
  return out;
}
