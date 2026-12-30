import { expect, test } from '@playwright/test';
import { adminSession, apiGet, apiPost, cleanupTestData, loginAsAdmin, runtimeFormItem } from '../helpers';

/** 组件联动执行器（#109）用例后清理：菜单 → 软删表单 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { menus: true, forms: true });
});

test.describe('表单组件联动统一执行器（#109 Seam B）', () => {
  test('规范动作 visible/hide/disable/enable、后条覆盖前条、handle 脚本条件，隐藏字段不渲染/不校验/不入参', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    const rule = [
      {
        type: 'input',
        _fc_drag_tag: 'input',
        field: 'mode',
        title: '模式',
        control: [
          { rule: ['a'], condition: '==', value: 'show', method: 'visible' },
          { rule: ['b'], condition: '==', value: 'hide', method: 'hide' },
          { rule: ['c'], condition: '==', value: 'disable', method: 'disable' },
          { rule: ['d'], condition: '==', value: 'enable', method: 'enable' },
          // 同条件同目标：后条覆盖前条（e 最终 visible，g 最终 hide）
          { rule: ['e'], condition: '==', value: 'order', method: 'hide' },
          { rule: ['e'], condition: '==', value: 'order', method: 'visible' },
          { rule: ['g'], condition: '==', value: 'order', method: 'visible' },
          { rule: ['g'], condition: '==', value: 'order', method: 'hide' },
          // handle 脚本条件：模式以 go 开头时隐藏 f
          { rule: ['f'], method: 'hide', handle: "$FNX:return String($inject).startsWith('go');" },
        ],
      },
      { type: 'input', _fc_drag_tag: 'input', field: 'a', title: '必填A', $required: true },
      { type: 'input', _fc_drag_tag: 'input', field: 'b', title: '隐藏B' },
      { type: 'input', _fc_drag_tag: 'input', field: 'c', title: '禁用C' },
      { type: 'input', _fc_drag_tag: 'input', field: 'd', title: '启用D' },
      { type: 'input', _fc_drag_tag: 'input', field: 'e', title: '覆盖E' },
      { type: 'input', _fc_drag_tag: 'input', field: 'f', title: '脚本F' },
      { type: 'input', _fc_drag_tag: 'input', field: 'g', title: '覆盖G' },
    ];
    const created = (await apiPost(request, token, '/api/forms', { name: '联动执行器单', rule })) as { id: number };
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '联动执行器',
      icon: '🔗',
      sort: 249,
      contentType: 'form',
      target: String(created.id),
    })) as { id: number };

    await loginAsAdmin(page);
    await page.goto('/desktop');
    await page.locator(`.desktop-icon[data-menu-id="${menu.id}"]`).dblclick();
    const runtimeWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(runtimeWin.getByTestId('form-runtime-view')).toBeVisible();
    await runtimeWin.getByTestId('window-maximize').click();
    await expect(runtimeWin.getByTestId('runtime-form-name')).toHaveText('联动执行器单');

    const field = (name: string) => runtimeWin.getByTestId(`runtime-field-${name}`);
    const fillField = async (name: string, value: string): Promise<void> => {
      await field(name).fill(value);
    };

    // ---------- 1. 初始（模式为空）：visible 不成立即隐藏；enable 不成立即禁用；按序覆盖 ----------
    await expect(runtimeFormItem(runtimeWin, 'a')).toHaveCount(0);
    await expect(runtimeFormItem(runtimeWin, 'b')).toBeVisible();
    await expect(field('c')).toBeEnabled();
    await expect(field('d')).toBeDisabled();
    await expect(runtimeFormItem(runtimeWin, 'd')).toBeVisible();
    await expect(runtimeFormItem(runtimeWin, 'e')).toHaveCount(0);
    await expect(runtimeFormItem(runtimeWin, 'f')).toBeVisible();
    await expect(runtimeFormItem(runtimeWin, 'g')).toBeVisible();

    // 预填值：b（随后隐藏，验证隐藏不渲染但值保留）、c（随后禁用，验证禁用保留值）、d（启用后填写）
    await fillField('b', 'b1');
    await fillField('c', 'c1');

    // hide 成立 → b 隐藏（卸载）
    await fillField('mode', 'hide');
    await expect(runtimeFormItem(runtimeWin, 'b')).toHaveCount(0);

    // disable 成立 → c 可见但不可编辑且保留值；b 恢复显示
    await fillField('mode', 'disable');
    await expect(runtimeFormItem(runtimeWin, 'b')).toBeVisible();
    await expect(runtimeFormItem(runtimeWin, 'c')).toBeVisible();
    await expect(field('c')).toBeDisabled();
    await expect(field('c')).toHaveValue('c1');

    // enable 成立 → d 解除禁用可编辑；disable 不成立 → c 恢复可编辑
    await fillField('mode', 'enable');
    await expect(field('c')).toBeEnabled();
    await expect(field('d')).toBeEnabled();
    await fillField('d', 'd1');

    // 多条规则按顺序生效（后条覆盖前条）：e 可见（hide 被后条 visible 覆盖）、g 隐藏（visible 被后条 hide 覆盖）
    await fillField('mode', 'order');
    await expect(runtimeFormItem(runtimeWin, 'e')).toBeVisible();
    await expect(runtimeFormItem(runtimeWin, 'g')).toHaveCount(0);

    // handle 脚本条件：模式以 go 开头 → f 隐藏；其他模式恢复可见
    await fillField('mode', 'go-now');
    await expect(runtimeFormItem(runtimeWin, 'f')).toHaveCount(0);
    await fillField('mode', 'show');
    await expect(runtimeFormItem(runtimeWin, 'f')).toBeVisible();

    // ---------- 2. visible 成立 → a 显示并参与必填校验；隐藏字段仍不校验（e/g 隐藏） ----------
    await expect(runtimeFormItem(runtimeWin, 'a')).toBeVisible();
    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(runtimeFormItem(runtimeWin, 'a').locator('.el-form-item__error')).toContainText('必填A');
    await fillField('a', 'a1');
    await fillField('f', 'f1');

    // 保存：未隐藏字段（含禁用字段 d）入参；隐藏字段 e/g 不入参
    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toBeVisible();
    const recordsPage = (await apiGet(request, token, `/api/forms/${created.id}/records?page=1&pageSize=10`)) as {
      list: Array<Record<string, unknown>>;
      total: number;
    };
    expect(recordsPage.total).toBe(1);
    expect(recordsPage.list[0]).toMatchObject({
      mode: 'show',
      a: 'a1',
      b: 'b1',
      c: 'c1',
      d: 'd1',
      e: null,
      f: 'f1',
      g: null,
    });

    // ---------- 3. 重置后验证：隐藏字段跳过必填且不随保存入参提交（历史值保留） ----------
    await runtimeWin.getByTestId('runtime-reset-button').click();
    await expect(runtimeFormItem(runtimeWin, 'a')).toHaveCount(0);
    await fillField('b', 'b2');
    await fillField('mode', 'hide');
    await expect(runtimeFormItem(runtimeWin, 'b')).toHaveCount(0);
    // a 为必填但 visible 不成立（隐藏），不填写也可保存；b 隐藏前已填 b2 但隐藏不入参，历史值 b1 保留
    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toBeVisible();
    const afterReset = (await apiGet(request, token, `/api/forms/${created.id}/records?page=1&pageSize=10`)) as {
      list: Array<Record<string, unknown>>;
      total: number;
    };
    expect(afterReset.total).toBe(1);
    expect(afterReset.list[0]).toMatchObject({
      id: recordsPage.list[0].id,
      mode: 'hide',
      a: 'a1',
      b: 'b1',
      c: null,
      d: null,
      e: null,
      f: null,
      g: null,
    });
  });
});
