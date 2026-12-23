// 设置面板：圆环快捷菜单配置
import { bridge } from '../bridge.js';
import { PS, esc, askText, toast, scheduleSave, saveNow, render, bindSwitches , switchHtml } from './store.js';

// ---------------- 圆环快捷菜单 ----------------
export function renderRing() {
  const KIND_LABEL = { file: '文件', dir: '文件夹', url: '网址' };
  return {
    html() {
      const list = PS.cfg.ring || [];
      const rows = list.length ? list.map((it, i) => `
        <div class="row">
          <div class="grow">
            <div class="label">${esc(it.name || it.path)}</div>
            <div class="desc">${esc(KIND_LABEL[it.kind] || '文件')} · ${esc(it.path)}</div>
          </div>
          <button class="icon-btn" data-rename="${i}" title="自定义名称">✎</button>
          <button class="icon-btn" data-del="${i}" title="删除">✕</button>
        </div>`).join('') : '<div class="hint">还没有快捷方式。点下面的按钮添加，按住桌宠后在圆环里选中即可打开。</div>';
      return `
      <div class="section setting-group" id="ring-section">
        <div class="section-title">圆环快捷菜单</div>
        <div class="row"><div class="grow"><div class="label">按住出现圆环菜单</div><div class="desc">按住角色约 0.35 秒出现圆环，拖到扇区松手即打开；拖到中心或「添加」回到本处</div></div>${switchHtml(!!PS.cfg.pet.ring_menu, 'ring_menu')}</div>
        ${rows}
        <div class="btn-row">
          <button class="btn" id="ring-add-file">＋ 文件</button>
          <button class="btn" id="ring-add-dir">＋ 文件夹</button>
          <button class="btn" id="ring-add-url">＋ 网址</button>
        </div>
        <div class="hint">最多 7 个快捷方式，另有一个「添加」扇区。</div>
      </div>`;
    },
    bind(scope) {
      bindSwitches(scope, (tag, val) => {
        PS.cfg.pet[tag] = val ? 1 : 0;
        scheduleSave();
      });
      const add = async (kind) => {
        if ((PS.cfg.ring || []).length >= 7) {
          toast('最多 7 个快捷方式');
          return;
        }
        let path = '';
        let name = '';
        if (kind === 'url') {
          const v = await askText({
            title: '添加快捷网址',
            label: '网址（支持 https:// 、直接写域名也行）',
            placeholder: 'https://example.com',
            value: 'https://'
          });
          if (!v || !v.trim()) return;
          path = v.trim();
          if (!/^[a-z][a-z0-9+.-]*:/i.test(path)) path = 'https://' + path;
          // 只填了 "https://" 这种空壳地址时不要造出一条没有名字的空快捷方式
          let parsedUrl = null;
          try { parsedUrl = new URL(path); } catch (_) { parsedUrl = null; }
          if (!parsedUrl || !['http:', 'https:'].includes(parsedUrl.protocol) || !parsedUrl.hostname) {
            toast('网址不完整，需要填上有效域名');
            return;
          }
          name = parsedUrl.hostname || '网址';
        } else {
          const picked = await bridge.pickPath(kind);
          if (!picked) return;
          path = picked;
          name = picked.replace(/^.*[\\/]/, '');
        }
        const customName = await askText({
          title: '自定义显示名称',
          label: '圆环扇区上显示的名称（留空则使用默认名）',
          placeholder: name || '快捷方式',
          value: name || ''
        });
        if (customName === null) return;
        const finalName = customName.trim() || name;
        if (!PS.cfg.ring) PS.cfg.ring = [];
        if (PS.cfg.ring.length >= 7) {
          toast('最多 7 个快捷方式');
          return;
        }
        // 路径/名称剔除控制字符（含换行），防写坏 ini（S13，serialize 另有转义兜底）
        PS.cfg.ring.push({
          kind,
          path: path.replace(/[\u0000-\u001f\u007f]/g, ''),
          name: finalName.replace(/[\u0000-\u001f\u007f]/g, '')
        });
        await saveNow({ ring: true });
        render();
      };
      scope.querySelector('#ring-add-file').addEventListener('click', () => add('file'));
      scope.querySelector('#ring-add-dir').addEventListener('click', () => add('dir'));
      scope.querySelector('#ring-add-url').addEventListener('click', () => add('url'));
      scope.querySelectorAll('[data-rename]').forEach(btn => {
        btn.addEventListener('click', async () => {
          const i = Number(btn.dataset.rename);
          const item = PS.cfg.ring && PS.cfg.ring[i];
          if (!item) return;
          const next = await askText({
            title: '修改快捷方式名称',
            label: `路径：${item.path}`,
            placeholder: '输入圆环上显示的自定义名称',
            value: item.name || ''
          });
          if (next === null) return;
          const clean = next.replace(/[\u0000-\u001f\u007f]/g, '').trim();
          item.name = clean || (item.kind === 'url'
            ? item.path.replace(/^https?:\/\//i, '').replace(/\/.*$/, '')
            : item.path.replace(/^.*[\\/]/, '')) || item.path;
          await saveNow({ ring: true });
          render();
        });
      });
      scope.querySelectorAll('[data-del]').forEach(btn => {
        btn.addEventListener('click', async () => {
          const i = Number(btn.dataset.del);
          PS.cfg.ring.splice(i, 1);
          await saveNow({ ring: true });
          render();
        });
      });
    }
  };
}

