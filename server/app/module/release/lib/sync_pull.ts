import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { sanitizeOutput } from './ssh_executor.ts';
import type { TaskEnvKey } from './release_runtime.ts';

/** 环境数据同步排除的部署台账三表（整库同步一律不迁移） */
export const SYNC_EXCLUDED_TABLES = ['sys_deploy_server', 'sys_deploy_env', 'sys_deploy_job'] as const;

export const SYNC_SOURCE_INFO_TIMEOUT_MS = 30_000;
export const SYNC_PULL_TIMEOUT_MS = 30 * 60_000;
export const SYNC_ARTIFACT_DB_FILE = 'db.sql.gz';
export const SYNC_ARTIFACT_UPLOADS_FILE = 'uploads.tar.gz';
export const SYNC_MANIFEST_FILE = 'manifest.json';

/** 源端只读 mysqldump 脚本：经 SSH stdin 执行（本地源机同脚本执行），密码只进入子进程 MYSQL_PWD */
export const REMOTE_DUMP_DB_NODE = `
const fs = require('node:fs');
const zlib = require('node:zlib');
const { spawn } = require('node:child_process');
(async () => {
  const [envKey] = process.argv.slice(1);
  if (envKey !== 'test' && envKey !== 'prod') {
    process.stderr.write('bad params');
    process.exit(2);
  }
  let secret = '';
  const redact = (text) => {
    let out = String(text == null ? '' : text);
    if (secret.length >= 3) out = out.split(secret).join('***');
    return out.replace(/[\\r\\n]+/g, ' ').trim().slice(0, 500);
  };
  try {
    const envFile = process.env.LC_SYNC_ENV_FILE || ('/etc/lingcraft/' + envKey + '.env');
    const parsed = {};
    for (const raw of fs.readFileSync(envFile, 'utf8').split(/\\r?\\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
      if (!m) continue;
      let value = m[2].trim();
      if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
        value = value.slice(1, -1);
      }
      parsed[m[1]] = value;
    }
    secret = parsed.MYSQL_PASSWORD || '';
    if (parsed.MYSQL_PASSWORD === undefined) throw new Error('源机 env 缺少 MYSQL_PASSWORD');
    const host = parsed.MYSQL_HOST || '';
    const port = parsed.MYSQL_PORT || '3306';
    const user = parsed.MYSQL_USER || '';
    const database = parsed.MYSQL_DATABASE || '';
    if (!/^[A-Za-z0-9._-]+$/.test(host) || !/^\\d{1,5}$/.test(port) || !/^[A-Za-z0-9._@-]+$/.test(user) || !/^[A-Za-z0-9_$-]{1,64}$/.test(database)) {
      throw new Error('源机 env 数据库连接参数不合法');
    }
    const baseArgs = [
      '--host=' + host,
      '--port=' + port,
      '--user=' + user,
      '--single-transaction',
      '--skip-lock-tables',
      '--no-tablespaces',
      '--default-character-set=utf8mb4',
      '--hex-blob',
      '--ignore-table=' + database + '.sys_deploy_server',
      '--ignore-table=' + database + '.sys_deploy_env',
      '--ignore-table=' + database + '.sys_deploy_job',
    ];
    const runAttempt = (extraArgs) => new Promise((resolve, reject) => {
      const child = spawn('mysqldump', baseArgs.concat(extraArgs, [database]), {
        env: Object.assign({}, process.env, { MYSQL_PWD: secret }),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let stderr = '';
      let streamed = false;
      let gzip = null;
      let bytesIn = 0;
      let settled = false;
      const fail = (err) => {
        if (settled) return;
        settled = true;
        reject(err);
      };
      child.stderr.on('data', (chunk) => {
        if (stderr.length < 8192) stderr += String(chunk);
      });
      child.stdout.on('data', (chunk) => {
        if (!streamed) {
          streamed = true;
          gzip = zlib.createGzip();
          gzip.on('error', fail);
          gzip.pipe(process.stdout);
        }
        bytesIn += chunk.length;
        if (!gzip.write(chunk)) {
          child.stdout.pause();
          gzip.once('drain', () => child.stdout.resume());
        }
      });
      child.on('error', fail);
      child.on('close', (code) => {
        if (settled) return;
        if (!streamed) {
          settled = true;
          resolve({ code, streamed: false, stderr });
          return;
        }
        gzip.once('error', fail);
        gzip.once('end', () => {
          if (settled) return;
          settled = true;
          resolve({ code, streamed: true, stderr, bytesIn });
        });
        gzip.end();
      });
    });
    let result = await runAttempt(['--column-statistics=0']);
    if (!result.streamed && result.code !== 0 && /column-statistics|unrecognized|unknown.*option/i.test(result.stderr)) {
      result = await runAttempt([]);
    }
    if (result.code !== 0) throw new Error('mysqldump 失败（exit=' + result.code + '）：' + redact(result.stderr));
    if (!result.streamed || result.bytesIn <= 0) throw new Error('mysqldump 输出为空');
  } catch (err) {
    process.stderr.write(redact(err && err.message || err));
    process.exitCode = 1;
  }
})();
`;

