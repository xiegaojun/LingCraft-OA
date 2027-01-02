import { expect, type APIRequestContext, type Locator, type Page } from '@playwright/test';

/** E2E 共享辅助函数（CODING_STANDARDS：登录、按图标开窗、下拉选择、API 会话与清理等）；新用例从此处 import，不要复制到各 spec。 */

export const ADMIN_USERNAME = 'admin';
export const ADMIN_PASSWORD = '123456';

export interface LoginOptions {
  /** 登录提交后是否等待跳转桌面（默认 true；故意失败/不等待跳转的登录场景传 false） */
  expectDesktop?: boolean;
}

/** 通过登录页登录：进入登录页 → 填账号密码提交 → 默认等待跳转桌面 */
export async function loginAs(
  page: Page,
  username: string,
  password: string,
  options: LoginOptions = {},
): Promise<void> {
  const { expectDesktop = true } = options;
  await page.goto('/');
  await expect(page).toHaveURL(/\/login(\?.*)?$/);
  await page.getByTestId('login-username').fill(username);
  await page.getByTestId('login-password').fill(password);
  await page.getByTestId('login-submit').click();
  if (expectDesktop) {
    await expect(page).toHaveURL(/\/desktop$/);
  }
}

/** 以内置超管 admin 登录并等待桌面图标就绪 */
export async function loginAsAdmin(page: Page): Promise<void> {
  await loginAs(page, ADMIN_USERNAME, ADMIN_PASSWORD);
  await expect(page.getByTestId('desktop-icon-app-manage')).toBeVisible();
}

/** 通过 HTTP API 以 admin 登录：返回令牌与 admin 用户 id（用于夹具准备/清理与结果断言） */
export async function adminSession(request: APIRequestContext): Promise<{ token: string; adminId: number }> {
  const login = await request.post('/api/auth/login', {
    data: { username: ADMIN_USERNAME, password: ADMIN_PASSWORD },
  });
  expect(login.ok()).toBeTruthy();
  const data = (await login.json()).data;
  return { token: data.token as string, adminId: data.user.id as number };
}

/** 通过 HTTP API 以 admin 登录，仅返回令牌 */
export async function adminToken(request: APIRequestContext): Promise<string> {
  return (await adminSession(request)).token;
}

function authHeaders(token: string): { Authorization: string } {
  return { Authorization: `Bearer ${token}` };
}

export async function apiGet(request: APIRequestContext, token: string, url: string): Promise<unknown> {
  const res = await request.get(url, { headers: authHeaders(token) });
  expect(res.ok(), `GET ${url}`).toBeTruthy();
  return (await res.json()).data;
}

export async function apiPost(request: APIRequestContext, token: string, url: string, data: unknown): Promise<unknown> {
  const res = await request.post(url, { headers: authHeaders(token), data });
  expect(res.ok(), `POST ${url}`).toBeTruthy();
  return (await res.json()).data;
}

export async function apiPut(request: APIRequestContext, token: string, url: string, data: unknown): Promise<unknown> {
  const res = await request.put(url, { headers: authHeaders(token), data });
  expect(res.ok(), `PUT ${url}`).toBeTruthy();
  return (await res.json()).data;
}

export async function apiDelete(request: APIRequestContext, token: string, url: string): Promise<unknown> {
  const res = await request.delete(url, { headers: authHeaders(token) });
  expect(res.ok(), `DELETE ${url}`).toBeTruthy();
  return (await res.json()).data;
}

/** 拉取统一分页列表接口的全部条目（pageSize=100 逐页拉取，按 total 收敛） */
export async function apiGetAllPages<T>(request: APIRequestContext, token: string, url: string): Promise<T[]> {
  const all: T[] = [];
  let page = 1;
  for (;;) {
    const sep = url.includes('?') ? '&' : '?';
    const res = await request.get(`${url}${sep}page=${page}&pageSize=100`, { headers: authHeaders(token) });
    expect(res.ok(), `GET ${url}`).toBeTruthy();
    const data = (await res.json()).data as { list: T[]; total: number };
    all.push(...data.list);
    if (data.list.length === 0 || all.length >= data.total) {
      break;
    }
    page += 1;
  }
  return all;
}

/** 按权限码查找按钮定义（按钮定义只读目录 /api/buttons/catalog：标准按钮定义、旧 v1 默认按钮与未清理的旧自定义按钮定义） */
export async function buttonDefinitionByCode<T extends { id: number; code: string }>(
  request: APIRequestContext,
  token: string,
  code: string,
): Promise<T> {
  const data = (await apiGet(request, token, '/api/buttons/catalog')) as { buttons: T[] };
  const found = data.buttons.find((button) => button.code === code);
  if (!found) {
    throw new Error(`button definition not found: ${code}`);
  }
  return found;
}

/** 拉取统一分页列表接口的全部条目（pageSize=100）：对形状 { list, total, page, pageSize } 取 list */
export async function apiGetList<T>(request: APIRequestContext, token: string, url: string): Promise<T[]> {
  const sep = url.includes('?') ? '&' : '?';
  const data = (await apiGet(request, token, `${url}${sep}pageSize=100`)) as { list: T[] };
  return data.list;
}

/** 同意当前用户待办中指定表单记录的任务（清理测试残留待办，避免跨用例待办计数串扰） */
export async function approveTodoOfRecord(
  request: APIRequestContext,
  token: string,
  formId: number,
  recordId: number,
  comment = '同意',
): Promise<void> {
  const todos = await apiGetAllPages<{ taskId: number; formId: number; recordId: number }>(
    request,
    token,
    '/api/flow-center/todo',
  );
  const task = todos.find((item) => item.formId === formId && item.recordId === recordId);
  expect(task, `待办中应存在表单 ${formId} 记录 ${recordId} 的任务`).toBeTruthy();
  await apiPost(request, token, `/api/flow-center/tasks/${task!.taskId}/approve`, { comment });
}

/** 按菜单 code 定位桌面窗口 */
export function windowFor(page: Page, menuCode: string): Locator {
  return page.locator(`[data-testid="window"][data-menu-code="${menuCode}"]`);
}

/** 双击桌面图标打开菜单窗口并等待窗口可见 */
export async function openWindowByIcon(page: Page, menuCode: string): Promise<Locator> {
  await page.getByTestId(`desktop-icon-${menuCode}`).dblclick();
  const win = windowFor(page, menuCode);
  await expect(win).toBeVisible();
  return win;
}

