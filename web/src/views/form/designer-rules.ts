import { defineComponent, h } from 'vue';
import FcDesigner from '@form-create/designer';
// 官方 zh-cn 语言包（UMD/CJS 入口，无类型声明），在其基础上覆盖组件菜单显示名称
// @ts-expect-error 语言包入口无类型声明
import zhCnLocaleModule from '@form-create/designer/locale/zh-cn.js';
// 上游拖拽规则只读引用：在其基础上补默认子项配置，不 fork 或改写上游文件
// @ts-expect-error 上游规则模块无类型声明
import upstreamGroupRule from '@form-create/designer/src/config/rule/group.js';
// @ts-expect-error 上游规则模块无类型声明
import upstreamTableRule from '@form-create/designer/src/config/rule/table.js';
// @ts-expect-error 上游规则模块无类型声明
import upstreamTableFormColumnRule from '@form-create/designer/src/config/rule/tableFormColumn.js';
import {
  CHART_COMPONENT_NAMES,
  CHART_DEFAULT_HEIGHT,
  CHART_TYPE_LABELS,
  CHART_TYPES,
  DEFAULT_CHART_DATA,
  DEFAULT_MERMAID_SOURCE,
  MERMAID_COMPONENT_NAMES,
  MERMAID_DIAGRAM_LABELS,
  MERMAID_DIAGRAM_TYPES,
  type ChartType,
  type MermaidDiagramType,
} from './chart-config';
import type { DesignerRule } from './form-schema';
import { DISPLAY_NODE_LABELS, DISPLAY_NODE_NAMES, type DisplayNodeKind } from './display-config';
import { makeCanvasPreview } from './designer-preview';

/**
 * @form-create/designer 定制配置（#58 原生设计器重做）：
 * - 左侧组件栏 = 官方原生 40 项（基础/子表单/辅助/布局组件） + LingCraft 业务/高级/数据/布局/图表/Mermaid/弹层/展示/模板组件；
 * - 自定义组件按 T13 契约输出规范 type（lcUserPicker、lcFlex、lcLineChart 等）与合规 props；
 * - 右侧组件页签 = 原生 属性/校验/样式/事件/联动/自定义属性 + LingCraft 扩展面板；
 * - 右侧表单页签 = 原生 option 配置 + 内嵌 LingCraft 表单级配置（见 FormConfigPanel）。
 */

let fieldSeq = 0;

/** 生成合法的默认列名（符合 [a-z][a-z0-9_]*，且带前缀便于识别组件类型） */
export function nextFieldName(prefix: string): string {
  fieldSeq += 1;
  return `${prefix}_${Date.now().toString(36)}${fieldSeq.toString(36)}`;
}

interface DesignerStaticApi {
  addDragRule: (rule: unknown | unknown[]) => void;
  localeProps: (t: (name: string) => string, prefix: string, rules: DesignerRule[]) => DesignerRule[];
  makeOptionsRule: (t: (name: string) => string, to?: string, label?: string, value?: string) => DesignerRule;
  makeTreeOptions: (pre: string, config: { label: string; value: string }, level?: number) => DesignerRule[];
  makeTreeOptionsRule: (
    t: (name: string) => string,
    to: string,
    label?: string,
    value?: string,
    children?: string,
  ) => DesignerRule;
}

const designerStatic = FcDesigner as unknown as DesignerStaticApi;

/** 默认扁平选项（与既有表单运行时 E2E/默认值保持一致的 选项01/02/03） */
function defaultOptions(): Array<{ label: string; value: string }> {
  return [
    { label: '选项01', value: '1' },
    { label: '选项02', value: '2' },
    { label: '选项03', value: '3' },
  ];
}

function cloneOptions(): Array<{ label: string; value: string }> {
  return defaultOptions().map((option) => ({ ...option }));
}

/** 关联表单字段「目标表单」下拉候选项（FormDesigner 挂载时加载） */
let relationFormOptions: Array<{ label: string; value: number }> = [];

export function setRelationFormOptions(forms: Array<{ id: number; name: string }>): void {
  relationFormOptions = forms.map((form) => ({ label: form.name, value: form.id }));
}

/** 规范字段组件工厂：按契约输出 type/field/title/props/options */
function fieldRule(
  type: string,
  title: string,
  field: string,
  props: Record<string, unknown> = {},
  extra: Partial<DesignerRule> = {},
): DesignerRule {
  return {
    type,
    _fc_drag_tag: type,
    field,
    title,
    info: '',
    $required: false,
    props,
    ...extra,
  };
}

/** 规范非字段组件工厂：不输出 field/$required/value */
function nodeRule(type: string, props: Record<string, unknown> = {}, extra: Partial<DesignerRule> = {}): DesignerRule {
  return {
    type,
    _fc_drag_tag: type,
    props,
    ...extra,
  };
}

function placeholderProps(title?: string): DesignerRule[] {
  return [{ type: 'input', field: 'placeholder', title: '占位提示', props: title ? { placeholder: title } : {} }];
}

// ---------------- 业务组件（10） ----------------

const lcButtonDragRule = {
  menu: 'business',
  icon: 'icon-btn',
  label: '按钮',
  name: 'lcButton',
  drag: true,
  inside: false,
  mask: false,
  event: ['click'],
  validate: false,
  rule() {
    // v3：默认内联自定义按钮（随表单保存，不进按钮目录）；可在右侧配置切换为标准动作或编辑点击事件
    return nodeRule('lcButton', {
      key: nextFieldName('button'),
      label: '按钮',
      icon: '',
      buttonStyle: 'default',
      position: 'formInline',
    });
  },
  props() {
    return [{ type: 'lcButtonConfig' }];
  },
};

const approvalRecordDragRule = {
  menu: 'business',
  icon: 'icon-card',
  label: '审批记录',
  name: 'lcApprovalRecord',
  drag: true,
  inside: false,
  mask: false,
  rule() {
    return nodeRule('lcApprovalRecord', { title: '审批记录' }, { style: { width: '100%' } });
  },
  props() {
    return [{ type: 'input', field: 'title', title: '标题', props: { placeholder: '默认：审批记录' } }];
  },
};

function businessSelectRule(
  name: string,
  label: string,
  prefix: string,
  propsFactory: () => Record<string, unknown>,
  propsPanel: () => DesignerRule[],
  event?: string[],
) {
  return {
    menu: 'business',
    icon: 'icon-select',
    label,
    name,
    input: true,
    ...(event ? { event } : {}),
    rule() {
      return fieldRule(name, label, nextFieldName(prefix), propsFactory());
    },
    props: propsPanel,
  };
}

const userPickerDragRule = businessSelectRule(
  'lcUserPicker',
  '用户选择器',
  'users',
  () => ({ multiple: false }),
  () => [{ type: 'switch', field: 'multiple', title: '多选', value: false }],
);

const deptPickerDragRule = businessSelectRule(
  'lcDeptPicker',
  '部门选择器',
  'depts',
  () => ({ multiple: false }),
  () => [{ type: 'switch', field: 'multiple', title: '多选', value: false }],
);

const rolePickerDragRule = businessSelectRule(
  'lcRolePicker',
  '角色选择器',
  'roles',
  () => ({ multiple: true }),
  // 角色默认多选，可配置为单选（与用户/部门选择器同一弹窗家族）
  () => [{ type: 'switch', field: 'multiple', title: '多选', value: true }],
);

/** 关联表单拖入时默认选中首个可用目标表单（候选项由 FormDesigner 挂载时加载） */
function defaultRelationTargetFormId(): number | null {
  return relationFormOptions[0]?.value ?? null;
}

const relationDragRule = businessSelectRule(
  'lcRelation',
  '关联表单',
  'relation',
  () => ({ targetFormId: defaultRelationTargetFormId() }),
  () => [
    {
      type: 'select',
      field: 'targetFormId',
      title: '目标表单',
      options: [...relationFormOptions],
      props: { placeholder: '选择要关联的表单' },
    },
  ],
);

const serialDragRule = businessSelectRule(
  'lcSerial',
  '流水号',
  'serial',
  () => ({ serialPrefix: '' }),
  () => [{ type: 'input', field: 'serialPrefix', title: '流水号前缀', props: { placeholder: '选填，如 SQ' } }],
);

const hiddenDragRule = businessSelectRule(
  'lcHidden',
  '隐藏域',
  'hidden',
  () => ({}),
  () => placeholderProps(),
);

// ---------------- 高级表单（10） ----------------

const mentionDragRule = {
  menu: 'advanced',
  icon: 'icon-input',
  label: '提及输入',
  name: 'lcMention',
  input: true,
  event: ['change'],
  rule() {
    return fieldRule('lcMention', '提及输入', nextFieldName('mention'), { prefix: '@' }, { options: cloneOptions() });
  },
  props(_rule: unknown, { t }: { t: (name: string) => string }) {
    return [
      designerStatic.makeOptionsRule(t, 'options'),
      ...placeholderProps(),
      { type: 'input', field: 'prefix', title: '触发字符', value: '@' },
    ];
  },
};

const segmentedDragRule = {
  menu: 'advanced',
  icon: 'icon-radio',
  label: '分段选择',
  name: 'lcSegmented',
  input: true,
  event: ['change'],
  rule() {
    return fieldRule('lcSegmented', '分段选择', nextFieldName('segmented'), {}, { options: cloneOptions() });
  },
  props(_rule: unknown, { t }: { t: (name: string) => string }) {
    return [designerStatic.makeOptionsRule(t, 'options'), ...placeholderProps()];
  },
};

const cityDragRule = businessSelectRule(
  'lcCity',
  '省市区选择',
  'city',
  () => ({ placeholder: '请选择省 / 市 / 区' }),
  () => placeholderProps(),
);

