/**
 * 进程内维护闸门状态（票 #101，与 #94 前端契约对齐）：
 * - 环境数据同步在「替换上传文件 + 全量删除 + 导入」窗口内进入维护态；
 * - 维护期间除 /api/health 外的 /api/* 一律返回 503（body.data.maintenance 暴露任务信息），
 *   前端据此停止轮询并展示维护遮罩；
 * - /api/health 在维护态下不查询数据库，返回 status='maintenance' 与 maintenance 信息，
 *   供前端判断维护结束；完成后由流程清标志（强制重新登录由前端契约执行）。
 *
 * 状态挂在 globalThis（Symbol.for 键）上：Egg 加载的 app 模块与 CLI/测试侧 import 的模块
 * 可能来自不同加载器实例，必须共享同一份进程内状态。
 */

export const DEFAULT_MAINTENANCE_MESSAGE = '环境数据同步中，系统维护中，请稍候';
export const MAINTENANCE_RETRY_AFTER_SECONDS = 5;

export interface MaintenanceEntry {
  action: string;
  taskId: string;
  message?: string;
}

export interface MaintenanceState {
  active: boolean;
  action: string | null;
  taskId: string | null;
  message: string;
  since: string | null;
}

interface MaintenanceHolder {
  current: MaintenanceState;
}

const HOLDER_KEY = Symbol.for('lingcraft-oa.maintenance-state');

function inactiveState(): MaintenanceState {
  return {
    active: false,
    action: null,
    taskId: null,
    message: '',
    since: null,
  };
}

function holder(): MaintenanceHolder {
  const globalStore = globalThis as typeof globalThis & { [HOLDER_KEY]?: MaintenanceHolder };
  if (!globalStore[HOLDER_KEY]) {
    globalStore[HOLDER_KEY] = { current: inactiveState() };
  }
  return globalStore[HOLDER_KEY];
}

/** 进入（或刷新）维护态：记录发起动作、任务号与开始时间 */
export function enterMaintenance(entry: MaintenanceEntry): MaintenanceState {
  const next: MaintenanceState = {
    active: true,
    action: entry.action,
    taskId: entry.taskId,
    message: entry.message?.trim() || DEFAULT_MAINTENANCE_MESSAGE,
    since: new Date().toISOString(),
  };
  holder().current = next;
  return { ...next };
}

/**
 * 退出维护态并清标志。
 * 传入 taskId 时仅当当前维护态属于同一任务才清除（避免误清其它任务的维护态）；不传则强制清除。
 */
export function exitMaintenance(taskId?: string): boolean {
  const current = holder().current;
  if (taskId !== undefined && current.active && current.taskId && current.taskId !== taskId) {
    return false;
  }
  holder().current = inactiveState();
  return true;
}

export function getMaintenanceState(): MaintenanceState {
  return { ...holder().current };
}

export function isMaintenanceActive(): boolean {
  return holder().current.active;
}
