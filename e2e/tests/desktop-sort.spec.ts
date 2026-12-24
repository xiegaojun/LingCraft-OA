import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  adminToken,
  apiGet,
  apiPut,
  cleanupTestData,
  loginAsAdmin,
  menuIdByCode,
  openSettingsWindow,
  pickSelectOption,
  rightClickBlankDesktop,
} from '../helpers';

interface PrefsBody {
  sortBy: 'default' | 'custom' | 'name' | 'type';
  viewMode: 'large' | 'small';
  groups: Array<{ id: string; name: string; icon: string; iconType: string; sort: number; menuIds: number[] }>;
  customOrder: string[];
}

interface SettingsBody {
  desktopPrefs: PrefsBody;
}

/** 读取当前桌面顶层图标稳定 key（menu:<id> 或 group:<id>）顺序 */
async function topLevelKeys(page: Page): Promise<string[]> {
  return page
    .getByTestId('desktop-icons')
    .locator(':scope > .desktop-icon')
    .evaluateAll((els) =>
      els.map((el) =>
        el.getAttribute('data-group-id')
          ? `group:${el.getAttribute('data-group-id')}`
          : `menu:${el.getAttribute('data-menu-id')}`,
      ),
    );
}

async function fetchPrefs(request: Parameters<typeof adminToken>[0]): Promise<PrefsBody> {
  const token = await adminToken(request);
  const settings = (await apiGet(request, token, '/api/settings')) as SettingsBody;
  return settings.desktopPrefs;
}

/** 鼠标真实 HTML5 拖拽：从源中心按住移动到指定屏幕坐标松手 */
async function mouseDragTo(
  page: Page,
  source: Locator,
  x: number,
  y: number,
  beforeRelease?: () => Promise<void>,
): Promise<void> {
  const box = await source.boundingBox();
  if (!box) throw new Error('drag source has no bounding box');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 6, box.y + box.height / 2 + 6, { steps: 3 });
  await page.mouse.move(x, y, { steps: 16 });
  if (beforeRelease) await beforeRelease();
  await page.mouse.up();
}

test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { menus: true });
  const token = await adminToken(request);
  await apiPut(request, token, '/api/settings', {
    theme: 'dark',
    desktopPrefs: { sortBy: 'default', viewMode: 'large', groups: [], customOrder: [] },
    todoWidgetEnabled: true,
  });
});

