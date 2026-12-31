import fsp from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import {
  closeTestApp,
  createTestApp,
  dropBusinessTables,
  executeSql,
  queryRows,
  resetRbacFixtures,
} from '../helpers/database.ts';

/** 测试库中视为元数据/文件域、不随用例 DROP 的表 */
const METADATA_TABLES = new Set([
  'sys_user',
  'sys_dept',
  'sys_menu',
  'sys_button',
  'sys_menu_button',
  'sys_user_dept',
  'sys_dept_leader',
  'sys_role',
  'sys_user_role',
  'sys_role_menu',
  'sys_role_button',
  'sys_user_setting',
  'sys_file',
  'sys_file_folder',
  'form_def',
  'view_def',
  'dashboard_def',
  'flow_def',
  'flow_instance',
  'flow_task',
  'flow_approval_record',
  'flow_cc',
  'serial_counter',
]);

const DATETIME_FORMAT = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

interface FormItemBody {
  id: number;
  name: string;
  tableName: string;
}

interface MenuItemBody {
  id: number;
  code: string | null;
}

interface GrantButtonNode {
  configId: number;
  code: string;
}

interface RecycleRecordBody {
  formId: number;
  formName: string;
  recordId: number;
  recordTitle: string;
  deletedBy: number | null;
  deletedByName: string | null;
  deletedAt: string | null;
  /** 引用该表单的菜单名（按菜单 id 升序；无菜单引用时为空数组） */
  appNames: string[];
}

interface RecycleRecordListBody {
  list: RecycleRecordBody[];
  total: number;
  page: number;
  pageSize: number;
}

interface RecycleFileBody {
  id: number;
  name: string;
  size: number;
  mime: string;
  folderId: number | null;
  folderName: string;
  folderPath: string[];
  deletedBy: number | null;
  deletedByName: string | null;
  deletedAt: string | null;
}

interface RecycleFileListBody {
  list: RecycleFileBody[];
  total: number;
  page: number;
  pageSize: number;
}

interface FileItemBody {
  id: number;
  name: string;
  key: string;
  url: string;
  size: number;
  folderId: number | null;
  folderName: string;
  folderPath: string[];
}

interface FileListBody {
  list: FileItemBody[];
  total: number;
  page: number;
  pageSize: number;
}

interface FolderItemBody {
  id: number;
  name: string;
}

