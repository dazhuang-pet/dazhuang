// 回归测试：interact.4 面板/互动优化清单（2026-12-24 kaiwen 逐项 + 移动端删角色）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pickDistinct, avoidPool } from '../src/js/shared/inst_dedup.js';
import { remindTimeLabel } from '../src/js/shared/remind_time.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const look = read('src/js/panel/page_look.js');
const actions = read('src/js/panel/page_actions.js');
const interact = read('src/js/panel/page_interact.js');
const setup = read('src/js/panel/page_setup.js');
const remind = read('src/js/panel/page_remind.js');
const help = read('src/js/panel/page_help.js');
const store = read('src/js/panel/store.js');
const css = read('src/css/panel.css');
const bridge = read('src/js/bridge.js');
const remote = read('src/js/shared/remote_import.js');
const petMain = read('src/js/pet/main.js');
const engine = read('src/js/engine/engine.js');
const kotlinStore = read('android/app/src/main/java/com/dazhuang/pet/CharacterStore.kt');
const kotlinBridge = read('android/app/src/main/java/com/dazhuang/pet/PetBridge.kt');
const rust = read('src-tauri/src/lib.rs');

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('ok -', name); };

function luminance(hex) {
  const c = hex.replace('#', '');
  const rgb = [0, 2, 4].map(i => parseInt(c.slice(i, i + 2), 16) / 255)
    .map(v => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}
const contrast = (a, b) => {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
};

// 1 陪伴概览移互动 / 角色助手按钮去掉 / 移动端导入 zip+url
test('陪伴概览已去掉（interact.6），今日陪伴并入互动统计', () => {
  assert.ok(!interact.includes('陪伴概览') && interact.includes('今日陪伴'));
  assert.ok(!look.includes('陪伴概览'));
});
test('角色助手只在动作页添加动作旁一个入口（interact.6 恢复）', () => {
  assert.ok(!/>角色助手</.test(look), '外观页不加');
  assert.ok(actions.includes('id="btn-open-calibrator">角色助手</button>'));
  assert.ok(actions.indexOf('btn-add-action') < actions.indexOf('btn-open-calibrator'),
    '在添加动作旁边');
  assert.ok(actions.includes('bridge.openCalibrator(PS.activeChar.id)'));
});
test('移动端外观页有导入 ZIP 与导入 URL 入口', () => {
  const androidBranch = look.slice(look.indexOf('bridge.isAndroid() ?'));
  assert.ok(androidBranch.includes('btn-imp-zip'));
  assert.ok(androidBranch.includes('btn-imp-url'));
  assert.ok(!look.includes('安卓端仅支持导入 ZIP'));
});
test('URL 导入链路安卓通：inspect 警告 + 原生落盘', () => {
  assert.ok(look.includes('inspectRemoteCharacterUrl'));
  assert.ok(remote.includes('warnings.push'));
  assert.ok(!remote.includes('安卓端暂不支持直接抓取'));
  assert.ok(bridge.includes('PetBridge.saveCharacterAsset'));
  assert.ok(kotlinBridge.includes('fun saveCharacterAsset'));
  assert.ok(kotlinStore.includes('fun saveCharacterAsset'));
  assert.ok(kotlinStore.includes('Base64.decode'));
});

// 2 玩法说明按钮
test('玩法说明改为按钮点击弹窗，无常驻玩法区', () => {
  assert.ok(interact.includes('id="ia-guide-btn"'));
  assert.ok(interact.includes('查看玩法说明'));
  assert.ok(interact.includes("title: '头部互动玩法说明'"));
  assert.ok(!interact.includes('<div class="section-title">玩法说明</div>'));
});

// 3 氛围与多只折叠分组
test('犯困/围观/多只在互动页开关区（interact.5 合并），设置页已移除', () => {
  assert.ok(!interact.includes('<details'));
  assert.ok(!interact.includes('氛围与多只'));
  for (const k of ['zzz', 'peek_folder', 'inst-seg']) assert.ok(interact.includes(k), k);
  for (const k of ['犯困冒 Z', '围观新建文件夹', '多只大壮</div>']) {
    assert.ok(!setup.includes(k), `setup 仍有 ${k}`);
  }
  assert.ok(interact.includes("PS.cfg.pet[tag] = val ? 1 : 0"), '配置键不变');
});

// 4 多只菜单 + 去重
test('右键/圆环不再限主宠，任意一只出菜单', () => {
  assert.ok(!petMain.includes('if (!IS_MAIN) return;\n    if (!S.cfg || !S.cfg.pet.right_click)'));
  assert.ok(!petMain.includes('&& IS_MAIN && bridge.isDesktop() && S.cfg.pet.ring_menu'));
  assert.ok(petMain.includes('点任意一只右键都能出菜单'));
});
test('去重纯逻辑：避开占用、池不够允许重复', () => {
  assert.equal(pickDistinct(['a', 'b', 'c'], new Set(['a']), 'a', 2), 'c');
  assert.equal(pickDistinct(['a', 'b'], new Set(['b']), 'a', 2), 'a');
  assert.equal(pickDistinct(['a'], new Set(['a']), 'a', 2), 'a');
  assert.deepEqual(avoidPool(['a', 'b', 'c'], new Set(['b'])), ['a', 'c']);
  assert.deepEqual(avoidPool(['a'], new Set(['a'])), ['a']);
});
test('生成/轮换/换装去重接线', () => {
  assert.ok(petMain.includes('pickDistinct(variants.map'));
  assert.ok(petMain.includes("cmd: 'inst-peer'"));
  assert.ok(petMain.includes('engine.avoidActions = actions'));
  assert.ok(engine.includes('avoidPool(poolAll, this.avoidActions)'));
});

// 5 提醒文案与时间
test('提醒空状态为投掷物品，用户文案无扔袜子', () => {
  assert.ok(remind.includes('超时会扔投掷物品'));
  for (const src of [remind, help, interact, setup, look]) {
    assert.ok(!src.includes('扔袜子'), '用户文案仍有扔袜子');
    assert.ok(!src.includes('飞袜'));
  }
});
test('提醒列表显示到期时间/倒计时/过期', () => {
  assert.ok(remind.includes('remindTimeLabel'));
  assert.ok(remind.includes('已过期'));
  const now = 1700000000;
  assert.equal(remindTimeLabel(now + 600, false, now).label, '10 分钟后');
  assert.equal(remindTimeLabel(now - 3600, false, now).overdue, true);
  const daily = remindTimeLabel(now - 3600, true, now);
  assert.equal(daily.overdue, false);
  assert.ok(daily.nextDue > now);
});

// 6 退出红按钮 / 标题=角色名 / 托盘名不变
test('退出按钮与删除角色按钮同色（interact.5）', () => {
  assert.ok(store.includes('hbtn quit quit-red'));
  assert.ok(css.includes('.hbtn.quit-red'));
  assert.ok(css.includes('background: rgba(235, 76, 76, 0.12)'));
  assert.ok(contrast('#b02a2a', '#fdeae9') >= 4.5, String(contrast('#b02a2a', '#fdeae9')));
});
test('电脑端面板标题随角色名，托盘/app 名未改', () => {
  assert.ok(store.includes('bridge.setPanelTitle(title)'));
  assert.ok(store.includes('document.title = title'));
  assert.ok(bridge.includes("invoke('set_panel_title'"));
  assert.ok(rust.includes('fn set_panel_title'));
  const conf = read('src-tauri/tauri.conf.json');
  assert.ok(conf.includes('"productName": "DaZhuang"') || conf.includes('大壮'));
});

// 追加：移动端角色删除
test('删角色无卡片✕，选中非内置才出按钮（interact.5）', () => {
  assert.ok(!look.includes('data-del-char'));
  assert.ok(!look.includes('char-del'));
  assert.ok(look.includes('btn danger" id="btn-del-char">删除当前角色'));
});
test('删除二次确认/先切回/失败不半删', () => {
  assert.ok(look.includes('不可恢复'));
  assert.ok(look.includes("PS.cfg.pet.character = 'dazhuang'"));
  const switchIdx = look.indexOf("PS.cfg.pet.character = 'dazhuang'");
  const delIdx = look.indexOf('await bridge.deleteCharacter(delId)');
  assert.ok(switchIdx > 0 && delIdx > switchIdx, '应先切回再删');
  assert.ok(look.includes('删除失败'));
  assert.ok(help.includes('内置「大壮」不可删'));
});

test('圆环单独成页：导航六项、移动端隐藏、配置迁出设置页', () => {
  assert.ok(store.includes("['ring', '圆环']"));
  const order = ['外观', '动作', '互动', '圆环', '提醒', '设置']
    .map(n => store.indexOf(`'${n}'`));
  assert.ok(order.every((v, i) => v > 0 && (i === 0 || v > order[i - 1])), '导航顺序');
  assert.ok(store.includes('visiblePages'));
  assert.ok(store.includes("k !== 'ring' || !bridge.isAndroid()"), '移动端隐藏圆环页');
  assert.ok(store.includes("PS.page = bridge.isAndroid() ? 'setup' : 'ring'"));
  assert.ok(!setup.includes('renderRing') && !setup.includes('ring-section'));
  const ring = read('src/js/panel/page_ring.js');
  for (const k of ['ring_menu', 'ring-add-file', 'ring-add-dir', 'ring-add-url',
    'data-rename', 'data-del', 'data-up', 'data-down', 'ring-reset']) {
    assert.ok(ring.includes(k), `圆环页缺 ${k}`);
  }
  assert.ok(css.includes('.nav button') && css.includes('min-width: 0'));
  assert.ok(help.includes('手机端不显示「圆环」页'));
});

console.log(`\ninteract4: ${passed} passed`);
