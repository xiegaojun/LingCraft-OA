import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql } from '../helpers/database.ts';
import { flowFixtures, resetFlowFixtures } from '../flows/fixtures.ts';

interface RecordBody {
  id: number;
  createdBy: number | null;
  flowStatus: string;
  flowInstanceId: number | null;
  [field: string]: unknown;
}

interface RecordPageBody {
  list: RecordBody[];
  total: number;
  page: number;
  pageSize: number;
}

const FORM_FIELDS = [
  { name: 'reason', label: '请假事由', type: 'input', required: true },
  { name: 'days', label: '天数', type: 'number' },
];

interface FormUser {
  id: number;
  token: string;
  menuId: number;
}

describe('数据权限执行：表单记录、关联表单与流程参与人只读例外（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let fx: ReturnType<typeof flowFixtures>;

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  beforeEach(async () => {
    await resetFlowFixtures();
    await executeSql('UPDATE `sys_user` SET `data_permission` = 0');
    await executeSql('UPDATE `sys_dept` SET `data_permission` = 0');
    fx = flowFixtures(app, adminToken);
  });

  async function createFormWithMenu(name = '请假单'): Promise<{ formId: number; menuId: number }> {
    const form = await fx.createForm(name, FORM_FIELDS);
    const menu = await fx.createFormMenu(form.id, `${name}入口`);
    return { formId: form.id, menuId: menu.id };
  }

  /** 创建拥有该表单菜单入口（及工作台菜单）的用户；restricted=true 时开启其自身数据权限开关 */
  async function createFormUser(
    menuId: number,
    username: string,
    options: { restricted?: boolean } = {},
  ): Promise<FormUser> {
    const created = await fx.createUserWithAccess(username, {
      menuCodes: ['flow-center'],
      menuIds: [menuId],
    });
    if (options.restricted) {
      const updated = await fx.updateUser(created.id, { dataPermission: true });
      expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    }
    return { ...created, menuId };
  }

  async function listRecords(formId: number, token: string, query = ''): Promise<RecordPageBody> {
    const res = await fx.get(`/api/forms/${formId}/records${query}`, token);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as RecordPageBody;
  }

  describe('记录列表查看者过滤', () => {
    test('受限用户只返回本人创建记录，total 为过滤后数量且分页正确；非受限用户与管理员行为不变', async () => {
      const { formId, menuId } = await createFormWithMenu();
      const restricted = await createFormUser(menuId, 'restr1', { restricted: true });
      const normal = await createFormUser(menuId, 'normal1');

      await fx.createRecord(formId, { reason: '管理员一', days: 1 });
      await fx.createRecord(formId, { reason: '管理员二', days: 2 });
      const own1 = await fx.createRecord(formId, { reason: '本人一', days: 1 }, { token: restricted.token, menuId });
      const own2 = await fx.createRecord(formId, { reason: '本人二', days: 2 }, { token: restricted.token, menuId });
      const own3 = await fx.createRecord(formId, { reason: '本人三', days: 3 }, { token: restricted.token, menuId });

      const restrictedAll = await listRecords(formId, restricted.token, '?page=1&pageSize=50');
      expect(restrictedAll.total).toBe(3);
      expect(restrictedAll.list.map((item) => item.id)).toEqual([own3.id, own2.id, own1.id]);
      expect(restrictedAll.list.every((item) => item.createdBy === restricted.id)).toBe(true);

      const page1 = await listRecords(formId, restricted.token, '?page=1&pageSize=2');
      expect(page1).toMatchObject({ total: 3, page: 1, pageSize: 2 });
      expect(page1.list.map((item) => item.id)).toEqual([own3.id, own2.id]);
      const page2 = await listRecords(formId, restricted.token, '?page=2&pageSize=2');
      expect(page2).toMatchObject({ total: 3, page: 2, pageSize: 2 });
      expect(page2.list.map((item) => item.id)).toEqual([own1.id]);

      const normalAll = await listRecords(formId, normal.token, '?page=1&pageSize=50');
      expect(normalAll.total).toBe(5);
      const adminAll = await listRecords(formId, adminToken, '?page=1&pageSize=50');
      expect(adminAll.total).toBe(5);
    });
  });
});
