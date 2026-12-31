import { ElMessage, ElMessageBox } from 'element-plus';
import type { AxiosRequestConfig } from 'axios';
import { request } from '@/api/http';
import type { UserInfo } from '@/types/api';

/**
 * 用户配置脚本的前端执行器（ADR-0010）：
 * - `AsyncFunction('api', 'ctx', code)` 在用户浏览器中执行按钮/组件事件脚本（与 `new Function` 语法一致并支持 async/await），
 *   不执行服务端代码；
 * - 支持异步脚本（脚本返回 Promise 时等待完成，可在脚本内直接 await api 的异步方法）；
 * - 脚本错误统一捕获并通过 message 提示，不阻塞表单/视图其它功能；
 * - `ctx` 为只读快照（当前记录 id / 菜单 id / 用户信息），`api` 提供运行时动作。
 */

type AsyncScriptFunction = (api: ScriptApi, ctx: ScriptCtx) => Promise<unknown>;
const AsyncScriptFunction = Object.getPrototypeOf(async function () {
  /* 仅用于取得 AsyncFunction 构造器 */
}).constructor as new (...args: string[]) => AsyncScriptFunction;

export type ScriptApi = Record<string, unknown>;
export type ScriptCtx = Readonly<Record<string, unknown>>;

export interface ScriptRunResult {
  ok: boolean;
  error?: string;
}

export interface CallApiOptions {
  method?: string;
  data?: unknown;
  params?: Record<string, unknown>;
  headers?: Record<string, string>;
}

/** 归一化脚本内 API 地址：现有请求实例 baseURL 为 /api，同时兼容 '/api/xxx' 与 '/xxx' 两种写法 */
function normalizeScriptApiUrl(url: string): string {
  return url.startsWith('/api/') ? url.slice(4) : url;
}

/** 脚本内 callApi：走现有认证请求实例（自动携带 Bearer 令牌并解包 data）；支持 callApi(config) 或 callApi(url, options) */
export async function callApiFromScript(
  configOrUrl: AxiosRequestConfig | string,
  options: CallApiOptions = {},
): Promise<unknown> {
  if (typeof configOrUrl === 'string') {
    return request<unknown>({
      url: normalizeScriptApiUrl(configOrUrl),
      method: (options.method ?? 'GET') as AxiosRequestConfig['method'],
      data: options.data,
      params: options.params,
      headers: options.headers,
    });
  }
  const config = { ...configOrUrl };
  if (typeof config.url === 'string') {
    config.url = normalizeScriptApiUrl(config.url);
  }
  return request<unknown>(config);
}

type ScriptMessageType = 'success' | 'warning' | 'info' | 'error';
type ScriptConfirmType = 'warning' | 'info' | 'success' | 'error';

function isScriptMessageType(value: unknown): value is ScriptMessageType {
  return value === 'success' || value === 'warning' || value === 'info' || value === 'error';
}

/** 脚本内 message(text, type?)：提示消息（type 缺省 info） */
export function messageFromScript(content: unknown, type: unknown = 'info'): void {
  ElMessage({
    message: String(content ?? ''),
    type: isScriptMessageType(type) ? type : 'info',
  });
}

/** 脚本内 confirm(message, title?) 或 confirm({ message, title, confirmButtonText, cancelButtonText, type })：确认返回 true，取消返回 false */
export async function confirmFromScript(messageOrOptions: unknown, optionsOrTitle?: unknown): Promise<boolean> {
  let message = '确认执行该操作吗？';
  let title = '确认';
  let confirmButtonText = '确定';
  let cancelButtonText = '取消';
  let type: ScriptConfirmType = 'warning';
  const applyOptions = (raw: unknown): void => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return;
    }
    const options = raw as Record<string, unknown>;
    if (typeof options.message === 'string') message = options.message;
    if (typeof options.title === 'string') title = options.title;
    if (typeof options.confirmButtonText === 'string') confirmButtonText = options.confirmButtonText;
    if (typeof options.cancelButtonText === 'string') cancelButtonText = options.cancelButtonText;
    if (isScriptMessageType(options.type)) type = options.type;
  };
  if (typeof messageOrOptions === 'string') {
    message = messageOrOptions;
    if (typeof optionsOrTitle === 'string') {
      title = optionsOrTitle;
    } else {
      applyOptions(optionsOrTitle);
    }
  } else if (messageOrOptions && typeof messageOrOptions === 'object') {
    applyOptions(messageOrOptions);
    if (typeof optionsOrTitle === 'string') {
      title = optionsOrTitle;
    }
  } else if (messageOrOptions !== undefined && messageOrOptions !== null) {
    message = String(messageOrOptions);
  }
  try {
    await ElMessageBox.confirm(message, title, { type, confirmButtonText, cancelButtonText });
    return true;
  } catch {
    return false;
  }
}

export interface ScriptCtxInput {
  /** 当前业务记录 id（新增未保存时为 null） */
  recordId: number | null;
  /** 当前窗口菜单 id */
  menuId: number;
  /** 当前登录用户信息（只读快照） */
  user: UserInfo | null;
}

/** 构造通用只读 ctx（记录 id / 菜单 id / 用户信息；对象与数组均冻结） */
export function buildScriptCtx(input: ScriptCtxInput): ScriptCtx {
  const user = input.user
    ? Object.freeze({
        id: input.user.id,
        username: input.user.username,
        name: input.user.name,
        avatarUrl: input.user.avatarUrl,
        isSuperAdmin: input.user.isSuperAdmin,
        menuIds: Object.freeze([...input.user.menuIds]),
        menuCodes: Object.freeze([...input.user.menuCodes]),
        buttonCodes: Object.freeze([...input.user.buttonCodes]),
      })
    : null;
  return Object.freeze({ recordId: input.recordId, menuId: input.menuId, user });
}

/** 仅做语法编译校验（不执行）：合法返回 null，否则返回错误详情 */
export function validateScriptSyntax(script: string): string | null {
  if (!script.trim()) {
    return null;
  }
  try {
    void new AsyncScriptFunction('api', 'ctx', script);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * 执行用户脚本：同步异常与异步 rejection 均被捕获并通过错误 message 提示（不抛出，不阻塞其它功能）。
 */
export async function executeUserScript(
  script: string,
  api: ScriptApi,
  ctx: ScriptCtx,
  options: { label?: string } = {},
): Promise<ScriptRunResult> {
  if (!script || script.trim() === '') {
    return { ok: true };
  }
  const label = options.label ?? '脚本';
  try {
    const fn = new AsyncScriptFunction('api', 'ctx', script);
    await fn(api, ctx);
    return { ok: true };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    ElMessage.error({ message: `${label}执行失败：${detail}`, duration: 5000 });
    return { ok: false, error: detail };
  }
}
