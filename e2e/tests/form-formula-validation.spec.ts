import { expect, test } from '@playwright/test';
import mysql from 'mysql2/promise';
import {
  adminSession,
  apiGet,
  apiPost,
  cleanupTestData,
  clickDesignerToolbar,
  clickPaletteItem,
  fillControl,
  fillRight,
  loginAsAdmin,
  openDesignerForNewForm,
  windowFor,
} from '../helpers';

/** 票 #111：计算公式校验底座与共享解析器（即时校验状态、保存阻断、旧公式警告可保存） */
test.afterEach(async ({ request }) => {
  await cleanupTestData(request, { forms: true });
});

interface SavedFormBody {
  id: number;
  fields: Array<{ name: string; label: string; computed?: string }>;
  rule: Array<{ field?: string; props?: Record<string, unknown> }>;
}

/**
 * 模拟 #111 之前的存量旧表单：直接改写测试库 form_def 的 fields/rule 中的计算公式，
 * 制造「引用了不存在字段的旧公式」（新的保存接口已不可能写入这类数据）。
 */
async function writeLegacyFormula(formId: number, fieldName: string, formula: string): Promise<void> {
  const dbName = process.env.MYSQL_DATABASE_TEST || 'LingCraft-OA-test';
  if (!(dbName === 'LingCraft-OA-test' || /-test$/i.test(dbName) || /-t\d+$/i.test(dbName))) {
    throw new Error(`拒绝在非隔离测试库执行旧公式夹具：${dbName}`);
  }
  const connection = await mysql.createConnection({
    host: process.env.MYSQL_HOST || '127.0.0.1',
    port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER || 'root',
    password: process.env.MYSQL_PASSWORD || '123456',
    database: dbName,
  });
  try {
    const [rows] = await connection.query('SELECT fields, rule FROM form_def WHERE id = ?', [formId]);
    const parsedFields = (typeof rows[0].fields === 'string' ? JSON.parse(rows[0].fields) : rows[0].fields) as Array<
      Record<string, unknown>
    >;
    for (const field of parsedFields) {
      if (field.name === fieldName) {
        field.computed = formula;
      }
    }
    const bundle = (typeof rows[0].rule === 'string' ? JSON.parse(rows[0].rule) : rows[0].rule) as {
      rule: Array<Record<string, unknown>>;
      option: Record<string, unknown>;
    };
    const visit = (nodes: unknown): void => {
      if (!Array.isArray(nodes)) return;
      for (const node of nodes) {
        if (!node || typeof node !== 'object') continue;
        const entry = node as Record<string, unknown>;
        if (entry.field === fieldName && entry.props && typeof entry.props === 'object') {
          (entry.props as Record<string, unknown>).lcComputed = formula;
        }
        visit(entry.children);
        const props = entry.props as Record<string, unknown> | undefined;
        if (props) visit(props.rule);
      }
    };
    visit(bundle.rule);
    await connection.query('UPDATE form_def SET fields = ?, rule = ? WHERE id = ?', [
      JSON.stringify(parsedFields),
      JSON.stringify(bundle),
      formId,
    ]);
  } finally {
    await connection.end();
  }
}

