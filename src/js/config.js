// 配置与动作定义：与旧版 pet.ini 完全兼容（单文件、可迁移）
import { normalizeInteractConfig, defaultInteractConfig } from './shared/interact_logic.js';
// 统一动作画布与“着地/屁股”定位基准（所有动作切换、拖拽放手均以 (anchorX, anchorY) 落坐对齐）
export const POSE_CANVAS = { W: 600, H: 712, anchorX: 284, anchorY: 496 };
// 被拎起（struggle）时捏起尖端/抓点在原图中的精确坐标，拖拽时锁定跟随鼠标
export const STRUGGLE_GRAB = { x: 169, y: 6 };
// 全部 9 套皮肤 struggle 抓取点（先生微调正装黑袜后按同一差值同步各皮肤）
export const STRUGGLE_GRAB_BY_SKIN = {
  std_black: { x: 165, y: 8 },
  std_white: { x: 165, y: 8 },
  vest_black: { x: 162, y: 7 },
  vest_white: { x: 162, y: 7 },
  summer_black_socks: { x: 192, y: 14 },
  summer_white_socks: { x: 192, y: 14 },
  summer_black_inner: { x: 192, y: 14 },
  summer_white_inner: { x: 101, y: 84 },
  summer_barefoot: { x: 192, y: 14 }
};
// 按皮肤覆盖落位锚点：短裤/白袜/白内系 struggle 为正面直立姿态，裆部下缘与正装/背心斜身姿态不同
export const POSE_LAYOUT_BY_SKIN = {
  struggle: {
    std_black: { ax: 171, ay: 293, s: 1.26 },
    std_white: { ax: 171, ay: 293, s: 1.26 },
    vest_black: { ax: 171, ay: 293, s: 1.26 },
    vest_white: { ax: 171, ay: 293, s: 1.26 },
    summer_black_socks: { ax: 211, ay: 320, s: 1.2 },
    summer_white_socks: { ax: 214, ay: 320, s: 1.2 },
    summer_black_inner: { ax: 215, ay: 328, s: 1.2 },
    summer_white_inner: { ax: 217, ay: 324, s: 1.2 },
    summer_barefoot: { ax: 217, ay: 324, s: 1.2 }
  }
};
export const HIP_RATIO = POSE_CANVAS.anchorY / POSE_CANVAS.H;
export const DEFAULT_SCALE = 0.3;
export const SCALE_MIN = 0.005;
export const SCALE_MAX = 4.0;
// 统一绝对显示大小（数值 10 ~ 150，默认 30，无百分号）：
// - 以 Win10 标准任务栏高度（40 逻辑像素）为基准：10 = 1 倍任务栏（40px），即每 1 单位 = 4 逻辑像素；
// - 以角色默认动作的实际有效（非透明）像素高度为尺子，彻底与素材分辨率（500px/768px/2K/4K）和透明留白解耦；
// - 有效宽度安全上限 768px，防止超宽横躺角色被拉出过宽窗口。
export const SIZE_MIN = 10;
export const SIZE_MAX = 150;
export const DEFAULT_SIZE = 35;
export const SIZE_PX_PER_UNIT = 4;
export const PET_MAX_EFFECTIVE_WIDTH_PX = 768;
export const PET_MIN_RENDER_PX = SIZE_MIN * SIZE_PX_PER_UNIT;
export const PET_MAX_RENDER_PX = PET_MAX_EFFECTIVE_WIDTH_PX;

export function resolveCharEffectiveMetrics(charSpec, runtimeMetrics = null) {
  if (runtimeMetrics && Number.isFinite(Number(runtimeMetrics.effH)) && Number(runtimeMetrics.effH) > 0) {
    const effH = Math.max(1, Number(runtimeMetrics.effH));
    const effW = (Number.isFinite(Number(runtimeMetrics.effW)) && Number(runtimeMetrics.effW) > 0)
      ? Number(runtimeMetrics.effW)
      : effH;
    return { effH, effW };
  }
  const canvas = (charSpec && charSpec.canvas) || POSE_CANVAS;
  const cw = Number(canvas.width ?? canvas.W) || POSE_CANVAS.W;
  const ch = Number(canvas.height ?? canvas.H) || POSE_CANVAS.H;
  if (Number.isFinite(Number(canvas.effectiveH)) && Number(canvas.effectiveH) > 0) {
    const effH = Math.max(1, Number(canvas.effectiveH));
    const effW = (Number.isFinite(Number(canvas.effectiveW)) && Number(canvas.effectiveW) > 0)
      ? Number(canvas.effectiveW)
      : cw;
    return { effH, effW };
  }
  const headTopY = Number(canvas.headTopY);
  const feetY = Number(canvas.feetY);
  if (Number.isFinite(headTopY) && Number.isFinite(feetY) && feetY > headTopY + 10) {
    return { effH: Math.max(1, feetY - headTopY), effW: Math.max(1, cw) };
  }
  // 默认动作未声明头脚高度时，按标准有效躯干占比 0.76 估算（加载引擎后会以实测非透明包围盒为准）
  return { effH: Math.max(1, Math.round(ch * 0.76)), effW: Math.max(1, cw) };
}

export function sizeToScale(size, metrics = null) {
  const sz = Math.max(SIZE_MIN, Math.min(SIZE_MAX, Number.isFinite(Number(size)) ? Number(size) : DEFAULT_SIZE));
  const m = (metrics && Number.isFinite(Number(metrics.effH)) && Number(metrics.effH) > 0)
    ? metrics
    : resolveCharEffectiveMetrics(metrics);
  const targetH = sz * SIZE_PX_PER_UNIT;
  let sc = targetH / Math.max(1, m.effH);
  if (Number.isFinite(m.effW) && m.effW > 0 && m.effW * sc > PET_MAX_EFFECTIVE_WIDTH_PX) {
    sc = Math.min(sc, PET_MAX_EFFECTIVE_WIDTH_PX / m.effW);
  }
  return Math.max(SCALE_MIN, Math.min(SCALE_MAX, sc));
}

export function scaleToSize(scale, metrics = null) {
  const m = (metrics && Number.isFinite(Number(metrics.effH)) && Number(metrics.effH) > 0)
    ? metrics
    : resolveCharEffectiveMetrics(metrics);
  const sc = Number.isFinite(Number(scale)) && Number(scale) > 0 ? Number(scale) : DEFAULT_SCALE;
  const raw = (sc * Math.max(1, m.effH)) / SIZE_PX_PER_UNIT;
  return Math.round(Math.max(SIZE_MIN, Math.min(SIZE_MAX, raw)));
}

export function effectiveScaleBoundsForMetrics(metrics = null) {
  const minSc = sizeToScale(SIZE_MIN, metrics);
  const maxSc = Math.max(minSc, sizeToScale(SIZE_MAX, metrics));
  return { minSc, maxSc };
}

export function effectiveMinScaleForCanvas(canvas, minPx = PET_MIN_RENDER_PX) {
  const cw = Number(canvas && (canvas.width ?? canvas.W)) || POSE_CANVAS.W;
  const ch = Number(canvas && (canvas.height ?? canvas.H)) || POSE_CANVAS.H;
  const maxDim = Math.max(1, cw, ch);
  return Math.max(SCALE_MIN, Math.min(SCALE_MAX, minPx / maxDim));
}

export function effectiveMaxScaleForCanvas(canvas, maxPx = PET_MAX_RENDER_PX) {
  const cw = Number(canvas && (canvas.width ?? canvas.W)) || POSE_CANVAS.W;
  const ch = Number(canvas && (canvas.height ?? canvas.H)) || POSE_CANVAS.H;
  const maxDim = Math.max(1, cw, ch);
  return Math.max(SCALE_MIN, Math.min(SCALE_MAX, maxPx / maxDim));
}
export const DWELL = [8, 20];
export const FPS = 30;

