import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AccessLevel, Inject, SingletonProto, type Context } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { isDuplicateKeyError } from '../../../lib/db_errors.ts';
import { getRuntimeEnv, type RuntimeEnv } from '../../../lib/runtime_env.ts';
import { requireObject } from '../../../lib/validation.ts';
import { assembleOverview, readCertMetaObject, toEnvSummaryDto, type EnvFacts } from '../lib/overview_assemble.ts';
import { runSsh } from '../lib/ssh_executor.ts';
import { DEFAULT_ENV_SEEDS, releaseEnvTaskLock, syncJobFromTask, TASK_ID_PATTERN } from '../lib/release_runtime.ts';
import { SysDeployEnv, type DeployEnvKey } from '../model/SysDeployEnv.ts';
import { SysDeployJob } from '../model/SysDeployJob.ts';
import { SysDeployServer } from '../model/SysDeployServer.ts';
import { ReleaseServerService } from './ReleaseServerService.ts';

/** 固定远端只读采集 bash 脚本（无用户参数拼接，仅通过 shq 传入白名单参数） */
const REMOTE_COLLECT_BASH = 'set -euo pipefail\nnode --input-type=commonjs -e "$1" "${@:2}"\n';

/**
 * 远端 node 事实采集脚本（常量字符串；envKey 经 argv 传入并二次校验）。
 * 服务器必装 Node 22；只输出一行紧凑 JSON，绝不输出私钥/密码。
 */
