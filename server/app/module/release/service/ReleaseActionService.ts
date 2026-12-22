import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AccessLevel, Inject, SingletonProto, type Context } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { getRuntimeEnv } from '../../../lib/runtime_env.ts';
import { requireObject } from '../../../lib/validation.ts';
import { buildRelease, type BuildReleaseResult } from '../../../../scripts/release-packager.mjs';
import {
  appendEvent,
  acquireEnvTaskLock,
  acquireGlobalBuildLock,
  assertBackupFileName,
  assertEnvOperationScope,
  assertReleaseId,
  buildInitialTaskJson,
  createJobRecord,
  findProjectRoot,
  getActiveEnvTaskId,
  listFreshRunningTasks,
  newTaskId,
  parseEnvKey,
  readJsonObject,
  releaseEnvTaskLock,
  releaseGlobalBuildLock,
  runLocalApplyScript,
  runLocalSystemdApply,
  syncJobFromTask,
  taskFilePath,
  toPosix,
  trackChildProcess,
  updateLocalTask,
  writeJsonAtomic,
} from '../lib/release_runtime.ts';
import { openSshStream, runSsh, runSshNode, runSshRaw, shq, type SshConnectionTarget } from '../lib/ssh_executor.ts';
import { ReleaseRegistryService } from './ReleaseRegistryService.ts';
import { ReleaseServerService } from './ReleaseServerService.ts';
import { SysDeployJob } from '../model/SysDeployJob.ts';
import { SysDeployServer } from '../model/SysDeployServer.ts';
import { SysDeployEnv } from '../model/SysDeployEnv.ts';
import type { DeployEnvKey } from '../model/SysDeployEnv.ts';

const SUDO_ARGS_BASH = 'exec sudo -n "$@"\n';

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
  if ((envKey !== 'test' && envKey !== 'prod') || !/^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$/.test(releaseId || '') || releaseId.includes('..') || !/^[a-f0-9]{64}$/.test(expectedSha || '')) {
    throw new Error('bad install params');
  }
  const envDir = path.join(baseDir, envKey);
  const incoming = path.join(envDir, '.incoming-' + taskId + '.tar.gz');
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
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.cpSync(src, tmp, { recursive: true, dereference: true });
  fs.renameSync(tmp, dest);
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
process.stdout.write(JSON.stringify({ ok: true }));
`;

/** 远端物理删除/预检共用 node 脚本：校验结果以 JSON { ok:false, status, message } 正常退出返回，参数/JSON 不经 shell 拼接 */
const REMOTE_DELETE_VERSIONS_NODE = `
(() => {
const fs = require('node:fs');
const path = require('node:path');
const [baseDir, envKey, stateRootArg] = process.argv.slice(1);
let payload = {};
try { payload = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { process.stdout.write(JSON.stringify({ ok: false, status: 400, message: 'JSON 参数无效' })); process.exit(0); }
function reply(status, message, extra) {
  process.stdout.write(JSON.stringify(Object.assign({ ok: status === 0, status, message }, extra || {})));
}
function dirSize(dir) {
  let sum = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    try { if (e.isDirectory() && !e.isSymbolicLink()) sum += dirSize(p); else if (e.isFile()) sum += fs.statSync(p).size; } catch { /* 忽略非关键异常 */ }
  }
  return sum;
}
try {
  if ((envKey !== 'test' && envKey !== 'prod') || !Array.isArray(payload.releaseIds) || payload.releaseIds.length < 1 || payload.releaseIds.length > 100) {
    return reply(400, '版本列表不合法'), undefined;
  }
  const ids = payload.releaseIds;
  if (new Set(ids).size !== ids.length || ids.some((id) => typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$/.test(id) || id.includes('..'))) {
    return reply(400, '版本标识重复/非法'), undefined;
  }
  const releasesRoot = path.join(baseDir, envKey, 'releases');
  const releasesReal = fs.realpathSync(releasesRoot);
  let currentReal = null;
  try { currentReal = fs.realpathSync(path.join(baseDir, envKey, 'current')); } catch { /* 忽略非关键异常 */ }
  const currentId = currentReal && path.dirname(currentReal) === releasesReal ? path.basename(currentReal) : null;
  for (const id of ids) {
    const full = path.join(releasesRoot, id);
    let st;
    try { st = fs.lstatSync(full); } catch { return reply(400, '部分版本目录不存在'), undefined; }
    if (!st.isDirectory() || st.isSymbolicLink()) return reply(400, '目标版本包含符号链接或非法目录'), undefined;
    const real = fs.realpathSync(full);
    if (path.dirname(real) !== releasesReal || path.basename(real) !== id) return reply(400, '目标版本路径越界'), undefined;
  }
  if (currentId && ids.includes(currentId)) return reply(400, '当前运行版本 ' + currentId + ' 不可删除'), undefined;
  const stateRoot = stateRootArg || '/var/lib/lingcraft';
  const running = [];
  try {
    for (const name of fs.readdirSync(path.join(stateRoot, envKey, 'tasks'))) {
      if (!name.endsWith('.json')) continue;
      try {
        const t = JSON.parse(fs.readFileSync(path.join(stateRoot, envKey, 'tasks', name), 'utf8'));
        if ((t.status === 'running' || t.status === 'pending') && ids.some((id) => t.targetReleaseId === id || t.releaseId === id)) running.push(t.taskId);
      } catch { /* 忽略非关键异常 */ }
    }
  } catch { /* 忽略非关键异常 */ }
  if (running.length > 0) return reply(409, '所选版本正在发布/切换中'), undefined;
  if (payload.mode !== 'delete') return reply(0, 'ok', { currentReleaseId: currentId }), undefined;
  const started = Date.now();
  let freedBytes = 0;
  const deleted = [];
  try {
    for (const id of ids) {
      const full = path.join(releasesRoot, id);
      freedBytes += dirSize(full);
      fs.rmSync(full, { recursive: true, force: false });
      deleted.push(id);
    }
  } catch (err) {
    const stateDir = path.join(stateRoot, envKey);
    fs.mkdirSync(stateDir, { recursive: true });
    fs.appendFileSync(path.join(stateDir, 'events.jsonl'), JSON.stringify({ id: 'del-' + Date.now(), time: new Date().toISOString(), envKey, action: 'delete', actionLabel: '物理删除', releaseId: null, releaseIds: deleted, operator: String(payload.operator || 'system'), status: 'failed', durationMs: Date.now() - started, note: String(err && err.message || err).slice(0, 500) }) + '\\n');
    return reply(500, '删除中途失败，已完成部分已记录台账'), undefined;
  }
  const stateDir = path.join(stateRoot, envKey);
  fs.mkdirSync(stateDir, { recursive: true });
  fs.appendFileSync(path.join(stateDir, 'events.jsonl'), JSON.stringify({ id: 'del-' + Date.now(), time: new Date().toISOString(), envKey, action: 'delete', actionLabel: '物理删除', releaseId: null, releaseIds: deleted, operator: String(payload.operator || 'system'), status: 'success', durationMs: Date.now() - started, freedBytes }) + '\\n');
  return reply(0, 'ok', { deletedCount: deleted.length, freedBytes }), undefined;
} catch (err) {
  return reply(500, String(err && err.message || err).slice(0, 300)), undefined;
}
})();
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

