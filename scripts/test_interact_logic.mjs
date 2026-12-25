// 回归测试：头部互动纯逻辑（眼框外扩头部判定 / 逆变换 / 连戳升级 / 手势分类）
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

globalThis.window = globalThis;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const {
  INTERACT, headBoxFromEyes, pointInBox, inverseFramePoint,
  createAngerState, angerPoke, angerRelieve, trackStats, classifyGesture,
  normalizeInteractConfig, normalizeInteractLines, pickInteractLine,
  effectiveInteractLines, interactAllowed, DEFAULT_INTERACT_LINES,
} = await import(pathToFileURL(path.join(root, 'src/js/shared/interact_logic.js')));
const { loadConfig, serializeConfig } = await import(
  pathToFileURL(path.join(root, 'src/js/config.js')));
const { normalizeManifest } = await import(
  pathToFileURL(path.join(root, 'src/js/character.js')));
const fs = await import('node:fs');
const { projectFramePoint } = await import(
  pathToFileURL(path.join(root, 'src/js/shared/frame_layout.js')));

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('ok -', name); };

test('正常坐姿眼框外扩盖住额头与下巴', () => {
  const box = headBoxFromEyes([[178, 121, 210, 148], [231, 121, 248, 144]], 356, 518);
  assert.ok(box);
  assert.ok(pointInBox(box, 213, 90), '额头/头发应在头部框内');
  assert.ok(pointInBox(box, 213, 190), '下巴应在头部框内');
  assert.ok(!pointInBox(box, 213, 320), '肚子不应在头部框内');
  assert.ok(!pointInBox(box, 40, 130), '身侧不应在头部框内');
});

test('侧卧姿势头部在右侧而非上方', () => {
  // liechin 眼位：头在画面右侧
  const box = headBoxFromEyes([[494, 124, 527, 150, 28], [547, 150, 572, 174, 23]], 640, 400);
  assert.ok(pointInBox(box, 533, 110), '侧卧头部中心应在框内');
  assert.ok(!pointInBox(box, 200, 110), '画面左侧身体不应误判头部');
  assert.ok(box.cx > 480, '头部框中心应在右侧');
});

test('抱腿姿势头部偏低仍可判定', () => {
  const box = headBoxFromEyes([[141, 194, 172, 211, 5], [203, 191, 242, 209, 10.8]], 356, 518);
  assert.ok(pointInBox(box, 191, 165), '低头位额头应在框内');
  assert.ok(!pointInBox(box, 191, 90), '头顶上方空白不应在框内');
});

test('单眼与无眼框降级', () => {
  const box = headBoxFromEyes([[386, 80, 410, 94, 37.5]], 640, 400);
  assert.ok(box && box.x1 - box.x0 > 100, '单眼也要扩出足够宽的头部框');
  assert.equal(headBoxFromEyes(null), null);
  assert.equal(headBoxFromEyes([]), null);
  assert.equal(headBoxFromEyes([['x', 1, 2, 3]]), null);
});

test('逆变换与 projectFramePoint 往返一致（含旋转/镜像/翻转）', () => {
  const layouts = [
    { iw: 356, ih: 518, ax: 180, ay: 380, s: 1.0, rot: 0, flipX: false, flipY: false, anchorX: 284, anchorY: 496 },
    { iw: 640, ih: 400, ax: 320, ay: 300, s: 0.82, rot: 180, flipX: false, flipY: false, anchorX: 284, anchorY: 496 },
    { iw: 356, ih: 518, ax: 170, ay: 360, s: 1.15, rot: -37, flipX: true, flipY: false, anchorX: 300, anchorY: 480 },
    { iw: 356, ih: 518, ax: 170, ay: 360, s: 0.9, rot: 95, flipX: false, flipY: true, anchorX: 300, anchorY: 480 },
  ];
  for (const lay of layouts) {
    for (const [x, y] of [[213, 130], [533, 140], [40, 500]]) {
      const [cx, cy] = projectFramePoint(lay, x, y);
      const [bx, by] = inverseFramePoint(lay, cx, cy);
      assert.ok(Math.abs(bx - x) < 1e-6 && Math.abs(by - y) < 1e-6,
        `往返不一致 rot=${lay.rot} flipX=${lay.flipX} flipY=${lay.flipY}: ${bx},${by} vs ${x},${y}`);
    }
  }
});

test('倒立（rot=180）时头部判定跟随旋转', () => {
  const lay = { iw: 356, ih: 518, ax: 180, ay: 380, s: 1, rot: 180, flipX: false, flipY: false, anchorX: 284, anchorY: 496 };
  const box = headBoxFromEyes([[178, 121, 210, 148], [231, 121, 248, 144]], 356, 518);
  // 头部中心投影到画布后逆变换回来仍在头部框内；脚部点不在
  const [hx, hy] = projectFramePoint(lay, box.cx, box.cy);
  const [sx, sy] = inverseFramePoint(lay, hx, hy);
  assert.ok(pointInBox(box, sx, sy));
  const [fx, fy] = projectFramePoint(lay, 190, 500);
  const [bsx, bsy] = inverseFramePoint(lay, fx, fy);
  assert.ok(!pointInBox(box, bsx, bsy), '倒立时点脚不应判头部');
  assert.ok(hy > 496, '倒立后头部应在锚点下方（画面下半部）');
});

