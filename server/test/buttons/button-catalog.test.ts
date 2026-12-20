import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp } from '../helpers/database.ts';
import { insertLegacyButton } from '../helpers/legacy_buttons.ts';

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

describe('旧按钮目录只读兼容：内置标准按钮种子与只读查询（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T): T {
    return request.set('Authorization', `Bearer ${adminToken}`);
  }

  async function listAllButtons(): Promise<ButtonItemBody[]> {
    const res = await withAuth(app.httpRequest().get('/api/buttons?pageSize=100'));
    expect(res.status).toBe(200);
    return (res.body.data as { list: ButtonItemBody[] }).list;
  }

  test('空库启动种子 16 个内置标准按钮：默认图标/所属/位置/是否显示/类型/排序完整；内置应用专属按钮定义不出现在旧目录', async () => {
    const buttons = await listAllButtons();
    expect(buttons).toHaveLength(16);
    expect(buttons.map((button) => button.name)).toEqual(BUILTIN_BUTTON_NAMES);
    expect(new Set(buttons.map((button) => button.code)).size).toBe(16);
    // 内置应用固定按钮独有定义（app:<动作键>）不在旧按钮目录对外返回
    expect(buttons.some((button) => button.code.startsWith('app:'))).toBe(false);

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

  test('内置按钮可按名称/权限码搜索；旧按钮目录列表与目录接口仅需登录只读可用', async () => {
    const byName = await withAuth(
      app.httpRequest().get(`/api/buttons?pageSize=100&keyword=${encodeURIComponent('导入')}`),
    );
    expect(byName.status).toBe(200);
    expect((byName.body.data as { list: ButtonItemBody[] }).list.map((button) => button.name)).toEqual([
      '导入',
      '导入模板',
    ]);

    const byCode = await withAuth(app.httpRequest().get('/api/buttons?pageSize=100&keyword=ACTION%3AAPPROVE'));
    expect(byCode.status).toBe(200);
    expect((byCode.body.data as { list: ButtonItemBody[] }).list.map((button) => button.code)).toEqual([
      'action:approve',
    ]);

    // 旧目录只读兼容：仅需登录即可读取目录与列表（不再要求已移除的按钮管理菜单权限）
    const catalog = await withAuth(app.httpRequest().get('/api/buttons/catalog'));
    expect(catalog.status).toBe(200);
    const catalogCodes = (catalog.body.data as { buttons: ButtonItemBody[] }).buttons.map((button) => button.code);
    expect(catalogCodes).toEqual(expect.arrayContaining(['action:add', 'action:submit', 'action:importTemplate']));
    expect(catalogCodes.some((code) => code.startsWith('app:'))).toBe(false);
  });

  test('旧按钮目录数据只读兼容：历史自定义按钮仍可读取并参与按钮目录，但不再提供新增/编辑/删除/候选项管理接口', async () => {
    const legacyId = await insertLegacyButton({
      name: '打印',
      code: 'order:print',
      type: 'custom',
      category: 'view',
      position: 'toolbar',
      icon: 'Printer',
      visible: true,
      script: 'api.message("print");',
      sort: 900,
    });
    const buttons = await listAllButtons();
    const legacy = buttons.find((button) => button.id === legacyId)!;
    expect(legacy).toMatchObject({
      name: '打印',
      code: 'order:print',
      type: 'custom',
      builtin: false,
      script: 'api.message("print");',
    });
    const catalog = await withAuth(app.httpRequest().get('/api/buttons/catalog'));
    expect(catalog.status).toBe(200);
    expect(
      (catalog.body.data as { buttons: ButtonItemBody[] }).buttons.some(
        (button) => button.code === 'order:print' && button.icon === 'Printer',
      ),
    ).toBe(true);

    // 按钮管理写接口与候选项接口已随按钮管理应用移除
    const createRes = await withAuth(app.httpRequest().post('/api/buttons')).send({
      name: '新按钮',
      code: 'order:new',
      type: 'custom',
    });
    expect(createRes.status).toBe(404);
    const updateRes = await withAuth(app.httpRequest().put(`/api/buttons/${legacyId}`)).send({ name: '改名' });
    expect(updateRes.status).toBe(404);
    const deleteRes = await withAuth(app.httpRequest().delete(`/api/buttons/${legacyId}`));
    expect(deleteRes.status).toBe(404);
    const batchRes = await withAuth(app.httpRequest().post('/api/buttons/batch-delete')).send({ ids: [legacyId] });
    expect(batchRes.status).toBe(404);
    const optionsRes = await withAuth(app.httpRequest().get('/api/buttons/options'));
    expect(optionsRes.status).toBe(404);

    // 旧数据未被删除，仍可读取
    const after = await listAllButtons();
    expect(after.some((button) => button.id === legacyId && button.name === '打印')).toBe(true);
  });
});