/** 在工作台待办列表点击「处理」打开记录只读详情子标签（与视图「查看」一致的表单运行时只读详情） */
export async function openTodoDetail(center: Locator): Promise<Locator> {
  const todoTable = center.getByTestId('flow-todo-table');
  await expect(todoTable.getByTestId('flow-todo-handle-btn').first()).toBeVisible();
  await todoTable.getByTestId('flow-todo-handle-btn').first().click();
  const detail = center.locator('.app-window-tab-panel:visible').getByTestId('form-runtime-view');
  await expect(detail).toBeVisible();
  await expect(detail.getByTestId('runtime-mode')).toHaveText('查看记录');
  return detail;
}

/** 关闭窗口内全部子标签（根标签不可关闭），回到仅根标签的窗口（刷新仅重新挂载当前激活标签，不再清空子标签） */
export async function closeWindowChildTabs(win: Locator): Promise<void> {
  const closeButtons = win.getByTestId('window-tab-close');
  let remaining = await closeButtons.count();
  while (remaining > 0) {
    await closeButtons.first().click();
    await expect(closeButtons).toHaveCount(remaining - 1);
    remaining -= 1;
  }
  await expect(win.getByTestId('window-tab')).toHaveCount(0);
  await expect(win.getByTestId('window-tabs')).toHaveCount(0);
}

/** 按住窗口标题栏拖动指定偏移（用于把窗口移出图标区等场景） */
export async function dragWindowBy(page: Page, menuCode: string, dx: number, dy: number): Promise<void> {
  const titlebar = windowFor(page, menuCode).getByTestId('window-titlebar');
  const box = await titlebar.boundingBox();
  if (!box) {
    throw new Error(`titlebar of ${menuCode} has no bounding box`);
  }
  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + dx, startY + dy, { steps: 8 });
  await page.mouse.up();
}

/** 点开指定下拉框并点选可见选项（先等待其它下拉框的关闭动画结束，避免点到正在关闭的选项） */
export async function pickFrom(page: Page, trigger: Locator, optionText: string | RegExp): Promise<void> {
  await expect(page.locator('.el-select-dropdown:visible')).toHaveCount(0);
  await trigger.click();
  await page.locator('.el-select-dropdown__item:visible', { hasText: optionText }).first().click();
}

/** 点开按 data-testid 定位的下拉框并点选可见选项 */
export async function pickSelectOption(page: Page, selectTestId: string, optionText: string | RegExp): Promise<void> {
  await pickFrom(page, page.getByTestId(selectTestId), optionText);
}

/** 切换 Element Plus 分页组件的每页条数（10/20/50/100 条/页） */
export async function pickPageSize(page: Page, pagination: Locator, size: number): Promise<void> {
  await pickFrom(page, pagination.locator('.el-pagination__sizes'), new RegExp(`${size}\\s*条/页`));
}

/** 填写输入框（兼容 data-testid 落在 input 本身或外层容器两种渲染） */
export async function fillControl(trigger: Locator, value: string): Promise<void> {
  const tag = await trigger.evaluate((el) => el.tagName.toLowerCase());
  const input = tag === 'input' || tag === 'textarea' ? trigger : trigger.locator('input, textarea').first();
  await input.fill(value);
  await input.press('Tab');
}

/** 提交表单对话框（按 data-testid 前缀点击保存并等待对话框关闭） */
export async function submitFormDialog(page: Page, testidPrefix: string): Promise<void> {
  await page.getByTestId(`${testidPrefix}-submit`).click();
  await expect(page.getByTestId(testidPrefix)).toBeHidden();
}

/** 在 Element 图标选择器中选择指定图标：prefix 对应 ElementIconPicker 的 testidPrefix（如 menu-form / button-form） */
export async function selectElementIcon(page: Page, prefix: string, iconName: string): Promise<void> {
  await page.getByTestId(`${prefix}-icon-element-trigger`).click();
  await expect(page.getByTestId(`${prefix}-icon-element-panel`)).toBeVisible();
  await page.getByTestId(`${prefix}-icon-element-search`).fill(iconName);
  await expect(page.getByTestId(`element-icon-option-${iconName}`)).toBeVisible();
  await page.getByTestId(`element-icon-option-${iconName}`).click();
}

/** 在图标选择器中选择扁平彩色 SVG 应用图标（v5 票 #76；prefix 区分菜单表单 menu-form / 分组表单 group-form） */
export async function selectSvgIcon(page: Page, prefix: string, iconKey: string): Promise<void> {
  await page.getByTestId(`${prefix}-icon-svg-trigger`).click();
  await expect(page.getByTestId(`${prefix}-icon-svg-panel`)).toBeVisible();
  await page.getByTestId(`${prefix}-icon-svg-search`).fill(iconKey);
  await expect(page.getByTestId(`svg-icon-option-${iconKey}`)).toBeVisible();
  await page.getByTestId(`svg-icon-option-${iconKey}`).click();
}

/** 在菜单表单弹窗中打开「按钮配置」弹窗（从按钮目录多选/取消） */
export async function openMenuButtonConfigDialog(page: Page): Promise<Locator> {
  await page.getByTestId('menu-form-button-config-btn').click();
  const dialog = page.getByTestId('menu-button-config-dialog');
  await expect(dialog).toBeVisible();
  return dialog;
}

/** 在菜单「按钮配置」弹窗中按目录权限码勾选/取消某个按钮（已是目标状态则不点击） */
export async function toggleMenuButtonConfigOption(page: Page, buttonCode: string, checked: boolean): Promise<void> {
  const option = page.getByTestId(`menu-button-config-option-${buttonCode}`);
  await expect(option).toBeVisible();
  const checkbox = option.locator('.el-checkbox').first();
  const checkedNow = await checkbox.evaluate((el) => el.classList.contains('is-checked'));
  if (checkedNow !== checked) {
    await checkbox.click();
  }
  await expect(checkbox).toHaveClass(checked ? /is-checked/ : /^(?!.*is-checked).*$/);
}

/** 确认菜单「按钮配置」弹窗并等待关闭（回到菜单表单弹窗） */
export async function confirmMenuButtonConfigDialog(page: Page): Promise<void> {
  await page.getByTestId('menu-button-config-confirm').click();
  await expect(page.getByTestId('menu-button-config-dialog')).toBeHidden();
}

/** 表单设计器右侧配置面板：按表单项标签精确定位 */
export function rightItem(designer: Locator, label: string): Locator {
  return designer
    .locator('._fc-r .el-form-item')
    .filter({ has: designer.page().locator('.el-form-item__label', { hasText: new RegExp(`^${label}$`) }) })
    .first();
}

