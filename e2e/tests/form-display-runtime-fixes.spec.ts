import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiPost,
  cleanupTestData,
  loginAsAdmin,
  openRuntimeMenu,
} from '../helpers';

/** #143 展示组件运行时修复用例后清理测试数据 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { menus: true, forms: true });
});

async function drawStroke(page: Page, canvas: Locator, x1: number, y1: number, x2: number, y2: number): Promise<void> {
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  expect(box).toBeTruthy();
  await page.mouse.move(box!.x + x1, box!.y + y1);
  await page.mouse.down();
  await page.mouse.move(box!.x + x2, box!.y + y2, { steps: 6 });
  await page.mouse.up();
}

async function canvasInk(canvas: Locator): Promise<number> {
  return canvas.evaluate((el) => {
    const target = el as HTMLCanvasElement;
    const ctx = target.getContext('2d');
    if (!ctx) return 0;
    const pixels = ctx.getImageData(0, 0, target.width, target.height).data;
    let count = 0;
    for (let i = 3; i < pixels.length; i += 4) {
      if (pixels[i] > 0) count += 1;
    }
    return count;
  });
}

test.describe('展示组件运行时修复（#143，Seam B）', () => {
  test('手写签名编辑态：已有 data URL 重绘到画布，未重绘直接保存不丢签名，重绘后覆盖', async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '签名回显修复单',
      tableName: 'e2e_display_sig_fix',
      fields: [
        { name: 'title', label: '标题', type: 'input' },
        { name: 'sign', label: '签名', type: 'signaturePad' },
      ],
      layout: [{ type: 'field', name: 'title' }, { type: 'field', name: 'sign' }],
    })) as { id: number };
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '签名回显运行',
      icon: '✍️',
      sort: 253,
      contentType: 'form',
      target: String(form.id),
    })) as { id: number };

    await loginAsAdmin(page);
    const runtimeWin = await openRuntimeMenu(page, menu.id);
    const canvas = runtimeWin.getByTestId('runtime-signature-sign');
    await drawStroke(page, canvas, 20, 30, 120, 70);
    await expect(runtimeWin.getByTestId('runtime-signature-preview-sign')).toBeVisible();
    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toBeVisible();
    const recordId = Number(/(\d+)/.exec(await runtimeWin.getByTestId('runtime-record-id').innerText())![1]);
    const recordUrl = `/api/forms/${form.id}/records/${recordId}`;
    const original = (await apiGet(request, token, recordUrl)) as { sign: string };
    expect(original.sign).toMatch(/^data:image\/png;base64,/);

    // 编辑已有记录：画布应回显已有签名（非仅缩略图）
    await page.goto(`/desktop?recordId=${recordId}`);
    const editWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(editWin.getByTestId('runtime-mode')).toHaveText('编辑记录');
    const editCanvas = editWin.getByTestId('runtime-signature-sign');
    await expect(editCanvas).toBeVisible();
    await expect.poll(() => canvasInk(editCanvas)).toBeGreaterThan(20);

    // 未重绘直接保存：原有签名不丢失
    await editWin.getByTestId('runtime-submit').click();
    await expect(editWin.getByTestId('runtime-save-success')).toBeVisible();
    const afterSave = (await apiGet(request, token, recordUrl)) as { sign: string };
    expect(afterSave.sign).toBe(original.sign);

    // 清除后重绘：保存为新签名
    await editWin.getByTestId('runtime-signature-clear-sign').click();
    await drawStroke(page, editCanvas, 180, 25, 260, 85);
    await editWin.getByTestId('runtime-submit').click();
    await expect(editWin.getByTestId('runtime-save-success')).toBeVisible();
    const redrawn = (await apiGet(request, token, recordUrl)) as { sign: string };
    expect(redrawn.sign).toMatch(/^data:image\/png;base64,/);
    expect(redrawn.sign).not.toBe(original.sign);
  });

  test('水印：运行时水印区域占满整行宽度并可见', async ({ page, request }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '水印宽度修复单',
      tableName: 'e2e_display_watermark_fix',
      fields: [{ name: 'title', label: '标题', type: 'input' }],
      layout: [
        { type: 'field', name: 'title' },
        { type: 'watermark', content: '内部资料' },
      ],
    })) as { id: number };
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '水印宽度运行',
      icon: '💧',
      sort: 254,
      contentType: 'form',
      target: String(form.id),
    })) as { id: number };

    await loginAsAdmin(page);
    const runtimeWin = await openRuntimeMenu(page, menu.id);
    const watermark = runtimeWin.getByTestId('runtime-watermark');
    const area = watermark.locator('.runtime-watermark-area');
    await expect(area).toBeVisible();
    const width = (await area.boundingBox())!.width;
    // 以同表单普通字段输入控件宽度作为整行宽度基准
    const fullRowWidth = (await runtimeWin.getByTestId('runtime-field-title').boundingBox())!.width;
    expect(fullRowWidth).toBeGreaterThan(300);
    expect(width).toBeGreaterThan(fullRowWidth - 4);
  });

  test('链接下划线：存储保持 boolean，勾选时运行时始终显示下划线且无 Element Plus boolean 弃用警告', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '链接下划线修复单',
      tableName: 'e2e_display_link_fix',
      fields: [{ name: 'title', label: '标题', type: 'input' }],
      layout: [
        { type: 'field', name: 'title' },
        { type: 'link', content: '始终下划线', href: '/docs', underline: true },
        { type: 'link', content: '无下划线', href: '/help', underline: false },
      ],
    })) as { id: number; layout: Array<Record<string, unknown>> };
    expect(form.layout.find((node) => node.content === '始终下划线')).toMatchObject({ underline: true });
    expect(form.layout.find((node) => node.content === '无下划线')).toMatchObject({ underline: false });

    const warnings: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'warning' || message.type() === 'error') warnings.push(message.text());
    });

    const menu = (await apiPost(request, token, '/api/menus', {
      name: '链接下划线运行',
      icon: '🔗',
      sort: 255,
      contentType: 'form',
      target: String(form.id),
    })) as { id: number };

    await loginAsAdmin(page);
    const runtimeWin = await openRuntimeMenu(page, menu.id);
    const underlined = runtimeWin.getByTestId('runtime-link').filter({ hasText: '始终下划线' }).locator('a');
    const plain = runtimeWin.getByTestId('runtime-link').filter({ hasText: '无下划线' }).locator('a');
    await expect(underlined).toBeVisible();
    await expect(underlined).toHaveClass(/is-underline/);
    expect(await underlined.evaluate((el) => getComputedStyle(el, '::after').borderBottomWidth)).toBe('1px');
    await expect(plain).not.toHaveClass(/is-underline/);
    expect(await plain.evaluate((el) => getComputedStyle(el, '::after').borderBottomWidth)).toBe('0px');
    expect(warnings.filter((text) => text.includes('underline option (boolean)'))).toEqual([]);
  });
});