// 各动作原图像素坐标系下的“着地/屁股”定位锚点 (ax, ay) 及等比例体型校正系数 s
export const POSE_LAYOUT = {
  glance: { ax: 184, ay: 390, s: 1 },
  doze: { ax: 165, ay: 390, s: 1 },
  sad: { ax: 165, ay: 392, s: 0.97 },
  phone: { ax: 168, ay: 368, s: 1.05 },
  bored: { ax: 168, ay: 368, s: 1.05 },
  blank: { ax: 186, ay: 371, s: 1.06 },
  surprise: { ax: 173, ay: 366, s: 1.08 },
  stretch: { ax: 152, ay: 375, s: 1.25 },
  yawn: { ax: 185, ay: 366, s: 1.07 },
  laugh: { ax: 180, ay: 386, s: 1.05 },
  laugh2: { ax: 175, ay: 385, s: 1.07 },
  typing: { ax: 178, ay: 368, s: 1.07 },
  shy: { ax: 203, ay: 392, s: 1 },
  struggle: { ax: 152, ay: 298, s: 1.1 },
  fall: { ax: 160, ay: 352, s: 1.26 },
  tumble: { ax: 222, ay: 164, s: 1.27 },
  sign: { ax: 195, ay: 383, s: 1.14 },
  sock1: { ax: 258, ay: 352, s: 1.12 },
  sock2: { ax: 205, ay: 349, s: 1.15 },
  sock3: { ax: 243, ay: 354, s: 1.12 },
  sock4: { ax: 178, ay: 346, s: 1.26 },
  sock5: { ax: 171, ay: 340, s: 1.12 },
  music: { ax: 199, ay: 408, s: 0.98 },
  music2: { ax: 199, ay: 409, s: 0.98 },
  music3: { ax: 200, ay: 410, s: 0.98 },
  huglegs: { ax: 195, ay: 462, s: 0.88 },
  sniff: { ax: 203, ay: 387, s: 1.07 },
  sitgrieve: { ax: 212, ay: 395, s: 1.06 },
  scratch: { ax: 210, ay: 396, s: 1.06 },
  footup: { ax: 167, ay: 364, s: 1.16 },
  liechin: { ax: 299, ay: 341, s: 0.99 },
  liehead: { ax: 304, ay: 357, s: 0.99 },
  lieknee: { ax: 301, ay: 373, s: 0.98 }
};

// 动作：键名 → 素材前缀
export const FILES = [
  ['glance', 'e444b9ae'], ['doze', 'e1abd8e0'], ['sad', '090bc39e'],
  ['phone', '37f477e0'], ['bored', '1664efa8'], ['blank', 'e5af3c2c'],
  ['surprise', '09f322d8'], ['stretch', 'c0613087'], ['yawn', '260bbadc'],
  ['laugh', '51eae148'], ['laugh2', 'd92d4e0e'], ['typing', 'typing'],
  ['shy', 'shy'], ['struggle', 'struggle'], ['fall', 'fall'],
  ['tumble', 'tumble'], ['sign', 'sign'],
  ['sock1', 'sock1'], ['sock2', 'sock2'], ['sock3', 'sock3'],
  ['sock4', 'sock4'], ['sock5', 'sock5'],
  ['music', 'hp1'], ['music2', 'hp2'], ['music3', 'hp3'],
  ['huglegs', 'huglegs'], ['sniff', 'sniff'], ['sitgrieve', 'sitgrieve'],
  ['scratch', 'scratch'], ['footup', 'footup'],
  ['liechin', 'liechin'], ['liehead', 'liehead'], ['lieknee', 'lieknee']
];

// 动作顺序：常规动作在前，触发动作（NO_LOOP）在后，物理交互（被拎起挣扎/松手飞出/落地翻滚）排在最后
export const ACTIONS = [
  ['glance', '张望'], ['doze', '犯困托腮'], ['sad', '睡着'],
  ['phone', '玩手机'], ['bored', '刺眼'], ['blank', '发呆'],
  ['surprise', '惊讶'], ['stretch', '伸懒腰'], ['yawn', '打哈欠'],
  ['laugh', '开心大笑'], ['laugh2', '开心大笑 B'],
  ['huglegs', '委屈抱腿'], ['sniff', '闻袜委屈'],
  ['sitgrieve', '委屈静坐'], ['scratch', '挠头委屈'], ['footup', '抬脚委屈'],
  ['liechin', '侧卧托腮'], ['liehead', '侧卧撑头'], ['lieknee', '侧卧扶膝'],
  ['typing', '敲键盘'], ['shy', '害羞挠头'], ['sign', '举牌提醒'],
  ['sock', '扔袜子'], ['music', '戴耳机听歌'],
  ['struggle', '被拎起挣扎'], ['fall', '松手飞出'], ['tumble', '落地翻滚']
];

const TAIL_ACTIONS = ['struggle', 'fall', 'tumble'];
function moveTailActionsToEnd(list) {
  const tail = new Set(TAIL_ACTIONS);
  const tailOrder = TAIL_ACTIONS.filter(k => list.includes(k));
  return [...list.filter(k => !tail.has(k)), ...tailOrder];
}

export const NO_LOOP = ['typing', 'shy', 'struggle', 'fall', 'tumble', 'sign',
  'sock', 'sock1', 'sock2', 'sock3', 'sock4', 'sock5', 'music', 'music2', 'music3'];
export const ONESHOT = ['laugh', 'surprise', 'yawn', 'stretch'];
// 服装（皮肤）：每个选项对应一套完整素材目录，袜子颜色直接画在素材里
export const SKINS = [
  ['std_black', '正装 · 黑袜'], ['std_white', '正装 · 白袜'],
  ['vest_black', '背心 · 黑袜'], ['vest_white', '背心 · 白袜'],
  ['summer_black_socks', '短裤 · 黑袜'], ['summer_white_socks', '短裤 · 白袜'],
  ['summer_black_inner', '白袜 · 黑内'], ['summer_white_inner', '白袜 · 白内'],
  ['summer_barefoot', '白内 · 光脚']
];
export const SKIN_DIRS = {
  std_black: 'standard/black_socks',
  std_white: 'standard/white_socks',
  vest_black: 'vest/black_socks',
  vest_white: 'vest/white_socks',
  summer_black_socks: 'summer/P_black_socks',
  summer_white_socks: 'summer/P_white_socks',
  summer_black_inner: 'summer/S_black_inner',
  summer_white_inner: 'summer/S_white_inner',
  summer_barefoot: 'summer/S_barefoot'
};
export const DEFAULT_SKIN = 'std_black';

// 各帧素材的基准像素尺寸：POSE_LAYOUT / EYE_COARSE / EYE_FIXED 都以该坐标系标注。
// 换装素材若尺寸不同（如高清短裤版），加载时会先等比缩回基准，锚点与眨眼合成无需另行适配
export const POSE_REF = {
  glance: [356, 518], doze: [330, 518], sad: [337, 518], phone: [344, 518],
  bored: [353, 518], blank: [337, 518], surprise: [383, 518], stretch: [340, 518],
  yawn: [364, 518], laugh: [471, 517], laugh2: [471, 517], typing: [344, 518],
  shy: [373, 518], struggle: [391, 441], fall: [297, 520], tumble: [472, 221],
  sign: [394, 525],
  sock1: [426, 517], sock2: [426, 517], sock3: [426, 517],
  sock4: [394, 525], sock5: [394, 525],
  music: [412, 525], music2: [412, 525], music3: [412, 525],
  huglegs: [426, 525], sniff: [426, 525], sitgrieve: [426, 525],
  scratch: [426, 525], footup: [426, 525],
  liechin: [640, 400], liehead: [640, 400], lieknee: [640, 400]
};

// 睁眼动作的精确眼位 OBB（原帧像素坐标，与 POSE_REF 同坐标系，支持可选旋转角 [x0,y0,x1,y1,deg]）：
// 全部 26 个睁眼静态帧均已按 9 套皮肤逐帧校准并覆盖闭合角度（sad/bored/stretch/yawn/laugh/laugh2/sign 本身闭眼）。
export const EYE_COARSE = {};
export const EYE_FIXED = {
  glance: [[178, 121, 210, 148], [231, 121, 248, 144]],
  doze: [[119, 145, 158, 166, -10.6], [184, 143, 219, 161, 5.2]],
  phone: [[104, 149, 124, 171, 5], [144, 142, 180, 168, -13.3]],
  blank: [[160, 105, 191, 126, 20], [211, 127, 249, 152, 27.4]],
  surprise: [[133, 118, 164, 147, -6.2], [188, 119, 224, 150, 12.1]],
  typing: [[96, 161, 125, 182, 7.2], [150, 157, 184, 178, -8.5]],
  shy: [[191, 131, 224, 154], [249, 128, 271, 153]],
  struggle: [[274, 68, 300, 86, 42], [303, 92, 330, 113, 42]],
  fall: [[74, 116, 100, 135, -28.3], [116, 107, 137, 127]],
  tumble: [[386, 80, 410, 94, 37.5]],
  sock1: [[190, 130, 221, 152, -3], [241, 128, 272, 150, -3]],
  sock2: [[187, 94, 215, 119], [237, 95, 266, 121]],
  sock3: [[207, 111, 236, 134], [254, 108, 282, 132]],
  sock4: [[169, 118, 192, 133, -10], [207, 110, 233, 127, -10]],
  sock5: [[99, 71, 130, 96], [146, 71, 172, 96]],
  music: [[116, 114, 139, 139, 22], [157, 130, 192, 161, 22]],
  music2: [[155, 131, 189, 155], [216, 132, 249, 157]],
  music3: [[191, 126, 226, 150], [249, 124, 272, 149]],
  huglegs: [[141, 194, 172, 211, 5], [203, 191, 242, 209, 10.8]],
  sniff: [[190, 147, 219, 165, 14], [237, 155, 256, 173, 23.6]],
  sitgrieve: [[220, 162, 252, 179, 8], [271, 167, 287, 183, 3.4]],
  scratch: [[220, 163, 252, 178, 11.9], [272, 169, 289, 183, -0.3]],
  footup: [[138, 113, 168, 130, 4.7], [187, 121, 208, 139, 19.7]],
  liechin: [[494, 124, 527, 150, 28], [547, 150, 572, 174, 23]],
  liehead: [[502, 174, 534, 203, 25], [550, 198, 580, 226, 25]],
  lieknee: [[471, 78, 495, 106, 23], [519, 100, 552, 129, 23]]
};