const REMOTE_FACTS_NODE_SCRIPT = `
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const envKey = process.argv[1];
if (envKey !== 'test' && envKey !== 'prod') { process.stderr.write('bad envKey'); process.exit(2); }
const base = process.env.RELEASE_BASE_DIR || '/opt/lingcraft';
const state = process.env.RELEASE_STATE_ROOT || '/var/lib/lingcraft';
const envBase = path.join(base, envKey);
const releasesDir = path.join(envBase, 'releases');
function safeJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return null; }
}
function walkFiles(dir, out) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    try {
      if (entry.isDirectory()) walkFiles(full, out);
      else if (entry.isFile()) {
        const st = fs.statSync(full);
        out.sum += st.size;
        const key = String(st.dev) + ':' + String(st.ino);
        if (!out.files.has(key)) out.files.set(key, st.size);
      }
    } catch (_) {}
  }
}
const rawDirs = [];
try {
  for (const entry of fs.readdirSync(releasesDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[A-Za-z0-9._-]{1,80}$/.test(entry.name) || entry.name.startsWith('.') || entry.name.includes('..')) continue;
    const full = path.join(releasesDir, entry.name);
    let mtime = null;
    try { mtime = fs.statSync(full).mtime.toISOString(); } catch (_) {}
    const walked = { sum: 0, files: new Map() };
    walkFiles(full, walked);
    rawDirs.push({
      id: entry.name,
      meta: safeJson(path.join(full, 'release-meta.json')),
      version: safeJson(path.join(full, 'web', 'version.json')),
      sizeBytes: walked.sum,
      files: walked.files,
      mtime
    });
  }
} catch (_) {}
const inodeRefs = new Map();
for (const d of rawDirs) {
  for (const [key] of d.files) inodeRefs.set(key, (inodeRefs.get(key) || 0) + 1);
}
const dirs = rawDirs.map((d) => {
  let exclusiveBytes = 0;
  for (const [key, size] of d.files) if ((inodeRefs.get(key) || 0) <= 1) exclusiveBytes += size;
  const { files: _files, ...rest } = d;
  return { ...rest, exclusiveBytes };
});
let currentRealpath = null;
try { currentRealpath = fs.realpathSync(path.join(envBase, 'current')); } catch (_) {}
let stateHasPrevious = false;
let statePreviousReleaseId = null;
for (const sp of [path.join(state, envKey, 'state.json'), path.join(envBase, 'state.json')]) {
  const st = safeJson(sp);
  if (st && typeof st === 'object' && Object.prototype.hasOwnProperty.call(st, 'previousReleaseId')) {
    stateHasPrevious = true;
    statePreviousReleaseId = typeof st.previousReleaseId === 'string' ? st.previousReleaseId : null;
    break;
  }
}
let eventsText = null;
try { eventsText = fs.readFileSync(path.join(state, envKey, 'events.jsonl'), 'utf8').slice(-2000000); } catch (_) {}
let diskTotalBytes = null;
let diskFreeBytes = null;
try {
  const r = spawnSync('df', ['-B1', '--output=size,avail', envBase], { encoding: 'utf8', timeout: 5000 });
  const out = String((r && r.stdout) || '');
  const lines = out.trim().split(/\\r?\\n/);
  if (lines.length >= 2) {
    const nums = lines[1].trim().split(/\\s+/).map(Number);
    if (Number.isFinite(nums[0]) && Number.isFinite(nums[1])) { diskTotalBytes = nums[0]; diskFreeBytes = nums[1]; }
  }
} catch (_) {}
let serviceActive = null;
try {
  const r = spawnSync('systemctl', ['is-active', 'lingcraft-' + envKey + '.service'], { encoding: 'utf8', timeout: 5000 });
  serviceActive = r && r.stdout ? String(r.stdout).trim() || null : null;
} catch (_) {}
let swapTotalBytes = null;
let swapFreeBytes = null;
try {
  const meminfo = fs.readFileSync('/proc/meminfo', 'utf8');
  const st = meminfo.match(/^SwapTotal:\\s+(\\d+)\\s+kB/m);
  const sf = meminfo.match(/^SwapFree:\\s+(\\d+)\\s+kB/m);
  if (st && sf) { swapTotalBytes = Number(st[1]) * 1024; swapFreeBytes = Number(sf[1]) * 1024; }
} catch (_) {}
const sslMeta = safeJson(path.join(state, envKey, 'ssl-meta.json'));
let dbName = null;
try {
  const envText = fs.readFileSync('/etc/lingcraft/' + envKey + '.env', 'utf8');
  const m = envText.match(/^MYSQL_DATABASE=(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\\s*$/m);
  const candidate = m ? (m[1] || m[2] || m[3] || '') : '';
  if (/^[A-Za-z0-9_-]{1,64}$/.test(candidate)) dbName = candidate;
} catch (_) {}
if (!dbName && typeof process.env.MYSQL_DATABASE === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(process.env.MYSQL_DATABASE)) {
  dbName = process.env.MYSQL_DATABASE;
}
const backups = [];
try {
  for (const file of fs.readdirSync(path.join(envBase, 'backups'))) {
    if (!/^[^/\\\\]+\\.sql(\\.gz)?$/.test(file)) continue;
    const st = fs.statSync(path.join(envBase, 'backups', file));
    if (!st.isFile()) continue;
    backups.push({ file, sizeBytes: st.size, createdAt: st.birthtime.toISOString(), mtime: st.mtime.toISOString() });
  }
} catch (_) {}
backups.sort((a, b) => b.mtime.localeCompare(a.mtime));
process.stdout.write(JSON.stringify({
  currentRealpath, stateHasPrevious, statePreviousReleaseId, dirs, eventsText,
  diskTotalBytes, diskFreeBytes, memTotalBytes: os.totalmem(), memFreeBytes: os.freemem(),
  swapTotalBytes, swapFreeBytes, dbName, sslMeta, loadavg: os.loadavg(),
  serviceActive, backups
}));
`;

const REMOTE_TASK_NODE_SCRIPT = `
const fs = require('node:fs');
const path = require('node:path');
const envKey = process.argv[1];
const taskId = process.argv[2];
if ((envKey !== 'test' && envKey !== 'prod') || !/^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$/.test(taskId) || taskId.includes('..')) {
  process.stderr.write('bad params');
  process.exit(2);
}
const state = process.env.RELEASE_STATE_ROOT || '/var/lib/lingcraft';
try {
  process.stdout.write(fs.readFileSync(path.join(state, envKey, 'tasks', taskId + '.json'), 'utf8'));
} catch (err) {
  if (err && err.code === 'ENOENT') process.exit(0);
  throw err;
}
`;

interface CachedReleasesDiskStats {
  cachedAt: number;
  byDir: Map<string, { sizeBytes: number; exclusiveBytes: number }>;
}

const releasesDiskStatsCache = new Map<string, CachedReleasesDiskStats>();
const DIR_SIZE_CACHE_TTL_MS = 30_000;