/** 填写表单设计器右侧配置面板的输入项 */
export async function fillRight(designer: Locator, label: string, value: string): Promise<void> {
  const input = rightItem(designer, label).locator('input, textarea').first();
  await expect(input).toBeVisible();
  await input.fill(value);
  await input.press('Tab');
  await designer.page().waitForTimeout(120);
}

/** 表单布局节点（JSON 快照断言用）：递归遍历 children / cells / tabs 容器 */
export interface LayoutNode {
  type: string;
  name?: string;
  buttonId?: number;
  label?: string;
  icon?: string;
  buttonStyle?: string;
  position?: string;
  events?: Record<string, string>;
  children?: LayoutNode[];
  cells?: Array<LayoutNode | LayoutNode[] | null>;
  tabs?: Array<{ label: string; children: LayoutNode[] }>;
  [key: string]: unknown;
}

/** 递归展平表单布局节点（容器子节点任意层级，便于断言节点存在性与配置） */
export function flattenLayout(nodes: LayoutNode[]): LayoutNode[] {
  const result: LayoutNode[] = [];
  for (const node of nodes) {
    result.push(node);
    for (const child of node.children ?? []) {
      result.push(...flattenLayout([child]));
    }
    for (const cell of node.cells ?? []) {
      if (Array.isArray(cell)) {
        result.push(...flattenLayout(cell as LayoutNode[]));
      } else if (cell && typeof cell === 'object') {
        result.push(...flattenLayout([cell as LayoutNode]));
      }
    }
    for (const tab of node.tabs ?? []) {
      result.push(...flattenLayout(tab.children));
    }
  }
  return result;
}

/** 订单表单字段夹具选项 */
export interface OrderFieldsOptions {
  /** 追加 状态 / 是否完成 / 截止日期 字段（单表单视图筛选与分页用例需要） */
  withStatusFields?: boolean;
  /** 视图增强组合关联用例：状态 + 客户 + 代理编码 / 采购员 / 标签 / 截止日期（含派生显示字段断言所需业务组件） */
  withEnhancedFields?: boolean;
}

/**
 * 订单表单字段夹具（视图 / 组合视图 / 视图增强用例共用）：标题、金额、客户（关联目标表单）；
 * 第二参数可传 boolean（等同于 `{ withStatusFields: boolean }`）或选项对象。
 */
export function orderFields(targetFormId: number, options: boolean | OrderFieldsOptions = false) {
  const { withStatusFields = false, withEnhancedFields = false } =
    typeof options === 'boolean' ? { withStatusFields: options } : options;
  const statusField = {
    name: 'status',
    label: '状态',
    type: 'select',
    options: [
      { label: '待处理', value: 'todo' },
      { label: '已完成', value: 'done' },
    ],
  };
  return [
    { name: 'title', label: '标题', type: 'input', required: true },
    { name: 'amount', label: '金额', type: 'number' },
    ...(withStatusFields && !withEnhancedFields
      ? [
          statusField,
          { name: 'done', label: '是否完成', type: 'switch' },
          { name: 'due_date', label: '截止日期', type: 'date' },
        ]
      : []),
    ...(withEnhancedFields ? [statusField] : []),
    { name: 'customer', label: '客户', type: 'relation', targetFormId },
    ...(withEnhancedFields
      ? [
          { name: 'agent_code', label: '代理编码', type: 'input' },
          { name: 'buyer', label: '采购员', type: 'userSelect' },
          {
            name: 'tags',
            label: '标签',
            type: 'multiSelect',
            options: [
              { label: '红', value: 'r' },
              { label: '蓝', value: 'b' },
            ],
          },
          { name: 'due_date', label: '截止日期', type: 'date' },
        ]
      : []),
  ];
}

/** 用例后清理测试数据的范围（按需开启；删除顺序固定：用户 → 角色 → 按钮 → 菜单 → 视图 → 看板 → 流程 → 表单 → 部门） */
export interface CleanupOptions {
  /** 删除非内置用户（解除角色引用） */
  users?: boolean;
  /** 删除全部角色 */
  roles?: boolean;
  /** 兼容旧参数：v3 起按钮目录只读，不再清理按钮 */
  buttons?: boolean;
  /** 删除非内置菜单（级联清理按钮） */
  menus?: boolean;
  /** 删除全部视图 */
  views?: boolean;
  /** 删除全部看板 */
  dashboards?: boolean;
  /** 删除全部流程 */
  flows?: boolean;
  /** 软删全部表单 */
  forms?: boolean;
  /** 删除非「总部」部门（先删子部门） */
  depts?: boolean;
}

/** 通过 HTTP API 以 admin 登录后按选项顺序清理测试数据；admin 登录失败时直接跳过（与各 spec 原 afterEach 行为一致） */
export async function cleanupTestData(request: APIRequestContext, options: CleanupOptions): Promise<void> {
  const login = await request.post('/api/auth/login', {
    data: { username: ADMIN_USERNAME, password: ADMIN_PASSWORD },
  });
  if (!login.ok()) return;
  const token = (await login.json()).data.token as string;
  const headers = authHeaders(token);

  if (options.users) {
    try {
      for (const user of await apiGetAllPages<{ id: number; isBuiltin: boolean }>(request, token, '/api/users')) {
        if (!user.isBuiltin) {
          await request.delete(`/api/users/${user.id}`, { headers });
        }
      }
    } catch {
      // 清理失败不阻断用例收尾（与原有行为一致）
    }
  }
  if (options.roles) {
    try {
      for (const role of await apiGetAllPages<{ id: number }>(request, token, '/api/roles')) {
        await request.delete(`/api/roles/${role.id}`, { headers });
      }
    } catch {
      // ignore
    }
  }
  // v3 移除按钮管理写接口：旧按钮目录只读兼容，按钮数据不再经 API 清理（options.buttons 保留兼容）
  if (options.menus) {
    try {
      for (const menu of await apiGetAllPages<{ id: number; isBuiltin: boolean }>(request, token, '/api/menus')) {
        if (!menu.isBuiltin) {
          await request.delete(`/api/menus/${menu.id}`, { headers });
        }
      }
    } catch {
      // ignore
    }
  }
  if (options.views) {
    try {
      for (const view of await apiGetAllPages<{ id: number }>(request, token, '/api/views')) {
        await request.delete(`/api/views/${view.id}`, { headers });
      }
    } catch {
      // ignore
    }
  }
  if (options.dashboards) {
    try {
      for (const dashboard of await apiGetAllPages<{ id: number }>(request, token, '/api/dashboards')) {
        await request.delete(`/api/dashboards/${dashboard.id}`, { headers });
      }
    } catch {
      // ignore
    }
  }
  if (options.flows) {
    try {
      for (const flow of await apiGetAllPages<{ id: number }>(request, token, '/api/flows')) {
        await request.delete(`/api/flows/${flow.id}`, { headers });
      }
    } catch {
      // ignore
    }
  }
  if (options.forms) {
    try {
      for (const form of await apiGetAllPages<{ id: number }>(request, token, '/api/forms')) {
        await request.delete(`/api/forms/${form.id}`, { headers });
      }
    } catch {
      // ignore
    }
  }
  if (options.depts) {
    interface TreeItem {
      id: number;
      name: string;
      children?: TreeItem[];
    }
    const removeDepts = async (nodes: TreeItem[]): Promise<void> => {
      for (const node of nodes) {
        await removeDepts(node.children ?? []);
        if (node.name !== '总部') {
          await request.delete(`/api/depts/${node.id}`, { headers });
        }
      }
    };
    const treeRes = await request.get('/api/depts/tree', { headers });
    if (treeRes.ok()) {
      await removeDepts((await treeRes.json()).data as TreeItem[]);
    }
  }
  // 清理经 API 软删进入回收站的内置应用数据（用户/角色/部门/菜单/定义/文件夹），避免跨用例累积占用名称
  await purgeRecycleBin(request);
}

