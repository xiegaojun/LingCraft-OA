import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough, type Readable, type Writable } from 'node:stream';
import { Client, type ClientChannel, type ConnectConfig, type SFTPWrapper } from 'ssh2';
import { ApiError } from '../../../lib/api_response.ts';

/** SSH 目标连接信息（secret 为已解密的密码或私钥明文，仅存在于内存） */
export interface SshConnectionTarget {
  host: string;
  sshPort: number;
  username: string;
  authType: 'password' | 'key';
  secret?: string | null;
  /** 已持久化的主机密钥指纹（OpenSSH 风格 `SHA256:<base64 无填充>`）；为空时首次连接按 TOFU 学习 */
  hostKeyFingerprint?: string | null;
  /** 首次连接学习到主机指纹后 await 持久化（失败则拒绝连接，fail-closed） */
  onHostKeyLearned?: (fingerprint: string) => Promise<void> | void;
}

export interface SshRunOptions {
  /** 固定写死的远端 bash 脚本（通过 stdin 传给 `bash -s`），禁止拼接未校验用户输入 */
  script: string;
  /** 仅允许白名单正则校验后的参数（releaseId / taskId / envKey 等），统一经 shq 转义后作为 bash $1/$2 位置参数 */
  args?: string[];
  timeoutMs?: number;
  maxOutputBytes?: number;
}

export interface SshRunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface SshRawOptions {
  /** 固定远端命令字符串；任何动态部分必须由调用方先 shq 或经白名单正则校验 */
  remoteCommand: string;
  stdin?: Buffer | string | Readable;
  stdoutFile?: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  /** 为 true 时非 0 退出码不抛错，返回 { code, stdout, stderr } 供 wrapper 解析 JSON 错误契约 */
  allowNonZero?: boolean;
}

export interface SshUploadOptions {
  timeoutMs?: number;
  onProgress?: (transferredBytes: number, totalBytes: number) => void;
}

const SAFE_HOST_PATTERN = /^[A-Za-z0-9][A-Za-z0-9.:-]{0,254}$/;
const SAFE_USER_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

const CONNECT_READY_TIMEOUT_MS = 10_000;
const KEEPALIVE_INTERVAL_MS = 15_000;
const KEEPALIVE_COUNT_MAX = 3;
const CONNECTION_IDLE_TTL_MS = 60_000;
const DEFAULT_UPLOAD_TIMEOUT_MS = 10 * 60_000;

/** POSIX shell 单引号转义（对已通过正则的值仍统一走 shq） */
export function shq(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function sanitizeOutput(text: string, secret?: string | null): string {
  let out = text;
  if (secret && secret.length >= 3) {
    out = out.split(secret).join('***');
  }
  return out
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, 500);
}

interface PooledConnection {
  key: string;
  baseKey: string;
  client: Client;
  target: SshConnectionTarget;
  hostKeyFingerprint: string | null;
  ready: Promise<void>;
  state: 'connecting' | 'ready' | 'retired' | 'closed';
  activeChannels: number;
  idleTimer: NodeJS.Timeout | null;
  lastError: string | null;
}

/** 操作总超时（内部用于区分超时与普通失败，对外仍是 ApiError 502） */
class SshTimeoutError extends ApiError {
  constructor(message: string) {
    super(502, message);
  }
}

/** 连接建立失败（握手/认证/套接字等），上传等重试逻辑不重试此类错误 */
class SshConnectError extends ApiError {
  constructor(message: string, status = 502) {
    super(status, message);
  }
}

/** 主机密钥指纹校验/持久化失败（TOFU fail-closed），任何重试逻辑都不应重试 */
class SshHostKeyError extends ApiError {
  constructor(message: string, status = 502) {
    super(status, message);
  }
}

function isRetryableUploadError(err: unknown): boolean {
  if (err instanceof SshTimeoutError || err instanceof SshHostKeyError || err instanceof SshConnectError) {
    return false;
  }
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  // 超时消息兜底：即使是非 SshTimeoutError 的超时错误也不做无意义重试
  if (/超时|timed?\s*out/i.test(message)) return false;
  if (err instanceof ApiError) {
    if (message.includes('主机密钥指纹') || message.includes('主机指纹')) return false;
    if (/authentication|permission denied|认证失败/i.test(message)) return false;
  }
  return true;
}

const connectionPool = new Map<string, PooledConnection>();
/** 所有存活连接（含已退役但仍有在途通道、或 TOFU 重键冲突未入池的连接），供关停与清理遍历 */
const allConnections = new Set<PooledConnection>();

/** OpenSSH 风格主机密钥指纹：对 host key blob 做 SHA-256，输出 `SHA256:<base64 无填充>` */
function computeHostKeyFingerprint(hostKey: Buffer): string {
  const digest = crypto.createHash('sha256').update(hostKey).digest('base64').replace(/=+$/g, '');
  return `SHA256:${digest}`;
}

function hostKeyMismatchError(expected: string, actual: string): SshHostKeyError {
  return new SshHostKeyError(
    `SSH 主机密钥指纹不匹配：期望 ${expected}，实际 ${actual}；可能存在中间人攻击或服务器已重装，请人工核对服务器身份后重置主机指纹`,
  );
}

