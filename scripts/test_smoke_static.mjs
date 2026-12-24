// 静态冒烟回归（全项目排查 2026-12-24）：死入口 / 跨端命令表 / 远程导入上限。
// 只读源码断言 + remote_import 行为测试，不启动浏览器、不碰原生层。
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = p => readFileSync(join(root, p), 'utf8');
function walk(dir, ext) {
  const out = [];
  for (const name of readdirSync(join(root, dir))) {
    const rel = join(dir, name);
    if (statSync(join(root, rel)).isDirectory()) out.push(...walk(rel, ext));
    else if (rel.endsWith(ext)) out.push(rel);
  }
  return out;
}
let n = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); n++; };

// 1. 动作节奏弹窗必须有触发元素（此前只有 handler，弹窗不可达）
const actions = read('src/js/panel/page_actions.js');
ok(actions.includes('data-timing-act="${esc(k)}"'), '动作列表应有节奏按钮');
ok(actions.includes("querySelectorAll('[data-timing-act]')"), '节奏按钮应有 handler');

// 2. 恢复原装默认：桌面/安卓外观页都应有按钮（文案指向外观页，handler 共用）
const look = read('src/js/panel/page_look.js');
ok((look.match(/id="btn-reset-builtin"/g) || []).length >= 2,
  '外观页桌面与安卓分支都应有恢复原装默认按钮');
ok(look.includes("querySelector('#btn-reset-builtin')"), '恢复原装按钮应有 handler');

// 3. 面板/fx 启动失败不得变成未处理 rejection + 空白
ok(read('src/js/panel/index.js').includes('设置面板加载失败'),
  'panel initPanel 失败应有可见提示');
ok(read('src/js/fx.js').includes('boot().catch'), 'fx boot 应有 catch');

// 4. JS invoke 命令 ⊆ Rust generate_handler
const rust = walk('src-tauri/src', '.rs').map(read).join('\n');
const handlerBlock = rust.match(/generate_handler!\[([\s\S]*?)\]/)[1];
const handlerCmds = new Set(handlerBlock.split(',').map(s => s.trim()).filter(Boolean));
const jsFiles = walk('src/js', '.js');
for (const f of jsFiles) {
  for (const m of read(f).matchAll(/invoke\(\s*'([a-z_0-9]+)'/g)) {
    ok(handlerCmds.has(m[1]), `${f} invoke('${m[1]}') 应在 Rust 命令表中`);
  }
}

// 5. JS PetBridge 调用 ⊆ Kotlin @JavascriptInterface 方法
const kt = read('android/app/src/main/java/com/dazhuang/pet/PetBridge.kt');
const ktMethods = new Set([...kt.matchAll(/@JavascriptInterface\s*\n\s*fun\s+(\w+)/g)].map(m => m[1]));
for (const f of jsFiles) {
  for (const m of read(f).matchAll(/PetBridge\.(\w+)/g)) {
    ok(ktMethods.has(m[1]), `${f} PetBridge.${m[1]} 应有 Kotlin 实现`);
  }
}

// 6. id 选择器能对上 DOM（动态拼接/动态创建除外）+ 无内联 handler
const allSrc = [...jsFiles, ...readdirSync(join(root,'src')).filter(x=>x.endsWith('.html')).map(x=>join('src',x))]
  .map(read).join('\n');
const domIds = new Set([
  ...[...allSrc.matchAll(/id="([A-Za-z][\w-]*)"/g)].map(m => m[1]),
  ...[...allSrc.matchAll(/\.id\s*=\s*'([\w-]+)'/g)].map(m => m[1]),
  'panel-modal', // modal.js 默认 id 动态创建
]);
for (const f of jsFiles) {
  const t = read(f);
  ok(!/\son\w+="/.test(t), `${f} 不应有内联 handler`);
  for (const m of t.matchAll(/(?:querySelector(?:All)?\(\s*'#([\w-]+)'|getElementById\(\s*'([\w-]+)')/g)) {
    const id = m[1] || m[2];
    if (id.endsWith('-')) continue; // 'ia-lines-' + cat 动态拼接
    ok(domIds.has(id), `${f} 选择器 #${id} 应有对应 DOM id`);
  }
}

// 7. 远程导入：超时 signal + content-length 上限先拒（行为测试）
const { fetchRemoteCharacterPackage } = await import('../src/js/shared/remote_import.js');
let sawSignal = false;
await assert.rejects(
  fetchRemoteCharacterPackage('https://example.com/character.json', {
    fetchImpl: async (url, opts) => {
      sawSignal = !!(opts && opts.signal);
      return {
        ok: true, status: 200,
        headers: { get: h => (h === 'content-length' ? String(300 * 1024 * 1024) : null) },
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    },
  }),
  /过大/, '超上限的远程包应在下载前被拒');
n++;
ok(sawSignal, '远程抓取应带超时 signal');

console.log(`test_smoke_static: ${n} assertions passed`);
