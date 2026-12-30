import { ApiError } from '../../../lib/api_response.ts';

/**
 * 表单公式/条件表达式解析器（仅做语法与函数白名单校验，不执行任意 JS）。
 * 语法：数字/字符串/true/false/null、字段标识符、函数调用、一元 + - !、算术 + - * / %、
 * 比较 > >= < <= == != = <> === !==、逻辑 && ||、三元 cond ? a : b、括号。
 * 函数调用仅允许白名单内的大写函数（大小写不敏感，求值在浏览器端公式求值器中进行）。
 * 前端共享解析器 `web/src/utils/formula.ts` 与本文件为镜像实现（语法、错误文案与位置口径一致）。
 */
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
    const two = source.slice(i, i + 2);
    const three = source.slice(i, i + 3);
    if (['===', '!=='].includes(three)) {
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

  private expectOp(op: string): void {
    const token = this.next();
    if (token.type !== 'op' || token.value !== op) {
      throw new FormulaSyntaxError(`第 ${token.pos + 1} 个字符处应为「${op}」`, token.pos + 1);
    }
  }

  private isOp(values: string[]): boolean {
    const token = this.peek();
    return token.type === 'op' && values.includes(token.value);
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

  parse(): void {
    this.parseExpr(0);
    const rest = this.peek();
    if (rest.type !== 'eof') {
      throw new FormulaSyntaxError(`第 ${rest.pos + 1} 个字符处无法识别「${rest.value || '表达式'}」`, rest.pos + 1);
    }
  }

  private parseExpr(depth: number): void {
    if (depth > MAX_DEPTH) {
      throw new FormulaSyntaxError('表达式嵌套过深', null);
    }
    this.parseOr(depth + 1);
    if (this.isOp(['?'])) {
      this.next();
      this.parseExpr(depth + 1);
      this.expectOp(':');
      this.parseExpr(depth + 1);
    }
  }

  private parseOr(depth: number): void {
    this.parseAnd(depth);
    while (this.isOp(['||'])) {
      this.next();
      this.parseAnd(depth);
    }
  }

  private parseAnd(depth: number): void {
    this.parseCompare(depth);
    while (this.isOp(['&&'])) {
      this.next();
      this.parseCompare(depth);
    }
  }

  private parseCompare(depth: number): void {
    this.parseAdditive(depth);
    while (this.isOp(['>', '>=', '<', '<=', '==', '=', '!=', '<>', '===', '!=='])) {
      this.next();
      this.parseAdditive(depth);
    }
  }

  private parseAdditive(depth: number): void {
    this.parseMultiplicative(depth);
    while (this.isOp(['+', '-'])) {
      this.next();
      this.parseMultiplicative(depth);
    }
  }

  private parseMultiplicative(depth: number): void {
    this.parseUnary(depth);
    while (this.isOp(['*', '/', '%'])) {
      this.next();
      this.parseUnary(depth);
    }
  }

  private parseUnary(depth: number): void {
    if (this.isOp(['!', '-', '+'])) {
      this.next();
      this.parseUnary(depth + 1);
      return;
    }
    this.parsePrimary(depth);
  }

  private parsePrimary(depth: number): void {
    const token = this.next();
    if (token.type === 'number' || token.type === 'string') {
      return;
    }
    if (token.type === 'ident') {
      const upper = token.value.toUpperCase();
      if (token.value === 'true' || token.value === 'false' || token.value === 'null') {
        return;
      }
      if (this.isOp(['('])) {
        const spec = FORMULA_FUNCTIONS[upper];
        if (!spec) {
          throw new FormulaSyntaxError(
            `第 ${token.pos + 1} 个字符处不支持的公式函数「${token.value}」`,
            token.pos + 1,
          );
        }
        this.recordFunction(upper);
        this.next();
        let count = 0;
        if (!this.isOp([')'])) {
          this.parseExpr(depth + 1);
          count += 1;
          while (this.isOp([','])) {
            this.next();
            this.parseExpr(depth + 1);
            count += 1;
          }
        }
        this.expectOp(')');
        if (count < spec.min || count > spec.max) {
          const expected = spec.min === spec.max ? String(spec.min) : `${spec.min}-${spec.max}`;
          throw new FormulaSyntaxError(
            `第 ${token.pos + 1} 个字符处函数 ${upper} 需要 ${expected} 个参数`,
            token.pos + 1,
          );
        }
        return;
      }
      this.recordIdentifier(token.value);
      return;
    }
    if (token.type === 'op' && token.value === '(') {
      this.parseExpr(depth + 1);
      this.expectOp(')');
      return;
    }
    const shown =
      token.type === 'eof'
        ? `表达式不完整`
        : `第 ${token.pos + 1} 个字符处存在意外符号「${token.value}」`;
    throw new FormulaSyntaxError(shown, token.type === 'eof' ? null : token.pos + 1);
  }
}

export interface FormulaParseError {
  /** 中文错误描述（含位置提示，与既有错误文案口径一致） */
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

/** 解析公式表达式：返回语法错误与位置、引用到的字段标识符、调用的白名单函数 */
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

/** 校验公式表达式语法与函数白名单；失败抛出普通 Error（供内部复用与单测/接口包装） */
export function validateFormulaSyntax(expression: string): void {
  const result = parseFormula(expression);
  if (!result.ok && result.error) {
    throw new Error(result.error.message);
  }
}

/** 公式语法校验（接口入参用）：非字符串/空白/超长/语法错误/未知函数均返回 400 */
export function assertFormulaSyntax(value: unknown, subject: string): string {
  if (typeof value !== 'string') {
    throw new ApiError(400, `${subject}格式不正确`);
  }
  if (value.trim() === '') {
    throw new ApiError(400, `${subject}不能为空`);
  }
  const expression = value.trim();
  try {
    validateFormulaSyntax(expression);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new ApiError(400, `${subject}语法错误：${detail}`);
  }
  return expression;
}

export interface FormulaFieldInput {
  name: string;
  label?: string;
  computed?: string | null;
}

export type FormulaReferenceIssueKind = 'syntax' | 'unknown-field' | 'self-reference' | 'circular-reference';

export interface FormulaReferenceIssue {
  /** 出问题的公式所在字段列名 */
  field: string;
  /** 字段显示名（缺省回退列名） */
  label: string;
  kind: FormulaReferenceIssueKind;
  /** 完整中文错误提示（与前端校验共用同一口径） */
  message: string;
  /** 语法错误位置（从 1 开始；仅 syntax 有值） */
  position?: number | null;
  /** 未知字段/自引用涉及的标识符 */
  identifier?: string;
  /** 循环引用路径（如 ['a', 'b', 'a']） */
  cycle?: string[];
}

export interface AnalyzeFormulaFieldsOptions {
  /**
   * 相对既有定义未修改的旧公式字段列名集合：跳过「引用字段存在 / 不能引用自身 / 不能形成循环引用」三条新增校验，
   * 语法校验照常（旧公式豁免口径）。
   */
  skipReferenceCheck?: ReadonlySet<string>;
}

function formulaLabelOf(field: { name: string; label?: string }): string {
  const label = typeof field.label === 'string' ? field.label.trim() : '';
  return label || field.name;
}

/**
 * 跨字段校验一组主表单字段的计算公式（与前端 `web/src/utils/formula.ts` 的 `analyzeFormulaFields` 镜像）：
 * - 语法/函数白名单（parseFormula）；
 * - 引用字段必须存在（只认主表单字段列名）；
 * - 不能引用自身（自引用）；
 * - 不能形成循环引用（跨字段公式图，检测经过本次新增/修改公式字段的环）。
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
