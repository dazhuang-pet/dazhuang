// 回归 interact.20：多只大壮物理碰撞开关 + 圆环文案改 3 秒左右（只改文本）。
// 现有碰撞为多只时常开，开关默认开启保持老用户手感；关闭可重叠。
import assert from 'node:assert';
import fs from 'node:fs';
globalThis.window = globalThis.window || {};
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.strictEqual(a, b, m); n++; };

const { instCollideEnabled, collideVx } = await import(
  new URL('../src/js/shared/inst_collide.js', import.meta.url));
const { DEFAULTS, loadConfig, serializeConfig } = await import(
  new URL('../src/js/config.js', import.meta.url));
const { diffPanelPatch, snapshotPanelState } = await import(
  new URL('../src/js/shared/save_merge.js', import.meta.url));

// ---- 开关默认与老配置兼容 ----
eq(DEFAULTS.pet.inst_collide, 1, '默认开启（现状常开）');
eq(instCollideEnabled({}), true, '老配置无键默认开启');
eq(instCollideEnabled(undefined), true, '无 cfg 默认开启');
eq(instCollideEnabled({ inst_collide: 1 }), true, '开启');
eq(instCollideEnabled({ inst_collide: 0 }), false, '关闭');

// ---- pet.ini 往返 ----
{
  const cfg = loadConfig('[pet]\ninstances = 2\n');
  eq(cfg.pet.inst_collide, 1, '旧 ini 无键解析为开启');
  ok(serializeConfig(cfg).includes('inst_collide = 1'), '序列化写开启');
  cfg.pet.inst_collide = 0;
  const text = serializeConfig(cfg);
  ok(text.includes('inst_collide = 0'), '序列化写关闭');
  eq(loadConfig(text).pet.inst_collide, 0, '关闭往返不丢');
  eq(loadConfig('[pet]\ninst_collide = 0\n').pet.inst_collide, 0, 'ini 关闭解析');
}

// ---- 面板保存 patch 下发（桌宠侧热生效） ----
{
  const cfg = loadConfig('[pet]\ninstances = 2\ninst_collide = 1\n');
  const base = snapshotPanelState(cfg, {});
  cfg.pet.inst_collide = 0;
  const patch = diffPanelPatch(base, cfg, {});
  eq(patch.pet.inst_collide, 0, '开关改动进保存 patch');
}

// ---- 碰撞模拟：身体矩形口径与 physics 一致 ----
const W = 300, H = 400, BX0 = 0.16, BX1 = 0.84, HY = 0.35, FY = 1;
const body = x => ({ ax0: x + W * BX0, ax1: x + W * BX1, ay0: HY * H, ay1: FY * H });
const step = (pet, peers, enabled) => {
  if (!enabled) { pet.vx = 0; return; } // 与 updateCollide 关闭分支同口径
  pet.vx = collideVx({ vx: pet.vx, ...body(pet.x), peers, hy: HY, fy: FY, bodyX0: BX0, bodyX1: BX1, slot: pet.slot });
  if (Math.abs(pet.vx) > 2) { pet.x += pet.vx * 0.08; pet.vx *= 0.84; }
};
const peerOf = pet => ({ x: pet.x, y: 0, w: W, h: H, vx: pet.vx });