/** 清理文件管理测试数据：软删全部文件（含系统/业务归档），再删除全部用户文件夹（归档根保留），最后清空 admin 回收站 */
export async function cleanupFileData(request: APIRequestContext): Promise<void> {
  const login = await request.post('/api/auth/login', {
    data: { username: ADMIN_USERNAME, password: ADMIN_PASSWORD },
  });
  if (!login.ok()) return;
  const token = (await login.json()).data.token as string;
  const headers = authHeaders(token);
  try {
    // 恢复 admin 默认头像（清空头像引用并软删头像文件）
    await request.delete('/api/profile/avatar', { headers });
  } catch {
    // ignore
  }
  try {
    for (const file of await apiGetAllPages<{ id: number }>(request, token, '/api/files')) {
      await request.delete(`/api/files/${file.id}`, { headers });
    }
  } catch {
    // 清理失败不阻断用例收尾
  }
  try {
    interface FolderNode {
      id: number;
      kind: string;
      children?: FolderNode[];
    }
    const res = await request.get('/api/files/folders/tree', { headers });
    if (res.ok()) {
      const tree = (await res.json()).data as FolderNode[];
      for (const root of tree) {
        if (root.kind === 'user') {
          await request.delete(`/api/files/folders/${root.id}`, { headers });
        }
      }
    }
  } catch {
    // ignore
  }
  // 彻底删除 admin 回收站中已软删的文件与记录（含磁盘物理文件），避免回收站跨用例累积
  await purgeRecycleBin(request);
}

/**
 * 清空回收站测试数据：彻底删除 admin 本人删除的全部业务记录与文件（含磁盘物理文件）、
 * 以及全部内置应用数据（含其他账号软删的用户/角色/菜单/定义/文件夹），
 * 保证各用例的回收站列表只包含本用例数据。
 */
export async function purgeRecycleBin(request: APIRequestContext): Promise<void> {
  const login = await request.post('/api/auth/login', {
    data: { username: ADMIN_USERNAME, password: ADMIN_PASSWORD },
  });
  if (!login.ok()) return;
  const token = (await login.json()).data.token as string;
  const headers = authHeaders(token);
  for (const url of [
    '/api/recycle/records/purge-all',
    '/api/recycle/files/purge-all',
    '/api/recycle/builtin/purge-all',
  ]) {
    try {
      await request.post(url, { headers });
    } catch {
      // 清理失败不阻断用例收尾
    }
  }
}

/** 在桌面空白处（避开图标、窗口与任务栏）右键并等待桌面右键菜单弹出 */
export async function rightClickBlankDesktop(page: Page): Promise<void> {
  const box = await page.getByTestId('desktop').boundingBox();
  if (!box) {
    throw new Error('desktop shell has no bounding box');
  }
  await page.mouse.click(box.x + box.width - 320, box.y + box.height - 260, { button: 'right' });
  await expect(page.getByTestId('desktop-context-menu')).toBeVisible();
}

/** 以指定账号经 HTTP API 登录，返回令牌 */
export async function loginToken(request: APIRequestContext, username: string, password: string): Promise<string> {
  const login = await request.post('/api/auth/login', { data: { username, password } });
  expect(login.ok(), `POST /api/auth/login (${username})`).toBeTruthy();
  return (await login.json()).data.token as string;
}

/** 按内置菜单 code 查菜单 id */
export async function menuIdByCode(request: APIRequestContext, token: string, code: string): Promise<number> {
  const menus = await apiGetList<{ id: number; code: string | null }>(request, token, '/api/menus');
  const found = menus.find((menu) => menu.code === code);
  if (!found) {
    throw new Error(`menu not found: ${code}`);
  }
  return found.id;
}

export interface CreateUserWithPermissionsOptions {
  username: string;
  name: string;
  password: string;
  roleName: string;
  menuIds?: number[];
  /** v1 兼容：按钮定义 id 集合 */
  buttonIds?: number[];
  /** 两层按钮模型：按钮配置 id 集合 */
  buttonConfigIds?: number[];
}

/** 创建非内置用户并分配仅含指定菜单/按钮权限的角色（权限相关用例夹具） */
export async function createUserWithPermissions(
  request: APIRequestContext,
  token: string,
  options: CreateUserWithPermissionsOptions,
): Promise<{ id: number; username: string; password: string; roleId: number }> {
  const user = (await apiPost(request, token, '/api/users', {
    username: options.username,
    name: options.name,
    password: options.password,
    roleIds: [],
  })) as { id: number };
  const rolePayload: Record<string, unknown> = {
    name: options.roleName,
    menuIds: options.menuIds ?? [],
  };
  if (options.buttonConfigIds !== undefined) {
    rolePayload.buttonConfigIds = options.buttonConfigIds;
  }
  if (options.buttonIds !== undefined) {
    rolePayload.buttonIds = options.buttonIds;
  }
  const role = (await apiPost(request, token, '/api/roles', rolePayload)) as { id: number };
  await apiPut(request, token, `/api/users/${user.id}`, { roleIds: [role.id] });
  return { id: user.id, username: options.username, password: options.password, roleId: role.id };
}

