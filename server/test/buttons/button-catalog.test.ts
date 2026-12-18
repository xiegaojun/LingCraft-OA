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
    const res = await app
      .httpRequest()
      .get('/api/buttons?pageSize=100')
      .set('Authorization', `Bearer ${adminToken}`);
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
    expect(byName.get('删除')).toMatchObject({ code: 'action:delete', icon: 'Delete', category: 'view', position: 'row' });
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
    expect(byName.get('保存')).toMatchObject({ code: 'action:save', icon: 'Check', category: 'form', position: 'formFooter' });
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
});
