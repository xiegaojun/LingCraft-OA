import { parseRuntimeEnv } from '../../../lib/runtime_env.ts';

/**
 * 票 #101：环境数据同步本机覆盖导入 / 独立 schema 对齐共用的 fail-closed 守卫。
 * 所有校验失败均抛出 Error（错误消息不含任何密钥），由 CLI 侧统一按退出码 2 中止。
 */

/** 库名白名单：仅字母/数字/下划线/连字符，1–64 字符 */
export const SYNC_DATABASE_NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
/** 隔离测试库：*-test 后缀，或并行波次按票隔离库 lingcraft-oa-v<N>-t<NN> */
export const SYNC_ISOLATED_TEST_DB_PATTERN = /-test$/i;
export const SYNC_TICKET_TEST_DB_PATTERN = /^lingcraft-oa-v\d+-t\d+$/i;

/** LC_RUNTIME_ENV 必须显式设置为 development|test；未设置/空值不回退，production/非法值拒绝 */
export function assertExplicitSyncRuntimeEnv(raw: string | undefined): 'development' | 'test' {
  if (raw === undefined || raw.trim() === '') {
    throw new Error('未显式设置 LC_RUNTIME_ENV=development|test（fail-closed：未设置或空值不回退 development）');
  }
  const runtimeEnv = parseRuntimeEnv(raw);
  if (runtimeEnv !== 'development' && runtimeEnv !== 'test') {
    throw new Error(`LC_RUNTIME_ENV="${runtimeEnv}"，本脚本仅允许 development 或 test 运行环境角色`);
  }
  return runtimeEnv;
}

/** 仅允许连接本机数据库（127.0.0.1 / localhost / ::1） */
export function assertLocalMysqlHost(raw: string | undefined): string {
  const host = raw || '127.0.0.1';
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') {
    throw new Error(`MYSQL_HOST="${host}" 非本机；仅允许本机数据库`);
  }
  return host;
}

export function isIsolatedSyncDatabase(name: string): boolean {
  return SYNC_ISOLATED_TEST_DB_PATTERN.test(name) || SYNC_TICKET_TEST_DB_PATTERN.test(name);
}

/** 库名必须符合白名单；匹配隔离测试库名时需显式 --allow-isolated-test-db */
export function assertSafeSyncDatabaseName(name: string, allowIsolatedTestDb: boolean): string {
  if (!SYNC_DATABASE_NAME_PATTERN.test(name)) {
    throw new Error(`非法的数据库名「${name}」`);
  }
  if (isIsolatedSyncDatabase(name) && !allowIsolatedTestDb) {
    throw new Error(
      `目标库「${name}」匹配测试/隔离库名（*-test 或 lingcraft-oa-v<N>-t<NN>）；` +
        '如确为隔离验证，请显式传 --allow-isolated-test-db',
    );
  }
  return name;
}
