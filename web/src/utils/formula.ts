/**
 * 表单公式/条件表达式共享解析器与求值器（安全白名单，不执行任意 JS）：与 server/app/module/form/lib/formula.ts 语法一致。
 * 支持数字/字符串/布尔/null 字面量、字段标识符（从表单值 map 取值）、白名单函数、
 * 一元 + - !、算术 + - * / %、比较 > >= < <= == != = <> === !==、逻辑 && ||、三元 cond ? a : b。
 *
 * 解析能力（`parseFormula`）供设计器校验、着色与报错定位共享：
 * - 返回语法错误与出错位置（从 1 开始的字符位置）；
 * - 返回表达式引用到的字段标识符列表（按出现顺序去重）；
 * - 返回调用的白名单函数列表（大写、按出现顺序去重）。
 */
type FormulaValue = unknown;

/** 35 个白名单函数（与服务端 FORMULA_FUNCTIONS 镜像一致：min/max 为参数个数范围） */
export const FORMULA_FUNCTIONS: Record<string, { min: number; max: number }> = {
  IF: { min: 3, max: 3 },
  AND: { min: 1, max: 64 },
  OR: { min: 1, max: 64 },
  NOT: { min: 1, max: 1 },
  ISEMPTY: { min: 1, max: 1 },
  LEN: { min: 1, max: 1 },
  CONCAT: { min: 1, max: 32 },
  LEFT: { min: 2, max: 2 },
  RIGHT: { min: 2, max: 2 },
  MID: { min: 3, max: 3 },
  UPPER: { min: 1, max: 1 },
  LOWER: { min: 1, max: 1 },
  TRIM: { min: 1, max: 1 },
  TEXT: { min: 1, max: 1 },
  NUMBER: { min: 1, max: 1 },
  ROUND: { min: 1, max: 2 },
  FLOOR: { min: 1, max: 1 },
  CEIL: { min: 1, max: 1 },
  ABS: { min: 1, max: 1 },
  SQRT: { min: 1, max: 1 },
  POW: { min: 2, max: 2 },
  MOD: { min: 2, max: 2 },
  MIN: { min: 1, max: 64 },
  MAX: { min: 1, max: 64 },
  SUM: { min: 1, max: 64 },
  AVG: { min: 1, max: 64 },
  TODAY: { min: 0, max: 0 },
  NOW: { min: 0, max: 0 },
  DATE: { min: 1, max: 3 },
  DATEDIFF: { min: 2, max: 2 },
  YEAR: { min: 1, max: 1 },
  MONTH: { min: 1, max: 1 },
  DAY: { min: 1, max: 1 },
  HOUR: { min: 1, max: 1 },
  MINUTE: { min: 1, max: 1 },
};

export const FORMULA_MAX_LENGTH = 2000;
const MAX_DEPTH = 64;

export interface FormulaParseError {
  /** 中文错误描述（含位置提示，与服务端文案口径一致） */
  message: string;
  /** 出错字符位置（从 1 开始；无法定位时为 null） */
  position: number | null;
}

export interface FormulaParseResult {
  ok: boolean;
  error: FormulaParseError | null;
  /** 表达式引用到的字段标识符（按出现顺序去重；函数名与字面量不计入） */
  identifiers: string[];
  /** 表达式调用的白名单函数（大写、按出现顺序去重） */
  functions: string[];
}

class FormulaSyntaxError extends Error {
  readonly position: number | null;

  constructor(message: string, position: number | null = null) {
    super(message);
    this.name = 'FormulaSyntaxError';
    this.position = position;
  }
}

