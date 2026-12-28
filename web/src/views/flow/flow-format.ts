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
