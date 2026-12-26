import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ApiError } from '../../../lib/api_response.ts';
import { getRuntimeEnv, type RuntimeEnv } from '../../../lib/runtime_env.ts';
import { SysDeployJob } from '../model/SysDeployJob.ts';
import { SysDeployEnv, type DeployEnvKey } from '../model/SysDeployEnv.ts';
import { runSshRaw, sanitizeOutput, shq, type SshConnectionTarget } from './ssh_executor.ts';

/** 与 release-apply.sh 一致：8–80 位字母数字开头，仅允许 . _ -，且不含连续 .. */
export const RELEASE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$/;
export const TASK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$/;
export const BACKUP_FILE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*\.sql(\.gz)?$/;
export const DOMAIN_PATTERN =
  /^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

export const TASK_STALE_MS = 30 * 60 * 1000;

/** 任务台账与互斥命名空间键：部署环境 test/prod + 环境数据同步另立的开发环境命名空间 dev */
export type TaskEnvKey = DeployEnvKey | 'dev';

const activeEnvTasks = new Map<TaskEnvKey, string>();
const liveChildren = new Set<ChildProcess>();
let activeLocalBuildTaskId: string | null = null;

export function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

export function parseEnvKey(value: unknown, message = '环境标识仅支持 test 或 prod'): DeployEnvKey {
  if (value !== 'test' && value !== 'prod') throw new ApiError(400, message);
  return value;
}

export function localEnvKeyOf(runtimeEnv: RuntimeEnv = getRuntimeEnv()): DeployEnvKey | null {
  if (runtimeEnv === 'production') return 'prod';
  if (runtimeEnv === 'test') return 'test';
  return null;
}

/** 本机角色只能操作本机 envKey（admin 不豁免）；development 可操作 test/prod */
export function assertEnvOperationScope(envKey: DeployEnvKey, runtimeEnv: RuntimeEnv = getRuntimeEnv()): void {
  const localKey = localEnvKeyOf(runtimeEnv);
  if (localKey && envKey !== localKey) {
    throw new ApiError(403, '本机环境角色仅允许操作本机对应环境');
  }
}

/** 环境数据同步的目标命名空间（本机）：development 无 DeployEnvKey，另立 dev 以免借用源环境 envKey 锁住远端环境 */
export function syncTaskEnvKeyOf(runtimeEnv: RuntimeEnv = getRuntimeEnv()): TaskEnvKey {
  if (runtimeEnv === 'production') return 'prod';
  if (runtimeEnv === 'test') return 'test';
  return 'dev';
}

/** 同步方向矩阵（ADR-0018）：数据只允许向下流动（生产→测试→开发），源环境必须是本机角色的上游 */
const SYNC_SOURCE_ENVS: Record<RuntimeEnv, readonly DeployEnvKey[]> = {
  development: ['test', 'prod'],
  test: ['prod'],
  production: [],
};

export function assertSyncDirection(sourceEnv: DeployEnvKey, runtimeEnv: RuntimeEnv = getRuntimeEnv()): void {
  if (SYNC_SOURCE_ENVS[runtimeEnv].includes(sourceEnv)) {
    return;
  }
  if (runtimeEnv === 'production') {
    throw new ApiError(403, '生产环境实例不可发起环境数据同步');
  }
  if (runtimeEnv === 'test') {
    throw new ApiError(403, '测试环境实例仅允许从生产环境同步数据');
  }
  throw new ApiError(403, '仅允许从上游环境同步数据到本机');
}

export function assertReleaseId(value: unknown, message = '版本标识格式不正确'): string {
  if (
    typeof value !== 'string' ||
    !RELEASE_ID_PATTERN.test(value) ||
    value.includes('..') ||
    value.includes('/') ||
    value.includes('\\')
  ) {
    throw new ApiError(400, message);
  }
  return value;
}

export function assertTaskId(value: unknown): string {
  if (typeof value !== 'string' || !TASK_ID_PATTERN.test(value) || value.includes('..')) {
    throw new ApiError(400, '任务 ID 格式不正确');
  }
  return value;
}

