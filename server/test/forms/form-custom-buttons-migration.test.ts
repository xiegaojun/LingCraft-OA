import { describe, expect, test } from 'vitest';
import { loginAs, loginAsAdmin } from '../helpers/auth.ts';
import { bootTestApp, closeTestApp, executeSql, queryRows, resetTestDatabase } from '../helpers/database.ts';
import { insertLegacyButton, insertLegacyButtonConfig } from '../helpers/legacy_buttons.ts';

interface FormButtonBody {
  action?: string | null;
  buttonId: number;
  key?: string;
  label: string;
  icon: string;
  visible: boolean;
  sort: number;
  buttonStyle?: string;
  position?: string;
  events?: Record<string, string>;
}

interface FormRuleButton {
  type: string;
  props?: Record<string, unknown>;
  on?: Record<string, string>;
}

interface FormLayoutButton {
  type: string;
  buttonId?: number;
  action?: string;
  key?: string;
  label?: string;
  icon?: string;
  buttonStyle?: string;
  position?: string;
  events?: Record<string, string>;
}

interface FormBody {
  id: number;
  name: string;
  buttons: FormButtonBody[];
  rule: FormRuleButton[];
  layout: FormLayoutButton[];
  fields: Array<{ name: string; type: string }>;
}

interface GrantButtonNode {
  configId: number;
  buttonId: number;
  label: string;
  type: string;
  code: string;
  buttonCode: string;
  ownerType: string;
  ownerId: number;
  icon: string;
}

interface GrantMenuNode {
  id: number;
  children: GrantButtonNode[];
}

interface CatalogButton {
  id: number;
  code: string;
  type: string;
}

