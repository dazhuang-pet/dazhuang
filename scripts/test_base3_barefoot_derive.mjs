// 回归测试：
// 1) 三基础动作直接读取当前内置角色「白内 · 光脚」版动作数据派生
//    （含微动等全部参数），不再另行内置一份硬编码；
// 2) 内置皮肤改名：短裤·黑/白袜、白袜·黑/白内、白内·光脚，
//    id 不变、全仓无旧名残留、旧覆盖清单显示名自动迁移。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');

globalThis.window = globalThis;
globalThis.document = {
  getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
  addEventListener: () => {}, createElement: () => ({}),
  body: {}, documentElement: {}, activeElement: null, hidden: false,
};
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
if (typeof globalThis.navigator === 'undefined') {
  Object.defineProperty(globalThis, 'navigator', {
    value: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', platform: 'Win32' },
    configurable: true,
  });
}
window.addEventListener = () => {};
globalThis.location = { search: '', pathname: '/panel.html', href: 'http://localhost/panel.html' };

const { BUILTIN_DAZHUANG, deriveBuiltinBarefootBaseActions, normalizeManifest } =
  await import(pathToFileURL(path.join(root, 'src/js/character.js')));

// ---- 1. 派生三动作参数等于内置光脚版对应动作（含微动）----
const derived = deriveBuiltinBarefootBaseActions();
assert.equal(derived.length, 3, '应派生三个基础动作');
assert.deepEqual(derived.map(d => d.slot), ['drag', 'throwFly', 'throwLand']);
for (const d of derived) {
  const src = BUILTIN_DAZHUANG.actionMap.get(BUILTIN_DAZHUANG.bindings[d.slot]);
  const ov = src.skinOverrides.summer_barefoot;
  const act = d.action;
  assert.equal(act.id, src.id);
  assert.equal(act.label, src.label, `${src.id} 标签应跟随内置`);
  assert.equal(act.category, src.category);
  assert.equal(act.playback, src.playback);
  assert.equal(act.frameDur, src.frameDur);
  assert.deepEqual(act.dwell, src.dwell, `${src.id} 停留应跟随内置`);
  assert.ok(!act.skinOverrides, '派生动作应扁平化、无 skinOverrides');
  // 帧参数 = 光脚覆盖优先、否则基础帧
  const f0 = act.frames[0];
  for (const k of ['ax', 'ay', 's']) {
    const expect = Number.isFinite(ov[k]) ? ov[k] : src.frames[0][k];
    assert.equal(f0[k], expect, `${src.id} 帧 ${k} 应等于内置光脚版有效值`);
  }
  if (ov.noLegacyRef) assert.equal(f0.noLegacyRef, true);
  if (ov.proxySize) assert.equal(f0.proxySize, ov.proxySize);
  // 微动 = 光脚覆盖的微动（完整对象，含 regions）
  assert.deepEqual(act.effects.microMotion, ov.microMotion,
    `${src.id} 微动应等于内置光脚版微动`);
  assert.equal(act.effects.legSwing, src.effects.legSwing);
  // 抓点/眨眼跟随光脚版
  assert.deepEqual(act.grabPoint, ov.grabPoint ?? src.grabPoint ?? null);
  assert.equal(act.blink.mode, ov.blink.mode);
  assert.ok(!act.blink.eyeFixed, '眨眼关闭时不应携带基础眼位表');
  assert.match(d.src, /^assets\/summer\/S_barefoot\//, '素材源应为内置光脚版目录');
}
// struggle 光脚版为 768 代理图：锚点/抓点必须是 768 坐标系现行值，而非旧硬编码
const struggle = derived[0].action;
assert.equal(struggle.frames[0].ax, 382);
assert.equal(struggle.frames[0].s, 0.7);
assert.deepEqual(struggle.grabPoint, { x: 381, y: 144 });
assert.equal(struggle.effects.microMotion.mode, 'dizzy', 'struggle 应带光脚版 dizzy 微动');

// ---- 2. 与 character.json（Rust 新建角色派生源）口径一致 ----
const manifest = JSON.parse(read('src/assets/character.json'));
for (const d of derived) {
  const src = manifest.actions.find(a => a.id === d.action.id);
  const ov = src.skinOverrides.summer_barefoot;
  assert.deepEqual(d.action.effects.microMotion, ov.microMotion,
    `${d.action.id} 微动应与 character.json 光脚覆盖一致`);
  assert.equal(d.action.frames[0].ax, Number.isFinite(ov.ax) ? ov.ax : src.frames[0].ax);
  assert.equal(d.action.frames[0].s, Number.isFinite(ov.s) ? ov.s : src.frames[0].s);
  assert.deepEqual(d.action.dwell, src.dwell);
}

// ---- 3. 角色助手与 Rust 不再硬编码三基础动作参数 ----
const actionsUi = read('src/js/calibrator/actions_ui.js');
assert.match(actionsUi, /deriveBuiltinBarefootBaseActions\(\)/,
  '角色助手 +基础3动作应调用派生函数');
assert.ok(!actionsUi.includes('base_struggle.webp') || actionsUi.includes('base_${act.id}'),
  '角色助手不应再硬编码基础动作文件名表');
assert.ok(!/ax:\s*193,\s*ay:\s*334/.test(actionsUi), '角色助手不应再硬编码旧锚点');
const rust = read('src-tauri/src/characters.rs');
assert.match(rust, /include_str!\("\.\.\/\.\.\/src\/assets\/character\.json"\)/,
  'Rust 新建角色应解析内置清单派生');
assert.match(rust, /derive_barefoot_base_action/);
assert.ok(!/193,\s*\n\s*334/.test(rust), 'Rust 不应再硬编码旧锚点');
assert.ok(!rust.includes('"拎起拖拽"'), 'Rust 不应再硬编码基础动作标签');

// ---- 4. 改名：新名齐全、id 不变、全仓无旧名残留 ----
const expectNames = {
  summer_black_socks: '短裤 · 黑袜',
  summer_white_socks: '短裤 · 白袜',
  summer_black_inner: '白袜 · 黑内',
  summer_white_inner: '白袜 · 白内',
  summer_barefoot: '白内 · 光脚',
};
for (const [id, name] of Object.entries(expectNames)) {
  const v = BUILTIN_DAZHUANG.variants.find(x => x.id === id);
  assert.ok(v, `变体 ${id} 应存在（id 不变）`);
  assert.equal(v.name, name, `${id} 显示名应为 ${name}`);
  const mv = manifest.variants.find(x => x.id === id);
  assert.equal(mv.name, name, `character.json 中 ${id} 显示名应为 ${name}`);
}
const oldNames = ['清凉 · 黑袜', '清凉 · 白袜', '清凉 · 黑内', '清凉 · 白内',
  '清凉 · 光脚', '清凉·光脚'];
const scanDirs = ['src', 'android/app/src/main/assets/pet', 'scripts', 'skins', 'src-tauri/src'];
const scanFiles = ['README.md', 'ARCHITECTURE.md'];
function walk(dir) {
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) walk(rel);
    else if (/\.(js|json|md|mjs|html|rs|kt|css)$/.test(e.name)) scanFiles.push(rel);
  }
}
for (const d of scanDirs) walk(d);
for (const rel of scanFiles) {
  if (rel.endsWith('test_base3_barefoot_derive.mjs')) continue;
  const text = read(rel);
  for (const old of oldNames) {
    assert.ok(!text.includes(old), `${rel} 仍残留旧名「${old}」`);
  }
}

// ---- 5. 旧覆盖清单显示名迁移（id 不变、配置不破坏）----
const legacy = normalizeManifest({
  id: 'dazhuang', name: '大壮',
  variants: [{ id: 'summer_barefoot', name: oldNames[4], dir: 'summer/S_barefoot' }],
  bindings: { default: 'glance' },
  actions: [{ id: 'glance', label: '待机', frames: [{ file: 'glance.webp', ax: 1, ay: 2, s: 1 }] }],
}, { id: 'dazhuang', isBuiltin: true });
assert.equal(legacy.variants[0].id, 'summer_barefoot');
assert.equal(legacy.variants[0].name, '白内 · 光脚', '旧覆盖清单旧名应迁移为新名');

console.log('test_base3_barefoot_derive: ok');