describe('回收站：按删除人隔离、恢复与彻底删除（数据/文件两页签，Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let adminId: number;
  let recycleMenuId: number;
  let fileManageMenuId: number;
  let formId: number;
  let formMenuId: number;
  let tableName: string;
  let restoreConfigId: number;
  let purgeConfigId: number;
  let restoreBuiltinConfigId: number;
  let purgeBuiltinConfigId: number;
  let fileManageConfigIds: number[];

  beforeAll(async () => {
    app = await createTestApp();
    const login = await loginAsAdmin(app);
    adminToken = login.token;
    adminId = login.body.data.user.id;
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  beforeEach(async () => {
    await resetRbacFixtures();
    await executeSql('DELETE FROM sys_file');
    await executeSql('DELETE FROM sys_file_folder WHERE parent_id IS NOT NULL');
    await executeSql('DELETE FROM sys_file_folder WHERE kind = ?', ['user']);
    await dropBusinessTables(METADATA_TABLES);
    await executeSql('DELETE FROM form_def');

    const menusRes = await withAuth(app.httpRequest().get('/api/menus?pageSize=100'));
    expect(menusRes.status).toBe(200);
    const menus = (menusRes.body.data as { list: MenuItemBody[] }).list;
    recycleMenuId = menus.find((menu) => menu.code === 'recycle-bin')!.id;
    fileManageMenuId = menus.find((menu) => menu.code === 'file-manage')!.id;

    const grantRes = await withAuth(app.httpRequest().get('/api/roles/grant-options'));
    expect(grantRes.status).toBe(200);
    const tree = (grantRes.body.data as { tree: Array<{ code: string | null; children: GrantButtonNode[] }> }).tree;
    const recycleButtons = tree.find((node) => node.code === 'recycle-bin')?.children ?? [];
    restoreConfigId = recycleButtons.find((button) => button.code.endsWith(':restoreBusiness'))!.configId;
    purgeConfigId = recycleButtons.find((button) => button.code.endsWith(':purgeBusiness'))!.configId;
    restoreBuiltinConfigId = recycleButtons.find((button) => button.code.endsWith(':restoreBuiltin'))!.configId;
    purgeBuiltinConfigId = recycleButtons.find((button) => button.code.endsWith(':purgeBuiltin'))!.configId;
    fileManageConfigIds = (tree.find((node) => node.code === 'file-manage')?.children ?? []).map(
      (button) => button.configId,
    );
    expect(restoreConfigId).toBeGreaterThan(0);
    expect(purgeConfigId).toBeGreaterThan(0);
    expect(restoreBuiltinConfigId).toBeGreaterThan(0);
    expect(purgeBuiltinConfigId).toBeGreaterThan(0);
    expect(fileManageConfigIds).toHaveLength(5);

    const formRes = await withAuth(app.httpRequest().post('/api/forms')).send({
      name: '报销单',
      tableName: 'recycle_record',
      fields: [
        { name: 'title', label: '标题', type: 'input', required: true },
        { name: 'applicant', label: '申请人', type: 'input' },
      ],
    });
    expect(formRes.status).toBe(200);
    const form = formRes.body.data as FormItemBody;
    formId = form.id;
    tableName = form.tableName;

    const menuRes = await withAuth(app.httpRequest().post('/api/menus')).send({
      name: '报销单入口',
      icon: '📝',
      sort: 200,
      contentType: 'form',
      target: formId,
    });
    expect(menuRes.status).toBe(200);
    formMenuId = (menuRes.body.data as MenuItemBody).id;
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T, token = adminToken): T {
    return request.set('Authorization', `Bearer ${token}`);
  }

  function storageDirOf(target: MockApplication): string {
    return (target as unknown as { config: { fileStorage: { dir: string } } }).config.fileStorage.dir;
  }

  async function createRole(name: string, menuIds: number[], buttonConfigIds: number[] = []): Promise<number> {
    const res = await withAuth(app.httpRequest().post('/api/roles')).send({ name, menuIds, buttonConfigIds });
    expect(res.status).toBe(200);
    return res.body.data.id as number;
  }

  async function createUserAndLogin(username: string, roleIds: number[], name = '测试用户') {
    const res = await withAuth(app.httpRequest().post('/api/users')).send({
      username,
      name,
      password: 'user-pass-1',
      roleIds,
    });
    expect(res.status).toBe(200);
    const userId = res.body.data.id as number;
    const login = await loginAs(app, username, 'user-pass-1');
    return { token: login.token, userId };
  }

  /** 表单填报 + 回收站（恢复/彻底删除）用户 */
  async function createFormRecycleUser(username: string) {
    const roleId = await createRole('表单填报与回收站', [formMenuId, recycleMenuId], [restoreConfigId, purgeConfigId]);
    return createUserAndLogin(username, [roleId], '表单用户');
  }

  /** 文件管理（全部固定按钮）+ 回收站（恢复/彻底删除（内置应用数据））用户 */
  async function createFileRecycleUser(username: string) {
    const roleId = await createRole(
      '文件管理与回收站',
      [fileManageMenuId, recycleMenuId],
      [...fileManageConfigIds, restoreBuiltinConfigId, purgeBuiltinConfigId],
    );
    return createUserAndLogin(username, [roleId], '文件用户');
  }

  async function createRecordAs(
    token: string,
    payload: Record<string, unknown>,
    draft = false,
  ): Promise<{ id: number }> {
    const res = await withAuth(app.httpRequest().post(`/api/forms/${formId}/records${draft ? '?draft=1' : ''}`), token)
      .set('X-Menu-Id', String(formMenuId))
      .send(payload);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as { id: number };
  }

  async function deleteRecordAs(token: string, recordId: number): Promise<void> {
    const res = await withAuth(app.httpRequest().delete(`/api/forms/${formId}/records/${recordId}`), token).set(
      'X-Menu-Id',
      String(formMenuId),
    );
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  }

  async function recordRow(recordId: number): Promise<Record<string, unknown>> {
    const rows = await queryRows<Record<string, unknown>>(
      `SELECT is_deleted, deleted_by, deleted_at, updated_by FROM \`${tableName}\` WHERE id = ?`,
      [recordId],
    );
    return rows[0] ?? {};
  }

  async function getRecycleRecords(token: string, query = ''): Promise<RecycleRecordListBody> {
    const res = await withAuth(app.httpRequest().get(`/api/recycle/records${query}`), token);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as RecycleRecordListBody;
  }

  async function getRecycleFiles(token: string, query = ''): Promise<RecycleFileListBody> {
    const res = await withAuth(app.httpRequest().get(`/api/recycle/files${query}`), token);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as RecycleFileListBody;
  }

  async function createFolder(token: string, name: string, parentId?: number): Promise<FolderItemBody> {
    const payload: Record<string, unknown> = { name };
    if (parentId !== undefined) {
      payload.parentId = parentId;
    }
    const res = await withAuth(app.httpRequest().post('/api/files/folders'), token).send(payload);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as FolderItemBody;
  }

  async function uploadFile(
    token: string,
    fields: Record<string, string>,
    filename: string,
    content: Buffer | string = 'hello',
  ): Promise<FileItemBody> {
    let req = app.httpRequest().post('/api/files/upload').set('Authorization', `Bearer ${token}`);
    for (const [key, value] of Object.entries(fields)) {
      req = req.field(key, value);
    }
    req = req.attach('files', Buffer.isBuffer(content) ? content : Buffer.from(content), {
      filename,
      contentType: 'text/plain',
    });
    const res = await req;
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body.data as FileItemBody[])[0];
  }

  async function deleteFileAs(token: string, fileId: number): Promise<void> {
    const res = await withAuth(app.httpRequest().delete(`/api/files/${fileId}`), token);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  }

  test('回收站接口权限：未登录 401；无回收站菜单权限 403；有菜单缺按钮 403；业务/内置四按钮分别校验；admin 绕过', async () => {
    const endpoints: Array<[method: 'get' | 'post' | 'delete', url: string]> = [
      ['get', '/api/recycle/records'],
      ['get', '/api/recycle/files'],
      ['get', '/api/recycle/builtin'],
      ['post', '/api/recycle/records/1/1/restore'],
      ['delete', '/api/recycle/records/1/1'],
      ['post', '/api/recycle/records/restore-all'],
      ['post', '/api/recycle/records/purge-all'],
      ['post', '/api/recycle/files/1/restore'],
      ['delete', '/api/recycle/files/1'],
      ['post', '/api/recycle/files/restore-all'],
      ['post', '/api/recycle/files/purge-all'],
      ['post', '/api/recycle/builtin/user/1/restore'],
      ['delete', '/api/recycle/builtin/user/1'],
      ['post', '/api/recycle/builtin/restore-all'],
      ['post', '/api/recycle/builtin/purge-all'],
    ];
    for (const [method, url] of endpoints) {
      const res = await app.httpRequest()[method](url);
      expect(res.status, `${method} ${url}`).toBe(401);
    }

    // 没有回收站菜单权限的用户（只有表单菜单）：读与所有写操作均 403
    const formOnlyRole = await createRole('仅表单填报', [formMenuId]);
    const formOnly = await createUserAndLogin('perm-form', [formOnlyRole]);
    for (const url of ['/api/recycle/records', '/api/recycle/files', '/api/recycle/builtin']) {
      const res = await withAuth(app.httpRequest().get(url), formOnly.token);
      expect(res.status, url).toBe(403);
    }
    const deniedByMenu = await withAuth(app.httpRequest().post('/api/recycle/records/1/1/restore'), formOnly.token);
    expect(deniedByMenu.status).toBe(403);
    expect(deniedByMenu.body.message).toContain('回收站');

    // 有回收站菜单权限但无按钮权限：可读，所有写操作 403 且提示缺少按钮权限码
    const menuOnlyRole = await createRole('回收站访客', [recycleMenuId]);
    const menuOnly = await createUserAndLogin('perm-menu', [menuOnlyRole]);
    expect(await getRecycleRecords(menuOnly.token)).toEqual({ list: [], total: 0, page: 1, pageSize: 10 });
    expect(await getRecycleFiles(menuOnly.token)).toEqual({ list: [], total: 0, page: 1, pageSize: 10 });
    const writeCalls: Array<() => Promise<{ status: number; body: { message: string } }>> = [
      () => withAuth(app.httpRequest().post('/api/recycle/records/1/1/restore'), menuOnly.token),
      () => withAuth(app.httpRequest().delete('/api/recycle/records/1/1'), menuOnly.token),
      () => withAuth(app.httpRequest().post('/api/recycle/records/restore-all'), menuOnly.token),
      () => withAuth(app.httpRequest().post('/api/recycle/records/purge-all'), menuOnly.token),
      () => withAuth(app.httpRequest().post('/api/recycle/files/1/restore'), menuOnly.token),
      () => withAuth(app.httpRequest().delete('/api/recycle/files/1'), menuOnly.token),
      () => withAuth(app.httpRequest().post('/api/recycle/files/restore-all'), menuOnly.token),
      () => withAuth(app.httpRequest().post('/api/recycle/files/purge-all'), menuOnly.token),
      () => withAuth(app.httpRequest().post('/api/recycle/builtin/user/1/restore'), menuOnly.token),
      () => withAuth(app.httpRequest().delete('/api/recycle/builtin/user/1'), menuOnly.token),
      () => withAuth(app.httpRequest().post('/api/recycle/builtin/restore-all'), menuOnly.token),
      () => withAuth(app.httpRequest().post('/api/recycle/builtin/purge-all'), menuOnly.token),
    ];
    for (const send of writeCalls) {
      const res = await send();
      expect(res.status).toBe(403);
      expect(res.body.message).toContain(`缺少按钮权限「menu:${recycleMenuId}:`);
    }

    // 仅授予业务数据恢复：业务恢复进入业务逻辑（无记录 404），业务彻底删除 403，文件/内置恢复 403
    const restoreOnlyRole = await createRole('回收站恢复员', [recycleMenuId], [restoreConfigId]);
    const restoreOnly = await createUserAndLogin('perm-restore', [restoreOnlyRole]);
    const restoreAllowed = await withAuth(
      app.httpRequest().post('/api/recycle/records/1/1/restore'),
      restoreOnly.token,
    );
    expect(restoreAllowed.status).toBe(404);
    const purgeDenied = await withAuth(app.httpRequest().delete('/api/recycle/records/1/1'), restoreOnly.token);
    expect(purgeDenied.status).toBe(403);
    expect(purgeDenied.body.message).toContain(`menu:${recycleMenuId}:purgeBusiness`);
    const fileRestoreDenied = await withAuth(app.httpRequest().post('/api/recycle/files/1/restore'), restoreOnly.token);
    expect(fileRestoreDenied.status).toBe(403);
    expect(fileRestoreDenied.body.message).toContain(`menu:${recycleMenuId}:restoreBuiltin`);
    const builtinRestoreDenied = await withAuth(
      app.httpRequest().post('/api/recycle/builtin/user/1/restore'),
      restoreOnly.token,
    );
    expect(builtinRestoreDenied.status).toBe(403);

    // 仅授予内置应用数据恢复：文件/内置恢复进入业务逻辑（无记录 404），业务恢复 403
    const builtinOnlyRole = await createRole('内置恢复员', [recycleMenuId], [restoreBuiltinConfigId]);
    const builtinOnly = await createUserAndLogin('perm-builtin', [builtinOnlyRole]);
    const builtinRestoreAllowed = await withAuth(
      app.httpRequest().post('/api/recycle/builtin/user/1/restore'),
      builtinOnly.token,
    );
    expect(builtinRestoreAllowed.status).toBe(404);
    const fileRestoreAllowed = await withAuth(
      app.httpRequest().post('/api/recycle/files/1/restore'),
      builtinOnly.token,
    );
    expect(fileRestoreAllowed.status).toBe(404);
    const businessDenied = await withAuth(
      app.httpRequest().post('/api/recycle/records/1/1/restore'),
      builtinOnly.token,
    );
    expect(businessDenied.status).toBe(403);
    expect(businessDenied.body.message).toContain(`menu:${recycleMenuId}:restoreBusiness`);

    // admin 绕过权限校验
    for (const url of ['/api/recycle/records', '/api/recycle/files', '/api/recycle/builtin']) {
      const res = await withAuth(app.httpRequest().get(url));
      expect(res.status, url).toBe(200);
    }
  });

  test('数据页签：仅展示本人删除的表单业务记录（admin 同样只看自己），含草稿、按删除时间倒序、默认每页 10 条', async () => {
    const bob = await createFormRecycleUser('bob');

    for (let index = 1; index <= 11; index += 1) {
      const record = await createRecordAs(
        adminToken,
        { title: `管理员记录-${index}`, applicant: '管理员' },
        index === 11,
      );
      await deleteRecordAs(adminToken, record.id);
    }
    const active = await createRecordAs(adminToken, { title: '未删除记录' });
    const bobRecord = await createRecordAs(bob.token, { title: '鲍勃的记录', applicant: '鲍勃' });
    await deleteRecordAs(bob.token, bobRecord.id);

    // admin：11 条（默认每页 10），最新删除在前；记录标识取表单字段标题，含表单名与删除时间
    const firstPage = await getRecycleRecords(adminToken);
    expect(firstPage).toMatchObject({ total: 11, page: 1, pageSize: 10 });
    expect(firstPage.list).toHaveLength(10);
    expect(firstPage.list[0]).toMatchObject({
      formId,
      formName: '报销单',
      recordTitle: '管理员记录-11',
    });
    expect(firstPage.list[0].deletedAt).toMatch(DATETIME_FORMAT);
    expect(firstPage.list.map((item) => item.recordTitle)).not.toContain('未删除记录');
    expect(firstPage.list.map((item) => item.recordTitle)).not.toContain('鲍勃的记录');
    expect(firstPage.list.map((item) => item.recordTitle).sort()).toEqual(
      Array.from({ length: 10 }, (_, index) => `管理员记录-${index + 2}`).sort(),
    );
    const secondPage = await getRecycleRecords(adminToken, '?page=2');
    expect(secondPage).toMatchObject({ total: 11, page: 2, pageSize: 10 });
    expect(secondPage.list.map((item) => item.recordTitle)).toEqual(['管理员记录-1']);

    // bob：只看得到自己删除的那条（admin 删除的 11 条不可见）
    const bobList = await getRecycleRecords(bob.token);
    expect(bobList).toMatchObject({ total: 1, page: 1, pageSize: 10 });
    expect(bobList.list[0]).toMatchObject({
      formId,
      formName: '报销单',
      recordId: bobRecord.id,
      recordTitle: '鲍勃的记录',
    });
    expect(bobList.list[0].deletedAt).toMatch(DATETIME_FORMAT);
    expect(active.id).toBeGreaterThan(0);

    // 每页条数校验沿用统一列表规范
    const badPage = await withAuth(app.httpRequest().get('/api/recycle/records?pageSize=15'), adminToken);
    expect(badPage.status).toBe(400);
    expect(badPage.body.message).toBe('每页条数只能是 10/20/50/100');
  });

  test('回收站数据与文件页签列排序：默认删除时间倒序、白名单升降序与跨页、非法字段/方向 400', async () => {
    // ---------- 数据页签 ----------
    // 第二个表单（差旅单）用于区分 formName 排序
    const formBRes = await withAuth(app.httpRequest().post('/api/forms')).send({
      name: '差旅单',
      tableName: 'recycle_record_b',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    });
    expect(formBRes.status).toBe(200);
    const formB = formBRes.body.data as FormItemBody;
    const menuBRes = await withAuth(app.httpRequest().post('/api/menus')).send({
      name: '差旅单入口',
      icon: '🧾',
      sort: 210,
      contentType: 'form',
      target: formB.id,
    });
    expect(menuBRes.status).toBe(200);
    const menuBId = (menuBRes.body.data as MenuItemBody).id;
    const createRecordB = async (title: string): Promise<number> => {
      const res = await withAuth(app.httpRequest().post(`/api/forms/${formB.id}/records`))
        .set('X-Menu-Id', String(menuBId))
        .send({ title });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return (res.body.data as { id: number }).id;
    };
    const deleteRecordB = async (recordId: number): Promise<void> => {
      const res = await withAuth(app.httpRequest().delete(`/api/forms/${formB.id}/records/${recordId}`)).set(
        'X-Menu-Id',
        String(menuBId),
      );
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    };
    const r1 = await createRecordAs(adminToken, { title: '甲记录' });
    const r2 = await createRecordAs(adminToken, { title: '乙记录' });
    const r3 = await createRecordB('丙记录');
    await deleteRecordAs(adminToken, r1.id);
    await deleteRecordAs(adminToken, r2.id);
    await deleteRecordB(r3);
    // 固定删除时间以便断言删除时间排序
    await executeSql(`UPDATE \`${tableName}\` SET deleted_at = ? WHERE id = ?`, ['2026-01-01 10:00:01', r1.id]);
    await executeSql(`UPDATE \`${tableName}\` SET deleted_at = ? WHERE id = ?`, ['2026-01-01 10:00:02', r2.id]);
    await executeSql(`UPDATE \`${formB.tableName}\` SET deleted_at = ? WHERE id = ?`, ['2026-01-01 10:00:03', r3]);

    const recordTitles = (body: RecycleRecordListBody) => body.list.map((item) => item.recordTitle);

    // 默认按删除时间倒序（最新删除在前）；显式默认参数等价默认
    expect(recordTitles(await getRecycleRecords(adminToken))).toEqual(['丙记录', '乙记录', '甲记录']);
    expect(recordTitles(await getRecycleRecords(adminToken, '?sortField=deletedAt&sortOrder=desc'))).toEqual([
      '丙记录',
      '乙记录',
      '甲记录',
    ]);
    expect(recordTitles(await getRecycleRecords(adminToken, '?sortField=deletedAt&sortOrder=asc'))).toEqual([
      '甲记录',
      '乙记录',
      '丙记录',
    ]);
    // 表单名排序（差旅单 < 报销单；同表单同值按 recordId 同向兜底）
    expect(recordTitles(await getRecycleRecords(adminToken, '?sortField=formName&sortOrder=asc'))).toEqual([
      '丙记录',
      '甲记录',
      '乙记录',
    ]);
    expect(recordTitles(await getRecycleRecords(adminToken, '?sortField=formName&sortOrder=desc'))).toEqual([
      '乙记录',
      '甲记录',
      '丙记录',
    ]);
    // 删除人排序（本人删除，名称一致）可用
    const byDeletedBy = await getRecycleRecords(adminToken, '?sortField=deletedBy&sortOrder=asc');
    expect(byDeletedBy.total).toBe(3);

    // 分页服务端排序：再删 10 条，共 13 条；formName 升序时差旅单最前，报销单内按 recordId 升序跨页
    for (let index = 1; index <= 10; index += 1) {
      const extra = await createRecordAs(adminToken, { title: `分页-${String(index).padStart(2, '0')}` });
      await deleteRecordAs(adminToken, extra.id);
    }
    const recordPage1 = await getRecycleRecords(adminToken, '?sortField=formName&sortOrder=asc&page=1&pageSize=10');
    expect(recordPage1).toMatchObject({ total: 13, page: 1, pageSize: 10 });
    expect(recordTitles(recordPage1)).toEqual([
      '丙记录',
      '甲记录',
      '乙记录',
      '分页-01',
      '分页-02',
      '分页-03',
      '分页-04',
      '分页-05',
      '分页-06',
      '分页-07',
    ]);
    const recordPage2 = await getRecycleRecords(adminToken, '?sortField=formName&sortOrder=asc&page=2&pageSize=10');
    expect(recordTitles(recordPage2)).toEqual(['分页-08', '分页-09', '分页-10']);

    // 非法排序字段/方向 400
    const badRecordCases: Array<{ query: string; message: string }> = [
      { query: '?sortField=recordTitle&sortOrder=asc', message: '不支持的排序字段「recordTitle」' },
      { query: '?sortField=appName&sortOrder=asc', message: '不支持的排序字段「appName」' },
      { query: '?sortField=ghost&sortOrder=asc', message: '不支持的排序字段「ghost」' },
      { query: '?sortField=formName&sortOrder=ASC', message: '不支持的排序方向' },
      { query: '?sortField=formName&sortOrder=up', message: '不支持的排序方向' },
    ];
    for (const item of badRecordCases) {
      const res = await withAuth(app.httpRequest().get(`/api/recycle/records${item.query}`), adminToken);
      expect(res.status, item.query).toBe(400);
      expect(res.body.code).toBe(400);
      expect(res.body.message, item.query).toContain(item.message);
    }

    // ---------- 文件页签 ----------
    const folder = await createFolder(adminToken, '回收站排序列');
    // 上传顺序：b(10B) → c(30B) → a(20B)
    const fileB = await uploadFile(adminToken, { source: 'file', folderId: String(folder.id) }, 'b.txt', '0123456789');
    const fileC = await uploadFile(
      adminToken,
      { source: 'file', folderId: String(folder.id) },
      'c.txt',
      '012345678901234567890123456789',
    );
    const fileA = await uploadFile(
      adminToken,
      { source: 'file', folderId: String(folder.id) },
      'a.txt',
      '01234567890123456789',
    );
    await deleteFileAs(adminToken, fileB.id);
    await deleteFileAs(adminToken, fileC.id);
    await deleteFileAs(adminToken, fileA.id);
    await executeSql('UPDATE sys_file SET deleted_at = ? WHERE id = ?', ['2026-01-01 10:00:01', fileB.id]);
    await executeSql('UPDATE sys_file SET deleted_at = ? WHERE id = ?', ['2026-01-01 10:00:02', fileC.id]);
    await executeSql('UPDATE sys_file SET deleted_at = ? WHERE id = ?', ['2026-01-01 10:00:03', fileA.id]);

    const fileNames = (body: RecycleFileListBody) => body.list.map((file) => file.name);

    // 默认按删除时间倒序；显式默认参数等价默认
    expect(fileNames(await getRecycleFiles(adminToken))).toEqual(['a.txt', 'c.txt', 'b.txt']);
    expect(fileNames(await getRecycleFiles(adminToken, '?sortField=deletedAt&sortOrder=desc'))).toEqual([
      'a.txt',
      'c.txt',
      'b.txt',
    ]);
    expect(fileNames(await getRecycleFiles(adminToken, '?sortField=deletedAt&sortOrder=asc'))).toEqual([
      'b.txt',
      'c.txt',
      'a.txt',
    ]);
    // 名称 / 大小 / 删除人（同值按 id 同向兜底）排序
    expect(fileNames(await getRecycleFiles(adminToken, '?sortField=name&sortOrder=asc'))).toEqual([
      'a.txt',
      'b.txt',
      'c.txt',
    ]);
    expect(fileNames(await getRecycleFiles(adminToken, '?sortField=name&sortOrder=desc'))).toEqual([
      'c.txt',
      'b.txt',
      'a.txt',
    ]);
    expect(fileNames(await getRecycleFiles(adminToken, '?sortField=size&sortOrder=asc'))).toEqual([
      'b.txt',
      'a.txt',
      'c.txt',
    ]);
    expect(fileNames(await getRecycleFiles(adminToken, '?sortField=size&sortOrder=desc'))).toEqual([
      'c.txt',
      'a.txt',
      'b.txt',
    ]);
    expect(fileNames(await getRecycleFiles(adminToken, '?sortField=deletedBy&sortOrder=asc'))).toEqual([
      'b.txt',
      'c.txt',
      'a.txt',
    ]);
    expect(fileNames(await getRecycleFiles(adminToken, '?sortField=deletedBy&sortOrder=desc'))).toEqual([
      'a.txt',
      'c.txt',
      'b.txt',
    ]);

    // 分页服务端排序：再上传 12 个文件并删除原文件夹（递归软删），按名称升序/降序逐页取
    for (let index = 1; index <= 12; index += 1) {
      await uploadFile(
        adminToken,
        { source: 'file', folderId: String(folder.id) },
        `n${String(index).padStart(2, '0')}.txt`,
        'x',
      );
    }
    const deleteFolderRes = await withAuth(app.httpRequest().delete(`/api/files/folders/${folder.id}`), adminToken);
    expect(deleteFolderRes.status).toBe(200);
    const fileAscPage1 = await getRecycleFiles(adminToken, '?sortField=name&sortOrder=asc&page=1&pageSize=10');
    expect(fileAscPage1).toMatchObject({ total: 15, page: 1, pageSize: 10 });
    expect(fileNames(fileAscPage1)).toEqual([
      'a.txt',
      'b.txt',
      'c.txt',
      'n01.txt',
      'n02.txt',
      'n03.txt',
      'n04.txt',
      'n05.txt',
      'n06.txt',
      'n07.txt',
    ]);
    const fileAscPage2 = await getRecycleFiles(adminToken, '?sortField=name&sortOrder=asc&page=2&pageSize=10');
    expect(fileNames(fileAscPage2)).toEqual(['n08.txt', 'n09.txt', 'n10.txt', 'n11.txt', 'n12.txt']);
    const fileDescPage1 = await getRecycleFiles(adminToken, '?sortField=name&sortOrder=desc&page=1&pageSize=10');
    expect(fileNames(fileDescPage1)).toEqual([
      'n12.txt',
      'n11.txt',
      'n10.txt',
      'n09.txt',
      'n08.txt',
      'n07.txt',
      'n06.txt',
      'n05.txt',
      'n04.txt',
      'n03.txt',
    ]);
    const fileDescPage2 = await getRecycleFiles(adminToken, '?sortField=name&sortOrder=desc&page=2&pageSize=10');
    expect(fileNames(fileDescPage2)).toEqual(['n02.txt', 'n01.txt', 'c.txt', 'b.txt', 'a.txt']);

    // 非法排序字段/方向 400
    const badFileCases: Array<{ query: string; message: string }> = [
      { query: '?sortField=folderPath&sortOrder=asc', message: '不支持的排序字段「folderPath」' },
      { query: '?sortField=ghost&sortOrder=asc', message: '不支持的排序字段「ghost」' },
      { query: '?sortField=name&sortOrder=ASC', message: '不支持的排序方向' },
      { query: '?sortField=size&sortOrder=up', message: '不支持的排序方向' },
    ];
    for (const item of badFileCases) {
      const res = await withAuth(app.httpRequest().get(`/api/recycle/files${item.query}`), adminToken);
      expect(res.status, item.query).toBe(400);
      expect(res.body.code).toBe(400);
      expect(res.body.message, item.query).toContain(item.message);
    }
  });

  test('单条恢复与彻底删除记录：草稿恢复仍为草稿并回到原处可用、彻底删除后数据库行不存在；不可操作他人删除的记录', async () => {
    const bob = await createFormRecycleUser('bob');
    // 其他回收站操作员（有菜单与全部按钮，但没有删除过任何记录）
    const operatorRole = await createRole('回收站操作员', [recycleMenuId], [restoreConfigId, purgeConfigId]);
    const operator = await createUserAndLogin('operator', [operatorRole]);

    const draft = await createRecordAs(bob.token, { title: '草稿记录' }, true);
    await deleteRecordAs(bob.token, draft.id);
    const normal = await createRecordAs(bob.token, { title: '正式记录', applicant: '鲍勃' });
    await deleteRecordAs(bob.token, normal.id);
    const adminRecord = await createRecordAs(adminToken, { title: '管理员记录' });
    await deleteRecordAs(adminToken, adminRecord.id);

    // 非删除人（包括同样拥有回收站权限的人）看不到也操作不了他人删除的记录
    expect((await getRecycleRecords(operator.token)).total).toBe(0);
    const otherRestore = await withAuth(
      app.httpRequest().post(`/api/recycle/records/${formId}/${normal.id}/restore`),
      operator.token,
    );
    expect(otherRestore.status).toBe(404);
    const otherPurge = await withAuth(
      app.httpRequest().delete(`/api/recycle/records/${formId}/${normal.id}`),
      operator.token,
    );
    expect(otherPurge.status).toBe(404);
    expect(Number((await recordRow(normal.id)).is_deleted)).toBe(1);

    // bob 恢复草稿：取消软删并清空删除标记；详情读回仍为草稿（flowStatus=none）且字段值保留
    const restoreRes = await withAuth(
      app.httpRequest().post(`/api/recycle/records/${formId}/${draft.id}/restore`),
      bob.token,
    );
    expect(restoreRes.status).toBe(200);
    expect(restoreRes.body).toEqual({ code: 0, message: 'ok', data: null });
    const draftDetail = await withAuth(app.httpRequest().get(`/api/forms/${formId}/records/${draft.id}`), bob.token);
    expect(draftDetail.status).toBe(200);
    expect(draftDetail.body.data).toMatchObject({ id: draft.id, title: '草稿记录', flowStatus: 'none' });
    const draftRow = await recordRow(draft.id);
    expect(Number(draftRow.is_deleted)).toBe(0);
    expect(draftRow.deleted_by).toBeNull();
    expect(draftRow.deleted_at).toBeNull();
    expect(Number(draftRow.updated_by)).toBe(bob.userId);

    // bob 彻底删除正式记录：业务表行物理删除，列表/详情与回收站均不可见
    const purgeRes = await withAuth(app.httpRequest().delete(`/api/recycle/records/${formId}/${normal.id}`), bob.token);
    expect(purgeRes.status).toBe(200);
    expect(purgeRes.body).toEqual({ code: 0, message: 'ok', data: null });
    expect(await queryRows(`SELECT id FROM \`${tableName}\` WHERE id = ?`, [normal.id])).toHaveLength(0);
    const detailGone = await withAuth(app.httpRequest().get(`/api/forms/${formId}/records/${normal.id}`), bob.token);
    expect(detailGone.status).toBe(404);
    const bobAfter = await getRecycleRecords(bob.token);
    expect(bobAfter.list.some((item) => item.recordId === normal.id || item.recordId === draft.id)).toBe(false);

    // 重复恢复/彻底删除已不在回收站的记录：404
    const again = await withAuth(
      app.httpRequest().post(`/api/recycle/records/${formId}/${normal.id}/restore`),
      bob.token,
    );
    expect(again.status).toBe(404);

    // 未软删的普通记录不能经回收站恢复或彻底删除（不在回收站内）
    const active = await createRecordAs(bob.token, { title: '在库记录' });
    const restoreActive = await withAuth(
      app.httpRequest().post(`/api/recycle/records/${formId}/${active.id}/restore`),
      bob.token,
    );
    expect(restoreActive.status).toBe(404);
    const purgeActive = await withAuth(
      app.httpRequest().delete(`/api/recycle/records/${formId}/${active.id}`),
      bob.token,
    );
    expect(purgeActive.status).toBe(404);
    expect(await queryRows(`SELECT id FROM \`${tableName}\` WHERE id = ?`, [active.id])).toHaveLength(1);
  });

  test('全部恢复与全部彻底删除（数据）：只作用于当前账号删除的记录', async () => {
    const bob = await createFormRecycleUser('bob');
    const bobA = await createRecordAs(bob.token, { title: '鲍勃甲' });
    await deleteRecordAs(bob.token, bobA.id);
    const bobB = await createRecordAs(bob.token, { title: '鲍勃乙' });
    await deleteRecordAs(bob.token, bobB.id);
    const adminA = await createRecordAs(adminToken, { title: '管理员甲' });
    await deleteRecordAs(adminToken, adminA.id);
    const adminB = await createRecordAs(adminToken, { title: '管理员乙' });
    await deleteRecordAs(adminToken, adminB.id);

    // bob 全部恢复：仅自己的 2 条，恢复后可读/可改；admin 的 2 条仍软删
    const restored = await withAuth(app.httpRequest().post('/api/recycle/records/restore-all'), bob.token);
    expect(restored.status).toBe(200);
    expect(restored.body.data).toEqual({ restored: 2 });
    expect((await getRecycleRecords(bob.token)).total).toBe(0);
    for (const recordId of [bobA.id, bobB.id]) {
      const row = await recordRow(recordId);
      expect(Number(row.is_deleted)).toBe(0);
      expect(row.deleted_by).toBeNull();
      expect(row.deleted_at).toBeNull();
    }
    const listRes = await withAuth(app.httpRequest().get(`/api/forms/${formId}/records?pageSize=100`), bob.token);
    expect(listRes.status).toBe(200);
    expect((listRes.body.data as { list: Array<{ id: number }> }).list.map((item) => item.id).sort()).toEqual(
      [bobA.id, bobB.id].sort(),
    );
    const editRestored = await withAuth(app.httpRequest().put(`/api/forms/${formId}/records/${bobA.id}`), bob.token)
      .set('X-Menu-Id', String(formMenuId))
      .send({ title: '鲍勃甲（已改）' });
    expect(editRestored.status).toBe(200);
    expect(editRestored.body.data).toMatchObject({ title: '鲍勃甲（已改）' });

    const adminList = await getRecycleRecords(adminToken);
    expect(adminList.total).toBe(2);
    expect(adminList.list.map((item) => item.recordTitle).sort()).toEqual(['管理员乙', '管理员甲'].sort());
    expect(Number((await recordRow(adminA.id)).is_deleted)).toBe(1);
    expect(Number((await recordRow(adminA.id)).deleted_by)).toBe(adminId);

    // 没有可恢复记录时再次全部恢复 → restored: 0
    const secondRestore = await withAuth(app.httpRequest().post('/api/recycle/records/restore-all'), bob.token);
    expect(secondRestore.body.data).toEqual({ restored: 0 });

    // admin 全部彻底删除：只删除 admin 的 2 条，bob 恢复的记录保留
    const purged = await withAuth(app.httpRequest().post('/api/recycle/records/purge-all'), adminToken);
    expect(purged.status).toBe(200);
    expect(purged.body.data).toEqual({ purged: 2 });
    expect(await queryRows(`SELECT id FROM \`${tableName}\` WHERE id IN (?, ?)`, [adminA.id, adminB.id])).toHaveLength(
      0,
    );
    expect(await queryRows(`SELECT id FROM \`${tableName}\` WHERE id IN (?, ?)`, [bobA.id, bobB.id])).toHaveLength(2);
    expect((await getRecycleRecords(adminToken)).total).toBe(0);
    const thirdPurge = await withAuth(app.httpRequest().post('/api/recycle/records/purge-all'), adminToken);
    expect(thirdPurge.body.data).toEqual({ purged: 0 });
  });

  test('文件页签：全部已删除文件为内置应用数据（所有可见者可见、显示删除人）；单条恢复回到原文件夹；默认每页 10 条', async () => {
    const alice = await createFileRecycleUser('alice');
    const folder = await createFolder(alice.token, '资料夹');
    const doomed = await uploadFile(
      alice.token,
      { source: 'file', folderId: String(folder.id) },
      '待删.txt',
      'delete-me',
    );
    const kept = await uploadFile(alice.token, { source: 'file', folderId: String(folder.id) }, '保留.txt');

    await deleteFileAs(alice.token, doomed.id);
    // 软删后直链 404
    expect((await app.httpRequest().get(doomed.url)).status).toBe(404);

    const list = await getRecycleFiles(alice.token);
    expect(list).toMatchObject({ total: 1, page: 1, pageSize: 10 });
    expect(list.list[0]).toMatchObject({
      id: doomed.id,
      name: '待删.txt',
      size: Buffer.byteLength('delete-me'),
      mime: 'text/plain',
      folderId: folder.id,
      folderName: '资料夹',
      folderPath: ['资料夹'],
      deletedBy: alice.userId,
      deletedByName: '文件用户',
    });
    expect(list.list[0].deletedAt).toMatch(DATETIME_FORMAT);
    expect(list.list.some((item) => item.id === kept.id)).toBe(false);

    // admin 删除自己的文件：所有拥有回收站菜单权限的用户都能看到（不按删除人隔离）
    const adminFolder = await createFolder(adminToken, '管理员夹');
    const adminFile = await uploadFile(adminToken, { source: 'file', folderId: String(adminFolder.id) }, 'adm.txt');
    await deleteFileAs(adminToken, adminFile.id);
    const aliceSeeAll = await getRecycleFiles(alice.token);
    expect(aliceSeeAll.total).toBe(2);
    expect(aliceSeeAll.list.map((item) => item.id).sort()).toEqual([doomed.id, adminFile.id].sort());
    expect(aliceSeeAll.list.find((item) => item.id === adminFile.id)).toMatchObject({
      deletedByName: '超级管理员',
    });
    const adminSeeAll = await getRecycleFiles(adminToken);
    expect(adminSeeAll.total).toBe(2);

    // 单条恢复：admin 可恢复 alice 删除的文件（回到原文件夹、直链恢复可用、删除标记清空）
    const restoreRes = await withAuth(app.httpRequest().post(`/api/recycle/files/${doomed.id}/restore`), adminToken);
    expect(restoreRes.status).toBe(200);
    expect(restoreRes.body).toEqual({ code: 0, message: 'ok', data: null });
    expect((await app.httpRequest().get(doomed.url)).status).toBe(200);
    expect((await getRecycleFiles(alice.token)).list.map((item) => item.id)).toEqual([adminFile.id]);
    const folderFiles = await withAuth(app.httpRequest().get(`/api/files?folderId=${folder.id}`), alice.token);
    expect(folderFiles.status).toBe(200);
    expect((folderFiles.body.data as FileListBody).list.map((item) => item.id).sort()).toEqual(
      [doomed.id, kept.id].sort(),
    );
    const restoredRow = await queryRows<Record<string, unknown>>(
      'SELECT is_deleted, deleted_by, deleted_at, folder_id FROM sys_file WHERE id = ?',
      [doomed.id],
    );
    expect(Number(restoredRow[0].is_deleted)).toBe(0);
    expect(restoredRow[0].deleted_by).toBeNull();
    expect(restoredRow[0].deleted_at).toBeNull();
    expect(Number(restoredRow[0].folder_id)).toBe(folder.id);

    // 重复恢复/恢复未删除文件：404
    expect(
      (await withAuth(app.httpRequest().post(`/api/recycle/files/${doomed.id}/restore`), alice.token)).status,
    ).toBe(404);
    expect((await withAuth(app.httpRequest().post(`/api/recycle/files/${kept.id}/restore`), alice.token)).status).toBe(
      404,
    );

    // 分页默认 10：先彻底删除 admin 的文件（内置权限可操作他人删除的文件），再删除 11 个文件
    expect((await withAuth(app.httpRequest().delete(`/api/recycle/files/${adminFile.id}`), alice.token)).status).toBe(
      200,
    );
    for (let index = 1; index <= 11; index += 1) {
      const file = await uploadFile(alice.token, { source: 'file', folderId: String(folder.id) }, `批量-${index}.txt`);
      await deleteFileAs(alice.token, file.id);
    }
    const page1 = await getRecycleFiles(alice.token);
    expect(page1).toMatchObject({ total: 11, page: 1, pageSize: 10 });
    expect(page1.list).toHaveLength(10);
    expect(page1.list[0].name).toBe('批量-11.txt');
    const page2 = await getRecycleFiles(alice.token, '?page=2');
    expect(page2).toMatchObject({ total: 11, page: 2, pageSize: 10 });
    expect(page2.list.map((item) => item.name)).toEqual(['批量-1.txt']);
  });

  test('彻底删除文件：可彻底删除任意删除人的文件（含磁盘文件）；全部彻底删除清空全部已删文件', async () => {
    const alice = await createFileRecycleUser('alice');
    const storageDir = storageDirOf(app);
    const folder = await createFolder(alice.token, '删除夹');
    const f1 = await uploadFile(alice.token, { source: 'file', folderId: String(folder.id) }, 'f1.txt', 'one');
    const f2 = await uploadFile(alice.token, { source: 'file', folderId: String(folder.id) }, 'f2.txt', 'two');
    const keep = await uploadFile(alice.token, { source: 'file', folderId: String(folder.id) }, 'keep.txt', 'keep');
    await deleteFileAs(alice.token, f1.id);
    await deleteFileAs(alice.token, f2.id);
    const f1Path = path.join(storageDir, f1.key);
    await expect(fsp.access(f1Path)).resolves.toBeUndefined();

    // admin 删除自己的文件：alice（拥有内置应用彻底删除权限）可以彻底删除它
    const adminFolder = await createFolder(adminToken, '管理员删除夹');
    const adminFile = await uploadFile(
      adminToken,
      { source: 'file', folderId: String(adminFolder.id) },
      'admin.txt',
      'adm',
    );
    await deleteFileAs(adminToken, adminFile.id);
    const purgeAdminFile = await withAuth(app.httpRequest().delete(`/api/recycle/files/${adminFile.id}`), alice.token);
    expect(purgeAdminFile.status).toBe(200);
    expect(await queryRows('SELECT id FROM sys_file WHERE id = ?', [adminFile.id])).toHaveLength(0);
    await expect(fsp.access(path.join(storageDir, adminFile.key))).rejects.toMatchObject({ code: 'ENOENT' });

    // 彻底删除 f1：元数据行与磁盘文件均被删除，直链 404；同文件夹其它文件不受影响
    const purgeRes = await withAuth(app.httpRequest().delete(`/api/recycle/files/${f1.id}`), alice.token);
    expect(purgeRes.status).toBe(200);
    expect(purgeRes.body).toEqual({ code: 0, message: 'ok', data: null });
    expect(await queryRows('SELECT id FROM sys_file WHERE id = ?', [f1.id])).toHaveLength(0);
    await expect(fsp.access(f1Path)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await app.httpRequest().get(f1.url)).status).toBe(404);
    await expect(fsp.access(path.join(storageDir, keep.key))).resolves.toBeUndefined();
    expect(await queryRows('SELECT id FROM sys_file WHERE id = ?', [keep.id])).toHaveLength(1);

    // 重复彻底删除已不存在的文件：404
    expect((await withAuth(app.httpRequest().delete(`/api/recycle/files/${f1.id}`), alice.token)).status).toBe(404);

    // 全部彻底删除：清空全部已删文件（不限删除人）
    const adminFolder2 = await createFolder(adminToken, '管理员删除夹2');
    const adminFile2 = await uploadFile(
      adminToken,
      { source: 'file', folderId: String(adminFolder2.id) },
      'admin2.txt',
      'adm2',
    );
    await deleteFileAs(adminToken, adminFile2.id);
    const purgeAll = await withAuth(app.httpRequest().post('/api/recycle/files/purge-all'), alice.token);
    expect(purgeAll.status).toBe(200);
    expect(purgeAll.body.data).toEqual({ purged: 2 });
    expect(await queryRows('SELECT id FROM sys_file WHERE id = ?', [f2.id])).toHaveLength(0);
    await expect(fsp.access(path.join(storageDir, f2.key))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await queryRows('SELECT id FROM sys_file WHERE id = ?', [adminFile2.id])).toHaveLength(0);
    await expect(fsp.access(path.join(storageDir, adminFile2.key))).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await getRecycleFiles(alice.token)).total).toBe(0);
  });

  test('删除文件夹场景：文件逐个记为删除人；恢复时原文件夹不存在回到根目录，原文件夹存在回到原文件夹', async () => {
    const alice = await createFileRecycleUser('alice');
    const parent = await createFolder(alice.token, '项目夹');
    const child = await createFolder(alice.token, '子夹', parent.id);
    const inParent = await uploadFile(
      alice.token,
      { source: 'file', folderId: String(parent.id) },
      '父夹文件.txt',
      'p',
    );
    const inChild = await uploadFile(alice.token, { source: 'file', folderId: String(child.id) }, '子夹文件.txt', 'c');

    const deleteFolderRes = await withAuth(app.httpRequest().delete(`/api/files/folders/${parent.id}`), alice.token);
    expect(deleteFolderRes.status).toBe(200);

    // 回收站文件页签：两个文件均可见，原文件夹已删除 → folderId 为空、路径为空
    const list = await getRecycleFiles(alice.token);
    expect(list.total).toBe(2);
    expect(list.list.map((item) => item.name).sort()).toEqual(['父夹文件.txt', '子夹文件.txt'].sort());
    for (const item of list.list) {
      expect(item.folderId).toBeNull();
      expect(item.folderName).toBe('');
      expect(item.folderPath).toEqual([]);
      expect(item.deletedAt).toMatch(DATETIME_FORMAT);
    }
    const rows = await queryRows<Record<string, unknown>>(
      'SELECT id, is_deleted, deleted_by FROM sys_file WHERE id IN (?, ?)',
      [inParent.id, inChild.id],
    );
    for (const row of rows) {
      expect(Number(row.is_deleted)).toBe(1);
      expect(Number(row.deleted_by)).toBe(alice.userId);
    }

    // 单条恢复 inParent：原文件夹已删除 → 回到根目录（folder_id 置空），直链恢复可用，出现在根目录文件列表
    const restoreRes = await withAuth(app.httpRequest().post(`/api/recycle/files/${inParent.id}/restore`), alice.token);
    expect(restoreRes.status).toBe(200);
    const restoredRows = await queryRows<Record<string, unknown>>(
      'SELECT folder_id, is_deleted, deleted_by, deleted_at FROM sys_file WHERE id = ?',
      [inParent.id],
    );
    expect(Number(restoredRows[0].is_deleted)).toBe(0);
    expect(restoredRows[0].deleted_by).toBeNull();
    expect(restoredRows[0].deleted_at).toBeNull();
    expect(restoredRows[0].folder_id).toBeNull();
    expect((await app.httpRequest().get(inParent.url)).status).toBe(200);
    const rootList = await withAuth(app.httpRequest().get('/api/files?folderId=root'), alice.token);
    expect(rootList.status).toBe(200);
    const rootData = rootList.body.data as FileListBody;
    expect(rootData.list.map((item) => item.id)).toEqual([inParent.id]);
    expect(rootData.list[0]).toMatchObject({ folderId: null, folderName: '', folderPath: [] });

    // 全部恢复 inChild：同样回到根目录
    const restoreAll = await withAuth(app.httpRequest().post('/api/recycle/files/restore-all'), alice.token);
    expect(restoreAll.status).toBe(200);
    expect(restoreAll.body.data).toEqual({ restored: 1 });
    const childRows = await queryRows<Record<string, unknown>>(
      'SELECT folder_id, is_deleted FROM sys_file WHERE id = ?',
      [inChild.id],
    );
    expect(Number(childRows[0].is_deleted)).toBe(0);
    expect(childRows[0].folder_id).toBeNull();
    const rootAfter = await withAuth(app.httpRequest().get('/api/files?folderId=root'), alice.token);
    expect((rootAfter.body.data as FileListBody).list.map((item) => item.id).sort()).toEqual(
      [inParent.id, inChild.id].sort(),
    );

    // 原文件夹仍存在：回收站展示原文件夹路径，恢复回到原文件夹
    const keepFolder = await createFolder(alice.token, '保留夹');
    const backFile = await uploadFile(alice.token, { source: 'file', folderId: String(keepFolder.id) }, '回到原夹.txt');
    await deleteFileAs(alice.token, backFile.id);
    const recycleInfo = await getRecycleFiles(alice.token);
    expect(recycleInfo.total).toBe(1);
    expect(recycleInfo.list[0]).toMatchObject({
      id: backFile.id,
      folderId: keepFolder.id,
      folderName: '保留夹',
      folderPath: ['保留夹'],
    });
    const restoreBack = await withAuth(
      app.httpRequest().post(`/api/recycle/files/${backFile.id}/restore`),
      alice.token,
    );
    expect(restoreBack.status).toBe(200);
    const backRows = await queryRows<Record<string, unknown>>('SELECT folder_id FROM sys_file WHERE id = ?', [
      backFile.id,
    ]);
    expect(Number(backRows[0].folder_id)).toBe(keepFolder.id);
  });

  test('数据页签应用名：表单菜单与引用该表单的视图菜单按菜单 id 升序全部返回，无菜单引用为空数组', async () => {
    // beforeEach 夹具：表单「报销单」+ 表单菜单「报销单入口」（formMenuId）
    const secondMenuRes = await withAuth(app.httpRequest().post('/api/menus')).send({
      name: '报销单入口二',
      icon: '📝',
      sort: 201,
      contentType: 'form',
      target: formId,
    });
    expect(secondMenuRes.status, JSON.stringify(secondMenuRes.body)).toBe(200);
    const secondMenuId = (secondMenuRes.body.data as MenuItemBody).id;
    expect(secondMenuId).toBeGreaterThan(formMenuId);

    // 没有任何菜单引用的第二个表单
    const orphanFormRes = await withAuth(app.httpRequest().post('/api/forms')).send({
      name: '无菜单表单',
      tableName: 'recycle_no_menu',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    });
    expect(orphanFormRes.status, JSON.stringify(orphanFormRes.body)).toBe(200);
    const orphanForm = orphanFormRes.body.data as FormItemBody;

    // 单表单数据源视图 + 指向该视图的视图菜单（target 为视图 id）：与表单菜单一并计入应用名
    const viewRes = await withAuth(app.httpRequest().post('/api/views')).send({ name: '报销单视图', formId });
    expect(viewRes.status, JSON.stringify(viewRes.body)).toBe(200);
    const viewId = (viewRes.body.data as { id: number }).id;
    const viewMenuRes = await withAuth(app.httpRequest().post('/api/menus')).send({
      name: '报销单视图入口',
      icon: '📋',
      sort: 202,
      contentType: 'view',
      target: viewId,
    });
    expect(viewMenuRes.status, JSON.stringify(viewMenuRes.body)).toBe(200);

    const record = await createRecordAs(adminToken, { title: '应用名记录', applicant: '管理员' });
    await deleteRecordAs(adminToken, record.id);
    // admin 无需 X-Menu-Id 即可为无菜单表单写记录（超管绕过按钮权限校验）
    const orphanCreate = await withAuth(app.httpRequest().post(`/api/forms/${orphanForm.id}/records`)).send({
      title: '无菜单记录',
    });
    expect(orphanCreate.status, JSON.stringify(orphanCreate.body)).toBe(200);
    const orphanRecordId = (orphanCreate.body.data as { id: number }).id;
    const orphanDelete = await withAuth(
      app.httpRequest().delete(`/api/forms/${orphanForm.id}/records/${orphanRecordId}`),
    );
    expect(orphanDelete.status, JSON.stringify(orphanDelete.body)).toBe(200);

    const list = await getRecycleRecords(adminToken);
    // 记录 id 在各业务表内独立自增，须按 表单 + 记录 id 定位条目
    const item = list.list.find((entry) => entry.formId === formId && entry.recordId === record.id);
    expect(item, '本人删除的记录应在回收站列表中').toBeDefined();
    expect(item!.appNames).toEqual(['报销单入口', '报销单入口二', '报销单视图入口']);

    const orphanItem = list.list.find((entry) => entry.formId === orphanForm.id && entry.recordId === orphanRecordId);
    expect(orphanItem, '无菜单表单的记录应在回收站列表中').toBeDefined();
    expect(orphanItem!.formName).toBe('无菜单表单');
    expect(orphanItem!.appNames).toEqual([]);
  });

  test('数据页签应用名：仅视图菜单命中时返回视图菜单名；自定义 API 数据源视图菜单不计入', async () => {
    // 仅有视图菜单引用的表单（无表单菜单）：应用名不再为空
    const viewOnlyFormRes = await withAuth(app.httpRequest().post('/api/forms')).send({
      name: '仅视图表单',
      tableName: 'recycle_view_only',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    });
    expect(viewOnlyFormRes.status, JSON.stringify(viewOnlyFormRes.body)).toBe(200);
    const viewOnlyForm = viewOnlyFormRes.body.data as FormItemBody;

    const singleViewRes = await withAuth(app.httpRequest().post('/api/views')).send({
      name: '仅视图表单视图',
      formId: viewOnlyForm.id,
    });
    expect(singleViewRes.status, JSON.stringify(singleViewRes.body)).toBe(200);
    const singleViewId = (singleViewRes.body.data as { id: number }).id;
    const singleViewMenuRes = await withAuth(app.httpRequest().post('/api/menus')).send({
      name: '仅视图入口',
      icon: '📋',
      sort: 203,
      contentType: 'view',
      target: singleViewId,
    });
    expect(singleViewMenuRes.status, JSON.stringify(singleViewMenuRes.body)).toBe(200);

    // 自定义 API 数据源视图：无法判定引用表单，其菜单名不计入任何表单
    const apiViewRes = await withAuth(app.httpRequest().post('/api/views')).send({
      name: '外部接口视图',
      sourceType: 'api',
      apiConfig: { url: 'https://example.com/items', listPath: 'items' },
    });
    expect(apiViewRes.status, JSON.stringify(apiViewRes.body)).toBe(200);
    const apiViewId = (apiViewRes.body.data as { id: number }).id;
    const apiViewMenuRes = await withAuth(app.httpRequest().post('/api/menus')).send({
      name: '外部接口入口',
      icon: '🌐',
      sort: 204,
      contentType: 'view',
      target: apiViewId,
    });
    expect(apiViewMenuRes.status, JSON.stringify(apiViewMenuRes.body)).toBe(200);

    const viewOnlyCreate = await withAuth(app.httpRequest().post(`/api/forms/${viewOnlyForm.id}/records`)).send({
      title: '仅视图记录',
    });
    expect(viewOnlyCreate.status, JSON.stringify(viewOnlyCreate.body)).toBe(200);
    const viewOnlyRecordId = (viewOnlyCreate.body.data as { id: number }).id;
    const viewOnlyDelete = await withAuth(
      app.httpRequest().delete(`/api/forms/${viewOnlyForm.id}/records/${viewOnlyRecordId}`),
    );
    expect(viewOnlyDelete.status, JSON.stringify(viewOnlyDelete.body)).toBe(200);

    const list = await getRecycleRecords(adminToken);
    const viewOnlyItem = list.list.find(
      (entry) => entry.formId === viewOnlyForm.id && entry.recordId === viewOnlyRecordId,
    );
    expect(viewOnlyItem, '仅视图菜单引用的表单记录应在回收站列表中').toBeDefined();
    expect(viewOnlyItem!.appNames).toEqual(['仅视图入口']);
    expect(list.list.every((entry) => !entry.appNames.includes('外部接口入口'))).toBe(true);
  });

  test('数据页签应用名：组合多表单数据源视图命中被关联表单（显式关联与旧版关联字段自动关联）', async () => {
    // 显式关联：主表单字段 = 被关联表单（报销单）id
    const mainFormRes = await withAuth(app.httpRequest().post('/api/forms')).send({
      name: '关联主表',
      tableName: 'recycle_join_main',
      fields: [{ name: 'ref_id', label: '关联ID', type: 'number' }],
    });
    expect(mainFormRes.status, JSON.stringify(mainFormRes.body)).toBe(200);
    const mainForm = mainFormRes.body.data as FormItemBody;

    const explicitViewRes = await withAuth(app.httpRequest().post('/api/views')).send({
      name: '显式组合视图',
      sourceType: 'join',
      formId: mainForm.id,
      joins: [{ alias: 'r', formId, leftField: 'ref_id', rightField: 'id' }],
    });
    expect(explicitViewRes.status, JSON.stringify(explicitViewRes.body)).toBe(200);
    const explicitViewId = (explicitViewRes.body.data as { id: number }).id;
    const explicitMenuRes = await withAuth(app.httpRequest().post('/api/menus')).send({
      name: '显式组合入口',
      icon: '🔗',
      sort: 205,
      contentType: 'view',
      target: explicitViewId,
    });
    expect(explicitMenuRes.status, JSON.stringify(explicitMenuRes.body)).toBe(200);

    // 旧版组合视图：joins 为空，经主表单关联表单字段自动 JOIN 报销单
    const legacyMainRes = await withAuth(app.httpRequest().post('/api/forms')).send({
      name: '旧关联主表',
      tableName: 'recycle_join_legacy',
      fields: [{ name: 'rel', label: '关联报销单', type: 'relation', targetFormId: formId }],
    });
    expect(legacyMainRes.status, JSON.stringify(legacyMainRes.body)).toBe(200);
    const legacyMain = legacyMainRes.body.data as FormItemBody;

    const legacyViewRes = await withAuth(app.httpRequest().post('/api/views')).send({
      name: '旧组合视图',
      sourceType: 'join',
      formId: legacyMain.id,
    });
    expect(legacyViewRes.status, JSON.stringify(legacyViewRes.body)).toBe(200);
    const legacyViewId = (legacyViewRes.body.data as { id: number }).id;
    const legacyMenuRes = await withAuth(app.httpRequest().post('/api/menus')).send({
      name: '旧组合入口',
      icon: '🔗',
      sort: 206,
      contentType: 'view',
      target: legacyViewId,
    });
    expect(legacyMenuRes.status, JSON.stringify(legacyMenuRes.body)).toBe(200);

    const record = await createRecordAs(adminToken, { title: '组合命中记录', applicant: '管理员' });
    await deleteRecordAs(adminToken, record.id);

    const list = await getRecycleRecords(adminToken);
    const item = list.list.find((entry) => entry.formId === formId && entry.recordId === record.id);
    expect(item, '本人删除的记录应在回收站列表中').toBeDefined();
    // 表单菜单 + 两个数据源命中该表单的视图菜单，按菜单 id 升序
    expect(item!.appNames).toEqual(['报销单入口', '显式组合入口', '旧组合入口']);
  });

  test('已删除记录读取接口：按删除人隔离（admin 不豁免），未删除/他人删除/不存在一律 404', async () => {
    const bob = await createFormRecycleUser('bob');
    // 其他回收站操作员（有菜单与全部按钮，但没有删除过任何记录）
    const operatorRole = await createRole('回收站读取员', [recycleMenuId], [restoreConfigId, purgeConfigId]);
    const operator = await createUserAndLogin('operator', [operatorRole]);

    const adminRecord = await createRecordAs(adminToken, { title: '管理员已删记录', applicant: '管理员' });
    await deleteRecordAs(adminToken, adminRecord.id);
    const bobRecord = await createRecordAs(bob.token, { title: '鲍勃已删记录', applicant: '鲍勃' });
    await deleteRecordAs(bob.token, bobRecord.id);
    const active = await createRecordAs(adminToken, { title: '在库记录' });

    const read = (token: string, targetFormId: number | string, recordId: number | string) =>
      withAuth(app.httpRequest().get(`/api/recycle/records/${targetFormId}/${recordId}`), token);

    // 删除人本人可读：字段值与系统字段完整
    const own = await read(adminToken, formId, adminRecord.id);
    expect(own.status, JSON.stringify(own.body)).toBe(200);
    expect(own.body.data).toMatchObject({
      id: adminRecord.id,
      title: '管理员已删记录',
      applicant: '管理员',
      flowStatus: 'none',
    });

    // admin 读不到他人删除的记录（admin 不豁免）；其他回收站用户同样读不到他人删除的记录
    const otherForAdmin = await read(adminToken, formId, bobRecord.id);
    expect(otherForAdmin.status).toBe(404);
    const otherForOperator = await read(operator.token, formId, adminRecord.id);
    expect(otherForOperator.status).toBe(404);
    const otherForBob = await read(bob.token, formId, adminRecord.id);
    expect(otherForBob.status).toBe(404);
    const bobOwn = await read(bob.token, formId, bobRecord.id);
    expect(bobOwn.status).toBe(200);
    expect(bobOwn.body.data).toMatchObject({ id: bobRecord.id, title: '鲍勃已删记录' });

    // 未删除记录、不存在的记录、非法 id 与不存在的表单：404
    expect((await read(adminToken, formId, active.id)).status).toBe(404);
    expect((await read(adminToken, formId, 999999)).status).toBe(404);
    expect((await read(adminToken, formId, 'abc')).status).toBe(404);
    expect((await read(adminToken, 999999, adminRecord.id)).status).toBe(404);

    // 权限：未登录 401；无回收站菜单权限 403（读已删记录不需要按钮权限）
    expect((await app.httpRequest().get(`/api/recycle/records/${formId}/${adminRecord.id}`)).status).toBe(401);
    const formOnlyRole = await createRole('仅表单填报读取', [formMenuId]);
    const formOnly = await createUserAndLogin('perm-form-read', [formOnlyRole]);
    expect((await read(formOnly.token, formId, adminRecord.id)).status).toBe(403);

    // 恢复后记录回到原表单、不再属于回收站：读取 404
    const restored = await withAuth(
      app.httpRequest().post(`/api/recycle/records/${formId}/${adminRecord.id}/restore`),
      adminToken,
    );
    expect(restored.status).toBe(200);
    expect((await read(adminToken, formId, adminRecord.id)).status).toBe(404);
  });

  test('回收站「查看」定义读取接口：含已软删表单定义，按删除人隔离（无本人已删记录的表单 404），未登录 401 / 无回收站菜单权限 403', async () => {
    const bob = await createFormRecycleUser('bob');
    const formOnlyRole = await createRole('仅表单填报读取', [formMenuId]);
    const formOnly = await createUserAndLogin('perm-form-def', [formOnlyRole]);

    const adminRecord = await createRecordAs(adminToken, { title: '管理员已删记录', applicant: '管理员' });
    await deleteRecordAs(adminToken, adminRecord.id);
    const bobRecord = await createRecordAs(bob.token, { title: '鲍勃已删记录', applicant: '鲍勃' });
    await deleteRecordAs(bob.token, bobRecord.id);

    // 另一个表单：仅 admin 在其中有已删记录（bob 无），用于校验定义读取按删除人隔离
    const otherFormRes = await withAuth(app.httpRequest().post('/api/forms')).send({
      name: '请假单',
      tableName: 'recycle_definition_other',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    });
    expect(otherFormRes.status).toBe(200);
    const otherForm = otherFormRes.body.data as FormItemBody;
    const otherRecordRes = await withAuth(app.httpRequest().post(`/api/forms/${otherForm.id}/records`)).send({
      title: '另一表单已删记录',
    });
    expect(otherRecordRes.status, JSON.stringify(otherRecordRes.body)).toBe(200);
    const otherRecord = otherRecordRes.body.data as { id: number };
    const otherDelete = await withAuth(
      app.httpRequest().delete(`/api/forms/${otherForm.id}/records/${otherRecord.id}`),
    );
    expect(otherDelete.status, JSON.stringify(otherDelete.body)).toBe(200);

    // 没有任何已删记录的表单：任何账号都读不到定义
    const emptyFormRes = await withAuth(app.httpRequest().post('/api/forms')).send({
      name: '空白单',
      tableName: 'recycle_definition_empty',
      fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
    });
    expect(emptyFormRes.status).toBe(200);
    const emptyForm = emptyFormRes.body.data as FormItemBody;

    const readDefinition = (token: string, targetFormId: number | string) =>
      withAuth(app.httpRequest().get(`/api/recycle/forms/${targetFormId}`), token);

    // 定义未软删时：删除人本人可读（非超管此前走 /api/forms/:id 会被表单定义权限 403）
    const before = await readDefinition(bob.token, formId);
    expect(before.status, JSON.stringify(before.body)).toBe(200);
    expect(before.body.data).toMatchObject({ id: formId, name: '报销单', tableName });
    expect(Array.isArray(before.body.data.fields)).toBe(true);
    expect(Array.isArray(before.body.data.rule)).toBe(true);

    // 软删表单定义（仅元数据软删，业务表保留）：普通定义接口 404，回收站定义接口仍可读
    const softDelete = await withAuth(app.httpRequest().delete(`/api/forms/${formId}`));
    expect(softDelete.status, JSON.stringify(softDelete.body)).toBe(200);
    expect((await withAuth(app.httpRequest().get(`/api/forms/${formId}`))).status).toBe(404);

    const after = await readDefinition(bob.token, formId);
    expect(after.status, JSON.stringify(after.body)).toBe(200);
    expect(after.body.data).toMatchObject({ id: formId, name: '报销单', tableName });
    expect(Array.isArray(after.body.data.fields)).toBe(true);

    // 已软删定义下，本人已删记录详情仍可读（查看链路完整）
    const record = await withAuth(app.httpRequest().get(`/api/recycle/records/${formId}/${adminRecord.id}`));
    expect(record.status).toBe(200);
    expect(record.body.data).toMatchObject({ id: adminRecord.id, title: '管理员已删记录' });
    const bobOwn = await withAuth(app.httpRequest().get(`/api/recycle/records/${formId}/${bobRecord.id}`), bob.token);
    expect(bobOwn.status).toBe(200);

    // 按删除人隔离：bob 在另一表单下没有本人已删记录 → 404（不泄漏他人表单定义），admin 本人可读
    expect((await readDefinition(bob.token, otherForm.id)).status).toBe(404);
    expect((await readDefinition(adminToken, otherForm.id)).status).toBe(200);
    // 无任何已删记录的表单、非法 id、不存在的表单：一律 404
    expect((await readDefinition(adminToken, emptyForm.id)).status).toBe(404);
    expect((await readDefinition(adminToken, 'abc')).status).toBe(404);
    expect((await readDefinition(adminToken, 999999)).status).toBe(404);

    // 权限：未登录 401；无回收站菜单权限 403（读定义不需要按钮权限）
    expect((await app.httpRequest().get(`/api/recycle/forms/${formId}`)).status).toBe(401);
    expect((await readDefinition(formOnly.token, formId)).status).toBe(403);
  });
});