export function assertBackupFileName(value: unknown, message = '备份文件名格式不正确'): string {
  if (typeof value !== 'string' || !BACKUP_FILE_PATTERN.test(value) || value.includes('..') || value.length > 200) {
    throw new ApiError(400, message);
  }
  return value;
}

export function assertDomain(value: unknown): string {
  if (typeof value !== 'string' || value.length > 253 || !DOMAIN_PATTERN.test(value) || value.includes('..')) {
    throw new ApiError(400, '域名格式不正确（仅支持纯域名，不含端口与特殊字符）');
  }
  return value;
}

/** 向上查找含 pnpm-workspace.yaml 的仓库根目录（不写死盘符；找不到回退模块推导根） */
export function findProjectRoot(): string {
  const moduleGuess = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
  let dir = process.cwd();
  while (true) {
    if (fs.existsSync(path.join(dir, 'pnpm-workspace.yaml'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  if (fs.existsSync(path.join(moduleGuess, 'pnpm-workspace.yaml'))) return moduleGuess;
  return path.resolve(process.cwd(), '..');
}

/** 定位同时包含 pnpm-workspace.yaml 与 server/scripts/release-packager.mjs 的源码仓库根（找不到抛错，不回退生产目录） */
export function findSourceProjectRoot(): string {
  const starts = [process.cwd(), path.dirname(fileURLToPath(import.meta.url))];
  for (const start of starts) {
    let dir = start;
    while (true) {
      if (
        fs.existsSync(path.join(dir, 'pnpm-workspace.yaml')) &&
        fs.existsSync(path.join(dir, 'server', 'scripts', 'release-packager.mjs'))
      ) {
        return dir;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  throw new Error('未找到源码仓库根目录（缺少 pnpm-workspace.yaml 或 server/scripts/release-packager.mjs）');
}

export const DEFAULT_ENV_SEEDS: ReadonlyArray<{ envKey: DeployEnvKey; domain: string; backendPort: number }> = [
  { envKey: 'test', domain: 'test.lingcraft.xiegaojun.cn', backendPort: 7002 },
  { envKey: 'prod', domain: 'lingcraft.xiegaojun.cn', backendPort: 7001 },
];

export async function ensureReleaseEnvRows(): Promise<void> {
  for (const seed of DEFAULT_ENV_SEEDS) {
    const existing = await SysDeployEnv.findOne({ envKey: seed.envKey });
    if (existing) continue;
    await SysDeployEnv.create({
      envKey: seed.envKey,
      serverId: null,
      domain: seed.domain,
      backendPort: seed.backendPort,
      sslMode: 'certbot',
      certMeta: null,
      maintenanceMode: false,
    });
  }
}

export function newTaskId(): string {
  return `task-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

export function taskFilePath(stateRoot: string, envKey: TaskEnvKey, taskId: string): string {
  return path.join(stateRoot, envKey, 'tasks', `${taskId}.json`);
}

export function readJsonObject(filePath: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function writeJsonAtomic(filePath: string, data: Record<string, unknown>): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

export function appendEvent(stateRoot: string, envKey: DeployEnvKey, event: Record<string, unknown>): void {
  const filePath = path.join(stateRoot, envKey, 'events.jsonl');
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.appendFileSync(filePath, `${JSON.stringify({ time: new Date().toISOString(), ...event })}\n`, 'utf8');
}

export function listFreshRunningTasks(stateRoot: string, envKey: TaskEnvKey): Array<Record<string, unknown>> {
  const dir = path.join(stateRoot, envKey, 'tasks');
  const out: Array<Record<string, unknown>> = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  const now = Date.now();
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const full = path.join(dir, entry.name);
    const data = readJsonObject(full);
    if (!data || (data.status !== 'running' && data.status !== 'pending')) continue;
    let ts = typeof data.updatedAt === 'string' ? Date.parse(data.updatedAt) : NaN;
    if (!Number.isFinite(ts)) {
      try {
        ts = fs.statSync(full).mtimeMs;
      } catch {
        ts = 0;
      }
    }
    if (now - ts <= TASK_STALE_MS) out.push(data);
  }
  return out;
}

export function isMemoryEnvLocked(envKey: TaskEnvKey, excludeTaskId?: string): boolean {
  const running = activeEnvTasks.get(envKey);
  return Boolean(running && running !== excludeTaskId);
}

/** 同步检查内存 Map + 磁盘新鲜 running/pending 任务并登记内存锁（调用点之间不得有 await） */
export function acquireEnvTaskLock(
  stateRoot: string,
  envKey: TaskEnvKey,
  taskId: string,
  conflictMessage = '该环境已有正在执行的发布/切换任务',
): void {
  const inMemory = activeEnvTasks.get(envKey);
  if (inMemory && inMemory !== taskId) {
    throw new ApiError(409, conflictMessage);
  }
  const runningOnDisk = listFreshRunningTasks(stateRoot, envKey).filter((t) => t.taskId !== taskId);
  if (runningOnDisk.length > 0) {
    throw new ApiError(409, conflictMessage);
  }
  activeEnvTasks.set(envKey, taskId);
}

export function releaseEnvTaskLock(envKey: TaskEnvKey, taskId: string): void {
  if (activeEnvTasks.get(envKey) === taskId) activeEnvTasks.delete(envKey);
}

export function getActiveEnvTaskId(envKey: TaskEnvKey): string | undefined {
  return activeEnvTasks.get(envKey);
}

export function assertGlobalBuildAvailable(): void {
  if (activeLocalBuildTaskId) {
    throw new ApiError(409, '已有正在进行的本地构建任务');
  }
}

export function acquireGlobalBuildLock(taskId: string): void {
  assertGlobalBuildAvailable();
  activeLocalBuildTaskId = taskId;
}

export function releaseGlobalBuildLock(taskId: string): void {
  if (activeLocalBuildTaskId === taskId) activeLocalBuildTaskId = null;
}

function toFinishedDate(value: unknown): Date | null {
  if (value instanceof Date) return value;
  if (typeof value !== 'string' || !value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function taskToJobPatch(task: Record<string, unknown>): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (typeof task.action === 'string') patch.action = task.action.slice(0, 32);
  if (typeof task.status === 'string') patch.status = task.status.slice(0, 20);
  if (typeof task.step === 'string') patch.step = task.step.slice(0, 64);
  if (typeof task.progress === 'number' && Number.isFinite(task.progress)) {
    patch.progress = Math.max(0, Math.min(100, Math.round(task.progress)));
  }
  if (Array.isArray(task.logs)) {
    patch.logText = task.logs
      .filter((l): l is string => typeof l === 'string')
      .slice(-200)
      .join('\n')
      .slice(-20_000);
  }
  if ('error' in task) patch.error = task.error ? String(task.error).slice(0, 1024) : null;
  if (typeof task.targetReleaseId === 'string') patch.targetReleaseId = task.targetReleaseId.slice(0, 80);
  if ('finishedAt' in task) patch.finishedAt = toFinishedDate(task.finishedAt);
  return patch;
}

export async function syncJobFromTask(task: Record<string, unknown>): Promise<void> {
  const taskId = typeof task.taskId === 'string' ? task.taskId : '';
  if (!TASK_ID_PATTERN.test(taskId) || taskId.includes('..')) return;
  const existing = await SysDeployJob.findOne({ taskId });
  if (!existing) return;
  // 已成功终态不允许被迟到的非终态/失败快照回退（GET 查询以磁盘优先并合并到 DB，同样受此保护）
  if (existing.status === 'success' && task.status !== 'success') return;
  await SysDeployJob.update({ taskId }, taskToJobPatch(task) as Parameters<typeof SysDeployJob.update>[1]);
}

export async function createJobRecord(input: {
  taskId: string;
  envKey: TaskEnvKey;
  action: string;
  releaseId: string | null;
  targetReleaseId: string | null;
  operator: string;
}): Promise<void> {
  await SysDeployJob.create({
    taskId: input.taskId,
    envKey: input.envKey,
    action: input.action,
    releaseId: input.releaseId,
    targetReleaseId: input.targetReleaseId,
    status: 'pending',
    step: 'init',
    progress: 0,
    logText: '',
    error: null,
    operator: input.operator.slice(0, 64),
    finishedAt: null,
  });
}

export function buildInitialTaskJson(input: {
  taskId: string;
  envKey: TaskEnvKey;
  action: string;
  targetReleaseId: string | null;
  logs?: string[];
}): Record<string, unknown> {
  const now = new Date().toISOString();
  return {
    taskId: input.taskId,
    envKey: input.envKey,
    action: input.action,
    status: 'pending',
    step: 'init',
    progress: 0,
    logs: input.logs ?? [`${now} 已受理任务`],
    fromReleaseId: null,
    targetReleaseId: input.targetReleaseId,
    startedAt: now,
    updatedAt: now,
    finishedAt: null,
    backupFile: null,
    error: null,
    packageSha256: null,
  };
}

export async function updateLocalTask(
  stateRoot: string,
  envKey: TaskEnvKey,
  taskId: string,
  patch: Record<string, unknown>,
  logLine?: string,
): Promise<Record<string, unknown>> {
  const filePath = taskFilePath(stateRoot, envKey, taskId);
  const prev =
    readJsonObject(filePath) ?? buildInitialTaskJson({ taskId, envKey, action: 'switch', targetReleaseId: null });
  const logs = Array.isArray(prev.logs) ? prev.logs.filter((l): l is string => typeof l === 'string') : [];
  if (logLine) logs.push(`${new Date().toISOString()} ${logLine}`);
  const next: Record<string, unknown> = {
    ...prev,
    ...patch,
    taskId,
    envKey,
    logs: logs.slice(-100),
    updatedAt: new Date().toISOString(),
  };
  writeJsonAtomic(filePath, next);
  try {
    await syncJobFromTask(next);
  } catch {
    // DB 暂时不可用时磁盘任务文件仍为权威，不中断执行
  }
  return next;
}

export const SYNC_TASK_HEARTBEAT_MS = 60_000;

/** 周期刷新任务文件 updatedAt，避免大库/大文件同步被判陈旧；任务进入终态或任务文件消失后自动停止 */
export function startTaskHeartbeat(
  stateRoot: string,
  envKey: TaskEnvKey,
  taskId: string,
  intervalMs = SYNC_TASK_HEARTBEAT_MS,
): () => void {
  const timer = setInterval(() => {
    const task = readJsonObject(taskFilePath(stateRoot, envKey, taskId));
    if (!task || task.status === 'success' || task.status === 'failed') {
      clearInterval(timer);
      return;
    }
    void updateLocalTask(stateRoot, envKey, taskId, {}).catch(() => undefined);
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

export function trackChildProcess(child: ChildProcess): void {
  liveChildren.add(child);
  child.once('close', () => liveChildren.delete(child));
  child.once('error', () => liveChildren.delete(child));
}

function collectTail(chunks: Buffer[], incoming: Buffer, maxBytes: number): { next: Buffer[]; bytes: number } {
  chunks.push(incoming);
  let bytes = chunks.reduce((s, b) => s + b.length, 0);
  while (chunks.length > 1 && bytes > maxBytes) {
    bytes -= chunks[0].length;
    chunks.shift();
  }
  return { next: chunks, bytes };
}

export type OpsWrapperName =
  'local-switch.sh' | 'version-delete.sh' | 'ssl-run.sh' | 'db-restore-run.sh' | 'promote-install.sh';

export interface WrapperRunResult {
  code: number;
  stdout: string;
  stderr: string;
  body: Record<string, unknown> | null;
}

/** 从 wrapper stdout 解析 JSON：优先末尾非空行逐行回退，再尝试整体解析 */
export function parseWrapperJson(stdout: string): Record<string, unknown> | null {
  const lines = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      const parsed = JSON.parse(lines[i]) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // 非 JSON 行继续向前找
    }
  }
  try {
    const parsed = JSON.parse(stdout.trim()) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** 本机 wrapper 脚本路径：优先仓库 `deploy/server/<wrapper>` 已存在文件，否则 `deployOpsDir/<wrapper>` */
export function resolveLocalWrapperScript(wrapper: OpsWrapperName, deployOpsDir: string): string {
  const starts = [process.cwd(), path.dirname(fileURLToPath(import.meta.url))];
  for (const start of starts) {
    let dir = start;
    while (true) {
      const candidate = path.join(dir, 'deploy', 'server', wrapper);
      if (fs.existsSync(candidate)) return candidate;
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return path.join(deployOpsDir, wrapper);
}

function wrapperFailureStatus(
  code: number,
  body: Record<string, unknown> | null,
  remote: boolean,
  fallbackStatus?: number,
): number {
  if (body && typeof body.status === 'number' && body.status >= 400 && body.status <= 599) return body.status;
  if (code === 3) return 409;
  if (code === 2) return 400;
  if (fallbackStatus) return fallbackStatus;
  return remote && code === -1 ? 502 : 500;
}

/** wrapper 非 0 退出或 `{ ok: false }` 时按契约 status 抛 ApiError（409 互斥 / 400 参数 / 500 执行失败） */
export function assertWrapperOk(
  result: WrapperRunResult,
  opts: { remote?: boolean; fallbackStatus?: number } = {},
): Record<string, unknown> {
  const body = result.body;
  if (result.code === 0 && body && body.ok !== false) return body;
  if (result.code === 0 && body?.ok !== false && !body) return { ok: true };
  const status = wrapperFailureStatus(result.code, body, Boolean(opts.remote), opts.fallbackStatus);
  const errorText =
    (typeof body?.error === 'string' && body.error) ||
    sanitizeOutput(result.stderr || result.stdout || `wrapper 退出码 ${result.code}`) ||
    `wrapper 执行失败（退出码 ${result.code}）`;
  throw new ApiError(status, errorText.slice(0, 500));
}

function runLocalProcess(opts: {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  stdinText: string;
  timeoutMs: number;
}): Promise<WrapperRunResult> {
  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    let stdoutChunks: Buffer[] = [];
    let stderrChunks: Buffer[] = [];
    let child: ChildProcess;
    try {
      child = spawn(opts.command, opts.args, {
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: opts.env,
      });
    } catch (err) {
      resolve({ code: -1, stdout: '', stderr: (err as Error).message, body: null });
      return;
    }
    trackChildProcess(child);
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, opts.timeoutMs);
    const finish = (code: number, spawnErr?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr =
        Buffer.concat(stderrChunks).toString('utf8') +
        (spawnErr ? `\n${spawnErr}` : '') +
        (timedOut ? `\n脚本执行超时（${Math.round(opts.timeoutMs / 1000)}s）` : '');
      const finalCode = timedOut || spawnErr ? -1 : code;
      resolve({ code: finalCode, stdout, stderr, body: parseWrapperJson(stdout) });
    };
    child.stdout?.on('data', (c: Buffer) => {
      stdoutChunks = collectTail(stdoutChunks, c, 256_000).next;
    });
    child.stderr?.on('data', (c: Buffer) => {
      stderrChunks = collectTail(stderrChunks, c, 64_000).next;
    });
    child.on('error', (err) => finish(-1, err.message));
    child.on('close', (code) => finish(code ?? -1));
    child.stdin?.on('error', () => {
      // 子进程提前退出时忽略 EPIPE
    });
    child.stdin?.end(opts.stdinText);
  });
}

/** 本机调用 R1 root wrapper：固定 argv `--env test|prod`，JSON 写 stdin；测试模式直接 bash 脚本并注入隔离根目录 */
export async function runLocalWrapper(opts: {
  wrapper: OpsWrapperName;
  envKey: DeployEnvKey;
  payload: Record<string, unknown>;
  testMode: boolean;
  releaseBaseDir: string;
  releaseStateRoot: string;
  deployOpsDir: string;
  timeoutMs?: number;
  extraEnv?: Record<string, string>;
}): Promise<WrapperRunResult> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: process.env.PATH || '',
    RELEASE_BASE_DIR: toPosix(opts.releaseBaseDir),
    RELEASE_STATE_ROOT: toPosix(opts.releaseStateRoot),
    RELEASE_TEST_MODE: opts.testMode ? 'true' : 'false',
    RELEASE_HEALTH_TIMEOUT_SECONDS: opts.testMode ? '5' : '90',
    ...(opts.extraEnv ?? {}),
  };
  if (opts.testMode && opts.wrapper === 'ssl-run.sh') {
    env.SSL_BASE_DIR = env.SSL_BASE_DIR || toPosix(path.join(opts.releaseStateRoot, '.test-ssl'));
    env.NGINX_CONF_DIR = env.NGINX_CONF_DIR || toPosix(path.join(opts.releaseStateRoot, '.test-nginx'));
    env.LETSENCRYPT_LIVE_DIR = env.LETSENCRYPT_LIVE_DIR || toPosix(path.join(opts.releaseStateRoot, '.test-le'));
  }
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const stdinText = JSON.stringify(opts.payload);
  if (opts.testMode) {
    const scriptPath = resolveLocalWrapperScript(opts.wrapper, opts.deployOpsDir);
    return runLocalProcess({
      command: 'bash',
      args: [toPosix(scriptPath), '--env', opts.envKey],
      env,
      stdinText,
      timeoutMs,
    });
  }
  const scriptPath = path.join(opts.deployOpsDir, opts.wrapper);
  return runLocalProcess({
    command: 'sudo',
    args: ['-n', scriptPath, '--env', opts.envKey],
    env,
    stdinText,
    timeoutMs,
  });
}

/** 远端调用 R1 root wrapper：固定远端命令 `sudo -n <ops>/<wrapper> --env <env>`，JSON 写 SSH stdin，允许非 0 退出码返回 stdout */
export async function runRemoteWrapper(opts: {
  wrapper: OpsWrapperName;
  envKey: DeployEnvKey;
  payload: Record<string, unknown>;
  target: SshConnectionTarget;
  opsDir?: string;
  timeoutMs?: number;
}): Promise<WrapperRunResult> {
  const opsDir = (opts.opsDir || '/opt/lingcraft/ops').replace(/\/+$/, '');
  const remoteCommand = `sudo -n ${shq(`${opsDir}/${opts.wrapper}`)} --env ${opts.envKey}`;
  try {
    const res = await runSshRaw(opts.target, {
      remoteCommand,
      stdin: JSON.stringify(opts.payload),
      timeoutMs: opts.timeoutMs ?? 120_000,
      allowNonZero: true,
    });
    return { code: res.code, stdout: res.stdout, stderr: res.stderr, body: parseWrapperJson(res.stdout) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { code: -1, stdout: '', stderr: message, body: null };
  }
}

export const SWITCH_TASK_DEADLINE_MS = 15 * 60 * 1000;
export const PUBLISH_TASK_DEADLINE_MS = 30 * 60 * 1000;
export const REMOTE_TIMEOUT_ERROR = '等待远端终态超时，目标机任务可能仍在运行，请登录服务器核实';

/** 轮询本机 `<stateRoot>/<env>/tasks/<taskId>.json` 至终态；读取异常视为瞬时错误重试至 deadline */
export async function pollLocalTaskToTerminal(opts: {
  stateRoot: string;
  envKey: DeployEnvKey;
  taskId: string;
  deadlineMs?: number;
  intervalMs?: number;
}): Promise<Record<string, unknown>> {
  const deadline = Date.now() + (opts.deadlineMs ?? SWITCH_TASK_DEADLINE_MS);
  const intervalMs = opts.intervalMs ?? 2000;
  while (Date.now() < deadline) {
    const task = (() => {
      try {
        return readJsonObject(taskFilePath(opts.stateRoot, opts.envKey, opts.taskId));
      } catch {
        return null;
      }
    })();
    if (task) {
      await syncJobFromTask(task).catch(() => undefined);
      if (task.status === 'success' || task.status === 'failed') return task;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  const existing = readJsonObject(taskFilePath(opts.stateRoot, opts.envKey, opts.taskId));
  if (existing?.status === 'success') return existing;
  return updateLocalTask(
    opts.stateRoot,
    opts.envKey,
    opts.taskId,
    {
      status: 'failed',
      progress: 100,
      error: '等待本机任务终态超时，任务可能仍在后台运行',
      finishedAt: new Date().toISOString(),
    },
    '等待本机任务终态超时，已标记任务失败并释放环境锁',
  );
}
