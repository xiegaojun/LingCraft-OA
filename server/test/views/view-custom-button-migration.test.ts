import { describe, expect, test } from 'vitest';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import { bootTestApp, closeTestApp, executeSql, queryRows, resetTestDatabase } from '../helpers/database.ts';
import { insertLegacyButton, insertLegacyButtonConfig } from '../helpers/legacy_buttons.ts';

interface ViewButtonBody {
  action: string | null;
  buttonId: number;
  key?: string;
  label: string;
  icon: string;
  position: string;
  visible: boolean;
  sort: number;
  templateUrl: string;
  events?: Record<string, string>;
}

interface ViewBody {
  id: number;
  buttons: ViewButtonBody[];
}

interface RuntimeButtonBody {
  label: string;
  code: string;
  type: string;
  action: string | null;
  script: string | null;
  events: Record<string, string> | null;
  key: string | null;
  position: string;
}

interface GrantButtonNode {
  configId: number;
  label: string;
  type: string;
  code: string;
  buttonCode: string;
}

interface GrantMenuNode {
  id: number;
  children: GrantButtonNode[];
}

const LEGACY_SCRIPT = [
  'const rows = api.getSelectedRows();',
  'await api.refresh();',
  "api.message('legacy ' + rows.length + ' ' + ctx.menuId);",
].join('\n');

/**
 * 启动迁移（票 #61）：旧挂载在视图上的自定义按钮（v2 视图按钮配置 / 菜单按钮配置 / 旧按钮目录自定义按钮）
 * 自动迁移为视图内联自定义按钮（原 script 包装为 click 事件，保留 api/ctx 注入），
 * 角色授权与权限码迁移为 menu:<menuId>:custom:<按钮键>，重复启动幂等。
 */
