import FcDesigner from '@form-create/designer';
// 官方 zh-cn 语言包（UMD/CJS 入口，无类型声明），在其基础上覆盖组件菜单显示名称
// @ts-expect-error 语言包入口无类型声明
import zhCnLocaleModule from '@form-create/designer/locale/zh-cn.js';
import { FORM_BUTTON_POSITION_OPTIONS, FORM_BUTTON_STYLE_OPTIONS } from './form-buttons';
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

/**
 * @form-create/designer 定制配置：
 * - 左侧菜单仅暴露 Spec 约定的 9 类原子组件（含日期时间、下拉多选独立入口）、3 类组合组件（分组、分栏、标签页）
 *   与 4 类业务组件（用户选择、部门选择、关联表单、流水号）；
 * - 自定义拖拽规则：日期时间（datePicker + type=datetime）、下拉多选（select + multiple）、分组（elCard 纯布局容器）、
 *   业务组件（以 select/input 承载预览，props.lcBizType 标记业务类型，关联表单可配置目标表单、流水号可配置前缀）；
 * - 新拖入组件默认生成合法列名（小写字母开头，仅小写字母/数字/下划线）；
 * - 右侧基础配置追加「默认值」输入（映射到规则 value）。
 */

let fieldSeq = 0;

/** 生成合法的默认列名（符合 [a-z][a-z0-9_]*，且带前缀便于识别组件类型） */
export function nextFieldName(prefix: string): string {
  fieldSeq += 1;
  return `${prefix}_${Date.now().toString(36)}${fieldSeq.toString(36)}`;
}

interface DesignerStaticApi {
  addDragRule: (rule: unknown | unknown[]) => void;
  makeOptionsRule: (t: (name: string) => string, to?: string, label?: string, value?: string) => DesignerRule;
  makeTreeOptions: (pre: string, config: { label: string; value: string }, level?: number) => DesignerRule[];
}

const designerStatic = FcDesigner as unknown as DesignerStaticApi;

function defaultOptions(): DesignerRule[] {
  return designerStatic.makeTreeOptions('选项', { label: 'label', value: 'value' }, 1);
}

/** 自定义拖拽规则：日期时间（Element Plus datePicker，type=datetime） */
const dateTimeDragRule = {
  menu: 'atomic',
  icon: 'icon-date',
  label: '日期时间',
  name: 'lcDateTime',
  input: true,
  event: ['change'],
  rule() {
    return {
      type: 'datePicker',
      field: nextFieldName('datetime'),
      title: '日期时间',
      info: '',
      $required: false,
      props: { type: 'datetime', format: 'YYYY-MM-DD HH:mm:ss', valueFormat: 'YYYY-MM-DD HH:mm:ss' },
    };
  },
  props() {
    return [
      { type: 'input', field: 'placeholder', title: '占位提示' },
      { type: 'switch', field: 'clearable', title: '可清空', value: true },
    ];
  },
};

/** 自定义拖拽规则：下拉多选（Element Plus select，multiple=true） */
const multiSelectDragRule = {
  menu: 'atomic',
  icon: 'icon-select',
  label: '下拉多选',
  name: 'lcMultiSelect',
  input: true,
  event: ['change'],
  rule() {
    return {
      type: 'select',
      field: nextFieldName('multiselect'),
      title: '下拉多选',
      info: '',
      $required: false,
      props: { multiple: true },
      options: defaultOptions(),
    };
  },
  props(_rule: unknown, { t }: { t: (name: string) => string }) {
    return [designerStatic.makeOptionsRule(t, 'options'), { type: 'input', field: 'placeholder', title: '占位提示' }];
  },
};

/** 自定义拖拽规则：表格布局（容器，每个子组件占一个单元格，按右侧列数在运行时渲染为表格） */
const tableDragRule = {
  menu: 'layout',
  icon: 'icon-table',
  label: '表格布局',
  name: 'lcTable',
  drag: true,
  inside: false,
  mask: false,
  rule() {
    return {
      type: 'elCard',
      title: '表格布局',
      props: { lcLayout: 'table', header: '表格布局', shadow: 'never', cols: 2 },
      style: { width: '100%' },
      children: [],
    };
  },
  props() {
    return [
      {
        type: 'inputNumber',
        field: 'cols',
        title: '列数',
        props: { min: 1, max: 6, step: 1 },
      },
    ];
  },
};

/** 自定义拖拽规则：分组（elCard 纯布局容器，接受任意子组件） */
const groupDragRule = {
  menu: 'layout',
  icon: 'icon-card',
  label: '分组',
  name: 'lcGroup',
  drag: true,
  inside: false,
  mask: false,
  rule() {
    return {
      type: 'elCard',
      title: '分组',
      props: { header: '分组', shadow: 'never' },
      style: { width: '100%' },
      children: [],
    };
  },
  props() {
    return [{ type: 'input', field: 'header', title: '分组标题' }];
  },
};

/** 关联表单字段「目标表单」下拉候选项（由 FormDesigner 在挂载时加载当前未删除表单后注入） */
let relationFormOptions: Array<{ label: string; value: number }> = [];

export function setRelationFormOptions(forms: Array<{ id: number; name: string }>): void {
  relationFormOptions = forms.map((form) => ({ label: form.name, value: form.id }));
}

/** 按钮业务组件「选择按钮」下拉候选项（由 FormDesigner 在挂载时加载全局按钮目录后注入） */
let buttonCatalogOptions: Array<{ label: string; value: number }> = [];

export function setButtonCatalogOptions(buttons: Array<{ id: number; name: string; code: string }>): void {
  buttonCatalogOptions = buttons.map((button) => ({ label: `${button.name}（${button.code}）`, value: button.id }));
}