const tdtMapDragRule = businessSelectRule(
  'lcTdtMap',
  '天地图选点',
  'location',
  () => ({ placeholder: '点击地图选点' }),
  () => placeholderProps(),
);

const idDragRule = businessSelectRule(
  'lcId',
  '编号生成',
  'autoid',
  () => ({ serialPrefix: '' }),
  () => [{ type: 'input', field: 'serialPrefix', title: '编号前缀', props: { placeholder: '选填，如 NO' } }],
);

const valueDragRule = {
  menu: 'advanced',
  icon: 'icon-value',
  label: '展示值',
  name: 'lcValue',
  drag: true,
  inside: false,
  mask: false,
  rule() {
    return nodeRule('lcValue', { label: '展示值', target: '' });
  },
  props() {
    return [
      { type: 'input', field: 'label', title: '标题' },
      { type: 'input', field: 'target', title: '目标字段', props: { placeholder: '目标字段列名（选填）' } },
    ];
  },
};

const stepDragRule = {
  label: '步骤',
  name: 'lcStep',
  drag: true,
  inside: true,
  dragBtn: false,
  mask: false,
  validate: false,
  rule() {
    return nodeRule('lcStep', { title: '步骤' }, { title: '步骤', children: [] });
  },
  props() {
    return [{ type: 'input', field: 'title', title: '步骤标题' }];
  },
};

const stepFormDragRule = {
  menu: 'advanced',
  icon: 'icon-tab',
  label: '分步表单',
  name: 'lcStepForm',
  mask: false,
  children: 'lcStep',
  childrenLen: 2,
  validate: false,
  rule() {
    return nodeRule('lcStepForm', {}, { style: { width: '100%' }, children: [] });
  },
  props() {
    return [];
  },
};

function defaultSubField(): Record<string, unknown> {
  return { name: 'name', label: '名称', type: 'input', required: false, options: [] };
}

/** 表格布局单元格（slot 行:列，与官方 lcTable43 模板一致） */
function defaultTableCell(slot: string): Record<string, unknown> {
  return {
    type: 'div',
    _fc_drag_tag: 'text',
    native: true,
    props: {},
    children: [''],
    slot,
  };
}

function nestedTableRule(name: string, label: string, prefix: string, nested: boolean) {
  return {
    menu: 'advanced',
    icon: 'icon-table',
    label,
    name,
    input: true,
    rule() {
      const props: Record<string, unknown> = {
        subFields: [defaultSubField()],
        minRows: 0,
        maxRows: 0,
        showRowNumber: true,
        copyable: false,
      };
      if (nested) {
        props.nestedSubFields = [defaultSubField()];
      }
      return fieldRule(name, label, nextFieldName(prefix), props);
    },
    props() {
      const list: DesignerRule[] = [
        {
          type: 'inputNumber',
          field: 'minRows',
          title: '最小行数',
          value: 0,
          props: { min: 0, max: 100, step: 1 },
        },
        {
          type: 'inputNumber',
          field: 'maxRows',
          title: '最大行数（0 不限）',
          value: 0,
          props: { min: 0, max: 200, step: 1 },
        },
        { type: 'switch', field: 'showRowNumber', title: '显示行号', value: true },
        { type: 'switch', field: 'copyable', title: '允许复制行', value: false },
        { type: 'lcSubFieldsConfig' },
      ];
      return list;
    },
  };
}

const nestedTableFormDragRule = nestedTableRule('lcNestedTableForm', '嵌套表格表单', 'nestedtable', true);
const nestedSubTableFormDragRule = nestedTableRule('lcNestedSubTableForm', '嵌套子表表单', 'nestedsubtable', true);
const infiniteTableFormDragRule = nestedTableRule('lcInfiniteTableForm', '无限行表格表单', 'infinitetable', false);

// ---------------- 数据/表格（3） ----------------

function dataTableProps(): Record<string, unknown> {
  return {
    tableColumns: '[{"field":"id","label":"编号"},{"field":"name","label":"名称"}]',
    tableRows: '[]',
    fetchUrl: '',
    pageSize: 10,
    selectable: 'multi',
    rowKey: 'id',
    tree: false,
  };
}

function dataTablePanel(): DesignerRule[] {
  return [
    {
      type: 'input',
      field: 'tableColumns',
      title: '列配置 JSON',
      props: {
        type: 'textarea',
        rows: 3,
        placeholder: '[{"field":"id","label":"编号","width":80,"sortable":true}]',
      },
    },
    {
      type: 'input',
      field: 'tableRows',
      title: '静态数据 JSON',
      props: { type: 'textarea', rows: 3, placeholder: '[{"id":1,"name":"示例"}]' },
    },
    {
      type: 'input',
      field: 'fetchUrl',
      title: '接口地址',
      props: { placeholder: '选填，GET 接口（以 / 或 http(s):// 开头）' },
    },
    {
      type: 'inputNumber',
      field: 'pageSize',
      title: '每页条数',
      value: 10,
      props: { min: 0, max: 200, step: 1 },
    },
    {
      type: 'select',
      field: 'selectable',
      title: '选择模式',
      value: 'multi',
      options: [
        { label: '无', value: 'none' },
        { label: '单选', value: 'single' },
        { label: '多选', value: 'multi' },
      ],
    },
    { type: 'input', field: 'rowKey', title: '行键字段', value: 'id' },
    { type: 'switch', field: 'tree', title: '树表', value: false },
  ];
}

const dataTableDragRule = businessSelectRule('lcDataTable', '数据表格', 'table', dataTableProps, dataTablePanel);
const vxeDataTableDragRule = businessSelectRule(
  'lcVxeDataTable',
  'VXE 数据表格',
  'vxetable',
  dataTableProps,
  dataTablePanel,
);

const dataSelectDragRule = {
  menu: 'data',
  icon: 'icon-select',
  label: '弹窗选择',
  name: 'lcDataSelect',
  input: true,
  event: ['change'],
  rule() {
    return fieldRule(
      'lcDataSelect',
      '弹窗选择',
      nextFieldName('dselect'),
      { multiple: false },
      {
        options: cloneOptions(),
      },
    );
  },
  props(_rule: unknown, { t }: { t: (name: string) => string }) {
    return [
      designerStatic.makeOptionsRule(t, 'options'),
      { type: 'switch', field: 'multiple', title: '多选', value: false },
    ];
  },
};

// ---------------- 布局扩展（4 个可拖入容器 + lcStep） ----------------

const flexDragRule = {
  menu: 'lcLayout',
  icon: 'icon-row',
  label: '弹性布局',
  name: 'lcFlex',
  drag: true,
  inside: false,
  mask: false,
  validate: false,
  rule() {
    return nodeRule(
      'lcFlex',
      { direction: 'row', justify: 'start', align: 'stretch', wrap: true, gap: 12 },
      { style: { width: '100%' }, children: [] },
    );
  },
  props() {
    return [
      {
        type: 'select',
        field: 'direction',
        title: '布局方向',
        value: 'row',
        options: [
          { label: '横向', value: 'row' },
          { label: '纵向', value: 'column' },
        ],
      },
      {
        type: 'select',
        field: 'justify',
        title: '水平对齐',
        value: 'start',
        options: [
          { label: '起始', value: 'start' },
          { label: '居中', value: 'center' },
          { label: '末尾', value: 'end' },
          { label: '两端对齐', value: 'between' },
          { label: '环绕', value: 'around' },
          { label: '均匀', value: 'evenly' },
        ],
      },
      {
        type: 'select',
        field: 'align',
        title: '垂直对齐',
        value: 'stretch',
        options: [
          { label: '拉伸', value: 'stretch' },
          { label: '起始', value: 'start' },
          { label: '居中', value: 'center' },
          { label: '末尾', value: 'end' },
        ],
      },
      { type: 'switch', field: 'wrap', title: '自动换行', value: true },
      { type: 'inputNumber', field: 'gap', title: '间距', value: 12, props: { min: 0, max: 64, step: 4 } },
    ];
  },
};

const flex2DragRule = {
  menu: 'lcLayout',
  icon: 'icon-row',
  label: '等分弹性布局',
  name: 'lcFlex2',
  drag: true,
  inside: false,
  mask: false,
  validate: false,
  rule() {
    return nodeRule('lcFlex2', { cols: 2, gap: 12 }, { style: { width: '100%' }, children: [] });
  },
  props() {
    return [
      { type: 'inputNumber', field: 'cols', title: '列数', value: 2, props: { min: 1, max: 6, step: 1 } },
      { type: 'inputNumber', field: 'gap', title: '间距', value: 12, props: { min: 0, max: 64, step: 4 } },
    ];
  },
};

const cellDragRule = {
  menu: 'lcLayout',
  icon: 'icon-card',
  label: '布局单元',
  name: 'lcCell',
  drag: true,
  inside: false,
  mask: false,
  validate: false,
  rule() {
    return nodeRule('lcCell', { span: 12 }, { style: { width: '100%' }, children: [] });
  },
  props() {
    return [
      { type: 'inputNumber', field: 'span', title: '占比（1-24）', value: 12, props: { min: 1, max: 24, step: 1 } },
    ];
  },
};

const inlineFormDragRule = {
  menu: 'lcLayout',
  icon: 'icon-input',
  label: '行内表单',
  name: 'lcInlineForm',
  drag: true,
  inside: false,
  mask: false,
  validate: false,
  rule() {
    return nodeRule('lcInlineForm', { gap: 12 }, { style: { width: '100%' }, children: [] });
  },
  props() {
    return [{ type: 'inputNumber', field: 'gap', title: '间距', value: 12, props: { min: 0, max: 64, step: 4 } }];
  },
};

