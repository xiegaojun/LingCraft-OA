import { ApiError } from '../../../lib/api_response.ts';
import { isPlainObject } from '../../../lib/validation.ts';
import { assertSafeJsonValue } from '../../form/lib/chart.ts';
import type { FormField } from '../../form/lib/schema.ts';
import { formatDate, formatDateTime } from '../../form/lib/time.ts';

/**
 * 自定义图表（#65）配置辅助：
 * - 单数据源：数据源字段白名单（可多列勾选；未隐藏且非子表单/表格表单族）、
 *   可选排序（字段须在白名单内，方向 asc|desc）与条数上限（1-1000，缺省 1000）；
 *   原始行值规范化（数值/开关/多选数组/日期 YYYY-MM-DD/日期时间 YYYY-MM-DD HH:mm:ss）。
 * - JSON 变量：`variables` 为 `{ 变量名: 表达式 }`，表达式只允许白名单函数
 *   `PLUCK/DISTINCT/SUM/AVG/MIN/MAX/COUNT/SORT/LIMIT/GET` 的嵌套调用、内置变量 `$rows`/`$count`
 *   与其他变量引用 `$变量名`（以及数字/字符串/布尔/null 字面量与裸字段名/裸字符串参数）；
 *   保存时静态校验变量名、函数白名单/参数、PLUCK 字段白名单（数据源字段）与占位符定义；
 *   运行时在服务端按原始行求值（不执行任意 JS），将 option 中整值占位符 `${变量名}` 替换为真实类型
 *   （数组/数字/对象等），子串占位符做字符串插值；内置占位符 `${$rows}`/`${$count}`（别名 `${rows}`/`${count}`）。
 */
export const CUSTOM_SOURCE_LIMIT_MAX = 1000;
export const CUSTOM_SOURCE_LIMIT_DEFAULT = 1000;
export const CUSTOM_SORT_ORDERS = ['asc', 'desc'] as const;
export type CustomSortOrder = (typeof CUSTOM_SORT_ORDERS)[number];

export interface DashboardCustomSort {
  field: string;
  order: CustomSortOrder;
}

export const CUSTOM_VARIABLE_FUNCTIONS = [
  'PLUCK',
  'DISTINCT',
  'SUM',
  'AVG',
  'MIN',
  'MAX',
  'COUNT',
  'SORT',
  'LIMIT',
  'GET',
] as const;
export type CustomVariableFunction = (typeof CUSTOM_VARIABLE_FUNCTIONS)[number];

