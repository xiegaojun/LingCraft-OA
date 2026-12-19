import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, queryRows, resetOrgFixtures } from '../helpers/database.ts';

interface LayoutNodeBody {
  type: string;
  [key: string]: unknown;
}

interface FormItemBody {
  id: number;
  name: string;
  tableName: string;
  layout: LayoutNodeBody[];
  fields: Array<{ name: string; type: string }>;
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

async function dropBusinessTables(): Promise<void> {
  const tables = await queryRows<Record<string, string>>('SHOW TABLES');
  for (const row of tables) {
    const name = String(Object.values(row)[0]);
    if (!METADATA_TABLES.has(name)) {
      await queryRows(`DROP TABLE IF EXISTS \`${name.replace(/`/g, '``')}\``);
    }
  }
}

describe('Pro 复刻（二C）：展示/辅助/布局/模板组件（Seam A）', () => {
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

  async function getForm(id: number): Promise<FormItemBody> {
    const res = await withAuth(app.httpRequest().get(`/api/forms/${id}`));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as FormItemBody;
  }

  function recordRequest(method: 'post' | 'put', url: string) {
    return withAuth(app.httpRequest()[method](url)).set('X-Menu-Id', '1');
  }

  const base = {
    fields: [{ name: 'title', label: '标题', type: 'input' }],
  };

  test('简单展示组件（statistic/link/tooltip/watermark/avatar/descriptions/paragraph/image）：规范化保存、重开回显、不建业务列、不入记录入参', async () => {
    const layout: LayoutNodeBody[] = [
      { type: 'field', name: 'title' },
      {
        type: 'statistic',
        title: '订单金额',
        value: 12800.5,
        precision: 2,
        prefix: '¥',
        suffix: '元',
      },
      { type: 'statistic', value: 42 },
      {
        type: 'link',
        content: '官网',
        href: 'https://example.com/docs',
        linkType: 'primary',
        underline: false,
      },
      { type: 'link', href: '/help/center' },
      { type: 'tooltip', content: '这里是提示', text: '悬停查看', placement: 'right', effect: 'light' },
      { type: 'tooltip' },
      { type: 'watermark', content: '内部资料', fontSize: 20, opacity: 0.3, rotate: -30, gap: 120, height: 180 },
      { type: 'watermark' },
      { type: 'avatar', src: '/api/files/abc/content', text: '张三', shape: 'square', size: 64 },
      { type: 'avatar', text: '李' },
      {
        type: 'descriptions',
        title: '基本信息',
        columns: 3,
        border: false,
        items: [
          { label: '姓名', value: '张三' },
          { label: '部门', value: '研发部' },
        ],
      },
      { type: 'descriptions', items: [{ label: '备注' }] },
      { type: 'paragraph', content: '第一行\n第二行', align: 'center' },
      { type: 'paragraph', content: '普通段落' },
      { type: 'image', src: '/favicon.ico', alt: '图标', width: 32 },
    ];

    const form = await createFormOk({ name: '展示组件单', tableName: 'e2e_display_basic', ...base, layout });

    expect(form.layout).toEqual([
      { type: 'field', name: 'title' },
      { type: 'statistic', title: '订单金额', value: 12800.5, precision: 2, prefix: '¥', suffix: '元' },
      { type: 'statistic', title: '', value: 42, precision: 0, prefix: '', suffix: '' },
      { type: 'link', content: '官网', href: 'https://example.com/docs', linkType: 'primary', underline: false },
      { type: 'link', content: '/help/center', href: '/help/center', linkType: 'default', underline: true },
      { type: 'tooltip', content: '这里是提示', text: '悬停查看', placement: 'right', effect: 'light' },
      { type: 'tooltip', content: '提示', text: '悬停查看', placement: 'top', effect: 'dark' },
      { type: 'watermark', content: '内部资料', fontSize: 20, opacity: 0.3, rotate: -30, gap: 120, height: 180 },
      { type: 'watermark', content: '内部资料', fontSize: 16, opacity: 0.2, rotate: -22, gap: 100, height: 120 },
      { type: 'avatar', src: '/api/files/abc/content', text: '张三', shape: 'square', size: 64 },
      { type: 'avatar', src: '', text: '李', shape: 'circle', size: 48 },
      {
        type: 'descriptions',
        title: '基本信息',
        columns: 3,
        border: false,
        items: [
          { label: '姓名', value: '张三' },
          { label: '部门', value: '研发部' },
        ],
      },
      { type: 'descriptions', title: '', columns: 2, border: true, items: [{ label: '备注', value: '' }] },
      { type: 'paragraph', content: '第一行\n第二行', align: 'center' },
      { type: 'paragraph', content: '普通段落', align: 'left' },
      { type: 'image', src: '/favicon.ico', alt: '图标', width: 32 },
    ]);

    // 重开回显：GET /api/forms/:id 读取到同样的规范化布局
    const reopened = await getForm(form.id);
    expect(reopened.layout).toEqual(form.layout);
    expect(reopened.fields.map((field) => field.name)).toEqual(['title']);

    // 展示节点不建业务列
    const columns = await queryRows<Record<string, string>>('SHOW COLUMNS FROM `e2e_display_basic`');
    const columnNames = columns.map((column) => String(column.Field));
    expect(columnNames).toContain('title');
    expect(columnNames.length).toBeLessThanOrEqual(10);

    // 展示节点不参与记录写入：只提交字段值即可新增
    const created = await recordRequest('post', `/api/forms/${form.id}/records`).send({ title: '展示记录' });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
  });

  test('简单展示组件结构校验：非法类型/数值/URL/枚举均 400 拒绝', async () => {
    const withNode = (node: Record<string, unknown>) => ({
      name: '展示校验单',
      ...base,
      layout: [{ type: 'field', name: 'title' }, node],
    });
    const badCases: Array<[string, Record<string, unknown>, string]> = [
      ['statistic-missing-value', { type: 'statistic' }, '统计数值'],
      ['statistic-value-type', { type: 'statistic', value: 'abc' }, '统计数值'],
      ['statistic-precision', { type: 'statistic', value: 1, precision: 7 }, '小数位数'],
      ['statistic-prefix', { type: 'statistic', value: 1, prefix: 5 }, '前缀'],
      ['statistic-title', { type: 'statistic', value: 1, title: 'x'.repeat(65) }, '标题'],
      ['link-javascript', { type: 'link', href: 'javascript:alert(1)' }, '链接地址不合法'],
      ['link-protocol-relative', { type: 'link', href: '//evil.example/x' }, '链接地址不合法'],
      ['link-missing', { type: 'link' }, '链接地址不合法'],
      ['link-type', { type: 'link', href: '/a', linkType: 'brand' }, '不支持的链接类型'],
      ['link-underline', { type: 'link', href: '/a', underline: 'yes' }, '下划线'],
      ['tooltip-placement', { type: 'tooltip', placement: 'middle' }, '提示位置'],
      ['tooltip-effect', { type: 'tooltip', effect: 'plain' }, '提示主题'],
      ['tooltip-content', { type: 'tooltip', content: 'x'.repeat(201) }, '提示内容'],
      ['watermark-opacity', { type: 'watermark', opacity: 0 }, '透明度'],
      ['watermark-font', { type: 'watermark', fontSize: 8 }, '字号'],
      ['watermark-rotate', { type: 'watermark', rotate: 200 }, '旋转角度'],
      ['watermark-gap', { type: 'watermark', gap: 10 }, '间距'],
      ['watermark-height', { type: 'watermark', height: 20 }, '高度'],
      ['watermark-content', { type: 'watermark', content: 12 }, '水印的内容'],
      ['avatar-src', { type: 'avatar', src: 'javascript:alert(1)' }, '头像图片地址不合法'],
      ['avatar-shape', { type: 'avatar', shape: 'round' }, '头像形状'],
      ['avatar-size', { type: 'avatar', size: 10 }, '头像尺寸'],
      ['avatar-text', { type: 'avatar', text: 'x'.repeat(9) }, '头像的文字'],
      ['descriptions-empty', { type: 'descriptions', items: [] }, '至少需要一个描述项'],
      [
        'descriptions-too-many',
        { type: 'descriptions', items: Array.from({ length: 31 }, () => ({ label: 'a', value: 'b' })) },
        '最多支持 30',
      ],
      ['descriptions-columns', { type: 'descriptions', columns: 5, items: [{ label: 'a' }] }, '列数'],
      ['descriptions-border', { type: 'descriptions', border: 'yes', items: [{ label: 'a' }] }, '边框'],
      ['descriptions-item', { type: 'descriptions', items: ['x'] }, '格式错误'],
      ['descriptions-label', { type: 'descriptions', items: [{ label: 123 }] }, '标签'],
      ['descriptions-value', { type: 'descriptions', items: [{ label: 'a', value: 1 }] }, '内容'],
      ['paragraph-align', { type: 'paragraph', content: 'x', align: 'justify' }, '对齐'],
      ['paragraph-content', { type: 'paragraph', content: 1 }, '段落的内容'],
      ['paragraph-length', { type: 'paragraph', content: 'x'.repeat(2001) }, '不能超过 2000'],
    ];
    for (const [label, node, message] of badCases) {
      const res = await createForm(withNode(node));
      expect(res.status, `${label}: ${JSON.stringify(res.body)}`).toBe(400);
      expect(String(res.body.message), label).toContain(message);
    }
  });
});
