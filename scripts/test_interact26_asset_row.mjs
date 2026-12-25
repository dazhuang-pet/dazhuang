// interact.26: 编辑动作弹窗闭眼帧/投掷物/投掷飞行时长三项一行三列（纯布局）
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

let n = 0;
const ok = (v, m) => { assert.ok(v, m); n++; };

const panel = readFileSync(new URL('../src/js/panel/page_actions.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/css/panel.css', import.meta.url), 'utf8');
const mPanel = readFileSync(new URL('../android/app/src/main/assets/pet/js/panel/page_actions.js', import.meta.url), 'utf8');
const mCss = readFileSync(new URL('../android/app/src/main/assets/pet/css/panel.css', import.meta.url), 'utf8');

// 三项同处一个 act-asset-row，顺序闭眼→投掷物→飞行时长，各为独立 form-field 列
const rowStart = panel.indexOf('form-grid act-asset-row');
ok(rowStart >= 0, '存在三列行容器');
const bindAt = panel.indexOf('<label>绑定到系统交互事件', rowStart);
const row = panel.slice(rowStart, panel.lastIndexOf('<div class="form-field">', bindAt));
const iClosed = row.indexOf('闭眼帧图片（可选）');
const iProj = row.indexOf('投掷物图片（绑定超时投掷时可选）');
const iFly = row.indexOf('投掷飞行时长（秒，越小越快）');
ok(iClosed >= 0 && iProj > iClosed && iFly > iProj, '三项顺序正确且同行容器内');
ok((row.match(/class="form-field"/g) || []).length === 3, '三列各一个 form-field');
ok(!row.includes('margin-top:6px'), '飞行时长不再叠在投掷物列下方');
// 控件 id 与文案不变（功能/保存逻辑未动）
for (const id of ['pick-closed', 'clear-closed', 'closed-info', 'pick-proj', 'clear-proj', 'proj-info', 'act-proj-flydur'])
  ok(row.includes(`id="${id}"`), `控件 ${id} 保留`);
ok(row.includes('step="0.05"') && row.includes('min="0"') && !/act-proj-flydur"[^>]*max=/.test(row), '飞行时长输入属性不变、无上限');

// CSS：三列、标签等高对齐、按钮/输入同高、文件名省略不撑宽、窄窗换行
ok(/\.form-grid\.act-asset-row \{ grid-template-columns: repeat\(3, minmax\(0, 1fr\)\); \}/.test(css), '三列等宽 minmax(0,1fr)');
ok(/\.act-asset-row label \{ min-height: 32px;/.test(css), '标签预留两行等高、控件对齐');
ok(/\.act-asset-row \.btn\.sm, \.act-asset-row \.input \{ height: 32px; \}/.test(css), '按钮与输入同高 32px');
ok(/\.act-asset-info \{[^}]*white-space: nowrap; overflow: hidden; text-overflow: ellipsis;/.test(css), '文件名列内省略不撑宽');
ok(/@media \(max-width: 520px\) \{[^}]*\.form-grid\.act-asset-row \{ grid-template-columns: minmax\(0, 1fr\); \}/.test(css), '≤520px 换行一列不溢出');
ok(/\.act-asset-row \.form-field \{ min-width: 0; \}/.test(css), '列可收缩不溢出');

// 安卓镜像逐字节一致
ok(panel === mPanel, 'page_actions.js 镜像一致');
ok(css === mCss, 'panel.css 镜像一致');

console.log(`test_interact26_asset_row: ${n} assertions passed`);