function validateTarget(target: SshConnectionTarget): void {
  if (!SAFE_HOST_PATTERN.test(target.host) || !SAFE_USER_PATTERN.test(target.username)) {
    throw new ApiError(400, 'SSH 目标主机或账号格式不合法');
  }
  if (!Number.isInteger(target.sshPort) || target.sshPort < 1 || target.sshPort > 65535) {
    throw new ApiError(400, 'SSH 端口不合法');
  }
}

function connectionBaseKey(target: SshConnectionTarget): string {
  const secretDigest = crypto
    .createHash('sha256')
    .update(`${target.authType}\u0000${target.secret ?? ''}`)
    .digest('hex');
  return `${target.host}|${target.sshPort}|${target.username}|${target.authType}|${secretDigest}`;
}

/** 按 baseKey 查找可复用的存活连接（目标未固定指纹时复用已学习指纹的条目，不依赖回写调用方 target） */
function findReusableConnectionByBaseKey(baseKey: string): PooledConnection | undefined {
  let fallback: PooledConnection | undefined;
  for (const entry of connectionPool.values()) {
    if (entry.baseKey !== baseKey) continue;
    if (entry.state === 'retired' || entry.state === 'closed') continue;
    if (entry.state === 'ready') return entry;
    if (!fallback) fallback = entry;
  }
  return fallback;
}

function clearIdleTimer(entry: PooledConnection): void {
  if (entry.idleTimer) {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
  }
}

function removeFromPool(entry: PooledConnection): void {
  if (connectionPool.get(entry.key) === entry) {
    connectionPool.delete(entry.key);
  }
}

function markClosed(entry: PooledConnection): void {
  entry.state = 'closed';
  clearIdleTimer(entry);
  removeFromPool(entry);
  allConnections.delete(entry);
}

/** 立即关闭并销毁整条连接（空闲回收 / 连接级错误 / 进程关停；在途通道由 ssh2 统一失败） */
function finalizeClose(entry: PooledConnection): void {
  markClosed(entry);
  try {
    entry.client.destroy();
  } catch {
    // 忽略连接已关闭时的销毁异常
  }
}

function scheduleIdleClose(entry: PooledConnection): void {
  if (entry.state !== 'ready' || entry.activeChannels > 0) return;
  clearIdleTimer(entry);
  entry.idleTimer = setTimeout(() => {
    entry.idleTimer = null;
    if (entry.state !== 'ready' || entry.activeChannels > 0) return;
    finalizeClose(entry);
  }, CONNECTION_IDLE_TTL_MS);
  entry.idleTimer.unref();
}

/**
 * 退役连接：从连接池移除，禁止新通道复用；若仍有其他在途通道则等待 activeChannels 归零后再销毁，
 * 避免单通道超时/错误误杀同连接上的并发通道。仅对通道级失败（超时/通道错误/上传失败）使用。
 */
function retireConnection(entry: PooledConnection): void {
  if (entry.state === 'closed') return;
  if (entry.state === 'retired') {
    if (entry.activeChannels === 0) finalizeClose(entry);
    return;
  }
  entry.state = 'retired';
  clearIdleTimer(entry);
  removeFromPool(entry);
  if (entry.activeChannels === 0) finalizeClose(entry);
}

function beginChannel(entry: PooledConnection): void {
  entry.activeChannels += 1;
  clearIdleTimer(entry);
}

function endChannel(entry: PooledConnection, retire = false): void {
  entry.activeChannels = Math.max(0, entry.activeChannels - 1);
  if (retire) {
    retireConnection(entry);
    return;
  }
  if (entry.state === 'retired') {
    if (entry.activeChannels === 0) finalizeClose(entry);
    return;
  }
  if (entry.state === 'ready') {
    scheduleIdleClose(entry);
  }
}

function raceWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  makeTimeoutError: () => SshTimeoutError,
  onLateResolve?: (value: T) => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(
      () => {
        if (settled) return;
        settled = true;
        promise.then(
          (value) => {
            try {
              onLateResolve?.(value);
            } catch {
              // 忽略晚到清理异常
            }
          },
          () => undefined,
        );
        reject(makeTimeoutError());
      },
      Math.max(1, timeoutMs),
    );
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

interface ChannelLease {
  entry: PooledConnection;
  reused: boolean;
  release: (retire?: boolean) => void;
}

function createChannelLease(entry: PooledConnection, reused: boolean): ChannelLease {
  beginChannel(entry);
  let released = false;
  return {
    entry,
    reused,
    release: (retire = false) => {
      if (released) return;
      released = true;
      endChannel(entry, retire);
    },
  };
}

async function acquireLeaseWithDeadline(
  target: SshConnectionTarget,
  deadlineMs: number,
  timeoutError: () => SshTimeoutError,
): Promise<ChannelLease> {
  const remaining = deadlineMs - Date.now();
  if (remaining <= 0) throw timeoutError();
  const acquired = await raceWithTimeout(acquireConnection(target), remaining, timeoutError, (late) => {
    if (late.entry.state === 'ready' && late.entry.activeChannels === 0) {
      scheduleIdleClose(late.entry);
    }
  });
  return createChannelLease(acquired.entry, acquired.reused);
}