/** 变量名：Unicode 字母或下划线开头，后可跟字母/数字/下划线（占位符 `${变量名}` 内同名） */
const VARIABLE_NAME_PATTERN = /^[\p{L}_][\p{L}\p{N}_]*$/u;
/** 内置变量/占位符别名（保留名，不可作为变量名） */
const BUILTIN_VARIABLE_NAMES = new Set(['rows', 'count']);
const CUSTOM_VARIABLES_MAX_SIZE = 4000;
const CUSTOM_VARIABLES_MAX_COUNT = 50;
const CUSTOM_PLACEHOLDER_PATTERN = /\$\{([^{}]*)\}/g;
const CUSTOM_WHOLE_PLACEHOLDER_PATTERN = /^\$\{([^{}]*)\}$/;
const EXPRESSION_CALL_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*\s*\(/;

/** 子表单/表格表单族（ADR-0008 单列 JSON 行数组）不参与看板取数，也不作为自定义图表原始行字段 */
const EXCLUDED_SOURCE_FIELD_TYPES = new Set([
  'subform',
  'tableForm',
  'tableFormPro',
  'nestedTableForm',
  'nestedSubTableForm',
  'infiniteTableForm',
]);

export function isCustomSourceFieldAllowed(field: FormField): boolean {
  return !field.hidden && !EXCLUDED_SOURCE_FIELD_TYPES.has(field.type);
}

/** 数据源字段白名单：非空字符串数组，字段须存在、未隐藏且类型允许，不允许重复 */
export function parseCustomFields(value: unknown, fields: FormField[]): string[] {
  if (value === undefined || value === null) {
    throw new ApiError(400, '请选择自定义图表的数据源字段');
  }
  if (!Array.isArray(value)) {
    throw new ApiError(400, '自定义图表的数据源字段格式错误');
  }
  if (value.length === 0) {
    throw new ApiError(400, '请选择自定义图表的数据源字段');
  }
  const byName = new Map(fields.map((field) => [field.name, field]));
  const selected: string[] = [];
  for (const raw of value) {
    if (typeof raw !== 'string' || !raw.trim()) {
      throw new ApiError(400, '自定义图表的数据源字段格式错误');
    }
    const name = raw.trim();
    if (selected.includes(name)) {
      throw new ApiError(400, `数据源字段「${name}」重复`);
    }
    const field = byName.get(name);
    if (!field) {
      throw new ApiError(400, `数据源字段「${name}」不存在`);
    }
    if (field.hidden) {
      throw new ApiError(400, `数据源字段「${field.label}」已隐藏`);
    }
    if (!isCustomSourceFieldAllowed(field)) {
      throw new ApiError(400, `字段「${field.label}」不支持作为数据源字段`);
    }
    selected.push(name);
  }
  return selected;
}

/** 可选排序：field 须在数据源字段白名单内；order 缺省 asc（asc|desc） */
export function parseCustomSort(value: unknown, selectedFields: string[]): DashboardCustomSort | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!isPlainObject(value)) {
    throw new ApiError(400, '排序配置格式错误');
  }
  const rawField = value.field;
  if (rawField === undefined || rawField === null || rawField === '') {
    return undefined;
  }
  if (typeof rawField !== 'string') {
    throw new ApiError(400, '排序配置格式错误');
  }
  const field = rawField.trim();
  if (!selectedFields.includes(field)) {
    throw new ApiError(400, `排序字段「${field}」须在数据源字段中`);
  }
  if (value.order === undefined || value.order === null || value.order === '') {
    return { field, order: 'asc' };
  }
  if (typeof value.order !== 'string' || !(CUSTOM_SORT_ORDERS as readonly string[]).includes(value.order)) {
    throw new ApiError(400, '排序方向不合法');
  }
  return { field, order: value.order as CustomSortOrder };
}

/** 可选条数上限：1-1000 的整数，缺省 1000 */
export function parseCustomLimit(value: unknown): number {
  if (value === undefined || value === null || value === '') {
    return CUSTOM_SOURCE_LIMIT_DEFAULT;
  }
  let num: number;
  if (typeof value === 'number') {
    num = value;
  } else if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    num = Number(value.trim());
  } else {
    num = Number.NaN;
  }
  if (!Number.isInteger(num) || num < 1 || num > CUSTOM_SOURCE_LIMIT_MAX) {
    throw new ApiError(400, `条数上限必须是 1-${CUSTOM_SOURCE_LIMIT_MAX} 的整数`);
  }
  return num;
}

/** 原始行单元格值规范化（按字段类型：数值、开关布尔、多选数组、日期/日期时间字符串等） */
export function normalizeCustomCell(field: FormField, value: unknown): unknown {
  if (value === null || value === undefined) {
    return null;
  }
  switch (field.type) {
    case 'number':
    case 'rate':
    case 'slider': {
      const num = Number(value);
      return Number.isFinite(num) ? num : null;
    }
    case 'switch': {
      if (typeof value === 'boolean') {
        return value;
      }
      if (typeof value === 'string') {
        return value === '1' || value.toLowerCase() === 'true';
      }
      return Boolean(Number(value));
    }
    case 'checkbox':
    case 'multiSelect': {
      if (Array.isArray(value)) {
        return value;
      }
      if (typeof value === 'string') {
        try {
          const parsed = JSON.parse(value) as unknown;
          return Array.isArray(parsed) ? parsed : [];
        } catch {
          return [];
        }
      }
      return [];
    }
    case 'date':
      return formatDate(value) ?? null;
    case 'datetime':
      return formatDateTime(value) ?? null;
    case 'serial':
      return String(value);
    case 'userPicker':
    case 'deptPicker':
    case 'rolePicker': {
      if (Array.isArray(value)) {
        return value.map((item) => Number(item));
      }
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if (trimmed.startsWith('[')) {
          try {
            const parsed = JSON.parse(trimmed) as unknown;
            return Array.isArray(parsed) ? parsed.map((item) => Number(item)) : [];
          } catch {
            return [];
          }
        }
        const num = Number(trimmed);
        return Number.isFinite(num) ? num : trimmed;
      }
      return value;
    }
    case 'userSelect':
    case 'deptSelect':
    case 'relation': {
      const num = Number(value);
      return Number.isFinite(num) ? num : null;
    }
    default:
      if (typeof value === 'bigint') {
        return Number(value);
      }
      if (value instanceof Date) {
        return value.toISOString();
      }
      return value;
  }
}

