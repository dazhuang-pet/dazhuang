// 悬停害羞移除回归：停留 2s+ 不再切害羞挠头；绑定槽位/素材保留；互动手势不受影响
import assert from 'node:assert';
import fs from 'node:fs';
const main = fs.readFileSync(new URL('../src/js/pet/main.js', import.meta.url), 'utf8');
const help = fs.readFileSync(new URL('../src/js/panel/page_help.js', import.meta.url), 'utf8');
const character = fs.readFileSync(new URL('../src/js/character.js', import.meta.url), 'utf8');
const interact = fs.readFileSync(new URL('../src/js/pet/interact.js', import.meta.url), 'utf8');
assert.ok(!main.includes('t - S.hoverT0 >= HOVER_DELAY'), '悬停 2s 触发块已移除');
assert.ok(!main.includes('S.shyActive = true'), '不再置 shyActive');
assert.ok(!help.includes('悬停角色约 2 秒'), '帮助文案已同步');
assert.ok(character.includes("hover: 'shy'"), 'hover 绑定槽位保留兼容');
assert.ok(character.includes("pet: 'shy'"), '摸头害羞映射保留');
assert.ok(interact.includes('interactReleaseSuppressDragIfFar'), '拖拽抑制释放保留');
console.log('test_hover_shy_removed: 6 assertions passed');
