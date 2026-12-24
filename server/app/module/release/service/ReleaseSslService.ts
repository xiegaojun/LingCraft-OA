import crypto from 'node:crypto';
import dns from 'node:dns';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { AccessLevel, Inject, SingletonProto, type Context } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { getRuntimeEnv } from '../../../lib/runtime_env.ts';
import { requireObject } from '../../../lib/validation.ts';
import {
  acquireEnvTaskLock,
  appendEvent,
  assertDomain,
  assertEnvOperationScope,
  assertWrapperOk,
  newTaskId,
  parseEnvKey,
  readJsonObject,
  releaseEnvTaskLock,
  runLocalWrapper,
  runRemoteWrapper,
} from '../lib/release_runtime.ts';
import type { SshConnectionTarget } from '../lib/ssh_executor.ts';
import { SysDeployEnv, type DeployEnvKey, type SslMode } from '../model/SysDeployEnv.ts';
import { SysDeployServer } from '../model/SysDeployServer.ts';
import { ReleaseActionService } from './ReleaseActionService.ts';
import { ReleaseRegistryService } from './ReleaseRegistryService.ts';
import { ReleaseServerService } from './ReleaseServerService.ts';

const MAX_PEM_BYTES = 128 * 1024;
const MIN_CERT_REMAINING_MS = 86_400_000;
const SSL_WRAPPER_TIMEOUT_MS = 180_000;

function leafCertificatePem(certPem: string): string {
  const match = certPem.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/);
  return match ? match[0] : certPem;
}

function parseAndValidateManualCert(certPem: unknown, keyPem: unknown, domain: string) {
  if (typeof certPem !== 'string' || typeof keyPem !== 'string' || !certPem || !keyPem) {
    throw new ApiError(400, 'manual 模式必须提供 certPem 与 keyPem');
  }
  if (certPem.length > MAX_PEM_BYTES || keyPem.length > MAX_PEM_BYTES) {
    throw new ApiError(400, '证书或私钥大小不能超过 128KB');
  }
  if (!certPem.includes('-----BEGIN CERTIFICATE-----') || !keyPem.includes('PRIVATE KEY-----')) {
    throw new ApiError(400, '证书或私钥不是合法的 PEM 格式');
  }

  const leafPem = leafCertificatePem(certPem);
  let x509: crypto.X509Certificate;
  try {
    x509 = new crypto.X509Certificate(leafPem);
  } catch {
    throw new ApiError(400, '证书格式无效');
  }

  let keyDer: Buffer;
  try {
    keyDer = crypto.createPublicKey(keyPem).export({ type: 'spki', format: 'der' });
  } catch {
    throw new ApiError(400, '证书与私钥不匹配（私钥无法解析）');
  }
  const certDer = x509.publicKey.export({ type: 'spki', format: 'der' });
  if (Buffer.compare(Buffer.from(certDer), Buffer.from(keyDer)) !== 0) {
    throw new ApiError(400, '证书与私钥不匹配');
  }

  let hostOk: boolean;
  try {
    hostOk = Boolean(x509.checkHost(domain));
  } catch {
    hostOk = false;
  }
  if (!hostOk) {
    throw new ApiError(400, '证书不包含当前绑定域名 SAN/CN');
  }

  const validToMs = x509.validToDate.getTime();
  const nowMs = Date.now();
  if (!Number.isFinite(validToMs) || validToMs <= nowMs) {
    throw new ApiError(400, '证书已过期');
  }
  if (validToMs - nowMs < MIN_CERT_REMAINING_MS) {
    throw new ApiError(400, '证书剩余有效期不足 24 小时，已拒绝应用');
  }

  const meta = {
    subject: x509.subject,
    issuer: x509.issuer,
    validFrom: x509.validFromDate.toISOString(),
    validTo: x509.validTo,
    expireAt: x509.validToDate.toISOString(),
    daysLeft: Math.ceil((validToMs - nowMs) / 86_400_000),
    fingerprint256: x509.fingerprint256,
    fingerprint: x509.fingerprint256,
    serialNumber: x509.serialNumber,
    updatedAt: new Date(nowMs).toISOString(),
    mode: 'manual' as const,
  };
  return { meta, leafPem };
}

