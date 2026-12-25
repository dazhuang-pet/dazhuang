// 设置面板：头部互动（玩法说明 / 开关 / 阈值 / 台词自定义 / 动作映射 / 统计）
import { bridge } from '../bridge.js';
import { fmtDuration, loadConfig } from '../config.js';
import { PS, esc, toast, scheduleSave, saveNow, switchHtml, openModalDialog, save } from './store.js';
import {
  INTERACT_LINE_CATS, INTERACT_LINE_LABELS, INTERACT_ACTION_SLOTS,
  normalizeInteractConfig, normalizeLineList, effectiveInteractLines, mergeStatSnapshot,
} from '../shared/interact_logic.js';

const SLOT_LABELS = {
  poke: '戳头动作', pet: '摸头动作', press: '按压动作',
  angry: '连戳警告动作', cry: '哭泣动作',
};
const SWITCH_ROWS = [
  ['enabled', '互动总开关', '关闭后戳/按压/摸头全部停用，手势回到原来的拖拽、圆环与长按'],
  ['poke', '戳头 / 戳身体', '轻点头部或身体时给反馈'],
  ['press', '按压头部', '按住头部不动触发抗议'],
  ['pet', '摸头', '在头部往复抚摸冒爱心（桌面悬停划过也算）'],
  ['escalate', '连戳升级', '短时间连戳先警告、再哭；关闭后连戳只按单戳反馈'],
  ['bubble', '台词气泡', '关闭后只做动作和特效，不弹文字'],
  ['particles', '爱心 / 泪珠特效', '关闭后摸头不冒爱心、哭不掉泪珠（粒子与角色助手选区一起关）'],
  ['fxEmotion', '情绪特效', '脸红、青筋、怒气蒸汽、问号、惊叹号；每个选区何时触发在角色助手「特效」页设'],
  ['fxAmbient', '氛围特效', '雪花、落叶、樱花、星星闪烁、光晕、呼吸气泡'],
  ['fxFeedback', '反馈特效', '点击波纹、落地弹跳圈、拖拽残影'],
];

function cfg() {
  PS.cfg.pet.interact = normalizeInteractConfig(PS.cfg.pet.interact);
  return PS.cfg.pet.interact;
}

function lineSource(cat) {
  const c = cfg();
  if (Object.prototype.hasOwnProperty.call(c.lines, cat)) return '你已自定义';
  const charLines = PS.activeChar && PS.activeChar.interactLines;
  if (charLines && Object.prototype.hasOwnProperty.call(charLines, cat)) return '角色包自带';
  return '全局默认';
}

/**
 * 互动统计实时刷新：面板与桌宠是两个独立窗口，统计变化没有事件回传，
 * 原先只有打开面板时读一次。桌面：面板打开期间每 1s 发 stat-request，
 * 主宠回 pet-stat 当前值（落盘是 20s 一次，只回读配置会跳变）；安卓：
 * 每 2s 回读配置统计段。只更新数字不整页重绘；合并取大不回退，并写回
 * PS.cfg.stat 防面板保存覆盖。定时器/监听在 store.render 统一清理，
 * 面板关闭/切页不常驻。
 */
function startStatSync(scope) {
  if (PS.statSyncTimer) clearInterval(PS.statSyncTimer);
  if (PS.statSyncOff) { PS.statSyncOff(); PS.statSyncOff = null; }
  const applyStat = next => {
    if (!next || PS.page !== 'interact') return;
    const st = mergeStatSnapshot(PS.cfg.stat, next);
    PS.cfg.stat = st;
    const values = {
      secs: fmtDuration(st.secs || 0),
      keys: String(st.keys | 0), touch: String(st.touch | 0),
      poke: String(st.poke | 0), pet: String(st.pet | 0),
      press: String(st.press | 0), cry: String(st.cry | 0),
    };
    for (const [k, v] of Object.entries(values)) {
      const el = scope.querySelector(`[data-stat="${k}"]`);
      if (el && el.textContent !== v) el.textContent = v;
    }
  };
  if (bridge.isAndroid()) {
    PS.statSyncTimer = setInterval(async () => {
      if (PS.page !== 'interact' || document.hidden) return;
      try { applyStat(loadConfig(await bridge.loadConfig(), []).stat); } catch (e) { /* 下轮再试 */ }
    }, 2000);
    return;
  }
  PS.statSyncOff = bridge.on('pet-stat', applyStat);
  const ask = () => {
    if (PS.page !== 'interact' || document.hidden) return;
    bridge.emit('panel-cmd', { cmd: 'stat-request' }).catch(() => {});
  };
  ask();
  PS.statSyncTimer = setInterval(ask, 1000);
}

