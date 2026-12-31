import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AccessLevel, Inject, SingletonProto, type Context } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { getRuntimeEnv } from '../../../lib/runtime_env.ts';
import { requireObject } from '../../../lib/validation.ts';
import type { BuildReleaseResult } from '../../../../scripts/release-packager.mjs';
import {
  appendEvent,
  acquireEnvTaskLock,
  acquireGlobalBuildLock,
  assertBackupFileName,
  assertEnvOperationScope,
  assertReleaseId,
  assertSyncDirection,
  assertWrapperOk,
  buildInitialTaskJson,
  createJobRecord,
  findSourceProjectRoot,
  newTaskId,
  PUBLISH_TASK_DEADLINE_MS,
  parseEnvKey,
  pollLocalTaskToTerminal,
  readJsonObject,
  releaseEnvTaskLock,
  releaseGlobalBuildLock,
  REMOTE_TIMEOUT_ERROR,
  runLocalWrapper,
  runRemoteWrapper,
  startTaskHeartbeat,
  SWITCH_TASK_DEADLINE_MS,
  syncJobFromTask,
  syncTaskEnvKeyOf,
  TASK_ID_PATTERN,
  taskFilePath,
  toPosix,
  trackChildProcess,
  type OpsWrapperName,
  type TaskEnvKey,
  updateLocalTask,
  writeJsonAtomic,
} from '../lib/release_runtime.ts';
import { runAppBootstrap } from '../../../lib/app_bootstrap.ts';
import { DEFAULT_MAINTENANCE_MESSAGE, enterMaintenance, exitMaintenance } from '../../../lib/maintenance_state.ts';
import { SyncImportPhaseError, resolveSyncImportBackupDir, runSyncImportApply } from '../lib/sync_import.ts';
import { buildStageProgress, createBuildLogTailer } from '../lib/build_log_tailer.ts';
import { collectLocalPrecheckItems, REMOTE_PRECHECK_NODE } from '../lib/precheck_items.ts';
import {
  openSshStream,
  runSsh,
  runSshNode,
  runSshRaw,
  shq,
  uploadSshFile,
  type SshConnectionTarget,
} from '../lib/ssh_executor.ts';
import {
  assertSafeStorageDir,
  describeDefinerImpact,
  parseSyncSourceInfoOutput,
  pullLocalTarToFile,
  REMOTE_DUMP_DB_NODE,
  REMOTE_SOURCE_INFO_NODE,
  runLocalNodeScript,
  SYNC_ARTIFACT_DB_FILE,
  SYNC_ARTIFACT_UPLOADS_FILE,
  SYNC_EXCLUDED_TABLES,
  SYNC_MANIFEST_FILE,
  SYNC_PULL_TIMEOUT_MS,
  SYNC_SOURCE_INFO_TIMEOUT_MS,
  syncStagingDir,
  syncStagingPaths,
  verifyStagedGzipArtifact,
} from '../lib/sync_pull.ts';
import { resolvePublishVersion } from '../lib/release_version.ts';
import { ReleaseRegistryService } from './ReleaseRegistryService.ts';
import { ReleaseServerService } from './ReleaseServerService.ts';
import { SysDeployJob } from '../model/SysDeployJob.ts';
import { SysDeployServer } from '../model/SysDeployServer.ts';
import { SysDeployEnv } from '../model/SysDeployEnv.ts';
import type { DeployEnvKey } from '../model/SysDeployEnv.ts';

const REMOTE_RELEASE_INFO_NODE = `
const fs = require('node:fs');
const path = require('node:path');
const [baseDir, envKey, releaseId] = process.argv.slice(1);
if ((envKey !== 'test' && envKey !== 'prod') || !/^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$/.test(releaseId || '') || releaseId.includes('..')) {
  process.stderr.write('bad params'); process.exit(2);
}
const dir = path.join(baseDir, envKey, 'releases', releaseId);
let exists = false;
try { const st = fs.lstatSync(dir); exists = st.isDirectory() && !st.isSymbolicLink(); } catch { /* 忽略非关键异常 */ }
let currentReleaseId = null;
try { const real = fs.realpathSync(path.join(baseDir, envKey, 'current')); currentReleaseId = path.basename(real); } catch { /* 忽略非关键异常 */ }
process.stdout.write(JSON.stringify({ exists, currentReleaseId }));
`;

const REMOTE_READ_TASK_NODE = `
const fs = require('node:fs');
const path = require('node:path');
const [stateRoot, envKey, taskId] = process.argv.slice(1);
if ((envKey !== 'test' && envKey !== 'prod') || !/^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$/.test(taskId || '') || taskId.includes('..')) process.exit(2);
try { process.stdout.write(fs.readFileSync(path.join(stateRoot, envKey, 'tasks', taskId + '.json'), 'utf8')); }
catch (err) { if (err && err.code === 'ENOENT') process.exit(0); throw err; }
`;

const REMOTE_INSTALL_TARBALL_NODE = `
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
(async () => {
  const [baseDir, envKey, taskId, releaseId, expectedSha] = process.argv.slice(1);
  const idRe = /^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$/;
  if ((envKey !== 'test' && envKey !== 'prod') || !idRe.test(taskId || '') || taskId.includes('..') || !idRe.test(releaseId || '') || releaseId.includes('..') || !/^[a-f0-9]{64}$/.test(expectedSha || '')) {
    throw new Error('bad install params');
  }
  const envDir = path.join(baseDir, envKey);
  const incoming = path.join(baseDir, 'incoming', taskId + '.tar.gz');
  const tmpDir = path.join(envDir, 'releases', '.tmp-' + taskId);
  const dest = path.join(envDir, 'releases', releaseId);
  try {
    if (fs.existsSync(dest)) throw new Error('目标环境已存在同名不可变版本目录');
    const hash = crypto.createHash('sha256');
    hash.update(fs.readFileSync(incoming));
    const actualSha = hash.digest('hex');
    if (actualSha !== expectedSha) throw new Error('SHA-256 校验不一致');
    const listing = execFileSync('tar', ['-tzf', incoming], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
    for (const raw of listing.split(/\\r?\\n/)) {
      const name = raw.trim();
      if (!name) continue;
      if (name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.split('/').includes('..')) throw new Error('归档包含不安全路径');
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.mkdirSync(tmpDir, { recursive: true });
    execFileSync('tar', ['-xzf', incoming, '-C', tmpDir], { stdio: 'pipe' });
    if (!fs.existsSync(path.join(tmpDir, 'release-meta.json'))) throw new Error('归档缺少 release-meta.json');
    fs.renameSync(tmpDir, dest);
    try { fs.chmodSync(dest, 0o2750); } catch {}
    try { fs.chownSync(dest, process.getuid ? process.getuid() : 0, process.getgid ? process.getgid() : 0); } catch {}
    fs.rmSync(incoming, { force: true });
    process.stdout.write(JSON.stringify({ ok: true, sha256: actualSha }));
  } catch (err) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(incoming, { force: true });
    throw err;
  }
})().catch((err) => { process.stderr.write(String(err && err.message || err)); process.exit(1); });
`;

const REMOTE_COPY_RELEASE_NODE = `
const fs = require('node:fs');
const path = require('node:path');
const [baseDir, sourceEnv, targetEnv, releaseId, taskId] = process.argv.slice(1);
if (sourceEnv === targetEnv || !['test', 'prod'].includes(sourceEnv) || !['test', 'prod'].includes(targetEnv)) throw new Error('bad env');
const src = path.join(baseDir, sourceEnv, 'releases', releaseId);
const dest = path.join(baseDir, targetEnv, 'releases', releaseId);
const tmp = path.join(baseDir, targetEnv, 'releases', '.tmp-' + taskId);
if (!fs.existsSync(path.join(src, 'release-meta.json'))) throw new Error('源版本不存在');
if (fs.existsSync(dest)) { process.stdout.write(JSON.stringify({ skipped: true })); process.exit(0); }
try {
  const skipRuntime = (s) => {
    const rel = path.relative(src, s).replace(/\\\\/g, '/');
    return !(rel === 'server/.egg' || rel.startsWith('server/.egg/') || rel === 'server/logs' || rel.startsWith('server/logs/') || rel === 'server/run' || rel.startsWith('server/run/'));
  };
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.cpSync(src, tmp, { recursive: true, dereference: true, filter: skipRuntime });
  fs.renameSync(tmp, dest);
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
process.stdout.write(JSON.stringify({ ok: true }));
`;

const REMOTE_DELETE_BACKUPS_NODE = `
const fs = require('node:fs');
const path = require('node:path');
const [baseDir, envKey] = process.argv.slice(1);
const payload = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
const files = payload.files;
if (!Array.isArray(files) || files.length < 1 || files.length > 100 || new Set(files).size !== files.length) {
  process.stdout.write(JSON.stringify({ ok: false, message: '备份文件列表不合法' })); process.exit(0);
}
const dir = path.join(baseDir, envKey, 'backups');
const realDir = fs.realpathSync(dir);
for (const f of files) {
  if (typeof f !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*\\.sql(\\.gz)?$/.test(f) || f.includes('..')) {
    process.stdout.write(JSON.stringify({ ok: false, message: '备份文件名不合法' })); process.exit(0);
  }
  try {
    const st = fs.lstatSync(path.join(dir, f));
    if (!st.isFile() || st.isSymbolicLink() || path.dirname(fs.realpathSync(path.join(dir, f))) !== realDir) throw new Error('bad');
  } catch { process.stdout.write(JSON.stringify({ ok: false, message: '部分备份文件不存在' })); process.exit(0); }
}
for (const f of files) fs.unlinkSync(path.join(dir, f));
process.stdout.write(JSON.stringify({ ok: true, deletedCount: files.length }));
`;

interface TargetContext {
  envKey: DeployEnvKey;
  row: SysDeployEnv;
  isLocal: boolean;
  server: SysDeployServer | null;
  ssh: SshConnectionTarget | null;
}

function safeRealpath(p: string): string | null {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
}

function checkLocalReleaseDir(baseDir: string, envKey: DeployEnvKey, releaseId: string): boolean {
  const releasesDir = path.join(baseDir, envKey, 'releases');
  const full = path.join(releasesDir, releaseId);
  try {
    const st = fs.lstatSync(full);
    if (!st.isDirectory() || st.isSymbolicLink()) return false;
    const rootReal = safeRealpath(releasesDir);
    const real = safeRealpath(full);
    return Boolean(rootReal && real && path.dirname(real) === rootReal);
  } catch {
    return false;
  }
}

