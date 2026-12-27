import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp } from '../helpers/database.ts';

interface MenuItemBody {
  id: number;
  name: string;
  code: string | null;
}

interface GrantButtonNode {
  key: string;
  nodeType: 'button';
  id: number;
  configId: number;
  menuId: number;
  buttonId: number;
  name: string;
  label: string;
  type: string;
  code: string;
  buttonCode: string;
  ownerType: string;
  ownerId: number;
}

interface GrantMenuNode {
  key: string;
  nodeType: 'menu';
  id: number;
  name: string;
  code: string | null;
  children: GrantButtonNode[];
}

interface RoleItemBody {
  id: number;
  name: string;
  menuIds: number[];
  buttonConfigIds: number[];
}

interface MeBody {
  menuIds: number[];
  menuCodes: string[];
  buttonCodes: string[];
}

/** 内置应用固定按钮目录（ADR-0011 / Issue #47 确认清单，独立于实现书写） */
const EXPECTED_FIXED_BUTTONS: Record<string, Array<{ action: string; name: string }>> = {
  'app-manage': [
    { action: 'add', name: '新增' },
    { action: 'edit', name: '编辑' },
    { action: 'delete', name: '删除' },
  ],
  'user-manage': [
    { action: 'add', name: '新增' },
    { action: 'edit', name: '编辑' },
    { action: 'delete', name: '删除' },
    { action: 'resetPassword', name: '重置密码' },
    { action: 'toggleStatus', name: '启用停用' },
  ],
  'org-manage': [
    { action: 'add', name: '新增' },
    { action: 'edit', name: '编辑' },
    { action: 'delete', name: '删除' },
    { action: 'user', name: '用户' },
  ],
  'role-manage': [
    { action: 'add', name: '新增' },
    { action: 'edit', name: '编辑' },
    { action: 'delete', name: '删除' },
  ],
  'form-design': [
    { action: 'add', name: '新增' },
    { action: 'edit', name: '编辑' },
    { action: 'delete', name: '删除' },
  ],
  'view-design': [
    { action: 'add', name: '新增' },
    { action: 'edit', name: '编辑' },
    { action: 'delete', name: '删除' },
  ],
  'flow-design': [
    { action: 'add', name: '新增' },
    { action: 'edit', name: '编辑' },
    { action: 'delete', name: '删除' },
  ],
  'dashboard-design': [
    { action: 'add', name: '新增' },
    { action: 'edit', name: '编辑' },
    { action: 'delete', name: '删除' },
  ],
  'file-manage': [
    { action: 'upload', name: '上传' },
    { action: 'createFolder', name: '新建文件夹' },
    { action: 'rename', name: '重命名' },
    { action: 'move', name: '移动' },
    { action: 'delete', name: '删除' },
  ],
  'recycle-bin': [
    { action: 'restoreBusiness', name: '恢复（业务数据）' },
    { action: 'purgeBusiness', name: '彻底删除（业务数据）' },
    { action: 'restoreBuiltin', name: '恢复（内置应用数据）' },
    { action: 'purgeBuiltin', name: '彻底删除（内置应用数据）' },
  ],
  'release-manage': [
    { action: 'publish', name: '发布' },
    { action: 'switchVersion', name: '版本切换' },
    { action: 'deleteVersion', name: '物理删除' },
    { action: 'manageSsl', name: 'SSL 配置' },
    { action: 'configServer', name: '服务器配置' },
    { action: 'syncData', name: '同步环境数据' },
  ],
  profile: [
    { action: 'saveProfile', name: '保存资料' },
    { action: 'changePassword', name: '修改密码' },
  ],
};

