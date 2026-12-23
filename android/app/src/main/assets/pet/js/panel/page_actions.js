// 设置面板：动作管理、编辑弹窗与角色助手入口
import { bridge } from '../bridge.js';
import { setActiveCharState, actionLabelFor } from '../config.js';
import { BINDING_SLOTS, isTriggerAction, resolveAssetUrls, effectiveRefHFromBounds } from '../character.js';
import { PS, HOVER_PREVIEW_DELAY, esc, openModalDialog, availKeys, actionBindingsMap, reload, toast, scheduleSave, saveNow, save, render, bindSwitches , switchHtml } from './store.js';


// 旧角色/皮肤包清单未声明 canvas.effectiveH 时，引擎以默认动作当前包围盒
// （含显示尺寸 s）实测作大小标尺，调默认待机 s 会被标尺抵消、桌宠不变。
// 面板编辑保存前先按编辑前的默认动作基线盖章冻结（盖章瞬间大小不变），
// 此后任意动作设为默认待机再调 s 都同步生效。必须在 upsert 改动
// s/绑定之前完成，基线取编辑前的默认动作与当时 s。
async function stampEffectiveRefIfMissing() {
  const spec = PS.activeChar;
  if (!spec || Number(spec.canvas && spec.canvas.effectiveH) > 0) return;
  const defId = spec.defaultAction || (spec.bindings && spec.bindings.default)
    || (spec.actions[0] && spec.actions[0].id);
  const act = defId && spec.actionMap ? spec.actionMap.get(defId) : null;
  const frame = act && act.frames && act.frames[0];
  let effH = effectiveRefHFromBounds(0, 0, spec.canvas);
  if (frame && frame.file) {
    const ov = act.skinOverrides && act.skinOverrides[PS.charState.variant];
    const sCur = (ov && Number.isFinite(ov.s)) ? ov.s : frame.s;
    for (const url of resolveAssetUrls(spec, PS.charState.variant, frame.file)) {
      try {
        const img = await new Promise((resolve, reject) => {
          const im = new Image();
          im.onload = () => resolve(im);
          im.onerror = reject;
          im.src = url;
        });
        const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
        if (!(w > 0 && h > 0)) continue;
        const cv = document.createElement('canvas');
        cv.width = w; cv.height = h;
        const cx = cv.getContext('2d', { willReadFrequently: true });
        cx.drawImage(img, 0, 0);
        const data = cx.getImageData(0, 0, w, h).data;
        let minY = h, maxY = -1;
        for (let y = 0; y < h; y++) {
          const row = y * w * 4;
          for (let x = 0; x < w; x++) {
            if (data[row + x * 4 + 3] >= 16) {
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
              break;
            }
          }
        }
        if (maxY >= minY) {
          effH = effectiveRefHFromBounds(maxY - minY + 1, sCur, spec.canvas);
          break;
        }
      } catch (_) { /* 单个候选 URL 失败换下一个，全失败用画布头脚兜底 */ }
    }
  }
  const raw = spec.raw ? JSON.parse(JSON.stringify(spec.raw)) : null;
  if (!raw) return;
  raw.canvas = { ...(raw.canvas || spec.canvas), effectiveH: effH };
  await bridge.saveCharacterManifest(spec.id, raw);
}