interface Token {
  type: 'number' | 'string' | 'ident' | 'op' | 'eof';
  value: string;
  pos: number;
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      const start = i;
      while (i < source.length && /[0-9]/.test(source[i])) i += 1;
      if (source[i] === '.' && /[0-9]/.test(source[i + 1] ?? '')) {
        i += 1;
        while (i < source.length && /[0-9]/.test(source[i])) i += 1;
      }
      tokens.push({ type: 'number', value: source.slice(start, i), pos: start });
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const start = i;
      i += 1;
      let text = '';
      let closed = false;
      while (i < source.length) {
        const cur = source[i];
        if (cur === '\\') {
          const next = source[i + 1];
          if (next === undefined) break;
          text += next === 'n' ? '\n' : next === 't' ? '\t' : next;
          i += 2;
          continue;
        }
        if (cur === quote) {
          closed = true;
          i += 1;
          break;
        }
        text += cur;
        i += 1;
      }
      if (!closed) {
        throw new FormulaSyntaxError(`第 ${start + 1} 个字符处的字符串未闭合`, start + 1);
      }
      tokens.push({ type: 'string', value: text, pos: start });
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < source.length && /[A-Za-z0-9_]/.test(source[i])) i += 1;
      tokens.push({ type: 'ident', value: source.slice(start, i), pos: start });
      continue;
    }
    const three = source.slice(i, i + 3);
    const two = source.slice(i, i + 2);
    if (three === '===' || three === '!==') {
      tokens.push({ type: 'op', value: three, pos: i });
      i += 3;
      continue;
    }
    if (['>=', '<=', '==', '!=', '<>', '&&', '||'].includes(two)) {
      tokens.push({ type: 'op', value: two, pos: i });
      i += 2;
      continue;
    }
    if ('+-*/%()<?:,!><='.includes(ch)) {
      tokens.push({ type: 'op', value: ch, pos: i });
      i += 1;
      continue;
    }
    throw new FormulaSyntaxError(`第 ${i + 1} 个字符处存在非法字符「${ch}」`, i + 1);
  }
  tokens.push({ type: 'eof', value: '', pos: source.length });
  return tokens;
}

type AstNode =
  | { kind: 'literal'; value: FormulaValue }
  | { kind: 'ident'; name: string }
  | { kind: 'call'; name: string; args: AstNode[] }
  | { kind: 'unary'; op: string; operand: AstNode }
  | { kind: 'binary'; op: string; left: AstNode; right: AstNode }
  | { kind: 'ternary'; test: AstNode; consequent: AstNode; alternate: AstNode };

class FormulaParser {
  private index = 0;

  private readonly tokens: Token[];

  /** 表达式引用到的字段标识符（按出现顺序去重） */
  readonly identifiers: string[] = [];

  /** 表达式调用的白名单函数（大写、按出现顺序去重） */
  readonly functions: string[] = [];

  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  private peek(): Token {
    return this.tokens[this.index];
  }

  private next(): Token {
    return this.tokens[this.index++];
  }

  private isOp(values: string[]): boolean {
    const token = this.peek();
    return token.type === 'op' && values.includes(token.value);
  }

  private expectOp(op: string): void {
    const token = this.next();
    if (token.type !== 'op' || token.value !== op) {
      throw new FormulaSyntaxError(`第 ${token.pos + 1} 个字符处应为「${op}」`, token.pos + 1);
    }
  }

  private recordIdentifier(name: string): void {
    if (!this.identifiers.includes(name)) {
      this.identifiers.push(name);
    }
  }

  private recordFunction(name: string): void {
    if (!this.functions.includes(name)) {
      this.functions.push(name);
    }
  }

  parse(): AstNode {
    const node = this.parseExpr(0);
    const rest = this.peek();
    if (rest.type !== 'eof') {
      throw new FormulaSyntaxError(`第 ${rest.pos + 1} 个字符处无法识别「${rest.value || '表达式'}」`, rest.pos + 1);
    }
    return node;
  }

  private parseExpr(depth: number): AstNode {
    if (depth > MAX_DEPTH) {
      throw new FormulaSyntaxError('表达式嵌套过深', null);
    }
    const test = this.parseOr(depth + 1);
    if (this.isOp(['?'])) {
      this.next();
      const consequent = this.parseExpr(depth + 1);
      this.expectOp(':');
      const alternate = this.parseExpr(depth + 1);
      return { kind: 'ternary', test, consequent, alternate };
    }
    return test;
  }

  private parseOr(depth: number): AstNode {
    let left = this.parseAnd(depth);
    while (this.isOp(['||'])) {
      this.next();
      left = { kind: 'binary', op: '||', left, right: this.parseAnd(depth) };
    }
    return left;
  }

  private parseAnd(depth: number): AstNode {
    let left = this.parseCompare(depth);
    while (this.isOp(['&&'])) {
      this.next();
      left = { kind: 'binary', op: '&&', left, right: this.parseCompare(depth) };
    }
    return left;
  }

