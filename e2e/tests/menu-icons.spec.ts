import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  adminToken,
  apiPut,
  cleanupFileData,
  cleanupTestData,
  loginAsAdmin,
  openWindowByIcon,
  rightClickBlankDesktop,
} from '../helpers';

const WEB_PORT = process.env.E2E_WEB_PORT || '4273';
const WEB_ORIGIN = `http://127.0.0.1:${WEB_PORT}`;
const TARGET_URL = `${WEB_ORIGIN}/__e2e__/menu-icon-target`;

/** 1x1 透明 PNG（有效图片字节） */
const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

async function openAppManageWindow(page: Page): Promise<Locator> {
  const win = await openWindowByIcon(page, 'app-manage');
  await expect(win.getByTestId('menu-manage-page')).toBeVisible();
  return win;
}

function menuRows(win: Locator): Locator {
  return win.getByTestId('menu-table').locator('.el-table__body tbody tr');
}

function desktopIcon(page: Page, name: string): Locator {
  return page.locator('.desktop-icon').filter({ hasText: name });
}

function windowForName(page: Page, name: string): Locator {
  return page.locator('[data-testid="window"]').filter({ hasText: name });
}

function taskbarItemForName(page: Page, name: string): Locator {
  return page.getByTestId('taskbar-item').filter({ hasText: name });
}

async function submitMenuForm(page: Page): Promise<void> {
  await page.getByTestId('menu-form-submit').click();
  await expect(page.getByTestId('menu-form')).toBeHidden();
}

test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { buttons: true, menus: true });
  await cleanupFileData(request);
  const token = await adminToken(request);
  await apiPut(request, token, '/api/settings', {
    theme: 'dark',
    desktopPrefs: { sortBy: 'default', viewMode: 'large', groups: [] },
    todoWidgetEnabled: true,
  });
});

