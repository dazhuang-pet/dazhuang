// DeskBoy v3.0.0-0-Dev.01 重构完整性自动化验证套件
// 运行：node scripts/test_refactor_suite.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import cp from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    console.error(`  [FAIL] ${name}\n`, err);
    process.exitCode = 1;
  }
}

function walkJs(dir) {
  let out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) out = out.concat(walkJs(p));
    else if (ent.name.endsWith('.js')) out.push(p);
  }
  return out.sort();
}

console.log('=== DeskBoy 重构自动化验证套件 ===');

// 1. 全量 ESM 语法与静态导入/导出完整性检查
await test('全量 src/js/**/*.js ES Module 语法与导出引用完整性', () => {
  const files = walkJs(path.join(root, 'src/js'));
  assert.ok(files.length >= 30, `模块数量异常：${files.length}`);
  const exportsMap = new Map();

  for (const f of files) {
    const code = fs.readFileSync(f, 'utf8');
    const res = cp.spawnSync('node', ['--input-type=module', '--check'], { input: code, encoding: 'utf8' });
    assert.equal(res.status, 0, `语法错误 ${path.relative(root, f)}:\n${res.stderr}`);

    const exps = new Set();
    for (const m of code.matchAll(/^export\s+(?:async\s+)?(?:function|class|const|let|var)\s+([A-Za-z_$]\w*)/gm)) {
      exps.add(m[1]);
    }
    for (const m of code.matchAll(/^export\s+(?:const|let)\s+([^;=\n]+(?:=[^;,\n]+)?(?:,\s*[A-Za-z_$]\w*\s*=[^;,\n]+)+);/gm)) {
      for (const vm of m[1].matchAll(/(?:^|,)\s*([A-Za-z_$]\w*)\s*=/g)) exps.add(vm[1]);
    }
    for (const m of code.matchAll(/^export\s*\{([^}]+)\}/gm)) {
      for (const part of m[1].split(',')) {
        const p = part.trim();
        if (!p) continue;
        const asParts = p.split(/\s+as\s+/);
        exps.add((asParts[1] || asParts[0]).trim());
      }
    }
    exportsMap.set(path.resolve(f), exps);
  }

  for (const f of files) {
    const code = fs.readFileSync(f, 'utf8');
    const dir = path.dirname(path.resolve(f));
    for (const m of code.matchAll(/^import\s+(?:\{([^}]+)\}\s+from\s+)?['"]([^'"]+)['"]/gm)) {
      const target = path.resolve(dir, m[2]);
      assert.ok(fs.existsSync(target), `失效导入文件: ${path.relative(root, f)} -> ${m[2]}`);
      if (m[1]) {
        const targetExps = exportsMap.get(target) || new Set();
        for (const item of m[1].split(',')) {
          const clean = item.trim();
          if (!clean) continue;
          const importedName = clean.split(/\s+as\s+/)[0].trim();
          assert.ok(
            targetExps.has(importedName),
            `缺失导出: ${path.relative(root, f)} 导入 '${importedName}' 来自 '${m[2]}'`
          );
        }
      }
    }
  }
});

// 2. shared/math.js 单元测试
await test('shared/math.js 数学/颜色/参考坐标映射单测', async () => {
  const math = await import('../src/js/shared/math.js');
  assert.equal(math.clamp(15, 0, 10), 10);
  assert.equal(math.clamp(-5, 0, 10), 0);
  assert.equal(math.ease(0), 0);
  assert.equal(math.ease(0.5), 0.5);
  assert.equal(math.ease(1), 1);
  assert.equal(math.normDeg(370), 10);
  assert.equal(math.normDeg(-190), 170);
  assert.equal(math.rgbToHex([255, 16, 0]), '#ff1000');
  assert.deepEqual(math.hexToRgb('#ff1000'), [255, 16, 0]);
  const mockSrc = { _norm: { dx: 10, dy: 20, dw: 100, dh: 200, rw: 200, rh: 400 } };
  assert.deepEqual(math.normPt(mockSrc, 100, 200), [60, 120]);
  assert.deepEqual(math.normBox(mockSrc, [0, 0, 200, 400, 15]), [10, 20, 110, 220, 15]);
});

// 3. shared/micro_motion.js 边界严格固定（零硬切）验证
await test('shared/micro_motion.js 边界像素 1:1 固定与内部平滑变形单测', async () => {
  const mm = await import('../src/js/shared/micro_motion.js');
  assert.equal(mm.pinEnv(0), 0);
  assert.equal(mm.pinEnv(1), 0);
  assert.equal(mm.pinEnv(-0.1), 0);
  assert.equal(mm.pinEnv(1.1), 0);
  assert.equal(mm.pinEnv(0.5), 1);
  assert.ok(mm.pinEnv(0.11) > 0 && mm.pinEnv(0.11) < 1);

  // 构造 40x40 渐变测试图，在中心 20x20 选区做 sway 变形，验证边界像素完全不变、内部像素产生平滑位移
  const W = 40, H = 40;
  const src = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      src[i] = x * 6;
      src[i + 1] = y * 6;
      src[i + 2] = 128;
      src[i + 3] = 255;
    }
  }
  const out = mm.warpMicroRegionPixels(src, {
    ax0: 0, ay0: 0, aw: W, ah: H,
    cx: 20, cy: 20, bw: 20, bh: 20,
    cosA: 1, sinA: 0,
    mode: 'sway', dx: 4, dy: 0,
  });
  // 验证选区外部及边框像素完全未改动（零硬切）
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const inInterior = x >= 10 && x < 30 && y >= 10 && y < 30;
      if (!inInterior) {
        const i = (y * W + x) * 4;
        assert.equal(out[i], src[i], `外部/边界像素 (${x},${y}) R 发生泄漏`);
        assert.equal(out[i + 3], src[i + 3], `外部/边界像素 (${x},${y}) A 发生泄漏`);
      }
    }
  }
  // 验证选区中心像素确实发生了横向位移
  const centerIdx = (20 * W + 20) * 4;
  assert.notEqual(out[centerIdx], src[centerIdx], '选区中心像素应发生微动位移');
});

// 4. shared/zip.js 与 matting.js buildZipBlob 往返测试
await test('shared/zip.js 与 matting.js ZIP 打包/解压往返单测', async () => {
  const { buildZipBlob } = await import('../src/js/matting.js');
  const { parseZipBlob, unwrapTopFolder } = await import('../src/js/shared/zip.js');
  const enc = new TextEncoder();
  const zipBlob = buildZipBlob([
    { path: 'pack/character.json', data: enc.encode('{"id":"demo","name":"Demo"}') },
    { path: 'pack/idle.png', data: new Uint8Array([137, 80, 78, 71]) },
  ]);
  const entries = await parseZipBlob(zipBlob);
  assert.equal(entries.length, 2);
  const unwrapped = unwrapTopFolder(entries);
  assert.deepEqual(unwrapped.map(e => e.path), ['character.json', 'idle.png']);
  assert.equal(new TextDecoder().decode(unwrapped[0].data), '{"id":"demo","name":"Demo"}');
});

// 5. config.js INI 解析/序列化与角色独立状态往返测试
await test('config.js INI 解析/序列化与角色配置隔离单测', async () => {
  const cfgMod = await import('../src/js/config.js');
  const raw = '[pet]\nscale=0.85\nskin=summer\ncharacter=dazhuang\n[r1]\ndue=1700000000\ntext=喝水\ndaily=0\n';
  const cfg = cfgMod.loadConfig(raw);
  assert.equal(cfg.pet.scale, 0.85);
  assert.equal(cfg.pet.skin, 'summer_black_socks');
  assert.equal(cfg.reminders.length, 1);
  assert.equal(cfg.reminders[0].text, '喝水');
  const serialized = cfgMod.serializeConfig(cfg);
  const cfg2 = cfgMod.loadConfig(serialized);
  assert.equal(cfg2.pet.scale, cfg.pet.scale);
  assert.equal(cfg2.pet.skin, cfg.pet.skin);
  assert.equal(cfg2.reminders[0].text, '喝水');
});

// 6. character.js 内置角色版本号与 Manifest 规范化测试
await test('character.js 内置角色版本号与 Manifest 规范化单测', async () => {
  if (typeof globalThis.window === 'undefined') Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }, configurable: true });
  globalThis.window = { addEventListener() {}, location: { search: '' } };
  const charMod = await import('../src/js/character.js');
  const pkgVersion = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  assert.equal(charMod.BUILTIN_DAZHUANG.version, pkgVersion);
  assert.ok(charMod.BUILTIN_DAZHUANG.actions.length >= 10);
  const norm = charMod.normalizeManifest({
    id: 'test_pet',
    name: '测试角色',
    actions: [{ id: 'idle', label: '待机', file: 'idle.png' }],
  });
  assert.equal(norm.id, 'test_pet');
  assert.equal(norm.actions.length, 1);
  assert.equal(norm.actions[0].id, 'idle');
});

// 7. 跨平台契约校验：bridge.js 与 Android PetBridge.kt 接口对齐
await test('跨平台契约：bridge.js 与 Android PetBridge.kt @JavascriptInterface 对齐', () => {
  const bridgeSrc = fs.readFileSync(path.join(root, 'src/js/bridge.js'), 'utf8');
  const ktSrc = fs.readFileSync(path.join(root, 'android/app/src/main/java/com/dazhuang/pet/PetBridge.kt'), 'utf8');
  const ktMethods = new Set([...ktSrc.matchAll(/@JavascriptInterface\s+fun\s+(\w+)/g)].map(m => m[1]));
  const calledOnAnd = new Set([...bridgeSrc.matchAll(/\band\.(\w+)\s*\(/g)].map(m => m[1]));
  for (const m of calledOnAnd) {
    assert.ok(ktMethods.has(m), `bridge.js 调用了 Android PetBridge 缺失的方法: ${m}`);
  }
});

// 8. HTML 入口文件静态资源引用完整性
await test('全部 HTML 入口引用的 JS/CSS 文件均存在', () => {
  const htmlFiles = ['pet.html', 'panel.html', 'calibrator.html', 'fx.html', 'sock.html', 'shot.html'];
  for (const hf of htmlFiles) {
    const html = fs.readFileSync(path.join(root, 'src', hf), 'utf8');
    for (const m of html.matchAll(/(?:src|href)=["']([^"']+)["']/g)) {
      const ref = m[1].split('?')[0];
      if (/^(https?:|data:|#)/.test(ref)) continue;
      assert.ok(fs.existsSync(path.join(root, 'src', ref)), `${hf} 引用了不存在的文件: ${ref}`);
    }
  }
});

// 9. Android 前端镜像逐字节一致校验
await test('src/ 与 android/app/src/main/assets/pet/ 镜像完全一致', () => {
  const res = cp.spawnSync('diff', ['-rq', path.join(root, 'src'), path.join(root, 'android/app/src/main/assets/pet')], { encoding: 'utf8' });
  assert.equal(res.status, 0, `Android 镜像存在差异:\n${res.stdout}`);
});

// 10. Release CI 规则校验：Windows 构建只传草稿、不自标 Latest；
// 构建成功且三资产齐全后由 release-finalize 统一转正式标 Latest，防半成品。
// Android 仅手动构建自测，不随标签发版、不上传 Release。
await test('CI 发布链：草稿上传 + finalize 转正，Android 仅手动构建', () => {
  const read = f => fs.readFileSync(path.join(root, '.github/workflows', f), 'utf8');
  const win = read('build-windows.yml');
  assert.ok(win.includes('gh release create "$TAG" --draft'), 'build-windows.yml 应创建草稿 Release');
  assert.ok(!win.includes('--latest'), 'build-windows.yml 不得自行标 Latest');
  assert.ok(!win.includes('--draft=false'), 'build-windows.yml 不得自行转正式');
  const fin = read('release-finalize.yml');
  for (const name of ['DaZhuang.exe', 'DaZhuang-Setup.exe', 'DaZhuang-Portable.zip']) {
    assert.ok(fin.includes(name), `release-finalize.yml 应校验资产 ${name}`);
  }
  assert.ok(!fin.includes('DaZhuang.apk'), 'release-finalize.yml 不得再等 APK');
  assert.ok(fin.includes('--draft=false') && fin.includes('--latest'),
    'release-finalize.yml 应负责转正式并标 Latest');
  const android = read('build-android.yml');
  assert.ok(android.includes('workflow_dispatch'), 'build-android.yml 应保留手动触发');
  assert.ok(!/push:\s*\n\s*tags:/.test(android), 'build-android.yml 不得随标签触发');
  assert.ok(!android.includes('gh release'), 'build-android.yml 不得上传 Release');
  const ci = read('ci.yml');
  assert.ok(ci.includes('npm run lint') && ci.includes('npm test') && ci.includes('verify_version'),
    'ci.yml 应跑 lint/test/verify_version');
});


// 11. 真实运行时渲染冒烟测试：Engine 全部微动与特效分支零 ReferenceError
await test('运行时冒烟：Engine 渲染管线（晃腿/微动/犯困Z/气泡/音符/特效/举牌/OSD）零异常', async () => {
  const mkCtx = () => ({
    save() {}, restore() {}, clearRect() {}, fillRect() {}, strokeRect() {},
    beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, arc() {}, arcTo() {}, ellipse() {},
    quadraticCurveTo() {}, bezierCurveTo() {}, fill() {}, stroke() {}, clip() {},
    translate() {}, rotate() {}, scale() {}, setTransform() {}, drawImage() {},
    fillText() {}, strokeText() {}, measureText: t => ({ width: String(t || '').length * 8 }),
    createRadialGradient: () => ({ addColorStop() {} }),
    createLinearGradient: () => ({ addColorStop() {} }),
    getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w) * Math.max(1, h) * 4) }),
    putImageData() {},
    set lineCap(_) {}, set lineJoin(_) {}, set lineWidth(_) {}, set fillStyle(_) {},
    set strokeStyle(_) {}, set font(_) {}, set textAlign(_) {}, set textBaseline(_) {},
    set globalAlpha(_) {}, set globalCompositeOperation(_) {}, set shadowColor(_) {},
    set shadowBlur(_) {}, set shadowOffsetY(_) {}, set imageSmoothingEnabled(_) {},
    set imageSmoothingQuality(_) {},
  });
  const mkCanvas = (w = 220, h = 460) => ({
    width: w, height: h, style: {},
    getContext: () => mkCtx(),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: w, height: h }),
  });
  globalThis.ImageData = class ImageData {
    constructor(data, w, h) { this.data = data; this.width = w; this.height = h; }
  };
  globalThis.document = {
    createElement: tag => (tag === 'canvas' ? mkCanvas(220, 460) : {
      style: {}, classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
      setAttribute() {}, appendChild() {}, remove() {}, querySelector: () => null,
      querySelectorAll: () => [], addEventListener() {}, removeEventListener() {},
    }),
    getElementById: id => (id === 'pet' ? mkCanvas(220, 460) : null),
    body: { classList: { contains: () => false }, appendChild() {} },
    querySelectorAll: () => [],
    addEventListener() {}, removeEventListener() {},
  };
  Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }, configurable: true });
  globalThis.window = {
    devicePixelRatio: 1, innerWidth: 1280, innerHeight: 720,
    location: { search: '' },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    addEventListener() {}, removeEventListener() {},
  };
  const { Engine } = await import('../src/js/engine.js');
  const eng = new Engine(mkCanvas(220, 460));
  const fakeImg = mkCanvas(600, 712);
  eng.W = 220; eng.H = 460; eng.petH = 260; eng.dpr = 1;
  eng.stage = mkCanvas(220, 260);
  eng.stageCtx = eng.stage.getContext('2d');
  eng.sprites.set('glance', fakeImg);
  eng.actionFrames.set('glance', [{ src: fakeImg, dur: 0.1, idx: 0 }]);
  eng.act = 'glance';
  const t = performance.now() / 1000;
  eng._legSwing(t, { src: fakeImg, idx: 0 });
  eng._blush(t, {});
  eng._microMotion(t, { box: [0.3, 0.5, 0.7, 0.9], mode: 'sway', amp: 4, period: 2 }, { src: fakeImg, idx: 0 });
  const ctx = eng.stageCtx;
  eng.addBubble('a', t);
  eng.addNote(t);
  eng.addFx('heart', 100, 100, t);
  eng.setBoard('测试提醒', 5);
  eng.setOSD('vol', '50%', 0.5, 2);
  eng._drawOSD(ctx, t);
  eng.setPortal('in', 0.45);
  eng._drawPortal(ctx, t);
});

// 12. 真实运行时渲染冒烟测试：设置面板全部 7 个页面零异常渲染
await test('运行时冒烟：设置面板 store + 全部 7 个页面渲染无异常且 HTML 非空', async () => {
  const { PS, PAGES, registerPageRenderers, registerHelpOpener, syncActiveChar } = await import('../src/js/panel/store.js');
  const { loadConfig } = await import('../src/js/config.js');
  const { renderActions, renderCalibrator } = await import('../src/js/panel/page_actions.js');
  const { renderLook } = await import('../src/js/panel/page_look.js');
  const { renderRemind } = await import('../src/js/panel/page_remind.js');
  const { renderRing } = await import('../src/js/panel/page_ring.js');
  const { renderSetup } = await import('../src/js/panel/page_setup.js');
  const { renderHelp, openHelpModal } = await import('../src/js/panel/page_help.js');

  registerHelpOpener(openHelpModal);
  const pages = {
    actions: renderActions, calibrator: renderCalibrator,
    look: renderLook, remind: renderRemind, ring: renderRing, setup: renderSetup, help: renderHelp,
  };
  // 首页标签已取消：导航首项与默认页均为外观，陪伴概览与快捷操作合并在外观页顶部
  assert.deepEqual(PAGES[0], ['look', '外观'], '设置面板首个标签应为外观');
  assert.ok(!PAGES.some(([k]) => k === 'home'), '设置面板不应再有首页标签');
  registerPageRenderers(pages);
  PS.cfg = loadConfig('', []);
  syncActiveChar();
  for (const [name, fn] of Object.entries(pages)) {
    PS.page = name;
    const view = fn();
    const html = view.html();
    assert.equal(typeof html, 'string', `页面 ${name} html() 未返回字符串`);
    assert.ok(html.trim().length > 20, `页面 ${name} 渲染为空白`);
    if (name === 'look') {
      assert.ok(!html.includes('陪伴概览'), '陪伴概览已移互动页（interact.4）');
      for (const id of ['btn-hide', 'btn-recall', 'btn-quit']) {
        assert.ok(!html.includes(`id="${id}"`), `外观页内不应再有 ${id}（已上移标题区）`);
      }
      assert.ok(!html.includes('常用开关'), '常用开关区块应已移除');
    }
  }
});

// 13. 真实运行时冒烟测试：pet/main.js 依赖图与 HOLD_RING_LEN 完整导入校验
await test('运行时冒烟：pet/ 全部模块导入与关键常量（HOLD_RING_LEN 等）校验', async () => {
  const stateMod = await import('../src/js/pet/state.js');
  assert.equal(typeof stateMod.HOLD_RING_LEN, 'number');
  assert.ok(stateMod.HOLD_RING_LEN > 0);
  const mainSrc = fs.readFileSync(path.join(root, 'src/js/pet/main.js'), 'utf8');
  assert.ok(mainSrc.includes('HOLD_RING_LEN') && mainSrc.split('\n').slice(0, 10).some(l => l.includes('HOLD_RING_LEN')),
    'pet/main.js 必须导入 HOLD_RING_LEN');
});

// 14. 回归测试（Bug 1）：768×768 代理图与用户显式体型缩放与角色助手 1:1 一致（不被 1.85x 静默压小）
await test('回归测试：768 代理图大体型缩放（如 s=1.65）与多变体同名覆盖不被引擎静默压小', async () => {
  const { Engine } = await import('../src/js/engine/engine.js');
  // 桩 Image/fetch 使 Engine.load 可在 Node 中走完真实帧解析与缩放链路
  const origImage = globalThis.Image;
  const origCreateObj = globalThis.URL && globalThis.URL.createObjectURL;
  class FakeImg {
    constructor() { this.naturalWidth = 768; this.naturalHeight = 768; this.width = 768; this.height = 768; }
    set src(v) { this._src = v; queueMicrotask(() => this.onload && this.onload()); }
    get src() { return this._src || ''; }
  }
  globalThis.Image = FakeImg;
  try {
    const canvas = document.createElement('canvas');
    const eng = new Engine(canvas);
    let syncCalled = 0;
    eng._onDragSpinPadSync = () => { syncCalled++; };
    const spec = {
      id: 'test_scale_char',
      name: 'ScaleTest',
      builtin: false,
      rev: 1,
      defaultScale: 0.35,
      defaultAction: 'hang',
      canvas: { width: 600, height: 712, anchorX: 284, anchorY: 496, headTopY: 125, feetY: 605 },
      variants: [{ id: 'v1', name: 'V1', dir: '' }, { id: 'v2', name: 'V2', dir: '' }],
      bindings: { default: 'hang', drag: 'hang' },
      actions: [{
        id: 'hang',
        label: '挂起',
        category: 'idle',
        playback: 'loop',
        frameDur: 0.24,
        dwell: [4, 8],
        userEdited: true,
        frames: [{ file: 'hang.webp', ax: 384, ay: 384, s: 1.0 }],
        skinOverrides: {
          // 同名 webp 替换：未写 skinPose.file，但写了 noLegacyRef/proxySize/s=1.65
          v1: { ax: 384, ay: 384, s: 1.65, noLegacyRef: true, proxySize: 768, userEdited: true }
        },
        blink: { mode: 'off' },
        effects: {}
      }]
    };
    await eng.load(spec, 'v1', { assetRoot: 'assets' });
    const tr = eng.poseTransform.get('hang');
    assert.ok(tr, 'poseTransform 应包含 hang 动作');
    assert.ok(Math.abs(tr.s - 1.65) < 1e-6, `期望运行时体型 s=1.65 与预览一致，实际得到 ${tr.s}`);
    assert.ok(Math.abs(tr.effS - 1.65) < 1e-6, `期望 effS=1.65（代理图不误判 isHiRes），实际得到 ${tr.effS}`);
    assert.equal(typeof eng._onDragSpinPadSync, 'function', 'Engine.load 不得清空已注册的 _onDragSpinPadSync 回调');
    eng.dragging = true;
    eng.resize(true);
    assert.equal(syncCalled, 1, '拖拽中 resize 应触发已保留的 _onDragSpinPadSync');
  } finally {
    globalThis.Image = origImage;
    if (origCreateObj && globalThis.URL) globalThis.URL.createObjectURL = origCreateObj;
  }
});

// 15. 回归测试（Bug 2）：拖拽补边 deferShift 立即清屏、序列号防竞态、松手先切动作再缩窗
await test('回归测试：拖拽补边 deferShift 立即清空旧位图、序列号防过期提交且松手先切动作再缩窗', async () => {
  const { Engine } = await import('../src/js/engine/engine.js');
  const canvas = document.createElement('canvas');
  let clearCount = 0;
  const origGetCtx = canvas.getContext.bind(canvas);
  canvas.getContext = (...args) => {
    const ctx = origGetCtx(...args);
    const origClear = ctx.clearRect.bind(ctx);
    ctx.clearRect = (...cArgs) => { clearCount++; return origClear(...cArgs); };
    return ctx;
  };
  const eng = new Engine(canvas);
  eng.CW = 600; eng.CH = 712;
  eng.resize();
  clearCount = 0;
  const r1 = eng.setDragSpinPad(true, { deferShift: true });
  assert.equal(r1.changed, true);
  assert.ok(r1.seq > 0, 'setDragSpinPad 应返回递增 seq');
  assert.ok(clearCount >= 1, 'deferShift=true 时必须立即 clearRect 清空旧姿态像素');
  assert.equal(eng._dragPadDeferred, true);
  // 模拟快速松手产生新 seq 后，旧 seq 的异步 commit 被忽略
  const r2 = eng.setDragSpinPad(false, { deferShift: true });
  assert.equal(r2.changed, true);
  assert.ok(r2.seq > r1.seq);
  eng.commitDragSpinPadCanvas(1.0, r1.seq);
  assert.equal(eng._dragPadDeferred, true, '过期 seq 的 commitDragSpinPadCanvas 必须被忽略');
  eng.commitDragSpinPadCanvas(1.0, r2.seq);
  assert.equal(eng._dragPadDeferred, false, '最新 seq 的 commitDragSpinPadCanvas 应正常解除延迟');

  // 源码顺序守卫：onPointerUp / abortDrag / finishRingDrag 均须先切换动作再调用 syncDragSpinPad(false)
  const physSrc = fs.readFileSync(path.join(root, 'src/js/pet/physics.js'), 'utf8');
  const upBody = physSrc.slice(physSrc.indexOf('export function onPointerUp'), physSrc.indexOf('export function noteTap'));
  assert.ok(upBody.indexOf('engine.setAction(') > 0 && upBody.indexOf('engine.setAction(') < upBody.indexOf('syncDragSpinPad(false)'),
    'onPointerUp 必须先 engine.setAction 再 syncDragSpinPad(false)');
  const abortBody = physSrc.slice(physSrc.indexOf('export function abortDrag'), physSrc.indexOf('export function startHold'));
  assert.ok(abortBody.indexOf('engine.setAction(') > 0 && abortBody.indexOf('engine.setAction(') < abortBody.indexOf('syncDragSpinPad(false)'),
    'abortDrag 必须先 engine.setAction 再 syncDragSpinPad(false)');
  const ringSrc = fs.readFileSync(path.join(root, 'src/js/pet/ring.js'), 'utf8');
  const ringEnd = ringSrc.slice(ringSrc.indexOf('export function finishRingDrag'));
  assert.ok(ringEnd.indexOf('engine.setAction(') > 0 && ringEnd.indexOf('engine.setAction(') < ringEnd.indexOf('syncDragSpinPad(false)'),
    'finishRingDrag 必须先 engine.setAction 再 syncDragSpinPad(false)');
});

