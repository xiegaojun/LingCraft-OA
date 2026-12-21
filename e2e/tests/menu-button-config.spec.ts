import { expect, test } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiPost,
  cleanupTestData,
  loginAsAdmin,
  menuIdByCode,
  openWindowByIcon,
} from '../helpers';

test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { roles: true, menus: true, views: true, forms: true });
});

interface MenuNode {
  id: number;
  name: string;
  code: string | null;
  children: Array<{ configId: number; code: string; label: string }>;
}

test.describe('菜单按钮配置移除与固定按钮语义（Seam B）', () => {
  test('应用管理无按钮配置区块；菜单保存不生成菜单按钮配置；菜单按钮配置与按钮管理接口已移除', async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '无按钮配置表单',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    })) as { id: number };
    const view = (await apiPost(request, token, '/api/views', {
      name: '无按钮配置视图',
      formId: form.id,
    })) as { id: number };
    // 旧客户端传入 buttonConfigs 被忽略：保存成功但不生成菜单按钮配置
    const viewMenu = (await apiPost(request, token, '/api/menus', {
      name: '无按钮配置视图菜单',
      icon: '📋',
      sort: 240,
      contentType: 'view',
      target: view.id,
      buttonConfigs: [{ buttonId: 999999, label: '旧配置' }],
    })) as { id: number };
    const appManageId = await menuIdByCode(request, token, 'app-manage');
    const roleGrantOptions = (await apiGet(request, token, '/api/roles/grant-options')) as { tree: MenuNode[] };
    // 桌面/角色权限树不再出现「按钮管理」
    expect(roleGrantOptions.tree.some((node) => node.code === 'button-manage' || node.name === '按钮管理')).toBe(false);
    // 新视图菜单没有菜单按钮配置（不再自动生成）；内置应用固定按钮仍聚合
    const viewNode = roleGrantOptions.tree.find((node) => node.id === viewMenu.id)!;
    expect(viewNode.children).toEqual([]);
    const appManageNode = roleGrantOptions.tree.find((node) => node.id === appManageId)!;
    expect(appManageNode.children.map((child) => child.code)).toEqual([
      `menu:${appManageId}:add`,
      `menu:${appManageId}:edit`,
      `menu:${appManageId}:delete`,
    ]);

    // 菜单按钮配置与按钮管理写接口已移除（404）
    const headers = { Authorization: `Bearer ${token}` };
    for (const [method, url, data] of [
      ['get', '/api/menus/button-catalog', undefined],
      ['get', `/api/menus/${appManageId}/button-configs`, undefined],
      ['get', '/api/buttons', undefined],
      ['post', '/api/buttons', { name: '新按钮', code: 'order:new', type: 'custom' }],
      ['get', '/api/buttons/options', undefined],
    ] as const) {
      const res = await request[method](url, { headers, ...(data ? { data } : {}) });
      expect(res.status(), `${method.toUpperCase()} ${url}`).toBe(404);
    }

    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'app-manage');
    await expect(win.getByTestId('menu-manage-page')).toBeVisible();

    // 应用管理菜单表单无「按钮配置」区块（新增/编辑均无）
    await win.getByTestId('menu-create-btn').click();
    await expect(page.getByTestId('menu-form')).toBeVisible();
    await expect(page.getByTestId('menu-form-button-config-btn')).toHaveCount(0);
    await expect(page.getByTestId('menu-form').locator('.el-form-item__label', { hasText: '按钮配置' })).toHaveCount(0);
    await page.getByTestId('menu-form-cancel').click();
    await expect(page.getByTestId('menu-form')).toBeHidden();

    const rows = win.getByTestId('menu-table').locator('.el-table__body tbody tr');
    await win.getByTestId('menu-search-input').fill('无按钮配置视图菜单');
    await win.getByTestId('menu-search-btn').click();
    await rows.filter({ hasText: '无按钮配置视图菜单' }).getByTestId('menu-edit-btn').click();
    await expect(page.getByTestId('menu-form')).toBeVisible();
    await expect(page.getByTestId('menu-form-button-config-btn')).toHaveCount(0);
    await expect(page.getByTestId('menu-form').locator('.el-form-item__label', { hasText: '按钮配置' })).toHaveCount(0);
    await page.getByTestId('menu-form-cancel').click();
    await expect(page.getByTestId('menu-form')).toBeHidden();
  });

  test('图标表单项修复：上传图片模式 label 不换行、按钮前无缺字伪元素「口」', async ({ page }) => {
    await loginAsAdmin(page);
    const win = await openWindowByIcon(page, 'app-manage');
    await expect(win.getByTestId('menu-manage-page')).toBeVisible();
    await win.getByTestId('menu-create-btn').click();
    await expect(page.getByTestId('menu-form')).toBeVisible();

    // 切换为「上传图片」图标类型：出现「上传图片」按钮
    await page.getByTestId('menu-form-icon-type').getByText('上传图片', { exact: true }).click();
    const uploadBtn = page.getByTestId('menu-form-icon-upload');
    await expect(uploadBtn).toBeVisible();
    await expect(uploadBtn).toContainText('上传图片');

    const iconFormItem = page
      .getByTestId('menu-form')
      .locator('.el-form-item')
      .filter({ has: page.getByTestId('menu-form-icon-editor') });
    const label = iconFormItem.locator('.el-form-item__label');
    await expect(label).toHaveText('图标');

    // 根因回归：旧类名 .icon-editor/.icon-upload 与 @form-create/designer 图标字体伪元素冲突产生缺字「口」；
    // 修复后编辑器与上传容器 ::before 均无缺字内容，label 不换行
    const styleCheck = await page.evaluate(() => {
      const item = document.querySelector('.el-form-item:has([data-testid="menu-form-icon-editor"])');
      const labelEl = item?.querySelector('.el-form-item__label') as HTMLElement | null;
      const editorEl = document.querySelector('[data-testid="menu-form-icon-editor"]') as HTMLElement | null;
      const uploadEl = editorEl?.querySelector('.el-upload') as HTMLElement | null;
      const labelRect = labelEl?.getBoundingClientRect();
      const lineHeight = labelEl ? parseFloat(getComputedStyle(labelEl).lineHeight) || 22 : 22;
      return {
        labelWhiteSpace: labelEl ? getComputedStyle(labelEl).whiteSpace : null,
        labelRectHeight: labelRect?.height ?? 0,
        labelLineHeight: lineHeight,
        labelText: labelEl?.textContent?.trim() ?? null,
        editorBefore: editorEl ? getComputedStyle(editorEl, '::before').content : null,
        uploadBefore: uploadEl ? getComputedStyle(uploadEl, '::before').content : null,
      };
    });
    expect(styleCheck.labelText).toBe('图标');
    expect(styleCheck.labelWhiteSpace).toBe('nowrap');
    // 单行高度（若换行高度会明显超过行高）
    expect(styleCheck.labelRectHeight).toBeLessThanOrEqual(styleCheck.labelLineHeight + 8);
    expect(styleCheck.editorBefore === null || styleCheck.editorBefore === 'none').toBe(true);
    expect(styleCheck.uploadBefore === null || styleCheck.uploadBefore === 'none').toBe(true);

    // 按钮与提示文案同行显示，未被挤到下一行
    const uploadRow = page.getByTestId('menu-form-icon-editor').locator('.menu-icon-upload-row');
    const buttonBox = await uploadBtn.boundingBox();
    const hintBox = await uploadRow.locator('.menu-icon-upload-hint').boundingBox();
    expect(buttonBox).toBeTruthy();
    expect(hintBox).toBeTruthy();
    expect(Math.abs(buttonBox!.y + buttonBox!.height / 2 - (hintBox!.y + hintBox!.height / 2))).toBeLessThan(8);
    expect(hintBox!.x).toBeGreaterThan(buttonBox!.x + buttonBox!.width - 1);

    await page.getByTestId('menu-form-cancel').click();
    await expect(page.getByTestId('menu-form')).toBeHidden();
    await win.getByTestId('window-close').click();
  });
});
