import { ApiError } from './api_response.ts';

/** 用户脚本最大长度（字符） */
export const USER_SCRIPT_MAX_LENGTH = 20_000;

/**
 * 用户脚本编译构造器：`AsyncFunction('api', 'ctx', code)` 与 `new Function` 语法一致但支持 async/await，
 * 只编译不执行（ADR-0010）；脚本在浏览器端执行，后端仅做语法校验。
 */
const AsyncScriptFunction = Object.getPrototypeOf(async function () {
  /* 仅用于取得 AsyncFunction 构造器 */
}).constructor as new (...args: string[]) => unknown;

/**
 * 用户配置脚本的语法编译校验（ADR-0010）：只编译不执行，支持顶层 await 的异步脚本；
 * 语法错误统一抛出 400 `${subject}语法错误：${detail}`。
 */
export function assertScriptSyntax(code: string, subject: string): void {
  try {
    void new AsyncScriptFunction('api', 'ctx', code);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new ApiError(400, `${subject}语法错误：${detail}`);
  }
}

/**
 * 规范化单个用户脚本入参：未提供/null/空白返回 null；非字符串、超长或语法错误抛出 400。
 * 仅做语法编译校验，绝不执行脚本。
 */
export function parseUserScript(value: unknown, subject: string): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new ApiError(400, `${subject}格式不正确`);
  }
  if (value.trim() === '') {
    return null;
  }
  if (value.length > USER_SCRIPT_MAX_LENGTH) {
    throw new ApiError(400, `${subject}不能超过 ${USER_SCRIPT_MAX_LENGTH} 个字符`);
  }
  assertScriptSyntax(value, subject);
  return value;
}

export interface EventScriptOptions {
  /** 允许的事件名白名单（如字段 change/click、按钮 click） */
  allowed: readonly string[];
  /** 主体文案（用于错误提示，如 `字段「标题」`、`按钮节点`） */
  subject: string;
  /** 事件类别文案（如 `字段事件`、`按钮事件`） */
  eventKindLabel: string;
}

/**
 * 规范化组件事件脚本映射（事件名 → 脚本）：仅允许白名单事件；空白脚本剔除；
 * 非对象/非白名单事件/非字符串/超长/语法错误均抛出 400；没有有效事件时返回 undefined。
 */
export function parseEventScripts(raw: unknown, options: EventScriptOptions): Record<string, string> | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ApiError(400, `${options.subject}事件格式不正确`);
  }
  const events: Record<string, string> = {};
  for (const [eventName, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!options.allowed.includes(eventName)) {
      throw new ApiError(400, `不支持的${options.eventKindLabel}「${eventName}」`);
    }
    if (typeof value !== 'string') {
      throw new ApiError(400, `${options.subject}事件「${eventName}」脚本格式不正确`);
    }
    if (value.trim() === '') {
      continue;
    }
    if (value.length > USER_SCRIPT_MAX_LENGTH) {
      throw new ApiError(
        400,
        `${options.subject}事件「${eventName}」脚本不能超过 ${USER_SCRIPT_MAX_LENGTH} 个字符`,
      );
    }
    assertScriptSyntax(value, `${options.subject}事件「${eventName}」脚本`);
    events[eventName] = value;
  }
  return Object.keys(events).length > 0 ? events : undefined;
}