// 16. 回归测试（桌面端常驻 spinPad）：抓起/松手零扩缩窗、零画布重置、零延迟提交
await test('回归测试：alwaysSpinPad 模式下抓起与松手零扩缩窗、零画布原点偏移', async () => {
  const { Engine } = await import('../src/js/engine/engine.js');
  const canvas = document.createElement('canvas');
  const eng = new Engine(canvas);
  eng.alwaysSpinPad = true;
  eng.CW = 600; eng.CH = 712;
  eng.resize();
  const w0 = canvas.width;
  const h0 = canvas.height;
  assert.ok(eng.spinPadLc > 0 || eng.spinPadRc > 0 || eng.spinPadTc > 0 || eng.spinPadBc > 0,
    'alwaysSpinPad=true 时 resize 应预分配旋转留白');
  assert.ok(w0 > eng.W || h0 > eng.H, 'alwaysSpinPad=true 时画布应包含旋转留白');
  const rOn = eng.setDragSpinPad(true, { deferShift: true });
  assert.equal(rOn.changed, false, '抓起时窗口与画布尺寸不得变动');
  assert.equal(eng._dragPadDeferred, false, '抓起时不得进入延迟绘制状态');
  assert.equal(canvas.width, w0);
  assert.equal(canvas.height, h0);
  const rOff = eng.setDragSpinPad(false, { deferShift: true });
  assert.equal(rOff.changed, false, '松手时窗口与画布尺寸不得变动');
  assert.equal(eng._dragPadDeferred, false, '松手时不得进入延迟绘制状态');
  assert.equal(canvas.width, w0);
  assert.equal(canvas.height, h0);
  const mainSrc = fs.readFileSync(path.join(root, 'src/js/pet/main.js'), 'utf8');
  assert.ok(mainSrc.includes('if (bridge.isDesktop()) engine.alwaysSpinPad = true;'),
    'pet/main.js 必须在桌面端启用 engine.alwaysSpinPad = true');
});

// 17. 回归测试（WebP 全链路压缩）：导入（含附带图/追加图）、抠图、GIF 拆帧与导出 ZIP 均统一输出 WebP 并同步改写 manifest
await test('回归测试：WebP 编码质量与导入/抠图/导出 ZIP manifest 路径改写全链路', async () => {
  const webpMod = await import('../src/js/calibrator/webp_utils.js');
  assert.ok(webpMod.WEBP_ENCODE_QUALITY > 0.5 && webpMod.WEBP_ENCODE_QUALITY < 1.0,
    `WEBP_ENCODE_QUALITY 应为高性价比有损压缩质量（如 0.88），实际 ${webpMod.WEBP_ENCODE_QUALITY}`);
  assert.equal(webpMod.ensureWebpExt('actions/a.png'), 'actions/a.webp');
  assert.equal(webpMod.ensureWebpExt('actions/a.JPEG'), 'actions/a.webp');
  assert.equal(webpMod.ensureWebpExt('actions/a.bmp'), 'actions/a.webp');
  assert.equal(webpMod.isWebpBytes(new Uint8Array([0x52,0x49,0x46,0x46,0,0,0,0,0x57,0x45,0x42,0x50])), true);
  assert.equal(webpMod.isWebpBytes(new Uint8Array([0x89,0x50,0x4e,0x47,0,0,0,0,0,0,0,0])), false);

  assert.equal(typeof webpMod.rewriteManifestExportPaths, 'function');
  const manifest = {
    avatar: 'avatar.png',
    variants: [
      { id: 'v1', dir: 'v1', avatar: 'v1_head.jpg' },
      { id: 'v2', dir: 'v2', avatar: 'v2_head.png' }
    ],
    actions: [
      {
        id: 'idle',
        frames: [{ file: 'actions/idle.png' }, { file: 'actions/dance.gif' }],
        blink: { mode: 'frame', closedFile: 'actions/idle_closed.png' },
        projectile: { file: 'items/star.png' },
        skinOverrides: {
          v2: {
            file: 'actions/idle_v2.jpg',
            blink: { closedFile: 'actions/idle_v2_closed.png' },
            projectile: { file: 'items/star_v2.png' }
          }
        }
      }
    ]
  };
  const remap = new Map([
    ['avatar.png', 'avatar.webp'],
    ['v1/v1_head.jpg', 'v1/v1_head.webp'],
    ['v2/v2_head.png', 'v2/v2_head.webp'],
    ['v1/actions/idle.png', 'v1/actions/idle.webp'],
    ['v1/actions/idle_closed.png', 'v1/actions/idle_closed.webp'],
    ['v1/items/star.png', 'v1/items/star.webp'],
    ['v2/actions/idle_v2.jpg', 'v2/actions/idle_v2.webp'],
    ['v2/actions/idle_v2_closed.png', 'v2/actions/idle_v2_closed.webp'],
    ['v2/items/star_v2.png', 'v2/items/star_v2.webp']
  ]);
  webpMod.rewriteManifestExportPaths(manifest, remap);
  assert.equal(manifest.avatar, 'avatar.webp');
  assert.equal(manifest.variants[0].avatar, 'v1_head.webp');
  assert.equal(manifest.variants[1].avatar, 'v2_head.webp');
  assert.equal(manifest.actions[0].frames[0].file, 'actions/idle.webp');
  assert.equal(manifest.actions[0].frames[1].file, 'actions/dance.gif', 'GIF 动图不得改写为 .webp');
  assert.equal(manifest.actions[0].blink.closedFile, 'actions/idle_closed.webp');
  assert.equal(manifest.actions[0].projectile.file, 'items/star.webp');
  assert.equal(manifest.actions[0].skinOverrides.v2.file, 'actions/idle_v2.webp');
  assert.equal(manifest.actions[0].skinOverrides.v2.blink.closedFile, 'actions/idle_v2_closed.webp');
  assert.equal(manifest.actions[0].skinOverrides.v2.projectile.file, 'items/star_v2.webp');

  // 源码守卫：抠图、GIF 拆帧、追加图片、导入剩余静态图及导出 ZIP 均走 WebP 编码
  const mediaSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/media.js'), 'utf8');
  const matteBody = mediaSrc.slice(mediaSrc.indexOf('export async function applyMatteToFrame'));
  assert.ok(matteBody.includes('canvasToRuntimeProxyBytes(matted)'), 'applyMatteToFrame 必须通过 canvasToRuntimeProxyBytes 编码 WebP');
  const impSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/importer.js'), 'utf8');
  assert.ok(impSrc.includes('compressRemainingStaticAssetsToWebp'), 'importer.js 必须压缩剩余静态素材（avatar/projectile 等）为 WebP');
  const calMainSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/main.js'), 'utf8');
  const appendBody = calMainSrc.slice(calMainSrc.indexOf('export async function appendPickedImageFiles'), calMainSrc.indexOf('export async function getRawSampleForCurrentFrame'));
  assert.ok(appendBody.includes('transcodeBytesToWebp'), 'appendPickedImageFiles 必须将追加静态图压缩为 WebP');
});

// 18. 回归测试（多眼分组异步眨眼 + 单眼侧脸兼容 + 微动流畅度升级）
await test('回归测试：多眼分组异步眨眼、单眼侧脸兼容与微动 60 步亚像素流畅度', async () => {
  const mathMod = await import('../src/js/shared/math.js');
  const eyesMod = await import('../src/js/eyes.js');
  const mmMod = await import('../src/js/engine/micro_motion.js');
  const { Engine } = await import('../src/js/engine/engine.js');

  // 1) normBox 保留可选第 6 项眼组索引，组 0 省略保持向后兼容
  assert.deepEqual(mathMod.normBox(null, [10, 20, 50, 40]), [10, 20, 50, 40]);
  assert.deepEqual(mathMod.normBox(null, [10, 20, 50, 40, 12]), [10, 20, 50, 40, 12]);
  assert.deepEqual(mathMod.normBox(null, [10, 20, 50, 40, 12, 0]), [10, 20, 50, 40, 12]);
  assert.deepEqual(mathMod.normBox(null, [10, 20, 50, 40, 0, 2]), [10, 20, 50, 40, 0, 2]);
  assert.deepEqual(mathMod.normBox(null, [10, 20, 50, 40, -8.5, 9]), [10, 20, 50, 40, -8.5, 3]);

  // 2) eyes.js 常量与分组函数（兼容单眼/侧脸、双角色 4 眼、多组最多 8 眼）
  assert.equal(eyesMod.MAX_EYE_BOXES, 8);
  assert.equal(eyesMod.MAX_EYE_GROUPS, 4);
  assert.equal(eyesMod.eyeBoxGroup([10, 10, 30, 30]), 0);
  assert.equal(eyesMod.eyeBoxGroup([10, 10, 30, 30, 5, 1]), 1);
  assert.equal(eyesMod.eyeBoxGroup([10, 10, 30, 30, 0, -2]), 0);
  const singleEye = eyesMod.groupEyeBoxes([[100, 120, 140, 150, 10]]);
  assert.equal(singleEye.length, 1);
  assert.equal(singleEye[0].group, 0);
  assert.equal(singleEye[0].boxes.length, 1);
  const dualChar = eyesMod.groupEyeBoxes([
    [10, 10, 30, 25],
    [40, 10, 60, 25],
    [110, 15, 130, 30, 0, 1],
    [140, 15, 160, 30, -5, 1]
  ]);
  assert.equal(dualChar.length, 2);
  assert.equal(dualChar[0].group, 0);
  assert.equal(dualChar[0].boxes.length, 2);
  assert.equal(dualChar[1].group, 1);
  assert.equal(dualChar[1].boxes.length, 2);

  // 3) 微动量化步数与引擎多组独立异步眨眼状态机
  assert.ok(mmMod.MICRO_QUANT_STEPS >= 60, `MICRO_QUANT_STEPS 应 >= 60，实际 ${mmMod.MICRO_QUANT_STEPS}`);
  assert.ok(mmMod.LEG_SWING_STEPS >= 48, `LEG_SWING_STEPS 应 >= 48，实际 ${mmMod.LEG_SWING_STEPS}`);

  const mkMockCanvas = (w = 128, h = 128) => {
    const ops = [];
    const ctxObj = {
      globalAlpha: 1,
      imageSmoothingEnabled: true,
      imageSmoothingQuality: 'high',
      clearRect() {},
      drawImage(src) { ops.push({ src, alpha: this.globalAlpha }); },
      save() {},
      restore() {},
      translate() {},
      rotate() {},
      scale() {},
      setTransform() {},
      getImageData(_x, _y, cw, ch) { return { width: cw, height: ch, data: new Uint8ClampedArray(cw * ch * 4) }; },
      createImageData(cw, ch) { return { width: cw, height: ch, data: new Uint8ClampedArray(cw * ch * 4) }; },
      putImageData() {}
    };
    return { width: w, height: h, _ops: ops, _ctx: ctxObj, getContext() { return ctxObj; } };
  };
  const baseImg = mkMockCanvas(128, 128);
  const patchG0 = mkMockCanvas(128, 128);
  const patchG1 = mkMockCanvas(128, 128);
  const viewCanvas = mkMockCanvas(256, 256);
  const eng = new Engine(viewCanvas);
  eng.scale = 1;
  eng.dpr = 1;
  eng.winScale = 1;
  eng._webDpr = 1;
  eng.W = 128;
  eng.petH = 128;
  eng.headroom = 0;
  eng.act = 'idle';
  eng.actT0 = 10;
  eng.charSpec = {
    id: 'dual_test',
    actionMap: new Map([
      ['idle', {
        id: 'idle',
        blink: { mode: 'auto', gap: [2, 4], dur: [0.15, 0.25] },
        effects: {
          microMotion: { enabled: true, mode: 'sway', amp: 6, period: 3, box: [0.2, 0.5, 0.8, 0.9] }
        }
      }]
    ])
  };
  eng.actionFrames = new Map([
    ['idle', [{
      idx: 0,
      canvas: baseImg,
      closedCanvas: null,
      closedGroups: [
        { group: 0, canvas: patchG0 },
        { group: 1, canvas: patchG1 }
      ],
      ax: 64, ay: 100, s: 1, w: 128, h: 128
    }]]
  ]);
  eng.stage = mkMockCanvas(128, 128);
  eng.stageCtx = eng.stage.getContext('2d');
  eng.blinkBuf = mkMockCanvas(128, 128);
  eng.blinkBufCtx = eng.blinkBuf.getContext('2d');
  eng._sc = (_k, src) => src;
  assert.equal(eng.hasActiveMicroMotion(), true, '含启用的微动配置时 hasActiveMicroMotion() 必须返回 true');

  // 独立分组异步眨眼：仅组 0 闭眼时只叠加 patchG0，不叠加 patchG1
  eng.blinkGroupStates.set(0, { blinkT0: 19.9, blinkDur: 0.2, nextBlink: 25 });
  eng.blinkGroupStates.set(1, { blinkT0: 0, blinkDur: 0.2, nextBlink: 25 });
  assert.equal(eng.needsRender(20.0), true);
  eng.render(20.0);
  assert.ok(eng.blinkBuf._ops.some(o => o.src === baseImg), '异步眨眼合成应先绘制底图');
  assert.ok(eng.blinkBuf._ops.some(o => o.src === patchG0), '组 0 闭眼时应叠加组 0 补丁');
  assert.ok(!eng.blinkBuf._ops.some(o => o.src === patchG1), '组 1 睁眼时不得叠加组 1 补丁');

  // 双组同时闭眼重叠时，两组补丁同时叠加且互不覆盖
  eng.blinkBuf._ops.length = 0;
  eng.blinkGroupStates.set(1, { blinkT0: 19.92, blinkDur: 0.2, nextBlink: 25 });
  eng.render(20.01);
  assert.ok(eng.blinkBuf._ops.some(o => o.src === patchG0) && eng.blinkBuf._ops.some(o => o.src === patchG1),
    '双组同时闭眼时必须同时叠加 patchG0 与 patchG1');
  assert.equal(eng.tryBlink(30), true, '多眼组动作 tryBlink() 应返回 true');
  assert.ok(eng.blinkGroupStates.get(1).blinkT0 > eng.blinkGroupStates.get(0).blinkT0, 'tryBlink() 多眼组应错峰启动 blinkT0');

  // 关闭微动后 hasActiveMicroMotion() 应返回 false
  eng.charSpec.actionMap.get('idle').effects.microMotion.enabled = false;
  assert.equal(eng.hasActiveMicroMotion(), false, '关闭微动后 hasActiveMicroMotion() 必须返回 false');

  // 4) 源码守卫：角色助手、引擎与主循环协同一致
  const calHtml = fs.readFileSync(path.join(root, 'src/calibrator.html'), 'utf8');
  assert.ok(calHtml.includes('id="eyeGroupSelect"'), 'calibrator.html 必须包含眼组选择器 #eyeGroupSelect');
  const calMain = fs.readFileSync(path.join(root, 'src/js/calibrator/main.js'), 'utf8');
  assert.ok(!calMain.includes('if (list.length >= 2) list.shift()'), 'main.js 不得再限制眼睛选区最多 2 个');
  assert.ok(calMain.includes('MAX_EYE_BOXES'), 'main.js 必须使用 MAX_EYE_BOXES 上限');
  assert.ok(calMain.includes('eyeGroupSelect'), 'main.js 必须绑定 #eyeGroupSelect 事件');
  const calGeo = fs.readFileSync(path.join(root, 'src/js/calibrator/geometry.js'), 'utf8');
  assert.ok(calGeo.includes('fixed.length >= 1'), 'geometry.js 必须兼容单眼/侧脸（fixed.length >= 1）');
  assert.ok(!calGeo.includes('fixed.length >= 2'), 'geometry.js 不得残留 fixed.length >= 2 限制');
  const calRen = fs.readFileSync(path.join(root, 'src/js/calibrator/renderer.js'), 'utf8');
  assert.ok(calRen.includes('synthClosedGroupPatch'), 'renderer.js 必须支持多眼组异步眨眼预览');
  const calImp = fs.readFileSync(path.join(root, 'src/js/calibrator/importer.js'), 'utf8');
  assert.ok(calImp.includes('box.length >= 6'), 'importer.js remapPixelBoxWithMeta 必须保留第 6 项眼组索引');
  const petMain = fs.readFileSync(path.join(root, 'src/js/pet/main.js'), 'utf8');
  assert.ok(petMain.includes('hasActiveMicroMotion'), 'pet/main.js isHighRateTick 必须接入 hasActiveMicroMotion()');
  const mmSrc = fs.readFileSync(path.join(root, 'src/js/engine/micro_motion.js'), 'utf8');
  const microOneBody = mmSrc.slice(mmSrc.indexOf('_microMotionOne('));
  assert.ok(!microOneBody.includes('dx = Math.round('), '_microMotionOne 不得对 dx 做 Math.round 整数截断');
});

// 19. 回归测试（统一绝对大小 5-150，默认 30，锚定默认动作实际有效像素高度）
await test('回归测试：统一绝对大小 5-150（默认 30，10=1×Win10任务栏40px）跨分辨率一致', async () => {
  const cfgMod = await import('../src/js/config.js');
  const { Engine } = await import('../src/js/engine/engine.js');
  assert.equal(cfgMod.SCALE_MIN, 0.005, 'SCALE_MIN 应下调至 0.005 以支持高分角色小数值');
  assert.equal(cfgMod.SIZE_MIN, 10, 'SIZE_MIN 应为 10');
  assert.equal(cfgMod.SIZE_MAX, 150, 'SIZE_MAX 应为 150');
  assert.equal(cfgMod.DEFAULT_SIZE, 35, 'DEFAULT_SIZE 应为 35（140px）');
  assert.equal(cfgMod.SIZE_PX_PER_UNIT, 4, 'SIZE_PX_PER_UNIT 应为 4（10 = 40px Win10 任务栏高度）');
  assert.equal(cfgMod.PET_MAX_EFFECTIVE_WIDTH_PX, 768, 'PET_MAX_EFFECTIVE_WIDTH_PX 应为 768px');

  // 跨分辨率一致性：不同有效高度的角色在 size=20 时，实际有效显示高度均为 20 * 4 = 80px
  for (const effH of [320, 480, 1024, 2048]) {
    const m = { effH, effW: effH * 0.8 };
    const s20 = cfgMod.sizeToScale(20, m);
    assert.ok(Math.abs(s20 * effH - 80) < 1e-6, `effH=${effH} 在 size=20 时有效高度应为 80px`);
    assert.equal(cfgMod.scaleToSize(s20, m), 20, `effH=${effH} scaleToSize 往返应为 20`);
    const s10 = cfgMod.sizeToScale(10, m);
    assert.ok(Math.abs(s10 * effH - 40) < 1e-6, `effH=${effH} 在 size=10 时有效高度应为 40px（1×任务栏）`);
    const s5 = cfgMod.sizeToScale(5, m);
    assert.ok(Math.abs(s5 * effH - 40) < 1e-6, `effH=${effH} 在 size=5 时应钳制到 SIZE_MIN=10（40px）`);
    const s150 = cfgMod.sizeToScale(150, m);
    assert.ok(Math.abs(s150 * effH - 600) < 1e-6, `effH=${effH} 在 size=150 时有效高度应为 600px`);
  }

  // 超宽角色宽度封顶：1600×200 在 size=150 时理论宽 4800px，应被 768px 宽上限约束
  const wideM = { effW: 1600, effH: 200 };
  const wideBounds = cfgMod.effectiveScaleBoundsForMetrics(wideM);
  assert.ok(Math.abs(wideBounds.maxSc * wideM.effW - 768) < 1e-6, '超宽角色最大缩放应受 768px 有效宽度封顶');

  const c = globalThis.document.createElement('canvas');
  c.width = 256; c.height = 256;
  const eng = new Engine(c);
  eng.CW = 2048; eng.CH = 2048;
  eng.defaultEffectiveW = 1200;
  eng.defaultEffectiveH = 1600;
  const b2k = cfgMod.effectiveScaleBoundsForMetrics(eng.getEffectiveMetrics());
  eng.minScale = b2k.minSc;
  eng.maxScale = b2k.maxSc;
  eng.setSize(1);
  assert.equal(eng.getDisplaySize(), 10, '低于 SIZE_MIN 应钳制到 10');
  eng.setSize(20);
  assert.equal(eng.getDisplaySize(), 20, 'setSize(20) 应准确得到 20');
  assert.ok(Math.abs(eng.scale * 1600 - 80) < 1e-6, '2K 角色 size=20 时有效高度应为 80px');
  eng.setSize(999);
  assert.equal(eng.getDisplaySize(), 150, '超过 SIZE_MAX 应钳制到 150');

  // 源码守卫：pet/main.js 与 pet/seat.js 无硬编码 0.15，panel/store.js 使用 5~150 无百分号输入
  const petMain = fs.readFileSync(path.join(root, 'src/js/pet/main.js'), 'utf8');
  assert.ok(!petMain.includes(', 0.15, 4'), 'pet/main.js 不得残留硬编码 0.15 下限');
  const petSeat = fs.readFileSync(path.join(root, 'src/js/pet/seat.js'), 'utf8');
  assert.ok(!petSeat.includes(', 0.15, 4'), 'pet/seat.js 不得残留硬编码 0.15 下限');
  const storeSrc = fs.readFileSync(path.join(root, 'src/js/panel/store.js'), 'utf8');
  assert.ok(storeSrc.includes('min="${SIZE_MIN}" max="${SIZE_MAX}"') && storeSrc.includes('type="number"'),
    'panel/store.js 必须使用 SIZE_MIN~SIZE_MAX 绝对数值滑杆与输入框');
  assert.ok(!storeSrc.includes('<span class="scale-unit">%</span>'),
    'panel/store.js 大小输入控件不得再带百分号单位');
});

