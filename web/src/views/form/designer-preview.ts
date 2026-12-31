import { computed, defineComponent, h, type Component, type StyleValue, type VNode } from 'vue';
import {
  ElButton,
  ElCascader,
  ElInput,
  ElMention,
  ElOption,
  ElSegmented,
  ElSelect,
  ElStep,
  ElSteps,
} from 'element-plus';
import FcDesigner from '@form-create/designer';
import type {
  FieldOption,
  FormChartLayoutNode,
  FormDisplayLayoutNode,
  FormField,
  FormFieldType,
  FormMermaidLayoutNode,
  FormTableColumn,
  FormTableRow,
  SubFormField,
} from '@/types/api';
import FileTypeIcon from '@/views/file/FileTypeIcon.vue';
import RuntimeChartNode from './RuntimeChartNode.vue';
import RuntimeDataTable from './RuntimeDataTable.vue';
import RuntimeDisplayNode from './RuntimeDisplayNode.vue';
import RuntimeMermaidNode from './RuntimeMermaidNode.vue';
import RuntimeRowField from './RuntimeRowField.vue';
import RuntimeTableForm from './RuntimeTableForm.vue';
import RuntimeVxeTable from './RuntimeVxeTable.vue';
import {
  CHART_COMPONENT_NAMES,
  DEFAULT_MERMAID_SOURCE,
  MERMAID_COMPONENT_NAMES,
  normalizeChartData,
  normalizeChartFlag,
  normalizeChartHeight,
  normalizeChartTitle,
  normalizeMermaidConfig,
  normalizeMermaidTheme,
  normalizeMermaidTitle,
  type ChartType,
  type MermaidDiagramType,
} from './chart-config';
import { cityOptions, formatCityValue } from './china-area';
import { detectDisplayNodeKind, normalizeDisplayRuleNode, type DisplayNodeKind } from './display-config';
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

