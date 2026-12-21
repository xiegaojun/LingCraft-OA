import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, dropBusinessTables, queryRows, resetOrgFixtures } from '../helpers/database.ts';

interface FormItemBody {
  id: number;
  fields: Array<{ name: string; type: string }>;
  rule: Array<{ field?: string; props?: Record<string, unknown> }>;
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
  'serial_counter',
]);

describe('原生组件适配修复（G62-2，Seam A）', () => {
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

  test('颜色选择放宽为 #RGB/#RRGGBB/#RRGGBBAA 与 rgb()/rgba()，非法颜色仍 400', async () => {
    const created = await withAuth(app.httpRequest().post('/api/forms')).send({
      name: '颜色适配单',
      fields: [{ name: 'color', label: '颜色', type: 'colorPicker' }],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const formId = (created.body.data as FormItemBody).id;
    for (const value of ['#abc', '#112233', '#11223344', 'rgba(255, 255, 255, 0.5)', 'rgb(0,128,255)']) {
      const res = await withAuth(app.httpRequest().post(`/api/forms/${formId}/records`)).send({ color: value });
      expect(res.status, `${value}: ${JSON.stringify(res.body)}`).toBe(200);
    }
    for (const value of ['red', 'rgba(300, 0, 0, 1)', 'rgb(0,0)', '#12345']) {
      const res = await withAuth(app.httpRequest().post(`/api/forms/${formId}/records`)).send({ color: value });
      expect(res.status, value).toBe(400);
    }
  });

  test('日期区间/时间区间缺省值格式固定，数字精度（precision）限制 0-4', async () => {
    const created = await withAuth(app.httpRequest().post('/api/forms')).send({
      name: '日期精度单',
      rule: [
        { type: 'input', _fc_drag_tag: 'input', field: 'title', title: '标题' },
        { type: 'datePicker', _fc_drag_tag: 'dateRange', field: 'span', title: '区间' },
        { type: 'timePicker', _fc_drag_tag: 'timeRange', field: 'clock', title: '时间区间' },
        { type: 'inputNumber', _fc_drag_tag: 'inputNumber', field: 'amount', title: '金额', props: { precision: 2 } },
      ],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const form = created.body.data as FormItemBody;
    const span = form.rule.find((node) => node.field === 'span')!;
    expect(span.props).toMatchObject({ type: 'daterange', format: 'YYYY-MM-DD', valueFormat: 'YYYY-MM-DD' });
    const clock = form.rule.find((node) => node.field === 'clock')!;
    expect(clock.props).toMatchObject({ isRange: true, format: 'HH:mm:ss', valueFormat: 'HH:mm:ss' });
    expect(form.fields.map((field) => [field.name, field.type])).toEqual([
      ['title', 'input'],
      ['span', 'dateRange'],
      ['clock', 'timeRange'],
      ['amount', 'number'],
    ]);

    const bad = await withAuth(app.httpRequest().post('/api/forms')).send({
      name: '精度非法单',
      rule: [
        { type: 'input', _fc_drag_tag: 'input', field: 'title', title: '标题' },
        { type: 'inputNumber', _fc_drag_tag: 'inputNumber', field: 'amount', title: '金额', props: { precision: 5 } },
      ],
    });
    expect(bad.status, JSON.stringify(bad.body)).toBe(400);
    expect(String(bad.body.message)).toContain('precision');
  });

  test('日期格式补全策略：既存 date/dateRange 往返不漂移，datetime/datetimerange 缺省必补 format', async () => {
    const created = await withAuth(app.httpRequest().post('/api/forms')).send({
      name: '日期格式往返单',
      rule: [
        { type: 'input', _fc_drag_tag: 'input', field: 'title', title: '标题' },
        {
          type: 'datePicker',
          _fc_drag_tag: 'datePicker',
          field: 'day',
          title: '日期',
          props: { type: 'date', valueFormat: 'YYYY-MM-DD' },
        },
        {
          type: 'datePicker',
          _fc_drag_tag: 'dateRange',
          field: 'span',
          title: '区间',
          props: { type: 'daterange', valueFormat: 'YYYY-MM-DD' },
        },
        {
          type: 'datePicker',
          _fc_drag_tag: 'datePicker',
          field: 'at',
          title: '时间',
          props: { type: 'datetime', valueFormat: 'YYYY-MM-DD HH:mm:ss' },
        },
        {
          type: 'datePicker',
          _fc_drag_tag: 'dateRange',
          field: 'period',
          title: '时间区间',
          props: { type: 'datetimerange', valueFormat: 'YYYY-MM-DD HH:mm:ss' },
        },
      ],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const form = created.body.data as FormItemBody;
    const propsOf = (rule: FormItemBody['rule'], field: string) => rule.find((node) => node.field === field)!.props;
    expect(propsOf(form.rule, 'day')).toEqual({ type: 'date', valueFormat: 'YYYY-MM-DD' });
    expect(propsOf(form.rule, 'span')).toEqual({ type: 'daterange', valueFormat: 'YYYY-MM-DD' });
    expect(propsOf(form.rule, 'at')).toEqual({
      type: 'datetime',
      format: 'YYYY-MM-DD HH:mm:ss',
      valueFormat: 'YYYY-MM-DD HH:mm:ss',
    });
    expect(propsOf(form.rule, 'period')).toEqual({
      type: 'datetimerange',
      format: 'YYYY-MM-DD HH:mm:ss',
      valueFormat: 'YYYY-MM-DD HH:mm:ss',
    });

    // 往返保存：再次提交已规范化的 rule，各日期节点 props 不变（不注入多余 format）
    const roundTrip = await withAuth(app.httpRequest().put(`/api/forms/${form.id}`)).send({ rule: form.rule });
    expect(roundTrip.status, JSON.stringify(roundTrip.body)).toBe(200);
    const saved = roundTrip.body.data as FormItemBody;
    expect(propsOf(saved.rule, 'day')).toEqual(propsOf(form.rule, 'day'));
    expect(propsOf(saved.rule, 'span')).toEqual(propsOf(form.rule, 'span'));
    expect(propsOf(saved.rule, 'at')).toEqual(propsOf(form.rule, 'at'));
    expect(propsOf(saved.rule, 'period')).toEqual(propsOf(form.rule, 'period'));
  });

  test('布局模板产物（fcRow+col、fcTable 4×3 空单元格）符合 rule 契约', async () => {
    const tableCells = [];
    for (let row = 1; row <= 3; row += 1) {
      for (let col = 1; col <= 4; col += 1) {
        tableCells.push({
          type: 'div',
          _fc_drag_tag: 'text',
          native: true,
          props: {},
          children: [''],
          slot: `${row}:${col}`,
        });
      }
    }
    const created = await withAuth(app.httpRequest().post('/api/forms')).send({
      name: '模板布局单',
      rule: [
        {
          type: 'fcRow',
          _fc_drag_tag: 'fcRow',
          props: { gutter: 12 },
          children: [1, 2, 3].map(() => ({ type: 'col', _fc_drag_tag: 'col', props: { span: 8 }, children: [] })),
        },
        {
          type: 'fcTable',
          _fc_drag_tag: 'fcTable',
          props: { rule: { row: 3, col: 4 }, border: true },
          children: tableCells,
        },
        { type: 'input', _fc_drag_tag: 'input', field: 'title', title: '标题' },
      ],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const form = created.body.data as FormItemBody;
    expect(form.rule[0]).toMatchObject({ type: 'fcRow' });
    expect((form.rule[0].props as Record<string, unknown>)?.gutter).toBe(12);
    expect(form.rule[1]).toMatchObject({ type: 'fcTable', props: { rule: { row: 3, col: 4 } } });
  });
});
