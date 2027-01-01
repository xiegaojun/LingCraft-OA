import { createReadStream } from 'node:fs';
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
import { ReleaseVersionService, type ReleaseVersionInfo } from '../service/ReleaseVersionService.ts';
import { ReleaseServerService } from '../service/ReleaseServerService.ts';
import { ReleaseActionService } from '../service/ReleaseActionService.ts';
import { ReleaseSslService } from '../service/ReleaseSslService.ts';
import { assertEnvOperationScope, parseEnvKey } from '../lib/release_runtime.ts';
import { getRuntimeEnv } from '../../../lib/runtime_env.ts';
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
 * 除仅需登录的只读 /version-info 外，所有接口需 release-manage 菜单权限，写操作另需对应固定按钮权限与环境角色硬限制（admin 不豁免环境角色）。
 */
@HTTPController({ path: '/api/release' })
export class ReleaseController {
  @Inject()
  private readonly permissionService: PermissionService;

  @Inject()
  private readonly releaseServerService: ReleaseServerService;

  @Inject()
  private readonly releaseRegistryService: ReleaseRegistryService;

  @Inject()
  private readonly releaseVersionService: ReleaseVersionService;

  @Inject()
  private readonly releaseActionService: ReleaseActionService;

  @Inject()
  private readonly releaseSslService: ReleaseSslService;

  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/context' })
  async context(@HTTPContext() ctx: Context): Promise<ApiEnvelope<unknown>> {
    await this.permissionService.assertReleaseMenuPermission(ctx.currentUser!);
    return success(
      await this.releaseRegistryService.getContext(
        ctx.app.config.release.runtimeEnv,
        ctx.app.config.release.packageRoot,
      ),
    );
  }

