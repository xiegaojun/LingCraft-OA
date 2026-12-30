import { expect, test } from '@playwright/test';
import { adminSession, apiGet, apiPost, cleanupTestData, loginAsAdmin, runtimeFormItem, toastOf } from '../helpers';

/** 表单用例后清理测试数据：删除非内置菜单（级联清理按钮）与软删全部表单 */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { menus: true, forms: true });
});

interface FormFieldShape {
  name: string;
  label: string;
  type: string;
  required: boolean;
  computed?: string;
  rules?: Array<{ type: string; value: number | string; message?: string }>;
  style?: { id?: string; className?: string; style?: string };
  props?: Record<string, string | number | boolean>;
  control?: {
    show?: { logic: string; conditions: Array<{ field: string; operator: string; value?: unknown }> };
    hide?: { logic: string; conditions: Array<{ field: string; operator: string; value?: unknown }> };
    disable?: { logic: string; conditions: Array<{ field: string; operator: string; value?: unknown }> };
    enable?: { logic: string; conditions: Array<{ field: string; operator: string; value?: unknown }> };
  };
  events?: Record<string, string>;
}

interface SavedFormShape {
  id: number;
  name: string;
  fields: FormFieldShape[];
  layout: Array<Record<string, unknown>>;
  settings: {
    labelPosition: string;
    labelWidth: string;
    size: string;
    hideRequiredAsterisk: boolean;
    submitButton: { visible: boolean; text: string };
    resetButton: { visible: boolean; text: string };
    events?: Record<string, string>;
  };
}