/** 按数据源字段白名单从原始数据库行提取 `{ 字段: 值 }` */
export function normalizeCustomRow(fields: FormField[], raw: Record<string, unknown>): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  for (const field of fields) {
    row[field.name] = normalizeCustomCell(field, raw[field.name]);
  }
  return row;
}

// ---------- 变量表达式解析（白名单函数调用，不执行任意 JS） ----------

type ExprNode =
  | { kind: 'literal'; value: unknown }
  | { kind: 'variable'; name: string }
  | { kind: 'call'; fn: CustomVariableFunction; args: ExprNode[] };

interface Token {
  type: 'ident' | 'variable' | 'number' | 'string' | 'punct';
  value: string;
}

const FUNCTION_ARITY: Record<CustomVariableFunction, { min: number; max: number }> = {
  PLUCK: { min: 2, max: 2 },
  DISTINCT: { min: 1, max: 1 },
  SUM: { min: 1, max: 1 },
  AVG: { min: 1, max: 1 },
  MIN: { min: 1, max: 1 },
  MAX: { min: 1, max: 1 },
  COUNT: { min: 1, max: 1 },
  SORT: { min: 1, max: 2 },
  LIMIT: { min: 2, max: 2 },
  GET: { min: 2, max: 2 },
};

function expressionSyntaxError(): ApiError {
  return new ApiError(400, '变量表达式语法错误');
}

function isCustomVariableFunction(name: string): name is CustomVariableFunction {
  return (CUSTOM_VARIABLE_FUNCTIONS as readonly string[]).includes(name);
}

function isIdentStart(ch: string): boolean {
  return /[A-Za-z_]/.test(ch);
}

function isIdentPart(ch: string): boolean {
  return /[A-Za-z0-9_]/.test(ch);
}

function unescapeString(raw: string): string {
  let result = '';
  for (let index = 0; index < raw.length; index += 1) {
    const ch = raw[index];
    if (ch !== '\\') {
      result += ch;
      continue;
    }
    index += 1;
    if (index >= raw.length) {
      throw expressionSyntaxError();
    }
    const escaped = raw[index];
    if (escaped === 'n') {
      result += '\n';
    } else if (escaped === 't') {
      result += '\t';
    } else if (escaped === 'r') {
      result += '\r';
    } else {
      result += escaped;
    }
  }
  return result;
}