test.describe('表单计算公式校验（Seam B）：即时校验状态、保存阻断与旧公式豁免', () => {
  test('输入框下方即时显示有效/语法错误/未知字段/自引用/循环引用，存在错误时前端阻断保存', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    await loginAsAdmin(page);
    const designer = await openDesignerForNewForm(page, '公式校验设计单', 'e2e_t111_formula_validate');

    // 金额字段（无公式）
    await clickPaletteItem(designer, '数字');
    await fillRight(designer, '字段 ID', 'amount');
    await fillRight(designer, '字段名称', '金额');

    // 合计字段：在其「LingCraft 扩展 › 计算公式」输入框下方即时显示校验状态
    await clickPaletteItem(designer, '数字');
    await fillRight(designer, '字段 ID', 'total');
    await fillRight(designer, '字段名称', '合计');
    const ext = designer.getByTestId('lc-component-ext');
    await expect(ext).toBeVisible();
    const formulaInput = ext.getByTestId('lc-ext-computed');
    const status = ext.getByTestId('lc-computed-status');

    // 合法公式：引用已存在字段 + 白名单函数
    await fillControl(formulaInput, 'ROUND(amount * 1.1, 2)');
    await expect(status).toHaveAttribute('data-status', 'valid');
    await expect(status).toContainText('✓ 公式有效');

    // 未知字段：显示具体错误，且保存被前端阻断
    await fillControl(formulaInput, 'ghost + amount');
    await expect(status).toHaveAttribute('data-status', 'error');
    await expect(status).toContainText('未知字段');
    await expect(status).toContainText('ghost');
    await clickDesignerToolbar(designer, '保存');
    const designerError = designer.getByTestId('designer-error');
    await expect(designerError).toBeVisible();
    await expect(designerError).toContainText('未知字段');
    await expect(designerError).toContainText('ghost');
    await expect(designer).toBeVisible();

    // 自引用
    await fillControl(formulaInput, 'total + 1');
    await expect(status).toHaveAttribute('data-status', 'error');
    await expect(status).toContainText('自引用');

    // 语法错误（含位置）
    await fillControl(formulaInput, 'amount + )');
    await expect(status).toHaveAttribute('data-status', 'error');
    await expect(status).toContainText('语法错误');
    await expect(status).toContainText('第');

    // 新增字段税额：先引用合计（合法），再把合计改为引用税额形成循环引用
    await fillControl(formulaInput, 'ROUND(amount * 0.1, 2)');
    await expect(status).toHaveAttribute('data-status', 'valid');
    await clickPaletteItem(designer, '数字');
    await fillRight(designer, '字段 ID', 'tax');
    await fillRight(designer, '字段名称', '税额');
    const taxExt = designer.getByTestId('lc-component-ext');
    const taxInput = taxExt.getByTestId('lc-ext-computed');
    const taxStatus = taxExt.getByTestId('lc-computed-status');
    await fillControl(taxInput, 'total + 1');
    await expect(taxStatus).toHaveAttribute('data-status', 'valid');

    // 通过大纲切回合计字段，改为引用税额：循环引用被即时发现且保存被阻断
    await designer.locator('._fc-l-tab').filter({ hasText: '大纲' }).click();
    const totalNode = designer.locator('._fc-tree-node').filter({ hasText: '合计' }).first();
    await expect(totalNode).toBeVisible();
    await totalNode.click();
    const totalExt = designer.getByTestId('lc-component-ext');
    const totalInput = totalExt.getByTestId('lc-ext-computed');
    const totalStatus = totalExt.getByTestId('lc-computed-status');
    await fillControl(totalInput, 'tax + 1');
    await expect(totalStatus).toHaveAttribute('data-status', 'error');
    await expect(totalStatus).toContainText('循环引用');
    await expect(totalStatus).toContainText('→');
    await clickDesignerToolbar(designer, '保存');
    await expect(designerError).toBeVisible();
    await expect(designerError).toContainText('循环引用');

    // 修正为合法公式 → 状态恢复有效，保存成功
    await fillControl(totalInput, 'ROUND(amount * 1.1, 2)');
    await expect(totalStatus).toHaveAttribute('data-status', 'valid');
    await expect(totalStatus).toContainText('✓ 公式有效');
    await clickDesignerToolbar(designer, '保存');
    const designWin = windowFor(page, 'form-design');
    await expect(designWin.getByTestId('form-table')).toBeVisible();

    const forms = (await apiGet(
      request,
      token,
      '/api/forms?pageSize=100',
    )) as unknown as { list: SavedFormBody[] };
    const saved = forms.list.find((form) => form.tableName === 'e2e_t111_formula_validate');
    expect(saved).toBeTruthy();
    expect(saved!.fields.find((field) => field.name === 'total')!.computed).toBe('ROUND(amount * 1.1, 2)');
    expect(saved!.fields.find((field) => field.name === 'tax')!.computed).toBe('total + 1');
  });

  test('未修改的旧公式（引用不存在字段）显示警告但不阻断保存；修改后按完整校验拦截', async ({ page, request }) => {
    test.setTimeout(180_000);
    const { token } = await adminSession(request);
    const form = (await apiPost(request, token, '/api/forms', {
      name: '公式旧公式豁免单',
      tableName: 'e2e_t111_formula_legacy',
      fields: [
        { name: 'amount', label: '金额', type: 'number' },
        { name: 'total', label: '合计', type: 'number', computed: 'ROUND(amount * 1.1, 2)' },
      ],
    })) as SavedFormBody;
    // 模拟历史存量：旧公式引用了已不存在的字段 ghost
    await writeLegacyFormula(form.id, 'total', 'ghost + 1');

    await loginAsAdmin(page);
    await page.getByTestId('desktop-icon-form-design').dblclick();
    const designWin = windowFor(page, 'form-design');
    await expect(designWin).toBeVisible();
    await designWin.getByTestId('window-maximize').click();

    const openEdit = async () => {
      const row = designWin
        .getByTestId('form-table')
        .locator('.el-table__body tbody tr')
        .filter({ hasText: '公式旧公式豁免单' });
      await expect(row).toBeVisible();
      await row.getByTestId('form-edit-btn').click();
      const designer = designWin.getByTestId('form-designer');
      await expect(designer).toBeVisible();
      await designer.locator('._fc-l-tab').filter({ hasText: '大纲' }).click();
      const totalNode = designer.locator('._fc-tree-node').filter({ hasText: '合计' }).first();
      await expect(totalNode).toBeVisible();
      await totalNode.click();
      await expect(designer.getByTestId('lc-component-ext')).toBeVisible();
      return designer;
    };

    // 未修改旧公式：编辑器显示警告（不阻断），保存成功且旧公式原样保留
    let designer = await openEdit();
    let ext = designer.getByTestId('lc-component-ext');
    let status = ext.getByTestId('lc-computed-status');
    await expect(status).toHaveAttribute('data-status', 'warning');
    await expect(status).toContainText('旧公式');
    await expect(status).toContainText('未知字段');
    await expect(status).toContainText('ghost');
    await clickDesignerToolbar(designer, '保存');
    await expect(designWin.getByTestId('form-table')).toBeVisible();
    const savedLegacy = (await apiGet(request, token, `/api/forms/${form.id}`)) as unknown as SavedFormBody;
    expect(savedLegacy.fields.find((field) => field.name === 'total')!.computed).toBe('ghost + 1');

    // 重新打开并修改该公式：改为错误（拦截保存），再改为合法（保存成功）
    designer = await openEdit();
    ext = designer.getByTestId('lc-component-ext');
    const formulaInput = ext.getByTestId('lc-ext-computed');
    status = ext.getByTestId('lc-computed-status');
    await expect(status).toHaveAttribute('data-status', 'warning');

    await fillControl(formulaInput, 'ghost + 2');
    await expect(status).toHaveAttribute('data-status', 'error');
    await expect(status).toContainText('未知字段');
    await expect(status).toContainText('ghost');
    await clickDesignerToolbar(designer, '保存');
    const designerError = designer.getByTestId('designer-error');
    await expect(designerError).toBeVisible();
    await expect(designerError).toContainText('未知字段');
    await expect(designer).toBeVisible();

    await fillControl(formulaInput, 'ROUND(amount, 2)');
    await expect(status).toHaveAttribute('data-status', 'valid');
    await expect(status).toContainText('✓ 公式有效');
    await clickDesignerToolbar(designer, '保存');
    await expect(designWin.getByTestId('form-table')).toBeVisible();
    const savedFixed = (await apiGet(request, token, `/api/forms/${form.id}`)) as unknown as SavedFormBody;
    expect(savedFixed.fields.find((field) => field.name === 'total')!.computed).toBe('ROUND(amount, 2)');
  });
});