// 先生微调的眨眼开关与时序（character.json）：交互/动画动作关闭，单图睁眼动作开启
export const BLINK_CONFIG = {
  glance: { mode: 'auto' },
  doze: { mode: 'auto' },
  sad: { mode: 'none' },
  phone: { mode: 'auto' },
  bored: { mode: 'none' },
  blank: { mode: 'auto' },
  surprise: { mode: 'auto' },
  stretch: { mode: 'none' },
  yawn: { mode: 'none' },
  laugh: { mode: 'none' },
  laugh2: { mode: 'none' },
  huglegs: { mode: 'auto', gap: [2, 6], dur: [0.12, 0.3] },
  sniff: { mode: 'auto', gap: [2, 6], dur: [0.12, 0.3] },
  sitgrieve: { mode: 'auto', gap: [2, 6], dur: [0.12, 0.3] },
  scratch: { mode: 'auto', gap: [2, 6], dur: [0.12, 0.3] },
  footup: { mode: 'auto', gap: [2, 6], dur: [0.12, 0.3] },
  liechin: { mode: 'auto', gap: [2, 6], dur: [0.12, 0.3] },
  liehead: { mode: 'auto', gap: [2, 6], dur: [0.12, 0.3] },
  lieknee: { mode: 'auto' },
  typing: { mode: 'auto' },
  shy: { mode: 'auto' },
  struggle: { mode: 'off' },
  fall: { mode: 'off' },
  tumble: { mode: 'off' },
  sign: { mode: 'none' },
  sock: { mode: 'off' },
  music: { mode: 'off' }
};

const _VEST_AND_SUMMER = [
  'vest_black', 'vest_white',
  'summer_black_socks', 'summer_white_socks',
  'summer_black_inner', 'summer_white_inner', 'summer_barefoot'
];
const _ALL_SUMMER = [
  'summer_black_socks', 'summer_white_socks',
  'summer_black_inner', 'summer_white_inner', 'summer_barefoot'
];
const _mapSkins = (skins, val) => Object.fromEntries(skins.map(s => [s, val]));

// 按皮肤覆盖精确眼位（跨皮肤头位/体型偏移动作已全部对齐；未列出的皮肤沿用 EYE_FIXED）
export const EYE_FIXED_BY_SKIN = {
  glance: {
    std_black: [[187, 119, 219, 147], [239, 120, 255, 142]],
    std_white: [[187, 119, 219, 147], [239, 120, 255, 142]],
    vest_black: [[183, 120, 215, 148], [235, 122, 252, 144]],
    vest_white: [[182, 121, 215, 148], [237, 122, 252, 143]],
    summer_white_socks: [[176, 121, 209, 149], [229, 121, 245, 144]],
    summer_black_inner: [[176, 121, 208, 149], [229, 121, 245, 144]],
    summer_white_inner: [[176, 121, 208, 149], [229, 121, 245, 144]],
    summer_barefoot: [[175, 120, 207, 148], [228, 120, 244, 143]]
  },
  doze: {
    std_black: [[125, 148, 165, 169, -10.6], [191, 146, 227, 164, 5.2]],
    std_white: [[125, 148, 165, 169, -10.6], [191, 146, 227, 164, 5.2]],
    vest_black: [[115, 149, 157, 170, -10.6], [185, 148, 222, 166, 5.2]],
    vest_white: [[115, 149, 157, 170, -10.6], [185, 147, 222, 166, 5.2]],
    summer_black_socks: [[119, 142, 158, 163, -10.6], [184, 140, 219, 158, 5.2]],
    summer_white_socks: [[119, 142, 158, 163, -10.6], [184, 140, 219, 158, 5.2]],
    summer_black_inner: [[117, 145, 157, 166, -10.6], [182, 143, 218, 161, 5.2]],
    summer_white_inner: [[119, 142, 158, 163, -10.6], [184, 140, 219, 158, 5.2]]
  },
  phone: {
    std_black: [[92, 149, 115, 171, 5], [136, 142, 172, 168, -13.3]],
    std_white: [[92, 149, 115, 171, 5], [136, 142, 172, 168, -13.3]],
    vest_black: [[104, 149, 124, 171, 5], [145, 142, 181, 171, -13.3]],
    vest_white: [[104, 149, 124, 171, 5], [145, 142, 181, 171, -13.3]],
    summer_black_socks: [[104, 149, 120, 171, 5], [144, 142, 180, 168, -13.3]],
    summer_black_inner: [[90, 146, 128, 174, 5], [144, 142, 180, 168, -13.3]]
  },
  blank: {
    std_black: [[160, 106, 191, 128, 20], [211, 128, 248, 154, 27.4]],
    std_white: [[160, 106, 191, 128, 20], [211, 128, 248, 154, 27.4]],
    vest_black: [[159, 106, 190, 128, 20], [209, 130, 247, 155, 27.4]],
    vest_white: [[158, 106, 190, 128, 20], [209, 130, 247, 155, 27.4]],
    summer_black_socks: [[160, 103, 192, 125, 20], [212, 125, 249, 151, 27.4]],
    summer_white_socks: [[160, 103, 192, 125, 20], [212, 125, 249, 151, 27.4]],
    summer_black_inner: [[160, 103, 191, 125, 20], [211, 126, 249, 151, 27.4]],
    summer_white_inner: [[160, 103, 192, 125, 20], [212, 125, 249, 151, 27.4]]
  },
  surprise: {
    summer_black_socks: [[134, 118, 170, 146, -6.2], [188, 116, 224, 147, 12.1]],
    summer_white_socks: [[134, 118, 170, 146, -6.2], [188, 116, 224, 147, 12.1]],
    summer_white_inner: [[134, 118, 170, 146, -6.2], [188, 116, 224, 147, 12.1]]
  },
  huglegs: {
    std_black: [[186, 154, 219, 176, 5], [246, 161, 271, 182, 10.8]],
    std_white: [[188, 154, 219, 176, 5], [245, 161, 269, 182, 10.8]]
  },
  liechin: {
    std_black: [[494, 117, 526, 144, 28], [546, 144, 571, 168, 23]],
    std_white: [[494, 118, 526, 145, 27], [546, 144, 572, 168, 22]]
  },
  liehead: {
    vest_white: [[502, 172, 534, 203, 26], [550, 198, 580, 226, 26]]
  },
  lieknee: {
    std_black: [[469, 78, 493, 105, 23], [517, 100, 550, 128, 23]],
    std_white: [[470, 76, 494, 106, 24], [518, 100, 550, 129, 24]],
    summer_white_socks: [[471, 74, 495, 102, 23], [520, 97, 553, 125, 23]]
  },
  typing: {
    vest_black: [[101, 161, 130, 182, 7.2], [155, 158, 189, 179, -8.5]],
    vest_white: [[101, 161, 130, 182, 7.2], [155, 158, 189, 179, -8.5]],
    summer_black_socks: [[99, 159, 128, 180, 7.2], [153, 156, 187, 177, -8.5]],
    summer_white_socks: [[99, 159, 128, 180, 7.2], [153, 156, 187, 177, -8.5]],
    summer_black_inner: [[99, 159, 128, 180, 7.2], [153, 156, 187, 177, -8.5]],
    summer_white_inner: [[99, 159, 128, 180, 7.2], [153, 156, 187, 177, -8.5]],
    summer_barefoot: [[99, 159, 128, 180, 7.2], [153, 156, 187, 177, -8.5]]
  },
  shy: {
    summer_black_socks: [[191, 127, 224, 150], [249, 124, 271, 149]],
    summer_white_socks: [[191, 127, 224, 150], [249, 124, 271, 149]],
    summer_black_inner: [[191, 127, 224, 150], [249, 124, 271, 149]],
    summer_white_inner: [[191, 127, 224, 150], [249, 124, 271, 149]],
    summer_barefoot: [[191, 127, 224, 150], [249, 124, 271, 149]]
  },
  struggle: {
    summer_black_socks: [[186, 91, 217, 117, 6], [233, 96, 258, 122, 6]],
    summer_white_socks: [[184, 86, 217, 115, 4], [232, 91, 258, 119, 4]],
    summer_black_inner: [[190, 86, 222, 117], [237, 87, 264, 117]],
    summer_white_inner: [[183, 81, 219, 111, 2], [233, 84, 261, 112, 2]],
    summer_barefoot: [[175, 86, 210, 115, 4], [224, 89, 249, 117, 4]]
  },
  tumble: {
    vest_black: [[385, 82, 409, 100, 15], [418, 91, 429, 106, 15]],
    vest_white: [[385, 82, 409, 100, 15], [418, 91, 429, 106, 15]],
    summer_black_socks: [[385, 82, 409, 100, 15], [418, 91, 429, 106, 15]],
    summer_white_socks: [[385, 82, 409, 100, 15], [418, 91, 429, 106, 15]],
    summer_black_inner: [[385, 82, 409, 100, 15], [418, 91, 429, 106, 15]],
    summer_white_inner: [[385, 82, 409, 100, 15], [418, 91, 429, 106, 15]],
    summer_barefoot: [[385, 82, 409, 100, 15], [418, 91, 429, 106, 15]]
  },
  sock5: {
    vest_black: [[112, 70, 143, 95], [159, 70, 185, 95]],
    vest_white: [[112, 70, 143, 95], [159, 70, 185, 95]],
    summer_black_socks: [[112, 70, 143, 95], [159, 70, 185, 95]],
    summer_white_socks: [[112, 70, 143, 95], [159, 70, 185, 95]],
    summer_black_inner: [[114, 70, 145, 95], [161, 70, 187, 95]],
    summer_white_inner: [[114, 70, 145, 95], [161, 70, 187, 95]],
    summer_barefoot: [[114, 70, 145, 95], [161, 70, 187, 95]]
  }
};