/**
 * 获取（或建立）同目标复用连接；主机密钥校验在 SSH 握手阶段、认证之前完成。
 * reused 表示本次命中连接池已有连接（通道打开立即失败时上层据此剔除旧连接并重试一次）。
 */
async function acquireConnection(target: SshConnectionTarget): Promise<{ entry: PooledConnection; reused: boolean }> {
  validateTarget(target);
  const baseKey = connectionBaseKey(target);
  const expectedFingerprint = (target.hostKeyFingerprint ?? '').trim() || null;
  const key = `${baseKey}|${expectedFingerprint ?? ''}`;
  let existing = connectionPool.get(key);
  if (!existing && !expectedFingerprint) {
    // 首次 TOFU 学习后不回写调用方 target.hostKeyFingerprint：按 baseKey 查找已有已学习指纹的连接复用
    existing = findReusableConnectionByBaseKey(baseKey);
  }
  if (existing) {
    if (existing.state === 'retired' || existing.state === 'closed') {
      removeFromPool(existing);
    } else {
      clearIdleTimer(existing);
      await existing.ready;
      if (existing.state === 'ready') {
        clearIdleTimer(existing);
        return { entry: existing, reused: true };
      }
      // 池中连接在就绪后已失效：移除旧连接（退役连接等待在途通道结束销毁），落到新建连接（池命中失效重试）
      removeFromPool(existing);
      clearIdleTimer(existing);
      if (existing.activeChannels === 0) {
        finalizeClose(existing);
      }
    }
  }

  const secret = target.secret ?? '';
  let agentPath: string | undefined;
  if (target.authType === 'key' && !secret.trim()) {
    const authSock = process.env.SSH_AUTH_SOCK?.trim();
    if (!authSock) {
      throw new SshConnectError('SSH 密钥认证未配置私钥，且未检测到 ssh-agent（SSH_AUTH_SOCK）');
    }
    agentPath = authSock;
  }
  const client = new Client();
  let verifiedFingerprint: string | null = null;
  let verifyError: ApiError | null = null;
  let readySettled = false;
  let resolveReady!: () => void;
  let rejectReady!: (err: Error) => void;

  const entry: PooledConnection = {
    key,
    baseKey,
    client,
    target,
    hostKeyFingerprint: expectedFingerprint,
    ready: Promise.resolve(),
    state: 'connecting',
    activeChannels: 0,
    idleTimer: null,
    lastError: null,
  };
  entry.ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  // 并发复用同一握手 promise 时避免无人消费的拒绝触发 unhandledRejection（调用方仍 await 原 promise 拿到拒绝）
  entry.ready.catch(() => undefined);

  const sanitize = (text: string) => sanitizeOutput(text, secret);
  const toConnectError = (raw: unknown): ApiError => {
    if (verifyError) {
      return new SshHostKeyError(sanitize(verifyError.message), verifyError.status);
    }
    if (raw instanceof SshHostKeyError) {
      return new SshHostKeyError(sanitize(raw.message), raw.status);
    }
    if (raw instanceof SshConnectError) {
      return new SshConnectError(sanitize(raw.message), raw.status);
    }
    if (raw instanceof ApiError) {
      return new SshConnectError(sanitize(raw.message), raw.status);
    }
    const message = sanitize((raw as Error)?.message || String(raw));
    return new SshConnectError(`SSH 连接失败：${message}`);
  };

  const failConnect = (raw: unknown) => {
    if (readySettled) return;
    readySettled = true;
    const error = toConnectError(raw);
    entry.lastError = error.message;
    markClosed(entry);
    try {
      client.destroy();
    } catch {
      // 忽略销毁异常
    }
    rejectReady(error);
  };

  const hostVerifier = (hostKey: Buffer, verify: (permitted: boolean) => void): void => {
    void (async () => {
      const respond = (permitted: boolean) => {
        // 不能因 readySettled 跳过校验：连接 ready 后 rekey 仍会调用 hostVerifier 并等待 verify 回调
        if (entry.state === 'closed') return;
        try {
          verify(permitted);
        } catch {
          // 连接可能已清理/协议已销毁，忽略 verify 抛错，避免 unhandledRejection
        }
      };
      try {
        if (!Buffer.isBuffer(hostKey)) {
          throw new Error('无效的主机密钥数据');
        }
        const actual = computeHostKeyFingerprint(hostKey);
        if (verifiedFingerprint) {
          if (actual !== verifiedFingerprint) {
            verifyError = hostKeyMismatchError(verifiedFingerprint, actual);
            respond(false);
            return;
          }
          respond(true);
          return;
        }
        if (expectedFingerprint) {
          if (actual !== expectedFingerprint) {
            verifyError = hostKeyMismatchError(expectedFingerprint, actual);
            respond(false);
            return;
          }
          verifiedFingerprint = actual;
          entry.hostKeyFingerprint = actual;
          respond(true);
          return;
        }
        // 首次连接（TOFU）：先 await 持久化成功（失败即拒绝），再允许认证发送凭据
        if (target.onHostKeyLearned) {
          await target.onHostKeyLearned(actual);
        }
        verifiedFingerprint = actual;
        entry.hostKeyFingerprint = actual;
        respond(true);
      } catch (err) {
        verifyError =
          err instanceof ApiError
            ? err
            : new SshHostKeyError(`SSH 主机指纹持久化失败：${sanitize((err as Error)?.message || String(err))}`);
        respond(false);
      }
    })().catch(() => undefined);
  };

  const connectConfig: ConnectConfig = {
    host: target.host,
    port: target.sshPort,
    username: target.username,
    readyTimeout: CONNECT_READY_TIMEOUT_MS,
    keepaliveInterval: KEEPALIVE_INTERVAL_MS,
    keepaliveCountMax: KEEPALIVE_COUNT_MAX,
    hostVerifier,
  };
  if (target.authType === 'password') {
    connectConfig.password = secret;
  } else if (secret.trim()) {
    connectConfig.privateKey = secret;
  } else if (agentPath) {
    connectConfig.agent = agentPath;
  }

  client.on('ready', () => {
    if (readySettled || entry.state !== 'connecting') {
      if (!readySettled) {
        failConnect(new SshConnectError('SSH 连接已关闭'));
      } else {
        try {
          client.end();
        } catch {
          // 忽略
        }
      }
      return;
    }
    readySettled = true;
    entry.state = 'ready';
    // 首次 TOFU 学习到指纹后重键连接池条目，便于同一目标后续连接直接复用；冲突未入池时由空闲关闭兜底回收
    if (entry.hostKeyFingerprint && entry.hostKeyFingerprint !== (expectedFingerprint ?? '')) {
      const learnedKey = `${baseKey}|${entry.hostKeyFingerprint}`;
      removeFromPool(entry);
      entry.key = learnedKey;
      if (!connectionPool.has(learnedKey)) {
        connectionPool.set(learnedKey, entry);
      }
    }
    resolveReady();
    if (entry.activeChannels === 0) scheduleIdleClose(entry);
  });

  client.on('error', (err: Error) => {
    entry.lastError = sanitize(err?.message || String(err));
    if (!readySettled) {
      failConnect(err);
      return;
    }
    // 连接级错误（套接字/keepalive 等）立即销毁整条连接
    finalizeClose(entry);
  });

  client.on('close', () => {
    if (!readySettled) {
      failConnect(new Error('SSH 握手完成前连接已关闭'));
      return;
    }
    if (entry.state !== 'closed') {
      markClosed(entry);
    }
  });

  connectionPool.set(key, entry);
  allConnections.add(entry);
  try {
    client.connect(connectConfig);
  } catch (err) {
    failConnect(err);
  }
  await entry.ready;
  if (entry.state !== 'ready') {
    throw new SshConnectError('SSH 连接已关闭');
  }
  return { entry, reused: false };
}

