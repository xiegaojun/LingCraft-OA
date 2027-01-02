import { expect, test, type Locator } from '@playwright/test';
import { adminSession, apiPost, cleanupTestData, loginAsAdmin, openRuntimeMenu } from '../helpers';

/** 票 #151：运行时空容器（分组/卡片/网格/弹性布局/等分弹性布局/布局单元）保有最小高度并显示浅色占位提示 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { menus: true, forms: true });
});

/** 读取元素 ::before 伪元素 content（占位提示为纯 CSS 呈现，文本不在 DOM 内） */
async function beforeContent(target: Locator): Promise<string> {
  return target.evaluate((el) => {
    const content = getComputedStyle(el, '::before').content;
    return content === 'none' || content === 'normal' ? '' : content.slice(1, -1);
  });
}

test.describe('运行时空容器占位（#151，Seam B）', () => {
  test('空分组/卡片/网格/弹性布局/等分弹性布局/布局单元保有最小高度并显示占位提示', async ({ page, request }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '空容器占位单',
      tableName: 'e2e_t151_empty_container',
      rule: [
        { type: 'input', field: 'title', title: '标题' },
        { type: 'subForm', _fc_drag_tag: 'subForm', title: '空分组', props: { rule: [] } },
        {
          type: 'fcRow',
          _fc_drag_tag: 'fcRow',
          props: { gutter: 12 },
          children: [
            { type: 'col', _fc_drag_tag: 'col', props: { span: 12 }, children: [] },
            { type: 'col', _fc_drag_tag: 'col', props: { span: 12 }, children: [] },
          ],
        },
        {
          type: 'lcFlex',
          props: { direction: 'row', justify: 'start', align: 'stretch', wrap: true, gap: 12 },
          children: [],
        },
        { type: 'lcFlex2', props: { cols: 2, gap: 12 }, children: [] },
        { type: 'lcCell', props: { span: 12 }, children: [] },
        { type: 'elCard', props: { header: '空卡片' }, children: [] },
      ],
    })) as { id: number };
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '空容器占位运行',
      icon: '🧪',
      sort: 255,
      contentType: 'form',
      target: String(form.id),
    })) as { id: number };

    await loginAsAdmin(page);
    const win = await openRuntimeMenu(page, menu.id);

    // 空「分组」：不再塌缩为约 40px 小条，body 保有最小高度并显示占位提示
    const groupBody = win.getByTestId('runtime-group').locator('.el-card__body');
    await expect(groupBody).toBeVisible();
    expect(await beforeContent(groupBody)).toBe('空分组');
    expect((await groupBody.boundingBox())!.height).toBeGreaterThanOrEqual(48);

    // 空「网格」：每个空列可见并显示占位提示，行整体有高度
    const grid = win.getByTestId('runtime-grid');
    await expect(grid).toBeAttached();
    const gridCols = grid.locator('.el-col');
    await expect(gridCols).toHaveCount(2);
    expect(await beforeContent(gridCols.nth(0))).toBe('空网格');
    expect(await beforeContent(gridCols.nth(1))).toBe('空网格');
    expect((await grid.boundingBox())!.height).toBeGreaterThanOrEqual(40);

    // 空「弹性布局」「等分弹性布局」「布局单元」「原生卡片」：可见且各有占位提示
    const flex = win.getByTestId('runtime-flex');
    expect(await beforeContent(flex)).toBe('空弹性布局');
    expect((await flex.boundingBox())!.height).toBeGreaterThanOrEqual(40);

    const flex2 = win.getByTestId('runtime-flex2');
    expect(await beforeContent(flex2)).toBe('空等分布局');
    expect((await flex2.boundingBox())!.height).toBeGreaterThanOrEqual(40);

    const cell = win.getByTestId('runtime-cell');
    expect(await beforeContent(cell)).toBe('空布局单元');
    expect((await cell.boundingBox())!.height).toBeGreaterThanOrEqual(40);

    const cardBody = win.locator('.form-runtime .el-card:not(.runtime-group) > .el-card__body');
    await expect(cardBody).toBeVisible();
    expect(await beforeContent(cardBody)).toBe('空卡片');
    expect((await cardBody.boundingBox())!.height).toBeGreaterThanOrEqual(48);
  });
});