// 坐姿小腿以下微动选区（归一化原图坐标 + 旋转角）：严格位于膝盖下方，不触碰大腿、短裤、手部或小腿以外区域
export const MICRO_MOTION = {
  glance: { enabled: true, box: [0.208, 0.785, 0.88, 0.974], angle: -1, mode: 'sway', amp: 4.5, period: 3.2 },
  doze: { enabled: true, box: [0.16, 0.79, 0.909, 0.99], angle: -1.2, mode: 'sway', amp: 4, period: 3.6 },
  sad: { enabled: true, box: [0.16, 0.792, 0.894, 0.99], angle: -0.6, mode: 'sway', amp: 3, period: 4.2 },
  phone: { enabled: true, box: [0.063, 0.779, 0.656, 0.968], angle: 6.5, mode: 'sway', amp: 4.5, period: 3.2 },
  bored: { enabled: true, box: [0.059, 0.779, 0.646, 0.957], angle: 7.3, mode: 'sway', amp: 4, period: 3.4 },
  blank: { enabled: true, box: [0.078, 0.785, 0.663, 0.959], angle: 10, mode: 'sway', amp: 4, period: 3.4 },
  surprise: { enabled: true, box: [0.058, 0.782, 0.594, 0.96], angle: 8.5, mode: 'sway', amp: 4.5, period: 2.8 },
  stretch: { enabled: true, box: [0.073, 0.81, 0.549, 0.966], angle: 8, mode: 'sway', amp: 4, period: 3.2 },
  yawn: { enabled: true, box: [0.067, 0.784, 0.597, 0.967], angle: 10.8, mode: 'sway', amp: 4, period: 3.4 },
  laugh: { enabled: true, box: [0.16, 0.77, 0.648, 0.955], angle: 0, mode: 'sway', amp: 5, period: 2.6 },
  laugh2: { enabled: true, box: [0.16, 0.77, 0.609, 0.99], angle: 0, mode: 'sway', amp: 5, period: 2.6 },
  typing: { enabled: true, box: [0.103, 0.784, 0.667, 0.969], angle: 5.2, mode: 'sway', amp: 4.5, period: 2.4 },
  shy: { enabled: true, box: [0.2, 0.8, 0.88, 0.99], angle: 0, mode: 'sway', amp: 4.5, period: 3 },
  sign: { enabled: true, box: [0.16, 0.79, 0.86, 0.99], angle: 0, mode: 'sway', amp: 4.5, period: 3 },
  music: { enabled: true, box: [0.14, 0.8, 0.86, 0.99], angle: 0, mode: 'sway', amp: 5, period: 2.4 },
  music2: { enabled: true, box: [0.14, 0.8, 0.86, 0.99], angle: 0, mode: 'sway', amp: 5, period: 2.4 },
  music3: { enabled: true, box: [0.14, 0.8, 0.86, 0.99], angle: 0, mode: 'sway', amp: 5, period: 2.4 },
  sitgrieve: { enabled: true, box: [0.12, 0.808, 0.88, 0.99], angle: 0, mode: 'nod', amp: 3.5, period: 3.6 },
  scratch: { enabled: true, box: [0.12, 0.797, 0.88, 0.99], angle: -0.8, mode: 'nod', amp: 3.5, period: 3.6 },
  sniff: { enabled: true, box: [0.543, 0.825, 0.737, 0.991], angle: -63.1, mode: 'nod', amp: 3.5, period: 3.4 },
  footup: { enabled: true, box: [0.201, 0.779, 0.447, 0.989], angle: -22, mode: 'nod', amp: 4, period: 3.2 },
  huglegs: { enabled: true, box: [0.531, 0.856, 0.891, 0.996], angle: -12.1, mode: 'nod', amp: 3, period: 3.6 },
  liechin: { enabled: true, box: [0.105, 0.526, 0.309, 0.688], angle: -0.6, mode: 'sway', amp: 6, period: 3 },
  liehead: { enabled: true, box: [0.109, 0.577, 0.278, 0.728], angle: 0, mode: 'sway', amp: 4, period: 3 },
  lieknee: { enabled: true, box: [0.007, 0.536, 0.227, 1], angle: 0, mode: 'sway', amp: 6, period: 3 },
  fall: { enabled: true, box: [0.156, 0.688, 0.683, 1], angle: 0, mode: 'sway', amp: 6, period: 3 },
  tumble: { enabled: true, box: [0.002, 0.004, 0.386, 1], angle: 0, mode: 'nod', amp: 6, period: 3 }
};

export const MICRO_MOTION_BY_SKIN = {
  huglegs: _mapSkins(_VEST_AND_SUMMER, { enabled: true, box: [0.109, 0.856, 0.469, 0.996], angle: 12.1, mode: 'nod', amp: 3, period: 3.6 })
};

// 默认激活全部非触发动作（idle+oneshot，含新增委屈四动作）；触发动作（NO_LOOP）默认不进循环
export const DEFAULT_LOOP = ACTIONS.map(a => a[0]).filter(k => !NO_LOOP.includes(k));

export const DEFAULTS = {
  pet: {
    ver: 8, x: -1, y: -1, size: DEFAULT_SIZE, scale: DEFAULT_SCALE, hip: HIP_RATIO,
    character: 'dazhuang',
    char_order: [],
    follow: 0, pin: 0, seq: 1, key_log: 1, pin_topmost: 1,
    loop: DEFAULT_LOOP.slice(),
    action_order: ACTIONS.map(a => a[0]),
    hide_key: 'Ctrl+Alt+H', clip: 1, music: 1, remember: 1, right_click: 1,
    music_peak: 0.003, skin: DEFAULT_SKIN, sock_black: 1,
    action: 'glance', backlight: 30,
    autostart: 1, beta_update: 0,
    // 任务栏遮挡保护：桌宠与任务栏重叠时强制抬到任务栏之上
    taskbar_guard: 1,
    // 犯困 / 睡着时头顶飘 Z
    zzz: 1,
    // 吸附屏幕边缘偷看（漏出半个头）
    snap_edge: 0,
    // 新建文件夹时偷偷传送过来围观
    peek_folder: 0,
    // 按住鼠标出现圆环快捷菜单（默认关闭）
    ring_menu: 0,
    // 截图功能开关（默认关闭）与快捷键
    shot_enabled: 0,
    shot_key: 'Ctrl+Alt+S',
    // 桌面右键菜单「召唤大壮」
    summon_menu: 0,
    // 额外的大壮数量（0~5）
    instances: 0,
    // 多只大壮物理碰撞（默认开启，与加开关前常开行为一致；关闭可重叠）
    inst_collide: 1,
    // 性能模式（默认关）：待机降帧+无变化不重绘，忙碌自动全帧
    perf_mode: 0,
    // 开发者模式：显示覆盖范围（默认关，红框=窗口/裁切挡点击范围，绿框=可见像素盒）
    dev_overlay: 0,
    // 网络代理设置（system: 跟随系统代理 / direct: 直连 / custom: 自定义代理）
    proxy_mode: 'system',
    proxy_url: '',
    // 头部互动（戳/按压/摸头/连戳）：开关、阈值、自定义台词、动作槽覆盖
    interact: defaultInteractConfig()
  },
  stat: { date: '', touch: 0, keys: 0, secs: 0, total: 0, poke: 0, pet: 0, press: 0, cry: 0 },
  chars: {},
  ring: [],
  inst: {}
};

