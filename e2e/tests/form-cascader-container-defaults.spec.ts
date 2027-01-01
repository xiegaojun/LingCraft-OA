import { expect, test } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiGetList,
  cleanupTestData,
  clickDesignerToolbar,
  clickPaletteExact,
  fillRight,
  loginAsAdmin,
  openDesignerForNewForm,
  rightItem,
  windowFor,
} from '../helpers';

/** 票 #141：默认规则合法：级联与容器（ADR-0030） */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { menus: true, forms: true });
});

interface SavedRuleNode {
  type?: string;
  _fc_drag_tag?: string;
  field?: string;
  title?: string;
  props?: Record<string, unknown>;
  children?: unknown[];
}

interface SavedForm {
  id: number;
  name: string;
  rule: SavedRuleNode[];
}

function optionDepth(options: unknown): number {
  if (!Array.isArray(options) || options.length === 0) return 0;
  let depth = 1;
  for (const item of options) {
    if (item && typeof item === 'object' && 'children' in item) {
      depth = Math.max(depth, 1 + optionDepth((item as { children: unknown }).children));
    }
  }
  return depth;
}

test.describe('默认规则合法：级联与容器（#141）', () => {
  test('拖入级联选择直接保存成功，默认选项不超过 2 层，服务端深度上限 6 仍拒绝', async ({ page, request }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);
    await loginAsAdmin(page);
    const designer = await openDesignerForNewForm(page, '级联默认规则单', 'e2e_t141_cascader');
    const designWin = windowFor(page, 'form-design');

    await clickPaletteExact(designer, '级联选择');
    await expect(rightItem(designer, '选项数据')).toBeVisible();

    await clickDesignerToolbar(designer, '保存');
    await expect(designWin.getByTestId('form-table')).toBeVisible();
    const forms = await apiGetList<SavedForm>(request, token, '/api/forms');
    const listed = forms.find((form) => form.name === '级联默认规则单')!;
    expect(listed).toBeTruthy();
    const saved = (await apiGet(request, token, `/api/forms/${listed.id}`)) as SavedForm;
    const cascader = saved.rule.find((node) => node.type === 'cascader');
    expect(cascader).toBeTruthy();
    const options = cascader!.props?.options;
    expect(optionDepth(options)).toBeGreaterThanOrEqual(1);
    expect(optionDepth(options)).toBeLessThanOrEqual(2);

    // 服务端深度上限 6 不放宽：构造 7 层选项应被原有规则拒绝
    let deep = [{ label: '深层', value: 'deep' }];
    for (let i = 0; i < 7; i += 1) {
      deep = [{ label: `层${i}`, value: `v${i}`, children: deep }];
    }
    const deepRule = saved.rule.map((node) =>
      node.type === 'cascader' ? { ...node, props: { ...node.props, options: deep } } : node,
    );
    const badRes = await request.put(`/api/forms/${saved.id}`, {
      headers: { Authorization: `Bearer ${token}` },
      data: { name: saved.name, rule: deepRule },
    });
    const badBody = (await badRes.json()) as { message: string };
    expect(badRes.status(), JSON.stringify(badBody)).toBe(400);
    expect(badBody.message).toContain('配置嵌套层级不能超过 6 层');
  });

  test('子表单、表格表单、表格布局拖入直接保存成功并预置可编辑子项，删光后服务端仍拒绝', async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);
    await loginAsAdmin(page);
    const designer = await openDesignerForNewForm(page, '容器默认规则单', 'e2e_t141_containers');
    const designWin = windowFor(page, 'form-design');

    await clickPaletteExact(designer, '单行文本');
    await fillRight(designer, '字段 ID', 'title');
    await clickPaletteExact(designer, '子表单');
    await clickPaletteExact(designer, '表格表单');
    await clickPaletteExact(designer, '表格布局');

    await clickDesignerToolbar(designer, '保存');
    await expect(designWin.getByTestId('form-table')).toBeVisible();
    const forms = await apiGetList<SavedForm>(request, token, '/api/forms');
    const listed = forms.find((form) => form.name === '容器默认规则单')!;
    expect(listed).toBeTruthy();
    const saved = (await apiGet(request, token, `/api/forms/${listed.id}`)) as SavedForm;

    const group = saved.rule.find((node) => node.type === 'group');
    expect(group?.props?.rule?.length, '子表单应预置至少 1 个子字段').toBeGreaterThanOrEqual(1);
    const tableForm = saved.rule.find((node) => node.type === 'tableForm');
    const columns = tableForm?.props?.columns as Array<{ rule?: unknown[] }> | undefined;
    expect(columns?.length, '表格表单应预置至少 1 列').toBeGreaterThanOrEqual(1);
    expect(columns![0].rule?.length, '表格表单列应预置至少 1 个子字段').toBeGreaterThanOrEqual(1);
    const fcTable = saved.rule.find((node) => node.type === 'fcTable');
    expect(fcTable?.children?.length, '表格布局应预置至少 1 个单元格').toBeGreaterThanOrEqual(1);

    // 删光预置子项后，服务端仍按原有规则拒绝并提示
    const expectReject = async (rule: unknown[], message: string) => {
      const res = await request.put(`/api/forms/${saved.id}`, {
        headers: { Authorization: `Bearer ${token}` },
        data: { name: saved.name, rule },
      });
      const body = (await res.json()) as { message: string };
      expect(res.status(), JSON.stringify(body)).toBe(400);
      expect(body.message).toContain(message);
    };
    const emptyGroup = saved.rule.map((node) =>
      node.type === 'group' ? { ...node, props: { ...node.props, rule: [] } } : node,
    );
    await expectReject(emptyGroup, '子表单「子表单」至少需要一个子字段');
    const emptyTableForm = saved.rule.map((node) =>
      node.type === 'tableForm' ? { ...node, props: { ...node.props, columns: [] } } : node,
    );
    await expectReject(emptyTableForm, '表格表单「表格表单」至少需要一个子字段');
    const emptyColumn = saved.rule.map((node) =>
      node.type === 'tableForm'
        ? { ...node, props: { ...node.props, columns: [{ label: '名称', rule: [] }] } }
        : node,
    );
    await expectReject(emptyColumn, '表格表单第 1 列至少需要一个子字段');
    const emptyFcTable = saved.rule.map((node) =>
      node.type === 'fcTable' ? { ...node, children: [] } : node,
    );
    await expectReject(emptyFcTable, '表格布局至少需要一个单元格');
    await expectReject([], '请至少添加一个字段');
  });

  test('预置子项可在设计器内编辑与删除，删光后保存触发服务端原有提示', async ({ page }) => {
    test.setTimeout(240_000);
    await loginAsAdmin(page);
    const designer = await openDesignerForNewForm(page, '容器子项编辑单', 'e2e_t141_edit');

    await clickPaletteExact(designer, '子表单');
    await clickPaletteExact(designer, '表格表单');
    await clickPaletteExact(designer, '表格布局');

    const subFieldTool = designer.locator('._fd-group-drag ._fd-drag-tool').first();
    await expect(subFieldTool).toBeVisible();
    await subFieldTool.click();
    await expect(rightItem(designer, '字段名称')).toBeVisible();
    await fillRight(designer, '字段名称', '品名');
    await expect(subFieldTool).toContainText('品名');

    await subFieldTool.locator('._fd-drag-r > ._fd-drag-danger').click();
    await clickDesignerToolbar(designer, '保存');
    await expect(designer.getByTestId('designer-error')).toContainText('子表单「子表单」至少需要一个子字段');
  });
});