/** 关闭并清理全部 SSH 连接（含退役等待在途通道的连接与未入池连接；测试 / 进程关停使用） */
export function closeAllSshConnections(): void {
  for (const entry of [...allConnections]) {
    finalizeClose(entry);
  }
  connectionPool.clear();
  allConnections.clear();
}

interface ExecChannelHandle {
  entry: PooledConnection;
  channel: ClientChannel;
  release: (retireConnection?: boolean) => void;
}

async function openExecChannel(
  target: SshConnectionTarget,
  remoteCommand: string,
  options: { deadlineMs: number; timeoutError: () => SshTimeoutError; errorPrefix?: string },
): Promise<ExecChannelHandle> {
  const secret = target.secret ?? '';
  const errorPrefix = options.errorPrefix ?? 'SSH 执行失败';
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const lease = await acquireLeaseWithDeadline(target, options.deadlineMs, options.timeoutError);
    const remaining = options.deadlineMs - Date.now();
    if (remaining <= 0) {
      lease.release(true);
      throw options.timeoutError();
    }
    try {
      const openPromise = new Promise<ClientChannel>((resolve, reject) => {
        try {
          lease.entry.client.exec(remoteCommand, (err, channel) => {
            if (err) reject(err);
            else resolve(channel);
          });
        } catch (err) {
          reject(err);
        }
      });
      const channel = await raceWithTimeout(openPromise, remaining, options.timeoutError, (lateChannel) => {
        try {
          lateChannel.on('error', () => undefined);
          lateChannel.destroy();
        } catch {
          // 忽略晚到通道清理异常
        }
      });
      if (Date.now() >= options.deadlineMs) {
        try {
          channel.on('error', () => undefined);
          channel.destroy();
        } catch {
          // 忽略
        }
        lease.release(true);
        throw options.timeoutError();
      }
      return { entry: lease.entry, channel, release: lease.release };
    } catch (err) {
      if (err instanceof SshTimeoutError) {
        lease.release(true);
        throw err;
      }
      if (lease.reused && attempt === 0 && lease.entry.state === 'ready') {
        // 仅当复用连接仍健康（如服务端拒绝 session/exec，命令可确认尚未执行）时剔除旧连接重试一次；
        // 若连接已 closed/retired（命令可能已发出后断链）不得重试，避免重复执行非幂等远端命令
        lease.release(true);
        continue;
      }
      lease.release(false);
      throw new ApiError(502, `${errorPrefix}：${sanitizeOutput((err as Error)?.message || String(err), secret)}`);
    }
  }
  throw options.timeoutError();
}

/**
 * 经 ssh2 纯 JS 连接执行远端命令并处理 stdin / stdout / stderr / timeout / 输出截断；
 * 非 0 退出码默认抛 ApiError(502)，allowNonZero=true 时原样返回。
 */