/** 源端只读元信息/对象探测脚本：读取 env 文件 + information_schema 只读统计，不输出任何密钥 */
export const REMOTE_SOURCE_INFO_NODE = `
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
(async () => {
  const [envKey] = process.argv.slice(1);
  if (envKey !== 'test' && envKey !== 'prod') {
    process.stderr.write('bad params');
    process.exit(2);
  }
  let secret = '';
  const redact = (text) => {
    let out = String(text == null ? '' : text);
    if (secret.length >= 3) out = out.split(secret).join('***');
    return out.replace(/[\\r\\n]+/g, ' ').trim().slice(0, 500);
  };
  try {
    const envFile = process.env.LC_SYNC_ENV_FILE || ('/etc/lingcraft/' + envKey + '.env');
    const parsed = {};
    for (const raw of fs.readFileSync(envFile, 'utf8').split(/\\r?\\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
      if (!m) continue;
      let value = m[2].trim();
      if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
        value = value.slice(1, -1);
      }
      parsed[m[1]] = value;
    }
    secret = parsed.MYSQL_PASSWORD || '';
    if (parsed.MYSQL_PASSWORD === undefined) throw new Error('源机 env 缺少 MYSQL_PASSWORD');
    const host = parsed.MYSQL_HOST || '';
    const port = parsed.MYSQL_PORT || '3306';
    const user = parsed.MYSQL_USER || '';
    const database = parsed.MYSQL_DATABASE || '';
    if (!/^[A-Za-z0-9._-]+$/.test(host) || !/^\\d{1,5}$/.test(port) || !/^[A-Za-z0-9._@-]+$/.test(user) || !/^[A-Za-z0-9_$-]{1,64}$/.test(database)) {
      throw new Error('源机 env 数据库连接参数不合法');
    }
    const fileStorageDir = parsed.FILE_STORAGE_DIR || ('/srv/lingcraft/' + envKey + '/uploads');
    const posixAbs = /^\\/[A-Za-z0-9._/-]+$/;
    const winAbs = /^[A-Za-z]:[\\\\/][A-Za-z0-9._/-]+$/;
    if ((!posixAbs.test(fileStorageDir) && !winAbs.test(fileStorageDir)) || fileStorageDir.split(/[\\\\/]/).includes('..')) {
      throw new Error('源机 env 的 FILE_STORAGE_DIR 不合法');
    }
    let stat;
    try {
      stat = fs.statSync(fileStorageDir);
    } catch {
      throw new Error('源机上传目录不存在或不可读：' + fileStorageDir);
    }
    if (!stat.isDirectory()) throw new Error('源机上传目录不是目录：' + fileStorageDir);
    try {
      fs.accessSync(fileStorageDir, fs.constants.R_OK | fs.constants.X_OK);
    } catch {
      throw new Error('源机上传目录不可读：' + fileStorageDir);
    }
    const objects = { triggers: 0, views: 0, procedures: 0, functions: 0, events: 0 };
    let objectsError = null;
    try {
      const sql = [
        "SELECT 'trigger', COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE()",
        "UNION ALL SELECT 'view', COUNT(*) FROM information_schema.VIEWS WHERE TABLE_SCHEMA = DATABASE()",
        "UNION ALL SELECT 'procedure', COUNT(*) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = DATABASE() AND ROUTINE_TYPE = 'PROCEDURE'",
        "UNION ALL SELECT 'function', COUNT(*) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = DATABASE() AND ROUTINE_TYPE = 'FUNCTION'",
        "UNION ALL SELECT 'event', COUNT(*) FROM information_schema.EVENTS WHERE EVENT_SCHEMA = DATABASE();",
      ].join(' ');
      const res = spawnSync(
        'mysql',
        ['--host=' + host, '--port=' + port, '--user=' + user, '--default-character-set=utf8mb4', '--batch', '--skip-column-names', database],
        {
          input: sql,
          env: Object.assign({}, process.env, { MYSQL_PWD: secret }),
          encoding: 'utf8',
          timeout: 15000,
          maxBuffer: 1024 * 1024,
          windowsHide: true,
        },
      );
      if (res.error) throw res.error;
      if (res.status !== 0) throw new Error('mysql 探测失败（exit=' + res.status + '）：' + redact(res.stderr || res.stdout));
      for (const line of String(res.stdout || '').split(/\\r?\\n/)) {
        const parts = line.split('\\t');
        if (parts.length < 2) continue;
        const kind = parts[0];
        const count = Number(parts[1]) || 0;
        if (kind === 'trigger') objects.triggers = count;
        else if (kind === 'view') objects.views = count;
        else if (kind === 'procedure') objects.procedures = count;
        else if (kind === 'function') objects.functions = count;
        else if (kind === 'event') objects.events = count;
      }
    } catch (err) {
      objectsError = redact(err && err.message || err);
    }
    process.stdout.write(JSON.stringify({ fileStorageDir, database, objects, objectsError }));
  } catch (err) {
    process.stderr.write(redact(err && err.message || err));
    process.exitCode = 1;
  }
})();
`;

