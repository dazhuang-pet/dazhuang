// 角色清单规范、内置大壮适配、URL 解析与运行时角色注册表
import {
  POSE_CANVAS, STRUGGLE_GRAB, STRUGGLE_GRAB_BY_SKIN, POSE_LAYOUT, POSE_LAYOUT_BY_SKIN,
  FILES, ACTIONS,
  NO_LOOP, ONESHOT, SKINS, SKIN_DIRS, DEFAULT_SKIN, POSE_REF,
  EYE_COARSE, EYE_FIXED, BLINK_CONFIG, MICRO_MOTION, MICRO_MOTION_BY_SKIN,
  DEFAULT_SCALE, DWELL
} from './config.js';
import { bridge } from './bridge.js';
import { normalizeInteractLines } from './shared/interact_logic.js';
import { normalizeProjFlyDur } from './shared/action_edit.js';

export const BINDING_SLOTS = [
  { key: 'default', label: '默认待机', desc: '启动或回退时的基础动作' },
  { key: 'drag', label: '拎起拖拽', desc: '鼠标按住拖动角色时播放' },
  { key: 'throwFly', label: '抛出飞行', desc: '快速甩出抛飞时播放' },
  { key: 'throwLand', label: '落地翻滚', desc: '抛飞砸到任务栏落地时播放' },
  { key: 'typing', label: '打字互动', desc: '监听到全局键盘敲击时切换' },
  { key: 'hover', label: '悬停互动', desc: '鼠标悬停角色 2 秒时切换' },
  { key: 'music', label: '听歌检测', desc: '检测到系统播放声音时切换' },
  { key: 'remindBoard', label: '提醒举牌', desc: '闹钟到期展示提醒牌时切换' },
  { key: 'remindThrow', label: '超时投掷', desc: '提醒超时未取消时循环投掷道具' },
  { key: 'poke', label: '戳头互动', desc: '单击/轻戳头部时切换' },
  { key: 'pet', label: '摸头互动', desc: '在头部往复抚摸时切换' },
  { key: 'press', label: '按压头部', desc: '长按头部不动时切换' },
  { key: 'angry', label: '连戳警告', desc: '短时间连续戳头达到警告次数时切换' },
  { key: 'cry', label: '连戳哭泣', desc: '继续连戳达到哭泣次数时切换' }
];

const FILE_MAP = new Map(FILES);
const POSE_REF_BY_STEM = new Map();
for (const [actKey, ref] of Object.entries(POSE_REF)) {
  if (Array.isArray(ref) && ref.length >= 2) {
    POSE_REF_BY_STEM.set(actKey.toLowerCase(), [ref[0], ref[1]]);
    const stem = FILE_MAP.get(actKey);
    if (stem) POSE_REF_BY_STEM.set(stem.toLowerCase(), [ref[0], ref[1]]);
  }
}

export function inferLegacyRefSize(filePath, rawW, rawH, frame = null, skinPose = null) {
  if ((frame && frame.noLegacyRef) || (skinPose && skinPose.noLegacyRef)) return null;
  if (frame && Array.isArray(frame.refSize) && frame.refSize.length >= 2) {
    const rw = Number(frame.refSize[0]) || 0;
    const rh = Number(frame.refSize[1]) || 0;
    if (rw > 0 && rh > 0) return [Math.round(rw), Math.round(rh)];
  }
  if (!filePath || !Number.isFinite(rawW) || !Number.isFinite(rawH)) return null;
  const clean = String(filePath).replace(/\\/g, '/').split('/').pop() || '';
  const stem = clean.replace(/\.[^.]+$/, '').toLowerCase();
  const ref = POSE_REF_BY_STEM.get(stem);
  if (!ref) return null;
  const [refW, refH] = ref;
  if (rawW <= refW * 1.3 && rawH <= refH * 1.3) return null;
  for (const pose of [frame, skinPose]) {
    if (!pose) continue;
    if (Number.isFinite(pose.ax) && pose.ax > refW * 1.15) return null;
    if (Number.isFinite(pose.ay) && pose.ay > refH * 1.15) return null;
  }
  return [refW, refH];
}

// 先生手动微调的各变体设定（2026-12-20 修复素材包 character.json 全量覆盖，
// 与 src/assets/character.json 及 64 张 768 代理素材对应）：
// 锚点/比例/微动/眼睛/眨眼/抓点逐变体隔离，引擎与角色助手均以此为准，
// 未列出的变体沿用 config.js 按皮肤表与动作共享基础值。
const BUILTIN_FX_REGIONS = {
  doze: [{"enabled":true,"mode":"sway","amp":4,"period":3.6,"angle":-1.2,"box":[0.16,0.79,0.909,0.99]},{"enabled":true,"mode":"zzz","amp":6,"period":2.6,"angle":0,"box":[0.52,0.04,0.78,0.28]}],
  sad: [{"enabled":true,"mode":"sway","amp":3,"period":4.2,"angle":-0.6,"box":[0.16,0.792,0.894,0.99]},{"enabled":true,"mode":"zzz","amp":6,"period":2.8,"angle":0,"box":[0.52,0.04,0.78,0.28]}],
  typing: [{"enabled":true,"mode":"sway","amp":4.5,"period":2.4,"angle":5.2,"box":[0.103,0.784,0.667,0.969]},{"enabled":true,"mode":"typingBubbles","alwaysOn":false,"amp":6,"period":1.2,"angle":0,"box":[0.1,0.42,0.9,0.66]}],
  shy: [{"enabled":true,"mode":"sway","amp":4.5,"period":3,"angle":0,"box":[0.2,0.8,0.88,0.99]},{"enabled":true,"mode":"scratch","amp":4,"period":1.6,"angle":0,"box":[0.3,0.095,0.475,0.215]}],
  sign: [{"enabled":true,"mode":"sway","amp":4.5,"period":3,"angle":0,"box":[0.16,0.79,0.86,0.99]},{"enabled":true,"mode":"board","alwaysOn":false,"amp":6,"period":3.0,"angle":0,"box":[0.08,-0.26,0.92,0.06]}],
  music: [{"enabled":true,"mode":"notes","alwaysOn":false,"amp":6,"period":2.1,"angle":0,"box":[0.12,-0.04,0.88,0.28]}],
  struggle: [{"enabled":true,"mode":"dizzy","alwaysOn":false,"amp":6,"period":2.4,"angle":0,"box":[0.48,0.04,0.88,0.24]}],
  tumble: [{"enabled":true,"mode":"nod","amp":6,"period":3,"angle":0,"box":[0.002,0.004,0.386,1]},{"enabled":true,"mode":"dust","alwaysOn":false,"amp":6,"period":1.0,"angle":0,"box":[0.15,0.78,0.85,1.04]}]
};

