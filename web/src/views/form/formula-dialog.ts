import {
  FORMULA_FUNCTIONS,
  analyzeFormulaFields,
  parseFormula,
  type FormulaFieldInput,
  type FormulaReferenceIssue,
} from '@/utils/formula';

/**
 * 计算公式可视化弹窗（#112）的纯逻辑：
 * - 35 个白名单函数的分组/签名/中文说明（与 `FORMULA_FUNCTIONS` 同源，只补充展示元数据）；
 * - 字段组件类型中文标签与试算默认示例值；
 * - 表达式着色分词（函数/字段/未知标识符标红）；
 * - IF 条件向导的生成与单个 `IF(...)` 反解析（仅用于直接载入向导）；
 * - 弹窗实时校验（复用共享解析器与跨字段校验，未修改旧公式只警告不阻断）。
 */

export type FormulaFunctionGroup = 'logic' | 'math' | 'text' | 'date';

export interface FormulaFunctionMeta {
  group: FormulaFunctionGroup;
  signature: string;
  description: string;
}

export const FORMULA_FUNCTION_GROUP_ORDER: FormulaFunctionGroup[] = ['logic', 'math', 'text', 'date'];

export const FORMULA_FUNCTION_GROUP_LABELS: Record<FormulaFunctionGroup, string> = {
  logic: '逻辑',
  math: '数学',
  text: '文本',
  date: '日期',
};

/** 35 个白名单函数的中文签名与说明（键集合与 `FORMULA_FUNCTIONS` 完全一致） */
export const FORMULA_FUNCTION_META: Record<string, FormulaFunctionMeta> = {
  IF: { group: 'logic', signature: 'IF(条件, 满足值, 不满足值)', description: '条件成立返回满足值，否则返回不满足值' },
  AND: { group: 'logic', signature: 'AND(条件1, 条件2, …)', description: '所有条件都成立时返回 true' },
  OR: { group: 'logic', signature: 'OR(条件1, 条件2, …)', description: '任一条件成立时返回 true' },
  NOT: { group: 'logic', signature: 'NOT(条件)', description: '条件取反' },
  ISEMPTY: { group: 'logic', signature: 'ISEMPTY(值)', description: '值为空（空串/空数组/null）时返回 true' },
  ROUND: { group: 'math', signature: 'ROUND(数值, 小数位?)', description: '四舍五入到指定小数位（默认 0 位）' },
  FLOOR: { group: 'math', signature: 'FLOOR(数值)', description: '向下取整' },
  CEIL: { group: 'math', signature: 'CEIL(数值)', description: '向上取整' },
  ABS: { group: 'math', signature: 'ABS(数值)', description: '绝对值' },
  SQRT: { group: 'math', signature: 'SQRT(数值)', description: '平方根' },
  POW: { group: 'math', signature: 'POW(底数, 指数)', description: '幂运算' },
  MOD: { group: 'math', signature: 'MOD(被除数, 除数)', description: '取余数' },
  MIN: { group: 'math', signature: 'MIN(数值1, 数值2, …)', description: '取最小值' },
  MAX: { group: 'math', signature: 'MAX(数值1, 数值2, …)', description: '取最大值' },
  SUM: { group: 'math', signature: 'SUM(数值1, 数值2, …)', description: '求和' },
  AVG: { group: 'math', signature: 'AVG(数值1, 数值2, …)', description: '求平均值' },
  NUMBER: { group: 'math', signature: 'NUMBER(值)', description: '转为数字，无法转换时返回 0' },
  LEN: { group: 'text', signature: 'LEN(文本)', description: '文本长度（数组返回元素个数）' },
  CONCAT: { group: 'text', signature: 'CONCAT(文本1, 文本2, …)', description: '拼接多个文本' },
  LEFT: { group: 'text', signature: 'LEFT(文本, 位数)', description: '取左侧指定长度的文本' },
  RIGHT: { group: 'text', signature: 'RIGHT(文本, 位数)', description: '取右侧指定长度的文本' },
  MID: { group: 'text', signature: 'MID(文本, 起始位置, 位数)', description: '从第 N 个字符起取指定长度（从 1 计）' },
  UPPER: { group: 'text', signature: 'UPPER(文本)', description: '转为大写' },
  LOWER: { group: 'text', signature: 'LOWER(文本)', description: '转为小写' },
  TRIM: { group: 'text', signature: 'TRIM(文本)', description: '去除首尾空白' },
  TEXT: { group: 'text', signature: 'TEXT(值)', description: '转为文本' },
  TODAY: { group: 'date', signature: 'TODAY()', description: '当前日期（YYYY-MM-DD）' },
  NOW: { group: 'date', signature: 'NOW()', description: '当前日期时间（YYYY-MM-DD HH:mm:ss）' },
  DATE: { group: 'date', signature: 'DATE(年, 月, 日) / DATE(值)', description: '构造日期或截取日期部分' },
  DATEDIFF: { group: 'date', signature: 'DATEDIFF(日期1, 日期2)', description: '两个日期相差的天数' },
  YEAR: { group: 'date', signature: 'YEAR(日期)', description: '取年份' },
  MONTH: { group: 'date', signature: 'MONTH(日期)', description: '取月份' },
  DAY: { group: 'date', signature: 'DAY(日期)', description: '取日' },
  HOUR: { group: 'date', signature: 'HOUR(日期时间)', description: '取小时' },
  MINUTE: { group: 'date', signature: 'MINUTE(日期时间)', description: '取分钟' },
};

