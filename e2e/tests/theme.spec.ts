import { expect, test, type Page } from '@playwright/test';
import {
  adminSession,
  adminToken,
  apiPost,
  apiPut,
  cleanupTestData,
  dragWindowBy,
  loginAsAdmin,
  openRuntimeMenu,
  openSettingsWindow,
  openWindowByIcon,
  pickSelectOption,
  windowFor,
} from '../helpers';

const DEFAULT_SETTINGS = {
  theme: 'dark',
  desktopPrefs: { sortBy: 'default', viewMode: 'large' },
  todoWidgetEnabled: true,
};

test.afterEach(async ({ request }) => {
  await cleanupTestData(request, {
    users: true,
    roles: true,
    menus: true,
    views: true,
    dashboards: true,
    flows: true,
    forms: true,
  });
  const token = await adminToken(request);
  await apiPut(request, token, '/api/settings', DEFAULT_SETTINGS);
});

/** 计算 rgb/rgba 字符串的相对亮度（0-255），用于断言深/浅主题表面明暗 */
function luminance(color: string): number {
  const channels = (color.match(/[\d.]+/g) ?? ['0', '0', '0']).slice(0, 3).map(Number);
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

async function elementBackground(page: Page, selector: string): Promise<string> {
  return page
    .locator(selector)
    .first()
    .evaluate((el) => getComputedStyle(el).backgroundColor);
}

async function hasClass(page: Page, className: string): Promise<boolean> {
  return page.evaluate((name) => document.documentElement.classList.contains(name), className);
}

test.describe('双主题（深色玄岩 / 浅色）（Seam B）', () => {
  test('浅色令牌随主题切换并覆盖 Element Plus 与 LogicFlow 画布；默认深色；登录页跟随当前主题', async ({ page }) => {
    test.setTimeout(120_000);

    // 默认深色：登录页品牌侧为深色表面
    await page.goto('/login');
    await expect(page).toHaveURL(/\/login$/);
    expect(await hasClass(page, 'dark')).toBe(true);
    expect(luminance(await elementBackground(page, '.login-brand'))).toBeLessThan(80);

    await loginAsAdmin(page);
    expect(luminance(await page.evaluate(() => getComputedStyle(document.body).backgroundColor))).toBeLessThan(80);

    // Element Plus 组件在深色下使用深色表面
    const userWin = await openWindowByIcon(page, 'user-manage');
    await expect(userWin.getByTestId('user-manage-page')).toBeVisible();
    expect(
      luminance(
        await userWin
          .locator('.el-input__wrapper')
          .first()
          .evaluate((el) => getComputedStyle(el).backgroundColor),
      ),
    ).toBeLessThan(80);

    // 切换到浅色：自定义语义令牌与 Element Plus 同步变为浅色表面（实体哑光、无玻璃）
    // 浮窗为桌面右上角预留了图标区空间，靠后的图标（设置/流程中心）换行到第二行；先把用户管理窗口拖到右下方腾出图标区再开设置
    await dragWindowBy(page, 'user-manage', 560, 260);
    const settingsWin = await openWindowByIcon(page, 'settings');
    await settingsWin.getByTestId('settings-theme-light').click();
    await expect.poll(() => hasClass(page, 'light')).toBe(true);
    await expect
      .poll(async () => luminance(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)))
      .toBeGreaterThan(180);
    await expect
      .poll(async () =>
        luminance(
          await page.getByTestId('desktop-icon-app-manage').evaluate((el) => getComputedStyle(el).backgroundColor),
        ),
      )
      .toBeGreaterThan(180);
    await expect
      .poll(async () =>
        luminance(
          await userWin
            .locator('.el-input__wrapper')
            .first()
            .evaluate((el) => getComputedStyle(el).backgroundColor),
        ),
      )
      .toBeGreaterThan(180);
    const backdropFilters = await page.evaluate(
      () =>
        Array.from(document.querySelectorAll('*')).filter((el) => getComputedStyle(el).backdropFilter !== 'none')
          .length,
    );
    expect(backdropFilters).toBe(0);

    // 浅色桌面：图标文字为深色可读文字（暖纸浅底 + 深字）
    const desktopLabelColor = await page
      .getByTestId('desktop-icon-app-manage')
      .locator('.desktop-icon-label')
      .evaluate((el) => getComputedStyle(el).color);
    expect(luminance(desktopLabelColor)).toBeLessThan(120);

    // 用户管理窗口浅色表格：表头浅色表面 + 深色文字
    const userHeaderCell = userWin.locator('.el-table th.el-table__cell').first();
    await expect(userHeaderCell).toBeVisible();
    expect(luminance(await userHeaderCell.evaluate((el) => getComputedStyle(el).backgroundColor))).toBeGreaterThan(180);
    expect(luminance(await userHeaderCell.evaluate((el) => getComputedStyle(el).color))).toBeLessThan(120);

    // 角色管理窗口浅色下正常渲染与可读（表头浅色表面 + 深色文字；主按钮为琥珀）
    const roleWin = await openWindowByIcon(page, 'role-manage');
    await expect(roleWin.getByTestId('role-manage-page')).toBeVisible();
    const roleHeaderCell = roleWin.locator('.el-table th.el-table__cell').first();
    await expect(roleHeaderCell).toBeVisible();
    expect(luminance(await roleHeaderCell.evaluate((el) => getComputedStyle(el).backgroundColor))).toBeGreaterThan(180);
    expect(luminance(await roleHeaderCell.evaluate((el) => getComputedStyle(el).color))).toBeLessThan(120);
    expect(await roleWin.getByTestId('role-create-btn').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(
      'rgb(245, 165, 36)',
    );
    await roleWin.getByTestId('window-close').click();
    await expect(roleWin).toHaveCount(0);

    // LogicFlow 画布容器与节点样式随主题同步（浅色画布 + 浅色节点填充）
    const flowWin = await openWindowByIcon(page, 'flow-design');
    await flowWin.getByTestId('flow-create-btn').click();
    await expect(flowWin.getByTestId('flow-designer')).toBeVisible();
    await expect
      .poll(async () =>
        luminance(await flowWin.locator('.lf-graph').evaluate((el) => getComputedStyle(el).backgroundColor)),
      )
      .toBeGreaterThan(180);
    await flowWin.getByTestId('flow-palette-start').click();
    const flowNode = flowWin.locator('[data-testid="flow-node"][data-node-type="start"]');
    await expect(flowNode).toBeVisible();
    const nodeFill = () =>
      flowNode.evaluate((el) => {
        const shape = el.querySelector('circle, ellipse, path, rect, polygon');
        return shape ? getComputedStyle(shape).fill : '';
      });
    const lightFill = await nodeFill();
    expect(luminance(lightFill)).toBeGreaterThan(180);

    // 切回深色：LogicFlow 画布底色与节点填充随主题重绘
    await page.locator('[data-testid="taskbar-item"][data-menu-code="settings"]').click();
    await expect(settingsWin).toBeVisible();
    await settingsWin.getByTestId('settings-theme-dark').click();
    await expect.poll(() => hasClass(page, 'dark')).toBe(true);
    await expect
      .poll(async () =>
        luminance(await flowWin.locator('.lf-graph').evaluate((el) => getComputedStyle(el).backgroundColor)),
      )
      .toBeLessThan(80);
    await expect.poll(nodeFill).not.toBe(lightFill);
    expect(luminance(await nodeFill())).toBeLessThan(120);

    // 登录页跟随当前主题：浅色主题下退出登录，登录页品牌侧为浅色表面
    await page.locator('[data-testid="taskbar-item"][data-menu-code="settings"]').click();
    await settingsWin.getByTestId('settings-theme-light').click();
    await expect.poll(() => hasClass(page, 'light')).toBe(true);
    await page.getByTestId('logout').click();
    await expect(page).toHaveURL(/\/login$/);
    await expect.poll(() => hasClass(page, 'light')).toBe(true);
    expect(await hasClass(page, 'dark')).toBe(false);
    expect(luminance(await elementBackground(page, '.login-brand'))).toBeGreaterThan(180);

    // 未登录状态下按本地缓存应用浅色主题，不出现深色类
    await page.reload();
    await expect(page.getByTestId('login-submit')).toBeVisible();
    await expect.poll(() => hasClass(page, 'light')).toBe(true);
    expect(await hasClass(page, 'dark')).toBe(false);
  });

  test('VXE 数据表格随主题切换：深色表头/表体/分页不再白底，浅色保持现状（S4）', async ({ page, request }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '主题VXE运行单',
      fields: [
        {
          name: 'vx',
          label: 'VXE产品',
          type: 'vxeTable',
          tableConfig: {
            columns: [
              { field: 'id', label: '编号', width: 80 },
              { field: 'name', label: '名称' },
            ],
            rows: [
              { id: 1, name: '铅笔' },
              { id: 2, name: '橡皮' },
              { id: 3, name: '钢笔' },
            ],
            pageSize: 2,
            selectable: 'multi',
            rowKey: 'id',
            tree: false,
          },
        },
      ],
      layout: [{ type: 'field', name: 'vx' }],
    })) as { id: number };
    const menu = (await apiPost(request, token, '/api/menus', {
      name: '主题VXE运行',
      icon: '🧮',
      sort: 259,
      contentType: 'form',
      target: String(form.id),
    })) as { id: number };

    await loginAsAdmin(page);
    const runtimeWin = await openRuntimeMenu(page, menu.id);
    const table = runtimeWin.locator('.vxe-table').first();
    const header = table.locator('.vxe-table--header-wrapper').first();
    const body = table.locator('.vxe-table--body-wrapper').first();
    const pager = runtimeWin.locator('.vxe-pager').first();
    await expect(header).toBeVisible();
    await expect(body).toBeVisible();
    await expect(pager).toBeVisible();

    // 深色主题：vxe 官方主题属性为 dark，表头/表体为深色表面；
    // 分页条无独立底色（随深色窗口背景），文字色随 vxe 官方主题变为浅色文字
    expect(await page.evaluate(() => document.documentElement.getAttribute('data-vxe-ui-theme'))).toBe('dark');
    expect(luminance(await header.evaluate((el) => getComputedStyle(el).backgroundColor))).toBeLessThan(80);
    expect(luminance(await body.evaluate((el) => getComputedStyle(el).backgroundColor))).toBeLessThan(80);
    expect(luminance(await pager.evaluate((el) => getComputedStyle(el).color))).toBeGreaterThan(150);

    // 切换浅色（无需刷新）：主题属性与表头/表体回到浅色现状，分页文字回到深色
    const settingsWin = await openSettingsWindow(page);
    await settingsWin.getByTestId('settings-theme-light').click();
    await expect.poll(() => hasClass(page, 'light')).toBe(true);
    await expect
      .poll(async () => page.evaluate(() => document.documentElement.getAttribute('data-vxe-ui-theme')))
      .toBe('light');
    await expect
      .poll(async () => luminance(await header.evaluate((el) => getComputedStyle(el).backgroundColor)))
      .toBeGreaterThan(180);
    await expect
      .poll(async () => luminance(await body.evaluate((el) => getComputedStyle(el).backgroundColor)))
      .toBeGreaterThan(180);
    await expect
      .poll(async () => luminance(await pager.evaluate((el) => getComputedStyle(el).color)))
      .toBeLessThan(150);
  });

  test('Element Plus 实心主色为琥珀 --lc-signal 且派生阶梯为真实色阶（ADR-0016），主按钮无蓝色回归', async ({
    page,
  }) => {
    await loginAsAdmin(page);
    expect(await hasClass(page, 'dark')).toBe(true);
    const win = await openWindowByIcon(page, 'settings');
    await expect(win.getByTestId('settings-page')).toBeVisible();
    const primaryBtn = win.getByTestId('settings-open-profile');

    const primaryTokens = async (): Promise<Record<string, string>> =>
      page.evaluate(() => {
        const style = getComputedStyle(document.documentElement);
        const names = [
          '--lc-signal',
          '--el-color-primary',
          '--el-color-primary-rgb',
          '--el-color-primary-light-3',
          '--el-color-primary-light-5',
          '--el-color-primary-light-7',
          '--el-color-primary-light-8',
          '--el-color-primary-light-9',
          '--el-color-primary-dark-2',
        ];
        return Object.fromEntries(names.map((name) => [name, style.getPropertyValue(name).trim()]));
      });
    const buttonColors = async (): Promise<{ background: string; border: string }> =>
      primaryBtn.evaluate((el) => {
        const style = getComputedStyle(el);
        return { background: style.backgroundColor, border: style.borderColor };
      });
    const expectAmberPrimary = async (label: string): Promise<void> => {
      const tokens = await primaryTokens();
      expect(tokens['--lc-signal'], `${label} --lc-signal`).toBe('#f5a524');
      // 实心主色仍为琥珀；派生 light-* 为独立浅阶色（不折叠回主色），dark-2 为更亮填充
      expect(tokens['--el-color-primary'], `${label} --el-color-primary`).toBe(tokens['--lc-signal']);
      const tints = [
        '--el-color-primary-light-3',
        '--el-color-primary-light-5',
        '--el-color-primary-light-7',
        '--el-color-primary-light-8',
        '--el-color-primary-light-9',
      ].map((name) => tokens[name]);
      expect(new Set(tints).size, `${label} light-* 阶梯互不相同`).toBe(tints.length);
      for (const tint of tints) {
        expect(tint, `${label} light-* 不得折叠为实心主色`).not.toBe(tokens['--lc-signal']);
      }
      expect(tokens['--el-color-primary-dark-2']).not.toBe(tokens['--lc-signal']);
      expect(tokens['--el-color-primary-rgb'], `${label} --el-color-primary-rgb`).toBe('245, 165, 36');
      const colors = await buttonColors();
      expect(colors.background, `${label} primary button background`).toBe('rgb(245, 165, 36)');
      expect(colors.border, `${label} primary button border`).toBe('rgb(245, 165, 36)');
      expect(colors.background, `${label} no Element blue regression`).not.toBe('rgb(64, 158, 255)');
    };

    await expectAmberPrimary('dark');

    // 切换浅色：实心主色保持琥珀，light-* 切换为浅琥珀色阶，主按钮保持琥珀
    await win.getByTestId('settings-theme-light').click();
    await expect.poll(() => hasClass(page, 'light')).toBe(true);
    await expectAmberPrimary('light');
  });

  test('看板图表（ECharts）调色板按当前主题取色并在切换主题时重绘', async ({ page, request }) => {
    test.setTimeout(120_000);
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '主题订单',
      tableName: 'e2e_theme_order',
      fields: [
        {
          name: 'status',
          label: '状态',
          type: 'select',
          options: [
            { label: '待处理', value: 'todo' },
            { label: '已完成', value: 'done' },
          ],
        },
      ],
    })) as { id: number };
    await apiPost(request, token, `/api/forms/${form.id}/records`, { status: 'todo' });
    await apiPost(request, token, `/api/forms/${form.id}/records`, { status: 'done' });

    await loginAsAdmin(page);
    const settingsWin = await openWindowByIcon(page, 'settings');
    const designWin = await openWindowByIcon(page, 'dashboard-design');
    await expect(designWin).toBeVisible();
    await designWin.getByTestId('window-maximize').click();
    await designWin.getByTestId('dashboard-create-btn').click();
    const designer = designWin.getByTestId('dashboard-designer');
    await expect(designer).toBeVisible();

    await designer.getByTestId('dashboard-add-bar').click();
    const barCard = designer.locator('[data-testid="dashboard-chart-card"][data-chart-type="bar"]');
    await expect(barCard).toHaveCount(1);
    await pickSelectOption(page, 'chart-config-form', '主题订单');
    await pickSelectOption(page, 'chart-config-dimension', '状态（status）');
    await designer.getByTestId('chart-config-preview').click();
    const chart = barCard.locator('.dash-chart');
    await expect(chart).toHaveAttribute('data-chart-state', 'ready');
    await expect(barCard.locator('canvas')).toHaveCount(1);

    const snapshot = () =>
      page.evaluate(() => {
        const canvas = document.querySelector(
          '[data-testid="dashboard-chart-card"] canvas',
        ) as HTMLCanvasElement | null;
        return canvas ? canvas.toDataURL() : '';
      });
    const darkImage = await snapshot();
    expect(darkImage.length).toBeGreaterThan(100);

    // 浅色主题：图表按浅色调色板重绘（canvas 像素内容变化）
    await page.locator('[data-testid="taskbar-item"][data-menu-code="settings"]').click();
    await expect(settingsWin).toBeVisible();
    await settingsWin.getByTestId('settings-theme-light').click();
    await expect.poll(() => hasClass(page, 'light')).toBe(true);
    await expect.poll(snapshot).not.toBe(darkImage);
    const lightImage = await snapshot();

    // 切回深色：再次重绘回深色调色板
    await page.locator('[data-testid="taskbar-item"][data-menu-code="settings"]').click();
    await expect(settingsWin).toBeVisible();
    await settingsWin.getByTestId('settings-theme-dark').click();
    await expect.poll(() => hasClass(page, 'dark')).toBe(true);
    await expect.poll(snapshot).not.toBe(lightImage);
    expect(await windowFor(page, 'settings').isVisible()).toBe(true);
  });
});
