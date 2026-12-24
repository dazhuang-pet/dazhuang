// 回归 interact.17：
// 1 桌宠大小数值框与动作间隔时间框样式不一致（少 .input 类、inline 样式漂移）
// 2 惊讶动作点头切回默认：返回目标只在 remain>0 时记录，短停留/到期临界漏记；
//    且 setLoop 每次 apply 踢走一切非轮换动作。修复必须通用——用户自加图片
//    的自定义动作（不在任何内置表/名单）同样恢复原动作。
import assert from 'node:assert';
import fs from 'node:fs';
const read = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.strictEqual(a, b, m); n++; };

// ---- 1 数值框样式统一 ----
const css = read('src/css/panel.css');
const store = read('src/js/panel/store.js');
const pageInteract = read('src/js/panel/page_interact.js');
ok(css.includes('.input.num-inline { width: 72px;'), '行内数值框统一 class');
ok(store.includes('class="input num-inline" type="number" aria-label="桌宠大小数值"'), '大小数值框用 .input 同样式+aria-label');
ok(!store.includes('style="width:62px'), '大小数值框无 inline 漂移样式');
eq((pageInteract.match(/class="input num-inline" type="number"/g) || []).length, 3, '互动阈值三框同 class');
ok(!pageInteract.includes('style="width:72px;text-align:right"'), '互动阈值无 inline 漂移样式');
// 全面板所有 number 输入都带 .input（与动作间隔 g-switch-min 同源样式）
for (const f of ['src/js/panel/store.js', 'src/js/panel/page_actions.js', 'src/js/panel/page_interact.js',
  'src/js/panel/page_look.js', 'src/js/panel/page_setup.js', 'src/js/panel/page_remind.js', 'src/js/panel/page_ring.js']) {
  const src = read(f);
  for (const m of src.matchAll(/<input[^>]*type="number"[^>]*>/g)) {
    ok(/class="input[ "]/.test(m[0]), `${f} number 输入带 .input: ${m[0].slice(0, 60)}`);
  }
}

// ---- 2 戳头恢复：逐类模拟真实 planInteractReturn ----
const { planInteractReturn, headBoxFromEyes, pointInBox } = await import(new URL('../src/js/shared/interact_logic.js', import.meta.url));
// 模拟 playSlot+到期恢复：当前动作 -> 戳头切 blank -> 恢复 act
const pokeSeq = (cur, remain, slot = 'blank') => {
  const plan = planInteractReturn(null, cur, slot, remain);
  return plan ? [cur, slot, plan.act] : [cur, slot];
};
eq(pokeSeq('music', 5).join('>'), 'music>blank>music', '轮换池内动作恢复');
eq(pokeSeq('surprise', 3).join('>'), 'surprise>blank>surprise', '一次性惊讶恢复');
eq(pokeSeq('surprise', 0).join('>'), 'surprise>blank>surprise', '惊讶停留刚到期(remain=0)仍恢复不落默认');
eq(pokeSeq('surprise', -0.4).join('>'), 'surprise>blank>surprise', '惊讶停留已过期被 busy 挡住仍恢复');
eq(pokeSeq('liechin', 2).join('>'), 'liechin>blank>liechin', '侧卧动作恢复');
eq(pokeSeq('sitgrieve', 6).join('>'), 'sitgrieve>blank>sitgrieve', '坐姿类动作恢复');
eq(pokeSeq('glance', 5).join('>'), 'glance>blank>glance', '原动作就是默认时回默认');
// 用户自加图片的自定义动作：id 不在任何内置表/轮换名单，停留短、未勾选轮换
eq(pokeSeq('my_custom_cat_pose_01', 0).join('>'),
  'my_custom_cat_pose_01>blank>my_custom_cat_pose_01', '自加自定义动作(remain=0)恢复原动作');
eq(pokeSeq('user_added_img_20261224', 1.2).join('>'),
  'user_added_img_20261224>blank>user_added_img_20261224', '自加自定义动作恢复原动作');