/** 函数插入骨架：非零参函数把光标放在括号内，零参函数放在括号后 */
export function formulaFunctionSnippet(name: string): { text: string; cursorOffsetBack: number } {
  const spec = FORMULA_FUNCTIONS[name.toUpperCase()];
  const text = `${name.toUpperCase()}()`;
  return { text, cursorOffsetBack: spec && spec.max === 0 ? 0 : 1 };
}

/** 字段组件类型（rule.type）→ 中文类型标签（与表单设计器组件命名一致） */
export const FORMULA_FIELD_TYPE_LABELS: Record<string, string> = {
  input: '单行文本',
  textarea: '多行文本',
  password: '密码框',
  inputNumber: '数字',
  rate: '评分',
  slider: '滑块',
  colorPicker: '颜色选择',
  datePicker: '日期',
  dateRange: '日期区间',
  timePicker: '时间',
  timeRange: '时间区间',
  radio: '单选',
  checkbox: '多选',
  select: '下拉单选',
  multiSelect: '下拉多选',
  cascader: '级联选择',
  upload: '上传',
  elTransfer: '穿梭框',
  tree: '树形控件',
  elTreeSelect: '树选择',
  fcEditor: '富文本',
  signaturePad: '手写签名',
  switch: '开关',
  group: '子表单',
  tableForm: '表格表单',
  lcUserSelect: '用户选择',
  lcDeptSelect: '部门选择',
  lcUserPicker: '用户选择器',
  lcDeptPicker: '部门选择器',
  lcRolePicker: '角色选择器',
  lcRelation: '关联表单',
  lcSerial: '流水号',
  lcHidden: '隐藏域',
  lcMention: '提及输入',
  lcSegmented: '分段选择',
  lcId: '编号生成',
  lcCity: '省市区选择',
  lcTdtMap: '天地图选点',
  lcDataSelect: '弹窗选择',
  lcDataTable: '数据表格',
  lcVxeDataTable: 'VXE 数据表格',
  lcNestedTableForm: '嵌套表格表单',
  lcNestedSubTableForm: '嵌套子表表单',
  lcInfiniteTableForm: '无限行表格表单',
};

export function formulaFieldTypeLabel(type: string): string {
  return FORMULA_FIELD_TYPE_LABELS[type] ?? (type || '字段');
}

