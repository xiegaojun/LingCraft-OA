import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  adminToken,
  apiPut,
  cleanupTestData,
  fillControl,
  loginAsAdmin,
  openWindowByIcon,
  rightClickBlankDesktop,
  selectSvgIcon,
} from '../helpers';

const WEB_PORT = process.env.E2E_WEB_PORT || '4273';
const WEB_ORIGIN = `http://127.0.0.1:${WEB_PORT}`;
const TARGET_URL = `${WEB_ORIGIN}/__e2e__/svg-icon-target`;

function desktopIcon(page: Page, name: string): Locator {
  return page.locator('.desktop-icon').filter({ hasText: name });
}

function groupIcon(page: Page, name: string): Locator {
  return page.locator('.desktop-group-icon').filter({ hasText: name });
}

function menuRows(win: Locator): Locator {
  return win.getByTestId('menu-table').locator('.el-table__body tbody tr');
}

async function openAppManageWindow(page: Page): Promise<Locator> {
  const win = await openWindowByIcon(page, 'app-manage');
  await expect(win.getByTestId('menu-manage-page')).toBeVisible();
  return win;
}

async function submitMenuForm(page: Page): Promise<void> {
  await page.getByTestId('menu-form-submit').click();
  await expect(page.getByTestId('menu-form')).toBeHidden();
}

test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { buttons: true, menus: true });
  const token = await adminToken(request);
  await apiPut(request, token, '/api/settings', {
    theme: 'dark',
    desktopPrefs: { sortBy: 'default', viewMode: 'large', groups: [] },
    todoWidgetEnabled: true,
  });
});

