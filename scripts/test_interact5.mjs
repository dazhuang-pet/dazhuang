// 回归测试：interact.5 第二轮面板调整（2026-12-24 kaiwen 08:45 清单）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const look = read('src/js/panel/page_look.js');
const interact = read('src/js/panel/page_interact.js');
const setup = read('src/js/panel/page_setup.js');
const help = read('src/js/panel/page_help.js');
const store = read('src/js/panel/store.js');
const css = read('src/css/panel.css');
const config = read('src/js/config.js');

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('ok -', name); };

function luminanceRgb(r, g, b) {
  const f = v => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
const contrastRgb = (a, b) => {
  const [l1, l2] = [luminanceRgb(...a), luminanceRgb(...b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
};

// 1 设置页去掉桌面右键召唤，配置键保留兼容
test('设置页无桌面右键召唤行，帮助同步删除，配置键保留', () => {
  assert.ok(!setup.includes('桌面右键召唤大壮'));
  assert.ok(!setup.includes("switchHtml(!!p.summon_menu"));
  assert.ok(!help.includes('桌面右键召唤'));
  assert.ok(config.includes('summon_menu'), '旧配置键保留不报错');
});

// 2 键盘监听/听歌检测/剪贴板提醒在交互与显示分组
test('三项归位交互与显示（桌面同组、移动同组）', () => {
  const desktop = setup.slice(setup.indexOf('右键菜单'));
  const grp = 0; // 切片起点即桌面「交互与显示」分组首行
  const nextGrp = desktop.indexOf('快捷键与截图');
  assert.ok(nextGrp > grp);
  for (const k of ['键盘监听', '听歌检测', '剪贴板提醒']) {
    const i = desktop.indexOf(k);
    assert.ok(i > grp && i < nextGrp, `${k} 应在交互与显示分组内`);
  }
  assert.ok(!setup.includes('陪伴与趣味互动'));
  const mobile = setup.slice(0, setup.indexOf('右键菜单'));
  const mGrp = mobile.indexOf('交互与显示');
  assert.ok(mGrp > 0);
  for (const k of ['剪贴板提醒', '听歌检测']) {
    assert.ok(mobile.indexOf(k) > mGrp, `移动端 ${k} 应在交互与显示`);
  }
});

// 3+4 统计在概览下方、玩法说明最下方
test('互动页顺序：互动统计→开关→阈值→台词→动作映射→玩法说明（interact.6 去概览）', () => {
  const order = ['>互动统计<', '>开关<', '>阈值<', '>台词自定义<', '>动作映射<', '查看玩法说明']
    .map(k => interact.indexOf(k));
  assert.ok(order.every((v, i) => v > 0 && (i === 0 || v > order[i - 1])),
    JSON.stringify(order));
});

// 5 氛围与多只合并到开关
test('无氛围折叠分组，三项并入开关区', () => {
  assert.ok(!interact.includes('<details'));
  assert.ok(!interact.includes('氛围与多只'));
  assert.ok(!css.includes('fold-group'));
  const sw = interact.indexOf('>开关<');
  const thr = interact.indexOf('>阈值<');
  for (const k of ['犯困冒 Z', '围观新建文件夹', '多只大壮</div>', 'inst-seg']) {
    const i = interact.indexOf(k);
    assert.ok(i > sw && i < thr, `${k} 应在开关区内`);
  }
  assert.ok(interact.includes("mobile ? '' :"), '移动端仍只有犯困冒Z');
});

// 6 总开关关时下方禁用
test('总开关关闭时分项/阈值/台词/动作映射 disabled 置灰', () => {
  assert.ok(interact.includes('const off = !c.enabled'));
  assert.ok(interact.includes('data-ia-dep'));
  assert.ok(interact.includes("switchHtml(!!c[k], 'interact:' + k, off)"));
  assert.ok(store.includes('disabled aria-disabled="true"'), 'switchHtml 支持 disabled');
  for (const id of ['ia-warn', 'ia-cry', 'ia-press', 'ia-lines-save', 'ia-lines-reset']) {
    assert.ok(interact.includes(`id="${id}" data-ia-dep`), id);
  }
  assert.ok(interact.includes('id="ia-lines-${cat}" data-ia-dep'));
  assert.ok(interact.includes('id="ia-act-${slot}" data-ia-dep'));
  assert.ok(css.includes('.ia-disabled'));
  // 切换总开关时原地刷新禁用态，值不丢（只切 disabled 不清配置）
  assert.ok(interact.includes("key === 'enabled'"));
  assert.ok(interact.includes("depEl.disabled = !val"));
  assert.ok(interact.includes("removeAttribute('aria-disabled')"));
  // 氛围三项不随总开关禁用
  for (const tag of ["switchHtml(p.zzz !== 0, 'zzz')", "switchHtml(!!p.peek_folder, 'peek_folder')"]) {
    assert.ok(interact.includes(tag), tag);
  }
  assert.ok(!interact.includes("data-ia-dep data-tag=\"zzz\""));
});

// 7 退出按钮颜色 = 删除角色按钮 (.btn.danger)
test('退出按钮与删除角色按钮同色，对比度≥4.5', () => {
  const danger = css.match(/\.btn\.danger \{([^}]*)\}/)[1];
  const quit = css.match(/\.hbtn\.quit-red \{([^}]*)\}/)[1];
  const pick = (s, prop) => s.match(new RegExp(prop + ':\\s*([^;]+);'))[1].trim();
  assert.equal(pick(quit, 'background'), pick(danger, 'background'));
  assert.equal(pick(quit, 'color'), pick(danger, 'color'));
  // rgba(235,76,76,0.12) 叠白底 ≈ (253,234,234)，#b02a2a 字
  const bg = [235, 76, 76].map(v => Math.round(v * 0.12 + 255 * 0.88));
  const ratio = contrastRgb([176, 42, 42], bg);
  assert.ok(ratio >= 4.5, `contrast ${ratio.toFixed(2)}`);
  console.log(`   退出/删除按钮对比度 ${ratio.toFixed(2)}:1`);
});

// 8 删角色：无卡片✕，选中导入角色才出删除按钮（桌面/移动一致）
test('角色卡片无✕，选中非内置才出现删除当前角色按钮', () => {
  assert.ok(!look.includes('char-del'));
  assert.ok(!look.includes('data-del-char'));
  assert.ok(!css.includes('.char-del'));
  const delBtns = look.match(/btn danger" id="btn-del-char">删除当前角色/g) || [];
  assert.equal(delBtns.length, 2, '桌面+移动各一处');
  assert.ok(look.includes("!PS.activeChar.builtin ? '<button class=\"btn\" id=\"btn-rename-char\">"));
  assert.ok(help.includes('删除当前角色'));
  assert.ok(!help.includes('卡片右上角'));
  // 二次确认/先切回/失败不半删保留
  assert.ok(look.includes('不可恢复'));
  assert.ok(look.indexOf("PS.cfg.pet.character = 'dazhuang'")
    < look.indexOf('await bridge.deleteCharacter(delId)'));
});

console.log(`\ninteract5: ${passed} passed`);
