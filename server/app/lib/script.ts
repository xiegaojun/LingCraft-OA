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

/** v3 自定义按钮支持的事件名（事件配置弹窗仅支持 click） */
export const BUTTON_EVENT_NAMES = ['click'] as const;

/** 事件名对应的事件函数名（如 click → onClick）：代码写作 `function onClick($inject){...}` */
export const BUTTON_EVENT_FUNCTION_NAMES: Readonly<Record<string, string>> = { click: 'onClick' };

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 校验按钮事件函数脚本（form-create-designer 风格）：须为
 * `function onClick($inject){...}`（允许 `async function`），仅做语法编译校验，绝不执行脚本。
 */
export function assertEventScriptSyntax(code: string, subject: string, functionName: string): void {
  const text = code.trim();
  const pattern = new RegExp(
    `^(?:async\\s+)?function\\s+${escapeRegExp(functionName)}\\s*\\(\\s*\\$inject\\s*\\)\\s*\\{[\\s\\S]*\\}$`,
  );
  if (!pattern.test(text)) {
    throw new ApiError(400, `${subject}须写成完整函数形式 function ${functionName}($inject){...}，不支持只写裸语句体`);
  }
  try {
    void new Function(`return (${text});`);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new ApiError(400, `${subject}语法错误：${detail}`);
  }
}

/**
 * 规范化按钮事件脚本映射（事件名 → 函数源码）：仅允许白名单事件（默认仅 click），
 * 空白脚本剔除；非对象/非白名单事件/非字符串/超长/非函数形式/语法错误均抛出 400。
 */
export function parseButtonEvents(
  raw: unknown,
  subject: string,
  eventFunctionNames: Readonly<Record<string, string>> = BUTTON_EVENT_FUNCTION_NAMES,
): Record<string, string> {
  if (raw === undefined || raw === null) {
    return {};
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ApiError(400, `${subject}事件格式不正确`);
  }
  const events: Record<string, string> = {};
  for (const [eventName, value] of Object.entries(raw as Record<string, unknown>)) {
    const functionName = eventFunctionNames[eventName];
    if (!functionName) {
      throw new ApiError(400, `不支持的按钮事件「${eventName}」`);
    }
    if (typeof value !== 'string') {
      throw new ApiError(400, `${subject}事件「${eventName}」脚本格式不正确`);
    }
    const code = value.trim();
    if (code === '') {
      continue;
    }
    if (code.length > USER_SCRIPT_MAX_LENGTH) {
      throw new ApiError(400, `${subject}事件「${eventName}」脚本不能超过 ${USER_SCRIPT_MAX_LENGTH} 个字符`);
    }
    assertEventScriptSyntax(code, `${subject}事件「${eventName}」脚本`, functionName);
    events[eventName] = code;
  }
  return events;
}

/**
 * v2 旧按钮脚本（脚本主体，`AsyncFunction('api','ctx', body)` 执行，可含顶层 await）
 * 包装为 v3 click 事件函数 `function onClick($inject){...}`：保留 `api`/`ctx` 变量注入与 await 语义。
 */
export function wrapLegacyScriptAsClickEvent(script: string): string {
  const body = script.replace(/\r\n/g, '\n');
  return [
    'function onClick($inject) {',
    '  const api = $inject.api;',
    '  const ctx = $inject.ctx;',
    '  return (async () => {',
    body,
    '  })();',
    '}',
  ].join('\n');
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
      throw new ApiError(400, `${options.subject}事件「${eventName}」脚本不能超过 ${USER_SCRIPT_MAX_LENGTH} 个字符`);
    }
    assertScriptSyntax(value, `${options.subject}事件「${eventName}」脚本`);
    events[eventName] = value;
  }
  return Object.keys(events).length > 0 ? events : undefined;
}
