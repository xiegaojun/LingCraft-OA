import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, dropBusinessTables, queryRows, resetOrgFixtures } from '../helpers/database.ts';
import { insertLegacyButton } from '../helpers/legacy_buttons.ts';

interface FormButtonConfigBody {
  action?: string | null;
  buttonId: number;
  key?: string;
  label: string;
  icon: string;
  visible: boolean;
  sort: number;
  position?: string;
  buttonStyle?: string;
  events?: Record<string, string>;
}

interface FormItemBody {
  id: number;
  name: string;
  buttons: FormButtonConfigBody[];
}

interface ButtonItemBody {
  id: number;
  name: string;
  code: string;
  type: string;
}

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
  'form_def',
  'view_def',
  'dashboard_def',
]);

const FIELDS = [
  { name: 'title', label: '标题', type: 'input', required: true },
  { name: 'note', label: '备注', type: 'textarea' },
];

describe('表单按钮配置（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;
  let catalog: ButtonItemBody[];

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
    const res = await withAuth(app.httpRequest().get('/api/buttons/catalog'));
    expect(res.status).toBe(200);
    catalog = (res.body.data as { buttons: ButtonItemBody[] }).buttons;
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  beforeEach(async () => {
    await dropBusinessTables(METADATA_TABLES);
    await resetOrgFixtures();
    await queryRows('DELETE FROM form_def');
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T): T {
    return request.set('Authorization', `Bearer ${adminToken}`);
  }

  function catalogId(code: string): number {
    const button = catalog.find((item) => item.code === code);
    if (!button) throw new Error(`builtin button not found: ${code}`);
    return button.id;
  }

  async function createForm(payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post('/api/forms')).send({ name: '按钮配置单', fields: FIELDS, ...payload });
  }

  test('默认按钮配置：未配置时返回提交/保存/保存草稿（引用按钮目录）', async () => {
    const res = await createForm({});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const buttons = (res.body.data as FormItemBody).buttons;
    expect(buttons.map((item) => item.buttonId)).toEqual([
      catalogId('action:submit'),
      catalogId('action:save'),
      catalogId('action:saveDraft'),
    ]);
    expect(buttons.map((item) => item.sort)).toEqual([10, 20, 30]);
    expect(buttons.every((item) => item.label === '' && item.icon === '' && item.visible === true)).toBe(true);
  });

  test('保存/更新/重置表单按钮配置：本地改名/图标/显隐/排序，省略保留，null 恢复默认', async () => {
    const customId = await insertLegacyButton({
      name: '打印',
      code: 'order:print',
      icon: 'Printer',
      category: 'form',
      position: 'formFooter',
      visible: true,
      type: 'custom',
      script: 'api.message("打印");',
      sort: 25,
    });
    const saveId = catalogId('action:save');
    const submitId = catalogId('action:submit');

    const created = await createForm({
      buttons: [
        { buttonId: customId, label: ' 打印单据 ', icon: ' Printer ', visible: false, sort: 5 },
        { buttonId: saveId, label: '', icon: '', visible: true, sort: 20 },
      ],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const createdButtons = (created.body.data as FormItemBody).buttons;
    // 旧目录自定义按钮引用自动转换为内联自定义按钮（原 script 包装为 click 事件函数）
    expect(createdButtons[0]).toMatchObject({
      action: null,
      buttonId: 0,
      key: 'order_print',
      label: '打印单据',
      icon: 'Printer',
      visible: false,
      sort: 5,
      position: 'formFooter',
      buttonStyle: 'default',
    });
    expect(createdButtons[0].events?.click).toContain('function onClick($inject)');
    expect(createdButtons[0].events?.click).toContain('api.message("打印");');
    expect(createdButtons[1]).toEqual({ buttonId: saveId, label: '', icon: '', visible: true, sort: 20 });

    // 更新：省略 buttons 保留原配置
    const renamed = await withAuth(app.httpRequest().put(`/api/forms/${(created.body.data as FormItemBody).id}`)).send({
      name: '按钮配置单改',
    });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect((renamed.body.data as FormItemBody).buttons).toEqual(createdButtons);

    // 更新：替换配置（缺省 sort 按顺序补齐）
    const replaced = await withAuth(app.httpRequest().put(`/api/forms/${(created.body.data as FormItemBody).id}`)).send(
      {
        buttons: [{ buttonId: submitId }],
      },
    );
    expect(replaced.status, JSON.stringify(replaced.body)).toBe(200);
    expect((replaced.body.data as FormItemBody).buttons).toEqual([
      { buttonId: submitId, label: '', icon: '', visible: true, sort: 10 },
    ]);

    // buttons: null → 恢复默认配置（提交/保存/保存草稿）
    const reset = await withAuth(app.httpRequest().put(`/api/forms/${(created.body.data as FormItemBody).id}`)).send({
      buttons: null,
    });
    expect(reset.status, JSON.stringify(reset.body)).toBe(200);
    expect((reset.body.data as FormItemBody).buttons.map((item) => item.buttonId)).toEqual([
      catalogId('action:submit'),
      catalogId('action:save'),
      catalogId('action:saveDraft'),
    ]);
  });

  test('按钮配置校验：非数组/不存在按钮/重复/非法文本与显隐/排序返回 400', async () => {
    const saveId = catalogId('action:save');
    const cases: Array<[unknown, string]> = [
      ['not-array', '应为数组'],
      [[null], '格式错误'],
      [[{ buttonId: 'abc' }], '有效的按钮 ID'],
      [[{ buttonId: 999999 }], '不存在的按钮'],
      [[{ buttonId: saveId }, { buttonId: saveId }], '重复'],
      [[{ buttonId: saveId, label: 123 }], '必须是字符串'],
      [[{ buttonId: saveId, label: '长'.repeat(65) }], '不能超过 64 个字符'],
      [[{ buttonId: saveId, icon: 5 }], '必须是字符串'],
      [[{ buttonId: saveId, visible: 'yes' }], '显隐必须为布尔值'],
      [[{ buttonId: saveId, sort: 'first' }], '排序必须为整数'],
      [[{ buttonId: saveId, sort: 1.5 }], '排序必须为整数'],
    ];
    for (const [buttons, expectedText] of cases) {
      const res = await createForm({ buttons });
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(String(res.body.message)).toContain(expectedText);
    }

    // 更新时非法配置同样拒绝，且原配置保持不变
    const ok = await createForm({ buttons: [{ buttonId: saveId, label: '保存单据', visible: true, sort: 10 }] });
    expect(ok.status).toBe(200);
    const formId = (ok.body.data as FormItemBody).id;
    const badUpdate = await withAuth(app.httpRequest().put(`/api/forms/${formId}`)).send({
      buttons: [{ buttonId: 999999 }],
    });
    expect(badUpdate.status).toBe(400);
    const detail = await withAuth(app.httpRequest().get(`/api/forms/${formId}`));
    expect((detail.body.data as FormItemBody).buttons).toEqual([
      { buttonId: saveId, label: '保存单据', icon: '', visible: true, sort: 10 },
    ]);
  });
});
