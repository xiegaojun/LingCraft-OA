/* 设置页 · 版本信息与检查最新版本三套方案（A / B / C） */
(function () {
  'use strict';

  const INFO = {
    version: '0.2.0',
    releaseId: '20261231-114520-70a26673',
    releaseIdShort: '20261231…70a26673',
    buildTime: '2026-12-31 11:45:20',
    buildTimeIso: '2026-12-31T03:45:20.000Z',
    latestVersion: '0.2.1',
    latestReleaseId: '20261231-153820-b9d41f02',
  };

  function icon(name, size) {
    return window.LC_UI.icon(name, size);
  }

  function mainButtonInner(S) {
    if (S.checking) {
      return `<span class="ver-spinner" aria-hidden="true"></span><span>检查中…</span>`;
    }
    return `${icon('refresh', 14)}<span>检查最新版本</span>`;
  }

  function mainButtonHtml(S, kind) {
    const cls = kind === 'primary' ? 'lc-btn primary' : 'rm-btn';
    return `<button type="button" class="${cls}" data-act="run-check" data-role="check-main-btn" ${S.checking ? 'disabled' : ''}>${mainButtonInner(S)}</button>`;
  }

  function statusViewModel(S) {
    if (S.checking) {
      return {
        tone: 'loading',
        iconHtml: '<span class="ver-spinner" aria-hidden="true" style="width:14px;height:14px"></span>',
        title: '检查中…',
        detailCard: '正在请求同源 /version.json（携带时间戳参数防缓存），随后比对当前运行 releaseId',
        detailInline: '正在请求同源 <span class="mono">/version.json</span>（防缓存）…',
        side: '<span class="ver-status-time">比对 releaseId</span>',
      };
    }
    const st = S.checkDisplay;
    if (st === 'latest') {
      return {
        tone: 'latest',
        iconHtml: icon('checkCircle', 16),
        title: '已是最新版本',
        detailCard: `线上 version.json 与当前运行 releaseId 一致（<span class="mono">${INFO.releaseId}</span>）· 无需刷新`,
        detailInline: `releaseId 一致 <span class="mono">${INFO.releaseId}</span>`,
        side: '<span class="ver-status-time">刚刚检查</span>',
      };
    }
    if (st === 'new') {
      return {
        tone: 'new',
        iconHtml: icon('arrowUpCircle', 16),
        title: `发现新版本 v${INFO.latestVersion}`,
        detailCard: `线上 releaseId <span class="mono">${INFO.latestReleaseId}</span> · 当前页面仍运行旧代码，刷新后加载 v${INFO.latestVersion}`,
        detailInline: `新 releaseId <span class="mono">${INFO.latestReleaseId}</span> · 刷新后生效`,
        action: true,
      };
    }
    if (st === 'error') {
      return {
        tone: 'error',
        iconHtml: icon('alert', 16),
        title: '检查失败',
        detailCard: '无法读取同源 /version.json（HTTP 503 / 网络超时）· 不影响当前运行版本继续使用',
        detailInline: '无法读取同源 <span class="mono">/version.json</span>（请求失败或超时）',
        retry: true,
      };
    }
    return {
      tone: 'idle',
      iconHtml: icon('info', 16),
      title: '未检查',
      detailCard: '初始状态：尚未读取线上版本 · 点击「检查最新版本」请求同源 /version.json 并比对 releaseId',
      detailInline: '请求同源 <span class="mono">/version.json</span> 比对 releaseId（版本号可重复，不以版本号判新旧）',
      side: '<span class="ver-status-time">未请求</span>',
    };
  }

  function checkStatusHtml(S, mode) {
    const vm = statusViewModel(S);
    const isCard = mode === 'card';
    const detail = isCard ? vm.detailCard : vm.detailInline;
    let side = vm.side || '';
    if (vm.action) {
      const label = S.variant === 'C' ? '刷新页面' : '立即刷新';
      side = `<button type="button" class="rm-btn plain-primary sm" data-act="sim-refresh">${icon('refresh', 13)}${label}</button>`;
    } else if (vm.retry) {
      side = `<button type="button" class="rm-btn sm" data-act="run-check">${icon('refresh', 13)}重试</button>`;
    }
    return `<div class="ver-status ${isCard ? 'ver-status-card' : 'ver-status-inline'} is-${vm.tone}" data-state="${vm.tone}" data-testid="version-check-status">
      <span class="ver-status-icon" aria-hidden="true">${vm.iconHtml}</span>
      <div class="ver-status-body">
        <span class="ver-status-title">${vm.title}</span>
        <span class="ver-status-detail" title="${window.LC_UI.esc(detail.replace(/<[^>]+>/g, ''))}">${detail}</span>
      </div>
      ${side ? `<div class="ver-status-side">${side}</div>` : ''}
    </div>`;
  }

  function originalCardsHtml(S) {
    return `
      <section class="settings-card">
        <div class="settings-card-head">
          <h3 class="settings-section-title">主题</h3>
          <p class="settings-desc">深色「玄岩」为默认主题；切换后立即生效并保存到当前账号。</p>
        </div>
        <div class="settings-theme-options" role="group" aria-label="主题">
          <button type="button" class="settings-theme-option ${S.theme === 'dark' ? 'is-active' : ''}" aria-pressed="${S.theme === 'dark'}" data-act="settings-theme" data-theme="dark">
            <span class="settings-theme-swatch settings-swatch-dark" aria-hidden="true"></span>
            <span class="settings-theme-text"><strong>深色</strong><small>玄岩 · 哑光控制台</small></span>
          </button>
          <button type="button" class="settings-theme-option ${S.theme === 'light' ? 'is-active' : ''}" aria-pressed="${S.theme === 'light'}" data-act="settings-theme" data-theme="light">
            <span class="settings-theme-swatch settings-swatch-light" aria-hidden="true"></span>
            <span class="settings-theme-text"><strong>浅色</strong><small>明亮 · 哑光描边</small></span>
          </button>
        </div>
      </section>

      <section class="settings-card">
        <div class="settings-card-head">
          <h3 class="settings-section-title">桌面偏好</h3>
          <p class="settings-desc">桌面图标的排序方式与显示方式，修改后桌面立即生效。</p>
        </div>
        <div class="settings-row">
          <div class="settings-row-label">
            <span class="settings-row-title">图标排序</span>
            <small class="settings-row-hint">默认按菜单排序值排列，也可按名称或内容类型排列</small>
          </div>
          <select class="settings-select lc-select" aria-label="图标排序" data-change="settings-sort">
            <option value="default" ${S.sortBy === 'default' ? 'selected' : ''}>默认排序</option>
            <option value="custom" ${S.sortBy === 'custom' ? 'selected' : ''}>手动排序（自定义）</option>
            <option value="name" ${S.sortBy === 'name' ? 'selected' : ''}>按名称</option>
            <option value="type" ${S.sortBy === 'type' ? 'selected' : ''}>按内容类型</option>
          </select>
        </div>
        <div class="settings-row">
          <div class="settings-row-label">
            <span class="settings-row-title">显示方式</span>
            <small class="settings-row-hint">大图标或小图标显示桌面图标</small>
          </div>
          <select class="settings-select lc-select" aria-label="显示方式" data-change="settings-view-mode">
            <option value="large" ${S.viewMode === 'large' ? 'selected' : ''}>大图标</option>
            <option value="small" ${S.viewMode === 'small' ? 'selected' : ''}>小图标</option>
          </select>
        </div>
      </section>

      <section class="settings-card">
        <div class="settings-card-head">
          <h3 class="settings-section-title">待办浮窗</h3>
          <p class="settings-desc">控制桌面是否显示待办浮窗入口；关闭后仍可在工作台处理待办。</p>
        </div>
        <div class="settings-row">
          <div class="settings-row-label">
            <span class="settings-row-title">显示待办浮窗</span>
            <small class="settings-row-hint">桌面右上角常驻待办入口</small>
          </div>
          <button type="button" class="lc-switch" role="switch" aria-checked="${S.todoWidget}" aria-label="显示待办浮窗" data-act="toggle-todo"></button>
        </div>
      </section>

      <section class="settings-card">
        <div class="settings-card-head">
          <h3 class="settings-section-title">快捷入口</h3>
          <p class="settings-desc">快速打开常用系统菜单窗口。</p>
        </div>
        <div class="settings-row">
          <div class="settings-row-label">
            <span class="settings-row-title">个人中心</span>
            <small class="settings-row-hint">查看/修改本人资料与登录密码</small>
          </div>
          <button type="button" class="lc-btn primary" data-act="open-profile">打开个人中心</button>
        </div>
      </section>`;
  }

  function versionCardAHtml(S) {
    return `<section class="settings-card" data-testid="settings-version-card">
      <div class="settings-card-head">
        <h3 class="settings-section-title">版本与更新</h3>
        <p class="settings-desc">查看当前平台版本与构建信息</p>
      </div>
      <div class="ver-meta-strip">
        <span class="ver-meta-version">v${INFO.version}</span>
        <span class="ver-meta-divider" aria-hidden="true"></span>
        <div class="ver-meta-lines">
          <div class="ver-meta-line">
            <span class="k">releaseId</span>
            <span class="v" title="${INFO.releaseId}">${INFO.releaseId}</span>
            <button type="button" class="icon-copy-btn" data-act="copy" data-copy="${INFO.releaseId}" aria-label="复制 releaseId" title="复制 releaseId">${icon('copy', 12)}</button>
            <span class="rm-muted" style="font-size:11px;margin-left:4px">不可变唯一标识</span>
          </div>
          <div class="ver-meta-line">
            <span class="k">构建时间</span>
            <span class="v" title="${INFO.buildTimeIso}">${INFO.buildTime}</span>
          </div>
        </div>
      </div>
      <div class="settings-row">
        <div class="settings-row-label">
          <span class="settings-row-title">检查最新版本</span>
          <small class="settings-row-hint">请求同源 /version.json 比对 releaseId（版本号允许重复，不以版本号字符串判新旧）</small>
        </div>
        ${mainButtonHtml(S, 'primary')}
      </div>
      <div data-check-slot>${checkStatusHtml(S, 'card')}</div>
    </section>`;
  }

  function headerHtml(S) {
    if (S.variant !== 'B') {
      return `<header class="settings-header">
        <h2 class="settings-title">设置</h2>
        <p class="settings-sub">个人偏好保存到当前账号，换设备登录后自动同步</p>
      </header>`;
    }
    return `<header class="settings-header ver-header-b">
      <div class="ver-header-b-text">
        <h2 class="settings-title">设置</h2>
        <p class="settings-sub">个人偏好保存到当前账号，换设备登录后自动同步</p>
      </div>
      <div class="ver-header-b-right">
        <div class="ver-info-panel" data-testid="settings-header-version-panel">
          <div class="ver-panel-left">
            <span class="ver-panel-badge">v${INFO.version}</span>
            <div class="ver-panel-meta">
              <span title="releaseId ${INFO.releaseId}"><span class="muted-k">releaseId </span>${INFO.releaseIdShort}</span>
              <span title="构建时间 ${INFO.buildTime}"><span class="muted-k">构建于 </span>${INFO.buildTime}</span>
            </div>
          </div>
          ${mainButtonHtml(S, 'outline')}
        </div>
        <div class="ver-header-b-status" data-check-slot>${checkStatusHtml(S, 'inline')}</div>
      </div>
    </header>`;
  }

  function aboutBarCHtml(S) {
    return `<section class="ver-about-block" data-testid="settings-about-bar">
      <div class="ver-about-row">
        <div class="ver-about-left">
          <span class="ver-about-name">LingCraft-OA</span>
          <span class="ver-about-badge">版本 ${INFO.version}</span>
          <span class="ver-about-meta" title="完整 releaseId：${INFO.releaseId} · 构建时间 ${INFO.buildTime}">
            <span>releaseId ${INFO.releaseId}</span>
            <span class="sep-dot">·</span>
            <span>构建 ${INFO.buildTime}</span>
          </span>
          <button type="button" class="icon-copy-btn" data-act="copy" data-copy="${INFO.releaseId}" aria-label="复制 releaseId" title="复制 releaseId">${icon('copy', 12)}</button>
        </div>
        ${mainButtonHtml(S, 'outline')}
      </div>
      <div class="ver-about-status" data-check-slot>${checkStatusHtml(S, 'inline')}</div>
    </section>`;
  }

  function render(S) {
    return `<div class="settings-page proto-settings variant-${S.variant}" data-testid="settings-page" data-variant="${S.variant}">
      ${headerHtml(S)}
      ${originalCardsHtml(S)}
      ${S.variant === 'A' ? versionCardAHtml(S) : ''}
      ${S.variant === 'C' ? aboutBarCHtml(S) : ''}
    </div>`;
  }

  window.LC_SETTINGS_VIEW = {
    INFO,
    render,
    checkStatusHtml,
    mainButtonInner,
  };
})();