test.describe('扁平彩色 SVG 图标体系（Seam B）', () => {
  test('内置应用桌面/任务栏/窗口标题渲染扁平彩色 SVG 图标，自带底板不叠加磁贴色块（大/小图标）', async ({ page }) => {
    await loginAsAdmin(page);

    // 内置菜单种子已迁移为 svg 图标：应用管理=app、表单设计=form、发布管理=release
    const cases = [
      ['应用管理', 'app'],
      ['表单设计', 'form'],
      ['发布管理', 'release'],
    ] as const;
    for (const [name, key] of cases) {
      const icon = desktopIcon(page, name).getByTestId('menu-icon');
      await expect(icon).toHaveAttribute('data-icon-type', 'svg');
      await expect(icon).toHaveAttribute('data-icon-name', key);
      await expect(icon.locator('svg')).toBeVisible();
    }

    // 大/小图标显示方式下均渲染 svg，磁贴背景透明（图标自带纯色方砖），svg 铺满磁贴尺寸
    const viewModes = [
      ['large', 'ctx-view-large', 48],
      ['small', 'ctx-view-small', 34],
    ] as const;
    for (const [mode, testid, size] of viewModes) {
      await rightClickBlankDesktop(page);
      await page.getByTestId('ctx-view').hover();
      await page.getByTestId(testid).click();
      await expect(page.getByTestId('desktop-icons')).toHaveAttribute('data-view-mode', mode);
      const glyph = desktopIcon(page, '应用管理').locator('.desktop-icon-glyph');
      const metrics = await glyph.evaluate((el) => {
        const style = getComputedStyle(el);
        return { background: style.backgroundColor, width: style.width, height: style.height };
      });
      expect(metrics.background).toBe('rgba(0, 0, 0, 0)');
      expect(metrics.width).toBe(`${size}px`);
      expect(metrics.height).toBe(`${size}px`);
      const iconMetrics = await desktopIcon(page, '应用管理')
        .getByTestId('menu-icon')
        .evaluate((el) => {
          const style = getComputedStyle(el);
          return { width: style.width, height: style.height };
        });
      expect(iconMetrics.width).toBe(`${size}px`);
      expect(iconMetrics.height).toBe(`${size}px`);
      await expect(desktopIcon(page, '应用管理').getByTestId('menu-icon').locator('svg')).toBeVisible();
    }

    // 打开窗口：窗口标题与任务栏窗口项按 svg 渲染
    await desktopIcon(page, '应用管理').dblclick();
    const win = page.locator('[data-testid="window"][data-menu-code="app-manage"]');
    await expect(win).toBeVisible();
    const titleIcon = win.getByTestId('window-titlebar').getByTestId('menu-icon');
    await expect(titleIcon).toHaveAttribute('data-icon-type', 'svg');
    await expect(titleIcon).toHaveAttribute('data-icon-name', 'app');
    await expect(titleIcon.locator('svg')).toBeVisible();
    await expect(
      page.getByTestId('taskbar-item').filter({ hasText: '应用管理' }).getByTestId('menu-icon'),
    ).toHaveAttribute('data-icon-type', 'svg');
    await win.getByTestId('window-close').click();
    await expect(win).toHaveCount(0);
  });

  test('自定义菜单图标选择器开放扁平彩色图标集：搜索/预览/保存/编辑回显，桌面与列表按 svg 渲染', async ({
    page,
    context,
  }) => {
    await context.route(TARGET_URL, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><html><body>svg-icon-target</body></html>',
      }),
    );
    await loginAsAdmin(page);
    const win = await openAppManageWindow(page);

    await win.getByTestId('menu-create-btn').click();
    await expect(page.getByTestId('menu-form')).toBeVisible();
    await page.getByTestId('menu-form-icon-type').getByText('扁平彩色图标', { exact: true }).click();

    // 选择器：按中文名搜索命中看板设计，网格预览为内联 SVG
    await page.getByTestId('menu-form-icon-svg-trigger').click();
    await expect(page.getByTestId('menu-form-icon-svg-panel')).toBeVisible();
    await page.getByTestId('menu-form-icon-svg-search').fill('看板');
    await expect(page.getByTestId('svg-icon-option-kanban')).toBeVisible();
    await expect(page.getByTestId('svg-icon-option-kanban').locator('svg')).toBeVisible();
    await page.getByTestId('svg-icon-option-kanban').click();
    const preview = page.getByTestId('menu-form-icon-preview').getByTestId('menu-icon');
    await expect(preview).toHaveAttribute('data-icon-type', 'svg');
    await expect(preview).toHaveAttribute('data-icon-name', 'kanban');
    await expect(preview.locator('svg')).toBeVisible();

    await page.getByTestId('menu-form-name').fill('彩色图标菜单');
    await page.getByTestId('menu-form-target').fill(TARGET_URL);
    await submitMenuForm(page);

    // 桌面与菜单管理列表按 svg 渲染
    const desktopIconEl = desktopIcon(page, '彩色图标菜单').getByTestId('menu-icon');
    await expect(desktopIconEl).toHaveAttribute('data-icon-type', 'svg');
    await expect(desktopIconEl).toHaveAttribute('data-icon-name', 'kanban');
    await expect(desktopIconEl.locator('svg')).toBeVisible();
    await win.getByTestId('menu-search-input').fill('彩色图标菜单');
    await win.getByTestId('menu-search-btn').click();
    await expect(menuRows(win).filter({ hasText: '彩色图标菜单' }).getByTestId('menu-icon')).toHaveAttribute(
      'data-icon-type',
      'svg',
    );

    // 编辑回显：svg 类型激活，选择器触发器显示已选图标中文名
    await menuRows(win).filter({ hasText: '彩色图标菜单' }).getByTestId('menu-edit-btn').click();
    await expect(page.getByTestId('menu-form')).toBeVisible();
    await expect(page.getByTestId('menu-form-icon-type').locator('.el-radio-button.is-active')).toHaveText(
      '扁平彩色图标',
    );
    await expect(page.getByTestId('menu-form-icon-svg-trigger')).toContainText('看板设计');
    // 改选另一枚图标（按键名搜索）并保存
    await selectSvgIcon(page, 'menu-form', 'flow');
    await submitMenuForm(page);
    await expect(desktopIcon(page, '彩色图标菜单').getByTestId('menu-icon')).toHaveAttribute('data-icon-name', 'flow');
  });

  test('桌面分组图标选择器开放扁平彩色图标集：新建分组按 svg 渲染', async ({ page }) => {
    await loginAsAdmin(page);
    await rightClickBlankDesktop(page);
    await page.getByTestId('ctx-add-group').click();
    await expect(page.getByTestId('group-form')).toBeVisible();
    await page.getByTestId('group-form-icon-type').getByText('扁平彩色图标', { exact: true }).click();
    await selectSvgIcon(page, 'group-form', 'file');
    const preview = page.getByTestId('group-form-icon-preview').getByTestId('menu-icon');
    await expect(preview).toHaveAttribute('data-icon-type', 'svg');
    await expect(preview).toHaveAttribute('data-icon-name', 'file');
    await page.getByTestId('group-form-name').fill('彩色分组');
    await fillControl(page.getByTestId('group-form-sort'), '15');
    await page.getByTestId('group-form-submit').click();
    await expect(page.getByTestId('group-form')).toBeHidden();

    const group = groupIcon(page, '彩色分组');
    await expect(group).toBeVisible();
    await expect(group.getByTestId('menu-icon')).toHaveAttribute('data-icon-type', 'svg');
    await expect(group.getByTestId('menu-icon')).toHaveAttribute('data-icon-name', 'file');
    await expect(group.getByTestId('menu-icon').locator('svg')).toBeVisible();
  });
});
