/* global window */
(function () {
  'use strict';

  const LCVP = window.LCVP;
  const { icon, esc, switchHtml, tagHtml, selectHtml } = LCVP;

  const BUSINESS_MATERIALS = [
    { name: 'lcButton', label: '按钮', icon: 'briefcase' },
    { name: 'lcApprovalRecord', label: '审批记录', icon: 'layers' },
    { name: 'lcUserPicker', label: '用户选择器', icon: 'users' },
    { name: 'lcDeptPicker', label: '部门选择器', icon: 'org' },
    { name: 'lcRolePicker', label: '角色选择器', icon: 'shield' },
    { name: 'lcRelation', label: '关联表单', icon: 'link' },
    { name: 'lcViewPicker', label: '视图选择器', icon: 'viewPicker', isNew: true },
    { name: 'lcSerial', label: '流水号', icon: 'code' },
    { name: 'lcHidden', label: '隐藏域', icon: 'lock' },
    { name: 'lcSubForm', label: '子表单', icon: 'table' },
    { name: 'tableForm', label: '表格表单', icon: 'table' },
  ];

  // 补充 link 图标（若没有则回退 table）
  const BASIC_MATERIALS = [
    { label: '单行文本', icon: 'edit' },
    { label: '多行文本', icon: 'fileText' },
    { label: '数字', icon: 'code' },
    { label: '下拉选择', icon: 'chevronDown' },
    { label: '单选框', icon: 'check' },
    { label: '复选框', icon: 'check' },
    { label: '日期', icon: 'calendar' },
    { label: '日期区间', icon: 'calendar' },
    { label: '开关', icon: 'sliders' },
    { label: '附件', icon: 'folder' },
  ];

  function targetViewControl(changeAct, focusKey) {
    const S = LCVP.S;
    const view = LCVP.getView(S.view);
    const options = [
      { value: 'supplier', label: '供应商档案视图' },
      { value: 'join', label: '采购订单-供应商组合视图' },
      { value: 'api', label: '外部供应商名录 API 视图' },
    ];
    const tagType = view.type === 'join' ? 'brand' : view.type === 'api' ? 'warning' : 'info';
    const selectPart = S.targetViewDeleted
      ? `<div class="vp-select-wrap"><select class="vp-select is-invalid" data-change-act="${esc(changeAct)}" aria-label="目标视图（已删除）"><option value="${esc(view.key)}" selected>${esc(view.name)}（已删除）</option>${options
          .filter((o) => o.value !== view.key)
          .map((o) => `<option value="${esc(o.value)}">${esc(o.label)}</option>`)
          .join('')}</select></div>`
      : selectHtml({
          value: S.view,
          options,
          changeAct,
          ariaLabel: '目标视图',
          focusKey,
        });
    return `<div>
      <div class="vp-select-with-tag">
        ${selectPart}
        ${S.targetViewDeleted ? tagHtml('已删除', 'danger') : tagHtml(view.typeLabel, tagType)}
      </div>
      ${S.targetViewDeleted ? `<p class="prop-error">目标视图不存在或已删除，需重新选择后才能保存表单。</p>` : ''}
    </div>`;
  }

  function displayFieldControl(changeAct, inputAct, focusKey, small) {
    const S = LCVP.S;
    const view = LCVP.getView(S.view);
    const valid = LCVP.isDisplayFieldValid();
    if (view.type === 'api') {
      return `<div>
        <input type="text" class="el-input__inner${small ? ' is-small' : ''}" value="${esc(S.displayField)}" placeholder="输入接口返回行字段名，如 supplierName" aria-label="显示字段（手填）" data-input-act="${esc(inputAct)}" data-focus-key="${esc(focusKey)}" />
        <p class="prop-hint">自定义 API 数据源无字段元数据，请填写接口返回行字段名。</p>
        ${valid ? '' : `<div class="prop-error"><span>显示字段已失效，请重新输入</span><button type="button" class="el-button is-link link-amber" data-act="reset-default-config">恢复默认</button></div>`}
      </div>`;
    }
    return `<div>
      ${selectHtml({
        value: S.displayField,
        groups: LCVP.sourceGroups(view),
        changeAct,
        small: Boolean(small),
        invalid: !valid,
        ariaLabel: '显示字段',
        focusKey,
      })}
      ${valid ? '' : `<div class="prop-error"><span>已失效，请重新选择</span><button type="button" class="el-button is-link link-amber" data-act="reset-default-config">恢复默认</button></div>`}
    </div>`;
  }

  function sourceControl(row, index, mode, focusPrefix) {
    const view = LCVP.getView(LCVP.S.view);
    const invalid = Boolean(row.source) && !LCVP.isSourceValid(view, row.source);
    if (view.type === 'api') {
      const act = mode === 'c' ? 'c-carry-source-input' : 'design-carry-source-input';
      return `<input type="text" class="el-input__inner${mode === 'c' ? '' : ' is-small'}" value="${esc(row.source)}" placeholder="输入行字段名，如 supplierName" aria-label="源字段（手填）" data-input-act="${act}" data-index="${index}" data-focus-key="${focusPrefix}-s-${index}" />`;
    }
    const act = mode === 'c' ? 'c-carry-source' : 'design-carry-source';
    return selectHtml({
      value: row.source,
      groups: LCVP.sourceGroups(view),
      changeAct: act,
      small: mode !== 'c',
      invalid,
      index,
      ariaLabel: '源字段',
      focusKey: `${focusPrefix}-s-${index}`,
    });
  }

  function targetControl(row, index, mode, withTypeTag) {
    const act = mode === 'c' ? 'c-carry-target' : 'design-carry-target';
    const meta = LCVP.targetMeta(row.target);
    const sel = selectHtml({
      value: row.target,
      options: LCVP.targetOptions(),
      placeholder: mode === 'c' ? undefined : '选择目标字段',
      changeAct: act,
      small: mode !== 'c',
      invalid: Boolean(row.target) && !LCVP.isCarryTargetValid(row.target),
      index,
      ariaLabel: '目标字段',
      focusKey: `${mode}-t-${index}`,
    });
    if (!withTypeTag) return sel;
    const tagType = meta.type === 'hidden' ? 'warning' : 'info';
    return `<div class="c-target-cell">${sel}${row.target ? tagHtml(meta.typeLabel, tagType) : ''}</div>`;
  }

  function commonExtensionRows() {
    const S = LCVP.S;
    return `
      <div class="prop-inline-row">
        <span class="prop-label-text">隐藏字段</span>
        ${switchHtml({ checked: S.lcHidden, act: 'design-toggle-hidden', label: '隐藏字段', focusKey: 'ext-hidden' })}
      </div>
      <div class="prop-row">
        <div class="prop-inline-row" style="margin-bottom:4px">
          <span class="prop-label-text">计算公式</span>
          <button type="button" class="el-button el-button--xs" data-act="design-formula-config">配置公式</button>
        </div>
        <div class="formula-summary">未配置</div>
      </div>
      <div style="margin-bottom:10px">
        <button type="button" class="linkage-head-btn" data-act="design-toggle-linkage" aria-expanded="${S.linkageOpen ? 'true' : 'false'}">
          <span>组件联动</span>
          <span style="display:inline-flex;align-items:center;gap:4px;font-weight:400;color:var(--lc-text-3);font-size:11.5px">未配置 ${icon(S.linkageOpen ? 'chevronUp' : 'chevronDown', 13)}</span>
        </button>
        ${
          S.linkageOpen
            ? `<div class="linkage-box" style="margin-top:6px;margin-bottom:0">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:6px">
                  <span>当条件满足时 → 隐藏 / 禁用 / 启用</span>
                  <button type="button" class="el-button is-link link-amber" data-act="design-linkage-edit">编辑</button>
                </div>
              </div>`
            : ''
        }
      </div>`;
  }

  function nativeBasicRows(includeViewSpecific) {
    const S = LCVP.S;
    return `
      <div class="prop-row">
        <div class="prop-label">标题 <span class="mono" style="color:var(--lc-text-3);font-size:11px">title</span></div>
        <input type="text" class="el-input__inner is-small" value="${esc(S.fieldTitle)}" data-input-act="design-title" data-focus-key="prop-title" aria-label="标题" />
      </div>
      <div class="prop-row">
        <div class="prop-label">列名 <span class="mono" style="color:var(--lc-text-3);font-size:11px">field</span></div>
        <input type="text" class="el-input__inner is-small mono" value="${esc(S.fieldName)}" data-input-act="design-field-name" data-focus-key="prop-field" aria-label="列名" />
      </div>
      <div class="prop-row">
        <div class="prop-label">占位提示 <span class="mono" style="color:var(--lc-text-3);font-size:11px">placeholder</span></div>
        <input type="text" class="el-input__inner is-small" value="${esc(S.placeholder)}" data-input-act="design-placeholder" data-focus-key="prop-ph" aria-label="占位提示" />
      </div>
      ${
        includeViewSpecific
          ? `<div class="prop-row">
              <div class="prop-label"><span style="color:var(--lc-danger)">*</span> 目标视图</div>
              ${targetViewControl('design-target-view', 'design-target-view')}
            </div>
            <div class="prop-inline-row">
              <span class="prop-label-text">是否多选</span>
              ${switchHtml({ checked: S.multiple, act: 'design-toggle-multiple', label: '是否多选', focusKey: 'prop-multi' })}
            </div>`
          : ''
      }
      <div class="prop-inline-row">
        <span class="prop-label-text">必填 <span class="mono" style="color:var(--lc-text-3);font-size:11px">$required</span></span>
        ${switchHtml({ checked: S.required, act: 'design-toggle-required', label: '必填', focusKey: 'prop-required' })}
      </div>
      <div class="prop-inline-row">
        <span class="prop-label-text">禁用态</span>
        ${switchHtml({ checked: S.disabled, act: 'design-toggle-disabled', label: '禁用态', focusKey: 'prop-disabled' })}
      </div>`;
  }

  function variantAProps() {
    const S = LCVP.S;
    return `
      ${nativeBasicRows(true)}
      <div class="lc-ext">
        <div class="lc-ext-title">LingCraft 扩展</div>
        ${commonExtensionRows()}
        <div class="lc-ext-subtitle">
          <div class="lc-ext-title" style="margin-bottom:7px">显示字段</div>
          <div class="prop-row" style="margin-bottom:8px">
            ${displayFieldControl('design-display-field', 'design-display-field-input', 'a-display-field', true)}
            <p class="prop-hint">默认取目标视图第一列可见列；多选时显示文本用「、」拼接</p>
          </div>
          <div class="lc-ext-title" style="margin-bottom:7px">带出字段</div>
          ${S.carryOver.length === 0 ? `<p class="prop-hint">未配置带出映射</p>` : ''}
          ${S.carryOver
            .map(
              (row, i) => `<div class="carry-row-a" data-testid="carry-row-a-${i}">
                ${sourceControl(row, i, 'a', 'a-carry')}
                <span class="carry-arrow">${icon('arrowRight', 12)}</span>
                ${targetControl(row, i, 'a', false)}
                <button type="button" class="carry-row-a-remove" data-act="design-remove-carry" data-index="${i}" title="移除此带出映射">移除</button>
              </div>`
            )
            .join('')}
          <button type="button" class="el-button el-button--small carry-add-btn" data-act="design-add-carry">${icon('plus', 13)} 添加带出映射</button>
          <p class="prop-hint">目标字段按白名单过滤（排除自身、流水号与业务组件）；多选值以英文逗号拼接。</p>
        </div>
      </div>`;
  }

  function variantBProps() {
    const S = LCVP.S;
    const invalid = LCVP.isConfigInvalid();
    const view = LCVP.getView(S.view);
    return `
      ${nativeBasicRows(false)}
      <div class="lc-ext">
        <div class="lc-ext-title">LingCraft 扩展</div>
        <div class="vp-config-card" data-testid="variant-b-config-card">
          <div class="vp-card-head">
            <div class="vp-card-head-left">${icon('sliders', 15)}<span>视图选择器配置</span></div>
            <span class="vp-card-status${invalid ? ' is-warn' : ''}"><i></i>${invalid ? '待完善' : '已配置'}</span>
          </div>
          <div class="vp-card-body">
            <div class="vp-sub-box">
              <div class="vp-sub-title">数据来源与展示</div>
              <div class="prop-row" style="margin-bottom:9px">
                <div class="prop-label">目标视图</div>
                ${targetViewControl('design-target-view', 'b-target-view')}
              </div>
              <div class="vp-b-display-grid">
                <div style="min-width:0">
                  <div class="prop-label">显示字段</div>
                  ${displayFieldControl('design-display-field', 'design-display-field-input', 'b-display-field', true)}
                </div>
                <div class="vp-b-switch-cell">
                  <span>是否多选</span>
                  <div style="display:flex;align-items:center;gap:6px">
                    ${switchHtml({ checked: S.multiple, act: 'design-toggle-multiple', label: '是否多选', focusKey: 'b-multi' })}
                    <small style="font-size:11px;color:var(--lc-text-3)">${S.multiple ? '多选' : '单选'}</small>
                  </div>
                </div>
              </div>
              ${view.type !== 'api' ? `<p class="prop-hint">默认取目标视图第一列可见列；触发器与详情以「、」拼接展示快照。</p>` : ''}
            </div>

            <div>
              <div class="vp-sub-title" style="margin-bottom:6px">带出字段映射</div>
              <div class="vp-map-head">
                <span>目标视图字段</span>
                <span class="center">${icon('arrowRight', 12)}</span>
                <span>当前表单字段</span>
                <span></span>
              </div>
              ${S.carryOver
                .map(
                  (row, i) => `<div class="vp-carry-wrap" data-testid="carry-row-b-${i}">
                    <div class="vp-map-row">
                      ${sourceControl(row, i, 'b', 'b-carry')}
                      <span class="carry-arrow">${icon('arrowRight', 12)}</span>
                      ${targetControl(row, i, 'b', false)}
                      <button type="button" class="vp-icon-del" data-act="design-remove-carry" data-index="${i}" aria-label="删除第 ${i + 1} 条映射" title="移除映射">${icon('trash', 14)}</button>
                    </div>
                    ${LCVP.isCarryRowInvalid(row) ? `<p class="prop-error" style="margin:0 0 6px">映射含已失效字段，请重新选择</p>` : ''}
                  </div>`
                )
                .join('')}
              <button type="button" class="vp-dashed-add" data-act="design-add-carry">${icon('plus', 13)} 添加映射</button>
              <p class="vp-card-foot-note">多选时多个值以英文逗号拼接写入目标字段。</p>
            </div>
          </div>
        </div>
        ${commonExtensionRows()}
      </div>`;
  }

  function variantCSummaryCard() {
    const S = LCVP.S;
    const view = LCVP.getView(S.view);
    const tagType = view.type === 'join' ? 'brand' : view.type === 'api' ? 'warning' : 'info';
    const dispLabel = view.type === 'api' ? S.displayField || '未填写' : LCVP.sourceLabel(view, S.displayField);
    const invalidReason = S.targetViewDeleted
      ? '目标视图不存在或已删除，需重新选择'
      : !LCVP.isDisplayFieldValid()
        ? `显示字段「${S.displayField || '空'}」已失效，请重新选择`
        : S.carryOver.some((r) => LCVP.isCarryRowInvalid(r))
          ? '带出映射存在已失效字段，请检查'
          : '';
    const carrySummary =
      S.carryOver.length === 0
        ? '<span style="color:var(--lc-text-3)">未配置带出映射</span>'
        : `<div>已配置 ${S.carryOver.length} 条：</div><div style="color:var(--lc-text-2);font-size:11.5px;margin-top:2px">${S.carryOver
            .map((r) => `${esc(LCVP.sourceLabel(view, r.source))} → ${esc(LCVP.targetMeta(r.target).label)}`)
            .join('；')}</div>`;

    return `<div class="vp-summary-card" data-testid="variant-c-summary-card">
      <div class="vp-summary-head">
        <span class="vp-summary-title">视图选择器 · 数据源与映射</span>
        <button type="button" class="el-button el-button--xs is-plain-primary" data-act="open-c-config">${icon('edit', 12)} 编辑配置</button>
      </div>
      <div class="vp-kv-row">
        <span class="vp-kv-key">目标视图</span>
        <div class="vp-kv-val">
          <div>${esc(view.name)} ${S.targetViewDeleted ? tagHtml('已删除', 'danger') : tagHtml(view.typeLabel, tagType)}</div>
        </div>
      </div>
      <div class="vp-kv-row">
        <span class="vp-kv-key">选择方式</span>
        <div class="vp-kv-val">${S.multiple ? '多选' : '单选'} <span style="color:var(--lc-text-3)">·</span> 显示字段：<span class="mono" style="font-size:11.5px">${esc(dispLabel)}</span></div>
      </div>
      <div class="vp-kv-row">
        <span class="vp-kv-key">带出映射</span>
        <div class="vp-kv-val">${carrySummary}</div>
      </div>
      ${
        invalidReason
          ? `<div class="vp-status-banner is-error"><span>${esc(invalidReason)}</span><button type="button" class="el-button is-link link-danger" data-act="reset-default-config">恢复默认</button></div>`
          : `<div class="vp-status-banner"><span>配置有效 · 保存时将校验目标视图与字段</span><span class="mono" style="font-size:10.5px">ID ${view.id}</span></div>`
      }
    </div>`;
  }

  function variantCProps() {
    return `
      ${nativeBasicRows(false)}
      <div class="lc-ext">
        <div class="lc-ext-title">LingCraft 扩展</div>
        ${variantCSummaryCard()}
        ${commonExtensionRows()}
      </div>`;
  }

  function propsBodyHtml() {
    const S = LCVP.S;
    if (S.propTab === 'rules') {
      return `
        <div class="prop-inline-row">
          <span class="prop-label-text">必填校验（$required）</span>
          ${switchHtml({ checked: S.required, act: 'design-toggle-required', label: '必填校验' })}
        </div>
        <p class="prop-hint">沿用通用必填机制；结构校验仅要求单选 { id, label }、多选 [{ id, label }]，不校验所选记录当前是否存在或可见。</p>`;
    }
    if (S.propTab === 'style') {
      return `
        <div class="prop-row">
          <div class="prop-label">组件宽度</div>
          ${selectHtml({
            value: S.styleWidth || '100%',
            options: [
              { value: '100%', label: '100%（整行）' },
              { value: '50%', label: '50%（半行）' },
            ],
            changeAct: 'design-style-width',
            small: true,
            focusKey: 'style-width',
          })}
        </div>
        <div class="prop-row">
          <div class="prop-label">标签位置</div>
          ${selectHtml({
            value: 'top',
            options: [
              { value: 'top', label: '顶部（标签在上）' },
              { value: 'left', label: '左侧（标签在左）' },
            ],
            changeAct: 'design-style-label',
            small: true,
            focusKey: 'style-label',
          })}
        </div>`;
    }
    if (S.propTab === 'event') {
      return `
        <div class="prop-inline-row">
          <span class="prop-label-text mono">change（值变更）</span>
          <button type="button" class="el-button el-button--xs" data-act="design-event-config">配置脚本</button>
        </div>
        <div class="prop-inline-row">
          <span class="prop-label-text mono">blur（失焦）</span>
          <button type="button" class="el-button el-button--xs" data-act="design-event-config">配置脚本</button>
        </div>
        <p class="prop-hint">事件脚本沿用设计器通用事件配置。</p>`;
    }
    if (S.variant === 'A') return variantAProps();
    if (S.variant === 'B') return variantBProps();
    return variantCProps();
  }

  function paletteHtml() {
    const S = LCVP.S;
    const kw = S.paletteKeyword.trim().toLowerCase();
    const bizList = BUSINESS_MATERIALS.filter((m) => !kw || m.label.toLowerCase().includes(kw));
    const basicList = BASIC_MATERIALS.filter((m) => !kw || m.label.toLowerCase().includes(kw));
    const showBasicOpen = kw ? basicList.length > 0 : S.basicOpen;

    return `<aside class="palette-panel" aria-label="物料组件面板">
      <div class="palette-head">
        <input type="text" class="el-input__inner is-small" placeholder="搜索组件" value="${esc(S.paletteKeyword)}" data-input-act="design-palette-search" data-focus-key="palette-search" aria-label="搜索组件" />
      </div>
      <div class="palette-scroll">
        <button type="button" class="palette-group-head" data-act="design-toggle-basic-group" aria-expanded="${showBasicOpen ? 'true' : 'false'}">
          ${icon(showBasicOpen ? 'chevronDown' : 'chevronRight', 13)}<span>基础组件</span><span class="palette-group-count">${basicList.length}</span>
        </button>
        ${
          showBasicOpen
            ? `<div class="palette-grid">${basicList
                .map((m) => `<button type="button" class="palette-item" data-act="design-select-material" data-name="${esc(m.label)}">${icon(m.icon, 15)}<span>${esc(m.label)}</span></button>`)
                .join('')}</div>`
            : '<div style="height:4px"></div>'
        }

        <button type="button" class="palette-group-head is-business" data-act="design-toast-biz" aria-expanded="true">
          ${icon('chevronDown', 13)}<span>业务组件</span><span class="palette-group-count">${bizList.length}</span>
        </button>
        <div class="palette-grid">
          ${bizList
            .map((m) => {
              const sel = m.name === 'lcViewPicker';
              return `<button type="button" class="palette-item${sel ? ' is-selected' : ''}" data-act="design-select-material" data-name="${esc(m.name)}" title="${sel ? '视图选择器（当前选中，可拖拽入画布）' : esc(m.label)}">
                ${m.isNew ? '<span class="palette-item-corner">NEW</span>' : ''}
                ${icon(m.icon, 16)}
                <span>${esc(m.label)}</span>
              </button>`;
            })
            .join('')}
        </div>
        ${
          kw && bizList.length === 0 && basicList.length === 0
            ? `<div style="padding:14px 4px;text-align:center;color:var(--lc-text-3);font-size:12px">未找到匹配组件</div>`
            : `<div class="palette-tip-card">
                <div><b>视图选择器</b> · 当前选中</div>
                <div>类型：<span class="mono">lcViewPicker</span> · 可拖拽</div>
                <div>建字段组件 · 存储 JSON（id + label）</div>
              </div>`
        }
      </div>
    </aside>`;
  }

  function canvasTriggerPreview() {
    return LCVP.runtime.triggerHtml({
      context: 'design',
      multiple: LCVP.S.multiple,
      placeholder: LCVP.S.placeholder || '请选择供应商选择',
    });
  }

  function canvasHtml() {
    const S = LCVP.S;
    const vpSpan = S.styleWidth === '50%' ? '' : ' is-span-2';
    return `<div class="canvas-wrap" aria-label="表单设计画布">
      <div class="canvas-sheet">
        <div class="canvas-sheet-head">
          <div>
            <div class="canvas-sheet-title">采购申请单</div>
            <div class="canvas-sheet-sub">标签顶对齐 · 点击组件配置属性</div>
          </div>
          ${tagHtml('表单设计画布', 'info')}
        </div>
        <div class="canvas-grid">
          <div class="canvas-field">
            <div class="canvas-field-label">申请单号 <span class="canvas-field-tag">流水号</span></div>
            <input type="text" class="el-input__inner is-small" disabled placeholder="保存后自动生成" aria-label="申请单号" />
          </div>
          <div class="canvas-field">
            <div class="canvas-field-label">申请人 <span class="canvas-field-tag">用户选择器</span></div>
            <div class="vp-trigger vp-trigger--a" style="min-height:28px;height:28px;cursor:default">
              <span class="vp-trigger-text">张三</span>
              <span class="vp-trigger-chevron">${icon('user', 13)}</span>
            </div>
          </div>
          <div class="canvas-field">
            <div class="canvas-field-label">期望交货日期</div>
            <div class="vp-trigger vp-trigger--a" style="min-height:28px;height:28px;cursor:default">
              <span class="vp-trigger-text is-placeholder">请选择日期</span>
              <span class="vp-trigger-chevron">${icon('calendar', 13)}</span>
            </div>
          </div>

          <div class="canvas-field${vpSpan} is-active" data-testid="canvas-vp-selected">
            <div class="canvas-field-label">
              ${tagHtml('视图选择器', 'brand')}
              <span style="color:var(--lc-danger)">${S.required ? '*' : ''}</span>${esc(S.fieldTitle || '供应商选择')}
              <span class="canvas-field-tag mono">${esc(S.fieldName)}${S.multiple ? ' · 多选' : ''}${S.lcHidden ? ' · 隐藏' : ''}</span>
              <div class="field-tools">
                <button type="button" class="field-tool-btn" data-act="design-copy-node" aria-label="复制组件" title="复制组件">${icon('copy', 12)}</button>
                <button type="button" class="field-tool-btn" data-act="design-delete-node" aria-label="删除组件" title="删除组件">${icon('trash', 12)}</button>
              </div>
            </div>
            ${canvasTriggerPreview()}
          </div>

          <div class="canvas-field">
            <div class="canvas-field-label">联系人 <span class="canvas-field-tag mono">contact_person</span></div>
            <input type="text" class="el-input__inner is-small" disabled placeholder="运行时由选择器带出" aria-label="联系人预览" />
          </div>
          <div class="canvas-field">
            <div class="canvas-field-label">联系电话 <span class="canvas-field-tag mono">contact_phone</span></div>
            <input type="text" class="el-input__inner is-small" disabled placeholder="运行时由选择器带出" aria-label="联系电话预览" />
          </div>
          <div class="canvas-field">
            <div class="canvas-field-label">采购预算 <span class="canvas-field-tag mono">budget</span></div>
            <input type="text" class="el-input__inner is-small" placeholder="请输入数字" aria-label="采购预算预览" />
          </div>
          <div class="canvas-field">
            <div class="canvas-field-label" style="color:var(--lc-text-3)">隐藏域胶囊示意</div>
            <div class="hidden-capsule">${icon('lock', 12)}<span>隐藏域 · 统一社会信用代码</span><span class="mono">tax_code</span></div>
          </div>
          <div class="canvas-field is-span-2">
            <div class="canvas-field-label">采购事由 <span class="canvas-field-tag mono">reason</span></div>
            <textarea class="el-input__inner" style="min-height:56px" disabled placeholder="运行时填写采购背景与用途"></textarea>
          </div>
          <div class="canvas-field is-span-2">
            <div class="approval-mock">
              <div class="approval-mock-head">${icon('layers', 14)}<span>审批记录</span>${tagHtml('业务组件', 'info')}</div>
              <div class="approval-mock-body">流程发起后展示审批节点、处理人与意见</div>
            </div>
          </div>
        </div>
      </div>
    </div>`;
  }

  function renderScene() {
    const S = LCVP.S;
    const tabsHtml = `<span class="app-window-tab is-active">${icon('edit', 13)}<span>表单设计</span></span><span class="app-window-tab">表单列表</span>`;
    const bodyHtml = `<div class="designer-window-body">
      <div class="designer-topbar">
        <button type="button" class="el-button el-button--small is-icon-only" style="width:28px;border-color:var(--lc-border)" data-act="design-back" aria-label="返回" title="返回表单列表">${icon('arrowLeft', 15)}</button>
        <span class="designer-form-name">采购申请单</span>
        <span class="designer-save-tag${S.dirty ? ' is-dirty' : ''}"><i></i>${S.dirty ? '未保存更改' : '已保存草稿'}</span>
        <div class="designer-top-actions">
          <button type="button" class="el-button el-button--small" data-act="design-undo">${icon('undo', 13)} 撤销</button>
          <button type="button" class="el-button el-button--small" data-act="design-redo">${icon('redo', 13)} 重做</button>
          <button type="button" class="el-button el-button--small" data-act="design-preview">${icon('eye', 13)} 预览</button>
          <button type="button" class="el-button el-button--small el-button--primary" data-act="design-save">${icon('save', 13)} 保存</button>
        </div>
      </div>
      <div class="designer-layout">
        ${paletteHtml()}
        ${canvasHtml()}
        <aside class="props-panel" aria-label="属性配置面板">
          <div class="props-mode-tabs">
            <button type="button" class="props-mode-tab is-active" data-act="design-mode-tab" data-value="comp">组件</button>
            <button type="button" class="props-mode-tab" data-act="design-mode-tab" data-value="form">表单</button>
          </div>
          <div class="props-sub-tabs" role="tablist" aria-label="属性分类">
            <button type="button" role="tab" aria-selected="${S.propTab === 'props'}" class="props-sub-tab${S.propTab === 'props' ? ' is-active' : ''}" data-act="design-prop-tab" data-value="props">属性</button>
            <button type="button" role="tab" aria-selected="${S.propTab === 'rules'}" class="props-sub-tab${S.propTab === 'rules' ? ' is-active' : ''}" data-act="design-prop-tab" data-value="rules">校验</button>
            <button type="button" role="tab" aria-selected="${S.propTab === 'style'}" class="props-sub-tab${S.propTab === 'style' ? ' is-active' : ''}" data-act="design-prop-tab" data-value="style">样式</button>
            <button type="button" role="tab" aria-selected="${S.propTab === 'event'}" class="props-sub-tab${S.propTab === 'event' ? ' is-active' : ''}" data-act="design-prop-tab" data-value="event">事件</button>
          </div>
          <div class="props-scroll">${propsBodyHtml()}</div>
        </aside>
      </div>
    </div>`;
    return LCVP.windowShellHtml({
      title: '表单设计',
      tabsHtml,
      extraClass: '',
      forceMax: true,
      bodyClass: 'designer-window-body',
      bodyHtml,
    });
  }

  function handleAction(act, el, source) {
    const S = LCVP.S;
    const refreshProps = () => {
      LCVP.writeUrl();
      LCVP.renderToolbar();
      LCVP.renderScene();
      LCVP.renderStatePanel();
    };

    switch (act) {
      case 'design-save': {
        if (S.targetViewDeleted) {
          LCVP.toast('保存失败：目标视图不存在或已删除，请重新选择目标视图', 'error');
          return true;
        }
        if (!LCVP.isDisplayFieldValid()) {
          LCVP.toast('保存失败：显示字段已失效或为空，请重新选择显示字段', 'error');
          return true;
        }
        const badCarry = S.carryOver.some((r) => !r.source || !r.target || !LCVP.isSourceValid(LCVP.getView(S.view), r.source) || !LCVP.isCarryTargetValid(r.target));
        if (badCarry) {
          LCVP.toast('保存失败：带出映射存在未选择或不合法的源/目标字段', 'error');
          return true;
        }
        S.dirty = false;
        LCVP.renderScene();
        LCVP.toast(`表单设计已保存（目标视图 ${LCVP.getView(S.view).id} 校验通过）`);
        return true;
      }
      case 'design-preview':
        S.scene = 'runtime';
        S.dialogOpen = false;
        S.configDialogOpen = false;
        S.statePanel = true;
        LCVP.writeUrl();
        LCVP.renderAll();
        LCVP.toast('已进入运行时表单预览，点击「供应商选择」可打开目标视图弹窗');
        return true;
      case 'design-undo':
      case 'design-redo':
        LCVP.toast('原型示意：撤销 / 重做不影响当前演示配置');
        return true;
      case 'design-back':
        LCVP.toast('原型示意：返回表单列表');
        return true;
      case 'design-mode-tab':
        if (el.getAttribute('data-value') === 'form') LCVP.toast('原型聚焦「组件」页签的视图选择器专属配置');
        return true;
      case 'design-prop-tab':
        S.propTab = el.getAttribute('data-value') || 'props';
        LCVP.renderScene();
        return true;
      case 'design-toggle-basic-group':
        S.basicOpen = !S.basicOpen;
        LCVP.renderScene();
        return true;
      case 'design-toast-biz':
        LCVP.toast('「业务组件」分组已展开，视图选择器位于「关联表单」之后');
        return true;
      case 'design-select-material': {
        const name = el.getAttribute('data-name');
        if (name === 'lcViewPicker') LCVP.toast('视图选择器已在画布选中（建字段业务组件，列名 ' + S.fieldName + '）');
        else LCVP.toast('原型演示聚焦「视图选择器」，已保持主角字段选中');
        return true;
      }
      case 'design-copy-node':
        LCVP.toast('原型示意：已复制视图选择器节点结构');
        return true;
      case 'design-delete-node':
        LCVP.toast('主角字段是演示锚点，已保留在画布中', 'error');
        return true;
      case 'design-formula-config':
        LCVP.toast('计算公式沿用现有可视化公式编辑器（通用字段机制，非专属配置）');
        return true;
      case 'design-linkage-edit':
        LCVP.toast('组件联动沿用现有「隐藏 / 禁用 / 启用」可视化与 JSON 编辑器');
        return true;
      case 'design-event-config':
        LCVP.toast('原型示意：打开通用事件脚本编辑器');
        return true;

      // 开关
      case 'design-toggle-multiple':
        S.multiple = !S.multiple;
        if (S.cDraft) S.cDraft.multiple = S.multiple;
        S.dirty = true;
        refreshProps();
        return true;
      case 'design-toggle-required':
        S.required = !S.required;
        LCVP.renderScene();
        return true;
      case 'design-toggle-disabled':
        S.disabled = !S.disabled;
        LCVP.renderScene();
        return true;
      case 'design-toggle-hidden':
        S.lcHidden = !S.lcHidden;
        LCVP.renderScene();
        LCVP.toast(S.lcHidden ? '已开启 lcHidden：运行时将不渲染此字段（设计器保留以便继续配置）' : '已关闭隐藏字段开关');
        return true;
      case 'design-toggle-linkage':
        S.linkageOpen = !S.linkageOpen;
        LCVP.renderScene();
        return true;

      // 输入（input / change）
      case 'design-title':
        S.fieldTitle = el.value;
        S.dirty = true;
        LCVP.renderScene();
        return true;
      case 'design-field-name':
        S.fieldName = el.value || 'supplier_pick';
        S.dirty = true;
        LCVP.renderScene();
        return true;
      case 'design-placeholder':
        S.placeholder = el.value;
        S.dirty = true;
        LCVP.renderScene();
        return true;
      case 'design-palette-search':
        S.paletteKeyword = el.value;
        LCVP.renderScene();
        return true;
      case 'design-style-width':
        S.styleWidth = el.value;
        LCVP.renderScene();
        return true;
      case 'design-style-label':
        LCVP.toast('原型画布固定演示标签顶对齐布局');
        return true;

      // 4 项专属配置
      case 'design-target-view':
        if (source !== 'change') return true;
        LCVP.applyViewChange(el.value);
        refreshProps();
        LCVP.toast(`目标视图已切换为「${LCVP.getView(S.view).name}」，显示字段与带出示例已同步适配`);
        return true;
      case 'design-display-field':
        if (source !== 'change') return true;
        S.displayField = el.value;
        S.dirty = true;
        refreshProps();
        return true;
      case 'design-display-field-input':
        if (source !== 'input') return true;
        S.displayField = el.value;
        S.dirty = true;
        LCVP.writeUrl();
        LCVP.renderScene();
        LCVP.renderToolbar();
        LCVP.renderStatePanel();
        return true;
      case 'design-carry-source':
        if (source !== 'change') return true;
        {
          const i = Number(el.getAttribute('data-index'));
          if (S.carryOver[i]) S.carryOver[i].source = el.value;
          S.dirty = true;
          refreshProps();
        }
        return true;
      case 'design-carry-source-input':
        if (source !== 'input') return true;
        {
          const i = Number(el.getAttribute('data-index'));
          if (S.carryOver[i]) S.carryOver[i].source = el.value;
          S.dirty = true;
          LCVP.writeUrl();
          LCVP.renderScene();
          LCVP.renderStatePanel();
          LCVP.renderToolbar();
        }
        return true;
      case 'design-carry-target':
        if (source !== 'change') return true;
        {
          const i = Number(el.getAttribute('data-index'));
          if (S.carryOver[i]) S.carryOver[i].target = el.value;
          S.dirty = true;
          refreshProps();
        }
        return true;
      case 'design-add-carry': {
        const sugg = LCVP.carryPairSuggestions(S.view);
        const usedTargets = new Set(S.carryOver.map((r) => r.target));
        const pick = sugg.find((p) => !usedTargets.has(p.target)) || sugg[0];
        S.carryOver.push({ source: pick.source, target: pick.target });
        S.dirty = true;
        refreshProps();
        LCVP.toast(`已新增映射示例：${LCVP.sourceLabel(LCVP.getView(S.view), pick.source)} → ${LCVP.targetMeta(pick.target).label}`);
        return true;
      }
      case 'design-remove-carry': {
        const i = Number(el.getAttribute('data-index'));
        if (!Number.isNaN(i) && S.carryOver[i]) S.carryOver.splice(i, 1);
        S.dirty = true;
        refreshProps();
        return true;
      }
      case 'open-c-config':
        S.configDialogOpen = true;
        S.cDraft = {
          view: S.view,
          multiple: S.multiple,
          displayField: S.displayField,
          carryOver: S.carryOver.map((r) => Object.assign({}, r)),
        };
        LCVP.writeUrl();
        LCVP.renderOverlay();
        LCVP.renderToolbar();
        return true;
      default:
        return false;
    }
  }

  LCVP.design = { renderScene, handleAction, sourceControl, targetControl };
})();
