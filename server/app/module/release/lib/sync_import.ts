import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import mysql from 'mysql2/promise';
import { backupDatabaseWithMysqldump, type MysqlConnectionConfig } from '../../../lib/schema_hardening.ts';
import { SYNC_EXCLUDED_TABLES, verifyStagedGzipArtifact } from './sync_pull.ts';

/**
 * 票 #101：本机覆盖导入核心实现（编译进发布包 dist，供 CLI 执行器与后端同步后台任务共用）。
 *
 * 顺序与安全不变量：
 *   1. 校验产物（db.sql.gz gzip 完整性、uploads.tar.gz gzip/tar 条目路径安全、目标上传目录状态）；
 *   2. mysqldump 安全快照必须先成功，否则零改动中止；
 *   3. 先文件后库：uploads 目标目录整体清空后解包（不留孤儿）；
 *   4. SET FOREIGN_KEY_CHECKS=0 后 DROP 所有非排除视图/表（排除三张部署台账表，双重防御）；
 *   5. mysql CLI 参数数组流式导入 dump（密码仅进子进程 MYSQL_PWD，错误统一脱敏）；
 *   6. 复核排除三表行数不变。
 */

const EXCLUDED_TABLE_SET: ReadonlySet<string> = new Set(SYNC_EXCLUDED_TABLES.map((name) => name.toLowerCase()));

type Row = Record<string, unknown>;

export interface SyncDropPlan {
  dropTables: string[];
  dropViews: string[];
  preserveTables: string[];
  skipped: string[];
}

export interface SyncArtifactInfo {
  sizeBytes: number;
  sha256: string;
  uncompressedBytes: number;
}

export interface SyncBackupInfo {
  filePath: string;
  sizeBytes: number;
}

export interface ValidatedSyncImportArtifacts {
  dbFile: string;
  dbInfo: SyncArtifactInfo;
  uploads?: { file: string; info: SyncArtifactInfo; entries: number };
  uploadsDir?: string;
}

export type SyncUploadsApplyResult =
  { replaced: false } | { dir: string; file: string; replaced: true; entries: number };

export interface SyncImportApplyResult {
  backup: SyncBackupInfo;
  uploads: SyncUploadsApplyResult;
  dropped: { tables: string[]; views: string[] };
  preserved: Record<string, number>;
  imported: { file: string; sizeBytes: number; sha256: string; uncompressedBytes: number };
}

export type SyncImportPhase = 'validation' | 'plan' | 'snapshot' | 'apply';

/** 分阶段错误：CLI 按阶段输出“零改动中止/快照保留在…”提示；后端将 message 写入任务错误 */
export class SyncImportPhaseError extends Error {
  readonly phase: SyncImportPhase;
  readonly backup?: SyncBackupInfo;

  constructor(phase: SyncImportPhase, message: string, backup?: SyncBackupInfo) {
    super(message);
    this.name = 'SyncImportPhaseError';
    this.phase = phase;
    this.backup = backup;
  }
}

export function quoteIdentifier(identifier: string): string {
  return `\`${identifier.replace(/`/g, '``')}\``;
}

export function isExcludedTable(name: string): boolean {
  return EXCLUDED_TABLE_SET.has(name.toLowerCase());
}

/** 屏蔽任意已知密钥片段（密码只进子进程 MYSQL_PWD，错误输出也统一脱敏） */
export function redactSecrets(text: string, secret: string): string {
  let out = String(text ?? '');
  if (secret.length >= 3) out = out.split(secret).join('***');
  return out;
}

function connectionOptions(config: MysqlConnectionConfig) {
  return {
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    charset: 'utf8mb4_unicode_ci' as const,
    allowPublicKeyRetrieval: true,
    multipleStatements: false,
  };
}

export function resolveSyncImportBackupDir(explicit?: string): string {
  return explicit || process.env.SYNC_IMPORT_BACKUP_DIR || path.join(os.tmpdir(), 'lingcraft-sync-import-backups');
}

/** uploads 目录安全校验：绝对路径（POSIX / Windows 盘符）、禁止 ..、禁止根目录/盘符根 */
export function assertSafeSyncUploadsDir(value: string): string {
  const normalized = value.replace(/\\/g, '/');
  if (/[\0\r\n]/.test(value)) throw new Error('uploads 目标目录不合法');
  if (normalized.split('/').includes('..')) throw new Error('uploads 目标目录不得包含 ..');
  const posixAbs = /^\/[A-Za-z0-9._/-]+$/.test(normalized);
  const winAbs = /^[A-Za-z]:\/[A-Za-z0-9._/-]+$/.test(normalized);
  if (!posixAbs && !winAbs) throw new Error('uploads 目标目录必须为绝对路径');
  const trimmed = normalized.replace(/\/+$/, '');
  if (trimmed === '' || /^[A-Za-z]:$/.test(trimmed)) throw new Error('uploads 目标目录不得为根目录');
  return value;
}