const BUILTIN_SKIN_OVERRIDES = {
  glance: {"std_black":{"ax":394,"ay":594,"blink":{"eyeFixed":[[399,160,449,198],[482,158,506,197]],"mode":"auto","userEdited":true},"microMotion":{"amp":4.5,"angle":-1,"box":[0.284,0.808,0.783,1],"enabled":true,"mode":"sway","period":3.2,"regions":[{"amp":4.5,"angle":-1,"box":[0.284,0.808,0.783,1],"enabled":true,"mode":"sway","period":3.2}]},"noLegacyRef":true,"proxySize":768,"s":0.6247,"userEdited":true},"std_white":{"ax":397,"ay":592,"blink":{"eyeFixed":[[398,160,449,200],[481,158,504,197]],"mode":"auto","userEdited":true},"microMotion":{"amp":4.5,"angle":-1,"box":[0.284,0.787,0.781,1],"enabled":true,"mode":"sway","period":3.2,"regions":[{"amp":4.5,"angle":-1,"box":[0.284,0.787,0.781,1],"enabled":true,"mode":"sway","period":3.2}]},"noLegacyRef":true,"proxySize":768,"s":0.625,"userEdited":true},"summer_barefoot":{"ax":384,"ay":586,"blink":{"eyeFixed":[[380,162,432,200],[467,162,491,197]],"mode":"auto","userEdited":true},"microMotion":{"amp":4.5,"angle":-1,"box":[0.247,0.778,0.786,1],"enabled":true,"mode":"sway","period":3.2,"regions":[{"amp":4.5,"angle":-1,"box":[0.247,0.778,0.786,1],"enabled":true,"mode":"sway","period":3.2}]},"noLegacyRef":true,"proxySize":768,"s":0.6188,"userEdited":true},"summer_black_inner":{"ax":382,"ay":586,"blink":{"eyeFixed":[[382,162,433,200],[470,162,492,199]],"mode":"auto","userEdited":true},"microMotion":{"amp":4.5,"angle":-1,"box":[0.257,0.777,0.784,1],"enabled":true,"mode":"sway","period":3.2,"regions":[{"amp":4.5,"angle":-1,"box":[0.257,0.777,0.784,1],"enabled":true,"mode":"sway","period":3.2}]},"noLegacyRef":true,"proxySize":768,"s":0.6229,"userEdited":true},"summer_black_socks":{"blink":{"eyeFixed":[[178,121,211,147],[233,121,247,144]],"mode":"auto","userEdited":true},"microMotion":{"amp":4.5,"angle":-1,"box":[0.179,0.762,0.91,0.974],"enabled":true,"mode":"sway","period":3.2},"userEdited":true},"summer_white_inner":{"ax":382,"ay":587,"blink":{"eyeFixed":[[382,162,433,200],[470,162,492,199]],"mode":"auto","userEdited":true},"microMotion":{"amp":4.5,"angle":-1,"box":[0.267,0.778,0.796,1],"enabled":true,"mode":"sway","period":3.2,"regions":[{"amp":4.5,"angle":-1,"box":[0.267,0.778,0.796,1],"enabled":true,"mode":"sway","period":3.2}]},"noLegacyRef":true,"proxySize":768,"s":0.6229,"userEdited":true},"summer_white_socks":{"ax":180,"ay":385,"blink":{"eyeFixed":[[176,121,209,145],[230,120,245,144]],"mode":"auto","userEdited":true},"microMotion":{"amp":4.5,"angle":-1,"box":[0.157,0.761,0.88,0.974],"enabled":true,"mode":"sway","period":3.2},"s":1,"userEdited":true},"vest_black":{"blink":{"eyeFixed":[[183,120,215,145],[237,122,251,144]],"mode":"auto","userEdited":true},"userEdited":true},"vest_white":{"ax":184,"ay":391,"blink":{"eyeFixed":[[182,121,215,145],[237,122,252,143]],"mode":"auto","userEdited":true},"s":1,"userEdited":true}},
  doze: {"std_black":{"ax":385,"ay":594,"blink":{"eyeFixed":[[321,205,385,242,-7.1],[426,200,484,235,1]],"mode":"auto","userEdited":true},"microMotion":{"amp":4,"angle":-1.2,"box":[0.267,0.813,0.782,1],"enabled":true,"mode":"sway","period":3.6,"regions":[{"amp":4,"angle":-1.2,"box":[0.267,0.813,0.782,1],"enabled":true,"mode":"sway","period":3.6},{"amp":4,"angle":0,"box":[0.654,0,0.844,0.232],"enabled":true,"mode":"zzz","period":3.6}]},"noLegacyRef":true,"proxySize":768,"s":0.625,"userEdited":true},"std_white":{"ax":385,"ay":594,"blink":{"eyeFixed":[[321,205,385,240,-7.8],[426,200,484,235,2.7]],"mode":"auto","userEdited":true},"microMotion":{"amp":4,"angle":-1.2,"box":[0.267,0.813,0.782,1],"enabled":true,"mode":"sway","period":3.6,"regions":[{"amp":4,"angle":-1.2,"box":[0.267,0.813,0.782,1],"enabled":true,"mode":"sway","period":3.6},{"amp":4,"angle":0,"box":[0.663,0,0.842,0.25],"enabled":true,"mode":"zzz","period":3.6}]},"noLegacyRef":true,"proxySize":768,"s":0.625,"userEdited":true},"summer_barefoot":{"ax":154,"ay":386,"microMotion":{"amp":4,"angle":-0.5,"box":[0.105,0.76,0.908,0.99],"enabled":true,"mode":"sway","period":3.6,"regions":[{"amp":4,"angle":-0.5,"box":[0.105,0.76,0.908,0.99],"enabled":true,"mode":"sway","period":3.6},{"amp":4,"angle":0,"box":[0.71,0.003,1.005,0.26],"enabled":true,"mode":"zzz","period":3.6}]},"s":1,"userEdited":true},"summer_black_inner":{"ax":380,"ay":597,"blink":{"eyeFixed":[[305,193,366,233,-10.6],[411,186,471,230,5.2]],"mode":"auto","userEdited":true},"microMotion":{"amp":4,"angle":-1.2,"box":[0.227,0.789,0.781,1],"enabled":true,"mode":"sway","period":3.6,"regions":[{"amp":4,"angle":-1.2,"box":[0.227,0.789,0.781,1],"enabled":true,"mode":"sway","period":3.6},{"amp":4,"angle":0,"box":[0.647,0.003,0.829,0.243],"enabled":true,"mode":"zzz","period":3.6}]},"noLegacyRef":true,"proxySize":768,"s":0.6159,"userEdited":true},"summer_black_socks":{"blink":{"eyeFixed":[[119,142,158,163,-10.6],[184,140,219,158,5.2]],"mode":"auto"},"microMotion":{"amp":4,"angle":-1.2,"box":[0.119,0.764,0.909,0.99],"enabled":true,"mode":"sway","period":3.6,"regions":[{"amp":4,"angle":-1.2,"box":[0.119,0.764,0.909,0.99],"enabled":true,"mode":"sway","period":3.6},{"amp":4,"angle":0,"box":[0.723,0.003,1.001,0.252],"enabled":true,"mode":"zzz","period":3.6}]},"userEdited":true},"summer_white_inner":{"ax":160,"ay":385,"blink":{"eyeFixed":[[119,142,158,163,-10.6],[184,140,219,158,5.2]],"mode":"auto"},"microMotion":{"amp":4,"angle":-1.2,"box":[0.135,0.755,0.909,0.99],"enabled":true,"mode":"sway","period":3.6,"regions":[{"amp":4,"angle":-1.2,"box":[0.135,0.755,0.909,0.99],"enabled":true,"mode":"sway","period":3.6},{"amp":4,"angle":0,"box":[0.706,-0.002,1.013,0.26],"enabled":true,"mode":"zzz","period":3.6}]},"s":1,"userEdited":true},"summer_white_socks":{"blink":{"eyeFixed":[[119,142,158,163,-10.6],[184,140,219,158,5.2]],"mode":"auto"},"microMotion":{"amp":4,"angle":-1.2,"box":[0.16,0.79,0.909,0.99],"enabled":true,"mode":"sway","period":3.6,"regions":[{"amp":4,"angle":-1.2,"box":[0.16,0.79,0.909,0.99],"enabled":true,"mode":"sway","period":3.6},{"amp":4,"angle":0,"box":[0.702,-0.002,1.005,0.258],"enabled":true,"mode":"zzz","period":3.6}]},"userEdited":true},"vest_black":{"blink":{"eyeFixed":[[115,149,156,171,-4.9],[185,146,222,168,-2.1]],"mode":"auto","userEdited":true},"microMotion":{"amp":4,"angle":-1.2,"box":[0.16,0.79,0.909,0.99],"enabled":true,"mode":"sway","period":3.6,"regions":[{"amp":4,"angle":-1.2,"box":[0.16,0.79,0.909,0.99],"enabled":true,"mode":"sway","period":3.6},{"amp":4,"angle":0,"box":[0.736,0,1.005,0.274],"enabled":true,"mode":"zzz","period":3.6}]},"userEdited":true},"vest_white":{"ax":162,"ay":392,"blink":{"eyeFixed":[[115,149,157,170,-10.6],[185,147,222,166,5.2]],"mode":"auto"},"microMotion":{"amp":4,"angle":-1.2,"box":[0.16,0.79,0.909,0.99],"enabled":true,"mode":"sway","period":3.6,"regions":[{"amp":4,"angle":-1.2,"box":[0.16,0.79,0.909,0.99],"enabled":true,"mode":"sway","period":3.6},{"amp":4,"angle":0,"box":[0.74,-0.002,1.005,0.252],"enabled":true,"mode":"zzz","period":3.6}]},"s":1,"userEdited":true}},
  sad: {"std_black":{"ax":378,"ay":597,"microMotion":{"amp":3,"angle":-0.6,"box":[0.261,0.79,0.776,1],"enabled":true,"mode":"sway","period":4.2,"regions":[{"amp":3,"angle":-0.6,"box":[0.261,0.79,0.776,1],"enabled":true,"mode":"sway","period":4.2},{"amp":3,"angle":0,"box":[0.661,0,0.849,0.26],"enabled":true,"mode":"zzz","period":4.2}]},"noLegacyRef":true,"proxySize":768,"s":0.6063,"userEdited":true},"std_white":{"ax":379,"ay":597,"microMotion":{"amp":3,"angle":-0.6,"box":[0.263,0.815,0.776,1],"enabled":true,"mode":"sway","period":4.2,"regions":[{"amp":3,"angle":-0.6,"box":[0.263,0.815,0.776,1],"enabled":true,"mode":"sway","period":4.2},{"amp":3,"angle":0,"box":[0.667,0,0.851,0.254],"enabled":true,"mode":"zzz","period":4.2}]},"noLegacyRef":true,"proxySize":768,"s":0.6063,"userEdited":true},"summer_barefoot":{"ax":379,"ay":599,"microMotion":{"amp":3,"angle":-0.6,"box":[0.253,0.793,0.773,1],"enabled":true,"mode":"sway","period":4.2,"regions":[{"amp":3,"angle":-0.6,"box":[0.253,0.793,0.773,1],"enabled":true,"mode":"sway","period":4.2},{"amp":3,"angle":0,"box":[0.65,0,0.846,0.274],"enabled":true,"mode":"zzz","period":4.2}]},"noLegacyRef":true,"proxySize":768,"s":0.6153,"userEdited":true},"summer_black_inner":{"microMotion":{"amp":3,"angle":-0.6,"box":[0.118,0.766,0.894,0.99],"enabled":true,"mode":"sway","period":4.2,"regions":[{"amp":3,"angle":-0.6,"box":[0.118,0.766,0.894,0.99],"enabled":true,"mode":"sway","period":4.2},{"amp":3,"angle":0,"box":[0.721,-0.004,0.997,0.289],"enabled":true,"mode":"zzz","period":4.2}]},"userEdited":true},"summer_black_socks":{"microMotion":{"amp":3,"angle":-0.6,"box":[0.116,0.771,0.894,0.99],"enabled":true,"mode":"sway","period":4.2,"regions":[{"amp":3,"angle":-0.6,"box":[0.116,0.771,0.894,0.99],"enabled":true,"mode":"sway","period":4.2},{"amp":3,"angle":0,"box":[0.712,-0.001,1.006,0.289],"enabled":true,"mode":"zzz","period":4.2}]},"userEdited":true},"summer_white_inner":{"microMotion":{"amp":3,"angle":-0.6,"box":[0.12,0.766,0.894,0.99],"enabled":true,"mode":"sway","period":4.2,"regions":[{"amp":3,"angle":-0.6,"box":[0.12,0.766,0.894,0.99],"enabled":true,"mode":"sway","period":4.2},{"amp":3,"angle":0,"box":[0.721,-0.001,0.997,0.272],"enabled":true,"mode":"zzz","period":4.2}]},"userEdited":true},"summer_white_socks":{"microMotion":{"amp":3,"angle":-0.6,"box":[0.12,0.775,0.894,0.99],"enabled":true,"mode":"sway","period":4.2,"regions":[{"amp":3,"angle":-0.6,"box":[0.12,0.775,0.894,0.99],"enabled":true,"mode":"sway","period":4.2},{"amp":3,"angle":0,"box":[0.708,-0.001,0.997,0.289],"enabled":true,"mode":"zzz","period":4.2}]},"userEdited":true},"vest_black":{"microMotion":{"amp":3,"angle":-0.6,"box":[0.089,0.779,0.894,0.99],"enabled":true,"mode":"sway","period":4.2,"regions":[{"amp":3,"angle":-0.6,"box":[0.089,0.779,0.894,0.99],"enabled":true,"mode":"sway","period":4.2},{"amp":3,"angle":0,"box":[0.712,-0.004,1.01,0.283],"enabled":true,"mode":"zzz","period":4.2}]},"userEdited":true},"vest_white":{"ax":163,"ay":395,"microMotion":{"amp":3,"angle":-0.6,"box":[0.16,0.792,0.894,0.99],"enabled":true,"mode":"sway","period":4.2,"regions":[{"amp":3,"angle":-0.6,"box":[0.16,0.792,0.894,0.99],"enabled":true,"mode":"sway","period":4.2},{"amp":3,"angle":0,"box":[0.742,0.001,1.01,0.281],"enabled":true,"mode":"zzz","period":4.2}]},"s":0.97,"userEdited":true}},
  phone: {"std_black":{"ax":358,"ay":573,"blink":{"eyeFixed":[[256,208,293,243,5],[327,197,384,238,-13.3]],"mode":"auto","userEdited":true},"microMotion":{"amp":4.5,"angle":6.5,"box":[0.165,0.75,0.614,1],"enabled":true,"mode":"sway","period":3.2,"regions":[{"amp":4.5,"angle":6.5,"box":[0.165,0.75,0.614,1],"enabled":true,"mode":"sway","period":3.2}]},"noLegacyRef":true,"proxySize":768,"s":0.6563,"userEdited":true},"std_white":{"ax":357,"ay":573,"blink":{"eyeFixed":[[257,209,293,244,-10.8],[329,197,385,235,-13.3]],"mode":"auto","userEdited":true},"microMotion":{"amp":4.5,"angle":6.5,"box":[0.179,0.757,0.614,1],"enabled":true,"mode":"sway","period":3.2,"regions":[{"amp":4.5,"angle":6.5,"box":[0.179,0.757,0.614,1],"enabled":true,"mode":"sway","period":3.2}]},"noLegacyRef":true,"proxySize":768,"s":0.6563,"userEdited":true},"summer_barefoot":{"ax":373,"ay":572,"blink":{"eyeFixed":[[269,209,306,244,5],[341,196,399,237,-13.3]],"mode":"auto","userEdited":true},"microMotion":{"amp":4.5,"angle":6.5,"box":[0.178,0.763,0.649,1],"enabled":true,"mode":"sway","period":3.2,"regions":[{"amp":4.5,"angle":6.5,"box":[0.178,0.763,0.649,1],"enabled":true,"mode":"sway","period":3.2}]},"noLegacyRef":true,"proxySize":768,"s":0.656,"userEdited":true},"summer_black_inner":{"ax":170,"ay":374,"blink":{"eyeFixed":[[101,149,123,171,-4.1],[146,142,180,165,-13.3]],"mode":"auto","userEdited":true},"s":1.05,"userEdited":true},"summer_black_socks":{"ax":376,"ay":567,"blink":{"eyeFixed":[[267,208,306,243,5],[342,197,397,235,-13.3]],"mode":"auto","userEdited":true},"microMotion":{"amp":4.5,"angle":6.5,"box":[0.184,0.775,0.614,1],"enabled":true,"mode":"sway","period":3.2,"regions":[{"amp":4.5,"angle":6.5,"box":[0.184,0.775,0.614,1],"enabled":true,"mode":"sway","period":3.2}]},"noLegacyRef":true,"proxySize":768,"s":0.6487,"userEdited":true},"summer_white_inner":{"ax":373,"ay":574,"blink":{"eyeFixed":[[269,210,306,245,5],[340,198,397,240,-13.3]],"mode":"auto","userEdited":true},"microMotion":{"amp":4.5,"angle":6.5,"box":[0.187,0.801,0.613,1],"enabled":true,"mode":"sway","period":3.2,"regions":[{"amp":4.5,"angle":6.5,"box":[0.187,0.801,0.613,1],"enabled":true,"mode":"sway","period":3.2}]},"noLegacyRef":true,"proxySize":768,"s":0.656,"userEdited":true},"summer_white_socks":{"ax":378,"ay":568,"blink":{"eyeFixed":[[270,210,307,243,5],[341,197,397,238,-13.3]],"mode":"auto","userEdited":true},"microMotion":{"amp":4.5,"angle":6.5,"box":[0.188,0.76,0.639,1],"enabled":true,"mode":"sway","period":3.2,"regions":[{"amp":4.5,"angle":6.5,"box":[0.188,0.76,0.639,1],"enabled":true,"mode":"sway","period":3.2}]},"noLegacyRef":true,"proxySize":768,"s":0.653,"userEdited":true},"vest_black":{"ax":368,"ay":573,"blink":{"eyeFixed":[[264,208,301,243,-1.7],[334,197,392,243,-13.3]],"mode":"auto","userEdited":true},"microMotion":{"amp":4.5,"angle":6.5,"box":[0.178,0.801,0.603,1],"enabled":true,"mode":"sway","period":3.2,"regions":[{"amp":4.5,"angle":6.5,"box":[0.178,0.801,0.603,1],"enabled":true,"mode":"sway","period":3.2}]},"noLegacyRef":true,"proxySize":768,"s":0.6563,"userEdited":true},"vest_white":{"ax":165,"ay":378,"blink":{"eyeFixed":[[100,149,124,171,-5.2],[145,142,181,168,-13.3]],"mode":"auto","userEdited":true},"microMotion":{"amp":4.5,"angle":6.5,"box":[0.066,0.74,0.696,0.969],"enabled":true,"mode":"sway","period":3.2},"s":1.05,"userEdited":true}},
  bored: {"std_black":{"ax":350,"ay":574,"microMotion":{"amp":4,"angle":7.3,"box":[0.179,0.765,0.61,0.993],"enabled":true,"mode":"sway","period":3.4,"regions":[{"amp":4,"angle":7.3,"box":[0.179,0.765,0.61,0.993],"enabled":true,"mode":"sway","period":3.4}]},"noLegacyRef":true,"proxySize":768,"s":0.6563,"userEdited":true},"std_white":{"ax":350,"ay":573,"microMotion":{"amp":4,"angle":7.3,"box":[0.177,0.801,0.608,0.993],"enabled":true,"mode":"sway","period":3.4,"regions":[{"amp":4,"angle":7.3,"box":[0.177,0.801,0.608,0.993],"enabled":true,"mode":"sway","period":3.4}]},"noLegacyRef":true,"proxySize":768,"s":0.6563,"userEdited":true},"summer_barefoot":{"ax":158,"ay":378,"microMotion":{"amp":4,"angle":7.3,"box":[0.042,0.738,0.686,0.958],"enabled":true,"mode":"sway","period":3.4},"s":1.05,"userEdited":true},"summer_black_inner":{"ax":169,"ay":376,"microMotion":{"amp":4,"angle":7.3,"box":[0.048,0.739,0.65,0.956],"enabled":true,"mode":"sway","period":3.4},"s":1.05,"userEdited":true},"summer_black_socks":{"ax":360,"ay":574,"microMotion":{"amp":4,"angle":7.3,"box":[0.186,0.76,0.608,0.993],"enabled":true,"mode":"sway","period":3.4,"regions":[{"amp":4,"angle":7.3,"box":[0.186,0.76,0.608,0.993],"enabled":true,"mode":"sway","period":3.4}]},"noLegacyRef":true,"proxySize":768,"s":0.6563,"userEdited":true},"summer_white_inner":{"ax":159,"ay":378,"s":1.05,"userEdited":true},"summer_white_socks":{"ax":356,"ay":571,"microMotion":{"amp":4,"angle":7.3,"box":[0.178,0.762,0.607,0.992],"enabled":true,"mode":"sway","period":3.4,"regions":[{"amp":4,"angle":7.3,"box":[0.178,0.762,0.607,0.992],"enabled":true,"mode":"sway","period":3.4}]},"noLegacyRef":true,"proxySize":768,"s":0.6563,"userEdited":true},"vest_black":{"ax":158,"ay":379,"microMotion":{"amp":4,"angle":7.3,"box":[0.044,0.753,0.648,0.956],"enabled":true,"mode":"sway","period":3.4},"s":1.05,"userEdited":true},"vest_white":{"ax":157,"ay":381,"microMotion":{"amp":4,"angle":7.3,"box":[0.052,0.746,0.649,0.957],"enabled":true,"mode":"sway","period":3.4},"s":1.05,"userEdited":true}},
  blank: {"std_black":{"ax":358,"ay":570,"blink":{"eyeFixed":[[371,139,421,174,20],[453,174,512,216,27.4]],"mode":"auto","userEdited":true},"microMotion":{"amp":4,"angle":10,"box":[0.182,0.761,0.619,0.993],"enabled":true,"mode":"sway","period":3.4,"regions":[{"amp":4,"angle":10,"box":[0.182,0.761,0.619,0.993],"enabled":true,"mode":"sway","period":3.4}]},"noLegacyRef":true,"proxySize":768,"s":0.6616,"userEdited":true},"std_white":{"ax":359,"ay":568,"blink":{"eyeFixed":[[370,139,420,174,20],[452,174,511,216,27.4]],"mode":"auto","userEdited":true},"microMotion":{"amp":4,"angle":10,"box":[0.204,0.808,0.614,0.995],"enabled":true,"mode":"sway","period":3.4,"regions":[{"amp":4,"angle":10,"box":[0.204,0.808,0.614,0.995],"enabled":true,"mode":"sway","period":3.4}]},"noLegacyRef":true,"proxySize":768,"s":0.6625,"userEdited":true},"summer_barefoot":{"ax":153,"ay":374,"microMotion":{"amp":4,"angle":10,"box":[0.02,0.727,0.67,0.955],"enabled":true,"mode":"sway","period":3.4},"s":1.06,"userEdited":true},"summer_black_inner":{"ax":159,"ay":371,"blink":{"eyeFixed":[[160,103,191,125,20],[211,126,249,151,27.4]],"mode":"auto"},"microMotion":{"amp":4,"angle":10,"box":[0.049,0.731,0.67,0.957],"enabled":true,"mode":"sway","period":3.4},"s":1.06,"userEdited":true},"summer_black_socks":{"ax":364,"ay":570,"blink":{"eyeFixed":[[369,138,422,173,20],[454,173,515,214,27.4]],"mode":"auto","userEdited":true},"microMotion":{"amp":4,"angle":10,"box":[0.195,0.812,0.616,1],"enabled":true,"mode":"sway","period":3.4,"regions":[{"amp":4,"angle":10,"box":[0.195,0.812,0.616,1],"enabled":true,"mode":"sway","period":3.4}]},"noLegacyRef":true,"proxySize":768,"s":0.6468,"userEdited":true},"summer_white_inner":{"ax":360,"ay":570,"blink":{"eyeFixed":[[370,138,421,173,20],[453,173,512,214,27.4]],"mode":"auto","userEdited":true},"microMotion":{"amp":4,"angle":10,"box":[0.202,0.812,0.614,1],"enabled":true,"mode":"sway","period":3.4,"regions":[{"amp":4,"angle":10,"box":[0.202,0.812,0.614,1],"enabled":true,"mode":"sway","period":3.4}]},"noLegacyRef":true,"proxySize":768,"s":0.6608,"userEdited":true},"summer_white_socks":{"ax":365,"ay":568,"blink":{"eyeFixed":[[370,138,421,173,20],[453,173,512,214,27.4]],"mode":"auto","userEdited":true},"microMotion":{"amp":4,"angle":10,"box":[0.181,0.758,0.619,0.997],"enabled":true,"mode":"sway","period":3.4,"regions":[{"amp":4,"angle":10,"box":[0.181,0.758,0.619,0.997],"enabled":true,"mode":"sway","period":3.4}]},"noLegacyRef":true,"proxySize":768,"s":0.6608,"userEdited":true},"vest_black":{"ax":155,"ay":375,"blink":{"eyeFixed":[[159,106,190,128,20],[209,130,247,155,27.4]],"mode":"auto"},"microMotion":{"amp":4,"angle":10,"box":[0.041,0.743,0.668,0.957],"enabled":true,"mode":"sway","period":3.4},"s":1.06,"userEdited":true},"vest_white":{"ax":150,"ay":378,"blink":{"eyeFixed":[[158,106,190,128,20],[209,130,247,155,27.4]],"mode":"auto"},"microMotion":{"amp":4,"angle":10,"box":[0.051,0.744,0.668,0.957],"enabled":true,"mode":"sway","period":3.4},"s":1.06,"userEdited":true}},
  surprise: {"std_black":{"ax":335,"ay":570,"blink":{"eyeFixed":[[289,158,339,205,-6.2],[378,160,437,210,12.1]],"mode":"auto","userEdited":true},"microMotion":{"amp":4.5,"angle":8.5,"box":[0.131,0.747,0.58,0.995],"enabled":true,"mode":"sway","period":2.8,"regions":[{"amp":4.5,"angle":8.5,"box":[0.131,0.747,0.58,0.995],"enabled":true,"mode":"sway","period":2.8}]},"noLegacyRef":true,"proxySize":768,"s":0.6651,"userEdited":true},"std_white":{"ax":335,"ay":567,"blink":{"eyeFixed":[[291,155,340,205,2.7],[380,157,437,210,6.4]],"mode":"auto","userEdited":true},"microMotion":{"amp":4.5,"angle":8.5,"box":[0.147,0.804,0.575,0.996],"enabled":true,"mode":"sway","period":2.8,"regions":[{"amp":4.5,"angle":8.5,"box":[0.147,0.804,0.575,0.996],"enabled":true,"mode":"sway","period":2.8}]},"noLegacyRef":true,"proxySize":768,"s":0.675,"userEdited":true},"summer_barefoot":{"ax":164,"ay":376,"microMotion":{"amp":4.5,"angle":8.5,"box":[0.004,0.735,0.605,0.957],"enabled":true,"mode":"sway","period":2.8},"s":1.08,"userEdited":true},"summer_black_inner":{"microMotion":{"amp":4.5,"angle":8.5,"box":[0.029,0.733,0.599,0.958],"enabled":true,"mode":"sway","period":2.8},"userEdited":true},"summer_black_socks":{"ax":324,"ay":563,"blink":{"eyeFixed":[[290,154,339,206,-6.2],[378,155,437,208,12.1]],"mode":"auto","userEdited":true},"microMotion":{"amp":4.5,"angle":8.5,"box":[0.113,0.762,0.579,0.998],"enabled":true,"mode":"sway","period":2.8,"regions":[{"amp":4.5,"angle":8.5,"box":[0.113,0.762,0.579,0.998],"enabled":true,"mode":"sway","period":2.8}]},"noLegacyRef":true,"proxySize":768,"s":0.6643,"userEdited":true},"summer_white_inner":{"ax":337,"ay":568,"blink":{"eyeFixed":[[290,162,348,206,-6.2],[378,158,436,208,12.1]],"mode":"auto","userEdited":true},"microMotion":{"amp":4.5,"angle":8.5,"box":[0.141,0.808,0.575,1],"enabled":true,"mode":"sway","period":2.8,"regions":[{"amp":4.5,"angle":8.5,"box":[0.141,0.808,0.575,1],"enabled":true,"mode":"sway","period":2.8}]},"noLegacyRef":true,"proxySize":768,"s":0.6655,"userEdited":true},"summer_white_socks":{"ax":333,"ay":565,"blink":{"eyeFixed":[[291,154,338,206,-6.2],[378,158,436,208,12.1]],"mode":"auto","userEdited":true},"microMotion":{"amp":4.5,"angle":8.5,"box":[0.13,0.757,0.579,1],"enabled":true,"mode":"sway","period":2.8,"regions":[{"amp":4.5,"angle":8.5,"box":[0.13,0.757,0.579,1],"enabled":true,"mode":"sway","period":2.8}]},"noLegacyRef":true,"proxySize":768,"s":0.6717,"userEdited":true},"vest_black":{"ax":165,"ay":374,"microMotion":{"amp":4.5,"angle":8.5,"box":[0.03,0.743,0.598,0.958],"enabled":true,"mode":"sway","period":2.8},"s":1.08,"userEdited":true},"vest_white":{"ax":173,"ay":375,"microMotion":{"amp":4.5,"angle":8.5,"box":[0.038,0.734,0.599,0.959],"enabled":true,"mode":"sway","period":2.8},"s":1.08,"userEdited":true}},
  stretch: {"std_black":{"ax":317,"ay":591,"microMotion":{"amp":4,"angle":8,"box":[0.174,0.785,0.538,1],"enabled":true,"mode":"sway","period":3.2,"regions":[{"amp":4,"angle":8,"box":[0.174,0.785,0.538,1],"enabled":true,"mode":"sway","period":3.2}]},"noLegacyRef":true,"proxySize":768,"s":0.7799,"userEdited":true},"std_white":{"ax":321,"ay":590,"microMotion":{"amp":4,"angle":8,"box":[0.198,0.835,0.535,1],"enabled":true,"mode":"sway","period":3.2,"regions":[{"amp":4,"angle":8,"box":[0.198,0.835,0.535,1],"enabled":true,"mode":"sway","period":3.2}]},"noLegacyRef":true,"proxySize":768,"s":0.7813,"userEdited":true},"summer_barefoot":{"ax":127,"ay":390,"microMotion":{"amp":4,"angle":8,"box":[0.014,0.769,0.553,0.963],"enabled":true,"mode":"sway","period":3.2},"s":1.25,"userEdited":true},"summer_black_inner":{"ax":143,"ay":387,"microMotion":{"amp":4,"angle":8,"box":[0.05,0.777,0.552,0.965],"enabled":true,"mode":"sway","period":3.2},"s":1.25,"userEdited":true},"summer_black_socks":{"ax":336,"ay":589,"microMotion":{"amp":4,"angle":8,"box":[0.156,0.795,0.538,0.998],"enabled":true,"mode":"sway","period":3.2,"regions":[{"amp":4,"angle":8,"box":[0.156,0.795,0.538,0.998],"enabled":true,"mode":"sway","period":3.2}]},"noLegacyRef":true,"proxySize":768,"s":0.7696,"userEdited":true},"summer_white_inner":{"ax":321,"ay":592,"microMotion":{"amp":4,"angle":8,"box":[0.199,0.832,0.535,0.999],"enabled":true,"mode":"sway","period":3.2,"regions":[{"amp":4,"angle":8,"box":[0.199,0.832,0.535,0.999],"enabled":true,"mode":"sway","period":3.2}]},"noLegacyRef":true,"proxySize":768,"s":0.7829,"userEdited":true},"summer_white_socks":{"ax":340,"ay":588,"microMotion":{"amp":4,"angle":8,"box":[0.168,0.794,0.538,0.999],"enabled":true,"mode":"sway","period":3.2,"regions":[{"amp":4,"angle":8,"box":[0.168,0.794,0.538,0.999],"enabled":true,"mode":"sway","period":3.2}]},"noLegacyRef":true,"proxySize":768,"s":0.7713,"userEdited":true},"vest_black":{"ax":130,"ay":391,"microMotion":{"amp":4,"angle":8,"box":[0.046,0.791,0.551,0.965],"enabled":true,"mode":"sway","period":3.2},"s":1.25,"userEdited":true},"vest_white":{"ax":137,"ay":390,"s":1.25,"userEdited":true}},
  yawn: {"std_black":{"ax":338,"ay":565,"microMotion":{"amp":4,"angle":10.8,"box":[0.171,0.811,0.573,1],"enabled":true,"mode":"sway","period":3.4,"regions":[{"amp":4,"angle":10.8,"box":[0.171,0.811,0.573,1],"enabled":true,"mode":"sway","period":3.4}]},"noLegacyRef":true,"proxySize":768,"s":0.6674,"userEdited":true},"std_white":{"ax":388,"ay":558,"microMotion":{"amp":4,"angle":10.8,"box":[0.171,0.811,0.573,1],"enabled":true,"mode":"sway","period":3.4,"regions":[{"amp":4,"angle":10.8,"box":[0.171,0.811,0.573,1],"enabled":true,"mode":"sway","period":3.4}]},"noLegacyRef":true,"proxySize":768,"s":0.6688,"userEdited":true},"summer_barefoot":{"ax":153,"ay":368,"microMotion":{"amp":4,"angle":10.8,"box":[0.05,0.723,0.605,0.966],"enabled":true,"mode":"sway","period":3.4},"s":1.07,"userEdited":true},"summer_black_inner":{"ax":154,"ay":367,"microMotion":{"amp":4,"angle":10.8,"box":[0.031,0.725,0.605,0.964],"enabled":true,"mode":"sway","period":3.4},"s":1.07,"userEdited":true},"summer_black_socks":{"ax":162,"ay":368,"microMotion":{"amp":4,"angle":10.8,"box":[0.029,0.735,0.603,0.964],"enabled":true,"mode":"sway","period":3.4},"s":1.07,"userEdited":true},"summer_white_inner":{"ax":153,"ay":368,"s":1.07,"userEdited":true},"summer_white_socks":{"ax":164,"ay":369,"microMotion":{"amp":4,"angle":10.8,"box":[0.03,0.743,0.602,0.964],"enabled":true,"mode":"sway","period":3.4},"s":1.07,"userEdited":true},"vest_black":{"ax":156,"ay":372,"s":1.07,"userEdited":true},"vest_white":{"ax":165,"ay":373,"microMotion":{"amp":4,"angle":10.8,"box":[0.047,0.739,0.603,0.965],"enabled":true,"mode":"sway","period":3.4},"s":1.07,"userEdited":true}},
  laugh: {"std_black":{"ax":387,"ay":601,"microMotion":{"amp":5,"angle":0,"box":[0.285,0.814,0.778,1],"enabled":true,"mode":"sway","period":2.6,"regions":[{"amp":5,"angle":0,"box":[0.285,0.814,0.778,1],"enabled":true,"mode":"sway","period":2.6}]},"noLegacyRef":true,"proxySize":768,"s":0.6367,"userEdited":true},"std_white":{"ax":397,"ay":599,"microMotion":{"amp":5,"angle":0,"box":[0.285,0.814,0.778,1],"enabled":true,"mode":"sway","period":2.6,"regions":[{"amp":5,"angle":0,"box":[0.285,0.814,0.778,1],"enabled":true,"mode":"sway","period":2.6}]},"noLegacyRef":true,"proxySize":768,"s":0.6367,"userEdited":true},"summer_barefoot":{"ax":391,"ay":603,"microMotion":{"amp":5,"angle":0,"box":[0.284,0.815,0.777,1],"enabled":true,"mode":"sway","period":2.6,"regions":[{"amp":5,"angle":0,"box":[0.284,0.815,0.777,1],"enabled":true,"mode":"sway","period":2.6}]},"noLegacyRef":true,"proxySize":768,"s":0.6353,"userEdited":true},"summer_black_inner":{"microMotion":{"amp":5,"angle":0,"box":[0.16,0.758,0.693,0.955],"enabled":true,"mode":"sway","period":2.6},"userEdited":true},"summer_black_socks":{"ax":391,"ay":606,"microMotion":{"amp":5,"angle":0,"box":[0.284,0.815,0.779,1],"enabled":true,"mode":"sway","period":2.6,"regions":[{"amp":5,"angle":0,"box":[0.284,0.815,0.779,1],"enabled":true,"mode":"sway","period":2.6}]},"noLegacyRef":true,"proxySize":768,"s":0.6347,"userEdited":true},"summer_white_inner":{"ax":391,"ay":598,"microMotion":{"amp":5,"angle":0,"box":[0.284,0.815,0.777,1],"enabled":true,"mode":"sway","period":2.6,"regions":[{"amp":5,"angle":0,"box":[0.284,0.815,0.777,1],"enabled":true,"mode":"sway","period":2.6}]},"noLegacyRef":true,"proxySize":768,"s":0.6353,"userEdited":true},"summer_white_socks":{"ax":391,"ay":606,"microMotion":{"amp":5,"angle":0,"box":[0.285,0.815,0.777,1],"enabled":true,"mode":"sway","period":2.6,"regions":[{"amp":5,"angle":0,"box":[0.285,0.815,0.777,1],"enabled":true,"mode":"sway","period":2.6}]},"noLegacyRef":true,"proxySize":768,"s":0.6353,"userEdited":true},"vest_white":{"microMotion":{"amp":5,"angle":0,"box":[0.16,0.755,0.67,0.955],"enabled":true,"mode":"sway","period":2.6},"userEdited":true}},
  laugh2: {"std_black":{"ax":389,"ay":581,"microMotion":{"amp":5,"angle":0,"box":[0.293,0.79,0.733,1],"enabled":true,"mode":"sway","period":2.6,"regions":[{"amp":5,"angle":0,"box":[0.293,0.79,0.733,1],"enabled":true,"mode":"sway","period":2.6}]},"noLegacyRef":true,"proxySize":768,"s":0.6688,"userEdited":true},"std_white":{"ax":389,"ay":581,"microMotion":{"amp":5,"angle":0,"box":[0.293,0.79,0.733,1],"enabled":true,"mode":"sway","period":2.6,"regions":[{"amp":5,"angle":0,"box":[0.293,0.79,0.733,1],"enabled":true,"mode":"sway","period":2.6}]},"noLegacyRef":true,"proxySize":768,"s":0.6688,"userEdited":true},"summer_barefoot":{"ax":180,"ay":379,"microMotion":{"amp":5,"angle":0,"box":[0.137,0.75,0.622,0.99],"enabled":true,"mode":"sway","period":2.6},"s":1.07,"userEdited":true},"summer_black_inner":{"microMotion":{"amp":5,"angle":0,"box":[0.118,0.751,0.637,0.99],"enabled":true,"mode":"sway","period":2.6},"userEdited":true},"summer_black_socks":{"ax":385,"ay":589,"microMotion":{"amp":5,"angle":0,"box":[0.294,0.78,0.734,1],"enabled":true,"mode":"sway","period":2.6,"regions":[{"amp":5,"angle":0,"box":[0.294,0.78,0.734,1],"enabled":true,"mode":"sway","period":2.6}]},"noLegacyRef":true,"proxySize":768,"s":0.6688,"userEdited":true},"summer_white_inner":{"ax":389,"ay":579,"microMotion":{"amp":5,"angle":0,"box":[0.293,0.794,0.734,1],"enabled":true,"mode":"sway","period":2.6,"regions":[{"amp":5,"angle":0,"box":[0.293,0.794,0.734,1],"enabled":true,"mode":"sway","period":2.6}]},"noLegacyRef":true,"proxySize":768,"s":0.6685,"userEdited":true},"summer_white_socks":{"ax":385,"ay":589,"microMotion":{"amp":5,"angle":0,"box":[0.263,0.794,0.754,1],"enabled":true,"mode":"sway","period":2.6,"regions":[{"amp":5,"angle":0,"box":[0.263,0.794,0.754,1],"enabled":true,"mode":"sway","period":2.6}]},"noLegacyRef":true,"proxySize":768,"s":0.6629,"userEdited":true},"vest_white":{"microMotion":{"amp":5,"angle":0,"box":[0.136,0.754,0.643,0.99],"enabled":true,"mode":"sway","period":2.6},"userEdited":true}},
  huglegs: {"std_black":{"ax":422,"ay":656,"blink":{"dur":[0.12,0.3],"eyeFixed":[[268,261,320,286,5],[364,251,432,278,-12.1]],"gap":[2,6],"mode":"auto","userEdited":true},"microMotion":{"amp":3,"angle":19.9,"box":[0.092,0.78,0.465,1.025],"enabled":true,"mode":"nod","period":3.6,"regions":[{"amp":3,"angle":19.9,"box":[0.092,0.78,0.465,1.025],"enabled":true,"mode":"nod","period":3.6}]},"noLegacyRef":true,"proxySize":768,"s":0.57,"userEdited":true},"std_white":{"ax":438,"ay":657,"blink":{"dur":[0.12,0.3],"eyeFixed":[[269,260,320,290,-3.5],[364,250,432,279,-16.6]],"gap":[2,6],"mode":"auto","preview":true,"source":"default","userEdited":true},"microMotion":{"amp":6,"angle":23.6,"box":[0.047,0.767,0.519,1.05],"enabled":true,"mode":"nod","period":3.6,"regions":[{"amp":6,"angle":23.6,"box":[0.047,0.767,0.519,1.05],"enabled":true,"mode":"nod","period":3.6}]},"noLegacyRef":true,"proxySize":768,"s":0.56,"userEdited":true},"summer_barefoot":{"ax":242,"ay":441,"blink":{"dur":[0.12,0.3],"eyeFixed":[[141,194,173,211,5],[203,188,246,205,-12.6]],"gap":[2,6],"mode":"auto","userEdited":true},"microMotion":{"amp":6,"angle":12.1,"box":[0.011,0.804,0.476,0.987],"enabled":true,"mode":"nod","period":3.6,"regions":[{"amp":6,"angle":12.1,"box":[0.011,0.804,0.476,0.987],"enabled":true,"mode":"nod","period":3.6}]},"s":0.88,"userEdited":true},"summer_black_inner":{"ax":434,"ay":651,"blink":{"dur":[0.12,0.3],"eyeFixed":[[271,261,322,286,5],[370,253,438,281,-15.7]],"gap":[2,6],"mode":"auto","preview":true,"source":"default","userEdited":true},"microMotion":{"amp":6,"angle":12.1,"box":[0.04,0.821,0.514,1.054],"enabled":true,"mode":"nod","period":3.6,"regions":[{"amp":6,"angle":12.1,"box":[0.04,0.821,0.514,1.054],"enabled":true,"mode":"nod","period":3.6}]},"noLegacyRef":true,"proxySize":768,"s":0.57,"userEdited":true},"summer_black_socks":{"ax":242,"ay":440,"blink":{"dur":[0.12,0.3],"eyeFixed":[[142,195,175,211,5],[203,188,243,206,-15.4]],"gap":[2,6],"mode":"auto","userEdited":true},"microMotion":{"amp":3,"angle":12.1,"box":[0.048,0.809,0.475,0.99],"enabled":true,"mode":"nod","period":3.6},"s":0.88,"userEdited":true},"summer_white_inner":{"ax":430,"ay":654,"blink":{"dur":[0.12,0.3],"eyeFixed":[[275,262,326,286,5],[368,252,430,279,-12.3]],"gap":[2,6],"mode":"auto","userEdited":true},"microMotion":{"amp":3,"angle":12.1,"box":[0.111,0.82,0.481,1],"enabled":true,"mode":"nod","period":3.6,"regions":[{"amp":3,"angle":12.1,"box":[0.111,0.82,0.481,1],"enabled":true,"mode":"nod","period":3.6}]},"noLegacyRef":true,"proxySize":768,"s":0.56,"userEdited":true},"summer_white_socks":{"ax":428,"ay":653,"blink":{"dur":[0.12,0.3],"eyeFixed":[[273,261,326,286,5],[372,251,437,278,-14.5]],"gap":[2,6],"mode":"auto","preview":true,"source":"default","userEdited":true},"microMotion":{"amp":6,"angle":12.1,"box":[0.071,0.823,0.477,1.029],"enabled":true,"mode":"nod","period":3.6,"regions":[{"amp":6,"angle":12.1,"box":[0.071,0.823,0.477,1.029],"enabled":true,"mode":"nod","period":3.6}]},"noLegacyRef":true,"proxySize":768,"s":0.55,"userEdited":true},"vest_black":{"ax":240,"ay":440,"blink":{"dur":[0.12,0.3],"eyeFixed":[[140,196,173,211,5],[202,191,242,206,-11.2]],"gap":[2,6],"mode":"auto","userEdited":true},"microMotion":{"amp":3,"angle":12.1,"box":[0.046,0.806,0.476,0.99],"enabled":true,"mode":"nod","period":3.6},"s":0.88,"userEdited":true},"vest_white":{"ax":236,"ay":440,"blink":{"dur":[0.12,0.3],"eyeFixed":[[140,196,171,209,5],[203,188,241,205,-14.6]],"gap":[2,6],"mode":"auto","userEdited":true},"microMotion":{"amp":3,"angle":12.1,"box":[0.038,0.8,0.476,0.99],"enabled":true,"mode":"nod","period":3.6},"s":0.88,"userEdited":true}},
  sniff: {"std_black":{"ax":204,"ay":385,"s":1.07,"userEdited":true},"summer_barefoot":{"ax":202,"ay":385,"microMotion":{"amp":3.5,"angle":-63.1,"box":[0.543,0.825,0.737,0.991],"enabled":true,"mode":"nod","period":3.4,"regions":[{"amp":3.5,"angle":-63.1,"box":[0.543,0.825,0.737,0.991],"enabled":true,"mode":"nod","period":3.4}]},"s":1.07,"userEdited":true},"summer_black_inner":{"ax":369,"ay":555,"blink":{"dur":[0.12,0.3],"eyeFixed":[[348,171,394,200,14],[422,184,452,213,23.6]],"gap":[2,6],"mode":"auto","userEdited":true},"microMotion":{"amp":3.5,"angle":-63.1,"box":[0.538,0.819,0.708,1],"enabled":true,"mode":"nod","period":3.4,"regions":[{"amp":3.5,"angle":-63.1,"box":[0.538,0.819,0.708,1],"enabled":true,"mode":"nod","period":3.4}]},"noLegacyRef":true,"proxySize":768,"s":0.6688,"userEdited":true},"summer_black_socks":{"ax":247,"ay":386,"s":1.07,"userEdited":true},"summer_white_inner":{"ax":405,"ay":551,"blink":{"dur":[0.12,0.3],"eyeFixed":[[347,171,394,200,14],[422,184,453,213,23.6]],"gap":[2,6],"mode":"auto","userEdited":true},"microMotion":{"amp":6,"angle":-63.1,"box":[0.519,0.822,0.726,1.003],"enabled":true,"mode":"sway","period":3.4,"regions":[{"amp":6,"angle":-63.1,"box":[0.519,0.822,0.726,1.003],"enabled":true,"mode":"sway","period":3.4}]},"noLegacyRef":true,"proxySize":768,"s":0.6673,"userEdited":true},"summer_white_socks":{"ax":224,"ay":386,"blink":{"dur":[0.12,0.3],"eyeFixed":[[189,147,219,162,14],[237,155,256,171,13.8]],"gap":[2,6],"mode":"auto","userEdited":true},"s":1.07,"userEdited":true},"vest_white":{"ax":259,"ay":412,"blink":{"dur":[0.12,0.3],"eyeFixed":[[190,146,219,165,14],[238,155,256,173,23.6]],"gap":[2,6],"mode":"auto","userEdited":true},"s":1.07,"userEdited":true}},
  sitgrieve: {"summer_barefoot":{"blink":{"dur":[0.12,0.3],"eyeFixed":[[220,162,251,177,14.2],[271,167,287,181,3.4]],"gap":[2,6],"mode":"auto","userEdited":true},"microMotion":{"amp":3.5,"angle":0,"box":[0.12,0.808,0.88,0.99],"enabled":true,"mode":"nod","period":3.6,"regions":[{"amp":3.5,"angle":0,"box":[0.12,0.808,0.88,0.99],"enabled":true,"mode":"nod","period":3.6}]},"userEdited":true},"summer_black_inner":{"ax":382,"ay":568,"blink":{"dur":[0.12,0.3],"eyeFixed":[[395,195,446,222,8],[476,203,501,229,3.4]],"gap":[2,6],"mode":"auto","userEdited":true},"microMotion":{"amp":3.5,"angle":0,"box":[0.167,0.8,0.833,0.999],"enabled":true,"mode":"nod","period":3.6,"regions":[{"amp":3.5,"angle":0,"box":[0.167,0.8,0.833,0.999],"enabled":true,"mode":"nod","period":3.6}]},"noLegacyRef":true,"proxySize":768,"s":0.6625,"userEdited":true},"summer_black_socks":{"ax":213,"ay":403,"s":1.06,"userEdited":true},"summer_white_socks":{"blink":{"dur":[0.12,0.3],"eyeFixed":[[220,162,252,177,8],[271,167,287,181,3.4]],"gap":[2,6],"mode":"auto","userEdited":true},"userEdited":true},"vest_black":{"ax":214,"ay":401,"blink":{"dur":[0.12,0.3],"eyeFixed":[[220,162,252,179,8],[271,167,288,182,3.4]],"gap":[2,6],"mode":"auto","userEdited":true},"microMotion":{"amp":3.5,"angle":0,"box":[0.12,0.789,0.88,0.99],"enabled":true,"mode":"nod","period":3.6},"s":1.06,"userEdited":true}},
  scratch: {"std_black":{"microMotion":{"amp":3.5,"angle":-0.8,"box":[0.12,0.797,0.88,0.99],"enabled":true,"mode":"nod","period":3.6,"regions":[{"amp":3.5,"angle":-0.8,"box":[0.12,0.797,0.88,0.99],"enabled":true,"mode":"nod","period":3.6},{"amp":3.5,"angle":0,"box":[0.378,0.111,0.477,0.19],"enabled":true,"mode":"scratch","period":3.6}]},"userEdited":true},"std_white":{"microMotion":{"amp":3.5,"angle":-0.8,"box":[0.12,0.797,0.88,0.99],"enabled":true,"mode":"nod","period":3.6,"regions":[{"amp":3.5,"angle":-0.8,"box":[0.12,0.797,0.88,0.99],"enabled":true,"mode":"nod","period":3.6},{"amp":3.5,"angle":0,"box":[0.381,0.103,0.49,0.198],"enabled":true,"mode":"scratch","period":3.6}]},"userEdited":true},"summer_barefoot":{"blink":{"dur":[0.12,0.3],"eyeFixed":[[220,163,252,178,11.9],[270,169,289,181,-0.3]],"gap":[2,6],"mode":"auto","userEdited":true},"microMotion":{"amp":3.5,"angle":-0.8,"box":[0.12,0.797,0.88,0.99],"enabled":true,"mode":"nod","period":3.6,"regions":[{"amp":3.5,"angle":-0.8,"box":[0.12,0.797,0.88,0.99],"enabled":true,"mode":"nod","period":3.6},{"amp":3.5,"angle":0,"box":[0.378,0.101,0.496,0.205],"enabled":true,"mode":"scratch","period":3.6}]},"userEdited":true},"summer_black_inner":{"ax":380,"ay":570,"blink":{"dur":[0.12,0.3],"eyeFixed":[[396,197,446,221,11.9],[478,206,504,229,-0.3]],"gap":[2,6],"mode":"auto","userEdited":true},"microMotion":{"amp":3.5,"angle":-0.8,"box":[0.169,0.772,0.833,0.999],"enabled":true,"mode":"nod","period":3.6,"regions":[{"amp":3.5,"angle":-0.8,"box":[0.169,0.772,0.833,0.999],"enabled":true,"mode":"nod","period":3.6},{"amp":3.5,"angle":0,"box":[0.391,0.011,0.509,0.137],"enabled":true,"mode":"scratch","period":3.6}]},"noLegacyRef":true,"proxySize":768,"s":0.6625,"userEdited":true},"summer_black_socks":{"ax":206,"ay":399,"microMotion":{"amp":3.5,"angle":-0.8,"box":[0.12,0.797,0.88,0.99],"enabled":true,"mode":"nod","period":3.6,"regions":[{"amp":3.5,"angle":-0.8,"box":[0.12,0.797,0.88,0.99],"enabled":true,"mode":"nod","period":3.6},{"amp":3.5,"angle":0,"box":[0.378,0.098,0.486,0.198],"enabled":true,"mode":"scratch","period":3.6}]},"s":1.06,"userEdited":true},"summer_white_inner":{"ax":380,"ay":570,"blink":{"dur":[0.12,0.3],"eyeFixed":[[396,197,447,221,11.9],[479,206,507,229,-0.3]],"gap":[2,6],"mode":"auto","userEdited":true},"microMotion":{"amp":3.5,"angle":-0.8,"box":[0.163,0.788,0.839,0.999],"enabled":true,"mode":"nod","period":3.6,"regions":[{"amp":3.5,"angle":-0.8,"box":[0.163,0.788,0.839,0.999],"enabled":true,"mode":"nod","period":3.6},{"amp":3.5,"angle":0,"box":[0.388,0.016,0.503,0.149],"enabled":true,"mode":"scratch","period":3.6}]},"noLegacyRef":true,"proxySize":768,"s":0.6611,"userEdited":true},"summer_white_socks":{"microMotion":{"amp":3.5,"angle":-0.8,"box":[0.12,0.783,0.88,0.99],"enabled":true,"mode":"nod","period":3.6,"regions":[{"amp":3.5,"angle":-0.8,"box":[0.12,0.783,0.88,0.99],"enabled":true,"mode":"nod","period":3.6},{"amp":3.5,"angle":0,"box":[0.376,0.094,0.502,0.203],"enabled":true,"mode":"scratch","period":3.6}]},"userEdited":true},"vest_black":{"blink":{"dur":[0.12,0.3],"eyeFixed":[[220,163,252,178,11.9],[270,168,289,183,-0.3]],"gap":[2,6],"mode":"auto","userEdited":true},"microMotion":{"amp":3.5,"angle":-0.8,"box":[0.12,0.784,0.88,0.99],"enabled":true,"mode":"nod","period":3.6,"regions":[{"amp":3.5,"angle":-0.8,"box":[0.12,0.784,0.88,0.99],"enabled":true,"mode":"nod","period":3.6},{"amp":3.5,"angle":0,"box":[0.383,0.094,0.494,0.2],"enabled":true,"mode":"scratch","period":3.6}]},"userEdited":true},"vest_white":{"microMotion":{"amp":3.5,"angle":-0.8,"box":[0.12,0.782,0.88,0.99],"enabled":true,"mode":"nod","period":3.6,"regions":[{"amp":3.5,"angle":-0.8,"box":[0.12,0.782,0.88,0.99],"enabled":true,"mode":"nod","period":3.6},{"amp":3.5,"angle":0,"box":[0.372,0.101,0.494,0.207],"enabled":true,"mode":"scratch","period":3.6}]},"userEdited":true}},
  footup: {"std_black":{"ax":208,"ay":368,"rot":12,"s":1.16,"userEdited":true},"std_white":{"ax":203,"ay":368,"rot":12,"s":1.16,"userEdited":true},"summer_barefoot":{"ax":204,"ay":370,"rot":12,"s":1.16,"userEdited":true},"summer_black_inner":{"ax":204,"ay":370,"rot":12,"s":1.16,"userEdited":true},"summer_black_socks":{"ax":205,"ay":370,"blink":{"dur":[0.12,0.3],"eyeFixed":[[138,113,168,130,-0.4],[187,121,208,139,19.7]],"gap":[2,6],"mode":"auto","userEdited":true},"rot":12,"s":1.16,"userEdited":true},"summer_white_inner":{"ax":201,"ay":366,"blink":{"dur":[0.12,0.3],"eyeFixed":[[137,114,167,129,4.3],[186,122,207,137,21.8]],"gap":[2,6],"mode":"auto","userEdited":true},"rot":12,"s":1.16,"userEdited":true},"summer_white_socks":{"ax":208,"ay":369,"rot":12,"s":1.16,"userEdited":true},"vest_black":{"ax":204,"ay":367,"rot":12,"s":1.16,"userEdited":true},"vest_white":{"ax":204,"ay":369,"rot":12,"s":1.16,"userEdited":true}},
  liechin: {"std_black":{"ax":327,"ay":341,"blink":{"eyeFixed":[[494,117,526,144,28],[546,144,571,168,23]],"mode":"auto"},"microMotion":{"amp":6,"angle":-0.6,"box":[0.105,0.526,0.309,0.692],"enabled":true,"mode":"sway","period":3,"regions":[{"amp":6,"angle":-0.6,"box":[0.105,0.526,0.309,0.692],"enabled":true,"mode":"sway","period":3}]},"s":0.99,"userEdited":true},"std_white":{"ax":326,"ay":341,"blink":{"eyeFixed":[[494,118,526,145,27],[546,144,572,168,22]],"mode":"auto"},"s":0.99,"userEdited":true},"summer_barefoot":{"ax":303,"ay":349,"blink":{"dur":[0.12,0.3],"eyeFixed":[[495,124,527,151,28],[547,151,572,175,23]],"gap":[2,6],"mode":"auto","userEdited":true},"microMotion":{"amp":6,"angle":-0.6,"box":[0.105,0.526,0.309,0.712],"enabled":true,"mode":"sway","period":3},"s":0.99,"userEdited":true},"summer_black_inner":{"ax":363,"ay":536,"blink":{"dur":[0.12,0.3],"eyeFixed":[[602,283,643,313,28],[669,313,700,340,23]],"gap":[2,6],"mode":"auto","userEdited":true},"microMotion":{"amp":6,"angle":-0.6,"box":[0.087,0.496,0.304,0.603],"enabled":true,"mode":"sway","period":3,"regions":[{"amp":6,"angle":-0.6,"box":[0.087,0.496,0.304,0.603],"enabled":true,"mode":"sway","period":3}]},"noLegacyRef":true,"proxySize":768,"s":0.7899,"userEdited":true},"summer_black_socks":{"ax":301,"ay":348,"microMotion":{"amp":6,"angle":-0.6,"box":[0.105,0.534,0.309,0.709],"enabled":true,"mode":"sway","period":3},"s":0.99,"userEdited":true},"summer_white_inner":{"ax":359,"ay":552,"blink":{"dur":[0.12,0.3],"eyeFixed":[[601,273,643,305,28],[667,305,698,337,23]],"gap":[2,6],"mode":"auto","userEdited":true},"microMotion":{"amp":6,"angle":-0.6,"box":[0.087,0.495,0.301,0.615],"enabled":true,"mode":"sway","period":3,"regions":[{"amp":6,"angle":-0.6,"box":[0.087,0.495,0.301,0.615],"enabled":true,"mode":"sway","period":3}]},"noLegacyRef":true,"proxySize":768,"rot":0,"s":0.7899,"userEdited":true},"summer_white_socks":{"ax":361,"ay":537,"blink":{"dur":[0.12,0.3],"eyeFixed":[[602,283,643,313,28],[669,313,700,340,23]],"gap":[2,6],"mode":"auto","userEdited":true},"microMotion":{"amp":6,"angle":-0.6,"box":[0.087,0.496,0.304,0.603],"enabled":true,"mode":"sway","period":3,"regions":[{"amp":6,"angle":-0.6,"box":[0.087,0.496,0.304,0.603],"enabled":true,"mode":"sway","period":3}]},"noLegacyRef":true,"proxySize":768,"s":0.7899,"userEdited":true},"vest_black":{"microMotion":{"amp":6,"angle":-0.6,"box":[0.105,0.526,0.309,0.709],"enabled":true,"mode":"sway","period":3},"userEdited":true},"vest_white":{"ax":303,"ay":350,"microMotion":{"amp":6,"angle":-0.6,"box":[0.105,0.526,0.309,0.704],"enabled":true,"mode":"sway","period":3},"s":0.99,"userEdited":true}},
  liehead: {"std_black":{"ax":327,"ay":346,"blink":{"dur":[0.12,0.3],"eyeFixed":[[502,174,534,203,25],[549,203,573,224,25]],"gap":[2,6],"mode":"auto","userEdited":true},"rot":-1,"s":0.99,"userEdited":true},"std_white":{"ax":330,"ay":343,"blink":{"dur":[0.12,0.3],"eyeFixed":[[502,174,534,203,25],[549,201,573,224,25]],"gap":[2,6],"mode":"auto","userEdited":true},"s":0.99,"userEdited":true},"summer_barefoot":{"ax":303,"ay":345,"blink":{"dur":[0.12,0.3],"eyeFixed":[[502,174,534,203,25],[549,202,574,225,25]],"gap":[2,6],"mode":"auto","userEdited":true},"microMotion":{"amp":4,"angle":0,"box":[0.109,0.577,0.278,0.728],"enabled":true,"mode":"sway","period":3,"regions":[{"amp":4,"angle":0,"box":[0.109,0.577,0.278,0.728],"enabled":true,"mode":"sway","period":3}]},"s":0.99,"userEdited":true},"summer_black_inner":{"ax":363,"ay":500,"blink":{"dur":[0.12,0.3],"eyeFixed":[[612,303,652,337,25],[671,337,701,361,25]],"gap":[2,6],"mode":"auto","userEdited":true},"microMotion":{"amp":4,"angle":0,"box":[0.092,0.48,0.268,0.571],"enabled":true,"mode":"sway","period":3,"regions":[{"amp":4,"angle":0,"box":[0.092,0.48,0.268,0.571],"enabled":true,"mode":"sway","period":3}]},"noLegacyRef":true,"proxySize":768,"s":0.7899,"userEdited":true},"summer_black_socks":{"ax":305,"ay":343,"blink":{"dur":[0.12,0.3],"eyeFixed":[[505,174,531,203,25],[549,205,572,227,25]],"gap":[2,6],"mode":"auto","userEdited":true},"s":0.99,"userEdited":true},"summer_white_inner":{"ax":364,"ay":506,"blink":{"dur":[0.12,0.3],"eyeFixed":[[612,298,652,333,25],[671,331,702,363,25]],"gap":[2,6],"mode":"auto","userEdited":true},"microMotion":{"amp":4,"angle":0,"box":[0.092,0.479,0.279,0.578],"enabled":true,"mode":"sway","period":3,"regions":[{"amp":4,"angle":0,"box":[0.092,0.479,0.279,0.578],"enabled":true,"mode":"sway","period":3}]},"noLegacyRef":true,"proxySize":768,"s":0.7899,"userEdited":true},"summer_white_socks":{"ax":364,"ay":508,"blink":{"dur":[0.12,0.3],"eyeFixed":[[615,298,652,334,25],[671,333,701,361,25]],"gap":[2,6],"mode":"auto","userEdited":true},"microMotion":{"amp":4,"angle":0,"box":[0.092,0.478,0.268,0.576],"enabled":true,"mode":"sway","period":3,"regions":[{"amp":4,"angle":0,"box":[0.092,0.478,0.268,0.576],"enabled":true,"mode":"sway","period":3}]},"noLegacyRef":true,"proxySize":768,"s":0.7899,"userEdited":true},"vest_black":{"ax":302,"ay":346,"blink":{"dur":[0.12,0.3],"eyeFixed":[[502,174,534,203,25],[549,203,573,224,25]],"gap":[2,6],"mode":"auto","userEdited":true},"s":0.99,"userEdited":true},"vest_white":{"ax":306,"ay":344,"blink":{"dur":[0.12,0.3],"eyeFixed":[[502,172,534,203,26],[549,203,573,224,26]],"gap":[2,6],"mode":"auto","userEdited":true},"s":0.99,"userEdited":true}},
  lieknee: {"std_black":{"ax":329,"ay":368,"blink":{"eyeFixed":[[469,78,493,105,23],[517,100,550,128,23]],"mode":"auto"},"microMotion":{"amp":6,"angle":20,"box":[0.63,0.476,0.707,0.758],"enabled":true,"mode":"sway","period":3},"s":0.98,"userEdited":true},"std_white":{"ax":337,"ay":370,"blink":{"dur":[0.12,0.3],"eyeFixed":[[470,76,494,106,24],[518,99,550,129,24]],"gap":[2,6],"mode":"auto","userEdited":true},"s":0.98,"userEdited":true},"summer_barefoot":{"ax":302,"ay":378,"microMotion":{"enabled":false},"s":0.98,"userEdited":true},"summer_black_inner":{"microMotion":{"amp":6,"angle":0,"box":[0.007,0.573,0.227,1],"enabled":true,"mode":"sway","period":3},"userEdited":true},"summer_white_inner":{"ax":376,"ay":604,"blink":{"eyeFixed":[[574,235,605,271,23],[634,265,675,301,23]],"mode":"auto","userEdited":true},"microMotion":{"amp":6,"angle":0,"box":[-0.039,0.546,0.216,0.821],"enabled":true,"mode":"sway","period":3,"regions":[{"amp":6,"angle":0,"box":[-0.039,0.546,0.216,0.821],"enabled":true,"mode":"sway","period":3}]},"noLegacyRef":true,"proxySize":768,"s":0.7819,"userEdited":true},"summer_white_socks":{"blink":{"dur":[0.12,0.3],"eyeFixed":[[471,74,495,102,23],[520,97,553,125,23]],"gap":[2,6],"mode":"auto","userEdited":true},"microMotion":{"enabled":false},"userEdited":true},"vest_white":{"blink":{"dur":[0.12,0.3],"eyeFixed":[[471,76,495,106,23],[519,98,552,129,23]],"gap":[2,6],"mode":"auto","userEdited":true},"userEdited":true}},
  typing: {"std_black":{"ax":368,"ay":573,"blink":{"eyeFixed":[[263,227,309,257,-0.1],[347,221,406,254,-8.5]],"mode":"auto","userEdited":true},"microMotion":{"amp":4.5,"angle":5.2,"box":[0.21,0.765,0.622,1],"enabled":true,"mode":"sway","period":2.4,"regions":[{"amp":4.5,"angle":5.2,"box":[0.21,0.765,0.622,1],"enabled":true,"mode":"sway","period":2.4},{"alwaysOn":false,"amp":4.5,"angle":0,"box":[0.194,0.326,0.681,0.611],"enabled":true,"mode":"typingBubbles","period":2.4}]},"noLegacyRef":true,"proxySize":768,"s":0.6682,"userEdited":true},"std_white":{"ax":164,"ay":374,"microMotion":{"amp":4.5,"angle":5.2,"box":[0.065,0.742,0.712,0.969],"enabled":true,"mode":"sway","period":2.4,"regions":[{"amp":4.5,"angle":5.2,"box":[0.065,0.742,0.712,0.969],"enabled":true,"mode":"sway","period":2.4},{"alwaysOn":false,"amp":4.5,"angle":0,"box":[0.058,0.336,0.741,0.609],"enabled":true,"mode":"typingBubbles","period":2.4}]},"s":1.07,"userEdited":true},"summer_barefoot":{"blink":{"eyeFixed":[[99,159,128,180,7.2],[153,156,187,177,-8.5]],"mode":"auto"},"microMotion":{"amp":4.5,"angle":5.2,"box":[0.083,0.741,0.716,0.969],"enabled":true,"mode":"sway","period":2.4,"regions":[{"amp":4.5,"angle":5.2,"box":[0.083,0.741,0.716,0.969],"enabled":true,"mode":"sway","period":2.4},{"alwaysOn":false,"amp":4.5,"angle":0,"box":[0.084,0.354,0.761,0.607],"enabled":true,"mode":"typingBubbles","period":2.4}]},"userEdited":true},"summer_black_inner":{"ax":395,"ay":562,"blink":{"eyeFixed":[[268,227,315,261,7.2],[355,222,409,256,-8.5]],"mode":"auto","userEdited":true},"microMotion":{"amp":4.5,"angle":5.2,"box":[0.204,0.759,0.642,1],"enabled":true,"mode":"sway","period":2.4,"regions":[{"amp":4.5,"angle":5.2,"box":[0.204,0.759,0.642,1],"enabled":true,"mode":"sway","period":2.4},{"alwaysOn":false,"amp":4.5,"angle":0,"box":[0.205,0.329,0.689,0.615],"enabled":true,"mode":"typingBubbles","period":2.4}]},"noLegacyRef":true,"proxySize":768,"s":0.6679,"userEdited":true},"summer_black_socks":{"blink":{"eyeFixed":[[99,159,128,180,7.2],[153,154,187,177,-8.5]],"mode":"auto","userEdited":true},"microMotion":{"amp":4.5,"angle":5.2,"box":[0.042,0.74,0.728,0.969],"enabled":true,"mode":"sway","period":2.4,"regions":[{"amp":4.5,"angle":5.2,"box":[0.042,0.74,0.728,0.969],"enabled":true,"mode":"sway","period":2.4},{"alwaysOn":false,"amp":4.5,"angle":0,"box":[0.084,0.336,0.754,0.603],"enabled":true,"mode":"typingBubbles","period":2.4}]},"userEdited":true},"summer_white_inner":{"ax":376,"ay":573,"blink":{"eyeFixed":[[269,227,316,261,7.2],[356,222,410,256,-8.5]],"mode":"auto","userEdited":true},"microMotion":{"amp":4.5,"angle":5.2,"box":[0.218,0.811,0.622,1],"enabled":true,"mode":"sway","period":2.4,"regions":[{"amp":4.5,"angle":5.2,"box":[0.218,0.811,0.622,1],"enabled":true,"mode":"sway","period":2.4},{"alwaysOn":false,"amp":4.5,"angle":0,"box":[0.191,0.327,0.686,0.619],"enabled":true,"mode":"typingBubbles","period":2.4}]},"noLegacyRef":true,"proxySize":768,"s":0.6685,"userEdited":true},"summer_white_socks":{"ax":168,"ay":373,"blink":{"eyeFixed":[[99,159,127,178,7.2],[153,156,187,176,-8.5]],"mode":"auto","userEdited":true},"microMotion":{"amp":4.5,"angle":5.2,"box":[0.086,0.731,0.7,0.969],"enabled":true,"mode":"sway","period":2.4,"regions":[{"amp":4.5,"angle":5.2,"box":[0.086,0.731,0.7,0.969],"enabled":true,"mode":"sway","period":2.4},{"alwaysOn":false,"amp":4.5,"angle":0,"box":[0.082,0.342,0.761,0.605],"enabled":true,"mode":"typingBubbles","period":2.4}]},"s":1.07,"userEdited":true},"vest_black":{"ax":394,"ay":568,"blink":{"eyeFixed":[[270,227,317,261,7.2],[357,222,411,256,-8.5]],"mode":"auto","userEdited":true},"microMotion":{"amp":4.5,"angle":5.2,"box":[0.209,0.764,0.661,1],"enabled":true,"mode":"sway","period":2.4,"regions":[{"amp":4.5,"angle":5.2,"box":[0.209,0.764,0.661,1],"enabled":true,"mode":"sway","period":2.4},{"alwaysOn":false,"amp":4.5,"angle":0,"box":[0.194,0.336,0.696,0.618],"enabled":true,"mode":"typingBubbles","period":2.4}]},"noLegacyRef":true,"proxySize":768,"s":0.6682,"userEdited":true},"vest_white":{"blink":{"eyeFixed":[[98,161,130,182,7.2],[155,158,189,179,-8.5]],"mode":"auto","userEdited":true},"microMotion":{"amp":4.5,"angle":5.2,"box":[0.093,0.741,0.727,0.966],"enabled":true,"mode":"sway","period":2.4,"regions":[{"amp":4.5,"angle":5.2,"box":[0.093,0.741,0.727,0.966],"enabled":true,"mode":"sway","period":2.4},{"alwaysOn":false,"amp":4.5,"angle":0,"box":[0.067,0.337,0.769,0.607],"enabled":true,"mode":"typingBubbles","period":2.4}]},"userEdited":true}},
  shy: {"std_black":{"ax":412,"ay":597,"blink":{"eyeFixed":[[392,179,450,214],[488,175,528,212]],"mode":"auto","userEdited":true},"microMotion":{"amp":4.5,"angle":0,"box":[0.257,0.798,0.808,1],"enabled":true,"mode":"sway","period":3,"regions":[{"amp":4.5,"angle":0,"box":[0.257,0.798,0.808,1],"enabled":true,"mode":"sway","period":3},{"amp":4.5,"angle":0,"box":[0.308,0.081,0.438,0.218],"enabled":true,"mode":"scratch","period":3}]},"noLegacyRef":true,"proxySize":768,"s":0.62,"userEdited":true},"std_white":{"microMotion":{"amp":4.5,"angle":0,"box":[0.2,0.773,0.921,0.99],"enabled":true,"mode":"sway","period":3,"regions":[{"amp":4.5,"angle":0,"box":[0.2,0.773,0.921,0.99],"enabled":true,"mode":"sway","period":3},{"amp":4.5,"angle":0,"box":[0.261,0.098,0.43,0.237],"enabled":true,"mode":"scratch","period":3}]},"userEdited":true},"summer_barefoot":{"blink":{"eyeFixed":[[191,127,224,150],[249,124,271,149]],"mode":"auto"},"microMotion":{"amp":4.5,"angle":0,"box":[0.2,0.78,0.88,0.99],"enabled":true,"mode":"sway","period":3,"regions":[{"amp":4.5,"angle":0,"box":[0.2,0.78,0.88,0.99],"enabled":true,"mode":"sway","period":3},{"amp":4.5,"angle":0,"box":[0.251,0.108,0.425,0.229],"enabled":true,"mode":"scratch","period":3}]},"userEdited":true},"summer_black_inner":{"blink":{"eyeFixed":[[191,130,228,150],[253,128,275,149]],"mode":"auto","userEdited":true},"microMotion":{"amp":4.5,"angle":0,"box":[0.2,0.769,0.927,0.99],"enabled":true,"mode":"sway","period":3,"regions":[{"amp":4.5,"angle":0,"box":[0.2,0.769,0.927,0.99],"enabled":true,"mode":"sway","period":3},{"amp":4.5,"angle":0,"box":[0.256,0.108,0.425,0.233],"enabled":true,"mode":"scratch","period":3}]},"userEdited":true},"summer_black_socks":{"blink":{"eyeFixed":[[191,127,227,150],[249,125,273,149]],"mode":"auto","userEdited":true},"microMotion":{"amp":4.5,"angle":0,"box":[0.2,0.772,0.925,0.99],"enabled":true,"mode":"sway","period":3,"regions":[{"amp":4.5,"angle":0,"box":[0.2,0.772,0.925,0.99],"enabled":true,"mode":"sway","period":3},{"amp":4.5,"angle":0,"box":[0.251,0.101,0.44,0.223],"enabled":true,"mode":"scratch","period":3}]},"userEdited":true},"summer_white_inner":{"blink":{"eyeFixed":[[191,127,224,150],[250,124,271,149]],"mode":"auto","userEdited":true},"microMotion":{"amp":4.5,"angle":0,"box":[0.2,0.771,0.921,0.99],"enabled":true,"mode":"sway","period":3,"regions":[{"amp":4.5,"angle":0,"box":[0.2,0.771,0.921,0.99],"enabled":true,"mode":"sway","period":3},{"amp":4.5,"angle":0,"box":[0.246,0.115,0.424,0.226],"enabled":true,"mode":"scratch","period":3}]},"userEdited":true},"summer_white_socks":{"ax":209,"ay":388,"blink":{"eyeFixed":[[191,127,224,150],[249,124,271,149]],"mode":"auto"},"microMotion":{"amp":4.5,"angle":0,"box":[0.2,0.8,0.88,0.99],"enabled":true,"mode":"sway","period":3,"regions":[{"amp":4.5,"angle":0,"box":[0.2,0.8,0.88,0.99],"enabled":true,"mode":"sway","period":3},{"amp":4.5,"angle":0,"box":[0.259,0.101,0.431,0.227],"enabled":true,"mode":"scratch","period":3}]},"s":1,"userEdited":true},"vest_black":{"microMotion":{"amp":4.5,"angle":0,"box":[0.2,0.776,0.912,0.99],"enabled":true,"mode":"sway","period":3,"regions":[{"amp":4.5,"angle":0,"box":[0.2,0.776,0.912,0.99],"enabled":true,"mode":"sway","period":3},{"amp":4.5,"angle":0,"box":[0.259,0.106,0.428,0.245],"enabled":true,"mode":"scratch","period":3}]},"userEdited":true},"vest_white":{"ax":209,"ay":388,"blink":{"eyeFixed":[[191,130,226,154],[249,128,271,153]],"mode":"auto","userEdited":true},"microMotion":{"amp":4.5,"angle":0,"box":[0.226,0.76,0.906,0.988],"enabled":true,"mode":"sway","period":3,"regions":[{"amp":4.5,"angle":0,"box":[0.226,0.76,0.906,0.988],"enabled":true,"mode":"sway","period":3},{"amp":4.5,"angle":0,"box":[0.257,0.101,0.423,0.239],"enabled":true,"mode":"scratch","period":3}]},"s":1.03,"userEdited":true}},
  sign: {"std_black":{"ax":386,"ay":561,"microMotion":{"amp":4.5,"angle":0,"box":[0.254,0.747,0.774,0.995],"enabled":true,"mode":"sway","period":3,"regions":[{"amp":4.5,"angle":0,"box":[0.254,0.747,0.774,0.995],"enabled":true,"mode":"sway","period":3},{"alwaysOn":true,"amp":4.5,"angle":0,"box":[0.135,-0.155,0.878,0.074],"enabled":true,"mode":"board","period":3}]},"noLegacyRef":true,"proxySize":768,"s":0.7835,"userEdited":true},"std_white":{"microMotion":{"amp":4.5,"angle":0,"box":[0.16,0.745,0.86,0.99],"enabled":true,"mode":"sway","period":3,"regions":[{"amp":4.5,"angle":0,"box":[0.16,0.745,0.86,0.99],"enabled":true,"mode":"sway","period":3},{"alwaysOn":true,"amp":4.5,"angle":0,"box":[-0.025,-0.197,1.024,0.069],"enabled":true,"mode":"board","period":3}]},"userEdited":true},"summer_barefoot":{"ax":386,"ay":563,"microMotion":{"amp":4.5,"angle":0,"box":[0.251,0.75,0.777,0.995],"enabled":true,"mode":"sway","period":3,"regions":[{"amp":4.5,"angle":0,"box":[0.251,0.75,0.777,0.995],"enabled":true,"mode":"sway","period":3},{"alwaysOn":true,"amp":4.5,"angle":0,"box":[0.144,-0.164,0.879,0.063],"enabled":true,"mode":"board","period":3}]},"noLegacyRef":true,"proxySize":768,"s":0.7762,"userEdited":true},"summer_black_inner":{"ax":200,"ay":381,"microMotion":{"amp":4.5,"angle":0,"box":[0.16,0.748,0.86,0.99],"enabled":true,"mode":"sway","period":3,"regions":[{"amp":4.5,"angle":0,"box":[0.16,0.748,0.86,0.99],"enabled":true,"mode":"sway","period":3},{"alwaysOn":true,"amp":4.5,"angle":0,"box":[-0.007,-0.192,0.999,0.067],"enabled":true,"mode":"board","period":3}]},"s":1.14,"userEdited":true},"summer_black_socks":{"ax":385,"ay":563,"microMotion":{"amp":4.5,"angle":0,"box":[0.25,0.749,0.776,0.995],"enabled":true,"mode":"sway","period":3,"regions":[{"amp":4.5,"angle":0,"box":[0.25,0.749,0.776,0.995],"enabled":true,"mode":"sway","period":3},{"alwaysOn":true,"amp":4.5,"angle":0,"box":[0.12,-0.168,0.867,0.064],"enabled":true,"mode":"board","period":3}]},"noLegacyRef":true,"proxySize":768,"s":0.7762,"userEdited":true},"summer_white_inner":{"microMotion":{"amp":4.5,"angle":0,"box":[0.16,0.744,0.86,0.99],"enabled":true,"mode":"sway","period":3,"regions":[{"amp":4.5,"angle":0,"box":[0.16,0.744,0.86,0.99],"enabled":true,"mode":"sway","period":3},{"alwaysOn":true,"amp":4.5,"angle":0,"box":[0.013,-0.164,1.009,0.064],"enabled":true,"mode":"board","period":3}]},"userEdited":true},"summer_white_socks":{"ax":385,"ay":563,"microMotion":{"amp":4.5,"angle":0,"box":[0.25,0.748,0.776,0.995],"enabled":true,"mode":"sway","period":3,"regions":[{"amp":4.5,"angle":0,"box":[0.25,0.748,0.776,0.995],"enabled":true,"mode":"sway","period":3},{"alwaysOn":true,"amp":4.5,"angle":0,"box":[0.118,-0.17,0.894,0.062],"enabled":true,"mode":"board","period":3}]},"noLegacyRef":true,"proxySize":768,"s":0.7762,"userEdited":true},"vest_black":{"microMotion":{"amp":4.5,"angle":0,"box":[0.16,0.753,0.86,0.99],"enabled":true,"mode":"sway","period":3,"regions":[{"amp":4.5,"angle":0,"box":[0.16,0.753,0.86,0.99],"enabled":true,"mode":"sway","period":3},{"alwaysOn":true,"amp":4.5,"angle":0,"box":[-0.024,-0.223,0.999,0.064],"enabled":true,"mode":"board","period":3}]},"userEdited":true},"vest_white":{"microMotion":{"amp":4.5,"angle":0,"box":[0.16,0.75,0.86,0.99],"enabled":true,"mode":"sway","period":3,"regions":[{"amp":4.5,"angle":0,"box":[0.16,0.75,0.86,0.99],"enabled":true,"mode":"sway","period":3},{"alwaysOn":true,"amp":4.5,"angle":0,"box":[-0.007,-0.182,1.004,0.071],"enabled":true,"mode":"board","period":3}]},"userEdited":true}},
  sock: {"std_black":{"ax":409,"ay":522,"frames":[null,{"ax":393,"ay":550,"noLegacyRef":true,"proxySize":768,"s":0.6772},{"ax":389,"ay":583,"noLegacyRef":true,"proxySize":768,"s":0.6345},{"ax":327,"ay":522,"noLegacyRef":true,"proxySize":768,"s":0.7473},{"ax":422,"ay":483,"noLegacyRef":true,"proxySize":768,"s":0.764}],"noLegacyRef":true,"proxySize":768,"s":0.7,"userEdited":true},"std_white":{"ax":265,"ay":348,"frames":[null,{"ax":191,"ay":346,"s":1.15},null,{"ax":161,"ay":342,"s":1.26},{"ax":175,"ay":327,"s":1.12}],"s":1.12,"userEdited":true},"summer_barefoot":{"ax":272,"ay":348,"blink":{"mode":"off","userEdited":true},"frames":[null,{"ax":192,"ay":343,"s":1.2},{"ax":248,"ay":351,"s":1.16},{"ax":330,"ay":522,"noLegacyRef":true,"proxySize":768,"s":0.7473},{"ax":447,"ay":487,"noLegacyRef":true,"proxySize":768,"s":0.764}],"s":1.12,"userEdited":true},"summer_black_inner":{"ax":269,"ay":347,"blink":{"mode":"off","userEdited":true},"frames":[null,{"ax":197,"ay":346,"s":1.15},{"ax":254,"ay":352,"s":1.12},{"ax":163,"ay":345,"s":1.26},{"ax":449,"ay":484,"noLegacyRef":true,"proxySize":768,"s":0.764}],"microMotion":{"enabled":false},"s":1.12,"userEdited":true},"summer_black_socks":{"ax":414,"ay":528,"blink":{"mode":"off","userEdited":true},"frames":[null,{"ax":392,"ay":553,"noLegacyRef":true,"proxySize":768,"s":0.682},{"ax":391,"ay":583,"noLegacyRef":true,"proxySize":768,"s":0.6233},{"ax":326,"ay":529,"noLegacyRef":true,"proxySize":768,"s":0.7473},{"ax":436,"ay":487,"noLegacyRef":true,"proxySize":768,"s":0.764}],"microMotion":{"enabled":false},"noLegacyRef":true,"proxySize":768,"s":0.7015,"userEdited":true},"summer_white_inner":{"ax":270,"ay":347,"blink":{"mode":"off","userEdited":true},"frames":[null,{"ax":194,"ay":346,"s":1.15},{"ax":245,"ay":351,"s":1.12},{"ax":162,"ay":347,"s":1.26},{"ax":188,"ay":334,"s":1.12}],"microMotion":{"enabled":false},"s":1.12,"userEdited":true},"summer_white_socks":{"ax":414,"ay":522,"blink":{"mode":"off","userEdited":true},"frames":[null,{"ax":390,"ay":549,"noLegacyRef":true,"proxySize":768,"s":0.682},{"ax":392,"ay":583,"noLegacyRef":true,"proxySize":768,"s":0.633},{"ax":326,"ay":519,"noLegacyRef":true,"proxySize":768,"s":0.7295},{"ax":436,"ay":484,"noLegacyRef":true,"proxySize":768,"s":0.764}],"microMotion":{"enabled":false},"noLegacyRef":true,"proxySize":768,"s":0.7015,"userEdited":true},"vest_black":{"ax":272,"ay":348,"blink":{"mode":"off","userEdited":true},"frames":[null,{"ax":197,"ay":348,"s":1.15},{"ax":389,"ay":587,"noLegacyRef":true,"proxySize":768,"s":0.633},{"ax":329,"ay":526,"noLegacyRef":true,"proxySize":768,"s":0.7473},{"ax":438,"ay":492,"noLegacyRef":true,"proxySize":768,"s":0.764}],"microMotion":{"enabled":false},"s":1.12,"userEdited":true},"vest_white":{"ax":274,"ay":349,"blink":{"mode":"off","userEdited":true},"frames":[null,{"ax":198,"ay":348,"s":1.15},{"ax":249,"ay":350,"s":1.12},{"ax":162,"ay":347,"s":1.26},{"ax":443,"ay":490,"noLegacyRef":true,"proxySize":768,"s":0.764}],"microMotion":{"enabled":false},"s":1.12,"userEdited":true}},
  music: {"std_black":{"ax":412,"ay":596,"frames":[null,{"ax":412,"ay":596,"flipX":false,"flipY":false,"noLegacyRef":true,"proxySize":768,"rot":0,"s":0.63},{"ax":412,"ay":596,"flipX":false,"flipY":false,"noLegacyRef":true,"proxySize":768,"rot":0,"s":0.63},{"ax":412,"ay":596,"flipX":false,"flipY":false,"noLegacyRef":true,"proxySize":768,"rot":0,"s":0.63}],"microMotion":{"amp":6,"angle":0,"box":[0.075,0,0.983,0.199],"enabled":true,"mode":"notes","period":3,"regions":[{"alwaysOn":true,"amp":6,"angle":0,"box":[0.075,0,0.983,0.199],"enabled":true,"mode":"notes","period":3}]},"noLegacyRef":true,"proxySize":768,"s":0.63,"userEdited":true},"std_white":{"ax":415,"ay":592,"frames":[null,{"ax":415,"ay":592,"flipX":false,"flipY":false,"noLegacyRef":true,"proxySize":768,"rot":0,"s":0.63},{"ax":415,"ay":592,"flipX":false,"flipY":false,"noLegacyRef":true,"proxySize":768,"rot":0,"s":0.63},{"ax":415,"ay":592,"flipX":false,"flipY":false,"noLegacyRef":true,"proxySize":768,"rot":0,"s":0.63}],"microMotion":{"amp":6,"angle":0,"box":[0.155,0,0.882,0.201],"enabled":true,"mode":"notes","period":3,"regions":[{"alwaysOn":true,"amp":6,"angle":0,"box":[0.155,0,0.882,0.201],"enabled":true,"mode":"notes","period":3}]},"noLegacyRef":true,"proxySize":768,"s":0.63,"userEdited":true},"summer_barefoot":{"blink":{"mode":"off","userEdited":true},"microMotion":{"amp":6,"angle":0,"box":[0.001,-0.003,0.999,0.424],"enabled":true,"mode":"notes","period":3,"regions":[{"alwaysOn":true,"amp":6,"angle":0,"box":[0.001,-0.003,0.999,0.424],"enabled":true,"mode":"notes","period":3}]},"userEdited":true},"summer_black_inner":{"microMotion":{"amp":6,"angle":0,"box":[-0.009,-0.008,0.995,0.413],"enabled":true,"mode":"notes","period":3,"regions":[{"alwaysOn":true,"amp":6,"angle":0,"box":[-0.009,-0.008,0.995,0.413],"enabled":true,"mode":"notes","period":3}]},"userEdited":true},"summer_black_socks":{"frames":[null,{"ax":416,"ay":590,"flipX":false,"flipY":false,"noLegacyRef":true,"proxySize":768,"rot":0,"s":0.6485}],"microMotion":{"amp":6,"angle":0,"box":[-0.006,-0.014,1.002,0.415],"enabled":true,"mode":"notes","period":3,"regions":[{"alwaysOn":true,"amp":6,"angle":0,"box":[-0.006,-0.014,1.002,0.415],"enabled":true,"mode":"notes","period":3}]},"userEdited":true},"summer_white_inner":{"microMotion":{"amp":6,"angle":0,"box":[-0.006,-0.008,0.992,0.413],"enabled":true,"mode":"notes","period":3,"regions":[{"alwaysOn":true,"amp":6,"angle":0,"box":[-0.006,-0.008,0.992,0.413],"enabled":true,"mode":"notes","period":3}]},"userEdited":true},"summer_white_socks":{"microMotion":{"amp":6,"angle":0,"box":[-0.002,0.002,0.999,0.407],"enabled":true,"mode":"notes","period":3,"regions":[{"alwaysOn":true,"amp":6,"angle":0,"box":[-0.002,0.002,0.999,0.407],"enabled":true,"mode":"notes","period":3}]},"userEdited":true},"vest_black":{"microMotion":{"amp":6,"angle":0,"box":[-0.002,-0.003,1.002,0.407],"enabled":true,"mode":"notes","period":3,"regions":[{"alwaysOn":true,"amp":6,"angle":0,"box":[-0.002,-0.003,1.002,0.407],"enabled":true,"mode":"notes","period":3}]},"userEdited":true},"vest_white":{"microMotion":{"amp":6,"angle":0,"box":[0.008,-0.006,1.002,0.421],"enabled":true,"mode":"notes","period":3,"regions":[{"alwaysOn":true,"amp":6,"angle":0,"box":[0.008,-0.006,1.002,0.421],"enabled":true,"mode":"notes","period":3}]},"userEdited":true}},
  struggle: {"std_black":{"ax":342,"ay":510,"grabPoint":{"x":332,"y":15},"microMotion":{"amp":6,"angle":0,"box":[0.572,0.001,0.942,0.193],"enabled":true,"mode":"dizzy","period":3,"regions":[{"alwaysOn":false,"amp":6,"angle":0,"box":[0.572,0.001,0.942,0.193],"enabled":true,"mode":"dizzy","period":3}]},"noLegacyRef":true,"proxySize":768,"s":0.7255,"userEdited":true},"std_white":{"ax":125,"ay":291,"grabPoint":{"x":166,"y":10},"microMotion":{"amp":6,"angle":0,"box":[0.581,-0.001,1.006,0.192],"enabled":true,"mode":"dizzy","period":3,"regions":[{"alwaysOn":false,"amp":6,"angle":0,"box":[0.581,-0.001,1.006,0.192],"enabled":true,"mode":"dizzy","period":3}]},"s":1.26,"userEdited":true},"summer_barefoot":{"ax":382,"ay":479,"blink":{"mode":"off","userEdited":true},"grabPoint":{"x":381,"y":144},"microMotion":{"amp":6,"angle":0,"box":[0.529,-0.063,1.055,0.103],"enabled":true,"mode":"dizzy","period":3,"regions":[{"alwaysOn":false,"amp":6,"angle":0,"box":[0.529,-0.063,1.055,0.103],"enabled":true,"mode":"dizzy","period":3}]},"noLegacyRef":true,"proxySize":768,"s":0.7,"userEdited":true},"summer_black_inner":{"ax":378,"ay":494,"blink":{"mode":"off","userEdited":true},"grabPoint":{"x":378,"y":138},"microMotion":{"amp":6,"angle":0,"box":[0.549,-0.103,0.965,0.137],"enabled":true,"mode":"dizzy","period":3,"regions":[{"alwaysOn":false,"amp":6,"angle":0,"box":[0.549,-0.103,0.965,0.137],"enabled":true,"mode":"dizzy","period":3}]},"noLegacyRef":true,"proxySize":768,"s":0.7,"userEdited":true},"summer_black_socks":{"ax":369,"ay":515,"blink":{"mode":"off","userEdited":true},"grabPoint":{"x":372,"y":144},"microMotion":{"amp":6,"angle":0,"box":[0.571,-0.08,0.983,0.137],"enabled":true,"mode":"dizzy","period":3,"regions":[{"alwaysOn":false,"amp":6,"angle":0,"box":[0.571,-0.08,0.983,0.137],"enabled":true,"mode":"dizzy","period":3}]},"noLegacyRef":true,"proxySize":768,"s":0.7,"userEdited":true},"summer_white_inner":{"ax":380,"ay":479,"blink":{"mode":"off","userEdited":true},"grabPoint":{"x":380,"y":149},"microMotion":{"amp":6,"angle":0,"box":[0.552,-0.042,1.007,0.121],"enabled":true,"mode":"dizzy","period":3,"regions":[{"alwaysOn":false,"amp":6,"angle":0,"box":[0.552,-0.042,1.007,0.121],"enabled":true,"mode":"dizzy","period":3}]},"noLegacyRef":true,"proxySize":768,"s":0.7,"userEdited":true},"summer_white_socks":{"ax":382,"ay":498,"blink":{"mode":"off","userEdited":true},"grabPoint":{"x":382,"y":143},"microMotion":{"amp":6,"angle":0,"box":[0.578,-0.112,0.968,0.142],"enabled":true,"mode":"dizzy","period":3,"regions":[{"alwaysOn":false,"amp":6,"angle":0,"box":[0.578,-0.112,0.968,0.142],"enabled":true,"mode":"dizzy","period":3}]},"noLegacyRef":true,"proxySize":768,"s":0.7,"userEdited":true},"vest_black":{"ax":167,"ay":288,"grabPoint":{"x":167,"y":12},"microMotion":{"amp":6,"angle":0,"box":[0.579,0.021,1.009,0.19],"enabled":true,"mode":"dizzy","period":3,"regions":[{"alwaysOn":false,"amp":6,"angle":0,"box":[0.579,0.021,1.009,0.19],"enabled":true,"mode":"dizzy","period":3}]},"s":1.26,"userEdited":true},"vest_white":{"ax":157,"ay":290,"grabPoint":{"x":168,"y":11},"microMotion":{"amp":6,"angle":0,"box":[0.56,0.03,0.998,0.189],"enabled":true,"mode":"dizzy","period":3,"regions":[{"alwaysOn":false,"amp":6,"angle":0,"box":[0.56,0.03,0.998,0.189],"enabled":true,"mode":"dizzy","period":3}]},"s":1.26,"userEdited":true}},
  fall: {"std_black":{"ax":400,"ay":519,"blink":{"mode":"off","userEdited":true},"microMotion":{"amp":6,"angle":0,"box":[0.309,0.686,0.6,0.993],"enabled":true,"mode":"sway","period":3,"regions":[{"amp":6,"angle":0,"box":[0.309,0.686,0.6,0.993],"enabled":true,"mode":"sway","period":3}]},"noLegacyRef":true,"proxySize":768,"s":0.8663,"userEdited":true},"std_white":{"blink":{"mode":"off","userEdited":true},"userEdited":true},"summer_barefoot":{"blink":{"dur":null,"gap":null,"mode":"off","userEdited":true},"microMotion":{"amp":6,"angle":-25.2,"box":[0.216,0.689,0.697,1.069],"enabled":true,"mode":"sway","period":3,"regions":[{"amp":6,"angle":-25.2,"box":[0.216,0.689,0.697,1.069],"enabled":true,"mode":"sway","period":3}]},"userEdited":true},"summer_black_inner":{"blink":{"mode":"off","userEdited":true},"userEdited":true},"summer_black_socks":{"blink":{"mode":"off","userEdited":true},"userEdited":true},"summer_white_inner":{"ax":400,"ay":519,"blink":{"mode":"off","userEdited":true},"microMotion":{"amp":6,"angle":0,"box":[0.31,0.687,0.601,0.993],"enabled":true,"mode":"sway","period":3,"regions":[{"amp":6,"angle":0,"box":[0.31,0.687,0.601,0.993],"enabled":true,"mode":"sway","period":3}]},"noLegacyRef":true,"proxySize":768,"s":0.8679,"userEdited":true},"summer_white_socks":{"blink":{"mode":"off","userEdited":true},"userEdited":true},"vest_black":{"blink":{"mode":"off","userEdited":true},"userEdited":true},"vest_white":{"blink":{"mode":"off","userEdited":true},"userEdited":true}},
  tumble: {"std_black":{"ax":353,"ay":487,"microMotion":{"amp":6,"angle":0,"box":[-0.056,0.286,0.385,0.717],"enabled":true,"mode":"nod","period":3,"regions":[{"amp":6,"angle":0,"box":[-0.056,0.286,0.385,0.717],"enabled":true,"mode":"nod","period":3},{"alwaysOn":false,"amp":6,"angle":0,"box":[0.22,0.379,0.902,0.716],"enabled":true,"mode":"dust","period":3}]},"noLegacyRef":true,"proxySize":768,"s":0.7819,"userEdited":true},"std_white":{"ax":223,"ay":181,"blink":{"mode":"off","userEdited":true},"microMotion":{"amp":6,"angle":0,"box":[0.002,0.004,0.386,1],"enabled":true,"mode":"nod","period":3,"regions":[{"amp":6,"angle":0,"box":[0.002,0.004,0.386,1],"enabled":true,"mode":"nod","period":3},{"alwaysOn":false,"amp":6,"angle":0,"box":[0.225,0.207,0.9,1.002],"enabled":true,"mode":"dust","period":3}]},"s":1.27,"userEdited":true},"summer_barefoot":{"blink":{"dur":null,"gap":null,"mode":"off","userEdited":true},"microMotion":{"amp":6,"angle":0,"box":[0,0,0.459,1],"enabled":true,"mode":"nod","period":3,"regions":[{"amp":6,"angle":0,"box":[0,0,0.459,1],"enabled":true,"mode":"nod","period":3},{"alwaysOn":false,"amp":6,"angle":0,"box":[0.239,0.229,0.902,0.968],"enabled":true,"mode":"dust","period":3}]},"userEdited":true},"summer_black_inner":{"ax":361,"ay":473,"blink":{"mode":"off","userEdited":true},"microMotion":{"amp":6,"angle":0,"box":[0.004,0.263,0.386,0.739],"enabled":true,"mode":"nod","period":3,"regions":[{"amp":6,"angle":0,"box":[0.004,0.263,0.386,0.739],"enabled":true,"mode":"nod","period":3},{"alwaysOn":false,"amp":6,"angle":0,"box":[0.241,0.372,0.869,0.727],"enabled":true,"mode":"dust","period":3}]},"noLegacyRef":true,"proxySize":768,"s":0.7642,"userEdited":true},"summer_black_socks":{"blink":{"mode":"off","userEdited":true},"microMotion":{"amp":6,"angle":0,"box":[0.002,0.004,0.386,1],"enabled":true,"mode":"nod","period":3,"regions":[{"amp":6,"angle":0,"box":[0.002,0.004,0.386,1],"enabled":true,"mode":"nod","period":3},{"alwaysOn":false,"amp":6,"angle":0,"box":[0.228,0.224,0.883,0.993],"enabled":true,"mode":"dust","period":3}]},"userEdited":true},"summer_white_inner":{"blink":{"mode":"off","userEdited":true},"microMotion":{"amp":6,"angle":0,"box":[0.002,0.004,0.386,1],"enabled":true,"mode":"nod","period":3,"regions":[{"amp":6,"angle":0,"box":[0.002,0.004,0.386,1],"enabled":true,"mode":"nod","period":3},{"alwaysOn":false,"amp":6,"angle":0,"box":[0.235,0.215,0.831,0.979],"enabled":true,"mode":"dust","period":3}]},"userEdited":true},"summer_white_socks":{"blink":{"mode":"off","userEdited":true},"microMotion":{"amp":6,"angle":0,"box":[0.002,0.004,0.386,1],"enabled":true,"mode":"nod","period":3,"regions":[{"amp":6,"angle":0,"box":[0.002,0.004,0.386,1],"enabled":true,"mode":"nod","period":3},{"alwaysOn":false,"amp":6,"angle":0,"box":[0.239,0.224,0.902,0.982],"enabled":true,"mode":"dust","period":3}]},"userEdited":true},"vest_black":{"ax":383,"ay":488,"blink":{"mode":"off","userEdited":true},"microMotion":{"amp":6,"angle":0,"box":[0.002,0.288,0.385,0.715],"enabled":true,"mode":"nod","period":3,"regions":[{"amp":6,"angle":0,"box":[0.002,0.288,0.385,0.715],"enabled":true,"mode":"nod","period":3},{"alwaysOn":false,"amp":6,"angle":0,"box":[0.235,0.375,0.905,0.71],"enabled":true,"mode":"dust","period":3}]},"noLegacyRef":true,"proxySize":768,"s":0.7819,"userEdited":true},"vest_white":{"blink":{"mode":"off","userEdited":true},"microMotion":{"amp":6,"angle":0,"box":[0.002,0.004,0.386,1],"enabled":true,"mode":"nod","period":3,"regions":[{"amp":6,"angle":0,"box":[0.002,0.004,0.386,1],"enabled":true,"mode":"nod","period":3},{"alwaysOn":false,"amp":6,"angle":0,"box":[0.23,0.229,0.895,0.979],"enabled":true,"mode":"dust","period":3}]},"userEdited":true}}
};