  private parseCompare(depth: number): AstNode {
    let left = this.parseAdditive(depth);
    while (this.isOp(['>', '>=', '<', '<=', '==', '=', '!=', '<>', '===', '!=='])) {
      const op = this.next().value;
      left = { kind: 'binary', op, left, right: this.parseAdditive(depth) };
    }
    return left;
  }

  private parseAdditive(depth: number): AstNode {
    let left = this.parseMultiplicative(depth);
    while (this.isOp(['+', '-'])) {
      const op = this.next().value;
      left = { kind: 'binary', op, left, right: this.parseMultiplicative(depth) };
    }
    return left;
  }

  private parseMultiplicative(depth: number): AstNode {
    let left = this.parseUnary(depth);
    while (this.isOp(['*', '/', '%'])) {
      const op = this.next().value;
      left = { kind: 'binary', op, left, right: this.parseUnary(depth) };
    }
    return left;
  }

  private parseUnary(depth: number): AstNode {
    if (this.isOp(['!', '-', '+'])) {
      const op = this.next().value;
      return { kind: 'unary', op, operand: this.parseUnary(depth + 1) };
    }
    return this.parsePrimary(depth);
  }

  private parsePrimary(depth: number): AstNode {
    const token = this.next();
    if (token.type === 'number') {
      return { kind: 'literal', value: Number(token.value) };
    }
    if (token.type === 'string') {
      return { kind: 'literal', value: token.value };
    }
    if (token.type === 'ident') {
      if (token.value === 'true') return { kind: 'literal', value: true };
      if (token.value === 'false') return { kind: 'literal', value: false };
      if (token.value === 'null') return { kind: 'literal', value: null };
      if (this.isOp(['('])) {
        const upper = token.value.toUpperCase();
        const spec = FORMULA_FUNCTIONS[upper];
        if (!spec) {
          throw new FormulaSyntaxError(`第 ${token.pos + 1} 个字符处不支持的公式函数「${token.value}」`, token.pos + 1);
        }
        this.recordFunction(upper);
        this.next();
        const args: AstNode[] = [];
        if (!this.isOp([')'])) {
          args.push(this.parseExpr(depth + 1));
          while (this.isOp([','])) {
            this.next();
            args.push(this.parseExpr(depth + 1));
          }
        }
        this.expectOp(')');
        if (args.length < spec.min || args.length > spec.max) {
          const expected = spec.min === spec.max ? String(spec.min) : `${spec.min}-${spec.max}`;
          throw new FormulaSyntaxError(
            `第 ${token.pos + 1} 个字符处函数 ${upper} 需要 ${expected} 个参数`,
            token.pos + 1,
          );
        }
        return { kind: 'call', name: upper, args };
      }
      this.recordIdentifier(token.value);
      return { kind: 'ident', name: token.value };
    }
    if (token.type === 'op' && token.value === '(') {
      const inner = this.parseExpr(depth + 1);
      this.expectOp(')');
      return inner;
    }
    if (token.type === 'eof') {
      throw new FormulaSyntaxError('表达式不完整', null);
    }
    throw new FormulaSyntaxError(`第 ${token.pos + 1} 个字符处存在意外符号「${token.value}」`, token.pos + 1);
  }
}

/**
 * 解析公式表达式（共享解析器）：返回语法错误与位置、引用到的字段标识符、调用的白名单函数；
 * 语法、函数白名单与参数个数口径与服务端 `parseFormula` 镜像一致。
 */
export function parseFormula(expression: string): FormulaParseResult {
  try {
    if (expression.length > FORMULA_MAX_LENGTH) {
      throw new FormulaSyntaxError(`公式长度不能超过 ${FORMULA_MAX_LENGTH} 个字符`, null);
    }
    const parser = new FormulaParser(tokenize(expression));
    parser.parse();
    return { ok: true, error: null, identifiers: [...parser.identifiers], functions: [...parser.functions] };
  } catch (error) {
    if (error instanceof FormulaSyntaxError) {
      return {
        ok: false,
        error: { message: error.message, position: error.position },
        identifiers: [],
        functions: [],
      };
    }
    throw error;
  }
}