async function resolve4WithTimeout(name: string, timeoutMs = 5000): Promise<{ ips: string[]; error?: string }> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const result = await Promise.race([
      dns.promises.resolve4(name),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('DNS 查询超时')), timeoutMs);
      }),
    ]);
    return { ips: Array.isArray(result) ? result : [] };
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    return { ips: [], error: e.code || e.message || 'DNS 解析失败' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class ReleaseSslService {
  @Inject()
  private readonly releaseRegistryService: ReleaseRegistryService;

  @Inject()
  private readonly releaseServerService: ReleaseServerService;

  @Inject()
  private readonly releaseActionService: ReleaseActionService;

  private async sshForServerId(serverId: number, ctx: Context): Promise<SshConnectionTarget | null> {
    const server = await SysDeployServer.findOne({ id: serverId });
    if (!server) return null;
    const secret = this.releaseServerService.decryptServerSecret(
      server,
      ctx.app.config.release,
      ctx.app.config.jwt.secret,
      ctx.app.logger,
    );
    return {
      host: server.host,
      sshPort: Number(server.sshPort),
      username: server.username,
      authType: server.authType,
      secret,
    };
  }

  /** 调用 R1 ssl-run.sh root wrapper（本机 bash / sudo，远端 SSH 固定命令），解析并校验 stdout JSON 契约 */
  private async invokeSslWrapper(
    envKey: DeployEnvKey,
    isLocal: boolean,
    ssh: SshConnectionTarget | null,
    payload: Record<string, unknown>,
    ctx: Context,
  ): Promise<Record<string, unknown>> {
    const cfg = ctx.app.config.release;
    const result = isLocal
      ? await runLocalWrapper({
          wrapper: 'ssl-run.sh',
          envKey,
          payload,
          testMode: cfg.releaseTestMode,
          releaseBaseDir: cfg.releaseBaseDir,
          releaseStateRoot: cfg.releaseStateRoot,
          deployOpsDir: cfg.deployOpsDir || '/opt/lingcraft/ops',
          timeoutMs: SSL_WRAPPER_TIMEOUT_MS,
        })
      : await runRemoteWrapper({
          wrapper: 'ssl-run.sh',
          envKey,
          payload,
          target: ssh!,
          opsDir: cfg.deployOpsDir || '/opt/lingcraft/ops',
          timeoutMs: SSL_WRAPPER_TIMEOUT_MS,
        });
    return assertWrapperOk(result, { remote: !isLocal, fallbackStatus: 400 });
  }

  private hostPublicIps(stateRoot: string, envKey: DeployEnvKey): string[] {
    const ips = new Set<string>();
    for (const file of [path.join(stateRoot, 'host-public-ip'), path.join(stateRoot, envKey, 'host-public-ip')]) {
      try {
        const text = fs.readFileSync(file, 'utf8');
        for (const token of text.split(/[\s,]+/)) {
          if (token && net.isIP(token)) ips.add(token);
        }
      } catch {
        // 文件不存在忽略
      }
    }
    return [...ips];
  }

  private async buildDnsCheck(domain: string, serverId: unknown, extraIps: string[] = [], timeoutMs = 2000) {
    const expectedHost = await this.expectedHostForEnv(serverId as number | null | undefined);
    const resolved = domain
      ? await resolve4WithTimeout(domain, timeoutMs)
      : { ips: [] as string[], error: '环境域名未配置' };
    const hostIps =
      expectedHost === null
        ? []
        : net.isIP(expectedHost)
          ? [expectedHost]
          : (await resolve4WithTimeout(expectedHost, timeoutMs)).ips;
    const expectedIps = [...new Set([...hostIps, ...extraIps])];
    return {
      domain,
      expectedHost,
      expectedIps,
      resolvedIps: resolved.ips,
      matched: expectedIps.length > 0 && expectedIps.some((ip) => resolved.ips.includes(ip)),
      ...('error' in resolved && resolved.error ? { error: resolved.error } : {}),
    };
  }

  async applySsl(input: unknown, ctx: Context) {
    const body = requireObject(input);
    const envKey = parseEnvKey(body.envKey);
    assertEnvOperationScope(envKey);
    const domain = assertDomain(body.domain);
    if (body.mode !== 'manual' && body.mode !== 'certbot') {
      throw new ApiError(400, 'SSL 模式仅支持 certbot 或 manual');
    }
    const mode: SslMode = body.mode;
    const startedAt = Date.now();

    if (body.email !== undefined && (typeof body.email !== 'string' || body.email.length > 200)) {
      throw new ApiError(400, 'email 格式不正确');
    }
    if (mode === 'manual') {
      // 同步预检域名 SAN/公钥匹配/有效期 >=24h，提前拒绝不合格证书
      parseAndValidateManualCert(body.certPem, body.keyPem, domain);
    } else if (ctx.app.config.release.releaseTestMode) {
      throw new ApiError(400, '测试模式不支持真实 Certbot 证书申请，请使用 manual 模式测试');
    }

    const cfg = ctx.app.config.release;
    const row = await this.releaseRegistryService.getEnvRow(envKey);
    const isLocal = this.releaseRegistryService.isLocalTarget(getRuntimeEnv(), envKey, row);
    if (!isLocal && (row.serverId === null || row.serverId === undefined)) {
      throw new ApiError(400, '环境未绑定 SSH 服务器');
    }

    const lockToken = newTaskId();
    try {
      acquireEnvTaskLock(cfg.releaseStateRoot, envKey, lockToken);
    } catch {
      throw new ApiError(409, '该环境已有正在执行的发布/切换或 SSL 任务');
    }

    const operator = ctx.currentUser!.username;
    const appendSslEvent = (ok: boolean, note?: string) => {
      try {
        appendEvent(cfg.releaseStateRoot, envKey, {
          id: `ssl-${Date.now()}`,
          envKey,
          action: 'ssl',
          actionLabel: 'SSL 配置',
          releaseId: null,
          previousReleaseId: null,
          operator: operator.slice(0, 64),
          status: ok ? 'success' : 'failed',
          durationMs: Date.now() - startedAt,
          sslMode: mode,
          domain,
          ...(note ? { note: note.slice(0, 500) } : {}),
        });
      } catch {
        // 台账追加失败不覆盖接口主结果
      }
    };

    try {
      const ssh = !isLocal && row.serverId !== null ? await this.sshForServerId(Number(row.serverId), ctx) : null;
      if (!isLocal && !ssh) throw new ApiError(400, '环境绑定的服务器不存在');
      const payload: Record<string, unknown> = {
        mode,
        domain,
        ...(mode === 'manual' ? { certPem: String(body.certPem), keyPem: String(body.keyPem) } : {}),
        ...(body.email ? { email: String(body.email) } : {}),
      };
      const wrapperOut = await this.invokeSslWrapper(envKey, isLocal, ssh, payload, ctx);
      const wrapperMeta = (
        wrapperOut.sslMeta && typeof wrapperOut.sslMeta === 'object'
          ? wrapperOut.sslMeta
          : wrapperOut.meta && typeof wrapperOut.meta === 'object'
            ? wrapperOut.meta
            : null
      ) as Record<string, unknown> | null;
      const finalDomain = typeof wrapperOut.domain === 'string' && wrapperOut.domain ? wrapperOut.domain : domain;
      const rawSslMode = wrapperOut.sslMode ?? wrapperMeta?.sslMode;
      const finalSslMode: SslMode = rawSslMode === 'manual' || rawSslMode === 'certbot' ? rawSslMode : mode;
      const finalMeta: Record<string, unknown> = {
        ...(wrapperMeta || {}),
        mode: finalSslMode,
        sslMode: finalSslMode,
        domain: finalDomain,
        updatedAt: new Date().toISOString(),
      };
      await SysDeployEnv.update({ id: Number(row.id) }, {
        domain: finalDomain,
        sslMode: finalSslMode,
        certMeta: finalMeta,
      } as Parameters<typeof SysDeployEnv.update>[1]);
      appendSslEvent(
        true,
        cfg.releaseTestMode && isLocal ? '测试模式由 wrapper 写入隔离 SSL 目录并生成 ssl-meta.json' : undefined,
      );

      const extraIps = isLocal ? this.hostPublicIps(cfg.releaseStateRoot, envKey) : [];
      const dnsCheck = await this.buildDnsCheck(finalDomain, row.serverId, extraIps, 2000);
      return { ok: true, certMeta: finalMeta, domain: finalDomain, sslMode: finalSslMode, dnsCheck };
    } catch (err) {
      appendSslEvent(false, (err as Error)?.message || 'SSL 应用失败');
      if (err instanceof ApiError) throw err;
      throw new ApiError(400, `SSL 应用失败：${(err as Error)?.message || String(err)}`);
    } finally {
      releaseEnvTaskLock(envKey, lockToken);
    }
  }

  /** POST /ssl/renew：通过 ssl-run.sh mode=renew 执行 Certbot 续期（测试模式由 wrapper 返回 400） */
  async renewSsl(input: unknown, ctx: Context) {
    const body = requireObject(input);
    const envKey = parseEnvKey(body.envKey);
    assertEnvOperationScope(envKey);
    const row = await this.releaseRegistryService.getEnvRow(envKey);
    const domain = assertDomain(body.domain !== undefined && body.domain !== '' ? body.domain : row.domain);
    const cfg = ctx.app.config.release;
    const isLocal = this.releaseRegistryService.isLocalTarget(getRuntimeEnv(), envKey, row);
    if (!isLocal && (row.serverId === null || row.serverId === undefined)) {
      throw new ApiError(400, '环境未绑定 SSH 服务器');
    }

    const lockToken = newTaskId();
    try {
      acquireEnvTaskLock(cfg.releaseStateRoot, envKey, lockToken);
    } catch {
      throw new ApiError(409, '该环境已有正在执行的发布/切换或 SSL 任务');
    }
    try {
      const ssh = !isLocal && row.serverId !== null ? await this.sshForServerId(Number(row.serverId), ctx) : null;
      if (!isLocal && !ssh) throw new ApiError(400, '环境绑定的服务器不存在');
      const wrapperOut = await this.invokeSslWrapper(envKey, isLocal, ssh, { mode: 'renew', domain }, ctx);
      const wrapperMeta = (
        wrapperOut.sslMeta && typeof wrapperOut.sslMeta === 'object'
          ? wrapperOut.sslMeta
          : wrapperOut.meta && typeof wrapperOut.meta === 'object'
            ? wrapperOut.meta
            : {}
      ) as Record<string, unknown>;
      const certMeta: Record<string, unknown> = { ...wrapperMeta, domain };
      await SysDeployEnv.update({ id: Number(row.id) }, {
        certMeta,
        domain,
        sslMode: 'certbot',
      } as Parameters<typeof SysDeployEnv.update>[1]);
      return { ok: true, certMeta };
    } finally {
      releaseEnvTaskLock(envKey, lockToken);
    }
  }

  private async expectedHostForEnv(serverId: bigint | number | null | undefined): Promise<string | null> {
    if (serverId === null || serverId === undefined) return null;
    const server = await SysDeployServer.findOne({ id: Number(serverId) });
    return server?.host || null;
  }

  async dnsCheck(rawEnv: unknown, stateRoot?: string) {
    const envKey: DeployEnvKey = parseEnvKey(rawEnv);
    assertEnvOperationScope(envKey);
    const row = await this.releaseRegistryService.getEnvRow(envKey);
    const extraIps = stateRoot ? this.hostPublicIps(stateRoot, envKey) : [];
    return this.buildDnsCheck(row.domain || '', row.serverId, extraIps, 5000);
  }

  /** GET /ssl/precheck：合并 DNS 检查、当前证书元数据与真实预检项 */
  async sslPrecheck(rawEnv: unknown, ctx: Context) {
    const envKey: DeployEnvKey = parseEnvKey(rawEnv);
    assertEnvOperationScope(envKey);
    const row = await this.releaseRegistryService.getEnvRow(envKey);
    const cfg = ctx.app.config.release;
    const runtimeEnv = getRuntimeEnv();
    const isLocal = this.releaseRegistryService.isLocalTarget(runtimeEnv, envKey, row);
    const dnsCheck = await this.dnsCheck(envKey, cfg.releaseStateRoot);
    const certMeta = isLocal
      ? readJsonObject(path.join(cfg.releaseStateRoot, envKey, 'ssl-meta.json')) ||
        (row.certMeta as Record<string, unknown> | null)
      : ((row.certMeta as Record<string, unknown> | null) ?? null);
    const pre = await this.releaseActionService.precheck({ envKey }, ctx);
    return { dnsCheck, certMeta: certMeta ?? null, items: pre.items };
  }
}