/** 自定义拖拽规则：业务组件-按钮（引用全局按钮目录，不建业务列；右侧可配置本地名称/图标/样式/位置与点击事件脚本） */
const buttonDragRule = {
  menu: 'business',
  icon: 'icon-btn',
  label: '按钮',
  name: 'lcButton',
  drag: true,
  rule() {
    return {
      type: 'elButton',
      title: '按钮',
      info: '',
      props: {
        lcBizType: 'button',
        buttonId: null,
        label: '',
        icon: '',
        buttonStyle: 'default',
        position: 'formInline',
        lcClickScript: '',
      },
    };
  },
  props() {
    return [
      { type: 'select', field: 'buttonId', title: '选择按钮', options: [...buttonCatalogOptions] },
      { type: 'input', field: 'label', title: '按钮名称', props: { placeholder: '留空使用按钮目录中的名称' } },
      { type: 'input', field: 'icon', title: '按钮图标', props: { placeholder: 'Element 图标名，留空使用按钮图标' } },
      {
        type: 'select',
        field: 'buttonStyle',
        title: '按钮样式',
        options: FORM_BUTTON_STYLE_OPTIONS.map((option) => ({ label: option.label, value: option.value })),
      },
      {
        type: 'select',
        field: 'position',
        title: '按钮位置',
        options: FORM_BUTTON_POSITION_OPTIONS.map((option) => ({ label: option.label, value: option.value })),
      },
      {
        type: 'input',
        field: 'lcClickScript',
        title: '点击事件脚本',
        props: { type: 'textarea', rows: 2, placeholder: '点击时执行的脚本（可使用 api 与 ctx）' },
      },
    ];
  },
};

/** 自定义拖拽规则：业务组件-用户选择（选择启用用户，存用户 ID） */
const userSelectDragRule = {
  menu: 'business',
  icon: 'icon-select',
  label: '用户选择',
  name: 'lcUserSelect',
  input: true,
  rule() {
    return {
      type: 'select',
      field: nextFieldName('user'),
      title: '用户选择',
      info: '',
      $required: false,
      props: { lcBizType: 'userSelect' },
      options: [],
    };
  },
  props() {
    return [];
  },
};

/** 自定义拖拽规则：业务组件-部门选择（部门树选择，存部门 ID） */
const deptSelectDragRule = {
  menu: 'business',
  icon: 'icon-select',
  label: '部门选择',
  name: 'lcDeptSelect',
  input: true,
  rule() {
    return {
      type: 'select',
      field: nextFieldName('dept'),
      title: '部门选择',
      info: '',
      $required: false,
      props: { lcBizType: 'deptSelect' },
      options: [],
    };
  },
  props() {
    return [];
  },
};

/** 自定义拖拽规则：业务组件-用户弹窗选择器（弹窗用户列表，可配单选/多选；存用户 ID 或 ID 数组） */
const userPickerDragRule = {
  menu: 'business',
  icon: 'icon-select',
  label: '用户选择器',
  name: 'lcUserPicker',
  input: true,
  rule() {
    return {
      type: 'select',
      field: nextFieldName('users'),
      title: '用户选择器',
      info: '',
      $required: false,
      props: { lcBizType: 'userPicker', multiple: false },
      options: [],
    };
  },
  props() {
    return [{ type: 'switch', field: 'multiple', title: '多选', value: false }];
  },
};

/** 自定义拖拽规则：业务组件-部门弹窗选择器（弹窗部门树，可配单选/多选；存部门 ID 或 ID 数组） */
const deptPickerDragRule = {
  menu: 'business',
  icon: 'icon-select',
  label: '部门选择器',
  name: 'lcDeptPicker',
  input: true,
  rule() {
    return {
      type: 'select',
      field: nextFieldName('depts'),
      title: '部门选择器',
      info: '',
      $required: false,
      props: { lcBizType: 'deptPicker', multiple: false },
      options: [],
    };
  },
  props() {
    return [{ type: 'switch', field: 'multiple', title: '多选', value: false }];
  },
};

/** 自定义拖拽规则：业务组件-角色弹窗选择器（弹窗角色列表，固定多选；存角色 ID 数组） */
const rolePickerDragRule = {
  menu: 'business',
  icon: 'icon-select',
  label: '角色选择器',
  name: 'lcRolePicker',
  input: true,
  rule() {
    return {
      type: 'select',
      field: nextFieldName('roles'),
      title: '角色选择器',
      info: '',
      $required: false,
      props: { lcBizType: 'rolePicker', multiple: true },
      options: [],
    };
  },
  props() {
    return [];
  },
};

/** 自定义拖拽规则：业务组件-关联表单（选择目标表单的一条记录，存记录 ID；右侧可配置目标表单） */
const relationDragRule = {
  menu: 'business',
  icon: 'icon-select',
  label: '关联表单',
  name: 'lcRelation',
  input: true,
  rule() {
    return {
      type: 'select',
      field: nextFieldName('relation'),
      title: '关联表单',
      info: '',
      $required: false,
      props: { lcBizType: 'relation', targetFormId: null },
      options: [],
    };
  },
  props() {
    // 每次渲染时读取最新的表单候选项（设计器挂载后异步加载）
    return [{ type: 'select', field: 'targetFormId', title: '目标表单', options: [...relationFormOptions] }];
  },
};

/** 自定义拖拽规则：业务组件-隐藏域（不渲染，可设默认值，参与保存/回显；常作为带出字段目标） */
const hiddenDragRule = {
  menu: 'business',
  icon: 'icon-input',
  label: '隐藏域',
  name: 'lcHidden',
  input: true,
  rule() {
    return {
      type: 'input',
      field: nextFieldName('hidden'),
      title: '隐藏域',
      info: '',
      $required: false,
      props: { lcBizType: 'hidden' },
    };
  },
  props() {
    return [{ type: 'input', field: 'placeholder', title: '占位提示' }];
  },
};

/** 自定义拖拽规则：业务组件-子表单（ADR-0008 单列 JSON 数组；子字段在右侧「子表单配置」面板配置） */
const subformDragRule = {
  menu: 'business',
  icon: 'icon-row',
  label: '子表单',
  name: 'lcSubform',
  input: true,
  rule() {
    return {
      type: 'input',
      field: nextFieldName('subform'),
      title: '子表单',
      info: '',
      $required: false,
      props: { lcBizType: 'subform', disabled: true, placeholder: '子表单（右侧配置子字段）' },
    };
  },
  props() {
    return [];
  },
};

