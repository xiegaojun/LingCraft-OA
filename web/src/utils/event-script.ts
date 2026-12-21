import { ElMessage } from 'element-plus';
import type { ScriptApi, ScriptCtx, ScriptRunResult } from './script-runner';

/**
 * 事件配置定义（共享事件配置弹窗用）：事件名、显示名与对应事件函数名。
 * 代码写作 `function onClick($inject){...}`（允许 `async function`），`$inject` 注入 `{ api, ctx }`。
 */
export interface EventConfigDefinition {
  /** 事件名（如 click） */
  name: string;
  /** 事件显示名（如 点击事件） */
  label: string;
  /** 事件函数名（如 onClick） */
  functionName: string;
}

/** v3 自定义按钮支持的事件（仅 click，事件配置弹窗事件列表用；表单设计器可复用同一组件传入自己的事件列表） */
export const BUTTON_EVENT_CONFIGS: readonly EventConfigDefinition[] = [
  { name: 'click', label: '点击事件', functionName: 'onClick' },
];

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 校验事件函数脚本（不执行）：须为 `function onClick($inject){...}` 形式（允许 async），且语法可编译；
 * 合法返回 null，否则返回错误详情。
 */
export function validateEventScriptSyntax(code: string, functionName = 'onClick'): string | null {
  const text = code.trim();
  if (!text) {
    return null;
  }
  const pattern = new RegExp(
    `^(?:async\\s+)?function\\s+${escapeRegExp(functionName)}\\s*\\(\\s*\\$inject\\s*\\)\\s*\\{[\\s\\S]*\\}$`,
  );
  if (!pattern.test(text)) {
    return `脚本须为 function ${functionName}($inject){...} 形式`;
  }
  try {
    // 仅编译函数表达式（不调用）：与运行时执行方式一致
    void new Function(`return (${text});`);
    return null;
  } catch (error) {
    return `脚本语法错误：${error instanceof Error ? error.message : String(error)}`;
  }
}

/** 默认事件脚本模板（插入模板按钮用） */
export function defaultEventScript(functionName = 'onClick'): string {
  return [`function ${functionName}($inject) {`, '  const api = $inject.api;', '  const ctx = $inject.ctx;', '', '}'].join(
    '\n',
  );
}

/**
 * 执行事件函数脚本（`function onClick($inject){...}`）：在用户浏览器端编译并调用，
 * `$inject` 注入 `{ api, ctx }`（api 为运行时动作 API，ctx 为只读上下文）；
 * 同步异常与异步 rejection 均捕获并提示，不阻塞其它功能（ADR-0010）。
 */
export async function executeEventScript(
  code: string,
  api: ScriptApi,
  ctx: ScriptCtx,
  options: { label?: string } = {},
): Promise<ScriptRunResult> {
  if (!code || code.trim() === '') {
    return { ok: true };
  }
  const label = options.label ?? '脚本';
  try {
    const fn = new Function(`return (${code.trim()});`)() as (inject: {
      api: ScriptApi;
      ctx: ScriptCtx;
    }) => unknown;
    if (typeof fn !== 'function') {
      throw new Error('脚本不是函数（须为 function onClick($inject){...} 形式）');
    }
    await fn({ api, ctx });
    return { ok: true };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    ElMessage.error({ message: `${label}执行失败：${detail}`, duration: 5000 });
    return { ok: false, error: detail };
  }
}
