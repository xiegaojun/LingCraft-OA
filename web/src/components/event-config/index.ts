/**
 * 共享事件配置组件与事件脚本工具的统一导出入口（供视图设计器 / 表单设计器复用）：
 * - EventConfigDialog：form-create-designer 风格事件配置弹窗（事件列表 + 代码编辑器，
 *   代码 `function onClick($inject){...}`，`$inject` 注入 `{ api, ctx }`，保存仅语法校验）；
 * - BUTTON_EVENT_CONFIGS：按钮默认事件定义（仅 click）；其它宿主可传入自定义事件列表；
 * - validateEventScriptSyntax / executeEventScript / defaultEventScript：事件脚本校验、执行与模板。
 */
export { default as EventConfigDialog } from '../EventConfigDialog.vue';
export {
  BUTTON_EVENT_CONFIGS,
  defaultEventScript,
  eventScriptToFnX,
  executeEventScript,
  extractEventFunctionBody,
  fnXToEventScript,
  legacyScriptToEventScript,
  validateEventScriptSyntax,
  type EventConfigDefinition,
} from '@/utils/event-script';