export interface SyncDbObjects {
  triggers: number;
  views: number;
  procedures: number;
  functions: number;
  events: number;
}

export interface SyncSourceInfo {
  fileStorageDir: string;
  database: string;
  objects: SyncDbObjects;
  objectsError: string | null;
}

export interface StagedArtifactInfo {
  sizeBytes: number;
  sha256: string;
  uncompressedBytes: number;
}

/** 屏蔽任意已知密钥片段（远端脚本内也有等价 redact，双端防御） */
export function redactSyncSecrets(text: string, secrets: Array<string | null | undefined>): string {
  let out = String(text ?? '');
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 3) out = out.split(secret).join('***');
  }
  return out;
}

/** 存储目录白名单：远端只允许 POSIX 绝对路径；本地源机额外允许 Windows 盘符绝对路径；禁止 .. 与换行 */
export function assertSafeStorageDir(value: unknown, options: { remote: boolean }): string {
  if (typeof value !== 'string' || !value || value.length > 500) throw new Error('源机上传目录不合法');
  if (/[\0\r\n]/.test(value)) throw new Error('源机上传目录不合法');
  const normalized = value.replace(/\\/g, '/');
  if (normalized.split('/').includes('..')) throw new Error('源机上传目录不合法');
  const posixAbs = /^\/[A-Za-z0-9._/-]+$/;
  const winAbs = /^[A-Za-z]:\/[A-Za-z0-9._/-]+$/;
  if (options.remote) {
    if (!posixAbs.test(value)) throw new Error('源机上传目录不合法');
    return value;
  }
  if (!posixAbs.test(value) && !winAbs.test(normalized)) throw new Error('源机上传目录不合法');
  return normalized;
}

function toNonNegativeInt(value: unknown): number {
  const num = Number(value);
  return Number.isInteger(num) && num >= 0 ? num : 0;
}

