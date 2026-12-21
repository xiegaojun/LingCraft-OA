import { expect, test } from '@playwright/test';
import {
  adminSession,
  apiGet,
  apiPost,
  cleanupFileData,
  cleanupTestData,
  fixedButtonConfigId,
  loginAs,
  loginAsAdmin,
  loginToken,
  menuIdByCode,
  toastOf,
  windowFor,
} from '../helpers';

/**
 * 个人中心用例后清理测试数据：删除非内置用户、全部角色与测试期间创建的部门（非「总部」），
 * 清理文件域数据并恢复 admin 默认头像，保证基线（仅 admin、13 个内置菜单与「总部」）不被破坏。
 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { users: true, roles: true, depts: true });
  await cleanupFileData(request);
});

test.describe('个人中心（Seam B 冒烟）', () => {
  test('有个人中心菜单权限的用户：首字母头像/账号/部门展示、修改资料刷新后保持、改密需原密码且旧密码失效', async ({
    page,
    request,
  }) => {
    // 准备夹具（全部走 API，不改动 admin 自身资料）：仅拥有「个人中心」菜单权限的角色 + 归属「研发部」的用户
    const { token } = await adminSession(request);
    const menus = (await apiGet(request, token, '/api/menus?pageSize=100')) as {
      list: Array<{ id: number; code: string | null }>;
    };
    const profileMenu = menus.list.find((menu) => menu.code === 'profile');
    expect(profileMenu).toBeTruthy();
    // 个人中心固定按钮（保存资料/修改密码）：按角色权限树读取按钮配置 id 并授予
    const grantOptions = (await apiGet(request, token, '/api/roles/grant-options')) as {
      tree: Array<{ code: string | null; children: Array<{ configId: number }> }>;
    };
    const profileButtonConfigIds = (grantOptions.tree.find((node) => node.code === 'profile')?.children ?? []).map(
      (child) => child.configId,
    );
    expect(profileButtonConfigIds.length).toBe(2);

    const deptTree = (await apiGet(request, token, '/api/depts/tree')) as Array<{ id: number; name: string }>;
    const rootDept = deptTree[0];
    expect(rootDept.name).toBe('总部');
    const dept = (await apiPost(request, token, '/api/depts', { name: '研发部', parentId: rootDept.id })) as {
      id: number;
    };
    const deptId = dept.id;

    const role = (await apiPost(request, token, '/api/roles', {
      name: '个人中心体验角色',
      menuIds: [profileMenu!.id],
      buttonConfigIds: profileButtonConfigIds,
    })) as { id: number };
    const roleId = role.id;

    await apiPost(request, token, '/api/users', {
      username: 'profileuser',
      name: '张三',
      password: 'profile-pass-1',
      phone: '13800000001',
      email: 'zhangsan@example.com',
      deptId,
      roleIds: [roleId],
    });

    // 该用户登录：桌面仅见有菜单权限的「个人中心」图标
    await loginAs(page, 'profileuser', 'profile-pass-1');
    await expect(page).toHaveURL(/\/desktop$/);
    await expect(page.getByTestId('current-user')).toContainText('张三');
    await expect(page.getByTestId('desktop-icon-label')).toHaveCount(1);
    await expect(page.getByTestId('desktop-icon-label')).toHaveText('个人中心');
    await expect(page.getByTestId('desktop-icon-profile')).toBeVisible();

    // 双击图标打开个人中心窗口
    await page.getByTestId('desktop-icon-profile').dblclick();
    const win = windowFor(page, 'profile');
    await expect(win).toBeVisible();
    await expect(win.getByTestId('profile-page')).toBeVisible();

    // 展示：姓名首字母彩色头像（「张三」→「张」）、账号与所属部门；表单回显本人资料
    const avatar = win.getByTestId('profile-avatar');
    await expect(avatar).toHaveText('张');
    const avatarColor = await avatar.evaluate((el) => getComputedStyle(el as HTMLElement).backgroundColor);
    expect(avatarColor).not.toBe('rgba(0, 0, 0, 0)');
    await expect(win.getByTestId('profile-display-name')).toHaveText('张三');
    await expect(win.getByTestId('profile-username')).toHaveText('profileuser');
    await expect(win.getByTestId('profile-dept')).toHaveText('研发部');
    await expect(win.getByTestId('profile-form-name')).toHaveValue('张三');
    await expect(win.getByTestId('profile-form-phone')).toHaveValue('13800000001');
    await expect(win.getByTestId('profile-form-email')).toHaveValue('zhangsan@example.com');

    // 非法邮箱：窗口内提示错误且不保存
    await win.getByTestId('profile-form-email').fill('bad-email');
    await win.getByTestId('profile-form-submit').click();
    await expect(win.getByTestId('profile-form-error')).toContainText('邮箱格式不正确');
    await expect(win.getByTestId('profile-display-name')).toHaveText('张三');

    // 修改姓名/手机/邮箱并保存：头像、展示姓名与任务栏当前用户同步更新
    await win.getByTestId('profile-form-name').fill('李四');
    await win.getByTestId('profile-form-phone').fill('13900000002');
    await win.getByTestId('profile-form-email').fill('lisi@example.com');
    await win.getByTestId('profile-form-submit').click();
    await expect(page.locator('.el-message').filter({ hasText: '个人资料已保存' })).toBeVisible();
    await expect(win.getByTestId('profile-form-error')).toHaveCount(0);
    await expect(avatar).toHaveText('李');
    await expect(win.getByTestId('profile-display-name')).toHaveText('李四');
    await expect(page.getByTestId('current-user')).toContainText('李四');

    // 刷新窗口：重新挂载组件并重新拉取资料，改动保持
    await win.getByTestId('window-refresh').click();
    await expect(win.getByTestId('profile-form-name')).toHaveValue('李四');
    await expect(win.getByTestId('profile-form-phone')).toHaveValue('13900000002');
    await expect(win.getByTestId('profile-form-email')).toHaveValue('lisi@example.com');
    await expect(win.getByTestId('profile-display-name')).toHaveText('李四');
    await expect(win.getByTestId('profile-avatar')).toHaveText('李');

    // 刷新整个页面（恢复已打开窗口并重新加载资料）：改动仍保持
    await page.reload();
    const restored = windowFor(page, 'profile');
    await expect(restored.getByTestId('profile-form-name')).toHaveValue('李四');
    await expect(restored.getByTestId('profile-form-phone')).toHaveValue('13900000002');
    await expect(restored.getByTestId('profile-form-email')).toHaveValue('lisi@example.com');
    await expect(restored.getByTestId('profile-avatar')).toHaveText('李');

    // 修改密码：原密码错误 → 明确报错且不生效，仍可用原密码登录
    await restored.getByTestId('profile-password-old').fill('wrong-old-1');
    await restored.getByTestId('profile-password-new').fill('profile-pass-2');
    await restored.getByTestId('profile-password-submit').click();
    await expect(restored.getByTestId('profile-password-error')).toContainText('原密码不正确');

    // 原密码正确 → 修改成功，表单清空
    await restored.getByTestId('profile-password-old').fill('profile-pass-1');
    await restored.getByTestId('profile-password-submit').click();
    await expect(page.locator('.el-message').filter({ hasText: '密码已修改' })).toBeVisible();
    await expect(restored.getByTestId('profile-password-error')).toHaveCount(0);
    await expect(restored.getByTestId('profile-password-old')).toHaveValue('');
    await expect(restored.getByTestId('profile-password-new')).toHaveValue('');

    // 退出后旧密码不能登录、新密码可登录，且已保存的资料仍在
    await page.getByTestId('logout').click();
    await expect(page).toHaveURL(/\/login(\?.*)?$/);
    await loginAs(page, 'profileuser', 'profile-pass-1', { expectDesktop: false });
    await expect(page.getByTestId('login-error')).toContainText('账号或密码错误');
    await expect(page).toHaveURL(/\/login(\?.*)?$/);

    await loginAs(page, 'profileuser', 'profile-pass-2');
    await expect(page).toHaveURL(/\/desktop$/);
    await expect(page.getByTestId('current-user')).toContainText('李四');
    const reopened = windowFor(page, 'profile');
    await expect(reopened.getByTestId('profile-form-name')).toHaveValue('李四');
    await expect(reopened.getByTestId('profile-form-phone')).toHaveValue('13900000002');
    await expect(reopened.getByTestId('profile-form-email')).toHaveValue('lisi@example.com');
    await expect(reopened.getByTestId('profile-dept')).toHaveText('研发部');
  });

  test('个人中心头像：上传/更换/恢复默认头像并同步任务栏（JPG/PNG/WebP ≤2MB，刷新保持）', async ({ page, request }) => {
    const PNG_RED = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    const PNG_BLUE = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
      'base64',
    );
    await loginAsAdmin(page);
    // 初始为默认首字母头像（admin 姓名「超级管理员」→「超」），任务栏同样显示首字母
    await expect(page.getByTestId('taskbar-avatar')).toHaveText('超');
    await expect(page.getByTestId('taskbar-avatar-image')).toHaveCount(0);

    await page.getByTestId('desktop-icon-profile').dblclick();
    const win = windowFor(page, 'profile');
    await expect(win.getByTestId('profile-page')).toBeVisible();
    await expect(win.getByTestId('profile-avatar')).toHaveText('超');
    await expect(win.getByTestId('profile-avatar-image')).toHaveCount(0);

    // 客户端校验：非图片类型与超过 2MB 均被拒绝并提示，不改变头像
    await win.getByTestId('profile-avatar-input').setInputFiles({
      name: 'note.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('x'),
    });
    await expect(win.getByTestId('profile-avatar-error')).toContainText('JPG/PNG/WebP');
    await win.getByTestId('profile-avatar-input').setInputFiles({
      name: 'big.png',
      mimeType: 'image/png',
      buffer: Buffer.alloc(2 * 1024 * 1024 + 1, 1),
    });
    await expect(win.getByTestId('profile-avatar-error')).toContainText('2MB');
    await expect(win.getByTestId('profile-avatar-image')).toHaveCount(0);

    // 上传头像：个人中心圆形显示图片，任务栏同步显示，直链可访问
    await win.getByTestId('profile-avatar-input').setInputFiles({
      name: 'me.png',
      mimeType: 'image/png',
      buffer: PNG_RED,
    });
    await expect(page.locator('.el-message').filter({ hasText: '头像已更新' }).last()).toBeVisible();
    const avatarImg = win.getByTestId('profile-avatar-image');
    await expect(avatarImg).toBeVisible();
    const firstSrc = await avatarImg.getAttribute('src');
    expect(firstSrc).toMatch(/^\/files\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    await expect(win.getByTestId('profile-avatar')).not.toHaveText('超');
    const borderRadius = await avatarImg.evaluate((el) => getComputedStyle(el).borderRadius);
    expect(borderRadius).not.toBe('0px');
    const taskbarImg = page.getByTestId('taskbar-avatar-image');
    await expect(taskbarImg).toBeVisible();
    await expect(taskbarImg).toHaveAttribute('src', firstSrc!);
    const origin = new URL(page.url()).origin;
    const firstUrl = `${origin}${firstSrc}`;
    const firstDirect = await request.get(firstUrl);
    expect(firstDirect.status()).toBe(200);
    expect(firstDirect.headers()['content-type']).toContain('image/png');

    // 刷新整个页面：头像从服务端恢复，任务栏同步
    await page.reload();
    const restored = windowFor(page, 'profile');
    await expect(restored.getByTestId('profile-avatar-image')).toBeVisible();
    await expect(restored.getByTestId('profile-avatar-image')).toHaveAttribute('src', firstSrc!);
    await expect(page.getByTestId('taskbar-avatar-image')).toHaveAttribute('src', firstSrc!);

    // 更换头像：旧直链失效，新直链生效，任务栏同步更新
    await restored.getByTestId('profile-avatar-input').setInputFiles({
      name: 'me2.png',
      mimeType: 'image/png',
      buffer: PNG_BLUE,
    });
    await expect(page.locator('.el-message').filter({ hasText: '头像已更新' }).last()).toBeVisible();
    await expect(restored.getByTestId('profile-avatar-image')).not.toHaveAttribute('src', firstSrc!);
    const secondSrc = await restored.getByTestId('profile-avatar-image').getAttribute('src');
    expect(secondSrc).toMatch(/^\/files\/[0-9a-f-]{36}$/i);
    expect(secondSrc).not.toBe(firstSrc);
    await expect(page.getByTestId('taskbar-avatar-image')).toHaveAttribute('src', secondSrc!);
    expect((await request.get(firstUrl)).status()).toBe(404);
    const secondUrl = `${origin}${secondSrc}`;
    expect((await request.get(secondUrl)).status()).toBe(200);

    // 恢复默认头像：回退首字母头像，任务栏同步，当前直链失效
    await restored.getByTestId('profile-avatar-reset-btn').click();
    await expect(page.locator('.el-message').filter({ hasText: '已恢复默认头像' }).last()).toBeVisible();
    await expect(restored.getByTestId('profile-avatar-image')).toHaveCount(0);
    await expect(restored.getByTestId('profile-avatar')).toHaveText('超');
    await expect(page.getByTestId('taskbar-avatar-image')).toHaveCount(0);
    await expect(page.getByTestId('taskbar-avatar')).toHaveText('超');
    expect((await request.get(secondUrl)).status()).toBe(404);
  });

  test('个人中心身份证：非必填；非法值被拒绝提示且不落库；合法 18 位保存回显（小写 x 规范为 X，刷新保持），可清空', async ({
    page,
    request,
  }) => {
    const VALID_ID_CARD = '11010519491231002X';
    const INVALID_ID_CARD = '110105194912310021';
    const { token } = await adminSession(request);
    const profileMenuId = await menuIdByCode(request, token, 'profile');
    const buttonConfigIds = [
      await fixedButtonConfigId(request, token, 'profile', 'saveProfile'),
      await fixedButtonConfigId(request, token, 'profile', 'changePassword'),
    ];
    const deptTree = (await apiGet(request, token, '/api/depts/tree')) as Array<{ id: number; name: string }>;
    const dept = (await apiPost(request, token, '/api/depts', { name: '研发部', parentId: deptTree[0].id })) as {
      id: number;
    };
    const role = (await apiPost(request, token, '/api/roles', {
      name: '个人中心身份证角色',
      menuIds: [profileMenuId],
      buttonConfigIds,
    })) as { id: number };
    await apiPost(request, token, '/api/users', {
      username: 'idcarduser',
      name: '王五',
      password: 'idcard-pass-1',
      deptId: dept.id,
      roleIds: [role.id],
    });
    const userToken = await loginToken(request, 'idcarduser', 'idcard-pass-1');

    await loginAs(page, 'idcarduser', 'idcard-pass-1');
    await page.getByTestId('desktop-icon-profile').dblclick();
    const win = windowFor(page, 'profile');
    await expect(win.getByTestId('profile-page')).toBeVisible();
    // 未设置身份证号：表单为空（非必填）
    await expect(win.getByTestId('profile-form-idcard')).toHaveValue('');
    expect(((await apiGet(request, userToken, '/api/profile')) as { idCard: string | null }).idCard).toBeNull();

    // 非法值（校验位错误）：客户端拦截并提示「身份证号格式不正确」，不保存、不影响其他资料
    await win.getByTestId('profile-form-idcard').fill(INVALID_ID_CARD);
    await win.getByTestId('profile-form-submit').click();
    await expect(win.getByTestId('profile-form-error')).toContainText('身份证号格式不正确');
    await expect(win.getByTestId('profile-form-idcard')).toHaveValue(INVALID_ID_CARD);
    expect(((await apiGet(request, userToken, '/api/profile')) as { idCard: string | null }).idCard).toBeNull();

    // 非法出生日期同样被拒绝
    await win.getByTestId('profile-form-idcard').fill('11010519991331002X');
    await win.getByTestId('profile-form-submit').click();
    await expect(win.getByTestId('profile-form-error')).toContainText('身份证号格式不正确');

    // 合法值（小写 x）保存成功：规范化为大写 X 回显，错误提示消失，接口与页面一致
    await win.getByTestId('profile-form-idcard').fill('11010519491231002x');
    await win.getByTestId('profile-form-submit').click();
    await expect(toastOf(page, '个人资料已保存')).toBeVisible();
    await expect(win.getByTestId('profile-form-error')).toHaveCount(0);
    await expect(win.getByTestId('profile-form-idcard')).toHaveValue(VALID_ID_CARD);
    expect(((await apiGet(request, userToken, '/api/profile')) as { idCard: string | null }).idCard).toBe(
      VALID_ID_CARD,
    );

    // 刷新窗口与整页刷新后回显保持；其他资料不受影响
    await win.getByTestId('window-refresh').click();
    await expect(win.getByTestId('profile-form-idcard')).toHaveValue(VALID_ID_CARD);
    await expect(win.getByTestId('profile-form-name')).toHaveValue('王五');
    await page.reload();
    const restored = windowFor(page, 'profile');
    await expect(restored.getByTestId('profile-form-idcard')).toHaveValue(VALID_ID_CARD);
    await expect(restored.getByTestId('profile-form-name')).toHaveValue('王五');

    // 清空保存：非必填，保存为 null，刷新后为空
    await restored.getByTestId('profile-form-idcard').fill('');
    await restored.getByTestId('profile-form-submit').click();
    await expect(toastOf(page, '个人资料已保存')).toBeVisible();
    await expect(restored.getByTestId('profile-form-idcard')).toHaveValue('');
    expect(((await apiGet(request, userToken, '/api/profile')) as { idCard: string | null }).idCard).toBeNull();
    await restored.getByTestId('window-refresh').click();
    await expect(restored.getByTestId('profile-form-idcard')).toHaveValue('');
  });
});