/** 表达式词法分析：空白忽略；支持 $变量、标识符、数字、单/双引号字符串、括号与逗号 */
function tokenizeExpression(source: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < source.length) {
    const ch = source[index];
    if (/\s/.test(ch)) {
      index += 1;
      continue;
    }
    if (ch === '$') {
      index += 1;
      if (index >= source.length || !/[A-Za-z_]/.test(source[index])) {
        throw expressionSyntaxError();
      }
      const start = index;
      while (index < source.length && isIdentPart(source[index])) {
        index += 1;
      }
      tokens.push({ type: 'variable', value: source.slice(start, index) });
      continue;
    }
    if (isIdentStart(ch)) {
      const start = index;
      while (index < source.length && isIdentPart(source[index])) {
        index += 1;
      }
      tokens.push({ type: 'ident', value: source.slice(start, index) });
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '-' && /[0-9]/.test(source[index + 1] ?? ''))) {
      const start = index;
      index += 1;
      while (index < source.length && /[0-9]/.test(source[index])) {
        index += 1;
      }
      if (source[index] === '.') {
        index += 1;
        if (!/[0-9]/.test(source[index] ?? '')) {
          throw expressionSyntaxError();
        }
        while (index < source.length && /[0-9]/.test(source[index])) {
          index += 1;
        }
      }
      tokens.push({ type: 'number', value: source.slice(start, index) });
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      index += 1;
      const start = index;
      while (index < source.length && source[index] !== quote) {
        if (source[index] === '\\') {
          index += 1;
        }
        index += 1;
      }
      if (index >= source.length) {
        throw expressionSyntaxError();
      }
      tokens.push({ type: 'string', value: unescapeString(source.slice(start, index)) });
      index += 1;
      continue;
    }
    if (ch === '(' || ch === ')' || ch === ',') {
      tokens.push({ type: 'punct', value: ch });
      index += 1;
      continue;
    }
    throw expressionSyntaxError();
  }
  return tokens;
}

class ExpressionParser {
  private index = 0;
  private readonly tokens: Token[];

  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  parse(): ExprNode {
    const node = this.parseExpr();
    if (this.index < this.tokens.length) {
      throw expressionSyntaxError();
    }
    return node;
  }

  private peek(): Token | undefined {
    return this.tokens[this.index];
  }

  private next(): Token | undefined {
    const token = this.tokens[this.index];
    if (token) {
      this.index += 1;
    }
    return token;
  }

  private parseExpr(): ExprNode {
    const token = this.next();
    if (!token) {
      throw expressionSyntaxError();
    }
    if (token.type === 'variable') {
      return { kind: 'variable', name: token.value };
    }
    if (token.type === 'number') {
      return { kind: 'literal', value: Number(token.value) };
    }
    if (token.type === 'string') {
      return { kind: 'literal', value: token.value };
    }
    if (token.type === 'ident') {
      if (token.value === 'true') {
        return { kind: 'literal', value: true };
      }
      if (token.value === 'false') {
        return { kind: 'literal', value: false };
      }
      if (token.value === 'null') {
        return { kind: 'literal', value: null };
      }
      const following = this.peek();
      if (following && following.type === 'punct' && following.value === '(') {
        this.next();
        const fnName = token.value.toUpperCase();
        if (!isCustomVariableFunction(fnName)) {
          throw new ApiError(400, `不支持的变量函数「${token.value}」`);
        }
        const args: ExprNode[] = [];
        const closing = this.peek();
        if (closing && closing.type === 'punct' && closing.value === ')') {
          this.next();
          return { kind: 'call', fn: fnName, args };
        }
        for (;;) {
          args.push(this.parseExpr());
          const separator = this.next();
          if (!separator) {
            throw expressionSyntaxError();
          }
          if (separator.type === 'punct' && separator.value === ')') {
            break;
          }
          if (separator.type !== 'punct' || separator.value !== ',') {
            throw expressionSyntaxError();
          }
          const afterComma = this.peek();
          if (afterComma && afterComma.type === 'punct' && afterComma.value === ')') {
            throw expressionSyntaxError();
          }
        }
        return { kind: 'call', fn: fnName, args };
      }
      // 裸标识符：作为字符串字面量（如 PLUCK 字段名、SORT 方向 asc/desc）
      return { kind: 'literal', value: token.value };
    }
    throw expressionSyntaxError();
  }
}

function parseExpressionString(source: string): ExprNode {
  return new ExpressionParser(tokenizeExpression(source)).parse();
}

/** 可变定义值 → 表达式 AST：函数调用字符串/`$变量` 字符串按表达式解析，其余按 JSON 字面量 */
function parseVariableDefinition(value: unknown): ExprNode {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('$') || EXPRESSION_CALL_PATTERN.test(trimmed)) {
      return parseExpressionString(trimmed);
    }
    return { kind: 'literal', value };
  }
  return { kind: 'literal', value };
}

function staticLiteralString(node: ExprNode): string | null {
  return node.kind === 'literal' && typeof node.value === 'string' ? node.value : null;
}