describe('固定按钮权限底座：内置应用固定按钮目录同步、角色权限树与 /api/auth/me（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let menuIdByCode: Record<string, number>;
  let treeByCode: Record<string, GrantMenuNode>;

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
    const menusRes = await withAuth(app.httpRequest().get('/api/menus?pageSize=100'));
    expect(menusRes.status).toBe(200);
    const menus = (menusRes.body.data as { list: MenuItemBody[] }).list;
    menuIdByCode = Object.fromEntries(menus.map((menu) => [menu.code ?? '', menu.id]));
    const grantRes = await withAuth(app.httpRequest().get('/api/roles/grant-options'));
    expect(grantRes.status).toBe(200);
    const tree = (grantRes.body.data as { tree: GrantMenuNode[] }).tree;
    treeByCode = Object.fromEntries(tree.map((node) => [node.code ?? '', node]));
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  function fixedConfigId(menuCode: string, action: string): number {
    const node = treeByCode[menuCode];
    expect(node, menuCode).toBeTruthy();
    const child = node.children.find((item) => item.code === `menu:${menuIdByCode[menuCode]}:${action}`);
    expect(child, `${menuCode}/${action}`).toBeTruthy();
    return child!.configId;
  }

  test('启动同步内置应用固定按钮为菜单按钮配置：grant-options 权限树按应用展示固定按钮（设置/工作台无按钮；无按钮管理应用）', () => {
    for (const [menuCode, expectedButtons] of Object.entries(EXPECTED_FIXED_BUTTONS)) {
      const node = treeByCode[menuCode];
      expect(node, menuCode).toBeTruthy();
      expect(node.nodeType).toBe('menu');
      const menuId = menuIdByCode[menuCode];
      expect(node.children.map((child) => child.code)).toEqual(
        expectedButtons.map((button) => `menu:${menuId}:${button.action}`),
      );
      expect(node.children.map((child) => child.label)).toEqual(expectedButtons.map((button) => button.name));
      for (const child of node.children) {
        expect(child).toMatchObject({
          nodeType: 'button',
          menuId,
          type: 'standard',
          ownerType: 'menu',
          ownerId: menuId,
          visible: true,
          key: `button:${menuId}:${child.configId}`,
          id: child.configId,
        });
        expect(child.configId).toBeGreaterThan(0);
        expect(child.buttonId).toBeGreaterThan(0);
      }
    }

    // 设置与工作台不需要按钮权限；v3 已移除按钮管理应用（不在权限树中）
    for (const menuCode of ['settings', 'flow-center']) {
      expect(treeByCode[menuCode].children, menuCode).toEqual([]);
    }
    expect(treeByCode['button-manage']).toBeUndefined();
  });

  test('角色保存复用现有按钮授权：授予内置固定按钮后 /api/auth/me 返回对应权限码，保存收窄后立即按按钮码生效', async () => {
    const userMenuId = menuIdByCode['user-manage'];
    const addConfig = fixedConfigId('user-manage', 'add');
    const resetConfig = fixedConfigId('user-manage', 'resetPassword');
    const createRes = await withAuth(app.httpRequest().post('/api/roles')).send({
      name: '用户新增与重置',
      menuIds: [userMenuId],
      buttonConfigIds: [addConfig, resetConfig],
    });
    expect(createRes.status).toBe(200);
    const role = createRes.body.data as RoleItemBody;
    expect(role.buttonConfigIds).toEqual([addConfig, resetConfig].sort((a, b) => a - b));

    const userRes = await withAuth(app.httpRequest().post('/api/users')).send({
      username: 'fixed-btn-user',
      name: '固定按钮用户',
      password: 'fixed-pass-1',
      roleIds: [role.id],
    });
    expect(userRes.status).toBe(200);
    const token = (await loginAs(app, 'fixed-btn-user', 'fixed-pass-1')).token;

    const meRes = await withAuth(app.httpRequest().get('/api/auth/me'), token);
    expect(meRes.status).toBe(200);
    const me = meRes.body.data as MeBody;
    expect(me.menuCodes).toEqual(['user-manage']);
    expect(me.buttonCodes).toEqual(
      [`menu:${userMenuId}:add`, `menu:${userMenuId}:resetPassword`].sort((a, b) => a.localeCompare(b)),
    );

    // 编辑角色按钮授权（整体替换）：读取/权限码随之变化
    const editConfig = fixedConfigId('user-manage', 'edit');
    const updateRes = await withAuth(app.httpRequest().put(`/api/roles/${role.id}`)).send({
      buttonConfigIds: [editConfig],
    });
    expect(updateRes.status).toBe(200);
    expect((updateRes.body.data as RoleItemBody).buttonConfigIds).toEqual([editConfig]);
    const meAfter = await withAuth(app.httpRequest().get('/api/auth/me'), token);
    expect((meAfter.body.data as MeBody).buttonCodes).toEqual([`menu:${userMenuId}:edit`]);
  });

  test('内置应用固定按钮不可增删改：菜单保存忽略 buttonConfigs 不改写内置应用固定配置，仅改名/改图标/排序生效', async () => {
    const appManageId = menuIdByCode['app-manage'];
    const before = treeByCode['app-manage'].children.map((child) => ({
      configId: child.configId,
      code: child.code,
      label: child.label,
      buttonId: child.buttonId,
    }));
    const fetchAppManageButtons = async (): Promise<Array<{ configId: number; code: string; label: string }>> => {
      const res = await withAuth(app.httpRequest().get('/api/roles/grant-options'));
      expect(res.status).toBe(200);
      const tree = (res.body.data as { tree: GrantMenuNode[] }).tree;
      const node = tree.find((item) => item.code === 'app-manage')!;
      return node.children.map((child) => ({ configId: child.configId, code: child.code, label: child.label }));
    };

    // 旧客户端提交 buttonConfigs 试图改写/清空固定按钮：保存被忽略，固定按钮配置保持不变
    const ignored = await withAuth(app.httpRequest().put(`/api/menus/${appManageId}`)).send({
      buttonConfigs: [{ buttonId: before[0].buttonId, label: '改新增' }],
    });
    expect(ignored.status).toBe(200);
    const cleared = await withAuth(app.httpRequest().put(`/api/menus/${appManageId}`)).send({ buttonConfigs: [] });
    expect(cleared.status).toBe(200);
    expect(await fetchAppManageButtons()).toEqual(
      before.map((item) => ({ configId: item.configId, code: item.code, label: item.label })),
    );

    // 菜单按钮配置查询接口已移除
    const configsRes = await withAuth(app.httpRequest().get(`/api/menus/${appManageId}/button-configs`));
    expect(configsRes.status).toBe(404);

    const renamed = await withAuth(app.httpRequest().put(`/api/menus/${appManageId}`)).send({ name: '应用管理（改）' });
    expect(renamed.status).toBe(200);
    expect((renamed.body.data as MenuItemBody).name).toBe('应用管理（改）');
    expect(await fetchAppManageButtons()).toEqual(
      before.map((item) => ({ configId: item.configId, code: item.code, label: item.label })),
    );
    // 还原名称，避免影响同文件后续用例
    await withAuth(app.httpRequest().put(`/api/menus/${appManageId}`)).send({ name: '应用管理' });
  });

  test('admin 绕过：/api/auth/me 的 buttonCodes 包含全部内置固定按钮权限码', async () => {
    const meRes = await withAuth(app.httpRequest().get('/api/auth/me'));
    expect(meRes.status).toBe(200);
    const me = meRes.body.data as MeBody;
    expect(me.menuCodes).toContain('settings');
    const expectedAdminCodes: string[] = [];
    for (const [menuCode, buttons] of Object.entries(EXPECTED_FIXED_BUTTONS)) {
      for (const button of buttons) {
        expectedAdminCodes.push(`menu:${menuIdByCode[menuCode]}:${button.action}`);
      }
    }
    expect(me.buttonCodes).toEqual(expect.arrayContaining(expectedAdminCodes));
  });
});