function buildBuiltinDazhuangRaw() {
  const actions = [];
  for (const [id, label] of ACTIONS) {
    if (id === 'music') {
      const mFrames = [
        ['music', 'hp1'], ['music2', 'hp2'], ['music3', 'hp3'], ['music2', 'hp2']
      ].map(([lk, prefix]) => {
        const lay = POSE_LAYOUT[lk] || { ax: 199, ay: 408, s: 0.96 };
        const ref = POSE_REF[lk];
        return {
          file: `${prefix}.webp`,
          ax: lay.ax,
          ay: lay.ay,
          s: lay.s,
          dur: 0.24,
          ...(ref ? { refSize: ref.slice() } : {})
        };
      });
      actions.push({
        id: 'music',
        label,
        category: 'trigger',
        playback: 'loop',
        frameDur: 0.24,
        dwell: DWELL.slice(),
        frames: mFrames,
        blink: {
          mode: BLINK_CONFIG.music.mode,
          frameKeys: ['music', 'music2', 'music3', 'music2'],
          eyeFixedList: [EYE_FIXED.music, EYE_FIXED.music2, EYE_FIXED.music3, EYE_FIXED.music2]
        },
        effects: {
          legSwing: false,
          notes: {
            enabled: true,
            spots: [[0.250, 0.200], [0.195, 0.100], [0.325, 0.045],
              [0.675, 0.045], [0.805, 0.100], [0.750, 0.200]]
          }
        }
      });
      continue;
    }

    if (id === 'sock') {
      const durs = [0.46, 0.46, 0.42, 0.52, 0.62];
      const sFrames = ['sock1', 'sock2', 'sock3', 'sock4', 'sock5'].map((k, idx) => {
        const lay = POSE_LAYOUT[k] || { ax: 180, ay: 346, s: 1.08 };
        const ref = POSE_REF[k];
        return {
          file: `${k}.webp`,
          ax: lay.ax,
          ay: lay.ay,
          s: lay.s,
          dur: durs[idx],
          ...(ref ? { refSize: ref.slice() } : {})
        };
      });
      actions.push({
        id: 'sock',
        label,
        category: 'trigger',
        // 扔袜子激活后循环回第一帧，不停留在最后一帧（提醒/预览/启用均然）
        playback: 'loop',
        frameDur: 0.45,
        dwell: DWELL.slice(),
        frames: sFrames,
        blink: {
          mode: BLINK_CONFIG.sock.mode,
          frameKeys: ['sock1', 'sock2', 'sock3', 'sock4', 'sock5'],
          eyeFixedList: [EYE_FIXED.sock1, EYE_FIXED.sock2, EYE_FIXED.sock3, EYE_FIXED.sock4, EYE_FIXED.sock5]
        },
        projectile: {
          file: 'sockfly.webp',
          launchFrame: 4,
          origin: [0.26, 0.28]
        },
        effects: {
          legSwing: false
        }
      });
      continue;
    }

    const prefix = FILE_MAP.get(id) || id;
    const lay = POSE_LAYOUT[id] || { ax: 180, ay: 380, s: 1.0 };
    const category = ONESHOT.includes(id)
      ? 'oneshot'
      : (NO_LOOP.includes(id) ? 'trigger' : 'idle');

    const blinkCfg = BLINK_CONFIG[id] || {};
    const blink = {
      mode: blinkCfg.mode || (EYE_FIXED[id] || EYE_COARSE[id] ? 'auto' : 'none'),
      ...(EYE_FIXED[id] ? { eyeFixed: EYE_FIXED[id] } : {}),
      ...(EYE_COARSE[id] ? { eyeCoarse: EYE_COARSE[id] } : {}),
      ...(blinkCfg.gap ? { gap: blinkCfg.gap.slice() } : {}),
      ...(blinkCfg.dur ? { dur: blinkCfg.dur.slice() } : {})
    };

    const effects = { legSwing: false };
    if (MICRO_MOTION[id]) {
      effects.microMotion = { ...MICRO_MOTION[id], box: MICRO_MOTION[id].box.slice() };
    }
    if (id === 'shy') {
      effects.blush = { enabled: true, cheeks: [[0.545, 0.325, 0.058], [0.695, 0.320, 0.050]] };
    }

    const ref = POSE_REF[id];
    actions.push({
      id,
      label,
      category,
      playback: 'loop',
      frameDur: 0.24,
      dwell: DWELL.slice(),
      frames: [{ file: `${prefix}.webp`, ax: lay.ax, ay: lay.ay, s: lay.s, ...(ref ? { refSize: ref.slice() } : {}) }],
      grabPoint: id === 'struggle' ? { ...STRUGGLE_GRAB } : null,
      blink,
      effects
    });
  }

  for (const act of actions) {
    if (["glance", "doze", "phone", "blank", "surprise", "huglegs", "sniff", "sitgrieve", "scratch", "footup", "liechin", "liehead", "lieknee", "typing", "shy", "struggle", "fall", "tumble", "sock", "music"].includes(act.id)) act.blink.userEdited = true;
    if (BUILTIN_FX_REGIONS[act.id]) {
      act.effects = act.effects || { legSwing: false };
      act.effects.microMotion = act.effects.microMotion || { enabled: true };
      act.effects.microMotion.regions = JSON.parse(JSON.stringify(BUILTIN_FX_REGIONS[act.id]));
      if (act.id === 'music' && act.effects.notes) delete act.effects.notes;
    }
    const ov = BUILTIN_SKIN_OVERRIDES[act.id];
    if (ov) {
      act.skinOverrides = JSON.parse(JSON.stringify(ov));
      act.userEdited = true;
    }
  }

  return {
    schemaVersion: 1,
    id: 'dazhuang',
    name: '大壮',
    author: 'LOWERTOP',
    version: '3.0.0-62',
    builtin: true,
    avatar: 'avatar_shy.webp',
    defaultScale: DEFAULT_SCALE,
    defaultAction: 'glance',
    canvas: {
      width: POSE_CANVAS.W,
      height: POSE_CANVAS.H,
      anchorX: POSE_CANVAS.anchorX,
      anchorY: POSE_CANVAS.anchorY,
      headTopY: 125,
      feetY: 605,
      effectiveH: 470
    },
    variants: SKINS.map(([id, name]) => ({
      id,
      name,
      dir: SKIN_DIRS[id] || ''
    })),
    bindings: {
      default: 'glance',
      drag: 'struggle',
      throwFly: 'fall',
      throwLand: 'tumble',
      typing: 'typing',
      hover: 'shy',
      music: 'music',
      remindBoard: 'sign',
      remindThrow: 'sock',
      // 头部互动第一版：现有动作顶替表情（发呆=嫌弃 / 害羞=摸头 / 刺眼闭眼=按压抗议
      // / 挠头委屈=连戳警告 / 委屈抱腿=哭），后续有专属表情帧只换映射
      poke: 'blank',
      pet: 'shy',
      press: 'bored',
      angry: 'scratch',
      cry: 'huglegs'
    },
    actions
  };
}