describe('启动引导：旧视图自定义按钮自动迁移为视图内联按钮（Seam A）', () => {
  test('旧菜单/视图自定义按钮配置迁移为内联按钮，授权与运行时权限码不回归，重复启动幂等', async () => {
    await resetTestDatabase();
    const ids = { viewA: 0, viewB: 0, menuA: 0, menuB: 0, roleId: 0 };
    let legacyMenuButtonId!: number;
    let legacyViewButtonId!: number;

    // 第一次启动：建表并准备视图、菜单与旧按钮数据
    const firstApp = await bootTestApp();
    try {
      const { token } = await loginAsAdmin(firstApp);
      const formRes = await firstApp
        .httpRequest()
        .post('/api/forms')
        .set('Authorization', `Bearer ${token}`)
        .send({
          name: '旧视图表单',
          fields: [{ name: 'title', label: '标题', type: 'input', required: true }],
        });
      expect(formRes.status).toBe(200);
      const formId = formRes.body.data.id as number;
      const viewARes = await firstApp.httpRequest().post('/api/views').set('Authorization', `Bearer ${token}`).send({
        name: '旧视图甲',
        formId,
      });
      expect(viewARes.status).toBe(200);
      ids.viewA = viewARes.body.data.id as number;
      const viewBRes = await firstApp
        .httpRequest()
        .post('/api/views')
        .set('Authorization', `Bearer ${token}`)
        .send({
          name: '旧视图乙',
          formId,
          buttons: [
            { action: 'add', sort: 10 },
            { action: 'view', sort: 40 },
          ],
        });
      expect(viewBRes.status).toBe(200);
      ids.viewB = viewBRes.body.data.id as number;
      const menuARes = await firstApp
        .httpRequest()
        .post('/api/menus')
        .set('Authorization', `Bearer ${token}`)
        .send({
          name: '旧视图甲台账',
          icon: '📋',
          sort: 70,
          contentType: 'view',
          target: String(ids.viewA),
        });
      expect(menuARes.status).toBe(200);
      ids.menuA = menuARes.body.data.id as number;
      const menuBRes = await firstApp
        .httpRequest()
        .post('/api/menus')
        .set('Authorization', `Bearer ${token}`)
        .send({
          name: '旧视图乙台账',
          icon: '📋',
          sort: 71,
          contentType: 'view',
          target: String(ids.viewB),
        });
      expect(menuBRes.status).toBe(200);
      ids.menuB = menuBRes.body.data.id as number;

      legacyMenuButtonId = await insertLegacyButton({
        name: '旧汇总按钮',
        code: 'view:report',
        icon: 'Printer',
        category: 'view',
        position: 'toolbar',
        type: 'custom',
        script: LEGACY_SCRIPT,
      });
      // 旧菜单按钮配置（v2）：挂到视图甲菜单，标签/位置/排序本地覆盖
      const menuConfigId = await insertLegacyButtonConfig({
        ownerType: 'menu',
        ownerId: ids.menuA,
        buttonId: legacyMenuButtonId,
        label: '旧汇总',
        icon: 'Star',
        position: 'toolbar',
        visible: true,
        sort: 20,
      });

      legacyViewButtonId = await insertLegacyButton({
        name: '旧行按钮',
        code: 'view:rowLegacy',
        icon: 'Operation',
        category: 'view',
        position: 'row',
        type: 'custom',
        script: "api.message('legacy row');",
      });
      // 旧视图保存的 buttons JSON（标准按钮 + 旧自定义按钮引用）+ 旧视图级配置行
      const catalogRes = await firstApp
        .httpRequest()
        .get('/api/buttons/catalog')
        .set('Authorization', `Bearer ${token}`);
      expect(catalogRes.status).toBe(200);
      const catalog = (catalogRes.body.data as { buttons: Array<{ id: number; code: string }> }).buttons;
      const addDefId = catalog.find((button) => button.code === 'action:add')!.id;
      const viewDefId = catalog.find((button) => button.code === 'action:view')!.id;
      await executeSql('UPDATE view_def SET buttons = ? WHERE id = ?', [
        JSON.stringify([
          { buttonId: addDefId, label: '', icon: '', position: 'toolbar', visible: true, sort: 10 },
          {
            buttonId: legacyViewButtonId,
            label: '旧行按钮',
            icon: 'Operation',
            position: 'row',
            visible: true,
            sort: 30,
          },
          { buttonId: viewDefId, label: '', icon: '', position: 'row', visible: true, sort: 40 },
        ]),
        ids.viewB,
      ]);
      const viewConfigId = await insertLegacyButtonConfig({
        ownerType: 'view',
        ownerId: ids.viewB,
        buttonId: legacyViewButtonId,
        label: '旧行按钮',
        icon: 'Operation',
        position: 'row',
        visible: true,
        sort: 30,
      });

      // 角色：拥有两个视图菜单 + 旧菜单按钮配置 + 旧视图配置授权
      const roleRes = await firstApp
        .httpRequest()
        .post('/api/roles')
        .set('Authorization', `Bearer ${token}`)
        .send({
          name: '旧按钮角色',
          menuIds: [ids.menuA, ids.menuB],
          buttonConfigIds: [menuConfigId, viewConfigId],
        });
      expect(roleRes.status, JSON.stringify(roleRes.body)).toBe(200);
      ids.roleId = roleRes.body.data.id as number;
      const userRes = await firstApp
        .httpRequest()
        .post('/api/users')
        .set('Authorization', `Bearer ${token}`)
        .send({
          username: 'legacy-view-btn-user',
          name: 'legacy-view-btn-user',
          password: 'legacy-view-btn-pass',
          roleIds: [ids.roleId],
        });
      expect(userRes.status, JSON.stringify(userRes.body)).toBe(200);
      // 角色另有一条 v1 遗留按钮授权（configId 为空）：旧按钮定义直接授权
      await executeSql(
        'INSERT INTO sys_role_button (role_id, button_id, config_id, created_at, updated_at) VALUES (?, ?, NULL, NOW(), NOW())',
        [ids.roleId, legacyMenuButtonId],
      );
    } finally {
      await closeTestApp(firstApp);
    }

    // 第二次启动：迁移为内联按钮并迁移授权
    const secondApp = await bootTestApp();
    try {
      const { token } = await loginAsAdmin(secondApp);
      const auth = { Authorization: `Bearer ${token}` };

      // 视图甲：默认标准按钮 + 迁移的内联自定义按钮（原脚本包装为 click 事件，保留 api/ctx）
      const viewARes = await secondApp.httpRequest().get(`/api/views/${ids.viewA}`).set(auth);
      expect(viewARes.status, JSON.stringify(viewARes.body)).toBe(200);
      const viewA = viewARes.body.data as ViewBody;
      const migratedA = viewA.buttons.find((button) => button.action === null)!;
      expect(migratedA).toBeTruthy();
      expect(migratedA.key).toBe('view_report');
      expect(migratedA).toMatchObject({
        action: null,
        buttonId: 0,
        label: '旧汇总',
        icon: 'Star',
        position: 'toolbar',
        visible: true,
        sort: 20,
        templateUrl: '',
      });
      const clickA = migratedA.events?.click ?? '';
      expect(clickA.startsWith('function onClick($inject)')).toBe(true);
      expect(clickA).toContain('const api = $inject.api;');
      expect(clickA).toContain('const ctx = $inject.ctx;');
      expect(clickA).toContain('await api.refresh();');
      expect(clickA).toContain("api.message('legacy ' + rows.length + ' ' + ctx.menuId);");
      // 原默认标准按钮仍保留（明确化后仍为新增/编辑/删除/查看）
      expect(viewA.buttons.filter((button) => button.action !== null).map((button) => button.action)).toEqual([
        'add',
        'edit',
        'delete',
        'view',
      ]);

      // 视图乙：移除旧自定义按钮引用，迁移为内联自定义按钮
      const viewBRes = await secondApp.httpRequest().get(`/api/views/${ids.viewB}`).set(auth);
      expect(viewBRes.status, JSON.stringify(viewBRes.body)).toBe(200);
      const viewB = viewBRes.body.data as ViewBody;
      expect(viewB.buttons.map((button) => button.action ?? button.key)).toEqual(['add', 'view_rowLegacy', 'view']);
      const migratedB = viewB.buttons.find((button) => button.key === 'view_rowLegacy')!;
      expect(migratedB).toMatchObject({
        action: null,
        label: '旧行按钮',
        icon: 'Operation',
        position: 'row',
        visible: true,
        sort: 30,
      });
      expect(migratedB.events?.click).toContain("api.message('legacy row');");

      // 授权树：每个视图菜单下仅一个自定义按钮节点，权限码迁移为 menu:<menuId>:custom:<key>
      const grantRes = await secondApp.httpRequest().get('/api/roles/grant-options').set(auth);
      expect(grantRes.status).toBe(200);
      const tree = (grantRes.body.data as { tree: GrantMenuNode[] }).tree;
      const menuA = tree.find((node) => node.id === ids.menuA)!;
      const menuACustom = menuA.children.filter((child) => child.type === 'custom');
      expect(menuACustom.map((child) => [child.label, child.code])).toEqual([
        ['旧汇总', `menu:${ids.menuA}:custom:view_report`],
      ]);
      const menuB = tree.find((node) => node.id === ids.menuB)!;
      expect(
        menuB.children
          .filter((child) => child.type === 'custom')
          .map((child) => [child.label, child.code, child.buttonCode]),
      ).toEqual([['旧行按钮', `menu:${ids.menuB}:custom:view_rowLegacy`, `custom:view:${ids.viewB}:view_rowLegacy`]]);

      // 旧配置行已清理，旧按钮目录不出现内联按钮内部定义行
      const oldConfigs = await queryRows<{ count: number }>(
        'SELECT COUNT(*) AS count FROM sys_menu_button WHERE owner_type IN (?, ?) AND button_id IN (?, ?) AND label IS NOT NULL',
        ['menu', 'view', legacyMenuButtonId, legacyViewButtonId],
      );
      expect(Number(oldConfigs[0].count)).toBe(0);

      // 运行时与权限码：旧角色用户可见迁移后的自定义按钮，权限码为 menu:<menuId>:custom:<key>
      const login = await loginAs(secondApp, 'legacy-view-btn-user', 'legacy-view-btn-pass');
      const meRes = await secondApp.httpRequest().get('/api/auth/me').set('Authorization', `Bearer ${login.token}`);
      expect(meRes.status).toBe(200);
      const buttonCodes = (meRes.body.data as { buttonCodes: string[] }).buttonCodes;
      expect(buttonCodes).toContain(`menu:${ids.menuA}:custom:view_report`);
      expect(buttonCodes).toContain(`menu:${ids.menuB}:custom:view_rowLegacy`);
      expect(buttonCodes).not.toContain('view:report');
      expect(buttonCodes).not.toContain('view:rowLegacy');

      const runtimeRes = await secondApp
        .httpRequest()
        .get(`/api/views/${ids.viewA}/buttons?menuId=${ids.menuA}`)
        .set('Authorization', `Bearer ${login.token}`);
      expect(runtimeRes.status, JSON.stringify(runtimeRes.body)).toBe(200);
      const runtimeButtons = (runtimeRes.body.data as { buttons: RuntimeButtonBody[] }).buttons;
      expect(runtimeButtons.map((button) => [button.label, button.type, button.code, button.key])).toEqual([
        ['旧汇总', 'custom', `menu:${ids.menuA}:custom:view_report`, 'view_report'],
      ]);
      const runtimeCustom = runtimeButtons[0];
      expect(runtimeCustom.action).toBeNull();
      expect(runtimeCustom.script).toBeNull();
      expect(runtimeCustom.events?.click).toBe(clickA);
      expect(runtimeCustom.position).toBe('toolbar');

      // 角色详情：旧授权行迁移为新视图级配置授权（无遗留 configId 为空的行）
      const legacyLinks = await queryRows<{ count: number }>(
        'SELECT COUNT(*) AS count FROM sys_role_button WHERE config_id IS NULL',
      );
      expect(Number(legacyLinks[0].count)).toBe(0);
    } finally {
      await closeTestApp(secondApp);
    }

    // 第三次启动：幂等（不重复生成内联按钮 / 授权树不重复）
    const thirdApp = await bootTestApp();
    try {
      const { token } = await loginAsAdmin(thirdApp);
      const auth = { Authorization: `Bearer ${token}` };
      const viewARes = await thirdApp.httpRequest().get(`/api/views/${ids.viewA}`).set(auth);
      const viewA = viewARes.body.data as ViewBody;
      expect(viewA.buttons.filter((button) => button.action === null)).toHaveLength(1);
      const grantRes = await thirdApp.httpRequest().get('/api/roles/grant-options').set(auth);
      const tree = (grantRes.body.data as { tree: GrantMenuNode[] }).tree;
      const menuA = tree.find((node) => node.id === ids.menuA)!;
      expect(menuA.children.filter((child) => child.type === 'custom')).toHaveLength(1);
    } finally {
      await closeTestApp(thirdApp);
    }
  });
});
