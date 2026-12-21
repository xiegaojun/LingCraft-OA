import { describe, expect, test } from 'vitest';
import { loginAsAdmin } from '../helpers/auth.ts';
import { bootTestApp, closeTestApp, executeSql, queryRows, resetTestDatabase } from '../helpers/database.ts';
import { insertLegacyButton, insertLegacyButtonConfig } from '../helpers/legacy_buttons.ts';

/**
 * 启动清理（票 #66）：视图/表单内联迁移完成后，不再被任何活动数据引用的旧自定义按钮定义
 * （v2 按钮管理残留数据）在启动时幂等删除；仍被按钮配置、视图/表单 JSON 或流程 v2 定义/实例快照
 * 引用的旧自定义按钮保留（避免破坏历史数据与授权）；内置标准按钮定义不受影响。
 */
describe('启动引导：已迁移的旧自定义按钮定义清理（Seam A）', () => {
  test('无引用的旧自定义按钮启动清理；仍被配置/视图/流程引用的保留；标准按钮不受影响；重复启动幂等', async () => {
    await resetTestDatabase();
    let orphanId = 0;
    let configRefId = 0;
    let flowRefId = 0;
    let viewJsonRefId = 0;
    let formId!: number;

    // 第一次启动：建表并准备旧自定义按钮与引用数据
    const firstApp = await bootTestApp();
    try {
      const { token } = await loginAsAdmin(firstApp);
      const auth = { Authorization: `Bearer ${token}` };
      const formRes = await firstApp
        .httpRequest()
        .post('/api/forms')
        .set(auth)
        .send({ name: '清理表单', fields: [{ name: 'title', label: '标题', type: 'input', required: true }] });
      expect(formRes.status).toBe(200);
      formId = formRes.body.data.id as number;
      const viewRes = await firstApp.httpRequest().post('/api/views').set(auth).send({ name: '清理视图', formId });
      expect(viewRes.status).toBe(200);

      // 1) 完全无引用的旧自定义按钮（迁移后残留）→ 应清理
      orphanId = await insertLegacyButton({ name: '孤儿打印', code: 'orphan:print', type: 'custom' });
      // 2) 仍被按钮配置引用（如旧流程按钮配置 / 菜单旧配置）→ 保留
      configRefId = await insertLegacyButton({ name: '配置引用', code: 'legacy:config', type: 'custom' });
      await insertLegacyButtonConfig({ ownerType: 'flow', ownerId: 1, buttonId: configRefId });
      // 3) 仍被流程 v2 定义连线按钮引用（在途旧流程详情按按钮定义解析）→ 保留
      flowRefId = await insertLegacyButton({ name: '旧流程按钮', code: 'legacy:flow', type: 'custom' });
      await executeSql(
        `INSERT INTO flow_def (name, form_id, definition, is_deleted, created_at, updated_at)
         VALUES (?, ?, CAST(? AS JSON), 0, NOW(), NOW())`,
        [
          '旧版流程',
          formId,
          JSON.stringify({
            version: 2,
            nodes: [
              { id: 'start_1', type: 'start', name: '开始' },
              { id: 'approval_1', type: 'approval', name: '审批', approvers: [] },
            ],
            edges: [
              {
                id: 'edge_1',
                sourceNodeId: 'start_1',
                targetNodeId: 'approval_1',
                button: { buttonId: flowRefId, label: '旧审批', icon: '' },
              },
            ],
          }),
        ],
      );
      // 4) 仍被软删视图定义 JSON 引用（不参与启动迁移的历史数据）→ 保留
      viewJsonRefId = await insertLegacyButton({ name: '视图引用', code: 'legacy:view', type: 'custom' });
      const deletedViewRes = await firstApp
        .httpRequest()
        .post('/api/views')
        .set(auth)
        .send({ name: '软删视图', formId });
      expect(deletedViewRes.status).toBe(200);
      const deletedViewId = deletedViewRes.body.data.id as number;
      await executeSql('UPDATE view_def SET is_deleted = 1, buttons = CAST(? AS JSON) WHERE id = ?', [
        JSON.stringify([
          {
            action: null,
            buttonId: viewJsonRefId,
            label: '旧视图按钮',
            icon: '',
            position: 'toolbar',
            visible: true,
            sort: 10,
          },
        ]),
        deletedViewId,
      ]);
    } finally {
      await closeTestApp(firstApp);
    }

    // 第二次启动：执行启动迁移与清理
    const secondApp = await bootTestApp();
    try {
      const rows = await queryRows<{ id: number; code: string }>('SELECT id, code FROM sys_button');
      expect(rows.find((row) => Number(row.id) === orphanId)).toBeUndefined();
      expect(rows.find((row) => Number(row.id) === configRefId)).toBeTruthy();
      expect(rows.find((row) => Number(row.id) === flowRefId)).toBeTruthy();
      expect(rows.find((row) => Number(row.id) === viewJsonRefId)).toBeTruthy();
      // 内置标准按钮定义（16 个 action:*）完全不受清理影响
      expect(rows.filter((row) => row.code.startsWith('action:'))).toHaveLength(16);

      const { token } = await loginAsAdmin(secondApp);
      const catalogRes = await secondApp
        .httpRequest()
        .get('/api/buttons/catalog')
        .set('Authorization', `Bearer ${token}`);
      expect(catalogRes.status).toBe(200);
      const codes = (catalogRes.body.data as { buttons: Array<{ code: string }> }).buttons.map((button) => button.code);
      expect(codes).not.toContain('orphan:print');
      expect(codes).toContain('legacy:config');
      expect(codes).toContain('legacy:flow');
      expect(codes).toContain('legacy:view');
    } finally {
      await closeTestApp(secondApp);
    }

    // 第三次启动：清理幂等，不重复删除也不误删
    const countBefore = await queryRows<{ count: number }>('SELECT COUNT(*) AS count FROM sys_button');
    const thirdApp = await bootTestApp();
    try {
      const countAfter = await queryRows<{ count: number }>('SELECT COUNT(*) AS count FROM sys_button');
      expect(Number(countAfter[0].count)).toBe(Number(countBefore[0].count));
      const kept = await queryRows<{ id: number }>('SELECT id FROM sys_button ORDER BY id');
      const keptIds = new Set(kept.map((row) => Number(row.id)));
      expect(keptIds.has(orphanId)).toBe(false);
      expect(keptIds.has(configRefId)).toBe(true);
      expect(keptIds.has(flowRefId)).toBe(true);
      expect(keptIds.has(viewJsonRefId)).toBe(true);
    } finally {
      await closeTestApp(thirdApp);
    }
  });
});
