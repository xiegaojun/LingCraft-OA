import { describe, expect, test } from 'vitest';
import { bootTestApp, closeTestApp, executeSql, queryRows, resetTestDatabase } from '../helpers/database.ts';
import { loginAsAdmin } from '../helpers/auth.ts';

type MockApp = Awaited<ReturnType<typeof bootTestApp>>;

interface FormRow {
  id: number;
  name: string;
  draft_enabled: number;
}

/**
 * 独立测试文件（独立进程）：验证旧库 form_def 的 merge_save_submit=true 表单在启动时幂等迁移为 draft_enabled=true，
 * 其余表单保持原值，旧列移除；管理员后续关闭草稿后再次启动不被回写。
 */
describe('启动引导：草稿开关存量迁移（merge_save_submit=true → draft_enabled=true）（Seam A）', () => {
  test('存量 merge_save_submit=true 迁移为 draft_enabled=true，其余保持原值，旧列移除，重复启动幂等', async () => {
    await resetTestDatabase();

    let mergeFormId!: number;
    let disabledFormId!: number;
    let enabledFormId!: number;

    // 第一次启动：按当前模型建表；创建三张表单模拟迁移前的草稿开关状态
    const firstApp: MockApp = await bootTestApp();
    try {
      const { token } = await loginAsAdmin(firstApp);
      const createForm = async (name: string, draftEnabled: boolean): Promise<number> => {
        const res = await firstApp
          .httpRequest()
          .post('/api/forms')
          .set('Authorization', `Bearer ${token}`)
          .send({
            name,
            fields: [{ name: 'title', label: '标题', type: 'input' }],
            draftEnabled,
          });
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        return res.body.data.id as number;
      };
      mergeFormId = await createForm('合并提交表单', false);
      disabledFormId = await createForm('保持关闭草稿表单', false);
      enabledFormId = await createForm('保持开启草稿表单', true);
    } finally {
      await closeTestApp(firstApp);
    }

    // 模拟旧库：补回 merge_save_submit 列并设置历史值（只有第一张表单曾开启合并保存提交）
    await executeSql('ALTER TABLE `form_def` ADD COLUMN `merge_save_submit` TINYINT(1) NOT NULL DEFAULT 0');
    await executeSql('UPDATE `form_def` SET `draft_enabled` = 0, `merge_save_submit` = 1 WHERE `id` = ?', [
      mergeFormId,
    ]);
    await executeSql('UPDATE `form_def` SET `draft_enabled` = 0, `merge_save_submit` = 0 WHERE `id` = ?', [
      disabledFormId,
    ]);
    await executeSql('UPDATE `form_def` SET `draft_enabled` = 1, `merge_save_submit` = 0 WHERE `id` = ?', [
      enabledFormId,
    ]);

    const getFormRows = async (): Promise<Map<number, FormRow>> => {
      const rows = await queryRows<FormRow>('SELECT `id`, `name`, `draft_enabled` FROM `form_def`');
      return new Map(rows.map((row) => [Number(row.id), row]));
    };

    // 第二次启动：merge_save_submit=true → draft_enabled=true，其余保持原值，旧列移除
    const secondApp: MockApp = await bootTestApp();
    try {
      const rows = await getFormRows();
      expect(Number(rows.get(mergeFormId)?.draft_enabled)).toBe(1);
      expect(Number(rows.get(disabledFormId)?.draft_enabled)).toBe(0);
      expect(Number(rows.get(enabledFormId)?.draft_enabled)).toBe(1);

      const columns = await queryRows<{ column_name: string }>(
        `SELECT COLUMN_NAME AS column_name FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'form_def'`,
      );
      const columnNames = columns.map((column) => column.column_name.toLowerCase());
      expect(columnNames).not.toContain('merge_save_submit');

      // API 读取也不再返回 mergeSaveSubmit，且迁移后的草稿开关正确
      const { token } = await loginAsAdmin(secondApp);
      const detail = await secondApp
        .httpRequest()
        .get(`/api/forms/${mergeFormId}`)
        .set('Authorization', `Bearer ${token}`);
      expect(detail.status, JSON.stringify(detail.body)).toBe(200);
      expect(detail.body.data).toMatchObject({ draftEnabled: true });
      expect('mergeSaveSubmit' in detail.body.data).toBe(false);
    } finally {
      await closeTestApp(secondApp);
    }

    // 管理员后续关闭草稿后再次启动：迁移幂等，不回写为 true
    await executeSql('UPDATE `form_def` SET `draft_enabled` = 0 WHERE `id` = ?', [mergeFormId]);
    const thirdApp: MockApp = await bootTestApp();
    try {
      const rows = await getFormRows();
      expect(Number(rows.get(mergeFormId)?.draft_enabled)).toBe(0);
      expect(Number(rows.get(disabledFormId)?.draft_enabled)).toBe(0);
      expect(Number(rows.get(enabledFormId)?.draft_enabled)).toBe(1);
    } finally {
      await closeTestApp(thirdApp);
    }
  });
});
