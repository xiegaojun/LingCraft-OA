/* LingCraft-OA 数据权限原型：共享数据、工具函数、壳层、URL 状态与事件委派 */
/* global window, document, URL, URLSearchParams, setTimeout, clearTimeout */
(function () {
  'use strict';

  const ICONS = {
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    role: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 12l2 2 4-4"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
    org: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="8.5" y="14" width="7" height="7" rx="1"/><path d="M6.5 10v2h11v-2M12 12v2"/>',
    chart: '<path d="M3 3v18h18"/><rect x="7" y="11" width="3" height="6" rx="0.6"/><rect x="12" y="7" width="3" height="10" rx="0.6"/><rect x="17" y="9" width="3" height="8" rx="0.6"/>',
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
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/>',
    fileText: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>',
    wallet: '<rect x="2" y="6" width="20" height="14" rx="2"/><path d="M16 13h4M2 10h20"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18 14 14 0 0 1 0-18z"/>',
    bell: '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
    user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
    lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
    check: '<path d="M20 6L9 17l-5-5"/>',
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
    const disabled = Boolean(opts.disabled);
    return `<button type="button" role="switch" aria-checked="${checked ? 'true' : 'false'}" aria-label="${esc(opts.label || '数据权限')}" class="el-switch${checked ? ' is-checked' : ''}${disabled ? ' is-disabled' : ''}" ${disabled ? 'disabled aria-disabled="true"' : ''} data-act="${esc(opts.act || '')}"${opts.id ? ` data-id="${esc(opts.id)}"` : ''} data-testid="${esc(opts.testid || 'dp-switch')}"><span class="el-switch__core"></span></button>`;
  }

  function tagHtml(text, type, innerHtml) {
    return `<span class="el-tag el-tag--${type || 'info'} el-tag--small">${innerHtml ? text : esc(text)}</span>`;
  }

  function checkboxHtml(opts) {
    const checked = Boolean(opts.checked);
    const ind = Boolean(opts.indeterminate) && !checked;
    return `<button type="button" role="checkbox" aria-checked="${ind ? 'mixed' : checked ? 'true' : 'false'}" aria-label="${esc(opts.label || '选择')}" class="el-checkbox-box${checked ? ' is-checked' : ''}${ind ? ' is-indeterminate' : ''}" ${opts.disabled ? 'disabled' : ''} data-act="${esc(opts.act || '')}"${opts.id ? ` data-id="${esc(opts.id)}"` : ''}>${checked ? `<span style="display:inline-flex;color:var(--lc-ink)">${icon('check', 10, 2.4)}</span>` : ''}</button>`;
  }

  function draftVal(S, key, fallback) {
    return S.drafts && Object.prototype.hasOwnProperty.call(S.drafts, key) ? S.drafts[key] : fallback;
  }

  function shieldHtml() {
    return `<span class="dp-shield-wrap" tabindex="0" data-tip="已开启数据权限（仅本人新建）" aria-label="已开启数据权限（仅本人新建）">${icon('shield', 14, 1.8)}</span>`;
  }

  window.LC_UI = { icon, esc, switchHtml, tagHtml, checkboxHtml, draftVal, shieldHtml };

  /* ---------- 统一模拟数据（跨页一致） ---------- */
  const USERS = [
    {
      id: 101,
      username: 'zhangsan',
      name: '张三',
      idCard: '310101199203074216',
      deptNames: ['华东大区', '渠道部'],
      primaryDept: '华东大区',
      roleNames: ['销售专员'],
      phone: '13800001101',
      email: 'zhangsan@lingcraft.cn',
      status: 'enabled',
      online: true,
      isSuperAdmin: false,
    },
    {
      id: 102,
      username: 'lisi',
      name: '李四',
      idCard: '440103199508122427',
      deptNames: ['华南大区'],
      primaryDept: '华南大区',
      roleNames: ['客户专员'],
      phone: '13800001102',
      email: 'lisi@lingcraft.cn',
      status: 'enabled',
      online: true,
      isSuperAdmin: false,
    },
    {
      id: 103,
      username: 'wangwu',
      name: '王五',
      idCard: '110105198811203015',
      deptNames: ['销售中心'],
      primaryDept: '销售中心',
      roleNames: ['部门经理'],
      phone: '13800001103',
      email: 'wangwu@lingcraft.cn',
      status: 'enabled',
      online: false,
      isSuperAdmin: false,
    },
    {
      id: 104,
      username: 'zhaoliu',
      name: '赵六',
      idCard: '320105199401176528',
      deptNames: ['综合管理部'],
      primaryDept: '综合管理部',
      roleNames: ['财务专员'],
      phone: '13800001104',
      email: 'zhaoliu@lingcraft.cn',
      status: 'enabled',
      online: false,
      isSuperAdmin: false,
    },
    {
      id: 105,
      username: 'sunqi',
      name: '孙七',
      idCard: '330106199706235510',
      deptNames: ['华东大区'],
      primaryDept: '华东大区',
      roleNames: ['销售专员'],
      phone: '13800001105',
      email: 'sunqi@lingcraft.cn',
      status: 'enabled',
      online: true,
      isSuperAdmin: false,
    },
    {
      id: 1,
      username: 'admin',
      name: 'admin',
      idCard: '',
      deptNames: ['总部'],
      primaryDept: '总部',
      roleNames: ['超级管理员'],
      phone: '13800000000',
      email: 'admin@lingcraft.cn',
      status: 'enabled',
      online: true,
      isSuperAdmin: true,
    },
  ];

  const ROLES = [
    { id: 'sales', name: '销售专员', remark: '客户跟进、报价与合同录入，查看销售报表', menuCount: 8, buttonCount: 26, userCount: 12 },
    { id: 'manager', name: '部门经理', remark: '销售目标分解、合同审批与大区经营分析', menuCount: 11, buttonCount: 38, userCount: 4 },
    { id: 'cs', name: '客户专员', remark: '客户档案维护、回访记录与售后跟进', menuCount: 6, buttonCount: 19, userCount: 6 },
    { id: 'finance', name: '财务专员', remark: '回款核销、开票审核与应收台账管理', menuCount: 7, buttonCount: 22, userCount: 3 },
  ];

  const DEPTS = [
    { id: 'hq', name: '总部', sort: 0, parentId: 0, leaders: ['王建国'], userCount: 25, depth: 0 },
    { id: 'sales-center', name: '销售中心', sort: 10, parentId: 'hq', leaders: ['张启明'], userCount: 12, depth: 1 },
    { id: 'east', name: '华东大区', sort: 10, parentId: 'sales-center', leaders: ['张启明'], userCount: 4, depth: 2 },
    { id: 'south', name: '华南大区', sort: 20, parentId: 'sales-center', leaders: ['李文'], userCount: 5, depth: 2 },
    { id: 'mgmt', name: '综合管理部', sort: 20, parentId: 'hq', leaders: ['王芳'], userCount: 6, depth: 1 },
  ];

  const PERMISSION_TREE = [
    {
      id: 'm101',
      name: '客户管理',
      icon: 'briefcase',
      children: [
        { configId: '1011', label: '查看', code: 'menu:101:view', type: '标准' },
        { configId: '1012', label: '新增', code: 'menu:101:add', type: '标准' },
        { configId: '1013', label: '编辑', code: 'menu:101:edit', type: '标准' },
        { configId: '1014', label: '删除', code: 'menu:101:delete', type: '标准' },
        { configId: '1015', label: '导出', code: 'menu:101:export', type: '标准' },
        { configId: '1016', label: '批量分配', code: 'menu:101:custom:batchAssign', type: '自定义' },
      ],
    },
    {
      id: 'm102',
      name: '合同管理',
      icon: 'fileText',
      children: [
        { configId: '1021', label: '查看', code: 'menu:102:view', type: '标准' },
        { configId: '1022', label: '新增', code: 'menu:102:add', type: '标准' },
        { configId: '1023', label: '编辑', code: 'menu:102:edit', type: '标准' },
        { configId: '1024', label: '删除', code: 'menu:102:delete', type: '标准' },
        { configId: '1025', label: '导出', code: 'menu:102:export', type: '标准' },
      ],
    },
    {
      id: 'm103',
      name: '回款计划',
      icon: 'wallet',
      children: [
        { configId: '1031', label: '查看', code: 'menu:103:view', type: '标准' },
        { configId: '1032', label: '新增', code: 'menu:103:add', type: '标准' },
        { configId: '1033', label: '编辑', code: 'menu:103:edit', type: '标准' },
        { configId: '1034', label: '核销确认', code: 'menu:103:confirm', type: '自定义' },
      ],
    },
    {
      id: 'm104',
      name: '客户公海',
      icon: 'globe',
      children: [
        { configId: '1041', label: '查看', code: 'menu:104:view', type: '标准' },
        { configId: '1042', label: '领取客户', code: 'menu:104:claim', type: '自定义' },
        { configId: '1043', label: '分配客户', code: 'menu:104:assign', type: '自定义' },
        { configId: '1044', label: '导出', code: 'menu:104:export', type: '标准' },
      ],
    },
    {
      id: 'm105',
      name: '销售报表',
      icon: 'chart',
      children: [
        { configId: '1051', label: '查看', code: 'menu:105:view', type: '标准' },
        { configId: '1052', label: '导出', code: 'menu:105:export', type: '标准' },
      ],
    },
  ];

  const BIZ_RECORDS = [
    { id: 'r1', name: '上海晨曦智能科技有限公司', contact: '陈曦', amount: 186000, creator: '张三', creatorAccount: 'zhangsan', time: '2026-12-28 14:22', status: '已成交' },
    { id: 'r2', name: '杭州云栖数字技术有限公司', contact: '林晓', amount: 245000, creator: '李四', creatorAccount: 'lisi', time: '2026-12-27 10:15', status: '已成交' },
    { id: 'r3', name: '苏州工业园区精工机械有限公司', contact: '周明', amount: 98500, creator: '张三', creatorAccount: 'zhangsan', time: '2026-12-26 16:40', status: '跟进中' },
    { id: 'r4', name: '南京扬子江新材料股份公司', contact: '吴桐', amount: 320000, creator: '王五', creatorAccount: 'wangwu', time: '2026-12-25 11:08', status: '已成交' },
    { id: 'r5', name: '宁波港城国际贸易有限公司', contact: '郑海', amount: 156800, creator: '赵六', creatorAccount: 'zhaoliu', time: '2026-12-24 09:30', status: '审批中' },
    { id: 'r6', name: '无锡太湖软件园开发有限公司', contact: '何静', amount: 76000, creator: '张三', creatorAccount: 'zhangsan', time: '2026-12-22 15:52', status: '草稿' },
    { id: 'r7', name: '广州南粤智造科技有限公司', contact: '梁伟', amount: 218000, creator: '李四', creatorAccount: 'lisi', time: '2026-12-21 13:19', status: '已成交' },
    { id: 'r8', name: '深圳前海云链科技有限公司', contact: '许峰', amount: 410000, creator: '王五', creatorAccount: 'wangwu', time: '2026-12-19 17:05', status: '跟进中' },
    { id: 'r9', name: '合肥中科新能源有限公司', contact: '方远', amount: 132000, creator: '赵六', creatorAccount: 'zhaoliu', time: '2026-12-18 10:44', status: '草稿' },
    { id: 'r10', name: '厦门鹭岛跨境供应链有限公司', contact: '黄蓉', amount: 94000, creator: '李四', creatorAccount: 'lisi', time: '2026-12-15 16:27', status: '已成交' },
  ];

  const TODOS = [
    {
      id: 'todo1',
      title: '销售合同折扣审批',
      summary: '杭州云栖数字技术有限公司',
      initiator: '李四',
      dept: '华南大区',
      approver: '张三',
      node: '销售总监审批',
      arrivedAt: '2027-01-01 09:42',
      orderNo: 'HT-2026-1289',
      amount: '¥245,000',
      discount: '9.2 折',
      reason: '年度框架协议续签，客户承诺季度内完成回款，申请合同折扣审批。',
      opinion: '区域毛利测算已通过，同意按 9.2 折签订。',
    },
    {
      id: 'todo2',
      title: '客户资信与报价复核',
      summary: '南京扬子江新材料股份公司',
      initiator: '王五',
      dept: '销售中心',
      approver: '张三',
      node: '分管领导审批',
      arrivedAt: '2027-01-01 10:26',
      orderNo: 'CR-2026-0416',
      amount: '¥320,000',
      discount: '9.0 折',
      reason: '集团年度集采招标报价复核，需确认综合毛利与 60 天交付账期安排。',
      opinion: '客户资信等级 AA，账期风险可控，建议通过。',
    },
  ];

  function roleById(id) {
    return ROLES.find((r) => r.id === id) || ROLES[0];
  }

  function deptById(id) {
    return DEPTS.find((d) => d.id === id) || DEPTS[2];
  }

  function deptIdByName(name) {
    const found = DEPTS.find((d) => d.name === name);
    return found ? found.id : '';
  }

  function getRoleSwitch(S, roleName) {
    if (roleName === (S.salesRoleName || '销售专员')) return Boolean(S.roleOn);
    return Boolean(S.otherRoleOn[roleName]);
  }

  function getDeptSwitch(S, deptName) {
    if (deptName === '华东大区') return Boolean(S.deptOn);
    return Boolean(S.otherDeptOn[deptName]);
  }

  function userRestriction(S, user) {
    if (!user || user.isSuperAdmin || user.username === 'admin') {
      return {
        exempt: true,
        own: false,
        roles: [],
        depts: [],
        restricted: false,
        sourceLabels: [],
      };
    }
    const own = Boolean(S.userSwitches[user.username]);
    const roles = user.roleNames.map((name) => ({ name, on: getRoleSwitch(S, name) }));
    const depts = user.deptNames.map((name) => ({ name, on: getDeptSwitch(S, name) }));
    const anyRole = roles.some((r) => r.on);
    const anyDept = depts.some((d) => d.on);
    const sourceLabels = [];
    if (own) sourceLabels.push('自身');
    if (anyRole) sourceLabels.push('角色');
    if (anyDept) sourceLabels.push('部门');
    return {
      exempt: false,
      own,
      roles,
      depts,
      anyRole,
      anyDept,
      restricted: own || anyRole || anyDept,
      sourceLabels,
    };
  }

  function defaultGrantSet(roleId) {
    const sets = {
      sales: [
        'menu:101:view', 'menu:101:add', 'menu:101:edit', 'menu:101:export',
        'menu:102:view', 'menu:102:add', 'menu:102:edit',
        'menu:103:view',
        'menu:104:view', 'menu:104:claim',
        'menu:105:view',
      ],
      manager: [
        'menu:101:view', 'menu:101:add', 'menu:101:edit', 'menu:101:delete', 'menu:101:export', 'menu:101:custom:batchAssign',
        'menu:102:view', 'menu:102:add', 'menu:102:edit', 'menu:102:export',
        'menu:103:view', 'menu:103:confirm',
        'menu:104:view', 'menu:104:claim', 'menu:104:assign',
        'menu:105:view', 'menu:105:export',
      ],
      cs: ['menu:101:view', 'menu:101:add', 'menu:101:edit', 'menu:102:view', 'menu:104:view', 'menu:104:claim'],
      finance: ['menu:102:view', 'menu:102:export', 'menu:103:view', 'menu:103:confirm'],
    };
    return (sets[roleId] || sets.sales).slice();
  }

  window.LC_DATA = {
    USERS,
    ROLES,
    DEPTS,
    PERMISSION_TREE,
    BIZ_RECORDS,
    TODOS,
    roleById,
    deptById,
    deptIdByName,
    getRoleSwitch,
    getDeptSwitch,
    userRestriction,
    defaultGrantSet,
  };

  /* ---------- 状态与 URL ---------- */
  const VARIANTS = ['A', 'B', 'C'];
  const VARIANT_LABELS = {
    A: 'A · 内联标准表单项',
    B: 'B · 卡片分区与生效来源',
    C: 'C · 聚合横条与图标标记',
  };
  const PAGES = ['user', 'role', 'org', 'biz'];

  let S = null;
  let toastTimer = null;

  function isTruthyParam(v) {
    return v === '1' || v === 'true' || v === 'on';
  }

  function isClosedDialogParam(v) {
    return ['0', 'closed', 'false', 'close', 'none', 'off'].includes(String(v || '').toLowerCase());
  }

  function normalizeViewer(raw) {
    const v = String(raw || '').toLowerCase();
    if (v === 'unrestricted' || v === 'normal' || v === '0' || v === 'zhangsan') return 'unrestricted';
    if (v === 'admin') return 'admin';
    return 'restricted';
  }

  function normalizeEditUser(raw) {
    if (!raw || raw === 'zhangsan') return 'zhangsan';
    if (raw === 'new' || raw === 'create') return 'new';
    const found = USERS.find((u) => u.username === raw || String(u.id) === String(raw));
    return found ? found.username : 'zhangsan';
  }

  function readStateFromUrl() {
    const q = new URLSearchParams(window.location.search);
    const page = PAGES.includes(q.get('page')) ? q.get('page') : 'user';
    const rawV = String(q.get('variant') || 'A').toUpperCase();
    const variant = VARIANTS.includes(rawV) ? rawV : 'A';
    const theme = q.get('theme') === 'light' ? 'light' : 'dark';
    const rawDialog = q.get('dialog');

    let editUserKey;
    if (page === 'user' && rawDialog === 'admin') editUserKey = 'admin';
    else if (page === 'user' && (rawDialog === 'new' || rawDialog === 'create')) editUserKey = 'new';
    else editUserKey = normalizeEditUser(q.get('editUser') || q.get('user') || 'zhangsan');

    const userDialogOpen = isClosedDialogParam(rawDialog) ? false : true;

    let editingRoleId = 'sales';
    const roleIdParam = q.get('roleId');
    if (roleIdParam === 'new' || roleIdParam === 'create') editingRoleId = 'new';
    else if (roleIdParam && ROLES.some((r) => r.id === roleIdParam)) editingRoleId = roleIdParam;

    const roleTabParam = String(q.get('roleTab') || '').toLowerCase();
    let roleEditorOpen = true;
    let roleTab = 'editor';
    if (roleTabParam === 'list' || roleTabParam === 'root' || roleTabParam === '0') roleTab = 'list';
    else if (roleTabParam === 'closed' || roleTabParam === 'close' || roleTabParam === 'none') {
      roleEditorOpen = false;
      roleTab = 'list';
    } else if (roleTabParam === 'new' || roleTabParam === 'create') editingRoleId = 'new';

    let editingDeptId = 'east';
    const deptParam = q.get('deptId') || q.get('dept');
    if (deptParam) {
      const found = DEPTS.find((d) => d.id === deptParam || d.name === deptParam);
      if (found) editingDeptId = found.id;
    }
    if (page === 'org' && (rawDialog === 'new' || rawDialog === 'create')) editingDeptId = 'new';

    const userSwitches = {};
    USERS.forEach((u) => {
      userSwitches[u.username] = isTruthyParam(q.get('userOn')) && u.username === 'zhangsan';
    });

    const grantChecked = {};
    ROLES.forEach((r) => {
      grantChecked[r.id] = defaultGrantSet(r.id);
    });
    grantChecked.new = ['menu:101:view', 'menu:102:view'];

    return {
      page,
      variant,
      theme,
      salesRoleName: '销售专员',
      roleOn: isTruthyParam(q.get('roleOn')),
      deptOn: isTruthyParam(q.get('deptOn')),
      userSwitches,
      otherRoleOn: {},
      otherDeptOn: {},
      editUserKey,
      userDialogOpen,
      editingRoleId,
      roleEditorOpen,
      roleTab,
      editingDeptId,
      orgDialogOpen: !isClosedDialogParam(rawDialog),
      orgParentForNew: 0,
      viewer: normalizeViewer(q.get('viewer')),
      readOnlyTodoId: q.get('record') && TODOS.some((t) => t.id === q.get('record')) ? q.get('record') : null,
      readOnlyRecordId: null,
      userKeyword: '',
      roleKeyword: '',
      bizKeyword: '',
      bizExtraRows: [],
      bizDeletedIds: [],
      bizSelectedId: null,
      dpExpanded: false,
      maximized: false,
      drafts: {},
      grantChecked,
    };
  }

  function writeUrl() {
    try {
      const u = new URL(window.location.href);
      const p = new URLSearchParams();
      p.set('page', S.page);
      p.set('variant', S.variant);
      p.set('theme', S.theme);
      p.set('roleOn', S.roleOn ? '1' : '0');
      p.set('deptOn', S.deptOn ? '1' : '0');
      if (S.userSwitches.zhangsan) p.set('userOn', '1');
      if (S.page === 'user') {
        p.set('dialog', S.userDialogOpen ? '1' : '0');
        p.set('editUser', S.editUserKey);
      } else if (S.page === 'role') {
        p.set('roleTab', S.roleEditorOpen ? S.roleTab : 'closed');
        p.set('roleId', S.editingRoleId);
      } else if (S.page === 'org') {
        p.set('dialog', S.orgDialogOpen ? '1' : '0');
        p.set('deptId', S.editingDeptId);
      } else if (S.page === 'biz') {
        p.set('viewer', S.viewer);
      }
      u.search = p.toString();
      window.history.replaceState(null, '', u.toString());
    } catch (_err) {
      // file:// 下部分环境限制 replaceState，忽略即可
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

  /* ---------- 壳层 HTML ---------- */
  function toolbarHtml() {
    const pageBtn = (id, label) =>
      `<button type="button" class="proto-btn ${S.page === id ? 'is-on' : ''}" data-proto="page" data-value="${id}">${label}</button>`;
    const pageGroup = `<div class="proto-group" role="group" aria-label="原型页面切换">${pageBtn('user', '用户管理')}${pageBtn('role', '角色管理')}${pageBtn('org', '组织架构')}${pageBtn('biz', '业务侧效果预览')}</div>`;
    const themeGroup = `<div class="proto-group" role="group" aria-label="深浅主题切换">
      <button type="button" class="proto-btn ${S.theme === 'dark' ? 'is-on' : ''}" data-proto="theme" data-value="dark">深色</button>
      <button type="button" class="proto-btn ${S.theme === 'light' ? 'is-on' : ''}" data-proto="theme" data-value="light">浅色</button>
    </div>`;
    const onOffSeg = (key, onVal, label) =>
      `<span class="proto-muted">${label}</span><div class="proto-group" role="group" aria-label="${esc(label)}">
        <button type="button" class="proto-btn ${onVal ? '' : 'is-on'}" data-proto="${key}" data-value="0">关</button>
        <button type="button" class="proto-btn ${onVal ? 'is-on' : ''}" data-proto="${key}" data-value="1">开</button>
      </div>`;

    let sim = '';
    if (S.page === 'user') {
      sim = `<span class="proto-sep"></span>
        <button type="button" class="proto-btn proto-btn-standalone" data-proto="toggle-dialog">${S.userDialogOpen ? '关闭编辑弹窗' : '打开编辑弹窗'}</button>
        ${onOffSeg('role-on', S.roleOn, '角色·销售专员')}
        ${onOffSeg('dept-on', S.deptOn, '部门·华东大区')}
        <button type="button" class="proto-btn proto-btn-standalone" data-proto="reset-switches">重置全关</button>
        <span class="proto-muted">编辑对象</span>
        <div class="proto-group" role="group" aria-label="编辑对象">
          <button type="button" class="proto-btn ${S.userDialogOpen && S.editUserKey === 'zhangsan' ? 'is-on' : ''}" data-proto="edit-target" data-value="zhangsan">张三</button>
          <button type="button" class="proto-btn ${S.userDialogOpen && S.editUserKey === 'admin' ? 'is-on' : ''}" data-proto="edit-target" data-value="admin">admin</button>
        </div>`;
    } else if (S.page === 'role') {
      sim = `<span class="proto-sep"></span>
        <button type="button" class="proto-btn proto-btn-standalone" data-proto="role-list">切到角色列表</button>
        <button type="button" class="proto-btn proto-btn-standalone" data-proto="role-sales">打开销售专员编辑</button>
        ${onOffSeg('role-on', S.roleOn, '销售专员开关')}`;
    } else if (S.page === 'org') {
      sim = `<span class="proto-sep"></span>
        <button type="button" class="proto-btn proto-btn-standalone" data-proto="toggle-dialog">${S.orgDialogOpen ? '关闭部门弹窗' : '打开部门弹窗'}</button>
        ${onOffSeg('dept-on', S.deptOn, '华东大区开关')}`;
    } else if (S.page === 'biz') {
      sim = `<span class="proto-sep"></span>
        <span class="proto-muted">查看人状态</span>
        <div class="proto-group" role="group" aria-label="查看人状态">
          <button type="button" class="proto-btn ${S.viewer === 'restricted' ? 'is-on' : ''}" data-proto="viewer" data-value="restricted" title="张三 · 受限（任一开关开启）">张三 · 受限（任一开关开启）</button>
          <button type="button" class="proto-btn ${S.viewer === 'unrestricted' ? 'is-on' : ''}" data-proto="viewer" data-value="unrestricted">张三 · 不受限</button>
          <button type="button" class="proto-btn ${S.viewer === 'admin' ? 'is-on' : ''}" data-proto="viewer" data-value="admin">admin（超管）</button>
        </div>`;
    }

    return `<header class="proto-toolbar" aria-label="原型控制工具条">
      <span class="proto-tag"><i aria-hidden="true"></i>PROTOTYPE · 数据权限</span>
      <span class="proto-sep"></span>
      ${pageGroup}
      <span class="proto-sep"></span>
      ${themeGroup}
      ${sim}
    </header>`;
  }

  function dockHtml() {
    return `<nav class="proto-dock" aria-label="方案循环切换">
      <button type="button" class="proto-dock-arrow" data-proto="prev" aria-label="上一方案" title="上一方案（←）">${icon('chevronLeft', 16)}</button>
      <div class="proto-dock-label" data-testid="variant-label">${VARIANT_LABELS[S.variant]}</div>
      <button type="button" class="proto-dock-arrow" data-proto="next" aria-label="下一方案" title="下一方案（→）">${icon('chevronRight', 16)}</button>
      <span class="proto-dock-kbd">← →</span>
    </nav>`;
  }

  function windowActionsHtml() {
    return `<div class="app-window-actions">
      <button type="button" class="app-window-action" data-act="refresh-window" aria-label="刷新" title="刷新">${icon('refresh', 14)}</button>
      <button type="button" class="app-window-action" data-act="window-minimize" aria-label="最小化" title="最小化">${icon('minimize', 14)}</button>
      <button type="button" class="app-window-action" data-act="toggle-maximize" aria-label="${S.maximized ? '还原' : '最大化'}" title="${S.maximized ? '还原' : '最大化'}">${icon(S.maximized ? 'restore' : 'maximize', 13)}</button>
      <button type="button" class="app-window-action is-close" data-act="window-close" aria-label="关闭" title="关闭">${icon('close', 14)}</button>
    </div>`;
  }

  function windowShellHtml(opts) {
    const headLeft = opts.tabsHtml
      ? `<nav class="app-window-tabs" role="tablist" aria-label="窗口标签页">${opts.tabsHtml}</nav>`
      : `<span class="app-window-icon" aria-hidden="true">${icon(opts.iconName || 'briefcase', 14)}</span><span class="app-window-title">${esc(opts.title)}</span>`;
    return `<section class="app-window ${opts.extraClass || ''} ${S.maximized ? 'is-maximized' : ''}" aria-label="${esc(opts.title)}窗口" data-testid="app-window">
      <header class="app-window-titlebar ${opts.tabsHtml ? 'has-tabs' : ''}">
        ${headLeft}
        ${windowActionsHtml()}
      </header>
      <div class="app-window-body">
        <div class="app-window-tab-panel">${opts.bodyHtml || ''}</div>
        ${opts.overlayHtml || ''}
      </div>
    </section>`;
  }

  function taskbarHtml(activeLabel, iconName) {
    return `<footer class="desktop-taskbar">
      <span class="taskbar-brand" title="LingCraft-OA">LC</span>
      <div class="taskbar-search">${icon('search', 14)}<span>搜索应用或菜单</span><span class="taskbar-kbd">Ctrl K</span></div>
      <div class="taskbar-tasks">
        <span class="task-item is-active">${icon(iconName || 'briefcase', 14)}<span>${esc(activeLabel)}</span></span>
        ${S.page === 'biz' ? `<span class="task-item">${icon('briefcase', 14)}<span>我的待办</span></span>` : ''}
      </div>
      <span class="taskbar-spacer"></span>
      <span class="taskbar-meta">${icon('user', 13)}<span>admin</span></span>
      <span class="taskbar-meta mono">11:58</span>
    </footer>`;
  }

  window.LC_SHELL = { windowShellHtml, windowActionsHtml };

  function renderApp() {
    captureDrafts();
    document.documentElement.classList.toggle('dark', S.theme === 'dark');
    let inner;
    if (S.page === 'user') {
      inner = window.LC_USER_VIEW.renderPage(S) + taskbarHtml('用户管理', 'users');
    } else if (S.page === 'role') {
      inner = window.LC_ROLE_VIEW.renderPage(S) + taskbarHtml('角色管理', 'role');
    } else if (S.page === 'org') {
      inner = window.LC_ORG_VIEW.renderPage(S) + taskbarHtml('组织架构', 'org');
    } else {
      inner = window.LC_BIZ_VIEW.renderDesktop(S) + taskbarHtml('客户台账', 'briefcase');
    }
    document.getElementById('app-root').innerHTML = `${toolbarHtml()}<div class="desktop-shell">${inner}</div>${dockHtml()}`;
  }

  function captureDrafts() {
    if (!S) return;
    document.querySelectorAll('[data-draft]').forEach((el) => {
      S.drafts[el.getAttribute('data-draft')] = el.value;
    });
  }

  function clearDraftPrefix(prefix) {
    Object.keys(S.drafts).forEach((k) => {
      if (k.indexOf(prefix) === 0) delete S.drafts[k];
    });
  }

  function cycleVariant(step) {
    captureDrafts();
    const idx = VARIANTS.indexOf(S.variant);
    S.variant = VARIANTS[(idx + step + VARIANTS.length) % VARIANTS.length];
    writeUrl();
    renderApp();
  }

  function setPage(page) {
    if (!PAGES.includes(page)) return;
    captureDrafts();
    S.page = page;
    S.maximized = false;
    S.readOnlyTodoId = null;
    S.readOnlyRecordId = null;
    writeUrl();
    renderApp();
  }

  function resetSwitches() {
    S.roleOn = false;
    S.deptOn = false;
    S.otherRoleOn = {};
    S.otherDeptOn = {};
    USERS.forEach((u) => {
      S.userSwitches[u.username] = false;
    });
  }

  function handleProto(proto, el) {
    const val = el.getAttribute('data-value');
    captureDrafts();
    if (proto === 'page') return setPage(val);
    if (proto === 'theme') {
      S.theme = val === 'light' ? 'light' : 'dark';
      writeUrl();
      return renderApp();
    }
    if (proto === 'prev') return cycleVariant(-1);
    if (proto === 'next') return cycleVariant(1);
    if (proto === 'role-on') {
      S.roleOn = val === '1';
      writeUrl();
      return renderApp();
    }
    if (proto === 'dept-on') {
      S.deptOn = val === '1';
      writeUrl();
      return renderApp();
    }
    if (proto === 'reset-switches') {
      resetSwitches();
      toast('已重置：用户、角色、部门全部数据权限开关恢复默认关闭');
      writeUrl();
      return renderApp();
    }
    if (proto === 'edit-target') {
      S.editUserKey = val === 'admin' ? 'admin' : 'zhangsan';
      S.userDialogOpen = true;
      clearDraftPrefix('user:');
      writeUrl();
      return renderApp();
    }
    if (proto === 'toggle-dialog') {
      if (S.page === 'user') {
        if (S.userDialogOpen) {
          S.userDialogOpen = false;
        } else {
          S.userDialogOpen = true;
          clearDraftPrefix('user:');
        }
      } else if (S.page === 'org') {
        if (S.orgDialogOpen) {
          S.orgDialogOpen = false;
        } else {
          if (S.editingDeptId === 'new') S.editingDeptId = 'east';
          S.orgDialogOpen = true;
          clearDraftPrefix('org:');
        }
      }
      writeUrl();
      return renderApp();
    }
    if (proto === 'role-list') {
      S.roleTab = 'list';
      writeUrl();
      return renderApp();
    }
    if (proto === 'role-sales') {
      S.editingRoleId = 'sales';
      S.roleEditorOpen = true;
      S.roleTab = 'editor';
      clearDraftPrefix('role:');
      writeUrl();
      return renderApp();
    }
    if (proto === 'viewer') {
      S.viewer = val === 'unrestricted' || val === 'admin' ? val : 'restricted';
      S.bizSelectedId = null;
      S.readOnlyTodoId = null;
      S.readOnlyRecordId = null;
      writeUrl();
      return renderApp();
    }
  }

  function handleCommonAction(act, el) {
    switch (act) {
      case 'proto-tip':
        toast(el.getAttribute('data-msg') || '原型提示');
        return true;
      case 'refresh-window':
        toast(`已刷新当前窗口数据（原型内存数据保持不变）`);
        return true;
      case 'window-minimize':
        toast('原型预览窗口保持打开，请使用顶部原型工具条切换页面');
        return true;
      case 'window-close':
        toast('原型窗口保持打开，请使用顶部原型工具条切换页面');
        return true;
      case 'toggle-maximize':
        captureDrafts();
        S.maximized = !S.maximized;
        renderApp();
        return true;
      case 'toggle-c-expand':
        S.dpExpanded = !S.dpExpanded;
        renderApp();
        return true;
      default:
        return false;
    }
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
      if (!act) return;
      captureDrafts();
      if (handleCommonAction(act, actEl)) return;
      if (S.page === 'user' && window.LC_USER_VIEW.handleAction(act, actEl)) {
        writeUrl();
        renderApp();
        return;
      }
      if (S.page === 'role' && window.LC_ROLE_VIEW.handleAction(act, actEl)) {
        writeUrl();
        renderApp();
        return;
      }
      if (S.page === 'org' && window.LC_ORG_VIEW.handleAction(act, actEl)) {
        writeUrl();
        renderApp();
        return;
      }
      if (window.LC_BIZ_VIEW.handleAction(act, actEl)) {
        writeUrl();
        renderApp();
      }
    });

    document.addEventListener('input', (e) => {
      const key = e.target.getAttribute && e.target.getAttribute('data-draft');
      if (key) S.drafts[key] = e.target.value;
    });

    document.addEventListener('keydown', (e) => {
      const target = e.target;
      const inEditable =
        target &&
        target.closest &&
        target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]');

      if (e.key === 'Enter' && inEditable) {
        const enterSearch = target.getAttribute('data-enter-search');
        if (enterSearch) {
          e.preventDefault();
          captureDrafts();
          if (enterSearch === 'user') S.userKeyword = String(S.drafts.userKeyword || '');
          if (enterSearch === 'biz') S.bizKeyword = String(S.drafts.bizKeyword || '');
          if (enterSearch === 'role') S.roleKeyword = String(S.drafts.roleKeyword || '');
          renderApp();
          return;
        }
      }

      if (e.key === 'Escape') {
        if (S.readOnlyTodoId || S.readOnlyRecordId) {
          e.preventDefault();
          S.readOnlyTodoId = null;
          S.readOnlyRecordId = null;
          renderApp();
          return;
        }
        if (S.page === 'user' && S.userDialogOpen) {
          e.preventDefault();
          S.userDialogOpen = false;
          writeUrl();
          renderApp();
          return;
        }
        if (S.page === 'org' && S.orgDialogOpen) {
          e.preventDefault();
          S.orgDialogOpen = false;
          writeUrl();
          renderApp();
        }
        return;
      }

      if (inEditable || e.ctrlKey || e.metaKey || e.altKey) return;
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
      getState: () => S,
      renderApp,
      toast,
      clearDraftPrefix,
      windowShellHtml,
      icon,
    };
  });
})();