/** 本地 releases 目录磁盘统计（30s TTL）：sizeBytes 逻辑大小，exclusiveBytes 按 (dev,ino) 引用计数独占字节 */
function computeReleasesDiskStats(
  releasesRoot: string,
  dirNames: string[],
): Map<string, { sizeBytes: number; exclusiveBytes: number }> {
  const cached = releasesDiskStatsCache.get(releasesRoot);
  if (cached && Date.now() - cached.cachedAt < DIR_SIZE_CACHE_TTL_MS) return cached.byDir;
  const perDir = new Map<string, { sum: number; files: Map<string, number> }>();
  const inodeRefs = new Map<string, number>();
  const walk = (current: string, depth: number, out: { sum: number; files: Map<string, number> }): void => {
    if (depth > 30) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      try {
        if (entry.isDirectory()) walk(full, depth + 1, out);
        else if (entry.isFile()) {
          const st = fs.statSync(full);
          out.sum += st.size;
          const key = `${st.dev}:${st.ino}`;
          if (!out.files.has(key)) out.files.set(key, st.size);
        }
      } catch {
        // 并发删除单文件忽略
      }
    }
  };
  for (const name of dirNames) {
    const out = { sum: 0, files: new Map<string, number>() };
    walk(path.join(releasesRoot, name), 0, out);
    perDir.set(name, out);
    for (const key of out.files.keys()) inodeRefs.set(key, (inodeRefs.get(key) ?? 0) + 1);
  }
  const byDir = new Map<string, { sizeBytes: number; exclusiveBytes: number }>();
  for (const [name, out] of perDir) {
    let exclusiveBytes = 0;
    for (const [key, size] of out.files) {
      if ((inodeRefs.get(key) ?? 0) <= 1) exclusiveBytes += size;
    }
    byDir.set(name, { sizeBytes: out.sum, exclusiveBytes });
  }
  releasesDiskStatsCache.set(releasesRoot, { cachedAt: Date.now(), byDir });
  return byDir;
}

function safeMtimeIso(filePath: string): string | null {
  try {
    return fs.statSync(filePath).mtime.toISOString();
  } catch {
    return null;
  }
}

function safeRealpath(filePath: string): string | null {
  try {
    return fs.realpathSync(filePath);
  } catch {
    return null;
  }
}

function safeReadText(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, 'utf8').slice(-2_000_000);
  } catch {
    return null;
  }
}