/** 目标上传目录若已存在必须是真实目录（非符号链接/文件），校验阶段不做任何删除 */
function assertUploadsDirState(dir: string): void {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`uploads 目标路径不是目录：${dir}`);
  }
}

/** Windows GNU tar 的 -C/归档参数不识别反斜杠路径，统一转换为正斜杠（配合 --force-local 处理盘符冒号） */
function toTarPath(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

let cachedTarCompatArgs: string[] | null = null;

/**
 * Windows 上 PATH 里的 tar 可能是 Git 的 GNU tar，也可能是系统自带 bsdtar：
 * GNU tar 需要 --force-local 防止把盘符当远端主机，bsdtar 不识别该参数且原生支持盘符路径。
 */
function tarCompatArgs(): string[] {
  if (cachedTarCompatArgs) return cachedTarCompatArgs;
  if (process.platform !== 'win32') {
    cachedTarCompatArgs = [];
    return cachedTarCompatArgs;
  }
  const probe = spawnSync('tar', ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 10_000 });
  const versionText = `${probe.stdout || ''}\n${probe.stderr || ''}`;
  cachedTarCompatArgs = /GNU tar/i.test(versionText) ? ['--force-local'] : [];
  return cachedTarCompatArgs;
}

/** 列出并校验 tar.gz 条目路径：禁止绝对路径、盘符路径与 .. 穿越；返回文件类条目数 */
function listSafeTarEntries(tarFile: string): string[] {
  const res = spawnSync('tar', [...tarCompatArgs(), '-tzf', toTarPath(tarFile)], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
  });
  if (res.error) throw new Error(`uploads 归档读取失败：${res.error.message}`);
  if (res.status !== 0) {
    throw new Error(`uploads 归档无法列出条目（exit=${res.status}）：${String(res.stderr || '').slice(-500)}`);
  }
  const entries = String(res.stdout || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (const entry of entries) {
    const normalized = entry.replace(/\\/g, '/');
    if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized) || normalized.split('/').includes('..')) {
      throw new Error(`uploads 归档包含不安全路径：${entry}`);
    }
  }
  return entries.filter((entry) => entry !== '.' && entry !== './' && !entry.endsWith('/'));
}

/** 先清空目标目录全部条目，再解包（整体替换，不留孤儿文件/目录） */
function replaceUploads(uploadsFile: string, uploadsDir: string, timeoutMs = 10 * 60_000): void {
  fs.mkdirSync(uploadsDir, { recursive: true });
  for (const entry of fs.readdirSync(uploadsDir)) {
    fs.rmSync(path.join(uploadsDir, entry), { recursive: true, force: true });
  }
  const res = spawnSync('tar', [...tarCompatArgs(), '-xzf', toTarPath(uploadsFile), '-C', toTarPath(uploadsDir)], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    timeout: timeoutMs,
    windowsHide: true,
  });
  if (res.error) throw new Error(`uploads 解包失败：${res.error.message}`);
  if (res.status !== 0) {
    throw new Error(`uploads 解包失败（exit=${res.status}）：${String(res.stderr || '').slice(-500)}`);
  }
}

export async function readSyncDropPlan(config: MysqlConnectionConfig): Promise<SyncDropPlan> {
  const connection = await mysql.createConnection(connectionOptions(config));
  try {
    const [rows] = await connection.query(
      `SELECT TABLE_NAME AS name, TABLE_TYPE AS type
         FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = ?
        ORDER BY TABLE_NAME`,
      [config.database],
    );
    const plan: SyncDropPlan = { dropTables: [], dropViews: [], preserveTables: [], skipped: [] };
    for (const row of rows as Row[]) {
      const name = String(row.name);
      const type = String(row.type);
      if (isExcludedTable(name)) {
        plan.skipped.push(name);
        plan.preserveTables.push(name);
        continue;
      }
      if (type === 'VIEW') plan.dropViews.push(name);
      else plan.dropTables.push(name);
    }
    return plan;
  } finally {
    await connection.end();
  }
}