test.describe('表单设计器复刻（一）：开源组件补齐、组件/表单配置、公式与联动（Seam B）', () => {
  test('rule 契约新组件与配置（校验/样式/自定义 props/联动/公式/表单配置/事件）→ 运行时录入、计算、联动、上传、签名与事件', async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const { token } = await adminSession(request);
    await loginAsAdmin(page);

    // ---------- 1. 表单 rule 契约：新组件 + 校验/样式/自定义 props/联动/公式 + 表单配置与事件 ----------
    // （设计器保存同一契约；原生 JSON 模块由 #58 提供，本用例聚焦运行时能力回归）
    const rule = [
      { type: 'input', _fc_drag_tag: 'password', field: 'secret', title: '口令', props: { type: 'password' } },
      { type: 'rate', _fc_drag_tag: 'rate', field: 'score', title: '评分' },
      { type: 'slider', _fc_drag_tag: 'slider', field: 'progress', title: '进度' },
      { type: 'inputNumber', _fc_drag_tag: 'inputNumber', field: 'amount', title: '金额' },
      {
        type: 'inputNumber',
        _fc_drag_tag: 'inputNumber',
        field: 'total',
        title: '合计',
        props: { lcComputed: 'ROUND(amount * 1.1, 2)' },
      },
      {
        type: 'switch',
        _fc_drag_tag: 'switch',
        field: 'flag',
        title: '开关',
        props: { activeValue: true, inactiveValue: false },
        control: [
          { rule: ['title'], condition: '!=', value: true, method: 'disabled' },
          { rule: ['remark'], condition: '==', value: true, method: 'display' },
        ],
      },
      { type: 'input', _fc_drag_tag: 'input', field: 'remark', title: '说明' },
      {
        type: 'input',
        _fc_drag_tag: 'input',
        field: 'title',
        title: '标题',
        id: 'title-item',
        class: 'title-wide',
        style: { width: '240px' },
        props: { lcProps: { maxlength: 10 } },
        validate: [
          { mode: 'minLen', minLen: 2, adapter: true },
          { mode: 'maxLen', maxLen: 20, adapter: true },
          { mode: 'pattern', pattern: '^[A-Z]', adapter: true, message: '标题需大写开头' },
        ],
      },
      { type: 'fcEditor', _fc_drag_tag: 'fcEditor', field: 'content', title: '富文本' },
      { type: 'signaturePad', _fc_drag_tag: 'signaturePad', field: 'sign', title: '签名' },
      {
        type: 'datePicker',
        _fc_drag_tag: 'dateRange',
        field: 'span',
        title: '日期区间',
        props: { type: 'daterange', valueFormat: 'YYYY-MM-DD' },
      },
      {
        type: 'cascader',
        _fc_drag_tag: 'cascader',
        field: 'area',
        title: '级联',
        props: {
          options: [
            { label: '华东', value: 'east' },
            { label: '华南', value: 'south' },
          ],
        },
      },
      {
        type: 'elTreeSelect',
        _fc_drag_tag: 'elTreeSelect',
        field: 'category',
        title: '树选择',
        props: {
          nodeKey: 'value',
          props: { label: 'label' },
          data: [
            { label: '软件', value: 'sw' },
            { label: '硬件', value: 'hw' },
          ],
        },
      },
      {
        type: 'upload',
        _fc_drag_tag: 'upload',
        field: 'files',
        title: '附件',
        props: { action: '/api/files/upload', multiple: true },
      },
    ];
    const option = {
      form: {
        labelPosition: 'left',
        labelWidth: '110px',
        size: 'small',
        hideRequiredAsterisk: true,
        showMessage: true,
        inlineMessage: false,
      },
      onSubmit: "$FNX:const api = $inject.api; api.message('表单提交啦');",
      onReset: "$FNX:const api = $inject.api; api.message('表单重置啦');",
    };
    const settings = {
      labelPosition: 'left',
      labelWidth: '110px',
      size: 'small',
      hideRequiredAsterisk: true,
      submitButton: { visible: true, text: '保存一下' },
      resetButton: { visible: true, text: '重填' },
      events: { onSubmit: "api.message('表单提交啦');", onReset: "api.message('表单重置啦');" },
    };
    const created = (await apiPost(request, token, '/api/forms', {
      name: 'v2组件设计单',
      rule,
      option,
      settings,
    })) as { id: number };
    const savedForm = (await apiGet(request, token, `/api/forms/${created.id}`)) as SavedFormShape;
    expect(savedForm).toBeTruthy();
    const savedFields = savedForm.fields;
    expect(savedFields.map((field) => field.type)).toEqual([
      'password',
      'rate',
      'slider',
      'number',
      'number',
      'switch',
      'input',
      'input',
      'richText',
      'signaturePad',
      'dateRange',
      'cascader',
      'treeSelect',
      'upload',
    ]);
    const titleField = savedFields.find((field) => field.name === 'title')!;
    expect(titleField.rules).toEqual([
      { type: 'minLength', value: 2 },
      { type: 'maxLength', value: 20 },
      { type: 'pattern', value: '^[A-Z]', message: '标题需大写开头' },
    ]);
    expect(titleField.style).toEqual({ id: 'title-item', className: 'title-wide', style: 'width: 240px' });
    expect(titleField.props).toEqual({ maxlength: 10 });
    expect(titleField.control?.enable).toEqual({
      logic: 'and',
      conditions: [{ field: 'flag', operator: 'ne', value: true }],
    });
    expect(savedFields.find((field) => field.name === 'remark')?.control?.show).toEqual({
      logic: 'and',
      conditions: [{ field: 'flag', operator: 'eq', value: true }],
    });
    expect(savedFields.find((field) => field.name === 'total')?.computed).toBe('ROUND(amount * 1.1, 2)');
    expect(savedForm.settings).toMatchObject({
      labelPosition: 'left',
      labelWidth: '110px',
      size: 'small',
      hideRequiredAsterisk: true,
      submitButton: { visible: true, text: '保存一下' },
      resetButton: { visible: true, text: '重填' },
      events: { onSubmit: "api.message('表单提交啦');", onReset: "api.message('表单重置啦');" },
    });
    expect(savedForm.layout.map((node) => node.type)).toEqual(Array(14).fill('field'));

    // ---------- 运行时：菜单入口 + 录入/联动/计算/签名/上传/事件 ----------
    const menu = (await apiPost(request, token, '/api/menus', {
      name: 'v2组件运行',
      icon: '🧪',
      sort: 16,
      contentType: 'form',
      target: String(savedForm!.id),
    })) as { id: number };
    await page.goto('/desktop');
    await page.locator(`.desktop-icon[data-menu-id="${menu.id}"]`).dblclick();
    const runtimeWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(runtimeWin.getByTestId('form-runtime-view')).toBeVisible();
    await runtimeWin.getByTestId('window-maximize').click();
    await expect(runtimeWin.getByTestId('runtime-form-name')).toHaveText('v2组件设计单');

    // 表单配置：标签左对齐、提交/重置文案
    await expect(runtimeWin.locator('.el-form--label-left')).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-submit')).toContainText('保存一下');
    await expect(runtimeWin.getByTestId('runtime-reset-button')).toContainText('重填');

    // 联动：flag 初始关闭 → 说明隐藏、标题可编辑；标题带自定义 maxlength=10 与样式 id/class
    await expect(runtimeFormItem(runtimeWin, 'remark')).toHaveCount(0);
    const titleInput = runtimeWin.getByTestId('runtime-field-title');
    await expect(titleInput).toBeEnabled();
    await expect(titleInput).toHaveAttribute('maxlength', '10');
    await expect(runtimeWin.locator('#title-item')).toHaveCount(1);
    await expect(runtimeWin.locator('.title-wide').first()).toBeVisible();
    await titleInput.fill('Abc');
    await runtimeWin.getByTestId('runtime-field-secret').fill('p@ss');
    await runtimeWin.getByTestId('runtime-field-score').locator('.el-rate__item').nth(3).click();

    // 公式：金额 100 → 合计 = ROUND(100 * 1.1, 2) = 110（计算字段只读）
    const amountInput = runtimeWin.getByTestId('runtime-field-amount').locator('input').first();
    await amountInput.fill('100');
    await amountInput.press('Tab');
    const totalInput = runtimeWin.getByTestId('runtime-field-total').locator('input').first();
    await expect(totalInput).toHaveValue('110');
    await expect(totalInput).toBeDisabled();

    // 开关打开 → 说明显示、标题禁用
    await runtimeWin.getByTestId('runtime-field-flag').click();
    await expect(runtimeFormItem(runtimeWin, 'remark')).toBeVisible();
    await expect(titleInput).toBeDisabled();
    await runtimeWin.getByTestId('runtime-field-remark').fill('联动显示');

    // 富文本（contenteditable）
    const richText = runtimeWin.getByTestId('runtime-richtext-content');
    await richText.fill('富文本内容');

    // 手写签名（canvas 绘制 → PNG data URL）
    const canvas = runtimeWin.getByTestId('runtime-signature-sign');
    await canvas.scrollIntoViewIfNeeded();
    const box = await canvas.boundingBox();
    expect(box).toBeTruthy();
    await page.mouse.move(box!.x + 20, box!.y + 30);
    await page.mouse.down();
    await page.mouse.move(box!.x + 120, box!.y + 70, { steps: 5 });
    await page.mouse.up();
    await expect(runtimeWin.getByTestId('runtime-signature-preview-sign')).toBeVisible();

    // 上传：进入文件域「业务文件」日期归档目录（source=business）
    await runtimeWin
      .getByTestId('runtime-field-files')
      .locator('input[type=file]')
      .setInputFiles({ name: '验收.txt', mimeType: 'text/plain', buffer: Buffer.from('hello upload') });
    await expect(runtimeWin.locator('[data-testid^="runtime-upload-item-files-"]')).toContainText('验收.txt');

    // 保存 → onSubmit 表单事件提示
    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(toastOf(page, '表单提交啦')).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toBeVisible();

    // 记录落库校验
    const recordsPage = (await apiGet(request, token, `/api/forms/${savedForm!.id}/records?page=1&pageSize=10`)) as {
      list: Array<Record<string, unknown>>;
      total: number;
    };
    expect(recordsPage.total).toBe(1);
    const record = recordsPage.list[0];
    expect(record).toMatchObject({
      title: 'Abc',
      secret: 'p@ss',
      score: 4,
      amount: 100,
      total: 110,
      flag: true,
      remark: '联动显示',
    });
    expect(String(record.content)).toContain('富文本内容');
    expect(String(record.sign)).toMatch(/^data:image\/png;base64,/);
    const uploaded = record.files as Array<{ id: number; name: string; url: string }>;
    expect(uploaded).toHaveLength(1);
    expect(uploaded[0].name).toBe('验收.txt');
    expect(uploaded[0].id).toBeGreaterThan(0);

    // 上传文件进入「业务文件」归档（source=business）：文件管理列表可见
    const fileList = (await apiGet(request, token, '/api/files?page=1&pageSize=50&keyword=验收.txt')) as {
      list: Array<{ id: number; name: string; source: string; folderPath: string[] }>;
    };
    const archived = fileList.list.find((file) => file.id === uploaded[0].id);
    expect(archived).toBeTruthy();
    expect(archived!.source).toBe('business');
    expect(archived!.folderPath.join('/')).toContain('业务文件');

    // 保存后回显：计算字段值与签名预览仍显示
    await expect(runtimeWin.getByTestId('runtime-field-total').locator('input').first()).toHaveValue('110');
    await expect(runtimeWin.getByTestId('runtime-signature-preview-sign')).toBeVisible();

    // 重置按钮 → 重置表单并触发 onReset 事件
    await runtimeWin.getByTestId('runtime-reset-button').click();
    await expect(toastOf(page, '表单重置啦')).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-field-total').locator('input').first()).toHaveValue('');
  });

  test('布局容器（折叠面板/表格/间距/标题）与辅助节点（提示/分割线/文字/HTML 清洗/标签/图片/辅助按钮组）运行时渲染与交互', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    const fields = [
      { name: 'title', label: '标题', type: 'input', required: true },
      {
        name: 'area',
        label: '区域',
        type: 'cascader',
        options: [
          { label: '华东', value: 'east' },
          { label: '华南', value: 'south' },
        ],
      },
      {
        name: 'members',
        label: '成员',
        type: 'transfer',
        options: [
          { label: '张三', value: 'u1' },
          { label: '李四', value: 'u2' },
        ],
      },
      {
        name: 'skills',
        label: '技能',
        type: 'tree',
        options: [
          { label: '前端', value: 'fe' },
          { label: '后端', value: 'be' },
        ],
      },
      {
        name: 'category',
        label: '分类',
        type: 'treeSelect',
        options: [
          { label: '硬件', value: 'hw' },
          { label: '软件', value: 'sw' },
        ],
      },
      { name: 'span', label: '周期', type: 'dateRange' },
      { name: 'work_span', label: '时段', type: 'timeRange' },
    ];
    const layout = [
      {
        type: 'collapse',
        items: [
          {
            title: '基本信息',
            children: [
              { type: 'field', name: 'title' },
              { type: 'alert', title: '填写提示', description: '请完整填写', alertType: 'info' },
              { type: 'divider', content: '分界' },
              { type: 'text', content: '说明文字' },
            ],
          },
          {
            title: '更多信息',
            children: [
              { type: 'field', name: 'category' },
              { type: 'space', size: 16 },
              {
                type: 'html',
                content: '<b class="lc-html-bold">加粗HTML</b><script>window.__lcXss = 1;</script>',
              },
              { type: 'tag', content: '重要', tagType: 'danger' },
              { type: 'image', src: '/favicon.ico', alt: '图标', width: 32 },
            ],
          },
        ],
      },
      {
        type: 'table',
        cols: 2,
        cells: [
          { type: 'field', name: 'area' },
          { type: 'field', name: 'members' },
          { type: 'field', name: 'skills' },
          { type: 'field', name: 'span' },
        ],
      },
      { type: 'field', name: 'work_span' },
      { type: 'title', content: '操作区', level: 3 },
      {
        type: 'auxButtonGroup',
        buttons: [
          { label: '提示一下', buttonStyle: 'primary', events: { click: "api.message('辅助按钮触发');" } },
          { label: '还原', buttonStyle: 'default' },
        ],
      },
    ];
    const created = (await apiPost(request, token, '/api/forms', {
      name: 'v2布局辅助单',
      fields,
      layout,
      settings: {
        labelPosition: 'right',
        labelWidth: '100px',
        size: 'default',
        hideRequiredAsterisk: false,
        submitButton: { visible: true, text: '' },
        resetButton: { visible: false, text: '' },
      },
    })) as SavedFormShape;
    const menu = (await apiPost(request, token, '/api/menus', {
      name: 'v2布局运行',
      icon: '🧱',
      sort: 17,
      contentType: 'form',
      target: String(created.id),
    })) as { id: number };

    await loginAsAdmin(page);
    await page.goto('/desktop');
    await page.locator(`.desktop-icon[data-menu-id="${menu.id}"]`).dblclick();
    const runtimeWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(runtimeWin.getByTestId('form-runtime-view')).toBeVisible();
    await runtimeWin.getByTestId('window-maximize').click();
    await expect(runtimeWin.getByTestId('runtime-form-name')).toHaveText('v2布局辅助单');

    // 表单配置：标签右对齐；重置按钮隐藏、提交按钮保留
    await expect(runtimeWin.locator('.el-form--label-right')).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-reset-button')).toHaveCount(0);
    await expect(runtimeWin.getByTestId('runtime-submit')).toBeVisible();

    // 折叠面板 / 提示 / 分割线 / 文字 / 标题（折叠面板默认收起，先展开第一个面板）
    await expect(runtimeWin.getByTestId('runtime-collapse')).toBeVisible();
    await runtimeWin.locator('.el-collapse-item__header', { hasText: '基本信息' }).click();
    await expect(runtimeWin.getByTestId('runtime-alert')).toContainText('填写提示');
    await expect(runtimeWin.getByTestId('runtime-divider')).toContainText('分界');
    await expect(runtimeWin.getByTestId('runtime-text')).toContainText('说明文字');
    await expect(runtimeWin.getByTestId('runtime-title')).toHaveText('操作区');

    // 填写折叠面板内的标题字段
    await runtimeWin.getByTestId('runtime-field-title').fill('布局测试单');

    // 展开第二个折叠面板 → 间距 / HTML（脚本已清洗）/ 标签 / 图片
    await runtimeWin.locator('.el-collapse-item__header', { hasText: '更多信息' }).click();
    await expect(runtimeWin.getByTestId('runtime-space')).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-html')).toContainText('加粗HTML');
    await expect(runtimeWin.getByTestId('runtime-tag')).toContainText('重要');
    await expect(runtimeWin.getByTestId('runtime-image')).toBeVisible();
    const xssFlag = await page.evaluate(() => (window as unknown as Record<string, unknown>).__lcXss);
    expect(xssFlag).toBeUndefined();

    // 表格布局（2 列）
    await expect(runtimeWin.getByTestId('runtime-table')).toBeVisible();
    await expect(runtimeWin.getByTestId('runtime-table').locator('td')).toHaveCount(4);

    // 辅助按钮组：点击执行配置的点击事件脚本
    await runtimeWin.getByTestId('runtime-aux-button-提示一下').click();
    await expect(toastOf(page, '辅助按钮触发')).toBeVisible();

    // 级联选择 / 树选择 / 树形控件 / 穿梭框 交互
    await runtimeWin.getByTestId('runtime-field-area').locator('input').first().click();
    await page.locator('.el-cascader-node:visible', { hasText: '华东' }).first().click();
    await page.keyboard.press('Escape');

    await runtimeWin.getByTestId('runtime-field-category').locator('.el-select__wrapper').first().click();
    await page.locator('.el-tree-node__content:visible', { hasText: '软件' }).first().click();
    await page.keyboard.press('Escape');

    await runtimeWin
      .getByTestId('runtime-field-skills')
      .locator('.el-tree-node__content', { hasText: '前端' })
      .locator('.el-checkbox')
      .click();

    const transfer = runtimeWin.getByTestId('runtime-field-members');
    const firstTransferInput = transfer
      .locator('.el-transfer-panel')
      .first()
      .locator('.el-transfer-panel__item')
      .first()
      .locator('input[type=checkbox]');
    await firstTransferInput.evaluate((el: HTMLInputElement) => el.click());
    const moveRightButton = transfer.locator('.el-transfer__buttons button').last();
    await expect(moveRightButton).toBeEnabled();
    await moveRightButton.click();

    await runtimeWin.getByTestId('runtime-submit').click();
    await expect(runtimeWin.getByTestId('runtime-save-success')).toBeVisible();

    const recordsPage = (await apiGet(request, token, `/api/forms/${created.id}/records?page=1&pageSize=10`)) as {
      list: Array<Record<string, unknown>>;
      total: number;
    };
    expect(recordsPage.total).toBe(1);
    expect(recordsPage.list[0]).toMatchObject({
      title: '布局测试单',
      area: ['east'],
      category: 'sw',
      skills: ['fe'],
      members: ['u1'],
    });
  });

  test('富文本与 HTML 节点经 DOMPurify 清洗：svg/onload、img/onerror 等绕过正则的 payload 不执行（Seam B）', async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const { token } = await adminSession(request);
    const created = (await apiPost(request, token, '/api/forms', {
      name: 'v2安全渲染单',
      fields: [{ name: 'content', label: '富文本', type: 'richText' }],
      layout: [
        { type: 'field', name: 'content' },
        {
          type: 'html',
          content:
            '<b class="lc-html-safe">安全HTML</b><svg/onload="window.__lcXssHtmlSvg=1"><img/src=x/onerror="window.__lcXssHtmlImg=1">',
        },
      ],
      settings: {
        labelPosition: 'right',
        labelWidth: '100px',
        size: 'default',
        hideRequiredAsterisk: false,
        submitButton: { visible: true, text: '' },
        resetButton: { visible: false, text: '' },
      },
    })) as { id: number };
    const menu = (await apiPost(request, token, '/api/menus', {
      name: 'v2安全运行',
      icon: '🛡',
      sort: 18,
      contentType: 'form',
      target: String(created.id),
    })) as { id: number };
    // 模拟历史记录/接口写入的恶意 HTML 值（`<svg/onload>` 与 `<img/src=x/onerror>` 绕过旧的 `\son\w+` 正则）
    const record = (await apiPost(request, token, `/api/forms/${created.id}/records`, {
      content: '<em>富文本内容</em><svg/onload="window.__lcXssRichSvg=1"><img/src=x/onerror="window.__lcXssRichImg=1">',
    })) as { id: number };

    await loginAsAdmin(page);
    await page.goto('/desktop');
    await page.locator(`.desktop-icon[data-menu-id="${menu.id}"]`).dblclick();
    const runtimeWin = page.locator(`[data-testid="window"][data-menu-id="${menu.id}"]`);
    await expect(runtimeWin.getByTestId('form-runtime-view')).toBeVisible();

    // 编辑回显：富文本与 HTML 节点均经 DOMPurify 清洗
    await page.goto(`/desktop?recordId=${record.id}`);
    await expect(runtimeWin.getByTestId('form-runtime-view')).toBeVisible();
    await runtimeWin.getByTestId('window-maximize').click();
    await expect(runtimeWin.getByTestId('runtime-mode')).toHaveText('编辑记录');

    const htmlNode = runtimeWin.getByTestId('runtime-html');
    await expect(htmlNode).toContainText('安全HTML');
    await expect(htmlNode.locator('[onload], [onerror]')).toHaveCount(0);
    const richTextEl = runtimeWin.getByTestId('runtime-richtext-content');
    await expect(richTextEl).toContainText('富文本内容');
    await expect(richTextEl.locator('[onload], [onerror]')).toHaveCount(0);

    await page.waitForTimeout(300);
    const xssExecuted = await page.evaluate(() => {
      const flags = window as unknown as Record<string, unknown>;
      return [flags.__lcXssHtmlSvg, flags.__lcXssHtmlImg, flags.__lcXssRichSvg, flags.__lcXssRichImg].some(
        (value) => value !== undefined,
      );
    });
    expect(xssExecuted).toBe(false);
  });
});
