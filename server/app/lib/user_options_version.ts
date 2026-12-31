/**
 * 表单用户候选项进程内缓存的版本号（显式失效，避免模块循环 DI）：
 * 用户增/改/删/状态变化与部门/负责人写操作递增版本，FormOptionService 缓存发现版本变化立即重算。
 */
let userOptionsVersion = 0;

export function getUserOptionsVersion(): number {
  return userOptionsVersion;
}

export function bumpUserOptionsVersion(): void {
  userOptionsVersion += 1;
}