async function countTableRows(config: MysqlConnectionConfig, tables: string[]): Promise<Record<string, number>> {
  const connection = await mysql.createConnection(connectionOptions(config));
  try {
    const counts: Record<string, number> = {};
    for (const table of tables) {
      const [rows] = await connection.query(`SELECT COUNT(*) AS n FROM ${quoteIdentifier(table)}`);
      counts[table] = Number((rows as Row[])[0]?.n ?? 0);
    }
    return counts;
  } finally {
    await connection.end();
  }
}

/** DROP 原库全部非排除视图/表（排除三表不进入清单，双重防御） */
async function dropDatabaseObjects(config: MysqlConnectionConfig, plan: SyncDropPlan): Promise<void> {
  const connection = await mysql.createConnection(connectionOptions(config));
  try {
    await connection.query('SET FOREIGN_KEY_CHECKS=0');
    try {
      for (const view of plan.dropViews) {
        if (isExcludedTable(view)) continue;
        await connection.query(`DROP VIEW IF EXISTS ${quoteIdentifier(view)}`);
      }
      for (const table of plan.dropTables) {
        if (isExcludedTable(table)) continue;
        await connection.query(`DROP TABLE IF EXISTS ${quoteIdentifier(table)}`);
      }
    } finally {
      await connection.query('SET FOREIGN_KEY_CHECKS=1').catch(() => undefined);
    }
  } finally {
    await connection.end();
  }
}

/** 流式 gunzip → mysql CLI 导入（参数数组，密码仅通过子进程 MYSQL_PWD 传递） */
function importDump(config: MysqlConnectionConfig, dbFile: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const args = [
      `--host=${config.host}`,
      `--port=${config.port}`,
      `--user=${config.user}`,
      '--protocol=TCP',
      '--default-character-set=utf8mb4',
      config.database,
    ];
    const child = spawn('mysql', args, {
      env: { ...process.env, MYSQL_PWD: config.password },
      stdio: ['pipe', 'ignore', 'pipe'],
      windowsHide: true,
    });
    const source = fs.createReadStream(dbFile);
    const gunzip = zlib.createGunzip();
    let stderr = '';
    let settled = false;
    let exitCode: number | null = null;
    let gunzipEnded = false;

    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      source.destroy();
      gunzip.destroy();
      child.stdin.destroy();
      child.kill('SIGKILL');
      reject(new Error(redactSecrets(error.message, config.password)));
    };
    const maybeDone = () => {
      if (settled) return;
      if (exitCode === null || !gunzipEnded) return;
      settled = true;
      if (exitCode !== 0) {
        reject(
          new Error(
            redactSecrets(
              `mysql 导入失败（exit=${exitCode}）：${stderr.trim().slice(-1000) || '无错误输出'}`,
              config.password,
            ),
          ),
        );
        return;
      }
      resolve();
    };

    child.stderr.on('data', (chunk: Buffer | string) => {
      stderr = `${stderr}${String(chunk)}`.slice(-8000);
    });
    child.stdin.on('error', () => {
      // 子进程提前退出时由 close 事件统一报错（忽略 EPIPE 噪声）
    });
    child.on('error', (error) => fail(new Error(`mysql 启动失败：${error.message}`)));
    child.on('close', (code) => {
      exitCode = code ?? -1;
      maybeDone();
    });
    source.on('error', (error) => fail(new Error(`读取 dump 文件失败：${error.message}`)));
    gunzip.on('error', (error) => fail(new Error(`gzip 解压失败：${error.message}`)));
    gunzip.on('end', () => {
      gunzipEnded = true;
      maybeDone();
    });
    source.pipe(gunzip).pipe(child.stdin);
  });
}

/** 变更前完成全部产物校验（gzip 完整性 + tar 条目路径安全 + 目标目录状态），任一失败不改动任何文件/数据库 */
export async function validateSyncImportArtifacts(input: {
  dbFile: string;
  uploadsFile?: string;
  uploadsDir?: string;
}): Promise<ValidatedSyncImportArtifacts> {
  if (Boolean(input.uploadsFile) !== Boolean(input.uploadsDir)) {
    throw new Error('uploads 归档与目标目录必须同时提供');
  }
  const dbFile = path.resolve(input.dbFile);
  const dbInfo = await verifyStagedGzipArtifact(dbFile);
  if (!input.uploadsFile || !input.uploadsDir) {
    return { dbFile, dbInfo };
  }
  const uploadsFile = path.resolve(input.uploadsFile);
  const info = await verifyStagedGzipArtifact(uploadsFile);
  const entries = listSafeTarEntries(uploadsFile);
  const uploadsDir = path.resolve(assertSafeSyncUploadsDir(input.uploadsDir));
  assertUploadsDirState(uploadsDir);
  return { dbFile, dbInfo, uploads: { file: uploadsFile, info, entries: entries.length }, uploadsDir };
}

