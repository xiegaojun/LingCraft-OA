import { AccessLevel, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { rawQuery, rawQueryRows } from '../../../lib/raw_query.ts';
import { requireObject } from '../../../lib/validation.ts';
import { decryptSecret, encryptSecret } from '../lib/credential_crypto.ts';
import { runSsh, type SshConnectionTarget } from '../lib/ssh_executor.ts';
import { SysDeployEnv } from '../model/SysDeployEnv.ts';
import { SysDeployServer, type DeployAuthType } from '../model/SysDeployServer.ts';

export interface ReleaseConfigShape {
  releaseBaseDir: string;
  releaseStateRoot: string;
  releaseTestMode: boolean;
  deployOpsDir: string;
  deploySecretKey: string;
}

interface LoggerLike {
  warn(message: string, ...args: unknown[]): void;
}

const HOST_PATTERN = /^[A-Za-z0-9][A-Za-z0-9.:-]{0,254}$/;
const USERNAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const MAX_SECRET_LENGTH = 32 * 1024;

function isValidPort(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535;
}

function parsePositiveId(raw: string | number): number {
  const id = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isInteger(id) || id <= 0 || String(raw).trim() === '') {
    throw new ApiError(400, 'ID 参数不正确');
  }
  return id;
}

function validateName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 64) {
    throw new ApiError(400, '服务器名称须为 1–64 个字符');
  }
  return value.trim();
}

function validateHost(value: unknown): string {
  if (typeof value !== 'string' || value.length > 255 || !HOST_PATTERN.test(value) || value.startsWith('-')) {
    throw new ApiError(400, '服务器主机格式不正确（仅支持主机名或 IP，且不以 - 开头）');
  }
  return value;
}

function validateUsername(value: unknown): string {
  if (typeof value !== 'string' || !USERNAME_PATTERN.test(value)) {
    throw new ApiError(400, 'SSH 账号格式不正确（仅允许字母数字、点、下划线、连字符且不以 - 开头）');
  }
  return value;
}

function validateAuthType(value: unknown): DeployAuthType {
  if (value !== 'password' && value !== 'key') {
    throw new ApiError(400, '认证方式仅支持 password 或 key');
  }
  return value;
}

function validateRemark(value: unknown): string {
  if (typeof value !== 'string' || value.length > 255) {
    throw new ApiError(400, '备注须为不超过 255 字符的字符串');
  }
  return value;
}

