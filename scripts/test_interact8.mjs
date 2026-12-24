import assert from 'node:assert';
import fs from 'node:fs';
const html = fs.readFileSync('src/calibrator.html','utf8');
const fx = fs.readFileSync('src/js/shared/micro_fx.js','utf8');
const au = fs.readFileSync('src/js/calibrator/actions_ui.js','utf8');
const main = fs.readFileSync('src/js/calibrator/main.js','utf8');
// 五页签顺序
const order = ['modeAnchor','modeGrab','modeEyes','modeMicro','modeFx'].map(id=>html.indexOf(`id="${id}"`));
assert.ok(order.every((v,i)=>v>=0 && (i===0||v>order[i-1])), 'tabs order');
assert.match(html, /role="tablist"/); assert.match(html, /id="modeFx"[^>]*role="tab"/);
// 微动前四项
assert.match(au, /MICRO_TAB_MODES = \['sway', 'nod', 'rotate', 'breath'\]/);
assert.match(fx, /MICRO_DEFORM_MODES = \['sway', 'nod', 'rotate', 'breath'\]/);
// 特效含其余+冒爱心/点击出汗
for (const m of ['scratch','zzz','dizzy','typingBubbles','notes','dust','board','hearts','sweat'])
  assert.ok(html.includes(`value="${m}"`), m);
assert.match(fx, /hearts: '冒爱心'/); assert.match(fx, /sweat: '点击出汗'/);
assert.match(main, /modeFx.*setEditMode\('fx'\)/);
assert.match(main, /drag\.mode === 'fx'/);
// 保存结构不变：仍写 reg.mode 同一字段
const geo = fs.readFileSync('src/js/calibrator/geometry.js','utf8');
assert.match(geo, /reg\.mode = \$\('microMode'\)\.value/);
console.log('interact8 ok');