export async function runSshRaw(target: SshConnectionTarget, options: SshRawOptions): Promise<SshRunResult> {
  const timeoutMs = options.timeoutMs ?? 120_000;
  const maxOutputBytes = options.maxOutputBytes ?? 4 * 1024 * 1024;
  const secret = target.secret ?? '';
  const deadlineMs = Date.now() + timeoutMs;
  const makeTimeoutError = () => new SshTimeoutError(`SSH 连接或执行超时（${Math.round(timeoutMs / 1000)}s）`);
  const { entry, channel, release } = await openExecChannel(target, options.remoteCommand, {
    deadlineMs,
    timeoutError: makeTimeoutError,
  });
  const remainingMs = deadlineMs - Date.now();
  if (remainingMs <= 0) {
    try {
      channel.on('error', () => undefined);
      channel.destroy();
    } catch {
      // 忽略
    }
    release(true);
    throw makeTimeoutError();
  }

  return new Promise<SshRunResult>((resolve, reject) => {
    let settled = false;
    let exitCode: number | null = null;
    let channelClosed = false;
    let fileDone = !options.stdoutFile;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let fileStream: fs.WriteStream | null = null;

    const detachStdin = () => {
      const stdin = options.stdin;
      if (stdin && typeof stdin !== 'string' && !Buffer.isBuffer(stdin)) {
        try {
          stdin.unpipe(channel);
        } catch {
          // 忽略解绑异常
        }
      }
    };

    const fail = (err: Error, retireConnection = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      detachStdin();
      try {
        channel.destroy();
      } catch {
        // 忽略通道销毁异常
      }
      if (fileStream) {
        try {
          fileStream.destroy();
        } catch {
          // 忽略文件流销毁异常
        }
      }
      release(retireConnection);
      reject(err);
    };

    const complete = () => {
      if (settled) return;
      if (!channelClosed || !fileDone) return;
      settled = true;
      clearTimeout(timer);
      detachStdin();
      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8');
      release(false);
      if (exitCode === null) {
        const reason = entry.lastError ? sanitizeOutput(entry.lastError, secret) : '连接已中断';
        reject(new ApiError(502, `SSH 连接中断：${reason}`));
        return;
      }
      if (exitCode !== 0 && !options.allowNonZero) {
        const detail = sanitizeOutput(stderr || stdout, secret);
        reject(new ApiError(502, `SSH 执行失败（退出码 ${exitCode}）${detail ? `：${detail}` : ''}`));
        return;
      }
      resolve({ code: exitCode, stdout, stderr });
    };

    const timer = setTimeout(() => {
      fail(makeTimeoutError(), true);
    }, remainingMs);

    const collectStderr = (chunk: Buffer) => {
      if (stderrBytes < maxOutputBytes) {
        stderrChunks.push(chunk.subarray(0, maxOutputBytes - stderrBytes));
        stderrBytes += chunk.length;
      }
    };

    channel.stderr.on('data', collectStderr);
    channel.stderr.on('error', () => undefined);
    channel.on('exit', (code: number | null) => {
      if (typeof code === 'number') exitCode = code;
    });
    channel.on('error', (err: Error) => {
      // 通道级错误：仅销毁当前通道并退役连接，等待其他在途通道结束再销毁连接
      fail(new ApiError(502, `SSH 执行失败：${sanitizeOutput(err.message, secret)}`), true);
    });
    channel.on('close', (code?: number | null) => {
      if (typeof code === 'number' && exitCode === null) exitCode = code;
      channelClosed = true;
      if (fileStream && !fileStream.writableEnded) {
        fileStream.end();
      }
      complete();
    });

    try {
      if (options.stdoutFile) {
        fs.mkdirSync(path.dirname(options.stdoutFile), { recursive: true });
        const stream = fs.createWriteStream(options.stdoutFile);
        fileStream = stream;
        stream.on('error', (err) => {
          // 本地写盘失败：仅销毁当前通道，不退役健康连接
          fail(new ApiError(502, `写入本地文件失败：${sanitizeOutput(err.message, secret)}`), false);
        });
        stream.on('finish', () => {
          fileDone = true;
          complete();
        });
        channel.pipe(stream);
      } else {
        channel.on('data', (chunk: Buffer) => {
          if (stdoutBytes < maxOutputBytes) {
            stdoutChunks.push(chunk.subarray(0, maxOutputBytes - stdoutBytes));
            stdoutBytes += chunk.length;
          }
        });
      }
    } catch (err) {
      fail(
        new ApiError(502, `写入本地文件失败：${sanitizeOutput((err as Error)?.message || String(err), secret)}`),
        false,
      );
      return;
    }

    try {
      const stdin = options.stdin;
      if (stdin !== undefined && stdin !== null) {
        if (typeof stdin === 'string' || Buffer.isBuffer(stdin)) {
          channel.end(stdin);
        } else {
          stdin.on('error', (err: Error) => {
            // stdin 本地读取错误：仅销毁当前通道，不退役健康连接
            fail(err, false);
          });
          stdin.pipe(channel);
        }
      } else {
        channel.end();
      }
    } catch (err) {
      fail(new ApiError(502, `SSH 执行失败：${sanitizeOutput((err as Error)?.message || String(err), secret)}`), false);
    }
  });
}

