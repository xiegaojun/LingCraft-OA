/* global window */
window.LC_REL_VIEWS = (() => {
  const esc = (s) =>
    String(s ?? '').replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );
  const curPkg = (env) => env.packages.find((p) => p.id === env.current) || env.packages[0];
  const WIN_ICONS = {
    refresh: '<svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/></svg>',
    min: '<svg viewBox="0 0 24 24"><path d="M5 12h14"/></svg>',
    max: '<svg viewBox="0 0 24 24"><rect x="5" y="5" width="14" height="14" rx="1.5"/></svg>',
    close: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  };

  function shellWindow(title, iconText, body, prompt) {
    const updateBar = prompt
      ? `<div class="update-bar">
          <div class="u-icon">↻</div>
          <div class="grow">
            <div class="u-title">新版本发布，请刷新</div>
            <div class="subline">当前页面仍是旧版本代码 · 刷新前请确认当前表单已保存</div>
          </div>
          <button class="btn primary" data-act="do-refresh">刷新</button>
          <button class="modal-close" data-act="snooze-prompt" title="收起，10 分钟后再次提醒">✕</button>
        </div>`
      : '';
    return `<div class="stage">
      <div class="desktop-shell">
        <div class="app-window">
          <div class="win-titlebar">
            <div class="win-title"><span class="win-icon">${iconText}</span><span>${title}</span></div>
            <div class="win-controls"><span title="刷新">${WIN_ICONS.refresh}</span><span title="最小化">${WIN_ICONS.min}</span><span title="最大化">${WIN_ICONS.max}</span><span title="关闭">${WIN_ICONS.close}</span></div>
          </div>
          <div class="win-body">${body}</div>
        </div>
        <div class="taskbar">
          <span class="brand-mark">L</span>
          <span class="muted" style="font-size:12px">LingCraft OA</span>
          <div class="task-item"><span class="win-icon" style="width:18px;height:18px;font-size:11px">${iconText}</span>${title}</div>
          <div class="grow"></div>
          <span class="muted" style="font-size:12px">16:42</span>
          <span class="text-2" style="font-size:12px">admin</span>
        </div>
        ${updateBar}
        ${window.LC_RENDER_OVERLAY()}
      </div>
    </div>`;
  }

  function releaseApp(S, D) {
    const isDev = S.role === 'dev';
    const roleLabel = isDev
      ? '开发环境 · development'
      : S.role === 'test'
        ? '测试环境 · test'
        : '生产环境 · production';
    const tabs = isDev
      ? [
          { k: 'test', label: '测试环境', count: D.envs.test.packages.length },
          { k: 'prod', label: '生产环境', count: D.envs.prod.packages.length },
          { k: 'server', label: '服务器与证书', count: null },
        ]
      : [
          { k: 'local', label: `本机版本（${D.envs[S.role].name}）`, count: D.envs[S.role].packages.length },
          { k: 'ssl', label: 'SSL 证书配置', count: null },
        ];
    const activeTab = tabs.some((t) => t.k === S.tab) ? S.tab : tabs[0].k;
    const tabHtml = tabs
      .map(
        (t) =>
          `<button class="tab-item ${activeTab === t.k ? 'active' : ''}" data-act="tab" data-tab="${t.k}">${t.label}${
            t.count !== null ? `<span class="tab-count">${t.count}</span>` : ''
          }</button>`,
      )
      .join('');
    const bodyContent =
      activeTab === 'server' || activeTab === 'ssl'
        ? renderServerTab(S, D, activeTab === 'ssl')
        : renderEnvTab(S, D, isDev ? activeTab : S.role);
    return shellWindow(
      '发布管理',
      '发',
      `<div class="app-topbar">
        <div class="app-heading">
          <div>
            <h2>发布管理</h2>
            <div class="sub">平台代码版本发布 · 版本切换与回退 · SSL 证书运维（不覆盖业务数据库）</div>
          </div>
          <div class="row">
            <span class="role-pill"><i class="dot ${isDev ? '' : 'amber'}"></i>当前实例：${roleLabel}</span>
          </div>
        </div>
        <div class="tabs">${tabHtml}</div>
      </div>
      <div class="content-scroll">${bodyContent}</div>`,
      S.prompt,
    );
  }

  function renderEnvTab(S, D, envKey) {
    const env = D.envs[envKey];
    const cp = curPkg(env);
    const isDev = S.role === 'dev';
    const sel = S.selected || [];
    const deletable = env.packages.filter((p) => p.id !== env.current && p.status !== 'deleted');
    const rows = env.packages
      .map((p) => {
        const isCur = p.id === env.current;
        const isPrev = p.id === env.prev && !isCur;
        const isDel = p.status === 'deleted';
        const checked = sel.includes(p.id) ? 'checked' : '';
        const dis = isCur || isDel ? 'disabled' : '';
        const tip = isCur ? '当前运行版本不可删除' : isDel ? '包已删除' : '勾选用于批量物理删除';
        const statusBadge = isCur
          ? '<span class="badge green"><i class="dot"></i>运行中</span>'
          : isDel
            ? '<span class="badge">包已物理删除</span>'
            : '<span class="badge">可切换</span>';
        const extraBadge = isPrev
          ? '<div style="margin-top:4px"><span class="badge amber">上一回退版本</span></div>'
          : '';
        const ops = isDel
          ? `<button class="btn text muted-link" disabled title="包已物理删除，不可再切换">已不可切换</button><button class="btn text" data-act="open-detail">台账</button>`
          : isCur
            ? `<span class="muted" style="font-size:12px">当前运行中</span><button class="btn text" data-act="open-detail">台账</button><button class="btn text danger" disabled title="当前运行版本不可删除" style="opacity:.45;cursor:not-allowed">物理删除</button>`
            : `<button class="btn text" data-act="open-switch" data-id="${p.id}">切换到该版本</button><button class="btn text danger" data-act="open-delete-one" data-id="${p.id}">物理删除</button><button class="btn text" data-act="open-detail">台账</button>`;
        return `<tr class="${isCur ? 'current-row' : ''}" style="${isDel ? 'opacity:.78' : ''}">
          <td style="width:34px"><input type="checkbox" class="checkbox" ${checked} ${dis} title="${tip}" data-act="check-row" data-id="${p.id}"></td>
          <td>
            <div class="mono strong ${isDel ? 'muted' : ''}" style="color:${isDel ? 'var(--lc-text-muted)' : 'var(--lc-text)'}">${p.id}</div>
            <div class="subline">${esc(p.label)}</div>
          </td>
          <td style="width:126px">${statusBadge}${extraBadge}</td>
          <td style="width:118px">
            <span class="mono text-2">${p.git}</span>${p.dirty ? ' <span class="badge amber" title="构建时工作区存在未提交改动">dirty</span>' : ''}
            <div class="subline mono">${p.sha}</div>
          </td>
          <td style="width:196px">
            <div class="text-2">${p.action}</div>
            <div class="subline mono">${p.time} · ${p.by}</div>
          </td>
          <td style="width:132px">
            <div class="mono">${p.size}</div>
            <div class="subline">增量去重 ${p.delta}</div>
          </td>
          <td style="width:230px"><div class="row" style="gap:2px">${ops}</div></td>
        </tr>`;
      })
      .join('');

    return `
      <div class="banner ${isDev ? '' : 'warn'}">
        <span class="text-signal strong">${isDev ? 'i' : '!'}</span>
        <span>${
          isDev
            ? '当前为开发环境：可构建新程序包推送测试/生产，或将测试机已有版本包原样转推生产。版本包在本地预装纯生产依赖，服务器解压即用、零安装。'
            : `当前为${env.name}本机视角：仅查看与切换本机服务器留存的版本包、配置 SSL 证书；不可构建或跨机发布新版本（环境角色硬限制）。`
        }</span>
      </div>
      <div class="card current-card">
        <div>
          <div class="row"><span class="text-3 muted" style="font-size:12px">当前运行版本</span><span class="badge green">systemd active</span></div>
          <div class="version-big mono">${cp.id}</div>
          <div class="subline">${esc(cp.label)}</div>
        </div>
        <div class="kv-grid">
          <div>Git 提交：<b class="mono">${cp.git}</b> <span class="muted">(${cp.branch})</span></div>
          <div>构建时间：<b class="mono">${cp.builtAt}</b></div>
          <div>部署方式：<b>${cp.action}</b> · ${cp.by}</div>
          <div>上线时间：<b class="mono">${cp.time}</b></div>
          <div>访问域名：<b class="mono">${env.domain}</b></div>
          <div>包校验：<b class="mono">SHA-256 ${cp.sha}</b></div>
        </div>
        <div style="display:flex;flex-direction:column;gap:8px;align-items:stretch">
          ${
            isDev
              ? `<button class="btn primary" data-act="open-publish">＋ 构建并发布新版本</button>
                 <button class="btn plain-primary" data-act="open-publish-existing">部署已有版本包（跨机转推）</button>`
              : `<button class="btn plain-primary" data-act="open-switch-first">切换到指定版本</button>
                 <div class="subline" style="text-align:center">在本机已留存版本中安全切换</div>`
          }
        </div>
      </div>
      <div class="kpi-strip">
        <div class="kpi"><div class="label">服务器系统盘 /</div><div class="val mono">已用 9.0 GB / 40 GB</div><div class="meter"><i style="width:23%"></i></div><div class="subline">可用 31 GB · 低于 3GB 将拦截发布</div></div>
        <div class="kpi"><div class="label">内存占用（低内存调优）</div><div class="val mono">860 MB / 1.6 GiB</div><div class="meter amber"><i style="width:53%"></i></div><div class="subline">Swap 0.2 GB · 单 worker 运行</div></div>
        <div class="kpi"><div class="label">后端运行实例</div><div class="val mono">127.0.0.1:${env.port}</div><div class="subline">独立库 ${env.db} · 独立 JWT_SECRET</div></div>
        <div class="kpi"><div class="label">发布前数据库备份</div><div class="val mono">18.6 MB · 刚刚</div><div class="subline">自动备份保留最近 20 份</div></div>
      </div>
      <div class="table-box">
        <div class="table-toolbar">
          <div class="row">
            <input class="input" style="width:220px" placeholder="搜索版本号 / Git SHA / 备注" value="${esc(S.keyword || '')}">
            <select class="input" style="width:132px"><option>全部版本状态</option><option>可切换</option><option>含已删除台账</option></select>
            <span class="muted" style="font-size:12px">留存本机服务器全部版本 · 不按数量自动清理</span>
          </div>
          <div class="row">
            <span class="text-2" style="font-size:12px">已选 ${sel.length} 项</span>
            <button class="btn danger-plain sm" ${sel.length ? '' : 'disabled'} data-act="open-delete-batch">批量物理删除</button>
            <button class="btn sm" data-act="toast" data-msg="已从目标服务器读取最新台账与 current 软链接状态">刷新状态</button>
          </div>
        </div>
        <table>
          <thead><tr>
            <th></th><th>版本包（不可变标识）</th><th>运行状态</th><th>Git / 包指纹</th><th>最近部署方式与时间</th><th>包体积（完整/增量）</th><th>操作</th>
          </tr></thead>
          <tbody>${rows}</tbody>
        </table>
        <div class="table-footer">
          <span>共 ${env.packages.length} 个版本记录（${deletable.length} 个可切换） · 物理删除仅删程序目录，保留历史台账</span>
          <span class="mono">1 / 1 页 · 20 条/页</span>
        </div>
      </div>`;
  }

  function renderServerTab(S, D, sslOnly) {
    const envKey = sslOnly ? S.role : S.serverEnv || 'prod';
    const env = D.envs[envKey];
    const mode = S.certMode || env.sslMode;
    const isCertbot = mode === 'certbot';
    const certUpload = `
      <div class="field">
        <label class="field-label">绑定域名（Nginx server_name 与证书 SAN 校验）</label>
        <input type="text" value="${env.domain}">
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:11px">
        <div class="dropzone"><div><div class="dz-title">证书链文件（.crt / .pem）</div><div class="subline mono">${env.domain}_bundle.crt · 4.2 KB</div></div><span class="badge green">已上传</span></div>
        <div class="dropzone"><div><div class="dz-title">私钥文件（无密码短语 PEM .key）</div><div class="subline mono">${env.domain}.key · 1.7 KB</div></div><span class="badge">仅传服务器</span></div>
      </div>
      <div class="check-list">
        <div>证书与私钥公钥指纹匹配</div><div>SAN 覆盖当前绑定域名</div><div>证书有效期剩余 ${env.certDays} 天</div><div>nginx -t 配置预检通过</div>
      </div>`;
    const certbotPanel = `
      <div class="field">
        <label class="field-label">绑定域名</label>
        <input type="text" value="${env.domain}">
      </div>
      <div class="card" style="background:var(--lc-surface-raised);margin-bottom:10px">
        <div class="strong" style="margin-bottom:4px">Let's Encrypt 自动申请与续期（HTTP-01）</div>
        <div class="text-2" style="font-size:12px">通过 Nginx 临时 webroot 完成域名验证，systemd timer 每日检查，到期前 30 天自动续期并 reload Nginx。请确保公网 80 端口与安全组已放行。</div>
      </div>`;
    const leftCard = `
      <div class="card">
        <div class="spread" style="margin-bottom:10px">
          <div><div class="strong" style="font-size:14px">${sslOnly ? '' : env.name + ' · '}SSL 证书与域名配置</div><div class="subline">当前模式：${isCertbot ? 'Certbot 自动证书' : '手动上传证书'}</div></div>
          <div class="seg">
            <button class="${isCertbot ? 'active' : ''}" data-act="cert-mode" data-mode="certbot">Certbot 自动证书</button>
            <button class="${!isCertbot ? 'active' : ''}" data-act="cert-mode" data-mode="manual">手动上传证书</button>
          </div>
        </div>
        ${isCertbot ? certbotPanel : certUpload}
        <div class="cert-meta" style="margin-top:11px">
          <div>当前证书颁发者：<b class="mono">${env.issuer}</b></div>
          <div>到期时间：<b class="mono">${env.certExpire}（${env.certDays} 天）</b></div>
          <div>证书指纹：<b class="mono">SHA256 4A:9C:71:…:D2</b></div>
          <div>私钥存储：<b>仅在服务器 /etc/nginx/ssl/${sslOnly ? envKey : envKey}/（0600）</b></div>
        </div>
        <div class="spread" style="margin-top:12px">
          <span class="muted" style="font-size:11.5px">应用流程：备份旧配置 → 写证书 → nginx -t → reload → HTTPS 外网校验；失败自动还原</span>
          <div class="row">
            <button class="btn" data-act="toast" data-msg="openssl 证书/私钥匹配校验与 nginx -t 均已通过">校验配置</button>
            <button class="btn primary" data-act="toast" data-msg="HTTPS 证书与 Nginx 配置已应用并 reload 成功">保存并应用 HTTPS</button>
          </div>
        </div>
      </div>`;
    const connCard = sslOnly
      ? ''
      : `<div class="card" style="margin-bottom:12px">
          <div class="spread" style="margin-bottom:8px"><span class="strong">服务器连接与部署配置</span><span class="badge">仅开发环境可改</span></div>
          <div class="kv-grid" style="grid-template-columns:1fr">
            <div>SSH 目标：<b class="mono">139.224.240.11:22</b>（Ubuntu 24.04）</div>
            <div>运行部署账号：<b class="mono">lingcraft-deploy</b>（密钥登录 + 受限 sudoers）</div>
            <div>初始凭据：<b>已加密保存（DEPLOY_SECRET_KEY）</b> · <span class="text-signal">接口不回传明文</span></div>
            <div>后端监听：<b class="mono">127.0.0.1:${env.port}</b>（不对公网开放）· 独立库 <b class="mono">${env.db}</b></div>
          </div>
          <div class="row" style="margin-top:10px"><button class="btn sm" data-act="toast" data-msg="连接配置编辑弹窗（含 SSH 私钥上传/密码掩码）">编辑连接配置</button><button class="btn sm" data-act="toast" data-msg="SSH 连通性与 sudo 白名单校验通过">测试 SSH 连接</button></div>
        </div>`;
    const precheckCard = `
      <div class="card">
        <div class="spread" style="margin-bottom:8px"><span class="strong">服务器基础环境与资源预检</span><span class="badge green">全部通过</span></div>
        <div class="precheck-list">
          <div class="row"><span>Node.js 22 LTS（含生产启动脚本）</span><b class="mono">v22.22.1 ✓</b></div>
          <div class="row"><span>MySQL 8.0（低内存 128M buffer / 无 binlog）</span><b class="mono">8.0 ✓</b></div>
          <div class="row"><span>Nginx（SPA try_files / index no-store / assets 长缓存）</span><b class="mono">✓</b></div>
          <div class="row"><span>systemd 单进程服务 + 脱离业务进程的切换任务</span><b class="mono">✓</b></div>
          <div class="row"><span>持久化附件目录（独立于版本目录）</span><b class="mono" style="font-size:11px">/srv/lingcraft/${envKey}/uploads</b></div>
          <div class="row"><span>物理内存 1.6 GiB 调优策略</span><span class="badge amber">已启用保护</span></div>
        </div>
        <div class="row" style="margin-top:10px">
          <button class="btn sm" data-act="toast" data-msg="已重新读取 Node / MySQL / Nginx / systemd / 磁盘 / 内存状态">重新运行预检</button>
          ${sslOnly ? '' : '<button class="btn sm plain-primary" data-act="toast" data-msg="环境初始化脚本已完成检查，所有组件均已就绪">初始化基础环境</button>'}
        </div>
      </div>`;
    const backupsCard = `
      <div class="card" style="margin-top:12px">
        <div class="spread" style="margin-bottom:8px">
          <div><span class="strong">数据库备份与灾难恢复</span><span class="subline" style="margin-left:10px">每次发布/切换前自动 mysqldump · 普通版本切换绝不自动还原数据库</span></div>
          <span class="muted" style="font-size:12px">默认保留最近 20 份自动备份</span>
        </div>
        <table style="width:100%;border-collapse:collapse;font-size:12px">
          <thead><tr class="text-3" style="text-align:left"><th style="padding:6px 8px">备份文件</th><th style="padding:6px 8px">备份时间</th><th style="padding:6px 8px">大小</th><th style="padding:6px 8px">关联版本</th><th style="padding:6px 8px;text-align:right">操作</th></tr></thead>
          <tbody>${D.backups
            .map(
              (b, i) =>
                `<tr style="border-top:1px solid var(--lc-border)"><td class="mono" style="padding:4px 8px">${b.name}</td><td class="mono" style="padding:4px 8px">${b.time}</td><td class="mono" style="padding:4px 8px">${b.size}</td><td class="mono" style="padding:4px 8px">${b.rel}</td><td style="padding:7px 8px;text-align:right"><button class="btn text" data-act="toast" data-msg="已开始下载加密备份文件">下载</button><button class="btn text danger" data-act="open-restore" data-idx="${i}">从备份恢复</button><button class="btn text danger" data-act="toast" data-msg="备份文件已物理删除">物理删除</button></td></tr>`,
            )
            .join('')}</tbody>
        </table>
      </div>`;
    const headBar = sslOnly
      ? ''
      : `<div class="spread" style="margin-bottom:10px">
          <div class="seg">
            <button class="${envKey === 'test' ? 'active' : ''}" data-act="server-env" data-env="test">测试环境 SSL/服务器</button>
            <button class="${envKey === 'prod' ? 'active' : ''}" data-act="server-env" data-env="prod">生产环境 SSL/服务器</button>
          </div>
          <span class="muted" style="font-size:12px">两台环境共用一台 ECS 但进程 / 数据库 / 上传目录 / 密钥完全隔离</span>
        </div>`;
    return `${headBar}<div class="ssl-grid">${leftCard}<div>${connCard}${precheckCard}</div></div>${backupsCard}`;
  }

  function overlayWrap(inner, drawer) {
    return `<div class="overlay ${drawer ? 'drawer-align' : ''}" data-overlay="1">${inner}</div>`;
  }

  function renderOverlay(S, D) {
    if (!S.modal) return '';
    const envKey = S.role === 'dev' ? (S.tab === 'prod' ? 'prod' : 'test') : S.role;
    const env = D.envs[envKey];

    if (S.modal === 'publish') {
      const existing = S.publishMode === 'existing';
      const targetKey = S.publishTarget || 'prod';
      const target = D.envs[targetKey];
      const candidates = D.envs[targetKey === 'test' ? 'prod' : 'test'].packages.filter((p) => p.status !== 'deleted');
      const body = existing
        ? `<div class="banner">跨机转推选择已在另一台服务器留存、尚未部署到目标环境的版本包。包文件不重新编译，两端校验 SHA-256 一致。</div>
           <div class="field"><label class="field-label">选择源版本包（目标环境：${target.name}）</label>
             ${candidates
               .slice(0, 2)
               .map(
                 (p, i) =>
                   `<div class="radio-card ${i === 0 ? 'active' : ''}" style="margin-bottom:8px"><div class="rc-title"><span class="mono">${p.id}</span><span class="badge ${i === 0 ? 'amber' : ''}">${i === 0 ? '已选' : '可选'}</span></div><div class="rc-sub">${esc(p.label)} · Git ${p.git} · 包体积 ${p.size}</div></div>`,
               )
               .join('')}
           </div>`
        : `<div class="field"><label class="field-label">目标环境（仅开发环境可发起构建与发布）</label>
             <div class="radio-cards">
               <div class="radio-card ${targetKey === 'test' ? 'active' : ''}" data-act="pub-target" data-target="test"><div class="rc-title"><span>测试环境</span>${targetKey === 'test' ? '<span class="badge amber">已选</span>' : ''}</div><div class="rc-sub mono">${D.envs.test.domain} · 端口 ${D.envs.test.port}</div></div>
               <div class="radio-card ${targetKey === 'prod' ? 'active' : ''}" data-act="pub-target" data-target="prod"><div class="rc-title"><span>生产环境</span><span class="badge red">谨慎</span></div><div class="rc-sub mono">${D.envs.prod.domain} · 端口 ${D.envs.prod.port}</div></div>
             </div>
           </div>
           <div class="field"><label class="field-label">版本备注（写入不可变版本包元数据）</label><input type="text" value="组织性能优化与主题对比度修复" maxlength="80"></div>`;
      return overlayWrap(`<div class="modal">
        <div class="modal-head"><h3>${existing ? '部署已有版本包（跨机转推）' : '构建并发布新版本'}</h3><button class="modal-close" data-act="close-modal">✕</button></div>
        <div class="modal-body">
          <div class="row" style="margin-bottom:12px"><div class="seg"><button class="${!existing ? 'active' : ''}" data-act="pub-mode" data-mode="new">本地打新包发布</button><button class="${existing ? 'active' : ''}" data-act="pub-mode" data-mode="existing">部署已有版本包</button></div></div>
          ${body}
          <div class="field-label" style="margin-top:8px">发布前自动预检（全部通过才可执行）</div>
          <div class="check-list">
            <div>本地构建与 tegg 模块 package.json 校验</div><div>纯生产依赖已随包预装（Linux 纯 JS 可直接运行）</div>
            <div>目标机 SHA-256 完整性校验</div><div>发布前自动 mysqldump 备份目标数据库</div>
            <div>原子切换 current 软链接 + 健康检查</div><div>启动失败自动切回上一版本并恢复服务</div>
          </div>
          <div class="banner warn" style="margin-top:12px;margin-bottom:0">发布只更新程序代码，<b>绝不覆盖</b>目标环境的表单、视图、流程定义与业务数据。同一环境同一时间仅允许一个部署任务。</div>
        </div>
        <div class="modal-foot"><span class="muted" style="font-size:11.5px">任务异步落库执行 · 浏览器关闭不会中断推送</span><div class="row"><button class="btn" data-act="close-modal">取消</button><button class="btn primary" data-act="start-publish">${existing ? '开始转推并部署' : '开始构建并发布'}</button></div></div>
      </div>`);
    }

    if (S.modal === 'publishRunning') {
      const steps = [
        ['本地构建前后端并预装纯生产依赖', 'done', '18.4s'],
        ['生成不可变版本包（含 version.json 与 SHA-256）', 'done', '2.1s'],
        ['SFTP 上传至目标机 releases/20261222-164215-9f20d8c 并校验', 'done', '6.8s'],
        ['备份目标数据库（mysqldump 18.9 MB）', 'done', '3.2s'],
        ['原子切换 current 软链接并重启目标 systemd 服务', 'doing', '进行中…'],
        ['HTTP 健康检查与登录页静态资源冒烟', '', '等待'],
        ['更新部署台账并广播新版本标识', '', '等待'],
      ];
      return overlayWrap(`<div class="modal w620">
        <div class="modal-head"><h3>正在发布到测试环境 <span class="badge amber">进行中 68%</span></h3><button class="modal-close" data-act="close-modal">✕</button></div>
        <div class="modal-body">
          <div class="row spread"><span class="text-2">版本包 <b class="mono">20261222-164215-9f20d8c</b></span><span class="mono muted">已用时 00:00:32</span></div>
          <div class="progress"><i style="width:68%"></i></div>
          <div class="steps">${steps.map(([t, st, dur], i) => `<div class="step ${st}"><div class="s-ico">${st === 'done' ? '✓' : i + 1}</div><div class="grow">${t}</div><span class="subline mono">${dur}</span></div>`).join('')}</div>
          <div class="field-label">实时远端日志</div>
          <div class="console-log">
            <div><span class="t">[15:42:18]</span> <span class="ok">✓</span> pnpm prod store hardlink verify: 484 packages ready (pure JS)</div>
            <div><span class="t">[15:42:21]</span> <span class="ok">✓</span> sha256sum -c OK · /opt/lingcraft/test/releases/20261222-164215-9f20d8c</div>
            <div><span class="t">[15:42:24]</span> <span class="ok">✓</span> mysqldump lingcraft_test → backups/pre-20261222-164224.sql.gz (18.9 MB)</div>
            <div><span class="t">[15:42:26]</span> <span class="hi">▸</span> ln -sfn releases/20261222-164215-9f20d8c current && systemctl restart lingcraft-test.service</div>
            <div><span class="t">[15:42:28]</span> <span class="hi">…</span> waiting for http://127.0.0.1:7002 healthcheck (1/20)</div>
          </div>
        </div>
        <div class="modal-foot"><span class="muted" style="font-size:11.5px">可安全关闭弹窗，任务由开发端后端与远端系统任务独立执行</span><div class="row"><button class="btn" data-act="close-modal">后台继续（收起）</button><button class="btn primary" data-act="finish-publish-sim">模拟完成发布</button></div></div>
      </div>`);
    }

    if (S.modal === 'switch') {
      const target =
        env.packages.find((p) => p.id === (S.switchId || '')) ||
        env.packages.find((p) => p.status !== 'deleted' && p.id !== env.current) ||
        env.packages[1];
      const cur = curPkg(env);
      return overlayWrap(`<div class="modal w620">
        <div class="modal-head"><h3>版本切换 / 回退确认 <span class="badge ${envKey === 'prod' ? 'red' : 'amber'}">${env.name}</span></h3><button class="modal-close" data-act="close-modal">✕</button></div>
        <div class="modal-body">
          <div class="text-2" style="margin-bottom:6px">将 ${env.name} 当前运行程序直接切换到已留存版本包（不重新构建、不依赖开发机留存）：</div>
          <div class="compare-box">
            <div class="compare-card"><div class="subline">当前运行版本</div><div class="mono strong" style="margin-top:4px">${cur.id}</div><div class="subline">${esc(cur.label)}</div></div>
            <div class="arrow">→</div>
            <div class="compare-card target"><div class="subline text-signal">目标指定版本</div><div class="mono strong" style="margin-top:4px">${target.id}</div><div class="subline">${esc(target.label)}</div></div>
          </div>
          <div class="check-list" style="margin-bottom:12px">
            <div>切换前自动备份当前数据库（保留最近 20 份）</div><div>独立 systemd 任务脱离业务进程执行</div>
            <div>切换后重启本环境后端并做健康检查</div><div>失败自动切回原版本并重启恢复</div>
          </div>
          <div class="banner danger" style="margin-bottom:12px">版本切换只改变程序，<b>不回滚数据库结构与业务数据</b>。若当前版本曾执行过字段类型修改（MODIFY COLUMN）或写入新格式配置，旧代码可能不兼容。</div>
          <label class="row text-2" style="cursor:pointer"><input type="checkbox" class="checkbox" checked> 我已了解数据库不随版本切换自动回退，且已确认目标版本兼容当前数据库</label>
        </div>
        <div class="modal-foot"><span class="muted" style="font-size:11.5px">切换完成后所有已打开页面将收到「新版本发布，请刷新」提示</span><div class="row"><button class="btn" data-act="close-modal">取消</button><button class="btn primary" data-act="confirm-switch" data-id="${target.id}" data-env="${envKey}">确认切换到该版本</button></div></div>
      </div>`);
    }

    if (S.modal === 'delete') {
      const ids = (S.deleteIds && S.deleteIds.length ? S.deleteIds : S.selected) || [];
      const list = env.packages.filter((p) => ids.includes(p.id) && p.id !== env.current && p.status !== 'deleted');
      return overlayWrap(`<div class="modal w620">
        <div class="modal-head"><h3 class="danger-text">物理删除服务器版本包</h3><button class="modal-close" data-act="close-modal">✕</button></div>
        <div class="modal-body">
          <div class="banner danger"><b>永久删除警告</b>：以下版本目录将从 ${env.name} 服务器磁盘物理删除（不可恢复）。数据库、上传文件、SSL 证书与数据库备份不受影响，历史部署台账保留。</div>
          <div class="card" style="padding:4px 10px;margin-bottom:10px">
            ${list
              .map(
                (p) =>
                  `<div class="row" style="padding:8px 2px;border-bottom:1px solid var(--lc-border)"><span class="mono strong grow">${p.id}</span>${p.id === env.prev ? '<span class="badge amber">上一回退版本 · 删后不可快速回退到此</span>' : ''}<span class="mono text-2">${p.delta}</span></div>`,
              )
              .join('')}
          </div>
          <div class="kv-grid" style="grid-template-columns:1fr 1fr;background:var(--lc-surface-raised);padding:10px;border-radius:8px">
            <div>预计释放增量空间：<b>约 ${(list.length * 8.4).toFixed(1)} MB</b></div><div>硬链接共享依赖：<b>不受影响</b></div>
            <div>当前运行版本保护：<b class="text-signal">运行中版本已锁定不可删</b></div><div>删除后磁盘可用：<b>约 31 GB（充足）</b></div>
          </div>
          <label class="row text-2" style="margin-top:12px;cursor:pointer"><input type="checkbox" class="checkbox" checked> 我确认永久删除以上 ${list.length} 个版本目录，并保留其历史部署台账（标记「包已物理删除」）</label>
        </div>
        <div class="modal-foot"><span class="muted" style="font-size:11.5px">路径经 realpath 严格限定在本环境 releases/ 内且非符号链接</span><div class="row"><button class="btn" data-act="close-modal">取消</button><button class="btn danger-solid" data-act="confirm-delete">永久物理删除</button></div></div>
      </div>`);
    }

    if (S.modal === 'detail') {
      const cp = curPkg(env);
      return overlayWrap(
        `<div class="drawer">
          <div class="modal-head"><h3>部署台账详情 · <span class="mono">${cp.id}</span></h3><button class="modal-close" data-act="close-modal">✕</button></div>
          <div class="modal-body">
            <div class="card" style="margin-bottom:12px">
              <div class="kv-grid" style="grid-template-columns:1fr 1fr">
                <div>目标环境：<b>${env.name}</b></div><div>动作类型：<b>${cp.action}</b></div>
                <div>发起人：<b>${cp.by}</b></div><div>总耗时：<b class="mono">00:00:41</b></div>
                <div>执行器：<b>开发端编排 → 远端系统任务单元</b></div><div>最终状态：<b style="color:var(--lc-success-text)">成功</b></div>
              </div>
            </div>
            <div class="field-label">执行阶段时间线（事实记录于本机 /var/lib/lingcraft/${envKey}/）</div>
            <div class="timeline">
              <div class="tl-item"><div class="strong">构建自包含版本包（含生产依赖）</div><div class="subline mono">耗时 18.4s · 484 个纯 JS 生产包 · 未包含本地 .egg / devDependencies</div></div>
              <div class="tl-item"><div class="strong">上传与 SHA-256 校验</div><div class="subline mono">传输 35.8 MB 压缩包 · 解包后清理中转压缩包</div></div>
              <div class="tl-item"><div class="strong">数据库发布前备份</div><div class="subline mono">/opt/lingcraft/${envKey}/backups/pre-20261222-153412.sql.gz (18.6 MB)</div></div>
              <div class="tl-item"><div class="strong">原子切换 current 并重启服务</div><div class="subline mono">旧版本保留于本机 releases/ 供后续随时切换回退</div></div>
              <div class="tl-item"><div class="strong">健康检查与 version.json 核验通过</div><div class="subline mono">/api/auth/login 与静态资源均正常 · 各端浏览器将在 ≤30s 内提示刷新</div></div>
            </div>
            <div class="field-label">关键执行日志</div>
            <div class="console-log"><div><span class="t">15:34:08</span> package integrity OK</div><div><span class="t">15:34:12</span> <span class="ok">current -> releases/20261222-153000-f451a1a</span></div><div><span class="t">15:34:18</span> systemctl is-active lingcraft-${envKey} = active</div><div><span class="t">15:34:21</span> <span class="ok">healthcheck 200 OK · deploy record persisted</span></div></div>
          </div>
          <div class="modal-foot"><span class="muted" style="font-size:11.5px">历史事件永久保留，不随版本包物理删除而抹除</span><button class="btn" data-act="close-modal">关闭</button></div>
        </div>`,
        true,
      );
    }

    if (S.modal === 'restoreDb') {
      return overlayWrap(`<div class="modal w560">
        <div class="modal-head"><h3 class="danger-text">从备份恢复数据库（高危灾难恢复）</h3><button class="modal-close" data-act="close-modal">✕</button></div>
        <div class="modal-body">
          <div class="banner danger"><b>这不是版本切换！</b>从数据库快照恢复会抹掉备份时点之后产生的所有业务数据、审批流转与用户变更。</div>
          <div class="field"><label class="field-label">请输入目标环境域名以确认执行：</label><input type="text" placeholder="请输入 ${env.domain}"></div>
        </div>
        <div class="modal-foot"><span class="muted">恢复期间环境将进入维护模式</span><div class="row"><button class="btn" data-act="close-modal">取消</button><button class="btn danger-solid disabled" disabled>确认覆盖数据库</button></div></div>
      </div>`);
    }

    return '';
  }

  return { releaseApp, renderOverlay, overlayWrap, esc, curPkg, WIN_ICONS };
})();