export interface FormulaFieldInput {
  name: string;
  label?: string;
  /** 字段组件类型（rule.type；供公式弹窗展示类型标签与试算默认值） */
  type?: string;
  computed?: string | null;
}

export type FormulaReferenceIssueKind = 'syntax' | 'unknown-field' | 'self-reference' | 'circular-reference';

export interface FormulaReferenceIssue {
  /** 出问题的公式所在字段列名 */
  field: string;
  /** 字段显示名（缺省回退列名） */
  label: string;
  kind: FormulaReferenceIssueKind;
  /** 完整中文提示（与服务端错误文案口径一致） */
  message: string;
  /** 语法错误位置（从 1 开始；仅 syntax 有值） */
  position?: number | null;
  /** 未知字段/自引用涉及的标识符 */
  identifier?: string;
  /** 循环引用路径（如 ['a', 'b', 'a']） */
  cycle?: string[];
}

export interface AnalyzeFormulaFieldsOptions {
  /** 未修改的旧公式字段集合：跳过引用存在/自引用/循环引用校验（语法校验照常） */
  skipReferenceCheck?: ReadonlySet<string>;
}

function formulaLabelOf(field: { name: string; label?: string }): string {
  const label = typeof field.label === 'string' ? field.label.trim() : '';
  return label || field.name;
}

/**
 * 跨字段校验一组主表单字段的计算公式（与服务端 `analyzeFormulaFields` 镜像）：
 * - 语法/函数白名单（parseFormula）；
 * - 引用字段必须存在（只认主表单字段列名）；
 * - 不能引用自身（自引用）；
 * - 不能形成循环引用（跨字段公式图，检测经过本次校验公式字段的环）。
 */
export function analyzeFormulaFields(
  fields: FormulaFieldInput[],
  options: AnalyzeFormulaFieldsOptions = {},
): FormulaReferenceIssue[] {
  const issues: FormulaReferenceIssue[] = [];
  const fieldByName = new Map<string, FormulaFieldInput>();
  for (const field of fields) {
    fieldByName.set(field.name, field);
  }
  const expressionByField = new Map<string, string>();
  for (const field of fields) {
    const expression = typeof field.computed === 'string' ? field.computed.trim() : '';
    if (expression !== '') {
      expressionByField.set(field.name, expression);
    }
  }
  const parsed = new Map<string, FormulaParseResult>();
  for (const field of fields) {
    const expression = expressionByField.get(field.name);
    if (!expression) {
      continue;
    }
    const result = parseFormula(expression);
    parsed.set(field.name, result);
    if (!result.ok && result.error) {
      const label = formulaLabelOf(field);
      issues.push({
        field: field.name,
        label,
        kind: 'syntax',
        position: result.error.position,
        message: `字段「${label}」公式语法错误：${result.error.message}`,
      });
    }
  }

  const skip = options.skipReferenceCheck ?? new Set<string>();
  for (const field of fields) {
    if (skip.has(field.name)) {
      continue;
    }
    const result = parsed.get(field.name);
    if (!result || !result.ok) {
      continue;
    }
    const label = formulaLabelOf(field);
    for (const identifier of result.identifiers) {
      if (identifier === field.name) {
        issues.push({
          field: field.name,
          label,
          kind: 'self-reference',
          identifier,
          message: `字段「${label}」的公式存在自引用：不能引用自身`,
        });
        continue;
      }
      if (!fieldByName.has(identifier)) {
        issues.push({
          field: field.name,
          label,
          kind: 'unknown-field',
          identifier,
          message: `字段「${label}」的公式引用了未知字段「${identifier}」`,
        });
      }
    }
  }

  // 跨字段公式图：边为「公式字段 → 其引用到且自身也有公式的字段」
  const adjacency = new Map<string, string[]>();
  for (const [name, result] of parsed.entries()) {
    if (!result.ok) {
      continue;
    }
    const next = result.identifiers.filter((identifier) => identifier !== name && expressionByField.has(identifier));
    adjacency.set(name, next);
  }
  const findCycle = (start: string): string[] | null => {
    const stack: string[] = [];
    const onPath = new Set<string>();
    const visit = (node: string): string[] | null => {
      stack.push(node);
      onPath.add(node);
      for (const next of adjacency.get(node) ?? []) {
        if (next === start) {
          return [...stack, start];
        }
        if (onPath.has(next) || !adjacency.has(next)) {
          continue;
        }
        const found = visit(next);
        if (found) {
          return found;
        }
      }
      stack.pop();
      onPath.delete(node);
      return null;
    };
    return visit(start);
  };
  for (const field of fields) {
    if (skip.has(field.name)) {
      continue;
    }
    if (!parsed.get(field.name)?.ok) {
      continue;
    }
    const cycle = findCycle(field.name);
    if (cycle) {
      const label = formulaLabelOf(field);
      issues.push({
        field: field.name,
        label,
        kind: 'circular-reference',
        cycle,
        message: `字段「${label}」的公式存在循环引用：${cycle.join(' → ')}`,
      });
    }
  }
  return issues;
}

