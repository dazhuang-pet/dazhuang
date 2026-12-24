// 回归 interact.21：多只碰撞分离太慢（4 只同点奇偶同向永远叠）+
// 开关不实时（额外实例收不到 inst_collide、打开不立即弹开）。
import assert from 'node:assert';
import fs from 'node:fs';
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.strictEqual(a, b, m); n++; };

const { collideStep, applyInstCollidePatch, instCollideEnabled } = await import(
  new URL('../src/js/shared/inst_collide.js', import.meta.url));

// 身体口径与 physics 一致：窗宽 300、身体占 0.16–0.84
const W = 300, BW = W * 0.68, DT = 0.04;
const peerOf = p => ({ cx: p.x + W / 2, ay0: 140, ay1: 400, slot: p.slot });
function simulate(xs, { minX = -Infinity, maxX = Infinity, enabled = true, maxT = 3 } = {}) {
  const pets = xs.map((x, i) => ({ x, slot: i }));
  let t = 0, maxStep = 0, signFlips = 0;
  const prevDir = pets.map(() => 0);
  const overlap = () => {
    let m = -Infinity;
    for (let i = 0; i < pets.length; i++) for (let j = i + 1; j < pets.length; j++) {
      m = Math.max(m, BW - Math.abs(pets[i].x - pets[j].x));
    }
    return m;
  };
  while (t < maxT && overlap() > 1) {
    const snap = pets.map(p => ({ ...p }));
    const dxs = pets.map((p, i) => enabled ? collideStep({
      cx: p.x + W / 2, ay0: 140, ay1: 400, bodyW: BW,
      peers: snap.filter((_, j) => j !== i).map(peerOf),
      slot: p.slot, dt: DT, minCx: minX + W / 2, maxCx: maxX + W / 2,
    }) : 0);
    pets.forEach((p, i) => {
      maxStep = Math.max(maxStep, Math.abs(dxs[i]));
      const dir = Math.sign(dxs[i]);
      if (dir && prevDir[i] && dir !== prevDir[i]) signFlips++;
      if (dir) prevDir[i] = dir;
      p.x = Math.max(minX, Math.min(maxX, p.x + dxs[i]));
    });
    t += DT;
  }
  return { pets, t, overlap: overlap(), maxStep, signFlips };
}

// 两只完全重合：0.5 秒内分离、无重叠、不瞬移（单步 ≤ 身体宽 0.6）
{
  const r = simulate([500, 500]);
  ok(r.t <= 0.5, `两只完全重合 ${r.t.toFixed(2)}s 分离（≤0.5）`);
  ok(r.overlap <= 1, '两只最终无重叠');
  ok(r.maxStep <= BW * 0.6 + 0.01, `单步不瞬移（${r.maxStep.toFixed(0)}px）`);
  eq(r.signFlips, 0, '两只不来回震荡');
}
// 4 只同点（kaiwen 截图场景）：旧公式奇偶同向永远叠，新求解 0.5 秒内散开
{
  const r = simulate([500, 500, 500, 500]);
  ok(r.t <= 0.5, `4 只同点 ${r.t.toFixed(2)}s 散开（≤0.5）`);
  ok(r.overlap <= 1, '4 只最终无重叠');
  const sorted = r.pets.map(p => p.x).sort((a, b) => a - b);
  ok(sorted[3] - sorted[0] >= BW * 3 - 2, '4 只排成队形间距');
}
// 6 只同点连环重叠：能散开不卡死
{
  const r = simulate([500, 500, 500, 500, 500, 500]);
  ok(r.t <= 1.2, `6 只同点 ${r.t.toFixed(2)}s 散开不卡死`);
  ok(r.overlap <= 1, '6 只最终无重叠');
}
// 贴左边缘 4 只：队形内移分离、不越界（minX=-48 为身体贴工作区左缘）
{
  const r = simulate([0, 0, 0, 0], { minX: -48 });
  ok(r.t <= 0.8, `贴左边缘 4 只 ${r.t.toFixed(2)}s 分离`);
  ok(r.overlap <= 1, '贴边最终无重叠');
  ok(r.pets.every(p => p.x >= -48 - 0.01), '贴边分离不越左界');
}
// 贴右边缘 4 只：不越右界、不被推下去（y 不变由 physics 只改 x 保证）
{
  const r = simulate([1500, 1500, 1500, 1500], { minX: -48, maxX: 1600 });
  ok(r.t <= 1.2, `贴右边缘 4 只 ${r.t.toFixed(2)}s 分离`);
  ok(r.overlap <= 1, '贴右最终无重叠');
  ok(r.pets.every(p => p.x <= 1600 + 0.01), '贴边分离不越右界');
}
// 关闭开关：不分离可叠放
{
  const r = simulate([500, 500, 500, 500], { enabled: false, maxT: 0.5 });
  ok(r.pets.every(p => p.x === 500), '关闭不分离位置不变');
}
// 纵向错开不碰撞；不重叠不拉拢
{
  eq(collideStep({ cx: 650, ay0: 140, ay1: 400, bodyW: BW, peers: [{ cx: 650, ay0: 500, ay1: 760, slot: 1 }], slot: 0, dt: DT }), 0, '纵向错开无分离');
  eq(collideStep({ cx: 650, ay0: 140, ay1: 400, bodyW: BW, peers: [{ cx: 900, ay0: 140, ay1: 400, slot: 1 }], slot: 0, dt: DT }), 0, '不重叠不拉拢');
}
// 拖拽/抛飞撞同伴：被撞静止同伴朝远离方向让开（本体不自移由 physics 门控）
{
  const idle = { x: 800, slot: 1 };
  const dx = collideStep({
    cx: idle.x + W / 2, ay0: 140, ay1: 400, bodyW: BW,
    peers: [{ cx: 760 + W / 2, ay0: 140, ay1: 400, slot: 0 }], slot: 1, dt: DT,
  });
  ok(dx > 10, `撞入时同伴及时让开（dx=${dx.toFixed(0)}）`);
}

