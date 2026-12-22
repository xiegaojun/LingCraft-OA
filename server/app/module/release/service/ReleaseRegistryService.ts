import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { AccessLevel, Inject, SingletonProto, type Context } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { isDuplicateKeyError } from '../../../lib/db_errors.ts';
import { getRuntimeEnv, type RuntimeEnv } from '../../../lib/runtime_env.ts';
import { requireObject } from '../../../lib/validation.ts';
import { assembleOverview, readCertMetaObject, toEnvSummaryDto, type EnvFacts } from '../lib/overview_assemble.ts';
import { runSsh } from '../lib/ssh_executor.ts';
import { releaseEnvTaskLock, syncJobFromTask } from '../lib/release_runtime.ts';
import { SysDeployEnv, type DeployEnvKey, type SslMode } from '../model/SysDeployEnv.ts';
import { SysDeployJob } from '../model/SysDeployJob.ts';
import { SysDeployServer } from '../model/SysDeployServer.ts';
import { ReleaseServerService } from './ReleaseServerService.ts';

const execFileAsync = promisify(execFile);

const FQDN_PATTERN = /^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$/;
const TASK_ID_PATTERN = /^[A-Za-z0-9._-]{1,80}$/;

const DEFAULT_ENV_SEEDS: Array<{ envKey: DeployEnvKey; domain: string; backendPort: number }> = [
  { envKey: 'test', domain: 'test.lingcraft.xiegaojun.cn', backendPort: 7002 },
  { envKey: 'prod', domain: 'lingcraft.xiegaojun.cn', backendPort: 7001 },
];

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
const { execFileSync } = require('node:child_process');
const envKey = process.argv[1];
if (envKey !== 'test' && envKey !== 'prod') { process.stderr.write('bad envKey'); process.exit(2); }
const base = process.env.RELEASE_BASE_DIR || '/opt/lingcraft';
const state = process.env.RELEASE_STATE_ROOT || '/var/lib/lingcraft';
const envBase = path.join(base, envKey);
const releasesDir = path.join(envBase, 'releases');
function safeJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return null; }
}
function walkSize(dir) {
  let sum = 0;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return 0; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    try {
      if (entry.isDirectory()) sum += walkSize(full);
      else if (entry.isFile()) sum += fs.statSync(full).size;
    } catch (_) {}
  }
  return sum;
}
const dirs = [];
try {
  for (const entry of fs.readdirSync(releasesDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[A-Za-z0-9._-]{1,80}$/.test(entry.name) || entry.name.startsWith('.') || entry.name.includes('..')) continue;
    const full = path.join(releasesDir, entry.name);
    let mtime = null;
    try { mtime = fs.statSync(full).mtime.toISOString(); } catch (_) {}
    dirs.push({
      id: entry.name,
      meta: safeJson(path.join(full, 'release-meta.json')),
      version: safeJson(path.join(full, 'web', 'version.json')),
      sizeBytes: walkSize(full),
      mtime
    });
  }
} catch (_) {}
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
  const out = execFileSync('df', ['-B1', '--output=size,avail', envBase], { encoding: 'utf8', timeout: 5000 });
  const lines = out.trim().split(/\\r?\\n/);
  if (lines.length >= 2) {
    const nums = lines[1].trim().split(/\\s+/).map(Number);
    if (Number.isFinite(nums[0]) && Number.isFinite(nums[1])) { diskTotalBytes = nums[0]; diskFreeBytes = nums[1]; }
  }
} catch (_) {}
let serviceActive = null;
try {
  serviceActive = execFileSync('systemctl', ['is-active', 'lingcraft-' + envKey + '.service'], { encoding: 'utf8', timeout: 5000 }).trim() || null;
} catch (_) {}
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
  diskTotalBytes, diskFreeBytes, memTotalBytes: os.totalmem(), memFreeBytes: os.freemem(), loadavg: os.loadavg(),
  serviceActive, backups
}));
`;

const REMOTE_TASK_NODE_SCRIPT = `
const fs = require('node:fs');
const path = require('node:path');
const envKey = process.argv[1];
const taskId = process.argv[2];
if ((envKey !== 'test' && envKey !== 'prod') || !/^[A-Za-z0-9._-]{1,80}$/.test(taskId) || taskId.includes('..')) {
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

interface CachedDirSize {
  sizeBytes: number;
  cachedAt: number;
  metaMtimeMs: number;
}

const dirSizeCache = new Map<string, CachedDirSize>();
const DIR_SIZE_CACHE_TTL_MS = 30_000;

function safeMtimeMs(filePath: string): number {
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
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

function computeLocalDirSize(dir: string): number {
  const metaMtimeMs = safeMtimeMs(path.join(dir, 'release-meta.json'));
  const cached = dirSizeCache.get(dir);
  const now = Date.now();
  if (cached && now - cached.cachedAt < DIR_SIZE_CACHE_TTL_MS && cached.metaMtimeMs === metaMtimeMs) {
    return cached.sizeBytes;
  }
  const walk = (current: string, depth: number): number => {
    if (depth > 30) return 0;
    let sum = 0;
    const entries: fs.Dirent[] = (() => {
      try {
        return fs.readdirSync(current, { withFileTypes: true });
      } catch {
        return [];
      }
    })();
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      try {
        if (entry.isDirectory()) sum += walk(full, depth + 1);
        else if (entry.isFile()) sum += fs.statSync(full).size;
      } catch {
        // 文件并发删除等场景忽略单文件错误
      }
    }
    return sum;
  };
  const sizeBytes = walk(dir, 0);
  dirSizeCache.set(dir, { sizeBytes, cachedAt: now, metaMtimeMs });
  return sizeBytes;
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
    const rows = await this.ensureEnvRows();
    const found = rows.find((row) => row.envKey === envKey);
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

    if ('domain' in body) {
      if (typeof body.domain !== 'string' || body.domain.length > 253) {
        throw new ApiError(400, '域名格式不正确');
      }
      if (body.domain !== '' && !FQDN_PATTERN.test(body.domain)) {
        throw new ApiError(400, '域名格式不正确（仅支持纯域名，不含端口与特殊字符）');
      }
      patch.domain = body.domain;
    }

    if ('sslMode' in body) {
      if (body.sslMode !== 'certbot' && body.sslMode !== 'manual') {
        throw new ApiError(400, 'SSL 模式仅支持 certbot 或 manual');
      }
      patch.sslMode = body.sslMode as SslMode;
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
    const matchedJob = job && job.envKey === envKey ? job : null;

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
  ): Promise<EnvFacts> {
    const envBase = path.join(releaseBaseDir, envKey);
    const releasesDir = path.join(envBase, 'releases');
    const dirs: EnvFacts['dirs'] = [];
    try {
      const entries = fs.readdirSync(releasesDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        if (!isValidReleaseIdLocal(entry.name)) continue;
        const full = path.join(releasesDir, entry.name);
        const mtime = safeMtimeIso(full);
        dirs.push({
          id: entry.name,
          meta: readJsonObjectFile(path.join(full, 'release-meta.json')),
          version: readJsonObjectFile(path.join(full, 'web', 'version.json')),
          sizeBytes: computeLocalDirSize(full),
          mtime,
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

    let diskTotalBytes: number | null = null;
    let diskFreeBytes: number | null = null;
    try {
      const { stdout } = await execFileAsync('df', ['-B1', '--output=size,avail', envBase.replace(/\\/g, '/')], {
        timeout: 5000,
        shell: false,
        windowsHide: true,
      });
      const lines = stdout.trim().split(/\r?\n/);
      if (lines.length >= 2) {
        const nums = lines[1].trim().split(/\s+/).map(Number);
        if (Number.isFinite(nums[0]) && Number.isFinite(nums[1])) {
          diskTotalBytes = nums[0];
          diskFreeBytes = nums[1];
        }
      }
    } catch {
      diskTotalBytes = null;
      diskFreeBytes = null;
    }

    let serviceActive: string | null = null;
    if (!releaseTestMode && process.platform === 'linux') {
      try {
        const { stdout } = await execFileAsync('systemctl', ['is-active', `lingcraft-${envKey}.service`], {
          timeout: 5000,
          shell: false,
        });
        serviceActive = stdout.trim() || null;
      } catch {
        serviceActive = null;
      }
    }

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
      loadavg: os.loadavg(),
      serviceActive,
      backups,
    };
  }
}