// 20. 回归测试（最小尺寸 120px 保底、多屏接缝防误吸与 Android 测试版独立包名隔离）
await test('回归测试：120px 最小尺寸保底、多屏接缝防异常吸附与 Android 测试版独立包名', async () => {
  const geoSrc = fs.readFileSync(path.join(root, 'src/js/pet/geometry.js'), 'utf8');
  const physSrc = fs.readFileSync(path.join(root, 'src/js/pet/physics.js'), 'utf8');

  // 1) visibleNeed 不得超过本体自身宽高，杜绝小尺寸下 petReachable 恒为 false 死循环拉回
  assert.ok(geoSrc.includes('Math.min(bw * maxRatio, Math.max(20 * sc, bw * frac))'), 'visibleNeed.w 必须受本体宽 bw * maxRatio 上限约束');
  assert.ok(geoSrc.includes('Math.min(bh * maxRatio, Math.max(20 * sc, bh * frac))'), 'visibleNeed.h 必须受本体高 bh * maxRatio 上限约束');
  const mNeed = geoSrc.match(/export function visibleNeed\(lay, frac, s\) \{[\s\S]*?\n\}/);
  assert.ok(mNeed, '应存在 visibleNeed 函数');
  const evalVisibleNeed = new Function('S', 'BODY_X0', 'BODY_X1', 'headLine', 'footLine',
    mNeed[0].replace(/^export /, '') + '\nreturn visibleNeed;')(
    { coordScale: 1 }, 0.16, 0.84, (l, s) => l.headTopY * s, (l, s) => l.feetY * s
  );
  const tinyLay = { W: 24, H: 90, baseW: 24, baseH: 90, headTopY: 60, feetY: 88 };
  const need = evalVisibleNeed(tinyLay, 0.75, 1);
  assert.ok(need.w <= 24 * 0.68 + 1e-6 && need.h <= 28 + 1e-6, 'visibleNeed 不得超过本体自身宽高');

  // 2) 多屏接缝判定与跨屏过期 snapRect 防护
  const mShared = physSrc.match(/export function isSharedMonitorEdge\([\s\S]*?\n\}/);
  assert.ok(mShared, 'physics.js 应导出 isSharedMonitorEdge');
  const evalShared = new Function('S', mShared[0].replace(/^export /, '') + '\nreturn isSharedMonitorEdge;')({ monitors: [] });
  const mons = [
    { x: 0, y: 0, w: 1920, h: 1080, work_x: 0, work_y: 0, work_w: 1920, work_h: 1040, scale: 1 },
    { x: 1920, y: 0, w: 2560, h: 1440, work_x: 1920, work_y: 0, work_w: 2560, work_h: 1400, scale: 1.5 }
  ];
  assert.equal(evalShared(mons[0], 'right', 1910, 500, mons), true, '左屏右边应识别为双屏内部接缝');
  assert.equal(evalShared(mons[1], 'left', 1930, 500, mons), true, '右屏左边应识别为双屏内部接缝');
  assert.equal(evalShared(mons[0], 'left', 10, 500, mons), false, '左屏最左侧为真正屏幕外边');
  assert.equal(evalShared(mons[1], 'right', 4470, 500, mons), false, '右屏最右侧为真正屏幕外边');
  assert.ok(physSrc.includes('!isSharedMonitorEdge(mon, side, hx, hy)'), 'nearestEdge 必须过滤多屏内部接缝');
  assert.ok(physSrc.includes('rectOverlapsMon'), 'snapDrag 必须校验 snapRect 与当前显示器重叠');
  assert.ok(physSrc.includes('Math.max(84 * s, (lay.baseH || lay.H) * s * 0.45)'), 'maybeSnapEdge 阈值下限应随小尺寸收敛');

  // 3) Android 测试版包名隔离与 FileProvider 占位符守卫
  const gradle = fs.readFileSync(path.join(root, 'android/app/build.gradle.kts'), 'utf8');
  assert.ok(gradle.includes('applicationId = "com.dazhuang.pet.beta"'), 'Android 测试版必须使用独立包名 com.dazhuang.pet.beta');
  assert.ok(gradle.includes('namespace = "com.dazhuang.pet"'), 'Android namespace 应保持 com.dazhuang.pet 以兼容 Kotlin 包结构');
  const manifest = fs.readFileSync(path.join(root, 'android/app/src/main/AndroidManifest.xml'), 'utf8');
  assert.ok(manifest.includes('${applicationId}.fileprovider'), 'AndroidManifest FileProvider 必须使用 ${applicationId} 占位符');
  const stringsXml = fs.readFileSync(path.join(root, 'android/app/src/main/res/values/strings.xml'), 'utf8');
  assert.ok(stringsXml.includes('大壮 Beta'), 'Android 测试版应用名应区分显示为 大壮 Beta');
  const setupSrc = fs.readFileSync(path.join(root, 'src/js/panel/page_setup.js'), 'utf8');
  assert.ok(setupSrc.includes('大壮 Beta') && setupSrc.includes('跨通道安装包将作为独立应用共存安装'), '设置页应明确提示跨通道更新与共存机制');
});

// 21. 回归测试（切换角色防闪动/防误触发落地翻滚 & 无敲键盘动作不触发飘键动画）
await test('回归测试：切换角色延迟提交画布防移位闪动/防翻滚 & 无敲键盘动作不飘键', async () => {
  const { Engine } = await import('../src/js/engine/engine.js');
  const c = globalThis.document.createElement('canvas');
  c.width = 180; c.height = 280;
  c.style.width = '180.00px'; c.style.height = '280.00px';
  const eng = new Engine(c);

  // 1) 无敲键盘动作的新建角色：addBubble 不得生成飘动按键或抖手
  eng.charSpec = {
    id: 'custom_no_typing',
    canvas: { width: 600, height: 600, anchorX: 300, anchorY: 450 },
    bindings: { default: 'idle' },
    actions: [{ id: 'idle', name: '待机', category: 'idle', frames: [{ file: 'idle.webp' }] }],
    actionMap: new Map([['idle', { id: 'idle', name: '待机', category: 'idle', effects: {} }]])
  };
  eng.actionFrames = new Map([['idle', [{ canvas: c, dur: 0.24, transform: { dx: 0, dy: 0, s: 1, effS: 1 } }]]]);
  eng.act = 'idle';
  eng.bubbles = [];
  eng.handT0 = -99;
  assert.equal(eng.addBubble('K', 10), false, '无 typing 动作时 addBubble 必须返回 false');
  assert.equal(eng.bubbles.length, 0, '无 typing 动作时不得生成飘动按键');
  assert.equal(eng.handT0, -99, '无 typing 动作时不得触发敲键抖手动画');

  // 有 typing 动作时正常生成飘动按键
  eng.charSpec.bindings.typing = 'typing';
  eng.charSpec.actionMap.set('typing', { id: 'typing', name: '敲键盘', category: 'trigger', effects: { typingBubbles: { enabled: true } } });
  eng.actionFrames.set('typing', [{ canvas: c, dur: 0.24, transform: { dx: 0, dy: 0, s: 1, effS: 1 } }]);
  eng.poseTransform.set('typing', { dx: 0, dy: 0, s: 1, effS: 1, rawCW: 600, rawCH: 600 });
  eng.resize(false, false);
  eng.addBubble('A', 12);
  assert.equal(eng.bubbles.length, 1, '存在 typing 动作时应正常生成飘动按键');

  // 2) 角色切换延迟提交画布：deferCanvas=true 时不提前改 DOM canvas 尺寸且 render 静默，commitReloadCanvas 后立即生效
  const oldW = c.width, oldH = c.height;
  eng.CW = 1024; eng.CH = 1024;
  eng.scale = 0.5;
  eng.resize(false, true);
  assert.equal(eng._reloadResizeDeferred, true, 'deferCanvas=true 应置位 _reloadResizeDeferred');
  assert.equal(c.width, oldW, '窗口未落定前不得提前修改 canvas.width');
  assert.equal(c.height, oldH, '窗口未落定前不得提前修改 canvas.height');
  eng.commitReloadCanvas(15);
  assert.equal(eng._reloadResizeDeferred, false, 'commitReloadCanvas 应解除延迟标志');
  assert.ok(c.width !== oldW || c.height !== oldH, 'commitReloadCanvas 后应同步提交新画布尺寸');

  // 3) 源码守卫：main.js / seat.js / reactions.js 协同防闪动、防误翻滚、防无敲键飘字
  const mainSrc = fs.readFileSync(path.join(root, 'src/js/pet/main.js'), 'utf8');
  assert.ok(mainSrc.includes('if (!needReload)') && mainSrc.includes('deferResize: !firstLoad'),
    'pet/main.js 切换角色不得在 reloadCharacter 前提前套用新角色 scale/hip，且需启用 deferResize');
  assert.ok(mainSrc.includes('S.noFallUntil = Math.max(S.noFallUntil || 0, now() + 3.0)') && mainSrc.includes('engine.commitReloadCanvas()'),
    'pet/main.js 切换角色后须等待窗口落位再 commitReloadCanvas 并屏蔽误触发自由落体');
  const seatSrc = fs.readFileSync(path.join(root, 'src/js/pet/seat.js'), 'utf8');
  assert.ok(seatSrc.includes('S.reloading') && seatSrc.includes('S.noFallUntil'),
    'pet/seat.js 必须在重载期暂停 applySeat 并在切换宽限期内屏蔽落地翻滚');
  const reactSrc = fs.readFileSync(path.join(root, 'src/js/pet/reactions.js'), 'utf8');
  assert.ok(reactSrc.includes('if (!typingAct || !engine.hasAction(typingAct)) return;'),
    'pet/reactions.js 必须在无 typing 动作时直接返回，不得调用 addBubble');
});

