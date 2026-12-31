import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, deleteNonBuiltinUsers, executeSql, insertUser } from '../helpers/database.ts';

/** 约定的 14 个内置菜单（顺序与菜单排序值一致；v3 移除按钮管理、新增回收站；v4 新增发布管理） */
const BUILTIN_MENU_NAMES = [
  '应用管理',
  '用户管理',
  '组织架构',
  '角色管理',
  '发布管理',
  '个人中心',
  '表单设计',
  '视图设计',
  '流程设计',
  '看板设计',
  '工作台',
  '文件管理',
  '设置',
  '回收站',
];

interface MenuItemBody {
  id: number;
  name: string;
  icon: string;
  sort: number;
  contentType: string;
  target: string | null;
  code: string | null;
  isBuiltin: boolean;
}

describe('菜单：当前用户可见菜单（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  beforeEach(async () => {
    await deleteNonBuiltinUsers();
  });

  async function fetchMine(token: string) {
    return app.httpRequest().get('/api/menus/mine').set('Authorization', `Bearer ${token}`);
  }

  test('admin 可见菜单：返回 14 个内置菜单，默认按排序值升序', async () => {
    const res = await fetchMine(adminToken);

    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    const menus = res.body.data as MenuItemBody[];
    expect(Array.isArray(menus)).toBe(true);
    expect(menus).toHaveLength(14);
    expect(menus.map((menu) => menu.name)).toEqual(BUILTIN_MENU_NAMES);

    for (const menu of menus) {
      expect(typeof menu.id).toBe('number');
      expect(menu.isBuiltin).toBe(true);
      expect(menu.contentType).toBe('builtin');
      expect(menu.target).toBeNull();
      expect(typeof menu.icon).toBe('string');
      expect(menu.icon.length).toBeGreaterThan(0);
      expect(typeof menu.sort).toBe('number');
      expect(typeof menu.code).toBe('string');
      expect(menu.code).not.toBe('');
    }

    // 排序值严格递增，且内置菜单 code 唯一
    const sorts = menus.map((menu) => menu.sort);
    expect([...sorts].sort((a, b) => a - b)).toEqual(sorts);
    expect(new Set(menus.map((menu) => menu.code)).size).toBe(14);

    // 应用管理使用稳定 code，供桌面右键「打开应用管理」与后续模块路由使用
    expect(menus.find((menu) => menu.name === '应用管理')).toMatchObject({
      code: 'app-manage',
      isBuiltin: true,
    });
  });

  test('可见菜单按菜单排序值升序返回（修改排序值后顺序随之变化）', async () => {
    try {
      // 夹具：把「流程中心」排到最前、「应用管理」排到「流程中心」之后
      await executeSql("UPDATE sys_menu SET sort = 1 WHERE code = 'flow-center'");
      await executeSql("UPDATE sys_menu SET sort = 2 WHERE code = 'app-manage'");

      const res = await fetchMine(adminToken);
      expect(res.status).toBe(200);
      const names = (res.body.data as MenuItemBody[]).map((menu) => menu.name);
      expect(names).toEqual([
        '工作台',
        '应用管理',
        ...BUILTIN_MENU_NAMES.filter((name) => name !== '工作台' && name !== '应用管理'),
      ]);
    } finally {
      await executeSql("UPDATE sys_menu SET sort = 10 WHERE code = 'app-manage'");
      await executeSql("UPDATE sys_menu SET sort = 110 WHERE code = 'flow-center'");
    }
  });

  test('普通登录用户未分配角色时不可见任何菜单（桌面按菜单权限过滤；角色授权见 roles 测试）', async () => {
    await insertUser({ username: 'alice', password: 'alice-pass', name: '爱丽丝' });
    const login = await app.httpRequest().post('/api/auth/login').send({ username: 'alice', password: 'alice-pass' });
    expect(login.status).toBe(200);

    const res = await fetchMine(login.body.data.token);
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    expect(res.body.data).toEqual([]);
  });

  test('未登录访问可见菜单接口返回 401 统一响应', async () => {
    const res = await app.httpRequest().get('/api/menus/mine');

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ code: 401, message: '未登录，请先登录', data: null });
  });
});
