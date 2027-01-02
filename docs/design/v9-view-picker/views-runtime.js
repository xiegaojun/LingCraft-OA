/* global window, document, setTimeout */
(function () {
  'use strict';

  const LCVP = window.LCVP;
  const { icon, esc, checkboxHtml, radioHtml, tagHtml, selectHtml } = LCVP;

  /* ==================== 触发器（A 文本框 / B 标签胶囊流 / C 视图图标摘要） ==================== */
  function triggerHtml(opts) {
    const S = LCVP.S;
    const context = opts.context || 'runtime';
    const isDesign = context === 'design';
    const multiple = opts.multiple != null ? opts.multiple : S.multiple;
    const variant = S.variant;
    const placeholder = opts.placeholder || S.placeholder || '请选择供应商选择';
    const stored = isDesign ? null : LCVP.currentStored();
    const items = LCVP.storedItemsArray(stored, multiple);
    const labelText = isDesign ? '' : LCVP.storedLabelText(stored, multiple);
    const disabled = !isDesign && S.disabled;
    const act = isDesign ? 'canvas-preview-trigger' : 'open-picker';
    const commonAttrs = isDesign
      ? `data-act="${act}" tabindex="-1" aria-disabled="true"`
      : `data-act="${act}"${disabled ? ' disabled' : ''} aria-label="选择供应商"`;
    const disCls = disabled ? ' is-disabled' : '';

    if (variant === 'B') {
      let inner;
      if (!labelText) {
        inner = `<span class="vp-trigger-text is-placeholder">${esc(placeholder)}</span><span class="vp-trigger-chevron" style="margin-left:auto">${icon('chevronDown', 14)}</span>`;
      } else {
        const pills = items.slice(0, 4).map((it) => `<span class="vp-trigger-pill" title="${esc(it.label)}">${esc(it.label)}</span>`).join('');
        const more = items.length > 4 ? `<span class="vp-trigger-pill" title="${esc(items.slice(4).map((x) => x.label).join('、'))}">+${items.length - 4}</span>` : '';
        inner = `${pills}${more}<span class="vp-trigger-more-hint">点击修改 ${icon('chevronDown', 12)}</span>`;
      }
      return `<button type="button" class="vp-trigger vp-trigger--b${disCls}" ${commonAttrs} style="${isDesign ? 'cursor:default' : ''}" title="${esc(labelText || placeholder)}">${inner}</button>`;
    }

    if (variant === 'C') {
      let text = labelText;
      if (multiple && items.length > 3) {
        text = `${items[0].label}、${items[1].label} 等 ${items.length} 项`;
      }
      return `<button type="button" class="vp-trigger vp-trigger--c${disCls}" ${commonAttrs} style="${isDesign ? 'cursor:default' : ''}" title="${esc(labelText || placeholder)}">
        <span class="vp-trigger--c-icon">${icon('viewPicker', 14)}</span>
        <span class="vp-trigger-text${text ? '' : ' is-placeholder'}">${esc(text || placeholder)}</span>
        <span class="vp-trigger-chevron">${icon('chevronDown', 14)}</span>
      </button>`;
    }

    // Variant A
    return `<button type="button" class="vp-trigger vp-trigger--a${disCls}" ${commonAttrs} style="${isDesign ? 'cursor:default' : ''}" title="${esc(labelText || placeholder)}">
      <span class="vp-trigger-text${labelText ? '' : ' is-placeholder'}">${esc(labelText || placeholder)}</span>
      <span class="vp-trigger-chevron">${icon('chevronDown', 14)}</span>
    </button>`;
  }

  /* ==================== 场景 1：运行时录入 ==================== */
  function flashCls(fieldName) {
    return LCVP.S.flashFields && LCVP.S.flashFields.has(fieldName) ? ' is-flash' : '';
  }

  function hostInputRow(label, key, opts) {
    const S = LCVP.S;
    const o = opts || {};
    return `<div class="biz-item${o.span2 ? ' is-span-2' : ''}${flashCls(key)}" data-flash-field="${esc(key)}">
      <div class="biz-label">${o.required ? '<span class="req">*</span>' : ''}${esc(label)}${o.tag ? tagHtml(o.tag, o.tagType || 'info') : ''}</div>
      <input type="${o.type || 'text'}" class="el-input__inner" value="${esc(S.hostFields[key] == null ? '' : S.hostFields[key])}" placeholder="${esc(o.placeholder || '请输入')}" data-input-act="host-field" data-key="${esc(key)}" aria-label="${esc(label)}" />
    </div>`;
  }

  function renderRuntimeScene() {
    const S = LCVP.S;
    const view = LCVP.getView(S.view);
    const bodyHtml = `<div class="biz-page${S.statePanel ? ' has-state-panel' : ''}">
      <div class="biz-sheet">
        <div class="biz-sheet-banner">
          <div>
            <div class="biz-sheet-title">采购申请单</div>
            <div class="biz-sheet-sub">采购管理 / 采购申请 · 录入态（当前填单人：张三）</div>
          </div>
          <div style="display:flex;align-items:center;gap:8px">
            ${tagHtml(S.required ? '含必填校验' : '草稿', 'info')}
            <button type="button" class="el-button el-button--small" data-act="runtime-save-draft">保存草稿</button>
            <button type="button" class="el-button el-button--small el-button--primary" data-act="runtime-submit">提交审批</button>
          </div>
        </div>
        <div class="biz-form-body">
          <div class="biz-form-grid">
            <div class="biz-item">
              <div class="biz-label">申请单号 ${tagHtml('流水号', 'info')}</div>
              <input type="text" class="el-input__inner" disabled placeholder="保存后自动生成" aria-label="申请单号" />
            </div>
            <div class="biz-item">
              <div class="biz-label">申请人</div>
              <div class="vp-trigger vp-trigger--a" style="cursor:default">
                <span class="vp-trigger-text">张三</span>
                <span class="vp-trigger-chevron">${icon('user', 13)}</span>
              </div>
            </div>
            ${hostInputRow('期望交货日期', 'expect_date', { type: 'date' })}
            <div class="biz-item">
              <div class="biz-label" style="visibility:hidden">占位对齐</div>
              <div style="font-size:12px;color:var(--lc-text-3);padding-top:6px">供应商选择支持搜索视图候选与映射带出</div>
            </div>

            <div class="biz-item is-span-2${flashCls('supplier_pick')}" data-flash-field="supplier_pick">
              <div class="biz-label">${S.required ? '<span class="req">*</span>' : ''}供应商选择</div>
              ${triggerHtml({ context: 'runtime', multiple: S.multiple })}
            </div>

            ${hostInputRow('联系人', 'contact_person', { placeholder: '可手动输入或由选择器带出' })}
            ${hostInputRow('联系电话', 'contact_phone', { placeholder: '可手动输入或由选择器带出' })}
            ${hostInputRow('采购预算', 'budget', { type: 'number', placeholder: '请输入预算金额' })}
            ${hostInputRow('统一社会信用代码', 'tax_code', { tag: '隐藏域 · 原型可见', tagType: 'warning', placeholder: '隐藏域 tax_code' })}

            <div class="biz-item is-span-2${flashCls('reason')}" data-flash-field="reason">
              <div class="biz-label">采购事由</div>
              <textarea class="el-input__inner" style="min-height:70px" data-input-act="host-field" data-key="reason" aria-label="采购事由" placeholder="请填写采购事由">${esc(S.hostFields.reason)}</textarea>
            </div>
          </div>
          <div class="biz-form-footer">
            <span style="margin-right:auto;font-size:11.5px;color:var(--lc-text-3)">提示：点击「供应商选择」打开视图弹窗；带出写入字段会有 1.5 秒浅琥珀高亮（隐藏域 tax_code 在此展示以便观察）</span>
            <button type="button" class="el-button" data-act="runtime-reset-host">重置示例字段</button>
            <button type="button" class="el-button el-button--primary" data-act="runtime-submit">提交</button>
          </div>
        </div>
      </div>
      <div style="text-align:center;margin-top:10px;font-size:11.5px;color:var(--lc-text-3)">当前目标视图：${esc(view.name)}（${esc(view.typeLabel)}） · 在顶部原型条可切换单表单 / 组合视图 / 自定义 API 或受限视角</div>
    </div>`;

    return LCVP.windowShellHtml({
      title: '采购申请单',
      subtitle: '表单运行时',
      iconName: 'fileText',
      extraClass: 'is-biz',
      bodyHtml,
    });
  }

  /* ==================== 场景 2：只读详情与快照 ==================== */
  function readonlyField(label, valueHtml, opts) {
    const o = opts || {};
    return `<div class="biz-item${o.span2 ? ' is-span-2' : ''}">
      <div class="biz-label">${esc(label)}${o.tag ? tagHtml(o.tag, o.tagType || 'info') : ''}</div>
      <div class="biz-readonly-val">${valueHtml}</div>
    </div>`;
  }

  function renderReadonlyScene() {
    const S = LCVP.S;
    const singleStored = S.pickerValues[S.view].single;
    const multiStored = S.pickerValues[S.view].multi;
    const singleArr = LCVP.storedItemsArray(singleStored, false);
    const multiArr = LCVP.storedItemsArray(multiStored, true);
    const singleLabel = singleArr.length ? esc(singleArr[0].label) : '<span style="color:var(--lc-text-3)">—</span>';
    const singleMeta = singleArr.length ? `<span class="mono" style="font-size:11.5px;color:var(--lc-text-3);margin-left:10px">ID: ${esc(singleArr[0].id)}</span>` : '';
    const multiLabel = multiArr.length ? esc(LCVP.storedLabelText(multiStored, true)) : '<span style="color:var(--lc-text-3)">—</span>';

    const bodyHtml = `<div class="biz-page${S.statePanel ? ' has-state-panel' : ''}">
      <div class="biz-sheet">
        <div class="biz-sheet-banner">
          <div>
            <div class="biz-sheet-title">采购申请单 ${tagHtml('只读详情', 'warning')}</div>
            <div class="biz-sheet-sub">流程实例已归档展示 · 所有字段均为只读文本</div>
          </div>
          <div class="mono" style="font-size:12.5px;color:var(--lc-text-2)">单据编号：CGSQ-2027-0108</div>
        </div>
        <div class="biz-form-body">
          <div class="biz-form-grid">
            ${readonlyField('申请单号', '<span class="mono">CGSQ-2027-0108</span>')}
            ${readonlyField('申请人', '张三')}
            ${readonlyField('期望交货日期', esc(S.hostFields.expect_date || '2027-01-20'))}
            ${readonlyField('采购预算', `¥ ${Number(S.hostFields.budget || 0).toLocaleString('zh-CN', { minimumFractionDigits: 2 })}`)}

            ${readonlyField('供应商选择（单选）', singleLabel + singleMeta, { span2: true })}
            ${readonlyField('候选供应商（多选）', multiLabel, { span2: true })}

            ${readonlyField('联系人', esc(S.hostFields.contact_person || '—'))}
            ${readonlyField('联系电话', `<span class="mono">${esc(S.hostFields.contact_phone || '—')}</span>`)}
            ${readonlyField('统一社会信用代码（带出隐藏域）', `<span class="mono">${esc(S.hostFields.tax_code || '—')}</span>`)}
            ${readonlyField('采购事由', esc(S.hostFields.reason || '—'))}
          </div>

          <div class="approval-flow">
            <div class="approval-flow-title">${icon('clock', 14)}<span>审批进度</span>${tagHtml('流转中', 'warning')}</div>
            <div class="approval-steps">
              <div class="approval-step is-done">
                <span class="approval-dot"></span>
                <div><div class="approval-step-name">发起申请 · 张三</div><div class="approval-step-meta">2027-01-02 09:30 · 已提交</div></div>
              </div>
              <div class="approval-step is-current">
                <span class="approval-dot"></span>
                <div><div class="approval-step-name">部门负责人审批 · 李四</div><div class="approval-step-meta">当前节点 · 待处理</div></div>
              </div>
              <div class="approval-step">
                <span class="approval-dot"></span>
                <div><div class="approval-step-name">分管领导审批 · 王五</div><div class="approval-step-meta">未开始</div></div>
              </div>
            </div>
          </div>

          <div class="biz-form-footer">
            <button type="button" class="el-button" data-act="runtime-close-readonly">返回录入态</button>
          </div>
        </div>
      </div>
      <div style="text-align:center;margin-top:12px;font-size:12px;color:var(--lc-text-2)">
        快照语义演示：点击顶部「模拟目标改名」或「模拟目标删除」——上方只读 label 不变，左下状态面板并列显示目标视图最新值（仅对比、不回写）。
      </div>
    </div>`;

    return LCVP.windowShellHtml({
      title: '采购申请单 - 记录只读详情',
      iconName: 'fileText',
      extraClass: 'is-biz',
      bodyHtml,
    });
  }

  /* ==================== 弹窗搜索控件（标签绝不带括号运算符） ==================== */
  function searchControlHtml(item, mode) {
    const S = LCVP.S;
    const small = mode !== 'c';
    if (item.control === 'select') {
      return selectHtml({
        value: S.searchDraft[item.field] || '',
        options: (item.options || []).map((o) => ({ value: o, label: o })),
        placeholder: item.placeholder || '请选择',
        changeAct: 'picker-search-select',
        key: item.field,
        small,
        ariaLabel: item.label,
        focusKey: `search-select:${item.field}`,
      });
    }
    if (item.control === 'daterange') {
      const range = S.searchDraft[item.field] || {};
      return `<div class="vp-date-range">
        <input type="date" class="el-input__inner${small ? ' is-small' : ''}" value="${esc(range.start || '')}" data-input-act="picker-date-input" data-field="${esc(item.field)}" data-part="start" data-focus-key="search-date:${esc(item.field)}:start" aria-label="${esc(item.label)}开始日期" title="开始日期" />
        <span class="vp-date-sep">至</span>
        <input type="date" class="el-input__inner${small ? ' is-small' : ''}" value="${esc(range.end || '')}" data-input-act="picker-date-input" data-field="${esc(item.field)}" data-part="end" data-focus-key="search-date:${esc(item.field)}:end" aria-label="${esc(item.label)}结束日期" title="结束日期" />
      </div>`;
    }
    return `<input type="text" class="el-input__inner${small ? ' is-small' : ''}" value="${esc(S.searchDraft[item.field] || '')}" placeholder="${esc(item.placeholder || '请输入')}" data-input-act="picker-search-input" data-field="${esc(item.field)}" data-focus-key="search:${esc(item.field)}" aria-label="${esc(item.label)}" autocomplete="off" />`;
  }

  /* ==================== 表格与分页 ==================== */
  function formatCell(col, row) {
    const raw = row[col.field];
    const text = raw == null ? '' : String(raw);
    if (col.format === 'status') {
      const on = text === '启用';
      return `<span class="vp-status-pill${on ? '' : ' is-off'}"><i></i>${esc(text || '—')}</span>`;
    }
    if (col.format === 'money') {
      const num = Number(raw || 0);
      return `¥ ${esc(num.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }))}`;
    }
    return esc(text || '—');
  }

  function getPageState() {
    const S = LCVP.S;
    const view = LCVP.getView(S.view);
    const pageSize = view.pageSize || 10;
    const filtered = LCVP.filteredCandidates();
    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    if (S.page > totalPages) S.page = totalPages;
    if (S.page < 1) S.page = 1;
    const pageRows = filtered.slice((S.page - 1) * pageSize, S.page * pageSize);
    return { view, pageSize, filtered, total, totalPages, page: S.page, pageRows };
  }

  function tableHtml(opts) {
    const S = LCVP.S;
    const o = opts || {};
    const view = LCVP.getView(S.view);
    const cols = LCVP.visibleColumns(view);
    const st = getPageState();
    const selSet = new Set(S.dialogSelected.map((x) => String(x.id)));
    const selCountInPage = st.pageRows.filter((r) => selSet.has(String(r.id))).length;
    const allChecked = st.pageRows.length > 0 && selCountInPage === st.pageRows.length;
    const indeterminate = selCountInPage > 0 && !allChecked;
    const minWidth = 40 + cols.reduce((acc, c) => acc + (c.width || 100), 0);

    const headHtml = `<thead><tr>
      <th class="is-check-col" style="width:40px">${S.multiple ? `<span title="全选本页">${checkboxHtml({ checked: allChecked, indeterminate, label: '全选本页', act: 'pick-all-page' })}</span>` : ''}</th>
      ${cols.map((c) => `<th class="${c.align === 'right' ? 'is-num' : ''}" style="width:${c.width || 100}px" title="${esc(c.title)}">${esc(c.title)}</th>`).join('')}
    </tr></thead>`;

    const rowsHtml = st.pageRows.length
      ? st.pageRows
          .map((r) => {
            const sel = selSet.has(String(r.id));
            const checkCell = S.multiple
              ? checkboxHtml({ checked: sel, label: `选择 ${r.id}`, act: 'pick-row', id: r.id })
              : radioHtml({ checked: sel, label: `选择 ${r.id}`, act: 'pick-row', id: r.id });
            return `<tr class="${sel ? 'is-selected' : ''}" data-act="pick-row" data-id="${esc(r.id)}" aria-selected="${sel}">
              <td class="is-check-col">${checkCell}</td>
              ${cols
                .map((c) => {
                  const raw = r[c.field];
                  const plain = colTitleForCell(c, raw);
                  return `<td class="${c.align === 'right' ? 'is-num' : ''}" title="${esc(plain)}">${formatCell(c, r)}</td>`;
                })
                .join('')}
            </tr>`;
          })
          .join('')
      : `<tr><td colspan="${cols.length + 1}" class="vp-table-empty">${
          st.total === 0 && hasActiveSearch(view, S.searchApplied) && LCVP.permissionRows(view.key).length > 0
            ? `未找到符合搜索条件的记录 &nbsp;<button type="button" class="el-button is-link link-amber" data-act="picker-reset">重置筛选</button>`
            : '暂无可选择的记录'
        }</td></tr>`;

    return `<div class="${o.wrapClass || 'vp-table-scroll'}"${o.wrapStyle ? ` style="${o.wrapStyle}"` : ''}>
      <table class="vp-table${o.dense ? ' vp-table--dense' : ''}" style="min-width:${minWidth}px">
        <colgroup><col style="width:40px" />${cols.map((c) => `<col style="width:${c.width || 100}px" />`).join('')}</colgroup>
        ${headHtml}
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>`;
  }

  function hasActiveSearch(view, searchObj) {
    return view.searchItems.some((it) => {
      const v = searchObj[it.field];
      if (it.control === 'daterange') return Boolean(v && (v.start || v.end));
      return Boolean(v != null && String(v).trim());
    });
  }

  function colTitleForCell(col, raw) {
    if (col.format === 'money') return `¥ ${Number(raw || 0).toLocaleString('zh-CN', { minimumFractionDigits: 2 })}`;
    return raw == null ? '' : String(raw);
  }

  function paginationHtml(leftText) {
    const st = getPageState();
    const pages = [];
    for (let p = 1; p <= st.totalPages; p++) pages.push(p);
    return `<div class="vp-pagination">
      <span class="vp-page-meta">${esc(leftText)}</span>
      <div class="vp-pager" role="group" aria-label="分页">
        <button type="button" class="vp-page-btn" data-act="picker-page" data-page="${st.page - 1}"${st.page <= 1 ? ' disabled' : ''} aria-label="上一页">${icon('chevronLeft', 12)}</button>
        ${pages.map((p) => `<button type="button" class="vp-page-btn${p === st.page ? ' is-current' : ''}" data-act="picker-page" data-page="${p}" aria-label="第 ${p} 页"${p === st.page ? ' aria-current="page"' : ''}>${p}</button>`).join('')}
        <button type="button" class="vp-page-btn" data-act="picker-page" data-page="${st.page + 1}"${st.page >= st.totalPages ? ' disabled' : ''} aria-label="下一页">${icon('chevronRight', 12)}</button>
      </div>
    </div>`;
  }

  function selectedTagsHtml(items, mini) {
    if (!items.length) return '';
    return items
      .map(
        (it) => `<span class="${mini ? 'vp-sel-mini-tag' : 'vp-sel-tag'}${it.missing ? ' is-warn' : ''}" title="${esc(it.missing ? `${it.label}（目标记录已删除，不在候选列表中，可点击 × 移除）` : it.label)}">
          <span>${esc(it.label)}${it.missing && !mini ? '（已删除）' : ''}${it.missing && mini ? ' · 已删' : ''}</span>
          <button type="button" class="vp-tag-close" data-act="remove-selected" data-id="${esc(it.id)}" aria-label="移除 ${esc(it.label)}" title="移除">${icon('close', 10, 2.2)}</button>
        </span>`
      )
      .join('');
  }

  /* ==================== 弹窗主体：A / B / C ==================== */
  function dialogHeaderHtml(view) {
    const S = LCVP.S;
    return `<div class="pd-header">
      <div class="pd-title-side">
        <span class="pd-mode-icon">${icon('viewPicker', 18)}</span>
        <div class="pd-title-text">
          <div class="pd-title-line">
            <h3 class="pd-title">选择供应商</h3>
            <span class="pd-badge ${S.multiple ? 'is-brand' : ''}">${S.multiple ? '多选' : '单选'}</span>
          </div>
          <div class="pd-subtitle">目标视图：${esc(view.name)}（${esc(view.typeLabel)}） · 列、搜索项与分页直接复用视图定义</div>
        </div>
      </div>
      <button type="button" class="pd-close" data-act="picker-close" aria-label="关闭选择弹窗" title="关闭（不修改字段值）">${icon('close', 16)}</button>
    </div>`;
  }

  function dialogFooterHtml() {
    const S = LCVP.S;
    const n = S.dialogSelected.length;
    const deletedCount = S.dialogSelected.filter((x) => x.missing).length;
    const feedback = S.multiple
      ? `已选 ${n} 项 · 跨页勾选自动保留${deletedCount ? `（含 ${deletedCount} 条已删除记录，可移除）` : ''}`
      : `已选 ${n} 项 · 单选模式${deletedCount ? '（含已删除记录快照）' : ''}`;
    return `<div class="pd-footer">
      <span class="pd-feedback">${esc(feedback)}</span>
      <div class="pd-actions">
        <button type="button" class="el-button" data-act="picker-cancel" data-testid="picker-cancel">取消</button>
        <button type="button" class="el-button el-button--primary" data-act="picker-confirm" data-testid="picker-confirm">确定</button>
      </div>
    </div>`;
  }

  function renderPickerDialog() {
    const S = LCVP.S;
    const view = LCVP.getView(S.view);
    let innerBody;

    if (S.variant === 'A') {
      innerBody = `<div class="pd-body vp-modal-body" data-testid="picker-body-a">
        <div class="vp-search-card">
          <div class="vp-search-grid-a">
            ${view.searchItems
              .map((item) => {
                const w = item.control === 'daterange' ? 232 : item.control === 'select' ? 142 : 192;
                return `<div class="vp-search-cell-a" style="width:${w}px;max-width:100%">
                  <label class="vp-search-label">${esc(item.label)}</label>
                  ${searchControlHtml(item, 'a')}
                </div>`;
              })
              .join('')}
            <div class="vp-search-actions">
              <button type="button" class="el-button el-button--small el-button--primary" data-act="picker-search">查询</button>
              <button type="button" class="el-button el-button--small" data-act="picker-reset">重置</button>
            </div>
          </div>
        </div>

        <div class="picker-selected" data-testid="picker-selected-box">
          <div class="ps-head">
            <span>已选 <span class="ps-count">${S.dialogSelected.length}</span> 项，点击 × 可移除</span>
            <button type="button" class="el-button is-link link-amber" data-act="clear-selected"${S.dialogSelected.length === 0 ? ' disabled' : ''}>清空</button>
          </div>
          <div class="ps-tags">
            ${
              S.dialogSelected.length
                ? selectedTagsHtml(S.dialogSelected, false)
                : `<div class="sel-empty">${S.multiple ? '暂未选择供应商，勾选下方列表项后会显示在这里' : '暂未选择供应商，点击列表行选择后会显示在这里'}</div>`
            }
          </div>
        </div>

        ${tableHtml({ dense: false })}
        ${paginationHtml(`共 ${getPageState().total} 条${S.multiple && S.dialogSelected.length ? ` · 已选 ${S.dialogSelected.length} 项` : ''}`)}
      </div>`;
    } else if (S.variant === 'B') {
      const firstItems = view.searchItems.slice(0, 3);
      const restItems = view.searchItems.slice(3);
      innerBody = `<div class="pd-body vp-modal-body" style="overflow:hidden" data-testid="picker-body-b">
        <div class="vp-strip-b">
          <div class="vp-strip-b-main">
            ${firstItems
              .map(
                (item) => `<div class="vp-inline-search">
                  <label>${esc(item.label)}</label>
                  ${searchControlHtml(item, 'b')}
                </div>`
              )
              .join('')}
            <button type="button" class="el-button el-button--small el-button--primary" data-act="picker-search">查询</button>
            <button type="button" class="el-button el-button--small" data-act="picker-reset">重置</button>
            ${
              restItems.length
                ? `<button type="button" class="el-button el-button--small" data-act="picker-toggle-more" aria-expanded="${S.moreOpen ? 'true' : 'false'}" style="${S.moreOpen ? 'border-color:var(--lc-signal);color:var(--lc-signal-text)' : 'margin-left:auto'}">
                    ${S.moreOpen ? `收起条件` : `更多条件 ${restItems.length}`} ${icon(S.moreOpen ? 'chevronUp' : 'chevronDown', 12)}
                  </button>`
                : `<span style="margin-left:auto;font-size:11.5px;color:var(--lc-text-3)">每页 ${view.pageSize} 条</span>`
            }
          </div>
          ${
            S.moreOpen && restItems.length
              ? `<div class="vp-strip-b-more">
                  ${restItems
                    .map(
                      (item) => `<div style="width:${item.control === 'daterange' ? 232 : 170}px;max-width:100%">
                        <div class="vp-search-label">${esc(item.label)}</div>
                        ${searchControlHtml(item, 'b')}
                      </div>`
                    )
                    .join('')}
                </div>`
              : ''
          }
        </div>

        <div class="vp-sel-strip-b" data-testid="picker-selected-strip-b">
          <span class="vp-count-pill">已选 ${S.dialogSelected.length} 项</span>
          <div class="vp-sel-flow">
            ${S.dialogSelected.length ? selectedTagsHtml(S.dialogSelected, true) : '<span style="font-size:11.5px;color:var(--lc-text-3)">暂未选择供应商 · 勾选下方表格行，跨页选择自动累计</span>'}
          </div>
          <button type="button" class="el-button is-link link-amber" data-act="clear-selected"${S.dialogSelected.length === 0 ? ' disabled' : ''}>清空</button>
        </div>

        ${tableHtml({ dense: true, wrapClass: 'vp-table-scroll', wrapStyle: 'flex:1;min-height:120px;overflow:auto' })}
        ${paginationHtml(`每页 ${view.pageSize} 条 · 共 ${getPageState().total} 条 · 已选 ${S.dialogSelected.length} 项`)}
      </div>`;
    } else {
      // Variant C：左筛选侧栏工作台
      innerBody = `<div class="vp-c-workbench" data-testid="picker-workbench-c">
        <aside class="vp-c-sidebar">
          <div class="vp-c-sidebar-title"><span>筛选条件</span><span class="el-tag el-tag--info el-tag--small">${view.searchItems.length} 项</span></div>
          <div class="vp-c-filter-list">
            ${view.searchItems
              .map(
                (item) => `<div>
                  <label class="vp-search-label">${esc(item.label)}</label>
                  ${searchControlHtml(item, 'c')}
                </div>`
              )
              .join('')}
          </div>
          <div class="vp-c-filter-actions">
            <button type="button" class="el-button el-button--small el-button--primary" data-act="picker-search">查询</button>
            <button type="button" class="el-button el-button--small" data-act="picker-reset">重置</button>
          </div>
        </aside>
        <div class="vp-c-main">
          <div class="vp-c-sel-bar">
            <div class="vp-c-sel-bar-head">
              <span style="font-size:12px;font-weight:600;flex:none">已选 <span class="ps-count">${S.dialogSelected.length}</span> 项</span>
              ${
                S.cSelExpanded
                  ? '<span style="font-size:11.5px;color:var(--lc-text-3)">点击下方标签 × 可移除</span>'
                  : `<div class="vp-sel-flow" style="max-height:26px">${
                      S.dialogSelected.length ? selectedTagsHtml(S.dialogSelected, true) : '<span style="font-size:11.5px;color:var(--lc-text-3)">点击表格行选择 · 多选支持跨页保留</span>'
                    }</div>`
              }
              <span class="vp-c-sel-hint">点击行选择</span>
              <button type="button" class="el-button is-link link-muted" data-act="c-toggle-sel-expand" style="height:22px">${S.cSelExpanded ? '收起' : '展开已选'}</button>
              <button type="button" class="el-button is-link link-amber" data-act="clear-selected" style="height:22px"${S.dialogSelected.length === 0 ? ' disabled' : ''}>清空</button>
            </div>
            ${S.cSelExpanded ? `<div class="vp-c-sel-tags-expanded">${S.dialogSelected.length ? selectedTagsHtml(S.dialogSelected, false) : '<span class="sel-empty">暂无已选项</span>'}</div>` : ''}
          </div>
          ${tableHtml({ dense: true, wrapClass: 'vp-c-table-wrap' })}
          ${paginationHtml(`每页 ${view.pageSize} 条 · 共 ${getPageState().total} 条`)}
        </div>
      </div>`;
    }

    const widthCls = S.variant === 'C' ? 'vp-modal--workbench' : '';
    return `<div class="vp-mask${S.statePanel ? ' has-state-panel' : ''}" role="presentation">
      <section class="vp-modal ${widthCls}" role="dialog" aria-modal="true" aria-label="选择供应商" data-testid="view-picker-dialog" data-variant="${S.variant}">
        ${dialogHeaderHtml(view)}
        ${innerBody}
        ${dialogFooterHtml()}
      </section>
    </div>`;
  }

  /* ==================== 弹窗状态逻辑 ==================== */
  function initDialogSelection() {
    const S = LCVP.S;
    const stored = LCVP.currentStored();
    const items = LCVP.storedItemsArray(stored, S.multiple);
    const pool = LCVP.masterRows(S.view); // 已剔除主数据中被删除的记录
    S.dialogSelected = items.map((it) => {
      const row = pool.find((r) => String(r.id) === String(it.id));
      if (row) {
        return { id: row.id, label: String(it.label), row, missing: false };
      }
      // ADR：已删记录不在候选中，但保留在已选区可移除
      return { id: it.id, label: String(it.label), row: null, missing: true };
    });
  }

  function reconcileMultiple() {
    const S = LCVP.S;
    if (!S.multiple && S.dialogSelected.length > 1) {
      S.dialogSelected = [S.dialogSelected[0]];
    }
  }

  function openDialog() {
    const S = LCVP.S;
    if (S.targetViewDeleted) {
      LCVP.notifyError('目标视图不存在或已删除，请联系表单管理员重新配置目标视图。', '无法打开视图选择器');
      return;
    }
    if (S.disabled) {
      LCVP.toast('当前组件处于禁用态，不可选择', 'error');
      return;
    }
    initDialogSelection();
    S.searchDraft = {};
    S.searchApplied = {};
    S.page = 1;
    S.moreOpen = false;
    S.cSelExpanded = false;
    S.dialogOpen = true;
    LCVP.writeUrl();
    LCVP.renderOverlay();
    LCVP.renderToolbar();
  }

  function closeDialog(showCancelToast) {
    const S = LCVP.S;
    S.dialogOpen = false;
    S.dialogSelected = [];
    LCVP.writeUrl();
    LCVP.renderAll();
    if (showCancelToast) LCVP.toast('已取消选择：字段存储值与带出字段均未改动');
  }

  function cloneSearch(obj) {
    const out = {};
    Object.keys(obj || {}).forEach((k) => {
      const v = obj[k];
      out[k] = v && typeof v === 'object' ? Object.assign({}, v) : v;
    });
    return out;
  }

  function applyDialogSearch() {
    const S = LCVP.S;
    S.searchApplied = cloneSearch(S.searchDraft);
    S.page = 1;
    LCVP.renderOverlay();
  }

  function confirmDialog() {
    const S = LCVP.S;
    const list = S.dialogSelected.slice();

    if (S.multiple) {
      S.pickerValues[S.view].multi = list.map((x) => ({ id: x.id, label: String(x.label) }));
    } else {
      S.pickerValues[S.view].single = list.length ? { id: list[0].id, label: String(list[0].label) } : null;
    }

    // 带出字段：按所选顺序取值、跳过空值、英文逗号拼接，并按目标类型转换
    const writtenTargets = [];
    S.carryOver.forEach((map) => {
      if (!map.source || !map.target || !LCVP.isCarryTargetValid(map.target)) return;
      const vals = [];
      list.forEach((it) => {
        if (!it.row) return;
        const v = it.row[map.source];
        if (v !== undefined && v !== null && v !== '') vals.push(v);
      });
      const tMeta = LCVP.targetMeta(map.target);
      let outStr = vals.map((v) => String(v)).join(',');
      if (tMeta.type === 'number' && vals.length === 1 && !Number.isNaN(Number(vals[0]))) {
        outStr = String(Number(vals[0]));
      }
      S.hostFields[map.target] = outStr;
      if (!writtenTargets.includes(map.target)) writtenTargets.push(map.target);
    });

    S.dialogOpen = false;
    S.dialogSelected = [];
    S.flashFields = new Set(writtenTargets);
    LCVP.writeUrl();
    LCVP.renderAll();

    if (list.length === 0) {
      LCVP.toast('已确定（未选择记录）：清空字段值并关闭弹窗');
    } else {
      LCVP.toast(`已确定回填 ${list.length} 项快照 label${writtenTargets.length ? `，并带出写入 ${writtenTargets.length} 个目标字段（高亮闪动）` : ''}`);
    }

    setTimeout(() => {
      S.flashFields = new Set();
      document.querySelectorAll('.biz-item.is-flash').forEach((el) => el.classList.remove('is-flash'));
    }, 1550);
  }

  function toggleRow(id) {
    const S = LCVP.S;
    const pool = LCVP.masterRows(S.view);
    const row = pool.find((r) => String(r.id) === String(id));
    if (!row) return;
    const label = LCVP.rowDisplayValue(row, S.displayField);

    if (!S.multiple) {
      // 单选：点击行选中唯一项（若再次点击已选中行保持其原快照 label）
      if (S.dialogSelected.length === 1 && String(S.dialogSelected[0].id) === String(id) && !S.dialogSelected[0].missing) {
        return;
      }
      S.dialogSelected = [{ id: row.id, label, row, missing: false }];
    } else {
      const idx = S.dialogSelected.findIndex((x) => String(x.id) === String(id));
      if (idx >= 0) S.dialogSelected.splice(idx, 1);
      else S.dialogSelected.push({ id: row.id, label, row, missing: false });
    }
    LCVP.renderOverlay();
  }

  function toggleAllCurrentPage() {
    const S = LCVP.S;
    const st = getPageState();
    if (!st.pageRows.length) return;
    const selectedSet = new Set(S.dialogSelected.map((x) => String(x.id)));
    const allChecked = st.pageRows.every((r) => selectedSet.has(String(r.id)));
    const pageIds = new Set(st.pageRows.map((r) => String(r.id)));
    if (allChecked) {
      S.dialogSelected = S.dialogSelected.filter((x) => !pageIds.has(String(x.id)));
    } else {
      st.pageRows.forEach((r) => {
        if (!selectedSet.has(String(r.id))) {
          S.dialogSelected.push({ id: r.id, label: LCVP.rowDisplayValue(r, S.displayField), row: r, missing: false });
          selectedSet.add(String(r.id));
        }
      });
    }
    LCVP.renderOverlay();
  }

  function handleAction(act, el, source) {
    const S = LCVP.S;
    switch (act) {
      case 'open-picker':
        openDialog();
        return true;
      case 'canvas-preview-trigger':
        LCVP.toast('设计画布预览态：切换到「运行时选择」或点击「预览」可体验真实选择弹窗');
        return true;
      case 'picker-close':
        closeDialog(false);
        return true;
      case 'picker-cancel':
        closeDialog(true);
        return true;
      case 'picker-confirm':
        confirmDialog();
        return true;
      case 'pick-row':
        toggleRow(el.getAttribute('data-id'));
        return true;
      case 'pick-all-page':
        toggleAllCurrentPage();
        return true;
      case 'remove-selected': {
        const id = el.getAttribute('data-id');
        S.dialogSelected = S.dialogSelected.filter((x) => String(x.id) !== String(id));
        LCVP.renderOverlay();
        return true;
      }
      case 'clear-selected':
        S.dialogSelected = [];
        LCVP.renderOverlay();
        return true;
      case 'picker-page': {
        const next = Number(el.getAttribute('data-page'));
        const st = getPageState();
        if (next >= 1 && next <= st.totalPages) {
          S.page = next;
          LCVP.renderOverlay();
        }
        return true;
      }
      case 'picker-search':
        applyDialogSearch();
        return true;
      case 'picker-reset':
        S.searchDraft = {};
        S.searchApplied = {};
        S.page = 1;
        LCVP.renderOverlay();
        return true;
      case 'picker-search-input':
        if (source !== 'input') return true;
        S.searchDraft[el.getAttribute('data-field')] = el.value;
        applyDialogSearch();
        return true;
      case 'picker-search-select': {
        if (source !== 'change') return true;
        const field = el.getAttribute('data-key');
        if (field) {
          S.searchDraft[field] = el.value;
          applyDialogSearch();
        }
        return true;
      }
      case 'picker-date-input':
        if (source !== 'input') return true;
        {
          const field = el.getAttribute('data-field');
          const part = el.getAttribute('data-part');
          const cur = S.searchDraft[field] ? Object.assign({}, S.searchDraft[field]) : {};
          cur[part] = el.value;
          S.searchDraft[field] = cur;
          applyDialogSearch();
        }
        return true;
      case 'picker-toggle-more':
        S.moreOpen = !S.moreOpen;
        LCVP.renderOverlay();
        return true;
      case 'c-toggle-sel-expand':
        S.cSelExpanded = !S.cSelExpanded;
        LCVP.renderOverlay();
        return true;

      // 宿主表单录入与提交
      case 'host-field':
        if (source !== 'input') return true;
        S.hostFields[el.getAttribute('data-key')] = el.value;
        LCVP.renderStatePanel();
        return true;
      case 'runtime-save-draft':
        LCVP.toast('采购申请草稿已保存（原型内存态）');
        return true;
      case 'runtime-submit': {
        const stored = LCVP.currentStored();
        const empty = S.multiple ? !Array.isArray(stored) || stored.length === 0 : !stored;
        if (S.required && empty) {
          LCVP.notifyError('「供应商选择」为必填项，请选择供应商后再提交。', '表单校验未通过');
        } else {
          const n = LCVP.storedItemsArray(stored, S.multiple).length;
          LCVP.toast(`提交成功：已随表单提交 ${n} 项供应商快照 { id, label }（不回写目标视图最新值）`);
        }
        return true;
      }
      case 'runtime-reset-host':
        S.hostFields.contact_person = '周明远';
        S.hostFields.contact_phone = '13905513906';
        S.hostFields.tax_code = '91340000148952841W';
        S.hostFields.budget = '850000';
        LCVP.renderScene();
        LCVP.renderStatePanel();
        LCVP.toast('已恢复联系人、电话、信用代码与预算的初始示例值，便于再次观察带出闪动');
        return true;
      case 'runtime-close-readonly':
        S.scene = 'runtime';
        S.dialogOpen = false;
        S.statePanel = true;
        LCVP.writeUrl();
        LCVP.renderAll();
        return true;
      default:
        return false;
    }
  }

  // 搜索输入框回车立即触发查询（与真实 ViewRuntimeView submit 一致）
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target && e.target.getAttribute && e.target.getAttribute('data-input-act') === 'picker-search-input') {
      e.preventDefault();
      applyDialogSearch();
    }
  });

  LCVP.runtime = {
    renderRuntimeScene,
    renderReadonlyScene,
    renderPickerDialog,
    triggerHtml,
    initDialogSelection,
    reconcileMultiple,
    openDialog,
    closeDialog,
    handleAction,
  };
})();