// ---------------- 动作 ----------------
export function openActionEditorModal(existingAct) {
  const isNew = !existingAct;
  const bMap = actionBindingsMap(PS.activeChar);
  const currentBound = new Set(existingAct ? (bMap.get(existingAct.id) || []).map(s => s.key) : []);
  let frameSources = existingAct ? existingAct.frames.map(f => f.file) : [];
  let closedSource = (existingAct && existingAct.blink && existingAct.blink.closedFile) || '';
  let closedCleared = false;
  let projectileSource = (existingAct && existingAct.projectile && existingAct.projectile.file) || '';

  const f0 = existingAct && existingAct.frames && existingAct.frames[0] ? existingAct.frames[0] : {};
  const bodyHtml = `
    <div class="form-grid">
      <div class="form-field">
        <label for="act-id">动作 ID（英文标识）</label>
        <input class="input left" id="act-id" value="${esc(existingAct ? existingAct.id : '')}"
          placeholder="例如: dance 或 drink_coffee" ${isNew ? '' : 'readonly'}>
      </div>
      <div class="form-field">
        <label for="act-label">动作名称</label>
        <input class="input left" id="act-label" value="${esc(existingAct ? existingAct.label : '')}"
          placeholder="例如: 喝咖啡">
      </div>
      <div class="form-field">
        <label for="act-cat">动作分类</label>
        <select class="select" id="act-cat">
          <option value="idle" ${(existingAct?.category || 'idle') === 'idle' ? 'selected' : ''}>日常循环（idle）</option>
          <option value="oneshot" ${existingAct?.category === 'oneshot' ? 'selected' : ''}>偶发短动作（oneshot）</option>
          <option value="trigger" ${existingAct?.category === 'trigger' ? 'selected' : ''}>仅事件触发（trigger）</option>
        </select>
      </div>
      <div class="form-field">
        <label for="act-play">多帧播放模式</label>
        <select class="select" id="act-play">
          <option value="loop" ${(existingAct?.playback || 'loop') === 'loop' ? 'selected' : ''}>循环播放（loop）</option>
          <option value="pingpong" ${existingAct?.playback === 'pingpong' ? 'selected' : ''}>往返播放（pingpong）</option>
          <option value="once" ${existingAct?.playback === 'once' ? 'selected' : ''}>单次停在末帧（once）</option>
        </select>
      </div>
      <div class="form-field">
        <label for="act-dur">默认帧间隔（秒，控制多帧快慢）</label>
        <input class="input left" id="act-dur" type="number" step="0.02" min="0.02" max="5"
          value="${existingAct ? (existingAct.frameDur || 0.24) : 0.24}">
      </div>
      <div class="form-field">
        <label for="act-s">显示尺寸（0.01 ~ 20）</label>
        <input class="input left" id="act-s" type="number" step="0.01" min="0.01" max="20"
          value="${Number.isFinite(f0.s) ? f0.s : ''}" placeholder="自动">
      </div>
      <div class="form-field">
        <label for="act-ax">锚点 X（ax，像素）</label>
        <input class="input left" id="act-ax" type="number" step="1"
          value="${Number.isFinite(f0.ax) ? f0.ax : ''}" placeholder="留空自动居中">
      </div>
      <div class="form-field">
        <label for="act-ay">着地锚点 Y（ay，像素）</label>
        <input class="input left" id="act-ay" type="number" step="1"
          value="${Number.isFinite(f0.ay) ? f0.ay : ''}" placeholder="留空自动脚底">
      </div>
    </div>

    <div class="form-field">
      <label>动作素材图片（支持单张 PNG / 多张序列帧 / 动态 GIF·WebP）</label>
      <div style="display:flex;gap:8px;align-items:center">
        <button type="button" class="btn" id="pick-frames">选择图片 / 动图…</button>
        <span class="hint" style="margin:0">多选图片将按顺序合成帧动画</span>
      </div>
      <div class="file-pills" id="frame-pills"></div>
    </div>

    <div class="form-grid">
      <div class="form-field">
        <label>闭眼帧图片（可选）</label>
        <div style="display:flex;gap:6px">
          <button type="button" class="btn ghost sm" id="pick-closed">选择闭眼图…</button>
          <button type="button" class="btn ghost sm" id="clear-closed">清除</button>
        </div>
        <div class="hint" id="closed-info" style="margin:2px 0 0"></div>
      </div>
      <div class="form-field">
        <label>投掷物图片（绑定超时投掷时可选）</label>
        <div style="display:flex;gap:6px">
          <button type="button" class="btn ghost sm" id="pick-proj">选择道具图…</button>
          <button type="button" class="btn ghost sm" id="clear-proj">清除</button>
        </div>
        <div class="hint" id="proj-info" style="margin:2px 0 0"></div>
      </div>
    </div>

    <div class="form-field">
      <label>绑定到系统交互事件（可选）</label>
      <div class="binding-grid">
        ${BINDING_SLOTS.map(s => `
          <label class="binding-opt" title="${esc(s.desc)}">
            <input type="checkbox" data-bind="${s.key}" ${currentBound.has(s.key) ? 'checked' : ''}>
            <span>${esc(s.label)}</span>
          </label>`).join('')}
      </div>
    </div>`;

  const footHtml = `
    <button type="button" class="btn ghost" id="act-cancel">取消</button>
    <button type="button" class="btn primary" id="act-save" autofocus>${isNew ? '添加动作' : '保存修改'}</button>`;

  openModalDialog({
    className: 'no-frost',
    title: isNew ? `为「${PS.activeChar.name}」添加动作` : `编辑动作 · ${existingAct.label}`,
    bodyHtml,
    footHtml,
    onMount(dlg) {
      const renderFiles = () => {
        const pills = dlg.querySelector('#frame-pills');
        pills.innerHTML = frameSources.length
          ? frameSources.map((p, i) => `<span class="file-pill" title="${esc(p)}">#${i + 1} ${esc(p.split(/[/\\]/).pop())}</span>`).join('')
          : '<span class="hint" style="margin:0">尚未选择图片</span>';
        dlg.querySelector('#closed-info').textContent = closedSource ? closedSource.split(/[/\\]/).pop() : '无';
        dlg.querySelector('#proj-info').textContent = projectileSource ? projectileSource.split(/[/\\]/).pop() : '无';
      };
      renderFiles();

      dlg.querySelector('#pick-frames').addEventListener('click', async () => {
        let picked;
        try { picked = await bridge.pickActionFiles(true); }
        catch (e) { return toast('选择图片失败：' + e); }
        if (picked && picked.length) {
          frameSources = picked;
          const firstName = picked[0].split(/[/\\]/).pop().replace(/\.[^.]+$/, '').replace(/[_-]?\d+$/, '');
          const idInput = dlg.querySelector('#act-id');
          const lblInput = dlg.querySelector('#act-label');
          if (isNew && !idInput.value.trim() && firstName) idInput.value = firstName;
          if (!lblInput.value.trim() && firstName) lblInput.value = firstName;
          renderFiles();
        }
      });
      dlg.querySelector('#pick-closed').addEventListener('click', async () => {
        let picked;
        try { picked = await bridge.pickActionFiles(false); }
        catch (e) { return toast('选择图片失败：' + e); }
        if (picked && picked[0]) { closedSource = picked[0]; closedCleared = false; renderFiles(); }
      });
      dlg.querySelector('#clear-closed').addEventListener('click', () => { closedSource = ''; closedCleared = true; renderFiles(); });
      dlg.querySelector('#pick-proj').addEventListener('click', async () => {
        let picked;
        try { picked = await bridge.pickActionFiles(false); }
        catch (e) { return toast('选择图片失败：' + e); }
        if (picked && picked[0]) { projectileSource = picked[0]; renderFiles(); }
      });
      dlg.querySelector('#clear-proj').addEventListener('click', () => { projectileSource = ''; renderFiles(); });
      dlg.querySelector('#act-cancel').addEventListener('click', () => dlg.close('cancel'));

      dlg.querySelector('#act-save').addEventListener('click', async () => {
        const idRaw = dlg.querySelector('#act-id').value.trim();
        const label = dlg.querySelector('#act-label').value.trim() || idRaw;
        if (!idRaw) return toast('请填写动作 ID');
        if (!frameSources.length) return toast('请至少选择一张动作图片');
        const category = dlg.querySelector('#act-cat').value;
        const playback = dlg.querySelector('#act-play').value;
        const frameDur = Math.max(0.02, parseFloat(dlg.querySelector('#act-dur').value) || 0.24);
        const axVal = parseFloat(dlg.querySelector('#act-ax').value);
        const ayVal = parseFloat(dlg.querySelector('#act-ay').value);
        const sVal = parseFloat(dlg.querySelector('#act-s').value);

        const oldFrames = existingAct ? existingAct.frames : [];
        const frames = frameSources.map((f, idx) => {
          const prev = oldFrames[idx] || {};
          const entry = { file: f };
          if (idx === 0) {
            if (Number.isFinite(axVal)) entry.ax = Math.round(axVal);
            if (Number.isFinite(ayVal)) entry.ay = Math.round(ayVal);
            if (Number.isFinite(sVal) && sVal > 0) entry.s = sVal;
          } else {
            if (Number.isFinite(prev.ax)) entry.ax = prev.ax;
            if (Number.isFinite(prev.ay)) entry.ay = prev.ay;
            if (Number.isFinite(prev.s)) entry.s = prev.s;
          }
          if (Number.isFinite(prev.dur)) entry.dur = prev.dur;
          if (Number(prev.rot)) entry.rot = Number(prev.rot);
          if (prev.flipX) entry.flipX = true;
          if (prev.flipY) entry.flipY = true;
          return entry;
        });

        const bindingsPatch = {};
        dlg.querySelectorAll('input[data-bind]').forEach(cb => {
          bindingsPatch[cb.dataset.bind] = cb.checked;
        });

        let nextBlink;
        if (closedSource) {
          nextBlink = { mode: 'frame', closedFile: closedSource };
        } else if (!closedCleared && !isNew && existingAct && existingAct.blink && existingAct.blink.mode !== 'frame') {
          nextBlink = { ...existingAct.blink };
        } else {
          nextBlink = { mode: 'none' };
        }

        const actionObj = {
          ...(existingAct || {}),
          id: idRaw,
          label,
          category,
          playback,
          frameDur,
          dwell: (existingAct && existingAct.dwell) || [8, 18],
          frames,
          blink: nextBlink
        };
        if (projectileSource) {
          actionObj.projectile = {
            ...((existingAct && existingAct.projectile) || {}),
            file: projectileSource
          };
        } else {
          delete actionObj.projectile;
        }
        if (!isNew && actionObj.skinOverrides && typeof actionObj.skinOverrides === 'object') {
          const curOv = actionObj.skinOverrides[PS.charState.variant];
          if (curOv && typeof curOv === 'object') {
            if (Number.isFinite(axVal)) curOv.ax = Math.round(axVal);
            if (Number.isFinite(ayVal)) curOv.ay = Math.round(ayVal);
            if (Number.isFinite(sVal) && sVal > 0) curOv.s = sVal;
          }
        }

        try {
          await stampEffectiveRefIfMissing();
          if (PS.activeChar.builtin && !PS.activeChar.hasOverride && PS.activeChar.raw) {
            await bridge.saveCharacterManifest(PS.activeChar.id, JSON.parse(JSON.stringify(PS.activeChar.raw)));
          }
          await bridge.upsertCharacterAction({
            charId: PS.activeChar.id,
            action: actionObj,
            frameSources,
            closedSource: closedSource || null,
            projectileSource: projectileSource || null,
            bindingsPatch
          });
          dlg.close('ok');
          await reload();
          if (isNew && category !== 'trigger') {
            const curOrder = PS.charState.action_order.includes(idRaw)
              ? PS.charState.action_order.slice()
              : [...PS.charState.action_order, idRaw];
            const curLoop = PS.charState.loop.includes(idRaw)
              ? PS.charState.loop.slice()
              : [...PS.charState.loop, idRaw];
            PS.charState = setActiveCharState(PS.cfg, PS.activeChar, { action_order: curOrder, loop: curLoop });
            PS.cfg.pet.loop = PS.charState.loop.slice();
            PS.cfg.pet.action_order = PS.charState.action_order.slice();
            await saveNow();
          }
          await render();
          toast(isNew ? '动作已添加并默认激活' : '动作已更新');
        } catch (err) {
          toast('保存动作失败：' + err);
        }
      });
    }
  });
}

