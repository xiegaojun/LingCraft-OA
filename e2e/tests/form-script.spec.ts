import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiGetList,
  apiPost,
  cleanupTestData,
  clickPaletteItem,
  createUserWithPermissions,
  fillRight,
  loginAs,
  loginAsAdmin,
  menuIdByCode,
  rightItem,
  windowFor,
} from '../helpers';

/** 表单脚本/按钮业务组件用例后清理：自定义按钮 → 菜单 → 视图 → 表单软删 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { buttons: true, menus: true, views: true, forms: true });
});

function toastOf(page: Page, text: string): Locator {
  return page.locator('.el-message').filter({ hasText: text }).last();
}

/** 表单设计器右侧选择类配置项：点击下拉并选择匹配选项 */
async function pickRightOption(page: Page, designer: Locator, label: string, optionText: string): Promise<void> {
  const select = rightItem(designer, label).locator('.el-select').first();
  await expect(select).toBeVisible();
  await select.click();
  await page.locator('.el-select-dropdown__item:visible', { hasText: optionText }).first().click();
  await page.waitForTimeout(200);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(120);
}

interface LayoutNode {
  type: string;
  name?: string;
  buttonId?: number;
  label?: string;
  icon?: string;
  buttonStyle?: string;
  position?: string;
  events?: Record<string, string>;
  children?: LayoutNode[];
  cells?: LayoutNode[][];
  tabs?: Array<{ label: string; children: LayoutNode[] }>;
}

function flattenLayout(nodes: LayoutNode[]): LayoutNode[] {
  const result: LayoutNode[] = [];
  for (const node of nodes) {
    result.push(node);
    for (const child of node.children ?? []) {
      result.push(...flattenLayout([child]));
    }
    for (const cell of node.cells ?? []) {
      result.push(...flattenLayout(cell));
    }
    for (const tab of node.tabs ?? []) {
      result.push(...flattenLayout(tab.children));
    }
  }
  return result;
}

