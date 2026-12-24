// 通用弹窗与文本转义工具（兼容 WebView2 / WKWebView / Android WebView）

export function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function openModalDialog({
  title,
  bodyHtml,
  footHtml,
  onMount,
  onBeforeOpen,
  className = '',
  id = 'panel-modal',
}) {
  if (typeof onBeforeOpen === 'function') onBeforeOpen();
  const existing = document.getElementById(id);
  if (existing) {
    try { if (existing.open) existing.close(''); } catch (_) { /* 忽略 */ }
    existing.remove();
  }
  const dlg = document.createElement('dialog');
  dlg.id = id;
  dlg.className = 'modal-dialog' + (className ? ' ' + className : '');
  dlg.setAttribute('closedby', 'any');
  dlg.setAttribute('role', 'dialog');
  dlg.setAttribute('aria-modal', 'true');
  dlg.setAttribute('aria-labelledby', `${id}-title`);
  dlg.innerHTML = `
    <div class="modal-head">
      <h1 id="${id}-title">${esc(title)}</h1>
      <button type="button" class="icon-btn" id="modal-x" aria-label="关闭">✕</button>
    </div>
    <div class="modal-body">${bodyHtml}</div>
    <div class="modal-foot">${footHtml}</div>`;
  document.body.appendChild(dlg);

  if (typeof HTMLDialogElement !== 'undefined' && !('closedBy' in HTMLDialogElement.prototype)) {
    const outside = e => {
      const r = dlg.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    dlg.addEventListener('pointerdown', e => { pressedOutside = outside(e); });
    dlg.addEventListener('pointerup', e => { if (pressedOutside && outside(e)) dlg.close(''); });
  }
  dlg.querySelector('#modal-x').addEventListener('click', () => dlg.close('cancel'));
  dlg.addEventListener('close', () => {
    dlg.returnValue = '';
    dlg.remove();
  });
  dlg.showModal();
  if (onMount) onMount(dlg);
  return dlg;
}

export function askText({ title, label, placeholder = '', value = '', okText = '确定', onBeforeOpen }) {
  return new Promise(resolve => {
    let settled = false;
    const finish = v => { if (!settled) { settled = true; resolve(v); } };
    const dlg = openModalDialog({
      title,
      onBeforeOpen,
      bodyHtml: `<div class="form-field"><label>${esc(label)}</label>
        <input class="input left" id="ask-input" value="${esc(value)}" placeholder="${esc(placeholder)}"></div>`,
      footHtml: `<button class="btn ghost" id="ask-cancel">取消</button>
        <button class="btn primary" id="ask-ok">${esc(okText)}</button>`,
      onMount(d) {
        const input = d.querySelector('#ask-input');
        input.focus();
        try { input.select(); } catch (_) { /* 忽略 */ }
        d.querySelector('#ask-ok').addEventListener('click', () => {
          const v = input.value;
          finish(v);
          d.close('ok');
        });
        d.querySelector('#ask-cancel').addEventListener('click', () => {
          finish(null);
          d.close('cancel');
        });
        input.addEventListener('keydown', e => {
          if (e.key === 'Enter') {
            e.preventDefault();
            const v = input.value;
            finish(v);
            d.close('ok');
          }
        });
      },
    });
    dlg.addEventListener('close', () => finish(null));
  });
}