export function renderCalibrator() {
  return {
    html() {
      return `
      <div class="section">
        <div class="section-title">角色助手</div>
        <div class="hint" style="margin-bottom:10px">在独立无限画布编辑器中调整锚点、抓点、眨眼/微动选区、替换按皮肤独立的素材并导出角色包。</div>
        <div class="btn-row">
          <button class="btn primary" id="btn-launch-calibrator">打开角色助手</button>
        </div>
      </div>`;
    },
    bind(scope) {
      const btn = scope.querySelector('#btn-launch-calibrator');
      if (btn) btn.addEventListener('click', () => bridge.openCalibrator(PS.activeChar.id));
    }
  };
}

// 全局切换间隔（停留）区间：引擎实际口径为单动作覆盖 > 全局 > 动作默认，
// 列表标注与播放节奏弹窗的默认值都必须跟随全局，不能显示动作自带 dwell
function globalDwellRange() {
  const loRaw = Number(PS.cfg && PS.cfg.pet && PS.cfg.pet.switch_min);
  const hiRaw = Number(PS.cfg && PS.cfg.pet && PS.cfg.pet.switch_max);
  const lo = Number.isFinite(loRaw) && loRaw > 0 ? loRaw : 8;
  const hi = Number.isFinite(hiRaw) && hiRaw > 0 ? Math.max(lo, hiRaw) : Math.max(lo, 20);
  return [lo, hi];
}