  /** 当前运行版本信息：仅需登录（设置页展示与检查最新版本基线），不校验发布管理菜单/按钮权限 */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/version-info' })
  async versionInfo(@HTTPContext() ctx: Context): Promise<ApiEnvelope<ReleaseVersionInfo>> {
    return success(this.releaseVersionService.readVersionInfo(ctx.app.config.release.packageRoot));
  }

  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/servers' })
  async listServers(@HTTPContext() ctx: Context): Promise<ApiEnvelope<unknown>> {
    const user = ctx.currentUser!;
    await this.permissionService.assertReleaseMenuPermission(user);
    await this.permissionService.assertReleaseButtonPermission(user, 'configServer');
    await this.permissionService.assertReleaseRuntimeRole(
      user,
      ['development'],
      '仅开发环境实例可查看发布服务器凭据配置',
    );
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
    if ('domain' in bodyObj || 'sslMode' in bodyObj) {
      throw new ApiError(
        400,
        '域名与证书模式须通过 SSL 应用接口校验并应用到服务器后生效，请调用 /api/release/ssl/apply',
      );
    }
    const keys = Object.keys(bodyObj);
    const hasConnection = 'serverId' in bodyObj || 'backendPort' in bodyObj;
    if (!hasConnection || keys.some((k) => k !== 'serverId' && k !== 'backendPort')) {
      throw new ApiError(400, 'PUT /envs/:envKey 仅支持更新 serverId 或 backendPort 连接字段');
    }
    await this.permissionService.assertReleaseButtonPermission(user, 'configServer');
    await this.permissionService.assertReleaseRuntimeRole(
      user,
      ['development'],
      '仅开发环境实例可修改服务器连接与端口配置',
    );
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
    let effectiveEnv: string | undefined = rawEnv;
    if (rawEnv === undefined || rawEnv === '') {
      const jobEnv = await this.releaseActionService.findJobEnvKey(taskId);
      if (jobEnv) effectiveEnv = jobEnv;
    }
    const runtimeEnv = ctx.app.config.release.runtimeEnv;
    if (effectiveEnv === 'dev') {
      // dev 命名空间仅属于开发环境实例；其它角色（含 admin）一律 403
      if (runtimeEnv !== 'development') {
        throw new ApiError(403, '当前实例角色仅允许访问本机对应环境的数据');
      }
      const task = await this.releaseRegistryService.getTask('dev', taskId, ctx);
      if (!task) {
        throw new ApiError(404, '任务不存在');
      }
      return success(task);
    }
    if (runtimeEnv === 'test' && effectiveEnv === 'prod') {
      // 测试环境实例仅可轮询其自身发起的生产推送任务，其它生产任务仍 403
      if (!(await this.releaseActionService.isOwnedTestPushTask(taskId))) {
        throw new ApiError(403, '当前实例角色仅允许访问本机对应环境的数据');
      }
      const task = await this.releaseRegistryService.getTask('prod', taskId, ctx);
      if (!task) {
        throw new ApiError(404, '任务不存在');
      }
      return success(task);
    }
    const envKey = this.releaseRegistryService.resolveReadableEnv(effectiveEnv, runtimeEnv);
    const task = await this.releaseRegistryService.getTask(envKey, taskId, ctx);
    if (!task) {
      throw new ApiError(404, '任务不存在');
    }
    return success(task);
  }

  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/switch' })
  async switchVersion(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<unknown>> {
    const user = ctx.currentUser!;
    await this.permissionService.assertReleaseMenuPermission(user);
    await this.permissionService.assertReleaseButtonPermission(user, 'switchVersion');
    return success(await this.releaseActionService.switchVersion(body, ctx));
  }

  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/publish' })
  async publish(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<unknown>> {
    const user = ctx.currentUser!;
    await this.permissionService.assertReleaseMenuPermission(user);
    await this.permissionService.assertReleaseButtonPermission(user, 'publish');
    await this.permissionService.assertReleaseRuntimeRole(user, ['development'], '仅开发环境实例可执行本地构建发布');
    return success(await this.releaseActionService.publish(body, ctx));
  }

  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/promote' })
  async promote(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<unknown>> {
    const user = ctx.currentUser!;
    await this.permissionService.assertReleaseMenuPermission(user);
    await this.permissionService.assertReleaseButtonPermission(user, 'publish');
    await this.permissionService.assertReleaseRuntimeRole(
      user,
      ['development', 'test'],
      '仅开发环境或测试环境实例可执行版本包转推',
    );
    return success(await this.releaseActionService.promote(body, ctx));
  }

  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/sync' })
  async sync(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<unknown>> {
    const user = ctx.currentUser!;
    await this.permissionService.assertReleaseMenuPermission(user);
    await this.permissionService.assertReleaseButtonPermission(user, 'syncData');
    await this.permissionService.assertReleaseRuntimeRole(
      user,
      ['development', 'test'],
      '仅开发环境或测试环境实例可执行环境数据同步',
    );
    return success(await this.releaseActionService.sync(body, ctx));
  }

  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/versions/delete' })
  async deleteVersions(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<unknown>> {
    const user = ctx.currentUser!;
    await this.permissionService.assertReleaseMenuPermission(user);
    await this.permissionService.assertReleaseButtonPermission(user, 'deleteVersion');
    return success(await this.releaseActionService.deleteVersions(body, ctx));
  }

  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/ssl/apply' })
  async applySsl(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<unknown>> {
    const user = ctx.currentUser!;
    await this.permissionService.assertReleaseMenuPermission(user);
    await this.permissionService.assertReleaseButtonPermission(user, 'manageSsl');
    return success(await this.releaseSslService.applySsl(body, ctx));
  }

  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/ssl/dns-check' })
  async dnsCheck(
    @HTTPQuery({ name: 'env' }) rawEnv: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<unknown>> {
    await this.permissionService.assertReleaseMenuPermission(ctx.currentUser!);
    return success(await this.releaseSslService.dnsCheck(rawEnv, ctx.app.config.release.releaseStateRoot));
  }

  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/ssl/renew' })
  async renewSsl(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<unknown>> {
    const user = ctx.currentUser!;
    await this.permissionService.assertReleaseMenuPermission(user);
    await this.permissionService.assertReleaseButtonPermission(user, 'manageSsl');
    return success(await this.releaseSslService.renewSsl(body, ctx));
  }

  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/ssl/precheck' })
  async sslPrecheck(
    @HTTPQuery({ name: 'env' }) rawEnv: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<unknown>> {
    await this.permissionService.assertReleaseMenuPermission(ctx.currentUser!);
    return success(await this.releaseSslService.sslPrecheck(parseEnvKey(rawEnv), ctx));
  }

  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/precheck' })
  async precheck(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<unknown>> {
    const user = ctx.currentUser!;
    await this.permissionService.assertReleaseMenuPermission(user);
    const envKey = parseEnvKey(requireObject(body).envKey);
    if (getRuntimeEnv() === 'development') {
      await this.permissionService.assertReleaseButtonPermission(user, 'configServer');
      await this.permissionService.assertReleaseRuntimeRole(
        user,
        ['development'],
        '仅开发环境实例可执行跨环境服务器预检',
      );
    } else {
      assertEnvOperationScope(envKey);
    }
    return success(await this.releaseActionService.precheck({ envKey }, ctx));
  }

  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/bootstrap' })
  async bootstrap(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<unknown>> {
    const user = ctx.currentUser!;
    await this.permissionService.assertReleaseMenuPermission(user);
    await this.permissionService.assertReleaseButtonPermission(user, 'configServer');
    await this.permissionService.assertReleaseRuntimeRole(user, ['development'], '仅开发环境实例可初始化目标服务器');
    return success(await this.releaseActionService.bootstrap(body, ctx));
  }

  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/backups/download' })
  async downloadBackup(
    @HTTPQuery({ name: 'env' }) rawEnv: string | undefined,
    @HTTPQuery({ name: 'file' }) rawFile: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<void> {
    const user = ctx.currentUser!;
    await this.permissionService.assertReleaseMenuPermission(user);
    await this.permissionService.assertReleaseButtonPermission(user, 'manageSsl');
    const envKey = parseEnvKey(rawEnv);
    assertEnvOperationScope(envKey);
    const backup = await this.releaseActionService.prepareBackupDownload(envKey, rawFile, ctx);
    ctx.set('Content-Type', backup.file.endsWith('.gz') ? 'application/gzip' : 'application/octet-stream');
    ctx.set('Content-Disposition', `attachment; filename="${backup.file}"`);
    ctx.set('X-Content-Type-Options', 'nosniff');
    if (backup.sizeBytes !== null && backup.sizeBytes >= 0) ctx.set('Content-Length', String(backup.sizeBytes));
    if (backup.localPath) {
      ctx.body = createReadStream(backup.localPath);
    } else if (backup.remotePath) {
      ctx.body = await this.releaseActionService.openBackupStream(envKey, backup.remotePath, ctx);
    }
  }

  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/backups/delete' })
  async deleteBackups(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<unknown>> {
    const user = ctx.currentUser!;
    await this.permissionService.assertReleaseMenuPermission(user);
    await this.permissionService.assertReleaseButtonPermission(user, 'manageSsl');
    return success(await this.releaseActionService.deleteBackups(body, ctx));
  }

  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/db/restore' })
  async restoreDatabase(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<unknown>> {
    const user = ctx.currentUser!;
    await this.permissionService.assertReleaseMenuPermission(user);
    await this.permissionService.assertReleaseButtonPermission(user, 'configServer');
    await this.permissionService.assertReleaseRuntimeRole(user, ['development'], '仅开发环境实例可发起数据库恢复');
    return success(await this.releaseActionService.restoreDatabase(body, ctx));
  }
}
