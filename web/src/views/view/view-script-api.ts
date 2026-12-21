import type { UserInfo } from '@/types/api';
import {
  buildScriptCtx,
  callApiFromScript,
  confirmFromScript,
  messageFromScript,
  type ScriptApi,
  type ScriptCtx,
} from '@/utils/script-runner';

/**
 * 视图运行时 `api` 对象工厂：自定义按钮脚本使用。
 * api：getSelectedRows / refresh / openForm / openView / callApi / message / confirm；
 * ctx：当前记录 id（视图上下文为 null）、菜单 id（menuId）、当前用户信息（user，只读）。
 */
export interface ViewScriptHost {
  menuId: number;
  user: UserInfo | null;
  getSelectedRows: () => Array<Record<string, unknown>>;
  refresh: () => Promise<unknown> | unknown;
  openForm: (target: unknown, params?: unknown) => Promise<void> | void;
  openView: (target: unknown, params?: unknown) => Promise<void> | void;
}

/** 构造视图脚本 api */
export function buildViewScriptApi(host: ViewScriptHost): ScriptApi {
  return {
    getSelectedRows: () => host.getSelectedRows(),
    refresh: () => host.refresh(),
    openForm: (target: unknown, params?: unknown) => host.openForm(target, params),
    openView: (target: unknown, params?: unknown) => host.openView(target, params),
    callApi: callApiFromScript,
    message: messageFromScript,
    confirm: confirmFromScript,
  };
}

/** 构造视图脚本只读 ctx（菜单 id / 用户快照；视图上下文无当前记录，recordId 为 null） */
export function buildViewScriptCtx(host: Pick<ViewScriptHost, 'menuId' | 'user'>): ScriptCtx {
  return buildScriptCtx({ recordId: null, menuId: host.menuId, user: host.user });
}
