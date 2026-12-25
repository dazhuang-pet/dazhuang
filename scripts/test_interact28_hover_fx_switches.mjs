// interact.28：桌面滑过头爱心恢复 + 互动页特效开关合并
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hoverStrokePet, interactAllowed, normalizeInteractConfig, trackStats } from '../src/js/shared/interact_logic.js';
import { fxRegionActive, fxModeSwitchOn } from '../src/js/shared/micro_fx.js';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };

// 单次滑过头（无反转）触发摸头
const slide = trackStats([[0,0],[20,2],[45,4],[70,6],[95,8]]);
ok(slide.reversals === 0, '滑过无反转');
ok(hoverStrokePet(slide), '滑过头触发爱心');
ok(!hoverStrokePet(trackStats([[0,0],[10,1],[20,2]])), '短滑不触发');
ok(!hoverStrokePet({ pathLen: 200, maxDist: 300 }), '超距不触发');
// 面板打开悬停摸头不抑制；硬状态仍抑制
const base = { isMain: true, ready: true };
ok(interactAllowed(null, 'pet', { ...base, panelOpen: true, hover: true }), '面板开滑过头冒爱心');
ok(!interactAllowed(null, 'pet', { ...base, panelOpen: true, hover: true, remind: true }), '提醒仍抑制');
ok(!interactAllowed({ pet: 0 }, 'pet', { ...base, hover: true }), '摸头开关关不触发');

// 新开关默认开、关后保留、老配置兼容
const d = normalizeInteractConfig(null);
ok(d.fxEmotion === 1 && d.fxAmbient === 1 && d.fxFeedback === 1 && d.particles === 1, '特效开关默认开');
const off = normalizeInteractConfig({ fxEmotion: 0 });
ok(off.fxEmotion === 0 && off.fxAmbient === 1, '关情绪不影响氛围');

// 全局开关管选区，trigger 仍管时机；旧特效不分组
ok(fxRegionActive({ mode: 'hearts', trigger: 'pet' }, { pet: true }, { particles: 1 }), '爱心开+摸头显示');
ok(!fxRegionActive({ mode: 'hearts', trigger: 'pet' }, { pet: true }, { particles: 0 }), '爱心开关关不播');
ok(!fxRegionActive({ mode: 'blush', trigger: 'pet' }, { pet: true }, { fxEmotion: 0 }), '脸红随情绪开关');
ok(!fxRegionActive({ mode: 'vein', trigger: 'warn' }, { warn: true }, { fxEmotion: 0 }), '青筋随情绪开关');
ok(!fxRegionActive({ mode: 'snow', trigger: 'always' }, {}, { fxAmbient: 0 }), '雪花随氛围开关');
ok(!fxRegionActive({ mode: 'ripple', trigger: 'click' }, { click: true }, { fxFeedback: 0 }), '波纹随反馈开关');
ok(fxRegionActive({ mode: 'snow', trigger: 'always' }, {}, { fxEmotion: 0 }), '关情绪不误杀雪花');
ok(fxRegionActive({ mode: 'zzz' }, { zzz: true }, { fxAmbient: 0 }), '旧 Zzz 不分组');
ok(fxModeSwitchOn('hearts', null) && fxModeSwitchOn('snow', {}), '无开关表按开兼容');

// 接线：hover 用滑过判定、主循环同步开关、面板三行
const interact = fs.readFileSync(path.join(root, 'src/js/pet/interact.js'), 'utf8');
ok(interact.includes('hoverStrokePet(stats)'), 'hover 滑过判定接线');
ok(interact.includes("particles('heart'"), '粒子爱心不依赖选区');
const main = fs.readFileSync(path.join(root, 'src/js/pet/main.js'), 'utf8');
ok(main.includes('engine.fxSwitches'), '主循环同步特效开关');
const panel = fs.readFileSync(path.join(root, 'src/js/panel/page_interact.js'), 'utf8');
for (const k of ['fxEmotion', 'fxAmbient', 'fxFeedback']) ok(panel.includes(k), '面板开关 ' + k);
const remind = fs.readFileSync(path.join(root, 'src/js/panel/page_remind.js'), 'utf8');
ok(remind.indexOf('提醒列表') < remind.indexOf('常驻标牌'), '常驻标牌在提醒页最底部');
console.log(`test_interact28_hover_fx_switches: ${n} assertions passed`);