const BOOL_KEYS = new Set(['follow', 'pin', 'seq', 'clip', 'music', 'remember',
  'sock_black', 'autostart', 'right_click', 'key_log', 'pin_topmost', 'beta_update',
  'taskbar_guard', 'zzz', 'snap_edge', 'peek_folder', 'ring_menu', 'shot_enabled', 'summon_menu', 'inst_collide', 'perf_mode', 'dev_overlay']);
const NUM_KEYS = new Set(['ver', 'x', 'y', 'scale', 'hip', 'music_peak',
  'backlight', 'instances', 'panel_w', 'panel_h', 'panel_x', 'panel_y']);
const LIST_KEYS = new Set(['loop', 'action_order', 'char_order']);

export function parseIni(text) {
  const sections = Object.create(null);
  const order = [];
  let cur = null;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith(';') || line.startsWith('#')) continue;
    const m = line.match(/^\[(.+)\]$/);
    if (m) {
      cur = m[1].trim();
      if (!sections[cur]) { sections[cur] = Object.create(null); order.push(cur); }
      continue;
    }
    const i = line.indexOf('=');
    if (i > 0 && cur) {
      sections[cur][line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
  }
  return { sections, order };
}

// ini 单行值编码（S13）：提醒/圆环文本含换行、制表或首尾空格时，
// 直接写入会把第二行解析成新键/伪造 section。需要转义时写成带
// \u0001 标记的 JSON 字符串，读取时识别标记还原；普通文本（尤其
// Windows 路径的反斜杠）原样写入，旧 ini 完全兼容、不误解码。
const INI_ENC_MARK = '\u0001';
export function encodeIniText(v) {
  const t = String(v == null ? '' : v);
  if (!/[\r\n\t]/.test(t) && t === t.trim()) return t;
  return JSON.stringify(INI_ENC_MARK + t);
}
export function decodeIniText(v) {
  const t = String(v == null ? '' : v);
  if (t.startsWith('"')) {
    try {
      const parsed = JSON.parse(t);
      if (typeof parsed === 'string' && parsed.startsWith(INI_ENC_MARK)) {
        return parsed.slice(INI_ENC_MARK.length);
      }
    } catch (_) { /* 非编码值，原样返回 */ }
  }
  return t;
}
// 枚举/id 类单行字段：剔除换行与 section 括号，防写坏 ini 结构
const iniSingleLine = v => String(v == null ? '' : v).replace(/[\r\n\[\]]+/g, ' ').trim();

function parseActionDurMap(raw) {
  const out = {};
  if (!raw || typeof raw !== 'string') return out;
  for (const part of raw.split(',')) {
    const idx = part.indexOf(':');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = parseFloat(part.slice(idx + 1).trim());
    if (k && Number.isFinite(v) && v >= 0.02 && v <= 5) out[k] = Number(v.toFixed(3));
  }
  return out;
}

function serializeActionDurMap(map) {
  if (!map || typeof map !== 'object') return '';
  return Object.entries(map)
    .filter(([k, v]) => k && Number.isFinite(Number(v)) && Number(v) >= 0.02 && Number(v) <= 5)
    .map(([k, v]) => `${iniSingleLine(k)}:${Number(v).toFixed(3).replace(/\.?0+$/, '')}`)
    .join(',');
}

function parseActionDwellMap(raw) {
  const out = {};
  if (!raw || typeof raw !== 'string') return out;
  for (const part of raw.split(',')) {
    const idx = part.indexOf(':');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const vals = part.slice(idx + 1).trim().split('-').map(s => parseFloat(s.trim()));
    if (k && vals.length >= 2 && Number.isFinite(vals[0]) && Number.isFinite(vals[1])) {
      const lo = Math.max(1, Math.min(120, vals[0]));
      const hi = Math.max(lo, Math.min(120, vals[1]));
      out[k] = [Number(lo.toFixed(1)), Number(hi.toFixed(1))];
    }
  }
  return out;
}

function serializeActionDwellMap(map) {
  if (!map || typeof map !== 'object') return '';
  return Object.entries(map)
    .filter(([k, v]) => k && Array.isArray(v) && v.length >= 2 && Number.isFinite(Number(v[0])) && Number.isFinite(Number(v[1])))
    .map(([k, v]) => {
      const lo = Math.max(1, Math.min(120, Number(v[0])));
      const hi = Math.max(lo, Math.min(120, Number(v[1])));
      return `${iniSingleLine(k)}:${lo.toFixed(1).replace(/\.0$/, '')}-${hi.toFixed(1).replace(/\.0$/, '')}`;
    })
    .join(',');
}

function parseActionWeightMap(raw) {
  const out = {};
  if (!raw || typeof raw !== 'string') return out;
  for (const part of raw.split(',')) {
    const idx = part.indexOf(':');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = parseFloat(part.slice(idx + 1).trim());
    if (k && Number.isFinite(v) && v >= 0.1 && v <= 10) out[k] = Number(v.toFixed(2));
  }
  return out;
}

function serializeActionWeightMap(map) {
  if (!map || typeof map !== 'object') return '';
  return Object.entries(map)
    .filter(([k, v]) => k && Number.isFinite(Number(v)) && Number(v) >= 0.1 && Number(v) <= 10)
    .map(([k, v]) => `${iniSingleLine(k)}:${Number(v).toFixed(2).replace(/\.?0+$/, '')}`)
    .join(',');
}

function boolOf(v, dflt) {
  if (v === undefined) return dflt;
  return !['', '0', 'false', 'no', 'off'].includes(String(v).trim().toLowerCase());
}

