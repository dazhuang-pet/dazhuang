// 帧布局与特效锚点投影共享纯函数（零 DOM 依赖，供 engine 与 calibrator 共同引用）

function clampNum(v, lo, hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

/**
 * 计算单帧在画布上的统一绘制与归一化布局参数。
 *
 * 约定：
 * - 768x768 规范化代理图（isProxy === true）与用户显式调整缩放（hasExplicitScale === true）
 *   严格按传入 s 渲染，不触发防爆限幅；
 * - 未规范化且未显式编辑的巨图仅在超过画布 2.5 倍时做等比防爆限幅；
 * - isHiRes 仅对非代理、s < 0.75 且 max(iw, ih) > 640 的旧版高清图生效，
 *   保持 effS = 1.0、effW/effH = dw/dh，避免特效归一化基准被拉偏。
 */
export function computeFrameLayout(input = {}) {
  const iw = Math.max(1, Number(input.iw) || 1);
  const ih = Math.max(1, Number(input.ih) || 1);
  const baseCW = Math.max(1, Number(input.CW) || 1);
  const baseCH = Math.max(1, Number(input.CH) || 1);
  const baseAnchorX = Number.isFinite(input.anchorX) ? Number(input.anchorX) : baseCW * 0.5;
  const baseAnchorY = Number.isFinite(input.anchorY) ? Number(input.anchorY) : baseCH * 0.85;
  const baseHeadTopY = Number.isFinite(input.headTopY) ? Number(input.headTopY) : 0;
  const baseFeetY = Number.isFinite(input.feetY) ? Number(input.feetY) : baseCH;

  const padL = Math.max(0, Number(input.padL) || 0);
  const padT = Math.max(0, Number(input.padT) || 0);
  const padR = Math.max(0, Number(input.padR) || 0);
  const padB = Math.max(0, Number(input.padB) || 0);

  const ax = Number.isFinite(input.ax) ? Number(input.ax) : iw * 0.5;
  const ay = Number.isFinite(input.ay) ? Number(input.ay) : ih * 0.85;
  const rot = Number.isFinite(Number(input.rot)) ? Number(input.rot) : 0;
  const flipX = !!input.flipX;
  const flipY = !!input.flipY;
  const isProxy = !!input.isProxy;
  const hasExplicitScale = !!input.hasExplicitScale;

  let s = (Number.isFinite(input.s) && Number(input.s) > 0) ? Number(input.s) : 1.0;
  if (!isProxy && !hasExplicitScale) {
    const maxDrawW = baseCW * 2.5;
    const maxDrawH = baseCH * 2.5;
    if (iw * s > maxDrawW || ih * s > maxDrawH) {
      const clampK = Math.min(maxDrawW / Math.max(1, iw * s), maxDrawH / Math.max(1, ih * s));
      s = Math.max(0.01, s * clampK);
    }
  }

  const dw = iw * s;
  const dh = ih * s;
  const dx = Math.round(baseAnchorX - ax * s) + padL;
  const dy = Math.round(baseAnchorY - ay * s) + padT;
  const isHiRes = !isProxy && s < 0.75 && Math.max(iw, ih) > 640;
  const effW = isHiRes ? dw : iw;
  const effH = isHiRes ? dh : ih;
  const effS = isHiRes ? 1.0 : s;

  const CW = baseCW + padL + padR;
  const CH = baseCH + padT + padB;
  const rawCW = Math.max(1, Number.isFinite(input.rawCW) ? Number(input.rawCW) : baseCW);
  const rawCH = Math.max(1, Number.isFinite(input.rawCH) ? Number(input.rawCH) : baseCH);
  const rawOffX = Math.floor((rawCW - effW) / 2);
  const rawOffY = rawCH - effH;

  return {
    CW,
    CH,
    rawCW,
    rawCH,
    padL,
    padT,
    padR,
    padB,
    isProxy,
    isHiRes,
    dx,
    dy,
    s,
    effS,
    effW,
    effH,
    dw,
    dh,
    rawOffX,
    rawOffY,
    anchorX: baseAnchorX + padL,
    anchorY: baseAnchorY + padT,
    rot,
    flipX,
    flipY,
    headTopY: baseHeadTopY + padT,
    feetY: baseFeetY + padT,
    iw,
    ih,
    ax,
    ay,
  };
}

/**
 * 将原图坐标点 (x, y) 投影到主画布坐标（与 engine drawTransformed 同口径）：
 * 绕锚点 (ax, ay) 先镜像/缩放 diag(flipX, flipY)·s，再旋转 rot 度，
 * 锚点落在画布 (anchorX, anchorY)（缺失时回退 dx + ax·s / dy + ay·s）。
 * 抓点等一切原图坐标点必须走此投影，否则旋转/镜像后与画面脱节。
 */
export function projectFramePoint(layout, x, y) {
  const s = (layout && Number.isFinite(layout.s) && layout.s > 0) ? layout.s : 1;
  const ax = (layout && Number.isFinite(layout.ax)) ? layout.ax
    : ((layout && Number.isFinite(layout.iw)) ? layout.iw * 0.5 : 0);
  const ay = (layout && Number.isFinite(layout.ay)) ? layout.ay
    : ((layout && Number.isFinite(layout.ih)) ? layout.ih * 0.85 : 0);
  const pivotX = (layout && Number.isFinite(layout.anchorX)) ? layout.anchorX
    : ((layout && Number.isFinite(layout.dx)) ? layout.dx : 0) + ax * s;
  const pivotY = (layout && Number.isFinite(layout.anchorY)) ? layout.anchorY
    : ((layout && Number.isFinite(layout.dy)) ? layout.dy : 0) + ay * s;
  const rad = ((layout && Number(layout.rot)) || 0) * Math.PI / 180;
  const cosA = Math.cos(rad), sinA = Math.sin(rad);
  const px = (x - ax) * (layout && layout.flipX ? -1 : 1) * s;
  const py = (y - ay) * (layout && layout.flipY ? -1 : 1) * s;
  return [pivotX + px * cosA - py * sinA, pivotY + px * sinA + py * cosA];
}

/**
 * 将角色参考画布归一化坐标 (nx, ny) 投影到当前画布归一化空间。
 * 保持与 engine.js 旧版 _mapNormPt 完全一致的偏移防飞出与头脚回落逻辑。
 */
export function projectNormPoint(layout, nx, ny) {
  if (!layout) return [nx, ny];
  const es = layout.effS ?? layout.s;
  const rawW = Math.max(1, layout.rawCW || layout.CW || 1);
  const rawH = Math.max(1, layout.rawCH || layout.CH || 1);
  const effOffX = Math.abs(layout.rawOffX || 0) > rawW * 0.65 ? 0 : (layout.rawOffX || 0);
  const effOffY = Math.abs(layout.rawOffY || 0) > rawH * 0.65 ? 0 : (layout.rawOffY || 0);
  const rx = nx * rawW - effOffX;
  const ry = ny * rawH - effOffY;
  const CW = Math.max(1, layout.CW || 1);
  const CH = Math.max(1, layout.CH || 1);
  const ox = (layout.dx + rx * es) / CW;
  const oy = (layout.dy + ry * es) / CH;
  if (ox < -0.15 || ox > 1.15 || oy < -0.15 || oy > 1.15) {
    const top = clampNum((layout.headTopY || 0) / CH, 0.05, 0.5);
    const bot = clampNum((layout.feetY || CH) / CH, 0.5, 0.98);
    return [clampNum(nx, 0.08, 0.92), top + clampNum(ny, 0, 1) * (bot - top)];
  }
  return [ox, oy];
}

/**
 * 计算特效显示缩放与可覆盖参数（供 B0 运行时与后续 B2/B3 角色助手 FX 预览共用）。
 */
export function computeEffectMetrics(layout, petH, dpr = 1, override = null) {
  const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const CH = Math.max(1, (layout && layout.CH) || 1);
  const headTopY = (layout && Number.isFinite(layout.headTopY)) ? layout.headTopY : CH * 0.14;
  const feetY = (layout && Number.isFinite(layout.feetY)) ? layout.feetY : CH * 0.9;
  const bodyFrac = clampNum((feetY - headTopY) / CH, 0.25, 1.0);
  const bodyPx = (Number.isFinite(petH) ? petH : 0) * bodyFrac;
  const refPx = 480; // 标准大壮 (feetY 605 - headTopY 125)
  const rawEs = bodyPx > 1 ? bodyPx / refPx : (Number.isFinite(petH) ? petH : 0) / 712;
  const baseScale = clampNum(rawEs, 0.08 * safeDpr, 8 * safeDpr);

  const ov = (override && typeof override === 'object') ? override : null;
  const scaleMul = ov && Number.isFinite(ov.scale) && ov.scale > 0 ? ov.scale : 1.0;
  const speedMul = ov && Number.isFinite(ov.speed) && ov.speed > 0 ? ov.speed : 1.0;
  const fontScale = ov && Number.isFinite(ov.fontScale) && ov.fontScale > 0 ? ov.fontScale : 1.0;
  const origin = (ov && Array.isArray(ov.origin) && ov.origin.length >= 2)
    ? [Number(ov.origin[0]), Number(ov.origin[1])]
    : null;
  const offset = (ov && Array.isArray(ov.offset) && ov.offset.length >= 2)
    ? [Number(ov.offset[0]) || 0, Number(ov.offset[1]) || 0]
    : [0, 0];

  return {
    baseScale,
    scale: baseScale * scaleMul,
    speed: speedMul,
    fontScale,
    origin,
    offset,
  };
}

/**
 * 5 个纯叠加层内置特效的默认参数（与 engine/constants.js 及 effects.js 历史硬编码一致）。
 */
export const FX_DEFAULTS = {
  zzz: { enabled: true, origin: [0.60, 0.16], scale: 1.0, speed: 1.0, fontScale: 1.0 },
  dizzy: { enabled: true, origin: [0.50, 0.14], scale: 1.0, speed: 1.0, fontScale: 1.0 },
  typingBubbles: { enabled: true, origin: [0.50, 0.58], scale: 1.0, speed: 1.0, fontScale: 1.0 },
  notes: {
    enabled: true,
    origin: [0.500, 0.115],
    spots: [
      [0.250, 0.200], [0.195, 0.100], [0.325, 0.045],
      [0.675, 0.045], [0.805, 0.100], [0.750, 0.200],
    ],
    scale: 1.0,
    speed: 1.0,
    fontScale: 1.0,
  },
  dust: { enabled: true, offset: [0, 0], scale: 1.0, speed: 1.0 },
  board: { enabled: true, origin: [0.50, 0.06], widthScale: 1.0, offsetY: 0, fontScale: 1.0 },
  scratch: { enabled: true, gapMin: 1.8, gapMax: 3.2, dur: 1.0 },
};

/**
 * 解析并校验指定特效配置（向后兼容旧版仅含 enabled/origin/spots 的结构）。
 * 缺失字段严格回落到 FX_DEFAULTS。
 */
export function notesGroupCentroid(spots) {
  if (!Array.isArray(spots) || !spots.length) return [0.5, 0.115];
  let sx = 0, sy = 0, n = 0;
  for (const pt of spots) {
    if (Array.isArray(pt) && pt.length >= 2 && Number.isFinite(Number(pt[0])) && Number.isFinite(Number(pt[1]))) {
      sx += Number(pt[0]);
      sy += Number(pt[1]);
      n++;
    }
  }
  return n ? [sx / n, sy / n] : [0.5, 0.115];
}

export function resolveFxConfig(effects, fxId) {
  const def = FX_DEFAULTS[fxId];
  if (!def) return null;
  const raw = (effects && typeof effects === 'object' && effects[fxId] && typeof effects[fxId] === 'object')
    ? effects[fxId]
    : null;
  const enabled = raw && raw.enabled === false ? false : true;
  const scale = raw && Number.isFinite(Number(raw.scale)) && Number(raw.scale) > 0
    ? clampNum(Number(raw.scale), 0.1, 10.0)
    : def.scale;
  const speed = raw && Number.isFinite(Number(raw.speed)) && Number(raw.speed) > 0
    ? clampNum(Number(raw.speed), 0.1, 8.0)
    : def.speed;

  if (fxId === 'scratch') {
    const gapMin = raw && Number.isFinite(Number(raw.gapMin))
      ? clampNum(Number(raw.gapMin), 0.2, 60.0)
      : def.gapMin;
    const gapMaxRaw = raw && Number.isFinite(Number(raw.gapMax))
      ? clampNum(Number(raw.gapMax), 0.2, 120.0)
      : def.gapMax;
    const gapMax = Math.max(gapMin, gapMaxRaw);
    const dur = raw && Number.isFinite(Number(raw.dur)) && Number(raw.dur) > 0
      ? clampNum(Number(raw.dur), 0.1, 10.0)
      : def.dur;
    return { enabled, gapMin, gapMax, dur };
  }

  if (fxId === 'board') {
    const hasCustomOrigin = !!(raw && Array.isArray(raw.origin) && raw.origin.length >= 2
      && Number.isFinite(Number(raw.origin[0])) && Number.isFinite(Number(raw.origin[1])));
    const origin = hasCustomOrigin
      ? [clampNum(Number(raw.origin[0]), -5, 5), clampNum(Number(raw.origin[1]), -5, 5)]
      : [def.origin[0], def.origin[1]];
    const widthScale = raw && Number.isFinite(Number(raw.widthScale)) && Number(raw.widthScale) > 0
      ? clampNum(Number(raw.widthScale), 0.2, 5.0)
      : def.widthScale;
    const offsetY = raw && Number.isFinite(Number(raw.offsetY))
      ? clampNum(Number(raw.offsetY), -2000, 2000)
      : def.offsetY;
    const fontScale = raw && Number.isFinite(Number(raw.fontScale)) && Number(raw.fontScale) > 0
      ? clampNum(Number(raw.fontScale), 0.2, 6.0)
      : def.fontScale;
    return { enabled, origin, hasCustomOrigin, widthScale, offsetY, fontScale };
  }

  if (fxId === 'dust') {
    const offRaw = raw && Array.isArray(raw.offset) && raw.offset.length >= 2
      ? raw.offset : def.offset;
    const ox = Number.isFinite(Number(offRaw[0])) ? clampNum(Number(offRaw[0]), -2000, 2000) : def.offset[0];
    const oy = Number.isFinite(Number(offRaw[1])) ? clampNum(Number(offRaw[1]), -2000, 2000) : def.offset[1];
    return { enabled, offset: [ox, oy], scale, speed, hasCustomOffset: !!(raw && Array.isArray(raw.offset)) };
  }

  const fontScale = raw && Number.isFinite(Number(raw.fontScale)) && Number(raw.fontScale) > 0
    ? clampNum(Number(raw.fontScale), 0.2, 6.0)
    : def.fontScale;

  if (fxId === 'notes') {
    const hasExplicitOrigin = !!(raw && Array.isArray(raw.origin) && raw.origin.length >= 2
      && Number.isFinite(Number(raw.origin[0])) && Number.isFinite(Number(raw.origin[1])));
    const validSpots = raw && Array.isArray(raw.spots)
      ? raw.spots
        .filter(pt => Array.isArray(pt) && pt.length >= 2 && Number.isFinite(Number(pt[0])) && Number.isFinite(Number(pt[1])))
        .map(pt => [clampNum(Number(pt[0]), -5, 5), clampNum(Number(pt[1]), -5, 5)])
      : [];
    const hasCustomSpots = validSpots.length > 0;
    const defCenter = notesGroupCentroid(def.spots);
    const origin = hasExplicitOrigin
      ? [clampNum(Number(raw.origin[0]), -5, 5), clampNum(Number(raw.origin[1]), -5, 5)]
      : (hasCustomSpots ? notesGroupCentroid(validSpots) : [defCenter[0], defCenter[1]]);
    const spots = def.spots.map(p => [
      Number((origin[0] + (p[0] - defCenter[0]) * scale).toFixed(4)),
      Number((origin[1] + (p[1] - defCenter[1]) * scale).toFixed(4)),
    ]);
    return {
      enabled,
      origin,
      hasCustomOrigin: hasExplicitOrigin || hasCustomSpots,
      spots,
      hasCustomSpots: hasExplicitOrigin || hasCustomSpots,
      scale,
      speed,
      fontScale,
    };
  }

  const hasCustomOrigin = !!(raw && Array.isArray(raw.origin) && raw.origin.length >= 2
    && Number.isFinite(Number(raw.origin[0])) && Number.isFinite(Number(raw.origin[1])));
  const origin = hasCustomOrigin
    ? [clampNum(Number(raw.origin[0]), -5, 5), clampNum(Number(raw.origin[1]), -5, 5)]
    : [def.origin[0], def.origin[1]];

  return { enabled, origin, hasCustomOrigin, scale, speed, fontScale };
}

/**
 * 将媒体帧索引解析为配置帧索引（sourceFrameIdx），避免单文件多帧 WebP/GIF 或混合动作错位。
 */
export function resolveFrameCoordIdx(mediaList, curFrameIdx, actFramesLen = 0) {
  const idx = Math.max(0, Math.floor(Number(curFrameIdx) || 0));
  if (Array.isArray(mediaList) && mediaList.length) {
    const item = mediaList[Math.min(idx, mediaList.length - 1)];
    if (item && Number.isInteger(item.sourceFrameIdx) && item.sourceFrameIdx >= 0) {
      return item.sourceFrameIdx;
    }
  }
  if (Number.isInteger(actFramesLen) && actFramesLen > 0) {
    return Math.min(idx, actFramesLen - 1);
  }
  return idx;
}

/**
 * 将源帧锚点 (ax, ay) 与显示缩放 s 换算到目标帧的有效坐标系（保留目标帧自身的 noLegacyRef/proxySize/refSize）。
 * 同尺寸画布直接拷贝；跨坐标系（如 refSize:[426,517] 与 proxySize:768）按比例映射锚点并保持视觉高度一致。
 */
export function computeSyncedFrameParams(srcParams, srcSize, dstSize) {
  const srcAx = Number.isFinite(Number(srcParams && srcParams.ax)) ? Number(srcParams.ax) : null;
  const srcAy = Number.isFinite(Number(srcParams && srcParams.ay)) ? Number(srcParams.ay) : null;
  const srcS = (srcParams && Number.isFinite(Number(srcParams.s)) && Number(srcParams.s) > 0)
    ? Number(srcParams.s) : null;
  const sw = srcSize && Number.isFinite(Number(srcSize.w)) ? Number(srcSize.w) : 0;
  const sh = srcSize && Number.isFinite(Number(srcSize.h)) ? Number(srcSize.h) : 0;
  const dw = dstSize && Number.isFinite(Number(dstSize.w)) ? Number(dstSize.w) : 0;
  const dh = dstSize && Number.isFinite(Number(dstSize.h)) ? Number(dstSize.h) : 0;
  const sameSize = !(sw > 0 && sh > 0 && dw > 0 && dh > 0) || (sw === dw && sh === dh);
  return {
    ax: srcAx !== null ? Math.round(sameSize ? srcAx : (srcAx / sw) * dw) : null,
    ay: srcAy !== null ? Math.round(sameSize ? srcAy : (srcAy / sh) * dh) : null,
    s: srcS !== null ? Math.round((sameSize ? srcS : srcS * (sh / dh)) * 10000) / 10000 : null,
    converted: !sameSize
  };
}

/**
 * 点击同步时一次性把源帧落地锚点换算到每一帧各自的坐标系。
 * dstSizes 与帧一一对应（缺失/同尺寸时直接拷贝），返回等长数组。
 */
export function computeSyncedAnchorParams(srcAx, srcAy, srcSize, dstSizes) {
  const list = Array.isArray(dstSizes) ? dstSizes : [];
  return list.map(dstSize => {
    const synced = computeSyncedFrameParams(
      { ax: srcAx === null ? undefined : srcAx, ay: srcAy === null ? undefined : srcAy },
      srcSize, dstSize || srcSize);
    return { ax: synced.ax, ay: synced.ay, converted: synced.converted };
  });
}