test('连戳升级：单戳→警告→哭，间隔过长清零，摸头消怒', () => {
  const st = createAngerState();
  let t = 100;
  const levels = [];
  for (let i = 0; i < INTERACT.angerCryAt; i++) { levels.push(angerPoke(st, t)); t += 0.4; }
  assert.equal(levels[0], 0);
  assert.equal(levels[INTERACT.angerWarnAt - 1], 1, '第 4 戳应警告');
  assert.equal(levels[INTERACT.angerCryAt - 1], 2, '第 7 戳应哭');
  assert.equal(angerPoke(st, t), 2, '哭持续期内继续戳仍是哭');
  // 哭完后间隔过长清零
  const st2 = createAngerState();
  angerPoke(st2, 0); angerPoke(st2, 0.4); angerPoke(st2, 0.8);
  assert.equal(st2.count, 3);
  angerPoke(st2, 0.8 + INTERACT.angerDecayGap + 0.1);
  assert.equal(st2.count, 1, '间隔超衰减窗应清零重计');
  angerPoke(st2, 4.0); angerPoke(st2, 4.4);
  angerRelieve(st2);
  assert.equal(st2.count, 1, '摸头消减怒气');
});

test('轨迹统计与手势分类', () => {
  const pet = trackStats([[100, 100], [130, 102], [102, 104], [128, 100], [104, 102]]);
  assert.ok(pet.pathLen >= INTERACT.petMinPath && pet.reversals >= 1 && pet.maxDist <= INTERACT.petMaxDist);
  assert.equal(classifyGesture({ dur: 0.9, ...pet }), 'pet');
  assert.equal(classifyGesture({ dur: 0.15, maxDist: 4, pathLen: 6, reversals: 0 }), 'poke');
  assert.equal(classifyGesture({ dur: 0.8, maxDist: 5, pathLen: 8, reversals: 0 }), 'press');
  assert.equal(classifyGesture({ dur: 0.5, maxDist: 200, pathLen: 210, reversals: 0 }), 'drag');
  assert.equal(classifyGesture({ dur: 0.5, maxDist: 30, pathLen: 34, reversals: 0 }), 'none');
  // 直线小幅移动不算摸头（无反转）
  const straight = trackStats([[0, 0], [20, 0], [40, 0], [60, 0]]);
  assert.equal(straight.reversals, 0);
  assert.notEqual(classifyGesture({ dur: 0.6, ...straight }), 'pet');
});

test('台词多句随机抽取与清空不弹', () => {
  const user = { poke: ['一句', '二句', '三句'] };
  assert.equal(pickInteractLine(user, null, 'poke', () => 0), '一句');
  assert.equal(pickInteractLine(user, null, 'poke', () => 0.99), '三句');
  assert.equal(pickInteractLine({ poke: [] }, { poke: ['角色的'] }, 'poke'), '',
    '用户清空优先于角色包，不弹气泡');
  assert.equal(pickInteractLine({}, { poke: ['角色的'] }, 'poke', () => 0), '角色的',
    '用户未改时用角色包台词');
  assert.ok(DEFAULT_INTERACT_LINES.poke.includes(pickInteractLine({}, null, 'poke', () => 0)),
    '都没设定时用全局默认');
  assert.equal(pickInteractLine({}, null, 'pet'), '', '摸头默认不说话');
});

test('台词规范化：去空行/截断/限条数/非法类别丢弃', () => {
  const lines = normalizeInteractLines({
    poke: ' 第一句 \n\n第二句\n' + '长'.repeat(100),
    bogus: ['x'],
    cry: Array.from({ length: 30 }, (_, i) => '句' + i),
  });
  assert.equal(lines.poke.length, 3);
  assert.equal(lines.poke[0], '第一句');
  assert.equal(lines.poke[2].length, 60);
  assert.equal(lines.cry.length, 20);
  assert.ok(!('bogus' in lines));
  assert.deepEqual(normalizeInteractLines(null), {});
});

test('互动配置规范化：旧配置默认、阈值钳制、cry 必须大于 warn', () => {
  const d = normalizeInteractConfig(null);
  assert.equal(d.enabled, 1);
  assert.equal(d.warnAt, 4);
  assert.equal(d.cryAt, 7);
  assert.equal(d.pressDur, 0.6);
  const c = normalizeInteractConfig({ enabled: 0, warnAt: 99, cryAt: 3, pressDur: 99, poke: 0 });
  assert.equal(c.enabled, 0);
  assert.equal(c.poke, 0);
  assert.equal(c.warnAt, 20);
  assert.ok(c.cryAt > c.warnAt, 'cry 钳制后必须大于 warn');
  assert.equal(c.pressDur, 2);
  const c2 = normalizeInteractConfig({ warnAt: 'x', cryAt: null, pressDur: -1 });
  assert.equal(c2.warnAt, 4);
  assert.equal(c2.pressDur, 0.3);
});