/**
 * 通过 ssh2 执行远端 bash 脚本：脚本经 stdin 传给 `bash -s`，args 经 shq 转义为位置参数。
 */
export async function runSsh(target: SshConnectionTarget, options: SshRunOptions): Promise<SshRunResult> {
  const remoteCommand =
    options.args && options.args.length > 0 ? `bash -s -- ${options.args.map((arg) => shq(arg)).join(' ')}` : 'bash -s';
  return runSshRaw(target, {
    remoteCommand,
    stdin: options.script,
    timeoutMs: options.timeoutMs ?? 30_000,
    maxOutputBytes: options.maxOutputBytes ?? 1024 * 1024,
  });
}

/**
 * 在远端运行固定 Node 脚本（可选 args 与 stdin JSON 数据）。
 * 脚本内容只通过 SSH 原始 stdin/临时文件传输，绝不放进 argv，避免 Windows/MSYS 命令行解析吃掉正则反斜杠；
 * 通过 prelude 注入 process.argv[1..] 保持调用方原有的 argv 下标约定。
 */
export async function runSshNode(
  target: SshConnectionTarget,
  options: {
    script: string;
    args?: string[];
    input?: string | Buffer;
    timeoutMs?: number;
    /** 大输出（如只读 dump 流）直接落盘，不进入 stdout 内存缓冲 */
    stdoutFile?: string;
  },
): Promise<SshRunResult> {
  const argsJson = JSON.stringify(options.args ?? []).replace(/</g, '\\u003c');
  const body = `process.argv.splice(1, 0, ...${argsJson});\n${options.script}`;
  const timeoutMs = options.timeoutMs ?? 30_000;

  if (options.input === undefined || options.input === null || options.input === '') {
    return runSshRaw(target, {
      remoteCommand: 'node --input-type=commonjs',
      stdin: body,
      timeoutMs,
      stdoutFile: options.stdoutFile,
    });
  }

  const rand = crypto.randomBytes(12).toString('hex');
  const remoteTmp = `/tmp/.lc-node-${rand}.cjs`;
  await runSshRaw(target, {
    remoteCommand: `cat > ${shq(remoteTmp)} && chmod 600 ${shq(remoteTmp)}`,
    stdin: body,
    timeoutMs: 30_000,
  });
  try {
    return await runSshRaw(target, {
      remoteCommand: `node ${shq(remoteTmp)}`,
      stdin: options.input,
      timeoutMs,
      stdoutFile: options.stdoutFile,
    });
  } finally {
    await runSshRaw(target, {
      remoteCommand: `rm -f -- ${shq(remoteTmp)}`,
      timeoutMs: 15_000,
    }).catch(() => undefined);
  }
}

const STREAM_OPEN_TIMEOUT_MS = 120_000;

/**
 * 打开远端命令 stdout 流（用于备份经 SSH `cat` 流式下载）；返回 PassThrough 包装流，
 * 消费方提前 destroy/close 或远端结束/出错时统一销毁 channel、结算 done 且 release() 恰好执行一次。
 * `done` 契约：表示远端通道结束（exit 0 时 resolve，通道错误/非 0 退出码/消费方提前关闭时 reject）；
 * resolve 时仅调用 out.end() 标记 EOF，不保证下游消费方已读完 PassThrough 中缓冲的数据，
 * 需要完整内容的调用方应自行消费完 stream（如等待 stream 的 'end'）后再做后续动作。
 */
export async function openSshStream(
  target: SshConnectionTarget,
  remoteCommand: string,
): Promise<{ stream: NodeJS.ReadableStream; done: Promise<void> }> {
  const secret = target.secret ?? '';
  const deadlineMs = Date.now() + STREAM_OPEN_TIMEOUT_MS;
  const { channel, release } = await openExecChannel(target, remoteCommand, {
    deadlineMs,
    timeoutError: () =>
      new SshTimeoutError(`SSH 下载失败：建立连接或打开通道超时（${Math.round(STREAM_OPEN_TIMEOUT_MS / 1000)}s）`),
    errorPrefix: 'SSH 下载失败',
  });

  const out = new PassThrough();
  let released = false;
  let settled = false;
  let exitCode: number | null = null;
  let sourceEnded = false;
  let resolveDone!: () => void;
  let rejectDone!: (err: Error) => void;
  const done = new Promise<void>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
  done.catch(() => undefined);

  const releaseOnce = (retire = false) => {
    if (released) return;
    released = true;
    release(retire);
  };
  const destroyChannel = () => {
    try {
      channel.destroy();
    } catch {
      // 忽略通道销毁异常
    }
  };

  const abortFromConsumer = (err: Error) => {
    if (settled) return;
    settled = true;
    try {
      channel.unpipe(out);
    } catch {
      // 忽略解绑异常
    }
    try {
      channel.resume();
    } catch {
      // 忽略
    }
    destroyChannel();
    releaseOnce(false);
    try {
      out.destroy();
    } catch {
      // 忽略
    }
    rejectDone(err);
  };

  out.on('error', (err: Error) => {
    abortFromConsumer(new ApiError(502, `SSH 下载中断（${sanitizeOutput(err.message || String(err), secret)}）`));
  });
  out.on('close', () => {
    if (!settled && !sourceEnded) {
      abortFromConsumer(new ApiError(502, 'SSH 下载中断（客户端已关闭）'));
    }
  });

  channel.on('exit', (code: number | null) => {
    if (typeof code === 'number') exitCode = code;
  });
  channel.on('end', () => {
    sourceEnded = true;
  });
  channel.on('error', (err: Error) => {
    if (settled) return;
    settled = true;
    destroyChannel();
    releaseOnce(true);
    try {
      out.destroy();
    } catch {
      // 忽略
    }
    rejectDone(new ApiError(502, `SSH 下载失败：${sanitizeOutput(err.message, secret)}`));
  });
  channel.on('close', (code?: number | null) => {
    if (settled) return;
    settled = true;
    if (typeof code === 'number' && exitCode === null) exitCode = code;
    releaseOnce(false);
    if (exitCode === 0) {
      if (!out.writableEnded) out.end();
      resolveDone();
    } else {
      try {
        out.destroy();
      } catch {
        // 忽略
      }
      rejectDone(new ApiError(502, `SSH 下载中断（退出码 ${exitCode ?? -1}）`));
    }
  });

  channel.stderr.on('error', () => undefined);
  channel.stderr.resume();
  try {
    channel.end();
  } catch {
    // 忽略 stdin 关闭异常
  }
  channel.pipe(out);
  return { stream: out, done };
}

