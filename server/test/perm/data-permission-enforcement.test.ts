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

  describe('记录详情、编辑与删除', () => {
    test('受限用户按 ID 读取非本人记录返回 404「记录不存在」，本人记录详情正常；非受限用户行为不变', async () => {
      const { formId, menuId } = await createFormWithMenu();
      const restricted = await createFormUser(menuId, 'restr2', { restricted: true });
      const normal = await createFormUser(menuId, 'normal2');
      const adminRecord = await fx.createRecord(formId, { reason: '管理员记录', days: 5 });
      const ownRecord = await fx.createRecord(
        formId,
        { reason: '本人记录', days: 1 },
        { token: restricted.token, menuId },
      );

      const other = await fx.get(`/api/forms/${formId}/records/${adminRecord.id}`, restricted.token);
      expect(other.status).toBe(404);
      expect(other.body.message).toBe('记录不存在');

      const own = await fx.get(`/api/forms/${formId}/records/${ownRecord.id}`, restricted.token);
      expect(own.status).toBe(200);
      expect(own.body.data).toMatchObject({ id: ownRecord.id, reason: '本人记录', createdBy: restricted.id });

      const normalOther = await fx.get(`/api/forms/${formId}/records/${adminRecord.id}`, normal.token);
      expect(normalOther.status).toBe(200);
      expect(normalOther.body.data).toMatchObject({ id: adminRecord.id, reason: '管理员记录' });

      const missing = await fx.get(`/api/forms/${formId}/records/999999`, restricted.token);
      expect(missing.status).toBe(404);
      expect(missing.body.message).toBe('记录不存在');
    });

    test('受限用户编辑/删除非本人记录返回 404「记录不存在」，本人记录正常；非受限用户行为不变', async () => {
      const { formId, menuId } = await createFormWithMenu();
      const restricted = await createFormUser(menuId, 'restr3', { restricted: true });
      const normal = await createFormUser(menuId, 'normal3');
      const adminRecord = await fx.createRecord(formId, { reason: '他人记录', days: 2 });
      const ownRecord = await fx.createRecord(
        formId,
        { reason: '本人记录', days: 1 },
        { token: restricted.token, menuId },
      );

      const updateOther = await fx.updateRecord(
        formId,
        adminRecord.id,
        { reason: '篡改' },
        { token: restricted.token, menuId },
      );
      expect(updateOther.status).toBe(404);
      expect(updateOther.body.message).toBe('记录不存在');

      const deleteOther = await fx.deleteRecord(formId, adminRecord.id, { token: restricted.token, menuId });
      expect(deleteOther.status).toBe(404);
      expect(deleteOther.body.message).toBe('记录不存在');

      // 他人记录未被改动或删除
      const untouched = await fx.get(`/api/forms/${formId}/records/${adminRecord.id}`, adminToken);
      expect(untouched.status).toBe(200);
      expect(untouched.body.data).toMatchObject({ reason: '他人记录', days: 2 });

      const updateOwn = await fx.updateRecord(
        formId,
        ownRecord.id,
        { reason: '修改本人记录' },
        { token: restricted.token, menuId },
      );
      expect(updateOwn.status).toBe(200);
      expect(updateOwn.body.data).toMatchObject({ reason: '修改本人记录', updatedBy: restricted.id });

      const deleteOwn = await fx.deleteRecord(formId, ownRecord.id, { token: restricted.token, menuId });
      expect(deleteOwn.status).toBe(200);
      const gone = await fx.get(`/api/forms/${formId}/records/${ownRecord.id}`, adminToken);
      expect(gone.status).toBe(404);

      // 非受限用户对他人记录的编辑/删除保持现有行为
      const updateByNormal = await fx.updateRecord(
        formId,
        adminRecord.id,
        { reason: '普通用户修改' },
        { token: normal.token, menuId },
      );
      expect(updateByNormal.status).toBe(200);
      const deleteByNormal = await fx.deleteRecord(formId, adminRecord.id, { token: normal.token, menuId });
      expect(deleteByNormal.status).toBe(200);
    });
  });
});
