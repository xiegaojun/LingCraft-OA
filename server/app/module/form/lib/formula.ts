import { ApiError } from '../../../lib/api_response.ts';

/**
 * 表单公式/条件表达式解析器（仅做语法与函数白名单校验，不执行任意 JS）。
 * 语法：数字/字符串/true/false/null、字段标识符、函数调用、一元 + - !、算术 + - * / %、
 * 比较 > >= < <= == != = <> === !==、逻辑 && ||、三元 cond ? a : b、括号。
 * 函数调用仅允许白名单内的大写函数（大小写不敏感，求值在浏览器端公式求值器中进行）。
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
        throw new Error(`第 ${start + 1} 个字符处的字符串未闭合`);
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
    throw new Error(`第 ${i + 1} 个字符处存在非法字符「${ch}」`);
  }
  tokens.push({ type: 'eof', value: '', pos: source.length });
  return tokens;
}

class FormulaParser {
  private index = 0;

  private readonly tokens: Token[];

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
      throw new Error(`第 ${token.pos + 1} 个字符处应为「${op}」`);
    }
  }

  private isOp(values: string[]): boolean {
    const token = this.peek();
    return token.type === 'op' && values.includes(token.value);
  }

  parse(): void {
    this.parseExpr(0);
    const rest = this.peek();
    if (rest.type !== 'eof') {
      throw new Error(`第 ${rest.pos + 1} 个字符处无法识别「${rest.value || '表达式'}」`);
    }
  }

  private parseExpr(depth: number): void {
    if (depth > MAX_DEPTH) {
      throw new Error('表达式嵌套过深');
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
          throw new Error(`不支持的公式函数「${token.value}」`);
        }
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
          throw new Error(`函数 ${upper} 需要 ${spec.min === spec.max ? spec.min : `${spec.min}-${spec.max}`} 个参数`);
        }
        return;
      }
      return;
    }
    if (token.type === 'op' && token.value === '(') {
      this.parseExpr(depth + 1);
      this.expectOp(')');
      return;
    }
    const shown = token.type === 'eof' ? '表达式不完整' : `第 ${token.pos + 1} 个字符处存在意外符号「${token.value}」`;
    throw new Error(shown);
  }
}

/** 校验公式表达式语法与函数白名单；失败抛出普通 Error（供内部复用与单测/接口包装） */
export function validateFormulaSyntax(expression: string): void {
  if (expression.length > FORMULA_MAX_LENGTH) {
    throw new Error(`公式长度不能超过 ${FORMULA_MAX_LENGTH} 个字符`);
  }
  new FormulaParser(tokenize(expression)).parse();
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
    throw new ApiError(400, `${subject}错误：${detail}`);
  }
  return expression;
}
