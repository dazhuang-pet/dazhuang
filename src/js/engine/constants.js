// 渲染引擎共享常量（engine / micro_motion / effects 共用）

// 动作切换短交叉淡化 150ms：配合各动作体型校正，减少忽大忽小的跳变感；时长短不叠出明显残影
export const SWITCH_FADE = 0.15;
export const LEG_PERIOD = 3.4;
export const LEG_SWING = 0.06;
export const FX_DUR = 0.55;
export const HAND_TAP_DUR = 0.18;
export const DEFAULT_HAND_BOX_L = [0.205, 0.44, 0.440, 0.605];
export const DEFAULT_HAND_BOX_R = [0.590, 0.43, 0.855, 0.605];
export const DEFAULT_SHY_CHEEK = [[0.545, 0.325, 0.058], [0.695, 0.320, 0.050]];
export const SCRATCH_GAP = [1.8, 3.2];
export const SCRATCH_DUR = 1.0;
// 真人每分钟眨眼 15~20 次，对应 3.0~7.5s 的随机间隔
export const BLINK_GAP = [2.0, 6.0]; // 真人约10~20次/分，随机间隔
// 单次眨眼总时长：配合 blinkCurve 半闭过渡，闭眼图 alpha>=0.5 的显示时长约 0.65 倍总时长，
// 下限 0.22s 保证闭眼至少显示约 140ms，不再闪一下就没
export const BLINK_DUR = [0.22, 0.34];
// 打字时也不该每敲一下眨一次：两次眨眼之间至少隔这么久
export const BLINK_TYPING_GAP = 2.6;
export const KEY_ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
export const KEY_INDENT = [0.0, 0.28, 0.72];
export const MAX_BUBBLES = 6;
export const MAX_NOTES = 24;
export const MAX_FX = 24;
export const BUBBLE_LIFE = 1.15;
export const NOTE_LIFE = 2.1;
export const NOTE_GLYPHS = ['♪', '♫', '♩', '♬'];
export const NOTE_COLORS = ['#ffbe54', '#ff9478', '#74c0ff'];
export const NOTE_SPOTS = [[0.250, 0.200], [0.195, 0.100], [0.325, 0.045],
  [0.675, 0.045], [0.805, 0.100], [0.750, 0.200]];

export const FONT_STACK = '"Microsoft YaHei UI","Microsoft YaHei","PingFang SC","Hiragino Sans GB","Noto Sans SC",sans-serif';
// 举牌作为日常动作显示时（非提醒触发）双手之间牌面轮换的温馨文案
export const SIGN_PHRASES = [
  '大壮最爱主人了', '主人今天辛苦啦', '记得喝水哦', '大壮陪着你',
  '主人最棒了', '休息一下眼睛吧', '今天也要开心呀', '大壮给你加油'
];
export const SIGN_PHRASE_DUR = 5;