function renderUploadPreview(type: string, attrs: AttrMap): VNode {
  const imageCard = h(
    'div',
    { class: ['lc-dp-upload-card', 'is-image'], 'data-testid': 'designer-preview-upload-image' },
    [h('span', { class: 'lc-dp-upload-thumb' }, [h(FileTypeIcon, { kind: 'image', size: 36 })])],
  );
  const fileCard = h(
    'div',
    { class: ['lc-dp-upload-card', 'is-file'], 'data-testid': 'designer-preview-upload-file' },
    [
      h(FileTypeIcon, { name: '示例文档.pdf', size: 36 }),
      h('span', { class: 'lc-dp-upload-name', title: '示例文档.pdf' }, '示例文档.pdf'),
    ],
  );
  const addCard = h('div', { class: ['lc-dp-upload-card', 'is-add'], 'data-testid': 'designer-preview-upload-add' }, [
    h('span', { class: 'lc-dp-upload-plus', 'aria-hidden': 'true' }, '+'),
    h('span', { class: 'lc-dp-upload-add-text' }, '上传'),
  ]);
  return fieldRoot(
    type,
    {},
    [
      h('div', { class: 'lc-dp-field-render' }, [
        h('div', { class: 'lc-dp-upload-grid', 'data-testid': 'designer-preview-upload-grid' }, [
          imageCard,
          fileCard,
          addCard,
        ]),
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

function renderButtonPreview(type: string, attrs: AttrMap): VNode {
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
          () => label,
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

function parseJsonStrict(raw: unknown, subject: string): unknown {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') return raw;
  const text = raw.trim();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${subject} JSON 解析失败`);
  }
}

function errorBlock(type: string, error: unknown): VNode {
  const message = error instanceof Error ? error.message : '配置不合法';
  return h('div', { class: 'lc-dp-node-error', 'data-testid': `designer-preview-${type}-error` }, message);
}

function renderBlockNode(type: string, label: string, content: VNode): VNode {
  return h(
    'div',
    {
      class: ['lc-dp', 'lc-dp-node', 'lc-dp-node-block', `lc-dp--${type}`],
      'data-lc-type': type,
      'data-testid': `designer-preview-${type}`,
      'aria-disabled': 'true',
    },
    [
      h('div', { class: 'lc-dp-node-head lc-dp-node-render' }, [h('span', { class: 'lc-dp-badge' }, label)]),
      h('div', { class: 'lc-dp-node-render lc-dp-node-content' }, [content]),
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

// ---------------- 图表（10）/ Mermaid（9）/ 展示组件（16）真实预览 ----------------

const CHART_NAME_TO_TYPE = Object.fromEntries(
  Object.entries(CHART_COMPONENT_NAMES).map(([chartType, name]) => [name, chartType]),
) as Record<string, ChartType>;

const MERMAID_NAME_TO_TYPE = Object.fromEntries(
  Object.entries(MERMAID_COMPONENT_NAMES).map(([diagramType, name]) => [name, diagramType]),
) as Record<string, MermaidDiagramType>;

function renderChartPreview(type: string, label: string, attrs: AttrMap): VNode {
  let content: VNode;
  try {
    const chartType = CHART_NAME_TO_TYPE[type];
    if (!chartType) {
      throw new Error(`不支持的图表类型「${type}」`);
    }
    const rawData = parseJsonStrict(attrs.chartData, '图表数据');
    const node: FormChartLayoutNode = {
      type: 'chart',
      chartType,
      title: normalizeChartTitle(attrs.title),
      height: normalizeChartHeight(attrs.height),
      showLegend: normalizeChartFlag(attrs.showLegend, true, '显示图例'),
      showLabel: normalizeChartFlag(attrs.showLabel, false, '显示标签'),
      smooth: normalizeChartFlag(attrs.smooth, true, '平滑曲线'),
      doughnut: normalizeChartFlag(attrs.doughnut, false, '环形图'),
      data: normalizeChartData(chartType, rawData, label),
    };
    content = h(RuntimeChartNode, { node });
  } catch (error) {
    content = errorBlock(type, error);
  }
  return renderBlockNode(type, label, content);
}

function renderMermaidPreview(type: string, label: string, attrs: AttrMap): VNode {
  let content: VNode;
  try {
    const diagramType = MERMAID_NAME_TO_TYPE[type];
    if (!diagramType) {
      throw new Error(`不支持的 Mermaid 图表类型「${type}」`);
    }
    const node: FormMermaidLayoutNode = {
      type: 'mermaid',
      diagramType,
      title: normalizeMermaidTitle(attrs.title),
      content: str(attrs.content) || DEFAULT_MERMAID_SOURCE[diagramType],
      config: normalizeMermaidConfig(parseJsonStrict(attrs.mermaidConfig, 'Mermaid 配置'), label),
      theme: normalizeMermaidTheme(attrs.theme, label),
    };
    content = h(RuntimeMermaidNode, { node });
  } catch (error) {
    content = errorBlock(type, error);
  }
  return renderBlockNode(type, label, content);
}

function sanitizeDisplayNode(node: FormDisplayLayoutNode): FormDisplayLayoutNode {
  if (node.type === 'audio') {
    return { ...node, src: '', autoplay: false };
  }
  if (node.type === 'video') {
    return { ...node, src: '', poster: '', autoplay: false };
  }
  if (node.type === 'iframe') {
    return { ...node, src: 'about:blank' };
  }
  return node;
}

function mediaFallbackNode(kind: DisplayNodeKind, attrs: AttrMap): FormDisplayLayoutNode | null {
  const title = str(attrs.title);
  if (kind === 'audio' && !str(attrs.src).trim()) {
    return { type: 'audio', title, src: '', autoplay: false, loop: false };
  }
  if (kind === 'video' && !str(attrs.src).trim()) {
    const width = Math.min(1200, Math.max(120, Math.round(num(attrs.width, 480))));
    const height = Math.min(800, Math.max(60, Math.round(num(attrs.height, 270))));
    return {
      type: 'video',
      title,
      src: '',
      poster: '',
      width,
      height,
      controls: true,
      autoplay: false,
      muted: false,
      loop: false,
    };
  }
  if (kind === 'iframe' && !str(attrs.src).trim()) {
    const height = Math.min(1200, Math.max(80, Math.round(num(attrs.height, 360))));
    return { type: 'iframe', title, src: 'about:blank', height, allowFullscreen: false };
  }
  return null;
}

function renderDisplayPreview(type: string, label: string, attrs: AttrMap): VNode {
  let content: VNode;
  const kind = detectDisplayNodeKind(type, attrs);
  try {
    if (!kind) {
      throw new Error(`不支持的展示组件「${type}」`);
    }
    let node: FormDisplayLayoutNode;
    try {
      node = normalizeDisplayRuleNode(kind, attrs);
    } catch (error) {
      const fallback = mediaFallbackNode(kind, attrs);
      if (!fallback) throw error;
      node = fallback;
    }
    content = h(RuntimeDisplayNode, { node: sanitizeDisplayNode(node) });
  } catch (error) {
    content = errorBlock(type, error);
  }
  return renderBlockNode(type, label, content);
}

// ---------------- 容器（8）真实布局预览（保留子项拖放与点击选中） ----------------

const FLEX_JUSTIFY_CSS: Record<string, string> = {
  start: 'flex-start',
  center: 'center',
  end: 'flex-end',
  between: 'space-between',
  around: 'space-around',
  evenly: 'space-evenly',
};

const FLEX_ALIGN_CSS: Record<string, string> = {
  start: 'flex-start',
  center: 'center',
  end: 'flex-end',
  stretch: 'stretch',
};

function containerHead(label: string, title = '', extras: VNode[] = []): VNode {
  return h('div', { class: 'lc-dp-container-head' }, [
    h('span', { class: 'lc-dp-badge' }, label),
    title ? h('span', { class: 'lc-dp-container-title' }, title) : null,
    ...extras,
  ]);
}

function containerBody(
  slots: Record<string, (() => VNode[]) | undefined>,
  extraClass: string[] = [],
  style?: Record<string, string>,
  testId?: string,
  extraChildren: VNode[] = [],
): VNode {
  return h(
    'div',
    {
      class: ['lc-dp-container-body', ...extraClass],
      style,
      'data-testid': testId,
    },
    [...(slots.default ? slots.default() : []), ...extraChildren],
  );
}

function renderContainerShell(
  type: string,
  attrs: AttrMap,
  headNode: VNode | null,
  bodyNode: VNode,
  rootClass: string[] = [],
  rootStyle?: StyleValue,
  wrapperClass?: string[],
): VNode {
  const style =
    rootStyle === undefined ? (attrs.style as StyleValue) : ([attrs.style as StyleValue, rootStyle] as StyleValue);
  const inner: Array<VNode | null> = [headNode ? h('div', { class: 'lc-dp-node-render' }, [headNode]) : null, bodyNode];
  return h(
    'div',
    {
      class: ['lc-dp', 'lc-dp-container', `lc-dp-${type}`, ...rootClass],
      'data-lc-type': type,
      'data-testid': `designer-preview-${type}`,
      'aria-disabled': 'true',
      style,
    },
    wrapperClass ? [h('div', { class: wrapperClass }, inner)] : inner,
  );
}

function renderFlexPreview(
  type: string,
  label: string,
  attrs: AttrMap,
  slots: Record<string, (() => VNode[]) | undefined>,
): VNode {
  const direction = str(attrs.direction) === 'column' ? 'column' : 'row';
  const justify = FLEX_JUSTIFY_CSS[str(attrs.justify)] ?? 'flex-start';
  const align = FLEX_ALIGN_CSS[str(attrs.align)] ?? 'stretch';
  const wrap = attrs.wrap === false ? 'nowrap' : 'wrap';
  const gap = `${Math.max(0, Math.round(num(attrs.gap, 12)))}px`;
  const vars: Record<string, string> = {
    '--lc-dp-flex-direction': direction,
    '--lc-dp-flex-justify': justify,
    '--lc-dp-flex-align': align,
    '--lc-dp-flex-wrap': wrap,
    '--lc-dp-flex-gap': gap,
  };
  const body = containerBody(
    slots,
    ['lc-dp-flex-body'],
    { display: 'flex', flexDirection: direction, justifyContent: justify, alignItems: align, flexWrap: wrap, gap },
    'designer-preview-lcFlex-body',
  );
  return renderContainerShell(type, attrs, containerHead(label), body, ['lc-dp-layout', 'lc-dp-flex'], vars);
}

function renderFlex2Preview(
  type: string,
  label: string,
  attrs: AttrMap,
  slots: Record<string, (() => VNode[]) | undefined>,
): VNode {
  const cols = Math.min(6, Math.max(1, Math.round(num(attrs.cols, 2))));
  const gap = `${Math.max(0, Math.round(num(attrs.gap, 12)))}px`;
  const vars: Record<string, string> = {
    '--lc-dp-flex2-cols': String(cols),
    '--lc-dp-flex2-gap': gap,
  };
  const body = containerBody(
    slots,
    ['lc-dp-flex2-body'],
    { display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap },
    'designer-preview-lcFlex2-body',
  );
  return renderContainerShell(type, attrs, containerHead(label), body, ['lc-dp-layout', 'lc-dp-flex2'], vars);
}

function renderCellPreview(
  type: string,
  label: string,
  attrs: AttrMap,
  slots: Record<string, (() => VNode[]) | undefined>,
): VNode {
  const span = Math.min(24, Math.max(1, Math.round(num(attrs.span, 12))));
  const width = `${((span / 24) * 100).toFixed(6)}%`;
  const body = containerBody(slots, ['lc-dp-cell-body'], undefined, 'designer-preview-lcCell-body');
  return renderContainerShell(type, attrs, containerHead(label), body, ['lc-dp-layout', 'lc-dp-cell'], {
    flex: `0 0 ${width}`,
    width,
    maxWidth: '100%',
  });
}

function renderInlineFormPreview(
  type: string,
  label: string,
  attrs: AttrMap,
  slots: Record<string, (() => VNode[]) | undefined>,
): VNode {
  const gap = `${Math.max(0, Math.round(num(attrs.gap, 12)))}px`;
  const vars: Record<string, string> = { '--lc-dp-flex-gap': gap };
  const body = containerBody(
    slots,
    ['lc-dp-inline-body'],
    { display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap },
    'designer-preview-lcInlineForm-body',
  );
  return renderContainerShell(type, attrs, containerHead(label), body, ['lc-dp-layout', 'lc-dp-inline'], vars);
}

function injectRuleTitle(injectData: Record<string, unknown> | null, attrs: AttrMap, fallback: string): string {
  const rule = injectData && isRecord(injectData.rule) ? injectData.rule : null;
  return str(attrs.title) || (rule ? str(rule.title) : '') || fallback;
}

function renderDialogPreview(
  type: string,
  label: string,
  attrs: AttrMap,
  slots: Record<string, (() => VNode[]) | undefined>,
  injectData: Record<string, unknown> | null,
): VNode {
  const title = injectRuleTitle(injectData, attrs, '弹窗');
  const head = containerHead(label, title, [
    h('span', { class: 'lc-dp-popup-actions' }, [
      h(ElButton, { size: 'small', disabled: true, class: 'lc-dp-popup-trigger' }, () => '打开弹窗'),
    ]),
  ]);
  const body = containerBody(slots, ['lc-dp-popup-body'], undefined, 'designer-preview-lcDialog-body', [
    h('div', { class: 'lc-dp-popup-foot lc-dp-node-render' }, [
      h(ElButton, { size: 'small', disabled: true }, () => '取消'),
      h(ElButton, { size: 'small', type: 'primary', disabled: true }, () => '确定'),
    ]),
  ]);
  return renderContainerShell(type, attrs, head, body, ['lc-dp-dialog'], undefined, ['lc-dp-popup-card']);
}

function renderDrawerPreview(
  type: string,
  label: string,
  attrs: AttrMap,
  slots: Record<string, (() => VNode[]) | undefined>,
  injectData: Record<string, unknown> | null,
): VNode {
  const title = injectRuleTitle(injectData, attrs, '抽屉');
  const head = containerHead(label, title, [
    h('span', { class: 'lc-dp-popup-actions' }, [
      h(ElButton, { size: 'small', disabled: true, class: 'lc-dp-popup-trigger' }, () => '打开抽屉'),
    ]),
  ]);
  const body = containerBody(slots, ['lc-dp-drawer-body'], undefined, 'designer-preview-lcDrawer-body');
  return renderContainerShell(type, attrs, head, body, ['lc-dp-drawer'], undefined, ['lc-dp-drawer-panel']);
}

function collectStepTitles(children: unknown, out: string[]): void {
  if (!Array.isArray(children)) return;
  for (const item of children) {
    if (!isRecord(item)) continue;
    const type = str(item.type);
    if (type === 'DragBox' || type === 'DragTool') {
      collectStepTitles(item.children, out);
      continue;
    }
    const tag = str(item._fc_drag_tag) || type;
    if (tag === 'lcStep') {
      const props = asRecord(item.props);
      out.push(str(props.title) || str(item.title) || `步骤${out.length + 1}`);
    }
    collectStepTitles(item.children, out);
  }
}

function renderStepFormPreview(
  type: string,
  label: string,
  attrs: AttrMap,
  slots: Record<string, (() => VNode[]) | undefined>,
  injectData: Record<string, unknown> | null,
): VNode {
  const titles: string[] = [];
  const rule = injectData && isRecord(injectData.rule) ? injectData.rule : null;
  if (rule) collectStepTitles(rule.children, titles);
  if (titles.length === 0) titles.push('步骤1', '步骤2');
  const steps = h(
    ElSteps,
    { class: 'lc-dp-steps', active: Math.min(1, titles.length - 1), alignCenter: false },
    { default: () => titles.map((title, index) => h(ElStep, { key: index, title })) },
  );
  const head = h('div', { class: 'lc-dp-container-head lc-dp-stepform-head' }, [
    h('span', { class: 'lc-dp-badge' }, label),
    h('div', { class: 'lc-dp-steps-wrap' }, [steps]),
  ]);
  const body = containerBody(slots, ['lc-dp-stepform-body'], undefined, 'designer-preview-lcStepForm-body');
  return renderContainerShell(type, attrs, head, body, ['lc-dp-stepform']);
}

function renderStepPreview(
  type: string,
  label: string,
  attrs: AttrMap,
  slots: Record<string, (() => VNode[]) | undefined>,
  injectData: Record<string, unknown> | null,
): VNode {
  const title = injectRuleTitle(injectData, attrs, label);
  const head = containerHead(label, title === label ? '' : title);
  const body = containerBody(slots, ['lc-dp-step-body'], undefined, 'designer-preview-lcStep-body');
  return renderContainerShell(type, attrs, head, body, ['lc-dp-step']);
}

function renderContainerPreview(
  type: string,
  label: string,
  attrs: AttrMap,
  slots: Record<string, (() => VNode[]) | undefined>,
  injectData: Record<string, unknown> | null,
): VNode {
  switch (type) {
    case 'lcFlex':
      return renderFlexPreview(type, label, attrs, slots);
    case 'lcFlex2':
      return renderFlex2Preview(type, label, attrs, slots);
    case 'lcCell':
      return renderCellPreview(type, label, attrs, slots);
    case 'lcInlineForm':
      return renderInlineFormPreview(type, label, attrs, slots);
    case 'lcDialog':
      return renderDialogPreview(type, label, attrs, slots, injectData);
    case 'lcDrawer':
      return renderDrawerPreview(type, label, attrs, slots, injectData);
    case 'lcStepForm':
      return renderStepFormPreview(type, label, attrs, slots, injectData);
    case 'lcStep':
      return renderStepPreview(type, label, attrs, slots, injectData);
    default:
      return renderContainerShell(type, attrs, containerHead(label), containerBody(slots));
  }
}

function renderCanvasPreview(
  type: string,
  label: string,
  container: boolean,
  isField: boolean,
  attrs: AttrMap,
  slots: Record<string, (() => VNode[]) | undefined>,
  injectData: Record<string, unknown> | null,
): VNode {
  if (container) {
    return renderContainerPreview(type, label, attrs, slots, injectData);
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
      case 'upload':
        return renderUploadPreview(type, attrs);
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
  if (CHART_NAME_TO_TYPE[type]) {
    return renderChartPreview(type, label, attrs);
  }
  if (MERMAID_NAME_TO_TYPE[type]) {
    return renderMermaidPreview(type, label, attrs);
  }
  if (detectDisplayNodeKind(type, attrs)) {
    return renderDisplayPreview(type, label, attrs);
  }
  switch (type) {
    case 'lcButton':
      return renderButtonPreview(type, attrs);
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
    setup(props, { attrs, slots }) {
      return () =>
        renderCanvasPreview(
          type,
          label,
          container,
          isField,
          attrs as AttrMap,
          slots,
          isRecord(props.formCreateInject) ? props.formCreateInject : null,
        );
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
designerRegistry.designerForm.component('upload', makeCanvasPreview('upload', '上传', false, true));