test.describe('桌面手动拖拽排序（Seam B）', () => {
  test('顶层图标拖到目标右侧重排：显示插入指示线、自动切 custom 持久化、刷新后顺序保持', async ({ page, request }) => {
    const token = await adminToken(request);
    await apiPut(request, token, '/api/settings', {
      desktopPrefs: { sortBy: 'default', customOrder: [], groups: [] },
    });
    await loginAsAdmin(page);
    await expect(page.getByTestId('desktop-icon-app-manage')).toBeVisible();

    const initialKeys = await topLevelKeys(page);
    expect(initialKeys.length).toBeGreaterThanOrEqual(4);
    const [firstKey, , thirdKey] = initialKeys;
    const firstLocator = page.getByTestId('desktop-icons').locator(`:scope > [data-testid]`).first();
    const thirdLocator = page.getByTestId('desktop-icons').locator(`:scope > [data-testid]`).nth(2);
    const thirdBox = await thirdLocator.boundingBox();
    expect(thirdBox).not.toBeNull();

    await mouseDragTo(
      page,
      firstLocator,
      thirdBox!.x + thirdBox!.width * 0.85,
      thirdBox!.y + thirdBox!.height / 2,
      async () => {
        // 插入位置指示线出现在第 3 个图标右缘
        await expect(thirdLocator).toHaveAttribute('data-drop-side', 'after');
        const indicatorBg = await thirdLocator.evaluate((el) => getComputedStyle(el, '::after').backgroundColor);
        expect(indicatorBg).not.toBe('rgba(0, 0, 0, 0)');
      },
    );

    const expectedTop3 = [initialKeys[1], thirdKey, firstKey];
    await expect.poll(() => topLevelKeys(page).then((keys) => keys.slice(0, 3))).toEqual(expectedTop3);
    await expect(page.getByTestId('desktop')).toHaveAttribute('data-sort-mode', 'custom');

    const prefs = await fetchPrefs(request);
    expect(prefs.sortBy).toBe('custom');
    expect(prefs.customOrder.slice(0, 3)).toEqual(expectedTop3);

    // 刷新页面后顺序仍为新顺序
    await page.reload();
    await expect(page.getByTestId('desktop-icon-app-manage')).toBeVisible();
    await expect.poll(() => topLevelKeys(page).then((keys) => keys.slice(0, 3))).toEqual(expectedTop3);
    await expect(page.getByTestId('desktop')).toHaveAttribute('data-sort-mode', 'custom');
  });

  test('customOrder 部分键与不可见旧 key 容错：未列入项追加末尾，右键切默认排序保留 customOrder，再切回手动', async ({
    page,
    request,
  }) => {
    const token = await adminToken(request);
    await loginAsAdmin(page);
    await expect(page.getByTestId('desktop-icon-app-manage')).toBeVisible();
    const defaultKeys = await topLevelKeys(page);
    expect(defaultKeys.length).toBeGreaterThanOrEqual(5);

    // 预置 custom 排序：只列第 3、第 1 项，另加一个不存在/不可见的旧菜单 key
    const customOrder = [defaultKeys[2], 'menu:999999999', defaultKeys[0]];
    await apiPut(request, token, '/api/settings', { desktopPrefs: { sortBy: 'custom', customOrder } });
    await page.reload();
    await expect(page.getByTestId('desktop')).toHaveAttribute('data-sort-mode', 'custom');
    const expectedExact = [
      defaultKeys[2],
      defaultKeys[0],
      ...defaultKeys.filter((k, idx) => idx > 0 && k !== defaultKeys[2]),
    ];
    await expect.poll(() => topLevelKeys(page)).toEqual(expectedExact);

    // 右键 → 排序方式 → 默认排序：恢复后端 sort 顺序且不删除 customOrder
    await rightClickBlankDesktop(page);
    await page.getByTestId('ctx-sort').hover();
    await page.getByTestId('ctx-sort-default').click();
    await expect(page.getByTestId('desktop')).toHaveAttribute('data-sort-mode', 'default');
    await expect.poll(() => topLevelKeys(page)).toEqual(defaultKeys);
    let prefs = await fetchPrefs(request);
    expect(prefs.sortBy).toBe('default');
    expect(prefs.customOrder).toEqual(customOrder);

    // 右键 → 手动排序：恢复刚才的手动顺序
    await rightClickBlankDesktop(page);
    await page.getByTestId('ctx-sort').hover();
    await page.getByTestId('ctx-sort-custom').click();
    await expect(page.getByTestId('desktop')).toHaveAttribute('data-sort-mode', 'custom');
    await expect.poll(() => topLevelKeys(page)).toEqual(expectedExact);
    prefs = await fetchPrefs(request);
    expect(prefs.sortBy).toBe('custom');

    // 设置页下拉包含「手动排序（自定义）」并可选中
    const win = await openSettingsWindow(page);
    await pickSelectOption(page, 'settings-sort-by', '手动排序（自定义）');
    await expect(win.getByTestId('settings-sort-by')).toHaveAttribute('data-value', 'custom');
  });

  test('落点区分：菜单拖到分组图标中部加入分组，拖到分组右缘插入分组之后而不入组', async ({ page, request }) => {
    const token = await adminToken(request);
    const userManageId = await menuIdByCode(request, token, 'user-manage');
    const roleManageId = await menuIdByCode(request, token, 'role-manage');
    await apiPut(request, token, '/api/settings', {
      desktopPrefs: {
        sortBy: 'default',
        customOrder: [],
        groups: [{ id: 'g-office', name: '办公', icon: '🗂️', iconType: 'text', sort: 10, menuIds: [] }],
      },
    });
    await loginAsAdmin(page);
    const groupIcon = page.getByTestId('desktop-group-g-office');
    await expect(groupIcon).toBeVisible();

    // 1. 拖到分组图标正中 → 加入分组
    const centerBox = await groupIcon.boundingBox();
    expect(centerBox).not.toBeNull();
    await mouseDragTo(
      page,
      page.getByTestId('desktop-icon-user-manage'),
      centerBox!.x + centerBox!.width / 2,
      centerBox!.y + centerBox!.height / 2,
    );
    await expect(page.getByTestId('desktop-icon-user-manage')).toHaveCount(0);
    await expect.poll(async () => (await fetchPrefs(request)).groups[0].menuIds).toEqual([userManageId]);

    // 2. 拖到分组图标右缘 → 顶层插入到分组之后，不加入分组
    const keysBefore = await topLevelKeys(page);
    const groupIdx = keysBefore.indexOf('group:g-office');
    const edgeBox = await groupIcon.boundingBox();
    const roleIcon = page.getByTestId('desktop-icon-role-manage');
    await mouseDragTo(page, roleIcon, edgeBox!.x + edgeBox!.width - 3, edgeBox!.y + edgeBox!.height / 2);

    await expect.poll(async () => (await fetchPrefs(request)).groups[0].menuIds).toEqual([userManageId]);
    const keysAfter = await topLevelKeys(page);
    expect(keysAfter).toContain('menu:' + roleManageId);
    expect(keysAfter.indexOf('menu:' + roleManageId)).toBe(groupIdx + 1);
  });

  test('分组面板组内拖拽换位持久化 menuIds，面板内应用拖到顶层边缘同时移出分组并插入指定位置', async ({
    page,
    request,
  }) => {
    const token = await adminToken(request);
    const userManageId = await menuIdByCode(request, token, 'user-manage');
    const roleManageId = await menuIdByCode(request, token, 'role-manage');
    await apiPut(request, token, '/api/settings', {
      desktopPrefs: {
        sortBy: 'default',
        customOrder: [],
        groups: [
          {
            id: 'g-office',
            name: '办公',
            icon: '🗂️',
            iconType: 'text',
            sort: 15,
            menuIds: [userManageId, roleManageId],
          },
        ],
      },
    });
    await loginAsAdmin(page);
    await page.getByTestId('desktop-group-g-office').dblclick();
    const panel = page.getByTestId('desktop-group-panel');
    await expect(panel).toBeVisible();

    const userPanelIcon = panel.getByTestId('group-panel-icon-user-manage');
    const rolePanelIcon = panel.getByTestId('group-panel-icon-role-manage');
    await expect(userPanelIcon).toBeVisible();
    await expect(rolePanelIcon).toBeVisible();

    // 组内把第 1 个拖到第 2 个右半部 → 换位并持久化 menuIds
    const roleBox = await rolePanelIcon.boundingBox();
    await mouseDragTo(page, userPanelIcon, roleBox!.x + roleBox!.width * 0.85, roleBox!.y + roleBox!.height / 2);
    await expect.poll(async () => (await fetchPrefs(request)).groups[0].menuIds).toEqual([roleManageId, userManageId]);
    await expect(panel.locator('.desktop-group-app').first()).toHaveAttribute('data-menu-id', String(roleManageId));

    // 把组内 role-manage 拖到顶层「设置」图标右缘：一次提交同时移出分组并插入指定顶层位置
    const settingsIcon = page.getByTestId('desktop-icon-settings');
    const settingsBox = await settingsIcon.boundingBox();
    expect(settingsBox).not.toBeNull();
    const settingsMenuId = await settingsIcon.getAttribute('data-menu-id');
    await mouseDragTo(
      page,
      rolePanelIcon,
      settingsBox!.x + settingsBox!.width * 0.85,
      settingsBox!.y + settingsBox!.height / 2,
    );
    await expect(page.getByTestId('desktop-icon-role-manage')).toBeVisible();
    await expect.poll(async () => (await fetchPrefs(request)).groups[0].menuIds).toEqual([userManageId]);
    const prefs = await fetchPrefs(request);
    expect(prefs.sortBy).toBe('custom');
    const keys = await topLevelKeys(page);
    expect(keys[keys.indexOf('menu:' + roleManageId) - 1]).toBe('menu:' + settingsMenuId);
  });
});
