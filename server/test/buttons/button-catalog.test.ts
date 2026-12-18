import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp } from '../helpers/database.ts';

interface ButtonItemBody {
  id: number;
  menuId: number | null;
  menuName: string;
  name: string;
  code: string;
  isDefault: boolean;
  icon: string;
  category: string;
  position: string;
  visible: boolean;
  type: string;
  builtin: boolean;
  script: string | null;
  sort: number;
}

const BUILTIN_BUTTON_NAMES = [
  '新增',
  '编辑',
  '删除',
  '查看',
  '导入',
  '导出',
  '导入模板',
  '保存',
  '保存草稿',
  '提交',
  '同意',
  '驳回',
  '转交',
  '撤回',
  '重新提交',
  '批量删除',
];

describe('按钮定义目录：启动种子内置标准按钮（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  async function listAllButtons(): Promise<ButtonItemBody[]> {
    const res = await app.httpRequest().get('/api/buttons?pageSize=100').set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    return (res.body.data as { list: ButtonItemBody[] }).list;
  }

  test('空库启动种子 16 个内置标准按钮：默认图标/所属/位置/是否显示/类型/排序完整', async () => {
    const buttons = await listAllButtons();
    expect(buttons).toHaveLength(16);
    expect(buttons.map((button) => button.name)).toEqual(BUILTIN_BUTTON_NAMES);
    expect(new Set(buttons.map((button) => button.code)).size).toBe(16);

    const byName = new Map(buttons.map((button) => [button.name, button]));
    expect(byName.get('新增')).toMatchObject({
      name: '新增',
      code: 'action:add',
      icon: 'Plus',
      category: 'view',
      position: 'toolbar',
      visible: true,
      type: 'standard',
      builtin: true,
      script: null,
      menuId: null,
      menuName: '',
      isDefault: false,
    });
    expect(byName.get('编辑')).toMatchObject({ code: 'action:edit', icon: 'Edit', category: 'view', position: 'row' });
    expect(byName.get('删除')).toMatchObject({
      code: 'action:delete',
      icon: 'Delete',
      category: 'view',
      position: 'row',
    });
    expect(byName.get('查看')).toMatchObject({ code: 'action:view', icon: 'View', category: 'view', position: 'row' });
    expect(byName.get('导入')).toMatchObject({
      code: 'action:import',
      icon: 'Upload',
      category: 'view',
      position: 'toolbar',
    });
    expect(byName.get('导出')).toMatchObject({
      code: 'action:export',
      icon: 'Download',
      category: 'view',
      position: 'toolbar',
    });
    expect(byName.get('导入模板')).toMatchObject({
      code: 'action:importTemplate',
      icon: 'Document',
      category: 'view',
      position: 'toolbar',
    });
    expect(byName.get('保存')).toMatchObject({
      code: 'action:save',
      icon: 'Check',
      category: 'form',
      position: 'formFooter',
    });
    expect(byName.get('保存草稿')).toMatchObject({
      code: 'action:saveDraft',
      category: 'form',
      position: 'formFooter',
    });
    expect(byName.get('提交')).toMatchObject({
      code: 'action:submit',
      icon: 'Promotion',
      category: 'form',
      position: 'formFooter',
    });
    for (const name of ['同意', '驳回', '转交', '撤回', '重新提交']) {
      const button = byName.get(name)!;
      expect(button).toMatchObject({ category: 'flow', position: 'flowAction', type: 'standard', builtin: true });
      expect(button.icon).toBeTruthy();
    }
    expect(byName.get('批量删除')).toMatchObject({
      code: 'action:batchDelete',
      category: 'view',
      position: 'toolbar',
      type: 'standard',
      builtin: true,
    });

    // 所有内置按钮字段完整、排序值递增（同值按 id 升序展示）
    const sorts = buttons.map((button) => button.sort);
    expect([...sorts].sort((a, b) => a - b)).toEqual(sorts);
    for (const button of buttons) {
      expect(button).toMatchObject({ visible: true, type: 'standard', builtin: true, script: null });
      expect(button.icon).toBeTruthy();
      expect(['form', 'view', 'flow', 'menu']).toContain(button.category);
      expect(['toolbar', 'row', 'formFooter', 'formInline', 'flowAction']).toContain(button.position);
    }
  });

  test('内置按钮可按名称/权限码搜索', async () => {
    const byName = await app
      .httpRequest()
      .get(`/api/buttons?pageSize=100&keyword=${encodeURIComponent('导入')}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(byName.status).toBe(200);
    expect((byName.body.data as { list: ButtonItemBody[] }).list.map((button) => button.name)).toEqual([
      '导入',
      '导入模板',
    ]);

    const byCode = await app
      .httpRequest()
      .get('/api/buttons?pageSize=100&keyword=ACTION%3AAPPROVE')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(byCode.status).toBe(200);
    expect((byCode.body.data as { list: ButtonItemBody[] }).list.map((button) => button.code)).toEqual([
      'action:approve',
    ]);
  });

  describe('自定义按钮 CRUD、新字段校验与脚本语法校验', () => {
    function withAuth<T extends { set(field: string, value: string): T }>(request: T): T {
      return request.set('Authorization', `Bearer ${adminToken}`);
    }

    async function createButton(payload: Record<string, unknown>) {
      return withAuth(app.httpRequest().post('/api/buttons')).send(payload);
    }

    async function updateButton(id: number, payload: Record<string, unknown>) {
      return withAuth(app.httpRequest().put(`/api/buttons/${id}`)).send(payload);
    }

    async function deleteButton(id: number) {
      return withAuth(app.httpRequest().delete(`/api/buttons/${id}`));
    }

    async function findButtonByCode(code: string): Promise<ButtonItemBody | undefined> {
      return (await listAllButtons()).find((button) => button.code === code);
    }

    test('新增全局自定义按钮（不归属菜单）：新字段保存并回显，列表展示完整', async () => {
      const created = await createButton({
        name: '打印',
        code: 'order:print',
        icon: 'Printer',
        category: 'view',
        position: 'row',
        visible: false,
        type: 'custom',
        script: 'api.notify("打印", ctx);',
        sort: 25,
      });
      expect(created.status).toBe(200);
      expect(created.body.code).toBe(0);
      expect(created.body.data).toMatchObject({
        name: '打印',
        code: 'order:print',
        icon: 'Printer',
        category: 'view',
        position: 'row',
        visible: false,
        type: 'custom',
        builtin: false,
        script: 'api.notify("打印", ctx);',
        sort: 25,
        menuId: null,
        menuName: '',
        isDefault: false,
      });
      const id = created.body.data.id as number;

      const listed = await findButtonByCode('order:print');
      expect(listed).toMatchObject({
        id,
        name: '打印',
        icon: 'Printer',
        category: 'view',
        position: 'row',
        visible: false,
        type: 'custom',
        builtin: false,
        script: 'api.notify("打印", ctx);',
        sort: 25,
      });

      const removed = await deleteButton(id);
      expect(removed.status).toBe(200);
      expect(await findButtonByCode('order:print')).toBeUndefined();
    });

    test('编辑自定义按钮：名称/权限码/所属/位置/图标/是否显示/脚本/排序均可修改并回显', async () => {
      const created = await createButton({
        name: '打印',
        code: 'order:print',
        icon: 'Printer',
        category: 'view',
        position: 'row',
        visible: true,
        type: 'custom',
        script: 'api.log(ctx);',
        sort: 25,
      });
      expect(created.status).toBe(200);
      const id = created.body.data.id as number;

      const updated = await updateButton(id, {
        name: '批量打印',
        code: 'order:batchPrint',
        icon: 'Tickets',
        category: 'flow',
        position: 'flowAction',
        visible: false,
        type: 'custom',
        script: 'if (ctx.ok) { api.done(); }',
        sort: 99,
      });
      expect(updated.status).toBe(200);
      expect(updated.body.data).toMatchObject({
        id,
        name: '批量打印',
        code: 'order:batchPrint',
        icon: 'Tickets',
        category: 'flow',
        position: 'flowAction',
        visible: false,
        type: 'custom',
        builtin: false,
        script: 'if (ctx.ok) { api.done(); }',
        sort: 99,
      });
      expect(await findButtonByCode('order:print')).toBeUndefined();
      expect(await findButtonByCode('order:batchPrint')).toMatchObject({ id, name: '批量打印', visible: false });

      // 清空脚本（空串归一为 null）
      const cleared = await updateButton(id, { script: '   ' });
      expect(cleared.status).toBe(200);
      expect(cleared.body.data.script).toBeNull();

      await deleteButton(id);
    });

    test('权限码校验：自定义按钮必填 <模块>:<动作> 且全系统唯一（含内置按钮占用）', async () => {
      const cases: Array<{ payload: Record<string, unknown>; message: string }> = [
        { payload: { name: '打印', type: 'custom' }, message: '请输入权限码' },
        { payload: { name: '打印', code: '  ', type: 'custom' }, message: '请输入权限码' },
        {
          payload: { name: '打印', code: 'print', type: 'custom' },
          message: '权限码格式应为 <模块>:<动作>，仅可包含字母、数字、下划线、中划线与冒号',
        },
        {
          payload: { name: '打印', code: 'order:', type: 'custom' },
          message: '权限码格式应为 <模块>:<动作>，仅可包含字母、数字、下划线、中划线与冒号',
        },
        {
          payload: { name: '打印', code: 'order: print', type: 'custom' },
          message: '权限码格式应为 <模块>:<动作>，仅可包含字母、数字、下划线、中划线与冒号',
        },
        {
          payload: { name: '打印', code: `${'a'.repeat(123)}:print`, type: 'custom' },
          message: '权限码不能超过 128 个字符',
        },
        { payload: { name: '打印', code: 'action:add', type: 'custom' }, message: '权限码「action:add」已存在' },
      ];
      for (const { payload, message } of cases) {
        const res = await createButton(payload);
        expect(res.status, JSON.stringify(payload)).toBe(400);
        expect(res.body.code).toBe(400);
        expect(res.body.data).toBeNull();
        expect(res.body.message, JSON.stringify(payload)).toBe(message);
      }
      expect(await findButtonByCode('print')).toBeUndefined();

      const first = await createButton({ name: '打印', code: 'order:print', type: 'custom' });
      expect(first.status).toBe(200);
      const second = await createButton({ name: '打印2', code: 'order:print2', type: 'custom' });
      expect(second.status).toBe(200);

      const duplicate = await createButton({ name: '重复', code: 'order:print', type: 'custom' });
      expect(duplicate.status).toBe(400);
      expect(duplicate.body.message).toBe('权限码「order:print」已存在');

      // 编辑为他人已占用的权限码：拒绝且原值不变
      const conflict = await updateButton(second.body.data.id as number, { code: 'order:print' });
      expect(conflict.status).toBe(400);
      expect(conflict.body.message).toBe('权限码「order:print」已存在');
      expect((await findButtonByCode('order:print2'))?.id).toBe(second.body.data.id);

      await deleteButton(first.body.data.id as number);
      await deleteButton(second.body.data.id as number);
    });

    test('脚本语法校验：仅自定义可填；语法错误 400 拒绝并保留原值；合法脚本保存成功', async () => {
      const standardWithScript = await createButton({
        name: '标准带脚本',
        code: 'order:std',
        type: 'standard',
        script: 'api.log(1);',
      });
      expect(standardWithScript.status).toBe(400);
      expect(standardWithScript.body.message).toBe('仅自定义按钮可配置脚本');

      for (const script of ['function (', 'const = ;', 'if (ctx) {', 'api.run(;']) {
        const res = await createButton({ name: '坏脚本', code: 'order:badScript', type: 'custom', script });
        expect(res.status, script).toBe(400);
        expect(res.body.message, script).toContain('自定义按钮脚本语法错误');
      }

      const created = await createButton({
        name: '好脚本',
        code: 'order:goodScript',
        type: 'custom',
        script: 'api.submit(ctx);',
      });
      expect(created.status).toBe(200);
      expect(created.body.data.script).toBe('api.submit(ctx);');
      const id = created.body.data.id as number;

      // 编辑：语法错误被拒且不覆盖原脚本
      const badUpdate = await updateButton(id, { script: 'return (;' });
      expect(badUpdate.status).toBe(400);
      expect(badUpdate.body.message).toContain('自定义按钮脚本语法错误');
      expect((await findButtonByCode('order:goodScript'))?.script).toBe('api.submit(ctx);');

      // 编辑为标准类型时不可带脚本，且原脚本被清空
      const toStandard = await updateButton(id, { type: 'standard' });
      expect(toStandard.status).toBe(200);
      expect(toStandard.body.data).toMatchObject({ type: 'standard', script: null });
      const standardScript = await updateButton(id, { script: 'api.log(1);' });
      expect(standardScript.status).toBe(400);
      expect(standardScript.body.message).toBe('仅自定义按钮可配置脚本');

      await deleteButton(id);
    });

    test('目录字段校验：所属/位置/类型/是否显示/图标/排序非法值返回 400 明确提示', async () => {
      const cases: Array<{ payload: Record<string, unknown>; message: string }> = [
        { payload: { category: 'unknown' }, message: '不支持的按钮所属' },
        { payload: { position: 'sidebar' }, message: '不支持的按钮位置' },
        { payload: { type: 'magic' }, message: '不支持的按钮类型' },
        { payload: { visible: 'yes' }, message: '是否显示必须是布尔值' },
        { payload: { icon: 'NoSuchIcon' }, message: '不存在的 Element 图标：NoSuchIcon' },
        { payload: { sort: '10' }, message: '排序必须是整数' },
        { payload: { sort: 1.5 }, message: '排序必须是整数' },
      ];
      for (const { payload, message } of cases) {
        const res = await createButton({ name: '校验按钮', code: 'order:validate', type: 'custom', ...payload });
        expect(res.status, JSON.stringify(payload)).toBe(400);
        expect(res.body.message, JSON.stringify(payload)).toBe(message);
      }
      expect(await findButtonByCode('order:validate')).toBeUndefined();
    });

    test('内置标准按钮保护：不可删除（单个/批量整批原子），仅可改名/图标/是否显示/位置', async () => {
      const addButton = (await findButtonByCode('action:add'))!;
      expect(addButton).toMatchObject({ builtin: true, type: 'standard' });

      // 单个删除与批量删除均拒绝
      const single = await deleteButton(addButton.id);
      expect(single.status).toBe(400);
      expect(single.body).toEqual({ code: 400, message: '内置按钮「新增」不可删除', data: null });

      const custom = await createButton({ name: '临时按钮', code: 'order:temp', type: 'custom' });
      expect(custom.status).toBe(200);
      const customId = custom.body.data.id as number;
      const batch = await withAuth(app.httpRequest().post('/api/buttons/batch-delete')).send({
        ids: [customId, addButton.id],
      });
      expect(batch.status).toBe(400);
      expect(batch.body).toEqual({ code: 400, message: '内置按钮「新增」不可删除', data: null });
      expect(await findButtonByCode('order:temp')).toBeTruthy();
      await deleteButton(customId);

      // 不可改动作语义（权限码/类型/所属/排序）
      const codeChange = await updateButton(addButton.id, { code: 'action:add2' });
      expect(codeChange.status).toBe(400);
      expect(codeChange.body.message).toBe('内置标准按钮不可修改权限码');
      const typeChange = await updateButton(addButton.id, { type: 'custom' });
      expect(typeChange.status).toBe(400);
      expect(typeChange.body.message).toBe('内置标准按钮不可修改按钮类型');
      const categoryChange = await updateButton(addButton.id, { category: 'form' });
      expect(categoryChange.status).toBe(400);
      expect(categoryChange.body.message).toBe('内置标准按钮不可修改所属');
      const sortChange = await updateButton(addButton.id, { sort: 999 });
      expect(sortChange.status).toBe(400);
      expect(sortChange.body.message).toBe('内置标准按钮仅可修改名称、图标、是否显示与位置');
      const scriptChange = await updateButton(addButton.id, { script: 'api.log(1);' });
      expect(scriptChange.status).toBe(400);
      expect(scriptChange.body.message).toBe('仅自定义按钮可配置脚本');

      // 允许改名/图标/是否显示/位置（附带未变化的权限码/类型/所属/排序同样接受）
      const allowed = await updateButton(addButton.id, {
        name: '新增副本',
        icon: 'FolderAdd',
        visible: false,
        position: 'formInline',
        code: 'action:add',
        type: 'standard',
        category: 'view',
        sort: addButton.sort,
      });
      expect(allowed.status).toBe(200);
      expect(allowed.body.data).toMatchObject({
        id: addButton.id,
        name: '新增副本',
        icon: 'FolderAdd',
        visible: false,
        position: 'formInline',
        code: 'action:add',
        type: 'standard',
        category: 'view',
        builtin: true,
      });

      // 还原内置按钮以免影响后续用例
      const restored = await updateButton(addButton.id, {
        name: '新增',
        icon: 'Plus',
        visible: true,
        position: 'toolbar',
      });
      expect(restored.status).toBe(200);
      expect(restored.body.data).toMatchObject({ name: '新增', icon: 'Plus', visible: true, position: 'toolbar' });
    });
  });
});