/** 自定义拖拽规则：业务组件-审批记录（只读，按当前记录展示流程进度与审批历史；右侧可配置标题） */
const approvalRecordDragRule = {
  menu: 'business',
  icon: 'icon-card',
  label: '审批记录',
  name: 'lcApprovalRecord',
  drag: true,
  rule() {
    return {
      type: 'elCard',
      title: '审批记录',
      info: '',
      props: { lcBizType: 'approvalRecord', title: '审批记录', header: '审批记录', shadow: 'never' },
      style: { width: '100%' },
    };
  },
  props() {
    return [{ type: 'input', field: 'title', title: '标题', props: { placeholder: '默认：审批记录' } }];
  },
};

/** 自定义拖拽规则：业务组件-流水号（后端新增记录时生成，右侧可配置前缀） */
const serialDragRule = {
  menu: 'business',
  icon: 'icon-input',
  label: '流水号',
  name: 'lcSerial',
  input: true,
  rule() {
    return {
      type: 'input',
      field: nextFieldName('serial'),
      title: '流水号',
      info: '',
      $required: false,
      props: { lcBizType: 'serial', serialPrefix: '', disabled: true, placeholder: '保存后自动生成' },
    };
  },
  props() {
    return [{ type: 'input', field: 'serialPrefix', title: '流水号前缀', props: { placeholder: '选填，如 SQ' } }];
  },
};

/** 自定义拖拽规则：Pro 复刻-提及输入（elMention，@ 触发候选项，存文本） */
const mentionDragRule = {
  menu: 'advanced',
  icon: 'icon-input',
  label: '提及输入',
  name: 'lcMention',
  input: true,
  event: ['change'],
  rule() {
    return {
      type: 'input',
      field: nextFieldName('mention'),
      title: '提及输入',
      info: '',
      $required: false,
      props: { lcBizType: 'mention', prefix: '@' },
      options: [],
    };
  },
  props(_rule: unknown, { t }: { t: (name: string) => string }) {
    return [
      designerStatic.makeOptionsRule(t, 'options'),
      { type: 'input', field: 'placeholder', title: '占位提示' },
      { type: 'input', field: 'prefix', title: '触发字符', value: '@' },
    ];
  },
};

/** 自定义拖拽规则：Pro 复刻-分段选择（elSegmented，选项类单选，存选项值） */
const segmentedDragRule = {
  menu: 'advanced',
  icon: 'icon-radio',
  label: '分段选择',
  name: 'lcSegmented',
  input: true,
  event: ['change'],
  rule() {
    return {
      type: 'select',
      field: nextFieldName('segmented'),
      title: '分段选择',
      info: '',
      $required: false,
      props: { lcBizType: 'segmented' },
      options: defaultOptions(),
    };
  },
  props(_rule: unknown, { t }: { t: (name: string) => string }) {
    return [designerStatic.makeOptionsRule(t, 'options'), { type: 'input', field: 'placeholder', title: '占位提示' }];
  },
};

/** 自定义拖拽规则：Pro 复刻-省市区选择（fcCity，内置省市区静态数据包，值为行政区划代码数组） */
const cityDragRule = {
  menu: 'advanced',
  icon: 'icon-cascader',
  label: '省市区选择',
  name: 'lcCity',
  input: true,
  rule() {
    return {
      type: 'input',
      field: nextFieldName('city'),
      title: '省市区选择',
      info: '',
      $required: false,
      props: { lcBizType: 'city', disabled: true, placeholder: '请选择省 / 市 / 区' },
    };
  },
  props() {
    return [{ type: 'input', field: 'placeholder', title: '占位提示' }];
  },
};

/** 自定义拖拽规则：Pro 复刻-天地图选点（FcTdtMapPicker，需配置天地图 Key，值为 { lng, lat }） */
const tdtMapDragRule = {
  menu: 'advanced',
  icon: 'icon-cascader',
  label: '天地图选点',
  name: 'lcTdtMap',
  input: true,
  rule() {
    return {
      type: 'input',
      field: nextFieldName('location'),
      title: '天地图选点',
      info: '',
      $required: false,
      props: { lcBizType: 'tdtMap', disabled: true, placeholder: '点击地图选点' },
    };
  },
  props() {
    return [{ type: 'input', field: 'placeholder', title: '占位提示' }];
  },
};

/** 自定义拖拽规则：Pro 复刻-编号生成（fcId，新增记录时自动生成编号，只读展示） */
const idDragRule = {
  menu: 'advanced',
  icon: 'icon-input',
  label: '编号生成',
  name: 'lcId',
  input: true,
  rule() {
    return {
      type: 'input',
      field: nextFieldName('autoid'),
      title: '编号生成',
      info: '',
      $required: false,
      props: { lcBizType: 'autoId', prefix: '', disabled: true, placeholder: '新增时自动生成编号' },
    };
  },
  props() {
    return [{ type: 'input', field: 'prefix', title: '编号前缀', props: { placeholder: '选填，如 NO' } }];
  },
};

/** 自定义拖拽规则：Pro 复刻-展示值（fcValue，只读展示目标字段的值，不建业务列） */
const valueDragRule = {
  menu: 'advanced',
  icon: 'icon-text',
  label: '展示值',
  name: 'lcValue',
  rule() {
    return {
      type: 'elTag',
      title: '',
      native: true,
      props: { lcBizType: 'value', label: '展示值', target: '' },
      children: ['展示值'],
    };
  },
  props() {
    return [
      { type: 'input', field: 'label', title: '标题' },
      { type: 'input', field: 'target', title: '目标字段', props: { placeholder: '目标字段列名（选填）' } },
    ];
  },
};