function staticNonNegativeInteger(node: ExprNode): number | null {
  return node.kind === 'literal' && typeof node.value === 'number' && Number.isInteger(node.value) && node.value >= 0
    ? node.value
    : null;
}

function collectVariableRefs(node: ExprNode, visit: (name: string) => void): void {
  if (node.kind === 'variable') {
    visit(node.name);
    return;
  }
  if (node.kind === 'call') {
    for (const arg of node.args) {
      collectVariableRefs(arg, visit);
    }
  }
}

interface VariableValidationContext {
  variableNames: Set<string>;
  sourceFields: string[];
}

function validateExprNode(node: ExprNode, context: VariableValidationContext): void {
  if (node.kind === 'literal') {
    return;
  }
  if (node.kind === 'variable') {
    if (!BUILTIN_VARIABLE_NAMES.has(node.name) && !context.variableNames.has(node.name)) {
      throw new ApiError(400, `未定义变量「${node.name}」`);
    }
    return;
  }
  const spec = FUNCTION_ARITY[node.fn];
  if (node.args.length < spec.min || node.args.length > spec.max) {
    throw new ApiError(
      400,
      spec.min === spec.max
        ? `函数「${node.fn}」需要 ${spec.min} 个参数`
        : `函数「${node.fn}」需要 ${spec.min}-${spec.max} 个参数`,
    );
  }
  // 先校验静态参数（PLUCK 字段白名单/SORT 方向/LIMIT 上限/GET 下标），再校验子表达式与变量引用
  switch (node.fn) {
    case 'PLUCK': {
      const fieldName = staticLiteralString(node.args[1]);
      if (fieldName === null) {
        throw new ApiError(400, '函数「PLUCK」的字段参数必须是字段名字符串');
      }
      if (!context.sourceFields.includes(fieldName)) {
        throw new ApiError(400, `函数「PLUCK」引用的字段「${fieldName}」须在数据源字段白名单内`);
      }
      break;
    }
    case 'SORT': {
      if (node.args.length === 2) {
        const direction = staticLiteralString(node.args[1]);
        if (direction === null || !CUSTOM_SORT_ORDERS.includes(direction.toLowerCase() as CustomSortOrder)) {
          throw new ApiError(400, '函数「SORT」的排序方向必须是 asc 或 desc');
        }
      }
      break;
    }
    case 'LIMIT': {
      if (staticNonNegativeInteger(node.args[1]) === null) {
        throw new ApiError(400, '函数「LIMIT」的第二个参数必须是非负整数');
      }
      break;
    }
    case 'GET': {
      const key = node.args[1];
      if (staticLiteralString(key) === null && staticNonNegativeInteger(key) === null) {
        throw new ApiError(400, '函数「GET」的第二个参数必须是下标或字段名字符串');
      }
      break;
    }
    default:
      break;
  }
  for (const arg of node.args) {
    validateExprNode(arg, context);
  }
}

function validateVariableCycles(nodes: Map<string, ExprNode>): void {
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (name: string): void => {
    const current = state.get(name);
    if (current === 'done') {
      return;
    }
    if (current === 'visiting') {
      throw new ApiError(400, `变量「${name}」循环引用`);
    }
    state.set(name, 'visiting');
    const node = nodes.get(name);
    if (node) {
      collectVariableRefs(node, (ref) => {
        if (nodes.has(ref)) {
          visit(ref);
        }
      });
    }
    state.set(name, 'done');
  };
  for (const name of nodes.keys()) {
    visit(name);
  }
}

function assertPlaceholderName(rawName: string): string {
  const name = rawName.trim();
  if (!name) {
    throw new ApiError(400, '占位符变量名不能为空');
  }
  const isDollar = name.startsWith('$');
  const bare = isDollar ? name.slice(1) : name;
  if (BUILTIN_VARIABLE_NAMES.has(bare)) {
    return bare;
  }
  if (!VARIABLE_NAME_PATTERN.test(bare)) {
    throw new ApiError(400, `变量名「${name}」不合法`);
  }
  return bare;
}