export function parseSyncSourceInfoOutput(stdout: string, options: { remote: boolean }): SyncSourceInfo {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error('源机环境信息输出格式不正确');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('源机环境信息输出格式不正确');
  const data = parsed as Record<string, unknown>;
  const fileStorageDir = assertSafeStorageDir(data.fileStorageDir, options);
  const database = typeof data.database === 'string' ? data.database : '';
  if (!/^[A-Za-z0-9_$-]{1,64}$/.test(database)) throw new Error('源机环境数据库名不合法');
  const rawObjects =
    data.objects && typeof data.objects === 'object' && !Array.isArray(data.objects)
      ? (data.objects as Record<string, unknown>)
      : {};
  const objects: SyncDbObjects = {
    triggers: toNonNegativeInt(rawObjects.triggers),
    views: toNonNegativeInt(rawObjects.views),
    procedures: toNonNegativeInt(rawObjects.procedures),
    functions: toNonNegativeInt(rawObjects.functions),
    events: toNonNegativeInt(rawObjects.events),
  };
  const objectsError =
    typeof data.objectsError === 'string' && data.objectsError.trim() ? data.objectsError.slice(0, 500) : null;
  return { fileStorageDir, database, objects, objectsError };
}

/** 供导入阶段（#101）与任务日志复用的 DEFINER/对象迁移影响说明 */
export function describeDefinerImpact(objects: SyncDbObjects): string[] {
  const notes: string[] = [];
  if (objects.triggers > 0) {
    notes.push(
      `源库存在 ${objects.triggers} 个 trigger：dump 会带 DEFINER 导出 CREATE TRIGGER，导入目标库可能因 DEFINER 账号不存在或缺少 TRIGGER/SET_USER_ID 权限失败`,
    );
  }
  if (objects.views > 0) {
    notes.push(`源库存在 ${objects.views} 个 view：视图定义带 DEFINER，导入目标库可能因 DEFINER 账号不存在失败`);
  }
  if (objects.procedures + objects.functions > 0) {
    notes.push(
      `源库存在 ${objects.procedures + objects.functions} 个存储过程/函数：当前 dump 未带 --routines，不会随同步迁移（静默丢失）`,
    );
  }
  if (objects.events > 0) {
    notes.push(`源库存在 ${objects.events} 个 event：当前 dump 未带 --events，不会随同步迁移（静默丢失）`);
  }
  return notes;
}

export function syncStagingDir(stateRoot: string, targetEnv: TaskEnvKey, taskId: string): string {
  return path.join(stateRoot, targetEnv, 'sync', taskId);
}

export function syncStagingPaths(stagingDir: string): { dbFile: string; uploadsFile: string; manifestFile: string } {
  return {
    dbFile: path.join(stagingDir, SYNC_ARTIFACT_DB_FILE),
    uploadsFile: path.join(stagingDir, SYNC_ARTIFACT_UPLOADS_FILE),
    manifestFile: path.join(stagingDir, SYNC_MANIFEST_FILE),
  };
}

/** 流式校验落地产物：普通文件且非空 → 大小（可选）→ SHA-256 → gzip CRC 完整性/解压非空 */
export async function verifyStagedGzipArtifact(
  filePath: string,
  expected?: { sizeBytes?: number; sha256?: string },
): Promise<StagedArtifactInfo> {
  const baseName = path.basename(filePath);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(filePath);
  } catch {
    throw new Error(`产物文件不存在：${baseName}`);
  }
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`产物不是普通文件：${baseName}`);
  if (stat.size <= 0) throw new Error(`产物文件为空：${baseName}`);
  if (expected?.sizeBytes !== undefined && stat.size !== expected.sizeBytes) {
    throw new Error(`文件大小校验不一致（期望 ${expected.sizeBytes} 字节，实际 ${stat.size} 字节）`);
  }

  const result = await new Promise<{ sizeBytes: number; sha256: string; uncompressedBytes: number }>(
    (resolve, reject) => {
      const hash = crypto.createHash('sha256');
      const src = fs.createReadStream(filePath);
      const gunzip = zlib.createGunzip();
      let size = 0;
      let uncompressed = 0;
      let settled = false;
      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        src.destroy();
        gunzip.destroy();
        reject(err);
      };
      src.on('data', (chunk: Buffer | string) => {
        const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
        size += buf.length;
        hash.update(buf);
      });
      src.on('error', (err) => fail(new Error(`读取同步产物失败：${err.message}`)));
      gunzip.on('data', (chunk: Buffer | string) => {
        uncompressed += typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length;
      });
      gunzip.on('error', (err) => fail(new Error(`gzip 完整性校验失败：${err.message}`)));
      src.pipe(gunzip);
      gunzip.on('end', () => {
        if (settled) return;
        settled = true;
        resolve({ sizeBytes: size, sha256: hash.digest('hex'), uncompressedBytes: uncompressed });
      });
    },
  );

  if (expected?.sha256 !== undefined && expected.sha256.toLowerCase() !== result.sha256) {
    throw new Error(`SHA-256 校验不一致（期望 ${expected.sha256.slice(0, 16)}…，实际 ${result.sha256.slice(0, 16)}…）`);
  }
  if (result.uncompressedBytes <= 0) throw new Error(`解压后内容为空：${baseName}`);
  return result;
}