export interface FlowCenterUser {
  id: number;
  username: string;
  name: string;
  password: string;
  token: string;
}

/** 创建拥有工作台（flow-center）菜单权限的用户并返回其登录令牌（流程相关用例夹具） */
export async function createFlowCenterUser(
  request: APIRequestContext,
  token: string,
  username: string,
  name: string,
): Promise<FlowCenterUser> {
  const flowCenterMenuId = await menuIdByCode(request, token, 'flow-center');
  const password = `${username}-pass`;
  const user = await createUserWithPermissions(request, token, {
    username,
    name,
    password,
    roleName: `${username}-role`,
    menuIds: [flowCenterMenuId],
  });
  return {
    id: user.id,
    username,
    name,
    password,
    token: await loginToken(request, username, password),
  };
}

/** 角色权限树：菜单节点 testid（按菜单 id） */
export function roleGrantMenuTestId(menuId: number): string {
  return `role-tree-menu-${menuId}`;
}

/** 角色权限树：按钮配置节点 testid（按菜单 id 与按钮配置 id） */
export function roleGrantButtonTestId(menuId: number, configId: number): string {
  return `role-tree-button-${menuId}-${configId}`;
}

interface GrantTreeButtonNode {
  configId: number;
  code: string;
}

interface GrantTreeMenuNode {
  id: number;
  code: string | null;
  children: GrantTreeButtonNode[];
}

/** 读取内置应用固定按钮的按钮配置 id（角色权限树 grant-options） */
export async function fixedButtonConfigId(
  request: APIRequestContext,
  token: string,
  menuCode: string,
  action: string,
): Promise<number> {
  const data = (await apiGet(request, token, '/api/roles/grant-options')) as { tree: GrantTreeMenuNode[] };
  const node = data.tree.find((item) => item.code === menuCode);
  if (!node) {
    throw new Error(`menu not found in grant tree: ${menuCode}`);
  }
  const child = node.children.find((item) => item.code === `menu:${node.id}:${action}`);
  if (!child) {
    throw new Error(`button not found in grant tree: ${menuCode}/${action}`);
  }
  return child.configId;
}

function roleGrantTreeNode(page: Page, testId: string): Locator {
  return page
    .getByTestId(testId)
    .locator('xpath=ancestor::div[contains(concat(" ", normalize-space(@class), " "), " el-tree-node ")][1]');
}

/** 角色权限树节点勾选状态：checked（全选）/ indeterminate（半选）/ unchecked（未选） */
export async function roleGrantNodeState(
  page: Page,
  testId: string,
): Promise<'checked' | 'indeterminate' | 'unchecked'> {
  const node = roleGrantTreeNode(page, testId);
  const nodeClass = (await node.getAttribute('class')) ?? '';
  if (/\bis-checked\b/.test(nodeClass)) {
    return 'checked';
  }
  const checkboxInput = node.locator('input[type="checkbox"]').first();
  const indeterminate = await checkboxInput.evaluate((el) => (el as HTMLInputElement).indeterminate);
  if (indeterminate) {
    return 'indeterminate';
  }
  const checkbox = node.locator('.el-checkbox').first();
  const checkboxClass = (await checkbox.getAttribute('class')) ?? '';
  if (/\bis-indeterminate\b/.test(checkboxClass)) {
    return 'indeterminate';
  }
  return 'unchecked';
}

/** 在角色权限树中勾选/取消节点（已是目标勾选状态则不点击；半选视为未全选） */
export async function setRoleGrantNodeChecked(page: Page, testId: string, checked: boolean): Promise<void> {
  const state = await roleGrantNodeState(page, testId);
  if ((state === 'checked') !== checked) {
    const checkbox = roleGrantTreeNode(page, testId).locator('.el-checkbox').first();
    await checkbox.click();
  }
  if (checked) {
    await expect.poll(() => roleGrantNodeState(page, testId)).toBe('checked');
  } else {
    await expect.poll(() => roleGrantNodeState(page, testId)).not.toBe('checked');
  }
}

export interface ApprovalFlowFixtureOptions {
  formName: string;
  /** 数据表名（用例内唯一；afterEach 软删表单清理） */
  tableName: string;
  flowName: string;
  /** 审批节点名称（默认「审批」） */
  nodeName?: string;
  /** 审批节点审批人 id 列表 */
  approverIds: number[];
  /** 表单字段（默认单个必填标题字段 title） */
  fields?: unknown[];
  /** 是否启用草稿（表单设置「启用草稿」，默认 false） */
  draftEnabled?: boolean;
  /** 审批节点是否启用审批备注（节点级开关，默认关） */
  commentEnabled?: boolean;
}

export interface ApprovalFlowFixture {
  formId: number;
  flowId: number;
  /** 提交一条业务记录（标题字段 title）发起审批，返回记录 id 与流程实例 id */
  submit: (title: string) => Promise<{ recordId: number; instanceId: number }>;
}

