import { ElMessageBox } from 'element-plus';

export interface DoubleConfirmOptions {
  firstTitle: string;
  firstMessage: string;
  firstConfirmText?: string;
  secondTitle: string;
  secondMessage: string;
  secondConfirmText: string;
}

/**
 * 强二次确认（回收站「全部恢复 / 全部删除」）：连续两个确认弹窗，均确认才返回 true；
 * 任一弹窗取消或关闭返回 false（第二次弹窗禁止点击遮罩关闭，避免误触）。
 */
export async function doubleConfirm(options: DoubleConfirmOptions): Promise<boolean> {
  try {
    await ElMessageBox.confirm(options.firstMessage, options.firstTitle, {
      type: 'warning',
      confirmButtonText: options.firstConfirmText ?? '继续',
      cancelButtonText: '取消',
    });
  } catch {
    return false;
  }
  try {
    await ElMessageBox.confirm(options.secondMessage, options.secondTitle, {
      type: 'error',
      confirmButtonText: options.secondConfirmText,
      cancelButtonText: '取消',
      closeOnClickModal: false,
    });
    return true;
  } catch {
    return false;
  }
}