// 22. 回归测试（多帧 WebP 动图导入 + 设置页取消自动回顶 + 取消委屈动作单独晃动）
await test('回归测试：多帧 WebP 识别与保帧导入、设置页保持滚动位置、取消委屈动作 hugSway 晃动', async () => {
  const { isAnimatedWebpBytes, isGifBytes, isAnimatedImageBytes } = await import('../src/js/calibrator/webp_utils.js');
  const ascii = (s) => Uint8Array.from([...s].map((ch) => ch.charCodeAt(0)));
  const concat = (...arrs) => {
    const out = new Uint8Array(arrs.reduce((n, a) => n + a.length, 0));
    let o = 0;
    for (const a of arrs) { out.set(a, o); o += a.length; }
    return out;
  };
  const u32le = (n) => new Uint8Array([n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255]);

  // 1) 静态 WebP（VP8 / VP8X 无动画标志）不应误判为动图
  const staticVp8 = concat(ascii('RIFF'), u32le(20), ascii('WEBP'), ascii('VP8 '), u32le(8), new Uint8Array(8));
  const staticVp8x = concat(ascii('RIFF'), u32le(22), ascii('WEBP'), ascii('VP8X'), u32le(10), new Uint8Array([0x10, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
  assert.equal(isAnimatedWebpBytes(staticVp8), false, '静态 VP8 WebP 应返回 false');
  assert.equal(isAnimatedWebpBytes(staticVp8x), false, '仅含透明通道的静态 VP8X WebP 应返回 false');

  // 2) 多帧动态 WebP（VP8X bit1=0x02 或含 ANIM/ANMF 块）应准确识别
  const animVp8x = concat(ascii('RIFF'), u32le(22), ascii('WEBP'), ascii('VP8X'), u32le(10), new Uint8Array([0x12, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
  const animChunk = concat(ascii('RIFF'), u32le(26), ascii('WEBP'), ascii('ANIM'), u32le(6), new Uint8Array(6), ascii('ANMF'), u32le(0));
  assert.equal(isAnimatedWebpBytes(animVp8x), true, '带动画标志位 0x02 的 VP8X WebP 应识别为动图');
  assert.equal(isAnimatedWebpBytes(animChunk), true, '含 ANIM/ANMF 块的 WebP 应识别为动图');
  assert.equal(isAnimatedImageBytes(animVp8x), true, 'isAnimatedImageBytes 应识别多帧 WebP');
  assert.equal(isGifBytes(ascii('GIF89a......')), true, 'isGifBytes 应识别 GIF89a');

  // 多帧 WebP 导入链路源码守卫
  const decSrc = fs.readFileSync(path.join(root, 'src/js/anim_decoder.js'), 'utf8');
  assert.ok(decSrc.includes('sniffAnimatedMime') && decSrc.includes('decoder.completed'),
    'anim_decoder.js 必须通过字节嗅探 MIME 并等待 decoder.completed 后读取完整帧数');
  const mediaSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/media.js'), 'utf8');
  assert.ok(mediaSrc.includes('isAnimatedWebpBytes(bytes)'),
    'calibrator/media.js transcodeBytesToWebp 必须原样保留多帧 WebP 字节');
  const impSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/importer.js'), 'utf8');
  assert.ok(impSrc.includes('isAnimatedWebpBytes'),
    'calibrator/importer.js 导入时不得将多帧 WebP 当作单帧压缩');
  const ioSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/io.js'), 'utf8');
  assert.ok(ioSrc.includes('isAnimatedWebpBytes'),
    'calibrator/io.js 导出时不得将多帧 WebP 拍平成单帧');
  const calMainSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/main.js'), 'utf8');
  assert.ok(calMainSrc.includes('decoded.frames.length > 1') && calMainSrc.includes('act.frames.splice(safeIdx + 1, 0'),
    'calibrator/main.js 单帧替换导入多帧 WebP/GIF 时必须展开插入全部后续帧');

  // 3) 设置页取消自动回顶守卫
  const storeSrc = fs.readFileSync(path.join(root, 'src/js/panel/store.js'), 'utf8');
  assert.ok(storeSrc.includes('scrollByPage') && storeSrc.includes('restoreScroll'),
    'panel/store.js renderPanel 必须记录并恢复各页滚动位置');
  assert.ok(!storeSrc.includes('scrollToRingAfterRender'),
    'panel/store.js 不得残留 scrollToRingAfterRender 自动滚动跳转');
  const setupSrc = fs.readFileSync(path.join(root, 'src/js/panel/page_setup.js'), 'utf8');
  assert.ok(!setupSrc.includes('scrollIntoView'), 'page_setup.js 不得调用 scrollIntoView 自动跳转滚动位置');
  const remindSrc = fs.readFileSync(path.join(root, 'src/js/panel/page_remind.js'), 'utf8');
  assert.ok(!remindSrc.includes('scrollIntoView'), 'page_remind.js 不得调用 scrollIntoView 自动跳转滚动位置');

  // 4) 取消个别动作单独晃动（hugSway）守卫
  const charSrc = fs.readFileSync(path.join(root, 'src/js/character.js'), 'utf8');
  assert.ok(!charSrc.includes('effects.hugSway'), 'character.js 不得为委屈动作注入 hugSway 晃动');
  const charJson = JSON.parse(fs.readFileSync(path.join(root, 'src/assets/character.json'), 'utf8'));
  for (const act of charJson.actions) {
    assert.ok(!act.effects?.hugSway, `内置角色动作 ${act.id} 不得保留 hugSway 晃动效果`);
  }
  const engSrc = fs.readFileSync(path.join(root, 'src/js/engine/engine.js'), 'utf8');
  assert.ok(!engSrc.includes('eff.hugSway?.enabled') && engSrc.includes('const sway = 0;'),
    'engine.js 不得执行 hugSway 整体晃动');
});

// 23. 回归测试（多帧 WebP 预览跟随显示尺寸 + 文案改名 + 桌面/安卓更新下载断点续传）
await test('回归测试：多帧 WebP 预览跟随显示尺寸、文案改名与桌面/安卓更新断点续传', async () => {
  const mediaSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/media.js'), 'utf8');
  assert.ok(mediaSrc.includes('sourceFrameIdx: i'), 'calibrator/media.js 必须为多帧展开项保留 sourceFrameIdx');
  const renSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/renderer.js'), 'utf8');
  assert.ok(renSrc.includes('picked.item.sourceFrameIdx'), 'calibrator/renderer.js 预览必须按 sourceFrameIdx 解析多帧参数');
  assert.ok(renSrc.includes('CS.liveTaskbarLogicalH') && renSrc.includes('resolvePreviewCharScale('), '模拟任务栏预览应使用真实主屏任务栏逻辑高度与当前角色桌面缩放比例');
  const calMainSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/main.js'), 'utf8');
  assert.ok(calMainSrc.includes('for (let i = 0; i < frameCount; i++)') && calMainSrc.includes('oldS * ratio'),
    'calibrator/main.js setBodyScale 必须等比缩放本动作全部帧的显示尺寸并保留跨坐标系比例');
  const calHtml = fs.readFileSync(path.join(root, 'src/calibrator.html'), 'utf8');
  assert.ok(calHtml.includes('id="inSLabel">显示尺寸（全部帧）</span>') && !calHtml.includes('>体型 s<'),
    'calibrator.html 必须将「体型 s」改名为「显示尺寸」');
  const actPageSrc = fs.readFileSync(path.join(root, 'src/js/panel/page_actions.js'), 'utf8');
  assert.ok(!actPageSrc.includes('显示尺寸（0.01 ~ 20）') && actPageSrc.includes('显示尺寸与锚点在角色助手中调整'), 'page_actions.js 显示尺寸已移角色助手（interact.25）');

  // 桌面端 Rust 与安卓端 Kotlin 断点续传守卫
  const rustUpdater = fs.readFileSync(path.join(root, 'src-tauri/src/updater.rs'), 'utf8');
  assert.ok(
    rustUpdater.includes('reqwest::header::RANGE')
    && rustUpdater.includes('StatusCode::PARTIAL_CONTENT')
    && rustUpdater.includes('StatusCode::RANGE_NOT_SATISFIABLE')
    && rustUpdater.includes('parse_content_range_total')
    && rustUpdater.includes('sha256_file(&part_path)'),
    'updater.rs 必须支持 HTTP Range 断点续传、206 追加、416 重置与整文件 SHA256 校验'
  );
  const ktBridge = fs.readFileSync(path.join(root, 'android/app/src/main/java/com/dazhuang/pet/PetBridge.kt'), 'utf8');
  assert.ok(
    ktBridge.includes('update.apk.part.meta')
    && ktBridge.includes('setRequestProperty("Range", "bytes=$existing-")')
    && ktBridge.includes('c.responseCode == 206')
    && ktBridge.includes('c.responseCode == 416')
    && ktBridge.includes('FileOutputStream(part, isPartial)'),
    'PetBridge.kt 必须支持 .meta 归属校验与 HTTP Range 断点续传'
  );
});

// 24. 回归测试（默认角色新建动作多帧 WebP + importer 补导 readRawBytes + 眼组参数绑定与同组同步眨眼）
await test('回归测试：默认角色多帧 WebP 解码、importer 导入 readRawBytes 与眼组参数/动画绑定', async () => {
  // 1) importer.js 必须导入 readRawBytes 且无 ReferenceError
  const impSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/importer.js'), 'utf8');
  assert.ok(impSrc.includes('readRawBytes,') || impSrc.includes('readRawBytes }'),
    'calibrator/importer.js 必须从 ./state.js 导入 readRawBytes');

  // 2) 默认角色新建动作与覆盖素材不得被 staticOnly 拍平成单帧
  const mediaSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/media.js'), 'utf8');
  assert.ok(mediaSrc.includes('isBundledAsset') && mediaSrc.includes('const frameStaticOnly = staticOnly && isBundledAsset;'),
    'calibrator/media.js 仅应对内置打包 assets/ 静态图启用 staticOnly');
  const engSrc = fs.readFileSync(path.join(root, 'src/js/engine/engine.js'), 'utf8');
  assert.ok(engSrc.includes('const frameStaticOnly = staticOnly && isBundledAsset;'),
    'engine.js 仅应对内置打包 assets/ 静态图启用 staticOnly，确保默认角色新增多帧 WebP 正常播放');

  // 3) 眼组参数按组绑定与同组同步眨眼
  const { resolveBlinkGroupTiming, groupEyeBoxes } = await import('../src/js/eyes.js');
  const blinkCfg = {
    gap: [2, 6],
    dur: [0.12, 0.30],
    groups: {
      '0': { gap: [1.5, 3.0], dur: [0.10, 0.20] },
      '1': { gap: [4.0, 8.0], dur: [0.25, 0.45] }
    }
  };
  assert.deepEqual(resolveBlinkGroupTiming(blinkCfg, 0), { gap: [1.5, 3.0], dur: [0.10, 0.20] }, '组 0 应读取绑定参数');
  assert.deepEqual(resolveBlinkGroupTiming(blinkCfg, 1), { gap: [4.0, 8.0], dur: [0.25, 0.45] }, '组 1 应读取独立绑定参数');
  assert.deepEqual(resolveBlinkGroupTiming(blinkCfg, 2), { gap: [2, 6], dur: [0.12, 0.30] }, '未单独配置的组应回退到默认参数');
  // 同一组内多只眼睛合并在同一个 bucket 中，共享同一张闭眼贴片与计时器
  const grouped = groupEyeBoxes([[10, 10, 20, 20, 0, 1], [30, 10, 40, 20, 0, 1], [50, 10, 60, 20, 0, 0]]);
  assert.equal(grouped.length, 2, '应按组归并成 2 组');
  assert.equal(grouped[1].group, 1);
  assert.equal(grouped[1].boxes.length, 2, '组 1 的两只眼睛必须绑定在同一组内同步眨眼');

  const geoSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/geometry.js'), 'utf8');
  assert.ok(geoSrc.includes('activeEyeGroup') && geoSrc.includes('nextGroups[String(activeGrp)]'),
    'calibrator/geometry.js 必须按选中眼组读写 blink.groups');
  const calMainSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/main.js'), 'utf8');
  assert.ok(calMainSrc.includes('syncMicroInputs();') && calMainSrc.includes('eyeGroupSelect'),
    'calibrator/main.js 切换眼组下拉框后必须调用 syncMicroInputs 刷新绑定数值');
  const renSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/renderer.js'), 'utf8');
  assert.ok(renSrc.includes('resolveBlinkGroupTiming(bl,pItem.group'),
    'calibrator/renderer.js 预览必须按每组绑定参数驱动该组全体眼睛同步眨眼');
  assert.ok(engSrc.includes('resolveBlinkGroupTiming(bCfg, g.group'),
    'engine.js 运行时必须按每组绑定参数驱动该组全体眼睛同步眨眼');
});


await test('回归测试：截图选区 8 方向缩放手柄、边框调整与边界约束平移', async () => {
  const {
    normalizeSelection,
    selectionHandles,
    hitSelectionHandle,
    selectionCursor,
    applySelectionDrag
  } = await import('../src/js/shared/shot_selection.js');

  const box = { x0: 100, y0: 80, x1: 400, y1: 300 };
  assert.strictEqual(selectionHandles(box).length, 8, '必须生成 8 个控制点');
  assert.strictEqual(hitSelectionHandle(100, 80, box, 10), 'nw');
  assert.strictEqual(hitSelectionHandle(400, 80, box, 10), 'ne');
  assert.strictEqual(hitSelectionHandle(100, 300, box, 10), 'sw');
  assert.strictEqual(hitSelectionHandle(400, 300, box, 10), 'se');
  assert.strictEqual(hitSelectionHandle(250, 80, box, 10), 'n');
  assert.strictEqual(hitSelectionHandle(250, 300, box, 10), 's');
  assert.strictEqual(hitSelectionHandle(100, 190, box, 10), 'w');
  assert.strictEqual(hitSelectionHandle(400, 190, box, 10), 'e');
  assert.strictEqual(hitSelectionHandle(250, 190, box, 10), 'move');
  assert.strictEqual(hitSelectionHandle(20, 20, box, 10), null);
  assert.strictEqual(selectionCursor('se'), 'nwse-resize');
  assert.strictEqual(selectionCursor('move'), 'move');

  // 拖拽右下角扩大选区
  const resized = normalizeSelection(
    applySelectionDrag({ mode: 'se', orig: box, startX: 400, startY: 300 }, 520, 360, 1920, 1080)
  );
  assert.deepStrictEqual(resized, { x0: 100, y0: 80, x1: 520, y1: 360 });

  // 拖拽左边框越过右边框时自动翻转规范化
  const flipped = normalizeSelection(
    applySelectionDrag({ mode: 'w', orig: box, startX: 100, startY: 190 }, 500, 190, 1920, 1080)
  );
  assert.deepStrictEqual(flipped, { x0: 400, y0: 80, x1: 500, y1: 300 });

  // 平移选区贴边时保持原始宽高不压缩
  const moved = applySelectionDrag({ mode: 'move', orig: box, startX: 200, startY: 150 }, 1900, 1050, 1920, 1080);
  assert.strictEqual(moved.x1 - moved.x0, 300, '平移贴右边应保持原宽 300');
  assert.strictEqual(moved.y1 - moved.y0, 220, '平移贴底边应保持原高 220');
  assert.strictEqual(moved.x1, 1920);
  assert.strictEqual(moved.y1, 1080);

  const shotSrc = fs.readFileSync(path.join(root, 'src/js/shot.js'), 'utf8');
  assert.ok(shotSrc.includes('hitSelectionHandle') && shotSrc.includes('applySelectionDrag'),
    'shot.js 必须接入选区手柄命中与拖拽调整逻辑');
  assert.ok(shotSrc.includes('shaftBack') && shotSrc.includes('if (dist > shaftBack)'),
    'shot.js 箭头线段终点必须回缩至箭头底边内侧，避免圆帽遮挡尖端');
});


await test('回归测试：角色助手桌面端导入复用设置页原生导入与自动重命名链路', async () => {
  const ioSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/io.js'), 'utf8');
  assert.ok(ioSrc.includes('bridge.importCharacterFolder()') && ioSrc.includes('bridge.importCharacterZip()'),
    '角色助手目录/ZIP 导入按钮在桌面端必须复用 bridge.importCharacterFolder / importCharacterZip');
  assert.ok(ioSrc.includes('entry.notice') && ioSrc.includes('await registry.refresh()'),
    '角色助手原生导入后必须刷新角色列表、切换到新角色并展示自动重命名提示 entry.notice');

  const libRs = fs.readFileSync(path.join(root, 'src-tauri/src/lib.rs'), 'utf8');
  const folderFn = libRs.slice(libRs.indexOf('async fn import_character_folder'), libRs.indexOf('async fn import_character_zip'));
  const zipFn = libRs.slice(libRs.indexOf('async fn import_character_zip'), libRs.indexOf('async fn import_character_zip') + 1200);
  assert.ok(folderFn.includes('window: tauri::WebviewWindow') && folderFn.includes('.set_parent(&win_c)'),
    'import_character_folder 必须以调用方窗口为对话框父窗口并归还焦点');
  assert.ok(zipFn.includes('window: tauri::WebviewWindow') && zipFn.includes('.set_parent(&win_c)'),
    'import_character_zip 必须以调用方窗口为对话框父窗口并归还焦点');

  const shotSrc = fs.readFileSync(path.join(root, 'src/js/shot.js'), 'utf8');
  assert.ok(shotSrc.includes("hit && (tool === 'select' || hit !== 'move')"),
    '截图选区四角/四边在任意标注工具下必须始终处于可调整状态');
});


await test('回归测试：截图橡皮擦逐个删除命中、画笔大小预览与微信式工具栏吸附躲避', async () => {
  const {
    findTopHitShapeIndex,
    computeToolbarPosition
  } = await import('../src/js/shared/shot_selection.js');

  const items = [
    { type: 'rect', x0: 100, y0: 100, x1: 240, y1: 200, size: 4, dpr: 1 },
    { type: 'arrow', x0: 120, y0: 120, x1: 260, y1: 120, size: 4, dpr: 1 },
    { type: 'pen', points: [[300, 300], [340, 320], [380, 310]], size: 6, dpr: 1 },
    { type: 'text', x0: 420, y0: 140, text: '标注', size: 4, dpr: 1 },
    { type: 'mosaic', x0: 500, y0: 200, x1: 580, y1: 260, size: 4, dpr: 1 }
  ];
  assert.strictEqual(findTopHitShapeIndex(items, 100, 150, 1), 0, '橡皮擦应命中矩形边框');
  assert.strictEqual(findTopHitShapeIndex(items, 190, 120, 1), 1, '橡皮擦应命中箭头线段');
  assert.strictEqual(findTopHitShapeIndex(items, 340, 320, 1), 2, '橡皮擦应命中画笔折线');
  assert.strictEqual(findTopHitShapeIndex(items, 435, 152, 1), 3, '橡皮擦应命中文字标注');
  assert.strictEqual(findTopHitShapeIndex(items, 540, 230, 1), 4, '橡皮擦应命中马赛克区域');
  assert.strictEqual(findTopHitShapeIndex(items, 20, 20, 1), -1, '空白处不应误删');

  const mon = { left: 0, top: 0, width: 1280, height: 720 };
  const barSize = { width: 560, height: 42 };
  const midSel = { left: 200, top: 150, right: 860, bottom: 520, width: 660, height: 370 };
  // 默认吸附在选框外部下方
  const posBottom = computeToolbarPosition(midSel, barSize, mon, null, 10);
  assert.strictEqual(posBottom.slot, 'outside-bottom');
  assert.strictEqual(posBottom.top, 530);

  // 鼠标靠近底部工具栏时自动切到选框外部上方躲避
  const posDodged = computeToolbarPosition(midSel, barSize, mon, { x: posBottom.left + 80, y: posBottom.top + 10 }, 10);
  assert.strictEqual(posDodged.slot, 'outside-top');
  assert.strictEqual(posDodged.top, 98);

  // 全屏选框上下外部放不下时，吸附在选框内部底部，鼠标靠近时切内部顶部
  const fullSel = { left: 0, top: 0, right: 1280, bottom: 720, width: 1280, height: 720 };
  const posInBottom = computeToolbarPosition(fullSel, barSize, mon, null, 10);
  assert.strictEqual(posInBottom.slot, 'inside-bottom');
  const posInTop = computeToolbarPosition(fullSel, barSize, mon, { x: posInBottom.left + 50, y: posInBottom.top + 10 }, 10);
  assert.strictEqual(posInTop.slot, 'inside-top');

  const shotHtml = fs.readFileSync(path.join(root, 'src/shot.html'), 'utf8');
  assert.ok(shotHtml.includes('data-tool="eraser"') && shotHtml.includes('id="sizePop"'),
    'shot.html 必须包含橡皮擦按钮与画笔大小预览气泡');
});


await test('回归测试：调整眨眼参数不误建微动选区 & 眼睛选区每满2个自动切换下一分组', async () => {
  const { nextAutoEyeGroup } = await import('../src/js/eyes.js');

  // 逐个添加 8 只眼：每满 2 只自动递增分组（0,0 -> 1,1 -> 2,2 -> 3,3）
  const eyes = [];
  let curSel = 0;
  const assigned = [];
  for (let i = 0; i < 8; i++) {
    const g = nextAutoEyeGroup(eyes, curSel);
    curSel = g;
    assigned.push(g);
    eyes.push(g > 0 ? [10, 10, 20, 20, 0, g] : [10, 10, 20, 20]);
  }
  assert.deepStrictEqual(assigned, [0, 0, 1, 1, 2, 2, 3, 3], '每满2个眼睛选区应自动切到下一分组');

  // 若选中了已满 2 只眼的组 0 再继续添加，也应自动落到下一个未满组（组 1）
  const twoInG0 = [[10, 10, 20, 20], [30, 10, 40, 20]];
  assert.strictEqual(nextAutoEyeGroup(twoInG0, 0), 1, '组1已满2只眼后应自动切至组2');

  const geomSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/geometry.js'), 'utf8');
  assert.ok(geomSrc.includes("export function applyMicroInputs(scope = 'all')")
    && geomSrc.includes("if (scope === 'all' || scope === 'micro')")
    && geomSrc.includes("if (scope === 'all' || scope === 'blink')"),
    'applyMicroInputs 必须隔离 micro 与 blink 作用域，防止调整眨眼间隔时误建微动选区');

  const mainSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/main.js'), 'utf8');
  assert.ok(mainSrc.includes("applyMicroInputs('micro')") && mainSrc.includes("applyMicroInputs('blink')"),
    'main.js 必须将微动控件与眨眼控件分别绑定到对应作用域');
  assert.ok(mainSrc.includes('nextAutoEyeGroup(list, rawGrp)'),
    'main.js 添加眼睛选区时必须调用 nextAutoEyeGroup 自动切换分组');
});


// 29. 回归测试（工具栏视图/抠图浮层、上下帧按钮、替换图片/动作属性常显、快速清除移至属性栏、预览与属性上下分隔条）
await test('回归测试：角色助手浮层视图/抠图栏、上下帧切换、常显操作与预览/属性上下自由缩放', async () => {
  const html = fs.readFileSync(path.join(root, 'src/calibrator.html'), 'utf8');
  const mainJs = fs.readFileSync(path.join(root, 'src/js/calibrator/main.js'), 'utf8');
  const actUiJs = fs.readFileSync(path.join(root, 'src/js/calibrator/actions_ui.js'), 'utf8');

  assert.ok(html.includes('id="viewMenu"'), 'calibrator.html 必须包含 #viewMenu 弹出按钮');
  assert.ok(html.includes('.view-popover'), 'calibrator.html 必须将 .view-popover 设为浮动浮层');
  assert.ok(mainJs.includes("const viewMenu = $('viewMenu')"), 'main.js 必须绑定 #viewMenu 浮层交互');

  assert.ok(html.includes('id="btnPrevFrame"') && html.includes('id="btnNextFrame"'), 'calibrator.html 必须包含上下帧按钮');
  assert.ok(mainJs.includes("$('btnPrevFrame')") && mainJs.includes("$('btnNextFrame')"), 'main.js 必须绑定上下帧切换事件');

  assert.ok(/\.matte-bar\s*\{[^}]*position:\s*absolute/.test(html), '.matte-bar 必须为绝对定位浮层，不挤压编辑画布');
  assert.ok(mainJs.includes('positionMatteBar'), 'main.js 必须定位抠图浮层');

  const moreIdx = html.indexOf('id="moreMenu"');
  const replaceIdx = html.indexOf('id="btnReplaceImg"');
  const propsIdx = html.indexOf('id="btnActionProps"');
  assert.ok(replaceIdx > 0 && replaceIdx < moreIdx, '#btnReplaceImg 必须提升到常显工具栏');
  assert.ok(propsIdx > 0 && propsIdx < moreIdx, '#btnActionProps 必须提升到常显工具栏');

  const propPanelIdx = html.indexOf('id="propPanel"');
  const clearEyesIdx = html.indexOf('id="btnClearEyes"');
  const clearMicroIdx = html.indexOf('id="btnClearMicro"');
  assert.ok(propPanelIdx > 0 && clearEyesIdx > propPanelIdx && clearMicroIdx > propPanelIdx, '#btnClearEyes 和 #btnClearMicro 必须位于 #propPanel 内');

  assert.ok(html.includes('id="splitPreviewProps"'), 'calibrator.html 必须包含预览与属性之间的上下分隔条 #splitPreviewProps');
  assert.ok(actUiJs.includes("const sV = $('splitPreviewProps')"), 'actions_ui.js 必须绑定 #splitPreviewProps 拖拽逻辑');
});

// 30. 回归测试（预览窗口模拟任务栏真实高度与当前角色桌面大小 1:1 比例对应）
await test('回归测试：预览窗口模拟任务栏使用主屏真实高度且与当前角色桌面尺寸 1:1 比例对应', async () => {
  const { resolveTaskbarLogicalHeight, resolvePreviewCharScale } = await import('../src/js/calibrator/state.js');
  const rendJs = fs.readFileSync(path.join(root, 'src/js/calibrator/renderer.js'), 'utf8');

  // Windows 11 150% DPI: physical 2160h, work_h 2088 => 72px / 1.5 = 48 logical px
  assert.strictEqual(resolveTaskbarLogicalHeight({
    monitors: [{ x: 0, y: 0, w: 3840, h: 2160, work_x: 0, work_y: 0, work_w: 3840, work_h: 2088, scale: 1.5, dpr: 1.5, primary: true }]
  }), 48, 'Win11 150% DPI 任务栏应解析为 48 逻辑像素');

  // Windows 10 100% DPI: physical 1080h, work_h 1040 => 40 logical px
  assert.strictEqual(resolveTaskbarLogicalHeight({
    monitors: [{ x: 0, y: 0, w: 1920, h: 1080, work_x: 0, work_y: 0, work_w: 1920, work_h: 1040, scale: 1, dpr: 1, primary: true }]
  }), 40, 'Win10 100% DPI 任务栏应解析为 40 逻辑像素');

  // macOS Dock at bottom (work_y=25, work_h=991, h=1080, scale=1 => 64pt)
  assert.strictEqual(resolveTaskbarLogicalHeight({
    monitors: [{ x: 0, y: 0, w: 1728, h: 1080, work_x: 0, work_y: 25, work_w: 1728, work_h: 991, scale: 1, dpr: 2, primary: true }]
  }), 64, 'macOS 底部 Dock 应解析为 64 逻辑点');

  // Auto-hidden taskbar fallback => 48 logical px
  assert.strictEqual(resolveTaskbarLogicalHeight({
    monitors: [{ x: 0, y: 0, w: 1920, h: 1080, work_x: 0, work_y: 0, work_w: 1920, work_h: 1080, scale: 1, dpr: 1, primary: true }]
  }), 48, '自动隐藏任务栏时应回退为 48 逻辑像素');

  const mockCfg = {
    pet: { character: 'dazhuang', size: 20, scale: 0.3 },
    chars: {
      dazhuang: { size: 20, scale: 0.3 },
      cat_hd: { size: 35, scale: 0.175 },
    }
  };
  assert.strictEqual(
    resolvePreviewCharScale({ id: 'cat_hd', canvas: { width: 1024, height: 1024 }, defaultScale: 0.35 }, mockCfg),
    0.175,
    '应读取当前编辑角色自身的桌面缩放比例而非借用其他角色'
  );
  const scNew = resolvePreviewCharScale({ id: 'brand_new_2k', canvas: { width: 1200, height: 1200, effectiveH: 1000, effectiveW: 800 }, defaultScale: 0.35 }, mockCfg);
  assert.ok(Math.abs(scNew - 0.14) < 1e-6, `未保存新角色应按自身有效高度换算缩放比例，期望 0.14 实际 ${scNew}`);

  assert.ok(!rendJs.includes('* 0.65, winTaskbarLogicalH'), 'renderer.js 不得用 0.65×画布高截断真实任务栏比例');
});

// 31. 回归测试（编辑器底层任务栏虚线、Win10/Win11默认任务栏高度识别、帧同步确认弹窗与按钮文案精简）
await test('回归测试：编辑器底层任务栏联动虚线、Win10/Win11 默认任务栏高度、帧同步确认弹窗与按钮文案', async () => {
  const { detectDefaultTaskbarLogicalHeight, resolveTaskbarLogicalHeight } = await import('../src/js/calibrator/state.js');
  const rendJs = fs.readFileSync(path.join(root, 'src/js/calibrator/renderer.js'), 'utf8');
  const mainJs = fs.readFileSync(path.join(root, 'src/js/calibrator/main.js'), 'utf8');
  const histJs = fs.readFileSync(path.join(root, 'src/js/calibrator/history.js'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'src/calibrator.html'), 'utf8');

  // Win10 vs Win11 default taskbar logical height fallback
  assert.strictEqual(detectDefaultTaskbarLogicalHeight({ platform: 'Windows', platformVersion: '10.0.0' }), 40, 'Win10 默认任务栏高度应为 40px');
  assert.strictEqual(detectDefaultTaskbarLogicalHeight({ platform: 'Windows', platformVersion: '15.0.0' }), 48, 'Win11 默认任务栏高度应为 48px');
  assert.strictEqual(resolveTaskbarLogicalHeight(null, null, 40), 40, '无工作区差值时应使用传入的系统默认高度 40px');
  assert.strictEqual(resolveTaskbarLogicalHeight(null, null, 48), 48, '无工作区差值时应使用传入的系统默认高度 48px');

  // Editor dashed taskbar line must be drawn BEFORE ctx.drawImage(mf.source, ...) (behind character)
  const dashIdx = rendJs.indexOf('const taskbarBottomY = cay + taskbarWorldH * CS.zoom * v.dpr;');
  const drawImgIdx = rendJs.indexOf('ctx.drawImage(mf.source, 0, 0, mf.w, mf.h);');
  assert.ok(dashIdx > 0 && drawImgIdx > dashIdx, '编辑器任务栏联动虚线必须在绘制角色图层之前绘制（置于角色底层）');

  // #btnSyncFrames must open confirm dialog before overwriting all frames
  const syncBlock = mainJs.slice(mainJs.indexOf("$('btnSyncFrames').onclick"), mainJs.indexOf('export function allocUniqueActionFrameRel'));
  assert.ok(syncBlock.includes('openConfirmDialog(') && syncBlock.includes('确认同步锚点到全部帧') && !syncBlock.includes('slot.s ='), '#btnSyncFrames 必须通过 openConfirmDialog 二次确认');

  // Button label refinements
  assert.ok(!histJs.includes('保存原装修改') && histJs.includes("CS.curSpec.builtin ? '保存'"), '内置角色保存按钮应改为「保存」');
  assert.ok(html.includes('>动作属性</button>') && !html.includes('>动作属性…</button>'), '动作属性按钮应去掉省略号');
});

// 32. 回归测试（切换角色严禁触发自由落体与落地翻滚动画，包括在设置面板停留超过0.6秒后关闭或已在任务栏上切换角色）
await test('回归测试：切换角色直接落位，绝不触发自由落体或落地翻滚动画', async () => {
  const petMain = fs.readFileSync(path.join(root, 'src/js/pet/main.js'), 'utf8');
  const petSeat = fs.readFileSync(path.join(root, 'src/js/pet/seat.js'), 'utf8');
  const petState = fs.readFileSync(path.join(root, 'src/js/pet/state.js'), 'utf8');

  assert.ok(petState.includes('skipNextSeatFall: false'), 'pet/state.js 必须初始化 skipNextSeatFall 状态');
  assert.ok(petMain.includes('S.skipNextSeatFall = true;') && petMain.includes('S.noFallUntil = Math.max(S.noFallUntil || 0, now() + 3.0);'),
    'pet/main.js 切换角色完成重载后必须设置 skipNextSeatFall 并延长 noFallUntil');
  assert.ok(petSeat.includes("const wasOnWindow = !!(S.attached && S.attached.kind === 'window');")
    && petSeat.includes('const skipFall = !!S.skipNextSeatFall;')
    && petSeat.includes('wasOnWindow && !wasOnTaskbar && !skipFall && now() >= (S.noFallUntil || 0)'),
    'pet/seat.js 必须在已在任务栏或刚切换角色后彻底屏蔽自由落体/落地动画并直接落位');
  assert.ok(petSeat.includes('if (cross || skipFall)'),
    'pet/seat.js 刚切换角色后的首次落座应直接 moveWindow 落位，不播滑行或翻滚');
});

// 33. 回归测试（Android 仅手动构建自测、不随标签发版；Windows 构建不跳过安卓镜像校验）
await test('回归测试：build-android.yml 仅手动触发且 build-windows.yml 不跳过安卓校验', async () => {
  const andYml = fs.readFileSync(path.join(root, '.github/workflows/build-android.yml'), 'utf8');
  const winYml = fs.readFileSync(path.join(root, '.github/workflows/build-windows.yml'), 'utf8');
  assert.ok(andYml.includes('workflow_dispatch') && !/push:\s*\n\s*tags:/.test(andYml),
    'build-android.yml 只能手动触发，不得随标签自动构建');
  assert.ok(!winYml.includes('SKIP_ANDROID_MIRROR'),
    'build-windows.yml 不得跳过安卓镜像与版本号一致性校验');
});

// 34. 回归测试（Dev.18 角色助手深浅色主题、顶部导入按钮布局调整、标尺文案更新、视图弹出框画布底色修复）
await test('回归测试：角色助手深浅色切换、导入按钮布局、标尺文案与视图弹出框底图切换', async () => {
  const html = fs.readFileSync(path.join(root, 'src/calibrator.html'), 'utf8');
  const mainJs = fs.readFileSync(path.join(root, 'src/js/calibrator/main.js'), 'utf8');
  const rendJs = fs.readFileSync(path.join(root, 'src/js/calibrator/renderer.js'), 'utf8');
  const stateJs = fs.readFileSync(path.join(root, 'src/js/calibrator/state.js'), 'utf8');
  const ioJs = fs.readFileSync(path.join(root, 'src/js/calibrator/io.js'), 'utf8');

  // Top-right light/dark toggle and light theme variables
  assert.ok(html.includes('id="btnThemeToggle"'), 'calibrator.html 应包含右上角深浅色切换按钮 #btnThemeToggle');
  assert.ok(html.includes(':root[data-theme="light"]'), 'calibrator.html 应定义浅色主题变量 :root[data-theme="light"]');
  assert.ok(mainJs.includes('deskboy_calibrator_theme') && mainJs.includes("$('btnThemeToggle')"),
    'calibrator/main.js 应绑定深浅色切换并持久化到 localStorage');

  // Removed top-right #btnPickImgs; moved 3 import buttons right after #btnLoadGithub
  assert.ok(!html.includes('id="btnPickImgs"'), 'calibrator.html 右上角应移除追加图片/动图按钮 #btnPickImgs');
  assert.ok(!ioJs.includes('btnPickImgs'),
    'calibrator/io.js 不应残留已移除按钮 #btnPickImgs 的死代码');
  const ghIdx = html.indexOf('id="btnLoadGithub"');
  const dirIdx = html.indexOf('id="btnPickDir"');
  const zipIdx = html.indexOf('id="btnPickZip"');
  const jsonIdx = html.indexOf('id="btnImportJson"');
  const barEndIdx = html.indexOf('</div>', ghIdx);
  assert.ok(ghIdx > 0 && dirIdx > ghIdx && zipIdx > dirIdx && jsonIdx > zipIdx && jsonIdx < barEndIdx,
    '三个导入按钮应位于第二行 .source-bar 的 #btnLoadGithub 之后');

  // Canvas labels: 桌面界限示意 & 任务栏位置示意
  assert.ok(rendJs.includes("'桌面界限示意'") && rendJs.includes("'任务栏位置示意'"),
    'calibrator/renderer.js 应渲染「桌面界限示意」与「任务栏位置示意」标尺文字');

  // #matteBgPreview moved into #viewPopover and triggers drawEditor()
  const vpStart = html.indexOf('id="viewPopover"');
  const vpEnd = html.indexOf('</div>', html.indexOf('id="matteBgPreview"'));
  const bgIdx = html.indexOf('id="matteBgPreview"');
  const mbStart = html.indexOf('id="matteBar"');
  assert.ok(vpStart > 0 && bgIdx > vpStart && bgIdx < mbStart && vpEnd > bgIdx,
    '#matteBgPreview 应从 #matteBar 移入 #viewPopover');
  assert.ok(mainJs.includes('applyCanvasBgClass();') && mainJs.includes('drawEditor();') && mainJs.includes('deskboy_calibrator_bg'),
    '画布底图切换应持久化并触发 drawEditor() 重绘');
  assert.ok(stateJs.includes("style === 'theme'") && stateJs.includes("theme === 'light'"),
    'calibrator/state.js 应支持跟随深浅色主题的画布底图渲染');
});

// 35. 回归测试（Dev.18 安卓深度修复：拖拽防上飞、防卡动画、设置实时可见、尺寸统一、隐藏圆环/角色助手、动作删除与ZIP导入导出）
await test('回归测试：安卓物理防上飞与防卡死、设置实时预览、尺寸同步、隐藏圆环/角色助手及皮肤ZIP导入导出', async () => {
  const physJs = fs.readFileSync(path.join(root, 'src/js/pet/physics.js'), 'utf8');
  const petMain = fs.readFileSync(path.join(root, 'src/js/pet/main.js'), 'utf8');
  const bridgeJs = fs.readFileSync(path.join(root, 'src/js/bridge.js'), 'utf8');
  const storeJs = fs.readFileSync(path.join(root, 'src/js/panel/store.js'), 'utf8');
  const lookJs = fs.readFileSync(path.join(root, 'src/js/panel/page_look.js'), 'utf8');
  const actJs = fs.readFileSync(path.join(root, 'src/js/panel/page_actions.js'), 'utf8');
  const setupJs = fs.readFileSync(path.join(root, 'src/js/panel/page_setup.js'), 'utf8');
  const helpJs = fs.readFileSync(path.join(root, 'src/js/panel/page_help.js'), 'utf8');

  const charStoreKt = fs.readFileSync(path.join(root, 'android/app/src/main/java/com/dazhuang/pet/CharacterStore.kt'), 'utf8');
  const petBridgeKt = fs.readFileSync(path.join(root, 'android/app/src/main/java/com/dazhuang/pet/PetBridge.kt'), 'utf8');
  const overlayKt = fs.readFileSync(path.join(root, 'android/app/src/main/java/com/dazhuang/pet/PetOverlayService.kt'), 'utf8');
  const mainKt = fs.readFileSync(path.join(root, 'android/app/src/main/java/com/dazhuang/pet/MainActivity.kt'), 'utf8');
  const panelKt = fs.readFileSync(path.join(root, 'android/app/src/main/java/com/dazhuang/pet/PanelActivity.kt'), 'utf8');

  // Physics downward-drag fix & anti-stuck watchdogs
  assert.ok(physJs.includes('downwardIntoFloor') && physJs.includes('else if (vyy > 0) {'),
    'physics.js 向下拖拽触底时不得反转为向上抛飞');
  assert.ok(physJs.includes('p.vy >= 0') && physJs.includes('> 5.0'),
    'physics.js 应包含触底停稳与抛飞超时保护');
  assert.ok(petMain.includes('throwFly') && petMain.includes('throwLand') && petMain.includes('!busy'),
    'pet/main.js 应包含非物理状态下的卡死触发动作自愈守卫');

  // Android pet stays visible while Settings is open + /petchar/ mounted
  assert.ok(!mainKt.includes('PetOverlayService.onPanelOpen(true)') && !panelKt.includes('PetOverlayService.onPanelOpen(true)'),
    'MainActivity 与 PanelActivity 打开设置页时不得隐藏悬浮桌宠');
  assert.ok(overlayKt.includes('"/petchar/"') && mainKt.includes('"/petchar/"') && panelKt.includes('"/petchar/"'),
    '安卓端各 WebView 均需挂载 /petchar/ 本地角色资源路径');

  // Unified size sync between Home and Settings
  assert.ok(mainKt.includes('iniSet(next, charSec, "size", value)') && mainKt.includes('iniRemove(next, charSec, "scale")'),
    'MainActivity 首页大小滑块应统一读写当前角色的 size 键并清理旧 scale');
  const mergeJs = fs.readFileSync(path.join(root, 'src/js/shared/save_merge.js'), 'utf8');
  assert.ok(mergeJs.includes("'character', 'size', 'scale'") && storeJs.includes('diffPanelPatch(PS.saveBaseline'),
    'panel/store.js 在安卓端必须字段级持久化并同步当前角色的 size');

  // Mobile-tailored UI: hide ring menu & calibrator, enable action delete & ZIP import/export
  assert.ok(!storeJs.includes("['calibrator', '角色助手']") && storeJs.includes("['interact', '互动']")
    && storeJs.includes("bridge.isAndroid() ? 'look' : 'calibrator'"),
    'panel/store.js 导航菜单应无角色助手、有互动页，calibrator 内部路由保留');
  assert.ok(!setupJs.includes('renderRing'),
    'panel/page_setup.js 不再内嵌圆环配置（interact.4 圆环单独成页，移动端隐藏入口）');
  assert.ok(actJs.includes('const canDelete = bridge.isDesktop() || bridge.isAndroid()'),
    'panel/page_actions.js 在安卓端应开放动作删除按钮');
  assert.ok(lookJs.includes('btn-imp-zip') && lookJs.includes('btn-exp-zip'),
    'panel/page_look.js 在安卓端应提供角色/皮肤包 ZIP 导入导出按钮');
  assert.ok(bridgeJs.includes('runAndroidAsync') && bridgeJs.includes('exportCharacterZip'),
    'bridge.js 应打通安卓端异步角色与 ZIP 导入导出桥接');
  assert.ok(charStoreKt.includes('importCharacterZip') && charStoreKt.includes('exportCharacterZip') && charStoreKt.includes('deleteCharacterAction'),
    'CharacterStore.kt 应实现本地角色存储、动作删除及 ZIP 导入导出');
  assert.ok(petBridgeKt.includes('char_protocol_base') && petBridgeKt.includes('importCharacterZip'),
    'PetBridge.kt 应暴露 /petchar/ 协议基址与角色管理接口');
  assert.ok(helpJs.includes('bridge.isAndroid()') && helpJs.includes('互动 → 开关'),
    'panel/page_help.js 应同步更新安卓端专属帮助与互动页分组说明');
});

// 36. 回归测试（Dev.19 切换角色/皮肤立即阻断后台轮播与过渡、以真实锚点 (anchorX, anchorY) 直切落位后再激活循环，杜绝位置闪动与误跌落着地）
await test('回归测试：切换角色/皮肤阻断后台动作与轮询竞态、真实锚点对齐防位移、仅窗口掉落才触发自由落体', async () => {
  const petMain = fs.readFileSync(path.join(root, 'src/js/pet/main.js'), 'utf8');
  const petSeat = fs.readFileSync(path.join(root, 'src/js/pet/seat.js'), 'utf8');
  const petGeo = fs.readFileSync(path.join(root, 'src/js/pet/geometry.js'), 'utf8');
  const engJs = fs.readFileSync(path.join(root, 'src/js/engine/engine.js'), 'utf8');

  assert.ok(petMain.includes('const busy = S.reloading || engine.blend'), 'tickInner busy 必须包含 S.reloading，阻断重载期间后台切动作');
  assert.ok(petMain.includes('if (l && !S.reloading && !S.dragging') && petMain.includes('if (S.ready && !S.reloading && !S.dragging'),
    'getLayout 轮询与失位召回必须跳过 S.reloading 期间，防止位置来回闪动');
  assert.ok(!petMain.includes('engine.squashK = 0;'), '重载清物理态时不得将 squashK 置 0 压扁角色');
  assert.ok(petMain.includes('noBlend: !firstLoad') && engJs.includes('const useBlend = !(job.opts && job.opts.noBlend);'),
    '切换角色/皮肤必须禁用旧图拉伸 blend 过渡');
  assert.ok(engJs.includes('anchorX: padL + (this.anchorX / Math.max(1, this.CW)) * this.Wc')
    && petGeo.includes('oldLay.anchorX * oldScale'),
    'engine.layout() 与 applyResizeKeepAnchor() 必须按真实 anchorX/anchorY 对齐，防止不对称补边导致横向位移');
  assert.ok(petMain.includes("if (!S.attached) S.attached = { kind: 'taskbar' };"),
    '启动落座后应初始化 S.attached 为 taskbar，防止首次切角色误判掉落');
  assert.ok(petSeat.includes("const wasOnWindow = !!(S.attached && S.attached.kind === 'window');") && petSeat.includes('ty - S.y > 24 * s'),
    '仅当原本确实坐在普通窗口上且落差显著时才触发自由落体与着地动画');
  assert.ok(engJs.includes("m.category !== 'trigger'"),
    'pickNext 回退池不得包含 trigger 类触发动作（如跌落/着地/挣扎）');
});


// 37. 回归测试（Dev.20：切换角色/皮肤等待 WebView2 视口同步落定再提交画布、锚点坐标选屏、_mapHip 保留 [0.05, 0.98] 脚底锚点）
await test('回归测试：切换角色/皮肤等待视口同步防拉伸缩放、锚点选屏对齐、_mapHip 不截断脚底锚点', async () => {
  const petMain = fs.readFileSync(path.join(root, 'src/js/pet/main.js'), 'utf8');
  const petGeom = fs.readFileSync(path.join(root, 'src/js/pet/geometry.js'), 'utf8');
  const engSrc = fs.readFileSync(path.join(root, 'src/js/engine/engine.js'), 'utf8');

  assert.ok(petMain.includes('function waitViewportMatch(')
    && petMain.includes('await waitViewportMatch(newLay.W * cssK, newLay.H * cssK, sizeChanged);'),
    'pet/main.js 切换角色/皮肤改变窗口尺寸后必须等待 WebView2 视口同步再 commitReloadCanvas');
  assert.ok(petMain.indexOf('await waitViewportMatch(') < petMain.indexOf('engine.commitReloadCanvas()'),
    'waitViewportMatch 必须在 commitReloadCanvas 之前执行');
  assert.ok(petGeom.includes('const mon = monitorAt(ax, anchorY);'),
    'applyResizeKeepAnchor 必须按真实锚点坐标 (ax, anchorY) 选取显示器缩放');
  assert.ok(engSrc.includes('const base = clamp(rawHip, 0.05, 0.98);'),
    'Engine._mapHip 必须与 load() 保持一致的 [0.05, 0.98] 钳制区间，不得截断脚底锚点');
});


// 38. 回归测试（Dev.21：DEFAULT_SIZE=30、手动调大小也延迟提交画布防缩小到左上角/放大裁切、切换角色前冲刷防抖大小保存）
await test('回归测试：默认大小 30、手动调大小延迟提交画布防左上角闪缩、切换角色前冲刷未保存大小', async () => {
  const cfgMod = await import('../src/js/config.js');
  const petMain = fs.readFileSync(path.join(root, 'src/js/pet/main.js'), 'utf8');
  const engSrc = fs.readFileSync(path.join(root, 'src/js/engine/engine.js'), 'utf8');
  const lookSrc = fs.readFileSync(path.join(root, 'src/js/panel/page_look.js'), 'utf8');

  assert.equal(cfgMod.DEFAULT_SIZE, 35, 'DEFAULT_SIZE 必须为 35');
  assert.ok(engSrc.includes('setSize(size, opts = {})') && engSrc.includes('setScale(scale, opts = {})')
    && engSrc.includes('setHip(hip, opts = {})'),
    'Engine 的 setSize/setScale/setHip 必须支持 deferCanvas 参数');
  assert.ok(petMain.includes('let deferredLocalResize = false;')
    && petMain.includes('engine.setSize(cs.size, { deferCanvas: useDefer })')
    && petMain.includes('if (deferredLocalResize && !needReload && engine._reloadResizeDeferred)'),
    'pet/main.js 手动调整大小时必须先调整原生窗口并等待视口同步后再 commitReloadCanvas');
  assert.ok(lookSrc.includes('if (PS.saveTimer) saveNow();'),
    'page_look.js 切换角色前必须先冲刷当前角色未落盘的防抖大小保存');
});

await test('回归测试：跨尺寸角色切换先冲刷空帧并短暂隐藏原生窗，杜绝 DWM 左上/右下角瞬移', () => {
  const engSrc = fs.readFileSync(path.join(root, 'src/js/engine/engine.js'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(root, 'src/js/pet/main.js'), 'utf8');
  assert.ok(
    engSrc.includes("this.canvas.style.visibility = 'hidden';"),
    'engine.resize(deferCanvas) 未隐藏 canvas.style.visibility'
  );
  assert.ok(
    engSrc.includes("this.canvas.style.visibility = '';"),
    'engine.commitReloadCanvas() 未恢复 canvas.style.visibility'
  );
  const idxFlush = mainSrc.indexOf('await waitCompositorFrames(2);');
  const idxHide = mainSrc.indexOf('await bridge.showPet(false)');
  const idxResize = mainSrc.indexOf('const rectP = applyResizeKeepAnchor(oldLay, oldScale);');
  const idxWaitVp = mainSrc.indexOf('await waitViewportMatch(newLay.W * cssK, newLay.H * cssK, sizeChanged);');
  assert.ok(idxFlush > 0 && idxHide > idxFlush && idxResize > idxHide && idxWaitVp > idxResize,
    '切换角色顺序必须是：冲刷2个空帧 -> 隐藏原生窗 -> applyResizeKeepAnchor -> waitViewportMatch');
  assert.ok(mainSrc.includes('await waitCompositorFrames(1);'),
    'commitReloadCanvas 后显示窗口前未等待合成器提交新帧');
});

await test('回归测试：设置界面角色与皮肤支持手动拖动排序并持久化 char_order / variant_order', async () => {
  const cfgMod = await import('../src/js/config.js');
  const lookSrc = fs.readFileSync(path.join(root, 'src/js/panel/page_look.js'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(root, 'src/css/panel.css'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(root, 'src/js/pet/main.js'), 'utf8');

  const cfg = cfgMod.loadConfig('', ['glance']);
  cfg.pet.char_order = ['XiaoPang', 'character', 'dazhuang'];
  const dzSpec = {
    id: 'dazhuang',
    variants: [{ id: 'std_black', name: '黑' }, { id: 'std_white', name: '白' }, { id: 'summer_black_inner', name: '夏' }],
    actions: [{ id: 'glance' }]
  };
  cfgMod.setActiveCharState(cfg, dzSpec, { variant_order: ['summer_black_inner', 'std_white', 'std_black'] });
  const ini = cfgMod.serializeConfig(cfg);
  assert.ok(ini.includes('char_order = XiaoPang,character,dazhuang'), 'serializeConfig 未写入 char_order');
  assert.ok(ini.includes('variant_order = summer_black_inner,std_white,std_black'), 'serializeConfig 未写入 variant_order');

  const parsed = cfgMod.loadConfig(ini, ['glance']);
  assert.deepEqual(parsed.pet.char_order, ['XiaoPang', 'character', 'dazhuang'], 'loadConfig 未还原 char_order');
  const cs = cfgMod.getActiveCharState(parsed, dzSpec);
  assert.deepEqual(cs.variant_order, ['summer_black_inner', 'std_white', 'std_black'], 'getActiveCharState 未还原 variant_order');

  assert.ok(lookSrc.includes('bindGridReorder(') && lookSrc.includes('sortBySavedOrder('), 'page_look.js 缺少拖动排序与排序读取逻辑');
  assert.ok(lookSrc.includes('PS.cfg.pet.char_order = order;') && lookSrc.includes('variant_order: order'), 'page_look.js 未持久化角色或皮肤排序');
  assert.ok(cssSrc.includes('.skin-card.dragging') && cssSrc.includes('.char-card.dragging'), 'panel.css 缺少卡片拖动样式');
  assert.ok(mainSrc.includes("charPatch.variant_order = patch.pet.variant_order"), 'pet/main.js 未透传 variant_order');
});

await test('回归测试：store 透传角色/皮肤排序、切换角色后不上传空命中掩膜、Rust 保留跨屏面板位置', () => {
  const storeSrc = fs.readFileSync(path.join(root, 'src/js/panel/store.js'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(root, 'src/js/pet/main.js'), 'utf8');
  const engSrc = fs.readFileSync(path.join(root, 'src/js/engine/engine.js'), 'utf8');
  const rsSrc = fs.readFileSync(path.join(root, 'src-tauri/src/lib.rs'), 'utf8');

  const mergeSrc2 = fs.readFileSync(path.join(root, 'src/js/shared/save_merge.js'), 'utf8');
  assert.ok(mergeSrc2.includes("'char_order'") && mergeSrc2.includes("'variant_order'"),
    'PANEL_PET_FIELDS 缺少 char_order/variant_order');
  assert.ok(storeSrc.includes('diffPanelPatch(PS.saveBaseline'), 'store.js 未走字段级 patch 透传排序');

  assert.ok(mainSrc.includes('if (!engine._dragPadDeferred && !engine._reloadResizeDeferred && engine._stageRendered)'),
    'pet/main.js 在延迟提交/未渲染期间不应将 rendered 置为 true');
  assert.ok(mainSrc.includes('!S.reloading') && mainSrc.includes('&& engine._stageRendered && maskDue && rendered'),
    'pet/main.js 上传命中掩膜前必须确认不在重载/延迟提交且已渲染');
  assert.ok(engSrc.includes('if (!this._stageRendered)'),
    'Engine.hitMask() 在未渲染完成时不应覆盖或缓存空掩膜');

  assert.ok(rsSrc.includes('for key in ["panel_w", "panel_h", "panel_x", "panel_y"]'),
    'lib.rs save_config 必须保留磁盘已有的 panel_w/h/x/y 防止被桌宠定时落盘抹掉');
  assert.ok(
    rsSrc.includes('let target_mon = if has_saved_pos') &&
    rsSrc.includes('let target_mon_scale = target_mon.map(|m| m.scale).unwrap_or(cs);'),
    'lib.rs open_panel 必须按已保存位置所在显示器的缩放计算窗口尺寸'
  );
  assert.ok(rsSrc.includes('pos.x > -10000 && pos.y > -10000') && rsSrc.includes('ix >= 100.0 && iy >= 40.0'),
    'lib.rs open_panel/hide_panel 必须过滤最小化异常坐标并按工作区重叠判定多屏可见');
});

test('Dev.24: 角色助手新增/删除变体按钮位置、多变体目录隔离与设置页联动回退', async () => {
  const html = fs.readFileSync(path.join(root, 'src/calibrator.html'), 'utf8');
  const varIdx = html.indexOf('id="varSelect"');
  const newIdx = html.indexOf('id="btnNewVariant"');
  const delIdx = html.indexOf('id="btnDeleteVariant"');
  const urlIdx = html.indexOf('<span>在线 URL</span>');
  assert.ok(varIdx > 0 && newIdx > varIdx && delIdx > newIdx && urlIdx > delIdx,
    '新增变体 / 删除变体 按钮必须位于 变体 下拉框之后、在线 URL 之前');
  assert.ok(html.includes('id="btnNewVariant" class="primary"'), '新增变体按钮必须使用 .primary 样式');
  assert.ok(html.includes('id="btnDeleteVariant" class="danger"'), '删除变体按钮必须使用 .danger 样式');
  assert.ok(html.includes('id="newVariantModal"'), '缺少 newVariantModal 对话框');

  const actionsSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/actions_ui.js'), 'utf8');
  assert.ok(actionsSrc.includes("if ($('btnNewVariant')) $('btnNewVariant').style.display = canModify ? 'inline-block' : 'none';"),
    'actions_ui.js 必须在可修改自定义角色时才显示新增变体');
  assert.ok(actionsSrc.includes("canModify && vars.length > 1"),
    'actions_ui.js 必须在保留至少 2 套变体时才显示删除变体');

  const stateSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/state.js'), 'utf8');
  assert.ok(stateSrc.includes('export function buildUniqueVariantId('), 'state.js 缺少 buildUniqueVariantId');
  assert.ok(stateSrc.includes("spec.builtin || (Array.isArray(spec.variants) && spec.variants.length > 1)"),
    'resolveDiskRelPath 必须把多变体角色的新变体资源写入独立 vDir，避免覆盖默认变体根目录素材');

  const ioSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/io.js'), 'utf8');
  assert.ok(ioSrc.includes('export function openNewVariantDialog()'), 'io.js 缺少 openNewVariantDialog');
  assert.ok(ioSrc.includes('export function deleteCurrentVariant()'), 'io.js 缺少 deleteCurrentVariant');
  assert.ok(ioSrc.includes('delete act.skinOverrides[delId];'), '删除变体必须清理所有动作的 skinOverrides[delId]');
  assert.ok(ioSrc.includes("const prefix = `${delId}::`;"), '删除变体必须清理该变体的缓存键');
  assert.ok(ioSrc.includes('pendingDeleteAssets.add(item.diskRelPath);'), '删除非共享目录变体时应记录待清理磁盘素材');

  // 联动验证：getActiveCharState 在新增/删除变体时自动同步 variant_order 与当前激活变体回退
  const cfgMod = await import('../src/js/config.js');
  const spec = {
    id: 'kangkang',
    name: '康康',
    variants: [
      { id: 'default', name: '默认', dir: '' },
      { id: 'summer', name: '夏日', dir: 'variants/summer' },
    ],
    actions: [{ id: 'idle', label: '待机', category: 'loop', frames: [{ file: 'idle.webp' }] }],
  };
  const cfg = { pet: { character: 'kangkang', skin: 'summer' }, chars: { kangkang: { variant: 'summer', variant_order: ['summer', 'default'] } } };
  const s1 = cfgMod.getActiveCharState(cfg, spec);
  assert.equal(s1.variant, 'summer');
  assert.deepEqual(s1.variant_order, ['summer', 'default']);

  // 新增第 3 套变体后，应自动追加到 variant_order 末尾
  spec.variants.push({ id: 'winter', name: '冬装', dir: 'variants/winter' });
  const s2 = cfgMod.getActiveCharState(cfg, spec);
  assert.deepEqual(s2.variant_order, ['summer', 'default', 'winter']);

  // 删除当前正在使用的 summer 变体后，应自动回退到 default 并从 variant_order 剔除
  spec.variants = spec.variants.filter(v => v.id !== 'summer');
  const s3 = cfgMod.getActiveCharState(cfg, spec);
  assert.equal(s3.variant, 'default');
  assert.deepEqual(s3.variant_order, ['default', 'winter']);
});

test('Dev.25: 角色助手修改角色/皮肤名称按钮位于删除按钮之后，统一“皮肤”文案', () => {
  const html = fs.readFileSync(path.join(root, 'src/calibrator.html'), 'utf8');
  // 角色栏：新增角色 -> 删除角色 -> 修改角色名称
  const ncIdx = html.indexOf('id="btnNewChar"');
  const dcIdx = html.indexOf('id="btnDeleteChar"');
  const rcIdx = html.indexOf('id="btnRenameChar"');
  assert.ok(ncIdx > 0 && dcIdx > ncIdx && rcIdx > dcIdx,
    '修改角色名称按钮必须位于删除角色按钮之后');
  assert.ok(html.includes('id="btnRenameChar" title="修改当前自定义角色名称">修改角色名称</button>'),
    '修改角色名称按钮文案应统一');

  // 皮肤栏：皮肤 -> varSelect -> 新增皮肤 -> 删除皮肤 -> 修改皮肤名称 -> 在线 URL
  const skinLabelIdx = html.indexOf('<span>皮肤</span>');
  const varIdx = html.indexOf('id="varSelect"');
  const nvIdx = html.indexOf('id="btnNewVariant"');
  const dvIdx = html.indexOf('id="btnDeleteVariant"');
  const rvIdx = html.indexOf('id="btnRenameVariant"');
  const urlIdx = html.indexOf('<span>在线 URL</span>');
  assert.ok(skinLabelIdx > 0 && varIdx > skinLabelIdx && nvIdx > varIdx && dvIdx > nvIdx && rvIdx > dvIdx && urlIdx > rvIdx,
    '皮肤栏顺序应为：皮肤 -> 下拉框 -> 新增皮肤 -> 删除皮肤 -> 修改皮肤名称 -> 在线 URL');
  assert.ok(html.includes('>新增皮肤</button>'), '新增按钮文案应为 新增皮肤');
  assert.ok(html.includes('>删除皮肤</button>'), '删除按钮文案应为 删除皮肤');
  assert.ok(html.includes('>修改皮肤名称</button>'), '修改皮肤名称按钮文案应统一');
  assert.ok(html.includes('id="renameVariantModal"'), '缺少 renameVariantModal 弹窗');
  assert.ok(!html.includes('新增变体') && !html.includes('删除变体') && !html.includes('全变体'),
    'calibrator.html 中不应残留“新增变体/删除变体/全变体”');

  const actionsSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/actions_ui.js'), 'utf8');
  assert.ok(actionsSrc.includes("if ($('btnRenameVariant'))"), 'actions_ui.js 必须控制 btnRenameVariant 可见性');

  const ioSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/io.js'), 'utf8');
  assert.ok(ioSrc.includes('export function openRenameVariantDialog()'), 'io.js 缺少 openRenameVariantDialog');
  assert.ok(ioSrc.includes("if ($('btnRenameVariant')) $('btnRenameVariant').onclick = openRenameVariantDialog;"),
    'io.js 未绑定 btnRenameVariant 点击事件');

  const lookSrc = fs.readFileSync(path.join(root, 'src/js/panel/page_look.js'), 'utf8');
  assert.ok(!lookSrc.includes('形象变体'), '设置页 page_look.js 标题应统一为 皮肤');
});

// Phase B0: shared/frame_layout.js 矩阵单元测试
await test('shared/frame_layout.js 代理图/旧版高清图/宽高图/旋转翻转与锚点投影矩阵单测', async () => {
  const fl = await import('../src/js/shared/frame_layout.js');
  const scales = [0.4, 0.55, 0.74, 0.75, 1.0, 1.2];
  const base = { CW: 472, CH: 525, anchorX: 236, anchorY: 460, headTopY: 80, feetY: 460 };

  for (const s of scales) {
    // 1. 768x768 规范化代理图：永不触发 isHiRes，且保留原 s
    const p = fl.computeFrameLayout({ ...base, iw: 768, ih: 768, s, ax: 384, ay: 650, isProxy: true });
    assert.equal(p.isProxy, true);
    assert.equal(p.isHiRes, false);
    assert.equal(p.s, s);
    assert.equal(p.effS, s);
    assert.equal(p.effW, 768);
    assert.equal(p.effH, 768);
    assert.equal(p.dx, Math.round(236 - 384 * s));
    assert.equal(p.dy, Math.round(460 - 650 * s));

    // 2. 旧版高清图 (1280x1280, isProxy=false)：仅 s < 0.75 时 isHiRes=true
    const h = fl.computeFrameLayout({ ...base, iw: 1280, ih: 1280, s, ax: 640, ay: 1080, isProxy: false, hasExplicitScale: true });
    const expectHi = s < 0.75;
    assert.equal(h.isHiRes, expectHi, `s=${s} isHiRes`);
    assert.equal(h.effS, expectHi ? 1.0 : s, `s=${s} effS`);
    assert.equal(h.effW, expectHi ? 1280 * s : 1280, `s=${s} effW`);
    assert.equal(h.effH, expectHi ? 1280 * s : 1280, `s=${s} effH`);
  }

  // 3. 宽图/高图未显式编辑的巨图防爆限幅
  const huge = fl.computeFrameLayout({ ...base, iw: 4000, ih: 2000, s: 1.0, isProxy: false, hasExplicitScale: false });
  assert.ok(huge.iw * huge.s <= base.CW * 2.5 + 1e-6);
  assert.ok(huge.ih * huge.s <= base.CH * 2.5 + 1e-6);

  // 4. 宽图/高图 + 旋转 + 翻转 + 补边透传
  const rf = fl.computeFrameLayout({ ...base, iw: 640, ih: 480, s: 0.8, rot: 15, flipX: true, flipY: false, padL: 20, padT: 10, padR: 30, padB: 15 });
  assert.equal(rf.CW, base.CW + 50);
  assert.equal(rf.CH, base.CH + 25);
  assert.equal(rf.anchorX, base.anchorX + 20);
  assert.equal(rf.anchorY, base.anchorY + 10);
  assert.equal(rf.rot, 15);
  assert.equal(rf.flipX, true);
  assert.equal(rf.flipY, false);

  // 5. projectNormPoint 正常投影与越界回落
  const normal = fl.computeFrameLayout({ ...base, iw: 472, ih: 525, s: 1.0, ax: 236, ay: 460, rawCW: 472, rawCH: 525 });
  const [ox, oy] = fl.projectNormPoint(normal, 0.5, 0.5);
  assert.ok(Math.abs(ox - 0.5) < 1e-4 && Math.abs(oy - 0.5) < 1e-4);

  const far = { ...normal, dx: 5000, dy: 5000 };
  const [fx, fy] = fl.projectNormPoint(far, 0.5, 0.5);
  assert.ok(fx >= 0.08 && fx <= 0.92 && fy >= 0.05 && fy <= 0.98);

  // 6. computeEffectMetrics 默认值与覆盖倍率
  const em = fl.computeEffectMetrics(normal, 480, 1, { scale: 1.5, speed: 0.8, fontScale: 1.2, origin: [0.4, 0.2], offset: [5, -3] });
  assert.ok(em.baseScale > 0 && Math.abs(em.scale - em.baseScale * 1.5) < 1e-6);
  assert.equal(em.speed, 0.8);
  assert.equal(em.fontScale, 1.2);
  assert.deepEqual(em.origin, [0.4, 0.2]);
  assert.deepEqual(em.offset, [5, -3]);
});

// Phase B1: config.js 动作播放节奏覆盖往返序列化验证
await test('config.js action_dur / action_dwell / action_weight 读写往返与边界保护单测', async () => {
  const cfgMod = await import('../src/js/config.js');
  const iniText = [
    '[pet]',
    'ver = 8',
    'character = dazhuang',
    '[char:dazhuang]',
    'action_dur = wave:0.16,dance:0.08,bad:99',
    'action_dwell = glance:5-12,wave:0.2-200',
    'action_weight = glance:2.5,wave:0.5,too_high:50',
  ].join('\n');
  const loaded = cfgMod.loadConfig(iniText);
  const dz = loaded.chars.dazhuang;
  assert.deepEqual(dz.action_dur, { wave: 0.16, dance: 0.08 });
  assert.deepEqual(dz.action_dwell, { glance: [5, 12], wave: [1, 120] });
  assert.deepEqual(dz.action_weight, { glance: 2.5, wave: 0.5 });

  const out = cfgMod.serializeConfig(loaded);
  assert.ok(out.includes('action_dur = wave:0.16,dance:0.08'), out);
  assert.ok(out.includes('action_dwell = glance:5-12,wave:1-120'), out);
  assert.ok(out.includes('action_weight = glance:2.5,wave:0.5'), out);

  // 未自定义时不写入多余字段，保持向后兼容
  const empty = cfgMod.loadConfig('[pet]\nver = 8\n');
  const emptyOut = cfgMod.serializeConfig(empty);
  assert.ok(!emptyOut.includes('action_dur ='));
  assert.ok(!emptyOut.includes('action_dwell ='));
  assert.ok(!emptyOut.includes('action_weight ='));
});

// Phase B2: shared/frame_layout.js FX_DEFAULTS / resolveFxConfig 全 5 项叠加特效单测
await test('Dev.37 统一微动特效架构：移除独立 FX 面板、7 种特效全部并入 micro 选框并真实运行时验证', async () => {
  const { pathToFileURL } = await import('node:url');
  const html = fs.readFileSync(path.join(root, 'src/calibrator.html'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/main.js'), 'utf8');
  const geoSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/geometry.js'), 'utf8');
  const renSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/renderer.js'), 'utf8');
  const engSrc = fs.readFileSync(path.join(root, 'src/js/engine/engine.js'), 'utf8');
  const emSrc = fs.readFileSync(path.join(root, 'src/js/engine/micro_motion.js'), 'utf8');
  const actSrc = fs.readFileSync(path.join(root, 'src/js/panel/page_actions.js'), 'utf8');
  const remSrc = fs.readFileSync(path.join(root, 'src/js/panel/page_remind.js'), 'utf8');
  const { loadConfig, serializeConfig } = await import(pathToFileURL(path.join(root, 'src/js/config.js')).href);
  const microFx = await import(pathToFileURL(path.join(root, 'src/js/shared/micro_fx.js')).href);
  const sharedMicro = await import(pathToFileURL(path.join(root, 'src/js/shared/micro_motion.js')).href);

  // 1) 独立 FX 面板/按钮/模块必须已彻底移除
  assert.ok(html.includes('id="modeFx"'), 'interact.8: 特效页签 #modeFx 应存在（微动/特效分开）');
  assert.ok(!html.includes('id="fxPanel"'), 'calibrator.html 不应再包含 #fxPanel 浮层');
  assert.ok(!fs.existsSync(path.join(root, 'src/js/calibrator/fx_ui.js')), 'fx_ui.js 应已移除');
  assert.ok(mainSrc.includes("editMode === 'fx'"), 'interact.8: main.js 应包含特效页签 fx 编辑模式');

  // 2) #microMode 必须包含全部 4 种变形 + 7 种特效（共 11 种）
  for (const m of ['sway', 'nod', 'rotate', 'breath', 'scratch', 'zzz', 'dizzy', 'typingBubbles', 'notes', 'dust', 'board']) {
    assert.ok(html.includes(`value="${m}"`), `#microMode 缺少选项 ${m}`);
  }
  assert.ok(microFx.MICRO_FX_MODES.length === 24, 'MICRO_FX_MODES 应包含 24 种特效（旧9+新15）');

  // 3) P0 Bug #1: handleGlobalPointerUp 先保存 inter 再清理并提交 finishBoxCreate
  assert.ok(!/window\.addEventListener\('pointerup',\s*ev\s*=>\s*clearTransientPointerDrags\(ev\)\)/.test(mainSrc),
    'pointerup 不应提前清空 boxInteract');
  assert.ok(/export async function handleGlobalPointerUp[\s\S]*?const inter = CS\.boxInteract;[\s\S]*?clearTransientPointerDrags\(ev\);[\s\S]*?await finishBoxCreate\(inter\)/.test(mainSrc),
    'handleGlobalPointerUp 必须先提交 finishBoxCreate 再结束');

  // 4) 选框边界已彻底放宽（允许自由超出图片）
  assert.ok(geoSrc.includes('const minX = -mf.w * 3, maxX = mf.w * 4;'), 'geometry.js 选框边界未放宽');
  assert.ok(geoSrc.includes('clamp(obb.w, 4, mf.w * 8)'), 'geometry.js 选框尺寸上限未放宽');

  // 5) 三端共享 drawMicroFxRegion 与无偏移数学验证（含超界坐标与 768x768 代理图）
  assert.ok(geoSrc.includes('drawMicroFxRegion('), '#editCanvas 未调用 drawMicroFxRegion');
  assert.ok(renSrc.includes('drawMicroFxRegion('), '#seatCanvas 未调用 drawMicroFxRegion');
  assert.ok(engSrc.includes('drawMicroFxRegion('), '运行时 engine.js 未调用 drawMicroFxRegion');
  const noop = () => {};
  const calls = [];
  const mockCtx = {
    save: noop, restore: noop, translate: noop, rotate: noop,
    beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop,
    arc: noop, ellipse: noop, rect: noop, roundRect: noop,
    fill: () => calls.push('fill'), stroke: noop,
    fillText: (t) => calls.push(`text:${t}`),
    strokeText: noop,
    globalAlpha: 1, font: '', fillStyle: '', strokeStyle: '', lineWidth: 1, textAlign: '', textBaseline: '',
  };
  for (const mode of microFx.MICRO_OVERLAY_FX_MODES) {
    const ok = microFx.drawMicroFxRegion(mockCtx, { enabled: true, mode, amp: 8, period: 2.0 }, { x: -120, y: -80, w: 600, h: 400 }, 1.25, { boardText: '测试标牌' });
    assert.equal(ok, true, `drawMicroFxRegion 失败: ${mode}`);
  }
  assert.ok(calls.some(c => c === 'text:测试标牌'), 'board 渲染未绘制自定义文案');

  // 6) scratch 真实激活测试：warpMicroRegionPixels 在 mode='scratch' 下必须产生有效像素位移
  assert.ok(emSrc.includes("'scratch'"), 'engine/micro_motion.js 未支持 scratch 模式');
  assert.ok(emSrc.includes('if (isMicroOverlayFxMode(effCfg.mode)) return;'), 'engine/micro_motion.js 未跳过叠加特效像素扭曲');
  const w = 16, h = 16;
  const srcBuf = new Uint8ClampedArray(w * h * 4);
  // 中心放一个亮像素，验证 scratch 产生变形输出
  const ci = (8 * w + 8) * 4;
  srcBuf[ci] = 255; srcBuf[ci + 1] = 100; srcBuf[ci + 2] = 50; srcBuf[ci + 3] = 255;
  const outBuf = sharedMicro.warpMicroRegionPixels(srcBuf, {
    aw: w, ah: h, cx: 8, cy: 8, rw: 12, rh: 12, cosA: 1, sinA: 0,
    mode: 'scratch', dx: 2.5, dy: -1.5, rotRad: 0, breathDelta: 0, nodTopHinge: false,
  });
  let changed = 0;
  for (let i = 0; i < srcBuf.length; i++) if (srcBuf[i] !== outBuf[i]) changed++;
  assert.ok(changed > 0, 'scratch 模式下像素未发生挠头位移');

  // 7) 全局切换间隔与常驻标牌往返及 UI 完整性
  const cfg = loadConfig(`[pet]\nver = 8\nswitch_min = 3\nswitch_max = 15\nframe_speed = 1.5\n`, ['glance']);
  cfg.pet.sign_phrases = ['你好世界', '喝水休息'];
  const cfg2 = loadConfig(serializeConfig(cfg), ['glance']);
  assert.equal(cfg2.pet.switch_min, 3);
  assert.equal(cfg2.pet.switch_max, 15);
  assert.equal(cfg2.pet.frame_speed, 1.5);
  assert.deepEqual(cfg2.pet.sign_phrases, ['你好世界', '喝水休息']);
  assert.ok(actSrc.includes('全局切换间隔与播放速度'), '动作页缺少全局切换间隔配置区');
  assert.ok(remSrc.includes('常驻标牌') && remSrc.includes('id="sign-phrases-text"'), '提醒页缺少常驻标牌配置区');
});

// Dev.37 额外回归：store.js allowlist、rigid taskbar 与 pointerdown 竞态守卫
await test('Dev.37: store.js 保留全局切换/播放/常驻标牌，任务栏刚性缩放，pointerdown 防异步竞态', async () => {
  const storeSrc = fs.readFileSync(path.join(root, 'src/js/panel/store.js'), 'utf8');
  const renSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/renderer.js'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/main.js'), 'utf8');
  const { loadConfig, serializeConfig } = await import('../src/js/config.js');

  // 1) 面板字段级 patch：PANEL_PET_FIELDS 必须包含全局切换/播放/标牌字段，
  //    且 save() 走 diffPanelPatch 只下发改动字段（不再全量快照覆盖桌宠侧）
  const mergeSrc = fs.readFileSync(path.join(root, 'src/js/shared/save_merge.js'), 'utf8');
  const fieldsMatch = mergeSrc.match(/PANEL_PET_FIELDS = \[([\s\S]*?)\];/);
  assert.ok(fieldsMatch, 'save_merge.js 缺少 PANEL_PET_FIELDS');
  for (const key of ['switch_min', 'switch_max', 'frame_speed', 'sign_phrases', 'action_dur']) {
    assert.ok(fieldsMatch[1].includes(`'${key}'`), `PANEL_PET_FIELDS 缺少 ${key}`);
  }
  assert.ok(storeSrc.includes('diffPanelPatch(PS.saveBaseline'), 'store.js save() 必须走字段级 diff');
  const keepKeys = [...fieldsMatch[1].matchAll(/'([^']+)'/g)].map(m => m[1]);
  const cfg = loadConfig('[pet]\nver = 8\n', ['glance']);
  cfg.pet.switch_min = 4;
  cfg.pet.switch_max = 12;
  cfg.pet.frame_speed = 1.8;
  cfg.pet.sign_phrases = ['早安', '记得喝水'];
  const patchPet = {};
  for (const k of keepKeys) {
    if (k in cfg.pet) patchPet[k] = Array.isArray(cfg.pet[k]) ? cfg.pet[k].slice() : cfg.pet[k];
  }
  const applied = loadConfig('[pet]\nver = 8\n', ['glance']);
  for (const [k, v] of Object.entries(patchPet)) {
    if (k in applied.pet) applied.pet[k] = Array.isArray(v) ? v.slice() : v;
  }
  const reloaded = loadConfig(serializeConfig(applied), ['glance']);
  assert.equal(reloaded.pet.switch_min, 4);
  assert.equal(reloaded.pet.switch_max, 12);
  assert.equal(reloaded.pet.frame_speed, 1.8);
  assert.deepEqual(reloaded.pet.sign_phrases, ['早安', '记得喝水']);

  // 2) renderer.js 模拟任务栏必须使用刚性离屏画布整张等比缩放，不含视口条件重排
  assert.ok(renSrc.includes('function getRigidTaskbarImage('), 'renderer.js 缺少 getRigidTaskbarImage');
  assert.ok(renSrc.includes('const tbScale = taskbarH / tbImg.h;'), 'renderer.js 缺少统一 tbScale 缩放');
  assert.ok(!renSrc.includes('if (startX > 66)'), 'renderer.js 不应保留导致元素跳动的 startX > 66 判断');
  assert.ok(!renSrc.includes('if (startX > 108)'), 'renderer.js 不应保留导致元素跳动的 startX > 108 判断');
  assert.ok(!renSrc.includes('if (rawPW - (startX + totalW) > 58)'), 'renderer.js 不应保留导致时间跳动的判断');

  // 3) main.js pointerdown 异步竞态防护
  assert.ok(mainSrc.includes('let _pointerDownSeq = 0;'), 'main.js 缺少 _pointerDownSeq');
  assert.ok(mainSrc.includes('if (downSeq !== _pointerDownSeq || !CS.draggingPt) return;'),
    'main.js 必须在 await getActionMedia 后校验 _pointerDownSeq 与 CS.draggingPt');
});

// Dev.38 回归测试：运行时零双重 translate、触发绑定、SIZE_MIN/DEFAULT_SIZE、多屏 visibleNeed、紧凑皮肤与单行全局间隔、标牌跑马灯
await test('Dev.38: 运行时 FX 无双重偏移且复用 _mapImageNormBox、触发绑定、SIZE_MIN=10/DEFAULT_SIZE=35、小尺寸多屏可落地、紧凑皮肤、单行间隔、标牌跑马灯', async () => {
  const engSrc = fs.readFileSync(path.join(root, 'src/js/engine/engine.js'), 'utf8');
  const effSrc = fs.readFileSync(path.join(root, 'src/js/engine/effects.js'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(root, 'src/css/panel.css'), 'utf8');
  const actSrc = fs.readFileSync(path.join(root, 'src/js/panel/page_actions.js'), 'utf8');
  const geoSrc = fs.readFileSync(path.join(root, 'src/js/pet/geometry.js'), 'utf8');
  const cfgMod = await import('../src/js/config.js');
  const { drawBoardTextMarquee } = await import('../src/js/shared/micro_fx.js');
  const { Engine } = await import('../src/js/engine/engine.js');

  // 1) 运行时 FX 不得重复 ctx.translate(padL, padT)，且必须调用 _mapImageNormBox(..., true)
  const fxSection = engSrc.slice(engSrc.indexOf('const _fxFrameIdx ='), engSrc.indexOf('this._drawOSD(ctx, now);'));
  assert.ok(!fxSection.includes('ctx.translate(padL, padT)'), 'FX 叠加绘制处严禁重复 ctx.translate(padL, padT)');
  assert.ok(fxSection.includes('this._mapImageNormBox(this.act, _fxFrameIdx, r.box, true)'),
    'FX 叠加绘制必须复用 _mapImageNormBox(..., true)');
  // 数值验证：_mapImageNormBox(..., true) 支持超界坐标与 flipX
  const mockCanvas = { width: 256, height: 256, getContext: () => ({ clearRect(){}, save(){}, restore(){}, translate(){}, scale(){}, rotate(){} }) };
  const eng = new Engine(mockCanvas);
  eng.CW = 400; eng.CH = 400; eng.anchorX = 200; eng.anchorY = 340;
  eng.poseTransform.set('test', { iw: 200, ih: 200, ax: 100, ay: 170, s: 1, rot: 0, flipX: true, flipY: false });
  const mappedFlip = eng._mapImageNormBox('test', 0, [-0.2, -0.1, 0.3, 0.5], true);
  assert.ok(mappedFlip[0] > 0.5 && mappedFlip[1] < 0.5, `flipX + unclamped 映射异常: ${JSON.stringify(mappedFlip)}`);
  assert.ok(mappedFlip[0] < mappedFlip[2] && mappedFlip[1] < mappedFlip[3]);

  // 2) Dev.39 已移除全部旧版内置 FX 兜底，仅保留 micro 选框 + alwaysOn 与事件门控
  assert.ok(!fxSection.includes('this._drawNotes('), '不得残留旧版 _drawNotes 兜底');
  assert.ok(!fxSection.includes('this._drawBubbles('), '不得残留旧版 _drawBubbles 兜底');
  assert.ok(!fxSection.includes('this._drawBoard('), '不得残留旧版 _drawBoard 兜底');
  assert.ok(!fxSection.includes('this._drawFx('), '不得残留旧版 _drawFx 兜底');
  assert.ok(fxSection.includes('fxRegionActive(r, fxState, this.fxSwitches)'), 'interact.27 触发判定统一走 fxRegionActive（含 alwaysOn legacy）');
  assert.ok(engSrc.includes('dizzy: (Number(this.dizzy) > 0.02)'), 'dizzy legacy 信号保留');
  assert.ok(engSrc.includes("dust: Array.isArray(this.fx)"), 'dust legacy 信号保留');

  // 3) SIZE_MIN=10、DEFAULT_SIZE=35 及小尺寸 visibleNeed 不超过本体 72%
  assert.equal(cfgMod.SIZE_MIN, 10);
  assert.equal(cfgMod.DEFAULT_SIZE, 35);
  assert.ok(geoSrc.includes('const maxRatio = Math.min(frac, 0.72);'));
  const mNeed = geoSrc.match(/export function visibleNeed\(lay, frac, s\) \{[\s\S]*?\n\}/);
  assert.ok(mNeed);
  const evalNeed = new Function('S', 'BODY_X0', 'BODY_X1', 'headLine', 'footLine',
    mNeed[0].replace(/^export /, '') + '\nreturn visibleNeed;')(
    { coordScale: 1 }, 0.16, 0.84, (l, s) => l.headTopY * s, (l, s) => l.feetY * s
  );
  const smallNeed = evalNeed({ W: 40, H: 24, baseW: 40, baseH: 24, headTopY: 0, feetY: 24 }, 0.75, 1);
  assert.ok(smallNeed.h <= 24 * 0.72 + 1e-6, `小尺寸 need.h=${smallNeed.h} 超过 72% 露出上限`);

  // 4) 皮肤卡片紧凑化 CSS 与动作页单行 3 列全局间隔
  assert.ok(cssSrc.includes('repeat(auto-fill, minmax(84px, 1fr))'), 'panel.css 皮肤网格未紧凑化');
  assert.ok(cssSrc.includes('width: 40px;') && cssSrc.includes('height: 40px;'), 'panel.css 皮肤缩略图未改为 40x40');
  assert.ok(actSrc.includes('grid-template-columns:repeat(3,minmax(0,1fr))'), 'page_actions.js 全局切换间隔未改为单行三列');

  // 5) 标牌超宽跑马灯：短文本静态居中，长文本裁剪滚动
  assert.ok(typeof drawBoardTextMarquee === 'function', 'shared/micro_fx.js 必须导出 drawBoardTextMarquee');
  const ops = [];
  const mCtx = {
    measureText: (txt) => ({ width: txt.length * 10 }),
    save: () => ops.push('save'),
    restore: () => ops.push('restore'),
    beginPath: () => {},
    rect: () => ops.push('rect'),
    clip: () => ops.push('clip'),
    fillText: (t, x) => ops.push({ t, x }),
    textAlign: '', textBaseline: ''
  };
  const scrolledShort = drawBoardTextMarquee(mCtx, '短文案', 100, 20, 120, 24, 1.5);
  assert.equal(scrolledShort, false, '短文本不应滚动');
  ops.length = 0;
  const scrolledLong = drawBoardTextMarquee(mCtx, '这是一段非常非常非常非常长的提醒标牌文案', 100, 20, 80, 24, 1.5);
  assert.equal(scrolledLong, true, '超宽文本应启用跑马灯滚动');
  assert.ok(ops.includes('clip'), '跑马灯滚动必须裁剪内框');
  assert.equal(ops.filter(o => typeof o === 'object').length, 2, '跑马灯应绘制首尾双副本实现无缝循环');
});

// Dev.39 回归测试：移除全部内置程序 FX 兜底、dazhuang 显式迁移至 microMotion.regions、常开开关 alwaysOn
await test('Dev.39: 无 micro 选框零旧版特效、dazhuang 显式迁移、alwaysOn 常开开关端到端', async () => {
  const html = fs.readFileSync(path.join(root, 'src/calibrator.html'), 'utf8');
  const geoSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/geometry.js'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/main.js'), 'utf8');
  const engSrc = fs.readFileSync(path.join(root, 'src/js/engine/engine.js'), 'utf8');
  const charJson = JSON.parse(fs.readFileSync(path.join(root, 'src/assets/character.json'), 'utf8'));

  // 1) UI 常开开关与事件绑定
  assert.ok(html.includes('id="chkMicroAlwaysOn"') && html.includes('常开'), 'calibrator.html 缺少 常开 开关 #chkMicroAlwaysOn');
  assert.ok(geoSrc.includes('chkMicroAlwaysOn') && geoSrc.includes('alwaysOn'), 'geometry.js 未同步/保存 alwaysOn');
  assert.ok(mainSrc.includes("'chkMicroAlwaysOn'") && mainSrc.includes('alwaysOn:'), 'main.js 未绑定/写入 alwaysOn');

  // 2) engine.js render() 不得残留旧版内置角色 FX 调用
  const renderBody = engSrc.slice(engSrc.indexOf('render(now) {'), engSrc.indexOf('isThrowMirrorFrame('));
  assert.ok(!renderBody.includes('this._shyExtras('), 'render() 不得残留 _shyExtras 兜底');
  assert.ok(!renderBody.includes('this._drawFx('), 'render() 不得残留 _drawFx 兜底');
  assert.ok(!renderBody.includes('this._drawNotes('), 'render() 不得残留 _drawNotes 兜底');
  assert.ok(!renderBody.includes('this._drawBubbles('), 'render() 不得残留 _drawBubbles 兜底');
  assert.ok(!renderBody.includes('this._drawBoard('), 'render() 不得残留 _drawBoard 兜底');

  // 3) 内置 dazhuang character.json 已显式迁移为 microMotion.regions
  const expectedModes = {
    doze: 'zzz', sad: 'zzz', typing: 'typingBubbles', shy: 'scratch',
    sign: 'board', music: 'notes', struggle: 'dizzy', tumble: 'dust'
  };
  const actMap = new Map(charJson.actions.map(a => [a.id, a]));
  for (const [aid, mode] of Object.entries(expectedModes)) {
    const regs = actMap.get(aid)?.effects?.microMotion?.regions || [];
    assert.ok(regs.some(r => r.mode === mode && Array.isArray(r.box) && r.box.length === 4),
      `dazhuang 动作 ${aid} 缺少显式迁移的 microMotion region mode=${mode}`);
  }

  // 4) 运行时验证：无 micro 选框零输出；alwaysOn=false 等触发；alwaysOn=true 忽略设备状态直接播放
  const { Engine } = await import('../src/js/engine/engine.js');
  let drawOps = 0;
  const mkCanvas = (w = 128, h = 128) => {
    const ctx = {
      globalAlpha: 1, font: '', fillStyle: '', strokeStyle: '', lineWidth: 1, textAlign: '', textBaseline: '',
      clearRect() {}, drawImage() {}, save() {}, restore() {}, translate() {}, rotate() {}, scale() {}, setTransform() {},
      beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, arc() {}, ellipse() {}, rect() {}, roundRect() {}, clip() {},
      fill() { drawOps++; }, stroke() {}, fillText() { drawOps++; }, strokeText() {}, measureText(s) { return { width: s.length * 8 }; },
    };
    return { width: w, height: h, getContext: () => ctx };
  };
  const baseImg = mkCanvas(128, 128);
  const eng = new Engine(mkCanvas(128, 128));
  eng.scale = 1; eng.dpr = 1; eng.winScale = 1; eng._webDpr = 1;
  eng.W = 128; eng.petH = 128; eng.CW = 128; eng.CH = 128; eng.headroom = 0;
  eng.anchorX = 64; eng.anchorY = 100;
  eng.stage = mkCanvas(128, 128); eng.stageCtx = eng.stage.getContext('2d');
  eng.blinkBuf = mkCanvas(128, 128); eng.blinkBufCtx = eng.blinkBuf.getContext('2d');
  eng._sc = (_k, src) => src;
  eng.act = 'idle'; eng.actT0 = 0;
  eng.actionFrames = new Map([['idle', [{ idx: 0, canvas: baseImg, ax: 64, ay: 100, s: 1, w: 128, h: 128 }]]]);

  // Case A: 无 micro 选框，即使 notes/bubbles/fx/board 全有数据也零绘制
  eng.charSpec = { id: 't', actionMap: new Map([['idle', { id: 'idle', effects: {} }]]) };
  eng.notes = [{ x: 60, y: 20, t0: 0, life: 5 }];
  eng.bubbles = [{ ch: 'A', x: 60, y: 20, t0: 0 }];
  eng.fx = [{ kind: 'dust', x: 60, y: 100, t0: 0 }];
  eng.board = { text: '测试标牌', t0: 0, dur: 10 };
  drawOps = 0;
  eng.render(1.0);
  assert.equal(drawOps, 0, '无 micro 选框时不应渲染任何内置旧版 FX');

  // Case B: 有 notes micro 选框且 alwaysOn=false，无 notes 事件时不绘制
  eng.notes = [];
  eng.charSpec = { id: 't', actionMap: new Map([['idle', { id: 'idle', effects: {
    microMotion: { enabled: true, regions: [{ enabled: true, mode: 'notes', alwaysOn: false, amp: 6, period: 2, box: [0.1, 0.1, 0.9, 0.5] }] }
  } }]]) };
  drawOps = 0;
  eng.render(1.0);
  assert.equal(drawOps, 0, 'alwaysOn=false 且无事件触发时不应播放 notes');

  // Case C: alwaysOn=true，即使无 notes 事件也立即播放
  eng.charSpec.actionMap.get('idle').effects.microMotion.regions[0].alwaysOn = true;
  drawOps = 0;
  eng.render(1.0);
  assert.ok(drawOps > 0, 'alwaysOn=true 时即使无设备/事件触发也必须播放特效');
});

// Dev.40 回归测试：alwaysOn 持久化与可见性门控、dazhuang 迁移不被 MICRO_MOTION_BY_SKIN 覆盖、移除打字形变与死代码
await test('Dev.40: alwaysOn 保留且仅触发型 FX 可见、dazhuang 显式迁移生效、无打字形变、死代码清理', async () => {
  const { MICRO_TRIGGERED_FX_MODES, isMicroTriggeredFxMode } = await import('../src/js/shared/micro_fx.js');
  const geoSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/geometry.js'), 'utf8');
  const mmSrc = fs.readFileSync(path.join(root, 'src/js/engine/micro_motion.js'), 'utf8');
  const engSrc = fs.readFileSync(path.join(root, 'src/js/engine/engine.js'), 'utf8');
  const effSrc = fs.readFileSync(path.join(root, 'src/js/engine/effects.js'), 'utf8');
  const conSrc = fs.readFileSync(path.join(root, 'src/js/engine/constants.js'), 'utf8');
  const charJson = JSON.parse(fs.readFileSync(path.join(root, 'src/assets/character.json'), 'utf8'));

  assert.deepEqual(MICRO_TRIGGERED_FX_MODES, ['dizzy', 'typingBubbles', 'notes', 'dust', 'board', 'hearts', 'sweat']);
  for (const m of ['dizzy', 'typingBubbles', 'notes', 'dust', 'board']) {
    assert.equal(isMicroTriggeredFxMode(m), true, `${m} 应显示常开开关`);
  }
  for (const m of ['sway', 'nod', 'rotate', 'breath', 'scratch', 'zzz']) {
    assert.equal(isMicroTriggeredFxMode(m), false, `${m} 不应显示常开开关`);
  }
  const mroBody = geoSrc.slice(geoSrc.indexOf('export function microRegionsOf('), geoSrc.indexOf('export function syncMicroCompat('));
  assert.ok(mroBody.includes('out.alwaysOn = r.alwaysOn'), 'microRegionsOf 不得丢弃 alwaysOn');
  assert.ok(geoSrc.includes("lbl.style.display = isTrig ? '' : 'none';"), 'syncMicroInputs/applyMicroInputs 必须控制常开开关显隐');
  assert.ok(mmSrc.includes('} else if (Array.isArray(base.regions) && base.regions.length) {'),
    '_effMicroCfg 必须优先保留显式 base.regions，防止内置皮肤覆盖 dazhuang 迁移后的特效选框');
  const actMap = new Map(charJson.actions.map(a => [a.id, a]));
  assert.equal(actMap.get('typing')?.effects?.handTap, undefined, 'typing 不得再包含手部形变 handTap');
  assert.equal(actMap.get('typing')?.effects?.sweat, undefined, 'typing 不得再包含汗滴 sweat');
  assert.ok(!conSrc.includes('DEFAULT_SHY_HAND_BOX'), 'constants.js 不得残留 DEFAULT_SHY_HAND_BOX');
  assert.ok(!mmSrc.includes('_handTap('), 'micro_motion.js 不得残留 _handTap');
  assert.ok(!mmSrc.includes('_shyExtras('), 'micro_motion.js 不得残留 _shyExtras');
  for (const dead of ['_drawZzz(', '_drawDizzy(', '_drawSweat(', '_drawBubbles(', '_drawNotes(', '_drawFx(', '_drawBoard(']) {
    assert.ok(!effSrc.includes(dead), `effects.js 不得残留死代码 ${dead}`);
  }
  assert.ok(!engSrc.includes('this._handTap('), 'engine.js 不得残留打字手部形变 _handTap');
  assert.ok(!engSrc.includes('this._drawSweat('), 'engine.js 不得残留 _drawSweat');
  assert.ok(!engSrc.includes('this._drawZzz('), 'engine.js 不得残留 _drawZzz');
  assert.ok(!engSrc.includes('this._drawDizzy('), 'engine.js 不得残留 _drawDizzy');
  assert.ok(effSrc.includes('_drawOSD('), 'effects.js 必须保留系统 _drawOSD');
});

// Dev.40 补充回归：amp / period 对全部 6 种叠加 FX 均实际生效（含 board 滚动速度与放宽上限）
await test('Dev.40: micro FX 的 amp 与 period 均真实影响渲染尺寸/速度（含 board 跑马灯速度）', async () => {
  const { drawMicroFxRegion } = await import('../src/js/shared/micro_fx.js');
  const capture = (mode, reg, now = 1.23) => {
    const fonts = [];
    const texts = [];
    const rects = [];
    const ctx = {
      globalAlpha: 1, font: '', fillStyle: '', strokeStyle: '', lineWidth: 1, textAlign: '', textBaseline: '',
      save(){}, restore(){}, translate(){}, rotate(){}, beginPath(){}, closePath(){},
      moveTo(){}, lineTo(){}, arc(){}, ellipse(_x, _y, rx){ rects.push(rx); },
      rect(){}, roundRect(_x, _y, rw){ rects.push(rw); }, clip(){}, fill(){}, stroke(){},
      fillText(t, x){ fonts.push(this.font); texts.push({ t, x }); },
      strokeText(){}, measureText(s){ return { width: s.length * 14 }; }
    };
    drawMicroFxRegion(ctx, { enabled: true, mode, ...reg }, { x: 0, y: 0, w: 120, h: 80 }, now, { boardText: '这是一段很长很长的提醒标牌文案用于测试速度' });
    return { fonts, texts, rects };
  };
  // zzz/notes/typingBubbles/board 字号随 amp 增大；dust 半径随 amp 增大
  const z1 = capture('zzz', { amp: 6, period: 2 });
  const z2 = capture('zzz', { amp: 24, period: 2 });
  assert.notEqual(z1.fonts[0], z2.fonts[0], 'zzz amp 未影响字号');
  const b1 = capture('typingBubbles', { amp: 6, period: 2 });
  const b2 = capture('typingBubbles', { amp: 24, period: 2 });
  assert.ok(b2.rects[0] > b1.rects[0], 'typingBubbles amp=24 应大于 amp=6');
  const d1 = capture('dust', { amp: 6, period: 2 }, 0.5);
  const d2 = capture('dust', { amp: 24, period: 2 }, 0.5);
  assert.ok(d2.rects[0] > d1.rects[0], 'dust amp=24 应大于 amp=6');
  // board 跑马灯偏移随 period 改变（period 越小滚得越快）
  const bdFast = capture('board', { amp: 6, period: 1.0 }, 1.0);
  const bdSlow = capture('board', { amp: 6, period: 4.0 }, 1.0);
  assert.notEqual(bdFast.texts[0].x, bdSlow.texts[0].x, 'board period 未影响跑马灯滚动速度');
});


await test('Dev.41: isMicro* 全量导入检查、编辑器/运行态一致性、zzzEnabled 与跨屏 DPI 中心点修复', async () => {
  const geoSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/geometry.js'), 'utf8');
  assert.ok(geoSrc.includes('isMicroTriggeredFxMode') && /import\s+\{[^}]*isMicroTriggeredFxMode[^}]*\}\s+from\s+['"]\.\.\/shared\/micro_fx\.js['"]/.test(geoSrc),
    'calibrator/geometry.js 必须从 ../shared/micro_fx.js 导入 isMicroTriggeredFxMode');
  assert.ok(geoSrc.includes('if (mm && Array.isArray(mm.regions) && mm.regions.length)'),
    'calibrator/geometry.js effectiveMicroMotionCfg 必须优先返回 character.json 的显式 mm.regions');

  const engSrc = fs.readFileSync(path.join(root, 'src/js/engine/engine.js'), 'utf8');
  assert.ok(engSrc.includes('zzz: this.zzzEnabled !== false'),
    'engine.js zzz legacy 信号必须受 this.zzzEnabled 开关控制');
  assert.ok(!engSrc.includes('eff.shyScratch') && !engSrc.includes('eff.zzz'),
    'engine.js 不得残留旧版 eff.shyScratch 或 eff.zzz 检查');

  const mmSrc = fs.readFileSync(path.join(root, 'src/js/engine/micro_motion.js'), 'utf8');
  assert.ok(!mmSrc.includes('Math.max(0.4, Number('),
    'engine/micro_motion.js 周期下限必须与 UI/micro_fx 对齐为 0.3');

  const charJsSrc = fs.readFileSync(path.join(root, 'src/js/character.js'), 'utf8');
  for (const k of ['effects.handTap', 'effects.sweat', 'effects.shyScratch', 'effects.zzz', 'effects.typingBubbles', 'effects.dizzy']) {
    assert.ok(!charJsSrc.includes(k), `character.js 不得残留死字段 ${k}`);
  }

  const rsSrc = fs.readFileSync(path.join(root, 'src-tauri/src/lib.rs'), 'utf8');
  assert.ok(rsSrc.includes('est_w * m.scale * 0.5') && rsSrc.includes('est_h * m.scale * 0.5'),
    'lib.rs open_panel 必须使用逻辑尺寸 * m.scale 计算物理窗口中心点');

  // 静态扫描全量 src/js/**/*.js，防止任何 isMicro* / MICRO_TRIGGERED_FX_MODES 漏导入
  const syms = ['isMicroTriggeredFxMode', 'isMicroOverlayFxMode', 'isMicroFxMode', 'isMicroScratchMode', 'MICRO_TRIGGERED_FX_MODES', 'drawMicroFxRegion'];
  const walk = d => {
    const out = [];
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) out.push(...walk(p));
      else if (ent.name.endsWith('.js')) out.push(p);
    }
    return out;
  };
  for (const fp of walk(path.join(root, 'src/js'))) {
    const s = fs.readFileSync(fp, 'utf8');
    for (const sym of syms) {
      if (!new RegExp(`\\b${sym}\\b`).test(s)) continue;
      const ok = new RegExp(`import\\s+[^;]*\\b${sym}\\b`).test(s)
        || new RegExp(`export\\s+(?:const|let|var|function)\\s+${sym}\\b`).test(s);
      assert.ok(ok, `${path.relative(root, fp)} 使用了未导入/未声明的符号 ${sym}`);
    }
  }

  // 验证 micro_fx.js 运行期导出与行为 + geometry.js 无 ReferenceError（通过最小 mock 验证）
  const fxMod = await import('../src/js/shared/micro_fx.js');
  assert.equal(fxMod.isMicroTriggeredFxMode('typingBubbles'), true);
  assert.equal(fxMod.isMicroTriggeredFxMode('zzz'), false);
  assert.equal(fxMod.isMicroTriggeredFxMode('scratch'), false);
  // 验证 microRegionsOf 逻辑无未定义引用：将 geometry.js 的 microRegionsOf 抽取验证或直接动态执行
  const fnMatch = geoSrc.match(/export function microRegionsOf\(cfg\)\s*\{[\s\S]*?\n\}/);
  assert.ok(fnMatch, '未找到 microRegionsOf');
  const microRegionsOf = new Function('isMicroTriggeredFxMode', 'isMicroFxMode', 'isFxTrigger', `return (${fnMatch[0].replace(/^export\s+/, '')})`)(fxMod.isMicroTriggeredFxMode, fxMod.isMicroFxMode, fxMod.isFxTrigger);
  const parsed = microRegionsOf({
    regions: [
      { mode: 'typingBubbles', alwaysOn: true, amp: 8, period: 1.2, box: [0.1, 0.4, 0.9, 0.6] },
      { mode: 'zzz', alwaysOn: true, amp: 6, period: 2.6, box: [0.5, 0.05, 0.8, 0.3] },
    ]
  });
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].alwaysOn, true, '触发型 FX 必须保留 alwaysOn');
  assert.equal(parsed[1].alwaysOn, true, 'interact.27 起全部特效可配触发，zzz 保留 alwaysOn');
});


test('Dev.42: 微动/特效默认作用于动作所有帧（移除 blink.frameKeys 误触发）及仅当前帧开关', async () => {
  const html = fs.readFileSync(path.join(root, 'src/calibrator.html'), 'utf8');
  assert.ok(html.includes('id="chkMicroPerFrame"'), 'calibrator.html 必须包含 #chkMicroPerFrame 复选框');

  const geoSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/geometry.js'), 'utf8');
  const ensureBlock = geoSrc.match(/export function ensureEditableMicroCfg\([\s\S]*?\n\}/)?.[0] || '';
  assert.ok(ensureBlock && !ensureBlock.includes('blink.frameKeys'),
    'ensureEditableMicroCfg 不得再把 act.blink.frameKeys 当作微动逐帧编辑开关');

  const mainSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/main.js'), 'utf8');
  assert.ok(mainSrc.includes("chkMicroPerFrame") && mainSrc.includes('setMicroPerFrameMode'),
    'calibrator/main.js 必须绑定 #chkMicroPerFrame 并调用 setMicroPerFrameMode');

  // 运行期逻辑验证：提取 microRegionsOf / isMicroPerFrameMode / ensureEditableMicroCfg / setMicroPerFrameMode
  const fxMod = await import('../src/js/shared/micro_fx.js');
  const mockCS = { curFrameIdx: 0, curVariant: 'v1' };
  const makeOv = (act, create = false) => {
    act.skinOverrides = act.skinOverrides || {};
    if (!act.skinOverrides.v1 && create) act.skinOverrides.v1 = {};
    return act.skinOverrides.v1 || null;
  };
  const extractFn = name => {
    const m = geoSrc.match(new RegExp(`export function ${name}\\([\\s\\S]*?\\n\\}`));
    assert.ok(m, `未找到 ${name}`);
    return m[0].replace(/^export\s+/, '');
  };
  const api = new Function(
    'CS', 'variantOverride', 'isMicroTriggeredFxMode', 'isMicroFxMode', 'isFxTrigger', 'isBuiltinDazhuang', 'currentFrameKey',
    'MICRO_MOTION_BY_SKIN', 'MICRO_MOTION', 'legacySharedApplies', 'isLegacySharedEdit',
    [
      extractFn('effectiveMicroMotionCfg'),
      extractFn('microRegionsOf'),
      extractFn('isMicroPerFrameMode'),
      extractFn('setMicroPerFrameMode'),
      extractFn('ensureEditableMicroCfg'),
      'return { effectiveMicroMotionCfg, microRegionsOf, isMicroPerFrameMode, setMicroPerFrameMode, ensureEditableMicroCfg };'
    ].join('\n')
  )(
    mockCS, makeOv, fxMod.isMicroTriggeredFxMode, fxMod.isMicroFxMode, fxMod.isFxTrigger, () => false, () => null,
    {}, {}, () => true, () => false
  );

  // 多帧 + 带 blink.frameKeys 动作（模拟 music/sock）
  const act = {
    id: 'music',
    frames: [{ file: 'm1.webp' }, { file: 'm2.webp' }, { file: 'm3.webp' }],
    blink: { frameKeys: ['music', 'music2', 'music3'] },
    effects: {
      microMotion: {
        enabled: true, mode: 'notes', amp: 6, period: 2.1, box: [0.1, 0, 0.9, 0.3],
        regions: [{ enabled: true, mode: 'notes', amp: 6, period: 2.1, angle: 0, box: [0.1, 0, 0.9, 0.3], alwaysOn: false }]
      }
    }
  };

  // 1) 默认关闭“仅当前帧”：即使有 blink.frameKeys，编辑仍写入动作级（无 list），所有帧共享
  assert.equal(api.isMicroPerFrameMode(act), false);
  const s0 = api.ensureEditableMicroCfg(act, 0);
  s0.regions.push({ enabled: true, mode: 'sway', amp: 5, period: 3, angle: 0, box: [0.2, 0.6, 0.8, 0.9] });
  assert.equal(Array.isArray(act.skinOverrides.v1.microMotion.list), false, '默认编辑不得生成 ov.microMotion.list');
  assert.equal(api.effectiveMicroMotionCfg(act, 0).regions.length, 2);
  assert.equal(api.effectiveMicroMotionCfg(act, 1).regions.length, 2);
  assert.equal(api.effectiveMicroMotionCfg(act, 2).regions.length, 2);

  // 2) 开启“仅当前帧”：生成 list 快照；编辑第 1 帧不影响第 0、2 帧
  const s1 = api.setMicroPerFrameMode(act, true, 1);
  assert.equal(api.isMicroPerFrameMode(act), true);
  assert.equal(Array.isArray(act.skinOverrides.v1.microMotion.list), true);
  assert.equal(act.skinOverrides.v1.microMotion.list.length, 3);
  s1.regions.push({ enabled: true, mode: 'dust', amp: 7, period: 1.0, angle: 0, box: [0.1, 0.7, 0.9, 1.0], alwaysOn: true });
  assert.equal(api.effectiveMicroMotionCfg(act, 0).regions.length, 2, '第 0 帧不得被第 1 帧编辑影响');
  assert.equal(api.effectiveMicroMotionCfg(act, 1).regions.length, 3, '第 1 帧应包含新增特效');
  assert.equal(api.effectiveMicroMotionCfg(act, 2).regions.length, 2, '第 2 帧不得被第 1 帧编辑影响');

  // 3) 切回关闭：将当前帧（第 1 帧）收敛回动作级并清除 list，所有帧共享
  api.setMicroPerFrameMode(act, false, 1);
  assert.equal(api.isMicroPerFrameMode(act), false);
  assert.equal(Array.isArray(act.skinOverrides.v1.microMotion.list), false, '切回关闭必须清除 list');
  assert.equal(api.effectiveMicroMotionCfg(act, 0).regions.length, 3);
  assert.equal(api.effectiveMicroMotionCfg(act, 1).regions.length, 3);
  assert.equal(api.effectiveMicroMotionCfg(act, 2).regions.length, 3);

  // 4) 新增提醒牌（board）选区时默认 alwaysOn: true，其他模式不变
  assert.equal(fxMod.defaultFxTrigger('board'), 'always',
    'finishBoxCreate 新增提醒牌 (board) 选区必须默认常开（trigger=always/alwaysOn=true）');
});


test('Dev.43: 多屏截图工具框随选区动态跨显示器切换（含负坐标副屏）', async () => {
  const ssMod = await import('../src/js/shared/shot_selection.js');
  const rsSrc = fs.readFileSync(path.join(root, 'src-tauri/src/lib.rs'), 'utf8');
  assert.ok(rsSrc.includes('fn take_shot_data(window: WebviewWindow, state: State<AppState>)') && rsSrc.includes('"monitors": monitors'),
    'lib.rs take_shot_data 必须返回全部显示器矩形列表 monitors');
  const shotSrc = fs.readFileSync(path.join(root, 'src/js/shot.js'), 'utf8');
  assert.ok(shotSrc.includes('pickActiveMonitorRect') && shotSrc.includes('activeMonCssRect(sr, avoidPt)'),
    'shot.js positionUI 必须按当前选区与光标动态选择所在显示器');

  const monLeft = { left: 0, top: 0, width: 1920, height: 1080 };
  const monRight = { left: 1920, top: 0, width: 1920, height: 1080 };
  const mons = [monLeft, monRight];
  const bar = { width: 500, height: 42 };

  const selRight = { left: 2100, top: 200, right: 2600, bottom: 500, width: 500, height: 300 };
  const m1 = ssMod.pickActiveMonitorRect(mons, selRight, null, monLeft);
  assert.equal(m1.left, 1920, '选区在右屏时应切换到右屏');
  const p1 = ssMod.computeToolbarPosition(selRight, bar, m1, null, 10);
  assert.ok(p1.left >= 1920 && p1.left + bar.width <= 3840, '工具栏应留在右屏内');

  const selLeft = { left: 300, top: 200, right: 800, bottom: 500, width: 500, height: 300 };
  const m2 = ssMod.pickActiveMonitorRect(mons, selLeft, null, monRight);
  assert.equal(m2.left, 0, '选区拖回左屏时应切回左屏');
  const p2 = ssMod.computeToolbarPosition(selLeft, bar, m2, null, 10);
  assert.ok(p2.left >= 0 && p2.left + bar.width <= 1920, '工具栏应留在左屏内');

  const m3 = ssMod.pickActiveMonitorRect(mons, null, { x: 2500, y: 400 }, monLeft);
  assert.equal(m3.left, 1920, '无选区时应跟随光标所在右屏');

  const selSpan = { left: 1700, top: 200, right: 2300, bottom: 500, width: 600, height: 300 };
  assert.equal(ssMod.pickActiveMonitorRect(mons, selSpan, { x: 2200, y: 350 }, monLeft).left, 1920);
  assert.equal(ssMod.pickActiveMonitorRect(mons, selSpan, { x: 1800, y: 350 }, monRight).left, 0);
});


test('Dev.44: 截图底部提示(#tip/#toast)避让工具栏不遮挡与原装皮肤替换完整性', async () => {
  const ssMod = await import('../src/js/shared/shot_selection.js');
  const shotSrc = fs.readFileSync(path.join(root, 'src/js/shot.js'), 'utf8');
  assert.ok(shotSrc.includes('computeOverlayHintPosition'), 'shot.js positionUI 必须调用 computeOverlayHintPosition 避让工具栏');

  const mon = { left: 1920, top: 0, width: 1920, height: 1080 };
  const tipSize = { width: 360, height: 28 };
  const barAtBottom = [{ left: 2600, top: 1020, width: 540, height: 42 }];
  const t1 = ssMod.computeOverlayHintPosition(tipSize, mon, barAtBottom, 'bottom', 8);
  assert.equal(t1.hidden, false);
  assert.ok(t1.top + tipSize.height <= 1020 || t1.top >= 1062, '工具栏在底部时 #tip 必须避让到不遮挡位置');

  const barAtTop = [{ left: 2600, top: 12, width: 540, height: 42 }];
  const t2 = ssMod.computeOverlayHintPosition({ width: 200, height: 34 }, mon, barAtTop, 'top', 8);
  assert.ok(t2.top >= 62 || t2.top + 34 <= 12, '工具栏在顶部时 #toast 必须避让到不遮挡位置');

  // 负坐标副屏正常居中
  const negMon = { left: -1920, top: 0, width: 1920, height: 1080 };
  const t3 = ssMod.computeOverlayHintPosition(tipSize, negMon, [], 'bottom', 8);
  assert.equal(t3.left, -960);

  // 原装 dazhuang character.json 必须保留内置 id/name 与显式 microMotion.regions 且无死字段
  const ch = JSON.parse(fs.readFileSync(path.join(root, 'src/assets/character.json'), 'utf8'));
  assert.equal(ch.id, 'dazhuang');
  assert.equal(ch.name, '大壮');
  const signAct = ch.actions.find(a => a.id === 'sign');
  assert.ok(signAct && signAct.effects && signAct.effects.microMotion && signAct.effects.microMotion.regions.length > 0,
    'sign 动作必须保留显式 microMotion.regions');
});


test('Dev.45: BUILTIN_SKIN_OVERRIDES 与 src/assets/character.json 严格一致防漏同步', async () => {
  const chJson = JSON.parse(fs.readFileSync(path.join(root, 'src/assets/character.json'), 'utf8'));
  const charJsSrc = fs.readFileSync(path.join(root, 'src/js/character.js'), 'utf8');
  const androidCharJsSrc = fs.readFileSync(path.join(root, 'android/app/src/main/assets/pet/js/character.js'), 'utf8');
  assert.equal(charJsSrc, androidCharJsSrc, 'android 镜像 character.js 必须与 src/js/character.js 完全一致');

  const mOv = charJsSrc.match(/const BUILTIN_SKIN_OVERRIDES = \{([\s\S]*?)\n\};/);
  assert.ok(mOv, 'character.js 必须包含 BUILTIN_SKIN_OVERRIDES');
  const jsOverrides = {};
  for (const line of mOv[1].split(/\r?\n/)) {
    const lm = line.match(/^\s*([a-zA-Z0-9_]+):\s*(\{.*\}),?\s*$/);
    if (lm) jsOverrides[lm[1]] = JSON.parse(lm[2]);
  }

  const sortDeep = (v) => {
    if (Array.isArray(v)) return v.map(sortDeep);
    if (v && typeof v === 'object') {
      const out = {};
      for (const k of Object.keys(v).sort()) out[k] = sortDeep(v[k]);
      return out;
    }
    return v;
  };

  for (const act of chJson.actions) {
    const jsonOv = act.skinOverrides || null;
    const jsOv = jsOverrides[act.id] || null;
    assert.deepEqual(
      sortDeep(jsOv),
      sortDeep(jsonOv),
      `动作 ${act.id} 的 BUILTIN_SKIN_OVERRIDES 与 src/assets/character.json skinOverrides 不一致`
    );
  }

  const mFx = charJsSrc.match(/const BUILTIN_FX_REGIONS = \{([\s\S]*?)\n\};/);
  assert.ok(mFx, 'character.js 必须包含 BUILTIN_FX_REGIONS');
  const jsFxRegions = {};
  for (const line of mFx[1].split(/\r?\n/)) {
    const lm = line.match(/^\s*([a-zA-Z0-9_]+):\s*(\[.*\]),?\s*$/);
    if (lm) jsFxRegions[lm[1]] = JSON.parse(lm[2]);
  }
  for (const act of chJson.actions) {
    const jsonRegions = act.effects && act.effects.microMotion && Array.isArray(act.effects.microMotion.regions)
      ? act.effects.microMotion.regions
      : null;
    const jsRegions = jsFxRegions[act.id] || null;
    assert.deepEqual(
      sortDeep(jsRegions),
      sortDeep(jsonRegions),
      `动作 ${act.id} 的 BUILTIN_FX_REGIONS 与 src/assets/character.json effects.microMotion.regions 不一致`
    );
  }
});


test('Dev.46: LRU 缓存逐条淘汰、腮红渐变复用与 lib.rs 零 unwrap 加固', async () => {
  const engSrc = fs.readFileSync(path.join(root, 'src/js/engine/engine.js'), 'utf8');
  const mmSrc = fs.readFileSync(path.join(root, 'src/js/engine/micro_motion.js'), 'utf8');
  const libRs = fs.readFileSync(path.join(root, 'src-tauri/src/lib.rs'), 'utf8');

  assert.ok(!engSrc.includes('if (this.hitMaskCache.size >= 64) this.hitMaskCache.clear();'),
    'hitMaskCache 不应整表 clear()');
  assert.ok(engSrc.includes('this.hitMaskCache.keys().next().value'),
    'hitMaskCache 应使用 LRU 逐条淘汰最旧键');

  assert.ok(!mmSrc.includes('if (this.legSwingCache.size >= 128) this.legSwingCache.clear();'),
    'legSwingCache 不应整表 clear()');
  assert.ok(mmSrc.includes('this.legSwingCache.keys().next().value'),
    'legSwingCache 应使用 LRU 逐条淘汰最旧键');

  assert.ok(mmSrc.includes('this._blushSprite'),
    '_blush 应复用离屏径向渐变精灵而非每帧 createRadialGradient');

  const unwrapMatches = libRs.match(/\.unwrap\(\)/g) || [];
  assert.equal(unwrapMatches.length, 0, `lib.rs 不应残留 .unwrap()，实际发现 ${unwrapMatches.length} 处`);
});


test('Dev.46: 在线 URL 角色导入链路与外观页「导入 URL」按钮校验', async () => {
  const ri = await import('../src/js/shared/remote_import.js');
  assert.equal(ri.validateRemoteCharacterUrl(' https://example.com/a/character.json '), 'https://example.com/a/character.json');
  assert.equal(ri.validateRemoteCharacterUrl('http://127.0.0.1:8080/pack.zip'), 'http://127.0.0.1:8080/pack.zip');
  assert.throws(() => ri.validateRemoteCharacterUrl(''), /请输入在线角色 URL/);
  assert.throws(() => ri.validateRemoteCharacterUrl('file:///tmp/a.json'), /仅支持 http/);
  assert.throws(() => ri.validateRemoteCharacterUrl('javascript:alert(1)'), /仅支持 http/);

  const paths = ri.collectCharacterAssetPaths({
    avatar: 'avatar.webp',
    variants: [{ id: 's1', dir: 'skins/s1' }],
    actions: [{
      id: 'idle',
      frames: [{ file: 'idle.webp' }, { file: 'https://cdn.example.com/abs.webp' }, { file: '../evil.webp' }],
      blink: { closedFile: 'idle_c.webp' },
      projectile: { file: 'proj.webp' }
    }]
  });
  assert.ok(paths.includes('avatar.webp'));
  assert.ok(paths.includes('idle.webp'));
  assert.ok(paths.includes('skins/s1/idle.webp'));
  assert.ok(paths.includes('idle_c.webp'));
  assert.ok(paths.includes('proj.webp'));
  assert.ok(!paths.some(p => p.includes('evil.webp') || p.includes('https://')));

  const id1 = ri.allocateSafeCharId('dazhuang', new Set(['dazhuang']));
  assert.ok(id1 !== 'dazhuang' && id1.startsWith('online_'));
  const id2 = ri.allocateSafeCharId('hero', new Set(['hero', 'hero_2']));
  assert.equal(id2, 'hero_3');

  const ioSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/io.js'), 'utf8');
  assert.ok(ioSrc.includes('fetchRemoteCharacterPackage') && ioSrc.includes('installRemoteCharacterPackage'),
    'calibrator/io.js loadFromRemoteUrl 必须复用远程包抓取与安装链路');
  assert.ok(ioSrc.includes('spec.rawFileMap = pkg.rawFileMap'),
    'calibrator/io.js loadFromRemoteUrl 必须填充 rawFileMap 以支持手动保存');

  const lookSrc = fs.readFileSync(path.join(root, 'src/js/panel/page_look.js'), 'utf8');
  const dZipIdx = lookSrc.indexOf('id="btn-imp-zip">导入 ZIP</button>');
  const dUrlIdx = lookSrc.indexOf('id="btn-imp-url">导入 URL</button>');
  assert.ok(dZipIdx > 0 && dUrlIdx > dZipIdx && dUrlIdx - dZipIdx < 120,
    '外观页桌面端「导入 ZIP」紧后面必须新增「导入 URL」按钮');
  assert.ok((lookSrc.includes('validateRemoteCharacterUrl') || lookSrc.includes('inspectRemoteCharacterUrl')) && lookSrc.includes('installRemoteCharacterPackage'),
    '外观页「导入 URL」必须复用统一 URL 导入校验与安装链路');
});

test('Dev.46 回归：create_character 注册白名单路径与 #btnSyncFrames 同步锚点并刷新编辑器', () => {
  const libRs = fs.readFileSync(path.join(root, 'src-tauri/src/lib.rs'), 'utf8');
  const createStart = libRs.indexOf('async fn create_character(');
  const pickStart = libRs.indexOf('async fn pick_action_files(');
  assert.ok(createStart > 0 && pickStart > createStart, '应能定位 create_character 函数边界');
  const createBody = libRs.slice(createStart, pickStart);
  assert.ok(
    createBody.includes('characters::allow_picked_action_path(&pb);'),
    'create_character 必须调用 characters::allow_picked_action_path(&pb) 注册通过文件选择器选中的图片'
  );

  const mainJs = fs.readFileSync(path.join(root, 'src/js/calibrator/main.js'), 'utf8');
  const syncStart = mainJs.indexOf("$('btnSyncFrames').onclick = ");
  assert.ok(syncStart > 0, '应能定位 #btnSyncFrames 处理函数');
  const syncEnd = mainJs.indexOf('export function allocUniqueActionFrameRel', syncStart);
  const syncBody = mainJs.slice(syncStart, syncEnd > syncStart ? syncEnd : syncStart + 8000);
  assert.ok(
    syncBody.includes('const syncAx = Number.isFinite(Number(f.ax)) ? Math.round(Number(f.ax)) : null;')
      && syncBody.includes('const syncAy = Number.isFinite(Number(f.ay)) ? Math.round(Number(f.ay)) : null;')
      && syncBody.includes('if (synced.ax !== null) slot.ax = synced.ax;')
      && syncBody.includes('if (synced.ay !== null) slot.ay = synced.ay;'),
    '#btnSyncFrames 必须校验并同步有限数值锚点 ax/ay（避免写入 undefined/NaN）'
  );
  assert.ok(
    syncBody.includes('refreshListRow(CS.curActId);')
      && syncBody.includes('await syncInputs();')
      && syncBody.includes('await drawEditor();')
      && syncBody.includes('drawPreviews();'),
    '#btnSyncFrames 确认同步后必须刷新列表行、输入框、编辑器画布与预览'
  );
});

test('Dev.47: #btnSyncFrames 跨坐标系换算(refSize <-> 768 代理图)与 sourceFrameIdx 对齐', async () => {
  const fl = await import('../src/js/shared/frame_layout.js');
  assert.equal(typeof fl.computeSyncedFrameParams, 'function');
  assert.equal(typeof fl.resolveFrameCoordIdx, 'function');

  // 同坐标系直接拷贝
  const same = fl.computeSyncedFrameParams({ ax: 268, ay: 345, s: 1.12 }, { w: 426, h: 517 }, { w: 426, h: 517 });
  assert.deepEqual(same, { ax: 268, ay: 345, s: 1.12, converted: false });

  // 跨坐标系：refSize:[426,517] -> 768x768 代理图
  const toProxy = fl.computeSyncedFrameParams({ ax: 268, ay: 345, s: 1.12 }, { w: 426, h: 517 }, { w: 768, h: 768 });
  assert.equal(toProxy.converted, true);
  assert.equal(toProxy.ax, Math.round((268 / 426) * 768));
  assert.equal(toProxy.ay, Math.round((345 / 517) * 768));
  assert.equal(toProxy.s, Math.round((1.12 * (517 / 768)) * 10000) / 10000);

  // 反向：768x768 -> refSize:[426,517]
  const fromProxy = fl.computeSyncedFrameParams({ ax: toProxy.ax, ay: toProxy.ay, s: toProxy.s }, { w: 768, h: 768 }, { w: 426, h: 517 });
  assert.equal(fromProxy.converted, true);
  assert.ok(Math.abs(fromProxy.ax - 268) <= 1 && Math.abs(fromProxy.ay - 345) <= 1);
  assert.ok(Math.abs(fromProxy.s - 1.12) <= 0.002);

  // sourceFrameIdx 对齐：单文件多帧 WebP/GIF 始终映射回 0，混合动作映射回所属配置帧
  const singleAnim = [{ sourceFrameIdx: 0 }, { sourceFrameIdx: 0 }, { sourceFrameIdx: 0 }];
  assert.equal(fl.resolveFrameCoordIdx(singleAnim, 2, 1), 0);
  const mixed = [{ sourceFrameIdx: 0 }, { sourceFrameIdx: 0 }, { sourceFrameIdx: 1 }];
  assert.equal(fl.resolveFrameCoordIdx(mixed, 1, 2), 0);
  assert.equal(fl.resolveFrameCoordIdx(mixed, 2, 2), 1);

  // 静态护栏
  const mainJs = fs.readFileSync(path.join(root, 'src/js/calibrator/main.js'), 'utf8');
  const actionsJs = fs.readFileSync(path.join(root, 'src/js/calibrator/actions_ui.js'), 'utf8');
  const rendererJs = fs.readFileSync(path.join(root, 'src/js/calibrator/renderer.js'), 'utf8');
  assert.ok(mainJs.includes('computeSyncedFrameParams') && mainJs.includes('sizeByFrameIdx'));
  assert.ok(actionsJs.includes('resolveFrameCoordIdx') && actionsJs.includes('syncBtn.disabled = singleFileAnim'));
  assert.ok(rendererJs.includes('resolveFrameCoordIdx(media, CS.curFrameIdx, act.frames.length)'));
});

test('锚点单帧编辑不扩散、点击同步一次性全帧一致 + 状态栏固定单行', async () => {
  const fl = await import('../src/js/shared/frame_layout.js');
  assert.equal(typeof fl.computeSyncedAnchorParams, 'function');
  // 点击同步：同尺寸序列帧第一帧锚点原样同步到全部帧
  const same = fl.computeSyncedAnchorParams(384, 700, { w: 768, h: 768 },
    [{ w: 768, h: 768 }, { w: 768, h: 768 }, { w: 768, h: 768 }]);
  assert.deepEqual(same.map(t => [t.ax, t.ay]), [[384, 700], [384, 700], [384, 700]]);
  // 混合坐标系按比例换算，缺失尺寸回落源尺寸；null 锚点不写成 0
  const mixed = fl.computeSyncedAnchorParams(384, 700, { w: 768, h: 768 },
    [{ w: 768, h: 768 }, { w: 426, h: 517 }, null]);
  assert.deepEqual([mixed[1].ax, mixed[1].ay],
    [Math.round((384 / 768) * 426), Math.round((700 / 768) * 517)]);
  assert.equal(mixed[1].converted, true);
  assert.deepEqual([mixed[2].ax, mixed[2].ay], [384, 700]);
  assert.deepEqual(fl.computeSyncedAnchorParams(null, null, null, [null]),
    [{ ax: null, ay: null, converted: false }]);
  // 同步后改单帧不影响其他帧（同步结果为独立对象，无共享引用）
  const frames = same.map(t => ({ ax: t.ax, ay: t.ay }));
  frames[1].ax = 100; frames[1].ay = 200;
  assert.deepEqual([frames[0].ax, frames[0].ay], [384, 700]);
  assert.deepEqual([frames[2].ax, frames[2].ay], [384, 700]);

  // 单帧编辑入口只写当前帧：不得再有自动全帧同步
  const mainJs = fs.readFileSync(path.join(root, 'src/js/calibrator/main.js'), 'utf8');
  const ioJs = fs.readFileSync(path.join(root, 'src/js/calibrator/io.js'), 'utf8');
  const actionsJs = fs.readFileSync(path.join(root, 'src/js/calibrator/actions_ui.js'), 'utf8');
  const stateJs = fs.readFileSync(path.join(root, 'src/js/calibrator/state.js'), 'utf8');
  for (const [name, js] of [['main', mainJs], ['io', ioJs], ['actions_ui', actionsJs], ['state', stateJs]]) {
    assert.ok(!js.includes('setWritableAnchorAllFrames'), name + ' 不得自动同步全部帧');
  }
  assert.ok(/const f = ensureWritableFrameParams\(act, coordIdx\);\r?\n\s*f\.ax = Math\.round\(px\);/.test(mainJs),
    '画布拖拽只写当前帧');
  assert.ok(mainJs.includes("ensureWritableFrameParams(act, act.frames.length <= 1 ? 0 : CS.curFrameIdx).ax = v"),
    'ax 输入框只写当前帧');
  assert.ok(mainJs.includes("ensureWritableFrameParams(act, act.frames.length <= 1 ? 0 : CS.curFrameIdx).ay = v"),
    'ay 输入框只写当前帧');
  assert.ok(/f\.ax = \(f\.ax \|\| 0\) \+ dx;\r?\n\s*f\.ay = \(f\.ay \|\| 0\) \+ dy;/.test(ioJs),
    '方向键微调只写当前帧');
  assert.ok(actionsJs.includes('if (Number.isFinite(axVal)) slot.ax = Math.round(axVal);'),
    '动作属性 apAx 只写当前帧');
  // 点击同步：确认弹窗后一次性同步锚点（复用换算）与 s，说明写清可单帧修改
  assert.ok(mainJs.includes('computeSyncedAnchorParams(syncAx, syncAy, srcSize, dstSizes)'),
    '同步按钮必须一次性同步全部帧锚点');
  assert.ok(mainJs.includes('openConfirmDialog') && mainJs.includes('同步后各帧仍可单独修改，不会自动跟随'),
    '保留确认弹窗并说明同步后可单帧修改');
  assert.ok(actionsJs.includes('一次性同步到本动作所有帧') && actionsJs.includes('同步后仍可单帧修改'),
    '同步按钮说明必须写清一次性同步、之后可单帧修改');
  // 多图序列帧（act.frames 多帧）同步按钮可点；仅单文件动图（cfgCount<=1）禁用
  assert.ok(actionsJs.includes('const singleFileAnim = cfgCount <= 1;')
    && actionsJs.includes('syncBtn.disabled = singleFileAnim;'),
    '多图序列帧同步按钮必须可点，仅单文件动图禁用');
  // 单文件动图展开为多帧后必须解除同步按钮禁用
  const mediaJs = fs.readFileSync(path.join(root, 'src/js/calibrator/media.js'), 'utf8');
  assert.ok(/act\.frames = newFrames;[\s\S]*?syncBtn\.disabled = false;/.test(mediaJs),
    '动图展开为多帧后必须启用同步按钮');

  // 状态栏固定高度单行省略：换行不得挤压画布（正则容忍 CRLF）
  const html = fs.readFileSync(path.join(root, 'src/calibrator.html'), 'utf8');
  assert.ok(html.includes('锚点 ax/ay 一次性同步到本动作所有帧（不动显示尺寸）；同步后仍可单帧修改'));
  // 浅色主题关键文字色对比度 >= 4.5:1（次要/强调文字对白底与浅灰底）
  const lightVars = html.match(/:root\[data-theme="light"\] \{([^}]*)\}/)[1];
  const lv = n => lightVars.match(new RegExp('--' + n + ':\\s*(#[0-9a-f]{6})'))[1];
  const lum = h => { const c = [1,3,5].map(i => parseInt(h.slice(i,i+2),16)/255).map(x => x<=0.03928 ? x/12.92 : ((x+0.055)/1.055)**2.4); return 0.2126*c[0]+0.7152*c[1]+0.0722*c[2]; };
  const cr = (a,b) => { const [x,y] = [lum(a),lum(b)].sort((p,q)=>q-p); return (x+0.05)/(y+0.05); };
  for (const n of ['text','muted','accent','warn']) for (const bg of ['#ffffff','#f1f5f9'])
    assert.ok(cr(lv(n), bg) >= 4.5, '浅色 --' + n + ' 对 ' + bg + ' 对比度应 >=4.5，实际 ' + cr(lv(n),bg).toFixed(2));
  assert.ok(html.includes(':root[data-theme="light"] .modal-body { color: var(--text); }'), '浅色弹窗正文不得用深色主题浅字');
  const bar = html.match(/\.statusbar \{[^}]*\}/);
  assert.ok(bar, '应能定位 .statusbar 样式');
  assert.ok(/height:\s*28px/.test(bar[0]) && /flex:\s*0 0 28px/.test(bar[0]),
    '状态栏必须固定高度且不参与弹性伸缩');
  assert.ok(/flex-wrap:\s*nowrap/.test(bar[0]) && !/flex-wrap:\s*wrap;/.test(bar[0]),
    '状态栏禁止换行');
  assert.ok(/\.statusbar > span \{[^}]*text-overflow:\s*ellipsis/.test(html),
    '状态栏文字必须单行省略');
  assert.ok(/\.canvas-wrap \{\r?\n\s*flex: 1;/.test(html),
    '画布区保持 flex:1 占满剩余空间');
});

test('Dev.58 回归：安卓端仅保留 ZIP 导入、URL 安全提示与异构 DPI 面板显示器匹配', async () => {
  const lookSrc = fs.readFileSync(path.join(root, 'src/js/panel/page_look.js'), 'utf8');
  const androidStart = lookSrc.indexOf('bridge.isAndroid() ? `');
  const androidEnd = lookSrc.indexOf("` : '')}", androidStart);
  assert.ok(androidStart > 0 && androidEnd > androidStart, '应能定位外观页安卓分支');
  const androidBlock = lookSrc.slice(androidStart, androidEnd);
  assert.ok(androidBlock.includes('id="btn-imp-zip"'), '安卓端必须保留导入 ZIP 按钮');
  assert.ok(androidBlock.includes('id="btn-imp-url"'), '安卓端应渲染导入 URL 按钮（interact.4）');
  assert.ok(!androidBlock.includes('id="btn-imp-dir"'), '安卓端不得渲染导入文件夹按钮');
  assert.ok(lookSrc.includes('id="btn-imp-dir"') && lookSrc.includes('id="btn-imp-zip"') && lookSrc.includes('id="btn-imp-url"'),
    '桌面端仍须保留文件夹/ZIP/URL 三种导入');
  assert.ok(!lookSrc.includes('安卓端仅支持导入 ZIP'),
    '外观页 URL 导入不应再拦截安卓端（interact.4）');

  const ioSrc = fs.readFileSync(path.join(root, 'src/js/calibrator/io.js'), 'utf8');
  const urlFnStart = ioSrc.indexOf('export async function loadFromRemoteUrl(');
  const urlFnHead = ioSrc.slice(urlFnStart, urlFnStart + 260);
  assert.ok(urlFnHead.includes('bridge.isAndroid && bridge.isAndroid()'),
    'loadFromRemoteUrl 必须在发起网络请求前提前拦截安卓端');
  assert.ok(ioSrc.includes("if ($('btnPickDir')) $('btnPickDir').hidden = true;"),
    '安卓端角色助手应隐藏文件夹与在线 URL 导入入口');

  const ri = await import('../src/js/shared/remote_import.js');
  const safe = ri.inspectRemoteCharacterUrl('https://example.com/a/character.json');
  assert.equal(safe.isInsecure, false);
  assert.equal(safe.isLocalOrPrivate, false);
  assert.equal(safe.warnings.length, 0);

  const localHttp = ri.inspectRemoteCharacterUrl('http://127.0.0.1:8080/pack.zip');
  assert.equal(localHttp.isInsecure, true);
  assert.equal(localHttp.isLocalOrPrivate, true);
  assert.ok(localHttp.warnings.length === 2, 'http 本地回环应同时标记不安全与本地地址');

  const privHttp = ri.inspectRemoteCharacterUrl('http://192.168.1.10/character.json');
  assert.equal(privHttp.isLocalOrPrivate, true);
  const localhostHttp = ri.inspectRemoteCharacterUrl('http://localhost:3000/character.json');
  assert.equal(localhostHttp.isLocalOrPrivate, true);
  const ipv6Local = ri.inspectRemoteCharacterUrl('http://[::1]:8080/a.zip');
  assert.equal(ipv6Local.isLocalOrPrivate, true);
  assert.equal(ri.inspectRemoteCharacterUrl('https://fd.example.com/a.zip').isLocalOrPrivate, false,
    '以 fc/fd 开头的公网域名不得误判为内网');
  assert.equal(ri.inspectRemoteCharacterUrl('http://[fd00::1]/a.zip').isLocalOrPrivate, true);
  assert.equal(ri.inspectRemoteCharacterUrl('http://100.64.1.1/a.zip').isLocalOrPrivate, true);

  const libRs = fs.readFileSync(path.join(root, 'src-tauri/src/lib.rs'), 'utf8');
  const opens = (libRs.match(/\{/g) || []).length;
  const closes = (libRs.match(/\}/g) || []).length;
  assert.equal(opens - closes, 0, 'src-tauri/src/lib.rs 大括号必须配平');
  assert.equal((libRs.match(/\.unwrap\(\)/g) || []).length, 0, 'src-tauri/src/lib.rs 不应引入 .unwrap()');
  assert.ok(libRs.includes('let origin_mon = all_mons') && libRs.includes('sx >= m.x && sx < m.x + m.w'),
    'open_panel 必须先按物理左上角匹配所在显示器再计算中心点');
});