test('config 持久化往返与旧 ini 兼容', () => {
  const old = loadConfig('[pet]\ncharacter = dazhuang\n', []);
  assert.equal(old.pet.interact.enabled, 1, '旧配置无 interact 字段用默认');
  assert.equal(old.stat.poke, 0);
  old.pet.interact = normalizeInteractConfig({
    warnAt: 3, cryAt: 5, pressDur: 0.8,
    lines: { poke: ['自定义一句', '自定义二句'], pet: [] },
    actions: { poke: 'shy' },
  });
  old.stat.poke = 12; old.stat.pet = 7; old.stat.cry = 2;
  const text = serializeConfig(old);
  const back = loadConfig(text, []);
  assert.equal(back.pet.interact.warnAt, 3);
  assert.equal(back.pet.interact.cryAt, 5);
  assert.deepEqual(back.pet.interact.lines.poke, ['自定义一句', '自定义二句']);
  assert.deepEqual(back.pet.interact.lines.pet, [], '清空的台词往返后仍是清空');
  assert.equal(back.pet.interact.actions.poke, 'shy');
  assert.equal(back.stat.poke, 12);
  assert.equal(back.stat.pet, 7);
  assert.equal(back.stat.cry, 2);
  const broken = loadConfig('[pet]\ninteract = {不是JSON\n', []);
  assert.equal(broken.pet.interact.enabled, 1, '损坏的 interact 字段回退默认不丢配置');
});

test('皮肤包 interactLines 规范化与生效优先级', () => {
  const spec = normalizeManifest({
    id: 'testchar', name: '测试',
    actions: [{ id: 'idle', label: '待机', frames: [{ file: 'idle.webp' }] }],
    bindings: { default: 'idle' },
    interactLines: { poke: ['包里的话'], cry: '哭一句\n哭二句', bogus: ['x'] },
  }, { id: 'testchar' });
  assert.deepEqual(spec.interactLines.poke, ['包里的话']);
  assert.deepEqual(spec.interactLines.cry, ['哭一句', '哭二句']);
  assert.ok(!('bogus' in spec.interactLines));
  const eff = effectiveInteractLines({ poke: ['我的'] }, spec.interactLines);
  assert.deepEqual(eff.poke, ['我的'], '用户改过以用户为准');
  assert.deepEqual(eff.cry, ['哭一句', '哭二句'], '没改的类用角色包');
  assert.deepEqual(eff.press, DEFAULT_INTERACT_LINES.press, '都没有用默认');
  const noLines = normalizeManifest({
    actions: [{ id: 'idle', frames: [{ file: 'a.webp' }] }],
  }, { id: 'x' });
  assert.deepEqual(noLines.interactLines, {}, '旧角色包无台词字段不报错');
});

test('开关与状态抑制规则', () => {
  const base = { isMain: true, ready: true };
  assert.ok(interactAllowed(null, 'poke', base));
  assert.ok(!interactAllowed({ enabled: 0 }, 'poke', base), '总开关关全停');
  assert.ok(!interactAllowed({ poke: 0 }, 'poke', base), '分项关');
  assert.ok(interactAllowed({ poke: 0 }, 'pet', base), '关戳不影响摸头');
  assert.ok(!interactAllowed(null, 'poke', { ...base, isMain: false }), '额外大壮不响应');
  assert.ok(!interactAllowed(null, 'poke', { ...base, remind: true }), '提醒期间抑制');
  assert.ok(!interactAllowed(null, 'pet', { ...base, phys: true }), '抛飞期间抑制');
  assert.ok(!interactAllowed(null, 'press', { ...base, hidden: true }), '隐藏抑制');
  assert.ok(interactAllowed(null, 'pet', { ...base, panelOpen: true, hover: true }),
    '面板打开悬停摸头照常冒爱心（interact.28）');
  assert.ok(interactAllowed(null, 'poke', { ...base, panelOpen: true }),
    '面板打开仍可戳悬浮窗试台词');
});

test('导航菜单无角色助手、有互动页，内部路由保留', () => {
  const store = fs.readFileSync(path.join(root, 'src/js/panel/store.js'), 'utf8');
  assert.ok(!store.includes("['calibrator', '角色助手']"), '菜单不应有角色助手');
  assert.ok(store.includes("['interact', '互动']"), '菜单应有互动页');
  assert.ok(store.includes("p === 'calibrator'"), 'calibrator 内部路由保留不崩');
  const idx = fs.readFileSync(path.join(root, 'src/js/panel/index.js'), 'utf8');
  assert.ok(idx.includes('renderInteract'), '互动页已注册');
  assert.ok(idx.includes('renderCalibrator'), '角色助手功能本身保留');
});


console.log(`\ntest_interact_logic: ${passed} passed`);
