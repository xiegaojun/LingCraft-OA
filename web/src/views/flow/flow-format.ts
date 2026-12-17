import type { ConditionOperator, FormField, FormFieldType } from '@/types/api';

/** 流程中心业务数据只读展示：按字段类型格式化记录值（与表单/视图展示规则一致） */

function optionLabelOf(field: FormField, raw: unknown): string {
  const text = String(raw);
  const option = field.options.find((item) => item.value === text);
  return option ? option.label : text;
}

/** 取只读展示文本：选项取显示文本、开关为是/否、多选以顿号连接、业务组件取回显名称/标题 */
export function formatFlowFieldValue(field: FormField, record: Record<string, unknown>): string {
  const raw = record[field.name];
  if (raw === null || raw === undefined || raw === '') {
    return '—';
  }
  switch (field.type) {
    case 'radio':
    case 'select':
      return optionLabelOf(field, raw);
    case 'checkbox':
    case 'multiSelect': {
      if (!Array.isArray(raw)) {
        return String(raw);
      }
      return raw.length === 0 ? '—' : raw.map((item) => optionLabelOf(field, item)).join('、');
    }
    case 'switch':
      return raw === true || raw === 1 || raw === '1' || raw === 'true' ? '是' : '否';
    case 'userSelect':
    case 'deptSelect': {
      const display = record[`${field.name}Name`];
      return typeof display === 'string' && display !== '' ? display : `#${String(raw)}`;
    }
    case 'relation': {
      const title = record[`${field.name}Title`];
      return typeof title === 'string' && title !== '' ? title : `记录 #${String(raw)}`;
    }
    default:
      if (Array.isArray(raw)) {
        return raw.length === 0 ? '—' : raw.map((item) => String(item)).join('、');
      }
      if (typeof raw === 'boolean') {
        return raw ? '是' : '否';
      }
      return String(raw);
  }
}

/** 审批动作文案 */
export function flowActionLabel(action: string): string {
  switch (action) {
    case 'approve':
      return '同意';
    case 'reject':
      return '驳回';
    case 'transfer':
      return '转交';
    case 'withdraw':
      return '撤回';
    default:
      return action;
  }
}

/** 审批历史动作展示文案：驳回附退回目标节点、转交附接收人 */
export function flowHistoryActionText(item: {
  action: string;
  targetNodeName?: string | null;
  targetUserName?: string | null;
}): string {
  const base = flowActionLabel(item.action);
  if (item.action === 'reject' && item.targetNodeName) {
    return `${base} → ${item.targetNodeName}`;
  }
  if (item.action === 'transfer' && item.targetUserName) {
    return `${base} → ${item.targetUserName}`;
  }
  return base;
}

/** 流程实例状态文案 */
export function flowStatusLabel(status: string): string {
  switch (status) {
    case 'running':
      return '审批中';
    case 'approved':
      return '已通过';
    case 'rejected':
      return '已驳回';
    case 'withdrawn':
      return '已撤回';
    default:
      return status;
  }
}

/** 业务记录流程状态文案（none / pending / approved / rejected / withdrawn） */
export function recordFlowStatusLabel(status: string): string {
  switch (status) {
    case 'pending':
      return '审批中（只读）';
    case 'approved':
      return '已通过';
    case 'rejected':
      return '已驳回（可修改后重新提交）';
    case 'withdrawn':
      return '已撤回（可修改后重新提交）';
    default:
      return status;
  }
}

/** 节点类型文案 */
export function flowNodeTypeLabel(type: string): string {
  switch (type) {
    case 'start':
      return '开始';
    case 'approval':
      return '审批';
    case 'cc':
      return '抄送';
    case 'condition':
      return '条件分支';
    case 'end':
      return '结束';
    default:
      return type;
  }
}

/** 多人审批方式文案：or 或签 / and 会签（兼容旧版别名 any / all） */
export function flowMultiModeLabel(mode: string | null | undefined): string {
  switch (mode) {
    case 'or':
    case 'any':
      return '或签';
    case 'and':
    case 'all':
      return '会签';
    default:
      return '';
  }
}

/** 审批任务处理状态文案（流程详情多人任务） */
export function flowTaskStatusLabel(status: string): string {
  switch (status) {
    case 'pending':
      return '待处理';
    case 'approved':
      return '已同意';
    case 'rejected':
      return '已驳回';
    case 'transferred':
      return '已转交';
    case 'cancelled':
      return '已取消';
    default:
      return status;
  }
}

/** 条件运算符文案（与视图筛选一致） */
export const CONDITION_OPERATOR_LABELS: Record<ConditionOperator, string> = {
  eq: '等于',
  ne: '不等于',
  contains: '包含',
  gt: '大于',
  gte: '大于等于',
  lt: '小于',
  lte: '小于等于',
  between: '介于',
};

/** 字段类型支持的条件运算符（与后端视图筛选 / 条件校验一致） */
const CONDITION_OPERATORS_BY_FIELD_TYPE: Record<FormFieldType, ConditionOperator[]> = {
  input: ['eq', 'ne', 'contains', 'gt', 'gte', 'lt', 'lte', 'between'],
  textarea: ['eq', 'ne', 'contains', 'gt', 'gte', 'lt', 'lte', 'between'],
  serial: ['eq', 'ne', 'contains', 'gt', 'gte', 'lt', 'lte', 'between'],
  number: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'between'],
  date: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'between'],
  datetime: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'between'],
  radio: ['eq', 'ne'],
  select: ['eq', 'ne'],
  switch: ['eq', 'ne'],
  userSelect: ['eq', 'ne'],
  deptSelect: ['eq', 'ne'],
  relation: ['eq', 'ne'],
  checkbox: ['contains'],
  multiSelect: ['contains'],
};

/** 指定字段类型支持的条件运算符列表 */
export function conditionOperatorsForField(field: FormField | null | undefined): ConditionOperator[] {
  if (!field) return [];
  return CONDITION_OPERATORS_BY_FIELD_TYPE[field.type] ?? [];
}

/** 进度节点状态文案 */
export function flowProgressStatusLabel(status: string): string {
  switch (status) {
    case 'done':
      return '已完成';
    case 'current':
      return '审批中';
    case 'pending':
      return '未开始';
    default:
      return status;
  }
}