interface SftpSessionHandle {
  sftp: SFTPWrapper;
  release: (retire?: boolean) => void;
}

async function openSftpSession(
  target: SshConnectionTarget,
  deadlineMs: number,
  timeoutError: () => SshTimeoutError,
): Promise<SftpSessionHandle> {
  const secret = target.secret ?? '';
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const lease = await acquireLeaseWithDeadline(target, deadlineMs, timeoutError);
    const remaining = deadlineMs - Date.now();
    if (remaining <= 0) {
      lease.release(true);
      throw timeoutError();
    }
    try {
      const openPromise = new Promise<SFTPWrapper>((resolve, reject) => {
        try {
          lease.entry.client.sftp((err, session) => {
            if (err) reject(err);
            else resolve(session);
          });
        } catch (err) {
          reject(err);
        }
      });
      const sftp = await raceWithTimeout(openPromise, remaining, timeoutError, (lateSftp) => {
        try {
          lateSftp.on('error', () => undefined);
          lateSftp.end();
        } catch {
          // 忽略晚到 SFTP 会话清理异常
        }
      });
      // SFTP 协议致命错误会 emit('error')；常驻空监听避免未捕获异常，具体失败由本次操作的监听/挂起请求传播
      sftp.on('error', () => undefined);
      return { sftp, release: lease.release };
    } catch (err) {
      if (err instanceof SshTimeoutError) {
        lease.release(true);
        throw err;
      }
      if (lease.reused && attempt === 0) {
        // 仅池命中连接且 SFTP 打开立即失败：剔除旧连接，重试一次新连接
        lease.release(true);
        continue;
      }
      lease.release(false);
      throw new ApiError(502, `SFTP 会话启动失败：${sanitizeOutput((err as Error)?.message || String(err), secret)}`);
    }
  }
  throw timeoutError();
}

function sftpStatSize(sftp: SFTPWrapper, remotePath: string): Promise<number | null> {
  return new Promise((resolve, reject) => {
    sftp.stat(remotePath, (err, stats) => {
      if (err) {
        const code = (err as { code?: unknown }).code;
        if (code === 2 || /no such file/i.test(err.message || '')) {
          resolve(null);
          return;
        }
        reject(err);
        return;
      }
      resolve(Number(stats?.size ?? 0));
    });
  });
}

/**
 * 经 SFTP 上传本地文件到远端：先 stat 远端文件，已有部分（0 < size < 本地）从偏移续传/追加，
 * 远端更大或异常则从 0 重传；上传后 stat 校验远端大小等于本地大小（不一致抛 502）；
 * 失败最多重试一次（重试会重新 stat 并按残留大小续传），超时销毁会话并剔除连接。
 */