const layoutContainerDragRules = [flexDragRule, flex2DragRule, cellDragRule, inlineFormDragRule, stepFormDragRule];

// ---------------- 弹层（2） ----------------

const dialogDragRule = {
  menu: 'popup',
  icon: 'icon-card',
  label: '弹窗',
  name: 'lcDialog',
  drag: true,
  inside: false,
  mask: false,
  validate: false,
  rule() {
    return nodeRule('lcDialog', { title: '弹窗' }, { title: '弹窗', style: { width: '100%' }, children: [] });
  },
  props() {
    return [{ type: 'input', field: 'title', title: '标题' }];
  },
};

const drawerDragRule = {
  menu: 'popup',
  icon: 'icon-tab',
  label: '抽屉',
  name: 'lcDrawer',
  drag: true,
  inside: false,
  mask: false,
  validate: false,
  rule() {
    return nodeRule('lcDrawer', { title: '抽屉' }, { title: '抽屉', style: { width: '100%' }, children: [] });
  },
  props() {
    return [{ type: 'input', field: 'title', title: '标题' }];
  },
};

// ---------------- 图表（10）与 Mermaid（9） ----------------

function chartDragRule(chartType: ChartType) {
  const label = CHART_TYPE_LABELS[chartType];
  const name = CHART_COMPONENT_NAMES[chartType];
  const isLine = chartType === 'line' || chartType === 'area';
  return {
    menu: 'chart',
    icon: 'icon-data',
    label,
    name,
    drag: true,
    inside: false,
    mask: false,
    validate: false,
    rule() {
      return nodeRule(name, {
        title: label,
        height: CHART_DEFAULT_HEIGHT,
        showLegend: true,
        showLabel: false,
        smooth: true,
        doughnut: false,
        chartData: DEFAULT_CHART_DATA[chartType],
      });
    },
    props() {
      const list: DesignerRule[] = [
        { type: 'input', field: 'title', title: '图表标题', props: { placeholder: '选填，图表卡片标题' } },
        {
          type: 'input',
          field: 'chartData',
          title: '图表数据 JSON',
          props: { type: 'textarea', rows: 4, placeholder: '按图表类型配置静态数据 JSON' },
        },
        {
          type: 'inputNumber',
          field: 'height',
          title: '高度',
          value: CHART_DEFAULT_HEIGHT,
          props: { min: 120, max: 800, step: 10 },
        },
        { type: 'switch', field: 'showLegend', title: '显示图例', value: true },
        { type: 'switch', field: 'showLabel', title: '显示标签', value: false },
      ];
      if (isLine) {
        list.push({ type: 'switch', field: 'smooth', title: '平滑曲线', value: true });
      }
      if (chartType === 'pie') {
        list.push({ type: 'switch', field: 'doughnut', title: '环形图', value: false });
      }
      return list;
    },
  };
}

const chartDragRules = CHART_TYPES.map((chartType) => chartDragRule(chartType));

function mermaidDragRule(diagramType: MermaidDiagramType) {
  const label = MERMAID_DIAGRAM_LABELS[diagramType];
  const name = MERMAID_COMPONENT_NAMES[diagramType];
  return {
    menu: 'mermaid',
    icon: 'icon-tab',
    label,
    name,
    drag: true,
    inside: false,
    mask: false,
    validate: false,
    rule() {
      return nodeRule(name, {
        title: label,
        content: DEFAULT_MERMAID_SOURCE[diagramType],
        mermaidConfig: '{}',
        theme: 'auto',
      });
    },
    props() {
      return [
        { type: 'input', field: 'title', title: '图表标题', props: { placeholder: '选填，图表卡片标题' } },
        {
          type: 'input',
          field: 'content',
          title: '源码',
          props: { type: 'textarea', rows: 5, placeholder: 'Mermaid 图表源码' },
        },
        {
          type: 'input',
          field: 'mermaidConfig',
          title: '配置 JSON',
          props: { type: 'textarea', rows: 2, placeholder: '{"themeVariables":{"primaryColor":"#ff8800"}}' },
        },
        {
          type: 'select',
          field: 'theme',
          title: '主题',
          value: 'auto',
          options: [
            { label: '跟随主题', value: 'auto' },
            { label: '默认', value: 'default' },
            { label: '深色', value: 'dark' },
            { label: '森林', value: 'forest' },
            { label: '中性', value: 'neutral' },
            { label: '基础', value: 'base' },
          ],
        },
      ];
    },
  };
}

const mermaidDragRules = MERMAID_DIAGRAM_TYPES.map((diagramType) => mermaidDragRule(diagramType));

// ---------------- 展示组件（14）与模板（2） ----------------

function displayDragRule(
  kind: DisplayNodeKind,
  options: { icon: string; menu?: string; defaults: Record<string, unknown>; props: () => DesignerRule[] },
) {
  const label = DISPLAY_NODE_LABELS[kind];
  const name = DISPLAY_NODE_NAMES[kind];
  return {
    menu: options.menu ?? 'display',
    icon: options.icon,
    label,
    name,
    drag: true,
    inside: false,
    mask: false,
    validate: false,
    rule() {
      return nodeRule(name, { ...options.defaults });
    },
    props: options.props,
  };
}

const statisticDragRule = displayDragRule('statistic', {
  icon: 'icon-number',
  defaults: { title: '统计数值', value: 0, precision: 0, prefix: '', suffix: '' },
  props: () => [
    { type: 'input', field: 'title', title: '统计标题', props: { placeholder: '选填，统计项标题' } },
    { type: 'inputNumber', field: 'value', title: '数值', value: 0, props: { step: 1 } },
    { type: 'inputNumber', field: 'precision', title: '小数位数', value: 0, props: { min: 0, max: 6, step: 1 } },
    { type: 'input', field: 'prefix', title: '前缀', props: { placeholder: '选填，如 ¥' } },
    { type: 'input', field: 'suffix', title: '后缀', props: { placeholder: '选填，如 元' } },
  ],
});

const linkDragRule = displayDragRule('link', {
  icon: 'icon-link',
  defaults: { content: '示例链接', href: 'https://example.com', linkType: 'default', underline: true },
  props: () => [
    { type: 'input', field: 'content', title: '链接文字' },
    { type: 'input', field: 'href', title: '链接地址', props: { placeholder: 'http(s):// 或 /站内路径' } },
    {
      type: 'select',
      field: 'linkType',
      title: '链接类型',
      value: 'default',
      options: [
        { label: '默认', value: 'default' },
        { label: '主要', value: 'primary' },
        { label: '成功', value: 'success' },
        { label: '警告', value: 'warning' },
        { label: '危险', value: 'danger' },
        { label: '信息', value: 'info' },
      ],
    },
    { type: 'switch', field: 'underline', title: '显示下划线', value: true },
  ],
});

const tooltipDragRule = displayDragRule('tooltip', {
  icon: 'icon-alert',
  defaults: { content: '提示内容', text: '悬停查看', placement: 'top', effect: 'dark' },
  props: () => [
    { type: 'input', field: 'text', title: '展示文字' },
    { type: 'input', field: 'content', title: '提示内容' },
    {
      type: 'select',
      field: 'placement',
      title: '弹出位置',
      value: 'top',
      options: [
        { label: '上方', value: 'top' },
        { label: '下方', value: 'bottom' },
        { label: '左侧', value: 'left' },
        { label: '右侧', value: 'right' },
      ],
    },
    {
      type: 'select',
      field: 'effect',
      title: '主题',
      value: 'dark',
      options: [
        { label: '深色', value: 'dark' },
        { label: '浅色', value: 'light' },
      ],
    },
  ],
});

const watermarkDragRule = displayDragRule('watermark', {
  icon: 'icon-tag',
  defaults: { content: '内部资料', fontSize: 16, opacity: 0.2, rotate: -22, gap: 100, height: 120 },
  props: () => [
    { type: 'input', field: 'content', title: '水印文字' },
    { type: 'inputNumber', field: 'fontSize', title: '字号', value: 16, props: { min: 12, max: 120, step: 1 } },
    {
      type: 'inputNumber',
      field: 'opacity',
      title: '透明度',
      value: 0.2,
      props: { min: 0.05, max: 1, step: 0.05 },
    },
    {
      type: 'inputNumber',
      field: 'rotate',
      title: '旋转角度',
      value: -22,
      props: { min: -180, max: 180, step: 1 },
    },
    { type: 'inputNumber', field: 'gap', title: '间距', value: 100, props: { min: 20, max: 400, step: 10 } },
    { type: 'inputNumber', field: 'height', title: '高度', value: 120, props: { min: 40, max: 600, step: 10 } },
  ],
});

const avatarDragRule = displayDragRule('avatar', {
  icon: 'icon-image',
  defaults: { src: '', text: '张三', shape: 'circle', size: 48 },
  props: () => [
    { type: 'input', field: 'src', title: '图片地址', props: { placeholder: '选填，http(s):// 或 /站内路径' } },
    { type: 'input', field: 'text', title: '头像文字', props: { placeholder: '选填，最多 8 个字符' } },
    {
      type: 'select',
      field: 'shape',
      title: '形状',
      value: 'circle',
      options: [
        { label: '圆形', value: 'circle' },
        { label: '方形', value: 'square' },
      ],
    },
    { type: 'inputNumber', field: 'size', title: '尺寸', value: 48, props: { min: 16, max: 160, step: 4 } },
  ],
});

