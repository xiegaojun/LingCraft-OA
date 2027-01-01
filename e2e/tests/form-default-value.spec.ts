import { expect, test } from '@playwright/test';
import {
  adminToken,
  apiGet,
  apiPost,
  cleanupTestData,
  loginAsAdmin,
  openRuntimeMenu,
} from '../helpers';

test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { menus: true, forms: true });
});

interface FormFieldBody {
  name: string;
  label: string;
  type: string;
  defaultValue: unknown;
}

interface FormBody {
  id: number;
  name: string;
  fields: FormFieldBody[];
}

interface RecordBody {
  id: number;
  title: string | null;
  amount: number | null;
  enabled: boolean | null;
  tags: string[] | null;
  secret: string | null;
}

/** 创建带派生默认值的表单与菜单夹具：rule.value 为设计器原值，fields[].defaultValue 由服务端转换派生 */
async function createDefaultValueFixture(
  request: import('@playwright/test').APIRequestContext,
  suffix: string,
) {
  const token = await adminToken(request);
  const form = (await apiPost(request, token, '/api/forms', {
    name: `运行时默认值注入单${suffix}`,
    tableName: `e2e_runtime_default${suffix}`,
    rule: [
      { type: 'input', field: 'title', title: '标题', value: '默认标题', props: {} },
      { type: 'inputNumber', field: 'amount', title: '数量', value: '42', props: {} },
      { type: 'switch', field: 'enabled', title: '启用', value: 'true', props: {} },
      {
        type: 'checkbox',
        field: 'tags',
        title: '标签',
        value: '选项01,选项02',
        options: [
          { label: '选项01', value: '选项01' },
          { label: '选项02', value: '选项02' },
          { label: '选项03', value: '选项03' },
        ],
        props: {},
      },
      { type: 'lcHidden', field: 'secret', title: '隐藏值', value: '默认隐藏', props: {} },
    ],
  })) as FormBody;
  const menu = (await apiPost(request, token, '/api/menus', {
    name: '运行时默认值注入菜单',
    icon: '📝',
    sort: 244,
    contentType: 'form',
    target: String(form.id),
  })) as { id: number };
  return { token, form, menu };
}

test.describe('运行时默认值注入（票 #142，Seam B）', () => {
  test('新建表单按派生 fields[].defaultValue 预填；修改后「重置」恢复默认值；保存落库含隐藏域默认值', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const { token, form, menu } = await createDefaultValueFixture(request, '_new');

    const detail = (await apiGet(request, token, `/api/forms/${form.id}`)) as FormBody;
    const byName = new Map(detail.fields.map((field) => [field.name, field.defaultValue]));
    expect(byName.get('title')).toBe('默认标题');
    expect(byName.get('amount')).toBe(42);
    expect(byName.get('enabled')).toBe(true);
    expect(byName.get('tags')).toEqual(['选项01', '选项02']);
    expect(byName.get('secret')).toBe('默认隐藏');

    await loginAsAdmin(page);
    const runtimeWin = await openRuntimeMenu(page, menu.id);
    await expect(runtimeWin.getByTestId('runtime-field-title')).toHaveValue('默认标题');
    await expect(runtimeWin.getByTestId('runtime-field-amount').locator('input')).toHaveValue('42');
    await expect(runtimeWin.getByTestId('runtime-field-enabled')).toHaveClass(/is-checked/);
    const tagsItem = runtimeWin.locator('.el-form-item').filter({ hasText: '标签' }).first();
    await expect(tagsItem.locator('.el-checkbox.is-checked')).toHaveCount(2);
    await expect(tagsItem.locator('.el-checkbox.is-checked').filter({ hasText: '选项01' })).toHaveCount(1);
    await expect(tagsItem.locator('.el-checkbox.is-checked').filter({ hasText: '选项02' })).toHaveCount(1);
    await expect(tagsItem.locator('.el-checkbox.is-checked').filter({ hasText: '选项03' })).toHaveCount(0);

    // 修改后点「重置」：按默认值恢复，不残留临时输入
    await runtimeWin.getByTestId('runtime-field-title').fill('临时标题');
    await expect(runtimeWin.getByTestId('runtime-field-title')).toHaveValue('临时标题');
    await runtimeWin.getByTestId('runtime-reset-button').click();
    await expect(runtimeWin.getByTestId('runtime-field-title')).toHaveValue('默认标题');
    await expect(runtimeWin.getByTestId('runtime-field-amount').locator('input')).toHaveValue('42');

    // 未手动录入直接保存：派生默认值（含隐藏域）落库
    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toContainText('保存成功');
    const recordId = Number(/(\d+)/.exec(await runtimeWin.getByTestId('runtime-record-id').innerText())![1]);
    const record = (await apiGet(request, token, `/api/forms/${form.id}/records/${recordId}`)) as RecordBody;
    expect(record).toMatchObject({
      title: '默认标题',
      amount: 42,
      enabled: true,
      secret: '默认隐藏',
    });
    expect(record.tags).toEqual(expect.arrayContaining(['选项01', '选项02']));
  });

  test('编辑已有记录：用户主动清空的空值不被默认值覆盖；点击「重置」按默认值恢复', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const { token, form, menu } = await createDefaultValueFixture(request, '_edit');
    // 显式传入空值（非 undefined）保存：服务端不套用默认值，模拟用户主动清空后保存的记录
    const created = (await apiPost(request, token, `/api/forms/${form.id}/records`, {
      title: '',
      amount: null,
      enabled: false,
      tags: [],
      secret: '',
    })) as RecordBody;
    expect(created.id).toBeGreaterThan(0);

    await loginAsAdmin(page);
    await openRuntimeMenu(page, menu.id);
    await page.goto(`/desktop?recordId=${created.id}`);
    const runtimeWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(runtimeWin.getByTestId('runtime-mode')).toHaveText('编辑记录');
    await expect(runtimeWin.getByTestId('runtime-field-title')).toHaveValue('');
    await expect(runtimeWin.getByTestId('runtime-field-amount').locator('input')).toHaveValue('');
    await expect(runtimeWin.getByTestId('runtime-field-enabled')).not.toHaveClass(/is-checked/);
    const tagsItem = runtimeWin.locator('.el-form-item').filter({ hasText: '标签' }).first();
    await expect(tagsItem.locator('.el-checkbox.is-checked')).toHaveCount(0);

    // 窗口刷新（重新加载记录与组件）：仍保持已保存空值，不回填默认值
    await runtimeWin.getByTestId('window-refresh').click();
    await expect(runtimeWin.getByTestId('runtime-mode')).toHaveText('编辑记录');
    await expect(runtimeWin.getByTestId('runtime-field-title')).toHaveValue('');
    await expect(runtimeWin.getByTestId('runtime-field-amount').locator('input')).toHaveValue('');

    // 「重置」显式回到派生默认值
    await runtimeWin.getByTestId('runtime-reset-button').click();
    await expect(runtimeWin.getByTestId('runtime-field-title')).toHaveValue('默认标题');
    await expect(runtimeWin.getByTestId('runtime-field-amount').locator('input')).toHaveValue('42');
    await expect(runtimeWin.getByTestId('runtime-field-enabled')).toHaveClass(/is-checked/);
    await expect(tagsItem.locator('.el-checkbox.is-checked')).toHaveCount(2);
  });
});
