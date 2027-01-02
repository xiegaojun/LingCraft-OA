/* global window */
(function () {
  'use strict';

  const LCVP = window.LCVP;
  const { icon, esc, switchHtml, tagHtml, selectHtml } = LCVP;

  function ensureDraft() {
    const S = LCVP.S;
    if (!S.cDraft) {
      S.cDraft = {
        view: S.view,
        multiple: S.multiple,
        displayField: S.displayField,
        carryOver: S.carryOver.map((r) => Object.assign({}, r)),
      };
    }
    return S.cDraft;
  }

  function closeDialog(notify) {
    const S = LCVP.S;
    S.configDialogOpen = false;
    S.cDraft = null;
    LCVP.writeUrl();
    LCVP.renderOverlay();
    LCVP.renderToolbar();
    if (notify) LCVP.toast('已取消配置编辑，右侧摘要卡与字段配置未变更');
  }

  function controlTypeShort(control) {
    if (control === 'select') return '下拉';
    if (control === 'daterange') return '日期区间';
    return '文本';
  }

  function renderDialog() {
    const S = LCVP.S;
    const d = ensureDraft();
    const view = LCVP.getView(d.view);
    const viewTagType = view.type === 'join' ? 'brand' : view.type === 'api' ? 'warning' : 'info';
    const cols = LCVP.visibleColumns(view);
    const defaultDf = LCVP.defaultDisplayField(d.view);
    const displayValid = Boolean(d.displayField) && LCVP.isSourceValid(view, d.displayField);
    const isDefaultDisplay = d.displayField === defaultDf;

    const viewOptions = [
      { value: 'supplier', label: '供应商档案视图' },
      { value: 'join', label: '采购订单-供应商组合视图' },
      { value: 'api', label: '外部供应商名录 API 视图' },
    ];

    const leftHtml = `<div class="c-col-left">
      <div class="prop-label" style="font-size:12.5px"><span style="color:var(--lc-danger)">*</span> 目标视图 ${tagHtml(view.typeLabel, viewTagType)}</div>
      ${selectHtml({ value: d.view, options: viewOptions, changeAct: 'c-view', ariaLabel: '目标视图', focusKey: 'c-target-view' })}
      <p class="prop-hint">候选为全部未删除视图（单表单 / 组合多表单 / 自定义 API）；运行时跟随视图最新定义。</p>

      <div class="c-preview-panel">
        <div class="c-preview-head">
          <span>视图可见列预览</span>
          <span class="mono" style="font-size:11px;color:var(--lc-text-3)">ID ${view.id} · ${cols.length} 列</span>
        </div>
        <div class="c-preview-cols">
          ${cols
            .map(
              (c, idx) => `<div class="c-col-row${c.field === d.displayField ? ' is-display' : ''}" title="${esc(c.title)}（${esc(c.field)}）">
                <span class="c-col-idx">${idx + 1}</span>
                <span class="c-col-title">${esc(c.title)}</span>
                <span class="c-col-field mono">${esc(c.field)}</span>
                <span>${c.field === d.displayField ? tagHtml('显示', 'warning') : ''}</span>
              </div>`
            )
            .join('')}
        </div>
        ${
          displayValid && !cols.some((c) => c.field === d.displayField)
            ? `<div style="padding:7px 11px;border-top:1px solid var(--lc-border);font-size:11px;color:var(--lc-text-3)">当前显示字段「${esc(LCVP.sourceLabel(view, d.displayField))}」为主表单可用字段，未在列表列展示。</div>`
            : ''
        }
        <div class="c-preview-head" style="border-top:1px solid var(--lc-border)">
          <span>搜索项预览（searchItems）</span>
          <span class="mono" style="font-size:11px;color:var(--lc-text-3)">${view.searchItems.length} 项</span>
        </div>
        <div class="c-chip-wrap">
          ${view.searchItems.map((s) => `<span class="c-chip">${esc(s.label)}<small>${controlTypeShort(s.control)}</small></span>`).join('')}
        </div>
        <div style="padding:0 11px 10px;font-size:11px;color:var(--lc-text-3);line-height:1.55">
          运行弹窗直接复用可见列（含列宽/格式化）、搜索项与分页大小（每页 ${view.pageSize} 条），无需重复配置。
        </div>
      </div>
    </div>`;

    const displaySection =
      view.type === 'api'
        ? `<input type="text" class="el-input__inner" value="${esc(d.displayField)}" placeholder="输入接口返回行字段名，如 supplierName" aria-label="显示字段（手填）" data-input-act="c-display-input" data-focus-key="c-display-input" />
           <p class="prop-hint">自定义 API 数据源无字段元数据，请填写接口返回行字段名。</p>
           ${displayValid ? '' : `<p class="prop-error">显示字段不能为空，请填写接口返回字段名</p>`}`
        : `${selectHtml({
              value: d.displayField,
              groups: LCVP.sourceGroups(view),
              changeAct: 'c-display-field',
              invalid: !displayValid,
              ariaLabel: '显示字段',
              focusKey: 'c-display-select',
            })}
           <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:6px;flex-wrap:wrap">
             ${tagHtml(isDefaultDisplay ? '默认：第一列可见列' : `默认：第一列可见列（当前为自定义）`, isDefaultDisplay ? 'brand' : 'info')}
             <button type="button" class="el-button is-link link-muted" data-act="c-reset-display" style="height:20px;font-size:11px">恢复默认</button>
           </div>
           ${displayValid ? '' : `<p class="prop-error">已失效，请重新选择</p>`}`;

    const carryRowsHtml = d.carryOver
      .map((row, i) => {
        const badSource = !row.source || !LCVP.isSourceValid(view, row.source);
        const badTarget = !row.target || !LCVP.isCarryTargetValid(row.target);
        return `<div class="c-carry-item" data-testid="c-config-carry-${i}">
          <div class="c-carry-row">
            ${LCVP.design.sourceControl(row, i, 'c', 'c-carry')}
            <span class="carry-arrow">${icon('arrowRight', 13)}</span>
            ${LCVP.design.targetControl(row, i, 'c', true)}
            <button type="button" class="vp-icon-del" style="height:32px" data-act="c-remove-carry" data-index="${i}" aria-label="删除第 ${i + 1} 条映射" title="删除此映射">${icon('trash', 14)}</button>
          </div>
          ${badSource || badTarget ? `<p class="prop-error">${badSource ? '源字段已失效或未填写，请重新选择；' : ''}${badTarget ? '目标字段已失效或未选择，请重新选择' : ''}</p>` : ''}
        </div>`;
      })
      .join('');

    const rightHtml = `<div class="c-col-right">
      <section class="c-section">
        <div class="c-section-title">选择方式</div>
        <div class="prop-inline-row" style="margin-bottom:4px">
          <span class="prop-label-text">是否多选 <span class="mono" style="font-size:11px;color:var(--lc-text-3)">multiple</span></span>
          <div style="display:flex;align-items:center;gap:8px">
            <span style="font-size:12px;color:var(--lc-text-3)">${d.multiple ? '多选' : '单选'}</span>
            ${switchHtml({ checked: d.multiple, act: 'c-multiple', label: '是否多选', focusKey: 'c-multiple-switch' })}
          </div>
        </div>
        <div class="c-code-note">
          <div>单选保存 <span class="mono" style="color:var(--lc-text)">{ id, label }</span>，多选保存 <span class="mono" style="color:var(--lc-text)">[{ id, label }, ...]</span></div>
          <div style="margin-top:2px">label 为选中时「显示字段」的值快照；目标记录改名或删除后，历史 label 依然原样展示。</div>
        </div>
      </section>

      <section class="c-section">
        <div class="c-section-title">显示字段</div>
        <div class="prop-label" style="font-size:12px">候选项标签字段（同时作为 label 快照来源）</div>
        ${displaySection}
      </section>

      <section class="c-section" style="margin-bottom:4px">
        <div class="c-section-title">带出字段（carryOver）</div>
        <div class="c-carry-head">
          <span>源字段（目标视图）</span>
          <span class="carry-arrow">${icon('arrowRight', 12)}</span>
          <span>目标字段（当前表单）</span>
          <span></span>
        </div>
        ${d.carryOver.length === 0 ? `<p class="prop-hint" style="margin-bottom:10px">暂未配置带出映射</p>` : carryRowsHtml}
        <button type="button" class="vp-dashed-add" data-act="c-add-carry" style="height:30px">${icon('plus', 13)} 添加映射</button>
        <p class="prop-hint" style="margin-top:8px">多选时按所选顺序取值、跳过空值，并以英文逗号拼接写入目标字段（数字等类型自动转换）。目标下拉仅列出可作为带出目标的当前表单字段（排除自身、流水号、业务组件）。</p>
      </section>
    </div>`;

    const bodyHtml = `
      <div class="c-config-body">
        ${leftHtml}
        ${rightHtml}
      </div>
      <div class="pd-footer">
        <span class="pd-feedback">草稿预览：${esc(view.name)} · ${d.multiple ? '多选' : '单选'} · 显示 ${esc(d.displayField || '未填')} · 带出 ${d.carryOver.length} 条（保存后生效）</span>
        <div class="pd-actions">
          <button type="button" class="el-button" data-act="c-cancel">取消</button>
          <button type="button" class="el-button el-button--primary" data-act="c-save">保存配置</button>
        </div>
      </div>`;

    const modalHtml = `<div class="vp-mask" role="presentation">
      <section class="vp-modal vp-modal--config" role="dialog" aria-modal="true" aria-label="配置视图选择器" data-testid="c-config-dialog">
        <div class="pd-header">
          <div class="pd-title-side">
            <span class="pd-mode-icon">${icon('sliders', 18)}</span>
            <div class="pd-title-text">
              <div class="pd-title-line"><h3 class="pd-title">配置视图选择器 · ${esc(S.fieldTitle || '供应商选择')}</h3>${tagHtml('独立配置器', 'brand')}</div>
              <div class="pd-subtitle">左栏预览目标视图结构，右栏配置专属 4 项；保存后写回设计器摘要卡</div>
            </div>
          </div>
          <button type="button" class="pd-close" data-act="c-cancel" aria-label="关闭配置弹窗">${icon('close', 16)}</button>
        </div>
        ${bodyHtml}
      </section>
    </div>`;

    return modalHtml.replace('<div class="vp-mask" role="presentation">', `<div class="vp-mask${S.statePanel ? ' has-state-panel' : ''}" role="presentation">`);
  }

  function handleAction(act, el, source) {
    const S = LCVP.S;
    switch (act) {
      case 'c-cancel':
        closeDialog(true);
        return true;
      case 'c-save': {
        const d = ensureDraft();
        const view = LCVP.getView(d.view);
        if (!d.displayField || !LCVP.isSourceValid(view, d.displayField)) {
          LCVP.toast('保存配置失败：请填写或选择有效的显示字段', 'error');
          return true;
        }
        const badRow = d.carryOver.some((r) => !r.source || !r.target || !LCVP.isSourceValid(view, r.source) || !LCVP.isCarryTargetValid(r.target));
        if (badRow) {
          LCVP.toast('保存配置失败：带出映射存在空值或已失效的源/目标字段', 'error');
          return true;
        }
        S.view = d.view;
        S.multiple = Boolean(d.multiple);
        S.displayField = d.displayField;
        S.carryOver = d.carryOver.map((r) => ({ source: r.source, target: r.target }));
        S.targetViewDeleted = false;
        S.dirty = true;
        S.configDialogOpen = false;
        S.cDraft = null;
        LCVP.writeUrl();
        LCVP.renderAll();
        LCVP.toast('已保存视图选择器配置，右侧摘要卡与运行时弹窗已同步更新');
        return true;
      }
      case 'c-view':
        if (source !== 'change') return true;
        {
          const d = ensureDraft();
          d.view = el.value;
          d.displayField = LCVP.defaultDisplayField(d.view);
          d.carryOver = LCVP.defaultCarry(d.view).map((r) => Object.assign({}, r));
          LCVP.renderOverlay();
        }
        return true;
      case 'c-multiple':
        ensureDraft().multiple = !ensureDraft().multiple;
        LCVP.renderOverlay();
        return true;
      case 'c-display-field':
        if (source !== 'change') return true;
        ensureDraft().displayField = el.value;
        LCVP.renderOverlay();
        return true;
      case 'c-display-input':
        if (source !== 'input') return true;
        ensureDraft().displayField = el.value;
        LCVP.renderOverlay();
        return true;
      case 'c-reset-display':
        ensureDraft().displayField = LCVP.defaultDisplayField(ensureDraft().view);
        LCVP.renderOverlay();
        return true;
      case 'c-carry-source':
        if (source !== 'change') return true;
        {
          const d = ensureDraft();
          const i = Number(el.getAttribute('data-index'));
          if (d.carryOver[i]) d.carryOver[i].source = el.value;
          LCVP.renderOverlay();
        }
        return true;
      case 'c-carry-source-input':
        if (source !== 'input') return true;
        {
          const d = ensureDraft();
          const i = Number(el.getAttribute('data-index'));
          if (d.carryOver[i]) d.carryOver[i].source = el.value;
          LCVP.renderOverlay();
        }
        return true;
      case 'c-carry-target':
        if (source !== 'change') return true;
        {
          const d = ensureDraft();
          const i = Number(el.getAttribute('data-index'));
          if (d.carryOver[i]) d.carryOver[i].target = el.value;
          LCVP.renderOverlay();
        }
        return true;
      case 'c-add-carry': {
        const d = ensureDraft();
        const sugg = LCVP.carryPairSuggestions(d.view);
        const usedTargets = new Set(d.carryOver.map((r) => r.target));
        const pick = sugg.find((p) => !usedTargets.has(p.target)) || sugg[0];
        d.carryOver.push({ source: pick.source, target: pick.target });
        LCVP.renderOverlay();
        return true;
      }
      case 'c-remove-carry': {
        const d = ensureDraft();
        const i = Number(el.getAttribute('data-index'));
        if (!Number.isNaN(i) && d.carryOver[i]) d.carryOver.splice(i, 1);
        LCVP.renderOverlay();
        return true;
      }
      default:
        return false;
    }
  }

  LCVP.configC = { renderDialog, closeDialog, handleAction };
})();