/** 设计器规则节点可识别的字段组件类型（与服务端派生口径一致：容器内字段也算主表单字段，子表单子字段不算） */
const FORMULA_FIELD_RULE_TYPES = new Set([
  'input',
  'textarea',
  'password',
  'inputNumber',
  'rate',
  'slider',
  'colorPicker',
  'datePicker',
  'dateRange',
  'timePicker',
  'timeRange',
  'radio',
  'checkbox',
  'select',
  'multiSelect',
  'cascader',
  'upload',
  'elTransfer',
  'tree',
  'elTreeSelect',
  'fcEditor',
  'signaturePad',
  'switch',
  'group',
  'tableForm',
  'lcUserSelect',
  'lcDeptSelect',
  'lcUserPicker',
  'lcDeptPicker',
  'lcRolePicker',
  'lcRelation',
  'lcSerial',
  'lcHidden',
  'lcMention',
  'lcSegmented',
  'lcId',
  'lcCity',
  'lcTdtMap',
  'lcDataSelect',
  'lcDataTable',
  'lcVxeDataTable',
  'lcNestedTableForm',
  'lcNestedSubTableForm',
  'lcInfiniteTableForm',
]);

function ruleTitleOf(node: Record<string, unknown>, fallback: string): string {
  const raw = node.title;
  if (typeof raw === 'string' && raw.trim() !== '') {
    return raw.trim();
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>;
    if (typeof record['zh-cn'] === 'string' && record['zh-cn'].trim() !== '') {
      return record['zh-cn'].trim();
    }
    for (const value of Object.values(record)) {
      if (typeof value === 'string' && value.trim() !== '') {
        return value.trim();
      }
    }
  }
  return fallback;
}

/**
 * 从设计器 / 服务端 rule 树提取主表单字段及其 `props.lcComputed` 计算公式：
 * 字段节点计入自身并停止向下（子表单/表格表单的子字段不是公式可引用字段）；布局容器（含 subForm 的 props.rule）递归。
 */
export function collectFormulaFieldsFromRules(rules: unknown): FormulaFieldInput[] {
  const fields: FormulaFieldInput[] = [];
  const visit = (nodes: unknown): void => {
    if (!Array.isArray(nodes)) {
      return;
    }
    for (const raw of nodes) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        continue;
      }
      const node = raw as Record<string, unknown>;
      const type = typeof node.type === 'string' ? node.type : '';
      const props =
        node.props && typeof node.props === 'object' && !Array.isArray(node.props)
          ? (node.props as Record<string, unknown>)
          : {};
      if (FORMULA_FIELD_RULE_TYPES.has(type)) {
        const name = typeof node.field === 'string' ? node.field.trim() : '';
        if (name !== '') {
          fields.push({
            name,
            label: ruleTitleOf(node, name),
            type,
            computed: typeof props.lcComputed === 'string' ? props.lcComputed : undefined,
          });
        }
        continue;
      }
      if (type === 'subForm') {
        visit(props.rule);
        continue;
      }
      if (Array.isArray(node.children)) {
        visit(node.children);
      }
    }
  };
  visit(rules);
  return fields;
}

/** 从既有 rule 树提取未修改旧公式基线：字段列名 → 原始公式字符串（仅含已配置公式的字段） */
export function collectFormulaBaseline(rules: unknown): Record<string, string> {
  const baseline: Record<string, string> = {};
  for (const field of collectFormulaFieldsFromRules(rules)) {
    const expression = typeof field.computed === 'string' ? field.computed.trim() : '';
    if (expression !== '') {
      baseline[field.name] = expression;
    }
  }
  return baseline;
}

