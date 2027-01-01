/* 发布管理 · 版本号 UI 三套方案（A / B / C）与发布弹窗 */
(function () {
  'use strict';

  const DEFAULT_VERSION = '0.2.0';
  const CURRENT = {
    version: '0.2.0',
    id: '20261231-114520-70a26673',
    gitSha: '70a26673c91f04ab72e8d1530f2b6a9c4e18d902',
    branch: 'main',
    buildTime: '2026-12-31 11:45:20',
    buildTimeIso: '2026-12-31T03:45:20.000Z',
    onlineTime: '2026-12-31 11:46:08',
    action: '本地构建发布',
    operator: 'admin',
    domain: 'test-oa.lingcraft.local',
    shaShort: '8f3c2a91..b21a',
    remark: '合并 v1–v6 全量能力 · PR #43',
  };

  // 排序与线上一致：当前运行优先，其次未删除按 releaseId 倒序，已物理删除最后
  const VERSIONS = [
    {
      id: CURRENT.id,
      version: '0.2.0',
      remark: CURRENT.remark,
      gitSha: CURRENT.gitSha,
      dirty: false,
      shaShort: CURRENT.shaShort,
      action: '本地构建发布',
      time: '2026-12-31 11:46:08',
      operator: 'admin',
      size: '118.6 MB',
      exclusive: '—',
      isCurrent: true,
    },
    {
      id: '20261230-183012-9c41d2e',
      version: '0.1.0',
      remark: 'v6 基线版本 · 合并前稳定快照',
      gitSha: '9c41d2e8a11f0b2c3d4e5f60718293a4b5c6d7e8',
      dirty: false,
      shaShort: '3c91d0aa..77e2',
      action: '本地构建发布',
      time: '2026-12-30 18:31:40',
      operator: 'admin',
      size: '117.9 MB',
      exclusive: '11.2 MB',
      isPrevious: true,
    },
    {
      id: '20261230-161540-5b8e91a',
      version: '0.2.0-beta.2',
      remark: 'v6 验收候选包 · 流程撤回与转交',
      gitSha: '5b8e91a2f30c4d6e8a1b3c5d7f90e2a4b6c8d0e2',
      dirty: false,
      shaShort: '71bd04c2..0a6f',
      action: '本地构建发布',
      time: '2026-12-30 16:16:02',
      operator: 'admin',
      size: '118.1 MB',
      exclusive: '12.4 MB',
    },
    {
      id: '20261229-142205-3d77c10',
      version: '0.1.9',
      remark: '审批轮次与锚点持久化验证包',
      gitSha: '3d77c10f9b8a76543210fedcba9876543210abcd',
      dirty: true,
      shaShort: 'c04e11b9..52d8',
      action: '跨机转推部署',
      time: '2026-12-29 14:23:11',
      operator: 'zhangwei',
      size: '116.4 MB',
      exclusive: '10.8 MB',
    },
    {
      id: '20261228-102418-61ab8f0',
      version: '0.2.0-beta.3',
      remark: '健康检查超时，已自动回滚服务',
      gitSha: '61ab8f0a2b4c6d8e0f1234567890abcdef123456',
      dirty: false,
      shaShort: 'aa81f2d0..4c9e',
      action: '本地构建发布',
      time: '2026-12-28 10:24:55',
      operator: 'admin',
      size: '118.4 MB',
      exclusive: '9.6 MB',
      failed: true,
    },
    {
      id: '20261220-091530-1a2b3c4',
      version: '',
      remark: '早期构建留存包（未写入 version）',
      gitSha: '1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d',
      dirty: false,
      shaShort: '4d2c8e10..9b31',
      action: '本地构建发布',
      time: '2026-12-20 09:16:02',
      operator: 'admin',
      size: '109.2 MB',
      exclusive: '14.1 MB',
    },
    {
      id: '20261218-164022-7f8e9d0',
      version: '',
      remark: '历史版本包（元数据无版本号）',
      gitSha: '7f8e9d0c2b4a698071625344536475869708192a',
      dirty: false,
      shaShort: '02af77c1..3e04',
      action: '本地构建发布',
      time: '2026-12-18 16:41:19',
      operator: 'admin',
      size: '108.7 MB',
      exclusive: '13.7 MB',
    },
    {
      id: '20261215-110845-2c5a9b8',
      version: '0.1.0-beta.1',
      remark: '早期灰度包，tar 包已清理（台账保留）',
      gitSha: '2c5a9b8e7d6c5b4a39281706f5e4d3c2b1a09876',
      dirty: false,
      shaShort: '',
      action: '本地构建发布',
      time: '2026-12-15 11:09:20',
      operator: 'admin',
      size: null,
      exclusive: null,
      packageDeleted: true,
    },
  ];

  const PROMOTE_CANDIDATES = [
    {
      version: '0.1.3',
      id: '20261229-094512-84e1c20',
      remark: '生产环境紧急修复包（尚未同步测试）',
      git: '84e1c20',
      size: '117.6 MB',
    },
    { version: '0.1.2', id: '20261226-151008-33f7b91', remark: '报表导出兼容修复', git: '33f7b91', size: '116.9 MB' },
    {
      version: '',
      id: '20261216-101522-6d20a5e',
      remark: '历史留存包（无版本号，随包原样转推）',
      git: '6d20a5e',
      size: '109.0 MB',
    },
  ];

  function esc(str) {
    return window.LC_UI.esc(str);
  }
  function icon(name, size) {
    return window.LC_UI.icon(name, size);
  }

  function validateVersion(raw) {
    const v = String(raw || '').trim();
    if (!v) return { ok: false, msg: '版本号不能为空（必填）' };
    if (v.length > 50) return { ok: false, msg: '版本号不能超过 50 个字符' };
    const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
    if (!semver.test(v)) return { ok: false, msg: '格式不正确：需为 x.y.z，可带 -beta.1 后缀' };
    return { ok: true, msg: '格式正确' };
  }

  function shortGit(sha) {
    return (sha || '').slice(0, 7) || '—';
  }

  function versionCellHtml(row, variant) {
    if (!row.version) {
      return `<span class="ver-empty" title="历史版本包元数据未包含 version 字段">—</span>`;
    }
    if (variant === 'C') {
      return `<span class="ver-tag-badge" title="版本号 ${esc(row.version)}（包元数据 version）">${esc(row.version)}</span>`;
    }
    if (variant === 'B') {
      return `<span class="ver-cell-b mono">${esc(row.version)}</span>`;
    }
    return `<div class="ver-cell-wrap">
      <span class="ver-cell-strong mono">${esc(row.version)}</span>
      ${row.isCurrent ? '<span class="ver-current-mini">当前</span>' : ''}
    </div>`;
  }

  function filteredVersions(S) {
    const kw = (S.keyword || '').trim().toLowerCase();
    return VERSIONS.filter((row) => {
      if (S.statusFilter === 'available' && (row.isCurrent || row.packageDeleted)) return false;
      if (S.statusFilter === 'deleted' && !row.packageDeleted) return false;
      if (!kw) return true;
      return (
        (row.version || '').toLowerCase().includes(kw) ||
        row.id.toLowerCase().includes(kw) ||
        (row.gitSha || '').toLowerCase().includes(kw) ||
        (row.remark || '').toLowerCase().includes(kw)
      );
    });
  }

  function columnsFor(variant) {
    const map = {
      check: { key: 'check', width: 36, title: '' },
      version: { key: 'version', width: 124, title: '版本号' },
      pkg: { key: 'pkg', width: null, title: '版本包（不可变标识）' },
      status: { key: 'status', width: 128, title: '运行状态' },
      git: { key: 'git', width: 128, title: 'Git / 包指纹' },
      deploy: { key: 'deploy', width: 212, title: '最近部署方式与时间' },
      size: { key: 'size', width: 116, title: '包体积' },
      actions: { key: 'actions', width: 224, title: '操作' },
    };
    const order =
      variant === 'B'
        ? ['check', 'pkg', 'version', 'status', 'git', 'deploy', 'size', 'actions']
        : ['check', 'version', 'pkg', 'status', 'git', 'deploy', 'size', 'actions'];
    return order.map((k) => map[k]);
  }

  function tbodyHtml(S) {
    const rows = filteredVersions(S);
    if (!rows.length) {
      return `<tr><td colspan="8" class="rm-muted" style="text-align:center;padding:24px">没有匹配的版本记录（支持搜索版本号、releaseId、Git SHA、备注）</td></tr>`;
    }
    return rows
      .map((row) => {
        const trClass = row.isCurrent ? 'current-row' : row.packageDeleted ? 'deleted-row' : '';
        const cells = {
          check: `<td><input type="checkbox" class="rm-checkbox" data-act="row-check" data-id="${row.id}" aria-label="选择版本 ${esc(row.version || row.id)}" ${S.selected.includes(row.id) ? 'checked' : ''} ${row.isCurrent || row.packageDeleted ? 'disabled' : ''} /></td>`,
          version: `<td>${versionCellHtml(row, S.variant)}</td>`,
          pkg: `<td>
            <div class="mono release-id-text rm-strong" style="${row.packageDeleted ? 'color: var(--lc-text-2);' : ''}" title="不可变 releaseId：${row.id}">${row.id}</div>
            <div class="rm-subline" title="${esc(row.remark)}">${esc(row.remark)}</div>
          </td>`,
          status: `<td>
            ${row.isCurrent ? '<span class="rm-badge green"><i class="rm-dot"></i>运行中</span>' : row.packageDeleted ? '<span class="rm-badge">包已物理删除</span>' : '<span class="rm-badge">可切换</span>'}
            ${row.isPrevious && !row.isCurrent ? '<div class="badge-sub"><span class="rm-badge amber">上一回退版本</span></div>' : ''}
            ${row.failed ? '<div class="badge-sub"><span class="rm-badge red">上次发布失败</span></div>' : ''}
          </td>`,
          git: `<td>
            <span class="mono rm-text-2">${shortGit(row.gitSha)}</span>
            ${row.dirty ? '<span class="rm-badge amber" style="margin-left:2px" title="构建时工作区存在未提交改动">dirty</span>' : ''}
            <div class="rm-subline mono" title="${row.shaShort ? 'SHA-256 ' + row.shaShort : ''}">${row.shaShort || '—'}</div>
          </td>`,
          deploy: `<td>
            <div class="rm-text-2" style="font-size:12px;line-height:16px">${row.action}</div>
            <div class="rm-subline mono" title="${row.time} · ${row.operator}">${row.time} · ${row.operator}</div>
          </td>`,
          size: `<td>
            <div class="mono" style="font-size:12px;line-height:16px">${row.packageDeleted ? '—' : row.size}</div>
            <div class="rm-subline">${row.packageDeleted || row.exclusive === '—' ? '' : '独占 ' + row.exclusive}</div>
          </td>`,
          actions: `<td><div class="row-actions">${
            row.packageDeleted
              ? '<button type="button" class="rm-btn text" disabled>已不可切换</button><button type="button" class="rm-btn text" data-act="row-detail" data-id="' +
                row.id +
                '">台账</button>'
              : row.isCurrent
                ? '<span class="rm-muted" style="font-size:12px;padding:0 4px">当前运行中</span><button type="button" class="rm-btn text" data-act="row-detail" data-id="' +
                  row.id +
                  '">台账</button><button type="button" class="rm-btn text danger" disabled title="当前运行版本不可删除">物理删除</button>'
                : '<button type="button" class="rm-btn text" data-act="row-switch" data-id="' +
                  row.id +
                  '">切换到该版本</button><button type="button" class="rm-btn text danger" data-act="row-delete" data-id="' +
                  row.id +
                  '">物理删除</button><button type="button" class="rm-btn text" data-act="row-detail" data-id="' +
                  row.id +
                  '">台账</button>'
          }</div></td>`,
        };
        return `<tr class="${trClass}" data-release-row="${row.id}">${columnsFor(S.variant)
          .map((c) => cells[c.key])
          .join('')}</tr>`;
      })
      .join('');
  }

  function tableBoxHtml(S) {
    const cols = columnsFor(S.variant);
    const filtered = filteredVersions(S);
    const selectable = filtered.filter((v) => !v.isCurrent && !v.packageDeleted);
    const allChecked = selectable.length > 0 && selectable.every((v) => S.selected.includes(v.id));
    return `<div class="rm-table-box" data-testid="release-version-table-box">
      <div class="rm-table-toolbar">
        <div class="rm-row">
          <input class="rm-input" style="width:220px" placeholder="搜索版本号 / Git SHA / 备注" aria-label="搜索版本号 / Git SHA / 备注" data-input="release-keyword" value="${esc(S.keyword)}" />
          <select class="rm-input" style="width:132px" aria-label="版本状态筛选" data-change="release-status">
            <option value="all" ${S.statusFilter === 'all' ? 'selected' : ''}>全部版本状态</option>
            <option value="available" ${S.statusFilter === 'available' ? 'selected' : ''}>可切换</option>
            <option value="deleted" ${S.statusFilter === 'deleted' ? 'selected' : ''}>已删除台账</option>
          </select>
          <span class="rm-muted" style="font-size:12px">搜索已支持版本号 · 不按数量自动清理</span>
        </div>
        <div class="rm-row">
          <span class="rm-text-2" style="font-size:12px">已选 <b data-role="selected-count">${S.selected.length}</b> 项</span>
          <button type="button" class="rm-btn danger-plain sm" data-act="batch-delete" ${S.selected.length === 0 ? 'disabled' : ''} data-role="batch-delete-btn">批量物理删除</button>
          <button type="button" class="rm-btn sm" data-act="refresh-release" ${S.refreshing ? 'disabled' : ''}>${S.refreshing ? '刷新中…' : '刷新状态'}</button>
        </div>
      </div>
      <div class="rm-table-wrap">
        <table class="rm-table ver-table" data-testid="release-version-table">
          <colgroup>${cols.map((c) => `<col ${c.width ? `style="width:${c.width}px"` : ''} />`).join('')}</colgroup>
          <thead>
            <tr>${cols
              .map((c) => {
                if (c.key === 'check') {
                  return `<th><input type="checkbox" class="rm-checkbox" data-act="toggle-all" aria-label="全选可删除版本" ${allChecked ? 'checked' : ''} /></th>`;
                }
                const titleAttr =
                  c.key === 'version' ? ' title="版本号取自包元数据 version；releaseId 仍是唯一不可变标识"' : '';
                return `<th${titleAttr}>${c.title}</th>`;
              })
              .join('')}</tr>
          </thead>
          <tbody data-role="release-tbody">${tbodyHtml(S)}</tbody>
        </table>
      </div>
      <div class="rm-table-footer">
        <span data-role="table-count">共 ${filtered.length} 个版本包 · 版本号用于阅读识别，releaseId 为不可变唯一标识</span>
        <span>第 1 / 1 页</span>
      </div>
    </div>`;
  }

  function currentCardKvHtml() {
    return `<div class="rm-kv-grid">
      <div>Git 提交：<b class="mono">${shortGit(CURRENT.gitSha)}</b> <span class="rm-muted">(${CURRENT.branch})</span></div>
      <div>构建时间：<b class="mono" title="${CURRENT.buildTimeIso}">${CURRENT.buildTime}</b></div>
      <div>部署方式：<b>${CURRENT.action}</b><span class="rm-text-2"> · ${CURRENT.operator}</span></div>
      <div>上线时间：<b class="mono">${CURRENT.onlineTime}</b></div>
      <div>访问域名：<b class="mono">${CURRENT.domain}</b></div>
      <div>包校验：<b class="mono" title="SHA-256 包指纹">SHA-256 ${CURRENT.shaShort}</b></div>
    </div>`;
  }

  function currentCardActionsHtml() {
    return `<div class="cur-actions">
      <button type="button" class="rm-btn primary" data-act="open-publish" data-mode="new" data-testid="release-publish-btn">＋ 构建并发布新版本</button>
      <button type="button" class="rm-btn plain-primary" data-act="open-publish" data-mode="existing" data-testid="release-promote-btn">部署已有版本包（跨机转推）</button>
    </div>`;
  }

  function currentCardLeftHtml(variant) {
    const headRow = `<div class="rm-row"><span class="rm-text-3" style="font-size:12px">当前运行版本</span><span class="rm-badge green">运行中（active）</span></div>`;
    if (variant === 'A') {
      return `<div>
        ${headRow}
        <div class="ver-big-row">
          <span class="ver-version-xl mono" data-testid="release-current-version">${CURRENT.version}</span>
          <span class="rm-badge">版本号</span>
        </div>
        <div class="ver-relid-sub"><span class="relid-key">releaseId</span><span>${CURRENT.id}</span></div>
        <div class="rm-subline" style="font-size:11.5px">${esc(CURRENT.remark)}</div>
      </div>`;
    }
    if (variant === 'B') {
      return `<div>
        ${headRow}
        <div class="ver-hero-row">
          <div class="ver-hero-left">
            <span class="ver-num-b mono">${CURRENT.version}</span>
            <span class="ver-tag-version">VERSION</span>
          </div>
          <div class="relid-mono-card" title="不可变版本标识 releaseId：${CURRENT.id}">
            <span class="relid-card-label">releaseId</span>
            <span class="relid-card-val">${CURRENT.id}</span>
            <button type="button" class="icon-copy-btn" data-act="copy" data-copy="${CURRENT.id}" aria-label="复制 releaseId" title="复制 releaseId">${icon('copy', 14)}</button>
          </div>
        </div>
        <div class="rm-subline" style="font-size:11.5px;margin-top:4px">${esc(CURRENT.remark)}</div>
      </div>`;
    }
    return `<div>
      ${headRow}
      <div class="ver-overline">版本号 <b>${CURRENT.version}</b><span class="rm-muted" style="font-size:11px">· 友好版本标识</span></div>
      <div class="rm-version-big mono" data-testid="release-current-id" title="不可变 releaseId">${CURRENT.id}</div>
      <div class="rm-subline" style="font-size:11.5px">${esc(CURRENT.remark)}</div>
    </div>`;
  }

  function summaryStripHtml(S) {
    return `<div class="ver-summary-strip" data-testid="version-summary-strip">
      <div class="vsum-left">
        <span class="vsum-ver">v${CURRENT.version}</span>
        <span class="vsum-state"><i class="rm-dot"></i>运行中</span>
      </div>
      <div class="vsum-mid" title="releaseId ${CURRENT.id} · 构建时间 ${CURRENT.buildTime}">
        <span><span class="vsum-label">releaseId</span>${CURRENT.id}</span>
        <span><span class="vsum-label">构建时间</span>${CURRENT.buildTime}</span>
      </div>
      <div class="vsum-right">
        <button type="button" class="rm-btn sm" data-act="locate-current">${icon('target', 14)}<span>${S.locatedCurrent ? '已定位当前行' : '定位当前版本行'}</span></button>
      </div>
    </div>`;
  }

  function kpiHtml() {
    return `<div class="rm-kpi-strip">
      <div class="rm-kpi">
        <div class="k-label">服务器系统盘 /</div>
        <div class="k-val mono">已用 42.6 GB / 99.5 GB</div>
        <div class="rm-meter"><i style="width:43%"></i></div>
        <div class="rm-subline">可用 56.9 GB · 低于 3GB 将拦截发布</div>
      </div>
      <div class="rm-kpi">
        <div class="k-label">内存占用（低内存调优）</div>
        <div class="k-val mono">1.42 GB / 3.74 GB</div>
        <div class="rm-meter amber"><i style="width:38%"></i></div>
        <div class="rm-subline">负载 0.18 / 0.24 / 0.21 · 单 worker 运行</div>
      </div>
      <div class="rm-kpi">
        <div class="k-label">后端运行实例</div>
        <div class="k-val mono">127.0.0.1:7001</div>
        <div class="rm-meter"><i style="width:18%"></i></div>
        <div class="rm-subline">独立库 lingcraft_oa_test · 状态 active</div>
      </div>
      <div class="rm-kpi">
        <div class="k-label">发布前数据库备份</div>
        <div class="k-val mono" style="font-size:12px">38.6 MB · 2026-12-31 11:45:22</div>
        <div class="rm-meter"><i style="width:64%"></i></div>
        <div class="rm-subline">自动备份保留最近 20 份</div>
      </div>
    </div>`;
  }

  function topbarHtml(S) {
    const titleHtml =
      S.variant === 'A'
        ? `<div class="ver-title-wrap"><h2>发布管理</h2><span class="ver-top-pill" data-testid="top-version-pill" title="当前运行版本号"><span class="ver-top-key">当前版本</span><span class="ver-top-val">v${CURRENT.version}</span></span></div>`
        : '<h2>发布管理</h2>';
    return `<div class="rm-topbar">
      <div class="rm-heading">
        <div>
          ${titleHtml}
          <div class="rm-sub">平台代码版本发布 · 版本切换与回退 · SSL 证书运维（不覆盖业务数据库）</div>
        </div>
        <div class="rm-heading-actions">
          <span class="rm-role-pill" data-testid="release-runtime-env"><i class="rm-dot"></i>运行环境：开发环境</span>
          <button type="button" class="rm-btn" data-act="proto-tip" data-msg="「同步测试环境数据」非本次版本设计范围">同步测试环境数据</button>
          <button type="button" class="rm-btn danger-plain" data-act="proto-tip" data-msg="「同步生产环境数据」非本次版本设计范围">同步生产环境数据</button>
        </div>
      </div>
      <div class="rm-tabs" role="tablist" aria-label="发布管理页签">
        <button type="button" role="tab" class="rm-tab ${S.releaseTab === 'test' ? 'active' : ''}" aria-selected="${S.releaseTab === 'test'}" data-act="release-tab" data-tab="test">测试环境<span class="rm-tab-count">8</span></button>
        <button type="button" role="tab" class="rm-tab ${S.releaseTab === 'prod' ? 'active' : ''}" aria-selected="${S.releaseTab === 'prod'}" data-act="release-tab" data-tab="prod">生产环境<span class="rm-tab-count">5</span></button>
        <button type="button" role="tab" class="rm-tab" aria-selected="false" data-act="release-tab" data-tab="server">服务器与证书</button>
      </div>
    </div>`;
  }

  function renderDialog(S) {
    const isNew = S.publishMode === 'new';
    const title = isNew ? '构建并发布新版本' : '部署已有版本包（跨机转推）';
    const targetEnv = S.publishTarget || 'test';
    const sourceEnv = targetEnv === 'prod' ? 'test' : 'prod';
    const envName = (k) => (k === 'prod' ? '生产环境' : '测试环境');
    const domainOf = (k) => (k === 'prod' ? 'oa.lingcraft.local' : 'test-oa.lingcraft.local');
    const portOf = (k) => (k === 'prod' ? '7002' : '7001');
    const v = validateVersion(S.pubVersion);

    const remarkField = `<div class="rm-field">
      <label class="rm-field-label" for="pub-remark-input">版本备注（写入不可变版本包元数据，可选）</label>
      <input id="pub-remark-input" type="text" class="rm-input" style="width:100%" data-input="pub-remark" maxlength="200" placeholder="填写本次版本说明（可选）" value="${esc(S.remark)}" />
    </div>`;

    let versionSection = '';
    if (S.variant === 'A') {
      versionSection = `<div class="rm-field" data-field="version">
        <div class="ver-field-head">
          <label class="rm-field-label" for="pub-version-input">版本号 <span style="color:var(--lc-danger)">*</span></label>
          <span class="ver-label-hint">默认 <code>package.json</code></span>
        </div>
        <input id="pub-version-input" type="text" class="rm-input ver-input" style="width:100%" data-input="pub-version" value="${esc(S.pubVersion)}" maxlength="50" autocomplete="off" spellcheck="false" placeholder="例如 0.2.0 或 0.2.0-beta.1" />
        <div class="ver-help-row">
          <span class="ver-help-main">默认取自项目根目录 package.json 的 version，本次发布可修改</span>
          <span class="ver-help-side" data-ver-feedback>${versionFeedbackHtml(S)}</span>
        </div>
        <div class="ver-relation-note">格式：x.y.z，可带 -beta.1 后缀（最长 50 字符） · 版本号允许重复，releaseId 仍是唯一不可变标识</div>
      </div>`;
    } else if (S.variant === 'B') {
      versionSection = `<div class="ver-info-group" data-field="version-group">
        <div class="ver-group-head">
          <span class="ver-group-title">版本信息</span>
          <span data-ver-state-chip>${versionChipHtml(S)}</span>
        </div>
        <div class="rm-field">
          <label class="rm-field-label" for="pub-version-input">版本号 <span style="color:var(--lc-danger)">*</span></label>
          <div class="ver-affix-reset">
            <input id="pub-version-input" type="text" class="rm-input ver-input" data-input="pub-version" value="${esc(S.pubVersion)}" maxlength="50" autocomplete="off" spellcheck="false" />
            <button type="button" class="ver-reset-btn" data-act="reset-version" title="恢复为根 package.json 的默认版本号">重置为默认 ${DEFAULT_VERSION}</button>
          </div>
          <div class="ver-help-row">
            <span class="ver-help-main">默认取自项目根目录 package.json 的 version，本次发布可修改</span>
            <span class="ver-help-side" data-ver-feedback>${versionFeedbackHtml(S)}</span>
          </div>
        </div>
        <div class="rm-field">
          <label class="rm-field-label" for="pub-remark-input">版本备注（写入不可变版本包元数据，可选）</label>
          <input id="pub-remark-input" type="text" class="rm-input" style="width:100%" data-input="pub-remark" maxlength="200" placeholder="填写本次版本说明（可选）" value="${esc(S.remark)}" />
        </div>
        <div class="ver-relation-note" style="margin-top:4px">格式 x.y.z（可带 -beta.1 后缀，最长 50 字符） · 版本号可重复，releaseId 唯一标识版本包</div>
      </div>`;
    } else {
      versionSection = `<div class="rm-field" data-field="version">
        <div class="ver-field-head">
          <label class="rm-field-label" for="pub-version-input">版本号 <span style="color:var(--lc-danger)">*</span></label>
          <span class="ver-label-hint">默认 <code>0.2.0</code> · package.json</span>
        </div>
        <div class="ver-v-group ${v.ok ? '' : 'is-invalid'}" data-ver-group>
          <span class="ver-v-prefix" aria-hidden="true">v</span>
          <input id="pub-version-input" type="text" class="rm-input ver-input" data-input="pub-version" value="${esc(S.pubVersion)}" maxlength="50" autocomplete="off" spellcheck="false" aria-describedby="ver-format-hint" />
        </div>
        <div class="ver-help-row">
          <span class="ver-help-main" data-ver-feedback>${versionFeedbackHtml(S)}</span>
          <span class="ver-help-side">默认取自 package.json，可修改</span>
        </div>
        <div class="ver-format-examples" id="ver-format-hint">
          <span>格式 x.y.z（可带 -beta.1，存储不含 v）：</span>
          <span>合法 <code class="is-good">0.2.0</code> <code class="is-good">0.2.0-beta.1</code></span>
          <span>非法示例 <code class="is-bad">0.2</code> <code class="is-bad">v0.2.0</code></span>
        </div>
        <div class="ver-relation-note">版本号写入包元数据用于识别，唯一标识仍为 releaseId；手动修改不会改动仓库根 package.json。</div>
      </div>`;
    }

    const targetCards = (promote) => `<div class="rm-radio-cards">
      ${['test', 'prod']
        .map((k) => {
          const active = targetEnv === k;
          const sub = promote ? `源：${envName(k === 'prod' ? 'test' : 'prod')}` : `${domainOf(k)} · 端口 ${portOf(k)}`;
          const title = promote ? `转推到：${envName(k)}` : envName(k);
          return `<div class="rm-radio-card ${active ? 'active' : ''}" role="radio" aria-checked="${active}" tabindex="0" data-act="pub-target" data-target="${k}">
            <div class="rc-title"><span>${title}</span>${
              active
                ? '<span class="rm-badge amber">已选</span>'
                : !promote && k === 'prod'
                  ? '<span class="rm-badge red">谨慎</span>'
                  : ''
            }</div>
            <div class="rc-sub mono">${esc(sub)}</div>
          </div>`;
        })
        .join('')}
    </div>`;

    const bodyModeHtml = isNew
      ? `<div class="rm-field">
          <label class="rm-field-label">目标环境（仅开发环境可发起构建与发布）</label>
          ${targetCards(false)}
        </div>
        ${versionSection}
        ${S.variant === 'B' ? '' : remarkField}`
      : `<div class="rm-banner">
          <span class="rm-banner-icon rm-signal-text">i</span>从${envName(sourceEnv)}转推已有版本包到${envName(targetEnv)}（SHA-256 一致、不重编译）。<b>版本号随包流转、无需填写</b>，releaseId 保持不变。
        </div>
        <div class="rm-field">
          <div class="rm-spread" style="margin-bottom:6px">
            <label class="rm-field-label" style="margin-bottom:0">选择目标环境与源版本包（当前目标：${envName(targetEnv)}）</label>
          </div>
          <div style="margin-bottom:8px">${targetCards(true)}</div>
          <div class="rm-subline" style="margin-bottom:6px">源：${envName(sourceEnv)}（${domainOf(sourceEnv)}） · 示例候选包</div>
          <div class="promote-list">
            ${PROMOTE_CANDIDATES.map(
              (
                c,
              ) => `<div class="rm-radio-card promote-item ${S.existingSelected === c.id ? 'active' : ''}" role="radio" aria-checked="${S.existingSelected === c.id}" tabindex="0" data-act="promote-select" data-id="${c.id}">
                <div class="rc-title">
                  <span class="rm-row" style="gap:8px">
                    <input type="radio" name="promote-candidate" class="rm-checkbox" ${S.existingSelected === c.id ? 'checked' : ''} tabindex="-1" aria-label="选择 ${c.id}" />
                    <span class="promote-ver-chip" title="原包版本号">${c.version ? '版本 ' + esc(c.version) : '版本 —'}</span>
                    <span class="promote-id">${c.id}</span>
                  </span>
                  <span class="rm-badge ${S.existingSelected === c.id ? 'amber' : ''}">${S.existingSelected === c.id ? '已选' : '可选'}</span>
                </div>
                <div class="rc-sub">${esc(c.remark)} · Git ${c.git} · 约 ${c.size}</div>
              </div>`,
            ).join('')}
          </div>
        </div>`;

    return `<div class="rm-overlay" data-testid="release-publish-overlay">
      <div class="rm-modal" role="dialog" aria-modal="true" aria-labelledby="publish-dialog-title" data-testid="release-publish-dialog">
        <div class="rm-modal-head">
          <h3 id="publish-dialog-title">${title}</h3>
          <button type="button" class="rm-modal-close" aria-label="关闭发布弹窗" data-act="close-dialog">${icon('close', 16)}</button>
        </div>
        <div class="rm-modal-body">
          <div class="rm-row" style="margin-bottom:12px">
            <div class="rm-seg" role="tablist" aria-label="发布方式">
              <button type="button" role="tab" aria-selected="${isNew}" class="${isNew ? 'active' : ''}" data-act="pub-mode" data-mode="new" data-testid="publish-mode-new">本地打新包发布</button>
              <button type="button" role="tab" aria-selected="${!isNew}" class="${!isNew ? 'active' : ''}" data-act="pub-mode" data-mode="existing" data-testid="publish-mode-existing">部署已有版本包</button>
            </div>
          </div>
          ${bodyModeHtml}
          <div class="rm-field-label" style="margin-top:4px;margin-bottom:6px">发布前自动预检与执行保障（执行时逐项落实）</div>
          <div class="rm-check-list">
            <div>本地构建与 tegg 模块 package.json 校验</div>
            <div>纯生产依赖已随包预装（Linux 纯 JS 可直接运行）</div>
            <div>目标机 SHA-256 完整性校验</div>
            <div>发布前自动 mysqldump 备份目标数据库</div>
            <div>原子切换 current 软链接 + 健康检查</div>
            <div>启动失败自动切回上一版本并恢复服务</div>
          </div>
          <div class="rm-banner warn" style="margin-top:10px;margin-bottom:0">发布只更新程序代码，<b>绝不覆盖</b>目标环境的表单、视图、流程定义与业务数据。同一环境同一时间仅允许一个部署任务。</div>
        </div>
        <div class="rm-modal-foot">
          <span class="rm-muted" style="font-size:11.5px">任务异步落库执行 · 浏览器关闭不会中断推送</span>
          <div class="rm-row">
            <button type="button" class="rm-btn" data-act="close-dialog">取消</button>
            <button type="button" class="rm-btn primary" data-act="submit-publish" data-testid="release-publish-submit">${isNew ? '开始构建并发布' : '开始转推并部署'}</button>
          </div>
        </div>
      </div>
    </div>`;
  }

  function versionFeedbackHtml(S) {
    const r = validateVersion(S.pubVersion);
    if (S.variant === 'C') {
      return r.ok
        ? `<span class="ver-status-ok">✓ 格式正确，将写入包元数据 version</span>`
        : `<span class="ver-status-err">✕ ${esc(r.msg)}</span>`;
    }
    return r.ok
      ? `<span class="ver-status-ok">✓ 格式正确</span>`
      : `<span class="ver-status-err">✕ ${esc(r.msg)}</span>`;
  }

  function versionChipHtml(S) {
    const modified = String(S.pubVersion || '').trim() !== DEFAULT_VERSION;
    if (modified) {
      return `<span class="ver-modified-chip" data-testid="modified-version-chip">已修改版本号 <span class="mono" style="font-weight:500">默认 ${DEFAULT_VERSION}</span></span>`;
    }
    return `<span class="ver-clean-chip" data-testid="default-version-chip">默认版本 · 与 package.json 一致</span>`;
  }

  function render(S) {
    return `<div class="release-manage-view variant-${S.variant}" data-testid="release-manage-view" data-variant="${S.variant}">
      ${topbarHtml(S)}
      <div class="rm-content" data-role="release-scroll">
        <div class="rm-banner">
          <span class="rm-banner-icon rm-signal-text">i</span>当前为开发环境：可构建新程序包推送测试/生产，或将测试机已有版本包原样转推生产。版本包在本地预装纯生产依赖，服务器解压即用、零安装。
        </div>
        ${S.variant === 'C' ? summaryStripHtml(S) : ''}
        <div class="rm-card rm-current-card" data-testid="release-current-card">
          ${currentCardLeftHtml(S.variant)}
          ${currentCardKvHtml()}
          ${currentCardActionsHtml()}
        </div>
        ${kpiHtml()}
        ${tableBoxHtml(S)}
      </div>
      ${S.dialogOpen ? renderDialog(S) : ''}
    </div>`;
  }

  window.LC_RELEASE_VIEW = {
    DEFAULT_VERSION,
    CURRENT,
    VERSIONS,
    validateVersion,
    render,
    renderDialog,
    versionFeedbackHtml,
    versionChipHtml,
    filteredVersions,
    tbodyHtml,
  };
})();
