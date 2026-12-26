import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, dropBusinessTables, queryRows, resetOrgFixtures } from '../helpers/database.ts';

interface FormItemBody {
  id: number;
  name: string;
  draftEnabled: boolean;
  fields: Array<{ name: string; label: string; type: string; required: boolean }>;
}

interface RecordBody {
  id: number;
  flowStatus: string;
  flowInstanceId: number | null;
  [field: string]: unknown;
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

describe('草稿与合并保存提交配置（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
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

  async function createForm(payload: Record<string, unknown>): Promise<FormItemBody> {
    const res = await withAuth(app.httpRequest().post('/api/forms')).send(payload);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as FormItemBody;
  }

  const baseFields = [
    { name: 'title', label: '标题', type: 'input', required: true },
    { name: 'note', label: '备注', type: 'textarea' },
  ];

  test('表单设置默认开启草稿：更新可关闭/开启，未传时保留原值，mergeSaveSubmit 字段已移除', async () => {
    const created = await createForm({ name: '草稿开关单', fields: baseFields });
    expect(created.draftEnabled).toBe(true);
    expect('mergeSaveSubmit' in created).toBe(false);

    const disabled = await withAuth(app.httpRequest().put(`/api/forms/${created.id}`)).send({ draftEnabled: false });
    expect(disabled.status, JSON.stringify(disabled.body)).toBe(200);
    expect(disabled.body.data).toMatchObject({ draftEnabled: false });
    expect('mergeSaveSubmit' in disabled.body.data).toBe(false);

    const renamedWhenDisabled = await withAuth(app.httpRequest().put(`/api/forms/${created.id}`)).send({
      name: '草稿开关单改',
    });
    expect(renamedWhenDisabled.status, JSON.stringify(renamedWhenDisabled.body)).toBe(200);
    expect(renamedWhenDisabled.body.data).toMatchObject({ name: '草稿开关单改', draftEnabled: false });

    const enabled = await withAuth(app.httpRequest().put(`/api/forms/${created.id}`)).send({ draftEnabled: true });
    expect(enabled.status, JSON.stringify(enabled.body)).toBe(200);
    expect(enabled.body.data).toMatchObject({ draftEnabled: true });

    // 仅更新名称时草稿开关保持原值
    const renamed = await withAuth(app.httpRequest().put(`/api/forms/${created.id}`)).send({ name: '草稿开关单再改' });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect(renamed.body.data).toMatchObject({ name: '草稿开关单再改', draftEnabled: true });

    const detail = await withAuth(app.httpRequest().get(`/api/forms/${created.id}`));
    expect(detail.body.data).toMatchObject({ draftEnabled: true });
    expect('mergeSaveSubmit' in detail.body.data).toBe(false);
  });

  test('开关入参校验：非布尔值返回 400，创建时可直接关闭草稿，mergeSaveSubmit 不再参与解析', async () => {
    const bad = await withAuth(app.httpRequest().post('/api/forms')).send({
      name: '非法开关单',
      fields: baseFields,
      draftEnabled: 'yes',
    });
    expect(bad.status).toBe(400);

    // mergeSaveSubmit 已删除：即使传入也不生效、不返回
    const created = await createForm({
      name: '直接关闭单',
      fields: baseFields,
      draftEnabled: false,
      mergeSaveSubmit: true,
    });
    expect(created).toMatchObject({ draftEnabled: false });
    expect('mergeSaveSubmit' in created).toBe(false);

    const badUpdate = await withAuth(app.httpRequest().put(`/api/forms/${created.id}`)).send({ draftEnabled: 1 });
    expect(badUpdate.status).toBe(400);

    const enabled = await withAuth(app.httpRequest().put(`/api/forms/${created.id}`)).send({ draftEnabled: true });
    expect(enabled.status, JSON.stringify(enabled.body)).toBe(200);
    expect(enabled.body.data).toMatchObject({ draftEnabled: true });
    expect('mergeSaveSubmit' in enabled.body.data).toBe(false);
  });

  test('保存草稿跳过必填校验：draft 参数保存 flowStatus=none 记录并可再次回填继续编辑与提交', async () => {
    const form = await createForm({ name: '草稿保存单', fields: baseFields, draftEnabled: true });

    // 非草稿保存缺少必填 → 400
    const strict = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records`)).send({ note: '未填标题' });
    expect(strict.status).toBe(400);
    expect(String(strict.body.message)).toContain('标题');

    // 草稿保存：跳过必填校验，flow_status = none
    const draftRes = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records?draft=1`)).send({
      note: '草稿备注',
    });
    expect(draftRes.status, JSON.stringify(draftRes.body)).toBe(200);
    const draft = draftRes.body.data as RecordBody;
    expect(draft).toMatchObject({ flowStatus: 'none', flowInstanceId: null, title: null, note: '草稿备注' });

    // 再次读取可回填继续编辑
    const loaded = await withAuth(app.httpRequest().get(`/api/forms/${form.id}/records/${draft.id}`));
    expect(loaded.status).toBe(200);
    expect(loaded.body.data).toMatchObject({ title: null, note: '草稿备注', flowStatus: 'none' });

    // 草稿更新同样跳过必填校验
    const draftUpdate = await withAuth(app.httpRequest().put(`/api/forms/${form.id}/records/${draft.id}?draft=1`)).send(
      { title: '', note: '草稿备注2' },
    );
    expect(draftUpdate.status, JSON.stringify(draftUpdate.body)).toBe(200);
    expect(draftUpdate.body.data).toMatchObject({ title: null, note: '草稿备注2', flowStatus: 'none' });

    // 正式保存仍需必填校验
    const stillMissing = await withAuth(app.httpRequest().put(`/api/forms/${form.id}/records/${draft.id}`)).send({
      note: '正式提交备注',
    });
    expect(stillMissing.status).toBe(400);

    // 补齐必填后正式保存成功，记录仍为非审批状态
    const submitted = await withAuth(app.httpRequest().put(`/api/forms/${form.id}/records/${draft.id}`)).send({
      title: '补齐标题',
      note: '正式提交备注',
    });
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
    expect(submitted.body.data).toMatchObject({
      title: '补齐标题',
      note: '正式提交备注',
      flowStatus: 'none',
    });

    // draft=0 / 非法值按非草稿处理（仍做必填校验）
    const invalidDraft = await withAuth(app.httpRequest().post(`/api/forms/${form.id}/records?draft=0`)).send({});
    expect(invalidDraft.status).toBe(400);
  });
});