const descriptionsDragRule = displayDragRule('descriptions', {
  icon: 'icon-card',
  defaults: {
    title: '基本信息',
    columns: 2,
    border: true,
    descriptionsItems: '[{"label":"姓名","value":"张三"},{"label":"部门","value":"研发部"}]',
  },
  props: () => [
    { type: 'input', field: 'title', title: '列表标题', props: { placeholder: '选填' } },
    { type: 'inputNumber', field: 'columns', title: '列数', value: 2, props: { min: 1, max: 4, step: 1 } },
    { type: 'switch', field: 'border', title: '显示边框', value: true },
    {
      type: 'input',
      field: 'descriptionsItems',
      title: '描述项 JSON',
      props: { type: 'textarea', rows: 3, placeholder: '[{"label":"姓名","value":"张三"}]' },
    },
  ],
});

const paragraphDragRule = displayDragRule('paragraph', {
  icon: 'icon-paragraph',
  defaults: { content: '段落内容', align: 'left' },
  props: () => [
    {
      type: 'input',
      field: 'content',
      title: '段落内容',
      props: { type: 'textarea', rows: 3, placeholder: '支持换行' },
    },
    {
      type: 'select',
      field: 'align',
      title: '对齐方式',
      value: 'left',
      options: [
        { label: '左对齐', value: 'left' },
        { label: '居中', value: 'center' },
        { label: '右对齐', value: 'right' },
      ],
    },
  ],
});

const markdownDragRule = displayDragRule('markdown', {
  icon: 'icon-html',
  defaults: { title: '说明', content: '# 标题\n\n正文 **加粗**' },
  props: () => [
    { type: 'input', field: 'title', title: 'Markdown 标题', props: { placeholder: '选填' } },
    {
      type: 'input',
      field: 'content',
      title: 'Markdown 内容',
      props: { type: 'textarea', rows: 6, placeholder: '支持 Markdown 语法（运行时安全渲染）' },
    },
  ],
});

const barcodeDragRule = displayDragRule('barcode', {
  icon: 'icon-data',
  defaults: { content: 'LC-2026-001', format: 'CODE128', width: 2, height: 60, showText: true },
  props: () => [
    { type: 'input', field: 'content', title: '条码内容' },
    {
      type: 'select',
      field: 'format',
      title: '条码格式',
      value: 'CODE128',
      options: [
        { label: 'CODE128', value: 'CODE128' },
        { label: 'CODE39', value: 'CODE39' },
        { label: 'EAN13', value: 'EAN13' },
      ],
    },
    { type: 'inputNumber', field: 'width', title: '条码宽度', value: 2, props: { min: 1, max: 4, step: 1 } },
    { type: 'inputNumber', field: 'height', title: '条码高度', value: 60, props: { min: 20, max: 200, step: 10 } },
    { type: 'switch', field: 'showText', title: '显示条码文字', value: true },
  ],
});

const qrcodeDragRule = displayDragRule('qrcode', {
  icon: 'icon-data',
  defaults: { content: 'https://example.com', size: 160, level: 'M' },
  props: () => [
    { type: 'input', field: 'content', title: '二维码内容', props: { type: 'textarea', rows: 2 } },
    { type: 'inputNumber', field: 'size', title: '二维码尺寸', value: 160, props: { min: 64, max: 400, step: 8 } },
    {
      type: 'select',
      field: 'level',
      title: '纠错等级',
      value: 'M',
      options: [
        { label: 'L（低）', value: 'L' },
        { label: 'M（中）', value: 'M' },
        { label: 'Q（较高）', value: 'Q' },
        { label: 'H（高）', value: 'H' },
      ],
    },
  ],
});

const audioDragRule = displayDragRule('audio', {
  icon: 'icon-upload',
  defaults: { title: '音频', src: '', autoplay: false, loop: false },
  props: () => [
    { type: 'input', field: 'title', title: '音频标题', props: { placeholder: '选填' } },
    { type: 'input', field: 'src', title: '音频地址', props: { placeholder: 'http(s):// 或 /api/files/... 直链' } },
    { type: 'switch', field: 'autoplay', title: '自动播放', value: false },
    { type: 'switch', field: 'loop', title: '循环播放', value: false },
  ],
});

const videoDragRule = displayDragRule('video', {
  icon: 'icon-image',
  defaults: {
    title: '视频',
    src: '',
    poster: '',
    width: 480,
    height: 270,
    controls: true,
    autoplay: false,
    muted: false,
    loop: false,
  },
  props: () => [
    { type: 'input', field: 'title', title: '视频标题', props: { placeholder: '选填' } },
    { type: 'input', field: 'src', title: '视频地址', props: { placeholder: 'http(s):// 或 /api/files/... 直链' } },
    { type: 'input', field: 'poster', title: '封面地址', props: { placeholder: '选填' } },
    { type: 'inputNumber', field: 'width', title: '视频宽度', value: 480, props: { min: 120, max: 1200, step: 10 } },
    { type: 'inputNumber', field: 'height', title: '视频高度', value: 270, props: { min: 60, max: 800, step: 10 } },
    { type: 'switch', field: 'controls', title: '显示控件', value: true },
    { type: 'switch', field: 'autoplay', title: '自动播放', value: false },
    { type: 'switch', field: 'muted', title: '静音', value: false },
    { type: 'switch', field: 'loop', title: '循环播放', value: false },
  ],
});

const iframeDragRule = displayDragRule('iframe', {
  icon: 'icon-tab',
  defaults: { title: '内嵌页面', src: '', height: 360, allowFullscreen: false },
  props: () => [
    { type: 'input', field: 'title', title: '内嵌页面标题', props: { placeholder: '选填' } },
    { type: 'input', field: 'src', title: '内嵌页面地址', props: { placeholder: '仅支持 http(s):// 地址' } },
    { type: 'inputNumber', field: 'height', title: '内嵌高度', value: 360, props: { min: 80, max: 1200, step: 10 } },
    { type: 'switch', field: 'allowFullscreen', title: '允许全屏', value: false },
  ],
});

const dropdownDragRule = displayDragRule('dropdown', {
  icon: 'icon-select',
  defaults: {
    label: '下拉菜单',
    trigger: 'click',
    buttonStyle: 'default',
    dropdownItems: '[{"label":"选项一","value":"1"},{"label":"选项二","value":"2"}]',
  },
  props: () => [
    { type: 'input', field: 'label', title: '按钮文字' },
    {
      type: 'select',
      field: 'trigger',
      title: '触发方式',
      value: 'click',
      options: [
        { label: '点击', value: 'click' },
        { label: '悬停', value: 'hover' },
      ],
    },
    {
      type: 'select',
      field: 'buttonStyle',
      title: '按钮样式',
      value: 'default',
      options: [
        { label: '默认', value: 'default' },
        { label: '主要', value: 'primary' },
        { label: '成功', value: 'success' },
        { label: '警告', value: 'warning' },
        { label: '危险', value: 'danger' },
        { label: '信息', value: 'info' },
      ],
    },
    {
      type: 'input',
      field: 'dropdownItems',
      title: '菜单项 JSON',
      props: {
        type: 'textarea',
        rows: 3,
        placeholder: '[{"label":"导出","value":"export","events":{"click":"api.message(\'导出\');"}}]',
      },
    },
  ],
});

const chineseAmountDragRule = displayDragRule('chineseAmount', {
  menu: 'template',
  icon: 'icon-bill',
  defaults: { title: '中文大写金额', source: '', amount: 0 },
  props: () => [
    { type: 'input', field: 'title', title: '金额标题', props: { placeholder: '选填' } },
    {
      type: 'input',
      field: 'source',
      title: '金额来源字段',
      props: { placeholder: '字段列名（选填，留空用静态金额）' },
    },
    { type: 'input', field: 'amount', title: '静态金额', props: { placeholder: '如 1234.56' } },
  ],
});

const durationDragRule = displayDragRule('duration', {
  menu: 'template',
  icon: 'icon-time',
  defaults: { title: '时长', source: '', seconds: 0 },
  props: () => [
    { type: 'input', field: 'title', title: '时长标题', props: { placeholder: '选填' } },
    {
      type: 'input',
      field: 'source',
      title: '时长来源字段',
      props: { placeholder: '字段列名（选填，留空用静态秒数）' },
    },
    {
      type: 'inputNumber',
      field: 'seconds',
      title: '静态秒数',
      value: 0,
      props: { min: 0, max: 315360000, step: 1 },
    },
  ],
});

const displayDragRules = [
  statisticDragRule,
  linkDragRule,
  tooltipDragRule,
  watermarkDragRule,
  avatarDragRule,
  descriptionsDragRule,
  paragraphDragRule,
  markdownDragRule,
  barcodeDragRule,
  qrcodeDragRule,
  audioDragRule,
  videoDragRule,
  iframeDragRule,
  dropdownDragRule,
];
const templateDragRules = [chineseAmountDragRule, durationDragRule];

/** 布局模板（拖入即生成官方原生 fcRow/fcTable 结构，模板本身不落库、无旧数据） */
function rowTemplateDragRule(name: string, label: string, cols: number) {
  const span = Math.floor(24 / cols);
  return {
    menu: 'template',
    icon: 'icon-row',
    label,
    name,
    drag: true,
    inside: false,
    mask: false,
    validate: false,
    rule() {
      return {
        type: 'fcRow',
        _fc_drag_tag: 'fcRow',
        props: { gutter: 12 },
        children: Array.from({ length: cols }, () => ({
          type: 'col',
          _fc_drag_tag: 'col',
          props: { span },
          children: [],
        })),
      };
    },
    props() {
      return [];
    },
  };
}

