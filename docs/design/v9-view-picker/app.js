/* global window, document, URL, URLSearchParams, setTimeout, clearTimeout, console */
(function () {
  'use strict';

  const LCVP = (window.LCVP = window.LCVP || {});

  /* ==================== 1. 图标与基础工具 ==================== */
  const ICONS = {
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    role: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 12l2 2 4-4"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
    org: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="8.5" y="14" width="7" height="7" rx="1"/><path d="M6.5 10v2h11v-2M12 12v2"/>',
    briefcase: '<rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 7V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>',
    minimize: '<path d="M5 12h14"/>',
    maximize: '<rect x="5" y="5" width="14" height="14" rx="1.5"/>',
    restore: '<rect x="3" y="7" width="12" height="12" rx="1.5"/><path d="M8 7V5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-2"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    chevronLeft: '<path d="M14 6l-6 6 6 6"/>',
    chevronRight: '<path d="M10 6l6 6-6 6"/>',
    chevronDown: '<path d="M6 9l6 6 6-6"/>',
    chevronUp: '<path d="M6 15l6-6 6 6"/>',
    fileText: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
    user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
    lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
    check: '<path d="M20 6L9 17l-5-5"/>',
    table: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M3 14h18M9 9v11M15 9v11"/>',
    viewPicker: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M9 9v11"/><path d="M13.5 14.5l2 2 3-3"/>',
    sliders: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3"/><path d="M1 14h6M9 8h6M17 16h6"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    trash: '<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v5M14 11v5"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
    arrowLeft: '<path d="M19 12H5M12 19l-7-7 7-7"/>',
    arrowRight: '<path d="M5 12h14M12 5l7 7-7 7"/>',
    calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"/>',
    code: '<path d="M16 18l6-6-6-6M8 6l-6 6 6 6"/>',
    layers: '<path d="M12 2l10 5-10 5L2 7z"/><path d="M2 12l10 5 10-5M2 17l10 5 10-5"/>',
    save: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><path d="M17 21v-8H7v8M7 3v5h8"/>',
    undo: '<path d="M3 7v6h6"/><path d="M3 13a9 9 0 1 0 3-7.7L3 7"/>',
    redo: '<path d="M21 7v6h-6"/><path d="M21 13a9 9 0 1 1-3-7.7L21 7"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
    warning: '<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><path d="M12 9v4M12 17h.01"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    building: '<rect x="4" y="3" width="16" height="18" rx="1"/><path d="M9 21v-4h6v4M8 7h2M14 7h2M8 11h2M14 11h2"/>',
    eye: '<path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  };

  function icon(name, size, strokeWidth) {
    const s = size || 14;
    const sw = strokeWidth || 1.5;
    const body = ICONS[name] || ICONS.fileText;
    return `<svg viewBox="0 0 24 24" width="${s}" height="${s}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function switchHtml(opts) {
    const checked = Boolean(opts.checked);
    return `<button type="button" role="switch" aria-checked="${checked ? 'true' : 'false'}" aria-label="${esc(opts.label || '开关')}" class="el-switch${checked ? ' is-checked' : ''}"${opts.disabled ? ' disabled' : ''} data-act="${esc(opts.act || '')}"${opts.key ? ` data-key="${esc(opts.key)}"` : ''}${opts.index != null ? ` data-index="${opts.index}"` : ''}${opts.focusKey ? ` data-focus-key="${esc(opts.focusKey)}"` : ''}><span class="el-switch__core"></span></button>`;
  }

  function checkboxHtml(opts) {
    const checked = Boolean(opts.checked);
    const ind = Boolean(opts.indeterminate) && !checked;
    const cls = `el-checkbox-box${checked ? ' is-checked' : ''}${ind ? ' is-indeterminate' : ''}`;
    return `<button type="button" role="checkbox" aria-checked="${ind ? 'mixed' : checked ? 'true' : 'false'}" aria-label="${esc(opts.label || '选择')}" class="${cls}" data-act="${esc(opts.act || '')}"${opts.id != null ? ` data-id="${esc(opts.id)}"` : ''}>${checked ? icon('check', 10, 2.6) : ''}</button>`;
  }

  function radioHtml(opts) {
    return `<button type="button" role="radio" aria-checked="${opts.checked ? 'true' : 'false'}" aria-label="${esc(opts.label || '单选')}" class="vp-radio${opts.checked ? ' is-checked' : ''}" data-act="${esc(opts.act || '')}" data-id="${esc(opts.id)}"></button>`;
  }

  function tagHtml(text, type, inner) {
    return `<span class="el-tag el-tag--${type || 'info'} el-tag--small">${inner ? text : esc(text)}</span>`;
  }

  /**
   * 原生 select 封装成 el-select 外观；仅通过 change 事件触发 data-change-act，避免与 click 委托冲突。
   */
  function selectHtml(opts) {
    const value = opts.value == null ? '' : String(opts.value);
    const allValues = [];
    const renderOpts = (list) =>
      (list || [])
        .map((o) => {
          const v = String(o.value);
          allValues.push(v);
          const sel = v === value ? ' selected' : '';
          return `<option value="${esc(v)}"${o.disabled ? ' disabled' : ''}${sel}>${esc(o.label)}</option>`;
        })
        .join('');
    let body = '';
    if (opts.placeholder != null) {
      body += `<option value=""${value === '' ? ' selected' : ''}>${esc(opts.placeholder)}</option>`;
      allValues.push('');
    }
    if (opts.groups) {
      body += opts.groups.map((g) => `<optgroup label="${esc(g.label)}">${renderOpts(g.options)}</optgroup>`).join('');
    } else {
      body += renderOpts(opts.options || []);
    }
    let invalidExtra = '';
    if (value !== '' && !allValues.includes(value)) {
      const label = opts.invalidLabel || `${value}（已失效，请重新选择）`;
      invalidExtra = `<option value="${esc(value)}" selected disabled>${esc(label)}</option>`;
    }
    const attrs = [
      `class="vp-select${opts.small ? ' is-small' : ''}${opts.invalid ? ' is-invalid' : ''}"`,
      `aria-label="${esc(opts.ariaLabel || opts.label || '下拉选择')}"`,
    ];
    if (opts.changeAct) attrs.push(`data-change-act="${esc(opts.changeAct)}"`);
    if (opts.inputAct) attrs.push(`data-input-act="${esc(opts.inputAct)}"`);
    if (opts.id != null) attrs.push(`data-id="${esc(opts.id)}"`);
    if (opts.index != null) attrs.push(`data-index="${opts.index}"`);
    if (opts.key) attrs.push(`data-key="${esc(opts.key)}"`);
    if (opts.disabled) attrs.push('disabled');
    if (opts.focusKey) attrs.push(`data-focus-key="${esc(opts.focusKey)}"`);
    if (opts.extraAttrs) attrs.push(opts.extraAttrs);
    return `<div class="vp-select-wrap"><select ${attrs.join(' ')}>${invalidExtra}${body}</select></div>`;
  }

  function highlightJson(obj) {
    const raw = JSON.stringify(obj, null, 2);
    let out = '';
    let last = 0;
    const re = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null|-?\d+(?:\.\d+)?)\b/g;
    let m;
    while ((m = re.exec(raw)) !== null) {
      out += esc(raw.slice(last, m.index));
      if (m[1] !== undefined) {
        out += m[2] ? `<span class="j-key">${esc(m[1])}</span>${esc(m[2])}` : `<span class="j-str">${esc(m[1])}</span>`;
      } else {
        out += `<span class="j-num">${esc(m[3])}</span>`;
      }
      last = re.lastIndex;
    }
    out += esc(raw.slice(last));
    return out;
  }

  /* ==================== 2. 视图与表单模拟元数据 ==================== */
  const VIEWS = {
    supplier: {
      key: 'supplier',
      id: 301,
      name: '供应商档案视图',
      type: 'single',
      typeLabel: '单表单',
      pageSize: 10,
      mainFields: [
        { field: 'supplier_name', label: '供应商名称', type: 'input' },
        { field: 'credit_code', label: '统一社会信用代码', type: 'input' },
        { field: 'contact_person', label: '联系人', type: 'input' },
        { field: 'phone', label: '联系电话', type: 'input' },
        { field: 'industry', label: '所属行业', type: 'select' },
        { field: 'level', label: '供应商等级', type: 'select' },
        { field: 'status', label: '供应商状态', type: 'switch' },
        { field: 'found_date', label: '成立日期', type: 'date' },
        { field: 'bank_name', label: '开户银行', type: 'input' },
        { field: 'bank_account', label: '银行账号', type: 'input' },
        { field: 'registered_capital', label: '注册资本', type: 'number' },
        { field: 'portal_password', label: '门户登录密码', type: 'password' }, // 候选项明确排除 password
      ],
      columns: [
        { field: 'supplier_name', title: '供应商名称', width: 186, order: 1, visible: true },
        { field: 'credit_code', title: '统一社会信用代码', width: 146, order: 2, visible: true },
        { field: 'contact_person', title: '联系人', width: 82, order: 3, visible: true },
        { field: 'phone', title: '联系电话', width: 112, order: 4, visible: true },
        { field: 'industry', title: '所属行业', width: 90, order: 5, visible: true },
        { field: 'level', title: '供应商等级', width: 82, order: 6, visible: true },
        { field: 'status', title: '状态', width: 70, order: 7, visible: true, format: 'status' },
        { field: 'bank_name', title: '开户银行', order: 8, visible: false },
      ],
      searchItems: [
        { field: 'supplier_name', label: '供应商名称', control: 'input', placeholder: '请输入供应商名称' },
        { field: 'industry', label: '所属行业', control: 'select', placeholder: '请选择', options: ['环保工程', '新能源', '装备制造', '信息技术', '物流服务'] },
        { field: 'level', label: '供应商等级', control: 'select', placeholder: '请选择', options: ['战略', '优选', '合格', '备选'] },
        { field: 'status', label: '供应商状态', control: 'select', placeholder: '请选择', options: ['启用', '停用'] },
        { field: 'found_date', label: '成立日期', control: 'daterange' },
      ],
    },
    join: {
      key: 'join',
      id: 302,
      name: '采购订单-供应商组合视图',
      type: 'join',
      typeLabel: '组合视图',
      pageSize: 10,
      mainFields: [
        { field: 'order_no', label: '订单编号', type: 'input' },
        { field: 'amount', label: '订单金额', type: 'number' },
        { field: 'order_date', label: '下单日期', type: 'date' },
      ],
      relationFields: [
        { field: 'supplier.supplier_name', label: '供应商 / 供应商名称' },
        { field: 'supplier.contact_person', label: '供应商 / 联系人' },
        { field: 'supplier.phone', label: '供应商 / 电话' },
        { field: 'supplier.credit_code', label: '供应商 / 信用代码' },
      ],
      columns: [
        { field: 'supplier.supplier_name', title: '供应商名称', width: 180, order: 1, visible: true },
        { field: 'order_no', title: '订单编号', width: 122, order: 2, visible: true },
        { field: 'amount', title: '订单金额', width: 106, order: 3, visible: true, align: 'right', format: 'money' },
        { field: 'order_date', title: '下单日期', width: 100, order: 4, visible: true },
        { field: 'supplier.contact_person', title: '供应商联系人', width: 98, order: 5, visible: true },
        { field: 'supplier.phone', title: '供应商电话', width: 114, order: 6, visible: true },
      ],
      searchItems: [
        { field: 'order_no', label: '订单编号', control: 'input', placeholder: '请输入订单编号' },
        { field: 'supplier.supplier_name', label: '供应商名称', control: 'input', placeholder: '请输入供应商名称' },
        { field: 'industry', label: '所属行业', control: 'select', placeholder: '请选择', options: ['环保工程', '新能源', '装备制造', '信息技术', '物流服务'] },
        { field: 'order_date', label: '下单日期', control: 'daterange' },
      ],
    },
    api: {
      key: 'api',
      id: 303,
      name: '外部供应商名录 API 视图',
      type: 'api',
      typeLabel: '自定义 API',
      pageSize: 10,
      mainFields: [],
      columns: [
        { field: 'supplierName', title: '供应商名称', width: 230, order: 1, visible: true },
        { field: 'supplierCode', title: '编码', width: 118, order: 2, visible: true },
        { field: 'contactName', title: '联系人', width: 100, order: 3, visible: true },
        { field: 'levelName', title: '等级', width: 122, order: 4, visible: true },
        { field: 'region', title: '地区', width: 88, order: 5, visible: true },
      ],
      searchItems: [
        { field: 'keyword', label: '关键词', control: 'input', placeholder: '名称 / 编码 / 联系人' },
        { field: 'region', label: '地区', control: 'select', placeholder: '请选择地区', options: ['华东', '华北', '华南', '西南'] },
      ],
    },
  };

  // 宿主表单「采购申请单」字段；带出目标白名单沿用 CARRY_TARGET_FIELD_TYPES（排除自身/流水号/业务组件）
  const HOST_CARRY_TARGETS = [
    { field: 'contact_person', label: '联系人', type: 'input', typeLabel: '文本' },
    { field: 'contact_phone', label: '联系电话', type: 'input', typeLabel: '文本' },
    { field: 'tax_code', label: '统一社会信用代码', type: 'hidden', typeLabel: '隐藏域' },
    { field: 'budget', label: '采购预算', type: 'number', typeLabel: '数字' },
    { field: 'reason', label: '采购事由', type: 'textarea', typeLabel: '多行文本' },
    { field: 'expect_date', label: '期望交货日期', type: 'date', typeLabel: '日期' },
  ];

  const RAW_SUPPLIER_TUPLES = [
    ['淮北申能环保科技有限公司', '91340600MA2MQ7K8X1', '刘建国', '13956102218', '环保工程', '战略', '启用', '2014-03-18', '中国工商银行淮北相城支行', 102],
    ['安徽皖能供应链有限公司', '91340000148952841W', '周明远', '13905513906', '物流服务', '战略', '启用', '2011-07-06', '中国银行合肥徽州支行', 102],
    ['合肥聚能新能源股份有限公司', '91340100MA2T8N4P6Q', '林晓芸', '13855167092', '新能源', '优选', '启用', '2018-06-22', '招商银行合肥分行营业部', 1],
    ['中科海钠（阜阳）科技有限公司', '91341200MA2W5Y9R3T', '赵启航', '13705580815', '新能源', '战略', '启用', '2020-11-12', '中国建设银行阜阳颍州支行', 102],
    ['蚌埠玻璃工业设计研究院物资公司', '91340300150012109H', '宋承泽', '13955234471', '装备制造', '优选', '启用', '2003-09-02', '交通银行蚌埠分行', 102],
    ['安徽合力供应链管理有限公司', '91340100711028563B', '何静姝', '13866120935', '装备制造', '战略', '启用', '2015-04-15', '中国工商银行合肥庐阳支行', 1],
    ['芜湖海螺节能环保科技有限公司', '91340200MA2N4D8L7K', '徐文博', '13955371264', '环保工程', '优选', '启用', '2017-02-28', '兴业银行芜湖分行', 102],
    ['滁州隆基乐叶光伏科技有限公司', '91341100MA2P7C5M2X', '马俊峰', '13855049126', '新能源', '优选', '启用', '2016-10-19', '中国农业银行滁州琅琊支行', 103],
    ['铜陵有色集团物资供销有限公司', '91340700151108274C', '许立国', '13956208347', '装备制造', '合格', '启用', '2008-05-11', '徽商银行铜陵五松支行', 102],
    ['马鞍山钢铁股份有限公司供应分公司', '91340500150508492D', '高思源', '13955562083', '装备制造', '战略', '启用', '2005-12-08', '中国工商银行马鞍山团结广场支行', 1],
    ['安庆石化仓储物流有限公司', '91340800MA2R9T6B4N', '罗海燕', '13955619832', '物流服务', '合格', '启用', '2019-08-23', '中国建设银行安庆龙山支行', 102],
    ['芜湖伯特利精密机械有限公司', '91340200733084512F', '邓卓然', '13855349062', '装备制造', '优选', '启用', '2012-03-30', '芜湖扬子农村商业银行', 102],
    ['淮南矿业集团物资供应有限公司', '91340400710933658E', '韩铁林', '13955487710', '装备制造', '合格', '启用', '2009-11-16', '淮南通商农商银行营业部', 1],
    ['六安江淮电机有限公司', '91341500737312096G', '唐雨桐', '13966209358', '装备制造', '合格', '启用', '2001-08-14', '中国农业银行六安分行', 103],
    ['合肥晶澳太阳能科技有限公司', '91340100MA2K6V2W9P', '夏明轩', '13856907714', '新能源', '战略', '启用', '2021-05-09', '中国银行合肥高新支行', 102],
    ['安徽信息化产业研究院有限公司', '91340000MA2U3F7Q1Z', '陈思远', '13855190426', '信息技术', '优选', '启用', '2018-12-03', '合肥科技农村商业银行高新支行', 102],
    ['讯飞智元信息科技有限公司', '91340100733068150L', '苏婉清', '13965018237', '信息技术', '战略', '启用', '2002-10-24', '招商银行合肥政务区支行', 103],
    ['安徽顺通冷链物流有限公司', '91340100684967231M', '曹建平', '13956973180', '物流服务', '备选', '启用', '2009-06-17', '中国光大银行合肥分行', 102],
    ['阜阳颖东生物质能发电有限公司', '91341200MA2Q8H4K6Y', '任志豪', '13955860312', '环保工程', '合格', '启用', '2019-03-25', '阜阳颍淮农村商业银行', 1],
    ['宿州云计算产业园运营有限公司', '91341300MA2S5L8N3B', '潘悦然', '13955742096', '信息技术', '备选', '停用', '2020-01-15', '中国邮政储蓄银行宿州分行', 102],
    ['亳州中药材供应链有限公司', '91341600151338172N', '穆长贵', '13956723941', '物流服务', '备选', '停用', '2007-04-09', '亳州药都农村商业银行', 103],
    ['池州华钛化工环保科技有限公司', '91341700MA2M9Q3V8D', '章文杰', '13965904827', '环保工程', '备选', '停用', '2016-09-12', '中国农业银行池州贵池支行', 102],
    ['黄山旅游集团物流服务有限公司', '91341000711780632P', '方锦绣', '13955918204', '物流服务', '合格', '启用', '2004-07-21', '黄山屯溪农村商业银行', 1],
  ];

  const SUPPLIER_ROWS = RAW_SUPPLIER_TUPLES.map((t, i) => ({
    id: 1001 + i,
    supplier_name: t[0],
    credit_code: t[1],
    contact_person: t[2],
    phone: t[3],
    industry: t[4],
    level: t[5],
    status: t[6],
    found_date: t[7],
    bank_name: t[8],
    bank_account: `3405${String(1024000000 + i * 7919)}`,
    registered_capital: 1200 + i * 350,
    created_by: t[9],
    created_at: `2026-12-${String(31 - (i % 28)).padStart(2, '0')} 09:${String(10 + i).slice(-2)}:00`,
  }));

  const JOIN_ROWS = SUPPLIER_ROWS.map((s, i) => {
    const d = new Date(Date.UTC(2027, 0, 2) - i * 86400000);
    return {
      id: 2001 + i,
      order_no: `PO-2027-${String(101 + i)}`,
      amount: ((i * 37) % 88 + 12) * 10000,
      order_date: d.toISOString().slice(0, 10),
      industry: s.industry,
      'supplier.supplier_name': s.supplier_name,
      'supplier.contact_person': s.contact_person,
      'supplier.phone': s.phone,
      'supplier.credit_code': s.credit_code,
      created_by: i % 3 === 1 ? 102 : i % 3 === 2 ? 1 : 103, // 102 出现约 1/3，其余归属 admin/其他成员；组合视图仅主表过滤
      created_at: `${d.toISOString().slice(0, 10)} 10:30:00`,
    };
  });
  // 保证张三（102）在组合视图主表也有约一半数据，方便演示跨页
  JOIN_ROWS.forEach((r, i) => {
    r.created_by = i % 2 === 0 ? 102 : i % 4 === 1 ? 1 : 103;
  });

  const API_NAMES = [
    '苏州绿的谐波传动科技股份有限公司', '宁波拓普集团股份有限公司', '深圳市汇川技术股份有限公司',
    '广州金发科技股份有限公司', '无锡先导智能装备股份有限公司', '杭州海康威视数字技术股份有限公司',
    '上海贝斯特精机股份有限公司', '南京埃斯顿自动化股份有限公司', '常州天合光能股份有限公司',
    '苏州汇川联合动力系统有限公司', '东莞领益智造股份有限公司', '厦门法拉电子股份有限公司',
    '宁波均胜电子股份有限公司', '烟台杰瑞石油装备技术有限公司', '青岛海尔智慧电器设备有限公司',
    '武汉高德红外股份有限公司', '长沙中联重科智能高空作业机械有限公司', '广东博智林机器人有限公司',
    '泉州九牧厨卫股份有限公司', '温州正泰电器股份有限公司', '天津中环半导体股份有限公司',
    '大连冰山冷热科技股份有限公司', '成都成飞集成科技股份有限公司',
  ];
  const API_CONTACTS = ['沈星河', '顾清言', '陆景行', '白露微', '程亦风', '苏念安', '方知夏', '叶承宇', '楚云舒', '韩叙白', '温以凡', '江晚晴', '秦朗', '许南乔', '孟繁星', '贺临川', '乔语汐', '段亦然', '柳扶苏', '傅云深', '阮青禾', '莫北宸', '夏栀'];
  const API_ROWS = API_NAMES.map((name, i) => ({
    id: 9001 + i,
    supplierName: name,
    supplierCode: `EXT-${String(68000 + i * 137)}`,
    contactName: API_CONTACTS[i],
    contactPhone: `13${String(800000000 + i * 918273).slice(0, 9)}`,
    creditCode: `91${String(110000000000000 + i * 135791357 + 32)}X`.slice(0, 18),
    levelName: ['A级（核心）', 'B级（优选）', 'C级（合格）'][i % 3],
    region: ['华东', '华北', '华南', '西南'][i % 4],
    created_by: i % 2 === 0 ? 102 : 1, // 自定义 API 视图按规则不做数据权限过滤
  }));

  const RAW_DATA = { supplier: SUPPLIER_ROWS, join: JOIN_ROWS, api: API_ROWS };

  /* ==================== 3. 业务计算辅助 ==================== */
  function getView(key) {
    return VIEWS[key || (LCVP.S && LCVP.S.view)] || VIEWS.supplier;
  }

  function visibleColumns(view) {
    return view.columns.filter((c) => c.visible !== false).sort((a, b) => a.order - b.order);
  }

  function sourceGroups(viewArg) {
    const view = viewArg || getView();
    if (view.type === 'api') return null;
    const groups = [
      {
        label: '主表单字段',
        options: view.mainFields
          .filter((f) => f.type !== 'password')
          .map((f) => ({ value: f.field, label: f.label })),
      },
    ];
    if (view.relationFields && view.relationFields.length) {
      groups.push({
        label: '关联供应商字段',
        options: view.relationFields.map((f) => ({ value: f.field, label: f.label })),
      });
    }
    return groups;
  }

  function defaultDisplayField(viewKey) {
    const view = getView(viewKey);
    const cols = visibleColumns(view);
    if (cols.length) return cols[0].field;
    const textField = view.mainFields.find((f) => (f.type === 'input' || f.type === 'textarea') && f.type !== 'password');
    return textField ? textField.field : '';
  }

  function defaultCarry(viewKey) {
    const v = viewKey || (LCVP.S && LCVP.S.view) || 'supplier';
    if (v === 'join') {
      return [
        { source: 'supplier.contact_person', target: 'contact_person' },
        { source: 'supplier.phone', target: 'contact_phone' },
      ];
    }
    if (v === 'api') {
      return [
        { source: 'contactName', target: 'contact_person' },
        { source: 'contactPhone', target: 'contact_phone' },
      ];
    }
    return [
      { source: 'contact_person', target: 'contact_person' },
      { source: 'phone', target: 'contact_phone' },
    ];
  }

  function sourceLabel(view, source) {
    if (source == null || source === '') return '未选择';
    const groups = sourceGroups(view);
    if (!groups) return String(source);
    for (const g of groups) {
      const hit = g.options.find((o) => o.value === source);
      if (hit) return hit.label;
    }
    return String(source);
  }

  function targetMeta(target) {
    return HOST_CARRY_TARGETS.find((t) => t.field === target) || { field: target, label: target || '未选择', typeLabel: '', type: 'input' };
  }

  function targetOptions() {
    return HOST_CARRY_TARGETS.map((t) => ({
      value: t.field,
      label: t.field === 'tax_code' ? '信用代码（隐藏域）' : t.label,
    }));
  }

  function carryPairSuggestions(viewKey) {
    const v = viewKey || (LCVP.S && LCVP.S.view) || 'supplier';
    if (v === 'join') {
      return [
        { source: 'supplier.credit_code', target: 'tax_code' },
        { source: 'supplier.supplier_name', target: 'reason' },
      ];
    }
    if (v === 'api') {
      return [
        { source: 'creditCode', target: 'tax_code' },
        { source: 'region', target: 'reason' },
      ];
    }
    return [
      { source: 'credit_code', target: 'tax_code' },
      { source: 'bank_name', target: 'reason' },
    ];
  }

  function isSourceValid(view, source) {
    if (!source) return false;
    if (view.type === 'api') return true; // 自定义 API 手填行字段名
    const groups = sourceGroups(view);
    return groups.some((g) => g.options.some((o) => o.value === source));
  }

  function isDisplayFieldValid() {
    const S = LCVP.S;
    return isSourceValid(getView(S.view), S.displayField);
  }

  function isCarryTargetValid(target) {
    return Boolean(target) && target !== 'supplier_pick' && HOST_CARRY_TARGETS.some((t) => t.field === target);
  }

  function isCarryRowInvalid(row) {
    const view = getView(LCVP.S.view);
    const badSource = Boolean(row.source) && !isSourceValid(view, row.source);
    const badTarget = Boolean(row.target) && !isCarryTargetValid(row.target);
    return badSource || badTarget;
  }

  function isConfigInvalid() {
    const S = LCVP.S;
    if (S.targetViewDeleted) return true;
    if (!isDisplayFieldValid()) return true;
    return S.carryOver.some((r) => isCarryRowInvalid(r));
  }

  // 主数据（应用「模拟改名/删除」覆盖后的目标视图最新记录集合）
  function masterRows(viewKey) {
    const key = viewKey || LCVP.S.view;
    const S = LCVP.S;
    return RAW_DATA[key]
      .filter((r) => !S.deletedKeys[`${key}:${r.id}`])
      .map((r) => {
        const patch = S.renamePatches[`${key}:${r.id}`];
        return patch ? Object.assign({}, r, patch) : r;
      });
  }

  // 过滤 searchItems：标签只显示字段名，内部按控件类型过滤
  function applySearchFilters(rows, view, searchObj) {
    const q = searchObj || {};
    return rows.filter((row) => {
      for (const item of view.searchItems) {
        if (item.control === 'daterange') {
          const range = q[item.field] || {};
          const val = String(row[item.field] == null ? '' : row[item.field]).slice(0, 10);
          if (range.start && val < range.start) return false;
          if (range.end && val > range.end) return false;
        } else if (item.control === 'select') {
          const v = String(q[item.field] || '').trim();
          if (v && String(row[item.field] == null ? '' : row[item.field]) !== v) return false;
        } else {
          const kw = String(q[item.field] || '').trim().toLowerCase();
          if (!kw) continue;
          if (view.type === 'api' && item.field === 'keyword') {
            const hay = `${row.supplierName} ${row.supplierCode} ${row.contactName}`.toLowerCase();
            if (!hay.includes(kw)) return false;
          } else {
            const cell = String(row[item.field] == null ? '' : row[item.field]).toLowerCase();
            if (!cell.includes(kw)) return false;
          }
        }
      }
      return true;
    });
  }

  // 权限过滤后的目标视图基础候选集（组合视图只过滤主表 created_by，被关联供应商不过滤；API 不过滤）
  function permissionRows(viewKey) {
    const S = LCVP.S;
    const view = getView(viewKey || S.view);
    const base = masterRows(view.key);
    if (S.viewpoint === 'restricted' && view.type !== 'api') {
      return base.filter((r) => Number(r.created_by) === 102);
    }
    return base;
  }

  function filteredCandidates() {
    const view = getView(LCVP.S.view);
    return applySearchFilters(permissionRows(view.key), view, LCVP.S.searchApplied);
  }

  function rowDisplayValue(row, field) {
    if (!row) return '';
    const v = row[field == null ? LCVP.S.displayField : field];
    return v == null ? '' : String(v);
  }

  function storedItemsArray(stored, multiple) {
    if (multiple) return Array.isArray(stored) ? stored : [];
    return stored && typeof stored === 'object' ? [stored] : [];
  }

  function currentStored() {
    const S = LCVP.S;
    const slot = S.pickerValues[S.view];
    return S.multiple ? slot.multi : slot.single;
  }

  function storedLabelText(stored, multiple) {
    const arr = storedItemsArray(stored, multiple);
    return arr.map((x) => String(x.label == null ? '' : x.label)).join('、');
  }

  /* ==================== 4. 状态与 URL ==================== */
  const VARIANTS = ['A', 'B', 'C'];
  const SCENES = ['design', 'runtime', 'readonly'];
  const VARIANT_LABELS = {
    A: 'A · 原生扩展堆叠 + 标准 PickerShell 弹窗',
    B: 'B · 配置卡聚合 + 紧凑工具条弹窗',
    C: 'C · 摘要卡配置器 + 左筛选工作台弹窗',
  };

  function makeSeedPickerValues() {
    const seed = {};
    ['supplier', 'join', 'api'].forEach((key) => {
      const rows = RAW_DATA[key];
      const df = defaultDisplayField(key);
      seed[key] = {
        single: { id: rows[0].id, label: String(rows[0][df] == null ? '' : rows[0][df]) },
        multi: [rows[1], rows[2], rows[4]].map((r) => ({ id: r.id, label: String(r[df] == null ? '' : r[df]) })),
      };
    });
    return seed;
  }

  function readStateFromUrl() {
    const q = new URLSearchParams(window.location.search);
    const rawVariant = String(q.get('variant') || 'A').toUpperCase();
    const variant = VARIANTS.includes(rawVariant) ? rawVariant : 'A';
    const scene = SCENES.includes(q.get('scene')) ? q.get('scene') : 'design';
    const theme = q.get('theme') === 'light' ? 'light' : 'dark';
    const view = ['supplier', 'join', 'api'].includes(q.get('view')) ? q.get('view') : 'supplier';
    const multiple = q.get('multi') === '1';
    const viewpoint = q.get('viewpoint') === 'restricted' ? 'restricted' : 'normal';

    const rawDialog = q.get('dialog');
    const dialogParam = rawDialog === null ? scene === 'runtime' : rawDialog === '1';
    const rawConfigDialog = q.get('configDialog');
    const configDialogParam = rawConfigDialog === null ? scene === 'design' && variant === 'C' : rawConfigDialog === '1';
    const rawStatePanel = q.get('statePanel');
    const statePanel = rawStatePanel === null ? scene !== 'design' : rawStatePanel === '1';

    return {
      variant,
      scene,
      theme,
      view,
      multiple,
      viewpoint,
      dialogOpen: scene === 'runtime' && dialogParam,
      configDialogOpen: scene === 'design' && variant === 'C' && configDialogParam,
      statePanel,
      targetViewDeleted: q.get('viewDeleted') === '1',
      displayField: defaultDisplayField(view),
      carryOver: defaultCarry(view),
      pickerValues: makeSeedPickerValues(),
      hostFields: {
        apply_no: '',
        applicant: '张三',
        expect_date: '2027-01-20',
        contact_person: '周明远',
        contact_phone: '13905513906',
        tax_code: '91340000148952841W',
        budget: '850000',
        reason: '环保车间烟气脱硫设备滤芯更换及备件采购',
      },
      flashFields: new Set(),
      // 弹窗草稿态（点确定才写回 S.pickerValues 与带出目标）
      dialogSelected: [],
      page: 1,
      searchDraft: {},
      searchApplied: {},
      moreOpen: false,
      cSelExpanded: false,
      // C 配置弹窗草稿态
      cDraft: null,
      // 设计器 UI 态
      propTab: 'props',
      basicOpen: false,
      paletteKeyword: '',
      linkageOpen: false,
      required: false,
      disabled: false,
      lcHidden: false,
      fieldTitle: '供应商选择',
      fieldName: 'supplier_pick',
      placeholder: '请选择供应商选择',
      dirty: false,
      maximized: false,
      // 主数据模拟（用于快照对比）
      renamePatches: {},
      deletedKeys: {},
    };
  }

  function writeUrl() {
    const S = LCVP.S;
    if (!S) return;
    try {
      const u = new URL(window.location.href);
      const p = new URLSearchParams();
      p.set('variant', S.variant);
      p.set('scene', S.scene);
      p.set('theme', S.theme);
      p.set('view', S.view);
      p.set('multi', S.multiple ? '1' : '0');
      p.set('dialog', S.dialogOpen ? '1' : '0');
      p.set('configDialog', S.configDialogOpen ? '1' : '0');
      p.set('viewpoint', S.viewpoint);
      p.set('statePanel', S.statePanel ? '1' : '0');
      if (S.targetViewDeleted) p.set('viewDeleted', '1');
      u.search = p.toString();
      window.history.replaceState(null, '', u.toString());
    } catch (_err) {
      // file:// 下部分浏览器限制 history.replaceState，原型仍可正常使用
    }
  }

  /* ==================== 5. 提示反馈（Toast / 顶部错误通知） ==================== */
  let toastTimer = null;
  function toast(msg, type) {
    const el = document.getElementById('proto-toast');
    if (!el) return;
    el.textContent = msg;
    el.className = `proto-toast${type === 'error' ? ' is-error' : ''}`;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.hidden = true;
    }, 2800);
  }

  function notifyError(message, title) {
    let box = document.getElementById('proto-notify-box');
    if (!box) {
      box = document.createElement('div');
      box.id = 'proto-notify-box';
      box.style.cssText = 'position:fixed;top:54px;right:18px;z-index:3550;display:flex;flex-direction:column;gap:8px;pointer-events:none;max-width:min(400px,calc(100vw - 36px));';
      document.body.appendChild(box);
    }
    const card = document.createElement('div');
    card.setAttribute('role', 'alert');
    card.style.cssText =
      'pointer-events:auto;display:flex;gap:10px;align-items:flex-start;padding:12px 14px;border-radius:8px;background:var(--lc-surface);border:1px solid var(--lc-danger-border);border-left:3px solid var(--lc-danger);box-shadow:var(--lc-shadow-pop);color:var(--lc-text);';
    card.innerHTML = `<span style="color:var(--lc-danger);display:inline-flex;margin-top:1px">${icon('warning', 17)}</span><div style="min-width:0"><div style="font-weight:700;font-size:13px;margin-bottom:3px">${esc(title || '错误')}</div><div style="font-size:12px;color:var(--lc-text-2);line-height:1.5">${esc(message)}</div></div>`;
    box.appendChild(card);
    setTimeout(() => {
      if (card.parentNode) card.parentNode.removeChild(card);
    }, 3200);
  }

  /* ==================== 6. 壳层、顶部原型条、Dock、状态面板 ==================== */
  function toolbarHtml() {
    const S = LCVP.S;
    const sceneBtn = (id, label) =>
      `<button type="button" class="proto-btn ${S.scene === id ? 'is-on' : ''}" data-proto="scene" data-value="${id}">${label}</button>`;

    const viewSelect = `<select class="proto-select" data-proto-change="view" aria-label="模拟目标视图切换" title="模拟目标视图切换">
      <option value="supplier"${S.view === 'supplier' ? ' selected' : ''}>供应商档案（单表单）</option>
      <option value="join"${S.view === 'join' ? ' selected' : ''}>采购订单-供应商组合</option>
      <option value="api"${S.view === 'api' ? ' selected' : ''}>外部供应商 API</option>
    </select>`;

    const viewpointSelect = `<select class="proto-select" data-proto-change="viewpoint" aria-label="模拟查看视角" title="仅影响弹窗候选数据过滤，业务弹窗内不展示权限提示">
      <option value="normal"${S.viewpoint === 'normal' ? ' selected' : ''}>普通用户（全部可见）</option>
      <option value="restricted"${S.viewpoint === 'restricted' ? ' selected' : ''}>受限用户·张三（仅本人新建）</option>
    </select>`;

    let sceneExtra = '';
    if (S.scene === 'runtime') {
      sceneExtra = `
        <span class="proto-muted">单/多选</span>
        <div class="proto-group" role="group" aria-label="单选多选覆盖">
          <button type="button" class="proto-btn ${S.multiple ? '' : 'is-on'}" data-proto="multi" data-value="0">单选</button>
          <button type="button" class="proto-btn ${S.multiple ? 'is-on' : ''}" data-proto="multi" data-value="1">多选</button>
        </div>
        <button type="button" class="proto-btn proto-btn-standalone" data-proto="toggle-dialog">${S.dialogOpen ? '关闭选择弹窗' : '打开选择弹窗'}</button>`;
    } else if (S.scene === 'readonly') {
      const hasSim = Object.keys(S.renamePatches).length > 0 || Object.keys(S.deletedKeys).length > 0;
      sceneExtra = `
        <button type="button" class="proto-btn proto-btn-standalone" data-act="sim-rename-records" title="仅改目标主数据名称，验证历史快照 label 不回写">模拟目标改名</button>
        <button type="button" class="proto-btn proto-btn-standalone" data-act="sim-delete-records" title="模拟目标记录被删除，验证历史快照仍可展示">模拟目标删除</button>
        ${hasSim ? `<button type="button" class="proto-btn proto-btn-standalone" data-act="sim-reset-records">还原目标记录</button>` : ''}`;
    }

    return `<header class="proto-toolbar" aria-label="原型控制工具条">
      <span class="proto-tag"><i class="proto-dot-cyan"></i><i class="proto-dot-amber"></i>PROTOTYPE · 视图选择器</span>
      <span class="proto-sep"></span>
      <div class="proto-group" role="group" aria-label="场景切换">
        ${sceneBtn('design', '设计时配置')}${sceneBtn('runtime', '运行时选择')}${sceneBtn('readonly', '只读与快照')}
      </div>
      <span class="proto-sep"></span>
      ${viewSelect}
      ${sceneExtra}
      <span class="proto-sep"></span>
      ${viewpointSelect}
      ${isConfigInvalid() ? `<button type="button" class="proto-btn proto-btn-standalone proto-btn-warn" data-act="reset-default-config" title="恢复当前视图默认显示字段与带出示例">配置失效 · 一键恢复</button>` : ''}
      <button type="button" class="proto-btn proto-btn-standalone" data-proto="toggle-state-panel">${S.statePanel ? '收起值状态' : '查看值状态'}</button>
      <span class="proto-sep"></span>
      <div class="proto-group" role="group" aria-label="深浅主题切换">
        <button type="button" class="proto-btn ${S.theme === 'dark' ? 'is-on' : ''}" data-proto="theme" data-value="dark">玄岩（深色）</button>
        <button type="button" class="proto-btn ${S.theme === 'light' ? 'is-on' : ''}" data-proto="theme" data-value="light">暖石纸白</button>
      </div>
    </header>`;
  }

  function dockHtml() {
    return `<nav class="proto-dock" aria-label="方案循环切换">
      <button type="button" class="proto-dock-arrow" data-proto="prev" aria-label="上一方案" title="上一方案（←）">${icon('chevronLeft', 16)}</button>
      <div class="proto-dock-label">${esc(VARIANT_LABELS[LCVP.S.variant])}</div>
      <button type="button" class="proto-dock-arrow" data-proto="next" aria-label="下一方案" title="下一方案（→）">${icon('chevronRight', 16)}</button>
      <span class="proto-dock-kbd">← →</span>
    </nav>`;
  }

  function windowActionsHtml() {
    const S = LCVP.S;
    return `<div class="app-window-actions">
      <button type="button" class="app-window-action" data-act="window-refresh" aria-label="刷新" title="刷新">${icon('refresh', 14)}</button>
      <button type="button" class="app-window-action" data-act="window-minimize" aria-label="最小化" title="最小化">${icon('minimize', 14)}</button>
      <button type="button" class="app-window-action" data-act="window-toggle-max" aria-label="${S.maximized ? '还原' : '最大化'}" title="${S.maximized ? '还原' : '最大化'}">${icon(S.maximized ? 'restore' : 'maximize', 13)}</button>
      <button type="button" class="app-window-action is-close" data-act="window-close" aria-label="关闭" title="关闭">${icon('close', 14)}</button>
    </div>`;
  }

  function windowShellHtml(opts) {
    const S = LCVP.S;
    const headLeft = opts.tabsHtml
      ? `<div style="display:flex;align-items:center;gap:4px;height:100%">${opts.tabsHtml}</div>`
      : `<span class="app-window-icon" aria-hidden="true">${icon(opts.iconName || 'briefcase', 14)}</span><span class="app-window-title">${esc(opts.title)}</span>${opts.subtitle ? `<span class="app-window-sub">${esc(opts.subtitle)}</span>` : ''}`;
    return `<section class="app-window ${opts.extraClass || ''} ${S.maximized || opts.forceMax ? 'is-maximized' : ''}" aria-label="${esc(opts.title)}窗口">
      <header class="app-window-titlebar">
        ${headLeft}
        ${windowActionsHtml()}
      </header>
      <div class="app-window-body ${opts.bodyClass || ''}">${opts.bodyHtml || ''}</div>
    </section>`;
  }

  function taskbarHtml() {
    const S = LCVP.S;
    const label = S.scene === 'design' ? '表单设计 · 采购申请单' : S.scene === 'runtime' ? '采购申请单 · 录入' : '采购申请单 · 只读详情';
    return `<footer class="desktop-taskbar">
      <span class="taskbar-brand" title="LingCraft-OA">LC</span>
      <div class="taskbar-search">${icon('search', 14)}<span>搜索应用或菜单</span></div>
      <div class="taskbar-tasks">
        <span class="task-item is-active">${icon(S.scene === 'design' ? 'layers' : 'fileText', 14)}<span>${esc(label)}</span></span>
        <span class="task-item">${icon('briefcase', 14)}<span>我的待办</span></span>
      </div>
      <span class="taskbar-spacer"></span>
      <span class="taskbar-meta">${icon('user', 13)}<span>张三</span></span>
      <span class="taskbar-meta mono">10:26</span>
    </footer>`;
  }

  function statePanelHtml() {
    const S = LCVP.S;
    if (!S.statePanel) return '';
    const view = getView(S.view);
    const configObj = {
      targetViewId: view.id,
      multiple: S.multiple,
      displayField: S.displayField,
      carryOver: S.carryOver.map((r) => ({ source: r.source, target: r.target })),
    };
    const stored = currentStored();
    const carryValues = { contact_person: S.hostFields.contact_person, contact_phone: S.hostFields.contact_phone, tax_code: S.hostFields.tax_code };
    S.carryOver.forEach((r) => {
      if (r.target && !Object.prototype.hasOwnProperty.call(carryValues, r.target)) {
        carryValues[r.target] = S.hostFields[r.target] == null ? '' : S.hostFields[r.target];
      }
    });

    let compareHtml = '';
    if (S.scene === 'readonly') {
      const entries = [];
      const singleArr = storedItemsArray(S.pickerValues[S.view].single, false);
      const multiArr = storedItemsArray(S.pickerValues[S.view].multi, true);
      if (singleArr[0]) entries.push({ title: '单选字段', item: singleArr[0] });
      multiArr.forEach((it, idx) => entries.push({ title: `多选 #${idx + 1}`, item: it }));
      const latestPool = masterRows(S.view); // 已应用改名、剔除已删除记录的最新视图数据
      compareHtml = `<div class="state-block">
        <div class="state-block-title"><span>快照对比（label 不回写）</span><span>displayField: ${esc(S.displayField)}</span></div>
        ${entries
          .map(({ title, item }) => {
            const latestRow = latestPool.find((r) => Number(r.id) === Number(item.id));
            const latestVal = latestRow ? rowDisplayValue(latestRow, S.displayField) : null;
            const same = latestVal !== null && latestVal === String(item.label);
            return `<div class="state-compare-row${same ? '' : ' is-diff'}">
              <div style="font-weight:600;margin-bottom:2px;color:var(--lc-text-2)">${esc(title)} · id=${esc(item.id)}</div>
              <div class="state-compare-line"><span class="state-compare-key">界面快照：</span><span class="state-compare-val">${esc(item.label)}</span></div>
              <div class="state-compare-line"><span class="state-compare-key">最新值：</span><span class="state-compare-val${latestVal === null ? ' is-danger' : ''}" style="margin-left:0">${latestVal === null ? '目标记录已删除（视图无此记录，仅对比不回写）' : `${esc(latestVal)}${same ? '（一致）' : '（已变更，不回写快照）'}`}</span></div>
            </div>`;
          })
          .join('')}
      </div>`;
    }

    const hasSim = Object.keys(S.renamePatches).length > 0 || Object.keys(S.deletedKeys).length > 0;
    const restrictedNote =
      S.viewpoint === 'restricted'
        ? view.type === 'api'
          ? '当前视角：受限张三；自定义 API 视图按规则不做数据权限过滤。'
          : `当前视角：受限张三（created_by=102）；候选 ${permissionRows(S.view).length} 条（组合视图仅过滤主表）。`
        : '当前视角：普通用户（不按数据权限过滤候选）。';

    return `<aside class="state-panel" aria-label="字段值状态面板">
      <div class="state-panel-head">
        <span class="state-panel-title"><i></i>值状态与字段契约（原型面板）</span>
        <button type="button" class="state-panel-close" data-act="close-state-panel">收起</button>
      </div>
      <div class="state-panel-body">
        <div class="state-block">
          <div class="state-block-title"><span>专属配置（4 项）</span><span>${esc(view.name)}</span></div>
          <pre class="state-json">${highlightJson(configObj)}</pre>
        </div>
        <div class="state-block">
          <div class="state-block-title"><span>存储字段值 ${esc(S.fieldName)}</span><span>${S.multiple ? 'JSON 数组' : 'JSON 对象'}</span></div>
          <pre class="state-json">${stored == null || (Array.isArray(stored) && stored.length === 0) ? (S.multiple ? '[]  // 空数组（未选择）' : 'null  // 未选择') : highlightJson(stored)}</pre>
        </div>
        <div class="state-block">
          <div class="state-block-title"><span>带出目标字段当前值</span></div>
          <pre class="state-json">${highlightJson(carryValues)}</pre>
        </div>
        ${compareHtml}
        <div style="font-size:11px;color:var(--lc-text-3);line-height:1.5">${esc(restrictedNote)}</div>
        <div class="state-sim-bar">
          <button type="button" class="state-sim-btn" data-act="sim-invalidate-display">模拟显示字段失效</button>
          <button type="button" class="state-sim-btn" data-act="append-credit-carry">追加信用代码带出</button>
          <button type="button" class="state-sim-btn" data-act="sim-toggle-view-deleted">${S.targetViewDeleted ? '恢复目标视图可用' : '模拟目标视图已删除'}</button>
          <button type="button" class="state-sim-btn" data-act="reset-default-config">一键恢复默认配置</button>
          ${S.scene === 'readonly' ? `<button type="button" class="state-sim-btn" data-act="sim-rename-records">模拟改名</button><button type="button" class="state-sim-btn" data-act="sim-delete-records">模拟删除</button>${hasSim ? '<button type="button" class="state-sim-btn" data-act="sim-reset-records">还原记录</button>' : ''}` : ''}
        </div>
      </div>
    </aside>`;
  }

  /* ==================== 7. 渲染调度（局部刷新 + 焦点/滚动保持） ==================== */
  const SCROLL_SELECTORS = [
    '.props-scroll',
    '.canvas-wrap',
    '.palette-scroll',
    '.biz-page',
    '.vp-modal-body',
    '.vp-c-filter-list',
    '.vp-c-table-wrap',
    '.vp-table-scroll',
    '.c-col-left',
    '.c-col-right',
    '.state-panel-body',
  ];

  function captureUiState(rootEl) {
    const scrolls = [];
    SCROLL_SELECTORS.forEach((sel) => {
      rootEl.querySelectorAll(sel).forEach((el, idx) => scrolls.push({ sel, idx, top: el.scrollTop, left: el.scrollLeft }));
    });
    const active = document.activeElement;
    let focusKey = null;
    let selStart = null;
    let selEnd = null;
    if (active && rootEl.contains(active) && active.getAttribute('data-focus-key')) {
      focusKey = active.getAttribute('data-focus-key');
      try {
        selStart = active.selectionStart;
        selEnd = active.selectionEnd;
      } catch (_e) {
        // select/button 不支持 selectionStart
      }
    }
    return { scrolls, focusKey, selStart, selEnd };
  }

  function restoreUiState(rootEl, st) {
    if (!rootEl || !st) return;
    st.scrolls.forEach((item) => {
      const list = rootEl.querySelectorAll(item.sel);
      if (list[item.idx]) {
        list[item.idx].scrollTop = item.top;
        list[item.idx].scrollLeft = item.left;
      }
    });
    if (st.focusKey) {
      const candidates = rootEl.querySelectorAll('[data-focus-key]');
      let target = null;
      for (let i = 0; i < candidates.length; i++) {
        if (candidates[i].getAttribute('data-focus-key') === st.focusKey) {
          target = candidates[i];
          break;
        }
      }
      if (target) {
        try {
          target.focus({ preventScroll: true });
          if (st.selStart != null && typeof target.setSelectionRange === 'function') {
            target.setSelectionRange(st.selStart, st.selEnd);
          }
        } catch (_e) {
          // 忽略个别元素不可聚焦的情况
        }
      }
    }
  }

  function renderToolbar() {
    const root = document.getElementById('toolbar-root');
    const st = captureUiState(root);
    root.innerHTML = toolbarHtml();
    restoreUiState(root, st);
  }

  function renderScene() {
    const root = document.getElementById('scene-root');
    const st = captureUiState(root);
    const S = LCVP.S;
    let winHtml;
    if (S.scene === 'design') winHtml = LCVP.design.renderScene();
    else if (S.scene === 'runtime') winHtml = LCVP.runtime.renderRuntimeScene();
    else winHtml = LCVP.runtime.renderReadonlyScene();
    root.innerHTML = `<div class="desktop-shell">${winHtml}${taskbarHtml()}</div>`;
    restoreUiState(root, st);
  }

  function renderOverlay() {
    const root = document.getElementById('overlay-root');
    const st = captureUiState(root);
    const S = LCVP.S;
    let html = '';
    if (S.scene === 'runtime' && S.dialogOpen && !S.targetViewDeleted) {
      html = LCVP.runtime.renderPickerDialog();
    } else if (S.scene === 'design' && S.variant === 'C' && S.configDialogOpen) {
      html = LCVP.configC.renderDialog();
    }
    root.innerHTML = html;
    restoreUiState(root, st);
  }

  function renderStatePanel() {
    const root = document.getElementById('state-panel-root');
    const st = captureUiState(root);
    root.innerHTML = statePanelHtml();
    restoreUiState(root, st);
  }

  function renderDock() {
    document.getElementById('dock-root').innerHTML = dockHtml();
  }

  function renderAll() {
    const S = LCVP.S;
    document.documentElement.classList.toggle('dark', S.theme === 'dark');
    renderToolbar();
    renderScene();
    renderOverlay();
    renderStatePanel();
    renderDock();
  }

  /* ==================== 8. 目标视图切换 / 方案切换 / 主数据模拟 ==================== */
  function applyViewChange(newView) {
    const S = LCVP.S;
    if (!VIEWS[newView]) return;
    S.view = newView;
    S.targetViewDeleted = false;
    S.displayField = defaultDisplayField(newView);
    S.carryOver = defaultCarry(newView);
    S.dirty = true;
    S.searchDraft = {};
    S.searchApplied = {};
    S.page = 1;
    S.moreOpen = false;
    if (S.cDraft) {
      S.cDraft.view = newView;
      S.cDraft.displayField = S.displayField;
      S.cDraft.carryOver = S.carryOver.map((r) => Object.assign({}, r));
    }
    if (S.dialogOpen) {
      if (LCVP.runtime && LCVP.runtime.initDialogSelection) LCVP.runtime.initDialogSelection();
    }
  }

  function cycleVariant(step) {
    const S = LCVP.S;
    const idx = VARIANTS.indexOf(S.variant);
    S.variant = VARIANTS[(idx + step + VARIANTS.length) % VARIANTS.length];
    S.configDialogOpen = S.scene === 'design' && S.variant === 'C';
    if (S.configDialogOpen) {
      S.cDraft = {
        view: S.view,
        multiple: S.multiple,
        displayField: S.displayField,
        carryOver: S.carryOver.map((r) => Object.assign({}, r)),
      };
    }
    writeUrl();
    renderAll();
  }

  function applySimulation(kind) {
    const S = LCVP.S;
    if (kind === 'reset') {
      S.renamePatches = {};
      S.deletedKeys = {};
      writeUrl();
      renderAll();
      toast('已还原目标视图中的模拟改名与删除记录');
      return;
    }
    // 针对当前单选 + 多选已存值对应的目标记录执行主数据变更，不动表单已存 label
    const singleArr = storedItemsArray(S.pickerValues[S.view].single, false);
    const multiArr = storedItemsArray(S.pickerValues[S.view].multi, true);
    const targetItems = singleArr.concat(multiArr.slice(0, 2));
    const pool = RAW_DATA[S.view];
    let affected = 0;
    targetItems.forEach((item, idx) => {
      const row = pool.find((r) => Number(r.id) === Number(item.id));
      if (!row) return;
      const key = `${S.view}:${row.id}`;
      if (kind === 'delete') {
        S.deletedKeys[key] = true;
        affected++;
      } else if (kind === 'rename') {
        const field = S.displayField || defaultDisplayField(S.view);
        const baseVal = S.renamePatches[key] && S.renamePatches[key][field] ? S.renamePatches[key][field] : row[field];
        S.renamePatches[key] = Object.assign({}, S.renamePatches[key] || {}, {
          [field]: `${String(baseVal).replace(/（新）/g, '')}（新）`,
        });
        affected++;
      }
      void idx;
    });
    S.statePanel = true; // 自动打开状态面板便于查看「快照 vs 最新值」对比
    writeUrl();
    renderAll();
    toast(kind === 'delete' ? `已模拟删除 ${affected} 条目标记录：表单快照 label 保持不变，对比见左下状态面板` : `已模拟修改 ${affected} 条目标记录名称：界面快照不变，对比见左下状态面板`);
  }

  /* ==================== 9. 事件路由 ==================== */
  function handleProto(proto, el) {
    const S = LCVP.S;
    const val = el.getAttribute('data-value');
    if (proto === 'scene') {
      if (!SCENES.includes(val)) return;
      S.scene = val;
      S.dialogOpen = val === 'runtime';
      S.configDialogOpen = val === 'design' && S.variant === 'C';
      if (S.configDialogOpen) {
        S.cDraft = {
          view: S.view,
          multiple: S.multiple,
          displayField: S.displayField,
          carryOver: S.carryOver.map((r) => Object.assign({}, r)),
        };
      }
      S.statePanel = val !== 'design';
      S.page = 1;
      S.searchDraft = {};
      S.searchApplied = {};
      if (val === 'runtime' && LCVP.runtime && LCVP.runtime.initDialogSelection) LCVP.runtime.initDialogSelection();
      writeUrl();
      renderAll();
      return;
    }
    if (proto === 'theme') {
      S.theme = val === 'light' ? 'light' : 'dark';
      writeUrl();
      renderAll();
      return;
    }
    if (proto === 'multi') {
      S.multiple = val === '1';
      if (S.dialogOpen && LCVP.runtime && LCVP.runtime.reconcileMultiple) LCVP.runtime.reconcileMultiple();
      if (S.cDraft) S.cDraft.multiple = S.multiple;
      writeUrl();
      renderAll();
      return;
    }
    if (proto === 'toggle-dialog') {
      if (S.dialogOpen) {
        LCVP.runtime.closeDialog(false);
      } else {
        LCVP.runtime.openDialog();
      }
      return;
    }
    if (proto === 'toggle-state-panel') {
      S.statePanel = !S.statePanel;
      writeUrl();
      renderToolbar();
      renderStatePanel();
      return;
    }
    if (proto === 'prev') return cycleVariant(-1);
    if (proto === 'next') return cycleVariant(1);
  }

  function handleProtoChange(key, el) {
    const S = LCVP.S;
    if (key === 'view') {
      applyViewChange(el.value);
      writeUrl();
      renderAll();
      toast(`已切换目标视图为「${getView(S.view).name}」（显示字段与带出示例已同步适配）`);
      return;
    }
    if (key === 'viewpoint') {
      S.viewpoint = el.value === 'restricted' ? 'restricted' : 'normal';
      S.page = 1; // 视角变化后页码回到第 1 页，已选草稿保留在已选区
      writeUrl();
      renderAll();
    }
  }

  function handleCommonAction(act) {
    const S = LCVP.S;
    switch (act) {
      case 'window-refresh':
        toast('原型窗口数据已保持最新（内存模拟数据未变）');
        return true;
      case 'window-minimize':
        toast('原型预览窗口保持打开，请使用顶部工具条切换场景');
        return true;
      case 'window-close':
        toast('原型预览窗口保持打开，请使用顶部工具条切换场景');
        return true;
      case 'window-toggle-max':
        S.maximized = !S.maximized;
        renderScene();
        return true;
      case 'close-state-panel':
        S.statePanel = false;
        writeUrl();
        renderToolbar();
        renderStatePanel();
        return true;
      case 'sim-rename-records':
        applySimulation('rename');
        return true;
      case 'sim-delete-records':
        applySimulation('delete');
        return true;
      case 'sim-reset-records':
        applySimulation('reset');
        return true;
      case 'sim-invalidate-display':
        S.displayField = S.view === 'api' ? 'legacyRemovedField' : 'removed_supplier_name';
        S.dirty = true;
        writeUrl();
        renderAll();
        toast('已将显示字段改为不存在的字段，可查看「已失效，请重新选择」与一键恢复', 'error');
        return true;
      case 'sim-toggle-view-deleted':
        S.targetViewDeleted = !S.targetViewDeleted;
        if (S.targetViewDeleted && S.dialogOpen) S.dialogOpen = false;
        writeUrl();
        renderAll();
        toast(S.targetViewDeleted ? '已模拟目标视图被删除（验证设计器标记失效与运行时拦截）' : '已恢复目标视图可用');
        return true;
      case 'append-credit-carry': {
        const pairMap = {
          supplier: { source: 'credit_code', target: 'tax_code' },
          join: { source: 'supplier.credit_code', target: 'tax_code' },
          api: { source: 'creditCode', target: 'tax_code' },
        };
        const pair = pairMap[S.view];
        S.carryOver = S.carryOver.filter((r) => r.target !== 'tax_code');
        S.carryOver.push(pair);
        if (S.cDraft) S.cDraft.carryOver = S.carryOver.map((r) => Object.assign({}, r));
        S.dirty = true;
        writeUrl();
        renderAll();
        toast('已追加带出映射：信用代码 → tax_code（隐藏域），下次确定时一并写入并闪动');
        return true;
      }
      case 'reset-default-config':
        S.targetViewDeleted = false;
        S.displayField = defaultDisplayField(S.view);
        S.carryOver = defaultCarry(S.view);
        if (S.cDraft) {
          S.cDraft.displayField = S.displayField;
          S.cDraft.carryOver = S.carryOver.map((r) => Object.assign({}, r));
        }
        S.dirty = true;
        writeUrl();
        renderAll();
        toast('已恢复当前目标视图的默认显示字段与带出示例');
        return true;
      default:
        return false;
    }
  }

  function dispatchAction(act, el, source) {
    if (!act) return;
    if (source === 'click' && handleCommonAction(act)) return;
    if (LCVP.design && LCVP.design.handleAction(act, el, source)) return;
    if (LCVP.configC && LCVP.configC.handleAction(act, el, source)) return;
    if (LCVP.runtime && LCVP.runtime.handleAction(act, el, source)) return;
    console.warn('[LCVP prototype] unhandled action:', act, source);
  }

  function bindEvents() {
    document.addEventListener('click', (e) => {
      const protoEl = e.target.closest('[data-proto]');
      if (protoEl) {
        handleProto(protoEl.getAttribute('data-proto'), protoEl);
        return;
      }
      const actEl = e.target.closest('[data-act]');
      if (!actEl || actEl.disabled) return;
      const act = actEl.getAttribute('data-act');
      if (act) dispatchAction(act, actEl, 'click');
    });

    document.addEventListener('input', (e) => {
      const el = e.target;
      if (!el || el.tagName === 'SELECT' || el.tagName === 'BUTTON' || e.isComposing) return;
      const act = el.getAttribute('data-input-act');
      if (act) dispatchAction(act, el, 'input');
    });

    document.addEventListener('compositionend', (e) => {
      const el = e.target;
      if (!el || !el.getAttribute) return;
      const act = el.getAttribute('data-input-act');
      if (act) dispatchAction(act, el, 'input');
    });

    document.addEventListener('change', (e) => {
      const el = e.target;
      if (!el || !el.getAttribute) return;
      const protoKey = el.getAttribute('data-proto-change');
      if (protoKey) {
        handleProtoChange(protoKey, el);
        return;
      }
      const act = el.getAttribute('data-change-act');
      if (act) dispatchAction(act, el, 'change');
    });

    document.addEventListener('keydown', (e) => {
      if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target;
      const inEditable =
        t && t.closest && t.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]');
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (inEditable) return;
        e.preventDefault();
        cycleVariant(e.key === 'ArrowRight' ? 1 : -1);
        return;
      }
      if (e.key === 'Escape') {
        const S = LCVP.S;
        if (S.scene === 'runtime' && S.dialogOpen) {
          e.preventDefault();
          LCVP.runtime.closeDialog(true);
        } else if (S.scene === 'design' && S.configDialogOpen) {
          e.preventDefault();
          LCVP.configC.closeDialog(true);
        }
      }
    });
  }

  /* ==================== 10. 导出与启动 ==================== */
  Object.assign(LCVP, {
    icon,
    esc,
    switchHtml,
    checkboxHtml,
    radioHtml,
    tagHtml,
    selectHtml,
    highlightJson,
    VIEWS,
    HOST_CARRY_TARGETS,
    getView,
    visibleColumns,
    sourceGroups,
    defaultDisplayField,
    defaultCarry,
    sourceLabel,
    targetMeta,
    targetOptions,
    carryPairSuggestions,
    isSourceValid,
    isDisplayFieldValid,
    isCarryTargetValid,
    isCarryRowInvalid,
    isConfigInvalid,
    masterRows,
    applySearchFilters,
    permissionRows,
    filteredCandidates,
    rowDisplayValue,
    storedItemsArray,
    currentStored,
    storedLabelText,
    writeUrl,
    toast,
    notifyError,
    windowShellHtml,
    renderAll,
    renderToolbar,
    renderScene,
    renderOverlay,
    renderStatePanel,
    applyViewChange,
  });

  function boot() {
    LCVP.S = readStateFromUrl();
    bindEvents();
    if (LCVP.S.dialogOpen && LCVP.runtime && LCVP.runtime.initDialogSelection) {
      LCVP.runtime.initDialogSelection();
    }
    if (LCVP.S.configDialogOpen) {
      LCVP.S.cDraft = {
        view: LCVP.S.view,
        multiple: LCVP.S.multiple,
        displayField: LCVP.S.displayField,
        carryOver: LCVP.S.carryOver.map((r) => Object.assign({}, r)),
      };
    }
    writeUrl();
    renderAll();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