function isEmptyValue(value: FormulaValue): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

function toNumber(value: FormulaValue): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : NaN;
  }
  return NaN;
}

function toText(value: FormulaValue): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map((item) => toText(item)).join(',');
  return String(value);
}

function parseDateParts(
  value: FormulaValue,
): { y: number; m: number; d: number; h: number; mi: number; s: number } | null {
  const text = toText(value).trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(text);
  if (!match) return null;
  return {
    y: Number(match[1]),
    m: Number(match[2]),
    d: Number(match[3]),
    h: Number(match[4] ?? 0),
    mi: Number(match[5] ?? 0),
    s: Number(match[6] ?? 0),
  };
}

function pad(num: number): string {
  return String(num).padStart(2, '0');
}

function dateToUtcMs(value: FormulaValue): number | null {
  const parts = parseDateParts(value);
  if (!parts) return null;
  return Date.UTC(parts.y, parts.m - 1, parts.d, parts.h, parts.mi, parts.s);
}

function numbersOf(args: FormulaValue[]): number[] {
  const flat: FormulaValue[] = [];
  for (const arg of args) {
    if (Array.isArray(arg)) flat.push(...arg);
    else flat.push(arg);
  }
  const nums = flat.filter((item) => !isEmptyValue(item)).map((item) => toNumber(item));
  return nums.filter((num) => Number.isFinite(num));
}

function callFunction(name: string, args: FormulaValue[]): FormulaValue {
  switch (name) {
    case 'IF':
      return args[0] ? args[1] : args[2];
    case 'AND':
      return args.every((arg) => Boolean(arg));
    case 'OR':
      return args.some((arg) => Boolean(arg));
    case 'NOT':
      return !args[0];
    case 'ISEMPTY':
      return isEmptyValue(args[0]);
    case 'LEN': {
      const value = args[0];
      if (Array.isArray(value)) return value.length;
      return toText(value).length;
    }
    case 'CONCAT':
      return args.map((arg) => toText(arg)).join('');
    case 'LEFT':
      return toText(args[0]).slice(0, Math.max(0, Math.trunc(toNumber(args[1]))));
    case 'RIGHT': {
      const text = toText(args[0]);
      const count = Math.max(0, Math.trunc(toNumber(args[1])));
      return count === 0 ? '' : text.slice(Math.max(0, text.length - count));
    }
    case 'MID': {
      const text = toText(args[0]);
      const start = Math.max(0, Math.trunc(toNumber(args[1])) - 1);
      const count = Math.max(0, Math.trunc(toNumber(args[2])));
      return text.slice(start, start + count);
    }
    case 'UPPER':
      return toText(args[0]).toUpperCase();
    case 'LOWER':
      return toText(args[0]).toLowerCase();
    case 'TRIM':
      return toText(args[0]).trim();
    case 'TEXT':
      return toText(args[0]);
    case 'NUMBER': {
      const num = toNumber(args[0]);
      return Number.isFinite(num) ? num : 0;
    }
    case 'ROUND': {
      const num = toNumber(args[0]);
      const digits = args.length > 1 ? Math.trunc(toNumber(args[1])) : 0;
      const factor = 10 ** digits;
      return Math.round(num * factor) / factor;
    }
    case 'FLOOR':
      return Math.floor(toNumber(args[0]));
    case 'CEIL':
      return Math.ceil(toNumber(args[0]));
    case 'ABS':
      return Math.abs(toNumber(args[0]));
    case 'SQRT':
      return Math.sqrt(toNumber(args[0]));
    case 'POW':
      return toNumber(args[0]) ** toNumber(args[1]);
    case 'MOD':
      return toNumber(args[0]) % toNumber(args[1]);
    case 'MIN': {
      const nums = numbersOf(args);
      return nums.length > 0 ? Math.min(...nums) : 0;
    }
    case 'MAX': {
      const nums = numbersOf(args);
      return nums.length > 0 ? Math.max(...nums) : 0;
    }
    case 'SUM':
      return numbersOf(args).reduce((sum, num) => sum + num, 0);
    case 'AVG': {
      const nums = numbersOf(args);
      return nums.length > 0 ? nums.reduce((sum, num) => sum + num, 0) / nums.length : 0;
    }
    case 'TODAY': {
      const now = new Date();
      return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    }
    case 'NOW': {
      const now = new Date();
      return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    }
    case 'DATE': {
      if (args.length === 3) {
        return `${Math.trunc(toNumber(args[0]))}-${pad(Math.trunc(toNumber(args[1])))}-${pad(Math.trunc(toNumber(args[2])))}`;
      }
      return toText(args[0]).slice(0, 10);
    }
    case 'DATEDIFF': {
      const left = dateToUtcMs(args[0]);
      const right = dateToUtcMs(args[1]);
      if (left === null || right === null) return 0;
      return Math.trunc((left - right) / 86_400_000);
    }
    case 'YEAR':
    case 'MONTH':
    case 'DAY':
    case 'HOUR':
    case 'MINUTE': {
      const parts = parseDateParts(args[0]);
      if (!parts) return 0;
      if (name === 'YEAR') return parts.y;
      if (name === 'MONTH') return parts.m;
      if (name === 'DAY') return parts.d;
      if (name === 'HOUR') return parts.h;
      return parts.mi;
    }
    default:
      throw new Error(`不支持的公式函数「${name}」`);
  }
}

