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
 * 表单运行时 `api` 对象工厂：自定义按钮与组件事件脚本共用。
 * api：getValues / getValue / setValue / submit / saveDraft / reset / openForm / openView / callApi / message / confirm；
 * ctx：当前记录 id（recordId）、菜单 id（menuId）、当前用户信息（user，只读）。
 */
export interface FormScriptHost {
  menuId: number;
  recordId: number | null;
  user: UserInfo | null;
  getValues: () => Record<string, unknown>;
  getValue: (field: string) => unknown;
  setValue: (field: string, value: unknown) => void;
  submit: () => Promise<unknown>;
  saveDraft: () => Promise<unknown>;
  reset: () => void;
  openForm: (target: unknown, params?: unknown) => Promise<void> | void;
  openView: (target: unknown, params?: unknown) => Promise<void> | void;
}

/** 构造表单脚本 api */
export function buildFormScriptApi(host: FormScriptHost): ScriptApi {
  return {
    getValues: () => host.getValues(),
    getValue: (field: string) => host.getValue(field),
    setValue: (field: string, value: unknown) => host.setValue(field, value),
    submit: () => host.submit(),
    saveDraft: () => host.saveDraft(),
    reset: () => host.reset(),
    openForm: (target: unknown, params?: unknown) => host.openForm(target, params),
    openView: (target: unknown, params?: unknown) => host.openView(target, params),
    callApi: callApiFromScript,
    message: messageFromScript,
    confirm: confirmFromScript,
  };
}

/** 构造表单脚本只读 ctx（每次执行取当前记录 id / 菜单 id / 用户快照） */
export function buildFormScriptCtx(host: Pick<FormScriptHost, 'menuId' | 'recordId' | 'user'>): ScriptCtx {
  return buildScriptCtx({ menuId: host.menuId, recordId: host.recordId, user: host.user });
}
