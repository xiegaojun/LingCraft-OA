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

const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

interface FormItemBody {
  id: number;
  name: string;
  tableName: string;
}

interface MenuItemBody {
  id: number;
  code: string | null;
}

interface RecordBody {
  id: number;
  [field: string]: unknown;
}

interface GrantTree {
  tree: Array<{ code: string | null; children: Array<{ configId: number }> }>;
}

interface FileItemBody {
  id: number;
  name: string;
  folderId: number | null;
}

interface FolderItemBody {
  id: number;
  name: string;
}

/** 文件域 /api/files 请求构造（multipart 或 JSON） */
interface ChainableRequest {
  set(field: string, value: string): ChainableRequest;
  field(name: string, value: string): ChainableRequest;
  attach(field: string, buffer: Buffer, options: { filename: string; contentType?: string }): ChainableRequest;
  send(body: object): ChainableRequest;
  then: PromiseLike<unknown>['then'];
}

describe('回收站删除审计：业务记录/文件软删写入 deleted_by 与 deleted_at（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let adminId: number;
  let fileManageMenuId: number;
  let formId: number;
  let formMenuId: number;
  let tableName: string;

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
    fileManageMenuId = menus.find((menu) => menu.code === 'file-manage')!.id;

    const formRes = await withAuth(app.httpRequest().post('/api/forms')).send({
      name: '报销单',
      tableName: 'audit_record',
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

  /** 内置应用固定按钮配置 id（角色权限树） */
  async function fixedButtonConfigIds(menuCode: string): Promise<number[]> {
    const res = await withAuth(app.httpRequest().get('/api/roles/grant-options'));
    expect(res.status).toBe(200);
    const tree = (res.body.data as GrantTree).tree;
    return (tree.find((node) => node.code === menuCode)?.children ?? []).map((child) => child.configId);
  }

  async function createRoleWithButtons(
    name: string,
    menuIds: number[],
    buttonConfigIds: number[] = [],
  ): Promise<number> {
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

  async function createRecordAsAdmin(payload: Record<string, unknown>): Promise<RecordBody> {
    const res = await withAuth(app.httpRequest().post(`/api/forms/${formId}/records`)).send(payload);
    expect(res.status).toBe(200);
    return res.body.data as RecordBody;
  }

  async function recordAuditColumns(recordId: number): Promise<Record<string, unknown>> {
    const rows = await queryRows<Record<string, unknown>>(
      `SELECT is_deleted, deleted_by, deleted_at, updated_by FROM \`${tableName}\` WHERE id = ?`,
      [recordId],
    );
    expect(rows).toHaveLength(1);
    return rows[0];
  }

  async function uploadFile(
    token: string,
    fields: Record<string, string>,
    filename: string,
    content: Buffer | string = 'hello',
    contentType = 'text/plain',
  ): Promise<FileItemBody> {
    let req = app
      .httpRequest()
      .post('/api/files/upload')
      .set('Authorization', `Bearer ${token}`) as unknown as ChainableRequest;
    for (const [key, value] of Object.entries(fields)) {
      req = req.field(key, value);
    }
    req = req.attach('files', Buffer.isBuffer(content) ? content : Buffer.from(content), { filename, contentType });
    const res = (await req) as { status: number; body: { data: FileItemBody[] } };
    expect(res.status).toBe(200);
    return res.body.data[0];
  }

  async function fileAuditColumns(fileId: number): Promise<Record<string, unknown>> {
    const rows = await queryRows<Record<string, unknown>>(
      'SELECT is_deleted, deleted_by, deleted_at FROM sys_file WHERE id = ?',
      [fileId],
    );
    expect(rows).toHaveLength(1);
    return rows[0];
  }

  async function createFileManager(name = '文件管理员', username = 'fileadmin') {
    const roleId = await createRoleWithButtons(name, [fileManageMenuId], await fixedButtonConfigIds('file-manage'));
    return createUserAndLogin(username, [roleId], '文件管理员');
  }

  test('删除业务记录：写入删除人 deleted_by 与删除时间 deleted_at，未删除记录删除标记为空', async () => {
    const deleted = await createRecordAsAdmin({ title: '待删除', applicant: '张三' });
    const kept = await createRecordAsAdmin({ title: '保留', applicant: '李四' });

    const res = await withAuth(app.httpRequest().delete(`/api/forms/${formId}/records/${deleted.id}`));
    expect(res.status).toBe(200);

    const deletedRow = await recordAuditColumns(deleted.id);
    expect(Number(deletedRow.is_deleted)).toBe(1);
    expect(Number(deletedRow.deleted_by)).toBe(adminId);
    expect(deletedRow.deleted_at).toBeTruthy();
    expect(Number(deletedRow.updated_by)).toBe(adminId);

    const keptRow = await recordAuditColumns(kept.id);
    expect(Number(keptRow.is_deleted)).toBe(0);
    expect(keptRow.deleted_by).toBeNull();
    expect(keptRow.deleted_at).toBeNull();
  });

  test('非管理员删除自己的记录记为当前账号；草稿删除同样记录；审批中记录删除仍被拒绝且不写删除标记', async () => {
    const roleId = await createRoleWithButtons('表单填报员', [formMenuId]);
    const bob = await createUserAndLogin('bob', [roleId], '鲍勃');

    // 普通记录：bob 新增并删除（X-Menu-Id 指定表单菜单入口）
    const created = await withAuth(app.httpRequest().post(`/api/forms/${formId}/records`), bob.token)
      .set('X-Menu-Id', String(formMenuId))
      .send({ title: '鲍勃的记录', applicant: '鲍勃' });
    expect(created.status).toBe(200);
    const recordId = (created.body.data as RecordBody).id;
    const removeRes = await withAuth(
      app.httpRequest().delete(`/api/forms/${formId}/records/${recordId}`),
      bob.token,
    ).set('X-Menu-Id', String(formMenuId));
    expect(removeRes.status).toBe(200);
    const deletedRow = await recordAuditColumns(recordId);
    expect(Number(deletedRow.is_deleted)).toBe(1);
    expect(Number(deletedRow.deleted_by)).toBe(bob.userId);
    expect(deletedRow.deleted_at).toBeTruthy();

    // 草稿记录（flow_status=none）：删除同样写入删除人与时间
    const draft = await withAuth(app.httpRequest().post(`/api/forms/${formId}/records?draft=1`), bob.token)
      .set('X-Menu-Id', String(formMenuId))
      .send({ title: '鲍勃的草稿' });
    expect(draft.status).toBe(200);
    const draftId = (draft.body.data as RecordBody).id;
    const draftRemove = await withAuth(
      app.httpRequest().delete(`/api/forms/${formId}/records/${draftId}`),
      bob.token,
    ).set('X-Menu-Id', String(formMenuId));
    expect(draftRemove.status).toBe(200);
    const draftRow = await recordAuditColumns(draftId);
    expect(Number(draftRow.deleted_by)).toBe(bob.userId);
    expect(draftRow.deleted_at).toBeTruthy();

    // 审批中记录：删除被拒绝（既有规则），删除标记保持为空
    const pending = await createRecordAsAdmin({ title: '审批中记录', applicant: '王五' });
    await executeSql(`UPDATE \`${tableName}\` SET flow_status = 'pending' WHERE id = ?`, [pending.id]);
    const pendingRemove = await withAuth(app.httpRequest().delete(`/api/forms/${formId}/records/${pending.id}`)).set(
      'X-Menu-Id',
      String(formMenuId),
    );
    expect(pendingRemove.status).toBe(400);
    expect(pendingRemove.body.message).toBe('记录正在审批中，不可删除');
    const pendingRow = await recordAuditColumns(pending.id);
    expect(Number(pendingRow.is_deleted)).toBe(0);
    expect(pendingRow.deleted_by).toBeNull();
    expect(pendingRow.deleted_at).toBeNull();
  });

  test('工作台删除草稿：写入删除人/时间并进入删除人回收站，恢复后仍为草稿，彻底删除物理删除', async () => {
    const flowRes = await withAuth(app.httpRequest().post('/api/flows')).send({
      name: '草稿审批',
      formId,
      definition: {
        version: 3,
        nodes: [
          { id: 'start', type: 'start', name: '开始', x: 100, y: 160 },
          {
            id: 'approve_1',
            type: 'approval',
            name: '部门审批',
            x: 320,
            y: 160,
            approver: { type: 'user', userIds: [adminId] },
          },
          { id: 'end', type: 'end', name: '结束', x: 540, y: 160 },
        ],
        edges: [
          { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve_1' },
          { id: 'e2', sourceNodeId: 'approve_1', targetNodeId: 'end', button: { name: '同意' } },
        ],
      },
    });
    expect(flowRes.status, JSON.stringify(flowRes.body)).toBe(200);

    const draftRes = await withAuth(app.httpRequest().post(`/api/forms/${formId}/records?draft=1`)).send({
      title: '工作台草稿',
    });
    expect(draftRes.status).toBe(200);
    const draftId = (draftRes.body.data as RecordBody).id;
    const draftsBefore = await withAuth(app.httpRequest().get('/api/flow-center/drafts'));
    expect(draftsBefore.status).toBe(200);
    expect(
      (draftsBefore.body.data as { list: Array<{ recordId: number }> }).list.map((item) => item.recordId),
    ).toContain(draftId);

    // 工作台删除草稿：与业务记录删除一致写入 deleted_by/deleted_at
    const removed = await withAuth(app.httpRequest().delete(`/api/flow-center/drafts/${formId}/${draftId}`));
    expect(removed.status).toBe(200);
    const row = await recordAuditColumns(draftId);
    expect(Number(row.is_deleted)).toBe(1);
    expect(Number(row.deleted_by)).toBe(adminId);
    expect(row.deleted_at).toBeTruthy();
    expect(Number(row.updated_by)).toBe(adminId);

    // 进入删除人（当前账号）的回收站「数据」页签
    const recycleRes = await withAuth(app.httpRequest().get('/api/recycle/records?pageSize=100'));
    expect(recycleRes.status).toBe(200);
    const recycled = (
      recycleRes.body.data as { list: Array<{ formId: number; recordId: number; recordTitle: string }> }
    ).list;
    expect(recycled.find((item) => item.formId === formId && item.recordId === draftId)?.recordTitle).toBe(
      '工作台草稿',
    );

    // 恢复：取消软删并清空删除标记，仍为草稿（flow_status=none）并回到工作台草稿页签
    const restored = await withAuth(app.httpRequest().post(`/api/recycle/records/${formId}/${draftId}/restore`));
    expect(restored.status).toBe(200);
    const restoredRow = await recordAuditColumns(draftId);
    expect(Number(restoredRow.is_deleted)).toBe(0);
    expect(restoredRow.deleted_by).toBeNull();
    expect(restoredRow.deleted_at).toBeNull();
    const recordRes = await withAuth(app.httpRequest().get(`/api/forms/${formId}/records/${draftId}`));
    expect(recordRes.status).toBe(200);
    expect((recordRes.body.data as { flowStatus: string }).flowStatus).toBe('none');
    const draftsAfter = await withAuth(app.httpRequest().get('/api/flow-center/drafts'));
    expect(
      (draftsAfter.body.data as { list: Array<{ recordId: number }> }).list.map((item) => item.recordId),
    ).toContain(draftId);

    // 再次删除并彻底删除：物理删除业务表行
    expect((await withAuth(app.httpRequest().delete(`/api/flow-center/drafts/${formId}/${draftId}`))).status).toBe(200);
    const purged = await withAuth(app.httpRequest().delete(`/api/recycle/records/${formId}/${draftId}`));
    expect(purged.status).toBe(200);
    expect(await queryRows(`SELECT id FROM \`${tableName}\` WHERE id = ?`, [draftId])).toHaveLength(0);
  });

  test('单文件软删：写入 deleted_by/deleted_at；同文件夹未删除文件保持为空', async () => {
    const manager = await createFileManager();
    const folderRes = await withAuth(app.httpRequest().post('/api/files/folders'), manager.token).send({
      name: '合同夹',
    });
    expect(folderRes.status).toBe(200);
    const folderId = (folderRes.body.data as FolderItemBody).id;

    const doomed = await uploadFile(manager.token, { source: 'file', folderId: String(folderId) }, '待删.txt');
    const kept = await uploadFile(manager.token, { source: 'file', folderId: String(folderId) }, '保留.txt');

    const before = await fileAuditColumns(doomed.id);
    expect(Number(before.is_deleted)).toBe(0);
    expect(before.deleted_by).toBeNull();
    expect(before.deleted_at).toBeNull();

    const removeRes = await withAuth(app.httpRequest().delete(`/api/files/${doomed.id}`), manager.token);
    expect(removeRes.status).toBe(200);
    const row = await fileAuditColumns(doomed.id);
    expect(Number(row.is_deleted)).toBe(1);
    expect(Number(row.deleted_by)).toBe(manager.userId);
    expect(row.deleted_at).toBeTruthy();

    const keptRow = await fileAuditColumns(kept.id);
    expect(Number(keptRow.is_deleted)).toBe(0);
    expect(keptRow.deleted_by).toBeNull();
    expect(keptRow.deleted_at).toBeNull();
  });

  test('删除文件夹：递归子文件夹内文件（含他人上传）逐个记为当前账号删除', async () => {
    const manager = await createFileManager();
    const parentRes = await withAuth(app.httpRequest().post('/api/files/folders'), manager.token).send({
      name: '项目夹',
    });
    expect(parentRes.status).toBe(200);
    const parentId = (parentRes.body.data as FolderItemBody).id;
    const childRes = await withAuth(app.httpRequest().post('/api/files/folders'), manager.token).send({
      name: '子夹',
      parentId,
    });
    expect(childRes.status).toBe(200);
    const childId = (childRes.body.data as FolderItemBody).id;

    const inParent = await uploadFile(manager.token, { source: 'file', folderId: String(parentId) }, 'a.txt');
    const inChild = await uploadFile(manager.token, { source: 'file', folderId: String(childId) }, 'b.txt');
    // 他人（admin）上传到该文件夹的文件，也记为执行删除的当前账号删除
    const byAdmin = await uploadFile(adminToken, { source: 'file', folderId: String(parentId) }, 'c.txt');

    const removeRes = await withAuth(app.httpRequest().delete(`/api/files/folders/${parentId}`), manager.token);
    expect(removeRes.status).toBe(200);

    for (const file of [inParent, inChild, byAdmin]) {
      const row = await fileAuditColumns(file.id);
      expect(Number(row.is_deleted), file.name).toBe(1);
      expect(Number(row.deleted_by), file.name).toBe(manager.userId);
      expect(row.deleted_at, file.name).toBeTruthy();
    }
    const folders = await queryRows<Record<string, unknown>>(
      'SELECT id, is_deleted, deleted_by, deleted_at FROM sys_file_folder WHERE id IN (?, ?)',
      [parentId, childId],
    );
    expect(folders).toHaveLength(2);
    for (const folder of folders) {
      expect(Number(folder.is_deleted)).toBe(1);
      expect(Number(folder.deleted_by)).toBe(manager.userId);
      expect(folder.deleted_at).toBeTruthy();
    }
  });

  test('更换/移除头像：旧头像软删记为当前账号删除，新头像删除标记为空', async () => {
    const roleId = await createRoleWithButtons('普通员工', []);
    const alice = await createUserAndLogin('alice', [roleId], '爱丽丝');

    const uploadAvatar = (content: Buffer) =>
      app
        .httpRequest()
        .post('/api/profile/avatar')
        .set('Authorization', `Bearer ${alice.token}`)
        .attach('file', content, { filename: 'avatar.png', contentType: 'image/png' });

    const first = await uploadAvatar(PNG_BYTES);
    expect(first.status).toBe(200);
    const firstAvatarId = await currentAvatarFileId(alice.userId);
    expect(firstAvatarId).toBeGreaterThan(0);
    expect((await fileAuditColumns(firstAvatarId)).deleted_by).toBeNull();

    // 更换头像：旧头像软删并记为当前账号删除
    const second = await uploadAvatar(PNG_BYTES);
    expect(second.status).toBe(200);
    const secondAvatarId = await currentAvatarFileId(alice.userId);
    expect(secondAvatarId).not.toBe(firstAvatarId);
    const oldRow = await fileAuditColumns(firstAvatarId);
    expect(Number(oldRow.is_deleted)).toBe(1);
    expect(Number(oldRow.deleted_by)).toBe(alice.userId);
    expect(oldRow.deleted_at).toBeTruthy();
    expect((await fileAuditColumns(secondAvatarId)).deleted_by).toBeNull();

    // 移除头像：当前头像软删并记为当前账号删除
    const removed = await withAuth(app.httpRequest().delete('/api/profile/avatar'), alice.token);
    expect(removed.status).toBe(200);
    const removedRow = await fileAuditColumns(secondAvatarId);
    expect(Number(removedRow.is_deleted)).toBe(1);
    expect(Number(removedRow.deleted_by)).toBe(alice.userId);
    expect(removedRow.deleted_at).toBeTruthy();
  });

  async function currentAvatarFileId(userId: number): Promise<number> {
    const rows = await queryRows<{ avatar_file_id: number | null }>(
      'SELECT avatar_file_id FROM sys_user WHERE id = ?',
      [userId],
    );
    return Number(rows[0].avatar_file_id);
  }
});