const table43TemplateDragRule = {
  menu: 'template',
  icon: 'icon-table',
  label: '4×3 表格布局',
  name: 'lcTable43',
  drag: true,
  inside: false,
  mask: false,
  validate: false,
  rule() {
    const children: Array<Record<string, unknown>> = [];
    for (let row = 1; row <= 3; row += 1) {
      for (let col = 1; col <= 4; col += 1) {
        children.push(defaultTableCell(`${row}:${col}`));
      }
    }
    return {
      type: 'fcTable',
      _fc_drag_tag: 'fcTable',
      props: { rule: { row: 3, col: 4 }, border: true },
      children,
    };
  },
  props() {
    return [];
  },
};

const layoutTemplateDragRules = [
  rowTemplateDragRule('lcCol3', '三列布局', 3),
  rowTemplateDragRule('lcCol4', '四列布局', 4),
  table43TemplateDragRule,
];

// ---------------- 原生组件规则修正/覆盖（表格表单隐藏列、标签页默认面板） ----------------

interface TableFormColumnRaw {
  label?: string;
  align?: string;
  required?: boolean;
  hidden?: boolean;
  style?: { width?: string; color?: string };
  rule?: unknown[];
}

/** 覆盖官方 tableForm：修复原生 parseRule 丢失列 hidden（读取 props.hidden）与空 style 的问题，契约仍为 type=tableForm + props.columns */
const tableFormDragRule = {
  menu: 'subform',
  icon: 'icon-table-form',
  label: '表格表单',
  name: 'tableForm',
  mask: false,
  input: true,
  subForm: 'array',
  sqlType: 'array',
  event: ['change', 'add', 'delete'],
  children: 'tableFormColumn',
  childrenLen: 1,
  loadRule(rule: DesignerRule) {
    if (!rule.props) rule.props = {};
    const columns = Array.isArray(rule.props.columns) ? (rule.props.columns as TableFormColumnRaw[]) : [];
    rule.children = columns.map((column) => {
      const style = column.style && typeof column.style === 'object' ? column.style : {};
      return {
        type: 'tableFormColumn',
        _fc_drag_tag: 'tableFormColumn',
        props: {
          label: column.label ?? '',
          align: column.align ?? '',
          required: column.required === true,
          hidden: column.hidden === true,
          width: style.width ?? '',
          color: style.color ?? '',
        },
        children: Array.isArray(column.rule) ? column.rule : [],
      };
    });
    delete rule.props.columns;
  },
  parseRule(rule: DesignerRule & { children?: unknown[] }) {
    const children = Array.isArray(rule.children) ? rule.children : [];
    const topProps = (rule.props ?? {}) as Record<string, unknown>;
    topProps.columns = children.map((child) => {
      const column = child as { props?: Record<string, unknown>; children?: unknown[] };
      const cp = column.props ?? {};
      const result: Record<string, unknown> = {
        label: typeof cp.label === 'string' ? cp.label : '',
        required: cp.required === true,
        hidden: cp.hidden === true,
        align: typeof cp.align === 'string' ? cp.align : '',
        rule: Array.isArray(column.children) ? column.children : [],
      };
      const style: Record<string, string> = {};
      if (typeof cp.width === 'string' && cp.width !== '') style.width = cp.width;
      if (typeof cp.color === 'string' && cp.color !== '') style.color = cp.color;
      if (Object.keys(style).length > 0) result.style = style;
      return result;
    });
    rule.props = topProps;
    rule.children = [];
  },
  rule() {
    return fieldRule('tableForm', '表格表单', nextFieldName('tableform'), {}, { children: [] });
  },
  props() {
    return [
      { type: 'switch', field: 'disabled', title: '禁用' },
      { type: 'switch', field: 'addable', title: '允许新增', value: true },
      { type: 'switch', field: 'deletable', title: '允许删除', value: true },
      { type: 'switch', field: 'showIndex', title: '显示序号', value: true },
      { type: 'switch', field: 'filterEmptyColumn', title: '过滤空列', value: false },
      { type: 'inputNumber', field: 'min', title: '最小行数', props: { min: 0 } },
      { type: 'inputNumber', field: 'max', title: '最大行数', props: { min: 0 } },
      { type: 'switch', field: 'copyable', title: '允许复制行（LingCraft 扩展）', value: false },
    ];
  },
};

/** 覆盖官方 group：新拖入由 design makeRule 生成 1 个可编辑/删除的子字段（ADR-0030） */
const groupDragRule = {
  ...upstreamGroupRule,
  children: 'input',
  childrenLen: 1,
};

/** 覆盖官方 tableFormColumn：新列自带 1 个可编辑/删除的子字段，避免空列被服务端拒绝 */
const tableFormColumnDragRule = {
  ...upstreamTableFormColumnRule,
  children: 'input',
  childrenLen: 1,
};

/** 表格布局单元格（辅助规则，仅作为 fcTable 的默认/新增子项） */
const fcTableCellDragRule = {
  name: 'fcTableCell',
  icon: 'icon-cell',
  aide: true,
  drag: true,
  dragBtn: false,
  mask: false,
  style: false,
  rule() {
    return { type: 'div', native: true, props: {}, children: [''] };
  },
  parseRule(rule: DesignerRule) {
    // 服务端 div 节点要求 space/text 拖拽标识
    rule._fc_drag_tag = 'text';
  },
  props(_rule: unknown, { t }: { t: (name: string) => string }) {
    return designerStatic.localeProps(t, 'text.props', [
      { type: 'input', field: 'formCreateChild', props: { type: 'textarea' } },
    ]);
  },
};

/** 覆盖官方 fcTable：新拖入预置 1 个可编辑/删除的单元格，并在 parseRule 补齐 slot（ADR-0030） */
const fcTableDragRule = {
  ...upstreamTableRule,
  children: 'fcTableCell',
  childrenLen: 1,
  parseRule(rule: DesignerRule) {
    const grid = (rule.props?.rule ?? {}) as { row?: number; col?: number };
    const col = typeof grid.col === 'number' && grid.col > 0 ? grid.col : 4;
    const children = Array.isArray(rule.children) ? rule.children : [];
    rule.children = children.map((child, index) => {
      if (child && typeof child === 'object' && !('slot' in child)) {
        return { ...child, slot: `${Math.floor(index / col) + 1}:${(index % col) + 1}` };
      }
      return child;
    });
  },
};

/** 覆盖官方 elTabs：新拖入默认创建一个选项卡面板（原生 40 项之一，标签页必须包含 elTabPane） */
const elTabsDragRule = {
  menu: 'layout',
  icon: 'icon-tab',
  label: '标签页',
  name: 'elTabs',
  mask: false,
  event: ['tabClick', 'tabChange', 'tabRemove', 'tabAdd', 'edit'],
  children: 'elTabPane',
  childrenLen: 1,
  rule() {
    return { type: 'elTabs', props: {}, style: { width: '100%' }, children: [] };
  },
  props() {
    return [
      {
        type: 'select',
        field: 'type',
        title: '样式',
        options: [
          { label: '默认', value: '' },
          { label: 'card', value: 'card' },
          { label: 'border-card', value: 'border-card' },
        ],
      },
      { type: 'switch', field: 'closable', title: '可关闭' },
      {
        type: 'select',
        field: 'tabPosition',
        title: '标签位置',
        value: 'top',
        options: [
          { label: '顶部', value: 'top' },
          { label: '右侧', value: 'right' },
          { label: '左侧', value: 'left' },
          { label: '底部', value: 'bottom' },
        ],
      },
      { type: 'switch', field: 'stretch', title: '标签等宽' },
    ];
  },
};

/** 覆盖官方 text：仅将图标改内置语义图标 icon-write（与组件面板一致），规则/属性面板/行为保持官方实现 */
const textDragRule = {
  menu: 'aide',
  icon: 'icon-write',
  label: '文字',
  name: 'text',
  rule({ t }: { t: (name: string) => string }) {
    return {
      type: 'div',
      title: '',
      native: true,
      style: {
        whiteSpace: 'pre-line',
        width: '100%',
      },
      children: [t('com.text.name')],
    };
  },
  watch: {
    formCreateNative({ value, rule }: { value: unknown; rule: DesignerRule }) {
      if (value) {
        rule.title = '';
      }
    },
  },
  props(_rule: unknown, { t }: { t: (name: string) => string }) {
    return designerStatic.localeProps(t, 'text.props', [
      {
        type: 'input',
        field: 'formCreateChild',
        props: { type: 'textarea' },
      },
    ]);
  },
};

/** 覆盖官方 elCollapse：新拖入默认创建一个折叠面板项 */
const elCollapseDragRule = {
  menu: 'layout',
  icon: 'icon-collapse',
  label: '折叠面板',
  name: 'elCollapse',
  mask: false,
  children: 'elCollapseItem',
  childrenLen: 1,
  rule() {
    return { type: 'elCollapse', props: {}, style: { width: '100%' }, children: [] };
  },
  props() {
    return [{ type: 'switch', field: 'accordion', title: '手风琴模式' }];
  },
};

designerStatic.addDragRule([
  ...chartDragRules,
  ...mermaidDragRules,
  ...displayDragRules,
  ...layoutContainerDragRules,
  ...templateDragRules,
  ...layoutTemplateDragRules,
  lcButtonDragRule,
  approvalRecordDragRule,
  userPickerDragRule,
  deptPickerDragRule,
  rolePickerDragRule,
  relationDragRule,
  serialDragRule,
  hiddenDragRule,
  mentionDragRule,
  segmentedDragRule,
  cityDragRule,
  tdtMapDragRule,
  idDragRule,
  valueDragRule,
  stepDragRule,
  dataTableDragRule,
  vxeDataTableDragRule,
  dataSelectDragRule,
  nestedTableFormDragRule,
  nestedSubTableFormDragRule,
  infiniteTableFormDragRule,
  dialogDragRule,
  drawerDragRule,
  tableFormDragRule,
  tableFormColumnDragRule,
  groupDragRule,
  fcTableDragRule,
  fcTableCellDragRule,
  elTabsDragRule,
  elCollapseDragRule,
  textDragRule,
]);

