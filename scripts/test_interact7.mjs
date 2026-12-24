// interact.7：拖拽绕过路径回归 + 气泡一体轮廓 + URL 导入 zip 判定
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { clampPetPosition } from '../src/js/shared/bounds.js';
import { isZipPayload, inspectRemoteCharacterUrl } from '../src/js/shared/remote_import.js';

let n = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); n++; };

// 模拟真实拖拽事件序列：光标一路拖到任务栏下方深处，每帧落点经
// 磁吸(可能贴底边+2)→钳制→中央 moveWindow 钳制，锚点永不越工作区底边
const mon = { x: 0, y: 0, w: 1920, h: 1080, work_x: 0, work_y: 0, work_w: 1920, work_h: 1040, scale: 1.25 };
const off = () => ({ anchorX: 150, anchorY: 300, headY: 90, bodyL: 40, bodyR: 260, needW: 60 });
let y = 500;
for (let cursorY = 700; cursorY <= 1400; cursorY += 25) {
  const rawY = cursorY - 120; // 抓取点偏移
  // 磁吸命中窗口顶 r.y=workBottom+2 的最坏情况
  const snappedY = Math.min(rawY, 1042 - 300);
  const [nx, ny] = clampPetPosition(800, snappedY, [mon], off);
  ok(ny + 300 <= 1040, `drag frame cursorY=${cursorY} anchor below work bottom`);
  y = ny;
}
ok(y + 300 === 1040, 'drag to bottom seats anchor exactly on work bottom');
// 松手后不再有底边偷看把人挪下去（源码断言）
const physics = readFileSync(new URL('../src/js/pet/physics.js', import.meta.url), 'utf8');
ok(physics.includes("if (e.side === 'bottom')"), 'maybeSnapEdge excludes bottom peek');
ok(physics.includes("side === 'bottom') return"), 'enterPeek refuses bottom');
ok(!physics.includes('if (!snappedDrag)'), 'snap hit no longer bypasses clamp');
const seat = readFileSync(new URL('../src/js/pet/seat.js', import.meta.url), 'utf8');
ok(seat.includes('中央硬钳制') && seat.includes('clampToVisibleMonitors(x, y, lay)'),
  'moveWindow central clamp present');
// 气泡单路径：尾巴并入底边、只一次 fill/stroke、无独立三角描边
const fx = readFileSync(new URL('../src/js/engine/effects.js', import.meta.url), 'utf8');
const say = fx.slice(fx.indexOf('_drawSayBubble'), fx.indexOf('_drawParticles'));
ok(say.includes('单路径一体轮廓'), 'bubble unified outline');
ok((say.match(/ctx\.stroke\(\)/g) || []).length === 1, 'bubble strokes once');
ok(!say.includes('y + h - 1'), 'no separate tail top edge seam');
// URL 导入：柯基软库 import.zip（无 .zip 后缀靠 content-type/magic）、character.json、http 警告
ok(isZipPayload('https://kejiruanku.cc.cd/api/posts/12/import.zip', 'application/zip', new Uint8Array([0x50, 0x4b, 3, 4])), 'kejiruanku import.zip is zip');
ok(isZipPayload('https://x.example/api/posts/12/import', 'application/octet-stream', new Uint8Array([0x50, 0x4b, 3, 4])), 'zip magic detected without suffix');
ok(!isZipPayload('https://x.example/character.json', 'application/json', new Uint8Array([0x7b])), 'character.json not zip');
ok(inspectRemoteCharacterUrl('http://192.168.1.5/pack.zip').warnings.length === 2, 'http+intranet warnings');
ok(inspectRemoteCharacterUrl('https://kejiruanku.cc.cd/api/posts/12/import.zip').warnings.length === 0, 'https public no warning');
console.log(`interact7 ${n} assertions passed`);