/** 试算区为引用字段生成的默认示例值（按字段组件类型） */
export function formulaSampleValue(type: string): string {
  switch (type) {
    case 'inputNumber':
    case 'slider':
      return '10';
    case 'rate':
      return '3';
    case 'switch':
      return 'true';
    case 'datePicker':
    case 'dateRange':
      return '2026-01-01';
    case 'timePicker':
    case 'timeRange':
      return '09:00';
    default:
      return '示例';
  }
}

/** 试算输入框文本 → 公式作用域值（布尔/数字/字符串） */
export function formulaTrialScopeValue(raw: string): unknown {
  const text = raw.trim();
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (text !== '' && Number.isFinite(Number(text))) return Number(text);
  return raw;
}

export type FormulaHighlightKind = 'fn' | 'field' | 'bad' | 'num' | 'str' | 'op';

export interface FormulaHighlightToken {
  kind: FormulaHighlightKind;
  text: string;
}

const HIGHLIGHT_SPLIT_RE =
  /(\s+|[A-Za-z_][A-Za-z0-9_]*|\d+(?:\.\d+)?|"[^"]*"|'[^']*'|===|!==|>=|<=|!=|==|<>|&&|\|\||.)/g;

/** 表达式着色分词：白名单函数 / 已知字段 / 未知标识符（bad）/ 数字 / 字符串 / 运算符 */
export function highlightFormula(expression: string, fieldNames: ReadonlySet<string>): FormulaHighlightToken[] {
  if (expression === '') return [];
  const tokens: FormulaHighlightToken[] = [];
  for (const piece of expression.split(HIGHLIGHT_SPLIT_RE)) {
    if (!piece) continue;
    if (/^[A-Za-z_]/.test(piece)) {
      if (FORMULA_FUNCTIONS[piece.toUpperCase()]) {
        tokens.push({ kind: 'fn', text: piece });
      } else if (piece === 'true' || piece === 'false' || piece === 'null') {
        tokens.push({ kind: 'num', text: piece });
      } else if (fieldNames.has(piece)) {
        tokens.push({ kind: 'field', text: piece });
      } else {
        tokens.push({ kind: 'bad', text: piece });
      }
      continue;
    }
    if (/^\d/.test(piece)) {
      tokens.push({ kind: 'num', text: piece });
      continue;
    }
    if (/^["']/.test(piece)) {
      tokens.push({ kind: 'str', text: piece });
      continue;
    }
    tokens.push({ kind: 'op', text: piece });
  }
  return tokens;
}

// ---------------- IF 条件向导 ----------------

export type WizardJoin = 'and' | 'or';

export type WizardOperator = '>' | '>=' | '<' | '<=' | '=' | '!=' | 'empty' | 'notEmpty';

export interface WizardCondition {
  left: string;
  op: WizardOperator;
  right: string;
}

export interface WizardState {
  join: WizardJoin;
  conditions: WizardCondition[];
  thenExpr: string;
  elseExpr: string;
}

export const WIZARD_JOIN_OPTIONS: Array<{ value: WizardJoin; label: string }> = [
  { value: 'and', label: '多条件全部满足（且）' },
  { value: 'or', label: '任一条件满足（或）' },
];

export const WIZARD_OPERATOR_OPTIONS: Array<{ value: WizardOperator; label: string }> = [
  { value: '>', label: '大于 >' },
  { value: '>=', label: '大于等于 >=' },
  { value: '<', label: '小于 <' },
  { value: '<=', label: '小于等于 <=' },
  { value: '=', label: '等于 =' },
  { value: '!=', label: '不等于 !=' },
  { value: 'empty', label: '为空' },
  { value: 'notEmpty', label: '不为空' },
];

export function isUnaryWizardOperator(op: WizardOperator): boolean {
  return op === 'empty' || op === 'notEmpty';
}

/** 向导默认模板：以第一个可用字段作为左值与满足返回值 */
export function defaultWizardState(fields: Array<{ name: string }>): WizardState {
  const first = fields[0]?.name ?? '';
  return {
    join: 'and',
    conditions: [{ left: first, op: '>', right: '0' }],
    thenExpr: first,
    elseExpr: '0',
  };
}

/** 由向导状态生成标准 `IF(...)` 表达式（空条件值回退为 0，空条件回退为 true） */
export function buildWizardFormula(state: WizardState): string {
  const joiner = state.join === 'or' ? ' || ' : ' && ';
  const parts = state.conditions.map((condition) => {
    const left = condition.left.trim() || '0';
    if (condition.op === 'empty') return `ISEMPTY(${left})`;
    if (condition.op === 'notEmpty') return `!ISEMPTY(${left})`;
    const operator = condition.op === '=' ? '==' : condition.op;
    const right = condition.right.trim() || '0';
    return `${left} ${operator} ${right}`;
  });
  const condition = parts.length > 1 ? parts.map((part) => `(${part})`).join(joiner) : parts[0] || 'true';
  return `IF(${condition}, ${state.thenExpr.trim() || '0'}, ${state.elseExpr.trim() || '0'})`;
}

function skipSpaces(text: string, index: number): number {
  let cursor = index;
  while (cursor < text.length && /\s/.test(text[cursor])) cursor += 1;
  return cursor;
}

/** 返回与 openIndex 处左括号匹配的右括号下标；不匹配返回 -1 */
function matchParen(text: string, openIndex: number): number {
  let depth = 0;
  let quote = '';
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** 在括号与引号之外按顶层分隔符切分文本（分隔符按长度优先匹配） */
function splitTopLevel(text: string, separators: string[]): { parts: string[]; used: string[] } {
  const sorted = [...separators].sort((a, b) => b.length - a.length);
  const parts: string[] = [];
  const used: string[] = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === quote) quote = '';
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      i += 1;
      continue;
    }
    if (ch === '(') {
      depth += 1;
      i += 1;
      continue;
    }
    if (ch === ')') {
      depth = Math.max(0, depth - 1);
      i += 1;
      continue;
    }
    if (depth === 0) {
      const sep = sorted.find((candidate) => text.startsWith(candidate, i));
      if (sep) {
        parts.push(text.slice(start, i));
        used.push(sep);
        i += sep.length;
        start = i;
        continue;
      }
    }
    i += 1;
  }
  parts.push(text.slice(start));
  return { parts, used };
}