describe('启动引导：旧表单自定义按钮自动迁移为内联按钮（Seam A）', () => {
  test('旧 buttons/rule 自定义按钮迁移为内联按钮与标准动作，授权与权限码不回归，重复启动幂等', async () => {
    await resetTestDatabase();
    const ids = { formId: 0, menuId: 0, roleId: 0 };
    let legacyCustomId!: number;
    let saveButtonId = 0;

    const firstApp = await bootTestApp();
    try {
      const { token } = await loginAsAdmin(firstApp);
      const auth = { Authorization: `Bearer ${token}` };
      const catalogRes = await firstApp.httpRequest().get('/api/buttons/catalog').set(auth);
      expect(catalogRes.status).toBe(200);
      const catalog = (catalogRes.body.data as { buttons: CatalogButton[] }).buttons;
      const submitId = catalog.find((button) => button.code === 'action:submit')!.id;
      const saveId = catalog.find((button) => button.code === 'action:save')!.id;
      saveButtonId = saveId;

      const created = await firstApp
        .httpRequest()
        .post('/api/forms')
        .set(auth)
        .send({
          name: '旧表单按钮',
          fields: [
            { name: 'title', label: '标题', type: 'input' },
            { name: 'note', label: '备注', type: 'textarea' },
          ],
        });
      expect(created.status, JSON.stringify(created.body)).toBe(200);
      ids.formId = created.body.data.id as number;

      legacyCustomId = await insertLegacyButton({
        name: '旧打印',
        code: 'order:legacyPrint',
        icon: 'Printer',
        category: 'form',
        position: 'formFooter',
        type: 'custom',
        script: "api.message('旧打印脚本');\nawait api.submit();",
      });

      // 直接写回旧数据形态：form.buttons 引用旧自定义按钮 + rule/layout 引用旧自定义与标准按钮
      const legacyRule = {
        rule: [
          { type: 'input', _fc_drag_tag: 'input', field: 'title', title: '标题' },
          { type: 'input', _fc_drag_tag: 'input', field: 'note', title: '备注' },
          {
            type: 'lcButton',
            _fc_drag_tag: 'lcButton',
            props: {
              buttonId: legacyCustomId,
              label: '内联旧打印',
              icon: 'Printer',
              buttonStyle: 'primary',
              position: 'formInline',
            },
          },
          {
            type: 'lcButton',
            _fc_drag_tag: 'lcButton',
            props: { buttonId: saveId, label: '保存单据', position: 'formFooter' },
          },
        ],
        option: {},
      };
      const legacyButtons = [
        { buttonId: submitId, label: '', icon: '', visible: true, sort: 10 },
        { buttonId: legacyCustomId, label: '底部旧打印', icon: 'Printer', visible: true, sort: 20 },
      ];
      const legacyLayout = [
        { type: 'field', name: 'title' },
        { type: 'field', name: 'note' },
        {
          type: 'button',
          buttonId: legacyCustomId,
          label: '内联旧打印',
          icon: 'Printer',
          buttonStyle: 'primary',
          position: 'formInline',
        },
        {
          type: 'button',
          buttonId: saveId,
          label: '保存单据',
          icon: '',
          buttonStyle: 'default',
          position: 'formFooter',
        },
      ];
      await executeSql('UPDATE form_def SET buttons = ?, rule = ?, layout = ? WHERE id = ?', [
        JSON.stringify(legacyButtons),
        JSON.stringify(legacyRule),
        JSON.stringify(legacyLayout),
        ids.formId,
      ]);
      // 旧表单级按钮配置行（引用旧自定义按钮）
      const formConfigId = await insertLegacyButtonConfig({
        ownerType: 'form',
        ownerId: ids.formId,
        buttonId: legacyCustomId,
        label: '底部旧打印',
        icon: 'Printer',
        position: 'formFooter',
        visible: true,
        sort: 20,
      });
      const menuRes = await firstApp
        .httpRequest()
        .post('/api/menus')
        .set(auth)
        .send({
          name: '旧表单按钮菜单',
          icon: '📝',
          sort: 270,
          contentType: 'form',
          target: String(ids.formId),
        });
      expect(menuRes.status, JSON.stringify(menuRes.body)).toBe(200);
      ids.menuId = menuRes.body.data.id as number;
      const roleRes = await firstApp
        .httpRequest()
        .post('/api/roles')
        .set(auth)
        .send({ name: '旧表单按钮角色', menuIds: [ids.menuId], buttonConfigIds: [formConfigId] });
      expect(roleRes.status, JSON.stringify(roleRes.body)).toBe(200);
      ids.roleId = roleRes.body.data.id as number;
      const userRes = await firstApp
        .httpRequest()
        .post('/api/users')
        .set(auth)
        .send({
          username: 'legacy-form-btn-user',
          name: 'legacy-form-btn-user',
          password: 'legacy-form-btn-pass',
          roleIds: [ids.roleId],
        });
      expect(userRes.status, JSON.stringify(userRes.body)).toBe(200);
    } finally {
      await closeTestApp(firstApp);
    }

    // 第二次启动：迁移旧自定义按钮为内联按钮 / 标准动作并迁移授权
    const secondApp = await bootTestApp();
    try {
      const { token } = await loginAsAdmin(secondApp);
      const auth = { Authorization: `Bearer ${token}` };
      const detailRes = await secondApp.httpRequest().get(`/api/forms/${ids.formId}`).set(auth);
      expect(detailRes.status, JSON.stringify(detailRes.body)).toBe(200);
      const detail = detailRes.body.data as FormBody;

      // buttons：标准按钮保留；底部旧自定义按钮 → 内联自定义按钮（原 script 包装为 click 事件）
      expect(detail.buttons[0]).toMatchObject({ buttonId: detail.buttons[0].buttonId, label: '', sort: 10 });
      expect(detail.buttons[0].key).toBeUndefined();
      expect(detail.buttons[1].key).toBe('order_legacyPrint');
      const migratedBottom = detail.buttons.find((button) => button.key === 'order_legacyPrint')!;
      expect(migratedBottom).toMatchObject({
        action: null,
        buttonId: 0,
        label: '底部旧打印',
        icon: 'Printer',
        visible: true,
        sort: 20,
        position: 'formFooter',
        buttonStyle: 'default',
      });
      expect(migratedBottom.events?.click.startsWith('function onClick($inject)')).toBe(true);
      expect(migratedBottom.events?.click).toContain("api.message('旧打印脚本');");
      expect(migratedBottom.events?.click).toContain('await api.submit();');

      // rule：内联旧自定义按钮 → key（与底部按钮键不重复），标准按钮引用 → action
      const rule = detail.rule;
      const migratedRule = rule.find((node) => node.type === 'lcButton' && node.props?.key === 'order_legacyPrint_2')!;
      expect(migratedRule).toBeTruthy();
      expect(migratedRule.props).toMatchObject({
        label: '内联旧打印',
        icon: 'Printer',
        buttonStyle: 'primary',
        position: 'formInline',
      });
      expect(String(migratedRule.on?.click ?? '')).toContain("api.message('旧打印脚本');");
      const saveRule = rule.find((node) => node.type === 'lcButton' && node.props?.buttonId === saveButtonId)!;
      expect(saveRule).toBeTruthy();
      expect(saveRule.props).toMatchObject({ label: '保存单据', position: 'formFooter' });

      // 布局读模型：由迁移后的 rule 重新派生（内联带 key/events，标准动作带 action）
      const layoutButtons = detail.layout.filter((node) => node.type === 'button');
      expect(layoutButtons.map((node) => node.key ?? node.buttonId)).toEqual(['order_legacyPrint_2', saveButtonId]);
      expect(layoutButtons[0].events?.click).toBeTruthy();
      expect(layoutButtons[0].position).toBe('formInline');

      // 授权树：两个内联按钮权限码按所属菜单按钮键授权，内部定义不进旧目录
      const treeRes = await secondApp.httpRequest().get('/api/roles/grant-options').set(auth);
      const tree = (treeRes.body.data as { tree: GrantMenuNode[] }).tree;
      const menuNode = tree.find((node) => node.id === ids.menuId)!;
      const customNodes = menuNode.children.filter((child) => child.type === 'custom');
      expect(customNodes.map((child) => [child.label, child.code, child.buttonCode])).toEqual([
        [
          '内联旧打印',
          `menu:${ids.menuId}:custom:order_legacyPrint_2`,
          `custom:form:${ids.formId}:order_legacyPrint_2`,
        ],
        ['底部旧打印', `menu:${ids.menuId}:custom:order_legacyPrint`, `custom:form:${ids.formId}:order_legacyPrint`],
      ]);
      const catalogRes = await secondApp.httpRequest().get('/api/buttons/catalog').set(auth);
      const catalogCodes = (catalogRes.body.data as { buttons: CatalogButton[] }).buttons.map((b) => b.code);
      expect(catalogCodes.some((code) => code.startsWith('custom:form:'))).toBe(false);

      // 旧配置行清理
      const oldConfigs = await queryRows<{ count: number }>(
        'SELECT COUNT(*) AS count FROM sys_menu_button WHERE owner_type = ? AND owner_id = ? AND button_id = ?',
        ['form', ids.formId, legacyCustomId],
      );
      expect(Number(oldConfigs[0].count)).toBe(0);

      // 旧角色用户：迁移后的两个按钮权限码都授权（原角色拥有底部旧按钮配置授权），旧 code 不再出现
      const login = await loginAs(secondApp, 'legacy-form-btn-user', 'legacy-form-btn-pass');
      const meRes = await secondApp.httpRequest().get('/api/auth/me').set('Authorization', `Bearer ${login.token}`);
      const buttonCodes = (meRes.body.data as { buttonCodes: string[] }).buttonCodes;
      expect(buttonCodes).toContain(`menu:${ids.menuId}:custom:order_legacyPrint`);
      expect(buttonCodes).toContain(`menu:${ids.menuId}:custom:order_legacyPrint_2`);
      expect(buttonCodes).not.toContain('order:legacyPrint');
    } finally {
      await closeTestApp(secondApp);
    }

    // 第三次启动：幂等（不重复迁移、不产生重复按钮/授权）
    const thirdApp = await bootTestApp();
    try {
      const { token } = await loginAsAdmin(thirdApp);
      const auth = { Authorization: `Bearer ${token}` };
      const detailRes = await thirdApp.httpRequest().get(`/api/forms/${ids.formId}`).set(auth);
      const detail = detailRes.body.data as FormBody;
      expect(detail.buttons.filter((button) => button.key).map((button) => button.key)).toEqual(['order_legacyPrint']);
      expect(
        detail.rule.filter((node) => node.type === 'lcButton' && node.props?.key === 'order_legacyPrint_2'),
      ).toHaveLength(1);
      const rows = await queryRows<{ count: number }>(`SELECT COUNT(*) AS count FROM sys_button WHERE code = ?`, [
        `custom:form:${ids.formId}:order_legacyPrint`,
      ]);
      expect(Number(rows[0].count)).toBe(1);
    } finally {
      await closeTestApp(thirdApp);
    }
  }, 120_000);
});