export function loadConfig(text, availableKeys) {
  const cfg = JSON.parse(JSON.stringify(DEFAULTS));
  const ini = parseIni(text);
  const pet = ini.sections.pet || {};
  for (const k of Object.keys(pet)) {
    const v = pet[k];
    if (BOOL_KEYS.has(k)) cfg.pet[k] = boolOf(v, DEFAULTS.pet[k]) ? 1 : 0;
    else if (NUM_KEYS.has(k)) {
      const n = parseFloat(v);
      if (Number.isFinite(n)) cfg.pet[k] = n;
    } else if (LIST_KEYS.has(k)) {
      cfg.pet[k] = v.split(',').map(s => s.trim()).filter(Boolean);
    } else cfg.pet[k] = v;
  }
  // 旧版皮肤键（base/summer/white）迁移到新版服装；纯白版素材已下线，回退到正装
  const oldSkin = cfg.pet.skin;
  const legacySkin = {
    base: cfg.pet.sock_black ? 'std_black' : 'std_white',
    summer: cfg.pet.sock_black ? 'summer_black_socks' : 'summer_white_socks',
    white: 'std_white',
    summer_black_shorts: 'summer_black_inner',
    summer_white_shorts: 'summer_white_inner'
  };
  cfg.pet.skin = legacySkin[oldSkin] || (SKIN_DIRS[oldSkin] ? oldSkin : DEFAULT_SKIN);
  // 旧版本配置缩放不沿用
  if ((cfg.pet.ver || 0) < 3) cfg.pet.scale = DEFAULT_SCALE;
  cfg.pet.scale = Math.min(SCALE_MAX, Math.max(SCALE_MIN, cfg.pet.scale || DEFAULT_SCALE));
  // 从旧版 0.625 / 0.7126 锚点平滑迁移到新的“着地/屁股”基准比例
  if (Math.abs((cfg.pet.hip || 0) - 0.625) < 0.002 || Math.abs((cfg.pet.hip || 0) - 0.7126) < 0.002) {
    cfg.pet.hip = HIP_RATIO;
  }
  const petSizeRaw = parseFloat(pet.size);
  cfg.pet.size = Number.isFinite(petSizeRaw)
    ? Math.round(Math.max(SIZE_MIN, Math.min(SIZE_MAX, petSizeRaw)))
    : (Number.isFinite(parseFloat(pet.scale))
      ? scaleToSize(parseFloat(pet.scale), { effH: 480, effW: POSE_CANVAS.W })
      : DEFAULT_SIZE);
  cfg.pet.hip = Math.min(0.9, Math.max(0.3, cfg.pet.hip || HIP_RATIO));
  // 跟随窗口+固定到窗体合并为吸附窗口(follow)：旧配置 follow=1且pin=1 表示固定不动，迁移为吸附关
  if (cfg.pet.follow && cfg.pet.pin) cfg.pet.follow = 0;
  cfg.pet.pin = 0;
  const pm = String(cfg.pet.proxy_mode || 'system').trim().toLowerCase();
  cfg.pet.proxy_mode = ['system', 'direct', 'custom'].includes(pm) ? pm : 'system';
  cfg.pet.proxy_url = String(cfg.pet.proxy_url || '').trim();

  const avail = availableKeys && availableKeys.length ? availableKeys : ACTIONS.map(a => a[0]);
  const allowed = new Set(avail);
  let order = (cfg.pet.action_order || []).filter((k, i, a) => allowed.has(k) && a.indexOf(k) === i);
  order = order.concat(avail.filter(k => !order.includes(k)));
  cfg.pet.action_order = order;
  let loop = (cfg.pet.loop || []).filter((k, i, a) => allowed.has(k) && a.indexOf(k) === i);
  // ver<6 迁移：默认激活全部非触发动作，已有用户配置补入缺失的非触发动作（仅一次，保存后 ver=7 不再补）
  const hasExplicitLoop = typeof pet.loop === 'string';
  const migrateLoopV5 = (cfg.pet.ver || 0) < 6;
  const migrateOrderV7 = (cfg.pet.ver || 0) < 7;
  const migrateOrderV8 = (cfg.pet.ver || 0) < 8;
  if (migrateLoopV5) {
    if (!hasExplicitLoop || loop.length > 0) {
      for (const k of DEFAULT_LOOP) if (allowed.has(k) && !loop.includes(k)) loop.push(k);
    }
    cfg.pet.ver = 6;
  }
  // ver<7 迁移：触发动作统一移到动作顺序最后（组内相对顺序不变，仅一次）
  if (migrateOrderV7) {
    cfg.pet.action_order = [
      ...cfg.pet.action_order.filter(k => !NO_LOOP.includes(k)),
      ...cfg.pet.action_order.filter(k => NO_LOOP.includes(k))
    ];
    cfg.pet.ver = 7;
  }
  // ver<8 迁移：被拎起挣扎/松手飞出/落地翻滚统一排到动作顺序最后（仅一次）
  if (migrateOrderV8) {
    cfg.pet.action_order = moveTailActionsToEnd(cfg.pet.action_order);
    cfg.pet.ver = 8;
  }
  if (!loop.length) {
    loop = DEFAULT_LOOP.filter(k => allowed.has(k));
    if (!loop.length) loop = order.slice(0, 1);
  }
  cfg.pet.loop = loop;
  const swMinRaw = parseFloat(pet.switch_min);
  const swMaxRaw = parseFloat(pet.switch_max);
  const fSpdRaw = parseFloat(pet.frame_speed);
  cfg.pet.switch_min = Number.isFinite(swMinRaw) ? Math.max(1, Math.min(120, swMinRaw)) : 8;
  cfg.pet.switch_max = Number.isFinite(swMaxRaw) ? Math.max(cfg.pet.switch_min, Math.min(180, swMaxRaw)) : Math.max(cfg.pet.switch_min, 20);
  cfg.pet.frame_speed = Number.isFinite(fSpdRaw) ? Math.max(0.2, Math.min(4.0, fSpdRaw)) : 1.0;
  cfg.pet.sign_phrases = (typeof pet.sign_phrases === 'string' && pet.sign_phrases.length > 0)
    ? decodeIniText(pet.sign_phrases).split(/\r?\n/).map(s => s.trim()).filter(Boolean)
    : [];
  // 头部互动配置：JSON 单行存储；旧配置无此字段/损坏时全默认（向后兼容）
  cfg.pet.interact = defaultInteractConfig();
  if (typeof pet.interact === 'string' && pet.interact.trim()) {
    try {
      cfg.pet.interact = normalizeInteractConfig(JSON.parse(decodeIniText(pet.interact)));
    } catch (_) { /* 损坏则保持默认，不丢其他配置 */ }
  }

  const st = ini.sections.stat || {};
  cfg.stat = {
    date: st.date || '', touch: parseInt(st.touch || '0', 10) || 0,
    keys: parseInt(st.keys || '0', 10) || 0,
    secs: parseFloat(st.secs || '0') || 0, total: parseFloat(st.total || '0') || 0,
    poke: parseInt(st.poke || '0', 10) || 0,
    pet: parseInt(st.pet || '0', 10) || 0,
    press: parseInt(st.press || '0', 10) || 0,
    cry: parseInt(st.cry || '0', 10) || 0
  };

  cfg.reminders = [];
  for (const name of ini.order) {
    if (!/^r\d+$/.test(name)) continue;
    const s = ini.sections[name];
    const due = parseFloat(s.due);
    if (!s.text || !Number.isFinite(due)) continue;
    cfg.reminders.push({ id: name, due, text: decodeIniText(s.text), daily: s.daily === '1' });
  }
  cfg.reminders.sort((a, b) => a.due - b.due);
  cfg.nextRemindId = 1 + cfg.reminders.reduce((m, r) => {
    const n = parseInt(r.id.slice(1), 10) || 0;
    return Math.max(m, n);
  }, 0);
  cfg.chars = Object.create(null);
  for (const name of ini.order) {
    if (!name.startsWith('char:')) continue;
    const cid = name.slice(5).trim();
    if (!cid) continue;
    const s = ini.sections[name] || {};
    const cSize = parseFloat(s.size);
    const cScale = parseFloat(s.scale);
    const cHip = parseFloat(s.hip);
    cfg.chars[cid] = {
      variant: s.variant || s.skin || '',
      sock_black: s.sock_black !== undefined ? (boolOf(s.sock_black, true) ? 1 : 0) : 1,
      size: Number.isFinite(cSize) ? Math.round(Math.min(SIZE_MAX, Math.max(SIZE_MIN, cSize))) : undefined,
      scale: Number.isFinite(cScale) ? Math.min(SCALE_MAX, Math.max(SCALE_MIN, cScale)) : undefined,
      hip: Number.isFinite(cHip) ? Math.min(0.9, Math.max(0.3, cHip)) : undefined,
      action: s.action || '',
      loop: s.loop ? s.loop.split(',').map(x => x.trim()).filter(Boolean) : undefined,
      action_order: s.action_order ? s.action_order.split(',').map(x => x.trim()).filter(Boolean) : undefined,
      variant_order: s.variant_order ? s.variant_order.split(',').map(x => x.trim()).filter(Boolean) : undefined,
      order_synced_at: Number(s.order_synced_at) || 0,
      action_dur: parseActionDurMap(s.action_dur),
      action_dwell: parseActionDwellMap(s.action_dwell),
      action_weight: parseActionWeightMap(s.action_weight)
    };
  }
  if (cfg.chars.dazhuang) {
    const dz = cfg.chars.dazhuang;
    const dzLegacy = {
      base: dz.sock_black ? 'std_black' : 'std_white',
      summer: dz.sock_black ? 'summer_black_socks' : 'summer_white_socks',
      white: 'std_white',
      summer_black_shorts: 'summer_black_inner',
      summer_white_shorts: 'summer_white_inner'
    };
    dz.variant = dzLegacy[dz.variant] || (SKIN_DIRS[dz.variant] ? dz.variant : cfg.pet.skin || DEFAULT_SKIN);
    // ver<6 迁移同步补入角色级 loop（pet.loop 已在上方补齐并置 ver=5，此处以补齐后的为准合并）
    if (migrateOrderV7 && Array.isArray(dz.action_order)) {
      dz.action_order = [
        ...dz.action_order.filter(k => !NO_LOOP.includes(k)),
        ...dz.action_order.filter(k => NO_LOOP.includes(k))
      ];
    }
    if (migrateOrderV8 && Array.isArray(dz.action_order)) {
      dz.action_order = moveTailActionsToEnd(dz.action_order);
    }
    if (migrateLoopV5) {
      if (Array.isArray(dz.loop)) {
        for (const k of DEFAULT_LOOP) if (!dz.loop.includes(k)) dz.loop.push(k);
      } else dz.loop = DEFAULT_LOOP.slice();
    }
  } else {
    cfg.chars.dazhuang = {
      variant: cfg.pet.skin || DEFAULT_SKIN,
      sock_black: cfg.pet.sock_black ? 1 : 0,
      size: cfg.pet.size,
      scale: cfg.pet.scale,
      hip: cfg.pet.hip,
      action: cfg.pet.action || 'glance',
      loop: cfg.pet.loop.slice(),
      action_order: cfg.pet.action_order.slice()
    };
  }
  // 圆环快捷菜单：[ringN] kind=file|dir|url path=... name=...
  cfg.ring = [];
  for (const name of ini.order) {
    if (!/^ring\d+$/.test(name)) continue;
    const s = ini.sections[name] || {};
    if (!s.path) continue;
    cfg.ring.push({
      kind: ['file', 'dir', 'url'].includes(s.kind) ? s.kind : 'file',
      path: decodeIniText(s.path),
      name: decodeIniText(s.name || '')
    });
  }
  // 多只大壮：[inst:N] variant/action/scale/x/y
  cfg.inst = {};
  for (const name of ini.order) {
    const m = name.match(/^inst:(\d+)$/);
    if (!m) continue;
    const s = ini.sections[name] || {};
    const sc = parseFloat(s.scale);
    cfg.inst[m[1]] = {
      variant: s.variant || '',
      action: s.action || '',
      scale: Number.isFinite(sc) ? Math.min(SCALE_MAX, Math.max(SCALE_MIN, sc)) : undefined,
      x: Number.isFinite(parseInt(s.x, 10)) ? parseInt(s.x, 10) : undefined,
      y: Number.isFinite(parseInt(s.y, 10)) ? parseInt(s.y, 10) : undefined
    };
  }
  const instN = Math.round(Number(cfg.pet.instances) || 0);
  cfg.pet.instances = Math.min(5, Math.max(0, instN));
  cfg.pet.shot_key = cfg.pet.shot_key || 'Ctrl+Alt+S';
  cfg.pet.character = cfg.pet.character || 'dazhuang';
  return cfg;
}

