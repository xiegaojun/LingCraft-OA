import FormCreate from '@form-create/element-ui';
import type { Component } from 'vue';
import {
  CHART_ADAPTERS,
  DISPLAY_ADAPTERS,
  LC_FIELD_ADAPTER_TYPES,
  MERMAID_ADAPTERS,
  RuntimeApprovalNode,
  RuntimeButtonNode,
  RuntimeHiddenField,
  RuntimeStepForm,
  RuntimeStepNode,
  RuntimeSubFormCard,
  RuntimeTitleNode,
  RuntimeValueNode,
  makeChartAdapter,
  makeContainerAdapter,
  makeDisplayAdapter,
  makeFieldAdapter,
  makeMermaidAdapter,
  makeModelAdapter,
  makePopupAdapter,
} from './runtime-nodes';
import RuntimeCascaderField from './RuntimeCascaderField.vue';
import RuntimeFcTableNode from './RuntimeFcTableNode.vue';
import RuntimeRichTextField from './RuntimeRichTextField.vue';
import RuntimeSignatureField from './RuntimeSignatureField.vue';
import RuntimeSubform from './RuntimeSubform.vue';
import RuntimeTableForm from './RuntimeTableForm.vue';
import RuntimeUploadField from './RuntimeUploadField.vue';

interface FormCreateStatic {
  component: (name: string, component?: Component) => Component | undefined;
}

const formCreateStatic = FormCreate as unknown as FormCreateStatic;

let registered = false;

/**
 * 向 @form-create/element-ui 注册表单运行时组件（#59，应用内只需注册一次）：
 * - LingCraft 业务/高级字段（lc*）、子表单 group、表格表单族、隐藏域；
 * - 展示/图表/Mermaid 节点、审批记录、展示值、按钮业务组件；
 * - 布局容器（lcFlex/lcFlex2/lcCell/lcInlineForm/lcSubFormCard/lcStepForm/lcStep/lcDialog/lcDrawer）；
 * - 官方 designer 内置运行时组件薄封装：FcTitle / FcTable / SignaturePad / FcEditor 与上传值适配 upload。
 */
export function registerRuntimeFormComponents(): void {
  if (registered) return;
  registered = true;

  for (const type of LC_FIELD_ADAPTER_TYPES) {
    formCreateStatic.component(type, makeFieldAdapter(type));
  }

  // 原生类型接管（值/交互保持旧格式）：上传值 {id,name,url}[]、富文本 DOMPurify、手写签名
  // eslint-disable-next-line vue/multi-word-component-names
  formCreateStatic.component('upload', RuntimeUploadField);
  formCreateStatic.component('FcEditor', RuntimeRichTextField);
  formCreateStatic.component('SignaturePad', RuntimeSignatureField);
  formCreateStatic.component('FcTitle', RuntimeTitleNode);
  formCreateStatic.component('FcTable', RuntimeFcTableNode);
  // 原生级联选择薄包装（ElCascader 不透传 data-testid/事件）
  // eslint-disable-next-line vue/multi-word-component-names
  formCreateStatic.component('cascader', RuntimeCascaderField);

  // 子表单（group）与表格表单族（tableForm/lcNestedTableForm/lcNestedSubTableForm/lcInfiniteTableForm）
  // eslint-disable-next-line vue/multi-word-component-names
  formCreateStatic.component('group', makeModelAdapter('group', RuntimeSubform, 'subform'));
  formCreateStatic.component('tableForm', makeModelAdapter('tableForm', RuntimeTableForm, 'tableform'));
  for (const type of ['lcNestedTableForm', 'lcNestedSubTableForm', 'lcInfiniteTableForm']) {
    formCreateStatic.component(type, makeModelAdapter(type, RuntimeTableForm, 'tableform'));
  }

  formCreateStatic.component('lcHidden', RuntimeHiddenField);
  formCreateStatic.component('lcSubFormCard', RuntimeSubFormCard);
  formCreateStatic.component('lcFlex', makeContainerAdapter('flex'));
  formCreateStatic.component('lcFlex2', makeContainerAdapter('flex2'));
  formCreateStatic.component('lcCell', makeContainerAdapter('cell'));
  formCreateStatic.component('lcInlineForm', makeContainerAdapter('inlineForm'));
  formCreateStatic.component('lcStepForm', RuntimeStepForm);
  formCreateStatic.component('lcStep', RuntimeStepNode);
  formCreateStatic.component('lcDialog', makePopupAdapter('dialog'));
  formCreateStatic.component('lcDrawer', makePopupAdapter('drawer'));
  formCreateStatic.component('lcValue', RuntimeValueNode);
  formCreateStatic.component('lcApprovalRecord', RuntimeApprovalNode);
  formCreateStatic.component('lcButton', RuntimeButtonNode);

  for (const [kind, name] of DISPLAY_ADAPTERS) {
    formCreateStatic.component(name, makeDisplayAdapter(kind));
  }
  for (const [chartType, name] of CHART_ADAPTERS) {
    formCreateStatic.component(name, makeChartAdapter(chartType));
  }
  for (const [diagramType, name] of MERMAID_ADAPTERS) {
    formCreateStatic.component(name, makeMermaidAdapter(diagramType));
  }
}