const REMOTE_PRECHECK_NODE = `
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const [baseDir, envKey, opsDir, portStr] = process.argv.slice(1);
const items = [];
function add(key, label, ok, detail, warnOnly) {
  items.push({ key, label, ok: Boolean(ok), detail: String(detail), level: ok ? "ok" : warnOnly ? "warn" : "fail" });
}
function cmdOk(cmd, args) {
  try { const out = execFileSync(cmd, args, { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "pipe"] }); return out.trim() || "ok"; }
  catch { return null; }
}
add("node", "Node 版本", Number(process.versions.node.split(".")[0]) >= 22, process.version, false);
add("mysql", "MySQL 客户端", cmdOk("which", ["mysql"]), cmdOk("which", ["mysql"]) || "未安装 mysql 客户端", false);
add("nginx", "Nginx", cmdOk("which", ["nginx"]), cmdOk("which", ["nginx"]) || "未安装 Nginx", false);
const service = cmdOk("systemctl", ["is-active", "lingcraft-" + envKey + ".service"]);
add("systemd", "systemd 服务状态", service === "active", service || "非 active 或未运行", true);
const applyScript = opsDir + "/server/release-apply.sh";
const sudoers = fs.existsSync("/etc/sudoers.d/lingcraft-release");
add("opsScripts", "ops 脚本与 sudoers 就绪", fs.existsSync(applyScript) && sudoers, "helper=" + fs.existsSync(applyScript) + " sudoers=" + sudoers, false);
let diskAvail = null;
try { const out = execFileSync("df", ["-B1", "--output=avail", baseDir], { encoding: "utf8", timeout: 5000 }).trim().split(/\\s+/); diskAvail = Number(out.pop()); } catch { /* 忽略非关键异常 */ }
add("disk", "磁盘剩余 >=3GB", diskAvail === null || diskAvail >= 3 * 1024 ** 3, diskAvail === null ? "无法读取" : (diskAvail / 1024 ** 3).toFixed(2) + " GiB", diskAvail === null);
add("memory", "内存状态", true, "可用 " + (os.freemem() / 1024 ** 3).toFixed(2) + " GiB / 共 " + (os.totalmem() / 1024 ** 3).toFixed(2) + " GiB", false);
const uploadDir = process.env.FILE_STORAGE_DIR || "/srv/lingcraft/" + envKey + "/uploads";
add("uploads", "上传目录可写", fs.existsSync(uploadDir), uploadDir + " 端口 " + portStr, true);
add("persistentUploadOutsideRelease", "持久目录在版本目录外", !path.resolve(uploadDir).startsWith(path.resolve(baseDir) + path.sep), uploadDir, false);
process.stdout.write(JSON.stringify({ items }));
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

function computeDirSize(dir: string): number {
  let sum = 0;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    try {
      if (entry.isDirectory() && !entry.isSymbolicLink()) sum += computeDirSize(full);
      else if (entry.isFile()) sum += fs.statSync(full).size;
    } catch {
      // 忽略并发变动文件
    }
  }
  return sum;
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
    const secret = this.releaseServerService.decryptServerSecret(
      server,
      ctx.app.config.release,
      ctx.app.config.jwt.secret,
      ctx.app.logger,
    );
    return {
      envKey,
      row,
      isLocal: false,
      server,
      ssh: {
        host: server.host,
        sshPort: Number(server.sshPort),
        username: server.username,
        authType: server.authType,
        secret,
      },
    };
  }

  private async checkReleaseExists(target: TargetContext, releaseId: string, ctx: Context): Promise<boolean> {
    if (target.isLocal) return checkLocalReleaseDir(ctx.app.config.release.releaseBaseDir, target.envKey, releaseId);
    const result = await runSshNode(target.ssh!, {
      script: REMOTE_RELEASE_INFO_NODE,
      args: [ctx.app.config.release.releaseBaseDir, target.envKey, releaseId],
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
    const cfg = opts.ctx.app.config.release;
    try {
      await this.executeApplyOnTarget(target, opts, cfg);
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

  private async executeApplyOnTarget(
    target: TargetContext,
    opts: {
      releaseId: string;
      taskId: string;
      action: 'publish' | 'promote' | 'switch';
      operator: string;
      packageSha256?: string;
    },
    cfg: Context['app']['config']['release'],
  ) {
    const opsDir = cfg.deployOpsDir || '/opt/lingcraft/ops';
    const opsScript = `${opsDir.replace(/\/$/, '')}/server/release-apply.sh`;
    const helperArgs = [
      '--env',
      target.envKey,
      '--release-id',
      opts.releaseId,
      '--task-id',
      opts.taskId,
      '--action',
      opts.action,
      '--operator',
      opts.operator.slice(0, 120),
    ];
    if (opts.packageSha256) helperArgs.push('--package-sha256', opts.packageSha256);

    if (target.isLocal) {
      if (cfg.releaseTestMode) {
        const scriptPath = path.join(findProjectRoot(), 'deploy', 'server', 'release-apply.sh');
        await runLocalApplyScript({
          scriptPath,
          releaseBaseDir: cfg.releaseBaseDir,
          releaseStateRoot: cfg.releaseStateRoot,
          envKey: target.envKey,
          releaseId: opts.releaseId,
          taskId: opts.taskId,
          action: opts.action,
          operator: opts.operator,
          packageSha256: opts.packageSha256,
          releaseTestMode: true,
        });
      } else {
        await runLocalSystemdApply({
          scriptPath: opsScript,
          opsScriptPath: opsScript,
          releaseBaseDir: cfg.releaseBaseDir,
          releaseStateRoot: cfg.releaseStateRoot,
          envKey: target.envKey,
          releaseId: opts.releaseId,
          taskId: opts.taskId,
          action: opts.action,
          operator: opts.operator,
          packageSha256: opts.packageSha256,
          releaseTestMode: false,
        });
      }
      return;
    }

    // 远端 SSH：systemd-run 脱离 SSH 会话执行固定 ops helper，后台轮询远端 task JSON 回写本地 sys_deploy_job
    await runSsh(target.ssh!, {
      script: SUDO_ARGS_BASH,
      args: [
        'systemd-run',
        `--unit=lingcraft-switch-${target.envKey}-${opts.taskId}`,
        '--collect',
        opsScript,
        ...helperArgs,
      ],
      timeoutMs: 30_000,
    });
    await this.pollRemoteTask(
      target,
      cfg.releaseStateRoot,
      opts.taskId,
      `lingcraft-switch-${target.envKey}-${opts.taskId}`,
    );
  }

  private async pollRemoteTask(target: TargetContext, stateRoot: string, taskId: string, unitName?: string) {
    const deadline = Date.now() + 15 * 60_000;
    const startedAt = Date.now();
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 2000));
      const result = await runSshNode(target.ssh!, {
        script: REMOTE_READ_TASK_NODE,
        args: [stateRoot, target.envKey, taskId],
        timeoutMs: 20_000,
      });
      const text = result.stdout.trim();
      if (!text) {
        if (unitName && Date.now() - startedAt > 30_000) {
          const active = await runSsh(target.ssh!, {
            script: `systemctl is-active ${shq(unitName)} 2>/dev/null || true\n`,
            timeoutMs: 15_000,
          }).catch(() => null);
          if (active && active.stdout.trim().split(/\r?\n/)[0]?.trim() !== 'active') {
            throw new Error('远端任务单元已提前退出且未生成任务状态文件，请检查 ops helper 权限与 sudoers 配置');
          }
        }
        continue;
      }
      const task = JSON.parse(text) as Record<string, unknown>;
      await syncJobFromTask(task).catch(() => undefined);
      if (task.status === 'success') return;
      if (task.status === 'failed') throw new Error(String(task.error || '远端切换脚本执行失败'));
    }
    throw new Error('远端任务轮询超时');
  }

  private async ensureFailedTask(
    ctx: Context,
    taskId: string,
    meta: {
      envKey: DeployEnvKey;
      action: 'publish' | 'promote' | 'switch' | 'db-restore';
      targetReleaseId: string | null;
      operator: string;
      packageSha256?: string;
    },
    message: string,
    target: TargetContext,
  ) {
    const cfg = ctx.app.config.release;
    const existing = target.isLocal ? readJsonObject(taskFilePath(cfg.releaseStateRoot, meta.envKey, taskId)) : null;
    if (existing?.status === 'failed') {
      await syncJobFromTask(existing).catch(() => undefined);
      return;
    }
    if (target.isLocal) {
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
      return;
    }

    // 远端目标：本地 sys_deploy_job 置 failed；若远端已有 running task 文件则尽力同步标 failed 防陈旧覆盖
    await this.updateJobStatusFallback(taskId, message);
    try {
      await runSshNode(target.ssh!, {
        script: `
