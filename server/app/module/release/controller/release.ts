import {
  HTTPBody,
  HTTPContext,
  HTTPController,
  HTTPMethod,
  HTTPMethodEnum,
  HTTPParam,
  HTTPQuery,
  Inject,
  type Context,
} from 'egg';
import { success, ApiError, type ApiEnvelope } from '../../../lib/api_response.ts';
import { requireObject } from '../../../lib/validation.ts';
import { PermissionService } from '../../perm/service/PermissionService.ts';
import { ReleaseRegistryService } from '../service/ReleaseRegistryService.ts';
import { ReleaseServerService } from '../service/ReleaseServerService.ts';
import type { DeployEnvKey } from '../model/SysDeployEnv.ts';

function parseEnvKeyParam(raw: string): DeployEnvKey {
  if (raw !== 'test' && raw !== 'prod') {
    throw new ApiError(400, '环境标识仅支持 test 或 prod');
  }
  return raw;
}

/**
 * 「发布管理」接口（/api/release，统一响应 { code, message, data }）：
 * 切片 2：只读概览/聚合/任务台账、服务器凭据加密配置与环境目标配置；
 * 所有接口需 release-manage 菜单权限，写操作另需对应固定按钮权限与环境角色硬限制（admin 不豁免环境角色）。
 */
@HTTPController({ path: '/api/release' })
export class ReleaseController {
  @Inject()
  private readonly permissionService: PermissionService;

  @Inject()
  private readonly releaseServerService: ReleaseServerService;