function openActionTimingModal(actId) {
  const meta = PS.activeChar.actionMap.get(actId);
  const label = actionLabelFor(PS.activeChar, actId);
  const durMap = PS.charState.action_dur || {};
  const dwellMap = PS.charState.action_dwell || {};
  const weightMap = PS.charState.action_weight || {};
  const curDur = Number.isFinite(durMap[actId]) ? durMap[actId] : '';
  const curDwell = Array.isArray(dwellMap[actId]) ? dwellMap[actId] : null;
  const curDwellLo = curDwell ? curDwell[0] : '';
  const curDwellHi = curDwell ? curDwell[1] : '';
  const curWeight = Number.isFinite(weightMap[actId]) ? weightMap[actId] : '';
  const defDur = meta && Number.isFinite(meta.frameDur) ? meta.frameDur : 0.24;
  const defDwell = globalDwellRange();
  const fCount = meta && Array.isArray(meta.frames) ? meta.frames.length : 1;

  openModalDialog({
    title: `播放节奏：${label}`,
    bodyHtml: `
      <div class="hint" style="margin-bottom:10px">覆盖仅写入本地配置，不改动原装素材。留空表示使用默认参数。</div>
      <div class="form-grid">
        <div class="form-field">
          <label for="tm-dur">帧间隔（秒，控制多帧动画快慢${fCount <= 1 ? '，当前单帧不生效' : ''}）</label>
          <input class="input left" id="tm-dur" type="number" step="0.02" min="0.02" max="5"
            value="${curDur}" placeholder="默认 ${defDur}">
        </div>
        <div class="form-field">
          <label for="tm-weight">随机权重（默认 1，顺序模式不生效）</label>
          <input class="input left" id="tm-weight" type="number" step="0.1" min="0.1" max="10"
            value="${curWeight}" placeholder="1">
        </div>
        <div class="form-field">
          <label for="tm-dwell-lo">停留最短（秒，桌面自动切换间隔）</label>
          <input class="input left" id="tm-dwell-lo" type="number" step="0.5" min="1" max="120"
            value="${curDwellLo}" placeholder="默认 ${defDwell[0]}">
        </div>
        <div class="form-field">
          <label for="tm-dwell-hi">停留最长（秒，桌面自动切换间隔）</label>
          <input class="input left" id="tm-dwell-hi" type="number" step="0.5" min="1" max="120"
            value="${curDwellHi}" placeholder="默认 ${defDwell[1]}">
        </div>
      </div>`,
    footHtml: `
      <button type="button" class="btn ghost" id="tm-reset">恢复默认</button>
      <button type="button" class="btn ghost" id="tm-cancel">取消</button>
      <button type="button" class="btn primary" id="tm-save">保存</button>`,
    onMount(dlg) {
      dlg.querySelector('#tm-cancel').addEventListener('click', () => dlg.close('cancel'));
      dlg.querySelector('#tm-reset').addEventListener('click', async () => {
        const nextDur = { ...(PS.charState.action_dur || {}) };
        const nextDwell = { ...(PS.charState.action_dwell || {}) };
        const nextWeight = { ...(PS.charState.action_weight || {}) };
        delete nextDur[actId];
        delete nextDwell[actId];
        delete nextWeight[actId];
        PS.charState = setActiveCharState(PS.cfg, PS.activeChar, {
          action_dur: nextDur, action_dwell: nextDwell, action_weight: nextWeight
        });
        await saveNow();
        dlg.close('ok');
        await render();
        toast('已恢复默认播放节奏');
      });
      dlg.querySelector('#tm-save').addEventListener('click', async () => {
        const durRaw = dlg.querySelector('#tm-dur').value.trim();
        const loRaw = dlg.querySelector('#tm-dwell-lo').value.trim();
        const hiRaw = dlg.querySelector('#tm-dwell-hi').value.trim();
        const wRaw = dlg.querySelector('#tm-weight').value.trim();

        const nextDur = { ...(PS.charState.action_dur || {}) };
        if (durRaw === '') {
          delete nextDur[actId];
        } else {
          const v = parseFloat(durRaw);
          if (!Number.isFinite(v) || v < 0.02 || v > 5) { toast('帧间隔需在 0.02 ~ 5 秒之间'); return; }
          nextDur[actId] = Number(v.toFixed(3));
        }

        const nextDwell = { ...(PS.charState.action_dwell || {}) };
        if (loRaw === '' && hiRaw === '') {
          delete nextDwell[actId];
        } else {
          const lo = loRaw === '' ? defDwell[0] : parseFloat(loRaw);
          const hi = hiRaw === '' ? Math.max(lo, defDwell[1]) : parseFloat(hiRaw);
          if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo < 1 || hi > 120) {
            toast('停留时长需在 1 ~ 120 秒之间'); return;
          }
          const loC = Number(lo.toFixed(1));
          const hiC = Number(Math.max(loC, hi).toFixed(1));
          nextDwell[actId] = [loC, hiC];
        }

        const nextWeight = { ...(PS.charState.action_weight || {}) };
        if (wRaw === '') {
          delete nextWeight[actId];
        } else {
          const w = parseFloat(wRaw);
          if (!Number.isFinite(w) || w < 0.1 || w > 10) { toast('随机权重需在 0.1 ~ 10 之间'); return; }
          nextWeight[actId] = Number(w.toFixed(2));
        }

        PS.charState = setActiveCharState(PS.cfg, PS.activeChar, {
          action_dur: nextDur, action_dwell: nextDwell, action_weight: nextWeight
        });
        await saveNow();
        dlg.close('ok');
        await render();
        toast('播放节奏已保存');
      });
    }
  });
}

