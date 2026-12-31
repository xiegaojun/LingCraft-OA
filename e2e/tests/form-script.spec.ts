import { expect, test } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiGetList,
  apiPost,
  buttonDefinitionByCode,
  cleanupTestData,
  clickDesignerToolbar,
  clickPaletteExact,
  createUserWithPermissions,
  errorNotificationOf,
  fillControl,
  fillRight,
  loginAs,
  loginAsAdmin,
  loginToken,
  menuIdByCode,
  openDesignerForNewForm,
  openDesignerFormConfig,
  openRuntimeMenu,
  toastOf,
  windowFor,
} from '../helpers';

/** 表单脚本/按钮业务组件用例后清理：用户与角色（跨表单 openForm 用例）→ 菜单 → 视图 → 表单软删 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, roles: true, buttons: true, menus: true, views: true, forms: true });
});

test.describe('表单脚本执行器：按钮业务组件、组件事件与动作 API（Seam B）', () => {
  test('rule 脚本校验与运行时字段事件/按钮业务组件动作 API（Seam B）', async ({ page, request }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);

    // 服务端语法编译校验：非法 $FNX: 脚本保存返回 400（不执行）
    const badSave = await request.post('/api/forms', {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        name: '非法脚本表单',
        rule: [{ type: 'input', field: 'title', title: '标题', on: { change: '$FNX:if (' } }],
      },
    });
    expect(badSave.status()).toBe(400);
    expect(await badSave.text()).toContain('脚本语法错误');

    const catalog = (await apiGet(request, token, '/api/buttons/catalog')) as {
      buttons: Array<{ id: number; name: string; code: string }>;
    };
    const saveButton = catalog.buttons.find((button) => button.code === 'action:save')!;
    const saveDraftButton = catalog.buttons.find((button) => button.code === 'action:saveDraft')!;
    expect(saveButton).toBeTruthy();
    expect(saveDraftButton).toBeTruthy();

    const changeScript = [
      'return (async () => {',
      'const api = $inject.api;',
      'const ctx = $inject.ctx;',
      'const all = api.getValues();',
      "const me = await api.callApi('/api/auth/me');",
      "api.setValue('note', '脚本处理:' + all.title + ':' + me.username + ':' + ctx.user.username);",
      "api.message('脚本提示 ' + api.getValue('title'));",
      '})();',
    ].join('\n');
    const inlineClickScript = [
      'return (async () => {',
      'const api = $inject.api;',
      "const me = await api.callApi('/api/auth/me');",
      "api.setValue('note', '按钮处理:' + api.getValue('title') + ':' + me.username);",
      'const saved = await api.submit();',
      "api.message('提交成功 ' + saved.id);",
      '})();',
    ].join('\n');

    const created = (await apiPost(request, token, '/api/forms', {
      name: '脚本表单',
      tableName: 'e2e_script_form',
      rule: [
        {
          type: 'input',
          _fc_drag_tag: 'input',
          field: 'title',
          title: '标题',
          on: { change: `$FNX:${changeScript}` },
        },
        { type: 'input', _fc_drag_tag: 'input', field: 'note', title: '备注' },
        {
          type: 'lcButton',
          _fc_drag_tag: 'lcButton',
          props: {
            buttonId: saveButton.id,
            label: '执行保存',
            icon: 'Printer',
            buttonStyle: 'primary',
            position: 'formInline',
          },
          on: { click: `$FNX:${inlineClickScript}` },
        },
        {
          type: 'lcButton',
          _fc_drag_tag: 'lcButton',
          props: {
            buttonId: saveDraftButton.id,
            label: '存草稿',
            icon: '',
            buttonStyle: 'default',
            position: 'formFooter',
          },
          on: { click: "$FNX:throw new Error('脚本运行出错啦');" },
        },
      ],
    })) as { id: number };
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '脚本表单菜单',
      icon: '🧾',
      sort: 31,
      contentType: 'form',
      target: String(created.id),
    })) as { id: number };

    await loginAsAdmin(page);
    const runtimeWin = await openRuntimeMenu(page, menu.id);
    await expect(runtimeWin.getByTestId('runtime-form-name')).toHaveText('脚本表单');

    // 按钮业务组件渲染：内联按钮（本地名称/样式）与表单底部标准按钮
    const inlineButton = runtimeWin.getByTestId('runtime-button-action:save');
    await expect(inlineButton).toBeVisible();
    await expect(inlineButton).toContainText('执行保存');
    await expect(inlineButton).toHaveClass(/el-button--primary/);
    const draftButton = runtimeWin.getByTestId('runtime-button-action:saveDraft');
    await expect(draftButton).toBeVisible();
    await expect(draftButton).toContainText('存草稿');

    // 字段 change 组件事件：$inject 注入 LingCraft api/ctx，读写表单值 → 调用 API（带认证）→ 提示
    await runtimeWin.getByTestId('runtime-field-title').fill('脚本按钮测试');
    await runtimeWin.getByTestId('runtime-field-title').press('Tab');
    await expect(toastOf(page, '脚本提示 脚本按钮测试')).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-field-note')).toHaveValue('脚本处理:脚本按钮测试:admin:admin');

    // 内联按钮业务组件：标准动作保存 + 点击事件脚本（callApi/setValue/submit/message）
    await inlineButton.click();
    await expect(toastOf(page, '提交成功')).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-mode')).toHaveText('编辑记录');
    await expect(runtimeWin.getByTestId('runtime-field-note')).toHaveValue('按钮处理:脚本按钮测试:admin');
    interface RecordBody {
      id: number;
      title: string;
      note: string;
    }
    let records = (await apiGet(request, token, `/api/forms/${created.id}/records`)) as {
      list: RecordBody[];
      total: number;
    };
    expect(records.total).toBe(1);
    expect(records.list[0]).toMatchObject({ title: '脚本按钮测试', note: '按钮处理:脚本按钮测试:admin' });
    const savedRecordId = records.list[0].id;

    // 底部按钮业务组件（标准动作保存草稿 + 节点点击脚本抛错）：运行时错误被捕获并提示，不阻塞表单
    await draftButton.click();
    const boomToast = toastOf(page, '脚本运行出错啦');
    await expect(boomToast).toBeVisible();
    await expect(boomToast).toContainText('执行失败');
    await expect(runtimeWin.getByTestId('runtime-mode')).toHaveText('编辑记录');
    records = (await apiGet(request, token, `/api/forms/${created.id}/records`)) as {
      list: RecordBody[];
      total: number;
    };
    expect(records.total).toBe(1);
    expect(records.list[0].id).toBe(savedRecordId);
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
    // 宿主表单 A：字段点击事件脚本调用 api.openForm(目标表单 id)
    const hostForm = (await apiPost(request, token, '/api/forms', {
      name: '跨表单宿主单',
      tableName: 'e2e_cross_host',
      rule: [
        { type: 'input', _fc_drag_tag: 'input', field: 'title', title: '标题' },
        {
          type: 'input',
          _fc_drag_tag: 'input',
          field: 'open_target',
          title: '打开目标单',
          on: { click: `$FNX:const api = $inject.api;\napi.openForm(${targetForm.id});` },
        },
        {
          type: 'input',
          _fc_drag_tag: 'input',
          field: 'open_hidden',
          title: '打开无菜单单',
          on: { click: `$FNX:const api = $inject.api;\napi.openForm(${hiddenForm.id});` },
        },
      ],
    })) as { id: number };
    const hostMenu = (await apiPost(request, token, '/api/menus', {
      name: '宿主单菜单',
      icon: '🧩',
      sort: 250,
      contentType: 'form',
      target: String(hostForm.id),
    })) as { id: number };
    // form-design 菜单仅用于读取目标表单定义（不构成写记录入口菜单）
    const formDesignMenuId = await menuIdByCode(request, token, 'form-design');
    const member = await createUserWithPermissions(request, token, {
      username: 'cross_member',
      name: '跨表单成员',
      password: 'cross_member-pass',
      roleName: 'cross-member-role',
      menuIds: [hostMenu.id, targetMenu.id, formDesignMenuId],
    });

    await loginAs(page, member.username, member.password);
    await page.locator(`[data-testid="desktop-icon-menu-${hostMenu.id}"]`).dblclick();
    const hostWin = windowFor(page, `menu-${hostMenu.id}`);
    await expect(hostWin.getByTestId('form-runtime-view')).toBeVisible();
    await expect(hostWin.getByTestId('runtime-form-name')).toHaveText('跨表单宿主单');

    // 1) 目标表单有该用户可访问的表单菜单：入口菜单解析为目标表单菜单，非管理员保存成功
    await hostWin.getByTestId('runtime-field-open_target').click();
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
    await hostWin.getByTestId('runtime-field-open_hidden').click();
    await expect(hostWin.getByTestId('window-tab')).toHaveCount(1);
    const hiddenPanel = hostWin.locator('.app-window-tab-panel:visible');
    await expect(hiddenPanel.getByTestId('runtime-form-name')).toHaveText('跨表单无菜单单');
    await hiddenPanel.getByTestId('runtime-field-title').fill('无权限保存');
    await hiddenPanel.getByTestId('runtime-submit').click();
    await expect(errorNotificationOf(page, '无权限执行该操作')).toBeVisible();
    await expect(hiddenPanel.getByTestId('runtime-form-error')).toHaveCount(0);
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
    const hostForm = (await apiPost(request, token, '/api/forms', {
      name: '视图跳转宿主单',
      tableName: 'e2e_openview_host',
      rule: [
        { type: 'input', _fc_drag_tag: 'input', field: 'title', title: '标题' },
        {
          type: 'input',
          _fc_drag_tag: 'input',
          field: 'open_edit',
          title: '打开记录编辑',
          on: { click: `$FNX:const api = $inject.api;\napi.openView(${view.id}, { recordId: ${record.id} });` },
        },
        {
          type: 'input',
          _fc_drag_tag: 'input',
          field: 'open_read',
          title: '打开记录查看',
          on: {
            click: `$FNX:const api = $inject.api;\napi.openView(${view.id}, { recordId: ${record.id}, readOnly: true });`,
          },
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
    await hostWin.getByTestId('runtime-field-open_edit').click();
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
    await hostWin.getByTestId('runtime-field-open_read').click();
    await expect(viewWin.getByTestId('view-runtime-view')).toBeVisible();
    await expect(viewWin.getByTestId('window-tab')).toHaveCount(1);
    const readPanel = viewWin.locator('.app-window-tab-panel:visible');
    await expect(readPanel.getByTestId('runtime-mode')).toHaveText('查看记录');
    await expect(readPanel.getByTestId('runtime-field-title')).toHaveValue('已编辑记录');
    await expect(readPanel.getByTestId('runtime-field-title')).toBeDisabled();
    await expect(readPanel.getByTestId('runtime-submit')).toHaveCount(0);
  });

  test('表单内联自定义按钮与共享事件配置弹窗：设计器配置 → 运行时执行 → 权限按菜单按钮键授权（Seam B）', async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);

    await loginAsAdmin(page);
    await openDesignerForNewForm(page, '内联按钮测试单', 'e2e_inline_custom_buttons');
    const designWin = windowFor(page, 'form-design');
    const designer = designWin.getByTestId('form-designer');

    // 字段：标题（单行文本）+ 备注（多行文本）
    await clickPaletteExact(designer, '单行文本');
    await fillRight(designer, '字段 ID', 'title');
    await fillRight(designer, '字段名称', '标题');
    await clickPaletteExact(designer, '多行文本');
    await fillRight(designer, '字段 ID', 'note');
    await fillRight(designer, '字段名称', '备注');

    // 按钮业务组件（内联自定义按钮）：配置名称与点击事件（共享事件配置弹窗）
    await clickPaletteExact(designer, '按钮');
    const buttonConfig = designer.getByTestId('lc-button-config');
    await expect(buttonConfig).toBeVisible();
    await fillControl(buttonConfig.getByTestId('lc-button-label'), '内联打印');
    const keyTrigger = buttonConfig.getByTestId('lc-button-key');
    const inlineButtonKey =
      (await keyTrigger.evaluate((el) => el.tagName.toLowerCase())) === 'input'
        ? await keyTrigger.inputValue()
        : await keyTrigger.locator('input').first().inputValue();
    expect(inlineButtonKey).toMatch(/^[A-Za-z][A-Za-z0-9_-]*$/);
    await buttonConfig.getByTestId('lc-button-event-config').click();
    const inlineDialog = page.getByTestId('event-config-dialog').filter({ hasText: '内联打印' });
    await expect(inlineDialog).toBeVisible();
    await fillControl(
      inlineDialog.getByTestId('event-config-editor'),
      [
        'function onClick($inject) {',
        '  const api = $inject.api;',
        "  api.setValue('note', '内联:' + api.getValue('title'));",
        "  api.message('内联按钮点击');",
        '}',
      ].join('\n'),
    );
    await inlineDialog.getByTestId('event-config-save').click();
    await expect(inlineDialog).toBeHidden();

    // 表单配置：表单级内联自定义按钮（底部打印）+ 表单事件 onSubmit（同一共享弹窗）
    await openDesignerFormConfig(designer);
    const formConfig = designer.getByTestId('lc-form-config');
    await formConfig.getByTestId('settings-custom-button-add').click();
    await expect(formConfig.getByTestId('settings-custom-button-row-custom1')).toBeVisible();
    await fillControl(formConfig.getByTestId('settings-custom-button-label-custom1'), '底部打印');
    await formConfig.getByTestId('settings-custom-button-event-custom1').click();
    const footerDialog = page.getByTestId('event-config-dialog').filter({ hasText: '底部打印' });
    await expect(footerDialog).toBeVisible();
    await fillControl(
      footerDialog.getByTestId('event-config-editor'),
      [
        'function onClick($inject) {',
        '  const api = $inject.api;',
        "  api.message('底部按钮 ' + api.getValue('title'));",
        '}',
      ].join('\n'),
    );
    await footerDialog.getByTestId('event-config-save').click();
    await expect(footerDialog).toBeHidden();
    await formConfig.getByTestId('settings-event-submit-btn').click();
    const formEventDialog = page.getByTestId('event-config-dialog').filter({ hasText: '表单事件配置' });
    await expect(formEventDialog).toBeVisible();
    await fillControl(
      formEventDialog.getByTestId('event-config-editor'),
      ['function onSubmit($inject) {', '  const api = $inject.api;', "  api.message('表单提交事件');", '}'].join('\n'),
    );
    await formEventDialog.getByTestId('event-config-save').click();
    await expect(formEventDialog).toBeHidden();

    await clickDesignerToolbar(designer, '保存');
    await expect(designWin.getByTestId('form-table')).toBeVisible();

    // 保存结果：内联按钮（lcButton props.key + on.click $FNX）、表单级自定义按钮、表单事件 onSubmit
    const forms = await apiGetList<{
      id: number;
      name: string;
      buttons: Array<{
        action?: string | null;
        buttonId: number;
        key?: string;
        label: string;
        events?: Record<string, string>;
      }>;
      rule: Array<{ type: string; props?: Record<string, unknown>; on?: Record<string, string> }>;
      option: Record<string, unknown>;
    }>(request, token, '/api/forms');
    const savedForm = forms.find((form) => form.name === '内联按钮测试单');
    expect(savedForm).toBeTruthy();
    const inlineRule = savedForm!.rule.find((node) => node.type === 'lcButton' && node.props?.label === '内联打印');
    expect(inlineRule?.props?.key).toBe(inlineButtonKey);
    expect(String(inlineRule?.on?.click ?? '')).toContain('$FNX:');
    expect(String(inlineRule?.on?.click ?? '')).toContain('内联按钮点击');
    const footerButton = savedForm!.buttons.find((button) => button.key === 'custom1');
    expect(footerButton).toMatchObject({ action: null, buttonId: 0, key: 'custom1', label: '底部打印' });
    expect(footerButton?.events?.click).toContain('底部按钮');
    expect(String(savedForm!.option.onSubmit ?? '')).toContain('$FNX:');
    expect(String(savedForm!.option.onSubmit ?? '')).toContain('表单提交事件');

    const menu = (await apiPost(request, token, '/api/menus', {
      name: '内联按钮菜单',
      icon: '🧾',
      sort: 34,
      contentType: 'form',
      target: String(savedForm!.id),
    })) as { id: number };

    // 管理员运行时：内联按钮与底部自定义按钮按事件配置执行；提交触发 onSubmit 事件
    const runtimeWin = await openRuntimeMenu(page, menu.id);
    await expect(runtimeWin.getByTestId('runtime-form-name')).toHaveText('内联按钮测试单');
    const inlineButton = runtimeWin.getByTestId(`runtime-button-custom-${inlineButtonKey}`);
    await expect(inlineButton).toBeVisible();
    await expect(inlineButton).toContainText('内联打印');
    const footerCustomButton = runtimeWin.getByTestId('runtime-action-button-custom-custom1');
    await expect(footerCustomButton).toBeVisible();
    await expect(footerCustomButton).toContainText('底部打印');

    await runtimeWin.getByTestId('runtime-field-title').fill('内联测试');
    await inlineButton.click();
    await expect(toastOf(page, '内联按钮点击')).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-field-note')).toHaveValue('内联:内联测试');
    await footerCustomButton.click();
    await expect(toastOf(page, '底部按钮 内联测试')).toBeVisible();
    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(toastOf(page, '表单提交事件')).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toBeVisible();
    interface RecordBody {
      id: number;
      title: string;
      note: string;
    }
    const records = (await apiGet(request, token, `/api/forms/${savedForm!.id}/records`)) as {
      list: RecordBody[];
      total: number;
    };
    expect(records.total).toBe(1);
    expect(records.list[0]).toMatchObject({ title: '内联测试', note: '内联:内联测试' });

    // 权限：角色树按所属菜单按钮键授权（menu:<menuId>:custom:<key>）；仅授予底部自定义按钮的角色看不到内联按钮
    const grantRes = (await apiGet(request, token, '/api/roles/grant-options')) as {
      tree: Array<{
        id: number;
        children: Array<{ type: string; code: string; configId: number; buttonCode: string }>;
      }>;
    };
    const menuNode = grantRes.tree.find((node) => node.id === menu.id)!;
    const customNodes = menuNode.children.filter((child) => child.type === 'custom');
    expect(customNodes.map((child) => [child.code, child.buttonCode])).toEqual([
      [`menu:${menu.id}:custom:custom1`, `custom:form:${savedForm!.id}:custom1`],
      [`menu:${menu.id}:custom:${inlineButtonKey}`, `custom:form:${savedForm!.id}:${inlineButtonKey}`],
    ]);
    const footerConfig = customNodes.find((child) => child.buttonCode.endsWith(':custom1'))!;
    const limitedUser = await createUserWithPermissions(request, token, {
      username: 'inline-btn-limited',
      name: '内联按钮受限用户',
      password: 'limited-pass-1',
      roleName: '内联按钮受限角色',
      menuIds: [menu.id],
      buttonConfigIds: [footerConfig.configId],
    });
    const limitedToken = await loginToken(request, limitedUser.username, limitedUser.password);
    const limitedMe = (await apiGet(request, limitedToken, '/api/auth/me')) as { buttonCodes: string[] };
    expect(limitedMe.buttonCodes).toContain(`menu:${menu.id}:custom:custom1`);
    expect(limitedMe.buttonCodes).not.toContain(`menu:${menu.id}:custom:${inlineButtonKey}`);
  });

  test('视图入口打开表单：表单内联自定义按钮按表单菜单权限上下文显隐并可执行（Seam B）', async ({ page, request }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);

    const form = (await apiPost(request, token, '/api/forms', {
      name: '视图入口内联按钮单',
      tableName: 'e2e_view_entry_inline_btn',
      rule: [
        { type: 'input', _fc_drag_tag: 'input', field: 'title', title: '标题' },
        {
          type: 'lcButton',
          _fc_drag_tag: 'lcButton',
          props: { key: 'print', label: '内联打印', buttonStyle: 'primary', position: 'formInline' },
          on: { click: "$FNX:$inject.api.message('视图入口内联打印');" },
        },
      ],
      buttons: [
        {
          action: null,
          buttonId: 0,
          key: 'footerPrint',
          label: '底部打印',
          icon: '',
          position: 'formFooter',
          buttonStyle: 'default',
          visible: true,
          sort: 10,
          events: { click: "function onClick($inject) {\n  $inject.api.message('视图入口底部打印');\n}" },
        },
      ],
    })) as { id: number };
    const view = (await apiPost(request, token, '/api/views', {
      name: '视图入口台账',
      formId: form.id,
    })) as { id: number };
    const viewMenu = (await apiPost(request, token, '/api/menus', {
      name: '视图入口台账菜单',
      icon: '📋',
      sort: 35,
      contentType: 'view',
      target: String(view.id),
    })) as { id: number };
    const formMenu = (await apiPost(request, token, '/api/menus', {
      name: '视图入口表单菜单',
      icon: '🧾',
      sort: 36,
      contentType: 'form',
      target: String(form.id),
    })) as { id: number };

    // 表单详情返回指向该表单的表单菜单上下文（表单内联自定义按钮授权码 menu:<formMenuId>:custom:<key> 的解析目标）
    const formDetail = (await apiGet(request, token, `/api/forms/${form.id}`)) as { formMenuIds?: number[] };
    expect(formDetail.formMenuIds).toEqual([formMenu.id]);

    // 角色权限树：表单菜单下出现两个内联自定义按钮节点；视图菜单下出现默认新增按钮
    const grantRes = (await apiGet(request, token, '/api/roles/grant-options')) as {
      tree: Array<{ id: number; children: Array<{ code: string; configId: number; buttonCode: string }> }>;
    };
    const formNode = grantRes.tree.find((node) => node.id === formMenu.id)!;
    const printConfig = formNode.children.find((child) => child.code === `menu:${formMenu.id}:custom:print`)!;
    const footerConfig = formNode.children.find((child) => child.code === `menu:${formMenu.id}:custom:footerPrint`)!;
    expect(printConfig).toBeTruthy();
    expect(footerConfig).toBeTruthy();
    // 视图菜单默认新增按钮（v1 兼容 `menu:<viewMenuId>:add` 定义）授予视图入口写权限
    const addButton = await buttonDefinitionByCode<{ id: number; code: string }>(
      request,
      token,
      `menu:${viewMenu.id}:add`,
    );

    // 授权用户：视图菜单 + 新增按钮 + 表单内联自定义按钮（不授予表单菜单权限，证明视图入口按表单菜单上下文校验）
    const granted = await createUserWithPermissions(request, token, {
      username: 'e2e-view-entry-btn-user',
      name: '视图入口按钮用户',
      password: 'view-entry-pass-1',
      roleName: '视图入口按钮角色',
      menuIds: [viewMenu.id],
      buttonIds: [addButton.id],
      buttonConfigIds: [printConfig.configId, footerConfig.configId],
    });
    // 普通用户：仅视图菜单 + 新增按钮（未授予表单内联自定义按钮权限）
    const plain = await createUserWithPermissions(request, token, {
      username: 'e2e-view-entry-plain-user',
      name: '视图入口普通用户',
      password: 'view-entry-pass-2',
      roleName: '视图入口普通角色',
      menuIds: [viewMenu.id],
      buttonIds: [addButton.id],
    });

    // 授权用户从视图菜单进入 → 新增子标签打开表单：lcButton 与表单级底部自定义按钮均可见并可执行
    await loginAs(page, granted.username, granted.password);
    const viewIcon = page.locator(`.desktop-icon[data-menu-id="${viewMenu.id}"]`);
    await expect(viewIcon).toBeVisible();
    await viewIcon.dblclick();
    const viewWin = page.locator(`[data-testid="window"][data-menu-id="${viewMenu.id}"]`);
    await expect(viewWin.getByTestId('view-runtime-view')).toBeVisible();
    await viewWin.getByTestId('window-maximize').click();
    await viewWin.getByTestId('view-add-btn').click();
    await expect(viewWin.getByTestId('form-runtime-view')).toBeVisible();
    await expect(viewWin.getByTestId('runtime-form-name')).toHaveText('视图入口内联按钮单');
    const inlineButton = viewWin.getByTestId('runtime-button-custom-print');
    const footerButton = viewWin.getByTestId('runtime-action-button-custom-footerPrint');
    await expect(inlineButton).toBeVisible();
    await expect(inlineButton).toContainText('内联打印');
    await expect(footerButton).toBeVisible();
    await expect(footerButton).toContainText('底部打印');
    await inlineButton.click();
    await expect(toastOf(page, '视图入口内联打印')).toBeVisible();
    await footerButton.click();
    await expect(toastOf(page, '视图入口底部打印')).toBeVisible();

    // 普通用户（未授权表单自定义按钮）从视图入口打开表单：表单自定义按钮均不显示
    await page.getByTestId('logout').click();
    await expect(page).toHaveURL(/\/login(\?.*)?$/);
    await loginAs(page, plain.username, plain.password);
    await expect(viewIcon).toBeVisible();
    await viewIcon.dblclick();
    const plainWin = page.locator(`[data-testid="window"][data-menu-id="${viewMenu.id}"]`);
    await expect(plainWin.getByTestId('view-runtime-view')).toBeVisible();
    await plainWin.getByTestId('window-maximize').click();
    await plainWin.getByTestId('view-add-btn').click();
    await expect(plainWin.getByTestId('form-runtime-view')).toBeVisible();
    await expect(plainWin.getByTestId('runtime-form-name')).toHaveText('视图入口内联按钮单');
    await expect(plainWin.getByTestId('runtime-button-custom-print')).toHaveCount(0);
    await expect(plainWin.getByTestId('runtime-action-button-custom-footerPrint')).toHaveCount(0);
  });
});
