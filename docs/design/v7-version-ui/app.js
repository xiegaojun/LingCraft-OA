/* 原型壳、URL 状态、事件委派、工具条/切换栏与检查结果模拟 */
(function () {
  'use strict';

  const ICONS = {
    chevronLeft: '<path d="M14 6l-6 6 6 6"/>',
    chevronRight: '<path d="M10 6l6 6-6 6"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M15 5V4a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h1"/>',
    check: '<path d="M20 6L9 17l-5-5"/>',
    checkCircle: '<circle cx="12" cy="12" r="9"/><path d="M8 12l3 3 5-6"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 8h.01"/>',
    alert: '<path d="M12 3L2 20h20L12 3z"/><path d="M12 9v5"/><path d="M12 17h.01"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2 5.3"/><path d="M20 5v6h-6"/>',
    arrowUpCircle: '<circle cx="12" cy="12" r="9"/><path d="M12 16V8"/><path d="M8 12l4-4 4 4"/>',
    target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/><path d="M12 1v3M12 20v3M1 12h3M20 12h3"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    minimize: '<path d="M5 12h14"/>',
    maximize: '<rect x="5" y="5" width="14" height="14" rx="1"/>',
    rocket: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z"/><path d="M4 7.5l8 4.5 8-4.5"/><path d="M12 12v9"/>',
    settings: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
  };

  function icon(name, size) {
    const s = size || 14;
    const body = ICONS[name] || ICONS.info;
    return `<svg viewBox="0 0 24 24" width="${s}" height="${s}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  window.LC_UI = { icon, esc };

  const VARIANTS = ['A', 'B', 'C'];
  const TITLES = {
    release: {
      A: '版本主标题强化',
      B: '版本号 + releaseId 双徽章',
      C: '当前运行版本摘要条',
    },
    settings: {
      A: '独立「版本与更新」卡片',
      B: '头部右侧版本信息区',
      C: '底部「关于」分割栏',
    },
  };
  const CHECK_VALUES = ['idle', 'latest', 'new', 'error'];

  let S = null;
  let checkTimer = null;
  let checkSeq = 0;
  let toastTimer = null;
  let locateTimer = null;

  function readStateFromUrl() {
    const q = new URLSearchParams(window.location.search);
    const page = q.get('page') === 'settings' ? 'settings' : 'release';
    const rawV = String(q.get('variant') || 'A').toUpperCase();
    const variant = VARIANTS.includes(rawV) ? rawV : 'A';
    const theme = q.get('theme') === 'light' ? 'light' : 'dark';
    const dialogOpen = page === 'release' && q.get('dialog') === 'publish';
    const rawCheck = q.get('check');
    const hasCheck = CHECK_VALUES.includes(rawCheck);
    const checkSim = hasCheck ? rawCheck : 'idle';
    return {
      page,
      variant,
      theme,
      dialogOpen,
      publishMode: 'new',
      publishTarget: page === 'release' ? 'test' : 'test',
      pubVersion: window.LC_RELEASE_VIEW.DEFAULT_VERSION,
      remark: '',
      existingSelected: '20261229-094512-84e1c20',
      keyword: '',
      statusFilter: 'all',
      selected: [],
      releaseTab: 'test',
      refreshing: false,
      locatedCurrent: false,
      maximized: false,
      sortBy: 'default',
      viewMode: 'large',
      todoWidget: true,
      checkSim,
      checkDisplay: checkSim,
      checking: false,
    };
  }

  function writeUrl() {
    try {
      const u = new URL(window.location.href);
      u.searchParams.set('page', S.page);
      u.searchParams.set('variant', S.variant);
      u.searchParams.set('theme', S.theme);
      if (S.page === 'release' && S.dialogOpen) {
        u.searchParams.set('dialog', 'publish');
      } else {
        u.searchParams.delete('dialog');
      }
      if (S.page === 'settings') {
        u.searchParams.set('check', S.checkSim);
      } else {
        u.searchParams.delete('check');
      }
      window.history.replaceState(null, '', u.toString());
    } catch (_err) {
      // file:// 受限浏览器忽略 URL 同步，不影响原型交互
    }
  }

  function toast(msg) {
    const el = document.getElementById('proto-toast');
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.hidden = true;
    }, 2600);
  }

  function toolbarHtml() {
    const pageGroup = `<div class="proto-group" role="group" aria-label="原型页面切换">
      <button type="button" class="proto-btn ${S.page === 'release' ? 'is-on' : ''}" data-proto="page" data-value="release">发布管理</button>
      <button type="button" class="proto-btn ${S.page === 'settings' ? 'is-on' : ''}" data-proto="page" data-value="settings">设置</button>
    </div>`;
    const dialogBtn =
      S.page === 'release'
        ? `<button type="button" class="proto-btn proto-btn-standalone" data-proto="toggle-dialog">${S.dialogOpen ? '关闭发布弹窗' : '打开发布弹窗'}</button>`
        : '';
    const themeGroup = `<div class="proto-group" role="group" aria-label="深浅主题切换">
      <button type="button" class="proto-btn ${S.theme === 'dark' ? 'is-on' : ''}" data-proto="theme" data-value="dark">深色</button>
      <button type="button" class="proto-btn ${S.theme === 'light' ? 'is-on' : ''}" data-proto="theme" data-value="light">浅色</button>
    </div>`;
    const checkGroup =
      S.page === 'settings'
        ? `<span class="proto-sep"></span>
          <span class="proto-muted">模拟结果</span>
          <div class="proto-group" role="group" aria-label="模拟检查结果">
            <button type="button" class="proto-btn ${S.checkSim === 'idle' ? 'is-on' : ''}" data-proto="check" data-value="idle">未检查</button>
            <button type="button" class="proto-btn ${S.checkSim === 'latest' ? 'is-on' : ''}" data-proto="check" data-value="latest">已是最新</button>
            <button type="button" class="proto-btn ${S.checkSim === 'new' ? 'is-on' : ''}" data-proto="check" data-value="new">发现新版本</button>
            <button type="button" class="proto-btn ${S.checkSim === 'error' ? 'is-on' : ''}" data-proto="check" data-value="error">检查失败</button>
          </div>`
        : '';
    return `<header class="proto-toolbar" aria-label="原型控制工具条">
      <span class="proto-tag"><i aria-hidden="true"></i>PROTOTYPE · 设计确认稿</span>
      <span class="proto-sep"></span>
      ${pageGroup}
      ${dialogBtn}
      <span class="proto-sep"></span>
      ${themeGroup}
      ${checkGroup}
    </header>`;
  }

  function dockHtml() {
    const label = `${S.page === 'release' ? '发布管理' : '设置'} · ${S.variant}（${TITLES[S.page][S.variant]}）`;
    return `<nav class="proto-dock" aria-label="方案循环切换">
      <button type="button" class="proto-dock-arrow" data-proto="prev" aria-label="上一方案" title="上一方案（←）">${icon('chevronLeft', 16)}</button>
      <div class="proto-dock-label" data-testid="variant-label">${esc(label)}</div>
      <button type="button" class="proto-dock-arrow" data-proto="next" aria-label="下一方案" title="下一方案（→）">${icon('chevronRight', 16)}</button>
      <span class="proto-dock-kbd">← →</span>
    </nav>`;
  }

  function windowShellHtml(viewHtml) {
    const winTitle = S.page === 'release' ? '发布管理' : '设置';
    const winIcon = S.page === 'release' ? icon('rocket', 14) : icon('settings', 14);
    return `<div class="desktop-shell">
      <section class="app-window ${S.maximized ? 'is-maximized' : ''}" aria-label="${winTitle}窗口">
        <div class="app-window-titlebar">
          <span class="app-window-icon">${winIcon}</span>
          <div class="app-window-title">${winTitle}</div>
          <div class="app-window-actions">
            <button type="button" class="app-window-action" data-act="proto-tip" data-msg="原型预览窗口不支持最小化" aria-label="最小化窗口" title="最小化">${icon('minimize', 14)}</button>
            <button type="button" class="app-window-action" data-act="toggle-maximize" aria-label="${S.maximized ? '还原窗口' : '最大化窗口'}" title="${S.maximized ? '还原窗口' : '最大化窗口（验证自适应）'}">${icon('maximize', 13)}</button>
            <button type="button" class="app-window-action is-close" data-act="proto-tip" data-msg="原型窗口保持打开，请使用右上角工具条或底部切换栏切换页面" aria-label="关闭窗口" title="关闭">${icon('close', 14)}</button>
          </div>
        </div>
        <div class="app-window-body"><div class="app-window-tab-panel" id="view-mount">${viewHtml}</div></div>
      </section>
      <footer class="desktop-taskbar">
        <span class="taskbar-brand" title="LingCraft-OA">LC</span>
        <span class="taskbar-app">${winIcon}<span>${winTitle}</span></span>
        <span class="taskbar-spacer"></span>
        <span class="taskbar-meta">admin</span>
        <span class="taskbar-meta mono">11:58</span>
      </footer>
    </div>`;
  }

  function renderApp() {
    clearTimeout(locateTimer);
    document.documentElement.classList.toggle('dark', S.theme === 'dark');
    const viewHtml = S.page === 'release' ? window.LC_RELEASE_VIEW.render(S) : window.LC_SETTINGS_VIEW.render(S);
    document.getElementById('app-root').innerHTML = toolbarHtml() + windowShellHtml(viewHtml) + dockHtml();
    syncSelectAll();
  }

  function syncToolbarOnly() {
    document.querySelectorAll('[data-proto="check"]').forEach((btn) => {
      btn.classList.toggle('is-on', btn.getAttribute('data-value') === S.checkSim);
    });
  }

  function refreshReleaseTable() {
    if (S.page !== 'release') return;
    const tbody = document.querySelector('[data-role="release-tbody"]');
    if (tbody) tbody.innerHTML = window.LC_RELEASE_VIEW.tbodyHtml(S);
    const filtered = window.LC_RELEASE_VIEW.filteredVersions(S);
    const countLabel = document.querySelector('[data-role="table-count"]');
    if (countLabel) {
      countLabel.textContent = `共 ${filtered.length} 个版本包 · 版本号用于阅读识别，releaseId 为不可变唯一标识`;
    }
    const selCount = document.querySelector('[data-role="selected-count"]');
    if (selCount) selCount.textContent = String(S.selected.length);
    const batchBtn = document.querySelector('[data-role="batch-delete-btn"]');
    if (batchBtn) batchBtn.disabled = S.selected.length === 0;
    syncSelectAll();
  }

  function syncSelectAll() {
    const allBox = document.querySelector('th input[data-act="toggle-all"]');
    if (!allBox || !window.LC_RELEASE_VIEW) return;
    const selectable = window.LC_RELEASE_VIEW.filteredVersions(S).filter((v) => !v.isCurrent && !v.packageDeleted);
    const selectedCount = selectable.filter((v) => S.selected.includes(v.id)).length;
    allBox.checked = selectable.length > 0 && selectedCount === selectable.length;
    allBox.indeterminate = selectedCount > 0 && selectedCount < selectable.length;
  }

  function updateVersionFieldUI() {
    if (!S.dialogOpen) return;
    const view = window.LC_RELEASE_VIEW;
    document.querySelectorAll('[data-ver-feedback]').forEach((el) => {
      el.innerHTML = view.versionFeedbackHtml(S);
    });
    const chip = document.querySelector('[data-ver-state-chip]');
    if (chip) chip.innerHTML = view.versionChipHtml(S);
    const group = document.querySelector('[data-ver-group]');
    if (group) group.classList.toggle('is-invalid', !view.validateVersion(S.pubVersion).ok);
  }

  function updateCheckUI() {
    if (S.page !== 'settings' || !window.LC_SETTINGS_VIEW) return;
    const mode = S.variant === 'A' ? 'card' : 'inline';
    document.querySelectorAll('[data-check-slot]').forEach((slot) => {
      slot.innerHTML = window.LC_SETTINGS_VIEW.checkStatusHtml(S, mode);
    });
    document.querySelectorAll('[data-role="check-main-btn"]').forEach((btn) => {
      btn.disabled = S.checking;
      btn.innerHTML = window.LC_SETTINGS_VIEW.mainButtonInner(S);
    });
    syncToolbarOnly();
  }

  function clearCheckTimer() {
    if (checkTimer) {
      clearTimeout(checkTimer);
      checkTimer = null;
    }
    checkSeq += 1;
  }

  function runCheckSimulation(target) {
    clearCheckTimer();
    const seq = checkSeq;
    S.checking = true;
    updateCheckUI();
    checkTimer = setTimeout(() => {
      if (seq !== checkSeq) return;
      checkTimer = null;
      S.checking = false;
      S.checkDisplay = target;
      updateCheckUI();
    }, 600);
  }

  function openDialog(mode) {
    clearTimeout(locateTimer);
    S.publishMode = mode === 'existing' ? 'existing' : 'new';
    if (S.publishMode === 'new') S.pubVersion = window.LC_RELEASE_VIEW.DEFAULT_VERSION;
    if (!S.publishTarget) S.publishTarget = 'test';
    S.dialogOpen = true;
    writeUrl();
    renderApp();
  }

  function closeDialog() {
    S.dialogOpen = false;
    writeUrl();
    renderApp();
  }

  function cycleVariant(step) {
    const idx = VARIANTS.indexOf(S.variant);
    S.variant = VARIANTS[(idx + step + VARIANTS.length) % VARIANTS.length];
    writeUrl();
    renderApp();
  }

  function setPage(page) {
    if (S.page === page) return;
    clearCheckTimer();
    S.checking = false;
    S.dialogOpen = false;
    S.page = page;
    writeUrl();
    renderApp();
  }

  function setTheme(theme) {
    S.theme = theme === 'light' ? 'light' : 'dark';
    writeUrl();
    renderApp();
  }

  function copyText(text, btn) {
    const done = () => {
      toast(`已复制 releaseId：${text}`);
      if (btn && btn.isConnected) {
        const old = btn.innerHTML;
        btn.classList.add('is-copied');
        btn.innerHTML = icon('check', 14);
        setTimeout(() => {
          if (btn.isConnected) {
            btn.classList.remove('is-copied');
            btn.innerHTML = old;
          }
        }, 1400);
      }
    };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text, done));
        return;
      }
    } catch (_e) {
      // 继续走回退复制
    }
    fallbackCopy(text, done);
  }

  function fallbackCopy(text, done) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    } catch (_e) {
      // 忽略剪贴板权限异常，仅提示
    }
    done();
  }

  function handleProto(proto, el) {
    const val = el.getAttribute('data-value');
    if (proto === 'page') return setPage(val);
    if (proto === 'theme') return setTheme(val);
    if (proto === 'toggle-dialog') {
      if (S.dialogOpen) return closeDialog();
      return openDialog('new');
    }
    if (proto === 'prev') return cycleVariant(-1);
    if (proto === 'next') return cycleVariant(1);
    if (proto === 'check') {
      S.checkSim = val;
      writeUrl();
      if (val === 'idle') {
        clearCheckTimer();
        S.checking = false;
        S.checkDisplay = 'idle';
        updateCheckUI();
      } else {
        runCheckSimulation(val);
      }
    }
  }

  function handleAction(act, el, e) {
    switch (act) {
      case 'proto-tip':
        toast(el.getAttribute('data-msg') || '原型提示');
        break;
      case 'toggle-maximize':
        S.maximized = !S.maximized;
        renderApp();
        break;
      case 'open-publish':
        openDialog(el.getAttribute('data-mode'));
        break;
      case 'close-dialog':
        closeDialog();
        break;
      case 'pub-mode': {
        const mode = el.getAttribute('data-mode') === 'existing' ? 'existing' : 'new';
        if (mode !== S.publishMode) {
          S.publishMode = mode;
          renderApp();
        }
        break;
      }
      case 'pub-target':
        S.publishTarget = el.getAttribute('data-target') === 'prod' ? 'prod' : 'test';
        renderApp();
        break;
      case 'promote-select':
        S.existingSelected = el.getAttribute('data-id');
        renderApp();
        break;
      case 'reset-version': {
        S.pubVersion = window.LC_RELEASE_VIEW.DEFAULT_VERSION;
        const input = document.getElementById('pub-version-input');
        if (input) {
          input.value = S.pubVersion;
          input.focus();
          try {
            input.setSelectionRange(input.value.length, input.value.length);
          } catch (_e) {
            // ignore
          }
        }
        updateVersionFieldUI();
        break;
      }
      case 'submit-publish':
        if (S.publishMode === 'new') {
          const r = window.LC_RELEASE_VIEW.validateVersion(S.pubVersion);
          if (!r.ok) {
            toast(`无法发布：${r.msg}`);
            const input = document.getElementById('pub-version-input');
            if (input) input.focus();
            return;
          }
          const ver = String(S.pubVersion).trim();
          closeDialog();
          toast(
            `原型模拟：已发起 v${ver} 构建发布（releaseId 构建时唯一生成，版本号写入 release-meta.json 与 version.json）`,
          );
        } else {
          closeDialog();
          toast('原型模拟：已发起跨机转推任务（版本号与 releaseId 均随原包元数据保持不变）');
        }
        break;
      case 'release-tab': {
        const tab = el.getAttribute('data-tab');
        if (tab === 'test') {
          S.releaseTab = 'test';
          renderApp();
        } else {
          toast('原型聚焦「测试环境」版本列表的版本号设计，其他页签结构保持不变');
        }
        break;
      }
      case 'row-check': {
        const id = el.getAttribute('data-id');
        const checked = Boolean(el.checked);
        if (checked && !S.selected.includes(id)) S.selected.push(id);
        if (!checked) S.selected = S.selected.filter((x) => x !== id);
        refreshReleaseTable();
        break;
      }
      case 'toggle-all': {
        const selectable = window.LC_RELEASE_VIEW.filteredVersions(S)
          .filter((v) => !v.isCurrent && !v.packageDeleted)
          .map((v) => v.id);
        S.selected = el.checked ? selectable : [];
        refreshReleaseTable();
        break;
      }
      case 'batch-delete':
        if (S.selected.length) {
          toast(`原型提示：批量物理删除 ${S.selected.length} 个已勾选版本包（版本号记录仅随包台账清理）`);
          S.selected = [];
          refreshReleaseTable();
        }
        break;
      case 'refresh-release': {
        S.refreshing = true;
        const btn = el;
        btn.disabled = true;
        btn.textContent = '刷新中…';
        setTimeout(() => {
          S.refreshing = false;
          if (S.page !== 'release' || !btn.isConnected) return;
          btn.disabled = false;
          btn.textContent = '刷新状态';
          toast('版本列表、运行状态与磁盘指标已刷新');
        }, 500);
        break;
      }
      case 'row-switch': {
        const row = window.LC_RELEASE_VIEW.VERSIONS.find((v) => v.id === el.getAttribute('data-id'));
        if (row) {
          toast(`原型提示：切换运行指针到 releaseId ${row.id} · 版本号 ${row.version || '—'}（版本号随包元数据切换）`);
        }
        break;
      }
      case 'row-delete':
        toast(`原型提示：物理删除不可变版本包 ${el.getAttribute('data-id')}（releaseId 唯一，不受同名版本号影响）`);
        break;
      case 'row-detail': {
        const row = window.LC_RELEASE_VIEW.VERSIONS.find((v) => v.id === el.getAttribute('data-id'));
        if (row) {
          toast(`版本台账 · releaseId：${row.id} · 版本号：${row.version || '—（历史包未写入）'}`);
        }
        break;
      }
      case 'locate-current': {
        const row = document.querySelector(`[data-release-row="${window.LC_RELEASE_VIEW.CURRENT.id}"]`);
        if (row) {
          row.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' });
          row.classList.add('row-flash');
          clearTimeout(locateTimer);
          locateTimer = setTimeout(() => {
            row.classList.remove('row-flash');
          }, 1500);
        }
        S.locatedCurrent = true;
        const span = el.querySelector('span');
        if (span) span.textContent = '已定位当前行';
        locateTimer = setTimeout(() => {
          S.locatedCurrent = false;
          if (span && span.isConnected) span.textContent = '定位当前版本行';
        }, 1800);
        break;
      }
      case 'copy':
        copyText(el.getAttribute('data-copy') || '', el);
        break;
      case 'run-check': {
        if (S.checking) return;
        const target = S.checkSim === 'idle' ? 'latest' : S.checkSim;
        runCheckSimulation(target);
        break;
      }
      case 'sim-refresh': {
        const target = S.page === 'settings' ? window.LC_SETTINGS_VIEW.INFO.latestVersion : '';
        toast(`原型模拟：将携带防缓存参数 _v 刷新当前页面以加载 v${target}（此处不实际刷新，保留结果状态供查看）`);
        break;
      }
      case 'settings-theme':
        setTheme(el.getAttribute('data-theme'));
        break;
      case 'toggle-todo':
        S.todoWidget = !S.todoWidget;
        el.setAttribute('aria-checked', String(S.todoWidget));
        break;
      case 'open-profile':
        toast('原型提示：正式环境将打开「个人中心」窗口（非本次设计范围）');
        break;
      default:
        break;
    }
  }

  function bindEvents() {
    document.addEventListener('click', (e) => {
      const protoEl = e.target.closest('[data-proto]');
      if (protoEl) {
        handleProto(protoEl.getAttribute('data-proto'), protoEl);
        return;
      }
      if (e.target.classList && e.target.classList.contains('rm-overlay')) {
        closeDialog();
        return;
      }
      const actEl = e.target.closest('[data-act]');
      if (actEl) {
        // 标签内部 radio input 点击时避免冒泡触发两次选中
        if (
          actEl.tagName === 'INPUT' &&
          actEl.getAttribute('data-act') !== 'row-check' &&
          actEl.getAttribute('data-act') !== 'toggle-all'
        ) {
          return;
        }
        handleAction(actEl.getAttribute('data-act'), actEl, e);
      }
    });

    document.addEventListener('input', (e) => {
      const key = e.target.getAttribute && e.target.getAttribute('data-input');
      if (!key) return;
      if (key === 'release-keyword') {
        S.keyword = e.target.value;
        refreshReleaseTable();
      } else if (key === 'pub-version') {
        S.pubVersion = e.target.value;
        updateVersionFieldUI();
      } else if (key === 'pub-remark') {
        S.remark = e.target.value;
      }
    });

    document.addEventListener('change', (e) => {
      const key = e.target.getAttribute && e.target.getAttribute('data-change');
      if (!key) return;
      if (key === 'release-status') {
        S.statusFilter = e.target.value;
        S.selected = [];
        refreshReleaseTable();
      } else if (key === 'settings-sort') {
        S.sortBy = e.target.value;
      } else if (key === 'settings-view-mode') {
        S.viewMode = e.target.value;
      }
    });

    document.addEventListener('keydown', (e) => {
      const target = e.target;
      if (e.key === 'Escape' && S.dialogOpen) {
        e.preventDefault();
        closeDialog();
        return;
      }
      if (target && target.closest && target.closest('input, textarea, select, [contenteditable="true"]')) {
        return;
      }
      if (
        (e.key === ' ' || e.key === 'Enter') &&
        target &&
        target.classList &&
        target.classList.contains('rm-radio-card')
      ) {
        e.preventDefault();
        target.click();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        cycleVariant(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        cycleVariant(1);
      }
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    S = readStateFromUrl();
    renderApp();
    bindEvents();
    window.LC_APP = {
      getState: () => Object.assign({}, S),
      renderApp,
      openDialog,
      closeDialog,
      cycleVariant,
      runCheckSimulation,
    };
  });
})();
