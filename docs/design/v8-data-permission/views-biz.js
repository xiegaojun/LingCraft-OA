/* 页面 4：业务侧效果预览（客户台账视图 + 我的待办 + 本月业绩看板 + 记录只读详情） */
/* global window */
(function () {
  'use strict';

  function ui() {
    return window.LC_UI;
  }
  function data() {
    return window.LC_DATA;
  }
  function esc(v) {
    return ui().esc(v);
  }

  function viewerInfo(S) {
    if (S.viewer === 'admin') return { account: 'admin', name: 'admin', restricted: false };
    if (S.viewer === 'unrestricted') return { account: 'zhangsan', name: '张三', restricted: false };
    return { account: 'zhangsan', name: '张三', restricted: true };
  }

  function allRecords(S) {
    const base = data().BIZ_RECORDS.filter((r) => !(S.bizDeletedIds || []).includes(r.id));
    return (S.bizExtraRows || []).concat(base).slice().sort((a, b) => (a.time < b.time ? 1 : a.time > b.time ? -1 : 0));
  }

  function visibleRecords(S) {
    const v = viewerInfo(S);
    const kw = String(S.bizKeyword || '').trim().toLowerCase();
    return allRecords(S).filter((r) => {
      if (v.restricted && r.creatorAccount !== v.account) return false;
      if (kw && !`${r.name} ${r.contact}`.toLowerCase().includes(kw)) return false;
      return true;
    });
  }

  function money(n) {
    return '¥' + Number(n).toLocaleString('en-US');
  }

  function statusTagType(status) {
    if (status === '已成交') return 'success';
    if (status === '跟进中' || status === '审批中') return 'warning';
    return 'info';
  }

  function ledgerWindowHtml(S) {
    const rows = visibleRecords(S);
    if (S.bizSelectedId && !rows.some((r) => r.id === S.bizSelectedId)) {
      S.bizSelectedId = null;
    }
    const cols = [
      { key: 'check', width: '40px', center: true, title: ui().checkboxHtml({ checked: false, act: 'biz-tip-select', label: '全选（原型演示行点击勾选）' }) },
      { key: 'name', width: null, title: '客户名称' },
      { key: 'contact', width: '88px', title: '联系人' },
      { key: 'amount', width: '122px', title: '合同金额', right: true },
      { key: 'creator', width: '92px', title: '创建人' },
      { key: 'time', width: '160px', title: '创建时间' },
      { key: 'status', width: '92px', title: '状态', center: true },
    ];

    const bodyRows = rows.length
      ? rows
          .map((r) => {
            const selected = S.bizSelectedId === r.id;
            const cells = {
              check: `<td class="align-center">${ui().checkboxHtml({ checked: selected, act: 'biz-check-row', id: r.id, label: `选择 ${r.name}` })}</td>`,
              name: `<td><span class="cell-strong" title="${esc(r.name)}">${esc(r.name)}</span></td>`,
              contact: `<td>${esc(r.contact)}</td>`,
              amount: `<td class="align-right mono">${money(r.amount)}</td>`,
              creator: `<td>${esc(r.creator)}</td>`,
              time: `<td class="mono">${esc(r.time)}</td>`,
              status: `<td class="align-center">${ui().tagHtml(r.status, statusTagType(r.status))}</td>`,
            };
            return `<tr class="${selected ? 'is-selected' : ''}" style="cursor:pointer" data-act="biz-row-click" data-id="${r.id}">${cols
              .map((c) => cells[c.key])
              .join('')}</tr>`;
          })
          .join('')
      : `<tr><td colspan="${cols.length}" style="text-align:center;padding:40px;color:var(--lc-text-3)">暂无数据</td></tr>`;

    const colgroup = `<colgroup>${cols.map((c) => `<col ${c.width ? `style="width:${c.width}"` : ''} />`).join('')}</colgroup>`;
    const thead = `<thead><tr>${cols.map((c) => `<th class="${c.center ? 'align-center' : c.right ? 'align-right' : ''}">${c.title}</th>`).join('')}</tr></thead>`;

    const body = `<div class="view-runtime-page" data-testid="view-runtime-view">
      <header class="runtime-header" data-testid="biz-toolbar">
        <strong class="runtime-view-name">客户台账</strong>
        <button type="button" class="el-button el-button--small el-button--primary" data-act="biz-add">新增</button>
        <button type="button" class="el-button el-button--small" data-act="biz-edit">编辑</button>
        <button type="button" class="el-button el-button--small" data-act="biz-delete">删除</button>
        <button type="button" class="el-button el-button--small" data-act="biz-view">查看</button>
        <button type="button" class="el-button el-button--small" data-act="biz-import">导入</button>
        <button type="button" class="el-button el-button--small" data-act="biz-export">导出</button>
        <span class="runtime-toolbar-spacer"></span>
        <div class="el-input is-small" style="width:178px"><input class="el-input__inner" placeholder="客户名称 / 联系人" value="${esc(ui().draftVal(S, 'bizKeyword', ''))}" data-draft="bizKeyword" data-enter-search="biz" aria-label="搜索客户" /></div>
        <button type="button" class="el-button el-button--small" data-act="biz-search">搜索</button>
      </header>
      <div class="lc-table-box" data-testid="biz-ledger-box">
        <div class="lc-table-wrap">
          <table class="lc-table b-table" data-testid="biz-ledger-table">
            ${colgroup}${thead}
            <tbody>${bodyRows}</tbody>
          </table>
        </div>
      </div>
      <footer class="list-footer">
        <span></span>
        <div class="el-pagination" data-testid="biz-pagination">
          <span data-testid="biz-total">共 ${rows.length} 条</span>
          <div class="el-select is-small" style="width:96px"><div class="el-select__wrapper"><span>10条/页</span><span class="el-select__suffix">${ui().icon('chevronDown', 12)}</span></div></div>
          <button type="button" class="page-btn" aria-label="上一页">‹</button>
          <button type="button" class="page-btn is-active">1</button>
          <button type="button" class="page-btn" aria-label="下一页">›</button>
        </div>
      </footer>
    </div>`;

    return window.LC_SHELL.windowShellHtml({
      title: '客户台账（视图）',
      iconName: 'briefcase',
      bodyHtml: body,
      extraClass: 'biz-main-window',
    });
  }

  function sideCardsHtml() {
    const todoCount = data().TODOS.length;
    const todosHtml = data()
      .TODOS.map(
        (t) => `<button type="button" class="todo-item" data-act="biz-open-todo" data-id="${t.id}" data-testid="todo-item-${t.id}">
          <div class="todo-item-top">
            <span class="todo-item-title">${esc(t.title)}</span>
            ${ui().tagHtml('待审批', 'warning')}
          </div>
          <div class="todo-item-meta">
            <span>客户：${esc(t.summary)}</span>
            <span>发起人：${esc(t.initiator)} · 审批人：${esc(t.approver)}</span>
            <span>当前节点：${esc(t.node)} · 到达 ${esc(t.arrivedAt.slice(5, 16))}</span>
          </div>
        </button>`,
      )
      .join('');

    return `<aside class="biz-side-stack" aria-label="工作台组件预览">
      <section class="biz-side-card todo-card">
        <header class="side-card-head">
          <span class="side-card-icon">${ui().icon('bell', 14)}</span>
          <span class="side-card-title">我的待办</span>
          ${ui().tagHtml(String(todoCount), 'warning')}
          <button type="button" class="side-card-link" data-act="proto-tip" data-msg="原型提示：进入工作台「我的待办」完整列表">全部</button>
        </header>
        <div class="side-card-body">${todosHtml}</div>
      </section>
      <section class="biz-side-card dash-card">
        <header class="side-card-head">
          <span class="side-card-icon">${ui().icon('chart', 14)}</span>
          <span class="side-card-title">本月业绩看板</span>
          <button type="button" class="side-card-link" data-act="proto-tip" data-msg="原型提示：打开销售业绩分析看板">详情</button>
        </header>
        <div class="side-card-body" style="flex:1;display:flex;flex-direction:column">
          <div class="kpi-hero">
            <div class="kpi-label">本月合同总额</div>
            <div class="kpi-value-xl" data-testid="dashboard-amount">¥1,280,000</div>
            <div class="kpi-trend">较上月同期 +12.4% · 已回款 ¥864,500</div>
          </div>
          <div class="kpi-mini-grid">
            <div class="kpi-mini"><div class="k-label">回款总额</div><div class="k-val" style="font-size:12.5px">¥864,500</div></div>
            <div class="kpi-mini"><div class="k-label">新增客户</div><div class="k-val">46 家</div></div>
            <div class="kpi-mini"><div class="k-label">成交客户</div><div class="k-val">28 家</div></div>
          </div>
          <div class="bar-list">
            <div class="bar-row"><span>华东</span><div class="bar-track"><div class="bar-fill" style="width:100%"></div></div><span class="bar-val">¥52.0万</span></div>
            <div class="bar-row"><span>华南</span><div class="bar-track"><div class="bar-fill" style="width:78.8%"></div></div><span class="bar-val">¥41.0万</span></div>
            <div class="bar-row"><span>华北</span><div class="bar-track"><div class="bar-fill" style="width:67.3%"></div></div><span class="bar-val">¥35.0万</span></div>
          </div>
          <div style="margin-top:auto;padding-top:12px">
            <div class="kpi-label" style="margin-bottom:8px">近 6 个月合同额趋势（万元）</div>
            <div style="display:flex;align-items:flex-end;justify-content:space-between;height:78px;padding:0 6px;border-bottom:1px solid var(--lc-border)">
              ${[
                { m: '8月', v: 68, h: 44 },
                { m: '9月', v: 76, h: 50 },
                { m: '10月', v: 64, h: 42 },
                { m: '11月', v: 92, h: 60 },
                { m: '12月', v: 114, h: 68 },
                { m: '1月', v: 128, h: 76, now: true },
              ]
                .map(
                  (b) => `<div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:4px;height:100%;justify-content:flex-end">
                    <span class="mono" style="font-size:10px;color:${b.now ? 'var(--lc-signal-text)' : 'var(--lc-text-3)'}">${b.v}</span>
                    <div style="width:22px;height:${b.h * 0.56}px;border-radius:3px 3px 0 0;background:${b.now ? 'var(--lc-signal)' : 'var(--lc-brand)'}"></div>
                  </div>`,
                )
                .join('')}
            </div>
            <div style="display:flex;justify-content:space-between;padding:4px 4px 0;font-size:10.5px;color:var(--lc-text-3)">
              <span style="width:16.6%;text-align:center">8月</span><span style="width:16.6%;text-align:center">9月</span><span style="width:16.6%;text-align:center">10月</span><span style="width:16.6%;text-align:center">11月</span><span style="width:16.6%;text-align:center">12月</span><span style="width:16.6%;text-align:center;color:var(--lc-signal-text)">1月</span>
            </div>
          </div>
        </div>
      </section>
    </aside>`;
  }

  function findContact(customerName) {
    const r = data().BIZ_RECORDS.find((item) => customerName.indexOf(item.name.slice(0, 6)) === 0 || item.name === customerName);
    return r ? r.contact : '—';
  }

  function readonlyModalHtml(S) {
    if (!S.readOnlyTodoId && !S.readOnlyRecordId) return '';

    let titleSub;
    let fields;
    let stepsHtml;

    if (S.readOnlyTodoId) {
      const t = data().TODOS.find((item) => item.id === S.readOnlyTodoId) || data().TODOS[0];
      titleSub = ' · 销售合同审批';
      fields = [
        { k: '客户名称', v: t.summary },
        { k: '联系人', v: findContact(t.summary) },
        { k: '合同金额', v: t.amount },
        { k: '申请折扣', v: t.discount },
        { k: '发起人', v: `${t.initiator}（${t.dept}）` },
        { k: '单据编号', v: t.orderNo, mono: true },
        { k: '申请事由', v: t.reason, full: true },
      ];
      const reviewer = t.initiator === '王五' ? '张启明' : '王五';
      const reviewerRole = t.initiator === '王五' ? '销售中心复核' : '部门经理审批';
      stepsHtml = `<div class="flow-steps">
        <div class="flow-step"><i class="flow-dot"></i><div class="flow-body">
          <div class="flow-line"><span>发起申请 · ${esc(t.initiator)}</span>${ui().tagHtml('已提交', 'success')}<span class="flow-time mono">2026-12-31 09:18</span></div>
          <div class="flow-opinion">提交审批，报价单与客户资信附件已上传（3 个）。</div>
        </div></div>
        <div class="flow-step"><i class="flow-dot"></i><div class="flow-body">
          <div class="flow-line"><span>${esc(reviewerRole)} · ${esc(reviewer)}</span>${ui().tagHtml('同意', 'success')}<span class="flow-time mono">2026-12-31 11:05</span></div>
          <div class="flow-opinion">审批意见：${esc(t.opinion)}</div>
        </div></div>
        <div class="flow-step"><i class="flow-dot current"></i><div class="flow-body">
          <div class="flow-line"><span>${esc(t.node)} · ${esc(t.approver)}</span>${ui().tagHtml('当前待处理', 'warning')}<span class="flow-time mono">${esc(t.arrivedAt)}</span></div>
          <div class="flow-opinion">当前节点尚未处理，审批意见将在处理后记录</div>
        </div></div>
      </div>`;
    } else {
      const rec = allRecords(S).find((r) => r.id === S.readOnlyRecordId) || data().BIZ_RECORDS[0];
      titleSub = ' · 客户台账记录';
      fields = [
        { k: '客户名称', v: rec.name },
        { k: '联系人', v: rec.contact },
        { k: '合同金额', v: money(rec.amount) },
        { k: '记录状态', v: rec.status },
        { k: '创建人', v: rec.creator },
        { k: '创建时间', v: rec.time, mono: true },
      ];
      stepsHtml =
        rec.status === '草稿'
          ? `<div style="font-size:12.5px;color:var(--lc-text-3);padding:8px 2px">该记录为草稿，暂未发起审批流程。</div>`
          : `<div class="flow-steps">
              <div class="flow-step"><i class="flow-dot"></i><div class="flow-body"><div class="flow-line"><span>发起申请 · ${esc(rec.creator)}</span>${ui().tagHtml('已提交', 'success')}<span class="flow-time mono">${esc(rec.time)}</span></div></div></div>
              <div class="flow-step"><i class="flow-dot ${rec.status === '已成交' ? '' : 'current'}"></i><div class="flow-body"><div class="flow-line"><span>审批处理</span>${ui().tagHtml(rec.status === '已成交' ? '已通过' : '审批中', rec.status === '已成交' ? 'success' : 'warning')}</div></div></div>
            </div>`;
    }

    return `<div class="desktop-overlay" data-testid="readonly-overlay">
      <div class="el-dialog" role="dialog" aria-modal="true" aria-label="记录只读详情" style="width:660px" data-testid="readonly-dialog">
        <div class="el-dialog__header">
          <h3 class="el-dialog__title" style="display:flex;align-items:center;gap:8px">记录只读详情<span style="font-size:12px;font-weight:400;color:var(--lc-text-3)">${esc(titleSub)}</span>${ui().tagHtml('只读', 'info')}</h3>
          <button type="button" class="el-dialog__headerbtn" data-act="biz-close-readonly" aria-label="关闭弹窗">${ui().icon('close', 15)}</button>
        </div>
        <div class="el-dialog__body">
          <div class="ro-grid">
            ${fields
              .map(
                (f) => `<div class="ro-item ${f.full ? 'is-full' : ''}"><div class="ro-k">${esc(f.k)}</div><div class="ro-v ${f.mono ? 'mono' : ''}">${esc(f.v)}</div></div>`,
              )
              .join('')}
          </div>
          <div class="ro-section-title">审批记录</div>
          ${stepsHtml}
        </div>
        <div class="el-dialog__footer">
          <button type="button" class="el-button el-button--primary" data-act="biz-close-readonly">关闭</button>
        </div>
      </div>
    </div>`;
  }

  function renderDesktop(S) {
    return ledgerWindowHtml(S) + sideCardsHtml() + readonlyModalHtml(S);
  }

  function findRowById(S, id) {
    return allRecords(S).find((r) => r.id === id) || null;
  }

  function canSeeRow(S, row) {
    const v = viewerInfo(S);
    return Boolean(row && (!v.restricted || row.creatorAccount === v.account));
  }

  function handleAction(act, el) {
    if (act.indexOf('biz-') !== 0) return false;
    const S = window.LC_APP.getState();
    const id = el.getAttribute('data-id');
    const v = viewerInfo(S);

    switch (act) {
      case 'biz-tip-select':
        window.LC_APP.toast('原型提示：点击表格行或行首勾选框选择一条记录');
        return true;
      case 'biz-row-click':
      case 'biz-check-row':
        S.bizSelectedId = S.bizSelectedId === id ? null : id;
        return true;
      case 'biz-open-todo':
        S.readOnlyTodoId = id || 'todo1';
        S.readOnlyRecordId = null;
        return true;
      case 'biz-close-readonly':
        S.readOnlyTodoId = null;
        S.readOnlyRecordId = null;
        return true;
      case 'biz-search':
        S.bizKeyword = String(S.drafts.bizKeyword || '').trim();
        return true;
      case 'biz-add': {
        const seq = (S.bizExtraRows || []).length + 1;
        const rec = {
          id: `extra_${Date.now()}`,
          name: `新开演示客户${seq}号有限公司`,
          contact: '演示联系人',
          amount: 68000,
          creator: v.name,
          creatorAccount: v.account,
          time: '2027-01-01 11:58',
          status: '草稿',
        };
        S.bizExtraRows = [rec].concat(S.bizExtraRows || []);
        S.bizSelectedId = rec.id;
        S.bizKeyword = '';
        delete S.drafts.bizKeyword;
        window.LC_APP.toast(`已在内存中新建一条客户草稿（创建人：${v.name}）`);
        return true;
      }
      case 'biz-view': {
        const row = findRowById(S, S.bizSelectedId);
        if (!row) {
          window.LC_APP.toast('请先选择要查看的客户记录');
          return true;
        }
        if (!canSeeRow(S, row)) {
          window.LC_APP.toast('记录不存在或已被删除');
          return true;
        }
        S.readOnlyRecordId = row.id;
        S.readOnlyTodoId = null;
        return true;
      }
      case 'biz-edit': {
        const row = findRowById(S, S.bizSelectedId);
        if (!row) {
          window.LC_APP.toast('请先选择要编辑的客户记录');
          return true;
        }
        if (!canSeeRow(S, row)) {
          window.LC_APP.toast('记录不存在或已被删除');
          return true;
        }
        window.LC_APP.toast(`打开编辑表单（只读预览原型未展开编辑页）：${row.name}`);
        return true;
      }
      case 'biz-delete': {
        const row = findRowById(S, S.bizSelectedId);
        if (!row) {
          window.LC_APP.toast('请先选择要删除的客户记录');
          return true;
        }
        if (!canSeeRow(S, row)) {
          window.LC_APP.toast('记录不存在或已被删除');
          return true;
        }
        S.bizDeletedIds = (S.bizDeletedIds || []).concat(row.id);
        S.bizSelectedId = null;
        window.LC_APP.toast(`已在内存中删除「${row.name}」`);
        return true;
      }
      case 'biz-import':
        window.LC_APP.toast('原型提示：导入记录会以当前登录人为 created_by 写入');
        return true;
      case 'biz-export':
        window.LC_APP.toast(`原型模拟：已导出当前列表可见的 ${visibleRecords(S).length} 条记录`);
        return true;
      default:
        return false;
    }
  }

  window.LC_BIZ_VIEW = { renderDesktop, handleAction };
})();