function stripOuterParens(text: string): string {
  let current = text.trim();
  while (current.startsWith('(') && matchParen(current, 0) === current.length - 1) {
    current = current.slice(1, -1).trim();
  }
  return current;
}

const WIZARD_COMPARE_OPERATORS = ['===', '!==', '>=', '<=', '==', '!=', '<>', '=', '>', '<'];

function parseWizardCondition(raw: string): WizardCondition | null {
  const text = stripOuterParens(raw);
  if (!text) return null;
  const emptyMatch = /^ISEMPTY\s*\(([\s\S]*)\)$/i.exec(text);
  if (emptyMatch && matchParen(text, text.indexOf('(')) === text.length - 1) {
    const left = emptyMatch[1].trim();
    return left ? { left, op: 'empty', right: '' } : null;
  }
  const notEmptyMatch = /^!\s*ISEMPTY\s*\(([\s\S]*)\)$/i.exec(text);
  if (notEmptyMatch && matchParen(text, text.indexOf('(')) === text.length - 1) {
    const left = notEmptyMatch[1].trim();
    return left ? { left, op: 'notEmpty', right: '' } : null;
  }
  const { parts, used } = splitTopLevel(text, WIZARD_COMPARE_OPERATORS);
  if (parts.length !== 2 || used.length !== 1) return null;
  const left = parts[0].trim();
  const right = parts[1].trim();
  if (!left || !right) return null;
  const operator = used[0];
  let op: WizardOperator;
  if (operator === '=' || operator === '==' || operator === '===') op = '=';
  else if (operator === '!=' || operator === '!==' || operator === '<>') op = '!=';
  else op = operator as WizardOperator;
  return { left, op, right };
}

