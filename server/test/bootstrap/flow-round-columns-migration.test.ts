import { describe, expect, test } from 'vitest';
import { bootTestApp, closeTestApp, executeSql, queryRows, resetTestDatabase } from '../helpers/database.ts';

type MockApp = Awaited<ReturnType<typeof bootTestApp>>;

async function columnsOf(table: string) {
  return queryRows<{ column_name: string; is_nullable: string; data_type: string }>(
    `SELECT COLUMN_NAME AS column_name, IS_NULLABLE AS is_nullable, DATA_TYPE AS data_type
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
    [table],
  );
}

/**
 * 独立测试文件（独立进程）：模拟旧库 flow_task / flow_approval_record 无 round 列，
 * 第二次启动验证启动迁移幂等补齐轮次列（存量行 round 为空），第三次启动验证幂等。
 */
describe('启动引导：流程任务与审批历史轮次列迁移（Seam A）', () => {
  test('旧库 flow_task 与 flow_approval_record 补齐可空 round 列，存量行轮次为空，重复启动幂等', async () => {
    await resetTestDatabase();

    // 第一次启动：按当前版本建表
    const firstApp: MockApp = await bootTestApp();
    try {
      // 写入存量行，模拟升级前的任务与审批历史（无轮次）
      await executeSql(
        'INSERT INTO flow_task (instance_id, node_id, node_name, assignee_id, status, comment, created_at, completed_at) VALUES (1, ?, ?, 1, ?, NULL, NOW(), NULL)',
        ['approve_1', '审批', 'pending'],
      );
      await executeSql(
        'INSERT INTO flow_approval_record (instance_id, node_id, node_name, task_id, operator_id, action, comment, created_at) VALUES (1, ?, ?, NULL, 1, ?, NULL, NOW())',
        ['approve_1', '审批', 'approve'],
      );
    } finally {
      await closeTestApp(firstApp);
    }

    // 模拟旧库：移除两张表的 round 列
    await executeSql('ALTER TABLE `flow_task` DROP COLUMN `round`');
    await executeSql('ALTER TABLE `flow_approval_record` DROP COLUMN `round`');

    // 第二次启动：幂等补齐 round 列，存量行保持为空
    const secondApp: MockApp = await bootTestApp();
    try {
      for (const table of ['flow_task', 'flow_approval_record']) {
        const column = (await columnsOf(table)).find((item) => item.column_name.toLowerCase() === 'round');
        expect(column, `${table}.round`).toBeTruthy();
        expect(String(column?.is_nullable).toUpperCase()).toBe('YES');
        expect(String(column?.data_type).toLowerCase()).toBe('int');
      }
      const taskRows = await queryRows<{ round: number | null }>('SELECT `round` FROM flow_task');
      expect(taskRows).toEqual([{ round: null }]);
      const recordRows = await queryRows<{ round: number | null }>('SELECT `round` FROM flow_approval_record');
      expect(recordRows).toEqual([{ round: null }]);
    } finally {
      await closeTestApp(secondApp);
    }

    // 第三次启动：幂等（列已存在不重复添加、存量值不变）
    const thirdApp: MockApp = await bootTestApp();
    try {
      const taskRows = await queryRows<{ round: number | null }>('SELECT `round` FROM flow_task');
      expect(taskRows).toEqual([{ round: null }]);
    } finally {
      await closeTestApp(thirdApp);
    }
  });
});