/**
 * 完整覆盖导入：校验产物 → 读取 DROP 计划 → mysqldump 安全快照 → 先文件后库执行 → 复核排除三表行数。
 * 校验/计划/快照失败时尚未发生任何改动；快照成功后的执行错误通过 phase='apply' 携带快照路径。
 */
export async function runSyncImportApply(input: {
  config: MysqlConnectionConfig;
  dbFile: string;
  uploadsFile?: string;
  uploadsDir?: string;
  backupDir: string;
  onProgress?: (line: string) => void;
}): Promise<SyncImportApplyResult> {
  const { config } = input;
  const progress = (line: string) => input.onProgress?.(line);

  let validated: ValidatedSyncImportArtifacts;
  try {
    validated = await validateSyncImportArtifacts({
      dbFile: input.dbFile,
      uploadsFile: input.uploadsFile,
      uploadsDir: input.uploadsDir,
    });
  } catch (error) {
    throw new SyncImportPhaseError('validation', redactSecrets((error as Error).message, config.password));
  }

  let plan: SyncDropPlan;
  try {
    plan = await readSyncDropPlan(config);
  } catch (error) {
    throw new SyncImportPhaseError('plan', redactSecrets((error as Error).message, config.password));
  }

  let backup: SyncBackupInfo;
  try {
    backup = await backupDatabaseWithMysqldump(config, input.backupDir);
  } catch (error) {
    throw new SyncImportPhaseError('snapshot', redactSecrets((error as Error).message, config.password));
  }
  progress(`mysqldump 安全快照完成：${backup.filePath}（${backup.sizeBytes} bytes）`);

  try {
    // ① 先文件：uploads 目标目录整体清空后解包（不留孤儿）
    let uploads: SyncUploadsApplyResult = { replaced: false };
    if (validated.uploads && validated.uploadsDir) {
      const entryCount = validated.uploads.entries;
      replaceUploads(validated.uploads.file, validated.uploadsDir);
      uploads = {
        dir: validated.uploadsDir,
        file: path.basename(validated.uploads.file),
        replaced: true,
        entries: entryCount,
      };
      progress(`uploads 已整体替换：${validated.uploadsDir}（解包条目 ${entryCount} 个）`);
    }

    // ② 再库：记录排除三表行数 → DROP 全部非排除视图/表 → 流式导入 dump → 复核排除三表行数不变
    const preservedBefore = await countTableRows(config, plan.preserveTables);
    await dropDatabaseObjects(config, plan);
    progress(
      `已 DROP 非排除表 ${plan.dropTables.length} 张 / 视图 ${plan.dropViews.length} 个；` +
        `保留排除三表：${plan.preserveTables.join(', ') || '（无）'}`,
    );

    await importDump(config, validated.dbFile);
    progress(`数据库导入完成：${path.basename(validated.dbFile)}（解压 ${validated.dbInfo.uncompressedBytes} bytes）`);

    const preservedAfter = await countTableRows(config, plan.preserveTables);
    for (const table of plan.preserveTables) {
      if (preservedAfter[table] !== preservedBefore[table]) {
        throw new Error(
          `排除表 ${table} 行数发生变化（导入前 ${preservedBefore[table]}，导入后 ${preservedAfter[table]}）`,
        );
      }
    }

    progress(
      `覆盖导入完成：库 ${config.database}；排除三表保留行数 ${JSON.stringify(preservedAfter)}；` +
        '请按运行环境要求完成服务重启/重新登录',
    );
    return {
      backup,
      uploads,
      dropped: { tables: plan.dropTables, views: plan.dropViews },
      preserved: preservedAfter,
      imported: {
        file: path.basename(validated.dbFile),
        sizeBytes: validated.dbInfo.sizeBytes,
        sha256: validated.dbInfo.sha256,
        uncompressedBytes: validated.dbInfo.uncompressedBytes,
      },
    };
  } catch (error) {
    throw new SyncImportPhaseError('apply', redactSecrets((error as Error).message, config.password), backup);
  }
}