// ---------------- 自定义组件画布/预览占位组件 ----------------

/**
 * 审批记录组件的画布占位（#90）：禁用态 miniature 步骤条，静态渲染不请求接口
 * （外观事实来源 docs/design/v5-samples/approval-record.html 的「表单设计器画布 · 组件占位预览」）。
 */
const APPROVAL_RECORD_MINI_STEPS: Array<{ name: string; tag: string; state: 'done' | 'current' | 'future' }> = [
  { name: '发起申请', tag: '已提交', state: 'done' },
  { name: '部门负责人审批', tag: '或签', state: 'done' },
  { name: '分管副总审批', tag: '当前节点', state: 'current' },
  { name: '财务复核', tag: '会签', state: 'future' },
];

const ApprovalRecordMiniPreview = defineComponent({
  name: 'LcDesignerApprovalRecordPreview',
  inheritAttrs: false,
  props: {
    title: { type: String, default: '审批记录' },
  },
  setup(props) {
    return () =>
      h(
        'div',
        {
          class: 'lc-ar-mini',
          'data-testid': 'designer-approval-record-preview',
          'aria-disabled': 'true',
        },
        [
          h('div', { class: 'lc-ar-mini-head' }, [
            h('span', { class: 'lc-ar-mini-title' }, props.title),
            h('span', { class: 'lc-ar-mini-badge' }, '业务组件'),
            h('span', { class: 'lc-ar-mini-badge is-muted' }, '禁用态预览'),
          ]),
          h(
            'div',
            { class: 'lc-ar-mini-steps', 'aria-label': '审批记录迷你步骤条' },
            APPROVAL_RECORD_MINI_STEPS.map((step) =>
              h('div', { class: 'lc-ar-mini-step', 'data-testid': 'designer-approval-record-step' }, [
                h('span', { class: `lc-ar-mini-dot is-${step.state}` }),
                h('b', null, step.name),
                h('span', { class: 'lc-ar-mini-tag' }, step.tag),
              ]),
            ),
          ),
          h('div', { class: 'lc-ar-mini-foot' }, [
            h('span', null, '静态占位 · 不请求接口'),
            h('span', null, '运行时绑定最新流程实例'),
          ]),
        ],
      );
  },
});

/** 审批记录画布/预览包装（#90 miniature 步骤条保持不变，#96 仅改为真实预览注册入口） */
const ApprovalRecordCanvasPreview = defineComponent({
  name: 'LcDesignerApprovalRecordCanvasPreview',
  inheritAttrs: false,
  props: {
    formCreateInject: { type: Object, default: null },
  },
  setup(_props, { attrs }) {
    return () => {
      const data = attrs as Record<string, unknown>;
      const title =
        (typeof data.title === 'string' && data.title.trim()) ||
        (typeof data.label === 'string' && data.label.trim()) ||
        '审批记录';
      return h(ApprovalRecordMiniPreview, { title });
    };
  },
});

const CUSTOM_FIELD_LABELS: Record<string, string> = {
  lcUserPicker: '用户选择器',
  lcDeptPicker: '部门选择器',
  lcRolePicker: '角色选择器',
  lcRelation: '关联表单',
  lcSerial: '流水号',
  lcHidden: '隐藏域',
  lcMention: '提及输入',
  lcSegmented: '分段选择',
  lcCity: '省市区选择',
  lcTdtMap: '天地图选点',
  lcId: '编号生成',
  lcDataTable: '数据表格',
  lcVxeDataTable: 'VXE 数据表格',
  lcDataSelect: '弹窗选择',
  lcNestedTableForm: '嵌套表格表单',
  lcNestedSubTableForm: '嵌套子表表单',
  lcInfiniteTableForm: '无限行表格表单',
};

const CUSTOM_CONTAINER_LABELS: Record<string, string> = {
  lcFlex: '弹性布局',
  lcFlex2: '等分弹性布局',
  lcCell: '布局单元',
  lcInlineForm: '行内表单',
  lcDialog: '弹窗',
  lcDrawer: '抽屉',
  lcStepForm: '分步表单',
  lcStep: '步骤',
};

const CUSTOM_NODE_LABELS: Record<string, string> = {
  lcButton: '按钮',
  lcValue: '展示值',
  lcApprovalRecord: '审批记录',
  ...Object.fromEntries(
    CHART_TYPES.map((chartType) => [CHART_COMPONENT_NAMES[chartType], CHART_TYPE_LABELS[chartType]]),
  ),
  ...Object.fromEntries(
    MERMAID_DIAGRAM_TYPES.map((diagramType) => [
      MERMAID_COMPONENT_NAMES[diagramType],
      MERMAID_DIAGRAM_LABELS[diagramType],
    ]),
  ),
  ...Object.fromEntries(
    (Object.keys(DISPLAY_NODE_NAMES) as DisplayNodeKind[]).map((kind) => [
      DISPLAY_NODE_NAMES[kind],
      DISPLAY_NODE_LABELS[kind],
    ]),
  ),
};

for (const [type, label] of Object.entries(CUSTOM_FIELD_LABELS)) {
  FcDesigner.component(type, makeCanvasPreview(type, label, false, true));
}
for (const [type, label] of Object.entries(CUSTOM_CONTAINER_LABELS)) {
  FcDesigner.component(type, makeCanvasPreview(type, label, true, false));
}
for (const [type, label] of Object.entries(CUSTOM_NODE_LABELS)) {
  if (type === 'lcApprovalRecord') {
    FcDesigner.component(type, ApprovalRecordCanvasPreview);
  } else {
    FcDesigner.component(type, makeCanvasPreview(type, label, false, false));
  }
}
// ---------------- 左侧菜单（官方 40 + LingCraft 64） ----------------

export interface DesignerMenuItem {
  name: string;
  label: string;
  icon: string;
}

export interface DesignerMenuGroup {
  name: string;
  title: string;
  list: DesignerMenuItem[];
}

