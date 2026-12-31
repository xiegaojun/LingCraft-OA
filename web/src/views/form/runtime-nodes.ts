import { computed, defineComponent, h, inject, provide, ref, type Component, type VNode } from 'vue';
import { ElButton, ElCard, ElDialog, ElDrawer, ElStep, ElSteps } from 'element-plus';
import ApprovalRecordPanel from './ApprovalRecordPanel.vue';
import MenuIcon from '@/components/MenuIcon.vue';
import type { FormChartLayoutNode, FormDisplayLayoutNode, FormField, FormMermaidLayoutNode } from '@/types/api';
import { cityCodeName } from './china-area';
import {
  CHART_COMPONENT_NAMES,
  CHART_TYPES,
  MERMAID_COMPONENT_NAMES,
  MERMAID_DIAGRAM_TYPES,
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
import {
  DISPLAY_NODE_NAMES,
  DISPLAY_NODE_KINDS,
  normalizeDisplayRuleNode,
  type DisplayNodeKind,
} from './display-config';
import { resolveButtonDisplay } from './form-buttons';
import { RUNTIME_STEP_KEY, useFormRuntimeContext, type FormRuntimeContext } from './runtime-context';
import RuntimeChartNode from './RuntimeChartNode.vue';
import RuntimeDisplayNode from './RuntimeDisplayNode.vue';
import RuntimeFieldControl from './RuntimeFieldControl.vue';
import RuntimeMermaidNode from './RuntimeMermaidNode.vue';

/**
 * 表单运行时 @form-create/element-ui 自定义组件适配器（#59）：
 * - 业务/高级字段适配器（规则 type=lc* → 注入上下文的 RuntimeFieldControl）；
 * - 子表单（group）/ 表格表单族（tableForm / lcNestedTableForm / lcNestedSubTableForm / lcInfiniteTableForm）适配旧运行时组件；
 * - 展示/图表/Mermaid/审批记录/展示值/按钮业务组件与布局容器（lcFlex/lcFlex2/lcCell/lcInlineForm/
 *   lcSubFormCard/lcStepForm/lcStep/lcDialog/lcDrawer）适配。
 */

function num(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function ruleFieldName(formCreateInject: unknown): string {
  if (!isRecord(formCreateInject)) return '';
  const rule = formCreateInject.rule;
  return isRecord(rule) && typeof rule.field === 'string' ? rule.field : '';
}

/** 业务/高级字段适配器工厂：规则 type 为规则契约 lc* 类型 */
export function makeFieldAdapter(lcType: string): Component {
  return defineComponent({
    name: `LcRuntimeField_${lcType}`,
    inheritAttrs: false,
    props: {
      modelValue: { default: undefined },
      disabled: Boolean,
      formCreateInject: Object,
    },
    emits: ['update:modelValue'],
    setup(props, { attrs, emit }) {
      const fieldName = computed(() => ruleFieldName(props.formCreateInject));
      const testid = computed(() =>
        typeof attrs['data-testid'] === 'string' ? attrs['data-testid'] : `runtime-field-${fieldName.value}`,
      );
      const ruleProps = computed<Record<string, unknown>>(() => {
        const out: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(attrs)) {
          if (key === 'onChange' || key === 'onClick' || key === 'data-testid') continue;
          out[key] = value;
        }
        return out;
      });
      const changeHandler = (value: unknown): void => {
        emit('update:modelValue', value);
        const handler = attrs.onChange;
        if (typeof handler === 'function') {
          (handler as (next: unknown) => void)(value);
        }
      };
      const clickHandler = (event: MouseEvent): void => {
        const handler = attrs.onClick;
        if (typeof handler === 'function') {
          (handler as (ev: MouseEvent) => void)(event);
        }
      };
      return () =>
        h(RuntimeFieldControl as never, {
          type: lcType,
          fieldName: fieldName.value,
          modelValue: props.modelValue,
          disabled: props.disabled === true,
          testid: testid.value,
          ruleProps: ruleProps.value,
          clickHandler: attrs.onClick ? clickHandler : undefined,
          'onUpdate:modelValue': changeHandler,
        });
    },
  });
}

/** 子表单 / 表格表单族适配器：复用旧运行时组件，保持行数组 JSON 值格式、行增删/复制/逐行校验与 testid */
export function makeModelAdapter(name: string, component: Component, kind: 'subform' | 'tableform'): Component {
  return defineComponent({
    name: `LcRuntimeModel_${name}`,
    inheritAttrs: false,
    props: {
      modelValue: { default: undefined },
      disabled: Boolean,
      formCreateInject: Object,
    },
    emits: ['update:modelValue'],
    setup(props, { attrs, emit }) {
      const ctx = useFormRuntimeContext();
      const fieldName = computed(() => ruleFieldName(props.formCreateInject));
      const field = computed<FormField | undefined>(() => ctx.fields.value[fieldName.value]);
      const rows = computed<Array<Record<string, unknown>>>(() =>
        Array.isArray(props.modelValue) ? (props.modelValue as Array<Record<string, unknown>>) : [],
      );
      const updateRows = (next: Array<Record<string, unknown>>): void => {
        emit('update:modelValue', next);
        const handler = attrs.onChange;
        if (typeof handler === 'function') {
          (handler as (value: unknown) => void)(next);
        }
      };
      return () => {
        if (!field.value) return null;
        if (kind === 'subform') {
          return h(component as never, {
            field: field.value,
            rows: rows.value,
            'onUpdate:rows': updateRows,
          });
        }
        return h(component as never, {
          field: field.value,
          rows: rows.value,
          disabled: props.disabled === true || ctx.state.readOnly,
          testid: `runtime-tableform-${fieldName.value}`,
          'onUpdate:rows': updateRows,
        });
      };
    },
  });
}

/** 隐藏域业务组件（lcHidden）：不渲染界面，仅随表单收集/提交值 */
export const RuntimeHiddenField = defineComponent({
  name: 'LcRuntimeHiddenField',
  inheritAttrs: false,
  setup() {
    return () => null;
  },
});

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

export type ContainerKind = 'flex' | 'flex2' | 'cell' | 'inlineForm';

/** 布局容器适配器（children 由 form-create 渲染进默认插槽） */
export function makeContainerAdapter(kind: ContainerKind): Component {
  return defineComponent({
    name: `LcRuntimeContainer_${kind}`,
    inheritAttrs: false,
    props: { formCreateInject: Object },
    setup(_props, { attrs, slots }) {
      return (): VNode | null => {
        const children = slots.default?.();
        if (kind === 'flex') {
          const style: Record<string, string> = {
            display: 'flex',
            flexDirection: str(attrs.direction, 'row') === 'column' ? 'column' : 'row',
            justifyContent: FLEX_JUSTIFY_CSS[str(attrs.justify, 'start')] ?? 'flex-start',
            alignItems: FLEX_ALIGN_CSS[str(attrs.align, 'stretch')] ?? 'stretch',
            flexWrap: attrs.wrap === false ? 'nowrap' : 'wrap',
            gap: `${num(attrs.gap, 12)}px`,
          };
          return h('div', { class: 'runtime-flex', style, 'data-testid': 'runtime-flex' }, children);
        }
        if (kind === 'flex2') {
          const cols = Math.max(1, num(attrs.cols, 2));
          const gap = num(attrs.gap, 12);
          const style: Record<string, string> = {
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'flex-start',
            gap: `${gap}px`,
            '--lc-cols': String(cols),
            '--lc-gap': `${gap}px`,
          };
          return h('div', { class: 'runtime-flex2', style, 'data-testid': 'runtime-flex2' }, children);
        }
        if (kind === 'cell') {
          const span = Math.min(24, Math.max(1, num(attrs.span, 12)));
          const width = `${(span / 24) * 100}%`;
          return h(
            'div',
            {
              class: 'runtime-cell',
              style: { flex: `0 0 ${width}`, width, maxWidth: '100%', boxSizing: 'border-box', minWidth: '0' },
              'data-testid': 'runtime-cell',
            },
            children,
          );
        }
        const gap = num(attrs.gap, 12);
        return h(
          'div',
          {
            class: 'runtime-inline-form',
            style: { display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: `${gap}px` },
            'data-testid': 'runtime-inline-form',
          },
          children,
        );
      };
    },
  });
}

/** 分组容器（subForm）：卡片外观 + 子规则槽（子字段归主表单值收集） */
export const RuntimeSubFormCard = defineComponent({
  name: 'LcRuntimeSubFormCard',
  inheritAttrs: false,
  props: {
    formCreateInject: Object,
    title: { type: String, default: '' },
  },
  setup(props, { slots }) {
    return () =>
      h(
        ElCard,
        { shadow: 'never', class: 'runtime-group', 'data-testid': 'runtime-group' },
        {
          header: () => h('span', props.title || '分组'),
          default: () => slots.default?.(),
        },
      );
  },
});

/** 弹窗/抽屉容器适配器（append-to-body；非当前打开内容不挂载，与旧运行时一致） */
export function makePopupAdapter(kind: 'dialog' | 'drawer'): Component {
  return defineComponent({
    name: `LcRuntimePopup_${kind}`,
    inheritAttrs: false,
    props: {
      formCreateInject: Object,
      title: { type: String, default: '' },
    },
    setup(props, { slots }) {
      const visible = ref(false);
      return () => {
        const fallback = kind === 'dialog' ? '弹窗' : '抽屉';
        const title = props.title || fallback;
        const body = h(
          'div',
          {
            class: 'runtime-popup-body',
            'data-testid': kind === 'dialog' ? 'runtime-dialog-body' : 'runtime-drawer-body',
          },
          slots.default?.(),
        );
        const popup =
          kind === 'dialog'
            ? h(
                ElDialog as never,
                {
                  modelValue: visible.value,
                  'onUpdate:modelValue': (value: boolean) => {
                    visible.value = value;
                  },
                  title,
                  width: '680px',
                  appendToBody: true,
                  class: 'runtime-popup-dialog',
                },
                { default: () => body },
              )
            : h(
                ElDrawer as never,
                {
                  modelValue: visible.value,
                  'onUpdate:modelValue': (value: boolean) => {
                    visible.value = value;
                  },
                  title,
                  size: '480px',
                  appendToBody: true,
                },
                { default: () => body },
              );
        return h(
          'div',
          {
            class: kind === 'dialog' ? 'runtime-dialog-node' : 'runtime-drawer-node',
            'data-testid': kind === 'dialog' ? 'runtime-dialog-node' : 'runtime-drawer-node',
          },
          [
            h(
              ElButton as never,
              {
                type: 'primary',
                plain: true,
                'data-testid': kind === 'dialog' ? 'runtime-dialog-open' : 'runtime-drawer-open',
                onClick: () => {
                  visible.value = true;
                },
              },
              () => `打开${title}`,
            ),
            popup,
          ],
        );
      };
    },
  });
}

/** 分步表单容器：顶部步骤条 + 仅渲染当前步骤子规则（lcStep 按 activeIndex 挂载） + 上一步/下一步/提交 */
export const RuntimeStepForm = defineComponent({
  name: 'LcRuntimeStepForm',
  inheritAttrs: false,
  props: { formCreateInject: Object },
  setup(props, { slots }) {
    const ctx = useFormRuntimeContext();
    const activeIndex = ref(0);
    const validating = ref(false);
    provide(RUNTIME_STEP_KEY, { activeIndex });
    const titles = computed<string[]>(() => {
      const injectData = isRecord(props.formCreateInject) ? props.formCreateInject : {};
      const children = Array.isArray(injectData.children) ? (injectData.children as unknown[]) : [];
      return children.map((child, index) => {
        if (!isRecord(child)) return `步骤${index + 1}`;
        const childProps = isRecord(child.props) ? child.props : {};
        return str(childProps.title) || str(child.title) || `步骤${index + 1}`;
      });
    });
    async function goNext(): Promise<void> {
      if (validating.value) return;
      if (activeIndex.value >= titles.value.length - 1) return;
      validating.value = true;
      try {
        const valid = await ctx.validateCurrent();
        if (valid && activeIndex.value < titles.value.length - 1) {
          activeIndex.value += 1;
        }
      } finally {
        validating.value = false;
      }
    }
    return () => {
      const count = titles.value.length;
      const header = h(
        ElSteps as never,
        { active: activeIndex.value, finishStatus: 'success', alignCenter: true, class: 'runtime-steps-header' },
        () => titles.value.map((title, index) => h(ElStep as never, { key: index, title })),
      );
      const body = h(
        'div',
        { class: 'runtime-steps-body', 'data-testid': `runtime-step-body-${activeIndex.value}` },
        slots.default?.(),
      );
      const actions: VNode[] = [];
      if (activeIndex.value > 0) {
        actions.push(
          h(
            ElButton as never,
            {
              'data-testid': 'runtime-step-prev',
              onClick: () => {
                if (activeIndex.value > 0) activeIndex.value -= 1;
              },
            },
            () => '上一步',
          ),
        );
      }
      if (activeIndex.value < count - 1) {
        actions.push(
          h(
            ElButton as never,
            {
              type: 'primary',
              loading: validating.value,
              'data-testid': 'runtime-step-next',
              onClick: () => {
                void goNext();
              },
            },
            () => '下一步',
          ),
        );
      } else if (!ctx.state.readOnly) {
        actions.push(
          h(
            ElButton as never,
            {
              type: 'primary',
              'data-testid': 'runtime-step-submit',
              onClick: () => {
                void ctx.submitWithApproval();
              },
            },
            () => '提交',
          ),
        );
      }
      return h('div', { class: 'runtime-steps', 'data-testid': 'runtime-steps' }, [
        header,
        body,
        h('div', { class: 'runtime-steps-actions' }, actions),
      ]);
    };
  },
});

/** 步骤容器（lcStep）：仅当前步骤渲染子规则（保持旧运行时「下一步仅校验当前步骤字段」语义） */
export const RuntimeStepNode = defineComponent({
  name: 'LcRuntimeStepNode',
  inheritAttrs: false,
  props: {
    formCreateInject: Object,
    stepIndex: { type: Number, default: 0 },
  },
  setup(props, { slots }) {
    const stepContext = inject(RUNTIME_STEP_KEY, null);
    return () => {
      if (stepContext && stepContext.activeIndex.value !== props.stepIndex) {
        return null;
      }
      return slots.default?.() ?? null;
    };
  },
});

/** 标题节点（fcTitle） */
export const RuntimeTitleNode = defineComponent({
  name: 'LcRuntimeTitleNode',
  inheritAttrs: false,
  props: {
    formCreateInject: Object,
    title: { type: String, default: '' },
    size: { type: [String, Number], default: 3 },
    align: { type: String, default: '' },
  },
  setup(props) {
    return () => {
      const level = Math.min(6, Math.max(1, Number(props.size) || 3));
      return h(
        `h${level}`,
        {
          class: 'runtime-title',
          'data-testid': 'runtime-title',
          style: props.align ? { textAlign: props.align } : undefined,
        },
        props.title,
      );
    };
  },
});

/** 展示值节点（lcValue）：实时读取目标字段值（选项显示文本、省市区名称、数组以「、」连接） */
export const RuntimeValueNode = defineComponent({
  name: 'LcRuntimeValueNode',
  inheritAttrs: false,
  props: {
    formCreateInject: Object,
    label: { type: String, default: '' },
    target: { type: String, default: '' },
  },
  setup(props) {
    const ctx = useFormRuntimeContext();
    function formatValue(): string {
      if (!props.target) return '-';
      const field = ctx.fields.value[props.target];
      const value = ctx.state.values[props.target];
      if (value === undefined || value === null || value === '') return '-';
      const optionLabel = (raw: unknown): string => {
        if (!field || field.options.length === 0) return String(raw);
        const matched = field.options.find((option) => option.value === String(raw));
        return matched ? matched.label : String(raw);
      };
      if (field?.type === 'city' && Array.isArray(value)) {
        return value.length > 0 ? value.map((code) => cityCodeName(String(code))).join(' / ') : '-';
      }
      if (field?.type === 'tdtMap' && typeof value === 'object' && !Array.isArray(value)) {
        const point = value as Record<string, unknown>;
        return typeof point.lng === 'number' && typeof point.lat === 'number' ? `${point.lng}, ${point.lat}` : '-';
      }
      if (Array.isArray(value)) {
        if (value.length === 0) return '-';
        if (value.every((item) => typeof item === 'string' || typeof item === 'number')) {
          return value.map((item) => optionLabel(item)).join('、');
        }
        return `${value.length} 行`;
      }
      if (typeof value === 'boolean') return value ? '是' : '否';
      if (typeof value === 'object') return JSON.stringify(value);
      return optionLabel(value);
    }
    return () =>
      h('div', { class: 'runtime-value-node', 'data-testid': 'runtime-value' }, [
        h('span', { class: 'runtime-value-label' }, props.label || '展示值'),
        h('span', { class: 'runtime-value-content', 'data-testid': 'runtime-value-content' }, formatValue()),
      ]);
  },
});

/** 审批记录业务组件（lcApprovalRecord）：按当前记录上下文只读展示流程进度与审批历史 */
export const RuntimeApprovalNode = defineComponent({
  name: 'LcRuntimeApprovalNode',
  inheritAttrs: false,
  props: {
    formCreateInject: Object,
    title: { type: String, default: '' },
  },
  setup(props) {
    const ctx = useFormRuntimeContext();
    return () =>
      h(ApprovalRecordPanel as never, {
        formId: ctx.state.formId,
        recordId: ctx.state.recordId,
        flowInstanceId: ctx.state.flowInstanceId,
        refreshSeq: ctx.state.flowDetailRefreshSeq,
        title: props.title || '审批记录',
      });
  },
});

/** 按钮业务组件（lcButton，表单内联位置；formFooter 由表单底部动作区渲染） */
export const RuntimeButtonNode = defineComponent({
  name: 'LcRuntimeButtonNode',
  inheritAttrs: false,
  props: {
    formCreateInject: Object,
    buttonId: { type: [Number, null], default: null },
    action: { type: String, default: '' },
    buttonKey: { type: String, default: '' },
    label: { type: String, default: '' },
    icon: { type: String, default: '' },
    buttonStyle: { type: String, default: 'default' },
    position: { type: String, default: 'formInline' },
  },
  setup(props, { attrs }) {
    const ctx = useFormRuntimeContext();
    const display = computed(() =>
      resolveButtonDisplay(
        {
          buttonId: typeof props.buttonId === 'number' ? props.buttonId : 0,
          action: props.action || null,
          key: props.buttonKey || '',
          label: props.label,
          icon: props.icon,
          buttonStyle: props.buttonStyle as 'default',
        },
        ctx.buttons.value,
        ctx.buttonMenuId.value,
        ctx.hasButton,
        ctx.customButtonMenuIds.value,
      ),
    );
    async function handleClick(event: MouseEvent): Promise<void> {
      const current = display.value;
      if (current) {
        if (current.button) {
          // 旧按钮目录引用：标准按钮走内置语义，自定义按钮执行按钮定义脚本
          if (current.custom) {
            if (current.script && current.script.trim()) {
              await ctx.runScript(current.script, `按钮「${current.label}」`);
            }
          } else {
            await ctx.runStandardAction(current.action, current.label);
          }
        } else if (!current.key) {
          // 内联标准动作按钮
          await ctx.runStandardAction(current.action, current.label);
        }
      }
      // 内联自定义按钮点击脚本（rule on.click）与节点附加点击事件统一经适配层执行
      const handler = attrs.onClick;
      if (typeof handler === 'function') {
        (handler as (ev: MouseEvent) => void)(event);
      }
    }
    return () => {
      if (props.position === 'formFooter') return null;
      const current = display.value;
      if (!current || ctx.state.readOnly) return null;
      if (ctx.state.hideFlowSubmit && current.action === 'submit') return null;
      const children: Array<VNode | string> = [];
      if (current.icon) {
        children.push(h(MenuIcon as never, { icon: current.icon, iconType: 'element', class: 'runtime-button-icon' }));
      }
      children.push(h('span', current.label));
      return h(
        ElButton as never,
        {
          type: current.buttonStyle === 'default' ? undefined : current.buttonStyle,
          class: 'runtime-layout-button',
          'data-testid': `runtime-button-${current.testId}`,
          'data-button-id': props.buttonId ?? 0,
          onClick: (event: MouseEvent) => {
            void handleClick(event);
          },
        },
        () => children,
      );
    };
  },
});

/** 展示节点适配器（lcStatistic/lcLink/...）：规则 props 规范化后交给 RuntimeDisplayNode */
export function makeDisplayAdapter(kind: DisplayNodeKind): Component {
  return defineComponent({
    name: `LcRuntimeDisplay_${kind}`,
    inheritAttrs: false,
    props: { formCreateInject: Object },
    setup(_props, { attrs }) {
      const ctx = useFormRuntimeContext();
      const node = computed<FormDisplayLayoutNode | null>(() => {
        try {
          return normalizeDisplayRuleNode(kind, { ...attrs });
        } catch {
          return null;
        }
      });
      return () => {
        if (!node.value) return null;
        return h(RuntimeDisplayNode as never, {
          node: node.value,
          values: ctx.state.values,
          scriptRunner: (script: string, label: string) => ctx.runScript(script, label),
        });
      };
    },
  });
}

/** 图表节点适配器（lcLineChart/...）：解析 chartData JSON → RuntimeChartNode */
export function makeChartAdapter(chartType: ChartType): Component {
  return defineComponent({
    name: `LcRuntimeChart_${chartType}`,
    inheritAttrs: false,
    props: { formCreateInject: Object },
    setup(_props, { attrs }) {
      const node = computed<FormChartLayoutNode | null>(() => {
        try {
          const rawData = attrs.chartData ?? attrs.data;
          const parsed = typeof rawData === 'string' ? (JSON.parse(rawData) as unknown) : rawData;
          return {
            type: 'chart',
            chartType,
            title: normalizeChartTitle(attrs.title),
            height: normalizeChartHeight(attrs.height),
            showLegend: normalizeChartFlag(attrs.showLegend, true, '显示图例'),
            showLabel: normalizeChartFlag(attrs.showLabel, false, '显示标签'),
            smooth: normalizeChartFlag(attrs.smooth, true, '平滑曲线'),
            doughnut: normalizeChartFlag(attrs.doughnut, false, '环形图'),
            data: normalizeChartData(chartType, parsed, '图表数据'),
          };
        } catch {
          return null;
        }
      });
      return () => (node.value ? h(RuntimeChartNode as never, { node: node.value }) : null);
    },
  });
}

/** Mermaid 节点适配器（lcFlowDiagram/...）：解析配置 → RuntimeMermaidNode */
export function makeMermaidAdapter(diagramType: MermaidDiagramType): Component {
  return defineComponent({
    name: `LcRuntimeMermaid_${diagramType}`,
    inheritAttrs: false,
    props: { formCreateInject: Object },
    setup(_props, { attrs }) {
      const node = computed<FormMermaidLayoutNode | null>(() => {
        try {
          const rawConfig = attrs.mermaidConfig ?? attrs.config;
          const parsedConfig = typeof rawConfig === 'string' ? (JSON.parse(rawConfig || '{}') as unknown) : rawConfig;
          return {
            type: 'mermaid',
            diagramType,
            title: normalizeMermaidTitle(attrs.title),
            content: typeof attrs.content === 'string' ? attrs.content : '',
            config: normalizeMermaidConfig(parsedConfig, 'Mermaid 图表配置'),
            theme: normalizeMermaidTheme(attrs.theme ?? 'auto', 'Mermaid 图表主题'),
          };
        } catch {
          return null;
        }
      });
      return () => (node.value ? h(RuntimeMermaidNode as never, { node: node.value }) : null);
    },
  });
}

export const LC_FIELD_ADAPTER_TYPES = [
  'lcRelation',
  'lcUserPicker',
  'lcDeptPicker',
  'lcRolePicker',
  'lcMention',
  'lcSegmented',
  'lcSerial',
  'lcId',
  'lcCity',
  'lcTdtMap',
  'lcDataSelect',
  'lcDataTable',
  'lcVxeDataTable',
];

export const CHART_ADAPTERS: Array<[ChartType, string]> = CHART_TYPES.map((chartType) => [
  chartType,
  CHART_COMPONENT_NAMES[chartType],
]);

export const MERMAID_ADAPTERS: Array<[MermaidDiagramType, string]> = MERMAID_DIAGRAM_TYPES.map((diagramType) => [
  diagramType,
  MERMAID_COMPONENT_NAMES[diagramType],
]);

export const DISPLAY_ADAPTERS: Array<[DisplayNodeKind, string]> = DISPLAY_NODE_KINDS.map((kind) => [
  kind,
  DISPLAY_NODE_NAMES[kind],
]);

export type { FormRuntimeContext };
