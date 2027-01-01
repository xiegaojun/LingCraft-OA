import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, dropBusinessTables, queryRows, resetOrgFixtures } from '../helpers/database.ts';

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
    await dropBusinessTables(METADATA_TABLES);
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
    // 10 个系统列（含 deleted_by/deleted_at）+ title
    expect(columnNames.length).toBeLessThanOrEqual(12);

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

  test('Markdown/二维码/条码/音视频/iframe/下拉菜单：规范化保存、重开回显、不建业务列', async () => {
    const layout: LayoutNodeBody[] = [
      { type: 'field', name: 'title' },
      {
        type: 'markdown',
        title: '说明',
        content: '# 标题\n\n- **加粗**\n\n<script>window.__x=1</script>',
      },
      { type: 'markdown', content: '纯文本' },
      { type: 'barcode', content: 'LC-2026-001', format: 'CODE39', width: 3, height: 80, showText: false },
      { type: 'barcode', content: '123456789012' },
      { type: 'qrcode', content: 'https://example.com/form/1', size: 200, level: 'H' },
      { type: 'qrcode', content: 'hello' },
      { type: 'audio', title: '语音说明', src: '/api/files/111/content', autoplay: false, loop: true },
      { type: 'audio', src: 'https://example.com/a.mp3' },
      {
        type: 'video',
        title: '演示视频',
        src: '/api/files/222/content',
        poster: 'https://example.com/p.jpg',
        width: 640,
        height: 360,
        controls: true,
        autoplay: true,
        muted: true,
        loop: false,
      },
      { type: 'video', src: 'https://example.com/v.mp4' },
      { type: 'iframe', title: '官网嵌入', src: 'https://example.com/embed', height: 420, allowFullscreen: true },
      { type: 'iframe', src: 'https://example.com' },
      {
        type: 'dropdown',
        label: '更多操作',
        trigger: 'hover',
        buttonStyle: 'primary',
        items: [
          { label: '导出', value: 'export', disabled: false, events: { click: "api.message('导出');" } },
          { label: '归档', value: 'archive', disabled: true },
        ],
      },
      { type: 'dropdown', items: [{ label: '选项一' }] },
    ];

    const form = await createFormOk({ name: '复杂展示单', tableName: 'e2e_display_media', ...base, layout });

    expect(form.layout).toEqual([
      { type: 'field', name: 'title' },
      {
        type: 'markdown',
        title: '说明',
        content: '# 标题\n\n- **加粗**\n\n<script>window.__x=1</script>',
      },
      { type: 'markdown', title: '', content: '纯文本' },
      { type: 'barcode', content: 'LC-2026-001', format: 'CODE39', width: 3, height: 80, showText: false },
      { type: 'barcode', content: '123456789012', format: 'CODE128', width: 2, height: 60, showText: true },
      { type: 'qrcode', content: 'https://example.com/form/1', size: 200, level: 'H' },
      { type: 'qrcode', content: 'hello', size: 160, level: 'M' },
      { type: 'audio', title: '语音说明', src: '/api/files/111/content', autoplay: false, loop: true },
      { type: 'audio', title: '', src: 'https://example.com/a.mp3', autoplay: false, loop: false },
      {
        type: 'video',
        title: '演示视频',
        src: '/api/files/222/content',
        poster: 'https://example.com/p.jpg',
        width: 640,
        height: 360,
        controls: true,
        autoplay: true,
        muted: true,
        loop: false,
      },
      {
        type: 'video',
        title: '',
        src: 'https://example.com/v.mp4',
        poster: '',
        width: 480,
        height: 270,
        controls: true,
        autoplay: false,
        muted: false,
        loop: false,
      },
      { type: 'iframe', title: '官网嵌入', src: 'https://example.com/embed', height: 420, allowFullscreen: true },
      { type: 'iframe', title: '', src: 'https://example.com', height: 360, allowFullscreen: false },
      {
        type: 'dropdown',
        label: '更多操作',
        trigger: 'hover',
        buttonStyle: 'primary',
        items: [
          { label: '导出', value: 'export', disabled: false, events: { click: "api.message('导出');" } },
          { label: '归档', value: 'archive', disabled: true },
        ],
      },
      {
        type: 'dropdown',
        label: '下拉菜单',
        trigger: 'click',
        buttonStyle: 'default',
        items: [{ label: '选项一', value: '', disabled: false }],
      },
    ]);

    const reopened = await getForm(form.id);
    expect(reopened.layout).toEqual(form.layout);
    expect(reopened.fields.map((field) => field.name)).toEqual(['title']);

    const columns = await queryRows<Record<string, string>>('SHOW COLUMNS FROM `e2e_display_media`');
    const columnNames = columns.map((column) => String(column.Field));
    expect(columnNames).toContain('title');
    // 10 个系统列（含 deleted_by/deleted_at）+ title
    expect(columnNames.length).toBeLessThanOrEqual(12);

    const created = await recordRequest('post', `/api/forms/${form.id}/records`).send({ title: '复杂展示记录' });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
  });

  test('Markdown/二维码/条码/音视频/iframe/下拉菜单结构校验：非法内容与不安全 URL 均 400 拒绝', async () => {
    const withNode = (node: Record<string, unknown>) => ({
      name: '复杂展示校验单',
      ...base,
      layout: [{ type: 'field', name: 'title' }, node],
    });
    const badCases: Array<[string, Record<string, unknown>, string]> = [
      ['markdown-empty', { type: 'markdown', content: '   ' }, 'Markdown 的内容不能为空'],
      ['markdown-type', { type: 'markdown', content: 123 }, 'Markdown 的内容必须是字符串'],
      ['markdown-length', { type: 'markdown', content: 'x'.repeat(20001) }, '不能超过 20000'],
      ['markdown-title', { type: 'markdown', content: 'x', title: 1 }, '标题'],
      ['barcode-empty', { type: 'barcode', content: '' }, '条形码的内容不能为空'],
      ['barcode-format', { type: 'barcode', content: '123', format: 'EAN8' }, '不支持的条形码格式'],
      ['barcode-width', { type: 'barcode', content: '123', width: 5 }, '宽度'],
      ['barcode-height', { type: 'barcode', content: '123', height: 10 }, '高度'],
      ['barcode-show-text', { type: 'barcode', content: '123', showText: 'yes' }, '文字'],
      ['qrcode-empty', { type: 'qrcode', content: '  ' }, '二维码的内容不能为空'],
      ['qrcode-size-low', { type: 'qrcode', content: 'x', size: 50 }, '尺寸'],
      ['qrcode-size-high', { type: 'qrcode', content: 'x', size: 500 }, '尺寸'],
      ['qrcode-level', { type: 'qrcode', content: 'x', level: 'X' }, '纠错等级'],
      ['audio-src-javascript', { type: 'audio', src: 'javascript:alert(1)' }, '音频地址不合法'],
      ['audio-src-ftp', { type: 'audio', src: 'ftp://example.com/a.mp3' }, '音频地址不合法'],
      ['audio-autoplay', { type: 'audio', src: '/a.mp3', autoplay: 'yes' }, '自动播放'],
      ['audio-title', { type: 'audio', src: '/a.mp3', title: 1 }, '标题'],
      ['video-src-protocol-relative', { type: 'video', src: '//evil.example/v.mp4' }, '视频地址不合法'],
      ['video-poster', { type: 'video', src: '/v.mp4', poster: 'javascript:alert(1)' }, '视频封面地址不合法'],
      ['video-width', { type: 'video', src: '/v.mp4', width: 50 }, '宽度'],
      ['video-height', { type: 'video', src: '/v.mp4', height: 20 }, '高度'],
      ['video-controls', { type: 'video', src: '/v.mp4', controls: 'yes' }, '控件'],
      ['iframe-javascript', { type: 'iframe', src: 'javascript:alert(1)' }, '内嵌页面地址不合法'],
      ['iframe-data', { type: 'iframe', src: 'data:text/html,<script>1</script>' }, '内嵌页面地址不合法'],
      ['iframe-relative', { type: 'iframe', src: '/local/page' }, '内嵌页面地址不合法'],
      ['iframe-protocol-relative', { type: 'iframe', src: '//evil.example/x' }, '内嵌页面地址不合法'],
      ['iframe-height', { type: 'iframe', src: 'https://example.com', height: 50 }, '高度'],
      ['iframe-fullscreen', { type: 'iframe', src: 'https://example.com', allowFullscreen: 'yes' }, '全屏'],
      ['dropdown-empty', { type: 'dropdown', items: [] }, '至少需要一个菜单项'],
      [
        'dropdown-too-many',
        { type: 'dropdown', items: Array.from({ length: 21 }, () => ({ label: 'a' })) },
        '最多支持 20',
      ],
      ['dropdown-item', { type: 'dropdown', items: ['x'] }, '格式错误'],
      ['dropdown-label-type', { type: 'dropdown', label: 1, items: [{ label: 'a' }] }, '文字'],
      ['dropdown-item-label', { type: 'dropdown', items: [{ label: 1 }] }, '文字'],
      [
        'dropdown-event',
        { type: 'dropdown', items: [{ label: 'a', events: { change: "api.message('x');" } }] },
        '不支持的点击事件',
      ],
      ['dropdown-trigger', { type: 'dropdown', trigger: 'dblclick', items: [{ label: 'a' }] }, '触发方式'],
      ['dropdown-style', { type: 'dropdown', buttonStyle: 'brand', items: [{ label: 'a' }] }, '按钮样式'],
    ];
    for (const [label, node, message] of badCases) {
      const res = await createForm(withNode(node));
      expect(res.status, `${label}: ${JSON.stringify(res.body)}`).toBe(400);
      expect(String(res.body.message), label).toContain(message);
    }
  });

  test('音视频/内嵌页面以「未配置地址」（空地址）为合法默认态，填写合法地址后写入规则并回显', async () => {
    const emptySrcForm = await createFormOk({
      name: '媒体未配置默认态',
      ...base,
      layout: [
        { type: 'field', name: 'title' },
        { type: 'audio', title: '音频' },
        { type: 'video', title: '视频', src: '' },
        { type: 'iframe', title: '内嵌页面' },
        { type: 'iframe', title: '内嵌页面空串', src: '   ' },
      ],
    });
    const reopenedEmpty = await getForm(emptySrcForm.id);
    expect(reopenedEmpty.layout).toEqual([
      { type: 'field', name: 'title' },
      { type: 'audio', title: '音频', src: '', autoplay: false, loop: false },
      {
        type: 'video',
        title: '视频',
        src: '',
        poster: '',
        width: 480,
        height: 270,
        controls: true,
        autoplay: false,
        muted: false,
        loop: false,
      },
      { type: 'iframe', title: '内嵌页面', src: '', height: 360, allowFullscreen: false },
      { type: 'iframe', title: '内嵌页面空串', src: '', height: 360, allowFullscreen: false },
    ]);

    const filledSrcForm = await createFormOk({
      name: '媒体合法地址',
      ...base,
      layout: [
        { type: 'field', name: 'title' },
        { type: 'audio', title: '音频', src: '/files/demo.mp3' },
        { type: 'video', title: '视频', src: 'https://example.com/demo.mp4' },
        { type: 'iframe', title: '内嵌页面', src: 'https://example.com/embed' },
      ],
    });
    const reopenedFilled = await getForm(filledSrcForm.id);
    expect(reopenedFilled.layout.find((node) => node.type === 'audio')?.src).toBe('/files/demo.mp3');
    expect(reopenedFilled.layout.find((node) => node.type === 'video')?.src).toBe('https://example.com/demo.mp4');
    expect(reopenedFilled.layout.find((node) => node.type === 'iframe')?.src).toBe('https://example.com/embed');
  });

  test('布局容器（flex/flex2/cell/inlineForm）：嵌套字段规范化保存、重开回显、默认值补齐与不建业务列', async () => {
    const fields = [
      { name: 'title', label: '标题', type: 'input' },
      { name: 'amount', label: '金额', type: 'number' },
      { name: 'remark', label: '备注', type: 'input' },
      { name: 'dept', label: '部门', type: 'input' },
      { name: 'code', label: '编号', type: 'input' },
    ];
    const layout: LayoutNodeBody[] = [
      { type: 'field', name: 'title' },
      {
        type: 'flex',
        direction: 'column',
        justify: 'between',
        align: 'center',
        wrap: false,
        gap: 16,
        children: [
          { type: 'field', name: 'amount' },
          { type: 'cell', span: 12, children: [{ type: 'paragraph', content: '弹性单元' }] },
        ],
      },
      { type: 'flex2', cols: 3, gap: 8, children: [{ type: 'field', name: 'remark' }] },
      { type: 'cell', span: 8, children: [{ type: 'field', name: 'dept' }] },
      {
        type: 'inlineForm',
        gap: 10,
        children: [
          { type: 'field', name: 'code' },
          { type: 'link', href: '/help', content: '帮助' },
        ],
      },
      { type: 'flex', children: [] },
      { type: 'flex2', children: [] },
      { type: 'cell', children: [] },
      { type: 'inlineForm', children: [] },
    ];

    const form = await createFormOk({ name: '布局容器单', tableName: 'e2e_display_layout', fields, layout });

    expect(form.layout).toEqual([
      { type: 'field', name: 'title' },
      {
        type: 'flex',
        direction: 'column',
        justify: 'between',
        align: 'center',
        wrap: false,
        gap: 16,
        children: [
          { type: 'field', name: 'amount' },
          { type: 'cell', span: 12, children: [{ type: 'paragraph', content: '弹性单元', align: 'left' }] },
        ],
      },
      { type: 'flex2', cols: 3, gap: 8, children: [{ type: 'field', name: 'remark' }] },
      { type: 'cell', span: 8, children: [{ type: 'field', name: 'dept' }] },
      {
        type: 'inlineForm',
        gap: 10,
        children: [
          { type: 'field', name: 'code' },
          { type: 'link', content: '帮助', href: '/help', linkType: 'default', underline: true },
        ],
      },
      { type: 'flex', direction: 'row', justify: 'start', align: 'stretch', wrap: true, gap: 12, children: [] },
      { type: 'flex2', cols: 2, gap: 12, children: [] },
      { type: 'cell', span: 12, children: [] },
      { type: 'inlineForm', gap: 12, children: [] },
    ]);

    const reopened = await getForm(form.id);
    expect(reopened.layout).toEqual(form.layout);
    expect(reopened.fields.map((field) => field.name)).toEqual(['title', 'amount', 'remark', 'dept', 'code']);

    const columns = await queryRows<Record<string, string>>('SHOW COLUMNS FROM `e2e_display_layout`');
    const columnNames = columns.map((column) => String(column.Field));
    expect(columnNames).toEqual(expect.arrayContaining(['title', 'amount', 'remark', 'dept', 'code']));
    // 10 个系统列（含 deleted_by/deleted_at）+ 5 个业务列
    expect(columnNames.length).toBeLessThanOrEqual(16);

    const created = await recordRequest('post', `/api/forms/${form.id}/records`).send({
      title: '容器记录',
      amount: 12.5,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
  });

  test('布局容器结构校验：非法方向/对齐/列数/占比/间距与嵌套字段引用均 400 拒绝', async () => {
    const fields = [
      { name: 'title', label: '标题', type: 'input' },
      { name: 'amount', label: '金额', type: 'number' },
    ];
    const withNode = (node: Record<string, unknown>) => ({
      name: '布局校验单',
      fields,
      layout: [{ type: 'field', name: 'title' }, node],
    });
    const badCases: Array<[string, Record<string, unknown>, string]> = [
      ['flex-direction', { type: 'flex', direction: 'diagonal', children: [] }, '不支持的弹性布局方向'],
      ['flex-justify', { type: 'flex', justify: 'space-between', children: [] }, '水平对齐方式'],
      ['flex-align', { type: 'flex', align: 'baseline', children: [] }, '垂直对齐方式'],
      ['flex-wrap', { type: 'flex', wrap: 'yes', children: [] }, '换行'],
      ['flex-gap', { type: 'flex', gap: 70, children: [] }, '间距'],
      ['flex2-cols-low', { type: 'flex2', cols: 0, children: [] }, '列数'],
      ['flex2-cols-high', { type: 'flex2', cols: 7, children: [] }, '列数'],
      ['flex2-gap', { type: 'flex2', gap: 70, children: [] }, '间距'],
      ['cell-span-low', { type: 'cell', span: 0, children: [] }, '占比'],
      ['cell-span-high', { type: 'cell', span: 25, children: [] }, '占比'],
      ['cell-span-int', { type: 'cell', span: 1.5, children: [] }, '占比'],
      ['inline-gap', { type: 'inlineForm', gap: 100, children: [] }, '间距'],
      ['flex-missing-field', { type: 'flex', children: [{ type: 'field', name: 'missing' }] }, '不存在的字段'],
      ['flex-duplicate-field', { type: 'flex', children: [{ type: 'field', name: 'title' }] }, '重复出现'],
      ['flex2-children', { type: 'flex2', children: 'x' }, '格式错误'],
    ];
    for (const [label, node, message] of badCases) {
      const res = await createForm(withNode(node));
      expect(res.status, `${label}: ${JSON.stringify(res.body)}`).toBe(400);
      expect(String(res.body.message), label).toContain(message);
    }
  });

  test('模板归一化结构（三列/四列/4×3 表格）与中文大写金额/时长展示节点：保存、重开回显与校验', async () => {
    const fields = [
      { name: 'title', label: '标题', type: 'input' },
      { name: 'amount', label: '金额', type: 'number' },
      { name: 'seconds', label: '秒数', type: 'number' },
    ];
    const tableCells: LayoutNodeBody[] = Array.from({ length: 12 }, (_, index) => ({
      type: 'cell',
      span: 24,
      children: index === 0 ? [{ type: 'field', name: 'seconds' }] : [],
    }));
    const layout: LayoutNodeBody[] = [
      { type: 'field', name: 'title' },
      { type: 'grid', cols: 3, cells: [[], [], []] },
      { type: 'grid', cols: 4, cells: [[{ type: 'field', name: 'amount' }], [], [], []] },
      { type: 'table', cols: 4, cells: tableCells },
      { type: 'chineseAmount', title: '金额大写', source: 'amount', amount: 0 },
      { type: 'chineseAmount', amount: 1234.56 },
      { type: 'chineseAmount', amount: 12.345 },
      { type: 'chineseAmount', amount: -1001.05 },
      { type: 'duration', title: '办理时长', source: 'seconds', seconds: 0 },
      { type: 'duration', seconds: 90061 },
    ];

    const form = await createFormOk({ name: '模板展示单', tableName: 'e2e_display_template', fields, layout });
    expect(form.layout).toEqual([
      { type: 'field', name: 'title' },
      { type: 'grid', cols: 3, cells: [[], [], []] },
      { type: 'grid', cols: 4, cells: [[{ type: 'field', name: 'amount' }], [], [], []] },
      { type: 'table', cols: 4, cells: tableCells },
      { type: 'chineseAmount', title: '金额大写', source: 'amount', amount: 0 },
      { type: 'chineseAmount', title: '', source: '', amount: 1234.56 },
      { type: 'chineseAmount', title: '', source: '', amount: 12.35 },
      { type: 'chineseAmount', title: '', source: '', amount: -1001.05 },
      { type: 'duration', title: '办理时长', source: 'seconds', seconds: 0 },
      { type: 'duration', title: '', source: '', seconds: 90061 },
    ]);

    const reopened = await getForm(form.id);
    expect(reopened.layout).toEqual(form.layout);
    expect(reopened.fields.map((field) => field.name)).toEqual(['title', 'amount', 'seconds']);

    const columns = await queryRows<Record<string, string>>('SHOW COLUMNS FROM `e2e_display_template`');
    const columnNames = columns.map((column) => String(column.Field));
    expect(columnNames).toEqual(expect.arrayContaining(['title', 'amount', 'seconds']));
    // 10 个系统列（含 deleted_by/deleted_at）+ 3 个业务列
    expect(columnNames.length).toBeLessThanOrEqual(14);

    const created = await recordRequest('post', `/api/forms/${form.id}/records`).send({
      title: '模板记录',
      amount: 1234.56,
      seconds: 90061,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
  });

  test('中文大写金额/时长结构校验：非法金额/秒数/来源字段均 400 拒绝', async () => {
    const fields = [
      { name: 'title', label: '标题', type: 'input' },
      { name: 'amount', label: '金额', type: 'number' },
      { name: 'seconds', label: '秒数', type: 'number' },
    ];
    const withNode = (node: Record<string, unknown>) => ({
      name: '模板校验单',
      fields,
      layout: [
        { type: 'field', name: 'title' },
        { type: 'field', name: 'amount' },
        { type: 'field', name: 'seconds' },
        node,
      ],
    });
    const badCases: Array<[string, Record<string, unknown>, string]> = [
      ['amount-missing', { type: 'chineseAmount' }, '金额必须为数字'],
      ['amount-type', { type: 'chineseAmount', amount: 'abc' }, '金额必须为数字'],
      ['amount-range', { type: 'chineseAmount', amount: 1e13 }, '超出允许范围'],
      ['amount-title', { type: 'chineseAmount', amount: 1, title: 1 }, '标题'],
      ['amount-source-type', { type: 'chineseAmount', amount: 1, source: 1 }, '来源字段'],
      ['amount-source-missing', { type: 'chineseAmount', amount: 1, source: 'missing' }, '不存在的字段'],
      ['duration-missing', { type: 'duration' }, '秒数必须为 0-315360000 的整数'],
      ['duration-negative', { type: 'duration', seconds: -1 }, '秒数必须为 0-315360000 的整数'],
      ['duration-int', { type: 'duration', seconds: 1.5 }, '秒数必须为 0-315360000 的整数'],
      ['duration-range', { type: 'duration', seconds: 400000000 }, '秒数必须为 0-315360000 的整数'],
      ['duration-title', { type: 'duration', seconds: 1, title: 1 }, '标题'],
      ['duration-source-type', { type: 'duration', seconds: 1, source: 1 }, '来源字段'],
      ['duration-source-missing', { type: 'duration', seconds: 1, source: 'missing' }, '不存在的字段'],
    ];
    for (const [label, node, message] of badCases) {
      const res = await createForm(withNode(node));
      expect(res.status, `${label}: ${JSON.stringify(res.body)}`).toBe(400);
      expect(String(res.body.message), label).toContain(message);
    }
  });
});