export interface LocalNodeScriptResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** 本地源机执行与远端脚本同一份 stdin Node 脚本（参数预置方式与 runSshNode 保持一致） */
export async function runLocalNodeScript(options: {
  script: string;
  args?: string[];
  stdoutFile?: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}): Promise<LocalNodeScriptResult> {
  const argsJson = JSON.stringify(options.args ?? []).replace(/</g, '\\u003c');
  const body = `process.argv.splice(1, 0, ...${argsJson});\n${options.script}`;
  const timeoutMs = options.timeoutMs ?? SYNC_SOURCE_INFO_TIMEOUT_MS;
  const maxOutputBytes = 4 * 1024 * 1024;
  return new Promise<LocalNodeScriptResult>((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=commonjs'], {
      env: { ...process.env, ...(options.env ?? {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let fileStream: fs.WriteStream | null = null;
    let settled = false;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fileStream?.destroy();
      reject(err);
    };
    if (options.stdoutFile) {
      fs.mkdirSync(path.dirname(options.stdoutFile), { recursive: true });
      fileStream = fs.createWriteStream(options.stdoutFile);
      fileStream.on('error', (err) => {
        child.kill('SIGKILL');
        fail(err);
      });
      child.stdout.pipe(fileStream);
    } else {
      child.stdout.on('data', (chunk: Buffer) => {
        if (stdout.length < maxOutputBytes) stdout += chunk.toString('utf8');
      });
    }
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < maxOutputBytes) stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => fail(new Error(`本地脚本执行失败：${sanitizeOutput(err.message)}`)));
    child.on('close', (code) => {
      if (settled) return;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (timedOut) {
          reject(new Error(`本地脚本执行超时（${Math.round(timeoutMs / 1000)}s）`));
          return;
        }
        if (code !== 0) {
          const detail = sanitizeOutput(stderr || stdout);
          reject(new Error(`本地同步脚本失败（退出码 ${code ?? -1}）${detail ? `：${detail}` : ''}`));
          return;
        }
        resolve({ code: code ?? 0, stdout, stderr });
      };
      if (fileStream) fileStream.end(finish);
      else finish();
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(body);
  });
}

/** 本机源机（如测试环境同机拉取生产）固定 tar 归档流式落地 */
export async function pullLocalTarToFile(
  dir: string,
  outputFile: string,
  timeoutMs = SYNC_PULL_TIMEOUT_MS,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    fs.mkdirSync(path.dirname(outputFile), { recursive: true });
    const fileStream = fs.createWriteStream(outputFile);
    const child = spawn('tar', ['-czf', '-', '-C', dir, '.'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stderr = '';
    let settled = false;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fileStream.destroy();
      reject(err);
    };
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 8192) stderr += chunk.toString('utf8');
    });
    fileStream.on('error', (err) => {
      child.kill('SIGKILL');
      fail(err);
    });
    child.stdout.pipe(fileStream);
    child.on('error', (err) => fail(new Error(`本地 tar 启动失败：${sanitizeOutput(err.message)}`)));
    child.on('close', (code) => {
      if (settled) return;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (timedOut) {
          reject(new Error(`本地 tar 执行超时（${Math.round(timeoutMs / 1000)}s）`));
          return;
        }
        if (code !== 0) {
          const detail = sanitizeOutput(stderr);
          reject(new Error(`本地 tar 执行失败（退出码 ${code ?? -1}）${detail ? `：${detail}` : ''}`));
          return;
        }
        resolve();
      };
      fileStream.end(finish);
    });
  });
}