/** 审批待办夹具：创建「表单 + 单审批节点流程」，返回经 API 发起审批生成待办的方法 */
export async function createApprovalFlowFixture(
  request: APIRequestContext,
  token: string,
  options: ApprovalFlowFixtureOptions,
): Promise<ApprovalFlowFixture> {
  const form = (await apiPost(request, token, '/api/forms', {
    name: options.formName,
    tableName: options.tableName,
    fields: options.fields ?? [{ name: 'title', label: '标题', type: 'input', required: true }],
    ...(options.draftEnabled !== undefined ? { draftEnabled: options.draftEnabled } : {}),
  })) as { id: number };
  const nodeName = options.nodeName ?? '审批';
  const flow = (await apiPost(request, token, '/api/flows', {
    name: options.flowName,
    formId: form.id,
    definition: {
      version: 3,
      nodes: [
        { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
        {
          id: 'approve_1',
          type: 'approval',
          name: nodeName,
          x: 320,
          y: 160,
          approver: { type: 'user', userIds: options.approverIds },
          ...(options.commentEnabled === undefined ? {} : { commentEnabled: options.commentEnabled }),
        },
        { id: 'end', type: 'end', name: '结束', x: 540, y: 160 },
      ],
      edges: [
        { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
        { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'end', button: { name: '同意' } },
      ],
    },
  })) as { id: number };
  return {
    formId: form.id,
    flowId: flow.id,
    async submit(title: string) {
      const record = (await apiPost(request, token, `/api/forms/${form.id}/records`, { title })) as { id: number };
      const submitted = (await apiPost(request, token, '/api/flows/submit', {
        formId: form.id,
        recordId: record.id,
      })) as { instance: { id: number } };
      return { recordId: record.id, instanceId: submitted.instance.id };
    },
  };
}

/** 打开用户表单的选角色弹窗（内嵌角色表格）：点触发器 → 按名称勾选角色表格行 → 确定；prefix 为弹窗 testid 前缀 */
export async function pickRoleTableOptions(
  page: Page,
  trigger: Locator,
  roleNames: Array<string | RegExp>,
  prefix = 'user-role-picker',
): Promise<void> {
  await trigger.click();
  const dialog = page.getByTestId(`${prefix}-dialog`);
  await expect(dialog).toBeVisible();
  const table = dialog.getByTestId(`${prefix}-table`);
  for (const name of roleNames) {
    const row = table.locator('.el-table__body tbody tr').filter({ hasText: name }).first();
    await expect(row).toBeVisible();
    await row.locator('.el-table-column--selection .el-checkbox').click();
  }
  await page.getByTestId(`${prefix}-confirm`).click();
  await expect(dialog).toBeHidden();
}

/** 打开弹窗列表选择器（用户/角色等）：点触发器 → 依次点选选项 → 确定；prefix 为组件 testid 前缀 */
export async function pickDialogOptions(
  page: Page,
  trigger: Locator,
  prefix: string,
  optionTexts: Array<string | RegExp>,
): Promise<void> {
  await trigger.click();
  const dialog = page.getByTestId(`${prefix}-dialog`);
  await expect(dialog).toBeVisible();
  for (const text of optionTexts) {
    await dialog.locator(`[data-testid^="${prefix}-option-"]`).filter({ hasText: text }).first().click();
  }
  await page.getByTestId(`${prefix}-confirm`).click();
  await expect(dialog).toBeHidden();
}

/** 打开部门树弹窗选择器：点触发器 → 依次点选部门树节点 → 确定 */
export async function pickDeptDialogOptions(
  page: Page,
  trigger: Locator,
  prefix: string,
  deptNames: Array<string | RegExp>,
): Promise<void> {
  await trigger.click();
  const dialog = page.getByTestId(`${prefix}-dialog`);
  await expect(dialog).toBeVisible();
  for (const name of deptNames) {
    await dialog.locator('.dept-tree-row').filter({ hasText: name }).first().click();
  }
  await page.getByTestId(`${prefix}-confirm`).click();
  await expect(dialog).toBeHidden();
}

/** 等待桌面加载完成（加载遮罩消失） */
export async function waitDesktopReady(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/desktop$/);
  await expect(page.getByTestId('desktop')).toBeVisible();
  await expect(page.getByTestId('desktop-loading')).toHaveCount(0);
}

/** 打开流程设计窗口（需已登录 admin 或具有流程设计菜单权限的用户） */
export async function openFlowDesignWindow(page: Page): Promise<Locator> {
  await page.getByTestId('desktop-icon-flow-design').dblclick();
  const win = windowFor(page, 'flow-design');
  await expect(win).toBeVisible();
  await expect(win.getByTestId('flow-manage-page')).toBeVisible();
  return win;
}

/** 流程画布节点定位（按节点名称） */
export function flowNode(canvas: Locator, name: string): Locator {
  return canvas.locator(`[data-testid="flow-node"][data-node-name="${name}"]`);
}

/**
 * 通过节点锚点拖拽连线：从源节点第一个可见 `.lf-anchor`（LogicFlow 锚点圆圈）按住鼠标，
 * 分多步拖到目标节点 bbox 中心后松开（LogicFlow 按落点最近锚点完成连接）。
 * fromNode / toNode 可传节点 Locator 或节点名称（名称在 designWin 的 flow-canvas 内解析）。
 * 连线创建后自动选中（右侧可直接编辑审批按钮名称/图标与抄送），并校验画布连线数 +1。
 */
export async function connectFlowNodesByAnchor(
  designWin: Locator,
  fromNode: Locator | string,
  toNode: Locator | string,
): Promise<void> {
  const canvas = designWin.getByTestId('flow-canvas');
  const source = typeof fromNode === 'string' ? flowNode(canvas, fromNode) : fromNode;
  const target = typeof toNode === 'string' ? flowNode(canvas, toNode) : toNode;
  await expect(source).toBeVisible();
  await expect(target).toBeVisible();

  // 选中源节点使 LogicFlow 挂载其锚点（选中或悬停时渲染 .lf-anchor），避免拖拽移出节点后锚点卸载
  await source.click();
  const sourceAnchor = source.locator('.lf-anchor .lf-node-anchor').first();
  await expect(sourceAnchor).toBeVisible();

  const edgesBefore = await canvas.locator('.lf-edge').count();
  const fromBox = await sourceAnchor.boundingBox();
  const toBox = await target.boundingBox();
  if (!fromBox || !toBox) throw new Error('源锚点或目标节点不可见，无法拖拽连线');
  const startX = fromBox.x + fromBox.width / 2;
  const startY = fromBox.y + fromBox.height / 2;
  const endX = toBox.x + toBox.width / 2;
  const endY = toBox.y + toBox.height / 2;

  const page = designWin.page();
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 12, startY, { steps: 3 });
  await page.mouse.move(endX, endY, { steps: 12 });
  // 等待 Preact 提交拖拽终点 state 与规则缓存后再松开鼠标，避免落点判定使用滞后坐标
  await page.waitForTimeout(30);
  await page.mouse.up();
  await expect(canvas.locator('.lf-edge')).toHaveCount(edgesBefore + 1);
}

/** 在设计器中按节点名称锚点拖拽连接两个节点（连线创建后自动选中，可继续配置审批按钮名称/图标与抄送） */
export async function connectFlowNodes(designWin: Locator, fromName: string, toName: string): Promise<void> {
  await connectFlowNodesByAnchor(designWin, fromName, toName);
}

export type FlowAnchorSide = 'top' | 'right' | 'bottom' | 'left';

/** 节点主体图形（rect / circle）的屏幕包围盒：不包含选中后挂载的锚点圆圈 */
async function flowNodeShapeBox(node: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const shape = node.locator('rect, circle').first();
  await expect(shape).toBeVisible();
  const box = await shape.boundingBox();
  if (!box) throw new Error('流程节点图形不可见，无法计算锚点位置');
  return box;
}

/** 节点主体图形指定一侧锚点的屏幕坐标（上 / 右 / 下 / 左） */
export async function flowNodeAnchorPoint(node: Locator, side: FlowAnchorSide): Promise<{ x: number; y: number }> {
  const box = await flowNodeShapeBox(node);
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  switch (side) {
    case 'top':
      return { x: cx, y: box.y };
    case 'bottom':
      return { x: cx, y: box.y + box.height };
    case 'left':
      return { x: box.x, y: cy };
    default:
      return { x: box.x + box.width, y: cy };
  }
}

