// 设置面板：提醒列表与定时规则
import { bridge } from '../bridge.js';
import { SIGN_PHRASES } from '../engine/constants.js';
import { PS, esc, fmtDue, defaultTimeValue, toast, saveNow, render } from './store.js';
import { remindTimeLabel } from '../shared/remind_time.js';

export { remindTimeLabel };

// ---------------- 提醒 ----------------
export function renderRemind() {
  // 安卓悬浮窗不是 Activity，WebView 里的 datetime-local/time 原生选择器
  // 拿不到窗口 token，点击后不弹窗，导致“提醒时间没法设置”，这里改用纯文本输入
  const mob = bridge.isAndroid();
  const timeRow = mob
    ? `<div style="display:flex;gap:8px;margin-top:8px;align-items:center;flex-wrap:wrap">
        <input class="input" id="rem-time" type="text" inputmode="numeric"
          placeholder="HH:mm，留空=10分钟后" style="flex:1;min-width:130px">
        <label style="display:flex;align-items:center;gap:6px;font-size:12px;white-space:nowrap">
          <input type="checkbox" id="rem-daily"> 每日
        </label>
        <button class="btn primary" id="rem-add">添加</button>
      </div>
      <div style="display:flex;gap:6px;margin-top:6px;flex-wrap:wrap">
        <button class="btn" data-quick="10">10 分钟后</button>
        <button class="btn" data-quick="30">30 分钟后</button>
        <button class="btn" data-quick="60">1 小时后</button>
        <button class="btn" data-quick="2100">今晚 21:00</button>
      </div>`
    : `<div style="display:flex;gap:8px;margin-top:8px;align-items:center">
          <input class="input" type="datetime-local" id="rem-due" value="${defaultTimeValue()}" style="flex:1">
          <label style="display:flex;align-items:center;gap:6px;font-size:12px;white-space:nowrap">
            <input type="checkbox" id="rem-daily"> 每日
          </label>
          <button class="btn primary" id="rem-add">添加</button>
        </div>`;
  return {
    html() {
      const list = PS.cfg.reminders.slice().sort((a, b) => a.due - b.due);
      return `
      <div class="section">
        <div class="section-title">新建提醒</div>
        <textarea class="input" id="rem-text" placeholder="提醒内容，例如：起来喝水">${esc(PS.remindPrefill)}</textarea>
        ${timeRow}
      </div>
      <div class="section">
        <div class="section-title">常驻标牌</div>
        <div class="hint" style="margin-bottom:6px">举牌作为日常动作时轮换显示的文案，每行一条。</div>
        <textarea class="input" id="sign-phrases-text" rows="5" placeholder="每行一条标牌文案">${esc((Array.isArray(PS.cfg.pet.sign_phrases) && PS.cfg.pet.sign_phrases.length ? PS.cfg.pet.sign_phrases : SIGN_PHRASES).join('\n'))}</textarea>
        <div class="btn-row" style="margin-top:8px">
          <button class="btn primary" id="sign-phrases-save">保存标牌文案</button>
          <button class="btn ghost" id="sign-phrases-reset">恢复默认</button>
        </div>
      </div>
      <div class="section">
        <div class="section-title">提醒列表</div>
        <div class="list" id="rem-list">
          ${list.length ? list.map(r => {
            const t = remindTimeLabel(r.due, r.daily);
            return `
            <div class="list-item">
              <div class="grow" title="${esc(r.text)}">${esc(r.text)}</div>
              ${r.daily ? '<span class="chip">每日</span>' : ''}
              ${t.overdue ? '<span class="chip overdue">已过期</span>' : ''}
              <span class="rem-time${t.overdue ? ' overdue' : ''}">${fmtDue(t.nextDue)} · ${t.label}</span>
              <button class="icon-btn" data-del="${r.id}" title="删除" aria-label="删除提醒">✕</button>
            </div>`;
          }).join('') : '<div class="hint">暂无提醒。到点后大壮会举牌提醒，超时会扔投掷物品。</div>'}
        </div>
      </div>`;
    },
    bind(scope) {
      briefly(scope, 'remind');
      const spSave = scope.querySelector('#sign-phrases-save');
      const spReset = scope.querySelector('#sign-phrases-reset');
      const spText = scope.querySelector('#sign-phrases-text');
      if (spSave && spText) {
        spSave.addEventListener('click', () => {
          const lines = spText.value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
          PS.cfg.pet.sign_phrases = lines.length ? lines : SIGN_PHRASES.slice();
          spText.value = PS.cfg.pet.sign_phrases.join('\n');
          saveNow().then(() => toast('常驻标牌文案已保存'));
        });
      }
      if (spReset && spText) {
        spReset.addEventListener('click', () => {
          PS.cfg.pet.sign_phrases = SIGN_PHRASES.slice();
          spText.value = PS.cfg.pet.sign_phrases.join('\n');
          saveNow().then(() => toast('已恢复默认常驻标牌文案'));
        });
      }
      if (mob) {
        scope.querySelectorAll('[data-quick]').forEach(el => {
          el.addEventListener('click', () => {
            const q = el.dataset.quick;
            const input = scope.querySelector('#rem-time');
            if (q === '2100') { input.value = '21:00'; return; }
            const d = new Date(Date.now() + Number(q) * 60000);
            const p = n => String(n).padStart(2, '0');
            input.value = `${p(d.getHours())}:${p(d.getMinutes())}`;
          });
        });
      }
      scope.querySelector('#rem-add').addEventListener('click', () => {
        const text = scope.querySelector('#rem-text').value.trim();
        const daily = scope.querySelector('#rem-daily').checked;
        if (!text) return toast('请填写提醒内容');
        let due;
        if (mob) {
          const v = scope.querySelector('#rem-time').value.trim();
          due = v ? parseTimeText(v) : Date.now() / 1000 + 600;
          if (!Number.isFinite(due)) return toast('时间请写成 10:30 这样');
        } else {
          const dueStr = scope.querySelector('#rem-due').value;
          due = dueStr ? Date.parse(dueStr) / 1000 : NaN;
          if (!Number.isFinite(due)) return toast('请选择提醒时间');
        }
        addReminder(text, due, daily);
        PS.remindPrefill = '';
        saveNow({ reminders: true }).then(render);
      });
      scope.querySelectorAll('[data-del]').forEach(el => {
        el.addEventListener('click', () => {
          PS.cfg.reminders = PS.cfg.reminders.filter(r => r.id !== el.dataset.del);
          saveNow({ reminders: true }).then(render);
        });
      });
    }
  };
}

export function briefly(scope, pageName) {
  // 占位：为提醒页预留滚动位置等行为
  if (pageName === 'remind') {
    // 取消自动滚动跳转，保持当前视图位置
  }
}

export function parseTimeText(s) {
  const now = new Date();
  const m = String(s).match(/^(\d{1,2}):(\d{2})$/);
  if (m) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(),
      Number(m[1]), Number(m[2]), 0, 0);
    if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
    return d.getTime() / 1000;
  }
  const full = String(s).match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})$/);
  if (full) {
    const d = new Date(Number(full[1]), Number(full[2]) - 1, Number(full[3]),
      Number(full[4]), Number(full[5]), 0, 0);
    return d.getTime() / 1000;
  }
  return NaN;
}

export function addReminder(text, due, daily) {
  // 换行保留（serializeConfig 负责 ini 转义，S13），只统一 CRLF 并截断
  const clean = String(text).replace(/\r\n?/g, '\n').slice(0, 200);
  PS.cfg.reminders.push({
    id: 'r' + PS.cfg.nextRemindId++, due, text: clean, daily: !!daily
  });
  PS.cfg.reminders.sort((a, b) => a.due - b.due);
}


