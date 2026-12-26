import { computed, defineComponent, h, type Component, type VNode } from 'vue';
import { ElButton, ElCascader, ElInput, ElMention, ElOption, ElSegmented, ElSelect } from 'element-plus';
import FcDesigner from '@form-create/designer';
import type { FieldOption, FormField, FormFieldType, FormTableColumn, FormTableRow, SubFormField } from '@/types/api';
import RuntimeDataTable from './RuntimeDataTable.vue';
import RuntimeRowField from './RuntimeRowField.vue';
import RuntimeTableForm from './RuntimeTableForm.vue';
import RuntimeVxeTable from './RuntimeVxeTable.vue';
import { cityOptions, formatCityValue } from './china-area';
import './designer-preview.css';

/**
 * 设计器画布真实预览（#96 F9）：
 * - 自定义组件与原生 FcRow/TableForm/TableFormColumn 在画布和预览弹窗共用真实外观；
 * - 无业务数据时使用样例数据（子表单/表格表单 2 行、选择器样例选中项等）；
 * - 画布内控件保持禁用，点击由外层 DragTool 选中，右侧属性面板仍可配置；
 * - 样例数据只存在于渲染层，不写入 rule/value。
 */

type AttrMap = Record<string, unknown>;

interface SamplePicker {
  single: string;
  multi: string[];
}