/** 自定义拖拽规则：Pro 复刻-步骤容器（仅放置在分步表单内，每个步骤可容纳任意字段） */
function stepRule(title: string) {
  return {
    type: 'elCard',
    _fc_drag_tag: 'lcStep',
    title,
    props: { lcLayout: 'step', title, header: title, shadow: 'never' },
    style: { width: '100%' },
    children: [],
  };
}

const stepDragRule = {
  menu: 'advanced',
  icon: 'icon-card',
  label: '步骤',
  name: 'lcStep',
  drag: true,
  inside: true,
  mask: false,
  rule() {
    return stepRule('步骤');
  },
  props() {
    return [{ type: 'input', field: 'title', title: '步骤标题' }];
  },
};

/** 自定义拖拽规则：Pro 复刻-分步表单（stepForm，自带 steps 步骤容器；运行时上一步/下一步/提交与分步校验） */
const stepFormDragRule = {
  menu: 'advanced',
  icon: 'icon-tab',
  label: '分步表单',
  name: 'lcStepForm',
  drag: true,
  inside: false,
  mask: false,
  rule() {
    return {
      type: 'elCard',
      title: '分步表单',
      props: { lcLayout: 'steps', header: '分步表单', shadow: 'never' },
      style: { width: '100%' },
      children: [stepRule('步骤1'), stepRule('步骤2')],
    };
  },
  props() {
    return [];
  },
};

/** 自定义拖拽规则：Pro 复刻-数据表格（dataTable，Element Plus 表格：列/数据/接口/分页/选择/排序） */
const dataTableDragRule = {
  menu: 'data',
  icon: 'icon-table',
  label: '数据表格',
  name: 'lcDataTable',
  input: true,
  rule() {
    return {
      type: 'input',
      field: nextFieldName('table'),
      title: '数据表格',
      info: '',
      $required: false,
      props: {
        lcBizType: 'dataTable',
        disabled: true,
        placeholder: '数据表格',
        tableColumns: '[{"field":"id","label":"编号"},{"field":"name","label":"名称"}]',
        tableRows: '[]',
        fetchUrl: '',
        pageSize: 10,
        selectable: 'multi',
        rowKey: 'id',
        tree: false,
      },
    };
  },
  props() {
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
  },
};

/** 自定义拖拽规则：Pro 复刻-弹窗选择（fcDataSelect，弹窗列表 + 搜索 + 多选，值为选项值/选项值数组） */
const dataSelectDragRule = {
  menu: 'data',
  icon: 'icon-select',
  label: '弹窗选择',
  name: 'lcDataSelect',
  input: true,
  event: ['change'],
  rule() {
    return {
      type: 'select',
      field: nextFieldName('dselect'),
      title: '弹窗选择',
      info: '',
      $required: false,
      props: { lcBizType: 'dataSelect', multiple: false },
      options: defaultOptions(),
    };
  },
  props(_rule: unknown, { t }: { t: (name: string) => string }) {
    return [
      designerStatic.makeOptionsRule(t, 'options'),
      { type: 'switch', field: 'multiple', title: '多选', value: false },
    ];
  },
};

function rowTableRule(type: string, label: string, prefix: string, options: { copyable?: boolean } = {}) {
  return {
    menu: 'advanced',
    icon: 'icon-table',
    label,
    name: `lc${type.charAt(0).toUpperCase()}${type.slice(1)}`,
    input: true,
    rule() {
      return {
        type: 'input',
        field: nextFieldName(prefix),
        title: label,
        info: '',
        $required: false,
        props: {
          lcBizType: type,
          disabled: true,
          placeholder: '表格表单（右侧配置列）',
          minRows: 0,
          maxRows: 0,
          showRowNumber: true,
          copyable: options.copyable === true,
        },
      };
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
      ];
      if (options.copyable === true) {
        list.push(
          {
            type: 'inputNumber',
            field: 'maxRows',
            title: '最大行数（0 不限）',
            value: 0,
            props: { min: 0, max: 200, step: 1 },
          },
          { type: 'switch', field: 'copyable', title: '允许复制行', value: false },
        );
      }
      list.push({ type: 'switch', field: 'showRowNumber', title: '显示行号', value: true });
      return list;
    },
  };
}

/** 自定义拖拽规则：Pro 复刻-表格表单（tableForm：可编辑表格行、增删行、最小行数、行号） */
const tableFormDragRule = rowTableRule('tableForm', '表格表单', 'tableform');

/** 自定义拖拽规则：Pro 复刻-高级表格表单（tableFormPro：额外支持最大行数与行复制） */
const tableFormProDragRule = rowTableRule('tableFormPro', '高级表格表单', 'tableformpro', { copyable: true });

/** 自定义拖拽规则：Pro 复刻-嵌套表格表单（nestedTableForm：主表行内嵌嵌套子表，展开行编辑） */
const nestedTableFormDragRule = rowTableRule('nestedTableForm', '嵌套表格表单', 'nestedtable');

/** 自定义拖拽规则：Pro 复刻-嵌套子表表单（nestedSubTableForm：主表行卡片内直接内嵌嵌套子表） */
const nestedSubTableFormDragRule = rowTableRule('nestedSubTableForm', '嵌套子表表单', 'nestedsubtable');

/** 自定义拖拽规则：Pro 复刻-无限行表格表单（infiniteTableForm：编辑最后一行自动追加新行） */
const infiniteTableFormDragRule = rowTableRule('infiniteTableForm', '无限行表格表单', 'infinitetable');

/** 自定义拖拽规则：Pro 复刻-弹窗容器（fcDialog，内含子表单字段，运行时按钮打开弹窗） */
const dialogDragRule = {
  menu: 'popup',
  icon: 'icon-card',
  label: '弹窗',
  name: 'lcDialog',
  drag: true,
  inside: false,
  mask: false,
  rule() {
    return {
      type: 'elCard',
      title: '弹窗',
      props: { lcLayout: 'dialog', title: '弹窗', header: '弹窗', shadow: 'never' },
      style: { width: '100%' },
      children: [],
    };
  },
  props() {
    return [{ type: 'input', field: 'title', title: '标题' }];
  },
};