export const DESIGNER_MENU: DesignerMenuGroup[] = [
  {
    name: 'main',
    title: '基础组件',
    list: [
      { name: 'input', label: '单行文本', icon: 'icon-input' },
      { name: 'textarea', label: '多行文本', icon: 'icon-textarea' },
      { name: 'password', label: '密码框', icon: 'icon-password' },
      { name: 'inputNumber', label: '数字', icon: 'icon-number' },
      { name: 'radio', label: '单选', icon: 'icon-radio' },
      { name: 'checkbox', label: '多选', icon: 'icon-checkbox' },
      { name: 'select', label: '下拉单选', icon: 'icon-select' },
      { name: 'switch', label: '开关', icon: 'icon-switch' },
      { name: 'rate', label: '评分', icon: 'icon-rate' },
      { name: 'timePicker', label: '时间', icon: 'icon-time' },
      { name: 'timeRange', label: '时间区间', icon: 'icon-time-range' },
      { name: 'slider', label: '滑块', icon: 'icon-slider' },
      { name: 'datePicker', label: '日期', icon: 'icon-date' },
      { name: 'dateRange', label: '日期区间', icon: 'icon-date-range' },
      { name: 'colorPicker', label: '颜色选择', icon: 'icon-color' },
      { name: 'cascader', label: '级联选择', icon: 'icon-cascader' },
      { name: 'upload', label: '上传', icon: 'icon-upload' },
      { name: 'elTransfer', label: '穿梭框', icon: 'icon-transfer' },
      { name: 'tree', label: '树形控件', icon: 'icon-tree' },
      { name: 'elTreeSelect', label: '树选择', icon: 'icon-tree' },
      { name: 'fcEditor', label: '富文本', icon: 'icon-editor' },
      { name: 'signaturePad', label: '手写签名', icon: 'icon-sign' },
    ],
  },
  {
    name: 'subform',
    title: '子表单组件',
    list: [
      { name: 'group', label: '子表单', icon: 'icon-subform' },
      { name: 'subForm', label: '分组', icon: 'icon-row' },
      { name: 'tableForm', label: '表格表单', icon: 'icon-table-form' },
    ],
  },
  {
    name: 'aide',
    title: '辅助组件',
    list: [
      { name: 'elAlert', label: '提示', icon: 'icon-alert' },
      { name: 'elButton', label: '普通按钮', icon: 'icon-btn' },
      { name: 'elButtonGroup', label: '按钮组', icon: 'icon-btn-group' },
      { name: 'text', label: '文字', icon: 'icon-write' },
      { name: 'fcTitle', label: '标题', icon: 'icon-title' },
      { name: 'html', label: 'HTML', icon: 'icon-html' },
      { name: 'elDivider', label: '分割线', icon: 'icon-divider' },
      { name: 'elTag', label: '标签', icon: 'icon-tag' },
      { name: 'elImage', label: '图片', icon: 'icon-image' },
    ],
  },
  {
    name: 'layout',
    title: '布局组件',
    list: [
      { name: 'fcRow', label: '分栏', icon: 'icon-row' },
      { name: 'fcTable', label: '表格布局', icon: 'icon-table' },
      { name: 'elTabs', label: '标签页', icon: 'icon-tab' },
      { name: 'space', label: '间距', icon: 'icon-space' },
      { name: 'elCard', label: '卡片', icon: 'icon-card' },
      { name: 'elCollapse', label: '折叠面板', icon: 'icon-collapse' },
    ],
  },
  {
    name: 'business',
    title: '业务组件',
    list: [
      { name: 'lcUserPicker', label: '用户选择器', icon: 'icon-select' },
      { name: 'lcDeptPicker', label: '部门选择器', icon: 'icon-select' },
      { name: 'lcRolePicker', label: '角色选择器', icon: 'icon-select' },
      { name: 'lcRelation', label: '关联表单', icon: 'icon-select' },
      { name: 'lcSerial', label: '流水号', icon: 'icon-input' },
      { name: 'lcHidden', label: '隐藏域', icon: 'icon-input' },
      { name: 'lcApprovalRecord', label: '审批记录', icon: 'icon-card' },
      { name: 'lcButton', label: '按钮', icon: 'icon-btn' },
    ],
  },
  {
    name: 'advanced',
    title: '高级表单',
    list: [
      { name: 'lcMention', label: '提及输入', icon: 'icon-input' },
      { name: 'lcSegmented', label: '分段选择', icon: 'icon-radio' },
      { name: 'lcCity', label: '省市区选择', icon: 'icon-cascader' },
      { name: 'lcTdtMap', label: '天地图选点', icon: 'icon-cascader' },
      { name: 'lcId', label: '编号生成', icon: 'icon-input' },
      { name: 'lcValue', label: '展示值', icon: 'icon-value' },
      { name: 'lcStepForm', label: '分步表单', icon: 'icon-tab' },
      { name: 'lcNestedTableForm', label: '嵌套表格表单', icon: 'icon-table' },
      { name: 'lcNestedSubTableForm', label: '嵌套子表表单', icon: 'icon-table' },
      { name: 'lcInfiniteTableForm', label: '无限行表格表单', icon: 'icon-table' },
    ],
  },
  {
    name: 'data',
    title: '数据/表格',
    list: [
      { name: 'lcDataTable', label: '数据表格', icon: 'icon-table' },
      { name: 'lcVxeDataTable', label: 'VXE 数据表格', icon: 'icon-table' },
      { name: 'lcDataSelect', label: '弹窗选择', icon: 'icon-select' },
    ],
  },
  {
    name: 'lcLayout',
    title: '布局扩展',
    list: [
      { name: 'lcFlex', label: '弹性布局', icon: 'icon-row' },
      { name: 'lcFlex2', label: '等分弹性布局', icon: 'icon-row' },
      { name: 'lcCell', label: '布局单元', icon: 'icon-card' },
      { name: 'lcInlineForm', label: '行内表单', icon: 'icon-input' },
    ],
  },
  {
    name: 'chart',
    title: '图表',
    list: CHART_TYPES.map((chartType) => ({
      name: CHART_COMPONENT_NAMES[chartType],
      label: CHART_TYPE_LABELS[chartType],
      icon: 'icon-data',
    })),
  },
  {
    name: 'mermaid',
    title: 'Mermaid 图表',
    list: MERMAID_DIAGRAM_TYPES.map((diagramType) => ({
      name: MERMAID_COMPONENT_NAMES[diagramType],
      label: MERMAID_DIAGRAM_LABELS[diagramType],
      icon: 'icon-tab',
    })),
  },
  {
    name: 'popup',
    title: '弹层',
    list: [
      { name: 'lcDialog', label: '弹窗', icon: 'icon-card' },
      { name: 'lcDrawer', label: '抽屉', icon: 'icon-tab' },
    ],
  },
  {
    name: 'display',
    title: '展示组件',
    list: [
      { name: 'lcStatistic', label: '统计数值', icon: 'icon-number' },
      { name: 'lcLink', label: '链接', icon: 'icon-link' },
      { name: 'lcTooltip', label: '文字提示', icon: 'icon-alert' },
      { name: 'lcWatermark', label: '水印', icon: 'icon-tag' },
      { name: 'lcAvatar', label: '头像', icon: 'icon-image' },
      { name: 'lcDescriptions', label: '描述列表', icon: 'icon-card' },
      { name: 'lcParagraph', label: '段落', icon: 'icon-paragraph' },
      { name: 'lcMarkdown', label: 'Markdown', icon: 'icon-html' },
      { name: 'lcBarcode', label: '条形码', icon: 'icon-data' },
      { name: 'lcQrcode', label: '二维码', icon: 'icon-data' },
      { name: 'lcAudio', label: '音频', icon: 'icon-upload' },
      { name: 'lcVideo', label: '视频', icon: 'icon-image' },
      { name: 'lcIframe', label: '内嵌页面', icon: 'icon-tab' },
      { name: 'lcDropdown', label: '下拉菜单', icon: 'icon-select' },
    ],
  },
  {
    name: 'template',
    title: '模板',
    list: [
      { name: 'lcCol3', label: '三列布局', icon: 'icon-row' },
      { name: 'lcCol4', label: '四列布局', icon: 'icon-row' },
      { name: 'lcTable43', label: '4×3 表格布局', icon: 'icon-table' },
      { name: 'lcChineseAmount', label: '中文大写金额', icon: 'icon-bill' },
      { name: 'lcDuration', label: '时长', icon: 'icon-time' },
    ],
  },
];

// ---------------- 语言包覆盖（保持 GLOSSARY 组件命名） ----------------

const zhCn = ((zhCnLocaleModule as { default?: Record<string, unknown> }).default ?? zhCnLocaleModule) as Record<
  string,
  unknown
>;
const zhCnCom = (zhCn.com ?? {}) as Record<string, Record<string, unknown>>;
const zhCnMenu = (zhCn.menu ?? {}) as Record<string, unknown>;

export const DESIGNER_LOCALE: Record<string, unknown> = {
  ...zhCn,
  menu: {
    ...zhCnMenu,
    main: '基础组件',
    subform: '子表单组件',
    aide: '辅助组件',
    layout: '布局组件',
    business: '业务组件',
    advanced: '高级表单',
    data: '数据/表格',
    lcLayout: '布局扩展',
    chart: '图表',
    mermaid: 'Mermaid 图表',
    popup: '弹层',
    display: '展示组件',
    template: '模板',
  },
  com: {
    ...zhCnCom,
    input: { ...zhCnCom.input, name: '单行文本' },
    textarea: { ...zhCnCom.textarea, name: '多行文本' },
    inputNumber: { ...zhCnCom.inputNumber, name: '数字' },
    datePicker: { ...zhCnCom.datePicker, name: '日期' },
    radio: { ...zhCnCom.radio, name: '单选' },
    checkbox: { ...zhCnCom.checkbox, name: '多选' },
    select: { ...zhCnCom.select, name: '下拉单选' },
    switch: { ...zhCnCom.switch, name: '开关' },
    fcRow: { ...(zhCnCom.fcRow ?? {}), name: '分栏' },
    elTabs: { ...(zhCnCom.elTabs ?? {}), name: '标签页' },
    password: { ...zhCnCom.password, name: '密码框' },
    colorPicker: { ...zhCnCom.colorPicker, name: '颜色选择' },
    cascader: { ...zhCnCom.cascader, name: '级联选择' },
    elTreeSelect: { ...zhCnCom.elTreeSelect, name: '树选择' },
    fcEditor: { ...zhCnCom.fcEditor, name: '富文本' },
    elCard: { ...zhCnCom.elCard, name: '卡片' },
    elButton: { ...zhCnCom.elButton, name: '普通按钮' },
  },
};

// ---------------- 拖入默认值修正（合法列名 + 契约兼容默认 props） ----------------

function ensureProps(rule: DesignerRule): Record<string, unknown> {
  if (!rule.props || typeof rule.props !== 'object') {
    rule.props = {};
  }
  return rule.props as Record<string, unknown>;
}

