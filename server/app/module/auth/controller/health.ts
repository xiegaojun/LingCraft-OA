import { HTTPController, HTTPMethod, HTTPMethodEnum } from 'egg';
import { success, type ApiEnvelope } from '../../../lib/api_response.ts';
import { rawQuery, rawQueryRows } from '../../../lib/raw_query.ts';
import { SysUser } from '../model/SysUser.ts';

export interface HealthStatus {
  status: 'ok';
  db: boolean;
}

/**
 * 运维探活接口：无需登录，验证进程存活且 ORM 数据库连接可执行 SELECT 1。
 * 供 release-apply.sh / db-restore.sh 在切换或恢复后确认业务与 DB 真正可用。
 */
@HTTPController({ path: '/api' })
export class HealthController {
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/health' })
  async health(): Promise<ApiEnvelope<HealthStatus>> {
    const result = await rawQuery(SysUser, 'SELECT 1 AS ok', []);
    if (rawQueryRows(result).length === 0) {
      throw new Error('health check SELECT 1 returned no rows');
    }
    return success({ status: 'ok', db: true });
  }
}