function compare(op: string, left: FormulaValue, right: FormulaValue): boolean {
  if (op === '==' || op === '=' || op === '===') {
    if (typeof left === 'number' || typeof right === 'number') {
      return toNumber(left) === toNumber(right);
    }
    return left === right || toText(left) === toText(right);
  }
  if (op === '!=' || op === '<>' || op === '!==') {
    return !compare('==', left, right);
  }
  const leftNum = toNumber(left);
  const rightNum = toNumber(right);
  let a: number | string;
  let b: number | string;
  if (Number.isFinite(leftNum) && Number.isFinite(rightNum)) {
    a = leftNum;
    b = rightNum;
  } else {
    a = toText(left);
    b = toText(right);
  }
  if (op === '>') return a > b;
  if (op === '>=') return a >= b;
  if (op === '<') return a < b;
  return a <= b;
}

function evaluateNode(node: AstNode, scope: Record<string, unknown>): FormulaValue {
  switch (node.kind) {
    case 'literal':
      return node.value;
    case 'ident':
      return Object.prototype.hasOwnProperty.call(scope, node.name) ? scope[node.name] : undefined;
    case 'call':
      return callFunction(
        node.name,
        node.args.map((arg) => evaluateNode(arg, scope)),
      );
    case 'unary': {
      const operand = evaluateNode(node.operand, scope);
      if (node.op === '!') return !operand;
      if (node.op === '-') return -toNumber(operand);
      return toNumber(operand);
    }
    case 'binary': {
      if (node.op === '&&') {
        return Boolean(evaluateNode(node.left, scope)) && Boolean(evaluateNode(node.right, scope));
      }
      if (node.op === '||') {
        return Boolean(evaluateNode(node.left, scope)) || Boolean(evaluateNode(node.right, scope));
      }
      const left = evaluateNode(node.left, scope);
      const right = evaluateNode(node.right, scope);
      switch (node.op) {
        case '+':
          if (typeof left === 'string' || typeof right === 'string') {
            return toText(left) + toText(right);
          }
          return toNumber(left) + toNumber(right);
        case '-':
          return toNumber(left) - toNumber(right);
        case '*':
          return toNumber(left) * toNumber(right);
        case '/':
          return toNumber(left) / toNumber(right);
        case '%':
          return toNumber(left) % toNumber(right);
        default:
          return compare(node.op, left, right);
      }
    }
    case 'ternary':
      return evaluateNode(node.test, scope)
        ? evaluateNode(node.consequent, scope)
        : evaluateNode(node.alternate, scope);
    default:
      return undefined;
  }
}

/** 求值公式表达式：解析或求值失败返回 undefined（不抛错，避免阻塞表单） */
export function evaluateFormula(expression: string, scope: Record<string, unknown>): unknown {
  try {
    const ast = new FormulaParser(tokenize(expression)).parse();
    return evaluateNode(ast, scope);
  } catch {
    return undefined;
  }
}