const numOrNull = v => (
  v !== null && v !== undefined && v !== '' && typeof v !== 'boolean' && Number.isFinite(Number(v))
    ? Number(v) : null
);

export function normalizeManifest(raw, meta = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const id = String(meta.id || src.id || 'custom').trim() || 'custom';
  const name = String(src.name || id);
  const c = src.canvas && typeof src.canvas === 'object' ? src.canvas : {};
  const width = Math.min(4096, Math.max(64, Number(c.width) || 600));
  const height = Math.min(4096, Math.max(64, Number(c.height) || 600));
  const axN = numOrNull(c.anchorX);
  const ayN = numOrNull(c.anchorY);
  const headN = numOrNull(c.headTopY);
  const feetN = numOrNull(c.feetY);
  const anchorX = axN !== null ? axN : Math.round(width * 0.5);
  const anchorY = ayN !== null ? ayN : Math.round(height * 0.8);
  const headTopY = headN !== null ? headN : Math.round(height * 0.14);
  const feetY = feetN !== null ? feetN : Math.round(height * 0.9);
  // 冻结的绝对大小参考高度：声明后引擎以它为标尺，不再按默认动作当前
  // 非透明包围盒实测——否则调默认待机显示尺寸 s 时标尺同步涨缩、桌宠大小被抵消不变
  const effHN = numOrNull(c.effectiveH);
  const effWN = numOrNull(c.effectiveW);

  const RESERVED_IDS = new Set(['__proto__', 'constructor', 'prototype']);
  const variantsRaw = (Array.isArray(src.variants) ? src.variants : [])
    .filter(v => v && typeof v === 'object').slice(0, 64);
  const variants = (variantsRaw.length ? variantsRaw : [{ id: 'default', name: '默认', dir: '' }])
    .map((v, i) => {
      let vid = String(v.id || (i === 0 ? 'default' : `v${i}`)).trim();
      if (!vid || RESERVED_IDS.has(vid)) vid = `v${i}`;
      // 内置大壮皮肤显示名以当前 SKINS 表为准（id 不变）：旧覆盖清单里
      // 存的旧显示名加载时迁移为新名，不破坏已保存配置
      const builtinSkinName = (meta.isBuiltin && id === 'dazhuang')
        ? (SKINS.find(([sid]) => sid === vid) || [])[1] : null;
      return {
        id: vid,
        name: builtinSkinName || String(v.name || v.id || '默认'),
        dir: String(v.dir || ''),
        ...(v.avatar ? { avatar: String(v.avatar).replace(/\\/g, '/') } : {}),
        fixedSocks: !!v.fixedSocks
      };
    })
    .filter((v, i, arr) => arr.findIndex(x => x.id === v.id) === i);

  const actionsRaw = Array.isArray(src.actions) ? src.actions : [];
  const actions = [];
  const seen = new Set();
  for (const a of actionsRaw.slice(0, 256)) {
    if (!a || !a.id) continue;
    const aid = String(a.id).trim();
    if (!aid || seen.has(aid) || ['__proto__', 'constructor', 'prototype'].includes(aid)) continue;
    seen.add(aid);
    const framesRaw = Array.isArray(a.frames) && a.frames.length
      ? a.frames
      : (a.file ? [{ file: a.file, ax: a.ax, ay: a.ay, s: a.s }] : []);
    const frames = framesRaw.slice(0, 512)
      .filter(f => f && f.file)
      .map(f => {
        const sN = numOrNull(f.s);
        const durN = numOrNull(f.dur);
        const refW = Array.isArray(f.refSize) && f.refSize.length >= 2 ? numOrNull(f.refSize[0]) : null;
        const refH = Array.isArray(f.refSize) && f.refSize.length >= 2 ? numOrNull(f.refSize[1]) : null;
        return {
          file: String(f.file).replace(/\\/g, '/'),
          ax: numOrNull(f.ax),
          ay: numOrNull(f.ay),
          s: sN !== null && sN > 0 ? Math.min(20, Math.max(0.01, sN)) : null,
          dur: durN !== null && durN > 0 ? durN : null,
          refSize: (refW !== null && refW > 0 && refH !== null && refH > 0)
            ? [Math.round(refW), Math.round(refH)]
            : null,
          ...(f.noLegacyRef ? { noLegacyRef: true } : {}),
          ...(Number.isFinite(Number(f.proxySize)) && Number(f.proxySize) > 0 ? { proxySize: Math.round(Number(f.proxySize)) } : {}),
          ...(Number.isFinite(Number(f.rot)) && Number(f.rot) ? { rot: Number(f.rot) } : {}),
          ...(f.flipX ? { flipX: true } : {}),
          ...(f.flipY ? { flipY: true } : {})
        };
      });
    if (!frames.length) continue;
    const category = ['idle', 'oneshot', 'trigger'].includes(a.category) ? a.category : 'idle';
    const playback = ['loop', 'pingpong', 'once'].includes(a.playback) ? a.playback : 'loop';
    const frameDur = Number.isFinite(Number(a.frameDur)) && Number(a.frameDur) > 0
      ? Math.min(5, Math.max(0.02, Number(a.frameDur))) : 0.24;
    const dwell = Array.isArray(a.dwell) && a.dwell.length >= 2
      ? [Math.min(3600, Math.max(1, Number(a.dwell[0]) || 8)),
         Math.min(3600, Math.max(2, Number(a.dwell[1]) || 18))]
      : [8, 18];
    const blink = a.blink && typeof a.blink === 'object' && a.blink.mode
      ? { ...a.blink }
      : (a.blink && a.blink.closedFile ? { ...a.blink, mode: 'frame' }
        : (a.blink && typeof a.blink === 'object' && Object.keys(a.blink).length
          // 无 mode 但带 eyeFixed/gap/dur：保留眼框等字段只补 mode，
          // 旧逻辑整段替换，生成器省略 mode 时眨眼与头部判定同时失效
          ? { ...a.blink, mode: category === 'idle' ? 'auto' : 'none' }
          : { mode: category === 'idle' ? 'auto' : 'none' })); // 手动角色默认自动眨眼（眼睛自动检测，检测不到不生效），显式 none/off 予以保留
    const gx = a.grabPoint ? numOrNull(a.grabPoint.x) : null;
    const gy = a.grabPoint ? numOrNull(a.grabPoint.y) : null;
    const grabPoint = (gx !== null && gy !== null) ? { x: gx, y: gy } : null;
    const projectile = a.projectile && a.projectile.file
      ? {
          file: String(a.projectile.file).replace(/\\/g, '/'),
          launchFrame: Math.max(0, Math.min(frames.length - 1, Number(a.projectile.launchFrame) || 0)),
          origin: Array.isArray(a.projectile.origin) && a.projectile.origin.length >= 2
            ? [Number(a.projectile.origin[0]) || 0.3, Number(a.projectile.origin[1]) || 0.3]
            : [0.3, 0.3],
          flyDur: normalizeProjFlyDur(a.projectile.flyDur)
        }
      : null;
    const skinOverrides = (a.skinOverrides && typeof a.skinOverrides === 'object')
      ? JSON.parse(JSON.stringify(a.skinOverrides))
      : null;
    actions.push({
      id: aid,
      label: String(a.label || aid),
      category,
      playback,
      frameDur,
      dwell,
      frames,
      grabPoint,
      blink,
      projectile,
      effects: a.effects && typeof a.effects === 'object' ? { ...a.effects } : {},
      userEdited: !!a.userEdited,
      // legacy 共享编辑显式归属首变体：之后编辑任一变体写入新覆盖，
      // 不再靠「无新覆盖」反推而失效串到全部变体
      legacyVariantId: (typeof a.legacyVariantId === 'string' && a.legacyVariantId)
        ? a.legacyVariantId
        : ((a.userEdited && !Object.values(skinOverrides || {}).some(o => o && o.userEdited)
            && variants[0]) ? variants[0].id : null),
      skinOverrides
    });
  }

  const actionMap = new Map(actions.map(a => [a.id, a]));
  const bindings = {};
  const rawBindings = src.bindings && typeof src.bindings === 'object' ? src.bindings : {};
  for (const slot of BINDING_SLOTS) {
    const target = rawBindings[slot.key];
    if (typeof target === 'string' && target.trim()) {
      bindings[slot.key] = target.trim();
    }
  }
  const defaultAction = (src.defaultAction && actionMap.has(src.defaultAction))
    ? src.defaultAction
    : (bindings.default && actionMap.has(bindings.default))
      ? bindings.default
      : (actions[0] ? actions[0].id : '');
  // defaultAction 与 bindings.default 必须一致：两条回退路径
  // （defaultActionId 读前者、resolveBinding('default') 读后者）曾选不同动作
  if (defaultAction) bindings.default = defaultAction;
  // 投掷类动作（扔袜子等）激活后一律循环回第一帧，不停留在最后一帧：
  // 带 projectile 的动作、以及绑定为 remindThrow 的动作，即使清单里写了 once 也改 loop
  for (const a of actions) {
    if (a.projectile || Object.values(a.skinOverrides || {}).some(o => o && o.projectile) || a.id === bindings.remindThrow) a.playback = 'loop';
  }
  const defScaleN = numOrNull(src.defaultScale);

  return {
    schemaVersion: Number(src.schemaVersion) || 1,
    id,
    name,
    author: String(src.author || ''),
    version: String(src.version || '1.0.0'),
    builtin: !!meta.isBuiltin,
    installed: !!(meta.installed || src.installed),
    hasOverride: !!(meta.hasOverride || src.hasOverride),
    overrideFiles: (() => {
      const list = Array.isArray(meta.overrideFiles) ? meta.overrideFiles
        : (Array.isArray(src.override_files) ? src.override_files : null);
      return list ? new Set(list.map(s => String(s).replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase())) : null;
    })(),
    avatar: String(src.avatar || (actions[0] ? actions[0].frames[0].file : '')).replace(/\\/g, '/'),
    defaultScale: defScaleN !== null && defScaleN > 0 ? defScaleN : 0.35,
    defaultAction,
    defaultLoop: Array.isArray(src.defaultLoop)
      ? src.defaultLoop.map(x => String(x || '').trim()).filter(x => actionMap.has(x))
      : null,
    orderUpdatedAt: Number.isFinite(Number(src.orderUpdatedAt)) ? Number(src.orderUpdatedAt) : 0,
    canvas: {
      width, height, anchorX, anchorY, headTopY, feetY,
      ...(effHN !== null && effHN > 0 ? { effectiveH: Math.round(effHN) } : {}),
      ...(effWN !== null && effWN > 0 ? { effectiveW: Math.round(effWN) } : {})
    },
    variants,
    bindings,
    // 角色包自带互动台词（可选）：用户在设置里改过则以用户为准
    interactLines: normalizeInteractLines(src.interactLines),
    actions,
    actionMap,
    rev: meta.rev || src.rev || 0,
    baseUrl: meta.baseUrl || src.baseUrl || '',
    blobMap: meta.blobMap || src.blobMap || null,
    rawFileMap: meta.rawFileMap || src.rawFileMap || null,
    raw: src
  };
}