/**
 * 按指定锚点方向拖拽连线：从源节点 fromSide 侧锚点拖到目标节点 toSide 侧锚点（区别于按目标节点中心就近吸附）。
 * 源节点先选中以挂载锚点圆圈；目标侧坐标按节点主体图形几何计算。连线创建后校验画布连线数 +1。
 */
export async function connectFlowNodesByAnchorSide(
  designWin: Locator,
  fromNode: Locator | string,
  fromSide: FlowAnchorSide,
  toNode: Locator | string,
  toSide: FlowAnchorSide,
): Promise<void> {
  const canvas = designWin.getByTestId('flow-canvas');
  const source = typeof fromNode === 'string' ? flowNode(canvas, fromNode) : fromNode;
  const target = typeof toNode === 'string' ? flowNode(canvas, toNode) : toNode;
  await expect(source).toBeVisible();
  await expect(target).toBeVisible();

  await source.click();
  const expectedSource = await flowNodeAnchorPoint(source, fromSide);
  const anchors = source.locator('.lf-anchor .lf-node-anchor');
  await expect(anchors.first()).toBeVisible();
  let sourcePoint = expectedSource;
  let minDistance = Number.POSITIVE_INFINITY;
  const anchorCount = await anchors.count();
  for (let index = 0; index < anchorCount; index += 1) {
    const box = await anchors.nth(index).boundingBox();
    if (!box) continue;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    const distance = (cx - expectedSource.x) ** 2 + (cy - expectedSource.y) ** 2;
    if (distance < minDistance) {
      minDistance = distance;
      sourcePoint = { x: cx, y: cy };
    }
  }
  const targetPoint = await flowNodeAnchorPoint(target, toSide);
  const edgesBefore = await canvas.locator('.lf-edge').count();
  const page = designWin.page();
  await page.mouse.move(sourcePoint.x, sourcePoint.y);
  await page.mouse.down();
  await page.mouse.move(sourcePoint.x + 8, sourcePoint.y + 4, { steps: 3 });
  await page.mouse.move(targetPoint.x, targetPoint.y, { steps: 12 });
  await page.waitForTimeout(30);
  await page.mouse.up();
  await expect(canvas.locator('.lf-edge')).toHaveCount(edgesBefore + 1);
}

/** 在设计器中为刚创建（自动选中）的审批出线填写按钮名称并确认 */
export async function fillEdgeButtonName(designWin: Locator, buttonName: string): Promise<void> {
  await fillControl(designWin.getByTestId('flow-edge-button-name'), buttonName);
}

/** 点击表单设计器左侧调色板项将其添加到画布（避免拖拽落点不稳） */
export async function clickPaletteItem(designer: Locator, label: string): Promise<void> {
  const item = designer.locator('._fc-l-item').filter({ hasText: label }).first();
  await expect(item).toBeVisible();
  await item.click();
  await expect(designer.locator('._fc-m').first()).toBeVisible();
  await designer.page().waitForTimeout(200);
}

/** 按精确文案点击调色板项（避免包含关系误点，如「弹窗」误点「弹窗选择」） */
export async function clickPaletteExact(designer: Locator, label: string): Promise<void> {
  const item = designer
    .locator('._fc-l-item')
    .filter({ hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) })
    .first();
  await expect(item).toBeVisible();
  await item.click();
  await expect(designer.locator('._fc-m').first()).toBeVisible();
  await designer.page().waitForTimeout(200);
}

/** 切换原生表单设计器右侧面板到「表单配置」页签（原生基础 option + LingCraft 表单级配置） */
export async function openDesignerFormConfig(designer: Locator): Promise<void> {
  await designer.locator('._fc-r-tab').filter({ hasText: '表单配置' }).click();
}

/** 通过左侧「大纲」树按组件标题选中组件（右侧配置面板切换为该组件属性） */
export async function selectDesignerOutlineItem(designer: Locator, label: string): Promise<void> {
  await designer.locator('._fc-l-tab').filter({ hasText: '大纲' }).click();
  await designer.locator('._fc-tree-node').filter({ hasText: label }).first().click();
}

/** 点击原生表单设计器工具栏按钮（保存 / 预览 / 清空） */
export async function clickDesignerToolbar(designer: Locator, label: string): Promise<void> {
  await designer.locator('._fc-m-tools').getByRole('button', { name: label, exact: false }).first().click();
}

/** 打开表单设计器并新建表单（填写表单名称/可选表名），返回设计器容器 */
export async function openDesignerForNewForm(page: Page, name: string, tableName?: string): Promise<Locator> {
  await page.getByTestId('desktop-icon-form-design').dblclick();
  const designWin = windowFor(page, 'form-design');
  await expect(designWin).toBeVisible();
  await designWin.getByTestId('window-maximize').click();
  await designWin.getByTestId('form-create-btn').click();
  const designer = designWin.getByTestId('form-designer');
  await expect(designer).toBeVisible();
  await designer.getByTestId('designer-form-name').fill(name);
  if (tableName) {
    await designer.getByTestId('designer-table-name').fill(tableName);
  }
  return designer;
}

/** 打开指定 id 的表单菜单并等待运行时表单渲染，返回运行时窗口（最大化） */
export async function openRuntimeMenu(page: Page, menuId: number): Promise<Locator> {
  await page.goto('/desktop');
  const menuIcon = page.locator(`.desktop-icon[data-menu-id="${menuId}"]`);
  await expect(menuIcon).toBeVisible();
  // dispatchEvent 绕过重载后恢复的已打开窗口对桌面图标的遮挡
  await menuIcon.dispatchEvent('dblclick');
  const runtimeWin = page.locator(`[data-testid="window"][data-menu-id="${menuId}"]`);
  await expect(runtimeWin.getByTestId('form-runtime-view')).toBeVisible();
  await runtimeWin.getByTestId('window-maximize').click();
  return runtimeWin;
}

/** 打开设置窗口（dispatchEvent 绕过最大化窗口对桌面图标的遮挡） */
export async function openSettingsWindow(page: Page): Promise<Locator> {
  await page.getByTestId('desktop-icon-settings').dispatchEvent('dblclick');
  const win = windowFor(page, 'settings');
  await expect(win).toBeVisible();
  return win;
}

