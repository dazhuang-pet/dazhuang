// 回归测试：interact.6 第三轮反馈（2026-12-24 kaiwen 09:13）
// 1 任务栏下沉/拖拽越界钳制 2 去陪伴概览 3 隐藏联动面板/助手 4 去圆头像
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { clampPetPosition, normalizeSavedPos } from '../src/js/shared/bounds.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const interact = read('src/js/panel/page_interact.js');
const help = read('src/js/panel/page_help.js');
const store = read('src/js/panel/store.js');
const main = read('src/js/pet/main.js');
const physics = read('src/js/pet/physics.js');
const geometry = read('src/js/pet/geometry.js');
const lib = read('src-tauri/src/lib.rs');
const actions = read('src/js/panel/page_actions.js');
const look = read('src/js/panel/page_look.js');

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('ok -', name); };

// 模拟：1920x1080，任务栏 48 物理px，工作区底边 1032；锚点偏移 300*scale
const mon = scale => [{
  x: 0, y: 0, w: 1920, h: 1080,
  work_x: 0, work_y: 0, work_w: 1920, work_h: 1032, scale, primary: true
}];
const off = scale => m => {
  const s = (m && m.scale) || scale;
  return {
    anchorX: 100 * s, anchorY: 300 * s, headY: 80 * s,
    bodyL: 30 * s, bodyR: 170 * s, needW: 60 * s
  };
};

test('坐在任务栏上（锚点贴工作区底边）重启恢复不下沉', () => {
  for (const s of [1, 1.25, 1.5]) {
    const y = 1032 - 300 * s;
    const [nx, ny] = clampPetPosition(1500, y, mon(s), off(s));
    assert.equal(ny, Math.round(y), `scale=${s} 坐姿应原样保留`);
    assert.equal(nx, 1500);
  }
});

test('已沉到任务栏下方的位置恢复时钳回底边', () => {
  const [nx, ny] = clampPetPosition(1500, 900, mon(1), off(1));
  assert.equal(ny, 1032 - 300);
  assert.equal(nx, 1500);
});

test('拖拽拉到屏幕下方也钳在工作区底边', () => {
  const [, ny] = clampPetPosition(800, 5000, mon(1.5), off(1.5));
  assert.equal(ny + 300 * 1.5, 1032);
});

test('任务栏在顶部/侧边时按 work area 通用钳制', () => {
  const topBar = [{ x: 0, y: 0, w: 1920, h: 1080, work_x: 0, work_y: 48, work_w: 1920, work_h: 1032, scale: 1 }];
  const [, ny] = clampPetPosition(800, -200, topBar, off(1));
  assert.ok(ny + 80 >= 48, '头顶不进顶部任务栏');
  const leftBar = [{ x: 0, y: 0, w: 1920, h: 1080, work_x: 64, work_y: 0, work_w: 1856, work_h: 1080, scale: 1 }];
  const [nx] = clampPetPosition(-500, 400, leftBar, off(1));
  assert.ok(nx + 170 >= 64 + 60, '本体露出量够');
});

test('大尺寸人物比工作区高时锚点不被头顶约束压进任务栏', () => {
  const tall = m => ({ anchorX: 100, anchorY: 1200, headY: 0, bodyL: 30, bodyR: 170, needW: 60 });
  const [, ny] = clampPetPosition(800, 0, mon(1), tall);
  assert.equal(ny + 1200, 1032, '锚点贴底边优先');
});

test('坐标保存/恢复往返不漂移（DPI 125%/150%，多次重启幂等）', () => {
  for (const s of [1.25, 1.5]) {
    let [x, y] = clampPetPosition(1500, 1032 - 300 * s, mon(s), off(s));
    for (let i = 0; i < 5; i++) {
      [x, y] = normalizeSavedPos(x, y); // 落盘
      [x, y] = clampPetPosition(x, y, mon(s), off(s)); // 重启恢复
    }
    assert.equal(y, Math.round(1032 - 300 * s), `scale=${s} 五次重启不下沉`);
  }
});

test('启动恢复/布局轮询/改设置/松手都走钳制', () => {
  assert.ok(main.includes('boot: clamp into work area'), '启动恢复钳制');
  assert.ok((main.match(/clampToVisibleMonitors\(S\.x, S\.y/g) || []).length >= 2,
    '布局轮询与改设置后钳制');
  assert.ok(physics.includes('松手收起旋转留白后布局变了'), '松手复钳');
  assert.ok(physics.includes('r.y <= workBottom + 2'), '窗口吸附不吸到工作区底边以下');
  assert.ok(geometry.includes('clampPetPosition'), 'geometry 走纯函数钳制');
});

test('陪伴概览去掉，今日陪伴/敲键/摸头并入互动统计且在最上', () => {
  assert.ok(!interact.includes('陪伴概览'));
  assert.ok(!help.includes('陪伴概览'));
  const stat = interact.indexOf('>互动统计<');
  const sw = interact.indexOf('>开关<');
  assert.ok(stat > 0 && stat < sw, '统计在开关上方');
  for (const k of ['今日陪伴', '敲键次数', '摸头次数', '戳过', '戳哭过']) {
    const i = interact.indexOf(k);
    assert.ok(i > stat && i < sw, `${k} 应在互动统计内`);
  }
  assert.ok(interact.indexOf('查看玩法说明') > interact.indexOf('>动作映射<'),
    '玩法说明仍在最下方');
});

test('隐藏桌宠连面板与角色助手一并隐藏，显示按原状态恢复', () => {
  assert.ok(lib.includes('panel_hidden_with_pet'));
  assert.ok(lib.includes('calibrator_hidden_with_pet'));
  const fn = lib.slice(lib.indexOf('fn set_pets_hidden'));
  assert.ok(fn.includes('get_webview_window("panel")'));
  assert.ok(fn.includes('get_webview_window("calibrator")'));
  assert.ok(fn.includes('swap(false'), '恢复后清记录');
  assert.ok(help.includes('设置面板与角色助手一并隐藏'));
});

test('面板页眉角色圆头像去掉', () => {
  assert.ok(!store.includes('class="avatar"'));
  assert.ok(!store.includes('resolveAvatarUrl'));
});

test('动作页添加动作旁恢复角色助手入口，其他位置不加', () => {
  assert.ok(actions.includes('id="btn-open-calibrator">角色助手</button>'));
  assert.ok(actions.indexOf('btn-add-action') < actions.indexOf('btn-open-calibrator'));
  assert.ok(actions.includes('bridge.openCalibrator(PS.activeChar.id)'));
  assert.ok(!/>角色助手</.test(look), '外观页仍无入口');
  assert.ok(help.includes('「角色助手」可打开校准器'));
});

console.log(`\ninteract6: ${passed} passed`);
