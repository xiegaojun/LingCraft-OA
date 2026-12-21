import { describe, expect, test } from 'vitest';
import { loginAsAdmin } from '../helpers/auth.ts';
import { bootTestApp, closeTestApp, executeSql, queryRows, resetTestDatabase } from '../helpers/database.ts';

interface FormItemBody {
  id: number;
  tableName: string;
}

interface FileItemBody {
  id: number;
}

const LEGACY_DELETED_AT = '2026-01-02 03:04:05';

type MockApp = Awaited<ReturnType<typeof bootTestApp>>;

/**
 * 独立测试文件（独立进程）：模拟旧库（业务表与 sys_file 无 deleted_by/deleted_at、sys_file.folder_id 非空），
 * 第二次启动验证启动迁移幂等补齐列并以 updated_by/updated_at 回填历史软删数据；第三次启动验证幂等。
 */
describe('启动引导：回收站删除审计列迁移与历史软删数据回填（Seam A）', () => {
  test('旧库业务表与 sys_file 补齐 deleted_by/deleted_at，历史软删以 updated_by/updated_at 回填，folder_id 放开可空', async () => {
    await resetTestDatabase();

    let adminId = 0;
    let formId = 0;
    let deletedRecordId = 0;
    let activeRecordId = 0;
    let deletedFileId = 0;
    let activeFileId = 0;
    let tableName = '';

    // 第一次启动：按当前版本建表，准备表单/记录/文件夹具后把库还原成旧库状态
    const firstApp: MockApp = await bootTestApp();
    try {
      const login = await loginAsAdmin(firstApp);
      const token = login.token;
      adminId = login.body.data.user.id;
      const auth = { Authorization: `Bearer ${token}` };

      const formRes = await firstApp
        .httpRequest()
        .post('/api/forms')
        .set(auth)
        .send({
          name: '旧库表单',
          tableName: 'legacy_audit_form',
          fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
        });
      expect(formRes.status).toBe(200);
      const form = formRes.body.data as FormItemBody;
      formId = form.id;
      tableName = form.tableName;
      expect(tableName).toBe('legacy_audit_form');

      const createRecord = async (title: string): Promise<number> => {
        const res = await firstApp
          .httpRequest()
          .post(`/api/forms/${formId}/records`)
          .set(auth)
          .send({ title });
        expect(res.status).toBe(200);
        return res.body.data.id as number;
      };
      deletedRecordId = await createRecord('历史软删记录');
      activeRecordId = await createRecord('未删除记录');
      const deleteRecordRes = await firstApp
        .httpRequest()
        .delete(`/api/forms/${formId}/records/${deletedRecordId}`)
        .set(auth);
      expect(deleteRecordRes.status).toBe(200);

      // 文件：用户文件夹 + 两个文件，软删其中一个
      const folderRes = await firstApp.httpRequest().post('/api/files/folders').set(auth).send({ name: '旧库夹' });
      expect(folderRes.status).toBe(200);
      const folderId = folderRes.body.data.id as number;
      const upload = async (filename: string): Promise<number> => {
        const res = await firstApp
          .httpRequest()
          .post('/api/files/upload')
          .set(auth)
          .field('source', 'file')
          .field('folderId', String(folderId))
          .attach('files', Buffer.from('legacy-file'), { filename, contentType: 'text/plain' });
        expect(res.status).toBe(200);
        return (res.body.data as FileItemBody[])[0].id;
      };
      deletedFileId = await upload('deleted.txt');
      activeFileId = await upload('active.txt');
      const deleteFileRes = await firstApp.httpRequest().delete(`/api/files/${deletedFileId}`).set(auth);
      expect(deleteFileRes.status).toBe(200);
    } finally {
      await closeTestApp(firstApp);
    }

    // 模拟旧库：移除业务表与 sys_file 的删除审计列（sys_file.folder_id 还原为非空），
    // 历史软删记录的删除人以 updated_by / updated_at 记录
    await executeSql('ALTER TABLE `legacy_audit_form` DROP COLUMN `deleted_by`, DROP COLUMN `deleted_at`');
    await executeSql(
      'UPDATE `legacy_audit_form` SET `updated_by` = ?, `updated_at` = ? WHERE `id` = ?',
      [adminId, LEGACY_DELETED_AT, deletedRecordId],
    );
    await executeSql(
      'ALTER TABLE `sys_file` DROP COLUMN `deleted_by`, DROP COLUMN `deleted_at`, MODIFY COLUMN `folder_id` BIGINT NOT NULL',
    );
    await executeSql('UPDATE `sys_file` SET `updated_at` = ? WHERE `id` = ?', [LEGACY_DELETED_AT, deletedFileId]);

    const columnsOf = async (table: string) =>
      queryRows<{ column_name: string; is_nullable: string }>(
        `SELECT COLUMN_NAME AS column_name, IS_NULLABLE AS is_nullable
         FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
        [table],
      );

    // 第二次启动：启动迁移补齐列并回填历史软删数据
    const secondApp: MockApp = await bootTestApp();
    try {
      const formColumns = await columnsOf('legacy_audit_form');
      const formColumnNames = formColumns.map((column) => column.column_name.toLowerCase());
      expect(formColumnNames).toEqual(expect.arrayContaining(['deleted_by', 'deleted_at']));

      const deletedRows = await queryRows<{ deleted_by: number | null; deleted_at: string | null; is_deleted: number }>(
        `SELECT deleted_by, DATE_FORMAT(deleted_at, '%Y-%m-%d %H:%i:%s') AS deleted_at, is_deleted
         FROM \`legacy_audit_form\` WHERE id = ?`,
        [deletedRecordId],
      );
      expect(Number(deletedRows[0].is_deleted)).toBe(1);
      expect(Number(deletedRows[0].deleted_by)).toBe(adminId);
      expect(deletedRows[0].deleted_at).toBe(LEGACY_DELETED_AT);

      const activeRows = await queryRows<{ deleted_by: number | null; deleted_at: string | null }>(
        'SELECT deleted_by, deleted_at FROM `legacy_audit_form` WHERE id = ?',
        [activeRecordId],
      );
      expect(activeRows[0].deleted_by).toBeNull();
      expect(activeRows[0].deleted_at).toBeNull();

      const fileColumns = await columnsOf('sys_file');
      const fileColumnNames = fileColumns.map((column) => column.column_name.toLowerCase());
      expect(fileColumnNames).toEqual(expect.arrayContaining(['deleted_by', 'deleted_at']));
      const folderColumn = fileColumns.find((column) => column.column_name.toLowerCase() === 'folder_id');
      expect(String(folderColumn?.is_nullable).toUpperCase()).toBe('YES');

      // sys_file 无 updated_by：历史软删以上传人作为删除人、updated_at 作为删除时间回填
      const deletedFiles = await queryRows<{
        deleted_by: number | null;
        deleted_at: string | null;
        uploader_id: number | null;
        is_deleted: number;
      }>(
        `SELECT deleted_by, DATE_FORMAT(deleted_at, '%Y-%m-%d %H:%i:%s') AS deleted_at, uploader_id, is_deleted
         FROM sys_file WHERE id = ?`,
        [deletedFileId],
      );
      expect(Number(deletedFiles[0].is_deleted)).toBe(1);
      expect(Number(deletedFiles[0].deleted_by)).toBe(Number(deletedFiles[0].uploader_id));
      expect(deletedFiles[0].deleted_at).toBe(LEGACY_DELETED_AT);

      const activeFiles = await queryRows<{ deleted_by: number | null; deleted_at: string | null }>(
        'SELECT deleted_by, deleted_at FROM sys_file WHERE id = ?',
        [activeFileId],
      );
      expect(activeFiles[0].deleted_by).toBeNull();
      expect(activeFiles[0].deleted_at).toBeNull();
    } finally {
      await closeTestApp(secondApp);
    }

    // 第三次启动：幂等（列不重复添加、回填值保持不变）
    const thirdApp: MockApp = await bootTestApp();
    try {
      const rows = await queryRows<{ deleted_by: number | null; deleted_at: string | null }>(
        `SELECT deleted_by, DATE_FORMAT(deleted_at, '%Y-%m-%d %H:%i:%s') AS deleted_at
         FROM \`legacy_audit_form\` WHERE id = ?`,
        [deletedRecordId],
      );
      expect(Number(rows[0].deleted_by)).toBe(adminId);
      expect(rows[0].deleted_at).toBe(LEGACY_DELETED_AT);
      const fileRows = await queryRows<{ deleted_by: number | null }>('SELECT deleted_by FROM sys_file WHERE id = ?', [
        deletedFileId,
      ]);
      expect(Number(fileRows[0].deleted_by)).toBe(adminId);
    } finally {
      await closeTestApp(thirdApp);
    }
  });
});