export function renderActions() {
  const bMap = actionBindingsMap(PS.activeChar);
  const canEdit = bridge.isDesktop(); // 桌面端支持完整编辑与新建动作
  const canDelete = bridge.isDesktop() || bridge.isAndroid(); // 桌面端与安卓端均支持删除动作
  return {
    html() {
      const order = PS.charState.action_order.length ? PS.charState.action_order : availKeys();
      const loop = new Set(PS.charState.loop);
      return `
      <div class="section">
        <div class="section-title">全局切换间隔与播放速度</div>
        <div class="form-grid" style="grid-template-columns:repeat(3,minmax(0,1fr));margin-bottom:8px">
          <div class="form-field">
            <label for="g-switch-min">最短(秒)</label>
            <input class="input left" id="g-switch-min" type="number" min="1" max="120" step="1" value="${Number.isFinite(Number(PS.cfg.pet.switch_min)) ? PS.cfg.pet.switch_min : 8}">
          </div>
          <div class="form-field">
            <label for="g-switch-max">最长(秒)</label>
            <input class="input left" id="g-switch-max" type="number" min="1" max="180" step="1" value="${Number.isFinite(Number(PS.cfg.pet.switch_max)) ? PS.cfg.pet.switch_max : 20}">
          </div>
          <div class="form-field">
            <label for="g-frame-speed">倍速</label>
            <input class="input left" id="g-frame-speed" type="number" min="0.2" max="4" step="0.1" value="${Number.isFinite(Number(PS.cfg.pet.frame_speed)) ? Number(PS.cfg.pet.frame_speed).toFixed(1) : '1.0'}">
          </div>
        </div>
        <div class="row"><div class="grow"><div class="label">顺序播放</div>
          <div class="desc">按下面的顺序依次播放（当前角色：${esc(PS.activeChar.name)}）</div></div>${switchHtml(!!PS.cfg.pet.seq, 'seq')}</div>
        <div class="hint">勾选参与循环的动作，按住左侧把手可拖动排序；每次切换动作在 [最短, 最长] 秒内随机停留。</div>
        ${bridge.isDesktop() ? `
        <div class="btn-row" style="margin-top:8px">
          ${canEdit ? '<button class="btn primary" id="btn-add-action">+ 添加动作</button>' : ''}
          <button class="btn" id="btn-open-cal">打开角色助手</button>
        </div>` : ''}
        ${PS.activeChar.builtin ? (bridge.isDesktop() ? '<div class="hint">原装角色动作修改写入本地覆盖清单，在角色助手可恢复原装默认。</div>' : '<div class="hint">删除原装角色动作仅写入本地覆盖，可在「外观」页点击「恢复原装默认」还原。</div>') : ''}
      </div>
      <div class="section list" id="act-list">
        ${order.map(k => {
          const meta = PS.activeChar.actionMap.get(k);
          const fCount = meta && meta.frames ? meta.frames.length : 1;
          const binds = bMap.get(k) || [];
          const trig = isTriggerAction(PS.activeChar, k);
          // 投掷（remindThrow，如扔袜子）可勾选参与轮换，选中走完整投掷流程
          const interactionBound = binds.some(b => ['drag', 'throwFly', 'throwLand'].includes(b.key));
          const ovDur = (PS.charState.action_dur || {})[k];
          const ovDwell = (PS.charState.action_dwell || {})[k];
          const ovWeight = (PS.charState.action_weight || {})[k];
          const defDwell = globalDwellRange();
          const defFrameDur = (meta && meta.frames && meta.frames[0] && Number.isFinite(meta.frames[0].dur)) ? meta.frames[0].dur : ((meta && Number.isFinite(meta.frameDur)) ? meta.frameDur : 0.24);
          const timingChips = [
            fCount > 1
              ? (Number.isFinite(ovDur) ? `<span class="chip bind">帧${ovDur}s</span>` : `<span class="chip subtle">帧${defFrameDur}s</span>`)
              : (Number.isFinite(ovDur) ? `<span class="chip bind">帧${ovDur}s</span>` : ''),
            Array.isArray(ovDwell)
              ? `<span class="chip bind" data-dwell-chip="${esc(k)}" data-dwell-ov="1">停${ovDwell[0]}-${ovDwell[1]}s</span>`
              : `<span class="chip subtle" data-dwell-chip="${esc(k)}">停${defDwell[0]}-${defDwell[1]}s</span>`,
            (Number.isFinite(ovWeight) && Math.abs(ovWeight - 1) > 1e-6) ? `<span class="chip bind">×${ovWeight}</span>` : '',
          ].filter(Boolean).join(' ');
          return `
          <div class="list-item" data-key="${esc(k)}">
            <span class="grip">≡</span>
            <label class="grow">
              <input type="checkbox" ${loop.has(k) && !interactionBound ? 'checked' : ''} ${interactionBound ? 'disabled title="交互专属动作不参与自动轮换"' : ''} data-loop="${esc(k)}">
              ${esc(actionLabelFor(PS.activeChar, k))}
              ${fCount > 1 ? `<span class="chip subtle">${fCount}帧</span>` : ''}
              ${trig ? '<span class="chip">触发</span>' : ''}
              ${timingChips}
              ${binds.map(b => `<span class="chip bind">${esc(b.label)}</span>`).join(' ')}
            </label>
            <div class="action-btns">
              <button class="btn ghost sm" data-preview="${esc(k)}">预览</button>
              ${canEdit ? `<button class="btn ghost sm" data-edit-act="${esc(k)}">编辑</button>` : ''}
              ${canDelete ? `<button class="btn danger sm" data-del-act="${esc(k)}">删</button>` : ''}
            </div>
          </div>`;
        }).join('')}
      </div>`;
    },
    bind(scope) {
      bindSwitches(scope, (tag, val) => { PS.cfg.pet[tag] = val ? 1 : 0; scheduleSave(); });
      // 全局停留改动时同步刷新列表标注（单动作覆盖标注不动），不等整页重渲染
      const refreshDwellChips = () => {
        const [lo, hi] = globalDwellRange();
        scope.querySelectorAll('[data-dwell-chip]').forEach(el => {
          if (el.dataset && el.dataset.dwellOv) return;
          el.textContent = `停${lo}-${hi}s`;
        });
      };
      const commitGlobalTiming = () => {
        const minEl = scope.querySelector('#g-switch-min');
        const maxEl = scope.querySelector('#g-switch-max');
        const spdEl = scope.querySelector('#g-frame-speed');
        const lo = Math.max(1, Math.min(120, parseFloat(minEl?.value) || 8));
        const hi = Math.max(lo, Math.min(180, parseFloat(maxEl?.value) || Math.max(lo, 20)));
        const spd = Math.max(0.2, Math.min(4.0, parseFloat(spdEl?.value) || 1.0));
        PS.cfg.pet.switch_min = Number(lo.toFixed(1));
        PS.cfg.pet.switch_max = Number(hi.toFixed(1));
        PS.cfg.pet.frame_speed = Number(spd.toFixed(2));
        if (minEl) minEl.value = String(PS.cfg.pet.switch_min);
        if (maxEl) maxEl.value = String(PS.cfg.pet.switch_max);
        if (spdEl) spdEl.value = String(PS.cfg.pet.frame_speed.toFixed(1));
        refreshDwellChips();
        scheduleSave();
      };
      ['#g-switch-min', '#g-switch-max', '#g-frame-speed'].forEach(sel => {
        const el = scope.querySelector(sel);
        if (el) {
          el.addEventListener('change', commitGlobalTiming);
          // 输入过程中即跟随显示（不回写输入框、不抢焦点），失焦/回车再规范化保存
          if (sel !== '#g-frame-speed') el.addEventListener('input', () => {
            const minEl = scope.querySelector('#g-switch-min');
            const maxEl = scope.querySelector('#g-switch-max');
            const lo = Math.max(1, Math.min(120, parseFloat(minEl?.value) || 8));
            const hi = Math.max(lo, Math.min(180, parseFloat(maxEl?.value) || Math.max(lo, 20)));
            PS.cfg.pet.switch_min = Number(lo.toFixed(1));
            PS.cfg.pet.switch_max = Number(hi.toFixed(1));
            refreshDwellChips();
            scheduleSave();
          });
        }
      });
      const addBtn = scope.querySelector('#btn-add-action');
      if (addBtn) addBtn.addEventListener('click', () => openActionEditorModal(null));
      const calBtn = scope.querySelector('#btn-open-cal');
      if (calBtn) calBtn.addEventListener('click', () => bridge.openCalibrator(PS.activeChar.id));

      scope.querySelectorAll('[data-timing-act]').forEach(el => {
        el.addEventListener('click', () => openActionTimingModal(el.dataset.timingAct));
      });
      scope.querySelectorAll('[data-edit-act]').forEach(el => {
        el.addEventListener('click', () => {
          const meta = PS.activeChar.actionMap.get(el.dataset.editAct);
          if (meta) openActionEditorModal(meta);
        });
      });
      scope.querySelectorAll('[data-del-act]').forEach(el => {
        el.addEventListener('click', () => {
          const actId = el.dataset.delAct;
          const label = actionLabelFor(PS.activeChar, actId);
          openModalDialog({
            title: '删除动作',
            bodyHtml: `<p style="margin:0;font-size:13px">确定删除动作「<b>${esc(label)}</b>」吗？删除后绑定到它的触发事件也会一并解除。</p>`,
            footHtml: `
              <button type="button" class="btn ghost" id="del-cancel" autofocus>取消</button>
              <button type="button" class="btn danger" id="del-ok">确认删除</button>`,
            onMount(dlg) {
              dlg.querySelector('#del-cancel').addEventListener('click', () => dlg.close('cancel'));
              dlg.querySelector('#del-ok').addEventListener('click', async () => {
                try {
                  if (PS.activeChar.builtin && !PS.activeChar.hasOverride && PS.activeChar.raw) {
                    await bridge.saveCharacterManifest(PS.activeChar.id, JSON.parse(JSON.stringify(PS.activeChar.raw)));
                  }
                  await bridge.deleteCharacterAction(PS.activeChar.id, actId);
                  dlg.close('ok');
                  await reload();
                  await render();
                  toast('已删除动作');
                } catch (err) {
                  toast('删除失败：' + err);
                }
              });
            }
          });
        });
      });

      scope.querySelectorAll('input[data-loop]').forEach(el => {
        el.addEventListener('change', () => {
          const key = el.dataset.loop;
          // charState 必须用最新值：setActiveCharState 每次生成新对象，
          // 若不回写 charState，下一次勾选会基于旧 loop 把上一次勾选回滚
          const set = new Set(PS.charState.loop);
          if (el.checked) set.add(key); else set.delete(key);
          // 新动作可能不在 action_order 里，补进去再过滤，否则勾选被过滤掉无法启用
          const order = PS.charState.action_order.includes(key)
            ? PS.charState.action_order.slice()
            : [...PS.charState.action_order, key];
          const nextLoop = order.filter(k => set.has(k));
          if (!nextLoop.length) {
            el.checked = true; // 至少保留一个循环动作
            return;
          }
          PS.charState = setActiveCharState(PS.cfg, PS.activeChar, { loop: nextLoop, action_order: order });
          PS.cfg.pet.loop = PS.charState.loop.slice();
          PS.cfg.pet.action_order = PS.charState.action_order.slice();
          saveNow();
        });
      });
      const actList = scope.querySelector('#act-list');
      let dragEl = null;
      let hoverTimer = null, longTimer = null, hoverKey = null;
      const cancelHoverWait = () => {
        clearTimeout(hoverTimer); hoverTimer = null;
        clearTimeout(longTimer); longTimer = null;
      };
      const startHover = key => {
        if (dragEl) return;
        clearTimeout(hoverTimer);
        hoverTimer = setTimeout(() => {
          hoverTimer = null;
          if (dragEl) return;
          hoverKey = key;
          bridge.emit('panel-cmd', { cmd: 'preview-hover', action: key });
        }, HOVER_PREVIEW_DELAY);
      };
      const endHover = () => {
        cancelHoverWait();
        if (hoverKey) { hoverKey = null; bridge.emit('panel-cmd', { cmd: 'preview-end' }); }
      };
      PS.endHoverPreview = endHover;

      scope.querySelectorAll('[data-preview]').forEach(el => {
        el.addEventListener('click', () => {
          cancelHoverWait();
          hoverKey = null;
          bridge.emit('panel-cmd', { cmd: 'preview', action: el.dataset.preview });
        });
      });
      // 停留预览：悬停动作项达到停留阈值后桌宠实时预览该动作，移开列表恢复；触屏长按等价
      if (actList) {
        actList.querySelectorAll('.list-item').forEach(item => {
          item.addEventListener('mouseenter', () => startHover(item.dataset.key));
          item.addEventListener('mouseleave', () => { clearTimeout(hoverTimer); hoverTimer = null; });
          item.addEventListener('pointerdown', ev => {
            if (ev.pointerType === 'mouse') return;
            if (ev.target.closest('input,button,.grip')) return;
            clearTimeout(longTimer);
            longTimer = setTimeout(() => {
              longTimer = null;
              if (dragEl) return;
              hoverKey = item.dataset.key;
              bridge.emit('panel-cmd', { cmd: 'preview-hover', action: hoverKey });
            }, 350);
          });
          item.addEventListener('pointerup', ev => {
            if (ev.pointerType === 'mouse') return;
            endHover();
          });
          item.addEventListener('pointercancel', endHover);
        });
        actList.addEventListener('mouseleave', endHover);
        actList.addEventListener('scroll', endHover, { passive: true });
      }
      const list = actList;
      if (!list) return;
      const items = () => Array.from(list.querySelectorAll('.list-item'));
      const onMove = ev => {
        if (!dragEl) return;
        ev.preventDefault();
        const y = ev.clientY;
        let before = null;
        for (const el of items()) {
          if (el === dragEl) continue;
          const r = el.getBoundingClientRect();
          if (y < r.top + r.height / 2) { before = el; break; }
        }
        if (before) {
          if (before !== dragEl.nextSibling) list.insertBefore(dragEl, before);
        } else if (list.lastElementChild !== dragEl) {
          list.appendChild(dragEl);
        }
      };
      const onUp = () => {
        if (!dragEl) return;
        dragEl.classList.remove('dragging');
        dragEl = null;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        const order = items().map(el => el.dataset.key);
        const set = new Set(PS.charState.loop);
        const loop = order.filter(k => set.has(k));
        PS.charState = setActiveCharState(PS.cfg, PS.activeChar, { action_order: order, loop });
        PS.cfg.pet.action_order = PS.charState.action_order.slice();
        PS.cfg.pet.loop = PS.charState.loop.slice();
        save();
      };
      list.querySelectorAll('.list-item').forEach(item => {
        const grip = item.querySelector('.grip') || item;
        grip.addEventListener('pointerdown', ev => {
          if (ev.button !== 0) return;
          endHover();
          dragEl = item;
          item.classList.add('dragging');
          window.addEventListener('pointermove', onMove, { passive: false });
          window.addEventListener('pointerup', onUp);
          window.addEventListener('pointercancel', onUp);
          ev.preventDefault();
        });
      });
    }
  };
}

