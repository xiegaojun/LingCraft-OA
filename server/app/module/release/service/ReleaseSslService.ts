import { spawn } from 'node:child_process';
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
  newTaskId,
  parseEnvKey,
  releaseEnvTaskLock,
  toPosix,
} from '../lib/release_runtime.ts';
import { runSsh, runSshNode, runSshRaw, shq, type SshConnectionTarget } from '../lib/ssh_executor.ts';
import { SysDeployEnv, type DeployEnvKey, type SslMode } from '../model/SysDeployEnv.ts';
import { SysDeployServer } from '../model/SysDeployServer.ts';
import { ReleaseRegistryService } from './ReleaseRegistryService.ts';
import { ReleaseServerService } from './ReleaseServerService.ts';

const MAX_PEM_BYTES = 128 * 1024;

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

    let manual: ReturnType<typeof parseAndValidateManualCert> | null = null;
    if (mode === 'manual') {
      manual = parseAndValidateManualCert(body.certPem, body.keyPem, domain);
    } else if (ctx.app.config.release.releaseTestMode) {
      throw new ApiError(400, '测试模式不支持真实 Certbot 证书申请，请使用 manual 模式测试');
    }

    const cfg = ctx.app.config.release;
    const row = await this.releaseRegistryService.getEnvRow(envKey);
    const isLocal = this.releaseRegistryService.isLocalTarget(getRuntimeEnv(), envKey, row);

    // 环境互斥（避免并发修改 Nginx 配置，同时避开正在执行的切换任务）
    const lockToken = newTaskId();
    try {
      acquireEnvTaskLock(cfg.releaseStateRoot, envKey, lockToken);
    } catch {
      throw new ApiError(409, '该环境已有正在执行的发布/切换或 SSL 任务');
    }

    const operator = ctx.currentUser!.username;
    const appendSslEvent = (ok: boolean, note?: string) => {
      if (isLocal) {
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
      }
    };

    try {
      let certMeta: Record<string, unknown> | null = manual ? manual.meta : null;

      if (cfg.releaseTestMode && isLocal) {
        // 测试模式本机：写入临时 state 目录模拟证书目录，绝不触碰系统 /etc 与真实 Nginx
        const sslDir = path.join(cfg.releaseStateRoot, envKey, 'ssl');
        fs.mkdirSync(sslDir, { recursive: true });
        if (mode === 'manual' && manual) {
          const writeAtomic = (name: string, content: string, modeBits: number) => {
            const full = path.join(sslDir, name);
            const tmp = `${full}.${process.pid}.tmp`;
            fs.writeFileSync(tmp, content, { encoding: 'utf8', mode: modeBits });
            fs.renameSync(tmp, full);
            try {
              fs.chmodSync(full, modeBits);
            } catch {
              /* 忽略非关键异常 */
            }
          };
          writeAtomic('fullchain.pem', body.certPem as string, 0o644);
          writeAtomic('privkey.pem', body.keyPem as string, 0o600);
        }
      } else if (isLocal) {
        certMeta = await this.applyLocalReal(envKey, mode, domain, body, row.backendPort, ctx);
      } else {
        if (row.serverId === null || row.serverId === undefined) throw new ApiError(400, '环境未绑定 SSH 服务器');
        const ssh = await this.sshForServerId(Number(row.serverId), ctx);
        if (!ssh) throw new ApiError(400, '环境绑定的服务器不存在');
        certMeta = await this.applyRemoteReal(envKey, mode, domain, body, Number(row.backendPort), ssh, ctx);
      }

      const finalMeta = { ...(certMeta || {}), mode, updatedAt: new Date().toISOString() };
      await SysDeployEnv.update({ id: Number(row.id) }, { domain, sslMode: mode, certMeta: finalMeta } as Parameters<
        typeof SysDeployEnv.update
      >[1]);
      if (!(cfg.releaseTestMode && isLocal)) {
        appendSslEvent(true);
      } else {
        appendSslEvent(true, '测试模式写入临时证书目录并模拟生效');
      }

      const expectedHost = await this.expectedHostForEnv(row.serverId);
      let dnsCheck: Record<string, unknown> | null = null;
      if (expectedHost) {
        const resolved = await resolve4WithTimeout(domain, 2000);
        const expectedIps = net.isIPv4(expectedHost)
          ? [expectedHost]
          : (await resolve4WithTimeout(expectedHost, 2000)).ips;
        dnsCheck = {
          domain,
          expectedHost,
          expectedIps,
          resolvedIps: resolved.ips,
          matched: expectedIps.length > 0 && expectedIps.some((ip) => resolved.ips.includes(ip)),
          ...(resolved.error ? { error: resolved.error } : {}),
        };
      }

      return { ok: true, certMeta: finalMeta, domain, sslMode: mode, dnsCheck };
    } catch (err) {
      appendSslEvent(false, (err as Error)?.message || 'SSL 应用失败');
      if (err instanceof ApiError) throw err;
      throw new ApiError(400, `SSL 应用失败：${(err as Error)?.message || String(err)}`);
    } finally {
      releaseEnvTaskLock(envKey, lockToken);
    }
  }

  private async runLocalSudoScript(
    scriptPath: string,
    args: string[],
    extraEnv: Record<string, string>,
  ): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const child = spawn('sudo', ['-n', scriptPath, ...args], {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, ...extraEnv },
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c: Buffer) => {
        stdout = (stdout + c.toString('utf8')).slice(-64_000);
      });
      child.stderr.on('data', (c: Buffer) => {
        stderr = (stderr + c.toString('utf8')).slice(-8_000);
      });
      child.on('error', (err) => reject(err));
      child.on('close', (code) => {
        if (code === 0) resolve(stdout);
        else reject(new Error(stderr.trim().split(/\r?\n/).slice(-2).join(' ') || `脚本退出码 ${code}`));
      });
    });
  }

  private async applyLocalReal(
    envKey: DeployEnvKey,
    mode: SslMode,
    domain: string,
    body: Record<string, unknown>,
    port: number,
    ctx: Context,
  ): Promise<Record<string, unknown> | null> {
    const cfg = ctx.app.config.release;
    const opsDir = (cfg.deployOpsDir || '/opt/lingcraft/ops').replace(/\/$/, '');
    const scriptPath = `${opsDir}/server/ssl-apply.sh`;
    const tmpDir = path.join(cfg.releaseStateRoot, envKey, `.ssl-input-${Date.now()}-${process.pid}`);
    fs.mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
    try {
      const args = [
        '--env',
        envKey,
        '--domain',
        domain,
        '--mode',
        mode,
        '--port',
        String(Number(port) || (envKey === 'prod' ? 7001 : 7002)),
      ];
      if (mode === 'manual') {
        const certFile = path.join(tmpDir, 'upload-fullchain.pem');
        const keyFile = path.join(tmpDir, 'upload-privkey.pem');
        fs.writeFileSync(certFile, String(body.certPem), { mode: 0o600 });
        fs.writeFileSync(keyFile, String(body.keyPem), { mode: 0o600 });
        args.push('--cert-file', certFile, '--key-file', keyFile);
      }
      const stdout = await this.runLocalSudoScript(scriptPath, args, {
        RELEASE_BASE_DIR: toPosix(cfg.releaseBaseDir),
        RELEASE_TEST_MODE: 'false',
      });
      const line = stdout.trim().split(/\r?\n/).filter(Boolean).pop();
      if (line) {
        try {
          const parsed = JSON.parse(line) as { meta?: Record<string, unknown> | null };
          if (parsed.meta) return parsed.meta;
        } catch {
          /* 忽略非关键异常 */
        }
      }
      return null;
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  private async applyRemoteReal(
    envKey: DeployEnvKey,
    mode: SslMode,
    domain: string,
    body: Record<string, unknown>,
    port: number,
    ssh: SshConnectionTarget,
    ctx: Context,
  ): Promise<Record<string, unknown> | null> {
    const cfg = ctx.app.config.release;
    const basePosix = toPosix(cfg.releaseBaseDir).replace(/\/$/, '');
    const uploadDir = `${basePosix}/${envKey}/.ssl-input-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    const remoteCert = `${uploadDir}/fullchain.pem`;
    const remoteKey = `${uploadDir}/privkey.pem`;
    const opsDir = (cfg.deployOpsDir || '/opt/lingcraft/ops').replace(/\/$/, '');
    const remoteScript = `${opsDir}/server/ssl-apply.sh`;
    const sudoBash = 'exec sudo -n "$@"\n';
    try {
      await runSshRaw(ssh, { remoteCommand: `umask 077; mkdir -p ${shq(uploadDir)}`, timeoutMs: 20_000 });
      if (mode === 'manual') {
        await runSshRaw(ssh, {
          remoteCommand: `umask 077; cat > ${shq(remoteCert)}`,
          stdin: String(body.certPem),
          timeoutMs: 30_000,
        });
        await runSshRaw(ssh, {
          remoteCommand: `umask 077; cat > ${shq(remoteKey)}`,
          stdin: String(body.keyPem),
          timeoutMs: 30_000,
        });
      }
      const args = [
        remoteScript,
        '--env',
        envKey,
        '--domain',
        domain,
        '--mode',
        mode,
        '--port',
        String(port > 0 ? port : envKey === 'prod' ? 7001 : 7002),
      ];
      if (mode === 'manual') args.push('--cert-file', remoteCert, '--key-file', remoteKey);
      const result = await runSsh(ssh, { script: sudoBash, args, timeoutMs: 180_000 }).catch((err: unknown) => {
        throw new ApiError(400, `远端 SSL helper 执行失败：${(err as Error).message}`);
      });
      const line = result.stdout.trim().split(/\r?\n/).filter(Boolean).pop();
      if (line) {
        try {
          const parsed = JSON.parse(line) as { meta?: Record<string, unknown> | null };
          if (parsed.meta) return parsed.meta;
        } catch {
          /* 忽略非关键异常 */
        }
      }
      return null;
    } finally {
      // 无论成功失败都清理远端临时明文证书/私钥目录
      await runSshNode(ssh, {
        script: `try{require('node:fs').rmSync(process.argv[1],{recursive:true,force:true});}catch{}process.stdout.write('ok')`,
        args: [uploadDir],
        timeoutMs: 20_000,
      }).catch(() => undefined);
    }
  }

  private async expectedHostForEnv(serverId: bigint | number | null | undefined): Promise<string | null> {
    if (serverId === null || serverId === undefined) return null;
    const server = await SysDeployServer.findOne({ id: Number(serverId) });
    return server?.host || null;
  }

  async dnsCheck(rawEnv: unknown) {
    const envKey: DeployEnvKey = parseEnvKey(rawEnv);
    assertEnvOperationScope(envKey);
    const row = await this.releaseRegistryService.getEnvRow(envKey);
    const expectedHost = await this.expectedHostForEnv(row.serverId);
    if (!row.domain) {
      return {
        domain: '',
        expectedHost,
        expectedIps: [] as string[],
        resolvedIps: [] as string[],
        matched: false,
        error: '环境域名未配置',
      };
    }
    const resolved = await resolve4WithTimeout(row.domain, 5000);
    const expectedIps =
      expectedHost === null
        ? []
        : net.isIPv4(expectedHost)
          ? [expectedHost]
          : (await resolve4WithTimeout(expectedHost, 5000)).ips;
    return {
      domain: row.domain,
      expectedHost,
      expectedIps,
      resolvedIps: resolved.ips,
      matched: expectedIps.length > 0 && expectedIps.some((ip) => resolved.ips.includes(ip)),
      ...(resolved.error ? { error: resolved.error } : {}),
    };
  }
}