// ---- 开关切换瞬间 ----
// patch 同步纯函数：关→开/开→关都报变更，无键/同值不报
{
  const pet = { inst_collide: 0 };
  eq(applyInstCollidePatch(pet, { inst_collide: 1 }), true, '关→开报变更（立即触发分离）');
  eq(pet.inst_collide, 1, '关→开值同步');
  eq(instCollideEnabled(pet), true, '打开后启用');
  eq(applyInstCollidePatch(pet, { inst_collide: 0 }), true, '开→关报变更（立即停推力）');
  eq(instCollideEnabled(pet), false, '关闭后停用');
  eq(applyInstCollidePatch(pet, { inst_collide: 0 }), false, '同值不重复触发');
  eq(applyInstCollidePatch(pet, {}), false, 'patch 无键不触发');
  eq(applyInstCollidePatch(pet, null), false, 'patch 为空不触发');
}
// 开关打开瞬间已重叠立即开始分离：第一步就有位移，不等拖拽
{
  const pets = [500, 500, 500, 500].map((x, i) => ({ x, slot: i }));
  const dxs = pets.map((p, i) => collideStep({
    cx: p.x + W / 2, ay0: 140, ay1: 400, bodyW: BW,
    peers: pets.filter((_, j) => j !== i).map(peerOf), slot: p.slot, dt: DT,
  }));
  ok(dxs.some(dx => Math.abs(dx) > 10), '打开瞬间第一帧即弹开');
}

// ---- 源码守卫：广播到额外实例、立即触发、节流与门控 ----
const read = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const main = read('src/js/pet/main.js');
ok(main.includes('applyInstCollidePatch(S.cfg.pet, patchPet)'), '额外实例同步碰撞开关');
{
  const seg = main.slice(main.indexOf('export async function onPanelCmd'));
  ok(seg.indexOf('applyInstCollidePatch(S.cfg.pet, patchPet)') < seg.indexOf('if (!IS_MAIN) return;'),
    '开关同步在广播隔离 return 之前');
}
ok(main.includes("petChanged('inst_collide')"), '主宠开关变更立即清节流');
const phys = read('src/js/pet/physics.js');
ok(phys.includes('collideStep({'), '碰撞走位置分离求解');
ok(phys.includes('dtRaw < 0.04'), '节流 0.04 秒');
ok(!phys.includes('S.panelOpen) return;\n    const peers'), '面板打开不挡分离');
ok(phys.includes('S.dragging || S.phys'), '拖拽抛飞本体不自移');
eq((main.match(/updateCollide\(t\)/g) || []).length, 1, '仍只在现有帧循环调用，无新增轮询');
const page = read('src/js/panel/page_interact.js');
ok(page.includes("tag === 'inst_collide') saveNow()"), '面板开关不走防抖立即下发');

console.log(`test_interact21_inst_collide_fast: ${n} assertions passed`);