export function getActiveCharState(cfg, charSpec) {
  const id = (charSpec && charSpec.id) || (cfg && cfg.pet && cfg.pet.character) || 'dazhuang';
  if (!cfg.chars) cfg.chars = {};
  const allIds = (charSpec && Array.isArray(charSpec.actions) && charSpec.actions.length)
    ? charSpec.actions.map(a => a.id)
    : ACTIONS.map(a => a[0]);
  const allowed = new Set(allIds);
  const defaultLoop = (charSpec && Array.isArray(charSpec.defaultLoop) && charSpec.defaultLoop.length)
    ? charSpec.defaultLoop.filter(k => allowed.has(k))
    : ((charSpec && Array.isArray(charSpec.actions) && charSpec.actions.length)
      ? charSpec.actions.filter(a => a.category !== 'trigger'
          && !(charSpec.bindings && charSpec.bindings.remindThrow === a.id)).map(a => a.id)
      : DEFAULT_LOOP.slice());
  const variants = (charSpec && Array.isArray(charSpec.variants) && charSpec.variants.length)
    ? charSpec.variants
    : [{ id: 'default' }];
  const cur = cfg.chars[id] || {};
  const manifestOrderAt = Number(charSpec && charSpec.orderUpdatedAt) || 0;
  const localOrderAt = Number(cur.order_synced_at) || 0;
  const useManifestOrder = manifestOrderAt > localOrderAt;
  const savedOrder = Array.isArray(cur.action_order) ? cur.action_order : [];
  const prevOrder = useManifestOrder ? [] : savedOrder;
  // 已知动作以保存过的 action_order 为准：校准器重排/删除 bump orderUpdatedAt
  // 后 prevOrder 清空曾让全部动作变 newlyAdded、取消勾选被全量补回 loop；
  // 无保存 order 时无法区分新动作与取消勾选，宁可不自动补
  const prevKnown = new Set(savedOrder);
  const hasSavedLoop = Array.isArray(cur.loop) && cur.loop.length > 0;
  let order = useManifestOrder
    ? allIds.slice()
    : prevOrder.filter((k, i, a) => allowed.has(k) && a.indexOf(k) === i);
  const newlyAdded = savedOrder.length ? allIds.filter(k => !prevKnown.has(k)) : [];
  if (!useManifestOrder) order = order.concat(newlyAdded);
  let loop = Array.isArray(cur.loop)
    ? cur.loop.filter((k, i, a) => allowed.has(k) && a.indexOf(k) === i)
    : [];
  // 新建的非触发动作默认自动激活进入循环列表，无需再手动去设置页勾选
  if (hasSavedLoop && newlyAdded.length && charSpec && Array.isArray(charSpec.actions)) {
    const actById = new Map(charSpec.actions.map(a => [a.id, a]));
    for (const nid of newlyAdded) {
      const meta = actById.get(nid);
      if (meta && meta.category !== 'trigger' && !loop.includes(nid)
          && !(charSpec.bindings && charSpec.bindings.remindThrow === nid)) {
        loop.push(nid);
      }
    }
  }
  if (!loop.length) {
    loop = defaultLoop.filter(k => allowed.has(k));
    if (!loop.length) loop = order.slice(0, 1);
  }
  const variantIds = new Set(variants.map(v => v.id));
  const defVariant = variants[0].id;
  const variant = variantIds.has(cur.variant) ? cur.variant : defVariant;
  const defAction = (charSpec && charSpec.defaultAction && allowed.has(charSpec.defaultAction))
    ? charSpec.defaultAction
    : (order[0] || 'glance');
  const action = allowed.has(cur.action) ? cur.action : defAction;
  const defHip = (charSpec && charSpec.canvas && charSpec.canvas.height)
    ? (charSpec.canvas.anchorY / charSpec.canvas.height)
    : HIP_RATIO;
  const metrics = resolveCharEffectiveMetrics(charSpec);
  const size = Number.isFinite(Number(cur.size))
    ? Math.round(Math.min(SIZE_MAX, Math.max(SIZE_MIN, Number(cur.size))))
    : (Number.isFinite(Number(cur.scale))
      ? scaleToSize(Number(cur.scale), metrics)
      : DEFAULT_SIZE);
  const scale = Number.isFinite(Number(cur.scale))
    ? Math.min(SCALE_MAX, Math.max(SCALE_MIN, Number(cur.scale)))
    : sizeToScale(size, metrics);
  const hip = Number.isFinite(cur.hip) ? Math.min(0.9, Math.max(0.3, cur.hip)) : Math.min(0.9, Math.max(0.3, defHip));
  const sock_black = cur.sock_black !== undefined ? (cur.sock_black ? 1 : 0) : 1;
  const order_synced_at = Math.max(localOrderAt, manifestOrderAt);
  const rawVarIds = variants.map(v => v.id);
  const rawVarSet = new Set(rawVarIds);
  let variant_order = Array.isArray(cur.variant_order)
    ? cur.variant_order.filter((k, i, a) => rawVarSet.has(k) && a.indexOf(k) === i)
    : [];
  for (const vid of rawVarIds) {
    if (!variant_order.includes(vid)) variant_order.push(vid);
  }
  const action_dur = (cur.action_dur && typeof cur.action_dur === 'object') ? { ...cur.action_dur } : {};
  const action_dwell = (cur.action_dwell && typeof cur.action_dwell === 'object') ? { ...cur.action_dwell } : {};
  const action_weight = (cur.action_weight && typeof cur.action_weight === 'object') ? { ...cur.action_weight } : {};
  const out = { variant, sock_black, size, scale, hip, action, loop, action_order: order, variant_order, order_synced_at, action_dur, action_dwell, action_weight };
  cfg.chars[id] = out;
  return out;
}

export function setActiveCharState(cfg, charSpec, patch = {}) {
  const cur = getActiveCharState(cfg, charSpec);
  const nextPatch = { ...patch };
  const metrics = resolveCharEffectiveMetrics(charSpec);
  if ('size' in nextPatch && Number.isFinite(Number(nextPatch.size))) {
    nextPatch.size = Math.round(Math.min(SIZE_MAX, Math.max(SIZE_MIN, Number(nextPatch.size))));
    if (!('scale' in nextPatch)) nextPatch.scale = sizeToScale(nextPatch.size, metrics);
  } else if ('scale' in nextPatch && Number.isFinite(Number(nextPatch.scale)) && !('size' in nextPatch)) {
    nextPatch.size = scaleToSize(Number(nextPatch.scale), metrics);
  }
  Object.assign(cur, nextPatch);
  const synced = getActiveCharState(cfg, charSpec);
  if (charSpec && charSpec.id === 'dazhuang') {
    cfg.pet.skin = synced.variant;
    cfg.pet.sock_black = synced.sock_black;
    cfg.pet.size = synced.size;
    cfg.pet.scale = synced.scale;
    cfg.pet.hip = synced.hip;
    cfg.pet.action = synced.action;
    cfg.pet.loop = synced.loop.slice();
    cfg.pet.action_order = synced.action_order.slice();
  }
  return synced;
}

