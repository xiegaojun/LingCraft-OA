import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { MockApplication } from '@eggjs/mock';
import { loginAsAdmin } from '../helpers/auth.ts';
import { closeTestApp, createTestApp, dropBusinessTables, executeSql, queryRows } from '../helpers/database.ts';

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

interface FormFieldBody {
  name: string;
  label: string;
  type: string;
  computed?: string;
  props?: Record<string, unknown>;
  [key: string]: unknown;
}

interface FormItemBody {
  id: number;
  fields: FormFieldBody[];
  rule: Array<Record<string, unknown>>;
  [key: string]: unknown;
}

interface RuleNodeBody {
  field?: string;
  props?: Record<string, unknown>;
  children?: RuleNodeBody[];
  [key: string]: unknown;
}

describe('表单计算公式校验底座：字段存在/自引用/循环引用与旧公式豁免（Seam A）', () => {
  let app: MockApplication;
  let adminToken: string;

  beforeAll(async () => {
    app = await createTestApp();
    adminToken = (await loginAsAdmin(app)).token;
  }, 180_000);

  afterAll(async () => {
    await closeTestApp(app);
  }, 60_000);

  beforeEach(async () => {
    await dropBusinessTables(METADATA_TABLES);
    await executeSql('DELETE FROM form_def');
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

  async function updateForm(id: number, payload: Record<string, unknown>) {
    return withAuth(app.httpRequest().put(`/api/forms/${id}`)).send(payload);
  }

  async function getForm(id: number): Promise<FormItemBody> {
    const res = await withAuth(app.httpRequest().get(`/api/forms/${id}`));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as FormItemBody;
  }

  function findRule(nodes: RuleNodeBody[], field: string): RuleNodeBody | undefined {
    for (const node of nodes) {
      if (node.field === field) {
        return node;
      }
      const props = node.props ?? {};
      const nested = [
        ...(Array.isArray(node.children) ? node.children : []),
        ...(Array.isArray(props.rule) ? (props.rule as RuleNodeBody[]) : []),
      ];
      const found = findRule(nested, field);
      if (found) {
        return found;
      }
    }
    return undefined;
  }

  /**
   * 模拟 #111 之前的存量旧表单：直接改写 form_def 的 fields（computed 读模型）与 rule（props.lcComputed）
   * 为一份历史遗留的坏公式（新的保存接口已不可能写入这类数据）。
   */
  async function writeStoredComputed(formId: number, computedByField: Record<string, string>): Promise<void> {
    const rows = await queryRows<{ fields: unknown; rule: unknown }>('SELECT fields, rule FROM form_def WHERE id = ?', [
      formId,
    ]);
    expect(rows.length).toBe(1);
    const parseJson = (raw: unknown): unknown => (typeof raw === 'string' ? JSON.parse(raw) : raw);
    const fields = parseJson(rows[0].fields) as FormFieldBody[];
    for (const field of fields) {
      if (Object.prototype.hasOwnProperty.call(computedByField, field.name)) {
        field.computed = computedByField[field.name];
      }
    }
    const bundle = parseJson(rows[0].rule) as { rule: RuleNodeBody[]; option: Record<string, unknown> };
    const visit = (nodes: RuleNodeBody[]): void => {
      for (const node of nodes) {
        if (!node || typeof node !== 'object') continue;
        if (
          typeof node.field === 'string' &&
          Object.prototype.hasOwnProperty.call(computedByField, node.field) &&
          node.props &&
          typeof node.props === 'object'
        ) {
          node.props.lcComputed = computedByField[node.field];
        }
        if (Array.isArray(node.children)) visit(node.children);
        if (node.props && Array.isArray(node.props.rule)) visit(node.props.rule as RuleNodeBody[]);
      }
    };
    visit(bundle.rule);
    await executeSql('UPDATE form_def SET fields = ?, rule = ? WHERE id = ?', [
      JSON.stringify(fields),
      JSON.stringify(bundle),
      formId,
    ]);
  }

  test('合法保存：引用主表单字段与白名单函数的公式经 fields 与 rule 两条路径均保存成功', async () => {
    const created = await createFormOk({
      name: '公式合法单',
      fields: [
        { name: 'code', label: '编码', type: 'input' },
        { name: 'amount', label: '金额', type: 'number' },
        { name: 'tax', label: '税额', type: 'number', computed: 'ROUND(amount * 0.1, 2)' },
        {
          name: 'total',
          label: '合计',
          type: 'number',
          computed: 'IF(code == "A", amount + tax, ROUND(amount + tax, 2))',
        },
      ],
    });
    expect(created.fields.find((field) => field.name === 'tax')!.computed).toBe('ROUND(amount * 0.1, 2)');
    expect(created.fields.find((field) => field.name === 'total')!.computed).toBe(
      'IF(code == "A", amount + tax, ROUND(amount + tax, 2))',
    );

    const ruleCreated = await createFormOk({
      name: '公式合法规则单',
      rule: [
        { type: 'input', _fc_drag_tag: 'input', field: 'code', title: '编码' },
        { type: 'inputNumber', _fc_drag_tag: 'inputNumber', field: 'amount', title: '金额' },
        {
          type: 'inputNumber',
          _fc_drag_tag: 'inputNumber',
          field: 'total',
          title: '合计',
          props: { lcComputed: 'SUM(amount, ROUND(amount * 0.1, 2))' },
        },
      ],
    });
    expect(ruleCreated.fields.find((field) => field.name === 'total')!.computed).toBe(
      'SUM(amount, ROUND(amount * 0.1, 2))',
    );
    expect(findRule(ruleCreated.rule as RuleNodeBody[], 'total')!.props).toMatchObject({
      lcComputed: 'SUM(amount, ROUND(amount * 0.1, 2))',
    });
  });

  test('新增公式引用不存在字段（含子表单子字段）返回 400 且提示指明未知字段', async () => {
    const fieldsRes = await createForm({
      name: '未知字段单',
      fields: [
        { name: 'amount', label: '金额', type: 'number' },
        { name: 'total', label: '合计', type: 'number', computed: 'ghost + amount' },
      ],
    });
    expect(fieldsRes.status, JSON.stringify(fieldsRes.body)).toBe(400);
    expect(String(fieldsRes.body.message)).toContain('未知字段');
    expect(String(fieldsRes.body.message)).toContain('ghost');
    expect(String(fieldsRes.body.message)).toContain('字段「合计」');

    const ruleRes = await createForm({
      name: '未知字段规则单',
      rule: [
        { type: 'inputNumber', _fc_drag_tag: 'inputNumber', field: 'amount', title: '金额' },
        {
          type: 'inputNumber',
          _fc_drag_tag: 'inputNumber',
          field: 'total',
          title: '合计',
          props: { lcComputed: 'amount + missing_field' },
        },
      ],
    });
    expect(ruleRes.status, JSON.stringify(ruleRes.body)).toBe(400);
    expect(String(ruleRes.body.message)).toContain('未知字段');
    expect(String(ruleRes.body.message)).toContain('missing_field');

    // 只认主表单字段列名：子表单子字段不能作为公式引用目标
    const subRes = await createForm({
      name: '子字段引用单',
      fields: [
        {
          name: 'items',
          label: '明细',
          type: 'subform',
          subFields: [{ name: 'price', label: '单价', type: 'number', required: false, options: [] }],
        },
        { name: 'total', label: '合计', type: 'number', computed: 'price * 2' },
      ],
    });
    expect(subRes.status, JSON.stringify(subRes.body)).toBe(400);
    expect(String(subRes.body.message)).toContain('未知字段');
    expect(String(subRes.body.message)).toContain('price');

    const list = await withAuth(app.httpRequest().get('/api/forms?pageSize=100'));
    expect((list.body.data as { list: FormItemBody[] }).list).toEqual([]);
  });

  test('新增公式引用自身返回 400 且提示自引用', async () => {
    const fieldsRes = await createForm({
      name: '自引用单',
      fields: [
        { name: 'amount', label: '金额', type: 'number' },
        { name: 'total', label: '合计', type: 'number', computed: 'total + amount' },
      ],
    });
    expect(fieldsRes.status, JSON.stringify(fieldsRes.body)).toBe(400);
    expect(String(fieldsRes.body.message)).toContain('自引用');
    expect(String(fieldsRes.body.message)).toContain('不能引用自身');
    expect(String(fieldsRes.body.message)).toContain('字段「合计」');

    const ruleRes = await createForm({
      name: '自引用规则单',
      rule: [
        {
          type: 'inputNumber',
          _fc_drag_tag: 'inputNumber',
          field: 'total',
          title: '合计',
          props: { lcComputed: 'IF(total > 0, total, 0)' },
        },
      ],
    });
    expect(ruleRes.status, JSON.stringify(ruleRes.body)).toBe(400);
    expect(String(ruleRes.body.message)).toContain('自引用');
  });

  test('新增公式形成循环引用返回 400 且提示循环引用路径', async () => {
    const twoNode = await createForm({
      name: '循环引用单',
      fields: [
        { name: 'a', label: '甲', type: 'number', computed: 'b + 1' },
        { name: 'b', label: '乙', type: 'number', computed: 'a + 1' },
      ],
    });
    expect(twoNode.status, JSON.stringify(twoNode.body)).toBe(400);
    expect(String(twoNode.body.message)).toContain('循环引用');
    expect(String(twoNode.body.message)).toMatch(/a → b → a|b → a → b/);

    const threeNode = await createForm({
      name: '三元循环引用单',
      rule: [
        { type: 'inputNumber', _fc_drag_tag: 'inputNumber', field: 'a', title: '甲', props: { lcComputed: 'c + 1' } },
        { type: 'inputNumber', _fc_drag_tag: 'inputNumber', field: 'b', title: '乙', props: { lcComputed: 'a + 1' } },
        { type: 'inputNumber', _fc_drag_tag: 'inputNumber', field: 'c', title: '丙', props: { lcComputed: 'b + 1' } },
      ],
    });
    expect(threeNode.status, JSON.stringify(threeNode.body)).toBe(400);
    expect(String(threeNode.body.message)).toContain('循环引用');
    expect(String(threeNode.body.message)).toContain('→');
  });

  test('旧公式豁免：未修改的旧公式跳过新增校验，修改后按完整校验拦截', async () => {
    const created = await createFormOk({
      name: '旧公式豁免单',
      fields: [
        { name: 'amount', label: '金额', type: 'number' },
        { name: 'total', label: '合计', type: 'number', computed: 'ROUND(amount * 1.1, 2)' },
        { name: 'note', label: '备注', type: 'input' },
      ],
    });
    // 模拟历史存量：合计引用了已不存在的字段 ghost
    await writeStoredComputed(created.id, { total: 'ghost + 1' });

    // fields 路径：未修改该公式（即便同时调整了其他字段）→ 放行
    const legacyDetail = await getForm(created.id);
    expect(legacyDetail.fields.find((field) => field.name === 'total')!.computed).toBe('ghost + 1');
    const unchangedFields = legacyDetail.fields.map((field) => ({
      name: field.name,
      label: field.label,
      type: field.type,
      computed: field.computed,
      placeholder: '改一下占位提示',
    }));
    const savedFields = await updateForm(created.id, { fields: unchangedFields });
    expect(savedFields.status, JSON.stringify(savedFields.body)).toBe(200);
    expect((savedFields.body.data as FormItemBody).fields.find((field) => field.name === 'total')!.computed).toBe(
      'ghost + 1',
    );

    // rule 路径：原样回存未修改的旧公式 → 放行
    const unchangedRuleRes = await updateForm(created.id, { rule: legacyDetail.rule });
    expect(unchangedRuleRes.status, JSON.stringify(unchangedRuleRes.body)).toBe(200);

    // 修改该公式（仍引用未知字段）→ 按完整校验拦截
    const modifiedFields = legacyDetail.fields.map((field) => ({
      name: field.name,
      label: field.label,
      type: field.type,
      computed: field.name === 'total' ? 'ghost + 2' : field.computed,
    }));
    const modifiedRes = await updateForm(created.id, { fields: modifiedFields });
    expect(modifiedRes.status, JSON.stringify(modifiedRes.body)).toBe(400);
    expect(String(modifiedRes.body.message)).toContain('未知字段');
    expect(String(modifiedRes.body.message)).toContain('ghost');

    // 新增字段的公式不享受豁免（即使旧字段公式仍未修改）
    const withNewField = await updateForm(created.id, {
      fields: [
        ...modifiedFields.map((field) => ({
          ...field,
          computed: field.name === 'total' ? 'ghost + 1' : field.computed,
        })),
        { name: 'extra', label: '附加', type: 'number', computed: 'missing + 1' },
      ],
    });
    expect(withNewField.status, JSON.stringify(withNewField.body)).toBe(400);
    expect(String(withNewField.body.message)).toContain('未知字段');
    expect(String(withNewField.body.message)).toContain('missing');

    // 修改为合法公式 → 保存成功
    const fixedFields = modifiedFields.map((field) => ({
      ...field,
      computed: field.name === 'total' ? 'ROUND(amount * 1.1, 2)' : field.computed,
    }));
    const fixedRes = await updateForm(created.id, { fields: fixedFields });
    expect(fixedRes.status, JSON.stringify(fixedRes.body)).toBe(200);
    expect((fixedRes.body.data as FormItemBody).fields.find((field) => field.name === 'total')!.computed).toBe(
      'ROUND(amount * 1.1, 2)',
    );

    // rule 路径修改公式为合法 → 保存成功
    const ruleDetail = await getForm(created.id);
    const nextRule = JSON.parse(JSON.stringify(ruleDetail.rule)) as RuleNodeBody[];
    const totalRule = findRule(nextRule, 'total')!;
    totalRule.props = { ...(totalRule.props ?? {}), lcComputed: 'amount * 2' };
    const ruleFixedRes = await updateForm(created.id, { rule: nextRule });
    expect(ruleFixedRes.status, JSON.stringify(ruleFixedRes.body)).toBe(200);
    expect((ruleFixedRes.body.data as FormItemBody).fields.find((field) => field.name === 'total')!.computed).toBe(
      'amount * 2',
    );
  });

  test('旧公式豁免边界：未修改的旧自引用/旧循环引用放行，修改任一方即拦截；既有语法校验照常', async () => {
    const created = await createFormOk({
      name: '旧公式边界单',
      fields: [
        { name: 'amount', label: '金额', type: 'number' },
        { name: 'a', label: '甲', type: 'number', computed: 'amount + 1' },
        { name: 'b', label: '乙', type: 'number', computed: 'a + 1' },
      ],
    });
    // 存量旧公式：a 自引用 b + 1 且与 b 形成循环（a → b → a）
    await writeStoredComputed(created.id, { a: 'b + 1' });
    const legacy = await getForm(created.id);

    const unchanged = await updateForm(created.id, { rule: legacy.rule });
    expect(unchanged.status, JSON.stringify(unchanged.body)).toBe(200);

    // 修改 a（仍引用 b）→ 循环引用被拦截（b 虽未修改，仍作为公式图节点参与环检测）
    const modifiedRule = JSON.parse(JSON.stringify(legacy.rule)) as RuleNodeBody[];
    findRule(modifiedRule, 'a')!.props = { ...(findRule(modifiedRule, 'a')!.props ?? {}), lcComputed: 'b + 2' };
    const cycleRes = await updateForm(created.id, { rule: modifiedRule });
    expect(cycleRes.status, JSON.stringify(cycleRes.body)).toBe(400);
    expect(String(cycleRes.body.message)).toContain('循环引用');

    // 修改 a 为自引用 → 拦截
    const selfRule = JSON.parse(JSON.stringify(legacy.rule)) as RuleNodeBody[];
    findRule(selfRule, 'a')!.props = { ...(findRule(selfRule, 'a')!.props ?? {}), lcComputed: 'a * 2' };
    const selfRes = await updateForm(created.id, { rule: selfRule });
    expect(selfRes.status, JSON.stringify(selfRes.body)).toBe(400);
    expect(String(selfRes.body.message)).toContain('自引用');

    // 存量旧公式语法错误：既有语法校验照常拦截（未修改也不豁免）
    await writeStoredComputed(created.id, { a: 'b +' });
    const syntaxLegacy = await getForm(created.id);
    const syntaxRes = await updateForm(created.id, { rule: syntaxLegacy.rule });
    expect(syntaxRes.status, JSON.stringify(syntaxRes.body)).toBe(400);
    expect(String(syntaxRes.body.message)).toContain('公式语法错误');
  });
});