function validateSecretText(value: unknown): string {
  if (typeof value !== 'string' || value.length > MAX_SECRET_LENGTH) {
    throw new ApiError(400, '凭据内容不合法或超过 32KB 限制');
  }
  return value;
}

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class ReleaseServerService {
  private fallbackKeyWarned = false;

  /** 解析凭据加密密钥材料：优先 DEPLOY_SECRET_KEY，未配置回退 JWT_SECRET 并仅告警一次 */
  private secretMaterial(cfg: ReleaseConfigShape, jwtSecret: string, logger?: LoggerLike): string {
    if (cfg.deploySecretKey) {
      return cfg.deploySecretKey;
    }
    if (!this.fallbackKeyWarned) {
      this.fallbackKeyWarned = true;
      logger?.warn(
        '[release] DEPLOY_SECRET_KEY 未配置，暂使用 JWT_SECRET 派生 SSH 凭据加密密钥；生产环境务必配置独立 DEPLOY_SECRET_KEY',
      );
    }
    return jwtSecret;
  }

  /** 非敏感服务器 DTO：绝不包含 secretEnc 明文或密文（主机指纹为公开信息，可返回） */
  toServerDto(row: SysDeployServer) {
    const hasSecret = Boolean(row.secretEnc);
    return {
      id: Number(row.id),
      name: row.name,
      host: row.host,
      sshPort: Number(row.sshPort),
      username: row.username,
      authType: row.authType as DeployAuthType,
      hasSecret,
      secretStatus: hasSecret ? '已设置' : '未设置',
      hostKeyFingerprint: row.hostKeyFingerprint ?? null,
      remark: row.remark ?? '',
      createdAt: toIso(row.createdAt),
      updatedAt: toIso(row.updatedAt),
    };
  }

  /**
   * 构造统一 SSH 连接目标（ADR-0021）：解密凭据并挂接主机密钥 TOFU 持久化回调；
   * 所有远端目标构造点（发布/初始化/SSL/只读采集）统一复用本方法，保证主机指纹校验与学习一致。
   */
  buildSshTarget(
    row: SysDeployServer,
    cfg: ReleaseConfigShape,
    jwtSecret: string,
    logger?: LoggerLike,
  ): SshConnectionTarget {
    const serverId = Number(row.id);
    const host = row.host;
    const sshPort = Number(row.sshPort);
    const secret = this.decryptServerSecret(row, cfg, jwtSecret, logger);
    return {
      host,
      sshPort,
      username: row.username,
      authType: row.authType,
      secret,
      hostKeyFingerprint: row.hostKeyFingerprint ?? null,
      onHostKeyLearned: async (fingerprint: string) => {
        await this.persistLearnedHostKey(serverId, host, sshPort, fingerprint);
      },
    };
  }

  /**
   * 首次连接学习到主机指纹后持久化：仅当库中指纹仍为空且 host/sshPort 未变时条件写入（参数化 SQL），
   * 写后回读确认；若并发已被写成不同指纹则拒绝本次连接。
   */
  private async persistLearnedHostKey(
    serverId: number,
    host: string,
    sshPort: number,
    fingerprint: string,
  ): Promise<void> {
    await rawQuery(
      SysDeployServer,
      'UPDATE `sys_deploy_server` SET `host_key_fingerprint` = ? WHERE `id` = ? AND `host` = ? AND `ssh_port` = ? AND `host_key_fingerprint` IS NULL',
      [fingerprint, serverId, host, sshPort],
    );
    const rows = rawQueryRows(
      await rawQuery(
        SysDeployServer,
        'SELECT `host_key_fingerprint` AS host_key_fingerprint FROM `sys_deploy_server` WHERE `id` = ? LIMIT 1',
        [serverId],
      ),
    );
    const storedRaw = rows.length > 0 ? rows[0].host_key_fingerprint : null;
    const stored = storedRaw === null || storedRaw === undefined ? null : String(storedRaw);
    if (stored === fingerprint) return;
    if (stored) {
      throw new ApiError(
        502,
        `SSH 主机指纹并发写入冲突：库中已记录 ${stored}，本次连接学习到 ${fingerprint}，已拒绝连接；请人工核对服务器身份`,
      );
    }
    throw new ApiError(502, 'SSH 主机指纹持久化失败：服务器记录不存在或主机/端口配置已变更');
  }

  async listServers() {
    const rows = await SysDeployServer.find().order('id', 'asc');
    return rows.map((row) => this.toServerDto(row));
  }

  async createServer(input: unknown, cfg: ReleaseConfigShape, jwtSecret: string, logger?: LoggerLike) {
    const body = requireObject(input);
    const name = validateName(body.name);
    const host = validateHost(body.host);
    if (body.sshPort !== undefined && !isValidPort(body.sshPort)) {
      throw new ApiError(400, 'SSH 端口须为 1–65535 的整数');
    }
    const sshPort = body.sshPort === undefined ? 22 : (body.sshPort as number);
    const username = body.username === undefined ? 'lingcraft-deploy' : validateUsername(body.username);
    const authType = body.authType === undefined ? 'key' : validateAuthType(body.authType);
    const remark = body.remark === undefined ? '' : validateRemark(body.remark);

    let secretEnc: string | null = null;
    if (body.secret !== undefined && body.secret !== null) {
      const secret = validateSecretText(body.secret);
      if (secret) {
        secretEnc = encryptSecret(secret, this.secretMaterial(cfg, jwtSecret, logger));
      }
    }

    const created = await SysDeployServer.create({
      name,
      host,
      sshPort,
      username,
      authType,
      secretEnc,
      remark,
    });
    return this.toServerDto(created);
  }

  async updateServer(rawId: string, input: unknown, cfg: ReleaseConfigShape, jwtSecret: string, logger?: LoggerLike) {
    const id = parsePositiveId(rawId);
    const row = await SysDeployServer.findOne({ id });
    if (!row) {
      throw new ApiError(404, '服务器不存在');
    }
    const body = requireObject(input);
    const patch: Record<string, unknown> = {};
    let nextHost = row.host;
    let nextPort = Number(row.sshPort);
    if ('name' in body) patch.name = validateName(body.name);
    if ('host' in body) {
      nextHost = validateHost(body.host);
      patch.host = nextHost;
    }
    if ('sshPort' in body) {
      if (!isValidPort(body.sshPort)) throw new ApiError(400, 'SSH 端口须为 1–65535 的整数');
      nextPort = body.sshPort;
      patch.sshPort = nextPort;
    }
    if ('username' in body) patch.username = validateUsername(body.username);
    if ('authType' in body) patch.authType = validateAuthType(body.authType);
    if ('remark' in body) patch.remark = validateRemark(body.remark);
    // 主机或端口变更意味着对端身份可能变化，自动清空已信任指纹；clearHostKey 供服务器合法重装换 key 后人工重置
    if (nextHost !== row.host || nextPort !== Number(row.sshPort)) {
      patch.hostKeyFingerprint = null;
    }
    if (body.clearHostKey === true) {
      patch.hostKeyFingerprint = null;
    }

    if (body.clearSecret === true) {
      patch.secretEnc = null;
    } else if (body.secret !== undefined && body.secret !== null && body.secret !== '') {
      const secret = validateSecretText(body.secret);
      patch.secretEnc = encryptSecret(secret, this.secretMaterial(cfg, jwtSecret, logger));
    } else if (body.secret !== undefined && body.secret !== null && typeof body.secret !== 'string') {
      throw new ApiError(400, '凭据内容格式不正确');
    }

    if (Object.keys(patch).length > 0) {
      await SysDeployServer.update({ id }, patch as Parameters<typeof SysDeployServer.update>[1]);
    }
    const fresh = await SysDeployServer.findOne({ id });
    return this.toServerDto(fresh!);
  }

  async deleteServer(rawId: string): Promise<null> {
    const id = parsePositiveId(rawId);
    const row = await SysDeployServer.findOne({ id });
    if (!row) {
      throw new ApiError(404, '服务器不存在');
    }
    const bindings = await SysDeployEnv.find({ serverId: id });
    if (bindings.length > 0) {
      throw new ApiError(400, '请先解除环境目标绑定');
    }
    await row.remove(true);
    return null;
  }

  async testServerSsh(rawId: string, cfg: ReleaseConfigShape, jwtSecret: string, logger?: LoggerLike) {
    const id = parsePositiveId(rawId);
    const row = await SysDeployServer.findOne({ id });
    if (!row) {
      throw new ApiError(404, '服务器不存在');
    }
    const startedAt = Date.now();
    await runSsh(this.buildSshTarget(row, cfg, jwtSecret, logger), {
      script: "printf 'ok\\n'\n",
      timeoutMs: 20_000,
    });
    return { ok: true, message: 'SSH 连接成功', latencyMs: Date.now() - startedAt };
  }

  /** 内部使用：解密指定服务器的凭据（供远端只读采集，绝不外泄） */
  decryptServerSecret(
    row: SysDeployServer,
    cfg: ReleaseConfigShape,
    jwtSecret: string,
    logger?: LoggerLike,
  ): string | undefined {
    if (!row.secretEnc) return undefined;
    return decryptSecret(row.secretEnc, this.secretMaterial(cfg, jwtSecret, logger));
  }
}