export function serializeConfig(cfg) {
  const p = cfg.pet;
  const lines = [
    '; 桌宠唯一配置文件：[pet] 常规设置，[stat] 陪伴统计，[char:<id>] 各角色配置，[rN] 提醒事项（due=到期时间戳，text=内容）',
    '[pet]'
  ];
  const push = (k, v) => lines.push(`${k} = ${String(v == null ? '' : v).replace(/[\r\n]+/g, ' ')}`);
  push('ver', Math.max(8, p.ver || 8));
  push('character', p.character || 'dazhuang');
  if (Array.isArray(p.char_order) && p.char_order.length) push('char_order', p.char_order.join(','));
  push('x', p.x);
  push('y', p.y);
  push('size', Math.round(Math.min(SIZE_MAX, Math.max(SIZE_MIN, Number.isFinite(Number(p.size)) ? Number(p.size) : DEFAULT_SIZE))));
  push('scale', Number(p.scale).toFixed(3));
  push('hip', Number(p.hip).toFixed(4));
  push('follow', p.follow ? '1' : '0');
  push('pin', '0'); // 已合并入吸附窗口(follow)，旧字段保留兼容
  push('seq', p.seq ? '1' : '0');
  if (Number.isFinite(Number(p.switch_min)) && Number(p.switch_min) > 0) {
    const sm = Math.max(1, Math.min(120, Number(p.switch_min)));
    push('switch_min', sm);
    const sx = Number.isFinite(Number(p.switch_max)) ? Math.max(sm, Math.min(180, Number(p.switch_max))) : Math.max(sm, 20);
    push('switch_max', sx);
  }
  if (Number.isFinite(Number(p.frame_speed)) && Number(p.frame_speed) > 0) {
    push('frame_speed', Math.max(0.2, Math.min(4.0, Number(p.frame_speed))).toFixed(2));
  }
  if (Array.isArray(p.sign_phrases) && p.sign_phrases.length) {
    lines.push(`sign_phrases = ${encodeIniText(p.sign_phrases.join('\n'))}`);
  }
  push('loop', p.loop.join(','));
  push('action_order', p.action_order.join(','));
  push('hide_key', p.hide_key === undefined || p.hide_key === null ? 'Ctrl+Alt+H' : p.hide_key);
  push('clip', p.clip ? '1' : '0');
  push('music', p.music ? '1' : '0');
  push('remember', p.remember ? '1' : '0');
  push('right_click', p.right_click ? '1' : '0');
  push('key_log', p.key_log ? '1' : '0');
  push('pin_topmost', p.pin_topmost ? '1' : '0');
  push('music_peak', (Number.isFinite(Number(p.music_peak)) ? Number(p.music_peak) : 0.003).toFixed(5));
  push('skin', p.skin || DEFAULT_SKIN);
  push('backlight', p.backlight || 0);
  push('action', p.action || 'glance');
  push('autostart', p.autostart ? '1' : '0');
  push('beta_update', p.beta_update ? '1' : '0');
  push('taskbar_guard', p.taskbar_guard ? '1' : '0');
  push('zzz', p.zzz ? '1' : '0');
  push('snap_edge', p.snap_edge ? '1' : '0');
  push('peek_folder', p.peek_folder ? '1' : '0');
  push('ring_menu', p.ring_menu ? '1' : '0');
  push('shot_enabled', p.shot_enabled ? '1' : '0');
  push('shot_key', p.shot_key || 'Ctrl+Alt+S');
  push('summon_menu', p.summon_menu ? '1' : '0');
  push('instances', Math.min(5, Math.max(0, Math.round(Number(p.instances) || 0))));
  push('inst_collide', p.inst_collide !== 0 ? '1' : '0');
  push('perf_mode', p.perf_mode ? '1' : '0');
  push('dev_overlay', p.dev_overlay ? '1' : '0');
  push('proxy_mode', ['system', 'direct', 'custom'].includes(p.proxy_mode) ? p.proxy_mode : 'system');
  push('proxy_url', p.proxy_url || '');
  lines.push(`interact = ${encodeIniText(JSON.stringify(normalizeInteractConfig(p.interact)))}`);
  for (const k of ['panel_w', 'panel_h', 'panel_x', 'panel_y']) {
    if (Number.isFinite(Number(p[k])) && p[k] !== undefined && p[k] !== null && p[k] !== '') push(k, Math.round(Number(p[k])));
  }
  lines.push('', '[stat]');
  lines.push(`date = ${cfg.stat.date || ''}`);
  lines.push(`touch = ${cfg.stat.touch | 0}`);
  lines.push(`keys = ${cfg.stat.keys | 0}`);
  lines.push(`secs = ${(cfg.stat.secs || 0).toFixed(1)}`);
  lines.push(`total = ${(cfg.stat.total || 0).toFixed(1)}`);
  lines.push(`poke = ${cfg.stat.poke | 0}`);
  lines.push(`pet = ${cfg.stat.pet | 0}`);
  lines.push(`press = ${cfg.stat.press | 0}`);
  lines.push(`cry = ${cfg.stat.cry | 0}`);
  for (const cid of Object.keys(cfg.chars || {})) {
    const cs = cfg.chars[cid];
    if (!cs) continue;
    lines.push('', `[char:${iniSingleLine(cid)}]`);
    if (cs.variant) lines.push(`variant = ${iniSingleLine(cs.variant)}`);
    if (cs.sock_black !== undefined) lines.push(`sock_black = ${cs.sock_black ? '1' : '0'}`);
    if (Number.isFinite(cs.size)) lines.push(`size = ${Math.round(Math.min(SIZE_MAX, Math.max(SIZE_MIN, Number(cs.size))))}`);
    if (Number.isFinite(cs.scale)) lines.push(`scale = ${Number(cs.scale).toFixed(3)}`);
    if (Number.isFinite(cs.hip)) lines.push(`hip = ${Number(cs.hip).toFixed(4)}`);
    if (cs.action) lines.push(`action = ${iniSingleLine(cs.action)}`);
    if (Array.isArray(cs.loop)) lines.push(`loop = ${cs.loop.map(iniSingleLine).join(',')}`);
    if (Array.isArray(cs.action_order)) lines.push(`action_order = ${cs.action_order.map(iniSingleLine).join(',')}`);
    if (Array.isArray(cs.variant_order) && cs.variant_order.length) lines.push(`variant_order = ${cs.variant_order.map(iniSingleLine).join(',')}`);
    if (Number(cs.order_synced_at) > 0) lines.push(`order_synced_at = ${Math.round(Number(cs.order_synced_at))}`);
    const durLine = serializeActionDurMap(cs.action_dur);
    if (durLine) lines.push(`action_dur = ${durLine}`);
    const dwellLine = serializeActionDwellMap(cs.action_dwell);
    if (dwellLine) lines.push(`action_dwell = ${dwellLine}`);
    const weightLine = serializeActionWeightMap(cs.action_weight);
    if (weightLine) lines.push(`action_weight = ${weightLine}`);
  }
  for (const r of cfg.reminders || []) {
    lines.push('', `[${iniSingleLine(r.id)}]`);
    lines.push(`due = ${Number(r.due).toFixed(3)}`);
    lines.push(`text = ${encodeIniText(r.text)}`);
    lines.push(`daily = ${r.daily ? '1' : '0'}`);
  }
  const ring = Array.isArray(cfg.ring) ? cfg.ring : [];
  if (ring.length) {
    lines.push('', '[ring]');
    lines.push(`n = ${ring.length}`);
    ring.forEach((it, i) => {
      lines.push('', `[ring${i + 1}]`);
      lines.push(`kind = ${iniSingleLine(it.kind || 'file')}`);
      lines.push(`path = ${encodeIniText(it.path || '')}`);
      if (it.name) lines.push(`name = ${encodeIniText(it.name)}`);
    });
  }
  const inst = cfg.inst && typeof cfg.inst === 'object' ? cfg.inst : {};
  for (const k of Object.keys(inst)) {
    const it = inst[k] || {};
    lines.push('', `[inst:${iniSingleLine(k)}]`);
    if (it.variant) lines.push(`variant = ${iniSingleLine(it.variant)}`);
    if (it.action) lines.push(`action = ${iniSingleLine(it.action)}`);
    if (Number.isFinite(it.scale)) lines.push(`scale = ${Number(it.scale).toFixed(3)}`);
    if (Number.isFinite(it.x)) lines.push(`x = ${Math.round(it.x)}`);
    if (Number.isFinite(it.y)) lines.push(`y = ${Math.round(it.y)}`);
  }
  return lines.join('\n') + '\n';
}

export function actionLabelFor(charSpec, key) {
  const hit = charSpec && charSpec.actionMap && charSpec.actionMap.get(key);
  if (hit && hit.label) return hit.label;
  return actionLabel(key);
}

export function actionLabel(key) {
  const hit = ACTIONS.find(a => a[0] === key);
  return hit ? hit[1] : key;
}

export function todayStr(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function fmtDuration(secs) {
  secs = Math.max(0, Math.floor(secs));
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  if (h > 0) return `${h} 小时 ${m} 分`;
  const s = secs % 60;
  if (m > 0) return `${m} 分 ${s} 秒`;
  return `${s} 秒`;
}