export const BUILTIN_DAZHUANG = normalizeManifest(buildBuiltinDazhuangRaw(), { id: 'dazhuang', isBuiltin: true });

// 三个基础动作（拎起拖拽/抛出飞行/落地翻滚）不再另行内置一份参数：
// 运行时直接从当前内置角色「白内 · 光脚」变体的有效参数派生——
// 帧锚点/显示尺寸/抓点/微动/眨眼/停留与内置光脚版始终一致，
// 内置光脚版日后调整时新角色/皮肤自动跟随，无需同步第二份硬编码。
// 有效参数口径与引擎、角色助手一致：skinOverrides[光脚] 优先，
// 其次 config 按皮肤表，最后动作共享基础值；派生结果扁平化为
// 单变体动作（无 skinOverrides），可直接写入新角色清单。
export const BASE3_VARIANT_ID = 'summer_barefoot';
export const BASE3_SLOTS = ['drag', 'throwFly', 'throwLand'];

export function deriveBuiltinBarefootBaseActions() {
  const variant = BUILTIN_DAZHUANG.variants.find(v => v.id === BASE3_VARIANT_ID)
    || { id: BASE3_VARIANT_ID, dir: SKIN_DIRS[BASE3_VARIANT_ID] || '' };
  const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const out = [];
  for (const slot of BASE3_SLOTS) {
    const actId = BUILTIN_DAZHUANG.bindings[slot];
    const act = actId ? BUILTIN_DAZHUANG.actionMap.get(actId) : null;
    if (!act || !act.frames.length) continue;
    const ov = (act.skinOverrides && act.skinOverrides[BASE3_VARIANT_ID]) || null;
    const isLegacyShared = !!act.legacyVariantId
      || (!!act.userEdited
        && !Object.values(act.skinOverrides || {}).some(o => o && o.userEdited));
    const tablePose = (!isLegacyShared && POSE_LAYOUT_BY_SKIN[act.id])
      ? POSE_LAYOUT_BY_SKIN[act.id][BASE3_VARIANT_ID] : null;
    const frames = act.frames.map((f, fi) => {
      const frameOv = fi === 0 ? ov
        : (ov && Array.isArray(ov.frames) ? ov.frames[fi] : null);
      const merged = { ...f, ...(fi === 0 && tablePose ? tablePose : {}) };
      if (frameOv && typeof frameOv === 'object') {
        for (const k of ['file', 'ax', 'ay', 's', 'rot', 'flipX', 'flipY', 'dur',
          'refSize', 'noLegacyRef', 'proxySize']) {
          if (k in frameOv) merged[k] = clone(frameOv[k]);
        }
      }
      return merged;
    });
    const blink = (ov && ov.blink && typeof ov.blink === 'object')
      ? { ...clone(act.blink || {}), ...clone(ov.blink) }
      : clone(act.blink || {});
    delete blink.userEdited;
    if (blink.mode === 'off' || blink.mode === 'none') {
      // 光脚版关闭眨眼时眼位表不生效；扁平派生不携带基础动作的眼位，
      // 避免新角色日后开启眨眼时误用另一坐标系的眼框
      delete blink.eyeFixed;
      delete blink.eyeCoarse;
      delete blink.eyeFixedList;
      delete blink.eyeCoarseList;
      delete blink.frameKeys;
    }
    const effects = clone(act.effects || {});
    const ovMicro = (ov && ov.microMotion && typeof ov.microMotion === 'object')
      ? ov.microMotion : null;
    if (ovMicro) {
      effects.microMotion = clone(ovMicro);
    } else if (!effects.microMotion || !Array.isArray(effects.microMotion.regions)
      || !effects.microMotion.regions.length) {
      const tableMicro = (!isLegacyShared && MICRO_MOTION_BY_SKIN[act.id])
        ? MICRO_MOTION_BY_SKIN[act.id][BASE3_VARIANT_ID] : null;
      if (tableMicro) effects.microMotion = clone(tableMicro);
    }
    const grabPoint = (ov && 'grabPoint' in ov)
      ? clone(ov.grabPoint || null)
      : (act.id === 'struggle' && !isLegacyShared
        ? clone(STRUGGLE_GRAB_BY_SKIN[BASE3_VARIANT_ID] || act.grabPoint)
        : clone(act.grabPoint || null));
    const projectile = (ov && 'projectile' in ov)
      ? clone(ov.projectile || null)
      : clone(act.projectile || null);
    const f0 = frames[0];
    const w = Number(f0.proxySize) > 0 ? Number(f0.proxySize)
      : (Array.isArray(f0.refSize) ? Number(f0.refSize[0]) : 0);
    const h = Number(f0.proxySize) > 0 ? Number(f0.proxySize)
      : (Array.isArray(f0.refSize) ? Number(f0.refSize[1]) : 0);
    out.push({
      slot,
      variantId: BASE3_VARIANT_ID,
      variantName: variant.name || BASE3_VARIANT_ID,
      // 内置素材源路径（相对 src/），供角色助手复制图片字节
      src: `assets/${variant.dir}/${f0.file}`,
      frameSrcs: frames.map(f => `assets/${variant.dir}/${f.file}`),
      w,
      h,
      action: {
        id: act.id,
        label: act.label,
        category: act.category,
        playback: act.playback,
        frameDur: act.frameDur,
        dwell: clone(act.dwell),
        frames,
        grabPoint,
        blink,
        projectile,
        effects,
        userEdited: true
      }
    });
  }
  return out;
}

