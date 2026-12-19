/**
 * 表单公式/条件表达式求值器（安全白名单，不执行任意 JS）：与 server/app/module/form/lib/formula.ts 语法一致。
 * 支持数字/字符串/布尔/null 字面量、字段标识符（从表单值 map 取值）、白名单函数、
 * 一元 + - !、算术 + - * / %、比较 > >= < <= == != = <> === !==、逻辑 && ||、三元 cond ? a : b。
 */
type FormulaValue = unknown;

interface Token {
  type: 'number' | 'string' | 'ident' | 'op' | 'eof';
  value: string;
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
      tokens.push({ type: 'number', value: source.slice(start, i) });
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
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
        throw new Error('字符串未闭合');
      }
      tokens.push({ type: 'string', value: text });
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < source.length && /[A-Za-z0-9_]/.test(source[i])) i += 1;
      tokens.push({ type: 'ident', value: source.slice(start, i) });
      continue;
    }
    const three = source.slice(i, i + 3);
    const two = source.slice(i, i + 2);
    if (three === '===' || three === '!==') {
      tokens.push({ type: 'op', value: three });
      i += 3;
      continue;
    }
    if (['>=', '<=', '==', '!=', '<>', '&&', '||'].includes(two)) {
      tokens.push({ type: 'op', value: two });
      i += 2;
      continue;
    }
    if ('+-*/%()<?:,!><='.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i += 1;
      continue;
    }
    throw new Error(`非法字符「${ch}」`);
  }
  tokens.push({ type: 'eof', value: '' });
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
      throw new Error(`应为「${op}」`);
    }
  }

  parse(): AstNode {
    const node = this.parseExpr();
    if (this.peek().type !== 'eof') {
      throw new Error('表达式存在多余内容');
    }
    return node;
  }

  private parseExpr(): AstNode {
    const test = this.parseOr();
    if (this.isOp(['?'])) {
      this.next();
      const consequent = this.parseExpr();
      this.expectOp(':');
      const alternate = this.parseExpr();
      return { kind: 'ternary', test, consequent, alternate };
    }
    return test;
  }

  private parseOr(): AstNode {
    let left = this.parseAnd();
    while (this.isOp(['||'])) {
      this.next();
      left = { kind: 'binary', op: '||', left, right: this.parseAnd() };
    }
    return left;
  }

  private parseAnd(): AstNode {
    let left = this.parseCompare();
    while (this.isOp(['&&'])) {
      this.next();
      left = { kind: 'binary', op: '&&', left, right: this.parseCompare() };
    }
    return left;
  }

  private parseCompare(): AstNode {
    let left = this.parseAdditive();
    while (this.isOp(['>', '>=', '<', '<=', '==', '=', '!=', '<>', '===', '!=='])) {
      const op = this.next().value;
      left = { kind: 'binary', op, left, right: this.parseAdditive() };
    }
    return left;
  }

  private parseAdditive(): AstNode {
    let left = this.parseMultiplicative();
    while (this.isOp(['+', '-'])) {
      const op = this.next().value;
      left = { kind: 'binary', op, left, right: this.parseMultiplicative() };
    }
    return left;
  }

  private parseMultiplicative(): AstNode {
    let left = this.parseUnary();
    while (this.isOp(['*', '/', '%'])) {
      const op = this.next().value;
      left = { kind: 'binary', op, left, right: this.parseUnary() };
    }
    return left;
  }

  private parseUnary(): AstNode {
    if (this.isOp(['!', '-', '+'])) {
      const op = this.next().value;
      return { kind: 'unary', op, operand: this.parseUnary() };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): AstNode {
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
        this.next();
        const args: AstNode[] = [];
        if (!this.isOp([')'])) {
          args.push(this.parseExpr());
          while (this.isOp([','])) {
            this.next();
            args.push(this.parseExpr());
          }
        }
        this.expectOp(')');
        return { kind: 'call', name: token.value.toUpperCase(), args };
      }
      return { kind: 'ident', name: token.value };
    }
    if (token.type === 'op' && token.value === '(') {
      const inner = this.parseExpr();
      this.expectOp(')');
      return inner;
    }
    throw new Error('表达式不完整');
  }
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
