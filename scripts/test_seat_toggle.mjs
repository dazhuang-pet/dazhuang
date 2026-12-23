// 坐姿（任务栏）下反复勾选/取消动作：不下挪、不卡死的逻辑模拟检查。
// 运行：node scripts/test_seat_toggle.mjs
// 背景：面板勾选动作走 save() -> panel-cmd apply -> petmain applyConfig。
// 旧实现每次 apply 都 maybeSnapEdge(true) 强制贴边偷看（snap_edge 开时），
// 坐在任务栏上勾一个动作就被底边偷看往下挪、dwell 锁 1e9 像卡死；
// 面板期间积攒的过期 taskbar seat 关面板后还会把人拽落；且每次勾选都
// registry.refresh + 全套原生副作用（热键/自启/右键菜单/set_instances）。
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(join(root, 'src/js/pet/main.js'), 'utf8').replace(/\r\n/g, '\n');
const mirror = readFileSync(
  join(root, 'android/app/src/main/assets/pet/js/pet/main.js'), 'utf8').replace(/\r\n/g, '\n');

// ---- 静态守卫：src 与 Android 镜像逐字一致，修复点都在，旧无条件路径不在 ----
assert.strictEqual(src, mirror, 'src 与 Android 镜像 petmain.js 必须逐字一致');
assert.ok(src.includes('snapEdgeChanged && snapEdgeOn'),
  '强制偷看必须只在 snap_edge 切换时触发');