/**
 * 尝试把「单个 `IF(...)` 公式」反解析为向导状态（用于直接载入向导）：
 * 仅当整个表达式是一个 IF 调用且条件可按顶层 `&&`/`||` 与比较/ISEMPTY 拆分时返回状态，否则返回 null。
 */
export function parseSingleIfFormula(expression: string): WizardState | null {
  const text = expression.trim();
  const head = /^IF\s*\(/i.exec(text);
  if (!head) return null;
  const openIndex = skipSpaces(text, head.index + 2);
  if (text[openIndex] !== '(') return null;
  const closeIndex = matchParen(text, openIndex);
  if (closeIndex !== text.length - 1) return null;
  const inner = text.slice(openIndex + 1, closeIndex);
  const { parts } = splitTopLevel(inner, [',']);
  if (parts.length !== 3) return null;
  const [conditionRaw, thenRaw, elseRaw] = parts.map((part) => part.trim());
  const { parts: conditionParts, used } = splitTopLevel(conditionRaw, ['&&', '||']);
  if (used.some((item) => item !== used[0])) return null;
  const join: WizardJoin = used[0] === '||' ? 'or' : 'and';
  const conditions: WizardCondition[] = [];
  for (const part of conditionParts) {
    const parsed = parseWizardCondition(part);
    if (!parsed) return null;
    conditions.push(parsed);
  }
  if (conditions.length === 0) return null;
  return { join, conditions, thenExpr: thenRaw, elseExpr: elseRaw };
}

// ---------------- 弹窗实时校验 ----------------

export interface FormulaAnalysisResult {
  empty: boolean;
  trimmed: string;
  identifiers: string[];
  functions: string[];
  issues: FormulaReferenceIssue[];
  /** 阻断确定的错误（语法错误，或新增/修改公式的引用问题） */
  blocking: FormulaReferenceIssue[];
  /** 未修改旧公式的引用警告（不阻断确定） */
  warnings: FormulaReferenceIssue[];
}

/**
 * 校验某个字段的草稿公式（与服务端保存校验同口径）：
 * - 语法/函数白名单（共享解析器）；
 * - 引用字段存在 / 不自引用 / 不循环引用（跨字段公式图）；
 * - 未修改的旧公式（与既有基线一致）只产生警告、不阻断确定；语法错误仍阻断。
 */
export function analyzeFormulaExpression(
  expression: string,
  fields: FormulaFieldInput[],
  fieldName: string,
  baselineFormula: string,
): FormulaAnalysisResult {
  const trimmed = expression.trim();
  if (trimmed === '') {
    return { empty: true, trimmed, identifiers: [], functions: [], issues: [], blocking: [], warnings: [] };
  }
  const parsed = parseFormula(trimmed);
  const merged: FormulaFieldInput[] = fields.map((field) =>
    field.name === fieldName ? { ...field, computed: trimmed } : { ...field },
  );
  if (!merged.some((field) => field.name === fieldName)) {
    merged.push({ name: fieldName, label: fieldName, computed: trimmed });
  }
  const unchangedLegacy = baselineFormula !== '' && baselineFormula === trimmed;
  const issues = analyzeFormulaFields(merged).filter((issue) => issue.field === fieldName);
  const blocking = issues.filter((issue) => issue.kind === 'syntax' || !unchangedLegacy);
  const warnings = issues.filter((issue) => issue.kind !== 'syntax' && unchangedLegacy);
  return {
    empty: false,
    trimmed,
    identifiers: parsed.identifiers,
    functions: parsed.functions,
    issues,
    blocking,
    warnings,
  };
}
