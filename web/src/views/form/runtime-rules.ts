import DOMPurify from 'dompurify';
import type { FormField, FormRuleNode, FormRuleOption, FormSettings } from '@/types/api';
import type { RuntimeScriptExtra } from './runtime-context';

/**
 * 表单运行时 rule/option 预处理（#59）：
 * - 输入为服务端规范化后的 rule JSON 与 option（#57/#58 契约：字段列名=rule.field、扩展键 props.lcHidden /
 *   props.lcComputed / props.lcProps / props.carryOver、on 的 `$FNX:` 脚本、control 原生数组等）；
 * - 输出为可直接交给 @form-create/element-ui 渲染的运行时 rule 与 option：
 *   · 隐藏/停用字段（props.lcHidden）从渲染树移除（不展示、不入参，历史数据保留）；
 *   · 分组 subForm 转为运行时容器 lcSubFormCard（子节点保留在 children，字段归主表单值收集）；
 *   · 原生控件默认值补齐（树形控件复选框/展开、placeholder、password 显示切换等）；
 *   · props.lcProps 旧自定义属性合并进 props（保留键除外）；字段样式/公式禁用/必填中文提示；
 *   · validate 条目补齐中文校验文案（与旧运行时一致）；control 的 show/display 转为 if（隐藏即卸载，
 *     保持「联动隐藏字段不校验、不提交」语义）；on 的 `$FNX:` 脚本编译为运行时事件包装（注入 LingCraft
 *     api/ctx + self/args）；
 *   · HTML 节点内容经 DOMPurify 清洗后渲染；e2e 稳定定位用 data-testid 注入原生节点。
 */

export interface RuntimeScriptBridge {
  runScript: (script: string, label: string, extra?: RuntimeScriptExtra) => Promise<boolean>;
}

export interface RuntimeRuleInput {
  rule: FormRuleNode[];
  option?: FormRuleOption;
  fields: FormField[];
  settings?: FormSettings;
  bridge: RuntimeScriptBridge;
}

export interface RuntimeOptionBuild {
  option: Record<string, unknown>;
  events: { onSubmit: string[]; onReset: string[] };
}

const CHANGE_TRIGGER_TYPES = new Set([
  'radio',
  'checkbox',
  'select',
  'multiSelect',
  'segmented',
  'dataSelect',
  'dataTable',
  'rate',
  'slider',
  'colorPicker',
  'date',
  'datetime',
  'time',
  'dateRange',
  'timeRange',
  'cascader',
  'city',
  'tdtMap',
  'transfer',
  'tree',
  'treeSelect',
  'upload',
  'richText',
  'signaturePad',
  'userSelect',
  'deptSelect',
  'userPicker',
  'deptPicker',
  'rolePicker',
  'relation',
]);

const RESERVED_CUSTOM_PROP_KEYS = new Set([
  'modelValue',
  'model-value',
  'value',
  'disabled',
  'key',
  'ref',
  'class',
  'style',
  'id',
  'data-testid',
  'on',
  'native',
]);