// 静止重叠开启后分离
{
  const a = { x: 500, vx: 0, slot: 0 }, b = { x: 560, vx: 0, slot: 1 };
  for (let i = 0; i < 200; i++) { step(a, [peerOf(b)], true); step(b, [peerOf(a)], true); }
  const overlap = Math.min(body(a.x).ax1, body(b.x).ax1) - Math.max(body(a.x).ax0, body(b.x).ax0);
  ok(overlap <= 1, `开启静止重叠分离（残余重叠 ${overlap.toFixed(1)}px）`);
  ok(a.x < 500 && b.x > 560, '两只向相反方向推开');
}
// 完全重合（同点叠放）开启后也分离，方向由槽位定
{
  const a = { x: 500, vx: 0, slot: 0 }, b = { x: 500, vx: 0, slot: 1 };
  for (let i = 0; i < 200; i++) { step(a, [peerOf(b)], true); step(b, [peerOf(a)], true); }
  ok(Math.abs(a.x - b.x) > W * (BX1 - BX0) - 2, '完全重合开启后分离');
}
// 关闭后可叠放：不推开、位置不变
{
  const a = { x: 500, vx: 0, slot: 0 }, b = { x: 500, vx: 0, slot: 1 };
  for (let i = 0; i < 50; i++) { step(a, [peerOf(b)], false); step(b, [peerOf(a)], false); }
  eq(a.x, 500, '关闭叠放本体不动');
  eq(b.x, 500, '关闭叠放同伴不动');
}
// 抛飞/拖拽撞同伴：被撞的静止同伴被推开（拖拽/抛飞中的本体不被碰撞位移）
{
  const idle = { x: 800, vx: 0, slot: 1 };
  // 抛飞本体以 vx=900 撞入同伴身体范围并停在重叠处
  const flyer = { x: 760, y: 0, w: W, h: H, vx: 900 };
  for (let i = 0; i < 100; i++) step(idle, [flyer], true);
  ok(idle.x > 800 + 40, `抛飞撞入后同伴被推开（x=${idle.x.toFixed(0)}）`);
  const idle2 = { x: 800, vx: 0, slot: 1 };
  for (let i = 0; i < 100; i++) step(idle2, [flyer], false);
  eq(idle2.x, 800, '关闭时抛飞撞入同伴不推开（可叠放）');
}
// 不重叠不产生推力；纵向错开不碰撞
{
  eq(collideVx({ vx: 0, ...body(0), peers: [{ x: 1000, y: 0, w: W, h: H, vx: 0 }], hy: HY, fy: FY, bodyX0: BX0, bodyX1: BX1, slot: 0 }), 0, '横向不重叠无推力');
  eq(collideVx({ vx: 0, ...body(500), peers: [{ x: 500, y: 1000, w: W, h: H, vx: 0 }], hy: HY, fy: FY, bodyX0: BX0, bodyX1: BX1, slot: 0 }), 0, '纵向错开无推力');
}

// ---- 源码守卫：门控在帧循环内、无新增轮询、面板开关与禁用、移动端不显示 ----
const read = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const phys = read('src/js/pet/physics.js');
ok(phys.includes('instCollideEnabled(S.cfg && S.cfg.pet)'), 'updateCollide 读开关门控');
ok(phys.includes('collideStep({'), '碰撞走位置分离纯函数（interact.21）');
const main = read('src/js/pet/main.js');
eq((main.match(/updateCollide\(t\)/g) || []).length, 1, '碰撞仍只在现有帧循环调用一次');
ok(main.includes('RING_DELAY') && read('src/js/pet/state.js').includes('RING_DELAY = 0.35'), '圆环触发时长未改（仍 0.35）');
const page = read('src/js/panel/page_interact.js');
ok(page.includes('多只物理碰撞'), '互动页有碰撞开关');
ok(page.includes("switchHtml(p.inst_collide !== 0, 'inst_collide', (p.instances | 0) <= 0)"), '单只时开关禁用');
ok(page.indexOf('多只大壮') < page.indexOf('多只物理碰撞'), '开关在多只大壮附近');
ok(page.includes("${mobile ? '' : `"), '多只与碰撞开关移动端不显示（同一桌面块）');

// ---- 圆环文案：只改文本 ----
const ring = read('src/js/panel/page_ring.js');
ok(ring.includes('按住角色 3 秒左右出现圆环，拖到扇区松手即打开；拖到中心或「添加」回到本处'), '圆环页文案 3 秒左右且后半句保留');
const help = read('src/js/panel/page_help.js');
ok(help.includes('长按身体部分不动 3 秒左右呼出径向菜单'), '帮助文案同步 3 秒左右');
for (const [name, src] of [['page_ring', ring], ['page_help', help], ['page_interact', page]]) {
  ok(!src.includes('0.35 秒'), `${name} 无残留 0.35 秒圆环文案`);
}

console.log(`test_interact20_inst_collide: ${n} assertions passed`);
