// 回归测试：设置面板 P1 无障碍修复（Impeccable 审查 F1–F4，2026-12-24）
// F1 焦点可见+ARIA / F2 触摸热区≥44px / F3 对比度≥4.5:1 / F4 功能字≥12px
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const css = read('src/css/panel.css');
const store = read('src/js/panel/store.js');
const look = read('src/js/panel/page_look.js');
const setup = read('src/js/panel/page_setup.js');
const interact = read('src/js/panel/page_interact.js');
const modal = read('src/js/shared/modal.js');

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('ok -', name); };

// ---- F1 焦点与 ARIA ----
test('F1 全局 :focus-visible 描边存在', () => {
  assert.ok(css.includes('button:focus-visible'));
  assert.ok(css.includes('[tabindex]:focus-visible'));
  assert.ok(/outline: 2px solid rgb\(var\(--brand-2\)\)/.test(css));
});

test('F1 开关 role=switch + aria-checked 生成与同步', () => {
  assert.ok(store.includes('role="switch"'));
  assert.ok(store.includes('aria-checked="${on ? \'true\' : \'false\'}"'));
  assert.ok(store.includes("el.setAttribute('aria-checked'"), 'bindSwitches 应同步 aria-checked');
  assert.ok(interact.includes("el.setAttribute('aria-checked'"), '互动页开关应同步 aria-checked');
  assert.ok(store.includes("el.setAttribute('aria-label', label.textContent.trim())"), '开关应从行标签取 aria-label');
});

test('F1 导航 aria-current 与 navigation 角色', () => {
  assert.ok(store.includes('role="navigation"'));
  assert.ok(store.includes('aria-current="page"'));
});

test('F1 弹窗 role=dialog + aria-modal + aria-labelledby', () => {
  assert.ok(modal.includes("dlg.setAttribute('role', 'dialog')"));
  assert.ok(modal.includes("dlg.setAttribute('aria-modal', 'true')"));
  assert.ok(modal.includes('aria-labelledby'));
});

test('F1 图标按钮全部有 aria-label', () => {
  for (const f of ['store.js', 'page_remind.js', 'page_ring.js']) {
    const src = read('src/js/panel/' + f);
    for (const m of src.matchAll(/<button class="icon-btn"[^>]*>/g)) {
      assert.ok(m[0].includes('aria-label='), `${f} 图标按钮缺 aria-label: ${m[0]}`);
    }
  }
});

test('F1 角色/皮肤卡片键盘可达（tabindex+role+Enter/Space）', () => {
  assert.ok(look.includes('tabindex="0" role="button"'));
  assert.ok(look.includes('aria-pressed='));
  assert.ok(look.includes("e.key === 'Enter' || e.key === ' '"));
});

test('F1 seg 按钮 aria-pressed 同步（多只 seg 已移互动页）', () => {
  assert.ok(interact.includes('aria-pressed="${(p.instances | 0) + 1 === n}"'));
  assert.ok(interact.includes("b.setAttribute('aria-pressed'"));
});

// ---- F2 触摸热区 ----
test('F2 粗指针媒体查询下热区 ≥44px', () => {
  const coarse = css.slice(css.indexOf('@media (pointer: coarse)'));
  assert.ok(coarse.length > 0, '应有 pointer:coarse 媒体查询');
  for (const sel of ['.nav button', '.hbtn', '.icon-btn', '.btn', '.btn.sm', '.seg button', '.input, .select', '.binding-opt', '.list-item .grip']) {
    assert.ok(coarse.includes(sel), `粗指针区缺 ${sel}`);
  }
  assert.ok(coarse.includes('min-height: 44px'));
  assert.ok(coarse.includes('width: 44px; height: 44px'), 'icon-btn 应 44×44');
  assert.ok(coarse.includes('.switch::before') && coarse.includes('inset: -11px -3px'),
    '开关热区应伪元素外扩到 44 高（22+11+11）');
});

// ---- F3 对比度（实算 WCAG） ----
const lum = ([r, g, b]) => {
  const f = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const cr = (a, b) => {
  const [l1, l2] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
};
const comp = (fg, a, bg = [255, 255, 255]) => fg.map((v, i) => Math.round(v * a + bg[i] * (1 - a)));
const varRgb = name => {
  const m = css.match(new RegExp(`--${name}:\\s*(\\d+),\\s*(\\d+),\\s*(\\d+)`));
  assert.ok(m, `缺变量 --${name}`);
  return [+m[1], +m[2], +m[3]];
};

test('F3 主按钮白字对比度 ≥4.5:1（brand-2 底 / brand-3 hover）', () => {
  assert.ok(css.includes('.btn.primary {\n  background: rgb(var(--brand-2));'));
  assert.ok(cr([255, 255, 255], varRgb('brand-2')) >= 4.5,
    `白字/brand-2 = ${cr([255, 255, 255], varRgb('brand-2')).toFixed(2)}`);
  assert.ok(cr([255, 255, 255], varRgb('brand-3')) >= 4.5);
});

test('F3 导航 active / 按钮 / chip 文字对比度 ≥4.5:1', () => {
  const brand = varRgb('brand');
  const brand3 = varRgb('brand-3');
  assert.ok(cr(brand3, comp(brand, 0.14)) >= 4.5, '导航 active');
  assert.ok(cr(brand3, comp(brand, 0.20)) >= 4.5, 'btn hover 底');
  assert.ok(cr(brand3, comp(brand, 0.12)) >= 4.5, 'chip 底');
});

test('F3 danger 文字对比度 ≥4.5:1 且品牌 rgba 硬编码已收敛', () => {
  assert.ok(css.includes('.btn.danger { background: rgba(235, 76, 76, 0.12); color: #b02a2a; }'));
  assert.ok(cr([0xb0, 0x2a, 0x2a], comp([235, 76, 76], 0.12)) >= 4.5);
  assert.ok(!css.includes('rgba(58, 132, 255'), '不应再有品牌蓝 rgba 硬编码');
});

// ---- F4 字号 ----
test('F4 面板功能字无 <12px', () => {
  const small = [...css.matchAll(/font-size:\s*([\d.]+)px/g)].filter(m => +m[1] < 12);
  assert.deepEqual(small.map(m => m[0]), [], 'panel.css 不应有 <12px 字号');
  for (const f of fs.readdirSync(path.join(root, 'src/js/panel'))) {
    const src = read('src/js/panel/' + f);
    const bad = [...src.matchAll(/font-size:\s*([\d.]+)px/g)].filter(m => +m[1] < 12);
    assert.deepEqual(bad.map(m => m[0]), [], `${f} 不应有 <12px 内联字号`);
  }
});

console.log(`\npanel a11y: ${passed} passed`);
