/* global document, window, URLSearchParams, setTimeout, clearTimeout */
(() => {
  const q = new URLSearchParams(window.location.search);
  const D = window.LC_DATA;
  const VR = window.LC_REL_VIEWS;
  const VT = window.LC_THEME_VIEWS;

  const initialRole = q.get('role') || 'dev';
  const S = {
    view: q.get('view') || 'release',
    role: initialRole,
    theme: q.get('theme') || 'dark',
    tab: q.get('tab') || (initialRole === 'dev' ? 'test' : 'local'),
    modal: q.get('modal') || null,
    prompt: q.get('prompt') === '1',
    selected: [],
    deleteIds: [],
    switchId: '',
    publishMode: 'new',
    publishTarget: 'prod',
    serverEnv: 'prod',
    certMode: '',
    shot: q.get('shot') === '1',
  };

  if (S.modal === 'delete') {
    const envKey = S.role === 'dev' ? (S.tab === 'prod' ? 'prod' : 'test') : S.role;
    S.selected = D.envs[envKey].packages
      .filter((p) => p.id !== D.envs[envKey].current && p.status !== 'deleted')
      .slice(0, 2)
      .map((p) => p.id);
    S.deleteIds = [...S.selected];
  }
  if (S.modal === 'switch') {
    const envKey = S.role === 'dev' ? (S.tab === 'prod' ? 'prod' : 'test') : S.role;
    S.switchId = D.envs[envKey].prev;
  }

  window.LC_RENDER_OVERLAY = () => (S.modal === 'event' ? VT.eventModal(S) : VR.renderOverlay(S, D));

  function render() {
    document.documentElement.classList.toggle('dark', S.theme === 'dark');
    document.body.classList.toggle('shot', S.shot);
    const app = document.getElementById('app');
    if (S.view === 'theme') {
      app.innerHTML =
        VT.themeBoard(S) +
        (S.modal === 'event' ? `<div style="position:fixed;inset:0;z-index:300">${VT.eventModal(S)}</div>` : '');
    } else if (S.view === 'formdesigner') {
      app.innerHTML = VT.formDesigner(S, { shellWindow: shellRaw });
    } else {
      app.innerHTML = VR.releaseApp(S, D);
    }
    syncProtoBar();
  }

  function shellRaw(title, iconText, body, prompt) {
    const updateBar = prompt
      ? `<div class="update-bar"><div class="u-icon">↻</div><div class="grow"><div class="u-title">新版本发布，请刷新</div><div class="subline">当前页面仍是旧版本代码 · 刷新前请确认当前表单已保存</div></div><button class="btn primary" data-act="do-refresh">刷新</button><button class="modal-close" data-act="snooze-prompt">✕</button></div>`
      : '';
    return `<div class="stage"><div class="desktop-shell">
      <div class="app-window">
        <div class="win-titlebar"><div class="win-title"><span class="win-icon">${iconText}</span><span>${title}</span></div><div class="win-controls"><span>${VR.WIN_ICONS.refresh}</span><span>${VR.WIN_ICONS.min}</span><span>${VR.WIN_ICONS.max}</span><span>${VR.WIN_ICONS.close}</span></div></div>
        <div class="win-body">${body}</div>
      </div>
      <div class="taskbar"><span class="brand-mark">L</span><span class="muted" style="font-size:12px">LingCraft OA</span><div class="task-item">${title}</div><div class="grow"></div><span class="muted" style="font-size:12px">16:42</span><span class="text-2" style="font-size:12px">admin</span></div>
      ${updateBar}${window.LC_RENDER_OVERLAY()}
    </div></div>`;
  }

  function syncProtoBar() {
    document.querySelectorAll('.proto-bar [data-sync]').forEach((el) => {
      const key = el.getAttribute('data-sync');
      const val = el.getAttribute('data-val');
      const active = S[key] === val || (key === 'modal' && S.modal === val);
      el.classList.toggle('primary', active);
      el.classList.toggle('plain-primary', !active);
    });
    const roleGroup = document.getElementById('role-controls');
    if (roleGroup) roleGroup.style.display = S.view === 'release' ? 'inline-flex' : 'none';
  }

  let toastTimer = null;
  function toast(msg) {
    let t = document.getElementById('proto-toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'proto-toast';
      t.style.cssText =
        'position:fixed;top:14px;left:50%;transform:translateX(-50%);z-index:9999;padding:10px 18px;border-radius:8px;border:1px solid var(--lc-signal);background:var(--lc-surface-raised);color:var(--lc-text);box-shadow:var(--lc-shadow-pop);font-weight:600;font-size:13px';
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      t.style.display = 'none';
    }, 3200);
  }

  document.addEventListener('click', (e) => {
    if (e.target.classList && e.target.classList.contains('overlay')) {
      S.modal = null;
      render();
      return;
    }
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const act = el.getAttribute('data-act');
    const ds = el.dataset;
    const curEnvKey = S.role === 'dev' ? (S.tab === 'prod' ? 'prod' : 'test') : S.role;

    if (act === 'toast') return toast(ds.msg || '操作已完成');
    if (act === 'view') {
      S.view = ds.val;
      S.modal = null;
      return render();
    }
    if (act === 'role') {
      S.role = ds.val;
      S.view = 'release';
      S.tab = S.role === 'dev' ? 'test' : 'local';
      S.modal = null;
      S.selected = [];
      return render();
    }
    if (act === 'theme') {
      S.theme = ds.val;
      return render();
    }
    if (act === 'proto-modal') {
      S.modal = ds.val;
      if (ds.val === 'event') {
        S.view = 'formdesigner';
      }
      if (ds.val === 'delete') {
        const env = D.envs[curEnvKey];
        S.deleteIds = env.packages
          .filter((p) => p.id !== env.current && p.status !== 'deleted')
          .slice(0, 2)
          .map((p) => p.id);
        S.selected = [...S.deleteIds];
      }
      return render();
    }
    if (act === 'close-modal') {
      S.modal = null;
      render();
      if (ds.toastAfter) toast(ds.toastAfter);
      return;
    }
    if (act === 'tab') {
      S.tab = ds.tab;
      S.selected = [];
      return render();
    }
    if (act === 'cert-mode') {
      S.certMode = ds.mode;
      return render();
    }
    if (act === 'server-env') {
      S.serverEnv = ds.env;
      S.certMode = '';
      return render();
    }
    if (act === 'open-publish') {
      S.publishMode = 'new';
      S.publishTarget = S.tab === 'prod' ? 'prod' : 'test';
      S.modal = 'publish';
      return render();
    }
    if (act === 'open-publish-existing') {
      S.publishMode = 'existing';
      S.publishTarget = S.tab === 'prod' ? 'prod' : 'prod';
      S.modal = 'publish';
      return render();
    }
    if (act === 'pub-mode') {
      S.publishMode = ds.mode;
      return render();
    }
    if (act === 'pub-target') {
      S.publishTarget = ds.target;
      return render();
    }
    if (act === 'start-publish') {
      S.modal = 'publishRunning';
      return render();
    }
    if (act === 'finish-publish-sim') {
      const env = D.envs[S.role === 'dev' && S.tab === 'prod' ? 'prod' : 'test'];
      const prev = env.current;
      const id = '20261222-164215-9f20d8c';
      if (!env.packages.some((p) => p.id === id)) {
        env.packages.unshift({
          id,
          label: '组织性能优化与主题对比度修复',
          git: '9f20d8c',
          branch: 'feat/lingcraft-oa-v1',
          dirty: false,
          builtAt: '2026-12-22 16:42:15',
          action: '新版本发布',
          time: '2026-12-22 16:42:52',
          by: 'admin',
          size: '118.5 MB',
          delta: '14.9 MB',
          sha: 'b17e02cc…99a4',
          status: 'running',
        });
      }
      env.packages.forEach((p) => {
        p.status = p.id === id ? 'running' : p.status === 'deleted' ? 'deleted' : 'ready';
      });
      env.current = id;
      env.prev = prev;
      S.modal = null;
      S.prompt = true;
      render();
      return toast('发布完成！底部已出现「新版本发布，请刷新」提示（点击刷新按钮可模拟整页刷新）');
    }
    if (act === 'open-switch') {
      S.switchId = ds.id;
      S.modal = 'switch';
      return render();
    }
    if (act === 'open-switch-first') {
      const env = D.envs[curEnvKey];
      S.switchId = env.prev || (env.packages.find((p) => p.id !== env.current && p.status !== 'deleted') || {}).id;
      S.modal = 'switch';
      return render();
    }
    if (act === 'confirm-switch') {
      const env = D.envs[ds.env];
      env.prev = env.current;
      env.current = ds.id;
      env.packages.forEach((p) => {
        if (p.status !== 'deleted') p.status = p.id === ds.id ? 'running' : 'ready';
      });
      S.modal = null;
      S.prompt = true;
      render();
      return toast('版本切换成功：仅程序版本已切换，数据库未自动回滚；各端已收到刷新提示');
    }
    if (act === 'check-row') {
      const cb = el;
      const id = ds.id;
      S.selected = cb.checked ? [...new Set([...S.selected, id])] : S.selected.filter((x) => x !== id);
      return render();
    }
    if (act === 'open-delete-one') {
      S.deleteIds = [ds.id];
      S.modal = 'delete';
      return render();
    }
    if (act === 'open-delete-batch') {
      S.deleteIds = [...S.selected];
      S.modal = 'delete';
      return render();
    }
    if (act === 'confirm-delete') {
      const env = D.envs[curEnvKey];
      const ids = S.deleteIds.length ? S.deleteIds : S.selected;
      env.packages.forEach((p) => {
        if (ids.includes(p.id) && p.id !== env.current) p.status = 'deleted';
      });
      S.selected = [];
      S.deleteIds = [];
      S.modal = null;
      render();
      return toast('已物理删除服务器版本目录；历史台账保留并标记「包已物理删除」');
    }
    if (act === 'open-detail') {
      S.modal = 'detail';
      return render();
    }
    if (act === 'open-restore') {
      S.modal = 'restoreDb';
      return render();
    }
    if (act === 'open-event') {
      S.modal = 'event';
      return render();
    }
    if (act === 'do-refresh') {
      S.prompt = false;
      render();
      return toast('已携带 _v=<新releaseId> 参数绕过浏览器缓存整页刷新（演示），登录状态保持');
    }
    if (act === 'snooze-prompt') {
      S.prompt = false;
      render();
      return toast('已收起提示，10 分钟后若仍未刷新将再次提醒');
    }
  });

  render();
})();