/** 全局消息提示定位（Element Plus ElMessage 挂在 body 下） */
export function toastOf(page: Page, text: string): Locator {
  return page.locator('.el-message').filter({ hasText: text }).last();
}

/** 表单运行时错误通知定位（Element Plus ElNotification 挂在 body 下，标题固定「操作失败」，正文为错误文案） */
export function errorNotificationOf(page: Page, text: string): Locator {
  return page
    .locator('.el-notification')
    .filter({ has: page.locator('.el-notification__title', { hasText: '操作失败' }) })
    .filter({ hasText: text })
    .last();
}

/** 运行时表单项定位（form-create 渲染的 el-form-item，包含指定字段的控件） */
export function runtimeFormItem(runtimeWin: Locator, field: string): Locator {
  return runtimeWin.locator(`.el-form-item:has([data-testid="runtime-field-${field}"])`);
}

function escapeRegExpText(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 全局用户选择触发器（UserPickerTrigger，票 #77 替代 RemoteUserSelect 内联下拉）：
 * 点触发器打开共壳弹窗 → 依次搜索姓名并点选候选行 → 确定回传。
 * prefix 由触发器 data-testid 推导（弹窗前缀为 `${testid}-picker`）；multiple=true 时逐个搜索加选。
 */
export async function pickRemoteUserSelect(
  page: Page,
  trigger: Locator,
  names: Array<string | RegExp>,
  options: { multiple?: boolean } = {},
): Promise<void> {
  const testid = (await trigger.getAttribute('data-testid')) ?? 'user-picker-trigger';
  const prefix = `${testid}-picker`;
  await trigger.click();
  const dialog = page.getByTestId(`${prefix}-dialog`);
  await expect(dialog).toBeVisible();
  const searchInput = dialog.getByTestId(`${prefix}-search`);
  for (const name of names) {
    if (typeof name === 'string') {
      const responsePromise = page.waitForResponse(
        (response) =>
          response.url().includes('/api/users/search') &&
          response.url().includes('keyword=') &&
          response.status() === 200,
      );
      await searchInput.fill(name);
      await responsePromise;
    }
    const matcher = typeof name === 'string' ? new RegExp(`^${escapeRegExpText(name)}$`) : name;
    const row = dialog
      .locator(`[data-testid^="${prefix}-option-"]`)
      .filter({ has: page.locator('.picker-option-name', { hasText: matcher }) })
      .first();
    await expect(row).toBeVisible();
    await row.click();
    if (!options.multiple) break;
  }
  await page.getByTestId(`${prefix}-confirm`).click();
  await expect(dialog).toBeHidden();
}

/**
 * 远程分页用户选择弹窗（UserPickerDialog 远程模式）选择：
 * 依次在搜索框输入姓名 → 等当次 /api/users/search 响应 → 点精确匹配姓名的候选行 → 确定。
 */
export async function pickRemoteUserDialogOptions(
  page: Page,
  trigger: Locator,
  prefix: string,
  names: string[],
): Promise<void> {
  await trigger.click();
  const dialog = page.getByTestId(`${prefix}-dialog`);
  await expect(dialog).toBeVisible();
  const searchInput = dialog.getByTestId(`${prefix}-search`);
  for (const name of names) {
    const responsePromise = page.waitForResponse(
      (response) =>
        response.url().includes('/api/users/search') &&
        response.url().includes('keyword=') &&
        response.status() === 200,
    );
    await searchInput.fill(name);
    await responsePromise;
    const row = dialog
      .locator(`[data-testid^="${prefix}-option-"]`)
      .filter({ has: page.locator('.picker-option-name', { hasText: new RegExp(`^${escapeRegExpText(name)}$`) }) })
      .first();
    await expect(row).toBeVisible();
    await row.click();
  }
  await page.getByTestId(`${prefix}-confirm`).click();
  await expect(dialog).toBeHidden();
}

/** 读取 el-table 某列表头（按列标题文本定位）的渲染宽度（px），用于列宽拖拽/持久化断言 */
export async function tableColumnWidth(table: Locator, headerText: string): Promise<number> {
  const th = table.locator('.el-table__header th').filter({ hasText: headerText }).first();
  await expect(th).toBeVisible();
  const box = await th.boundingBox();
  if (!box) {
    throw new Error(`table header "${headerText}" has no bounding box`);
  }
  return box.width;
}

/**
 * 拖拽 el-table 某列表头右边缘改变列宽（border 表格支持表头拖拽）。
 * 注意：el-table 默认不允许拖拽最后一列，目标列须非末列（如视图运行时末列为操作列/状态列）。
 */
export async function resizeTableColumn(page: Page, table: Locator, headerText: string, dx: number): Promise<void> {
  const th = table.locator('.el-table__header th').filter({ hasText: headerText }).first();
  await expect(th).toBeVisible();
  // 表头布局未稳定或热区未命中时拖拽会静默无效（共享大库下接口慢更易暴露），重试并校验宽度确实变化
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const before = await tableColumnWidth(table, headerText);
    const box = await th.boundingBox();
    if (!box) {
      throw new Error(`table header "${headerText}" has no bounding box`);
    }
    // 表头右边缘 8px 内为拖拽热区（element-plus table-header event-helper）
    const startX = box.x + box.width - 3;
    const startY = box.y + box.height / 2;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + dx, startY, { steps: 12 });
    await page.mouse.up();
    const after = await tableColumnWidth(table, headerText);
    if (Math.abs(after - before) >= Math.abs(dx) * 0.5) {
      return;
    }
  }
  throw new Error(`table header "${headerText}" did not resize after 3 attempts`);
}

/** 计算 rgb/rgba 字符串的相对亮度（0-255），用于断言深/浅主题表面明暗 */
export function luminance(color: string): number {
  const channels = (color.match(/[\d.]+/g) ?? ['0', '0', '0']).slice(0, 3).map(Number);
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

/** 读取指定选择器首个元素的渲染背景色（rgb/rgba 字符串），用于主题表面色断言 */
export async function elementBackground(page: Page, selector: string): Promise<string> {
  return page
    .locator(selector)
    .first()
    .evaluate((el) => getComputedStyle(el).backgroundColor);
}

/** 读取 CSS 令牌（如 `--lc-surface-raised`）在文档根的解析色值：挂临时探针元素后取计算背景色 */
export async function readTokenColor(page: Page, token: string): Promise<string> {
  return page.evaluate((name) => {
    const probe = document.createElement('div');
    probe.style.display = 'none';
    probe.style.backgroundColor = `var(${name})`;
    document.documentElement.appendChild(probe);
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  }, token);
}
