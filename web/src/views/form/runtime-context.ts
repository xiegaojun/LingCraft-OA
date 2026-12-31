import { inject, type ComputedRef, type InjectionKey, type Ref } from 'vue';
import type { ButtonItem, FormField } from '@/types/api';
import type { RuntimeFieldOptions } from './runtime-options';

/**
 * 表单运行时上下文（#59）：由 FormRuntimeView 通过 provide 注入，供 @form-create/element-ui 渲染的
 * LingCraft 自定义组件（业务字段、选择器、展示/图表节点、容器、按钮业务组件等）读取字段读模型、
 * 候选数据、回显名称与表单动作（取值/赋值/脚本执行/校验/提交）。
 */
export interface RuntimeState {
  formId: number | null;
  recordId: number | null;
  flowInstanceId: number | null;
  /** 只读详情流程动作成功后的原地刷新序号（审批记录组件监听以重载） */
  flowDetailRefreshSeq: number;
  readOnly: boolean;
  /** 视图编辑入口纯保存（#87）：隐藏标准「提交」流程按钮 */
  hideFlowSubmit: boolean;
  /** 当前表单值快照（随 form-create 值变化同步，供展示节点/中文大写金额等实时读取） */
  values: Record<string, unknown>;
}

export interface RuntimeScriptExtra {
  self?: unknown;
  args?: unknown[];
}

export interface FormRuntimeContext {
  state: RuntimeState;
  /** 运行时可编辑字段读模型（排除隐藏/停用字段，按列名索引） */
  fields: ComputedRef<Record<string, FormField>>;
  options: RuntimeFieldOptions;
  /** 业务组件回显名称（记录响应中的 <列名>Name / <列名>Names / <列名>Title） */
  displays: Record<string, string | null>;
  buttons: Ref<Record<number, ButtonItem>>;
  buttonMenuId: ComputedRef<number>;
  /** 表单内联自定义按钮的授权菜单上下文（指向该表单的表单菜单 id；视图入口打开表单时与窗口菜单不同） */
  customButtonMenuIds: ComputedRef<number[]>;
  hasButton: (code: string) => boolean;
  setValue: (name: string, value: unknown) => void;
  setDisplay: (name: string, value: string | null) => void;
  runScript: (script: string, label: string, extra?: RuntimeScriptExtra) => Promise<boolean>;
  runStandardAction: (action: string | null, label: string) => Promise<void>;
  validateCurrent: () => Promise<boolean>;
  submitWithApproval: () => Promise<void>;
}

export const FORM_RUNTIME_KEY: InjectionKey<FormRuntimeContext> = Symbol('lc-form-runtime');

/** 分步表单步骤上下文：当前步骤索引（lcStepForm provide、lcStep 读取，仅渲染当前步骤子规则） */
export const RUNTIME_STEP_KEY: InjectionKey<{ activeIndex: Ref<number> }> = Symbol('lc-form-runtime-steps');

export function useFormRuntimeContext(): FormRuntimeContext {
  const context = inject(FORM_RUNTIME_KEY, null);
  if (!context) {
    throw new Error('表单运行时上下文未提供');
  }
  return context;
}