  @Inject()
  private readonly releaseRegistryService: ReleaseRegistryService;

  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/context' })
  async context(@HTTPContext() ctx: Context): Promise<ApiEnvelope<unknown>> {
    await this.permissionService.assertReleaseMenuPermission(ctx.currentUser!);
    return success(await this.releaseRegistryService.getContext(ctx.app.config.release.runtimeEnv));
  }

  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/servers' })
  async listServers(@HTTPContext() ctx: Context): Promise<ApiEnvelope<unknown>> {
    await this.permissionService.assertReleaseMenuPermission(ctx.currentUser!);
    return success(await this.releaseServerService.listServers());
  }

  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/servers' })
  async createServer(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<unknown>> {
    const user = ctx.currentUser!;
    await this.permissionService.assertReleaseMenuPermission(user);
    await this.permissionService.assertReleaseButtonPermission(user, 'configServer');
    await this.permissionService.assertReleaseRuntimeRole(user, ['development'], '仅开发环境实例可配置发布服务器');
    return success(
      await this.releaseServerService.createServer(
        body,
        ctx.app.config.release,
        ctx.app.config.jwt.secret,
        ctx.app.logger,
      ),
    );
  }

  @HTTPMethod({ method: HTTPMethodEnum.PUT, path: '/servers/:id' })
  async updateServer(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<unknown>> {
    const user = ctx.currentUser!;
    await this.permissionService.assertReleaseMenuPermission(user);
    await this.permissionService.assertReleaseButtonPermission(user, 'configServer');
    await this.permissionService.assertReleaseRuntimeRole(user, ['development'], '仅开发环境实例可配置发布服务器');
    return success(
      await this.releaseServerService.updateServer(
        id,
        body,
        ctx.app.config.release,
        ctx.app.config.jwt.secret,
        ctx.app.logger,
      ),
    );
  }

  @HTTPMethod({ method: HTTPMethodEnum.DELETE, path: '/servers/:id' })
  async deleteServer(@HTTPParam({ name: 'id' }) id: string, @HTTPContext() ctx: Context): Promise<ApiEnvelope<null>> {
    const user = ctx.currentUser!;
    await this.permissionService.assertReleaseMenuPermission(user);
    await this.permissionService.assertReleaseButtonPermission(user, 'configServer');
    await this.permissionService.assertReleaseRuntimeRole(user, ['development'], '仅开发环境实例可删除发布服务器配置');
    return success(await this.releaseServerService.deleteServer(id));
  }

  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/servers/:id/test-ssh' })
  async testServerSsh(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<unknown>> {
    const user = ctx.currentUser!;
    await this.permissionService.assertReleaseMenuPermission(user);
    await this.permissionService.assertReleaseButtonPermission(user, 'configServer');
    await this.permissionService.assertReleaseRuntimeRole(user, ['development'], '仅开发环境实例可测试服务器 SSH 连接');
    return success(
      await this.releaseServerService.testServerSsh(
        id,
        ctx.app.config.release,
        ctx.app.config.jwt.secret,
        ctx.app.logger,
      ),
    );
  }

  @HTTPMethod({ method: HTTPMethodEnum.PUT, path: '/envs/:envKey' })
  async updateEnv(
    @HTTPParam({ name: 'envKey' }) rawEnvKey: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<unknown>> {
    const envKey = parseEnvKeyParam(rawEnvKey);
    const user = ctx.currentUser!;
    await this.permissionService.assertReleaseMenuPermission(user);
    const bodyObj = requireObject(body);
    const hasConnection = 'serverId' in bodyObj || 'backendPort' in bodyObj;
    const hasSsl = 'domain' in bodyObj || 'sslMode' in bodyObj;
    if (!hasConnection && !hasSsl) {
      throw new ApiError(400, '请提供要更新的配置字段（serverId/backendPort 或 domain/sslMode）');
    }
    // 两组权限与角色分别全部校验通过后才写库，任一不满足整批拒绝
    if (hasConnection) {
      await this.permissionService.assertReleaseButtonPermission(user, 'configServer');
      await this.permissionService.assertReleaseRuntimeRole(
        user,
        ['development'],
        '仅开发环境实例可修改服务器连接与端口配置',
      );
    }
    if (hasSsl) {
      await this.permissionService.assertReleaseButtonPermission(user, 'manageSsl');
      const runtimeEnv = ctx.app.config.release.runtimeEnv;
      if (runtimeEnv !== 'development') {
        const localKey = runtimeEnv === 'production' ? 'prod' : 'test';
        if (envKey !== localKey) {
          throw new ApiError(403, '本机环境角色仅允许配置本机环境的域名与 SSL');
        }
      }
    }
    return success(await this.releaseRegistryService.updateEnv(envKey, bodyObj));
  }

  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/overview' })
  async overview(
    @HTTPQuery({ name: 'env' }) rawEnv: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<unknown>> {
    await this.permissionService.assertReleaseMenuPermission(ctx.currentUser!);
    const envKey = this.releaseRegistryService.resolveReadableEnv(rawEnv, ctx.app.config.release.runtimeEnv);
    return success(await this.releaseRegistryService.getOverview(envKey, ctx));
  }

  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/aggregate-versions' })
  async aggregateVersions(@HTTPContext() ctx: Context): Promise<ApiEnvelope<unknown>> {
    const user = ctx.currentUser!;
    await this.permissionService.assertReleaseMenuPermission(user);
    await this.permissionService.assertReleaseRuntimeRole(user, ['development'], '仅开发环境实例可查看跨机聚合版本');
    return success(await this.releaseRegistryService.getAggregateVersions(ctx));
  }

  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/tasks/:taskId' })
  async task(
    @HTTPParam({ name: 'taskId' }) taskId: string,
    @HTTPQuery({ name: 'env' }) rawEnv: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<unknown>> {
    await this.permissionService.assertReleaseMenuPermission(ctx.currentUser!);
    const envKey = this.releaseRegistryService.resolveReadableEnv(rawEnv, ctx.app.config.release.runtimeEnv);
    const task = await this.releaseRegistryService.getTask(envKey, taskId, ctx);
    if (!task) {
      throw new ApiError(404, '任务不存在');
    }
    return success(task);
  }
}
