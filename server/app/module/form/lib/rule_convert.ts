import { ApiError } from '../../../lib/api_response.ts';
import {
  CHART_TYPE_RULES,
  MERMAID_DIAGRAM_RULES,
  buildControlHandle,
  isInvertibleOperator,
  negateOperator,
  oldConditionToNative,
  parseLegacyStyleString,
  wrapLegacyScriptToFnX,
} from './rule_common.ts';
import type { FormRuleNode } from './rule_common.ts';
import type { FieldRule, FormField, FormLayoutNode, SubFormField } from './schema.ts';

function cloneDefault(value: unknown): unknown {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function fieldRulesToValidate(rules: FieldRule[] | undefined): Array<Record<string, unknown>> {
  if (!rules || rules.length === 0) {
    return [];
  }
  const result: Array<Record<string, unknown>> = [];
  for (const rule of rules) {
    const message = rule.message ? { message: rule.message } : {};
    switch (rule.type) {
      case 'minLength':
        result.push({ mode: 'minLen', minLen: rule.value, adapter: true, ...message });
        break;
      case 'maxLength':
        result.push({ mode: 'maxLen', maxLen: rule.value, adapter: true, ...message });
        break;
      case 'pattern':
      case 'custom':
        result.push({ mode: 'pattern', pattern: rule.value, adapter: true, ...message });
        break;
      case 'len':
        result.push({ mode: 'len', len: rule.value, adapter: true, ...message });
        break;
      case 'min':
      case 'max':
        result.push({ mode: rule.type, [rule.type]: rule.value, adapter: true, ...message });
        break;
      case 'uppercase':
      case 'lowercase':
      case 'email':
      case 'url':
      case 'ip':
      case 'phone':
      case 'positive':
      case 'negative':
      case 'integer':
      case 'number':
        result.push({ mode: rule.type, [rule.type]: true, adapter: true, ...message });
        break;
      case 'float':
      case 'array':
      case 'string':
      case 'whitespace':
        result.push({ [rule.type]: rule.value, ...message });
        break;
      default:
        break;
    }
  }
  return result;
}

function legacyStyleObject(field: FormField): Record<string, unknown> | undefined {
  if (!field.style) {
    return undefined;
  }
  const style: Record<string, unknown> = {};
  if (field.style.style) {
    Object.assign(style, parseLegacyStyleString(field.style.style, `字段「${field.label}」`));
  }
  return Object.keys(style).length > 0 ? style : undefined;
}

function applyCommonFieldKeys(rule: FormRuleNode, field: FormField, props: Record<string, unknown>): void {
  if (field.required) {
    rule.$required = true;
  }
  if (field.defaultValue !== null && field.defaultValue !== undefined) {
    rule.value = cloneDefault(field.defaultValue);
  }
  if (field.placeholder) {
    props.placeholder = field.placeholder;
  }
  if (field.hidden) {
    props.lcHidden = true;
  }
  if (field.computed) {
    props.lcComputed = field.computed;
  }
  if (field.props && Object.keys(field.props).length > 0) {
    props.lcProps = { ...field.props };
  }
  const validate = fieldRulesToValidate(field.rules);
  if (validate.length > 0) {
    rule.validate = validate;
  }
  const style = legacyStyleObject(field);
  if (style) {
    rule.style = style;
  }
  if (field.style?.className) {
    rule.class = field.style.className;
  }
  if (field.style?.id) {
    rule.id = field.style.id;
  }
  if (field.events && Object.keys(field.events).length > 0) {
    const on: Record<string, string> = {};
    for (const [name, script] of Object.entries(field.events)) {
      if (typeof script === 'string' && script.trim() !== '') {
        on[name] = script.startsWith('$FNX:') ? script : wrapLegacyScriptToFnX(script);
      }
    }
    if (Object.keys(on).length > 0) {
      rule.on = on;
    }
  }
}

function optionsOf(field: FormField): Array<{ label: string; value: string }> {
  return field.options.map((option) => ({ label: option.label, value: option.value }));
}

function subFieldToRule(sub: SubFormField): FormRuleNode {
  const base: FormRuleNode = {
    type: '',
    _fc_drag_tag: '',
    field: sub.name,
    title: sub.label,
  };
  const optionFields =
    sub.type === 'radio' || sub.type === 'checkbox' || sub.type === 'select' || sub.type === 'multiSelect';
  if (sub.required) {
    base.$required = true;
  }
  const options = optionFields ? optionsOfSub(sub) : [];
  switch (sub.type) {
    case 'input':
      base.type = 'input';
      base._fc_drag_tag = 'input';
      break;
    case 'textarea':
      base.type = 'textarea';
      base._fc_drag_tag = 'textarea';
      break;
    case 'number':
      base.type = 'inputNumber';
      base._fc_drag_tag = 'inputNumber';
      break;
    case 'date':
      base.type = 'datePicker';
      base._fc_drag_tag = 'datePicker';
      base.props = { type: 'date', valueFormat: 'YYYY-MM-DD' };
      break;
    case 'datetime':
      base.type = 'datePicker';
      base._fc_drag_tag = 'datePicker';
      base.props = { type: 'datetime', format: 'YYYY-MM-DD HH:mm:ss', valueFormat: 'YYYY-MM-DD HH:mm:ss' };
      break;
    case 'radio':
      base.type = 'radio';
      base._fc_drag_tag = 'radio';
      base.options = options;
      break;
    case 'checkbox':
      base.type = 'checkbox';
      base._fc_drag_tag = 'checkbox';
      base.options = options;
      break;
    case 'select':
      base.type = 'select';
      base._fc_drag_tag = 'select';
      base.options = options;
      break;
    case 'multiSelect':
      base.type = 'select';
      base._fc_drag_tag = 'select';
      base.props = { multiple: true };
      base.options = options;
      break;
    case 'switch':
      base.type = 'switch';
      base._fc_drag_tag = 'switch';
      base.props = { activeValue: true, inactiveValue: false };
      break;
    default:
      throw new ApiError(400, `不支持的子表单子字段类型「${String(sub.type)}」`);
  }
  return base;
}

function optionsOfSub(sub: SubFormField): Array<{ label: string; value: string }> {
  return sub.options.map((option) => ({ label: option.label, value: option.value }));
}

function tableFormColumns(field: FormField): Array<Record<string, unknown>> {
  return (field.subFields ?? []).map((sub) => ({
    label: sub.label,
    ...(sub.required ? { required: true } : {}),
    rule: [subFieldToRule(sub)],
  }));
}

function fieldToRule(field: FormField): FormRuleNode {
  const props: Record<string, unknown> = {};
  const base: FormRuleNode = {
    type: '',
    _fc_drag_tag: '',
    field: field.name,
    title: field.label,
  };
  const withProps = (): void => {
    if (Object.keys(props).length > 0) {
      base.props = props;
    }
  };
  switch (field.type) {
    case 'input':
      base.type = 'input';
      base._fc_drag_tag = 'input';
      break;
    case 'textarea':
      base.type = 'textarea';
      base._fc_drag_tag = 'textarea';
      break;
    case 'password':
      base.type = 'input';
      base._fc_drag_tag = 'password';
      props.type = 'password';
      break;
    case 'number':
      base.type = 'inputNumber';
      base._fc_drag_tag = 'inputNumber';
      break;
    case 'rate':
      base.type = 'rate';
      base._fc_drag_tag = 'rate';
      break;
    case 'slider':
      base.type = 'slider';
      base._fc_drag_tag = 'slider';
      break;
    case 'colorPicker':
      base.type = 'colorPicker';
      base._fc_drag_tag = 'colorPicker';
      break;
    case 'date':
      base.type = 'datePicker';
      base._fc_drag_tag = 'datePicker';
      props.type = 'date';
      props.valueFormat = 'YYYY-MM-DD';
      break;
    case 'datetime':
      base.type = 'datePicker';
      base._fc_drag_tag = 'datePicker';
      props.type = 'datetime';
      props.format = 'YYYY-MM-DD HH:mm:ss';
      props.valueFormat = 'YYYY-MM-DD HH:mm:ss';
      break;
    case 'dateRange':
      base.type = 'datePicker';
      base._fc_drag_tag = 'dateRange';
      props.type = 'daterange';
      props.valueFormat = 'YYYY-MM-DD';
      break;
    case 'time':
      base.type = 'timePicker';
      base._fc_drag_tag = 'timePicker';
      props.format = 'HH:mm:ss';
      props.valueFormat = 'HH:mm:ss';
      break;
    case 'timeRange':
      base.type = 'timePicker';
      base._fc_drag_tag = 'timeRange';
      props.isRange = true;
      props.format = 'HH:mm:ss';
      props.valueFormat = 'HH:mm:ss';
      break;
    case 'radio':
    case 'checkbox':
    case 'select':
      base.type = field.type;
      base._fc_drag_tag = field.type;
      base.options = optionsOf(field);
      break;
    case 'multiSelect':
      base.type = 'select';
      base._fc_drag_tag = 'select';
      props.multiple = true;
      base.options = optionsOf(field);
      break;
    case 'cascader':
      base.type = 'cascader';
      base._fc_drag_tag = 'cascader';
      props.options = optionsOf(field);
      break;
    case 'upload':
      base.type = 'upload';
      base._fc_drag_tag = 'upload';
      props.action = '/api/files/upload';
      props.multiple = true;
      break;
    case 'transfer':
      base.type = 'elTransfer';
      base._fc_drag_tag = 'elTransfer';
      props.data = field.options.map((option) => ({ key: option.value, label: option.label }));
      break;
    case 'tree':
      base.type = 'tree';
      base._fc_drag_tag = 'tree';
      props.nodeKey = 'value';
      props.props = { label: 'label' };
      props.data = field.options.map((option) => ({ value: option.value, label: option.label }));
      break;
    case 'treeSelect':
      base.type = 'elTreeSelect';
      base._fc_drag_tag = 'elTreeSelect';
      props.nodeKey = 'value';
      props.props = { label: 'label' };
      props.data = field.options.map((option) => ({ value: option.value, label: option.label }));
      break;
    case 'richText':
      base.type = 'fcEditor';
      base._fc_drag_tag = 'fcEditor';
      break;
    case 'signaturePad':
      base.type = 'signaturePad';
      base._fc_drag_tag = 'signaturePad';
      break;
    case 'switch':
      base.type = 'switch';
      base._fc_drag_tag = 'switch';
      props.activeValue = true;
      props.inactiveValue = false;
      break;
    case 'userSelect':
      base.type = 'lcUserSelect';
      base._fc_drag_tag = 'lcUserSelect';
      break;
    case 'deptSelect':
      base.type = 'lcDeptSelect';
      base._fc_drag_tag = 'lcDeptSelect';
      break;
    case 'userPicker':
    case 'deptPicker': {
      const isUser = field.type === 'userPicker';
      base.type = isUser ? 'lcUserPicker' : 'lcDeptPicker';
      base._fc_drag_tag = base.type;
      props.multiple = field.multiple === true;
      if (field.carryOver && field.carryOver.length > 0) {
        props.carryOver = field.carryOver.map((mapping) => ({ ...mapping }));
      }
      break;
    }
    case 'rolePicker':
      base.type = 'lcRolePicker';
      base._fc_drag_tag = 'lcRolePicker';
      props.multiple = true;
      if (field.carryOver && field.carryOver.length > 0) {
        props.carryOver = field.carryOver.map((mapping) => ({ ...mapping }));
      }
      break;
    case 'relation':
      base.type = 'lcRelation';
      base._fc_drag_tag = 'lcRelation';
      props.targetFormId = field.targetFormId;
      break;
    case 'serial':
      base.type = 'lcSerial';
      base._fc_drag_tag = 'lcSerial';
      props.serialPrefix = field.serialPrefix ?? '';
      break;
    case 'hidden':
      base.type = 'lcHidden';
      base._fc_drag_tag = 'lcHidden';
      break;
    case 'subform':
      base.type = 'group';
      base._fc_drag_tag = 'group';
      props.rule = (field.subFields ?? []).map((sub) => subFieldToRule(sub));
      break;
    case 'mention':
      base.type = 'lcMention';
      base._fc_drag_tag = 'lcMention';
      if (field.options.length > 0) {
        base.options = optionsOf(field);
      }
      props.prefix = '@';
      break;
    case 'segmented':
      base.type = 'lcSegmented';
      base._fc_drag_tag = 'lcSegmented';
      base.options = optionsOf(field);
      break;
    case 'autoId':
      base.type = 'lcId';
      base._fc_drag_tag = 'lcId';
      props.serialPrefix = field.serialPrefix ?? '';
      break;
    case 'city':
      base.type = 'lcCity';
      base._fc_drag_tag = 'lcCity';
      break;
    case 'tdtMap':
      base.type = 'lcTdtMap';
      base._fc_drag_tag = 'lcTdtMap';
      break;
    case 'dataTable':
    case 'vxeTable': {
      const isVxe = field.type === 'vxeTable';
      base.type = isVxe ? 'lcVxeDataTable' : 'lcDataTable';
      base._fc_drag_tag = base.type;
      props.tableConfig = cloneDefault(field.tableConfig);
      break;
    }
    case 'dataSelect':
      base.type = 'lcDataSelect';
      base._fc_drag_tag = 'lcDataSelect';
      props.multiple = field.multiple === true;
      base.options = optionsOf(field);
      break;
    case 'tableForm':
    case 'tableFormPro': {
      const config = field.rowConfig ?? { minRows: 0, maxRows: null, showRowNumber: true, copyable: false };
      base.type = 'tableForm';
      base._fc_drag_tag = 'tableForm';
      props.min = config.minRows;
      props.max = config.maxRows ?? 0;
      props.addable = true;
      props.deletable = true;
      props.showIndex = config.showRowNumber;
      props.filterEmptyColumn = false;
      props.copyable = config.copyable;
      props.columns = tableFormColumns(field);
      break;
    }
    case 'nestedTableForm':
    case 'nestedSubTableForm':
    case 'infiniteTableForm': {
      base.type =
        field.type === 'nestedTableForm'
          ? 'lcNestedTableForm'
          : field.type === 'nestedSubTableForm'
            ? 'lcNestedSubTableForm'
            : 'lcInfiniteTableForm';
      base._fc_drag_tag = base.type;
      props.subFields = (field.subFields ?? []).map((sub) => ({
        ...sub,
        options: sub.options.map((option) => ({ ...option })),
      }));
      props.rowConfig = { ...(field.rowConfig ?? { minRows: 0, maxRows: null, showRowNumber: true, copyable: false }) };
      if (field.type !== 'infiniteTableForm') {
        props.nestedSubFields = (field.nestedSubFields ?? []).map((sub) => ({
          ...sub,
          options: sub.options.map((option) => ({ ...option })),
        }));
      }
      break;
    }
    default:
      throw new ApiError(400, `不支持的字段类型「${String(field.type)}」`);
  }
  applyCommonFieldKeys(base, field, props);
  withProps();
  return base;
}

function fieldNodeToRule(
  node: Extract<FormLayoutNode, { type: 'field' }>,
  fieldMap: Map<string, FormField>,
  fieldRules: Map<string, FormRuleNode>,
): FormRuleNode | null {
  const field = fieldMap.get(node.name);
  if (!field) {
    return null;
  }
  const rule = fieldToRule(field);
  fieldRules.set(field.name, rule);
  return rule;
}

function nodeToRule(
  node: FormLayoutNode,
  fieldMap: Map<string, FormField>,
  fieldRules: Map<string, FormRuleNode>,
): FormRuleNode | null {
  switch (node.type) {
    case 'field':
      return fieldNodeToRule(node, fieldMap, fieldRules);
    case 'group': {
      const rule: FormRuleNode = {
        type: 'subForm',
        _fc_drag_tag: 'subForm',
        props: {
          rule: node.children
            .map((child) => nodeToRule(child, fieldMap, fieldRules))
            .filter((rule): rule is FormRuleNode => Boolean(rule)),
        },
      };
      if (node.title) {
        rule.title = node.title;
      }
      return rule;
    }
    case 'grid': {
      const span = Math.max(1, Math.floor(24 / node.cols));
      return {
        type: 'fcRow',
        _fc_drag_tag: 'fcRow',
        children: node.cells.map((cell) => ({
          type: 'col',
          _fc_drag_tag: 'col',
          props: { span },
          children: cell
            .map((child) => nodeToRule(child, fieldMap, fieldRules))
            .filter((rule): rule is FormRuleNode => Boolean(rule)),
        })),
      };
    }
    case 'tabs':
      return {
        type: 'elTabs',
        _fc_drag_tag: 'elTabs',
        children: node.tabs.map((tab) => ({
          type: 'elTabPane',
          _fc_drag_tag: 'elTabPane',
          props: { label: tab.label },
          children: tab.children
            .map((child) => nodeToRule(child, fieldMap, fieldRules))
            .filter((rule): rule is FormRuleNode => Boolean(rule)),
        })),
      };
    case 'collapse':
      return {
        type: 'elCollapse',
        _fc_drag_tag: 'elCollapse',
        children: node.items.map((item) => ({
          type: 'elCollapseItem',
          _fc_drag_tag: 'elCollapseItem',
          props: { title: item.title },
          children: item.children
            .map((child) => nodeToRule(child, fieldMap, fieldRules))
            .filter((rule): rule is FormRuleNode => Boolean(rule)),
        })),
      };
    case 'table': {
      const row = Math.ceil(node.cells.length / node.cols);
      return {
        type: 'fcTable',
        _fc_drag_tag: 'fcTable',
        props: { rule: { row, col: node.cols } },
        children: node.cells
          .map((cell, index): FormRuleNode | null => {
            const rule = nodeToRule(cell, fieldMap, fieldRules);
            if (!rule) {
              return null;
            }
            return {
              ...rule,
              slot: `${Math.floor(index / node.cols) + 1}:${(index % node.cols) + 1}`,
            };
          })
          .filter((rule): rule is FormRuleNode => Boolean(rule)),
      };
    }
    case 'steps':
      return {
        type: 'lcStepForm',
        _fc_drag_tag: 'lcStepForm',
        children: node.steps.map((step) => ({
          type: 'lcStep',
          _fc_drag_tag: 'lcStep',
          title: step.title,
          props: { title: step.title },
          children: step.children
            .map((child) => nodeToRule(child, fieldMap, fieldRules))
            .filter((rule): rule is FormRuleNode => Boolean(rule)),
        })),
      };
    case 'dialog':
      return {
        type: 'lcDialog',
        _fc_drag_tag: 'lcDialog',
        title: node.title || '弹窗',
        children: node.children
          .map((child) => nodeToRule(child, fieldMap, fieldRules))
          .filter((rule): rule is FormRuleNode => Boolean(rule)),
      };
    case 'drawer':
      return {
        type: 'lcDrawer',
        _fc_drag_tag: 'lcDrawer',
        title: node.title || '抽屉',
        children: node.children
          .map((child) => nodeToRule(child, fieldMap, fieldRules))
          .filter((rule): rule is FormRuleNode => Boolean(rule)),
      };
    case 'flex':
      return {
        type: 'lcFlex',
        _fc_drag_tag: 'lcFlex',
        props: {
          direction: node.direction,
          justify: node.justify,
          align: node.align,
          wrap: node.wrap,
          gap: node.gap,
        },
        children: node.children
          .map((child) => nodeToRule(child, fieldMap, fieldRules))
          .filter((rule): rule is FormRuleNode => Boolean(rule)),
      };
    case 'flex2':
      return {
        type: 'lcFlex2',
        _fc_drag_tag: 'lcFlex2',
        props: { cols: node.cols, gap: node.gap },
        children: node.children
          .map((child) => nodeToRule(child, fieldMap, fieldRules))
          .filter((rule): rule is FormRuleNode => Boolean(rule)),
      };
    case 'cell':
      return {
        type: 'lcCell',
        _fc_drag_tag: 'lcCell',
        props: { span: node.span },
        children: node.children
          .map((child) => nodeToRule(child, fieldMap, fieldRules))
          .filter((rule): rule is FormRuleNode => Boolean(rule)),
      };
    case 'inlineForm':
      return {
        type: 'lcInlineForm',
        _fc_drag_tag: 'lcInlineForm',
        props: { gap: node.gap },
        children: node.children
          .map((child) => nodeToRule(child, fieldMap, fieldRules))
          .filter((rule): rule is FormRuleNode => Boolean(rule)),
      };
    case 'space':
      return {
        type: 'div',
        _fc_drag_tag: 'space',
        native: true,
        style: { height: `${node.size}px` },
      };
    case 'text':
      return {
        type: 'div',
        _fc_drag_tag: 'text',
        native: true,
        children: [node.content],
      };
    case 'title':
      return {
        type: 'fcTitle',
        _fc_drag_tag: 'fcTitle',
        props: { title: node.content, size: node.level },
      };
    case 'divider':
      return {
        type: 'elDivider',
        _fc_drag_tag: 'elDivider',
        children: node.content ? [node.content] : [],
      };
    case 'alert':
      return {
        type: 'elAlert',
        _fc_drag_tag: 'elAlert',
        props: {
          title: node.title,
          description: node.description,
          type: node.alertType,
          effect: 'light',
          closable: false,
        },
      };
    case 'html':
      return {
        type: 'html',
        _fc_drag_tag: 'html',
        native: true,
        attrs: { innerHTML: node.content },
        children: [node.content],
      };
    case 'tag':
      return {
        type: 'elTag',
        _fc_drag_tag: 'elTag',
        props: { type: node.tagType },
        children: [node.content],
      };
    case 'image':
      return {
        type: 'elImage',
        _fc_drag_tag: 'elImage',
        props: { src: node.src, alt: node.alt },
        style: { width: `${node.width}px` },
      };
    case 'auxButton':
      return {
        type: 'elButton',
        _fc_drag_tag: 'elButton',
        ...(node.buttonStyle === 'default' ? {} : { props: { type: node.buttonStyle } }),
        ...(node.events?.click
          ? {
              on: {
                click: node.events.click.startsWith('$FNX:')
                  ? node.events.click
                  : wrapLegacyScriptToFnX(node.events.click),
              },
            }
          : {}),
        children: [node.label],
      };
    case 'auxButtonGroup':
      return {
        type: 'elButtonGroup',
        _fc_drag_tag: 'elButtonGroup',
        children: node.buttons.map((button) => ({
          type: 'elButton',
          _fc_drag_tag: 'elButton',
          ...(button.buttonStyle === 'default' ? {} : { props: { type: button.buttonStyle } }),
          ...(button.events?.click
            ? {
                on: {
                  click: button.events.click.startsWith('$FNX:')
                    ? button.events.click
                    : wrapLegacyScriptToFnX(button.events.click),
                },
              }
            : {}),
          children: [button.label],
        })),
      };
    case 'button': {
      const props: Record<string, unknown> = {};
      if (typeof node.action === 'string' && node.action !== '') {
        props.action = node.action;
      } else if (typeof node.key === 'string' && node.key !== '') {
        props.key = node.key;
      } else {
        props.buttonId = node.buttonId;
      }
      props.label = node.label;
      props.icon = node.icon;
      props.buttonStyle = node.buttonStyle;
      props.position = node.position;
      const rule: FormRuleNode = {
        type: 'lcButton',
        _fc_drag_tag: 'lcButton',
        props,
      };
      if (node.events?.click) {
        rule.on = {
          click: node.events.click.startsWith('$FNX:') ? node.events.click : wrapLegacyScriptToFnX(node.events.click),
        };
      }
      return rule;
    }
    case 'approvalRecord':
      return {
        type: 'lcApprovalRecord',
        _fc_drag_tag: 'lcApprovalRecord',
        props: { title: node.title },
      };
    case 'value':
      return {
        type: 'lcValue',
        _fc_drag_tag: 'lcValue',
        props: { label: node.label, target: node.target },
      };
    case 'chart': {
      const type = CHART_TYPE_RULES[node.chartType];
      return {
        type,
        _fc_drag_tag: type,
        props: {
          title: node.title,
          height: node.height,
          showLegend: node.showLegend,
          showLabel: node.showLabel,
          smooth: node.smooth,
          doughnut: node.doughnut,
          chartData: JSON.stringify(node.data),
        },
      };
    }
    case 'mermaid': {
      const type = MERMAID_DIAGRAM_RULES[node.diagramType];
      return {
        type,
        _fc_drag_tag: type,
        props: {
          title: node.title,
          content: node.content,
          mermaidConfig: JSON.stringify(node.config),
          theme: node.theme,
        },
      };
    }
    case 'statistic':
      return {
        type: 'lcStatistic',
        _fc_drag_tag: 'lcStatistic',
        props: {
          title: node.title,
          value: node.value,
          precision: node.precision,
          prefix: node.prefix,
          suffix: node.suffix,
        },
      };
    case 'link':
      return {
        type: 'lcLink',
        _fc_drag_tag: 'lcLink',
        props: {
          content: node.content,
          href: node.href,
          linkType: node.linkType,
          underline: node.underline,
        },
      };
    case 'tooltip':
      return {
        type: 'lcTooltip',
        _fc_drag_tag: 'lcTooltip',
        props: {
          content: node.content,
          text: node.text,
          placement: node.placement,
          effect: node.effect,
        },
      };
    case 'watermark':
      return {
        type: 'lcWatermark',
        _fc_drag_tag: 'lcWatermark',
        props: {
          content: node.content,
          fontSize: node.fontSize,
          opacity: node.opacity,
          rotate: node.rotate,
          gap: node.gap,
          height: node.height,
        },
      };
    case 'avatar':
      return {
        type: 'lcAvatar',
        _fc_drag_tag: 'lcAvatar',
        props: { src: node.src, text: node.text, shape: node.shape, size: node.size },
      };
    case 'descriptions':
      return {
        type: 'lcDescriptions',
        _fc_drag_tag: 'lcDescriptions',
        props: {
          title: node.title,
          columns: node.columns,
          border: node.border,
          descriptionsItems: JSON.stringify(node.items),
        },
      };
    case 'paragraph':
      return {
        type: 'lcParagraph',
        _fc_drag_tag: 'lcParagraph',
        props: { content: node.content, align: node.align },
      };
    case 'markdown':
      return {
        type: 'lcMarkdown',
        _fc_drag_tag: 'lcMarkdown',
        props: { title: node.title, content: node.content },
      };
    case 'barcode':
      return {
        type: 'lcBarcode',
        _fc_drag_tag: 'lcBarcode',
        props: {
          content: node.content,
          format: node.format,
          width: node.width,
          height: node.height,
          showText: node.showText,
        },
      };
    case 'qrcode':
      return {
        type: 'lcQrcode',
        _fc_drag_tag: 'lcQrcode',
        props: { content: node.content, size: node.size, level: node.level },
      };
    case 'audio':
      return {
        type: 'lcAudio',
        _fc_drag_tag: 'lcAudio',
        props: { title: node.title, src: node.src, autoplay: node.autoplay, loop: node.loop },
      };
    case 'video':
      return {
        type: 'lcVideo',
        _fc_drag_tag: 'lcVideo',
        props: {
          title: node.title,
          src: node.src,
          poster: node.poster,
          width: node.width,
          height: node.height,
          controls: node.controls,
          autoplay: node.autoplay,
          muted: node.muted,
          loop: node.loop,
        },
      };
    case 'iframe':
      return {
        type: 'lcIframe',
        _fc_drag_tag: 'lcIframe',
        props: {
          title: node.title,
          src: node.src,
          height: node.height,
          allowFullscreen: node.allowFullscreen,
        },
      };
    case 'dropdown':
      return {
        type: 'lcDropdown',
        _fc_drag_tag: 'lcDropdown',
        props: {
          label: node.label,
          trigger: node.trigger,
          buttonStyle: node.buttonStyle,
          dropdownItems: JSON.stringify(
            node.items.map((item) => ({
              label: item.label,
              value: item.value,
              disabled: item.disabled,
              ...(item.events?.click
                ? {
                    events: {
                      click: item.events.click.startsWith('$FNX:')
                        ? item.events.click
                        : wrapLegacyScriptToFnX(item.events.click),
                    },
                  }
                : {}),
            })),
          ),
        },
      };
    case 'chineseAmount':
      return {
        type: 'lcChineseAmount',
        _fc_drag_tag: 'lcChineseAmount',
        props: { title: node.title, source: node.source, amount: node.amount },
      };
    case 'duration':
      return {
        type: 'lcDuration',
        _fc_drag_tag: 'lcDuration',
        props: { title: node.title, source: node.source, seconds: node.seconds },
      };
    default:
      return null;
  }
}

function attachLegacyControls(fields: FormField[], fieldRules: Map<string, FormRuleNode>): void {
  const pushControl = (controllingField: string, entry: Record<string, unknown>): void => {
    const rule = fieldRules.get(controllingField);
    if (!rule) {
      return;
    }
    const list = Array.isArray(rule.control) ? [...(rule.control as Array<Record<string, unknown>>)] : [];
    list.push(entry);
    rule.control = list;
  };

  for (const field of fields) {
    if (!field.control) {
      continue;
    }
    for (const key of ['show', 'disable'] as const) {
      const group = field.control[key];
      if (!group || group.conditions.length === 0) {
        continue;
      }
      const conditions = group.conditions;
      const logic = group.logic;
      const first = conditions[0];
      if (key === 'show') {
        if (logic === 'and' && conditions.length > 1) {
          pushControl(first.field, {
            rule: [field.name],
            method: 'display',
            handle: buildControlHandle('show', 'and', conditions),
          });
        } else {
          for (const condition of conditions) {
            if (!fieldRules.has(condition.field)) {
              continue;
            }
            const native = oldConditionToNative(condition);
            pushControl(condition.field, {
              rule: [field.name],
              ...native,
              method: 'display',
            });
          }
        }
        continue;
      }
      // disable：原生 method=disabled 语义为 !valid 时禁用，单项可反转条件；复杂组用 handle 返回取反结果
      if (logic === 'and' && conditions.length > 1) {
        pushControl(first.field, {
          rule: [field.name],
          method: 'disabled',
          handle: buildControlHandle('disable', 'and', conditions),
        });
        continue;
      }
      if (conditions.length === 1) {
        const condition = conditions[0];
        if (!fieldRules.has(condition.field)) {
          continue;
        }
        if (isInvertibleOperator(condition.operator) && negateOperator(condition.operator)) {
          const native = oldConditionToNative(condition, true);
          pushControl(condition.field, {
            rule: [field.name],
            ...native,
            method: 'disabled',
          });
        } else {
          pushControl(condition.field, {
            rule: [field.name],
            method: 'disabled',
            handle: buildControlHandle('disable', logic, conditions),
          });
        }
        continue;
      }
      if (
        conditions.every((condition) => isInvertibleOperator(condition.operator) && fieldRules.has(condition.field))
      ) {
        for (const condition of conditions) {
          const native = oldConditionToNative(condition, true);
          pushControl(condition.field, {
            rule: [field.name],
            ...native,
            method: 'disabled',
          });
        }
      } else {
        pushControl(first.field, {
          rule: [field.name],
          method: 'disabled',
          handle: buildControlHandle('disable', logic, conditions),
        });
      }
    }
  }
}

/** 旧 fields/layout → v3 规范 rule JSON（合并分组/表格/展示/按钮/子表单等全部映射；幂等可往返） */
export function convertSchemaToRule(fields: FormField[], layout: FormLayoutNode[]): FormRuleNode[] {
  const fieldMap = new Map(fields.map((field) => [field.name, field]));
  const fieldRules = new Map<string, FormRuleNode>();
  const rules = layout
    .map((node) => nodeToRule(node, fieldMap, fieldRules))
    .filter((rule): rule is FormRuleNode => Boolean(rule));
  attachLegacyControls(fields, fieldRules);
  return rules;
}