export async function uploadSshFile(
  target: SshConnectionTarget,
  localPath: string,
  remotePath: string,
  options: SshUploadOptions = {},
): Promise<void> {
  validateTarget(target);
  const secret = target.secret ?? '';
  const timeoutMs = options.timeoutMs ?? DEFAULT_UPLOAD_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  const timeoutError = () => new SshTimeoutError(`SFTP 上传超时（${Math.round(timeoutMs / 1000)}s）`);

  let localSize: number;
  try {
    const st = await fs.promises.stat(localPath);
    if (!st.isFile()) throw new Error('不是普通文件');
    localSize = st.size;
  } catch (err) {
    throw new ApiError(502, `本地待上传文件不可读：${sanitizeOutput((err as Error)?.message || String(err), secret)}`);
  }

  const uploadOnce = async (deadlineMs: number): Promise<void> => {
    const { sftp, release } = await openSftpSession(target, deadlineMs, timeoutError);
    let succeeded = false;
    let closed = false;
    const closeSftp = () => {
      if (closed) return;
      closed = true;
      try {
        sftp.end();
      } catch {
        // 忽略关闭异常
      }
    };

    let aborted = false;
    let abortReason: Error | null = null;
    let readStream: fs.ReadStream | null = null;
    let writeStream: Writable | null = null;
    const abortStreams = () => {
      if (readStream) {
        try {
          readStream.destroy();
        } catch {
          // 忽略
        }
      }
      if (writeStream) {
        try {
          writeStream.destroy();
        } catch {
          // 忽略
        }
      }
    };

    let timer: NodeJS.Timeout | undefined;
    try {
      const remainingMs = deadlineMs - Date.now();
      if (remainingMs <= 0) {
        throw timeoutError();
      }
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        let abortTransfer: ((err: Error) => void) | null = null;
        let onSftpEnd: (() => void) | null = null;
        let onSftpError: ((err: Error) => void) | null = null;
        const settle = (err?: Error) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          if (onSftpEnd) sftp.removeListener('end', onSftpEnd);
          if (onSftpError) sftp.removeListener('error', onSftpError);
          if (err) reject(err);
          else resolve();
        };
        const abortAttempt = (err: Error) => {
          if (settled) return;
          if (!aborted) {
            aborted = true;
            abortReason = err;
          }
          const reason = abortReason ?? err;
          abortTransfer?.(reason);
          abortStreams();
          closeSftp();
          settle(reason);
        };
        onSftpEnd = () => abortAttempt(new ApiError(502, 'SFTP 会话已中断：远端连接已关闭'));
        onSftpError = (err: Error) =>
          abortAttempt(new ApiError(502, `SFTP 会话错误：${sanitizeOutput(err.message || String(err), secret)}`));
        sftp.on('end', onSftpEnd);
        sftp.on('error', onSftpError);
        timer = setTimeout(() => abortAttempt(timeoutError()), Math.max(1, remainingMs));

        const body = (async () => {
          const ensureActive = () => {
            if (aborted) throw abortReason ?? timeoutError();
          };
          const existingSize = await sftpStatSize(sftp, remotePath);
          ensureActive();
          let offset = 0;
          if (existingSize !== null) {
            if (existingSize === localSize) {
              options.onProgress?.(localSize, localSize);
              return;
            }
            if (existingSize > 0 && existingSize < localSize) {
              offset = existingSize;
            }
          }
          options.onProgress?.(offset, localSize);

          const writeOpts: { flags: string; mode: number; start?: number } = {
            flags: offset > 0 ? 'r+' : 'w',
            mode: 0o600,
          };
          if (offset > 0) writeOpts.start = offset;

          await new Promise<void>((resolve, reject) => {
            const read = fs.createReadStream(localPath, { start: offset, highWaterMark: 256 * 1024 });
            const write = sftp.createWriteStream(remotePath, writeOpts);
            readStream = read;
            writeStream = write;
            let transferred = offset;
            let done = false;
            const fail = (err: Error) => {
              if (done) return;
              done = true;
              read.removeListener('data', onData);
              read.removeListener('error', onError);
              write.removeListener('error', onError);
              write.removeListener('close', onClose);
              try {
                read.destroy();
              } catch {
                // 忽略
              }
              try {
                write.destroy();
              } catch {
                // 忽略
              }
              reject(err);
            };
            const succeed = () => {
              if (done) return;
              done = true;
              read.removeListener('data', onData);
              read.removeListener('error', onError);
              write.removeListener('error', onError);
              write.removeListener('close', onClose);
              resolve();
            };
            const onError = (err: Error) => fail(err);
            const onClose = () => succeed();
            const onData = (chunk: Buffer | string) => {
              const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
              transferred = Math.min(localSize, transferred + buf.length);
              try {
                options.onProgress?.(transferred, localSize);
              } catch (err) {
                fail(err instanceof Error ? err : new Error(String(err)));
              }
            };
            abortTransfer = (err: Error) => fail(err);
            // 常驻空 error 监听：销毁/断链后 ssh2 内部回调仍可能延迟触发 error 事件，避免未捕获异常
            read.on('error', () => undefined);
            write.on('error', () => undefined);
            read.on('data', onData);
            read.once('error', onError);
            write.once('error', onError);
            write.once('close', onClose);
            read.pipe(write);
          });
          ensureActive();

          const verifiedSize = await sftpStatSize(sftp, remotePath);
          ensureActive();
          if (verifiedSize === null || verifiedSize !== localSize) {
            throw new ApiError(
              502,
              `SFTP 上传校验失败：远端文件大小 ${verifiedSize === null ? '不存在' : verifiedSize} 与本地 ${localSize} 不一致`,
            );
          }
          options.onProgress?.(localSize, localSize);
        })();
        body.then(
          () => settle(),
          (err) => settle(err instanceof Error ? err : new Error(String(err))),
        );
      });
      succeeded = true;
    } finally {
      if (timer) clearTimeout(timer);
      abortStreams();
      closeSftp();
      release(!succeeded);
    }
  };

  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      throw timeoutError();
    }
    try {
      await uploadOnce(deadline);
      return;
    } catch (err) {
      lastError = err;
      if (!isRetryableUploadError(err)) break;
      if (Date.now() >= deadline) break;
    }
  }
  if (lastError instanceof ApiError) throw lastError;
  throw new ApiError(
    502,
    `SFTP 上传失败：${sanitizeOutput((lastError as Error)?.message || String(lastError), secret)}`,
  );
}
