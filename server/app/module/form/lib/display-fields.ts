import type { FormField, FormFieldType } from './schema.ts';

/**
 * 业务表系统字段与业务组件派生显示字段（视图列/搜索项/筛选白名单共用）：
 * - 系统字段：业务表自动携带的系统列在记录响应中的驼峰键（id/createdAt/updatedAt/createdBy/updatedBy/flowStatus/flowInstanceId）；
 * - 派生显示字段：业务组件在记录响应中附加的显示键（`<列名>Name` / `<列名>Names` / `<列名>Title`）。
 */
export interface SystemFieldDef {
  /** 记录响应中的系统字段键（驼峰） */
  key: string;
  /** 业务表物理列名 */
  column: string;
  label: string;
  type: FormFieldType;
}

export const VIEW_SYSTEM_FIELDS: readonly SystemFieldDef[] = [
  { key: 'id', column: 'id', label: 'ID', type: 'number' },
  { key: 'createdAt', column: 'created_at', label: '创建时间', type: 'datetime' },
  { key: 'updatedAt', column: 'updated_at', label: '更新时间', type: 'datetime' },
  { key: 'createdBy', column: 'created_by', label: '创建人', type: 'number' },
  { key: 'updatedBy', column: 'updated_by', label: '更新人', type: 'number' },
  { key: 'flowStatus', column: 'flow_status', label: '流程状态', type: 'input' },
  { key: 'flowInstanceId', column: 'flow_instance_id', label: '流程实例', type: 'number' },
];

/** 系统字段的合成字段元数据（用于列/搜索项/筛选白名单与值规范化） */
export function systemFormFields(): FormField[] {
  return VIEW_SYSTEM_FIELDS.map((def) => ({
    name: def.key,
    label: def.label,
    type: def.type,
    required: false,
    defaultValue: null,
    placeholder: '',
    options: [],
    hidden: false,
  }));
}

/**
 * 业务组件显示名称在记录响应中的附加键：
 * - 用户/部门单值选择（userSelect/deptSelect）与单选弹窗选择器为 `<列名>Name`；
 * - 多选弹窗选择器（userPicker/deptPicker/rolePicker 多选）为 `<列名>Names`（名称数组，与 ID 顺序一致）；
 * - 关联表单为 `<列名>Title`。
 */
export function businessDisplayKey(field: FormField): string {
  if (field.type === 'relation') {
    return `${field.name}Title`;
  }
  if (field.type === 'userPicker' || field.type === 'deptPicker' || field.type === 'rolePicker') {
    // 角色默认多选（历史字段缺 multiple 时按多选）；用户/部门默认单选
    const multiple = field.type === 'rolePicker' ? field.multiple !== false : field.multiple === true;
    if (multiple) {
      return `${field.name}Names`;
    }
  }
  return `${field.name}Name`;
}

/** 业务组件派生显示字段：合成字段元数据 + 其来源业务字段 */
export interface DerivedFieldSpec {
  field: FormField;
  sourceField: FormField;
}

const DISPLAY_FIELD_TYPES: readonly FormFieldType[] = [
  'userSelect',
  'deptSelect',
  'userPicker',
  'deptPicker',
  'rolePicker',
  'relation',
];

/**
 * 可排序列（标量列）字段类型：文本/多行文本/数字/日期/时间/单选/多选/开关/流水号/编号等；
 * 派生展示列之外，子表/表格表单、上传、富文本、签名、复杂 JSON（区间/级联/穿梭/树/地图等）不可排序。
 */
const NON_SORTABLE_FIELD_TYPES: readonly FormFieldType[] = [
  'subform',
  'tableForm',
  'tableFormPro',
  'nestedTableForm',
  'nestedSubTableForm',
  'infiniteTableForm',
  'dataTable',
  'vxeTable',
  'upload',
  'richText',
  'signaturePad',
  'dateRange',
  'timeRange',
  'cascader',
  'transfer',
  'tree',
  'city',
  'tdtMap',
];

export function isSortableFormFieldType(type: FormFieldType): boolean {
  return !NON_SORTABLE_FIELD_TYPES.includes(type);
}

/** 表单字段的派生显示字段（未隐藏、非子表单的业务组件字段）；合成字段按文本处理以便列展示与文本筛选 */
export function derivedDisplayFieldSpecs(fields: FormField[]): DerivedFieldSpec[] {
  const result: DerivedFieldSpec[] = [];
  for (const field of fields) {
    if (field.hidden || field.type === 'subform' || !DISPLAY_FIELD_TYPES.includes(field.type)) {
      continue;
    }
    const key = businessDisplayKey(field);
    result.push({
      sourceField: field,
      field: {
        name: key,
        label: field.type === 'relation' ? `${field.label}标题` : `${field.label}名称`,
        type: 'input',
        required: false,
        defaultValue: null,
        placeholder: '',
        options: [],
        hidden: false,
      },
    });
  }
  return result;
}
