import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, queryRows, resetOrgFixtures } from '../helpers/database.ts';

interface FormFieldBody {
  name: string;
  label: string;
  type: string;
  required: boolean;
  defaultValue: unknown;
  options: Array<{ label: string; value: string }>;
  serialPrefix?: string;
  tableConfig?: Record<string, unknown>;
  rowConfig?: Record<string, unknown>;
  multiple?: boolean;
  subFields?: Array<{ name: string; label: string; type: string; required: boolean }>;
  nestedSubFields?: Array<{ name: string; label: string; type: string; required: boolean }>;
}

interface FormItemBody {
  id: number;
  name: string;
  tableName: string;
  fields: FormFieldBody[];
  layout: Array<Record<string, unknown>>;
}

interface RecordBody {
  id: number;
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

async function dropBusinessTables(): Promise<void> {
  const tables = await queryRows<Record<string, string>>('SHOW TABLES');
  for (const row of tables) {
    const name = String(Object.values(row)[0]);
    if (!METADATA_TABLES.has(name)) {
      await queryRows(`DROP TABLE IF EXISTS \`${name.replace(/`/g, '``')}\``);
    }
  }
}

describe('Pro 复刻（二A）：高级字段与布局节点（Seam A）', () => {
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
    await dropBusinessTables();
    await resetOrgFixtures();
    await queryRows('DELETE FROM form_def');
    await queryRows('DELETE FROM view_def');
  });

  function withAuth<T extends { set(field: string, value: string): T }>(request: T): T {
    return request.set('Authorization', `Bearer ${adminToken}`);
  }

  async function createForm(payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().post('/api/forms')).send(payload);
  }

  async function createFormOk(payload: Record<string, unknown>): Promise<FormItemBody> {
    const res = await createForm(payload);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as FormItemBody;
  }

  function recordRequest(method: 'post' | 'put', url: string) {
    return withAuth(app.httpRequest()[method](url)).set('X-Menu-Id', '1');
  }

  async function createRecord(formId: number, payload: Record<string, unknown>) {
    return recordRequest('post', `/api/forms/${formId}/records`).send(payload);
  }

  async function getRecord(formId: number, recordId: number) {
    const res = await withAuth(app.httpRequest().get(`/api/forms/${formId}/records/${recordId}`));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as RecordBody;
  }

  test('高级字段元数据：elMention/elSegmented/fcId/fcCity/FcTdtMapPicker 保存规范化 + fcValue 展示布局节点', async () => {
    const form = await createFormOk({
      name: '高级字段单',
      fields: [
        {
          name: 'remark',
          label: '提醒',
          type: 'mention',
          options: [
            { label: '张三', value: 'zhangsan' },
            { label: '李四', value: 'lisi' },
          ],
        },
        {
          name: 'priority',
          label: '优先级',
          type: 'segmented',
          required: true,
          options: [
            { label: '低', value: 'low' },
            { label: '中', value: 'mid' },
            { label: '高', value: 'high' },
          ],
        },
        { name: 'biz_no', label: '业务编号', type: 'autoId', serialPrefix: 'NO' },
        { name: 'region', label: '所在地区', type: 'city' },
        { name: 'location', label: '地图选点', type: 'tdtMap' },
        { name: 'note', label: '说明', type: 'input' },
      ],
      layout: [
        { type: 'field', name: 'remark' },
        { type: 'field', name: 'priority' },
        { type: 'field', name: 'biz_no' },
        { type: 'field', name: 'region' },
        { type: 'field', name: 'location' },
        { type: 'field', name: 'note' },
        { type: 'value', label: '优先级展示', target: 'priority' },
        { type: 'value', label: '空展示' },
      ],
    });
    const fieldOf = (name: string): FormFieldBody => form.fields.find((field) => field.name === name)!;
    expect(fieldOf('remark')).toMatchObject({ type: 'mention', options: [{ label: '张三', value: 'zhangsan' }, { label: '李四', value: 'lisi' }] });
    expect(fieldOf('priority')).toMatchObject({
      type: 'segmented',
      required: true,
      options: [
        { label: '低', value: 'low' },
        { label: '中', value: 'mid' },
        { label: '高', value: 'high' },
      ],
    });
    expect(fieldOf('biz_no')).toMatchObject({ type: 'autoId', serialPrefix: 'NO' });
    expect(fieldOf('region')).toMatchObject({ type: 'city', options: [] });
    expect(fieldOf('location')).toMatchObject({ type: 'tdtMap', options: [] });
    expect(form.layout.slice(-2)).toEqual([
      { type: 'value', label: '优先级展示', target: 'priority' },
      { type: 'value', label: '空展示', target: '' },
    ]);

    // 合法记录：值规范化并回显
    const created = await createRecord(form.id, {
      remark: '@张三 请尽快处理',
      priority: 'high',
      biz_no: 'NO-20261220-0001',
      region: ['110000', '110100', '110101'],
      location: { lng: 116.397, lat: 39.909, address: '北京市东城区' },
      note: '备注',
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const saved = created.body.data as RecordBody;
    expect(saved).toMatchObject({
      remark: '@张三 请尽快处理',
      priority: 'high',
      biz_no: 'NO-20261220-0001',
      region: ['110000', '110100', '110101'],
      location: { lng: 116.397, lat: 39.909, address: '北京市东城区' },
    });
    const fetched = await getRecord(form.id, saved.id);
    expect(fetched).toMatchObject({
      remark: '@张三 请尽快处理',
      priority: 'high',
      biz_no: 'NO-20261220-0001',
      region: ['110000', '110100', '110101'],
      location: { lng: 116.397, lat: 39.909, address: '北京市东城区' },
    });

    // 校验失败：分段值不在选项 / 地区格式 / 选点坐标越界 / 编号超长 / mention 非字符串
    const badCases: Array<[string, Record<string, unknown>, string]> = [
      ['segmented', { priority: 'urgent' }, '不在可选项'],
      ['city', { priority: 'low', region: ['110000', '1101'] }, '省市区'],
      ['city-level', { priority: 'low', region: ['110000', '110100', '110101', '110102'] }, '省市区'],
      ['tdtMap', { priority: 'low', location: { lng: 200, lat: 30 } }, '经纬度'],
      ['tdtMap-shape', { priority: 'low', location: [116, 39] }, '经纬度'],
      ['autoId', { priority: 'low', biz_no: 'X'.repeat(65) }, '不能超过'],
      ['mention', { priority: 'low', remark: 123 }, '必须是字符串'],
      ['required', { priority: '', remark: 'hi' }, '必填'],
    ];
    for (const [label, payload, message] of badCases) {
      const res = await createRecord(form.id, payload);
      expect(res.status, `${label}: ${JSON.stringify(res.body)}`).toBe(400);
      expect(String(res.body.message), label).toContain(message);
    }
  });

  test('高级字段配置非法与布局节点校验：选项缺失/展示节点引用不存在字段/分步与弹层节点结构', async () => {
    const baseFields = [{ name: 'title', label: '标题', type: 'input' }];
    const invalidPayloads: Array<[string, Record<string, unknown>, string]> = [
      [
        'segmented 无选项',
        { name: 's1', fields: [{ name: 'seg', label: '分段', type: 'segmented' }], layout: [{ type: 'field', name: 'seg' }] },
        '至少需要一个选项',
      ],
      [
        'value 引用不存在字段',
        { name: 's2', fields: baseFields, layout: [{ type: 'field', name: 'title' }, { type: 'value', label: '展示', target: 'missing' }] },
        '不存在的字段',
      ],
      [
        'steps 空步骤',
        { name: 's3', fields: baseFields, layout: [{ type: 'field', name: 'title' }, { type: 'steps', steps: [] }] },
        '至少需要一个步骤',
      ],
      [
        'steps 缺字段引用',
        { name: 's4', fields: baseFields, layout: [{ type: 'steps', steps: [{ title: '第一步', children: [] }] }] },
        '布局缺少字段',
      ],
      [
        'dialog 标题非法',
        { name: 's5', fields: baseFields, layout: [{ type: 'field', name: 'title' }, { type: 'dialog', title: 123, children: [] }] },
        '标题',
      ],
    ];
    for (const [label, payload, message] of invalidPayloads) {
      const res = await createForm(payload);
      expect(res.status, `${label}: ${JSON.stringify(res.body)}`).toBe(400);
      expect(String(res.body.message), label).toContain(message);
    }

    // 分步 / 弹窗 / 抽屉布局节点：字段可放在容器内并被引用，保存规范化
    const form = await createFormOk({
      name: '容器布局单',
      fields: [
        { name: 'title', label: '标题', type: 'input' },
        { name: 'content', label: '内容', type: 'textarea' },
        { name: 'extra', label: '补充', type: 'input' },
      ],
      layout: [
        {
          type: 'steps',
          steps: [
            { title: ' 基本信息 ', children: [{ type: 'field', name: 'title' }] },
            { children: [{ type: 'field', name: 'content' }] },
          ],
        },
        { type: 'dialog', title: '补充信息', children: [{ type: 'field', name: 'extra' }] },
        { type: 'drawer', title: '', children: [] },
      ],
    });
    expect(form.layout).toEqual([
      {
        type: 'steps',
        steps: [
          { title: '基本信息', children: [{ type: 'field', name: 'title' }] },
          { title: '步骤2', children: [{ type: 'field', name: 'content' }] },
        ],
      },
      { type: 'dialog', title: '补充信息', children: [{ type: 'field', name: 'extra' }] },
      { type: 'drawer', title: '抽屉', children: [] },
    ]);
  });
});
