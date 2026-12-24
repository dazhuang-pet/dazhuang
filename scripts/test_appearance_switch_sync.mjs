// 回归：外观切换混乱（默认大壮→导入文件夹→导入 zip→三方不一致）
// 根因链：导入时 characters-changed 先于 switchToImported 到达，面板 reload
// 可能在桌宠落盘前回读旧 ini 覆盖刚切换的角色；换角色解码慢 applied 确认
// 超时后基线停在旧角色，切回基线值 diff 为空、桌宠永不切换。
// 修复：身份字段 character/skin 每次保存都下发；switchToImported 等保存确认；
// reload 等保存链稳定；点已选中卡片可重发自愈。
// 另：圆环菜单只许长按身体呼出，头部命中记录与互动开关解耦。
import assert from 'node:assert';
import fs from 'node:fs';
import { snapshotPanelState, diffPanelPatch, mergeBaselineWithPatch } from '../src/js/shared/save_merge.js';

let n = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); n++; };

// ---- 状态序列模拟：默认 -> 导入文件夹 A -> 导入 zip B -> 切回默认 ----
// 面板 cfg / 基线 / 桌宠运行时三方，桌宠只按 patch.pet.character 切换
const mkCfg = character => ({
  pet: { character, skin: 'default', size: 40, scale: 1, loop: [], action_order: [] },
  reminders: [], nextRemindId: 1, ring: [],
});
const cs = { variant: 'default', variant_order: ['default'], hip: 0.5, sock_black: 0, action_dur: {}, action_dwell: {}, action_weight: {} };
let baseline = snapshotPanelState(mkCfg('dazhuang'), cs);
let runtime = 'dazhuang'; // 桌宠实际皮肤
const applyPatch = patch => { if (patch.pet.character) runtime = patch.pet.character; };

// 导入文件夹 A：面板切 A，桌宠解码慢 applied 超时 -> 基线不更新（旧行为）
let patch = diffPanelPatch(baseline, mkCfg('folder_a'), cs, {});
applyPatch(patch);
ok(runtime === 'folder_a', '导入文件夹后运行时切到 A');
// 基线仍停在 dazhuang（超时未 merge）
// 导入 zip B
patch = diffPanelPatch(baseline, mkCfg('zip_b'), cs, {});
applyPatch(patch);
ok(runtime === 'zip_b', '导入 zip 后运行时切到 B');
// 切回默认大壮：旧行为 diff 为空（与基线相同）桌宠停在 B 三方混乱；
// 新行为身份字段必下发，运行时必须切回
patch = diffPanelPatch(baseline, mkCfg('dazhuang'), cs, {});
ok(patch.pet.character === 'dazhuang', '切回基线角色时 patch 仍含 character');
ok(patch.pet.skin === 'default', 'patch 仍含 skin 身份字段');
applyPatch(patch);
ok(runtime === 'dazhuang', '切回默认后运行时=面板选中=配置，三方一致');
// 正常确认路径：merge 基线后无改动保存仍重发身份（幂等自愈）
baseline = mergeBaselineWithPatch(baseline, patch, mkCfg('dazhuang'), cs);
patch = diffPanelPatch(baseline, mkCfg('dazhuang'), cs, {});
ok(patch.pet.character === 'dazhuang' && Object.keys(patch.pet).length === 2,
  '无改动保存只重发 character/skin，不带其他字段');

// ---- 源码守卫 ----
const look = fs.readFileSync(new URL('../src/js/panel/page_look.js', import.meta.url), 'utf8');
const store = fs.readFileSync(new URL('../src/js/panel/store.js', import.meta.url), 'utf8');
const interact = fs.readFileSync(new URL('../src/js/pet/interact.js', import.meta.url), 'utf8');
const main = fs.readFileSync(new URL('../src/js/pet/main.js', import.meta.url), 'utf8');
const help = fs.readFileSync(new URL('../src/js/panel/page_help.js', import.meta.url), 'utf8');

ok(look.includes('await saveNow(); // 等桌宠应用并落盘'), 'switchToImported 等保存确认再渲染选中态');
ok(!look.includes('if (PS.cfg.pet.character === id) return;'), '点已选中角色卡片可重发切换自愈');
ok(!look.includes('if (PS.charState.variant === v) return;'), '点已选中皮肤卡片可重发切换自愈');
ok(store.includes('while (chain !== PS.saveChain)'), 'reload 等保存链稳定再回读 ini');
ok(store.includes('patch.pet.character ? 15000 : 2500'), '换角色保存确认窗放宽到 15s');

// 圆环只许长按身体：头部命中无条件记录，不受互动开关/抑制/额外大壮影响
const downFn = interact.slice(interact.indexOf('export function interactPointerDown'),
  interact.indexOf('export function interactPointerMove'));
ok(downFn.includes('engine.headHitAtClient'), '按下无条件记录头部命中');
ok(!downFn.includes('cfg.enabled'), '头部记录不被互动总开关挡住');
ok(!downFn.includes("allowed('poke')"), '头部记录不被打字/听歌/额外大壮抑制挡住');
ok(main.includes('!interactHeadPress()'), '圆环展开仍以头部按下为门控（身体才呼出）');
ok(help.includes('长按身体部分不动 3 秒左右呼出'), '帮助文案同步长按身体呼出圆环');

console.log(`test_appearance_switch_sync: ${n} assertions passed`);