/** 新拖入组件的默认列名与默认 props（按拖拽规则名） */
export const DESIGNER_UPDATE_DEFAULT_RULE: Record<string, (rule: DesignerRule) => void> = {
  input: (rule) => {
    rule.field = nextFieldName('text');
  },
  textarea: (rule) => {
    rule.field = nextFieldName('textarea');
  },
  password: (rule) => {
    rule.field = nextFieldName('password');
  },
  inputNumber: (rule) => {
    rule.field = nextFieldName('number');
  },
  datePicker: (rule) => {
    rule.field = nextFieldName('date');
    const props = ensureProps(rule);
    props.type = 'date';
    props.format = 'YYYY-MM-DD';
    props.valueFormat = 'YYYY-MM-DD';
  },
  dateRange: (rule) => {
    rule.field = nextFieldName('daterange');
    const props = ensureProps(rule);
    props.type = 'daterange';
    props.format = 'YYYY-MM-DD';
    props.valueFormat = 'YYYY-MM-DD';
  },
  fcTitle: (rule) => {
    const props = ensureProps(rule);
    if (typeof props.title !== 'string' || props.title.trim() === '') props.title = '标题';
    if (typeof props.size !== 'number' || !Number.isInteger(props.size) || props.size < 2 || props.size > 5) {
      props.size = 3;
    }
  },
  timePicker: (rule) => {
    rule.field = nextFieldName('time');
    const props = ensureProps(rule);
    props.format = 'HH:mm:ss';
    props.valueFormat = 'HH:mm:ss';
  },
  timeRange: (rule) => {
    rule.field = nextFieldName('timerange');
    const props = ensureProps(rule);
    props.isRange = true;
    props.format = 'HH:mm:ss';
    props.valueFormat = 'HH:mm:ss';
  },
  radio: (rule) => {
    rule.field = nextFieldName('radio');
    rule.options = cloneOptions();
  },
  checkbox: (rule) => {
    rule.field = nextFieldName('checkbox');
    rule.options = cloneOptions();
  },
  select: (rule) => {
    rule.field = nextFieldName('select');
    rule.options = cloneOptions();
  },
  switch: (rule) => {
    rule.field = nextFieldName('switch');
    const props = ensureProps(rule);
    props.activeValue = true;
    props.inactiveValue = false;
  },
  rate: (rule) => {
    rule.field = nextFieldName('rate');
  },
  slider: (rule) => {
    rule.field = nextFieldName('slider');
  },
  colorPicker: (rule) => {
    rule.field = nextFieldName('color');
  },
  cascader: (rule) => {
    rule.field = nextFieldName('cascader');
    // 官方默认生成 3 层树选项，超过服务端 props JSON 深度上限 6；压到 2 层（ADR-0030）
    const props = ensureProps(rule);
    props.options = [
      {
        label: '选项01',
        value: '1',
        children: [
          { label: '选项01-1', value: '1-1' },
          { label: '选项01-2', value: '1-2' },
        ],
      },
      {
        label: '选项02',
        value: '2',
        children: [
          { label: '选项02-1', value: '2-1' },
          { label: '选项02-2', value: '2-2' },
        ],
      },
    ];
  },
  upload: (rule) => {
    rule.field = nextFieldName('upload');
    const props = ensureProps(rule);
    props.action = '/api/files/upload';
    props.multiple = true;
    delete props.listType;
    delete props['list-type'];
    delete props.onSuccess;
    delete props.beforeUpload;
    delete props.beforeRemove;
  },
  elTransfer: (rule) => {
    rule.field = nextFieldName('transfer');
  },
  tree: (rule) => {
    rule.field = nextFieldName('tree');
    const props = ensureProps(rule);
    props.nodeKey = 'value';
    props.props = { label: 'label' };
    props.data = [
      { value: '1', label: '选项1' },
      { value: '2', label: '选项2' },
    ];
  },
  elTreeSelect: (rule) => {
    rule.field = nextFieldName('treeselect');
    const props = ensureProps(rule);
    props.nodeKey = 'value';
    props.props = { label: 'label' };
    props.data = [
      { value: '1', label: '选项1' },
      { value: '2', label: '选项2' },
    ];
  },
  lcRelation: (rule) => {
    rule.field = nextFieldName('relation');
    const props = ensureProps(rule);
    const target = props.targetFormId;
    if (!relationFormOptions.some((option) => option.value === target)) {
      props.targetFormId = defaultRelationTargetFormId();
    }
  },
  fcEditor: (rule) => {
    rule.field = nextFieldName('richtext');
  },
  signaturePad: (rule) => {
    rule.field = nextFieldName('signature');
  },
  // 官方子表单/表格表单：默认子项由拖拽规则 children/childrenLen 经 makeRule 生成（ADR-0030）
  group: (rule) => {
    rule.field = nextFieldName('subform');
  },
  tableForm: (rule) => {
    rule.field = nextFieldName('tableform');
  },
  subForm: (rule) => {
    rule.title = '分组';
  },
};

for (const [name, prefix] of Object.entries({
  lcUserPicker: 'users',
  lcDeptPicker: 'depts',
  lcRolePicker: 'roles',
  lcSerial: 'serial',
  lcHidden: 'hidden',
  lcMention: 'mention',
  lcSegmented: 'segmented',
  lcCity: 'city',
  lcTdtMap: 'location',
  lcId: 'autoid',
  lcDataTable: 'table',
  lcVxeDataTable: 'vxetable',
  lcDataSelect: 'dselect',
  lcNestedTableForm: 'nestedtable',
  lcNestedSubTableForm: 'nestedsubtable',
  lcInfiniteTableForm: 'infinitetable',
})) {
  DESIGNER_UPDATE_DEFAULT_RULE[name] = (rule) => {
    rule.field = nextFieldName(prefix);
  };
}

// ---------------- 右侧配置面板收敛/补强 ----------------

/** 隐藏与契约冲突或由契约固定的原生属性（字段名对应官方属性面板字段） */
export const DESIGNER_HIDDEN_ITEM_CONFIG: Record<string, string[]> = {
  input: ['type'],
  slider: ['range'],
  switch: ['activeValue', 'inactiveValue'],
  select: ['remote', 'allowCreate', 'remoteMethod'],
  elTreeSelect: ['multiple'],
  upload: ['action', 'onSuccess', 'beforeUpload', 'beforeRemove', 'listType'],
  tableForm: ['beforeRemove'],
  group: ['onBeforeRemove'],
  elButton: ['nativeType'],
};

/** 树/穿梭/树选择使用契约要求的 label/value（key）键，避免编辑器生成非法节点键 */
export const DESIGNER_COMPONENT_RULE: Record<
  string,
  (rule: DesignerRule, ctx: { t: (name: string) => string }) => DesignerRule[]
> = {
  datePicker: () => [
    { type: 'switch', field: 'readonly', title: '只读' },
    { type: 'switch', field: 'disabled', title: '禁用' },
    {
      type: 'select',
      field: 'type',
      title: '类型',
      options: [
        { label: '日 date', value: 'date' },
        { label: '日期时间 datetime', value: 'datetime' },
        { label: '日期区间 daterange', value: 'daterange' },
        { label: '日期时间区间 datetimerange', value: 'datetimerange' },
      ],
    },
    { type: 'switch', field: 'clearable', title: '可清空', value: true },
    { type: 'switch', field: 'editable', title: '可输入', value: true },
    { type: 'input', field: 'placeholder', title: '占位提示' },
    { type: 'input', field: 'startPlaceholder', title: '开始时间占位提示' },
    { type: 'input', field: 'endPlaceholder', title: '结束时间占位提示' },
    { type: 'input', field: 'format', title: '显示格式' },
    {
      type: 'select',
      field: 'align',
      title: '对齐方式',
      options: [
        { label: 'left', value: 'left' },
        { label: 'center', value: 'center' },
        { label: 'right', value: 'right' },
      ],
    },
    { type: 'input', field: 'rangeSeparator', title: '区间分隔符' },
    { type: 'switch', field: 'unlinkPanels', title: '解除面板联动' },
  ],
  dateRange: () => [
    { type: 'switch', field: 'readonly', title: '只读' },
    { type: 'switch', field: 'disabled', title: '禁用' },
    {
      type: 'select',
      field: 'type',
      title: '类型',
      options: [
        { label: '日期区间 daterange', value: 'daterange' },
        { label: '日期时间区间 datetimerange', value: 'datetimerange' },
      ],
    },
    { type: 'switch', field: 'clearable', title: '可清空', value: true },
    { type: 'switch', field: 'editable', title: '可输入', value: true },
    { type: 'input', field: 'startPlaceholder', title: '开始时间占位提示' },
    { type: 'input', field: 'endPlaceholder', title: '结束时间占位提示' },
    { type: 'input', field: 'format', title: '显示格式' },
    {
      type: 'select',
      field: 'align',
      title: '对齐方式',
      options: [
        { label: 'left', value: 'left' },
        { label: 'center', value: 'center' },
        { label: 'right', value: 'right' },
      ],
    },
    { type: 'input', field: 'rangeSeparator', title: '区间分隔符' },
    { type: 'switch', field: 'unlinkPanels', title: '解除面板联动' },
  ],
  fcTitle: () => [
    { type: 'input', field: 'title', title: '标题内容' },
    {
      type: 'select',
      field: 'size',
      title: '标题级别',
      value: 3,
      options: [
        { label: 'H2', value: 2 },
        { label: 'H3', value: 3 },
        { label: 'H4', value: 4 },
        { label: 'H5', value: 5 },
      ],
    },
    {
      type: 'select',
      field: 'align',
      title: '对齐方式',
      options: [
        { label: 'left', value: 'left' },
        { label: 'center', value: 'center' },
        { label: 'right', value: 'right' },
      ],
    },
  ],
  tree: (_rule, { t }) => [
    designerStatic.makeTreeOptionsRule(t, 'props.data', 'label', 'value'),
    ...placeholderProps(),
    { type: 'switch', field: 'disabled', title: '禁用' },
    { type: 'switch', field: 'checkStrictly', title: '父子不关联' },
  ],
  elTreeSelect: (_rule, { t }) => [
    designerStatic.makeTreeOptionsRule(t, 'props.data', 'label', 'value'),
    ...placeholderProps(),
    { type: 'switch', field: 'disabled', title: '禁用' },
    { type: 'switch', field: 'clearable', title: '可清空' },
  ],
  elTransfer: (_rule, { t }) => [
    designerStatic.makeTreeOptionsRule(t, 'props.data', 'label', 'key'),
    { type: 'switch', field: 'filterable', title: '可搜索' },
    { type: 'input', field: 'filterPlaceholder', title: '搜索占位提示' },
  ],
  default: () => [{ type: 'lcComponentExt' }],
};

/** 拖放容器白名单：按服务端结构契约限制可进入的组件 */
export const DESIGNER_ALLOW_DRAG: Record<string, string[]> = {
  group: ['input', 'textarea', 'inputNumber', 'datePicker', 'radio', 'checkbox', 'select', 'switch'],
  tableForm: ['tableFormColumn'],
  tableFormColumn: ['input', 'textarea', 'inputNumber', 'datePicker', 'radio', 'checkbox', 'select', 'switch'],
  fcRow: ['col'],
  elTabs: ['elTabPane'],
  elCollapse: ['elCollapseItem'],
  elButtonGroup: ['elButton'],
  lcStepForm: ['lcStep'],
};

/** 设计器右侧「基础配置」追加的默认值输入（formCreateValue 映射到 rule.value） */
export const DESIGNER_BASE_RULE = {
  append: true,
  rule: () => [
    {
      type: 'input',
      field: 'formCreateValue',
      title: '默认值',
      props: { placeholder: '选填（多选用英文逗号分隔，开关填 true/false）' },
    },
  ],
};

export { FcDesigner };