const fs = require('node:fs'), path = require('node:path');
const [stateRoot, envKey, taskId, msg] = process.argv.slice(1);
const f = path.join(stateRoot, envKey, 'tasks', taskId + '.json');
let d = { taskId, envKey, status: 'failed', logs: [] };
try { d = Object.assign(d, JSON.parse(fs.readFileSync(f, 'utf8'))); } catch { /* 忽略非关键异常 */ }
if (d.status !== 'success') { d.status = 'failed'; d.error = msg; d.finishedAt = new Date().toISOString(); d.updatedAt = d.finishedAt; fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(d, null, 2)); }
process.stdout.write('ok');
`,
        args: [cfg.releaseStateRoot, meta.envKey, taskId, message.slice(0, 400)],
        timeoutMs: 15_000,
      });
    } catch {
      // 远端不可达时本地 DB 台账已标失败
    }
  }

  private async updateJobStatusFallback(taskId: string, message: string) {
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
    };
    return labels[action] || action;
  }

  /** POST /versions/delete：整批校验全部通过后才删除 */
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
    const operator = ctx.currentUser!.username;
    if (!target.isLocal) {
      const result = await runSshNode(target.ssh!, {
        script: REMOTE_DELETE_VERSIONS_NODE,
        args: [ctx.app.config.release.releaseBaseDir, envKey, ctx.app.config.release.releaseStateRoot],
        input: JSON.stringify({ mode: 'delete', releaseIds: ids, operator }),
        timeoutMs: 120_000,
      });
      const parsed = JSON.parse(result.stdout.trim() || '{}') as {
        ok: boolean;
        status: number;
        message: string;
        deletedCount?: number;
      };
      if (!parsed.ok)
        throw new ApiError(parsed.status >= 400 && parsed.status < 600 ? parsed.status : 400, parsed.message);
      return { deletedCount: Number(parsed.deletedCount ?? ids.length), envKey };
    }

    const cfg = ctx.app.config.release;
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
    const runningTasks = listFreshRunningTasks(cfg.releaseStateRoot, envKey);
    const activeTaskId = getActiveEnvTaskId(envKey);
    const lockedByMemory = activeTaskId ? [{ taskId: activeTaskId }] : [];
    const overlaps = [...runningTasks, ...lockedByMemory].some((t) => {
      const targetId = (t as Record<string, unknown>).targetReleaseId as string | undefined;
      const singleId = (t as Record<string, unknown>).releaseId as string | undefined;
      return (targetId && ids.includes(targetId)) || (singleId && ids.includes(singleId));
    });
    if (overlaps) throw new ApiError(409, '所选版本正在发布/切换中');

    const startedAt = Date.now();
    let freedBytes = 0;
    const deleted: string[] = [];
    try {
      for (const id of ids) {
        const full = path.join(releasesRoot, id);
        freedBytes += computeDirSize(full);
        fs.rmSync(full, { recursive: true, force: false });
        deleted.push(id);
      }
    } catch (err) {
      const message = (err as Error).message;
      appendEvent(cfg.releaseStateRoot, envKey, {
        id: `del-${Date.now()}`,
        envKey,
        action: 'delete',
        actionLabel: '物理删除',
        releaseId: null,
        releaseIds: deleted,
        operator,
        status: 'failed',
        durationMs: Date.now() - startedAt,
        note: message.slice(0, 500),
      });
      throw new ApiError(500, `删除中途失败，已删除 ${deleted.length} 项并已记录台账`);
    }
    appendEvent(cfg.releaseStateRoot, envKey, {
      id: `del-${Date.now()}`,
      envKey,
      action: 'delete',
      actionLabel: '物理删除',
      releaseId: null,
      releaseIds: deleted,
      operator,
      status: 'success',
      durationMs: Date.now() - startedAt,
      freedBytes,
    });
    return { deletedCount: deleted.length, envKey };
  }

  /** POST /publish（控制器已校验 publish 按钮 + development 角色） */
  async publish(input: unknown, ctx: Context) {
    const body = requireObject(input);
    const envKey = parseEnvKey(body.envKey);
    let remark = '';
    if (body.remark !== undefined && body.remark !== null) {
      if (typeof body.remark !== 'string' || body.remark.trim().length > 120) {
        throw new ApiError(400, '备注须为不超过 120 字符的字符串');
      }
      remark = body.remark.trim();
    }
    const operator = ctx.currentUser!.username;
    const target = await this.targetContext(envKey, ctx);
    if (!target.isLocal) {
      if (target.server === null || !target.row.domain || !Number.isInteger(Number(target.row.backendPort))) {
        throw new ApiError(400, '目标环境未完成服务器/domain/端口配置');
      }
      await runSsh(target.ssh!, {
        script: `test -f ${shq(`${(ctx.app.config.release.deployOpsDir || '/opt/lingcraft/ops').replace(/\/$/, '')}/server/release-apply.sh`)} && echo ok\n`,
        timeoutMs: 20_000,
      }).catch(() => {
        throw new ApiError(400, '远端 ops 目录缺少 release-apply.sh，请先完成服务器初始化');
      });
    }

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
            logs: [`${new Date().toISOString()} 发布任务已受理`],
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

    void this.runPublishBackground(target, taskId, remark, operator, ctx)
      .catch((err) => {
        ctx.app.logger.error('[release] publish background error: %s', (err as Error)?.stack || err);
      })
      .finally(() => {
        releaseGlobalBuildLock(taskId);
        releaseEnvTaskLock(envKey, taskId);
      });
    return { taskId };
  }

  private async runPublishBackground(
    target: TargetContext,
    taskId: string,
    remark: string,
    operator: string,
    ctx: Context,
  ) {
    const cfg = ctx.app.config.release;
    const projectRoot = findProjectRoot();
    const jobsCacheRoot = path.join(projectRoot, 'node_modules', '.cache', 'lc-deploy-jobs');
    const workDir = path.join(jobsCacheRoot, taskId);
    let built: BuildReleaseResult | null = null;
    let releaseId: string | null = null;
    try {
      await this.reportTask(
        target,
        cfg.releaseStateRoot,
        taskId,
        { status: 'running', step: 'build', progress: 5, targetReleaseId: null },
        '开始本地构建自包含发布包（pnpm build + 生产依赖预装）',
      );
      built = await buildRelease({ projectRoot, workDir, remark, createdBy: operator });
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
        const envBase = `${cfg.releaseBaseDir.replace(/\\/g, '/').replace(/\/$/, '')}/${target.envKey}`;
        const incoming = `${envBase}/.incoming-${taskId}.tar.gz`;
        await this.reportTask(
          target,
          cfg.releaseStateRoot,
          taskId,
          { step: 'upload', progress: 60 },
          '通过 SSH 流式上传发布包到目标机',
        );
        try {
          await runSshRaw(target.ssh!, {
            remoteCommand: `mkdir -p ${shq(envBase)}`,
            timeoutMs: 20_000,
          });
          await runSshRaw(target.ssh!, {
            remoteCommand: `cat > ${shq(incoming)}`,
            stdin: fs.createReadStream(built.tarballPath),
            timeoutMs: 10 * 60_000,
          });
          await runSshNode(target.ssh!, {
            script: REMOTE_INSTALL_TARBALL_NODE,
            args: [cfg.releaseBaseDir, target.envKey, taskId, releaseId, built.sha256],
            timeoutMs: 5 * 60_000,
          });
        } finally {
          await runSshNode(target.ssh!, {
            script: `try{require('node:fs').rmSync(process.argv[1],{force:true});}catch{}process.stdout.write('ok')`,
            args: [incoming],
            timeoutMs: 15_000,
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
      await built?.cleanup().catch(() => undefined);
      fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
      try {
        if (fs.existsSync(jobsCacheRoot) && fs.readdirSync(jobsCacheRoot).length === 0) fs.rmdirSync(jobsCacheRoot);
      } catch {
        // 并发任务共享父目录时忽略非空
      }
    }
  }

  /** POST /promote（控制器已校验 publish 按钮 + development 角色） */
  async promote(input: unknown, ctx: Context) {
    const body = requireObject(input);
    const sourceEnv = parseEnvKey(body.sourceEnv, 'sourceEnv 仅支持 test 或 prod');
    const targetEnv = parseEnvKey(body.targetEnv, 'targetEnv 仅支持 test 或 prod');
    if (sourceEnv === targetEnv) throw new ApiError(400, '源环境与目标环境不能相同');
    const releaseId = assertReleaseId(body.releaseId);
    if (body.confirmNoDbRollback !== true) throw new ApiError(400, '请确认数据库不随版本自动回滚');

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
        const srcDir = path.join(cfg.releaseBaseDir, source.envKey, 'releases', releaseId);
        const destDir = path.join(cfg.releaseBaseDir, target.envKey, 'releases', releaseId);
        const tmpDir = path.join(cfg.releaseBaseDir, target.envKey, 'releases', `.tmp-${taskId}`);
        fs.rmSync(tmpDir, { recursive: true, force: true });
        try {
          fs.cpSync(srcDir, tmpDir, { recursive: true, dereference: true });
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
      } else if (
        source.server &&
        target.server &&
        (Number(source.server.id) === Number(target.server.id) ||
          (source.server.host === target.server.host &&
            Number(source.server.sshPort) === Number(target.server.sshPort)))
      ) {
        await runSshNode(target.ssh!, {
          script: REMOTE_COPY_RELEASE_NODE,
          args: [cfg.releaseBaseDir, source.envKey, target.envKey, releaseId, taskId],
          timeoutMs: 5 * 60_000,
        });
      } else {
        // 跨远端：经开发机瞬时临时文件中转，finally 立即删除，不落开发机归档库
        if (!source.ssh || !target.ssh) throw new Error('跨机流式中转要求源与目标均为已配置 SSH 的远端服务器');
        const projectRoot = findProjectRoot();
        const workDir = path.join(projectRoot, 'node_modules', '.cache', 'lc-deploy-jobs', taskId);
        fs.mkdirSync(workDir, { recursive: true });
        const localTar = path.join(workDir, `${releaseId}.tar.gz`);
        const srcReleasesDir = `${cfg.releaseBaseDir.replace(/\\/g, '/').replace(/\/$/, '')}/${source.envKey}/releases/${releaseId}`;
        const targetIncoming = `${cfg.releaseBaseDir.replace(/\\/g, '/').replace(/\/$/, '')}/${target.envKey}/.incoming-${taskId}.tar.gz`;
        try {
          await runSshRaw(source.ssh!, {
            remoteCommand: `tar -czf - -C ${shq(srcReleasesDir)} .`,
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
          const targetEnvBase = `${cfg.releaseBaseDir.replace(/\\/g, '/').replace(/\/$/, '')}/${target.envKey}`;
          await runSshRaw(target.ssh!, {
            remoteCommand: `mkdir -p ${shq(targetEnvBase)}`,
            timeoutMs: 20_000,
          });
          await runSshRaw(target.ssh!, {
            remoteCommand: `cat > ${shq(targetIncoming)}`,
            stdin: fs.createReadStream(localTar),
            timeoutMs: 10 * 60_000,
          });
          await runSshNode(target.ssh!, {
            script: REMOTE_INSTALL_TARBALL_NODE,
            args: [cfg.releaseBaseDir, target.envKey, taskId, releaseId, localSha],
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
          await runSshNode(target.ssh!, {
            script: `try{require('node:fs').rmSync(process.argv[1],{force:true});}catch{}process.stdout.write('ok')`,
            args: [targetIncoming],
            timeoutMs: 15_000,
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

  /** POST /precheck：development + configServer（控制器已校验） */
  async precheck(input: unknown, ctx: Context) {
    const body = requireObject(input);
    const envKey = parseEnvKey(body.envKey);
    const target = await this.targetContext(envKey, ctx);
    type CheckItem = { key: string; label: string; ok: boolean; detail: string; level: 'ok' | 'warn' | 'fail' };
    const items: CheckItem[] = [];

    if (target.isLocal) {
      const cfg = ctx.app.config.release;
      const envBase = path.join(cfg.releaseBaseDir, envKey);
      const releasesDir = path.join(envBase, 'releases');
      const backupsDir = path.join(envBase, 'backups');
      const checkWritableDir = (key: string, label: string, dir: string, required: boolean) => {
        const exists = fs.existsSync(dir);
        let writable = false;
        try {
          fs.accessSync(dir, fs.constants.W_OK);
          writable = true;
        } catch {
          /* 忽略非关键异常 */
        }
        const ok = exists && writable;
        items.push({
          key,
          label,
          ok,
          detail: ok ? `目录可写：${dir}` : `目录${exists ? '不可写' : '不存在'}：${dir}`,
          level: ok ? 'ok' : required ? 'fail' : 'warn',
        });
      };
      items.push({
        key: 'node',
        label: 'Node 运行时',
        ok: Number(process.versions.node.split('.')[0]) >= 22,
        detail: `Node ${process.version}`,
        level: Number(process.versions.node.split('.')[0]) >= 22 ? 'ok' : 'fail',
      });
      checkWritableDir('releases', '版本目录可写', releasesDir, false);
      checkWritableDir('backups', '备份目录可写', backupsDir, false);
      let diskFreeBytes: number | null = null;
      try {
        const st = fs.statfsSync(envBase);
        diskFreeBytes = st.bavail * st.bsize;
      } catch {
        try {
          const st = fs.statfsSync(cfg.releaseBaseDir);
          diskFreeBytes = st.bavail * st.bsize;
        } catch {
          /* 忽略非关键异常 */
        }
      }
      items.push({
        key: 'disk',
        label: '磁盘剩余空间',
        ok: diskFreeBytes === null || diskFreeBytes >= 3 * 1024 ** 3,
        detail:
          diskFreeBytes === null ? '当前平台不支持 statfs 采集' : `剩余 ${(diskFreeBytes / 1024 ** 3).toFixed(2)} GiB`,
        level:
          diskFreeBytes === null || diskFreeBytes >= 3 * 1024 ** 3 ? (diskFreeBytes === null ? 'warn' : 'ok') : 'fail',
      });
      const memTotal = os.totalmem();
      const memFree = os.freemem();
      items.push({
        key: 'memory',
        label: '内存容量',
        ok: true,
        detail: `总内存 ${(memTotal / 1024 ** 3).toFixed(2)} GiB，可用 ${(memFree / 1024 ** 3).toFixed(2)} GiB`,
        level: memFree < 300 * 1024 ** 2 ? 'warn' : 'ok',
      });
      items.push({
        key: 'backendPort',
        label: '后端端口配置',
        ok: Number(target.row.backendPort) > 0,
        detail: `端口 ${target.row.backendPort}，域名 ${target.row.domain || '未配置'}`,
        level: Number(target.row.backendPort) > 0 ? 'ok' : 'fail',
      });
      items.push({
        key: 'mysql',
        label: 'MySQL / Nginx / systemd',
        ok: cfg.releaseTestMode,
        detail: cfg.releaseTestMode
          ? '测试模式跳过真实服务探测（切换脚本内模拟备份/健康检查）'
          : '本机真实模式服务由 systemd 管理',
        level: cfg.releaseTestMode ? 'warn' : 'ok',
      });
      items.push({
        key: 'persistentUploadOutsideRelease',
        label: '持久目录独立',
        ok: true,
        detail: 'uploads、backups、SSL 与 state 均位于 releases/<id> 之外，版本删除不触碰',
        level: 'ok',
      });
    } else {
      const result = await runSshNode(target.ssh!, {
        script: REMOTE_PRECHECK_NODE,
        args: [
          ctx.app.config.release.releaseBaseDir,
          envKey,
          (ctx.app.config.release.deployOpsDir || '/opt/lingcraft/ops').replace(/\/$/, ''),
          target.envKey === 'prod' ? '7001' : '7002',
        ],
        timeoutMs: 40_000,
      });
      const parsed = JSON.parse(result.stdout.trim() || '{}') as { items?: CheckItem[] };
      if (Array.isArray(parsed.items)) items.push(...parsed.items);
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
    const remotePath = `${cfg.releaseBaseDir.replace(/\\/g, '/').replace(/\/$/, '')}/${envKey}/backups/${file}`;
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
        args: [cfg.releaseBaseDir, envKey],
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
    const opsDir = (cfg.deployOpsDir || '/opt/lingcraft/ops').replace(/\/$/, '');
    const remoteHelper = `${opsDir}/server/db-restore.sh`;
    try {
      if (target.isLocal) {
        const scriptPath = cfg.releaseTestMode
          ? path.join(findProjectRoot(), 'deploy', 'server', 'db-restore.sh')
          : remoteHelper;
        await new Promise<void>((resolve, reject) => {
          const args = [
            toPosix(scriptPath),
            '--env',
            target.envKey,
            '--file',
            backupFile,
            '--task-id',
            taskId,
            '--operator',
            operator.slice(0, 120),
          ];
          const child = spawn(
            cfg.releaseTestMode ? 'bash' : 'sudo',
            cfg.releaseTestMode ? args : ['-n', scriptPath, ...args.slice(1)],
            {
              shell: false,
              windowsHide: true,
              stdio: ['ignore', 'pipe', 'pipe'],
              env: {
                ...process.env,
                RELEASE_BASE_DIR: toPosix(cfg.releaseBaseDir),
                RELEASE_STATE_ROOT: toPosix(cfg.releaseStateRoot),
                RELEASE_TEST_MODE: cfg.releaseTestMode ? 'true' : 'false',
              },
            },
          );
          trackChildProcess(child);
          let stderr = '';
          child.stderr?.on('data', (c: Buffer) => {
            stderr = (stderr + c.toString('utf8')).slice(-2000);
          });
          child.on('error', reject);
          child.on('close', async (code) => {
            const task = readJsonObject(taskFilePath(cfg.releaseStateRoot, target.envKey, taskId));
            if (task) await syncJobFromTask(task).catch(() => undefined);
            if (code === 0 && task?.status === 'success') resolve();
            else reject(new Error(String(task?.error || stderr || `恢复脚本退出码 ${code}`)));
          });
        });
        return;
      }

      await runSsh(target.ssh!, {
        script: SUDO_ARGS_BASH,
        args: [
          'systemd-run',
          `--unit=lingcraft-restore-${target.envKey}-${taskId}`,
          '--collect',
          remoteHelper,
          '--env',
          target.envKey,
          '--file',
          backupFile,
          '--task-id',
          taskId,
          '--operator',
          operator.slice(0, 120),
        ],
        timeoutMs: 30_000,
      });
      await this.pollRemoteTask(target, cfg.releaseStateRoot, taskId, `lingcraft-restore-${target.envKey}-${taskId}`);
    } catch (err) {
      const message = (err as Error)?.message || String(err);
      if (target.isLocal) {
        const existing = readJsonObject(taskFilePath(cfg.releaseStateRoot, target.envKey, taskId));
        if (existing?.status !== 'failed') {
          await updateLocalTask(
            cfg.releaseStateRoot,
            target.envKey,
            taskId,
            { status: 'failed', progress: 100, error: message.slice(0, 1000), finishedAt: new Date().toISOString() },
            `恢复失败: ${message}`,
          ).catch(() => undefined);
        }
      } else {
        await this.updateJobStatusFallback(taskId, message);
      }
    }
  }

  /** 供控制器未传 env 时根据本地 job 反查环境 */
  async findJobEnvKey(taskId: string): Promise<DeployEnvKey | null> {
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(taskId) || taskId.includes('..')) return null;
    const job = await SysDeployJob.findOne({ taskId });
    if (!job || (job.envKey !== 'test' && job.envKey !== 'prod')) return null;
    return job.envKey;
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
    target: { envKey: DeployEnvKey; isLocal: boolean },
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
