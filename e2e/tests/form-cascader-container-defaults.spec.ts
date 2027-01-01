import { expect, test } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiGetList,
  cleanupTestData,
  clickDesignerToolbar,
  clickPaletteExact,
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
});