function readJsonObjectFile(filePath: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function isValidReleaseIdLocal(value: string): boolean {
  return value.length <= 80 && !value.includes('..') && /^[A-Za-z0-9._-]+$/.test(value);
}

@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class ReleaseRegistryService {
  @Inject()
  private readonly releaseServerService: ReleaseServerService;

  /** 当前实例本机对应的 envKey（development 无本机环境返回 null） */
  localEnvKey(runtimeEnv: RuntimeEnv = getRuntimeEnv()): DeployEnvKey | null {
    if (runtimeEnv === 'production') return 'prod';
    if (runtimeEnv === 'test') return 'test';
    return null;
  }

  /** 解析只读查询 env 参数（缺省：开发角色默认 test，本机角色默认本机 envKey）；本机角色跨环境查询 403 */
  resolveReadableEnv(rawEnv: string | undefined, runtimeEnv: RuntimeEnv = getRuntimeEnv()): DeployEnvKey {
    if (rawEnv !== undefined && rawEnv !== '' && rawEnv !== 'test' && rawEnv !== 'prod') {
      throw new ApiError(400, '环境标识仅支持 test 或 prod');
    }
    const effective: DeployEnvKey =
      rawEnv === 'test' || rawEnv === 'prod' ? rawEnv : runtimeEnv === 'production' ? 'prod' : 'test';
    const localKey = this.localEnvKey(runtimeEnv);
    if (localKey && effective !== localKey) {
      throw new ApiError(403, '当前实例角色仅允许访问本机对应环境的数据');
    }
    return effective;
  }

  /** 幂等确保 sys_deploy_env 存在 test / prod 两行 */
  async ensureEnvRows(): Promise<SysDeployEnv[]> {
    const result: SysDeployEnv[] = [];
    for (const seed of DEFAULT_ENV_SEEDS) {
      let row = await SysDeployEnv.findOne({ envKey: seed.envKey });
      if (!row) {
        try {
          row = await SysDeployEnv.create({
            envKey: seed.envKey,
            serverId: null,
            domain: seed.domain,
            backendPort: seed.backendPort,
            sslMode: 'certbot',
            certMeta: null,
            maintenanceMode: false,
          });
        } catch (err) {
          if (!isDuplicateKeyError(err)) throw err;
          row = await SysDeployEnv.findOne({ envKey: seed.envKey });
        }
      }
      if (row) result.push(row);
    }
    return result;
  }

  async getContext(runtimeEnv: RuntimeEnv = getRuntimeEnv()) {
    const rows = await this.ensureEnvRows();
    return {
      runtimeEnv,
      currentEnvKey: this.localEnvKey(runtimeEnv),
      envs: rows.map((row) => toEnvSummaryDto(row)),
    };
  }

  async getEnvRow(envKey: DeployEnvKey): Promise<SysDeployEnv> {
    let found = await SysDeployEnv.findOne({ envKey });
    if (!found) {
      await this.ensureEnvRows();
      found = await SysDeployEnv.findOne({ envKey });
    }
    if (!found) throw new ApiError(500, '环境目标配置缺失');
    return found;
  }

  /** 更新环境非敏感配置字段（权限与环境角色已由控制器按字段组校验通过） */
  async updateEnv(envKey: DeployEnvKey, input: unknown) {
    const body = requireObject(input);
    const row = await this.getEnvRow(envKey);
    const patch: Record<string, unknown> = {};

    if ('serverId' in body) {
      if (body.serverId === null) {
        patch.serverId = null;
      } else if (typeof body.serverId === 'number' && Number.isInteger(body.serverId) && body.serverId > 0) {
        const server = await SysDeployServer.findOne({ id: body.serverId });
        if (!server) throw new ApiError(400, '绑定的服务器不存在');
        patch.serverId = body.serverId;
      } else {
        throw new ApiError(400, 'serverId 须为 null 或正整数');
      }
    }

    if ('backendPort' in body) {
      const port = body.backendPort;
      if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
        throw new ApiError(400, 'backendPort 须为 1–65535 的整数');
      }
      const otherEnvKey: DeployEnvKey = envKey === 'test' ? 'prod' : 'test';
      const other = await SysDeployEnv.findOne({ envKey: otherEnvKey });
      if (other && Number(other.backendPort) === port) {
        throw new ApiError(400, '测试与生产环境的后端端口不能相同');
      }
      patch.backendPort = port;
    }

    if ('domain' in body || 'sslMode' in body) {
      throw new ApiError(
        400,
        '域名与证书模式须通过 SSL 应用接口校验并应用到服务器后生效，请调用 /api/release/ssl/apply',
      );
    }

    if (Object.keys(patch).length === 0) {
      throw new ApiError(400, '没有可更新的环境配置字段');
    }

    await SysDeployEnv.update({ id: Number(row.id) }, patch as Parameters<typeof SysDeployEnv.update>[1]);
    const fresh = await SysDeployEnv.findOne({ id: Number(row.id) });
    return toEnvSummaryDto(fresh!);
  }

  /** 本机文件系统模式判定（与 04-runtime-layout.md 一致） */
  isLocalTarget(runtimeEnv: RuntimeEnv, envKey: DeployEnvKey, envRow: SysDeployEnv): boolean {
    if (runtimeEnv !== 'development' && envKey === this.localEnvKey(runtimeEnv)) {
      return true;
    }
    return envRow.serverId === null || envRow.serverId === undefined;
  }

  async getOverview(envKey: DeployEnvKey, ctx: Context) {
    const runtimeEnv = ctx.app.config.release.runtimeEnv as RuntimeEnv;
    const row = await this.getEnvRow(envKey);
    if (this.isLocalTarget(runtimeEnv, envKey, row)) {
      try {
        const facts = await this.collectLocalFacts(
          envKey,
          ctx.app.config.release.releaseBaseDir,
          ctx.app.config.release.releaseStateRoot,
          ctx.app.config.release.releaseTestMode,
          ctx,
        );
        return assembleOverview(envKey, facts, row, ctx.app.config.release.releaseTestMode);
      } catch (err) {
        return this.unreachableOverview(envKey, row, `读取本机版本目录失败：${(err as Error).message.slice(0, 200)}`);
      }
    }

    const server = await SysDeployServer.findOne({ id: Number(row.serverId) });
    if (!server) {
      return this.unreachableOverview(envKey, row, '环境绑定的服务器不存在');
    }
    try {
      const secret = this.releaseServerService.decryptServerSecret(
        server,
        ctx.app.config.release,
        ctx.app.config.jwt.secret,
        ctx.app.logger,
      );
      const result = await runSsh(
        {
          host: server.host,
          sshPort: Number(server.sshPort),
          username: server.username,
          authType: server.authType,
          secret,
        },
        { script: REMOTE_COLLECT_BASH, args: [REMOTE_FACTS_NODE_SCRIPT, envKey], timeoutMs: 30_000 },
      );
      const facts = JSON.parse(result.stdout.trim()) as EnvFacts;
      if (!facts || !Array.isArray(facts.dirs)) {
        throw new Error('远端采集输出格式不正确');
      }
      // 远端 ssl-meta.json 与 DB 缓存不一致时异步同步非敏感字段（失败不影响概览读取）
      if (facts.sslMeta && typeof facts.sslMeta === 'object') {
        const sslMeta = facts.sslMeta as Record<string, unknown>;
        const rawMode = sslMeta.sslMode ?? sslMeta.mode;
        const cachePatch: Record<string, unknown> = { certMeta: { ...sslMeta } };
        if (typeof sslMeta.domain === 'string' && sslMeta.domain) cachePatch.domain = sslMeta.domain;
        if (rawMode === 'manual' || rawMode === 'certbot') cachePatch.sslMode = rawMode;
        void SysDeployEnv.update({ id: Number(row.id) }, cachePatch as Parameters<typeof SysDeployEnv.update>[1]).catch(
          () => undefined,
        );
      }
      return assembleOverview(envKey, facts, row, ctx.app.config.release.releaseTestMode);
    } catch (err) {
      const message = (err as Error).message || 'SSH 远端采集失败';
      return this.unreachableOverview(envKey, row, message.slice(0, 300));
    }
  }

  private unreachableOverview(envKey: DeployEnvKey, row: SysDeployEnv, message: string) {
    return {
      envKey,
      reachable: false as const,
      message,
      currentReleaseId: null,
      previousReleaseId: null,
      versions: [],
      events: [],
      serverStats: null,
      serviceStatus: 'unreachable',
      backups: [],
      domain: row.domain,
      sslMode: row.sslMode,
      backendPort: Number(row.backendPort),
      certMeta: readCertMetaObject(row.certMeta),
      dbName: null,
    };
  }

  /** 开发角色聚合 test/prod 版本并集（单环境不可达时该侧 reachable:false 不影响另一侧） */
  async getAggregateVersions(ctx: Context) {
    const [testOverview, prodOverview] = await Promise.all([
      this.getOverview('test', ctx),
      this.getOverview('prod', ctx),
    ]);
    type AggItem = {
      id: string;
      meta: Record<string, unknown> | null;
      inTest: boolean;
      inProd: boolean;
      currentInTest: boolean;
      currentInProd: boolean;
      packageDeletedOnTest: boolean;
      packageDeletedOnProd: boolean;
    };
    const byId = new Map<string, AggItem>();
    const consume = (side: 'Test' | 'Prod', overview: { versions: Array<Record<string, unknown>> }) => {
      for (const v of overview.versions) {
        const id = String(v.id);
        let item = byId.get(id);
        if (!item) {
          item = {
            id,
            meta: null,
            inTest: false,
            inProd: false,
            currentInTest: false,
            currentInProd: false,
            packageDeletedOnTest: false,
            packageDeletedOnProd: false,
          };
          byId.set(id, item);
        }
        if (!item.meta && v.meta && typeof v.meta === 'object') {
          item.meta = v.meta as Record<string, unknown>;
        }
        if (v.packageDeleted === true) {
          item[`packageDeletedOn${side}`] = true;
        } else {
          item[`in${side}`] = true;
          item[`currentIn${side}`] = Boolean(v.isCurrent);
        }
      }
    };
    consume('Test', testOverview);
    consume('Prod', prodOverview);
    return {
      testReachable: testOverview.reachable,
      prodReachable: prodOverview.reachable,
      versions: [...byId.values()].sort((a, b) => b.id.localeCompare(a.id)),
    };
  }

  /** 合并查询本地 sys_deploy_job 与目标环境 tasks/<taskId>.json；两者均无返回 null（控制器转 404） */
  async getTask(envKey: DeployEnvKey, taskId: string, ctx: Context) {
    if (!TASK_ID_PATTERN.test(taskId) || taskId.includes('..')) {
      throw new ApiError(400, '任务 ID 格式不正确');
    }
    const runtimeEnv = ctx.app.config.release.runtimeEnv as RuntimeEnv;
    const envRow = await this.getEnvRow(envKey);
    const job = await SysDeployJob.findOne({ taskId });
    let matchedJob = job && job.envKey === envKey ? job : null;

    let fileTask: Record<string, unknown> | null = null;
    if (this.isLocalTarget(runtimeEnv, envKey, envRow)) {
      const filePath = path.join(ctx.app.config.release.releaseStateRoot, envKey, 'tasks', `${taskId}.json`);
      fileTask = readJsonObjectFile(filePath);
    } else if (envRow.serverId !== null && envRow.serverId !== undefined) {
      const server = await SysDeployServer.findOne({ id: Number(envRow.serverId) });
      if (server) {
        try {
          const secret = this.releaseServerService.decryptServerSecret(
            server,
            ctx.app.config.release,
            ctx.app.config.jwt.secret,
            ctx.app.logger,
          );
          const result = await runSsh(
            {
              host: server.host,
              sshPort: Number(server.sshPort),
              username: server.username,
              authType: server.authType,
              secret,
            },
            {
              script: REMOTE_COLLECT_BASH,
              args: [REMOTE_TASK_NODE_SCRIPT, envKey, taskId],
              timeoutMs: 20_000,
            },
          );
          const text = result.stdout.trim();
          if (text) {
            const parsed = JSON.parse(text) as unknown;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              fileTask = parsed as Record<string, unknown>;
            }
          }
        } catch {
          fileTask = null;
        }
      }
    }

    if (!fileTask && !matchedJob) {
      return null;
    }
    // 磁盘 task JSON 为实时权威：优先返回，并顺带回写 sys_deploy_job 防重启后陈旧 DB 状态残留
    if (fileTask && (!fileTask.envKey || fileTask.envKey === envKey)) {
      await syncJobFromTask({ ...fileTask, taskId }).catch(() => undefined);
      const refreshed = await SysDeployJob.findOne({ taskId }).catch(() => null);
      if (refreshed && refreshed.envKey === envKey) {
        matchedJob = refreshed;
      }
      if (fileTask.status === 'success' || fileTask.status === 'failed') {
        releaseEnvTaskLock(envKey, taskId);
      }
    }
    const jobDto = matchedJob
      ? {
          id: Number(matchedJob.id),
          taskId: matchedJob.taskId,
          envKey: matchedJob.envKey,
          action: matchedJob.action,
          releaseId: matchedJob.releaseId,
          targetReleaseId: matchedJob.targetReleaseId,
          status: matchedJob.status,
          step: matchedJob.step,
          progress: Number(matchedJob.progress),
          logs: (matchedJob.logText ?? '').split(/\r?\n/).filter(Boolean).slice(-200),
          error: matchedJob.error,
          operator: matchedJob.operator,
          finishedAt: matchedJob.finishedAt,
        }
      : null;
    const base = jobDto
      ? {
          taskId: jobDto.taskId,
          envKey: jobDto.envKey,
          action: jobDto.action,
          status: jobDto.status,
          step: jobDto.step,
          progress: jobDto.progress,
          logs: jobDto.logs,
          error: jobDto.error,
          finishedAt: jobDto.finishedAt,
        }
      : { taskId };
    return { ...base, ...(fileTask ?? {}), taskId, job: jobDto };
  }

  private async collectLocalFacts(
    envKey: DeployEnvKey,
    releaseBaseDir: string,
    releaseStateRoot: string,
    releaseTestMode: boolean,
    ctx: Context,
  ): Promise<EnvFacts> {
    const envBase = path.join(releaseBaseDir, envKey);
    const releasesDir = path.join(envBase, 'releases');
    const dirs: EnvFacts['dirs'] = [];
    try {
      const entries = fs.readdirSync(releasesDir, { withFileTypes: true });
      const dirNames = entries
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && isValidReleaseIdLocal(entry.name))
        .map((entry) => entry.name);
      const diskStats = computeReleasesDiskStats(releasesDir, dirNames);
      for (const name of dirNames) {
        const full = path.join(releasesDir, name);
        const stats = diskStats.get(name) ?? { sizeBytes: 0, exclusiveBytes: 0 };
        dirs.push({
          id: name,
          meta: readJsonObjectFile(path.join(full, 'release-meta.json')),
          version: readJsonObjectFile(path.join(full, 'web', 'version.json')),
          sizeBytes: stats.sizeBytes,
          exclusiveBytes: stats.exclusiveBytes,
          mtime: safeMtimeIso(full),
        });
      }
    } catch {
      // releases 目录不存在视为空环境
    }

    const currentRealpath = safeRealpath(path.join(envBase, 'current'));

    let stateHasPrevious = false;
    let statePreviousReleaseId: string | null = null;
    for (const sp of [path.join(releaseStateRoot, envKey, 'state.json'), path.join(envBase, 'state.json')]) {
      const st = readJsonObjectFile(sp);
      if (st && Object.prototype.hasOwnProperty.call(st, 'previousReleaseId')) {
        stateHasPrevious = true;
        statePreviousReleaseId = typeof st.previousReleaseId === 'string' ? st.previousReleaseId : null;
        break;
      }
    }

    const eventsText = safeReadText(path.join(releaseStateRoot, envKey, 'events.jsonl'));

    const diskSpace = (() => {
      try {
        const statfsTarget = fs.existsSync(envBase) ? envBase : releaseBaseDir;
        const st = fs.statfsSync(statfsTarget);
        return {
          diskTotalBytes: Number(st.blocks) * Number(st.bsize),
          diskFreeBytes: Number(st.bavail) * Number(st.bsize),
        };
      } catch {
        return { diskTotalBytes: null, diskFreeBytes: null };
      }
    })();
    const { diskTotalBytes, diskFreeBytes } = diskSpace;

    let serviceActive: string | null = null;
    if (!releaseTestMode && process.platform === 'linux') {
      try {
        const res = spawnSync('systemctl', ['is-active', `lingcraft-${envKey}.service`], {
          encoding: 'utf8',
          timeout: 5000,
        });
        serviceActive = res.stdout ? res.stdout.trim() || null : null;
      } catch {
        serviceActive = null;
      }
    }

    let swapTotalBytes: number | null = null;
    let swapFreeBytes: number | null = null;
    if (process.platform === 'linux') {
      try {
        const meminfo = fs.readFileSync('/proc/meminfo', 'utf8');
        const st = meminfo.match(/^SwapTotal:\s+(\d+)\s+kB/m);
        const sf = meminfo.match(/^SwapFree:\s+(\d+)\s+kB/m);
        if (st && sf) {
          swapTotalBytes = Number(st[1]) * 1024;
          swapFreeBytes = Number(sf[1]) * 1024;
        }
      } catch {
        // 非容器或无权限读取 meminfo 时保持 null
      }
    }

    let dbName: string | null = null;
    try {
      const envText = fs.readFileSync('/etc/lingcraft/' + envKey + '.env', 'utf8');
      const m = envText.match(/^MYSQL_DATABASE=(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\s*$/m);
      const candidate = m ? m[1] || m[2] || m[3] || '' : '';
      if (/^[A-Za-z0-9_-]{1,64}$/.test(candidate)) dbName = candidate;
    } catch {
      // 无目标机 env 文件时回退当前进程 DB 名
    }
    if (!dbName) {
      const fallbackDbName =
        process.env.MYSQL_DATABASE ||
        (ctx.app.config.orm as unknown as { database?: string } | undefined)?.database ||
        null;
      if (fallbackDbName && /^[A-Za-z0-9_-]{1,64}$/.test(fallbackDbName)) dbName = fallbackDbName;
    }
    const sslMeta = readJsonObjectFile(path.join(releaseStateRoot, envKey, 'ssl-meta.json'));

    const backups: EnvFacts['backups'] = [];
    try {
      const backupDir = path.join(envBase, 'backups');
      for (const file of fs.readdirSync(backupDir)) {
        if (!/^[^/\\]+\.sql(\.gz)?$/.test(file)) continue;
        try {
          const st = fs.statSync(path.join(backupDir, file));
          if (!st.isFile()) continue;
          backups.push({
            file,
            sizeBytes: st.size,
            createdAt: st.birthtime.toISOString(),
            mtime: st.mtime.toISOString(),
          });
        } catch {
          // 跳过并发变动文件
        }
      }
    } catch {
      // backups 目录不存在视为空列表
    }
    backups.sort((a, b) => b.mtime.localeCompare(a.mtime));

    return {
      currentRealpath,
      stateHasPrevious,
      statePreviousReleaseId,
      dirs,
      eventsText,
      diskTotalBytes,
      diskFreeBytes,
      memTotalBytes: os.totalmem(),
      memFreeBytes: os.freemem(),
      swapTotalBytes,
      swapFreeBytes,
      dbName,
      sslMeta,
      loadavg: os.loadavg(),
      serviceActive,
      backups,
    };
  }
}
