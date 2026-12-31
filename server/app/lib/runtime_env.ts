/** 平台运行环境角色（LC_RUNTIME_ENV），与 Egg appInfo.env / EGG_SERVER_ENV 完全分离 */
export type RuntimeEnv = 'development' | 'test' | 'production';

/** 解析并校验 LC_RUNTIME_ENV：空值回退 development；非空非法值抛错（config 阶段 fail-fast） */
export function parseRuntimeEnv(raw: string | undefined): RuntimeEnv {
  const value = (raw ?? '').trim();
  if (!value) {
    return 'development';
  }
  if (value === 'development' || value === 'test' || value === 'production') {
    return value;
  }
  throw new Error(`非法的 LC_RUNTIME_ENV 环境角色「${value}」，仅支持 development | test | production`);
}

/** 当前进程运行环境角色 */
export function getRuntimeEnv(): RuntimeEnv {
  return parseRuntimeEnv(process.env.LC_RUNTIME_ENV);
}