@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class ReleaseActionService {
  @Inject()
  private readonly releaseRegistryService: ReleaseRegistryService;

  @Inject()
  private readonly releaseServerService: ReleaseServerService;

  private get registry() {
    return this.releaseRegistryService;
  }

  private async targetContext(envKey: DeployEnvKey, ctx: Context): Promise<TargetContext> {
    const row = await this.registry.getEnvRow(envKey);
    const runtimeEnv = getRuntimeEnv();
    const isLocal = this.registry.isLocalTarget(runtimeEnv, envKey, row);
    if (isLocal) return { envKey, row, isLocal: true, server: null, ssh: null };
    const server = await SysDeployServer.findOne({ id: Number(row.serverId) });
    if (!server) throw new ApiError(400, '环境绑定的服务器不存在');
    return {
      envKey,
      row,
      isLocal: false,
      server,
      ssh: this.releaseServerService.buildSshTarget(
        server,
        ctx.app.config.release,
        ctx.app.config.jwt.secret,
        ctx.app.logger,
      ),
    };
  }

  /**
   * 上传进度节流上报：将 SFTP 字节进度线性映射到 [fromProgress, toProgress] 整数进度，
   * 仅当整数进度递增时串行写任务状态（最多 toProgress - fromProgress + 1 次），避免刷屏。
   */
  private createUploadProgressReporter(
    fromProgress: number,
    toProgress: number,
    report: (progress: number, logLine: string) => Promise<void>,
  ): { onProgress: (transferredBytes: number, totalBytes: number) => void; flush: () => Promise<void> } {
    let lastReported = fromProgress - 1;
    let chain: Promise<void> = Promise.resolve();
    return {
      onProgress: (transferredBytes, totalBytes) => {
        const ratio = totalBytes > 0 ? Math.min(1, Math.max(0, transferredBytes / totalBytes)) : 1;
        const progress = Math.round(fromProgress + ratio * (toProgress - fromProgress));
        if (progress <= lastReported) return;
        lastReported = progress;
        const percent = totalBytes > 0 ? Math.min(100, Math.floor(ratio * 100)) : 100;
        const line = `SFTP 上传进度 ${percent}%（${transferredBytes} / ${totalBytes} 字节）`;
        chain = chain.then(() => report(progress, line)).catch(() => undefined);
      },
      flush: async () => {
        await chain;
      },
    };
  }

  private async checkReleaseExists(target: TargetContext, releaseId: string, ctx: Context): Promise<boolean> {
    if (target.isLocal) return checkLocalReleaseDir(ctx.app.config.release.releaseBaseDir, target.envKey, releaseId);
    const result = await runSshNode(target.ssh!, {
      script: REMOTE_RELEASE_INFO_NODE,
      args: [ctx.app.config.release.remoteReleaseBaseDir || '/opt/lingcraft', target.envKey, releaseId],
      timeoutMs: 20_000,
    });
    return Boolean(JSON.parse(result.stdout.trim() || '{}').exists);
  }

  /** POST /switch：同步校验与锁登记完成后立即返回 taskId */
  async switchVersion(input: unknown, ctx: Context) {
    const body = requireObject(input);
    const envKey = parseEnvKey(body.envKey);
    assertEnvOperationScope(envKey);
    const releaseId = assertReleaseId(body.releaseId);
    if (body.confirmNoDbRollback !== true) {
      throw new ApiError(400, '请确认数据库不随版本自动回滚（confirmNoDbRollback=true）');
    }
    const operator = ctx.currentUser!.username;
    const target = await this.targetContext(envKey, ctx);
    if (!(await this.checkReleaseExists(target, releaseId, ctx))) {
      throw new ApiError(400, '目标版本包不存在或已被删除');
    }

    const { releaseStateRoot } = ctx.app.config.release;
    const taskId = newTaskId();
    acquireEnvTaskLock(releaseStateRoot, envKey, taskId);
    try {
      if (target.isLocal) {
        writeJsonAtomic(
          taskFilePath(releaseStateRoot, envKey, taskId),
          buildInitialTaskJson({
            taskId,
            envKey,
            action: 'switch',
            targetReleaseId: releaseId,
            logs: [`${new Date().toISOString()} 已受理版本切换 -> ${releaseId}`],
          }),
        );
      }
      await createJobRecord({ taskId, envKey, action: 'switch', releaseId, targetReleaseId: releaseId, operator });
    } catch (err) {
      if (target.isLocal) fs.rmSync(taskFilePath(releaseStateRoot, envKey, taskId), { force: true });
      releaseEnvTaskLock(envKey, taskId);
      throw err;
    }

    void this.runSwitchBackground(target, {
      releaseId,
      taskId,
      action: 'switch',
      operator,
      packageSha256: undefined,
      ctx,
    })
      .catch((err) => {
        ctx.app.logger.error('[release] switch background error: %s', (err as Error)?.stack || err);
      })
      .finally(() => releaseEnvTaskLock(envKey, taskId));

    return { taskId };
  }

  private async runSwitchBackground(
    target: TargetContext,
    opts: {
      releaseId: string;
      taskId: string;
      action: 'publish' | 'promote' | 'switch';
      operator: string;
      packageSha256?: string;
      ctx: Context;
    },
  ) {
    try {
      await this.executeApplyOnTarget(target, opts, opts.ctx);
    } catch (err) {
      const message = (err as Error)?.message || String(err);
      await this.ensureFailedTask(
        opts.ctx,
        opts.taskId,
        {
          envKey: target.envKey,
          action: opts.action,
          targetReleaseId: opts.releaseId,
          operator: opts.operator,
          packageSha256: opts.packageSha256,
        },
        message,
        target,
      );
    }
  }

  private async callWrapper(
    target: TargetContext,
    wrapper: OpsWrapperName,
    payload: Record<string, unknown>,
    ctx: Context,
    timeoutMs = 120_000,
  ): Promise<Record<string, unknown>> {
    const cfg = ctx.app.config.release;
    if (target.isLocal) {
      const result = await runLocalWrapper({
        wrapper,
        envKey: target.envKey,
        payload,
        testMode: Boolean(cfg.releaseTestMode),
        releaseBaseDir: cfg.releaseBaseDir,
        releaseStateRoot: cfg.releaseStateRoot,
        deployOpsDir: cfg.deployOpsDir || '/opt/lingcraft/ops',
        timeoutMs,
      });
      return assertWrapperOk(result);
    }
    if (!target.ssh) throw new ApiError(400, '目标服务器未配置 SSH 连接');
    const result = await runRemoteWrapper({
      wrapper,
      envKey: target.envKey,
      payload,
      target: target.ssh,
      opsDir: cfg.deployOpsDir || '/opt/lingcraft/ops',
      timeoutMs,
    });
    return assertWrapperOk(result, { remote: true });
  }

  private async executeApplyOnTarget(
    target: TargetContext,
    opts: {
      releaseId: string;
      taskId: string;
      action: 'publish' | 'promote' | 'switch';
      operator: string;
      packageSha256?: string;
    },
    ctx: Context,
  ) {
    const cfg = ctx.app.config.release;
    const payload = {
      action: opts.action,
      releaseId: opts.releaseId,
      taskId: opts.taskId,
      operator: opts.operator.slice(0, 120),
    };
    const deadlineMs = opts.action === 'switch' ? SWITCH_TASK_DEADLINE_MS : PUBLISH_TASK_DEADLINE_MS;

    if (target.isLocal) {
      // 预写 pending 任务文件，避免 wrapper 非 0 时留下无台账孤儿任务
      const file = taskFilePath(cfg.releaseStateRoot, target.envKey, opts.taskId);
      if (!readJsonObject(file)) {
        writeJsonAtomic(
          file,
          buildInitialTaskJson({
            taskId: opts.taskId,
            envKey: target.envKey,
            action: opts.action,
            targetReleaseId: opts.releaseId,
            logs: [`${new Date().toISOString()} 已调用 local-switch.sh（${opts.action}）`],
          }),
        );
      }
      await this.callWrapper(target, 'local-switch.sh', payload, ctx, 120_000);
      const task = await pollLocalTaskToTerminal({
        stateRoot: cfg.releaseStateRoot,
        envKey: target.envKey,
        taskId: opts.taskId,
        deadlineMs,
      });
      if (task.status !== 'success') {
        releaseEnvTaskLock(target.envKey, opts.taskId);
        throw new Error(String(task.error || '本机切换任务未成功完成'));
      }
      return;
    }

    const body = await this.callWrapper(target, 'local-switch.sh', payload, ctx, 120_000);
    const unitName = typeof body.unit === 'string' && body.unit ? body.unit : undefined;
    const task = await this.pollRemoteTask(
      target,
      cfg.remoteReleaseStateRoot || '/var/lib/lingcraft',
      opts.taskId,
      deadlineMs,
      unitName,
    );
    if (task.status !== 'success') {
      throw new Error(String(task.error || '远端切换任务未成功完成'));
    }
  }

  /** 轮询远端任务 JSON：任何网络/超时/解析异常均视为瞬时错误重试至 deadline；绝不回写远端任务文件 */
  private async pollRemoteTask(
    target: TargetContext,
    stateRoot: string,
    taskId: string,
    deadlineMs: number,
    unitName?: string,
  ): Promise<Record<string, unknown>> {
    const deadline = Date.now() + deadlineMs;
    let lastFailLogAt = 0;
    while (Date.now() < deadline) {
      try {
        const result = await runSshNode(target.ssh!, {
          script: REMOTE_READ_TASK_NODE,
          args: [stateRoot, target.envKey, taskId],
          timeoutMs: 20_000,
        });
        const text = result.stdout.trim();
        if (!text) throw new Error('远端任务状态文件尚未生成');
        const task = JSON.parse(text) as Record<string, unknown>;
        lastFailLogAt = 0;
        await syncJobFromTask(task).catch(() => undefined);
        if (task.status === 'success' || task.status === 'failed') return task;
      } catch {
        const now = Date.now();
        if (now - lastFailLogAt >= 15_000) {
          lastFailLogAt = now;
          const suffix = unitName ? `（unit=${unitName}）` : '';
          await this.appendLocalJobLog(taskId, `等待目标服务器任务状态响应（网络/重启恢复中）…${suffix}`);
        }
      }
      await new Promise((r) => setTimeout(r, 2500));
    }
    await this.updateJobStatusFallback(taskId, REMOTE_TIMEOUT_ERROR);
    releaseEnvTaskLock(target.envKey, taskId);
    return { taskId, status: 'failed', error: REMOTE_TIMEOUT_ERROR };
  }

  private async appendLocalJobLog(taskId: string, line: string) {
    try {
      const job = await SysDeployJob.findOne({ taskId });
      if (!job) return;
      const lines = (job.logText || '').split(/\r?\n/).filter(Boolean);
      lines.push(`${new Date().toISOString()} ${line}`);
      await SysDeployJob.update({ taskId }, {
        logText: lines.slice(-200).join('\n').slice(-20_000),
      } as Parameters<typeof SysDeployJob.update>[1]);
    } catch {
      // 记录日志失败不影响轮询
    }
  }

  private async ensureFailedTask(
    ctx: Context,
    taskId: string,
    meta: {
      envKey: TaskEnvKey;
      action: 'publish' | 'promote' | 'switch' | 'db-restore' | 'bootstrap' | 'sync';
      targetReleaseId: string | null;
      operator: string;
      packageSha256?: string;
    },
    message: string,
    target: { envKey: TaskEnvKey; isLocal: boolean },
  ) {
    const cfg = ctx.app.config.release;
    if (!target.isLocal) {
      // 远端任务可能仍在目标机运行：只更新本地 DB 台账，绝不改写远端任务状态文件
      await this.updateJobStatusFallback(taskId, message);
      return;
    }
    const existing = readJsonObject(taskFilePath(cfg.releaseStateRoot, meta.envKey, taskId));
    if (existing?.status === 'success' || existing?.status === 'failed') {
      await syncJobFromTask(existing).catch(() => undefined);
      return;
    }
    await updateLocalTask(
      cfg.releaseStateRoot,
      meta.envKey,
      taskId,
      {
        status: 'failed',
        step: typeof existing?.step === 'string' ? existing.step : 'init',
        progress: 100,
        error: message.slice(0, 1000),
        finishedAt: new Date().toISOString(),
      },
      `任务失败: ${message}`,
    ).catch(() => undefined);
    appendEvent(cfg.releaseStateRoot, meta.envKey, {
      id: `${taskId}-failed-${Date.now()}`,
      envKey: meta.envKey,
      action: meta.action,
      actionLabel: this.actionLabel(meta.action),
      releaseId: meta.targetReleaseId,
      previousReleaseId: (existing?.fromReleaseId as string | null) ?? null,
      operator: meta.operator.slice(0, 64),
      status: 'failed',
      durationMs: 0,
      backupFile: null,
      packageSha256: meta.packageSha256 ?? null,
      note: message.slice(0, 500),
    });
  }

  private async updateJobStatusFallback(taskId: string, message: string) {
    const existing = await SysDeployJob.findOne({ taskId }).catch(() => null);
    if (existing?.status === 'success') return;
    await SysDeployJob.update({ taskId }, {
      status: 'failed',
      error: message.slice(0, 1024),
      progress: 100,
      finishedAt: new Date(),
    } as Parameters<typeof SysDeployJob.update>[1]).catch(() => undefined);
  }

  private actionLabel(action: string): string {
    const labels: Record<string, string> = {
      publish: '版本发布',
      promote: '跨机转推',
      switch: '版本切换',
      delete: '物理删除',
      ssl: 'SSL 配置',
      'db-restore': '数据库恢复',
      bootstrap: '服务器初始化',
      sync: '环境数据同步',
    };
    return labels[action] || action;
  }

  /** POST /versions/delete：轻量预检 + 环境互斥锁 + version-delete.sh wrapper 同步删除 */
  async deleteVersions(input: unknown, ctx: Context) {
    const body = requireObject(input);
    const envKey = parseEnvKey(body.envKey);
    assertEnvOperationScope(envKey);
    if (!Array.isArray(body.releaseIds) || body.releaseIds.length < 1 || body.releaseIds.length > 100) {
      throw new ApiError(400, 'releaseIds 须为 1–100 个版本标识的非空数组');
    }
    const rawIds = body.releaseIds as unknown[];
    for (const id of rawIds) assertReleaseId(id, '版本标识重复/非法');
    const ids = rawIds as string[];
    if (new Set(ids).size !== ids.length) throw new ApiError(400, '版本标识重复/非法');

    const target = await this.targetContext(envKey, ctx);
    const cfg = ctx.app.config.release;
    if (target.isLocal) {
      const releasesRoot = path.join(cfg.releaseBaseDir, envKey, 'releases');
      const releasesReal = safeRealpath(releasesRoot);
      if (!releasesReal) throw new ApiError(400, '部分版本目录不存在');
      for (const id of ids) {
        const full = path.join(releasesRoot, id);
        let st: fs.Stats;
        try {
          st = fs.lstatSync(full);
        } catch {
          throw new ApiError(400, '部分版本目录不存在');
        }
        if (!st.isDirectory() || st.isSymbolicLink()) {
          throw new ApiError(400, '目标版本包含符号链接或非法目录');
        }
        const real = safeRealpath(full);
        if (!real || path.dirname(real) !== releasesReal || path.basename(real) !== id) {
          throw new ApiError(400, '目标版本路径越界');
        }
      }
      const currentReal = safeRealpath(path.join(cfg.releaseBaseDir, envKey, 'current'));
      const currentId = currentReal && path.dirname(currentReal) === releasesReal ? path.basename(currentReal) : null;
      if (currentId && ids.includes(currentId)) {
        throw new ApiError(400, `当前运行版本 ${currentId} 不可删除`);
      }
    }

    const taskId = newTaskId();
    acquireEnvTaskLock(cfg.releaseStateRoot, envKey, taskId);
    try {
      const out = await this.callWrapper(
        target,
        'version-delete.sh',
        { releaseIds: ids, operator: ctx.currentUser!.username.slice(0, 120) },
        ctx,
        60_000,
      );
      return { deletedCount: Number(out.deletedCount ?? ids.length), envKey };
    } finally {
      releaseEnvTaskLock(envKey, taskId);
    }
  }

  private async assertPublishDiskSpace(target: TargetContext, ctx: Context) {
    const cfg = ctx.app.config.release;
    const minFreeBytes = Number(cfg.minFreeBytes ?? 3 * 1024 ** 3);
    let freeBytes: number | null = null;
    if (target.isLocal) {
      let dir = path.join(cfg.releaseBaseDir, target.envKey, 'releases');
      while (!fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
      try {
        const st = fs.statfsSync(dir);
        freeBytes = Number(st.bavail) * Number(st.bsize);
      } catch {
        freeBytes = null;
      }
    } else if (target.ssh) {
      const r = await runSshNode(target.ssh, {
        script: `
const fs = require('node:fs'), path = require('node:path');
let dir = process.argv[1];
while (dir && !fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
try { const st = fs.statfsSync(dir || '/'); process.stdout.write(String(Number(st.bavail) * Number(st.bsize))); }
catch { process.stdout.write(''); }
`,
        args: [cfg.remoteReleaseBaseDir || '/opt/lingcraft'],
        timeoutMs: 20_000,
      }).catch(() => null);
      const text = r?.stdout.trim() || '';
      if (text && /^\d+$/.test(text)) freeBytes = Number(text);
    }
    if (freeBytes === null || !Number.isFinite(freeBytes) || freeBytes < minFreeBytes) {
      const availText =
        freeBytes === null || !Number.isFinite(freeBytes) ? '未知' : `${(freeBytes / 1024 ** 3).toFixed(2)} GB`;
      throw new ApiError(
        400,
        `目标服务器磁盘剩余空间不足 3GB 或无法确认（当前可用 ${availText}，最低要求 ${(minFreeBytes / 1024 ** 3).toFixed(2)} GB）`,
      );
    }
  }

  /** POST /publish（控制器已校验 publish 按钮 + development 角色） */
  async publish(input: unknown, ctx: Context) {
    const body = requireObject(input);
    const envKey = parseEnvKey(body.envKey);
    if (typeof body.packagePath === 'string' && body.packagePath.trim() !== '') {
      throw new ApiError(400, '当前版本发布统一使用本地自动构建，不支持外部 packagePath 参数');
    }
    if (body.packagePath !== undefined && body.packagePath !== null && typeof body.packagePath !== 'string') {
      throw new ApiError(400, '当前版本发布统一使用本地自动构建，不支持外部 packagePath 参数');
    }
    let remark = '';
    if (body.remark !== undefined && body.remark !== null) {
      if (typeof body.remark !== 'string' || body.remark.trim().length > 120) {
        throw new ApiError(400, '备注须为不超过 120 字符的字符串');
      }
      remark = body.remark.trim();
    }
    const version = resolvePublishVersion(ctx.app.config.release.packageRoot, body.version);
    const operator = ctx.currentUser!.username;
    const target = await this.targetContext(envKey, ctx);
    if (!target.isLocal) {
      if (target.server === null || !target.row.domain || !Number.isInteger(Number(target.row.backendPort))) {
        throw new ApiError(400, '目标环境未完成服务器/domain/端口配置');
      }
      await runSsh(target.ssh!, {
        script: `test -f ${shq(`${(ctx.app.config.release.deployOpsDir || '/opt/lingcraft/ops').replace(/\/$/, '')}/local-switch.sh`)} && echo ok\n`,
        timeoutMs: 20_000,
      }).catch(() => {
        throw new ApiError(400, '远端 ops 目录缺少 local-switch.sh，请先完成服务器初始化');
      });
    }
    await this.assertPublishDiskSpace(target, ctx);

    const cfg = ctx.app.config.release;
    const taskId = newTaskId();
    acquireEnvTaskLock(cfg.releaseStateRoot, envKey, taskId);
    try {
      acquireGlobalBuildLock(taskId);
    } catch (err) {
      releaseEnvTaskLock(envKey, taskId);
      throw err;
    }
    try {
      if (target.isLocal) {
        writeJsonAtomic(
          taskFilePath(cfg.releaseStateRoot, envKey, taskId),
          buildInitialTaskJson({
            taskId,
            envKey,
            action: 'publish',
            targetReleaseId: null,
            logs: [`${new Date().toISOString()} 发布任务已受理（版本号 ${version}）`],
          }),
        );
      }
      await createJobRecord({
        taskId,
        envKey,
        action: 'publish',
        releaseId: null,
        targetReleaseId: null,
        operator,
      });
    } catch (err) {
      if (target.isLocal) fs.rmSync(taskFilePath(cfg.releaseStateRoot, envKey, taskId), { force: true });
      releaseGlobalBuildLock(taskId);
      releaseEnvTaskLock(envKey, taskId);
      throw err;
    }

    void this.runPublishBackground(target, taskId, remark, operator, version, ctx)
      .catch((err) => {
        ctx.app.logger.error('[release] publish background error: %s', (err as Error)?.stack || err);
      })
      .finally(() => {
        releaseGlobalBuildLock(taskId);
        releaseEnvTaskLock(envKey, taskId);
      });
    return { taskId };
  }

  private async buildReleaseInChild(
    projectRoot: string,
    workDir: string,
    remark: string,
    operator: string,
    version: string,
    onOutput?: (lines: string[]) => void,
  ): Promise<BuildReleaseResult> {
    const scriptPath = path.join(projectRoot, 'server', 'scripts', 'release-packager.mjs');
    const logPath = path.join(workDir, 'build.log');
    const resultPath = path.join(workDir, 'build-result.json');
    const logFd = fs.openSync(logPath, 'w');
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(
        process.execPath,
        [
          scriptPath,
          '--work-dir',
          workDir,
          '--project-root',
          projectRoot,
          '--remark',
          remark,
          '--created-by',
          operator,
          '--version',
          version,
        ],
        {
          cwd: projectRoot,
          shell: false,
          windowsHide: true,
          stdio: ['ignore', logFd, logFd],
        },
      );
    } finally {
      fs.closeSync(logFd);
    }
    trackChildProcess(child);

    // 增量读取 build.log 并实时上报任务日志/阶段进度（不阻塞子进程，读取失败不影响构建）
    const tailer = createBuildLogTailer(logPath, (lines) => onOutput?.(lines));
    const tailTimer = setInterval(() => tailer.poll(), 800);
    tailTimer.unref();

    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          if (child.pid) {
            const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
              stdio: 'ignore',
              windowsHide: true,
            });
            killer.unref();
          } else {
            child.kill('SIGKILL');
          }
          reject(new Error('本地构建自包含发布包子进程超时（45 分钟）'));
        }, 45 * 60_000);
        child.once('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
        child.once('close', (code, signal) => {
          clearTimeout(timer);
          if (code === 0) resolve();
          else reject(new Error(`构建子进程异常退出（code=${code}, signal=${signal}）`));
        });
      }).catch((err) => {
        tailer.flush();
        const tail = this.readBuildLogTail(logPath);
        throw new Error(`${(err as Error)?.message || String(err)}${tail ? `\n构建日志末尾：\n${tail}` : ''}`);
      });

      tailer.flush();
      const result = JSON.parse(fs.readFileSync(resultPath, 'utf8')) as Omit<BuildReleaseResult, 'cleanup'>;
      if (!result || typeof result.releaseId !== 'string' || typeof result.sha256 !== 'string') {
        throw new Error('构建子进程未返回有效 build-result.json');
      }
      return {
        ...result,
        cleanup: async () => {
          fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
        },
      };
    } finally {
      clearInterval(tailTimer);
    }
  }

  private readBuildLogTail(logPath: string, maxBytes = 4096): string {
    try {
      const st = fs.statSync(logPath);
      const len = Math.min(st.size, maxBytes);
      const fd = fs.openSync(logPath, 'r');
      try {
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, st.size - len);
        return buf.toString('utf8').trim();
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return '';
    }
  }

  private async runPublishBackground(
    target: TargetContext,
    taskId: string,
    remark: string,
    operator: string,
    version: string,
    ctx: Context,
  ) {
    const cfg = ctx.app.config.release;
    let workDir: string | null = null;
    let built: BuildReleaseResult | null = null;
    let releaseId: string | null = null;
    try {
      const projectRoot = findSourceProjectRoot();
      workDir = path.join(projectRoot, 'node_modules', '.cache', 'lc-deploy-jobs', taskId);
      fs.mkdirSync(workDir, { recursive: true });
      await this.reportTask(
        target,
        cfg.releaseStateRoot,
        taskId,
        { status: 'running', step: 'build', progress: 5, targetReleaseId: null },
        `开始本地构建自包含发布包（版本号 ${version}，pnpm build + 生产依赖预装）`,
      );
      // 构建在独立子进程运行：避免 spawnSync 阻塞 Egg worker 事件循环（触发 watcher 超时/worker 重载杀掉任务）
      let buildProgress = 5;
      let flushChain: Promise<void> = Promise.resolve();
      const onBuildOutput = (lines: string[]) => {
        let nextProgress = buildProgress;
        for (const line of lines) {
          const mapped = buildStageProgress(line, nextProgress);
          if (mapped !== null) nextProgress = mapped;
        }
        const patch: Record<string, unknown> = { step: 'build' };
        if (nextProgress > buildProgress) {
          buildProgress = nextProgress;
          patch.progress = nextProgress;
        }
        const logText = lines.join('\n').slice(-8000);
        flushChain = flushChain
          .then(() => this.reportTask(target, cfg.releaseStateRoot, taskId, patch, logText))
          .catch(() => undefined);
      };
      try {
        built = await this.buildReleaseInChild(projectRoot, workDir, remark, operator, version, onBuildOutput);
      } catch (err) {
        await flushChain;
        throw err;
      }
      await flushChain;
      releaseId = built.releaseId;
      await this.reportTask(
        target,
        cfg.releaseStateRoot,
        taskId,
        { step: 'package', progress: 55, targetReleaseId: releaseId },
        `自包含包构建完成：${releaseId}（tar.gz SHA-256=${built.sha256.slice(0, 16)}...）`,
      );

      const releasesDir = path.join(cfg.releaseBaseDir, target.envKey, 'releases');
      if (target.isLocal) {
        const dest = path.join(releasesDir, releaseId);
        if (fs.existsSync(dest)) throw new Error(`目标目录已存在同名版本 ${releaseId}，不可变包拒绝覆盖`);
        const tmpDir = path.join(releasesDir, `.tmp-${taskId}`);
        fs.rmSync(tmpDir, { recursive: true, force: true });
        try {
          await this.reportTask(
            target,
            cfg.releaseStateRoot,
            taskId,
            { step: 'upload', progress: 65 },
            '复制版本目录到本机 releases',
          );
          fs.cpSync(built.releaseDir, tmpDir, { recursive: true, dereference: true });
          fs.renameSync(tmpDir, dest);
        } finally {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        }
      } else {
        const remoteBaseDir = (cfg.remoteReleaseBaseDir || '/opt/lingcraft').replace(/\\/g, '/').replace(/\/$/, '');
        const basePosix = remoteBaseDir;
        const incomingDir = `${basePosix}/incoming`;
        const incoming = `${incomingDir}/${taskId}.tar.gz`;
        await this.reportTask(
          target,
          cfg.releaseStateRoot,
          taskId,
          { step: 'upload', progress: 60 },
          '通过 SFTP 上传发布包到目标机 incoming 暂存区',
        );
        try {
          await runSshRaw(target.ssh!, {
            remoteCommand: `mkdir -p ${shq(incomingDir)}`,
            timeoutMs: 20_000,
          });
          const uploadProgress = this.createUploadProgressReporter(60, 70, (progress, line) =>
            this.reportTask(target, cfg.releaseStateRoot, taskId, { step: 'upload', progress }, line),
          );
          try {
            await uploadSshFile(target.ssh!, built.tarballPath, incoming, {
              timeoutMs: 10 * 60_000,
              onProgress: uploadProgress.onProgress,
            });
          } finally {
            await uploadProgress.flush();
          }
          await this.reportTask(
            target,
            cfg.releaseStateRoot,
            taskId,
            { step: 'upload', progress: 70 },
            '发布包已通过 SFTP 上传到目标机 incoming 暂存区',
          );
          await runSshNode(target.ssh!, {
            script: REMOTE_INSTALL_TARBALL_NODE,
            args: [cfg.remoteReleaseBaseDir || '/opt/lingcraft', target.envKey, taskId, releaseId, built.sha256],
            timeoutMs: 5 * 60_000,
          });
        } finally {
          await runSshRaw(target.ssh!, {
            remoteCommand: `rm -f -- ${shq(incoming)}`,
            timeoutMs: 15_000,
            allowNonZero: true,
          }).catch(() => undefined);
        }
      }

      await this.reportTask(
        target,
        cfg.releaseStateRoot,
        taskId,
        { step: 'switch', progress: 72 },
        '版本包已就位，开始执行备份与原子切换',
      );
      await this.runSwitchBackground(target, {
        releaseId,
        taskId,
        action: 'publish',
        operator,
        packageSha256: built.sha256,
        ctx,
      });
      // runSwitchBackground 内部捕获错误并落 failed，这里检查最终状态向调用方日志保持一致
    } catch (err) {
      await this.ensureFailedTask(
        ctx,
        taskId,
        {
          envKey: target.envKey,
          action: 'publish',
          targetReleaseId: releaseId,
          operator,
          packageSha256: built?.sha256,
        },
        (err as Error)?.message || String(err),
        target,
      );
    } finally {
      if (built) {
        try {
          await built.cleanup?.();
        } catch {
          // 构建临时清理失败不阻塞任务收尾
        }
      }
      if (workDir) {
        fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
        try {
          const cacheRoot = path.dirname(workDir);
          if (fs.existsSync(cacheRoot) && fs.readdirSync(cacheRoot).length === 0) fs.rmdirSync(cacheRoot);
        } catch {
          // 并发任务共享父目录时忽略非空
        }
      }
    }
  }

  /** POST /promote（控制器已校验 publish 按钮 + development/test 角色；测试角色仅允许 test→prod） */
  async promote(input: unknown, ctx: Context) {
    const body = requireObject(input);
    const sourceEnv = parseEnvKey(body.sourceEnv, 'sourceEnv 仅支持 test 或 prod');
    const targetEnv = parseEnvKey(body.targetEnv, 'targetEnv 仅支持 test 或 prod');
    if (sourceEnv === targetEnv) throw new ApiError(400, '源环境与目标环境不能相同');
    const releaseId = assertReleaseId(body.releaseId);
    if (body.confirmNoDbRollback !== true) throw new ApiError(400, '请确认数据库不随版本自动回滚');

    const runtimeEnv = getRuntimeEnv();
    if (runtimeEnv === 'production') {
      throw new ApiError(403, '仅开发环境或测试环境实例可执行版本包转推');
    }
    if (runtimeEnv === 'test' && (sourceEnv !== 'test' || targetEnv !== 'prod')) {
      throw new ApiError(403, '测试环境实例仅允许将本机版本包推送到生产环境');
    }

    const source = await this.targetContext(sourceEnv, ctx);
    const target = await this.targetContext(targetEnv, ctx);
    if (!(await this.checkReleaseExists(source, releaseId, ctx))) {
      throw new ApiError(400, '源环境不存在该版本包或已被物理删除');
    }

    const cfg = ctx.app.config.release;
    const taskId = newTaskId();
    acquireEnvTaskLock(cfg.releaseStateRoot, targetEnv, taskId);
    try {
      if (target.isLocal) {
        writeJsonAtomic(
          taskFilePath(cfg.releaseStateRoot, targetEnv, taskId),
          buildInitialTaskJson({ taskId, envKey: targetEnv, action: 'promote', targetReleaseId: releaseId }),
        );
      }
      await createJobRecord({
        taskId,
        envKey: targetEnv,
        action: 'promote',
        releaseId,
        targetReleaseId: releaseId,
        operator: ctx.currentUser!.username,
      });
    } catch (err) {
      if (target.isLocal) fs.rmSync(taskFilePath(cfg.releaseStateRoot, targetEnv, taskId), { force: true });
      releaseEnvTaskLock(targetEnv, taskId);
      throw err;
    }
    const operator = ctx.currentUser!.username;
    void this.runPromoteBackground(source, target, releaseId, taskId, operator, ctx)
      .catch((err) => {
        ctx.app.logger.error('[release] promote background error: %s', (err as Error)?.stack || err);
      })
      .finally(() => releaseEnvTaskLock(targetEnv, taskId));
    return { taskId };
  }

  private async runPromoteBackground(
    source: TargetContext,
    target: TargetContext,
    releaseId: string,
    taskId: string,
    operator: string,
    ctx: Context,
  ) {
    const cfg = ctx.app.config.release;
    let packageSha256: string | undefined;
    try {
      await this.reportTask(
        target,
        cfg.releaseStateRoot,
        taskId,
        { status: 'running', step: 'transfer', progress: 10 },
        '开始跨机转推已有版本包',
      );
      const targetHas = await this.checkReleaseExists(target, releaseId, ctx);
      if (targetHas) {
        await this.reportTask(
          target,
          cfg.releaseStateRoot,
          taskId,
          { progress: 60 },
          '目标环境已留存该版本包，跳过传输直接切换',
        );
      } else if (source.isLocal && target.isLocal) {
        if (getRuntimeEnv() === 'test') {
          // 测试环境与生产环境同机：经受控 root wrapper 安装（排除运行期目录、原子 rename），不直接写目标 releases
          const installed = await this.callWrapper(
            target,
            'promote-install.sh',
            { sourceEnv: source.envKey, releaseId, operator: operator.slice(0, 120) },
            ctx,
            5 * 60_000,
          );
          await this.reportTask(
            target,
            cfg.releaseStateRoot,
            taskId,
            { progress: 60 },
            installed.alreadyExists === true
              ? '目标环境已留存该版本包，跳过安装直接切换'
              : '已通过受控安装 wrapper 将版本包安装到生产环境（校验源目录并排除运行期目录）',
          );
        } else {
          const srcDir = path.join(cfg.releaseBaseDir, source.envKey, 'releases', releaseId);
          const destDir = path.join(cfg.releaseBaseDir, target.envKey, 'releases', releaseId);
          const tmpDir = path.join(cfg.releaseBaseDir, target.envKey, 'releases', `.tmp-${taskId}`);
          fs.rmSync(tmpDir, { recursive: true, force: true });
          const skipRuntime = (from: string) => {
            const rel = path.relative(srcDir, from).replace(/\\/g, '/');
            return !['server/.egg', 'server/logs', 'server/run'].some((r) => rel === r || rel.startsWith(r + '/'));
          };
          try {
            fs.cpSync(srcDir, tmpDir, { recursive: true, dereference: true, filter: skipRuntime });
            fs.renameSync(tmpDir, destDir);
          } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
          }
          await this.reportTask(
            target,
            cfg.releaseStateRoot,
            taskId,
            { progress: 60 },
            '本地目录间复制完成（保留原 release-meta.json 与内容 hash）',
          );
        }
      } else if (
        source.server &&
        target.server &&
        (Number(source.server.id) === Number(target.server.id) ||
          (source.server.host === target.server.host &&
            Number(source.server.sshPort) === Number(target.server.sshPort)))
      ) {
        await runSshNode(target.ssh!, {
          script: REMOTE_COPY_RELEASE_NODE,
          args: [cfg.remoteReleaseBaseDir || '/opt/lingcraft', source.envKey, target.envKey, releaseId, taskId],
          timeoutMs: 5 * 60_000,
        });
      } else {
        // 跨远端：经开发机瞬时临时文件中转，finally 立即删除，不落开发机归档库
        if (!source.ssh || !target.ssh) throw new Error('跨机流式中转要求源与目标均为已配置 SSH 的远端服务器');
        const projectRoot = findSourceProjectRoot();
        const workDir = path.join(projectRoot, 'node_modules', '.cache', 'lc-deploy-jobs', taskId);
        fs.mkdirSync(workDir, { recursive: true });
        const localTar = path.join(workDir, `${releaseId}.tar.gz`);
        const basePosix = (cfg.remoteReleaseBaseDir || '/opt/lingcraft').replace(/\\/g, '/').replace(/\/$/, '');
        const srcReleasesDir = `${basePosix}/${source.envKey}/releases/${releaseId}`;
        const targetIncomingDir = `${basePosix}/incoming`;
        const targetIncoming = `${targetIncomingDir}/${taskId}.tar.gz`;
        try {
          await runSshRaw(source.ssh!, {
            remoteCommand: `tar --exclude=./server/.egg --exclude=./server/logs --exclude=./server/run -czf - -C ${shq(srcReleasesDir)} .`,
            stdoutFile: localTar,
            timeoutMs: 10 * 60_000,
          });
          const localSha = crypto.createHash('sha256').update(fs.readFileSync(localTar)).digest('hex');
          await this.reportTask(
            target,
            cfg.releaseStateRoot,
            taskId,
            { progress: 40 },
            '源包已拉取到临时中转区，开始上传目标机',
          );
          await runSshRaw(target.ssh!, {
            remoteCommand: `mkdir -p ${shq(targetIncomingDir)}`,
            timeoutMs: 20_000,
          });
          const uploadProgress = this.createUploadProgressReporter(40, 55, (progress, line) =>
            this.reportTask(target, cfg.releaseStateRoot, taskId, { progress }, line),
          );
          try {
            await uploadSshFile(target.ssh!, localTar, targetIncoming, {
              timeoutMs: 10 * 60_000,
              onProgress: uploadProgress.onProgress,
            });
          } finally {
            await uploadProgress.flush();
          }
          await runSshNode(target.ssh!, {
            script: REMOTE_INSTALL_TARBALL_NODE,
            args: [cfg.remoteReleaseBaseDir || '/opt/lingcraft', target.envKey, taskId, releaseId, localSha],
            timeoutMs: 5 * 60_000,
          });
          packageSha256 = localSha;
          await this.reportTask(
            target,
            cfg.releaseStateRoot,
            taskId,
            { progress: 60 },
            `SHA-256 比对一致（${localSha.slice(0, 16)}...），远端临时包与本地中转临时文件已清理`,
          );
        } finally {
          fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
          await runSshRaw(target.ssh!, {
            remoteCommand: `rm -f -- ${shq(targetIncoming)}`,
            timeoutMs: 15_000,
            allowNonZero: true,
          }).catch(() => undefined);
        }
      }

      await this.runSwitchBackground(target, {
        releaseId,
        taskId,
        action: 'promote',
        operator,
        packageSha256,
        ctx,
      });
      const localFile = readJsonObject(taskFilePath(cfg.releaseStateRoot, target.envKey, taskId));
      if (target.isLocal && localFile?.status !== 'success') {
        // runSwitchBackground 已写 failed，不覆盖
        return;
      }
    } catch (err) {
      await this.ensureFailedTask(
        ctx,
        taskId,
        { envKey: target.envKey, action: 'promote', targetReleaseId: releaseId, operator, packageSha256 },
        (err as Error)?.message || String(err),
        target,
      );
    }
  }

  /** POST /precheck：环境范围校验（控制器负责按钮/角色差异），返回真实探测项 */
  async precheck(input: unknown, ctx: Context) {
    const body = requireObject(input);
    const envKey = parseEnvKey(body.envKey);
    assertEnvOperationScope(envKey);
    const target = await this.targetContext(envKey, ctx);
    const cfg = ctx.app.config.release;
    type CheckItem = { key: string; label: string; ok: boolean; detail: string; level: 'ok' | 'warn' | 'fail' };
    let items: CheckItem[] = [];

    if (target.isLocal) {
      items = await collectLocalPrecheckItems({
        envKey,
        releaseBaseDir: cfg.releaseBaseDir,
        releaseStateRoot: cfg.releaseStateRoot,
        testMode: Boolean(cfg.releaseTestMode),
        minFreeBytes: Number(cfg.minFreeBytes || 3 * 1024 ** 3),
        defaultStorageDir: (ctx.app.config.fileStorage as { dir?: string } | undefined)?.dir || '',
        backendPort: Number(target.row.backendPort),
      });
    } else {
      const result = await runSshNode(target.ssh!, {
        script: REMOTE_PRECHECK_NODE,
        args: [
          cfg.remoteReleaseBaseDir || '/opt/lingcraft',
          envKey,
          (cfg.deployOpsDir || '/opt/lingcraft/ops').replace(/\/$/, ''),
          String(target.row.backendPort || 7001),
          cfg.releaseTestMode ? 'true' : 'false',
          String(Number(cfg.minFreeBytes || 3 * 1024 ** 3)),
        ],
        timeoutMs: 40_000,
      });
      const parsed = JSON.parse(result.stdout.trim() || '{}') as { items?: CheckItem[] };
      if (Array.isArray(parsed.items)) items = parsed.items;
    }
    const ok = items.every((i) => i.level !== 'fail');
    return { ok, envKey, items };
  }

  private async resolveBackup(envKey: DeployEnvKey, rawFile: unknown, ctx: Context) {
    assertEnvOperationScope(envKey);
    const file = assertBackupFileName(rawFile, '备份文件名不合法');
    const target = await this.targetContext(envKey, ctx);
    const cfg = ctx.app.config.release;
    const backupDir = path.join(cfg.releaseBaseDir, envKey, 'backups');
    if (target.isLocal) {
      const full = path.join(backupDir, file);
      let st: fs.Stats;
      try {
        st = fs.lstatSync(full);
      } catch {
        throw new ApiError(404, '备份文件不存在');
      }
      if (!st.isFile() || st.isSymbolicLink() || path.dirname(safeRealpath(full) || '') !== safeRealpath(backupDir)) {
        throw new ApiError(404, '备份文件不存在');
      }
      return { target, file, localPath: full, remotePath: null as string | null, sizeBytes: st.size };
    }
    const remotePath = `${(cfg.remoteReleaseBaseDir || '/opt/lingcraft').replace(/\\/g, '/').replace(/\/$/, '')}/${envKey}/backups/${file}`;
    const result = await runSshRaw(target.ssh!, {
      remoteCommand: `test -f ${shq(remotePath)} && stat -c %s ${shq(remotePath)}`,
      timeoutMs: 20_000,
    }).catch(() => null);
    if (!result) throw new ApiError(404, '备份文件不存在');
    return {
      target,
      file,
      localPath: null as string | null,
      remotePath,
      sizeBytes: Number(result.stdout.trim()) || null,
    };
  }

  /** GET /backups/download 前调用：返回可直接赋给 ctx.body 的流与响应头 */
  async prepareBackupDownload(rawEnv: unknown, rawFile: unknown, ctx: Context) {
    const envKey = parseEnvKey(rawEnv);
    const resolved = await this.resolveBackup(envKey, rawFile, ctx);
    return { ...resolved, envKey };
  }

  async openBackupStream(envKey: DeployEnvKey, remotePath: string, ctx: Context) {
    const target = await this.targetContext(envKey, ctx);
    const opened = await openSshStream(target.ssh!, `cat -- ${shq(remotePath)}`);
    opened.done.catch((err) => ctx.logger.warn('[release] 远端备份流中断: %s', (err as Error).message));
    return opened.stream;
  }

  /** POST /backups/delete：先整批校验全部存在合法再删除 */
  async deleteBackups(input: unknown, ctx: Context) {
    const body = requireObject(input);
    const envKey = parseEnvKey(body.envKey);
    assertEnvOperationScope(envKey);
    if (!Array.isArray(body.files) || body.files.length < 1 || body.files.length > 100) {
      throw new ApiError(400, 'files 须为 1–100 个备份文件名的数组');
    }
    for (const f of body.files) assertBackupFileName(f);
    const files = body.files as string[];
    if (new Set(files).size !== files.length) throw new ApiError(400, '备份文件名重复');

    const target = await this.targetContext(envKey, ctx);
    const cfg = ctx.app.config.release;
    if (!target.isLocal) {
      const result = await runSshNode(target.ssh!, {
        script: REMOTE_DELETE_BACKUPS_NODE,
        args: [cfg.remoteReleaseBaseDir || '/opt/lingcraft', envKey],
        input: JSON.stringify({ files }),
        timeoutMs: 30_000,
      });
      const parsed = JSON.parse(result.stdout.trim() || '{}') as {
        ok: boolean;
        message?: string;
        deletedCount?: number;
      };
      if (!parsed.ok) throw new ApiError(400, parsed.message || '备份删除校验失败');
      return { deletedCount: Number(parsed.deletedCount ?? files.length) };
    }

    const backupDir = path.join(cfg.releaseBaseDir, envKey, 'backups');
    const backupReal = safeRealpath(backupDir);
    for (const f of files) {
      const full = path.join(backupDir, f);
      let st: fs.Stats;
      try {
        st = fs.lstatSync(full);
      } catch {
        throw new ApiError(400, '部分备份文件不存在');
      }
      if (!st.isFile() || st.isSymbolicLink() || path.dirname(safeRealpath(full) || '') !== backupReal) {
        throw new ApiError(400, '部分备份文件不存在或路径越界');
      }
    }
    for (const f of files) fs.unlinkSync(path.join(backupDir, f));
    return { deletedCount: files.length };
  }

  /** POST /db/restore：仅 development + configServer（控制器已校验角色） */
  async restoreDatabase(input: unknown, ctx: Context) {
    const body = requireObject(input);
    const envKey = parseEnvKey(body.envKey);
    const backupFile = assertBackupFileName(body.backupFile, '备份文件名格式不正确');
    const row = await this.registry.getEnvRow(envKey);
    if (!row.domain) throw new ApiError(400, '环境域名尚未配置，请先配置域名');
    if (typeof body.confirmDomain !== 'string' || !body.confirmDomain || body.confirmDomain !== row.domain) {
      throw new ApiError(400, '确认域名不匹配');
    }
    const target = await this.targetContext(envKey, ctx);
    await this.resolveBackup(envKey, backupFile, ctx); // 确认文件真实存在且路径安全

    const cfg = ctx.app.config.release;
    const taskId = newTaskId();
    acquireEnvTaskLock(cfg.releaseStateRoot, envKey, taskId);
    try {
      if (target.isLocal) {
        writeJsonAtomic(
          taskFilePath(cfg.releaseStateRoot, envKey, taskId),
          buildInitialTaskJson({
            taskId,
            envKey,
            action: 'db-restore',
            targetReleaseId: null,
            logs: [`${new Date().toISOString()} 数据库恢复任务已受理，备份=${backupFile}`],
          }),
        );
      }
      await createJobRecord({
        taskId,
        envKey,
        action: 'db-restore',
        releaseId: null,
        targetReleaseId: null,
        operator: ctx.currentUser!.username,
      });
    } catch (err) {
      if (target.isLocal) fs.rmSync(taskFilePath(cfg.releaseStateRoot, envKey, taskId), { force: true });
      releaseEnvTaskLock(envKey, taskId);
      throw err;
    }

    const operator = ctx.currentUser!.username;
    void this.runDbRestoreBackground(target, taskId, backupFile, operator, ctx)
      .catch((err) => ctx.app.logger.error('[release] db restore error: %s', (err as Error)?.stack || err))
      .finally(() => releaseEnvTaskLock(envKey, taskId));
    return { taskId };
  }

  private async runDbRestoreBackground(
    target: TargetContext,
    taskId: string,
    backupFile: string,
    operator: string,
    ctx: Context,
  ) {
    const cfg = ctx.app.config.release;
    const payload = { backupFile, taskId, operator: operator.slice(0, 120) };
    try {
      if (target.isLocal) {
        if (!readJsonObject(taskFilePath(cfg.releaseStateRoot, target.envKey, taskId))) {
          writeJsonAtomic(
            taskFilePath(cfg.releaseStateRoot, target.envKey, taskId),
            buildInitialTaskJson({
              taskId,
              envKey: target.envKey,
              action: 'db-restore',
              targetReleaseId: null,
              logs: [`${new Date().toISOString()} 已调用 db-restore-run.sh`],
            }),
          );
        }
        await this.callWrapper(target, 'db-restore-run.sh', payload, ctx, 120_000);
        const task = await pollLocalTaskToTerminal({
          stateRoot: cfg.releaseStateRoot,
          envKey: target.envKey,
          taskId,
          deadlineMs: PUBLISH_TASK_DEADLINE_MS,
        });
        if (task.status !== 'success') throw new Error(String(task.error || '数据库恢复未成功'));
        return;
      }

      const body = await this.callWrapper(target, 'db-restore-run.sh', payload, ctx, 120_000);
      const unitName = typeof body.unit === 'string' && body.unit ? body.unit : undefined;
      const task = await this.pollRemoteTask(
        target,
        cfg.remoteReleaseStateRoot || '/var/lib/lingcraft',
        taskId,
        PUBLISH_TASK_DEADLINE_MS,
        unitName,
      );
      if (task.status !== 'success') throw new Error(String(task.error || '远端数据库恢复未成功'));
    } catch (err) {
      const message = (err as Error)?.message || String(err);
      if (target.isLocal) {
        const existing = readJsonObject(taskFilePath(cfg.releaseStateRoot, target.envKey, taskId));
        if (existing?.status !== 'success' && existing?.status !== 'failed') {
          await updateLocalTask(
            cfg.releaseStateRoot,
            target.envKey,
            taskId,
            {
              status: 'failed',
              action: 'db-restore',
              progress: 100,
              error: message.slice(0, 1000),
              finishedAt: new Date().toISOString(),
            },
            `恢复失败: ${message}`,
          ).catch(() => undefined);
        }
      } else {
        await this.updateJobStatusFallback(taskId, message);
      }
    }
  }

  /** 供控制器未传 env 时根据本地 job 反查环境 */
  async findJobEnvKey(taskId: string): Promise<TaskEnvKey | null> {
    if (!TASK_ID_PATTERN.test(taskId) || taskId.includes('..')) return null;
    const job = await SysDeployJob.findOne({ taskId });
    if (!job || (job.envKey !== 'dev' && job.envKey !== 'test' && job.envKey !== 'prod')) return null;
    return job.envKey;
  }

  /** 测试环境实例仅可读取其自身发起的生产推送任务（用于任务进度轮询） */
  async isOwnedTestPushTask(taskId: string): Promise<boolean> {
    if (!TASK_ID_PATTERN.test(taskId) || taskId.includes('..')) return false;
    const job = await SysDeployJob.findOne({ taskId, envKey: 'prod', action: 'promote' });
    return Boolean(job);
  }

  /**
   * POST /sync（控制器已校验 syncData 按钮 + development/test 角色；本方法再校验方向）：
   * 目标恒为本机命名空间（development 为 dev），源环境必须是本机角色的上游；
   * #100 接管为后台源端只读拉取（落地本机临时区并校验，不导入；导入由 #101 实现）。
   */
  async sync(input: unknown, ctx: Context) {
    const body = requireObject(input);
    const sourceEnv = parseEnvKey(body.sourceEnv, 'sourceEnv 仅支持 test 或 prod');
    const runtimeEnv = getRuntimeEnv();
    assertSyncDirection(sourceEnv, runtimeEnv);
    const targetEnv = syncTaskEnvKeyOf(runtimeEnv);

    const cfg = ctx.app.config.release;
    const taskId = newTaskId();
    acquireEnvTaskLock(cfg.releaseStateRoot, targetEnv, taskId, '本机已有正在执行的同步任务');
    try {
      writeJsonAtomic(
        taskFilePath(cfg.releaseStateRoot, targetEnv, taskId),
        buildInitialTaskJson({ taskId, envKey: targetEnv, action: 'sync', targetReleaseId: null }),
      );
      await createJobRecord({
        taskId,
        envKey: targetEnv,
        action: 'sync',
        releaseId: null,
        targetReleaseId: null,
        operator: ctx.currentUser!.username,
      });
    } catch (err) {
      fs.rmSync(taskFilePath(cfg.releaseStateRoot, targetEnv, taskId), { force: true });
      releaseEnvTaskLock(targetEnv, taskId);
      throw err;
    }
    const stopHeartbeat = startTaskHeartbeat(cfg.releaseStateRoot, targetEnv, taskId);
    const operator = ctx.currentUser!.username;
    void this.runSyncBackground({ sourceEnv, targetEnv, taskId, operator, ctx })
      .catch((err) => {
        ctx.logger.error('[release] 同步后台任务异常: %s', err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        stopHeartbeat();
        releaseEnvTaskLock(targetEnv, taskId);
      });
    return { taskId, sourceEnv, targetEnv };
  }

  /**
   * 后台执行环境数据同步（票 #100 只读拉取 + 票 #101 本机覆盖导入）：
   * 源端只读拉取/清单回读校验 → 进入维护态 → 本机覆盖导入（先快照、先文件后库、排除三表）→
   * 进程内 schema 对齐 → 清除维护态并回写完成提示（需重新登录；开发机需手动重启）。
   */
  private async runSyncBackground(opts: {
    sourceEnv: DeployEnvKey;
    targetEnv: TaskEnvKey;
    taskId: string;
    operator: string;
    ctx: Context;
  }): Promise<void> {
    const cfg = opts.ctx.app.config.release;
    const stateRoot = cfg.releaseStateRoot;
    const targetRef = { envKey: opts.targetEnv, isLocal: true };
    const stagingDir = syncStagingDir(stateRoot, opts.targetEnv, opts.taskId);
    const paths = syncStagingPaths(stagingDir);
    const startedMs = Date.now();
    const runtimeEnv = getRuntimeEnv();
    const orm = opts.ctx.app.config.orm as unknown as {
      host: string;
      port: number | string;
      user: string;
      password: string;
      database: string;
    };
    let maintenanceActive = false;
    try {
      await this.reportTask(
        targetRef,
        stateRoot,
        opts.taskId,
        { status: 'running', step: 'precheck', progress: 5 },
        `开始环境数据同步（源端只读拉取 → 本机覆盖导入 → schema 对齐）：源环境 ${opts.sourceEnv}`,
      );
      const source = await this.targetContext(opts.sourceEnv, opts.ctx);
      const isRemote = Boolean(source.ssh);
      if (!isRemote && !source.isLocal) throw new Error('无法确定源环境执行方式');

      await fs.promises.rm(stagingDir, { recursive: true, force: true });
      await fs.promises.mkdir(stagingDir, { recursive: true });

      const metaResult = isRemote
        ? await runSshNode(source.ssh!, {
            script: REMOTE_SOURCE_INFO_NODE,
            args: [opts.sourceEnv],
            timeoutMs: SYNC_SOURCE_INFO_TIMEOUT_MS,
          })
        : await runLocalNodeScript({
            script: REMOTE_SOURCE_INFO_NODE,
            args: [opts.sourceEnv],
            timeoutMs: SYNC_SOURCE_INFO_TIMEOUT_MS,
          });
      const info = parseSyncSourceInfoOutput(metaResult.stdout, { remote: isRemote });
      const storageDir = assertSafeStorageDir(info.fileStorageDir, { remote: isRemote });
      const definerNotes = describeDefinerImpact(info.objects);
      const objSummary = `trigger ${info.objects.triggers} / view ${info.objects.views} / procedure ${info.objects.procedures} / function ${info.objects.functions} / event ${info.objects.events}`;
      await this.reportTask(
        targetRef,
        stateRoot,
        opts.taskId,
        { step: 'files', progress: 20 },
        `源端预检完成（${isRemote ? 'SSH' : '本机'}，源库 ${info.database}）：${objSummary}${info.objectsError ? `；对象探测失败：${info.objectsError}` : ''}`,
      );
      if (definerNotes.length > 0) {
        await this.reportTask(targetRef, stateRoot, opts.taskId, {}, definerNotes.join('；'));
      }

      if (isRemote) {
        await runSshRaw(source.ssh!, {
          remoteCommand: `tar -czf - -C ${shq(storageDir)} .`,
          stdoutFile: paths.uploadsFile,
          timeoutMs: SYNC_PULL_TIMEOUT_MS,
        });
      } else {
        await pullLocalTarToFile(storageDir, paths.uploadsFile, SYNC_PULL_TIMEOUT_MS);
      }
      const uploadsInfo = await verifyStagedGzipArtifact(paths.uploadsFile);
      await this.reportTask(
        targetRef,
        stateRoot,
        opts.taskId,
        { step: 'db', progress: 50 },
        `上传文件归档已拉取并校验（${SYNC_ARTIFACT_UPLOADS_FILE}）：${uploadsInfo.sizeBytes} 字节，SHA-256 ${uploadsInfo.sha256.slice(0, 16)}…`,
      );

      if (isRemote) {
        await runSshNode(source.ssh!, {
          script: REMOTE_DUMP_DB_NODE,
          args: [opts.sourceEnv],
          stdoutFile: paths.dbFile,
          timeoutMs: SYNC_PULL_TIMEOUT_MS,
        });
      } else {
        await runLocalNodeScript({
          script: REMOTE_DUMP_DB_NODE,
          args: [opts.sourceEnv],
          stdoutFile: paths.dbFile,
          timeoutMs: SYNC_PULL_TIMEOUT_MS,
        });
      }
      const dbInfo = await verifyStagedGzipArtifact(paths.dbFile);
      await this.reportTask(
        targetRef,
        stateRoot,
        opts.taskId,
        { step: 'verify', progress: 85 },
        `数据库只读导出已拉取并校验（${SYNC_ARTIFACT_DB_FILE}，已排除 ${SYNC_EXCLUDED_TABLES.join(' / ')}）：${dbInfo.sizeBytes} 字节，SHA-256 ${dbInfo.sha256.slice(0, 16)}…`,
      );

      const manifest: Record<string, unknown> = {
        version: 1,
        taskId: opts.taskId,
        sourceEnv: opts.sourceEnv,
        targetEnv: opts.targetEnv,
        createdAt: new Date().toISOString(),
        db: {
          file: SYNC_ARTIFACT_DB_FILE,
          sizeBytes: dbInfo.sizeBytes,
          sha256: dbInfo.sha256,
          uncompressedBytes: dbInfo.uncompressedBytes,
          excludedTables: [...SYNC_EXCLUDED_TABLES],
        },
        uploads: {
          file: SYNC_ARTIFACT_UPLOADS_FILE,
          sizeBytes: uploadsInfo.sizeBytes,
          sha256: uploadsInfo.sha256,
          uncompressedBytes: uploadsInfo.uncompressedBytes,
        },
        source: {
          database: info.database,
          fileStorageDir: storageDir,
          objects: info.objects,
          objectsError: info.objectsError,
          definerNotes,
        },
      };
      writeJsonAtomic(paths.manifestFile, manifest);
      // 按清单期望值回读复核一次，保证导入前直接信任 manifest（大小/SHA-256/gzip 完整性）
      await verifyStagedGzipArtifact(paths.uploadsFile, {
        sizeBytes: uploadsInfo.sizeBytes,
        sha256: uploadsInfo.sha256,
      });
      await verifyStagedGzipArtifact(paths.dbFile, { sizeBytes: dbInfo.sizeBytes, sha256: dbInfo.sha256 });

      await this.reportTask(
        targetRef,
        stateRoot,
        opts.taskId,
        { step: 'maintenance', progress: 88 },
        '拉取产物与清单回读校验通过；进入维护态（/api/* 返回 503，仅放行 /api/health），开始本机覆盖导入',
      );
      enterMaintenance({ action: 'sync', taskId: opts.taskId, message: DEFAULT_MAINTENANCE_MESSAGE });
      maintenanceActive = true;

      const targetStorageDir = ((opts.ctx.app.config.fileStorage as { dir?: string } | undefined)?.dir || '').trim();
      await this.reportTask(
        targetRef,
        stateRoot,
        opts.taskId,
        { step: 'import', progress: 90 },
        `正在执行本机覆盖导入：目标库 ${orm.database}；安全快照 → uploads 整体替换 → DROP 非排除视图/表并导入 → 排除三表行数复核`,
      );
      const importResult = await runSyncImportApply({
        config: {
          host: orm.host,
          port: Number(orm.port || 3306),
          user: orm.user,
          password: orm.password,
          database: orm.database,
        },
        dbFile: paths.dbFile,
        uploadsFile: paths.uploadsFile,
        uploadsDir: targetStorageDir,
        backupDir: resolveSyncImportBackupDir(),
        onProgress: (line) => opts.ctx.logger.info('[release][sync-import] %s', line),
      });

      await this.reportTask(
        targetRef,
        stateRoot,
        opts.taskId,
        { step: 'align', progress: 95 },
        `覆盖导入完成（安全快照 ${importResult.backup.filePath}）；开始进程内 schema 对齐`,
      );
      try {
        await runAppBootstrap(opts.ctx.app, { refreshModelSchema: true });
      } catch (alignError) {
        throw new Error(
          `覆盖导入已完成（安全快照 ${importResult.backup.filePath}），但进程内 schema 对齐失败：` +
            (alignError instanceof Error ? alignError.message : String(alignError)),
          { cause: alignError },
        );
      }

      const restartHint =
        runtimeEnv === 'test'
          ? '测试环境：请重启测试服务并确认 /api/health 正常；完成后使用源环境账号重新登录。'
          : 'Windows 开发机无法自重启：请手动重启开发服务（也可运行 db:align 对齐 schema）；完成后使用源环境账号重新登录。';
      const uploadsSummary = importResult.uploads.replaced
        ? `uploads 已整体替换（${importResult.uploads.entries} 个条目）`
        : 'uploads 未改动';
      const finishedAt = new Date().toISOString();
      await updateLocalTask(
        stateRoot,
        opts.targetEnv,
        opts.taskId,
        {
          status: 'success',
          step: 'done',
          progress: 100,
          error: null,
          finishedAt,
          syncResult: {
            manifestFile: SYNC_MANIFEST_FILE,
            db: {
              file: SYNC_ARTIFACT_DB_FILE,
              sizeBytes: dbInfo.sizeBytes,
              sha256: dbInfo.sha256,
              uncompressedBytes: dbInfo.uncompressedBytes,
            },
            uploads: {
              file: SYNC_ARTIFACT_UPLOADS_FILE,
              sizeBytes: uploadsInfo.sizeBytes,
              sha256: uploadsInfo.sha256,
              uncompressedBytes: uploadsInfo.uncompressedBytes,
            },
            sourceObjects: info.objects,
            definerNotes,
            import: {
              backup: importResult.backup,
              uploads: importResult.uploads,
              dropped: importResult.dropped,
              preserved: importResult.preserved,
              imported: importResult.imported,
            },
            maintenanceCleared: true,
            reloginRequired: true,
            restartRequired: true,
            runtimeEnv,
            completionHint: restartHint,
          },
        },
        `环境数据同步完成：本机库 ${orm.database} DROP 表 ${importResult.dropped.tables.length} 张 / 视图 ${importResult.dropped.views.length} 个，` +
          `保留部署三表 ${JSON.stringify(importResult.preserved)}；${uploadsSummary}；已执行进程内 schema 对齐；维护态已解除。${restartHint}`,
      );
      appendEvent(stateRoot, opts.targetEnv, {
        id: `${opts.taskId}-success-${Date.now()}`,
        envKey: opts.targetEnv,
        action: 'sync',
        actionLabel: this.actionLabel('sync'),
        releaseId: null,
        previousReleaseId: null,
        operator: opts.operator.slice(0, 64),
        status: 'success',
        durationMs: Date.now() - startedMs,
        backupFile: path.basename(importResult.backup.filePath),
        packageSha256: null,
        note: `源环境 ${opts.sourceEnv} 数据已覆盖导入本机库 ${orm.database}（保留部署三表）并完成 schema 对齐；需重新登录`,
      });
      exitMaintenance(opts.taskId);
      maintenanceActive = false;
    } catch (err) {
      const rawMessage = err instanceof Error ? err.message : String(err);
      let message = rawMessage;
      if (err instanceof SyncImportPhaseError) {
        if (err.phase === 'validation') message = `产物校验失败，已中止（零改动）：${err.message}`;
        else if (err.phase === 'plan') message = `读取 DROP 计划失败，已中止（零改动）：${err.message}`;
        else if (err.phase === 'snapshot') message = `安全快照失败，已中止（零改动）：${err.message}`;
        else if (err.phase === 'apply') {
          message = `覆盖导入失败（安全快照保留在 ${err.backup?.filePath ?? '未知'}）：${err.message}`;
        }
      }
      await fs.promises.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
      await this.ensureFailedTask(
        opts.ctx,
        opts.taskId,
        {
          envKey: opts.targetEnv,
          action: 'sync',
          targetReleaseId: null,
          operator: opts.operator,
        },
        message,
        targetRef,
      ).catch(() => undefined);
      opts.ctx.logger.warn('[release] 同步失败（task=%s）：%s', opts.taskId, message.slice(0, 300));
    } finally {
      if (maintenanceActive) {
        exitMaintenance(opts.taskId);
      }
    }
  }

  /** POST /bootstrap：仅 development + configServer；异步初始化目标服务器（测试模式仅只读探测） */
  async bootstrap(input: unknown, ctx: Context) {
    const body = requireObject(input);
    const envKey = parseEnvKey(body.envKey);
    const row = await this.registry.getEnvRow(envKey);
    let serverId: number | null = null;
    if (body.serverId !== undefined && body.serverId !== null && body.serverId !== '') {
      const parsed = Number(body.serverId);
      if (!Number.isInteger(parsed) || parsed <= 0) throw new ApiError(400, 'serverId 必须为正整数');
      serverId = parsed;
    } else if (row.serverId !== null && row.serverId !== undefined) {
      const parsed = Number(row.serverId);
      if (Number.isInteger(parsed) && parsed > 0) serverId = parsed;
    }
    if (!serverId) throw new ApiError(400, '请先配置目标服务器 SSH 连接');

    const server = await SysDeployServer.findOne({ id: serverId });
    if (!server) throw new ApiError(400, '请先配置目标服务器 SSH 连接');
    const ssh: SshConnectionTarget = this.releaseServerService.buildSshTarget(
      server,
      ctx.app.config.release,
      ctx.app.config.jwt.secret,
      ctx.app.logger,
    );
    const cfg = ctx.app.config.release;
    const isLocal =
      this.registry.isLocalTarget(getRuntimeEnv(), envKey, row) && Number(row.serverId) === Number(serverId);
    const taskId = newTaskId();
    acquireEnvTaskLock(cfg.releaseStateRoot, envKey, taskId);
    try {
      writeJsonAtomic(
        taskFilePath(cfg.releaseStateRoot, envKey, taskId),
        buildInitialTaskJson({
          taskId,
          envKey,
          action: 'bootstrap',
          targetReleaseId: null,
          logs: [`${new Date().toISOString()} 服务器初始化任务已受理（serverId=${serverId}）`],
        }),
      );
      await createJobRecord({
        taskId,
        envKey,
        action: 'bootstrap',
        releaseId: null,
        targetReleaseId: null,
        operator: ctx.currentUser!.username,
      });
    } catch (err) {
      fs.rmSync(taskFilePath(cfg.releaseStateRoot, envKey, taskId), { force: true });
      releaseEnvTaskLock(envKey, taskId);
      throw err;
    }

    const operator = ctx.currentUser!.username;
    void this.runBootstrapBackground(
      { envKey, isLocal: cfg.releaseTestMode ? false : isLocal, serverId, ssh, serverRow: server },
      taskId,
      operator,
      ctx,
    )
      .catch((err) => ctx.app.logger.error('[release] bootstrap background error: %s', (err as Error)?.stack || err))
      .finally(() => releaseEnvTaskLock(envKey, taskId));
    return { taskId };
  }

  private runLocalCommand(
    command: string,
    args: string[],
    opts: { env?: NodeJS.ProcessEnv; timeoutMs: number; cwd?: string },
  ): Promise<{ code: number; stdout: string; stderr: string }> {
    return new Promise((resolve) => {
      let child;
      try {
        child = spawn(command, args, {
          shell: false,
          cwd: opts.cwd,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: opts.env ? { ...process.env, ...opts.env } : process.env,
        });
      } catch (err) {
        resolve({ code: -1, stdout: '', stderr: (err as Error).message });
        return;
      }
      trackChildProcess(child);
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => child.kill('SIGKILL'), opts.timeoutMs);
      child.stdout?.on('data', (c: Buffer) => {
        stdout = (stdout + c.toString('utf8')).slice(-512_000);
      });
      child.stderr?.on('data', (c: Buffer) => {
        stderr = (stderr + c.toString('utf8')).slice(-64_000);
      });
      child.on('error', (err) => {
        clearTimeout(timer);
        resolve({ code: -1, stdout, stderr: stderr + '\n' + err.message });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code: code ?? -1, stdout, stderr });
      });
    });
  }

  private async runBootstrapBackground(
    target: {
      envKey: DeployEnvKey;
      isLocal: boolean;
      serverId: number;
      ssh: SshConnectionTarget;
      serverRow: SysDeployServer;
    },
    taskId: string,
    operator: string,
    ctx: Context,
  ) {
    const cfg = ctx.app.config.release;
    let localWork: string | null = null;
    try {
      await updateLocalTask(
        cfg.releaseStateRoot,
        target.envKey,
        taskId,
        { action: 'bootstrap', status: 'running', step: 'check', progress: 10 },
        '开始服务器初始化检查',
      );

      if (cfg.releaseTestMode) {
        // 测试模式：绝不执行远程 apt/安装，仅允许本机只读 --check 探测
        const scriptPath = path.join(findSourceProjectRoot(), 'deploy', 'server', 'bootstrap-host.sh');
        let checkSummary: Record<string, unknown> | null = null;
        const res = await this.runLocalCommand('bash', [toPosix(scriptPath), '--check'], {
          timeoutMs: 30_000,
          env: {
            RELEASE_BASE_DIR: toPosix(cfg.releaseBaseDir),
            RELEASE_STATE_ROOT: toPosix(cfg.releaseStateRoot),
          },
        });
        try {
          const lines = res.stdout
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean);
          checkSummary = lines.length ? JSON.parse(lines[lines.length - 1]) : null;
        } catch {
          checkSummary = null;
        }
        await updateLocalTask(
          cfg.releaseStateRoot,
          target.envKey,
          taskId,
          {
            action: 'bootstrap',
            status: 'success',
            step: 'done',
            progress: 100,
            finishedAt: new Date().toISOString(),
            summary: {
              testMode: true,
              simulated: true,
              serverId: target.serverId,
              checkOk: Boolean(checkSummary?.ok),
              summary: checkSummary,
            },
          },
          '测试模式未执行 apt/远程安装；初始化流程模拟完成',
        );
        return;
      }

      // 真实模式：打包本地 deploy/ 目录并上传远端临时目录，设置 LC_DEPLOY_SOURCE_DIR 执行
      const deployDir = path.join(findSourceProjectRoot(), 'deploy');
      localWork = path.join(findSourceProjectRoot(), 'node_modules', '.cache', 'lc-bootstrap', taskId);
      fs.mkdirSync(localWork, { recursive: true });
      const archive = path.join(localWork, 'deploy.tar.gz');
      await updateLocalTask(
        cfg.releaseStateRoot,
        target.envKey,
        taskId,
        { action: 'bootstrap', step: 'upload', progress: 25 },
        '打包 deploy/ 源码目录准备上传目标服务器',
      );
      const tarRes = await this.runLocalCommand(
        'tar',
        ['-czf', path.basename(archive), '-C', toPosix(deployDir), '.'],
        {
          cwd: path.dirname(archive),
          timeoutMs: 120_000,
        },
      );
      if (tarRes.code !== 0 || !fs.existsSync(archive)) {
        throw new Error(`打包 deploy 目录失败：${tarRes.stderr || tarRes.code}`);
      }

      const prefix = target.ssh.username === 'root' ? [] : ['sudo', '-n'];
      if (!target.isLocal) {
        const remoteDir = `/tmp/lc-bootstrap-${taskId}`;
        const remoteTar = `${remoteDir}.tar.gz`;
        try {
          await runSshRaw(target.ssh, {
            remoteCommand: `rm -rf -- ${shq(remoteDir)} && mkdir -p ${shq(remoteDir)}`,
            timeoutMs: 30_000,
          });
          const bootstrapUploadProgress = this.createUploadProgressReporter(25, 50, (progress, line) =>
            updateLocalTask(
              cfg.releaseStateRoot,
              target.envKey,
              taskId,
              { action: 'bootstrap', step: 'upload', progress },
              line,
            ).then(() => undefined),
          );
          try {
            await uploadSshFile(target.ssh, archive, remoteTar, {
              timeoutMs: 5 * 60_000,
              onProgress: bootstrapUploadProgress.onProgress,
            });
          } finally {
            await bootstrapUploadProgress.flush();
          }
          const extractCmd = [...prefix, 'tar', '-xzf', remoteTar, '-C', remoteDir];
          await runSshRaw(target.ssh, {
            remoteCommand: extractCmd.map(shq).join(' '),
            timeoutMs: 60_000,
          });
          await updateLocalTask(
            cfg.releaseStateRoot,
            target.envKey,
            taskId,
            { action: 'bootstrap', step: 'apply', progress: 55 },
            '已上传部署包，开始以 root/sudo 执行 bootstrap-host.sh',
          );
          const bootstrapCmd = [
            ...prefix,
            'env',
            `LC_DEPLOY_SOURCE_DIR=${remoteDir}`,
            'DEBIAN_FRONTEND=noninteractive',
            'bash',
            `${remoteDir}/server/bootstrap-host.sh`,
          ];
          const res = await runSshRaw(target.ssh, {
            remoteCommand: bootstrapCmd.map(shq).join(' '),
            timeoutMs: 20 * 60_000,
            allowNonZero: true,
          });
          await this.finishBootstrapRemote(cfg.releaseStateRoot, target, taskId, res.code, res.stdout, res.stderr);
        } finally {
          await runSshRaw(target.ssh, {
            remoteCommand: `rm -rf -- ${shq(remoteDir)} ${shq(`${remoteDir}.tar.gz`)}`,
            timeoutMs: 30_000,
            allowNonZero: true,
          }).catch(() => undefined);
        }
      } else {
        const extractDir = path.join(localWork, 'root');
        fs.mkdirSync(extractDir, { recursive: true });
        const untar = await this.runLocalCommand('tar', ['-xzf', path.basename(archive), '-C', toPosix(extractDir)], {
          cwd: path.dirname(archive),
          timeoutMs: 60_000,
        });
        if (untar.code !== 0) throw new Error(`本地解压 deploy 失败：${untar.stderr}`);
        const res = await this.runLocalCommand(
          'sudo',
          [
            '-n',
            'env',
            `LC_DEPLOY_SOURCE_DIR=${toPosix(extractDir)}`,
            'DEBIAN_FRONTEND=noninteractive',
            'bash',
            toPosix(path.join(extractDir, 'server', 'bootstrap-host.sh')),
          ],
          { timeoutMs: 20 * 60_000 },
        );
        await this.finishBootstrapRemote(cfg.releaseStateRoot, target, taskId, res.code, res.stdout, res.stderr);
      }
    } catch (err) {
      const message = (err as Error)?.message || String(err);
      await this.ensureFailedTask(
        ctx,
        taskId,
        {
          envKey: target.envKey,
          action: 'bootstrap',
          targetReleaseId: null,
          operator,
        },
        message,
        target,
      );
    } finally {
      if (localWork) fs.rmSync(localWork, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    }
  }

  private async finishBootstrapRemote(
    stateRoot: string,
    target: { envKey: DeployEnvKey; serverId: number },
    taskId: string,
    code: number,
    stdout: string,
    stderr: string,
  ) {
    let summary: Record<string, unknown> | null = null;
    const lines = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try {
        const parsed = JSON.parse(lines[i]);
        if (parsed && typeof parsed === 'object') {
          summary = parsed;
          break;
        }
      } catch {
        // 非 JSON 日志行
      }
    }
    const patch: Record<string, unknown> = {
      action: 'bootstrap',
      status: code === 0 ? 'success' : 'failed',
      step: code === 0 ? 'done' : 'apply',
      progress: 100,
      finishedAt: new Date().toISOString(),
      summary: summary || { exitCode: code },
    };
    if (code !== 0) patch.error = (stderr || stdout || `bootstrap-host.sh 退出码 ${code}`).slice(0, 1000);
    await updateLocalTask(
      stateRoot,
      target.envKey,
      taskId,
      patch,
      code === 0 ? 'bootstrap-host.sh 执行完成' : `bootstrap-host.sh 执行失败（退出码 ${code}）`,
    );
  }

  /** 供 SSL 服务复用目标解析（返回 SSH 连接参数，含解密凭据，绝不外泄） */
  async resolveTargetForSsl(envKey: DeployEnvKey, ctx: Context) {
    const target = await this.targetContext(envKey, ctx);
    return {
      envKey: target.envKey,
      row: target.row,
      isLocal: target.isLocal,
      server: target.server ? { host: target.server.host, id: Number(target.server.id) } : null,
      ssh: target.ssh,
    };
  }

  /** 供 SSL 服务更新 sys_deploy_env 非敏感 SSL 字段 */
  async saveEnvSslConfig(
    envKey: DeployEnvKey,
    domain: string,
    sslMode: 'certbot' | 'manual',
    certMeta: Record<string, unknown>,
  ) {
    const row = await this.registry.getEnvRow(envKey);
    await SysDeployEnv.update({ id: Number(row.id) }, { domain, sslMode, certMeta } as Parameters<
      typeof SysDeployEnv.update
    >[1]);
    return this.registry.getEnvRow(envKey);
  }

  /** 更新任务进度：本机写 task JSON 并同步 DB；远端仅更新本地 sys_deploy_job（避免本地陈旧 task 文件触发磁盘锁） */
  async reportTask(
    target: { envKey: TaskEnvKey; isLocal: boolean },
    stateRoot: string,
    taskId: string,
    patch: Record<string, unknown>,
    logLine?: string,
  ) {
    if (target.isLocal) {
      await updateLocalTask(stateRoot, target.envKey, taskId, patch, logLine);
      return;
    }
    const job = await SysDeployJob.findOne({ taskId });
    const dbPatch: Record<string, unknown> = {};
    for (const key of ['status', 'step', 'progress', 'error'] as const) {
      if (key in patch) dbPatch[key] = patch[key];
    }
    const logs = (job?.logText || '').split(/\r?\n/).filter(Boolean);
    if (logLine) logs.push(`${new Date().toISOString()} ${logLine}`);
    dbPatch.logText = logs.slice(-200).join('\n').slice(-20_000);
    await SysDeployJob.update({ taskId }, dbPatch as Parameters<typeof SysDeployJob.update>[1]).catch(() => undefined);
  }
}
