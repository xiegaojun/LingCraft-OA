import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, executeSql, resetOrgFixtures } from '../helpers/database.ts';

const BATCH_TRIGGER = 'trg_test_user_batch_delete_tx';
const UPDATE_TRIGGER = 'trg_test_user_update_tx';

interface UserDetailBody {
  id: number;
  username: string;
  name: string;
  deptId: number | null;
  deptIds: number[];
  primaryDeptId: number | null;
  roleIds: number[];
}

describe('用户写库/批量删除事务原子性与选择器查询边界（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let rootDeptId: number;

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
  });

  afterAll(async () => {
    await executeSql(`DROP TRIGGER IF EXISTS \`${BATCH_TRIGGER}\``);
    await executeSql(`DROP TRIGGER IF EXISTS \`${UPDATE_TRIGGER}\``);
    await closeTestApp(app);
  });

  beforeEach(async () => {
    await executeSql(`DROP TRIGGER IF EXISTS \`${BATCH_TRIGGER}\``);
    await executeSql(`DROP TRIGGER IF EXISTS \`${UPDATE_TRIGGER}\``);
    await resetOrgFixtures();
    const tree = await withAuth(app.httpRequest().get('/api/depts/tree'));
    rootDeptId = (tree.body.data as Array<{ id: number }>)[0].id;
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T): T {
    return request.set('Authorization', `Bearer ${adminToken}`);
  }

  async function createDept(name: string): Promise<number> {
    const res = await withAuth(app.httpRequest().post('/api/depts')).send({ name, parentId: rootDeptId });
    expect(res.status).toBe(200);
    return res.body.data.id as number;
  }

  async function createRole(name: string): Promise<number> {
    const res = await withAuth(app.httpRequest().post('/api/roles')).send({ name });
    expect(res.status).toBe(200);
    return res.body.data.id as number;
  }

  async function createUser(payload: Record<string, unknown>): Promise<number> {
    const res = await withAuth(app.httpRequest().post('/api/users')).send({
      password: 'tx-pass-12345',
      ...payload,
    });
    expect(res.status).toBe(200);
    return res.body.data.id as number;
  }

  async function getUserDetail(id: number): Promise<UserDetailBody> {
    const res = await withAuth(app.httpRequest().get(`/api/users/${id}`));
    expect(res.status).toBe(200);
    return res.body.data as UserDetailBody;
  }

  test('批量删除第 2 个用户软删触发器报错时整批回滚：第 1 个用户行、角色与部门关系均保留', async () => {
    const deptId = await createDept('批量删除回滚部');
    const roleId = await createRole('批量删除回滚角色');
    const firstId = await createUser({
      username: 'tx_batch_first',
      name: '批量甲',
      deptIds: [deptId],
      primaryDeptId: deptId,
      roleIds: [roleId],
    });
    const secondId = await createUser({
      username: 'tx_batch_second',
      name: '批量乙',
      deptIds: [deptId],
      primaryDeptId: deptId,
      roleIds: [roleId],
    });

    try {
      await executeSql(`
        CREATE TRIGGER \`${BATCH_TRIGGER}\` BEFORE UPDATE ON \`sys_user\`
        FOR EACH ROW BEGIN
          IF NEW.id = ${secondId} AND NEW.is_deleted = 1 THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'injected second user delete failure';
          END IF;
        END
      `);
      const res = await withAuth(app.httpRequest().post('/api/users/batch-delete')).send({
        ids: [firstId, secondId],
      });
      expect(res.status).toBeGreaterThanOrEqual(400);

      const first = await getUserDetail(firstId);
      expect(first.username).toBe('tx_batch_first');
      expect(first.deptIds).toContain(deptId);
      expect(first.primaryDeptId).toBe(deptId);
      expect(first.roleIds).toEqual([roleId]);

      const second = await getUserDetail(secondId);
      expect(second.deptIds).toContain(deptId);
      expect(second.roleIds).toEqual([roleId]);
    } finally {
      await executeSql(`DROP TRIGGER IF EXISTS \`${BATCH_TRIGGER}\``);
    }

    // 触发器清理后正常批量删除仍成功
    const after = await withAuth(app.httpRequest().post('/api/users/batch-delete')).send({
      ids: [firstId, secondId],
    });
    expect(after.status).toBe(200);
  });

  test('编辑用户关系替换触发器报错时整体回滚：基本字段、部门关系与角色均保持原值', async () => {
    const deptA = await createDept('事务原部门');
    const deptB = await createDept('事务新部门');
    const roleA = await createRole('事务原角色');
    const roleB = await createRole('事务新角色');
    const userId = await createUser({
      username: 'tx_update_user',
      name: '事务原名',
      deptIds: [deptA],
      primaryDeptId: deptA,
      roleIds: [roleA],
    });

    try {
      await executeSql(`
        CREATE TRIGGER \`${UPDATE_TRIGGER}\` BEFORE INSERT ON \`sys_user_role\`
        FOR EACH ROW BEGIN
          IF NEW.role_id = ${roleB} THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'injected role insert failure';
          END IF;
        END
      `);
      const res = await withAuth(app.httpRequest().put(`/api/users/${userId}`)).send({
        name: '事务新名',
        deptIds: [deptB],
        primaryDeptId: deptB,
        roleIds: [roleB],
      });
      expect(res.status).toBeGreaterThanOrEqual(400);

      const detail = await getUserDetail(userId);
      expect(detail.name).toBe('事务原名');
      expect(detail.deptId).toBe(deptA);
      expect(detail.primaryDeptId).toBe(deptA);
      expect(detail.deptIds).toEqual([deptA]);
      expect(detail.roleIds).toEqual([roleA]);
    } finally {
      await executeSql(`DROP TRIGGER IF EXISTS \`${UPDATE_TRIGGER}\``);
    }
  });

  test('GET /api/users/search 的 excludeIds 上限 200：201 个返回 400，200 个正常返回', async () => {
    const ids200 = Array.from({ length: 200 }, (_, i) => i + 1).join(',');
    const ids201 = Array.from({ length: 201 }, (_, i) => i + 1).join(',');
    const ok = await withAuth(app.httpRequest().get(`/api/users/search?excludeIds=${ids200}`));
    expect(ok.status).toBe(200);
    const over = await withAuth(app.httpRequest().get(`/api/users/search?excludeIds=${ids201}`));
    expect(over.status).toBe(400);
    expect(over.body.message).toContain('200');
  });

  test('excludeDeptId 与列表 deptId 过滤严格互补：覆盖仅旧 sys_user.dept_id 归属与关系行归属用户', async () => {
    const deptId = await createDept('历史回退归属部');
    const legacyUserId = await createUser({ username: 'legacy_dept_only', name: '仅旧字段用户' });
    await executeSql('UPDATE sys_user SET dept_id = ? WHERE id = ?', [deptId, legacyUserId]);
    const linkUserId = await createUser({
      username: 'link_dept_user',
      name: '关系归属用户',
      deptIds: [deptId],
      primaryDeptId: deptId,
    });

    const listed = await withAuth(app.httpRequest().get(`/api/users?deptId=${deptId}&pageSize=100`));
    expect(listed.status).toBe(200);
    const listedIds = (listed.body.data.list as Array<{ id: number }>).map((u) => u.id);
    expect(listedIds).toEqual(expect.arrayContaining([legacyUserId, linkUserId]));

    const searchedAll = await withAuth(app.httpRequest().get('/api/users/search?status=all&pageSize=100'));
    const searchedIds = (searchedAll.body.data.list as Array<{ id: number }>).map((u) => u.id);
    expect(searchedIds).toEqual(expect.arrayContaining([legacyUserId, linkUserId]));

    const excluded = await withAuth(
      app.httpRequest().get(`/api/users/search?status=all&pageSize=100&excludeDeptId=${deptId}`),
    );
    expect(excluded.status).toBe(200);
    const excludedIds = (excluded.body.data.list as Array<{ id: number }>).map((u) => u.id);
    expect(excludedIds).not.toContain(legacyUserId);
    expect(excludedIds).not.toContain(linkUserId);
  });

  test('form-options/users 主部门取 is_primary=1 关系行优先于旧 sys_user.dept_id', async () => {
    const deptA = await createDept('旧主部门候选部');
    const deptB = await createDept('关系主部门候选部');
    const userId = await createUser({
      username: 'option_primary_dept_user',
      name: '选项主部门用户',
      deptIds: [deptA, deptB],
      primaryDeptId: deptB,
    });
    await executeSql('UPDATE sys_user SET dept_id = ? WHERE id = ?', [deptA, userId]);
    // 触发一次业务写使选项缓存版本失效后重算
    const touch = await withAuth(app.httpRequest().put(`/api/users/${userId}`)).send({ name: '选项主部门用户甲' });
    expect(touch.status).toBe(200);

    const res = await withAuth(app.httpRequest().get('/api/form-options/users'));
    expect(res.status).toBe(200);
    const option = (res.body.data.users as Array<{ id: number; deptId: number | null; deptName: string | null }>).find(
      (u) => u.id === userId,
    );
    expect(option).toMatchObject({ deptId: deptB, deptName: '关系主部门候选部' });
  });
});