assert.ok(!/else if \(pet\.snap_edge && !S\.peek/.test(src),
  '旧的每次 apply 无条件 maybeSnapEdge(true) 必须消失');
assert.ok(src.includes('if (!S.seat || S.seat.is_taskbar) {\n      S.seatDirty = false;\n    }') && src.includes('if (bridge.isAndroid())'),
  'panel-close 必须丢弃面板期间积攒的过期 taskbar seat');
assert.ok(src.includes('if (charChanged) await registry.refresh();'),
  'registry.refresh 必须只在换角色时执行');
assert.ok(src.includes("petChanged('instances')")
  && src.includes("petChanged('autostart')")
  && src.includes("petChanged('summon_menu')"),
  '原生副作用必须只在字段真的变化时下发');
console.log('PASS static guards (mirror identical, transition-only peek, stale seat dropped)');

// ---- 几何（与 petmain 同口径的简化模型）----
// 工作区底（任务栏上沿）1040；坐姿锚点距窗顶 240 -> seatY=800；
// 底边偷看眼线距窗顶 146 -> peekY=894，比坐姿低 94px（只露半个头）。
const WORK_BOTTOM = 1040, ANCHOR = 240, EYE = 146;
const SEAT_Y = WORK_BOTTOM - ANCHOR;
const PEEK_Y = WORK_BOTTOM - EYE;
assert.ok(PEEK_Y > SEAT_Y, '底边偷看位置确实比任务栏坐姿低');

// ---- 旧逻辑复现：snap_edge 开、坐任务栏，勾一个动作就下挪并锁 dwell ----
{
  const pet = { y: SEAT_Y, peek: false, dwell: 5 };
  const applyOld = () => { // 旧：每次 apply 无条件 maybeSnapEdge(true)
    if (!pet.peek) { pet.peek = true; pet.y = PEEK_Y; pet.dwell = 1e9; }
  };
  applyOld(); // 勾选一个动作
  assert.strictEqual(pet.y, PEEK_Y);
  assert.ok(pet.y - SEAT_Y > 0, '旧逻辑：勾选后往下挪');
  assert.strictEqual(pet.dwell, 1e9, '旧逻辑：dwell 锁定，动作不再切换（像卡死）');
  console.log(`PASS old logic reproduces bug (y ${SEAT_Y} -> ${pet.y}, dwell locked)`);
}

// ---- 新逻辑模拟：与修复后 petmain 相同的状态机 ----
function makePet() {
  return {
    y: SEAT_Y, peek: false, peekHomeY: null, dwell: 5,
    snapEdgeApplied: null, seatDirty: false, panelOpen: false,
    nativeCalls: 0, refreshes: 0, steps: 0,
  };
}
// 修复后 applyConfig 的 snap_edge 段 + apply 的 refresh/原生副作用判定
function applyNew(pet, patch, prev) {
  pet.steps += 1; // 每步 O(1)，无 while/递归/重试
  if (patch.character !== prev.character) pet.refreshes += 1;
  for (const k of ['hide_key', 'shot_enabled', 'shot_key',
    'autostart', 'summon_menu', 'instances']) {
    if (String(patch[k]) !== String(prev[k])) pet.nativeCalls += 1;
  }
  const snapEdgeOn = !!patch.snap_edge;
  const changed = pet.snapEdgeApplied !== null
    && pet.snapEdgeApplied !== snapEdgeOn;
  pet.snapEdgeApplied = snapEdgeOn;
  if (changed && !snapEdgeOn && pet.peek) {
    pet.peek = false; pet.y = pet.peekHomeY; pet.dwell = 1.5;
  } else if (changed && snapEdgeOn && !pet.peek) {
    pet.peek = true; pet.peekHomeY = pet.y; pet.y = PEEK_Y; pet.dwell = 1e9;
  }
}
const basePatch = {
  character: 'dazhuang', snap_edge: 1, hide_key: 'Ctrl+Alt+H',
  shot_enabled: 0, shot_key: 'Ctrl+Alt+S', autostart: 1,
  summon_menu: 0, instances: 0, loop: ['glance', 'phone'],
};

{
  const pet = makePet();
  // 启动 apply（firstLoad）：只记录 snapEdgeApplied，不强制偷看
  applyNew(pet, basePatch, basePatch);
  assert.strictEqual(pet.y, SEAT_Y);

  // 打开面板：前台变面板，follow 发 taskbar seat 被 panelOpen 挡住积攒
  pet.panelOpen = true;
  pet.seatDirty = true;

  // 反复勾选/取消动作 500 次：patch 只有 loop 变，其余字段与 prev 相同
  let prev = { ...basePatch };
  for (let i = 0; i < 500; i++) {
    const patch = {
      ...basePatch,
      loop: i % 2 ? ['glance'] : ['glance', 'phone', 'typing'],
    };
    applyNew(pet, patch, prev);
    prev = patch;
    assert.strictEqual(pet.y, SEAT_Y, `第 ${i} 次勾选后不得下挪`);
    assert.strictEqual(pet.peek, false, '勾选动作不得进入偷看');
    assert.ok(pet.dwell < 60, 'dwell 不得被锁死');
  }
  assert.strictEqual(pet.nativeCalls, 0, '纯 loop 变更不得下发原生副作用');
  assert.strictEqual(pet.refreshes, 0, '纯 loop 变更不得重扫角色目录');
  assert.ok(pet.steps <= 501, '每步有界，无死循环/无限重试');

  // 关面板：丢弃过期 seat，不拽落
  pet.panelOpen = false;
  pet.seatDirty = false; // 修复后 panel-close 行为
  assert.strictEqual(pet.y, SEAT_Y, '关面板不得被过期 seat 拽下去');
  console.log('PASS new logic: 500 toggles seated on taskbar, y unchanged, no peek/native/refresh');
}

{
  // snap_edge 真正切换时仍要生效：关->开进偷看，开->关回原位；
  // 手动点一下退出偷看后，后续勾选动作不再被强迫回去。
  const pet = makePet();
  const off = { ...basePatch, snap_edge: 0 };
  applyNew(pet, off, off); // 启动，snap_edge 关
  applyNew(pet, basePatch, off); // 用户打开贴边偷看
  assert.strictEqual(pet.peek, true);
  assert.strictEqual(pet.y, PEEK_Y);
  // 用户点一下退出偷看（exitPeek(true) 回 peekHome）
  pet.peek = false; pet.y = pet.peekHomeY; pet.dwell = 1.5;
  for (let i = 0; i < 50; i++) applyNew(pet, basePatch, basePatch);
  assert.strictEqual(pet.y, SEAT_Y, '手动退出偷看后勾选动作不得再被拽下去');
  assert.strictEqual(pet.peek, false);
  // 再次关->开仍能进偷看，开->关回原位
  applyNew(pet, off, basePatch);
  applyNew(pet, basePatch, off);
  assert.strictEqual(pet.peek, true);
  applyNew(pet, off, basePatch);
  assert.strictEqual(pet.peek, false);
  assert.strictEqual(pet.y, SEAT_Y);
  console.log('PASS snap_edge toggle still works, manual peek exit is respected');
}

console.log('ALL PASS');