test.describe('表单脚本执行器：按钮业务组件、组件事件与自定义按钮动作 API（Seam B）', () => {
  test('设计器按钮组件/事件配置与语法校验 → 运行时自定义按钮读写值/提交/调用 API/提示、标准按钮与事件脚本', async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000);
    const { token } = await adminSession(request);

    const catalog = (await apiGet(request, token, '/api/buttons/catalog')) as {
      buttons: Array<{ id: number; name: string; code: string }>;
    };
    const saveDraftButton = catalog.buttons.find((button) => button.code === 'action:saveDraft')!;
    expect(saveDraftButton).toBeTruthy();

    const printButton = (await apiPost(request, token, '/api/buttons', {
      name: '打印单据',
      code: 'order:print',
      type: 'custom',
      category: 'form',
      position: 'formInline',
      icon: 'Printer',
      visible: true,
      sort: 50,
      script: [
        'const all = api.getValues();',
        "const me = await api.callApi('/api/auth/me');",
        "api.setValue('note', '脚本处理:' + all.title + ':' + me.username + ':' + ctx.user.username);",
        "api.message('脚本提示 ' + api.getValue('title'));",
        'const saved = await api.submit();',
        "api.message('提交成功 ' + saved.id);",
      ].join('\n'),
    })) as { id: number };
    const boomButton = (await apiPost(request, token, '/api/buttons', {
      name: '出错按钮',
      code: 'order:boom',
      type: 'custom',
      category: 'form',
      position: 'formInline',
      icon: 'Warning',
      visible: true,
      sort: 60,
      script: "throw new Error('脚本运行出错啦');",
    })) as { id: number };

    await loginAsAdmin(page);

    // ---------- 1. 表单设计器：字段 + 按钮业务组件 + 组件事件 ----------
    await page.getByTestId('desktop-icon-form-design').dblclick();
    const designWin = windowFor(page, 'form-design');
    await expect(designWin.getByTestId('form-manage-page')).toBeVisible();
    await designWin.getByTestId('window-maximize').click();
    await designWin.getByTestId('form-create-btn').click();
    const designer = designWin.getByTestId('form-designer');
    await expect(designer).toBeVisible();
    await designer.getByTestId('designer-form-name').fill('脚本表单');
    await designer.getByTestId('designer-table-name').fill('e2e_script_form');

    // 调色板含「按钮」业务组件，事件面板提示脚本在用户浏览器中执行
    const paletteLabels = await designer.locator('._fc-l-item').allInnerTexts();
    expect(paletteLabels).toContain('按钮');
    await expect(designer.getByTestId('designer-events')).toContainText('脚本在用户浏览器中执行');

    // 两个文本字段
    await clickPaletteItem(designer, '单行文本');
    await fillRight(designer, '字段 ID', 'title');
    await fillRight(designer, '字段名称', '标题');
    await clickPaletteItem(designer, '单行文本');
    await fillRight(designer, '字段 ID', 'note');
    await fillRight(designer, '字段名称', '备注');

    // 按钮业务组件 1：从按钮目录选择自定义按钮，配置本地名称/图标/样式/内联位置
    await clickPaletteItem(designer, '按钮');
    await pickRightOption(page, designer, '选择按钮', '打印单据');
    await fillRight(designer, '按钮名称', '执行脚本');
    await fillRight(designer, '按钮图标', 'Printer');
    await pickRightOption(page, designer, '按钮样式', '主要');

    // 按钮业务组件 2：自定义出错按钮
    await clickPaletteItem(designer, '按钮');
    await pickRightOption(page, designer, '选择按钮', '出错按钮');
    await fillRight(designer, '按钮名称', '出错按钮');

    // 按钮业务组件 3：标准按钮（保存草稿）+ 表单底部位置 + 点击事件脚本
    await clickPaletteItem(designer, '按钮');
    await pickRightOption(page, designer, '选择按钮', '保存草稿');
    await fillRight(designer, '按钮名称', '存草稿');
    await pickRightOption(page, designer, '按钮位置', '表单底部');
    await fillRight(designer, '点击事件脚本', "api.message('点击事件已执行');");

    // 组件事件：同步组件列表 → 填字段 change 脚本
    await designer.getByTestId('designer-events-sync').click();
    await expect(designer.getByTestId('designer-event-row-title')).toBeVisible();
    await expect(designer.getByTestId('designer-event-row-note')).toBeVisible();

    // 语法错误保存被拒（服务端语法编译校验，不执行）
    await designer.getByTestId('designer-event-change-title').fill('if (');
    await designer.getByTestId('designer-save').click();
    await expect(designer.getByTestId('designer-error')).toBeVisible();
    await expect(designer.getByTestId('designer-error')).toContainText('字段「标题」事件「change」脚本语法错误');
    await expect(designer).toBeVisible();

    // 修正为合法脚本后保存成功
    await designer
      .getByTestId('designer-event-change-title')
      .fill("api.setValue('note', '变更事件:' + api.getValue('title'));");
    await designer.getByTestId('designer-save').click();
    await expect(designWin.getByTestId('form-table')).toBeVisible();
    const savedRow = designWin
      .getByTestId('form-table')
      .locator('.el-table__body tbody tr')
      .filter({ hasText: '脚本表单' });
    await expect(savedRow).toHaveCount(1);

    // 后端持久化：按钮布局节点（本地名称/图标/样式/位置/事件）与字段事件脚本
    const forms = await apiGetList<{
      id: number;
      name: string;
      fields: Array<{ name: string; events?: Record<string, string> }>;
      layout: LayoutNode[];
    }>(request, token, '/api/forms');
    const savedForm = forms.find((form) => form.name === '脚本表单')!;
    expect(savedForm).toBeTruthy();
    expect(savedForm.fields.find((field) => field.name === 'title')?.events).toEqual({
      change: "api.setValue('note', '变更事件:' + api.getValue('title'));",
    });
    const nodes = flattenLayout(savedForm.layout);
    expect(nodes.find((node) => node.type === 'button' && node.buttonId === printButton.id)).toEqual({
      type: 'button',
      buttonId: printButton.id,
      label: '执行脚本',
      icon: 'Printer',
      buttonStyle: 'primary',
      position: 'formInline',
    });
    expect(nodes.find((node) => node.type === 'button' && node.buttonId === boomButton.id)).toMatchObject({
      label: '出错按钮',
      position: 'formInline',
    });
    expect(nodes.find((node) => node.type === 'button' && node.buttonId === saveDraftButton.id)).toEqual({
      type: 'button',
      buttonId: saveDraftButton.id,
      label: '存草稿',
      icon: '',
      buttonStyle: 'default',
      position: 'formFooter',
      events: { click: "api.message('点击事件已执行');" },
    });

    // ---------- 2. 创建表单菜单并打开运行时窗口 ----------
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '脚本表单菜单',
      icon: '🧾',
      sort: 31,
      contentType: 'form',
      target: String(savedForm.id),
    })) as { id: number };
    await designWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);
    await page.goto('/desktop');
    const menuIcon = page.locator(`.desktop-icon[data-menu-id="${menu.id}"]`);
    await expect(menuIcon).toBeVisible();
    await menuIcon.dblclick();
    const runtimeWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(runtimeWin.getByTestId('form-runtime-view')).toBeVisible();
    await runtimeWin.getByTestId('window-maximize').click();
    await expect(runtimeWin.getByTestId('runtime-form-name')).toHaveText('脚本表单');

    // 按钮业务组件渲染：内联按钮（本地名称/样式）与表单位置的表单底部标准按钮
    const printButtonEl = runtimeWin.getByTestId('runtime-button-order:print');
    await expect(printButtonEl).toBeVisible();
    await expect(printButtonEl).toContainText('执行脚本');
    await expect(printButtonEl).toHaveClass(/el-button--primary/);
    await expect(runtimeWin.getByTestId('runtime-button-order:boom')).toContainText('出错按钮');
    const draftButtonEl = runtimeWin.getByTestId('runtime-button-action:saveDraft');
    await expect(draftButtonEl).toBeVisible();
    await expect(draftButtonEl).toContainText('存草稿');

    // 运行时错误被捕获并提示，不阻塞其它功能
    await runtimeWin.getByTestId('runtime-button-order:boom').click();
    const boomToast = toastOf(page, '脚本运行出错啦');
    await expect(boomToast).toBeVisible();
    await expect(boomToast).toContainText('执行失败');
    await expect(runtimeWin.getByTestId('runtime-mode')).toHaveText('新增记录');

    // 自定义按钮执行脚本：读写表单值 → 调用 API（带认证）→ 提示 → 提交保存
    await runtimeWin.getByTestId('runtime-field-title').fill('脚本按钮测试');
    await runtimeWin.getByTestId('runtime-button-order:print').click();
    await expect(toastOf(page, '脚本提示 脚本按钮测试')).toBeVisible();
    await expect(toastOf(page, '提交成功')).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-mode')).toHaveText('编辑记录');
    await expect(runtimeWin.getByTestId('runtime-field-note')).toHaveValue('脚本处理:脚本按钮测试:admin:admin');
    interface RecordBody {
      id: number;
      title: string;
      note: string;
    }
    let records = (await apiGet(request, token, `/api/forms/${savedForm.id}/records`)) as {
      list: RecordBody[];
      total: number;
    };
    expect(records.total).toBe(1);
    expect(records.list[0]).toMatchObject({
      title: '脚本按钮测试',
      note: '脚本处理:脚本按钮测试:admin:admin',
    });
    const savedRecordId = records.list[0].id;

    // 标准按钮（保存草稿）：走内置语义并触发节点点击事件脚本
    await runtimeWin.getByTestId('runtime-button-action:saveDraft').click();
    await expect(toastOf(page, '点击事件已执行')).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toContainText('草稿已保存');
    records = (await apiGet(request, token, `/api/forms/${savedForm.id}/records`)) as {
      list: RecordBody[];
      total: number;
    };
    expect(records.total).toBe(1);
    expect(records.list[0].id).toBe(savedRecordId);

    // 字段 change 组件事件：值变更后通过同一执行器调用 api.setValue 写入其它字段
    await runtimeWin.getByTestId('runtime-field-title').fill('变更触发');
    await runtimeWin.getByTestId('runtime-field-title').press('Tab');
    await expect(runtimeWin.getByTestId('runtime-field-note')).toHaveValue('变更事件:变更触发');
  });

  test('脚本 api.openForm(target) 跨表单：入口菜单按目标表单解析（有目标表单菜单可保存，无可用菜单 403）', async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000);
    const { token } = await adminSession(request);
    // 目标表单 B（用户可访问其表单菜单）与目标表单 C（用户没有任何可用菜单）
    const targetForm = (await apiPost(request, token, '/api/forms', {
      name: '跨表单目标单',
      tableName: 'e2e_cross_target',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    })) as { id: number };
    const hiddenForm = (await apiPost(request, token, '/api/forms', {
      name: '跨表单无菜单单',
      tableName: 'e2e_cross_hidden',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    })) as { id: number };
    const targetMenu = (await apiPost(request, token, '/api/menus', {
      name: '目标单菜单',
      icon: '🎯',
      sort: 251,
      contentType: 'form',
      target: String(targetForm.id),
    })) as { id: number };
    // 宿主表单 A：自定义按钮脚本调用 api.openForm(目标表单 id)
    const openTargetButton = (await apiPost(request, token, '/api/buttons', {
      name: '打开目标单',
      code: 'cross:openTarget',
      type: 'custom',
      category: 'form',
      position: 'formInline',
      icon: 'Plus',
      visible: true,
      sort: 71,
      script: `api.openForm(${targetForm.id});`,
    })) as { id: number };
    const openHiddenButton = (await apiPost(request, token, '/api/buttons', {
      name: '打开无菜单单',
      code: 'cross:openHidden',
      type: 'custom',
      category: 'form',
      position: 'formInline',
      icon: 'Plus',
      visible: true,
      sort: 72,
      script: `api.openForm(${hiddenForm.id});`,
    })) as { id: number };
    const hostForm = (await apiPost(request, token, '/api/forms', {
      name: '跨表单宿主单',
      tableName: 'e2e_cross_host',
      fields: [{ name: 'title', label: '标题', type: 'input' }],
      layout: [
        { type: 'field', name: 'title' },
        {
          type: 'button',
          buttonId: openTargetButton.id,
          label: '打开目标单',
          buttonStyle: 'default',
          position: 'formInline',
        },
        {
          type: 'button',
          buttonId: openHiddenButton.id,
          label: '打开无菜单单',
          buttonStyle: 'default',
          position: 'formInline',
        },
      ],
    })) as { id: number };
    const hostMenu = (await apiPost(request, token, '/api/menus', {
      name: '宿主单菜单',
      icon: '🧩',
      sort: 250,
      contentType: 'form',
      target: String(hostForm.id),
      buttonConfigs: [
        { buttonId: openTargetButton.id, visible: true, sort: 1 },
        { buttonId: openHiddenButton.id, visible: true, sort: 2 },
      ],
    })) as { id: number };
    const hostConfigs = (await apiGet(request, token, `/api/menus/${hostMenu.id}/button-configs`)) as {
      configs: Array<{ id: number; buttonId: number }>;
    };
    // form-design 菜单仅用于读取目标表单定义（不构成写记录入口菜单）
    const formDesignMenuId = await menuIdByCode(request, token, 'form-design');
    const member = await createUserWithPermissions(request, token, {
      username: 'cross_member',
      name: '跨表单成员',
      password: 'cross_member-pass',
      roleName: 'cross-member-role',
      menuIds: [hostMenu.id, targetMenu.id, formDesignMenuId],
      buttonConfigIds: hostConfigs.configs.map((config) => config.id),
    });

    await loginAs(page, member.username, member.password);
    await page.locator(`[data-testid="desktop-icon-menu-${hostMenu.id}"]`).dblclick();
    const hostWin = windowFor(page, `menu-${hostMenu.id}`);
    await expect(hostWin.getByTestId('form-runtime-view')).toBeVisible();
    await expect(hostWin.getByTestId('runtime-form-name')).toHaveText('跨表单宿主单');

    // 1) 目标表单有该用户可访问的表单菜单：入口菜单解析为目标表单菜单，非管理员保存成功
    await hostWin.getByTestId('runtime-button-cross:openTarget').click();
    await expect(hostWin.getByTestId('window-tab')).toHaveCount(1);
    const targetPanel = hostWin.locator('.app-window-tab-panel:visible');
    await expect(targetPanel.getByTestId('runtime-form-name')).toHaveText('跨表单目标单');
    await expect(targetPanel.getByTestId('runtime-mode')).toHaveText('新增记录');
    await targetPanel.getByTestId('runtime-field-title').fill('跨表单保存');
    await targetPanel.getByTestId('runtime-submit').click();
    // 保存成功后子标签自动关闭回到宿主表单
    await expect(hostWin.getByTestId('window-tab')).toHaveCount(0);
    await expect(hostWin.locator('.app-window-tab-panel:visible').getByTestId('runtime-form-name')).toHaveText(
      '跨表单宿主单',
    );
    const targetRecords = (await apiGet(request, token, `/api/forms/${targetForm.id}/records`)) as {
      list: Array<{ title: string }>;
      total: number;
    };
    expect(targetRecords.total).toBe(1);
    expect(targetRecords.list[0].title).toBe('跨表单保存');

    // 2) 目标表单没有任何该用户可用的入口菜单（仅能读表单定义）：permissionMenuId 传 null，保存由服务端按权限拒绝（403）
    await hostWin.getByTestId('runtime-button-cross:openHidden').click();
    await expect(hostWin.getByTestId('window-tab')).toHaveCount(1);
    const hiddenPanel = hostWin.locator('.app-window-tab-panel:visible');
    await expect(hiddenPanel.getByTestId('runtime-form-name')).toHaveText('跨表单无菜单单');
    await hiddenPanel.getByTestId('runtime-field-title').fill('无权限保存');
    await hiddenPanel.getByTestId('runtime-submit').click();
    await expect(hiddenPanel.getByTestId('runtime-form-error')).toContainText('无权限执行该操作');
    const hiddenRecords = (await apiGet(request, token, `/api/forms/${hiddenForm.id}/records`)) as { total: number };
    expect(hiddenRecords.total).toBe(0);
  });

  test('脚本 api.openView(target, params)：按窗口参数打开视图并直接进入指定记录的编辑/只读查看', async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000);
    const { token } = await adminSession(request);
    const targetForm = (await apiPost(request, token, '/api/forms', {
      name: '视图跳转目标单',
      tableName: 'e2e_openview_target',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    })) as { id: number };
    const record = (await apiPost(request, token, `/api/forms/${targetForm.id}/records`, {
      title: '待编辑记录',
    })) as { id: number };
    const view = (await apiPost(request, token, '/api/views', {
      name: '视图跳转台账',
      formId: targetForm.id,
    })) as { id: number };
    const viewMenu = (await apiPost(request, token, '/api/menus', {
      name: '视图跳转菜单',
      icon: '📋',
      sort: 253,
      contentType: 'view',
      target: view.id,
    })) as { id: number };
    const openEditButton = (await apiPost(request, token, '/api/buttons', {
      name: '打开记录编辑',
      code: 'openview:edit',
      type: 'custom',
      category: 'form',
      position: 'formInline',
      icon: 'Edit',
      visible: true,
      sort: 81,
      script: `api.openView(${view.id}, { recordId: ${record.id} });`,
    })) as { id: number };
    const openReadButton = (await apiPost(request, token, '/api/buttons', {
      name: '打开记录查看',
      code: 'openview:read',
      type: 'custom',
      category: 'form',
      position: 'formInline',
      icon: 'View',
      visible: true,
      sort: 82,
      script: `api.openView(${view.id}, { recordId: ${record.id}, readOnly: true });`,
    })) as { id: number };
    const hostForm = (await apiPost(request, token, '/api/forms', {
      name: '视图跳转宿主单',
      tableName: 'e2e_openview_host',
      fields: [{ name: 'title', label: '标题', type: 'input' }],
      layout: [
        { type: 'field', name: 'title' },
        {
          type: 'button',
          buttonId: openEditButton.id,
          label: '打开记录编辑',
          buttonStyle: 'default',
          position: 'formInline',
        },
        {
          type: 'button',
          buttonId: openReadButton.id,
          label: '打开记录查看',
          buttonStyle: 'default',
          position: 'formInline',
        },
      ],
    })) as { id: number };
    const hostMenu = (await apiPost(request, token, '/api/menus', {
      name: '视图跳转宿主菜单',
      icon: '🧩',
      sort: 252,
      contentType: 'form',
      target: String(hostForm.id),
    })) as { id: number };

    await loginAsAdmin(page);
    await page.locator(`.desktop-icon[data-menu-id="${hostMenu.id}"]`).dblclick();
    const hostWin = page.locator(`[data-testid="window"][data-menu-id="${hostMenu.id}"]`);
    await expect(hostWin.getByTestId('form-runtime-view')).toBeVisible();

    // 1) recordId：打开目标视图窗口并直接进入该记录的编辑子标签（回填并可保存）
    await hostWin.getByTestId('runtime-button-openview:edit').click();
    const viewWin = page.locator(`[data-testid="window"][data-menu-id="${viewMenu.id}"]`);
    await expect(viewWin.getByTestId('view-runtime-view')).toBeVisible();
    await expect(viewWin.getByTestId('window-tab')).toHaveCount(1);
    await expect(viewWin.getByTestId('window-tab')).toHaveAttribute('data-tab-kind', 'form');
    const editPanel = viewWin.locator('.app-window-tab-panel:visible');
    await expect(editPanel.getByTestId('runtime-mode')).toHaveText('编辑记录');
    await expect(editPanel.getByTestId('runtime-record-id')).toContainText(`记录 ID：${record.id}`);
    await expect(editPanel.getByTestId('runtime-field-title')).toHaveValue('待编辑记录');
    await editPanel.getByTestId('runtime-field-title').fill('已编辑记录');
    await editPanel.getByTestId('runtime-submit').click();
    // 保存成功后子标签自动关闭（回到视图列表）
    await expect(viewWin.getByTestId('window-tab')).toHaveCount(0);
    const updated = (await apiGet(request, token, `/api/forms/${targetForm.id}/records/${record.id}`)) as {
      title: string;
    };
    expect(updated.title).toBe('已编辑记录');
    await viewWin.getByTestId('window-close').click();
    await expect(viewWin).toHaveCount(0);

    // 2) recordId + readOnly：只读查看该记录（隐藏保存/提交按钮，字段禁用）
    await hostWin.getByTestId('runtime-button-openview:read').click();
    await expect(viewWin.getByTestId('view-runtime-view')).toBeVisible();
    await expect(viewWin.getByTestId('window-tab')).toHaveCount(1);
    const readPanel = viewWin.locator('.app-window-tab-panel:visible');
    await expect(readPanel.getByTestId('runtime-mode')).toHaveText('查看记录');
    await expect(readPanel.getByTestId('runtime-field-title')).toHaveValue('已编辑记录');
    await expect(readPanel.getByTestId('runtime-field-title')).toBeDisabled();
    await expect(readPanel.getByTestId('runtime-submit')).toHaveCount(0);
  });
});