function validateOptionPlaceholders(value: unknown, variableNames: Set<string>): void {
  if (typeof value === 'string') {
    for (const match of value.matchAll(CUSTOM_PLACEHOLDER_PATTERN)) {
      const bare = assertPlaceholderName(match[1]);
      if (BUILTIN_VARIABLE_NAMES.has(bare)) {
        continue;
      }
      if (!variableNames.has(bare)) {
        throw new ApiError(400, `未定义变量「${bare}」`);
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      validateOptionPlaceholders(item, variableNames);
    }
    return;
  }
  if (isPlainObject(value)) {
    for (const item of Object.values(value)) {
      validateOptionPlaceholders(item, variableNames);
    }
  }
}

/**
 * 校验并规范化 `variables` 变量区（保存/预览/查询共用）：
 * - 必须为普通 JSON 对象（安全 JSON 校验、≤4000 字符、最多 50 个变量）；
 * - 变量名合法且不得为保留名 rows/count；
 * - 表达式仅允许白名单函数（参数个数/静态参数/PLUCK 字段属数据源字段白名单）与已定义变量/内置变量引用，禁止循环引用；
 * - option 中的 `${变量名}` 占位符必须指向已定义变量或内置 $rows/$count（别名 rows/count）。
 * 返回规范化克隆后的变量对象；未提供或为空对象时返回 undefined。
 */
export function parseCustomVariables(
  value: unknown,
  option: Record<string, unknown>,
  sourceFields: string[],
): Record<string, unknown> | undefined {
  if (value === undefined || value === null) {
    validateOptionPlaceholders(option, new Set());
    return undefined;
  }
  if (!isPlainObject(value)) {
    throw new ApiError(400, '自定义图表 variables 必须是 JSON 对象');
  }
  assertSafeJsonValue(value, '自定义图表');
  const serialized = JSON.stringify(value);
  if (serialized.length > CUSTOM_VARIABLES_MAX_SIZE) {
    throw new ApiError(400, `自定义图表 variables 不能超过 ${CUSTOM_VARIABLES_MAX_SIZE} 个字符`);
  }
  const entries = Object.keys(value);
  if (entries.length > CUSTOM_VARIABLES_MAX_COUNT) {
    throw new ApiError(400, `自定义图表变量数量不能超过 ${CUSTOM_VARIABLES_MAX_COUNT} 个`);
  }
  const cloned = JSON.parse(serialized) as Record<string, unknown>;
  const variableNames = new Set(entries);
  const nodes = new Map<string, ExprNode>();
  for (const name of entries) {
    if (!VARIABLE_NAME_PATTERN.test(name)) {
      throw new ApiError(400, `变量名「${name}」不合法`);
    }
    if (BUILTIN_VARIABLE_NAMES.has(name)) {
      throw new ApiError(400, `变量名「${name}」为系统保留`);
    }
    nodes.set(name, parseVariableDefinition(cloned[name]));
  }
  const context: VariableValidationContext = { variableNames, sourceFields };
  for (const node of nodes.values()) {
    validateExprNode(node, context);
  }
  validateVariableCycles(nodes);
  validateOptionPlaceholders(option, variableNames);
  if (entries.length === 0) {
    return undefined;
  }
  return cloned;
}

// ---------- 变量求值与占位符替换 ----------

function cloneJsonValue(value: unknown): unknown {
  if (value === undefined) {
    return null;
  }
  return JSON.parse(JSON.stringify(value)) as unknown;
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim() !== '' && /^-?\d+(\.\d+)?$/.test(value.trim())) {
    return Number(value.trim());
  }
  return null;
}

function expectArrayArg(value: unknown, fn: CustomVariableFunction): unknown[] {
  if (!Array.isArray(value)) {
    throw new ApiError(400, `函数「${fn}」的第一个参数必须是数组`);
  }
  return value;
}

function compareSortValues(left: unknown, right: unknown): number {
  const leftNum = toFiniteNumber(left);
  const rightNum = toFiniteNumber(right);
  if (leftNum !== null && rightNum !== null) {
    return leftNum - rightNum;
  }
  const leftText = String(left);
  const rightText = String(right);
  if (leftText === rightText) {
    return 0;
  }
  return leftText < rightText ? -1 : 1;
}