const PICKER_SAMPLES: Record<string, SamplePicker> = {
  lcUserPicker: { single: '张三', multi: ['张三', '李四'] },
  lcDeptPicker: { single: '研发部', multi: ['研发部', '市场部'] },
  lcRolePicker: { single: '管理员', multi: ['管理员', '审批人'] },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

function num(value: unknown, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function bool(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function parseJsonValue(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  const text = raw.trim();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function normalizeRuleOptions(raw: unknown): FieldOption[] {
  if (!Array.isArray(raw)) return [];
  const out: FieldOption[] = [];
  raw.forEach((item, index) => {
    if (isRecord(item)) {
      const label = str(item.label) || str(item.value) || `选项${String(index + 1).padStart(2, '0')}`;
      const value = item.value === undefined || item.value === null ? label : String(item.value);
      out.push({ label, value });
    } else if (typeof item === 'string' || typeof item === 'number') {
      out.push({ label: String(item), value: String(item) });
    }
  });
  return out;
}

function defaultFieldOptions(): FieldOption[] {
  return [
    { label: '选项01', value: '1' },
    { label: '选项02', value: '2' },
    { label: '选项03', value: '3' },
  ];
}

function unwrapCanvasRules(children: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(children)) return [];
  const out: Array<Record<string, unknown>> = [];
  for (const item of children) {
    if (!isRecord(item)) continue;
    const type = typeof item.type === 'string' ? item.type : '';
    if (type === 'DragBox' || type === 'DragTool') {
      out.push(...unwrapCanvasRules(item.children));
    } else {
      out.push(item);
    }
  }
  return out;
}

function ruleTitle(rule: Record<string, unknown>, fallback = ''): string {
  const props = asRecord(rule.props);
  return str(rule.title) || str(props.label) || fallback;
}

function mapRuleTypeToSubType(type: string): SubFormField['type'] {
  const map: Record<string, SubFormField['type']> = {
    input: 'input',
    inputNumber: 'number',
    number: 'number',
    textarea: 'textarea',
    date: 'date',
    datePicker: 'date',
    datetime: 'datetime',
    datetimePicker: 'datetime',
    radio: 'radio',
    checkbox: 'checkbox',
    select: 'select',
    multiSelect: 'multiSelect',
    switch: 'switch',
  };
  return map[type] ?? 'input';
}

function subFromRule(rule: Record<string, unknown>, index: number): SubFormField {
  const props = asRecord(rule.props);
  const rawType = typeof rule.type === 'string' ? rule.type : '';
  const dragTag = typeof rule._fc_drag_tag === 'string' ? rule._fc_drag_tag : '';
  const name = str(rule.field) || `field_${index + 1}`;
  return {
    name,
    label: ruleTitle(rule, `字段${index + 1}`),
    type: mapRuleTypeToSubType(rawType || dragTag),
    required: rule.$required === true || props.required === true,
    options: normalizeRuleOptions(rule.options ?? props.options),
  };
}

function normalizeSubFields(raw: unknown, fallbackLabel: string): SubFormField[] {
  const value = parseJsonValue(raw);
  const list = Array.isArray(value) ? value.filter(isRecord) : [];
  const mapped = list.map((item, index): SubFormField => {
    const name = str(item.name) || str(item.field) || `field_${index + 1}`;
    const type = mapRuleTypeToSubType(str(item.type) || str(item._fc_drag_tag));
    return {
      name,
      label: str(item.label) || str(item.title) || name,
      type,
      required: item.required === true || item.$required === true,
      options: normalizeRuleOptions(item.options ?? asRecord(item.props).options),
    };
  });
  if (mapped.length > 0) return mapped;
  return [{ name: 'name', label: fallbackLabel, type: 'input', required: false, options: [] }];
}

function sampleValueForSub(sub: SubFormField, rowIndex: number): unknown {
  const n = rowIndex + 1;
  switch (sub.type) {
    case 'input':
      return `示例文本 ${n}`;
    case 'textarea':
      return `多行示例 ${n}`;
    case 'number':
      return n;
    case 'date':
      return `2026-01-0${n}`;
    case 'datetime':
      return `2026-01-0${n} 09:30:00`;
    case 'radio':
    case 'select':
      return sub.options[0]?.value ?? '';
    case 'checkbox':
    case 'multiSelect':
      return sub.options.length > 0 ? [sub.options[0].value] : [];
    case 'switch':
      return n % 2 === 1;
    default:
      return `示例 ${n}`;
  }
}

function buildSampleRows(subs: SubFormField[], nestedSubs?: SubFormField[]): Array<Record<string, unknown>> {
  return [0, 1].map((rowIndex) => {
    const row: Record<string, unknown> = {};
    for (const sub of subs) {
      row[sub.name] = sampleValueForSub(sub, rowIndex);
    }
    if (nestedSubs && nestedSubs.length > 0) {
      row.nestedRows = [0, 1].map((nestedIndex) => {
        const nestedRow: Record<string, unknown> = {};
        for (const sub of nestedSubs) {
          nestedRow[sub.name] = sampleValueForSub(sub, nestedIndex);
        }
        return nestedRow;
      });
    }
    return row;
  });
}

function parseTableColumns(raw: unknown): FormTableColumn[] {
  const parsed = parseJsonValue(raw);
  const list = Array.isArray(parsed) ? parsed.filter(isRecord) : [];
  const columns: FormTableColumn[] = [];
  list.forEach((item, index) => {
    const field = str(item.field) || str(item.name) || `col_${index + 1}`;
    const label = str(item.label) || str(item.title) || field;
    columns.push({
      field,
      label,
      width: typeof item.width === 'number' && Number.isFinite(item.width) ? item.width : null,
      sortable: item.sortable === true,
    });
  });
  if (columns.length > 0) return columns;
  return [
    { field: 'id', label: '编号', width: null, sortable: false },
    { field: 'name', label: '名称', width: null, sortable: false },
  ];
}

function toScalar(value: unknown): FormTableRow[string] {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (value === null || value === undefined) return '';
  return String(value);
}

function parseTableRows(raw: unknown, columns: FormTableColumn[], rowKey: string): FormTableRow[] {
  const parsed = parseJsonValue(raw);
  const list = Array.isArray(parsed) ? parsed.filter(isRecord) : [];
  if (list.length > 0) {
    return list.slice(0, 3).map((item, rowIndex) => {
      const row: FormTableRow = {};
      for (const column of columns) {
        row[column.field] = toScalar(item[column.field]);
      }
      if (row[rowKey] === undefined || row[rowKey] === '') {
        row[rowKey] = rowIndex + 1;
      }
      return row;
    });
  }
  return [0, 1].map((rowIndex) => {
    const row: FormTableRow = {};
    for (const column of columns) {
      if (column.field === rowKey || column.field === 'id') {
        row[column.field] = rowIndex + 1;
      } else if (column.field === 'name') {
        row[column.field] = `示例名称 ${rowIndex + 1}`;
      } else {
        row[column.field] = `示例${rowIndex + 1}`;
      }
    }
    return row;
  });
}

function normalizeSelectable(raw: unknown): 'none' | 'single' | 'multi' {
  return raw === 'single' || raw === 'multi' || raw === 'none' ? raw : 'multi';
}

function baseFormField(type: FormFieldType, name: string, label: string): FormField {
  return {
    name,
    label,
    type,
    required: false,
    defaultValue: null,
    placeholder: '',
    options: [],
    hidden: false,
  };
}

function buildDataTableField(type: string, attrs: AttrMap): FormField {
  const rowKey = str(attrs.rowKey, 'id') || 'id';
  const columns = parseTableColumns(attrs.tableColumns);
  const rows = parseTableRows(attrs.tableRows, columns, rowKey);
  const field = baseFormField(type === 'lcVxeDataTable' ? 'vxeTable' : 'dataTable', `preview_${type}`, '数据表格');
  field.tableConfig = {
    columns,
    rows,
    fetchUrl: '',
    pageSize: num(attrs.pageSize, 10),
    selectable: normalizeSelectable(attrs.selectable),
    rowKey,
    tree: attrs.tree === true,
  };
  return field;
}

function buildNestedTableField(type: string, attrs: AttrMap): FormField {
  const fieldType: FormFieldType =
    type === 'lcNestedTableForm'
      ? 'nestedTableForm'
      : type === 'lcNestedSubTableForm'
        ? 'nestedSubTableForm'
        : 'infiniteTableForm';
  const field = baseFormField(fieldType, `preview_${type}`, '表格表单');
  field.subFields = normalizeSubFields(attrs.subFields, '名称');
  if (fieldType === 'nestedTableForm' || fieldType === 'nestedSubTableForm') {
    field.nestedSubFields = normalizeSubFields(attrs.nestedSubFields, '子项');
  }
  const maxRows = num(attrs.maxRows, 0);
  field.rowConfig = {
    minRows: 0,
    maxRows: maxRows > 0 ? maxRows : null,
    showRowNumber: bool(attrs.showRowNumber, true),
    copyable: bool(attrs.copyable, false),
  };
  return field;
}

function sampleNestedRows(field: FormField): Array<Record<string, unknown>> {
  const subs = field.subFields ?? [];
  const nestedSubs = field.nestedSubFields;
  return buildSampleRows(subs, nestedSubs);
}

function fieldRoot(type: string, extra: Record<string, unknown>, children: unknown, attrs?: AttrMap): VNode {
  const rootProps: Record<string, unknown> = {
    class: ['lc-dp', 'lc-dp-field', `lc-dp--${type}`],
    'data-lc-type': type,
    'data-testid': `designer-preview-${type}`,
    'aria-disabled': 'true',
    ...extra,
  };
  if (attrs && attrs.style !== undefined) rootProps.style = attrs.style;
  if (attrs && attrs.id !== undefined) rootProps.id = attrs.id;
  return h('div', rootProps, children as never);
}

function renderPickerPreview(type: string, attrs: AttrMap): VNode {
  const multiple = type === 'lcRolePicker' ? attrs.multiple !== false : attrs.multiple === true;
  const sample = PICKER_SAMPLES[type] ?? PICKER_SAMPLES.lcUserPicker;
  const triggerChildren: VNode[] = [];
  if (multiple) {
    triggerChildren.push(
      h(
        'span',
        { class: 'lc-dp-picker-tags' },
        sample.multi.map((name) =>
          h('span', { class: 'lc-dp-picker-tag', 'data-testid': 'designer-preview-picker-tag' }, name),
        ),
      ),
    );
  } else {
    triggerChildren.push(h('span', { class: 'lc-dp-picker-text' }, sample.single));
  }
  triggerChildren.push(h('span', { class: 'lc-dp-picker-arrow', 'aria-hidden': 'true' }));
  return fieldRoot(
    type,
    { 'data-multiple': multiple ? 'true' : 'false' },
    [
      h('div', { class: 'lc-dp-field-render' }, [
        h(
          'div',
          {
            class: ['runtime-picker-trigger', 'is-disabled', multiple ? 'is-multiple' : 'is-single'],
            'data-testid': 'designer-preview-picker-trigger',
          },
          triggerChildren,
        ),
      ]),
    ],
    attrs,
  );
}

function renderRelationPreview(type: string, attrs: AttrMap): VNode {
  return fieldRoot(
    type,
    {},
    [
      h('div', { class: 'lc-dp-field-render' }, [
        h(
          ElSelect,
          {
            modelValue: 'sample',
            disabled: true,
            class: 'lc-dp-control',
            'data-testid': 'designer-preview-relation-select',
          },
          { default: () => [h(ElOption, { key: 'sample', label: '示例记录', value: 'sample' })] },
        ),
      ]),
    ],
    attrs,
  );
}

function renderSerialPreview(type: string, attrs: AttrMap): VNode {
  const prefix = str(attrs.serialPrefix) || 'LC';
  const isId = type === 'lcId';
  const value = isId ? `${prefix}000001` : `${prefix}20260001`;
  return fieldRoot(
    type,
    {},
    [
      h('div', { class: 'lc-dp-field-render' }, [
        h(ElInput, {
          modelValue: value,
          disabled: true,
          readonly: true,
          class: 'lc-dp-control',
          'data-testid': `designer-preview-${type}-input`,
        }),
      ]),
    ],
    attrs,
  );
}

function renderHiddenPreview(type: string, attrs: AttrMap): VNode {
  return fieldRoot(type, {}, [h('span', { class: 'lc-dp-hidden-hint' }, '隐藏域（不直接展示）')], attrs);
}

function renderMentionPreview(type: string, attrs: AttrMap): VNode {
  const rawPrefix = str(attrs.prefix, '@');
  const prefix = rawPrefix.slice(0, 1) || '@';
  const options = normalizeRuleOptions(attrs.options);
  return fieldRoot(
    type,
    {},
    [
      h('div', { class: 'lc-dp-field-render' }, [
        h(ElMention, {
          modelValue: `${prefix}张三`,
          options: options.length > 0 ? options : defaultFieldOptions(),
          prefix,
          disabled: true,
          class: 'lc-dp-control',
          'data-testid': 'designer-preview-mention-input',
        }),
      ]),
    ],
    attrs,
  );
}

function renderSegmentedPreview(type: string, attrs: AttrMap): VNode {
  const options = normalizeRuleOptions(attrs.options);
  const resolved = options.length > 0 ? options : defaultFieldOptions();
  return fieldRoot(
    type,
    {},
    [
      h('div', { class: 'lc-dp-field-render' }, [
        h(ElSegmented, {
          modelValue: resolved[0]?.value ?? '',
          options: resolved,
          disabled: true,
          'data-testid': 'designer-preview-segmented',
        }),
      ]),
    ],
    attrs,
  );
}

function firstCityPath(): string[] {
  const province = cityOptions()[0];
  const city = province?.children?.[0];
  const area = city?.children?.[0];
  return [province?.value, city?.value, area?.value].filter((item): item is string => Boolean(item));
}

function renderCityPreview(type: string, attrs: AttrMap): VNode {
  const path = firstCityPath();
  return fieldRoot(
    type,
    {},
    [
      h('div', { class: 'lc-dp-field-render' }, [
        h(ElCascader, {
          modelValue: path,
          options: cityOptions() as never,
          disabled: true,
          class: 'lc-dp-control',
          'data-testid': 'designer-preview-city-cascader',
        }),
        h('span', { class: 'lc-dp-city-hint' }, formatCityValue(path)),
      ]),
    ],
    attrs,
  );
}

function renderTdtMapPreview(type: string, attrs: AttrMap): VNode {
  return fieldRoot(
    type,
    {},
    [
      h('div', { class: 'lc-dp-field-render' }, [
        h('div', { class: 'lc-dp-map' }, [
          h('span', { class: 'lc-dp-map-pin', 'aria-hidden': 'true' }),
          h('span', { class: 'lc-dp-map-address' }, '北京市东城区 · 39.9042, 116.4074'),
          h('span', { class: 'lc-dp-map-action' }, '点击地图选点'),
        ]),
      ]),
    ],
    attrs,
  );
}

function renderDataSelectPreview(type: string, attrs: AttrMap): VNode {
  const multiple = attrs.multiple === true;
  const options = normalizeRuleOptions(attrs.options);
  const resolved = options.length > 0 ? options : defaultFieldOptions();
  const text = multiple
    ? resolved
        .slice(0, 2)
        .map((item) => item.label)
        .join('、')
    : (resolved[0]?.label ?? '');
  return fieldRoot(
    type,
    { 'data-multiple': multiple ? 'true' : 'false' },
    [
      h('div', { class: 'lc-dp-field-render' }, [
        h(
          'div',
          {
            class: ['runtime-picker-trigger', 'is-disabled', multiple ? 'is-multiple' : 'is-single'],
            'data-testid': 'designer-preview-picker-trigger',
          },
          [
            h('span', { class: 'runtime-picker-text lc-dp-picker-text' }, text),
            h('span', { class: 'lc-dp-picker-arrow', 'aria-hidden': 'true' }),
          ],
        ),
      ]),
    ],
    attrs,
  );
}

function renderDataTablePreview(type: string, attrs: AttrMap): VNode {
  const field = computed(() => buildDataTableField(type, attrs));
  const tableComponent = type === 'lcVxeDataTable' ? RuntimeVxeTable : RuntimeDataTable;
  return fieldRoot(
    type,
    {},
    [
      h('div', { class: 'lc-dp-field-render' }, [
        h(tableComponent as Component, {
          field: field.value,
          modelValue: [],
          disabled: true,
          testid: `designer-preview-${type}-table`,
        }),
      ]),
    ],
    attrs,
  );
}

function renderNestedTablePreview(type: string, attrs: AttrMap): VNode {
  const field = computed(() => buildNestedTableField(type, attrs));
  const rows = computed(() => sampleNestedRows(field.value));
  return fieldRoot(
    type,
    {},
    [
      h('div', { class: 'lc-dp-field-render' }, [
        h(RuntimeTableForm, {
          field: field.value,
          rows: rows.value,
          disabled: true,
          testid: `designer-preview-${type}-table`,
        }),
      ]),
    ],
    attrs,
  );
}

function renderButtonPreview(type: string, attrs: AttrMap, slots: Record<string, (() => VNode[]) | undefined>): VNode {
  const label = str(attrs.label, '按钮');
  const style = str(attrs.buttonStyle, 'default');
  const buttonType =
    style === 'primary' ||
    style === 'success' ||
    style === 'warning' ||
    style === 'danger' ||
    style === 'info' ||
    style === 'text'
      ? style
      : 'default';
  const children = slots.default ? slots.default() : [label];
  return h(
    'div',
    {
      class: ['lc-dp', 'lc-dp-node', 'lc-dp--lcButton'],
      'data-lc-type': type,
      'data-testid': 'designer-preview-lcButton',
      'aria-disabled': 'true',
    },
    [
      h('div', { class: 'lc-dp-node-render' }, [
        h(
          ElButton,
          {
            type: buttonType,
            disabled: true,
            class: 'lc-dp-button',
            'data-testid': 'designer-preview-button',
          },
          () => children,
        ),
      ]),
    ],
  );
}

function renderValuePreview(type: string, attrs: AttrMap): VNode {
  const label = str(attrs.label, '展示值');
  return h(
    'div',
    {
      class: ['lc-dp', 'lc-dp-node', 'lc-dp--lcValue'],
      'data-lc-type': type,
      'data-testid': 'designer-preview-lcValue',
      'aria-disabled': 'true',
    },
    [
      h('div', { class: 'runtime-value-node lc-dp-value-node lc-dp-node-render' }, [
        h('span', { class: 'runtime-value-label lc-dp-value-label' }, label),
        h('span', { class: 'runtime-value-content lc-dp-value-content' }, '示例值'),
      ]),
    ],
  );
}

function renderGenericNodePreview(type: string, label: string, attrs: AttrMap): VNode {
  const titleText = str(attrs.title) || str(attrs.label) || label;
  return h(
    'div',
    {
      class: ['lc-dp', 'lc-dp-node', 'lc-dp-placeholder'],
      'data-lc-type': type,
      'data-testid': `designer-preview-${type}`,
      'aria-disabled': 'true',
    },
    [h('span', { class: 'lc-dp-badge' }, label), h('span', { class: 'lc-dp-placeholder-text' }, titleText)],
  );
}

function renderGenericContainerPreview(
  type: string,
  label: string,
  attrs: AttrMap,
  slots: Record<string, (() => VNode[]) | undefined>,
): VNode {
  const titleText = str(attrs.title) || str(attrs.label) || label;
  return h(
    'div',
    {
      class: ['lc-dp', 'lc-dp-container'],
      'data-lc-type': type,
      'data-testid': `designer-preview-${type}`,
      'aria-disabled': 'true',
    },
    [
      h('div', { class: 'lc-dp-container-head lc-dp-node-render' }, [
        h('span', { class: 'lc-dp-badge' }, label),
        h('span', { class: 'lc-dp-container-title' }, titleText),
      ]),
      h('div', { class: 'lc-dp-container-body' }, slots.default ? slots.default() : []),
    ],
  );
}

function renderCanvasPreview(
  type: string,
  label: string,
  container: boolean,
  isField: boolean,
  attrs: AttrMap,
  slots: Record<string, (() => VNode[]) | undefined>,
): VNode {
  if (container) {
    return renderGenericContainerPreview(type, label, attrs, slots);
  }
  if (isField) {
    switch (type) {
      case 'lcUserPicker':
      case 'lcDeptPicker':
      case 'lcRolePicker':
        return renderPickerPreview(type, attrs);
      case 'lcRelation':
        return renderRelationPreview(type, attrs);
      case 'lcSerial':
      case 'lcId':
        return renderSerialPreview(type, attrs);
      case 'lcHidden':
        return renderHiddenPreview(type, attrs);
      case 'lcMention':
        return renderMentionPreview(type, attrs);
      case 'lcSegmented':
        return renderSegmentedPreview(type, attrs);
      case 'lcCity':
        return renderCityPreview(type, attrs);
      case 'lcTdtMap':
        return renderTdtMapPreview(type, attrs);
      case 'lcDataSelect':
        return renderDataSelectPreview(type, attrs);
      case 'lcDataTable':
      case 'lcVxeDataTable':
        return renderDataTablePreview(type, attrs);
      case 'lcNestedTableForm':
      case 'lcNestedSubTableForm':
      case 'lcInfiniteTableForm':
        return renderNestedTablePreview(type, attrs);
      default:
        return renderGenericNodePreview(type, label, attrs);
    }
  }
  switch (type) {
    case 'lcButton':
      return renderButtonPreview(type, attrs, slots);
    case 'lcValue':
      return renderValuePreview(type, attrs);
    default:
      return renderGenericNodePreview(type, label, attrs);
  }
}

/** 创建画布与原生预览共用的自定义组件真实预览 */
export function makeCanvasPreview(type: string, label: string, container: boolean, isField: boolean) {
  return defineComponent({
    name: `LcDesigner_${type}`,
    inheritAttrs: false,
    props: {
      formCreateInject: { type: Object, default: null },
    },
    setup(_props, { attrs, slots }) {
      return () => renderCanvasPreview(type, label, container, isField, attrs as AttrMap, slots);
    },
  });
}

// ---------------- 原生 FcRow（子表单 group）/ TableForm / TableFormColumn 真实样例行 ----------------

const FcRowCanvasPreview = defineComponent({
  name: 'LcDesignerFcRowPreview',
  inheritAttrs: false,
  props: {
    formCreateInject: { type: Object, default: null },
  },
  setup(props, { attrs, slots }) {
    const dragTag = computed(() => {
      const inject = asRecord(props.formCreateInject);
      const rule = asRecord(inject.rule);
      return typeof rule._fc_drag_tag === 'string' ? rule._fc_drag_tag : '';
    });
    const fieldRules = computed<Array<Record<string, unknown>>>(() => {
      const inject = asRecord(props.formCreateInject);
      const rule = asRecord(inject.rule);
      const direct = unwrapCanvasRules(rule.children);
      if (direct.length > 0) return direct;
      return unwrapCanvasRules(asRecord(rule.props).rule);
    });
    const subFields = computed(() => fieldRules.value.map((rule, index) => subFromRule(rule, index)));
    return () => {
      const data = attrs as AttrMap;
      const isGroup = dragTag.value === 'group' || dragTag.value === 'subForm' || dragTag.value === 'subform';
      const children: unknown[] = slots.default ? [...(slots.default() as VNode[])] : [];
      if (isGroup) {
        const fields = subFields.value.length > 0 ? subFields.value : normalizeSubFields([], '名称');
        const sampleRows = buildSampleRows(fields);
        children.push(
          h(
            'div',
            {
              class: 'lc-dp-group-samples',
              'data-testid': 'designer-preview-group-rows',
              'aria-disabled': 'true',
            },
            [
              h('div', { class: 'lc-dp-samples-caption' }, '样例数据'),
              ...sampleRows.map((row, rowIndex) =>
                h(
                  'div',
                  {
                    class: 'lc-dp-sample-row',
                    'data-testid': `designer-preview-group-row-${rowIndex}`,
                  },
                  fields.map((sub) =>
                    h('div', { class: 'lc-dp-subform-cell' }, [
                      h('span', { class: 'lc-dp-subform-label' }, sub.label),
                      h(RuntimeRowField, {
                        sub,
                        modelValue: row[sub.name],
                        disabled: true,
                        testid: `designer-preview-group-${rowIndex}-${sub.name}`,
                      }),
                    ]),
                  ),
                ),
              ),
            ],
          ),
        );
      }
      const rootProps: Record<string, unknown> = {
        class: ['_fd-row', 'el-row', 'lc-dp-row', isGroup ? 'lc-dp-group' : ''],
        style: data.style,
      };
      if (data.id !== undefined) rootProps.id = data.id;
      return h('div', rootProps, children as never);
    };
  },
});

const TableFormColumnCanvasPreview = defineComponent({
  name: 'LcDesignerTableFormColumnPreview',
  inheritAttrs: false,
  props: {
    label: { type: String, default: '' },
    align: { type: String, default: '' },
    width: { type: [Number, String], default: '' },
    color: { type: String, default: '' },
    required: { type: Boolean, default: false },
    formCreateInject: { type: Object, default: null },
  },
  setup(props, { attrs, slots }) {
    const colStyle = computed<Record<string, string>>(() => {
      const width = props.width;
      const style: Record<string, string> = {
        width:
          typeof width === 'number'
            ? `${width}px`
            : width && width !== 'auto'
              ? /^\d+$/.test(width)
                ? `${width}px`
                : width
              : '180px',
      };
      if (props.color) style.color = props.color;
      return style;
    });
    return () => {
      const data = attrs as AttrMap;
      const rootProps: Record<string, unknown> = {
        class: ['_fd-tf-col', 'lc-dp-tf-col'],
        style: [colStyle.value, data.style],
      };
      return h('div', rootProps, [
        h(
          'div',
          {
            class: '_fd-tf-title lc-dp-tf-title',
            style: { textAlign: props.align || 'center' },
          },
          [
            props.required ? h('span', { class: '_fd-tf-required', 'aria-hidden': 'true' }, '*') : null,
            props.label || '列',
          ],
        ),
        h('div', { class: '_fd-tf-con' }, slots.default ? (slots.default() as never[]) : []),
      ]);
    };
  },
});

const TableFormCanvasPreview = defineComponent({
  name: 'LcDesignerTableFormPreview',
  inheritAttrs: false,
  props: {
    formCreateInject: { type: Object, default: null },
  },
  setup(props, { attrs, slots }) {
    const columnRules = computed<Array<Record<string, unknown>>>(() => {
      const inject = asRecord(props.formCreateInject);
      const rule = asRecord(inject.rule);
      const direct = unwrapCanvasRules(rule.children);
      if (direct.length > 0) return direct;
      const rawColumns = parseJsonValue(asRecord(rule.props).columns);
      return Array.isArray(rawColumns) ? rawColumns.filter(isRecord) : [];
    });
    const field = computed<FormField>(() => {
      const data = attrs as AttrMap;
      const columns = columnRules.value;
      const subs: SubFormField[] = columns.map((columnRule, index) => {
        const columnProps = asRecord(columnRule.props);
        const innerField = unwrapCanvasRules(columnRule.children)[0] ?? {};
        const innerProps = asRecord(innerField.props);
        const label = str(columnProps.label) || '列';
        const name = str(innerField.field) || `col_${index + 1}`;
        return {
          name,
          label,
          type: mapRuleTypeToSubType(str(innerField.type) || str(innerField._fc_drag_tag)),
          required: columnProps.required === true || innerField.$required === true,
          options: normalizeRuleOptions(innerField.options ?? innerProps.options),
        };
      });
      const resolvedSubs = subs.length > 0 ? subs : normalizeSubFields([], '名称');
      const result = baseFormField('tableForm', 'preview_tableForm', '表格表单');
      result.subFields = resolvedSubs;
      result.rowConfig = {
        minRows: 0,
        maxRows: null,
        showRowNumber: bool(data.showIndex, true),
        copyable: false,
      };
      return result;
    });
    const rows = computed(() => buildSampleRows(field.value.subFields ?? []));
    return () => {
      const data = attrs as AttrMap;
      const columnSlot = slots.default ? (slots.default() as VNode[]) : [];
      const wrap = columnSlot.length
        ? h('div', { class: '_fd-tf-wrap' }, columnSlot)
        : h('div', { class: '_fc-child-empty' });
      return h(
        'div',
        {
          class: ['_fd-table-form', 'lc-dp-table-form'],
          'data-lc-type': 'tableForm',
          'data-testid': 'designer-preview-tableForm',
          style: data.style,
        },
        [
          wrap,
          h(
            'div',
            {
              class: 'lc-dp-tableform-samples',
              'data-testid': 'designer-preview-tableForm-rows',
              'aria-disabled': 'true',
            },
            [
              h('div', { class: 'lc-dp-samples-caption' }, '样例数据'),
              h(RuntimeTableForm, {
                field: field.value,
                rows: rows.value,
                disabled: true,
                testid: 'designer-preview-tableForm-rows-table',
              }),
            ],
          ),
        ],
      );
    };
  },
});

interface DesignerRegistry {
  designerForm: {
    component: (name: string, component: Component) => void;
  };
}

const designerRegistry = FcDesigner as unknown as DesignerRegistry;
designerRegistry.designerForm.component('FcRow', FcRowCanvasPreview);
designerRegistry.designerForm.component('TableForm', TableFormCanvasPreview);
designerRegistry.designerForm.component('TableFormColumn', TableFormColumnCanvasPreview);