/** 自定义拖拽规则：Pro 复刻-抽屉容器（fcDrawer，内含子表单字段，运行时按钮打开抽屉） */
const drawerDragRule = {
  menu: 'popup',
  icon: 'icon-tab',
  label: '抽屉',
  name: 'lcDrawer',
  drag: true,
  inside: false,
  mask: false,
  rule() {
    return {
      type: 'elCard',
      title: '抽屉',
      props: { lcLayout: 'drawer', title: '抽屉', header: '抽屉', shadow: 'never' },
      style: { width: '100%' },
      children: [],
    };
  },
  props() {
    return [{ type: 'input', field: 'title', title: '标题' }];
  },
};

/** 自定义拖拽规则：Pro 复刻-VXE 数据表格（fcVxeDataTable，vxe-table 实现：列/数据/接口/分页/选择/排序/树表） */
const vxeDataTableDragRule = {
  menu: 'data',
  icon: 'icon-table',
  label: 'VXE 数据表格',
  name: 'lcVxeDataTable',
  input: true,
  rule() {
    return {
      type: 'input',
      field: nextFieldName('vxetable'),
      title: 'VXE 数据表格',
      info: '',
      $required: false,
      props: {
        lcBizType: 'vxeTable',
        disabled: true,
        placeholder: 'VXE 数据表格',
        tableColumns: '[{"field":"id","label":"编号"},{"field":"name","label":"名称"}]',
        tableRows: '[]',
        fetchUrl: '',
        pageSize: 10,
        selectable: 'multi',
        rowKey: 'id',
        tree: false,
      },
    };
  },
  props() {
    return dataTableDragRule.props();
  },
};

