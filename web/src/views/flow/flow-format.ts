import type { FormField } from '@/types/api';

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
    default:
      return action;
  }
}

/** 流程实例状态文案 */
export function flowStatusLabel(status: string): string {
  switch (status) {
    case 'running':
      return '审批中';
    case 'approved':
      return '已通过';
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
    case 'end':
      return '结束';
    default:
      return type;
  }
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
