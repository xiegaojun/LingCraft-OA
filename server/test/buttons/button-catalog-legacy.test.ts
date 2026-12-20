import { describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { bootTestApp, closeTestApp, executeSql, queryRows, resetTestDatabase } from '../helpers/database.ts';

interface ButtonRow {
  id: number;
  menu_id: number | null;
  name: string;
  code: string;
  is_default: number;
  icon: string;
  category: string;
  position: string;
  visible: number;
  type: string;
  builtin: number;
  script: string | null;
  sort: number;
}

/**
 * 旧库兼容（ADR-0009）：旧版 sys_button 只有 id/menu_id/name/code/is_default/created_at/updated_at，
 * realm.sync 不会改已存在的表；启动钩子幂等补齐按钮目录新列，保留 v1 既有按钮及其授权数据，
 * 并补齐内置标准按钮种子（重复启动不重复种子、不覆盖管理员修改）。
 */
describe('启动引导：旧库 sys_button 补列迁移与内置按钮种子幂等（Seam A）', () => {
  test('旧库缺少目录列时启动自动补列，保留 v1 按钮与授权数据并补齐内置标准按钮', async () => {
    await resetTestDatabase();

    // 第一次启动：建表并创建旧库业务菜单（表单/视图菜单）
    const firstApp = await bootTestApp();
    let formMenuId = 0;
    let viewMenuId = 0;
    try {
      const { token } = await loginAsAdmin(firstApp);
      const auth = { Authorization: `Bearer ${token}` };
      const formRes = await firstApp
        .httpRequest()
        .post('/api/forms')
        .set(auth)
        .send({ name: '旧报销单', fields: [{ name: 'title', label: '标题', type: 'input', required: true }] });
      expect(formRes.status).toBe(200);
      const formId = formRes.body.data.id as number;

      const viewRes = await firstApp.httpRequest().post('/api/views').set(auth).send({ name: '旧订单视图', formId });
      expect(viewRes.status).toBe(200);
      const viewId = viewRes.body.data.id as number;

      const formMenuRes = await firstApp.httpRequest().post('/api/menus').set(auth).send({
        name: '旧表单菜单',
        icon: '📝',
        sort: 200,
        contentType: 'form',
        target: formId,
      });
      expect(formMenuRes.status).toBe(200);
      formMenuId = formMenuRes.body.data.id as number;

      const viewMenuRes = await firstApp.httpRequest().post('/api/menus').set(auth).send({
        name: '旧视图菜单',
        icon: '📋',
        sort: 210,
        contentType: 'view',
        target: viewId,
      });
      expect(viewMenuRes.status).toBe(200);
      viewMenuId = viewMenuRes.body.data.id as number;
    } finally {
      await closeTestApp(firstApp);
    }

    // 模拟旧库：还原为 v1 的 sys_button 结构（无目录新列、menu_id 非空），写入 v1 按钮数据
    await executeSql('DELETE FROM sys_menu_button');
    await executeSql('DELETE FROM sys_button');
    await executeSql(
      'ALTER TABLE sys_button DROP COLUMN icon, DROP COLUMN category, DROP COLUMN position, DROP COLUMN visible, ' +
        'DROP COLUMN type, DROP COLUMN builtin, DROP COLUMN script, DROP COLUMN sort',
    );
    await executeSql('ALTER TABLE sys_button MODIFY COLUMN menu_id BIGINT NOT NULL');
    const legacyRows: Array<[number, string, number]> = [
      [formMenuId, `menu:${formMenuId}:submit`, 1],
      [formMenuId, 'order:export', 0],
      [viewMenuId, `menu:${viewMenuId}:add`, 1],
      [viewMenuId, `menu:${viewMenuId}:edit`, 1],
      [viewMenuId, `menu:${viewMenuId}:delete`, 1],
    ];
    const legacyNames: Record<string, string> = {
      [`menu:${formMenuId}:submit`]: '提交审批',
      'order:export': '导出',
      [`menu:${viewMenuId}:add`]: '新增',
      [`menu:${viewMenuId}:edit`]: '编辑',
      [`menu:${viewMenuId}:delete`]: '删除',
    };
    for (const [menuId, code, isDefault] of legacyRows) {
      await executeSql(
        'INSERT INTO sys_button (menu_id, name, code, is_default, created_at, updated_at) VALUES (?, ?, ?, ?, NOW(), NOW())',
        [menuId, legacyNames[code], code, isDefault],
      );
    }
    const legacyBefore = await queryRows<{ id: number; code: string }>('SELECT id, code FROM sys_button ORDER BY id');
    expect(legacyBefore).toHaveLength(5);
    const legacyIdByCode = new Map(legacyBefore.map((row) => [row.code, Number(row.id)]));

    // 第二次启动：幂等补列 + 保留 v1 按钮 + 种子内置标准按钮
    let renamedBuiltinId = 0;
    const secondApp = await bootTestApp();
    try {
      const columns = await queryRows<{ column_name: string; is_nullable: string }>(
        `SELECT COLUMN_NAME AS column_name, IS_NULLABLE AS is_nullable
         FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sys_button'`,
      );
      const columnNames = columns.map((column) => column.column_name.toLowerCase());
      expect(columnNames).toEqual(
        expect.arrayContaining(['icon', 'category', 'position', 'visible', 'type', 'builtin', 'script', 'sort']),
      );
      expect(columnNames).toEqual(expect.arrayContaining(['menu_id', 'name', 'code', 'is_default']));
      expect(columns.find((column) => column.column_name.toLowerCase() === 'menu_id')?.is_nullable).toBe('YES');

      const rows = await queryRows<ButtonRow>(
        'SELECT id, menu_id, name, code, is_default, icon, category, position, visible, type, builtin, script, sort FROM sys_button',
      );
      // v1 既有按钮保留原 id/code/授权结构，默认按钮升格为内置标准按钮，自定义按钮保持可删
      for (const [menuId, code, isDefault] of legacyRows) {
        const row = rows.find((item) => item.code === code);
        expect(row, code).toBeTruthy();
        expect(Number(row!.id)).toBe(legacyIdByCode.get(code));
        expect(Number(row!.menu_id)).toBe(menuId);
        expect(Number(row!.is_default)).toBe(isDefault);
        if (isDefault) {
          expect(row!.type).toBe('standard');
          expect(Number(row!.builtin)).toBe(1);
        } else {
          expect(row!.type).toBe('custom');
          expect(Number(row!.builtin)).toBe(0);
        }
        expect(Number(row!.visible)).toBe(1);
        expect(['form', 'view', 'flow', 'menu']).toContain(row!.category);
        expect(['toolbar', 'row', 'formFooter', 'formInline', 'flowAction']).toContain(row!.position);
      }
      const legacySubmit = rows.find((row) => row.code === `menu:${formMenuId}:submit`)!;
      expect(legacySubmit).toMatchObject({ icon: 'Promotion', category: 'form', position: 'formFooter' });
      const legacyAdd = rows.find((row) => row.code === `menu:${viewMenuId}:add`)!;
      expect(legacyAdd).toMatchObject({ icon: 'Plus', category: 'view', position: 'toolbar' });

      // 内置标准按钮种子（16 个）+ 内置应用固定按钮独有定义（11 个，code app:<动作键>）
      const seeded = rows.filter((row) => row.code.startsWith('action:'));
      expect(seeded).toHaveLength(16);
      for (const button of seeded) {
        expect(button.type).toBe('standard');
        expect(Number(button.builtin)).toBe(1);
        expect(Number(button.is_default)).toBe(0);
        expect(button.icon).toBeTruthy();
        expect(Number(button.visible)).toBe(1);
      }
      const appFixedDefs = rows.filter((row) => row.code.startsWith('app:'));
      expect(appFixedDefs.map((row) => row.code).sort()).toEqual(
        [
          'app:changePassword',
          'app:createFolder',
          'app:move',
          'app:purge',
          'app:rename',
          'app:resetPassword',
          'app:restore',
          'app:saveProfile',
          'app:toggleStatus',
          'app:upload',
          'app:user',
        ].sort(),
      );
      for (const button of appFixedDefs) {
        expect(button.type).toBe('standard');
        expect(Number(button.builtin)).toBe(1);
      }

      // API 兼容：按 menuId 仍可查到 v1 默认按钮（含兼容字段）
      const { token } = await loginAsAdmin(secondApp);
      const auth = { Authorization: `Bearer ${token}` };
      const listRes = await secondApp.httpRequest().get(`/api/buttons?menuId=${formMenuId}&pageSize=100`).set(auth);
      expect(listRes.status).toBe(200);
      const menuButtons = (listRes.body.data as { list: Array<Record<string, unknown>> }).list;
      expect(menuButtons.map((button) => button.code)).toEqual([`menu:${formMenuId}:submit`, 'order:export']);
      expect(menuButtons[0]).toMatchObject({
        menuId: formMenuId,
        menuName: '旧表单菜单',
        name: '提交审批',
        isDefault: true,
        builtin: true,
      });
      expect(menuButtons[1]).toMatchObject({ isDefault: false, builtin: false, type: 'custom', script: null });

      // 旧库菜单默认按钮迁移为按钮配置：表单菜单 提交/保存/保存草稿（保留 v1 默认按钮名称），视图菜单 新增/编辑/删除/查看
      const formConfigsRes = await secondApp.httpRequest().get(`/api/menus/${formMenuId}/button-configs`).set(auth);
      expect(formConfigsRes.status).toBe(200);
      const formConfigs = (formConfigsRes.body.data as { configs: Array<Record<string, unknown>> }).configs;
      expect(formConfigs.map((config) => config.buttonCode)).toEqual([
        'action:submit',
        'action:save',
        'action:saveDraft',
      ]);
      expect(formConfigs.map((config) => config.label)).toEqual(['提交审批', '保存', '保存草稿']);
      const viewConfigsRes = await secondApp.httpRequest().get(`/api/menus/${viewMenuId}/button-configs`).set(auth);
      expect(viewConfigsRes.status).toBe(200);
      const viewConfigs = (viewConfigsRes.body.data as { configs: Array<Record<string, unknown>> }).configs;
      expect(viewConfigs.map((config) => config.buttonCode)).toEqual([
        'action:add',
        'action:edit',
        'action:delete',
        'action:view',
      ]);

      // 内置按钮不可删除（v1 默认按钮保留「内置按钮「名称」不可删除」提示）
      const legacyDelete = await secondApp
        .httpRequest()
        .delete(`/api/buttons/${legacyIdByCode.get(`menu:${formMenuId}:submit`)}`)
        .set(auth);
      expect(legacyDelete.status).toBe(400);
      expect(legacyDelete.body.message).toBe('内置按钮「提交审批」不可删除');

      // 管理员修改内置按钮名称/图标/是否显示/位置后，重复启动不被覆盖
      const addBuiltin = rows.find((row) => row.code === 'action:add')!;
      renamedBuiltinId = Number(addBuiltin.id);
      const updateRes = await secondApp
        .httpRequest()
        .put(`/api/buttons/${renamedBuiltinId}`)
        .set(auth)
        .send({ name: '新增（改）', icon: 'FolderAdd', visible: false, position: 'formInline' });
      expect(updateRes.status).toBe(200);
      expect(updateRes.body.data).toMatchObject({
        name: '新增（改）',
        icon: 'FolderAdd',
        visible: false,
        position: 'formInline',
        type: 'standard',
        builtin: true,
      });
    } finally {
      await closeTestApp(secondApp);
    }

    // 第三次启动：不重复种子、不覆盖管理员对内置按钮的修改、v1 按钮仍在
    const thirdApp: MockApplication = await bootTestApp();
    try {
      const rows = await queryRows<ButtonRow>(
        'SELECT id, name, code, icon, visible, position, type, builtin FROM sys_button ORDER BY id',
      );
      expect(rows.filter((row) => row.code.startsWith('action:'))).toHaveLength(16);
      expect(rows.filter((row) => row.code.startsWith('app:'))).toHaveLength(11);
      expect(rows).toHaveLength(32);
      const renamed = rows.find((row) => Number(row.id) === renamedBuiltinId)!;
      expect(renamed).toMatchObject({ name: '新增（改）', icon: 'FolderAdd', position: 'formInline' });
      expect(Number(renamed.visible)).toBe(0);
      for (const [, code] of legacyRows) {
        expect(
          rows.find((row) => row.code === code),
          code,
        ).toBeTruthy();
      }

      // 按钮配置迁移幂等：业务菜单默认配置 7 条 + 内置应用固定按钮配置 34 条（重复启动不重复生成）
      const totalConfigs = await queryRows<{ count: number }>('SELECT COUNT(*) AS count FROM sys_menu_button');
      expect(Number(totalConfigs[0].count)).toBe(7 + 34);
      const { token } = await loginAsAdmin(thirdApp);
      const auth = { Authorization: `Bearer ${token}` };
      const formConfigsRes = await thirdApp.httpRequest().get(`/api/menus/${formMenuId}/button-configs`).set(auth);
      expect(formConfigsRes.status).toBe(200);
      const formConfigs = (formConfigsRes.body.data as { configs: Array<Record<string, unknown>> }).configs;
      expect(formConfigs).toHaveLength(3);
      expect(formConfigs.map((config) => config.label)).toEqual(['提交审批', '保存', '保存草稿']);
      const viewConfigsRes = await thirdApp.httpRequest().get(`/api/menus/${viewMenuId}/button-configs`).set(auth);
      expect(viewConfigsRes.status).toBe(200);
      expect((viewConfigsRes.body.data as { configs: unknown[] }).configs).toHaveLength(4);
    } finally {
      await closeTestApp(thirdApp);
    }
  });
});