export function renderInteract() {
  return {
    html() {
      const c = cfg();
      const eff = effectiveInteractLines(c.lines, PS.activeChar && PS.activeChar.interactLines);
      const st = PS.cfg.stat || {};
      const mobile = bridge.isAndroid();
      const actions = (PS.activeChar && PS.activeChar.actions) || [];
      const p = PS.cfg.pet;
      const off = !c.enabled;
      const dep = off ? ' disabled aria-disabled="true"' : '';
      const depSec = 'section setting-group ia-dep' + (off ? ' ia-disabled' : '');
      return `
      <div class="section setting-group">
        <div class="section-title">互动统计</div>
        <div class="grid2">
          <div class="row"><div class="grow"><div class="label">今日陪伴</div></div><b data-stat="secs">${fmtDuration(st.secs || 0)}</b></div>
          <div class="row"><div class="grow"><div class="label">敲键次数</div></div><b data-stat="keys">${st.keys | 0}</b></div>
          <div class="row"><div class="grow"><div class="label">摸头次数</div></div><b data-stat="touch">${st.touch | 0}</b></div>
          <div class="row"><div class="grow"><div class="label">戳过</div></div><b data-stat="poke">${st.poke | 0}</b></div>
          <div class="row"><div class="grow"><div class="label">摸过头</div></div><b data-stat="pet">${st.pet | 0}</b></div>
          <div class="row"><div class="grow"><div class="label">按压过</div></div><b data-stat="press">${st.press | 0}</b></div>
          <div class="row"><div class="grow"><div class="label">戳哭过</div></div><b data-stat="cry">${st.cry | 0}</b></div>
        </div>
      </div>
      <div class="section setting-group">
        <div class="section-title">开关</div>
        ${SWITCH_ROWS.map(([k, label, desc]) => k === 'enabled' ? `
        <div class="row"><div class="grow"><div class="label">${label}</div><div class="desc">${desc}</div></div>${switchHtml(!!c[k], 'interact:' + k)}</div>` : `
        <div class="row ia-dep-row${off ? ' ia-disabled' : ''}"><div class="grow"><div class="label">${label}</div><div class="desc">${desc}</div></div>${switchHtml(!!c[k], 'interact:' + k, off).replace('data-tag=', 'data-ia-dep data-tag=')}</div>`).join('')}
        <div class="row"><div class="grow"><div class="label">犯困冒 Z</div><div class="desc">犯困、打盹时头顶飘出 Z 气泡</div></div>${switchHtml(p.zzz !== 0, 'zzz')}</div>
        ${mobile ? '' : `
        <div class="row"><div class="grow"><div class="label">围观新建文件夹</div><div class="desc">桌面新建文件夹时偷偷传送过来围观（支持 OneDrive 重定向桌面）</div></div>${switchHtml(!!p.peek_folder, 'peek_folder')}</div>
        <div class="row"><div class="grow"><div class="label">多只大壮</div><div class="desc">同屏显示的总数量（1 = 仅当前本体，2~6 = 额外放出同伴）；点任意一只都能出菜单，动作与皮肤尽量不重复</div></div>
          <div class="seg" id="inst-seg">
            ${[1, 2, 3, 4, 5, 6].map(n => `<button data-n="${n}" class="${(p.instances | 0) + 1 === n ? 'active' : ''}" aria-pressed="${(p.instances | 0) + 1 === n}" aria-label="同屏 ${n} 只">${n}</button>`).join('')}
          </div>
        </div>
        <div class="row${(p.instances | 0) <= 0 ? ' ia-disabled' : ''}" id="inst-collide-row"><div class="grow"><div class="label">多只物理碰撞</div><div class="desc">开启后多只大壮不能重叠，会互相推开；关闭后可以叠放在一起</div></div>${switchHtml(p.inst_collide !== 0, 'inst_collide', (p.instances | 0) <= 0)}</div>`}
      </div>
      <div class="${depSec}">
        <div class="section-title">阈值</div>
        <div class="row"><div class="grow"><div class="label">连戳警告次数</div><div class="desc">2.5 秒内连戳到此次数先警告（2~20）</div></div>
          <input class="input num-inline" type="number" id="ia-warn" data-ia-dep${dep} min="2" max="20" step="1" value="${c.warnAt}"></div>
        <div class="row"><div class="grow"><div class="label">连戳哭泣次数</div><div class="desc">继续连戳到此次数就哭，必须大于警告次数（≤30）</div></div>
          <input class="input num-inline" type="number" id="ia-cry" data-ia-dep${dep} min="3" max="30" step="1" value="${c.cryAt}"></div>
        <div class="row"><div class="grow"><div class="label">按压时长（秒）</div><div class="desc">按住头不动多久触发抗议（0.3~2）</div></div>
          <input class="input num-inline" type="number" id="ia-press" data-ia-dep${dep} min="0.3" max="2" step="0.1" value="${c.pressDur}"></div>
      </div>
      <div class="${depSec}">
        <div class="section-title">台词自定义</div>
        <div class="hint" style="margin-bottom:8px">每类一行一句，触发时随机抽一句；清空某一类 = 那类只做动作不弹气泡。保存后立即生效不用重启。角色包自带台词时先用角色的，你改过之后以你为准。</div>
        ${INTERACT_LINE_CATS.map(cat => `
        <div style="margin-bottom:10px">
          <div class="label" style="font-size:13px;font-weight:600">${INTERACT_LINE_LABELS[cat]} <span class="chip">${lineSource(cat)}</span></div>
          <textarea class="input" id="ia-lines-${cat}" data-ia-dep${dep} rows="3" maxlength="1300"
            placeholder="${cat === 'pet' ? '默认不说话，想让他摸头时也开口就写在这里，每行一句' : '每行一句，清空则不弹气泡'}"
            style="width:100%;box-sizing:border-box;margin-top:4px">${esc((eff[cat] || []).join('\n'))}</textarea>
        </div>`).join('')}
        <div class="btn-row">
          <button class="btn primary" id="ia-lines-save" data-ia-dep${dep}>保存台词</button>
          <button class="btn ghost" id="ia-lines-reset" data-ia-dep${dep}>恢复默认台词</button>
        </div>
      </div>
      <div class="${depSec}">
        <div class="section-title">动作映射</div>
        <div class="hint" style="margin-bottom:8px">每个互动播哪个动作，在这里直接选；选「跟随角色绑定」用角色包自己的设定。</div>
        ${INTERACT_ACTION_SLOTS.map(slot => `
        <div class="row"><div class="grow"><div class="label">${SLOT_LABELS[slot]}</div></div>
          <select class="select" id="ia-act-${slot}" data-ia-dep${dep} style="max-width:55%">
            <option value="" ${!c.actions[slot] ? 'selected' : ''}>跟随角色绑定</option>
            ${actions.map(a => `<option value="${esc(a.id)}" ${c.actions[slot] === a.id ? 'selected' : ''}>${esc(a.label || a.id)}</option>`).join('')}
          </select></div>`).join('')}
      </div>
      <div class="section">
        <div class="btn-row">
          <button class="btn" id="ia-guide-btn">查看玩法说明</button>
        </div>
      </div>`;
    },
    bind(scope) {
      const c = cfg();
      startStatSync(scope);
      // 首次打开互动页只落盘已读标记，不弹窗打扰；玩法说明改按钮点击查看
      if (!c.seenGuide) {
        c.seenGuide = 1;
        scheduleSave();
      }
      const guideBtn = scope.querySelector('#ia-guide-btn');
      if (guideBtn) guideBtn.addEventListener('click', () => {
        const cc = cfg();
        const mob = bridge.isAndroid();
        openModalDialog({
          title: '头部互动玩法说明',
          bodyHtml: `<ul class="help-list" style="margin:0">
          <li><b>戳头</b>：轻点一下头，他会嫌弃地回你一句；戳身体只回「嗯？」不记仇。</li>
          <li><b>按压</b>：按住头不动约 ${cc.pressDur} 秒，他会抗议头要扁了。${mob
            ? '手机上按住头是按压互动，按住身体约 0.8 秒打开设置面板，两者不冲突。'
            : '桌面按住头不展开圆环菜单，按住身体照旧呼出圆环；按住 3 秒打开设置不变。'}</li>
          <li><b>摸头</b>：在头上小幅来回蹭${mob ? '' : '（不用按下，鼠标在头上往复划过也算）'}，他会害羞冒爱心，还能消掉连戳攒的怒气，哭的时候摸摸能提前哄好。</li>
          <li><b>连戳升级</b>：2.5 秒内连戳到 ${cc.warnAt} 次先警告，到 ${cc.cryAt} 次就哭约 4 秒；间隔太久怒气清零重计。</li>
          <li><b>头部识别</b>：按当前动作的眼睛位置认头，侧卧、抱腿、被拎起、翻滚时头在哪戳哪都算，不用非得戳画面上方。</li>
          <li><b>不打扰</b>：提醒举牌、打字、听歌、拖拽抛飞、贴边偷看、隐藏时互动自动让路；额外的大壮不响应戳头互动，只有本体跟你玩。</li>
          <li><b>多只大壮</b>：同屏多只时，右键、按住身体呼出圆环、长按开设置点任意一只都可以，菜单作用于全局设置；各只的动作与皮肤尽量不重复。</li>
          <li><b>互动统计</b>：今日陪伴、敲键与摸头次数在本页顶部查看。</li>
          <li><b>特效触发</b>：角色助手「特效」页每个特效可选常开一直显示，或摸头/戳头/连戳警告/哭/点击/落地/拖拽/提醒/犯困/听歌/打字时才显示（青筋默认警告时、脸红默认摸头时、雪花默认常开）。本页开关管全局启用，关掉后对应特效不播、打开恢复，选区触发配置不丢。</li>
        </ul>`,
          footHtml: '<button type="button" class="btn primary" id="ia-guide-ok" autofocus>知道了</button>',
          onMount(dlg) {
            const ok = dlg.querySelector('#ia-guide-ok');
            if (ok) ok.addEventListener('click', () => dlg.close('ok'));
          }
        });
      });
      const seg = scope.querySelector('#inst-seg');
      if (seg) {
        seg.querySelectorAll('button').forEach(btn => {
          btn.addEventListener('click', () => {
            const n = Math.max(1, Number(btn.dataset.n) || 1);
            PS.cfg.pet.instances = Math.max(0, Math.min(5, n - 1));
            seg.querySelectorAll('button').forEach(b => {
              b.classList.toggle('active', b === btn);
              b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
            });
            const crow = scope.querySelector('#inst-collide-row');
            if (crow) {
              const single = PS.cfg.pet.instances <= 0;
              crow.classList.toggle('ia-disabled', single);
              const csw = crow.querySelector('.switch');
              if (csw) {
                csw.disabled = single;
                if (single) csw.setAttribute('aria-disabled', 'true');
                else csw.removeAttribute('aria-disabled');
              }
            }
            save();
          });
        });
      }
      scope.querySelectorAll('.switch').forEach(el => {
        if (!el.getAttribute('aria-label')) {
          const row = el.closest('.row');
          const label = row && row.querySelector('.label');
          if (label) el.setAttribute('aria-label', label.textContent.trim());
        }
        el.addEventListener('click', () => {
          const tag = el.dataset.tag || '';
          const val = !el.classList.contains('on');
          if (tag === 'zzz' || tag === 'peek_folder' || tag === 'inst_collide') {
            el.classList.toggle('on', val);
            el.setAttribute('aria-checked', val ? 'true' : 'false');
            PS.cfg.pet[tag] = val ? 1 : 0;
            // 碰撞开关要实时弹开/停止，不走 350ms 防抖
            if (tag === 'inst_collide') saveNow(); else scheduleSave();
            return;
          }
          if (!tag.startsWith('interact:')) return;
          const key = tag.slice('interact:'.length);
          el.classList.toggle('on', val);
          el.setAttribute('aria-checked', val ? 'true' : 'false');
          cfg()[key] = val ? 1 : 0;
          if (key === 'enabled') {
            // 总开关关闭：下方分项/阈值/台词/动作映射全部禁用置灰（值保留）；
            // 统计/玩法说明与氛围三项（犯困/围观/多只）不受影响
            scope.querySelectorAll('[data-ia-dep]').forEach(depEl => {
              depEl.disabled = !val;
              if (val) depEl.removeAttribute('aria-disabled');
              else depEl.setAttribute('aria-disabled', 'true');
            });
            scope.querySelectorAll('.ia-dep, .ia-dep-row').forEach(sec => {
              sec.classList.toggle('ia-disabled', !val);
            });
          }
          scheduleSave();
        });
      });
      const bindNum = (id, apply) => {
        const el = scope.querySelector('#' + id);
        if (!el) return;
        el.addEventListener('input', () => {
          apply(el.value);
          PS.cfg.pet.interact = normalizeInteractConfig(cfg());
          const n = cfg();
          const warn = scope.querySelector('#ia-warn');
          const cry = scope.querySelector('#ia-cry');
          const press = scope.querySelector('#ia-press');
          if (warn) warn.value = String(n.warnAt);
          if (cry) cry.value = String(n.cryAt);
          if (press) press.value = String(n.pressDur);
          scheduleSave();
        });
      };
      bindNum('ia-warn', v => { cfg().warnAt = Number(v); });
      bindNum('ia-cry', v => { cfg().cryAt = Number(v); });
      bindNum('ia-press', v => { cfg().pressDur = Number(v); });

      const saveBtn = scope.querySelector('#ia-lines-save');
      if (saveBtn) {
        saveBtn.addEventListener('click', () => {
          const lines = {};
          for (const cat of INTERACT_LINE_CATS) {
            const ta = scope.querySelector('#ia-lines-' + cat);
            lines[cat] = normalizeLineList(ta ? ta.value : '');
            if (ta) ta.value = lines[cat].join('\n');
          }
          cfg().lines = lines;
          saveNow().then(() => toast('互动台词已保存，立即生效'));
        });
      }
      const resetBtn = scope.querySelector('#ia-lines-reset');
      if (resetBtn) {
        resetBtn.addEventListener('click', () => {
          cfg().lines = {};
          const eff = effectiveInteractLines({}, PS.activeChar && PS.activeChar.interactLines);
          for (const cat of INTERACT_LINE_CATS) {
            const ta = scope.querySelector('#ia-lines-' + cat);
            if (ta) ta.value = (eff[cat] || []).join('\n');
          }
          saveNow().then(() => toast('已恢复默认台词（角色包自带时用角色的）'));
        });
      }
      for (const slot of INTERACT_ACTION_SLOTS) {
        const sel = scope.querySelector('#ia-act-' + slot);
        if (!sel) continue;
        sel.addEventListener('change', () => {
          if (sel.value) cfg().actions[slot] = sel.value;
          else delete cfg().actions[slot];
          scheduleSave();
        });
      }
    }
  };
}