test.describe('菜单图标三来源（Seam B）', () => {
  test('文字、Element 图标与上传图片菜单在桌面、任务栏、窗口标题与搜索下拉正确渲染', async ({ page, context }) => {
    await context.route(TARGET_URL, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><html><body>icon-target</body></html>',
      }),
    );
    await loginAsAdmin(page);
    const win = await openAppManageWindow(page);

    // 1) 文字/emoji 图标（默认图标类型）
    await win.getByTestId('menu-create-btn').click();
    await expect(page.getByTestId('menu-form')).toBeVisible();
    await expect(page.getByTestId('menu-form-icon-type').locator('.el-radio-button.is-active')).toHaveText('文字');
    await page.getByTestId('menu-form-name').fill('文字图标菜单');
    await page.getByTestId('menu-form-icon').fill('🧭');
    await page.getByTestId('menu-form-target').fill(TARGET_URL);
    await submitMenuForm(page);
    const textDesktopIcon = desktopIcon(page, '文字图标菜单').getByTestId('menu-icon');
    await expect(textDesktopIcon).toHaveAttribute('data-icon-type', 'text');
    await expect(textDesktopIcon).toHaveText('🧭');

    // 2) Element 图标：选择器带搜索与网格预览
    await win.getByTestId('menu-create-btn').click();
    await page.getByTestId('menu-form-icon-type').getByText('Element 图标', { exact: true }).click();
    await page.getByTestId('menu-form-icon-element-trigger').click();
    await expect(page.getByTestId('menu-form-icon-element-panel')).toBeVisible();
    await page.getByTestId('menu-form-icon-element-search').fill('Setting');
    await expect(page.getByTestId('element-icon-option-Setting')).toBeVisible();
    await page.getByTestId('element-icon-option-Setting').click();
    const elementPreview = page.getByTestId('menu-form-icon-preview').getByTestId('menu-icon');
    await expect(elementPreview).toHaveAttribute('data-icon-type', 'element');
    await expect(elementPreview.locator('svg')).toBeVisible();
    await page.getByTestId('menu-form-name').fill('Element图标菜单');
    await page.getByTestId('menu-form-target').fill(TARGET_URL);
    await submitMenuForm(page);
    const elementDesktopIcon = desktopIcon(page, 'Element图标菜单').getByTestId('menu-icon');
    await expect(elementDesktopIcon).toHaveAttribute('data-icon-type', 'element');
    await expect(elementDesktopIcon).toHaveAttribute('data-icon-name', 'Setting');
    await expect(elementDesktopIcon.locator('svg')).toBeVisible();

    // 3) 上传图片图标：非图片被拒绝（前端提示，不产生预览）；PNG 上传成功并回填预览
    await win.getByTestId('menu-create-btn').click();
    await page.getByTestId('menu-form-icon-type').getByText('上传图片', { exact: true }).click();
    const fileInput = page.getByTestId('menu-form-icon-editor').locator('input[type="file"]');
    await fileInput.setInputFiles({ name: 'bad.txt', mimeType: 'text/plain', buffer: Buffer.from('not an image') });
    await expect(
      page.locator('.el-message--error').filter({ hasText: '仅支持 PNG/JPG/WebP 格式的图片' }),
    ).toBeVisible();
    await expect(page.getByTestId('menu-form-icon-preview').getByTestId('menu-icon')).toHaveCount(0);
    await fileInput.setInputFiles({ name: 'menu-icon.png', mimeType: 'image/png', buffer: PNG_BYTES });
    const imagePreview = page.getByTestId('menu-form-icon-preview').getByTestId('menu-icon');
    await expect(imagePreview).toHaveAttribute('data-icon-type', 'image');
    await expect(imagePreview).toHaveAttribute('src', /^\/files\/[0-9a-f-]{36}$/);
    const imageSrc = await imagePreview.getAttribute('src');
    await page.getByTestId('menu-form-name').fill('图片图标菜单');
    await page.getByTestId('menu-form-target').fill(TARGET_URL);
    await submitMenuForm(page);

    const imageDesktopIcon = desktopIcon(page, '图片图标菜单').getByTestId('menu-icon');
    await expect(imageDesktopIcon).toHaveAttribute('data-icon-type', 'image');
    await expect(imageDesktopIcon).toHaveAttribute('src', imageSrc!);
    // 图片直链真实可加载（文件域上传归档后可访问）
    await expect
      .poll(async () => imageDesktopIcon.evaluate((el) => (el as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);

    // 菜单管理列表按类型渲染图标（新建菜单排序值靠后，按名称搜索后在当前页验证）
    await win.getByTestId('menu-search-input').fill('Element图标菜单');
    await win.getByTestId('menu-search-btn').click();
    await expect(menuRows(win).filter({ hasText: 'Element图标菜单' }).getByTestId('menu-icon')).toHaveAttribute(
      'data-icon-type',
      'element',
    );
    await win.getByTestId('menu-search-input').fill('图片图标菜单');
    await win.getByTestId('menu-search-btn').click();
    await expect(menuRows(win).filter({ hasText: '图片图标菜单' }).getByTestId('menu-icon')).toHaveAttribute(
      'data-icon-type',
      'image',
    );

    // 桌面显示方式（小图标/大图标）均按类型渲染
    await win.getByTestId('window-close').click();
    await expect(page.getByTestId('window')).toHaveCount(0);
    const viewModes = [
      ['small', 'ctx-view-small'],
      ['large', 'ctx-view-large'],
    ] as const;
    for (const [mode, testid] of viewModes) {
      await rightClickBlankDesktop(page);
      await page.getByTestId('ctx-view').hover();
      await page.getByTestId(testid).click();
      await expect(page.getByTestId('desktop-icons')).toHaveAttribute('data-view-mode', mode);
      await expect(desktopIcon(page, '图片图标菜单').getByTestId('menu-icon')).toHaveAttribute(
        'data-icon-type',
        'image',
      );
      await expect(desktopIcon(page, 'Element图标菜单').getByTestId('menu-icon')).toHaveAttribute(
        'data-icon-type',
        'element',
      );

      // 图片图标桌面去底色：磁贴背景透明，图片尺寸与圆角与大/小图标一致（48px/r11、34px/r9）
      const expected = mode === 'large' ? { size: 48, radius: 11 } : { size: 34, radius: 9 };
      const imageGlyph = desktopIcon(page, '图片图标菜单').locator('.desktop-icon-glyph');
      const glyphMetrics = await imageGlyph.evaluate((el) => {
        const style = getComputedStyle(el);
        return {
          background: style.backgroundColor,
          width: style.width,
          height: style.height,
          radius: style.borderRadius,
        };
      });
      expect(glyphMetrics.background).toBe('rgba(0, 0, 0, 0)');
      expect(glyphMetrics.width).toBe(`${expected.size}px`);
      expect(glyphMetrics.height).toBe(`${expected.size}px`);
      expect(glyphMetrics.radius).toBe(`${expected.radius}px`);
      const imageIconMetrics = await desktopIcon(page, '图片图标菜单')
        .getByTestId('menu-icon')
        .evaluate((el) => {
          const style = getComputedStyle(el);
          return { width: style.width, height: style.height, radius: style.borderRadius };
        });
      expect(imageIconMetrics.width).toBe(`${expected.size}px`);
      expect(imageIconMetrics.height).toBe(`${expected.size}px`);
      expect(imageIconMetrics.radius).toBe(`${expected.radius}px`);
      // 文字与 Element 图标仍显示磁贴色块背景
      const textGlyphBg = await desktopIcon(page, '文字图标菜单')
        .locator('.desktop-icon-glyph')
        .evaluate((el) => getComputedStyle(el).backgroundColor);
      expect(textGlyphBg).not.toBe('rgba(0, 0, 0, 0)');
      const elementGlyphBg = await desktopIcon(page, 'Element图标菜单')
        .locator('.desktop-icon-glyph')
        .evaluate((el) => getComputedStyle(el).backgroundColor);
      expect(elementGlyphBg).not.toBe('rgba(0, 0, 0, 0)');
    }

    // 打开三种图标的窗口：窗口标题与任务栏窗口项按类型渲染
    const openCases = [
      ['文字图标菜单', 'text'],
      ['Element图标菜单', 'element'],
      ['图片图标菜单', 'image'],
    ] as const;
    for (const [name, type] of openCases) {
      await desktopIcon(page, name).dblclick();
      const menuWin = windowForName(page, name);
      await expect(menuWin).toBeVisible();
      const titleIcon = menuWin.getByTestId('window-titlebar').getByTestId('menu-icon');
      await expect(titleIcon).toHaveAttribute('data-icon-type', type);
      if (type === 'element') {
        await expect(titleIcon.locator('svg')).toBeVisible();
      }
      if (type === 'image') {
        await expect(titleIcon).toHaveAttribute('src', imageSrc!);
      }
      await expect(taskbarItemForName(page, name).getByTestId('menu-icon')).toHaveAttribute('data-icon-type', type);
      await menuWin.getByTestId('window-close').click();
      await expect(menuWin).toHaveCount(0);
    }

    // 任务栏搜索下拉：菜单项按类型渲染图标
    await page.getByTestId('menu-search').fill('图标菜单');
    for (const [name, type] of openCases) {
      const row = page.locator('.search-row').filter({ hasText: name });
      await expect(row.getByTestId('menu-icon')).toHaveAttribute('data-icon-type', type);
    }
    await expect(
      page.locator('.search-row').filter({ hasText: '图片图标菜单' }).getByTestId('menu-icon'),
    ).toHaveAttribute('src', imageSrc!);
    await page.getByTestId('menu-search').press('Escape');
  });

  test('编辑菜单回显图标类型与图标值，并可切换为 Element 图标', async ({ page, context }) => {
    await context.route(TARGET_URL, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><html><body>icon-target</body></html>',
      }),
    );
    await loginAsAdmin(page);
    const win = await openAppManageWindow(page);

    // 新建文字图标菜单
    await win.getByTestId('menu-create-btn').click();
    await expect(page.getByTestId('menu-form')).toBeVisible();
    await page.getByTestId('menu-form-name').fill('切换图标菜单');
    await page.getByTestId('menu-form-icon').fill('🌐');
    await page.getByTestId('menu-form-target').fill(TARGET_URL);
    await submitMenuForm(page);
    await expect(desktopIcon(page, '切换图标菜单').getByTestId('menu-icon')).toHaveAttribute('data-icon-type', 'text');

    // 编辑：回显文字图标类型与图标值（新建菜单排序值靠后，按名称搜索后定位）
    await win.getByTestId('menu-search-input').fill('切换图标菜单');
    await win.getByTestId('menu-search-btn').click();
    await menuRows(win).filter({ hasText: '切换图标菜单' }).getByTestId('menu-edit-btn').click();
    await expect(page.getByTestId('menu-form')).toBeVisible();
    await expect(page.getByTestId('menu-form-icon-type').locator('.el-radio-button.is-active')).toHaveText('文字');
    await expect(page.getByTestId('menu-form-icon')).toHaveValue('🌐');

    // 切换为 Element 图标并保存
    await page.getByTestId('menu-form-icon-type').getByText('Element 图标', { exact: true }).click();
    await page.getByTestId('menu-form-icon-element-trigger').click();
    await page.getByTestId('menu-form-icon-element-search').fill('grid');
    await page.getByTestId('element-icon-option-Grid').click();
    await submitMenuForm(page);

    // 列表与桌面按 Element 图标渲染
    await expect(menuRows(win).filter({ hasText: '切换图标菜单' }).getByTestId('menu-icon')).toHaveAttribute(
      'data-icon-type',
      'element',
    );
    const desktopIconEl = desktopIcon(page, '切换图标菜单').getByTestId('menu-icon');
    await expect(desktopIconEl).toHaveAttribute('data-icon-type', 'element');
    await expect(desktopIconEl).toHaveAttribute('data-icon-name', 'Grid');

    // 再次打开编辑：回显 Element 图标类型与图标名
    await menuRows(win).filter({ hasText: '切换图标菜单' }).getByTestId('menu-edit-btn').click();
    await expect(page.getByTestId('menu-form')).toBeVisible();
    await expect(page.getByTestId('menu-form-icon-type').locator('.el-radio-button.is-active')).toHaveText(
      'Element 图标',
    );
    await expect(page.getByTestId('menu-form-icon-element-trigger')).toContainText('Grid');
    await page.getByTestId('menu-form-cancel').click();
    await expect(page.getByTestId('menu-form')).toBeHidden();
  });
});