/** 自定义拖拽规则：Pro 复刻-弹性布局容器（fcFlex：方向/水平对齐/垂直对齐/换行/间距，可容纳任意子节点） */
const flexDragRule = {
  menu: 'layout',
  icon: 'icon-row',
  label: '弹性布局',
  name: 'lcFlex',
  drag: true,
  inside: false,
  mask: false,
  rule() {
    return {
      type: 'elCard',
      title: '弹性布局',
      props: {
        lcLayout: 'flex',
        header: '弹性布局',
        shadow: 'never',
        direction: 'row',
        justify: 'start',
        align: 'stretch',
        wrap: true,
        gap: 12,
      },
      style: { width: '100%' },
      children: [],
    };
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

/** 自定义拖拽规则：Pro 复刻-等分弹性布局容器（fcFlex2：按列数等分自动换行） */
const flex2DragRule = {
  menu: 'layout',
  icon: 'icon-row',
  label: '等分弹性布局',
  name: 'lcFlex2',
  drag: true,
  inside: false,
  mask: false,
  rule() {
    return {
      type: 'elCard',
      title: '等分弹性布局',
      props: { lcLayout: 'flex2', header: '等分弹性布局', shadow: 'never', cols: 2, gap: 12 },
      style: { width: '100%' },
      children: [],
    };
  },
  props() {
    return [
      { type: 'inputNumber', field: 'cols', title: '列数', value: 2, props: { min: 1, max: 6, step: 1 } },
      { type: 'inputNumber', field: 'gap', title: '间距', value: 12, props: { min: 0, max: 64, step: 4 } },
    ];
  },
};

/** 自定义拖拽规则：Pro 复刻-布局单元容器（fcCell：按 24 栅格占比分配宽度） */
const cellDragRule = {
  menu: 'layout',
  icon: 'icon-card',
  label: '布局单元',
  name: 'lcCell',
  drag: true,
  inside: false,
  mask: false,
  rule() {
    return {
      type: 'elCard',
      title: '布局单元',
      props: { lcLayout: 'cell', header: '布局单元', shadow: 'never', span: 12 },
      style: { width: '100%' },
      children: [],
    };
  },
  props() {
    return [
      { type: 'inputNumber', field: 'span', title: '占比（1-24）', value: 12, props: { min: 1, max: 24, step: 1 } },
    ];
  },
};

/** 自定义拖拽规则：Pro 复刻-行内表单容器（fcInlineForm：子节点同行排列自动换行） */
const inlineFormDragRule = {
  menu: 'layout',
  icon: 'icon-input',
  label: '行内表单',
  name: 'lcInlineForm',
  drag: true,
  inside: false,
  mask: false,
  rule() {
    return {
      type: 'elCard',
      title: '行内表单',
      props: { lcLayout: 'inlineForm', header: '行内表单', shadow: 'never', gap: 12 },
      style: { width: '100%' },
      children: [],
    };
  },
  props() {
    return [{ type: 'inputNumber', field: 'gap', title: '间距', value: 12, props: { min: 0, max: 64, step: 4 } }];
  },
};

const layoutContainerDragRules = [flexDragRule, flex2DragRule, cellDragRule, inlineFormDragRule];

/** 自定义拖拽规则：Pro 复刻-ECharts 图表组件（10 种；设计器画布显示只读占位，运行时由共享适配器渲染） */
function chartDragRule(chartType: ChartType) {
  const label = CHART_TYPE_LABELS[chartType];
  const isLine = chartType === 'line' || chartType === 'area';
  return {
    menu: 'chart',
    icon: 'icon-data',
    label,
    name: CHART_COMPONENT_NAMES[chartType],
    input: true,
    rule() {
      return {
        type: 'input',
        field: nextFieldName(`chart${chartType}`),
        title: label,
        info: '',
        $required: false,
        props: {
          lcBizType: `${chartType}Chart`,
          disabled: true,
          placeholder: `${label}（运行时渲染）`,
          title: label,
          height: CHART_DEFAULT_HEIGHT,
          showLegend: true,
          showLabel: false,
          smooth: true,
          doughnut: false,
          chartData: DEFAULT_CHART_DATA[chartType],
        },
      };
    },
    props() {
      const list: DesignerRule[] = [
        { type: 'input', field: 'title', title: '图表标题', props: { placeholder: '选填，图表卡片标题' } },
        {
          type: 'input',
          field: 'chartData',
          title: '图表数据 JSON',
          props: { type: 'textarea', rows: 4, placeholder: '按图表类型配置静态数据 JSON（见 README 图表组件）' },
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

/** 自定义拖拽规则：Pro 复刻-Mermaid 图表组件（9 种；设计器画布显示只读占位，运行时由共享 MermaidChart 安全渲染） */
function mermaidDragRule(diagramType: MermaidDiagramType) {
  const label = MERMAID_DIAGRAM_LABELS[diagramType];
  return {
    menu: 'mermaid',
    icon: 'icon-tab',
    label,
    name: MERMAID_COMPONENT_NAMES[diagramType],
    input: true,
    rule() {
      return {
        type: 'input',
        field: nextFieldName(`mermaid${diagramType}`),
        title: label,
        info: '',
        $required: false,
        props: {
          lcBizType: diagramType,
          disabled: true,
          placeholder: `${label}（运行时渲染）`,
          title: label,
          content: DEFAULT_MERMAID_SOURCE[diagramType],
          mermaidConfig: '{}',
          theme: 'auto',
        },
      };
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

/** 展示/辅助类布局节点拖拽规则工厂：占位为只读输入（props.lcBizType 标记，规范化时不建业务列） */
function displayDragRule(
  kind: DisplayNodeKind,
  options: { icon: string; menu?: string; defaults: Record<string, unknown>; props: () => DesignerRule[] },
) {
  const label = DISPLAY_NODE_LABELS[kind];
  return {
    menu: options.menu ?? 'display',
    icon: options.icon,
    label,
    name: DISPLAY_NODE_NAMES[kind],
    input: true,
    rule() {
      return {
        type: 'input',
        field: nextFieldName(`display${kind}`),
        title: label,
        info: '',
        $required: false,
        props: {
          lcBizType: kind,
          disabled: true,
          placeholder: `${label}（运行时渲染）`,
          ...options.defaults,
        },
      };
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
  icon: 'icon-text',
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
      props: {
        type: 'textarea',
        rows: 3,
        placeholder: '[{"label":"姓名","value":"张三"}]',
      },
    },
  ],
});

const paragraphDragRule = displayDragRule('paragraph', {
  icon: 'icon-text',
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
  icon: 'icon-text',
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

/** 自定义拖拽规则：模板-三列/四列快捷布局（返回带空列的 fcRow，归一化为 grid 三/四栏） */
function columnTemplateDragRule(name: string, label: string, cols: number) {
  return {
    menu: 'template',
    icon: 'icon-row',
    label,
    name,
    drag: true,
    inside: false,
    mask: false,
    rule() {
      return {
        type: 'fcRow',
        _fc_drag_tag: 'fcRow',
        props: {},
        children: Array.from({ length: cols }, () => ({
          type: 'col',
          _fc_drag_tag: 'col',
          props: { span: Math.floor(24 / cols) },
          children: [],
        })),
      };
    },
    props() {
      return [];
    },
  };
}

const col3DragRule = columnTemplateDragRule('lcCol3', '三列布局', 3);
const col4DragRule = columnTemplateDragRule('lcCol4', '四列布局', 4);

/** 自定义拖拽规则：模板-4×3 表格布局（4 列 × 3 行共 12 个布局单元，可继续拖入字段） */
const table43DragRule = {
  menu: 'template',
  icon: 'icon-table',
  label: '4×3 表格布局',
  name: 'lcTable43',
  drag: true,
  inside: false,
  mask: false,
  rule() {
    return {
      type: 'elCard',
      _fc_drag_tag: 'lcTable43',
      title: '表格布局',
      props: { lcLayout: 'table', header: '4×3 表格布局', shadow: 'never', cols: 4 },
      style: { width: '100%' },
      children: Array.from({ length: 12 }, () => ({
        type: 'elCard',
        _fc_drag_tag: 'lcCell',
        title: '单元',
        props: { lcLayout: 'cell', header: '单元', shadow: 'never', span: 24 },
        style: { width: '100%' },
        children: [],
      })),
    };
  },
  props() {
    return [];
  },
};

const templateDragRules = [col3DragRule, col4DragRule, table43DragRule, chineseAmountDragRule, durationDragRule];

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

designerStatic.addDragRule([
  ...chartDragRules,
  ...mermaidDragRules,
  ...displayDragRules,
  ...layoutContainerDragRules,
  ...templateDragRules,
  dateTimeDragRule,
  multiSelectDragRule,
  groupDragRule,
  tableDragRule,
  userSelectDragRule,
  deptSelectDragRule,
  userPickerDragRule,
  deptPickerDragRule,
  rolePickerDragRule,
  relationDragRule,
  serialDragRule,
  hiddenDragRule,
  subformDragRule,
  approvalRecordDragRule,
  buttonDragRule,
  mentionDragRule,
  segmentedDragRule,
  cityDragRule,
  tdtMapDragRule,
  idDragRule,
  valueDragRule,
  stepFormDragRule,
  stepDragRule,
  dataTableDragRule,
  vxeDataTableDragRule,
  dataSelectDragRule,
  tableFormDragRule,
  tableFormProDragRule,
  nestedTableFormDragRule,
  nestedSubTableFormDragRule,
  infiniteTableFormDragRule,
  dialogDragRule,
  drawerDragRule,
]);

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

/** 设计器左侧菜单：原子组件、组合组件（布局容器）、业务组件与辅助组件 */
export const DESIGNER_MENU: DesignerMenuGroup[] = [
  {
    name: 'atomic',
    title: '原子组件',
    list: [
      { name: 'input', label: '单行文本', icon: 'icon-input' },
      { name: 'textarea', label: '多行文本', icon: 'icon-textarea' },
      { name: 'password', label: '密码框', icon: 'icon-password' },
      { name: 'inputNumber', label: '数字', icon: 'icon-number' },
      { name: 'rate', label: '评分', icon: 'icon-rate' },
      { name: 'slider', label: '滑块', icon: 'icon-slider' },
      { name: 'colorPicker', label: '颜色选择', icon: 'icon-color' },
      { name: 'datePicker', label: '日期', icon: 'icon-date' },
      { name: 'lcDateTime', label: '日期时间', icon: 'icon-date' },
      { name: 'timePicker', label: '时间', icon: 'icon-time' },
      { name: 'dateRange', label: '日期区间', icon: 'icon-date-range' },
      { name: 'timeRange', label: '时间区间', icon: 'icon-time-range' },
      { name: 'radio', label: '单选', icon: 'icon-radio' },
      { name: 'checkbox', label: '多选', icon: 'icon-checkbox' },
      { name: 'select', label: '下拉单选', icon: 'icon-select' },
      { name: 'lcMultiSelect', label: '下拉多选', icon: 'icon-select' },
      { name: 'cascader', label: '级联选择', icon: 'icon-cascader' },
      { name: 'upload', label: '上传', icon: 'icon-upload' },
      { name: 'elTransfer', label: '穿梭框', icon: 'icon-transfer' },
      { name: 'tree', label: '树形控件', icon: 'icon-tree' },
      { name: 'elTreeSelect', label: '树选择', icon: 'icon-tree' },
      { name: 'fcEditor', label: '富文本', icon: 'icon-editor' },
      { name: 'signaturePad', label: '手写签名', icon: 'icon-sign' },
      { name: 'switch', label: '开关', icon: 'icon-switch' },
    ],
  },
  {
    name: 'layout',
    title: '组合组件',
    list: [
      { name: 'lcGroup', label: '分组', icon: 'icon-card' },
      { name: 'fcRow', label: '分栏', icon: 'icon-row' },
      { name: 'elTabs', label: '标签页', icon: 'icon-tab' },
      { name: 'elCard', label: '卡片', icon: 'icon-card' },
      { name: 'elCollapse', label: '折叠面板', icon: 'icon-collapse' },
      { name: 'lcTable', label: '表格布局', icon: 'icon-table' },
      { name: 'space', label: '间距', icon: 'icon-space' },
      { name: 'lcFlex', label: '弹性布局', icon: 'icon-row' },
      { name: 'lcFlex2', label: '等分弹性布局', icon: 'icon-row' },
      { name: 'lcCell', label: '布局单元', icon: 'icon-card' },
      { name: 'lcInlineForm', label: '行内表单', icon: 'icon-input' },
    ],
  },
  {
    name: 'business',
    title: '业务组件',
    list: [
      { name: 'lcUserSelect', label: '用户选择', icon: 'icon-select' },
      { name: 'lcDeptSelect', label: '部门选择', icon: 'icon-select' },
      { name: 'lcUserPicker', label: '用户选择器', icon: 'icon-select' },
      { name: 'lcDeptPicker', label: '部门选择器', icon: 'icon-select' },
      { name: 'lcRolePicker', label: '角色选择器', icon: 'icon-select' },
      { name: 'lcRelation', label: '关联表单', icon: 'icon-select' },
      { name: 'lcSerial', label: '流水号', icon: 'icon-input' },
      { name: 'lcHidden', label: '隐藏域', icon: 'icon-input' },
      { name: 'lcSubform', label: '子表单', icon: 'icon-row' },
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
      { name: 'lcValue', label: '展示值', icon: 'icon-text' },
      { name: 'lcStepForm', label: '分步表单', icon: 'icon-tab' },
      { name: 'lcTableForm', label: '表格表单', icon: 'icon-table' },
      { name: 'lcTableFormPro', label: '高级表格表单', icon: 'icon-table' },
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
    name: 'aide',
    title: '辅助组件',
    list: [
      { name: 'elDivider', label: '分割线', icon: 'icon-divider' },
      { name: 'elAlert', label: '提示', icon: 'icon-alert' },
      { name: 'text', label: '文字', icon: 'icon-text' },
      { name: 'fcTitle', label: '标题', icon: 'icon-title' },
      { name: 'html', label: 'HTML', icon: 'icon-html' },
      { name: 'elTag', label: '标签', icon: 'icon-tag' },
      { name: 'elImage', label: '图片', icon: 'icon-image' },
      { name: 'elButton', label: '普通按钮', icon: 'icon-btn' },
      { name: 'elButtonGroup', label: '按钮组', icon: 'icon-btn-group' },
    ],
  },
  {
    name: 'display',
    title: '展示组件',
    list: [
      { name: 'lcStatistic', label: '统计数值', icon: 'icon-number' },
      { name: 'lcLink', label: '链接', icon: 'icon-text' },
      { name: 'lcTooltip', label: '文字提示', icon: 'icon-alert' },
      { name: 'lcWatermark', label: '水印', icon: 'icon-tag' },
      { name: 'lcAvatar', label: '头像', icon: 'icon-image' },
      { name: 'lcDescriptions', label: '描述列表', icon: 'icon-card' },
      { name: 'lcParagraph', label: '段落', icon: 'icon-text' },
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
      { name: 'lcChineseAmount', label: '中文大写金额', icon: 'icon-text' },
      { name: 'lcDuration', label: '时长', icon: 'icon-time' },
    ],
  },
];

const zhCn = ((zhCnLocaleModule as { default?: Record<string, unknown> }).default ?? zhCnLocaleModule) as Record<
  string,
  unknown
>;
const zhCnCom = (zhCn.com ?? {}) as Record<string, Record<string, unknown>>;
const zhCnMenu = (zhCn.menu ?? {}) as Record<string, unknown>;

/** 在官方 zh-cn 语言包基础上覆盖组件菜单名称，使调色板文案与 GLOSSARY 一致 */
export const DESIGNER_LOCALE: Record<string, unknown> = {
  ...zhCn,
  menu: {
    ...zhCnMenu,
    atomic: '原子组件',
    layout: '组合组件',
    business: '业务组件',
    advanced: '高级表单',
    data: '数据/表格',
    popup: '弹层',
    chart: '图表',
    mermaid: 'Mermaid 图表',
    aide: '辅助组件',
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
    password: { ...(zhCnCom.password ?? {}), name: '密码框' },
    colorPicker: { ...(zhCnCom.colorPicker ?? {}), name: '颜色选择' },
    cascader: { ...(zhCnCom.cascader ?? {}), name: '级联选择' },
    elTreeSelect: { ...(zhCnCom.elTreeSelect ?? {}), name: '树选择' },
    fcEditor: { ...(zhCnCom.fcEditor ?? {}), name: '富文本' },
    elCard: { ...(zhCnCom.elCard ?? {}), name: '卡片' },
    elButton: { ...(zhCnCom.elButton ?? {}), name: '普通按钮' },
  },
};

/** 新拖入组件的默认列名生成规则（按拖拽规则名） */
export const DESIGNER_UPDATE_DEFAULT_RULE: Record<string, (rule: DesignerRule) => void> = {
  input: (rule) => {
    rule.field = nextFieldName('text');
  },
  textarea: (rule) => {
    rule.field = nextFieldName('textarea');
  },
  inputNumber: (rule) => {
    rule.field = nextFieldName('number');
  },
  datePicker: (rule) => {
    rule.field = nextFieldName('date');
  },
  lcDateTime: (rule) => {
    rule.field = nextFieldName('datetime');
  },
  radio: (rule) => {
    rule.field = nextFieldName('radio');
  },
  checkbox: (rule) => {
    rule.field = nextFieldName('checkbox');
  },
  select: (rule) => {
    rule.field = nextFieldName('select');
  },
  lcMultiSelect: (rule) => {
    rule.field = nextFieldName('multiselect');
  },
  switch: (rule) => {
    rule.field = nextFieldName('switch');
  },
  lcUserSelect: (rule) => {
    rule.field = nextFieldName('user');
  },
  lcDeptSelect: (rule) => {
    rule.field = nextFieldName('dept');
  },
  lcUserPicker: (rule) => {
    rule.field = nextFieldName('users');
  },
  lcDeptPicker: (rule) => {
    rule.field = nextFieldName('depts');
  },
  lcRolePicker: (rule) => {
    rule.field = nextFieldName('roles');
  },
  lcRelation: (rule) => {
    rule.field = nextFieldName('relation');
  },
  lcSerial: (rule) => {
    rule.field = nextFieldName('serial');
  },
  lcHidden: (rule) => {
    rule.field = nextFieldName('hidden');
  },
  lcSubform: (rule) => {
    rule.field = nextFieldName('subform');
  },
  lcMention: (rule) => {
    rule.field = nextFieldName('mention');
  },
  lcSegmented: (rule) => {
    rule.field = nextFieldName('segmented');
  },
  lcCity: (rule) => {
    rule.field = nextFieldName('city');
  },
  lcTdtMap: (rule) => {
    rule.field = nextFieldName('location');
  },
  lcId: (rule) => {
    rule.field = nextFieldName('autoid');
  },
  lcDataTable: (rule) => {
    rule.field = nextFieldName('table');
  },
  lcVxeDataTable: (rule) => {
    rule.field = nextFieldName('vxetable');
  },
  lcDataSelect: (rule) => {
    rule.field = nextFieldName('dselect');
  },
  lcTableForm: (rule) => {
    rule.field = nextFieldName('tableform');
  },
  lcTableFormPro: (rule) => {
    rule.field = nextFieldName('tableformpro');
  },
  lcNestedTableForm: (rule) => {
    rule.field = nextFieldName('nestedtable');
  },
  lcNestedSubTableForm: (rule) => {
    rule.field = nextFieldName('nestedsubtable');
  },
  lcInfiniteTableForm: (rule) => {
    rule.field = nextFieldName('infinitetable');
  },
  // 开源补齐组件：内置拖拽规则默认列名是随机串，替换为合法的 [a-z][a-z0-9_]* 列名
  password: (rule) => {
    rule.field = nextFieldName('password');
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
  timePicker: (rule) => {
    rule.field = nextFieldName('time');
  },
  timeRange: (rule) => {
    rule.field = nextFieldName('timerange');
  },
  dateRange: (rule) => {
    rule.field = nextFieldName('daterange');
  },
  cascader: (rule) => {
    rule.field = nextFieldName('cascader');
  },
  upload: (rule) => {
    rule.field = nextFieldName('upload');
  },
  elTransfer: (rule) => {
    rule.field = nextFieldName('transfer');
  },
  tree: (rule) => {
    rule.field = nextFieldName('tree');
  },
  elTreeSelect: (rule) => {
    rule.field = nextFieldName('treeselect');
  },
  fcEditor: (rule) => {
    rule.field = nextFieldName('richtext');
  },
  signaturePad: (rule) => {
    rule.field = nextFieldName('signature');
  },
};

/** 图表/Mermaid 组件拖入时重置合法伪列名（仅设计器占位，规范化时不建业务列） */
for (const chartType of CHART_TYPES) {
  DESIGNER_UPDATE_DEFAULT_RULE[CHART_COMPONENT_NAMES[chartType]] = (rule) => {
    rule.field = nextFieldName(`chart${chartType}`);
  };
}
for (const diagramType of MERMAID_DIAGRAM_TYPES) {
  DESIGNER_UPDATE_DEFAULT_RULE[MERMAID_COMPONENT_NAMES[diagramType]] = (rule) => {
    rule.field = nextFieldName(`mermaid${diagramType}`);
  };
}
/** 展示组件拖入时重置合法伪列名（仅设计器占位，规范化时不建业务列） */
for (const kind of Object.keys(DISPLAY_NODE_NAMES) as DisplayNodeKind[]) {
  DESIGNER_UPDATE_DEFAULT_RULE[DISPLAY_NODE_NAMES[kind]] = (rule) => {
    rule.field = nextFieldName(`display${kind}`);
  };
}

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