function applyVariableFunction(fn: CustomVariableFunction, args: unknown[]): unknown {
  switch (fn) {
    case 'PLUCK': {
      const rows = expectArrayArg(args[0], 'PLUCK');
      if (typeof args[1] !== 'string') {
        throw new ApiError(400, '函数「PLUCK」的字段参数必须是字段名字符串');
      }
      const field = args[1];
      return rows.map((row) => (isPlainObject(row) && row[field] !== undefined ? row[field] : null));
    }
    case 'DISTINCT': {
      const list = expectArrayArg(args[0], 'DISTINCT');
      const seen = new Set<string>();
      const result: unknown[] = [];
      for (const item of list) {
        const key =
          item !== null && typeof item === 'object' ? `json:${JSON.stringify(item)}` : `${typeof item}:${String(item)}`;
        if (!seen.has(key)) {
          seen.add(key);
          result.push(item);
        }
      }
      return result;
    }
    case 'SUM': {
      const list = expectArrayArg(args[0], 'SUM');
      let sum = 0;
      for (const item of list) {
        const num = toFiniteNumber(item);
        if (num !== null) {
          sum += num;
        }
      }
      return sum;
    }
    case 'AVG': {
      const list = expectArrayArg(args[0], 'AVG');
      let sum = 0;
      let count = 0;
      for (const item of list) {
        const num = toFiniteNumber(item);
        if (num !== null) {
          sum += num;
          count += 1;
        }
      }
      return count === 0 ? null : sum / count;
    }
    case 'MIN':
    case 'MAX': {
      const list = expectArrayArg(args[0], fn);
      const values = list.filter((item) => item !== null && item !== undefined);
      if (values.length === 0) {
        return null;
      }
      if (values.every((item) => toFiniteNumber(item) !== null)) {
        const numbers = values.map((item) => toFiniteNumber(item) as number);
        return fn === 'MIN' ? Math.min(...numbers) : Math.max(...numbers);
      }
      let best = values[0];
      for (const value of values.slice(1)) {
        const leftText = String(value);
        const bestText = String(best);
        if (fn === 'MIN' ? leftText < bestText : leftText > bestText) {
          best = value;
        }
      }
      return best;
    }
    case 'COUNT': {
      const target = args[0];
      if (Array.isArray(target)) {
        return target.length;
      }
      if (typeof target === 'string') {
        return target.length;
      }
      if (isPlainObject(target)) {
        return Object.keys(target).length;
      }
      if (target === null || target === undefined) {
        return 0;
      }
      return 1;
    }
    case 'SORT': {
      const list = [...expectArrayArg(args[0], 'SORT')];
      let direction: CustomSortOrder = 'asc';
      if (args.length > 1) {
        if (typeof args[1] !== 'string' || !CUSTOM_SORT_ORDERS.includes(args[1].toLowerCase() as CustomSortOrder)) {
          throw new ApiError(400, '函数「SORT」的排序方向必须是 asc 或 desc');
        }
        direction = args[1].toLowerCase() as CustomSortOrder;
      }
      const sign = direction === 'desc' ? -1 : 1;
      list.sort((left, right) => {
        if (left === null || left === undefined) {
          return right === null || right === undefined ? 0 : 1;
        }
        if (right === null || right === undefined) {
          return -1;
        }
        return compareSortValues(left, right) * sign;
      });
      return list;
    }
    case 'LIMIT': {
      const list = expectArrayArg(args[0], 'LIMIT');
      const count = typeof args[1] === 'number' ? args[1] : toFiniteNumber(args[1]);
      if (count === null || !Number.isInteger(count) || count < 0) {
        throw new ApiError(400, '函数「LIMIT」的第二个参数必须是非负整数');
      }
      return list.slice(0, count);
    }
    case 'GET': {
      const target = args[0];
      const key = args[1];
      if (Array.isArray(target)) {
        let index = Number.NaN;
        if (typeof key === 'number') {
          index = key;
        } else if (typeof key === 'string' && /^\d+$/.test(key.trim())) {
          index = Number(key.trim());
        }
        if (!Number.isInteger(index) || index < 0) {
          throw new ApiError(400, '函数「GET」的下标必须是非负整数');
        }
        return index < target.length ? target[index] : null;
      }
      if (isPlainObject(target)) {
        const field = typeof key === 'string' ? key : String(key);
        return target[field] === undefined ? null : target[field];
      }
      if (target === null || target === undefined) {
        return null;
      }
      throw new ApiError(400, '函数「GET」的第一个参数必须是数组或对象');
    }
    default:
      throw new ApiError(400, `不支持的变量函数「${String(fn)}」`);
  }
}

