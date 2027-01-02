import { expect, test } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiGetList,
  apiPost,
  cleanupFileData,
  cleanupTestData,
  clickDesignerToolbar,
  clickPaletteExact,
  loginAsAdmin,
  openDesignerForNewForm,
  openRuntimeMenu,
  windowFor,
  type LayoutNode,
} from '../helpers';

/** 1×1 PNG，用于验证富文本图片上传进入平台文件域 */
const PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64',
);

const RICH_HTML =
  '<p style="text-align:center"><strong>加粗标题</strong></p>' +
  '<ul><li>列表项</li></ul>' +
  '<table><tbody><tr><th colspan="2">表头</th></tr><tr><td>单元格</td></tr></tbody></table>' +
  '<p><a href="https://example.com" target="_blank">链接</a></p>' +
  '<svg/onload="window.__lcRichSvg=1"><img/src=x/onerror="window.__lcRichImg=1">';

test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { menus: true, forms: true });
  await cleanupFileData(request);
});

test.describe('富文本运行时对齐 wangEditor v4（Seam B）', () => {
  test('运行时工具栏与设计态一致，白名单保留格式/图片上传并随记录保存回显', async ({ page, request }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);
    const created = (await apiPost(request, token, '/api/forms', {
      name: '富文本对齐运行单',
      rule: [{ type: 'fcEditor', _fc_drag_tag: 'fcEditor', field: 'content', title: '富文本' }],
      option: {},
      settings: {},
    })) as { id: number };
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '富文本对齐菜单',
      icon: '📝',
      sort: 19,
      contentType: 'form',
      target: String(created.id),
    })) as { id: number };
    const record = (await apiPost(request, token, `/api/forms/${created.id}/records`, {
      content: RICH_HTML,
    })) as { id: number };

    await loginAsAdmin(page);
    const runtimeWin = await openRuntimeMenu(page, menu.id);
    await page.goto(`/desktop?recordId=${record.id}`);
    await expect(runtimeWin.getByTestId('form-runtime-view')).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-mode')).toHaveText('编辑记录');

    // 工具栏与设计态官方 fcEditor（wangEditor v4 默认菜单）一致
    const toolbar = runtimeWin.locator('.w-e-toolbar');
    await expect(toolbar).toBeVisible();
    for (const title of ['标题', '加粗', '序列', '图片', '表格', '链接']) {
      await expect(toolbar.locator(`.w-e-menu[data-title="${title}"]`)).toHaveCount(1);
    }

    // DOMPurify 白名单保留 wangEditor 输出的样式、加粗、列表、表格、链接，同时清洗 XSS
    const editable = runtimeWin.getByTestId('runtime-richtext-content');
    await expect(editable).toHaveAttribute('contenteditable', 'true');
    await expect(editable.locator('strong')).toContainText('加粗标题');
    await expect(editable.locator('p[style*="text-align"]')).toHaveCount(1);
    await expect(editable.locator('ul li')).toContainText('列表项');
    await expect(editable.locator('table th[colspan="2"]')).toContainText('表头');
    await expect(editable.locator('a[href="https://example.com"]')).toContainText('链接');
    await expect(editable.locator('svg, [onload], [onerror]')).toHaveCount(0);
    expect(await page.evaluate(() => Boolean((window as unknown as Record<string, unknown>).__lcRichSvg))).toBe(false);
    expect(await page.evaluate(() => Boolean((window as unknown as Record<string, unknown>).__lcRichImg))).toBe(false);

    // 运行时图片上传进入平台文件接口并插入编辑器
    await toolbar.locator('.w-e-menu[data-title="图片"]').click();
    await runtimeWin.locator('.w-e-panel-container input[type="file"]').setInputFiles({
      name: 'runtime-rich.png',
      mimeType: 'image/png',
      buffer: PNG_BUFFER,
    });
    const insertedImg = editable.locator('img[src^="/files/"]');
    await expect(insertedImg).toHaveCount(1);
    const imgSrc = await insertedImg.getAttribute('src');
    expect(imgSrc).toBeTruthy();

    await runtimeWin.getByTestId('runtime-submit').click();
    const saved = (await apiGet(request, token, `/api/forms/${created.id}/records/${record.id}`)) as {
      content: string;
    };
    expect(saved.content).toContain('<strong>加粗标题</strong>');
    expect(saved.content).toContain('<table>');
    expect(saved.content).toContain(imgSrc!);
    expect(saved.content).not.toContain('<svg');

    // 保存后重开编辑：图片与格式回显、仍可继续编辑且无事件属性
    await page.goto(`/desktop?recordId=${record.id}`);
    await expect(runtimeWin.getByTestId('form-runtime-view')).toBeVisible();
    const reopened = runtimeWin.getByTestId('runtime-richtext-content');
    await expect(reopened.locator('img[src^="/files/"]')).toHaveCount(1);
    await expect(reopened.locator('strong')).toContainText('加粗标题');
    await expect(reopened.locator('[onerror], [onload], svg')).toHaveCount(0);
    await expect(runtimeWin.locator('.w-e-toolbar')).toBeVisible();
  });

  test('设计态富文本图片上传接平台文件接口，保存后运行时一致显示', async ({ page, request }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);
    await loginAsAdmin(page);
    const designer = await openDesignerForNewForm(page, '富文本对齐设计单', 'e2e_rich_text_wangeditor');
    const designWin = windowFor(page, 'form-design');
    await clickPaletteExact(designer, '富文本');

    const designToolbar = designWin.locator('.w-e-toolbar');
    await expect(designToolbar).toBeVisible();
    await expect(designToolbar.locator('.w-e-menu[data-title="图片"]')).toHaveCount(1);
    await designToolbar.locator('.w-e-menu[data-title="图片"]').click();
    await designWin.locator('.w-e-panel-container input[type="file"]').setInputFiles({
      name: 'designer-rich.png',
      mimeType: 'image/png',
      buffer: PNG_BUFFER,
    });
    await expect(designWin.locator('.w-e-text img[src^="/files/"]')).toHaveCount(1);

    await clickDesignerToolbar(designer, '保存');
    await expect(designWin.getByTestId('form-table')).toBeVisible();
    const forms = await apiGetList<{ id: number; name: string; layout: LayoutNode[] }>(request, token, '/api/forms');
    const saved = forms.find((form) => form.name === '富文本对齐设计单');
    expect(saved).toBeTruthy();
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '富文本对齐设计菜单',
      icon: '📝',
      sort: 20,
      contentType: 'form',
      target: String(saved!.id),
    })) as { id: number };

    const runtimeWin = await openRuntimeMenu(page, menu.id);
    await expect(runtimeWin.locator('.w-e-toolbar .w-e-menu[data-title="加粗"]')).toHaveCount(1);
    await expect(runtimeWin.locator('.w-e-text img[src^="/files/"]')).toHaveCount(1);
  });
});
