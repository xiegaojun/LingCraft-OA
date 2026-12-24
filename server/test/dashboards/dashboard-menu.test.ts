import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, queryRows, resetRbacFixtures } from '../helpers/database.ts';

interface MenuItemBody {
  id: number;
  name: string;
  icon: string;
  sort: number;
  contentType: string;
  target: string | null;
  targetName: string | null;
  code: string | null;
  isBuiltin: boolean;
}

interface ButtonItemBody {
  id: number;
  menuId: number;
  code: string;
}

interface DashboardItemBody {
  id: number;
  name: string;
}

interface RoleItemBody {
  id: number;
  name: string;
}

const METADATA_TABLES = new Set([
  'sys_user',
  'sys_dept',
  'sys_menu',
  'sys_button',
  'sys_menu_button',
  'sys_role',
  'sys_user_role',
  'sys_user_dept',
  'sys_dept_leader',
  'sys_role_menu',
  'sys_role_button',
  'form_def',
  'view_def',
  'dashboard_def',
  'serial_counter',
]);

const FORM_PAYLOAD = {
  name: '订单',
  fields: [
    { name: 'title', label: '标题', type: 'input', required: true },
    { name: 'amount', label: '金额', type: 'number' },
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
};

describe('菜单内容类型「看板」：目标校验、选项与看板运行时访问控制（Seam A）', () => {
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
    await resetRbacFixtures();
    const tables = await queryRows<Record<string, string>>('SHOW TABLES');
    for (const row of tables) {
      const name = String(Object.values(row)[0]);
      if (!METADATA_TABLES.has(name)) {
        await executeSql(`DROP TABLE IF EXISTS \`${name.replace(/`/g, '``')}\``);
      }
    }
    await executeSql('DELETE FROM form_def');
    await executeSql('DELETE FROM view_def');
    await executeSql('DELETE FROM dashboard_def');
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  async function createForm(): Promise<{ id: number; name: string }> {
    const res = await withAuth(app.httpRequest().post('/api/forms')).send(FORM_PAYLOAD);
    expect(res.status).toBe(200);
    return res.body.data as { id: number; name: string };
  }

  async function createRecord(formId: number, data: Record<string, unknown>): Promise<number> {
    const res = await withAuth(app.httpRequest().post(`/api/forms/${formId}/records`)).send(data);
    expect(res.status).toBe(200);
    return (res.body.data as { id: number }).id;
  }

  async function createDashboard(name: string, formId: number): Promise<DashboardItemBody> {
    const res = await withAuth(app.httpRequest().post('/api/dashboards')).send({
      name,
      charts: [
        {
          id: 'total-amount',
          type: 'metric',
          title: '总金额',
          layout: { x: 0, y: 0, w: 4, h: 3 },
          formId,
          dimension: null,
          metric: { agg: 'sum', field: 'amount' },
        },
        {
          id: 'by-status',
          type: 'bar',
          title: '各状态金额',
          layout: { x: 4, y: 0, w: 8, h: 3 },
          formId,
          dimension: 'status',
          metric: { agg: 'sum', field: 'amount' },
        },
      ],
    });
    expect(res.status).toBe(200);
    return res.body.data as DashboardItemBody;
  }

  async function createMenu(payload: Record<string, unknown>, token = adminToken) {
    return withAuth(app.httpRequest().post('/api/menus'), token).send(payload);
  }

  async function updateMenu(id: number, payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().put(`/api/menus/${id}`)).send(payload);
  }

  async function listButtons(menuId: number): Promise<ButtonItemBody[]> {
    const res = await withAuth(app.httpRequest().get('/api/buttons/catalog'));
    expect(res.status).toBe(200);
    const all = (res.body.data as { buttons: ButtonItemBody[] }).buttons;
    return all.filter((button) => button.menuId === menuId);
  }

  async function createRole(name: string, payload: Record<string, unknown> = {}): Promise<RoleItemBody> {
    const res = await withAuth(app.httpRequest().post('/api/roles')).send({ name, ...payload });
    expect(res.status).toBe(200);
    return res.body.data as RoleItemBody;
  }

  async function createUser(username: string, roleIds: number[]): Promise<void> {
    const res = await withAuth(app.httpRequest().post('/api/users')).send({
      username,
      name: username,
      password: `${username}-pass`,
      roleIds,
    });
    expect(res.status).toBe(200);
  }

  async function myMenus(token: string): Promise<MenuItemBody[]> {
    const res = await withAuth(app.httpRequest().get('/api/menus/mine'), token);
    expect(res.status).toBe(200);
    return res.body.data as MenuItemBody[];
  }

  test('新建「看板」菜单：校验目标看板存在、不生成默认按钮、targetName 与 options 候选项正确，软删看板不可引用', async () => {
    const form = await createForm();
    const dashboard = await createDashboard('销售看板', form.id);

    // 缺少目标 / 非法目标 / 目标不存在 → 400
    const missingCases: Array<{ target: unknown; message: string }> = [
      { target: undefined, message: '请选择目标看板' },
      { target: null, message: '请选择目标看板' },
      { target: '', message: '请选择目标看板' },
      { target: 'abc', message: '请选择目标看板' },
      { target: 999999, message: '目标看板不存在' },
    ];
    for (const item of missingCases) {
      const payload: Record<string, unknown> = {
        name: '销售看板菜单',
        icon: '📊',
        sort: 300,
        contentType: 'dashboard',
      };
      if (item.target !== undefined) {
        payload.target = item.target;
      }
      const res = await createMenu(payload);
      expect(res.status, JSON.stringify(payload)).toBe(400);
      expect(res.body.message, JSON.stringify(payload)).toBe(item.message);
    }

    // 正常创建：目标规范化为字符串 + targetName；看板菜单不生成默认按钮
    const createdRes = await createMenu({
      name: '销售看板菜单',
      icon: '📊',
      sort: 300,
      contentType: 'dashboard',
      target: dashboard.id,
    });
    expect(createdRes.status).toBe(200);
    const created = createdRes.body.data as MenuItemBody;
    expect(created).toMatchObject({
      name: '销售看板菜单',
      icon: '📊',
      sort: 300,
      contentType: 'dashboard',
      target: String(dashboard.id),
      targetName: '销售看板',
      code: null,
      isBuiltin: false,
    });
    expect(await listButtons(created.id)).toEqual([]);

    // target 以数字字符串传入同样接受
    const secondRes = await createMenu({
      name: '销售看板菜单二',
      icon: '📊',
      sort: 310,
      contentType: 'dashboard',
      target: String(dashboard.id),
    });
    expect(secondRes.status).toBe(200);
    expect(secondRes.body.data).toMatchObject({ target: String(dashboard.id), targetName: '销售看板' });

    // 编辑：改名保持 targetName 且不产生按钮；仅切换为看板类型但未给目标 → 提示选择目标看板
    const renamed = await updateMenu(created.id, { name: '销售看板菜单（改）' });
    expect(renamed.status).toBe(200);
    expect(renamed.body.data).toMatchObject({
      name: '销售看板菜单（改）',
      contentType: 'dashboard',
      target: String(dashboard.id),
      targetName: '销售看板',
    });
    expect(await listButtons(created.id)).toEqual([]);

    const externalRes = await createMenu({
      name: '外链',
      icon: '🔗',
      sort: 320,
      contentType: 'external',
      target: 'https://example.com/dashboard',
    });
    expect(externalRes.status).toBe(200);
    const external = externalRes.body.data as MenuItemBody;
    const switchNoTarget = await updateMenu(external.id, { contentType: 'dashboard' });
    expect(switchNoTarget.status).toBe(400);
    expect(switchNoTarget.body.message).toBe('请选择目标看板');
    const switched = await updateMenu(external.id, { contentType: 'dashboard', target: dashboard.id });
    expect(switched.status).toBe(200);
    expect(switched.body.data).toMatchObject({
      contentType: 'dashboard',
      target: String(dashboard.id),
      targetName: '销售看板',
    });
    expect(await listButtons(external.id)).toEqual([]);

    // 菜单列表显示看板目标名称；菜单选项包含看板候选项
    const listRes = await withAuth(app.httpRequest().get('/api/menus?pageSize=100'));
    const listed = (listRes.body.data as { list: MenuItemBody[] }).list.find((item) => item.id === created.id);
    expect(listed?.targetName).toBe('销售看板');
    const optionsRes = await withAuth(app.httpRequest().get('/api/menus/options'));
    expect(optionsRes.status).toBe(200);
    expect(optionsRes.body.data.dashboards).toEqual([{ id: dashboard.id, name: '销售看板' }]);
    expect(optionsRes.body.data.forms).toEqual([{ id: form.id, name: '订单' }]);
    expect(optionsRes.body.data.views).toEqual([]);

    // 已软删的看板不可再被菜单引用，也不再出现在候选项中
    expect((await withAuth(app.httpRequest().delete(`/api/dashboards/${dashboard.id}`))).status).toBe(200);
    const deletedTarget = await createMenu({
      name: '已删看板菜单',
      icon: '📊',
      sort: 330,
      contentType: 'dashboard',
      target: dashboard.id,
    });
    expect(deletedTarget.status).toBe(400);
    expect(deletedTarget.body.message).toBe('目标看板不存在');
    const optionsAfter = await withAuth(app.httpRequest().get('/api/menus/options'));
    expect(optionsAfter.body.data.dashboards).toEqual([]);
  });

  test('看板运行时读写权限：拥有指向看板的看板菜单权限可读定义与聚合数据（无 dashboard-design），无权限用户不可见且被拒', async () => {
    const form = await createForm();
    await createRecord(form.id, { title: '单甲', amount: 100, status: 'todo' });
    await createRecord(form.id, { title: '单乙', amount: 200, status: 'done' });
    await createRecord(form.id, { title: '单丙', amount: 300, status: 'todo' });
    const dashboard = await createDashboard('销售看板', form.id);

    const menuRes = await createMenu({
      name: '销售看板菜单',
      icon: '📊',
      sort: 300,
      contentType: 'dashboard',
      target: dashboard.id,
    });
    expect(menuRes.status).toBe(200);
    const menu = menuRes.body.data as MenuItemBody;

    // 仅有该看板菜单权限的用户（无 dashboard-design）
    const viewerRole = await createRole('viewer-role', { menuIds: [menu.id] });
    await createUser('viewer', [viewerRole.id]);
    const viewerToken = (await loginAs(app, 'viewer', 'viewer-pass')).token;

    // 桌面可见菜单仅包含被授权的看板菜单（无权限的图标不可见）
    const mine = await myMenus(viewerToken);
    expect(mine.map((item) => item.id)).toEqual([menu.id]);
    expect(mine[0]).toMatchObject({ name: '销售看板菜单', contentType: 'dashboard', target: String(dashboard.id) });

    // 看板定义与数据可读（运行时渲染）
    const detailRes = await withAuth(app.httpRequest().get(`/api/dashboards/${dashboard.id}`), viewerToken);
    expect(detailRes.status).toBe(200);
    expect((detailRes.body.data as { charts: unknown[] }).charts).toHaveLength(2);
    const dataRes = await withAuth(app.httpRequest().get(`/api/dashboards/${dashboard.id}/data`), viewerToken);
    expect(dataRes.status).toBe(200);
    expect(dataRes.body.data).toEqual({
      charts: [
        { chartId: 'total-amount', type: 'metric', value: 600, rows: [] },
        {
          chartId: 'by-status',
          type: 'bar',
          value: null,
          rows: [
            { label: '已完成', value: 200 },
            { label: '待处理', value: 400 },
          ],
        },
      ],
    });

    // 看板管理接口仍需要 dashboard-design（列表/新增/编辑/删除/预览被拒 403）
    const managementDenied: Array<{
      method: 'get' | 'post' | 'put' | 'delete';
      url: string;
      body?: Record<string, unknown>;
    }> = [
      { method: 'get', url: '/api/dashboards' },
      { method: 'get', url: '/api/dashboards/options' },
      { method: 'post', url: '/api/dashboards', body: { name: 'x', charts: [] } },
      {
        method: 'post',
        url: '/api/dashboards/preview',
        body: { type: 'metric', formId: form.id, metric: { agg: 'count' } },
      },
      { method: 'put', url: `/api/dashboards/${dashboard.id}`, body: { name: 'x' } },
      { method: 'delete', url: `/api/dashboards/${dashboard.id}` },
    ];
    for (const check of managementDenied) {
      const res = await withAuth(app.httpRequest()[check.method](check.url), viewerToken).send(check.body ?? {});
      expect(res.status, `${check.method.toUpperCase()} ${check.url}`).toBe(403);
    }

    // 无该菜单权限的用户：桌面看不到图标，读取看板定义/数据被拒 403
    const otherRole = await createRole('other-role', { menuIds: [] });
    await createUser('other', [otherRole.id]);
    const otherToken = (await loginAs(app, 'other', 'other-pass')).token;
    expect(await myMenus(otherToken)).toEqual([]);
    expect((await withAuth(app.httpRequest().get(`/api/dashboards/${dashboard.id}`), otherToken)).status).toBe(403);
    expect((await withAuth(app.httpRequest().get(`/api/dashboards/${dashboard.id}/data`), otherToken)).status).toBe(
      403,
    );

    // 另一个看板未被授权：只有「看板设计」权限的用户也看不到其菜单，但可读任意看板定义（设计权限）
    const secondDashboard = await createDashboard('客户看板', form.id);
    const menu2Res = await createMenu({
      name: '客户看板菜单',
      icon: '📊',
      sort: 310,
      contentType: 'dashboard',
      target: secondDashboard.id,
    });
    const menu2 = menu2Res.body.data as MenuItemBody;
    const menu2Role = await createRole('menu2-role', { menuIds: [menu2.id] });
    await createUser('viewer2', [menu2Role.id]);
    const viewer2Token = (await loginAs(app, 'viewer2', 'viewer2-pass')).token;
    // viewer 只能访问 sales 看板，不能访问 customer 看板
    expect((await withAuth(app.httpRequest().get(`/api/dashboards/${secondDashboard.id}`), viewerToken)).status).toBe(
      403,
    );
    expect(
      (await withAuth(app.httpRequest().get(`/api/dashboards/${secondDashboard.id}/data`), viewerToken)).status,
    ).toBe(403);
    // viewer2 可访问 customer 看板
    expect((await withAuth(app.httpRequest().get(`/api/dashboards/${secondDashboard.id}`), viewer2Token)).status).toBe(
      200,
    );

    // 删除菜单后：viewer 不再看到图标，看板定义与数据被拒
    expect((await withAuth(app.httpRequest().delete(`/api/menus/${menu.id}`))).status).toBe(200);
    expect(await myMenus(viewerToken)).toEqual([]);
    expect((await withAuth(app.httpRequest().get(`/api/dashboards/${dashboard.id}`), viewerToken)).status).toBe(403);
    expect((await withAuth(app.httpRequest().get(`/api/dashboards/${dashboard.id}/data`), viewerToken)).status).toBe(
      403,
    );
  });
});
