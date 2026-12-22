import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ApiError } from '../../../lib/api_response.ts';
import { getRuntimeEnv, type RuntimeEnv } from '../../../lib/runtime_env.ts';
import { SysDeployJob } from '../model/SysDeployJob.ts';
import type { DeployEnvKey } from '../model/SysDeployEnv.ts';

/** 与 release-apply.sh 一致：8–80 位字母数字开头，仅允许 . _ -，且不含连续 .. */
export const RELEASE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$/;
export const TASK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$/;
export const BACKUP_FILE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*\.sql(\.gz)?$/;
export const DOMAIN_PATTERN =
  /^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

export const TASK_STALE_MS = 30 * 60 * 1000;

const activeEnvTasks = new Map<DeployEnvKey, string>();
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

export function newTaskId(): string {
  return `task-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

export function taskFilePath(stateRoot: string, envKey: DeployEnvKey, taskId: string): string {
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

export function listFreshRunningTasks(stateRoot: string, envKey: DeployEnvKey): Array<Record<string, unknown>> {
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

export function isMemoryEnvLocked(envKey: DeployEnvKey, excludeTaskId?: string): boolean {
  const running = activeEnvTasks.get(envKey);
  return Boolean(running && running !== excludeTaskId);
}

/** 同步检查内存 Map + 磁盘新鲜 running/pending 任务并登记内存锁（调用点之间不得有 await） */
export function acquireEnvTaskLock(stateRoot: string, envKey: DeployEnvKey, taskId: string): void {
  const inMemory = activeEnvTasks.get(envKey);
  if (inMemory && inMemory !== taskId) {
    throw new ApiError(409, '该环境已有正在执行的发布/切换任务');
  }
  const runningOnDisk = listFreshRunningTasks(stateRoot, envKey).filter((t) => t.taskId !== taskId);
  if (runningOnDisk.length > 0) {
    throw new ApiError(409, '该环境已有正在执行的发布/切换任务');
  }
  activeEnvTasks.set(envKey, taskId);
}

export function releaseEnvTaskLock(envKey: DeployEnvKey, taskId: string): void {
  if (activeEnvTasks.get(envKey) === taskId) activeEnvTasks.delete(envKey);
}

export function getActiveEnvTaskId(envKey: DeployEnvKey): string | undefined {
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
  await SysDeployJob.update({ taskId }, taskToJobPatch(task) as Parameters<typeof SysDeployJob.update>[1]);
}

export async function createJobRecord(input: {
  taskId: string;
  envKey: DeployEnvKey;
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
  envKey: DeployEnvKey;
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
  envKey: DeployEnvKey,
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

export interface LocalApplyRunOptions {
  scriptPath: string;
  releaseBaseDir: string;
  releaseStateRoot: string;
  envKey: DeployEnvKey;
  releaseId: string;
  taskId: string;
  action: 'publish' | 'promote' | 'switch';
  operator: string;
  packageSha256?: string;
  releaseTestMode: boolean;
  healthTimeoutSeconds?: number;
}

/** 直接 spawn 本地 bash release-apply.sh（测试模式或本机非 systemd 调试），等待终态并同步 DB */
export function runLocalApplyScript(opts: LocalApplyRunOptions): Promise<Record<string, unknown>> {
  const args = [
    toPosix(opts.scriptPath),
    '--env',
    opts.envKey,
    '--release-id',
    opts.releaseId,
    '--task-id',
    opts.taskId,
    '--action',
    opts.action,
    '--operator',
    opts.operator.slice(0, 120),
    '--health-timeout',
    String(opts.healthTimeoutSeconds ?? (opts.releaseTestMode ? 15 : 90)),
  ];
  if (opts.packageSha256) args.push('--package-sha256', opts.packageSha256);

  return new Promise((resolve, reject) => {
    let settled = false;
    let stdoutChunks: Buffer[] = [];
    let stderrChunks: Buffer[] = [];
    const child = spawn('bash', args, {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        RELEASE_BASE_DIR: toPosix(opts.releaseBaseDir),
        RELEASE_STATE_ROOT: toPosix(opts.releaseStateRoot),
        RELEASE_TEST_MODE: opts.releaseTestMode ? 'true' : 'false',
        RELEASE_HEALTH_TIMEOUT_SECONDS: String(opts.healthTimeoutSeconds ?? (opts.releaseTestMode ? 15 : 90)),
      },
    });
    trackChildProcess(child);
    child.stdout?.on('data', (c: Buffer) => {
      stdoutChunks = collectTail(stdoutChunks, c, 32_000).next;
    });
    child.stderr?.on('data', (c: Buffer) => {
      stderrChunks = collectTail(stderrChunks, c, 32_000).next;
    });
    const onSettled = async (code: number | null, spawnErr?: Error) => {
      if (settled) return;
      settled = true;
      const filePath = taskFilePath(opts.releaseStateRoot, opts.envKey, opts.taskId);
      const taskOnDisk = readJsonObject(filePath);
      if (!spawnErr && code === 0 && taskOnDisk?.status === 'success') {
        await syncJobFromTask(taskOnDisk).catch(() => undefined);
        resolve(taskOnDisk);
        return;
      }
      if (!spawnErr && taskOnDisk?.status === 'failed') {
        await syncJobFromTask(taskOnDisk).catch(() => undefined);
        reject(new Error(String(taskOnDisk.error || '版本切换执行失败')));
        return;
      }
      const stderrText = Buffer.concat(stderrChunks).toString('utf8').trim();
      const stdoutText = Buffer.concat(stdoutChunks).toString('utf8').trim();
      const detail =
        spawnErr?.message ||
        (taskOnDisk?.error ? String(taskOnDisk.error) : '') ||
        stderrText.split(/\r?\n/).slice(-3).join(' ').slice(0, 400) ||
        stdoutText.slice(-200) ||
        `脚本退出码 ${code ?? -1}`;
      const failedTask = await updateLocalTask(
        opts.releaseStateRoot,
        opts.envKey,
        opts.taskId,
        {
          status: 'failed',
          step: typeof taskOnDisk?.step === 'string' ? taskOnDisk.step : 'init',
          progress: 100,
          error: detail,
          finishedAt: new Date().toISOString(),
        },
        `任务失败: ${detail}`,
      ).catch(() => ({}));
      if (taskOnDisk?.status !== 'failed') {
        try {
          appendEvent(opts.releaseStateRoot, opts.envKey, {
            id: `${opts.taskId}-failed-${Date.now()}`,
            envKey: opts.envKey,
            action: opts.action,
            actionLabel: opts.action === 'publish' ? '版本发布' : opts.action === 'promote' ? '跨机转推' : '版本切换',
            releaseId: opts.releaseId,
            previousReleaseId: (taskOnDisk?.fromReleaseId as string | null) ?? null,
            operator: opts.operator.slice(0, 64),
            status: 'failed',
            durationMs: 0,
            backupFile: null,
            packageSha256: opts.packageSha256 ?? null,
            note: detail.slice(0, 500),
          });
        } catch {
          // 忽略台账追加异常
        }
      }
      void failedTask;
      reject(new Error(detail));
    };
    child.on('error', (err) => void onSettled(null, err));
    child.on('close', (code) => void onSettled(code));
  });
}

/** 真实本机模式：sudo systemd-run 调固定 ops helper；systemd-run 返回后轮询任务 JSON 到终态 */
export async function runLocalSystemdApply(opts: LocalApplyRunOptions & { opsScriptPath: string }): Promise<void> {
  const unit = `lingcraft-switch-${opts.envKey}-${opts.taskId}`;
  const helperArgs = [
    '--env',
    opts.envKey,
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
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      'sudo',
      ['-n', 'systemd-run', `--unit=${unit}`, '--collect', opts.opsScriptPath, ...helperArgs],
      {
        shell: false,
        windowsHide: true,
        stdio: 'ignore',
      },
    );
    trackChildProcess(child);
    child.on('error', (err) => reject(err));
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`systemd-run 启动失败（退出码 ${code}）`))));
  });

  const deadline = Date.now() + 15 * 60_000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2000));
    const task = readJsonObject(taskFilePath(opts.releaseStateRoot, opts.envKey, opts.taskId));
    if (task) {
      await syncJobFromTask(task).catch(() => undefined);
      if (task.status === 'success') return;
      if (task.status === 'failed') throw new Error(String(task.error || '切换任务失败'));
    }
  }
  throw new Error('切换任务轮询超时');
}