const PLACEHOLDER_FIELD_TYPES = new Set([
  'input',
  'textarea',
  'password',
  'number',
  'select',
  'multiSelect',
  'date',
  'datetime',
  'dateRange',
  'time',
  'timeRange',
  'cascader',
  'treeSelect',
  'userSelect',
  'deptSelect',
  'relation',
  'userPicker',
  'deptPicker',
  'rolePicker',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function optionTrigger(field: FormField | undefined): 'change' | 'blur' {
  if (field && CHANGE_TRIGGER_TYPES.has(field.type)) return 'change';
  return 'blur';
}

function requiredMessage(field: FormField | undefined, fallbackLabel: string): string {
  const label = field?.label || fallbackLabel || '字段';
  const action = field && CHANGE_TRIGGER_TYPES.has(field.type) ? '请选择' : '请输入';
  return `${action}${label}`;
}

function validateMessage(
  mode: string,
  entry: Record<string, unknown>,
  field: FormField | undefined,
  label: string,
): string {
  switch (mode) {
    case 'required':
      return requiredMessage(field, label);
    case 'minLen':
      return `长度不能少于 ${String(entry.minLen ?? '')} 个字符`;
    case 'maxLen':
      return `长度不能超过 ${String(entry.maxLen ?? '')} 个字符`;
    case 'len':
      return `长度必须为 ${String(entry.len ?? '')} 个字符`;
    case 'pattern':
      return '格式不正确';
    case 'email':
      return '邮箱格式不正确';
    case 'url':
      return '链接格式不正确';
    case 'ip':
      return 'IP 地址格式不正确';
    case 'phone':
      return '手机号格式不正确';
    case 'uppercase':
      return '只能输入大写字母';
    case 'lowercase':
      return '只能输入小写字母';
    case 'integer':
      return '请输入整数';
    case 'number':
      return '请输入数字';
    case 'positive':
      return '请输入正数';
    case 'negative':
      return '请输入负数';
    case 'min':
      return `不能小于 ${String(entry.min ?? '')}`;
    case 'max':
      return `不能大于 ${String(entry.max ?? '')}`;
    default:
      return `${field?.label || label}格式不正确`;
  }
}

function placeholderFor(field: FormField | undefined, type: string): string {
  const label = field?.label || '';
  if (!label) return '';
  return CHANGE_TRIGGER_TYPES.has(field?.type ?? (type as FormField['type'])) ? `请选择${label}` : `请输入${label}`;
}

function eventLabelFor(node: FormRuleNode, field: FormField | undefined, eventName: string): string {
  const type = String(node.type ?? '');
  const props = isRecord(node.props) ? node.props : {};
  if (type === 'lcButton' || type === 'elButton') {
    const label = textOf(props.label) || textOf(node.title) || '按钮';
    return `按钮「${label}」${eventName === 'click' ? '点击事件' : `${eventName}事件`}`;
  }
  if (type === 'lcDropdown') {
    return `下拉菜单项事件`;
  }
  const label = field?.label || textOf(node.title) || '字段';
  if (eventName === 'change') return `字段「${label}」变更事件`;
  if (eventName === 'click') return `字段「${label}」点击事件`;
  return `字段「${label}」${eventName}事件`;
}

function compileEventHandler(
  bridge: RuntimeScriptBridge,
  scripts: string[],
  label: string,
  node: FormRuleNode,
): (...args: unknown[]) => void {
  return (...args: unknown[]) => {
    const run = async (): Promise<void> => {
      for (const script of scripts) {
        await bridge.runScript(script, label, { self: node, args });
      }
    };
    void run();
  };
}

function normalizeOnHandlers(node: FormRuleNode, bridge: RuntimeScriptBridge, field: FormField | undefined): void {
  const on = node.on;
  if (!isRecord(on)) return;
  const next: Record<string, unknown> = {};
  for (const [eventName, raw] of Object.entries(on)) {
    if (typeof raw === 'string' && raw.trim() !== '') {
      next[eventName] = compileEventHandler(bridge, [raw], eventLabelFor(node, field, eventName), node);
    } else if (Array.isArray(raw) && raw.length > 0 && raw.every((item) => typeof item === 'string')) {
      next[eventName] = compileEventHandler(bridge, raw as string[], eventLabelFor(node, field, eventName), node);
    } else if (typeof raw === 'function') {
      next[eventName] = raw;
    } else if (typeof raw === 'string') {
      // 空脚本文本忽略
    } else if (raw !== undefined && raw !== null) {
      next[eventName] = raw;
    }
  }
  if (Object.keys(next).length > 0) {
    node.on = next;
  } else {
    delete node.on;
  }
}

function normalizeValidate(node: FormRuleNode, field: FormField | undefined): void {
  const rawValidate = node.validate;
  if (!Array.isArray(rawValidate)) return;
  const label = field?.label || textOf(node.title) || '字段';
  const trigger = optionTrigger(field);
  const out: Record<string, unknown>[] = [];
  for (const raw of rawValidate) {
    if (!isRecord(raw)) continue;
    const entry: Record<string, unknown> = { ...raw };
    const mode = typeof entry.mode === 'string' ? entry.mode : '';
    if (entry.message === undefined || entry.message === null || entry.message === '') {
      entry.message = validateMessage(mode, entry, field, label);
    }
    if (entry.trigger === undefined || entry.trigger === null || entry.trigger === '') {
      entry.trigger = trigger;
    }
    out.push(entry);
  }
  if (out.length > 0) {
    node.validate = out;
  } else {
    delete node.validate;
  }
}

function normalizeControl(node: FormRuleNode): void {
  const control = node.control;
  if (!Array.isArray(control)) {
    if (isRecord(control)) {
      node.control = [normalizeControlEntry(control)];
    }
    return;
  }
  node.control = control.filter(isRecord).map((entry) => normalizeControlEntry(entry));
}

function normalizeControlEntry(entry: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...entry };
  const method = typeof next.method === 'string' ? next.method : '';
  if (method === 'display' || method === 'show' || method === '') {
    // 隐藏即卸载（与旧运行时 v-if 一致）：联动隐藏字段不参与校验、不入保存入参
    next.method = 'if';
  }
  return next;
}

function mergeLegacyCustomProps(props: Record<string, unknown>): void {
  const legacy = props.lcProps;
  if (!isRecord(legacy)) return;
  for (const [key, value] of Object.entries(legacy)) {
    if (RESERVED_CUSTOM_PROP_KEYS.has(key)) continue;
    if (props[key] === undefined) {
      props[key] = value;
    }
  }
  delete props.lcProps;
}

function sanitizeHtmlNode(node: FormRuleNode, props: Record<string, unknown>): void {
  const rawAttr = isRecord(node.attrs) ? node.attrs : {};
  const rawContent =
    typeof rawAttr.innerHTML === 'string'
      ? rawAttr.innerHTML
      : Array.isArray(node.children)
        ? node.children.filter((item): item is string => typeof item === 'string').join('')
        : typeof props.content === 'string'
          ? props.content
          : '';
  const clean = DOMPurify.sanitize(rawContent);
  node.children = [clean];
  node.attrs = { ...rawAttr, innerHTML: clean };
  props['data-testid'] = 'runtime-html';
}

interface WalkState {
  fieldMap: Map<string, FormField>;
  bridge: RuntimeScriptBridge;
}

function processNode(raw: FormRuleNode, state: WalkState): FormRuleNode | null {
  const node: FormRuleNode = JSON.parse(JSON.stringify(raw)) as FormRuleNode;
  const type = typeof node.type === 'string' ? node.type : '';
  const props: Record<string, unknown> = isRecord(node.props) ? { ...node.props } : {};
  node.props = props;
  const fieldName = typeof node.field === 'string' ? node.field : '';
  const field = fieldName ? state.fieldMap.get(fieldName) : undefined;

  // 隐藏/停用字段（字段演进 lcHidden）：运行时不渲染、不入参，历史数据保留
  if ((type !== 'subForm' || field) && (props.lcHidden === true || (field && field.hidden))) {
    return null;
  }

  // 分组（subForm，子节点在 props.rule）→ 运行时容器组件（children 保留主表单字段收集）
  if (type === 'subForm') {
    const childSource = Array.isArray(props.rule)
      ? (props.rule as FormRuleNode[])
      : Array.isArray(node.children)
        ? (node.children as FormRuleNode[])
        : [];
    const titleText = textOf(props.title) || textOf(node.title) || '分组';
    delete props.rule;
    delete props.lcHidden;
    const container: FormRuleNode = {
      type: 'lcSubFormCard',
      _fc_drag_tag: 'subForm',
      props: { ...props, title: titleText },
      children: walkRules(childSource, state),
    };
    if (node.style !== undefined) container.style = node.style;
    if (node.class !== undefined) container.class = node.class;
    return container;
  }

  if (type === 'html') {
    sanitizeHtmlNode(node, props);
  }

  if (type === 'fcTitle') {
    delete node.title;
  }

  // 原生节点 data-testid（保持既有运行时 E2E/主题定位稳定）
  if (!fieldName) {
    const nativeTestIds: Record<string, string> = {
      fcRow: 'runtime-grid',
      elTabs: 'runtime-tabs',
      elCollapse: 'runtime-collapse',
      elAlert: 'runtime-alert',
      elDivider: 'runtime-divider',
      elTag: 'runtime-tag',
      elImage: 'runtime-image',
      fcTable: 'runtime-table',
      elButtonGroup: 'runtime-aux-button-group',
    };
    if (nativeTestIds[type] && props['data-testid'] === undefined) {
      props['data-testid'] = nativeTestIds[type];
    }
    if (type === 'elButton' && props['data-testid'] === undefined) {
      const label = Array.isArray(node.children)
        ? node.children.filter((item) => typeof item === 'string').join('')
        : '';
      if (label) props['data-testid'] = `runtime-aux-button-${label}`;
    }
    if (type === 'div') {
      const tag = textOf(node._fc_drag_tag);
      if (tag === 'space' && props['data-testid'] === undefined) props['data-testid'] = 'runtime-space';
      if (tag === 'text' && props['data-testid'] === undefined) props['data-testid'] = 'runtime-text';
    }
  }

  if (fieldName) {
    mergeLegacyCustomProps(props);

    // 字段必填中文提示（与旧运行时一致：输入请输/选择请选择）
    if (node.$required === true || (field?.required && node.$required === undefined)) {
      node.$required = requiredMessage(field, textOf(node.title));
    }
    if (node.$required === undefined && field?.required) {
      node.$required = requiredMessage(field, textOf(node.title));
    }

    normalizeValidate(node, field);
    normalizeControl(node);

    if (!textOf(node.title) && field?.label) {
      node.title = field.label;
    }

    const derivedType = field?.type ?? '';
    const isHiddenField = type === 'lcHidden' || derivedType === 'hidden';
    if (!isHiddenField && props['data-testid'] === undefined) {
      props['data-testid'] = `runtime-field-${fieldName}`;
    }

    if (field?.computed && type !== 'lcHidden') {
      props.disabled = true;
    }

    if (type === 'lcHidden') {
      node.native = true;
      delete node.$required;
      delete node.validate;
      delete node.control;
    }

    // 原生控件运行时默认值补齐
    if (type === 'input' && props.type === 'password' && props.showPassword === undefined) {
      props.showPassword = true;
    }
    if (type === 'tree') {
      if (props.showCheckbox === undefined) props.showCheckbox = true;
      if (props.defaultExpandAll === undefined) props.defaultExpandAll = true;
      if (props.nodeKey === undefined) props.nodeKey = 'value';
      if (props.props === undefined) props.props = { label: 'label' };
    }
    if (type === 'elTreeSelect') {
      if (props.defaultExpandAll === undefined) props.defaultExpandAll = true;
      if (props.renderAfterExpand === undefined) props.renderAfterExpand = false;
      if (props.checkStrictly === undefined) props.checkStrictly = true;
      if (props.nodeKey === undefined) props.nodeKey = 'value';
      if (props.props === undefined) props.props = { label: 'label' };
    }
    if (
      field &&
      props.placeholder === undefined &&
      PLACEHOLDER_FIELD_TYPES.has(derivedType) &&
      (type === 'input' ||
        type === 'textarea' ||
        type === 'inputNumber' ||
        type === 'select' ||
        type === 'datePicker' ||
        type === 'timePicker' ||
        type === 'cascader' ||
        type === 'elTreeSelect')
    ) {
      const text = placeholderFor(field, derivedType);
      if (text) props.placeholder = text;
    }

    if (type === 'lcSerial') {
      props.disabled = true;
    }
    if (type === 'lcId') {
      props.disabled = true;
    }

    normalizeOnHandlers(node, state.bridge, field);
  } else {
    normalizeOnHandlers(node, state.bridge, undefined);
  }

  // 容器/节点子规则递归处理
  if (type === 'lcDialog' || type === 'lcDrawer' || type === 'lcButton') {
    const titleText = textOf(props.title) || textOf(node.title);
    if (type === 'lcDialog') props.title = titleText || '弹窗';
    if (type === 'lcDrawer') props.title = titleText || '抽屉';
    delete node.title;
  }

  if (type === 'lcApprovalRecord') {
    if (!textOf(props.title)) {
      props.title = textOf(node.title) || '审批记录';
    }
    delete node.title;
    // form-create 将无 field 的自定义组件直接放在 .fc-form-row flex 行内，显式占满整行宽度
    node.style = { ...(isRecord(node.style) ? node.style : {}), width: '100%' };
  }

  if (type === 'lcValue') {
    delete node.title;
  }

  if (type === 'lcButton') {
    // 内联自定义按钮键：props.key 在 Vue vnode 中为保留键，运行前映射为 buttonKey 传给运行时组件
    if (typeof props.key === 'string' && props.key.trim() !== '' && props.buttonKey === undefined) {
      props.buttonKey = props.key.trim();
    }
    delete props.key;
    delete node.title;
  }

  if (Array.isArray(node.children)) {
    const children = node.children as FormRuleNode[];
    if (type === 'lcStepForm') {
      const stepRules = children.map((child, index) => {
        const processed = processNode(child, state);
        if (processed) {
          const stepProps = isRecord(processed.props) ? { ...processed.props } : {};
          stepProps.stepIndex = index;
          if (!textOf(stepProps.title)) {
            stepProps.title = textOf(processed.title) || `步骤${index + 1}`;
          }
          processed.props = stepProps;
          delete processed.title;
        }
        return processed;
      });
      node.children = stepRules.filter((item): item is FormRuleNode => item !== null);
    } else {
      node.children = walkChildren(children, state);
    }
  }

  return node;
}

function walkChildren(children: unknown[], state: WalkState): unknown[] {
  const out: unknown[] = [];
  for (const raw of children) {
    if (typeof raw === 'string' || typeof raw === 'number') {
      out.push(raw);
      continue;
    }
    if (!isRecord(raw)) continue;
    const processed = processNode(raw as FormRuleNode, state);
    if (processed) out.push(processed);
  }
  return out;
}

function walkRules(rules: FormRuleNode[], state: WalkState): FormRuleNode[] {
  return walkChildren(rules as unknown[], state).filter(isRecord) as FormRuleNode[];
}

/** 将服务端 rule JSON 转换为运行时渲染规则（不修改入参） */
export function buildRuntimeRules(input: Pick<RuntimeRuleInput, 'rule' | 'fields' | 'bridge'>): FormRuleNode[] {
  const state: WalkState = {
    fieldMap: new Map(input.fields.map((field) => [field.name, field])),
    bridge: input.bridge,
  };
  return walkRules(Array.isArray(input.rule) ? input.rule : [], state);
}

/** 构造 form-create option：合并表单配置（option.form 优先，旧 settings 兜底），隐藏原生提交/重置按钮 */
export function buildRuntimeOption(input: Pick<RuntimeRuleInput, 'option' | 'settings'>): RuntimeOptionBuild {
  const stored = isRecord(input.option) ? input.option : {};
  const storedForm = isRecord(stored.form) ? stored.form : {};
  const settings = input.settings;
  const form: Record<string, unknown> = {
    inline: false,
    showMessage: true,
    inlineMessage: false,
    labelPosition: storedForm.labelPosition ?? settings?.labelPosition ?? 'top',
    size: storedForm.size ?? settings?.size ?? 'default',
    labelWidth: storedForm.labelWidth ?? settings?.labelWidth ?? '',
    hideRequiredAsterisk: storedForm.hideRequiredAsterisk ?? settings?.hideRequiredAsterisk ?? false,
    ...storedForm,
  };
  const option: Record<string, unknown> = { ...stored, form };
  option.submitBtn = {
    ...(isRecord(stored.submitBtn) ? stored.submitBtn : {}),
    show: false,
  };
  option.resetBtn = {
    ...(isRecord(stored.resetBtn) ? stored.resetBtn : {}),
    show: false,
  };
  delete option.onSubmit;
  delete option.onReset;
  delete option.formData;
  delete option.injectEvent;
  delete option.submitFn;
  delete option.beforeSubmit;

  const pickScripts = (name: 'onSubmit' | 'onReset'): string[] => {
    const raw = stored[name];
    if (typeof raw === 'string' && raw.trim() !== '') return [raw];
    if (Array.isArray(raw)) {
      const scripts = raw.filter((item): item is string => typeof item === 'string' && item.trim() !== '');
      if (scripts.length > 0) return scripts;
    }
    const legacy = settings?.events?.[name];
    return typeof legacy === 'string' && legacy.trim() !== '' ? [legacy] : [];
  };

  return {
    option,
    events: {
      onSubmit: pickScripts('onSubmit'),
      onReset: pickScripts('onReset'),
    },
  };
}