function encodeRelPath(rel) {
  return String(rel || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('/')
    .filter(seg => seg && seg !== '.')
    .map(seg => {
      try { return encodeURIComponent(decodeURIComponent(seg)); } catch (_) { return encodeURIComponent(seg); }
    })
    .join('/');
}

function joinUrl(base, rel) {
  const cleanRel = encodeRelPath(rel);
  if (!cleanRel) return base;
  if (base.endsWith('/')) return base + cleanRel;
  return base + '/' + cleanRel;
}

function appendRev(url, rev) {
  if (!rev || url.startsWith('blob:') || url.startsWith('data:')) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}v=${rev}`;
}

// 抠图/编辑会把帧文件改名为 .png 并写进共享清单,但只有被编辑的变体目录里
// 有这张 .png,其余变体仍是原 .webp;反之还原后清单回到 .webp、覆盖目录
// 里可能只剩 .png。解析时把同名异扩展名作为回退候选,避免图片整张丢失。
function swappedExtRels(rel) {
  const out = [];
  const m = String(rel || '').match(/^(.*)\.(png|webp|jpe?g|gif)$/i);
  if (!m) return out;
  const stem = m[1];
  const ext = m[2].toLowerCase();
  const alts = ext === 'png' ? ['webp', 'jpg', 'jpeg', 'gif']
    : ext === 'webp' ? ['png', 'jpg', 'jpeg', 'gif']
    : (ext === 'jpg' || ext === 'jpeg') ? ['png', 'webp', 'gif']
    : ['webp', 'png'];
  for (const e of alts) out.push(`${stem}.${e}`);
  return out;
}

export function resolveAssetUrls(charSpec, variantId, relFile, opts = {}) {
  if (!relFile) return [];
  const clean = String(relFile).replace(/\\/g, '/').replace(/^\/+/, '');
  if (/^(https?:|blob:|data:)/i.test(clean)) return [clean];

  const ovSet = charSpec && charSpec.overrideFiles instanceof Set ? charSpec.overrideFiles : null;
  const ovHas = r => !ovSet || ovSet.has(String(r).replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase());

  // 内置大壮使用九套 WebP 服装目录；若存在本地覆盖保存（hasOverride / installed），
  // 按 精确覆盖 -> 精确内置 -> 换扩展名覆盖 -> 换扩展名内置 顺序解析，避免无谓 404 请求
  if (charSpec && charSpec.builtin && charSpec.id === 'dazhuang') {
    const assetRoot = opts.assetRoot || 'assets';
    const dir = SKIN_DIRS[variantId] || SKIN_DIRS[DEFAULT_SKIN];
    const out = [];
    const swapped = swappedExtRels(clean);
    if (charSpec.blobMap instanceof Map) {
      const cands = [dir ? `${dir}/${clean}` : clean, clean];
      for (const sw of swapped) cands.push(dir ? `${dir}/${sw}` : sw, sw);
      for (const c of cands) {
        const hit = charSpec.blobMap.get(c) || charSpec.blobMap.get(c.toLowerCase());
        if (hit && !out.includes(hit)) out.push(hit);
      }
    }
    const base = opts.baseUrl || charSpec.baseUrl
      || `${bridge.charProtocolBase()}/${encodeURIComponent(charSpec.id)}`;
    const hasOv = !!(charSpec.hasOverride || charSpec.installed);
    if (hasOv) {
      for (const c of [dir ? `${dir}/${clean}` : clean, clean]) {
        if (!ovHas(c)) continue;
        const u = appendRev(joinUrl(base, c), charSpec.rev);
        if (!out.includes(u)) out.push(u);
      }
    }
    const bundled = joinUrl(assetRoot, dir ? `${dir}/${clean}` : clean);
    if (!out.includes(bundled)) out.push(bundled);
    if (!clean.includes('/')) {
      const bundledRoot = joinUrl(assetRoot, clean);
      if (!out.includes(bundledRoot)) out.push(bundledRoot);
    }
    if (hasOv) {
      for (const sw of swapped) {
        for (const c of [dir ? `${dir}/${sw}` : sw, sw]) {
          if (!ovHas(c)) continue;
          const u = appendRev(joinUrl(base, c), charSpec.rev);
          if (!out.includes(u)) out.push(u);
        }
      }
    }
    for (const sw of swapped) {
      const bundledSwapped = joinUrl(assetRoot, `${dir}/${sw}`);
      if (!out.includes(bundledSwapped)) out.push(bundledSwapped);
    }
    return out;
  }

  const variant = (charSpec.variants || []).find(v => v.id === variantId);
  const vDir = variant && variant.dir ? variant.dir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') : '';
  const fileName = clean.split('/').pop();
  const candidates = [];
  if (vDir) {
    candidates.push(`${vDir}/${clean}`);
    if (fileName !== clean) candidates.push(`${vDir}/${fileName}`);
  }
  candidates.push(clean);
  if (fileName !== clean) candidates.push(fileName);
  for (const swapped of swappedExtRels(clean)) {
    const swappedName = swapped.split('/').pop();
    if (vDir) {
      candidates.push(`${vDir}/${swapped}`);
      if (swappedName !== swapped) candidates.push(`${vDir}/${swappedName}`);
    }
    candidates.push(swapped);
    if (swappedName !== swapped) candidates.push(swappedName);
  }

  // 浏览器本地文件 / ZIP 导入场景：优先查 blobMap
  if (charSpec.blobMap instanceof Map) {
    const out = [];
    for (const c of candidates) {
      const hit = charSpec.blobMap.get(c) || charSpec.blobMap.get(c.toLowerCase());
      if (hit && !out.includes(hit)) out.push(hit);
    }
    if (!out.length && fileName) {
      const lowName = fileName.toLowerCase();
      for (const [k, url] of charSpec.blobMap.entries()) {
        if (k.split('/').pop().toLowerCase() === lowName && !out.includes(url)) {
          out.push(url);
        }
      }
    }
    if (out.length) return out;
  }

  const base = opts.baseUrl || charSpec.baseUrl
    || `${bridge.charProtocolBase()}/${encodeURIComponent(charSpec.id)}`;
  const dedup = [];
  const hasFileIndex = !!(ovSet && ovSet.size > 0);
  for (const c of candidates) {
    if (hasFileIndex && !ovHas(c)) continue;
    const u = appendRev(joinUrl(base, c), charSpec.rev);
    if (!dedup.includes(u)) dedup.push(u);
  }
  if (!dedup.length) {
    for (const c of candidates) {
      const u = appendRev(joinUrl(base, c), charSpec.rev);
      if (!dedup.includes(u)) dedup.push(u);
    }
  }
  return dedup;
}

export function resolveAvatarUrls(charSpec, variantId, opts = {}) {
  if (!charSpec) return ['assets/avatar_shy.webp'];
  if (charSpec.builtin && charSpec.id === 'dazhuang') {
    const list = resolveAssetUrls(charSpec, variantId || DEFAULT_SKIN, 'e444b9ae.webp', opts);
    list.push(joinUrl(opts.assetRoot || 'assets', 'avatar_shy.webp'));
    return list;
  }
  const out = [];
  const pushAll = rel => {
    if (!rel) return;
    for (const u of resolveAssetUrls(charSpec, variantId, rel, opts)) {
      if (u && !out.includes(u)) out.push(u);
    }
  };
  const variant = (charSpec.variants || []).find(v => v.id === variantId);
  if (variant && variant.avatar) pushAll(variant.avatar);
  const defAct = (charSpec.actionMap && charSpec.defaultAction && charSpec.actionMap.get(charSpec.defaultAction))
    || (charSpec.actions && charSpec.actions[0]);
  if (defAct && defAct.frames && defAct.frames[0]) {
    // 多变体角色优先取各变体目录内默认动作首帧，防止导出的根目录 avatar_shy.webp 把所有变体显示成同一张默认皮肤
    if (charSpec.variants && charSpec.variants.length > 1) {
      const vDir = variant && variant.dir ? String(variant.dir).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') : '';
      const defFile = defAct.frames[0].file;
      if (vDir) {
        const urls = resolveAssetUrls(charSpec, variantId, defFile, opts);
        for (const u of urls) {
          if (u && !out.includes(u)) out.push(u);
        }
      } else {
        pushAll(defFile);
      }
    } else {
      pushAll(charSpec.avatar);
      pushAll(defAct.frames[0].file);
    }
  }
  pushAll(charSpec.avatar);
  if (defAct && defAct.frames && defAct.frames[0]) {
    pushAll(defAct.frames[0].file);
  }
  if (charSpec.actions) {
    for (const a of charSpec.actions) {
      if (a.frames && a.frames[0]) {
        pushAll(a.frames[0].file);
        if (out.length >= 6) break;
      }
    }
  }
  return out;
}

export function resolveAvatarUrl(charSpec, variantId, opts = {}) {
  return resolveAvatarUrls(charSpec, variantId, opts)[0] || '';
}

// 冻结参考高度盖章口径：以盖章时刻默认动作的非透明包围盒高 × 当时显示尺寸 s
// 为基线（与引擎旧实测标尺等值，盖章瞬间桌宠大小不变）；此后任意动作设为
// 默认待机再调 s，标尺都不再跟随 s 涨缩，桌宠大小同步变化。
export function effectiveRefHFromBounds(boundsH, s, canvas) {
  const bh = Number(boundsH), sv = Number(s);
  if (Number.isFinite(bh) && bh > 0 && Number.isFinite(sv) && sv > 0) {
    return Math.max(1, Math.round(bh * sv));
  }
  return fallbackEffectiveRefH(canvas);
}

export function fallbackEffectiveRefH(canvas) {
  const c = canvas || {};
  const head = Number(c.headTopY), feet = Number(c.feetY);
  if (Number.isFinite(head) && Number.isFinite(feet) && feet > head + 10) {
    return Math.round(feet - head);
  }
  const h = Number(c.height ?? c.H);
  return Math.max(1, Math.round((Number.isFinite(h) && h > 0 ? h : 712) * 0.76));
}

export function isTriggerAction(charSpec, key) {
  if (charSpec && charSpec.actionMap) {
    const act = charSpec.actionMap.get(key);
    if (act) return act.category === 'trigger';
  }
  return NO_LOOP.includes(key);
}

export function actionDisplayLabel(charSpec, key) {
  if (charSpec && charSpec.actionMap) {
    const act = charSpec.actionMap.get(key);
    if (act && act.label) return act.label;
  }
  const hit = ACTIONS.find(a => a[0] === key);
  return hit ? hit[1] : key;
}

export class CharacterRegistry {
  constructor() {
    this.map = new Map();
    this.errors = [];
    this.map.set(BUILTIN_DAZHUANG.id, BUILTIN_DAZHUANG);
  }

  async refresh() {
    const nextMap = new Map([[BUILTIN_DAZHUANG.id, BUILTIN_DAZHUANG]]);
    const nextErrors = [];
    try {
      const entries = await bridge.listCharacters();
      if (Array.isArray(entries)) {
        for (const item of entries) {
          if (!item || !item.id) continue;
          if (item.id === 'dazhuang') {
            if (!item.error && item.manifest) {
              const spec = normalizeManifest(item.manifest, {
                id: 'dazhuang',
                rev: item.rev || 0,
                installed: true,
                isBuiltin: true,
                hasOverride: true,
                overrideFiles: Array.isArray(item.override_files) ? item.override_files : []
              });
              if (spec.actions.length) {
                nextMap.set('dazhuang', spec);
              }
            }
            continue;
          }
          if (item.error || !item.manifest) {
            nextErrors.push({ id: item.id, error: item.error || '清单无效' });
            continue;
          }
          const spec = normalizeManifest(item.manifest, {
            id: item.id,
            rev: item.rev || 0,
            installed: true,
            overrideFiles: Array.isArray(item.override_files) ? item.override_files : []
          });
          if (spec.actions.length) {
            nextMap.set(spec.id, spec);
          } else {
            nextErrors.push({ id: item.id, error: '没有有效动作素材' });
          }
        }
      }
      this.map = nextMap;
      this.errors = nextErrors;
    } catch (e) {
      console.error('listCharacters failed', e);
    }
    return this;
  }

  list() {
    return Array.from(this.map.values());
  }

  get(id) {
    return this.map.get(id) || BUILTIN_DAZHUANG;
  }
}