function stringifyPlaceholderValue(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return JSON.stringify(value);
}

/**
 * 服务端求值自定义图表 option：按 variables 白名单表达式对原始行（$rows）与筛选匹配总数（$count）求值，
 * 递归替换 option 中字符串占位符 `${变量名}`：
 * - 整值匹配（字符串恰为一个占位符）替换为真实类型值（数组/数字/对象/布尔/null 等）；
 * - 子串匹配做字符串插值（数组/对象按 JSON 字符串、null 为空串）；
 * 不执行任意 JS；求值/类型错误抛出 400（带变量名）。
 */
export function evaluateCustomOption(
  config: { option: Record<string, unknown>; variables?: Record<string, unknown> },
  rows: Record<string, unknown>[],
  count: number,
): Record<string, unknown> {
  const variables = config.variables ?? {};
  const names = Object.keys(variables);
  const nodes = new Map<string, ExprNode>();
  for (const name of names) {
    nodes.set(name, parseVariableDefinition(variables[name]));
  }
  const cache = new Map<string, unknown>();
  const resolving = new Set<string>();

  const resolveVariable = (name: string): unknown => {
    if (BUILTIN_VARIABLE_NAMES.has(name)) {
      return name === 'rows' ? rows : count;
    }
    if (cache.has(name)) {
      return cache.get(name);
    }
    if (resolving.has(name)) {
      throw new ApiError(400, `变量「${name}」循环引用`);
    }
    const node = nodes.get(name);
    if (!node) {
      throw new ApiError(400, `未定义变量「${name}」`);
    }
    resolving.add(name);
    let value: unknown;
    try {
      value = evalExprNode(node);
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.message.startsWith('变量「')) {
          throw error;
        }
        throw new ApiError(400, `变量「${name}」求值失败：${error.message}`);
      }
      throw new ApiError(400, `变量「${name}」求值失败：表达式求值错误`);
    } finally {
      resolving.delete(name);
    }
    cache.set(name, value);
    return value;
  };

  const evalExprNode = (node: ExprNode): unknown => {
    if (node.kind === 'literal') {
      return node.value;
    }
    if (node.kind === 'variable') {
      return resolveVariable(node.name);
    }
    return applyVariableFunction(
      node.fn,
      node.args.map((arg) => evalExprNode(arg)),
    );
  };

  for (const name of names) {
    resolveVariable(name);
  }

  const resolvePlaceholder = (rawInner: string): unknown => {
    const bare = assertPlaceholderName(rawInner);
    return resolveVariable(bare);
  };

  const substitute = (value: unknown): unknown => {
    if (typeof value === 'string') {
      const whole = CUSTOM_WHOLE_PLACEHOLDER_PATTERN.exec(value);
      if (whole) {
        return cloneJsonValue(resolvePlaceholder(whole[1]));
      }
      return value.replace(CUSTOM_PLACEHOLDER_PATTERN, (_match, inner: string) =>
        stringifyPlaceholderValue(resolvePlaceholder(inner)),
      );
    }
    if (Array.isArray(value)) {
      return value.map((item) => substitute(item));
    }
    if (isPlainObject(value)) {
      const result: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value)) {
        result[key] = substitute(item);
      }
      return result;
    }
    return value;
  };

  return substitute(config.option) as Record<string, unknown>;
}
