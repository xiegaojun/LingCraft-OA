import { expect, test } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiGetList,
  apiPost,
  cleanupTestData,
  clickDesignerToolbar,
  clickPaletteItem,
  fillRight,
  loginAsAdmin,
  pickPageSize,
  rightItem,
  windowFor,
} from '../helpers';

/** 弹窗选择器用例后清理测试数据：删除非内置菜单、软删全部表单、清理用户/角色/部门夹具 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { menus: true, forms: true, users: true, roles: true, depts: true });
});

interface SavedField {
  name: string;
  label: string;
  type: string;
  multiple?: boolean;
}

interface RecordBody {
  id: number;
  [field: string]: unknown;
}

test.describe('弹窗选择器业务组件：设计器配置 → 运行时弹窗选择保存 → 回显与编辑（Seam B 冒烟）', () => {
  test('设计器添加 userPicker/deptPicker/rolePicker（配置单选/多选）→ 运行时弹窗选择保存 → 回显名称并编辑', async ({
    page,
    request,
  }) => {
    // ---------- 夹具：部门（研发部）、用户（张三）、角色（角色甲） ----------
    const { token, adminId } = await adminSession(request);
    const treeRes = (await apiGet(request, token, '/api/depts/tree')) as Array<{ id: number; name: string }>;
    const rootDept = treeRes.find((dept) => dept.name === '总部')!;
    const rdDept = (await apiPost(request, token, '/api/depts', {
      name: '研发部',
      parentId: rootDept.id,
      sort: 10,
    })) as { id: number; name: string };
    const zhangSan = (await apiPost(request, token, '/api/users', {
      username: 'picker_zs',
      name: '张三',
      password: 'zs-pass-123',
    })) as { id: number; name: string };
    const role = (await apiPost(request, token, '/api/roles', { name: '角色甲' })) as { id: number; name: string };
    // 额外角色用于验证角色选择弹窗默认每页 10 条与切换每页条数（共 12 个角色）
    for (let index = 2; index <= 12; index += 1) {
      await apiPost(request, token, '/api/roles', { name: `角色${String(index).padStart(2, '0')}` });
    }

    await loginAsAdmin(page);

    // ---------- 1. 表单设计器：调色板含三类弹窗选择器，添加并配置单选/多选 ----------
    await page.getByTestId('desktop-icon-form-design').dblclick();
    const designWin = windowFor(page, 'form-design');
    await expect(designWin).toBeVisible();
    await designWin.getByTestId('window-maximize').click();
    await designWin.getByTestId('form-create-btn').click();
    const designer = designWin.getByTestId('form-designer');
    await expect(designer).toBeVisible();
    await designer.getByTestId('designer-form-name').fill('弹窗选择器测试单');
    await designer.getByTestId('designer-table-name').fill('e2e_picker_form');

    const paletteLabels = await designer.locator('._fc-l-item').allInnerTexts();
    for (const label of ['用户选择器', '部门选择器', '角色选择器']) {
      expect(paletteLabels).toContain(label);
    }

    // 用户选择器（单选）
    await clickPaletteItem(designer, '用户选择器');
    await fillRight(designer, '字段 ID', 'owner');
    await fillRight(designer, '字段名称', '负责人');

    // 用户选择器（多选）
    await clickPaletteItem(designer, '用户选择器');
    await fillRight(designer, '字段 ID', 'members');
    await fillRight(designer, '字段名称', '成员');
    await rightItem(designer, '多选').locator('.el-switch').click();
    await page.waitForTimeout(150);

    // 部门选择器（单选）
    await clickPaletteItem(designer, '部门选择器');
    await fillRight(designer, '字段 ID', 'own_dept');
    await fillRight(designer, '字段名称', '所属部门');

    // 部门选择器（多选）
    await clickPaletteItem(designer, '部门选择器');
    await fillRight(designer, '字段 ID', 'depts');
    await fillRight(designer, '字段名称', '协作部门');
    await rightItem(designer, '多选').locator('.el-switch').click();
    await page.waitForTimeout(150);

    // 角色选择器（固定多选）
    await clickPaletteItem(designer, '角色选择器');
    await fillRight(designer, '字段 ID', 'roles');
    await fillRight(designer, '字段名称', '角色');

    const canvasText = await designer.locator('._fc-m').innerText();
    for (const text of ['负责人', '成员', '所属部门', '协作部门', '角色']) {
      expect(canvasText).toContain(text);
    }

    // 保存 → 后端校验并建表
    await clickDesignerToolbar(designer, '保存');
    await expect(designWin.getByTestId('form-table')).toBeVisible();
    const forms = await apiGetList<{ id: number; name: string; tableName: string; fields: SavedField[] }>(
      request,
      token,
      '/api/forms',
    );
    const savedForm = forms.find((form) => form.name === '弹窗选择器测试单');
    expect(savedForm).toBeTruthy();
    expect(savedForm!.tableName).toBe('e2e_picker_form');
    expect(
      savedForm!.fields.map((field) => ({ name: field.name, type: field.type, multiple: field.multiple })),
    ).toEqual([
      { name: 'owner', type: 'userPicker', multiple: false },
      { name: 'members', type: 'userPicker', multiple: true },
      { name: 'own_dept', type: 'deptPicker', multiple: false },
      { name: 'depts', type: 'deptPicker', multiple: true },
      { name: 'roles', type: 'rolePicker', multiple: true },
    ]);
    await designWin.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);

    // ---------- 2. 创建表单菜单并打开运行时窗口 ----------
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '弹窗选择器测试',
      icon: '🧩',
      sort: 15,
      contentType: 'form',
      target: String(savedForm!.id),
    })) as { id: number };
    await page.goto('/desktop');
    const menuIcon = page.locator(`.desktop-icon[data-menu-id="${menu.id}"]`);
    await expect(menuIcon).toBeVisible();
    await menuIcon.dblclick();
    const runtimeWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(runtimeWin.getByTestId('form-runtime-view')).toBeVisible();
    await runtimeWin.getByTestId('window-maximize').click();
    await expect(runtimeWin.getByTestId('runtime-form-name')).toHaveText('弹窗选择器测试单');

    // 负责人（单选用户）：弹窗用户列表选「张三」
    await runtimeWin.getByTestId('runtime-field-owner').click();
    const userDialog = page.getByTestId('runtime-user-picker-dialog');
    await expect(userDialog).toBeVisible();
    await userDialog.locator('[data-testid^="runtime-user-picker-option-"]').filter({ hasText: '张三' }).click();
    await page.getByTestId('runtime-user-picker-confirm').click();
    await expect(userDialog).toBeHidden();
    await expect(runtimeWin.getByTestId('runtime-field-owner')).toContainText('张三');

    // 成员（多选用户）：弹窗用户列表选「超级管理员」「张三」
    await runtimeWin.getByTestId('runtime-field-members').click();
    await expect(userDialog).toBeVisible();
    await userDialog.locator('[data-testid^="runtime-user-picker-option-"]').filter({ hasText: '超级管理员' }).click();
    await userDialog.locator('[data-testid^="runtime-user-picker-option-"]').filter({ hasText: '张三' }).click();
    await page.getByTestId('runtime-user-picker-confirm').click();
    await expect(userDialog).toBeHidden();
    await expect(runtimeWin.getByTestId('runtime-field-members')).toContainText('超级管理员、张三');

    // 所属部门（单选部门树）：弹窗树选「研发部」
    await runtimeWin.getByTestId('runtime-field-own_dept').click();
    const deptDialog = page.getByTestId('runtime-dept-picker-dialog');
    await expect(deptDialog).toBeVisible();
    await deptDialog.locator('.el-tree-node__content').filter({ hasText: '研发部' }).click();
    await page.getByTestId('runtime-dept-picker-confirm').click();
    await expect(deptDialog).toBeHidden();
    await expect(runtimeWin.getByTestId('runtime-field-own_dept')).toContainText('研发部');

    // 协作部门（多选部门树）：勾选「总部」「研发部」
    await runtimeWin.getByTestId('runtime-field-depts').click();
    await expect(deptDialog).toBeVisible();
    await deptDialog.locator('.el-tree-node__content').filter({ hasText: '总部' }).click();
    await deptDialog.locator('.el-tree-node__content').filter({ hasText: '研发部' }).click();
    await page.getByTestId('runtime-dept-picker-confirm').click();
    await expect(deptDialog).toBeHidden();
    await expect(runtimeWin.getByTestId('runtime-field-depts')).toContainText('总部、研发部');

    // 角色（多选角色列表）：弹窗默认每页 10 条、分页与切换每页条数可用；弹窗角色列表选「角色甲」
    await runtimeWin.getByTestId('runtime-field-roles').click();
    const roleDialog = page.getByTestId('runtime-role-picker-dialog');
    await expect(roleDialog).toBeVisible();
    const roleOptions = roleDialog.locator('[data-testid^="runtime-role-picker-option-"]');
    const rolePagination = page.getByTestId('runtime-role-picker-pagination');
    await expect(rolePagination).toBeVisible();
    await expect(rolePagination).toContainText('共 12 条');
    await expect(roleOptions).toHaveCount(10);
    await rolePagination.locator('.btn-next').click();
    await expect(roleOptions).toHaveCount(2);
    await rolePagination.locator('.btn-prev').click();
    await expect(roleOptions).toHaveCount(10);
    await pickPageSize(page, rolePagination, 20);
    await expect(roleOptions).toHaveCount(12);
    await pickPageSize(page, rolePagination, 10);
    await expect(roleOptions).toHaveCount(10);
    await roleOptions.filter({ hasText: '角色甲' }).click();
    await page.getByTestId('runtime-role-picker-confirm').click();
    await expect(roleDialog).toBeHidden();
    await expect(runtimeWin.getByTestId('runtime-field-roles')).toContainText('角色甲');

    // 保存 → 成功，回显名称保持
    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toContainText('保存成功');
    await expect(runtimeWin.getByTestId('runtime-mode')).toHaveText('编辑记录');
    const recordIdText = await runtimeWin.getByTestId('runtime-record-id').innerText();
    const recordId = Number(/(\d+)/.exec(recordIdText)![1]);
    expect(recordId).toBeGreaterThan(0);
    await expect(runtimeWin.getByTestId('runtime-field-owner')).toContainText('张三');
    await expect(runtimeWin.getByTestId('runtime-field-members')).toContainText('超级管理员、张三');
    await expect(runtimeWin.getByTestId('runtime-field-depts')).toContainText('总部、研发部');
    await expect(runtimeWin.getByTestId('runtime-field-roles')).toContainText('角色甲');

    // 后端已落库：单选存 ID、多选存 ID 数组，并回显名称（Name / Names）
    const records = (await apiGet(request, token, `/api/forms/${savedForm!.id}/records`)) as {
      list: RecordBody[];
      total: number;
    };
    expect(records.total).toBe(1);
    expect(records.list[0]).toMatchObject({
      id: recordId,
      owner: zhangSan.id,
      ownerName: '张三',
      members: [adminId, zhangSan.id],
      membersNames: ['超级管理员', '张三'],
      own_dept: rdDept.id,
      own_deptName: '研发部',
      depts: [rootDept.id, rdDept.id],
      deptsNames: ['总部', '研发部'],
      roles: [role.id],
      rolesNames: ['角色甲'],
    });

    // ---------- 3. 编辑回显：路由带 recordId 重新打开窗口，回显已选名称；修改后再次保存 ----------
    await page.goto(`/desktop?recordId=${recordId}`);
    await expect(page.locator(`.desktop-icon[data-menu-id="${menu.id}"]`)).toBeVisible();
    const restoredWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await page.waitForTimeout(300);
    if ((await restoredWin.count()) === 0) {
      await page.locator(`.desktop-icon[data-menu-id="${menu.id}"]`).dblclick();
    }
    await expect(restoredWin.getByTestId('form-runtime-view')).toBeVisible();
    await expect(restoredWin.getByTestId('runtime-mode')).toHaveText('编辑记录');
    await expect(restoredWin.getByTestId('runtime-record-id')).toContainText(`记录 ID：${recordId}`);
    await expect(restoredWin.getByTestId('runtime-field-owner')).toContainText('张三');
    await expect(restoredWin.getByTestId('runtime-field-members')).toContainText('超级管理员、张三');
    await expect(restoredWin.getByTestId('runtime-field-own_dept')).toContainText('研发部');
    await expect(restoredWin.getByTestId('runtime-field-depts')).toContainText('总部、研发部');
    await expect(restoredWin.getByTestId('runtime-field-roles')).toContainText('角色甲');

    // 再次保存：值保持不变
    await restoredWin.getByTestId('runtime-submit').click();
    await expect(restoredWin.getByTestId('runtime-save-success')).toContainText(`记录 ID：${recordId}`);
    const updated = (await apiGet(request, token, `/api/forms/${savedForm!.id}/records/${recordId}`)) as RecordBody;
    expect(updated).toMatchObject({
      owner: zhangSan.id,
      members: [adminId, zhangSan.id],
      depts: [rootDept.id, rdDept.id],
      roles: [role.id],
    });
  });
});