eq(planInteractReturn(null, 'my_custom_cat_pose_01', 'blank', 0).remain, 4, 'remain 不可用给保底停留');
eq(planInteractReturn(null, 'surprise', 'blank', 1e9).remain, 4, '事件锁定量级 remain 给保底');
// 绑定动作本身：当前就是发呆再戳，不产生返回计划（到期自然轮换）
eq(planInteractReturn(null, 'blank', 'blank', 5), null, '当前即互动动作不记返回');
// 连续互动：戳头 blank 后摸头 shy，仍回最初动作
let plan = planInteractReturn(null, 'surprise', 'blank', 0);
plan = planInteractReturn(plan, 'blank', 'shy', 1.0);
eq(plan.act, 'surprise', '连续互动保留最初返回目标');
eq(plan.played, 'shy', '连续互动更新 played');
// 外部切走后再互动：过期目标作废，以新当前动作为返回目标
plan = planInteractReturn(null, 'glance', 'blank', 5);
plan = planInteractReturn(plan, 'my_custom_cat_pose_01', 'blank', 0);
eq(plan.act, 'my_custom_cat_pose_01', '外部切到自加动作后以它为返回目标，不拽回旧默认');

// 头部命中三类（kaiwen 16:18：有眼框才中招，无眼框没事）
// 有眼框：head=true 走戳头切互动动作，必须恢复原动作
const eyeBox = headBoxFromEyes([[289, 158, 339, 205], [378, 160, 437, 210]], 768, 768);
ok(eyeBox && pointInBox(eyeBox, 363, 180), '有眼框动作头部命中');
eq(pokeSeq('surprise', 0).join('>'), 'surprise>blank>surprise', '有眼框惊讶戳头恢复');
// 无眼框：head=null 走戳身体不切动作，当前动作原样（所以看着没事）
eq(headBoxFromEyes(null, 768, 768), null, '无眼框头部判定为 null');
eq(headBoxFromEyes([], 768, 768), null, '空眼框头部判定为 null');
// 用户自加图加了眼框：头部命中走戳头，同样恢复自加动作
const customBox = headBoxFromEyes([[100, 80, 140, 110], [180, 80, 220, 110]], 426, 525);
ok(customBox && pointInBox(customBox, 160, 95), '自加图眼框头部命中');
eq(pokeSeq('my_custom_cat_pose_01', -0.2).join('>'),
  'my_custom_cat_pose_01>blank>my_custom_cat_pose_01', '自加图加眼框戳头恢复');
// 自定义角色未配 poke 绑定时槽位回退默认动作，恢复目标仍是原动作
eq(planInteractReturn(null, 'my_custom_cat_pose_01', 'glance', 0).act,
  'my_custom_cat_pose_01', 'poke 槽回退默认时恢复目标仍为原动作');

// 源码守卫：interact 走通用计划、无 remain>0 门槛、无内置动作名特判
const interact = read('src/js/pet/interact.js');
ok(interact.includes('planInteractReturn(returnTo, engine.act, act,'), 'playSlot 用通用返回计划');
ok(!interact.includes('remain > 0 && remain < 3600'), '无 remain>0 漏记门槛');
const logic = read('src/js/shared/interact_logic.js');
const planSrc = logic.slice(logic.indexOf('export function planInteractReturn'));
ok(!/surprise|blank|glance|music/.test(planSrc), '返回计划无内置动作名特判（通用）');
// setLoop 只踢刚取消勾选的动作，非轮换动作（预览/互动/恢复/自加未勾选）不被 apply 踢走
const engine = read('src/js/engine/engine.js');
ok(engine.includes('prev.has(this.act) && !this.loopOrder.includes(this.act)'), 'setLoop 只踢刚取消勾选动作');

console.log(`test_interact17_fixes: ${n} assertions passed`);
